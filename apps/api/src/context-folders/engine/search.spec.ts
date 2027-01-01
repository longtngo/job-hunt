import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeCursor } from './cursor';
import { compareRg, search, searchFrom, seen } from './search';
import { read } from './read';
import { searchIn } from './roots';
import { buildFixture, mkRoots, mkTree } from './test/fixture';
import { alive, slowRg } from './test/slow-rg';

// passthrough to the real runRg that counts the lines it was fed and can force a tiny timeout
const spy = vi.hoisted(() => ({ lines: 0, runs: 0, timeoutMs: undefined as number | undefined }));
vi.mock('./rg', async (orig) => {
  const real = await orig<typeof import('./rg')>();
  return { ...real, runRg: (root: string, args: string[], o: any) => (spy.runs++, real).runRg(root, args, { ...o, timeoutMs: spy.timeoutMs ?? o.timeoutMs, onLine: o.onLine && ((l: Buffer) => { spy.lines++; return o.onLine(l); }) }) };
});

let fx: Awaited<ReturnType<typeof buildFixture>>;
beforeAll(async () => { fx = await buildFixture(); });
afterAll(() => fx.cleanup());

const cur = (p: string, l: number) => encodeCursor({ p, l });

async function allPages(root: string, q: string, include: string[] | 'all' = 'all') {
  const out: { path: string; line: number; text: string }[] = [];
  let c: string | undefined;
  for (let i = 0; i < 50; i++) {
    const r = await search(root, include, q, c);
    out.push(...r.matches);
    if (!r.next) return { out, pages: i + 1 };
    c = r.next;
  }
  throw new Error('no end');
}

describe('query validation', () => {
  it.each(['a', 'x'.repeat(201), 'a\nb', 'a\0b', ''])('rejects %j', async (q) => {
    await expect(search(fx.plain, 'all', q)).rejects.toThrow('query must be 2-200 characters on one line');
  });
  it('accepts 2 and 200 chars', async () => {
    await search(fx.plain, 'all', 'zz');
    await search(fx.plain, 'all', 'z'.repeat(200));
  });
  it('rejects a cursor that is not ours', async () => {
    await expect(search(fx.plain, 'all', 'hello', 'not-a-cursor')).rejects.toThrow('bad cursor');
    await expect(search(fx.plain, 'all', 'hello', cur(5 as any, 1))).rejects.toThrow('bad cursor');
    await expect(search(fx.plain, 'all', 'hello', cur('a.md', 1.5))).rejects.toThrow('bad cursor');
  });
});

describe('queries are literal, never flags', () => {
  it.each(['-uuueneedle', '--files', '--pre=/bin/echo', '-v x'])('%s', async (q) => {
    const t = await mkTree({ 'a.md': `before ${q} after\n`, 'b.md': 'other line\n' });
    try {
      const t0 = Date.now();
      const r = await search(t.root, 'all', q);
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(r.matches).toEqual([{ path: 'a.md', line: 1, text: `before ${q} after` }]);
      expect((await search(t.root, 'all', q + 'zz')).matches).toEqual([]);
    } finally { await t.cleanup(); }
  });
});

describe('matching', () => {
  it('is case-insensitive and literal (a dot or paren is not regex)', async () => {
    const t = await mkTree({ 'a.md': 'Hello World\nabc\na.c (x\n' });
    try {
      expect((await search(t.root, 'all', 'hello WORLD')).matches.map((m) => m.line)).toEqual([1]);
      expect((await search(t.root, 'all', 'a.c')).matches.map((m) => m.line)).toEqual([3]);
      expect((await search(t.root, 'all', '(x')).matches.map((m) => m.line)).toEqual([3]);
    } finally { await t.cleanup(); }
  });
});

describe('ordering and paging', () => {
  const dirs = ['a.md', 'a-b/x.md', 'a b/x.md', 'a/x.md', 'd9/x.md', 'd10/x.md', 'd100/x.md'];
  let t: Awaited<ReturnType<typeof mkTree>>;
  beforeAll(async () => {
    const files: Record<string, string> = {};
    for (const f of dirs) files[f] = 'needle one\nneedle two\nneedle three\nneedle four\n'; // 4 lines each: all 4 are matches
    for (let i = 0; i < 16; i++) files[`m/f${String(i).padStart(2, '0')}.md`] = 'needle\n'; // 7*4+16 = 44 ... plus below
    for (let i = 0; i < 38; i++) files[`z/g${i}.txt`] = 'needle\n'; // 28+16+38 = 82
    t = await mkTree(files);
  });
  afterAll(() => t.cleanup());

  it('82 matches, three pages 30/30/22, concatenated = one unpaged run with no repeats', async () => {
    const { out, pages } = await allPages(t.root, 'needle');
    expect(out.length).toBe(82);
    expect(pages).toBe(3);
    const keys = out.map((m) => `${m.path}:${m.line}`);
    expect(new Set(keys).size).toBe(82);
    // the order is what compareRg says it is
    for (let i = 1; i < out.length; i++) expect(compareRg(out[i - 1]!, out[i]!)).toBeLessThan(0);
    // components compared as bytes, descending: a.md, a-b, 'a b', a ... d9 before d100 before d10
    const firstOf = (p: string) => out.findIndex((m) => m.path === p);
    expect(firstOf('a.md')).toBeLessThan(firstOf('a-b/x.md'));
    expect(firstOf('a-b/x.md')).toBeLessThan(firstOf('a b/x.md'));
    expect(firstOf('a b/x.md')).toBeLessThan(firstOf('a/x.md'));
    expect(firstOf('d9/x.md')).toBeLessThan(firstOf('d100/x.md'));
    expect(firstOf('d100/x.md')).toBeLessThan(firstOf('d10/x.md'));
    // every line of a file, ascending (no per-file cap)
    expect(out.filter((m) => m.path === 'a.md').map((m) => m.line)).toEqual([1, 2, 3, 4]);
  });

  it('exactly 30 matches gives next: null; 31 gives a cursor', async () => {
    const t30 = await mkTree(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}.md`, 'needle\n'])));
    const t31 = await mkTree(Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f${i}.md`, 'needle\n'])));
    try {
      const a = await search(t30.root, 'all', 'needle');
      expect(a.matches.length).toBe(30);
      expect(a.next).toBeNull();
      const b = await search(t31.root, 'all', 'needle');
      expect(b.matches.length).toBe(30);
      expect(b.next).not.toBeNull();
      expect((await search(t31.root, 'all', 'needle', b.next!)).matches.length).toBe(1);
    } finally { await t30.cleanup(); await t31.cleanup(); }
  });

  it('a file inserted before the cursor and the cursor file deleted: no repeat, no skip', async () => {
    const base = await allPages(t.root, 'needle');
    const p1 = await search(t.root, 'all', 'needle');
    const lastPath = p1.matches[29]!.path;
    // sorts before everything (descending: 'zzz' first) and the cursor's file disappears
    await writeFile(join(t.root, 'zzz.md'), 'needle\n');
    await rm(join(t.root, lastPath));
    try {
      const rest = await allPages(t.root, 'needle');
      void rest;
      let c = p1.next!;
      const after: string[] = [];
      for (;;) { const r = await search(t.root, 'all', 'needle', c); after.push(...r.matches.map((m) => `${m.path}:${m.line}`)); if (!r.next) break; c = r.next; }
      const expected = base.out.slice(30).map((m) => `${m.path}:${m.line}`).filter((k) => !k.startsWith(lastPath + ':'));
      expect(after).toEqual(expected);
    } finally {
      await rm(join(t.root, 'zzz.md'));
      await writeFile(join(t.root, lastPath), 'needle\nx\n');
    }
  });
});

describe('stopping and timing out', () => {
  it('rg is killed once the 31st match is seen, not run to the end', async () => {
    const t = await mkTree(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f${i}.md`, 'needle\n']))); // 900 json events in all
    try {
      spy.lines = 0;
      const r = await search(t.root, 'all', 'needle');
      expect(r.matches.length).toBe(30);
      expect(spy.lines).toBeLessThan(150);
    } finally { await t.cleanup(); }
  });
  it('reports timedOut when rg is cut off, and not otherwise', async () => {
    const t = await mkTree(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`d${i % 4}/f${i}.md`, 'x\n'.repeat(5)])));
    try {
      expect((await search(t.root, 'all', 'needle')).timedOut).toBe(false);
      const slow = await slowRg(); // a stand-in rg that sleeps 60 s: only the timer can end it
      spy.timeoutMs = 200;
      let pids: number[] = [];
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const p = search(t.root, 'all', 'needle');
        await slow.ready();
        vi.advanceTimersByTime(200);
        expect((await p).timedOut).toBe(true);
      } finally { vi.useRealTimers(); pids = await slow.done(); }
      expect(pids.length).toBeGreaterThan(0);
      expect(pids.some(alive)).toBe(false);
    } finally { spy.timeoutMs = undefined; await t.cleanup(); }
  });
});

describe('hidden matches in the middle of a page', () => {
  it('visible matches after a long run of hidden ones are all found, with no next', async () => {
    const hidden = Array.from({ length: 40 }, (_, i) => `password=QQ${i}`).join('\n');
    const t = await mkTree({ 'z.md': `QQ visible\n${hidden}\n`, 'y.md': Array.from({ length: 5 }, (_, i) => `QQ five ${i}`).join('\n') + '\n' });
    try {
      const r = await search(t.root, 'all', 'QQ');
      expect(r.matches.map((m) => `${m.path}:${m.line}`)).toEqual(['z.md:1', ...Array.from({ length: 5 }, (_, i) => `y.md:${i + 1}`)]);
      expect(r.next).toBeNull();
    } finally { await t.cleanup(); }
  });
  it('hidden matches cost no extra rg run: one pass, however many are dropped', async () => {
    const hidden = Array.from({ length: 300 }, (_, i) => `password=QQ${i}`).join('\n');
    const t = await mkTree({ 'z.md': `${hidden}\nQQ visible\n`, 'y.md': 'QQ five\n' });
    try {
      spy.runs = 0;
      const r = await search(t.root, 'all', 'QQ');
      expect(r.matches.length).toBe(2);
      expect(spy.runs).toBe(1);
    } finally { await t.cleanup(); }
  });
  it('a page whose first 40 raw matches are all hidden still reaches the visible ones after them', async () => {
    const hidden = Array.from({ length: 40 }, (_, i) => `password=QQ${i}`).join('\n');
    const t = await mkTree({ 'z.md': `${hidden}\nQQ visible\n`, 'y.md': 'QQ five\n' });
    try {
      const r = await search(t.root, 'all', 'QQ');
      expect(r.matches.map((m) => `${m.path}:${m.line}`)).toEqual(['z.md:41', 'y.md:1']);
      expect(r.next).toBeNull();
    } finally { await t.cleanup(); }
  }, 3000);
  it('next is set when the deadline cuts a search that already kept a match', async () => {
    const t = await mkTree({ 'a.md': 'QQ one\n' });
    const line = JSON.stringify({ type: 'match', data: { path: { text: './a.md' }, line_number: 1 } });
    const slow = await slowRg(undefined, line); // prints one match, then hangs until the timer
    spy.timeoutMs = 200;
    let pids: number[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const p = search(t.root, 'all', 'QQ');
      await slow.ready();
      for (let i = 0; spy.lines < 1; i++) { if (i > 800) throw new Error('match line never read'); await new Promise((r) => setImmediate(r)); }
      vi.advanceTimersByTime(200);
      const r = await p;
      expect(r.timedOut).toBe(true);
      expect(r.matches.map((m) => m.path)).toEqual(['a.md']);
      expect(r.next).not.toBeNull();
    } finally { vi.useRealTimers(); spy.timeoutMs = undefined; pids = await slow.done(); await t.cleanup(); }
    expect(pids.some(alive)).toBe(false);
  });
});

describe('compareRg', () => {
  it('descending per component as bytes, then line ascending', () => {
    expect(compareRg({ path: 'b.md', line: 9 }, { path: 'a.md', line: 1 })).toBeLessThan(0);
    expect(compareRg({ path: 'a.md', line: 1 }, { path: 'a.md', line: 2 })).toBeLessThan(0);
    expect(compareRg({ path: 'a.md', line: 2 }, { path: 'a.md', line: 2 })).toBe(0);
    expect(compareRg({ path: 'a.md', line: 1 }, { path: 'a-b/x.md', line: 1 })).toBeLessThan(0); // 'a.md' > 'a-b' bytewise
    expect(compareRg({ path: 'é.md', line: 1 }, { path: 'z.md', line: 1 })).toBeLessThan(0); // utf-8 0xC3 > 'z'
  });
});

describe('the hostile fixture', () => {
  it.each(['git', 'plain'] as const)('%s: names with colons, newlines and invalid UTF-8', async (k) => {
    const { out } = await allPages(fx[k], 'hello');
    const paths = out.map((m) => m.path).sort();
    expect(paths).toEqual(['inc/i.md', 'n.md:1:z.md', 'p:12:q.md', 'priv/p.md', 'pub/a.md', 'pub/c.txt'].sort());
    expect(out.find((m) => m.path === 'p:12:q.md')!.text).toBe('hello p:12:q.md');
  });
  it('an invalid-UTF-8 name never appears and does not disturb paging', async () => {
    // 12 bad names sort first or among the good ones; 40 good files must still page exactly
    const t = await mkTree(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`g${String(i).padStart(2, '0')}.md`, 'needle\n'])));
    try {
      for (let b = 0x80; b <= 0x8b; b++) await writeFile(Buffer.concat([Buffer.from(t.root + '/g20'), Buffer.from([b]), Buffer.from('.md')]), 'needle\n');
      const { out, pages } = await allPages(t.root, 'needle');
      expect(out.length).toBe(40);
      expect(pages).toBe(2);
      expect(out.some((m) => /[�\x80-\x8b]/.test(m.path))).toBe(false);
    } finally { await t.cleanup(); }
  });
  it("include ['inc'] never returns the newline-named priv folder", async () => {
    for (const k of ['git', 'plain'] as const) {
      const r = await search(fx[k], ['inc'], 'hello');
      expect(r.matches.map((m) => m.path)).toEqual(['inc/i.md']);
    }
  });
  it('a path outside the include list or not visible is never returned', async () => {
    const { out } = await allPages(fx.git, 'hello', ['pub']);
    expect(out.map((m) => m.path).sort()).toEqual(['pub/a.md', 'pub/c.txt']);
  });
});

describe('redaction and limits', () => {
  it('redacts the match text and the path', async () => {
    const t = await mkTree({ 'DCR-4064.md': 'mail me at jane.doe@example.com now\n', 'ok/x.md': 'password: hunter2\n' });
    try {
      const r = await search(t.root, 'all', 'mail');
      expect(r.matches[0]!.path).toBe('[hidden].md');
      expect(r.matches[0]!.text).toBe('mail me at [hidden] now');
      const p = await search(t.root, 'all', 'password');
      expect(p.matches[0]!.text).toBe('password: [hidden]');
    } finally { await t.cleanup(); }
  });
  it('a ticket id followed by a dash in a file name is hidden', async () => {
    const t = await mkTree({ 'DCR-4064-notes.md': 'needle\n' });
    try { expect((await search(t.root, 'all', 'needle')).matches[0]!.path).toBe('[hidden]-notes.md'); } finally { await t.cleanup(); }
  });
  it('text is cut to 300 chars and a CRLF is trimmed', async () => {
    const t = await mkTree({ 'a.md': 'needle ' + 'w '.repeat(500) + '\r\n' });
    try {
      const m = (await search(t.root, 'all', 'needle')).matches[0]!;
      expect(m.text.length).toBe(300);
      expect(m.text).not.toMatch(/[\r\n]/);
    } finally { await t.cleanup(); }
  });
  it('a cursor path is the raw path, so a redacted name still pages', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 31; i++) files[`DCR-${4000 + i}.md`] = 'needle\n';
    const t = await mkTree(files);
    try {
      const { out } = await allPages(t.root, 'needle');
      expect(out.length).toBe(31);
      expect(new Set(out.map((m) => m.path)).size).toBe(1); // every name redacts to the same thing, none repeated or lost
    } finally { await t.cleanup(); }
  });
});

describe('timing on a real-shaped tree', () => {
  it('a no-match query and page 10 of a common word stay under 5 s', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 300; i++) files[`d${i % 20}/f${i}.md`] = `the quick\nthe brown\nthe fox\n${'filler line\n'.repeat(200)}`;
    const t = await mkTree(files);
    try {
      let t0 = Date.now();
      expect((await search(t.root, 'all', 'qqzzxxnomatch')).matches).toEqual([]);
      expect(Date.now() - t0).toBeLessThan(5000);
      t0 = Date.now();
      let c: string | undefined;
      for (let i = 0; i < 10; i++) c = (await search(t.root, 'all', 'the', c)).next ?? undefined;
      expect(Date.now() - t0).toBeLessThan(5000);
    } finally { await t.cleanup(); }
  });
});

describe('search hides private-key body lines (same view as read)', () => {
  it.each(['qrstuvfrag', 'BIPWdkry5'])('a match on %s inside a PEM block is dropped, not shown as [hidden]', async (frag) => {
    const begin = '-----BEGIN ' + 'PRIVATE KEY-----';
    const body = ['/Zk3Qw9xplm' + 'qrstuvfrag', 'JQXelsz6' + 'BIPWdkry5AHO==']; // starts with "/", and a short last line
    const t = await mkTree({ 'k.md': ['intro', begin, ...body, '-----END ' + 'PRIVATE KEY-----', 'after'].join('\n') + '\n' });
    const r = await search(t.root, 'all', frag);
    await t.cleanup();
    expect(r.matches).toEqual([]);
  });
  it('a match outside the block still shows, redacted per line', async () => {
    const t = await mkTree({ 'k.md': 'plain words here\n' });
    expect((await search(t.root, 'all', 'plain')).matches[0]!.text).toBe('plain words here');
    await t.cleanup();
  });
});

describe('files with NUL bytes or a UTF-16/32 BOM are refused (rg decodes them, a UTF-8 re-read would not redact)', () => {
  const mail = 'jo' + '@example.com';
  const bodies: Record<string, Buffer> = {
    'u16le.md': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('findme ' + mail + '\n', 'utf16le')]),
    'u16be.md': Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('findme ' + mail + '\n', 'utf16le').swap16()]),
    'nul.md': Buffer.from('findme ' + mail + '\0\n'),
    'u8bom.md': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('findme fine\n')]),
  };
  it('search drops those files; a UTF-8 BOM file stays', async () => {
    const t = await mkTree({});
    for (const [n, b] of Object.entries(bodies)) await writeFile(join(t.root, n), b);
    const r = await search(t.root, 'all', 'findme');
    expect(r.matches.map((m) => m.path)).toEqual(['u8bom.md']);
    await t.cleanup();
  });
});

describe('a UTF-16 BOM file with no NUL byte (CJK only) is dropped by its BOM alone', () => {
  const cjk = Buffer.from('\u65e5\u672c\u8a9e\u306e\u30c6\u30b9\u30c8', 'utf16le'); // no newline: it would add a NUL byte
  it('search finds nothing in the LE or the BE file, and the UTF-8 twin is found', async () => {
    const files = { 'le.md': Buffer.concat([Buffer.from([0xff, 0xfe]), cjk]), 'be.md': Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(cjk).swap16()]) };
    const t = await mkTree({ 'u8.md': '\u65e5\u672c\u8a9e\n' });
    for (const [n, b] of Object.entries(files)) { expect(b.includes(0)).toBe(false); await writeFile(join(t.root, n), b); }
    expect((await search(t.root, 'all', '\u65e5\u672c\u8a9e')).matches.map((m) => m.path)).toEqual(['u8.md']);
    await t.cleanup();
  });
});

describe('search shows exactly what read shows, line for line', () => {
  it('PEM block, secret table, long line, plain lines', async () => {
    const v = 'zq' + 'x81', pw = 'hun' + 'ter22';
    const lines = [
      'plain NEEDLE one', '-----BEGIN ' + 'PRIVATE KEY-----', 'NEEDLE body ' + 'Zk3Qw9xplm', '-----END ' + 'PRIVATE KEY-----', 'after NEEDLE',
      '| user | Password |', '|---|---|', `| NEEDLE | ${v} |`, `| amy | ${v} NEEDLE |`, '', `| NEEDLE | ${v} |`,
      'NEEDLE mysql -u root -p' + pw + ' db', 'NEEDLE ' + 'x '.repeat(2500) + 'tail', '| a | token |', '|---|---|', '| NEEDLE | ' + 'y'.repeat(4100) + ' |', 'NEEDLE end',
      '| Key | Value |', '|---|---|', `| Password | NEEDLE ${v} |`,
    ];
    // rg keeps 3 matches per file, so line i carries the query in file i only
    const base = lines.map((l) => l.split('NEEDLE').join('plainword'));
    const files: Record<string, string> = {};
    lines.forEach((l, i) => { files[`f${String(i).padStart(2, '0')}.md`] = base.map((b, j) => (j === i ? l.split('NEEDLE').join('qq' + 'needle') : b)).join('\n') + '\n'; });
    const t = await mkTree(files);
    try {
      let checked = 0;
      const all: string[] = [];
      const dropped: number[] = [];
      for (const [path, body] of Object.entries(files)) {
        const i = Number(path.slice(1, 3));
        if (!body.split('\n')[i]!.includes('qqneedle')) continue; // a line holding no query in its own file
        const hits = (await search(t.root, 'all', 'qqneedle')).matches.filter((m) => m.path === path);
        const rd = (await read(t.root, 'all', path, 1, 400)).text.split('\n');
        const shown = rd[i]!.toLowerCase().includes('qqneedle'); // a hit stays only if the query is in what is shown
        expect(hits.length, path).toBe(shown ? 1 : 0);
        if (!shown) { dropped.push(i); continue; }
        expect(hits[0]!.line).toBe(i + 1);
        expect(hits[0]!.text, path).toBe(rd[i]!.trimEnd().slice(0, 300));
        all[i] = hits[0]!.text;
        checked++;
      }
      expect(dropped).toContain(2); // the key-block body
      expect(checked + dropped.length).toBe(lines.filter((l) => l.includes('NEEDLE')).length);
      for (const bad of ['Zk3Qw9', pw]) expect(all.join('\n')).not.toContain(bad);
      expect(all[7]).not.toContain(v);
      expect(dropped).toContain(8); // the query is inside the hidden cell
      expect(dropped).toContain(19);
      expect(all[7]).toContain('[hidden]');
      expect(all[10]).toContain(v); // after the blank line the table is over: the line shows as read shows it
    } finally { await t.cleanup(); }
  });
});

describe('seen: the cursor skip predicate', () => {
  const p = (path: string, line: number) => ({ path, line });
  it('unrelated paths keep the rg order', () => {
    expect(seen(p('b.md', 9), p('a.md', 1))).toBe(true);
    expect(seen(p('a.md', 1), p('a.md', 1))).toBe(true);
    expect(seen(p('a.md', 2), p('a.md', 1))).toBe(false);
    expect(seen(p('a-b/x.md', 1), p('a.md', 1))).toBe(false); // later in the walk
    expect(seen(p('a.md', 1), p('a-b/x.md', 1))).toBe(true);
    expect(seen(p('a/x.md', 1), p('a-b/x.md', 9))).toBe(false);
  });
  it.each([['a.md', 'a.md/x.md'], ['a.md/x.md', 'a.md'], ['d/a b$|[*.md', 'd/a b$|[*.md/y/z.md'], ['d/y', 'd/y/-z.md']])(
    '%s vs %s: prefix-related paths are never seen, at any line', (u, v) => {
      for (const [l1, l2] of [[1, 5], [5, 1], [3, 3]]) {
        expect(seen(p(u, l1!), p(v, l2!))).toBe(false);
        expect(seen(p(v, l1!), p(u, l2!))).toBe(false);
      }
    });
  it('a prefix relation holds only at the start of the path', () => {
    expect(seen(p('b.md', 1), p('a/b.md/c.md', 1))).toBe(true); // 'b.md' sorts before 'a' in descending order, and is not a parent of the cursor
    expect(seen(p('c/b.md/x.md', 1), p('b.md', 1))).toBe(true); // the other direction: not under the cursor path
  });
  it('a shared string prefix that is not a component prefix is unrelated', () => {
    expect(seen(p('a.md.bak/x.md', 1), p('a.md', 1))).toBe(true); // 'a.md.bak' sorts before 'a.md' (descending bytes)
    expect(seen(p('a.md', 1), p('a.md.bak/x.md', 1))).toBe(false);
  });
});

describe('a file and a same-named folder swap between pages', () => {
  const OTHER = '--.md'; // sorts after every name below (descending bytes)
  // pages of one match; `swap` runs after page 1; returns the rest in order
  async function rest(before: Record<string, string>, swap: (root: string) => Promise<void>, first: string) {
    const t = await mkTree(before);
    try {
      const p1 = await searchFrom(t.root, 'all', 'needle', undefined, 1);
      expect(p1.matches.map((m) => `${m.path}:${m.line}`)).toEqual([first]);
      await swap(t.root);
      const out: string[] = [];
      let c = p1.next;
      for (let i = 0; c && i < 10; i++) { const r = await searchFrom(t.root, 'all', 'needle', c, 1); out.push(...r.matches.map((m) => `${m.path}:${m.line}`)); c = r.next; }
      return out;
    } finally { await t.cleanup(); }
  }
  describe.each(['m.md', 'm b$|[*.md', '-m.md', 'd[1]/m*.md'])('entry %s', (n) => {
    it('file replaced by a folder with a match: that match is shown, nothing repeats', async () => {
      const got = await rest({ [n]: 'x\nx\nx\nx\nneedle\n', [OTHER]: 'needle\n' }, async (root) => {
        await rm(join(root, n), { recursive: true, force: true });
        await mkdir(join(root, n), { recursive: true });
        await writeFile(join(root, n, 'x.md'), 'needle\n');
      }, `${n}:5`);
      expect(got).toEqual([`${n}/x.md:1`, `${OTHER}:1`]);
    });
    it('folder replaced by a file with a match: that match is shown, nothing repeats', async () => {
      const got = await rest({ [`${n}/x.md`]: 'needle\n', [OTHER]: 'needle\n' }, async (root) => {
        await rm(join(root, n), { recursive: true });
        await writeFile(join(root, n), 'needle\n');
      }, `${n}/x.md:1`);
      expect(got).toEqual([`${n}:1`, `${OTHER}:1`]);
    });
  });
});

describe('swaps above the cursor file, and across roots', () => {
  const N = 'needle\n';
  it('a parent folder of the cursor file replaced by a file: its match is shown, nothing repeats', async () => {
    const t = await mkTree({ 'z/k/a.md/b/m.md': N + N, 'z/k/a.md/b/c.md': N, 'q.md': N });
    try {
      const p1 = await searchFrom(t.root, 'all', 'needle', undefined, 1);
      await rm(join(t.root, 'z/k/a.md'), { recursive: true });
      await writeFile(join(t.root, 'z/k/a.md'), N);
      const out: string[] = [];
      let c = p1.next;
      for (let i = 0; c && i < 10; i++) { const r = await searchFrom(t.root, 'all', 'needle', c, 1); out.push(...r.matches.map((m) => `${m.path}:${m.line}`)); c = r.next; }
      expect(out).toEqual(['z/k/a.md:1', 'q.md:1']);
    } finally { await t.cleanup(); }
  });
  it('paging across roots: a cursor file swapped for a folder is neither skipped nor repeated', async () => {
    const files: Record<string, string> = { 'm.md': N };
    for (let i = 10; i < 40; i++) files[`f${i}.md`] = N;
    const t = await mkRoots([['A', { ...files }], ['B', { ...files }]]);
    try {
      const p1 = await searchIn(t.roots, 'all', 'needle');
      expect(p1.matches).toHaveLength(30);
      const A = t.roots.find((r) => r.name === 'A')!.dir;
      await rm(join(A, 'f26.md')); // A's cursor file
      await mkdir(join(A, 'f26.md'));
      await writeFile(join(A, 'f26.md', 'x.md'), N);
      const out: string[] = [];
      let c = p1.next;
      for (let i = 0; c && i < 20; i++) { const r = await searchIn(t.roots, 'all', 'needle', c); out.push(...r.matches.map((m) => `${m.path}:${m.line}`)); c = r.next; }
      expect(out).toContain('A/f26.md/x.md:1');
      expect(new Set(out).size).toBe(out.length);
      const allA = [...p1.matches.map((m) => `${m.path}:${m.line}`), ...out].filter((x) => x.startsWith('A/'));
      expect(allA).toHaveLength(32); // m.md, f10..f39 (f26 was shown before the swap), and f26/x.md: each once
    } finally { await t.cleanup(); }
  });
});
