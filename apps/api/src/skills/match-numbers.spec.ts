import { overall, type JobDetail, type ListSkill, type StoredMatch } from '@jh/shared';
import { asc, desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { learnedPrefs, profile, ratingEvents, runs, skillMatches, statusEvents } from '../db/schema';
import { makeFixture, scoreOut, seedRun, type Fixture } from '../jobs/test-helpers';
import * as state from './state';

vi.mock('./state', async (original) => {
  const real = await original<typeof import('./state')>();
  return { ...real, readSettings: vi.fn(real.readSettings) };
});

const RESUME = 'I built widgets for years.';
const KEY = state.resumeKeyOf({ resumeText: RESUME, linkedinText: null })!;
const skill = (name: string): ListSkill => ({ name, kind: 'tool', lastYear: 2023, platform: null, from: 'list', evidence: '' });
const item = (name: string) => ({
  name, need: 'required' as const, importance: 'core' as const, similarOk: false, quote: name,
  options: [{ skill: name, match: 'yes' as const, evidence: '', listSkill: name, proven: false }],
});
/** The one required skill is met: the match says 10. */
const REPLY: StoredMatch = { items: [item('Node.js')], mainLanguage: null, kindOfWork: null };
/** By the AI alone (3+5*5)/6 = 4.7; by the match 0.8*10 + 0.2*5 = 9. */
const BD = { skills: 3, level: 5, location: 5, pay: 5, bonus_equity: 5, culture: 5 };

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
  set({ resumeText: RESUME });
  state.putList(f.handle, { mode: 'on', resumeKey: KEY, state: 'done', listJson: JSON.stringify([skill('Node.js')]) });
});
afterEach(() => {
  vi.restoreAllMocks();
  f.cleanup();
});

const set = (v: Partial<typeof profile.$inferInsert>) => f.handle.db.update(profile).set(v).run();
let n = 0;
const create = () => f.svc.create([`https://a.com/m/${++n}`], false).created[0].id;
/** A finished read; the clock moves on, so what comes after is later. */
function read(jobId: number) {
  seedRun(f, { jobId, kind: 'read', state: 'done', output: { companyName: 'Initech', positionTitle: 'Widget Engineer', workMode: 'Remote', technologies: [], description: 'words' } });
  f.clock.t += 1000;
}
function score(jobId: number, o: Record<string, unknown> = {}, breakdown: Record<string, number> = BD) {
  seedRun(f, { jobId, kind: 'score', state: 'done', output: { ...scoreOut(4.7, breakdown), ...o } });
  f.clock.t += 1000;
}
const reads = (jobId: number) => f.handle.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(desc(runs.id)).all().filter((r) => r.kind === 'read');
function match(jobId: number, o: Partial<typeof skillMatches.$inferInsert> = {}) {
  const v = { state: 'done' as const, attempts: 1, readRunId: reads(jobId)[0]?.id, replyJson: JSON.stringify(REPLY), queuedAt: new Date(f.clock.t), ...o };
  f.handle.db.insert(skillMatches).values({ jobId, ...v }).onConflictDoUpdate({ target: skillMatches.jobId, set: v }).run();
}
/** A match still to be made, with no reply yet. */
const queued = (jobId: number, o: Partial<typeof skillMatches.$inferInsert> = {}) => match(jobId, { state: 'queued', attempts: 0, readRunId: null, replyJson: null, ...o });
/** A scored job with no match row. */
function job(o?: Record<string, unknown>, breakdown?: Record<string, number>) {
  const id = create();
  read(id);
  score(id, o, breakdown);
  return id;
}
const listed = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
/** The score as the browser works it out from the detail alone. */
const own = (d: JobDetail) => overall(d.scoreDetail, d.yourScores, { weights: d.scoreWeights!, share: d.scoreShare, line: d.scoreLine }, d.skillScore).score;
/** The list's score, after checking the detail and the browser agree. */
function shown(id: number) {
  const d = f.svc.detail(id);
  expect(listed(id).score).toBe(d.score);
  expect(own(d)).toBe(d.score);
  return d;
}

describe('one overall for the list, the detail and the browser', () => {
  it('by the match', () => {
    const id = job();
    match(id);
    expect(shown(id)).toMatchObject({ score: 9, skillScore: 10, skillCounts: { matched: 1, total: 1 }, scoreShare: 80, scoreLine: 6 });
  });

  it('by the AI with no match, and the share is null with the mode off', () => {
    const id = job();
    expect(shown(id)).toMatchObject({ score: 4.7, skillScore: null, skillCounts: null, scoreShare: 80 });
    match(id);
    state.putList(f.handle, { mode: 'off' });
    expect(shown(id)).toMatchObject({ score: 4.7, skillScore: null, scoreShare: null });
  });

  it('held under the line by low pay, at the line in force', () => {
    const id = job({}, { skills: 3, level: 6, location: 6, pay: 2, bonus_equity: 6, culture: 6 });
    match(id);
    expect(shown(id).score).toBe(5.9);
    set({ autoDismissBelow: 7 });
    expect(shown(id)).toMatchObject({ score: 6.9, scoreLine: 7 });
  });

  it('capped by a dealbreaker', () => {
    const id = job({ dealbreakersHit: ['no travel'] });
    match(id);
    expect(shown(id).score).toBe(2);
  });

  it('with your own Skills and share, match or not', () => {
    const id = job();
    f.svc.setScores(id, { skills: 8 });
    expect(shown(id)).toMatchObject({ score: 7.4, skillScore: null }); // 0.8*8 + 0.2*5
    match(id);
    state.putList(f.handle, { share: 50 });
    expect(shown(id)).toMatchObject({ score: 6.5, skillScore: 10 });
  });

  it('gives a job never scored no number from its match', () => {
    const id = create();
    read(id);
    match(id);
    expect(shown(id)).toMatchObject({ score: null, skillScore: null });
    queued(id);
    expect(listed(id)).not.toHaveProperty('matching');
  });
});

describe('which match counts', () => {
  it('not one older than the newest read the shown score could see', () => {
    const id = create();
    read(id);
    match(id);
    read(id);
    score(id);
    expect(shown(id).score).toBe(4.7);
  });

  it('one whose job was read again before the shown score, when that read failed', () => {
    const id = create();
    read(id);
    match(id);
    seedRun(f, { jobId: id, kind: 'read', state: 'failed', errorKind: 'removed', finishedAt: f.clock.t });
    f.clock.t += 1000;
    score(id);
    expect(shown(id).score).toBe(9);
  });

  it('one whose read is followed by a read that finished after the shown score', () => {
    const id = job();
    match(id);
    read(id);
    expect(shown(id).score).toBe(9);
  });

  it('judges a read by when it finished, not when it was queued', () => {
    const id = create();
    read(id);
    match(id);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', finishedAt: f.clock.t + 60_000 });
    score(id);
    expect(f.svc.detail(id).score).toBe(9);
  });

  it('not one whose reply cannot be read, or says no number', () => {
    const id = job();
    match(id, { replyJson: 'garbage' });
    expect(shown(id).score).toBe(4.7);
    match(id, { replyJson: JSON.stringify({ items: [], mainLanguage: null, kindOfWork: null }) });
    expect(shown(id)).toMatchObject({ score: 4.7, skillScore: null, skillCounts: null });
    f.handle.db.update(skillMatches).set({ state: 'queued' }).run();
    expect(listed(id)).toMatchObject({ score: null, matching: true });
  });

  it('none without a resume or LinkedIn text, with unreadable edits or with no list', () => {
    const id = job();
    match(id);
    set({ resumeText: null });
    expect(shown(id).score).toBe(4.7);
    set({ resumeText: RESUME });
    state.putList(f.handle, { editsJson: 'garbage' });
    expect(shown(id).score).toBe(4.7);
    state.putList(f.handle, { editsJson: '{}', listJson: null });
    expect(shown(id).score).toBe(4.7);
  });
});

describe('a match still to be made', () => {
  const pending = (id: number) => {
    for (const j of [listed(id), f.svc.detail(id), f.svc.summariesOf([id])[0]]) expect(j).toMatchObject({ score: null, matching: true });
  };
  const aiShows = (id: number) => {
    const s = listed(id);
    expect(s.score).toBe(4.7);
    expect(s).not.toHaveProperty('matching');
  };

  it('shows no number while queued or running, between its two tries too', () => {
    const id = job();
    queued(id);
    pending(id);
    queued(id, { state: 'running', attempts: 1 });
    pending(id);
    queued(id, { attempts: 1 });
    pending(id);
    queued(id, { replyJson: 'garbage', readRunId: reads(id)[0].id });
    pending(id);
  });

  it("shows the AI's number once no call can start or nothing waits", () => {
    const id = job();
    const other = job();
    queued(id);
    queued(other, { error: 'The account is out of quota.' });
    aiShows(other); // its own row's error
    pending(id);
    f.enq.state = () => ({ aiPaused: { kind: 'unknown', message: 'paused' } });
    aiShows(id);
    f.enq.state = () => ({});
    f.svc.onCallsHeld(() => true); // the worker's hold: every waiting job, not only the one that failed
    aiShows(id);
    f.svc.onCallsHeld(() => false);
    pending(id);
    state.putList(f.handle, { mode: 'off' });
    aiShows(id);
    state.putList(f.handle, { mode: 'on' });
    set({ resumeText: ' ' });
    aiShows(id);
    set({ resumeText: RESUME });
    state.putList(f.handle, { editsJson: 'garbage' });
    aiShows(id);
  });

  it("keeps the AI's number while a job scored before is matched for the first time, still owed", () => {
    const id = job();
    score(id);
    queued(id, { owed: 1 });
    for (const j of [listed(id), f.svc.detail(id), f.svc.summariesOf([id])[0]]) {
      expect(j).toMatchObject({ score: 4.7, owed: true });
      expect(j).not.toHaveProperty('matching');
    }
  });

  it('counts a score as the first when the runs before it had no output', () => {
    const id = create();
    read(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: null });
    seedRun(f, { jobId: id, kind: 'score', state: 'failed', errorKind: 'unknown' });
    f.clock.t += 1000;
    score(id);
    queued(id);
    pending(id);
  });

  it('shows the number of the last match while it is matched again', () => {
    const id = job();
    match(id, { state: 'queued' });
    expect(shown(id).score).toBe(9);
    expect(listed(id)).not.toHaveProperty('matching');
  });

  it('gives a rating back with the match counted', () => {
    const id = job();
    match(id);
    expect(f.svc.setScores(id, { level: 10 })).toEqual({ score: 9.2 }); // 0.8*10 + 0.2*6
    expect(shown(id).score).toBe(9.2);
  });

  it('shows a score, not matching, with your own Skills', () => {
    const id = job();
    queued(id);
    f.svc.setScores(id, { skills: 8 });
    expect(shown(id)).toMatchObject({ score: 7.4 });
    expect(listed(id)).not.toHaveProperty('matching');
  });

  it("compares a rating and a move back with the AI's number, never with none", () => {
    set({ autoDismissOn: true, autoDismissBelow: 6 });
    const id = create();
    read(id);
    queued(id);
    score(id);
    f.scoreDone(id, 4.7);
    expect(f.svc.job(id).status).toBe('ingested'); // the decision waits
    f.svc.decide(id);
    const ev = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all().at(-1)!;
    expect(ev.dismissScore).toBe(4.7);
    expect(f.svc.setScores(id, { level: 6 })).toEqual({ score: 4.8 });
    expect(() => f.svc.moveBack(id, ev.id, { location: 6 })).toThrow('keep it below your line of 6');
    f.svc.moveBack(id, ev.id, { level: 10, location: 10, pay: 10, culture: 10 });
    expect(f.svc.job(id).status).toBe('ingested');
  });

  it('is not moved by "Filter now", and neither is a job whose decision is owed', () => {
    set({ autoDismissOn: true, autoDismissBelow: 6 });
    const [waiting, owed, plain] = [job(), job(), job()];
    for (const id of [waiting, owed, plain]) f.svc.markIngested(id);
    queued(waiting);
    queued(owed, { owed: 1, error: 'out of quota' });
    expect(listed(owed)).toMatchObject({ score: 4.7, owed: true });
    expect(listed(plain)).not.toHaveProperty('owed');
    expect(f.svc.dismissBelowLine(6)).toEqual({ moved: 1 });
    expect(f.svc.job(plain).status).toBe('done');
  });
});

it('the score hook filters on the number with the match', () => {
  set({ autoDismissOn: true, autoDismissBelow: 6 });
  const id = create();
  read(id);
  match(id);
  score(id);
  f.scoreDone(id, 4.7);
  expect(f.svc.job(id).status).toBe('ingested');
});

it('a move to Applied and a rescore of a rated job store the number with the match', () => {
  const [applied, rated] = [job(), job()];
  for (const id of [applied, rated]) {
    match(id);
    f.svc.markIngested(id);
  }
  f.svc.setStatus(applied, 'applied', 'user');
  f.svc.setScores(rated, { level: 10 });
  score(rated);
  f.svc.decide(rated);
  const stored = (kind: string) => f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.kind, kind)).all().map((r) => [r.jobId, r.aiScore, r.score]);
  expect(stored('applied')).toEqual([[applied, 4.7, 9]]);
  expect(stored('rescore')).toEqual([[rated, 4.7, 9.2]]); // 0.8*10 + 0.2*6
});

it('the learned line names no before and after once the match is used', () => {
  const pref = f.handle.db.insert(learnedPrefs).values({ text: 'pay is low', origin: 'learned', createdAt: new Date(), updatedAt: new Date() }).returning({ id: learnedPrefs.id }).get().id;
  const id = job({ learned: { sent: [pref], runId: null, adjustments: [{ criterion: 'pay', delta: -1, preferenceId: pref, because: 'low' }] } });
  expect(f.svc.detail(id).learning).toMatchObject({ kind: 'adjusted', after: 4.7, before: 4.8 });
  match(id);
  expect(f.svc.detail(id).learning).toMatchObject({ kind: 'adjusted', before: null });
  f.handle.db.delete(skillMatches).run();
  f.svc.setScores(id, { skills: 8 }); // your own Skills counts the same way
  expect(f.svc.detail(id).learning).toMatchObject({ kind: 'adjusted', before: null });
});

it('reads the skills once for a list or a sweep of 1,000 jobs', () => {
  set({ autoDismissOn: true, autoDismissBelow: 6 });
  f.handle.sqlite.transaction(() => {
    for (let i = 0; i < 1000; i++) match(job());
  })();
  vi.mocked(state.readSettings).mockClear();
  expect(f.svc.list().jobs).toHaveLength(1000);
  expect(state.readSettings).toHaveBeenCalledTimes(1);
  f.svc.dismissBelowLine(6);
  expect(state.readSettings).toHaveBeenCalledTimes(2);
}, 60_000);
