/**
 * v1.5.0 аюулгүй байдал (№11):
 *  G1 — role шалгалтгүй (нэвтэрсэн дурын хэрэглэгч, client-ийг оруулаад) route-ууд яг энэ жагсаалт.
 *       Шинэ route-д @Roles / @ADMINS / @Public тавихаа мартвал энэ тест унана.
 *  G2 — өмнө нь нээлттэй байсан эмзэг route-ууд хаагдсан (ebarimt token, бүх асуулт, томьёо).
 *  G3 — нэвтрэх / OTP / бүртгэл / нэхэмжлэх route-ууд rate limit-тэй.
 *  G4 — admin / tester-ийн route бүр @Perm-тэй (№3), жагсаасан үл хамаарахаас бусад.
 *  R* — rate limit тоолуур, S* — timing-safe key харьцуулалт, E* — и-баримтын эзэмшил.
 *
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/route-guards.spec-lite.ts
 */
import * as ts from 'typescript';
import * as fs from 'fs';
import * as path from 'path';
import { hit } from '../src/auth/guards/rate-limit/rate-limit.guard';
import { safeEqual } from '../src/auth/guards/internal/internal-key.guard';
import { UserServiceService } from '../src/app/user.service/user.service.service';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};

// ── Controller-уудыг AST-ээр уншина (олон мөр decorator-ыг зөв барина) ───────
type Route = { method: string; path: string; auth: string[]; text: string };
const AUTH = /^(Roles|ADMINS|SUPER|ORG|Public|UseGuards|RateLimit|Perm)$/;
const decos = (n: ts.Node) => ((ts as any).canHaveDecorators?.(n) ? ts.getDecorators(n as any) || [] : (n as any).decorators || []) as ts.Decorator[];
const dname = (d: ts.Decorator) => (ts.isCallExpression(d.expression) ? d.expression.expression.getText() : d.expression.getText());
const arg0 = (d?: ts.Decorator) => (d && ts.isCallExpression(d.expression) ? d.expression.arguments[0]?.getText() ?? '' : '').replace(/['"`]/g, '');
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.controller.ts') ? [path.join(dir, e.name)] : []));

const routes: Route[] = [];
for (const f of walk(path.join(__dirname, '../src'))) {
  const sf = ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
  sf.forEachChild((c) => {
    if (!ts.isClassDeclaration(c)) return;
    const cd = decos(c);
    const base = arg0(cd.find((d) => dname(d) === 'Controller'));
    const classAuth = cd.filter((d) => AUTH.test(dname(d))).map(dname);
    for (const m of c.members) {
      const md = decos(m);
      const r = md.find((d) => /^(Get|Post|Put|Patch|Delete)$/.test(dname(d)));
      if (!r) continue;
      routes.push({
        method: dname(r).toUpperCase(),
        path: `/${base}/${arg0(r)}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1'),
        auth: [...classAuth, ...md.filter((d) => AUTH.test(dname(d))).map(dname)],
        text: [...cd, ...md].filter((d) => AUTH.test(dname(d))).map((d) => d.getText()).join(' '),
      });
    }
  });
}
const find = (m: string, p: string) => routes.find((r) => r.method === m && r.path === p);
const guarded = (r: Route) => r.auth.some((a) => /^(Roles|ADMINS|SUPER|ORG|Public)$/.test(a));

// Эзэмшлийг handler / service дотор шалгадаг (эсвэл хор хөнөөлгүй) route-ууд.
const ANY_LOGGED_IN = [
  'POST /userAnswer', 'POST /userAnswer/finish', 'GET /payment/view',
  'POST /user/password', 'GET /user/get/me', 'GET /user/:id', 'PATCH /user/:id',
  'GET /level', 'GET /level/:id',
  'POST /userService', 'POST /userService/send', 'POST /userService/remind', 'POST /userService/schedule',
  'GET /userService/schedule', 'DELETE /userService/schedule/:id', 'GET /userService/templates/options',
  'GET /userService/templates/preview', 'POST /userService/exam', 'GET /userService/ebarimt/:id',
  'GET /userService/checkPayment/:id/:code', 'GET /userService/user/:id/invited', 'GET /userService/user/:id',
  'GET /answer/category/:id', 'POST /exam', 'GET /exam/pdf/:code', 'POST /exam/user',
  'POST /media/presign', 'POST /media/:id/complete', 'GET /media/:id/url', 'GET /pdown',
].sort();

(async () => {
  check('G0 controller-ууд уншигдсан', routes.length > 150, true);
  const open = routes.filter((r) => !guarded(r)).map((r) => `${r.method} ${r.path}`).sort();
  check('G1 role-гүй route-ууд яг жагсаалтын дагуу (шинэ нь @Roles/@ADMINS/@Public-тай байх ёстой)', open, ANY_LOGGED_IN);

  const notPublicAdmin = (m: string, p: string) => {
    const r = find(m, p);
    return !!r && !r.auth.includes('Public') && r.auth.some((a) => a === 'ADMINS' || a === 'Roles');
  };
  check('G2 ebarimt token, бүх асуулт, томьёо, matrix dump — admin-д л', [
    notPublicAdmin('POST', '/barimt'), notPublicAdmin('GET', '/barimt'), notPublicAdmin('GET', '/barimt/info'),
    notPublicAdmin('GET', '/question'), notPublicAdmin('GET', '/question/testing/:id'), notPublicAdmin('GET', '/formule'),
  ], [true, true, true, true, true, true]);
  check('G2b feedback / асуулт засах / pdf-template / userService бүх жагсаалт — admin-д л', [
    notPublicAdmin('DELETE', '/feedback/:id'), notPublicAdmin('POST', '/question'), notPublicAdmin('POST', '/level'),
    notPublicAdmin('PUT', '/pdf-template/:id'), notPublicAdmin('GET', '/userService/all'), notPublicAdmin('GET', '/exam/service/:id'),
  ], [true, true, true, true, true, true]);
  check('G2c Studio-ийн зураг (img) болон AI agent export нээлттэй хэвээр', [
    find('GET', '/pdf-template/image/:key')?.auth.includes('Public'), find('GET', '/pdf-template/ai-export/:assessmentId')?.auth.includes('UseGuards'),
  ], [true, true]);
  const limited = ['POST /login', 'POST /register', 'POST /user/email', 'GET /user/forget/send/:email', 'GET /user/forget/verify/:code/:email',
    'POST /user/forget/password', 'POST /userService/:id/public-register', 'POST /report-access/:code/invoice'];
  check('G3 нэвтрэх / OTP / бүртгэл / нэхэмжлэх rate limit-тэй', limited.filter((k) => !find(k.split(' ')[0], k.split(' ')[1])?.auth.includes('RateLimit')), []);

  const NO_PERM = ['GET /userService/:id/public-qr', 'GET /exam/qr/:code', 'PATCH /exam/:id', 'POST /upload'];
  const adminNoPerm = routes
    .filter((r) => /ADMINS\(|Role\.admin|Admins\)/.test(r.text) && !r.auth.includes('Perm'))
    .map((r) => `${r.method} ${r.path}`)
    .sort();
  check('G4 admin route бүр @Perm-тэй (үл хамаарах: QR, stub, upload)', adminNoPerm, [...NO_PERM].sort());

  // ── Rate limit тоолуур (Redis multi-г дуурайна) ──
  const store = new Map<string, number>();
  const fake = {
    multi: () => {
      const ops: Array<() => any> = [];
      const chain: any = {
        incr: (k: string) => (ops.push(() => { store.set(k, (store.get(k) ?? 0) + 1); return store.get(k); }), chain),
        expire: () => (ops.push(() => 1), chain),
        exec: async () => ops.map((op) => [null, op()]),
      };
      return chain;
    },
  } as any;
  const seq: Array<boolean | null> = [];
  for (let i = 0; i < 3; i++) seq.push(await hit('t', 'a@x.mn', 2, 60, fake));
  check('R1 limit=2: 3 дахь оролдлого хаагдана', seq, [false, false, true]);
  check('R2 өөр түлхүүр тусдаа тоологдоно', await hit('t', 'b@x.mn', 2, 60, fake), false);
  check('R3 Redis-гүй үед хязгаарлахгүй (null)', await hit('t', 'a@x.mn', 2, 60, null), null);

  check('S1 safeEqual', [safeEqual('abc', 'abc'), safeEqual('abc', 'abd'), safeEqual('a', 'abc')], [true, false, false]);

  // ── И-баримт: зөвхөн эзэмшигч / админ ──
  const barimtCalls: number[] = [];
  const svc = new UserServiceService(
    { findForPayment: async (id: number) => (id === 5 ? { id: 5, user: { id: 7 } } : null) } as any,
    {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    { getBarimt: async (id: number) => (barimtCalls.push(id), { id }) } as any,
    {} as any, {} as any,
  );
  const status = async (fn: () => Promise<any>) => {
    try { await fn(); return 200; } catch (e: any) { return e?.getStatus?.() ?? `ERR:${e?.message}`; }
  };
  check('E1 эзэмшигч өөрийн баримтаа авна', await status(() => svc.getEbarimt(5, { id: 7, role: 30, email: 'o@x.mn' })), 200);
  check('E2 өөр хэрэглэгч → 404', await status(() => svc.getEbarimt(5, { id: 8, role: 20, email: 'c@x.mn' })), 404);
  check('E3 байхгүй service → 404', await status(() => svc.getEbarimt(6, { id: 7, role: 30, email: 'o@x.mn' })), 404);
  check('E4 админ хэнийхийг ч авна', await status(() => svc.getEbarimt(6, { id: 1, role: 40, email: 'a@x.mn' })), 200);
  check('E5 ebarimt API зөвхөн зөвшөөрөгдсөн үед дуудагдсан', barimtCalls, [5, 6]);

  console.log(failed === 0 ? '\n✅ БҮГД АМЖИЛТТАЙ' : `\n❌ ${failed} тест унасан`);
  process.exit(failed === 0 ? 0 : 1);
})();
