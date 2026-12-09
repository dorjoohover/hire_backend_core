import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { QuestionAnswerService } from './question.answer.service';
import { CreateQuestionAnswerDto } from './dto/create-question.answer.dto';
import { ApiParam } from '@nestjs/swagger';
import { ADMINS } from 'src/auth/guards/role/role.decorator';
import { Perm } from 'src/auth/guards/role/permissions';

@Controller('question/answer')
export class QuestionAnswerController {
  constructor(private readonly service: QuestionAnswerService) {}
  @ADMINS()
  @Perm('tests.edit')
  @Post()
  create(@Body() dto: CreateQuestionAnswerDto) {
    this.service.create(dto);
  }

  @ADMINS()
  @Perm('tests.edit')
  @Get()
  findAll() {
    return this.service.findAll();
  }
  @ADMINS()
  @Perm('tests.edit')
  @Get(':id')
  @ApiParam({ name: 'id' })
  findOne(@Param('id') id: string) {
    return this.service.findOne(+id);
  }
}
