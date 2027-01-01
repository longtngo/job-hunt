import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UploadedFile, UseFilters, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CLOSE_MAX, copy, Ending, IsoDate, JOBS_BATCH_MAX, LISTED_MAX, ManualJobInput, Outcome, RunKind, Status, YourScoresPatch } from '@jh/shared';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { paired } from '../app/pairing';
import { parse } from '../parse';
import { MAX_UPLOAD } from '../profile/profile.controller';
import { TooBig } from '../too-big.filter';
import { LinksService } from './links.service';
import { JobsService } from './jobs.service';

const CreateBody = z.object({ urls: z.array(z.string()).max(JOBS_BATCH_MAX, `at most ${JOBS_BATCH_MAX} links per request`), dryRun: z.boolean().optional() });
const PatchBody = z.object({
  notes: z.string().optional(), notesWas: z.string().optional(), archived: z.boolean().optional(), followUpOn: IsoDate.nullable().optional(), followUpReason: z.string().max(120).optional(),
  from: z.literal('ingested').optional(),
});
// `today`: the browser's calendar day, for the follow-up a move sets or clears.
const StatusBody = z.object({ status: Status, outcome: Outcome.optional(), note: z.string().optional(), today: IsoDate.optional(), from: Status.optional(), snoozeUntil: z.string().optional(), snoozeForever: z.literal(true).optional(), ending: Ending.nullable().optional() });
const NoteBody = z.strictObject({ eventId: z.int().positive(), note: z.string() });
// `intent` and `client` (the employer the user typed) are research only, and one at a time. `client` has each run of whitespace
// collapsed to one space and is trimmed before its length check, so what is stored and researched is one line.
const RunBody = z.object({
  kind: z.enum(['read', 'match', 'screen', 'research', 'score', 'posts']), fromLink: z.boolean().optional(),
  intent: z.enum(['refresh', 'stale']).optional(), client: z.string().transform((s) => s.replace(/\s+/g, ' ').trim()).pipe(z.string().min(1).max(120)).optional(),
}).refine((b) => (b.intent === undefined && b.client === undefined) || (b.kind === 'research' && (b.intent === undefined || b.client === undefined)), {
  message: 'intent and client go with a research run, one at a time',
});
const AutoDismissBody = z.strictObject({ below: z.int().min(1).max(10) });
const PostsBody = z.strictObject({ urlKey: z.string().min(1), removed: z.boolean() });
// Mark all viewed and OK all send every listed id in one request. 10,000 is twice the 5,000-job board the app is sized for: about
// 540 KB of JSON for OK items and 170 KB for viewed ids at the largest ids, under the 1 MB body limit (configure.ts), and under
// SQLite's 32,766 bound parameters (markViewed). LISTED_MAX lives in @jh/shared.
const ViewedBody = z.strictObject({ ids: z.array(z.int().positive()).min(1).max(LISTED_MAX) });
const RejectedItem = z.strictObject({ jobId: z.int().positive(), eventId: z.int().positive() });
const RejectedItems = z.strictObject({ items: z.array(RejectedItem).min(1).max(LISTED_MAX) });
/** OK / OK all: a moved copy's item may carry `same: true` (the user agreed it is the same job); absent means OK all's null answer. `other`:
 * the look-alike the user picked, only with `same`. */
const OkItems = z.strictObject({ items: z.array(RejectedItem.extend({ same: z.literal(true).optional(), other: z.int().positive().optional() })
  .refine((i) => i.other === undefined || i.same, { message: 'other goes with same: true' })).min(1).max(LISTED_MAX) });
const oneEach = (items: { id: number }[]) => new Set(items.map((i) => i.id)).size === items.length;
/** Follow-ups closed at once. `from` and `followUpOn`: what the list showed (Follow up has no snoozed or finished job). */
const CloseBody = z.strictObject({
  items: z.array(z.strictObject({ id: z.int().positive(), from: Status.exclude(['snoozed', 'done']), followUpOn: IsoDate })).min(1).max(CLOSE_MAX).refine(oneEach, 'each job once'),
  outcome: Outcome, ending: Ending.optional(),
});
const UndoCloseBody = z.strictObject({ items: z.array(z.strictObject({ id: z.int().positive(), eventId: z.int().positive() })).min(1).max(CLOSE_MAX).refine(oneEach, 'each job once'), outcome: Outcome, ending: Ending.optional() });
/** `source` is the Back / Undo marker, never a score. */
const ScoresBody = z.intersection(YourScoresPatch, z.strictObject({ source: z.enum(['back', 'undo']).optional() }));
/** `housekeeping`: the app putting jobs back (Bring them back, an Undo), which is no opinion of them. */
const MoveBackBody = z.strictObject({ eventId: z.int().positive(), scores: YourScoresPatch.optional(), housekeeping: z.boolean().optional() });
const UndoMoveBackBody = z.strictObject({ eventId: z.int().positive().optional() });
/** The looks one answer may name. A DoS bound only: the real limit is the set of looks still open, which the service checks (Undos and a
 * held flag can take it past LOOK_CAP). */
const Others = z.array(z.int().positive()).min(1).max(100);
const DuplicateAnswerBody = z.strictObject({ same: z.boolean(), eventId: z.int().positive(), others: Others.optional() })
  .refine((b) => !(b.same && b.others), 'others is for Different only');
const UndoDuplicateAnswerBody = z.union([
  z.strictObject({ eventId: z.int().positive(), others: Others.optional() }), z.strictObject({ eventId: z.int().positive(), other: z.int().positive() }),
]);
const ApplyAgainBody = z.strictObject({ on: z.boolean() });
const AdjustBody = z.strictObject({ adjust: z.boolean() });
const SourceBody = z.union([z.strictObject({ pdfPath: z.string().min(1) }), z.strictObject({ text: z.string().min(1) })]);

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService, private readonly links: LinksService) {}

  @Get() list() {
    return this.jobs.list();
  }

  @Post('auto-dismiss') autoDismiss(@Body() body: unknown) {
    return this.jobs.dismissBelowLine(parse(AutoDismissBody, body).below);
  }

  @Post('viewed') viewed(@Body() body: unknown) {
    return this.jobs.markViewed(parse(ViewedBody, body).ids);
  }

  @Post('wake-seen') wakeSeen(@Body() body: unknown) {
    return this.jobs.markWakeSeen(parse(ViewedBody, body).ids);
  }

  @Post('rejected/ok') okRejected(@Body() body: unknown) {
    return this.jobs.okRejected(parse(OkItems, body).items);
  }

  @Post('rejected/ok/undo') undoOk(@Body() body: unknown) {
    return this.jobs.undoOk(parse(RejectedItems, body).items);
  }

  @Post('close') @HttpCode(200) close(@Body() body: unknown) {
    const { items, ...how } = parse(CloseBody, body);
    return this.jobs.closeMany(items, how);
  }

  @Post('close/undo') @HttpCode(200) undoClose(@Body() body: unknown) {
    const { items, ...how } = parse(UndoCloseBody, body);
    return this.jobs.undoCloseMany(items, how);
  }

  @Post('stale-ok') staleOk(@Body() body: unknown) {
    return this.jobs.dismissStale(parse(ViewedBody, body).ids);
  }

  @Post('stale-ok/undo') undoStaleOk(@Body() body: unknown) {
    return this.jobs.undoStaleOk(parse(ViewedBody, body).ids);
  }

  @Post('links/undo') @HttpCode(204) undoLink(@Body() body: unknown) {
    this.links.undo(parse(z.strictObject({ change: z.int().positive() }), body).change);
  }

  @Get(':id') detail(@Param('id', ParseIntPipe) id: number) {
    return this.jobs.detail(id);
  }

  @Get(':id/runs') runs(@Param('id', ParseIntPipe) id: number, @Query('kind') kind: unknown) {
    return this.jobs.runs(id, parse(RunKind, kind));
  }

  @Post() create(@Body() body: unknown, @Req() req: IncomingMessage) {
    const b = parse(CreateBody, body);
    const result = this.jobs.create(b.urls, b.dryRun ?? false);
    // A paired extension adds, but learns nothing about the board: duplicates and archived would say what is on it.
    return paired.has(req) ? {} : result;
  }

  @Post('manual') createManual(@Body() body: unknown) {
    const r = ManualJobInput.safeParse(body);
    if (!r.success) {
      // the form shows this message; a field it names gets its own words, anything else (an unknown key) the generic one.
      const field = r.error.issues[0].path[0];
      const words = copy.manualInvalid;
      throw new BadRequestException(typeof field === 'string' && Object.keys(words).includes(field) ? words[field as keyof typeof words] : words.other);
    }
    return this.jobs.createManual(r.data);
  }

  /** Undo of a job just typed by hand: takes it away again, only while nothing else has happened to it. */
  @Post(':id/manual/undo') @HttpCode(200) undoManual(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.undoManual(id, parse(z.strictObject({ notes: z.string().optional() }), body).notes);
    return {};
  }

  @Patch(':id') patch(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.patch(id, parse(PatchBody, body));
    return this.jobs.detail(id);
  }

  @Patch(':id/posts') @HttpCode(204) posts(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { urlKey, removed } = parse(PostsBody, body);
    this.jobs.setPostRemoved(id, urlKey, removed);
  }

  /** The jobs to pick from for "Same job as another". */
  @Get(':id/picks') picks(@Param('id', ParseIntPipe) id: number) {
    return this.links.picksFor(id);
  }

  @Post(':id/links') @HttpCode(200) link(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { url, confirm } = parse(z.strictObject({ url: z.string().max(8000), confirm: z.int().positive().optional() }), body);
    return this.links.link(id, url, { confirm });
  }

  /** This job becomes another post of `into`. */
  @Post(':id/same-as') @HttpCode(200) sameAs(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.links.same(id, parse(z.strictObject({ into: z.int().positive() }), body).into);
  }

  @Patch(':id/status') status(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const b = parse(StatusBody, body);
    const moved = this.jobs.setStatus(id, b.status, 'user', { outcome: b.outcome, note: b.note, today: b.today, from: b.from, snoozeUntil: b.snoozeUntil, snoozeForever: b.snoozeForever, ending: b.ending });
    return { ...this.jobs.detail(id), ...moved };
  }

  @Patch(':id/status/note') note(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { eventId, note } = parse(NoteBody, body);
    this.jobs.setMoveNote(id, eventId, note);
    return this.jobs.detail(id);
  }

  @Post(':id/same') same(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const same = this.jobs.sameCopy(id, parse(z.strictObject({ other: z.int().positive().optional() }), body ?? {}).other);
    return { ...this.jobs.detail(id), ...same };
  }

  @Put(':id/scores') scores(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { source, ...patch } = parse(ScoresBody, body);
    this.jobs.setScores(id, patch, source);
    return this.jobs.detail(id);
  }

  @Put(':id/adjust') adjust(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.setAdjust(id, parse(AdjustBody, body).adjust);
    return this.jobs.detail(id);
  }

  @Post(':id/status/undo') undoMove(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.undoMove(id, parse(z.strictObject({ eventId: z.number().int() }), body).eventId);
    return this.jobs.detail(id);
  }

  @Post(':id/move-back') moveBack(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const b = parse(MoveBackBody, body);
    const eventId = this.jobs.moveBack(id, b.eventId, b.scores, b.housekeeping);
    return { ...this.jobs.detail(id), eventId };
  }

  @Post(':id/move-back/undo') undoMoveBack(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.undoMoveBack(id, parse(UndoMoveBackBody, body ?? {}).eventId);
    return this.jobs.detail(id);
  }

  @Post(':id/run') @HttpCode(202) run(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { kind, fromLink, intent, client } = parse(RunBody, body);
    this.jobs.run(id, kind, fromLink, { intent, client });
  }

  @Post(':id/not-duplicate') @HttpCode(202) notDuplicate(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.jobs.notDuplicate(id, parse(z.strictObject({ others: Others.optional() }), body ?? {}).others);
  }

  @Post(':id/not-duplicate/undo') @HttpCode(202) undoNotDuplicate(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const b = parse(z.union([z.strictObject({ others: Others }), z.strictObject({ other: z.int().positive() })]), body); // `other`: a tab from before the list
    this.jobs.undoNotDuplicate(id, 'others' in b ? b.others : [b.other]);
  }

  @Post(':id/unfold') @HttpCode(200) unfold(@Param('id', ParseIntPipe) id: number) {
    return this.jobs.unfold(id);
  }

  @Post(':id/unfold/undo') @HttpCode(200) undoUnfold(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.undoUnfold(id, parse(z.strictObject({ eventId: z.int().positive() }), body).eventId);
    return {};
  }

  @Post(':id/apply-again') @HttpCode(202) applyAgain(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    this.jobs.applyAgain(id, parse(ApplyAgainBody, body).on);
  }

  @Post(':id/duplicate-answer') @HttpCode(202) duplicateAnswer(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const { same, eventId, others } = parse(DuplicateAnswerBody, body);
    return this.jobs.dupAnswer(id, same, eventId, others);
  }

  @Post(':id/duplicate-answer/undo') @HttpCode(202) undoDuplicateAnswer(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    const b = parse(UndoDuplicateAnswerBody, body);
    this.jobs.undoDupAnswer(id, b.eventId, 'other' in b ? [b.other] : b.others);
  }

  @Post(':id/source') async source(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    await this.jobs.setSource(id, parse(SourceBody, body));
  }

  /** The same, from a file chosen in the browser: multipart `file`. */
  @Post(':id/source/file') @UseFilters(TooBig) @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD } }))
  async sourceFile(@Param('id', ParseIntPipe) id: number, @UploadedFile() file?: { buffer: Buffer }) {
    if (!file) throw new BadRequestException('Upload a PDF file.');
    await this.jobs.setSource(id, { pdf: file.buffer });
  }
}
