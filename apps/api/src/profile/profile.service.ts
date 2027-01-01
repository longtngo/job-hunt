import { BadRequestException, Inject, Injectable, Logger, ConflictException } from '@nestjs/common';
import { ApplyDetails, ApplyReviewAt, AutoDismiss, DEFAULT_WEIGHTS, DEFAULT_WORK_MODE, DUP_AUTO_DEFAULT, DupAuto, LINKEDIN_MAX, listedHomeCity, Preferences, salaryKey, scoreStale, scoreWeights, scoreWeightsFromProfile, staleOkKey, type ApplyStop, type BreakdownKey, type DupAnswer, type GreenhouseIntegration, type LinkedinIntegration, type LinkedinLoginState, type LinkedinSource, type ProfileData } from '@jh/shared';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbHandle } from '../db/db';
import { career, duplicateAnswers, jobs, profile, runs } from '../db/schema';
import { copyOfOutput, foldsOf, lookOf, newestAnswers } from '../jobs/duplicates';
import { CHUNK } from '../learning/state';
import { labeller, matchOutput, runsById } from '../jobs/jobs.service';
import { DB } from '../db/tokens';
import { PipelineService } from '../pipeline/pipeline.service';
import { effectiveText, resumeLabel } from '../resumes/current';
import { aboutOf, putList, readSettings } from '../skills/state';
import type { ReadOutcome } from '../reader/linkedin-browser';
import { profileIsEmpty } from './empty';
import { readResume } from './extract';

export const PROFILE_HOME = Symbol('PROFILE_HOME');

const canon = (p: Preferences) => JSON.stringify(Preferences.parse(p));
/** What a column says to a score: the preferences with each text trimmed and the lowest salary as its amount, so the same thing written
 * otherwise makes no score old. */
const said = (column: string, value: unknown) => (column === 'prefsJson' ? JSON.stringify(json(value as string), (k, v) => (typeof v !== 'string' ? v : k === 'minSalary' ? salaryKey(v) : v.trim())) : value);
/** PATCH's body, as the controller parsed it: only what changed, chips as what to add and remove. */
export type ProfileChange = Omit<Parameters<ProfileService['update']>[0], 'preferences' | 'autoDismiss' | 'dupAuto' | 'scoreWeights' | 'apply'> & {
  /** A field sent null (or blank) is unset. */
  apply?: { [K in keyof ApplyDetails]?: ApplyDetails[K] | null };
  /** The skills' part of the score, in percent. It is stored with the skill list, and saved here so Scoring saves in one request. */
  skillShare?: number;
  preferences?: Partial<Omit<Preferences, 'dealbreakers'>> & { dealbreakers?: { add: string[]; remove: string[] } };
  autoDismiss?: Partial<AutoDismiss>; dupAuto?: Partial<DupAuto>; scoreWeights?: Partial<Record<BreakdownKey, number>>;
  /** What the writer believes is stored: where another value is, the write is refused (409). An Undo sends it. */
  expect?: { applyStop?: ApplyStop; applyReviewAt?: ApplyReviewAt; autoDismiss?: Partial<AutoDismiss>; dupAuto?: Partial<DupAuto>; closedEveryHours?: ProfileData['closedEveryHours']; apply?: { fillSelfId?: boolean } };
};
const json = (text: string): unknown => { try { return JSON.parse(text); } catch { return {}; } };
/** A stored object read field by field: one that does not parse takes its default. */
const readFields = <T extends object>(shape: Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown } }>, stored: unknown, fallback: T): T =>
  Object.fromEntries(Object.entries(shape).map(([k, field]) => {
    const r = field.safeParse((stored as Record<string, unknown> | null)?.[k]);
    return [k, r.success ? r.data : (fallback as Record<string, unknown>)[k]];
  })) as T;
/** What a preference not yet stored reads as, so that one field can be saved on its own. */
const NO_PREFERENCES: Preferences = { minSalary: '', workMode: DEFAULT_WORK_MODE, locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '' };
/** Per active (not archived, R10; not snoozed, a paused job has no label, count, Dismiss or Re-score until it wakes) job: its newest real score's profile version (realId null: it never had one) and whether any score run finished. */
const SCORES = `SELECT j.id AS jobId, j.stale_ok AS staleOk, r.id AS realId, r.profile_version AS version,
 CASE WHEN json_valid(r.output_json) THEN json_type(r.output_json, '$.homeCity') END AS cityType, CASE WHEN json_valid(r.output_json) THEN json_extract(r.output_json, '$.homeCity') END AS city,
 (SELECT CASE WHEN json_valid(output_json) AND json_type(output_json, '$.salary') = 'text' THEN json_extract(output_json, '$.salary') END FROM runs WHERE job_id = j.id AND kind = 'read' AND state = 'done' ORDER BY id DESC LIMIT 1) AS salary,
    EXISTS (SELECT 1 FROM runs WHERE job_id = j.id AND kind = 'score' AND state = 'done') AS anyDone
  FROM jobs j LEFT JOIN runs r ON r.id = (SELECT MAX(id) FROM runs WHERE job_id = j.id AND kind = 'score' AND state = 'done'
    AND output_json IS NOT NULL AND output_json <> 'null' AND json_valid(output_json))
  WHERE j.archived_at IS NULL AND j.status <> 'snoozed'`;

/** The stored application details. A parse error quotes what it read, so it is replaced: the text is private and errors reach logs and rows. */
export function storedApply(json: string): ApplyDetails {
  try {
    return JSON.parse(json) as ApplyDetails;
  } catch {
    throw new Error('The stored application details cannot be read.');
  }
}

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
  private staleAndUnscored(p: ReturnType<ProfileService['row']>): { stale: number[]; unscored: number[] } {
    const out: { stale: number[]; unscored: number[] } = { stale: [], unscored: [] };
    if (profileIsEmpty(p)) return out;
    const folds = foldsOf(this.handle);
    for (const r of this.handle.sqlite.prepare(SCORES).all() as { jobId: number; realId: number | null; version: number | null; staleOk: string | null; cityType: string | null; city: string | null; salary: string | null; anyDone: number }[]) {
      if (folds.has(r.jobId)) continue; // a folded copy is not a job
      if (r.realId === null) {
        if (r.anyDone) out.unscored.push(r.jobId);
      } else if (scoreStale({ version: r.version, city: r.cityType === null ? undefined : r.city, salary: r.salary, staleOk: r.staleOk }, p)) out.stale.push(r.jobId);
    }
    return out;
  }

  /** Dismiss the Score stale label on every job whose card shows it: the card rule, so neither a snoozed nor an archived job. */
  dismissAllStale(): { ids: number[] } {
    const p = this.row();
    const { stale } = this.staleAndUnscored(p);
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
    const applies = resumeLabel(this.handle);
    return {
      preferences: JSON.parse(p.prefsJson) as Partial<Preferences>,
      resumeFile: p.resumeFile,
      resumeImportedAt,
      applyResume: applies.name,
      applyResumeSource: applies.source,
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
      apply: storedApply(p.applyJson),
      applyStop: p.applyStop as ApplyStop,
      applyReviewAt: ApplyReviewAt.catch('page').parse(p.applyReviewAt),
      applyKeepOpenMin: p.applyKeepOpenMin,
      toolCalls: p.toolCalls,
      closedEveryHours: p.closedEveryHours as ProfileData['closedEveryHours'],
    };
  }

  /** Every counted answer: the newest row per (job, run, answered job) with same not null, newest first. An OK (same null) is never counted,
   * and a row whose run holds no look with a confidence for that job is left out, and so is a known post's (no AI judged it). */
  private dupAnswers(): DupAnswer[] {
    const rows = this.db.select().from(duplicateAnswers).orderBy(desc(duplicateAnswers.id)).all();
    const runOf = runsById(this.db, [...new Set(rows.map((a) => a.runId))]); // once, as the originals are labelled once
    const newest = newestAnswers(rows, (id) => copyOfOutput(runOf.get(id)?.outputJson ?? null));
    const label = labeller(this.db);
    return newest.flatMap((a) => {
      if (a.same === null) return [];
      const o = matchOutput(runOf.get(a.runId));
      const other = a.otherId ?? o?.copyOf ?? null;
      const look = lookOf(o, other);
      if (!look || look.confidence === undefined || look.via === 'post') return [];
      const orig = label(look.id);
      return orig ? [{ jobId: a.jobId, otherId: look.id, title: orig.title, company: orig.company, confidence: look.confidence, same: a.same, at: a.at.toISOString() }] : [];
    });
  }

  /** What the side chat's prompt is given about you: resume, LinkedIn text and preferences, read live (never cached). */
  chatProfile(): { resumeText: string | null; linkedinText: string | null; preferences: Preferences; toolCalls: number } {
    const p = this.row();
    const preferences = Preferences.partial().parse(JSON.parse(p.prefsJson));
    return { resumeText: effectiveText(this.handle).text, linkedinText: p.linkedinText, toolCalls: p.toolCalls, preferences: { ...preferences, dealbreakers: preferences.dealbreakers ?? [] } as Preferences };
  }

  /** Your email and phone, for the side chat's search guard; never in a prompt from here. */
  contact(): { email?: string; phone?: string } {
    const { email, phone } = storedApply(this.row().applyJson);
    return { email, phone };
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

  private readonly textListeners: (() => void)[] = [];
  private readonly effectiveListeners: (() => void)[] = [];

  /** Called after a write that changed the resume or the LinkedIn text. An outer transaction may still be open, so defer any work. */
  onTextChanged(fn: () => void): void {
    this.textListeners.push(fn);
  }

  /** Called after a committed write that changed what jobs are judged against: the resume applications get, or LinkedIn. */
  onEffectiveChanged(fn: () => void): void {
    this.effectiveListeners.push(fn);
  }

  /** One that throws neither stops the next nor fails the write. */
  private notify(listeners: (() => void)[], event: 'text-listener-failed' | 'effective-listener-failed'): void {
    for (const fn of listeners) {
      try {
        fn();
      } catch (e) {
        this.log.error({ event, kind: e instanceof Error ? e.name : typeof e });
      }
    }
  }

  /** Runs `write` in a transaction (a savepoint when nested). Where it changes what `aboutOf` reads, the profile version is bumped once
   * (`bumped` says that `write` did it itself) and the listeners are called after the outermost commit. Returns what `write` returned. */
  effective<T>(why: 'approve' | 'switch' | 'store' | 'undo', write: () => T, bumped: (r: T) => boolean = () => false): T {
    const nested = this.handle.sqlite.inTransaction;
    const key = () => JSON.stringify(aboutOf(this.handle)); // exact: prompts tell no text from an empty one, so scores do too
    let version: number | undefined;
    const result = this.db.transaction(() => {
      const before = key();
      const r = write();
      if (key() !== before) {
        if (!bumped(r)) this.db.update(profile).set({ version: sql`${profile.version} + 1` }).where(eq(profile.id, 1)).run();
        version = this.row().version;
      }
      return r;
    });
    if (version === undefined) return result;
    const committed = () => {
      if (why !== 'store') this.log.log({ event: 'profile-version-bumped', why });
      this.notify(this.effectiveListeners, 'effective-listener-failed');
    };
    if (!nested) committed();
    // ponytail: the stored version stands in for "the outer transaction committed" (no commit hook). A further bump before this
    // microtask would skip the call; no caller makes one. Upgrade: queue the listeners and drain them where the outer one ends.
    else queueMicrotask(() => { if (this.row().version === version) committed(); });
    return result;
  }

  /** Bumps the profile version once, and only if `set` changes the preferences or what `aboutOf` reads (I11). */
  private store(set: Partial<typeof profile.$inferInsert>) {
    if (!Object.keys(set).length) return;
    let texts = false;
    const write = () => this.db.transaction((tx) => {
      const cur = tx.select().from(profile).where(eq(profile.id, 1)).get()!;
      const differs = (k: 'prefsJson' | 'resumeText' | 'linkedinText') => k in set && said(k, set[k]) !== said(k, cur[k]);
      texts = differs('resumeText') || differs('linkedinText');
      const prefs = differs('prefsJson'); // a text's bump is effective()'s: an upload under an approved copy changes no score
      tx.update(profile).set({ ...set, ...(prefs && { version: sql`${profile.version} + 1` }) }).where(eq(profile.id, 1)).run();
      // LinkedIn's extra pages (the career record's) belong to the text they were read with: any new write of it clears them.
      if ('linkedinText' in set) tx.update(career).set({ pagesJson: null }).run();
      return prefs;
    });
    if ('resumeText' in set || 'linkedinText' in set) this.effective('store', write, (prefs) => prefs);
    else write(); // no text: `aboutOf` cannot change
    if (texts) this.notify(this.textListeners, 'text-listener-failed');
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
  update(b: { preferences?: Preferences; resumeText?: string; linkedinText?: string | null; autoDismiss?: AutoDismiss; scoreWeights?: Record<BreakdownKey, number>; homeCity?: string | null; useLearned?: boolean; learnRuleMin?: number; apply?: ApplyDetails; applyStop?: ApplyStop; applyReviewAt?: ApplyReviewAt; applyKeepOpenMin?: number; toolCalls?: number; dupAuto?: DupAuto; closedEveryHours?: ProfileData['closedEveryHours'] }) {
    // Pasted LinkedIn text; blank or null removes it.
    const li = b.linkedinText === undefined ? undefined : b.linkedinText?.trim() || null;
    // Typed text replaces the uploaded file as the resume source, so the file name must not linger.
    this.store({ ...(b.preferences && { prefsJson: canon(b.preferences) }), ...(b.resumeText !== undefined && { resumeText: b.resumeText, resumeFile: null }), ...(li !== undefined && { linkedinText: li, linkedinImportedAt: li ? new Date() : null, linkedinSource: li ? 'paste' : null, ...(li && { linkedinLogin: this.row().linkedinLogin ?? 'none' }) }), ...(b.autoDismiss && { autoDismissOn: b.autoDismiss.enabled, autoDismissBelow: b.autoDismiss.below, autoDismissQuiet: b.autoDismiss.quiet }), ...(b.dupAuto && { dupAutoOn: b.dupAuto.enabled, dupAutoMin: b.dupAuto.min }), ...(b.scoreWeights && { scoreWeights: JSON.stringify(b.scoreWeights) }), ...(b.homeCity !== undefined && { homeCity: b.homeCity }), ...(b.useLearned !== undefined && { useLearned: b.useLearned }), ...(b.learnRuleMin !== undefined && { learnRuleMin: b.learnRuleMin }), ...(b.apply && { applyJson: JSON.stringify(ApplyDetails.parse(b.apply)) }), ...(b.applyStop && { applyStop: b.applyStop }), ...(b.applyReviewAt && { applyReviewAt: b.applyReviewAt }), ...(b.applyKeepOpenMin !== undefined && { applyKeepOpenMin: b.applyKeepOpenMin }), ...(b.toolCalls !== undefined && { toolCalls: b.toolCalls }), ...(b.closedEveryHours !== undefined && { closedEveryHours: b.closedEveryHours }) }); // autoDismiss, dupAuto, homeCity, useLearned, learnRuleMin, toolCalls, closedEveryHours, the apply settings and the score weights stay out of store()'s `changed`: none bumps the profile version (a city marks score stale only through its own recorded city and band: bandMoved). A weight is not an AI input, so re-scoring cannot change the displayed average, and a bump would mark every scored job stale so one Re-score click queues an AI call each.
    return this.get();
  }

  /** The fields that changed, merged into the stored row in one transaction, so two writers each keep the other's. A refusal stores nothing.
   * A stored value that does not parse takes its default for the merge, so it blocks no neighbour. `replaced` is what was there before, for
   * the fields sent only: sending it back undoes this write (chips: what this one removed is added, and what it added removed). */
  patch({ preferences, autoDismiss, dupAuto, scoreWeights: weights, apply, skillShare, expect = {}, ...rest }: ProfileChange) {
    return this.db.transaction(() => {
      const p = this.row();
      const before = this.get();
      // Objects by the fields named only: a neighbour changed meanwhile is nobody's quarrel.
      const holds = (now: unknown, want: unknown): boolean => (typeof want === 'object' && want ? Object.entries(want).every(([k, v]) => holds((now as Record<string, unknown>)[k], v)) : now === want);
      if (!holds(before, expect)) throw new ConflictException('This setting was changed somewhere else. Nothing was undone.');
      const replaced: Record<string, unknown> = Object.fromEntries(Object.keys(rest).filter((k) => k in before).map((k) => [k, before[k as keyof typeof before]]));
      const next: Parameters<ProfileService['update']>[0] = { ...rest };
      const was = (stored: object, sent: object) => Object.fromEntries(Object.keys(sent).map((k) => [k, (stored as Record<string, unknown>)[k]]));
      if (preferences) {
        const stored = readFields(Preferences.shape, json(p.prefsJson), NO_PREFERENCES);
        const { dealbreakers: change, ...fields } = preferences;
        next.preferences = { ...stored, ...fields };
        replaced['preferences'] = was(stored, fields);
        if (change) {
          const key = (c: string) => c.trim().toLowerCase(); // as the chips list compares them
          const gone = new Set(change.remove.map(key));
          const list = stored.dealbreakers.filter((c) => !gone.has(key(c)));
          const added: string[] = [];
          for (const c of change.add.map((x) => x.trim())) if (c && ![...list, ...added].some((x) => key(x) === key(c))) added.push(c);
          next.preferences.dealbreakers = [...list, ...added];
          replaced['preferences'] = { ...(replaced['preferences'] as object), dealbreakers: { add: stored.dealbreakers.filter((c) => gone.has(key(c))), remove: added } };
        }
      }
      if (autoDismiss) {
        const stored = readFields(AutoDismiss.shape, { enabled: p.autoDismissOn, below: p.autoDismissBelow, quiet: p.autoDismissQuiet }, { enabled: false, below: 6, quiet: false });
        next.autoDismiss = { ...stored, ...autoDismiss };
        replaced['autoDismiss'] = was(stored, autoDismiss);
      }
      if (dupAuto) {
        const stored = readFields(DupAuto.shape, { enabled: p.dupAutoOn, min: p.dupAutoMin }, DUP_AUTO_DEFAULT);
        next.dupAuto = { ...stored, ...dupAuto };
        replaced['dupAuto'] = was(stored, dupAuto);
      }
      if (weights) {
        const stored = readFields(scoreWeights.shape, scoreWeightsFromProfile(p.scoreWeights).weights, DEFAULT_WEIGHTS);
        next.scoreWeights = { ...stored, ...weights };
        replaced['scoreWeights'] = was(stored, weights);
      }
      if (skillShare !== undefined) {
        replaced['skillShare'] = readSettings(this.handle).share;
        putList(this.handle, { share: skillShare });
      }
      if (apply) {
        const stored = readFields(ApplyDetails.shape, json(p.applyJson), {}) as Record<string, unknown>;
        const merged = Object.fromEntries(Object.entries({ ...stored, ...apply }).filter(([, v]) => v !== undefined && v !== null && v !== ''));
        // All four basics set is the same check the basics card asks for once, so it no longer asks. Decided here, on what is stored
        // now: a page showing old values cannot confirm a phone cleared elsewhere.
        if (['fullName', 'email', 'phone', 'city'].every((k) => merged[k])) merged['basicsConfirmed'] = true;
        next.apply = merged as ApplyDetails;
        replaced['apply'] = Object.fromEntries(Object.keys(apply).map((k) => [k, stored[k] ?? null]));
      }
      return { ...this.update(next), replaced };
    });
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

  /** Never more AI calls than the person saw: a count that grew meanwhile (another window) is refused, and the page asks again. */
  rescoreStale(seen?: number): { queued: number } {
    const { stale, unscored } = this.staleAndUnscored(this.row());
    const ids = [...stale, ...unscored];
    if (seen !== undefined && ids.length > seen) throw new ConflictException(ids.length === 1 ? '1 job needs a new score now.' : `${ids.length} jobs need a new score now.`);
    this.db.transaction(() => ids.forEach((id) => this.pipeline.enqueue(id, 'score')));
    return { queued: ids.length };
  }
}
