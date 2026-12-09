/**
 * v1.5.0 №5 (жинхэнэ Postgres): шинэ тестийн мэдэгдэл.
 *  N1 DDL давтан · N2 token (хуурамч / баталгаажуулах token хүчингүй) · N3 шалгалт (тест, суваг, role, SMS урт)
 *  N4 dryRun: хүлээн авагчийн шүүлтүүр (татгалзсан, баталгаажаагүй, утсан хаяг, role, утас) + жишээ
 *  N5 товлолт → processor: и-мэйл (unsubscribe header), SMS (Skytel stub), товлосны дараа татгалзсанд явахгүй
 *  N6 unsubscribe: GET = товч (татгалзуулахгүй), POST = татгалзана, буруу token → 400
 *
 *   docker compose -f docker-compose.test.yml up -d && node test/run-tests.js int announce
 */
import http from 'http';
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { UserServiceService } from '../../src/app/user.service/user.service.service';
import { MessageScheduleDao } from '../../src/app/user.service/message-schedule.dao';
import { UserDao } from '../../src/app/user/user.dao';
import { UserController } from '../../src/app/user/user.controller';
import { signEmailToken, signUnsubToken, verifyUnsubToken } from '../../src/utils/email-token';
import { check, finish, makeDs } from './harness';

const status = async (fn: () => any) => {
  try {
    await fn();
    return 200;
  } catch (e: any) {
    return e?.getStatus?.() ?? `ERR:${e?.message}`;
  }
};

(async () => {
  const sms: any[] = [];
  const skytel = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      sms.push(JSON.parse(b));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ success: true, result: { message_id: 1, status: 'ok' } }));
    });
  });
  await new Promise<void>((r) => skytel.listen(0, '127.0.0.1', () => r()));
  process.env.SKYTEL_SMS_TOKEN = 't';
  process.env.SKYTEL_SMS_URL = `http://127.0.0.1:${(skytel.address() as any).port}/send`;
  process.env.WEB = 'https://hire.mn';

  const ds = await makeDs();
  const ddl = PERF_BOOTSTRAP_STATEMENTS.filter((q) => /notifyOptOut|email_logs_type_enum ADD VALUE IF NOT EXISTS '60'/.test(q));
  for (const sql of [...ddl, ...ddl]) await ds.query(sql);
  check('N1 DDL давтан ажилласан', ddl.length, 2);

  check('N2 token: зөв / хуурамч / баталгаажуулах token', [
    verifyUnsubToken(signUnsubToken(42)), verifyUnsubToken(signUnsubToken(42).replace(/^42/, '43')),
    verifyUnsubToken(signEmailToken('a@b.mn')), verifyUnsubToken('42'), verifyUnsubToken(undefined),
  ], [42, null, null, null, null]);

  await ds.query(`INSERT INTO users (id, email, role, wallet, "emailVerified", phone, "notifyOptOut") VALUES
    (1, 'ok@t.mn', 20, 0, true, '9911-2233', false),
    (2, 'out@t.mn', 20, 0, true, '99112234', true),
    (3, 'unver@t.mn', 20, 0, false, NULL, false),
    (4, '88001122@hire.mn', 20, 0, true, '88001122', false),
    (5, 'org@t.mn', 30, 0, true, '123', false),
    (6, 'adm@t.mn', 40, 0, true, '99000000', false)`);
  await ds.query(`INSERT INTO assessment (id, name, description, usage, measure, price, duration, "questionCount", type, "createdUser")
    VALUES (7, 'Стресс', 'd', 'u', 'm', 0, 0, 0, 10, 1)`);

  const mails: any[] = [];
  const schedules = new MessageScheduleDao(ds);
  const svc: UserServiceService = Object.assign(Object.create(UserServiceService.prototype), {
    userDao: new UserDao(ds),
    assessmentDao: { findOne: async (id: number) => (id === 7 ? { id: 7, name: 'Стресс' } : null) },
    schedules,
    mailer: { sendAnnouncement: async (m: any) => void mails.push(m) },
  });
  const adm = { id: 6, role: 40 };
  const base = { assessmentId: 7, email: true, sms: true, roles: [20, 30] };

  check('N3 шалгалт: тест / суваг / role / SMS урт → 400', [
    await status(() => svc.announce({ ...base, assessmentId: 99 }, adm)),
    await status(() => svc.announce({ ...base, email: false, sms: false }, adm)),
    await status(() => svc.announce({ ...base, roles: [40] }, adm)),
    await status(() => svc.announce({ ...base, smsText: 'x'.repeat(161) }, adm)),
  ], [400, 400, 400, 400]);

  const dry: any = await svc.announce({ ...base, dryRun: true }, adm);
  check('N4 dryRun: email = ok + org, sms = ok + 88.. (123 буруу), жишээ', [
    dry.recipients, dry.preview.subject, /Тесттэй танилцах/.test(dry.preview.html), dry.preview.sms,
    (await ds.query(`SELECT count(*)::int n FROM message_schedule`))[0].n,
  ], [{ email: 2, sms: 2 }, 'Шинэ тест: Стресс', true, 'Hire.mn: Shine test "Stress". https://hire.mn/test/7', 0]);

  const r: any = await svc.announce(base, adm);
  await ds.query(`UPDATE users SET "notifyOptOut" = true WHERE id = 5`); // товлосны дараа татгалзсан
  await svc.runDueSchedules();
  const [row] = await ds.query(`SELECT kind, status, result FROM message_schedule WHERE id = $1`, [r.id]);
  check('N5 processor: и-мэйл (unsubscribe header), SMS, татгалзсанд явахгүй', [
    row.kind, row.status, row.result, mails.map((m) => m.to),
    verifyUnsubToken(new URL(mails[0].unsubscribeUrl).searchParams.get('t')), sms.map((s) => s.phone).sort(),
  ], ['announce', 'done', { sms: 2, email: 1, failed: 0, failures: [] }, ['ok@t.mn'], 1, [88001122, 99112233]]);

  const ctrl = new UserController(
    { update: (id: number, dto: any) => ds.query(`UPDATE users SET "notifyOptOut" = $2 WHERE id = $1`, [id, dto.notifyOptOut]) } as any,
    {} as any,
  );
  const fakeRes = () => {
    const o: any = { code: 200 };
    o.status = (c: number) => ((o.code = c), o);
    o.type = () => o;
    o.send = (b: string) => ((o.body = b), o);
    return o;
  };
  const t = signUnsubToken(1);
  const g = await ctrl.unsubscribe(t, { method: 'GET' }, fakeRes());
  const optAfterGet = (await ds.query(`SELECT "notifyOptOut" v FROM users WHERE id = 1`))[0].v;
  const p = await ctrl.unsubscribe(t, { method: 'POST' }, fakeRes());
  const bad = await ctrl.unsubscribe('1.xxx', { method: 'POST' }, fakeRes());
  check('N6 unsubscribe: GET товч, POST татгалзана, буруу → 400', [
    g.code, /<form method="post"/.test(g.body), optAfterGet, p.code,
    (await ds.query(`SELECT "notifyOptOut" v FROM users WHERE id = 1`))[0].v, bad.code,
  ], [200, true, false, 200, true, 400]);

  skytel.close();
  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
