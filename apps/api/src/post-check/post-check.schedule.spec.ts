import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobCheck } from '@jh/shared';
import { openDb } from '../db/db';
import { jobs, profile } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { PlainReadError, type PageReader } from '../reader/page-reader';
import { dueJobs, PostCheckService } from './post-check.service';

const HOUR = 3_600_000;
const NOW = 1_000 * HOUR;
const LI = 'https://www.linkedin.com/jobs/view/1';
const BI = 'https://builtin.com/job/1';

type J = Parameters<typeof dueJobs>[0][number];
/** A job last read `ago` hours back. */
const job = (id: number, ago: number, check: JobCheck | null = { result: 'open' }, url = BI): J => ({ id, url, base: NOW - ago * HOUR, check });
/** A process that has had a round, long enough ago for another. */
const due = (list: J[], o: Partial<Parameters<typeof dueJobs>[1]> = {}) => dueJobs(list, { every: 24, now: NOW, lastStart: NOW - HOUR, loginOk: true, loginAt: null, restUntil: null, ...o });
const err = (tries: number): JobCheck => ({ result: 'error', tries });

describe('dueJobs', () => {
  it('a job is due one interval after its base, never read ones too', () => {
    expect(due([job(1, 24), job(2, 24, null)])).toEqual([1, 2]);
    expect(due([job(1, 23.9), job(2, 23.9, null)])).toEqual([]);
  });

  it.each([
    ['one error: an eighth of the interval', 24, 1, 3],
    ['one error: never under an hour', 4, 1, 1],
    ['one error, weekly', 168, 1, 21],
    ['the second in a row: the full interval', 24, 2, 24],
  ])('%s', (_n, every, tries, wait) => {
    expect(due([job(1, wait, err(tries))], { every })).toEqual([1]);
    expect(due([job(1, wait - 0.01, err(tries))], { every })).toEqual([]);
  });

  it.each<[string, Partial<Parameters<typeof dueJobs>[1]>, number[]]>([
    ['signed in after the check', { loginOk: true, loginAt: NOW - HOUR }, [1]],
    ['signed in before the check', { loginOk: true, loginAt: NOW - 100 * HOUR }, []],
    ['a later login that is not ok', { loginOk: false, loginAt: NOW - HOUR }, []],
    ['never signed in', { loginOk: true, loginAt: null }, []],
  ])('signed_out, however old: %s', (_n, o, want) => {
    expect(due([job(1, 50, { result: 'signed_out' }, LI)], o)).toEqual(want);
  });

  it('a round starts no sooner than an hour after the last one', () => {
    expect(due([job(1, 25)], { lastStart: NOW - HOUR + 1 })).toEqual([]);
    expect(due([job(1, 25)], { lastStart: NOW - HOUR })).toEqual([1]);
  });

  it('a login turned ok since the last start skips the hour, once', () => {
    const list = [job(1, 5, { result: 'signed_out' }, LI)];
    const o = { lastStart: NOW - 60_000, loginAt: NOW - 1000 };
    expect(due(list, o)).toEqual([1]);
    expect(due(list, { ...o, loginOk: false })).toEqual([]);
    expect(due(list, { ...o, lastStart: NOW - 500 })).toEqual([]);
  });

  it('with one job due, takes those due within an eighth of the interval, but no errors', () => {
    const list = [job(1, 25), job(2, 21), job(3, 20.9), job(4, 22, err(2)), job(5, 2, err(1)), job(6, 22, { result: 'signed_out' }, LI)];
    expect(due(list)).toEqual([1, 2]);
    expect(due([job(2, 21), job(3, 20.9)])).toEqual([]);
  });

  it('a retry alone pulls nothing along; a second error is due the normal way', () => {
    expect(due([job(1, 3, err(1)), job(2, 22)])).toEqual([1]);
    expect(due([job(1, 24, err(2)), job(2, 22)])).toEqual([1, 2]);
  });

  it('the first round of a process starts for jobs due within an eighth of the interval, but no errors', () => {
    const first = { lastStart: null };
    expect(due([job(2, 21), job(3, 20.9)], first)).toEqual([2]);
    expect(due([job(1, 23.9), job(2, 23.9, null)], first)).toEqual([1, 2]);
    expect(due([job(1, 20.9), job(4, 22, err(2)), job(5, 2, err(1)), job(6, 22, { result: 'signed_out' }, LI)], first)).toEqual([]);
    expect(due([job(1, 3, err(1)), job(2, 22)], first)).toEqual([2, 1]);
  });

  it('a resting LinkedIn is neither taken nor pulled, and alone starts nothing', () => {
    const list = [job(1, 30, null, LI), job(2, 25), job(3, 22, null, LI)];
    expect(due(list, { restUntil: NOW + 1 })).toEqual([2]);
    expect(due([job(1, 30, null, LI)], { restUntil: NOW + 1 })).toEqual([]);
    expect(due(list, { restUntil: NOW })).toEqual([1, 2, 3]);
  });

  it('a time later than now, from a clock that ran ahead, silences nothing', () => {
    expect(due([job(1, -50)])).toEqual([1]);
    expect(due([job(1, -50, err(1))])).toEqual([1]);
    expect(due([job(1, -50, { result: 'signed_out' }, LI)], { loginAt: NOW - HOUR })).toEqual([1]);
    expect(due([job(1, -50, { result: 'signed_out' }, LI)], { loginAt: NOW - HOUR, loginOk: false })).toEqual([]);
    expect(due([job(1, 25)], { lastStart: NOW + 5 * HOUR })).toEqual([1]);
  });

  it('a sign-in dated later than now does not skip the hour', () => {
    expect(due([job(1, 25)], { lastStart: NOW - 60_000, loginAt: NOW + HOUR })).toEqual([]);
  });

  it('a rest more than 6 h ahead counts as over', () => {
    const list = [job(1, 30, null, LI)];
    expect(due(list, { restUntil: NOW + 6 * HOUR })).toEqual([]);
    expect(due(list, { restUntil: NOW + 6 * HOUR + 1 })).toEqual([1]);
  });

  it('oldest base first', () => {
    expect(due([job(1, 25), job(2, 40), job(3, 22)])).toEqual([2, 1, 3]);
  });
});

let f: Fixture;
const made: PostCheckService[] = [];
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => { vi.useRealTimers(); made.splice(0).forEach((s) => void s.onModuleDestroy()); vi.restoreAllMocks(); f.cleanup(); });

const TITLE = 'Staff Engineer';
const post = { companyName: 'Acme', positionTitle: TITLE, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [] };
let n = 0;
const bi = () => `https://builtin.com/job/${++n}`;
const li = () => `https://www.linkedin.com/jobs/view/${++n}`;
function mk(url = bi()): number {
  const id = f.svc.create([url], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
  f.svc.markIngested(id);
  return id;
}
const row = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const set = (v: Partial<typeof profile.$inferInsert>) => f.handle.db.update(profile).set(v).run();
const later = (hours: number) => { f.clock.t += hours * HOUR; };

function sys(handle = f.handle, svc = f.svc, answer: (url: string) => Promise<{ text: string }> = async () => ({ text: `${TITLE}\nApply\nAbout the job` })) {
  const reads: string[] = [];
  const reader: PageReader = { read: (url) => (reads.push(url), answer(url)) };
  const s = new PostCheckService(handle, svc, { linkedinReadQueued: () => false } as unknown as PipelineService, new LinkedinLane(() => 0), reader, null, () => f.clock.t);
  s.sleep = async (ms) => { f.clock.t += ms; };
  made.push(s);
  return { s, reads };
}

describe('the tick', () => {
  it('reads what is due, then waits for the next interval', async () => {
    const a = mk();
    const x = sys();
    await x.s.tick();
    expect(x.reads).toEqual([]);
    later(24);
    await x.s.tick();
    later(23);
    await x.s.tick();
    expect(x.reads).toEqual([row(a).url]);
    later(1);
    await x.s.tick();
    expect(x.reads).toHaveLength(2);
  });

  it('nothing while off; off for a week, then on: every eligible job once, not more', async () => {
    const ids = [mk(), mk(li()), mk()];
    set({ closedEveryHours: null });
    const x = sys();
    later(7 * 24);
    expect(x.s.tick()).toBeUndefined(); // no round, so none that would count for the hour
    expect(x.reads).toEqual([]);
    set({ closedEveryHours: 24 });
    for (let i = 0; i < 180; i++) { await x.s.tick(); f.clock.t += 60_000; }
    expect([...x.reads].sort()).toEqual(ids.map((id) => row(id).url).sort());
  });

  it('nothing while a round runs', async () => {
    mk();
    let release!: (v: { text: string }) => void;
    const x = sys(f.handle, f.svc, () => new Promise((r) => (release = r)));
    later(24);
    const first = x.s.tick();
    later(48);
    const error = vi.spyOn(Logger.prototype, 'error');
    expect(x.s.tick()).toBeUndefined();
    expect([x.reads.length, error.mock.calls.length]).toEqual([1, 0]);
    release({ text: TITLE });
    await first;
  });

  it('remembers the last start for the hour, and a sign-in since then skips it', async () => {
    const a = mk(li());
    const x = sys();
    later(24);
    await x.s.tick();
    f.handle.db.update(jobs).set({ checkJson: '{"result":"signed_out"}' }).where(eq(jobs.id, a)).run();
    const b = mk();
    f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t - 30 * HOUR) }).where(eq(jobs.id, b)).run();
    f.clock.t += 60_000;
    await x.s.tick();
    expect(x.reads).toHaveLength(1);
    set({ linkedinLogin: 'ok', linkedinLoginAt: new Date(f.clock.t) });
    await x.s.tick();
    expect(x.reads).toHaveLength(3);
  });

  it('Check now starts the hour for the schedule too', async () => {
    mk();
    const x = sys();
    await x.s.checkNow().round;
    const b = mk();
    f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t - 30 * HOUR) }).where(eq(jobs.id, b)).run();
    f.clock.t += 60_000;
    await x.s.tick();
    expect(x.reads).toHaveLength(1);
    later(1);
    await x.s.tick();
    expect(x.reads).toEqual([x.reads[0], row(b).url]);
  });

  it('a stored LinkedIn rest keeps LinkedIn out', async () => {
    mk(li());
    set({ lastCheckJson: JSON.stringify({ at: 'x', checked: 0, closed: 0, failed: false, restUntil: new Date(f.clock.t + 30 * HOUR).toISOString() }) });
    const x = sys();
    later(24);
    expect(x.s.tick()).toBeUndefined();
    later(6);
    await x.s.tick();
    expect(x.reads).toHaveLength(1);
  });

  it('a failing tick is logged, not thrown', () => {
    const x = sys();
    vi.spyOn(f.svc, 'checkable').mockImplementation(() => { throw new Error('disk'); });
    expect(() => x.s.tick()).not.toThrow();
  });

  it('start ticks every 60 s; destroy stops it', async () => {
    vi.useFakeTimers();
    const x = sys();
    const tick = vi.spyOn(x.s, 'tick').mockImplementation(() => undefined);
    x.s.start();
    x.s.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(2);
    await x.s.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it('destroy resolves only after the running round has ended', async () => {
    mk();
    const x = sys(f.handle, f.svc, () => new Promise(() => undefined));
    later(24);
    let ended = false;
    void x.s.tick()!.then(() => (ended = true));
    await x.s.onModuleDestroy();
    expect(ended).toBe(true);
  });

  it('after destroy nothing starts', async () => {
    mk();
    const x = sys();
    later(24);
    await x.s.onModuleDestroy();
    expect(x.s.tick()).toBeUndefined();
    expect(x.reads).toEqual([]);
  });
});

describe('Check now', () => {
  it('reads every eligible job, due or not', async () => {
    const a = mk(); const b = mk(li());
    const x = sys();
    later(1);
    const got = x.s.checkNow();
    expect(got.started).toBe(2);
    await got.round;
    expect(x.reads).toEqual([row(a).url, row(b).url]);
  });

  it('leaves out a LinkedIn job read under an hour ago, not other sites', async () => {
    const a = mk(); mk(li());
    const x = sys();
    later(1);
    await x.s.checkNow().round;
    f.clock.t += HOUR - 1;
    const again = x.s.checkNow();
    expect(again.started).toBe(1);
    await again.round;
    expect(x.reads.slice(2)).toEqual([row(a).url]);
    f.clock.t += 1;
    await x.s.checkNow().round;
    expect(x.reads.slice(3)).toHaveLength(2);
  });

  const reread = (id: number) => seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post });
  const checkedAt = (id: number, hours: number) => f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t + hours * HOUR), checkJson: '{"result":"open"}' }).where(eq(jobs.id, id)).run();

  it.each<[string, (id: number) => void, number]>([
    ['the pipeline read it just now', () => undefined, 0],
    ['checked long ago, read again just now', (id) => { later(5); checkedAt(id, -4); reread(id); }, 0],
    ['read long ago, checked just now', (id) => { later(5); checkedAt(id, 0); }, 0],
    ['neither for an hour', (id) => { later(5); checkedAt(id, -1); }, 1],
    ['a check dated ahead of now is not recent', (id) => { later(5); checkedAt(id, 3); }, 1],
    ['a read dated ahead of now is not recent', () => { f.clock.t -= 3 * HOUR; }, 1],
    ['signed out a moment ago: it was never read', (id) => { f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t), checkJson: '{"result":"signed_out"}' }).where(eq(jobs.id, id)).run(); }, 1],
  ])('the hour for a LinkedIn job: %s', (_n, arrange, want) => {
    arrange(mk(li()));
    expect(sys().s.checkNow().started).toBe(want);
  });

  it('a signed out LinkedIn job is taken with the login expired too, but not while LinkedIn rests', () => {
    const a = mk(li());
    f.handle.db.update(jobs).set({ checkAt: new Date(f.clock.t), checkJson: '{"result":"signed_out"}' }).where(eq(jobs.id, a)).run();
    set({ linkedinLogin: 'expired', lastCheckJson: JSON.stringify({ at: 'x', checked: 0, closed: 0, failed: false, restUntil: new Date(f.clock.t + HOUR).toISOString() }) });
    expect(sys().s.checkNow().started).toBe(0);
    set({ lastCheckJson: null });
    expect(sys().s.checkNow().started).toBe(1);
  });

  const ahead = () => set({ lastCheckJson: JSON.stringify({ at: 'x', checked: 0, closed: 0, failed: false, restUntil: new Date(f.clock.t + 7 * HOUR).toISOString() }) });

  it('a stored rest more than 6 h ahead is over for the tick and the round, and is not carried on', async () => {
    mk(li());
    later(24);
    ahead();
    const x = sys();
    await x.s.tick();
    expect(x.reads).toHaveLength(1);
    expect(x.s.status().last!.restUntil).toBeUndefined();
  });

  it('a stored rest more than 6 h ahead is over for Check now', async () => {
    mk(li());
    later(2);
    ahead();
    const x = sys();
    const got = x.s.checkNow();
    expect(got.started).toBe(1);
    await got.round;
    expect(x.reads).toHaveLength(1);
  });

  it('400 when off', () => {
    set({ closedEveryHours: null });
    expect(() => sys().s.checkNow()).toThrow(new BadRequestException('Turn the check on first.'));
  });

  it('409 while a round runs, even with nothing to read', async () => {
    const x = sys(f.handle, f.svc, () => new Promise(() => undefined));
    mk();
    later(1);
    void x.s.checkNow().round;
    f.handle.db.update(jobs).set({ archivedAt: new Date() }).run();
    expect(() => x.s.checkNow()).toThrow(ConflictException);
  });

  it.each([
    ['no eligible job', () => undefined],
    ['only a resting LinkedIn job', () => {
      mk(li());
      set({ lastCheckJson: JSON.stringify({ at: '2026-01-01T00:00:00.000Z', checked: 1, closed: 0, failed: false, restUntil: new Date(f.clock.t + HOUR).toISOString() }) });
    }],
  ])('%s: no round, and the last check line stays', (_n, arrange) => {
    arrange();
    const x = sys();
    const before = x.s.status().last;
    expect(x.s.checkNow()).toEqual({ started: 0 });
    expect([x.s.status().running, x.s.status().last]).toEqual([null, before]);
  });
});

describe('a restart mid-round', () => {
  it('keeps what was checked and goes on with the rest', async () => {
    const ids = [mk(), mk(), mk(), mk()];
    later(24);
    let killed!: () => void;
    const reached = new Promise<void>((r) => (killed = r));
    const first = sys(f.handle, f.svc, async (url) => {
      if (url === row(ids[2]).url) { killed(); return new Promise<never>(() => undefined); }
      return { text: TITLE };
    });
    void first.s.tick();
    await reached;
    await first.s.onModuleDestroy();

    const handle = await openDb(f.home);
    try {
      const svc = new JobsService(handle, f.enq, () => f.clock.t);
      svc.onModuleInit();
      const second = sys(handle, svc);
      f.clock.t += 60_000;
      await second.s.tick();
      expect(second.reads).toEqual([ids[2], ids[3]].map((id) => row(id).url));
      expect(ids.map((id) => row(id).checkJson)).toEqual(Array(4).fill('{"result":"open"}'));
    } finally {
      handle.close();
    }
  });
});

describe('one job failing', () => {
  it('is retried alone after an eighth of the interval', async () => {
    const a = mk(); const b = mk();
    let fail = true;
    const x = sys(f.handle, f.svc, async (url) => {
      if (fail && url === row(a).url) throw new PlainReadError('HTTP 500', 500);
      return { text: TITLE };
    });
    later(24);
    await x.s.tick();
    fail = false;
    later(3);
    await x.s.tick();
    expect(x.reads.slice(2)).toEqual([row(a).url]);
    expect(row(b).checkJson).toBe('{"result":"open"}');
  });
});
