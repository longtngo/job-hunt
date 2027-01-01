import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copy, errorMessage, SNOOZE_WAKE_NOTE, statusLabel, type ActivityEvent } from '@jh/shared';
import { makeFixture, seedRun, type Fixture, historyOverall } from '../jobs/test-helpers';
import { duplicateAnswers, jobs, learnRuns, profile, ratingEvents, rounds, runs, searches, searchHits, searchRuns, statusEvents } from '../db/schema';
import { ActivityService } from './activity.service';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(() => f.cleanup());

const iso = (t: number) => new Date(t).toISOString();
const tick = (ms = 1000) => void (f.clock.t += ms);
const svc = () => new ActivityService(f.handle, () => f.clock.t);
const all = () => svc().list().events;
const forJob = (id: number) => all().filter((e) => e.jobId === id);
/** A job as the add-links path makes it (status initialized, "Link added" event), read done. */
const mk = (n: number): number => {
  const r = f.svc.create([`https://example.com/jobs/${n}`], false);
  tick();
  f.svc.markIngested(r.created[0].id);
  tick();
  return r.created[0].id;
};
type RunSeed = { kind?: string; state?: string; model?: string | null; errorKind?: string | null; error?: string | null; output?: string | null; finishedAt?: number | null; roundId?: number };
/** Inserts a run with every column the mapper reads (seedRun has no model). */
const addRun = (jobId: number, v: RunSeed = {}) => {
  const t = f.clock.t;
  f.handle.db.insert(runs).values({
    jobId, kind: v.kind ?? 'read', state: v.state ?? 'done', model: v.model === undefined ? 'm' : v.model, errorKind: v.errorKind ?? null,
    error: v.error ?? null, outputJson: v.output ?? null, roundId: v.roundId ?? null, createdAt: new Date(t), startedAt: new Date(t),
    finishedAt: v.finishedAt === null ? null : new Date(v.finishedAt ?? t),
  }).run();
};
const texts = (es: ActivityEvent[]) => es.map((e) => e.text);

describe('status events', () => {
  it('maps each status move', () => {
    // One fixture, several jobs, interleaved times.
    const a = mk(1); // Link added, then initialized -> ingested (no event)
    const b = mk(2);
    f.svc.setStatus(a, 'applied', 'user');
    tick();
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' }); // Passed
    tick();
    f.svc.setStatus(a, 'interviewing', 'user');
    tick();
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Accepted', note: 'Took it $5 | "x"\nline2' });
    tick();
    const c = mk(3);
    f.svc.setStatus(c, 'done', 'system', { outcome: 'Rejected', note: 'n', dismiss: { score: 3.04, below: 5, refresh: false } });
    tick();
    const d = mk(4);
    f.svc.setStatus(d, 'done', 'system', { outcome: 'Rejected', dismiss: { score: 3, below: 5, refresh: true } });
    tick();
    // done -> ingested (the move back): no service path writes it from here, so insert it as the app's move-back does.
    f.handle.db.insert(statusEvents).values({ jobId: b, fromStatus: 'done', toStatus: 'ingested', at: new Date(f.clock.t) }).run();
    tick();
    const s = mk(7); // a move to the Inbox that is not from Done is a plain move
    f.handle.db.insert(statusEvents).values({ jobId: s, fromStatus: 'screening', toStatus: 'ingested', at: new Date(f.clock.t) }).run();
    tick();
    const g = mk(6);
    f.svc.setStatus(g, 'applied', 'user');
    tick();
    f.svc.setStatus(g, 'done', 'user', { outcome: 'Abandoned' }); // not from the Inbox: a plain Done, not a Pass
    tick();
    const u = mk(5); // an undone Applied leaves no trace
    f.svc.setStatus(u, 'applied', 'user');
    f.svc.setStatus(u, 'ingested', 'user');

    expect(forJob(a).map((e) => [e.kind, e.who, e.text, e.detail, e.applied])).toEqual([
      ['status', 'you', 'Finished: Accepted', 'Note: Took it $5 | "x"\nline2', false],
      ['status', 'you', 'Moved to Interviewing', null, false],
      ['status', 'you', 'Moved to Applied', null, true],
      ['added', 'you', copy.linkAdded, null, false],
    ]);
    expect(forJob(b).map((e) => [e.kind, e.who, e.text])).toEqual([
      ['status', 'you', 'Moved back to the Inbox'],
      ['dismiss', 'you', 'Passed'],
      ['added', 'you', copy.linkAdded],
    ]);
    expect(forJob(c)[0]).toMatchObject({ kind: 'dismiss', who: 'app', text: 'Auto-dismissed: fit score 3.0 is below your line of 5.', detail: 'Note: n', applied: false });
    expect(forJob(d)[0]).toMatchObject({ kind: 'dismiss', who: 'app', text: 'Auto-dismissed after a research refresh: fit score 3.0 is below your line of 5.' });
    expect(forJob(u).map((e) => e.text)).toEqual([copy.linkAdded]);
    expect(forJob(s).map((e) => e.text)).toEqual([`Moved to ${statusLabel('ingested')}`, copy.linkAdded]);
    expect(forJob(g).map((e) => [e.kind, e.text])).toEqual([['status', 'Finished: Abandoned'], ['status', 'Moved to Applied'], ['added', copy.linkAdded]]);
    // Every event: ISO `at`, job id, flags; applied is true only for the move to Applied.
    expect(all().filter((e) => e.applied).map((e) => e.text)).toEqual(['Moved to Applied', 'Moved to Applied']);
    for (const e of all()) expect(e.at).toBe(new Date(e.at).toISOString());
    expect(all().map((e) => e.at)).toEqual(all().map((e) => e.at).sort().reverse());
  });

  it('an automatic wake is the app\'s: "Back from snooze", no note line; a snooze and a hand move out of it stay yours', () => {
    const w = mk(8), h = mk(9);
    f.svc.setStatus(w, 'snoozed', 'user', { snoozeUntil: iso(f.clock.t + 1000) });
    tick(2000);
    expect(f.svc.wake(w)).toBe(true);
    f.svc.setStatus(h, 'snoozed', 'user'); tick();
    f.svc.setStatus(h, 'ingested', 'user', { note: 'back by hand' });
    expect(forJob(w).slice(0, 2).map((e) => [e.kind, e.who, e.text, e.detail])).toEqual([['status', 'app', 'Back from snooze', null], ['status', 'you', 'Moved to Snoozed', null]]);
    expect(forJob(h).slice(0, 2).map((e) => [e.who, e.text, e.detail])).toEqual([['you', 'Moved to Inbox', 'Note: back by hand'], ['you', 'Moved to Snoozed', null]]);
  });

  it('a hand move out of snooze carrying the wake sentence as its note is not a wake: it reads as yours', () => {
    const u = mk(10), d = mk(11);
    for (const id of [u, d]) f.svc.setStatus(id, 'snoozed', 'user', { snoozeUntil: iso(f.clock.t + 1000) });
    tick();
    f.svc.setStatus(u, 'ingested', 'user', { note: SNOOZE_WAKE_NOTE });
    f.svc.setStatus(d, 'done', 'user', { outcome: 'Rejected', note: SNOOZE_WAKE_NOTE });
    expect(forJob(u)[0]).toMatchObject({ who: 'you', text: 'Moved to Inbox' });
    expect(forJob(d)[0]).toMatchObject({ who: 'you', text: 'Finished: Rejected' });
  });

  it('an auto-dismiss from the sweep shows its sentence once; a note of its own is kept', () => {
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    const scored = (n: number, score: number) => {
      const id = mk(n);
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
      return id;
    };
    const a = scored(1, 2);
    expect(f.svc.dismissBelowLine(5)).toEqual({ moved: 1 });
    const own = scored(2, 3);
    f.svc.setStatus(own, 'done', 'system', { outcome: 'Rejected', note: 'my own words', dismiss: { score: 3, below: 5, refresh: false } });
    expect(forJob(a)[0]).toMatchObject({ kind: 'dismiss', who: 'app', text: 'Auto-dismissed: fit score 2.0 is below your line of 5.', detail: null });
    expect(forJob(own)[0]).toMatchObject({ text: 'Auto-dismissed: fit score 3.0 is below your line of 5.', detail: 'Note: my own words' });
  });

  it('a copy the AI moved reads "Added by the AI to a job you have: same job as <Company - Title>, N% sure", hostile names kept verbatim; a user Done keeps its wording', () => {
    const orig = mk(1);
    const own = mk(2);
    const odd = 'Ac me\nco $HOME | [x] *y* -z';
    addRun(orig, { output: JSON.stringify({ companyName: odd, positionTitle: '-Staff $(id) | Eng\n[2]*', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] }) });
    const copyJob = (id: number, output: object | null) => {
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: output && JSON.stringify(output) }).returning().get();
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
      tick();
    };
    const c = mk(3);
    copyJob(c, { copyOf: orig, checked: [orig], failed: false, confidence: 92 });
    const d = mk(4);
    copyJob(d, { copyOf: orig, checked: [orig], failed: false }); // no confidence: the clause is left out
    const e = mk(5);
    copyJob(e, { copyOf: 9999, checked: [], failed: false, confidence: 92 }); // an original that is gone
    f.svc.setStatus(own, 'done', 'user', { outcome: 'Abandoned' });
    expect(forJob(c)[0]).toMatchObject({ kind: 'status', who: 'app', text: `Added by the AI to a job you have: same job as ${odd} - -Staff $(id) | Eng\n[2]*, 92% sure` });
    expect(forJob(d)[0].text).toBe(`Added by the AI to a job you have: same job as ${odd} - -Staff $(id) | Eng\n[2]*`);
    expect(forJob(e)[0].text).toBe('Added by the AI to a job you have');
    expect(forJob(own)[0].text).toBe('Passed');
  });

  it('the move of a known post is worded as another post of a job you have', () => {
    const orig = mk(1);
    addRun(orig, { output: JSON.stringify({ companyName: 'Acme', positionTitle: 'Engineer', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] }) });
    const move = (n: number, copyOf: number) => {
      const id = mk(n);
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf, checked: [copyOf], failed: false, confidence: 90, knownPost: { urlKey: 'k' } }) }).returning().get();
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
      tick();
      return id;
    };
    const known = move(2, orig);
    const gone = move(3, 9999);
    expect(forJob(known)[0].text).toBe('Added as another post of a job you have: Acme - Engineer');
    expect(forJob(gone)[0].text).toBe('Added by the AI to a job you have');
  });

  it('the moved copies of one original cost the same reads of runs as one: the match runs are read once and the original labelled once', () => {
    const orig = mk(1);
    addRun(orig, { output: JSON.stringify({ companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] }) });
    const move = (n: number) => {
      const id = mk(n);
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 90 }) }).returning().get();
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
      tick();
    };
    const runReads = () => {
      const seen: string[] = [];
      const prepare = f.handle.sqlite.prepare.bind(f.handle.sqlite) as (q: string) => unknown;
      const spy = vi.spyOn(f.handle.sqlite, 'prepare').mockImplementation(((q: string) => (seen.push(q), prepare(q))) as never);
      const texts = all().filter((e) => e.text.startsWith('Added by the AI')).map((e) => e.text);
      spy.mockRestore();
      return { reads: seen.filter((q) => q.includes('from "runs"')).length, texts };
    };
    move(2);
    const one = runReads();
    move(3); move(4); move(5);
    const four = runReads();
    expect(one.texts).toHaveLength(1);
    expect(four.texts).toEqual(Array(4).fill('Added by the AI to a job you have: same job as Acme - Eng, 90% sure'));
    expect(four.reads).toBe(one.reads);
  });

  it("an answer's done -> initialized reads by its answer, an OK or a user's own does not; the older of two answers keeps its own wording", () => {
    const orig = mk(1);
    /** A moved copy given each answer in turn (null = OK); each real answer is followed by the copy being moved again on the same run. */
    const answered = (n: number, given: (boolean | null)[]) => {
      const id = mk(n);
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 92 }) }).returning().get();
      const move = () => { tick(); f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id }); };
      move();
      given.forEach((same, i) => {
        tick();
        f.handle.db.insert(duplicateAnswers).values({ jobId: id, runId: run.id, same, at: new Date(f.clock.t) }).run();
        if (same !== null) f.svc.setStatus(id, 'initialized', 'system');
        if (i < given.length - 1) move();
      });
      return id;
    };
    const not = answered(2, [false]);
    const yes = answered(3, [true]);
    const ok = answered(4, [null]);
    const both = answered(5, [false, true]);
    const late = answered(7, [false]);
    f.handle.db.insert(duplicateAnswers).values({ jobId: late, runId: f.handle.db.select().from(runs).where(eq(runs.jobId, late)).get()!.id, same: null, at: new Date(f.clock.t) }).run(); // an OK in the same millisecond
    const own = mk(6);
    f.svc.setStatus(own, 'done', 'user', { outcome: 'Abandoned' });
    tick();
    f.svc.setStatus(own, 'initialized', 'system');
    const finished = mk(8); // a link you finished yourself, then said is a different job: no run, no answer
    f.handle.db.update(jobs).set({ duplicateOf: orig, status: 'initialized' }).where(eq(jobs.id, finished)).run();
    f.svc.setStatus(finished, 'done', 'user', { outcome: 'Abandoned', note: 'duplicate' });
    tick();
    f.svc.unfold(finished);
    const back = (id: number) => forJob(id).filter((e) => /Back in the Inbox|Moved to Being read/.test(e.text)).map((e) => e.text);
    expect(back(finished)).toEqual(['Back in the Inbox: you said it is not the same job']);
    expect(back(not)).toEqual(['Back in the Inbox: you said it is not the same job']);
    expect(back(yes)).toEqual(['Back in the Inbox to re-apply']);
    expect(back(ok)).toEqual([]);
    expect(back(both)).toEqual(['Back in the Inbox to re-apply', 'Back in the Inbox: you said it is not the same job']);
    expect(back(late)).toEqual(['Back in the Inbox: you said it is not the same job']);
    expect(back(own)).toEqual([`Moved to ${statusLabel('initialized')}`]);
  });

  it('a moved copy answered on two rows reads as one answered event', () => {
    const [a, b, id] = [mk(1), mk(2), mk(3)];
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf: a, checked: [a, b], failed: false, confidence: 92 }) }).returning().get();
    tick();
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    tick();
    for (const otherId of [a, b]) f.handle.db.insert(duplicateAnswers).values({ jobId: id, runId: run.id, otherId, same: false, at: new Date(f.clock.t) }).run();
    f.svc.setStatus(id, 'initialized', 'system');
    expect(forJob(id).map((e) => e.text).filter((t) => /Back in the Inbox|Moved to Being read/.test(t))).toEqual(['Back in the Inbox: you said it is not the same job']);
  });

  it('a copy that came back because the post it copied closed reads by the app, with its sentence and no note', () => {
    const orig = mk(1);
    const id = mk(2);
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(f.clock.t), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 92 }) }).returning().get();
    tick();
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    tick();
    f.svc.setStatus(id, 'initialized', 'system', { note: copy.closedPost.back, backFrom: orig });
    expect(forJob(id)[0]).toMatchObject({ kind: 'status', who: 'app', text: copy.closedPost.back, detail: null });
  });

  it('a hand job shows Added by hand and no read', () => {
    const r = f.svc.createManual({ company: 'Acme', title: 'Dev' });
    const id = 'created' in r ? r.created.id : -1;
    const [row] = f.handle.db.select().from(runs).where(eq(runs.jobId, id)).all();
    expect(row).toMatchObject({ kind: 'read', state: 'done', model: null });
    expect(forJob(id).map((e) => [e.kind, e.who, e.text])).toEqual([['added', 'you', copy.addedByHand]]);
    // The same read with a model is shown, so the hand job's silence is the null model, not the kind.
    tick();
    addRun(id, { model: 'm' });
    expect(texts(forJob(id))).toEqual(['Read the post', copy.addedByHand]);
  });

  it('found by search only through search_hits.job_id, once', () => {
    const a = f.svc.create(['https://example.com/jobs/a'], false).created[0].id;
    const b = f.svc.create(['https://example.com/jobs/b'], false).created[0].id;
    const existing = f.svc.create(['https://example.com/jobs/c'], false).created[0].id;
    const name = 'It\'s "q" $HOME | a\nb';
    const h = f.handle.db;
    const s = h.insert(searches).values({ name, queries: 'q', sites: '', cap: 5, createdAt: new Date(0), updatedAt: new Date(0), deletedAt: new Date(1) }).returning({ id: searches.id }).get();
    const s2 = h.insert(searches).values({ name: 'Other', queries: 'q', sites: '', cap: 5, createdAt: new Date(0), updatedAt: new Date(0) }).returning({ id: searches.id }).get();
    const run = (searchId: number) => h.insert(searchRuns).values({ searchId, trigger: 'manual', state: 'running', startedAt: new Date(0) }).returning({ id: searchRuns.id }).get().id;
    const r1 = run(s.id);
    h.update(searchRuns).set({ state: 'done' }).where(eq(searchRuns.id, r1)).run();
    const r2 = run(s2.id);
    const hit = (runId: number, jobId: number | null, addedAnywayJobId: number | null = null) =>
      h.insert(searchHits).values({ runId, url: 'u', urlKey: 'k', title: 't', snippet: 's', verdict: 'added', jobId, addedAnywayJobId }).run();
    hit(r1, b); // lowest hit id wins, though a later hit of another search names the same job
    hit(r2, b);
    hit(r2, null, existing); // Add anyway on an existing job: not a find
    expect(forJob(a)[0]).toMatchObject({ kind: 'added', who: 'you', text: copy.linkAdded });
    expect(forJob(existing)[0]).toMatchObject({ kind: 'added', who: 'you', text: copy.linkAdded });
    const eb = forJob(b).filter((e) => e.kind === 'added');
    expect(eb).toHaveLength(1);
    expect(eb[0]).toMatchObject({ who: 'app', text: `Found by search "${name}"` });
  });
});

describe('odd stored rows fall to the plain wording', () => {
  it('a Done move with no outcome, a dismiss score with no line, a rating of an unknown criterion, a round run with no round', () => {
    const id = mk(1);
    const h = f.handle.db;
    const at = (d: number) => new Date(f.clock.t + d);
    h.insert(statusEvents).values([
      { jobId: id, fromStatus: 'applied', toStatus: 'done', outcome: null, at: at(1) },
      { jobId: id, fromStatus: 'ingested', toStatus: 'done', outcome: 'Rejected', dismissScore: 3, dismissBelow: null, at: at(2) },
      { jobId: id, fromStatus: 'ingested', toStatus: 'done', outcome: 'Rejected', dismissScore: null, dismissBelow: 5, at: at(2) },
    ]).run();
    h.insert(ratingEvents).values({ jobId: id, kind: 'score', by: 'user', criterion: 'mystery', value: 4, score: null, at: at(3) }).run();
    addRun(id, { kind: 'round', finishedAt: f.clock.t + 4 });
    expect(forJob(id).slice(0, 5).map((e) => [e.text, e.detail])).toEqual([
      ['Prepared for round', null], ['You rated mystery 4', null], ['Finished: Rejected', null], ['Finished: Rejected', null], ['Moved to Finished', null],
    ]);
  });
});

describe('archive and ratings', () => {
  it('every archived job is one Archived event at archivedAt; a restored job has none', () => {
    const a = mk(1);
    const b = mk(2);
    f.svc.patch(a, { archived: true });
    tick();
    f.svc.patch(b, { archived: true });
    f.svc.patch(b, { archived: false });
    const arch = all().filter((e) => e.text === 'Archived');
    expect(arch).toHaveLength(1);
    expect(arch[0]).toMatchObject({ kind: 'dismiss', who: 'you', jobId: a, at: iso(f.clock.t - 1000) });
  });

  it('rating actions group into one event', () => {
    const id = mk(1);
    const rated = () => forJob(id).filter((e) => e.kind === 'rating');
    f.svc.setScores(id, { skills: 7, level: 4 });
    tick();
    expect(rated()[0]).toMatchObject({ who: 'you', text: 'You rated Skills 7, Level 4' });
    f.svc.setScores(id, { skills: null, level: null });
    tick();
    expect(rated()[0].text).toBe('You cleared Skills, Level');
    f.svc.setScores(id, { pay: 6, culture: 3, location: 2 });
    tick();
    f.svc.setScores(id, { pay: 5, location: null });
    tick();
    expect(rated()[0].text).toBe('You rated Pay 5 and cleared Location');
    f.svc.setScores(id, historyOverall(8)); // an overall an earlier version wrote still reads in the report
    tick();
    expect(rated()[0]).toMatchObject({ text: 'You rated Overall 8', detail: 'Score now 4.0' });
    f.svc.setScores(id, { skills: 7, level: 4, pay: null }, 'back');
    tick();
    expect(rated()[0].text).toBe("Went back to the AI's scores");
    f.svc.setScores(id, { skills: 5 }, 'undo');
    tick();
    expect(rated()[0].text).toBe("Undid going back to the AI's scores");
    // More rows than events: a multi-row action is ONE event, and two actions at different times are two.
    const rows = f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all();
    expect(rows.length).toBeGreaterThan(rated().length);
    expect(rated().map((e) => e.text)).toEqual([
      "Undid going back to the AI's scores", "Went back to the AI's scores", 'You rated Overall 8',
      'You rated Pay 5 and cleared Location', 'You rated Pay 6, Culture 3, Location 2', 'You cleared Skills, Level', 'You rated Skills 7, Level 4',
    ]);
  });

  it('two jobs rated at the same instant are two events', () => {
    const a = mk(1);
    const b = mk(2);
    f.svc.setScores(a, { skills: 7 });
    f.svc.setScores(b, { skills: 3 });
    expect(all().filter((e) => e.kind === 'rating').map((e) => [e.jobId, e.text])).toEqual([[b, 'You rated Skills 3'], [a, 'You rated Skills 7']]);
  });

  it('a mixed group reads "rated A 7 and cleared B, C"; rescore, applied and pass rows give no rating event', () => {
    const id = mk(1);
    f.svc.setScores(id, { skills: 3, level: 3, pay: 3 });
    tick();
    f.svc.setScores(id, { culture: 7, skills: null, level: null });
    expect(forJob(id).filter((e) => e.kind === 'rating')[0].text).toBe('You rated Culture 7 and cleared Skills, Level');
    tick();
    const n = forJob(id).filter((e) => e.kind === 'rating').length;
    f.handle.db.insert(ratingEvents).values({ jobId: id, kind: 'rescore', by: 'system', score: 5, at: new Date(f.clock.t) }).run();
    f.svc.setStatus(id, 'applied', 'user'); // writes an 'applied' signal row
    const p = mk(2);
    f.svc.setStatus(p, 'done', 'user', { outcome: 'Abandoned' }); // a 'pass' signal row
    const kinds = f.handle.db.select({ k: ratingEvents.kind }).from(ratingEvents).all().map((r) => r.k);
    expect(kinds).toEqual(expect.arrayContaining(['rescore', 'applied', 'pass']));
    expect(forJob(id).filter((e) => e.kind === 'rating')).toHaveLength(n);
    expect(forJob(p).filter((e) => e.kind === 'rating')).toHaveLength(0);
  });
});

describe('rounds', () => {
  it('a round after now is left out; one at now is in; no schedule is out', () => {
    const id = mk(1);
    const add = (n: number, scheduledAt: number | null, outcome: string | null = null) =>
      f.handle.db.insert(rounds).values({ jobId: id, n, kind: 'Phone', scheduledAt: scheduledAt === null ? null : new Date(scheduledAt), outcome }).run();
    add(1, f.clock.t - 5000, 'Passed on');
    add(2, f.clock.t); // exactly now
    add(3, f.clock.t + 1);
    add(4, null);
    const r = all().filter((e) => e.kind === 'round');
    expect(r.map((e) => [e.who, e.text, e.detail, e.jobId, e.at])).toEqual([
      ['you', 'Round 2 (Phone)', null, id, iso(f.clock.t)],
      ['you', 'Round 1 (Phone)', 'Outcome: Passed on', id, iso(f.clock.t - 5000)],
    ]);
  });
});

describe('runs', () => {
  it('classified positively: only a finished done-with-model or a failed run with a real error kind', () => {
    const id = mk(1);
    const t0 = f.clock.t;
    let n = 0;
    const at = () => t0 + ++n;
    // None of these show.
    addRun(id, { state: 'failed', errorKind: 'blocked', finishedAt: at() });
    addRun(id, { state: 'queued', finishedAt: null });
    addRun(id, { state: 'running', finishedAt: null });
    addRun(id, { state: 'superseded', finishedAt: at() });
    addRun(id, { state: 'done', model: null, finishedAt: at() });
    addRun(id, { state: 'done', finishedAt: null }); // done but never finished
    addRun(id, { state: 'failed', errorKind: null, finishedAt: at() });
    addRun(id, { state: 'failed', errorKind: 'unknown', finishedAt: null });
    addRun(id, { kind: 'weird', state: 'done', finishedAt: at() }); // unknown kind
    addRun(id, { state: 'weird', model: 'm', errorKind: 'unknown', finishedAt: at() }); // unrecognised state: not shown
    expect(all().filter((e) => e.kind === 'ai')).toEqual([]);
    // These do.
    addRun(id, { kind: 'read', output: '{"score":9}', finishedAt: at() });
    addRun(id, { kind: 'screen', finishedAt: at() });
    addRun(id, { kind: 'research', finishedAt: at() });
    addRun(id, { kind: 'score', output: '{"score":7.5}', finishedAt: at() });
    addRun(id, { kind: 'score', output: '{"score":0}', finishedAt: at() });
    addRun(id, { kind: 'score', output: 'null', finishedAt: at() });
    addRun(id, { kind: 'score', output: 'not json {', finishedAt: at() });
    addRun(id, { kind: 'score', output: '"hi"', finishedAt: at() });
    addRun(id, { kind: 'score', output: '{"score":"high"}', finishedAt: at() });
    addRun(id, { kind: 'score', output: null, finishedAt: at() });
    const ai = all().filter((e) => e.kind === 'ai');
    expect(texts(ai).reverse()).toEqual([
      'Read the post', 'Quick check', 'Researched the company', 'AI scored it 7.5', 'AI scored it 0.0', 'Scored', 'Scored', 'Scored', 'Scored', 'Scored',
    ]);
    expect(ai.every((e) => e.who === 'ai' && !e.failed && e.detail === null && e.jobId === id)).toBe(true);
  });

  it('failed runs: each kind names its step; detail is the first line of the error only', () => {
    const id = mk(1);
    const t0 = f.clock.t;
    let n = 0;
    for (const kind of ['read', 'screen', 'research', 'score'])
      addRun(id, { kind, state: 'failed', errorKind: 'unknown', error: `First line of ${kind}\n    at stack (x.js:1)\n    at more`, model: null, finishedAt: t0 + ++n });
    addRun(id, { kind: 'score', state: 'failed', errorKind: 'unknown', error: null, finishedAt: t0 + ++n }); // no stored text: the kind's message
    const r = f.handle.db.insert(rounds).values({ jobId: id, n: 3, kind: 'Onsite', scheduledAt: new Date(t0 + 100) }).returning({ id: rounds.id }).get().id;
    addRun(id, { kind: 'round', state: 'failed', errorKind: 'unknown', error: 'Round broke', finishedAt: t0 + ++n, roundId: r });
    addRun(id, { kind: 'round', state: 'done', finishedAt: t0 + ++n, roundId: r });
    const ai = all().filter((e) => e.kind === 'ai').reverse();
    expect(ai.map((e) => [e.text, e.detail, e.failed])).toEqual([
      ['Reading the post failed', 'First line of read', true],
      ['Quick check failed', 'First line of screen', true],
      ['Research failed', 'First line of research', true],
      ['Scoring failed', 'First line of score', true],
      ['Scoring failed', errorMessage('unknown'), true],
      ['Round prep failed', 'Round broke', true],
      ['Prepared for round 3', null, false],
    ]);
  });
});

describe('learn and search runs', () => {
  it('learn runs: texts, first line of the error, ai, no job', () => {
    const h = f.handle.db;
    const base = { fresh: false, weight: 1, maxEventId: 0, jobIds: [], sentIds: [], startedAt: new Date(f.clock.t) };
    const ins = (v: { state: string; rated: number; error?: string; finishedAt: number | null }) =>
      h.insert(learnRuns).values({ ...base, state: v.state, rated: v.rated, error: v.error ?? null, finishedAt: v.finishedAt === null ? null : new Date(v.finishedAt) }).run();
    ins({ state: 'done', rated: 1, finishedAt: f.clock.t + 1 });
    ins({ state: 'done', rated: 4, finishedAt: f.clock.t + 2 });
    ins({ state: 'failed', rated: 4, error: 'Broke here\nsecond line', finishedAt: f.clock.t + 3 });
    ins({ state: 'running', rated: 4, finishedAt: f.clock.t + 4 }); // state decides, not the time
    ins({ state: 'done', rated: 4, finishedAt: null });
    const l = all().filter((e) => e.kind === 'learning');
    expect(l.map((e) => [e.who, e.jobId, e.text, e.detail, e.failed])).toEqual([
      ['ai', null, 'Learning failed', 'Broke here', true],
      ['ai', null, 'Learned from 4 rated or commented jobs', null, false],
      ['ai', null, 'Learned from 1 rated or commented job', null, false],
    ]);
  });

  it('search runs: texts, who by trigger, a deleted search still named, hostile name verbatim', () => {
    const h = f.handle.db;
    const name = 'Q "x" $HOME | [a]*\nline -z';
    const s = h.insert(searches).values({ name, queries: 'q', sites: '', cap: 5, createdAt: new Date(0), updatedAt: new Date(0), deletedAt: new Date(1) }).returning({ id: searches.id }).get().id;
    const s2 = h.insert(searches).values({ name: 'Live', queries: 'q', sites: '', cap: 5, createdAt: new Date(0), updatedAt: new Date(0) }).returning({ id: searches.id }).get().id;
    // The one-running index allows one 'running' row only; the others are inserted already finished.
    const ins = (searchId: number, v: { trigger: 'schedule' | 'catch_up' | 'manual'; state: 'running' | 'done' | 'failed'; error?: string; finishedAt: number | null; found?: number; added?: number }) =>
      h.insert(searchRuns).values({ searchId, trigger: v.trigger, state: v.state, error: v.error ?? null, found: v.found ?? 0, added: v.added ?? 0, startedAt: new Date(0), finishedAt: v.finishedAt === null ? null : new Date(v.finishedAt) }).run();
    const t = f.clock.t;
    ins(s, { trigger: 'manual', state: 'done', found: 9, added: 4, finishedAt: t + 1 });
    ins(s, { trigger: 'schedule', state: 'failed', error: 'Down\nstack', finishedAt: t + 2 });
    ins(s2, { trigger: 'catch_up', state: 'done', found: 0, added: 0, finishedAt: t + 3 });
    ins(s2, { trigger: 'manual', state: 'running', finishedAt: t + 4 }); // state decides, not the time
    ins(s2, { trigger: 'manual', state: 'done', finishedAt: null });
    const e = all().filter((x) => x.kind === 'search');
    expect(e.map((x) => [x.who, x.jobId, x.text, x.detail, x.failed])).toEqual([
      ['app', null, 'Search "Live" ran', '0 found, 0 added', false],
      ['app', null, `Search "${name}" failed`, 'Down', true],
      ['you', null, `Search "${name}" ran`, '9 found, 4 added', false],
    ]);
  });
});

describe('order', () => {
  it('equal orders by source then id', () => {
    const j1 = mk(1);
    const j2 = mk(2);
    const T = f.clock.t + 10_000;
    const h = f.handle.db;
    const d = new Date(T);
    // Job ids run against the expected order, so a tiebreak on job id would flip it.
    h.insert(statusEvents).values([
      { id: 9, jobId: j1, fromStatus: 'ingested', toStatus: 'applied', at: d },
      { id: 10, jobId: j2, fromStatus: 'applied', toStatus: 'screening', at: d },
    ]).run();
    f.clock.t = T;
    // Two rows per source at the same time, written in job order j1 then j2 (ids rise): the higher id comes first within each source.
    for (const j of [j1, j2]) h.update(jobs).set({ archivedAt: d }).where(eq(jobs.id, j)).run();
    h.insert(ratingEvents).values({ jobId: j1, kind: 'score', by: 'user', criterion: 'pay', value: 4, at: d }).run();
    h.insert(ratingEvents).values({ jobId: j2, kind: 'score', by: 'user', criterion: 'pay', value: 5, at: d }).run();
    h.insert(rounds).values({ jobId: j1, n: 1, kind: 'Phone', scheduledAt: d }).run();
    h.insert(rounds).values({ jobId: j1, n: 2, kind: 'Onsite', scheduledAt: d }).run();
    addRun(j1, { kind: 'screen', finishedAt: T });
    addRun(j1, { kind: 'research', finishedAt: T });
    for (const rated of [2, 3]) h.insert(learnRuns).values({ state: 'done', fresh: false, rated, weight: 1, maxEventId: 0, jobIds: [], sentIds: [], startedAt: d, finishedAt: d }).run();
    for (const name of ['S', 'T']) {
      const s = h.insert(searches).values({ name, queries: 'q', sites: '', cap: 5, createdAt: d, updatedAt: d }).returning({ id: searches.id }).get().id;
      h.insert(searchRuns).values({ searchId: s, trigger: 'manual', state: 'done', startedAt: d, finishedAt: d }).run();
    }
    expect(all().filter((e) => e.at === iso(T)).map((e) => e.jobId === null ? e.text : `${e.text} #${e.jobId === j1 ? 1 : 2}`)).toEqual([
      'Moved to Screening #2', 'Moved to Applied #1', 'Archived #2', 'Archived #1', 'You rated Pay 5 #2', 'You rated Pay 4 #1',
      'Round 2 (Onsite) #1', 'Round 1 (Phone) #1', 'Researched the company #1', 'Quick check #1', 'Learned from 3 rated or commented jobs', 'Learned from 2 rated or commented jobs',
      'Search "T" ran', 'Search "S" ran',
    ]);
  });

  it('a row whose time cannot be read is left out, not a failed list; a year past 9999 sorts first', () => {
    const j = mk(1);
    f.handle.sqlite.prepare("INSERT INTO status_events (job_id, from_status, to_status, at) VALUES (?, 'ingested', 'applied', 'garbage')").run(j);
    f.handle.db.insert(statusEvents).values({ jobId: j, fromStatus: 'applied', toStatus: 'screening', at: new Date('+010000-01-01T00:00:00.000Z') }).run();
    expect(all().map((e) => e.text)).toEqual(['Moved to Screening', copy.linkAdded]);
  });

  it('an empty database gives no events', () => {
    expect(svc().list()).toEqual({ events: [] });
  });
});

describe.skipIf(!process.env.ACTIVITY_P1)('p1 gate', () => {
  it('p1: 20k events, p95 under 300 ms', () => {
    const h = f.handle.db;
    const t0 = f.clock.t;
    const chunk = <T>(rows: T[], n = 500) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, (i + 1) * n));
    const ids: number[] = [];
    for (const part of chunk(Array.from({ length: 1000 }, (_, i) => i)))
      for (const r of h.insert(jobs).values(part.map((i) => ({ url: `u${i}`, urlKey: `k${i}`, status: 'ingested', statusChangedAt: new Date(t0), createdAt: new Date(t0) }))).returning({ id: jobs.id }).all()) ids.push(r.id);
    const at = (i: number) => new Date(t0 - i * 997);
    const jobOf = (i: number) => ids[i % ids.length];
    const rows = (n: number) => Array.from({ length: n }, (_, i) => i);
    for (const p of chunk(rows(8000))) h.insert(statusEvents).values(p.map((i) => ({ jobId: jobOf(i), fromStatus: i % 4 ? 'ingested' : null, toStatus: i % 4 ? 'applied' : 'ingested', at: at(i) }))).run();
    for (const p of chunk(rows(4000))) h.insert(ratingEvents).values(p.map((i) => ({ jobId: jobOf(i), kind: 'score', by: 'user', criterion: 'pay', value: i % 11, score: 5, at: at(Math.floor(i / 2)) }))).run();
    for (const p of chunk(rows(6000))) h.insert(runs).values(p.map((i) => ({ jobId: jobOf(i), kind: 'score', state: 'done', model: 'm', outputJson: '{"score":6.5,"rationale":"' + 'x'.repeat(2000) + '"}', createdAt: at(i), finishedAt: at(i) }))).run();
    for (const p of chunk(rows(1000))) h.insert(rounds).values(p.map((i) => ({ jobId: jobOf(i), n: 1, kind: 'Phone', scheduledAt: at(i) }))).run();
    for (const p of chunk(rows(1000))) h.insert(learnRuns).values(p.map((i) => ({ state: 'done', fresh: false, rated: 3, weight: 1, maxEventId: 0, jobIds: [], sentIds: [], startedAt: at(i), finishedAt: at(i) }))).run();
    const s = h.insert(searches).values({ name: 'S', queries: 'q', sites: '', cap: 5, createdAt: new Date(0), updatedAt: new Date(0) }).returning({ id: searches.id }).get().id;
    const sr = h.insert(searchRuns).values({ searchId: s, trigger: 'manual', state: 'done', startedAt: new Date(0), finishedAt: new Date(t0) }).returning({ id: searchRuns.id }).get().id;
    for (const p of chunk(rows(1000))) h.insert(searchHits).values(p.map((i) => ({ runId: sr, url: 'u', urlKey: 'k', title: 't', snippet: 's', verdict: 'added' as const, jobId: jobOf(i) }))).run();
    const service = svc();
    const ms: number[] = [];
    let n = 0;
    for (let i = 0; i < 10; i++) {
      const s0 = performance.now();
      n = service.list().events.length;
      ms.push(performance.now() - s0);
    }
    ms.sort((a, b) => a - b);
    const p95 = ms[Math.ceil(ms.length * 0.95) - 1];
    console.log(`P1 events=${n} p95=${p95.toFixed(1)}ms p50=${ms[4].toFixed(1)}ms max=${ms[9].toFixed(1)}ms`);
    expect(n).toBeGreaterThan(19_000);
    expect(p95).toBeLessThan(300);
  });
});

it('a done posts run with a model and a failed one show their own words', () => {
  const id = mk(1);
  addRun(id, { kind: 'posts' });
  tick();
  addRun(id, { kind: 'posts', state: 'failed', errorKind: 'unknown', error: 'boom' });
  expect(texts(forJob(id))).toEqual(expect.arrayContaining(['Looked for other posts', 'Looking for other posts failed']));
});
