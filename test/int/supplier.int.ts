/**
 * v1.5.0 №7 (жинхэнэ Postgres): тест нийлүүлэгч (role 60).
 *  P1 DDL давтан · P2 @SupplierScope-гүй route → татгалзана (deny by default)
 *  P3 өөрийн ноорог тест дээр: асуулт, ангилал, хариулт, дүрэм → OK
 *  P4 бусдын тест / бусдын хариултыг өөрийн асуултад холих / байхгүй id → 403
 *  P5 хянуулахаар илгээсэн (review) тестийг засахгүй, унших OK · P6 төлөв шилжүүлэг атомар
 *  P7 самбар: урилга, тест өгсөн, орлого (устгасан багц ч), ногдох хэсэг
 *  P8 нийлүүлэгчийн орчин (SUPPLIER_ENV): Studio — өөрийн загвар / хувьсагч / preview л; бусдынх, өөр тест рүү зөөх → 403
 *  P9 prod (SUPPLIER_ENV-гүй): нийлүүлэгч засахгүй; холбоостой (sourceAssessmentId) тестийн агуулгыг admin ч засахгүй
 *  P10 тооцоо: сар (УБ цаг), хаахад хувийг хадгална, давхар / дуусаагүй сар → татгалзана, шилжүүлэг → үлдэгдэл
 *
 *   docker compose -f docker-compose.test.yml up -d && node test/run-tests.js int supplier
 */
import { Reflector } from '@nestjs/core';
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { RolesGuard } from '../../src/auth/guards/role/role.guard';
import { Roles } from '../../src/auth/guards/role/role.decorator';
import { Role } from '../../src/auth/guards/role/role.enum';
import { SupplierScope } from '../../src/auth/guards/role/supplier-scope';
import { AssessmentDao } from '../../src/app/assessment/dao/assessment.dao';
import { AssessmentService } from '../../src/app/assessment/assessment.service';
import { check, finish, makeDs } from './harness';

class C {
  @Roles(Role.admin) plain() {}
  @Roles(Role.admin) @SupplierScope('assessment:param') assessment() {}
  @Roles(Role.admin) @SupplierScope('assessment:param:read') read() {}
  @Roles(Role.admin) @SupplierScope('questionAll:body') all() {}
  @Roles(Role.admin) @SupplierScope('category:body') category() {}
  @Roles(Role.admin) @SupplierScope('question:param') question() {}
  @Roles(Role.admin) @SupplierScope('answers:body') answers() {}
  @Roles(Role.admin) @SupplierScope('rule:body') rule() {}
  @Roles(Role.admin) @SupplierScope('create') create() {}
  @Roles(Role.supplier, Role.admin) dash() {}
  @Roles(Role.admin) @SupplierScope('shared') shared() {}
  @Roles(Role.admin) @SupplierScope('template:param') tpl() {}
  @Roles(Role.admin) @SupplierScope('template:param:read') tplRead() {}
  @Roles(Role.admin) @SupplierScope('template:body') tplNew() {}
  @Roles(Role.admin) @SupplierScope('assessment:aparam') vars() {}
  @Roles(Role.admin) @SupplierScope('assessment:query:read') list() {}
  @Roles(Role.admin) @SupplierScope('preview:body:read') preview() {}
  @Roles(Role.admin) @SupplierScope('exam:param:read') exam() {}
  @Roles(Role.admin) @SupplierScope('formule:param:read') formule() {}
}

(async () => {
  process.env.SUPPLIER_ENV = '1'; // P1–P8: нийлүүлэгчийн орчин
  const ds = await makeDs();
  const ddl = PERF_BOOTSTRAP_STATEMENTS.filter((q) => /"reviewStatus"|"reviewNote"|"supplierShare"/.test(q));
  for (const sql of [...ddl, ...ddl]) await ds.query(sql);
  check('P1 DDL давтан ажилласан', ddl.length, 3);

  await ds.query(`INSERT INTO users (id, email, role, wallet, "emailVerified") VALUES (7, 'sup@t.mn', 60, 0, true), (8, 'sup2@t.mn', 60, 0, true), (9, 'org@t.mn', 30, 0, true)`);
  const A = `INSERT INTO assessment (id, name, description, usage, measure, price, duration, "questionCount", type, "createdUser", "reviewStatus", "supplierShare") VALUES`;
  await ds.query(`${A} (1, 'Own', 'd', 'u', 'm', 0, 0, 0, 10, 7, 'draft', NULL), (2, 'Other', 'd', 'u', 'm', 0, 0, 0, 10, 8, 'draft', NULL),
    (3, 'InReview', 'd', 'u', 'm', 0, 0, 0, 10, 7, 'review', NULL), (4, 'Sold', 'd', 'u', 'm', 0, 0, 0, 10, 7, 'approved', 30)`);
  await ds.query(`INSERT INTO "questionCategory" (id, name, "assessmentId", "questionCount", status, "createdUser") VALUES
    (11, 'c', 1, 0, 10, 7), (21, 'c', 2, 0, 10, 8), (31, 'c', 3, 0, 10, 7)`);
  await ds.query(`INSERT INTO question (id, name, "categoryId", type, status, "orderNumber") VALUES
    (101, 'q', 11, 10, 10, 1), (201, 'q', 21, 10, 10, 1), (301, 'q', 31, 10, 10, 1)`);
  await ds.query(`INSERT INTO "questionAnswer" (id, value, "questionId", "orderNumber") VALUES (1001, 'a', 101, 1), (2001, 'a', 201, 1)`);

  const guard = new RolesGuard(new Reflector(), ds);
  const sup = { id: 7, role: 60, app: 'admin' };
  const run = async (m: keyof C, req: { params?: any; body?: any }, user: any = sup) => {
    const ctx: any = {
      getHandler: () => C.prototype[m],
      getClass: () => C,
      switchToHttp: () => ({ getRequest: () => ({ user, params: {}, body: {}, ...req }) }),
    };
    try {
      return (await guard.canActivate(ctx)) ? 200 : 403;
    } catch (e: any) {
      return e?.getStatus?.() ?? `ERR:${e?.message}`;
    }
  };

  check('P2 scope-гүй route → татгалзана; admin хэвээр', [await run('plain', {}), await run('plain', {}, { id: 1, role: 40, app: 'admin' })], [403, 200]);

  check('P3 өөрийн ноорог: тест, bulk асуулт, ангилал, асуулт устгах, хариулт, дүрэм, шинэ тест', [
    await run('assessment', { params: { id: '1' } }),
    await run('all', { body: { category: 11, id: 101, question: { category: 11 }, answers: [{ answer: { id: 1001 } }, { answer: {} }] } }),
    await run('category', { body: { assessment: 1 } }),
    await run('question', { params: { id: '101' } }),
    await run('answers', { params: { matrix: '1' }, body: { data: [1001] } }),
    await run('rule', { body: { targetQuestionId: 101, dependsOnQuestionId: 101, dependsOnAnswerId: 1001 } }),
    await run('create', {}),
  ], [200, 200, 200, 200, 200, 200, 200]);

  check('P4 бусдынх / холих / байхгүй id → 403', [
    await run('assessment', { params: { id: '2' } }),
    await run('all', { body: { category: 11, answers: [{ answer: { id: 2001 } }] } }), // бусдын хариулт өөрийн асуултад
    await run('all', { body: { category: 11, id: 201 } }),
    await run('category', { body: { id: 21, assessment: 1 } }),
    await run('question', { params: { id: '999' } }),
    await run('answers', { params: { matrix: '1' }, body: { data: [1001, 2001] } }),
    await run('assessment', { params: {} }),
    await run('assessment', { params: { id: '1' } }, { id: 8, role: 60, app: 'admin' }),
  ], [403, 403, 403, 403, 403, 403, 403, 403]);

  check('P5 review төлөвтэй: засах 403, унших 200', [
    await run('assessment', { params: { id: '3' } }), await run('question', { params: { id: '301' } }), await run('read', { params: { id: '3' } }),
  ], [403, 403, 200]);

  const svc: AssessmentService = Object.assign(Object.create(AssessmentService.prototype), {
    dao: new AssessmentDao(ds, {} as any),
    cache: { del: () => undefined },
  });
  const st = async (fn: () => any) => {
    try {
      return await fn();
    } catch (e: any) {
      return e?.getStatus?.() ?? `ERR:${e?.message}`;
    }
  };
  check('P6 draft → review → approved (хувь), давхар → 409', [
    await svc.setReview(1, ['draft', 'rejected'], { reviewStatus: 'review' }),
    await st(() => svc.setReview(1, ['draft', 'rejected'], { reviewStatus: 'review' })),
    await svc.setReview(1, ['review'], { reviewStatus: 'approved', supplierShare: 40 }),
    (await ds.query(`SELECT "reviewStatus", "supplierShare" FROM assessment WHERE id = 1`))[0],
  ], [{ id: 1, reviewStatus: 'review' }, 409, { id: 1, reviewStatus: 'approved', supplierShare: 40 }, { reviewStatus: 'approved', supplierShare: 40 }]);

  await ds.query(`INSERT INTO "userService" (id, price, count, "usedUserCount", status, "userId", "assessmentId", "deletedAt") VALUES
    (1, 100000, 10, 3, 20, 9, 4, NULL), (2, 50000, 5, 0, 20, 9, 4, now()), (3, 99999, 5, 0, 10, 9, 4, NULL)`);
  await ds.query(`INSERT INTO exam (code, "assessmentName", "serviceId", "assessmentId", "userEndDate", "isPreview") VALUES
    ('x1', 'Sold', 1, 4, now(), false), ('x2', 'Sold', 1, 4, NULL, false), ('x3', 'Sold', 1, 4, now(), true)`);
  const stats = await svc.supplierStats(7);
  check('P7 самбар: урилга 2, өгсөн 1, орлого 150000 (pending-гүй), 30% → 45000', [
    stats.tests.find((t: any) => t.id === 4), stats.total,
  ], [
    { id: 4, name: 'Sold', status: null, reviewStatus: 'approved', reviewNote: null, supplierShare: 30, invited: 2, completed: 1, revenue: '150000', supplierAmount: 45000 },
    { invited: 2, completed: 1, revenue: 150000, supplierAmount: 45000 },
  ]);

  await ds.query(`INSERT INTO pdf_template (id, name, "assessmentId") VALUES (51, 'own', 1), (52, 'other', 2)`);
  await ds.query(`INSERT INTO exam (code, "assessmentName", "assessmentId", "isPreview") VALUES ('p1', 'Own', 1, true), ('o2', 'Other', 2, false)`);
  await ds.query(`UPDATE assessment SET "reviewStatus" = 'draft' WHERE id = 1`);
  check('P8 Studio: өөрийнх OK; бусдынх / өөр тест рүү зөөх / тест заагаагүй / бусдын шалгалтаар preview → 403', [
    await run('shared', {}),
    await run('tpl', { params: { id: '51' }, body: { name: 'x' } }),
    await run('tplRead', { params: { id: '51' } }),
    await run('tplNew', { body: { assessmentId: 1 } }),
    await run('vars', { params: { assessmentId: '1' } }),
    await run('list', { query: { assessmentId: '1' } } as any),
    await run('preview', { body: { template: { assessmentId: 1 }, examCode: 'p1' } }),
    await run('exam', { params: { code: 'p1' } }),
    await run('tpl', { params: { id: '52' } }),
    await run('tpl', { params: { id: '51' }, body: { assessmentId: 2 } }),
    await run('tplNew', { body: {} }),
    await run('list', { query: {} } as any),
    await run('preview', { body: { template: { assessmentId: 1 }, examCode: 'o2' } }),
    await run('exam', { params: { code: 'o2' } }),
  ], [200, 200, 200, 200, 200, 200, 200, 200, 403, 403, 403, 403, 403, 403]);

  await ds.query(`UPDATE assessment SET formule = CASE id WHEN 1 THEN 61 WHEN 2 THEN 62 END WHERE id IN (1, 2)`);
  check('P8b томьёо: өөрийн тестийнх унших 200, бусдынх / холбогдоогүй 403', [
    await run('formule', { params: { id: '61' } }),
    await run('formule', { params: { id: '62' } }),
    await run('formule', { params: { id: '63' } }),
  ], [200, 403, 403]);

  delete process.env.SUPPLIER_ENV; // P9: prod
  await ds.query(`UPDATE assessment SET "sourceAssessmentId" = 77 WHERE id = 2`);
  const admin = { id: 1, role: 40, app: 'admin' };
  check('P9 prod: нийлүүлэгч засахгүй (самбар хэвээр); холбоостой тестийн агуулга admin-д 403, тест өөрөө (үнэ) / унших / холбоосгүй нь 200', [
    await run('assessment', { params: { id: '1' } }),
    await run('dash', {}, sup),
    await run('question', { params: { id: '201' } }, admin),
    await run('tpl', { params: { id: '52' } }, admin),
    await run('vars', { params: { assessmentId: '2' } }, admin),
    await run('assessment', { params: { id: '2' } }, admin),
    await run('read', { params: { id: '2' } }, admin),
    await run('question', { params: { id: '101' } }, admin),
  ], [403, 200, 403, 403, 403, 200, 200, 200]);

  const patch = (id: string, body: any) => run('assessment', { params: { id }, body, method: 'PATCH' } as any, admin);
  check('P9b prod PATCH холбоостой тест: томьёо / тайлан 403; үнэ, төлөв, нэр 200; холбоосгүй тестэд томьёо 200', [
    await patch('2', { formule: 5 }),
    await patch('2', { report: 10, price: 1000 }),
    await patch('2', { price: 1000, status: 20, name: 'x', supplierShare: 30 }),
    await patch('1', { formule: 5 }),
  ], [403, 403, 200, 200]);

  for (const q of PERF_BOOTSTRAP_STATEMENTS.filter((q) => /supplier_(month_close|payout)/.test(q))) await ds.query(q);
  // P10: 2025-03 (УБ) — 03-31 17:00 UTC = 04-01 01:00 УБ тул 4-р сард
  await ds.query(`INSERT INTO "userService" (id, price, count, "usedUserCount", status, "userId", "assessmentId", "createdAt") VALUES
    (11, 20000, 1, 0, 20, 9, 4, '2025-03-10 04:00'), (12, 30000, 1, 0, 20, 9, 4, '2025-03-31 15:59'),
    (13, 70000, 1, 0, 20, 9, 4, '2025-03-31 17:00'), (14, 90000, 1, 0, 10, 9, 4, '2025-03-15 04:00')`);
  const pre = await svc.supplierLedger(7, '2025-03');
  const cl = await svc.closeSupplierMonth(7, '2025-03', 1);
  await ds.query(`UPDATE assessment SET "supplierShare" = 50 WHERE id = 4`);
  const after = await svc.supplierLedger(7, '2025-03');
  const pay = await svc.addSupplierPayout(7, { amount: 10000, paidAt: '2025-04-05', note: 'хаан банк' }, 1);
  const bal = (await svc.supplierLedger(7, '2025-04')).balance;
  await svc.removeSupplierPayout(pay.id);
  const [{ now }] = await ds.query(`SELECT to_char(now() AT TIME ZONE 'Asia/Ulaanbaatar', 'YYYY-MM') AS now`);
  check('P10 тооцоо: 3-р сар 50000 × 30%; хаасны дараа хувь 50 болсон ч 15000 хэвээр; үлдэгдэл; алдаанууд', [
    pre.closed, pre.lines,
    [cl.revenue, cl.amount], [after.closed != null, after.total], (await svc.supplierLedger(7, '2025-04')).total,
    bal, (await svc.supplierLedger(7, '2025-04')).balance.paid,
    await st(() => svc.closeSupplierMonth(7, '2025-03', 1)), await st(() => svc.closeSupplierMonth(7, now, 1)),
    await st(() => svc.supplierLedger(7, '2025-13')), await st(() => svc.supplierLedger(9, '2025-03')),
    await st(() => svc.addSupplierPayout(7, { amount: -5, paidAt: '2025-04-05' }, 1)), await st(() => svc.removeSupplierPayout(99999)),
  ], [
    null, [{ assessmentId: 4, name: 'Sold', share: 30, revenue: 50000, amount: 15000 }],
    [50000, 15000], [true, { revenue: 50000, amount: 15000 }], { revenue: 70000, amount: 35000 },
    { earned: 15000, paid: 10000, due: 5000 }, 0,
    409, 400, 400, 404, 400, 404,
  ]);

  check('P11 хаасан сарыг дахин нээх → урьдчилсан (одоогийн 50%), дахин нээх 404, дахин хаана', [
    await svc.reopenSupplierMonth(7, '2025-03'),
    (await svc.supplierLedger(7, '2025-03')).closed,
    (await svc.supplierLedger(7, '2025-03')).total,
    await st(() => svc.reopenSupplierMonth(7, '2025-03')),
    (await svc.closeSupplierMonth(7, '2025-03', 1)).amount,
  ], [{ month: '2025-03' }, null, { revenue: 50000, amount: 25000 }, 404, 25000]);

  // Нээлттэй endpoint-ууд entity-г шууд буцаадаг тул эдгээр багана ORM уншилтад гарах ёсгүй.
  await ds.query(`UPDATE assessment SET "reviewNote" = 'нууц', status = 10 WHERE id = 4`);
  const dao = new AssessmentDao(ds, { countQuestionCategory: async () => 0 } as any);
  const one: any = await dao.findOne(4);
  const listed: any = (await dao.find(1, 10)).items.find((a: any) => a.id === 4);
  await dao.updatePoint(4);
  check('P12 supplierShare / reviewNote нээлттэй уншилтад гарахгүй; хадгалахад устахгүй', [
    one.name, one.supplierShare, one.reviewNote, listed && ['supplierShare', 'reviewNote'].some((k) => k in listed),
    (await ds.query(`SELECT "supplierShare", "reviewNote" FROM assessment WHERE id = 4`))[0],
  ], ['Sold', undefined, undefined, false, { supplierShare: 50, reviewNote: 'нууц' }]);

  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
