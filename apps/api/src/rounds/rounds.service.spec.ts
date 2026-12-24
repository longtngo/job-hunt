import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobs, runs, statusEvents } from '../db/schema';
import { makeFixture, type Fixture } from '../jobs/test-helpers';
import { RoundsService } from './rounds.service';

let f: Fixture;
let svc: RoundsService;
beforeEach(async () => {
  f = await makeFixture();
  svc = new RoundsService(f.handle, f.enq, f.svc);
});
afterEach(() => f.cleanup());

const mk = () => f.svc.create(['https://a.com/j/1'], false).created[0].id;
const jobAt = (status: 'screening' | 'offered' | 'initialized' | 'applied' | 'interviewing') => {
  const id = mk();
  f.handle.db.update(jobs).set({ status }).where(eq(jobs.id, id)).run();
  return id;
};
const status = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.status;
/** Status moves only: the creation event ("Link added", from null) is not a move. */
const events = (id: number) => f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().filter((e) => e.fromStatus !== null);

describe('add', () => {
  it.each(['initialized', 'applied', 'screening'] as const)('moves a %s job to interviewing with a user event', (s) => {
    const id = jobAt(s);
    const r = svc.add(id, { kind: 'Phone', people: [] });
    expect(r).toMatchObject({ n: 1, kind: 'Phone', scheduledAt: null, people: [], notes: '', outcome: null });
    expect(status(id)).toBe('interviewing');
    expect(events(id)).toMatchObject([{ fromStatus: s, toStatus: 'interviewing' }]);
  });

  it('keeps a follow-up that is due, and its words', () => {
    const id = jobAt('screening');
    f.handle.db.update(jobs).set({ followUpOn: '2000-01-01', followUpReason: 'ask Sam about the panel' }).where(eq(jobs.id, id)).run();
    svc.add(id, { kind: 'Phone', people: [] });
    expect(status(id)).toBe('interviewing');
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()).toMatchObject({ followUpOn: '2000-01-01', followUpReason: 'ask Sam about the panel' });
  });

  it('leaves interviewing/offered unchanged and writes no event', () => {
    for (const s of ['interviewing', 'offered'] as const) {
      const id = f.svc.create([`https://b.com/${s}`], false).created[0].id;
      f.handle.db.update(jobs).set({ status: s }).where(eq(jobs.id, id)).run();
      svc.add(id, { kind: 'Onsite', people: [] });
      expect(status(id)).toBe(s);
      expect(events(id)).toEqual([]);
    }
  });

  it('a snoozed job stays snoozed when a round is added, and writes no status event', () => {
    const id = mk(); f.svc.markIngested(id); f.svc.setStatus(id, 'snoozed', 'user');
    const n0 = events(id).length;
    expect(svc.add(id, { kind: 'Phone', people: [] })).toMatchObject({ n: 1 });
    expect(status(id)).toBe('snoozed');
    expect(events(id).length).toBe(n0);
  });

  it('numbers rounds per job (max+1) and stores people as given', () => {
    const a = jobAt('screening');
    const b = f.svc.create(['https://b.com/j/2'], false).created[0].id;
    const people = [{ name: 'Ann', role: 'EM', linkedinUrl: 'https://www.linkedin.com/in/ann' }];
    expect(svc.add(a, { kind: 'a', people }).n).toBe(1);
    expect(svc.add(a, { kind: 'b', people: [], scheduledAt: '2030-01-01T10:00:00.000Z' })).toMatchObject({ n: 2, scheduledAt: '2030-01-01T10:00:00.000Z' });
    expect(svc.add(b, { kind: 'c', people: [] }).n).toBe(1);
    expect(f.svc.detail(a).rounds).toMatchObject([{ n: 1, people }, { n: 2 }]);
  });

  it('404s an unknown job and creates nothing', () => {
    expect(() => svc.add(999, { kind: 'x', people: [] })).toThrow(NotFoundException);
  });

  it('rolls the round back when the status move fails', () => {
    const id = jobAt('screening');
    const boom = Object.create(f.svc) as typeof f.svc;
    boom.setStatus = () => { throw new Error('boom'); };
    expect(() => new RoundsService(f.handle, f.enq, boom).add(id, { kind: 'x', people: [] })).toThrow('boom');
    expect(f.svc.detail(id).rounds).toEqual([]);
  });
});

describe('patch', () => {
  it('updates fields, replaces people, and sets outcome', () => {
    const id = jobAt('interviewing');
    const r = svc.add(id, { kind: 'a', people: [{ name: 'A' }] });
    const p = svc.patch(r.id, { kind: 'b', notes: 'n', people: [{ name: 'B' }], outcome: 'Passed', scheduledAt: '2030-01-01T10:00:00.000Z' });
    expect(p).toEqual({ id: r.id, n: 1, kind: 'b', notes: 'n', people: [{ name: 'B' }], outcome: 'Passed', scheduledAt: '2030-01-01T10:00:00.000Z' });
    expect(svc.patch(r.id, { scheduledAt: null })).toMatchObject({ scheduledAt: null, kind: 'b', outcome: 'Passed' });
  });
  it('404s unknown round', () => expect(() => svc.patch(9, { kind: 'x' })).toThrow(NotFoundException));
});

describe('research', () => {
  it('enqueues a round run with roundId and returns the run id', () => {
    const id = jobAt('interviewing');
    const r = svc.add(id, { kind: 'a', people: [] });
    f.calls.length = 0;
    expect(svc.research(r.id)).toEqual({ runId: 1 });
    expect(f.calls).toEqual([{ jobId: id, kind: 'round', roundId: r.id }]);
  });
  it('refuses a round of an archived job, enqueuing nothing; a live job\'s round still queues', () => {
    const [arch, live] = [jobAt('interviewing'), f.svc.create(['https://b.com/j/2'], false).created[0].id];
    const [a, b] = [svc.add(arch, { kind: 'a', people: [] }), svc.add(live, { kind: 'b', people: [] })];
    f.svc.patch(arch, { archived: true });
    f.calls.length = 0;
    expect(() => svc.research(a.id)).toThrow(new BadRequestException('Restore the job first'));
    expect(f.calls).toEqual([]);
    svc.research(b.id);
    expect(f.calls).toEqual([{ jobId: live, kind: 'round', roundId: b.id }]);
  });
  it('404s unknown round and enqueues nothing', () => {
    expect(() => svc.research(9)).toThrow(NotFoundException);
    expect(f.calls).toEqual([]);
  });
});

describe('remove', () => {
  const runFor = (jobId: number, roundId: number | null, state: string) =>
    f.handle.db.insert(runs).values({ jobId, roundId, kind: roundId === null ? 'score' : 'round', state, createdAt: new Date(f.clock.t) }).returning({ id: runs.id }).get().id;
  const runIds = () => f.handle.db.select({ id: runs.id }).from(runs).all().map((r) => r.id);

  it('deletes the round and its finished runs; other rounds and the job\'s own runs stay', () => {
    const id = jobAt('interviewing');
    const a = svc.add(id, { kind: 'a', people: [] });
    const b = svc.add(id, { kind: 'b', people: [] });
    runFor(id, a.id, 'done');
    runFor(id, a.id, 'failed');
    const keepB = runFor(id, b.id, 'done');
    const keepJob = runFor(id, null, 'done');
    svc.remove(a.id);
    expect(f.svc.detail(id).rounds.map((r) => r.id)).toEqual([b.id]);
    expect(runIds()).toEqual([keepB, keepJob]);
  });

  it.each(['queued', 'running'])('refuses while a %s run researches the round, and deletes nothing', (state) => {
    const id = jobAt('interviewing');
    const r = svc.add(id, { kind: 'a', people: [] });
    const run = runFor(id, r.id, state);
    expect(() => svc.remove(r.id)).toThrow(ConflictException);
    expect(f.svc.detail(id).rounds.map((x) => x.id)).toEqual([r.id]);
    expect(runIds()).toEqual([run]);
  });

  it('404s unknown round', () => expect(() => svc.remove(9)).toThrow(NotFoundException));

  it('renumbers the job\'s remaining rounds 1..N in order, so the next one is N+1; another job\'s rounds keep theirs', () => {
    const id = jobAt('interviewing');
    const other = f.svc.create(['https://b.com/j/2'], false).created[0].id;
    const soon = new Date(f.clock.t + 86_400_000).toISOString();
    const [, b] = ['a', 'b', 'c', 'd'].map((kind) => svc.add(id, { kind, people: [], ...(kind === 'c' && { scheduledAt: soon }) }));
    svc.add(other, { kind: 'x', people: [] });
    svc.add(other, { kind: 'y', people: [] });
    svc.remove(b.id);
    expect(f.svc.detail(id).rounds.map((r) => [r.n, r.kind])).toEqual([[1, 'a'], [2, 'c'], [3, 'd']]);
    expect(f.svc.list().jobs.find((j) => j.id === id)?.nextRound).toMatchObject({ n: 2, kind: 'c' }); // the board's "Next" chip
    expect(svc.add(id, { kind: 'e', people: [] }).n).toBe(4);
    expect(f.svc.detail(other).rounds.map((r) => r.n)).toEqual([1, 2]);
  });

  it('a refused delete renumbers nothing', () => {
    const id = jobAt('interviewing');
    const [a, b] = ['a', 'b', 'c'].map((kind) => svc.add(id, { kind, people: [] }));
    runFor(id, a.id, 'running');
    expect(() => svc.remove(a.id)).toThrow(ConflictException);
    expect(f.svc.detail(id).rounds.map((r) => r.n)).toEqual([1, 2, 3]);
    expect(b.n).toBe(2);
  });
});

describe('summary agreement', () => {
  it('roundCount and nextRound follow what was written; Pending stays upcoming, Passed does not', () => {
    const id = jobAt('interviewing');
    const t = new Date(f.clock.t + 86_400_000).toISOString();
    const r = svc.add(id, { kind: 'a', people: [], scheduledAt: t });
    expect(f.svc.list().jobs[0]).toMatchObject({ roundCount: 1, nextRound: { n: 1, kind: 'a', scheduledAt: t } });
    svc.patch(r.id, { outcome: 'Pending' });
    expect(f.svc.list().jobs[0].nextRound?.n).toBe(1);
    svc.patch(r.id, { outcome: 'Passed' });
    expect(f.svc.list().jobs[0].nextRound).toBeUndefined();
  });
});
