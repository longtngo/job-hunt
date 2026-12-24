import { BadRequestException, ConflictException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canMove, STATUSES } from '@jh/shared';
import { jobs, profile, ratingEvents, statusEvents } from '../db/schema';
import { makeFixture, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => f.cleanup());
const row = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!;
const evs = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all();
const sig = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all().map((r) => `${r.kind}:${r.by}`).sort();
const mbs = (id: number) => sig(id).filter((k) => k.startsWith('moved_back')).length;
let n = 0;
const inbox = () => { const id = f.svc.create([`https://a.com/j/${++n}`], false).created[0].id; f.svc.markIngested(id); return id; };
const summary = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
const tick = () => new Promise((r) => setImmediate(r));
const throws400 = (fn: () => unknown) => { expect(fn).toThrow(BadRequestException); };
/** A Done job listed under Rejected automatically (auto-dismiss on, a score under the line). */
const listed = (id: number) => {
  f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 7 }).run();
  f.scoreDone(id, 3);
  expect(row(id).status).toBe('done');
  return f.svc.list().rejected!.find((r) => r.jobId === id)!;
};

describe('setStatus guard (canMove)', () => {
  const reach: Record<string, (id: number) => void> = {
    initialized: () => undefined,
    ingested: (id) => f.svc.markIngested(id),
    snoozed: (id) => { f.svc.markIngested(id); f.svc.setStatus(id, 'snoozed', 'user'); },
    done: (id) => { f.svc.markIngested(id); f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' }); },
  };
  for (const from of STATUSES) for (const to of STATUSES) if (from !== to) {
    // applied -> ingested is the I-applied undo (a different rule: it checks the newest event), not a plain move.
    if (from === 'applied' && to === 'ingested') continue;
    it(`API accepts exactly canMove: ${from} -> ${to}`, () => {
      const id = f.svc.create([`https://p.com/${from}/${to}`], false).created[0].id;
      (reach[from] ?? ((x: number) => { f.svc.markIngested(x); f.svc.setStatus(x, 'applied', 'user'); if (from !== 'applied') f.svc.setStatus(x, from, 'user'); }))(id);
      expect(row(id).status).toBe(from);
      f.clock.t += 120_000;
      const before = evs(id).length;
      let ok = true;
      try { f.svc.setStatus(id, to, 'user', to === 'done' ? { outcome: 'Accepted' } : {}); } catch (e) { if (!(e instanceof BadRequestException)) throw e; ok = false; }
      expect({ wrote: evs(id).length > before, ok }).toEqual({ wrote: canMove(from, to), ok: canMove(from, to) });
      if (!ok) expect(row(id).status).toBe(from);
    });
  }

  it('refuses a move canMove rejects with 400, the error text, and writes nothing', () => {
    const id = inbox();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    const before = [evs(id).length, row(id).status, row(id).outcome];
    expect(() => f.svc.setStatus(id, 'snoozed', 'user')).toThrow(new BadRequestException("Can't move a Finished job to Snoozed"));
    throws400(() => f.svc.setStatus(id, 'initialized', 'user'));
    expect([evs(id).length, row(id).status, row(id).outcome]).toEqual(before);
  });

  it('the guard is for users: a system move to initialized/ingested still goes', () => {
    const id = inbox();
    f.svc.setStatus(id, 'snoozed', 'user');
    f.svc.setStatus(id, 'ingested', 'system');
    expect(row(id).status).toBe('ingested');
  });

  it('applied -> ingested within the window is still the I-applied undo (event deleted)', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user'); f.svc.setStatus(id, 'ingested', 'user');
    expect(evs(id).map((e) => e.toStatus)).toEqual(['initialized', 'ingested']);
  });

  it('same-status user writes are no-ops (no event, no 400)', () => {
    for (const s of ['ingested', 'snoozed', 'applied'] as const) {
      const id = inbox(); if (s !== 'ingested') f.svc.setStatus(id, s, 'user');
      const n0 = evs(id).length;
      expect(f.svc.setStatus(id, s, 'user')).toEqual({ eventId: null });
      expect(evs(id).length).toBe(n0);
    }
    const sys = f.svc.create(['https://a.com/same-sys'], false).created[0].id; // a system status the user cannot move to, as a no-op
    expect(f.svc.setStatus(sys, 'initialized', 'user')).toEqual({ eventId: null });
  });

  it('I12 outcome edit on Done still works', () => {
    const id = inbox();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    expect(f.svc.setStatus(id, 'done', 'user', { outcome: 'Accepted' })).toEqual({ eventId: null });
    expect(row(id).outcome).toBe('Accepted');
  });
});

describe('snoozedFrom and the Inbox', () => {
  it('snooze from Screening -> snoozedFrom screening; null when not snoozed', () => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user');
    f.svc.setStatus(id, 'screening', 'user');
    expect(summary(id).snoozedFrom).toBeNull();
    f.svc.setStatus(id, 'snoozed', 'user');
    expect(summary(id).snoozedFrom).toBe('screening');
    f.svc.setStatus(id, 'screening', 'user');
    expect(summary(id).snoozedFrom).toBeNull();
  });

  it('agentApplied while snoozed writes no event and keeps snoozedFrom', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user'); f.clock.t += 120_000; f.svc.setStatus(id, 'snoozed', 'user');
    const n0 = evs(id).length;
    f.svc.setStatus(id, 'snoozed', 'user');
    f.svc.agentApplied(id, new Date(0));
    expect(evs(id).length).toBe(n0);
    expect(row(id).status).toBe('snoozed');
    expect(summary(id).snoozedFrom).toBe('applied');
  });

  it('a send confirmed while snoozed from To decide moves the job to Applied, and the old wake time does nothing', () => {
    const id = inbox();
    f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() });
    f.svc.agentApplied(id, new Date(0));
    expect([row(id).status, row(id).snoozeUntil]).toEqual(['applied', null]);
    f.clock.t += 2 * 3_600_000;
    expect(f.svc.wake(id)).toBe(false);
    expect(row(id).status).toBe('applied');
  });

  it('Undo after a send confirmed while snoozed puts the snooze back: the card sends Applied -> To decide, the server restores Snoozed and its wake time', () => {
    const id = inbox(); const until = f.clock.t + 3_600_000;
    f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(until).toISOString() });
    f.svc.agentApplied(id, new Date(0));
    f.clock.t += 1000;
    f.svc.setStatus(id, 'ingested', 'user');
    expect([row(id).status, row(id).snoozeUntil?.getTime(), row(id).followUpOn, summary(id).snoozedFrom]).toEqual(['snoozed', until, null, 'ingested']);
    expect(evs(id).at(-1)!.toStatus).toBe('snoozed'); // the applied event is gone
    expect(sig(id)).toEqual(['applied:agent']); // the send really went out: its signal stays
  });

  it('Wake now on a job snoozed from Applied, then the card Undo: refused, the job stays Applied', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user'); f.clock.t += 120_000;
    f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() });
    f.clock.t += 1000;
    f.svc.setStatus(id, 'applied', 'user'); // Wake now
    f.clock.t += 1000;
    const n0 = evs(id).length;
    expect(() => f.svc.setStatus(id, 'ingested', 'user', { from: 'applied' })).toThrow(BadRequestException);
    expect([row(id).status, evs(id).length]).toEqual(['applied', n0]);
  });

  it('snooze from To decide fires leftInbox', async () => {
    const id = inbox();
    const left: number[] = [];
    f.svc.onLeftInbox((x) => left.push(x));
    f.svc.setStatus(id, 'snoozed', 'user');
    await tick();
    expect(left).toEqual([id]);
  });
});

describe('signal origin', () => {
  it('To decide -> Snoozed -> Applied writes one user applied signal; snooze writes none', () => {
    const id = inbox();
    f.svc.setStatus(id, 'snoozed', 'user');
    expect(sig(id)).toEqual([]);
    f.svc.setStatus(id, 'applied', 'user');
    expect(sig(id)).toEqual(['applied:user']);
  });
  it('Screening -> Snoozed -> Applied writes none', () => {
    const id = inbox();
    f.svc.setStatus(id, 'applied', 'user'); f.clock.t += 120_000;
    const base = sig(id).length;
    f.svc.setStatus(id, 'screening', 'user');
    f.svc.setStatus(id, 'snoozed', 'user');
    f.svc.setStatus(id, 'applied', 'user');
    expect(sig(id).length).toBe(base);
  });
  it('To decide -> Snoozed -> Done(Abandoned) writes pass', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user'); f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    expect(sig(id)).toEqual(['pass:user']);
  });
  it('Screening -> Snoozed -> Done(Abandoned) writes none', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user'); f.svc.setStatus(id, 'screening', 'user'); f.svc.setStatus(id, 'snoozed', 'user');
    const base = sig(id);
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    expect(sig(id)).toEqual(base);
  });
});

describe('Done / Snoozed -> To decide', () => {
  it('unlisted Done -> To decide clears the outcome, writes done -> ingested, no moved_back, movedBack true', () => {
    const id = inbox();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    f.svc.setStatus(id, 'ingested', 'user');
    expect(row(id)).toMatchObject({ status: 'ingested', outcome: null });
    expect(evs(id).at(-1)).toMatchObject({ fromStatus: 'done', toStatus: 'ingested' });
    expect(mbs(id)).toBe(0);
    expect(summary(id).movedBack).toBe(true);
  });
  it('listed Done -> To decide writes exactly one moved_back on the new event and leaves the Rejected list', async () => {
    const id = inbox(); listed(id);
    let lessons = 0; f.svc.onLessons(() => { lessons++; });
    const { eventId } = f.svc.setStatus(id, 'ingested', 'user');
    await tick();
    const mb = f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all().filter((r) => r.kind === 'moved_back');
    expect(mb.map((r) => [r.by, r.statusEventId])).toEqual([['user', eventId]]);
    expect(lessons).toBe(1); // the moved_back signal alone is a change the learner must hear about
    expect(f.svc.list().rejected!.some((r) => r.jobId === id)).toBe(false);
    expect(summary(id).movedBack).toBe(true);
  });
  it('listed then OK\'d Done -> To decide writes no moved_back', () => {
    const id = inbox(); const e = listed(id); f.svc.okRejected([{ jobId: id, eventId: e.eventId }]); f.svc.setStatus(id, 'ingested', 'user');
    expect(mbs(id)).toBe(0);
  });
  it('listed then outcome-edited Done -> To decide writes no moved_back', () => {
    const id = inbox(); listed(id); f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    expect(f.svc.list().rejected!.some((r) => r.jobId === id)).toBe(false);
    f.svc.setStatus(id, 'ingested', 'user');
    expect(mbs(id)).toBe(0);
  });
  it('Snoozed -> To decide: movedBack true and a score under the line is not auto-dismissed', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user'); f.svc.setStatus(id, 'ingested', 'user');
    expect(summary(id).movedBack).toBe(true);
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 7 }).run();
    f.scoreDone(id, 3);
    expect(row(id).status).toBe('ingested');
  });
});

describe('undo_json and eventId', () => {
  it('every by=user plain move writes undo_json of the row before it; system moves write null', () => {
    const id = inbox(); // initialized -> ingested by the system
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-12-16' });
    const before = row(id);
    f.clock.t += 120_000;
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    f.svc.setStatus(id, 'ingested', 'user');
    const e = evs(id);
    expect(e.map((x) => x.undoJson !== null)).toEqual([false, false, true, true, true]); // created, ingested (system), then the user's three
    expect(JSON.parse(e[3].undoJson!)).toEqual({ outcome: null, followUpOn: before.followUpOn, followUpReason: before.followUpReason, statusChangedAt: before.statusChangedAt.getTime(), snoozeUntil: null, snoozeForever: false });
    expect(JSON.parse(e[4].undoJson!)).toMatchObject({ outcome: 'Rejected', followUpOn: null, followUpReason: null });
    const sys = f.svc.create(['https://a.com/sys'], false).created[0].id;
    f.svc.setStatus(sys, 'ingested', 'system');
    f.svc.setStatus(sys, 'done', 'system', { outcome: 'Rejected' });
    expect(evs(sys).every((x) => x.undoJson === null)).toBe(true);
  });
  it('setStatus returns the new event id, null on a same-status write', () => {
    const id = inbox();
    const { eventId } = f.svc.setStatus(id, 'snoozed', 'user');
    expect(eventId).toBe(evs(id).at(-1)!.id);
    expect(f.svc.setStatus(id, 'snoozed', 'user').eventId).toBeNull();
  });
});

describe('undoMove', () => {
  const last = (id: number) => evs(id).at(-1)!;
  const undo = (id: number) => f.svc.undoMove(id, last(id).id);
  const sigRows = (id: number) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();
  const refuses = (fn: () => unknown, msg: string) => expect(fn).toThrow(new BadRequestException(msg));

  it('A: Done(Rejected) -> outcome edit Accepted -> To decide -> Undo restores Accepted', () => {
    const id = inbox(); f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' });
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Accepted' });
    const at = row(id).statusChangedAt;
    f.clock.t += 5_000; f.svc.setStatus(id, 'ingested', 'user');
    undo(id);
    expect(row(id)).toMatchObject({ status: 'done', outcome: 'Accepted', statusChangedAt: at });
    expect(last(id)).toMatchObject({ toStatus: 'done' });
  });
  it('B: Applied(with follow-up) -> Snoozed -> Done -> Undo restores the follow-up', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user', { today: '2026-12-16' });
    const fu = [row(id).followUpOn, row(id).followUpReason];
    expect(fu[0]).not.toBeNull();
    f.svc.setStatus(id, 'snoozed', 'user'); f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    expect(row(id).followUpOn).toBeNull();
    undo(id);
    expect([row(id).status, row(id).followUpOn, row(id).followUpReason]).toEqual(['snoozed', ...fu]);
  });
  it('C: agent confirmed while snoozed; Undo of the move to Applied puts it back to snoozed and keeps the agent applied signal, detached', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user'); f.svc.agentApplied(id, new Date(0));
    expect(sig(id)).toEqual(['applied:agent']);
    undo(id);
    expect(row(id).status).toBe('snoozed');
    expect(sigRows(id).map((r) => [r.kind, r.by, r.statusEventId])).toEqual([['applied', 'agent', null]]);
  });
  it('C2: a job with an applied signal already (Applied, Done, back to To decide), snoozed, then sent by the agent: Undo is offered and restores Snoozed', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user'); f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' }); f.svc.setStatus(id, 'ingested', 'user');
    expect(sig(id)).toContain('applied:user');
    f.svc.setStatus(id, 'snoozed', 'user'); f.svc.agentApplied(id, new Date(0));
    expect(f.svc.sendUndoMs(id)).toBeGreaterThan(0);
    undo(id);
    expect(row(id).status).toBe('snoozed');
  });
  it('D: Undo of Done -> To decide fires leftInbox', async () => {
    const id = inbox(); f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' }); await tick();
    f.clock.t += 5_000; f.svc.setStatus(id, 'ingested', 'user');
    const left: number[] = []; f.svc.onLeftInbox((x) => left.push(x));
    undo(id); await tick();
    expect(left).toEqual([id]);
  });
  it('E: To decide -> Snoozed -> Applied, Undo deletes the event and the applied signal and restores statusChangedAt', () => {
    const id = inbox(); f.clock.t += 5_000; f.svc.setStatus(id, 'snoozed', 'user');
    const at = row(id).statusChangedAt; f.clock.t += 5_000;
    f.svc.setStatus(id, 'applied', 'user', { today: '2026-12-16' });
    expect(sig(id)).toEqual(['applied:user']);
    const n0 = evs(id).length;
    undo(id);
    expect(evs(id).length).toBe(n0 - 1);
    expect(sig(id)).toEqual([]);
    expect(row(id)).toMatchObject({ status: 'snoozed', statusChangedAt: at, followUpOn: null, followUpReason: null });
  });
  it('a follow-up the move did not change, and the user edited after, stays', () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user', { today: '2026-12-16' });
    f.svc.setStatus(id, 'snoozed', 'user');
    f.handle.db.update(jobs).set({ followUpOn: '2027-01-05', followUpReason: 'edited' }).where(eq(jobs.id, id)).run();
    undo(id);
    expect(row(id)).toMatchObject({ status: 'applied', followUpOn: '2027-01-05', followUpReason: 'edited' });
  });
  it('Undo of listed Done -> To decide deletes moved_back and relists the job', () => {
    const id = inbox(); const e = listed(id);
    f.svc.setStatus(id, 'ingested', 'user');
    expect(mbs(id)).toBe(1);
    undo(id);
    expect(mbs(id)).toBe(0);
    expect(f.svc.list().rejected!.find((r) => r.jobId === id)).toMatchObject({ eventId: e.eventId });
    expect(row(id).status).toBe('done');
  });
  it('refuses a moveBack event (undo_json null) and the job stays', () => {
    const id = inbox(); const e = listed(id);
    f.svc.moveBack(id, e.eventId);
    expect(last(id).undoJson).toBeNull();
    refuses(() => undo(id), 'Nothing to undo.');
    expect(row(id).status).toBe('ingested');
  });
  it('refuses when eventId is not the newest, and writes nothing', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user'); const first = last(id).id;
    f.svc.setStatus(id, 'applied', 'user');
    const before = [evs(id).length, sig(id)];
    refuses(() => f.svc.undoMove(id, first), 'Nothing to undo.');
    refuses(() => f.svc.undoMove(id, 999_999), 'Nothing to undo.');
    expect([evs(id).length, sig(id)]).toEqual(before);
  });
  it('refuses past UNDO_WINDOW, accepts at it', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user'); f.clock.t += 600_000;
    expect(() => undo(id)).not.toThrow();
    f.svc.setStatus(id, 'snoozed', 'user'); f.clock.t += 600_001;
    refuses(() => undo(id), 'Too late to undo that move');
    expect(row(id).status).toBe('snoozed');
  });
  it('refuses an archived job', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user');
    f.handle.db.update(jobs).set({ archivedAt: new Date(f.clock.t) }).where(eq(jobs.id, id)).run();
    refuses(() => undo(id), 'Nothing to undo.');
    expect(row(id).status).toBe('snoozed');
  });
  it('refuses a malformed undo_json and restores nothing', () => {
    const bad = [
      'not json', 'null', '[]', '{}', JSON.stringify({ outcome: 5, followUpOn: null, followUpReason: null, statusChangedAt: 1 }),
      JSON.stringify({ outcome: null, followUpOn: null, followUpReason: null, statusChangedAt: 'x' }),
      JSON.stringify({ outcome: null, followUpOn: null, followUpReason: null }),
      JSON.stringify({ outcome: null, followUpOn: undefined, followUpReason: null, statusChangedAt: 1 }),
    ];
    for (const u of bad) {
      const id = inbox(); f.svc.setStatus(id, 'applied', 'user');
      f.handle.db.update(statusEvents).set({ undoJson: u }).where(eq(statusEvents.id, last(id).id)).run();
      const before = [row(id), evs(id).length, sig(id)];
      refuses(() => undo(id), 'Nothing to undo.');
      expect([row(id), evs(id).length, sig(id)]).toEqual(before);
    }
  });
  it('refuses an event with no from-status', () => {
    const id = inbox(); f.svc.setStatus(id, 'snoozed', 'user');
    f.handle.db.update(statusEvents).set({ fromStatus: null }).where(eq(statusEvents.id, last(id).id)).run();
    refuses(() => undo(id), 'Nothing to undo.');
  });
  it('Rejected list: Not right and its undo still work', () => {
    const id = inbox(); const e = listed(id);
    f.svc.moveBack(id, e.eventId);
    expect(row(id).status).toBe('ingested');
    f.svc.undoMoveBack(id);
    expect(row(id).status).toBe('done');
    expect(f.svc.list().rejected!.some((r) => r.jobId === id)).toBe(true);
  });
  it('Inbox -> Applied: undoMove and the I-applied undo leave the same row and signals', () => {
    for (const agentSignal of [false, true]) {
      const [a, b] = [inbox(), inbox()];
      for (const id of [a, b]) { f.clock.t += 1_000; f.svc.setStatus(id, 'applied', 'user', { today: '2026-12-16', agentSignal }); }
      undo(a); f.svc.setStatus(b, 'ingested', 'user');
      const shape = (id: number) => { const { id: _i, url: _u, urlKey: _k, createdAt: _c, ...r } = row(id) as Record<string, unknown>; return [r, evs(id).map((e) => [e.fromStatus, e.toStatus]), sigRows(id).map((r) => [r.kind, r.by, r.statusEventId === null])]; };
      const [sa, sb] = [shape(a), shape(b)];
      expect(sa[1]).toEqual(sb[1]); expect(sa[2]).toEqual(sb[2]);
      const [ra, rb] = [sa[0] as Record<string, unknown>, sb[0] as Record<string, unknown>];
      expect(ra).toEqual(rb); // the whole row: statusChangedAt, follow-up, outcome, viewedAt and the rest
    }
  });
  it('one event carrying a user pass and an agent signal: Undo detaches the agent one and deletes the user one', () => {
    const id = inbox(); f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    expect(sig(id)).toEqual(['pass:user']);
    f.handle.db.insert(ratingEvents).values({ jobId: id, kind: 'applied', by: 'agent', statusEventId: last(id).id, at: new Date(f.clock.t) }).run();
    const other = inbox(); f.svc.setStatus(other, 'done', 'user', { outcome: 'Abandoned' }); // multi-job: its pass stays
    undo(id);
    expect(sigRows(id).map((r) => [r.kind, r.by, r.statusEventId])).toEqual([['applied', 'agent', null]]);
    expect(row(id).status).toBe('ingested');
    expect(sig(other)).toEqual(['pass:user']);
  });
  it('multi-job: undoing one job\'s move leaves the other job\'s events and signals untouched', () => {
    const [a, b] = [inbox(), inbox()];
    f.svc.setStatus(a, 'applied', 'user'); f.svc.setStatus(b, 'applied', 'user');
    const keep = [evs(b), sigRows(b), row(b)];
    undo(a);
    expect([evs(b), sigRows(b), row(b)]).toEqual(keep);
    expect(sig(a)).toEqual([]); expect(row(a).status).toBe('ingested');
    // the other job's event id cannot be used through this job
    refuses(() => f.svc.undoMove(a, last(b).id), 'Nothing to undo.');
    expect(evs(b)).toEqual(keep[0]);
  });
  it('fires the lessons hook', async () => {
    const id = inbox(); f.svc.setStatus(id, 'applied', 'user'); await tick(); let n0 = 0; f.svc.onLessons(() => { n0++; });
    const left: number[] = []; f.svc.onLeftInbox((x) => left.push(x));
    undo(id); await tick();
    expect([n0, left]).toEqual([1, []]); // undoing a move to Applied leaves no Inbox
  });
});

describe('snoozeUntil (invariants 10, 11, 14)', () => {
  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const wake = (id: number) => row(id).snoozeUntil?.getTime() ?? null;
  const snapshot = (id: number) => [row(id), evs(id).length, sig(id)];
  const snooze = (id: number, until: unknown) => f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: until as string });
  const last = (id: number) => evs(id).at(-1)!;
  const msg = (fn: () => unknown, m: string) => expect(fn).toThrow(new BadRequestException(m));

  it('every refusal of a wake time is a 400 that writes nothing', () => {
    const now = f.clock.t;
    const cases: [string, unknown, string][] = [
      ['missing', undefined, 'Not a valid time.'],
      ['past', iso(now - 1), 'Pick a time after now.'],
      ['now', iso(now), 'Pick a time after now.'],
      ['over 366 days', iso(now + 366 * 86_400_000 + 1), 'Pick a time within a year.'],
      ['no offset', '2023-11-15T10:00:00', 'Not a valid time.'],
      ['date only', '2023-11-16', 'Not a valid time.'],
      ['rolled over', '2024-02-30T10:00:00Z', 'Not a valid time.'], // inside the window, so only the calendar check refuses it
      ['rolled over, a non-leap year', '2027-02-30T10:00:00Z', 'Not a valid time.'],
      ['not a string', 12345, 'Not a valid time.'],
    ];
    for (const [name, v, m] of cases) {
      const id = inbox(); const before = snapshot(id);
      try { msg(() => snooze(id, v), m); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`); }
      expect(snapshot(id), name).toEqual(before);
    }
  });
  it('accepts exactly 366 days and an explicit non-UTC offset, stored as that instant', () => {
    const [a, b] = [inbox(), inbox()];
    snooze(a, iso(f.clock.t + 366 * 86_400_000));
    expect(wake(a)).toBe(f.clock.t + 366 * 86_400_000);
    snooze(b, '2023-11-15T10:00:00+05:30'); // 04:30Z, after the 2023-11-14T22:13:20Z fixture clock
    expect(wake(b)).toBe(Date.parse('2023-11-15T04:30:00Z'));
  });
  it('a wake time on any other target is a 400 and writes nothing', () => {
    const id = inbox(); const before = snapshot(id);
    for (const to of ['applied', 'ingested', 'done'] as const) {
      msg(() => f.svc.setStatus(id, to, 'user', { snoozeUntil: iso(f.clock.t + HOUR), ...(to === 'done' ? { outcome: 'Rejected' as const } : {}) }), 'A wake time or no wake date only goes with Snoozed');
    }
    expect(snapshot(id)).toEqual(before);
  });
  it('a system move into snoozed needs one too', () => {
    const id = inbox(); const before = snapshot(id);
    msg(() => f.svc.setStatus(id, 'snoozed', 'system', { snoozeUntil: undefined }), 'Not a valid time.');
    expect(snapshot(id)).toEqual(before);
    f.svc.setStatus(id, 'snoozed', 'system', { snoozeUntil: iso(f.clock.t + HOUR) });
    expect(wake(id)).toBe(f.clock.t + HOUR);
  });
  it('the 409 from-check comes before the wake-time check', () => {
    const id = inbox();
    expect(() => f.svc.setStatus(id, 'snoozed', 'user', { from: 'applied', snoozeUntil: iso(f.clock.t - 1) })).toThrow(ConflictException);
  });
  it('Change... updates only snooze_until: no event, eventId null, statusChangedAt kept; bad times refused', () => {
    const id = inbox(); snooze(id, iso(f.clock.t + HOUR));
    const before = row(id); const n = evs(id).length; f.clock.t += 1000;
    expect(f.svc.setStatus(id, 'snoozed', 'user', { from: 'snoozed', snoozeUntil: iso(f.clock.t + 5 * HOUR) }).eventId).toBeNull();
    expect(evs(id).length).toBe(n);
    expect({ ...row(id), snoozeUntil: null }).toEqual({ ...before, snoozeUntil: null });
    expect(wake(id)).toBe(f.clock.t + 5 * HOUR);
    const kept = snapshot(id);
    msg(() => snooze(id, iso(f.clock.t - 1)), 'Pick a time after now.');
    msg(() => snooze(id, undefined), 'Not a valid time.');
    expect(snapshot(id)).toEqual(kept);
  });
  it('a stale from: snoozed on a woken job is a 409 for Change and for Wake now, nothing written', () => {
    const id = inbox(); snooze(id, iso(f.clock.t + HOUR));
    f.svc.setStatus(id, 'ingested', 'system', { note: 'Back from snooze' }); // what a wake writes
    const before = snapshot(id);
    expect(() => f.svc.setStatus(id, 'snoozed', 'user', { from: 'snoozed', snoozeUntil: iso(f.clock.t + HOUR) })).toThrow(ConflictException);
    expect(() => f.svc.setStatus(id, 'ingested', 'user', { from: 'snoozed' })).toThrow(ConflictException);
    expect(snapshot(id)).toEqual(before);
  });
  it('a move out of snoozed clears the wake time; undoing it restores it (a missing key restores null)', () => {
    for (const to of ['ingested', 'applied', 'done'] as const) {
      const id = inbox(); snooze(id, iso(f.clock.t + 3 * HOUR)); const t = wake(id);
      const { eventId } = f.svc.setStatus(id, to, 'user', to === 'done' ? { outcome: 'Rejected' } : {});
      expect(wake(id), to).toBeNull();
      f.svc.undoMove(id, eventId!);
      expect([row(id).status, wake(id)], to).toEqual(['snoozed', t]);
    }
    const id = inbox(); snooze(id, iso(f.clock.t + HOUR));
    const { eventId } = f.svc.setStatus(id, 'ingested', 'user');
    const u = JSON.parse(last(id).undoJson!); delete u.snoozeUntil;
    f.handle.db.update(statusEvents).set({ undoJson: JSON.stringify(u) }).where(eq(statusEvents.id, eventId!)).run();
    f.svc.undoMove(id, eventId!);
    expect([row(id).status, wake(id)]).toEqual(['snoozed', null]);
  });
  it('undoing the move into snoozed leaves no wake time, even if the stored record names one', () => {
    const id = inbox(); const { eventId } = snooze(id, iso(f.clock.t + HOUR));
    const u = JSON.parse(last(id).undoJson!); u.snoozeUntil = f.clock.t + 9 * HOUR;
    f.handle.db.update(statusEvents).set({ undoJson: JSON.stringify(u) }).where(eq(statusEvents.id, eventId!)).run();
    f.svc.undoMove(id, eventId!);
    expect([row(id).status, wake(id)]).toEqual(['ingested', null]);
  });
  it('an unreadable snoozeUntil in undo_json refuses the undo and restores nothing', () => {
    const id = inbox(); snooze(id, iso(f.clock.t + HOUR));
    const { eventId } = f.svc.setStatus(id, 'ingested', 'user');
    const u = JSON.parse(last(id).undoJson!); u.snoozeUntil = 'soon';
    f.handle.db.update(statusEvents).set({ undoJson: JSON.stringify(u) }).where(eq(statusEvents.id, eventId!)).run();
    const before = snapshot(id);
    expect(() => f.svc.undoMove(id, eventId!)).toThrow(BadRequestException);
    expect(snapshot(id)).toEqual(before);
  });
  it('the I-applied undo (applied -> ingested) leaves no wake time on a job that was snoozed before', () => {
    const id = inbox(); snooze(id, iso(f.clock.t + HOUR)); f.svc.setStatus(id, 'ingested', 'user');
    f.svc.setStatus(id, 'applied', 'user'); f.svc.setStatus(id, 'ingested', 'user');
    expect(wake(id)).toBeNull();
  });
  it('JobSummary.snoozeUntil is the ISO time while snoozed, null otherwise', () => {
    const id = inbox(); expect(summary(id).snoozeUntil).toBeNull();
    snooze(id, iso(f.clock.t + HOUR)); expect(summary(id).snoozeUntil).toBe(iso(f.clock.t + HOUR));
    f.svc.setStatus(id, 'ingested', 'user'); expect(summary(id).snoozeUntil).toBeNull();
  });
  it('property (invariant 11, no wake date): after any sequence of snooze/no wake date/change/move/undo, not snoozed => no time and no flag; snoozed => exactly one of them', () => {
    let seed = 12345; const rnd = (k: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) >> 8) % k; // high bits: an LCG's low bits cycle with a tiny period
    let undoable: { id: number; eventId: number } | null = null;
    const ids = [inbox(), inbox(), inbox()];
    const targets = ['ingested', 'applied', 'screening', 'snoozed', 'done'] as const;
    let sawRestore = false;
    for (let i = 0; i < 400; i++) {
      const id = ids[rnd(ids.length)]; f.clock.t += 1000 + rnd(2000);
      try {
        const op = rnd(6);
        if (op === 0 && undoable) { f.svc.undoMove(undoable.id, undoable.eventId); sawRestore ||= row(undoable.id).status === 'snoozed'; undoable = null; }
        else if (op === 1) f.svc.setStatus(id, 'snoozed', 'user', { from: 'snoozed', snoozeUntil: iso(f.clock.t + HOUR) }); // Change
        else if (op === 4) f.svc.setStatus(id, 'snoozed', 'user', { from: 'snoozed', snoozeForever: true }); // Change to no wake date
        else if (op === 5) { const r = f.svc.setStatus(id, 'snoozed', 'user', { snoozeForever: true }); if (r.eventId !== null) undoable = { id, eventId: r.eventId }; } // snooze with no wake date
        else {
          const to = targets[rnd(targets.length)];
          const r = f.svc.setStatus(id, to, 'user', to === 'done' ? { outcome: 'Rejected' } : {});
          if (r.eventId !== null) undoable = { id, eventId: r.eventId };
        }
      } catch (e) { if (!(e instanceof BadRequestException || e instanceof ConflictException)) throw e; }
      for (const j of ids) {
        const r = row(j);
        expect([r.snoozeUntil !== null, r.snoozeForever].filter(Boolean).length, `step ${i}`).toBe(r.status === 'snoozed' ? 1 : 0);
      }
    }
    expect(sawRestore).toBe(true); // the sequence did undo a move out of snoozed
  });
});
