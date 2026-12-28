/** Купон — жинхэнэ Postgres дээр: олгох, ашиглах (тест тус бүр / нийт), хугацаа, зэрэг хүсэлт, эрх. */
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { CouponService } from '../../src/app/coupon/coupon.service';
import { UserServiceDao } from '../../src/app/user.service/user.service.dao';
import { UserServiceService } from '../../src/app/user.service/user.service.service';
import { MessageDraftDao } from '../../src/app/user.service/message-draft.dao';
import { UserDao } from '../../src/app/user/user.dao';
import { check, finish, makeDs } from './harness';

const st = async (fn: () => Promise<any>) => {
  try { await fn(); return 'ok'; } catch (e: any) { return e?.getStatus ? e.getStatus() : `ERR:${e?.message}`; }
};

(async () => {
  const ds = await makeDs();
  // Хүснэгтийг entity биш, prod шиг bootstrap DDL-ээр үүсгэнэ.
  await ds.query(`DROP TABLE coupon`);
  await ds.query(`ALTER TABLE "userService" DROP COLUMN "couponId"`);
  for (const s of PERF_BOOTSTRAP_STATEMENTS) await ds.query(s);
  await ds.query(`SET session_replication_role = replica`);
  await ds.query(`INSERT INTO users (id, email, role, wallet, "organizationName") VALUES (1,'a@t.mn',40,0,null),(9,'o@t.mn',30,500,'Org'),(10,'o2@t.mn',30,0,'Org2'),(20,'c@t.mn',20,0,null)`);
  for (const [id, status] of [[112, 10], [115, 10], [116, 20]])
    await ds.query(`INSERT INTO assessment (id, name, description, usage, measure, price, duration, "questionCount", type, "createdUser", status) VALUES ($1::int, 'T' || $1::int, 'd', 'u', 'm', 5000, 0, 0, 10, 1, $2)`, [id, status]);

  const svc = new CouponService(ds);
  const org = { id: 9, role: 30 };
  const client = { id: 20, role: 20 };
  const use = (id: number, assessment: number, count: any, u = org) => st(() => svc.use(id, { assessment, count }, u));

  // тест тус бүрээс 10
  const each = await svc.create({ owner: 9, items: [{ assessment: 112, count: 10 }, { assessment: 115, count: 10 }] }, 1);
  check('C1 112-оос 10 авна, 11 дэх нь 402; 115 тусдаа 10', [await use(each.id, 112, 10), await use(each.id, 112, 1), await use(each.id, 115, 11), await use(each.id, 115, 10)], ['ok', 402, 402, 'ok']);
  const rows = await ds.query(`SELECT price, count, "usedUserCount" u, status, "couponId" c, "userId" o, "assessmentId" a FROM "userService" ORDER BY id`);
  check('C2 userService: price 0, SUCCESS, эзэмшигч + couponId; хэтэвч хөдлөхгүй, төлбөр бүртгэгдэхгүй', [rows, (await ds.query(`SELECT wallet FROM users WHERE id=9`))[0].wallet, (await ds.query(`SELECT count(*)::int n FROM payment`))[0].n],
    [[112, 115].map((a) => ({ price: 0, count: 10, u: 0, status: 20, c: each.id, o: 9, a })), 500, 0]);

  // нийт 20
  const pool = await svc.create({ owner: 9, items: [{ assessment: 112 }, { assessment: 115 }], total: 20 }, 1);
  check('C3 нийт 20: 112×15 + 115×5 болно, цааш 402', [await use(pool.id, 112, 15), await use(pool.id, 115, 6), await use(pool.id, 115, 5), await use(pool.id, 112, 1)], ['ok', 402, 'ok', 402]);

  // зэрэг
  const race = await svc.create({ owner: 9, items: [{ assessment: 112, count: 3 }] }, 1);
  const r = await Promise.all(Array.from({ length: 8 }, () => use(race.id, 112, 1)));
  check('C4 зэрэг 8 хүсэлт, эрх 3 → ЯГ 3', r.filter((x) => x === 'ok').length, 3);

  // эрх / хугацаа
  const c = await svc.create({ owner: 20, items: [{ assessment: 112, count: 2 }, { assessment: 116, count: 2 }], expiresAt: new Date(Date.now() + 60_000).toISOString() }, 1);
  check('C5 бусдын купон 404; купонд байхгүй тест 400; архивласан тест 400; хэрэглэгч count≠1 400', [await use(c.id, 112, 1), await use(c.id, 115, 1, client), await use(c.id, 116, 1, client), await use(c.id, 112, 2, client)], [404, 400, 400, 400]);
  check('C6 хэрэглэгч 1 эрх авна', await use(c.id, 112, 1, client), 'ok');
  await ds.query(`UPDATE coupon SET "expiresAt" = now() - interval '1 minute' WHERE id=$1`, [c.id]);
  check('C7 хугацаа дууссан → 410', await use(c.id, 112, 1, client), 410);
  check('C8 count буруу → 400', await Promise.all([0, -1, 1.5, '2', null].map((n) => use(race.id, 112, n))), [400, 400, 400, 400, 400]);

  const off = await svc.create({ owner: 9, items: [{ assessment: 112, count: 1 }] }, 1);
  await svc.cancel(off.id);
  check('C9 цуцалсан → 404', await use(off.id, 112, 1), 404);

  const mk = (o: any) => st(() => svc.create({ owner: 9, items: [{ assessment: 112, count: 1 }], ...o }, 1));
  check('C10 буруу үүсгэлт → 400 (admin эзэмшигч, хоосон/давхар/байхгүй тест, тоогүй, total 0, өнгөрсөн/буруу огноо)',
    await Promise.all([{ owner: 1 }, { items: [] }, { items: [{ assessment: 112, count: 1 }, { assessment: 112, count: 1 }] }, { items: [{ assessment: 999, count: 1 }] }, { items: [{ assessment: 112 }] }, { total: 0 }, { expiresAt: '2020-01-01' }, { expiresAt: 'x' }].map(mk)), Array(8).fill(400));

  const mine = await svc.list({ owner: 9 });
  check('C11 list(owner): зөвхөн өөрийнх, төлөв', mine.map((x) => [x.id, x.status]), [[off.id, 'cancelled'], [race.id, 'used'], [pool.id, 'used'], [each.id, 'used']]);
  const all = await svc.list();
  check('C12 list(): бүгд, эзэмшигч + тестийн нэр', [all.length, all.find((x) => x.id === c.id)?.status, (all[1].owner as any).email, all[1].items[0].name], [5, 'expired', 'c@t.mn', 'T112']);

  // мэйл
  await ds.query(`INSERT INTO users (id, email, role, wallet) VALUES (21,'99112233@hire.mn',20,0)`);
  const sent: any[] = [];
  const mus: any = new (UserServiceService as any)(null, null, null, null, null, null, null, { sendInvitation: async (x: any) => sent.push(x) }, null, null, null, null, new MessageDraftDao(ds), null, svc);
  const live = await svc.create({ owner: 9, items: [{ assessment: 112 }, { assessment: 115 }], total: 20, expiresAt: '2099-12-31T15:59:59.999Z' }, 1);
  await mus.sendCouponMail(live.id);
  check('M1 үндсэн загвар: хүлээн авагч, гарчиг, холбоос, тестүүд, Улаанбаатарын хугацаа', [sent[0].email, sent[0].subject, sent[0].link.endsWith('/me?tab=coupons'), sent[0].tests, sent[0].body.includes('2099.12.31 23:59 хүртэл')],
    ['o@t.mn', 'Танд тестийн купон ирлээ', true, ['T112', 'T115', 'Дээрх тестүүдээс нийт 20 эрх'], true]);
  const draft = (name: string, active: boolean) => mus.saveDraft({ name, type: 'couponEmail', subject: `${name} {name}`, body: '<p>{link}</p>', button: 'Авах', active });
  const picked = await draft('A', false);
  await draft('B', true);
  await mus.sendCouponMail(live.id);
  await mus.sendCouponMail(live.id, { emailDraft: picked.id });
  check('M2 идэвхтэй загвар; сонгосон нь түүнийг давна', sent.slice(1).map((x) => [x.subject, x.button]), [['B Org', 'Авах'], ['A Org', 'Авах']]);
  const fake = await svc.create({ owner: 21, items: [{ assessment: 112, count: 1 }] }, 1);
  check('M3 цуцалсан 400; байхгүй 404; зохиомол хаяг 400; өөр төрлийн загвар 400', [await st(() => mus.sendCouponMail(off.id)), await st(() => mus.sendCouponMail(999)), await st(() => mus.sendCouponMail(fake.id)), await st(() => mus.sendCouponMail(live.id, { emailDraft: 999 })), sent.length], [400, 404, 400, 400, 3]);

  // эзэмшигч хайх (admin «Купон олгох»)
  await ds.query(`INSERT INTO users (id, email, role, wallet, "organizationName", lastname, firstname, phone) SELECT 1000+g, 'find'||g||'@x.mn', 30, 0, 'Хайлт ХХК '||g, 'Бат', 'Дорж', '8800'||g FROM generate_series(1,60) g`);
  const users = new UserDao(ds);
  const find = async (q: string, page = 1) => (await users.getAll({ role: 30, limit: 50, page, q } as any)).data.map((u: any) => u.id);
  const [p1, p2] = [await find('хайлт'), await find('хайлт', 2)];
  check('S1 хуудаслалт: 60 мөр, давхардалгүй', [p1.length, p2.length, new Set([...p1, ...p2]).size], [50, 10, 60]);
  check('S2 и-мэйлийн хэсэг, утас, овог нэрээр', [await find('find7@'), await find('880033'), (await find('бат дорж')).length, await find('байхгүй')], [[1007], [1033], 50, []]);

  // public QR: price 0 ч купоны тооноос хэтрэхгүй
  const usDao = new UserServiceDao(ds);
  const us: any = new (UserServiceService as any)(usDao, null, null, { create: async () => 'X' }, { findByServiceAndContact: async () => null, update: async () => null });
  const [{ id: qr }] = await ds.query(`SELECT id FROM "userService" WHERE "couponId"=$1 LIMIT 1`, [race.id]);
  const reg = () => st(() => us.createPublicExam(qr, { firstname: 'a', lastname: 'b' }));
  check('C13 QR бүртгэл купоны 1 эрхээс хэтрэхгүй', [await reg(), await reg()], ['ok', 402]);

  await finish(ds)();
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
