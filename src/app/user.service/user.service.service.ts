import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { generateQrWithLogo } from 'src/utils/qr.util';
import {
  CreateExamServiceDto,
  CreateUserServiceDto,
  ScheduleDto,
  SendLinkToEmail,
  SendLinkToEmails,
} from './dto/create-user.service.dto';
import { UserServiceDao } from './user.service.dao';
import { BaseService } from 'src/base/base.service';
import { TransactionDao } from '../payment/dao/transaction.dao';
import { ExamService } from '../exam/exam.service';
import { UserDao } from '../user/user.dao';
import { AssessmentDao } from '../assessment/dao/assessment.dao';
import { QpayService } from '../payment/qpay.service';
import {
  AssessmentAudience,
  AssessmentStatus,
  generatePassword,
  PaymentStatus,
  PaymentType,
} from 'src/base/constants';
import { Admins, Role } from 'src/auth/guards/role/role.enum';
import { UserServiceEntity } from './entities/user.service.entity';
import { PaymentDao } from '../payment/dao/payment.dao';
import { ExamDao } from '../exam/dao/exam.dao';
import { ResultDao } from '../exam/dao/result.dao';
import { BarimtService } from '../barimt/barimt.service';
import { PaginationDto } from 'src/base/decorator/pagination';
import * as bcrypt from 'bcryptjs';
import { saltOrRounds } from '../user/user.service';
import { EmailService } from '../email/email.service';
import { AuthService } from 'src/auth/auth.service';
import { effectiveShowResult } from './show-result';
import {
  COUPON_BUTTON,
  couponLink,
  DEFAULT_SUBJECTS,
  DEFAULT_TEMPLATES,
  fillHtml,
  unwrapVars,
  examLink,
  fillTemplate,
  MessageTemplates,
  sendSkytelSms,
  SMS_MAX,
  TEMPLATE_KEYS,
  renderSms,
  normalizePhone,
  smsError,
  toSmsText,
  ubDateTime,
  VAR_RE,
  escapeHtml,
} from './message-template';
import { signUnsubToken } from 'src/utils/email-token';
import { CouponService } from '../coupon/coupon.service';
import { MessageDraftDao } from './message-draft.dao';
import { MessageScheduleDao } from './message-schedule.dao';
import { MessageDraftEntity } from './entities/message-draft.entity';
import { MessageScheduleEntity } from './entities/message-schedule.entity';
import { ExamEntity } from '../exam/entities/exam.entity';
import {
  checkQrExpiry,
  parseQrExpiry,
  signQrExpiry,
} from 'src/utils/qr-expiry';
/** Сануулгын нөхцөл: дуусгаагүй бүх хүн | огт эхлээгүй хүн. */
const REMIND_CONDITIONS = ['notFinished', 'notStarted'];
const DAY_MS = 24 * 3600_000;

/** №8: нэг удаагийн "Эрх нэмэх"-ийн дээд хэмжээ (буруу оруулалт / хэтрэлтээс сэргийлнэ). */
export const MAX_TOPUP_COUNT = 1000;

@Injectable()
export class UserServiceService extends BaseService {
  constructor(
    private dao: UserServiceDao,
    private transactionDao: TransactionDao,
    private paymentDao: PaymentDao,
    private examService: ExamService,
    private examDao: ExamDao,
    private userDao: UserDao,
    private assessmentDao: AssessmentDao,
    @Inject(forwardRef(() => EmailService))
    private mailer: EmailService,
    private qpay: QpayService,
    private result: ResultDao,
    private barimt: BarimtService,
    @Inject(forwardRef(() => AuthService))
    private authService: AuthService,
    private drafts: MessageDraftDao,
    private schedules?: MessageScheduleDao,
    private coupons?: CouponService,
  ) {
    super();
  }
  public async create(dto: CreateUserServiceDto, user: any) {
    const assessment = await this.assessmentDao.findOne(dto.assessment);
    const role = +user['role'];
    // Admin-ийн "зөвхөн энэ байгууллагад" toggle нь status=ONLY + owner тавьдаг (audience-д хүрдэггүй).
    if (
      assessment.audience == AssessmentAudience.ORGANIZATION ||
      assessment.status == AssessmentStatus.ONLY
    ) {
      if (role == Role.organization) {
        if (assessment?.owner?.id != user['id'])
          throw new HttpException(
            'Тест авах эрхгүй байна.',
            HttpStatus.BAD_REQUEST,
          );
      } else {
        throw new HttpException(
          'Тестийг зөвхөн урилгаар авна.',
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    // ⚠️ count-ыг шалгахгүй байсан: сөрөг count → сөрөг үнэ → байгууллагын
    // wallet-д мөнгө НЭМЭГДЭЖ, 0 → үнэгүй SUCCESS болдог байв.
    const count = Number(dto.count);
    if (!Number.isInteger(count) || count < 1) {
      throw new HttpException(
        'Тестийн тоо буруу байна.',
        HttpStatus.BAD_REQUEST,
      );
    }
    dto.count = count;
    const price = assessment.price * dto.count;
    // №8: wallet-ийг JWT-д хадгалагдсан (хуучирсан байж болох) утгаар шалгаж, read-modify-write-аар
    // хасдаг байсан → зэрэг хүсэлтээр давхар зарцуулах боломжтой. Одоо DB-ээс АТОМАР хасна.
    let debited = false;
    if (+user['role'] == Role.organization && price > 0) {
      if (!(await this.userDao.debitWallet(+user['id'], price))) {
        throw new HttpException(
          'Үлдэгдэл хүрэлцэхгүй байна.',
          HttpStatus.PAYMENT_REQUIRED,
        );
      }
      debited = true;
    }
    let res: UserServiceEntity;
    try {
      res = await this.dao.create(
        { ...dto, usedUserCount: 0, user: user['id'] },
        price,
      );
    } catch (error) {
      if (debited) await this.userDao.updateWallet(+user['id'], price);
      throw error;
    }
    let invoice = null;
    if (+user['role'] == Role.organization) {
      // Байгуулллага wallet-аар шууд төлдөг — QPay invoice шаардлагагүй
      await this.transactionDao.create(
        {
          price: assessment.price,
          assesmentName: assessment.name,
          assessment: assessment.id,
          count: dto.count,
          service: res.id,
          user: +user['id'],
        },
        2,
      );
      // (wallet дээр `debitWallet`-ээр аль хэдийн хасагдсан)
      // Wallet-аар шууд төлсөн тул status-ийг SUCCESS болгоно
      if (price > 0) {
        await this.dao.updateStatus(res.id, PaymentStatus.SUCCESS);
      }
    } else if (price > 0) {
      // Байгуулллага биш хэрэглэгч QPay-аар төлнө
      invoice = await this.qpay.createInvoice(price, res.id, +user['id']);
      // Төлбөрийг зөвхөн энэ invoice-аар баталгаажуулахын тулд мөрөнд холбоно.
      if (invoice?.invoice_id) {
        await this.dao.setInvoiceId(res.id, `${invoice.invoice_id}`);
        res.qpayInvoiceId = `${invoice.invoice_id}`;
      }
    }
    return {
      data: res,
      invoice,
    };
  }
  // Өмнө нь нэвтэрсэн дурын хэрэглэгч бусдын и-баримтыг serviceId-аар нь татаж чаддаг байв.
  public async getEbarimt(id: number, user: { id: number; role: number; email: string }) {
    if (!Admins.includes(+user.role)) {
      const service = await this.dao.findForPayment(id);
      if (!service || +service.user?.id !== +user.id) {
        throw new HttpException('И-баримт олдсонгүй.', HttpStatus.NOT_FOUND);
      }
    }
    return await this.barimt.getBarimt(id, user.email);
  }
  public async deleteEbarimt(id: number) {
    return await this.barimt.deleteReceipt(id);
  }

  /**
   * Төлбөр баталгаажсаны дараах бүртгэл (payment, transaction, e-barimt).
   *
   * ⚠️ ЗӨВХӨН `dao.claimSuccess`-ээр PENDING → SUCCESS болгосон ганц дуудлагаас
   * дуудна — callback + polling зэрэг ирсэн ч давхар бүртгэл үүсэхгүй.
   * Хэрэглэгчийг URL-аас биш мөрийн эзэмшигчээс (`service.user`) авна.
   */
  private async recordPayment(service: UserServiceEntity, amount: number) {
    const user = service.user.id;
    await this.paymentDao.create({
      method: PaymentType.QPAY,
      totalPrice: amount,
      user: user,
      message: `Худалдан авалт хийсэн.-${service.id}`,
      assessment: service.assessment.id,
    });
    await this.transactionDao.create(
      {
        assessment: service.assessment.id,
        price: amount,
        count: -1,
        service: service.id,
        user: user,
      },
      2,
    );
    if (service.assessment.price && service.assessment.price > 0) {
      await this.barimt.restReceipt(
        {
          billIdSuffix: service.id.toString(),
          reportMonth: null,
          receipts: [
            {
              items: [
                {
                  name: service.assessment.name,
                  qty: service.count,
                  unitPrice: service.assessment.price,
                  totalCityTax: 2,
                  totalVAT: 10,
                  classificationCode: service.assessment.classificationCode,
                },
              ],
            },
          ],
          payments: [
            {
              code: 'BANK_TRANSFER',
              status: 'PAID',
              paidAmount: amount,
              data: {
                easy: true,
              },
            },
          ],
        },
        service.user,
        amount,
        service.id,
      );
    }
  }

  /**
   * userService-ийн QPay төлбөрийг баталгаажуулж, төлөгдсөн бол SUCCESS болгоно.
   * Callback ба polling хоёул ЭНЭ нэг логикийг ашиглана. Идемпотент.
   *
   * ⚠️ Төлбөрийг мөрийн ӨӨРИЙН `qpayInvoiceId`-аар QPay-с асууна; URL / query-ээр
   * ирсэн өөр id-д итгэхгүй, төлсөн дүн `price`-аас бага бол нээхгүй.
   * Хуучин мөр (`qpayInvoiceId` = null, энэ засвараас өмнө үүссэн) зөвхөн
   * polling-оор, клиентийн өгсөн invoice-г ӨӨР мөрөнд холбогдоогүй бол
   * дүн шалгаад хүлээн авна (амжилттай бол тэр invoice-г мөрөнд холбоно).
   *
   * @returns 'settled' — одоо SUCCESS болголоо; 'already' — өмнө нь SUCCESS;
   *          'unpaid' — төлөгдөөгүй / дутуу төлсөн / төлөх боломжгүй.
   */
  private async confirmPending(
    service: UserServiceEntity,
    clientInvoiceId?: string,
  ): Promise<'settled' | 'already' | 'unpaid'> {
    if (service.status === PaymentStatus.SUCCESS) return 'already';
    if (service.status !== PaymentStatus.PENDING) return 'unpaid';

    let invoiceId = service.qpayInvoiceId;
    let bind = false;
    if (!invoiceId) {
      if (!clientInvoiceId) return 'unpaid';
      // Өөр мөрөнд аль хэдийн холбогдсон invoice-аар энэ мөрийг нээхгүй.
      if (await this.dao.findByInvoice(clientInvoiceId)) return 'unpaid';
      invoiceId = clientInvoiceId;
      bind = true;
    }

    const payment: any = await this.qpay.checkPayment(invoiceId);
    const paid = +(payment?.paid_amount ?? 0);
    // ⚠️ Дутуу төлбөрөөр нээхгүй (underpayment хамгаалалт).
    if (paid <= 0 || paid < service.price) return 'unpaid';

    const claimed = await this.dao.claimSuccess(
      service.id,
      bind ? invoiceId : undefined,
    );
    if (!claimed) return 'already'; // зэрэгцээ дуудлага аль хэдийн баталгаажуулсан
    await this.recordPayment(claimed, paid);
    return 'settled';
  }

  private assertServiceId(id: number) {
    // userService.id нь int4 — хэт том / буруу утга DB-д алдаа (500) өгөхөөс өмнө таслана.
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
      throw new HttpException('Нэхэмжлэх олдсонгүй.', HttpStatus.NOT_FOUND);
    }
  }

  /**
   * QPay callback (нэвтрэлтгүй, public). `invoice` = userService.id.
   * URL-ийн `user`, `qpay_payment_id`-д итгэхгүй (зөвхөн лог): төлбөрийг мөрийн
   * өөрийн `qpayInvoiceId`-аар QPay-с дахин асууж баталгаажуулна.
   */
  public async checkCallback(
    _user: number,
    paymentId: string,
    invoice: number,
  ) {
    this.assertServiceId(invoice);
    const service = await this.dao.findForPayment(invoice);
    if (!service) {
      throw new HttpException('Нэхэмжлэх олдсонгүй.', HttpStatus.NOT_FOUND);
    }

    // Хуучин мөр (invoice хадгалаагүй): callback-д итгэх баталгаа байхгүй —
    // polling (checkPayment) дуустал хүлээнэ.
    if (service.status === PaymentStatus.PENDING && !service.qpayInvoiceId) {
      console.log(
        `[userService] QPay callback #${service.id}: хуучин мөр (invoice-гүй), алгасав`,
      );
      return { paid: false };
    }

    const result = await this.confirmPending(service);
    const pid = `${paymentId ?? ''}`.replace(/[^\w-]/g, '').slice(0, 64);
    console.log(
      `[userService] QPay callback #${service.id} result=${result} payment=${pid}`,
    );
    if (result === 'settled') {
      try {
        await this.barimt.getBarimt(service.id, service.user.email);
      } catch (e) {
        console.error('[userService] e-barimt илгээхэд алдаа:', e?.message);
      }
    }
    return { paid: result !== 'unpaid' };
  }

  /**
   * Нэвтэрсэн хэрэглэгчийн polling. `code` = QPay invoice_id (клиентээс) эсвэл
   * 'NONE' (төлбөргүй / wallet-аар төлсөн — зөвхөн e-barimt авна).
   * ⚠️ Зөвхөн тухайн userService-ийн эзэмшигч (эсвэл админ) шалгана.
   */
  public async checkPayment(
    id: number,
    code: string,
    user: number,
    email: string,
    role?: number,
  ) {
    this.assertServiceId(id);
    const service = await this.dao.findForPayment(id);
    const isAdmin = Admins.includes(+role as Role);
    if (!service || (!isAdmin && service.user?.id !== user)) {
      throw new HttpException('Нэхэмжлэх олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    if (code == 'NONE') {
      return await this.barimt.getBarimt(id, email); // эзэмшлийг дээр шалгасан
    }
    const result = await this.confirmPending(service, code);
    return result !== 'unpaid';
  }

  // public async

  private normalizeSortDir(sortDir?: string): 'ASC' | 'DESC' {
    return `${sortDir ?? 'DESC'}`.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  }

  private sortExamLikeItems<T extends Record<string, any>>(
    items: T[],
    sortBy?: string,
    sortDir?: string,
  ) {
    const direction = this.normalizeSortDir(sortDir) === 'ASC' ? 1 : -1;
    const getValue = (item: T) => {
      switch (sortBy) {
        case 'assessmentName':
          return `${item.assessment?.name ?? item.assessmentName ?? ''}`.toLowerCase();
        case 'endDate':
          return new Date(item.endDate ?? 0).getTime();
        case 'startDate':
          return new Date(item.startDate ?? 0).getTime();
        case 'userStartDate':
          return new Date(item.userStartDate ?? 0).getTime();
        case 'userEndDate':
          return new Date(item.userEndDate ?? 0).getTime();
        case 'createdAt':
        default:
          return new Date(item.createdAt ?? 0).getTime();
      }
    };

    return [...items].sort((a, b) => {
      const left = getValue(a);
      const right = getValue(b);

      if (left === right) {
        return 0;
      }

      return left > right ? direction : -direction;
    });
  }

  private async getResultMap(codes: string[]) {
    return new Map(
      (await this.result.findByCodes(codes)).map((item) => [item.code, item]),
    );
  }

  public async findByUser(
    assId: number,
    id: number,
    email: string,
    pg: PaginationDto,
    status?: number,
    examStatus?: string,
  ) {
    const {
      data: ownedServices,
      count,
      total,
    } = await this.dao.findByUser(assId, id, 0, pg, status, examStatus);

    const ownedExamCodes = new Set<string>();
    for (const service of ownedServices) {
      for (const exam of service.exams ?? []) {
        if (exam.code) {
          ownedExamCodes.add(exam.code);
        }
      }
    }

    const resultMap = await this.getResultMap([...ownedExamCodes]);

    const data = ownedServices.map((service) => {
      const { exams, user, ...body } = service;

      return {
        ...body,
        user,
        exams: (exams ?? []).map((exam) => ({
          ...exam,
          result: resultMap.get(exam.code) ?? null,
        })),
      };
    });

    return {
      data,
      count,
      total,
      page: pg?.page ?? 1,
      limit: pg?.limit ?? 20,
      totalPages: Math.ceil(total / (pg?.limit ?? 20)),
      sortBy: pg?.sortBy,
      sortDir: pg?.sortDir,
    };
    // const exams = await this.examDao.findAll(assId, email);
    // const res = [];
    // for (const exam of exams) {
    //   const result = await this.result.findOne(exam.code);
    //   const service = await this.dao.findByUser(assId, id, exam.service.id);
    //   res.push({
    //     ...exam,
    //     result: result,
    //     invited: service.length == 0,
    //   });
    // }
    // return res;
  }

  public async findInvitedByUser(
    assId: number,
    id: number,
    email: string,
    pg: PaginationDto,
    examStatus?: string,
  ) {
    const { data, count, total, page, limit, sortBy, sortDir } =
      await this.examDao.findInvitedByUser(id, email, assId, pg, examStatus);
    const resultMap = await this.getResultMap(data.map((item) => item.code));

    return {
      data: this.sortExamLikeItems(
        data.map((item) => ({
          ...item,
          result: resultMap.get(item.code) ?? null,
        })),
        sortBy,
        sortDir,
      ),
      count,
      total,
      page,
      limit,
      sortBy,
      sortDir,
    };
  }

  public async createExam(dto: CreateExamServiceDto, id: number, role: number) {
    const service = await this.dao.findOne(dto.service);
    // Бусдын үйлчилгээнээс код гаргаж суудлыг нь зарцуулахаас сэргийлнэ (admin-аас бусад).
    if (!service || (!Admins.includes(+role as Role) && service.user?.id !== id))
      throw new HttpException(
        'Худалдан авалт олдсонгүй',
        HttpStatus.BAD_REQUEST,
      );
    const n = Number(dto.count);
    if (!Number.isInteger(n) || n < 1) {
      throw new HttpException('Тестийн тоо буруу байна.', HttpStatus.BAD_REQUEST);
    }
    // №8: шалгалт + нэмэлтийг АТОМАР захиална (зэрэг хүсэлтээр квотоос хэтрэхгүй).
    if (!(await this.dao.reserveSeats(dto.service, n, true))) {
      throw new HttpException(
        'Үлдэгдэл хүрэлцэхгүй байна.',
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    const settled = await Promise.allSettled(
      Array.from({ length: n }, (_, i) => i + 1).map(async () => {
        return this.examService.create(
          {
            endDate: dto.endDate,
            service: dto.service,
            created: service.user?.id,
            startDate: dto.startDate,
            assessment: service.assessment,
          },
          service.user ? (role == Role.client ? service.user : null) : null,
        );
      }),
    );
    // Үүсээгүй exam-ийн суудлыг буцаана (үүссэн exam бүр суудал эзэлсэн хэвээр).
    const failed = settled.filter((r) => r.status === 'rejected');
    if (failed.length > 0) {
      await this.dao.releaseSeats(dto.service, failed.length);
      throw (failed[0] as PromiseRejectedResult).reason;
    }
    const code = settled.map((r) => (r as PromiseFulfilledResult<any>).value);

    return code;
  }

  /** owner = дуудаж буй байгууллагын id; undefined = admin / дотоод дуудлага (шалгахгүй). */
  private async ownedExam(code: string, owner?: number) {
    const exam = await this.examDao.findByCode(code);
    if (!exam) throw new Error(`Код олдсонгүй: ${code}`);
    if (owner != null && exam.service?.user?.id !== owner)
      throw new Error(`Код танд хамаарахгүй: ${code}`);
    return exam;
  }

  /** Идэвхтэй драфтын текст, байхгүй бол default. */
  private draftBody(
    active: Record<string, MessageDraftEntity>,
    key: keyof MessageTemplates,
  ) {
    return active[key]?.body?.trim() ? active[key].body : DEFAULT_TEMPLATES[key];
  }

  /** Admin-ий идэвхтэй драфтууд; илгээгч өөр загвар сонгосон бол түүгээр солино. */
  private async chooseDrafts(
    kind: 'invite' | 'remind' | 'coupon',
    pick: { emailDraft?: number; smsDraft?: number },
  ) {
    const drafts = await this.drafts.getActive();
    for (const [ch, id] of [
      ['Email', pick?.emailDraft],
      ['Sms', pick?.smsDraft],
    ] as const) {
      if (!id) continue;
      const d = Number.isInteger(+id) && (await this.drafts.findOne(+id));
      if (!d || d.type !== `${kind}${ch}`)
        throw new HttpException('Сонгосон загвар олдсонгүй.', HttpStatus.BAD_REQUEST);
      drafts[d.type] = d;
    }
    return drafts;
  }

  /** Урилга / сануулгыг мэйл ба/эсвэл SMS-ээр (байгууллагын драфтаар) илгээнэ. */
  private async notifyExam(
    exam: ExamEntity,
    kind: 'invite' | 'remind',
    opts: {
      email: boolean;
      sms: boolean;
      isNewUser?: boolean;
      password?: string;
      id?: number;
      drafts: Record<string, MessageDraftEntity>;
    },
  ) {
    const org = exam.service?.user;
    const active = opts.drafts;
    const vars = {
      lastname: exam.lastname ?? '',
      firstname: exam.firstname ?? '',
      // Хувь хэрэглэгч урьсан бол байгууллагын нэр байхгүй → нэрээр нь.
      org:
        org?.organizationName ||
        [org?.lastname, org?.firstname].filter(Boolean).join(' '),
      test: exam.assessment?.name ?? exam.assessmentName ?? '',
      deadline: exam.endDate ? ubDateTime(exam.endDate) : '',
      link: examLink(exam.code),
    };

    if (opts.email && exam.email) {
      const remind = kind === 'remind';
      const draft = active[`${kind}Email`];
      await this.mailer.sendInvitation({
        assessment: exam.assessment,
        code: `${exam.code}`,
        firstname: exam.firstname,
        id: opts.id,
        email: exam.email,
        isNewUser: !!opts.isNewUser,
        lastname: exam.lastname,
        phone: exam.phone,
        visible: exam.visible,
        password: opts.password,
        body: fillHtml(this.draftBody(active, `${kind}Email`), vars),
        subject: fillTemplate(draft?.subject || DEFAULT_SUBJECTS[kind], vars),
        button: draft?.button,
        logo: draft?.logo,
        action: remind ? 'sent reminder' : undefined,
      });
    }
    if (opts.sms && exam.phone) {
      await sendSkytelSms(
        exam.phone,
        renderSms(this.draftBody(active, `${kind}Sms`), vars),
      );
    }
  }

  /** Купон эзэмшигчид мэдэгдэх мэйл; холбоос / товч нь web-ийн купоны хуудас руу. */
  public async sendCouponMail(id: number, pick: { emailDraft?: number } = {}) {
    const [coupon] = await this.coupons.list({ id });
    if (!coupon) throw new HttpException('Купон олдсонгүй.', HttpStatus.NOT_FOUND);
    if (coupon.status !== 'active')
      throw new HttpException('Идэвхгүй купоны мэйл илгээх боломжгүй.', HttpStatus.BAD_REQUEST);
    const owner = coupon.owner;
    // Утсаар бүртгүүлсэн хүний `<утас>@hire.mn` нь зохиомол хаяг.
    if (!owner.email || /^\d+@hire\.mn$/.test(owner.email))
      throw new HttpException('Эзэмшигч и-мэйл хаяггүй байна.', HttpStatus.BAD_REQUEST);

    const draft = (await this.chooseDrafts('coupon', pick)).couponEmail;
    const name =
      owner.organizationName ||
      [owner.lastname, owner.firstname].filter(Boolean).join(' ') ||
      owner.email;
    const vars = {
      name,
      deadline: coupon.expiresAt ? `${ubDateTime(coupon.expiresAt)} хүртэл` : 'Хугацаагүй',
      link: couponLink(),
    };
    await this.mailer.sendInvitation({
      code: `coupon-${id}`,
      email: owner.email,
      firstname: owner.firstname,
      lastname: owner.lastname,
      phone: owner.phone,
      visible: true,
      isNewUser: false,
      body: fillHtml(draft?.body?.trim() ? draft.body : DEFAULT_TEMPLATES.couponEmail, vars),
      subject: fillTemplate(draft?.subject || DEFAULT_SUBJECTS.coupon, vars),
      button: draft?.button || COUPON_BUTTON,
      logo: draft?.logo,
      link: vars.link,
      tests: [
        ...coupon.items.map((i) =>
          coupon.total == null ? `${i.name} — ${i.remaining} эрх` : i.name,
        ),
        ...(coupon.total == null
          ? []
          : [`Дээрх тестүүдээс нийт ${coupon.items[0].remaining} эрх`]),
      ],
    });
    return { email: owner.email };
  }

  // ── Admin "Мэйлийн загвар" ─────────────────────────────────────────────
  public async listDrafts() {
    return {
      drafts: await this.drafts.findAll(),
      defaults: DEFAULT_TEMPLATES,
      defaultSubjects: DEFAULT_SUBJECTS,
    };
  }

  /** Илгээх үед сонгох жагсаалт (бүх нэвтэрсэн хэрэглэгчид). */
  public async draftOptions() {
    return (await this.drafts.findAll()).map(({ id, name, type, active }) => ({
      id,
      name,
      type,
      active,
    }));
  }

  /** Хадгалсан загварыг (id-гүй бол үндсэн текстийг) жишээ утгаар харна. */
  public async previewSaved(type: string, id?: number) {
    const d = id ? await this.drafts.findOne(id) : null;
    if (id && !d) throw new HttpException('Загвар олдсонгүй.', HttpStatus.NOT_FOUND);
    return this.previewDraft(d ?? { type });
  }

  /** Урьдчилан харах / шалгахад хэрэглэх жишээ утгууд. */
  private sampleVars(org = 'Hire ХХК') {
    return {
      lastname: 'Бат',
      firstname: 'Болд',
      org,
      test: 'DISC зан төлөвийн тест',
      deadline: '2026.12.31 18:00',
      link: examLink('1'.repeat(17)),
    };
  }

  public async saveDraft(
    dto: {
      name?: string;
      type?: string;
      subject?: string;
      button?: string;
      logo?: string;
      body?: string;
      active?: boolean;
    },
    id?: number,
  ) {
    const bad = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);
    const type = dto?.type as keyof MessageTemplates;
    if (!TEMPLATE_KEYS.includes(type)) throw bad('Загварын төрөл буруу байна.');
    const name = String(dto?.name ?? '').trim();
    if (!name || name.length > 120) throw bad('Загварын нэр оруулна уу (120 хүртэл тэмдэгт).');
    const body = typeof dto?.body === 'string' ? unwrapVars(dto.body) : undefined;
    if (typeof body !== 'string' || !body.replace(/<[^>]*>/g, '').trim() || body.length > 50000)
      throw bad('Мессежийн текст оруулна уу.');
    const isEmail = type.endsWith('Email');
    const subject = isEmail ? String(dto?.subject ?? '').trim() : '';
    if (subject.length > 255) throw bad('Гарчиг 255 тэмдэгтээс хэтэрч болохгүй.');
    const button = isEmail ? String(dto?.button ?? '').trim() : '';
    if (button.length > 60) throw bad('Товчны текст 60 тэмдэгтээс хэтэрч болохгүй.');
    const logo = isEmail ? String(dto?.logo ?? '').trim() : '';
    if (logo.length > 255) throw bad('Логоны холбоос хэт урт байна.');
    if (isEmail && !/\{(button|link)\}/.test(body))
      throw bad('И-мэйлд товч {button} эсвэл холбоос {link} заавал байх ёстой.');
    if (body.includes('{/account}') && !/\{account\}[\s\S]*\{\/account\}/.test(body))
      throw bad('Шинэ хэрэглэгчийн хэсэг {account} … {/account} дарааллаар байх ёстой.');
    if (!isEmail) {
      if (!body.includes('{link}'))
        throw bad('SMS драфтад тестийн холбоос {link} заавал байх ёстой.');
      // ~30 тэмдэгт байгууллагын нэрээр шалгана ({test} тайрагдана).
      const len = renderSms(body, this.sampleVars('x'.repeat(30))).length;
      if (len > SMS_MAX)
        throw bad(
          `SMS драфт хувьсагч орлуулсны дараа ~${len} тэмдэгт болж байна (${SMS_MAX} хүртэл). Богиносгоно уу.`,
        );
    }
    if (id && !(await this.drafts.findOne(id)))
      throw new HttpException('Загвар олдсонгүй.', HttpStatus.NOT_FOUND);
    return this.drafts.save({
      ...(id ? { id } : {}),
      name,
      type,
      subject: subject || null,
      button: button || null,
      logo: logo || null,
      body,
      active: !!dto.active,
    });
  }

  public async deleteDraft(id: number) {
    await this.drafts.delete(id);
    return true;
  }

  /** Жишээ утгаар бөглөсөн мэйлийн HTML / SMS текст (илгээхгүй). */
  public async previewDraft(dto: {
    type?: string;
    subject?: string;
    button?: string;
    logo?: string;
    body?: string;
  }) {
    const type = TEMPLATE_KEYS.includes(dto?.type as any)
      ? (dto.type as keyof MessageTemplates)
      : 'inviteEmail';
    const kind = type.replace(/(Email|Sms)$/, '') as keyof typeof DEFAULT_SUBJECTS;
    const coupon = kind === 'coupon';
    const vars = {
      ...this.sampleVars(),
      ...(coupon
        ? { name: 'Hire ХХК', deadline: '2026.12.31 23:59 хүртэл', link: couponLink() }
        : {}),
    };
    const body = typeof dto?.body === 'string' && dto.body.trim() ? dto.body : DEFAULT_TEMPLATES[type];
    if (!type.endsWith('Email')) {
      const text = renderSms(body, vars);
      return { text, length: text.length, max: SMS_MAX };
    }
    return {
      subject: fillTemplate(dto?.subject?.trim() || DEFAULT_SUBJECTS[kind], vars),
      html: this.mailer.previewInvitation({
        // Урилгад {account} хаана гарахыг харуулахын тулд шинэ хэрэглэгч гэж үзнэ.
        isNewUser: kind === 'invite',
        email: 'bold@example.mn',
        password: 'Hire1234',
        code: '1'.repeat(17),
        assessment: {
          name: vars.test,
          description: 'Тестийн товч тайлбар энд харагдана.',
          usage: 'Тестийн хэрэглээ энд харагдана.',
          measure: 'Хэмжих зүйлс энд харагдана.',
          advice: '<p>Асуумжид хариулах заавар энд харагдана.</p>',
        } as any,
        body: fillHtml(body, vars),
        button: dto?.button?.trim() || (coupon ? COUPON_BUTTON : undefined),
        ...(coupon
          ? { link: vars.link, tests: [`${vars.test} — 10 эрх`, 'MBTI зан төлөвийн тест — 10 эрх'] }
          : {}),
        logo: dto?.logo?.trim(),
      }),
    };
  }

  /**
   * Admin масс SMS: {багана}-г мөр бүрийн утгаар орлуулна (жишээ нь хүн бүрт өөр {link}).
   * dryRun = зөвхөн шалгаж, илгээх текстийг буцаана. Хариу recipients-ийн дарааллаар.
   */
  public async bulkSms(dto: {
    text?: string;
    recipients?: Record<string, unknown>[];
    dryRun?: boolean;
  }) {
    const tpl = String(dto?.text ?? '');
    const rows = Array.isArray(dto?.recipients) ? dto.recipients.slice(0, 50) : [];
    if (!tpl.trim() || !rows.length)
      throw new HttpException('Мессеж болон хүлээн авагч оруулна уу.', HttpStatus.BAD_REQUEST);
    const results: { phone: string; text: string; error?: string }[] = [];
    for (const row of rows) {
      // Хоосон нүдийг утгагүйд тооцно → "Утга байхгүй" (холбоосгүй SMS явуулахгүй).
      const vars = Object.fromEntries(
        Object.entries(row ?? {})
          .map(([k, v]) => [k, String(v ?? '').trim()])
          .filter(([, v]) => v),
      );
      const phone = normalizePhone(vars.phone);
      const filled = fillTemplate(tpl, vars);
      const text = toSmsText(filled);
      const missing = filled.match(VAR_RE)?.[0];
      let error = missing ? `Утга байхгүй: ${missing}` : smsError(phone, text);
      if (!error && !dto.dryRun)
        error = await sendSkytelSms(phone, text).then(
          () => undefined,
          (e) => e?.message?.slice(0, 300) || 'SMS илгээж чадсангүй',
        );
      results.push({ phone, text, ...(error ? { error } : {}) });
    }
    const failed = results.filter((r) => r.error).length;
    return { sent: dto.dryRun ? 0 : results.length - failed, failed, results };
  }

  /** Тест бөглөж дуусгаагүй, хугацаа нь дуусаагүй шалгуулагчдад сануулга. */
  public async remind(
    dto: {
      codes: string[];
      email?: boolean;
      sms?: boolean;
      emailDraft?: number;
      smsDraft?: number;
      /** notFinished (default) | notStarted — илгээх мөчид шалгана. */
      condition?: string;
    },
    owner?: number,
  ) {
    const codes = [...new Set((dto.codes ?? []).map(String))].slice(0, 1000);
    const drafts = await this.chooseDrafts('remind', dto);
    let processed = 0;
    let skipped = 0;
    const failures: { code: string; error: string }[] = [];
    for (const code of codes) {
      try {
        const exam = await this.ownedExam(code, owner);
        if (
          exam.userEndDate ||
          (dto.condition === 'notStarted' && exam.userStartDate) ||
          (exam.endDate && new Date(exam.endDate).getTime() < Date.now())
        ) {
          skipped++;
          continue;
        }
        await this.notifyExam(exam, 'remind', {
          email: !!dto.email,
          sms: !!dto.sms,
          drafts,
        });
        processed++;
      } catch (err: any) {
        failures.push({ code, error: err?.message?.slice(0, 500) || 'unknown' });
      }
    }
    return {
      success: failures.length === 0,
      processed,
      skipped,
      failed: failures.length,
      failures: failures.length ? failures : undefined,
    };
  }

  public async sendLinkToMail(
    dto: SendLinkToEmails,
    id?: number,
    owner?: number,
  ) {
    const links = dto.links || [];
    if (links.length === 0) {
      return { success: true, processed: 0, failed: 0 };
    }

    // Bounded concurrency to avoid bursting DB / Resend when many invites
    // are submitted in quick succession (e.g. 50 x 3 batches).
    const CONCURRENCY = 3;
    const drafts = await this.chooseDrafts('invite', dto);

    const processOne = async (email: SendLinkToEmail) => {
      const exam = await this.ownedExam(email.code, owner);
      await this.examService.updateExamByCode(email.code, {
        email: email.email,
        firstname: email.firstname,
        lastname: email.lastname,
        phone: email.phone,
        visible: email.visible,
      });

      const existingUser = await this.userDao.findByEmail(email.email);
      const isNewUser = !existingUser;
      let generatedPassword = '';
      if (isNewUser) {
        generatedPassword = generatePassword();
        const password = await bcrypt.hash(generatedPassword, saltOrRounds);
        try {
          await this.userDao.add({
            email: email.email,
            firstname: email.firstname,
            lastname: email.lastname,
            role: Role.client,
            wallet: 0,
            password,
          });
        } catch (err) {
          // Likely a race with a concurrent invite for the same email —
          // ignore unique-violation and treat as existing user.
          // eslint-disable-next-line no-console
          console.warn(
            `userDao.add race for ${email.email}: ${err?.message || err}`,
          );
        }
      }

      await this.notifyExam(
        {
          ...exam,
          email: email.email,
          firstname: email.firstname,
          lastname: email.lastname,
          phone: email.phone,
          visible: email.visible,
        },
        'invite',
        {
          email: !dto.noEmail,
          sms: !!dto.sms,
          isNewUser,
          password: generatedPassword,
          id,
          drafts,
        },
      );
    };

    let cursor = 0;
    let processed = 0;
    let failed = 0;
    const failures: { email: string; error: string }[] = [];

    const worker = async () => {
      while (cursor < links.length) {
        const idx = cursor++;
        const link = links[idx];
        try {
          await processOne(link);
          processed++;
        } catch (err: any) {
          failed++;
          failures.push({
            email: link?.email,
            error: err?.message?.slice(0, 500) || 'unknown',
          });
          // eslint-disable-next-line no-console
          console.error(`sendLinkToMail failed for ${link?.email}:`, err);
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(CONCURRENCY, links.length) },
      () => worker(),
    );
    await Promise.all(workers);

    return {
      success: failed === 0,
      processed,
      failed,
      failures: failures.length ? failures : undefined,
    };
  }
  // ── Товлосон илгээлт ──────────────────────────────────────────────────
  /** Урилга / сануулгыг sendAt цагт илгээхээр хадгална. Урилгын суудал илгээх мөчид захиалагдана. */
  public async schedule(dto: ScheduleDto, user: { id: number; role: number }) {
    const bad = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);
    const date = (v: unknown) => {
      const d = v ? new Date(v as string) : null;
      return d && !isNaN(d.getTime()) ? d : null;
    };
    // sendAt хоосон = одоо (их хэмжээний урилгыг хөтөчөөр биш серверээр илгээх).
    const sendAt = dto?.sendAt == null ? new Date() : date(dto.sendAt);
    if (!sendAt || sendAt.getTime() < Date.now() - 60_000)
      throw bad('Илгээх цагийг ирээдүйд сонгоно уу.');
    if (sendAt.getTime() > Date.now() + 90 * DAY_MS)
      throw bad('90 хоногоос хол товлох боломжгүй.');
    const kind = dto?.kind;
    if (kind !== 'invite' && kind !== 'remind') throw bad('Төрөл буруу.');
    const email = kind === 'invite' ? !dto.noEmail : !!dto.email;
    if (!email && !dto.sms) throw bad('И-мэйл эсвэл SMS сонгоно уу.');
    await this.chooseDrafts(kind, dto); // буруу загварыг одоо л мэдэгдэнэ
    const owner = Admins.includes(+user.role) ? undefined : +user.id;
    const base = { email, sms: !!dto.sms, emailDraft: dto.emailDraft, smsDraft: dto.smsDraft };

    let payload: Record<string, unknown>;
    let service: number | undefined;
    if (kind === 'remind') {
      const codes = [...new Set((dto.codes ?? []).map(String))];
      if (!codes.length || codes.length > 1000) throw bad('1–1000 шалгуулагч сонгоно уу.');
      const condition = dto.condition ?? 'notFinished';
      if (!REMIND_CONDITIONS.includes(condition)) throw bad('Нөхцөл буруу.');
      const exam = await this.ownedExam(codes[0], owner).catch((e) => {
        throw bad(e.message);
      });
      service = exam.service?.id;
      payload = { ...base, codes, condition };
    } else {
      const links = Array.isArray(dto.links) ? dto.links : [];
      if (!links.length || links.length > 500) throw bad('1–500 шалгуулагч оруулна уу.');
      if (links.some((l) => !/^\S+@\S+\.\S+$/.test(String(l?.email ?? '').trim())))
        throw bad('И-мэйл хаяг буруу байна.');
      const startDate = date(dto.startDate);
      const endDate = date(dto.endDate);
      if (!startDate || !endDate || endDate <= sendAt)
        throw bad('Тест дуусах хугацаа илгээх цагаас хойш байх ёстой.');
      const services = [...new Set((dto.services ?? []).map(Number))].filter((n) => n > 0);
      let left = 0;
      for (const id of services) {
        const svc = await this.dao.findOne(id);
        if (!svc || (owner != null && svc.user?.id !== owner)) throw bad('Тест олдсонгүй.');
        left += svc.count - svc.usedUserCount;
      }
      if (left < links.length)
        throw new HttpException('Үлдэгдэл хүрэлцэхгүй байна.', HttpStatus.PAYMENT_REQUIRED);
      let remind: { sendAt: Date; condition: string } | undefined;
      if (dto.remind) {
        const at = date(dto.remind.sendAt);
        const condition = dto.remind.condition ?? 'notFinished';
        if (!at || at <= sendAt || at >= endDate || !REMIND_CONDITIONS.includes(condition))
          throw bad('Сануулгын цаг урилга илгээх болон тест дуусах хугацааны хооронд байх ёстой.');
        remind = { sendAt: at, condition };
      }
      payload = {
        ...base,
        services,
        startDate,
        endDate,
        links: links.map((l) => ({
          email: String(l.email).toLowerCase().trim(),
          firstname: l.firstname,
          lastname: l.lastname,
          phone: l.phone,
          visible: l.visible,
        })),
        remind,
      };
      service = services[0];
    }
    const row = await this.schedules.add({
      owner: +user.id,
      role: +user.role,
      service,
      kind,
      payload,
      sendAt,
    });
    return { id: row.id, sendAt: row.sendAt };
  }

  /** services: тестийн хуудасны service id-ууд (хоосон = бүгд). Хүлээн авагчийн жагсаалтыг буцаахгүй. */
  public async listSchedules(user: { id: number }, services?: string) {
    const ids = String(services ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    return (await this.schedules.list(+user.id, ids)).map((s) => {
      const p = s.payload ?? {};
      const r = s.result ?? {};
      return {
        id: s.id,
        kind: s.kind,
        sendAt: s.sendAt,
        status: s.status,
        count: (p.links ?? p.codes)?.length ?? 0,
        email: !!p.email,
        sms: !!p.sms,
        condition: p.condition,
        remindAt: p.remind?.sendAt,
        remindCondition: p.remind?.condition,
        processed: r.processed,
        skipped: r.skipped,
        failed: r.failed,
        error: r.error ?? r.failures?.[0]?.error,
      };
    });
  }

  public async cancelSchedule(id: number, user: { id: number; role: number }) {
    const owner = Admins.includes(+user.role) ? undefined : +user.id;
    if (!Number.isInteger(id) || !(await this.schedules.cancel(id, owner)))
      throw new HttpException(
        'Цуцлах боломжгүй — аль хэдийн илгээгдсэн эсвэл олдсонгүй.',
        HttpStatus.BAD_REQUEST,
      );
    return { id };
  }

  /** Processor минут тутам дуудна. claimDue атомар тул replica бүр өөр мөр авна. */
  public async runDueSchedules() {
    for (const s of await this.schedules.claimDue()) {
      const owner = Admins.includes(+s.role) ? undefined : +s.owner;
      try {
        const result =
          s.kind === 'invite'
            ? await this.runScheduledInvite(s, owner)
            : s.kind === 'announce'
              ? await this.runAnnounce(s.payload)
              : await this.remind(s.payload, owner);
        await this.schedules.finish(s.id, 'done', result);
      } catch (e: any) {
        await this.schedules.finish(s.id, 'failed', {
          error: e?.message?.slice(0, 500) || 'unknown',
        });
      }
    }
  }

  /**
   * №5: шинэ тестийн мэдэгдэл (admin). dryRun → хүлээн авагчийн тоо + жишээ; эс бөгөөс message_schedule-д
   * 'announce' мөр (sendAt, default одоо) — минут тутмын processor илгээнэ (олон replica-д нэг л удаа).
   */
  public async announce(
    dto: {
      assessmentId?: number;
      email?: boolean;
      sms?: boolean;
      roles?: number[];
      subject?: string;
      text?: string;
      smsText?: string;
      sendAt?: string;
      dryRun?: boolean;
    },
    actor: { id: number; role: number },
  ) {
    const bad = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);
    const a = dto?.assessmentId ? await this.assessmentDao.findOne(+dto.assessmentId) : null;
    if (!a) throw bad('Тест сонгоно уу.');
    if (!dto.email && !dto.sms) throw bad('И-мэйл эсвэл SMS сонгоно уу.');
    const roles = [...new Set((dto.roles ?? []).map(Number))];
    if (!roles.length || roles.some((r) => r !== Role.client && r !== Role.organization)) {
      throw bad('Хүлээн авагч: хувь хүн (20) ба/эсвэл байгууллага (30).');
    }
    const subject = String(dto.subject ?? '').trim() || `Шинэ тест: ${a.name}`;
    const text = String(dto.text ?? '').trim();
    if (subject.length > 150 || text.length > 2000) throw bad('Гарчиг 150, текст 2000 тэмдэгтээс ихгүй.');
    const sendAt = dto.sendAt ? new Date(dto.sendAt) : new Date();
    if (isNaN(sendAt.getTime())) throw bad('Илгээх огноо буруу.');
    const link = `${(process.env.WEB || 'https://hire.mn').replace(/\/$/, '')}/test/${a.id}`;
    const smsText = toSmsText(String(dto.smsText ?? '').trim() || `Hire.mn: Shine test "${a.name}". ${link}`);
    if (dto.sms && smsText.length > SMS_MAX) throw bad(`SMS ${smsText.length} тэмдэгт (${SMS_MAX}-аас их).`);
    const payload = { assessmentId: a.id, name: a.name, link, email: !!dto.email, sms: !!dto.sms, roles, subject, text, smsText };

    const counts = await this.userDao.announceRecipients(roles, true);
    const recipients = { email: payload.email ? counts.email : 0, sms: payload.sms ? counts.sms : 0 };
    if (dto.dryRun) {
      return { recipients, preview: { subject, html: this.announceHtml(payload, 0).html, sms: payload.sms ? smsText : null } };
    }
    const row = await this.schedules!.add({
      owner: +actor.id,
      role: +actor.role,
      service: null,
      kind: 'announce',
      payload,
      sendAt: sendAt.getTime() < Date.now() ? new Date() : sendAt,
    });
    return { id: row.id, sendAt: row.sendAt, recipients };
  }

  /** №5: admin-ий сүүлийн мэдэгдлүүд (төлөв, үр дүн). */
  public announcements() {
    return this.schedules!.listKind('announce');
  }

  private announceHtml(p: { name: string; link: string; text: string }, userId: number) {
    const unsub = `${(process.env.API_PUBLIC_URL || 'https://api.hire.mn/api/v1').replace(/\/$/, '')}/user/unsubscribe?t=${encodeURIComponent(signUnsubToken(userId))}`;
    const body = p.text
      ? escapeHtml(p.text).replace(/\n/g, '<br>')
      : `Hire.mn дээр <b>${escapeHtml(p.name)}</b> тест шинээр нэмэгдлээ.`;
    return {
      unsub,
      html:
        `<div style="font-family:'Montserrat',Arial,sans-serif;max-width:560px;margin:auto;color:#1e293b;line-height:1.5">` +
        `<h2 style="font-size:20px">${escapeHtml(p.name)}</h2><p>${body}</p>` +
        `<p><a href="${p.link}" style="display:inline-block;background:#f36421;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Тесттэй танилцах</a></p>` +
        `<p style="font-size:12px;color:#64748b;margin-top:32px">Шинэ тестийн мэдэгдэл авахгүй бол <a href="${unsub}" style="color:#64748b">энд дарж татгалзана уу</a>.</p></div>`,
    };
  }

  /** Илгээх мөчид хүлээн авагчдыг дахин уншина — товлосны дараа татгалзсан хүнд явахгүй. */
  private async runAnnounce(p: any) {
    const list = await this.userDao.announceRecipients(p.roles);
    const failures: { to: string; error: string }[] = [];
    let email = 0;
    let sms = 0;
    if (p.email) {
      for (const u of list.email) {
        const { html, unsub } = this.announceHtml(p, +u.id);
        await this.mailer
          .sendAnnouncement({ to: u.email, subject: p.subject, html, unsubscribeUrl: unsub })
          .then(() => email++, (e) => failures.push({ to: u.email, error: String(e?.message ?? e).slice(0, 200) }));
      }
    }
    if (p.sms) {
      // Skytel-ийг 5-аар зэрэг (нэг нэгээр бол мянган SMS ~10+ минут бусад товлолтыг хүлээлгэнэ).
      for (let i = 0; i < list.sms.length; i += 5) {
        await Promise.all(
          list.sms.slice(i, i + 5).map(async (u: any) => {
            const phone = normalizePhone(u.phone);
            const err = smsError(phone, p.smsText);
            if (err) return failures.push({ to: phone, error: err });
            await sendSkytelSms(phone, p.smsText).then(
              () => sms++,
              (e) => failures.push({ to: phone, error: String(e?.message ?? e).slice(0, 200) }),
            );
          }),
        );
      }
    }
    return { email, sms, failed: failures.length, failures: failures.slice(0, 50) };
  }

  /** Суудлыг одоо захиалж код үүсгээд ердийн урилгаар илгээнэ; хүсвэл нөхцөлт сануулгыг товлоно. */
  private async runScheduledInvite(s: MessageScheduleEntity, owner?: number) {
    const p = s.payload;
    const codes: string[] = [];
    let seatError = '';
    for (const id of p.services) {
      const need = p.links.length - codes.length;
      if (need <= 0) break;
      const svc = await this.dao.findOne(id);
      const n = Math.min(need, (svc?.count ?? 0) - (svc?.usedUserCount ?? 0));
      if (n <= 0) continue;
      try {
        const dto = { service: id, count: n, startDate: p.startDate, endDate: p.endDate };
        codes.push(...(await this.createExam(dto, s.owner, s.role)));
      } catch (e: any) {
        seatError ||= e?.message ?? '';
      }
    }
    const links = p.links
      .slice(0, codes.length)
      .map((l: Omit<SendLinkToEmail, 'code'>, i: number) => ({ ...l, code: codes[i] }));
    const res = links.length
      ? await this.sendLinkToMail(
          { links, noEmail: !p.email, sms: p.sms, emailDraft: p.emailDraft, smsDraft: p.smsDraft },
          undefined,
          owner,
        )
      : { success: false, processed: 0, failed: 0 };
    if (p.remind && codes.length)
      await this.schedules.add({
        owner: s.owner,
        role: s.role,
        service: s.service,
        kind: 'remind',
        sendAt: p.remind.sendAt,
        payload: {
          codes,
          email: p.email,
          sms: p.sms,
          condition: p.remind.condition,
        },
      });
    const missing = p.links.length - codes.length;
    return missing
      ? { ...res, error: `${missing} шалгуулагчид суудал хүрэлцсэнгүй. ${seatError}`.trim() }
      : res;
  }

  public async updateCount(
    service: number,
    count: number,
    used: number,
    user: number,
  ) {
    await this.dao.updateCount(service, count, used);
  }

  public async findExam(service: number) {
    return await this.examService.findExamByService(service);
  }

  public async findAll(pg: PaginationDto) {
    return await this.dao.findAll(pg);
  }

  public async findOne(id: number) {
    return await this.dao.findOne(id);
  }

  /**
   * Байгууллагын үйлчилгээнд зориулсан public QR + print metadata үүсгэнэ.
   * QR → ${WEB_URL}/exam/public/${serviceId}  (бүртгэлгүй оролцогч)
   * Hire лого QR-ийн голд байрлана.
   */
  public async generatePublicQr(
    serviceId: number,
    requester: { id: number; role: number },
    expires?: string,
  ) {
    const service = await this.dao.findOne(serviceId);
    if (!service) {
      throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    // №8: байгууллага зөвхөн ӨӨРИЙН service-ийн QR-ыг гаргана (өмнө нь дурын service id-д боломжтой байв).
    if (
      +requester.role === Role.organization &&
      service.user?.id !== +requester.id
    ) {
      throw new HttpException(
        'Энэ үйлчилгээний QR гаргах эрхгүй байна.',
        HttpStatus.FORBIDDEN,
      );
    }

    const base = (process.env.WEB ?? 'https://hire.mn').replace(/\/$/, '');
    let url = `${base}/exam/public/${serviceId}`;
    // №8: хугацаатай QR — `expires` (epoch ms) гарын үсэгтэй, сервер шалгана (utils/qr-expiry.ts).
    const expMs = parseQrExpiry(expires);
    if (Number.isNaN(expMs)) {
      throw new HttpException(
        'QR-ийн хүчинтэй хугацаа буруу байна (ирээдүйн, 1 жилээс ихгүй огноо).',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (expMs != null) {
      url += `?expires=${expMs}&sig=${signQrExpiry(serviceId, expMs)}`;
    }

    const qrDataUrl = await generateQrWithLogo(url);

    const assessmentName = service.assessment?.name ?? '';
    const orgName =
      service.user?.organizationName ?? service.user?.firstname ?? '';
    const showResultOnComplete = effectiveShowResult(
      service,
      service.assessment,
    );

    return {
      qr: qrDataUrl,
      url,
      assessmentName,
      orgName,
      showResultOnComplete,
      expiresAt: expMs ?? null,
      // Үлдсэн эрх — UI-д харуулж, "Эрх нэмэх"-ийг санал болгоно.
      remaining: Math.max(0, (service.count ?? 0) - (service.usedUserCount ?? 0)),
    };
  }

  /**
   * №6: service бүрийн "дууссаны дараа үр дүн харуулах" тохиргоо. Байгууллага зөвхөн ӨӨРИЙН service-д;
   * admin / tester / super_admin аль ч service-д. `null` → assessment-ийн default руу буцаана.
   */
  public async setShowResult(
    serviceId: number,
    value: unknown,
    actor: { id: number; role: number },
  ) {
    if (value !== null && typeof value !== 'boolean') {
      throw new HttpException('Утга буруу байна.', HttpStatus.BAD_REQUEST);
    }
    const service = await this.dao.findForPayment(serviceId);
    if (!service) {
      throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    if (
      +actor.role === Role.organization &&
      service.user?.id !== +actor.id
    ) {
      throw new HttpException(
        'Энэ үйлчилгээг өөрчлөх эрхгүй байна.',
        HttpStatus.FORBIDDEN,
      );
    }
    await this.dao.setShowResult(serviceId, value as boolean | null);
    return {
      showResult: value,
      effective: effectiveShowResult(
        { showResult: value as boolean | null },
        service.assessment,
      ),
    };
  }

  /**
   * №4: service-ийг шалгалтуудтай нь soft delete. Байгууллага зөвхөн өөрийнхийг. Мөнгө (wallet / QPay)
   * буцаахгүй — UI анхааруулна. Үр дүн, R2 дээрх PDF үлдэнэ (сэргээх боломжтой), код ажиллахаа больно.
   */
  public async removeService(serviceId: number, actor: { id: number; role: number }) {
    const service = await this.dao.findForPayment(serviceId);
    if (!service) throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    if (+actor.role === Role.organization && service.user?.id !== +actor.id) {
      throw new HttpException('Энэ үйлчилгээг устгах эрхгүй байна.', HttpStatus.FORBIDDEN);
    }
    return { deleted: true, exams: await this.dao.softDeleteWithExams(serviceId) };
  }

  /** №4: нэг шалгалт (урилга) устгах. Эхлээгүй бол эрх буцна; эхэлсэн / дууссан бол үр дүн нь DB-д үлдэнэ. */
  public async removeExam(code: string, actor: { id: number; role: number }) {
    const exam = await this.examDao.findByCode(code);
    if (!exam || exam.isPreview) throw new HttpException('Шалгалт олдсонгүй.', HttpStatus.NOT_FOUND);
    if (+actor.role === Role.organization && exam.service?.user?.id !== +actor.id) {
      throw new HttpException('Энэ шалгалтыг устгах эрхгүй байна.', HttpStatus.FORBIDDEN);
    }
    return this.dao.softDeleteExam(exam.id, exam.service?.id);
  }

  public restoreExam(code: string) {
    return this.dao.restoreExam(code);
  }

  /** Service-ийн дуусгаагүй бүх шалгуулагчийн хугацааг нэг дор сунгана. Байгууллага зөвхөн өөрийн service-д. */
  public async extendExams(
    serviceId: number,
    endDate: unknown,
    actor: { id: number; role: number },
  ) {
    const date = new Date(String(endDate ?? ''));
    if (isNaN(date.getTime()) || date.getTime() <= Date.now()) {
      throw new HttpException('Сунгах огноог ирээдүйд сонгоно уу.', HttpStatus.BAD_REQUEST);
    }
    const service = await this.dao.findForPayment(serviceId);
    if (!service) {
      throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    if (+actor.role === Role.organization && service.user?.id !== +actor.id) {
      throw new HttpException('Энэ үйлчилгээг өөрчлөх эрхгүй байна.', HttpStatus.FORBIDDEN);
    }
    const updated = await this.examDao.extendByService(serviceId, date);
    if (!updated) {
      throw new HttpException(
        'Сунгах шалгуулагч алга: бүгд тестээ дуусгасан эсвэл хугацаа нь сонгосон огнооноос хойш байна.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return { updated };
  }

  /**
   * №8: "Эрх нэмэх" (top-up).
   *  - байгууллага (ЭЗЭМШИГЧ): `assessment.price × count`-ийг wallet-аас АТОМАР хасаж, `count`-ыг нэмнэ
   *    (нэг транзакц; хүрэлцэхгүй бол 402, юу ч өөрчлөгдөхгүй).
   *  - admin / super_admin: ҮНЭГҮЙ (гараар) нэмнэ; `transaction` мөрөнд (үнэ 0, хэн нэмсэн) аудит үлдээнэ.
   * Төлбөр баталгаажаагүй (`status !== SUCCESS`) service дээр боломжгүй.
   */
  public async topUp(
    serviceId: number,
    countRaw: unknown,
    actor: { id: number; role: number },
  ) {
    const count = Number(countRaw);
    if (!Number.isInteger(count) || count < 1 || count > MAX_TOPUP_COUNT) {
      throw new HttpException(
        `Нэмэх эрхийн тоо 1–${MAX_TOPUP_COUNT} хооронд бүхэл тоо байна.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const service = await this.dao.findForPayment(serviceId);
    if (!service) {
      throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    const role = +actor.role;
    const isStaff = role === Role.admin || role === Role.super_admin;
    if (!isStaff) {
      if (role !== Role.organization || service.user?.id !== +actor.id) {
        throw new HttpException(
          'Энэ үйлчилгээнд эрх нэмэх эрхгүй байна.',
          HttpStatus.FORBIDDEN,
        );
      }
    }
    if (+(service.status ?? 0) !== PaymentStatus.SUCCESS) {
      throw new HttpException(
        'Төлбөр баталгаажаагүй үйлчилгээнд эрх нэмэх боломжгүй.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const unit = Number(service.assessment?.price ?? 0);
    const charge = isStaff ? 0 : unit * count;
    const result = await this.dao.topUpAtomic(
      serviceId,
      count,
      charge,
      charge > 0 ? service.user.id : null,
    );

    // Аудит. Мөнгө / суудал аль хэдийн атомараар хөдөлсөн тул бүртгэл унасан ч хэрэглэгчид алдаа өгөхгүй,
    // харин лог дээр ил үлдээнэ (гараар тулгана).
    try {
      await this.transactionDao.create(
        {
          price: isStaff ? 0 : unit,
          assesmentName: service.assessment?.name,
          assessment: service.assessment?.id,
          count,
          service: serviceId,
          user: +actor.id,
        },
        isStaff ? 0 : 2,
      );
    } catch (error) {
      console.error(
        `❌ topUp аудит бичигдсэнгүй service=${serviceId} actor=${actor.id} count=${count} charge=${charge}:`,
        (error as any)?.message,
      );
    }

    return {
      serviceId,
      added: count,
      charged: charge,
      count: result.count,
      usedUserCount: result.usedUserCount,
      remaining: result.count - result.usedUserCount,
      wallet: result.wallet,
      manual: isStaff,
    };
  }

  /**
   * Public QR уншаад ирсэн хүний мэдээллийг авч, тухайн service дотор
   * шинэ exam үүсгэнэ. Эхлүүлэх token-ийг буцаана.
   */
  public async createPublicExam(
    serviceId: number,
    dto: {
      firstname: string;
      lastname: string;
      email?: string;
      phone?: string;
    },
    expiry?: { expires?: unknown; sig?: unknown },
  ) {
    const service = await this.dao.findOne(serviceId);
    if (!service) {
      throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    }

    const email = dto.email?.trim() ? dto.email.trim().toLowerCase() : null;
    const phone = dto.phone?.trim() || null;

    // И-мэйл заавал биш, гэхдээ бичсэн бол зөв форматтай байх ёстой
    // (production дээр "@" дутуу и-мэйл давхар бичлэг үүсгэсэн тохиолдол
    // ажиглагдсан).
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpException(
        'И-мэйл хаяг буруу форматтай байна.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Ижил email/phone-тэй хүн энэ QR (service) дээр ДУУСААГҮЙ exam-тай бол (7 хоног хүртэл), эсвэл
    // сүүлийн 24 цагт дуусгасан бол ШИНЭ exam үүсгэхгүй (quota дахин
    // зарцуулахгүй, давхар мөр үүсгэхгүй) — байгаа кодыг нь буцаана. (№3, exam-resume.ts)
    // /exam/:code хуудас руу орохдоо updateByCode нь category===undefined
    // үед forceLogin-ийг заавал (дахин) хийдэг тул тухайн хүн шууд өөрийн
    // эрхээр нэвтэрнэ ("бүртгэлтэй бол force login").
    const existing = await this.examDao.findByServiceAndContact(
      serviceId,
      email,
      phone,
    );
    if (existing) {
      // №3: `finished` — дууссан бол клиент шууд үр дүн рүү (эсвэл "Үр дүн харах" карт), үгүй бол үргэлжлүүлнэ.
      return { code: existing.code, finished: existing.finished };
    }

    // №8: QR-ийн хугацаа (гарын үсэгтэй). Аль хэдийн бүртгэлтэй, дуусаагүй оролцогч дээрх `existing` салбараар
    // үргэлжлүүлнэ; ШИНЭ оролцогчийг л хугацаа дууссан QR татгалзана.
    const exp = checkQrExpiry(serviceId, expiry?.expires, expiry?.sig);
    if (exp === 'invalid') {
      throw new HttpException('QR холбоос буруу байна.', HttpStatus.BAD_REQUEST);
    }
    if (exp === 'expired') {
      throw new HttpException('Энэ QR-ийн хугацаа дууссан байна.', HttpStatus.GONE);
    }

    // №8: суудлыг АТОМАР захиална (шалгалт + нэмэлт нэг UPDATE) — зэрэг бүртгэлээр квотоос хэтрэхгүй.
    // Үнэгүй (`price == 0`) service-ийн public QR-д квот үйлчилдэггүй (хуучин зан төлөв — зөвхөн тоолно).
    // Купоных price 0 ч олгосон тооноос хэтрэхгүй.
    const enforce = service.price != 0 || service.couponId != null;
    if (!(await this.dao.reserveSeats(serviceId, 1, enforce))) {
      throw new HttpException(
        'Тестийн эрх дууссан байна.',
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    let examCode: any;
    try {
      examCode = await this.examService.create(
        {
          service: serviceId,
          assessment: service.assessment,
          endDate: null,
          startDate: null,
          created: service.user?.id,
        },
        null,
      );

      // Оролцогчийн мэдээллийг хадгалах
      await this.examDao.update(examCode, {
        firstname: dto.firstname,
        lastname: dto.lastname,
        email,
        phone,
      });
    } catch (error) {
      await this.dao.releaseSeats(serviceId, 1);
      throw error;
    }

    // ⚠️ Хэрэглэгчийг ЯГ ЭНД үүсгэнэ.
    // Өмнө нь public QR-аар бүртгүүлэхэд зөвхөн exam мөр дээр firstname/
    // lastname/email/phone хадгалагдаад, бодит UserEntity нь зөвхөн
    // /exam/:code хуудас `updateByCode`-г (category === undefined) дуудах
    // үед л lazy байдлаар үүсдэг байсан. Гэтэл `updateByCode` нь
    // `userEndDate != null` (тест дууссан) үед forceLogin хийхээс өмнө
    // throw хийдэг тул — хэрэглэгч эхний оролдлого дээр ямар нэг шалтгаанаар
    // (сүлжээ тасрах, өөр төхөөрөмжөөс нээх, эсвэл тестээ дуусгасны дараа
    // refresh хийх) token авч чадаагүй бол ХЭЗЭЭ Ч авч чадахгүй үлддэг
    // байсан. Үүнээс болж тест өгсөн (тэр дундаа төлбөр төлсөн) хэрэглэгчид
    // тайлангаа харж чаддаггүй байв.
    const loginEmail =
      (email ?? (phone ? `${phone}@hire.mn` : null))?.toLowerCase() ?? null;
    if (loginEmail) {
      try {
        const auth = await this.authService.forceLogin(
          loginEmail,
          phone,
          dto.lastname ?? '',
          dto.firstname ?? '',
        );
        await this.examDao.update(examCode, { user: auth.user });
      } catch (error) {
        // Хэрэглэгч үүсгэж чадаагүй ч тест эхлүүлэхэд саад болохгүй —
        // /exam/access/:code endpoint дараа нь дахин оролдоно.
        console.error(
          '❌ createPublicExam: хэрэглэгч үүсгэхэд алдаа гарлаа:',
          (error as any)?.message,
        );
      }
    }

    // (суудал дээр `reserveSeats`-ээр аль хэдийн тоологдсон)

    // №3: и-мэйл өгсөн бол "үргэлжлүүлэх" холбоос (зөвхөн шинэ exam үед). Илгээж чадаагүй ч бүртгэлд саад болохгүй.
    if (email) {
      try {
        await this.mailer.sendPublicResume({
          email,
          code: `${examCode}`,
          firstname: dto.firstname,
          lastname: dto.lastname,
          phone: phone ?? undefined,
          assessmentName: service.assessment?.name,
        });
      } catch (error) {
        console.error(
          '❌ createPublicExam: үргэлжлүүлэх холбоос илгээхэд алдаа:',
          (error as any)?.message,
        );
      }
    }

    return { code: examCode, finished: false };
  }

  public async getPublicServiceInfo(
    serviceId: number,
    expiry?: { expires?: unknown; sig?: unknown },
  ) {
    const service = await this.dao.findOne(serviceId);
    if (!service) {
      throw new HttpException('Үйлчилгээ олдсонгүй.', HttpStatus.NOT_FOUND);
    }
    // №8: хугацаа дууссан / буруу QR бол хуудас урьдчилан мэдэгдэнэ (сервер `public-register`-д дахин шалгана).
    const exp = checkQrExpiry(serviceId, expiry?.expires, expiry?.sig);
    return {
      assessmentName: service.assessment?.name ?? '',
      orgName: service.user?.organizationName ?? service.user?.firstname ?? '',
      expired: exp === 'expired',
      invalidLink: exp === 'invalid',
    };
  }
}
