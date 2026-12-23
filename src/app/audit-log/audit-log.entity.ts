import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** v1.5.0: admin / tester / super admin-ийн үйлдлүүд (audit.interceptor.ts). DDL: perf-bootstrap. */
@Entity('audit_log')
export class AuditLogEntity {
  @PrimaryGeneratedColumn('increment', { type: 'bigint' })
  id: string;
  @Column({ type: 'integer', nullable: true })
  userId: number | null;
  @Column({ type: 'varchar', length: 255, nullable: true })
  email: string | null;
  @Column({ type: 'integer', nullable: true })
  role: number | null;
  @Column({ type: 'varchar', length: 8 })
  method: string;
  /** Route-ийн загвар (`/api/v1/exam/pdf/:code`) — шүүхэд. */
  @Column({ type: 'varchar', length: 255 })
  route: string;
  @Column({ type: 'varchar', length: 500 })
  path: string;
  /** params + query + body (нууц талбар далдлагдсан, урт текст тасалсан). */
  @Column({ type: 'jsonb', nullable: true })
  data: any;
  @Column({ type: 'integer', nullable: true })
  status: number | null;
  @Column({ type: 'text', nullable: true })
  error: string | null;
  @Column({ type: 'integer', nullable: true })
  ms: number | null;
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
