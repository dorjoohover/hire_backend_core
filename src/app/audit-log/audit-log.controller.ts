import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { SUPER } from 'src/auth/guards/role/role.decorator';
import { Pagination } from 'src/base/decorator/pagination.decorator';
import { PaginationDto } from 'src/base/decorator/pagination';
import { PQ } from 'src/base/decorator/use-pagination-query.decorator';
import { AuditLogEntity } from './audit-log.entity';

@ApiBearerAuth('access-token')
@Controller('audit-log')
export class AuditLogController {
  constructor(private readonly ds: DataSource) {}

  /** Зөвхөн super admin. Шүүлтүүр: user (id), email, method, path (агуулсан), startDate, endDate. */
  @SUPER()
  @Get()
  @PQ(['user', 'email', 'method', 'path', 'startDate', 'endDate'])
  async list(@Pagination() pg: PaginationDto) {
    const limit = Math.min(Math.max(+pg.limit || 20, 1), 200);
    const page = Math.max(+pg.page || 1, 1);
    const qb = this.ds.getRepository(AuditLogEntity).createQueryBuilder('a');
    if (pg.user) qb.andWhere('a."userId" = :u', { u: +pg.user });
    if (pg.email) qb.andWhere('a.email ILIKE :e', { e: `%${pg.email}%` });
    if (pg.method)
      qb.andWhere('a.method = :m', { m: String(pg.method).toUpperCase() });
    if (pg.path) qb.andWhere('a.path ILIKE :p', { p: `%${pg.path}%` });
    if (pg.startDate) qb.andWhere('a."createdAt" >= :s', { s: pg.startDate });
    if (pg.endDate) qb.andWhere('a."createdAt" < :t', { t: pg.endDate });
    const [data, count] = await qb
      .orderBy('a."createdAt"', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { data, count };
  }
}
