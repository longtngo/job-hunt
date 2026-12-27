/** 28 days of the schedule on a simulated clock: the real tick, dueJobs and round over an in-memory jobs table. */
import { Logger } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import { isLinkedinUrl, type JobCheck } from '@jh/shared';
import type { DbHandle } from '../db/db';
import type { JobsService } from '../jobs/jobs.service';
import type { PipelineService } from '../pipeline/pipeline.service';
import type { LinkedinLane } from '../reader/linkedin-lane';
import { PlainReadError, ReaderError, type PageReader } from '../reader/page-reader';
import { PostCheckService } from './post-check.service';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DAYS = 28;
/** One read; the lane and the network are faster or slower than this, never by an interval. */
const READ_MS = 30_000;
/** The job that always fails in (b): one of the first twelve, not LinkedIn. */
const BROKEN = 2;

type Scenario = 'LinkedIn blocks' | 'no errors' | 'one job always failing' | 'sign-in after errors' | 'lane held 24 h' | 'asleep 23-07' | 'asleep, no network 3 min after wake' | 'restarted every 20 min';
const SCENARIOS: Scenario[] = ['LinkedIn blocks', 'no errors', 'one job always failing', 'sign-in after errors', 'lane held 24 h', 'asleep 23-07', 'asleep, no network 3 min after wake', 'restarted every 20 min'];

const t0 = Date.UTC(2026, 0, 1); // midnight
const hourOfDay = (t: number) => (t % DAY) / HOUR;
const asleep = (t: number) => hourOfDay(t) >= 23 || hourOfDay(t) < 7;
/** 'LinkedIn blocks': every other day LinkedIn answers 429 for 12 h. (c): every fourth day LinkedIn errors for 12 h, then is signed out for a day, then signed in again. */
const blocking = (t: number) => ((t - t0) % (2 * DAY)) < 12 * HOUR;
const phase = (t: number) => {
  const h = ((t - t0) % (4 * DAY)) / HOUR;
  return h >= 24 && h < 36 ? 'errors' : h >= 36 && h < 60 ? 'out' : 'ok';
};

/** `reads`: every read; `scheduled`: those the clock asked for, so not the re-read a sign-in gives a signed out job. */
interface Sim { id: number; url: string; title: string; base: number; check: JobCheck | null; created: number; reads: number[]; scheduled: number[] }

async function simulate(scenario: Scenario, every: number) {
  let now = t0;
  const jobs: Sim[] = [];
  const add = (at: number) => {
    const id = jobs.length + 1;
    const url = id % 2 ? `https://www.linkedin.com/jobs/view/${id}` : `https://builtin.com/job/${id}`;
    jobs.push({ id, url, title: 'Engineer', base: at, check: null, created: at, reads: [], scheduled: [] });
  };
  for (let i = 0; i < 12; i++) add(t0);
  let added = 0;

  const row: Record<string, unknown> = { id: 1, closedEveryHours: every, lastCheckJson: null, linkedinLogin: 'ok', linkedinLoginAt: new Date(t0 - DAY) };
  const handle = { db: {
    select: () => ({ from: () => ({ where: () => ({ get: () => row }) }) }),
    update: () => ({ set: (v: object) => ({ where: () => ({ run: () => void Object.assign(row, v) }) }) }),
    transaction: (fn: () => unknown) => fn(),
  } } as unknown as DbHandle;
  const svc = {
    checkable: () => [...jobs].sort((a, b) => a.base - b.base || a.id - b.id),
    saveCheck: (id: number, _url: string, check: JobCheck) => { Object.assign(jobs[id - 1], { check, base: now }); return 'saved'; },
  } as unknown as JobsService;

  let woke = -Infinity;
  const held = () => scenario === 'lane held 24 h' && now >= t0 + 5 * DAY && now < t0 + 6 * DAY;
  const byUrl = new Map<string, Sim>();
  const linkedinReads: { at: number; blocked: boolean }[] = [];
  const reader: PageReader = {
    read: async (url) => {
      const j = byUrl.get(url)!;
      j.reads.push(now);
      if (j.check?.result !== 'signed_out') j.scheduled.push(now);
      const at = now;
      now += READ_MS;
      if (scenario === 'LinkedIn blocks' && isLinkedinUrl(url)) {
        linkedinReads.push({ at, blocked: blocking(at) });
        if (blocking(at)) throw new PlainReadError('HTTP 429', 429);
      }
      if (scenario === 'one job always failing' && j.id === BROKEN) throw new Error('broken');
      if (scenario === 'asleep, no network 3 min after wake' && at < woke + 3 * MIN) throw new Error('offline');
      if (scenario === 'sign-in after errors' && isLinkedinUrl(url)) {
        if (phase(at) === 'errors') throw new Error('flaky');
        if (phase(at) === 'out') {
          if (row.linkedinLogin === 'ok') Object.assign(row, { linkedinLogin: 'expired', linkedinLoginAt: new Date(now) });
          throw new ReaderError('linkedin_login');
        }
      }
      return { text: isLinkedinUrl(url) ? 'Engineer\nApply\nAbout the job' : 'words' };
    },
  };
  const process = () => {
    const made = new PostCheckService(handle, svc, { linkedinReadQueued: () => false } as unknown as PipelineService, { canStart: () => !held() } as unknown as LinkedinLane, reader, null, () => now);
    made.sleep = async (ms) => { now += ms; };
    return made;
  };
  let s = process();

  const starts: { at: number; signIn: boolean }[] = [];
  for (let t = t0; t < t0 + DAYS * DAY; t += MIN) {
    if (t < now) continue; // a round is still running
    now = t;
    while (added < Math.floor((t - t0) / (8 * HOUR))) { added++; add(now); }
    for (const j of jobs) byUrl.set(j.url, j);
    if (scenario.startsWith('asleep')) {
      if (asleep(t)) continue;
      if (asleep(t - MIN)) woke = t;
    }
    // A restart forgets the last start: the next round may begin up to an eighth of the interval early.
    if (scenario === 'restarted every 20 min' && (t - t0) % (20 * MIN) === 0) {
      await s.onModuleDestroy();
      s = process();
    }
    if (scenario === 'sign-in after errors' && phase(t) === 'ok' && row.linkedinLogin !== 'ok') Object.assign(row, { linkedinLogin: 'ok', linkedinLoginAt: new Date(t) });
    const last = starts.at(-1)?.at;
    const login = (row.linkedinLoginAt as Date).getTime();
    const round = s.tick();
    if (round) {
      starts.push({ at: t, signIn: row.linkedinLogin === 'ok' && last !== undefined && login > last });
      await round;
    }
  }
  await s.onModuleDestroy();

  const ms = every * HOUR;
  const good = jobs.filter((j) => !(scenario === 'one job always failing' && j.id === BROKEN));
  const reads = good.reduce((n, j) => n + j.reads.length, 0);
  const intervals = good.reduce((n, j) => n + (t0 + DAYS * DAY - j.created) / ms, 0);
  const most = (of: (j: Sim) => number[]) => Math.max(...good.map((j) => Math.max(0, ...of(j).map((from) => of(j).filter((r) => r >= from && r < from + ms).length))));
  const gaps = starts.slice(1).flatMap((r, i) => (r.signIn ? [] : [(r.at - starts[i].at) / HOUR]));
  // After a 429 no LinkedIn page for 6 h, by any round.
  const blocks = linkedinReads.filter((r) => r.blocked);
  const inRest = blocks.flatMap((b) => linkedinReads.filter((r) => r.at > b.at && r.at < b.at + 6 * HOUR)).length;
  return {
    blocks: blocks.length, inRest,
    scenario, every, reads, perInterval: reads / intervals, inOne: most((j) => j.scheduled), withSignIn: most((j) => j.reads), minGapH: Math.min(...gaps), rounds: starts.length, signIns: starts.filter((r) => r.signIn).length,
    broken: scenario === 'one job always failing' ? jobs[BROKEN - 1].reads.length / (DAYS * DAY / ms) : undefined,
  };
}

it('over 28 days no mix of errors, sign-ins, a held lane or sleep makes the rounds loop', async () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  const out = [];
  for (const scenario of SCENARIOS) for (const every of [12, 24, 72, 168]) out.push(await simulate(scenario, every));
  console.log([
    'scenario | every h | reads | per job per interval | most in one interval | with sign-in re-reads | min gap h | rounds | after a sign-in | 429s',
    ...out.map((r) => `${r.scenario} | ${r.every} | ${r.reads} | ${r.perInterval.toFixed(2)} | ${r.inOne} | ${r.withSignIn} | ${r.minGapH.toFixed(2)} | ${r.rounds} | ${r.signIns} | ${r.blocks}${r.broken === undefined ? '' : ` | failing job: ${r.broken.toFixed(2)}`}`),
  ].join('\n'));
  for (const r of out) {
    const at = `${r.scenario}, every ${r.every}`;
    expect(r.perInterval, at).toBeLessThanOrEqual(1.35);
    expect(r.perInterval, at).toBeGreaterThan(0.5); // the schedule does read
    expect(r.inOne, at).toBeLessThan(3);
    // The one more a sign-in may add, as it may add a round: only where there are sign-ins.
    expect(r.withSignIn, at).toBeLessThanOrEqual(r.scenario === 'sign-in after errors' ? 3 : 2);
    // The hour between rounds is one process's; a restart may start sooner.
    if (r.scenario !== 'restarted every 20 min') expect(r.minGapH, at).toBeGreaterThanOrEqual(1);
    expect(r.signIns, at).toBeLessThanOrEqual(r.scenario === 'sign-in after errors' ? 7 : 0);
    expect(r.inRest, at).toBe(0);
    if (r.scenario === 'LinkedIn blocks') expect(r.blocks, at).toBeGreaterThan(0);
    if (r.broken !== undefined) expect(r.broken, at).toBeLessThan(2.2);
  }
}, 60_000);
