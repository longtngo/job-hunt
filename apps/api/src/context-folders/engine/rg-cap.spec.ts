import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { MAX_RG, runRg, rg } from './rg';
import { mkTree } from './test/fixture';
import { alive, slowRg } from './test/slow-rg';

const killAll = async (slow: Awaited<ReturnType<typeof slowRg>>) => { for (const p of await slow.done()) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } };

it('at most MAX_RG rg children are alive at once, and every queued call still completes', async () => {
  const t = await mkTree({ 'a.md': 'x\n' });
  const slow = await slowRg();
  const N = MAX_RG * 3 + 1;
  const runs = Array.from({ length: N }, () => runRg(t.root, ['-F', '--', 'x'], { onLine: () => true }));
  let done = 0;
  runs.forEach((p) => p.then(() => done++));
  const killed = new Set<number>();
  for (let round = 0; done < N; round++) {
    expect(round).toBeLessThan(N); // each round ends at least one run
    await slow.ready(Math.min(killed.size + 1, N));
    await sleep(100); // a leaking cap would start more stand-ins in this time
    const onPath = rg.path;
    const all = await slow.done(); // restores rg, so put the stand-in back for the next queued runs
    rg.path = onPath;
    const running = all.filter((p) => !killed.has(p));
    expect(running.length).toBeLessThanOrEqual(MAX_RG);
    expect(running.filter(alive).length).toBeLessThanOrEqual(MAX_RG);
    for (const p of running) { killed.add(p); process.kill(p, 'SIGKILL'); }
    await sleep(50);
  }
  expect((await Promise.all(runs)).length).toBe(N);
  expect(killed.size).toBe(N);
  await killAll(slow);
  await t.cleanup();
});

it('the timeout counts only running time: a queued run is not timed out while it waits', async () => {
  const t = await mkTree({ 'a.md': 'x\n' });
  const slow = await slowRg();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const runs = Array.from({ length: MAX_RG + 1 }, () => runRg(t.root, ['-F', '--', 'x'], { onLine: () => true, timeoutMs: 200 }));
    await slow.ready(MAX_RG);
    vi.advanceTimersByTime(200); // the running ones time out; the queued one has not started
    const first = await Promise.all(runs.slice(0, MAX_RG));
    expect(first.every((r) => r.timedOut)).toBe(true);
    await slow.ready(MAX_RG + 1); // the queued one starts only now
    let settled = false;
    runs[MAX_RG]!.then(() => (settled = true));
    await sleep(20);
    expect(settled).toBe(false); // its own 200 ms has not passed
    vi.advanceTimersByTime(200);
    const last = await runs[MAX_RG]!;
    expect(last.timedOut).toBe(true);
  } finally { vi.useRealTimers(); }
  const pids = await slow.done();
  expect(pids.length).toBe(MAX_RG + 1);
  expect(pids.some(alive)).toBe(false);
  await t.cleanup();
});

it('a run that throws or fails to spawn frees its slot: later runs still go', async () => {
  const t = await mkTree({ 'a.md': 'needle\n' });
  const bad = Array.from({ length: MAX_RG * 2 }, (_, i) => (i % 2 ? runRg('/nonexistent-rmcp-dir', ['-F', '--', 'x'], {}) : runRg(t.root, ['--', 'x\0y'], {})));
  const res = await Promise.allSettled(bad);
  expect(res.every((r) => r.status === 'rejected')).toBe(true);
  const lines: string[] = [];
  await runRg(t.root, ['-F', '--', 'needle'], { onLine: (l) => void lines.push(l.toString()) });
  expect(lines.length).toBe(1);
  await t.cleanup();
});

it('a --files run (list, read) starts before the queued searches, and searches still start in order', async () => {
  const t = await mkTree({ 'a.md': 'x\n' });
  const slow = await slowRg();
  const search = (i: number) => runRg(t.root, ['-F', '--', `q${i}`], { onLine: () => true });
  const runs = [...Array.from({ length: MAX_RG }, (_, i) => search(i))];
  await slow.ready(MAX_RG);
  runs.push(...Array.from({ length: 20 }, (_, i) => search(MAX_RG + i)), runRg(t.root, ['--files', '--null'], { front: true }), runRg(t.root, ['--files', '--null'], { front: true }));
  await sleep(50);
  const killed = new Set<number>();
  const step = async (n: number) => { // end one run, so one starts: two at once would log in any order; wait for n starts in all
    const onPath = rg.path;
    const all = await slow.done(); // restores rg: put the stand-in back for the queued runs
    rg.path = onPath;
    const p = all.find((x) => !killed.has(x))!;
    killed.add(p);
    process.kill(p, 'SIGKILL');
    await slow.ready(n);
  };
  await step(MAX_RG + 1);
  await step(MAX_RG + 2);
  await step(MAX_RG + 3);
  const starts = await slow.args();
  expect(starts.slice(MAX_RG, MAX_RG + 3).map((a) => a.includes('--files'))).toEqual([true, true, false]);
  expect(starts[MAX_RG + 2]).toContain('q4'); // the first queued search comes next, in order
  let settled = 0;
  const all = runs.map((p) => p.then(() => settled++));
  for (let i = 0; settled < runs.length; i++) { // kill every stand-in as it starts, until every queued run has gone through
    expect(i).toBeLessThan(200);
    const onPath = rg.path;
    for (const p of await slow.done()) if (!killed.has(p)) { killed.add(p); process.kill(p, 'SIGKILL'); }
    rg.path = onPath;
    await sleep(10);
  }
  await Promise.all(all);
  await t.cleanup();
});

it('a search whose query is the text --files does not jump the queue: only front: true does', async () => {
  const t = await mkTree({ 'a.md': 'x\n' });
  const slow = await slowRg();
  const run = (q: string) => runRg(t.root, ['-F', '--', q], { onLine: () => true });
  const runs = Array.from({ length: MAX_RG }, (_, i) => run(`q${i}`));
  await slow.ready(MAX_RG);
  runs.push(run('first'), run('--files'));
  await sleep(50);
  const killed = new Set<number>();
  const onPath = rg.path;
  const [one] = await slow.done(); // end one run, so one starts: two at once would log in any order
  rg.path = onPath;
  killed.add(one!);
  process.kill(one!, 'SIGKILL');
  await slow.ready(MAX_RG + 1);
  const starts = await slow.args();
  expect(starts[MAX_RG]).toContain('first'); // the --files-text query waits behind it
  for (let i = 0; i < 200 && runs.length; i++) { // let the rest through
    for (const p of await slow.done()) if (!killed.has(p)) { killed.add(p); process.kill(p, 'SIGKILL'); }
    rg.path = onPath;
    if (killed.size >= MAX_RG + 2) break;
    await sleep(10);
  }
  await Promise.all(runs);
  await t.cleanup();
});

const manyLines = (n: number) => ({ 'a.md': 'x\n'.repeat(n) });

it('the deadline stops handing lines to onLine: a slow onLine settles near the timeout, not after every buffered line', async () => {
  const t = await mkTree(manyLines(200));
  let calls = 0;
  const t0 = Date.now();
  const r = await runRg(t.root, ['-F', '--', 'x'], { onLine: async () => { calls++; await sleep(50); }, timeoutMs: 300 });
  const took = Date.now() - t0;
  expect(r.timedOut).toBe(true);
  expect(took).toBeLessThan(300 + 50 + 250); // timeout + one line + scheduling slack; unfixed: 200 x 50 ms
  expect(calls).toBeLessThanOrEqual(8);
  await sleep(150);
  expect(calls).toBeLessThanOrEqual(8); // nothing is handed over after the deadline
  await t.cleanup();
});

it('an onLine that never settles still resolves at the deadline and frees its slot', async () => {
  const t = await mkTree(manyLines(5));
  const hung = Array.from({ length: MAX_RG }, () => runRg(t.root, ['-F', '--', 'x'], { onLine: () => new Promise<void>(() => undefined), timeoutMs: 200 }));
  const rs = await Promise.race([Promise.all(hung), sleep(2000).then(() => 'hung' as const)]);
  expect(rs).not.toBe('hung');
  expect((rs as { timedOut: boolean }[]).every((r) => r.timedOut)).toBe(true);
  const lines: string[] = [];
  const next = await Promise.race([runRg(t.root, ['-F', '--', 'x'], { onLine: (l) => void lines.push(l.toString()) }), sleep(2000).then(() => 'hung' as const)]);
  expect(next).not.toBe('hung');
  expect(lines.length).toBe(5);
  await t.cleanup();
});

it('a hung onLine while rg is still running: the deadline kills rg and the run resolves', async () => {
  const t = await mkTree({ 'a.md': 'x\n' });
  const slow = await slowRg(undefined, 'x');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the deadline passes only once the line is held, however slowly the stand-in starts
  try {
    let held!: () => void;
    const holding = new Promise<void>((go) => (held = go));
    const run = runRg(t.root, ['-F', '--', 'x'], { onLine: () => { held(); return new Promise<void>(() => undefined); }, timeoutMs: 200 });
    await holding;
    await slow.ready();
    vi.advanceTimersByTime(200);
    expect(await Promise.race([run, sleep(2000).then(() => 'hung' as const)])).toMatchObject({ timedOut: true });
  } finally { vi.useRealTimers(); }
  const pids = await slow.done();
  expect(pids.length).toBe(1);
  expect(pids.some(alive)).toBe(false);
  await t.cleanup();
});
