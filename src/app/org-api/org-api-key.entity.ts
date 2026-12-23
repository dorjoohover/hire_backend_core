import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** v1.5.0 №13: байгууллагын API түлхүүр. Нууц хэсэг хадгалагдахгүй — sha256 л. DDL: perf-bootstrap. */
@Entity('org_api_keys')
export class OrgApiKeyEntity {
  @PrimaryGeneratedColumn()
  id: number;
  @Column({ type: 'integer' })
  orgId: number;
  @Column({ type: 'varchar', length: 100, nullable: true })
  name: string | null;
  /** Түлхүүрийн нийтэд харагдах хэсэг (hk_<prefix>_…) — хайлт, лог, admin-д. */
  @Column({ type: 'varchar', length: 16, unique: true })
  prefix: string;
  @Column({ type: 'char', length: 64, select: false })
  keyHash: string;
  /** IP эсвэл CIDR. Хоосон = бүгд хаалттай; бүх IP-г зөвшөөрөх бол "0.0.0.0/0" гэж шууд бичнэ. */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  ips: string[];
  @Column({ type: 'jsonb', default: () => `'[]'` })
  blockedScopes: string[];
  @Column({ type: 'jsonb', default: () => `'[]'` })
  blockedFields: string[];
  @Column({ type: 'integer', nullable: true })
  createdBy: number | null;
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;
}
