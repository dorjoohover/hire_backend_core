/**
 * v1.5.0 №7 (жинхэнэ Postgres): тест нийлүүлэгч (role 60).
 *  P1 DDL давтан · P2 @SupplierScope-гүй route → татгалзана (deny by default)
 *  P3 өөрийн ноорог тест дээр: асуулт, ангилал, хариулт, дүрэм → OK
 *  P4 бусдын тест / бусдын хариултыг өөрийн асуултад холих / байхгүй id → 403
 *  P5 хянуулахаар илгээсэн (review) тестийг засахгүй, унших OK · P6 төлөв шилжүүлэг атомар
 *  P7 самбар: урилга, тест өгсөн, орлого (устгасан багц ч), ногдох хэсэг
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
}

(async () => {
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

  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
