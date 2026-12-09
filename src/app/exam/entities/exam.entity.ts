import { UserServiceEntity } from 'src/app/user.service/entities/user.service.entity';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ExamDetailEntity } from './exam.detail.entity';
import { UserAnswerEntity } from 'src/app/user.answer/entities/user.answer.entity';
import { AssessmentEntity } from 'src/app/assessment/entities/assessment.entity';
import { UserEntity } from 'src/app/user/entities/user.entity';

@Entity('exam')
export class ExamEntity {
  @PrimaryGeneratedColumn('increment')
  id?: number;

  //   token|code|url|sequence
  @Column({nullable: true})
  code: string;
  // assessment name
  @Column()
  assessmentName: string;
  // @Column({ nullable: true })
  // result: string;
  @Column({ nullable: true })
  email: string;
  @Column({ nullable: true })
  firstname: string;
  @Column({ nullable: true })
  lastname: string;
  @Column({ nullable: true })
  phone: string;
  @Column({ default: true, nullable: true })
  visible: boolean;
  // Studio-оос admin эрхээр өгсөн туршилтын шалгалт (perf-bootstrap) — тайлан үүсгэхгүй, дараа нь устгана.
  @Column({ default: false })
  isPreview?: boolean;

  /** Тайланг хэдэн удаа үзсэн (үнэгүй харалтын тоолуур — paywall-д хэрэглэнэ). */
  @Column({ default: 0 })
  reportViewCount: number;

  /** Сүүлд тайлан үзсэн хугацаа (30 минутын дотор дахин үзвэл дахин тоолохгүй). */
  @Column({ nullable: true, type: 'timestamp' })
  reportViewedAt: Date;

  @Column({ nullable: true })
  startDate: Date;
  @CreateDateColumn({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  createdAt: Date;

  @Column({ nullable: true })
  endDate: Date;
  @Column({ nullable: true })
  userEndDate: Date;
  @Column({ nullable: true })
  userStartDate: Date;

  /**
   * №3: тухайн хэсгийн (category) хугацаа серверт хэзээ эхэлсэн. Reload / дундаас орох үед хэсгийн
   * timer дахин бүтнээрээ эхлэхгүй. `categoryStartedFor` = аль хэсгийн цаг вэ.
   */
  @Column({ nullable: true, type: 'timestamptz' })
  categoryStartedAt: Date;

  @Column({ nullable: true, type: 'int' })
  categoryStartedFor: number;

  /**
   * Заавал бөглөх асуултуудаа бөглөж дууссан бүлгүүд (questionCategory id). Бүлэг хооронд алгасаж
   * шилжихээс сэргийлнэ (exam-resume.ts → canNavigateTo). null = энэ дүрмээс өмнө эхэлсэн шалгалт
   * (хариулттай бүлгүүдийг бөглөгдсөн гэж үзнэ).
   */
  @Column({ nullable: true, type: 'int', array: true })
  completedCategories: number[];

  /** №4: soft delete (байгууллага / admin устгасан). Код ажиллахаа больж, жагсаалтаас нуугдана. */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt?: Date;

  @ManyToOne(() => UserServiceEntity, (service) => service.exams, {
    onDelete: 'CASCADE',
  })
  service: UserServiceEntity;
  @ManyToOne(() => AssessmentEntity, (service) => service.exams, {
    onDelete: 'CASCADE',
  })
  assessment: AssessmentEntity;
  @OneToMany(() => ExamDetailEntity, (detail) => detail.exam, {
    nullable: true,
  })
  details: ExamDetailEntity[];
  @OneToMany(() => UserAnswerEntity, (userAns) => userAns.exam)
  userAnswers: UserAnswerEntity[];
  @ManyToOne(() => UserEntity, (user) => user.exams)
  user: UserEntity;
}
