import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { copy, PREF_TEXT_MAX } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { LearningService } from './learning.service';

// Characters, not UTF-16 units: an emoji is one.
const PrefText = z.string().trim().refine((s) => Array.from(s).length >= 1 && Array.from(s).length <= PREF_TEXT_MAX, copy.learning.textLength);
const RunBody = z.strictObject({ fresh: z.boolean().optional() });
const AddBody = z.strictObject({ text: PrefText });
const PatchBody = z.union([z.strictObject({ text: PrefText }), z.strictObject({ state: z.enum(['deleted', 'active']) }), z.strictObject({ on: z.boolean() })]);

@Controller('learning')
export class LearningController {
  constructor(private readonly learning: LearningService) {}

  @Get() data() {
    return this.learning.data();
  }

  @Post('run') @HttpCode(202) run(@Body() body: unknown) {
    return this.learning.learn({ fresh: parse(RunBody, body ?? {}).fresh ?? false, trigger: 'manual' });
  }

  @Post('prefs') add(@Body() body: unknown) {
    return this.learning.addPref(parse(AddBody, body).text);
  }

  @Patch('prefs/:id') patch(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const b = parse(PatchBody, body);
    if ('on' in b) return this.learning.setRuleOn(id, b.on);
    return 'text' in b ? this.learning.editPref(id, b.text) : this.learning.setPrefState(id, b.state);
  }
}
