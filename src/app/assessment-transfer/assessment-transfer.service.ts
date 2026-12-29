import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, EntityTarget, In } from 'typeorm';
import * as mime from 'mime-types';
import { AssessmentEntity } from '../assessment/entities/assessment.entity';
import { Role } from 'src/auth/guards/role/role.enum';
import { PROD_OWNED } from 'src/auth/guards/role/supplier-scope';
import { LevelEntity } from '../assessment/entities/assessment.level.entity';
import { AssessmentFormulaEntity } from '../assessment/entities/assessment.formule.entity';
import { AssessmentCategoryEntity } from '../assessment.category/entities/assessment.category.entity';
import { FormulaEntity } from '../formule/formule.entity';
import { QuestionCategoryEntity } from '../question/entities/question.category.entity';
import { QuestionEntity } from '../question/entities/question.entity';
import { QuestionAnswerEntity } from '../question/entities/question.answer.entity';
import { QuestionAnswerMatrixEntity } from '../question/entities/question.answer.matrix.entity';
import { QuestionAnswerCategoryEntity } from '../question/entities/question.answer.category.entity';
import { QuestionRuleEntity } from '../question/entities/question.rule.entity';
import { PdfTemplateEntity } from '../pdf-template/entities/pdf-template.entity';
import { AssessmentVariableEntity } from '../pdf-template/entities/assessment-variable.entity';
import { AssessmentAiDataEntity } from '../pdf-template/entities/assessment-ai-data.entity';
import { QuestionAnswerViewService } from '../question/question-answer-view.service';
import { FileService } from 'src/file.service';
import { AssessmentStatus } from 'src/base/constants';
import { isSupplierEnv } from 'src/base/supplier-env';
import {
  AssessmentBundle,
  BLOCKED_FILE_EXT,
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  Fields,
  assertBundle,
  bundleStats,
  fileKeyFromField,
  fileKeysInText,
  nameCandidates,
  orderByParent,
  remapQuestionTokens,
  remapWheelAxisIds,
} from './assessment-bundle';

export interface ImportResult {
  id: number;
  name: string;
  status: number;
  stats: ReturnType<typeof bundleStats>;
  files: { written: number; existing: number; skipped: string[] };
  warnings: string[];
}

// Эх орчны хэрэглэгч / огноо — шинэ орчинд утгагүй тул bundle-д оруулахгүй.
const SKIP_FIELDS = new Set([
  'createdUser',
  'updatedUser',
  'createdAt',
  'updatedAt',
  'sourceAssessmentId',
]);
const INSERT_CHUNK = 200;

/** bundle ref → энэ орчны id (assessment_transfer_map.kind). */
type TransferMaps = Record<
  'ac' | 'qc' | 'q' | 'a' | 'm' | 'af',
  Map<number, number>
>;
const emptyMaps = (): TransferMaps => ({
  ac: new Map(),
  qc: new Map(),
  q: new Map(),
  a: new Map(),
  m: new Map(),
  af: new Map(),
});

/**
 * «Prod-д шинэчлэх»: тест өгсөн хүнтэй үед зөвхөн эдгээр (харагдах текст / зураг, тестийн хүргэлтийн тохиргоо —
 * хугацаа, холих, хуудаслалт; өмнөх үр дүнд нөлөөлөхгүй) өөрчлөгдөж болно.
 */
const TEXT_FIELDS: Record<string, string[]> = {
  assessment: [
    'name',
    'description',
    'usage',
    'measure',
    'advice',
    'icons',
    'exampleReport',
    'author',
    'timeout',
    'duration',
    'questionShuffle',
    'categoryShuffle',
    'answerShuffle',
    'page',
    'showResultOnComplete',
    'showFeedback',
    'blockNavigation',
  ],
  questionAnswerCategory: ['name', 'description'],
  questionCategory: ['name', 'value', 'url'],
  question: ['name', 'file', 'slider'],
  questionAnswer: ['value', 'file'],
  questionAnswerMatrix: ['value'],
};
/** Prod-д admin тохируулдаг талбар — шинэчлэхэд хөндөхгүй. */

function assertApproved(b: AssessmentBundle) {
  if (b.assessment.fields?.reviewStatus !== 'approved') {
    throw new BadRequestException(
      'Нийлүүлэгчийн орчинд батлагдаагүй тест — эхлээд хянаж батална уу.',
    );
  }
}

const sortKeys = (v: any): any =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys(v[k])]),
        )
      : v;
const norm = (v: any): any => {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(sortKeys(v));
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()))
    return Number(v);
  return v;
};
/** DB-ийн утга (numeric → string, jsonb түлхүүрийн дараалал) ба bundle-ийн утгыг агуулгаар нь харьцуулна. */
export const sameValue = (a: any, b: any) => norm(a) === norm(b);

/**
 * Assessment-ийг bundle (JSON) болгох / bundle-ээс шинэ assessment үүсгэх.
 * Оруулалт нь НЭГ transaction — алдаа гарвал хагас дутуу тест үлдэхгүй.
 * Шинэ тест үргэлж "Архив" (идэвхгүй) төлөвтэй үүснэ — admin шалгаад өөрөө нээнэ.
 */
@Injectable()
export class AssessmentTransferService {
  private readonly logger = new Logger(AssessmentTransferService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly files: FileService,
    private readonly view: QuestionAnswerViewService,
  ) {}

  // =========================================================================
  // EXPORT
  // =========================================================================
  async exportBundle(
    assessmentId: number,
    opts: { includeFiles?: boolean } = {},
  ): Promise<AssessmentBundle> {
    const includeFiles = opts.includeFiles !== false;
    const ids = (rel: string[]) => ({ relations: rel, disableMixedMap: false });

    const src: any = await this.ds.getRepository(AssessmentEntity).findOne({
      where: { id: assessmentId },
      loadRelationIds: ids(['category', 'level']),
    });
    if (!src)
      throw new NotFoundException(`Тест (id=${assessmentId}) олдсонгүй.`);
    // select: false баганууд (нээлттэй API-аас нуусан) — орчин хооронд хамт зөөгдөнө.
    Object.assign(
      src,
      (
        await this.ds.query(
          `SELECT "reviewNote", "supplierShare" FROM assessment WHERE id = $1`,
          [assessmentId],
        )
      )[0],
    );

    const [category, level] = await Promise.all([
      src.category
        ? this.ds
            .getRepository(AssessmentCategoryEntity)
            .findOne({ where: { id: src.category } })
        : null,
      src.level
        ? this.ds
            .getRepository(LevelEntity)
            .findOne({ where: { id: src.level } })
        : null,
    ]);
    const formule = src.formule
      ? await this.ds
          .getRepository(FormulaEntity)
          .findOne({ where: { id: src.formule } })
      : null;

    // --- асуултын бүлэг → асуулт → хариулт → матриц
    const qcs = await this.ds.getRepository(QuestionCategoryEntity).find({
      where: { assessment: { id: assessmentId } },
      order: { orderNumber: 'ASC', id: 'ASC' },
    });
    const qcIds = qcs.map((x) => x.id);
    const questions: any[] = qcIds.length
      ? await this.ds.getRepository(QuestionEntity).find({
          where: { category: { id: In(qcIds) } },
          loadRelationIds: ids(['category']),
          order: { id: 'ASC' },
        })
      : [];
    const qIds = questions.map((x) => x.id);
    const answers: any[] = qIds.length
      ? await this.ds.getRepository(QuestionAnswerEntity).find({
          where: { question: { id: In(qIds) } },
          loadRelationIds: ids(['question', 'category']),
          order: { id: 'ASC' },
        })
      : [];
    const aIds = answers.map((x) => x.id);
    const matrixWhere: any[] = [];
    if (qIds.length) matrixWhere.push({ question: { id: In(qIds) } });
    if (aIds.length) matrixWhere.push({ answer: { id: In(aIds) } });
    const matrixRows: any[] = matrixWhere.length
      ? await this.ds.getRepository(QuestionAnswerMatrixEntity).find({
          where: matrixWhere,
          loadRelationIds: ids(['question', 'answer', 'category']),
          order: { id: 'ASC' },
        })
      : [];
    const qIdSet = new Set(qIds);
    const aIdSet = new Set(aIds);

    // --- хариултын ангилал: энэ тестийнх + хариулт/матрицын заасан + тэдгээрийн parent
    const acRepo = this.ds.getRepository(QuestionAnswerCategoryEntity);
    const acRows = new Map<number, any>();
    for (const r of await acRepo.find({
      where: { assessment: { id: assessmentId } },
      loadRelationIds: ids(['parent']),
      order: { id: 'ASC' },
    })) {
      acRows.set(r.id, r);
    }
    let pending = new Set<number>();
    for (const r of acRows.values()) if (r.parent) pending.add(r.parent);
    for (const r of [...answers, ...matrixRows])
      if (r.category) pending.add(r.category);
    for (let depth = 0; depth < 20; depth++) {
      const missing = [...pending].filter((id) => !acRows.has(id));
      if (!missing.length) break;
      const rows: any[] = await acRepo.find({
        where: { id: In(missing) },
        loadRelationIds: ids(['parent']),
      });
      pending = new Set();
      for (const r of rows) acRows.set(r.id, r);
      // олдоогүй (устсан) ангиллыг дахин хайхгүй
      for (const id of missing) if (!acRows.has(id)) acRows.set(id, null);
      for (const r of rows) if (r.parent) pending.add(r.parent);
    }
    // id дарааллаар — {{answerCategory[i]}} / {{i-р дэд бүлгийн …}} дугаар нь хариултын ангиллын
    // id дараалал тул шинэ тестэд ч ижил дараалал (1 = Гүйцэтгэл, 2 = Ач холбогдол) хадгалагдана.
    const acList = [...acRows.values()]
      .filter(Boolean)
      .sort((a, b) => Number(a.id) - Number(b.id));
    const acIdSet = new Set(acList.map((r) => r.id));
    const acRef = (id: any) => (id != null && acIdSet.has(id) ? id : null);

    // --- тайлангийн олон-дэд-оноотой томьёо (assessment_formulas)
    const afRows: any[] = await this.ds
      .getRepository(AssessmentFormulaEntity)
      .find({
        where: { assessment: { id: assessmentId } },
        loadRelationIds: ids(['parent', 'question_category', 'formule']),
        order: { id: 'ASC' },
      });
    const fIds = [...new Set(afRows.map((r) => r.formule).filter(Boolean))];
    const formulaById = new Map<number, FormulaEntity>(
      (fIds.length
        ? await this.ds
            .getRepository(FormulaEntity)
            .find({ where: { id: In(fIds) } })
        : []
      ).map((f) => [f.id, f]),
    );
    const afIdSet = new Set(afRows.map((r) => r.id));
    const qcIdSet = new Set(qcIds);

    // --- skip-дүрэм, Studio, хувьсагч, AI
    const rules = qIds.length
      ? await this.ds.getRepository(QuestionRuleEntity).find({
          where: { targetQuestionId: In(qIds) },
          order: { id: 'ASC' },
        })
      : [];
    const templates = await this.ds
      .getRepository(PdfTemplateEntity)
      .find({ where: { assessmentId }, order: { id: 'ASC' } });
    const variables = await this.ds
      .getRepository(AssessmentVariableEntity)
      .find({ where: { assessmentId }, order: { id: 'ASC' } });
    const aiData = await this.ds
      .getRepository(AssessmentAiDataEntity)
      .findOne({ where: { assessmentId } });

    const omit = (entity: EntityTarget<any>, row: any, extra: string[] = []) =>
      this.scalarFields(entity, row, new Set(extra));

    const bundle: AssessmentBundle = {
      format: BUNDLE_FORMAT,
      version: BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      source: {
        assessmentId,
        name: src.name,
        ...(isSupplierEnv() ? { env: 'supplier' as const } : {}),
      },
      assessment: {
        fields: omit(AssessmentEntity, src),
        category: category ? { id: category.id, name: category.name } : null,
        level: level ? { id: level.id, name: level.name } : null,
        formule: formule ? omit(FormulaEntity, formule) : null,
        supplierEmail:
          (
            await this.ds.query(
              `SELECT email FROM users WHERE id = $1 AND role = $2`,
              [src.createdUser, Role.supplier],
            )
          )[0]?.email ?? null,
      },
      answerCategories: acList.map((r) => ({
        ref: r.id,
        parentRef: acRef(r.parent),
        fields: omit(QuestionAnswerCategoryEntity, r),
      })),
      questionCategories: qcs.map((r) => ({
        ref: r.id,
        fields: omit(QuestionCategoryEntity, r),
      })),
      questions: questions.map((r) => ({
        ref: r.id,
        categoryRef: r.category,
        fields: omit(QuestionEntity, r),
      })),
      answers: answers.map((r) => ({
        ref: r.id,
        questionRef: r.question,
        categoryRef: acRef(r.category),
        fields: omit(QuestionAnswerEntity, r),
      })),
      matrix: matrixRows.map((r) => ({
        ref: r.id,
        questionRef:
          r.question != null && qIdSet.has(r.question) ? r.question : null,
        answerRef: r.answer != null && aIdSet.has(r.answer) ? r.answer : null,
        categoryRef: acRef(r.category),
        fields: omit(QuestionAnswerMatrixEntity, r),
      })),
      assessmentFormulas: afRows.map((r) => ({
        ref: r.id,
        parentRef: r.parent != null && afIdSet.has(r.parent) ? r.parent : null,
        questionCategoryRef:
          r.question_category != null && qcIdSet.has(r.question_category)
            ? r.question_category
            : null,
        formule: formulaById.has(r.formule)
          ? omit(FormulaEntity, formulaById.get(r.formule))
          : null,
        fields: omit(AssessmentFormulaEntity, r),
      })),
      rules: rules.map((r) => ({
        targetQuestionRef: r.targetQuestionId,
        dependsOnQuestionRef: r.dependsOnQuestionId,
        dependsOnAnswerRef: r.dependsOnAnswerId ?? null,
        dependsOnMatrixRef: r.dependsOnMatrixId ?? null,
        targetAnswerRef: r.targetAnswerId ?? null,
        fields: omit(QuestionRuleEntity, r, [
          'targetQuestionId',
          'dependsOnQuestionId',
          'dependsOnAnswerId',
          'dependsOnMatrixId',
          'targetAnswerId',
        ]),
      })),
      pdfTemplates: templates.map((t) => ({
        fields: omit(PdfTemplateEntity, t, ['assessmentId']),
      })),
      variables: variables.map((v) => ({
        fields: omit(AssessmentVariableEntity, v, ['assessmentId']),
      })),
      aiData: aiData
        ? { fields: omit(AssessmentAiDataEntity, aiData, ['assessmentId']) }
        : null,
      files: [],
      missingFiles: [],
    };

    if (includeFiles) {
      const keys = this.collectFileKeys(bundle);
      for (const key of [...keys].sort()) {
        const buf = await this.files.readBytes(key);
        if (!buf) {
          bundle.missingFiles.push(key);
          continue;
        }
        bundle.files.push({
          key,
          contentType: (mime.lookup(key) ||
            'application/octet-stream') as string,
          base64: buf.toString('base64'),
        });
      }
    }
    return bundle;
  }

  /** Bundle-ийн текст, файл заадаг талбаруудаас бүх файлын түлхүүрийг цуглуулна. */
  collectFileKeys(b: AssessmentBundle): Set<string> {
    const out = new Set<string>();
    const a = b.assessment.fields;
    fileKeyFromField(a.icons, out);
    fileKeyFromField(a.exampleReport, out);
    for (const k of ['description', 'usage', 'measure', 'advice'])
      fileKeysInText(a[k], out);
    for (const r of b.questionCategories) {
      fileKeyFromField(r.fields.url, out);
      fileKeysInText(r.fields.name, out);
      fileKeysInText(r.fields.value, out);
    }
    for (const r of b.questions) {
      fileKeyFromField(r.fields.file, out);
      fileKeysInText(r.fields.name, out);
      fileKeysInText(JSON.stringify(r.fields.settings ?? null), out);
    }
    for (const r of b.answers) {
      fileKeyFromField(r.fields.file, out);
      fileKeysInText(r.fields.value, out);
    }
    for (const r of b.matrix) fileKeysInText(r.fields.value, out);
    for (const r of [
      ...b.pdfTemplates,
      ...b.variables,
      ...(b.aiData ? [b.aiData] : []),
    ]) {
      fileKeysInText(JSON.stringify(r.fields), out);
    }
    return out;
  }

  // =========================================================================
  // IMPORT
  // =========================================================================
  async importBundle(
    input: unknown,
    userId: number,
    opts: { mode?: 'import' | 'copy'; skipFiles?: boolean } = {},
  ): Promise<ImportResult> {
    try {
      assertBundle(input);
    } catch (e: any) {
      throw new BadRequestException(e?.message ?? 'Bundle буруу байна.');
    }
    const b = input as AssessmentBundle;
    const mode = opts.mode ?? 'import';
    const warnings: string[] = [];
    // Нийлүүлэгчийн орчноос: зөвхөн батлагдсан тест, prod-д холбоостой (sourceAssessmentId + мөрийн id-ийн map).
    const fromSupplier = mode === 'import' && b.source?.env === 'supplier';
    if (fromSupplier) assertApproved(b);
    // №7: test → prod — нийлүүлэгчийн тестийг prod дээрх ижил и-мэйлтэй нийлүүлэгчид оноож, самбарт нь харагдуулна.
    let owner = userId;
    if (mode === 'import' && b.assessment.supplierEmail) {
      const [s] = await this.ds.query(
        `SELECT id FROM users WHERE lower(email) = lower($1) AND role = $2`,
        [b.assessment.supplierEmail, Role.supplier],
      );
      if (s) owner = +s.id;
      else
        warnings.push(
          `Нийлүүлэгч ${b.assessment.supplierEmail} энэ орчинд бүртгэлгүй — тест таны нэр дээр үүслээ.`,
        );
    }
    const dropped = new Set<string>();

    // 1) Файлууд — transaction-аас ӨМНӨ (ижил түлхүүрээр; байгаа бол алгасна).
    //    DB алдаа гарвал хэрэглэгдээгүй файл үлдэх нь хор хөнөөлгүй.
    const fileRes = opts.skipFiles
      ? { written: 0, existing: 0, skipped: [] as string[] }
      : await this.writeFiles(b, warnings);

    // 2) DB — нэг transaction (алдаа гарвал бүгд буцна)
    const created = await this.runTx(async (m) => {
      const { insertOne, pick, newFormula } = this.ops(m, userId, dropped);

      // --- нэр (UNIQUE)
      const name = await this.freeName(m, b.assessment.fields.name, mode);

      // --- ангилал / түвшин: ID + нэр таарвал, эсвэл нэрээр; олдохгүй бол хоосон
      const categoryId = await this.matchLookup(
        m,
        AssessmentCategoryEntity,
        b.assessment.category,
      );
      if (b.assessment.category && !categoryId) {
        warnings.push(
          `Тестийн ангилал "${b.assessment.category.name}" энэ орчинд алга — ангилалгүй үүслээ, тохиргооноос сонгоно уу.`,
        );
      }
      const levelId = await this.matchLookup(
        m,
        LevelEntity,
        b.assessment.level,
      );
      if (b.assessment.level && !levelId) {
        warnings.push(
          `Түвшин "${b.assessment.level.name}" энэ орчинд алга — түвшингүй үүслээ.`,
        );
      }

      const assessmentFormuleId = await newFormula(b.assessment.formule);
      const assessmentId = await insertOne(AssessmentEntity, {
        ...pick(AssessmentEntity, b.assessment.fields, 'assessment'),
        name,
        status: AssessmentStatus.ARCHIVE,
        formule: assessmentFormuleId,
        createdUser: owner,
        updatedUser: null,
        category: categoryId ? { id: categoryId } : null,
        level: levelId ? { id: levelId } : null,
        sourceAssessmentId: fromSupplier ? +b.source.assessmentId : null,
      });
      const maps = await this.insertTree(
        m,
        b,
        assessmentId,
        userId,
        dropped,
        warnings,
      );
      if (fromSupplier) await this.saveMap(m, assessmentId, maps);
      return { id: assessmentId, name };
    });

    if (dropped.size) {
      warnings.push(
        `Энэ серверт байхгүй ${dropped.size} талбарыг алгаслаа (хувилбар зөрүү): ${[...dropped].slice(0, 15).join(', ')}`,
      );
    }
    // Admin / web хариултыг mv_question_answer_full-аас уншдаг. Хуулбар руу шилжмэгц
    // хариулт харагдахын тулд хариу буцаахаас ӨМНӨ харагдацыг шинэчилнэ (өмнө нь
    // debounce-тэй fire-and-forget байсан тул admin шинэ тест рүү шууд ороход хариултгүй
    // харагддаг байсан).
    await this.refreshAnswerView(warnings);
    this.logger.log(
      `assessment ${mode}: "${b.source?.name}" (src id=${b.source?.assessmentId}) → id=${created.id} "${created.name}" by user ${userId}`,
    );
    return {
      id: created.id,
      name: created.name,
      status: AssessmentStatus.ARCHIVE,
      stats: bundleStats(b),
      files: fileRes,
      warnings,
    };
  }

  /** Нэг орчин дотор хувилах — шинэ assessment-ийн ID-г буцаана (хуучин question/copy/:id-тэй нийцтэй). */
  async copy(assessmentId: number, userId: number): Promise<number> {
    const bundle = await this.exportBundle(assessmentId, {
      includeFiles: false,
    });
    const res = await this.importBundle(bundle, userId, {
      mode: 'copy',
      skipFiles: true,
    });
    return res.id;
  }

  // =========================================================================
  // «Prod-д шинэчлэх» — нийлүүлэгчийн орчны шинэ хувилбар → холбоостой prod тест (ID хэвээр)
  // =========================================================================
  async updateFromBundle(targetId: number, input: unknown, userId: number) {
    try {
      assertBundle(input);
    } catch (e: any) {
      throw new BadRequestException(e?.message ?? 'Bundle буруу байна.');
    }
    const b = input as AssessmentBundle;
    if (b.source?.env !== 'supplier')
      throw new BadRequestException(
        'Зөвхөн нийлүүлэгчийн орчноос татсан JSON-оор шинэчилнэ.',
      );
    assertApproved(b);
    const [t] = await this.ds.query(
      `SELECT "sourceAssessmentId" s FROM assessment WHERE id = $1`,
      [targetId],
    );
    if (!t) throw new NotFoundException('Тест олдсонгүй.');
    if (t.s == null || +t.s !== +b.source.assessmentId) {
      throw new BadRequestException(
        `Энэ JSON өөр тестийнх (нийлүүлэгчийн орчны тест №${b.source.assessmentId}).`,
      );
    }
    const warnings: string[] = [];
    const dropped = new Set<string>();
    const files = await this.writeFiles(b, warnings);
    const res = await this.runTx(async (m) => {
      // Шинэ шалгалт (exam → assessment FK, KEY SHARE) энэ transaction дуустал хүлээнэ — тоолсны дараа хүн нэмэгдэхгүй.
      await m.query(`SELECT id FROM assessment WHERE id = $1 FOR UPDATE`, [
        targetId,
      ]);
      const [{ n }] = await m.query(
        `SELECT count(*)::int n FROM exam WHERE "assessmentId" = $1 AND "isPreview" IS NOT TRUE`,
        [targetId],
      );
      if (n === 0) {
        await this.replaceTree(m, b, targetId, userId, dropped, warnings);
        return {
          mode: 'replace' as const,
          exams: 0,
          texts: null as number | null,
        };
      }
      return {
        mode: 'text' as const,
        exams: n,
        texts: await this.updateTexts(m, b, targetId, n, dropped, warnings),
      };
    });
    if (dropped.size) {
      warnings.push(
        `Энэ серверт байхгүй ${dropped.size} талбарыг алгаслаа (хувилбар зөрүү): ${[...dropped].slice(0, 15).join(', ')}`,
      );
    }
    await this.refreshAnswerView(warnings);
    this.logger.log(
      `assessment update (${res.mode}): src id=${b.source.assessmentId} → id=${targetId} by user ${userId}`,
    );
    return { id: targetId, ...res, files, warnings };
  }

  /** Хэн ч өгөөгүй: агуулгыг бүхэлд нь солино (preview шалгалт устна), тестийн мөр / ID / үнэ хэвээр. */
  private async replaceTree(
    m: EntityManager,
    b: AssessmentBundle,
    id: number,
    userId: number,
    dropped: Set<string>,
    warnings: string[],
  ) {
    const PV = `SELECT id FROM exam WHERE "assessmentId" = $1 AND "isPreview" = true`;
    const codes: string[] = (
      await m.query(
        `SELECT code FROM exam WHERE "assessmentId" = $1 AND "isPreview" = true AND code IS NOT NULL`,
        [id],
      )
    ).map((r: any) => String(r.code));
    // exam.dao deletePreviewByCode-той ижил дараалал
    await m.query(`DELETE FROM "userAnswer" WHERE "examId" IN (${PV})`, [id]);
    if (codes.length) {
      await m.query(
        `DELETE FROM "userAnswer" WHERE code::text = ANY($1::text[])`,
        [codes],
      );
      await m.query(
        `DELETE FROM "resultDetail" WHERE "resultId" IN (SELECT id FROM result WHERE code::text = ANY($1::text[]))`,
        [codes],
      );
      await m.query(
        `DELETE FROM result WHERE code::text = ANY($1::text[]) AND "parentId" IS NOT NULL`,
        [codes],
      );
      await m.query(`DELETE FROM result WHERE code::text = ANY($1::text[])`, [
        codes,
      ]);
      await m.query(
        `DELETE FROM report_logs WHERE code::text = ANY($1::text[])`,
        [codes],
      );
      if (
        (await m.query(`SELECT to_regclass('public.report_access') AS t`))[0]?.t
      ) {
        await m.query(
          `DELETE FROM report_access WHERE code::text = ANY($1::text[])`,
          [codes],
        );
      }
    }
    await m.query(`DELETE FROM "examDetail" WHERE "examId" IN (${PV})`, [id]);
    await m.query(
      `DELETE FROM exam WHERE "assessmentId" = $1 AND "isPreview" = true`,
      [id],
    );

    const QC = `SELECT id FROM "questionCategory" WHERE "assessmentId" = $1`;
    const Q = `SELECT id FROM question WHERE "categoryId" IN (${QC})`;
    const AF = `"assessmentId" = $1 OR "questionCategoryId" IN (${QC})`;
    await m.query(
      `DELETE FROM "questionRule" WHERE "targetQuestionId" IN (${Q}) OR "dependsOnQuestionId" IN (${Q})`,
      [id],
    );
    await m.query(
      `DELETE FROM "questionAnswerMatrix" WHERE "questionId" IN (${Q}) OR "answerId" IN (SELECT id FROM "questionAnswer" WHERE "questionId" IN (${Q}))`,
      [id],
    );
    await m.query(`DELETE FROM "questionAnswer" WHERE "questionId" IN (${Q})`, [
      id,
    ]);
    const oldF: number[] = [
      ...(
        await m.query(
          `SELECT "formuleId" f FROM assessment_formulas WHERE ${AF}`,
          [id],
        )
      ).map((r: any) => r.f),
      (await m.query(`SELECT formule f FROM assessment WHERE id = $1`, [id]))[0]
        ?.f,
    ]
      .filter((x) => x != null)
      .map(Number);
    await m.query(`DELETE FROM assessment_formulas WHERE ${AF}`, [id]);
    await m.query(`DELETE FROM question WHERE "categoryId" IN (${QC})`, [id]);
    await m.query(`DELETE FROM "questionCategory" WHERE "assessmentId" = $1`, [
      id,
    ]);
    await m.query(
      `DELETE FROM "questionAnswerCategory" WHERE "assessmentId" = $1`,
      [id],
    );
    await this.deleteStudio(m, id);

    const { pick, newFormula } = this.ops(m, userId, dropped);
    const fields = pick(AssessmentEntity, b.assessment.fields, 'assessment');
    for (const k of [...PROD_OWNED, 'name']) delete fields[k];
    await m.getRepository(AssessmentEntity).update(id, {
      ...fields,
      formule: await newFormula(b.assessment.formule),
      updatedUser: userId,
    });
    await this.setName(m, id, b.assessment.fields.name, warnings);
    if (oldF.length) {
      await m.query(
        `DELETE FROM formule f WHERE f.id = ANY($1::int[])
           AND NOT EXISTS (SELECT 1 FROM assessment_formulas af WHERE af."formuleId" = f.id)
           AND NOT EXISTS (SELECT 1 FROM assessment a WHERE a.formule = f.id)`,
        [oldF],
      );
    }
    await this.saveMap(
      m,
      id,
      await this.insertTree(m, b, id, userId, dropped, warnings),
    );
  }

  /**
   * Тест өгсөн хүнтэй: зөвхөн харагдах текст / зураг + Studio загвар. Мөр нэмэх / хасах, оноо, төрөл, томьёо,
   * skip-дүрэм өөрчлөгдсөн бол юу ч хийхгүй татгалзана (өмнөх үр дүн эвдэрнэ). Шинэчилсэн мөрийн тоог буцаана.
   */
  private async updateTexts(
    m: EntityManager,
    b: AssessmentBundle,
    id: number,
    exams: number,
    dropped: Set<string>,
    warnings: string[],
  ) {
    const maps = await this.loadMap(m, id);
    if (!maps.q.size && b.questions.length) {
      throw new BadRequestException(
        'Энэ тестийн холбоосын мэдээлэл алга — шинэ хувилбараар (JSON-оос оруулах) оруулна уу.',
      );
    }
    const pick = (entity: EntityTarget<any>, fields: Fields, label: string) =>
      this.pickKnown(entity, fields, label, dropped);
    // ref өгөөгүй → null; өгсөн ч map-д алга (шинэ мөр заасан) → undefined = бүтэц өөрчлөгдсөн
    const map = (kind: keyof TransferMaps, ref: number | null | undefined) =>
      ref == null ? null : maps[kind].get(+ref);
    const diffs = new Set<string>();
    const updates: { entity: EntityTarget<any>; id: number; set: Fields }[] =
      [];
    const load = async (entity: EntityTarget<any>, idsSql: string) => {
      const ids = (await m.query(idsSql, [id])).map((r: any) => +r.id);
      const rows = ids.length
        ? await m
            .getRepository(entity)
            .find({ where: { id: In(ids) }, loadRelationIds: true } as any)
        : [];
      return new Map<number, any>(rows.map((r: any) => [+r.id, r]));
    };
    const QC = `SELECT id FROM "questionCategory" WHERE "assessmentId" = $1`;
    const Q = `SELECT id FROM question WHERE "categoryId" IN (${QC})`;
    const specs: {
      kind: keyof TransferMaps;
      entity: EntityTarget<any>;
      table: string;
      rows: { ref: number; fields: Fields }[];
      rel: (r: any) => Record<string, number | null | undefined>;
      ids: string;
    }[] = [
      {
        kind: 'ac',
        entity: QuestionAnswerCategoryEntity,
        table: 'questionAnswerCategory',
        rows: b.answerCategories,
        rel: (r) => ({ parent: map('ac', r.parentRef) }),
        ids: `SELECT id FROM "questionAnswerCategory" WHERE "assessmentId" = $1`,
      },
      {
        kind: 'qc',
        entity: QuestionCategoryEntity,
        table: 'questionCategory',
        rows: b.questionCategories,
        rel: () => ({}),
        ids: QC,
      },
      {
        kind: 'q',
        entity: QuestionEntity,
        table: 'question',
        rows: b.questions,
        rel: (r) => ({ category: map('qc', r.categoryRef) }),
        ids: Q,
      },
      {
        kind: 'a',
        entity: QuestionAnswerEntity,
        table: 'questionAnswer',
        rows: b.answers,
        rel: (r) => ({
          question: map('q', r.questionRef),
          category: map('ac', r.categoryRef),
        }),
        ids: `SELECT id FROM "questionAnswer" WHERE "questionId" IN (${Q})`,
      },
      {
        kind: 'm',
        entity: QuestionAnswerMatrixEntity,
        table: 'questionAnswerMatrix',
        rows: b.matrix,
        rel: (r) => ({
          question: map('q', r.questionRef),
          answer: map('a', r.answerRef),
          category: map('ac', r.categoryRef),
        }),
        ids: `SELECT id FROM "questionAnswerMatrix" WHERE "questionId" IN (${Q}) OR "answerId" IN (SELECT id FROM "questionAnswer" WHERE "questionId" IN (${Q}))`,
      },
    ];
    for (const sp of specs) {
      const cur = await load(sp.entity, sp.ids);
      const seen = new Set<number>();
      for (const r of sp.rows) {
        const dst = maps[sp.kind].get(+r.ref);
        const row = dst != null ? cur.get(dst) : undefined;
        if (!row) {
          diffs.add(`${sp.table}: шинэ мөр`);
          continue;
        }
        seen.add(dst!);
        for (const [k, v] of Object.entries(sp.rel(r)))
          if (v === undefined || !sameValue(v, row[k]))
            diffs.add(`${sp.table}.${k}`);
        const set: Fields = {};
        for (const [k, v] of Object.entries(
          pick(sp.entity, r.fields, sp.table),
        )) {
          if (sameValue(v, row[k])) continue;
          if (TEXT_FIELDS[sp.table].includes(k)) set[k] = v;
          else diffs.add(`${sp.table}.${k}`);
        }
        if (Object.keys(set).length)
          updates.push({ entity: sp.entity, id: dst!, set });
      }
      if (seen.size !== cur.size) diffs.add(`${sp.table}: мөр хасагдсан`);
    }

    // тестийн мөр: prod-ын тохиргооноос бусад нь текст л байж болно
    const arow: any = await m
      .getRepository(AssessmentEntity)
      .findOne({ where: { id } });
    const aset: Fields = {};
    for (const [k, v] of Object.entries(
      pick(AssessmentEntity, b.assessment.fields, 'assessment'),
    )) {
      if (
        k === 'formule' ||
        k === 'name' ||
        PROD_OWNED.includes(k) ||
        sameValue(v, arow[k])
      )
        continue;
      if (TEXT_FIELDS.assessment.includes(k)) aset[k] = v;
      else diffs.add(`assessment.${k}`);
    }
    if (
      !(await this.sameFormula(m, b.assessment.formule, arow.formule, dropped))
    )
      diffs.add('assessment.formule');

    // томьёо
    const afCur = await load(
      AssessmentFormulaEntity,
      `SELECT id FROM assessment_formulas WHERE "assessmentId" = $1 OR "questionCategoryId" IN (${QC})`,
    );
    const afSeen = new Set<number>();
    for (const r of b.assessmentFormulas) {
      const dst = maps.af.get(+r.ref);
      const row = dst != null ? afCur.get(dst) : undefined;
      if (!row) {
        diffs.add('assessment_formulas: шинэ мөр');
        continue;
      }
      afSeen.add(dst!);
      const parent = map('af', r.parentRef);
      const qc = map('qc', r.questionCategoryRef);
      if (
        parent === undefined ||
        !sameValue(parent, row.parent) ||
        qc === undefined ||
        !sameValue(qc, row.question_category)
      )
        diffs.add('assessment_formulas');
      for (const [k, v] of Object.entries(
        pick(AssessmentFormulaEntity, r.fields, 'assessment_formulas'),
      ))
        if (!sameValue(v, row[k])) diffs.add(`assessment_formulas.${k}`);
      if (!(await this.sameFormula(m, r.formule, row.formule, dropped)))
        diffs.add('formule');
    }
    if (afSeen.size !== afCur.size)
      diffs.add('assessment_formulas: мөр хасагдсан');

    // skip-дүрэм (import-тэй ижил: тест доторх асуулт заасан дүрмүүд л)
    const RULE_IDS = [
      'targetQuestionId',
      'dependsOnQuestionId',
      'dependsOnAnswerId',
      'dependsOnMatrixId',
      'targetAnswerId',
    ];
    const ruleKey = (ids: unknown[], f: Fields) =>
      JSON.stringify(
        sortKeys([
          ids.map(norm),
          Object.fromEntries(Object.entries(f).map(([k, v]) => [k, norm(v)])),
        ]),
      );
    const fieldsOf = (f: Fields) =>
      Object.fromEntries(
        Object.entries(pick(QuestionRuleEntity, f, 'questionRule')).filter(
          ([k]) => !RULE_IDS.includes(k),
        ),
      );
    const want = b.rules
      .map(
        (r) =>
          [
            map('q', r.targetQuestionRef),
            map('q', r.dependsOnQuestionRef),
            map('a', r.dependsOnAnswerRef),
            map('m', r.dependsOnMatrixRef),
            map('a', r.targetAnswerRef),
            r,
          ] as const,
      )
      .filter(([t, d]) => t != null && d != null);
    if (want.some((w) => w.slice(0, 5).includes(undefined)))
      diffs.add('questionRule');
    const ruleFields = want.length
      ? Object.keys(fieldsOf(want[0][5].fields))
      : [];
    const have = (
      await m.query(
        `SELECT * FROM "questionRule" WHERE "targetQuestionId" IN (${Q})`,
        [id],
      )
    ).map((r: any) =>
      ruleKey(
        RULE_IDS.map((k) => r[k]),
        Object.fromEntries(ruleFields.map((k) => [k, r[k]])),
      ),
    );
    const wantKeys = want.map((w) =>
      ruleKey(w.slice(0, 5) as unknown[], fieldsOf(w[5].fields)),
    );
    if (JSON.stringify(wantKeys.sort()) !== JSON.stringify(have.sort()))
      diffs.add('questionRule');

    // Тооцоолдог Studio хувьсагч (томьёо / нөхцөл / алгасалт) хуучин тайлангийн тоог өөрчилнө — ижил байх ёстой.
    // Текст (код → текст) хувьсагч, загвар солигдож болно.
    const calc = (rows: Fields[]) =>
      JSON.stringify(
        rows
          .filter((v) => ['formula', 'score', 'skip'].includes(String(v.kind)))
          .map((v) => JSON.stringify([v.key, v.kind, norm(v.rules)]))
          .sort(),
      );
    const wantVars = b.variables.map((v) =>
      remapQuestionTokens(v.fields, maps.q, new Set<number>()),
    );
    const haveVars = await m.query(
      `SELECT key, kind, rules FROM assessment_variable WHERE "assessmentId" = $1`,
      [id],
    );
    if (calc(wantVars) !== calc(haveVars))
      diffs.add('assessment_variable (томьёо / нөхцөл / алгасалт)');

    if (diffs.size) {
      throw new BadRequestException(
        `Энэ тестийг ${exams} хүн өгсөн тул зөвхөн текст, зураг, тайлангийн загварыг шинэчилнэ. Бүтэц / оноо / томьёо өөрчлөгдсөн (${[...diffs].slice(0, 8).join(', ')}) — шинэ хувилбараар (JSON-оос оруулах) оруулна уу.`,
      );
    }
    for (const u of updates)
      await m.getRepository(u.entity).update(u.id, u.set);
    if (Object.keys(aset).length)
      await m.getRepository(AssessmentEntity).update(id, aset);
    await this.setName(m, id, b.assessment.fields.name, warnings);
    await this.deleteStudio(m, id);
    await this.insertStudio(m, b, id, maps.q, maps.ac, dropped, warnings);
    return updates.length + (Object.keys(aset).length ? 1 : 0);
  }

  private async sameFormula(
    m: EntityManager,
    fields: Fields | null,
    formuleId: number | null | undefined,
    dropped: Set<string>,
  ) {
    if (!fields) return formuleId == null;
    if (formuleId == null) return false;
    const row: any = await m
      .getRepository(FormulaEntity)
      .findOne({ where: { id: +formuleId } });
    if (!row) return false;
    return Object.entries(
      this.pickKnown(FormulaEntity, fields, 'formule', dropped),
    ).every(([k, v]) => sameValue(v, row[k]));
  }

  private async deleteStudio(m: EntityManager, id: number) {
    for (const t of [
      'pdf_template',
      'assessment_variable',
      'assessment_ai_data',
    ])
      await m.query(`DELETE FROM ${t} WHERE "assessmentId" = $1`, [id]);
  }

  private async setName(
    m: EntityManager,
    id: number,
    name: unknown,
    warnings: string[],
  ) {
    const n = String(name ?? '').trim();
    if (!n) return;
    const [taken] = await m.query(
      `SELECT 1 FROM assessment WHERE name = $1 AND id <> $2 LIMIT 1`,
      [n, id],
    );
    if (taken)
      warnings.push(
        `"${n}" нэр өөр тестэд ашиглагдсан тул нэрийг өөрчилсөнгүй.`,
      );
    else
      await m.query(`UPDATE assessment SET name = $1 WHERE id = $2`, [n, id]);
  }

  private async saveMap(
    m: EntityManager,
    assessmentId: number,
    maps: TransferMaps,
  ) {
    await m.query(
      `DELETE FROM assessment_transfer_map WHERE "assessmentId" = $1`,
      [assessmentId],
    );
    const kinds: string[] = [];
    const src: number[] = [];
    const dst: number[] = [];
    for (const [kind, mp] of Object.entries(maps)) {
      for (const [s, d] of mp) {
        kinds.push(kind);
        src.push(+s);
        dst.push(+d);
      }
    }
    if (src.length) {
      await m.query(
        `INSERT INTO assessment_transfer_map ("assessmentId", kind, src, dst) SELECT $1::int, k, s, d FROM unnest($2::text[], $3::int[], $4::int[]) AS x(k, s, d)`,
        [assessmentId, kinds, src, dst],
      );
    }
  }

  private async loadMap(
    m: EntityManager,
    assessmentId: number,
  ): Promise<TransferMaps> {
    const maps = emptyMaps();
    for (const r of await m.query(
      `SELECT kind, src, dst FROM assessment_transfer_map WHERE "assessmentId" = $1`,
      [assessmentId],
    )) {
      maps[r.kind as keyof TransferMaps]?.set(+r.src, +r.dst);
    }
    return maps;
  }

  // =========================================================================
  // туслах
  // =========================================================================

  /** Файлуудыг (transaction-аас өмнө) бичнэ — import ба «Prod-д шинэчлэх». */
  private async writeFiles(b: AssessmentBundle, warnings: string[]) {
    const fileRes = { written: 0, existing: 0, skipped: [] as string[] };
    for (const f of b.files) {
      if (BLOCKED_FILE_EXT.test(f.key)) {
        fileRes.skipped.push(f.key);
        continue;
      }
      if (await this.files.exists(f.key)) {
        fileRes.existing++;
        continue;
      }
      const buf = Buffer.from(f.base64, 'base64');
      await this.files.upload(
        f.key,
        f.contentType || 'application/octet-stream',
        buf,
        {
          // R2-д: асуулт/хариултын зураг, бичлэг → question, бусад (PDF г.м.) → misc
          purpose: /^(image|audio|video)\//.test(f.contentType || '')
            ? 'question'
            : 'misc',
        },
      );
      fileRes.written++;
    }
    if (fileRes.skipped.length) {
      warnings.push(
        `Аюулгүй биш өргөтгөлтэй ${fileRes.skipped.length} файлыг оруулсангүй: ${fileRes.skipped.join(', ')}`,
      );
    }
    if (b.missingFiles.length) {
      warnings.push(
        `Эх орчинд олдоогүй ${b.missingFiles.length} файл (зураг) энд ч харагдахгүй: ${b.missingFiles.slice(0, 10).join(', ')}${b.missingFiles.length > 10 ? '…' : ''}`,
      );
    }
    return fileRes;
  }

  private ops(m: EntityManager, userId: number, dropped: Set<string>) {
    const insertOne = async (
      entity: EntityTarget<any>,
      row: Fields,
    ): Promise<number> => {
      const res = await m.getRepository(entity).insert(row);
      return res.identifiers[0].id;
    };
    const insertMany = async (
      entity: EntityTarget<any>,
      rows: Fields[],
    ): Promise<number[]> => {
      const ids: number[] = [];
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        const res = await m
          .getRepository(entity)
          .insert(rows.slice(i, i + INSERT_CHUNK));
        for (const idf of res.identifiers) ids.push(idf.id);
      }
      return ids;
    };
    const pick = (entity: EntityTarget<any>, fields: Fields, label: string) =>
      this.pickKnown(entity, fields, label, dropped);
    const newFormula = async (
      fields: Fields | null,
    ): Promise<number | null> => {
      if (!fields) return null;
      return insertOne(FormulaEntity, {
        ...pick(FormulaEntity, fields, 'formule'),
        createdUser: userId,
      });
    };
    return { insertOne, insertMany, pick, newFormula };
  }

  /** Тестийн доторх бүх мөр (assessment-ийн мөрөөс бусад); bundle ref → шинэ id-ийн map-уудыг буцаана. */
  private async insertTree(
    m: EntityManager,
    b: AssessmentBundle,
    assessmentId: number,
    userId: number,
    dropped: Set<string>,
    warnings: string[],
  ): Promise<TransferMaps> {
    const { insertOne, insertMany, pick, newFormula } = this.ops(
      m,
      userId,
      dropped,
    );
    // --- хариултын ангилал (эцэг нь түрүүлж)
    const acMap = new Map<number, number>();
    for (const r of orderByParent(b.answerCategories)) {
      const id = await insertOne(QuestionAnswerCategoryEntity, {
        ...pick(
          QuestionAnswerCategoryEntity,
          r.fields,
          'questionAnswerCategory',
        ),
        parent: r.parentRef != null ? { id: acMap.get(r.parentRef) } : null,
        assessment: { id: assessmentId },
      });
      acMap.set(r.ref, id);
    }
    const ac = (ref: number | null) =>
      ref != null && acMap.has(ref) ? { id: acMap.get(ref) } : null;

    // --- асуултын бүлэг
    const qcIds = await insertMany(
      QuestionCategoryEntity,
      b.questionCategories.map((r) => ({
        ...pick(QuestionCategoryEntity, r.fields, 'questionCategory'),
        assessment: { id: assessmentId },
        createdUser: userId,
        updatedUser: null,
      })),
    );
    const qcMap = new Map(
      b.questionCategories.map((r, i) => [r.ref, qcIds[i]]),
    );

    // --- асуулт
    const qIds = await insertMany(
      QuestionEntity,
      b.questions.map((r) => ({
        ...pick(QuestionEntity, r.fields, 'question'),
        category: { id: qcMap.get(r.categoryRef) },
        createdUser: userId,
        updatedUser: null,
      })),
    );
    const qMap = new Map(b.questions.map((r, i) => [r.ref, qIds[i]]));

    // --- хариулт
    const aIds = await insertMany(
      QuestionAnswerEntity,
      b.answers.map((r) => ({
        ...pick(QuestionAnswerEntity, r.fields, 'questionAnswer'),
        question: { id: qMap.get(r.questionRef) },
        category: ac(r.categoryRef),
      })),
    );
    const aMap = new Map(b.answers.map((r, i) => [r.ref, aIds[i]]));

    // --- матриц
    const mIds = await insertMany(
      QuestionAnswerMatrixEntity,
      b.matrix.map((r) => ({
        ...pick(QuestionAnswerMatrixEntity, r.fields, 'questionAnswerMatrix'),
        question:
          r.questionRef != null ? { id: qMap.get(r.questionRef) } : null,
        answer: r.answerRef != null ? { id: aMap.get(r.answerRef) } : null,
        category: ac(r.categoryRef),
      })),
    );
    const mMap = new Map(b.matrix.map((r, i) => [r.ref, mIds[i]]));

    // --- assessment_formulas (эцэг нь түрүүлж) + тус бүрийн formule-ийн шинэ хуулбар
    const afMap = new Map<number, number>();
    for (const r of orderByParent(b.assessmentFormulas)) {
      const fId = await newFormula(r.formule);
      const id = await insertOne(AssessmentFormulaEntity, {
        ...pick(AssessmentFormulaEntity, r.fields, 'assessment_formulas'),
        assessment: { id: assessmentId },
        parent: r.parentRef != null ? { id: afMap.get(r.parentRef) } : null,
        question_category:
          r.questionCategoryRef != null
            ? { id: qcMap.get(r.questionCategoryRef) }
            : null,
        formule: fId ? { id: fId } : null,
      });
      afMap.set(r.ref, id);
    }

    // --- skip-дүрэм
    let rulesSkipped = 0;
    const ruleRows: Fields[] = [];
    for (const r of b.rules) {
      const target = qMap.get(r.targetQuestionRef);
      const dependsOn = qMap.get(r.dependsOnQuestionRef);
      const dependsOnAnswer =
        r.dependsOnAnswerRef != null ? aMap.get(r.dependsOnAnswerRef) : null;
      const dependsOnMatrix =
        r.dependsOnMatrixRef != null ? mMap.get(r.dependsOnMatrixRef) : null;
      const targetAnswer =
        r.targetAnswerRef != null ? aMap.get(r.targetAnswerRef) : null;
      if (
        !target ||
        !dependsOn ||
        (r.dependsOnAnswerRef != null && !dependsOnAnswer) ||
        (r.dependsOnMatrixRef != null && !dependsOnMatrix) ||
        (r.targetAnswerRef != null && !targetAnswer)
      ) {
        rulesSkipped++;
        continue;
      }
      ruleRows.push({
        ...pick(QuestionRuleEntity, r.fields, 'questionRule'),
        targetQuestionId: target,
        dependsOnQuestionId: dependsOn,
        dependsOnAnswerId: dependsOnAnswer,
        dependsOnMatrixId: dependsOnMatrix,
        targetAnswerId: targetAnswer,
      });
    }
    await insertMany(QuestionRuleEntity, ruleRows);
    if (rulesSkipped)
      warnings.push(
        `Өөр тестийн асуулт заасан ${rulesSkipped} skip-дүрмийг алгаслаа.`,
      );

    await this.insertStudio(m, b, assessmentId, qMap, acMap, dropped, warnings);
    return { ac: acMap, qc: qcMap, q: qMap, a: aMap, m: mMap, af: afMap };
  }

  /** Studio загвар, хувьсагч, AI дата — {{question[<id>]}} token, wheel тэнхлэгийг энэ орчны id руу. */
  private async insertStudio(
    m: EntityManager,
    b: AssessmentBundle,
    assessmentId: number,
    qMap: Map<number, number>,
    acMap: Map<number, number>,
    dropped: Set<string>,
    warnings: string[],
  ) {
    const { insertOne, pick } = this.ops(m, 0, dropped);
    const unknownQ = new Set<number>();
    const remap = (fields: Fields) =>
      remapQuestionTokens(fields, qMap, unknownQ);
    for (const t of b.pdfTemplates) {
      await insertOne(PdfTemplateEntity, {
        // + "wheel-radar" тэнхлэгийн хариултын ангиллын ID → шинэ ID
        ...pick(
          PdfTemplateEntity,
          remapWheelAxisIds(remap(t.fields), acMap),
          'pdf_template',
        ),
        assessmentId,
      });
    }
    for (const v of b.variables) {
      await insertOne(AssessmentVariableEntity, {
        ...pick(
          AssessmentVariableEntity,
          remap(v.fields),
          'assessment_variable',
        ),
        assessmentId,
      });
    }
    if (b.aiData) {
      await insertOne(AssessmentAiDataEntity, {
        ...pick(
          AssessmentAiDataEntity,
          remap(b.aiData.fields),
          'assessment_ai_data',
        ),
        assessmentId,
      });
    }
    if (unknownQ.size) {
      warnings.push(
        `Studio загвар/хувьсагчид энэ тестэд байхгүй асуулт заасан token үлдлээ: ${[
          ...unknownQ,
        ]
          .slice(0, 10)
          .map((id) => `question[${id}]`)
          .join(', ')}`,
      );
    }
  }

  private async refreshAnswerView(warnings: string[]) {
    try {
      await this.ds.query(
        'REFRESH MATERIALIZED VIEW CONCURRENTLY mv_question_answer_full',
      );
      return;
    } catch {
      /* CONCURRENTLY нь харагдац хоосон / unique index-гүй үед унадаг — энгийнээр давтана */
    }
    try {
      await this.ds.query('REFRESH MATERIALIZED VIEW mv_question_answer_full');
    } catch (e: any) {
      this.logger.error(
        `mv_question_answer_full refresh failed: ${e?.message}`,
      );
      this.view.refresh();
      warnings.push(
        'Хариултын жагсаалт шинэчлэгдэхгүй байна — хэдэн секундийн дараа хуудсаа дахин ачаална уу.',
      );
    }
  }

  private async runTx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await this.ds.transaction(fn);
    } catch (e: any) {
      if (e instanceof HttpException) throw e;
      this.logger.error(
        `assessment import rolled back: ${e?.message}`,
        e?.stack,
      );
      throw new BadRequestException(
        `Тест оруулахад алдаа гарлаа — юу ч хадгалагдаагүй: ${e?.driverError?.message ?? e?.message ?? e}`,
      );
    }
  }

  /** Entity-ийн энгийн (relation биш, PK / огноо биш) баганууд → { propertyName: утга } */
  private scalarFields(
    entity: EntityTarget<any>,
    row: any,
    extraSkip: Set<string>,
  ): Fields {
    const out: Fields = {};
    for (const c of this.ds.getMetadata(entity).columns) {
      if (
        c.isPrimary ||
        c.isCreateDate ||
        c.isUpdateDate ||
        c.isVersion ||
        c.isDeleteDate
      )
        continue;
      if (c.relationMetadata || c.isVirtual) continue;
      if (SKIP_FIELDS.has(c.propertyName) || extraSkip.has(c.propertyName))
        continue;
      const v = row?.[c.propertyName];
      if (v !== undefined) out[c.propertyName] = v;
    }
    return out;
  }

  /** Bundle-ийн талбаруудаас ЭНЭ серверийн entity-д байгааг л авна (хувилбар зөрүүнд тэсвэртэй). */
  private pickKnown(
    entity: EntityTarget<any>,
    fields: Fields,
    label: string,
    dropped: Set<string>,
  ): Fields {
    const known = new Set(
      this.ds
        .getMetadata(entity)
        .columns.filter(
          (c) =>
            !c.isPrimary &&
            !c.isCreateDate &&
            !c.isUpdateDate &&
            !c.relationMetadata &&
            !SKIP_FIELDS.has(c.propertyName),
        )
        .map((c) => c.propertyName),
    );
    const out: Fields = {};
    for (const [k, v] of Object.entries(fields ?? {})) {
      if (known.has(k)) out[k] = v;
      else if (!SKIP_FIELDS.has(k)) dropped.add(`${label}.${k}`);
    }
    return out;
  }

  private async freeName(
    m: EntityManager,
    base: string,
    mode: 'import' | 'copy',
  ): Promise<string> {
    const repo = m.getRepository(AssessmentEntity);
    for (const candidate of nameCandidates(base, mode)) {
      if (!(await repo.count({ where: { name: candidate } }))) return candidate;
    }
    return `${String(base).trim()} (${mode} ${Date.now()})`;
  }

  private async matchLookup(
    m: EntityManager,
    entity: typeof AssessmentCategoryEntity | typeof LevelEntity,
    ref: { id: number; name: string } | null,
  ): Promise<number | null> {
    if (!ref) return null;
    const repo = m.getRepository<any>(entity);
    const byId = ref.id ? await repo.findOne({ where: { id: ref.id } }) : null;
    if (byId && String(byId.name).trim() === String(ref.name).trim())
      return byId.id;
    const byName = ref.name
      ? await repo.findOne({ where: { name: ref.name } })
      : null;
    return byName?.id ?? null;
  }
}
