/**
 * Тестийн статистик (DB-гүй): томьёо, тохиргооны цэвэрлэгээ, түвшний хязгаар, SEMUT-ийн child result, owner шүүлт.
 *
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/statistics.spec-lite.ts
 */
import { assessmentStatistics, cleanStatConfig, evalFormula, expandFormula } from '../src/app/exam/statistics';
import { BUILTIN, levelOf, SEMUT } from '../src/app/exam/statistics.levels';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};
const one = (v: number | null) => () => v;

const person = (id: number, extra = {}) => ({
  id, code: `c${id}`, assessmentName: 'Тест', completedAt: new Date(0), rid: id * 10, type: 10, total: 10, point: String(id), result: null, value: null, ...extra,
});
const fakeDb = (people: any[], tables: Record<string, any[]>) => {
  const calls: any[][] = [];
  return {
    calls,
    query: async (sql: string, params: any[] = []) => {
      calls.push([sql, params]);
      if (sql.includes('FROM exam e JOIN')) return people;
      return Object.entries(tables).find(([k]) => sql.includes(k))?.[1] ?? [];
    },
  };
};

(async () => {
  check('F1 дараалал, хаалт, унар хасах', [evalFormula('2 + 3 * (4 - 1)', one(0)), evalFormula('-2 × 3 ÷ 4', one(0))], [11, -1.5]);
  check('F2 0-д хуваах / утга дутуу → null', [evalFormula('1 / 0', one(0)), evalFormula('{{score.total}} + 1', one(null))], [null, null]);
  check('F3 бичлэгийн алдаа → undefined', [evalFormula('1 +', one(0)) === undefined, evalFormula('', one(0)) === undefined, evalFormula('(1', one(0)) === undefined], [true, true, true]);
  check('F4 custom задлах', expandFormula('{{custom.a}} * 2', { a: '{{score.total}} + 1' }), { expr: '({{score.total}} + 1) * 2' });
  check('F5 өөрийгөө дуудсан', 'error' in expandFormula('{{custom.a}}', { a: '{{custom.b}}', b: '{{custom.a}}' }), true);
  check('F6 дэмжихгүй утга, хоосон', ['error' in expandFormula('{{user.email}}', {}), 'error' in expandFormula('', {})], [true, true]);

  check(
    'C1 тохиргоо: түвшин эрэмбэлэгдэнэ, хоосон to сүүлд, нэргүй хасагдана',
    cleanStatConfig({ scales: [{ name: ' A ', levels: [{ to: '', label: 'Их' }, { to: '5', label: 'Бага' }, { to: 9, label: '' }] }, null] }),
    { auto: true, scales: [{ group: '', name: 'A', kind: 'formula', expression: '', question: null, levels: [{ to: 5, label: 'Бага' }, { to: null, label: 'Их' }] }] },
  );
  check('C2 буруу оролт', cleanStatConfig('x'), { auto: true, scales: [] });

  const sul = BUILTIN[SEMUT].find((b) => b.group!.startsWith('Сульдал'))!.levels!;
  check('L1 хязгаар дээрх оноо доод түвшинд', [11, 12, 20, 26, 27].map((v) => levelOf(sul, v)), ['Хэвийн', 'Дунд хэлбэрийн сульдал', 'Дунд хэлбэрийн сульдал', 'Хүндэвтэр хэлбэрийн сульдал', 'Хүнд хэлбэрийн сульдал']);

  const scales = [
    { group: 'G', name: 'S', kind: 'formula', expression: '{{score.total}} * 10', question: null, levels: [{ to: 10, label: 'Бага' }, { to: null, label: 'Их' }] },
    { group: 'G', name: 'Эвдэрсэн', kind: 'formula', expression: '{{score.total}} *', question: null, levels: [] },
  ];
  const db = fakeDb([person(1), person(2), person(3, { rid: null })], { assessment_statistics: [{ config: { auto: false, scales } }] });
  const res = await assessmentStatistics(db, 7, { owner: 42 });
  check('S1 нэгтгэл', res.summary, [{ group: 'G', name: 'S', levels: [{ label: 'Бага', count: 1 }, { label: 'Их', count: 1 }], n: 2, avg: 15, min: 10, max: 20 }]);
  check('S2 үр дүнгүй хүн тусдаа', [res.total, res.notReady, res.people.length], [3, 1, 2]);
  check('S3 owner шүүлт query-д', [db.calls[0][0].includes('s."userId" = $2'), db.calls[0][1]], [true, [7, 42, null]]);
  const pre = await assessmentStatistics(db, 7, { limit: 300 });
  check('S4 эвдэрсэн томьёо зөвхөн preview-д', pre.summary.map((s) => !!s.error), [false, true]);

  const WHO = 'Амьдралын чанарыг үнэлэх асуумж (WHOQOL-BREF)';
  const semut = await assessmentStatistics(
    fakeDb([person(1, { type: SEMUT })], {
      '"questionCategory" c ON': [{ id: 5, parent: 10, name: WHO, point: null }, { id: 6, parent: 10, name: 'НОЙРГҮЙДЛИЙН зэргийг үнэлэх асуумж', point: '8' }],
      '"resultDetail"': [{ rid: 5, name: 'Биеийн эрүүл мэнд', cause: '21' }],
    }),
    112,
    { owner: 1 },
  );
  const cell = (i: number) => semut.people[0].cells[i];
  const at = (name: string) => semut.summary.findIndex((s) => s.name === name || s.group.startsWith(name));
  check('B1 SEMUT: 0–100 шкал', cell(at('Биеийн эрүүл мэнд')), { score: 50, level: 'Дунд түвшин' });
  check('B2 SEMUT: бүлгийн нэр том/жижиг үсгээс үл хамаарна', cell(at('Нойргүйдлийн')), { score: 8, level: 'Клиник шинж тэмдэг бүхий нойргүйдэл бага зэрэг' });
  check('B3 SEMUT: хариулаагүй бүлэг тоологдохгүй', semut.summary[0].n, 0);
  process.exit(failed ? 1 : 0);
})();
