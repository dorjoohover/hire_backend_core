/**
 * v1.5.0 №4 (жинхэнэ Postgres): userService / exam soft delete.
 *  S1 DDL давтан аюулгүй · S2 бусдын шалгалт → 403 · S3 эхлээгүй → эрх буцна, дахин → 404
 *  S4 дууссан → эрх буцахгүй · S5 кодоор хайлт, жагсаалтын тоо устгасныг харахгүй
 *  S6 service → шалгалтуудтай нь, хожуу QPay төлбөр олдоно · S7 admin бусдын service-ийг устгана
 *  S8 сэргээх: эхлээгүй → эрх дахин авна, эрх дууссан / багц устгасан → 409
 *
 *   docker compose -f docker-compose.test.yml up -d && node test/run-tests.js int soft-delete
 */
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { UserServiceDao } from '../../src/app/user.service/user.service.dao';
import { UserServiceService } from '../../src/app/user.service/user.service.service';
import { ExamDao } from '../../src/app/exam/dao/exam.dao';
import { check, finish, makeDs } from './harness';

const status = async (fn: () => any) => {
  try {
    return await fn();
  } catch (e: any) {
    return e?.getStatus?.() ?? `ERR:${e?.message}`;
  }
};

(async () => {
  const ds = await makeDs();
  const ddl = PERF_BOOTSTRAP_STATEMENTS.filter((q) => /ADD COLUMN IF NOT EXISTS "deletedAt"/.test(q));
  for (const sql of [...ddl, ...ddl]) await ds.query(sql);
  check('S1 DDL давтан ажилласан', ddl.length, 2);

  await ds.query(`INSERT INTO users (id, email, role, wallet, "emailVerified") VALUES (9, 'a@t.mn', 30, 0, true), (10, 'b@t.mn', 30, 0, true)`);
  await ds.query(`INSERT INTO assessment (id, name, description, usage, measure, price, duration, "questionCount", type, "createdUser")
    VALUES (1, 'DISC', 'd', 'u', 'm', 0, 0, 0, 10, 1)`);
  await ds.query(`INSERT INTO "userService" (id, price, count, "usedUserCount", status, "userId", "assessmentId", "qpayInvoiceId") VALUES
    (700, 0, 5, 3, 20, 9, 1, 'INV-700'), (800, 0, 2, 1, 20, 10, 1, NULL)`);
  await ds.query(`INSERT INTO exam (id, code, "assessmentName", "serviceId", "userStartDate", "userEndDate") VALUES
    (1, 'A-NEW', 'DISC', 700, NULL, NULL), (2, 'A-DONE', 'DISC', 700, '2026-11-02', '2026-11-02'),
    (3, 'A-RUN', 'DISC', 700, '2026-11-03', NULL), (4, 'B-NEW', 'DISC', 800, NULL, NULL)`);

  const dao = new UserServiceDao(ds);
  const examDao = new ExamDao(ds, {} as any);
  const svc: UserServiceService = Object.assign(Object.create(UserServiceService.prototype), { dao, examDao });
  const orgA = { id: 9, role: 30 };
  const used = async (id: number) => (await ds.query(`SELECT "usedUserCount" n FROM "userService" WHERE id = $1`, [id]))[0].n;

  check('S2 бусдын шалгалт → 403', await status(() => svc.removeExam('B-NEW', orgA)), 403);

  const r1 = await svc.removeExam('A-NEW', orgA);
  check('S3 эхлээгүй → эрх буцна (3→2), дахин → 404', [r1, await used(700), await status(() => svc.removeExam('A-NEW', orgA))], [
    { deleted: true, seatReturned: true }, 2, 404,
  ]);

  const r2 = await svc.removeExam('A-DONE', orgA);
  check('S4 дууссан → эрх буцахгүй', [r2, await used(700)], [{ deleted: true, seatReturned: false }, 2]);

  check('S5 код / жагсаалт устгасныг харахгүй', [
    await examDao.findByCode('A-DONE'), await examDao.findByCodeOnly('A-NEW'), await dao.countApplicantsByUser(9),
    // мөрүүд DB-д үлдэнэ (soft):
    (await ds.query(`SELECT count(*)::int n FROM exam WHERE "serviceId" = 700`))[0].n,
  ], [null, null, 1, 3]);

  const r3 = await svc.removeService(700, orgA);
  check('S6 service → үлдсэн 1 шалгалттай нь, findForPayment null, хожуу QPay олдоно', [
    r3, await dao.findForPayment(700), (await dao.findByInvoice('INV-700'))?.id, await examDao.findByCode('A-RUN'),
  ], [{ deleted: true, exams: 1 }, null, 700, null]);

  check('S7 байгууллага бусдынхыг → 403, admin → устгана', [
    await status(() => svc.removeService(800, orgA)), await svc.removeService(800, { id: 1, role: 40 }),
  ], [403, { deleted: true, exams: 1 }]);

  await ds.query(`INSERT INTO "userService" (id, price, count, "usedUserCount", status, "userId", "assessmentId") VALUES (900, 0, 1, 0, 20, 9, 1)`);
  await ds.query(`INSERT INTO exam (id, code, "assessmentName", "serviceId", "userStartDate", "userEndDate", "deletedAt") VALUES
    (5, 'C-NEW', 'DISC', 900, NULL, NULL, now()), (6, 'C-NEW2', 'DISC', 900, NULL, NULL, now()),
    (7, 'C-DONE', 'DISC', 900, '2026-11-02', '2026-11-02', now())`);
  check('S8 сэргээх: эхлээгүй → эрх авна (0→1), эрх дууссан → 409, дууссан → эрх авахгүй, дахин → 404, багц устгасан → 409', [
    await svc.restoreExam('C-NEW'), await used(900), await status(() => svc.restoreExam('C-NEW2')),
    await svc.restoreExam('C-DONE'), await used(900),
    await status(() => svc.restoreExam('C-NEW')), await status(() => svc.restoreExam('A-RUN')),
    (await examDao.findByCode('C-NEW'))?.code,
  ], [{ restored: true, seatTaken: true }, 1, 409, { restored: true, seatTaken: false }, 1, 404, 409, 'C-NEW']);

  const list = await examDao.findAllNew(1, 50, {} as any, 'createdAt', 'DESC');
  const byCode = new Map(list.items.map((r: any) => [r.code, r]));
  check('S9 admin жагсаалт устгасныг deletedAt-тай буцаана (сэргээх товч)', [
    !!byCode.get('C-NEW2')?.deletedAt, byCode.get('C-NEW')?.deletedAt ?? null,
  ], [true, null]);

  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
