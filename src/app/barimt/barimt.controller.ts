import { Controller, Get, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BarimtService } from './barimt.service';
import { Request } from 'express';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Roles } from 'src/auth/guards/role/role.decorator';
import { Role } from 'src/auth/guards/role/role.enum';
import { Perm } from 'src/auth/guards/role/permissions';

export interface CustomRequest extends Request {
  token?: string;
  expiredIn?: number;
}

@ApiTags('ebarimt')
@Controller('barimt')
@ApiBearerAuth('access-token')
export class BarimtController {
  constructor(private service: BarimtService) {}
  // Өмнө нь @Public байсан — ebarimt-ийн access token-ийг хэн ч авч чаддаг байв.
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('payments.manage')
  @Post()
  async create(@Req() req: CustomRequest) {
    const res = await this.service.loginEbarimt();
    req.token = res.token;
    req.expiredIn = res.expiredIn;
    return res;
  }

  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('payments.manage')
  @Get()
  async get() {
    let dto = '';
    // return await this.service.restReceipt(dto)
  }
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('payments.manage')
  @Get('send')
  async automatSender() {
    return await this.service.sendData();
  }

  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('payments.manage')
  @Get('info')
  async getInfo() {
    return await this.service.getinformation();
  }
}
