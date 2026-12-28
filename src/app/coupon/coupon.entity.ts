import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** limit = энэ тестээс авах дээд тоо; null бол купоны нийт тоо (`total`) хамаарна. */
export type CouponItem = { assessment: number; limit: number | null; used: number };

/** Үнэгүй тестийн эрх. Хөнгөлөлт, хэтэвчний мөнгө БИШ — ашиглахад userService (price 0) үүснэ. */
@Entity('coupon')
export class CouponEntity {
  @PrimaryGeneratedColumn('increment')
  id: number;

  /** Купон эзэмшигч (байгууллага эсвэл хэрэглэгч). */
  @Column()
  owner: number;

  @Column({ type: 'jsonb' })
  items: CouponItem[];

  /** Бүх тестээс нийлээд авах тоо; null бол тест бүрийн `limit` үйлчилнэ. */
  @Column({ type: 'int', nullable: true })
  total: number | null;

  /** null = хугацаагүй. */
  @Column({ type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  @Column({ default: true })
  active: boolean;

  @Column()
  createdBy: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
