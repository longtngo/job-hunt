import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { SkillsPatch } from '@jh/shared';
import { parse } from '../parse';
import { SkillsView } from './skills-view';

/** `parse`, but a refused edit is named by its skill: the schema reads the edits as pairs, so its own path is a position. */
function patch(body: unknown): SkillsPatch {
  const issue = SkillsPatch.safeParse(body).error?.issues[0];
  const [top, at, , ...field] = issue?.path ?? [];
  if (issue && top === 'edits' && typeof at === 'number') {
    const name = Object.keys((body as { edits: object }).edits)[at];
    throw new BadRequestException(`${JSON.stringify(name)}${field.length ? ` ${field.join('.')}` : ''}: ${issue.message}`);
  }
  return parse(SkillsPatch, body);
}

@Controller()
export class SkillsController {
  constructor(private readonly view: SkillsView) {}

  @Get('skills') data() {
    return this.view.data();
  }

  @Put('skills') put(@Body() body: unknown) {
    return this.view.put(patch(body));
  }

  @Post('skills/read') @HttpCode(202) read() {
    return this.view.read();
  }

  @Post('skills/stop') @HttpCode(200) stop() {
    return this.view.stop();
  }

  @Post('skills/undo') @HttpCode(200) undo() {
    return this.view.undo();
  }

  @Get('jobs/:id/skills') job(@Param('id', ParseIntPipe) id: number) {
    return this.view.job(id);
  }

  @Post('jobs/:id/skills') @HttpCode(202) match(@Param('id', ParseIntPipe) id: number) {
    return this.view.match(id);
  }
}
