/**
 * v1.5.0 №3 — admin эрх (@Perm) ба audit log:
 *  H* — hasPermission: null = бүх эрх, жагсаалт = зөвхөн тэр, super / байгууллага хамаарахгүй.
 *  G* — RolesGuard жинхэнэ controller-ийн metadata дээр (ExamController, PdfTemplateController class-level).
 *  U* — PATCH /user/:id: admin эрхээ өөрөө өргөтгөж / super admin-ийг булааж чадахгүй; setPermissions шалгалт.
 *  A* — audit: юуг бичих, нууц талбар далдлах, interceptor амжилт / алдааны мөр.
 *
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/admin-permissions.spec-lite.ts
 */
import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { ForbiddenException } from '@nestjs/common';
import { hasPermission } from '../src/auth/guards/role/permissions';
import { RolesGuard } from '../src/auth/guards/role/role.guard';
import { ExamController } from '../src/app/exam/exam.controller';
import { PdfTemplateController } from '../src/app/pdf-template/pdf-template.controller';
import { UserController } from '../src/app/user/user.controller';
import { AuditInterceptor, redact, shouldAudit } from '../src/app/audit-log/audit.interceptor';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};
const ADM = [40, 50];
const status = async (fn: () => any) => {
  try {
    const r = await fn();
    return r === false ? 403 : 200;
  } catch (e: any) {
    return e?.getStatus?.() ?? `ERR:${e?.message}`;
  }
};

(async () => {
  check('H1 null = бүх эрх, жагсаалтад байгаа = тийм, байхгүй = үгүй', [
    hasPermission({ role: 40, permissions: null }, 'reports.view', ADM),
    hasPermission({ role: 40, permissions: ['reports.view'] }, 'reports.view', ADM),
    hasPermission({ role: 50, permissions: ['tests.edit'] }, 'reports.view', ADM),
    hasPermission({ role: 40, permissions: [] }, 'tests.edit', ADM),
  ], [true, true, false, false]);
  check('H2 super admin / байгууллага / perm-гүй route хамаарахгүй', [
    hasPermission({ role: 10, permissions: [] }, 'reports.view', ADM),
    hasPermission({ role: 30, permissions: [] }, 'reports.view', ADM),
    hasPermission({ role: 40, permissions: [] }, undefined, ADM),
  ], [true, true, true]);

  // ── RolesGuard + бодит controller metadata ──
  const guard = new RolesGuard(new Reflector());
  const ctx = (cls: any, method: string, user: any) => ({
    getHandler: () => cls.prototype[method],
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as any;
  const reportOnly = { id: 2, role: 40, permissions: ['reports.view'] };
  const testsOnly = { id: 3, role: 50, permissions: ['tests.edit'] };
  check('G1 exam/allNew (reports.view): эрхтэй admin 200, эрхгүй tester 403, legacy admin 200, super 200', [
    await status(() => guard.canActivate(ctx(ExamController, 'findAllNew', reportOnly))),
    await status(() => guard.canActivate(ctx(ExamController, 'findAllNew', testsOnly))),
    await status(() => guard.canActivate(ctx(ExamController, 'findAllNew', { id: 4, role: 40, permissions: null }))),
    await status(() => guard.canActivate(ctx(ExamController, 'findAllNew', { id: 1, role: 10, permissions: [] }))),
  ], [200, 403, 200, 200]);
  check('G2 exam/pdf/:code: байгууллага эрхгүй ч татна (perm зөвхөн admin-д), tests-only admin 403', [
    await status(() => guard.canActivate(ctx(ExamController, 'requestPdf', { id: 9, role: 30 }))),
    await status(() => guard.canActivate(ctx(ExamController, 'requestPdf', testsOnly))),
  ], [200, 403]);
  check('G3 pdf-template (class-level tests.edit): reports-only admin 403, tests admin 200', [
    await status(() => guard.canActivate(ctx(PdfTemplateController, 'findAll', reportOnly))),
    await status(() => guard.canActivate(ctx(PdfTemplateController, 'findAll', testsOnly))),
  ], [403, 200]);
  check('G4 role шалгалт хэвээр: client pdf-template → 403', await status(() => guard.canActivate(ctx(PdfTemplateController, 'findAll', { id: 8, role: 20 }))), 403);

  // ── PATCH /user/:id ба setPermissions ──
  const updates: any[] = [];
  const users: Record<string, any> = { '1': { id: 1, role: 10 }, '5': { id: 5, role: 40 }, '7': { id: 7, role: 20 } };
  const ctrl = new UserController({ getUser: async (id: string) => users[id], update: async (id: number, b: any) => (updates.push([id, b]), b) } as any, {} as any);
  const noUsers = { id: 5, role: 40, permissions: ['reports.view'] };
  const withUsers = { id: 5, role: 40, permissions: ['users.manage'] };
  check('U1 users.manage-гүй admin бусдыг засаж чадахгүй, өөрийгөө засна', [
    await status(() => ctrl.update('7', { firstname: 'x' } as any, { user: noUsers })),
    await status(() => ctrl.update('5', { firstname: 'x' } as any, { user: noUsers })),
  ], [403, 200]);
  check('U2 users.manage-тэй admin client-ийг засна, super admin-ийн бүртгэлийг (и-мэйл) засаж чадахгүй', [
    await status(() => ctrl.update('7', { firstname: 'y' } as any, { user: withUsers })),
    await status(() => ctrl.update('1', { email: 'evil@x.mn' } as any, { user: withUsers })),
  ], [200, 403]);
  updates.length = 0;
  await ctrl.update('5', { firstname: 'z', permissions: ['reports.view', 'tests.edit', 'users.manage'], role: 10 } as any, { user: noUsers });
  check('U3 өөрийн permissions / role-ийг өөрчилж чадахгүй (хасагдана)', updates[0], [5, { firstname: 'z' }]);
  updates.length = 0;
  check('U4 setPermissions: буруу түлхүүр → 400, null / давхардал цэвэрлэгдэнэ', [
    await status(() => ctrl.setPermissions('5', { permissions: ['reports.view', 'root'] })),
    await status(() => ctrl.setPermissions('5', { permissions: 'all' as any })),
    await status(() => ctrl.setPermissions('5', { permissions: ['tests.edit', 'tests.edit'] })),
    await status(() => ctrl.setPermissions('5', { permissions: null })),
    updates.map((u) => u[1].permissions),
  ], [400, 400, 200, 200, [['tests.edit'], null]]);

  // ── Audit ──
  check('A1 юуг бичих', [
    shouldAudit('POST', '/assessment', 40), shouldAudit('GET', '/exam/allNew', 40, 'reports.view'), shouldAudit('GET', '/assessment/all', 40),
    shouldAudit('POST', '/pdf-template/preview', 40), shouldAudit('POST', '/assessment', 30), shouldAudit('DELETE', '/user/:id', 10),
  ], [true, true, false, false, false, true]);
  check('A2 нууц талбар далдлагдана, урт текст тасарна', redact({ email: 'a@x.mn', password: 'p', nested: { token: 't', note: 'x'.repeat(400) }, list: Array(25).fill(1) }),
    { email: 'a@x.mn', password: '***', nested: { token: '***', note: `${'x'.repeat(300)}…(400)` }, list: [...Array(20).fill(1), '…+5'] });

  const rows: any[] = [];
  const ds = { getRepository: () => ({ insert: async (r: any) => rows.push(r) }) } as any;
  const icpt = new AuditInterceptor(new Reflector(), ds);
  const httpCtx = (method: string, cls: any, handler: string, user: any, body: any = {}) => ({
    getType: () => 'http',
    getHandler: () => cls.prototype[handler],
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => ({ method, user, route: { path: '/api/v1/x/:id' }, originalUrl: '/api/v1/x/5', params: { id: '5' }, query: {}, body }),
      getResponse: () => ({ statusCode: 201 }),
    }),
  }) as any;
  await lastValueFrom(icpt.intercept(httpCtx('POST', UserController, 'update', { id: 2, email: 'adm@x.mn', role: 40 }, { password: 'secret', firstname: 'A' }), { handle: () => of({ ok: 1 }) }));
  await lastValueFrom(icpt.intercept(httpCtx('POST', UserController, 'update', { id: 3, role: 20 }), { handle: () => of(1) }));
  try {
    await lastValueFrom(icpt.intercept(httpCtx('DELETE', UserController, 'remove', { id: 2, role: 40 }), { handle: () => throwError(() => new ForbiddenException('no')) }));
  } catch {}
  await lastValueFrom(icpt.intercept(httpCtx('GET', ExamController, 'findAllNew', { id: 2, role: 40 }), { handle: () => of([]) }));
  await new Promise((r) => setTimeout(r, 10));
  check('A3 interceptor: admin өөрчлөлт (нууц далд), client алгасна, алдаа 403-ээр, тайлан харсан GET', rows.map((r) => [r.userId, r.method, r.status, r.route, r.data?.body?.password ?? null, r.error ?? null]), [
    [2, 'POST', 201, '/api/v1/x/:id', '***', null],
    [2, 'DELETE', 403, '/api/v1/x/:id', null, 'no'],
    [2, 'GET', 201, '/api/v1/x/:id', null, null],
  ]);

  console.log(failed === 0 ? '\n✅ БҮГД АМЖИЛТТАЙ' : `\n❌ ${failed} тест унасан`);
  process.exit(failed === 0 ? 0 : 1);
})();
