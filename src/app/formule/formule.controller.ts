import { Body, Controller, Get, Param, Post, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { FormuleService } from './formule.service';
import { Role } from 'src/auth/guards/role/role.enum';
import { ADMINS, Roles } from 'src/auth/guards/role/role.decorator';
import { FormuleDto } from './formule.dto';
import { Perm } from 'src/auth/guards/role/permissions';
import { SupplierScope } from 'src/auth/guards/role/supplier-scope';

@Controller('formule')
@ApiTags('Formule')
@ApiBearerAuth('access-token')
export class FormuleController {
  constructor(private readonly service: FormuleService) {}

  @Perm('tests.edit')
  // Нийлүүлэгч: зөвхөн томьёоны мөр — тестэд PATCH assessment/:id { formule }-оор (өөрийн тест) холбоно.
  @SupplierScope('create')
  @Post()
  @Roles(Role.super_admin, Role.tester, Role.admin)
  create(@Body() dto: FormuleDto, @Request() { user }) {
    if (+user['role'] === Role.supplier) {
      const { assessment, subFormulas, ...rest } = dto;
      dto = rest as FormuleDto;
    }
    return this.service.create(dto, user['id']);
  }

  @ADMINS()
  @Perm('tests.edit')
  @Get()
  findAll() {
    return this.service.findAll();
  }

  @ADMINS()
  @Perm('tests.edit')
  @SupplierScope('formule:param:read')
  @Get('find/:id')
  @ApiParam({ name: 'id' })
  findOne(@Param('id') id: string) {
    return this.service.findOne(+id);
  }

  // @Get('calculate/:id')
  // @ApiParam({ name: 'id' })
  // calc(@Param('id') id: string) {
  //   return this.service.calculate(+id);
  // }
}
