import { ReportPipelineModule } from '../report/report-pipeline.module';
import { forwardRef, Module } from '@nestjs/common';
import { ExamService } from './exam.service';
import { ExamController } from './exam.controller';
import { ExamDao } from './dao/exam.dao';
import { ExamDetailDao } from './dao/exam.detail.dao';
import { QuestionDao } from '../question/dao/question.dao';
import { QuestionCategoryDao } from '../question/dao/question.category.dao';
import { QuestionService } from '../question/question.service';
import { QuestionAnswerDao } from '../question/dao/question.answer.dao';
import { QuestionAnswerMatrixDao } from '../question/dao/question.answer.matrix.dao';
import { QuestionAnswerCategoryDao } from '../question/dao/question.answer.category.dao';
import { QuestionRuleDao } from '../question/dao/question.rule.dao';
import { FormuleService } from '../formule/formule.service';
import { AssessmentDao } from '../assessment/dao/assessment.dao';
import { AuthService } from 'src/auth/auth.service';
import { JwtModule } from '@nestjs/jwt';
import { jwtConstants } from 'src/auth/constants';

import { ResultDao } from './dao/result.dao';
import { TransactionDao } from '../payment/dao/transaction.dao';
import { PaymentDao } from '../payment/dao/payment.dao';
import { FileService } from 'src/file.service';
import { ReportService } from '../report/report.service';
import { UserAnswerModule } from '../user.answer/user.answer.module';
import { UserServiceModule } from '../user.service/user.service.module';
import { UserModule } from '../user/user.module';
import { ReportLogDao } from '../report/report.log.dao';
import { QuestionAnswerViewService } from '../question/question-answer-view.service';
import { ReportAccessModule } from '../report-access/report-access.module';
import { ReportPdfService } from './report-pdf.service';

@Module({
  imports: [
    ReportPipelineModule, // v1.3.0 (ReportService / OpsService-д хэрэгтэй)
    JwtModule.register({
      secret: jwtConstants.secret,
      signOptions: { expiresIn: '30d' },
    }),

    forwardRef(() => UserAnswerModule),
    forwardRef(() => UserModule),
    forwardRef(() => UserServiceModule),
    // 💰 Тайлангийн paywall (ExamController-т ReportAccessService хэрэгтэй).
    forwardRef(() => ReportAccessModule),
  ],
  controllers: [ExamController],
  providers: [
    ExamService,
    ExamDao,
    ExamDetailDao,
    ReportLogDao,
    QuestionDao,
    QuestionCategoryDao,
    AssessmentDao,
    ReportService,
    QuestionService,
    AssessmentDao,
    ResultDao,
    TransactionDao,
    PaymentDao,
    QuestionAnswerDao,
    QuestionAnswerMatrixDao,
    FormuleService,
    FileService,
    AuthService,
    QuestionAnswerCategoryDao,
    QuestionAnswerViewService
    ,
    QuestionRuleDao,
    ReportPdfService,
  ],
  exports: [ExamService, ExamDao, ReportPdfService],
})
export class ExamModule {}
