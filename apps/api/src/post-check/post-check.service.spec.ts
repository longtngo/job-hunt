import { ConflictException, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { isLinkedinUrl, type JobCheck, type LastCheck } from '@jh/shared';
import { applyRuns, jobs, profile } from '../db/schema';
import { defaultClassify, makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import { PipelineService, type Handler } from '../pipeline/pipeline.service';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { PlainReadError, PlaywrightReader, ReaderError, type PageReader } from '../reader/page-reader';
import type { Fetcher } from '../search/liveness';
import { PostCheckService } from './post-check.service';

const HOUR = 3_600_000;
let f: Fixture;
const made: PostCheckService[] = [];
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => { made.splice(0).forEach((s) => s.onModuleDestroy()); vi.restoreAllMocks(); f.cleanup(); });

const TITLE = 'Staff Engineer';
const post = (title: string) => ({ companyName: 'Acme', positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [] });
let n = 0;
const li = () => `https://www.linkedin.com/jobs/view/${++n}`;
const bi = () => `https://builtin.com/job/${++n}`;
function mk(url = bi()): number {
  const id = f.svc.create([url], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post(TITLE) });
  f.svc.markIngested(id);
  return id;
}
const row = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const check = (id: number): JobCheck | null => JSON.parse(row(id).checkJson ?? 'null');
const last = (): LastCheck | null => JSON.parse(f.handle.db.select().from(profile).get()!.lastCheckJson ?? 'null');
const off = () => f.handle.db.update(profile).set({ closedEveryHours: null }).run();

const OPEN = `${TITLE}\nApply\nAbout the job\nwords`;
const CLOSED = `${TITLE}\nNo longer accepting applications\nAbout the job\nwords`;
const BI_OPEN = `${TITLE}\nwords`;
const BI_CLOSED = `${TITLE}\nSorry, this job was removed\nwords`;
/** One answer per read, the last one repeating: page text, an error, or a promise the test releases. */
type Answer = string | Error | (() => Promise<{ text: string }>);
const gone = (status = 404) => new ReaderError('removed', { status });

interface Sys { s: PostCheckService; reads: string[]; sleeps: number[]; opts: unknown[]; answers: Map<number, Answer[]> }
function sys(o: { fetch?: Fetcher | null; lane?: LinkedinLane; queued?: () => boolean; reader?: PageReader } = {}): Sys {
  const answers = new Map<number, Answer[]>();
  const reads: string[] = [];
  const opts: unknown[] = [];
  const idOf = new Map<string, number>();
  const reader: PageReader = o.reader ?? {
    read: async (url, _signal, ro) => {
      reads.push(url);
      const id = idOf.get(url) ?? f.handle.db.select().from(jobs).where(eq(jobs.url, url)).get()!.id;
      idOf.set(url, id);
      opts.push(ro);
      const q = answers.get(id) ?? [isLinkedinUrl(url) ? OPEN : BI_OPEN];
      const a = q.length > 1 ? q.shift()! : q[0];
      if (a instanceof Error) throw a;
      return typeof a === 'function' ? a() : { text: a };
    },
  };
  const pipeline = { linkedinReadQueued: o.queued ?? (() => false) } as unknown as PipelineService;
  const s = new PostCheckService(f.handle, f.svc, pipeline, o.lane ?? new LinkedinLane(() => 0), reader, o.fetch ?? null, () => f.clock.t);
  const sleeps: number[] = [];
  s.sleep = async (ms) => { sleeps.push(ms); f.clock.t += ms; await new Promise((r) => setImmediate(r)); };
  s.lookup = async () => [{ address: '93.184.216.34' }];
  made.push(s);
  return { s, reads, sleeps, opts, answers };
}
const held = () => {
  let release!: (text: string) => void;
  const p = new Promise<{ text: string }>((r) => (release = (text) => r({ text })));
  return { answer: () => p, release };
};
/** A real lane whose gap is always over by its own clock, so withNavigation never sleeps. */
const eagerLane = () => { let t = 0; return new LinkedinLane(() => (t += 100_000), () => 0); };
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const run = (x: Sys, ...ids: number[]) => x.s.run(ids, 'user');

/** A fetcher answering each URL's HEAD-like GET from a table (default 200). */
const fetching = (table: Record<string, { status: number; location?: string } | 'fail'>): Fetcher => async (url) => {
  const a = table[url] ?? { status: 200 };
  if (a === 'fail') throw new Error('network');
  return { status: a.status, headers: { get: (h: string) => (h === 'location' ? a.location ?? null : null) } };
};

describe('reading one post', () => {
  const to404 = 'https://boards.acme.com/j/1';
  it.each([
    ['410', { status: 410 }, { result: 'closed', status: 410 }],
    ['404', { status: 404 }, { result: 'closed', status: 404 }],
  ])('%s from the liveness GET is confirmed, then closed, and the page is never read', async (_n, answer, want) => {
    const a = mk(to404);
    const x = sys({ fetch: fetching({ [to404]: answer }) });
    await run(x, a);
    expect(check(a)).toEqual(want);
    expect(row(a).status).toBe('done');
    expect(x.reads).toEqual([]);
  });

  it('a redirect to a 404 is gone', async () => {
    const a = mk(to404);
    await run(sys({ fetch: fetching({ [to404]: { status: 302, location: '/x' }, 'https://boards.acme.com/x': { status: 404 } }) }), a);
    expect(check(a)).toEqual({ result: 'closed', status: 404 });
  });

  it('a Greenhouse error=true redirect is gone, with no status', async () => {
    const url = 'https://boards.greenhouse.io/acme/jobs/1';
    const a = mk(url);
    await run(sys({ fetch: fetching({ [url]: { status: 302, location: '/acme?error=true' } }) }), a);
    expect(check(a)).toEqual({ result: 'closed' });
    expect(row(a).status).toBe('done');
  });

  it('a private address is never requested or read: unsure', async () => {
    const a = mk('http://127.0.0.1/job');
    const fetch = vi.fn(fetching({}));
    const x = sys({ fetch });
    await run(x, a);
    expect(check(a)).toEqual({ result: 'unsure', why: 'unsafe' });
    expect([x.reads.length, fetch.mock.calls.length, row(a).status]).toEqual([0, 0, 'ingested']);
  });

  it('a redirect chain that fails part way is unsure, unread', async () => {
    const a = mk(to404);
    const x = sys({ fetch: fetching({ [to404]: { status: 302, location: '/x' }, 'https://boards.acme.com/x': 'fail' }) });
    await run(x, a);
    expect(check(a)).toEqual({ result: 'unsure', why: 'unchecked' });
    expect(x.reads).toEqual([]);
  });

  it('a 200 goes on to the reader, public only; LinkedIn is never fetched', async () => {
    const a = mk(to404); const b = mk(li());
    const fetch = vi.fn(fetching({}));
    const x = sys({ fetch });
    await run(x, a, b);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([to404]);
    expect(x.reads).toHaveLength(2);
    expect(x.opts).toEqual([{ publicOnly: true }, { publicOnly: true }]);
  });

  const ro = (kind: 'removed' | 'linkedin_login' | 'needs_login' | 'chrome_locked' | 'site_blocked' | 'too_little_text', status?: number) => new ReaderError(kind, status ? { status } : {});
  it.each<[string, () => string, Answer, JobCheck, string]>([
    ['closed line', li, CLOSED, { result: 'closed' }, 'done'],
    ['closed line, Built In', bi, BI_CLOSED, { result: 'closed' }, 'done'],
    ['open sign', li, OPEN, { result: 'open' }, 'ingested'],
    ['no rule for the host', () => `https://x.com/j/${++n}`, BI_OPEN, { result: 'unsure', why: 'no-rule' }, 'ingested'],
    ['no Apply line', li, `${TITLE}\nSave\nAbout the job`, { result: 'unsure', why: 'no-apply', lines: `${TITLE}\nSave` }, 'ingested'],
    ['removed with a status', bi, gone(), { result: 'closed', status: 404 }, 'done'],
    ['removed without a status', bi, ro('removed'), { result: 'unsure', why: 'removed' }, 'ingested'],
    ['LinkedIn sign-in', li, ro('linkedin_login'), { result: 'signed_out', why: 'linkedin_login' }, 'ingested'],
    ['LinkedIn 401', li, ro('site_blocked', 401), { result: 'blocked', why: 'site_blocked', status: 401 }, 'ingested'],
    ['LinkedIn 403', li, ro('site_blocked', 403), { result: 'blocked', why: 'site_blocked', status: 403 }, 'ingested'],
    ['LinkedIn 429', li, new PlainReadError('HTTP 429', 429), { result: 'blocked', why: 'Error', status: 429 }, 'ingested'],
    ['LinkedIn 999', li, new PlainReadError('HTTP 999', 999), { result: 'blocked', why: 'Error', status: 999 }, 'ingested'],
    ['LinkedIn 500', li, new PlainReadError('HTTP 500', 500), { result: 'error', why: 'Error', status: 500, tries: 1 }, 'ingested'],
    ['elsewhere 429', bi, new PlainReadError('HTTP 429', 429), { result: 'error', why: 'Error', status: 429, tries: 1 }, 'ingested'],
    ['elsewhere 403', bi, ro('site_blocked', 403), { result: 'blocked', why: 'site_blocked', status: 403 }, 'ingested'],
    ['elsewhere sign-in', bi, ro('needs_login'), { result: 'blocked', why: 'needs_login' }, 'ingested'],
    ['too little text', bi, ro('too_little_text'), { result: 'unsure', why: 'too_little_text' }, 'ingested'],
    ['Chrome locked', bi, ro('chrome_locked'), { result: 'error', why: 'chrome_locked', tries: 1 }, 'ingested'],
    ['anything else', bi, new Error('boom https://builtin.com/secret'), { result: 'error', why: 'Error', tries: 1 }, 'ingested'],
  ])('%s', async (_n, url, answer, want, status) => {
    const a = mk(url());
    const x = sys();
    x.answers.set(a, [answer]);
    await run(x, a);
    expect(check(a)).toEqual(want);
    expect(row(a).status).toBe(status);
  });

  it('a reader that never answers and ignores its signal is cut at the bound: timeout', async () => {
    const a = mk(); const b = mk();
    const x = sys();
    x.s.readTimeoutMs = 30;
    x.answers.set(a, [() => new Promise<never>(() => undefined)]);
    await run(x, a, b);
    expect(check(a)).toEqual({ result: 'error', why: 'timeout', tries: 1 });
    expect(check(b)).toEqual({ result: 'open' });
  });

  it('counts errors in a row from the stored check, and starts over after an answer', async () => {
    const a = mk();
    const x = sys();
    x.answers.set(a, [new Error('1'), new Error('2'), new Error('3'), BI_OPEN, new Error('5')]);
    const tries = [];
    for (let i = 0; i < 5; i++) { await run(x, a); tries.push(check(a)!.tries); }
    expect(tries).toEqual([1, 2, 3, undefined, 1]);
  });
});

describe('gone is confirmed', () => {
  it('404 then 200 stays, as gone-once, read again after the others and 60 s later', async () => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys({ fetch: fetching({}) });
    x.answers.set(a, [gone(), BI_OPEN]);
    const t0 = f.clock.t;
    await run(x, a, b, c);
    expect(x.reads.map((u) => row(a).url === u)).toEqual([true, false, false, true]);
    expect(check(a)).toEqual({ result: 'unsure', why: 'gone-once' });
    expect(row(a).status).toBe('ingested');
    expect(f.clock.t - t0).toBe(60_000);
    expect(last()!.checked).toBe(2);
  });

  /** Gives `a` another link while a later job of the round is read, then answers that read. */
  const relink = (a: number, url: string, answer: () => Promise<{ text: string }>): Answer => () => {
    f.handle.db.update(jobs).set({ url }).where(eq(jobs.id, a)).run();
    return answer();
  };

  it('a suspect given another link before its second read is dropped, so the new link inherits nothing', async () => {
    const a = mk(); const b = mk();
    const first = row(a).url; const moved = bi();
    const x = sys();
    x.answers.set(a, [gone()]);
    x.answers.set(b, [relink(a, moved, async () => ({ text: BI_OPEN }))]);
    await run(x, a, b);
    expect(x.reads).toEqual([first, row(b).url]);
    expect(row(a)).toMatchObject({ status: 'ingested', checkAt: null, checkJson: null });
  });

  it('nor is gone-once stored on the new link when LinkedIn ends before the second read', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li());
    const x = sys();
    const down = new PlainReadError('HTTP 500', 500);
    x.answers.set(a, [gone()]);
    x.answers.set(b, [down]);
    x.answers.set(c, [relink(a, li(), () => Promise.reject(down))]);
    await run(x, a, b, c);
    expect(x.reads).toHaveLength(3);
    expect(row(a)).toMatchObject({ status: 'ingested', checkAt: null, checkJson: null });
  });

  it('the gap is nothing with no liveness GET (the fake reader)', async () => {
    const a = mk();
    const x = sys();
    x.answers.set(a, [gone()]);
    await run(x, a);
    expect(x.sleeps).toEqual([]);
    expect(row(a).status).toBe('done');
  });

  it('nothing is written after the first 404', async () => {
    const a = mk(); const b = mk();
    const x = sys();
    const h = held();
    x.answers.set(a, [gone(), BI_OPEN]);
    x.answers.set(b, [h.answer]);
    const p = run(x, a, b);
    await flush();
    expect(row(a).checkAt).toBeNull();
    h.release(BI_OPEN);
    await p;
  });

  it('404 then a closed line moves it, with the page\'s reason', async () => {
    const a = mk();
    const x = sys();
    x.answers.set(a, [gone(), BI_CLOSED]);
    await run(x, a);
    expect(row(a).status).toBe('done');
    expect(f.svc.list().closed![0].reason).toEqual({ code: 'removed', said: 'Sorry, this job was removed' });
  });

  it('404 then an error on the second look stays, stored as that error', async () => {
    const a = mk();
    const x = sys();
    x.answers.set(a, [gone(), new PlainReadError('HTTP 500', 500)]);
    await run(x, a);
    expect([row(a).status, check(a), x.reads.length]).toEqual(['ingested', { result: 'error', why: 'Error', status: 500, tries: 1 }, 2]);
  });

  it('a clock set back during the gap does not stretch it', async () => {
    const a = mk();
    const x = sys({ fetch: fetching({}) });
    x.answers.set(a, [gone()]);
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => {
      await sleep(ms);
      if (x.sleeps.length === 1) f.clock.t -= 24 * HOUR;
      if (x.sleeps.length > 100) off(); // a wait that follows the clock would not end
    };
    await run(x, a);
    expect([x.sleeps.length, row(a).status]).toEqual([60, 'done']);
  });

  it('404 then 429 on LinkedIn is blocked, and LinkedIn rests', async () => {
    const a = mk(li());
    const x = sys();
    x.answers.set(a, [gone(), new PlainReadError('HTTP 429', 429)]);
    await run(x, a);
    expect(check(a)).toMatchObject({ result: 'blocked', status: 429 });
    expect(row(a).status).toBe('ingested');
    expect(Date.parse(last()!.restUntil!)).toBe(f.clock.t + 6 * HOUR);
  });

  const ONCE = { result: 'unsure', why: 'gone-once', status: 404 };

  it('two errors ending LinkedIn store a suspect as gone-once, so it is not due again at once', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li());
    const x = sys();
    x.answers.set(a, [gone()]);
    x.answers.set(b, [new Error('x')]);
    x.answers.set(c, [new Error('y')]);
    await run(x, a, b, c);
    expect([check(a), row(a).status, x.reads.length]).toEqual([ONCE, 'ingested', 3]);
    expect(row(a).checkAt).not.toBeNull();
  });

  it('a signed out LinkedIn stores a suspect as signed out', async () => {
    const d = mk(li()); const e = mk(li());
    const x = sys();
    x.answers.set(d, [gone()]);
    x.answers.set(e, [new ReaderError('linkedin_login')]);
    await run(x, d, e);
    expect([check(d), row(d).status]).toEqual([{ result: 'signed_out' }, 'ingested']);
  });

  /** Two LinkedIn suspects, the lane held by another from their first reads on. */
  const heldAfterFirstReads = () => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const lane = new LinkedinLane(() => 0);
    const x = sys({ lane });
    x.answers.set(a, [gone()]);
    x.answers.set(b, [() => { lane.hold('other'); return Promise.reject(gone()); }]);
    return { a, b, c, x };
  };

  it('a lane that stays held stores both suspects as gone-once', async () => {
    const { a, b, c, x } = heldAfterFirstReads();
    await run(x, a, b, c);
    expect([check(a), check(b), check(c)]).toEqual([ONCE, ONCE, { result: 'open' }]);
    expect([row(a).status, row(b).status, x.reads.length]).toEqual(['ingested', 'ingested', 3]);
  });

  it.each([
    ['off', () => off()],
    ['destroy', (x: Sys) => x.s.onModuleDestroy()],
  ])('%s during a suspect\'s wait for the lane stores nothing', async (_n, stop) => {
    const { a, b, x } = heldAfterFirstReads();
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { await sleep(ms); stop(x); };
    await run(x, a, b);
    expect([row(a).checkAt, row(b).checkAt]).toEqual([null, null]);
  });
});

describe('LinkedIn in a round', () => {
  it('is read last', async () => {
    const a = mk(li()); const b = mk(); const c = mk(li()); const d = mk();
    const x = sys();
    await run(x, a, b, c, d);
    expect(x.reads).toEqual([b, d, a, c].map((id) => row(id).url));
  });

  it.each([
    ['429', new PlainReadError('HTTP 429', 429), 'blocked'],
    ['a wall', new ReaderError('linkedin_login'), 'signed_out'],
  ])('after %s no other LinkedIn page is read, the other sites go on', async (_n, err, result) => {
    const a = mk(li()); const b = mk(li()); const c = mk(li()); const d = mk();
    const x = sys();
    x.answers.set(a, [err]);
    await run(x, a, b, c, d);
    expect(x.reads).toEqual([row(d).url, row(a).url]);
    expect([b, c].map(check)).toEqual([{ result }, { result }]);
    expect(check(d)).toEqual({ result: 'open' });
  });

  it('rests 6 hours after a block, by any round, and another round does not forget the rest', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429), OPEN]);
    await run(x, a);
    const until = f.clock.t + 6 * HOUR;
    f.clock.t += 6 * HOUR - 1;
    const y = sys();
    await run(y, a, b, c);
    expect(y.reads).toEqual([row(c).url]);
    expect([check(a)!.result, row(b).checkAt]).toEqual(['blocked', null]);
    expect(Date.parse(last()!.restUntil!)).toBe(until);
    f.clock.t += 1;
    await run(y, b);
    expect(y.reads).toEqual([row(c).url, row(b).url]);
    expect(last()!.restUntil).toBeUndefined();
  });

  it.each([401, 403])('a LinkedIn %i rests it for 6 hours too', async (status) => {
    const a = mk(li());
    const x = sys();
    x.answers.set(a, [new ReaderError('site_blocked', { status })]);
    await run(x, a);
    expect(Date.parse(last()!.restUntil!)).toBe(f.clock.t + 6 * HOUR);
  });

  it('a resting LinkedIn is not in the "N of M" count', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    await run(x, a);
    const h = held();
    x.answers.set(c, [h.answer]);
    const p = run(x, b, c);
    await flush();
    expect(x.s.status().running).toEqual({ n: 1, of: 1, minutesLeft: 1 });
    h.release(BI_OPEN);
    await p;
  });

  it('destroyed after a block: the unread jobs are not written', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li());
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    const real = f.svc.saveCheck.bind(f.svc);
    vi.spyOn(f.svc, 'saveCheck').mockImplementation((...args) => { const r = real(...args); x.s.onModuleDestroy(); return r; });
    await run(x, a, b, c);
    expect([check(a)!.result, row(b).checkAt, row(c).checkAt]).toEqual(['blocked', null, null]);
  });

  it.each([
    ['with the next save', true],
    ['when the round ends', false],
  ])('a block whose save throws still rests LinkedIn, written %s', async (_n, another) => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    const real = f.svc.saveCheck.bind(f.svc);
    vi.spyOn(f.svc, 'saveCheck').mockImplementation((id, ...rest) => { if (id === a) throw new Error('disk'); return real(id, ...rest); });
    await run(x, ...(another ? [a, b, c] : [a]));
    expect(row(a).checkAt).toBeNull();
    expect(Date.parse(last()!.restUntil!)).toBe(f.clock.t + 6 * HOUR);
  });

  it.each([
    ['off', () => off()],
    ['destroy', (x: Sys) => x.s.onModuleDestroy()],
  ])('a rest still owed is written when %s ends the round', async (_n, stop) => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    vi.spyOn(f.svc, 'saveCheck').mockImplementation((id) => { if (id === a) { stop(x); throw new Error('disk'); } return 'saved'; });
    await run(x, c, a, b);
    expect(Date.parse(last()!.restUntil!)).toBe(f.clock.t + 6 * HOUR);
  });

  it('a block on a skipped job is stored at once, and only once', async () => {
    const a = mk(li()); const c = mk();
    const x = sys();
    let during: LastCheck | null = null;
    x.answers.set(c, [gone(), () => { during = last(); f.clock.t += 1000; off(); return Promise.resolve({ text: BI_OPEN }); }]);
    x.answers.set(a, [() => { f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' }); return Promise.reject(new PlainReadError('HTTP 429', 429)); }]);
    await run(x, a, c);
    expect(during!.restUntil).toBeDefined();
    expect(last()).toEqual(during);
  });

  it('a block on a job the user acted on still rests LinkedIn', async () => {
    const a = mk(li()); const b = mk(li());
    const x = sys();
    x.answers.set(a, [() => { f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' }); return Promise.reject(new PlainReadError('HTTP 429', 429)); }]);
    await run(x, a, b);
    expect(row(a).checkAt).toBeNull();
    expect(Date.parse(last()!.restUntil!)).toBe(f.clock.t + 6 * HOUR);
  });

  it('two errors in a row end LinkedIn: the others keep their old result, other sites go on', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li()); const d = mk();
    f.handle.db.update(jobs).set({ checkJson: '{"result":"open"}' }).where(eq(jobs.id, c)).run();
    const x = sys();
    x.answers.set(a, [new Error('x')]);
    x.answers.set(b, [new Error('y')]);
    await run(x, a, b, c, d);
    expect(x.reads).toEqual([d, a, b].map((id) => row(id).url));
    expect([row(c).checkAt, check(c)]).toEqual([null, { result: 'open' }]);
    expect(check(d)).toEqual({ result: 'open' });
  });

  it('errors apart from each other do not', async () => {
    const ids = [mk(li()), mk(li()), mk(li()), mk(li())];
    const x = sys();
    x.answers.set(ids[0], [new Error('x')]);
    x.answers.set(ids[2], [new Error('y')]);
    await run(x, ...ids);
    expect(x.reads).toHaveLength(4);
  });

  it('the status of a 429 survives the real LinkedIn reader', async () => {
    const page = {
      goto: async () => ({ status: () => 429 }), url: () => 'https://www.linkedin.com/jobs/view/1', $: async () => null, close: async () => undefined,
      innerText: async () => 'slow down', evaluate: async () => 0,
    };
    const lane = eagerLane();
    const browser = new LinkedinBrowser({ home: f.home, lane, userAgent: async () => 'UA', launch: (async () => ({ newPage: async () => page, cookies: async () => [], on: () => undefined, close: async () => undefined })) as never });
    const a = mk(li()); const b = mk(li());
    const x = sys({ lane, reader: new PlaywrightReader({ linkedin: browser }) });
    await run(x, a, b);
    expect(check(a)).toEqual({ result: 'blocked', why: 'Error', status: 429 });
    expect(check(b)).toEqual({ result: 'blocked' });
    expect(last()!.restUntil).toBeDefined();
    await browser.close();
  });
});

describe('the lane', () => {
  it('a queued pipeline read starts after at most one check', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li());
    const lane = eagerLane();
    const order: string[] = [];
    let release!: () => void;
    const idle: Handler = () => new Promise(() => undefined);
    const handler: Handler = () => { order.push('pipeline'); return new Promise((r) => (release = () => r({ output: post('P'), model: 'fake' }))); };
    const pipe = new PipelineService(f.handle, { read: handler, screen: idle, research: idle, score: idle, round: idle, match: idle, posts: idle }, defaultClassify, lane);
    const h = held();
    const name = (url: string) => `check ${[a, b, c].indexOf(f.handle.db.select().from(jobs).where(eq(jobs.url, url)).get()!.id) + 1}`;
    const reader: PageReader = {
      read: (url, signal) => lane.withNavigation(async (markStart) => {
        markStart();
        order.push(name(url));
        return url === row(a).url ? h.answer() : { text: OPEN };
      }, signal),
    };
    const x = sys({ lane, reader, queued: () => pipe.linkedinReadQueued() });
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { pipe.tick(); await sleep(ms); if (order.includes('pipeline')) release(); };
    pipe.start();
    onTestFinished(() => pipe.stop());
    const p = run(x, a, b, c);
    await flush();
    const waiting = f.svc.create([li()], false).created[0].id;
    pipe.enqueue(waiting, 'read');
    await flush();
    expect(order).toEqual(['check 1']);
    h.release(OPEN);
    await p;
    expect(order).toEqual(['check 1', 'pipeline', 'check 2', 'check 3']);
  });

  it('a paused AI does not hold the check back with a queued read', async () => {
    const a = mk(li());
    const lane = new LinkedinLane(() => 0);
    const pipe = new PipelineService(f.handle, {} as never, defaultClassify, lane);
    const waiting = f.svc.create([li()], false).created[0].id;
    pipe.pauseAi('ai_auth', 'x');
    pipe.enqueue(waiting, 'read');
    const x = sys({ lane, queued: () => pipe.linkedinReadQueued() });
    await run(x, a);
    expect([x.sleeps.length, check(a)!.result]).toEqual([0, 'open']);
  });

  it('a lane held for over 15 minutes ends LinkedIn, nothing written for it', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const lane = new LinkedinLane(() => 0);
    lane.hold('other');
    const x = sys({ lane });
    const t0 = f.clock.t;
    await run(x, a, b, c);
    expect(f.clock.t - t0).toBe(15 * 60_000);
    expect(x.sleeps.every((s) => s === 1000)).toBe(true);
    expect(x.reads).toEqual([row(c).url]);
    expect([row(a).checkAt, row(b).checkAt]).toEqual([null, null]);
  });

  it('a clock set back during the wait does not stretch it', async () => {
    const a = mk(li());
    const lane = new LinkedinLane(() => 0);
    lane.hold('other');
    const x = sys({ lane });
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => {
      await sleep(ms);
      if (x.sleeps.length === 1) f.clock.t -= 24 * HOUR;
      if (x.sleeps.length > 1000) off(); // a wait that follows the clock would not end
    };
    await run(x, a);
    expect(x.sleeps.length).toBe(15 * 60);
  });

  it('a lane freed during the wait is taken', async () => {
    const a = mk(li());
    const lane = new LinkedinLane(() => 0);
    const free = lane.hold('other');
    const x = sys({ lane });
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { await sleep(ms); if (x.sleeps.length === 3) free(); };
    await run(x, a);
    expect([x.sleeps.length, check(a)!.result]).toEqual([3, 'open']);
  });

  it.each([
    ['off', () => off()],
    ['destroy', (x: Sys) => x.s.onModuleDestroy()],
  ])('%s during the wait ends the round', async (name, stop) => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const a = mk(li()); const b = mk(li());
    const lane = new LinkedinLane(() => 0);
    lane.hold('other');
    const x = sys({ lane });
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { await sleep(ms); if (x.sleeps.length === 3) stop(x); };
    await run(x, a, b);
    expect([x.sleeps.length, x.reads.length, row(a).checkAt, row(b).checkAt]).toEqual([3, 0, null, null]);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: 'post-check-round', ended: name === 'off' ? 'off' : 'shutdown' }));
  });

  it('destroy wakes the real sleep at once', async () => {
    const a = mk(li());
    const lane = new LinkedinLane(() => 0);
    lane.hold('other');
    const read = vi.fn();
    const s = new PostCheckService(f.handle, f.svc, { linkedinReadQueued: () => false } as never, lane, { read } as never, null, () => f.clock.t);
    s.pollMs = 60_000;
    const error = vi.spyOn(Logger.prototype, 'error');
    const p = s.run([a], 'schedule');
    await flush();
    s.onModuleDestroy();
    await p;
    expect(read).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled(); // a shutdown is not a failure
  });

  it('a job read again while it waited is checked against its new title', async () => {
    const a = mk(li()); const b = mk();
    const lane = new LinkedinLane(() => 0);
    const free = lane.hold('other');
    const x = sys({ lane });
    x.answers.set(a, [OPEN.replace(TITLE, 'Principal Engineer')]);
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { await sleep(ms); seedRun(f, { jobId: a, kind: 'read', state: 'done', output: post('Principal Engineer') }); free(); };
    await run(x, a, b);
    expect(check(a)).toEqual({ result: 'open' });
  });

  it.each([
    ['off', () => off()],
    ['destroy', (x: Sys) => x.s.onModuleDestroy()],
  ])('%s during the gap before the confirming read ends it unread', async (_n, stop) => {
    const a = mk();
    const x = sys({ fetch: fetching({}) });
    x.answers.set(a, [gone()]);
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { await sleep(ms); stop(x); };
    const t0 = f.clock.t;
    await run(x, a);
    expect([x.reads.length, row(a).checkAt, row(a).status]).toEqual([1, null, 'ingested']);
    expect(f.clock.t - t0).toBe(1000); // seen at the first poll, not after the whole gap
  });
});

describe('the round', () => {
  it('a second run while one runs throws at once, and works after', async () => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    const h = held();
    x.answers.set(a, [h.answer, BI_OPEN]);
    const p = run(x, a, b, c);
    expect(() => x.s.run([b], 'user')).toThrow(ConflictException);
    await flush();
    expect(x.reads).toHaveLength(1);
    h.release(BI_OPEN);
    await p;
    await run(x, a);
    expect(x.reads).toHaveLength(4);
  });

  const meanwhile: [string, (id: number) => void][] = [
    ['passed', (id) => f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' })],
    ['archived', (id) => f.svc.patch(id, { archived: true })],
    ['being applied to', (id) => f.handle.db.insert(applyRuns).values({ jobId: id, state: 'running', createdAt: new Date() }).run()],
    ['given another link', (id) => f.handle.db.update(jobs).set({ url: 'https://builtin.com/job/other' }).where(eq(jobs.id, id)).run()],
  ];
  it.each(meanwhile)('a job %s during its read has nothing written and is not moved', async (_n, act) => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    const h = held();
    x.answers.set(a, [h.answer]);
    const p = run(x, a, b, c);
    await flush();
    act(a);
    const before = row(a);
    h.release(BI_CLOSED);
    await p;
    expect(row(a)).toEqual(before);
    expect([check(b), check(c)]).toEqual([{ result: 'open' }, { result: 'open' }]);
    expect(last()!.checked).toBe(2);
  });

  it.each(meanwhile.slice(0, 3))('a job already %s is not read', async (_n, act) => {
    const a = mk(); const b = mk(); const c = mk();
    act(b);
    const x = sys();
    await run(x, a, b, c, 999_999);
    expect(x.reads).toEqual([row(a).url, row(c).url]);
  });

  it('a job passed while an earlier one is read is not read, quietly', async () => {
    const error = vi.spyOn(Logger.prototype, 'error');
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    x.answers.set(a, [() => { f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' }); return Promise.resolve({ text: BI_OPEN }); }]);
    await run(x, a, b, c);
    expect(x.reads).toEqual([row(a).url, row(c).url]);
    expect(error).not.toHaveBeenCalled();
  });

  it.each(meanwhile)('a job %s during the wait for the lane is not read', async (_n, act) => {
    const error = vi.spyOn(Logger.prototype, 'error');
    const a = mk(li());
    const lane = new LinkedinLane(() => 0);
    const free = lane.hold('other');
    const x = sys({ lane });
    const sleep = x.s.sleep;
    x.s.sleep = async (ms) => { await sleep(ms); act(a); free(); };
    await run(x, a);
    expect([x.reads.length, row(a).checkAt]).toEqual([0, null]);
    expect(error).not.toHaveBeenCalled();
  });

  it('a job listed twice is read once', async () => {
    const a = mk();
    const x = sys();
    await run(x, a, a);
    expect(x.reads).toHaveLength(1);
  });

  it('off during a read: nothing written, no job moves, no more reads', async () => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    const h = held();
    x.answers.set(a, [h.answer]);
    const p = run(x, a, b, c);
    await flush();
    off();
    h.release(BI_CLOSED);
    await p;
    expect([row(a).status, row(a).checkAt, x.reads.length, last()]).toEqual(['ingested', null, 1, null]);
  });

  it('destroy during a read writes nothing, and a second instance goes on with the rest', async () => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    const h = held();
    x.answers.set(b, [h.answer]);
    const p = run(x, a, b, c);
    await flush();
    x.s.onModuleDestroy();
    await p;
    h.release(BI_CLOSED);
    await flush();
    expect([check(a), row(b).status, row(b).checkAt, row(c).checkAt]).toEqual([{ result: 'open' }, 'ingested', null, null]);
    expect(x.reads).toHaveLength(2);
    expect(last()!.checked).toBe(1);
    const y = sys();
    await run(y, b, c);
    expect([check(b), check(c)]).toEqual([{ result: 'open' }, { result: 'open' }]);
  });

  it('one job that fails to save does not stop the others', async () => {
    const a = mk(); const b = mk(); const c = mk();
    const real = f.svc.saveCheck.bind(f.svc);
    vi.spyOn(f.svc, 'saveCheck').mockImplementation((id, ...rest) => { if (id === b) throw new Error('disk'); return real(id, ...rest); });
    const x = sys();
    x.answers.set(b, [BI_CLOSED]);
    await run(x, a, b, c);
    expect([check(a), check(b), check(c), row(b).status]).toEqual([{ result: 'open' }, null, { result: 'open' }, 'ingested']);
    expect(last()!.checked).toBe(2);
  });

  it('a database closed under it does not reject', async () => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    const h = held();
    x.answers.set(a, [h.answer]);
    const p = run(x, a, b, c);
    await flush();
    f.handle.close();
    h.release(BI_OPEN);
    await expect(p).resolves.toBeUndefined();
    expect(x.reads).toHaveLength(1);
  });

  it('writes the job and the round line together or not at all', async () => {
    const a = mk();
    f.handle.db.run(sql`create trigger no_last before update of last_check_json on profile begin select raise(abort, 'no'); end`);
    await run(sys(), a);
    expect(row(a).checkAt).toBeNull();
  });

  it('the round line counts what was looked at, closed, and whether every read failed', async () => {
    const a = mk(); const b = mk(); const c = mk(); const d = mk();
    const x = sys();
    x.answers.set(a, [BI_CLOSED]);
    x.answers.set(c, [new ReaderError('site_blocked', { status: 403 })]);
    x.answers.set(d, [new ReaderError('too_little_text')]);
    await run(x, a, b, c, d);
    expect(last()).toEqual({ at: new Date(f.clock.t).toISOString(), checked: 2, closed: 1, failed: false });
  });

  it('failed when every read errored, not when one did not', async () => {
    const a = mk(); const b = mk();
    const x = sys();
    x.answers.set(a, [new Error('x')]);
    x.answers.set(b, [new Error('y')]);
    await run(x, a, b);
    expect(last()).toMatchObject({ checked: 0, failed: true });
    x.answers.set(b, [BI_OPEN]);
    await run(x, a, b);
    expect(last()).toMatchObject({ checked: 1, failed: false });
  });

  /** The user passes on the job while it is being read, so its result is not saved. */
  const passedWhileRead = (id: number, then: Error | string) => () => {
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    return then instanceof Error ? Promise.reject(then) : Promise.resolve({ text: then });
  };

  it('a read that answered but was not saved means the round did not fail', async () => {
    const a = mk(); const b = mk();
    const x = sys();
    x.answers.set(a, [new Error('x')]);
    x.answers.set(b, [passedWhileRead(b, BI_OPEN)]);
    await run(x, a, b);
    expect(last()).toMatchObject({ checked: 0, failed: false });
  });

  it('a round whose only reads errored and were not saved still says it failed', async () => {
    const a = mk(); const b = mk();
    const x = sys();
    x.answers.set(a, [passedWhileRead(a, new Error('x'))]);
    x.answers.set(b, [passedWhileRead(b, new Error('y'))]);
    await run(x, a, b);
    expect(last()).toMatchObject({ checked: 0, closed: 0, failed: true });
  });

  it('a confirming read that errors is that job\'s result', async () => {
    const a = mk(); const b = mk();
    const x = sys();
    x.answers.set(a, [gone(), new Error('x')]);
    x.answers.set(b, [new Error('y')]);
    await run(x, a, b);
    expect(last()).toMatchObject({ failed: true });
  });

  it.each([
    ['off', () => off()],
    ['destroy', (x: Sys) => x.s.onModuleDestroy()],
  ])('%s leaves the line as the last save wrote it', async (_n, stop) => {
    const a = mk(); const b = mk(); const c = mk();
    const x = sys();
    const at = new Date(f.clock.t).toISOString();
    x.answers.set(b, [() => { f.clock.t += 1000; stop(x); return Promise.resolve({ text: BI_OPEN }); }]);
    await run(x, a, b, c);
    expect(last()!.at).toBe(at);
  });

  it('a round that reads nothing leaves the last line', async () => {
    const a = mk();
    await run(sys(), a);
    const before = last();
    f.clock.t += HOUR;
    await run(sys(), 999_999);
    off();
    await run(sys(), a);
    expect(last()).toEqual(before);
  });

  it('logs the host, never the link', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(Logger.prototype, m).mockImplementation((x: unknown) => void lines.push(JSON.stringify(x)));
    const a = mk('https://builtin.com/job/secret-slug?token=abc'); const b = mk();
    const x = sys();
    x.answers.set(b, [new Error('at https://builtin.com/job/secret-slug')]);
    await run(x, a, b);
    expect(lines.join()).not.toMatch(/secret-slug|token=|https?:/);
    const perJob = lines.map((l) => JSON.parse(l)).filter((l) => l.event === 'post-check-job');
    expect(perJob).toEqual([
      expect.objectContaining({ round: 1, jobId: a, host: 'builtin.com', result: 'open' }),
      expect.objectContaining({ round: 1, jobId: b, host: 'builtin.com', result: 'error', why: 'Error' }),
    ]);
    expect(lines.map((l) => JSON.parse(l)).find((l) => l.event === 'post-check-round')).toEqual({ event: 'post-check-round', round: 1, by: 'user', of: 2, read: 2, checked: 1, closed: 0, unread: 0, ended: 'done' });
  });
});

describe('status', () => {
  it('tells what runs, with the minutes left', async () => {
    const a = mk(); const b = mk(li()); const c = mk(li()); const d = mk(li());
    const x = sys();
    const h = held();
    const h2 = held();
    x.answers.set(a, [h.answer]);
    x.answers.set(b, [h2.answer]);
    expect(x.s.status()).toEqual({ last: null, running: null, blocked: [], eligible: 4 });
    const p = run(x, a, b, c, d);
    await flush();
    expect(x.s.status().running).toEqual({ n: 1, of: 4, minutesLeft: 5 }); // 25 + 3 x 75 = 250 s
    h.release(BI_OPEN);
    await flush();
    expect(x.s.status().running).toEqual({ n: 2, of: 4, minutesLeft: 4 }); // 225 s
    h2.release(OPEN);
    await p;
    expect(x.s.status().running).toBeNull();
    expect(x.s.status().last).toMatchObject({ checked: 4 });
  });

  it('counts only what can still be checked once LinkedIn is signed out, and at least one minute', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li());
    const x = sys();
    const h = held();
    x.answers.set(a, [gone(), h.answer]);
    x.answers.set(b, [new ReaderError('linkedin_login')]);
    const seen: unknown[] = [];
    const real = f.svc.saveCheck.bind(f.svc);
    vi.spyOn(f.svc, 'saveCheck').mockImplementation((...args) => { seen.push(x.s.status().running); return real(...args); });
    await run(x, a, b, c);
    expect(seen).toEqual([{ n: 2, of: 2, minutesLeft: 1 }, { n: 2, of: 2, minutesLeft: 1 }, { n: 2, of: 2, minutesLeft: 1 }]);
  });

  it('counts the blocked jobs in To decide by site, most first', () => {
    const set = (id: number, result: string) => f.handle.db.update(jobs).set({ checkJson: JSON.stringify({ result }) }).where(eq(jobs.id, id)).run();
    set(mk('https://www.dice.com/job-detail/1'), 'blocked');
    set(mk(li()), 'blocked'); set(mk(li()), 'blocked'); set(mk(), 'open');
    const moved = mk(li()); set(moved, 'blocked');
    f.svc.setStatus(moved, 'done', 'user', { outcome: 'Abandoned' });
    expect(sys().s.status()).toMatchObject({ blocked: [{ site: 'LinkedIn', n: 2 }, { site: 'Dice', n: 1 }], eligible: 4 });
  });

  it('a last line that is no line is none', () => {
    f.handle.db.update(profile).set({ lastCheckJson: '{"at":1}' }).run();
    expect(sys().s.status().last).toBeNull();
  });
});

/** Scheduled ticks on a clock: `after` hours later, the reads that tick made. */
const tickAfter = async (x: Sys, hours: number) => {
  const before = x.reads.length;
  f.clock.t += hours * HOUR;
  await x.s.tick();
  return x.reads.slice(before);
};
const urls = (...ids: number[]) => ids.map((id) => row(id).url);
/** The round lines logged from here on. */
const roundLines = () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  return () => log.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((l) => l.event === 'post-check-round');
};
const failingSaves = () => vi.spyOn(f.svc, 'saveCheck').mockImplementation(() => { throw new Error('disk'); });

describe('saves that fail', () => {
  it('two in a row end the round, and no scheduled round starts for 6 hours, also after a restart', async () => {
    const a = mk(); const b = mk(); const c = mk(li()); const d = mk(li());
    const lines = roundLines();
    failingSaves();
    const x = sys();
    expect(await tickAfter(x, 24)).toEqual(urls(a, b));
    expect(lines().at(-1)).toMatchObject({ ended: 'saves', unread: 2 });
    expect(await tickAfter(x, 6 - 1 / 3600)).toEqual([]);
    expect(await tickAfter(x, 1 / 3600)).toEqual(urls(a, b));
    const y = sys();
    expect(await tickAfter(y, 1)).toEqual(urls(a, b));
    expect(await tickAfter(y, 1)).toEqual([]);
    expect(urls(c, d)).not.toContain(x.reads[0]);
  });

  it('failures with a save between them do not end it, nor hold the next round back', async () => {
    const a = mk(); const b = mk(li()); const c = mk(); const d = mk(li());
    const real = f.svc.saveCheck.bind(f.svc);
    vi.spyOn(f.svc, 'saveCheck').mockImplementation((id, ...rest) => { if (id === a || id === b) throw new Error('disk'); return real(id, ...rest); });
    const x = sys();
    expect(await tickAfter(x, 24)).toEqual(urls(a, c, b, d));
    expect(await tickAfter(x, 1)).toEqual(urls(a, b));
  });

  it('a round whose only save failed holds the next one back too', async () => {
    const a = mk();
    failingSaves();
    const x = sys();
    expect(await tickAfter(x, 24)).toEqual(urls(a));
    expect(await tickAfter(x, 1)).toEqual([]);
  });

  it('LinkedIn rests after a block that nothing could store, and the next line that is stored says so', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    f.handle.db.run(sql`create trigger no_last before update of last_check_json on profile begin select raise(abort, 'no'); end`);
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    await run(x, a);
    const until = new Date(f.clock.t + 6 * HOUR).toISOString();
    expect([last(), x.reads.length]).toEqual([null, 1]);
    f.clock.t += HOUR;
    const now = x.s.checkNow();
    expect(now.started).toBe(1);
    await now.round;
    await run(x, b);
    expect(x.reads).toEqual(urls(a, c));
    f.handle.db.run(sql`drop trigger no_last`);
    await run(x, c, b);
    expect(x.reads).toEqual(urls(a, c, c));
    expect(last()!.restUntil).toBe(until);
  });

  it('the remembered rest keeps LinkedIn out of the schedule, other sites go on', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(); const d = mk();
    const real = f.svc.saveCheck.bind(f.svc);
    const save = vi.spyOn(f.svc, 'saveCheck').mockImplementation((id, ...rest) => { if (id === a) throw new Error('disk'); return real(id, ...rest); });
    f.handle.db.run(sql`create trigger no_rest before update of last_check_json on profile when new.last_check_json like '%restUntil%' begin select raise(abort, 'no'); end`);
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    await run(x, c, d, a);
    save.mockRestore();
    f.handle.db.run(sql`drop trigger no_rest`);
    f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t - 30 * HOUR) }).run();
    expect((await tickAfter(x, 1)).sort()).toEqual(urls(c, d).sort());
    expect([row(b).status, x.reads.includes(row(b).url)]).toEqual(['ingested', false]);
  });
});

describe('LinkedIn pages that cannot be judged', () => {
  const short = () => new ReaderError('too_little_text');

  it('three in a row end LinkedIn; the next round, after a restart, takes the others', async () => {
    const ids = [mk(li()), mk(li()), mk(li()), mk(li()), mk(li())];
    const other = mk();
    const lines = roundLines();
    const x = sys();
    for (const id of ids) x.answers.set(id, [short()]);
    expect(await tickAfter(x, 24)).toEqual(urls(other, ...ids.slice(0, 3)));
    expect(lines().at(-1)).toMatchObject({ linkedin: 'unsure', unread: 2 });
    expect(ids.slice(3).map((id) => row(id).checkAt)).toEqual([null, null]);
    const y = sys();
    expect(await tickAfter(y, 1)).toEqual(urls(ids[3], ids[4]));
  });

  it('a page read by its text starts the count again', async () => {
    const ids = [mk(li()), mk(li()), mk(li()), mk(li()), mk(li())];
    const x = sys();
    for (const i of [0, 1, 3, 4]) x.answers.set(ids[i], [short()]);
    await run(x, ...ids);
    expect(x.reads).toHaveLength(5);
  });

  it('a round in which no page gave an answer counts none as checked', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk(li()); const d = mk();
    const x = sys();
    for (const id of [a, b, c, d]) x.answers.set(id, [short()]);
    await run(x, a, b, c, d);
    expect(last()).toMatchObject({ checked: 0, closed: 0, failed: false });
  });
});

describe('many LinkedIn 404s in one round', () => {
  const HELD = { result: 'unsure', why: 'gone-many', status: 404 };
  const status = (...ids: number[]) => ids.map((id) => row(id).status);
  const three = () => [mk(li()), mk(li()), mk(li())];
  const answerGone = (x: Sys, ids: number[]) => ids.forEach((id) => x.answers.set(id, [gone()]));

  it('with no LinkedIn page read, move nothing but the other site\'s job, and are read again only at their next time', async () => {
    const ids = three(); const other = mk();
    const x = sys();
    answerGone(x, [...ids, other]);
    await tickAfter(x, 24);
    expect([status(...ids), status(other)]).toEqual([['ingested', 'ingested', 'ingested'], ['done']]);
    expect(ids.map(check)).toEqual([HELD, HELD, HELD]);
    expect(last()).toMatchObject({ checked: 1, closed: 1 });
    const y = sys();
    answerGone(y, ids);
    expect(await tickAfter(y, 1)).toEqual([]);
    expect(await tickAfter(y, 23)).toHaveLength(6);
    expect(status(...ids)).toEqual(['ingested', 'ingested', 'ingested']);
  });

  it('two or fewer move', async () => {
    const a = mk(li()); const b = mk(li()); const other = mk();
    const x = sys();
    answerGone(x, [a, b]);
    await run(x, a, b, other);
    expect(status(a, b, other)).toEqual(['done', 'done', 'ingested']);
    expect(last()).toMatchObject({ checked: 3, closed: 2 });
  });

  it.each([['open', OPEN, 'ingested'], ['closed', CLOSED, 'done']])('all move when another LinkedIn page was read %s by its text, only once LinkedIn is over', async (_n, text, then) => {
    const ids = three(); const read = mk(li()); const other = mk();
    const x = sys();
    answerGone(x, ids);
    let during: string[] = [];
    x.answers.set(read, [() => { during = status(...ids); return Promise.resolve({ text }); }]);
    await run(x, ...ids, read, other);
    expect(during).toEqual(['ingested', 'ingested', 'ingested']);
    expect(status(...ids, read)).toEqual(['done', 'done', 'done', then]);
  });

  it('a LinkedIn page that could not be judged is not a page read', async () => {
    const ids = three(); const blank = mk(li()); const other = mk();
    const x = sys();
    answerGone(x, ids);
    x.answers.set(blank, [new ReaderError('too_little_text')]);
    await run(x, ...ids, blank, other);
    expect(status(...ids)).toEqual(['ingested', 'ingested', 'ingested']);
  });

  it('a 404 whose second read never came counts too', async () => {
    const ids = three();
    const x = sys();
    answerGone(x, ids.slice(0, 2));
    x.answers.set(ids[2], [gone(), new PlainReadError('HTTP 429', 429)]);
    await run(x, ...ids);
    expect(status(...ids)).toEqual(['ingested', 'ingested', 'ingested']);
    expect(ids.slice(0, 2).map(check)).toEqual([HELD, HELD]);
  });

  it.each<[string, (id: number) => void]>([
    ['passed', (id) => f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' })],
    ['being applied to', (id) => f.handle.db.insert(applyRuns).values({ jobId: id, state: 'running', createdAt: new Date() }).run()],
    ['given another link', (id) => f.handle.db.update(jobs).set({ url: 'https://www.linkedin.com/jobs/view/999999' }).where(eq(jobs.id, id)).run()],
  ])('a held job %s before LinkedIn is over is left as it is', async (_n, act) => {
    const a = mk(li()); const b = mk(li()); const other = mk();
    const x = sys();
    answerGone(x, [a]);
    let before: unknown;
    x.answers.set(b, [() => { act(a); before = row(a); return Promise.resolve({ text: OPEN }); }]);
    await run(x, a, b, other);
    expect(row(a)).toEqual(before);
    expect(check(b)).toEqual({ result: 'open' });
  });

  it('off before LinkedIn is over: a held job does not move', async () => {
    const a = mk(li()); const b = mk(li()); const other = mk();
    const x = sys();
    answerGone(x, [a]);
    x.answers.set(b, [() => { off(); return Promise.resolve({ text: OPEN }); }]);
    await run(x, a, b, other);
    expect([row(a).status, row(a).checkAt]).toEqual(['ingested', null]);
  });

  it('a shutdown before LinkedIn is over stores nothing for a held job, and the next start reads it again', async () => {
    const ids = three(); const other = mk();
    const x = sys();
    answerGone(x, ids.slice(0, 2));
    x.answers.set(ids[2], [gone(), () => { x.s.onModuleDestroy(); return Promise.resolve({ text: OPEN }); }]);
    await run(x, ...ids, other);
    expect([status(...ids), ids.map((id) => row(id).checkAt)]).toEqual([['ingested', 'ingested', 'ingested'], [null, null, null]]);
    const y = sys();
    answerGone(y, ids);
    await tickAfter(y, 24);
    expect(ids.map(check)).toEqual([HELD, HELD, HELD]);
  });

  it('saves that fail at the end stop after two and hold the next round back', async () => {
    const ids = three();
    const x = sys();
    answerGone(x, ids);
    const save = failingSaves();
    await tickAfter(x, 24);
    expect(save).toHaveBeenCalledTimes(2);
    expect(await tickAfter(x, 1)).toEqual([]);
  });
});

describe('LinkedIn 404s held before', () => {
  const HELD: JobCheck = { result: 'unsure', why: 'gone-many', status: 404 };
  const stored = (id: number, c: JobCheck, hoursAgo: number) => f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t - hoursAgo * HOUR), checkJson: JSON.stringify(c) }).where(eq(jobs.id, id)).run();
  const three = () => [mk(li()), mk(li()), mk(li())];
  const status = (ids: number[]) => ids.map((id) => row(id).status);
  const hourly = async (x: Sys, hours: number) => { for (let h = 0; h <= hours; h++) await tickAfter(x, h ? 1 : 0); };
  /** Hourly for three days, the third the same as the second: what each tick read, and what is stored of each job and how long ago. The
   * clock and that are all a round goes by, so every later day is that day again. */
  const forGood = async (x: Sys) => {
    const days: unknown[] = [];
    for (let d = 0; d < 3; d++) {
      const reads: string[][] = [];
      for (let h = 0; h < 24; h++) reads.push(await tickAfter(x, d || h ? 1 : 0));
      const stored = f.handle.db.select().from(jobs).all().map((j) => [j.id, j.status, j.checkJson, f.clock.t - j.checkAt!.getTime()]);
      days.push({ reads, stored });
    }
    expect(days[2]).toEqual(days[1]);
  };

  it('removed posts and live ones due 5 h apart all settle within two days', async () => {
    const removed = three();
    const live = [mk(li()), mk(li()), mk(li()), mk(li()), mk(li()), mk(li())];
    for (const id of removed) stored(id, { result: 'open' }, 24);
    for (const id of live) stored(id, { result: 'open' }, 19);
    const x = sys();
    for (const id of removed) x.answers.set(id, [gone()]);
    await hourly(x, 48);
    expect(status(removed)).toEqual(['done', 'done', 'done']);
    expect(live.map(check)).toEqual(live.map(() => ({ result: 'open' })));
  });

  it('posts that all answer 404 are never moved, whatever other sites read', async () => {
    const early = three(); const other = mk();
    const late = [mk(li()), mk(li()), mk(li())];
    for (const id of early) stored(id, { result: 'open' }, 24);
    for (const id of [...late, other]) stored(id, { result: 'open' }, 19);
    // The late ones were last read by their text before the early ones first answered 404.
    const x = sys();
    for (const id of [...early, ...late]) x.answers.set(id, [gone()]);
    await forGood(x);
    expect(status([...early, ...late])).toEqual(Array(6).fill('ingested'));
    expect([...early, ...late].map(check)).toEqual(Array(6).fill(HELD));
  });

  it.each<[string, () => string, JobCheck, number, string]>([
    ['a LinkedIn post read open', li, { result: 'open' }, 19, 'done'],
    ['a LinkedIn post read closed by its text', li, { result: 'closed' }, 1, 'done'],
    ['one read before their 404, within the interval', li, { result: 'open' }, 21, 'ingested'],
    ['one read in the same instant as their 404', li, { result: 'open' }, 20, 'ingested'],
    ['one stored by a clock that ran ahead', li, { result: 'open' }, -1, 'ingested'],
    ['a LinkedIn post closed by a 404', li, { result: 'closed', status: 404 }, 1, 'ingested'],
    ['a LinkedIn page that could not be judged', li, { result: 'unsure', why: 'no-apply' }, 1, 'ingested'],
    ['another site\'s post read open', bi, { result: 'open' }, 1, 'ingested'],
  ])('held posts beside %s', async (_n, url, c, hoursAgo, then) => {
    const ids = three(); const witness = mk(url());
    for (const id of ids) stored(id, HELD, 20);
    stored(witness, c, hoursAgo);
    const x = sys();
    for (const id of ids) x.answers.set(id, [gone()]);
    await run(x, ...ids);
    expect(status(ids)).toEqual([then, then, then]);
  });

  it('Check now over an hour after a round of 404s moves none, though a page was read just before them', async () => {
    const witness = mk(li()); const ids = Array.from({ length: 19 }, () => mk(li()));
    stored(witness, { result: 'open' }, 1);
    for (const id of ids) stored(id, { result: 'open' }, 24);
    const x = sys();
    for (const id of [witness, ...ids]) x.answers.set(id, [gone()]);
    await tickAfter(x, 0);
    expect(ids.map(check)).toEqual(ids.map(() => HELD));
    f.clock.t += 2 * HOUR;
    const again = x.s.checkNow();
    expect(again.started).toBe(20);
    await again.round;
    expect(status([witness, ...ids])).toEqual(Array(20).fill('ingested'));
  });

  it('posts read over a day that then all answer 404 are never moved', async () => {
    const ids = Array.from({ length: 20 }, () => mk(li()));
    ids.forEach((id, i) => stored(id, { result: 'open' }, 23.5 - i * 1.2));
    const x = sys();
    for (const id of ids) x.answers.set(id, [gone()]);
    await forGood(x);
    expect(status(ids)).toEqual(Array(20).fill('ingested'));
  });

  it('a first 404 is not believed for another round\'s page', async () => {
    const ids = three(); const witness = mk(li());
    stored(witness, { result: 'open' }, 1);
    const x = sys();
    for (const id of ids) x.answers.set(id, [gone()]);
    await run(x, ...ids);
    expect(ids.map(check)).toEqual([HELD, HELD, HELD]);
  });
});

describe('a page read on a site without a rule', () => {
  it('counts as checked', async () => {
    const a = mk(`https://x.com/j/${++n}`); const b = mk(`https://www.dice.com/job/${++n}`); const c = mk();
    const x = sys();
    x.answers.set(c, [new ReaderError('too_little_text')]);
    await run(x, a, b, c);
    expect(last()).toMatchObject({ checked: 2, closed: 0 });
  });
});

describe('why a post was not checked', () => {
  const jobLines = () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    return () => log.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((l) => l.event === 'post-check-job');
  };

  it('logs a plain failure\'s own words, and no other error\'s', async () => {
    const a = mk(); const b = mk(li()); const c = mk();
    const lines = jobLines();
    const x = sys();
    x.answers.set(a, [new PlainReadError("Couldn't open that link: the connection to the site was cut.")]);
    x.answers.set(b, [new PlainReadError('HTTP 500 from www.linkedin.com', 500)]);
    x.answers.set(c, [new Error('page text https://builtin.com/secret')]);
    await run(x, a, b, c);
    expect(lines().map((l) => l.said)).toEqual(["Couldn't open that link: the connection to the site was cut.", undefined, 'HTTP 500 from www.linkedin.com']);
  });

  it.each([
    ['errors', (x: Sys, a: number, b: number) => { x.answers.set(a, [new Error('1')]); x.answers.set(b, [new Error('2')]); }, 1],
    ['lane-busy', () => undefined, 3],
  ])('LinkedIn ended by %s says so, with the jobs left unread', async (why, arrange, unread) => {
    const a = mk(li()); const b = mk(li()); const c = mk(li()); const d = mk();
    const lane = new LinkedinLane(() => 0);
    if (why === 'lane-busy') lane.hold('other');
    const lines = roundLines();
    const x = sys({ lane });
    arrange(x, a, b);
    await run(x, a, b, c, d);
    expect(lines().at(-1)).toMatchObject({ linkedin: why, unread });
  });

  it('a resting LinkedIn says so', async () => {
    const a = mk(li()); const b = mk(li()); const c = mk();
    const x = sys();
    x.answers.set(a, [new PlainReadError('HTTP 429', 429)]);
    await run(x, a);
    const lines = roundLines();
    await run(x, b, c);
    expect(lines().at(-1)).toMatchObject({ linkedin: 'resting', unread: 1 });
  });
});
