import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { mkRoots } from './test/fixture';
import { alive, slowRg } from './test/slow-rg';
import { rg } from './rg';
import { searchIn } from './roots';

// A call's budget (the 20 s in production) is injected as 1 s so the tests do not wait; rg stand-ins sleep 60 s.
const BUDGET = 1000;
const spec = (names: string[]): [string, Record<string, string>][] => names.map((n) => [n, { 'pub/a.md': `needle ${n}` }]);
let five: Awaited<ReturnType<typeof mkRoots>>;
beforeAll(async () => { five = await mkRoots(spec(['r1', 'r2', 'r3', 'r4', 'r5'])); });
afterAll(() => five.cleanup());

it('5 roots, every rg past the deadline: one call returns near the budget (not 2x) with timedOut', async () => {
  const slow = await slowRg();
  const t0 = Date.now();
  const r = await searchIn(five.roots, 'all', 'needle', undefined, BUDGET);
  const ms = Date.now() - t0;
  const pids = await slow.done();
  expect(r.timedOut).toBe(true);
  expect(ms).toBeLessThan(BUDGET + 700);
  expect(pids.length).toBe(4); // the fifth root got its slot after the deadline and spawned nothing
  expect(pids.some(alive)).toBe(false);
}, 8000);

it('3 concurrent calls over 2 roots: each returns near the budget', async () => {
  const two = five.roots.slice(0, 2);
  const slow = await slowRg();
  const t0 = Date.now();
  const ms = await Promise.all([0, 1, 2].map(async () => { const r = await searchIn(two, 'all', 'needle', undefined, BUDGET); expect(r.timedOut).toBe(true); return Date.now() - t0; }));
  const pids = await slow.done();
  for (const m of ms) expect(m).toBeLessThan(BUDGET + 700);
  expect(pids.length).toBe(4); // the cap held; the other two runs spawned nothing
  expect(pids.some(alive)).toBe(false);
}, 8000);

it('a root whose rg finishes in time keeps its matches when another root times out', async () => {
  const slow = await slowRg(five.roots[0]!.dir); // sleeps only in r1; r2 gets the real rg
  const t0 = Date.now();
  const r = await searchIn(five.roots.slice(0, 2), 'all', 'needle', undefined, BUDGET);
  await slow.done();
  expect(Date.now() - t0).toBeLessThan(BUDGET + 700);
  expect(r.timedOut).toBe(true);
  expect(r.matches.map((m) => m.path)).toEqual(['r2/pub/a.md']);
  expect(r.next).toBeNull(); // r1 was cut off before keeping anything: its paging ends, signalled by timedOut
}, 8000);

// Six roots, 40 matches each. On page 2 the stand-in rg prints its matches and then hangs in r3-r6, so r1 and r2 queue behind them and get no slot before the deadline.
// A root that spawned nothing must keep its cursor position: paging then returns every match of every root exactly once.
for (const hangPage of [0, 1]) it(`6 roots, rg hangs in r3-r6 on page ${hangPage + 1}: roots that never got a slot keep their position; all 40 matches per root come back once`, async () => {
  const body = Array.from({ length: 40 }, (_, i) => `needle ${i}`).join('\n') + '\n';
  const six = await mkRoots(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((n): [string, Record<string, string>] => [n, { 'pub/a.md': body }]));
  const prev = rg.path;
  const dir = await mkdtemp(join(tmpdir(), 'rmcp-hang-'));
  onTestFinished(async () => { rg.path = prev; await rm(dir, { recursive: true, force: true }); await six.cleanup(); });
  const real = rg.path;
  const flag = join(dir, 'hang');
  await writeFile(join(dir, 'rg'), `#!/bin/sh\ncase "$(basename "$(pwd -P)")" in r3|r4|r5|r6) [ -e '${flag}' ] && { '${real}' "$@"; exec sleep 3; };; esac\nexec '${real}' "$@"\n`);
  await chmod(join(dir, 'rg'), 0o755);
  rg.path = join(dir, 'rg');
  const got = new Map<string, number[]>();
  let cursor: string | undefined;
  let pages = 0;
  do {
    if (pages === hangPage) await writeFile(flag, ''); else await rm(flag, { force: true });
    const r = await searchIn(six.roots, 'all', 'needle', cursor, BUDGET);
    if (pages === hangPage) expect(r.timedOut).toBe(true);
    for (const m of r.matches) { const root = m.path.split('/')[0]!; got.set(root, [...(got.get(root) ?? []), m.line]); }
    cursor = r.next ?? undefined;
    expect(++pages).toBeLessThan(20); // paging ends
  } while (cursor !== undefined);
  for (const n of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) expect(got.get(n), n).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
}, 30000);

// A stand-in rg whose behaviour per root is set by files: `hang` (r1-r4 sleep until killed) and `slow` (r5-r6 sleep for the seconds in the file, then run the real rg).
async function standIn(): Promise<{ set(name: string, on: string | boolean): Promise<void> }> {
  const real = rg.path;
  const dir = await mkdtemp(join(tmpdir(), 'rmcp-fair-'));
  const prev = rg.path;
  onTestFinished(async () => { rg.path = prev; await rm(dir, { recursive: true, force: true }); });
  await writeFile(join(dir, 'rg'), `#!/bin/sh\nn=$(basename "$(pwd -P)")\ncase "$*" in *--json*) ;; *) exec '${real}' "$@";; esac\n[ -e '${dir}/hang' ] && case $n in r1|r2|r3|r4) exec sleep 60;; esac\n[ -e '${dir}/slow' ] && case $n in r5|r6) sleep $(cat '${dir}/slow');; esac\n[ -e '${dir}/all' ] && exec sleep 60\nexec '${real}' "$@"\n`);
  await chmod(join(dir, 'rg'), 0o755);
  rg.path = join(dir, 'rg');
  return { set: async (name, on) => { if (on) await writeFile(join(dir, name), on === true ? '' : on); else await rm(join(dir, name), { force: true }); } };
}
const sixRoots = () => mkRoots(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((n): [string, Record<string, string>] => [n, { 'pub/a.md': Array.from({ length: 40 }, (_, i) => `needle ${i}`).join('\n') + '\n' }]));

// One search holds all 4 slots until its deadline; a second search started `gap` ms later gets a slot with less than half its budget left
// (or its rg is slow), so it must keep its positions: draining it returns every match of its roots exactly once.
for (const [label, gap, slow] of [['t2c: slot arrives 80 ms before its deadline', 80, '0.2'], ['t2b: slot arrives 300 ms before its deadline and its rg is slow', 300, '1.5']] as const) it(label, async () => {
  const six = await sixRoots();
  onTestFinished(() => six.cleanup());
  const sr = await standIn();
  await sr.set('hang', true);
  await sr.set('slow', slow);
  const hog = searchIn(six.roots.slice(0, 4), 'all', 'needle', undefined, BUDGET);
  await new Promise((r) => setTimeout(r, gap));
  const rest = six.roots.slice(4);
  const first = await searchIn(rest, 'all', 'needle', undefined, BUDGET);
  await hog;
  expect(first.timedOut).toBe(true);
  await sr.set('hang', false);
  await sr.set('slow', false);
  const got = new Map<string, number[]>();
  let cursor: string | undefined = first.next ?? undefined;
  for (const m of first.matches) got.set(m.path.split('/')[0]!, [...(got.get(m.path.split('/')[0]!) ?? []), m.line]);
  for (let pages = 0; cursor !== undefined; pages++) {
    expect(pages).toBeLessThan(20);
    const r = await searchIn(rest, 'all', 'needle', cursor, BUDGET);
    for (const m of r.matches) got.set(m.path.split('/')[0]!, [...(got.get(m.path.split('/')[0]!) ?? []), m.line]);
    cursor = r.next ?? undefined;
  }
  for (const n of ['r5', 'r6']) expect(got.get(n), n).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
}, 30000);

// Termination: every rg hangs. Each page's first slot holders start with the full budget, so they are finished (a fair turn); roots that queued keep their
// position and get their turn on the next page. Paging ends within a bounded number of pages (6 roots, 4 slots: 2).
it('every rg hangs: paging still ends within 3 pages', async () => {
  const six = await sixRoots();
  onTestFinished(() => six.cleanup());
  const sr = await standIn();
  await sr.set('all', true);
  let cursor: string | undefined;
  let pages = 0;
  do {
    const r = await searchIn(six.roots, 'all', 'needle', cursor, BUDGET);
    expect(r.timedOut).toBe(true);
    cursor = r.next ?? undefined;
    pages++;
  } while (cursor !== undefined && pages < 10);
  expect(cursor).toBeUndefined();
  expect(pages).toBeLessThanOrEqual(3);
}, 30000);
