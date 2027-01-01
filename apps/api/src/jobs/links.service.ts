// A page or a job becomes another post of a job the user picks (backlog 69), with its Undo.
import { BadRequestException, ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { copy, postingOf, siteName, urlKey, type JobPicks, type JobRef, type KeptWhy, type LinkResult } from '@jh/shared';
import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { duplicateAnswers, jobPosts, jobs, linkChanges, runs, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { isEmployerUrl } from '../pipeline/posts';
import { copiesOf, foldsOf, foldsThrough, lookOf, rootOf, workedOn, writeDupAnswer } from './duplicates';
import { linkedElsewhere } from './job-posts';
import { ENQUEUER, type Enqueuer } from './enqueuer';
import { appliedOf } from './applied';
import { CLOCK, dismissedOf, JobsService, matchOutput, sinceRead, stoppedByFlag, UNDO_WINDOW } from './jobs.service';
import { beforeYouFill, likelyOf, picksOf, standingWord, type About } from './picks';

type JobRow = typeof jobs.$inferSelect;
type PostRow = typeof jobPosts.$inferSelect;
/** The columns a change may write, as they were and as it left them: only these are compared and put back. */
type JobCols = Partial<Pick<JobRow, 'status' | 'outcome' | 'statusChangedAt' | 'archivedAt' | 'applyAgainAt' | 'duplicateOf' | 'notDuplicates' | 'notDuplicateOf'
  | 'followUpOn' | 'followUpReason' | 'snoozeUntil' | 'snoozeForever'>>;
type PostCols = Pick<PostRow, 'removedAt' | 'removedBy' | 'linkedAt'>;
type Change = {
  jobs: { id: number; was: JobCols; now: JobCols }[];
  /** `was` null: the change added the row. */
  posts: { id: number; was: PostCols | null; now: PostCols }[];
  answers: number[];
  /** The move to Done of the copy, and whether runs of it were cut. */
  event?: { id: number; job: number; cut: boolean };
  /** A copy taken out through `unfold`, which has its own record. */
  unfold?: { job: number; event: number };
};
const NONE = (): Change => ({ jobs: [], posts: [], answers: [] });
const DATES = new Set(['statusChangedAt', 'archivedAt', 'applyAgainAt', 'snoozeUntil', 'removedAt', 'linkedAt']);
/** JSON and back, dates as dates. */
const cols = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v !== null && DATES.has(k) ? new Date(v as string) : v])) as T;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const only = <T extends object>(row: T, like: object) => Object.fromEntries(Object.keys(like).map((k) => [k, row[k as keyof T]]));
const postCols = (p: PostRow): PostCols => ({ removedAt: p.removedAt, removedBy: p.removedBy, linkedAt: p.linkedAt });

@Injectable()
export class LinksService {
  private readonly log = new Logger('links');
  private readonly db: DbHandle['db'];

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly jobs: JobsService,
    @Inject(ENQUEUER) private readonly enqueuer: Enqueuer,
    @Inject(CLOCK) private readonly now: () => number,
  ) {
    this.db = handle.db;
  }

  /** The jobs to pick from, for a page. */
  picks(about: About): JobPicks {
    return picksOf(this.jobs.named(), about);
  }

  likely(about: About): JobRef | null {
    return likelyOf(this.jobs.named(), about);
  }

  /** What Fill the form says of a page's job. */
  about(id: number, other: boolean): { standing: string; other?: true; line?: string } {
    const ref = this.jobs.rootRef(id);
    const line = other ? beforeYouFill(ref) : undefined;
    return { standing: standingWord(ref), ...(other && { other: true }), ...(line && { line }) };
  }

  /** The same for a job's menu: every other one. */
  picksFor(jobId: number): JobPicks {
    const all = this.jobs.named();
    const me = all.find((n) => n.ref.id === jobId);
    return picksOf(all.filter((n) => n !== me), { title: me?.ref.title ?? null, key: me?.key ?? null });
  }

  /** The address as it is stored: the posting's own link where it has one, so that its form's pages are one address. */
  private at(url: string): { url: string; key: string } {
    const posting = postingOf(url);
    const k = urlKey(posting?.id ? posting.url : url);
    if ('invalid' in k) throw new BadRequestException(copy.notAJobLink);
    return { url: k.canonicalUrl, key: k.key };
  }

  /** The job whose own link this is: by its key, or by the posting it names (a stored link can carry more). A job before a copy. */
  private ownerOf(a: { url: string; key: string }): number | null {
    const p = postingOf(a.url);
    const ids = this.db.select({ id: jobs.id, url: jobs.url, key: jobs.urlKey }).from(jobs).orderBy(desc(jobs.id)).all().filter((j) => {
      if (j.key === a.key) return true;
      const q = p?.id ? postingOf(j.url) : null;
      return !!q && q.vendor === p!.vendor && q.board === p!.board && q.id === p!.id;
    }).map((j) => j.id);
    const folds = foldsOf(this.handle);
    return ids.find((id) => !folds.has(id)) ?? ids[0] ?? null;
  }

  /** The live rows of this address, on any job. */
  private rowsAt(a: { url: string; key: string }): PostRow[] {
    const p = postingOf(a.url);
    return this.db.select().from(jobPosts).where(isNull(jobPosts.removedAt)).orderBy(desc(jobPosts.linkedAt), desc(jobPosts.id)).all().filter((r) => {
      if (r.urlKey === a.key) return true;
      const q = p?.id ? postingOf(r.url) : null;
      return !!q && q.vendor === p!.vendor && q.board === p!.board && q.id === p!.id;
    });
  }

  /** Makes `url` another post of the job `into`. A link that is on another job, or is a job itself, is only said so until `confirm` names that
   * job. `picked`: from a page, where picking the job is the word itself. */
  link(into: number, url: string, { confirm, picked = false }: { confirm?: number; picked?: boolean } = {}): LinkResult {
    return this.db.transaction((): LinkResult => {
      this.jobs.job(into);
      const root = rootOf(this.handle, into);
      const a = this.at(url);
      const site = siteName(a.url);
      const own = this.ownerOf(a);
      if (own !== null) {
        const of = rootOf(this.handle, own);
        if (of === root) return { state: 'here', urlKey: this.jobs.job(own).urlKey };
        if (confirm !== of && !(picked && of !== own)) return { state: of === own ? 'job' : 'post', job: this.jobs.rootRef(of) };
        const r = this.same(own, root);
        return r.state === 'linked' ? { ...r, site } : r;
      }
      const rows = this.rowsAt(a);
      const mine = rows.filter((r) => rootOf(this.handle, r.jobId) === root);
      const others = rows.filter((r) => !mine.includes(r));
      if (mine.length && !others.length && (!picked || mine[0].linkedAt)) return { state: 'here', urlKey: mine[0].urlKey };
      const from = others.length ? rootOf(this.handle, others[0].jobId) : null;
      if (from !== null && !picked && confirm !== from) return { state: 'post', job: this.jobs.rootRef(from) };

      const at = new Date(this.now());
      const c = NONE();
      for (const r of others) this.setPost(c, r, { removedAt: at, removedBy: 'person', linkedAt: r.linkedAt });
      const row = mine[0] ?? this.db.select().from(jobPosts).where(and(eq(jobPosts.jobId, root), eq(jobPosts.urlKey, a.key))).get();
      const now: PostCols = { removedAt: null, removedBy: null, linkedAt: at };
      if (row) this.setPost(c, row, now);
      else {
        const company = this.jobs.rootRef(root).company;
        const { id } = this.db.insert(jobPosts).values({ jobId: root, url: a.url, urlKey: a.key, site, title: null, employer: !!company && isEmployerUrl(a.url, company), confidence: 100, createdAt: at, linkedAt: at })
          .returning({ id: jobPosts.id }).get();
        c.posts.push({ id, was: null, now });
      }
      return { state: 'linked', change: this.save(c, 'link', root), site, into: this.jobs.rootRef(root), ...(from !== null && { from: this.jobs.rootRef(from) }) };
    });
  }

  /** Why `id` cannot become another post of another job; null when it can. */
  private kept(id: number): KeptWhy | null {
    const j = this.jobs.job(id);
    if (j.byHand) return 'hand';
    if (appliedOf(this.db, [id]).has(id)) return 'applied';
    return j.notes?.trim() || workedOn(this.db, [id]).has(id) ? 'work' : null;
  }

  /** "Same job": `id` becomes another post of `into`. A job with work of the user's on it stays, and the other way round is offered. */
  same(id: number, into: number): LinkResult {
    return this.db.transaction((): LinkResult => {
      const j = this.jobs.job(id);
      const root = rootOf(this.handle, into);
      const folds = foldsOf(this.handle);
      if (root === id || rootOf(this.handle, id) === root) throw new ConflictException('These two are one job already.');
      const why = this.kept(id);
      if (why) return { state: 'kept', why, reverse: this.kept(root) === null && !stoppedByFlag(j), job: this.jobs.rootRef(id) };
      const r = this.jobs.job(root);
      if (stoppedByFlag(r)) return { state: 'kept', why: 'waiting', reverse: false, job: this.jobs.rootRef(root) };
      const from = folds.get(id)?.root;

      const at = new Date(this.now());
      const c = NONE();
      const without = (x: JobRow, other: number): JobCols => (dismissedOf(x).includes(other)
        ? { notDuplicates: dismissedOf(x).filter((o) => o !== other), notDuplicateOf: null } : {});
      // The job picked is no copy of this one, nor of a copy of this one: its flag would close a circle.
      const back = r.duplicateOf !== null && (r.duplicateOf === id || foldsThrough(folds, r.duplicateOf, id));
      this.setJob(c, r, { ...without(r, id), ...(back && { duplicateOf: null }) });
      this.setJob(c, j, {
        status: 'done', outcome: 'Abandoned', statusChangedAt: at, archivedAt: null, applyAgainAt: null, duplicateOf: root, ...without(j, root),
        followUpOn: null, followUpReason: null, snoozeUntil: null, snoozeForever: false,
      });
      const cut = !!this.db.select({ id: runs.id }).from(runs).where(and(eq(runs.jobId, id), inArray(runs.state, ['queued', 'running']))).get();
      if (cut) this.enqueuer.cancelJob(id);
      // Said about what the check looked at, so it learns. Moved from another job: that one was not the same.
      const judged = sinceRead(this.db.select().from(runs).where(eq(runs.jobId, id)).orderBy(asc(runs.id)).all(), 'match');
      for (const [other, is] of [[root, true], ...(from === undefined ? [] : [[from, false]])] as [number, boolean][]) {
        if (!judged || !lookOf(matchOutput(judged), other)) continue;
        writeDupAnswer(this.db, id, judged.id, is, at, other);
        c.answers.push(this.db.select({ id: duplicateAnswers.id }).from(duplicateAnswers).orderBy(desc(duplicateAnswers.id)).limit(1).get()!.id);
      }
      const event = this.db.insert(statusEvents).values({ jobId: id, fromStatus: j.status, toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', at, linkId: 0 }).returning({ id: statusEvents.id }).get();
      c.event = { id: event.id, job: id, cut };
      const change = this.save(c, 'same', root);
      this.db.update(statusEvents).set({ linkId: change }).where(eq(statusEvents.id, event.id)).run();
      // Folded, or nothing at all: a job that is in no list and on no job is what this must never make.
      if (foldsOf(this.handle).get(id)?.root !== root) throw new ConflictException('This job could not be added to the other one.');
      if (j.status === 'ingested') this.jobs.leftInbox(id);
      return { state: 'linked', change, site: siteName(j.url), into: this.jobs.rootRef(root), ...(from !== undefined && { from: this.jobs.rootRef(from) }) };
    });
  }

  /** Takes the page off the job it is another post of: by the first of its addresses that is on one. */
  unlink(urls: string[]): { change: number } {
    return this.db.transaction(() => {
      for (const url of urls) {
        const a = this.at(url);
        const own = this.ownerOf(a);
        const c = NONE();
        if (own !== null && foldsOf(this.handle).has(own)) c.unfold = { job: own, event: this.jobs.unfold(own).eventId };
        else {
          const at = new Date(this.now());
          for (const r of this.rowsAt(a)) this.setPost(c, r, { removedAt: at, removedBy: 'person', linkedAt: r.linkedAt });
        }
        if (c.unfold || c.posts.length) return { change: this.save(c, 'unlink', own) };
      }
      throw new ConflictException('This page is not on a job any more.');
    });
  }

  /** Puts back what a change wrote, and nothing else: refused, with nothing written, once any of it has been changed again. */
  undo(change: number): void {
    this.db.transaction(() => {
      const gone = () => new ConflictException(copy.links.undoRefused);
      const row = this.db.select().from(linkChanges).where(eq(linkChanges.id, change)).get();
      if (!row || this.now() - row.at.getTime() > UNDO_WINDOW) throw new BadRequestException('Too late to undo that.');
      const c = JSON.parse(row.json) as Change;
      if (c.unfold) this.jobs.undoUnfold(c.unfold.job, c.unfold.event);
      if (c.event) {
        const last = this.db.select({ id: statusEvents.id }).from(statusEvents).where(eq(statusEvents.jobId, c.event.job)).orderBy(desc(statusEvents.id)).limit(1).get();
        if (last?.id !== c.event.id) throw gone();
      }
      for (const j of c.jobs) {
        const now = this.db.select().from(jobs).where(eq(jobs.id, j.id)).get();
        if (!now || !same(only(now, j.now), j.now)) throw gone();
        this.db.update(jobs).set(cols(j.was)).where(eq(jobs.id, j.id)).run();
      }
      for (const p of c.posts) {
        const now = this.db.select().from(jobPosts).where(eq(jobPosts.id, p.id)).get();
        if (!now || !same(postCols(now), p.now)) throw gone();
        if (p.was) this.db.update(jobPosts).set(cols(p.was)).where(eq(jobPosts.id, p.id)).run();
        else this.db.delete(jobPosts).where(eq(jobPosts.id, p.id)).run();
      }
      // A link is the person's word about one job: brought back here, it must not stand on another too.
      for (const p of c.posts) {
        const row = this.db.select().from(jobPosts).where(and(eq(jobPosts.id, p.id), isNull(jobPosts.removedAt))).get();
        if (!row) continue;
        const root = rootOf(this.handle, row.jobId);
        if (linkedElsewhere(this.db, row.urlKey, [root, ...copiesOf(foldsOf(this.handle), root)])) throw gone();
      }
      if (c.answers.length) this.db.delete(duplicateAnswers).where(inArray(duplicateAnswers.id, c.answers)).run();
      if (c.event) {
        this.db.delete(statusEvents).where(eq(statusEvents.id, c.event.id)).run();
        if (c.event.cut) this.enqueuer.resumeJob(c.event.job);
      }
      this.db.delete(linkChanges).where(eq(linkChanges.id, change)).run();
      this.log.log({ event: 'link-undone', change });
    });
  }

  private setJob(c: Change, j: JobRow, now: JobCols): void {
    if (!Object.keys(now).length) return;
    this.db.update(jobs).set(now).where(eq(jobs.id, j.id)).run();
    c.jobs.push({ id: j.id, was: only(j, now), now });
  }

  private setPost(c: Change, p: PostRow, now: PostCols): void {
    this.db.update(jobPosts).set(now).where(eq(jobPosts.id, p.id)).run();
    c.posts.push({ id: p.id, was: postCols(p), now });
  }

  private save(c: Change, event: string, job: number | null): number {
    this.db.delete(linkChanges).where(lt(linkChanges.at, new Date(this.now() - UNDO_WINDOW))).run();
    const { id } = this.db.insert(linkChanges).values({ at: new Date(this.now()), json: JSON.stringify(c) }).returning({ id: linkChanges.id }).get();
    this.log.log({ event: `link-${event}`, change: id, job });
    return id;
  }
}
