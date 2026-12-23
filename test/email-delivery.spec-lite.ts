/**
 * v1.5.0 email (№1, №2):
 *  T* — алдааны ангилал: түр (421 / 429 / 5xx / сүлжээ) → дахин оролдоно, 4xx → үгүй.
 *  P* — processor: RETRYING-ийг FAILED-ээр дарахгүй, сүүлийн оролдлогод FAILED, амжилттай бол providerId.
 *  M* — Resend webhook event → лог төлөв (bounce шалтгаан, дараалал алдсан event).
 *  W* — webhook endpoint: гарын үсэг (standardwebhooks), secret-гүй үед хаалттай.
 *
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/email-delivery.spec-lite.ts
 */
import { createHmac } from 'crypto';
import { EmailProcessor, isRetryable } from '../src/app/email/email.processor';
import { mapResendEvent } from '../src/app/email_log/email_log.service';
import { EmailController } from '../src/app/email/email.controller';
import { EmailModule } from '../src/app/email/email.module';
import { ResendService } from '../src/app/email/resend.service';
import { EmailLogStatus as S } from '../src/base/constants';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};

const SMTP_421 = 'Data command failed: 421-4.3.0 Temporary System Problem. Try again later. For more information';

(async () => {
  check('T1 түр алдаа → дахин оролдоно', [
    isRetryable({ statusCode: null, message: SMTP_421 }), isRetryable({ statusCode: 422, message: SMTP_421 }),
    isRetryable({ statusCode: 429, message: 'rate' }), isRetryable({ statusCode: 500, message: 'x' }), isRetryable(undefined),
  ], [true, true, true, true, true]);
  check('T2 байнгын 4xx → дахин оролдохгүй', [
    isRetryable({ statusCode: 422, message: 'Invalid `to` field. The email address contains non-ASCII characters.' }),
    isRetryable({ statusCode: 403, message: 'domain not verified' }),
  ], [false, false]);

  // ── Processor ──
  const run = async (send: () => any, attemptsMade = 0, attempts = 5) => {
    const updates: any[] = [];
    const p = new EmailProcessor({ sendMail: async () => send() } as any, { updateStatus: async (u: any) => updates.push(u) } as any);
    let threw = false;
    try {
      await p.process({ data: { logId: 7, to: 'a@x.mn', subject: 's', html: 'h' }, attemptsMade, opts: { attempts } } as any);
    } catch {
      threw = true;
    }
    const lastU = updates[updates.length - 1];
    return { status: lastU.status, threw, error: lastU.error, providerId: lastU.providerId, attemps: updates[0].attemps };
  };
  check('P1 амжилттай → SENT + providerId, алдаа цэвэрлэгдэнэ', await run(() => ({ data: { id: 're_1' }, error: null })),
    { status: S.SENT, threw: false, error: null, providerId: 're_1', attemps: 1 });
  const p2 = await run(() => ({ error: { statusCode: null, message: SMTP_421 } }));
  check('P2 421 (1/5) → RETRYING + throw (BullMQ дахин оролдоно)', [p2.status, p2.threw], [S.RETRYING, true]);
  const p3 = await run(() => ({ error: { statusCode: 429, message: 'Too many' } }));
  check('P3 429 → RETRYING (өмнө нь catch FAILED болгож дардаг байв)', [p3.status, p3.threw], [S.RETRYING, true]);
  const p4 = await run(() => ({ error: { statusCode: null, message: SMTP_421 } }), 4, 5);
  check('P4 сүүлийн оролдлого (5/5) → FAILED + throw', [p4.status, p4.threw, p4.attemps], [S.FAILED, true, 5]);
  const p5 = await run(() => ({ error: { statusCode: 422, message: 'Invalid `to` field.' } }));
  check('P5 422 → FAILED, дахин оролдохгүй (throw-гүй)', [p5.status, p5.threw, p5.error], [S.FAILED, false, '422: Invalid `to` field.']);
  const p6 = await run(() => { throw new Error('ECONNRESET'); });
  check('P6 SDK throw (сүлжээ) → RETRYING + throw', [p6.status, p6.threw, p6.error], [S.RETRYING, true, 'ECONNRESET']);

  // ── Webhook event mapping ──
  const bounced = mapResendEvent({ type: 'email.bounced', data: { email_id: 'e1', bounce: { type: 'Permanent', subType: 'General', message: 'mailbox does not exist' } } });
  check('M1 bounced → BOUNCED + шалтгаан, complaint-ийг дарахгүй', bounced,
    { patch: { status: S.BOUNCED, error: 'bounce · Permanent · General · mailbox does not exist' }, keep: [S.COMPLAINED] });
  check('M2 delivered → DELIVERED, bounce/complaint-ийг дарахгүй', mapResendEvent({ type: 'email.delivered', data: {} }),
    { patch: { status: S.DELIVERED }, keep: [S.BOUNCED, S.COMPLAINED] });
  check('M3 suppressed → BOUNCED', mapResendEvent({ type: 'email.suppressed', data: { suppressed: { type: 'OnAccountSuppressionList', message: 'previous bounce' } } })?.patch,
    { status: S.BOUNCED, error: 'suppressed · OnAccountSuppressionList · previous bounce' });
  check('M4 opened / clicked / танихгүй → null', [mapResendEvent({ type: 'email.opened' }), mapResendEvent({ type: 'x' })], [null, null]);

  // ── Webhook endpoint (standardwebhooks гарын үсэг) ──
  const key = Buffer.from('test-webhook-key-32-bytes-long!!');
  const secret = `whsec_${key.toString('base64')}`;
  const body = JSON.stringify({ type: 'email.bounced', created_at: 'x', data: { email_id: 'e1', bounce: { type: 'Permanent', subType: 'General', message: 'no such user' } } });
  const sign = (raw: string, ts = Math.floor(Date.now() / 1000)) => ({
    'svix-id': 'msg_1',
    'svix-timestamp': String(ts),
    'svix-signature': `v1,${createHmac('sha256', key).update(`msg_1.${ts}.${raw}`).digest('base64')}`,
  });
  process.env.RESEND_API_KEY ??= 're_test'; // ResendService-ийн client үүсгэхэд (илгээхгүй)
  const applied: any[] = [];
  const ctrl = new EmailController({} as any, new ResendService(), { applyProviderEvent: async (e: any) => (applied.push(e), 1) } as any);
  const call = async (headers: any, raw = body) => {
    try {
      return await ctrl.resendWebhook({ rawBody: Buffer.from(raw), headers });
    } catch (e: any) {
      return e?.getStatus?.() ?? `ERR:${e?.message}`;
    }
  };
  delete process.env.RESEND_WEBHOOK_SECRET;
  check('W1 secret тохируулаагүй → 503 (хаалттай)', await call(sign(body)), 503);
  process.env.RESEND_WEBHOOK_SECRET = secret;
  check('W2 зөв гарын үсэг → event лог руу', [await call(sign(body)), applied[0]?.data?.email_id], [{ ok: true, updated: 1 }, 'e1']);
  check('W3 body өөрчилсөн → 401', await call(sign(body), body.replace('no such user', 'x')), 401);
  check('W4 хуучин timestamp (replay) → 401', await call(sign(body, Math.floor(Date.now() / 1000) - 3600)), 401);
  check('W5 header-гүй → 401', await call({}), 401);
  check('W6 буруу хүсэлтүүд лог руу ороогүй', applied.length, 1);
  // Controller module-д бүртгэгдээгүй бол route огт үүсэхгүй (test-д 404 өгч байсан, 12-24)
  check('W7 EmailModule EmailController-ийг бүртгэсэн', (Reflect.getMetadata('controllers', EmailModule) ?? []).includes(EmailController), true);

  console.log(failed === 0 ? '\n✅ БҮГД АМЖИЛТТАЙ' : `\n❌ ${failed} тест унасан`);
  process.exit(failed === 0 ? 0 : 1);
})();
