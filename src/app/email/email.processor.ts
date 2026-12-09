import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { EmailJobPayload } from './email.dto';
import { EmailLogService } from '../email_log/email_log.service';
import { EmailLogStatus } from 'src/base/constants';
import { ResendService } from './resend.service';

/**
 * Дахин оролдох уу? 429, 5xx, statusCode-гүй (сүлжээ) болон SMTP-ийн түр алдаа
 * ("421 … Temporary System Problem. Try again later" — prod-д FAILED-ийн ~80%) → тийм.
 * Бусад 4xx (422 буруу хаяг, 403 домэйн) → үгүй, дахин явуулсан ч бүтэхгүй.
 */
export function isRetryable(error: { statusCode?: number | null; message?: string } | undefined): boolean {
  const code = error?.statusCode;
  if (code == null || code === 429 || code >= 500) return true;
  return /\b4\d\d[- ]4\.\d|temporar|try again/i.test(error?.message ?? '');
}

@Processor('email', {
  concurrency: 1, // email-д хангалттай
  lockDuration: 5 * 60 * 1000,
})
export class EmailProcessor extends WorkerHost {
  constructor(
    private readonly mailer: ResendService,
    private readonly maillog: EmailLogService,
  ) {
    super();
  }
  get workerOptions() {
    return {
      limiter: {
        max: 1, // 👈
        duration: 1000, // 👈 1 секундэд 1 job
      },
      // extra safety
      drainDelay: 200,
    };
  }
  async process(job: Job<EmailJobPayload>) {
    const { logId, to, subject, html, attachments, headers } = job.data;
    const attempt = job.attemptsMade + 1;
    const last = attempt >= (job.opts?.attempts ?? 1);
    console.log('SEND', new Date().toISOString(), to, logId, `attempt=${attempt}`);
    await this.maillog.updateStatus({
      id: logId,
      attemps: attempt,
      status: EmailLogStatus.PENDING,
      date: new Date(),
    });

    let res: Awaited<ReturnType<ResendService['sendMail']>>;
    try {
      res = await this.mailer.sendMail({ to, subject, html, attachments, headers });
    } catch (e: any) {
      return this.retryOrFail(logId, e?.message ?? String(e), last);
    }

    if (!res?.error) {
      await this.maillog.updateStatus({
        id: logId,
        status: EmailLogStatus.SENT,
        error: null,
        providerId: res?.data?.id,
      });
      return;
    }
    console.log(res.error);
    if (!isRetryable(res.error)) {
      await this.maillog.updateStatus({
        id: logId,
        status: EmailLogStatus.FAILED,
        error: `${res.error.statusCode ?? ''}: ${res.error.message}`.slice(0, 1000),
      });
      return; // дахин оролдохгүй
    }
    return this.retryOrFail(logId, `${res.error.statusCode ?? ''}: ${res.error.message}`, last);
  }

  /** Сүүлийн оролдлого биш бол RETRYING + throw (BullMQ backoff-оор дахин), сүүлийнх бол FAILED. */
  private async retryOrFail(id: number, message: string, last: boolean): Promise<never> {
    await this.maillog.updateStatus({
      id,
      status: last ? EmailLogStatus.FAILED : EmailLogStatus.RETRYING,
      error: message?.slice(0, 1000),
    });
    throw new Error(message);
  }
}
