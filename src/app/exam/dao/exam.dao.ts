import { Injectable } from '@nestjs/common';
import { assessmentStatistics } from '../statistics';
import {
  Between,
  DataSource,
  In,
  IsNull,
  Like,
  Not,
  Raw,
  Repository,
} from 'typeorm';
import { ExamEntity } from '../entities/exam.entity';
import { AdminExamDto, CreateExamDto } from '../dto/create-exam.dto';
import { UserEntity } from 'src/app/user/entities/user.entity';
import { UpdateDateDto } from 'src/app/user.service/dto/update-user.service.dto';
import { AssessmentDao } from 'src/app/assessment/dao/assessment.dao';
import { ReportService } from 'src/app/report/report.service';
import { PaginationDto } from 'src/base/decorator/pagination';
import { REPORT_VIEW_GRACE_MINUTES } from 'src/base/constants';
import { decidePublicReuse, PUBLIC_OPEN_REUSE_DAYS } from '../exam-resume';

const RAW_ANSWERS_SQL = `
WITH sa AS (SELECT "questionId" AS qid, count(DISTINCT point) > 1 AS scored, count(*) AS n_opts FROM "questionAnswer" GROUP BY 1),
sm AS (SELECT "questionId" AS qid, count(DISTINCT point) > 1 AS scored FROM "questionAnswerMatrix" GROUP BY 1),
a AS (
  SELECT e.id AS exam_id, qc."orderNumber" AS c_ord, q."orderNumber" AS q_ord, q.id AS q_id,
         (qm.id IS NOT NULL OR (q.type IN (50, 70) AND qa.id IS NOT NULL AND sa.n_opts > 1)) AS split,
         qa.id AS qa_id, qa."orderNumber" AS qa_ord, q.name AS q_name, qa.value AS qa_value,
         CASE
           WHEN qm.id IS NOT NULL THEN CASE WHEN sm.scored THEN trim_scale(qm.point)::text ELSE pg_temp.clean(qm.value) END
           WHEN q.type IN (50, 70, 80) THEN COALESCE(trim_scale(
                  CASE WHEN qa.reverse AND COALESCE(qc.is_calculated, true)
                       THEN COALESCE(q."maxValue", 0) + COALESCE(q."minValue", 0) - CASE WHEN qa.negative THEN -ua.point ELSE ua.point END
                       ELSE CASE WHEN qa.negative THEN -ua.point ELSE ua.point END END)::text, NULLIF(pg_temp.clean(ua.value), ''))
           WHEN qa.id IS NOT NULL THEN CASE WHEN sa.scored THEN trim_scale(qa.point)::text ELSE pg_temp.clean(qa.value) END
           ELSE COALESCE(NULLIF(pg_temp.clean(ua.value), ''), trim_scale(ua.point)::text)
         END AS v,
         ua.id AS ua_id,
         COALESCE(NULLIF(e.email, ''), u.email) AS email,
         COALESCE(NULLIF(e.firstname, ''), u.firstname) AS ner,
         COALESCE(NULLIF(e.lastname, ''), u.lastname) AS ovog,
         COALESCE(NULLIF(e.phone, ''), u.phone) AS utas
  FROM exam e
  JOIN "userAnswer" ua ON ua."examId" = e.id
  JOIN question q ON q.id = ua."questionId"
  LEFT JOIN "questionCategory" qc ON qc.id = q."categoryId"
  LEFT JOIN "questionAnswer" qa ON qa.id = ua."answerId"
  LEFT JOIN "questionAnswerMatrix" qm ON qm.id = ua."matrixId"
  LEFT JOIN sa ON sa.qid = q.id
  LEFT JOIN sm ON sm.qid = q.id
  LEFT JOIN users u ON u.id = e."userId"
  WHERE e."assessmentId" = $1 AND NOT COALESCE(e."isPreview", false) AND e."deletedAt" IS NULL
),
k AS (
  SELECT *, CASE WHEN split THEN qa_id END AS row_id, CASE WHEN split THEN qa_ord END AS row_ord,
         CASE WHEN split THEN COALESCE(NULLIF(pg_temp.clean(qa_value), ''), pg_temp.clean(q_name)) ELSE pg_temp.clean(q_name) END AS asuult
  FROM a
),
cols AS (
  SELECT q_id, row_id,
         dense_rank() OVER (ORDER BY c_ord NULLS LAST, q_ord, q_id)
           || COALESCE('.' || CASE WHEN row_id IS NOT NULL THEN row_number() OVER (PARTITION BY q_id, row_id IS NULL ORDER BY row_ord NULLS FIRST, row_id) END, '')
           || '. ' || asuult AS asuult,
         row_number() OVER (ORDER BY c_ord NULLS LAST, q_ord, q_id, row_ord NULLS FIRST, row_id) AS n
  FROM (SELECT DISTINCT ON (q_id, row_id) c_ord, q_ord, q_id, row_id, row_ord, asuult FROM k ORDER BY q_id, row_id) d
),
ans AS (SELECT exam_id, q_id, row_id, string_agg(v, '; ' ORDER BY qa_ord NULLS FIRST, ua_id) AS v FROM k GROUP BY 1, 2, 3),
people AS (SELECT exam_id, max(email) AS email, max(ner) AS ner, max(ovog) AS ovog, max(utas) AS utas FROM k GROUP BY 1)
SELECT line FROM (
  SELECT 0 AS o, 0 AS exam_id, 'email,ner,ovog,dugaar,' || string_agg(pg_temp.c(asuult), ',' ORDER BY n) AS line FROM cols
  UNION ALL
  SELECT 1, p.exam_id,
         concat_ws(',', pg_temp.c(p.email), pg_temp.c(p.ner), pg_temp.c(p.ovog), pg_temp.c(p.utas)) || ',' ||
         string_agg(pg_temp.c(ans.v), ',' ORDER BY c.n)
  FROM people p CROSS JOIN cols c
  LEFT JOIN ans ON ans.exam_id = p.exam_id AND ans.q_id = c.q_id AND ans.row_id IS NOT DISTINCT FROM c.row_id
  GROUP BY p.exam_id, p.email, p.ner, p.ovog, p.utas
) t ORDER BY o, exam_id`;

@Injectable()
export class ExamDao {
  private db: Repository<ExamEntity>;
  constructor(
    private dataSource: DataSource,
    private assessmentDao: AssessmentDao,
  ) {
    this.db = this.dataSource.getRepository(ExamEntity);
  }

  statistics = (assessment: number, owner: number) =>
    assessmentStatistics(this.dataSource, assessment, { owner });

  create = async (dto: CreateExamDto, user?: UserEntity) => {
    const res = this.db.create({
      ...dto,
      service: {
        id: dto.service,
      },
      firstname: user ? user.firstname : null,
      lastname: user ? user.lastname : null,
      email: user ? user.email : null,
      phone: user ? user.phone : null,
      assessmentName: dto.assessment.name,
      assessment: { id: dto.assessment.id },
      user: user
        ? {
            id: user?.id,
          }
        : null,
    });
    await this.db.save(res);
    return res.id;
  };

  update = async (code: string | number, dto: any) => {
    const res = await this.db.findOne({ where: { code: `${code}` } });
    if (dto.user) {
      await this.db.save({
        ...res,
        ...dto,
        user: {
          id: dto.user.id,
        },
      });
    } else {
      await this.db.save({ ...res, ...dto });
    }
  };

  count = async () => {
    return await this.db.count();
  };

  /** owner = байгууллагын id (зөвхөн өөрийн service-ийн exam); undefined = admin / систем. → өөрчлөгдсөн мөрийн тоо. */
  updateDate = async (code: string, dto: UpdateDateDto, owner?: number) => {
    const date = new Date(dto.endDate);
    // 8 tsagiin
    date.setHours(date.getHours() - 8);
    const qb = this.db.createQueryBuilder().update().set({ endDate: date }).where('code = :code', { code });
    if (owner != null)
      qb.andWhere('"serviceId" IN (SELECT id FROM "userService" WHERE "userId" = :owner)', { owner });
    return (await qb.execute()).affected ?? 0;
  };

  /** Service-ийн дуусгаагүй exam-уудыг date хүртэл сунгана (хугацаагүй, эсвэл илүү урт хугацаатайг хөндөхгүй). */
  extendByService = async (service: number, date: Date) =>
    (
      await this.db
        .createQueryBuilder()
        .update()
        .set({ endDate: date })
        .where('"serviceId" = :service AND "userEndDate" IS NULL AND "endDate" < :date', { service, date })
        .execute()
    ).affected ?? 0;

  updateByCode = async (
    code: string,
    dto: { email: string; lastname: string; firstname: string; phone: string },
  ) => {
    const { email, lastname, firstname, phone } = dto;
    const res = await this.db.findOne({ where: { code: code } });
    await this.db.save({ ...res, email, lastname, firstname, phone });
  };
  updateByCodeJob = async (code: string, job: string) => {
    const res = await this.db.findOne({ where: { code: code } });
    await this.db.save({ ...res, job });
  };

  /**
   * Тайлангийн үзсэн тоог атомаар нэмэгдүүлнэ (monetization: үнэгүй харалт).
   * `findOne` + `save` биш SQL UPDATE ашиглаж байгаа нь зэрэгцээ хүсэлт
   * дээр тоолуур алдагдахаас сэргийлнэ.
   */
  incrementReportView = async (
    code: string,
    graceMinutes = REPORT_VIEW_GRACE_MINUTES,
  ) => {
    // Санамсаргүй refresh нэг "үнэгүй харалт"-ыг хэд хэдэн удаа
    // зарцуулахгүйн тулд сүүлийн харалтаас хойш graceMinutes өнгөрсөн үед л
    // тоолно (нэг "харалт" = нэг сеанс).
    await this.db.query(
      `UPDATE exam
         SET "reportViewCount" = COALESCE("reportViewCount", 0) + 1,
             "reportViewedAt" = NOW()
       WHERE code = $1
         AND ("reportViewedAt" IS NULL
              OR "reportViewedAt" < NOW() - ($2 || ' minutes')::interval)`,
      [String(code), String(graceMinutes)],
    );
  };

  endExam = async (code: string) => {
    const res = await this.db.findOne({ where: { code } });
    await this.db.save({ ...res, userEndDate: new Date() });
  };

  /**
   * Тестийг ДУУСГАХЫГ атомар "эзэмшинэ": `userEndDate`-ийг зөвхөн хоосон байхад
   * л тавина. `true` буцаасан ганц дуудлага л тайлан үүсгэнэ → давтан /
   * зэрэг дуудлага (refresh, double click, retry) давхар `report_logs` үүсгэхгүй.
   * (endExam нь тусдаа: exam олдохгүй үед хоосон мөр үүсгэж, огноог дарж бичдэг.)
   */
  claimEnd = async (code: string): Promise<boolean> => {
    const result = await this.db.update(
      { code, userEndDate: IsNull() },
      { userEndDate: new Date() },
    );
    return (result.affected ?? 0) > 0;
  };

  findAll = async (assessmendId: number, email: string) => {
    return await this.db.find({
      where: {
        assessment: {
          id: assessmendId == 0 ? Not(0) : assessmendId,
        },
        email,
      },
      relations: ['service', 'assessment'],
    });
  };

  findAllNew = async (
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
  ) => {
    const p = +page || 1;
    const l = +limit || 10;

    const examStatusCase = `
    CASE
      WHEN e."userStartDate" IS NOT NULL AND e."userEndDate" IS NULL THEN 10
      WHEN e."userStartDate" IS NOT NULL AND e."userEndDate" IS NOT NULL THEN 20
      WHEN e."userStartDate" IS NULL AND e."userEndDate" IS NULL THEN 30
      ELSE 30
    END
  `;

    const safeSortMap: Record<string, string> = {
      createdAt: 'e."createdAt"',
      userStartDate: 'e."userStartDate"',
      userEndDate: 'e."userEndDate"',
      startDate: 'e."startDate"',
      endDate: 'e."endDate"',
      email: 'e.email',
      firstname: 'e.firstname',
      lastname: 'e.lastname',
      code: 'e.code',
      visible: 'e.visible',
      assessmentName: 'a.name',
      assessmentType: 'a.type',
      totalPoint: 'a.totalPoint',
      buyerOrganizationName: 'b."organizationName"',
      examstatus: examStatusCase,
    };

    const orderBy = safeSortMap[sortBy] || 'e."createdAt"';

    const query = this.db
      .createQueryBuilder('e')
      // Admin «Үр дүн» (reports.view): устгасан мөр «устгасан · сэргээх» товчтой гарна (12-25: DeleteDateColumn нууж байсан).
      .withDeleted()
      .select([
        'e.*',
        `a.id AS "assessmentId"`,
        `a.name AS "assessmentName"`,
        `a.type AS "assessmentType"`,
        `a.totalPoint AS "totalPoint"`,
        `b.id AS "buyerUserId"`,
        `b."organizationName" AS "buyerOrganizationName"`,
        `b.firstname AS "buyerFirstName"`,
        `b.lastname AS "buyerLastName"`,

        `${examStatusCase} AS "examstatus"`,

        `
      CASE
        WHEN b."organizationName" IS NOT NULL
          AND TRIM(b."organizationName") <> ''
        THEN true
        ELSE false
      END AS "isInvited"
      `,

        `
      CASE
        WHEN b."organizationName" IS NOT NULL
          AND TRIM(b."organizationName") <> ''
        THEN e.firstname
        ELSE NULL
      END AS "invitedFirstName"
      `,

        `
      CASE
        WHEN b."organizationName" IS NOT NULL
          AND TRIM(b."organizationName") <> ''
        THEN e.lastname
        ELSE NULL
      END AS "invitedLastName"
      `,

        `r.id IS NOT NULL AS "hasResult"`,
        `r.point AS "point"`,
        `r.result AS "result"`,
        `r.value AS "value"`,
        `r.segment AS "segment"`,
      ])
      .leftJoin('assessment', 'a', 'a.id = e."assessmentId"')
      .leftJoin('userService', 'us', 'us.id = e."serviceId"')
      .leftJoin('users', 'b', 'b.id = us."userId"')
      .leftJoin('result', 'r', 'r.code = e.code AND r."parentId" IS NULL');

    if (filters.assessment) {
      query.andWhere('e."assessmentId" = :assessment', {
        assessment: filters.assessment,
      });
    }

    if (filters.buyer) {
      query.andWhere('b.id = :buyer', {
        buyer: filters.buyer,
      });
    }

    if (filters.email) {
      query.andWhere('LOWER(e.email) LIKE LOWER(:email)', {
        email: `%${filters.email}%`,
      });
    }

    if (filters.examstatus) {
      query.andWhere(`${examStatusCase} = :examstatus`, {
        examstatus: filters.examstatus,
      });
    }

    if (filters.startDate && filters.endDate) {
      query.andWhere('e."createdAt" BETWEEN :startDate AND :endDate', {
        startDate: filters.startDate,
        endDate: filters.endDate,
      });
    }

    const total = await query.getCount();

    query
      .orderBy(orderBy, sortDir)
      .limit(l)
      .offset((p - 1) * l);

    const rows = await query.getRawMany();

    // Тайлангийн сүүлийн төлөв: admin «Дууссан» ч тайлан бэлэн биш шалгалтыг ялгаж харуулна (зөвхөн энэ хуудасны кодууд)
    const codes = rows.map((row) => row.code).filter(Boolean);
    const reportStatus = new Map<string, string>(
      codes.length
        ? (
            await this.dataSource.query(
              `SELECT DISTINCT ON (code) code, status::text AS status FROM report_logs
               WHERE code = ANY($1) ORDER BY code, "updatedAt" DESC`,
              [codes],
            )
          ).map((r: { code: string; status: string }) => [r.code, r.status])
        : [],
    );

    const items = rows.map((row) => ({
      ...row,
      reportStatus: reportStatus.get(row.code) ?? null,
      assessmentId: row.assessmentId ? +row.assessmentId : null,
      buyerUserId: row.buyerUserId ? +row.buyerUserId : null,
      examstatus: row.examstatus ? +row.examstatus : 30,
      isInvited:
        row.isInvited === true ||
        row.isInvited === 'true' ||
        row.isInvited === 1 ||
        row.isInvited === '1',
      point: row.point ?? null,
      result: row.result ?? null,
      value: row.value ?? null,
      segment: row.segment ?? null,
    }));

    // Metadata queries: parallel-аар ажиллуулна (дараалсан await-ийг арилгана)
    const [assessmentsRaw, buyersRaw, countsRaw] = await Promise.all([
      this.db
        .createQueryBuilder('e')
        .select('a.id', 'id')
        .addSelect('a.name', 'name')
        .leftJoin('assessment', 'a', 'a.id = e."assessmentId"')
        .where('e."assessmentId" IS NOT NULL')
        .groupBy('a.id')
        .addGroupBy('a.name')
        .orderBy('a.name', 'ASC')
        .getRawMany(),

      this.db
        .createQueryBuilder('e')
        .select('b.id', 'userId')
        .addSelect('b."organizationName"', 'organizationName')
        .leftJoin('userService', 'us', 'us.id = e."serviceId"')
        .leftJoin('users', 'b', 'b.id = us."userId"')
        .where('b.id IS NOT NULL')
        .andWhere('b."organizationName" IS NOT NULL')
        .andWhere(`TRIM(b."organizationName") <> ''`)
        .groupBy('b.id')
        .addGroupBy('b."organizationName"')
        .orderBy('b."organizationName"', 'ASC')
        .getRawMany(),

      this.db
      .createQueryBuilder('e')
      .select([
        `
    SUM(
      CASE
        WHEN e."createdAt" >= CURRENT_DATE
         AND e."createdAt" < CURRENT_DATE + INTERVAL '1 day'
        THEN 1 ELSE 0
      END
    ) AS "today"
    `,
        `
    SUM(
      CASE
        WHEN e."createdAt" >= CURRENT_DATE - INTERVAL '1 day'
         AND e."createdAt" < CURRENT_DATE
        THEN 1 ELSE 0
      END
    ) AS "yesterday"
    `,
        `
    SUM(
      CASE
        WHEN e."createdAt" >= date_trunc('week', CURRENT_DATE)
         AND e."createdAt" < date_trunc('week', CURRENT_DATE) + INTERVAL '7 day'
        THEN 1 ELSE 0
      END
    ) AS "thisWeek"
    `,
        `
    SUM(
      CASE
        WHEN e."createdAt" >= date_trunc('week', CURRENT_DATE) - INTERVAL '7 day'
         AND e."createdAt" < date_trunc('week', CURRENT_DATE)
        THEN 1 ELSE 0
      END
    ) AS "lastWeek"
    `,
        `
    SUM(
      CASE
        WHEN e."createdAt" >= date_trunc('month', CURRENT_DATE)
         AND e."createdAt" < date_trunc('month', CURRENT_DATE) + INTERVAL '1 month'
        THEN 1 ELSE 0
      END
    ) AS "thisMonth"
    `,
        `
    SUM(
      CASE
        WHEN e."createdAt" >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month'
         AND e."createdAt" < date_trunc('month', CURRENT_DATE)
        THEN 1 ELSE 0
      END
    ) AS "lastMonth"
    `,
      ])
      .getRawOne(),
    ]);

    const assessments = assessmentsRaw.map((a) => ({ id: +a.id, name: a.name }));
    const buyers = buyersRaw.map((b) => ({ userId: +b.userId, organizationName: b.organizationName }));

    const counts = {
      today: +(countsRaw?.today || 0),
      yesterday: +(countsRaw?.yesterday || 0),
      thisWeek: +(countsRaw?.thisWeek || 0),
      lastWeek: +(countsRaw?.lastWeek || 0),
      thisMonth: +(countsRaw?.thisMonth || 0),
      lastMonth: +(countsRaw?.lastMonth || 0),
    };

    return {
      items,
      total,
      assessments,
      buyers,
      counts,
    };
  };

  findOne = async (id: number) => {
    return await this.db.findOne({
      where: {
        id: id,
      },
      relations: ['assessment'],
    });
  };

  findByService = async (service: number) => {
    return await this.db.find({
      where: {
        service: {
          id: service,
        },
      },
      relations: ['assessment', 'service'],
    });
  };

  findByUser = async (id: number[], user: string, assId: number) => {
    return await this.db.find({
      where: {
        assessment: {
          id: assId == 0 ? Not(IsNull()) : assId,
        },
        email: user,
        service: {
          id: id.length == 0 ? Not(IsNull()) : In(id),
        },
      },
      relations: ['assessment', 'service', 'service.user'],
      order: {
        userEndDate: 'desc',
      },
    });
  };

  private applyUserExamSort(
    sortBy?: string,
    sortDir?: string,
  ): {
    order: Record<string, 'ASC' | 'DESC'>;
    sortBy: string;
    sortDir: 'ASC' | 'DESC';
  } {
    const direction: 'ASC' | 'DESC' =
      `${sortDir ?? 'DESC'}`.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const allowedSorts: Record<string, string> = {
      createdAt: 'exam.createdAt',
      assessmentName: 'assessment.name',
      startDate: 'exam.startDate',
      endDate: 'exam.endDate',
      userStartDate: 'exam.userStartDate',
      userEndDate: 'exam.userEndDate',
    };
    const normalizedSortBy = allowedSorts[sortBy] ? sortBy : 'createdAt';

    return {
      order: {
        [allowedSorts[normalizedSortBy]]: direction,
      },
      sortBy: normalizedSortBy,
      sortDir: direction,
    };
  }

  findInvitedByUser = async (
    userId: number,
    email: string,
    assId: number,
    pg: PaginationDto,
    examStatus?: string,
  ) => {
    const page = Math.max(+(pg?.page ?? 1), 1);
    const limit = Math.max(+(pg?.limit ?? 20), 1);
    const normalizedSort = this.applyUserExamSort(pg?.sortBy, pg?.sortDir);

    const examStatusList = examStatus ? examStatus.split(',').map(s => s.trim()).filter(Boolean) : [];
    const applyExamStatus = (qb: any) => {
      if (!examStatusList.length) return;
      const conditions = [];
      if (examStatusList.includes('notStarted'))  conditions.push('(exam.userStartDate IS NULL AND exam.userEndDate IS NULL)');
      if (examStatusList.includes('started'))     conditions.push('(exam.userStartDate IS NOT NULL AND exam.userEndDate IS NULL)');
      if (examStatusList.includes('completed'))   conditions.push('(exam.userEndDate IS NOT NULL)');
      if (conditions.length) qb.andWhere(`(${conditions.join(' OR ')})`);
    };

    const query = this.db
      .createQueryBuilder('exam')
      .leftJoinAndSelect('exam.assessment', 'assessment')
      .leftJoinAndSelect('exam.service', 'service')
      .leftJoinAndSelect('service.user', 'serviceUser')
      .where('exam.email = :email', { email })
      .andWhere('serviceUser.id != :userId', { userId });

    if (assId !== 0) {
      query.andWhere('assessment.id = :assId', { assId });
    }

    applyExamStatus(query);

    const sortColumn = Object.keys(normalizedSort.order)[0];
    query.orderBy(sortColumn, normalizedSort.sortDir);
    query.addOrderBy('exam.createdAt', 'DESC');

    const [data, total] = await query
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data,
      count: data.length,
      total,
      page,
      limit,
      sortBy: normalizedSort.sortBy,
      sortDir: normalizedSort.sortDir,
    };
  };
  findByAdmin = async (pg: PaginationDto) => {
    const { assessment, page, limit, email, startDate, endDate } = pg;

    const whereCondition: any = {
      createdAt: Not(IsNull()),
    };

    if (assessment) {
      whereCondition.assessment = {
        id: assessment == 0 ? Not(0) : assessment,
      };
    }

    if (email) {
      whereCondition.email = Raw(
        (alias) => `LOWER(${alias}) LIKE LOWER(:email)`,
        { email: `%${email}%` },
      );
    }

    if (startDate && endDate) {
      whereCondition.createdAt = Between(startDate, endDate);
    }
    return await this.db.findAndCount({
      where: whereCondition,
      take: limit,
      skip: (page - 1) * limit,
      relations: ['assessment', 'service', 'service.user', 'user'],
      order: {
        createdAt: 'DESC',
      },
    });
  };
  // Public/QR урсгалаар давхар бүртгэлээс сэргийлэхэд ашиглана: тухайн
  // service (QR)-д ижил email/phone-тэй сүүлийн N цагийн дотор үүссэн
  // exam байгаа эсэхийг шалгана. Байвал шинээр үүсгэхгүй, тэрийг нь
  // буцааж үргэлжлүүлүүлнэ.
  //
  // №3: дүрэм — дуусаагүй exam 7 хоног хүртэл үргэлжилнэ, дууссан нь 24 цаг (давхар квот зарцуулахгүй).
  // Шийдвэр `decidePublicReuse` (цэвэр функц)-д; энд зөвхөн нэр дэвшигчдийг татна.
  findByServiceAndContact = async (
    serviceId: number,
    email: string | null,
    phone: string | null,
    now: Date = new Date(),
  ): Promise<{ code: string; finished: boolean } | null> => {
    const rows = await this.findReuseCandidates(serviceId, email, phone);
    return decidePublicReuse(rows, now);
  };

  findReuseCandidates = async (
    serviceId: number,
    email: string | null,
    phone: string | null,
    withinDays = PUBLIC_OPEN_REUSE_DAYS,
  ) => {
    if (!email && !phone) return [];

    const qb = this.db
      .createQueryBuilder('exam')
      .select(['exam.id', 'exam.code', 'exam.createdAt', 'exam.userEndDate'])
      .where('exam."serviceId" = :serviceId', { serviceId })
      .andWhere(`exam."createdAt" >= NOW() - (:days || ' days')::interval`, {
        days: withinDays,
      });

    if (email && phone) {
      qb.andWhere(
        '(LOWER(exam.email) = LOWER(:email) OR exam.phone = :phone)',
        { email, phone },
      );
    } else if (email) {
      qb.andWhere('LOWER(exam.email) = LOWER(:email)', { email });
    } else {
      qb.andWhere('exam.phone = :phone', { phone });
    }

    return await qb.orderBy('exam."createdAt"', 'DESC').limit(20).getMany();
  };

  /** №3: хэсгийн хугацааны серверийн эхлэлийг тэмдэглэнэ (updateByCode-ийн ЭЦСИЙН бичилт). */
  setCategoryStart = async (id: number, categoryId: number, at: Date) => {
    await this.db.query(
      `UPDATE exam SET "categoryStartedAt" = $1, "categoryStartedFor" = $2 WHERE id = $3`,
      [at, categoryId, id],
    );
  };

  setCompletedCategories = async (id: number, ids: number[]) => {
    await this.db.query(
      `UPDATE exam SET "completedCategories" = $1::int[] WHERE id = $2`,
      [ids, id],
    );
  };

  findByCode = async (code: string | number) => {
    const res = await this.db.findOne({
      where: {
        code: `${code}`,
      },
      relations: ['assessment', 'service', 'user', 'service.user'],
    });
    return res;
  };

  findByCodeOnly = async (code: string) => {
    const exam = await this.db
      .query(
        `
    SELECT id, visible, "assessmentId" AS assessment, COALESCE("isPreview", false) AS "isPreview"
    FROM exam
    WHERE code = $1 AND "deletedAt" IS NULL
    LIMIT 1
    `,
        [String(code)],
      )
      .then((r) => r[0]);

    if (!exam) {
      return null;
    }

    const assessment = await this.db
      .query(
        `
    SELECT id, name
    FROM assessment
    WHERE id = $1
    `,
        [exam.assessment],
      )
      .then((r) => r[0]);

    return {
      ...exam,
      assessment,
    };
  };

  query = async (q: string, params: any[] = []) => {
    return await this.db.query(q, params);
  };

  // ── Studio туршилтын шалгалт ────────────────────────────────────────────────
  createPreview = async (assessment: { id: number; name: string }, user: UserEntity, code: string) => {
    const now = new Date();
    const res = this.db.create({
      code,
      assessmentName: assessment.name,
      assessment: { id: assessment.id },
      startDate: now,
      endDate: new Date(now.getTime() + 24 * 3600 * 1000),
      firstname: user?.firstname ?? 'Admin',
      lastname: user?.lastname ?? '',
      // ⚠ Admin-ий И-МЭЙЛИЙГ ХЭРЭГЛЭХГҮЙ: exam/access/:code (public) нь кодоор тухайн и-мэйлийн
      // token олгодог тул код алдагдвал admin-ий эрх алдагдана. Тусгай client хэрэглэгч.
      email: 'studio-preview@hire.mn',
      phone: null,
      user: null,
      visible: false,
      isPreview: true,
    } as any);
    await this.db.save(res);
    return res;
  };

  // Туршилтын шалгалтын БҮХ өгөгдлийг устгана (хариулт, үр дүн, тайлангийн мөр, exam).
  deletePreviewByCode = async (code: string): Promise<boolean> => {
    return await this.dataSource.transaction(async (m) => {
      const rows = await m.query(`SELECT id FROM exam WHERE code = $1 AND "isPreview" = true`, [String(code)]);
      const id = rows[0]?.id;
      if (!id) return false;
      await m.query(`DELETE FROM "userAnswer" WHERE "examId" = $1 OR code = $2`, [id, String(code)]);
      await m.query(
        `DELETE FROM "resultDetail" WHERE "resultId" IN (SELECT id FROM result WHERE code = $1)`,
        [String(code)],
      );
      await m.query(`DELETE FROM result WHERE code = $1 AND "parentId" IS NOT NULL`, [String(code)]);
      await m.query(`DELETE FROM result WHERE code = $1`, [String(code)]);
      await m.query(`DELETE FROM report_logs WHERE code = $1`, [String(code)]);
      const ra = await m.query(`SELECT to_regclass('public.report_access') AS t`);
      if (ra[0]?.t) await m.query(`DELETE FROM report_access WHERE code = $1`, [String(code)]);
      await m.query(`DELETE FROM "examDetail" WHERE "examId" = $1`, [id]);
      await m.query(`DELETE FROM exam WHERE id = $1 AND "isPreview" = true`, [id]);
      return true;
    });
  };

  // 1 өдрөөс өмнө үүссэн (хаагдаагүй үлдсэн) туршилтын шалгалтууд.
  stalePreviewCodes = async (): Promise<string[]> => {
    const rows = await this.db.query(
      `SELECT code FROM exam WHERE "isPreview" = true AND "createdAt" < NOW() - INTERVAL '1 day' LIMIT 50`,
    );
    return rows.map((r: any) => String(r.code));
  };

  getVisibleByCode = async (code: string) => {
    const r = await this.db.query(
      'SELECT visible FROM exam WHERE code = $1 LIMIT 1',
      [String(code)],
    );
    return r[0];
  };

  // findQuartile = async (assessment: number, r: number) => {
  //   const res = await this.db.find({
  //     where: {
  //       assessment: {
  //         id: assessment,
  //       },
  //       result: Not(IsNull()),
  //     },
  //     select: {
  //       result: true,
  //     },
  //     order: {
  //       result: 'ASC', // Sort results in ascending order
  //     },
  //   });

  //   return res.map((r) => parseFloat(r.result));
  // };

  /**
   * Raw data: assessment-ийн бүх хариулт — хүн бүр нэг мөр, асуулт (матриц/олон мөртийн мөр) бүр нэг багана, CSV.
   * pg_temp функц session-д үлддэг (pool) тул OR REPLACE; transaction = нэг холболт.
   */
  rawAnswersCsv = (assessment: number): Promise<string> =>
    this.dataSource.transaction(async (m) => {
      await m.query(
        `CREATE OR REPLACE FUNCTION pg_temp.c(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT '"' || replace(coalesce(t, ''), '"', '""') || '"' $$`,
      );
      await m.query(
        `CREATE OR REPLACE FUNCTION pg_temp.clean(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT trim(regexp_replace(replace(t, '&nbsp;', ' '), '<[^>]*>', '', 'g')) $$`,
      );
      const rows: { line: string | null }[] = await m.query(RAW_ANSWERS_SQL, [assessment]);
      // Хариултгүй бол толгой мөр NULL (string_agg хоосон) → хоосон мөр.
      return rows.map((r) => r.line).filter((l) => l != null).join('\n');
    });
}
