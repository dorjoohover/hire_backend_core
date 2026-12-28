import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Request,
  Res,
  HttpException,
  HttpStatus,
  All,
  Query,
} from '@nestjs/common';
import { UserService } from './user.service';
import {
  CreateOtp,
  ConfirmEmailDto,
  CreateUserDto,
  EmailSend,
  PasswordDto,
} from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { RateLimit } from 'src/auth/guards/rate-limit/rate-limit.guard';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { Roles, SUPER } from 'src/auth/guards/role/role.decorator';
import { hasPermission, Perm, PERMISSION_KEYS, PERMISSIONS } from 'src/auth/guards/role/permissions';
import { Role } from 'src/auth/guards/role/role.enum';
import { verifyUnsubToken } from 'src/utils/email-token';
import { AuthService } from 'src/auth/auth.service';
import { PQ } from 'src/base/decorator/use-pagination-query.decorator';
import { PaginationDto } from 'src/base/decorator/pagination';
import { Pagination } from 'src/base/decorator/pagination.decorator';

@ApiTags('User')
@Controller('user')
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly authService: AuthService,
  ) {}

  @Roles(Role.super_admin)
  @Post()
  create(@Body() dto: CreateUserDto) {
    return this.userService.addUser(dto);
  }
  @Roles(Role.super_admin)
  @Get('admin/:id/:role')
  addAdmin(@Param('id') id: string, @Param('role') role: string) {
    return this.userService.update(+id, { email: null, role: +role });
  }

  @Post('email')
  @Public()
  @RateLimit({ name: 'confirm-mail', limit: 5, windowSec: 3600, key: (r) => r.body?.email })
  send(@Body() dto: EmailSend) {
    return this.userService.sendConfirmMail(dto.email);
  }
  @Post('password')
  @ApiBearerAuth('access-token')
  async sendOpt(@Body() dto: CreateOtp, @Request() { user }) {
    const validate = await this.authService.validateUser(
      user.email,
      dto.oldPassword,
    );
    if (validate == 0)
      throw new HttpException(
        'Хуучин нууц үг тохирохгүй байна.',
        HttpStatus.BAD_REQUEST,
      );
    await this.userService.updatePassword(user.email, dto.password);
  }

  // И-мэйл баталгаажуулалт: мэйлээр `${WEB}/auth/confirm?token=…` холбоос очно →
  // web-ийн сервер тал энэ endpoint-ийг дуудна. Token нь гарын үсэгтэй, 24 цагийн
  // хугацаатай (utils/email-token.ts). Хүчингүй бол 400.
  @Public()
  @Post('email/confirm')
  confirmEmail(@Body() dto: ConfirmEmailDto) {
    return this.userService.confirmEmail(dto.token);
  }

  // ⚠️ ХУУЧИН холбоос (`/user/email/confirm/<email>`): и-мэйл хаягийг мэддэг хэн ч
  // тухайн хаягийг баталгаажуулж чаддаг байсан тул баталгаажуулахаа больсон —
  // өмнө илгээсэн мэйлийн холбоос дарсан хүнийг зөвхөн нэвтрэх хуудас руу чиглүүлнэ.
  // (Нэвтрэх оролдлого хийвэл `AuthService.login` шинэ token-той мэйлийг автоматаар
  // дахин илгээнэ.)
  @Public()
  @Get('email/confirm/:email')
  @ApiParam({ name: 'email' })
  legacyConfirmLink(@Res() res) {
    return res.redirect(
      `${process.env.WEB || 'https://hire.mn'}/auth/signin?confirm=invalid`,
    );
  }

  // ⚠️ Өмнө нь @Public байсан — нэвтрэлтгүйгээр БҮХ хэрэглэгчийн и-мэйл,
  // байгууллагын регистр зэрэг хувийн мэдээллийг хуудаслан татах боломжтой
  // байв. Зөвхөн админ/тестерийн эрхээр хязгаарлав.
  @Roles(Role.admin, Role.tester, Role.super_admin)
  @ApiBearerAuth('access-token')
  @Perm('users.manage')
  @Get()
  @PQ(['role', 'email', 'orgName', 'firstname', 'orgRegister', 'q'])
  findAll(@Pagination() pg: PaginationDto) {
    return this.userService.getAll(pg);
  }

  @Public()
  @RateLimit({ name: 'otp-send', limit: 5, windowSec: 3600, key: (r) => r.params?.email })
  @Get('forget/send/:email')
  @ApiParam({ name: 'email' })
  forgetPassword(@Param('email') email: string) {
    return this.userService.sendOtp(email);
  }
  @Public()
  @RateLimit({ name: 'otp-verify', limit: 10, windowSec: 900, key: (r) => r.params?.email })
  @Get('forget/verify/:code/:email')
  @ApiParam({ name: 'code' })
  @ApiParam({ name: 'email' })
  async verifyCode(@Param('code') code: string, @Param('email') email: string) {
    return this.userService.verifyOtp(email, code);
  }
  // 🔐 Нууц үг сэргээх. Серверийн талд OTP-г ЗААВАЛ шалгана —
  // өмнө нь код шалгалтгүй байсан тул дурын бүртгэл дээр нууц үг солих
  // (бүрэн account takeover) боломжтой байв.
  @Public()
  @RateLimit({ name: 'otp-verify', limit: 10, windowSec: 900, key: (r) => r.body?.email })
  @Post('forget/password')
  updatePassword(@Body() dto: PasswordDto) {
    return this.userService.resetPasswordWithOtp(
      dto.email,
      dto.password,
      dto.code,
    );
  }

  @ApiBearerAuth('access-token')
  @Get('get/me')
  me(@Request() { user }) {
    return user;
  }

  /**
   * №5: шинэ тестийн мэдэгдлээс татгалзах. GET = баталгаажуулах товчтой хуудас (мэйлийн сканнер холбоосыг
   * нээгээд л татгалзуулчихгүй), POST = татгалзана (товч + List-Unsubscribe one-click).
   */
  @Public()
  @RateLimit({ name: 'unsubscribe', limit: 30, windowSec: 60, key: (r) => r.ip })
  // `:id`-ээс ӨМНӨ — эс бөгөөс GET /user/unsubscribe нь findOne руу орно.
  @All('unsubscribe')
  async unsubscribe(@Query('t') t: string, @Request() req, @Res() res) {
    const id = verifyUnsubToken(t);
    const page = (title: string, body: string) =>
      `<!doctype html><html lang="mn"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${title}</title><body style="font-family:'Montserrat',Arial,sans-serif;max-width:480px;margin:64px auto;padding:0 16px;color:#1e293b">` +
      `<h1 style="font-size:20px">${title}</h1>${body}</body></html>`;
    if (!id) return res.status(400).type('html').send(page('Холбоос буруу байна', '<p>Холбоос хүчингүй эсвэл дутуу байна.</p>'));
    if (req.method === 'POST') {
      await this.userService.update(id, { email: null, notifyOptOut: true } as any);
      return res.type('html').send(page('Татгалзлаа', '<p>Hire.mn-ээс шинэ тестийн мэдэгдэл танд ирэхээ болино.</p>'));
    }
    return res.type('html').send(
      page(
        'Мэдэгдлээс татгалзах уу?',
        `<p>Hire.mn-ийн шинэ тестийн тухай и-мэйл, SMS ирэхээ болино. Урилга, тайлан ирсээр байна.</p>` +
          `<form method="post" action="?t=${encodeURIComponent(t)}"><button style="padding:10px 18px;font-size:16px">Татгалзах</button></form>`,
      ),
    );
  }

  // Өмнө нь нэвтэрсэн дурын хэрэглэгч бусдын бүртгэлийг (утас, байгууллагын мэдээлэл) и-мэйлээр нь
  // харж чаддаг байв. Одоо зөвхөн өөрийнхөө эсвэл админ.
  @Get(':id')
  findOne(@Param('id') id: string, @Request() { user }) {
    const isAdmin = [Role.admin, Role.tester, Role.super_admin].includes(
      +user?.role,
    );
    if (!isAdmin && `${id}`.toLowerCase() !== `${user?.email}`.toLowerCase()) {
      throw new HttpException(
        'Зөвхөн өөрийн бүртгэлийг харах боломжтой.',
        HttpStatus.FORBIDDEN,
      );
    }
    return this.userService.getUser(id);
  }

  /**
   * ⚠️ Өмнө нь @Public байсан: нэвтрэлтгүйгээр дурын хэрэглэгчийн мөрийг
   * (role, wallet, password зэргийг оруулаад) шинэчлэх боломжтой байсан —
   * өөрөөр хэлбэл `PATCH /user/1 {"role":40}` гэж super_admin болох
   * боломжтой байв. Одоо: нэвтэрсэн байх ёстой, зөвхөн ӨӨРИЙН бүртгэлээ
   * (эсвэл админ бол хэнийхийг ч) засна, мөн эмзэг талбаруудыг үл хүлээнэ.
   */
  @ApiBearerAuth('access-token')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() updateUserDto: CreateUserDto,
    @Request() { user },
  ) {
    const isAdmin = [Role.admin, Role.tester, Role.super_admin].includes(
      +user?.role,
    );
    if (!isAdmin && +user?.id !== +id) {
      throw new HttpException(
        'Зөвхөн өөрийн бүртгэлээ засах боломжтой.',
        HttpStatus.FORBIDDEN,
      );
    }
    // v1.5.0: admin / tester бусдыг засахад users.manage эрх хэрэгтэй, админы бүртгэлийг
    // (и-мэйл солиод OTP-ээр нууц үг сэргээх → super admin-ийг булаах) зөвхөн super admin засна.
    if (isAdmin && +user?.role !== Role.super_admin && +user?.id !== +id) {
      if (!hasPermission(user, 'users.manage', [Role.admin, Role.tester])) {
        throw new HttpException('Энэ үйлдэлд эрх хүрэлцэхгүй (users.manage).', HttpStatus.FORBIDDEN);
      }
      const target = await this.userService.getUser(id);
      if ([Role.admin, Role.tester, Role.super_admin].includes(+target?.role)) {
        throw new HttpException('Админы бүртгэлийг зөвхөн super admin засна.', HttpStatus.FORBIDDEN);
      }
    }

    const { role, wallet, password, emailVerified, forget, permissions, ...safe } =
      (updateUserDto ?? {}) as any;

    // role-ыг зөвхөн super_admin өөрчилнө.
    const body = +user?.role === Role.super_admin ? updateUserDto : safe;

    return this.userService.update(+id, body as CreateUserDto);
  }

  /** v1.5.0: admin эрхийн жагсаалт (Admin → "Админ эрхтэй" хуудас). */
  @SUPER()
  @Get('permissions/catalog')
  permissionCatalog() {
    return PERMISSIONS;
  }

  /** null = бүх эрх (хуучин зан төлөв), [] = ямар ч нарийн эрхгүй. */
  @SUPER()
  @Patch(':id/permissions')
  setPermissions(
    @Param('id') id: string,
    @Body() body: { permissions: string[] | null },
  ) {
    const list = body?.permissions;
    if (list !== null && (!Array.isArray(list) || list.some((p) => !PERMISSION_KEYS.includes(p as any)))) {
      throw new HttpException(`permissions: null эсвэл ${PERMISSION_KEYS.join(', ')}-ийн жагсаалт.`, HttpStatus.BAD_REQUEST);
    }
    return this.userService.update(+id, {
      email: null,
      permissions: list ? [...new Set(list)] : null,
    } as any);
  }

  // ⚠️ Өмнө нь @Public байсан — хэн ч дурын хэрэглэгчийг устгах боломжтой байв.
  @ApiBearerAuth('access-token')
  @Roles(Role.super_admin)
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.userService.remove(+id);
  }
}
