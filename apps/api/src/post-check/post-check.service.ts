import { BadRequestException, ConflictException, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { classifyPost, copy, isLinkedinUrl, siteName, type ClosedReason, type JobCheck, type LastCheck, type PostCheckData } from '@jh/shared';
import { eq, gt } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, profile } from '../db/schema';
import { DB } from '../db/tokens';
import { parseCheck, parseLast } from '../jobs/closed';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { PAGE_READER } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { untilAborted } from '../reader/linkedin-browser';
import { LinkedinLane, sleep } from '../reader/linkedin-lane';
import { errCode, errName, hostOf, PlainReadError, ReaderError, type PageReader } from '../reader/page-reader';
import { checkGone, type Fetcher, type Lookup } from '../search/liveness';
import { SEARCH_FETCH } from '../search/search.service';

const HOUR = 3_600_000;
const REST_MS = 6 * HOUR;
const TICK_MS = 60_000;
/** The longest a round waits for the LinkedIn lane. */
const LANE_WAIT_MS = 15 * 60_000;
/** LinkedIn's answers that mean: stop asking, besides the 401 and 403 the reader throws as site_blocked. */
const LINKEDIN_BLOCKS = [429, 999];
/** The results that are an answer about the post; the rest say why there was none. */
const ANSWERED = ['open', 'closed'];
/** LinkedIn ends for a round after this many pages in a row that could not be judged. */
const UNSURE_IN_ROW = 3;
/** The most LinkedIn jobs of a round that a 404 moves when no LinkedIn page of that round could be read. */
const GONE_ALONE = 2;

type Job = ReturnType<JobsService['checkable']>[number];
/** `suspect`: gone, believed only after a second read. `said`: a PlainReadError's message, for the log only. */
interface Read { check: JobCheck; closed?: ClosedReason; suspect?: boolean; said?: string }
/** A suspect also carries the link that answered gone. */
interface Item { id: number; linkedin: boolean; suspectAt?: number; status?: number; url?: string }
/** Why LinkedIn is over for a round: the first two are stored on the jobs not read, the rest leave them as they were. */
type Stop = 'signed_out' | 'blocked' | 'errors' | 'unsure' | 'lane-busy' | 'resting';
interface Round {
  pending: Item[]; done: number; of: number; stop?: Stop; errorsInRow: number; unsureInRow: number; reads: number; checked: number; closed: number;
  /** Failed saves since the last one that worked, and whether any worked. */
  failedSaves: number; wrote: boolean;
  /** LinkedIn jobs that answered 404, whether a LinkedIn page was read by its text, and the confirmed 404s not yet stored. */
  gone: Set<number>; linkedinRead: boolean; held: { job: Job; check: JobCheck; closed?: ClosedReason }[];
  /** By job read: whether its latest read errored. */
  errored: Map<number, boolean>;
  /** A LinkedIn rest not stored yet. */
  rest?: number;
}

const gone = (status?: number): Read => ({ check: { result: 'closed', ...(status && { status }) }, closed: { code: 'gone', ...(status && { status }) }, suspect: true });

/** What a failed read says about the post. Anything not recognised is an error. */
function failure(e: unknown, linkedin: boolean): Read {
  const kind = e instanceof ReaderError ? e.kind : undefined;
  const status = e instanceof ReaderError ? e.ctx.status : e instanceof PlainReadError ? e.status : undefined;
  const is = (result: JobCheck['result']): Read => ({ check: { result, why: kind ?? errCode(e), ...(status && { status }) }, ...(e instanceof PlainReadError && { said: e.message }) });
  if (kind === 'removed') return status ? gone(status) : is('unsure');
  if (kind === 'linkedin_login') return is('signed_out');
  if (kind === 'too_little_text') return is('unsure');
  if (linkedin && status !== undefined && LINKEDIN_BLOCKS.includes(status)) return is('blocked');
  if (kind === 'site_blocked' || (kind === 'needs_login' && !linkedin)) return is('blocked');
  return is('error');
}

/** What the schedule needs of an eligible job (JobsService.checkable). */
type Scheduled = Pick<Job, 'id' | 'url' | 'base' | 'check'>;
/** `every` in hours; `loginAt`: when LinkedIn's login state last changed; `lastStart`: the last round's start in this process. */
interface Schedule { every: number; now: number; lastStart: number | null; loginOk: boolean; loginAt: number | null; restUntil: number | null }

/** A LinkedIn rest is never more than REST_MS ahead: a longer one was stored while the clock ran ahead, and is over. */
const isResting = (until: number | null, now: number) => until !== null && until > now && until <= now + REST_MS;

/** A first error is tried again early; from the second in a row the job waits the whole interval. */
const isRetry = (j: Scheduled) => j.check?.result === 'error' && j.check.tries === 1;

/** The jobs a scheduled round takes now, oldest base first: those due, plus, when one is due the normal way, those due within an eighth
 * of the interval whose last result is no error. The first round of a process takes those even with none due, so an app open for a
 * short time about once an interval does not miss it by minutes. A signed out job waits for a sign-in after its check, not for the clock.
 * The eighth is also the retry's wait, so no two gaps between a job's scheduled reads add up to less than one interval. A wider window
 * lets rounds drift: with a few jobs added a day, half an interval read each job about 1.5 times per interval.
 * A time later than now (the clock ran ahead, then was put right) silences nothing: it counts as long ago, or as not recent. */
export function dueJobs(jobs: Scheduled[], o: Schedule): number[] {
  const every = o.every * HOUR;
  const signedIn = (since: number) => o.loginOk && o.loginAt !== null && o.loginAt > since;
  // A sign-in since the last round's start skips the hour; that round's start then is after the sign-in, so only once.
  const startedLately = o.lastStart !== null && o.lastStart <= o.now && o.now - o.lastStart < HOUR;
  if (startedLately && !(signedIn(o.lastStart!) && o.loginAt! <= o.now)) return [];
  const dueAt = (j: Scheduled) => {
    const base = j.base > o.now ? -Infinity : j.base;
    if (j.check?.result === 'signed_out') return signedIn(base) ? o.now : Infinity;
    return base + (isRetry(j) ? Math.max(HOUR, every / 8) : every);
  };
  const resting = isResting(o.restUntil, o.now);
  const open = jobs.filter((j) => !(resting && isLinkedinUrl(j.url)));
  const due = open.filter((j) => dueAt(j) <= o.now);
  const pull = o.lastStart === null || due.some((j) => !isRetry(j));
  const also = pull ? open.filter((j) => dueAt(j) > o.now && j.check?.result !== 'error' && dueAt(j) <= o.now + every / 8) : [];
  return [...due, ...also].sort((a, b) => a.base - b.base || a.id - b.id).map((j) => j.id);
}

/** Reads To decide posts one at a time and stores what each says; a closed one moves to Done (JobsService.saveCheck). */
@Injectable()
export class PostCheckService implements OnModuleDestroy {
  private readonly log = new Logger('post-check');
  private readonly ac = new AbortController();
  private current: Round | undefined;
  private rounds = 0;
  private lastStart: number | null = null;
  /** LinkedIn's rest and the pause after failed saves, held here too: both must hold when nothing can be stored. */
  private rest = 0;
  private pausedUntil = 0;
  /** The running round, so shutdown can wait for it. */
  private running: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** The poll, the gap and the read bound are fields so a spec can change them. */
  pollMs = 1_000;
  confirmGapMs: number;
  /** One read: the slowest measured LinkedIn read (78 s) plus the lane's longest gap (90 s). The LinkedIn reader has its own 140 s bound;
   * the headless one has none over a hung Chrome. */
  readTimeoutMs = 168_000;
  sleep = (ms: number) => sleep(ms, this.ac.signal);
  /** The liveness DNS lookup; a field so a spec can answer without the network. */
  lookup: Lookup | undefined;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly jobs: JobsService,
    private readonly pipeline: PipelineService,
    private readonly lane: LinkedinLane,
    @Inject(PAGE_READER) private readonly reader: PageReader,
    @Inject(SEARCH_FETCH) private readonly fetch: Fetcher | null,
    @Inject(CLOCK) private readonly now: () => number,
  ) {
    this.confirmGapMs = fetch ? 60_000 : 0; // the fake reader (no fetch) has nothing to wait for
  }

  /** Resolves when the running round has ended, so the database is closed only after it. */
  onModuleDestroy(): Promise<void> | undefined {
    clearInterval(this.timer);
    this.ac.abort();
    return this.running;
  }

  start(): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  /** One schedule step: starts a round over the due jobs, if any. Never throws; returns that round. */
  tick(): Promise<void> | undefined {
    try {
      const p = this.row();
      if (p.closedEveryHours === null || this.current || this.ac.signal.aborted || isResting(this.pausedUntil, this.now())) return;
      const ids = dueJobs(this.jobs.checkable(), {
        every: p.closedEveryHours, now: this.now(), lastStart: this.lastStart,
        loginOk: p.linkedinLogin === 'ok', loginAt: p.linkedinLoginAt?.getTime() ?? null, restUntil: this.restUntil(p.lastCheckJson),
      });
      if (ids.length) return this.run(ids, 'schedule');
    } catch (e) {
      this.log.error({ event: 'post-check-tick', error: errName(e) });
    }
    return undefined;
  }

  /** Every eligible job now, but a LinkedIn one that rests, or that the check or the pipeline read under an hour ago (one stored signed out
   * was never read). `started`: how many the round takes; with none, no round starts and the last check's line stays. */
  checkNow(): { started: number; round?: Promise<void> } {
    const p = this.row();
    if (p.closedEveryHours === null) throw new BadRequestException(copy.closedPost.turnOnFirst);
    if (this.current) throw new ConflictException(copy.closedPost.running);
    const resting = this.restUntil(p.lastCheckJson) !== null;
    const now = this.now();
    const recent = (t: number | null) => t !== null && t <= now && now - t < HOUR;
    // `base` is the check's time when there is one, so the pipeline's read is asked too.
    const ids = this.jobs.checkable()
      .filter((j) => !isLinkedinUrl(j.url) || (!resting && (j.check?.result === 'signed_out' || !(recent(j.base) || recent(j.readAt)))))
      .map((j) => j.id);
    return ids.length ? { started: ids.length, round: this.run(ids, 'user') } : { started: 0 };
  }

  /** When LinkedIn's rest ends, stored or only remembered; null when it does not rest. */
  private restUntil(lastCheckJson: string | null): number | null {
    const live = [this.rest, Date.parse(parseLast(lastCheckJson)?.restUntil ?? '')].filter((t) => isResting(t, this.now()));
    return live.length ? Math.max(...live) : null;
  }

  /** Checks these jobs in one round, LinkedIn ones last. A second call while a round runs throws ConflictException at once; the returned
   * promise never rejects. */
  run(ids: number[], by: 'schedule' | 'user'): Promise<void> {
    if (this.current) throw new ConflictException(copy.closedPost.running);
    const r: Round = { pending: [], done: 0, of: 0, errorsInRow: 0, unsureInRow: 0, reads: 0, checked: 0, closed: 0, errored: new Map(), failedSaves: 0, wrote: false, gone: new Set(), linkedinRead: false, held: [] };
    this.current = r;
    this.lastStart = this.now();
    return (this.running = this.round(r, ids, by).finally(() => (this.current = undefined)));
  }

  status(): PostCheckData {
    const all = this.jobs.checkable();
    const blocked = new Map<string, number>();
    for (const j of all) if (j.check?.result === 'blocked') blocked.set(siteName(j.url), (blocked.get(siteName(j.url)) ?? 0) + 1);
    return {
      last: parseLast(this.row().lastCheckJson),
      running: this.current ? this.progress(this.current) : null,
      blocked: [...blocked].map(([site, n]) => ({ site, n })).sort((a, b) => b.n - a.n),
      eligible: all.length,
    };
  }

  private progress(r: Round) {
    const left = r.pending.filter((i) => !(i.linkedin && r.stop));
    const seconds = left.reduce((s, i) => s + (i.linkedin ? 75 : 25), 0);
    return { n: Math.min(r.done + 1, r.of), of: r.of, minutesLeft: Math.max(1, Math.ceil(seconds / 60)) };
  }

  private row() {
    return this.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!;
  }

  private stopped(): boolean {
    return this.ac.signal.aborted || this.row().closedEveryHours === null;
  }

  private async round(r: Round, ids: number[], by: 'schedule' | 'user'): Promise<void> {
    const id = ++this.rounds;
    let ended = 'done';
    let jobsIn = 0;
    try {
      const eligible = new Map(this.jobs.checkable().map((j) => [j.id, j]));
      if (this.restUntil(this.row().lastCheckJson) !== null) r.stop = 'resting';
      r.pending = [...new Set(ids)].flatMap((jobId) => {
        const j = eligible.get(jobId);
        return j ? [{ id: jobId, linkedin: isLinkedinUrl(j.url) }] : [];
      }).sort((a, b) => Number(a.linkedin) - Number(b.linkedin));
      jobsIn = r.pending.length;
      r.of = r.pending.filter((i) => !(i.linkedin && r.stop)).length;
      // A suspected gone job is appended again, so it is read once more after the rest.
      while (r.pending.length) {
        const item = r.pending[0];
        try {
          if (this.stopped() || r.failedSaves >= 2) break;
          await this.one(r, id, item);
        } catch (e) {
          if (this.ac.signal.aborted) break;
          this.log.error({ event: 'post-check-job', round: id, jobId: item.id, error: errName(e) });
        }
        r.pending.shift();
        if (item.suspectAt === undefined) r.done++;
      }
      if (!this.ac.signal.aborted && !this.stopped()) this.storeHeld(r, id);
      if (this.ac.signal.aborted) ended = 'shutdown';
      else if (this.stopped()) ended = 'off';
      else if (r.failedSaves >= 2) ended = 'saves';
    } catch (e) {
      ended = 'error';
      this.log.error({ event: 'post-check-round', round: id, error: errName(e) });
    }
    // The line once more: a read may not have been saved since the last write. Off and shutdown write only a rest still owed.
    if (r.rest !== undefined || (r.reads > 0 && ended !== 'off' && ended !== 'shutdown')) {
      try {
        this.writeLast(r, r);
      } catch (e) {
        this.log.error({ event: 'post-check-round', round: id, error: errName(e) });
      }
    }
    // Writes that fail leave every job due: without a wait they would all be read again an hour later.
    if (r.failedSaves >= 2 || (r.failedSaves > 0 && !r.wrote)) this.pausedUntil = this.now() + REST_MS;
    this.log.log({ event: 'post-check-round', round: id, by, of: r.of, read: r.reads, checked: r.checked, closed: r.closed, unread: jobsIn - r.errored.size, ...(r.stop && { linkedin: r.stop }), ended });
  }

  /** The confirmed LinkedIn 404s, once every page of the round is read. Many of them with no LinkedIn page read by its text is more likely
   * LinkedIn than the posts: then none moves, and each waits for its next time. One already held so that answers 404 again is believed if a
   * LinkedIn page was read by its text after that first 404, in any round: removed posts that come due together would else never move. A page read
   * before it says nothing about trouble that started later. */
  private storeHeld(r: Round, round: number): void {
    const inRound = r.gone.size <= GONE_ALONE || r.linkedinRead;
    for (const h of r.held) {
      if (r.failedSaves >= 2) return;
      const believed = inRound || (h.job.check?.why === 'gone-many' && this.linkedinReadSince(h.job.base));
      const check: JobCheck = believed ? h.check : { result: 'unsure', why: 'gone-many', status: h.check.status };
      try {
        this.save(r, h.job, check, believed ? h.closed : undefined);
        this.line(round, h.job, check);
      } catch (e) {
        this.log.error({ event: 'post-check-job', round, jobId: h.job.id, error: errName(e) });
      }
    }
  }

  /** Whether a check read a LinkedIn post by its text after `since`. A closing by 404 stores its status, so it is not one. */
  private linkedinReadSince(since: number): boolean {
    const now = this.now();
    return this.handle.db.select().from(jobs).where(gt(jobs.checkAt, new Date(since))).all().some((j) => {
      const c = parseCheck(j.checkJson);
      return j.checkAt!.getTime() <= now && isLinkedinUrl(j.url) && c !== null && ANSWERED.includes(c.result) && c.status === undefined;
    });
  }

  private async one(r: Round, round: number, item: Item): Promise<void> {
    const find = () => this.jobs.checkable().find((j) => j.id === item.id);
    const job = find();
    // Another link since it answered gone: the suspicion was the old link's. Nothing is stored, so the job stays due.
    if (!job || (item.url !== undefined && job.url !== item.url)) return;
    const linkedin = isLinkedinUrl(job.url);
    if (linkedin && r.stop) return this.unread(r, round, item, job);
    if (item.suspectAt !== undefined) {
      // What is left of the gap is counted down by the sleeps: a clock set back during the wait cannot stretch it.
      for (let left = this.confirmGapMs - Math.max(0, this.now() - item.suspectAt); left > 0 && !this.stopped(); left -= this.pollMs) {
        await this.sleep(Math.min(this.pollMs, left));
      }
    }
    if (linkedin && !(await this.laneFree())) {
      if (this.stopped()) return;
      this.endLinkedin(r, 'lane-busy');
      return this.unread(r, round, item, job);
    }
    if (this.stopped()) return;
    // Again, right before the read: the waits above can be long. A job no longer eligible, or given another link, stays due.
    const fresh = find();
    if (fresh?.url !== job.url) return;
    const read = await this.read(fresh);
    if (this.ac.signal.aborted) return;
    r.reads++;
    r.errored.set(item.id, read.check.result === 'error');
    if (linkedin) {
      const { result } = read.check;
      r.errorsInRow = result === 'error' ? r.errorsInRow + 1 : 0;
      // An error or a 404 is neither a page read nor one that could not be judged.
      if (read.suspect) r.gone.add(item.id);
      else if (ANSWERED.includes(result)) {
        r.unsureInRow = 0;
        r.linkedinRead = true;
      } else if (result === 'unsure') r.unsureInRow++;
      if (result === 'signed_out' || result === 'blocked') this.endLinkedin(r, result);
      else if (r.errorsInRow >= 2) this.endLinkedin(r, 'errors');
      else if (r.unsureInRow >= UNSURE_IN_ROW) this.endLinkedin(r, 'unsure');
      if (result === 'blocked') r.rest = this.rest = this.now() + REST_MS;
    }
    if (read.suspect && item.suspectAt === undefined) {
      r.pending.push({ ...item, linkedin, suspectAt: this.now(), status: read.check.status, url: job.url });
      return this.line(round, job, { result: 'suspect', status: read.check.status });
    }
    let { check } = read;
    if (item.suspectAt !== undefined && check.result === 'open') check = { result: 'unsure', why: 'gone-once' };
    if (check.result === 'error') check = { ...check, tries: fresh.check?.result === 'error' ? (fresh.check.tries ?? 1) + 1 : 1 };
    if (linkedin && read.suspect) {
      r.held.push({ job, check, closed: read.closed });
      return;
    }
    this.save(r, job, check, read.closed);
    this.line(round, job, check, read.said);
  }

  /** No more LinkedIn reads this round; the jobs not yet read leave the "N of M" count. */
  private endLinkedin(r: Round, why: Stop): void {
    r.stop = why;
    r.of -= r.pending.slice(1).filter((i) => i.linkedin && i.suspectAt === undefined).length;
  }

  /** A LinkedIn job not read because of what an earlier one answered, or because LinkedIn ended. Unless it is signed out or blocked, the job
   * keeps what it had; a suspect was read once, so it is stored as gone-once (else it is due again at the next round). */
  private unread(r: Round, round: number, item: Item, job: Job): void {
    const told = r.stop === 'signed_out' || r.stop === 'blocked' ? r.stop : undefined;
    if (!told && item.suspectAt === undefined) return;
    const check: JobCheck = told ? { result: told } : { result: 'unsure', why: 'gone-once', ...(item.status && { status: item.status }) };
    this.save(r, job, check);
    this.line(round, job, check);
  }

  /** Waits for an idle LinkedIn lane with no pipeline read waiting for it, so a queued read is behind one check at most. False when 15
   * minutes pass or the check is stopped. */
  private async laneFree(): Promise<boolean> {
    // The wait is counted in sleeps, not read off the wall clock, which can be set back.
    for (let waited = 0; !this.stopped(); waited += this.pollMs) {
      if (this.lane.canStart(this.now()) && !this.pipeline.linkedinReadQueued()) return true;
      if (waited >= LANE_WAIT_MS) return false;
      await this.sleep(this.pollMs);
    }
    return false;
  }

  private async read(job: Job): Promise<Read> {
    const { url } = job;
    const linkedin = isLinkedinUrl(url);
    try {
      if (!linkedin && this.fetch) {
        const g = (await checkGone([url], { fetch: this.fetch, lookup: this.lookup, signal: this.ac.signal })).get(url);
        if (g && 'gone' in g) return gone(Number(/^HTTP (\d+)$/.exec(g.gone)?.[1]) || undefined);
        if (g) return { check: { result: 'unsure', why: 'unsafe' in g ? 'unsafe' : 'unchecked' } };
      }
      const signal = AbortSignal.any([this.ac.signal, AbortSignal.timeout(this.readTimeoutMs)]);
      // A reader that ignores its signal still ends at the bound.
      const { text } = await untilAborted(this.reader.read(url, signal, { publicOnly: true }), signal);
      const v = classifyPost(url, job.title, text);
      if (v.result === 'closed') return { check: { result: 'closed' }, closed: v.reason };
      return { check: v.result === 'open' ? { result: 'open' } : { result: 'unsure', why: v.why, ...(v.lines && { lines: v.lines }) } };
    } catch (e) {
      return failure(e, linkedin);
    }
  }

  /** The job's check and the round's line in one transaction. LinkedIn's rest is kept even when the job's own result is not. */
  private save(r: Round, job: Job, check: JobCheck, closed?: ClosedReason): void {
    let counts;
    try {
      counts = this.handle.db.transaction(() => {
        const saved = this.jobs.saveCheck(job.id, job.url, check, closed);
        if (saved === 'skipped' && r.rest === undefined) return null;
        // A page read on a site without a rule was checked too: nothing on it could say closed.
        const answered = ANSWERED.includes(check.result) || check.why === 'no-rule';
        const next = { checked: r.checked + (saved !== 'skipped' && answered ? 1 : 0), closed: r.closed + (saved === 'closed' ? 1 : 0) };
        this.writeLast(r, next);
        return next;
      }, { behavior: 'immediate' });
    } catch (e) {
      r.failedSaves++;
      throw e;
    }
    if (counts) Object.assign(r, counts, { rest: undefined, failedSaves: 0, wrote: true });
  }

  /** Stores the round's line. A rest an earlier round set is carried until it is over. */
  private writeLast(r: Round, { checked, closed }: { checked: number; closed: number }): void {
    const until = r.rest ?? this.restUntil(this.row().lastCheckJson);
    const restUntil = until !== null ? new Date(until).toISOString() : undefined;
    const failed = [...r.errored.values()].every(Boolean); // a line is written only once something was read
    const last: LastCheck = { at: new Date(this.now()).toISOString(), checked, closed, failed, ...(restUntil && { restUntil }) };
    this.handle.db.update(profile).set({ lastCheckJson: JSON.stringify(last) }).where(eq(profile.id, 1)).run();
  }

  /** The host only: a link can carry a token. `said` is a PlainReadError's message, which by its contract holds a host or a status at most. */
  private line(round: number, job: Job, c: { result: string; why?: string; status?: number }, said?: string): void {
    this.log.log({ event: 'post-check-job', round, jobId: job.id, host: hostOf(job.url), result: c.result, why: c.why, status: c.status, ...(said && { said }) });
  }
}
