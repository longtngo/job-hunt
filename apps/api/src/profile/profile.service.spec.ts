import { HttpException, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_WEIGHTS, effectiveScore, staleOkKey, type RunKind, type ScoreOutput } from '@jh/shared';
import { openDb, type DbHandle } from '../db/db';
import { duplicateAnswers, jobs, profile, resumes, runs } from '../db/schema';
import { putCareer } from '../career/state';
import { JobsService, type RunRow } from '../jobs/jobs.service';
import { defaultClassify } from '../jobs/test-helpers';
import { SnoozeWaker } from '../jobs/snooze-waker';
import { PipelineService, type Handler } from '../pipeline/pipeline.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { profileIsEmpty } from './empty';
import { ProfileService } from './profile.service';
import { putList } from '../skills/state';

const FIX = join(__dirname, '../test/fixtures');
const JOB_PDF = readFileSync(join(FIX, 'job.pdf'));
const DOCX = readFileSync(join(FIX, 'resume.docx'));
const LONG_DOCX = readFileSync(join(FIX, 'long.docx')); // 50,001 characters of text
const PREFS = { minSalary: '100k', workMode: 'remote-only' as const, locations: [], titles: '', companySize: '', preferredTech: ['ts'], dealbreakers: [], note: '' };
const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};
const status = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { code: e.getStatus(), message: e.message };
    throw e;
  }
  throw new Error('expected a rejection');
};

let home: string;
let handle: DbHandle;
let pipe: PipelineService;
let lane: LinkedinLane;
let svc: ProfileService;
let jobsSvc: JobsService;
let held: { run: RunRow; release: () => void; profileVersion?: number }[];
let hold: boolean;
let realScore: boolean; // score handler returns no output for an empty profile snapshot, like the real one
const OUT: Record<RunKind, unknown> = {
  read: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] },
  match: { looks: [], checked: [] },
  screen: { obviousMisfit: false, reason: '' },
  research: { facts: [] },
  score: { score: 7, rationale: 'fit', strengths: [], gaps: [], dealbreakersHit: [] },
  round: { people: [] },
  posts: { posts: [], candidates: [], failedJudges: 0, costUsd: null },
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-prof $|[*-'));
  handle = await openDb(home);
  held = [];
  hold = false;
  realScore = false;
  const handler: Handler = (run, ctx) =>
    new Promise((res) => {
      // Each job's post is its own role, so none is flagged as the same role as another.
      const output = run.kind === 'read' ? { ...(OUT.read as object), positionTitle: `Eng ${run.jobId}` } : OUT[run.kind as RunKind];
      const done = () => res({ output, model: 'fake' });
      if (realScore && run.kind === 'score' && ctx.profile && profileIsEmpty(ctx.profile)) res({ output: null }); // like the real score handler
      else if (run.kind === 'score' && hold) held.push({ run, release: done, profileVersion: ctx.profile?.version });
      else done();
    });
  let clock = 0;
  lane = new LinkedinLane(() => (clock += 1_000_000)); // every gap has elapsed by the next look
  pipe = new PipelineService(handle, { read: handler, match: handler, screen: handler, research: handler, score: handler, round: handler, posts: handler }, defaultClassify, lane);
  jobsSvc = new JobsService(handle, pipe, () => Date.now());
  jobsSvc.onModuleInit();
  svc = new ProfileService(handle, pipe, home);
  pipe.start();
});
afterEach(() => {
  pipe.stop();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const row = () => handle.db.select().from(profile).where(eq(profile.id, 1)).get()!;
const mkJob = () => jobsSvc.create([`https://a.com/job/${Math.random()}`], false).created[0].id;

describe('the version follows the resume applications get (backlog 246)', () => {
  const approve = () => handle.db.insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
  const v = () => row().version;
  const listen = () => {
    const eff = vi.fn(), txt = vi.fn();
    svc.onEffectiveChanged(eff);
    svc.onTextChanged(txt);
    return { eff, txt };
  };

  it('chatProfile gives the approved text while on, the upload while off', () => {
    svc.update({ resumeText: 'UPLOADED' });
    approve();
    putCareer(handle, { enabled: true });
    expect(svc.chatProfile().resumeText).toBe('GENERAL');
    putCareer(handle, { enabled: false });
    expect(svc.chatProfile().resumeText).toBe('UPLOADED');
  });

  it('ProfileData.applyResume names the file applications get; resumeFile stays the upload', () => {
    mkdirSync(join(home, 'resume'), { recursive: true });
    writeFileSync(join(home, 'resume', 'cv.pdf'), '%PDF-up');
    handle.db.update(profile).set({ resumeFile: 'cv.pdf', applyJson: JSON.stringify({ fullName: 'Alex Doe' }) }).where(eq(profile.id, 1)).run();
    approve();
    putCareer(handle, { enabled: true });
    expect(svc.get()).toMatchObject({ applyResume: 'AD-Resume.pdf', applyResumeSource: 'general', resumeFile: 'cv.pdf' });
    putCareer(handle, { enabled: false });
    expect(svc.get()).toMatchObject({ applyResume: 'cv.pdf', applyResumeSource: 'uploaded', resumeFile: 'cv.pdf' });
    rmSync(join(home, 'resume', 'cv.pdf'));
    expect(svc.get()).toMatchObject({ applyResume: 'cv.pdf', applyResumeSource: 'uploaded' });
  });

  it('an upload while a copy is approved: no bump, skills not woken, career woken (I10)', () => {
    putCareer(handle, { enabled: true });
    approve();
    const { eff, txt } = listen();
    const before = v();
    svc.update({ resumeText: 'NEW UPLOAD' });
    expect([v(), eff.mock.calls.length, txt.mock.calls.length]).toEqual([before, 0, 1]);
  });

  it('switch off: an upload bumps once and wakes both once, past a listener that throws', () => {
    approve();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    svc.onEffectiveChanged(() => { throw new Error('boom'); });
    const { eff, txt } = listen();
    const log = vi.spyOn(Logger.prototype, 'log');
    const before = v();
    svc.update({ resumeText: 'NEW UPLOAD' });
    expect([v(), eff.mock.calls.length, txt.mock.calls.length]).toEqual([before + 1, 1, 1]);
    expect(log).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'profile-version-bumped' }));
    log.mockRestore();
  });

  it('a change between blank values still bumps: the score prompt tells them apart', () => {
    handle.db.update(profile).set({ resumeText: null, linkedinText: 'L' }).where(eq(profile.id, 1)).run();
    const before = v();
    svc.update({ resumeText: '' });
    expect(v()).toBe(before + 1);
  });

  it('a write with no text in it does not look the resume up', () => {
    const prepare = vi.spyOn(handle.sqlite, 'prepare');
    const sql = () => prepare.mock.calls.map(([q]) => q).join();
    svc.addLinkedin();
    expect(sql()).not.toContain('from "career"');
    svc.update({ resumeText: 'cv' });
    expect(sql()).toContain('from "career"');
    prepare.mockRestore();
  });

  it('preferences and text in one write bump once', () => {
    const before = v();
    svc.update({ preferences: PREFS, resumeText: 'BOTH' });
    expect(v()).toBe(before + 1);
  });

  it('an approve bumps once, is logged, and gives back what it wrote', () => {
    putCareer(handle, { enabled: true });
    const { eff } = listen();
    const log = vi.spyOn(Logger.prototype, 'log');
    const before = v();
    expect(svc.effective('approve', () => (approve(), 'done'))).toBe('done');
    expect([v(), eff.mock.calls.length]).toEqual([before + 1, 1]);
    expect(log).toHaveBeenCalledWith({ event: 'profile-version-bumped', why: 'approve' });
    log.mockRestore();
  });

  it('nested in a transaction that rolls back: no bump stays, nothing fires', async () => {
    const { eff } = listen();
    const before = v();
    expect(() => handle.db.transaction(() => {
      svc.update({ resumeText: 'X' });
      throw new Error('outer');
    })).toThrow('outer');
    await Promise.resolve();
    expect([v(), eff.mock.calls.length]).toEqual([before, 0]);
  });

  it('nested in a transaction that commits: fires once, after the outer commit', async () => {
    const inTx: boolean[] = [];
    svc.onEffectiveChanged(() => inTx.push(handle.sqlite.inTransaction));
    handle.db.transaction(() => {
      svc.update({ resumeText: 'Y' });
      expect(inTx).toEqual([]);
    });
    await Promise.resolve();
    expect(inTx).toEqual([false]);
  });
});

describe('I11 profile version', () => {
  it('rescore-stale with fewer seen than would run is refused and queues nothing; with enough, or none sent, it runs', async () => {
    mkJob();
    mkJob();
    await flush();
    svc.update({ preferences: PREFS });
    expect(svc.get().staleCount).toBe(2);
    expect(() => svc.rescoreStale(1)).toThrow('2 jobs need a new score now.');
    expect(handle.db.select().from(runs).where(eq(runs.state, 'queued')).all()).toEqual([]);
    expect(svc.rescoreStale(2)).toEqual({ queued: 2 });
    await flush();
    svc.update({ preferences: { ...PREFS, note: 'again' } });
    expect(svc.rescoreStale()).toEqual({ queued: 2 });
  });

  it('PUT preferences while a score is held open -> that score finishes stale; rescore-stale re-runs it at the new version', async () => {
    const id = mkJob();
    await flush();
    hold = true;
    jobsSvc.run(id, 'score');
    await flush();
    expect(held).toHaveLength(1);
    expect(held[0].profileVersion).toBe(1);
    svc.update({ preferences: PREFS });
    expect(row().version).toBe(2);
    held[0].release();
    await flush();
    expect(handle.db.select().from(runs).where(eq(runs.id, held[0].run.id)).get()).toMatchObject({ state: 'done', profileVersion: 1 });
    expect(svc.get().staleCount).toBe(1);
    expect(svc.rescoreStale()).toEqual({ queued: 1 });
    await flush();
    expect(held).toHaveLength(2);
    expect(held[1].profileVersion).toBe(2);
    held[1].release();
    await flush();
    expect(svc.get().staleCount).toBe(0);
    expect(svc.rescoreStale()).toEqual({ queued: 0 });
  });

  it('identical PUT (preferences, resumeText, both) leaves the version unchanged; a real change bumps once', () => {
    svc.update({ preferences: PREFS, resumeText: 'cv' });
    expect(row().version).toBe(2); // two fields changed in one PUT: one bump
    svc.update({ preferences: { ...PREFS }, resumeText: 'cv' });
    svc.update({ preferences: JSON.parse(JSON.stringify(PREFS)) });
    svc.update({});
    expect(row().version).toBe(2);
    svc.update({ resumeText: 'cv2' });
    expect(row().version).toBe(3);
    svc.update({ preferences: { ...PREFS, note: 'x' } });
    expect(row().version).toBe(4);
  });

  it.each([
    [{ minSalary: '100,000' }], [{ minSalary: '100k ' }], [{ minSalary: '$100k' }], [{ minSalary: 'USD 100 000' }], [{ titles: ' Staff ' }], [{ note: '  ' }], [{ preferredTech: ['ts '] }],
  ])('%j over the same thing written otherwise makes no score old, and is stored as written', (change) => {
    const was = { ...PREFS, titles: 'Staff' };
    svc.update({ preferences: was });
    const v = row().version;
    svc.update({ preferences: { ...was, ...change } });
    expect(row().version).toBe(v);
    expect(svc.get().preferences).toMatchObject(change);
  });

  it.each([['120k', '100k'], ['£100k', '100k'], ['$100k - $150k', '$100k - $120k'], ['', '100k'], ['lots', 'plenty']])('a lowest salary of %j over %j makes scores old', (next, before) => {
    svc.update({ preferences: { ...PREFS, minSalary: before } });
    const v = row().version;
    svc.update({ preferences: { ...PREFS, minSalary: next } });
    expect(row().version).toBe(v + 1);
  });

  it('autoDismiss quiet round-trips through update and get', () => {
    expect(svc.get().autoDismiss.quiet).toBe(false);
    expect(svc.update({ autoDismiss: { enabled: true, below: 7, quiet: true } }).autoDismiss).toEqual({ enabled: true, below: 7, quiet: true });
    expect(svc.get().autoDismiss).toEqual({ enabled: true, below: 7, quiet: true });
  });

  it('autoDismiss save keeps the profile version', () => {
    svc.update({ resumeText: 'cv' }); // non-empty profile, version 2
    const before = svc.get();
    const after = svc.update({ autoDismiss: { enabled: true, below: 7, quiet: false } });
    expect(after.autoDismiss).toEqual({ enabled: true, below: 7, quiet: false });
    expect(after.version).toBe(before.version);
    expect(after.staleCount).toBe(before.staleCount);
    expect(svc.get().autoDismiss).toEqual({ enabled: true, below: 7, quiet: false });
  });

  it('dupAuto defaults on at 85, saves without bumping the version, and a PUT without it leaves it', () => {
    svc.update({ resumeText: 'cv' });
    const before = svc.get();
    expect(before.dupAuto).toEqual({ enabled: true, min: 85 });
    const after = svc.update({ dupAuto: { enabled: false, min: 60 } });
    expect([after.dupAuto, after.version]).toEqual([{ enabled: false, min: 60 }, before.version]);
    expect(row()).toMatchObject({ dupAutoOn: false, dupAutoMin: 60 });
    expect(svc.update({ autoDismiss: { enabled: true, below: 7, quiet: false } }).dupAuto).toEqual({ enabled: false, min: 60 });
  });

  it('dupAnswers lists every counted answer, newest first: the newest row per (job, run), never an OK (same null), original and confidence from the run', () => {
    const copy = (n: number) => jobsSvc.create([`https://c${n}.com/j/1`], false).created[0].id;
    const orig = copy(0);
    handle.db.insert(runs).values({ jobId: orig, kind: 'read', state: 'done', createdAt: new Date(1), outputJson: JSON.stringify({ ...OUT.read as object, companyName: 'Ac me\n$|[*', positionTitle: '-Eng' }) }).run();
    const run = (jobId: number, o: object | null) => handle.db.insert(runs).values({ jobId, kind: 'match', state: 'done', createdAt: new Date(1), outputJson: o && JSON.stringify(o) }).returning().get().id;
    const ans = (jobId: number, runId: number, same: boolean | null, at: number) => handle.db.insert(duplicateAnswers).values({ jobId, runId, same, at: new Date(at) }).run();
    const [a, b, c, d, e] = [copy(1), copy(2), copy(3), copy(4), copy(5)];
    const m = { copyOf: orig, checked: [orig], failed: false };
    const [ra, rb, rc, rd, re] = [run(a, { ...m, confidence: 91 }), run(b, { ...m, confidence: 70 }), run(c, { ...m, confidence: 88 }), run(d, { ...m, confidence: 99 }), run(e, null)];
    ans(a, ra, null, 10); ans(a, ra, false, 20); // OK then Not the same: counted once, as false
    ans(b, rb, true, 30); ans(b, rb, null, 40); // an OK after: the newest row is an OK, so not counted
    ans(c, rc, true, 50);
    ans(d, rd, null, 60); // only an OK
    ans(e, re, true, 70); // a run with no original: left out
    const k = copy(6);
    ans(k, run(k, { ...m, confidence: 82, knownPost: { urlKey: 'k' } }), false, 80); // a known post's answer says nothing about the judge
    const got = svc.get().dupAnswers!;
    expect(got).toEqual([
      { jobId: c, otherId: orig, company: 'Ac me\n$|[*', title: '-Eng', confidence: 88, same: true, at: new Date(50).toISOString() },
      { jobId: a, otherId: orig, company: 'Ac me\n$|[*', title: '-Eng', confidence: 91, same: false, at: new Date(20).toISOString() },
    ]);
  });

  it("dupAnswers counts each answered look of one run, with that look's confidence, never a post look", () => {
    const copy = (n: number) => jobsSvc.create([`https://l${n}.com/j/1`], false).created[0].id;
    const read = (jobId: number) => handle.db.insert(runs).values({ jobId, kind: 'read', state: 'done', createdAt: new Date(1), outputJson: JSON.stringify({ ...OUT.read as object, companyName: 'Acme', positionTitle: `Eng ${jobId}` }) }).run();
    const [a, post, b, c, unsure, stray] = [copy(0), copy(1), copy(2), copy(3), copy(4), copy(5)];
    [post, b, c, unsure, stray].forEach(read);
    const look = (id: number, via: string, confidence?: number) => ({ id, exact: false, via, verdict: 'same', ...(confidence !== undefined && { confidence }) });
    const run = handle.db.insert(runs).values({ jobId: a, kind: 'match', state: 'done', createdAt: new Date(1), outputJson: JSON.stringify({ copyOf: post, checked: [post, b, c, unsure], failed: false, confidence: 99, knownPost: {},
      looks: [look(post, 'post', 99), look(b, 'ai', 91), look(c, 'title', 40), look(unsure, 'ai')] }) }).returning().get().id;
    [post, b, c, unsure, stray].forEach((otherId, i) => handle.db.insert(duplicateAnswers).values({ jobId: a, runId: run, otherId, same: otherId === b, at: new Date(10 + i) }).run());
    expect(svc.get().dupAnswers!.map((d) => [d.otherId, d.title, d.confidence, d.same])).toEqual([[c, `Eng ${c}`, 40, false], [b, `Eng ${b}`, 91, true]]);
  });

  it('dupAnswers reads the match runs once and labels each original once, however many answers there are', () => {
    const copy = (n: number) => jobsSvc.create([`https://r${n}.com/j/1`], false).created[0].id;
    const orig = copy(0);
    handle.db.insert(runs).values({ jobId: orig, kind: 'read', state: 'done', createdAt: new Date(1), outputJson: JSON.stringify({ ...OUT.read as object, companyName: 'Acme', positionTitle: 'Eng' }) }).run();
    const answer = (n: number) => {
      const id = copy(n);
      const run = handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(1), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 80 }) }).returning().get().id;
      handle.db.insert(duplicateAnswers).values({ jobId: id, runId: run, same: false, at: new Date(n) }).run();
    };
    const reads = () => {
      const seen: string[] = [];
      const prepare = handle.sqlite.prepare.bind(handle.sqlite) as (q: string) => unknown;
      const spy = vi.spyOn(handle.sqlite, 'prepare').mockImplementation(((q: string) => (seen.push(q), prepare(q))) as never);
      const got = svc.get().dupAnswers!;
      spy.mockRestore();
      return { n: got.length, runs: seen.filter((q) => q.includes('from "runs"')).length };
    };
    answer(1);
    const one = reads();
    answer(2); answer(3); answer(4);
    const four = reads();
    expect([one.n, four.n]).toEqual([1, 4]);
    expect(four.runs).toBe(one.runs);
  });

  describe('a dismissed stale label (stale_ok) holds until the profile version or city changes', () => {
    const scoredAt = async (version: number, staleOk: string | null) => {
      const id = mkJob();
      await flush();
      handle.db.delete(runs).where(eq(runs.jobId, id)).run();
      handle.db.insert(runs).values({ jobId: id, kind: 'score', state: 'done', createdAt: new Date(), profileVersion: version, outputJson: JSON.stringify(OUT.score), finishedAt: new Date() }).run();
      handle.db.update(jobs).set({ staleOk }).where(eq(jobs.id, id)).run();
      return id;
    };
    const flags = (ids: number[]) => ids.map((id) => jobsSvc.list().jobs.find((j) => j.id === id)!.stale);
    it('summary, staleCount and rescoreStale agree; a profile change brings the dismissed one back', async () => {
      svc.update({ resumeText: 'cv' }); // version 2
      svc.update({ preferences: PREFS }); // version 3
      const stale = await scoredAt(2, null);
      const dismissed = await scoredAt(2, staleOkKey(3, null));
      const fresh = await scoredAt(3, null);
      expect(flags([stale, dismissed, fresh])).toEqual([true, false, false]);
      expect(svc.get().staleCount).toBe(1);
      expect(svc.rescoreStale()).toEqual({ queued: 1 });
      expect(handle.db.select().from(runs).where(eq(runs.state, 'queued')).all().map((r) => r.jobId)).toEqual([stale]);
      svc.update({ resumeText: 'cv2' }); // version 4: the dismissal key is old
      expect(flags([stale, dismissed, fresh])).toEqual([true, true, true]);
      expect(svc.get().staleCount).toBe(3);
    });
  });

  describe('dismissAllStale follows the card rule', () => {
    it('a snoozed job (dated or with no wake date) has no label, count, Dismiss or Re-score until it wakes; archived and fresh are left', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ preferences: PREFS }); // version 3
      const mk = async (version: number) => {
        const id = mkJob();
        await flush();
        handle.db.delete(runs).where(eq(runs.jobId, id)).run();
        handle.db.insert(runs).values({ jobId: id, kind: 'score', state: 'done', createdAt: new Date(), profileVersion: version, outputJson: JSON.stringify(OUT.score), finishedAt: new Date() }).run();
        return id;
      };
      const plain = await mk(2);
      const dated = await mk(2);
      const forever = await mk(2);
      const archived = await mk(2);
      const fresh = await mk(3);
      const from = handle.db.select().from(jobs).where(eq(jobs.id, forever)).get()!.status as 'ingested';
      jobsSvc.setStatus(dated, 'snoozed', 'user', { snoozeUntil: new Date(Date.now() + 3_600_000).toISOString() });
      jobsSvc.setStatus(forever, 'snoozed', 'user', { snoozeForever: true });
      handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, archived)).run();
      const flags = () => [plain, dated, forever].map((id) => jobsSvc.list().jobs.find((j) => j.id === id)!.stale);
      const key = (id: number) => handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.staleOk;
      expect(flags(), 'a snoozed card shows no label').toEqual([true, false, false]);
      expect(svc.get().staleCount).toBe(1);
      expect(svc.dismissAllStale().ids).toEqual([plain]);
      expect([key(dated), key(forever), key(archived), key(fresh)]).toEqual([null, null, null, null]);
      expect(jobsSvc.undoStaleOk([plain]).ids).toEqual([plain]);
      hold = true; // the re-score stays open, so the old score still stands
      const last = Math.max(...handle.db.select().from(runs).all().map((r) => r.id));
      expect(svc.rescoreStale()).toEqual({ queued: 1 });
      expect([...new Set(handle.db.select().from(runs).all().filter((r) => r.id > last).map((r) => r.jobId))]).toEqual([plain]);
      await flush();
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3_600_000 });
      try {
        new SnoozeWaker(jobsSvc, () => Date.now()).tick();
      } finally {
        vi.useRealTimers();
      }
      jobsSvc.setStatus(forever, from, 'user');
      expect(flags(), 'a woken card shows its label again').toEqual([true, true, true]);
      expect(svc.get().staleCount).toBe(3);
    });
    // Past SQLite's 32,766 bound parameters an unchunked update throws "too many SQL variables".
    it('dismisses and undoes more stale jobs than one SQLite statement can bind', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ preferences: PREFS }); // version 3
      const seed = mkJob();
      await flush();
      handle.db.delete(runs).where(eq(runs.jobId, seed)).run();
      handle.db.insert(runs).values({ jobId: seed, kind: 'score', state: 'done', createdAt: new Date(), profileVersion: 2, outputJson: JSON.stringify(OUT.score), finishedAt: new Date() }).run();
      const N = 33_000; // copies of the stale seed: its job row (fresh url) and its score run
      const cols = (t: string) => (handle.sqlite.prepare(`pragma table_info(${t})`).all() as { name: string }[]).map((c) => c.name).filter((c) => c !== 'id');
      const jc = cols('jobs');
      const pick = (c: string) => (c === 'url' || c === 'url_key' ? `${c} || '-' || n.i` : c);
      handle.sqlite.exec(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${N})
        insert into jobs (${jc.join(',')}) select ${jc.map(pick).join(',')} from jobs, n where jobs.id = ${seed}`);
      const rc = cols('runs');
      handle.sqlite.exec(`insert into runs (${rc.join(',')}) select ${rc.map((c) => (c === 'job_id' ? 'j.id' : `r.${c}`)).join(',')} from runs r, jobs j where r.job_id = ${seed} and j.id <> ${seed}`);
      const got = svc.dismissAllStale().ids;
      expect(got.length).toBe(N + 1);
      expect(jobsSvc.undoStaleOk(got).ids.length).toBe(N + 1);
      expect(svc.get().staleCount).toBe(N + 1);
      // A write that fails in a later chunk rolls back the earlier ones: all or nothing, as one statement was.
      const last = Math.max(...got);
      handle.sqlite.exec(`create trigger boom before update of stale_ok on jobs when new.id = ${last} begin select raise(abort, 'boom'); end`);
      const keyed = () => (handle.sqlite.prepare('select count(*) n from jobs where stale_ok is not null').get() as { n: number }).n;
      expect(() => svc.dismissAllStale()).toThrow('boom');
      expect(keyed()).toBe(0);
      handle.sqlite.exec('drop trigger boom');
      svc.dismissAllStale();
      handle.sqlite.exec(`create trigger boom before update of stale_ok on jobs when new.id = ${last} begin select raise(abort, 'boom'); end`);
      expect(() => jobsSvc.undoStaleOk(got)).toThrow('boom');
      expect(keyed()).toBe(N + 1);
    }, 60_000);
    it('with an empty profile nothing is dismissed', async () => {
      expect(svc.dismissAllStale()).toEqual({ ids: [] });
    });
    it('JobsService.dismissStale judges and keys under ONE profile read: a profile that moves after the first read never reaches the key', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ preferences: PREFS }); // version 3
      const id = mkJob();
      await flush();
      handle.db.delete(runs).where(eq(runs.jobId, id)).run();
      handle.db.insert(runs).values({ jobId: id, kind: 'score', state: 'done', createdAt: new Date(), profileVersion: 2, outputJson: JSON.stringify(OUT.score), finishedAt: new Date() }).run();
      type Row = typeof profile.$inferSelect;
      const priv = jobsSvc as unknown as { profileRow: () => Row };
      const real = priv.profileRow.call(jobsSvc);
      let reads = 0;
      vi.spyOn(priv, 'profileRow').mockImplementation(() => (reads++ === 0 ? real : { ...real, version: real.version + 5 }));
      expect(jobsSvc.dismissStale([id]).ids).toEqual([id]);
      expect(reads).toBe(1);
      expect(handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.staleOk).toBe(staleOkKey(real.version, real.homeCity));
    });
  });

  describe('a Home city change marks only the scores whose pay band it moves', () => {
    const GEO = '$180,000 - $240,000 USD; $210,000 - $270,000 NYC/SF';
    const scored = async (salary: string | null, city: string | null | undefined) => {
      const id = mkJob();
      await flush();
      handle.db.delete(runs).where(eq(runs.jobId, id)).run(); // the fixture's own runs: the rows below are the job's whole history
      handle.db.insert(runs).values({ jobId: id, kind: 'read', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ ...(OUT.read as object), salary }), finishedAt: new Date() }).run();
      handle.db.insert(runs).values({ jobId: id, kind: 'score', state: 'done', createdAt: new Date(), profileVersion: 2, outputJson: JSON.stringify({ ...(OUT.score as object), ...(city !== undefined && { homeCity: city }) }), finishedAt: new Date() }).run();
      return id;
    };
    const stale = () => jobsSvc.list().jobs.filter((j) => j.stale).map((j) => j.id).sort();

    it('a banded salary scored for another city is stale (the count, the list and Re-score agree); an unbanded one is not', async () => {
      svc.update({ resumeText: 'cv' }); // non-empty profile at version 2
      svc.update({ homeCity: 'Austin, TX' });
      const banded = await scored(GEO, 'Austin, TX');
      await scored('$150K - $200K', 'Austin, TX');
      await scored(null, 'Austin, TX');
      expect(svc.get().staleCount).toBe(0);
      svc.update({ homeCity: 'New York, NY' });
      expect(row().version).toBe(2); // the version is not what marks it
      expect(svc.get().staleCount).toBe(1);
      expect(stale()).toEqual([banded]);
      expect(svc.rescoreStale()).toEqual({ queued: 1 });
    });
    it('a malformed score or read row never breaks the count or Re-score (the list skips it the same way)', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ homeCity: 'Austin, TX' });
      const bad = await scored(GEO, 'Austin, TX');
      const good = await scored(GEO, 'Austin, TX');
      const badRead = await scored(GEO, 'Austin, TX');
      handle.sqlite.prepare("UPDATE runs SET output_json = '{bad' WHERE job_id = ? AND kind = 'score'").run(bad);
      handle.sqlite.prepare("UPDATE runs SET output_json = '{bad' WHERE job_id = ? AND kind = 'read'").run(badRead);
      svc.update({ homeCity: 'New York, NY' });
      expect(svc.get().staleCount).toBe(1);
      expect(stale()).toEqual([good]);
      expect(svc.rescoreStale()).toEqual({ queued: 2 }); // the stale one, and the one whose only score does not read (unscored, as the list shows it)
    });
    it('the newest done read\'s salary decides: an older banded read, a newer flat one, and a failed newest one', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ homeCity: 'Austin, TX' });
      const id = await scored(GEO, 'Austin, TX');
      const read = (salary: string | null, state: string) => handle.db.insert(runs).values({ jobId: id, kind: 'read', state, createdAt: new Date(), outputJson: JSON.stringify({ ...(OUT.read as object), salary }), finishedAt: new Date() }).run();
      read('$150K - $200K', 'done'); // the newest done read is flat: no band to move
      read(GEO, 'failed'); // a failed newer one is not read
      svc.update({ homeCity: 'New York, NY' });
      expect(svc.get().staleCount).toBe(0);
      expect(stale()).toEqual([]);
    });
    it('a newest score row that does not read falls back to the older one in the count, as the list does; a non-text salary is no salary', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ homeCity: 'Austin, TX' });
      const id = await scored(GEO, 'Austin, TX');
      handle.db.insert(runs).values({ jobId: id, kind: 'score', state: 'done', createdAt: new Date(), profileVersion: 2, outputJson: '{bad', finishedAt: new Date() }).run();
      const odd = await scored(GEO, 'Austin, TX');
      handle.sqlite.prepare("UPDATE runs SET output_json = ? WHERE job_id = ? AND kind = 'read'").run(JSON.stringify({ salary: 5 }), odd);
      svc.update({ homeCity: 'New York, NY' });
      expect(svc.get().staleCount).toBe(1); // the count survives it; only the stale job counts, `odd` has no salary to move
      expect(svc.rescoreStale()).toEqual({ queued: 1 });
    });
    it('an archived job is neither shown stale nor counted', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ homeCity: 'Austin, TX' });
      const id = await scored(GEO, 'Austin, TX');
      handle.sqlite.prepare('UPDATE jobs SET archived_at = ? WHERE id = ?').run(Date.now(), id);
      svc.update({ homeCity: 'New York, NY' });
      expect(svc.get().staleCount).toBe(0);
      expect(stale()).toEqual([]);
    });
    it('changing back to the city a score read clears it', async () => {
      svc.update({ resumeText: 'cv' });
      svc.update({ homeCity: 'Austin, TX' });
      await scored(GEO, 'Austin, TX');
      svc.update({ homeCity: 'New York, NY' });
      expect(svc.get().staleCount).toBe(1);
      svc.update({ homeCity: 'Austin, TX' });
      expect(svc.get().staleCount).toBe(0);
    });
    it('a score that recorded no city (scored before it was kept) is never stale for one', async () => {
      svc.update({ resumeText: 'cv' });
      await scored(GEO, undefined);
      svc.update({ homeCity: 'New York, NY' });
      expect(svc.get().staleCount).toBe(0);
      expect(stale()).toEqual([]);
    });
    it('setting a city on a score that read none is stale; clearing it again is stale for one that read a city', async () => {
      svc.update({ resumeText: 'cv' });
      const a = await scored(GEO, null);
      svc.update({ homeCity: 'New York, NY' });
      expect(stale()).toEqual([a]);
      svc.update({ homeCity: null });
      expect(stale()).toEqual([]);
    });
  });

  it('homeCity on a never-saved profile keeps the version', () => {
    expect(row().prefsJson).toBe('{}');
    expect(svc.update({ homeCity: 'Austin, TX' }).homeCity).toBe('Austin, TX');
    expect(svc.get().homeCity).toBe('Austin, TX');
    expect(row().version).toBe(1);
    expect(svc.update({ homeCity: null }).homeCity).toBeNull();
    expect(row().version).toBe(1);
  });

  it('apply details save without bumping the version', () => {
    const v = svc.get().version;
    const out = svc.update({ apply: { fullName: 'Ada L', veteran: 'Decline to self-identify' } });
    expect(out).toMatchObject({ apply: { fullName: 'Ada L', veteran: 'Decline to self-identify' }, version: v });
    expect(() => svc.update({ apply: { authorizedUs: 'Maybe' } as never })).toThrow(); // the service parses too
    expect(svc.get().version).toBe(v);
  });

  it('essay instructions round-trip: trimmed on save, blank stored as null, and the version never moves', () => {
    expect(svc.get().essayInstructions).toBeNull();
    const v = svc.get().version;
    expect(svc.update({ essayInstructions: '  Keep it under 60 words.  ' }).essayInstructions).toBe('Keep it under 60 words.');
    expect(row().essayInstructions).toBe('Keep it under 60 words.');
    expect(svc.update({ essayInstructions: '   \n  ' }).essayInstructions).toBeNull();
    expect(row().essayInstructions).toBeNull();
    expect(svc.get().version).toBe(v); // never bumps: no score goes stale
  });

  it('essay instructions: 2,000 characters after the trim save, 2,001 are refused', () => {
    const v = svc.get().version;
    expect(svc.update({ essayInstructions: `${'a'.repeat(2000)}  ` }).essayInstructions).toBe('a'.repeat(2000));
    expect(() => svc.update({ essayInstructions: 'a'.repeat(2001) })).toThrow('Essay instructions can be at most 2000 characters.');
    expect(() => svc.update({ essayInstructions: `  ${'a'.repeat(2001)}  ` })).toThrow(); // the trim does not save it
    expect(svc.get().essayInstructions).toBe('a'.repeat(2000));
    expect(svc.get().version).toBe(v);
  });

  it('a PATCH of another field leaves the essay instructions alone, and a PATCH of them replaces them', () => {
    svc.update({ essayInstructions: 'Keep it short.' });
    svc.patch({ autoDismiss: { enabled: true, below: 7, quiet: false } });
    expect(svc.get().essayInstructions).toBe('Keep it short.');
    expect(svc.patch({ essayInstructions: 'New words.' }).essayInstructions).toBe('New words.');
    expect(svc.get().essayInstructions).toBe('New words.');
  });

  it('useLearned is on by default, and switching it keeps the version', () => {
    expect(svc.get().useLearned).toBe(true);
    expect(svc.update({ useLearned: false }).useLearned).toBe(false);
    expect(row().useLearned).toBe(false);
    expect(row().version).toBe(1);
    expect(svc.update({ homeCity: null }).useLearned).toBe(false); // left out: kept
  });

  it('a stored home city not in the list reads as null', () => {
    handle.sqlite.prepare("UPDATE profile SET home_city = 'Atlantis' WHERE id = 1").run();
    expect(svc.get().homeCity).toBeNull();
    handle.sqlite.prepare("UPDATE profile SET home_city = 'Austin, TX' WHERE id = 1").run();
    expect(svc.get().homeCity).toBe('Austin, TX');
  });

  it('preferences and autoDismiss in one PUT: both stored, version bumps once', () => {
    const r = svc.update({ preferences: PREFS, autoDismiss: { enabled: true, below: 3, quiet: false } });
    expect(r.version).toBe(2);
    expect(r.autoDismiss).toEqual({ enabled: true, below: 3, quiet: false });
    expect(r.preferences).toMatchObject({ minSalary: '100k' });
  });

  it('PUT with a different key order is the same content', () => {
    svc.update({ preferences: PREFS });
    const reordered = Object.fromEntries(Object.entries(PREFS).reverse()) as typeof PREFS;
    svc.update({ preferences: reordered });
    expect(row().version).toBe(2);
  });

  it('staleCount counts only jobs whose NEWEST done score is stale; two jobs, one refreshed', async () => {
    const [a, b] = [mkJob(), mkJob()];
    await flush();
    svc.update({ resumeText: 'new' }); // both jobs were auto-scored at version 1
    expect(svc.get().staleCount).toBe(2);
    jobsSvc.run(a, 'score');
    await flush();
    expect(svc.get().staleCount).toBe(1);
    expect(svc.rescoreStale()).toEqual({ queued: 1 });
    await flush();
    const scores = handle.db.select().from(runs).where(eq(runs.jobId, b)).all().filter((r) => r.kind === 'score');
    expect(scores.at(-1)).toMatchObject({ state: 'done', profileVersion: 2 });
    // job a was not stale: exactly the two scores it already had (ingest + manual)
    expect(handle.db.select().from(runs).where(eq(runs.jobId, a)).all().filter((r) => r.kind === 'score')).toHaveLength(2);
  });
});

describe('archived jobs (R10)', () => {
  it('a stale archived job is neither counted nor rescored; the stale active one is', async () => {
    const [active, archived] = [mkJob(), mkJob()];
    await flush();
    handle.db.update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, archived)).run();
    svc.update({ resumeText: 'new' });
    expect(svc.get().staleCount).toBe(1);
    expect(svc.rescoreStale()).toEqual({ queued: 1 });
    await flush();
    const n = (id: number) => handle.db.select().from(runs).where(eq(runs.jobId, id)).all().filter((r) => r.kind === 'score').length;
    expect([n(active), n(archived)]).toEqual([2, 1]);
  });
});

describe('PUT resumeText vs the uploaded file', () => {
  it('clears resumeFile (and so resumeImportedAt); an identical-text PUT after an upload still clears it', async () => {
    await svc.uploadResume('cv.pdf', JOB_PDF);
    expect(svc.get().resumeFile).toBe('cv.pdf');
    svc.update({ resumeText: 'typed by hand' });
    expect(svc.get()).toMatchObject({ resumeFile: null, resumeImportedAt: null });
    expect(row().resumeFile).toBeNull();
  });
  it('a PUT without resumeText keeps the file', async () => {
    await svc.uploadResume('cv.pdf', JOB_PDF);
    svc.update({ preferences: PREFS });
    expect(svc.get().resumeFile).toBe('cv.pdf');
  });
});

describe('GET', () => {
  it('shape: defaults, then filled', async () => {
    // The 15th key: every install reads all 1 until the Score weights card saves. Spelled out, not DEFAULT_WEIGHTS, so a
    // change to the default breaks this pin instead of passing through it.
    expect(svc.get()).toEqual({ preferences: {}, resumeFile: null, resumeImportedAt: null, applyResume: null, applyResumeSource: null, version: 1, scoreWeights: { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 }, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 6, quiet: false }, homeCity: null, useLearned: true, name: null, apply: {}, toolCalls: 8, essayInstructions: null, closedEveryHours: 24, dupAuto: { enabled: true, min: 85 }, dupAnswers: [] });
    svc.update({ preferences: PREFS });
    await svc.uploadResume('cv.pdf', JOB_PDF);
    svc.update({ linkedinText: 'Ada Lovelace profile text' });
    const g = svc.get();
    expect(g).toMatchObject({ preferences: PREFS, resumeFile: 'cv.pdf' });
    expect(typeof g.resumeImportedAt).toBe('number');
    // The LinkedIn text is reported by the integration, not the profile.
    expect(Object.keys(g).filter((k) => k.startsWith('linkedin'))).toEqual([]);
    expect(svc.linkedin().profile).toMatchObject({ chars: 'Ada Lovelace profile text'.length, source: 'paste' });
    expect(typeof svc.linkedin().profile?.addedAt).toBe('number');
  });
});

describe('score weights', () => {
  const heavy = { ...DEFAULT_WEIGHTS, skills: 3 };
  // A job's own breakdown, no ratings: the values a read-time score is computed from.
  const ai: Pick<ScoreOutput, 'score' | 'breakdown' | 'dealbreakersHit'> = { score: 5, breakdown: { skills: 10, level: 0, location: 5, pay: 5, bonus_equity: 5, culture: 5 }, dealbreakersHit: [] };

  it('a weights save leaves the profile version alone, and the score read from the stored weights changes with it', async () => {
    mkJob();
    await flush();
    svc.update({ resumeText: 'cv' }); // a non-empty profile at version 2, so the job is stale under it
    const before = svc.get();
    const after = svc.update({ scoreWeights: heavy });
    expect(after.scoreWeights).toEqual(heavy);
    expect(after.version).toBe(before.version); // invariant 3: a weight is not an AI input, so nothing is marked stale
    expect(after.staleCount).toBe(before.staleCount);
    expect(row().scoreWeights).toBe(JSON.stringify(heavy));
    // The score is computed at read time from the stored weights: this job's breakdown, no ratings, the weights get() returns.
    // (jobs.service threads them into the displayed score in Task 4; the composition is the arm here.)
    expect(effectiveScore(ai, {}).score).toBe(5); // all weights 1: the plain mean of the six
    expect(effectiveScore(ai, {}, after.scoreWeights!).score).toBe(6.3); // skills counted three times: 50/8
  });

  it('get() returns the stored weights, all 1 when the column is NULL, and a refused stored value falls back per key', () => {
    expect(row().scoreWeights).toBeNull(); // a fresh install has never saved
    expect(svc.get().scoreWeights).toEqual(DEFAULT_WEIGHTS);
    svc.update({ scoreWeights: { ...DEFAULT_WEIGHTS, culture: 2.5, bonus_equity: 0 } });
    expect(svc.get().scoreWeights).toEqual({ ...DEFAULT_WEIGHTS, culture: 2.5, bonus_equity: 0 });
    // get() routes through the reader, so a stored value it refuses never breaks the profile: the refused key falls back, the others are kept.
    handle.sqlite.prepare('UPDATE profile SET score_weights = ? WHERE id = 1').run(JSON.stringify({ ...DEFAULT_WEIGHTS, culture: 2.5, pay: 9 }));
    expect(svc.get().scoreWeights).toEqual({ ...DEFAULT_WEIGHTS, culture: 2.5 });
    handle.sqlite.prepare("UPDATE profile SET score_weights = 'not json' WHERE id = 1").run();
    expect(svc.get().scoreWeights).toEqual(DEFAULT_WEIGHTS);
  });

  it('a weights save keeps every other stored setting', () => {
    svc.update({ preferences: PREFS, autoDismiss: { enabled: true, below: 7, quiet: false }, homeCity: 'Austin, TX' });
    const before = svc.get();
    const after = svc.update({ scoreWeights: heavy });
    expect(after.preferences).toEqual(before.preferences);
    expect(after.autoDismiss).toEqual({ enabled: true, below: 7, quiet: false });
    expect(after.homeCity).toBe('Austin, TX');
    expect(after.version).toBe(before.version);
  });
});

describe('LinkedIn name', () => {
  it('a view login saves the name without bumping the version; a null name clears it', () => {
    const v = svc.get().version;
    svc.setLinkedinLogin('ok', 'view', {}, 'Ada Lovelace');
    expect(svc.get()).toMatchObject({ name: 'Ada Lovelace', version: v });
    svc.setLinkedinLogin('ok', 'view', {}, null);
    expect(svc.get().name).toBeNull();
  });
  it('a login write with no name keeps the saved name', () => {
    svc.setLinkedinLogin('ok', 'view', {}, 'Ada');
    svc.setLinkedinLogin('ok', 'read');
    expect(svc.get().name).toBe('Ada');
    svc.setLinkedinLogin('expired', 'read');
    expect(svc.get().name).toBe('Ada');
  });
  it('logout clears the name even when a name is passed', () => {
    svc.setLinkedinLogin('ok', 'view', {}, 'Ada');
    svc.setLinkedinLogin('none', 'logout', {}, 'Bob');
    expect(svc.get().name).toBeNull();
  });
  it('removing LinkedIn clears the name', () => {
    svc.setLinkedinLogin('ok', 'view', {}, 'Ada');
    svc.removeLinkedin();
    expect(svc.get().name).toBeNull();
  });
});

describe('resume upload', () => {
  it('PDF -> text stored and version bumped; same file again -> no bump', async () => {
    await svc.uploadResume('cv.pdf', JOB_PDF);
    expect(row().resumeText!.trim().length).toBeGreaterThan(0);
    expect(row().version).toBe(2);
    await svc.uploadResume('cv.pdf', JOB_PDF);
    expect(row().version).toBe(2);
  });

  it('a LinkedIn file with more than 50,000 characters of text -> 400; the stored LinkedIn text is unchanged', async () => {
    await svc.uploadLinkedin('Profile.pdf', JOB_PDF);
    const before = row().linkedinText;
    expect(await status(svc.uploadLinkedin('Profile.docx', LONG_DOCX))).toEqual({ code: 400, message: 'That file has more than 50,000 characters of text; is it your LinkedIn profile?' });
    expect(row().linkedinText).toBe(before);
  });

  it('DOCX -> text via mammoth', async () => {
    await svc.uploadResume('Ada CV.docx', DOCX);
    expect(row().resumeText).toContain('Ada Lovelace');
    expect(row().resumeFile).toBe('Ada_CV.docx');
  });

  it.each([['cv.txt'], ['cv'], ['cv.pdf.exe'], ['.pdf'], ['cv.doc'], ['..']])('%s -> 400 Upload a PDF or Word file.; nothing written', async (name) => {
    expect(await status(svc.uploadResume(name, JOB_PDF))).toEqual({ code: 400, message: 'Upload a PDF or Word file.' });
    expect(existsSync(join(home, 'resume'))).toBe(false);
    expect(row().resumeText).toBeNull();
    expect(row().version).toBe(1);
  });

  it('a .pdf that is not a PDF, and a PDF with no text -> 400; the previous resume survives', async () => {
    await svc.uploadResume('good.pdf', JOB_PDF);
    const before = row();
    expect((await status(svc.uploadResume('bad.pdf', Buffer.from('plain text')))).code).toBe(400);
    expect((await status(svc.uploadResume('blank.pdf', readFileSync(join(FIX, 'blank.pdf'))))).code).toBe(400);
    expect(row()).toEqual(before);
    expect(readdirSync(join(home, 'resume'))).toEqual(['good.pdf']);
  });

  it.each([['../../evil.pdf'], ['..\\..\\evil.pdf'], ['/etc/evil.pdf']])('path part of %j is dropped, not flattened', async (name) => {
    await svc.uploadResume(name, JOB_PDF);
    expect(row().resumeFile).toBe('evil.pdf');
  });

  it.each([
    ['my résumé $x|[*].pdf'],
    ['-rf.pdf'],
    ['--help.docx'],
    ['../../evil.pdf'],
    ['..\\..\\evil.pdf'],
    ['/etc/passwd.pdf'],
    ['a\nb.pdf'],
    ['...hidden.pdf'],
    ['$(touch pwned).pdf'],
    [`${'x'.repeat(300)}.pdf`],
  ])('hostile name %j stays inside <home>/resume', async (name) => {
    await svc.uploadResume(name, name.endsWith('.docx') ? DOCX : JOB_PDF);
    const files = readdirSync(join(home, 'resume'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}\.(pdf|docx)$/);
    expect(row().resumeFile).toBe(files[0]);
    expect(readdirSync(home).sort()).toEqual(['ai-cwd', 'backups', 'jobs.sqlite', 'jobs.sqlite-shm', 'jobs.sqlite-wal', 'resume'].filter((f) => existsSync(join(home, f))).sort());
    expect(readdirSync(join(home, '..')).includes('evil.pdf')).toBe(false);
    expect(existsSync('/etc/passwd.pdf')).toBe(false);
  });
});

describe('LinkedIn text', () => {
  it('identical text -> version unchanged but the timestamp moves', async () => {
    svc.update({ linkedinText: 'same text' });
    const t1 = row().linkedinImportedAt!.getTime();
    await new Promise((r) => setTimeout(r, 5));
    svc.update({ linkedinText: 'same text' });
    expect(row().version).toBe(2);
    expect(row().linkedinImportedAt!.getTime()).toBeGreaterThan(t1);
  });
});

describe('unscored jobs after a profile appears', () => {
  it('a job scored with no output under the empty profile is counted as unscored (not stale) once a profile exists, and rescore queues it', async () => {
    const id = mkJob();
    await flush();
    handle.db.update(runs).set({ outputJson: 'null' }).where(eq(runs.kind, 'score')).run();
    expect(svc.get()).toMatchObject({ staleCount: 0, unscoredCount: 0 }); // same profile version: nothing to refresh yet
    svc.update({ resumeText: 'my resume' });
    expect(svc.get()).toMatchObject({ staleCount: 0, unscoredCount: 1 });
    expect(svc.rescoreStale()).toEqual({ queued: 1 });
    await flush();
    expect(handle.db.select().from(runs).where(eq(runs.jobId, id)).all().filter((r) => r.kind === 'score')).toHaveLength(2);
    expect(svc.get()).toMatchObject({ staleCount: 0, unscoredCount: 0 });
  });
});

describe('snoozed jobs are left out of the re-score sweep', () => {
  it('rescoreStale queues a stale Applied job but not a stale snoozed one (stale and unscored alike)', async () => {
    const [applied, snoozed, snoozedUnscored] = [mkJob(), mkJob(), mkJob()];
    await flush();
    handle.db.update(runs).set({ outputJson: 'null' }).where(eq(runs.jobId, snoozedUnscored)).run(); // scored, no usable output: "unscored"
    handle.db.update(jobs).set({ status: 'applied' }).where(eq(jobs.id, applied)).run();
    handle.db.update(jobs).set({ status: 'snoozed' }).where(eq(jobs.id, snoozed)).run();
    handle.db.update(jobs).set({ status: 'snoozed' }).where(eq(jobs.id, snoozedUnscored)).run();
    svc.update({ resumeText: 'cv' });
    expect(svc.get()).toMatchObject({ staleCount: 1, unscoredCount: 0 });
    expect(svc.rescoreStale()).toEqual({ queued: 1 });
    await flush();
    const scores = (id: number) => handle.db.select().from(runs).where(eq(runs.jobId, id)).all().filter((r) => r.kind === 'score').length;
    expect([scores(applied), scores(snoozed), scores(snoozedUnscored)]).toEqual([2, 1, 1]);
  });
});

describe('an empty profile marks and counts nothing stale', () => {
  it('a real and a no-output score under an older version: counts 0 and rescore queues 0 once the profile is emptied', async () => {
    const [a, b] = [mkJob(), mkJob()];
    await flush();
    handle.db.update(runs).set({ outputJson: 'null' }).where(eq(runs.jobId, b)).run();
    svc.update({ resumeText: 'cv' });
    expect(svc.get()).toMatchObject({ staleCount: 1, unscoredCount: 1 });
    svc.update({ resumeText: '' }); // version 3, nothing left to score against
    expect(svc.get()).toMatchObject({ staleCount: 0, unscoredCount: 0 });
    expect(svc.rescoreStale()).toEqual({ queued: 0 });
    await flush();
    expect(handle.db.select().from(runs).where(eq(runs.jobId, a)).all().filter((r) => r.kind === 'score')).toHaveLength(1);
  });
});

describe('an empty-profile score never hides a real one', () => {
  it('per-job Re-score, a re-read chain and a score queued before the profile was emptied all keep the score; refilled, they are stale', async () => {
    putList(handle, { mode: 'off' }); // no skills worker runs here: with it on, the scores would show as matching
    realScore = true;
    svc.update({ resumeText: 'cv' });
    const [a, b, c] = [mkJob(), mkJob(), mkJob()];
    await flush();
    expect(jobsSvc.list().jobs.map((j) => j.score)).toEqual([7, 7, 7]);
    jobsSvc.run(c, 'score'); // queued while the profile is full, claimed (snapshot taken) only after it is emptied
    svc.update({ resumeText: '' });
    jobsSvc.run(a, 'score');
    jobsSvc.run(b, 'read'); // chains read -> research -> score
    await flush();
    const scoreRuns = (id: number) => handle.db.select().from(runs).where(eq(runs.jobId, id)).all().filter((r) => r.kind === 'score' && r.outputJson === 'null');
    expect([a, b, c].map((id) => scoreRuns(id).length > 0)).toEqual([true, true, true]); // each really ended with an output-less run
    expect(jobsSvc.list().jobs.map((j) => [j.score, j.stale, j.unscored])).toEqual([[7, false, false], [7, false, false], [7, false, false]]);
    expect(jobsSvc.detail(a)).toMatchObject({ unscored: false, scoreDetail: { score: 7 } });
    expect(svc.get()).toMatchObject({ staleCount: 0, unscoredCount: 0 });
    svc.update({ resumeText: 'cv again' });
    expect(jobsSvc.list().jobs.map((j) => [j.score, j.stale, j.unscored])).toEqual([[7, true, false], [7, true, false], [7, true, false]]);
    expect(svc.get()).toMatchObject({ staleCount: 3, unscoredCount: 0 });
    expect(svc.rescoreStale()).toEqual({ queued: 3 });
  });
});

describe('rescore-stale multi-unit', () => {
  it('only stale jobs queue; a job with no finished score is untouched', async () => {
    mkJob();
    mkJob();
    await flush();
    hold = true;
    const c = mkJob(); // its ingest score is held open: no done score yet, so never stale
    await flush();
    svc.update({ resumeText: 'v2' });
    expect(svc.rescoreStale()).toEqual({ queued: 2 });
    await flush();
    expect(held.filter((h) => h.run.jobId === c)).toHaveLength(1); // c's own held ingest score, no rescore
    expect(handle.db.select().from(jobs).all()).toHaveLength(3);
  });
});

describe('LinkedIn login state (I4)', () => {
  const ver = () => row().version;
  it('fresh db: linkedin() added false, login none, no profile', () => {
    expect(svc.linkedin()).toEqual({ added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null });
  });
  it('existing linkedin_text only: added true, login none (carry-over)', () => {
    handle.db.update(profile).set({ linkedinText: 'old text', linkedinImportedAt: new Date(5) }).where(eq(profile.id, 1)).run();
    expect(svc.linkedin()).toEqual({ added: true, login: { state: 'none', at: null, readOkAt: null }, profile: { chars: 8, source: null, addedAt: 5 } });
  });
  it('addLinkedin: null -> none, and keeps an existing state', () => {
    svc.addLinkedin();
    expect(row().linkedinLogin).toBe('none');
    svc.setLinkedinLogin('ok');
    svc.addLinkedin();
    expect(row().linkedinLogin).toBe('ok');
  });
  it('none + wall -> none; ok + wall -> expired; expired + ok read -> expired', () => {
    svc.setLinkedinLogin('none');
    svc.linkedinReadOutcome({ kind: 'wall', session: true });
    expect(row().linkedinLogin).toBe('none');
    svc.setLinkedinLogin('ok');
    svc.linkedinReadOutcome({ kind: 'wall', session: true });
    expect(row().linkedinLogin).toBe('expired');
    svc.linkedinReadOutcome({ kind: 'ok', session: true });
    expect(row().linkedinLogin).toBe('expired');
    expect(row().linkedinReadOkAt).toBeNull();
  });
  it('never added + any outcome: nothing written', () => {
    svc.linkedinReadOutcome({ kind: 'ok', session: true });
    svc.linkedinReadOutcome({ kind: 'wall', session: true });
    expect(row().linkedinLogin).toBeNull();
    expect(row().linkedinReadOkAt).toBeNull();
  });
  it('ok + ok read -> read_ok_at set; setLinkedinLogin sets login_at', () => {
    svc.setLinkedinLogin('ok');
    expect(svc.linkedin().login).toEqual({ state: 'ok', at: expect.any(Number), readOkAt: null });
    svc.linkedinReadOutcome({ kind: 'ok', session: true });
    expect(svc.linkedin().login.readOkAt).toEqual(expect.any(Number));
    expect(row().linkedinLogin).toBe('ok');
  });
  it('state writes never bump the profile version', () => {
    const v = ver();
    svc.addLinkedin();
    svc.setLinkedinLogin('ok');
    svc.linkedinReadOutcome({ kind: 'ok', session: true });
    svc.linkedinReadOutcome({ kind: 'wall', session: true });
    expect(ver()).toBe(v);
  });
  it('removeLinkedin with text: added false, columns null, version +1', () => {
    svc.update({ linkedinText: 'some text' });
    svc.setLinkedinLogin('ok');
    const v = ver();
    svc.removeLinkedin();
    expect(svc.linkedin()).toEqual({ added: false, login: { state: 'none', at: null, readOkAt: null }, profile: null });
    expect(row()).toMatchObject({ linkedinLogin: null, linkedinLoginAt: null, linkedinReadOkAt: null, linkedinSource: null, linkedinText: null, linkedinImportedAt: null });
    expect(ver()).toBe(v + 1);
  });
  it('removeLinkedin without text: version unchanged', () => {
    svc.setLinkedinLogin('expired');
    const v = ver();
    svc.removeLinkedin();
    expect(row().linkedinLogin).toBeNull();
    expect(ver()).toBe(v);
  });
  it('upload sets source pdf, paste sets paste; both set login none when null, keep an existing state', async () => {
    await svc.uploadLinkedin('Profile.pdf', JOB_PDF);
    expect(row()).toMatchObject({ linkedinSource: 'pdf', linkedinLogin: 'none' });
    svc.removeLinkedin();
    svc.update({ linkedinText: 'pasted' });
    expect(row()).toMatchObject({ linkedinSource: 'paste', linkedinLogin: 'none' });
    svc.setLinkedinLogin('ok');
    svc.update({ linkedinText: 'pasted again' });
    expect(row().linkedinLogin).toBe('ok');
    svc.update({ linkedinText: '  ' });
    expect(row()).toMatchObject({ linkedinSource: null, linkedinText: null, linkedinLogin: 'ok' });
  });
  it('setLinkedinProfile(linkedin) records the source', () => {
    svc.setLinkedinProfile('from the browser', 'linkedin');
    expect(svc.linkedin().profile).toMatchObject({ chars: 16, source: 'linkedin' });
    svc.setLinkedinLogin('ok');
    svc.setLinkedinProfile('again', 'linkedin');
    expect(row().linkedinLogin).toBe('ok');
  });
});

describe('onTextChanged', () => {
  it('is called after a write that changed the resume or the LinkedIn text, and only then', () => {
    const seen: (string | null)[] = [];
    svc.onTextChanged(() => seen.push(handle.db.select().from(profile).get()!.resumeText));
    svc.update({ preferences: PREFS });
    expect(seen).toEqual([]);
    svc.update({ resumeText: 'R' });
    svc.update({ resumeText: 'R' });
    expect(seen).toEqual(['R']); // the write is already there
    svc.update({ linkedinText: 'L' });
    svc.removeLinkedin();
    svc.addLinkedin();
    expect(seen).toHaveLength(3);
  });
  it('every listener is called, one that throws stops neither the next nor the write', () => {
    const seen: string[] = [];
    svc.onTextChanged(() => { seen.push('first'); throw new Error('boom'); });
    svc.onTextChanged(() => seen.push('second'));
    expect(() => svc.update({ resumeText: 'R' })).not.toThrow();
    expect(seen).toEqual(['first', 'second']);
  });
});
