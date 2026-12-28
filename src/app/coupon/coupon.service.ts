import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, FindOptionsWhere, In } from 'typeorm';
import { AssessmentStatus, PaymentStatus } from 'src/base/constants';
import { Role } from 'src/auth/guards/role/role.enum';
import { AssessmentEntity } from '../assessment/entities/assessment.entity';
import { UserEntity } from '../user/entities/user.entity';
import { UserServiceEntity } from '../user.service/entities/user.service.entity';
import { CouponEntity, CouponItem } from './coupon.entity';

export const MAX_COUPON_COUNT = 100_000;

export type CreateCouponDto = {
  owner: number;
  /** total өгвөл item.count хэрэггүй. */
  items: { assessment: number; count?: number }[];
  total?: number | null;
  expiresAt?: string | null;
};

const bad = (message: string, status = HttpStatus.BAD_REQUEST) =>
  new HttpException(message, status);
const isCount = (n: unknown) =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_COUPON_COUNT;

const remainingOf = (c: Pick<CouponEntity, 'items' | 'total'>, item: CouponItem) =>
  c.total != null
    ? c.total - c.items.reduce((sum, i) => sum + i.used, 0)
    : (item.limit ?? 0) - item.used;

@Injectable()
export class CouponService {
  constructor(private readonly ds: DataSource) {}

  public async create(dto: CreateCouponDto, admin: number) {
    const total = dto?.total ?? null;
    if (total !== null && !isCount(total)) throw bad('Нийт тоо буруу байна.');

    const items = Array.isArray(dto?.items) ? dto.items : [];
    const ids = items.map((i) => i?.assessment);
    if (!ids.length || !ids.every(Number.isInteger) || new Set(ids).size !== ids.length)
      throw bad('Тестээ давхардалгүй сонгоно уу.');
    if (total === null && !items.every((i) => isCount(i.count)))
      throw bad('Тест бүрийн тоог оруулна уу.');

    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && !(expiresAt.getTime() > Date.now()))
      throw bad('Дуусах хугацаа ирээдүйд байх ёстой.');

    const owner = Number.isInteger(dto.owner)
      ? await this.ds.getRepository(UserEntity).findOneBy({ id: dto.owner })
      : null;
    if (!owner || ![Role.client, Role.organization].includes(+owner.role))
      throw bad('Байгууллага эсвэл хэрэглэгч олдсонгүй.');
    if ((await this.ds.getRepository(AssessmentEntity).countBy({ id: In(ids) })) !== ids.length)
      throw bad('Тест олдсонгүй.');

    return this.ds.getRepository(CouponEntity).save({
      owner: owner.id,
      items: items.map((i) => ({
        assessment: i.assessment,
        limit: total === null ? i.count : null,
        used: 0,
      })),
      total,
      expiresAt,
      createdBy: admin,
    });
  }

  /** Нөхцөлгүй бол бүх купон (admin). */
  public async list(where: FindOptionsWhere<CouponEntity> = {}) {
    // shortcut: сүүлийн 500 купон, үүнээс олон болвол хуудаслалт нэмнэ.
    const coupons = await this.ds.getRepository(CouponEntity).find({
      where,
      order: { id: 'DESC' },
      take: 500,
    });
    const tests = await this.ds.getRepository(AssessmentEntity).find({
      select: ['id', 'name'],
      where: { id: In(coupons.flatMap((c) => c.items.map((i) => i.assessment))) },
    });
    const users = await this.ds.getRepository(UserEntity).find({
      select: ['id', 'email', 'firstname', 'lastname', 'organizationName', 'role', 'phone'],
      where: { id: In(coupons.map((c) => c.owner)) },
    });
    const names = new Map(tests.map((t) => [t.id, t.name]));
    const owners = new Map(users.map((u) => [u.id, u]));

    return coupons.map((c) => {
      const items = c.items.map((i) => ({
        ...i,
        name: names.get(i.assessment) ?? `#${i.assessment}`,
        remaining: remainingOf(c, i),
      }));
      return {
        ...c,
        owner: owners.get(c.owner) ?? ({ id: c.owner } as Partial<UserEntity>),
        items,
        status: !c.active
          ? 'cancelled'
          : items.every((i) => i.remaining <= 0)
            ? 'used'
            : c.expiresAt && c.expiresAt <= new Date()
              ? 'expired'
              : 'active',
      };
    });
  }

  /** Цаашид ашиглахыг зогсооно; аль хэдийн авсан эрх хэвээр. */
  public async cancel(id: number) {
    const r = await this.ds.getRepository(CouponEntity).update({ id }, { active: false });
    if (!r.affected) throw bad('Купон олдсонгүй.', HttpStatus.NOT_FOUND);
    return { id };
  }

  /** Купоноос `count` эрх авч userService үүсгэнэ. Мөрийг түгждэг тул зэрэг хүсэлтээр хэтрэхгүй. */
  public async use(
    id: number,
    dto: { assessment: number; count: number },
    user: { id: number; role: number },
  ) {
    const count = dto?.count;
    if (!isCount(count)) throw bad('Тестийн тоо буруу байна.');
    // Хэрэглэгчийн дэлгэц нэг худалдан авалтыг нэг оролдлого гэж үздэг (usedUserCount === 0).
    if (+user.role === Role.client && count !== 1)
      throw bad('Нэг удаад 1 эрх ашиглана.');

    return this.ds.transaction(async (m) => {
      const coupon = await m.findOne(CouponEntity, {
        where: { id, owner: +user.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!coupon || !coupon.active) throw bad('Купон олдсонгүй.', HttpStatus.NOT_FOUND);
      if (coupon.expiresAt && coupon.expiresAt <= new Date())
        throw bad('Купоны хугацаа дууссан байна.', HttpStatus.GONE);

      const item = coupon.items.find((i) => i.assessment === dto.assessment);
      if (!item) throw bad('Энэ тестэд купон үйлчлэхгүй.');
      if (remainingOf(coupon, item) < count)
        throw bad('Купоны үлдэгдэл хүрэлцэхгүй байна.', HttpStatus.PAYMENT_REQUIRED);

      const test = await m.findOneBy(AssessmentEntity, { id: item.assessment });
      if (!test || test.status === AssessmentStatus.ARCHIVE)
        throw bad('Тест идэвхгүй байна.');

      item.used += count;
      await m.update(CouponEntity, id, { items: coupon.items });
      const service = await m.save(UserServiceEntity, {
        price: 0,
        count,
        usedUserCount: 0,
        status: PaymentStatus.SUCCESS,
        couponId: id,
        user: { id: coupon.owner },
        assessment: { id: test.id },
      });
      return { service: service.id, assessment: test.id, remaining: remainingOf(coupon, item) };
    });
  }
}
