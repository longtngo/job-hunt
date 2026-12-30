import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { urlKey, type ParseOutput } from '@jh/shared';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { jobs, runs, statusEvents } from '../db/schema';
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
