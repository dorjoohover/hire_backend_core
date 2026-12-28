/**
 * Байгууллагын урилга / сануулгын драфт, SMS (Skytel) болон эзэмшигчийн шалгалт (DB / HTTP-гүй).
 *
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/message-template.spec-lite.ts
 */
import { UserServiceService } from '../src/app/user.service/user.service.service';
import { EmailService } from '../src/app/email/email.service';
import {
  DEFAULT_TEMPLATES,
  fillHtml,
  fillTemplate,
  isPhoneEmail,
  renderSms,
  toSmsText,
  unwrapVars,
} from '../src/app/user.service/message-template';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};

check('T1 fillTemplate: хувьсагч орлуулна, үл мэдэгдэхийг хэвээр', fillTemplate('{a}-{b}', { a: 'x' }), 'x-{b}');
check('T2 toSmsText: кирилл → латин (том үсэг)', toSmsText('Өдрийн мэнд, Шинэ ЧАТ'), 'Odriin mend, Shine ChAT');
check('T3 toSmsText: ASCII бус тэмдэгт хасна, мөр шилжилт → зай', toSmsText('№1 “тест”\nлинк'), '1 test link');
check('T3b isPhoneEmail: утасны орлуулга хаягийг л таньна', ['12341234@hire.mn', ' 99112233@HIRE.MN ', 'info@hire.mn', '12341234@gmail.com', 'loadtest_1@hire.mn', null].map(isPhoneEmail), [true, true, false, false, false, false]);
const longTest = 'Хиймэл оюун ухаан(AI)-ыг ашиглах мэдлэг, чадварыг тодорхойлох тест';
const sms = renderSms(DEFAULT_TEMPLATES.inviteSms, { org: 'Монгол Шуудан ХК', test: longTest, deadline: '2026.10.30 18:00', link: 'https://hire.mn/exam/12345678901234567' });
check('T4 renderSms: урт тестийн нэрийг тайрч 160-д багтаана, холбоос бүтэн', [sms.length <= 160, sms.endsWith('https://hire.mn/exam/12345678901234567'), sms.includes('..')], [true, true, true]);

const mail: any[] = [];
const future = new Date(Date.now() + 86400000);
const exams: Record<string, any> = {
  A: { code: 'A', email: 'a@x.mn', phone: '99112233', endDate: future, assessment: { name: 'DISC' }, service: { user: { id: 7, organizationName: 'Хайр' } } },
  B: { code: 'B', email: 'b@x.mn', endDate: future, userEndDate: new Date(), service: { user: { id: 7 } } },
  C: { code: 'C', email: 'c@x.mn', endDate: new Date(Date.now() - 1000), service: { user: { id: 7 } } },
  D: { code: 'D', email: 'd@x.mn', endDate: future, service: { user: { id: 8 } } },
};
// message_draft-ийг дуурайна (type бүрт нэг идэвхтэй).
let drafts: any[] = [];
let seq = 0;
const draftDao: any = {
  findAll: async () => drafts,
  getActive: async () => Object.fromEntries(drafts.filter((d) => d.active).map((d) => [d.type, d])),
  findOne: async (id: number) => drafts.find((d) => d.id === id) ?? null,
  save: async (d: any) => {
    if (d.active) drafts.filter((x) => x.type === d.type).forEach((x) => (x.active = false));
    const row = d.id ? Object.assign(drafts.find((x) => x.id === d.id), d) : { ...d, id: ++seq };
    if (!d.id) drafts.push(row);
    return row;
  },
};
const svc = new UserServiceService(
  {} as any, {} as any, {} as any, {} as any,
  { findByCode: async (c: string) => exams[c] ?? null } as any,
  {} as any, {} as any,
  { sendInvitation: async (x: any) => mail.push(x), previewInvitation: (x: any) => `<html>${x.body}</html>` } as any,
  {} as any, {} as any, {} as any, {} as any,
  draftDao,
);

(async () => {
  // SMS-ийг жинхэнээр илгээхгүй: токенгүй үед алдаа шиддэг → failures-д орно.
  delete process.env.SKYTEL_SMS_TOKEN;
  const r = await svc.remind({ codes: ['A', 'B', 'C', 'D', 'X'], email: true }, 7);
  check(
    'R1 remind: дууссан/хугацаа дууссаныг алгасна, бусдын болон байхгүй кодыг хориглоно',
    [r.processed, r.skipped, r.failed, r.failures?.map((f) => f.code)],
    [1, 2, 2, ['D', 'X']],
  );
  check('R2 remind мэйл: сануулгын гарчиг + драфт текст', [mail[0].subject, mail[0].body.includes('DISC'), mail[0].isNewUser], ['Сануулга: тестээ бөглөнө үү', true, false]);
  exams.A.endDate = new Date('2099-10-30T10:00:00Z');
  await svc.remind({ codes: ['A'], email: true }, 7);
  check('R5 хугацааг Улаанбаатарын цагаар (UTC+8)', mail[1]?.body.includes('2099.10.30 18:00'), true);
  const r2 = await svc.remind({ codes: ['A'], sms: true }, 7);
  check('R3 remind SMS: токенгүй → тодорхой алдаа', r2.failures?.[0].error, 'SKYTEL_SMS_TOKEN тохируулаагүй байна');
  const r3 = await svc.remind({ codes: ['D'], email: true });
  check('R4 admin (owner байхгүй): бусдын кодыг ч илгээнэ', r3.processed, 1);

  const err = async (fn: () => Promise<any>) => fn().then(() => '', (e) => e.message);
  const d1 = await svc.saveDraft({ name: 'Сануулга 1', type: 'remindEmail', subject: '{test} — сануулга', body: '<p>Сайн уу {firstname}, <b>{test}</b>: {link}</p>', active: true });
  const d2 = await svc.saveDraft({ name: 'Сануулга 2', type: 'remindEmail', body: '<p>Хоёр дахь</p><p>{button}</p>', active: false });
  exams.D.firstname = '<script>x</script>';
  await svc.remind({ codes: ['D'], email: true });
  const last = mail[mail.length - 1];
  check('S1 идэвхтэй драфт бүх илгээгчид үйлчилнэ (гарчиг + HTML + {link} холбоос)', [last.subject, last.body.startsWith('<p>Сайн уу'), last.body.includes('<a href="http')], [' — сануулга', true, true]);
  check('S2 хувьсагчийн утгыг HTML escape хийнэ', last.body.includes('&#60;script&#62;'), true);
  await svc.saveDraft({ ...d2, active: true }, d2.id);
  check('S3 өөрийг идэвхжүүлэхэд өмнөх идэвхтэй унтарна', [d1.active, drafts.find((d) => d.id === d2.id).active], [false, true]);
  check('S4 SMS: 160-аас урт драфт', (await err(() => svc.saveDraft({ name: 'x', type: 'remindSms', body: 'x'.repeat(150) + '{link}' }))).startsWith('SMS драфт'), true);
  check('S5 SMS: {link}-гүй драфт', (await err(() => svc.saveDraft({ name: 'x', type: 'inviteSms', body: 'Link-gui' }))).includes('{link}'), true);
  check('S6 буруу төрөл / нэргүй / хоосон текст', [
    await err(() => svc.saveDraft({ name: 'x', type: 'foo', body: 'a' })),
    await err(() => svc.saveDraft({ name: ' ', type: 'inviteEmail', body: 'a' })),
    await err(() => svc.saveDraft({ name: 'x', type: 'inviteEmail', body: '<p></p>' })),
  ], ['Загварын төрөл буруу байна.', 'Загварын нэр оруулна уу (120 хүртэл тэмдэгт).', 'Мессежийн текст оруулна уу.']);
  const pv: any = await svc.previewDraft({ type: 'inviteEmail', subject: 'Урилга: {test}', body: '<p>{firstname}</p>' });
  check('S7 preview мэйл: жишээ утгаар бөглөнө', [pv.subject, pv.html], ['Урилга: DISC зан төлөвийн тест', '<html><p>Болд</p></html>']);
  const ps: any = await svc.previewDraft({ type: 'inviteSms' });
  check('S9 и-мэйл: {button}/{link}-гүй драфт', await err(() => svc.saveDraft({ name: 'x', type: 'inviteEmail', body: '<p>Сайн уу</p>' })), 'И-мэйлд товч {button} эсвэл холбоос {link} заавал байх ёстой.');
  const d3: any = await svc.saveDraft({ name: 'x', type: 'inviteEmail', body: '{button}', button: ' Эхлэх ', logo: 'f.png' });
  check('S10 товч / лого хадгалагдана (trim)', [d3.button, d3.logo, d1.button], ['Эхлэх', 'f.png', null]);

  // Мэйлийн блок хувьсагч (EmailService) — header/footer-оос бусад нь драфт.
  process.env.WEB = 'https://hire.mn';
  const es = new EmailService({} as any, {} as any, {} as any, {} as any);
  const asm: any = { name: 'DISC', description: '<b>Тайлбар</b>', usage: 'U', measure: 'M', advice: '<p>A</p>' };
  const render = (body: string, x: any = {}) => es.previewInvitation({ isNewUser: false, email: 'e@x.mn', code: '123', assessment: asm, body, ...x });
  const h1 = render('<p>{button}</p><p>{description}</p><p>{foo} {constructor}</p>', { button: '<Эхлэх>', logo: 'a b.png' });
  check('E1 {button}: <p>-г хасна, текстийг escape, тестийн холбоос', [h1.includes('<p><table'), h1.includes('&#60;Эхлэх&#62;'), h1.includes('href="https://hire.mn/exam/123"')], [false, true, true]);
  // Inline !important-ийг хаядаг клиентэд <style> a{color:#ff5000} үйлчилж товчны текст улбар шар дээр улбар шар болдог байв.
  const btn = h1.slice(h1.indexOf('href="https://hire.mn/exam/123"'), h1.indexOf('</a>', h1.indexOf('href="https://hire.mn/exam/123"')));
  check('E1b товчны текст: !important-гүй, span дээр цагаан өнгө', [/!important/.test(btn), btn.includes('<span style="color: #ffffff;">&#60;Эхлэх&#62;</span>')], [false, true]);
  check('E2 {description}: HTML-ээр, блок болно', h1.includes('<div style="margin: 0 0 12px 0;"><b>Тайлбар</b></div>'), true);
  check('E3 үл мэдэгдэх / prototype нэр хэвээр', h1.includes('<p>{foo} {constructor}</p>'), true);
  check('E4 лого: web-ийн file proxy, default товчгүй', [h1.includes('src="https://hire.mn/api/file/a%20b.png"'), h1.includes('Тест өгөх')], [true, false]);
  const h2 = render('<p>Сайн уу</p>', { isNewUser: true, password: 'P@ss' });
  check('E5 {account}-гүй драфт → шинэ хэрэглэгчид ч ногоон хэсэг нэмэгдэхгүй; ганц {account} хуучин драфтад ажиллана', [h2.includes('P@ss'), h2.includes('тавтай морил'), render('{account}', { isNewUser: true, password: 'P@ss' }).includes('P@ss'), render('{account}').includes('Нууц үг')], [false, false, true, false]);
  check('E6 утга доторх {button} блок болохгүй', render(fillHtml('<p>{firstname}</p>', { firstname: '{button}' })).includes('<table cellspacing'), false);
  const sec = '<p>Сайн уу</p><p>{account}</p><h3>Тавтай морил</h3><p>Нууц: {password}</p><p>{/account}</p><p>{button}</p>';
  const h4 = render(sec, { isNewUser: true, password: 'P{1}<' });
  check('E8 {account}…{/account}: admin-ий текст ногоон хайрцагт, нууц үг escape', [h4.includes('Тавтай морил'), h4.includes('#e8f5e8'), h4.includes('Нууц: P&#123;1&#125;&#60;'), h4.indexOf('Сайн уу') < h4.indexOf('Тавтай'), /\{\/?\w+\}/.test(h4)], [true, true, true, true, false]);
  check('E9 хуучин хэрэглэгчид ногоон хэсэг бүхэлдээ алга', [render(sec).includes('Тавтай морил'), /\{\/?\w+\}/.test(render(sec))], [false, false]);
  check('E10 өнгө gradient-гүй, bgcolor-той (Gmail/Outlook цагаан дээр цагаан болгохгүй)', [/gradient/.test(h1), h1.includes('<td bgcolor="#ff5000" style="background-color: #ff5000; border-radius: 8px;">'), h1.includes('<td bgcolor="#ff5000" style="background-color: #ff5000; padding')], [false, true, true]);
  const chips = '<p>Сайн уу <span data-var="firstname" class="x">{firstname}</span></p><div data-var="button" class="y">{button} · Тест өгөх товч</div>';
  check('E10 unwrapVars: засварлагчийн chip → {x}', unwrapVars(chips), '<p>Сайн уу {firstname}</p>{button}');
  const d4: any = await svc.saveDraft({ name: 'chip', type: 'inviteEmail', body: chips });
  check('E11 хадгалахдаа chip-ийг задална, {account} дараалал шалгана', [d4.body, await err(() => svc.saveDraft({ name: 'x', type: 'inviteEmail', body: '{button}{/account}{account}' }))], ['<p>Сайн уу {firstname}</p>{button}', 'Шинэ хэрэглэгчийн хэсэг {account} … {/account} дарааллаар байх ёстой.']);
  const h3 = render(fillHtml(DEFAULT_TEMPLATES.inviteEmail, { lastname: 'a', firstname: 'b', org: 'o', test: 't', deadline: 'd', link: 'l' }));
  check('E7 default урилга: товч + тестийн тухай + холбогдох', [h3.includes('Тест өгөх'), h3.includes('DISC тестийн тухай'), h3.includes('info@hire.mn'), /\{\/?\w+\}/.test(h3), h3.includes('Hire.mn-д тавтай морил')], [true, true, true, false, false]);
  const h5 = render(fillHtml(DEFAULT_TEMPLATES.inviteEmail, {}), { isNewUser: true, password: 'Pw1' });
  check('E12 default урилга шинэ хэрэглэгчид: ногоон хэсэг, и-мэйл, нууц үг', [h5.includes('Hire.mn-д тавтай морил'), h5.includes('<strong>e@x.mn</strong>'), h5.includes('<strong>Pw1</strong>')], [true, true, true]);
  check('S8 preview SMS: default + урт', [ps.text.startsWith('Hire HHK:'), ps.length <= 160], [true, true]);
  const cp: any = await new UserServiceService(...([,,,,,,, es] as unknown as ConstructorParameters<typeof UserServiceService>)).previewDraft({ type: 'couponEmail' });
  check('E13 купоны мэйл: товч → купоны хуудас, тестүүд, үлдсэн хувьсагчгүй', [cp.subject, cp.html.includes('href="https://hire.mn/me?tab=coupons"'), cp.html.includes('Купон ашиглах'), cp.html.includes('MBTI'), /\{\/?\w+\}/.test(cp.html.slice(cp.html.indexOf('<body'))), cp.html.includes('undefined')], ['Танд тестийн купон ирлээ', true, true, true, false, false]);
  // Байгууллага илгээх үедээ загвар сонгоно (d1 идэвхгүй болсон, d2 идэвхтэй).
  await svc.remind({ codes: ['D'], email: true, emailDraft: d1.id });
  check('P1 сонгосон загвар идэвхтэйг давна', mail[mail.length - 1].body.startsWith('<p>Сайн уу'), true);
  await svc.remind({ codes: ['D'], email: true });
  check('P2 сонгоогүй бол admin-ий идэвхтэй', mail[mail.length - 1].body, '<p>Хоёр дахь</p><p>{button}</p>');
  const n = mail.length;
  check('P3 өөр төрлийн / байхгүй загвар → алдаа, юу ч илгээхгүй', [
    await err(() => svc.remind({ codes: ['D'], email: true, smsDraft: d1.id })),
    await err(() => svc.remind({ codes: ['D'], email: true, emailDraft: 999 })),
    mail.length,
  ], ['Сонгосон загвар олдсонгүй.', 'Сонгосон загвар олдсонгүй.', n]);
  const opts: any[] = await svc.draftOptions();
  check('P4 сонголтын жагсаалтад текст орохгүй', [opts.length, 'body' in opts[0], opts.find((o) => o.type === 'remindEmail' && o.active)?.id], [4, false, d2.id]);
  check('P5 хадгалсан загварыг харах / байхгүй id', [
    ((await svc.previewSaved('remindEmail', d1.id)) as any).subject,
    await err(() => svc.previewSaved('remindEmail', 999)),
  ], ['DISC зан төлөвийн тест — сануулга', 'Загвар олдсонгүй.']);

  const sample = { lastname: 'Bat', firstname: 'Dorj', org: 'Хайр', test: 'x'.repeat(40), deadline: '2026.01.01 18:00', link: 'https://hire.mn/exam/' + '1'.repeat(17) };
  check('S3 default SMS драфтууд 160-д багтана', ['inviteSms', 'remindSms'].map((k) => toSmsText(fillTemplate(DEFAULT_TEMPLATES[k], sample)).length <= 160), [true, true]);

  // Admin масс SMS
  const b: any = await svc.bulkSms({
    dryRun: true,
    text: 'Sain uu {нэр}, {link}',
    recipients: [
      { phone: '+976 9911-2233', нэр: 'Болд', link: 'https://hire.mn/x/1' },
      { phone: 88112233, нэр: 'Сараа', link: ' ' },
      { phone: '1234', нэр: 'Б', link: 'l' },
      { phone: '99001122', нэр: 'ө'.repeat(200), link: 'l' },
    ],
  });
  check('B1 масс SMS dryRun: дугаар цэвэрлэх, кирилл хувьсагч, дутуу утга / буруу дугаар / урт', [
    b.results[0],
    b.results[1].error,
    b.results[2].error,
    b.results[3].error,
    b.sent,
    b.failed,
  ], [
    { phone: '99112233', text: 'Sain uu Bold, https://hire.mn/x/1' },
    'Утга байхгүй: {link}',
    'Утасны дугаар буруу: 1234',
    'SMS 211 тэмдэгт (160-аас их)',
    0,
    3,
  ]);
  const b2: any = await svc.bulkSms({ text: 'x {phone}', recipients: [{ phone: '99112233' }] });
  check('B2 масс SMS илгээх: токенгүй → мөрийн алдаа', [b2.sent, b2.results[0].error], [0, 'SKYTEL_SMS_TOKEN тохируулаагүй байна']);
  check('B3 хоосон мессеж / хүлээн авагчгүй', await err(() => svc.bulkSms({ text: ' ', recipients: [{ phone: '1' }] })), 'Мессеж болон хүлээн авагч оруулна уу.');

  console.log(failed === 0 ? '\n✅ БҮГД АМЖИЛТТАЙ' : `\n❌ ${failed} тест унасан`);
  process.exit(failed === 0 ? 0 : 1);
})();
