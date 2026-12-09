/**
 * v1.5.0 №3 (жинхэнэ Postgres): audit_log DDL давтан аюулгүй, interceptor бичнэ, /audit-log шүүлтүүр,
 * users.permissions (jsonb) хадгалагдаж JWT-ийн хэрэглэгчид (getByEmail) уншигдана.
 *
 *   TEST_DATABASE_URL=… npx ts-node -P tsconfig.json -r tsconfig-paths/register test/int/audit-log.int.ts
 */
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { AuditInterceptor } from '../../src/app/audit-log/audit.interceptor';
import { AuditLogController } from '../../src/app/audit-log/audit-log.controller';
import { UserDao } from '../../src/app/user/user.dao';
import { UserEntity } from '../../src/app/user/entities/user.entity';
import { check, finish, makeDs } from './harness';

(async () => {
  const ds = await makeDs();
  for (const sql of PERF_BOOTSTRAP_STATEMENTS.filter((q) => /audit_log|users ADD COLUMN IF NOT EXISTS permissions/.test(q))) {
    await ds.query(sql);
    await ds.query(sql);
  }
  check('D1 DDL давтан ажилласан (audit_log + users.permissions)', (await ds.query(`SELECT count(*)::int n FROM information_schema.columns WHERE (table_name='audit_log') OR (table_name='users' AND column_name='permissions')`))[0].n, 13);

  const u = await ds.getRepository(UserEntity).save({ email: 'adm@t.mn', role: 40, wallet: 0, permissions: ['reports.view'] } as any);
  const back = await new UserDao(ds).getByEmail('adm@t.mn');
  check('D2 permissions jsonb → JWT-ийн хэрэглэгчид уншигдана', back?.permissions, ['reports.view']);

  const icpt = new AuditInterceptor(new Reflector(), ds);
  const ctx = (method: string, path: string, body: any) => ({
    getType: () => 'http',
    getHandler: () => function h() {},
    getClass: () => class C {},
    switchToHttp: () => ({
      getRequest: () => ({ method, user: { id: u.id, email: u.email, role: 40 }, route: { path }, originalUrl: path, params: {}, query: {}, body }),
      getResponse: () => ({ statusCode: 200 }),
    }),
  }) as any;
  await lastValueFrom(icpt.intercept(ctx('POST', '/api/v1/assessment', { name: 'A', password: 'x' }), { handle: () => of(1) }));
  await lastValueFrom(icpt.intercept(ctx('DELETE', '/api/v1/blog/9', {}), { handle: () => of(1) }));
  await new Promise((r) => setTimeout(r, 200));

  const ctrl = new AuditLogController(ds);
  const all = await ctrl.list({ page: 1, limit: 10 } as any);
  const del = await ctrl.list({ page: 1, limit: 10, method: 'delete' } as any);
  const byPath = await ctrl.list({ page: 1, limit: 10, path: 'assess', user: String(u.id) } as any);
  check('D3 /audit-log: шинэ нь эхэнд, method / path / user шүүлтүүр, нууц далд', [
    all.count, all.data.map((r) => r.method), del.data.map((r) => r.path), byPath.count, byPath.data[0]?.data?.body,
  ], [2, ['DELETE', 'POST'], ['/api/v1/blog/9'], 1, { name: 'A', password: '***' }]);

  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
