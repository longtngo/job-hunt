import { BadRequestException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobs, statusEvents } from '../db/schema';
import { SnoozeWaker } from './snooze-waker';
import { makeFixture, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => f.cleanup());
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const row = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const evs = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();
const summary = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
const iso = (t: number) => new Date(t).toISOString();
let n = 0;
const inbox = () => { const id = f.svc.create([`https://nd.com/j/${++n}`], false).created[0].id; f.svc.markIngested(id); return id; };
const forever = (id: number, o: { from?: 'snoozed' } = {}) => f.svc.setStatus(id, 'snoozed', 'user', { snoozeForever: true, ...o });
const dated = (id: number, h = 1, o: { from?: 'snoozed' } = {}) => f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: iso(f.clock.t + h * HOUR), ...o });
const state = (id: number) => { const j = row(id); return { status: j.status, outcome: j.outcome, at: j.statusChangedAt.getTime(), fo: j.followUpOn, fr: j.followUpReason, until: j.snoozeUntil?.getTime() ?? null, forever: j.snoozeForever }; };
const refuses = (fn: () => unknown, message: string) => { try { fn(); } catch (e) { expect(e).toBeInstanceOf(BadRequestException); expect((e as BadRequestException).message).toBe(message); return; } throw new Error('did not throw'); };

describe('no wake date', () => {
  it('waker never wakes a no wake date job (multi-job fixture)', () => {
    const [a, b, c, d, e] = [inbox(), inbox(), inbox(), inbox(), inbox()];
    dated(a, 1); forever(b); dated(e, 3);
    // D: a roll-forward row (an old api wrote a time without clearing the flag): snoozed + time in the past + flag 1.
    dated(d, 1); f.handle.db.update(jobs).set({ snoozeForever: true }).where(eq(jobs.id, d)).run();
    f.clock.t += 2 * HOUR;
    expect(f.svc.dueSnoozed(f.clock.t).sort()).toEqual([a, d].sort()); // e (+3h) not yet due
    new SnoozeWaker(f.svc, () => f.clock.t).tick();
    expect([row(a).status, row(d).status, row(c).status]).toEqual(['ingested', 'ingested', 'ingested']);
    expect(row(d).snoozeForever).toBe(false); // leaving snoozed clears the flag
    expect(row(e).status).toBe('snoozed'); // dated, still in the future
    expect([row(b).status, row(b).snoozeUntil, row(b).snoozeForever]).toEqual(['snoozed', null, true]);
    f.clock.t += HOUR;
    expect(f.svc.dueSnoozed(f.clock.t)).toEqual([e]);
    f.clock.t += 400 * DAY;
    expect(f.svc.dueSnoozed(f.clock.t)).toEqual([e]);
    f.svc.wake(e);
    expect(f.svc.dueSnoozed(f.clock.t)).toEqual([]);
    expect(f.svc.wake(b)).toBe(false);
    expect(row(b).status).toBe('snoozed');
  });

  it('wake() moves a row with a wake time even when the flag is set', () => {
    const d = inbox(); dated(d, 1);
    f.handle.db.update(jobs).set({ snoozeForever: true }).where(eq(jobs.id, d)).run();
    f.clock.t += 2 * HOUR;
    expect(f.svc.wake(d)).toBe(true);
    expect(row(d).status).toBe('ingested');
  });

  it('Wake now works on a no wake date job', () => {
    const b = inbox(); forever(b);
    f.clock.t += 1000;
    const { eventId } = f.svc.setStatus(b, 'ingested', 'user', { from: 'snoozed' });
    expect(state(b)).toMatchObject({ status: 'ingested', until: null, forever: false });
    expect(JSON.parse(evs(b).at(-1)!.undoJson!).snoozeForever).toBe(true);
    f.svc.undoMove(b, eventId!);
    expect(state(b)).toMatchObject({ status: 'snoozed', until: null, forever: true });
  });

  for (const from of ['ingested', 'applied'] as const) it(`Undo of a no wake date snooze restores the exact previous state (from ${from})`, () => {
    const id = inbox();
    if (from === 'applied') { f.svc.setStatus(id, 'applied', 'user', { today: '2023-11-14' }); f.svc.patch(id, { followUpOn: '2023-12-01', followUpReason: 'ping' }); }
    const before = state(id);
    f.clock.t += 5000;
    const { eventId } = forever(id);
    expect(state(id)).toMatchObject({ status: 'snoozed', until: null, forever: true });
    f.svc.undoMove(id, eventId!);
    expect(state(id)).toEqual(before);
  });

  it('an undo record with a non-boolean snoozeForever is refused and nothing changes', () => {
    const id = inbox(); forever(id);
    const { eventId } = f.svc.setStatus(id, 'ingested', 'user', { from: 'snoozed' });
    const u = JSON.parse(evs(id).at(-1)!.undoJson!); u.snoozeForever = 'yes';
    f.handle.db.update(statusEvents).set({ undoJson: JSON.stringify(u) }).where(eq(statusEvents.id, eventId!)).run();
    const snap = [state(id), evs(id).length];
    refuses(() => f.svc.undoMove(id, eventId!), 'Nothing to undo.');
    expect([state(id), evs(id).length]).toEqual(snap);
  });

  it('Change between dated and no wake date both ways keeps flag and time consistent', () => {
    const id = inbox(); dated(id, 1);
    const events = evs(id).length;
    const r1 = forever(id, { from: 'snoozed' });
    expect([r1.eventId, state(id).until, state(id).forever]).toEqual([null, null, true]);
    const r2 = dated(id, 3, { from: 'snoozed' });
    expect([r2.eventId, state(id).until, state(id).forever]).toEqual([null, f.clock.t + 3 * HOUR, false]);
    expect(evs(id).length).toBe(events);
  });

  it('Invariant 10 refusals write nothing', () => {
    const id = inbox();
    const before = [state(id), evs(id).length];
    refuses(() => f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: iso(f.clock.t + 367 * DAY) }), 'Pick a time within a year.');
    refuses(() => f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: iso(f.clock.t + HOUR), snoozeForever: true }), 'Pick a wake time or no wake date, not both.');
    refuses(() => f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: undefined }), 'Not a valid time.');
    refuses(() => f.svc.setStatus(id, 'applied', 'user', { snoozeForever: true }), 'A wake time or no wake date only goes with Snoozed');
    expect([state(id), evs(id).length]).toEqual(before);
    // the same on Change...: nothing changes on a snoozed job either
    dated(id, 1); const snap = state(id);
    refuses(() => f.svc.setStatus(id, 'snoozed', 'user', { from: 'snoozed', snoozeUntil: iso(f.clock.t + HOUR), snoozeForever: true }), 'Pick a wake time or no wake date, not both.');
    expect(state(id)).toEqual(snap);
  });

  it('wokeAt and wake-seen stay correct', () => {
    const b = inbox(); forever(b);
    f.clock.t += 400 * DAY;
    expect(summary(b).wokeAt).toBeNull();
    f.svc.setStatus(b, 'ingested', 'user', { from: 'snoozed' });
    expect(summary(b).wokeAt).toBeNull(); // Wake now is a user move
    dated(b, 1); f.clock.t += 2 * HOUR;
    expect(f.svc.wake(b)).toBe(true);
    expect(summary(b).wokeAt).toBe(iso(f.clock.t));
    f.svc.markWakeSeen([b]);
    expect(summary(b).wokeAt).toBeNull();
  });

  it('leaving snoozed by any path clears the flag', () => {
    const id = inbox(); forever(id);
    f.svc.agentApplied(id, new Date(f.clock.t));
    expect([row(id).status, row(id).snoozeForever]).toEqual(['applied', false]);
  });

  it("undoing the agent's send on a no wake date snooze restores it and the waker still skips it", () => {
    const id = inbox(); forever(id);
    f.clock.t += 1000;
    f.svc.agentApplied(id, new Date(f.clock.t));
    expect(state(id)).toMatchObject({ status: 'applied', until: null, forever: false });
    f.svc.setStatus(id, 'ingested', 'user'); // the "I applied" undo
    expect(state(id)).toMatchObject({ status: 'snoozed', until: null, forever: true });
    f.clock.t += 400 * DAY;
    new SnoozeWaker(f.svc, () => f.clock.t).tick();
    expect(row(id).status).toBe('snoozed');
  });
});
