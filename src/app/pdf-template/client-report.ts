import type { DataSource } from 'typeorm';

/**
 * Hire Client (байгууллагын тайлангийн самбар)-ийн тест бүрийн карт — Studio-ийн «📊 Client тайлан» tab-аас
 * тохируулна, client нь GET /org-api/report-configs-оор татна (client/src/lib/hire/sync.ts). Хэсэг null бол харуулахгүй.
 * Тохиргоогүй тест client дээр байгаа өгөгдлөөрөө (түвшин, оноо, дэд хэмжүүр) автоматаар гарна.
 * DDL: perf-bootstrap (assessment_client_report).
 */
/** График: төрөл → харуулж болох өгөгдөл (эхнийх нь анхдагч). Studio, client-д ижил жагсаалттай. */
export const CHART_SOURCES = {
  distribution: ['levels'],
  bar: ['levels', 'subscales'],
  hbar: ['levels', 'subscales'],
  stacked: ['levels'],
  stacked100: ['levels'],
  pie: ['levels'],
  donut: ['levels'],
  radar: ['subscales', 'levels'],
  line: ['months', 'months_score'],
  area: ['months', 'months_score'],
  histogram: ['score'],
  boxplot: ['score', 'subscales'],
  heatmap: ['levels', 'subscales'],
  bubble: ['score'],
  combo: ['months'],
} as const;
export type ChartType = keyof typeof CHART_SOURCES;
/** Hire-ийн үр дүнд хэлтэс, албан тушаал ирдэггүй тул бүлэглэлт = сар (УБ). */
export const CHART_GROUPS = ['month'] as const;
/** Бүлэглэлт шаарддаг эсэх */
export const needsGroup = (type: string, source: string) =>
  ['stacked', 'stacked100', 'heatmap', 'bubble'].includes(type) ||
  (type === 'boxplot' && source === 'score');
export type ChartSpec = {
  type: ChartType;
  source: string;
  group: (typeof CHART_GROUPS)[number] | null;
  title: string | null;
};
export const MAX_CHARTS = 8;

export type ClientReportConfig = {
  hidden: boolean;
  title: string | null;
  description: string | null;
  levels: { chart: 'hbar' | 'bar' | 'pie' } | null;
  score: { max: number | null; unit: string | null } | null;
  subscales: { chart: 'radar' | 'bar' } | null;
  /** Оноо >= from бол label (өсөхөөр). Хоосон бол Hire-ийн үр дүнгийн түвшин. */
  thresholds: { from: number; label: string }[];
  /** Картын графикууд (дарааллаар). null = хуучин тохиргоо: levels / subscales-ээс. */
  charts: ChartSpec[] | null;
};

const str = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
const num = (v: unknown) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v))
    ? null
    : Number(v);
const pick = <T extends string>(v: unknown, allowed: readonly T[]): T =>
  allowed.includes(v as T) ? (v as T) : allowed[0];

/** Studio-оос ирсэн тохиргоог (админ ч гэсэн) client руу дамжихаас өмнө хэлбэржүүлнэ. */
export function cleanClientReport(input: unknown): ClientReportConfig {
  const o: any = input && typeof input === 'object' ? input : {};
  const max = num(o.score?.max);
  const thresholds = (Array.isArray(o.thresholds) ? o.thresholds : [])
    .map((t: any) => ({ from: num(t?.from), label: str(t?.label, 100) }))
    .filter(
      (t: any): t is { from: number; label: string } =>
        t.from !== null && !!t.label,
    )
    .sort((a: any, b: any) => a.from - b.from)
    .filter(
      (t: any, i: number, a: any[]) => i === 0 || a[i - 1].from !== t.from,
    )
    .slice(0, 20);
  return {
    hidden: o.hidden === true,
    title: str(o.title, 200),
    description: str(o.description, 2000),
    levels: o.levels
      ? { chart: pick(o.levels.chart, ['hbar', 'bar', 'pie'] as const) }
      : null,
    score: o.score
      ? {
          max: max !== null && max > 0 ? max : null,
          unit: str(o.score.unit, 20),
        }
      : null,
    subscales: o.subscales
      ? { chart: pick(o.subscales.chart, ['radar', 'bar'] as const) }
      : null,
    thresholds,
    charts: Array.isArray(o.charts)
      ? o.charts
          .filter(
            (c: any) =>
              c && Object.prototype.hasOwnProperty.call(CHART_SOURCES, c.type),
          )
          .slice(0, MAX_CHARTS)
          .map((c: any): ChartSpec => {
            const source = pick(c.source, CHART_SOURCES[c.type as ChartType]);
            return {
              type: c.type,
              source,
              group: needsGroup(c.type, source)
                ? pick(c.group, CHART_GROUPS)
                : null,
              title: str(c.title, 100),
            };
          })
      : null,
  };
}

const NUM_RE = `'^-?[0-9]+(\\.[0-9]+)?$'`;
/**
 * Studio-д боломжтой графикийг шүүх: энэ тестийн сүүлийн 300 үр дүнд client-ийн хадгалдаг өгөгдөл байгаа эсэх
 * (client/src/lib/hire/mapping.ts-тэй ижил дүрэм: түвшин = тоо биш result, оноо = point, дэд хэмжүүр = нэр + тоон cause).
 */
export async function clientReportData(ds: DataSource, assessmentId: number) {
  const [row] = await ds.query(
    `SELECT count(*)::int AS results,
            coalesce(bool_or(nullif(trim(r.result), '') IS NOT NULL AND trim(r.result) !~ ${NUM_RE}), false) AS levels,
            coalesce(bool_or(r.point IS NOT NULL), false) AS score,
            coalesce(bool_or(EXISTS (SELECT 1 FROM "resultDetail" d WHERE d."resultId" = r.id
              AND nullif(trim(d.value), '') IS NOT NULL AND trim(d.cause) ~ ${NUM_RE})), false) AS subscales
       FROM (SELECT r.id, r.result, r.point FROM result r JOIN exam e ON e.code = r.code
              WHERE e."assessmentId" = $1 AND r."parentId" IS NULL ORDER BY r.id DESC LIMIT 300) r`,
    [assessmentId],
  );
  return row as {
    results: number;
    levels: boolean;
    score: boolean;
    subscales: boolean;
  };
}

export async function getClientReport(ds: DataSource, assessmentId: number) {
  const [row] = await ds.query(
    `SELECT config FROM assessment_client_report WHERE "assessmentId" = $1`,
    [assessmentId],
  );
  return {
    config: (row?.config as ClientReportConfig) ?? null,
    data: await clientReportData(ds, assessmentId),
  };
}

export async function saveClientReport(
  ds: DataSource,
  assessmentId: number,
  input: unknown,
) {
  const config = cleanClientReport(input);
  await ds.query(
    `INSERT INTO assessment_client_report ("assessmentId", config, "updatedAt") VALUES ($1, $2, now())
     ON CONFLICT ("assessmentId") DO UPDATE SET config = excluded.config, "updatedAt" = now()`,
    [assessmentId, config],
  );
  return { config };
}

export const listClientReports = (
  ds: DataSource,
): Promise<{ assessmentId: number; config: ClientReportConfig }[]> =>
  ds.query(
    `SELECT "assessmentId", config FROM assessment_client_report ORDER BY "assessmentId"`,
  );
