import { NotFoundException } from '@nestjs/common';
import { companyKey, DAY } from '@jh/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { jobs, runs } from '../db/schema';
import { FakeReader } from '../reader/page-reader';
import { handlers } from '../pipeline/handlers';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(() => f.cleanup());

const facts = [{ key: 'news', value: 'x', sources: [], vsPost: 'confirmed' }];
const post = (company: string, title = 'Eng', extra: object = {}) => ({ companyName: company, positionTitle: title, location: 'Berlin', workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null, ...extra });
const LADDERS = (title = 'Eng') => post('Ladders', title, { postedBy: [{ name: 'Ladders', kind: 'aggregator' }] });
const rec = (name: string, how = 'post', withFacts = true) => ({ client: { name, how }, companyKey: companyKey(name), ...(withFacts && { facts }) });
let n = 0;
/** A job read with `p` (read at clock - 3 d), then researched with `out` started and finished `ago` before the clock. */
const job = (p: object, out?: unknown, ago = DAY, o: { status?: string; override?: string; archived?: boolean; changed?: number } = {}) => {
  const id = f.svc.create([`https://x.com/b47/${++n}`], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: p, startedAt: f.clock.t - 3 * DAY, finishedAt: f.clock.t - 3 * DAY });
  if (out !== undefined) seedRun(f, { jobId: id, kind: 'research', state: 'done', output: out, startedAt: f.clock.t - ago, finishedAt: f.clock.t - ago });
  f.handle.db.update(jobs).set({
    status: o.status ?? 'ingested', statusChangedAt: new Date(f.clock.t - (o.changed ?? n) * 1000),
    ...(o.override && { clientOverride: o.override }), ...(o.archived && { archivedAt: new Date(f.clock.t) }),
  }).where(eq(jobs.id, id)).run();
  return id;
};
/** Re-reads job `id` as `p` now (no research since). */
const reread = (id: number, p: object) => seedRun(f, { jobId: id, kind: 'read', state: 'done', output: p, startedAt: f.clock.t - DAY / 2, finishedAt: f.clock.t - DAY / 2 });
const sum = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
const ids = (k: string) => f.svc.list().jobs.filter((j) => j.companyKey === k).map((j) => j.id).sort((a, b) => a - b);

/** "Research again": the real research handler on `jobId` with intent refresh (AI mocked), its result written back as the queue would.
 * Returns the company-research model calls made and the key it stored. */
const researchAgain = async (jobId: number) => {
  const base = fakeModels();
  let calls = 0;
  const models: Models = { ...base, research: () => (calls++, base.research()) };
  const run = f.handle.db.insert(runs).values({ jobId, kind: 'research', state: 'running', attempts: 1, intent: 'refresh', createdAt: new Date(f.clock.t), startedAt: new Date(f.clock.t) }).returning().get();
  const res = await handlers({ handle: f.handle, reader: new FakeReader(), models, now: () => f.clock.t }).research(run, { signal: new AbortController().signal });
  f.handle.db.update(runs).set({ state: 'done', outputJson: JSON.stringify(res.output), finishedAt: new Date(f.clock.t) }).where(eq(runs.id, run.id)).run();
  return { calls, key: (res.output as { companyKey?: string } | null)?.companyKey };
};
/** I4 end to end: Research again on the page's researchJobId searches the shown record once, and the sheet then shows it refreshed. */
const expectRefreshes = async (k: string) => {
  const before = f.svc.company(k);
  expect(before.research).not.toBeNull();
  const shownKey = companyKey(before.research!.name);
  expect(ids(k)).toContain(before.researchJobId);
  const r = await researchAgain(before.researchJobId!);
  const after = f.svc.company(k);
  expect({ calls: r.calls, key: r.key, name: after.research?.name, at: after.research?.researchedAt })
    .toEqual({ calls: 1, key: shownKey, name: before.research!.name, at: new Date(f.clock.t).toISOString() });
  return before.researchJobId;
};

describe('I3 research shown', () => {
  it('two records for K under different research keys: the newest started wins', () => {
    job(LADDERS(), rec('Acme (Europe)', 'user'), 5 * DAY, { override: 'Acme (Europe)' });
    job(post('Acme', 'Staff'), rec('Acme'), DAY);
    expect(f.svc.company('acme').research).toMatchObject({ name: 'Acme', researchedAt: new Date(f.clock.t - DAY).toISOString() });
  });
  it('two records started at the same moment: the later run wins', () => {
    job(LADDERS(), rec('Acme (Europe)', 'user'), DAY, { override: 'Acme (Europe)' });
    job(post('Acme', 'Staff'), rec('Acme'), DAY);
    expect(f.svc.company('acme').research).toMatchObject({ name: 'Acme' });
  });
  it('two jobs moved at the same moment: the newer job is the one refreshed', () => {
    job(post('Acme'), rec('Acme'), DAY, { changed: 5 });
    const b = job(post('Acme', 'Staff'), rec('Acme'), DAY, { changed: 5 });
    expect(f.svc.company('acme').researchJobId).toBe(b);
  });
  it('old-shape research on a job whose refresh would search for the client first: no job is named', () => {
    job(post('Acme', 'Eng', { postedBy: undefined, employer: undefined }), { facts }); // a parse kept with no poster chain
    expect(f.svc.company('acme')).toMatchObject({ research: { old: true }, researchJobId: null });
  });
  it('B re-read to K with a stale record for L: L is never shown on K', () => {
    const b = job(post('Globex'), rec('Globex'));
    reread(b, post('Acme'));
    expect(sum(b).companyKey).toBe('acme');
    expect(f.svc.company('acme').research).toBeNull();
  });
  it('an old-shape record predating a re-read is never shown; done since the read it is', () => {
    const a = job(post('Acme'), { facts });
    expect(f.svc.company('acme').research).toMatchObject({ old: true });
    reread(a, post('Acme'));
    expect(f.svc.company('acme').research).toBeNull();
  });
  it('a tailed typed name "Acme (Europe)" is shown on key "acme"', () => {
    job(LADDERS(), rec('Acme (Europe)', 'user'), DAY, { override: 'Acme (Europe)' });
    expect(f.svc.company('acme').research).toMatchObject({ name: 'Acme (Europe)' });
  });
});

describe('I4 end to end: Research again on researchJobId searches the shown record once and the sheet shows it refreshed', () => {
  it('control: an open job owns the shown record', async () => {
    const a = job(post('Acme'), rec('Acme'));
    expect(await expectRefreshes('acme')).toBe(a);
  });
  it('an open job and a newer Done job both name the record: the open one', async () => {
    job(post('Acme', 'PM'), rec('Acme'), DAY, { status: 'done', changed: 1 });
    const a = job(post('Acme'), rec('Acme'), 2 * DAY, { changed: 50 });
    expect(await expectRefreshes('acme')).toBe(a);
  });
  it('a never-researched open job, the record held by a Done job: the Done job', async () => {
    const d = job(post('Acme', 'PM'), rec('Acme'), DAY, { status: 'done' });
    job(post('Acme'));
    expect(await expectRefreshes('acme')).toBe(d);
  });
  it('an open job re-read into K whose own research is about L: the record\'s Done job', async () => {
    const d = job(post('Acme', 'PM'), rec('Acme'), DAY, { status: 'done' });
    const a = job(post('Globex'), rec('Globex'));
    reread(a, post('Acme'));
    expect(await expectRefreshes('acme')).toBe(d);
  });
  it('tailed: "Acme (Europe)" newest on A (Done), B "Acme" open: A', async () => {
    const a = job(LADDERS(), rec('Acme (Europe)', 'user'), DAY, { override: 'Acme (Europe)', status: 'done' });
    job(post('Acme', 'Staff'), rec('Acme'), 5 * DAY);
    expect(await expectRefreshes('acme')).toBe(a);
  });
  it('reverse tail: "Acme" newest on B (Done), A typed "Acme (Europe)" open with its own older record', async () => {
    const b = job(post('Acme', 'Staff'), rec('Acme'), DAY, { status: 'done' });
    job(LADDERS(), rec('Acme (Europe)', 'user'), 5 * DAY, { override: 'Acme (Europe)' });
    expect(await expectRefreshes('acme')).toBe(b);
  });
  it('the shown record is on a job re-read away from K (off the page): a group job that names it, never the off-page job', async () => {
    const d = job(post('Acme', 'PM'), rec('Acme'), 5 * DAY, { status: 'done' });
    const x = job(post('Acme', 'QA'), rec('Acme'), DAY);
    reread(x, post('Globex'));
    expect(ids('acme')).toEqual([d]);
    expect(await expectRefreshes('acme')).toBe(d);
  });
});

describe('I4 api: researchJobId and refreshing', () => {
  it('no group job whose refresh would search the shown record: null (the UI hides Research again)', async () => {
    const d = job(post('Acme'), rec('Acme'), DAY, { status: 'done' });
    f.handle.db.update(jobs).set({ clientOverride: 'Acme (Europe)' }).where(eq(jobs.id, d)).run();
    expect(f.svc.company('acme')).toMatchObject({ research: { name: 'Acme' }, researchJobId: null });
    expect((await researchAgain(d)).key).toBe('acme europe'); // why: d's refresh would search another record
  });
  it('refreshing is true during a first (intent-less) research', () => {
    const a = job(post('Acme'));
    seedRun(f, { jobId: a, kind: 'research', state: 'running' });
    expect(f.svc.company('acme')).toMatchObject({ research: null, refreshing: true });
  });
});

describe('I8 the order: open jobs past the Inbox, the Inbox, finished ones', () => {
  const IN_ORDER = ['applied', 'ingested', 'done'];
  it.each(['applied', 'snoozed', 'offered'])('researched all three: %s, though the Inbox job moved last; then the Inbox job; then the finished one', (past) => {
    const id = [past, ...IN_ORDER.slice(1)].map((status, i) => job(post('Acme', `T${i}`), rec('Acme'), DAY, { status, changed: 100 - i * 10 }));
    for (const want of id) {
      expect(f.svc.company('acme').researchJobId).toBe(want);
      f.handle.db.update(jobs).set({ archivedAt: new Date(f.clock.t) }).where(eq(jobs.id, want)).run();
    }
  });
  it('none researched: the same order', () => {
    const [a] = IN_ORDER.map((status, i) => job(post('Acme', `T${i}`), undefined, DAY, { status, changed: 100 - i * 10 }));
    expect(f.svc.company('acme').researchJobId).toBe(a);
  });
  it.each(['applied', 'ingested', 'done'])('two %s jobs, the older one moved last: that one, researched or not', (status) => {
    const older = job(post('Acme'), undefined, DAY, { status, changed: 10 });
    job(post('Acme', 'Staff'), undefined, DAY, { status, changed: 50 });
    expect(f.svc.company('acme').researchJobId).toBe(older);
  });
  it.each(['applied', 'ingested', 'done'])('two researched %s jobs, the older one moved last: that one', (status) => {
    const older = job(post('Acme'), rec('Acme'), DAY, { status, changed: 10 });
    job(post('Acme', 'Staff'), rec('Acme'), DAY, { status, changed: 50 });
    expect(f.svc.company('acme').researchJobId).toBe(older);
  });
  it('a job past the Inbox whose refresh would only reuse the record is passed over for the Inbox job', async () => {
    job(post('Acme', 'PM'), undefined, DAY, { status: 'applied' });
    const i = job(post('Acme'), rec('Acme'));
    expect(await expectRefreshes('acme')).toBe(i);
  });
  it('a copy waiting for an answer counts as an Inbox job', () => {
    const a = job(post('Acme'), rec('Acme'), DAY, { status: 'applied', changed: 100 });
    const c = job(post('Acme'), rec('Acme'), DAY, { status: 'initialized', changed: 1 });
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, c)).run();
    expect(f.svc.company('acme').researchJobId).toBe(a);
  });
});

describe('the record is looked up once', () => {
  it('for 1 job and for 6 alike', () => {
    const looks = () => {
      const sql: string[] = [];
      const spy = vi.spyOn(f.handle.sqlite, 'prepare');
      f.svc.company('acme');
      sql.push(...spy.mock.calls.map(([q]) => q).filter((q) => q.includes('companyKey')));
      spy.mockRestore();
      return sql.length;
    };
    job(post('Acme'), rec('Acme'));
    expect(looks()).toBe(1);
    for (let i = 0; i < 5; i++) job(post('Acme', `T${i}`), rec('Acme'));
    expect(looks()).toBe(1);
  });
});

describe('I15 opening jobs of one company with expired research starts one research', () => {
  const OLD = 40 * DAY;
  /** A job researched `OLD` ago, read before that. */
  const aged = (company = 'Acme', o: Parameters<typeof job>[3] = {}, out: unknown = rec(company)) => {
    const id = job(post(company, `T${n}`), undefined, DAY, o);
    f.handle.db.update(runs).set({ startedAt: new Date(f.clock.t - 90 * DAY), finishedAt: new Date(f.clock.t - 90 * DAY) }).where(eq(runs.jobId, id)).run();
    seedRun(f, { jobId: id, kind: 'research', state: 'done', output: out, startedAt: f.clock.t - OLD, finishedAt: f.clock.t - OLD });
    return id;
  };
  const opened = (id: number) => { f.calls.length = 0; f.svc.run(id, 'research', false, { intent: 'stale' }); return f.calls.length; };
  const live = (id: number, state = 'queued') => seedRun(f, { jobId: id, kind: 'research', state, intent: 'refresh' });
  const end = (id: number, state: string) => f.handle.db.update(runs).set({ state, ...(state === 'failed' && { errorKind: 'unknown', error: 'x' }) }).where(and(eq(runs.jobId, id), eq(runs.intent, 'refresh'))).run();

  it.each(['queued', 'running'])('A asks, B does not while it is %s; after it fails B may', (state) => {
    const [a, b] = [aged(), aged()];
    expect(opened(a)).toBe(1);
    live(a, state);
    expect(opened(b)).toBe(0);
    end(a, 'failed');
    expect(opened(b)).toBe(1);
  });
  it('a finished sibling counts; an archived one, cut by its archiving, does not', () => {
    const [a, b] = [aged(), aged()];
    live(a);
    f.handle.db.update(jobs).set({ status: 'done' }).where(eq(jobs.id, a)).run();
    expect(opened(b)).toBe(0);
    f.handle.db.update(jobs).set({ archivedAt: new Date(f.clock.t) }).where(eq(jobs.id, a)).run();
    end(a, 'superseded'); // what cancelJob writes
    expect(opened(b)).toBe(1);
  });
  it('another company, a sibling now read as another company, and a job with no company refuse nothing', () => {
    const [b, g, gone] = [aged(), aged('Globex'), aged()];
    live(g);
    reread(gone, post('Globex'));
    live(gone);
    const none = job(LADDERS());
    live(none);
    expect(sum(none).companyKey).toBeUndefined();
    expect(opened(b)).toBe(1);
  });
  it('a job with no company key is not held by another such', () => {
    const [x, y] = [0, 1].map(() => aged('Confidential', {}, { facts }));
    expect(sum(x).companyKey).toBeUndefined();
    live(x);
    expect(opened(y)).toBe(1);
  });
  it('a live score or read of a sibling is no research', () => {
    const [a, b] = [aged(), aged()];
    seedRun(f, { jobId: a, kind: 'score', state: 'running' });
    expect(opened(b)).toBe(1);
  });
  it('the refresh a person asks for is not refused', () => {
    const [a, b] = [aged(), aged()];
    live(a);
    f.calls.length = 0;
    f.svc.run(b, 'research', false, { intent: 'refresh' });
    expect(f.calls).toHaveLength(1);
  });
});

describe('I7 unknown key', () => {
  it('404s', () => {
    job(post('Acme'));
    expect(() => f.svc.company('nope')).toThrow(NotFoundException);
    expect(() => f.svc.company('')).toThrow(NotFoundException);
  });
});
