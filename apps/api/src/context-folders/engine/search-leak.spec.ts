import { expect, it } from 'vitest';
import { search, searchFrom } from './search';
import { mkTree } from './test/fixture';

// Design rule: the response (matches, their count, page sizes, next, timedOut) is the same whether a hidden value
// contains the query or not. Each test builds two trees that differ only in the hidden value and compares the answers.
// Accepted, not fixed: a ~2 ms timing difference on a 1 MB file.
const both = async (mk: (secret: string) => Record<string, string>, hit: string, miss: string, run: (root: string) => Promise<unknown>) => {
  const a = await mkTree(mk(hit));
  const b = await mkTree(mk(miss));
  try { return [await run(a.root), await run(b.root)]; } finally { await a.cleanup(); await b.cleanup(); }
};
const pagesOf = async (root: string, q: string) => {
  const sizes: number[] = []; const keys: string[] = []; const nexts: boolean[] = [];
  let c: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await search(root, 'all', q, c);
    sizes.push(r.matches.length); keys.push(...r.matches.map((m) => `${m.path}:${m.line}`)); nexts.push(r.next !== null);
    if (!r.next) break;
    c = r.next;
  }
  return { sizes, keys, nexts };
};

it('--max-count: hidden lines holding the query do not cut off a visible match', async () => {
  const mk = (s: string) => ({ 'a.md': `password=${s}1\npassword=${s}2\npassword=${s}3\nvisible QQ line\n` });
  const [x, y] = await both(mk, 'QQ', 'zz', (r) => search(r, 'all', 'QQ'));
  expect(x).toEqual(y);
  expect((y as any).matches).toMatchObject([{ line: 4 }]);
});

it('next: 42 hidden lines holding the query give the same next (null) as 42 that do not', async () => {
  const mk = (s: string) => Object.fromEntries(Array.from({ length: 42 }, (_, i) => [`f${i}.md`, `password=${s}\n`]));
  const [x, y] = await both(mk, 'zz77', 'zz78', (r) => search(r, 'all', 'zz77'));
  expect(x).toEqual({ matches: [], next: null, timedOut: false });
  expect(y).toEqual(x);
});

it('page split: a hidden line ahead of 42 visible ones still splits 30/12', async () => {
  const mk = (s: string) => ({ 'z/h.md': `password=${s}\n`, ...Object.fromEntries(Array.from({ length: 42 }, (_, i) => [`a/v${String(i).padStart(2, '0')}.md`, 'QQ visible\n'])) });
  const [x, y] = await both(mk, 'QQ', 'zz', (r) => pagesOf(r, 'QQ'));
  expect((y as any).sizes).toEqual([30, 12]);
  expect(x).toEqual(y);
});

it('a hidden-only query answers exactly like a query with no match, next included', async () => {
  const t = await mkTree(Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`f${i}.md`, 'password=Hunter2xyz\nplain\n'])));
  try {
    const hit = await search(t.root, 'all', 'Hunter2');
    const none = await search(t.root, 'all', 'nomatchqq');
    expect(hit).toEqual(none);
    expect(none).toEqual({ matches: [], next: null, timedOut: false });
  } finally { await t.cleanup(); }
});

it('paging with hidden lines interleaved returns every visible match exactly once, full pages except the last', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 40; i++) files[`d${String(i).padStart(2, '0')}.md`] = `QQ a${i}\npassword=QQ${i}\nQQ b${i}\nQQ c${i}\nQQ d${i}\n`;
  const t = await mkTree(files);
  try {
    const keys: string[] = []; const sizes: number[] = [];
    let c: any;
    for (let i = 0; i < 100; i++) {
      const r = await searchFrom(t.root, 'all', 'QQ', c, 7);
      sizes.push(r.matches.length); keys.push(...r.matches.map((m) => `${m.path}:${m.line}`));
      if (!r.next) break;
      c = r.next;
    }
    const want = Object.keys(files).flatMap((p) => [1, 3, 4, 5].map((l) => `${p}:${l}`));
    expect(keys.sort()).toEqual(want.sort());
    expect(sizes.slice(0, -1).every((n) => n === 7)).toBe(true);
  } finally { await t.cleanup(); }
});

it('the [hidden] marker is not searchable: a query on part of it matches nothing, wherever the secret holds it', async () => {
  const mk = (s: string) => ({ 'a.md': `db password=${s}\n` });
  for (const q of ['den', 'hid', 'hidden', 'ord=[h', '[hid']) {
    const [x, y] = await both(mk, 'Hiddenvalue', 'Qqqqqqqqqqq', (r) => search(r, 'all', q));
    expect(x).toEqual(y);
    expect((x as any).matches).toEqual([]);
  }
});
it('case folding is per character and the same as rg: İ does not fold to i, so xi cannot probe a secret', async () => {
  const mk = (s: string) => ({ 'a.md': `xİ password=${s}\n` });
  const [x, y] = await both(mk, 'Sxiq', 'Sqqq', (r) => search(r, 'all', 'xi'));
  expect(x).toEqual(y);
  expect((x as any).matches).toEqual([]);
});

