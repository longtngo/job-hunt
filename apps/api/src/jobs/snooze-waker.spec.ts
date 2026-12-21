import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SNOOZE_WAKE_NOTE } from '@jh/shared';
import { jobs, ratingEvents, statusEvents } from '../db/schema';
import { SnoozeWaker } from './snooze-waker';
import { makeFixture, type Fixture } from './test-helpers';

let f: Fixture;
let waker: SnoozeWaker;
beforeEach(async () => { f = await makeFixture(); waker = new SnoozeWaker(f.svc, () => f.clock.t); });
afterEach(() => { vi.restoreAllMocks(); f.cleanup(); });
const HOUR = 3_600_000;
const row = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const evs = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();
const sigs = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();
const summary = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
let n = 0;
const inbox = () => { const id = f.svc.create([`https://w.com/j/${++n}`], false).created[0].id; f.svc.markIngested(id); return id; };
/** An Inbox job snoozed for `h` hours from the fixture clock. */
const snoozed = (h = 1, from: 'ingested' | 'applied' = 'ingested') => {
  const id = inbox();
  if (from === 'applied') f.svc.setStatus(id, 'applied', 'user');
  f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + h * HOUR).toISOString() });
  return id;
};

describe('wake / tick', () => {
  it('a job that is not due is left alone', () => {
    const id = snoozed(1);
    const before = evs(id).length;
    f.clock.t += HOUR - 1;
    waker.tick();
    expect([row(id).status, evs(id).length]).toEqual(['snoozed', before]);
    expect(f.svc.wake(id)).toBe(false);
  });

  it('a due job returns to where it came from, quietly: no signal, no undo, wokeAt set', () => {
    const id = snoozed(1, 'applied');
    const sigBefore = sigs(id).length;
    f.clock.t += HOUR;
    waker.tick();
    expect([row(id).status, row(id).snoozeUntil]).toEqual(['applied', null]);
    const e = evs(id).at(-1)!;
    expect([e.fromStatus, e.toStatus, e.note, e.undoJson]).toEqual(['snoozed', 'applied', SNOOZE_WAKE_NOTE, null]);
    expect(sigs(id).length).toBe(sigBefore);
    expect(summary(id).wokeAt).toBe(new Date(f.clock.t).toISOString());
  });

  it('dueSnoozed picks only snoozed, unarchived, due jobs (a null time included)', () => {
    const due = snoozed(1), archived = snoozed(1), nulled = snoozed(9), applied = inbox();
    snoozed(2); // later
    f.svc.setStatus(applied, 'applied', 'user');
    f.svc.patch(archived, { archived: true });
    f.handle.db.update(jobs).set({ snoozeUntil: null }).where(eq(jobs.id, nulled)).run();
    f.clock.t += HOUR;
    expect(f.svc.dueSnoozed(f.clock.t).sort()).toEqual([due, nulled].sort());
    expect(f.svc.dueSnoozed(f.clock.t - 1)).toEqual([nulled]); // the wake time itself is due, a millisecond before is not
  });

  it('wokeAt is only a wake: a user move out of snooze, or a snooze event carrying the note, has none', () => {
    const moved = snoozed(1), faked = snoozed(1);
    f.clock.t += 1000;
    f.svc.setStatus(moved, 'applied', 'user');
    f.handle.db.update(statusEvents).set({ note: SNOOZE_WAKE_NOTE }).where(eq(statusEvents.jobId, faked)).run();
    expect([summary(moved).wokeAt, summary(faked).wokeAt]).toEqual([null, null]);
  });

  it('only the app\'s own wake counts: a user move out of snooze carrying the note has no wokeAt', () => {
    const toDecide = snoozed(1), done = snoozed(1);
    f.clock.t += 1000;
    f.svc.setStatus(toDecide, 'ingested', 'user', { note: SNOOZE_WAKE_NOTE });
    f.svc.setStatus(done, 'done', 'user', { outcome: 'Rejected', note: SNOOZE_WAKE_NOTE });
    expect([summary(toDecide).wokeAt, summary(done).wokeAt]).toEqual([null, null]);
  });

  it('a second tick writes no second event; the next move clears wokeAt', () => {
    const id = snoozed(1);
    f.clock.t += HOUR;
    waker.tick();
    const n1 = evs(id).length;
    waker.tick();
    expect(evs(id).length).toBe(n1);
    f.clock.t += 1000;
    f.svc.setStatus(id, 'applied', 'user');
    expect(summary(id).wokeAt).toBeNull();
  });

  it('markWakeSeen clears only the marked jobs\' wokeAt; a later wake of a marked job shows again; no event, no viewed change', () => {
    const [A, B, C, D] = [snoozed(1), snoozed(1), snoozed(1), snoozed(1)];
    f.clock.t += HOUR;
    waker.tick();
    const wake1 = new Date(f.clock.t).toISOString();
    expect([A, B, C, D].map((i) => summary(i).wokeAt)).toEqual([wake1, wake1, wake1, wake1]);
    const evBefore = [A, B, C, D].map((i) => evs(i).length), newBefore = [A, B, C, D].map((i) => summary(i).isNew);
    f.clock.t += 1000;
    expect(f.svc.markWakeSeen([A])).toEqual({ marked: 1 });
    expect([A, B, C, D].map((i) => summary(i).wokeAt)).toEqual([null, wake1, wake1, wake1]);
    f.svc.markWakeSeen([B, D]);
    expect([A, B, C, D].map((i) => summary(i).wokeAt)).toEqual([null, null, wake1, null]);
    expect([A, B, C, D].map((i) => evs(i).length)).toEqual(evBefore);
    expect([A, B, C, D].map((i) => summary(i).isNew)).toEqual(newBefore);
    expect([A, B, C, D].map((i) => row(i).viewedAt)).toEqual([null, null, null, null]);
    // D snoozed again and woken again later: its badge is back, at the second wake time.
    f.clock.t += 1000;
    f.svc.setStatus(D, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + HOUR).toISOString() });
    f.clock.t += HOUR;
    waker.tick();
    expect([A, B, C, D].map((i) => summary(i).wokeAt)).toEqual([null, null, wake1, new Date(f.clock.t).toISOString()]);
  });

  it('a null wake time counts as due, and a job with no origin returns to the Inbox', () => {
    const id = snoozed(5);
    f.handle.db.update(jobs).set({ snoozeUntil: null }).where(eq(jobs.id, id)).run();
    f.handle.db.update(statusEvents).set({ fromStatus: null }).where(eq(statusEvents.jobId, id)).run();
    waker.tick();
    expect(row(id).status).toBe('ingested');
  });

  it('an archived job is not woken, and is once it is restored', () => {
    const id = snoozed(1);
    f.svc.patch(id, { archived: true });
    f.clock.t += HOUR;
    waker.tick();
    expect(row(id).status).toBe('snoozed');
    expect(f.svc.wake(id)).toBe(false);
    f.svc.patch(id, { archived: false });
    waker.tick();
    expect(row(id).status).toBe('ingested');
  });

  it('a user move, a Change... or an archive before the wake makes it a no-op', () => {
    const moved = snoozed(1), changed = snoozed(1), archived = snoozed(1);
    f.clock.t += HOUR;
    f.svc.setStatus(moved, 'applied', 'user');
    f.svc.setStatus(changed, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + HOUR).toISOString() });
    f.svc.patch(archived, { archived: true });
    expect([moved, changed, archived].map((id) => f.svc.wake(id))).toEqual([false, false, false]);
    expect([moved, changed, archived].map((id) => row(id).status)).toEqual(['applied', 'snoozed', 'snoozed']);
  });

  it('logs the wake, and one job failing does not stop the others (nor the tick)', () => {
    const [a, b, c] = [snoozed(1), snoozed(1), snoozed(1)];
    f.clock.t += HOUR;
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const wake = f.svc.wake.bind(f.svc);
    vi.spyOn(f.svc, 'wake').mockImplementation((id) => { if (id === b) throw new Error('boom'); return wake(id); });
    expect(() => waker.tick()).not.toThrow();
    expect([a, b, c].map((id) => row(id).status)).toEqual(['ingested', 'snoozed', 'ingested']);
    expect(log).toHaveBeenCalledWith({ event: 'snooze-wake', id: a, from: 'snoozed', to: 'ingested' });
    expect(err).toHaveBeenCalledWith({ event: 'snooze-wake', id: b, error: 'boom' });
  });

  it('a tick after the database closed does not throw, and says so', () => {
    snoozed(1);
    f.handle.close();
    const err = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(() => waker.tick()).not.toThrow();
    expect(err).toHaveBeenCalledOnce();
    f.handle.close = () => undefined; // cleanup closes it again
  });

  it('start() ticks once at boot; stop() clears the timer', () => {
    vi.useFakeTimers();
    try {
      const tick = vi.spyOn(waker, 'tick');
      waker.start();
      expect(tick).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3_000);
      expect(tick).toHaveBeenCalledTimes(4);
      waker.stop();
      vi.advanceTimersByTime(3_000);
      expect(tick).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); }
  });
});

describe('a wake lands about a second after its time, not on a 30 s tick', () => {
  /** Runs `fn` with the waker started and fake timers whose passage also moves the fixture clock. */
  const running = (fn: (advance: (ms: number) => void) => void) => {
    vi.useFakeTimers();
    try {
      waker.start();
      fn((ms) => { for (let i = 0; i < ms; i += 100) { f.clock.t += 100; vi.advanceTimersByTime(100); } });
    } finally { waker.stop(); vi.useRealTimers(); }
  };

  it('a job snoozed until now + 1 s is woken within a second of that time', () => {
    const id = f.svc.create(['https://w.com/j/fast'], false).created[0].id;
    f.svc.markIngested(id);
    f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 1_000).toISOString() });
    running((advance) => {
      advance(900);
      expect(row(id).status).toBe('snoozed');
      advance(1_100);
      expect(row(id).status).toBe('ingested');
    });
  });

  it('Change... to a later time holds it past the old one, then wakes it at the new one', () => {
    const id = snoozed(1);
    running((advance) => {
      f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 5_000).toISOString() });
      advance(2_000);
      expect(row(id).status).toBe('snoozed');
      advance(4_000);
      expect(row(id).status).toBe('ingested');
    });
  });

  it('undoing the snooze leaves nothing to wake', () => {
    const id = inbox();
    const { eventId } = f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 1_000).toISOString() });
    running((advance) => {
      f.svc.undoMove(id, eventId!);
      const wake = vi.spyOn(f.svc, 'wake');
      advance(3_000);
      expect(wake).not.toHaveBeenCalled();
      expect(row(id).status).toBe('ingested');
    });
  });

  it('a failed wake does not stop the timer: the next job still wakes', () => {
    const [a, b] = [snoozed(0.0003), snoozed(0.0006)]; // 1.08 s and 2.16 s out
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const wake = f.svc.wake.bind(f.svc);
    vi.spyOn(f.svc, 'wake').mockImplementation((id) => { if (id === a) throw new Error('boom'); return wake(id); });
    running((advance) => {
      advance(3_000);
      expect([row(a).status, row(b).status]).toEqual(['snoozed', 'ingested']);
    });
  });
});

describe('wake with a second connection', () => {
  /** A worker with its own handle on the same file takes BEGIN IMMEDIATE, signals, holds `holdMs`, moves the job itself, commits. */
  const holder = (file: string, id: number, holdMs: number) => new Worker(`
    const { workerData: d, parentPort: p } = require('node:worker_threads');
    const db = new (require('better-sqlite3'))(d.file);
    db.exec('BEGIN IMMEDIATE');
    p.postMessage('locked');
    setTimeout(() => { db.prepare("UPDATE jobs SET status = 'applied', snooze_until = NULL WHERE id = ?").run(d.id); db.exec('COMMIT'); db.close(); }, d.holdMs);
  `, { eval: true, workerData: { file, id, holdMs } });

  it('waits for the other writer, then sees the job moved: false, no second event', async () => {
    const id = snoozed(1);
    f.clock.t += HOUR;
    const before = evs(id).length;
    const w = holder(f.handle.sqlite.name, id, 300);
    await new Promise<void>((r, rej) => { w.once('message', () => r()); w.once('error', rej); });
    const t0 = Date.now();
    const woke = f.svc.wake(id); // starts only once the worker holds the lock
    expect(Date.now() - t0).toBeGreaterThanOrEqual(200); // it really waited: the hold is the slow arm
    await new Promise((r) => w.once('exit', r));
    expect(woke).toBe(false);
    expect([row(id).status, evs(id).length]).toEqual(['applied', before]);
  });
});
