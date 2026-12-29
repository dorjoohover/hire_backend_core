import {
  Req,
  ForbiddenException,
  BadRequestException,
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Request,
  Query,
} from '@nestjs/common';
import { AssessmentService } from './assessment.service';
import { CreateAssessmentDto } from './dto/create-assessment.dto';
import { UpdateAssessmentDto } from './dto/update-assessment.dto';
import { CreateAssessmentLevelDto } from './dto/create.assessment.level.dto';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { ADMINS, Roles } from 'src/auth/guards/role/role.decorator';
import { Admins, Role } from 'src/auth/guards/role/role.enum';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { PQ } from 'src/base/decorator/use-pagination-query.decorator';
import { AssessmentStatus } from 'src/base/constants';
import { Pagination } from 'src/base/decorator/pagination.decorator';
import { PaginationDto } from 'src/base/decorator/pagination';
import { Perm } from 'src/auth/guards/role/permissions';
import { SupplierScope } from 'src/auth/guards/role/supplier-scope';

@Controller('assessment')
@ApiBearerAuth('access-token')
export class AssessmentController {
  constructor(private readonly assessmentService: AssessmentService) {}
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @ApiOperation({
    summary: 'assessment uusgene',
  })
  @Perm('tests.edit')
  @SupplierScope('create')
  @Post()
  create(@Body() dto: CreateAssessmentDto, @Request() { user }) {
    // №7: нийлүүлэгчийн тест ноорог, архив төлөвтэй үүснэ (нийтлэх, хувь тогтоох нь admin-ий хяналтаар).
    const own = +user['role'] === Role.supplier ? { status: AssessmentStatus.ARCHIVE, reviewStatus: 'draft', reviewNote: null, supplierShare: null } : {};
    return this.assessmentService.create({ ...dto, ...own } as any, user['id']);
  }

  @Public()
  @PQ(['type', 'status', 'name', 'category', 'createdUser'])
  @Get('all')
  async findAll(@Pagination() pg: PaginationDto, @Request() req) {
    console.log('USER:', req.user);
    const user = req.user || null;
    const res = await this.assessmentService.findAll(pg, user);

    return res;
  }

  @Public()
  @Get('new')
  @ApiQuery({ name: 'page', required: true, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: true, type: Number, example: 10 })
  @ApiQuery({ name: 'name', required: false, type: String })
  @ApiQuery({ name: 'category', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, type: Number })
  @ApiQuery({ name: 'type', required: false, type: Number })
  @ApiQuery({ name: 'createdUser', required: false, type: Number })
  @ApiQuery({
    name: 'sortBy',
    required: true,
    enum: ['updatedAt', 'price', 'count', 'completeness', 'createdAt'],
    example: 'createdAt',
  })
  @ApiQuery({
    name: 'sortDir',
    required: true,
    enum: ['ASC', 'DESC'],
    example: 'DESC',
  })
  async findNew(
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('name') name?: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('createdUser') createdUser?: string,
    @Query('sortBy') sortBy: string = 'createdAt',
    @Query('sortDir') sortDir: string = 'DESC',
    @Request() req?: any,
  ) {
    // №7: нийлүүлэгчид зөвхөн өөрийн тестүүд (admin апп-ын жагсаалт).
    if (+req?.user?.role === Role.supplier) createdUser = String(req.user.id);
    const res = await this.assessmentService.findNew(
      +page,
      +limit,
      {
        name,
        category: category ? +category : undefined,
        status: status ? +status : undefined,
        type: type ? +type : undefined,
        createdUser: createdUser ? +createdUser : undefined,
      },
      sortBy as any,
      sortDir.toUpperCase() as 'ASC' | 'DESC',
    );
    // Хянагчийн тайлбарыг зөвхөн ажилтан, эзэн нийлүүлэгч харна (route нь @Public).
    if (![...Admins, Role.supplier].includes(+req?.user?.role)) {
      res.data = res.data.map((a) => ({ ...a, reviewNote: null }));
    }
    return res;
  }

  @Public()
  @Get('home/page')
  findHomePage() {
    return this.assessmentService.findHomePage();
  }

  @Public()
  @Get(':id')
  @ApiParam({ name: 'id' })
  findOne(@Param('id') id: string) {
    return this.assessmentService.findOne(+id);
  }
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('tests.edit')
  @SupplierScope('assessment:param')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: CreateAssessmentDto,
    @Request() { user },
  ) {
    if (+user['role'] === Role.supplier) {
      const { status, reviewStatus, reviewNote, supplierShare, createdUser, ...rest } = dto as any;
      dto = rest;
    }
    return this.assessmentService.update(+id, dto, user['id']);
  }

  /** Body: { supplier, month } — хаасан сарыг дахин нээнэ (алдаатай хаасан үед). */
  // `:id/reopen`-оос ӨМНӨ — эс бөгөөс POST supplier/reopen тэнд орж admin-д 403 өгнө.
  @ADMINS()
  @Perm('payments.manage')
  @Post('supplier/reopen')
  reopenSupplierMonth(@Body() body: { supplier: number; month: string }) {
    return this.assessmentService.reopenSupplierMonth(
      +body?.supplier,
      body?.month,
    );
  }

  /** №7: нийлүүлэгч тестээ хянуулахаар илгээнэ (ноорог / буцаагдсан → review). */
  @Roles(Role.supplier)
  @SupplierScope('assessment:param')
  @Post(':id/submit')
  submit(@Param('id') id: string) {
    return this.assessmentService.setReview(+id, ['draft', 'rejected'], { reviewStatus: 'review' });
  }

  /** Нийлүүлэгчийн орчин: батлагдсан тестээ дахин засахаар нээнэ (approved → draft); засаад дахин илгээнэ. */
  @Roles(Role.supplier)
  @SupplierScope('assessment:param:read')
  @Post(':id/reopen')
  reopen(@Param('id') id: string) {
    return this.assessmentService.setReview(+id, ['approved'], { reviewStatus: 'draft', reviewNote: null });
  }

  /** №7: admin хянана. Body: { approve: boolean, note?, supplierShare? (0–100) }. */
  @ADMINS()
  @Perm('tests.edit')
  @Post(':id/review')
  review(@Param('id') id: string, @Body() body: { approve?: boolean; note?: string; supplierShare?: number }) {
    const share = body?.supplierShare;
    if (share != null && !(Number.isInteger(share) && share >= 0 && share <= 100)) {
      throw new BadRequestException('supplierShare: 0–100 бүхэл тоо.');
    }
    return this.assessmentService.setReview(+id, ['review'], {
      reviewStatus: body?.approve ? 'approved' : 'rejected',
      reviewNote: String(body?.note ?? '').slice(0, 2000) || null,
      ...(share != null ? { supplierShare: share } : {}),
    });
  }

  /** №7: нийлүүлэгчийн самбар — тест бүрийн урилга, тест өгсөн хүн, орлого, ногдох хэсэг. Admin: ?supplier=<id>. */
  @Roles(Role.supplier, Role.super_admin, Role.admin, Role.tester)
  @Perm('tests.edit')
  @Get('supplier/stats')
  supplierStats(@Query('supplier') supplier: string, @Request() { user }) {
    const id = +user['role'] === Role.supplier ? +user['id'] : +supplier;
    if (!id) throw new BadRequestException('supplier=<хэрэглэгчийн id>');
    return this.assessmentService.supplierStats(id);
  }

  /** Тооцоо: сарын борлуулалт / ногдох дүн (хаасан бол хадгалсан), шилжүүлэг, үлдэгдэл. Admin: ?supplier=<id>. */
  @Roles(Role.supplier, Role.super_admin, Role.admin, Role.tester)
  @Perm('payments.manage')
  @Get('supplier/ledger')
  supplierLedger(@Query('supplier') supplier: string, @Query('month') month: string, @Request() { user }) {
    const id = +user['role'] === Role.supplier ? +user['id'] : +supplier;
    if (!id) throw new BadRequestException('supplier=<хэрэглэгчийн id>');
    return this.assessmentService.supplierLedger(id, month);
  }

  @ADMINS()
  @Perm('payments.manage')
  @Get('supplier/list')
  supplierList() {
    return this.assessmentService.supplierList();
  }

  /** Body: { supplier, month: 'YYYY-MM' } — дууссан сарыг хаана. */
  @ADMINS()
  @Perm('payments.manage')
  @Post('supplier/close')
  closeSupplierMonth(@Body() body: { supplier: number; month: string }, @Request() { user }) {
    return this.assessmentService.closeSupplierMonth(+body?.supplier, body?.month, +user['id']);
  }

  /** Body: { supplier, amount, paidAt: 'YYYY-MM-DD', note? } — нийлүүлэгчид шилжүүлсэн мөнгө. */
  @ADMINS()
  @Perm('payments.manage')
  @Post('supplier/payout')
  addSupplierPayout(@Body() body: { supplier: number; amount: number; paidAt: string; note?: string }, @Request() { user }) {
    return this.assessmentService.addSupplierPayout(+body?.supplier, body, +user['id']);
  }

  @ADMINS()
  @Perm('payments.manage')
  @Delete('supplier/payout/:id')
  removeSupplierPayout(@Param('id') id: string) {
    return this.assessmentService.removeSupplierPayout(+id);
  }

  // Тест устгах — ЗӨВХӨН super admin. RolesGuard нь admin app-ийн admin / tester-ийг
  // @Roles-оос үл хамааран нэвтрүүлдэг тул энд шууд шалгана.
  @Roles(Role.super_admin)
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: any) {
    if (Number(req?.user?.role) !== Role.super_admin) {
      throw new ForbiddenException('Тестийг зөвхөн super admin устгах эрхтэй.');
    }
    return this.assessmentService.remove(+id);
  }

  @ADMINS()
  @Perm('tests.edit')
  @Delete()
  clear() {
    return this.assessmentService.clear();
  }
}
