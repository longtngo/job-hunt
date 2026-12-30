import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDb, type DbHandle } from '../db/db';
import { duplicateAnswers, jobs, runs, statusEvents } from '../db/schema';
import { listedDup, matchExamples, movedCopy, newestAnswers, writeDupAnswer } from './duplicates';

let home: string;
let h: DbHandle;
beforeEach(async () => { home = mkdtempSync(join(tmpdir(), 'jh-dup-')); h = await openDb(home); });
afterEach(() => { h.close(); rmSync(home, { recursive: true, force: true }); });

let n = 0;
let clock = 1_700_000_000_000;
const job = (company: string, title: string) => {
  const j = h.db.insert(jobs).values({ url: `u${++n}`, urlKey: `k${n}`, status: 'initialized', statusChangedAt: new Date(), createdAt: new Date() }).returning().get();
  h.db.insert(runs).values({ jobId: j.id, kind: 'read', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ companyName: company, positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [] }) }).run();
  return j.id;
};
/** An answer to a pair: a match run on `a` naming `b`, then one answer row (same null = OK all). */
const answer = (company: string, a: string, b: string, same: boolean | null, jobId = job(company, a), copyOf = job(company, b)) => {
  const r = h.db.insert(runs).values({ jobId, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf, checked: [copyOf], failed: false, confidence: 90 }) }).returning().get();
  h.db.insert(duplicateAnswers).values({ jobId, runId: r.id, same, at: new Date((clock += 1000)) }).run();
  return r.id;
};
const titles = (xs: ReturnType<typeof matchExamples>) => xs.map((x) => `${x.titleA}|${x.same ? 'same' : 'different'}`);

describe('matchExamples', () => {
  it('none without answers', () => expect(matchExamples(h.db, 'Acme')).toEqual([]));

  it('a known-post answer is no example for the judge', () => {
    const r = answer('Acme', 'P1', 'P1b', false);
    h.db.update(runs).set({ outputJson: JSON.stringify({ copyOf: 1, checked: [1], failed: false, confidence: 82, knownPost: { urlKey: 'k' } }) }).where(eq(runs.id, r)).run();
    answer('Acme', 'A1', 'A1b', true);
    expect(titles(matchExamples(h.db, 'Acme'))).toEqual(['A1|same']);
  });

  it('same company first, then newest, at most 6', () => {
    answer('Globex', 'G1', 'G1b', true);
    answer('Acme', 'A1', 'A1b', true);
    answer('Globex', 'G2', 'G2b', true);
    answer('Acme', 'A2', 'A2b', true);
    answer('Globex', 'G3', 'G3b', true);
    answer('Globex', 'G4', 'G4b', true);
    answer('Globex', 'G5', 'G5b', true);
    expect(titles(matchExamples(h.db, 'ACME inc'.replace(' inc', '')))).toEqual(['A2|same', 'A1|same', 'G5|same', 'G4|same', 'G3|same', 'G2|same']);
    expect(matchExamples(h.db, 'Acme', 3)).toHaveLength(3);
  });

  it('two "different" are kept when only "same" exist for the company (they come from other companies)', () => {
    answer('Globex', 'D1', 'D1b', false);
    answer('Initech', 'D2', 'D2b', false);
    answer('Globex', 'D3', 'D3b', false); // a third, newer than D1/D2 but only two are needed
    for (let i = 1; i <= 6; i++) answer('Acme', `S${i}`, `S${i}b`, true);
    const t = titles(matchExamples(h.db, 'Acme'));
    expect(t).toHaveLength(6);
    expect(t.filter((x) => x.endsWith('different')).sort()).toEqual(['D2|different', 'D3|different']); // the two newest "different"
    expect(t.filter((x) => x.endsWith('same'))).toHaveLength(4);
  });

  it('one "different" in all is kept as the only one; nothing is invented', () => {
    answer('Globex', 'D1', 'D1b', false);
    for (let i = 1; i <= 6; i++) answer('Acme', `S${i}`, `S${i}b`, true);
    expect(titles(matchExamples(h.db, 'Acme')).filter((x) => x.endsWith('different'))).toEqual(['D1|different']);
  });

  it('OK-all rows (same null) are excluded, and an OK-all newest row hides the older answer on that run', () => {
    answer('Acme', 'N1', 'N1b', null);
    const a = job('Acme', 'X1');
    const b = job('Acme', 'X1b');
    const r = answer('Acme', 'X1', 'X1b', true, a, b);
    h.db.insert(duplicateAnswers).values({ jobId: a, runId: r, same: null, at: new Date((clock += 1000)) }).run();
    answer('Acme', 'K1', 'K1b', true);
    expect(titles(matchExamples(h.db, 'Acme'))).toEqual(['K1|same']);
  });

  it('the newest row per run decides: a newer "different" replaces an older "same"', () => {
    const a = job('Acme', 'X1');
    const b = job('Acme', 'X1b');
    const r = answer('Acme', 'X1', 'X1b', true, a, b);
    h.db.insert(duplicateAnswers).values({ jobId: a, runId: r, same: false, at: new Date((clock += 1000)) }).run();
    expect(titles(matchExamples(h.db, 'Acme'))).toEqual(['X1|different']);
  });

  it('an answer whose run names no copy, or whose job has no read, is skipped', () => {
    const j = job('Acme', 'P1');
    const r = h.db.insert(runs).values({ jobId: j, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: null, checked: [], failed: false }) }).returning().get();
    h.db.insert(duplicateAnswers).values({ jobId: j, runId: r.id, same: true, at: new Date() }).run();
    const bare = h.db.insert(jobs).values({ url: 'bare', urlKey: 'bare', status: 'initialized', statusChangedAt: new Date(), createdAt: new Date() }).returning().get().id;
    answer('Acme', 'Q', 'Qb', true, bare);
    answer('Acme', 'K1', 'K1b', true);
    expect(titles(matchExamples(h.db, 'Acme'))).toEqual(['K1|same']);
  });
});

describe('listedDup (I7)', () => {
  /** A job whose newest status event is `ev`, on a match run it names. */
  const moved = (ev: Partial<typeof statusEvents.$inferInsert> = {}, dup = true) => {
    const id = job('Acme', 'Eng');
    const r = h.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date() }).returning().get();
    h.db.update(jobs).set({ status: 'done', outcome: 'Abandoned' }).where(eq(jobs.id, id)).run();
    const e = h.db.insert(statusEvents).values({ jobId: id, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', note: 'duplicate', at: new Date(), dupRun: dup ? r.id : null, ...ev }).returning().get();
    return { id, run: r.id, ev: e.id };
  };

  it('a Done job whose newest event is the move and has no answer is listed with that event and run', () => {
    const m = moved();
    expect(listedDup(h.db, m.id)).toEqual({ eventId: m.ev, runId: m.run });
  });

  it('not listed: an event with dup_run null, a later event, a job no longer Done, an archived job, an unknown job', () => {
    const plain = moved({}, false);
    const later = moved();
    h.db.insert(statusEvents).values({ jobId: later.id, fromStatus: 'done', toStatus: 'initialized', at: new Date() }).run();
    const left = moved();
    h.db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, left.id)).run();
    const archived = moved();
    h.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, archived.id)).run();
    expect([plain, later, left, archived].map((m) => listedDup(h.db, m.id))).toEqual([null, null, null, null]);
    expect(listedDup(h.db, 99_999)).toBeNull();
  });

  it('a copy whose outcome the user changed since the move is neither moved nor listed (the low-score rule: the outcome is still the event\'s)', () => {
    const m = moved();
    expect(movedCopy(h.db, m.id)).toMatchObject({ eventId: m.ev });
    h.db.update(jobs).set({ outcome: 'Rejected' }).where(eq(jobs.id, m.id)).run();
    expect([movedCopy(h.db, m.id), listedDup(h.db, m.id)]).toEqual([null, null]);
    const untouched = moved(); // a sibling keeps its outcome: only the changed one drops
    expect(listedDup(h.db, untouched.id)).not.toBeNull();
  });

  it('an answer for its run hides it; an answer for another run does not; a newer move on a new run is listed again', () => {
    const [a, b] = [moved(), moved()];
    writeDupAnswer(h.db, a.id, a.run, null, new Date(), null);
    writeDupAnswer(h.db, b.id, a.run, true, new Date(), null);
    expect([listedDup(h.db, a.id), listedDup(h.db, b.id)]).toEqual([null, { eventId: b.ev, runId: b.run }]);
  });
});

describe('one run, several answers: (job, run, other) (backlog 200, I9)', () => {
  type L = { id: number; via: 'ai' | 'post' | 'title' };
  const run = (jobId: number, copyOf: number | null, looks?: L[]) => h.db.insert(runs).values({ jobId, kind: 'match', state: 'done', createdAt: new Date(),
    outputJson: JSON.stringify({ copyOf, checked: looks?.map((l) => l.id) ?? [copyOf], failed: false, confidence: 90, ...(looks && { looks: looks.map((l) => ({ exact: false, verdict: 'same', confidence: 90, ...l })) }) }) }).returning().get().id;
  const row = (jobId: number, runId: number, otherId: number | null, same: boolean | null = false) => h.db.insert(duplicateAnswers).values({ jobId, runId, otherId, same, at: new Date((clock += 1000)) }).run();
  const others = () => matchExamples(h.db, 'Acme').map((x) => x.titleB).sort();

  it('two row answers in one run are two examples', () => {
    const [a, b, c] = [job('Acme', 'A'), job('Acme', 'B'), job('Acme', 'C')];
    const r = run(a, b, [{ id: b, via: 'ai' }, { id: c, via: 'ai' }]);
    row(a, r, b);
    row(a, r, c);
    expect(others()).toEqual(['B', 'C']);
  });

  it("a known post's answer is no example, an AI look's answer in the same run is", () => {
    const [a, post, ai] = [job('Acme', 'A'), job('Acme', 'Post'), job('Acme', 'Ai')];
    const r = run(a, post, [{ id: post, via: 'post' }, { id: ai, via: 'ai' }]);
    row(a, r, post);
    row(a, r, ai);
    expect(others()).toEqual(['Ai']);
  });

  it('an OK-all for one look hides only that look', () => {
    const [a, b, c] = [job('Acme', 'A'), job('Acme', 'B'), job('Acme', 'C')];
    const r = run(a, b, [{ id: b, via: 'ai' }, { id: c, via: 'ai' }]);
    row(a, r, b);
    row(a, r, c);
    row(a, r, b, null);
    expect(others()).toEqual(['C']);
  });

  it("a legacy null other_id keys by the run's copyOf", () => {
    const [a, b] = [job('Acme', 'A'), job('Acme', 'B')];
    const r = run(a, b);
    row(a, r, null, true);
    row(a, r, b);
    expect(newestAnswers([{ jobId: a, runId: r, otherId: b }, { jobId: a, runId: r, otherId: null }], () => b)).toEqual([{ jobId: a, runId: r, otherId: b }]);
    expect(matchExamples(h.db, 'Acme').map((x) => [x.titleB, x.same])).toEqual([['B', false]]);
  });

  it('a moved copy with two looks stays listed after one row answer; the listed one (or a legacy null row) answers it', () => {
    const [flag, other] = [job('Acme', 'F'), job('Acme', 'O')];
    const move = () => {
      const id = job('Acme', 'A');
      const r = run(id, flag);
      h.db.update(jobs).set({ status: 'done', outcome: 'Abandoned', duplicateOf: flag }).where(eq(jobs.id, id)).run();
      const e = h.db.insert(statusEvents).values({ jobId: id, fromStatus: 'initialized', toStatus: 'done', outcome: 'Abandoned', at: new Date(), dupRun: r }).returning().get();
      return { id, r, listed: { eventId: e.id, runId: r } };
    };
    const [m, legacy] = [move(), move()];
    row(m.id, m.r, other);
    expect(listedDup(h.db, m.id)).toEqual(m.listed);
    row(m.id, m.r, flag);
    expect(listedDup(h.db, m.id)).toBeNull();
    expect(listedDup(h.db, legacy.id)).toEqual(legacy.listed); // the sibling's rows answer nothing of this one
    row(legacy.id, legacy.r, null);
    expect(listedDup(h.db, legacy.id)).toBeNull();
  });
});
