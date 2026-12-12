/**
 * v1.5.0 №13 — байгууллагын API (DB-гүй):
 *  A* — түлхүүрийн формат, IP / CIDR (v4, v6, ::ffff:, 0.0.0.0/0, хоосон), талбар хасах.
 *  C* — admin-ий тохиргооны шалгалт (cleanKeyBody).
 *  I* — урилга: шалгалт, createExam → sendLinkToMail дамжуулалт (байгууллагын id-тай).
 *  S* — controller-ийн handler бүр scope-той, JWT биш түлхүүрээр; audit org-api дуудлагыг бичнэ.
 *  K* — Hire Client-ийн үйлчилгээний түлхүүр (X-Client-Key + X-Org-Id).
 *  P* — raw хариултын хүснэгт (pivotAnswers).
 *
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/org-api.spec-lite.ts
 */
import 'reflect-metadata';
import { CLIENT_SCOPES, invalidIps, ipAllowed, newKey, parseKey, SCOPE_KEY, ORG_API_SCOPES, stripFields } from '../src/app/org-api/org-api.access';
import { OrgApiKeyGuard } from '../src/app/org-api/org-api.guard';
import { cleanKeyBody } from '../src/app/org-api/org-api-keys.controller';
import { OrgApiService } from '../src/app/org-api/org-api.service';
import { OrgApiController } from '../src/app/org-api/org-api.controller';
import { IS_PUBLIC_KEY } from '../src/auth/guards/jwt/jwt-auth-guard';
import { shouldAudit } from '../src/app/audit-log/audit.interceptor';
import { cleanClientReport } from '../src/app/pdf-template/client-report';
import { pivotAnswers } from '../src/app/org-api/org-api.answers';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};
const status = async (fn: () => any) => {
  try {
    await fn();
    return 200;
  } catch (e: any) {
    return e?.getStatus?.() ?? `ERR:${e?.message}`;
  }
};

(async () => {
  const k = newKey();
  check('A1 шинэ түлхүүр задлагдана, prefix таарна; буруу хэлбэр → null', [
    parseKey(k.key)?.prefix === k.prefix, parseKey(` ${k.key} `)?.prefix === k.prefix, parseKey('hk_123_abc'), parseKey(undefined), parseKey(k.key + 'x'),
  ], [true, true, null, null, null]);
  check('A2 IP: яг таарах, CIDR, ::ffff: хэлбэр, IPv6, 0.0.0.0/0, хоосон жагсаалт, ip-гүй', [
    ipAllowed('203.0.113.7', ['203.0.113.7']),
    ipAllowed('203.0.113.8', ['203.0.113.7']),
    ipAllowed('10.1.2.3', ['10.0.0.0/8']),
    ipAllowed('::ffff:10.1.2.3', ['10.0.0.0/8']),
    ipAllowed('2001:db8::1', ['2001:db8::/32']),
    ipAllowed('2001:db9::1', ['2001:db8::/32']),
    ipAllowed('8.8.8.8', ['0.0.0.0/0']),
    ipAllowed('8.8.8.8', []),
    ipAllowed(undefined, ['0.0.0.0/0']),
  ], [true, false, true, true, true, false, true, false, false]);
  check('A3 буруу IP / CIDR илэрнэ', invalidIps(['1.2.3.4', '10.0.0.0/33', 'abc', '::/0', '1.2.3.4/', '1.2.3.4/ 8']), ['10.0.0.0/33', 'abc', '1.2.3.4/', '1.2.3.4/ 8']);
  const d = new Date('2026-01-01T00:00:00Z');
  check('A4 талбар гүн хасагдана, Date хэвээр', stripFields({ data: [{ email: 'a', phone: '1', at: d, result: { details: [1], point: 2 } }], count: 1 }, ['phone', 'details']),
    { data: [{ email: 'a', at: d, result: { point: 2 } }], count: 1 });
  check('A5 энгийн биш объект (Response, давталттай) хэвээр — stack хэтрэхгүй', stripFields(new (class R { phone = 1 })(), ['phone']).phone, 1);

  check('C1 cleanKeyBody: давхардал цэвэрлэнэ, буруу scope / field / IP → 400', [
    cleanKeyBody({ ips: ['1.2.3.4', '1.2.3.4'], blockedScopes: ['invites.write', 'invites.write'], blockedFields: ['email'] }),
    await status(() => cleanKeyBody({ blockedScopes: ['admin'] })),
    await status(() => cleanKeyBody({ blockedFields: ['password'] })),
    await status(() => cleanKeyBody({ ips: ['nope'] })),
    cleanKeyBody({ name: 'x'.repeat(150) }).name.length,
  ], [{ ips: ['1.2.3.4'], blockedScopes: ['invites.write'], blockedFields: ['email'] }, 400, 400, 400, 100]);

  // ── Урилга ──
  const calls: any[] = [];
  const fakeUS: any = {
    createExam: async (dto: any, id: number, role: number) => (calls.push(['createExam', dto.service, dto.count, id, role]), Array.from({ length: dto.count }, (_, i) => `C${i + 1}`)),
    sendLinkToMail: async (dto: any, _id: any, owner: number) => (
      calls.push(['send', dto.links.map((l: any) => [l.code, l.email, l.visible]), dto.sms, owner]),
      { success: false, processed: 1, failed: 1, failures: [{ email: 'b@x.mn', error: 'bounce' }] }
    ),
  };
  const svc = new OrgApiService({} as any, fakeUS);
  const org = { id: 9, email: 'org@t.mn' };
  check('I1 шалгалт: serviceId-гүй, хоосон / 51 хүн, буруу и-мэйл, буруу огноо → 400', [
    await status(() => svc.invite(org, { people: [{ email: 'a@x.mn' }] } as any)),
    await status(() => svc.invite(org, { serviceId: 1, people: [] })),
    await status(() => svc.invite(org, { serviceId: 1, people: Array(51).fill({ email: 'a@x.mn' }) })),
    await status(() => svc.invite(org, { serviceId: 1, people: [{ email: 'not-mail' }] })),
    await status(() => svc.invite(org, { serviceId: 1, people: [{ email: 'a@x.mn' }], endDate: 'маргааш' })),
    calls.length,
  ], [400, 400, 400, 400, 400, 0]);
  const r = await svc.invite(org, { serviceId: 700, people: [{ email: ' A@X.mn ' }, { email: 'b@x.mn', visible: false }], sms: true });
  check('I2 createExam(байгууллага, role 30) → sendLinkToMail(owner = байгууллага), и-мэйл жижиг үсэг', calls, [
    ['createExam', 700, 2, 9, 30],
    ['send', [['C1', 'a@x.mn', true], ['C2', 'b@x.mn', false]], true, 9],
  ]);
  check('I3 хариу: код бүр + илгээгдсэн эсэх, `success` түлхүүргүй', [r.invites, 'success' in r, r.failed], [
    [{ code: 'C1', email: 'a@x.mn', sent: true }, { code: 'C2', email: 'b@x.mn', sent: false }], false, 1,
  ]);

  // ── Controller metadata ──
  const handlers = Object.getOwnPropertyNames(OrgApiController.prototype).filter((m) => m !== 'constructor');
  const scopes = handlers.map((h) => Reflect.getMetadata(SCOPE_KEY, (OrgApiController.prototype as any)[h]));
  check('S1 handler бүр мэдэгдэж буй scope-той', scopes.every((s) => s in ORG_API_SCOPES || CLIENT_SCOPES.includes(s)) && handlers.length === 9, true);
  check('S2 JWT алгасна (@Public) — оронд нь OrgApiKeyGuard', [
    Reflect.getMetadata(IS_PUBLIC_KEY, OrgApiController),
    (Reflect.getMetadata('__guards__', OrgApiController) ?? []).map((g: any) => g.name),
  ], [true, ['OrgApiKeyGuard']]);
  check('S3 audit: org-api дуудлага бүгд (GET ч), энгийн байгууллагын GET бичигдэхгүй', [
    shouldAudit('GET', '/api/v1/org-api/exams', 30, undefined, 'org-api'),
    shouldAudit('GET', '/api/v1/userService/user/:id', 30, undefined, 'app'),
  ], [true, false]);

  // ── Hire Client ──
  const users: any = { 9: { id: 9, email: 'o@x.mn', role: 30, organizationName: 'Org' }, 5: { id: 5, role: 20 } };
  const ds: any = { query: async (_sql: string, [id]: any[]) => (users[id] ? [users[id]] : []) };
  const client = async (scope: string, headers: any, env = 'c'.repeat(40)) => {
    process.env.CLIENT_API_KEY = env;
    const req: any = { headers };
    const ctx: any = { switchToHttp: () => ({ getRequest: () => req }), getHandler: () => null, getClass: () => null };
    const st = await status(() => new OrgApiKeyGuard(ds, { getAllAndOverride: () => scope } as any).canActivate(ctx));
    return [st, req.user ? [req.user.id, req.user.app, req.user.apiKey] : null];
  };
  const CK = 'c'.repeat(40);
  check('K1 буруу / богино (<32) түлхүүр → 401; бичих scope → 403', [
    (await client('results.read', { 'x-client-key': 'x', 'x-org-id': '9' }))[0],
    (await client('results.read', { 'x-client-key': 'short', 'x-org-id': '9' }, 'short'))[0],
    (await client('invites.write', { 'x-client-key': CK, 'x-org-id': '9' }))[0],
  ], [401, 401, 403]);
  check('K2 байгууллага хайх, картын тохиргоо — X-Org-Id-гүй; бусад нь X-Org-Id заавал, байгууллага биш бол 403', [
    await client('organizations.read', { 'x-client-key': CK }),
    await client('report-configs.read', { 'x-client-key': CK }),
    (await client('results.read', { 'x-client-key': CK }))[0],
    (await client('results.read', { 'x-client-key': CK, 'x-org-id': '5' }))[0],
    await client('results.read', { 'x-client-key': CK, 'x-org-id': '9' }),
  ], [[200, null], [200, null], 400, 403, [200, [9, 'org-api', 'client']]]);
  check('K3 raw хариулт (answers.read): зөвхөн client, X-Org-Id заавал; байгууллагын түлхүүрт байхгүй', [
    (await client('answers.read', { 'x-client-key': CK }))[0],
    await client('answers.read', { 'x-client-key': CK, 'x-org-id': '9' }),
    'answers.read' in ORG_API_SCOPES,
  ], [400, [200, [9, 'org-api', 'client']], false]);
  delete process.env.CLIENT_API_KEY;

  check('R1 Studio Client тайлан: хэлбэржүүлнэ — буруу график → анхдагч, max<=0 → null, босго эрэмбэлж давхардал/хоосныг хасна', cleanClientReport({
    hidden: 'yes', title: '  Тамхи ', description: '', levels: { chart: 'donut' }, score: { max: -5, unit: ' оноо ' }, subscales: { chart: 'bar' },
    thresholds: [{ from: 10, label: 'Өндөр' }, { from: '0', label: 'Бага' }, { from: 10, label: 'Давхар' }, { from: 'x', label: 'Буруу' }, { from: 5, label: ' ' }],
  }), { hidden: false, title: 'Тамхи', description: null, levels: { chart: 'hbar' }, score: { max: null, unit: 'оноо' }, subscales: { chart: 'bar' },
    thresholds: [{ from: 0, label: 'Бага' }, { from: 10, label: 'Өндөр' }], charts: null });
  check('R3 графикууд: үл мэдэх төрлийг хасна, өгөгдөл төрөлд тохирохгүй бол анхдагч, бүлэглэлт зөвхөн шаардлагатайд, 8 хүртэл', [
    cleanClientReport({ charts: [{ type: 'pie', source: 'subscales', group: 'department', title: ' Түвшин ' }, { type: 'sankey' }, { type: 'stacked', group: 'x' },
      { type: 'boxplot', source: 'subscales', group: 'month' }, { type: 'boxplot', source: 'score', group: 'gender' }] }).charts,
    cleanClientReport({ charts: Array(12).fill({ type: 'bar' }) }).charts?.length,
  ], [[{ type: 'pie', source: 'levels', group: null, title: 'Түвшин' }, { type: 'stacked', source: 'levels', group: 'month', title: null },
    { type: 'boxplot', source: 'subscales', group: null, title: null }, { type: 'boxplot', source: 'score', group: 'month', title: null }], 8]);
  {
    const cell = (exam: number, q: number, r: number | null, c_ord: number | null, q_ord: number, r_ord: number | null, q_name: string, r_name: string | null, v: string | null) =>
      ({ exam, q, r, c_ord, q_ord, r_ord, q_name, r_name, v });
    const { columns, answersOf } = pivotAnswers([
      cell(1, 30, null, 2, 1, null, 'Сүүлийн ангилал', null, 'Тийм'),
      cell(1, 20, 7, 1, 2, 2, 'Матриц', 'Мөр Б', '3'),
      cell(1, 20, 6, 1, 2, 1, 'Матриц', 'Мөр А', '5'),
      cell(2, 10, null, 1, 1, null, 'Олон сонголт', null, 'А; В'),
      cell(2, 40, null, null, 1, null, 'Ангилалгүй', null, null),
    ]);
    check('P1 raw хүснэгт: ангилал → асуулт → мөрөөр эрэмбэлж дугаарлана (ангилалгүй нь сүүлд), матрицын мөр "N.k. асуулт — мөр", хариугүй → null', [columns, answersOf(1), answersOf(2), answersOf(3)], [
      ['1. Олон сонголт', '2.1. Матриц — Мөр А', '2.2. Матриц — Мөр Б', '3. Сүүлийн ангилал', '4. Ангилалгүй'],
      [null, '5', '3', 'Тийм', null], ['А; В', null, null, null, null], [null, null, null, null, null],
    ]);
  }
  check('R2 хоосон / буруу оролт → бүх хэсэг унтарсан', cleanClientReport(null), { hidden: false, title: null, description: null, levels: null, score: null, subscales: null, thresholds: [], charts: null });

  console.log(failed === 0 ? '\n✅ БҮГД АМЖИЛТТАЙ' : `\n❌ ${failed} тест унасан`);
  process.exit(failed === 0 ? 0 : 1);
})();
