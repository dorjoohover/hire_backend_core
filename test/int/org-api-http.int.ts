/**
 * v1.5.0 №13 — HTTP түвшинд (Nest + express + жинхэнэ Postgres): main.ts-ийн trust proxy, global guard /
 * interceptor / filter-тэй хамт org API зөв ажиллах эсэх.
 *  H1 Swagger /docs/org-api — зөвхөн /org-api/* замууд, X-Api-Key схем.
 *  H2 зөв IP (X-Forwarded-For) → { succeed, payload }, хаасан талбар (phone) хасагдсан.
 *  H3 өөр IP → 403; клиент XFF-ээр зөвшөөрөгдсөн IP хуурамчаар тавьсан ч (Traefik жинхэнийг араас нь залгана) → 403.
 *  H4 JWT-гүй, түлхүүргүй → 401; бусдын кодын PDF → 404; өөрийнх → PDF.
 *  H5 audit_log-д org-api дуудлага түлхүүрийн prefix, IP-тэй.
 *   node test/run-tests.js int org-api
 */
import { Test } from '@nestjs/testing';
import { APP_GUARD, APP_INTERCEPTOR, HttpAdapterHost } from '@nestjs/core';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { OrgApiController } from '../../src/app/org-api/org-api.controller';
import { OrgApiService } from '../../src/app/org-api/org-api.service';
import { OrgApiKeyGuard } from '../../src/app/org-api/org-api.guard';
import { newKey } from '../../src/app/org-api/org-api.access';
import { UserServiceService } from '../../src/app/user.service/user.service.service';
import { ReportPdfService } from '../../src/app/exam/report-pdf.service';
import { JwtAuthGuard } from '../../src/auth/guards/jwt/jwt-auth-guard';
import { RolesGuard } from '../../src/auth/guards/role/role.guard';
import { PostInterceptor } from '../../src/post.interceptor';
import { AuditInterceptor } from '../../src/app/audit-log/audit.interceptor';
import { AllExceptionsFilter } from '../../src/common/all-exceptions.filter';
import { setupSwagger } from '../../src/config/swagger';
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { check, finish, makeDs } from './harness';

(async () => {
  const ds = await makeDs();
  for (const sql of PERF_BOOTSTRAP_STATEMENTS.filter((q) => /org_api_keys|audit_log/.test(q))) await ds.query(sql);
  await ds.query(`INSERT INTO users (id, email, role, wallet, "emailVerified") VALUES (9, 'org@t.mn', 30, 0, true), (10, 'orgb@t.mn', 30, 0, true)`);
  await ds.query(`INSERT INTO assessment (id, name, description, usage, measure, price, duration, "questionCount", type, "createdUser")
    VALUES (1, 'DISC', 'd', 'u', 'm', 0, 0, 0, 10, 1)`);
  await ds.query(`INSERT INTO "userService" (id, price, count, "usedUserCount", status, "userId", "assessmentId") VALUES (700, 0, 5, 2, 20, 9, 1), (800, 0, 1, 1, 20, 10, 1)`);
  await ds.query(`INSERT INTO exam (id, code, "assessmentName", "serviceId", email, phone) VALUES
    (1, 'A-DONE', 'DISC', 700, 'a@x.mn', '99112233'), (2, 'A-NEW', 'DISC', 700, 'b@x.mn', '88112233'), (3, 'B-DONE', 'DISC', 800, 'z@x.mn', '1')`);
  const k = newKey();
  await ds.query(`INSERT INTO org_api_keys ("orgId", prefix, "keyHash", ips, "blockedFields") VALUES (9, $1, $2, '["203.0.113.0/24"]', '["phone"]')`, [k.prefix, k.keyHash]);

  const mod = await Test.createTestingModule({
    controllers: [OrgApiController],
    providers: [
      OrgApiService,
      OrgApiKeyGuard,
      { provide: DataSource, useValue: ds },
      { provide: UserServiceService, useValue: {} },
      { provide: ReportPdfService, useValue: { stream: (code: string, _u: any, res: any) => res.type('application/pdf').send(`PDF:${code}`) } },
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: RolesGuard },
      { provide: APP_INTERCEPTOR, useClass: PostInterceptor },
      { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    ],
  }).compile();
  const app = mod.createNestApplication({ logger: false });
  app.getHttpAdapter().getInstance().set('trust proxy', 1); // main.ts-тэй ижил
  app.setGlobalPrefix('/api/v1');
  const noop: any = new Proxy({}, { get: () => async () => undefined });
  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost), noop, noop));
  setupSwagger(app);
  await app.init();
  const http = app.getHttpServer();

  const doc = (await request(http).get('/docs/org-api-json')).body;
  check('H1 /docs/org-api: зөвхөн org-api замууд + X-Api-Key схем', [
    Object.keys(doc.paths ?? {}).every((p) => p.startsWith('/api/v1/org-api/')),
    Object.keys(doc.paths ?? {}).length,
    doc.components?.securitySchemes?.['org-api-key']?.name,
  ], [true, 6, 'X-Api-Key']);

  const get = (path: string, xff: string, key = k.key) =>
    request(http).get(`/api/v1/org-api/${path}`).set('X-Api-Key', key).set('X-Forwarded-For', xff);
  const ok = await get('exams', '203.0.113.9');
  check('H2 зөв IP → { succeed, payload }, phone хасагдсан, email үлдсэн', [
    ok.status, ok.body.succeed, ok.body.payload?.count, ok.body.payload?.data?.some((e: any) => 'phone' in e), 'email' in (ok.body.payload?.data?.[0] ?? {}),
  ], [200, true, 2, false, true]);

  check('H3 өөр IP → 403; хуурамч XFF (зөвшөөрөгдсөн, жинхэнэ) → 403', [
    (await get('exams', '198.51.100.1')).status,
    (await get('exams', '203.0.113.9, 198.51.100.1')).status,
  ], [403, 403]);

  const pdf = await get('exams/A-DONE/pdf', '203.0.113.9');
  check('H4 түлхүүргүй → 401, бусдын PDF → 404, өөрийнх → PDF', [
    (await request(http).get('/api/v1/org-api/exams').set('X-Forwarded-For', '203.0.113.9')).status,
    (await get('exams/B-DONE/pdf', '203.0.113.9')).status,
    pdf.status, pdf.headers['content-type']?.split(';')[0], String(pdf.body ?? pdf.text).slice(0, 10),
  ], [401, 404, 200, 'application/pdf', 'PDF:A-DONE']);

  await new Promise((r) => setTimeout(r, 300));
  const rows = await ds.query(`SELECT method, path, status, data->>'key' AS key, data->>'ip' AS ip FROM audit_log ORDER BY path`);
  check('H5 audit: амжилттай + алдаатай org-api дуудлага, prefix + IP-тэй', rows.map((r) => [r.path.replace('/api/v1/org-api/', ''), r.status, r.key === k.prefix, r.ip]), [
    ['exams', 200, true, '203.0.113.9'],
    ['exams/A-DONE/pdf', 200, true, '203.0.113.9'],
    ['exams/B-DONE/pdf', 404, true, '203.0.113.9'],
  ]);

  await app.close();
  await finish(ds)();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
