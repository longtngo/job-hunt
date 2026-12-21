import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { ApplyDetails, ApplyReviewAt, LINKEDIN_MAX, listedHomeCity, Preferences, scoreStale, scoreWeightsFromProfile, staleOkKey, type ApplyStop, type AutoDismiss, type BreakdownKey, type DupAnswer, type DupAuto, type GreenhouseIntegration, type LinkedinIntegration, type LinkedinLoginState, type LinkedinSource, type ProfileData } from '@jh/shared';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbHandle } from '../db/db';
import { duplicateAnswers, jobs, profile, runs } from '../db/schema';
import { newestAnswers } from '../jobs/duplicates';
import { CHUNK } from '../learning/state';
import { labeller, matchOutput, runsById } from '../jobs/jobs.service';
import { DB } from '../db/tokens';
import { PipelineService } from '../pipeline/pipeline.service';
import type { ReadOutcome } from '../reader/linkedin-browser';
import { profileIsEmpty } from './empty';
import { readResume } from './extract';

export const PROFILE_HOME = Symbol('PROFILE_HOME');

const canon = (p: Preferences) => JSON.stringify(Preferences.parse(p));
/** Per active (not archived, R10; not snoozed, so the sweep leaves a paused job alone) job: its newest real score's profile version (realId null: it never had one) and whether any score run finished. */
const SCORES = `SELECT j.id AS jobId, j.stale_ok AS staleOk, r.id AS realId, r.profile_version AS version,
 CASE WHEN json_valid(r.output_json) THEN json_type(r.output_json, '$.homeCity') END AS cityType, CASE WHEN json_valid(r.output_json) THEN json_extract(r.output_json, '$.homeCity') END AS city,
 (SELECT CASE WHEN json_valid(output_json) AND json_type(output_json, '$.salary') = 'text' THEN json_extract(output_json, '$.salary') END FROM runs WHERE job_id = j.id AND kind = 'read' AND state = 'done' ORDER BY id DESC LIMIT 1) AS salary,
    EXISTS (SELECT 1 FROM runs WHERE job_id = j.id AND kind = 'score' AND state = 'done') AS anyDone
  FROM jobs j LEFT JOIN runs r ON r.id = (SELECT MAX(id) FROM runs WHERE job_id = j.id AND kind = 'score' AND state = 'done'
    AND output_json IS NOT NULL AND output_json <> 'null' AND json_valid(output_json))
  WHERE j.archived_at IS NULL`;
const NOT_SNOOZED = " AND j.status <> 'snoozed'";

@Injectable()
export class ProfileService {
  private readonly log = new Logger('profile');
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly pipeline: PipelineService,
    @Inject(PROFILE_HOME) private readonly home: string,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private row() {
    return this.db.select().from(profile).where(eq(profile.id, 1)).get()!;
  }
  /** Job ids to re-score under the current profile, split in JS; none while it is empty (a score then would be empty). */
  private staleAndUnscored(p: ReturnType<ProfileService['row']>, withSnoozed = false): { stale: number[]; unscored: number[] } {
    const out: { stale: number[]; unscored: number[] } = { stale: [], unscored: [] };
    if (profileIsEmpty(p)) return out;
    for (const r of this.handle.sqlite.prepare(withSnoozed ? SCORES : SCORES + NOT_SNOOZED).all() as { jobId: number; realId: number | null; version: number | null; staleOk: string | null; cityType: string | null; city: string | null; salary: string | null; anyDone: number }[]) {
      if (r.realId === null) {
        if (r.anyDone) out.unscored.push(r.jobId);
      } else if (scoreStale({ version: r.version, city: r.cityType === null ? undefined : r.city, salary: r.salary, staleOk: r.staleOk }, p)) out.stale.push(r.jobId);
    }
    return out;
  }

  /** Dismiss the Score stale label on every job whose card shows it: the card rule, so a snoozed job is included (the sweep and count leave it alone); archived never. */
  dismissAllStale(): { ids: number[] } {
    const p = this.row();
    const { stale } = this.staleAndUnscored(p, true);
    const key = staleOkKey(p.version, p.homeCity);
    const ids: number[] = [];
    // One statement per CHUNK ids (SQLite refuses more than 32,766 bound parameters), in one transaction: all or nothing, as one statement was.
    this.db.transaction(() => {
      for (let i = 0; i < stale.length; i += CHUNK) ids.push(...this.db.update(jobs).set({ staleOk: key }).where(inArray(jobs.id, stale.slice(i, i + CHUNK))).returning({ id: jobs.id }).all().map((r) => r.id));
    });
    return { ids };
  }

  get(): ProfileData {
    const p = this.row();
    const { stale, unscored } = this.staleAndUnscored(p);
    let resumeImportedAt: number | null = null;
    try {
      // ponytail: the file's mtime stands in for an import timestamp (no column). Upgrade: add resume_imported_at.
      if (p.resumeFile) resumeImportedAt = statSync(join(this.home, 'resume', p.resumeFile)).mtimeMs;
    } catch {
      /* file gone: unknown */
    }
    return {
      preferences: JSON.parse(p.prefsJson) as Partial<Preferences>,
      resumeFile: p.resumeFile,
      resumeImportedAt,
      version: p.version,
      scoreWeights: scoreWeightsFromProfile(p.scoreWeights).weights,
      staleCount: stale.length,
      unscoredCount: unscored.length,
      autoDismiss: { enabled: p.autoDismissOn, below: p.autoDismissBelow, quiet: p.autoDismissQuiet },
      dupAuto: { enabled: p.dupAutoOn, min: p.dupAutoMin },
      dupAnswers: this.dupAnswers(),
      homeCity: listedHomeCity(p.homeCity),
      useLearned: p.useLearned,
      name: p.linkedinName ?? null,
      apply: JSON.parse(p.applyJson) as ApplyDetails,
      applyStop: p.applyStop as ApplyStop,
      applyReviewAt: ApplyReviewAt.catch('page').parse(p.applyReviewAt),
      applyKeepOpenMin: p.applyKeepOpenMin,
      toolCalls: p.toolCalls,
    };
  }

  /** Every counted answer: the newest row per (job, run) with same not null, newest first. An OK (same null) is never counted, and a row whose
   * run names no original or confidence is left out. */
  private dupAnswers(): DupAnswer[] {
    const newest = newestAnswers(this.db.select().from(duplicateAnswers).orderBy(desc(duplicateAnswers.id)).all());
    const runOf = runsById(this.db, [...new Set(newest.map((a) => a.runId))]); // once, as the originals are labelled once
    const label = labeller(this.db);
    return newest.flatMap((a) => {
      if (a.same === null) return [];
      const o = matchOutput(runOf.get(a.runId));
      const orig = o?.copyOf == null ? undefined : label(o.copyOf);
      return o?.copyOf != null && orig && o.confidence !== undefined ? [{ jobId: a.jobId, otherId: o.copyOf, title: orig.title, company: orig.company, confidence: o.confidence, same: a.same, at: a.at.toISOString() }] : [];
    });
  }

  /** What the side chat's prompt is given about you: resume, LinkedIn text and preferences, read live (never cached). */
  chatProfile(): { resumeText: string | null; linkedinText: string | null; preferences: Preferences; toolCalls: number } {
    const p = this.row();
    const preferences = Preferences.partial().parse(JSON.parse(p.prefsJson));
    return { resumeText: p.resumeText, linkedinText: p.linkedinText, toolCalls: p.toolCalls, preferences: { ...preferences, dealbreakers: preferences.dealbreakers ?? [] } as Preferences };
  }

  linkedinText(): { text: string | null } {
    return { text: this.row().linkedinText ?? null };
  }

  /** Added = a login state or text exists. The state columns stay out of store()'s `changed`: they never bump the version. */
  linkedin(): Omit<LinkedinIntegration, 'task' | 'view'> {
    const p = this.row();
    return {
      added: p.linkedinLogin != null || p.linkedinText != null,
      login: { state: (p.linkedinLogin as LinkedinLoginState | null) ?? 'none', at: p.linkedinLoginAt?.getTime() ?? null, readOkAt: p.linkedinReadOkAt?.getTime() ?? null },
      profile: p.linkedinText == null ? null : { chars: p.linkedinText.length, source: p.linkedinSource as LinkedinSource | null, addedAt: p.linkedinImportedAt?.getTime() ?? null },
    };
  }

  addLinkedin(): void {
    this.store({ linkedinLogin: this.row().linkedinLogin ?? 'none' });
  }

  /** `cause` and `extra` only feed the linkedin-state log line (never the row); `liAt` is left out when unknown.
   * `name` rides the same UPDATE: logout always clears it, undefined keeps it. It stays out of store()'s `changed` (no version bump). */
  setLinkedinLogin(state: LinkedinLoginState, cause = 'other', extra: { wall?: string; liAt?: boolean } = {}, name?: string | null): void {
    const from = this.linkedin().login.state;
    const linkedinName = state === 'none' ? null : name; // logout always clears; undefined keeps the saved name
    this.store({ linkedinLogin: state, linkedinLoginAt: new Date(), ...(linkedinName !== undefined && { linkedinName }) });
    if (from !== state) this.log.log({ event: 'linkedin-state', from, to: state, cause, ...extra });
  }

  /** I4: a read that works while `ok` stamps read_ok_at; a wall while `ok` expires the login; anything else changes nothing. */
  linkedinReadOutcome(o: ReadOutcome): void {
    if (this.row().linkedinLogin !== 'ok') return;
    if (o.kind === 'ok') this.store({ linkedinReadOkAt: new Date() });
    else if (o.kind === 'wall') this.setLinkedinLogin('expired', 'read', { ...(o.wall && { wall: o.wall }), liAt: o.session });
  }

  setLinkedinProfile(text: string, source: LinkedinSource): void {
    this.store({ linkedinText: text, linkedinImportedAt: new Date(), linkedinSource: source, linkedinLogin: this.row().linkedinLogin ?? 'none' });
  }

  removeLinkedin(): void {
    this.store({ linkedinLogin: null, linkedinLoginAt: null, linkedinReadOkAt: null, linkedinSource: null, linkedinText: null, linkedinImportedAt: null, linkedinName: null });
  }

  /** The Greenhouse sign-in columns (NULL = not added, login none). They never bump the version. */
  greenhouse(): Omit<GreenhouseIntegration, 'task' | 'view'> {
    const p = this.row();
    return { added: p.greenhouseAdded === true, login: { state: (p.greenhouseLogin as GreenhouseIntegration['login']['state'] | null) ?? 'none', at: p.greenhouseLoginAt?.getTime() ?? null } };
  }

  addGreenhouse(): void {
    this.store({ greenhouseAdded: true, greenhouseLogin: this.row().greenhouseLogin ?? 'none' });
  }

  /** A state write on a Greenhouse that was never added (or was removed meanwhile) changes nothing. */
  setGreenhouse(state: GreenhouseIntegration['login']['state'], cause = 'other'): void {
    const from = this.greenhouse();
    if (!from.added) return;
    this.store({ greenhouseLogin: state, greenhouseLoginAt: new Date() });
    if (from.login.state !== state) this.log.log({ event: 'greenhouse-state', from: from.login.state, to: state, cause });
  }

  removeGreenhouse(): void {
    this.store({ greenhouseAdded: null, greenhouseLogin: null, greenhouseLoginAt: null });
  }

  /** Bumps the profile version once, and only if `set` changes stored content (I11). */
  private store(set: Partial<typeof profile.$inferInsert>) {
    if (!Object.keys(set).length) return;
    this.db.transaction((tx) => {
      const cur = tx.select().from(profile).where(eq(profile.id, 1)).get()!;
      const changed = (['prefsJson', 'resumeText', 'linkedinText'] as const).some((k) => k in set && set[k] !== cur[k]);
      tx.update(profile).set({ ...set, ...(changed && { version: sql`${profile.version} + 1` }) }).where(eq(profile.id, 1)).run();
    });
  }

  applyPaused(): boolean {
    return this.row().applyPaused;
  }

  setApplyPaused(p: boolean): void {
    this.store({ applyPaused: p });
  }

  setApplyEnabled(on: boolean): void {
    this.store({ applyEnabled: on });
  }

  // ponytail: scoreWeights is stored as the controller's strict schema parsed it, not re-parsed here (apply is). Ceiling: a
  // caller that bypasses the controller could store an out-of-range weight. Upgrade: scoreWeights.parse(b.scoreWeights) -
  // the reader already resets a refused key to the default on read, so no score breaks either way.
  update(b: { preferences?: Preferences; resumeText?: string; linkedinText?: string | null; autoDismiss?: AutoDismiss; scoreWeights?: Record<BreakdownKey, number>; homeCity?: string | null; useLearned?: boolean; learnRuleMin?: number; apply?: ApplyDetails; applyStop?: ApplyStop; applyReviewAt?: ApplyReviewAt; applyKeepOpenMin?: number; toolCalls?: number; dupAuto?: DupAuto }) {
    // Pasted LinkedIn text; blank or null removes it.
    const li = b.linkedinText === undefined ? undefined : b.linkedinText?.trim() || null;
    // Typed text replaces the uploaded file as the resume source, so the file name must not linger.
    this.store({ ...(b.preferences && { prefsJson: canon(b.preferences) }), ...(b.resumeText !== undefined && { resumeText: b.resumeText, resumeFile: null }), ...(li !== undefined && { linkedinText: li, linkedinImportedAt: li ? new Date() : null, linkedinSource: li ? 'paste' : null, ...(li && { linkedinLogin: this.row().linkedinLogin ?? 'none' }) }), ...(b.autoDismiss && { autoDismissOn: b.autoDismiss.enabled, autoDismissBelow: b.autoDismiss.below, autoDismissQuiet: b.autoDismiss.quiet }), ...(b.dupAuto && { dupAutoOn: b.dupAuto.enabled, dupAutoMin: b.dupAuto.min }), ...(b.scoreWeights && { scoreWeights: JSON.stringify(b.scoreWeights) }), ...(b.homeCity !== undefined && { homeCity: b.homeCity }), ...(b.useLearned !== undefined && { useLearned: b.useLearned }), ...(b.learnRuleMin !== undefined && { learnRuleMin: b.learnRuleMin }), ...(b.apply && { applyJson: JSON.stringify(ApplyDetails.parse(b.apply)) }), ...(b.applyStop && { applyStop: b.applyStop }), ...(b.applyReviewAt && { applyReviewAt: b.applyReviewAt }), ...(b.applyKeepOpenMin !== undefined && { applyKeepOpenMin: b.applyKeepOpenMin }), ...(b.toolCalls !== undefined && { toolCalls: b.toolCalls }) }); // autoDismiss, dupAuto, homeCity, useLearned, learnRuleMin, toolCalls, the apply settings and the score weights stay out of store()'s `changed`: none bumps the profile version (a city marks score stale only through its own recorded city and band: bandMoved). A weight is not an AI input, so re-scoring cannot change the displayed average, and a bump would mark every scored job stale so one Re-score click queues an AI call each.
    return this.get();
  }

  async uploadResume(originalName: string, bytes: Buffer) {
    const { file, text } = await readResume(originalName, bytes);
    mkdirSync(join(this.home, 'resume'), { recursive: true });
    writeFileSync(join(this.home, 'resume', file), bytes);
    // ponytail: a re-upload under another name leaves the old file behind; harmless, and never deleted without a user ask.
    this.store({ resumeFile: file, resumeText: text });
    return this.get();
  }

  /** The text only: unlike a resume, the file is not kept. */
  async uploadLinkedin(originalName: string, bytes: Buffer) {
    const text = (await readResume(originalName, bytes)).text.trim(); // trimmed like a paste, so both share one limit
    if (text.length > LINKEDIN_MAX) throw new BadRequestException('That file has more than 50,000 characters of text; is it your LinkedIn profile?');
    this.setLinkedinProfile(text, 'pdf');
    return this.get();
  }

  rescoreStale(): { queued: number } {
    const { stale, unscored } = this.staleAndUnscored(this.row());
    const ids = [...stale, ...unscored];
    this.db.transaction(() => ids.forEach((id) => this.pipeline.enqueue(id, 'score')));
    return { queued: ids.length };
  }
}
