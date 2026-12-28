import axios from 'axios';

/**
 * Хэрэглэгч рүү явах урилга / сануулгын драфтын төрлүүд (message_draft.type, admin засна).
 * Идэвхтэй драфтгүй бол DEFAULT_TEMPLATES. Хувьсагч: {lastname} {firstname} {org} {test} {deadline} {link}.
 * И-мэйлийн body нь HTML (header/footer-оос бусад бүх агуулга), SMS нь энгийн текст.
 * И-мэйлд нэмэлт: {button} {testInfo} {description} {usage} {measure} {advice}, {email} {password},
 * Купонд (couponEmail): {name} {tests} {deadline} {link} {button}.
 * {account}…{/account} = зөвхөн шинэ хэрэглэгчид харагдах ногоон хэсэг (EmailService.sendInvitationTemplate).
 */
export type MessageTemplates = {
  inviteEmail?: string;
  inviteSms?: string;
  remindEmail?: string;
  remindSms?: string;
  couponEmail?: string;
};

export const TEMPLATE_KEYS: (keyof MessageTemplates)[] = [
  'inviteEmail',
  'inviteSms',
  'remindEmail',
  'remindSms',
  'couponEmail',
];

/** Шинэ хэрэглэгчийн ногоон хэсгийн анхны текст ({account}…{/account} дотор). */
export const ACCOUNT_SECTION =
  '<h3>Hire.mn-д тавтай морил!</h3>' +
  '<p>Таны и-мэйл хаяг манай сайтад автоматаар бүртгэгдэж байгаа бөгөөд тестээ өгч дууссаны дараа <strong>Миний бүртгэл</strong> цэс рүү орж нууц үгээ солино уу.</p>' +
  '<p>Нэвтрэх и-мэйл хаяг: <strong>{email}</strong><br>Нууц үг: <strong>{password}</strong></p>';

const EMAIL_CONTACT =
  '<p>Тест, үнэлгээтэй холбоотой асууж тодруулах зүйл гарвал ажлын өдрүүдэд 09-18 цагийн хооронд <a href="mailto:info@hire.mn">info@hire.mn</a> мэйл хаягаар эсвэл <a href="tel:+97699099371">976-9909 9371</a> утсаар холбогдоно уу.</p>' +
  '<p>Хүндэтгэсэн,<br>Hire.mn</p>';

const EMAIL_FOOTER = '<p>{button}</p>' + '<p>{testInfo}</p>' + EMAIL_CONTACT;

export const DEFAULT_TEMPLATES: Required<MessageTemplates> = {
  inviteEmail:
    '<p>{account}</p>' +
    ACCOUNT_SECTION +
    '<p>{/account}</p>' +
    '<p>Өдрийн мэнд,</p>' +
    '<p>Эрхэм <strong>{lastname}</strong> овогтой <strong>{firstname}</strong> танд <strong>{org}</strong> байгууллагаас <strong>{test}</strong> онлайн тест, үнэлгээнд оролцох урилга илгээсэн байна.</p>' +
    '<p>Та <strong>"Тест өгөх"</strong> товч дээр дарж тест, үнэлгээндээ оролцоно уу. Тус товч дээр дарснаар тест автоматаар эхлэх тул тестийн тухай мэдээлэл, асуумжид хариулах заавартай нухацтай танилцана уу.</p>' +
    '<p>Тест, үнэлгээний линк {deadline} хүртэл хүчинтэй ажиллахыг анхаарна уу. Танд амжилт хүсье.</p>' +
    EMAIL_FOOTER,
  inviteSms: '{org}: {test} testiin urilga. {deadline} hurtel: {link}',
  remindEmail:
    '<p>Өдрийн мэнд,</p>' +
    '<p>Эрхэм <strong>{lastname}</strong> овогтой <strong>{firstname}</strong> танд <strong>{org}</strong> байгууллагаас илгээсэн <strong>{test}</strong> тестийг та хараахан бөглөж дуусгаагүй байна.</p>' +
    '<p>Тест, үнэлгээний линк {deadline} хүртэл хүчинтэй тул амжиж бөглөнө үү.</p>' +
    EMAIL_FOOTER,
  remindSms: 'Sanuulga: {test} testee {deadline}-s omno buglunu uu. {link}',
  couponEmail:
    '<p>Өдрийн мэнд,</p>' +
    '<p>Эрхэм <strong>{name}</strong> танд Hire.mn-ээс дараах тестүүдийг төлбөргүй ашиглах купон олголоо.</p>' +
    '<p>{tests}</p>' +
    '<p>Ашиглах хугацаа: <strong>{deadline}</strong></p>' +
    '<p>Доорх товч дээр дарж, энэ мэйл хаягаараа бүртгэлтэй эрхээр нэвтрээд купоноо ашиглана уу.</p>' +
    '<p>{button}</p>' +
    EMAIL_CONTACT,
};

const webUrl = () => (process.env.WEB || 'https://hire.mn').replace(/\/$/, '');

export const examLink = (code: string) =>
  `${webUrl()}/exam/${code}`;

export const couponLink = () => `${webUrl()}/me?tab=coupons`;

/** Контейнер UTC байж болно → Улаанбаатарын цагаар ("2026.10.30 18:00"). */
export const ubDateTime = (d: Date | string) =>
  new Date(d)
    .toLocaleString('sv-SE', { timeZone: 'Asia/Ulaanbaatar' })
    .slice(0, 16)
    .replace(/-/g, '.');

export const COUPON_BUTTON = '🎁  Купон ашиглах';

export const DEFAULT_SUBJECTS = {
  invite: 'Танд тестийн урилга ирлээ',
  remind: 'Сануулга: тестээ бөглөнө үү',
  coupon: 'Танд тестийн купон ирлээ',
};

/** {нэр} — кирилл нэртэй хувьсагч ч болно (масс SMS-ийн Excel багана). */
export const VAR_RE = /\{([\p{L}\p{N}_]+)\}/gu;

export const fillTemplate = (tpl: string, vars: Record<string, string>) =>
  tpl.replace(VAR_RE, (m, k) => vars[k] ?? m);

/** {} ч escape → утга доторх "{button}" мэт текст 2-р шатанд (блок орлуулалт) хувьсагч болохгүй. */
/** Admin засварлагчийн chip (<span|div data-var="x">…</span|div>) → {x}. */
export const unwrapVars = (html: string) =>
  html.replace(
    /<(span|div)\b[^>]*\bdata-var="([\w/]+)"[^>]*>[\s\S]*?<\/\1>/g,
    '{$2}',
  );

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"'{}]/g, (c) => `&#${c.charCodeAt(0)};`);

/** HTML драфт: хувьсагчийн утгыг escape хийнэ (драфт өөрөө admin-ийн итгэмжлэгдсэн HTML), {link} → холбоос. */
export const fillHtml = (tpl: string, vars: Record<string, string>) =>
  unwrapVars(tpl).replace(/\{(\w+)\}/g, (m, k) => {
    if (vars[k] == null) return m;
    const v = escapeHtml(vars[k]);
    return k === 'link'
      ? `<a href="${v}" style="color: #ff5000; word-break: break-all;">${v}</a>`
      : v;
  });

const CYR: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  ө: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ү: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sh',
  ъ: '',
  ы: 'y',
  ь: 'i',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

export const SMS_MAX = 160;

/** Skytel WebSMS зөвхөн латин, 1 segment (160) хүлээн авна → кирилл хөрвүүлж, үлдсэн ASCII бус тэмдэгтийг хасна. */
export const toSmsText = (text: string) =>
  [...text]
    .map((c) => {
      const low = c.toLowerCase();
      const t = CYR[low];
      if (t === undefined) return c;
      return c !== low && t ? t[0].toUpperCase() + t.slice(1) : t;
    })
    .join('')
    .replace(/[^\x20-\x7E]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();

/**
 * Драфтыг SMS болгоно. 160-аас хэтэрвэл {test}-ийг багтахуйц тайрна (тестийн нэр ихэвчлэн урт).
 * shortcut: {test} драфтад нэг л удаа байна гэж тооцно; олон удаа бол урт хэтэрч sendSkytelSms алдаа шиднэ.
 */
export const renderSms = (tpl: string, vars: Record<string, string>) => {
  const text = toSmsText(fillTemplate(tpl, vars));
  if (text.length <= SMS_MAX || !tpl.includes('{test}')) return text;
  // '..'-аар хэмждэг: хоосон утга давхар зайг нэгтгэж 1 тэмдэгт буруу тооцдог.
  const room =
    SMS_MAX - toSmsText(fillTemplate(tpl, { ...vars, test: '..' })).length;
  const test = toSmsText(vars.test ?? '').slice(0, Math.max(0, room));
  return toSmsText(fillTemplate(tpl, { ...vars, test: `${test}..` }));
};

/** Утсаар орсон хэрэглэгчид өгдөг орлуулга хаяг ("99112233@hire.mn") эсэх. */
export const isPhoneEmail = (email: unknown) =>
  /^[\d+\-\s()]+@hire\.mn$/i.test(String(email ?? '').trim());

/** "+976 9911-2233" → "99112233". */
export const normalizePhone = (p: unknown) =>
  String(p ?? '')
    .replace(/\D/g, '')
    .replace(/^976(?=\d{8}$)/, '');

/** Skytel-д явуулахын өмнөх шалгалт (масс SMS-ийн dryRun-д ч ашиглана). */
export const smsError = (phone: string, text: string) => {
  if (!/^\d{8}$/.test(phone)) return `Утасны дугаар буруу: ${phone}`;
  if (!text) return 'Мессеж хоосон байна';
  if (text.length > SMS_MAX)
    return `SMS ${text.length} тэмдэгт (${SMS_MAX}-аас их)`;
};

/** https://websms.skytel.mn → API хэсэг. Токен: SKYTEL_SMS_TOKEN. */
export async function sendSkytelSms(phone: string, text: string) {
  const token = process.env.SKYTEL_SMS_TOKEN;
  if (!token) throw new Error('SKYTEL_SMS_TOKEN тохируулаагүй байна');
  const invalid = smsError(phone, text);
  if (invalid) throw new Error(invalid);
  const res = await axios.post(
    process.env.SKYTEL_SMS_URL || 'https://websms.skytel.mn/api/v1/sms/send',
    // Skytel-ийн жишээнд phone нь тоо.
    { phone: Number(phone), text },
    {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 15000,
      validateStatus: () => true,
    },
  );
  if (!res.data?.success)
    throw new Error(
      `SMS: ${res.data?.message || res.data?.error_code || res.status}`,
    );
  return res.data.result as { message_id: number; status: string };
}
