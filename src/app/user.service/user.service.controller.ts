import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseIntPipe,
  Delete,
  Request,
  HttpException,
  HttpStatus,
  Query,
} from '@nestjs/common';
import { UserServiceService } from './user.service.service';
import {
  CreateExamServiceDto,
  CreateUserServiceDto,
  MessageDraftDto,
  RemindDto,
  ScheduleDto,
  BulkSmsDto,
  SendLinkToEmail,
  SendLinkToEmails,
} from './dto/create-user.service.dto';
import {
  UpdateDateDto,
  UpdateUserServiceDto,
} from './dto/update-user.service.dto';
import { ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { ADMINS, Roles } from 'src/auth/guards/role/role.decorator';
import { Admins, Role } from 'src/auth/guards/role/role.enum';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { RateLimit } from 'src/auth/guards/rate-limit/rate-limit.guard';
import { PQ } from 'src/base/decorator/use-pagination-query.decorator';
import { Pagination } from 'src/base/decorator/pagination.decorator';
import { PaginationDto } from 'src/base/decorator/pagination';
import { Perm } from 'src/auth/guards/role/permissions';

@Controller('userService')
@ApiBearerAuth('access-token')
export class UserServiceController {
  constructor(private readonly userServiceService: UserServiceService) {}

  @Post()
  create(
    @Body() createUserServiceDto: CreateUserServiceDto,
    @Request() { user },
  ) {
    try {
      return this.userServiceService.create(createUserServiceDto, user);
    } catch (error) {
      return {
        success: false,
        message: error.message,
        status: error.status,
      };
    }
  }

  // Өмнө нь @Public байсан — нэвтрэлтгүйгээр дурын кодоор урилга илгээх боломжтой байв.
  // Одоо зөвхөн өөрийн худалдаж авсан кодоор (admin бол бүгд).
  @Post('send')
  async sendCodeToEmail(@Body() dto: SendLinkToEmails, @Request() { user }) {
    try {
      const result = await this.userServiceService.sendLinkToMail(
        dto,
        undefined,
        Admins.includes(+user?.role) ? undefined : +user?.id,
      );
      return result;
    } catch (error) {
      return {
        success: false,
        message: error?.message || 'Failed to send invites',
        status: error?.status,
      };
    }
  }

  /** Тест бөглөж дуусгаагүй шалгуулагчдад мэйл / SMS сануулга. */
  @Post('remind')
  remind(@Body() dto: RemindDto, @Request() { user }) {
    return this.userServiceService.remind(
      dto,
      Admins.includes(+user?.role) ? undefined : +user?.id,
    );
  }

  /** Урилга / сануулгыг товлосон цагт (сануулгыг нөхцөлөөр) илгээх. */
  @Post('schedule')
  schedule(@Body() dto: ScheduleDto, @Request() { user }) {
    return this.userServiceService.schedule(dto, user);
  }

  /** services=1,2 — тухайн тестийн товлолтууд. */
  @Get('schedule')
  listSchedules(@Query('services') services: string, @Request() { user }) {
    return this.userServiceService.listSchedules(user, services);
  }

  @Delete('schedule/:id')
  cancelSchedule(@Param('id') id: string, @Request() { user }) {
    return this.userServiceService.cancelSchedule(+id, user);
  }

  // ── Admin "Мэйлийн загвар": урилга / сануулгын мэйл, SMS драфт ──
  @Roles(...Admins)
  @Perm('messages.manage')
  @Get('templates')
  listDrafts() {
    return this.userServiceService.listDrafts();
  }

  /** Admin масс SMS (Skytel). dryRun: true = зөвхөн шалгана. */
  @Roles(...Admins)
  @Perm('messages.manage')
  @Post('sms')
  bulkSms(@Body() dto: BulkSmsDto) {
    return this.userServiceService.bulkSms(dto);
  }

  /**
   * №5: шинэ тестийн мэдэгдэл. Body: { assessmentId, email, sms, roles: [20|30], subject?, text?, smsText?,
   * sendAt?, dryRun? }. dryRun → { recipients, preview }; эс бөгөөс товлоно → { id, sendAt, recipients }.
   */
  @Roles(...Admins)
  @Perm('messages.manage')
  @Post('announce')
  announce(@Body() dto: any, @Request() { user }) {
    return this.userServiceService.announce(dto, { id: +user['id'], role: +user['role'] });
  }

  @Roles(...Admins)
  @Perm('messages.manage')
  @Get('announce')
  announcements() {
    return this.userServiceService.announcements();
  }

  // Байгууллага урилга / сануулга илгээхдээ загвар сонгож, харна (нэвтэрсэн бүх хэрэглэгч).
  @Get('templates/options')
  draftOptions() {
    return this.userServiceService.draftOptions();
  }

  @Get('templates/preview')
  previewSaved(@Query('type') type: string, @Query('id') id?: string) {
    return this.userServiceService.previewSaved(type, Number.isInteger(+id) ? +id : undefined);
  }

  @Roles(...Admins)
  @Perm('messages.manage')
  @Post('templates/preview')
  previewDraft(@Body() dto: MessageDraftDto) {
    return this.userServiceService.previewDraft(dto);
  }

  @Roles(...Admins)
  @Perm('messages.manage')
  @Post('templates')
  createDraft(@Body() dto: MessageDraftDto) {
    return this.userServiceService.saveDraft(dto);
  }

  @Roles(...Admins)
  @Perm('messages.manage')
  @Patch('templates/:id')
  @ApiParam({ name: 'id' })
  updateDraft(@Param('id') id: string, @Body() dto: MessageDraftDto) {
    return this.userServiceService.saveDraft(dto, +id);
  }

  @Roles(...Admins)
  @Perm('messages.manage')
  @Delete('templates/:id')
  @ApiParam({ name: 'id' })
  deleteDraft(@Param('id') id: string) {
    return this.userServiceService.deleteDraft(+id);
  }

  /** Купон эзэмшигчид мэйл. emailDraft: сонгосон загвар (байхгүй бол идэвхтэй / үндсэн). */
  @Perm('payments.manage')
  @Roles(...Admins)
  @Post('coupon/:id/mail')
  @ApiParam({ name: 'id' })
  sendCouponMail(@Param('id', ParseIntPipe) id: number, @Body() dto: { emailDraft?: number }) {
    return this.userServiceService.sendCouponMail(id, dto);
  }

  @Post('exam')
  async createExam(@Body() dto: CreateExamServiceDto, @Request() { user }) {
    try {
      return await this.userServiceService.createExam(
        dto,
        user['id'],
        user['role'],
      );
    } catch (error) {
      return {
        success: false,
        message: error.message,
        status: error.status,
      };
    }
  }

  @Get('ebarimt/:id')
  @ApiParam({ name: 'id' })
  getEbarimt(@Param('id') id: string, @Request() { user }) {
    return this.userServiceService.getEbarimt(+id, user);
  }
  @ADMINS()
  @Perm('payments.manage')
  @Delete('ebarimt/:id')
  @ApiParam({ name: 'id' })
  deleteEbarimt(@Param('id') id: string, @Request() { user }) {
    return this.userServiceService.deleteEbarimt(+id);
  }

  @Public()
  @Get('callback/:invoice/:user')
  @ApiParam({ name: 'invoice' })
  async handleCallback(
    @Query('qpay_payment_id') id: string,
    @Param('invoice') invoice: string,
    @Param('user') user: string,
  ): Promise<any> {
    const res = await this.userServiceService.checkCallback(
      +user,
      id,
      +invoice,
    );

    return res;
  }

  @Get('checkPayment/:id/:code')
  @ApiParam({ name: 'code' })
  @ApiParam({ name: 'id' })
  checkPayment(
    @Param('id') id: string,
    @Param('code') code: string,
    @Request() { user },
  ) {
    console.log(id, code);
    return this.userServiceService.checkPayment(
      +id,
      code,
      +user['id'],
      user['email'],
      +user['role'],
    );
  }

  @PQ(['email', 'endDate', 'startDate'])
  @ADMINS()
  @Perm('reports.view')
  @Get('all')
  findAll(@Pagination() pg: PaginationDto) {
    return this.userServiceService.findAll(pg);
  }
  @PQ(['sortBy', 'sortDir'])
  @Perm('reports.view')
  @Get('user/:id/invited')
  @ApiParam({ name: 'id' })
  findInvitedById(
    @Param('id') id: string,
    @Pagination() pg: PaginationDto,
    @Request() { user },
    @Query('examStatus') examStatus?: string,
  ) {
    return this.userServiceService.findInvitedByUser(
      +id,
      +user['id'],
      user['email'],
      pg,
      examStatus,
    );
  }

  @PQ(['sortBy', 'sortDir'])
  @Perm('reports.view')
  @Get('user/:id')
  @ApiParam({ name: 'id' })
  findById(
    @Param('id') id: string,
    @Pagination() pg: PaginationDto,
    @Request() { user },
    @Query('status') status?: string,
    @Query('examStatus') examStatus?: string,
  ) {
    return this.userServiceService.findByUser(
      +id,
      +user['id'],
      user['email'],
      pg,
      status !== undefined ? +status : undefined,
      examStatus,
    );
  }

  @ADMINS()
  @Perm('reports.view')
  @Get('find/:id')
  findOne(@Param('id') id: string) {
    return this.userServiceService.findOne(+id);
  }

  /**
   * Байгууллагын үйлчилгээнд зориулсан public QR код үүсгэнэ.
   * QR-ийг уншсан хэн ч бүртгэл хийгээд тест эхлүүлэх боломжтой.
   */
  @Roles(Role.organization, Role.admin, Role.super_admin, Role.tester)
  @Get(':id/public-qr')
  @ApiParam({ name: 'id' })
  getPublicQr(
    @Param('id') id: string,
    @Request() { user },
    @Query('expires') expires?: string,
  ) {
    return this.userServiceService.generatePublicQr(
      +id,
      { id: +user['id'], role: +user['role'] },
      expires,
    );
  }

  /**
   * №6: service бүрийн "дууссаны дараа үр дүн харуулах" тохиргоо (assessment-ийг глобалаар өөрчлөхгүй).
   * Body: { showResult: boolean | null } — null = assessment-ийн default.
   */
  @Roles(Role.organization, Role.admin, Role.super_admin, Role.tester)
  @Perm('users.manage')
  @Patch(':id/show-result')
  @ApiParam({ name: 'id' })
  setShowResult(
    @Param('id') id: string,
    @Body() body: { showResult?: boolean | null },
    @Request() { user },
  ) {
    return this.userServiceService.setShowResult(
      +id,
      body?.showResult === undefined ? undefined : body.showResult,
      { id: +user['id'], role: +user['role'] },
    );
  }

  /** Service-ийн дуусгаагүй бүх шалгуулагчийн хугацааг сунгана. Body: { endDate: ISO }. */
  @Roles(Role.organization, Role.admin, Role.super_admin, Role.tester)
  @Perm('users.manage')
  @Patch(':id/extend')
  @ApiParam({ name: 'id' })
  extend(
    @Param('id') id: string,
    @Body() body: { endDate?: string },
    @Request() { user },
  ) {
    return this.userServiceService.extendExams(+id, body?.endDate, {
      id: +user['id'],
      role: +user['role'],
    });
  }

  /** №4: шалгалт (урилга) устгах — soft. Эхлээгүй бол эрх буцна. */
  @Roles(Role.organization, Role.admin, Role.super_admin)
  @Perm('users.manage')
  @Delete('exam/:code')
  @ApiParam({ name: 'code' })
  removeExam(@Param('code') code: string, @Request() { user }) {
    return this.userServiceService.removeExam(code, { id: +user['id'], role: +user['role'] });
  }

  /** №4: устгасан шалгалтыг сэргээх (admin). Эхлээгүй бол багцаас эрх дахин авна. */
  @Roles(Role.admin, Role.super_admin)
  @Perm('users.manage')
  @Post('exam/:code/restore')
  @ApiParam({ name: 'code' })
  restoreExam(@Param('code') code: string) {
    return this.userServiceService.restoreExam(code);
  }

  /** №4: service-ийг шалгалтуудтай нь устгах — soft, мөнгө буцаахгүй. */
  @Roles(Role.organization, Role.admin, Role.super_admin)
  @Perm('users.manage')
  @Delete(':id')
  @ApiParam({ name: 'id' })
  removeService(@Param('id') id: string, @Request() { user }) {
    return this.userServiceService.removeService(+id, { id: +user['id'], role: +user['role'] });
  }

  /**
   * №8: "Эрх нэмэх". Байгууллага (эзэмшигч) — wallet-аас атомар хасна; admin / super_admin — үнэгүй (гараар, аудиттай).
   * Body: { count: number }.
   */
  @Roles(Role.organization, Role.admin, Role.super_admin)
  @Perm('payments.manage')
  @Post(':id/topup')
  @ApiParam({ name: 'id' })
  topUp(
    @Param('id') id: string,
    @Body() body: { count?: number },
    @Request() { user },
  ) {
    return this.userServiceService.topUp(+id, body?.count, {
      id: +user['id'],
      role: +user['role'],
    });
  }

  /**
   * Public хуудаснаас шалгалтын нэр, байгууллагын нэрийг авна (нэвтрэлтгүй).
   */
  @Public()
  @Get(':id/public-info')
  @ApiParam({ name: 'id' })
  getPublicInfo(
    @Param('id') id: string,
    @Query('expires') expires?: string,
    @Query('sig') sig?: string,
  ) {
    return this.userServiceService.getPublicServiceInfo(+id, { expires, sig });
  }

  /**
   * Public QR уншиж ирсэн хэрэглэгч мэдээллээ оруулаад шинэ шалгалт эхлүүлнэ.
   * Нэвтрэлт шаардахгүй (нийтэд нээлттэй).
   */
  @Public()
  @RateLimit({ name: 'public-register', limit: 5, windowSec: 3600, key: (r) => r.body?.email || r.body?.phone })
  @Post(':id/public-register')
  @ApiParam({ name: 'id' })
  publicRegister(
    @Param('id') id: string,
    @Body()
    dto: {
      firstname: string;
      lastname: string;
      email?: string;
      phone?: string;
      // №8: хугацаатай QR-ийн гарын үсэгтэй параметрүүд (URL-аас дамжина)
      expires?: string | number;
      sig?: string;
    },
  ) {
    const { expires, sig, ...person } = dto ?? ({} as any);
    return this.userServiceService.createPublicExam(+id, person, {
      expires,
      sig,
    });
  }
}
