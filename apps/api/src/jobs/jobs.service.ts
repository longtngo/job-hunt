import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import {
  addDays, autoDismissNote, localDay, belowLine, copy, errorMessage, isSystemStatus, urlKey,
  type CreateJobsResult, type ErrorKind, type JobDetail, type JobSummary, type JobsData, type Outcome, type ParseOutput,
  type PipelineKind, type ResearchOutput, type RunKind, type RunRow as RunDto, type ScoreOutput, type ScreenOutput, type Status,
} from '@jh/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { extractText } from 'unpdf';
import type { DbHandle } from '../db/db';
import { jobs, profile, rounds, runs, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { toRound } from '../rounds/to-round';
import { profileIsEmpty } from '../profile/empty';
import { PREREQ } from '../pipeline/prereq';
import { ENQUEUER, type Enqueuer } from './enqueuer';

export const CLOCK = Symbol('CLOCK');
export type RunRow = typeof runs.$inferSelect;
type JobRow = typeof jobs.$inferSelect;

const DAY = 86_400_000;
/** How long after "I applied" its Undo is still taken. */
const UNDO_WINDOW = 60_000;
/** Round outcomes that close a round; a null or Pending round is still upcoming. */
const SETTLED = ['Passed', 'Failed'];
const STEP = { read: [1, 'Reading the post'], screen: [2, 'Quick check'], research: [3, 'Researching company'], score: [4, 'Scoring fit'] } as const;
const isPipelineKind = (k: string): k is PipelineKind => Object.keys(STEP).includes(k);
const out = <T>(r?: RunRow): T | null => (r?.outputJson ? (JSON.parse(r.outputJson) as T) : null);
/** The newest done run of a kind in `rs` (oldest first), the one every consumer reads its output from. */
export const newestDone = (rs: RunRow[], kind: RunKind): RunRow | undefined => rs.filter((r) => r.kind === kind && r.state === 'done').at(-1);
/** A live research run asked for since the newest finished read ("Research now", or a re-run while the read or check ran). */
export const researchSinceRead = (rs: RunRow[]): boolean => {
  const read = newestDone(rs, 'read');
  return !!read && rs.some((r) => r.kind === 'research' && r.id > read.id && r.state !== 'superseded');
};
/** The quick check's verdict to skip research: the newest done screen checked the newest finished read, said obvious misfit, and no
 * research was asked for since that read. */
export const researchSkip = (rs: RunRow[]): { reason: string } | null => {
  const read = newestDone(rs, 'read');
  const screen = newestDone(rs, 'screen');
  const verdict = out<ScreenOutput>(screen);
  if (!read || !screen || screen.id < read.id || verdict?.obviousMisfit !== true || researchSinceRead(rs)) return null;
  return { reason: verdict.reason };
};
/** Nothing ran after the job's newest pipeline run, a finished read: where a job flagged as the same role as another stops. */
/** A job a copy can be flagged against: open on the board, so not archived and not Done. */
export const onBoard = (j: Pick<JobRow, 'archivedAt' | 'status'>): boolean => j.archivedAt === null && j.status !== 'done';
const stoppedAtRead = (pipeline: RunRow[]): boolean => {
  const last = pipeline.at(-1);
  return last?.kind === 'read' && last.state === 'done';
};
/** The jobs the user said this one is not a duplicate of, the one from before the list included. */
export const dismissedOf = (j: Pick<JobRow, 'notDuplicates' | 'notDuplicateOf'>): number[] =>
  [...(j.notDuplicates ?? []), ...(j.notDuplicateOf === null ? [] : [j.notDuplicateOf])];
/** The score a job shows: its newest done score run with real output; an output-less (empty-profile) run never hides it. */
const newestRealScore = (rs: RunRow[]): RunRow | undefined => rs.filter((r) => r.kind === 'score' && r.state === 'done' && out(r) !== null).at(-1);

@Injectable()
export class JobsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(ENQUEUER) private readonly enqueuer: Enqueuer,
    @Inject(CLOCK) private readonly now: () => number,
  ) {}

  onModuleInit(): void {
    this.enqueuer.onScoreDone((jobId, score) => {
      this.markIngested(jobId);
      this.autoDismiss(jobId, score);
    });
  }

  /** Dismisses an Inbox job whose fresh score lands under the user's line; `belowLine` keeps every other case. */
  private autoDismiss(jobId: number, score: number | null): void {
    if (score === null) return; // an output-less run has no score of its own; never act on an older one
    const p = this.profileRow();
    const j = this.job(jobId);
    // progress: undefined: a later read or research supersedes a running score (SUPERSEDES), so a score that completes is the newest step.
    const job = { status: j.status as Status, archived: j.archivedAt !== null, progress: undefined, score };
    if (belowLine(job, { enabled: p.autoDismissOn, below: p.autoDismissBelow })) this.dismiss(jobId, score, p.autoDismissBelow);
  }

  private dismiss(jobId: number, score: number, below: number): void {
    this.setStatus(jobId, 'done', 'system', { outcome: 'Abandoned', note: autoDismissNote(score, below) });
  }

  /** Dismisses every job `belowLine` picks from its list summary, all or nothing. `below` is the line the user saw. */
  dismissBelowLine(below: number): { moved: number } {
    const p = this.profileRow();
    if (!p.autoDismissOn) throw new BadRequestException('Auto-dismiss is off');
    if (p.autoDismissBelow !== below) throw new ConflictException('the line changed');
    const noProfile = profileIsEmpty(p);
    return this.db.transaction(() => {
      const hits = this.db.select().from(jobs).orderBy(asc(jobs.id)).all()
        .map((j) => this.view(j, p.version, noProfile).summary)
        .filter((j) => belowLine(j, { enabled: p.autoDismissOn, below }));
      for (const j of hits) this.dismiss(j.id, j.score!, below); // belowLine passed only scored jobs
      return { moved: hits.length };
    });
  }

  private profileRow() {
    return this.db.select().from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
  }

  private get db() {
    return this.handle.db;
  }

  private job(id: number): JobRow {
    const j = this.db.select().from(jobs).where(eq(jobs.id, id)).get();
    if (!j) throw new NotFoundException(`Job ${id} not found`);
    return j;
  }

  create(urls: string[], dryRun: boolean): CreateJobsResult {
    const res: CreateJobsResult = { created: [], new: [], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] };
    const seen = new Set<string>();
    const existing = (url: string, key: string) => {
      const row = this.db.select().from(jobs).where(eq(jobs.urlKey, key)).get();
      if (!row) return false;
      if (row.archivedAt) res.archived.push({ url, id: row.id, archivedAt: row.archivedAt.toISOString() });
      else res.duplicates.push({ url, id: row.id, status: row.status as Status });
      return true;
    };
    for (const raw of urls) {
      const url = raw.trim();
      if (!url) continue;
      const k = urlKey(url);
      if ('invalid' in k) res.invalid.push(url);
      else if (seen.has(k.key)) res.repeatedInBatch.push(url);
      else {
        seen.add(k.key);
        if (existing(url, k.key)) continue;
        if (dryRun) {
          res.new.push(url);
          continue;
        }
        const at = new Date(this.now());
        // Job and its read run commit together: no initialized job without a read (Ruling R3).
        const row = this.db.transaction(() => {
          const r = this.db
            .insert(jobs)
            .values({ url: k.canonicalUrl, urlKey: k.key, status: 'initialized', statusChangedAt: at, createdAt: at })
            .onConflictDoNothing({ target: jobs.urlKey })
            .returning({ id: jobs.id })
            .get();
          if (r) {
            // The Timeline's first entry ("Link added").
            this.db.insert(statusEvents).values({ jobId: r.id, fromStatus: null, toStatus: 'initialized', at }).run();
            this.enqueuer.enqueue(r.id, 'read');
          }
          return r;
        });
        if (!row) existing(url, k.key); // lost a race: whoever inserted first owns the key
        else res.created.push({ url, id: row.id });
      }
    }
    return res;
  }

  /** `today` is the user's calendar day (the browser's), for the follow-up a move to Applied sets; else the server's local day. */
  setStatus(jobId: number, to: Status, by: 'user' | 'system', opts: { outcome?: Outcome; note?: string; today?: string } = {}): void {
    // The one user move to a system status: undoing "I applied" (ingested -> applied), checked against the newest event below.
    const undoApplied = by === 'user' && to === 'ingested';
    if (by === 'user' && isSystemStatus(to) && !undoApplied) {
      throw new BadRequestException(`Status ${to} is set by the system`);
    }
    if (to === 'done' && !opts.outcome) throw new BadRequestException('Done needs an outcome');
    if (to !== 'done' && opts.outcome) throw new BadRequestException('An outcome only goes with Done');
    this.db.transaction((tx) => {
      const j = tx.select().from(jobs).where(eq(jobs.id, jobId)).get();
      if (!j) throw new NotFoundException(`Job ${jobId} not found`);
      if (undoApplied) {
        // A true undo: drop the applied event and put back the time the job entered the Inbox, so no trace of the misclick is left.
        const [last, prior] = tx.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(2).all();
        if (last?.fromStatus !== 'ingested' || last.toStatus !== 'applied' || !prior) {
          throw new BadRequestException('Only a move from the Inbox to Applied can be undone');
        }
        if (j.archivedAt) throw new BadRequestException('An archived job cannot be moved back to the Inbox');
        // The toast lasts about 6 s; this bounds an Undo from a stale second tab.
        if (this.now() - last.at.getTime() > UNDO_WINDOW) throw new BadRequestException('Too late to undo that move');
        tx.delete(statusEvents).where(eq(statusEvents.id, last.id)).run();
        // The job had no follow-up before the move set one, so none is put back; one the user changed since (patch) stays.
        const followUp = last.followUpSet ? { followUpOn: null, followUpReason: null } : {};
        tx.update(jobs).set({ status: 'ingested', statusChangedAt: prior.at, ...followUp }).where(eq(jobs.id, jobId)).run();
        return;
      }
      if (j.status === to) {
        // Outcome edit on a Done job: not a move, so no event and statusChangedAt stays (I12).
        if (to === 'done' && j.outcome !== opts.outcome) tx.update(jobs).set({ outcome: opts.outcome }).where(eq(jobs.id, jobId)).run();
        return;
      }
      const at = new Date(this.now());
      // Applied with no follow-up gets one a week out; Done needs none.
      const followUpSet = to === 'applied' && j.followUpOn === null;
      const followUp = followUpSet ? { followUpOn: addDays(opts.today ?? localDay(at), 7), followUpReason: copy.followUpDefault }
        : to === 'done' ? { followUpOn: null, followUpReason: null } : {};
      tx.update(jobs).set({ status: to, outcome: opts.outcome ?? null, statusChangedAt: at, ...followUp }).where(eq(jobs.id, jobId)).run();
      tx.insert(statusEvents)
        .values({ jobId, fromStatus: j.status, toStatus: to, outcome: opts.outcome ?? null, note: opts.note ?? null, at, followUpSet })
        .run();
      if (to === 'done') this.carryOnCopies(jobId);
    });
  }

  /** The only path to `ingested`. Synchronous, so the check and the move cannot interleave with a user move. */
  markIngested(jobId: number): void {
    if (this.job(jobId).status === 'initialized') this.setStatus(jobId, 'ingested', 'system');
  }

  patch(jobId: number, p: { notes?: string; archived?: boolean; followUpOn?: string | null; followUpReason?: string }): void {
    const j = this.job(jobId);
    const set: Partial<JobRow> = {};
    if (p.notes !== undefined) set.notes = p.notes;
    if (p.followUpOn !== undefined) set.followUpOn = p.followUpOn;
    // A reason belongs to a date: clearing the date drops it, and there is none to give without one.
    const on = p.followUpOn === undefined ? j.followUpOn : p.followUpOn;
    if (p.followUpReason !== undefined && on === null) throw new BadRequestException('Set a follow-up date first');
    if (p.followUpReason !== undefined || on === null) set.followUpReason = p.followUpReason || null;
    if (p.archived !== undefined) set.archivedAt = p.archived ? (j.archivedAt ?? new Date(this.now())) : null;
    this.db.transaction(() => {
      if (Object.keys(set).length) this.db.update(jobs).set(set).where(eq(jobs.id, jobId)).run();
      // A follow-up the user changed is theirs: undoing "I applied" no longer takes it back with the move.
      if (p.followUpOn !== undefined || p.followUpReason !== undefined) {
        this.db.update(statusEvents).set({ followUpSet: false }).where(and(eq(statusEvents.jobId, jobId), eq(statusEvents.followUpSet, true))).run();
      }
      // An archived job must never hold an AI slot; restoring resumes what archive cut.
      if (p.archived) {
        this.enqueuer.cancelJob(jobId);
        this.carryOnCopies(jobId);
      } else if (p.archived === false && j.archivedAt) {
        this.enqueuer.resumeJob(jobId);
        this.carryOn(jobId);
      }
    });
  }

  /** "Not a duplicate": clears the flag, remembers the pair so a re-read does not flag it again, and runs the quick check, research and score. */
  notDuplicate(jobId: number): void {
    const j = this.job(jobId);
    if (j.archivedAt) throw new BadRequestException('Restore the job first');
    const other = this.duplicateOf(j, this.pipelineRuns(jobId));
    if (!other) throw new BadRequestException('This job is not marked as a possible duplicate');
    this.db.transaction(() => {
      this.db.update(jobs).set({ duplicateOf: null, notDuplicates: [...dismissedOf(j), other.id], notDuplicateOf: null }).where(eq(jobs.id, jobId)).run();
      this.enqueuer.enqueue(jobId, 'screen');
    });
  }

  private carryOnCopies(jobId: number): void {
    for (const c of this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.duplicateOf, jobId)).all()) this.carryOn(c.id);
  }

  /** A flagged job whose other job has left the board (archived or Done) carries on from its read, as after "Not a duplicate". An
   * archived job waits for its restore. */
  private carryOn(jobId: number): void {
    const j = this.job(jobId);
    const pipeline = this.pipelineRuns(jobId);
    if (j.duplicateOf !== null && !j.archivedAt && stoppedAtRead(pipeline) && !this.duplicateOf(j, pipeline)) this.enqueuer.enqueue(jobId, 'screen');
  }

  /** What a flagged job shows: the other job, while it is open on the board (onBoard) and nothing ran after the flagging read. */
  private duplicateOf(j: JobRow, pipeline: RunRow[]): JobSummary['duplicateOf'] {
    if (j.duplicateOf === null || !stoppedAtRead(pipeline)) return null;
    const o = this.db.select().from(jobs).where(eq(jobs.id, j.duplicateOf)).get();
    const post = o && onBoard(o) ? out<ParseOutput>(newestDone(this.pipelineRuns(o.id), 'read')) : null;
    return o && post ? { id: o.id, company: post.companyName, title: post.positionTitle } : null;
  }

  private pipelineRuns(jobId: number): RunRow[] {
    return this.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all().filter((r) => isPipelineKind(r.kind));
  }

  async setSource(jobId: number, src: { pdfPath: string } | { text: string }): Promise<void> {
    this.job(jobId);
    let text: string;
    if ('text' in src) text = src.text;
    else {
      const bad = new BadRequestException(`Couldn't read a PDF at that path: ${src.pdfPath}`);
      try {
        text = (await extractText(new Uint8Array(await readFile(src.pdfPath)), { mergePages: true })).text;
      } catch {
        throw bad;
      }
      if (!text.trim()) throw bad;
    }
    this.db.transaction(() => {
      this.db.update(jobs).set({ sourceText: text }).where(eq(jobs.id, jobId)).run();
      this.enqueuer.enqueue(jobId, 'read');
    });
  }

  /** `fromLink` (a read only) drops pasted text first, so the read goes back to the URL. */
  run(jobId: number, kind: RunKind, fromLink = false): void {
    this.job(jobId);
    this.db.transaction(() => {
      if (kind === 'read' && fromLink) this.db.update(jobs).set({ sourceText: null }).where(eq(jobs.id, jobId)).run();
      this.enqueuer.enqueue(jobId, kind);
    });
  }

  runs(jobId: number, kind: RunKind): RunDto[] {
    this.job(jobId);
    return this.db.select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, kind))).orderBy(asc(runs.id)).all()
      .map((r) => ({ id: r.id, kind: r.kind as RunKind, state: r.state as RunDto['state'], error: r.error, outputJson: r.outputJson, createdAt: r.createdAt.toISOString(), roundId: r.roundId }));
  }

  list(): JobsData {
    // ponytail: a few queries per job; fine for a single user's tracker. Upgrade path: one query per table grouped in memory.
    const p = this.profileRow();
    const noProfile = profileIsEmpty(p);
    const all = this.db.select().from(jobs).orderBy(desc(jobs.id)).all();
    const { aiPaused, linkedinPaused } = this.enqueuer.state();
    return { jobs: all.map((j) => this.view(j, p.version, noProfile).summary), ...(aiPaused && { aiPaused }), linkedinPaused, noProfile };
  }

  detail(id: number): JobDetail {
    const j = this.job(id);
    const p = this.profileRow();
    const noProfile = profileIsEmpty(p);
    const { summary, runList, parse, score, scoreRun } = this.view(j, p.version, noProfile);
    const roundRows = this.db.select().from(rounds).where(eq(rounds.jobId, id)).orderBy(asc(rounds.n)).all();
    const events = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all();
    return {
      ...summary,
      parse,
      // Research from an earlier read still shows after a re-read the quick check skipped (the note says so); the score did not use it.
      research: out<ResearchOutput>(newestDone(runList, 'research')),
      scoreDetail: score,
      rounds: roundRows.map(toRound),
      timeline: events.map((e) => ({
        fromStatus: e.fromStatus as Status | null, toStatus: e.toStatus as Status, outcome: e.outcome as Outcome | null,
        note: e.note, at: e.at.toISOString(),
      })),
      noProfile,
      notes: j.notes ?? '',
      pasted: j.sourceText !== null,
      profileVersion: scoreRun?.profileVersion ?? null,
      scoredAt: scoreRun?.finishedAt?.toISOString() ?? null,
    };
  }

  private view(j: JobRow, profileVersion: number, noProfile: boolean) {
    const runList = this.db.select().from(runs).where(eq(runs.jobId, j.id)).orderBy(asc(runs.id)).all();
    const pipeline = runList.filter((r) => isPipelineKind(r.kind));
    const parse = out<ParseOutput>(newestDone(pipeline, 'read'));
    const scoreRun = newestRealScore(pipeline);
    const score = out<ScoreOutput>(scoreRun);
    const active = pipeline.filter((r) => r.state === 'queued' || r.state === 'running').at(-1);
    const skip = researchSkip(pipeline);
    // A failure counts only while it is the newest run of its kind (a later run of that kind replaces it), and never for a skipped research.
    const failures = pipeline.filter((r) => r.state === 'failed' && r === pipeline.filter((x) => x.kind === r.kind).at(-1) && !(skip && r.kind === 'research'));
    // A `blocked` run only says an earlier step failed; show that root failure so Retry re-runs it, not the blocked step again.
    const failed = failures.filter((r) => r.errorKind !== 'blocked').at(-1) ?? failures.at(-1);
    const roundRows = this.db.select().from(rounds).where(eq(rounds.jobId, j.id)).orderBy(asc(rounds.n)).all();
    const t = this.now();
    const next = roundRows
      .filter((r) => !SETTLED.includes(r.outcome ?? '') && r.scheduledAt && r.scheduledAt.getTime() >= t)
      .sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime())[0];
    const summary: JobSummary = {
      id: j.id, url: j.url, status: j.status as Status, outcome: j.outcome as Outcome | null,
      company: parse?.companyName ?? null, title: parse?.positionTitle ?? null, workMode: parse?.workMode ?? null,
      location: parse ? (parse.location ?? copy.notListed) : null, salary: parse ? (parse.salary ?? copy.notListed) : null,
      techs: parse?.technologies ?? [], score: score?.score ?? null,
      // Stale only for a real score under a non-empty profile; no recorded version: not stale (same rules as ProfileService's counts).
      stale: !noProfile && scoreRun?.profileVersion != null && scoreRun.profileVersion < profileVersion,
      unscored: !noProfile && !scoreRun && !!newestDone(pipeline, 'score'),
      dealbreakerHit: (score?.dealbreakersHit.length ?? 0) > 0,
      daysInStatus: Math.floor((t - j.statusChangedAt.getTime()) / DAY),
      statusChangedAt: j.statusChangedAt.toISOString(),
      roundCount: roundRows.length, why: score?.rationale ?? null, archived: j.archivedAt !== null, researchSkipped: skip,
      duplicateOf: this.duplicateOf(j, pipeline),
      followUpOn: j.followUpOn, followUpReason: j.followUpReason,
    };
    if (next) summary.nextRound = { n: next.n, kind: next.kind, scheduledAt: next.scheduledAt?.toISOString() ?? null };
    if (active) {
      const kind = active.kind as PipelineKind;
      const [step, label] = STEP[kind];
      // Only a running run is on its step; a queued one says what holds it (a pause) or that it waits its turn.
      const waiting = this.enqueuer.waiting(active) ?? (active.state === 'queued' ? copy.waiting.queued[kind] : undefined);
      summary.progress = { step, label, ...(waiting && { waiting }) };
    }
    if (failed && (!active || active.id < failed.id)) {
      const kind = failed.errorKind as ErrorKind;
      // Line 1 of the stored error is already the user-facing text (Ruling R4).
      // Blocked on a step that never ran (no root failure above): Retry runs that step, since re-queuing this one would block again.
      const missing = kind === 'blocked' ? PREREQ[failed.kind as RunKind].find((k) => !newestDone(pipeline, k)) : undefined;
      summary.error = { run: (missing ?? failed.kind) as PipelineKind, kind, message: failed.error?.split('\n')[0] || errorMessage(kind) };
    }
    return { summary, runList, parse, score, scoreRun, skip };
  }
}
