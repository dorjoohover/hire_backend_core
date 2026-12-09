import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { EmailLogDao } from './email_log.dao';
import { EmailLogDto } from './email_log.dto';
import { PaginationDto } from 'src/base/decorator/pagination';
import { EmailLogStatus, EmailLogType } from 'src/base/constants';
import { UserAnswerService } from '../user.answer/user.answer.service';
import { UserServiceService } from '../user.service/user.service.service';

@Injectable()
export class EmailLogService {
  constructor(private dao: EmailLogDao) {}
  public async create(dto: EmailLogDto) {
    return await this.dao.create({ ...dto, status: EmailLogStatus.PENDING });
  }

  public async findAll(pg: PaginationDto) {
    return await this.dao.findAll(pg);
  }

  public async findOne(id: number) {
    return await this.dao.findOne(id);
  }

  public async updateStatus(input: {
    id: number;
    status: EmailLogStatus;
    attemps?: number;
    error?: string | null;
    date?: Date;
    providerId?: string;
  }) {
    await this.dao.updateStatus(input);
  }

  /** Resend webhook-ийн event-ийг лог дээр буулгана (email.controller.ts). */
  public async applyProviderEvent(event: { type: string; data?: any }) {
    const mapped = mapResendEvent(event);
    const id = event?.data?.email_id;
    if (!mapped || !id) return 0;
    return this.dao.updateByProvider(id, mapped.patch, mapped.keep);
  }

  public async deleteOne(id: number) {
    await this.dao.delete(id);
  }
  // public async send(id: number, type: EmailLogType) {
  //   const log = await this.dao.findOne(id);

  //   if (type == EmailLogType.REPORT) {
  //     await this.userAnswerService.createReport(+log.code);
  //   }
  //   if (type == EmailLogType.INVITATION) {
  //     await this.userServiceService.sendLinkToMail({
  //       links: [
  //         {
  //           code: +log.code,
  //           email: log.toEmail,
  //           firstname: log.firstname,
  //           lastname: log.lastname,
  //           phone: log.phone,
  //           visible: log.visible,
  //         },
  //       ],
  //     });
  //   }
  // }
}

const FINAL = [EmailLogStatus.BOUNCED, EmailLogStatus.COMPLAINED];

/**
 * Resend webhook event → лог дээрх өөрчлөлт. `keep` = эдгээр төлөвтэй бол дарахгүй
 * (event-ууд дараалал алдаж ирж болно: bounce-ийн дараа ирсэн delivered г.м.).
 * Resend нь bounce болсон хаягийг өөрөө suppression list-д оруулдаг → дараагийн илгээлт
 * `email.suppressed` болж энд BOUNCED болно.
 */
export function mapResendEvent(event: {
  type: string;
  data?: any;
}): { patch: { status: EmailLogStatus; error?: string }; keep: EmailLogStatus[] } | null {
  const d = event?.data ?? {};
  const reason = (...parts: any[]) => parts.filter(Boolean).join(' · ').slice(0, 1000);
  switch (event?.type) {
    case 'email.delivered':
      return { patch: { status: EmailLogStatus.DELIVERED }, keep: FINAL };
    case 'email.bounced':
      return {
        patch: { status: EmailLogStatus.BOUNCED, error: reason('bounce', d.bounce?.type, d.bounce?.subType, d.bounce?.message) },
        keep: [EmailLogStatus.COMPLAINED],
      };
    case 'email.suppressed':
      return {
        patch: { status: EmailLogStatus.BOUNCED, error: reason('suppressed', d.suppressed?.type, d.suppressed?.message) },
        keep: [EmailLogStatus.COMPLAINED],
      };
    case 'email.complained':
      return { patch: { status: EmailLogStatus.COMPLAINED, error: 'spam гэж тэмдэглэсэн (complaint)' }, keep: [] };
    case 'email.failed':
      return {
        patch: { status: EmailLogStatus.FAILED, error: reason('failed', d.failed?.reason) },
        keep: [...FINAL, EmailLogStatus.DELIVERED],
      };
    case 'email.delivery_delayed':
      return { patch: { status: EmailLogStatus.SENT, error: 'хүргэлт удааширсан (delivery delayed)' }, keep: [...FINAL, EmailLogStatus.DELIVERED, EmailLogStatus.FAILED] };
    default:
      return null;
  }
}
