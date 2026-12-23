import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { Response as ExpressRes } from 'express';
import { REPORT_STATUS } from 'src/base/constants';
import { FileService } from 'src/file.service';
import { ReportAccessService } from '../report-access/report-access.service';
import { ReportService } from '../report/report.service';
import { ExamService } from './exam.service';

/**
 * Тайлангийн PDF-ийг (paywall, эзэмшил, бэлэн биш бол 202 / дахин гаргах) дамжуулна.
 * GET /exam/pdf/:code болон байгууллагын API (org-api) хоёулаа үүнийг дуудна — ExamController-оос зөөсөн.
 */
@Injectable()
export class ReportPdfService {
  constructor(
    private readonly examService: ExamService,
    private readonly report: ReportService,
    private readonly file: FileService,
    private readonly reportAccess: ReportAccessService,
  ) {}

  async stream(code: string, user: any, res: ExpressRes) {
    const role = user?.['role'];
    const filename = `report-${code}.pdf`;

    // 💰 Monetization: "PDF татахад төлбөртэй" / "нэг удаа үнэгүй" дүрэм.
    const access = await this.reportAccess.resolve(code, user);
    if (!access.canDownload) {
      console.log(
        `💰 [paywall/pdf] code=${code} reason=${access.reason} ` +
          `pdfPaid=${access.pdfPaid} free=${access.usedViews}/${access.freeViews} ` +
          `role=${user?.['role'] ?? '-'}`,
      );
      throw new HttpException(
        access.pdfPaid
          ? 'Тайлангийн PDF татахын тулд төлбөр төлнө үү.'
          : 'Үнэгүй харах эрх дууссан байна. Тайланг дахин харахын тулд төлбөр төлнө үү.',
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    const doc = await this.examService.getPdf(code, role);
    await this.examService.getExamInfoByCode(code, user);

    if (doc) {
      const report = await this.report.getByCode(code);
      let fileMissing = false;
      if (
        !report ||
        report.status === REPORT_STATUS.SENT ||
        report.status === REPORT_STATUS.COMPLETED
      ) {
        const { response, missing } = await this.file.getReport(filename);

        if (!response) {
          // Тайлангийн сервер түр хариу өгөөгүй (timeout, restart, ачаалал) бол 503 —
          // web хэдэн секундийн дараа дахин оролдоно. Файл үнэхээр байхгүй бол доор
          // ensureReport шинээр гаргана.
          if (!missing) {
            throw new HttpException(
              'Тайлангийн сервер түр ачаалалтай байна.',
              HttpStatus.SERVICE_UNAVAILABLE,
            );
          }
          fileMissing = true;
        } else {
          res.setHeader(
            'Content-Type',
            String(response.headers['content-type'] || 'application/pdf'),
          );
          res.setHeader(
            'Content-Disposition',
            `inline; filename="${filename}"`,
          );

          // 💰 Тайланг PDF-ээр нээх нь ч бас "нэг харалт" (registerView дотроо хамгаалалттай:
          // paywall унтраалттай / төлсөн / эрх дууссан бол юу ч хийхгүй, 30 мин сеанс).
          await this.reportAccess.registerView(code, access);

          response.data.pipe(res);
          return;
        }
      }

      // Бэлэн биш / алга болсон: гаргах боломжтой бол заавал гаргана (FAILED, мөргүй,
      // гацсан, файл нь алга — дараалал хамаагүй) → 202 "уншиж байна" (web 5с тутам дахин
      // асууна). Гаргах боломжгүй (тест дуусаагүй, [permanent] алдаа, 24 цагт 3 автомат
      // оролдлого дууссан) бол тодорхой алдаа. Өмнө нь FAILED → 500, мөргүй → 404 байсан.
      const decision = await this.report.ensureReport(
        code,
        report,
        fileMissing,
      );
      if (decision.action === 'error') {
        throw new HttpException(decision.message, decision.status);
      }
      throw new HttpException(decision.message, 202);
    }
  }
}
