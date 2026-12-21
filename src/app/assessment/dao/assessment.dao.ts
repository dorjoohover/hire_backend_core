import { Injectable } from '@nestjs/common';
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
import { AssessmentEntity } from '../entities/assessment.entity';
import { CreateAssessmentDto } from '../dto/create-assessment.dto';
import { QuestionDao } from 'src/app/question/dao/question.dao';
import { assessmentTotals } from 'src/app/question/point-total';
import { Meta } from 'src/base/base.interface';
import { AssessmentStatus } from 'src/base/constants';
import { PaginationDto } from 'src/base/decorator/pagination';

@Injectable()
export class AssessmentDao {
  private db: Repository<AssessmentEntity>;
  constructor(
    private dataSource: DataSource,
    private question: QuestionDao,
  ) {
    this.db = this.dataSource.getRepository(AssessmentEntity);
  }

  async find(page = 1, limit = 20, sort = true, status = 0): Promise<Meta> {
    const skip = (page - 1) * limit;
    let statusCondition: any;

    if (status > 0) {
      if (status === AssessmentStatus.ONLY) {
        statusCondition = In([]);
      } else {
        statusCondition = status;
      }
    } else {
      // Тодорхой status заагаагүй үед (нийтэд харагдах жагсаалт: нүүр
      // хуудасны "шинээр нэмэгдсэн" гэх мэт) ARCHIVE болон ONLY хоёуланг
      // нь хасна — эс тэгвэл дөнгөж үүсгээд архивт байгаа (нийтэд
      // хараахан гараагүй) тест шууд нийтэд харагдаж эхэлнэ.
      statusCondition = Not(In([AssessmentStatus.ARCHIVE, AssessmentStatus.ONLY]));
    }

    const [items, total] = await this.db.findAndCount({
      where: {
        status: statusCondition,
      },
      skip,

      take: limit,
      order: {
        createdAt: !sort ? 'ASC' : 'DESC',
      },
      relations: ['category'],
    });

    return {
      items,
      total,
      count: Math.ceil(total / limit),
      page,
      limit,
    };
  }

  public count = async () => {
    return await this.db.count({
      where: {
        status: Not(AssessmentStatus.ARCHIVE),
      },
    });
  };
  create = async (dto: CreateAssessmentDto) => {
    const { answerCategories, ...body } = dto;
    const res = this.db.create({
      ...body,
      category: {
        id: dto.category,
      },
      level: dto.level
        ? {
            id: dto.level,
          }
        : null,
      owner: dto.owner
        ? {
            id: dto.owner,
          }
        : null,
    });
    await this.db.save(res);
    return res.id;
  };
  findOrg = async (owners: number[]) => {
    const data = await this.db.find({
      where: {
        owner: {
          id: In(owners),
        },
        // ACTIVE/HIGHLIGHTED нь findAll-д аль хэдийн орсон (давхардахгүй), ARCHIVE нуугдана.
        status: AssessmentStatus.ONLY,
      },
      relations: ['level', 'category'],
      order: {
        createdAt: 'DESC',
      },
    });
    return data;
  };
  /** №7: атомар төлөв шилжүүлэг. */
  setReview = async (id: number, from: string[], set: Record<string, unknown>) =>
    ((await this.db.createQueryBuilder().update(AssessmentEntity).set(set as any).where('id = :id', { id })
      .andWhere('"reviewStatus" IN (:...from)', { from }).execute()).affected ?? 0) > 0;

  /**
   * №7: нийлүүлэгчийн самбар. Устгасан (soft) шалгалт / багцыг ч тооцно — тест өгсөн, мөнгө төлөгдсөн нь үнэн.
   * Орлого = төлөгдсөн (status 20) багцын үнэ; preview тооцохгүй.
   */
  supplierStats = (userId: number): Promise<any[]> =>
    this.dataSource.query(
      `SELECT a.id, a.name, a.status, a."reviewStatus", a."reviewNote", COALESCE(a."supplierShare", 0)::int AS "supplierShare",
              (SELECT count(*) FROM exam e WHERE e."assessmentId" = a.id AND NOT COALESCE(e."isPreview", false))::int AS invited,
              (SELECT count(*) FROM exam e WHERE e."assessmentId" = a.id AND NOT COALESCE(e."isPreview", false) AND e."userEndDate" IS NOT NULL)::int AS completed,
              (SELECT COALESCE(sum(s.price), 0) FROM "userService" s WHERE s."assessmentId" = a.id AND s.status = 20)::bigint AS revenue
         FROM assessment a WHERE a."createdUser" = $1 ORDER BY a.id DESC`,
      [userId],
    );

  /**
   * Нийлүүлэгчийн нэг сарын (Улаанбаатарын цагаар) төлөгдсөн борлуулалт, тест бүрээр — supplierStats-тай ижил
   * дүрэм (устгасан багц ч). userService."createdAt" нь timestamp (DB-ийн UTC) гэж үзнэ.
   */
  /** Нийлүүлэгчийн тооцооны (supplier_month_close / supplier_payout) энгийн SQL. */
  sql = (sql: string, params?: unknown[]): Promise<any[]> => this.dataSource.query(sql, params);

  supplierMonthLines = (supplierId: number, month: string): Promise<{ assessmentId: number; name: string; share: number; revenue: string }[]> =>
    this.dataSource.query(
      `SELECT a.id AS "assessmentId", a.name, COALESCE(a."supplierShare", 0)::int AS share, sum(s.price)::bigint AS revenue
         FROM assessment a
         JOIN "userService" s ON s."assessmentId" = a.id AND s.status = 20
          AND to_char((s."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ulaanbaatar', 'YYYY-MM') = $2
        WHERE a."createdUser" = $1
        GROUP BY a.id ORDER BY a.id`,
      [supplierId, month],
    );

  findAll = async (pg: PaginationDto, showAll = false) => {
    const whereCondition: any = {};
    if (pg.type) {
      whereCondition.type = pg.type;
    }

    if (pg.owners?.length) {
      whereCondition.owner = {
        id: In(pg.owners),
      };
    }
    if (pg.status) {
      if (pg.status === AssessmentStatus.ONLY && !pg.owners?.length) {
        whereCondition.status = In([]);
      } else {
        whereCondition.status = pg.status;
      }
    } else {
      if (!showAll && !pg.owners?.length) {
        whereCondition.status = Not(AssessmentStatus.ONLY);
      }
    }

    if (pg.name) {
      whereCondition.name = Raw(
        (alias) => `LOWER(${alias}) LIKE LOWER(:name)`,
        {
          name: `%${pg.name}%`,
        },
      );
    }
    if (pg.category) {
      whereCondition.category = {
        id: pg.category,
      };
    }
    if (pg.createdUser) {
      whereCondition.createdUser = pg.createdUser;
    }
    const [data, count] = await this.db.findAndCount({
      where: {
        ...whereCondition,
      },
      take: pg.limit,
      skip: (pg.page == 0 ? 0 : pg.page - 1) * pg.limit,
      relations: ['level', 'category'],
      order: {
        createdAt: 'DESC',
      },
    });
    const total = await this.db.count();
    return {
      data,
      count,
      total,
    };
  };

  findNew = async (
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
      | 'completeness'
      | 'count'
      | 'createdAt' = 'createdAt',
    sortDir: 'ASC' | 'DESC' = 'DESC',
  ) => {
    const p = +page || 1;
    const l = +limit || 10;

    const feedbackSubQuery = this.dataSource
      .createQueryBuilder()
      .from('feedback', 'f')
      .select('f.assessmentId', 'assessment_id')
      .addSelect(
        'SUM(CASE WHEN f.type = 20 AND f.status = 10 THEN 1 ELSE 0 END)',
        'feed10',
      )
      .addSelect(
        'SUM(CASE WHEN f.type = 20 AND f.status = 20 THEN 1 ELSE 0 END)',
        'feed20',
      )
      .addSelect(
        'SUM(CASE WHEN f.type = 20 AND f.status = 30 THEN 1 ELSE 0 END)',
        'feed30',
      )
      .addSelect('SUM(CASE WHEN f.type = 20 THEN 1 ELSE 0 END)', 'feedback')
      .addSelect(
        `SUM(
        CASE
          WHEN f.type = 20
            AND f.message IS NOT NULL
            AND TRIM(f.message) <> ''
          THEN 1
          ELSE 0
        END
      )`,
        'comments',
      )
      .groupBy('f.assessmentId');

    const query = this.db
      .createQueryBuilder('a')
      .select([
        'a.*',
        'c.name        AS "categoryName"',
        'u.firstname   AS "firstName"',
        'u.lastname    AS "lastName"',
        `COALESCE(fb.feed10, 0)   AS "feed10"`,
        `COALESCE(fb.feed20, 0)   AS "feed20"`,
        `COALESCE(fb.feed30, 0)   AS "feed30"`,
        `COALESCE(fb.feedback, 0) AS "feedback"`,
        `COALESCE(fb.comments, 0) AS "comments"`,
      ])
      .leftJoin('a.category', 'c')
      .leftJoin('c.parent', 'cp')
      .leftJoin('users', 'u', 'u.id = a.createdUser')
      .leftJoin(
        '(' + feedbackSubQuery.getQuery() + ')',
        'fb',
        'fb.assessment_id = a.id',
      )
      .setParameters(feedbackSubQuery.getParameters());

    if (filters.name) {
      query.andWhere('LOWER(a.name) LIKE LOWER(:name)', {
        name: `%${filters.name}%`,
      });
    }
    if (filters.category) {
      query.andWhere('(c.id = :category OR cp.id = :category)', {
        category: filters.category,
      });
    }
    if (filters.status) {
      query.andWhere('a.status = :status', { status: filters.status });
    }
    if (filters.type) {
      query.andWhere('a.type = :type', { type: filters.type });
    }
    if (filters.createdUser) {
      query.andWhere('a.createdUser = :createdUser', {
        createdUser: filters.createdUser,
      });
    }

    // ⚠️ SQL injection: `sortBy` нь @Public `GET /assessment/new` endpoint-ийн
    // query параметрээс шууд ирж, `a.${sortBy}` гэж ORDER BY-д шигдэж байсан
    // (TypeORM orderBy нь параметржүүлдэггүй, түүхий SQL болгодог). Одоо
    // зөвхөн зөвшөөрөгдсөн баганы жагсаалтаас сонгоно.
    const allowedSorts: Record<string, string> = {
      createdAt: 'a.createdAt',
      updatedAt: 'a.updatedAt',
      price: 'a.price',
      name: 'a.name',
      status: 'a.status',
      type: 'a.type',
    };
    const safeDir: 'ASC' | 'DESC' =
      `${sortDir ?? 'DESC'}`.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const isComputedSort = sortBy === 'completeness' || sortBy === 'count';

    if (!isComputedSort && allowedSorts[sortBy]) {
      query.orderBy(allowedSorts[sortBy], safeDir);
    } else {
      query.orderBy('a.createdAt', 'DESC');
    }

    const total = await query.getCount();

    const featured = await this.db
      .createQueryBuilder('a')
      .where('a.status = :status', { status: 30 })
      .getCount();

    const createdUsersRaw = await this.db
      .createQueryBuilder('a')
      .select('u.id', 'id')
      .addSelect('u.firstname', 'firstName')
      .addSelect('u.lastname', 'lastName')
      .leftJoin('users', 'u', 'u.id = a.createdUser')
      .where('a.createdUser IS NOT NULL')
      .groupBy('u.id')
      .addGroupBy('u.firstname')
      .addGroupBy('u.lastname')
      .orderBy('u.firstname', 'ASC')
      .getRawMany();

    const createdUsers = createdUsersRaw.map((u) => ({
      id: +u.id,
      name: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || `User ${u.id}`,
    }));

    if (!isComputedSort) {
      query.limit(l).offset((p - 1) * l);
    }

    const items = await query.getRawMany();

    return { items, total, featured, createdUsers };
  };

  updatePoint = async (id: number) => {
    const res = await this.db.findOne({
      where: { id: id },
      relations: ['questionCategories'],
    });
    if (!res) return;
    // totalPoint нь integer багана — бүлгийн numeric totalPoint "-Infinity" / бутархай байвал
    // `invalid input syntax for type integer` болдог байсан (харах: point-total.ts).
    const { totalPoint: point, questionCount } = assessmentTotals(
      res.questionCategories,
    );

    await this.db.save({
      ...res,
      totalPoint: point,
      questionCount: questionCount,
    });
  };

  findOne = async (id: number) => {
    const res = await this.db.findOne({
      where: {
        id: id,
      },
      relations: [
        'level',
        'answerCategories',
        'category',
        'questionCategories',
        'owner',
      ],
    });
    return res;
  };

  query = async (query: string) => {
    return await this.db.query(query);
  };

  save = async (value: AssessmentEntity) => {
    await this.db.save(value);
  };

  countQuestionAssessment = async (ids: number[]) => {
    let res = await Promise.all(
      ids.map(async (id) => await this.question.countQuestionCategory(id)),
    );
    const response = res.reduce((a, b) => a + b, 0);
    return response;
  };
  deleteOne = async (id: number) => {
    return await this.db.delete(id);
  };
  update = async (id: number, dto: CreateAssessmentDto, user: number) => {
    const res = await this.db.findOne({
      where: { id },
    });
    const { answerCategories, ...d } = dto;
    const body = {
      ...d,
      category: {
        id: dto.category,
      },
      level: {
        id: dto.level,
      },
      owner: dto.owner
        ? {
            id: dto.owner,
          }
        : null,
    };

    await this.db.save({ ...res, ...body, updatedUser: user });
  };
  clear = async () => {
    await this.db.createQueryBuilder().delete().execute();
  };
}
