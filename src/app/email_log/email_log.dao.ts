import { Injectable } from '@nestjs/common';
import { Between, DataSource, ILike, Repository } from 'typeorm';
import { UserEntity } from 'src/app/user/entities/user.entity';
import { EmailLogEntity } from './email_log.entity';
import { EmailLogDto } from './email_log.dto';
import { EmailLogStatus } from 'src/base/constants';
import { PaginationDto } from 'src/base/decorator/pagination';

@Injectable()
export class EmailLogDao {
  private db: Repository<EmailLogEntity>;
  constructor(private dataSource: DataSource) {
    this.db = this.dataSource.getRepository(EmailLogEntity);
  }

  create = async (dto: EmailLogDto, user?: UserEntity) => {
    const res = this.db.create({
      ...dto,
    });
    await this.db.save(res);
    return res.id;
  };

  count = async () => {
    return await this.db.count();
  };

  updateStatus = async ({
    id,
    status,
    attemps,
    error,
    date,
    providerId,
  }: {
    id: number;
    status: EmailLogStatus;
    attemps?: number;
    error?: string | null;
    date?: Date;
    providerId?: string;
  }) => {
    // Зөвхөн ирсэн талбаруудыг (undefined биш) шинэчилнэ.
    const patch: Partial<EmailLogEntity> = { status };
    if (attemps !== undefined) patch.attemps = attemps;
    if (error !== undefined) patch.error = error;
    if (date !== undefined) patch.lastAttemptAt = date;
    if (providerId !== undefined) patch.providerId = providerId;
    await this.db.update(id, patch);
  };

  /** Webhook: providerId-аар олж, `keep` төлөвтэй бол дарж бичихгүй. Шинэчилсэн мөрийн тоо. */
  updateByProvider = async (
    providerId: string,
    patch: { status: EmailLogStatus; error?: string },
    keep: EmailLogStatus[],
  ) => {
    const qb = this.db
      .createQueryBuilder()
      .update(EmailLogEntity)
      .set(patch)
      .where('"providerId" = :providerId', { providerId });
    if (keep.length) qb.andWhere('status NOT IN (:...keep)', { keep: keep.map(String) });
    const res = await qb.execute();
    return res.affected ?? 0;
  };

  public async findOne(id: number) {
    return await this.db.findOne({ where: { id } });
  }

  public async findAll(pg: PaginationDto) {
    const { user, page, limit, status, startDate, endDate, email, type } = pg;
    const total = await this.db.count();
    const where: any = {};
    if (status !== undefined) {
      where.status = status;
    }
    if (type !== undefined) {
      where.type = type;
    }

    if (email !== undefined) {
      where.toEmail = ILike(`%${email}%`);
    }
    if (user !== undefined) {
      where.user = {
        id: user,
      };
    }
    if (startDate && endDate) {
      where.createdAt = Between(startDate, endDate);
    }

    const [data, count] = await this.db.findAndCount({
      where,
      relations: ['user'],
      skip: (page - 1) * limit,
      take: limit,
      order: {
        createdAt: 'DESC',
      },
    });
    return {
      data,
      count,
      total,
    };
  }

  delete = async (id: number) => {
    const res = await this.db.delete(id);
    return res;
  };
}
