import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { copy } from '@jh/shared';
import { applyRuns, chatMessages, jobs, profile, rounds, resumeDrafts } from '../db/schema';
import { ReaderError } from '../reader/page-reader';
import { tick, world, type World } from './returned-copy.kit';

let w: World;
beforeEach(async () => { vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined); w = await world(); });
afterEach(async () => { await w.end(); vi.restoreAllMocks(); });

/** The id the next `w.add()` will use, so a test can script that job's AI call before it exists. */
const nextId = () => (w.h.sqlite.prepare('select coalesce(max(id),0)+1 as n from jobs').get() as { n: number }).n;
const li = (n: number) => `https://www.linkedin.com/jobs/view/${n}`;
/** The events of a return: the one that brought the copy back. */
const returns = (id: number) => w.events(id).filter((e) => e.backFrom !== null);
/** A job as it stands, less the two fields a check writes: its row, its events, and its answers with the not-counted rows of a point left out. */
const snap = (...ids: number[]) => ids.map((id) => {
  const { checkAt: _a, checkJson: _b, ...j } = w.row(id);
  return { j, ev: w.events(id), an: w.answers(id).filter((r, i, all) => !(r.same === null && all.findIndex((x) => x.at.getTime() === r.at.getTime() && x.same !== false) < i)) };
});
/** A open; B moved; C moved, unanswered; D the user's Same; E moved, kept out. */
async function five() {
  w.verdicts.set('4:1', { verdict: 'same', confidence: 40 });
  const [a, b, c, d, e] = [await w.add(), await w.add(), await w.add(), await w.add(), await w.add()];
  w.svc.sameCopy(d);
  w.svc.okRejected([{ jobId: e, eventId: w.move(e).id }]);
  return { a, b, c, d, e };
}
/** A post closes, in one round. */
const close = async (x: number) => { w.closedPage(x); await w.round(); };
const closeA = close;
/** A closed and B back; the other three as they were before the return. */
async function returned() {
  const x = await five();
  await closeA(x.a);
  const before = snap(x.b, x.c, x.d, x.e);
  await w.round(1.1);
  expect(w.st(x.b)).toBe('ingested>-');
  expect([w.st(x.c), w.st(x.d), w.st(x.e)]).toEqual([2, 2, 2].map((n) => `done>${n}`));
  return { ...x, before };
}
/** What the user did to B between the return and A coming back. */
const touched: [string, (b: number) => void][] = [
  ['rated', (b) => void w.svc.setScores(b, { skills: 9 } as never)],
  ['applied', (b) => void w.svc.setStatus(b, 'applied', 'user')],
  ['snoozed', (b) => void w.svc.setStatus(b, 'snoozed', 'user', { snoozeForever: true })],
  ['archived', (b) => w.svc.patch(b, { archived: true })],
  ['note', (b) => w.svc.patch(b, { notes: 'n' })],
  ['chat', (b) => void w.h.db.insert(chatMessages).values({ jobId: b, role: 'user', text: 'x', createdAt: new Date() }).run()],
  ['passed', (b) => void w.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' })],
  ['pasted text', (b) => void w.h.db.update(jobs).set({ sourceText: 'mine' }).where(eq(jobs.id, b)).run()],
  ['applied for me', (b) => void w.h.db.insert(applyRuns).values({ jobId: b, state: 'closed', createdAt: new Date() }).run()],
  ['a resume', (b) => void w.h.db.insert(resumeDrafts).values({ jobId: b, updatedAt: new Date() }).run()],
  ['an interview round', (b) => void w.h.db.insert(rounds).values({ jobId: b, n: 1, kind: 'phone' }).run()],
  ['a follow-up', (b) => w.svc.patch(b, { followUpOn: '2030-01-01' })],
  ['a typed company', (b) => void w.h.db.update(jobs).set({ clientOverride: 'Globex' }).where(eq(jobs.id, b)).run()],
];

describe('the return', () => {
  it('the copy comes back into the steps it was stopped before, and the other copies point at it', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.closedPage(a);
    await w.round();
    expect(w.st(a)).toBe('done>-');
    expect(w.st(b)).toBe(`done>${a}`);
    const matches = w.runs(b, 'match').length;
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.st(c)).toBe(`done>${b}`);
    expect(w.runs(b, 'match').length).toBe(matches);
    expect(w.reads.filter((u) => u === w.row(c).url)).toEqual([]);
    expect(returns(b)).toHaveLength(1);
    const back = returns(b)[0];
    expect([back.fromStatus, back.toStatus, back.backFrom, back.note, back.undoJson]).toEqual(['done', 'initialized', a, copy.closedPost.back, null]);
    expect(w.row(b).notDuplicates).toBeNull();
    expect(w.answers(b)).toEqual([]);
    expect(w.fk()).toEqual([]);
  });

  it('a copy opened while it was aside comes back as new', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.svc.markViewed([b]); // opened while it was put aside: its row no longer says why it is back
    expect(w.svc.detail(b).isNew).toBe(false);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.svc.detail(b).isNew).toBe(true);
    expect(w.svc.detail(b).backFrom).toBe(a);
    expect(w.fk()).toEqual([]);
  });

  it('the copies the user answered stay answered on the copy that came back, and none is listed twice', async () => {
    w.verdicts.set('4:1', { verdict: 'same', confidence: 40 });
    const [a, b, c, d] = [await w.add(), await w.add(), await w.add(), await w.add()];
    w.svc.okRejected([{ jobId: c, eventId: w.move(c).id }]);
    expect(w.st(d)).toBe(`initialized>${a}`); // less sure than the user's own line: it waits for the user
    w.svc.sameCopy(d);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    expect([w.st(c), w.st(d)]).toEqual([`done>${b}`, `done>${b}`]);
    expect(w.listed()).toEqual([]);
    for (const x of [a, b, c, d]) expect(() => w.svc.detail(x)).not.toThrow();
    expect(w.fk()).toEqual([]);
  });

  it('a copy that hangs on another copy comes back when both posts close', async () => {
    w.oldChecks(); // a check stored before backlog 295 names the folded link beside the job
    const a = await w.add('Senior Engineer Remote');
    const c = await w.add('Senior Engineer');
    const b = await w.add('Senior Engineer');
    expect([w.st(c), w.st(b)]).toEqual([`done>${a}`, `done>${c}`]);
    w.closedPage(a);
    w.closedPage(c);
    await w.round();
    await w.round(1.1);
    await w.round();
    await w.round();
    expect(w.st(b)).toBe('ingested>-');
    expect(w.events(c).filter((e) => e.closedJson !== null)).toEqual([]); // put aside as a copy, never closed by the check
    expect(w.fk()).toEqual([]);
  });

  it("the user's Same on a copy that is itself folded answers with the job that copy is folded into", async () => {
    w.oldChecks(); // a check stored before backlog 295 names the folded link beside the job
    for (const k of ['5:1', '5:2', '6:3', '6:4']) w.verdicts.set(k, { verdict: 'same', confidence: 40 });
    for (const k of ['3:1', '3:2', '4:1', '4:2']) w.verdicts.set(k, { verdict: 'different' }); // two chains, not one
    const [a, b, c, d] = [await w.add('Alpha Engineer'), await w.add('Alpha Engineer'), await w.add('Beta Analyst'), await w.add('Beta Analyst')];
    const [j, k] = [await w.add('Alpha Engineer'), await w.add('Beta Analyst')];
    expect([w.st(b), w.st(d), w.st(j), w.st(k)]).toEqual([`done>${a}`, `done>${c}`, expect.stringMatching(/^initialized>/), expect.stringMatching(/^initialized>/)]);
    expect([w.svc.sameCopy(j, b).into.id, w.svc.sameCopy(k, d).into.id]).toEqual([a, c]);
  });

  it('a copy the user put beside another copy stays beside it', async () => {
    w.oldChecks(); // a check stored before backlog 295 names the folded link beside the job
    w.verdicts.set('4:1', { verdict: 'same', confidence: 40 });
    const [a, b, c, k] = [await w.add(), await w.add(), await w.add(), await w.add()];
    w.svc.sameCopy(k, c);
    expect(w.st(k)).toBe(`done>${c}`);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.st(k)).toBe(`done>${b}`);
    await w.round();
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it('a copy that came back and then closes takes its own copies with it', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    w.closedPage(b);
    await w.round();
    await w.round(1.1);
    expect([w.st(a), w.st(b), w.st(c)]).toEqual(['done>-', 'done>-', 'ingested>-']);
    expect(w.fk()).toEqual([]);
  });

  it('a copy is not read while the post it copied is still open', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.reads.length = 0;
    await w.round();
    expect(w.st(b)).toBe(`done>${a}`);
    expect(w.reads).not.toContain(w.row(b).url);
    expect(w.fk()).toEqual([]);
  });

  it('C, which the user said is not B, comes back too', async () => {
    w.oldChecks(); // a check stored before backlog 295 names the folded link beside the job
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.svc.dupAnswer(c, false, w.move(c).id, [b]); // the user said C is not B
    await w.idle();
    await close(a);
    await w.round(1.1);
    expect([w.st(b), w.st(c)]).toEqual(['ingested>-', 'ingested>-']); // both come back; the pair told apart stays apart
    w.svc.moveBack(a, w.last(a).id);
    await w.idle();
    expect([w.st(b), w.st(c)]).toEqual([`done>${a}`, `done>${a}`]); // and both go aside again, for A
    expect(w.fk()).toEqual([]);
  });

  it('A flagged against a copy of its own copy does not become a copy of itself', async () => {
    const a = await w.add('Senior Engineer Remote');
    const b = await w.add('Senior Engineer');
    const c = await w.add('Senior Engineer');
    w.svc.run(a, 'match'); // the copy check run again on A, which is flagged against a copy of its own copy
    await w.idle();
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-'); // B came back before A is moved back
    w.svc.moveBack(a, w.last(a).id);
    await w.idle();
    expect(w.row(a).duplicateOf).not.toBe(a);
    expect(w.fk()).toEqual([]);
  });

  it('A kept with "apply anyway" against a closed Z: its copy comes back for A', async () => {
    const z = await w.add();
    const a = await w.add();
    w.svc.dupAnswer(a, true, w.move(a).id); // Same job, apply anyway: A is with the user, still flagged against Z
    await w.idle();
    await close(z);
    const b = await w.add();
    await close(a);
    await w.round(1.1);
    expect(w.svc.detail(b).backFrom).toBe(a); // the link goes to the job it was a copy of, not to Z
    w.svc.moveBack(a, w.last(a).id);
    await w.idle();
    expect(w.st(b)).toBe(`done>${a}`); // A alone is in To decide
    expect(w.fk()).toEqual([]);
  });

  it('a look whose hand-typed job was taken away: the copy comes back', async () => {
    const a = await w.add();
    const x = nextId();
    w.svc.createManual({ company: 'Acme', title: 'Product Manager' } as never);
    const b = nextId();
    w.verdicts.set(`${b}:${x}`, { verdict: 'same', confidence: 90 });
    await w.add();
    w.svc.undoManual(x); // the typed job is gone, but its look is still on the copy
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });
});

describe('a copy that may belong to another job', () => {
  it('one the AI is sure is also another job stays aside for that job', async () => {
    const a = await w.add();
    // X is another job of its own, not a copy of A; both calls are read before X exists, as its own match run reads them.
    const x = nextId();
    w.verdicts.set(`${x}:${a}`, { verdict: 'different', confidence: 95 });
    const id = await w.add('Product Manager');
    expect(w.st(id)).toBe('ingested>-'); // its own post; A is a different job to it
    w.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    // B is a copy of A and, at the user's own line, of X too.
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 95 });
    w.verdicts.set(`${next}:${x}`, { verdict: 'same', confidence: 95 });
    const b = await w.add();
    expect([b, w.st(b)]).toEqual([next, `done>${a}`]);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe(`done>${x}`); // sure of X at the user's own line: it stays aside, for X
    expect(returns(b)).toEqual([]);
    expect(w.fk()).toEqual([]);
  });

  it('one the AI is less sure of comes back as a question about that job', async () => {
    const a = await w.add();
    const x = nextId();
    w.verdicts.set(`${x}:${a}`, { verdict: 'different', confidence: 95 });
    const id = await w.add('Product Manager');
    expect(w.st(id)).toBe('ingested>-');
    w.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    // B is a copy of A, and of X only below the user's own line.
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 95 });
    w.verdicts.set(`${next}:${x}`, { verdict: 'same', confidence: 40 });
    const b = await w.add();
    expect([b, w.st(b)]).toEqual([next, `done>${a}`]);
    const before = w.runs(b).length;
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe(`initialized>${x}`);
    expect(w.runs(b, 'screen')).toEqual([]); // a question waits for the user: no step is queued
    expect(w.runs(b).length).toBe(before);
    expect(w.fk()).toEqual([]);
  });

  it('two postings on one job board under different ids are two jobs', async () => {
    const a = await w.add(undefined, 'https://builtin.com/job/x/1');
    const x = await w.add(undefined, 'https://jobs.lever.co/acme/1111');
    w.svc.dupAnswer(x, false, w.move(x).id);
    await w.idle();
    const b = await w.add(undefined, 'https://jobs.lever.co/acme/2222');
    expect(w.st(b)).toBe(`done>${a}`);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe(`initialized>${x}`); // X does not keep it aside: the board says they are two jobs
    expect(w.listed()).toEqual([]);
    expect(w.fk()).toEqual([]);
  });

  it('the app moving copies by itself is off: B comes back as a question about X', async () => {
    const a = await w.add();
    const x = nextId();
    w.verdicts.set(`${x}:${a}`, { verdict: 'different', confidence: 95 });
    const id = await w.add('Product Manager');
    expect(w.st(id)).toBe('ingested>-');
    w.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 95 });
    w.verdicts.set(`${next}:${x}`, { verdict: 'same', confidence: 95 });
    const b = await w.add();
    expect(w.st(b)).toBe(`done>${a}`);
    w.h.db.update(profile).set({ dupAutoOn: false }).run(); // the switch went off after the copies were moved
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe(`initialized>${x}`); // nothing moved it by itself: it comes back as a question
    expect(w.fk()).toEqual([]);
  });
});

describe('the read of a waiting copy', () => {
  it('a site with no closed rule counts as open', async () => {
    const a = await w.add();
    const b = await w.add(undefined, 'https://careers.acme.dev/x/9');
    expect(w.st(b)).toBe(`done>${a}`);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it('the next copy is tried when one is closed and one cannot be judged', async () => {
    const a = await w.add();
    const b = await w.add();
    const c = await w.add(undefined, li(77001));
    const e = await w.add();
    w.closedPage(a);
    w.closedPage(b);
    w.pages.set(w.row(c).url, new ReaderError('linkedin_login', {}));
    await w.round();
    w.reads.length = 0;
    await w.round(1.1);
    expect(w.reads.filter((u) => u === w.row(b).url)).toHaveLength(1); // read once, then never again
    expect([w.st(b), w.st(c), w.st(e)]).toEqual([`done>${e}`, `done>${e}`, 'ingested>-']);
    w.reads.length = 0;
    await w.round();
    await w.round();
    expect(w.reads).not.toContain(w.row(b).url);
    expect(w.reads).not.toContain(w.row(c).url);
    expect(w.fk()).toEqual([]);
  });

  it('a copy whose own post closed is not read again', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.closedPage(a);
    w.closedPage(b);
    w.pages.set(w.row(c).url, new ReaderError('too_little_text', {})); // nobody could judge it
    await w.round();
    w.reads.length = 0;
    await w.round(1.1);
    await w.round();
    await w.round();
    expect(w.reads.filter((u) => u === w.row(b).url)).toHaveLength(1); // read once, then never again
    expect(w.reads.filter((u) => u === w.row(c).url)).toHaveLength(3); // tried at each of its times
    expect([w.st(b), w.st(c)]).toEqual([`done>${a}`, `done>${a}`]);
    w.openPage(c);
    await w.round();
    expect(w.st(c)).toBe('ingested>-'); // the one that can be judged comes back
    expect(w.st(b)).toBe(`done>${c}`);
    expect(w.fk()).toEqual([]);
  });
});

describe('who waits to return', () => {
  it('a copy the user said is the same job never comes back', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.svc.okRejected([{ jobId: b, eventId: w.move(b).id, same: true }]);
    w.reads.length = 0;
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe(`done>${a}`);
    expect(w.reads).not.toContain(w.row(b).url);
    expect(w.fk()).toEqual([]);
  });

  it('a copy waits while another copy of the same job is still with the user', async () => {
    const [a, b] = [await w.add(), await w.add()];
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 40 });
    const c = await w.add();
    expect([w.st(b), w.st(c)]).toEqual([`done>${a}`, `initialized>${a}`]);
    w.reads.length = 0;
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect(w.st(b)).toBe(`done>${a}`);
    expect(w.reads).not.toContain(w.row(b).url);
    expect(w.fk()).toEqual([]);
  });

  it('a copy the user applied to and passed on: no other copy comes back', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.svc.dupAnswer(c, true, w.move(c).id); // Same job, apply anyway
    await w.idle();
    w.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned' }); // and passed on: it decided on this job
    await close(a);
    await w.round(1.1);
    await w.round();
    expect(w.st(b)).toBe(`done>${a}`); // so C holds the others
    expect(w.reads).not.toContain(w.row(b).url);
    expect(w.fk()).toEqual([]);
  });

  it('a copy the user passed on and then archived still holds the others', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.svc.dupAnswer(c, true, w.move(c).id); // Same job, apply anyway
    await w.idle();
    w.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned' }); // and passed on: it decided on this job
    w.svc.patch(c, { archived: true }); // archived after that: still the user's own decision
    await close(a);
    await w.round(1.1);
    await w.round();
    expect(w.st(b)).toBe(`done>${a}`); // so C holds the others
    expect(w.fk()).toEqual([]);
  });

  it('a copy the user gave another outcome holds the others', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.svc.setStatus(c, 'done', 'user', { outcome: 'Rejected' }); // the user changed the outcome of this moved copy
    await close(a);
    await w.round(1.1);
    await w.round();
    expect(w.st(b)).toBe(`done>${a}`); // so C holds the others
    expect(w.fk()).toEqual([]);
  });

  it('an archived copy does not hold the others', async () => {
    const [a, b] = [await w.add(), await w.add()];
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 40 });
    const c = await w.add();
    expect([w.st(b), w.st(c)]).toEqual([`done>${a}`, `initialized>${a}`]);
    w.svc.patch(c, { archived: true }); // archived before A closes, so it holds nobody
    w.reads.length = 0;
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it('a copy filtered for its low score does not hold the others', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.h.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 6 }).run();
    w.scores.set(c, 2); // under the line: the app filters it, not the user
    w.svc.dupAnswer(c, true, w.move(c).id); // Same job, apply anyway, so it is still flagged against a
    await w.idle();
    expect(w.st(c)).toBe(`done>${a}`);
    expect(w.events(c).at(-1)!.dismissScore).toBe(2);
    w.h.db.update(profile).set({ autoDismissOn: false }).run();
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-'); // a filter is not a decision on this job
    expect(w.fk()).toEqual([]);
  });

  it('a copy finished from its question does not hold the others', async () => {
    const [a, b] = [await w.add(), await w.add()];
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 40 });
    const c = await w.add();
    expect(w.st(c)).toBe(`initialized>${a}`); // waiting for the answer to its question
    w.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned' }); // finished from there, with no note
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-'); // C never decided on this job, so B comes back
    expect(w.st(c)).toBe(`done>${b}`); // and C hangs on B now
    expect(w.fk()).toEqual([]);
  });

  it('a copy that hangs on one finished from its question comes back', async () => {
    const a = await w.add('Senior Engineer Remote');
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 40 });
    const c = await w.add('Senior Engineer');
    expect(w.st(c)).toBe(`initialized>${a}`);
    w.svc.setStatus(c, 'done', 'user', { outcome: 'Abandoned' }); // finished from its question, with no note
    const b = await w.add('Senior Engineer');
    expect(w.st(b)).toBe(`done>${c}`); // B hangs on C, not on A
    await close(a);
    await w.round(1.1);
    expect(w.st(b)).toBe('ingested>-'); // C never decided on this job, so B comes back
    expect(w.fk()).toEqual([]);
  });
});

describe('A comes back', () => {
  const ways: [string, (a: number) => void][] = [
    ['moved back to the Inbox', (a) => void w.svc.moveBack(a, w.last(a).id)],
    ['moved to the Inbox by the user', (a) => void w.svc.setStatus(a, 'ingested', 'user')],
    ['a stale move out of To decide', (a) => void w.svc.setStatus(a, 'applied', 'user', { from: 'ingested' })],
    ['a follow-up set from To decide', (a) => w.svc.patch(a, { followUpOn: '2030-01-01', from: 'ingested' })],
  ];
  it.each(ways)('%s: B, C, D and E are as they were before the return', async (_n, go) => {
    const x = await returned();
    go(x.a);
    await w.idle();
    expect(snap(x.b, x.c, x.d, x.e)).toEqual(x.before);
    expect(w.fk()).toEqual([]);
    expect(w.listed()).toEqual([`${x.c}>${x.a}`, `${x.b}>${x.a}`]);
  });

  it('the returned copy closes as well, then A is moved back', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    await close(a);
    await w.round(1.1); // B comes back
    await close(b);
    await w.round(1.1); // and its own post closes
    w.svc.moveBack(a, w.last(a).id);
    await w.idle();
    expect([w.st(a), w.st(b), w.st(c)]).toEqual(['ingested>-', 'done>-', `done>${a}`]); // B stays closed; C goes aside for A, not for the copy that closed
    expect(w.fk()).toEqual([]);
  });

  it('a copy of a copy the user said is not A stays when A comes back', async () => {
    w.oldChecks(); // a check stored before backlog 295 names the folded link beside the job
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.svc.dupAnswer(c, false, w.move(c).id, [a]); // the user said C is not A
    await w.idle();
    expect(w.st(c)).toBe(`done>${b}`); // C is then flagged against B
    await close(a);
    await w.round(1.1); // B comes back
    expect(w.st(b)).toBe('ingested>-');
    await close(b);
    await w.round(1.1); // and C with it
    expect(w.st(c)).toBe('ingested>-');
    w.svc.moveBack(a, w.last(a).id);
    await w.idle();
    expect(w.st(a)).toBe('ingested>-');
    expect(w.st(c)).toBe('ingested>-'); // C stays where it is: the user told it apart from A
    expect(w.fk()).toEqual([]);
  });

  it('A comes back while the research of B runs: cut, and B is back after the Undo', async () => {
    const x = await five();
    await closeA(x.a);
    const before = snap(x.b, x.c, x.d, x.e);
    w.hold.add(`${x.b}:research`);
    await w.round(1.1);
    expect(w.st(x.b)).toBe('initialized>-');
    w.svc.moveBack(x.a, w.last(x.a).id);
    w.release();
    await w.idle();
    expect(w.runs(x.b, 'research').map((r) => r.state)).toEqual(['superseded']); // cut, not left to finish
    expect(w.runs(x.b, 'score')).toEqual([]); // and nothing queued behind it
    expect(snap(x.b, x.c, x.d, x.e)).toEqual(before);
    w.svc.undoMoveBack(x.a, w.last(x.a).id);
    await w.round(1.1);
    expect(w.st(x.b)).toBe('ingested>-'); // B is returned again after A's Undo
    await w.round();
    expect(w.st(x.b)).toBe('ingested>-');
    expect(w.st(x.c)).toBe(`done>${x.b}`);
    expect(w.fk()).toEqual([]);
  });

  it('a Different given on B just before its return is not undone after it', async () => {
    const a = await w.add();
    // X is another job of its own, not a copy of A; both calls are read before X exists, as its own match run reads them.
    const x = nextId();
    w.verdicts.set(`${x}:${a}`, { verdict: 'different', confidence: 95 });
    const id = await w.add('Product Manager');
    expect(w.st(id)).toBe('ingested>-');
    w.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' });
    // B is a copy of A and, at the user's own line, of X too.
    const next = nextId();
    w.verdicts.set(`${next}:${a}`, { verdict: 'same', confidence: 95 });
    w.verdicts.set(`${next}:${x}`, { verdict: 'same', confidence: 95 });
    const b = await w.add();
    expect(w.st(b)).toBe(`done>${a}`);
    await closeA(a);
    w.off.t += 3.6e6 + 60_000;
    const mv = w.move(b).id;
    w.svc.dupAnswer(b, false, mv, [x]); // the user said Different about X, while B is still put aside for A
    expect(w.st(b)).toBe(`done>${a}`);
    w.hold.add(`${b}:screen`);
    await w.check.tick();
    await w.idle();
    expect(w.st(b)).toBe('initialized>-');
    expect(w.events(b).filter((e) => e.id > mv)).toHaveLength(1); // one event after the move: the return
    const before = snap(b);
    expect(() => w.svc.undoDupAnswer(b, mv, [x])).toThrow();
    expect(snap(b)).toEqual(before);
    w.release();
    await w.idle();
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it.each(touched)('B %s: B and C stay as they are', async (_n, go) => {
    const x = await returned();
    go(x.b);
    const before = snap(x.b, x.c);
    w.svc.moveBack(x.a, w.last(x.a).id);
    await w.idle();
    expect(snap(x.b, x.c)).toEqual(before);
    expect(w.fk()).toEqual([]);
  });

  it('a note written while the research of B runs: B goes aside at once, with no second match', async () => {
    const x = await five();
    await closeA(x.a);
    w.hold.add(`${x.b}:research`);
    await w.round(1.1);
    w.svc.patch(x.b, { notes: 'mine' });
    w.svc.moveBack(x.a, w.last(x.a).id);
    expect(w.st(x.b)).toBe(`done>${x.a}`);
    w.release();
    await w.idle();
    expect([w.st(x.b), w.runs(x.b, 'match').length, w.row(x.b).notes]).toEqual([`done>${x.a}`, 1, 'mine']);
    expect(w.fk()).toEqual([]);
  });

  it('B: the undo paths of an answer change nothing on a returned copy', async () => {
    const x = await returned();
    const before = snap(x.b, x.c);
    const mv = w.move(x.b).id;
    expect(() => w.svc.undoDupAnswer(x.b, mv)).toThrow();
    expect(() => w.svc.dupAnswer(x.b, false, mv)).toThrow();
    w.svc.applyAgain(x.b, false);
    expect(() => w.svc.applyAgain(x.b, true)).toThrow();
    expect(() => w.svc.undoOk([{ jobId: x.b, eventId: mv }])).toThrow();
    expect(snap(x.b, x.c)).toEqual(before);
    expect(w.fk()).toEqual([]);
  });

  it('C kept out just before the return: its Undo lists it again, and stays listed after A comes back', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    await closeA(a);
    w.off.t += 3.6e6 + 60_000;
    const mv = w.move(c).id;
    w.svc.okRejected([{ jobId: c, eventId: mv }]);
    await w.check.tick();
    await w.idle();
    expect([w.st(b), w.st(c), w.listed()]).toEqual(['ingested>-', `done>${b}`, []]);
    w.svc.undoOk([{ jobId: c, eventId: mv }]);
    expect(w.listed()).toEqual([`${c}>${b}`]);
    w.svc.moveBack(a, w.last(a).id);
    expect(w.listed()).toContain(`${c}>${a}`);
    expect(w.fk()).toEqual([]);
  });

  it('C answered Same just before the return: its Undo takes the Same back', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    await closeA(a);
    w.off.t += 3.6e6 + 60_000;
    const mv = w.move(c).id;
    w.svc.okRejected([{ jobId: c, eventId: mv, same: true }]);
    await w.check.tick();
    await w.idle();
    expect(w.st(b)).toBe('ingested>-');
    w.svc.undoOk([{ jobId: c, eventId: mv }]);
    expect(w.answers(c).filter((r) => r.same === true)).toEqual([]);
    expect(w.fk()).toEqual([]);
  });

  it('B asks about X, and A coming back takes B aside again only while the question stands', async () => {
    w.verdicts.set('3:1', { verdict: 'same', confidence: 95 });
    w.verdicts.set('3:2', { verdict: 'different', confidence: 90 });
    w.verdicts.set('2:1', { verdict: 'different', confidence: 90 });
    const [a, x] = [await w.add(), await w.add()];
    w.svc.notDuplicate(x, [a]);
    await w.idle();
    const b = await w.add();
    expect([w.st(x), w.st(b)]).toEqual(['ingested>-', `done>${a}`]);
    await closeA(a);
    const before = snap(b);
    await w.round(1.1);
    expect(w.st(b)).toBe(`initialized>${x}`);
    const v = w.svc.detail(b);
    expect([v.stopped, v.backFrom]).toEqual([true, a]); // it asks, and says why it is back
    w.svc.notDuplicate(b, [x]);
    await w.idle();
    expect(w.st(b)).toBe('ingested>-');
    w.svc.undoNotDuplicate(b, [x]);
    await w.idle();
    expect(w.st(b)).toBe(`initialized>${x}`);
    w.svc.moveBack(a, w.last(a).id);
    expect(snap(b)).toEqual(before);
    expect(w.fk()).toEqual([]);
  });
});

describe('what a return leaves behind', () => {
  it('backFrom is on the job while it is initialized and ingested, and gone after a snooze and a wake', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.closedPage(a);
    await w.round();
    w.hold.add(`${b}:score`);
    await w.round(1.1);
    expect(w.svc.detail(b).backFrom).toBe(a);
    w.release();
    await w.idle();
    expect(w.svc.detail(b).backFrom).toBe(a);
    w.svc.setStatus(b, 'snoozed', 'user', { snoozeUntil: new Date(w.now() + 1000).toISOString() });
    w.off.t += 5000;
    expect(w.svc.wake(b)).toBe(true);
    expect(w.svc.detail(b).backFrom).toBeUndefined();
    expect(w.fk()).toEqual([]);
  });

  it('the check off for a while, then on after a restart: the copy is derived again', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.closedPage(a);
    await w.round();
    w.h.db.update(profile).set({ closedEveryHours: null }).run();
    await w.round(200);
    expect(w.st(b)).toBe(`done>${a}`); // nothing owed is lost while the check is off
    w.h.db.update(profile).set({ closedEveryHours: 24 }).run();
    w.restart();
    await w.round(2);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it('a 404 copy: read twice, then stored closed; no closing event; one 404 then open waits', async () => {
    const [a, b, c] = [await w.add(), await w.add(), await w.add()];
    w.closedPage(a);
    w.pages.set(w.row(b).url, new ReaderError('removed', { status: 404 }));
    let nth = 0;
    w.pages.set(w.row(c).url, async () => { if (++nth === 1) throw new ReaderError('removed', { status: 404 }); return 'Staff Engineer\nwords'; });
    await w.round();
    w.reads.length = 0;
    await w.round(1.1);
    expect(w.reads.filter((u) => u === w.row(b).url)).toHaveLength(2); // a 404 is believed only after a second read
    expect(JSON.parse(w.row(b).checkJson!)).toMatchObject({ result: 'closed', status: 404 });
    expect(w.last(b).closedJson).toBeNull();
    expect(w.st(b)).toBe(`done>${a}`);
    expect(JSON.parse(w.row(c).checkJson!)).toMatchObject({ why: 'gone-once' });
    await w.round();
    expect(w.st(c)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it('A moved back while the page of B loads: the return is skipped', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.closedPage(a);
    await w.round();
    w.pages.set(w.row(b).url, async () => { w.svc.moveBack(a, w.last(a).id); return 'Staff Engineer\nwords'; });
    await w.round(1.1);
    expect([w.st(a), w.st(b)]).toEqual(['ingested>-', `done>${a}`]);
    expect(w.row(b).checkJson).toBeNull(); // nothing was stored on a job that was no longer waiting
    expect(w.fk()).toEqual([]);
  });

  it('a throw half way leaves everything as it was; a new instance returns it', async () => {
    const [a, b] = [await w.add(), await w.add()];
    w.closedPage(a);
    await w.round();
    const before = [snap(a, b), w.row(b).checkJson];
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(w.pipe, 'enqueue').mockImplementationOnce(() => { throw new Error('boom'); });
    await w.round(1.1);
    expect([snap(a, b), w.row(b).checkJson]).toEqual(before);
    w.restart();
    await w.round(1.1);
    await w.round(6);
    expect(w.st(b)).toBe('ingested>-');
    expect(w.fk()).toEqual([]);
  });

  it('two originals closed in one round, one copy each, both returned once', async () => {
    const [a1, b1] = [await w.add('One'), await w.add('One')];
    w.dflt({ verdict: 'different', confidence: 90 });
    const a2 = await w.add('Two');
    w.dflt({ verdict: 'same', confidence: 95 });
    w.verdicts.set('4:1', { verdict: 'different', confidence: 90 });
    w.verdicts.set('4:2', { verdict: 'different', confidence: 90 });
    const b2 = await w.add('Two');
    expect([w.st(b1), w.st(a2), w.st(b2)]).toEqual([`done>${a1}`, 'ingested>-', `done>${a2}`]);
    w.closedPage(a1);
    w.closedPage(a2);
    await w.round();
    expect([w.st(a1), w.st(a2), w.st(b1), w.st(b2)]).toEqual(['done>-', 'done>-', `done>${a1}`, `done>${a2}`]);
    await w.round(1.1);
    expect([w.st(b1), w.st(b2)]).toEqual(['ingested>-', 'ingested>-']);
    expect([b1, b2].map((x) => w.events(x).filter((e) => e.backFrom !== null).length)).toEqual([1, 1]); // returned once, not twice
    w.svc.moveBack(a1, w.last(a1).id);
    expect([w.st(b1), w.st(b2)]).toEqual([`done>${a1}`, 'ingested>-']); // taking one back leaves the other
    expect(w.fk()).toEqual([]);
  });
});

describe('276: the research and the score a copy ran while it was aside', () => {
  const doneOf = (id: number, kind: string) => w.runs(id, kind).filter((r) => r.state === 'done');

  it.each([['Different'], ['its original closes']])('276: a copy whose research and score ran while it was aside goes to To decide when %s', async (how) => {
    const a = await w.add(); const b = await w.add();
    expect(w.st(b)).toBe(`done>${a}`);
    w.svc.run(b, 'research');
    await w.idle();
    expect(w.st(b)).toBe(`done>${a}`); // still aside, with both runs done
    expect([doneOf(b, 'research').length, doneOf(b, 'score').length]).toEqual([1, 1]);
    if (how === 'Different') w.svc.notDuplicate(b);
    else { w.closedPage(a); await w.round(); await w.round(1.1); }
    await w.idle();
    expect(w.st(b)).toBe('ingested>-');
    expect(w.svc.detail(b).score).toBe(8);
    expect([doneOf(b, 'research').length, doneOf(b, 'score').length]).toEqual([1, 2]);
    expect(w.fk()).toEqual([]);
  });

  it('276: only the research ran while the copy was aside: it is not sent to To decide', async () => {
    const a = await w.add(); const b = await w.add();
    w.fail.set(`${b}:score`, new ReaderError('site_blocked'));
    w.svc.run(b, 'research');
    await w.idle();
    expect(w.st(b)).toBe(`done>${a}`);
    expect(doneOf(b, 'score')).toHaveLength(0);
    w.svc.notDuplicate(b);
    await w.idle();
    expect(w.st(b)).toBe('initialized>-'); // the quick check runs and nothing follows it: B is not sent to To decide
    expect(doneOf(b, 'screen')).toHaveLength(1);
    expect(w.svc.detail(b).score).toBeNull();
    expect(w.fk()).toEqual([]);
  });

  it.each([['Different', false], ['Apply anyway', true]] as const)('276: Undo right after %s puts such a copy back', async (_how, same) => {
    const a = await w.add(); const b = await w.add();
    w.svc.run(b, 'research');
    await w.idle();
    w.hold.add(`${b}:screen`); w.hold.add(`${b}:score`);
    const e = w.move(b).id;
    w.svc.dupAnswer(b, same, e, same ? undefined : [a]);
    await tick(6);
    if (same) w.svc.applyAgain(b, false); else w.svc.undoDupAnswer(b, e, [a]);
    w.release();
    await w.idle();
    expect([w.st(b), w.row(b).applyAgainAt]).toEqual([`done>${a}`, null]);
    expect(w.fk()).toEqual([]);
  });

  it('276: a low score on such a copy still puts it aside', async () => {
    w.h.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const a = await w.add(); const b = await w.add();
    w.scores.set(b, 1);
    w.svc.run(b, 'research');
    await w.idle();
    w.svc.notDuplicate(b);
    await w.idle();
    expect([w.row(b).status, w.last(b).dismissScore]).toEqual(['done', 1]);
    expect(w.fk()).toEqual([]);
  });
});
describe('a new check names each job once (backlog 295)', () => {
  /** The jobs the newest check of `id` named. */
  const looked = (id: number) => {
    const o = JSON.parse(w.runs(id, 'match').at(-1)!.outputJson ?? 'null') as { looks?: { id: number }[] } | null;
    return (o?.looks ?? []).map((l) => l.id);
  };

  it('a copy of a job that already has a folded link hangs on the job itself, and points at the link that comes back when the job closes', async () => {
    const a = await w.add('Senior Engineer Remote');
    const c = await w.add('Senior Engineer'); // a copy of a: folded into it
    const b = await w.add('Senior Engineer'); // a new check names a, not the link c
    expect([w.st(c), w.st(b)]).toEqual([`done>${a}`, `done>${a}`]);
    expect(looked(b)).toEqual([a]);
    w.closedPage(a);
    await w.round();
    await w.round(1.1);
    expect([w.st(c), returns(c).map((e) => e.backFrom)]).toEqual(['ingested>-', [a]]); // the job's own link comes back
    expect(w.st(b)).toBe(`done>${c}`); // the copy is not left on the closed job: it points at the link, as it did before
    expect(w.fk()).toEqual([]);
  });

  it('Same on that job puts the new copy under it', async () => {
    const a = await w.add('Senior Engineer Remote');
    const c = await w.add('Senior Engineer'); // folded into a
    w.verdicts.set(`${nextId()}:${a}`, { verdict: 'same', confidence: 40 }); // under the app's line: it flags, it does not move
    const b = await w.add('Senior Engineer');
    expect(w.st(c)).toBe(`done>${a}`);
    expect(w.st(b)).toBe(`initialized>${a}`); // flagged against the job itself, not against its link
    w.svc.sameCopy(b);
    expect([w.st(b), w.svc.detail(b).duplicateOf?.id]).toEqual([`done>${a}`, a]);
    expect(w.fk()).toEqual([]);
  });

  it('Different about that job leaves the new copy a job of its own, and a new check names neither it nor its folded link', async () => {
    const a = await w.add('Senior Engineer Remote');
    const c = await w.add('Senior Engineer'); // folded into a
    const b = await w.add('Senior Engineer');
    expect(w.st(b)).toBe(`done>${a}`);
    expect(looked(b)).toEqual([a]);
    w.svc.notDuplicate(b, [a]);
    expect(w.st(b)).toBe('initialized>-'); // a job of its own
    w.svc.run(b, 'match');
    await w.idle();
    expect(looked(b)).toEqual([]); // neither a nor the link folded into it
    expect(w.fk()).toEqual([]);
  });
});
