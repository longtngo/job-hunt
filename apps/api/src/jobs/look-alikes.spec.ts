import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { LOOK_CAP, urlKey, type ParseOutput } from '@jh/shared';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { duplicateAnswers, jobs, runs, statusEvents } from '../db/schema';
import { storePosts } from './job-posts';
import { lookAlikes, sameRoleJobs, type RunRow } from './jobs.service';

let home: string;
let h: DbHandle;
let db: DbHandle['db'];
let n: number;
const log = new Logger('t');

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-looks-'));
  h = await openDb(home);
  db = h.db;
  n = 0;
});
afterEach(() => { vi.restoreAllMocks(); h.close(); rmSync(home, { recursive: true, force: true }); });

const at = (d: number) => new Date(Date.UTC(2026, 11, d));
const read = (title: string, company = 'Acme'): ParseOutput => ({
  companyName: company, positionTitle: title, location: null, workMode: 'Remote', salary: null,
  technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null,
});
const key = (url: string) => (urlKey(url) as { key: string }).key;
/** A job; with a title, its done read too. */
function seed(title: string | null, o: Partial<typeof jobs.$inferInsert> & { company?: string } = {}) {
  const { company, ...cols } = o;
  const url = cols.url ?? `https://x.example/m/${++n}`;
  const id = db.insert(jobs).values({ status: 'ingested', statusChangedAt: at(20), createdAt: at(20), ...cols, url, urlKey: key(url) }).returning().get().id;
  if (title !== null) readRun(id, JSON.stringify(read(title, company)));
  return id;
}
const readRun = (jobId: number, outputJson: string | null) => db.insert(runs).values({ jobId, kind: 'read', state: 'done', outputJson, createdAt: at(1) }).run();
const apply = (id: number) => db.insert(statusEvents).values({ jobId: id, fromStatus: 'ingested', toStatus: 'applied', at: at(21) }).run();
const row = (id: number) => db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const runsOf = (id: number): RunRow[] => db.select().from(runs).where(eq(runs.jobId, id)).orderBy(asc(runs.id)).all();
const looks = (me: number, post = read('Staff Engineer')) => lookAlikes(db, row(me), post, runsOf(me), runsOf, log);
const ids = (me: number, post?: ParseOutput) => looks(me, post).looks.map((l) => l.id);
/** Research stored `me`'s link as another post of `owner`. */
const found = (owner: number, me: number, day = 10) =>
  storePosts(db, owner, [{ url: row(me).url, urlKey: row(me).urlKey, site: 'Board', title: null, employer: false, confidence: 91 }], at(day));

/** Job `id` becomes a copy of `of`: Done and Abandoned, flagged, read, and finished by the person before To decide. A folded link
 * (backlog 289); `of` may be a job or another link. */
function marked(id: number, of: number, title: string, company = 'Acme'): void {
  db.update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: of }).where(eq(jobs.id, id)).run();
  readRun(id, JSON.stringify(read(title, company)));
  db.insert(statusEvents).values({ jobId: id, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', at: at(21) }).run();
}
/** A new folded link of `of`. */
const fold = (of: number, title: string, company = 'Acme') => { const id = seed(null); marked(id, of, title, company); return id; };
/** A copy of `of` the app moved to Done on a match run the user answered Same about: it folds into `of`'s root. */
function saidSame(of: number, title: string): number {
  const id = seed(null);
  db.update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: of }).where(eq(jobs.id, id)).run();
  readRun(id, JSON.stringify(read(title)));
  const runId = db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', outputJson: JSON.stringify({ copyOf: of, checked: [of], failed: false, confidence: 90 }), createdAt: at(2) }).returning().get().id;
  db.insert(statusEvents).values({ jobId: id, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', at: at(21), dupRun: runId }).run();
  db.insert(duplicateAnswers).values({ jobId: id, runId, same: true, at: at(22), otherId: of }).run();
  return id;
}
/** The job's post closed: its newest event is a closing that stands, so its read is nobody's newest. */
const closed = (id: number) => db.insert(statusEvents).values({ jobId: id, fromStatus: 'ingested', toStatus: 'done', closedJson: '{}', at: at(21) }).run();

describe('lookAlikes', () => {
  it('order: known post, same-title applied first then oldest, other-title applied first then newest', () => {
    const P = seed(null);
    const [E1, E2, E3] = [seed('Staff Engineer'), seed('staff  ENGINEER'), seed('Staff Engineer', { company: 'Acme, Inc.' })];
    const [O1, O2, O3] = [seed('Role 1'), seed('Role 2'), seed('Role 3')];
    seed('Staff Engineer', { company: 'Globex' });
    seed('Role 4', { company: 'Globex' });
    apply(E3);
    apply(O2);
    const me = seed('Staff Engineer');
    found(P, me);
    vi.stubEnv('TZ', 'America/Los_Angeles'); // the stored instant is Dec 10 in UTC, Dec 9 for this user
    const res = looks(me);
    vi.unstubAllEnvs();
    expect(res.capped).toBe(false);
    expect(res.looks.map((l) => l.id)).toEqual([P, E3, E1, E2, O2, O3, O1]);
    expect(res.looks.map((l) => l.via)).toEqual(['post', 'title', 'title', 'title', 'ai', 'ai', 'ai']);
    expect(res.looks.map((l) => l.exact)).toEqual([false, true, true, true, false, false, false]);
    expect(res.looks[0]).toEqual({ id: P, exact: false, via: 'post', verdict: 'same', confidence: 91, reason: 'Research found this post on 2026-12-09', foundAt: at(10).toISOString() });
    expect(res.looks.slice(1).map((l) => [l.verdict, l.post?.positionTitle])).toEqual(
      ['Staff Engineer', 'Staff Engineer', 'staff  ENGINEER', 'Role 2', 'Role 3', 'Role 1'].map((t) => [null, t]));
  });

  it('a post stored after the job was added is not a known post', () => {
    const P = seed(null);
    const me = seed('Staff Engineer');
    found(P, me, 25);
    expect(ids(me)).toEqual([]);
  });

  it('the known-post owner that is also same-title is listed once, as the post', () => {
    const E = seed('Staff Engineer');
    const O = seed('Role 1');
    const me = seed('Staff Engineer');
    found(E, me);
    found(O, me);
    // the newer owner wins knownPost: the other one stays as its own title look
    expect(looks(me).looks.map((l) => [l.id, l.via, l.exact])).toEqual([[O, 'post', false], [E, 'title', true]]);
    apply(E);
    expect(looks(me).looks.map((l) => [l.id, l.via, l.exact])).toEqual([[E, 'post', false], [O, 'ai', false]]);
  });

  it('never offered: a dismissed pair either way, a job flagged a copy of me, a closed job, another posting on my own ATS board (other-title)', () => {
    const mine = 'https://jobs.lever.co/acme/me';
    const [dismissed, dismissedLegacy] = [seed('Role 1'), seed('Staff Engineer')];
    const me = seed('Staff Engineer', { url: mine, notDuplicates: [dismissed], notDuplicateOf: dismissedLegacy });
    seed('Role 2', { notDuplicates: [me] });
    seed('Staff Engineer', { duplicateOf: me });
    const closed = seed('Staff Engineer', { status: 'done' });
    db.insert(statusEvents).values({ jobId: closed, fromStatus: 'ingested', toStatus: 'done', closedJson: '{}', at: at(21) }).run();
    seed('Role 3', { url: 'https://jobs.lever.co/acme/other' });
    const sameTitleOnBoard = seed('Staff Engineer', { url: 'https://jobs.lever.co/acme/again' });
    const keep = seed('Role 4', { url: 'https://jobs.lever.co/globex/1' });
    expect(ids(me)).toEqual([sameTitleOnBoard, keep]);
  });

  it('with no known company of mine, no job is matched by title; the known post still is', () => {
    const P = seed(null);
    seed('Staff Engineer', { company: 'Confidential' });
    const me = seed('Staff Engineer', { company: 'Confidential' });
    found(P, me);
    expect(ids(me, read('Staff Engineer', 'Confidential'))).toEqual([P]);
  });

  it('two titles that are blank once normalized are neither the same title nor another one', () => {
    seed('???');
    const O = seed('Role 1');
    const me = seed('!!!');
    expect(ids(me, read('!!!'))).toEqual([O]);
  });

  it('cap 12: 14 look-alikes give the first 12 and capped', () => {
    const others = Array.from({ length: 13 }, (_, i) => seed(`Role ${i}`));
    const E = seed('Staff Engineer');
    const me = seed('Staff Engineer');
    const res = looks(me);
    expect(res.capped).toBe(true);
    expect(res.looks.map((l) => l.id)).toEqual([E, ...others.slice(2).reverse()]);
  });

  it('exactly 12: capped false', () => {
    for (let i = 0; i < 12; i++) seed(`Role ${i}`);
    const res = looks(seed('Staff Engineer'));
    expect([res.looks.length, res.capped]).toEqual([12, false]);
  });

  it('one scan: a malformed read row logs one duplicate-scan warning, and the rows after it are still offered', () => {
    const bad = seed(null);
    readRun(bad, JSON.stringify({ ...read('x'), positionTitle: 5 }));
    readRun(seed(null), null); // no output: skipped without a warning
    const E = seed('Staff Engineer');
    const me = seed('Staff Engineer');
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(ids(me)).toEqual([E]);
    expect(warn.mock.calls).toEqual([[expect.objectContaining({ event: 'duplicate-scan', jobId: bad })]]);
    warn.mockClear();
    sameRoleJobs(db, 'Staff Engineer', 'acme\nstaff engineer', runsOf, log);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('lookAlikes and folded links', () => {
  it('a folded link is left out when its root is among the looks, on either title', () => {
    const R = seed('Staff Engineer');
    const [L1, L2] = [fold(R, 'Staff Engineer'), fold(R, 'Role 1')];
    const keep = seed('Role 2');
    const me = seed('Staff Engineer');
    expect(ids(me)).toEqual([R, keep]);
  });

  it('two folded links of one root that is not among the looks: only the first stays, in today\'s order', () => {
    const G = seed('Staff Engineer', { company: 'Globex' }); // another company: its root is not among the looks
    const [L1, L2] = [fold(G, 'Staff Engineer'), fold(G, 'Staff Engineer')];
    const keep = seed('Role 1');
    const me = seed('Staff Engineer');
    expect(ids(me)).toEqual([L1, keep]);
  });

  it('a folded link whose root is not among the looks stays as it is: closed, another company, unreadable', () => {
    const gone = seed('Staff Engineer');
    closed(gone);
    const L1 = fold(gone, 'Staff Engineer');
    const unreadable = seed(null); // no read of its own: the root is never among the looks
    const L2 = fold(unreadable, 'Role 1');
    const me = seed('Staff Engineer');
    expect(ids(me)).toEqual([L1, L2]);
  });

  it('a link folded through another link is named by its root, not by the link it hangs on', () => {
    const G = seed('Staff Engineer', { company: 'Globex' }); // the root, not among the looks
    const outer = seed(null);
    const inner = seed(null);
    marked(outer, inner, 'Staff Engineer'); // read before the link it hangs on, so today's order puts it first
    marked(inner, G, 'Staff Engineer');
    const me = seed('Staff Engineer');
    expect(ids(me)).toEqual([outer]);
  });

  it('the known post names the root of a folded link, and no other look is of that root', () => {
    const R = seed('Staff Engineer');
    const L = fold(R, 'Staff Engineer');
    const twin = fold(R, 'Role 1'); // another title of the same root
    const keep = seed('Role 2');
    const me = seed('Staff Engineer');
    found(L, me);
    const res = looks(me);
    expect(res.looks.map((l) => [l.id, l.via])).toEqual([[R, 'post'], [keep, 'ai']]);
    expect(res.looks[0]).toMatchObject({ id: R, exact: false, via: 'post', verdict: 'same', confidence: 91 });
  });

  it('the cap and capped count what is left after the rules', () => {
    const G = seed('Role X', { company: 'Globex' });
    const plain = Array.from({ length: 12 }, (_, i) => seed(`Role ${i}`));
    fold(G, 'Role 1');
    // this group is ordered newest first, so the second link is the first of the root that stays
    const kept = fold(G, 'Role 1');
    const res = looks(seed('Staff Engineer'));
    expect([res.capped, res.looks.length]).toEqual([true, LOOK_CAP]);
    expect(res.looks.map((l) => l.id)).toEqual([kept, ...[...plain].reverse().slice(0, LOOK_CAP - 1)]);
  });

  it('a Different on the root covers its folded links: a new check names neither', () => {
    const R = seed('Staff Engineer');
    const [L1, L2] = [fold(R, 'Staff Engineer'), fold(R, 'Role 1')];
    const keep = seed('Role 2');
    const me = seed('Staff Engineer', { notDuplicates: [R] });
    expect(ids(me)).toEqual([keep]);
  });

  it('Same on the root puts the post under it: the link folds into the root and a new check names it once', () => {
    const R = seed('Role 1');
    const L = saidSame(R, 'Role 1');
    const me = seed('Role 1');
    expect(ids(me)).toEqual([R]);
  });
});
