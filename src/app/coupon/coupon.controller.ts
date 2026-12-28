import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Perm } from 'src/auth/guards/role/permissions';
import { Roles } from 'src/auth/guards/role/role.decorator';
import { Admins, Role } from 'src/auth/guards/role/role.enum';
import { CouponService, CreateCouponDto } from './coupon.service';

// Купон = үнэгүй тестийн эрх олгох тул төлбөрийн эрхтэй админд л.
@Perm('payments.manage')
@Controller('coupon')
@ApiBearerAuth('access-token')
export class CouponController {
  constructor(private readonly service: CouponService) {}

  @Roles(...Admins)
  @Post()
  create(@Body() dto: CreateCouponDto, @Request() { user }) {
    return this.service.create(dto, +user['id']);
  }

  @Roles(...Admins)
  @Get()
  findAll() {
    return this.service.list();
  }

  @Roles(...Admins)
  @Delete(':id')
  cancel(@Param('id', ParseIntPipe) id: number) {
    return this.service.cancel(id);
  }

  @Roles(Role.client, Role.organization)
  @Get('my')
  findMine(@Request() { user }) {
    return this.service.list({ owner: +user['id'] });
  }

  @Roles(Role.client, Role.organization)
  @Post(':id/use')
  use(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { assessment: number; count: number },
    @Request() { user },
  ) {
    return this.service.use(id, dto, { id: +user['id'], role: +user['role'] });
  }
}
