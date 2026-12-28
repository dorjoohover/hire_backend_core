import { workers } from 'src/base/core-role';
import { CouponModule } from '../coupon/coupon.module';
import { ReportPipelineModule } from '../report/report-pipeline.module';
import { MessageDraftDao } from './message-draft.dao';
import { MessageScheduleDao } from './message-schedule.dao';
import {
  MessageScheduleProcessor,
  SCHEDULE_QUEUE,
} from './message-schedule.processor';
import { forwardRef, Module } from '@nestjs/common';
import { UserServiceService } from './user.service.service';
import { UserServiceController } from './user.service.controller';
import { UserServiceDao } from './user.service.dao';
import { TransactionDao } from '../payment/dao/transaction.dao';
import { ExamService } from '../exam/exam.service';
import { UserDao } from '../user/user.dao';
import { ExamDao } from '../exam/dao/exam.dao';
import { ExamDetailDao } from '../exam/dao/exam.detail.dao';
import { QuestionService } from '../question/question.service';
import { QuestionCategoryDao } from '../question/dao/question.category.dao';
import { QuestionDao } from '../question/dao/question.dao';
import { QuestionAnswerDao } from '../question/dao/question.answer.dao';
import { QuestionAnswerMatrixDao } from '../question/dao/question.answer.matrix.dao';
import { QuestionAnswerCategoryDao } from '../question/dao/question.answer.category.dao';
import { AssessmentDao } from '../assessment/dao/assessment.dao';
import { FormuleService } from '../formule/formule.service';
import { UserAnswerDao } from '../user.answer/user.answer.dao';
import { QpayService } from '../payment/qpay.service';
import { HttpModule } from '@nestjs/axios';
import { PaymentDao } from '../payment/dao/payment.dao';
import { AuthService } from 'src/auth/auth.service';
import { JwtModule } from '@nestjs/jwt';
import { UserService } from '../user/user.service';
import { jwtConstants } from 'src/auth/constants';

import { ResultDao } from '../exam/dao/result.dao';
import { BarimtService } from '../barimt/barimt.service';
import { FileService } from 'src/file.service';
import { ReportService } from '../report/report.service';
import { BullModule } from '@nestjs/bullmq';
import { EmailLogDao } from '../email_log/email_log.dao';
import { EmailLogService } from '../email_log/email_log.service';
import { UserAnswerModule } from '../user.answer/user.answer.module';
import { EmailModule } from '../email/email.module';
import { ReportLogDao } from '../report/report.log.dao';
import { QuestionRuleDao } from '../question/dao/question.rule.dao';
import { QuestionAnswerViewService } from '../question/question-answer-view.service';

@Module({
  imports: [
    ReportPipelineModule, // v1.3.0 (ReportService / OpsService-д хэрэгтэй)
    CouponModule,
    HttpModule,
    JwtModule.register({
      secret: jwtConstants.secret,
      signOptions: { expiresIn: '30d' },
    }),

    forwardRef(() => UserAnswerModule),
    forwardRef(() => EmailModule),
    BullModule.registerQueue({ name: SCHEDULE_QUEUE }),
  ],
  controllers: [UserServiceController],
  providers: [
    UserServiceService,
    MessageDraftDao,
    MessageScheduleDao,
    ...workers(MessageScheduleProcessor),
    ReportService,
    UserServiceDao,
    FileService,
    ReportLogDao,
    EmailLogService,
    EmailLogDao,
    ResultDao,
    BarimtService,
    TransactionDao,
    ExamService,
    QuestionRuleDao,
    UserDao,
    AuthService,
    UserService,
    ExamDetailDao,
    PaymentDao,
    QuestionService,
    QuestionCategoryDao,
    QuestionDao,
    QuestionAnswerDao,
    QuestionAnswerMatrixDao,
    QuestionAnswerCategoryDao,
    FormuleService,
    UserAnswerDao,
    QuestionAnswerViewService,
    AssessmentDao,
    ExamDao,
    QpayService,
  ],
  exports: [UserServiceService, UserServiceDao],
})
export class UserServiceModule {}
