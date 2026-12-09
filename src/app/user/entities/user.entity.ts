import { AssessmentEntity } from 'src/app/assessment/entities/assessment.entity';
import { BlogEntity } from 'src/app/blog/entities/blog.entity';
import { EmailLogEntity } from 'src/app/email_log/email_log.entity';
import { ExamEntity } from 'src/app/exam/entities/exam.entity';
import { FeedbackEntity } from 'src/app/feedback/entities/feedback.entity';
import { PaymentEntity } from 'src/app/payment/entities/payment.entity';
import { TransactionEntity } from 'src/app/payment/entities/transaction.entity';
import { UserServiceEntity } from 'src/app/user.service/entities/user.service.entity';
import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  OneToMany,
  CreateDateColumn,
} from 'typeorm';

@Entity('users')
export class UserEntity {
  @PrimaryGeneratedColumn('increment')
  id?: number;

  @Column({ unique: true })
  email: string;
  @Column({ nullable: true })
  lastname: string;
  @Column({ nullable: true })
  firstname: string;

  // select:false — find / relations / join-д ХЭЗЭЭ Ч орохгүй (өмнө нь нийтийн API-аар hash гадагш гардаг байв).
  // Зөвхөн UserDao.getByEmail(email, true) (нэвтрэх, OTP шалгах) тодорхой авна.
  @Column({ nullable: true, select: false })
  password?: string;
  @Column({ nullable: true })
  profile?: string;
  @Column()
  role: number;
  @Column({ nullable: true })
  phone?: string;
  @Column({ nullable: true })
  organizationPhone?: string;
  @Column({ nullable: true })
  organizationName?: string;
  @Column({ nullable: true })
  organizationRegisterNumber?: string;
  @Column({ nullable: true })
  position?: string;
  // Нууц үг сэргээх OTP — password-тэй адил select:false.
  @Column({ nullable: true, select: false })
  forget?: string;
  @CreateDateColumn({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  createdAt?: Date;

  /** v1.5.0: admin / tester-ийн эрх (auth/guards/role/permissions.ts). null = бүх эрх. */
  @Column({ type: 'jsonb', nullable: true })
  permissions?: string[] | null;

  /** №5: шинэ тестийн мэдэгдэл (email / SMS) авахгүй. */
  @Column({ default: false })
  notifyOptOut?: boolean;
  @Column({ default: 0 })
  wallet: number;
  @Column({ default: false })
  emailVerified?: boolean;
  @OneToMany(() => PaymentEntity, (payment) => payment.user, {
    nullable: true,
  })
  payments?: PaymentEntity[];
  @OneToMany(() => PaymentEntity, (payment) => payment.user, {
    nullable: true,
  })
  charges?: PaymentEntity[];
  @OneToMany(() => PaymentEntity, (payment) => payment.user, {
    nullable: true,
  })
  emailLogs?: EmailLogEntity[];
  @OneToMany(() => UserServiceEntity, (service) => service.user, {
    nullable: true,
  })
  services?: UserServiceEntity[];
  @OneToMany(() => FeedbackEntity, (feedback) => feedback.user, {
    nullable: true,
  })
  feedbacks?: FeedbackEntity[];
  @OneToMany(() => BlogEntity, (feedback) => feedback.user, {
    nullable: true,
  })
  blogs?: BlogEntity[];
  @OneToMany(() => AssessmentEntity, (assessment) => assessment.owner, {
    nullable: true,
  })
  assessments?: AssessmentEntity[];
  @OneToMany(() => ExamEntity, (exam) => exam.user, {
    nullable: true,
  })
  exams?: ExamEntity[];
}
