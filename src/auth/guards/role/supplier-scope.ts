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
  | 'rule:body'
  | 'formule:param:read' // :id = formule (assessment.formule)
  // Studio (зөвхөн нийлүүлэгчийн орчинд — src/base/supplier-env.ts)
  | 'shared' // бүх нийлүүлэгчийн нийтлэг сан (icon жагсаалт / upload, зураг upload) — тестээр шалгахгүй
  | 'assessment:aparam' // :assessmentId = assessment
  | 'assessment:aparam:read'
  | 'assessment:query:read' // ?assessmentId
  | 'assessment:body:read' // { assessment }
  | 'template:param' // :id = pdf_template
  | 'template:param:read'
  | 'template:body' // { assessmentId } (шинэ загвар / import)
  | 'preview:body:read' // { template.assessmentId, examCode? }
  | 'exam:param:read'; // :code = exam (studio preview)
export const SupplierScope = (kind: SupplierKind) =>
  SetMetadata(SUPPLIER_KEY, kind);

const Q_ASSESS = `SELECT qc."assessmentId" a FROM question q JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE q.id = ANY($1)`;
const SQL = {
  category: `SELECT "assessmentId" a FROM "questionCategory" WHERE id = ANY($1)`,
  question: Q_ASSESS,
  answer: `SELECT qc."assessmentId" a FROM "questionAnswer" x JOIN question q ON q.id = x."questionId" JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE x.id = ANY($1)`,
  matrix: `SELECT qc."assessmentId" a FROM "questionAnswerMatrix" x JOIN question q ON q.id = x."questionId" JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE x.id = ANY($1)`,
  answerCategory: `SELECT "assessmentId" a FROM "questionAnswerCategory" WHERE id = ANY($1)`,
  rule: `SELECT qc."assessmentId" a FROM "questionRule" r JOIN question q ON q.id = r."targetQuestionId" JOIN "questionCategory" qc ON qc.id = q."categoryId" WHERE r.id = ANY($1)`,
  template: `SELECT "assessmentId" a FROM pdf_template WHERE id = ANY($1)`,
  formule: `SELECT id a FROM assessment WHERE formule = ANY($1)`,
};
const EXAM_BY_CODE = `SELECT "assessmentId" a FROM exam WHERE code::text = ANY($1::text[])`;

const ints = (xs: unknown[]) => [
  ...new Set(xs.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
];

/** Хүсэлтийн хөндөх тестүүд. null = олж чадсангүй (→ татгалзана). Олдоогүй мөр нь бас татгалзуулна. */
export async function supplierAssessments(
  ds: DataSource,
  kind: SupplierKind,
  req: any,
): Promise<number[] | null> {
  const p = req.params ?? {};
  const b = req.body ?? {};
  const look = async (table: keyof typeof SQL, raw: unknown[]) => {
    const ids = ints(raw);
    if (!ids.length) return [];
    const rows: { a: number }[] = await ds.query(SQL[table], [ids]);
    // id бүр яг нэг мөр (дээш чиглэсэн inner join) — байхгүй id-г алгасахгүй, татгалзана.
    return rows.length === ids.length ? rows.map((r) => r.a) : null;
  };
  const exams = async (raw: unknown[]) => {
    const codes = [
      ...new Set(raw.filter((c) => c != null && `${c}` !== '').map(String)),
    ];
    if (!codes.length) return [];
    const rows: { a: number }[] = await ds.query(EXAM_BY_CODE, [codes]);
    return rows.length === codes.length ? rows.map((r) => r.a) : null;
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
      return all(
        look('category', [b.id]),
        Promise.resolve(ints([b.assessment])),
      );
    case 'question:param':
    case 'question:param:read':
      return look('question', [p.id]);
    case 'questionAll:body': {
      const answers = Array.isArray(b.answers) ? b.answers : [];
      return all(
        look('category', [b.category, b.question?.category]),
        look('question', [b.id]),
        look(
          'answer',
          answers.map((x: any) => x?.answer?.id),
        ),
        look(
          'matrix',
          answers.flatMap((x: any) =>
            Array.isArray(x?.matrix) ? x.matrix.map((m: any) => m?.id) : [],
          ),
        ),
      );
    }
    case 'answers:body':
      return look(
        String(p.matrix) === '0' ? 'matrix' : 'answer',
        Array.isArray(b.data) ? b.data : [],
      );
    case 'answerCategory:param':
      return look('answerCategory', [p.id]);
    case 'answerCategory:body':
      return all(
        look('answerCategory', [b.id]),
        Promise.resolve(ints([b.assessment])),
      );
    case 'rule:param':
      return look('rule', [p.id]);
    case 'formule:param:read':
      return look('formule', [p.id]);
    case 'rule:body':
      return all(
        look('rule', [b.id ?? p.id]),
        look('question', [b.targetQuestionId, b.dependsOnQuestionId]),
        look('answer', [b.dependsOnAnswerId, b.targetAnswerId]),
        look('matrix', [b.dependsOnMatrixId]),
      );
    case 'assessment:aparam':
    case 'assessment:aparam:read':
      return ints([p.assessmentId]);
    case 'assessment:query:read':
      return ints([req.query?.assessmentId]);
    case 'assessment:body:read':
      return ints([b.assessment]);
    case 'template:param:read':
      return look('template', [p.id]);
    case 'template:param': // PUT body-оор өөр тест рүү зөөхийг ч хаана
      return all(
        look('template', [p.id]),
        Promise.resolve(ints([b.assessmentId])),
      );
    case 'template:body':
      return ints([b.assessmentId]);
    case 'preview:body:read':
      // examCode өгвөл тэр шалгалт ч өөрийн тестийнх байх ёстой (бусдын бодит үр дүнгээр preview хийхгүй).
      return all(
        Promise.resolve(ints([b.template?.assessmentId])),
        exams([b.examCode]),
      );
    case 'exam:param:read':
      return exams([p.code]);
    default:
      return null;
  }
}

/** Бүх тест энэ нийлүүлэгчийнх; засах үед draft / rejected байх ёстой. */
export async function assertSupplierScope(
  ds: DataSource,
  kind: SupplierKind,
  req: any,
) {
  if (kind === 'create' || kind === 'shared') return;
  const ids = await supplierAssessments(ds, kind, req);
  if (!ids?.length)
    throw new ForbiddenException('Тест тодорхойгүй эсвэл танд хамааралгүй.');
  const rows: {
    id: number;
    createdUser: number;
    reviewStatus: string | null;
  }[] = await ds.query(
    `SELECT id, "createdUser", "reviewStatus" FROM assessment WHERE id = ANY($1)`,
    [ids],
  );
  const read = kind.endsWith(':read');
  const ok =
    rows.length === ids.length &&
    rows.every(
      (r) =>
        +r.createdUser === +req.user.id &&
        (read || ['draft', 'rejected'].includes(r.reviewStatus ?? '')),
    );
  if (!ok) {
    throw new ForbiddenException(
      'Зөвхөн өөрийн, хянуулахаар илгээгээгүй (ноорог / буцаагдсан) тестээ засна.',
    );
  }
}

/** Prod-д л засагддаг тестийн талбарууд — «Prod-д шинэчлэх» эдгээрийг (ба нэрийг) хөндөхгүй. */
export const PROD_OWNED = [
  'price',
  'status',
  'reviewStatus',
  'reviewNote',
  'supplierShare',
  'reportPrice',
  'reportFreeViews',
  'reportPdfPaid',
];

/**
 * Тестийн агуулгыг өөрчлөх route уу (унших, шинээр үүсгэх биш). PATCH assessment/:id — зөвхөн PROD_OWNED / нэр
 * өөрчилбөл агуулга биш; томьёо (`formule`), тайлан г.м. өөр талбар бол агуулга.
 */
export const isContentWrite = (kind: SupplierKind, req?: any) =>
  kind === 'assessment:param'
    ? req?.method === 'PATCH' &&
      Object.keys(req?.body ?? {}).some(
        (k) => !PROD_OWNED.includes(k) && k !== 'name',
      )
    : !kind.endsWith(':read') && !['create', 'shared'].includes(kind);

/**
 * Prod: нийлүүлэгчийн орчноос оруулсан (`sourceAssessmentId`-тай) тестийн агуулгыг энд засахгүй — эс бөгөөс
 * дараагийн «Prod-д шинэчлэх» дарж устгана. Олдохгүй id-г энд хаахгүй (үйлдэл өөрөө алдаа өгнө).
 */
export async function assertNotLinked(
  ds: DataSource,
  kind: SupplierKind,
  req: any,
) {
  const ids = (await supplierAssessments(ds, kind, req)) ?? [];
  if (!ids.length) return;
  const [hit] = await ds.query(
    `SELECT 1 FROM assessment WHERE id = ANY($1) AND "sourceAssessmentId" IS NOT NULL LIMIT 1`,
    [ids],
  );
  if (hit) {
    throw new ForbiddenException(
      'Нийлүүлэгчийн тест — агуулгыг нийлүүлэгчийн орчинд засаад «Prod-д шинэчлэх»-ээр оруулна.',
    );
  }
}
