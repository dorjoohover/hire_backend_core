/**
 * Hire Client-ийн админы raw: нэг тестийн дууссан шалгалт бүрийн асуулт тус бүрийн хариулт.
 * Багана = асуулт; матриц ба олон сонголттой оноо (type 50/70) асуултын мөр бүр тусдаа багана.
 * Утга: оноотой хариулт → оноо (reverse/negative тооцсон), оноогүй → хариултын текст; олон сонголт "; "-ээр.
 */
const clean = (x: string) =>
  `trim(regexp_replace(replace(${x}, '&nbsp;', ' '), '<[^>]*>', '', 'g'))`;

/** $1 = шалгалтын id-ууд (байгууллагынх гэж шалгасан). Мөр = (шалгалт, асуулт, матрицын мөр). */
export const ANSWERS_SQL = `
WITH qs AS (SELECT DISTINCT "questionId" AS qid FROM "userAnswer" WHERE "examId" = ANY($1)),
sa AS (SELECT "questionId" AS qid, count(DISTINCT point) > 1 AS scored, count(*) AS n_opts
         FROM "questionAnswer" WHERE "questionId" IN (SELECT qid FROM qs) GROUP BY 1),
sm AS (SELECT "questionId" AS qid, count(DISTINCT point) > 1 AS scored
         FROM "questionAnswerMatrix" WHERE "questionId" IN (SELECT qid FROM qs) GROUP BY 1),
a AS (
  SELECT ua."examId" AS exam, ua.id AS ua_id, q.id AS q, qc."orderNumber" AS c_ord, q."orderNumber" AS q_ord,
         (qm.id IS NOT NULL OR (q.type IN (50, 70) AND qa.id IS NOT NULL AND sa.n_opts > 1)) AS split,
         qa.id AS qa_id, qa."orderNumber" AS qa_ord, ${clean('q.name')} AS q_name, ${clean('qa.value')} AS qa_value,
         CASE
           WHEN qm.id IS NOT NULL THEN CASE WHEN sm.scored THEN trim_scale(qm.point)::text ELSE ${clean('qm.value')} END
           WHEN q.type IN (50, 70, 80) THEN COALESCE(trim_scale(
                  CASE WHEN qa.reverse AND COALESCE(qc.is_calculated, true)
                       THEN COALESCE(q."maxValue", 0) + COALESCE(q."minValue", 0) - CASE WHEN qa.negative THEN -ua.point ELSE ua.point END
                       ELSE CASE WHEN qa.negative THEN -ua.point ELSE ua.point END END)::text, NULLIF(${clean('ua.value')}, ''))
           WHEN qa.id IS NOT NULL THEN CASE WHEN sa.scored THEN trim_scale(qa.point)::text ELSE ${clean('qa.value')} END
           ELSE COALESCE(NULLIF(${clean('ua.value')}, ''), trim_scale(ua.point)::text)
         END AS v
    FROM "userAnswer" ua
    JOIN question q ON q.id = ua."questionId"
    LEFT JOIN "questionCategory" qc ON qc.id = q."categoryId"
    LEFT JOIN "questionAnswer" qa ON qa.id = ua."answerId"
    LEFT JOIN "questionAnswerMatrix" qm ON qm.id = ua."matrixId"
    LEFT JOIN sa ON sa.qid = q.id
    LEFT JOIN sm ON sm.qid = q.id
   WHERE ua."examId" = ANY($1)
)
SELECT exam, q, CASE WHEN split THEN qa_id END AS r, min(c_ord) AS c_ord, min(q_ord) AS q_ord,
       min(CASE WHEN split THEN qa_ord END) AS r_ord, min(q_name) AS q_name, min(CASE WHEN split THEN qa_value END) AS r_name,
       string_agg(v, '; ' ORDER BY qa_ord NULLS FIRST, ua_id) AS v
  FROM a GROUP BY 1, 2, 3`;

export type AnswerCell = {
  exam: number;
  q: number;
  r: number | null;
  c_ord: number | null;
  q_ord: number | null;
  r_ord: number | null;
  q_name: string | null;
  r_name: string | null;
  v: string | null;
};

// null-ийг сүүлд (asc), эсвэл эхэнд (first)
const by = (a: number | null, b: number | null, nullsFirst = false) =>
  a == null || b == null
    ? a == null
      ? b == null
        ? 0
        : nullsFirst
          ? -1
          : 1
      : nullsFirst
        ? 1
        : -1
    : Number(a) - Number(b);

/** Мөрүүдийг хүснэгт болгоно: баганын нэр ("3. Асуулт", "4.2. Асуулт — мөр") ба шалгалт бүрийн хариултын массив. */
export function pivotAnswers(cells: AnswerCell[]) {
  const cols = new Map<string, AnswerCell>();
  const byExam = new Map<number, Map<string, string | null>>();
  for (const c of cells) {
    const key = `${c.q}:${c.r ?? ''}`;
    if (!cols.has(key)) cols.set(key, c);
    if (!byExam.has(Number(c.exam))) byExam.set(Number(c.exam), new Map());
    byExam.get(Number(c.exam))!.set(key, c.v);
  }
  const ordered = [...cols.entries()].sort(
    ([, a], [, b]) =>
      by(a.c_ord, b.c_ord) ||
      by(a.q_ord, b.q_ord) ||
      a.q - b.q ||
      by(a.r_ord, b.r_ord, true) ||
      by(a.r, b.r, true),
  );
  let qn = 0,
    sub = 0,
    prev: number | null = null;
  const columns = ordered.map(([, c]) => {
    if (c.q !== prev) {
      qn++;
      sub = 0;
      prev = c.q;
    }
    if (c.r == null) return `${qn}. ${c.q_name ?? ''}`.trim();
    sub++;
    return `${qn}.${sub}. ${[c.q_name, c.r_name].filter(Boolean).join(' — ')}`.trim();
  });
  const keys = ordered.map(([k]) => k);
  return {
    columns,
    answersOf: (exam: number) =>
      keys.map((k) => byExam.get(Number(exam))?.get(k) ?? null),
  };
}
