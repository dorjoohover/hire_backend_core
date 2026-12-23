import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CreateAssessmentDto } from './dto/create-assessment.dto';
import { UpdateAssessmentDto } from './dto/update-assessment.dto';
import { AssessmentDao } from './dao/assessment.dao';
import { AssessmentLevelDao } from './dao/assessment.level.dao';
import { CreateAssessmentLevelDto } from './dto/create.assessment.level.dto';
import { QuestionAnswerCategoryDao } from '../question/dao/question.answer.category.dao';
import { AssessmentCategoryService } from '../assessment.category/assessment.category.service';
import { UserDao } from '../user/user.dao';
import { Admins, Role } from 'src/auth/guards/role/role.enum';
import { AssessmentEntity } from './entities/assessment.entity';
import { UserServiceDao } from '../user.service/user.service.dao';
import { Meta } from 'src/base/base.interface';
import { AssessmentStatus } from 'src/base/constants';
import { ExamService } from '../exam/exam.service';
import { PaginationDto } from 'src/base/decorator/pagination';
import { UserEntity } from '../user/entities/user.entity';
import { CacheService } from 'src/base/cache.service';
import { publicUser } from '../user/public-user';

// TTL тогтмолууд (ms)
const TTL_LEVELS = 5 * 60_000;      // 5 минут
const TTL_CATEGORIES = 5 * 60_000;  // 5 минут
// web/app/utils/providers.js бүх хуудсанд дууддаг: ~18 query + users / exam / userService-ийн бүтэн count.
// In-process cache (replica тус бүр) — өөр replica дээр засвар 1 мин хүртэл хоцорч харагдана.
const TTL_HOME = 60_000;
const HOME_KEY = 'home_page';
// Нийтийн жагсаалт / нүүр хуудасны картад урт HTML хэрэггүй (web зөвхөн description) — дэлгэрэнгүйг assessment/:id өгнө.
const listItem = <T extends object>(a: T) => {
  const { usage, measure, advice, ...rest } = a as any;
  return rest as Omit<T, 'usage' | 'measure' | 'advice'>;
};

@Injectable()
export class AssessmentService {
  constructor(
    private dao: AssessmentDao,
    private userServiceDao: UserServiceDao,
    private levelDao: AssessmentLevelDao,
    private categoryDao: AssessmentCategoryService,
    private answerCategory: QuestionAnswerCategoryDao,
    private userDao: UserDao,
    private exam: ExamService,
    private cache: CacheService,
  ) {}
  public async create(dto: CreateAssessmentDto, user: number) {
    let level;
    if (typeof dto.level === 'object') {
      level = await this.levelDao.create(level);
    } else {
      level = dto.level;
    }
    const res = await this.dao.create({
      ...dto,
      createdUser: user,
    });

    const answer = await Promise.all(
      dto.answerCategories.map(async (answer) => {
        const cate = await this.answerCategory.create({
          ...answer,
          assessment: res,
        });
        return cate;
      }),
    );
    this.cache.del(HOME_KEY);
    return {
      id: res,
      categories: answer,
    };
  }
  public async createLevel(dto: CreateAssessmentLevelDto) {
    return await this.levelDao.create(dto);
  }

  public findHomePage() {
    return this.cache.getOrSet(HOME_KEY, () => this.loadHomePage(), TTL_HOME);
  }

  private async loadHomePage() {
    const newAss = await Promise.all(
      (await this.dao.find(1, 3, true, -20)).items.map((a) => {
        return {
          data: listItem(a),
        };
      }),
    );
    const highlight = (
      await this.dao.find(1, 3, true, AssessmentStatus.HIGHLIGHTED)
    ).items.map((a) => {
      return { data: listItem(a) };
    });
    const demand = await this.userServiceDao.countDemand(3);
    const demandItems = await Promise.all(
      demand.map(async (d) => {
        const res = await this.dao.findOne(d.assessmentId);
        return {
          data: res && listItem(res),
        };
      }),
    );
    const count = await this.dao.count();
    const { users, orgs } = await this.userDao.countUsers();
    const exams = await this.exam.count();
    return {
      new: newAss,
      highlight: highlight,
      users,
      count,
      exams,
      orgs,
      demand: demandItems,
    };
  }

  public async findAll(pg: PaginationDto, user?: UserEntity) {
    let orgAss = [];
    // Зөвхөн байгууллага өөрөө: урилгаар тест өгсөн шалгуулагчид тухайн байгууллагын тест харагдахгүй.
    if (user?.id) {
      orgAss = await this.dao.findOrg([user.id]);
    }
    // Өмнө нь `role <= 40` → client (20), байгууллага (30) ч admin болж БҮХ байгууллагын тестийг хардаг байв.
    const isAdmin = Admins.includes(+user?.role);
    // №7: нийлүүлэгч зөвхөн өөрийн тестүүдийг (ноорог, архив ч) харна.
    const supplier = +user?.role === Role.supplier;
    if (supplier) (pg as any).createdUser = user.id;
    const { data, count, total } = await this.dao.findAll(pg, isAdmin || supplier);
    // Байгууллагад оноогдсон тестүүд жагсаалтын эхэнд.
    const assessments = [...orgAss, ...data];

    // Batch: нэг query-аар бүх userService тоог авна (N+1 арилгана)
    const assessmentIds = assessments.map((a) => a.id);
    const [countMap, allCategories, level] = await Promise.all([
      this.userServiceDao.countByAssessmentBatch(assessmentIds),
      this.cache.getOrSet('assessment_categories', () => this.categoryDao.findAll(), TTL_CATEGORIES),
      this.cache.getOrSet('assessment_levels', () => this.levelDao.findAll(), TTL_LEVELS),
    ]);
    const categoryMap = new Map(allCategories.map((c) => [c.id, c]));

    // Хэрэглэгчийн мэдээллийг batch-аар авна
    const creatorIds = [...new Set(assessments.map((a) => a.createdUser).filter(Boolean))];
    const creators = creatorIds.length
      ? await this.userDao.findByIds(creatorIds)
      : [];
    const creatorMap = new Map(creators.map((u) => [u.id, publicUser(u)]));

    const res = assessments.map((as) => {
      const createdUser = creatorMap.get(as.createdUser) ?? null;
      const updatedUser = creatorMap.get(as.updatedUser) ?? createdUser;
      return {
        data: { ...(isAdmin ? as : listItem(as)), count: countMap.get(as.id) ?? 0 },
        user: { createdUser, updatedUser },
        category: categoryMap.get(as.category?.id) ?? as.category,
      };
    });

    return {
      data: res,
      count: +count + orgAss.length,
      total,
      level,
    };
  }

  public async findNew(
    page: number,
    limit: number,
    filters: {
      name?: string;
      category?: number;
      status?: number;
      type?: number;
      createdUser?: number;
    },
    sortBy:
      | 'updatedAt'
      | 'price'
      | 'count'
      | 'completeness'
      | 'createdAt' = 'createdAt',
    sortDir: 'ASC' | 'DESC' = 'DESC',
  ) {
    const { items, total, featured, createdUsers } = await this.dao.findNew(
      page,
      limit,
      filters,
      sortBy,
      sortDir,
    );

    // Batch count — нэг query дотор бүх assessment-ийн тоог авна
    const batchCountMap = await this.userServiceDao.countByAssessmentBatch(
      items.map((a) => a.id),
    );

    const withCompleteness = items.map((a) => {
        const fields = [
          a.categoryName,
          a.measure,
          a.icons,
          a.usage,
          a.author,
          a.description,
          a.duration,
          a.report,
          a.exampleReport,
          a.formule,
          a.advice,
        ];
        const filled = fields.filter(
          (f) => f !== null && f !== undefined && f !== '',
        ).length;
        const completeness = Math.round((filled / fields.length) * 100);
        const count = batchCountMap.get(a.id) ?? 0;
        const feed10 = Number(a.feed10 || 0);
        const feed20 = Number(a.feed20 || 0);
        const feed30 = Number(a.feed30 || 0);
        const feedback = Number(a.feedback || 0);
        const comments = Number(a.comments || 0);

        const percentage =
          feedback > 0
            ? Math.round((feed10 * 100 + feed20 * 50 + feed30 * 0) / feedback)
            : 0;

        return {
          id: a.id,
          name: a.name,
          status: a.status,
          price: a.price,
          updatedAt: a.updatedAt,
          createdAt: a.createdAt,
          count,
          type: a.type,
          category: a.categoryName ?? null,
          createdBy: a.firstName ? `${a.firstName} ${a.lastName}`.trim() : null,
          completeness,
          description: a.description,
          icons: a.icons,
          duration: a.duration,
          author: a.author,
          feedback,
          percentage,
          comments,
          // №7: admin-ий цэс (хянуулах / батлах / засах, «Prod-д шинэчлэх») эдгээрээр харагдана.
          reviewStatus: a.reviewStatus ?? null,
          reviewNote: a.reviewNote ?? null,
          sourceAssessmentId: a.sourceAssessmentId ?? null,
        };
      });

    const isComputedSort = sortBy === 'completeness' || sortBy === 'count';

    if (isComputedSort) {
      const sorted = withCompleteness.sort((a, b) =>
        sortDir === 'DESC' ? b[sortBy] - a[sortBy] : a[sortBy] - b[sortBy],
      );
      const paginated = sorted.slice((page - 1) * limit, page * limit);

      return {
        data: paginated,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
        meta: {
          featured,
          createdUsers,
        },
      };
    }

    return {
      data: withCompleteness,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      meta: {
        featured,
        createdUsers,
      },
    };
  }

  public async findAllLevel() {}

  public async findOne(id: number) {
    const res = await this.dao.findOne(id);

    if (!res) throw new HttpException('Олдсонгүй.', HttpStatus.NOT_FOUND);
    const { answerCategories, category, questionCategories, ...question } = res;
    // JSON-оос оруулсан тестийн ангилал энэ орчинд олдоогүй бол category = null
    // (assessment-transfer). Өмнө нь энд унаж (500) admin тестийг нээж чаддаггүй байв.
    const cate =
      res.category?.id != null
        ? await this.categoryDao.findOne(res.category.id)
        : null;
    const user = await this.getUser(res);
    const count = await this.dao.countQuestionAssessment(
      questionCategories.map((q) => q.id),
    );
    return {
      data: {
        ...question,
        answerCategories,
        category: category,
      },
      category: cate,
      questionCategories: questionCategories,
      count: count,
      user,
    };
  }

  public async getUser(dto: AssessmentEntity) {
    const createdUser =
      dto.createdUser != null ? await this.userDao.get(dto.createdUser) : null;
    // updatedUser нь хоосон байж болно (хувилсан / оруулсан тест).
    const updatedUser =
      dto.updatedUser == null
        ? null
        : createdUser?.id == dto.updatedUser
          ? createdUser
          : await this.userDao.get(dto.updatedUser);
    const created = publicUser(createdUser);
    return {
      createdUser: created,
      updatedUser: updatedUser === createdUser ? created : publicUser(updatedUser),
    };
  }

  public async update(id: number, dto: CreateAssessmentDto, user: number) {
    const res = await this.dao.update(id, dto, user);
    this.cache.del(HOME_KEY);
    return res;
  }

  /** №7: хянуулах төлөв солих — зөвхөн `from` төлөвөөс (атомар; давхар дарахад нэг л удаа). */
  public async setReview(id: number, from: string[], set: Record<string, unknown>) {
    const ok = await this.dao.setReview(id, from, set);
    if (!ok) throw new HttpException(`Тестийн төлөв ${from.join(' / ')} биш байна.`, HttpStatus.CONFLICT);
    this.cache.del(HOME_KEY);
    return { id, ...set };
  }

  /** №7: нийлүүлэгчийн тест бүрийн урилга, тест өгсөн хүн, төлөгдсөн орлого, ногдох хэсэг (₮). */
  public async supplierStats(supplierId: number) {
    const rows = await this.dao.supplierStats(supplierId);
    const tests = rows.map((r) => ({ ...r, supplierAmount: Math.round((+r.revenue * (+r.supplierShare || 0)) / 100) }));
    const sum = (k: string) => tests.reduce((a, t) => a + +t[k], 0);
    return { tests, total: { invited: sum('invited'), completed: sum('completed'), revenue: sum('revenue'), supplierAmount: sum('supplierAmount') } };
  }

  // ── Нийлүүлэгчийн тооцоо (орлого / зарлага) ─────────────────────────────────
  private async assertSupplier(id: number) {
    const [u] = await this.dao.sql(`SELECT 1 FROM users WHERE id = $1 AND role = $2`, [id, Role.supplier]);
    if (!u) throw new HttpException('Нийлүүлэгч олдсонгүй.', HttpStatus.NOT_FOUND);
  }

  private static month(m: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(m ?? ''))) throw new HttpException('Сар YYYY-MM хэлбэртэй байна.', HttpStatus.BAD_REQUEST);
    return m;
  }

  /** Тухайн сарын тооцоо (хаасан бол хадгалсан дүн, эс бөгөөс одоогийн хувиар урьдчилсан), шилжүүлэг, үлдэгдэл. */
  public async supplierLedger(supplierId: number, month: string) {
    await this.assertSupplier(supplierId);
        const [closed] = await this.dao.sql(
      `SELECT lines, revenue, amount, "closedAt", "closedBy" FROM supplier_month_close WHERE "supplierId" = $1 AND month = $2`,
      [supplierId, AssessmentService.month(month)],
    );
    const lines = closed ? closed.lines : (await this.dao.supplierMonthLines(supplierId, month)).map(lineAmount);
    const [bal] = await this.dao.sql(
      `SELECT (SELECT COALESCE(sum(amount), 0) FROM supplier_month_close WHERE "supplierId" = $1)::bigint AS earned,
              (SELECT COALESCE(sum(amount), 0) FROM supplier_payout WHERE "supplierId" = $1)::bigint AS paid`,
      [supplierId],
    );
    return {
      month,
      closed: closed ? { closedAt: closed.closedAt, closedBy: closed.closedBy } : null,
      lines,
      total: { revenue: lines.reduce((a, l) => a + +l.revenue, 0), amount: lines.reduce((a, l) => a + +l.amount, 0) },
      balance: { earned: +bal.earned, paid: +bal.paid, due: +bal.earned - +bal.paid },
      months: await this.dao.sql(
        `SELECT month, revenue::bigint::float8 AS revenue, amount::bigint::float8 AS amount, "closedAt" FROM supplier_month_close WHERE "supplierId" = $1 ORDER BY month DESC`,
        [supplierId],
      ),
      payouts: await this.dao.sql(
        `SELECT id, amount::float8 AS amount, to_char("paidAt", 'YYYY-MM-DD') AS "paidAt", note, "createdAt" FROM supplier_payout WHERE "supplierId" = $1 ORDER BY "paidAt" DESC, id DESC`,
        [supplierId],
      ),
    };
  }

  /** Сарыг хаана: тест бүрийн борлуулалт × тэр үеийн хувийг хадгална. Дуусаагүй сар, давхар хаалт → татгалзана. */
  public async closeSupplierMonth(supplierId: number, month: string, userId: number) {
    await this.assertSupplier(supplierId);
        const [{ now }] = await this.dao.sql(`SELECT to_char(now() AT TIME ZONE 'Asia/Ulaanbaatar', 'YYYY-MM') AS now`);
    if (AssessmentService.month(month) >= now) throw new HttpException('Зөвхөн дууссан сарыг хаана.', HttpStatus.BAD_REQUEST);
    const lines = (await this.dao.supplierMonthLines(supplierId, month)).map(lineAmount);
    const revenue = lines.reduce((a, l) => a + l.revenue, 0);
    const amount = lines.reduce((a, l) => a + l.amount, 0);
    const done = await this.dao.sql(
      `INSERT INTO supplier_month_close ("supplierId", month, lines, revenue, amount, "closedBy")
       VALUES ($1, $2, $3::jsonb, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING month`,
      [supplierId, month, JSON.stringify(lines), revenue, amount, userId],
    );
    if (!done.length) throw new HttpException(`${month} аль хэдийн хаагдсан.`, HttpStatus.CONFLICT);
    return { month, revenue, amount, lines };
  }

  /** Хаасан сарыг буцааж нээнэ (алдаатай хаасан бол) — дараа нь одоогийн хувиар бодогдоно. */
  public async reopenSupplierMonth(supplierId: number, month: string) {
    const rows = await this.dao.sql(
      `WITH d AS (DELETE FROM supplier_month_close WHERE "supplierId" = $1 AND month = $2 RETURNING month) SELECT month FROM d`,
      [supplierId, AssessmentService.month(month)],
    );
    if (!rows.length) {
      throw new HttpException(
        `${month} хаагдаагүй байна.`,
        HttpStatus.NOT_FOUND,
      );
    }
    return { month };
  }

  public async addSupplierPayout(supplierId: number, body: { amount?: number; paidAt?: string; note?: string }, userId: number) {
    await this.assertSupplier(supplierId);
    const amount = Number(body?.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new HttpException('Дүн 0-ээс их бүхэл тоо байна.', HttpStatus.BAD_REQUEST);
    const paidAt = String(body?.paidAt ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt) || Number.isNaN(Date.parse(paidAt))) {
      throw new HttpException('Огноо YYYY-MM-DD хэлбэртэй байна.', HttpStatus.BAD_REQUEST);
    }
    const [row] = await this.dao.sql(
      `INSERT INTO supplier_payout ("supplierId", amount, "paidAt", note, "createdBy") VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [supplierId, amount, paidAt, String(body?.note ?? '').slice(0, 500) || null, userId],
    );
    return { id: row.id, amount, paidAt };
  }

  /** Буруу бүртгэсэн шилжүүлгийг устгана. */
  public async removeSupplierPayout(id: number) {
    const rows = await this.dao.sql(`WITH d AS (DELETE FROM supplier_payout WHERE id = $1 RETURNING id) SELECT id FROM d`, [id]);
    if (!rows.length) throw new HttpException('Олдсонгүй.', HttpStatus.NOT_FOUND);
    return { id };
  }

  public async supplierList() {
    return this.dao.sql(
      `SELECT id, email, firstname, lastname FROM users WHERE role = $1 ORDER BY id`,
      [Role.supplier],
    );
  }

  public async remove(id: number) {
    const res = await this.dao.deleteOne(id);
    this.cache.del(HOME_KEY);
    return res;
  }

  public async clear() {
    // await this.dao.clear();
    // await this.levelDao.clear();
  }
}

/** Тестийн мөр: ногдох дүн = борлуулалт × хувь (supplierStats-тай ижил бүхэлчлэл). */
function lineAmount(l: { assessmentId: number; name: string; share: number; revenue: string | number }) {
  const revenue = +l.revenue;
  return { assessmentId: +l.assessmentId, name: l.name, share: +l.share, revenue, amount: Math.round((revenue * (+l.share || 0)) / 100) };
}
