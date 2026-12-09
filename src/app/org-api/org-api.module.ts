import { Module } from '@nestjs/common';
import { ExamModule } from '../exam/exam.module';
import { UserServiceModule } from '../user.service/user.service.module';
import { OrgApiKeysController } from './org-api-keys.controller';
import { OrgApiController } from './org-api.controller';
import { OrgApiKeyGuard } from './org-api.guard';
import { OrgApiService } from './org-api.service';

/** v1.5.0 №13: байгууллагын API (X-Api-Key) + түлхүүр удирдлага (super admin). */
@Module({
  imports: [ExamModule, UserServiceModule],
  controllers: [OrgApiController, OrgApiKeysController],
  providers: [OrgApiService, OrgApiKeyGuard],
})
export class OrgApiModule {}
