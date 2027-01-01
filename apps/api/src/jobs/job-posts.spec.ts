import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { urlKey } from '@jh/shared';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { jobPosts, jobs, runs, statusEvents } from '../db/schema';
import { clearAnswerRemoved, knownPost, markAnswerRemoved, otherPostsOf, storePosts, writePostRemoved, type StoredPost } from './job-posts';

let home: string;
let h: DbHandle;
let db: DbHandle['db'];
let A: number;
let n: number;

const at = (d: number) => new Date(Date.UTC(2026, 11, d));
const key = (url: string) => (urlKey(url) as { key: string }).key;
/** A link by short name, or a full URL. */
const link = (x: string) => (x.startsWith('http') ? x : `https://b.example/j/${x}`);
const p = (x: string, confidence: number, o: Partial<StoredPost> = {}): StoredPost => ({ url: link(x), urlKey: key(link(x)), site: 'Board', title: null, employer: false, confidence, ...o });
const job = (url = `https://own.example/${++n}`, createdAt = at(20)) =>
  db.insert(jobs).values({ url, urlKey: key(url), status: 'ingested', statusChangedAt: createdAt, createdAt }).returning().get().id;
const rowOf = (id: number) => db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const rows = (jobId: number) => db.select().from(jobPosts).where(eq(jobPosts.jobId, jobId)).orderBy(asc(jobPosts.id)).all()
  .map((r) => ({ k: r.urlKey, c: r.confidence, removed: r.removedAt !== null, ...(r.removedBy !== null && { by: r.removedBy }) }));
/** `from` was said not to be `other`. */
const dismiss = (from: number, other: number, legacy = false) =>
  db.update(jobs).set(legacy ? { notDuplicateOf: other } : { notDuplicates: [other] }).where(eq(jobs.id, from)).run();
const undismiss = (id: number) => db.update(jobs).set({ notDuplicates: null, notDuplicateOf: null }).where(eq(jobs.id, id)).run();
const run = (jobId: number, state: string, o: { errorKind?: string; finishedAt?: Date; kind?: string; model?: string } = {}) =>
  db.insert(runs).values({ jobId, kind: o.kind ?? 'posts', state, errorKind: o.errorKind, finishedAt: o.finishedAt, model: o.model, createdAt: at(1) }).run();

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-posts-'));
  h = await openDb(home);
  db = h.db;
  n = 0;
  A = job('https://a.example/1');
});
afterEach(() => { h.close(); rmSync(home, { recursive: true, force: true }); });

describe('storePosts', () => {
  it('I17: a run never deletes; a live row takes the newest values; a removed row keeps its values and stays removed', () => {
    storePosts(db, A, [p('a', 80), p('b', 80)], at(1));
    writePostRemoved(db, A, p('b', 0).urlKey, true, at(2));
    storePosts(db, A, [p('a', 95, { url: 'https://b.example/j/a?ref=x', site: 'New', title: 'T', employer: true }), p('b', 90, { site: 'New' })], at(3));
    expect(rows(A)).toEqual([{ k: p('a', 0).urlKey, c: 95, removed: false }, { k: p('b', 0).urlKey, c: 80, removed: true, by: 'person' }]);
    const [a, b] = db.select().from(jobPosts).orderBy(asc(jobPosts.id)).all();
    expect(a).toMatchObject({ url: 'https://b.example/j/a?ref=x', site: 'New', title: 'T', employer: true, createdAt: at(1) });
    expect(b.site).toBe('Board');
    storePosts(db, A, [], at(4));
    expect(rows(A)).toHaveLength(2);
  });

  it('I2: removed then stored stays removed; removed then restored before the store is live with the new values', () => {
    storePosts(db, A, [p('c', 80)], at(1));
    writePostRemoved(db, A, p('c', 0).urlKey, true, at(2));
    writePostRemoved(db, A, p('c', 0).urlKey, false, at(3));
    storePosts(db, A, [p('c', 95)], at(4));
    expect(rows(A)).toEqual([{ k: p('c', 0).urlKey, c: 95, removed: false }]);
  });

  it('I5: a failure inside the transaction leaves the rows as they were', () => {
    storePosts(db, A, [p('a', 80)], at(1));
    expect(() => db.transaction((tx) => { storePosts(tx, A, [p('e', 80)], at(2)); throw new Error('injected'); })).toThrow('injected');
    expect(rows(A).map((r) => r.k)).toEqual([p('a', 0).urlKey]);
  });

  it.each([false, true])('I9: a key of a job in a dismissed pair with the owner is never stored, either way round (legacy column %s)', (legacy) => {
    const D = job('https://d.example/1');
    const posts = [p('https://d.example/1', 90), p('keep', 90)];
    dismiss(D, A, legacy);
    storePosts(db, A, posts, at(1));
    expect(rows(A).map((r) => r.k)).toEqual([posts[1].urlKey]);
    undismiss(D);
    dismiss(A, D, legacy);
    storePosts(db, A, posts, at(2));
    expect(rows(A).map((r) => r.k)).toEqual([posts[1].urlKey]);
    undismiss(A);
    storePosts(db, A, posts, at(3));
    expect(rows(A)).toHaveLength(2);
  });
});

describe('knownPost', () => {
  const NEW = 'https://b.example/j/1';
  const ask = (me: Parameters<typeof knownPost>[2] = { url: NEW }, k = key(NEW)) => knownPost(db, k, me);
  beforeEach(() => storePosts(db, A, [p('1', 82)], at(5)));

  it('answers with the owner, the confidence and when research found it', () => {
    expect(ask()).toEqual({ owner: A, confidence: 82, createdAt: at(5) });
    expect(ask(undefined, key('https://b.example/j/2'))).toBeNull();
  });
  it('I4: skips a removed row', () => {
    writePostRemoved(db, A, key(NEW), true, at(6));
    expect(ask()).toBeNull();
  });
  it('I4: skips a closed owner', () => {
    db.insert(statusEvents).values({ jobId: A, fromStatus: 'ingested', toStatus: 'done', at: at(6), closedJson: '{}' }).run();
    expect(ask()).toBeNull();
  });
  it('I4: skips an owner that is a folded copy of a closed job, and only that one', () => {
    const root = job('https://c.example/1'), copy = job('https://d.example/1');
    db.update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: root }).where(eq(jobs.id, copy)).run();
    db.insert(statusEvents).values({ jobId: copy, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', at: at(6) }).run();
    storePosts(db, copy, [p('1', 90)], at(5));
    expect(ask()?.owner).toBe(copy); // the newer owner
    db.insert(statusEvents).values({ jobId: root, fromStatus: 'ingested', toStatus: 'done', at: at(7), closedJson: '{}' }).run();
    expect(ask()?.owner).toBe(A);
  });
  it('I4: skips an owner whose own link is another posting on the same board', () => {
    const O = job('https://jobs.ashbyhq.com/acme/1');
    db.delete(jobPosts).run();
    storePosts(db, O, [p('https://jobs.ashbyhq.com/acme/2', 82)], at(5));
    const k = key('https://jobs.ashbyhq.com/acme/2');
    expect(ask({ url: 'https://elsewhere.example/x' }, k)?.owner).toBe(O);
    expect(ask({ url: 'https://jobs.ashbyhq.com/acme/2' }, k)).toBeNull();
  });
  it('I4: skips a pair dismissed by me', () => {
    expect(ask({ url: NEW, notDuplicates: [A] })).toBeNull();
    expect(ask({ url: NEW, notDuplicateOf: A })).toBeNull();
  });
  it('I4: skips a pair dismissed by the owner', () => {
    const me = job(NEW);
    expect(ask(rowOf(me))?.owner).toBe(A);
    dismiss(A, me);
    expect(ask(rowOf(me))).toBeNull();
  });
  it('I4: skips me', () => {
    expect(ask({ id: A, url: NEW })).toBeNull();
  });
  it('skips an owner already flagged a copy of me', () => {
    const me = job(NEW, at(30));
    expect(ask(rowOf(me))?.owner).toBe(A);
    db.update(jobs).set({ duplicateOf: me }).where(eq(jobs.id, A)).run();
    expect(ask(rowOf(me))).toBeNull();
  });
  it('C15: answers a job only for a row stored before the job was added', () => {
    expect(ask({ url: NEW, createdAt: at(6) })?.owner).toBe(A);
    expect(ask({ url: NEW, createdAt: at(5) })).toBeNull();
    expect(ask({ url: NEW, createdAt: at(4) })).toBeNull();
  });
  it('C15: an older owner row still answers when another owner found the link after the job was added', () => {
    const B = job('https://c.example/1');
    storePosts(db, B, [p('1', 90)], at(8));
    expect(ask({ url: NEW, createdAt: at(7) })?.owner).toBe(A);
  });
  it('matches a link with tracking parameters', () => {
    const tracked = 'https://b.example/j/1?utm_source=x&gh_src=y';
    expect(ask({ url: tracked }, key(tracked))?.owner).toBe(A);
  });
  it('an archived owner still answers', () => {
    db.update(jobs).set({ archivedAt: at(6) }).where(eq(jobs.id, A)).run();
    expect(ask()?.owner).toBe(A);
  });
  it('two owners: applied first, then newest', () => {
    const B = job('https://c.example/1');
    storePosts(db, B, [p('1', 90)], at(5));
    expect(ask()).toMatchObject({ owner: B, confidence: 90 });
    db.insert(statusEvents).values({ jobId: A, fromStatus: 'ingested', toStatus: 'applied', at: at(6) }).run();
    expect(ask()).toMatchObject({ owner: A, confidence: 82 });
  });
});

describe('removal', () => {
  const state = () => db.select().from(jobPosts).orderBy(asc(jobPosts.id)).all().map((r) => [r.jobId, r.urlKey, r.removedBy, r.removedAt]);
  let B: number;
  const k = (x: string) => p(x, 0).urlKey;
  beforeEach(() => {
    B = job('https://c.example/1');
    storePosts(db, A, [p('x', 80), p('y', 80)], at(1));
    storePosts(db, B, [p('x', 80)], at(1));
    writePostRemoved(db, A, k('y'), true, at(2));
  });

  it("markAnswerRemoved takes over a person's removal; clearAnswerRemoved gives it back, and brings back only what the answer removed", () => {
    markAnswerRemoved(db, A, k('x'), at(3));
    markAnswerRemoved(db, A, k('y'), at(3));
    expect(state()).toEqual([[A, k('x'), 'answer', at(3)], [A, k('y'), 'both', at(3)], [B, k('x'), null, null]]);
    markAnswerRemoved(db, B, k('x'), at(4));
    clearAnswerRemoved(db, A, k('x'));
    clearAnswerRemoved(db, A, k('y'));
    expect(state()).toEqual([[A, k('x'), null, null], [A, k('y'), 'person', at(3)], [B, k('x'), 'answer', at(4)]]);
  });

  it("× then the answer: the ×'s Undo brings nothing back until the answer is undone", () => {
    markAnswerRemoved(db, A, k('y'), at(3));
    expect(writePostRemoved(db, A, k('y'), false, at(4))).toBe('answered');
    markAnswerRemoved(db, A, k('y'), at(5)); // a second answer keeps the person's removal
    expect(state()[1]).toEqual([A, k('y'), 'both', at(3)]);
    clearAnswerRemoved(db, A, k('y'));
    expect(writePostRemoved(db, A, k('y'), false, at(6))).toBe('done');
    expect(state()[1]).toEqual([A, k('y'), null, null]);
  });

  it("the answer then a stale page's ×: the removal becomes the person's too, so undoing the answer leaves it removed", () => {
    markAnswerRemoved(db, A, k('x'), at(3));
    expect(writePostRemoved(db, A, k('x'), true, at(4))).toBe('done');
    expect(state()[0]).toEqual([A, k('x'), 'both', at(3)]);
    clearAnswerRemoved(db, A, k('x'));
    expect(state()[0]).toEqual([A, k('x'), 'person', at(3)]);
    expect(writePostRemoved(db, A, k('x'), false, at(5))).toBe('done');
    expect(state()[0]).toEqual([A, k('x'), null, null]);
  });

  it('a repeated × and an Undo of a live post succeed and write nothing', () => {
    expect(writePostRemoved(db, A, k('y'), true, at(3))).toBe('done');
    expect(writePostRemoved(db, A, k('x'), false, at(3))).toBe('done');
    expect(state()).toEqual([[A, k('x'), null, null], [A, k('y'), 'person', at(2)], [B, k('x'), null, null]]);
  });

  it("an Undo of the answer's removal is refused and writes nothing", () => {
    markAnswerRemoved(db, A, k('x'), at(3));
    expect(writePostRemoved(db, A, k('x'), false, at(4))).toBe('answered');
    expect(state()[0]).toEqual([A, k('x'), 'answer', at(3)]);
  });

  it('writePostRemoved changes only that job and key, and says when there is no row', () => {
    expect(writePostRemoved(db, B, k('y'), true, at(3))).toBe('missing');
    expect(writePostRemoved(db, B, k('y'), false, at(3))).toBe('missing');
    expect(writePostRemoved(db, B, k('x'), true, at(3))).toBe('done');
    expect(state()).toEqual([[A, k('x'), null, null], [A, k('y'), 'person', at(2)], [B, k('x'), 'person', at(3)]]);
    expect(writePostRemoved(db, A, k('y'), false, at(4))).toBe('done');
    expect(state()).toEqual([[A, k('x'), null, null], [A, k('y'), null, null], [B, k('x'), 'person', at(3)]]);
  });
});

describe('otherPostsOf', () => {
  it('maps the newest posts run that is not superseded', () => {
    const state = () => otherPostsOf(db, A).state;
    expect(otherPostsOf(db, A)).toEqual({ state: 'not-searched', items: [] });
    run(A, 'queued'); expect(state()).toBe('loading');
    run(A, 'running'); expect(state()).toBe('loading');
    run(A, 'failed', { errorKind: 'unknown' }); expect(state()).toBe('error');
    run(A, 'failed', { errorKind: 'blocked' }); expect(state()).toBe('not-searched');
    run(A, 'done', { finishedAt: at(9), model: 'fake' }); // a model: the run did search, so 'done' stands with no posts
    run(A, 'superseded');
    run(A, 'failed', { kind: 'research' });
    run(job(), 'queued');
    expect(otherPostsOf(db, A)).toEqual({ state: 'done', searchedAt: at(9).toISOString(), items: [] });
    run(A, 'something-new'); expect(state()).toBe('not-searched');
  });

  it('a done run with no model searched nothing, so it is not-searched and not "no other posts found"', () => {
    // The posts handler stores no model when the job has no known company, so nothing was searched (backlog 212).
    run(A, 'done', { finishedAt: at(9) });
    expect(otherPostsOf(db, A)).toEqual({ state: 'not-searched', items: [] });
  });

  it('posts all taken off say not-searched, and an Undo puts the section back', () => {
    storePosts(db, A, [p('x', 80)], at(1));
    run(A, 'done', { finishedAt: at(9), model: 'fake' });
    writePostRemoved(db, A, p('x', 0).urlKey, true, at(2)); // its only post, taken off with ×
    expect(otherPostsOf(db, A)).toEqual({ state: 'not-searched', items: [] });
    writePostRemoved(db, A, p('x', 0).urlKey, false, at(3));
    expect(otherPostsOf(db, A)).toEqual({ state: 'done', searchedAt: at(9).toISOString(), items: [{ urlKey: p('x', 0).urlKey, url: link('x'), site: 'Board', title: null, employer: false }] });
  });

  it("leaves out the link of a job in a dismissed pair, either way round, and another job keeps it", () => {
    const B = job('https://b.example/1'), C = job('https://c.example/1');
    const keyOf = (id: number) => db.select().from(jobs).where(eq(jobs.id, id)).get()!.urlKey;
    const linkTo = (id: number) => ({ ...p('z', 80), url: `https://${keyOf(id)}`, urlKey: keyOf(id) });
    storePosts(db, A, [linkTo(B), p('x', 80)], at(1));
    storePosts(db, B, [linkTo(A), p('x', 80)], at(1));
    storePosts(db, C, [linkTo(A)], at(1));
    db.update(jobs).set({ notDuplicates: [A] }).where(eq(jobs.id, B)).run();
    const keys = (id: number) => otherPostsOf(db, id).items.map((i) => i.urlKey);
    expect([keys(A), keys(B), keys(C)]).toEqual([[p('x', 0).urlKey], [p('x', 0).urlKey], [keyOf(A)]]);
  });

  it("another pair's dismissal leaves this job's links alone", () => {
    const B = job('https://b.example/1'), C = job('https://c.example/1');
    const linkTo = (id: number) => ({ ...p('z', 80), url: `https://${rowOf(id).urlKey}`, urlKey: rowOf(id).urlKey });
    dismiss(B, C);
    storePosts(db, A, [linkTo(B), linkTo(C)], at(1));
    expect(otherPostsOf(db, A).items.map((i) => i.urlKey).sort()).toEqual([rowOf(B).urlKey, rowOf(C).urlKey].sort());
  });

  it('lists this job\'s live rows only, employer first then site name', () => {
    // Keys in an order unlike the sites', so an index-ordered read cannot pass for the sort.
    storePosts(db, A, [p('1', 80, { site: 'Ziprecruiter' }), p('gone', 80, { site: 'Aaa' }), p('3', 80, { site: 'iCIMS' }), p('e', 80, { site: 'Zeta', employer: true, title: 'Eng II' }), p('2', 80, { site: 'Wellfound' })], at(1));
    writePostRemoved(db, A, p('gone', 0).urlKey, true, at(2));
    storePosts(db, job(), [p('other', 80)], at(1));
    const { items } = otherPostsOf(db, A);
    expect(items.map((i) => i.site)).toEqual(['Zeta', 'iCIMS', 'Wellfound', 'Ziprecruiter']);
    expect(items[0]).toEqual({ urlKey: p('e', 0).urlKey, url: link('e'), site: 'Zeta', title: 'Eng II', employer: true });
  });
});
