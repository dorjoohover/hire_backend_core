import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { DefinitionCacheService } from 'src/base/definition-cache/definition-cache.service';
import { AdminExamDto, CreateExamDto } from './dto/create-exam.dto';
import { ExamDao } from './dao/exam.dao';
import { ExamDetailDao } from './dao/exam.detail.dao';
import { BaseService } from 'src/base/base.service';
import { QuestionService } from '../question/question.service';
import { QuestionCategoryDao } from '../question/dao/question.category.dao';
import { QuestionRuleDao } from '../question/dao/question.rule.dao';
import {
  applyMatchedSkipRules,
  indexPriorAnswers,
} from '../question/skip-rule-match';
import { QuestionRuleAction } from '../question/entities/question.rule.entity';
import { QuestionEntity } from '../question/entities/question.entity';
import { QuestionCategoryEntity } from '../question/entities/question.category.entity';
import { QuestionAnswerEntity } from '../question/entities/question.answer.entity';
import { ExamEntity } from './entities/exam.entity';
import { FormuleService } from '../formule/formule.service';
import { UserAnswerDao } from '../user.answer/user.answer.dao';
import { UserEntity } from '../user/entities/user.entity';
import { Role } from 'src/auth/guards/role/role.enum';
import { AuthService } from 'src/auth/auth.service';
import { CLIENT, ORGANIZATION, ReportType } from 'src/base/constants';
import { UserDao } from '../user/user.dao';
import { ResultDao } from './dao/result.dao';
import { ResultDetailDto } from './dto/result.dto';
import { TransactionDao } from '../payment/dao/transaction.dao';
import { UserServiceDao } from '../user.service/user.service.dao';
import { UpdateDateDto } from '../user.service/dto/update-user.service.dto';
import { FileService } from 'src/file.service';
import { ReportService } from '../report/report.service';
import { PaginationDto } from 'src/base/decorator/pagination';
import { performance } from 'perf_hooks';
import * as QRCode from 'qrcode';
import { generateQrWithLogo } from 'src/utils/qr.util';
import {
  canNavigateTo,
  nextCategoryStart,
  pickResumeIndex,
  resolveCompletedCategories,
} from './exam-resume';
import { effectiveShowResult } from '../user.service/show-result';

@Injectable()
export class ExamService extends BaseService {
  constructor(
    private dao: ExamDao,
    private detailDao: ExamDetailDao,
    private questionService: QuestionService,
    @Inject(forwardRef(() => AuthService)) private authService: AuthService,
    @Inject(forwardRef(() => UserAnswerDao)) private userAnswer: UserAnswerDao,
    private userDao: UserDao,
    private resultDao: ResultDao,
    private transactionDao: TransactionDao,
    @Inject(forwardRef(() => UserServiceDao))
    private userServiceDao: UserServiceDao,
    private questionCategoryDao: QuestionCategoryDao,
    private questionRuleDao: QuestionRuleDao,
    // v1.3.0: тодорхойлолтын кэш (global); тестэд байхгүй байж болно.
    @Optional() private defCache?: DefinitionCacheService,
  ) {
    super();
  }

  public async getPdf(id: number | string, role?: number) {
    const res = await this.dao.findByCode(id);
    if (!res?.visible && role == Role.client) {
      throw new HttpException(
        'Байгууллагын зүгээс үр дүнг нууцалсан байна.',
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
    // const result = await this.resultDao.findOne(id);
    // const doc = await this.pdfService.createPdfInOneFile(result, res);
    // const resStream = new PassThrough();
    // doc.pipe(resStream);
    // // doc.end();
    // this.fileService.processMultipleImages(
    //   [],
    //   resStream,
    //   `report-${id}.pdf`,
    //   'application/pdf',
    // );
    // return doc;
  }

  /**
   * Public/QR урсгалаар тест өгсөн шалгуулагч тестээ дуусгасны дараа хуудсаа
   * refresh хийх, эсвэл тайлангийн линкээ дахин нээхэд өөрийн эрхээ (session)
   * сэргээж, тайлангаа харах боломжтой байх зорилготой READ-ONLY endpoint.
   *
   * Асуудал (production): `updateByCode` нь `userEndDate != null` үед
   * 'Эрх дууссан байна.' гэж throw хийдэг ба энэ шалгуур нь forceLogin
   * хийхээс ӨМНӨ ажилладаг. Front тал нь `/exam/:code` руу орох бүрдээ
   * эхлээд signOut() хийчихээд дараа нь token авахаар оролддог тул, тест
   * дуусгасан хэрэглэгч refresh хийхэд:
   *   1) session нь устана,
   *   2) шинэ token хэзээ ч олгогдохгүй,
   *   3) улмаар /me, /api/report/:code, PDF аль нь ч нээгдэхгүй
   * болж "буцаж орж чадахгүй" гацаанд ордог байсан.
   *
   * Энэ endpoint нь тестийн төлөв ямар ч байсан (дууссан эсэхээс үл
   * хамааран) forceLogin-оор token олгоно — forceLogin нь idempotent тул
   * давхар хэрэглэгч үүсгэхгүй.
   */
  public async getExamAccess(code: string) {
    const res = await this.dao.findByCode(code);
    if (!res) throw new HttpException('Олдсонгүй.', HttpStatus.NOT_FOUND);

    const finished = res.userEndDate != null;
    const started = res.userStartDate != null;

    // Тестийн хугацаа дууссан эсэх (эрхийн шалгуур биш, зөвхөн мэдээлэл).
    const expired =
      res.endDate != null && res.startDate != null && res.endDate < new Date();

    let token: string | null = null;
    const loginEmail =
      (
        res.email || (res.phone ? `${res.phone}@hire.mn` : null)
      )?.toLowerCase() ?? null;

    if (loginEmail && (res.lastname || res.firstname)) {
      try {
        const auth = await this.authService.forceLogin(
          loginEmail,
          res.phone,
          res.lastname ?? '',
          res.firstname ?? '',
        );
        if (!res.user) {
          await this.dao.update(res.code, { user: auth.user });
        }
        token = auth.token;
      } catch (error) {
        // Token олгож чадахгүй байсан ч access мэдээллийг буцаана — front
        // тал нь дор хаяж "тест дууссан" төлвийг зөв харуулна.
        console.error(
          '❌ getExamAccess forceLogin алдаа:',
          (error as any)?.message,
        );
      }
    }

    const result = await this.resultDao.findOne(code);

    return {
      code: res.code,
      finished,
      started,
      expired,
      visible: res.visible ?? true,
      hasResult: result != null,
      assessment: res.assessment
        ? {
            id: res.assessment.id,
            name: res.assessment.name,
            // №6: service (QR) бүрийн тохиргоо assessment-ийн default-оос давуу.
            showResultOnComplete: effectiveShowResult(res.service, res.assessment),
          }
        : null,
      token,
    };
  }

  public checkExam = async (code: string) => {
    // Parameterized query — өмнө нь code-ийг шууд string interpolation хийдэг
    // байсан нь SQL injection эрсдэлтэй байв.
    const res = await this.dao.getVisibleByCode(code);
    return res?.visible;
  };

  // Байгууллага нэг хэрэглэгчид зориулж тест (code) үүсгээд, тэр code-оор QR
  // үүсгэнэ. Клиент QR уншаад и-мэйлгүйгээр тест өгөх боломжтой.
  public async generateQr(code: string) {
    const exam = await this.dao.findByCode(code);
    if (!exam) {
      throw new HttpException('Тест олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    const base = process.env.WEB ?? 'https://hire.mn';
    const url = `${base.replace(/\/$/, '')}/exam/${code}`;
    const qr = await generateQrWithLogo(url);
    return { code, url, qr };
  }
  // public endExam = async (code: string) => {
  //   await this.dao.endExam(code);
  //   console.log('start', code);
  //   await this.report.createReport({ code });
  // };
  public async create(createExamDto: CreateExamDto, user?: UserEntity) {
    const created = createExamDto.created ?? Math.round(Math.random() * 100);
    const code = Number(
      BigInt(
        `${Math.round(Math.random() * created * 100)}${Math.round(Date.now() * Math.random())}`,
      ),
    ).toString();
    console.log('exam dto', createExamDto);
    await this.dao.create({ ...createExamDto, code: code }, user);
    const service = await this.userServiceDao.findOne(createExamDto.service);
    await this.transactionDao.create(
      {
        price: service.price,
        count: -service.count,
        service: service.id,
        assessment: service.assessment.id,
        user: service.user.id,
      },
      0,
    );
    return code;
  }

  // ── Studio: admin эрхээр туршилтын шалгалт ──────────────────────────────────
  // Тоонд орохгүй (service-гүй, isPreview), тайлан хадгалахгүй (createReport дуудагдахгүй —
  // user.answer.service), Studio-д studioPreviewReport-оор шууд PDF гаргаад устгана.
  public async createStudioPreview(assessmentId: number, user: UserEntity) {
    if (!assessmentId) throw new HttpException('assessmentId шаардлагатай.', HttpStatus.BAD_REQUEST);
    const rows = await this.dao.query(`SELECT id, name FROM assessment WHERE id = $1`, [assessmentId]);
    const assessment = rows[0];
    if (!assessment) throw new HttpException('Тест олдсонгүй.', HttpStatus.NOT_FOUND);
    // Хаагдаагүй үлдсэн хуучин туршилтуудыг цэвэрлэнэ.
    for (const c of await this.dao.stalePreviewCodes().catch(() => [] as string[])) {
      await this.dao.deletePreviewByCode(c).catch(() => undefined);
    }
    const code = Number(
      BigInt(`${Math.round(Math.random() * 10000)}${Math.round(Date.now() * Math.random())}`),
    ).toString();
    await this.dao.createPreview({ id: Number(assessment.id), name: assessment.name }, user, code);
    const base = process.env.WEB ?? 'https://hire.mn';
    return { code, url: `${base.replace(/\/$/, '')}/exam/${code}` };
  }

  public async studioPreviewStatus(code: string) {
    const rows = await this.dao.query(
      `SELECT "userEndDate", "isPreview" FROM exam WHERE code = $1 LIMIT 1`,
      [String(code)],
    );
    const r = rows[0];
    if (!r || !r.isPreview) throw new HttpException('Туршилтын шалгалт олдсонгүй.', HttpStatus.NOT_FOUND);
    return { code, finished: r.userEndDate != null };
  }

  public async deleteStudioPreview(code: string) {
    const deleted = await this.dao.deletePreviewByCode(code);
    return { deleted };
  }

  // onoo bujaats ywuulah

  public async count() {
    return await this.dao.count();
  }

  public async updateExamByCode(
    code: string,
    dto: {
      email: string;
      firstname: string;
      lastname: string;
      phone: string;
      visible: boolean;
    },
  ) {
    await this.dao.update(code, dto);
  }

  async getExamInfoByCode(code: string, user?: UserEntity) {
    const result = await this.resultDao.findOne(code);

    if (!result) {
      throw new HttpException(
        'Шалгалтын хариу олдсонгүй.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const exam = await this.dao.findByCode(code);

    // if (!user) {
    //   throw new HttpException(
    //     'Хэрэглэгч нэвтрэх шаардлагатай.',
    //     HttpStatus.FORBIDDEN,
    //   );
    // }
    if (!exam) {
      throw new HttpException('Үр дүн олдсонгүй.', HttpStatus.BAD_REQUEST);
    }

    if (!exam.visible && user?.role == CLIENT) {
      throw new HttpException(
        'Байгууллагын зүгээс үр дүнг нууцалсан байна.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (user && user.role == CLIENT && exam.user?.id && user?.id != exam.user?.id) {
      // Public QR-аар тест өгсөн хэрэглэгч email/phone-оор тааралдах эсэхийг шалгана
      const matchesByEmail =
        exam.email && user.email && exam.email.toLowerCase() === user.email.toLowerCase();
      const matchesByPhone =
        exam.phone && user.phone && exam.phone === user.phone;
      console.warn('[PDF ACCESS] mismatch', {
        examCode: exam.code,
        examUserId: exam.user?.id,
        requestUserId: user?.id,
        requestUserEmail: user?.email,
        examEmail: exam.email,
        examPhone: exam.phone,
        matchesByEmail,
        matchesByPhone,
      });
      if (!matchesByEmail && !matchesByPhone) {
        throw new HttpException(
          'Тайлан харах эрхгүй байна.',
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    if (
      user &&
      user.role === ORGANIZATION &&
      exam.service?.user?.id &&
      exam?.service?.user?.id != user?.id
    ) {
      throw new HttpException(
        'Тайлан харах эрхгүй байна.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const isInvited = exam.email != null && exam.user == null;

    const orgName = exam.service?.user?.organizationName ?? null;

    const icons = exam.assessment?.icons ?? null;

    return {
      assessmentName: exam.assessmentName,
      assessment: exam.assessment,
      firstname: exam.firstname,
      lastname: exam.lastname,
      createdAt: result.createdAt,
      type: result.type,
      result: result.result,
      total: result.total,
      point: result.point,
      value: result.value,
      isInvited,
      orgName,
      icons,
    };
  }

  // category questioncount der asuudaltai bga
  public async updateByCode(
    code: string,
    con: boolean,
    category?: number,
    /**
     * Бүлэг хооронд шилжих үед client одоогийн бүлгээ (`from`) ба түүний заавал бөглөх асуултууд
     * бүгд бөглөгдсөн эсэхийг (`complete`) илгээнэ. `from` өгөгдөөгүй (хуучин client) бол
     * шилжилтийг шалгахгүй — хуучин үйлдэл.
     */
    nav: { from?: number; complete?: boolean } = {},
  ) {
    const startAll = performance.now();
    try {
      console.time('⏱ dao.findByCode');
      const res = await this.dao.findByCode(code);
      console.timeEnd('⏱ dao.findByCode');

      if (!res) throw new HttpException('Олдсонгүй.', HttpStatus.NOT_FOUND);
      if (res.endDate && res.startDate && res.endDate < new Date())
        throw new HttpException(
          'Хугацаа дууссан байна.',
          HttpStatus.BAD_REQUEST,
        );
      if (res.userEndDate != null)
        throw new HttpException('Эрх дууссан байна.', HttpStatus.BAD_REQUEST);

      let categoryIndex = 0;
      let token = null;

      // -1 => тестийг хаах
      if (category == -1) {
        console.time('⏱ dao.update (userEndDate)');
        await this.dao.update(res.id, {
          ...res,
          userEndDate: new Date(),
        });
        console.timeEnd('⏱ dao.update (userEndDate)');

        console.log(
          `🎯 updateByCode нийт хугацаа: ${(
            performance.now() - startAll
          ).toFixed(2)} ms`,
        );
        return;
      }

      const shuffle = res.assessment.questionShuffle;
      const answerShuffle = res.assessment.answerShuffle;

      let prevQuestions: number[] = [];
      let allCategories: number[] = [];

      console.time('⏱ questionCategoryDao.findByAssessment');
      const categoriesByAssessment =
        await this.questionCategoryDao.findByAssessment(res.assessment.id);
      console.timeEnd('⏱ questionCategoryDao.findByAssessment');

      const categories = categoriesByAssessment.map((c) => {
        const { questions, ...body } = c;
        return { ...body };
      });

      allCategories = categories.map((cate) => cate.id);
      console.log('📌 allCategories:', allCategories);

      // Бөглөгдсөн хэсгүүд (нэг query) — resume-д ч, хариултын allCategories-д ч хэрэглэнэ.
      console.time('⏱ check userAnswer by categories');
      const answeredSet = new Set(
        await this.userAnswer.findAnsweredCategoryIds(res.code),
      );
      console.timeEnd('⏱ check userAnswer by categories');

      // Заавал асуултаа бөглөсөн бүлгүүд + энэ хүсэлтээр ирсэн одоогийн бүлгийн төлөв.
      const orderedCategoryIds = [...allCategories];
      const { completed: completedSet, changed: completedChanged } =
        resolveCompletedCategories(
          res.completedCategories,
          answeredSet,
          orderedCategoryIds,
          nav.from,
          nav.complete,
        );
      if (completedChanged) {
        await this.dao.setCompletedCategories(res.id, [...completedSet]);
      }
      // Алгасаж шилжих хориотой: очих бүлгийн өмнөх бүлгүүдийн заавал асуулт бөглөгдөөгүй бол
      // татгалзана (1→3 ✗; 3→1 ✓ (1, 2 бөглөгдсөн); 1-3 бөглөгдсөн бол 1→4 ✓).
      if (
        category !== undefined &&
        nav.from != null &&
        !canNavigateTo(orderedCategoryIds, completedSet, category, nav.from)
      ) {
        // Одоогийн бүлгийг бөглөвөл болох байсан уу → "Энэ хэсгийн", үгүй бол өмнөх бүлгүүд дутуу.
        const onlyCurrentMissing = canNavigateTo(
          orderedCategoryIds,
          new Set([...completedSet, Number(nav.from)]),
          category,
          nav.from,
        );
        throw new HttpException(
          onlyCurrentMissing
            ? 'Энэ хэсгийн заавал бөглөх асуултуудад хариулсны дараа шилжинэ үү.'
            : 'Өмнөх хэсгүүдийн заавал бөглөх асуултуудад хариулсны дараа шилжинэ үү.',
          HttpStatus.BAD_REQUEST,
        );
      }

      // №3: category заагаагүй (нээх / reload / дундаас орох) үед ХАРИУЛААГҮЙ ЭХНИЙ хэсгээс үргэлжилнэ.
      // Өмнө нь `con` салбар индексийг тооцоод ашигладаггүй (dead code) → үргэлж 1-р хэсгээс эхэлдэг байв.
      // (`con` нь URL param-аас "true"/"false" string ирдэг тул үнэн хэрэгтээ үргэлж truthy байсан;
      // одоо `category === undefined`-ээр тодорхойлно, `con` нь зөвхөн хуучин клиентэд зориулсан.)
      let currentCategory: number | undefined;
      if (category !== undefined) {
        currentCategory = category;
      } else {
        // Бөглөж дуусаагүй эхний бүлэг (хариулттай ч заавал асуулт дутуу бүлгийг алгасахгүй).
        currentCategory = allCategories[pickResumeIndex(allCategories, completedSet)];
      }
      categoryIndex = allCategories.indexOf(currentCategory);
      allCategories =
        categoryIndex !== -1
          ? allCategories.slice(categoryIndex)
          : allCategories;

      const now = new Date();
      let userStart: Date = res.userStartDate;

      if (res.userStartDate == null && category === undefined) {
        const date = now;
        userStart = date;

        console.time('⏱ dao.update (userStartDate)');
        await this.dao.update(res.id, {
          ...res,
          userStartDate: date,
        });
        console.timeEnd('⏱ dao.update (userStartDate)');
      }

      // Public/QR шалгалтын хувьд нэвтрэх token-ийг зөвхөн ЭХНИЙ start дуудлагад
      // биш, category === undefined (start/resume) дуудлага бүрд дахин олгоно.
      // Учир нь эхний оролдлого session бэхжихээс өмнө тасалдвал (сүлжээ тасрах,
      // reload гэх мэт) userStartDate аль хэдийн бичигдчихсэн байдаг тул хуучин
      // логикоор token хэзээ ч дахин олгогдохгүй, хэрэглэгч мөнхөд нэвтэрч
      // чадахгүй үлддэг байсан. forceLogin idempotent (байгаа хэрэглэгчийг зүгээр
      // дахин авна) тул давхар дуудахад аюулгүй.
      if (category === undefined) {
        // Lowercase хийж өгснөөр QR-ээр бичсэн и-мэйлийн casing өөр ч
        // (жишээ нь "John@Gmail.com" vs "john@gmail.com") forceLogin дотоod
        // getUser (мөн lowercase хайдаг) зөв тааруулж, ӨМНӨ БҮРТГЭЛТЭЙ
        // хэрэглэгчийн дээр л token үүсгэнэ — шинэ давхар хэрэглэгч
        // үүсгэхгүй.
        const loginEmail = (
          res.email || (res.phone ? `${res.phone}@hire.mn` : null)
        )?.toLowerCase() ?? null;
        if (loginEmail && (res.lastname || res.firstname)) {
          console.time('⏱ authService.forceLogin');
          const user = await this.authService.forceLogin(
            loginEmail,
            res.phone,
            res.lastname ?? '',
            res.firstname ?? '',
          );
          console.timeEnd('⏱ authService.forceLogin');

          if (!res.user) {
            console.time('⏱ dao.update (attach user)');
            await this.dao.update(res.id, {
              ...res,
              user: user.user,
            });
            console.timeEnd('⏱ dao.update (attach user)');
          }

          token = user.token;
        }
      }

      if (currentCategory) {
        if (allCategories.length == 0) {
          console.time('⏱ questionCategoryDao.findByAssessment (fallback)');
          allCategories = (
            await this.questionCategoryDao.findByAssessment(
              res.assessment.id,
              currentCategory,
            )
          ).map((a) => a.id);
          console.timeEnd('⏱ questionCategoryDao.findByAssessment (fallback)');
        }

        console.time('⏱ getQuestions');
        const result = await this.getQuestions(
          shuffle,
          currentCategory,
          answerShuffle,
          prevQuestions,
          res.code,
        );
        console.timeEnd('⏱ getQuestions');

        console.time('⏱ createDetail');
        await this.createDetail(
          result.questions,
          res.id,
          result.category,
          res.service?.id ?? null,
        );
        console.timeEnd('⏱ createDetail');

        // №3: хэсгийн хугацааны серверийн эхлэл. Хэрэглэгч хэсэг рүү ШИЛЖСЭН (category заасан) бол шинэ;
        // reload / дундаас орсон (category === undefined) бол ижил хэсэгт хуучин цаг хэвээр.
        const catStart = nextCategoryStart(
          res,
          result.category.id,
          category !== undefined,
          now,
        );
        if (catStart.changed) {
          await this.dao.setCategoryStart(
            res.id,
            result.category.id,
            catStart.startedAt,
          );
        }

        console.log(
          `🎯 updateByCode нийт хугацаа: ${(
            performance.now() - startAll
          ).toFixed(2)} ms`,
        );

        // Бүх хэсгийн жагсаалт болон бөглөгдсөн төлөв (D#4 буцаж очих UI-д
        // хэрэгтэй). categories: дараа үлдсэн id-уудыг хадгална (хуучин үйлдэл).
        const allCategoriesDetailed = categoriesByAssessment.map((c) => ({
          id: c.id,
          name: c.name,
          orderNumber: c.orderNumber,
          answered: answeredSet.has(c.id),
          completed: completedSet.has(c.id),
        }));

        return {
          questions: result.questions,
          category: result.category,
          categories: allCategories.slice(1),
          allCategories: allCategoriesDetailed,
          rules: (result as any).rules ?? [],
          // №6: `showResultOnComplete`-ыг service-ийн тохиргоогоор (эсвэл assessment default) тодорхойлно.
          assessment: {
            ...res.assessment,
            showResultOnComplete: effectiveShowResult(res.service, res.assessment),
          },
          visible: res.visible,
          token,
          // №3: цагийг СЕРВЕРЭЭС — клиент өөрийн цагийн зөрүүг (serverNow − Date.now()) тооцож үлдсэн
          // хугацааг бодно. `examStartedAt` = нийт (assessment) timer-ийн эхлэл, `categoryStartedAt` = хэсгийн.
          serverNow: now.toISOString(),
          examStartedAt: (userStart ?? now).toISOString(),
          categoryStartedAt: catStart.startedAt.toISOString(),
        };
      }
    } catch (error) {
      console.error('❌ updateByCode алдаа:', error);
      throw error;
    }
  }
  createDetail = async (
    questions: {
      question: QuestionEntity;
      answers: QuestionAnswerEntity[];
    }[],
    exam: number,
    category: QuestionCategoryEntity,
    service: number,
  ) => {
    // №3: нэг INSERT, байгааг алгасна (нээлт бүрд давхардахгүй).
    return this.detailDao.createManyIfAbsent(
      questions.map((question) => ({
        exam: exam,
        question: question.question.id,
        questionCategory: category.id,
        questionCategoryName: category.name,
        service: service,
      })),
    );
  };
  public async getQuestions(
    shuffle: boolean,
    id: number,
    answerShuffle: boolean,
    questions: number[] = [],
    code?: string,
  ) {
    const category: any = this.defCache
      ? await this.defCache.getOrLoad('qcatone', id, () => this.questionCategoryDao.findOne(id))
      : await this.questionCategoryDao.findOne(id);
    let q = await this.questionService.findForExam(
      category.questionCount,
      shuffle,
      id,
      answerShuffle,
      questions,
      // №3: exam code-оор тогтвортой shuffle — reload-д асуулт / хариултын дараалал өөрчлөгдөхгүй.
      code ? String(code) : undefined,
    );

    // Нөхцөлт алгасах (branching) дүрмийг хэрэглэнэ.
    // Server тал: өмнө илгээсэн хариултад тулгуурлан хэсэг хооронд асуулт шүүх.
    // Client тал: тухайн хуудсан дотор (live skip) ашиглах rules-ийг буцаана.
    let rules: any[] = [];
    if (code) {
      const allIds = q
        .map((x) => Number(x.question?.id))
        .filter(Boolean) as number[];
      if (allIds.length) {
        const fetchedRules =
          await this.questionRuleDao.findByTargetQuestionIds(allIds);
        if (fetchedRules.length) {
          const pageIds = new Set(allIds);
          const skipRules = fetchedRules.filter(
            (r) => r.action === QuestionRuleAction.SKIP,
          );
          // Нөхцөл асуулт нь ӨМНӨХ хэсэгт (энэ хуудсанд биш) байгаа дүрмүүдийг серверт
          // хэрэглэнэ: асуултыг бүхэлд нь, эсвэл MATRIX-ийн мөрийг (targetAnswerId) хасна.
          // Энэ хуудсан дахь нөхцөлийг client live-аар (rules) шийднэ — хэсэг рүү буцаж
          // орж хариултаа өөрчилбөл нуугдсан асуулт / мөр эргэж гарч ирэх ёстой.
          const priorRules = skipRules.filter(
            (r) => !pageIds.has(Number(r.dependsOnQuestionId)),
          );
          if (priorRules.length) {
            const prior = await this.userAnswer.findExistingByCode(code);
            // SINGLE / MULTIPLE (answerId), MATRIX (мөр + нүд) — skip-rule-match.ts
            q = applyMatchedSkipRules(q, priorRules, indexPriorAnswers(prior));
          }
          // Зөвхөн энэ хуудсанд live skip хэрэглэгдэх дүрмүүдийг л буцаана
          // (target ба depends хоёулаа одоо харагдах асуултуудын дотор).
          const remainingIds = new Set(
            q.map((x) => Number(x.question?.id)),
          );
          rules = skipRules
            .filter(
              (r) =>
                remainingIds.has(Number(r.targetQuestionId)) &&
                remainingIds.has(Number(r.dependsOnQuestionId)),
            )
            .map((r) => ({
              id: r.id,
              targetQuestionId: Number(r.targetQuestionId),
              dependsOnQuestionId: Number(r.dependsOnQuestionId),
              dependsOnAnswerId:
                r.dependsOnAnswerId != null
                  ? Number(r.dependsOnAnswerId)
                  : null,
              dependsOnMatrixId:
                r.dependsOnMatrixId != null
                  ? Number(r.dependsOnMatrixId)
                  : null,
              // MATRIX мөр хасах дүрэм (null = бүтэн асуулт)
              targetAnswerId:
                r.targetAnswerId != null ? Number(r.targetAnswerId) : null,
              action: r.action,
            }));
        }
      }
    }

    return {
      questions: q,
      category: category,
      rules,
    };
  }

  public async findExamByService(service: number) {
    return await this.dao.findByService(service);
  }
  public async updateDate(code: string, dto: UpdateDateDto, owner?: number) {
    if (isNaN(new Date(dto?.endDate).getTime()))
      throw new HttpException('Сунгах огноо буруу байна.', HttpStatus.BAD_REQUEST);
    if (!(await this.dao.updateDate(code, dto, owner)))
      throw new HttpException('Шалгалт олдсонгүй эсвэл танд хамаарахгүй.', HttpStatus.NOT_FOUND);
  }
  public async findByUser(serviceId: number[], email: string) {
    let res = await this.dao.findByUser(serviceId, email, 0);
    const formatted = [];
    for (const r of res) {
      const { assessment, ...body } = r;
      formatted.push({ ...body, totalPoint: assessment.totalPoint });
    }
    return formatted;
  }
  public async findByCode(code: string | string) {
    return await this.dao.findByCode(code);
  }
  public async rawAnswersCsv(assessment: number) {
    const csv = await this.dao.rawAnswersCsv(assessment);
    if (!csv) throw new HttpException('Энэ тестэд хариулт олдсонгүй.', HttpStatus.NOT_FOUND);
    return csv;
  }

  /** Байгууллагын өөрийн оролцогчдын нэгтгэл — зөвхөн owner-ийн худалдан авалтаар (statistics.ts). */
  public statistics(assessment: number, owner: number) {
    return this.dao.statistics(assessment, owner);
  }

  public async findByAdmin(pg: PaginationDto) {
    let [res, count] = await this.dao.findByAdmin(pg);
    res = await Promise.all(
      res.map(async (r) => {
        let us = r.user;
        console.log(r.code, r.user?.email, r.email);
        if (r.email != null && us == null)
          us = await this.userDao.getByEmail(r.email);
        const result = await this.resultDao.findOne(r.code);
        return {
          ...r,
          user: us,
          buyer: r.service?.user,
          result,
        };
      }),
    );
    return {
      data: res,
      total: count,
    };
  }

  public async findAllNew(
    page: number,
    limit: number,
    filters: {
      assessment?: number;
      buyer?: number;
      email?: string;
      examstatus?: number;
      startDate?: string;
      endDate?: string;
    },
    sortBy:
      | 'createdAt'
      | 'userStartDate'
      | 'userEndDate'
      | 'startDate'
      | 'endDate'
      | 'email'
      | 'firstname'
      | 'lastname'
      | 'code'
      | 'visible'
      | 'assessmentName'
      | 'buyerOrganizationName'
      | 'examstatus' = 'createdAt',
    sortDir: 'ASC' | 'DESC' = 'DESC',
  ) {
    const { items, total, assessments, buyers, counts } =
      await this.dao.findAllNew(page, limit, filters, sortBy, sortDir);

    return {
      data: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      meta: {
        assessments,
        buyers,
        counts,
      },
    };
  }

  async deleteResult(code: string) {
    await this.resultDao.delete(code);
  }
}
