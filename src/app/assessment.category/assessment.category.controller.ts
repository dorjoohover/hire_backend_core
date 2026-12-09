import { Controller, Get, Post, Body, Patch, Param, Delete, Request } from '@nestjs/common';
import { AssessmentCategoryService } from './assessment.category.service';
import {
  AssessmentCategoryExampleDto,
  AssessmentSubCategoryExampleDto,
  CreateAssessmentCategoryDto,
} from './dto/create-assessment.category.dto';
import { UpdateAssessmentCategoryDto } from './dto/update-assessment.category.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { ADMINS, Roles } from 'src/auth/guards/role/role.decorator';
import { Role } from 'src/auth/guards/role/role.enum';
import { Perm } from 'src/auth/guards/role/permissions';

@ApiTags('Assessment Category')
@Controller('assessmentCategory')
@ApiBearerAuth('access-token')
export class AssessmentCategoryController {
  constructor(
    private readonly assessmentCategoryService: AssessmentCategoryService,
  ) {}
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @ApiOperation({
    summary: 'assessment-n category bolon ded category uusgene',
  })
  @ApiBody({
    type: CreateAssessmentCategoryDto,
    examples: {
      a: {
        summary: 'Category',
        value: AssessmentCategoryExampleDto,
      },
      b: {
        summary: 'Sub Category',
        value: AssessmentSubCategoryExampleDto,
      },
    },
  })
  @Perm('tests.edit')
  @Post()
  async create(
    @Body() createAssessmentCategoryDto: CreateAssessmentCategoryDto,
    @Request() { user },
  ) {
    return await this.assessmentCategoryService.create(
      createAssessmentCategoryDto,
      user['id'],
    );
  }
  @Public()
  @Get()
  findAll(@Request() req) {
    return this.assessmentCategoryService.findAll();
  }
  @Public()
  @Get(':id')
  @ApiParam({ name: 'id' })
  findOne(@Param('id') id: string) {
    return this.assessmentCategoryService.findOne(+id);
  }

  @ADMINS()
  @Perm('tests.edit')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() updateAssessmentCategoryDto: UpdateAssessmentCategoryDto,
  ) {
    return this.assessmentCategoryService.update(
      +id,
      updateAssessmentCategoryDto,
    );
  }

  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('tests.edit')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.assessmentCategoryService.remove(+id);
  }
  // @Delete()
  // delete() {
  //   return this.assessmentCategoryService.delete();
  // }
}
