import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@jh/shared';
import { ActivityService } from '../activity/activity.service';
import { profile, ratingEvents } from '../db/schema';
import { ReaderError } from '../reader/page-reader';
import { world, type World } from './returned-copy.kit';

const SHUT = { code: 'removed', said: 'Sorry, this job was removed' } as const;
const SCORED = 'read match screen research score posts';

let w: World;
beforeEach(async () => { vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined); w = await world(); });
afterEach(async () => {
  // Whatever a test did: nothing is left to run on a finished job, and every row still points at one that exists.
  await w.idle();
  for (const j of w.svc.list().jobs.filter((x) => x.status === 'done')) expect(live(j.id)).toEqual([]);
  expect(w.fk()).toEqual([]);
  await w.end();
  vi.restoreAllMocks();
});

const nextId = () => (w.h.sqlite.prepare('select coalesce(max(id),0)+1 as n from jobs').get() as { n: number }).n;
/** Adds a link whose first read says the post is closed. */
const addShut = async (title: string) => { w.shut.set(nextId(), SHUT); return w.add(title); };
const live = (id: number) => w.runs(id).filter((r) => r.state === 'queued' || r.state === 'running').map((r) => r.kind);
/** The kinds that ran to their end, oldest first. */
const ran = (id: number) => w.runs(id).filter((r) => r.state === 'done').map((r) => r.kind).join(' ');
const path = (id: number) => w.events(id).map((e) => `${e.toStatus}${e.closedJson ? ' (closed)' : ''}`).join(', ');
const score = (id: number) => w.svc.detail(id).score;
const closedIds = () => w.svc.list().closed!.map((c) => c.jobId);
const CLOSED = 'initialized, ingested, done (closed)';

describe('a post already closed when it is read', () => {
  it('goes to Filtered with its reason after the read alone, and the job beside it is scored', async () => {
    const [a, b] = [await addShut('One'), await w.add('Two')];
    expect([w.st(a), path(a), ran(a)]).toEqual(['done>-', CLOSED, 'read']);
    expect(w.svc.list().closed).toEqual([{ jobId: a, eventId: w.last(a).id, at: w.last(a).at.toISOString(), reason: SHUT, unseen: true }]);
    expect([w.row(a).outcome, w.row(a).checkJson]).toEqual(['Abandoned', '{"result":"closed"}']);
    expect(w.h.db.select().from(ratingEvents).all()).toEqual([]); // teaches nothing
    const said = new ActivityService(w.h, w.now).list().events.filter((e) => e.jobId === a && e.kind !== 'ai').map((e) => [e.who, e.text]);
    expect(said).toEqual([['app', copy.closedPost.note(SHUT)], ['you', copy.linkAdded]]);
    expect([w.st(b), ran(b), score(b)]).toEqual(['ingested>-', SCORED, 8]);
  });

  it('with the still-open check off it goes on as any other, a copy as a copy', async () => {
    w.h.db.update(profile).set({ closedEveryHours: null }).run();
    const a = await addShut('One');
    expect([w.st(a), path(a), ran(a), w.row(a).checkJson]).toEqual(['ingested>-', 'initialized, ingested', SCORED, null]);
    const b = await addShut('One');
    expect([w.st(b), path(b), closedIds()]).toEqual([`done>${a}`, 'initialized, done', []]);
  });

  it('text pasted while it was read wins', async () => {
    w.hold.add('1:read');
    const a = await addShut('One');
    await w.svc.setSource(a, { text: 'the post' });
    w.release();
    await w.idle();
    expect([w.st(a), score(a), closedIds()]).toEqual(['ingested>-', 8, []]);
  });

  it('a research asked for while it was read does not run', async () => {
    w.hold.add('1:read');
    const a = await addShut('One');
    w.svc.run(a, 'research');
    w.release();
    await w.idle();
    expect([w.st(a), ran(a), live(a)]).toEqual(['done>-', 'read', []]);
  });

  it('a retry after a failed read closes it too', async () => {
    w.fail.set('1:read', new ReaderError('site_blocked'));
    const a = await w.add('One');
    expect([w.st(a), ran(a)]).toEqual(['initialized>-', '']);
    w.shut.set(a, SHUT);
    w.svc.run(a, 'read');
    await w.idle();
    expect([w.st(a), path(a), ran(a)]).toEqual(['done>-', CLOSED, 'read']);
  });

  it('read again in To decide it stays there: the still-open check covers it', async () => {
    const a = await w.add('One');
    w.shut.set(a, SHUT);
    w.svc.run(a, 'read');
    await w.idle();
    expect([w.st(a), path(a), closedIds()]).toEqual(['ingested>-', 'initialized, ingested', []]);
  });

  it('a copy that waits for Same or Different, read again, still waits', async () => {
    w.verdicts.set('2:1', { verdict: 'same', confidence: 40 });
    const [a, b] = [await w.add('One'), await w.add('One')];
    expect(w.st(b)).toBe(`initialized>${a}`);
    w.shut.set(b, SHUT);
    w.svc.run(b, 'read');
    await w.idle();
    expect([w.st(b), path(b), closedIds()]).toEqual([`initialized>${a}`, 'initialized', []]);
  });

  it('a research asked for while a waiting copy is read again still runs', async () => {
    w.verdicts.set('2:1', { verdict: 'same', confidence: 40 });
    const [a, b] = [await w.add('One'), await w.add('One')];
    expect(w.st(b)).toBe(`initialized>${a}`);
    w.shut.set(b, SHUT);
    w.hold.add(`${b}:read`);
    w.svc.run(b, 'read');
    w.svc.run(b, 'research');
    w.release();
    await w.idle();
    expect([w.st(b), w.runs(b, 'research').filter((r) => r.state === 'done').length, closedIds()]).toEqual([`initialized>${a}`, 1, []]);
  });

  it('archived and restored it runs nothing more', async () => {
    const a = await addShut('One');
    w.svc.patch(a, { archived: true });
    w.svc.patch(a, { archived: false });
    await w.idle();
    expect([w.st(a), ran(a), closedIds()]).toEqual(['done>-', 'read', [a]]);
  });

  it('a Pass from a view of To decide drawn before the closing counts as the pass', async () => {
    const a = await addShut('One');
    w.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned', from: 'ingested' });
    await w.idle();
    expect([path(a), ran(a), closedIds()]).toEqual(['initialized, ingested, done', 'read', []]);
  });

  it('leaves the open job it is a copy of, and a later copy of a closed post is scored', async () => {
    const open = await w.add('One');
    const a = await addShut('One');
    await w.round();
    expect([w.st(open), score(open), w.st(a)]).toEqual(['ingested>-', 8, 'done>-']);
    w.dflt({ verdict: 'different', confidence: 95 });
    const z = await addShut('Zed');
    w.verdicts.set(`${z + 1}:${z}`, { verdict: 'same', confidence: 95 });
    const y = await w.add('Zed');
    await w.round();
    expect([w.st(z), w.st(y), score(y)]).toEqual(['done>-', 'ingested>-', 8]);
  });

  it('a copy put aside for a job whose own read then says closed comes back, and goes aside again when that job is moved back', async () => {
    w.fail.set('1:research', new ReaderError('site_blocked'));
    const [a, b] = [await w.add('One'), await w.add('One')];
    expect([w.st(a), w.st(b)]).toEqual(['initialized>-', `done>${a}`]);
    w.shut.set(a, SHUT);
    w.svc.run(a, 'read');
    await w.idle();
    expect(w.st(a)).toBe('done>-');
    await w.round();
    expect([w.st(b), score(b)]).toEqual(['ingested>-', 8]);
    w.svc.moveBack(a, w.last(a).id);
    await w.idle();
    expect([w.st(a), w.st(b)]).toEqual(['ingested>-', `done>${a}`]);
  });
});
