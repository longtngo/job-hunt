import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cursorLeaks, mkRoots } from './test/fixture';
import { alive, slowRg } from './test/slow-rg';
import { listIn, openRoots, readIn, searchIn } from './roots';
import type { Root } from './args';
import { decodeCursor, encodeCursor } from './cursor';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// passthrough to the real runRg that can force a tiny timeout
const spy = vi.hoisted(() => ({ timeoutMs: undefined as number | undefined, only: undefined as string | undefined, delayMs: 0, inflight: 0, max: 0, roots: new Set<string>() }));
vi.mock('./rg', async (orig) => {
  const real = await orig<typeof import('./rg')>();
  return { ...real, runRg: async (root: string, args: string[], o: any) => {
    spy.max = Math.max(spy.max, ++spy.inflight); spy.roots.add(root);
    try { if (spy.delayMs) await new Promise((r) => setTimeout(r, spy.delayMs)); return await real.runRg(root, args, { ...o, timeoutMs: spy.only === undefined || spy.only === root ? spy.timeoutMs ?? o.timeoutMs : o.timeoutMs }); } finally { spy.inflight--; }
  } };
});

const err = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error) => e.message);
let fx: Awaited<ReturnType<typeof mkRoots>>;
beforeAll(async () => {
  fx = await mkRoots([
    ['reports', { 'scrivener/r.md': 'needle reports', 'pub/p.md': 'needle', 'atlas/a.md': 'x' }],
    ['cents', { 'scrivener/c.md': 'needle cents-secret', 'pub/q.md': 'needle' }],
    ['empty', {}],
  ]);
});
afterAll(() => fx.cleanup());

describe('openRoots', () => {
  it('keeps a root only when include names a folder in it, or is all', () => {
    expect(openRoots(fx.roots, ['reports/pub']).map((r) => r.name)).toEqual(['reports']);
    expect(openRoots(fx.roots, 'all').map((r) => r.name)).toEqual(['reports', 'cents', 'empty']);
    expect(openRoots(fx.roots, ['reportsX/pub'])).toEqual([]); // a prefix of a name is not the name
  });
});

describe('the split-site error', () => {
  it('I1/I2: the split-site error names the open roots and the form', async () => {
    const inc = ['reports/pub', 'cents/pub'];
    const msg = await err(listIn(openRoots(fx.roots, inc), inc, 'nosuch'));
    expect(msg).toMatch(/^not found/);
    expect(msg).toContain('reports, cents');
    expect(msg).toContain('reports/<folder>');
  });
  it('I5: with no open root the error is sane, not "undefined"', async () => {
    expect(await err(listIn([], 'all', 'x'))).toBe('not found: no context folder is open');
  });
});

describe('root names that share a prefix or a length', () => {
  it.each(['reportsx/pub/p.md', 'reportsx/../reports/pub/p.md', 'unknown/pub/p.md', 'pub/p.md'])('I1d/I2a: read %s is not found', async (p) => {
    const inc = ['reports/pub', 'cents/pub'];
    expect(await err(readIn(openRoots(fx.roots, inc), inc, p))).toMatch(/^not found/);
  });
  it.each(['reportsx/pub', 'reportsx/../reports/pub', 'unknown/pub', 'unknown', 'pub'])('I1d/I2a: list %s is not found', async (p) => {
    const inc = ['reports/pub', 'cents/pub'];
    expect(await err(listIn(openRoots(fx.roots, inc), inc, p))).toMatch(/^not found/);
  });
  it('I1c: two equal-length roots ticked differently each show only their own folders (list, read, search)', async () => {
    const two = await mkRoots([['aaaa', { 'x/1.md': 'needle', 'y/2.md': 'needle' }], ['bbbb', { 'x/3.md': 'needle', 'y/4.md': 'needle' }]]);
    try {
      const inc = ['aaaa/x', 'bbbb/y'];
      const open = openRoots(two.roots, inc);
      expect((await listIn(open, inc, 'aaaa')).entries.map((e) => e.name)).toEqual(['x']);
      expect((await listIn(open, inc, 'bbbb')).entries.map((e) => e.name)).toEqual(['y']);
      expect(await err(readIn(open, inc, 'aaaa/y/2.md'))).toBe('not found');
      expect(await err(readIn(open, inc, 'bbbb/x/3.md'))).toBe('not found');
      expect((await listIn(open, inc)).entries).toEqual([{ kind: 'folder', name: 'bbbb', files: 1 }, { kind: 'folder', name: 'aaaa', files: 1 }]);
      expect((await searchIn(open, inc, 'needle')).matches.map((m) => m.path).sort()).toEqual(['aaaa/x/1.md', 'bbbb/y/4.md']);
    } finally { await two.cleanup(); }
  });
});

describe('listIn', () => {
  it('top level: one folder per open root with visible files, descending, file counts, no cursor', async () => {
    const open = openRoots(fx.roots, 'all');
    expect(await listIn(open, 'all')).toEqual({ entries: [{ kind: 'folder', name: 'reports', files: 3 }, { kind: 'folder', name: 'cents', files: 2 }], next: null });
    expect(await err(listIn(open, 'all', '', 'x'))).toBe('bad cursor');
  });
  it('I1: scrivener in both roots, ticked in one: the other is never listed', async () => {
    const inc = ['reports/scrivener', 'cents/pub'];
    const open = openRoots(fx.roots, inc);
    expect((await listIn(open, inc, 'cents')).entries.map((e) => e.name)).toEqual(['pub']);
    expect(await err(listIn(open, inc, 'cents/scrivener'))).toBe('not found');
    expect((await listIn(open, inc, 'reports')).entries.map((e) => e.name)).toEqual(['scrivener']);
  });
  it('I1: a closed root is refused exactly like an unknown name', async () => {
    const inc = ['reports/pub'];
    const open = openRoots(fx.roots, inc);
    expect((await listIn(open, inc)).entries.map((e) => e.name)).toEqual(['reports']);
    expect(await err(listIn(open, inc, 'cents'))).toBe(await err(listIn(open, inc, 'nosuch')));
    expect(await err(listIn(open, inc, 'cents/pub'))).toMatch(/^not found/);
  });
  it('an empty root lists no entries, not an error', async () => {
    expect(await listIn(openRoots(fx.roots, 'all'), 'all', 'empty')).toEqual({ entries: [], next: null });
  });
});

describe('readIn', () => {
  const inc = ['reports/pub', 'cents/pub'];
  it('I2: reads through the prefix and returns the prefixed path', async () => {
    const r = await readIn(openRoots(fx.roots, inc), inc, 'cents/pub/q.md');
    expect(r).toMatchObject({ path: 'cents/pub/q.md', text: 'needle' });
  });
  it.each(['unknown/a.md', 'reports', 'reports/', 'reports//pub/p.md', 'reports/../cents/pub/q.md', 'cents/scrivener/c.md', '/reports/pub/p.md'])('I2: %s is not found', async (p) => {
    expect(await err(readIn(openRoots(fx.roots, inc), inc, p))).toMatch(/^not found/);
  });
});

const many = (n: number, dir: string, p: string) => Object.fromEntries([...Array(n)].map((_, i) => [`${dir}/${p}${String(i).padStart(2, '0')}.md`, 'needle']));
async function pages(roots: Root[], inc: string[]) {
  const out: string[][] = []; let cur: string | undefined;
  do { const p = await searchIn(roots, inc, 'needle', cur); out.push(p.matches.map((m) => m.path)); cur = p.next ?? undefined; } while (cur && out.length < 20);
  return out;
}

describe('searchIn', () => {
  let big: Awaited<ReturnType<typeof mkRoots>>;
  beforeAll(async () => { big = await mkRoots([['zzz', many(45, 'scrivener', 'a')], ['bbb', many(7, 'pub', 'p')]]); });
  afterAll(() => big.cleanup());

  it('I11: the first page holds every open root with matches though the first root alone has > 30', async () => {
    const [first] = await pages(big.roots, ['zzz/scrivener', 'bbb/pub']);
    expect(first!.filter((p) => p.startsWith('zzz/')).length).toBe(15);
    expect(first!.filter((p) => p.startsWith('bbb/')).length).toBe(7);
  });
  it('I5: pages are complete and never repeat, roots named like prototype keys included', async () => {
    for (const [n1, n2] of [['constructor', '__proto__'], ['__proto__', 'toString'], ['hasOwnProperty', 'valueOf']] as const) {
      const fx2 = await mkRoots([[n1, many(45, 'scrivener', 'a')], [n2, many(7, 'pub', 'p')]]);
      try {
        const seen = (await pages(fx2.roots, [`${n1}/scrivener`, `${n2}/pub`])).flat();
        expect(seen.length).toBe(52);
        expect(new Set(seen).size).toBe(52);
      } finally { await fx2.cleanup(); }
    }
  });
  it('F1: a page is about 30 matches in all, shared by the active roots; paging yields every match once', async () => {
    const spec: [string, Record<string, string>][] = [...Array(10)].map((_, i) => [`r${i}`, many(4 + i, 'f', 'm')]);
    const ten = await mkRoots(spec);
    const total = spec.reduce((n, [, f]) => n + Object.keys(f).length, 0);
    try {
      const inc = ten.roots.map((r) => `${r.name}/f`);
      const ps = await pages(ten.roots, inc);
      expect(ps.length).toBeGreaterThanOrEqual(3);
      expect(ps[0]!.length).toBeLessThanOrEqual(40);
      expect(new Set(ps[0]!.map((p) => p.split('/')[0])).size).toBe(10);
      const seen = ps.flat();
      expect(seen.length).toBe(total);
      expect(new Set(seen).size).toBe(total);
    } finally { await ten.cleanup(); }
  });
  it('F1: one root still gets 30 per page', async () => {
    const one = await mkRoots([['solo', many(65, 'f', 'm')]]);
    try { expect((await pages(one.roots, ['solo/f'])).map((p) => p.length)).toEqual([30, 30, 5]); } finally { await one.cleanup(); }
  });
  it('R3-1: a 10-root cursor unseals (server unseal, in-process) to [name, {p,l} | null] pairs: raw positions, no sealed string inside', async () => {
    const dir = 'd'.repeat(130);
    const f = await mkRoots([...Array(10)].map((_, i) => [`r${i}`, many(40, dir, 'm')] as [string, Record<string, string>]));
    try {
      const next = (await searchIn(f.roots, f.roots.map((r) => `${r.name}/${dir}`), 'needle')).next!;
      const v = decodeCursor<any>(next, (o) => o);
      expect(Array.isArray(v) && v.length).toBe(10);
      for (const pair of v) {
        expect(Array.isArray(pair) && pair.length).toBe(2);
        expect(typeof pair[0]).toBe('string');
        const pos = pair[1];
        expect(pos === null || (typeof pos === 'object' && Object.keys(pos).sort().join() === 'l,p' && typeof pos.p === 'string' && Number.isInteger(pos.l))).toBe(true);
        if (pos !== null) expect(pos.p).toMatch(new RegExp(`^${dir}/m\\d\\d\\.md$`)); // a raw path, not a sealed cursor
      }
    } finally { await f.cleanup(); }
  });
  it('R2-1: a cursor whose inner position has a bad shape is a bad cursor', async () => {
    const open = openRoots(big.roots, ['zzz/scrivener', 'bbb/pub']);
    for (const pos of ['x', 5, {}, { p: 5, l: 1 }, { p: 'a.md', l: 1.5 }, { p: 'a.md' }, []])
      expect(await err(searchIn(open, ['zzz/scrivener', 'bbb/pub'], 'needle', encodeCursor([['zzz', pos], ['bbb', null]])))).toBe('bad cursor');
  });
  it('R2-2: page sizes follow ceil(30 / roots still active): roots of 65 and 7 matches page 22, 30, 20', async () => {
    const f = await mkRoots([['zzz', many(65, 'f', 'm')], ['bbb', many(7, 'f', 'm')]]);
    try { expect((await pages(f.roots, ['zzz/f', 'bbb/f'])).map((p) => p.length)).toEqual([22, 30, 20]); } finally { await f.cleanup(); }
  });
  it('R2-2: four roots of 20 matches: the first page is 32 (ceil, not floor)', async () => {
    const f = await mkRoots([...Array(4)].map((_, i) => [`r${i}`, many(20, 'f', 'm')] as [string, Record<string, string>]));
    try { expect((await pages(f.roots, f.roots.map((r) => `${r.name}/f`)))[0]!.length).toBe(32); } finally { await f.cleanup(); }
  });
  it('F2: a root named as a prefix of another does not take its include entries', async () => {
    const two = await mkRoots([['a', { 'b/x.md': 'needle' }], ['ab', { 'b/y.md': 'needle' }]]);
    try {
      const inc = ['ab/b'];
      expect((await searchIn(two.roots, inc, 'needle')).matches.map((m) => m.path)).toEqual(['ab/b/y.md']);
      expect(await err(listIn(two.roots, inc, 'a/b'))).toBe('not found');
      expect((await listIn(two.roots, inc)).entries.map((e) => e.name)).toEqual(['ab']);
    } finally { await two.cleanup(); }
  });
  it('I1: a folder ticked only in another root is never searched', async () => {
    const inc = ['reports/scrivener', 'cents/pub'];
    const all = (await pages(openRoots(fx.roots, inc), inc)).flat();
    expect(all.sort()).toEqual(['cents/pub/q.md', 'reports/scrivener/r.md']);
  });
  it('a cursor naming an unknown root, a missing root, or a non-string value is a bad cursor', async () => {
    const open = openRoots(big.roots, ['zzz/scrivener', 'bbb/pub']);
    for (const state of [[['zzz', null], ['nosuch', null]], [['zzz', null]], [['zzz', 5], ['bbb', null]], { zzz: null, bbb: null }, [['zzz', null], ['zzz', null]], [['zzz', null, 'x'], ['bbb', null]], { length: 2, 0: ['zzz', null], 1: ['bbb', null] }, [{ length: 2, 0: 'zzz', 1: null }, ['bbb', null]]])
      expect(await err(searchIn(open, ['zzz/scrivener', 'bbb/pub'], 'needle', encodeCursor(state)))).toBe('bad cursor');
  });
  it('R3-2: a share that splits one file\'s matches (8 per root, 3 lines per file) still returns every match exactly once', async () => {
    const spec = [...Array(4)].map((_, i) => [`r${i}`, Object.fromEntries([...Array(8)].map((_, j) => [`f/m${String(j).padStart(2, '0')}.md`, 'needle\nneedle\nneedle\n']))] as [string, Record<string, string>]);
    const f = await mkRoots(spec);
    try {
      const inc = f.roots.map((r) => `${r.name}/f`);
      const seen: string[] = []; let cur: string | undefined; let n = 0;
      do { const p = await searchIn(f.roots, inc, 'needle', cur); seen.push(...p.matches.map((m: any) => `${m.path}:${m.line}`)); cur = p.next ?? undefined; } while (cur && ++n < 30);
      expect(seen.length).toBe(4 * 8 * 3);
      expect(new Set(seen).size).toBe(96);
    } finally { await f.cleanup(); }
  });
  it('R3-3: a UTF-16 file rg matches but read refuses, inside a page with a next page: no crash, every readable match once', async () => {
    const f = await mkRoots([['one', many(70, 'f', 'm')]]);
    try {
      for (let i = 0; i < 70; i += 7) await writeFile(join(f.roots[0]!.dir, 'f', `m${String(i).padStart(2, '0')}.md`), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('needle u16\n', 'utf16le')]));
      const seen = (await pages(f.roots, ['one/f'])).flat();
      expect(seen.length).toBe(60);
      expect(new Set(seen).size).toBe(60);
    } finally { await f.cleanup(); }
  });
  it('R3-4: a redacted file name still pages through searchIn (the cursor holds the raw path)', async () => {
    const f = await mkRoots([['one', Object.fromEntries([...Array(31)].map((_, i) => [`DCR-${4000 + i}.md`, 'needle\n']))]]);
    try {
      const seen = (await pages(f.roots, 'all' as any)).flat();
      expect(seen.length).toBe(31);
    } finally { await f.cleanup(); }
  });
  it('R3-5: redacted folder names page through listIn and searchIn, and no cursor carries them', async () => {
    const RAW = ['DCR-60']; // the folder names (a root name is never redacted: parseCliArgs refuses one)
    const f = await mkRoots([
      ['notes', Object.fromEntries([...Array(101)].map((_, i) => [`DCR-${6000 + i}-d${i}/x.md`, 'needle']))],
      ['plain', many(5, 'f', 'm')],
    ]);
    try {
      // listIn inside the redacted root: 101 folders (a list page is 100), so the cursor (the last folder's raw name) is issued once
      const names: string[] = []; const lc: string[] = []; let cur: string | undefined;
      do {
        const p = await listIn(f.roots, 'all', 'notes', cur);
        names.push(...p.entries.map((e) => e.name)); cur = p.next ?? undefined; if (cur) lc.push(cur);
      } while (cur && lc.length < 5);
      expect(lc.length).toBe(1);
      expect(names.length).toBe(101);
      expect(new Set(names)).toEqual(new Set([...Array(101)].map((_, i) => `[hidden]-d${i}`)));
      // searchIn over both roots: the cursor holds [root name, raw position] pairs, 106 matches in all
      const seen: string[] = []; const sc: string[] = [];
      cur = undefined;
      do {
        const p = await searchIn(f.roots, 'all', 'needle', cur);
        seen.push(...p.matches.map((m) => m.path)); cur = p.next ?? undefined; if (cur) sc.push(cur);
      } while (cur && sc.length < 20);
      expect(sc.length).toBeGreaterThan(1);
      expect(seen.length).toBe(106);
      expect(new Set(seen).size).toBe(106);
      expect(seen.filter((x) => x.startsWith('plain/')).length).toBe(5);
      for (const c of [...lc, ...sc]) expect(cursorLeaks(c, RAW)).toEqual([]);
    } finally { await f.cleanup(); }
  });
  it('joins pages in descending root order whatever order the roots arrive in', async () => {
    const [first] = await pages([...big.roots].reverse(), ['zzz/scrivener', 'bbb/pub']);
    expect(first![0]!.startsWith('zzz/')).toBe(true);
    expect(first!.at(-1)!.startsWith('bbb/')).toBe(true);
  });
  it('I11: the open roots are searched concurrently: both rg runs are in flight at once', async () => {
    const inc = ['zzz/scrivener', 'bbb/pub'];
    Object.assign(spy, { delayMs: 150, inflight: 0, max: 0, roots: new Set() });
    try {
      await searchIn(big.roots, inc, 'needle');
      expect(spy.roots.size).toBe(2);
      expect(spy.max).toBeGreaterThanOrEqual(2);
    } finally { spy.delayMs = 0; }
  });
  it('timedOut is true when any root search is cut off, and false otherwise', async () => {
    const inc = ['zzz/scrivener', 'bbb/pub'];
    expect((await searchIn(big.roots, inc, 'needle')).timedOut).toBe(false);
    const slow = await slowRg(); // a stand-in rg that sleeps 60 s: only the timer can end it
    spy.timeoutMs = 200;
    let pids: number[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const p = searchIn(big.roots, inc, 'needle');
      await slow.ready(2);
      vi.advanceTimersByTime(200);
      expect((await p).timedOut).toBe(true);
    } finally { vi.useRealTimers(); spy.timeoutMs = undefined; pids = await slow.done(); }
    expect(pids.length).toBe(2);
    expect(pids.some(alive)).toBe(false);
  });
  it('F2: timedOut stays true when only the first root times out and a later one does not', async () => {
    const inc = ['zzz/scrivener', 'bbb/pub'];
    const zzz = big.roots.find((r) => r.name === 'zzz')!.dir;
    const slow = await slowRg(zzz); // sleeps only in the first root; the other root gets the real rg and finishes
    Object.assign(spy, { timeoutMs: 200, only: zzz });
    let pids: number[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the other root keeps the faked 20 s timer; advancing 200 ms fires only zzz's
    try {
      const p = searchIn(big.roots, inc, 'needle');
      await slow.ready();
      vi.advanceTimersByTime(200);
      expect((await p).timedOut).toBe(true);
    } finally { vi.useRealTimers(); Object.assign(spy, { timeoutMs: undefined, only: undefined }); pids = await slow.done(); }
    expect(pids.length).toBe(1);
    expect(pids.some(alive)).toBe(false);
  });
});
