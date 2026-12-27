import { companyKey, DAY } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { jobs, runs } from '../db/schema';
import { FakeReader } from '../reader/page-reader';
import { handlers } from '../pipeline/handlers';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

// I8, I10: the page picks a job by the same rule the research handler runs by (refreshSearches).
let f: Fixture;
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => f.cleanup());

const facts = [{ key: 'news', value: 'x', sources: [], vsPost: 'confirmed' }];
const post = (company: string, title = 'Eng', extra: object = {}) => ({ companyName: company, positionTitle: title, location: 'Berlin', workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null, ...extra });
const LADDERS = (title = 'Eng') => post('Ladders', title, { postedBy: [{ name: 'Ladders', kind: 'aggregator' }] });
const rec = (name: string, how = 'post') => ({ client: { name, how }, companyKey: companyKey(name), facts });
let n = 0;
const job = (p: object, out?: unknown, ago = DAY, o: { status?: string; override?: string; changed?: number } = {}) => {
  const id = f.svc.create([`https://x.com/b47r3/${++n}`], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: p, startedAt: f.clock.t - 300 * DAY, finishedAt: f.clock.t - 300 * DAY });
  if (out !== undefined) seedRun(f, { jobId: id, kind: 'research', state: 'done', output: out, startedAt: f.clock.t - ago, finishedAt: f.clock.t - ago });
  f.handle.db.update(jobs).set({ status: o.status ?? 'ingested', statusChangedAt: new Date(f.clock.t - (o.changed ?? n) * 1000), ...(o.override && { clientOverride: o.override }) }).where(eq(jobs.id, id)).run();
  return id;
};
const reread = (id: number, p: object) => seedRun(f, { jobId: id, kind: 'read', state: 'done', output: p, startedAt: f.clock.t - DAY / 2, finishedAt: f.clock.t - DAY / 2 });
const researchAgain = async (jobId: number) => {
  const base = fakeModels();
  let calls = 0;
  const models: Models = { ...base, research: () => (calls++, base.research()) };
  const run = f.handle.db.insert(runs).values({ jobId, kind: 'research', state: 'running', attempts: 1, intent: 'refresh', createdAt: new Date(f.clock.t), startedAt: new Date(f.clock.t) }).returning().get();
  try {
    const res = await handlers({ handle: f.handle, reader: new FakeReader(), models, now: () => f.clock.t }).research(run, { signal: new AbortController().signal });
    f.handle.db.update(runs).set({ state: 'done', outputJson: JSON.stringify(res.output), finishedAt: new Date(f.clock.t) }).where(eq(runs.id, run.id)).run();
    return { calls, key: (res.output as { companyKey?: string } | null)?.companyKey, threw: null as string | null };
  } catch (e) {
    f.handle.db.update(runs).set({ state: 'failed', errorKind: 'unknown', error: String(e), finishedAt: new Date(f.clock.t) }).where(eq(runs.id, run.id)).run();
    return { calls, key: undefined, threw: e instanceof Error ? e.constructor.name : String(e) };
  }
};
/** Research again on researchJobId searches the shown record once and the sheet then shows it refreshed. */
const searchesShown = async (k: string) => {
  const before = f.svc.company(k);
  const shownKey = before.research && companyKey(before.research.name);
  const r = await researchAgain(before.researchJobId!);
  return { calls: r.calls, sameKey: r.key === shownKey, refreshed: f.svc.company(k).research?.researchedAt === new Date(f.clock.t).toISOString() };
};
const OK = { calls: 1, sameKey: true, refreshed: true };

describe('I8: a failed first research names its job', () => {
  it('failed on A, newer open B: researchError set and researchJobId = A; Retry on A then shows A\'s record', async () => {
    const a = job(post('Acme'), undefined, DAY, { changed: 50 });
    const b = job(post('Acme', 'Staff'), undefined, DAY, { changed: 10 });
    seedRun(f, { jobId: a, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'Search broke' });
    const p = f.svc.company('acme');
    expect({ id: p.researchJobId, err: p.researchError?.message, research: p.research }).toEqual({ id: a, err: 'Search broke', research: null });
    expect(p.researchJobId).not.toBe(b);
    expect((await researchAgain(a)).calls).toBe(1);
    expect(f.svc.company('acme')).toMatchObject({ research: { name: 'Acme' } });
  });
});

describe('attacks', () => {
  it('re-read as the same company, no research since: picked, and searched', async () => {
    reread(job(post('Acme'), rec('Acme')), post('Acme'));
    expect(await searchesShown('acme')).toEqual(OK);
  });
  it('a client found by a search is kept: picked, and searched', async () => {
    job(LADDERS(), { client: { name: 'Acme', how: 'search', poster: 'Ladders' }, companyKey: 'acme', facts });
    expect(await searchesShown('acme')).toEqual(OK);
  });
  it('no research since the re-read, the stored key matches though the client name does not: the refresh forces, on the page and in the handler', async () => {
    job(post('Acme', 'PM'), rec('Acme'), DAY, { status: 'done' });
    const a = job(post('Acme'), { ...rec('Acme Holdings'), companyKey: 'acme' }, 5 * DAY);
    reread(a, post('Acme'));
    expect(f.svc.company('acme').researchJobId).toBe(a);
    expect(await researchAgain(a)).toMatchObject({ calls: 1, key: 'acme' });
  });
  it('old-shape record on a Done job, a newer open job: only the record\'s own job is named', () => {
    const d = job(post('Acme'), { facts }, 200 * DAY, { status: 'done' });
    job(post('Acme', 'Staff'));
    expect(f.svc.company('acme').researchJobId).toBe(d);
  });
  it('research since the read whose client name is not the stored key\'s: its refresh reuses it, so the job is not named', async () => {
    const d = job(post('Acme', 'PM'), rec('Acme'), 10 * DAY, { status: 'done' });
    const a = job(post('Acme'), { ...rec('Acme Holdings'), companyKey: 'acme' }, 5 * DAY);
    expect(f.svc.company('acme').researchJobId).toBe(d);
    expect(await researchAgain(a)).toMatchObject({ calls: 0, key: 'acme' });
  });
  it('a kept client that the post names as its poster: the handler would refuse the name, so the job is not named', async () => {
    const a = job(LADDERS(), { client: { name: 'Ladders', how: 'search', poster: null }, companyKey: 'ladders', facts });
    expect(f.svc.company('ladders')).toMatchObject({ research: { name: 'Ladders' }, researchJobId: null });
    expect((await researchAgain(a)).calls).toBe(0);
  });
  it('a refresh that failed before a job now elsewhere refreshed the record: no error', () => {
    const a = job(post('Acme'), rec('Acme'), 9 * DAY);
    seedRun(f, { jobId: a, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'Search broke' });
    const x = job(post('Acme', 'QA'), rec('Acme'), DAY);
    expect(f.svc.company('acme')).not.toHaveProperty('researchError');
    reread(x, post('Globex'));
    expect(f.svc.company('acme').research).toMatchObject({ name: 'Acme' });
    expect(f.svc.company('acme')).not.toHaveProperty('researchError');
  });
  it('parse: a stored record the page reads leniently but the handler strictly (a fact without sources) never names a job whose refresh does not search', async () => {
    const a = job(LADDERS(), { client: { name: 'Acme', how: 'search', poster: 'Ladders' }, companyKey: 'acme', facts: [{ key: 'news', value: 'x', vsPost: 'confirmed' }] });
    const p = f.svc.company('acme');
    expect(p.research).not.toBeNull();
    expect((await researchAgain(a)).calls).toBe(0); // why: the handler parses strictly, finds no kept client and searches for one
    expect(p.researchJobId).toBeNull();
  });
  it('expired record whose only searching job does not "force": Research again stays offered (the refresh would search)', async () => {
    const d = job(post('Acme'), rec('Acme'), 40 * DAY, { status: 'done' });
    f.handle.db.update(jobs).set({ clientOverride: 'Acme (Europe)' }).where(eq(jobs.id, d)).run();
    const b = job(post('Acme', 'Staff'));
    const p = f.svc.company('acme');
    expect(p.research).toMatchObject({ name: 'Acme', stale: true });
    const r = await researchAgain(b);
    expect({ picked: p.researchJobId, calls: r.calls, key: r.key }).toEqual({ picked: b, calls: 1, key: 'acme' });
  });
  it('old-shape record on A, a fresh record for its key on a job off the page: no job searches, so null (not A, whose refresh reuses it)', async () => {
    const a = job(post('Acme'), { facts }, 200 * DAY);
    const x = job(post('Acme', 'QA'), rec('Acme'), 2 * DAY);
    reread(x, post('Globex'));
    const p = f.svc.company('acme');
    expect(p.research).toMatchObject({ old: true });
    expect((await researchAgain(a)).calls).toBe(0); // why: A's refresh reuses x's fresh record
    expect(p.researchJobId).toBeNull();
  });
  it('old-shape control: no fresh record for its key, A is picked and searches', async () => {
    const a = job(post('Acme'), { facts }, 200 * DAY);
    expect(f.svc.company('acme').researchJobId).toBe(a);
    expect(await searchesShown('acme')).toEqual(OK);
  });
  it('legacy long-named client (stored before the cut): the record is keyed by the long name, no job\'s refresh settles on that key, so null, yet T\'s refresh does refresh the page', async () => {
    const long = 'Acme (an incubated portfolio company of Red Cell)';
    const t = job(LADDERS(), { client: { name: long, how: 'search', poster: 'Ladders' }, companyKey: companyKey(long), facts }, 3 * DAY);
    const x = job(post('Acme', 'QA'), rec('Acme'), 10 * DAY); // a fresh bare-name record, off the page: reused unless the refresh forces
    reread(x, post('Globex'));
    const p = f.svc.company('acme');
    expect(p.research).toMatchObject({ name: long });
    expect(p.researchJobId).toBeNull();
    const again = await researchAgain(t); // the job sheet's Research again on t
    expect({ calls: again.calls, key: again.key, shown: f.svc.company('acme').research?.researchedAt }).toEqual({ calls: 1, key: 'acme', shown: new Date(f.clock.t).toISOString() });
  });
  it('re-read between page and run, same company: the handler still forces (agrees)', async () => {
    const a = job(post('Acme'), rec('Acme'));
    const id = f.svc.company('acme').researchJobId;
    reread(a, post('Acme', 'Eng II'));
    const r = await researchAgain(id!);
    expect({ id, calls: r.calls, key: r.key }).toEqual({ id: a, calls: 1, key: 'acme' });
  });
  it('re-read between page and run, to another company: the click researches that company (stale researchJobId)', async () => {
    const a = job(post('Acme'), rec('Acme'));
    const id = f.svc.company('acme').researchJobId;
    reread(a, post('Globex'));
    const r = await researchAgain(id!);
    expect({ id, key: r.key }).toEqual({ id: a, key: 'globex' }); // documents the gap; the failure table names it
  });
});

/** The page's prediction vs the handler, for every job of a build: picked => searches the shown key once; some searches => some picked. */
const agreement = async (build: () => number[], k = 'acme') => {
  const count = build().length;
  const rows: { i: number; picked: boolean; searches: boolean; threw: string | null }[] = [];
  for (let i = 0; i < count; i++) {
    f.cleanup(); f = await makeFixture(); n = 0;
    const id = build()[i];
    const p = f.svc.company(k);
    const shownKey = p.research && companyKey(p.research.name);
    const r = await researchAgain(id);
    rows.push({ i, picked: p.researchJobId === id, searches: r.calls === 1 && r.key === shownKey, threw: r.threw });
  }
  return { bad: rows.filter((r) => r.picked && !r.searches), anyPicked: rows.some((r) => r.picked), anySearches: rows.some((r) => r.searches), rows };
};

describe('G1 a group job whose read the handler cannot parse (strict ParseOutput) but the index reads leniently', () => {
  it('is listed on the page, but never picked: its refresh throws before any search', async () => {
    const res = await agreement(() => [
      job(post('Acme', 'Eng', { salary: 5 }), rec('Acme'), DAY, { changed: 1 }), // open, newest, owns the record, read malformed
      job(post('Acme', 'PM'), rec('Acme'), 2 * DAY, { status: 'done', changed: 50 }),
    ]);
    expect(res.rows[0]).toMatchObject({ picked: false, threw: 'ZodError' });
    expect(res.bad).toEqual([]);
    expect(res.anyPicked).toBe(res.anySearches);
  });
});

describe('G2 two open jobs both qualifying, different prev research', () => {
  it('the newest open one is picked and its refresh searches the shown key once', async () => {
    const res = await agreement(() => [
      job(post('Acme'), rec('Acme'), DAY, { changed: 50 }),
      job(LADDERS(), { client: { name: 'Acme, Inc.', how: 'search', poster: 'Ladders' }, companyKey: 'acme', facts }, 5 * DAY, { changed: 10 }),
    ]);
    expect(res.rows.map((r) => [r.picked, r.searches])).toEqual([[false, true], [true, true]]);
  });
});

describe('G3 clientOverride equal to the record name', () => {
  it('a never-researched open job typed "ACME": reuses the fresh record, so the record\'s Done job is picked', async () => {
    const res = await agreement(() => [
      job(post('Acme', 'PM'), rec('Acme'), DAY, { status: 'done', changed: 50 }),
      job(LADDERS(), undefined, DAY, { override: 'ACME', changed: 1 }),
    ]);
    expect(res.rows.map((r) => [r.picked, r.searches])).toEqual([[true, true], [false, false]]);
  });
  it('typed "Acme" after its own research about Acme: forced, picked', async () => {
    const res = await agreement(() => [
      job(post('Acme', 'PM'), rec('Acme'), DAY, { status: 'done', changed: 50 }),
      job(post('Acme'), rec('Acme'), 3 * DAY, { override: 'Acme', changed: 1 }),
    ]);
    expect(res.rows.map((r) => [r.picked, r.searches])).toEqual([[false, true], [true, true]]);
  });
});

describe('G4 record expiry and a race between page load and click', () => {
  it('fresh at load (Done owner picked), expired by the click: the owner still searches', async () => {
    const d = job(post('Acme', 'PM'), rec('Acme'), 30 * DAY - 60_000, { status: 'done' });
    job(post('Acme'));
    const p = f.svc.company('acme');
    expect(p.researchJobId).toBe(d);
    f.clock.t += 120_000;
    expect(f.svc.company('acme').researchJobId).not.toBe(d); // the newer open job now qualifies too
    const r = await researchAgain(d);
    expect({ calls: r.calls, key: r.key }).toEqual({ calls: 1, key: 'acme' });
  });
  it('expired at load (open B picked), then an off-page job\'s first research lands on Acme before the click: B reuses it (refreshing never showed it)', async () => {
    job(post('Acme', 'PM'), rec('Acme'), 40 * DAY, { status: 'done' });
    const b = job(post('Acme', 'Staff'));
    const x = job(LADDERS('QA')); // no key yet: not on the page
    seedRun(f, { jobId: x, kind: 'research', state: 'running' });
    const p = f.svc.company('acme');
    expect({ picked: p.researchJobId, refreshing: p.refreshing }).toEqual({ picked: b, refreshing: false });
    f.handle.db.update(runs).set({ state: 'done', outputJson: JSON.stringify({ client: { name: 'Acme', how: 'search', poster: 'Ladders' }, companyKey: 'acme', facts }), startedAt: new Date(f.clock.t - 1000), finishedAt: new Date(f.clock.t) }).where(eq(runs.jobId, x)).run();
    const r = await researchAgain(b);
    expect({ calls: r.calls, key: r.key }).toEqual({ calls: 0, key: 'acme' }); // documented gap: no search, but the page then shows x's fresh record
  });
});

describe('G5 one record key shared by two role keys ("Acme (Europe)" and "Acme Europe" both key "acme europe")', () => {
  it('the job sheet and the company page both show the record, and the page names its job', () => {
    const a = job(LADDERS(), rec('Acme (Europe)', 'user'), 5 * DAY, { override: 'Acme (Europe)' });
    job(LADDERS('PM'), rec('Acme Europe', 'user'), DAY, { override: 'Acme Europe' });
    expect(companyKey('Acme (Europe)')).toBe(companyKey('Acme Europe'));
    const sheet = f.svc.detail(a).companyResearch;
    const page = f.svc.company('acme');
    expect({ sheetShows: !!sheet?.research, pageShows: !!page.research }).toEqual({ sheetShows: true, pageShows: true });
    expect(page.researchJobId).toBe(a);
  });
  it('after the fix, Research again on each page searches the shown key once and neither page loses its research', async () => {
    const a = job(LADDERS(), rec('Acme (Europe)', 'user'), 5 * DAY, { override: 'Acme (Europe)' });
    const y = job(LADDERS('PM'), rec('Acme Europe', 'user'), DAY, { override: 'Acme Europe' });
    expect(f.svc.company('acme').researchJobId).toBe(a);
    expect(f.svc.company('acme europe').researchJobId).toBe(y);
    expect(await researchAgain(a)).toMatchObject({ calls: 1, key: 'acme europe' });
    expect({ acme: !!f.svc.company('acme').research, eu: !!f.svc.company('acme europe').research }).toEqual({ acme: true, eu: true });
  });
});
