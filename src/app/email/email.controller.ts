import {
  Controller,
  HttpCode,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { EmailService } from './email.service';
import { Roles } from 'src/auth/guards/role/role.decorator';
import { Role } from 'src/auth/guards/role/role.enum';
import { ApiParam } from '@nestjs/swagger';
import { EmailLogType } from 'src/base/constants';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { ResendService } from './resend.service';
import { EmailLogService } from '../email_log/email_log.service';
import { Perm } from 'src/auth/guards/role/permissions';

@Controller('email')
export class EmailController {
  constructor(
    private service: EmailService,
    private resend: ResendService,
    private maillog: EmailLogService,
  ) {}
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('messages.manage')
  @Post('send/:type/:id')
  @ApiParam({ name: 'type' })
  @ApiParam({ name: 'id' })
  send(@Param('type') type: EmailLogType, @Param('id') id: number) {
    // await: алдаа admin-д хүрнэ (өмнө нь unhandled rejection болж, admin "амжилттай" гэж хардаг байв).
    return this.service.resend(+id, +type);
  }

  /**
   * Resend webhook (Dashboard → Webhooks → https://api.hire.mn/api/v1/email/webhook/resend,
   * event: delivered, bounced, complained, failed, suppressed, delivery_delayed).
   * Гарын үсгийг RESEND_WEBHOOK_SECRET-ээр шалгана; тохируулаагүй бол хаалттай (503).
   */
  @Public()
  @HttpCode(200)
  @Post('webhook/resend')
  async resendWebhook(@Req() req: any) {
    const secret = process.env.RESEND_WEBHOOK_SECRET;
    if (!secret) throw new ServiceUnavailableException('Webhook тохируулаагүй.');
    const raw = req.rawBody?.toString('utf8');
    let event: any;
    try {
      event = this.resend.verifyWebhook(raw ?? '', req.headers ?? {}, secret);
    } catch {
      throw new UnauthorizedException('Invalid signature.');
    }
    const updated = await this.maillog.applyProviderEvent(event);
    return { ok: true, updated };
  }
}
