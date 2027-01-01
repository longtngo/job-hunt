// Other posts of the same opening (backlog 85): the queue around the posts run.
import { MatchOutput, urlKey, type RunKind } from '@jh/shared';
import { and, eq, sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { fakeModels, type Models } from '../ai/models';
import { openDb, type DbHandle } from '../db/db';
import { jobPosts, jobs, profile, runs, statusEvents } from '../db/schema';
import { matchOutput } from '../jobs/jobs.service';
import { movedCopy } from '../jobs/duplicates';
import { FakeReader } from '../reader/page-reader';
import { handlers, type MatchPass } from './handlers';
import { clearAnswerRemoved, storePosts, writePostRemoved } from '../jobs/job-posts';
import { JobsService, type RunRow } from '../jobs/jobs.service';
import { defaultClassify } from '../jobs/test-helpers';
import { LinkedinLane } from '../reader/linkedin-lane';
import { PipelineService, type Handler } from './pipeline.service';

const OUT: Record<RunKind, unknown> = {
  screen: { obviousMisfit: false, reason: '' },
  read: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] },
  research: { facts: [] },
  score: { score: 7, rationale: 'fit', strengths: [], gaps: [], dealbreakersHit: [] },
  round: { people: [] },
  match: null, // judged(), per job
  posts: { posts: [], candidates: [], failedJudges: 0, costUsd: null },
};
type Behaviour = 'ok' | 'hold' | Error;
interface Call { run: RunRow; signal: AbortSignal; resolve(output?: unknown): void; settled: boolean }
/** Each job is its own role unless a test says otherwise. */
const postOf = (run: RunRow) => ({ ...(OUT.read as object), positionTitle: `Eng ${run.jobId}` });
function fakes(plan: (run: RunRow) => Behaviour = () => 'ok', out: Partial<Record<RunKind, unknown>> = {}, read: (run: RunRow) => unknown = postOf) {
  const calls: Call[] = [];
  const handler: Handler = (run, ctx) => new Promise((res, rej) => {
    const c: Call = {
      run, signal: ctx.signal, settled: false,
      resolve: (output) => { c.settled = true; res({ output: output ?? (run.kind === 'read' && !('read' in out) ? read(run) : run.kind === 'match' ? judged(run.jobId) : { ...OUT, ...out }[run.kind as RunKind]), model: 'fake' }); },
    };
    calls.push(c);
    const b = plan(run);
    if (b === 'ok') c.resolve();
    else if (b instanceof Error) { c.settled = true; rej(b); }
  });
  const handlers = { read: handler, match: handler, screen: handler, research: handler, score: handler, round: handler, posts: handler };
  return {
    calls,
    handlers,
    of: (jobId: number, kind: RunKind) => calls.filter((c) => c.run.jobId === jobId && c.run.kind === kind),
    held: (kind: RunKind) => calls.filter((c) => !c.settled && c.run.kind === kind),
  };
}

/** The judge of a job already flagged: it lists that original (the exact role) and calls it different, so the flag stands. */
const judged = (jobId: number) => {
  const id = handle.db.select().from(jobs).where(eq(jobs.id, jobId)).get()!.duplicateOf;
  return { looks: id === null ? [] : [{ id, exact: true, via: 'title', verdict: 'different' }], checked: id === null ? [] : [id] };
};

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

let home: string;
let handle: DbHandle;
let started: PipelineService[] = [];
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-posts-'));
  handle = await openDb(home);
});
afterEach(() => {
  for (const p of started) p.stop();
  started = [];
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

function system(f: ReturnType<typeof fakes>, gate = new LinkedinLane(() => 0)) {
  const pipe = new PipelineService(handle, f.handlers, defaultClassify, gate);
  const svc = new JobsService(handle, pipe, () => Date.now());
  svc.onModuleInit();
  return { pipe, svc, start: () => (started.push(pipe), pipe.start()) };
}

const db = () => handle.db;
const runsOf = (jobId: number, kind: RunKind) => db().select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, kind))).orderBy(runs.id).all();
const states = (jobId: number, kind: RunKind) => runsOf(jobId, kind).map((r) => r.state);
const jobOf = (jobId: number) => db().select().from(jobs).where(eq(jobs.id, jobId)).get()!;
let seq = 0;
const mkJobs = (svc: JobsService, n: number) =>
  svc.create(Array.from({ length: n }, () => `https://p${++seq}.com/job/${seq}`), false).created.map((c) => c.id);
/** Jobs run through the whole chain (their posts runs as `plan` says). */
async function ran(n: number, plan?: (run: RunRow) => Behaviour, out?: Partial<Record<RunKind, unknown>>, read?: (run: RunRow) => unknown, gate?: LinkedinLane) {
  const f = fakes(plan, out, read);
  const s = system(f, gate);
  const ids = mkJobs(s.svc, n);
  s.start();
  await flush();
  return { f, s, ids };
}
const holdPosts = (r: RunRow): Behaviour => (r.kind === 'posts' ? 'hold' : 'ok');
const found = (key: string, title: string | null = null) => ({ url: `https://${key}`, urlKey: key, site: 'Board', title, employer: false, confidence: 90 });
const output = (...posts: ReturnType<typeof found>[]) => ({ posts, candidates: [], failedJudges: 0, costUsd: null });
const stored = (jobId: number) => db().select().from(jobPosts).where(eq(jobPosts.jobId, jobId)).all();
const row = (jobId: number, kind: RunKind, state: RunRow['state'], outputJson?: string) =>
  db().insert(runs).values({ jobId, kind, state, outputJson, attempts: 1, createdAt: new Date(), finishedAt: new Date() }).run();

describe('research → posts', () => {
  it('a done research with a company queues posts; the score is not held by it', async () => {
    const { ids: [A] } = await ran(1, holdPosts);
    expect([states(A, 'posts'), states(A, 'research'), states(A, 'score'), jobOf(A).status]).toEqual([['running'], ['done'], ['done'], 'ingested']);
    expect(runsOf(A, 'posts')[0].id).toBeGreaterThan(runsOf(A, 'score')[0].id); // queued after the chain's next step
  });
  it('a placeholder company with no client queues none; a real one with a null client does, and so does a client behind a placeholder', async () => {
    const confidential = (r: RunRow) => ({ ...postOf(r), companyName: 'Confidential' });
    const none = await ran(1, undefined, { research: { client: null, facts: [] } }, confidential);
    expect([states(none.ids[0], 'research'), states(none.ids[0], 'posts')]).toEqual([['done'], []]);
    const acme = await ran(1, undefined, { research: { client: null, facts: [] } });
    expect(states(acme.ids[0], 'posts')).toEqual(['done']);
    const client = await ran(1, undefined, { research: { client: { name: 'Stripe', how: 'post' }, facts: [] } }, confidential);
    expect(states(client.ids[0], 'posts')).toEqual(['done']);
  });
  it('a copy stopped before its research finishes queues none; with Apply anyway it does', async () => {
    const hold = (r: RunRow): Behaviour => (r.kind === 'research' ? 'hold' : 'ok');
    const { f, ids: [A, B, C] } = await ran(3, hold);
    db().update(jobs).set({ duplicateOf: A }).where(eq(jobs.id, B)).run();
    db().update(jobs).set({ duplicateOf: A, applyAgainAt: new Date() }).where(eq(jobs.id, C)).run();
    for (const id of [B, C]) { // two AI slots: C's research is claimed once B's frees one
      f.of(id, 'research')[0].resolve();
      await flush();
    }
    expect([states(B, 'research'), states(B, 'posts'), states(C, 'posts')]).toEqual([['done'], [], ['done']]);
  });
  it('a copy its own research flags queues none', async () => {
    const LAD = { companyName: 'Ladders', postedBy: [{ name: 'Ladders', kind: 'aggregator' }] };
    let B = 0;
    const f = fakes((r) => (r.jobId === B && r.kind === 'read' ? 'hold' : 'ok'), { research: { client: { name: 'Stripe', how: 'search' }, facts: [] } },
      (r) => ({ ...postOf(r), positionTitle: 'Role', ...(r.jobId === B ? LAD : { companyName: 'Stripe', postedBy: [] }) }));
    const s = system(f);
    const [A, b] = mkJobs(s.svc, 2);
    B = b;
    s.start();
    await flush();
    f.of(B, 'read')[0].resolve();
    await flush();
    expect([jobOf(B).duplicateOf, states(B, 'research'), states(B, 'posts'), states(A, 'posts')]).toEqual([A, ['done'], [], ['done']]);
  });
  it('a research refresh supersedes the live posts run and queues a new one, which runs once the old call settles', async () => {
    const { f, s, ids: [A] } = await ran(1, holdPosts);
    s.pipe.enqueue(A, 'research');
    await flush();
    expect(states(A, 'posts')).toEqual(['superseded', 'queued']);
    f.of(A, 'posts')[0].resolve();
    await flush();
    expect(states(A, 'posts')).toEqual(['superseded', 'running']);
  });
  it('a re-read supersedes a queued posts run', async () => {
    const { s, ids: [, B] } = await ran(2, (r) => (r.kind === 'posts' || (r.kind === 'read' && runsOf(r.jobId, 'read').length > 1) ? 'hold' : 'ok'));
    expect(states(B, 'posts')).toEqual(['queued']);
    s.pipe.enqueue(B, 'read');
    await flush();
    expect(states(B, 'posts')).toEqual(['superseded']);
  });
  it('I10: a failed posts run fails nothing else', async () => {
    const { s, ids: [A] } = await ran(1, (r) => (r.kind === 'posts' ? new Error('boom') : 'ok'));
    expect(runsOf(A, 'posts')).toMatchObject([{ state: 'failed', attempts: 2 }]);
    expect([states(A, 'research'), states(A, 'score'), jobOf(A).status, s.svc.detail(A).error]).toEqual([['done'], ['done'], 'ingested', undefined]);
  });
  it('a posts run queued beside a score whose research was cut does not keep the two waiting on each other', async () => {
    const { s, ids: [A] } = await ran(1, (r) => (r.kind === 'research' ? 'hold' : 'ok'));
    s.pipe.cancelJob(A);
    await flush();
    s.pipe.enqueue(A, 'score');
    s.pipe.enqueue(A, 'posts');
    await flush();
    expect([states(A, 'score'), states(A, 'posts')]).toEqual([['failed'], ['failed']]);
  });
  it('Apply anyway off cancels a queued posts run with the rest of the chain', async () => {
    const { s, ids: [A, B] } = await ran(2, holdPosts);
    db().update(jobs).set({ duplicateOf: A, applyAgainAt: new Date(), status: 'initialized' }).where(eq(jobs.id, B)).run();
    s.svc.applyAgain(B, false);
    expect(states(B, 'posts')).toEqual(['superseded']);
  });
});

describe('store through complete()', () => {
  it("the output's posts are stored when the run completes", async () => {
    const { ids: [A] } = await ran(1, undefined, { posts: output(found('x.com/1', 'Dev'), found('y.com/2')) });
    expect(stored(A)).toMatchObject([{ urlKey: 'x.com/1', title: 'Dev', removedAt: null }, { urlKey: 'y.com/2' }]);
  });
  it('I5: a store that fails part way keeps the earlier rows as they were and writes none of the new ones', async () => {
    const { f, s, ids: [A] } = await ran(1, holdPosts);
    f.of(A, 'posts')[0].resolve(output(found('x.com/1', 'Old'), found('y.com/2')));
    await flush();
    const before = stored(A);
    db().run(sql`CREATE TRIGGER boom BEFORE INSERT ON job_posts WHEN NEW.url_key = 'boom.com/1' BEGIN SELECT RAISE(ABORT, 'injected'); END`);
    s.pipe.enqueue(A, 'posts');
    await flush();
    for (let attempt = 0; attempt < 2; attempt++) { // the failed completion is retried once
      for (const c of f.held('posts')) c.resolve(output(found('x.com/1', 'New'), found('z.com/3'), found('boom.com/1')));
      await flush();
    }
    expect([states(A, 'posts'), stored(A)]).toEqual([['done', 'failed'], before]);
  });
  it('I2: × before the run, Undo while it runs, then the store: live with the new values', async () => {
    const { f, s, ids: [A] } = await ran(1, holdPosts);
    f.of(A, 'posts')[0].resolve(output(found('x.com/1', 'Old')));
    await flush();
    writePostRemoved(db(), A, 'x.com/1', true, new Date());
    s.pipe.enqueue(A, 'posts');
    await flush();
    writePostRemoved(db(), A, 'x.com/1', false, new Date());
    f.held('posts')[0].resolve(output(found('x.com/1', 'New')));
    await flush();
    expect(stored(A)).toMatchObject([{ title: 'New', removedAt: null, removedBy: null }]);
  });
  it("I9: Not the same job given while the posts run is in flight keeps the copy's link out", async () => {
    let B = 0;
    const f = fakes(holdPosts, {}, (r) => ({ ...postOf(r), positionTitle: 'Role' }));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    [B] = mkJobs(s.svc, 1);
    await flush();
    expect(jobOf(B).duplicateOf).toBe(A);
    s.svc.notDuplicate(B);
    await flush();
    f.of(A, 'posts')[0].resolve(output(found(jobOf(B).urlKey), found('z.com/1')));
    await flush();
    expect(stored(A).map((p) => p.urlKey)).toEqual(['z.com/1']);
  });
  /** B, a later add of A's role, flagged a copy of A by its match. */
  async function copyOfA() {
    const f = fakes(holdPosts, {}, (r) => ({ ...postOf(r), positionTitle: 'Role' }));
    const s = system(f);
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    const [B] = mkJobs(s.svc, 1);
    await flush();
    expect(jobOf(B).duplicateOf).toBe(A);
    return { f, s, A, B };
  }
  const listed = (s: ReturnType<typeof system>, id: number) => s.svc.detail(id).otherPosts!.items.map((i) => i.urlKey).sort();
  it("Apply anyway stores the original's link on the copy; Not the same job takes it off the copy's page", async () => {
    const { f, s, A, B } = await copyOfA();
    f.of(A, 'posts')[0].resolve(); // frees the posts slot
    s.svc.applyAgain(B, true);
    await flush();
    f.of(B, 'posts')[0].resolve(output(found(jobOf(A).urlKey), found('z.com/1')));
    await flush();
    expect(listed(s, B)).toEqual([jobOf(A).urlKey, 'z.com/1'].sort());
    s.svc.notDuplicate(B);
    await flush();
    expect(listed(s, B)).toEqual(['z.com/1']);
  });
  it("the answer's Undo lists the original's link on the copy again", async () => {
    const { s, A, B } = await copyOfA();
    storePosts(db(), B, [found(jobOf(A).urlKey), found('z.com/1')], new Date()); // found before the flag
    s.svc.notDuplicate(B);
    expect(listed(s, B)).toEqual(['z.com/1']);
    s.svc.undoNotDuplicate(B, [A]);
    expect(listed(s, B)).toEqual([jobOf(A).urlKey, 'z.com/1'].sort());
  });
  it('a superseded posts run stores nothing', async () => {
    const { f, s, ids: [A] } = await ran(1, holdPosts);
    s.pipe.enqueue(A, 'posts');
    f.of(A, 'posts')[0].resolve(output(found('x.com/1')));
    await flush();
    expect([states(A, 'posts'), stored(A)]).toEqual([['superseded', 'running'], []]);
  });
});

describe('I14 tick', () => {
  const running = () => db().select().from(runs).where(eq(runs.state, 'running')).all().map((r) => `${r.kind}:${r.jobId}`);

  it('two posts queued and a new read: one posts runs, the read is claimed in the same tick; the second posts follows the first', async () => {
    const { f, s, ids: [A, B] } = await ran(2, (r) => (r.kind === 'posts' || (r.kind === 'read' && r.jobId > 2) ? 'hold' : 'ok'));
    const [C] = mkJobs(s.svc, 1);
    await flush();
    expect(running()).toEqual([`posts:${A}`, `read:${C}`]);
    expect(states(B, 'posts')).toEqual(['queued']);
    f.of(A, 'posts')[0].resolve();
    await flush();
    expect(running()).toEqual([`posts:${B}`, `read:${C}`]); // by run id
  });

  /** Two jobs done, Claude paused; `queue` fills the queue, then Resume makes the next claim a probe. */
  async function probe(queue: (s: ReturnType<typeof system>, ids: number[]) => void, plan: (r: RunRow) => Behaviour, gate?: LinkedinLane) {
    let armed = false;
    const f = fakes((r) => (armed ? plan(r) : 'ok'), {}, postOf);
    const s = system(f, gate);
    const ids = mkJobs(s.svc, 2);
    s.start();
    await flush();
    armed = true;
    s.pipe.pauseAi('ai_auth', 'out');
    queue(s, ids);
    await flush();
    expect(running()).toEqual([]);
    s.pipe.resumeAi();
    await flush();
    return { f, s, ids };
  }

  it('probe, only posts queued: one posts run is claimed as the probe', async () => {
    const { ids: [A] } = await probe((s, [A, B]) => { s.pipe.enqueue(A, 'posts'); s.pipe.enqueue(B, 'posts'); }, holdPosts);
    expect(running()).toEqual([`posts:${A}`]);
  });
  it('probe, posts and a claimable read queued: the read goes first and posts waits for it to settle', async () => {
    let C = 0;
    const { f, ids: [A] } = await probe((s, [A]) => { s.pipe.enqueue(A, 'posts'); [C] = mkJobs(s.svc, 1); }, (r) => (r.kind === 'posts' || r.kind === 'read' ? 'hold' : 'ok'));
    expect(running()).toEqual([`read:${C}`]);
    f.of(C, 'read')[0].resolve();
    await flush();
    expect(running()).toContain(`posts:${A}`);
  });

  const paced = () => new LinkedinLane(() => Date.now()); // booted just now: its gap holds every LinkedIn page
  /** A LinkedIn job with its read queued behind the gap. */
  const linkedin = (s: ReturnType<typeof system>) => s.svc.create(['https://www.linkedin.com/jobs/view/4000000001/'], false).created[0].id;

  it('outside probe mode a LinkedIn read held by pacing does not stop posts', async () => {
    const { f, s, ids: [A] } = await ran(1, holdPosts, undefined, undefined, paced());
    const L = linkedin(s);
    s.pipe.enqueue(A, 'posts'); // queued behind the held one, after the LinkedIn read
    f.of(A, 'posts')[0].resolve(); // the superseded call settles and frees the one posts slot
    await flush();
    expect([states(L, 'read'), states(A, 'posts')]).toEqual([['queued'], ['superseded', 'running']]);
  });
  it('probe, posts and only a pacing-held read: posts is claimed', async () => {
    let L = 0;
    const { ids: [A] } = await probe((s, [A]) => { L = linkedin(s); s.pipe.enqueue(A, 'posts'); }, holdPosts, paced());
    expect([running(), states(L, 'read')]).toEqual([[`posts:${A}`], ['queued']]);
  });
});

describe('restore', () => {
  /** Archive then restore; the calls archive aborted settle, as real ones do, and free their slots. */
  const restore = async ({ f, s }: { f: ReturnType<typeof fakes>; s: ReturnType<typeof system> }, id: number) => {
    s.svc.patch(id, { archived: true });
    await flush();
    for (const c of f.calls) if (!c.settled && c.signal.aborted) c.resolve();
    s.svc.patch(id, { archived: false });
    await flush();
  };
  it('archive while posts is queued after research, restore: posts is queued again', async () => {
    const t = await ran(2, holdPosts);
    const [, B] = t.ids;
    await restore(t, B);
    expect(states(B, 'posts')).toEqual(['superseded', 'queued']);
  });
  it('a done posts run is not run again by restore', async () => {
    const t = await ran(1);
    const [A] = t.ids;
    await restore(t, A);
    expect(states(A, 'posts')).toEqual(['done']);
  });
  it('archive while research is queued, restore: research is queued, posts only after it completes', async () => {
    const t = await ran(1, (r) => (r.kind === 'posts' || (r.kind === 'research' && runsOf(r.jobId, 'research').length > 1) ? 'hold' : 'ok'));
    const { f, s, ids: [A] } = t;
    s.pipe.enqueue(A, 'research');
    await flush();
    await restore(t, A);
    expect([states(A, 'research'), states(A, 'posts')]).toEqual([['done', 'superseded', 'running'], ['superseded']]);
    f.held('research').at(-1)!.resolve();
    await flush();
    expect(runsOf(A, 'posts').filter((r) => r.state !== 'superseded')).toHaveLength(1);
  });
  it('archive while a re-read is queued, restore: no posts run beside the read', async () => {
    const t = await ran(1, (r) => (r.kind === 'posts' || (r.kind === 'read' && runsOf(r.jobId, 'read').length > 1) ? 'hold' : 'ok'));
    const { s, ids: [A] } = t;
    s.pipe.enqueue(A, 'read');
    await flush();
    await restore(t, A);
    expect([states(A, 'read').at(-1), states(A, 'posts')]).toEqual(['running', ['superseded']]);
  });
  it('a posts run a finished re-read superseded stays so', async () => {
    const { s, ids: [A] } = await ran(1);
    row(A, 'posts', 'superseded');
    row(A, 'read', 'done', JSON.stringify(OUT.read));
    s.pipe.resumeJob(A);
    await flush();
    expect(states(A, 'posts')).toEqual(['done', 'superseded']);
  });
  it('a stopped copy gets no posts run back', async () => {
    const t = await ran(2, holdPosts);
    const [A, B] = t.ids;
    db().update(jobs).set({ duplicateOf: A, status: 'initialized' }).where(eq(jobs.id, B)).run();
    await restore(t, B);
    expect(states(B, 'posts')).toEqual(['superseded']);
  });
});

describe('posts for a copy carried on after a stop', () => {
  const LAD = { companyName: 'Ladders', postedBy: [{ name: 'Ladders', kind: 'aggregator' }] };
  /** B's own research names Stripe, which A is, so B stops there with no posts run. */
  async function stoppedAtResearch(holdReview = false) {
    let B = 0;
    const f = fakes((r) => (r.jobId === B && (r.kind === 'read' || (holdReview && r.kind === 'match' && runsOf(B, 'match').length > 1)) ? 'hold' : 'ok'), { research: { client: { name: 'Stripe', how: 'search' }, facts: [] } },
      (r) => ({ ...postOf(r), positionTitle: 'Role', ...(r.jobId === B ? LAD : { companyName: 'Stripe', postedBy: [] }) }));
    const s = system(f);
    const [, b] = mkJobs(s.svc, 2);
    B = b;
    s.start();
    await flush();
    f.of(B, 'read')[0].resolve();
    await flush();
    expect([jobOf(B).duplicateOf !== null, states(B, 'research'), states(B, 'posts')]).toEqual([true, ['done'], []]);
    return { f, s, B };
  }
  it('Not the same job: the carry-on queues the posts run', async () => {
    const { s, B } = await stoppedAtResearch();
    s.svc.notDuplicate(B);
    await flush();
    expect(states(B, 'posts')).toEqual(['done']);
  });
  it('Apply anyway: the carry-on queues the posts run', async () => {
    const { s, B } = await stoppedAtResearch();
    s.svc.applyAgain(B, true);
    await flush();
    expect(states(B, 'posts')).toEqual(['done']);
  });
  it('Not the same job while the review is live queues no match; its end carries on and queues the posts run', async () => {
    const { f, s, B } = await stoppedAtResearch(true);
    const before = runsOf(B, 'match').length;
    s.svc.notDuplicate(B);
    await flush();
    expect([runsOf(B, 'match').length, states(B, 'posts')]).toEqual([before, []]);
    for (const c of f.held('match')) c.resolve();
    await flush();
    expect(states(B, 'posts')).toEqual(['done']);
  });
  it('a carry-on match that finds another copy queues none', async () => {
    const { f, s, ids: [A, B] } = await ran(2, (r) => (r.kind === 'match' && r.intent === 'resume' ? 'hold' : 'ok'));
    db().delete(runs).where(and(eq(runs.jobId, B), eq(runs.kind, 'posts'))).run();
    s.pipe.enqueue(B, 'match', undefined, 'resume');
    await flush();
    f.held('match').at(-1)!.resolve({ looks: [{ id: A, exact: false, via: 'ai', verdict: 'same' }], checked: [A] });
    await flush();
    expect([jobOf(B).duplicateOf, states(B, 'posts')]).toEqual([A, []]);
  });

  /** B with its chain done, flagged as A's copy and with no posts run; `arrange` changes its runs; Apply anyway; B's posts runs. */
  async function applied(arrange?: (B: number) => void, read?: (r: RunRow) => unknown, out?: Partial<Record<RunKind, unknown>>) {
    const { s, ids: [A, B] } = await ran(2, undefined, out, read);
    db().update(jobs).set({ duplicateOf: A, status: 'initialized' }).where(eq(jobs.id, B)).run();
    db().delete(runs).where(and(eq(runs.jobId, B), eq(runs.kind, 'posts'))).run();
    arrange?.(B);
    s.svc.applyAgain(B, true);
    await flush();
    return states(B, 'posts');
  }
  it('queues one when the research since the read has none', async () => {
    expect(await applied()).toEqual(['done']);
  });
  it('queues none beside a posts run since that research', async () => {
    expect(await applied((B) => row(B, 'posts', 'failed'))).toEqual(['failed']);
  });
  it('queues one after a superseded posts run', async () => {
    expect(await applied((B) => row(B, 'posts', 'superseded'))).toEqual(['superseded', 'done']);
  });
  it('queues one when the only posts run is older than the research', async () => {
    const research = JSON.stringify(OUT.research);
    expect(await applied((B) => { row(B, 'posts', 'done'); row(B, 'research', 'done', research); row(B, 'score', 'done', JSON.stringify(OUT.score)); })).toEqual(['done', 'done']);
  });
  it('queues none when the research is older than the newest read', async () => {
    // The carry-on research queues the one that runs; one queued by the button itself would show as superseded by it.
    expect(await applied((B) => row(B, 'read', 'done', JSON.stringify(OUT.read)))).toEqual(['done']);
  });
  it('queues none for a placeholder company', async () => {
    expect(await applied(undefined, (r) => ({ ...postOf(r), companyName: 'Confidential' }), { research: { client: null, facts: [] } })).toEqual([]);
  });
});

describe('the match run answers a known post', () => {
  let judgeCalls = 0;
  beforeEach(() => { judgeCalls = 0; });
  /** The real match handler; the judge is counted and answers `different`. */
  const realMatch = () => {
    const models = { ...fakeModels(), match: () => new MockLanguageModelV4({ modelId: 'haiku', doGenerate: async () => {
      judgeCalls++;
      return { content: [{ type: 'text', text: JSON.stringify({ verdict: 'different', reason: 'r' }) }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } }, warnings: [] };
    } }) } as Models;
    return handlers({ handle, reader: new FakeReader(), models, now: () => Date.now() }).match;
  };
  const link = () => `https://known${++seq}.com/job/${seq}`;
  const keyOf = (url: string) => (urlKey(url) as { key: string }).key;
  const past = () => new Date(Date.now() - 60_000);
  const post = (owner: number, url: string, extra: Partial<typeof jobPosts.$inferInsert> = {}) =>
    db().insert(jobPosts).values({ jobId: owner, url, urlKey: keyOf(url), site: 'Board', employer: false, confidence: 82, createdAt: past(), ...extra }).run();
  const system85 = async (sameTitle = false, plan?: (r: RunRow) => Behaviour, line?: number) => {
    const f = fakes(plan, {}, sameTitle ? (r) => ({ ...postOf(r), positionTitle: 'Role' }) : postOf);
    f.handlers.match = realMatch();
    const s = system(f);
    if (line !== undefined) db().update(profile).set({ dupAutoOn: true, dupAutoMin: line }).where(eq(profile.id, 1)).run();
    const [A] = mkJobs(s.svc, 1);
    s.start();
    await flush();
    return { f, s, A };
  };
  const add = async (s: ReturnType<typeof system>, url: string) => {
    // `posts: false`, as search and Add anyway do: a sure known post still becomes a job, for the match to answer.
    const [B] = s.svc.create([url], false, { posts: false }).created.map((c) => c.id);
    await flush();
    return B;
  };
  const lastMatch = (id: number) => runsOf(id, 'match').at(-1)!;

  describe('the day in the reason', () => {
    const TZ = process.env.TZ;
    afterEach(() => {
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    });
    it.each([
      ['America/Los_Angeles', Date.UTC(2026, 11, 11, 4)],
      ['Asia/Tokyo', Date.UTC(2026, 11, 9, 20)],
    ])('%s: is the server\'s local day the post was found, not the UTC one', async (zone, at) => {
      process.env.TZ = zone;
      const { s, A } = await system85();
      const url = link();
      post(A, url, { createdAt: new Date(at) });
      const B = await add(s, url);
      expect(matchOutput(lastMatch(B))!.reason).toBe('Research found this post on 2026-12-10');
    });
  });

  for (const sameTitle of [false, true]) it(`I3: a later add of a live known post is flagged by its match run with no AI call (same title: ${sameTitle})`, async () => {
    const { s, A } = await system85(sameTitle);
    const url = link();
    post(A, url);
    const B = await add(s, url);
    expect(jobOf(B).duplicateOf).toBe(A);
    const m = lastMatch(B);
    expect([m.state, m.model, m.id > runsOf(B, 'read')[0].id]).toEqual(['done', null, true]);
    expect(matchOutput(m)).toEqual({ looks: [expect.objectContaining({ id: A, via: 'post', verdict: 'same' })], copyOf: A, checked: [A], failed: false, confidence: 82, reason: expect.stringMatching(/^Research found this post on \d{4}-\d\d-\d\d$/), knownPost: { foundAt: expect.any(String) } });
    expect(matchOutput(m)!.knownPost!.foundAt).toBe(db().select().from(jobPosts).get()!.createdAt.toISOString());
    expect(judgeCalls).toBe(0);
    expect(s.svc.detail(B).matchConfidence).toBe(82);
  });

  it('I20: the known-post result has no model key, and a probe that is one keeps probe mode', async () => {
    const { s, A } = await system85();
    const url = link();
    post(A, url);
    const B = await add(s, url);
    const res = await realMatch()(lastMatch(B), { signal: new AbortController().signal });
    expect((res.output as MatchPass).looks.map((l) => l.via)).toEqual(['post']);
    expect('model' in res).toBe(false);
    s.pipe.pauseAi('ai_auth', 'out');
    s.pipe.enqueue(B, 'match');
    s.pipe.resumeAi();
    await flush();
    expect([lastMatch(B).state, matchOutput(lastMatch(B))?.knownPost !== undefined]).toEqual(['done', true]);
    expect((s.pipe as unknown as { probe: unknown }).probe).toBe('waiting');
  });

  /** A owns the post; B is the added link's job and D another same-company job the judge would be asked about. Handler called directly. */
  async function arm(change: (ids: { A: number; B: number; D: number; url: string }) => void, o: { stored?: Partial<typeof jobPosts.$inferInsert>; postUrl?: string; bUrl?: string } = {}) {
    const job = (url: string, title: string) => {
      const id = db().insert(jobs).values({ url, urlKey: keyOf(url), status: 'ingested', statusChangedAt: new Date(), createdAt: new Date() }).returning().get().id;
      row(id, 'read', 'done', JSON.stringify({ ...(OUT.read as object), positionTitle: title }));
      return id;
    };
    const url = o.bUrl ?? link();
    const A = job(o.postUrl ?? link(), 'Eng A');
    const D = job(link(), 'Eng D');
    const B = job(url, 'Eng B');
    post(A, url, o.stored);
    change({ A, B, D, url });
    row(B, 'match', 'running');
    const res = await realMatch()(lastMatch(B), { signal: new AbortController().signal });
    return { res, output: res.output as MatchPass, A, D };
  }
  const flag = (id: number, set: Partial<typeof jobs.$inferInsert>) => db().update(jobs).set(set).where(eq(jobs.id, id)).run();

  it('control: the same arrangement unchanged is answered with no judge call', async () => {
    const { output, A } = await arm(() => undefined);
    expect([output.looks[0], output.looks.length, judgeCalls]).toMatchObject([{ id: A, via: 'post', verdict: 'same' }, 2, 1]); // only D is judged
  });
  it.each([
    ['I4: a removed row', () => arm(() => undefined, { stored: { removedAt: new Date(), removedBy: 'person' } })],
    ['I4: a closed owner', () => arm(({ A }) => {
      flag(A, { status: 'done', outcome: 'Abandoned' });
      db().insert(statusEvents).values({ jobId: A, fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', closedJson: '{}', at: new Date() }).run();
    })],
    ['I4: another posting on the same job board', () => arm(() => undefined, { postUrl: 'https://boards.greenhouse.io/acme/jobs/111', bUrl: 'https://boards.greenhouse.io/acme/jobs/222' })],
    ['a job added before research stored the post', () => arm(() => undefined, { stored: { createdAt: new Date(Date.now() + 60_000) } })],
    ['a pair the person dismissed', () => arm(({ A, B }) => flag(B, { notDuplicates: [A] }))],
  ] as const)('%s falls through to the judge and is no known post', async (_l, run) => {
    const { output } = await run();
    expect(output.looks.filter((l) => l.via === 'post' || l.verdict === 'same')).toEqual([]);
    expect(judgeCalls).toBeGreaterThan(0);
  });
  it('a copy already flagged against another job: the known post first, then that job judged', async () => {
    const { output, A, D } = await arm(({ B, D }) => flag(B, { duplicateOf: D }));
    expect([output.looks.map((l) => [l.id, l.via]), output.checked, judgeCalls]).toEqual([[[A, 'post'], [D, 'ai']], [A, D], 1]);
  });
  it('a copy already flagged against the owner is answered as a known post', async () => {
    const { output, A } = await arm(({ A, B }) => flag(B, { duplicateOf: A }));
    expect([output.looks[0], judgeCalls]).toMatchObject([{ id: A, via: 'post' }, 1]);
  });

  it('I8: a link that is already a job is reported as in the app, not created, even when it is also a known post', async () => {
    const { s, A } = await system85();
    const [B] = mkJobs(s.svc, 1);
    await flush();
    post(A, jobOf(B).url);
    const r = s.svc.create([jobOf(B).url], false);
    expect([r.duplicates.map((d) => d.id), r.created]).toEqual([[B], []]);
  });

  it('auto-move: confidence 82 with the line at 85 waits in To decide', async () => {
    const { s, A } = await system85(false, undefined, 85);
    const url = link();
    post(A, url);
    const B = await add(s, url);
    expect([jobOf(B).duplicateOf, jobOf(B).status, s.svc.detail(B).matchConfidence, s.svc.list().duplicates]).toEqual([A, 'initialized', 82, undefined]);
  });
  it('I15: confidence 85 with the line at 85 adds its link to that job and lists it; Not the same job brings it back and Undo restores', async () => {
    const { s, A } = await system85(false, undefined, 85);
    const url = link();
    post(A, url, { confidence: 85 });
    const B = await add(s, url);
    const move = movedCopy(db(), B)!;
    expect([jobOf(B).status, s.svc.list().folded]).toMatchObject(['done', [{ jobId: B, into: { id: A }, confidence: 85, waiting: true }]]);
    s.svc.dupAnswer(B, false, move.eventId); // no flush: Undo is refused once the carried-on chain reaches the Inbox
    expect([jobOf(B).duplicateOf, jobOf(B).notDuplicates, jobOf(B).status, s.svc.list().duplicates]).toEqual([null, [A], 'initialized', undefined]);
    s.svc.undoDupAnswer(B, move.eventId);
    expect([jobOf(B).duplicateOf, jobOf(B).status, jobOf(B).notDuplicates]).toEqual([A, 'done', null]);
  });

  const postRow = (owner: number, url: string) => {
    const p = db().select().from(jobPosts).where(and(eq(jobPosts.jobId, owner), eq(jobPosts.urlKey, keyOf(url)))).get();
    return p && { removed: p.removedAt ? 1 : 0, by: p.removedBy };
  };
  const live = { removed: 0, by: null };
  const answered = { removed: 1, by: 'answer' };
  /** B, a later add of A's post (confidence 82), waiting in To decide; A has a second post, and another job a row with B's link. */
  async function waiting() {
    const { s, A } = await system85();
    const [url, second] = [link(), link()];
    const [D] = mkJobs(s.svc, 1);
    await flush();
    post(A, url);
    post(A, second);
    post(D, url, { removedAt: null, createdAt: new Date(Date.now() + 60_000) });
    const B = await add(s, url);
    expect([jobOf(B).duplicateOf, jobOf(B).status]).toEqual([A, 'initialized']);
    return { s, A, B, D, url, second };
  }

  it('I15: a known-post copy reads matchedBy post with its confidence and found date in To decide, and no raw reason', async () => {
    const { s, B } = await waiting();
    const at = db().select().from(jobPosts).all()[0].createdAt.toISOString();
    const d = s.svc.detail(B);
    expect([d.matchedBy, d.matchConfidence, d.knownPostAt, d.matchReason]).toEqual(['post', 82, at, undefined]);
  });
  it("I15: auto-moved, it is the app's move in Filtered; Different job brings it back and removes the post; Undo restores both", async () => {
    const { s, A } = await system85(false, undefined, 80);
    const url = link();
    post(A, url);
    const B = await add(s, url);
    const move = movedCopy(db(), B)!;
    expect([jobOf(B).status, s.svc.list().folded]).toMatchObject(['done', [{ jobId: B, into: { id: A }, confidence: 82, waiting: true }]]);
    // B's history words this move as a post, not as the AI's.
    expect(s.svc['jobRef'](s.svc['job'](B))!.history).toMatchObject([{ kind: 'done', byAi: true, byPost: true }]);
    s.svc.dupAnswer(B, false, move.eventId);
    expect([jobOf(B).duplicateOf, jobOf(B).status, postRow(A, url)]).toEqual([null, 'initialized', answered]);
    s.svc.undoDupAnswer(B, move.eventId);
    expect([jobOf(B).duplicateOf, jobOf(B).status, postRow(A, url)]).toEqual([A, 'done', live]);
  });
  it("I11: Not the same job removes only the owner's row of that link as the answer; Undo clears it", async () => {
    const { s, A, B, D, url, second } = await waiting();
    s.svc.notDuplicate(B, [A]);
    expect([postRow(A, url), postRow(A, second), postRow(D, url)]).toEqual([answered, live, live]);
    s.svc.undoNotDuplicate(B, [A]);
    expect([jobOf(B).duplicateOf, postRow(A, url)]).toEqual([A, live]);
  });
  it('I11: a row the person removed first stays removed by the person after the answer and its Undo', async () => {
    const { s, A, B, url } = await waiting();
    writePostRemoved(db(), A, keyOf(url), true, new Date());
    s.svc.notDuplicate(B, [A]);
    s.svc.undoNotDuplicate(B, [A]);
    expect(postRow(A, url)).toEqual({ removed: 1, by: 'person' });
  });
  it("I11: a person's removal is left alone through a moved copy's answer and its Undo", async () => {
    const { s, A } = await system85(false, undefined, 80);
    const url = link();
    post(A, url);
    const B = await add(s, url);
    const move = movedCopy(db(), B)!;
    writePostRemoved(db(), A, keyOf(url), true, new Date());
    s.svc.dupAnswer(B, false, move.eventId);
    s.svc.undoDupAnswer(B, move.eventId);
    expect(postRow(A, url)).toEqual({ removed: 1, by: 'person' });
  });
  it("I11: Same job on a moved copy and its Undo leave a person's removal in place", async () => {
    const { s, A } = await system85(false, undefined, 80);
    const url = link();
    post(A, url);
    const B = await add(s, url);
    const move = movedCopy(db(), B)!;
    s.svc.setPostRemoved(A, keyOf(url), true); // Same job takes no post off, so the row is still the person's at the Undo
    const removed = db().select().from(jobPosts).get()!;
    s.svc.dupAnswer(B, true, move.eventId);
    s.svc.undoDupAnswer(B, move.eventId);
    expect([jobOf(B).status, db().select().from(jobPosts).all()]).toEqual(['done', [removed]]);
    expect([removed.removedBy, removed.removedAt]).toEqual(['person', expect.any(Date)]);
  });
  it('I11: with no row, the answer and its Undo write nothing and do not fail', async () => {
    const { s, A, B } = await waiting();
    db().delete(jobPosts).run();
    s.svc.notDuplicate(B, [A]);
    s.svc.undoNotDuplicate(B, [A]);
    expect([jobOf(B).duplicateOf, db().select().from(jobPosts).all()]).toEqual([A, []]);
  });
  it('a copy flagged some other way, put in Done by the person: its link is no known-post look, so the post stays (backlog 200)', async () => {
    const { s, A } = await system85();
    const [B] = mkJobs(s.svc, 1);
    await flush();
    post(A, jobOf(B).url);
    db().update(jobs).set({ duplicateOf: A, status: 'done', outcome: 'Abandoned' }).where(eq(jobs.id, B)).run();
    s.svc.notDuplicate(B);
    expect([jobOf(B).duplicateOf, jobOf(B).status, postRow(A, jobOf(B).url)]).toEqual([null, 'done', live]);
  });
  it('I9: after Not the same job, a re-read of the copy is not flagged as a known post even if the row was restored', async () => {
    const { s, A, B, url } = await waiting();
    s.svc.notDuplicate(B, [A]);
    await flush();
    clearAnswerRemoved(db(), A, keyOf(url));
    const before = judgeCalls;
    s.pipe.enqueue(B, 'read');
    await flush();
    expect([jobOf(B).duplicateOf, postRow(A, url), matchOutput(lastMatch(B))?.knownPost]).toEqual([null, live, undefined]);
    expect(judgeCalls).toBeGreaterThan(before);
  });
});
