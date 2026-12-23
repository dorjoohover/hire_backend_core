import {
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PaymentStatus } from 'src/base/constants';
import { Role } from 'src/auth/guards/role/role.enum';
import { UserServiceService } from '../user.service/user.service.service';
import { listClientReports } from '../pdf-template/client-report';
import { ANSWERS_SQL, AnswerCell, pivotAnswers } from './org-api.answers';

export type OrgCaller = {
  id: number;
  email: string;
  organizationName?: string;
};
export type ExamStatus = 'notStarted' | 'started' | 'completed' | 'expired';
export const EXAM_STATUSES: ExamStatus[] = [
  'notStarted',
  'started',
  'completed',
  'expired',
];
export const MAX_INVITES = 50;
/** №4: устгагдсан (soft delete) шалгалт / service-ийг API-д харуулахгүй. */
const LIVE = `e."deletedAt" IS NULL AND s."deletedAt" IS NULL`;
const MAX_LIMIT = 200;

const STATUS_SQL = `CASE WHEN e."userEndDate" IS NOT NULL THEN 'completed'
  WHEN e."userStartDate" IS NOT NULL THEN 'started'
  WHEN e."endDate" < now() THEN 'expired' ELSE 'notStarted' END`;

const paging = (q: { page?: any; limit?: any }) => {
  const limit = Math.min(Math.max(parseInt(q.limit) || 50, 1), MAX_LIMIT);
  const page = Math.max(parseInt(q.page) || 1, 1);
  return { limit, page, offset: (page - 1) * limit };
};

const isDate = (s: any) => s !== undefined && s !== '' && !isNaN(Date.parse(s));
const badRequest = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);

/**
 * v1.5.0 №13: байгууллагын API-ийн өгөгдөл. Бүх уншилт `"userService"."userId" = org` нөхцөлтэй —
 * өөр байгууллагын код таарсан ч 404. Урилга нь байгууллагын web-ийнхтэй ижил урсгал (createExam → sendLinkToMail).
 */
@Injectable()
export class OrgApiService {
  constructor(
    private readonly ds: DataSource,
    private readonly userServices: UserServiceService,
  ) {}

  async account(org: OrgCaller) {
    const [u] = await this.ds.query(
      `SELECT id, "organizationName", wallet FROM users WHERE id = $1`,
      [org.id],
    );
    const services = await this.ds.query(
      `SELECT s.id, s."assessmentId", a.name AS "assessmentName", s.count, s."usedUserCount",
              GREATEST(s.count - s."usedUserCount", 0) AS remaining, s."createdAt"
         FROM "userService" s JOIN assessment a ON a.id = s."assessmentId"
        WHERE s."userId" = $1 AND s.status = $2 AND s."deletedAt" IS NULL
        ORDER BY s.id DESC`,
      [org.id, PaymentStatus.SUCCESS],
    );
    return {
      organization: { id: u.id, name: u.organizationName, wallet: u.wallet },
      services,
    };
  }

  async exams(
    org: OrgCaller,
    q: { serviceId?: any; status?: any; since?: any; page?: any; limit?: any },
  ) {
    const { limit, page, offset } = paging(q);
    const where = [
      `s."userId" = $1`,
      `COALESCE(e."isPreview", false) = false`,
      LIVE,
    ];
    const args: any[] = [org.id];
    const add = (sql: string, v: any) => {
      args.push(v);
      where.push(sql.replace('?', `$${args.length}`));
    };
    if (q.serviceId !== undefined && q.serviceId !== '')
      add(`e."serviceId" = ?`, +q.serviceId);
    if (q.status) {
      const list = String(q.status)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.some((s) => !EXAM_STATUSES.includes(s as ExamStatus)))
        throw badRequest(`status: ${EXAM_STATUSES.join(', ')}`);
      add(`(${STATUS_SQL}) = ANY(?)`, list);
    }
    if (q.since !== undefined) {
      if (!isDate(q.since))
        throw badRequest('since: ISO огноо (жишээ 2026-12-01T00:00:00Z)');
      add(
        `GREATEST(e."createdAt", e."userStartDate", e."userEndDate") >= ?`,
        new Date(q.since),
      );
    }
    const from = `FROM exam e JOIN "userService" s ON s.id = e."serviceId" WHERE ${where.join(' AND ')}`;
    const [{ count }] = await this.ds.query(
      `SELECT count(*)::int AS count ${from}`,
      args,
    );
    const data = await this.ds.query(
      `SELECT e.code, e."serviceId", e."assessmentId", e."assessmentName", e.email, e.firstname, e.lastname, e.phone,
              e."startDate", e."endDate", e."userStartDate" AS "startedAt", e."userEndDate" AS "completedAt",
              e."createdAt", ${STATUS_SQL} AS status,
              EXISTS (SELECT 1 FROM result r WHERE r.code = e.code) AS "hasResult"
         ${from} ORDER BY e.id DESC LIMIT ${limit} OFFSET ${offset}`,
      args,
    );
    return { data, count, page, limit };
  }

  /** Дууссан шалгалтуудын үр дүн (дууссан огноогоор өсөх) — `since`-ээр зөвхөн шинийг татна. */
  async results(
    org: OrgCaller,
    q: { serviceId?: any; since?: any; page?: any; limit?: any; code?: string },
  ) {
    const { limit, page, offset } = paging(q);
    const where = [
      `s."userId" = $1`,
      `e."userEndDate" IS NOT NULL`,
      `COALESCE(e."isPreview", false) = false`,
      LIVE,
    ];
    const args: any[] = [org.id];
    const add = (sql: string, v: any) => {
      args.push(v);
      where.push(sql.replace('?', `$${args.length}`));
    };
    if (q.code !== undefined) add(`e.code = ?`, String(q.code));
    if (q.serviceId !== undefined && q.serviceId !== '')
      add(`e."serviceId" = ?`, +q.serviceId);
    if (q.since !== undefined) {
      if (!isDate(q.since))
        throw badRequest('since: ISO огноо (жишээ 2026-12-01T00:00:00Z)');
      add(`e."userEndDate" > ?`, new Date(q.since));
    }
    const from = `FROM exam e JOIN "userService" s ON s.id = e."serviceId"
      JOIN LATERAL (SELECT * FROM result r WHERE r.code = e.code AND r."parentId" IS NULL ORDER BY r.id DESC LIMIT 1) r ON true
      WHERE ${where.join(' AND ')}`;
    const [{ count }] = await this.ds.query(
      `SELECT count(*)::int AS count ${from}`,
      args,
    );
    const rows = await this.ds.query(
      `SELECT e.code, e."serviceId", e."assessmentId", e."assessmentName", e.email, e.firstname, e.lastname, e.phone,
              e."userStartDate" AS "startedAt", e."userEndDate" AS "completedAt",
              r.id AS "resultId", r.type, r.total, r.point, r.result, r.segment, r.value, r."limit", r.duration
         ${from} ORDER BY e."userEndDate" ASC, e.id ASC LIMIT ${limit} OFFSET ${offset}`,
      args,
    );
    const details = rows.length
      ? await this.ds.query(
          `SELECT "resultId", category, value, cause FROM "resultDetail" WHERE "resultId" = ANY($1) ORDER BY id`,
          [rows.map((r) => r.resultId)],
        )
      : [];
    const data = rows.map(
      ({
        resultId,
        type,
        total,
        point,
        result,
        segment,
        value,
        limit: lim,
        duration,
        ...exam
      }) => ({
        ...exam,
        result: {
          type,
          total,
          point: point == null ? null : Number(point),
          result,
          segment,
          value,
          limit: lim,
          duration,
        },
        details: details
          .filter((d) => d.resultId === resultId)
          .map(({ resultId: _r, ...d }) => d),
      }),
    );
    return { data, count, page, limit };
  }

  /** Hire Client-ийн "Hire-аас нэмэх" хайлт (шинэ нь эхэнд, 20 хүртэл). completed = results-аар гарах тоо. */
  async organizations(q?: string) {
    const term = String(q ?? '')
      .trim()
      .slice(0, 100);
    const args: any[] = [Role.organization];
    let filter = '';
    if (term) {
      args.push(`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, term);
      filter = `AND (u."organizationName" ILIKE $2 OR u.email ILIKE $2 OR u.id::text = $3)`;
    }
    return this.ds.query(
      `SELECT u.id, u."organizationName" AS name, u.email,
              (SELECT count(*)::int FROM exam e JOIN "userService" s ON s.id = e."serviceId"
                WHERE s."userId" = u.id AND e."userEndDate" IS NOT NULL AND COALESCE(e."isPreview", false) = false AND ${LIVE}
                  AND EXISTS (SELECT 1 FROM result r WHERE r.code = e.code AND r."parentId" IS NULL)) AS completed
         FROM users u WHERE u.role = $1 ${filter} ORDER BY u.id DESC LIMIT 20`,
      args,
    );
  }

  reportConfigs() {
    return listClientReports(this.ds);
  }

  /** Hire Client-ийн админы raw: байгууллагын тухайн тестийн дууссан шалгалт бүрийн асуулт тус бүрийн хариулт. */
  async answers(org: OrgCaller, assessmentId: any) {
    const aid = Number(assessmentId);
    if (!Number.isInteger(aid) || aid <= 0)
      throw badRequest('assessmentId шаардлагатай.');
    const people = await this.ds.query(
      `SELECT e.id, e.code, e."assessmentName", e."userEndDate" AS "completedAt",
              COALESCE(NULLIF(e.email, ''), u.email) AS email, COALESCE(NULLIF(e.lastname, ''), u.lastname) AS lastname,
              COALESCE(NULLIF(e.firstname, ''), u.firstname) AS firstname, COALESCE(NULLIF(e.phone, ''), u.phone) AS phone
         FROM exam e JOIN "userService" s ON s.id = e."serviceId" LEFT JOIN users u ON u.id = e."userId"
        WHERE s."userId" = $1 AND e."assessmentId" = $2 AND e."userEndDate" IS NOT NULL
          AND COALESCE(e."isPreview", false) = false AND ${LIVE}
        ORDER BY e."userEndDate", e.id`,
      [org.id, aid],
    );
    const cells: AnswerCell[] = people.length
      ? await this.ds.query(ANSWERS_SQL, [people.map((p) => p.id)])
      : [];
    const { columns, answersOf } = pivotAnswers(cells);
    return {
      assessmentId: aid,
      name: people[0]?.assessmentName ?? null,
      columns,
      rows: people.map(({ id, assessmentName: _n, ...p }) => ({
        ...p,
        answers: answersOf(id),
      })),
    };
  }

  async result(org: OrgCaller, code: string) {
    const { data } = await this.results(org, { code, limit: 1 });
    if (!data.length) {
      throw new NotFoundException(
        'Үр дүн олдсонгүй (код буруу, танд хамааралгүй, эсвэл шалгалт дуусаагүй).',
      );
    }
    return data[0];
  }

  /** PDF-ийн өмнө: код энэ байгууллагынх эсэх (бусдынх бол 404 — оршин буйг ч мэдэгдэхгүй). */
  async assertOwnsExam(org: OrgCaller, code: string) {
    const [row] = await this.ds.query(
      `SELECT 1 FROM exam e JOIN "userService" s ON s.id = e."serviceId" WHERE e.code = $1 AND s."userId" = $2 AND ${LIVE}`,
      [String(code), org.id],
    );
    if (!row) throw new NotFoundException('Шалгалт олдсонгүй.');
  }

  async invite(
    org: OrgCaller,
    dto: {
      serviceId: number;
      people: {
        email: string;
        firstname?: string;
        lastname?: string;
        phone?: string;
        visible?: boolean;
      }[];
      sms?: boolean;
      noEmail?: boolean;
      startDate?: string;
      endDate?: string;
    },
  ) {
    const people = Array.isArray(dto?.people) ? dto.people : [];
    if (!Number.isInteger(+dto?.serviceId) || dto?.serviceId == null)
      throw badRequest('serviceId шаардлагатай.');
    if (people.length < 1 || people.length > MAX_INVITES)
      throw badRequest(`people: 1-${MAX_INVITES} хүн.`);
    const bad = people.filter(
      (x) =>
        typeof x?.email !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.email.trim()),
    );
    if (bad.length)
      throw badRequest(`И-мэйл буруу: ${bad.map((x) => x?.email).join(', ')}`);
    for (const k of ['startDate', 'endDate'] as const) {
      if (dto[k] !== undefined && !isDate(dto[k]))
        throw badRequest(`${k}: ISO огноо`);
    }

    // Эзэмшил + үлдэгдэл (атомар) createExam дотор шалгагдана.
    const codes: string[] = await this.userServices.createExam(
      {
        service: +dto.serviceId,
        count: people.length,
        startDate: dto.startDate ? new Date(dto.startDate) : undefined,
        endDate: dto.endDate ? new Date(dto.endDate) : undefined,
      },
      org.id,
      Role.organization,
    );
    const links = people.map((x, i) => ({
      code: codes[i],
      email: x.email.trim().toLowerCase(),
      firstname: x.firstname ?? '',
      lastname: x.lastname ?? '',
      phone: x.phone ?? '',
      visible: x.visible ?? true,
    }));
    const sent = await this.userServices.sendLinkToMail(
      { links, sms: !!dto.sms, noEmail: !!dto.noEmail },
      undefined,
      org.id,
    );
    const failed = new Set((sent.failures ?? []).map((f) => f.email));
    // `success` түлхүүргүй буцаана: PostInterceptor `success:false`-ийг алдаа болгож задаргааг хаядаг.
    return {
      invites: links.map(({ code, email }) => ({
        code,
        email,
        sent: !failed.has(email),
      })),
      processed: sent.processed,
      failed: sent.failed,
      failures: sent.failures,
    };
  }
}
