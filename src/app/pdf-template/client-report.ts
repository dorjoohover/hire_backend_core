import type { DataSource } from 'typeorm';

/**
 * Hire Client (байгууллагын тайлангийн самбар)-ийн тест бүрийн карт — Studio-ийн «📊 Client тайлан» tab-аас
 * тохируулна, client нь GET /org-api/report-configs-оор татна (client/src/lib/hire/sync.ts). Хэсэг null бол харуулахгүй.
 * Тохиргоогүй тест client дээр байгаа өгөгдлөөрөө (түвшин, оноо, дэд хэмжүүр) автоматаар гарна.
 * DDL: perf-bootstrap (assessment_client_report).
 */
export type ClientReportConfig = {
  hidden: boolean;
  title: string | null;
  description: string | null;
  levels: { chart: 'hbar' | 'bar' | 'pie' } | null;
  score: { max: number | null; unit: string | null } | null;
  subscales: { chart: 'radar' | 'bar' } | null;
  /** Оноо >= from бол label (өсөхөөр). Хоосон бол Hire-ийн үр дүнгийн түвшин. */
  thresholds: { from: number; label: string }[];
};

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pick = <T extends string>(v: unknown, allowed: readonly T[]): T => (allowed.includes(v as T) ? (v as T) : allowed[0]);

/** Studio-оос ирсэн тохиргоог (админ ч гэсэн) client руу дамжихаас өмнө хэлбэржүүлнэ. */
export function cleanClientReport(input: unknown): ClientReportConfig {
  const o: any = input && typeof input === 'object' ? input : {};
  const max = num(o.score?.max);
  const thresholds = (Array.isArray(o.thresholds) ? o.thresholds : [])
    .map((t: any) => ({ from: num(t?.from), label: str(t?.label, 100) }))
    .filter((t: any): t is { from: number; label: string } => t.from !== null && !!t.label)
    .sort((a: any, b: any) => a.from - b.from)
    .filter((t: any, i: number, a: any[]) => i === 0 || a[i - 1].from !== t.from)
    .slice(0, 20);
  return {
    hidden: o.hidden === true,
    title: str(o.title, 200),
    description: str(o.description, 2000),
    levels: o.levels ? { chart: pick(o.levels.chart, ['hbar', 'bar', 'pie'] as const) } : null,
    score: o.score ? { max: max !== null && max > 0 ? max : null, unit: str(o.score.unit, 20) } : null,
    subscales: o.subscales ? { chart: pick(o.subscales.chart, ['radar', 'bar'] as const) } : null,
    thresholds,
  };
}

export async function getClientReport(ds: DataSource, assessmentId: number) {
  const [row] = await ds.query(`SELECT config FROM assessment_client_report WHERE "assessmentId" = $1`, [assessmentId]);
  return { config: (row?.config as ClientReportConfig) ?? null };
}

export async function saveClientReport(ds: DataSource, assessmentId: number, input: unknown) {
  const config = cleanClientReport(input);
  await ds.query(
    `INSERT INTO assessment_client_report ("assessmentId", config, "updatedAt") VALUES ($1, $2, now())
     ON CONFLICT ("assessmentId") DO UPDATE SET config = excluded.config, "updatedAt" = now()`,
    [assessmentId, config],
  );
  return { config };
}

export const listClientReports = (ds: DataSource): Promise<{ assessmentId: number; config: ClientReportConfig }[]> =>
  ds.query(`SELECT "assessmentId", config FROM assessment_client_report ORDER BY "assessmentId"`);
