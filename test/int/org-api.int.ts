/**
 * v1.5.0 №13 (жинхэнэ Postgres + Redis): байгууллагын API.
 *  O1–O6 — өгөгдөл: зөвхөн өөрийн байгууллагынх, төлөв, since, үр дүн + задаргаа, бусдын код → 404.
 *  K1–K6 — түлхүүр: олгох (нэг л удаа харагдана, hash хадгална) → guard → IP → scope → цуцлах → 401, хурдны хязгаар.
 *
 *   docker compose -f docker-compose.test.yml up -d && node test/run-tests.js int org-api
 */
process.env.REDIS_HOST ??= '127.0.0.1';
process.env.REDIS_PORT ??= '56379';
process.env.ORG_API_RATE_PER_MIN = '3';

import { Reflector } from '@nestjs/core';
import Redis from 'ioredis';
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { hit } from '../../src/auth/guards/rate-limit/rate-limit.guard';
import { OrgApiService } from '../../src/app/org-api/org-api.service';
import { OrgApiKeyGuard } from '../../src/app/org-api/org-api.guard';
import { OrgApiKeysController } from '../../src/app/org-api/org-api-keys.controller';
import { OrgApiController } from '../../src/app/org-api/org-api.controller';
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
  const ds = await makeDs();
  for (const sql of PERF_BOOTSTRAP_STATEMENTS.filter((q) => /org_api_keys/.test(q))) {
    await ds.query(sql);
    await ds.query(sql);
  }
  await ds.query(`INSERT INTO users (id, email, role, wallet, "emailVerified", "organizationName") VALUES
    (9, 'org@t.mn', 30, 5000, true, 'Org A'), (10, 'orgb@t.mn', 30, 0, true, 'Org B'), (11, 'client@t.mn', 20, 0, true, null)`);
  await ds.query(`INSERT INTO assessment (id, name, description, usage, measure, price, duration, "questionCount", type, "createdUser")
    VALUES (1, 'DISC', 'd', 'u', 'm', 0, 0, 0, 10, 1)`);
  await ds.query(`INSERT INTO "userService" (id, price, count, "usedUserCount", status, "userId", "assessmentId") VALUES
    (700, 0, 5, 3, 20, 9, 1), (701, 0, 9, 0, 10, 9, 1), (800, 0, 2, 1, 20, 10, 1)`);
  await ds.query(`INSERT INTO exam (id, code, "assessmentName", "serviceId", email, firstname, "createdAt", "userStartDate", "userEndDate", "endDate") VALUES
    (1, 'A-DONE', 'DISC', 700, 'a@x.mn', 'Ану', '2026-11-01', '2026-11-02T10:00:00Z', '2026-11-02T10:30:00Z', NULL),
    (2, 'A-NEW',  'DISC', 700, 'b@x.mn', 'Бат', '2026-12-01', NULL, NULL, '2099-01-01'),
    (3, 'A-OLD',  'DISC', 700, NULL, NULL, '2026-01-01', NULL, NULL, '2026-02-01'),
    (4, 'B-DONE', 'DISC', 800, 'z@x.mn', 'Зул', '2026-11-01', '2026-11-03T10:00:00Z', '2026-11-03T10:30:00Z', NULL)`);
  await ds.query(`INSERT INTO result (id, code, "assessmentName", lastname, firstname, type, assessment, "limit", duration, total, point, result) VALUES
    (1, 'A-DONE', 'DISC', 'x', 'y', 10, 1, 0, 0, 120, 44, 'D'), (2, 'B-DONE', 'DISC', 'x', 'y', 10, 1, 0, 0, 1, 1, 'C')`);
  await ds.query(`INSERT INTO "resultDetail" (value, cause, category, "resultId") VALUES ('44', 'тайлбар', 'D', 1), ('30', NULL, 'I', 1)`);

  const svc = new OrgApiService(ds, {} as any);
  const A = { id: 9, email: 'org@t.mn' };

  const acc = await svc.account(A);
  check('O1 account: зөвхөн төлөгдсөн (status 20) худалдан авалт, үлдэгдэл', [acc.organization, acc.services.map((s) => [s.id, s.remaining])], [
    { id: 9, name: 'Org A', wallet: 5000 },
    [[700, 2]],
  ]);
  const ex = await svc.exams(A, {});
  check('O2 exams: зөвхөн өөрийнх, төлөв (completed / notStarted / expired)', ex.data.map((e) => [e.code, e.status, e.hasResult]), [
    ['A-OLD', 'expired', false],
    ['A-NEW', 'notStarted', false],
    ['A-DONE', 'completed', true],
  ]);
  check('O3 exams: status / since шүүлтүүр, буруу status → 400', [
    (await svc.exams(A, { status: 'completed,expired' })).data.map((e) => e.code),
    (await svc.exams(A, { since: '2026-11-15T00:00:00Z' })).data.map((e) => e.code),
    await status(() => svc.exams(A, { status: 'done' })),
    await status(() => svc.exams(A, { since: 'өчигдөр' })),
  ], [['A-OLD', 'A-DONE'], ['A-NEW'], 400, 400]);
  const rs = await svc.results(A, {});
  check('O4 results: дууссан + үр дүн + задаргаа', [rs.count, rs.data[0].code, rs.data[0].result.point, rs.data[0].details], [
    1, 'A-DONE', 44, [{ category: 'D', value: '44', cause: 'тайлбар' }, { category: 'I', value: '30', cause: null }],
  ]);
  check('O5 results since (дууссаны дараах) → хоосон', (await svc.results(A, { since: '2026-11-02T10:30:00Z' })).count, 0);
  check('O6 бусдын код: result / PDF эзэмшил → 404, өөрийнх → OK', [
    await status(() => svc.result(A, 'B-DONE')),
    await status(() => svc.assertOwnsExam(A, 'B-DONE')),
    await status(() => svc.assertOwnsExam(A, 'A-NEW')),
  ], [404, 404, 200]);

  // ── Түлхүүр ──
  const keys = new OrgApiKeysController(ds);
  check('K1 олгох: байгууллага биш → 400, IP-гүй → 400, буруу CIDR → 400', [
    await status(() => keys.create({ orgId: 11, ips: ['1.2.3.4'] }, { user: { id: 1 } })),
    await status(() => keys.create({ orgId: 9 }, { user: { id: 1 } })),
    await status(() => keys.create({ orgId: 9, ips: ['10.0.0.0/33'] }, { user: { id: 1 } })),
  ], [400, 400, 400]);
  const made: any = await keys.create({ orgId: 9, name: 'ERP', ips: ['203.0.113.0/24'], blockedScopes: ['invites.write'], blockedFields: ['phone'] }, { user: { id: 1 } });
  const [stored] = await ds.query(`SELECT "keyHash" FROM org_api_keys WHERE id = $1`, [made.id]);
  const listed: any[] = await keys.list('9');
  check('K2 түлхүүр нэг л удаа: хариунд key, DB-д зөвхөн hash, жагсаалтад hash байхгүй', [
    /^hk_[0-9a-f]{10}_/.test(made.key), stored.keyHash.length, stored.keyHash.includes(made.key.slice(14)), 'keyHash' in listed[0],
  ], [true, 64, false, false]);

  const guard = new OrgApiKeyGuard(ds, new Reflector());
  const ctx = (handler: string, headers: any, ip: string) => {
    const req: any = { headers, ip };
    return { req, c: { switchToHttp: () => ({ getRequest: () => req }), getHandler: () => (OrgApiController.prototype as any)[handler], getClass: () => OrgApiController } as any };
  };
  const ok = ctx('exams', { 'x-api-key': made.key }, '::ffff:203.0.113.7');
  await guard.canActivate(ok.c);
  check('K3 зөв түлхүүр + IP → req.user = байгууллага (role 30, org-api), хаасан талбар', [ok.req.user.id, ok.req.user.role, ok.req.user.app, ok.req.orgApi.blockedFields], [9, 30, 'org-api', ['phone']]);
  check('K4 буруу key / өөр IP / хаасан scope / Bearer хэлбэр', [
    await status(() => guard.canActivate(ctx('exams', { 'x-api-key': made.key.slice(0, -1) + (made.key.endsWith('A') ? 'B' : 'A') }, '203.0.113.7').c)),
    await status(() => guard.canActivate(ctx('exams', {}, '203.0.113.7').c)),
    await status(() => guard.canActivate(ctx('exams', { 'x-api-key': made.key }, '198.51.100.1').c)),
    await status(() => guard.canActivate(ctx('invite', { 'x-api-key': made.key }, '203.0.113.7').c)),
  ], [401, 401, 403, 403]);

  // Redis холболт бэлэн болтол хүлээнэ (offline queue унтраалттай — бэлэн биш үед hit шиднэ, guard fail-open болж K5 унана)
  let redisUp = false;
  for (let t = 0; t < 100 && !(redisUp = await hit('warmup', 'x', 1, 1).then(() => true, () => false)); t++) await new Promise((r) => setTimeout(r, 100));
  if (!redisUp) throw new Error(`Redis ${process.env.REDIS_HOST}:${process.env.REDIS_PORT} холбогдсонгүй — docker-compose.test.yml (локал) / CI-ийн redis service`);
  const redis = new Redis({ host: process.env.REDIS_HOST, port: +process.env.REDIS_PORT });
  await redis.del(`rl:org-api:${made.id}`);
  await redis.quit();
  const codes: any[] = [];
  for (let i = 0; i < 5; i++) codes.push(await status(() => guard.canActivate(ctx('account', { authorization: `Bearer ${made.key}` }, '203.0.113.7').c)));
  check('K5 хурдны хязгаар (ORG_API_RATE_PER_MIN=3) → 4 дэх нь 429', codes, [200, 200, 200, 429, 429]);
  const [{ lastUsedAt }] = await ds.query(`SELECT "lastUsedAt" FROM org_api_keys WHERE id = $1`, [made.id]);

  await keys.update(String(made.id), { ips: ['0.0.0.0/0'] });
  await keys.revoke(String(made.id));
  check('K6 lastUsedAt бичигдсэн, цуцалсны дараа 401, давхар цуцлах 404', [
    lastUsedAt != null,
    await status(() => guard.canActivate(ctx('account', { 'x-api-key': made.key }, '1.1.1.1').c)),
    await status(() => keys.revoke(String(made.id))),
  ], [true, 401, 404]);

  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
