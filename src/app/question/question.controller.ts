import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Request,
  Req,
} from '@nestjs/common';
import { QuestionService } from './question.service';
import {
  CreateQuestionAllDto,
  CreateQuestionDto,
  ExampleConstantSumAllDto,
  ExampleDISCAllDto,
  ExampleMultipleAllDto,
  ExampleSingleAllDto,
  ExampleTrueFalseAllDto,
} from './dto/create-question.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { ADMINS, Roles } from 'src/auth/guards/role/role.decorator';
import { Role } from 'src/auth/guards/role/role.enum';
import { CreateQuestionCategoryDto } from './dto/create-question.category.dto';
import { QuestionCategoryDao } from './dao/question.category.dao';
import { Public } from 'src/auth/guards/jwt/jwt-auth-guard';
import { QuestionAnswerDao } from './dao/question.answer.dao';
import {
  CreateQuestionAnswerDto,
  UpdateQuestionAnswersDto,
} from './dto/create-question.answer.dto';
import { CreateQuestionAnswerCategoryDto } from './dto/create-question.answer.category.dto';
import { AssessmentTransferService } from '../assessment-transfer/assessment-transfer.service';
import { Perm } from 'src/auth/guards/role/permissions';
import { SupplierScope } from 'src/auth/guards/role/supplier-scope';

@Controller('question')
@ApiBearerAuth('access-token')
export class QuestionController {
  constructor(
    private readonly questionService: QuestionService,
    private readonly quesitonCategoryDao: QuestionCategoryDao,
    private readonly assessmentTransfer: AssessmentTransferService,
  ) {}

  @ADMINS()
  @Perm('tests.edit')
  @Post()
  create(@Body() createQuestionDto: CreateQuestionDto) {
    return this.questionService.create(createQuestionDto);
  }
  @Perm('tests.edit')
  @SupplierScope('questionAll:body')
  @Patch('all')
  @ApiOperation({
    summary:
      'question-g asuulttain tsug uusgene. asuultad dotor matrix asuulagdana',
  })
  @ApiBody({
    type: CreateQuestionAllDto,
    examples: {
      a: {
        summary: 'Matrix',
        value: ExampleDISCAllDto,
      },
      b: {
        summary: 'Multiple',
        value: ExampleMultipleAllDto,
      },
      c: {
        summary: 'Single',
        value: ExampleSingleAllDto,
      },
      d: {
        summary: 'TrueFalse',
        value: ExampleTrueFalseAllDto,
      },
      f: {
        summary: 'ConstantSum',
        value: ExampleConstantSumAllDto,
      },
    },
  })
  @Roles(Role.super_admin, Role.tester, Role.admin)
  updateAll(@Body() dto: CreateQuestionAllDto, @Request() { user }) {
    try {
      return this.questionService.updateAll(dto, user['id'], false);
    } catch (error) {
      return {
        success: false,
        message: error.message,
        status: error.status,
      };
    }
  }

  @Perm('tests.edit')
  @SupplierScope('answers:body')
  @Post('answer/:matrix')
  @ApiParam({ name: 'matrix' })
  @Roles(Role.super_admin, Role.tester, Role.admin)
  deleteAnswer(
    @Body() dto: { data: number[] },
    @Param('matrix') matrix: number,
    @Request() { user },
  ) {
    try {
      return this.questionService.deleteAnswer(dto, matrix == 0);
    } catch (error) {
      return {
        message: error.message,
        status: error.status,
        success: false,
      };
    }
  }

  @Perm('tests.edit')
  @SupplierScope('questionAll:body')
  @Post('all')
  @ApiOperation({
    summary:
      'question-g asuulttain tsug uusgene. asuultad dotor matrix asuulagdana',
  })
  @ApiBody({
    type: CreateQuestionAllDto,
    examples: {
      a: {
        summary: 'Matrix',
        value: ExampleDISCAllDto,
      },
      b: {
        summary: 'Multiple',
        value: ExampleMultipleAllDto,
      },
      c: {
        summary: 'Single',
        value: ExampleSingleAllDto,
      },
      d: {
        summary: 'TrueFalse',
        value: ExampleTrueFalseAllDto,
      },
      f: {
        summary: 'ConstantSum',
        value: ExampleConstantSumAllDto,
      },
    },
  })
  @Roles(Role.super_admin, Role.tester, Role.admin)
  createAll(@Body() dto: CreateQuestionAllDto, @Request() { user }) {
    try {
      return this.questionService.updateAll(dto, user['id'], true);
    } catch (error) {
      return {
        success: false,
        message: error.message,
        status: error.status,
      };
    }
  }
  @ApiOperation({
    summary: 'question type uusgene butsaahdaa payload der type',
  })
  @ApiOperation({
    summary:
      'question category uusgene (wrapper) butsaah utga ni payload der zowhon id',
  })
  @Perm('tests.edit')
  @SupplierScope('category:body')
  @Post('category')
  @Roles(Role.super_admin, Role.tester, Role.admin)
  async createCategory(
    @Body() dto: CreateQuestionCategoryDto,
    @Request() { user },
  ) {
    return await this.quesitonCategoryDao.create({
      ...dto,
      createdUser: user['id'],
    });
  }
  @Perm('tests.edit')
  @SupplierScope('category:body')
  @Patch('category')
  @Roles(Role.super_admin, Role.tester, Role.admin)
  async updateCategory(
    @Body() dto: CreateQuestionCategoryDto,
    @Request() { user },
  ) {
    return await this.quesitonCategoryDao.updateOne(dto, user['id']);
  }

  @ADMINS()
  @Perm('tests.edit')
  @Get()
  findAll() {
    return this.questionService.findAll();
  }

  @ADMINS()
  @Perm('tests.edit')
  @Get('get/:id')
  findOne(@Param('id') id: string) {
    return this.questionService.findOne(+id);
  }
  @Roles(Role.admin, Role.super_admin, Role.tester)
  @Perm('tests.edit')
  @Get('copy/:id')
  copy(@Param('id') id: string, @Req() { user }) {
    // Бүх агуулга (skip-дүрэм, Studio загвар, хувьсагч, AI дата ч мөн) нэг transaction-д
    // хуулагдана; шинэ тест "Архив" төлөвтэй. Хариу: шинэ assessment-ийн ID (тоо).
    return this.assessmentTransfer.copy(+id, user.id);
  }
  // @Public()
  // @Roles(Role.admin)
  @ADMINS()
  @Perm('tests.edit')
  @SupplierScope('assessment:param:read')
  @Get('assessment/:id')
  async findOneByAssessment(@Param('id') id: string, @Request() { user }) {
    const role = +user?.['role'];
    const admin =
      role == Role.admin || role == Role.super_admin || role == Role.tester;
    const res = await this.questionService.findOneByAssessment(+id, admin);

    return res;
  }
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('tests.edit')
  @SupplierScope('question:param')
  @Delete('question/:id')
  deleteQuestion(@Param('id') id: string) {
    return this.questionService.deleteQuestion(+id);
  }
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('tests.edit')
  @SupplierScope('category:param')
  @Delete('category/:id')
  @ApiOperation({
    summary: 'question category/block/ ustgana',
  })
  deleteQuestionCategory(@Param('id') id: string) {
    return this.questionService.deleteQuestionCategory(+id);
  }
  @Roles(Role.super_admin, Role.tester, Role.admin)
  @Perm('tests.edit')
  @Delete('all')
  deleteMatrix() {
    return this.questionService.deleteAll();
  }

  @Perm('tests.edit')
  @SupplierScope('answerCategory:param')
  @Delete('answerCategory/:id')
  @ApiParam({ name: 'id' })
  @Roles(Role.super_admin, Role.tester, Role.admin)
  deleteAnswerCategory(@Param('id') id: string) {
    return this.questionService.deleteAnswerCategory(+id);
  }

  @ADMINS()
  @Perm('tests.edit')
  @SupplierScope('answerCategory:body')
  @Patch('answerCategory')
  setAnswerCategory(@Body() dto: CreateQuestionAnswerCategoryDto) {
    return this.questionService.updateAnswerCategory(dto);
  }
  @ADMINS()
  @Perm('tests.edit')
  @Get('testing/:id')
  @ApiParam({ name: 'id' })
  testing(@Param('id') id: string) {
    return this.questionService.testing(+id);
  }
}
