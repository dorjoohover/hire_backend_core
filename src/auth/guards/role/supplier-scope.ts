import { ForbiddenException, SetMetadata } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * v1.5.0 №7: тест нийлүүлэгч (role 60) зөвхөн `@SupplierScope(kind)` тэмдэгтэй route-д, зөвхөн ӨӨРИЙН
 * тест дээр (засахдаа draft / rejected төлөвтэй) ажиллана. Бусад бүх route RolesGuard-ийн @Roles шалгалтаар
 * хаагдана (deny by default). `kind` = хүсэлтээс ямар тестүүдийг хөндөж буйг олох арга.
 */
export const SUPPLIER_KEY = 'supplierScope';
export type SupplierKind =
  | 'create' // шинэ тест — эзэмшигчийг service өөрөө тавина
  | 'assessment:param' // :id = assessment
  | 'assessment:param:read'
  | 'category:param'
  | 'category:body' // { id? → questionCategory, assessment? }
  | 'question:param'
  | 'question:param:read'
  | 'questionAll:body' // { category, id?, question.category, answers[].answer.id, answers[].matrix[].id }
  | 'answers:body' // { data: ids }, :matrix 0 → matrix мөр, бусад → answer
  | 'answerCategory:param'
  | 'answerCategory:body'
  | 'rule:param'
  | 'rule:body';
export const SupplierScope = (kind: SupplierKind) => SetMetadata(SUPPLIER_KEY, kind);

const Q_ASSESS = `SELECT qc."assessmentId" a FROM question q JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE q.id = ANY($1)`;
const SQL = {
  category: `SELECT "assessmentId" a FROM "questionCategory" WHERE id = ANY($1)`,
  question: Q_ASSESS,
  answer: `SELECT qc."assessmentId" a FROM "questionAnswer" x JOIN question q ON q.id = x."questionId" JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE x.id = ANY($1)`,
  matrix: `SELECT qc."assessmentId" a FROM "questionAnswerMatrix" x JOIN question q ON q.id = x."questionId" JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE x.id = ANY($1)`,
  answerCategory: `SELECT "assessmentId" a FROM "questionAnswerCategory" WHERE id = ANY($1)`,
  rule: `SELECT qc."assessmentId" a FROM "questionRule" r JOIN question q ON q.id = r."targetQuestionId" JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE r.id = ANY($1)`,
};

const ints = (xs: unknown[]) => [...new Set(xs.map(Number).filter((n) => Number.isInteger(n) && n > 0))];

/** Хүсэлтийн хөндөх тестүүд. null = олж чадсангүй (→ татгалзана). Олдоогүй мөр нь бас татгалзуулна. */
export async function supplierAssessments(ds: DataSource, kind: SupplierKind, req: any): Promise<number[] | null> {
  const p = req.params ?? {};
  const b = req.body ?? {};
  const look = async (table: keyof typeof SQL, raw: unknown[]) => {
    const ids = ints(raw);
    if (!ids.length) return [];
    const rows: { a: number }[] = await ds.query(SQL[table], [ids]);
    // id бүр яг нэг мөр (дээш чиглэсэн inner join) — байхгүй id-г алгасахгүй, татгалзана.
    return rows.length === ids.length ? rows.map((r) => r.a) : null;
  };
  const all = async (...parts: Promise<number[] | null>[]) => {
    const got = await Promise.all(parts);
    return got.some((g) => g === null) ? null : ints(got.flat() as number[]);
  };
  switch (kind) {
    case 'assessment:param':
    case 'assessment:param:read':
      return ints([p.id]);
    case 'category:param':
      return look('category', [p.id]);
    case 'category:body':
      return all(look('category', [b.id]), Promise.resolve(ints([b.assessment])));
    case 'question:param':
    case 'question:param:read':
      return look('question', [p.id]);
    case 'questionAll:body': {
      const answers = Array.isArray(b.answers) ? b.answers : [];
      return all(
        look('category', [b.category, b.question?.category]),
        look('question', [b.id]),
        look('answer', answers.map((x: any) => x?.answer?.id)),
        look('matrix', answers.flatMap((x: any) => (Array.isArray(x?.matrix) ? x.matrix.map((m: any) => m?.id) : []))),
      );
    }
    case 'answers:body':
      return look(String(p.matrix) === '0' ? 'matrix' : 'answer', Array.isArray(b.data) ? b.data : []);
    case 'answerCategory:param':
      return look('answerCategory', [p.id]);
    case 'answerCategory:body':
      return all(look('answerCategory', [b.id]), Promise.resolve(ints([b.assessment])));
    case 'rule:param':
      return look('rule', [p.id]);
    case 'rule:body':
      return all(
        look('rule', [b.id ?? p.id]),
        look('question', [b.targetQuestionId, b.dependsOnQuestionId]),
        look('answer', [b.dependsOnAnswerId, b.targetAnswerId]),
        look('matrix', [b.dependsOnMatrixId]),
      );
    default:
      return null;
  }
}

/** Бүх тест энэ нийлүүлэгчийнх; засах үед draft / rejected байх ёстой. */
export async function assertSupplierScope(ds: DataSource, kind: SupplierKind, req: any) {
  if (kind === 'create') return;
  const ids = await supplierAssessments(ds, kind, req);
  if (!ids?.length) throw new ForbiddenException('Тест тодорхойгүй эсвэл танд хамааралгүй.');
  const rows: { id: number; createdUser: number; reviewStatus: string | null }[] = await ds.query(
    `SELECT id, "createdUser", "reviewStatus" FROM assessment WHERE id = ANY($1)`,
    [ids],
  );
  const read = kind.endsWith(':read');
  const ok =
    rows.length === ids.length &&
    rows.every((r) => +r.createdUser === +req.user.id && (read || ['draft', 'rejected'].includes(r.reviewStatus ?? '')));
  if (!ok) {
    throw new ForbiddenException('Зөвхөн өөрийн, хянуулахаар илгээгээгүй (ноорог / буцаагдсан) тестээ засна.');
  }
}
