import type { OtherPost, OtherPosts } from '@jh/shared';
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobPosts, jobs, profile, runs } from '../db/schema';
import { appliedOf } from './applied';
import { closedJobIds } from './closed';
import { foldsIn } from './duplicates';
// jobs.service will import this module: use these only inside function bodies, so the import cycle stays harmless.
import { copySkip, dismissedOf, sameBoardOtherPosting } from './jobs.service';

/** A transaction handle is accepted too. */
type Db = Pick<DbHandle['db'], 'select' | 'insert' | 'update'>;

export type StoredPost = { url: string; urlKey: string; site: string; title: string | null; employer: boolean; confidence: number };

const atPost = (jobId: number, key: string) => and(eq(jobPosts.jobId, jobId), eq(jobPosts.urlKey, key));

/** The links of the jobs in a dismissed pair with `jobId`, either way round: none of them is a post of it. */
function dismissedKeys(db: Db, jobId: number): Set<string> {
  const read = (where: SQL | undefined) => db.select({ id: jobs.id, urlKey: jobs.urlKey, notDuplicates: jobs.notDuplicates, notDuplicateOf: jobs.notDuplicateOf })
    .from(jobs).where(where).all();
  const mine = read(eq(jobs.id, jobId)).flatMap(dismissedOf);
  // Only the jobs `jobId` dismissed and the jobs that dismissed anything can be in a pair with it.
  const some = read(or(inArray(jobs.id, mine), isNotNull(jobs.notDuplicates), isNotNull(jobs.notDuplicateOf)));
  return new Set(some.filter((j) => mine.includes(j.id) || dismissedOf(j).includes(jobId)).map((j) => j.urlKey));
}

/** The links a posts run must not settle on for `jobId`: taken off its list by the person or an answer, or of a job said not to be the same. */
export const refusedKeys = (db: Db, jobId: number): Set<string> =>
  new Set([...dismissedKeys(db, jobId), ...db.select({ k: jobPosts.urlKey }).from(jobPosts).where(and(eq(jobPosts.jobId, jobId), isNotNull(jobPosts.removedAt))).all().map((r) => r.k)]);

/** Upserts what a posts run found for `jobId`; the caller supplies the transaction. Never deletes: a live row takes the newest values, a
 * removed one and one the person linked stay as they were. The link of a job in a dismissed pair with `jobId` (either way round) is not stored. */
export function storePosts(db: Db, jobId: number, posts: StoredPost[], at: Date): void {
  const skip = dismissedKeys(db, jobId);
  for (const p of posts) {
    if (skip.has(p.urlKey)) continue;
    db.insert(jobPosts).values({ ...p, jobId, createdAt: at })
      .onConflictDoUpdate({
        target: [jobPosts.jobId, jobPosts.urlKey],
        set: { url: sql`excluded.url`, site: sql`excluded.site`, title: sql`excluded.title`, employer: sql`excluded.employer`, confidence: sql`excluded.confidence` },
        setWhere: and(isNull(jobPosts.removedAt), isNull(jobPosts.linkedAt)),
      })
      .run();
  }
}

/** The job whose live post has `key`, so the link `me.url` is another post of it; null when none. Never an owner that is `me`, closed
 * (itself, or the job it folds into), flagged a copy of `me`, in a pair dismissed with `me`, or another posting on `me`'s own job board. With `me.createdAt` (a job already
 * added), only a post stored before that answers. Applied owners first, then the newest. One the person linked themselves (`linked`) comes
 * before all others, whatever became of its owner. */
export function knownPost(
  db: DbHandle['db'],
  key: string,
  me: { id?: number; url: string; createdAt?: Date; notDuplicates?: number[] | null; notDuplicateOf?: number | null },
  { ownJobs = false } = {}, // leave out owners that are folded copies
): { owner: number; confidence: number; createdAt: Date; linked?: true } | null {
  const found = db.select({ post: jobPosts, job: jobs }).from(jobPosts).innerJoin(jobs, eq(jobs.id, jobPosts.jobId))
    .where(and(eq(jobPosts.urlKey, key), isNull(jobPosts.removedAt), me.createdAt && lt(jobPosts.createdAt, me.createdAt))).all();
  if (!found.length) return null; // the usual case: spare the closed and applied reads
  // A link that is not a job yet has no id: -1 names no row.
  const skip = copySkip(db, { id: me.id ?? -1, notDuplicates: me.notDuplicates ?? null, notDuplicateOf: me.notDuplicateOf ?? null });
  // Live on two jobs (an Undo brought one back): the person's last word.
  const [theirs] = found.filter(({ post, job }) => post.linkedAt !== null && !skip(job)).sort((a, b) => b.post.linkedAt!.getTime() - a.post.linkedAt!.getTime());
  if (theirs) return { owner: theirs.job.id, confidence: theirs.post.confidence, createdAt: theirs.post.createdAt, linked: true };
  const closed = closedJobIds(db);
  const folds = foldsIn(db);
  const ok = found.filter(({ job: o }) => !skip(o) && !(ownJobs && folds.has(o.id)) && !closed.has(folds.get(o.id)?.root ?? o.id) && !sameBoardOtherPosting(o.url, me.url));
  const applied = appliedOf(db, ok.map((r) => r.job.id));
  const [best] = ok.sort((a, b) => Number(applied.has(b.job.id)) - Number(applied.has(a.job.id)) || b.job.id - a.job.id);
  return best ? { owner: best.job.id, confidence: best.post.confidence, createdAt: best.post.createdAt } : null;
}

/** The job a link that is no job is sure to be another post of: one the person linked, or a known post the app would move by itself (Duplicates on, at or above its line).
 * A folded copy's post is not one: the job it folds into would list it nowhere. */
export function sureKnownPost(db: DbHandle['db'], key: string, url: string): number | null {
  const p = db.select({ on: profile.dupAutoOn, min: profile.dupAutoMin }).from(profile).where(eq(profile.id, 1)).get()!;
  const kp = knownPost(db, key, { url }, { ownJobs: true });
  return kp && (kp.linked || (p.on && kp.confidence >= p.min)) ? kp.owner : null;
}

/** An answer ("not the same job") takes the owner's post off its list. Over a person's own removal it is `both`: their Undo cannot bring it
 * back while the answer stands, and the answer's Undo gives it back to them. */
export function markAnswerRemoved(db: Db, owner: number, key: string, at: Date): void {
  db.update(jobPosts).set({ removedAt: at, removedBy: sql`case when ${jobPosts.removedBy} = 'person' then 'both' else 'answer' end` })
    .where(and(atPost(owner, key), or(isNull(jobPosts.removedAt), eq(jobPosts.removedBy, 'person')))).run();
}

/** The answer's Undo: brings back only what the answer removed. */
export function clearAnswerRemoved(db: Db, owner: number, key: string): void {
  db.update(jobPosts).set({
    removedAt: sql`case when ${jobPosts.removedBy} = 'both' then ${jobPosts.removedAt} end`,
    removedBy: sql`case when ${jobPosts.removedBy} = 'both' then 'person' end`,
  }).where(and(atPost(owner, key), inArray(jobPosts.removedBy, ['answer', 'both']))).run();
}

/** The person has linked `key` to a job that is none of `family`, so it is not to come back on theirs. */
export const linkedElsewhere = (db: Db, key: string, family: number[]): boolean =>
  !!db.select({ id: jobPosts.id }).from(jobPosts).where(and(eq(jobPosts.urlKey, key), isNull(jobPosts.removedAt), isNotNull(jobPosts.linkedAt), notInArray(jobPosts.jobId, family))).get();

/** The person's × on a post, and its Undo. A row already as asked is `done` with no write, except × over the answer's removal, which adds the
 * person to it (`both`) and keeps the answer's time. `answered`: only the answer's own Undo brings this one back. */
export function writePostRemoved(db: Db, jobId: number, key: string, removed: boolean, at: Date): 'done' | 'answered' | 'missing' {
  const row = db.select({ removedAt: jobPosts.removedAt, removedBy: jobPosts.removedBy }).from(jobPosts).where(atPost(jobId, key)).get();
  if (!row) return 'missing';
  if (removed && row.removedBy === 'answer') {
    db.update(jobPosts).set({ removedBy: 'both' }).where(atPost(jobId, key)).run();
    return 'done';
  }
  if ((row.removedAt !== null) === removed) return 'done';
  if (!removed && row.removedBy !== 'person') return 'answered';
  db.update(jobPosts).set({ removedAt: removed ? at : null, removedBy: removed ? 'person' : null }).where(atPost(jobId, key)).run();
  return 'done';
}

/** The job page's section: its live posts (employer's site first, then by site name) and where the newest posts run stands. A dismissed pair's
 * link is left out on read, so the answer's Undo brings it back. `folded`: the job's folded copies, which show whatever was searched and
 * win over a live post of the same link; `copies`: their ids, whose links the person linked show here too. */
export function otherPostsOf(db: DbHandle['db'], jobId: number, folded: OtherPost[] = [], copies: number[] = []): OtherPosts {
  const mine = copies.length ? or(eq(jobPosts.jobId, jobId), and(inArray(jobPosts.jobId, copies), isNotNull(jobPosts.linkedAt))) : eq(jobPosts.jobId, jobId);
  const live = db.select({ urlKey: jobPosts.urlKey, url: jobPosts.url, site: jobPosts.site, title: jobPosts.title, employer: jobPosts.employer })
    .from(jobPosts).where(and(mine, isNull(jobPosts.removedAt))).orderBy(sql`${jobPosts.jobId} = ${jobId} desc`, jobPosts.id).all();
  const skip = live.length ? dismissedKeys(db, jobId) : new Set<string>(); // a detail is polled: no pair read for an empty list
  const taken = new Set(folded.map((f) => f.urlKey));
  const seen = new Set<string>();
  const posts = live.filter((p) => !skip.has(p.urlKey) && !seen.has(p.urlKey) && !!seen.add(p.urlKey));
  const items = [...folded, ...posts.filter((p) => !taken.has(p.urlKey))]
    .sort((a, b) => Number(b.employer) - Number(a.employer) || a.site.localeCompare(b.site));
  const r = db.select({ state: runs.state, errorKind: runs.errorKind, finishedAt: runs.finishedAt, model: runs.model }).from(runs)
    .where(and(eq(runs.jobId, jobId), eq(runs.kind, 'posts'), ne(runs.state, 'superseded'))).orderBy(desc(runs.id)).limit(1).get();
  if (r?.state === 'done') {
    // 'done' with nothing to show is not a search that found nothing (backlog 212): either a row stands for this job, taken off
    // since with × or by a "Different job" answer, or nothing was searched at all, because the job has no known company and the
    // handler stores no model then. Both are hidden, so they say 'not-searched'.
    if (!posts.length && (r.model === null || db.select({ id: jobPosts.id }).from(jobPosts).where(eq(jobPosts.jobId, jobId)).limit(1).get())) return { state: 'not-searched', items };
    return { state: 'done', searchedAt: r.finishedAt?.toISOString(), items };
  }
  if (r?.state === 'queued' || r?.state === 'running') return { state: 'loading', items };
  // blocked: research failed, and its own error shows
  if (r?.state === 'failed' && r.errorKind !== 'blocked') return { state: 'error', items };
  return { state: 'not-searched', items };
}
