import { AssessmentEntity } from 'src/app/assessment/entities/assessment.entity';
import { ExamEntity } from 'src/app/exam/entities/exam.entity';
import { TransactionEntity } from 'src/app/payment/entities/transaction.entity';
import { UserEntity } from 'src/app/user/entities/user.entity';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('userService')
export class UserServiceEntity {
  @PrimaryGeneratedColumn('increment')
  id?: number;

  @Column()
  price: number;

  @Column()
  count: number;
  @Column()
  usedUserCount: number;

  @Column({ nullable: true })
  status: number;

  /**
   * QPay invoice_id — төлбөрийг ЗӨВХӨН энэ нэхэмжлэхээр баталгаажуулна
   * (callback / polling-д ирсэн бусад id-д итгэхгүй). Өмнөх мөрүүдэд null.
   */
  @Column({ nullable: true })
  qpayInvoiceId: string;

  /**
   * №6: дууссаны дараа шалгуулагч үр дүнгээ харах эсэх — service бүрд. null = assessment-ийн default
   * (`showResultOnComplete`). Хэрэглэх: `effectiveShowResult()`.
   */
  @Column({ nullable: true, type: 'boolean' })
  showResult: boolean | null;

  /** Купоноор авсан эрх (price 0 боловч "үнэгүй тест" БИШ: квот үйлчилнэ, тайлан нээлттэй). */
  @Column({ nullable: true, type: 'int' })
  couponId: number | null;

  @ManyToOne(() => UserEntity, (user) => user.services)
  user: UserEntity;
  @ManyToOne(() => AssessmentEntity, (assessment) => assessment.services, {
    onDelete: 'CASCADE',
  })
  assessment: AssessmentEntity;
  @CreateDateColumn({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  createdAt: Date;

  /** №4: soft delete — шалгалтуудтай нь хамт. */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt?: Date;

  @OneToMany(() => ExamEntity, (exam) => exam.service, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  exams: ExamEntity[];
  @OneToMany(() => TransactionEntity, (transaction) => transaction.service, {
    nullable: true,
  })
  transactions: TransactionEntity[];
}
