import { expect, it } from 'vitest';
import { search } from './search';
import { searchIn } from './roots';
import { mkRoots, mkTree } from './test/fixture';

// rg matches the raw line; only the redacted line is shown. A match must also hold on the redacted line,
// or the hit/no-hit answer tells the caller whether a guess about a hidden value was right.
const hits = async (q: string) => {
  const t = await mkTree({ 'a.md': 'db password=Hunter2xyz\n' });
  try { return (await search(t.root, 'all', q)).matches; } finally { await t.cleanup(); }
};

it.each(['password=h', 'password=hunter2x', 'password=q', 'Hunter2xyz', 'ter2'])('query %s on a hidden value: no match, same answer right or wrong', async (q) => {
  expect(await hits(q)).toEqual([]);
});

it('a query on the visible part still returns the line, showing [hidden]', async () => {
  expect(await hits('db password')).toMatchObject([{ path: 'a.md', line: 1, text: 'db password=[hidden]' }]);
  expect(await hits('PASSWORD=[')).toEqual([]); // [ is not in the raw line, so rg never matches it
});

it('the visible part is matched case-insensitively, as rg does (-i)', async () => {
  const t = await mkTree({ 'a.md': 'DB Password=Hunter2xyz\n' });
  expect((await search(t.root, 'all', 'db PASSWORD')).matches).toMatchObject([{ text: 'DB Password=[hidden]' }]);
  await t.cleanup();
});

it('a line shown as [hidden] whole (private-key body) cannot be probed either', async () => {
  const t = await mkTree({ 'k.md': ['-----BEGIN ' + 'PRIVATE KEY-----', 'qrstuvfrag', '-----END ' + 'PRIVATE KEY-----'].join('\n') + '\n' });
  expect((await search(t.root, 'all', 'qrstuvfrag')).matches).toEqual([]);
  await t.cleanup();
});

it('paging still returns every shown match exactly once when others are dropped', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 70; i++) files[`d${String(i).padStart(2, '0')}/n.md`] = `zz visible ${i}\nsecret=zz ${i}\nzz also ${i}\n`;
  const t = await mkTree(files);
  const seenKeys: string[] = [];
  let c: string | undefined;
  let pages = 0;
  do {
    const r = await search(t.root, 'all', 'zz', c);
    seenKeys.push(...r.matches.map((m) => `${m.path}:${m.line}`));
    c = r.next ?? undefined;
    expect(++pages).toBeLessThan(30);
  } while (c);
  const want = Object.keys(files).flatMap((p) => [`${p}:1`, `${p}:3`]);
  expect(seenKeys.sort()).toEqual(want.sort());
  expect(pages).toBeGreaterThan(3);
  await t.cleanup();
});

it('the same holds across several roots', async () => {
  const r = await mkRoots([['aa', { 'x.md': 'secret=zz1\nzz ok\n' }], ['bb', { 'y.md': 'secret=zz2\n' }]]);
  const got = await searchIn(r.roots, 'all', 'zz');
  expect(got.matches.map((m) => `${m.path}:${m.line}`)).toEqual(['aa/x.md:2']);
  await r.cleanup();
});
