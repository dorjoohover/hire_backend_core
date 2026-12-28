import { BUILTIN, Level, levelOf, SEMUT, SMOKING_QUESTIONS } from './statistics.levels';

/**
 * Нэг тестийн БҮХ оролцогчийн нэгтгэл: хэмжүүр бүрийн түвшинд хэдэн хүн орсон ба хүн бүрийн оноо / түвшин.
 * Дэд хэмжүүрийн түвшинг PDF зурах үед л боддог, DB-д хадгалдаггүй тул энд дахин бодно:
 *  - бэлэн тест: result / resultDetail (бүлэг тус бүрийн child result) + statistics.levels.ts-ийн босго;
 *  - Studio «📈 Статистик» tab (assessment_statistics): өөрийн томьёо / асуултын хариулт, түвшинтэй хэмжүүр.
 */
type Db = { query: (sql: string, params?: any[]) => Promise<any> };

export type StatScale = {
  group: string;
  name: string;
  kind: 'formula' | 'answer';
  /** formula: {{question[id].point}}, {{category[i].score}}, {{answerCategory[i].score}}, {{score.total}}, {{custom.x}} */
  expression: string;
  question: number | null;
  /** Оноо <= to бол label (өсөхөөр). to = null — түүнээс дээш бүгд. */
  levels: { to: number | null; label: string }[];
};
export type StatConfig = { auto: boolean; scales: StatScale[] };

const num = (v: unknown) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const round = (v: number) => Math.round(v * 100) / 100;

/** Studio-оос ирсэн тохиргоог хэлбэржүүлнэ. Бүтэн бус томьёог хадгална (бичиж байх үеийн автомат хадгалалт), тооцохгүй. */
export function cleanStatConfig(input: unknown): StatConfig {
  const o: any = input && typeof input === 'object' ? input : {};
  return {
    auto: o.auto !== false,
    scales: (Array.isArray(o.scales) ? o.scales : [])
      .filter((s: any) => s && typeof s === 'object')
      .slice(0, 50)
      .map((s: any): StatScale => ({
        group: str(s.group, 200),
        name: str(s.name, 200),
        kind: s.kind === 'answer' ? 'answer' : 'formula',
        expression: str(s.expression, 2000),
        question: Number.isInteger(num(s.question)) ? num(s.question) : null,
        levels: (Array.isArray(s.levels) ? s.levels : [])
          .map((l: any) => ({ to: num(l?.to), label: str(l?.label, 200) }))
          .filter((l: any) => l.label)
          .sort((a: any, b: any) => (a.to ?? Infinity) - (b.to ?? Infinity))
          .slice(0, 20),
      })),
  };
}

// ── Томьёо: hire_report evalNumberExpression-ийн дүрэмтэй ижил ({{…}}, тоо, + - * / ( ), 0-д хуваавал null).
const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const KEY =
  /^(?:score\.(?:total|max|percent)|question\[(\d+)\]\.point|(?:category|answerCategory)\[\d+\]\.(?:score|count|avg)|category\[\d+\]\.answerCategory\[\d+\]\.(?:score|count|avg))$/;

export const formulaKeys = (expr: string) => [...expr.matchAll(TOKEN)].map((m) => m[1]);

/** {{custom.x}} томьёо хувьсагчийг задлана. Алдаатай бол { error }. */
export function expandFormula(
  expr: string,
  formulas: Record<string, string>,
  stack: string[] = [],
): { expr: string } | { error: string } {
  let error = '';
  const out = expr.replace(TOKEN, (_m, key: string) => {
    const c = key.match(/^custom\.(\w+)$/);
    if (!c) {
      if (!KEY.test(key)) error ||= `«${key}» утгыг статистикт ашиглах боломжгүй`;
      return `{{${key}}}`;
    }
    if (stack.includes(c[1])) error ||= `«${c[1]}» томьёо өөрийгөө дуудсан байна`;
    else if (formulas[c[1]] === undefined) error ||= `«${c[1]}» томьёо хувьсагч алга`;
    else {
      const sub = expandFormula(formulas[c[1]], formulas, [...stack, c[1]]);
      if ('expr' in sub) return `(${sub.expr})`;
      error ||= sub.error;
    }
    return '0';
  });
  if (error) return { error };
  return evalFormula(out, () => 1, true) === undefined
    ? { error: 'Томьёо бүтэн биш эсвэл буруу бичигдсэн' }
    : { expr: out };
}

/** null = бодогдохгүй (утга дутуу, 0-д хуваасан); undefined = бичлэгийн алдаа. */
export function evalFormula(
  expr: string,
  value: (key: string) => number | null,
  syntaxOnly = false,
): number | null | undefined {
  const src = expr.replace(
    /(\{\{[^{}]*\}\})|([−–—])|(×)|÷/g,
    (_m, tok, minus, times) => tok ?? (minus ? '-' : times ? '*' : '/'),
  );
  const toks = src.match(/\{\{[^{}]+\}\}|\d+(?:[.,]\d+)?|\S/g) ?? [];
  let i = 0;
  let bad = false;
  let missing = false;
  const factor = (): number => {
    const t = toks[i++];
    if (t === '-') return -factor();
    if (t === '+') return factor();
    if (t === '(') {
      const v = sum();
      if (toks[i++] !== ')') bad = true;
      return v;
    }
    if (t && /^\d/.test(t)) return Number(t.replace(',', '.'));
    if (t?.startsWith('{{')) {
      const v = value(t.slice(2, -2).trim());
      if (v === null) missing = true;
      return v ?? 0;
    }
    bad = true;
    return 0;
  };
  const product = (): number => {
    let a = factor();
    while (toks[i] === '*' || toks[i] === '/') {
      if (toks[i++] === '*') a *= factor();
      else {
        const b = factor();
        if (b === 0) missing = true;
        else a /= b;
      }
    }
    return a;
  };
  const sum = (): number => {
    let a = product();
    while (toks[i] === '+' || toks[i] === '-') a = toks[i++] === '+' ? a + product() : a - product();
    return a;
  };
  const v = sum();
  if (bad || i !== toks.length) return undefined;
  if (syntaxOnly) return 0;
  return missing || !Number.isFinite(v) ? null : v;
}

// ── Өгөгдөл ─────────────────────────────────────────────────────────────────
type Person = {
  id: number;
  code: string;
  assessmentName: string;
  lastname: string | null;
  firstname: string | null;
  email: string | null;
  phone: string | null;
  completedAt: Date;
  rid: number | null;
  type: number | null;
  total: number | null;
  point: string | null;
  result: string | null;
  value: string | null;
};
type Cell = { score: number | null; level: string | null };
type Scale = { group: string; name: string; levels: string[] | null; cells: Map<number, Cell>; error?: string };

export type StatRow = {
  group: string;
  name: string;
  levels: { label: string; count: number }[];
  /** Оноо эсвэл түвшинтэй оролцогчийн тоо */
  n: number;
  avg: number | null;
  min: number | null;
  max: number | null;
  error?: string;
};

const clean = (x: string) => `trim(regexp_replace(replace(${x}, '&nbsp;', ' '), '<[^>]*>', '', 'g'))`;
const SKIPPED = 'Хариулаагүй';

export const getStatConfig = async (db: Db, assessmentId: number): Promise<StatConfig | null> =>
  (await db.query(`SELECT config FROM assessment_statistics WHERE "assessmentId" = $1`, [assessmentId]))[0]
    ?.config ?? null;

export async function saveStatConfig(db: Db, assessmentId: number, input: unknown) {
  const config = cleanStatConfig(input);
  await db.query(
    `INSERT INTO assessment_statistics ("assessmentId", config, "updatedAt") VALUES ($1, $2, now())
     ON CONFLICT ("assessmentId") DO UPDATE SET config = excluded.config, "updatedAt" = now()`,
    [assessmentId, config],
  );
  return { config };
}

/** owner: зөвхөн энэ хэрэглэгчийн (байгууллагын) худалдан авалтын шалгалтууд; limit: хамгийн сүүлийн N. */
export async function assessmentStatistics(
  db: Db,
  assessmentId: number,
  { owner, limit }: { owner?: number; limit?: number },
) {
  const people: Person[] = await db.query(
    `SELECT e.id, e.code, a.name AS "assessmentName", e."userEndDate" AS "completedAt",
            COALESCE(NULLIF(e.email, ''), u.email) AS email, COALESCE(NULLIF(e.lastname, ''), u.lastname) AS lastname,
            COALESCE(NULLIF(e.firstname, ''), u.firstname) AS firstname, COALESCE(NULLIF(e.phone, ''), u.phone) AS phone,
            r.id AS rid, r.type, r.total, r.point, r.result, r.value
       FROM exam e JOIN "userService" s ON s.id = e."serviceId" JOIN assessment a ON a.id = e."assessmentId"
       LEFT JOIN users u ON u.id = e."userId"
       LEFT JOIN LATERAL (SELECT * FROM result r WHERE r.code = e.code AND r."parentId" IS NULL ORDER BY r.id DESC LIMIT 1) r ON true
      WHERE e."assessmentId" = $1 AND ($2::int IS NULL OR s."userId" = $2) AND e."userEndDate" IS NOT NULL
        AND COALESCE(e."isPreview", false) = false AND e."deletedAt" IS NULL AND s."deletedAt" IS NULL
      ORDER BY e."userEndDate" DESC, e.id DESC LIMIT $3`,
    [assessmentId, owner ?? null, limit ?? null],
  );
  const ready = people.filter((p) => p.rid !== null);
  const config = await getStatConfig(db, assessmentId);
  const scales = [
    ...(config?.auto === false ? [] : await autoScales(db, assessmentId, ready)),
    ...(config?.scales.length ? await customScales(db, assessmentId, ready, config.scales) : []),
    // Дутуу хэмжүүр зөвхөн Studio-ийн preview-д (алдаатайгаа) харагдана
  ].filter((s) => !owner || !s.error);
  return {
    total: people.length,
    /** Дууссан ч үр дүн нь бодогдоогүй — нэгтгэлд ороогүй */
    notReady: people.length - ready.length,
    summary: scales.map(summarize),
    people: ready.map((p) => ({
      code: p.code,
      lastname: p.lastname,
      firstname: p.firstname,
      email: p.email,
      phone: p.phone,
      completedAt: p.completedAt,
      cells: scales.map((s) => s.cells.get(p.id) ?? { score: null, level: null }),
    })),
  };
}

function summarize(s: Scale): StatRow {
  const cells = [...s.cells.values()].filter((c) => c.score !== null || c.level !== null);
  const scores = cells.map((c) => c.score).filter((v): v is number => v !== null);
  const by = new Map<string, number[]>((s.levels ?? []).map((l) => [l, []]));
  const counts = new Map<string, number>((s.levels ?? []).map((l) => [l, 0]));
  for (const c of cells) {
    if (c.level === null) continue;
    counts.set(c.level, (counts.get(c.level) ?? 0) + 1);
    if (c.score !== null) by.set(c.level, [...(by.get(c.level) ?? []), c.score]);
  }
  const labels = [...counts.keys()];
  // Босго нь мэдэгдэхгүй (result-д бэлнээр хадгалагдсан) түвшин: дундаж оноогоор өсөхөөр, оноогүй бол олноор нь.
  if (!s.levels) {
    const mean = (l: string) => {
      const v = by.get(l);
      return v?.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    labels.sort((a, b) => {
      if (a === SKIPPED || b === SKIPPED) return a === SKIPPED ? 1 : -1;
      const [x, y] = [mean(a), mean(b)];
      return x !== null && y !== null ? x - y : counts.get(b)! - counts.get(a)!;
    });
  }
  return {
    group: s.group,
    name: s.name,
    levels: labels.map((label) => ({ label, count: counts.get(label)! })),
    n: cells.length,
    avg: scores.length ? round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    min: scores.length ? scores.reduce((a, b) => Math.min(a, b)) : null,
    max: scores.length ? scores.reduce((a, b) => Math.max(a, b)) : null,
    ...(s.error ? { error: s.error } : {}),
  };
}

const cell = (score: number | null, levels: Level[] | null): Cell => ({
  score,
  level: score === null || !levels ? null : levelOf(levels, score),
});

/** Асуултын хариултын текст: шалгалт → текст (олон сонголт "; "-ээр). */
async function answerTexts(db: Db, exams: number[], questions: number[]) {
  const rows = await db.query(
    `SELECT ua."examId" AS exam, ua."questionId" AS q, string_agg(DISTINCT COALESCE(NULLIF(${clean('qm.value')}, ''),
            NULLIF(${clean('qa.value')}, ''), NULLIF(${clean('ua.value')}, ''), trim_scale(ua.point::numeric)::text), '; ') AS v
       FROM "userAnswer" ua LEFT JOIN "questionAnswer" qa ON qa.id = ua."answerId"
       LEFT JOIN "questionAnswerMatrix" qm ON qm.id = ua."matrixId"
      WHERE ua."examId" = ANY($1) AND ua."questionId" = ANY($2) GROUP BY 1, 2`,
    [exams, questions],
  );
  return new Map<string, string>(rows.map((r) => [`${r.exam}:${r.q}`, r.v]));
}

const answerScale = (group: string, name: string, people: Person[], text: (id: number) => string | undefined): Scale => ({
  group,
  name,
  levels: null,
  cells: new Map(people.map((p) => [p.id, { score: null, level: text(p.id) || SKIPPED }])),
});

// ── Бэлэн тест ──────────────────────────────────────────────────────────────
async function autoScales(db: Db, assessmentId: number, people: Person[]): Promise<Scale[]> {
  if (!people.length) return [];
  const type = people[0].type!;
  const same = people.filter((p) => p.type === type || (p.type! <= 11 && type <= 11));
  const semut = type === SEMUT;
  // Эцэг result = нийт дүн, child result (зөвхөн багц сорилд) = бүлэг бүрийн дүн.
  const rows: { id: number; parent: number; name: string | null; point: string | null }[] = semut
    ? await db.query(
        `SELECT r.id, r."parentId" AS parent, c.name, r.point FROM result r
           JOIN "questionCategory" c ON c.id = r.question_category WHERE r."parentId" = ANY($1) ORDER BY r.id`,
        [same.map((p) => p.rid)],
      )
    : [];
  const details: { rid: number; name: string; cause: string }[] = await db.query(
    `SELECT "resultId" AS rid, ${type === 20 ? 'upper(category)' : 'value'} AS name, cause FROM "resultDetail"
      WHERE "resultId" = ANY($1) AND cause ~ '^-?[0-9]+([.][0-9]+)?$' ORDER BY id`,
    [semut ? rows.map((r) => r.id) : same.map((p) => p.rid)],
  );
  const subs = new Map<number, Map<string, number>>();
  for (const d of details) {
    if (!d.name) continue;
    if (!subs.has(d.rid)) subs.set(d.rid, new Map());
    const m = subs.get(d.rid)!;
    if (!m.has(d.name)) m.set(d.name, Number(d.cause));
  }

  if (semut) {
    const child = new Map(rows.map((r) => [`${r.parent}:${r.name?.trim().toLowerCase()}`, r]));
    const smoking = await answerTexts(db, same.map((p) => p.id), SMOKING_QUESTIONS);
    return BUILTIN[SEMUT].map((b) => {
      if (b.answer)
        return answerScale(b.group!, b.name, same, (id) =>
          SMOKING_QUESTIONS.map((q) => smoking.get(`${id}:${q}`)).find(Boolean),
        );
      const cells = new Map<number, Cell>();
      for (const p of same) {
        const r = child.get(`${p.rid}:${b.group!.toLowerCase()}`);
        const raw = r && (b.name ? (subs.get(r.id)?.get(b.name) ?? null) : num(r.point));
        if (raw === undefined || raw === null) continue;
        cells.set(p.id, cell(b.range ? Math.round(((raw - b.range[0]) / (b.range[1] - b.range[0])) * 100) : raw, b.levels));
      }
      return { group: b.group!, name: b.name, levels: b.levels!.map((l) => l[1]), cells };
    });
  }

  const group = people[0].assessmentName;
  const scales: Scale[] = [];
  // «БЭМ: 32, НХ: 33», 9.9, {…} мэт нь түвшин биш. Холланд (100): 3 үсгийн код биш, тэргүүлэх төрөл.
  const text = (v: string | null) => (v && v.trim() && !/^[-\d.{]|:\s*-?\d/.test(v.trim()) ? v.trim() : null);
  const outOf = Number(same[0].total) || 0;
  const overall: Scale = {
    group,
    name: type > 11 ? 'Нийт үр дүн' : outOf ? `Нийт оноо (дээд ${outOf})` : 'Нийт оноо',
    levels: null,
    cells: new Map(
      same.map((p) => [
        p.id,
        { score: num(p.point) ?? num(p.value), level: type <= 11 ? null : text(type === 100 ? p.value : p.result) },
      ]),
    ),
  };
  if ([...overall.cells.values()].some((c) => c.score !== null || c.level !== null)) scales.push(overall);

  const names = [...new Set(same.flatMap((p) => [...(subs.get(p.rid!)?.keys() ?? [])]))].sort((a, b) =>
    a.localeCompare(b, 'mn', { numeric: true }),
  );
  for (const name of names) {
    const levels = BUILTIN[type]?.find((b) => !b.name || b.name === name || (b.match && name.includes(b.match)))?.levels ?? null;
    scales.push({
      group,
      name,
      levels: levels?.map((l) => l[1]) ?? null,
      cells: new Map(
        same.flatMap((p) => {
          const v = subs.get(p.rid!)?.get(name);
          return v === undefined ? [] : [[p.id, cell(v, levels)] as [number, Cell]];
        }),
      ),
    });
  }
  // Дэд хэмжүүр хадгалагдаагүй тест (зөв хариулттай, Studio-д хийсэн): асуултын бүлэг тус бүрийн оноо.
  if (!names.length) {
    const src = await formulaSource(db, assessmentId, same, ['category[1].score']);
    if (src.categories.length > 1 || !scales.length)
      src.categories.forEach((c, i) => {
        if (c.calculated)
          scales.push({
            group,
            name: c.name,
            levels: null,
            cells: new Map(same.map((p) => [p.id, cell(src.value(p)(`category[${i + 1}].score`), null)])),
          });
      });
  }
  return scales;
}

// ── Studio-ийн хэмжүүр ──────────────────────────────────────────────────────
async function customScales(db: Db, assessmentId: number, people: Person[], list: StatScale[]): Promise<Scale[]> {
  const vars = await db.query(
    `SELECT key, rules->>'expression' AS expr FROM assessment_variable WHERE "assessmentId" = $1 AND kind = 'formula'`,
    [assessmentId],
  );
  const formulas = Object.fromEntries(vars.map((v) => [v.key, v.expr ?? '']));
  const ready = list.map((s) => ({
    s,
    f: s.kind === 'answer' ? (s.question ? { expr: '' } : { error: 'Асуулт сонгоогүй' }) : expandFormula(s.expression, formulas),
  }));
  const ids = people.map((p) => p.id);
  const questions = ready.filter((r) => r.s.kind === 'answer' && r.s.question).map((r) => r.s.question!);
  const texts = questions.length ? await answerTexts(db, ids, questions) : new Map<string, string>();
  const src = await formulaSource(
    db,
    assessmentId,
    people,
    ready.flatMap((r) => ('expr' in r.f ? formulaKeys(r.f.expr!) : [])),
  );
  return ready.map(({ s, f }) => {
    const base = { group: s.group, name: s.name };
    if ('error' in f) return { ...base, levels: null, cells: new Map(), error: f.error };
    if (s.kind === 'answer') return answerScale(s.group, s.name, people, (id) => texts.get(`${id}:${s.question}`));
    const levels = s.levels.length ? s.levels.map((l): Level => [l.to ?? Infinity, l.label]) : null;
    return {
      ...base,
      levels: levels?.map((l) => l[1]) ?? null,
      cells: new Map(
        people.map((p) => {
          const v = evalFormula(f.expr!, src.value(p)) ?? null;
          return [p.id, cell(v === null ? null : round(v), levels)];
        }),
      ),
    };
  });
}

/** Томьёонд хэрэгтэй онооны нийлбэрүүд (зөвхөн ашиглагдсан төрлийг нь DB-ээс нэг query-ээр). Дугаарлалт hire_report-той ижил. */
async function formulaSource(db: Db, assessmentId: number, people: Person[], keys: string[]) {
  const ids = people.map((p) => p.id);
  const qids = [...new Set(keys.map((k) => Number(k.match(KEY)?.[1])).filter(Boolean))];
  const byCat = keys.some((k) => k.startsWith('category['));
  const bySub = keys.some((k) => k.includes('answerCategory['));
  const agg = `COALESCE(SUM(point), 0)::float AS p, (COUNT(id) FILTER (WHERE correct))::int AS c, COUNT(DISTINCT "questionId")::int AS n`;
  const none = Promise.resolve([] as any[]);
  const [q, cat, sub, categories, subs] = await Promise.all([
    qids.length
      ? db.query(`SELECT "examId" AS exam, "questionId" AS k, ${agg} FROM "userAnswer" WHERE "examId" = ANY($1) AND "questionId" = ANY($2) GROUP BY 1, 2`, [ids, qids])
      : none,
    byCat ? db.query(`SELECT "examId" AS exam, "questionCategoryId" AS k, ${agg} FROM "userAnswer" WHERE "examId" = ANY($1) GROUP BY 1, 2`, [ids]) : none,
    bySub
      ? db.query(
          `SELECT "examId" AS exam, "answerCategoryId" AS k, "questionCategoryId" AS g, ${agg} FROM "userAnswer"
            WHERE "examId" = ANY($1) AND "answerCategoryId" IS NOT NULL GROUP BY 1, 2, 3`,
          [ids],
        )
      : none,
    byCat
      ? db.query(
          `SELECT c.id, c.name, COALESCE(c.is_calculated, true) AS calculated FROM "questionCategory" c
            WHERE c."assessmentId" = $1 AND EXISTS (SELECT 1 FROM question q WHERE q."categoryId" = c.id AND q.status = 10)
            ORDER BY c."orderNumber" ASC NULLS LAST, c.id ASC`,
          [assessmentId],
        )
      : none,
    bySub ? db.query(`SELECT id FROM "questionAnswerCategory" WHERE "assessmentId" = $1 ORDER BY id ASC`, [assessmentId]) : none,
  ]);
  type Sum = { p: number; c: number; n: number };
  const sums = new Map<string, Sum>();
  const add = (key: string, r: Sum) => {
    const s = sums.get(key) ?? { p: 0, c: 0, n: 0 };
    sums.set(key, { p: s.p + r.p, c: s.c + r.c, n: s.n + r.n });
  };
  for (const r of q) add(`${r.exam}:q${r.k}`, r);
  for (const r of cat) add(`${r.exam}:c${r.k}`, r);
  for (const r of sub) {
    add(`${r.exam}:s${r.k}`, r);
    add(`${r.exam}:c${r.g}:s${r.k}`, r);
  }
  const value = (p: Person) => (key: string): number | null => {
    if (key === 'score.total') return num(p.point);
    if (key === 'score.max') return num(p.total);
    if (key === 'score.percent') return Number(p.total) ? Math.round((Number(p.point) / Number(p.total)) * 100) : null;
    const sum = (k: string) => sums.get(`${p.id}:${k}`) ?? { p: 0, c: 0, n: 0 };
    const qm = key.match(/^question\[(\d+)\]/);
    if (qm) return sum(`q${qm[1]}`).p;
    const c = key.match(/^category\[(\d+)\]/);
    const s = key.match(/answerCategory\[(\d+)\]/);
    const [cid, sid] = [c && categories[+c[1] - 1]?.id, s && subs[+s[1] - 1]?.id];
    if ((c && !cid) || (s && !sid)) return null;
    const v = sum([c && `c${cid}`, s && `s${sid}`].filter(Boolean).join(':'));
    // CORRECTCOUNT (11): бүлгийн оноо = зөв хариултын тоо (hire_report categoryStats)
    const point = p.type === 11 && !s ? v.c : v.p;
    return key.endsWith('.count') ? v.n : key.endsWith('.avg') ? (v.n ? round(point / v.n) : null) : round(point);
  };
  return { categories: categories as { id: number; name: string; calculated: boolean }[], value };
}
