import { BadRequestException, Body, Controller, Get, Patch, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApplyDetails, ApplyReviewAt, ApplyStop, AutoDismiss, DupAuto, HOME_CITY_NAMES, LINKEDIN_MAX, PAY_TEXT_HELP, Preferences, SearchInput, TOOL_CALLS_MAX, TOOL_CALLS_MIN, isPayText, scoreWeights } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { PipelineService } from '../pipeline/pipeline.service';
import { type ProfileChange, ProfileService } from './profile.service';

// Settings shows it under the minutes field.
const CALLS = `Enter a whole number of calls from ${TOOL_CALLS_MIN} to ${TOOL_CALLS_MAX}.`;
const MINUTES = 'Enter a whole number of minutes from 1 to 120.';
/** `seen`: the count the person pressed on. A page from before it sends none. */
const RescoreBody = z.strictObject({ seen: z.int().nonnegative().optional() });
// Checked here, not in the shared schema: a value already stored must still read.
const Prefs = Preferences.extend({ minSalary: z.string().refine(isPayText, PAY_TEXT_HELP) });
/** null = off. The same choices as a saved search. */
const ClosedEvery = SearchInput.shape.everyHours;
const PutBody = z.strictObject({ preferences: Prefs.optional(), resumeText: z.string().optional(), linkedinText: z.string().max(LINKEDIN_MAX, 'LinkedIn text can be at most 50,000 characters.').nullable().optional(), autoDismiss: AutoDismiss.optional(), dupAuto: DupAuto.optional(), scoreWeights: scoreWeights.optional(), homeCity: z.enum(HOME_CITY_NAMES as [string, ...string[]]).nullable().optional(), useLearned: z.boolean().optional(), learnRuleMin: z.int().min(1).max(10).optional(), apply: ApplyDetails.optional(), applyStop: ApplyStop.optional(), applyReviewAt: ApplyReviewAt.optional(), applyKeepOpenMin: z.number(MINUTES).int(MINUTES).min(1, MINUTES).max(120, MINUTES).optional(), toolCalls: z.number(CALLS).int(CALLS).min(TOOL_CALLS_MIN, CALLS).max(TOOL_CALLS_MAX, CALLS).optional(), closedEveryHours: ClosedEvery.optional() });
/** PATCH: only what changed, inside the objects too; the merged result is checked again by the whole schemas (ProfileService.patch). */
const chips = z.strictObject({ add: z.array(z.string()), remove: z.array(z.string()) });
// Each application detail on its own, null unsetting it.
const applyPatch = z.strictObject(Object.fromEntries(Object.entries(ApplyDetails.shape).map(([k, field]) => [k, field.nullable()])));
const PatchBody = PutBody.extend({ skillShare: z.int().min(0).max(100).optional(), apply: applyPatch.optional(), preferences: z.strictObject({ ...Prefs.shape, dealbreakers: chips }).partial().optional(), autoDismiss: AutoDismiss.partial().optional(), dupAuto: DupAuto.partial().optional(), scoreWeights: scoreWeights.partial().optional(),
  // An Undo names the values it expects to replace (ProfileService.patch).
  expect: z.strictObject({ applyStop: ApplyStop, applyReviewAt: ApplyReviewAt, autoDismiss: AutoDismiss.partial(), dupAuto: DupAuto.partial(), closedEveryHours: ClosedEvery, apply: z.strictObject({ fillSelfId: z.boolean() }).partial() }).partial().optional() });
export const MAX_UPLOAD = 10 * 1024 * 1024;

@Controller()
export class ProfileController {
  constructor(
    private readonly profile: ProfileService,
    private readonly pipeline: PipelineService,
  ) {}

  @Get('profile') get() {
    return this.profile.get();
  }

  @Get('profile/linkedin-text') linkedinText() {
    return this.profile.linkedinText();
  }

  @Put('profile') put(@Body() body: unknown) {
    return this.profile.update(parse(PutBody, body));
  }

  @Patch('profile') patch(@Body() body: unknown) {
    return this.profile.patch(parse(PatchBody, body) as ProfileChange);
  }

  @Post('profile/resume')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD } }))
  resume(@UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('Upload a PDF or Word file.');
    return this.profile.uploadResume(file.originalname, file.buffer);
  }

  /** A LinkedIn "Save to PDF" (or any PDF/Word copy of the profile), read the same way as a resume. */
  @Post('profile/linkedin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD } }))
  linkedin(@UploadedFile() file?: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('Upload a PDF or Word file.');
    return this.profile.uploadLinkedin(file.originalname, file.buffer);
  }

  @Post('jobs/rescore-stale') rescoreStale(@Body() body: unknown) {
    return this.profile.rescoreStale(parse(RescoreBody, body ?? {}).seen);
  }

  @Post('jobs/stale-ok/all') dismissAllStale() {
    return this.profile.dismissAllStale();
  }

  @Post('ai/resume') resumeAi() {
    this.pipeline.resumeAi();
  }
}
