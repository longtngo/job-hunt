import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { SavedAnswerInput } from '@jh/shared';
import { parse } from '../parse';
import { SavedAnswers } from './saved-answers';

/** The saved answers of Settings. Every write is behind requestGuard (x-job-hunt). */
@Controller('apply/answers')
export class SavedAnswersController {
  constructor(private readonly answers: SavedAnswers) {}

  @Get() list() {
    return this.answers.list();
  }

  @Post() add(@Body() body: unknown) {
    return this.answers.add(parse(SavedAnswerInput, body));
  }

  @Post(':id/restore') restore(@Param('id', ParseIntPipe) id: number) {
    return this.answers.restore(id);
  }

  @Patch(':id') edit(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.answers.edit(id, parse(SavedAnswerInput, body));
  }

  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.answers.remove(id);
  }
}
