import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DataSource, IsNull } from 'typeorm';
import { SUPER } from 'src/auth/guards/role/role.decorator';
import { Role } from 'src/auth/guards/role/role.enum';
import { OrgApiKeyEntity } from './org-api-key.entity';
import {
  invalidIps,
  newKey,
  ORG_API_FIELDS,
  ORG_API_SCOPES,
} from './org-api.access';

type KeyBody = {
  orgId?: number;
  name?: string;
  ips?: string[];
  blockedScopes?: string[];
  blockedFields?: string[];
};

/** Түлхүүр дээрх тохиргоог шалгаад цэвэрлэнэ (зөвхөн ирсэн талбарууд). */
export function cleanKeyBody(b: KeyBody) {
  const out: Partial<OrgApiKeyEntity> = {};
  const bad = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);
  if (b.name !== undefined) out.name = String(b.name).slice(0, 100) || null;
  if (b.ips !== undefined) {
    const wrong = invalidIps(b.ips);
    if (wrong.length) throw bad(`IP / CIDR буруу: ${wrong.join(', ')}`);
    out.ips = [...new Set(b.ips.map((x) => String(x).trim()))];
  }
  for (const [k, allowed] of [
    ['blockedScopes', ORG_API_SCOPES],
    ['blockedFields', ORG_API_FIELDS],
  ] as const) {
    const v = b[k];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.some((x) => !(x in allowed)))
      throw bad(`${k}: ${Object.keys(allowed).join(', ')}`);
    out[k] = [...new Set(v)];
  }
  return out;
}

/** v1.5.0 №13: байгууллагын API түлхүүр олгох / засах / цуцлах — зөвхөн super admin. */
@ApiTags('Org API (удирдлага)')
@ApiBearerAuth('access-token')
@SUPER()
@Controller('org-api-keys')
export class OrgApiKeysController {
  constructor(private readonly ds: DataSource) {}

  private repo = () => this.ds.getRepository(OrgApiKeyEntity);

  @Get('catalog')
  catalog() {
    return { scopes: ORG_API_SCOPES, fields: ORG_API_FIELDS };
  }

  @Get()
  list(@Query('orgId') orgId: string) {
    return this.repo().find({
      where: { orgId: +orgId },
      order: { id: 'DESC' },
    });
  }

  /** Түлхүүрийг ЗӨВХӨН энэ хариунд харуулна — дараа нь сэргээх боломжгүй. */
  @Post()
  async create(@Body() body: KeyBody, @Request() { user }) {
    const [org] = await this.ds.query(
      `SELECT id, role FROM users WHERE id = $1`,
      [+body?.orgId],
    );
    if (!org || +org.role !== Role.organization)
      throw new HttpException('Байгууллага олдсонгүй.', HttpStatus.BAD_REQUEST);
    const clean = cleanKeyBody({
      ...body,
      ips: body?.ips ?? [],
      blockedScopes: body?.blockedScopes ?? [],
      blockedFields: body?.blockedFields ?? [],
    });
    if (!clean.ips.length)
      throw new HttpException(
        'Дор хаяж нэг IP / CIDR оруулна уу.',
        HttpStatus.BAD_REQUEST,
      );
    const { key, prefix, keyHash } = newKey();
    const saved = await this.repo().save({
      ...clean,
      orgId: org.id,
      prefix,
      keyHash,
      createdBy: user?.id ?? null,
    });
    const { keyHash: _h, ...row } = saved;
    return { ...row, key };
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: KeyBody) {
    const clean = cleanKeyBody(body ?? {});
    if (clean.ips && !clean.ips.length)
      throw new HttpException(
        'Дор хаяж нэг IP / CIDR оруулна уу.',
        HttpStatus.BAD_REQUEST,
      );
    if (Object.keys(clean).length) {
      const r = await this.repo().update({ id: +id }, clean);
      if (!r.affected) throw new NotFoundException();
    }
    return this.repo().findOneBy({ id: +id });
  }

  @Delete(':id')
  async revoke(@Param('id') id: string) {
    const r = await this.repo().update(
      { id: +id, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (!r.affected)
      throw new NotFoundException(
        'Түлхүүр олдсонгүй эсвэл аль хэдийн цуцлагдсан.',
      );
    return { revoked: true };
  }
}
