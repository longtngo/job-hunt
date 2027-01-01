import { Logger } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copy, lessonStats, roleKey, type ClosedReason, type JobCheck, type Status } from '@jh/shared';
import { ActivityService } from '../activity/activity.service';
import { applyRuns, jobs, profile, ratingEvents, runs, statusEvents } from '../db/schema';
import { commentJobs, ratingRows } from '../learning/state';
import { exactCopyOf, lookAlikes, sameRoleJobs } from './jobs.service';
import { parseCheck, parseLast } from './closed';
import { makeFixture, rejectedBy, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => f.cleanup());

const db = () => f.handle.db;
const row = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()!;
const events = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all();
const newest = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(desc(statusEvents.id)).limit(1).get()!;
const ratingsOf = (id: number) => db().select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).orderBy(asc(ratingEvents.id)).all();
const everything = () => [db().select().from(jobs).all(), db().select().from(statusEvents).all(), db().select().from(ratingEvents).all()];

const post = (title = 'Staff Engineer', company = 'Acme') => ({ companyName: company, positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [] });
let n = 0;
/** A job read into To decide. */
function mk(url = `https://a.com/j/${++n}`, title?: string): number {
  const id = f.svc.create([url], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post(title) });
  f.svc.markIngested(id);
  return id;
}
const GONE: ClosedReason = { code: 'gone', status: 404 };
const NOT_ACCEPTING: ClosedReason = { code: 'not_accepting', said: 'No longer accepting applications' };
const CHECK: JobCheck = { result: 'closed' };
/** Closes `id` through the real path, a second after whatever came before. */
function close(id: number, reason: ClosedReason = GONE): number {
  f.clock.t += 1000;
  expect(f.svc.saveCheck(id, row(id).url, CHECK, reason)).toBe('closed');
  return newest(id).id;
}
const entry = (id: number) => f.svc.list().closed?.find((c) => c.jobId === id);
/** A run of Apply for me (removed) that may have sent. */
const maybeApplied = (jobId: number) => db().insert(applyRuns).values({ jobId, state: 'confirm', createdAt: new Date(f.clock.t) }).run();

describe('closing', () => {
  it('moves To decide to Done with the reason, by the system, and keeps the follow-up', () => {
    const a = mk(); const b = mk(); const c = mk();
    f.svc.patch(a, { followUpOn: '2030-01-01', followUpReason: 'call' });
    const eventId = close(a);
    close(b, NOT_ACCEPTING);
    expect(row(a)).toMatchObject({ status: 'done', outcome: 'Abandoned', followUpOn: '2030-01-01', followUpReason: 'call', checkJson: JSON.stringify(CHECK) });
    expect(row(a).checkAt?.getTime()).toBeGreaterThan(0);
    expect(newest(a)).toMatchObject({ fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', undoJson: null, note: 'Post closed: page not found (404).', closedJson: JSON.stringify(GONE) });
    expect(newest(b)).toMatchObject({ note: 'Post closed: No longer accepting applications.' });
    expect(row(c).status).toBe('ingested');
    expect(ratingsOf(a)).toEqual([]);
    expect(eventId).toBeGreaterThan(0);
  });

  it('the note names the stored status, and none without one', () => {
    const a = mk(); const b = mk();
    close(a, { code: 'gone', status: 410 });
    close(b, { code: 'gone' });
    expect(newest(a).note).toBe('Post closed: page not found (410).');
    expect(newest(b).note).toBe('Post closed: page not found.');
  });

  it('lists it in closed newest first, unseen until seen, and nowhere else', () => {
    const a = mk(); const b = mk(); mk();
    const eb = close(b, NOT_ACCEPTING);
    const ea = close(a); // closed last, though added first
    const d = f.svc.list();
    expect(d.closed).toEqual([
      { jobId: a, eventId: ea, at: newest(a).at.toISOString(), reason: GONE, unseen: true },
      { jobId: b, eventId: eb, at: newest(b).at.toISOString(), reason: NOT_ACCEPTING, unseen: true },
    ]);
    expect(d.rejected).toEqual([]);
    const summary = d.jobs.find((j) => j.id === a)!;
    expect(summary).toMatchObject({ appMoved: true });
    expect(summary.ended).toBeUndefined();
    f.svc.markClosedSeen(newest(b).at.toISOString());
    expect(f.svc.list().closed!.map((c) => c.unseen)).toEqual([true, false]);
  });

  it('has an empty closed list with nothing closed', () => {
    mk();
    expect(f.svc.list().closed).toEqual([]);
  });

  it('seen only moves forward, never past now, and refuses a time that is none', () => {
    const at = (t: number) => new Date(t).toISOString();
    const seen = () => db().select().from(profile).get()!.closedSeenAt?.getTime();
    f.svc.markClosedSeen(at(5000));
    f.svc.markClosedSeen(at(4000));
    expect(seen()).toBe(5000);
    f.svc.markClosedSeen(at(6000));
    expect(seen()).toBe(6000);
    f.svc.markClosedSeen(at(f.clock.t + 1e9));
    expect(seen()).toBe(f.clock.t);
    expect(() => f.svc.markClosedSeen('soon')).toThrow('Not a valid time.');
  });

  it('a reason that does not parse still lists the job, as gone, with a warning', () => {
    const a = mk(); const b = mk(); close(a); close(b, NOT_ACCEPTING);
    db().update(statusEvents).set({ closedJson: '{nope' }).where(eq(statusEvents.id, newest(a).id)).run();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const closed = f.svc.list().closed!;
    expect(closed.map((c) => c.reason)).toEqual([NOT_ACCEPTING, { code: 'gone' }]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'closed-reason', eventId: newest(a).id }));
    db().update(statusEvents).set({ closedJson: '{"code":"nonsense"}' }).where(eq(statusEvents.id, newest(a).id)).run();
    expect(f.svc.list().closed![1].reason).toEqual({ code: 'gone' });
    warn.mockRestore();
  });

  it('activity says the app closed it, and history and timeline mark it closed', () => {
    const a = mk(); close(a);
    const act = new ActivityService(f.handle, () => f.clock.t).list().events.filter((e) => e.jobId === a);
    expect(act[0]).toMatchObject({ kind: 'dismiss', who: 'app', text: 'Post closed: page not found (404).', detail: null });
    expect(act.map((e) => e.text)).not.toContain('Passed');
    const d = f.svc.detail(a);
    expect(d.timeline.map((t) => t.closed)).toEqual([undefined, undefined, true]);
    expect(d.doneMove).toBeUndefined();
    expect(() => f.svc.setMoveNote(a, newest(a).id, 'x')).toThrow('This job has moved since you opened it.');
    const ref = f.svc['jobRef'](f.svc['job'](a))!;
    const done = ref.history.find((h) => h.kind === 'done')!;
    expect(done.closed).toBe(true);
    expect(done.ended).toBeUndefined();
    expect(commentJobs(f.handle)).toEqual([]);
  });

  it('a note on a closing is never a comment, even once a comment row marks it', () => {
    const a = mk(); const e = close(a);
    db().insert(ratingEvents).values({ jobId: a, kind: 'comment', by: 'user', statusEventId: e, at: new Date(f.clock.t) }).run();
    expect(commentJobs(f.handle)).toEqual([]);
  });
});

/** What the learner counts. */
const learned = () => { const rows = ratingRows(f.handle); const s = lessonStats(rows, commentJobs(f.handle).map((c) => c.jobId)); return { signals: s.all.filter((l) => l.weight > 0).map((l) => l.signals), weight: s.weight, lessons: s.lessons, comments: commentJobs(f.handle) }; };

describe('answers on a closed job', () => {
  it('Keep out writes closed_ok, takes it off the list and teaches nothing; its Undo puts it back', () => {
    const a = mk(); const b = mk();
    const before = learned();
    const e = close(a); close(b);
    expect(f.svc.okRejected([{ jobId: a, eventId: e }])).toEqual({ cleared: 1 });
    expect(ratingsOf(a).map((r) => [r.kind, r.statusEventId])).toEqual([['closed_ok', e]]);
    expect(f.svc.list().closed!.map((c) => c.jobId)).toEqual([b]);
    expect(row(a).status).toBe('done');
    expect(learned()).toEqual(before);
    expect(() => f.svc.okRejected([{ jobId: a, eventId: e }])).toThrow('That job is no longer in Filtered.');
    expect(f.svc.undoOk([{ jobId: a, eventId: e }])).toEqual({ restored: 1 });
    expect(ratingsOf(a)).toEqual([]);
    expect(entry(a)?.eventId).toBe(e);
    expect(learned()).toEqual(before);
  });

  it('Move to Inbox writes returned, forgets the check, and its Undo restores the closing', () => {
    const a = mk(); const before = learned();
    const e = close(a);
    const at = row(a).statusChangedAt;
    f.clock.t += 1000;
    const back = f.svc.moveBack(a, e);
    expect(row(a)).toMatchObject({ status: 'ingested', outcome: null, checkAt: null, checkJson: null });
    expect(ratingsOf(a).map((r) => [r.kind, r.statusEventId])).toEqual([['returned', back]]);
    expect(f.svc.list().closed).toEqual([]);
    expect(learned()).toEqual(before);
    f.svc.undoMoveBack(a, back);
    expect(row(a)).toMatchObject({ status: 'done', outcome: 'Abandoned', statusChangedAt: at });
    expect(ratingsOf(a)).toEqual([]);
    expect(entry(a)?.eventId).toBe(e);
    expect(learned()).toEqual(before);
  });

  it('the status menu move back counts the same way, and its Undo restores it', () => {
    const a = mk(); const e = close(a);
    f.clock.t += 1000;
    const { eventId } = f.svc.setStatus(a, 'ingested', 'user', { from: 'done' });
    expect(ratingsOf(a).map((r) => r.kind)).toEqual(['returned']);
    expect(row(a)).toMatchObject({ status: 'ingested', checkAt: null, checkJson: null });
    f.svc.undoMove(a, eventId!);
    expect(ratingsOf(a)).toEqual([]);
    expect(entry(a)?.eventId).toBe(e);
  });

  it('a kept-out one moved back by the status menu teaches nothing', () => {
    const a = mk(); const e = close(a);
    f.svc.okRejected([{ jobId: a, eventId: e }]);
    f.svc.setStatus(a, 'ingested', 'user');
    expect(ratingsOf(a).map((r) => r.kind)).toEqual(['closed_ok']);
    expect(row(a).checkJson).toBeNull();
  });

  it('scores with a move back of a closed job are a 400 and nothing is written', () => {
    const a = mk(); const e = close(a);
    const before = everything();
    expect(() => f.svc.moveBack(a, e, { pay: 9 })).toThrow('A closed post is moved back without scores.');
    expect(everything()).toEqual(before);
  });

  it('Keep all takes a low-score, a copy and a closed item together; a repeated or same item is refused', () => {
    db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const low = mk(); const lowE = rejectedBy(f, low, []);
    const orig = mk('https://o.com/1', 'Dev'); const dup = mk('https://o.com/2', 'Dev II');
    seedRun(f, { jobId: dup, kind: 'match', state: 'done', output: { copyOf: orig, confidence: 90, checked: [orig], failed: false } });
    const runId = db().select().from(runs).where(eq(runs.kind, 'match')).get()!.id;
    db().update(jobs).set({ duplicateOf: orig }).where(eq(jobs.id, dup)).run(); // the flag a move always leaves
    f.svc.setStatus(dup, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: runId });
    const dupE = newest(dup).id;
    const c = mk(); const cE = close(c);
    const items = [{ jobId: low, eventId: lowE }, { jobId: dup, eventId: dupE }, { jobId: c, eventId: cE }];
    expect(() => f.svc.okRejected([{ jobId: c, eventId: cE }, { jobId: c, eventId: cE }])).toThrow('That job is no longer in Filtered.');
    expect(() => f.svc.okRejected([{ jobId: c, eventId: cE, same: true }])).toThrow('Only a moved copy can be answered the same job.');
    expect(ratingsOf(c)).toEqual([]);
    expect(f.svc.okRejected(items)).toEqual({ cleared: 3 });
    expect(ratingsOf(low).map((r) => r.kind)).toEqual(['ok']);
    expect(ratingsOf(c).map((r) => r.kind)).toEqual(['closed_ok']);
    expect(f.svc.list()).toMatchObject({ rejected: [] });
    expect(f.svc.undoOk(items)).toEqual({ restored: 3 });
    expect(ratingsOf(c)).toEqual([]);
    expect(entry(c)?.eventId).toBe(cE);
  });

  it('a job no longer Done is not listed, even with the closing still its newest event', () => {
    const a = mk(); const b = mk(); close(a); close(b);
    db().update(jobs).set({ status: 'applied' }).where(eq(jobs.id, a)).run();
    expect(f.svc.list().closed!.map((c) => c.jobId)).toEqual([b]);
  });

  it('each answer after another move is a 409 or refused and writes nothing', () => {
    const a = mk(); const e = close(a);
    f.svc.setStatus(a, 'applied', 'user');
    const before = everything();
    expect(() => f.svc.okRejected([{ jobId: a, eventId: e }])).toThrow('That job is no longer in Filtered.');
    expect(() => f.svc.moveBack(a, e)).toThrow('That job is no longer in Filtered.');
    expect(() => f.svc.undoOk([{ jobId: a, eventId: e }])).toThrow('Too late to undo that.');
    expect(() => f.svc.undoMoveBack(a)).toThrow('Nothing to undo.');
    expect(everything()).toEqual(before);
  });

  it('an archived, re-outcomed or ended closing is not listed and takes no Keep out', () => {
    const a = mk(); const b = mk(); const c = mk();
    const [ea, eb, ec] = [close(a), close(b), close(c)];
    f.svc.patch(a, { archived: true });
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Rejected' });
    f.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned', ending: 'noReply' });
    expect(f.svc.list().closed).toEqual([]);
    for (const [jobId, eventId] of [[a, ea], [b, eb], [c, ec]]) expect(() => f.svc.okRejected([{ jobId, eventId }])).toThrow('That job is no longer in Filtered.');
  });
});

describe('a move made just after the closing landed', () => {
  const moves: [string, Status, object][] = [
    ['Pass', 'done', { outcome: 'Abandoned' }],
    ['Snooze', 'snoozed', {}],
    ['I applied', 'applied', {}],
  ];
  it.each(moves)('%s succeeds as from To decide, and its Undo gives a checkable To decide job', (_name, to, opts) => {
    const a = mk(); const other = mk();
    const before = newest(a);
    f.svc.patch(a, { followUpOn: '2030-01-01', followUpReason: 'call' });
    const e = close(a); close(other);
    f.clock.t += 1000;
    const { eventId } = f.svc.setStatus(a, to, 'user', { ...opts, from: 'ingested' });
    expect(events(a).map((x) => x.id)).not.toContain(e);
    expect(row(a)).toMatchObject({ status: to, checkAt: null, checkJson: null });
    expect(newest(a)).toMatchObject({ fromStatus: 'ingested', toStatus: to, closedJson: null });
    expect(ratingsOf(a).map((r) => r.kind)).toEqual(to === 'done' ? ['pass'] : to === 'applied' ? ['applied'] : []);
    expect(entry(other)).toBeDefined();
    f.svc.undoMove(a, eventId!);
    expect(row(a)).toMatchObject({ status: 'ingested', outcome: null, statusChangedAt: before.at, followUpOn: '2030-01-01', followUpReason: 'call' });
    expect(f.svc.checkable().map((c) => c.id)).toEqual([a]);
  });

  it('the job goes back with the time of the move that put it in To decide, not of when it was added', () => {
    const a = f.svc.create(['https://a.com/j/late'], false).created[0].id;
    seedRun(f, { jobId: a, kind: 'read', state: 'done', output: post() });
    f.clock.t += 60_000;
    f.svc.markIngested(a);
    const ingested = newest(a).at;
    close(a);
    f.clock.t += 1000;
    const { eventId } = f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', from: 'ingested' });
    f.svc.undoMove(a, eventId!);
    expect(row(a).statusChangedAt).toEqual(ingested);
    expect(ingested).not.toEqual(row(a).createdAt);
  });

  it('the closing and every rating row on it go together', () => {
    const a = mk(); const e = close(a);
    db().insert(ratingEvents).values({ jobId: a, kind: 'comment', by: 'user', statusEventId: e, at: new Date(f.clock.t) }).run();
    f.svc.setStatus(a, 'applied', 'user', { from: 'ingested' });
    expect(ratingsOf(a).map((r) => r.kind)).toEqual(['applied']);
  });

  it('a refused move keeps the closing', () => {
    const a = mk(); close(a);
    const before = everything();
    expect(() => f.svc.setStatus(a, 'snoozed', 'user', { from: 'ingested', snoozeUntil: new Date(f.clock.t - 1).toISOString() })).toThrow('Pick a time after now.');
    expect(() => f.svc.setStatus(a, 'done', 'user', { from: 'ingested' })).toThrow('Done needs an outcome');
    expect(everything()).toEqual(before);
  });

  it('after Keep out, an ending, another outcome, an archive or without the from, it is as before', () => {
    const kept = mk(); const ke = close(kept); f.svc.okRejected([{ jobId: kept, eventId: ke }]);
    const ended = mk(); close(ended); f.svc.setStatus(ended, 'done', 'user', { outcome: 'Abandoned', ending: 'withdrew' });
    const out = mk(); close(out); f.svc.setStatus(out, 'done', 'user', { outcome: 'Rejected' });
    const gone = mk(); close(gone); f.svc.patch(gone, { archived: true });
    const before = everything();
    for (const id of [kept, ended, out, gone]) {
      expect(() => f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', from: 'ingested' })).toThrow('This job has moved since you opened it.');
      expect(() => f.svc.setStatus(id, 'applied', 'user', { from: 'ingested' })).toThrow('This job has moved since you opened it.');
    }
    const open = mk(); close(open);
    expect(() => f.svc.setStatus(open, 'ingested', 'user', { from: 'ingested' })).toThrow('This job has moved since you opened it.');
    expect(events(open).at(-1)).toMatchObject({ toStatus: 'done' });
    expect(everything()[1]).toHaveLength(before[1].length + 3); // only the last job's own events were added
  });

  it('a move made from Filtered (from done) keeps the closing in the history', () => {
    const a = mk(); const e = close(a);
    f.svc.setStatus(a, 'applied', 'user', { from: 'done' });
    expect(events(a).map((x) => x.id)).toContain(e);
    expect(row(a).status).toBe('applied');
  });

  it('a system move with from ingested leaves the closing', () => {
    const a = mk(); close(a);
    expect(() => f.svc.setStatus(a, 'applied', 'system', { from: 'ingested' })).toThrow('This job has moved since you opened it.');
  });
});

describe('the stored check and round line', () => {
  it.each([
    ['{"result":"open"}', { result: 'open' }],
    ['{"result":"nonsense"}', null],
    ['{"result":"error","tries":"1"}', null],
    ['{', null],
    [null, null],
  ])('check %s', (raw, want) => expect(parseCheck(raw)).toEqual(want));

  it('a wrongly typed rest makes the round line unreadable', () => {
    const line = { at: 'x', checked: 0, closed: 0, failed: false };
    expect(parseLast(JSON.stringify(line))).toEqual(line);
    expect(parseLast(JSON.stringify({ ...line, restUntil: 5 }))).toBeNull();
  });
});

describe('a follow-up set just after the closing landed', () => {
  it('takes the closing back like a move, and patching the old value back leaves a To decide job', () => {
    const a = mk(); const other = mk();
    const before = newest(a);
    const e = close(a); close(other);
    f.svc.patch(a, { followUpOn: '2030-01-01', from: 'ingested' });
    expect(events(a).map((x) => x.id)).not.toContain(e);
    expect(row(a)).toMatchObject({ status: 'ingested', outcome: null, statusChangedAt: before.at, checkAt: null, checkJson: null, followUpOn: '2030-01-01' });
    expect(entry(other)).toBeDefined();
    f.svc.patch(a, { followUpOn: null });
    expect(row(a)).toMatchObject({ status: 'ingested', followUpOn: null, followUpReason: null });
    expect(f.svc.checkable().map((c) => c.id)).toEqual([a]);
  });

  it('without from, a closed job stays finished and the follow-up is refused', () => {
    const a = mk(); close(a);
    const before = everything();
    expect(() => f.svc.patch(a, { followUpOn: '2030-01-01' })).toThrow('A finished job has no follow-up.');
    expect(() => f.svc.patch(a, { followUpReason: 'call' })).toThrow('A finished job has no follow-up.');
    expect(everything()).toEqual(before);
  });

  it('the Undo, sent with from too, works even when the post closed again in between', () => {
    const a = mk();
    f.svc.patch(a, { followUpOn: '2030-01-01' });
    f.svc.patch(a, { followUpOn: '2030-02-02' });
    close(a);
    f.svc.patch(a, { followUpOn: '2030-01-01', from: 'ingested' });
    expect(row(a)).toMatchObject({ status: 'ingested', followUpOn: '2030-01-01' });
  });

  it('a reason alone does the same', () => {
    const a = mk();
    f.svc.patch(a, { followUpOn: '2030-01-01' });
    close(a);
    f.svc.patch(a, { followUpReason: 'call', from: 'ingested' });
    expect(row(a)).toMatchObject({ status: 'ingested', followUpOn: '2030-01-01', followUpReason: 'call' });
  });

  it('a refused patch keeps the closing', () => {
    const a = mk(); close(a);
    const before = everything();
    expect(() => f.svc.patch(a, { followUpOn: '2030-01-01', notes: 'mine', notesWas: 'other', from: 'ingested' })).toThrow(copy.notesClash);
    expect(() => f.svc.patch(a, { followUpOn: null, followUpReason: 'call', from: 'ingested' })).toThrow('Set a follow-up date first');
    expect(() => f.svc.patch(a, { followUpOn: '2030-01-01', archived: true, from: 'ingested' })).toThrow('Restore the job first.');
    expect(everything()).toEqual(before);
  });

  it('clearing, notes and archive leave the closing', () => {
    const a = mk(); const e = close(a);
    f.svc.patch(a, { followUpOn: null });
    f.svc.patch(a, { notes: 'mine' });
    f.svc.patch(a, { archived: true });
    expect(newest(a).id).toBe(e);
    expect(row(a).status).toBe('done');
  });

  it('after Keep out, an ending, another outcome or a pass it is still refused', () => {
    const kept = mk(); const ke = close(kept); f.svc.okRejected([{ jobId: kept, eventId: ke }]);
    const ended = mk(); close(ended); f.svc.setStatus(ended, 'done', 'user', { outcome: 'Abandoned', ending: 'withdrew' });
    const out = mk(); close(out); f.svc.setStatus(out, 'done', 'user', { outcome: 'Rejected' });
    const passed = mk(); f.svc.setStatus(passed, 'done', 'user', { outcome: 'Abandoned' });
    const before = everything();
    for (const id of [kept, ended, out, passed]) expect(() => f.svc.patch(id, { followUpOn: '2030-01-01' })).toThrow('A finished job has no follow-up.');
    expect(everything()).toEqual(before);
  });
});

describe('checkable and saveCheck', () => {
  it('leaves out every job that is not eligible, oldest base first, with its title and last check', () => {
    const a = mk('https://a.com/e/1', 'One'); const b = mk('https://a.com/e/2', 'Two');
    const pasted = mk(); db().update(jobs).set({ sourceText: 'x' }).where(eq(jobs.id, pasted)).run();
    const starting = f.svc.create(['https://a.com/e/init'], false).created[0].id;
    const hand = mk(); db().update(jobs).set({ url: '' }).where(eq(jobs.id, hand)).run();
    const ftp = mk(); db().update(jobs).set({ url: 'ftp://x.com/1' }).where(eq(jobs.id, ftp)).run();
    const maybe = mk(); maybeApplied(maybe);
    const archived = mk(); f.svc.patch(archived, { archived: true });
    const moved = mk(); f.svc.moveBack(moved, close(moved));
    db().update(jobs).set({ checkAt: new Date(f.clock.t + 10_000), checkJson: '{"result":"open"}' }).where(eq(jobs.id, a)).run();
    db().update(jobs).set({ checkJson: '{"result":"nonsense"}' }).where(eq(jobs.id, b)).run();
    expect(f.svc.checkable()).toEqual([
      { id: b, url: 'https://a.com/e/2', title: 'Two', base: expect.any(Number), check: null, readAt: expect.any(Number) },
      { id: a, url: 'https://a.com/e/1', title: 'One', base: f.clock.t + 10_000, check: { result: 'open' }, readAt: expect.any(Number) },
    ]);
    expect(new Set([starting, hand, ftp, maybe, archived, moved, pasted]).size).toBe(7);
  });

  it('takes the newest done read as the base, then the creation time', () => {
    const read = mk(); const bare = mk();
    db().delete(runs).where(eq(runs.jobId, bare)).run();
    db().update(runs).set({ finishedAt: new Date(f.clock.t + 500) }).where(eq(runs.jobId, read)).run();
    const got = new Map(f.svc.checkable().map((c) => [c.id, c]));
    expect(got.get(read)).toMatchObject({ base: f.clock.t + 500, readAt: f.clock.t + 500 });
    expect(got.get(bare)).toMatchObject({ base: row(bare).createdAt.getTime(), title: null, readAt: null });
  });

  it('reads in the same number of statements for 2 jobs and for 20', () => {
    const count = () => {
      let q = 0;
      const prep = f.handle.sqlite.prepare.bind(f.handle.sqlite);
      const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((s: string) => { q++; return prep(s); }) as typeof f.handle.sqlite.prepare);
      f.svc.checkable();
      spy.mockRestore();
      return q;
    };
    mk(); mk();
    const two = count();
    for (let i = 0; i < 18; i++) mk();
    expect(count()).toBe(two);
  });

  const skips: [string, (id: number) => void][] = [
    ['applied', (id) => f.svc.setStatus(id, 'applied', 'user')],
    ['snoozed', (id) => f.svc.setStatus(id, 'snoozed', 'user')],
    ['passed', (id) => f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' })],
    ['archived', (id) => f.svc.patch(id, { archived: true })],
    ['maybe applied', (id) => maybeApplied(id)],
    ['url changed', (id) => db().update(jobs).set({ url: 'https://else.com/1' }).where(eq(jobs.id, id)).run()],
    ['off', () => db().update(profile).set({ closedEveryHours: null }).run()],
    ['closed earlier', (id) => f.svc.moveBack(id, close(id))],
    ['pasted', (id) => db().update(jobs).set({ sourceText: 'x' }).where(eq(jobs.id, id)).run()],
  ];
  it.each(skips)('skips a job that is %s, writing nothing', (_name, change) => {
    const a = mk(); const other = mk();
    const url = row(a).url;
    change(a);
    const before = everything();
    expect(f.svc.saveCheck(a, url, CHECK, GONE)).toBe('skipped');
    expect(f.svc.saveCheck(a, url, { result: 'error' })).toBe('skipped');
    expect(everything()).toEqual(before);
    if (_name !== 'off') expect(f.svc.saveCheck(other, row(other).url, { result: 'open' })).toBe('saved');
  });

  it('saves a result without moving the job', () => {
    const a = mk();
    expect(f.svc.saveCheck(a, row(a).url, { result: 'unsure', why: 'no-rule' })).toBe('saved');
    expect(row(a)).toMatchObject({ status: 'ingested', checkJson: '{"result":"unsure","why":"no-rule"}' });
    expect(row(a).checkAt?.getTime()).toBe(f.clock.t);
    expect(events(a)).toHaveLength(2);
  });
});

describe('what a job says about its own check', () => {
  it('postCheck shows open, signed_out and blocked while in To decide, and nothing else', () => {
    const a = mk();
    expect(f.svc.detail(a).postCheck).toBeUndefined();
    for (const result of ['open', 'signed_out', 'blocked'] as const) {
      f.svc.saveCheck(a, row(a).url, { result });
      expect(f.svc.detail(a).postCheck).toEqual({ result, at: new Date(f.clock.t).toISOString() });
    }
    for (const result of ['unsure', 'error', 'closed'] as const) {
      f.svc.saveCheck(a, row(a).url, { result });
      expect(f.svc.detail(a).postCheck).toBeUndefined();
    }
    f.svc.saveCheck(a, row(a).url, { result: 'open' });
    f.svc.setStatus(a, 'applied', 'user');
    expect(f.svc.detail(a).postCheck).toBeUndefined();
  });

  it('closedBefore names the earlier closing only once the job is back in To decide', () => {
    const a = mk(); const e = close(a);
    const at = newest(a).at.toISOString();
    expect(f.svc.detail(a).closedBefore).toBeUndefined();
    f.svc.moveBack(a, e);
    expect(f.svc.detail(a).closedBefore).toEqual({ reason: GONE, at });
    f.svc.setStatus(a, 'applied', 'user');
    expect(f.svc.detail(a).closedBefore).toBeUndefined();
    expect(f.svc.detail(mk()).closedBefore).toBeUndefined();
  });

  it('linkedinUnchecked counts the To decide LinkedIn jobs read signed out, until the login is ok', () => {
    const li = (i: number) => mk(`https://www.linkedin.com/jobs/view/${i}`);
    const a = li(1); const b = li(2); const c = li(3); const d = li(4); const other = mk();
    for (const id of [a, b, c, other]) f.svc.saveCheck(id, row(id).url, { result: 'signed_out' });
    f.svc.saveCheck(d, row(d).url, { result: 'open' });
    f.svc.patch(c, { archived: true });
    expect(f.svc.list().linkedinUnchecked).toBe(2);
    db().update(profile).set({ linkedinLogin: 'expired' }).run();
    expect(f.svc.list().linkedinUnchecked).toBe(2);
    db().update(profile).set({ linkedinLogin: 'ok' }).run();
    expect(f.svc.list().linkedinUnchecked).toBeUndefined();
  });
});

describe('pasted text', () => {
  it('forgets what the last check said, so nothing counts it as unchecked for good', async () => {
    const a = mk('https://www.linkedin.com/jobs/view/77');
    f.svc.saveCheck(a, row(a).url, { result: 'signed_out' });
    db().update(profile).set({ linkedinLogin: 'expired' }).run();
    expect(f.svc.list().linkedinUnchecked).toBe(1);
    await f.svc.setSource(a, { text: 'the post, pasted' });
    expect(row(a)).toMatchObject({ checkAt: null, checkJson: null });
    expect(f.svc.list().linkedinUnchecked).toBeUndefined();
    expect(f.svc.detail(a).postCheck).toBeUndefined();
  });
});

describe('a closed job as an original', () => {
  const role = roleKey('acme', 'Staff Engineer')!;
  const runsOf = (id: number) => db().select().from(runs).where(eq(runs.jobId, id)).orderBy(asc(runs.id)).all();
  const log = new Logger('t');
  const found = () => sameRoleJobs(db(), 'Staff Engineer', role, runsOf, log).map((j) => j.id);
  // a `me` that is none of the rows, asking under another title
  const company = () => lookAlikes(db(), { ...row(1), id: 0, url: '', urlKey: '' }, { ...post(), positionTitle: 'Other title' }, [], runsOf, log).looks.map((l) => l.id);

  it('is offered to no copy check or search while its newest event is the closing, and again once applied', () => {
    const a = mk(); const b = mk(); const e = close(a);
    expect(found()).toEqual([b]);
    expect(company()).toEqual([b]);
    expect(exactCopyOf(db(), row(b), post(), runsOf(b), runsOf, log)).toBeUndefined();
    expect([...f.svc.roleIndex().keys()]).toHaveLength(1);
    f.svc.okRejected([{ jobId: a, eventId: e }]);
    expect(found()).toEqual([b]);
    f.svc.patch(b, { archived: true });
    db().delete(runs).where(eq(runs.jobId, b)).run();
    expect([...f.svc.roleIndex().keys()]).toEqual([]);
    f.svc.setStatus(a, 'applied', 'user');
    expect(found()).toEqual([a]);
    expect(company()).toEqual([a]);
    expect([...f.svc.roleIndex().keys()]).toHaveLength(1);
  });

  it.each<[string, object]>([
    ['Rejected', { outcome: 'Rejected' }],
    ['I withdrew', { outcome: 'Abandoned', ending: 'withdrew' }],
    ['No reply', { outcome: 'Abandoned', ending: 'noReply' }],
  ])('is an original again once the person finishes it as their own: %s', (_n, finish) => {
    const a = mk(); const b = mk(); close(a);
    expect(found()).toEqual([b]);
    f.svc.setStatus(a, 'done', 'user', { from: 'done', ...finish } as never);
    expect(found()).toEqual([a, b]);
    expect(exactCopyOf(db(), row(b), post(), runsOf(b), runsOf, log)).toBe(a);
    db().delete(runs).where(eq(runs.jobId, b)).run();
    expect([...f.svc.roleIndex().keys()]).toHaveLength(1);
  });
});
