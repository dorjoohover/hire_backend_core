/**
 * v1.5.0 email log (жинхэнэ Postgres): providerId хадгалах, webhook-ийн update дараалал алдсан
 * event-ийг (bounce-ийн дараах delivered) дарахгүй, perf-bootstrap-ийн DDL давтан ажиллахад аюулгүй.
 *
 *   TEST_DATABASE_URL=… npx ts-node -P tsconfig.json -r tsconfig-paths/register test/int/email-log.int.ts
 */
import { PERF_BOOTSTRAP_STATEMENTS } from '../../src/database/sql/perf-bootstrap';
import { EmailLogDao } from '../../src/app/email_log/email_log.dao';
import { EmailLogService } from '../../src/app/email_log/email_log.service';
import { EmailLogEntity } from '../../src/app/email_log/email_log.entity';
import { EmailLogStatus as S, EmailLogType } from '../../src/base/constants';
import { check, finish, makeDs } from './harness';

(async () => {
  const ds = await makeDs();
  for (const sql of PERF_BOOTSTRAP_STATEMENTS.filter((q) => /email_logs/.test(q))) {
    await ds.query(sql);
    await ds.query(sql); // 2 дахь удаа — idempotent
  }
  const cols = await ds.query(`SELECT 1 FROM information_schema.columns WHERE table_name='email_logs' AND column_name='providerId'`);
  const labels = (await ds.query(`SELECT e.enumlabel l FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='email_logs_status_enum' ORDER BY e.enumsortorder`)).map((r: any) => r.l);
  check('D1 providerId багана + enum 50/60/70', [cols.length, labels], [1, ['10', '20', '30', '40', '50', '60', '70']]);

  const dao = new EmailLogDao(ds);
  const svc = new EmailLogService(dao);
  const repo = ds.getRepository(EmailLogEntity);
  const mk = async () => svc.create({ toEmail: 'a@x.mn', subject: 's', type: EmailLogType.INVITATION } as any);
  const get = async (id: number) => repo.findOneBy({ id });

  const a = await mk();
  await svc.updateStatus({ id: a, status: S.RETRYING, error: 'boom', attemps: 1, date: new Date() });
  await svc.updateStatus({ id: a, status: S.SENT, error: null, providerId: 're_a' });
  const ra = await get(a);
  check('D2 updateStatus: зөвхөн ирсэн талбар (attemps хэвээр), error цэвэрлэгдсэн', [ra.status, ra.error, ra.attemps, ra.providerId, !!ra.lastAttemptAt], [S.SENT, null, 1, 're_a', true]);

  const ev = (type: string, extra: any = {}) => ({ type, data: { email_id: 're_a', ...extra } });
  check('D3 bounced → BOUNCED + шалтгаан', [await svc.applyProviderEvent(ev('email.bounced', { bounce: { type: 'Permanent', subType: 'General', message: 'no user' } })), (await get(a)).status, (await get(a)).error],
    [1, S.BOUNCED, 'bounce · Permanent · General · no user']);
  check('D4 хожуу ирсэн delivered BOUNCED-ийг дарахгүй', [await svc.applyProviderEvent(ev('email.delivered')), (await get(a)).status], [0, S.BOUNCED]);
  check('D5 complained → COMPLAINED', [await svc.applyProviderEvent(ev('email.complained')), (await get(a)).status], [1, S.COMPLAINED]);
  check('D6 танихгүй email_id / event → 0', [await svc.applyProviderEvent({ type: 'email.bounced', data: { email_id: 'nope' } }), await svc.applyProviderEvent(ev('email.opened'))], [0, 0]);

  const b = await mk();
  await svc.updateStatus({ id: b, status: S.SENT, providerId: 're_b' });
  await svc.applyProviderEvent({ type: 'email.delivered', data: { email_id: 're_b' } });
  check('D7 delivered → DELIVERED', (await get(b)).status, S.DELIVERED);

  await finish(ds)();
})().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
