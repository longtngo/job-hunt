import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Look } from '@jh/shared';
import { ActivityService } from '../activity/activity.service';
import { applyRuns, chatMessages, duplicateAnswers, jobPosts, jobs, profile, ratingEvents, resumeDrafts, rounds, statusEvents } from '../db/schema';
import { foldsOf } from './duplicates';
import { foldKit, type Kit } from './folds.kit';
import { copySkip, matchOutput } from './jobs.service';
import { tick, world } from './returned-copy.kit';
import { makeFixture, scoreOut, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
let db: Kit['db'], at: Kit['at'], job: Kit['job'], event: Kit['event'], patch: Kit['patch'], matchRun: Kit['matchRun'], answer: Kit['answer'], moved: Kit['moved'], passed: Kit['passed'], renamed: Kit['renamed'];
beforeEach(async () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  f = await makeFixture();
  ({ db, at, job, event, patch, matchRun, answer, moved, passed, renamed } = foldKit(f));
});
afterEach(() => { f.cleanup(); vi.restoreAllMocks(); });

const row = (id: number) => db().select().from(jobs).where(eq(jobs.id, id)).get()!;
const events = (id: number) => db().select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(statusEvents.id).all();
const answers = () => db().select().from(duplicateAnswers).orderBy(duplicateAnswers.id).all();
const folded = () => [...foldsOf(f.handle).keys()].sort((a, b) => a - b);
/** Every table but the runs and the skill matches, which finish or are cut in between. */
const snapshot = () => Object.fromEntries((f.handle.sqlite.prepare("select name from sqlite_master where type = 'table' and name not in ('runs', 'skill_matches', 'sqlite_sequence') order by name").all() as { name: string }[])
  .map((t) => [t.name, f.handle.sqlite.prepare(`select * from "${t.name}"`).all()]));
/** Every step after the read done: unfolded, the job goes straight to To decide. */
const stepsDone = (jobId: number) => {
  seedRun(f, { jobId, kind: 'screen', state: 'done', output: { obviousMisfit: false, reason: '' } });
  seedRun(f, { jobId, kind: 'research', state: 'done', output: { client: null, facts: [] } });
  seedRun(f, { jobId, kind: 'score', state: 'done', output: scoreOut(8) });
};
const lineOn = () => db().update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
const dismissLowScore = (jobId: number) => {
  lineOn();
  f.scoreDone(jobId, 2);
  expect(events(jobId).at(-1)!.dismissScore).toBe(2);
};
const look = (id: number, o: Partial<Look> = {}): Look => ({ id, exact: false, via: 'ai', verdict: 'same', confidence: 90, ...o });
const out = (copyOf: number, looks: Look[]) => ({ copyOf, checked: looks.map((l) => l.id), failed: false, confidence: 90, looks });
const postOn = (owner: number, copy: number, set: Partial<typeof jobPosts.$inferInsert> = {}) => db().insert(jobPosts)
  .values({ jobId: owner, url: row(copy).url, urlKey: row(copy).urlKey, site: 'Zed', title: null, employer: false, confidence: 99, createdAt: at(0), ...set }).run();
const post = (owner: number, copy: number) => db().select().from(jobPosts).where(eq(jobPosts.jobId, owner)).all().filter((p) => p.urlKey === row(copy).urlKey)[0];

/** One copy of each kind of fold, plus the jobs their looks name. */
function everyKind() {
  const r = job(), owner = job({ title: 'Data Engineer' }), taken = job({ title: 'Data Lead' }), other = job({ title: 'Designer' }), asked = job(), unsure = job();
  const unanswered = moved(r), okd = moved(r), same = moved(r);
  answer(okd, null, r);
  answer(same, true, r);
  const person = passed(r, 'duplicate');
  matchRun(person, { copyOf: r, checked: [r], failed: false });
  const bare = passed(r, 'same job');
  const known = job({ status: 'done', outcome: 'Abandoned', duplicateOf: r });
  event(known, { dupRun: matchRun(known, out(r, [look(r, { via: 'post' }), look(owner, { via: 'post' }), look(taken, { via: 'post' })])) });
  postOn(r, known);
  postOn(owner, known, { removedAt: at(-100), removedBy: 'person' });
  postOn(taken, known, { removedAt: at(-100), removedBy: 'answer' });
  const repointed = moved(r, { copyOf: other });
  answer(repointed, null, r);
  const c1 = moved(r), c2 = moved(c1), c3 = moved(c2);
  const looks = moved(r, { output: out(r, [look(r), look(asked), look(unsure, { verdict: 'unsure' })]) });
  return { r, owner, taken, other, asked, unsure, unanswered, okd, same, person, bare, known, repointed, c1, c2, c3, looks };
}

describe('unfold and its Undo (I3)', () => {
  it('puts every table back as it was, for every kind of copy, undone in any order', () => {
    const k = everyKind();
    // two go on to To decide, one of them to be dismissed there for its score
    stepsDone(k.unanswered);
    stepsDone(k.person);
    const copies = [k.unanswered, k.okd, k.same, k.person, k.bare, k.known, k.repointed, k.c1, k.c2, k.c3, k.looks];
    expect(folded()).toEqual(copies);
    lineOn();
    // what was already there before the answer is no act since it, and is kept
    patch(k.c3, { notDuplicateOf: k.other, followUpOn: '2027-01-05', followUpReason: 'call' });
    patch(k.okd, { noAdjust: true });
    patch(k.unanswered, { checkAt: at(-5), checkJson: '{"result":"open"}' });
    db().insert(applyRuns).values({ jobId: k.okd, state: 'failed', createdAt: at(-10) }).run();
    db().insert(jobPosts).values({ jobId: k.okd, url: 'u', urlKey: 'u', site: 'Zed', employer: false, confidence: 99, createdAt: at(-20), removedAt: at(-10), removedBy: 'person' }).run();
    f.clock.t += 60_000; // the answer is later than the move
    const before = snapshot();
    const done = copies.map((id) => [id, f.svc.unfold(id).eventId] as const);
    expect(folded()).toEqual([]);
    expect([k.unanswered, k.person].map((id) => row(id).status)).toEqual(['ingested', 'ingested']);
    expect(row(k.okd).status).toBe('initialized');
    expect(f.calls.filter((c) => c.jobId === k.okd).map((c) => c.kind)).toEqual(['screen']);
    dismissLowScore(k.unanswered);
    for (const id of [k.unanswered, k.person]) patch(id, { checkAt: at(30), checkJson: '{"result":"blocked"}' }); // the still-open check read them in To decide
    // one counted Different each, about the flag, where a match run had looked at it
    expect(answers().slice(3).map((a) => [a.jobId, a.same, a.otherId])).toEqual([
      [k.unanswered, false, k.r], [k.okd, false, k.r], [k.same, false, k.r], [k.person, false, k.r], [k.known, false, k.r], [k.c1, false, k.r], [k.c2, false, k.c1], [k.c3, false, k.c2], [k.looks, false, k.r],
    ]);
    expect([post(k.r, k.known).removedBy, post(k.owner, k.known).removedBy, post(k.taken, k.known).removedBy]).toEqual(['answer', 'person', 'answer']);
    // the undo_json record is no move's: the status menu's Undo refuses it
    expect(() => f.svc.undoMove(k.okd, done[1][1])).toThrow('Nothing to undo.');
    for (const i of [3, 9, 0, 7, 5, 10, 2, 8, 1, 6, 4]) f.svc.undoUnfold(...done[i]);
    expect(snapshot()).toEqual(before);
    expect(f.cancelled).toContain(k.okd);
  });

  it('dismisses the flag, the job the chain ends at, the other copies and the looks still asked, but no copy flagged against it', () => {
    const k = everyKind();
    patch(k.looks, { notDuplicates: [k.okd] }); // one already dismissed is listed once
    postOn(k.r, k.looks); // no known post: this row is only hidden with the pair
    f.svc.unfold(k.looks);
    expect(post(k.r, k.looks).removedBy).toBeNull();
    const siblings = [k.unanswered, k.okd, k.same, k.person, k.bare, k.known, k.repointed, k.c1, k.c2, k.c3];
    expect([row(k.looks).duplicateOf, row(k.looks).notDuplicates!.sort((a, b) => a - b)]).toEqual([null, [k.r, k.asked, ...siblings].sort((a, b) => a - b)]);
    expect(folded()).toEqual(siblings);
    f.svc.unfold(k.c2);
    expect(row(k.c2).notDuplicates).toEqual(expect.arrayContaining([k.c1, k.r])); // the flag, and the job the chain ends at
    expect(row(k.c2).notDuplicates).not.toContain(k.c3);
    expect(foldsOf(f.handle).get(k.c3)!.root).toBe(k.c2);
  });

  it('dismisses no copy that folds into it through another, so those stay folded', () => {
    const r = job(), top = moved(r), mid = moved(top), deep = moved(mid);
    f.svc.unfold(top);
    expect(Object.fromEntries([...foldsOf(f.handle)].map(([id, x]) => [id, x.root]))).toEqual({ [mid]: top, [deep]: top });
  });

  it('dismisses the flag even when that job is flagged against it too (a cycle), so it does not fold into the unfolded one', () => {
    const r = job(), x = moved(r), y = moved(x);
    patch(x, { duplicateOf: y });
    renamed(x, y);
    f.svc.unfold(y);
    expect(row(y).notDuplicates).toContain(x);
    expect(folded()).toEqual([]);
    // three round: the job the chain ends at is flagged against this one and is not its flag, so it is left alone
    const a = moved(r), b = moved(a), c = moved(b);
    patch(a, { duplicateOf: c });
    renamed(a, c);
    f.svc.unfold(c);
    expect(row(c).notDuplicates).toEqual([b]);
  });

  it('queues no step while a match of the copy is still out: that run carries it on', () => {
    const r = job(), a = moved(r), b = moved(r);
    seedRun(f, { jobId: a, kind: 'match', state: 'queued' });
    f.svc.unfold(a);
    f.svc.unfold(b);
    expect(f.calls.map((c) => c.jobId)).toEqual([b]);
  });

  it('shows in the activity as a Different job answer', () => {
    const r = job(), a = moved(r);
    let t = f.clock.t;
    Object.defineProperty(f.clock, 't', { get: () => ++t }); // a real clock moves between the event and the answer
    f.svc.unfold(a);
    expect(new ActivityService(f.handle, () => f.clock.t).list().events.map((e) => e.text)).toContain('Back in the Inbox: you said it is not the same job');
  });

  it('refuses a job that is not folded, a second unfold and a second Undo', () => {
    const r = job(), a = moved(r), b = moved(r);
    const move = events(b)[0].id;
    expect(() => f.svc.unfold(r)).toThrow("Couldn't save the answer. The list changed.");
    expect(() => f.svc.unfold(999)).toThrow('Job 999 not found');
    const { eventId } = f.svc.unfold(a);
    expect(() => f.svc.unfold(a)).toThrow("Couldn't save the answer. The list changed.");
    for (const [id, ev] of [[b, move], [b, eventId], [a, move]]) expect(() => f.svc.undoUnfold(id, ev)).toThrow("Can't undo: this job has moved on");
    f.svc.undoUnfold(a, eventId);
    expect(() => f.svc.undoUnfold(a, eventId)).toThrow("Can't undo: this job has moved on");
  });

  it('can be undone for 10 minutes', () => {
    const r = job(), a = moved(r), b = moved(r);
    const first = f.svc.unfold(a), second = f.svc.unfold(b);
    f.clock.t += 10 * 60_000;
    f.svc.undoUnfold(a, first.eventId);
    f.clock.t += 1;
    expect(() => f.svc.undoUnfold(b, second.eventId)).toThrow('Too late to undo that.');
  });

  // each alone, on one of two unfolded jobs already in To decide: that one keeps what the user did, the other is still undone
  const did: [string, (id: number) => unknown][] = [
    ['wrote a note', (id) => f.svc.patch(id, { notes: 'call them' })],
    ['archived it', (id) => f.svc.patch(id, { archived: true })],
    ['wrote in its chat', (id) => db().insert(chatMessages).values({ jobId: id, role: 'user', text: 'x', createdAt: at(0) }).run()],
    ['made a resume', (id) => db().insert(resumeDrafts).values({ jobId: id, updatedAt: at(1) }).run()],
    ['added a round', (id) => db().insert(rounds).values({ jobId: id, n: 1, kind: 'phone' }).run()],
    ['rated it', (id) => db().insert(ratingEvents).values({ jobId: id, kind: 'score', by: 'user', criterion: 'pay', value: 3, at: at(0) }).run()],
    ['started an apply run', (id) => db().insert(applyRuns).values({ jobId: id, state: 'cancelled', createdAt: at(0) }).run()],
    ['answered about it', (id) => db().insert(duplicateAnswers).values({ jobId: id, runId: matchRun(id, {}), same: null, at: at(0), otherId: 1 }).run()],
    ['dismissed another job on it', (id) => patch(id, { notDuplicates: [...row(id).notDuplicates!, 999] })],
    ['chose Apply anyway', (id) => patch(id, { applyAgainAt: at(0) })],
    ['typed the company', (id) => f.svc.run(id, 'research', false, { client: 'Globex' })],
    ['pasted the text', (id) => patch(id, { sourceText: 'pasted' })],
    ['removed one of its links', (id) => { db().insert(jobPosts).values({ jobId: id, url: 'u', urlKey: 'u', site: 'Zed', employer: false, confidence: 99, createdAt: at(0) }).run(); f.svc.setPostRemoved(id, 'u', true); }],
    ['set a follow-up', (id) => f.svc.patch(id, { followUpOn: '2027-01-05' })],
    ['changed the follow-up reason', (id) => patch(id, { followUpReason: 'call' })],
    ['turned AI adjustment off', (id) => f.svc.setAdjust(id, false)],
    ['moved it on', (id) => f.svc.setStatus(id, 'applied', 'user')],
    ['had it finished other than by the score line', (id) => f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned' })],
    ['changed the outcome after the score line', (id) => { dismissLowScore(id); f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' }); }],
  ];
  it.each(did)('is refused once the user %s', (_name, act) => {
    const r = job(), a = moved(r), b = moved(r);
    stepsDone(a);
    stepsDone(b);
    const first = f.svc.unfold(a), second = f.svc.unfold(b);
    act(a);
    const after = snapshot();
    expect(() => f.svc.undoUnfold(a, first.eventId)).toThrow("Can't undo: this job has moved on");
    expect(snapshot()).toEqual(after);
    f.svc.undoUnfold(b, second.eventId);
    expect(folded()).toContain(b);
  });
});

it('a resume made and deleted since is no reason to refuse the Undo (backlog 251)', () => {
  const r = job(), a = moved(r);
  const { eventId } = f.svc.unfold(a);
  db().insert(resumeDrafts).values({ jobId: a, state: 'deleted', updatedAt: at(1) }).run();
  f.svc.undoUnfold(a, eventId);
  expect(folded()).toContain(a);
});

describe('unfold and its Undo with an edited reason on the copy', () => {
  it('ignores the user\'s older comment and pass rows, as the fold does, and still refuses a score since', () => {
    const r = job(), a = moved(r), b = moved(r);
    for (const kind of ['comment', 'pass'] as const) db().insert(ratingEvents).values({ jobId: a, kind, by: 'user', at: at(-5) }).run();
    const first = f.svc.unfold(a), second = f.svc.unfold(b);
    f.svc.undoUnfold(a, first.eventId);
    f.svc.undoUnfold(b, second.eventId);
    expect(folded()).toEqual([a, b]);
    const again = f.svc.unfold(a);
    db().insert(ratingEvents).values({ jobId: a, kind: 'score', by: 'user', criterion: 'pay', value: 3, at: at(0) }).run();
    expect(() => f.svc.undoUnfold(a, again.eventId)).toThrow("Can't undo: this job has moved on");
  });
});

describe('the older readers of an answer', () => {
  it('Different\'s Undo on what an unfold wrote is that unfold\'s Undo: the answer, or a dismissal with none', () => {
    const r = job(), a = moved(r), b = moved(r), c = moved(r);
    stepsDone(a);
    const before = snapshot();
    f.svc.unfold(a);
    f.svc.undoNotDuplicate(a, [r]); // the dismissed look's own Undo
    expect(snapshot()).toEqual(before);
    f.svc.unfold(a);
    f.svc.undoNotDuplicate(a, [c]); // a copy of the group: no answer row
    expect(snapshot()).toEqual(before);
    expect(folded()).toEqual([a, b, c]);
  });

  it('Different\'s Undo on any other dismissal of an unfolded job takes back that one only', () => {
    const r = job(), a = moved(r, { job: { notDuplicates: [999] } }), other = job(), older = job();
    patch(a, { notDuplicates: [older] });
    f.svc.unfold(a);
    // dismissed before the unfold, and after it: neither was written by it
    patch(a, { notDuplicates: [...row(a).notDuplicates!, other] });
    for (const id of [older, other]) f.svc.undoNotDuplicate(a, [id]);
    expect([row(a).status, row(a).notDuplicates]).toEqual(['initialized', [r]]);
    expect(folded()).toEqual([]);
  });

  it('neither Apply anyway off nor a moved copy\'s answer Undo takes an unfold for theirs', () => {
    const r = job(), a = moved(r);
    const move = events(a)[0].id;
    f.svc.unfold(a);
    const after = snapshot();
    f.svc.applyAgain(a, false);
    expect(() => f.svc.undoDupAnswer(a, move)).toThrow("Can't undo: this job has moved on");
    expect(snapshot()).toEqual(after);
  });

  it('a returned copy the user then said is different is not put aside again when the old job reopens', () => {
    const r = job(), closed = job({ status: 'done', outcome: 'Abandoned' });
    event(closed, { fromStatus: 'ingested', closedJson: '"removed"' });
    // moved as a copy of the closed job, back to To decide check, then finished by the user as a copy of `r`
    const [a, b] = [0, 1].map(() => {
      const id = job({ status: 'done', outcome: 'Abandoned', duplicateOf: r });
      event(id, { dupRun: matchRun(id, out(closed, [look(closed)])) });
      event(id, { fromStatus: 'done', toStatus: 'initialized', outcome: null, backFrom: closed });
      event(id, { note: 'duplicate', undoJson: '{}' });
      return id;
    });
    f.svc.unfold(a);
    f.svc.setStatus(closed, 'applied', 'user', { from: 'ingested' });
    expect([row(a).status, row(a).duplicateOf]).toEqual(['initialized', null]);
    expect(row(b).status).toBe('done');
  });
});

describe('an unfolded job does not fold back', () => {
  const settled = (w: Awaited<ReturnType<typeof world>>, id: number) => [w.st(id), foldsOf(w.h).has(id)];

  it('not at its research-time check, not on a new match, and not from a match out at the time', async () => {
    const w = await world();
    try {
      const [a, b, c, d] = [await w.add(), await w.add(), await w.add(), await w.add()];
      expect([...foldsOf(w.h).keys()].sort()).toEqual([b, c, d]);
      w.svc.unfold(b);
      await w.idle();
      expect(settled(w, b)).toEqual(['ingested>-', false]);
      w.svc.run(b, 'match');
      await w.idle();
      expect(settled(w, b)).toEqual(['ingested>-', false]);
      w.hold.add(`${c}:match`);
      w.svc.run(c, 'match');
      w.svc.unfold(c);
      w.release();
      await w.idle();
      expect(settled(w, c)).toEqual(['ingested>-', false]);
      expect([w.st(a), foldsOf(w.h).has(d)]).toEqual(['ingested>-', true]);
    } finally {
      await w.end();
    }
  });

  it('is never moved to Done by the app again: a new sure match leaves it waiting, and the Undo still works', async () => {
    const w = await world();
    w.oldChecks();
    try {
      // 3 reads as a possible copy of 1 and waits; 2 is folded into 1
      w.verdicts.set('3:1', { verdict: 'unsure', confidence: 50 });
      w.verdicts.set('3:2', { verdict: 'unsure', confidence: 50 });
      const [a, b, c] = [await w.add(), await w.add(), await w.add()];
      expect([w.st(b), w.st(c)]).toEqual([`done>${a}`, `initialized>${a}`]);
      const { eventId } = w.svc.unfold(b);
      await w.idle();
      expect(w.st(b)).toBe(`initialized>${c}`);
      const d = await w.add('Data Lead'), e = await w.add('Data Lead');
      expect(w.st(e)).toBe(`done>${d}`);
      w.svc.undoUnfold(b, eventId);
      expect(settled(w, b)).toEqual([`done>${a}`, true]);
    } finally {
      await w.end();
    }
  });

  const shut = async (act: (w: Awaited<ReturnType<typeof world>>, ids: number[]) => Promise<void>) => {
    const w = await world();
    try {
      await act(w, [await w.add(), await w.add(), await w.add(), await w.add()]);
    } finally {
      await w.end();
    }
  };

  it('never takes a copy that folds into it through another for its original', () => shut(async (w, [r, c1, c2, c3]) => {
    for (const [id, of] of [[c2, c1], [c3, c2]]) w.h.db.update(jobs).set({ duplicateOf: of }).where(eq(jobs.id, id)).run();
    w.svc.unfold(c1);
    await w.idle();
    expect(settled(w, c1)).toEqual(['ingested>-', false]);
    expect([r, c2, c3].map((id) => foldsOf(w.h).get(id)?.root)).toEqual([undefined, c1, c1]);
  }));

  it('never takes a copy folded again under a job it was said to differ from', () => shut(async (w, [r, a, b]) => {
    const first = w.svc.unfold(a).eventId;
    w.svc.unfold(b);
    w.svc.undoUnfold(a, first); // before b's research
    await w.idle();
    expect([settled(w, b), foldsOf(w.h).get(a)?.root]).toEqual([['ingested>-', false], r]);
  }));

  it('nor does a match that had already listed that copy when it folded again', () => shut(async (w, [r, a, b]) => {
    const flag = (of: number | null) => w.h.db.update(jobs).set({ duplicateOf: of }).where(eq(jobs.id, a)).run();
    w.svc.unfold(b);
    await w.idle();
    // as when a was a job of its own at b's unfold: b differs from r, and says nothing of a
    w.h.db.update(jobs).set({ notDuplicates: [r] }).where(eq(jobs.id, b)).run();
    flag(null); // still so while b's match lists the looks
    w.hold.add(`${b}:judged`);
    w.svc.run(b, 'match');
    await tick();
    flag(r);
    w.release();
    await w.idle();
    expect(matchOutput(w.runs(b, 'match').at(-1))!.looks!.map((l) => l.id)).toContain(a);
    expect(settled(w, b)).toEqual(['ingested>-', false]);
  }));
});

it('offers no copy whose job was said to differ, from either side', () => {
  const r = job(), copies = [moved(r), moved(r)], mine = job(), theirs = job(), free = job();
  patch(mine, { notDuplicates: [r] });
  patch(r, { notDuplicates: [theirs] });
  const offered = (id: number) => copies.filter((c) => !copySkip(f.handle.db, row(id))(row(c)));
  expect([mine, theirs, free].map(offered)).toEqual([[], [], copies]);
});
