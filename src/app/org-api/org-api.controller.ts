import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Request,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiExcludeEndpoint,
  ApiOperation,
  ApiProperty,
  ApiQuery,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { ReportPdfService } from '../exam/report-pdf.service';
import { ApiScope } from './org-api.access';
import { OrgApiFieldsInterceptor, OrgApiKeyGuard } from './org-api.guard';
import { MAX_INVITES, OrgApiService } from './org-api.service';

class InvitePerson {
  @ApiProperty({ example: 'bat@example.mn' })
  email: string;
  @ApiProperty({ required: false, example: 'Бат' })
  firstname?: string;
  @ApiProperty({ required: false, example: 'Дорж' })
  lastname?: string;
  @ApiProperty({ required: false, example: '99112233' })
  phone?: string;
  @ApiProperty({
    required: false,
    default: true,
    description: 'Шалгуулагч өөрийн үр дүнг харах эсэх',
  })
  visible?: boolean;
}

class InviteDto {
  @ApiProperty({ description: 'GET /account → services[].id' })
  serviceId: number;
  @ApiProperty({
    type: [InvitePerson],
    description: `1-${MAX_INVITES} хүн; хүн бүрт 1 эрх зарцуулна`,
  })
  people: InvitePerson[];
  @ApiProperty({ required: false, description: 'Утас руу SMS давхар илгээх' })
  sms?: boolean;
  @ApiProperty({
    required: false,
    description: 'И-мэйл илгээхгүй (кодыг өөрсдөө түгээнэ)',
  })
  noEmail?: boolean;
  @ApiProperty({ required: false, example: '2026-12-10T00:00:00Z' })
  startDate?: string;
  @ApiProperty({ required: false, example: '2026-12-31T23:59:59Z' })
  endDate?: string;
}

const LIST_QUERIES = [
  ApiQuery({ name: 'serviceId', required: false }),
  ApiQuery({ name: 'since', required: false, description: 'ISO огноо' }),
  ApiQuery({ name: 'page', required: false }),
  ApiQuery({
    name: 'limit',
    required: false,
    description: '1-200, анхдагч 50',
  }),
];
const listQueries = (): MethodDecorator => (t, k, d) =>
  LIST_QUERIES.forEach((q) => q(t, k, d));

/**
 * v1.5.0 №13: байгууллагын API — гарын авлага docs/org-api.md, Swagger /docs/org-api.
 * JWT биш: X-Api-Key + IP allowlist (OrgApiKeyGuard). Хариу бусад API шиг { succeed, payload }.
 */
@ApiTags('Org API')
@ApiSecurity('org-api-key')
@Public()
@UseGuards(OrgApiKeyGuard)
@UseInterceptors(OrgApiFieldsInterceptor)
@Controller('org-api')
export class OrgApiController {
  constructor(
    private readonly service: OrgApiService,
    private readonly pdf: ReportPdfService,
  ) {}

  @ApiScope('account.read')
  @ApiOperation({
    summary: 'Байгууллага, худалдан авсан тестүүд, үлдэгдэл эрх',
  })
  @Get('account')
  account(@Request() { user }) {
    return this.service.account(user);
  }

  @ApiScope('exams.read')
  @ApiOperation({ summary: 'Шалгалтын жагсаалт (шинэ нь эхэнд)' })
  @listQueries()
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'notStarted,started,completed,expired (таслалаар)',
  })
  @Get('exams')
  exams(@Request() { user }, @Query() q: any) {
    return this.service.exams(user, q);
  }

  @ApiScope('results.read')
  @ApiOperation({
    summary:
      'Дууссан шалгалтуудын үр дүн (дууссан огноогоор өсөх) — синк хийхэд',
  })
  @listQueries()
  @Get('results')
  results(@Request() { user }, @Query() q: any) {
    return this.service.results(user, {
      serviceId: q.serviceId,
      since: q.since,
      page: q.page,
      limit: q.limit,
    });
  }

  /** Hire-ийн байгууллагууд + results-аар гарах дууссан шалгалтын тоо — зөвхөн Hire Client (X-Client-Key); байгууллагын гарын авлагад гаргахгүй. */
  @ApiScope('organizations.read')
  @ApiExcludeEndpoint()
  @Get('organizations')
  organizations(@Query('q') q?: string) {
    return this.service.organizations(q);
  }

  /** Studio «📊 Client тайлан»-гийн тест бүрийн картын тохиргоо — зөвхөн Hire Client (X-Client-Key). */
  @ApiScope('report-configs.read')
  @ApiExcludeEndpoint()
  @Get('report-configs')
  reportConfigs() {
    return this.service.reportConfigs();
  }

  /** Тестийн асуулт тус бүрийн хариулт (raw) — зөвхөн Hire Client-ийн админ (X-Client-Key + X-Org-Id). */
  @ApiScope('answers.read')
  @ApiExcludeEndpoint()
  @Get('answers')
  answers(@Request() { user }, @Query('assessmentId') assessmentId: string) {
    return this.service.answers(user, assessmentId);
  }

  @ApiScope('results.read')
  @ApiOperation({ summary: 'Нэг шалгалтын үр дүн' })
  @Get('exams/:code/result')
  result(@Request() { user }, @Param('code') code: string) {
    return this.service.result(user, code);
  }

  @ApiScope('reports.read')
  @ApiOperation({
    summary: 'Тайлангийн PDF (бэлэн биш бол 202 — хэдэн секундийн дараа дахин)',
  })
  @Get('exams/:code/pdf')
  async report(
    @Request() { user },
    @Param('code') code: string,
    @Res() res: Response,
  ) {
    await this.service.assertOwnsExam(user, code);
    return this.pdf.stream(code, user, res);
  }

  @ApiScope('invites.write')
  @ApiOperation({ summary: 'Урилга илгээх: код үүсгээд и-мэйл (/SMS) илгээнэ' })
  @HttpCode(200)
  @Post('invites')
  invite(@Request() { user }, @Body() dto: InviteDto) {
    return this.service.invite(user, dto);
  }
}
