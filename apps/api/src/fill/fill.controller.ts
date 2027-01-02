import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../parse';
import { FillService } from './fill.service';
import { FormReads } from './form-reads';

const text = z.string();
const texts = z.array(text);
// Shapes only: the service cuts long texts and lists, and never refuses a form for its size (the body limit does, at 2 MB).
const FillField = z.object({
  id: z.string().min(1).max(100),
  kind: z.enum(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'radio', 'checkbox', 'file', 'buttons', 'combobox']),
  label: text, name: text.nullable(), required: z.boolean(), options: texts, value: text, stamped: z.boolean(), userValue: z.boolean(),
  formValue: text, attrs: text, placeholder: text.nullable(), section: text, noCountry: z.boolean().optional(),
  optionNames: texts.optional(), optionValues: texts.optional(), optionTicked: z.array(z.boolean()).optional(), chosen: texts.optional(),
  formValues: texts.optional(), was: text.optional(), maxLength: z.number().int().positive().optional(), cut: z.literal(true).optional(),
  aimed: z.literal(true).optional(),
});
// The title is the page's: cut, never refused.
const Page = z.object({ pageUrl: z.string().max(8000), frameUrl: z.string().max(8000).optional(), title: z.string().optional() });
const Moved = Page.extend({ attached: z.literal(true).optional(), on: z.number().int().positive().optional() });
const FillBody = Page.extend({ jobId: z.number().int().positive().optional(), resume: z.enum(['job', 'general']).optional(), attached: z.literal(true).optional(), drafts: z.literal(true).optional(), fields: z.array(FillField),
  // For the log only (backlog 5): what the reader could not read, never in the page's words. One it does not know refuses no form.
  gaps: z.array(z.object({ kind: z.enum(['list', 'choice', 'text', 'file', 'buttons']), required: z.boolean() })).max(200).optional().catch(undefined) });

const key = z.string().min(1).max(200);
const ReadBody = Page.extend({ tab: key, page: key, one: z.literal(true).optional(), outline: z.string().min(1), wrote: texts.max(200) });

/** Every write is behind requestGuard (x-job-hunt). A reply can hold the resume and the user's details: never cached. */
@Controller('fill')
export class FillController {
  constructor(private readonly fill: FillService, private readonly reads: FormReads) {}

  @Post() @HttpCode(200) @Header('Cache-Control', 'no-store') start(@Body() body: unknown) {
    return this.fill.start(parse(FillBody, body));
  }

  // A page of the form becomes another post of a job (backlog 69).
  @Post('jobs') @HttpCode(200) @Header('Cache-Control', 'no-store') picks(@Body() body: unknown) {
    return this.fill.picks(parse(Page, body));
  }

  @Post('link') @HttpCode(200) link(@Body() body: unknown) {
    return this.fill.link(parse(Moved.extend({ jobId: z.number().int().positive() }), body));
  }

  @Post('unlink') @HttpCode(200) unlink(@Body() body: unknown) {
    return this.fill.unlink(parse(Moved, body));
  }

  @Post('link/undo') @HttpCode(200) undoLink(@Body() body: unknown) {
    return this.fill.undoLink(parse(Moved.extend({ change: z.number().int().positive() }), body));
  }

  // The AI reads the form's outline (backlog 5).
  @Post('read') @HttpCode(200) @Header('Cache-Control', 'no-store') read(@Body() body: unknown) {
    return this.reads.start(parse(ReadBody, body));
  }

  @Get('read/:id') @Header('Cache-Control', 'no-store') reading(@Param('id') id: string) {
    return this.reads.get(id);
  }

  @Delete('read/:id') @HttpCode(204) stopRead(@Param('id') id: string) {
    this.reads.stop(id);
  }

  @Get(':id') @Header('Cache-Control', 'no-store') get(@Param('id') id: string) {
    return this.fill.get(id);
  }

  // That essay again, without the context folders (backlog 300).
  @Post(':id/plain') @HttpCode(200) @Header('Cache-Control', 'no-store') plain(@Param('id') id: string, @Body() body: unknown) {
    return this.fill.plain(id, parse(z.strictObject({ field: z.string().min(1).max(100) }), body).field);
  }

  @Delete(':id') @HttpCode(204) stop(@Param('id') id: string) {
    this.fill.stop(id);
  }
}
