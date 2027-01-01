import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseFolders, UsageError } from './args';

let t: string;
const HOSTILE = ['a b', 'a$b', 'a|b', 'a[b', 'a*b', '-lead', 'a\nb'];
const NAMES = ['reports', 'cents', 'a,b', '.hid', 'node_modules', '[hidden]', 'DCR-1234', 'é', 'x�', 'a​b', 'nest'];
beforeAll(async () => {
  t = await realpath(await mkdtemp(join(tmpdir(), 'rmcp-args-')));
  for (const n of [...NAMES, ...HOSTILE]) await mkdir(join(t, n));
  await mkdir(join(t, 'reports', 'sub'));
  await mkdir(join(t, 'x', 'reports'), { recursive: true });
  await symlink(join(t, 'reports'), join(t, 'link'));
  await writeFile(join(t, 'f.txt'), 'x');
  for (let i = 0; i < 11; i++) await mkdir(join(t, 'many', `r${i}`), { recursive: true });
});
afterAll(() => rm(t, { recursive: true, force: true }));
const d = (n: string) => join(t, n);
type In = string | { inc: string[] };
/** Folders as strings, then `{ inc }` for what is ticked; without it, everything is. */
const run = (...a: In[]) => { const last = a.at(-1); return parseFolders(a.filter((x): x is string => typeof x === 'string'), typeof last === 'object' ? last.inc : 'all'); };
const why = (...a: In[]) => { try { run(...a); } catch (e) { return (e as Error).message; } throw new Error('did not refuse'); };
it('a decomposed (NFD) root name is refused with the "not in NFC form" reason', async () => {
  const nfd = await mkdtemp(join(tmpdir(), 'rmcp-nfd-'));
  try {
    const dir = join(await realpath(nfd), 'cafe\u0301');
    await mkdir(dir);
    expect(() => run(dir)).toThrow(/not in NFC form/);
  } finally { await rm(nfd, { recursive: true, force: true }); }
});
const bad = (...a: In[]) => expect(() => run(...a)).toThrow(UsageError);

describe('parseFolders', () => {
  it('several folders: roots named by basename, include kept prefixed', () => {
    expect(run(d('reports'), d('cents'), { inc: ['reports/atlas', 'cents/essays'] })).toEqual({
      roots: [{ name: 'reports', dir: join(t, 'reports') }, { name: 'cents', dir: join(t, 'cents') }], include: ['reports/atlas', 'cents/essays'] });
    expect(run(d('reports')).include).toBe('all');
    expect(run(d('reports'), { inc: [] }).include).toEqual([]);
  });
  it('1 to 10 dirs', () => {
    bad();
    const many = (n: number) => [...Array(n)].map((_, i) => d(`many/r${i}`));
    expect(run(...many(10)).roots).toHaveLength(10);
    bad(...many(11));
  });
  it('I4: a dir that is not its own realpath, missing, or a file is refused', () => {
    bad(d('link'));
    bad(`${join(t, 'reports')}/`); // trailing slash: realpath differs
    bad(d('missing'));
    bad(d('f.txt'));
  });
  it.each(['a,b', '.hid', 'node_modules', '[hidden]', 'DCR-1234', 'é', 'x�', 'a​b'])('a root named %j is refused', (n) => bad(d(n)));
  it.each(['a b', 'a$b', 'a|b', 'a[b', 'a*b', '-lead'])('hostile root name %j is accepted and round-trips, with an include entry', (n) => {
    const a = run(d(n), { inc: [`${n}/seg x`] });
    expect(a.roots).toEqual([{ name: n, dir: join(t, n) }]);
    expect(a.include).toEqual([`${n}/seg x`]);
  });
  it('a newline in a root name is refused (not GOOD_CHARS)', () => bad(d('a\nb')));
  it('/ (empty name) is refused', () => bad('/'));
  it('I3: duplicate names and overlapping dirs are refused', () => {
    bad(d('reports'), d('x/reports'));
    bad(d('reports'), d('reports'));
    bad(d('reports'), d('reports/sub'));
    bad(d('reports/sub'), d('reports'));
  });
  it('I3: sibling dirs whose names share a prefix (a, ab) are not overlapping, in either order', async () => {
    await mkdir(join(t, 'sib', 'a'), { recursive: true });
    await mkdir(join(t, 'sib', 'ab'));
    for (const o of [['sib/a', 'sib/ab'], ['sib/ab', 'sib/a']]) expect(run(d(o[0]), d(o[1])).roots.map((r) => r.name)).toEqual(o.map((x) => x.slice(4)));
  });
  it.each(['reports/a/b', 'reports/..', 'reports/.git', 'reports/node_modules', 'reports/', 'pub', 'nosuch/pub', 'reports/a​b', 'reports/x�', 'reportsXfoo', 'reportsX/foo'])('I4: include entry %j is refused', (i) => bad(d('reports'), { inc: [i] }));
  it('an include segment is matched against the raw folder name: an NFD folder is accepted (root names still need NFC)', () => {
    const a = run(d('reports'), { inc: ['reports/cafe\u0301', 'reports/\u00e9'] });
    expect(a.include).toEqual(['reports/cafe\u0301', 'reports/\u00e9']);
    bad(d('reports'), { inc: ['reports/a\u200bb'] });
    bad(d('reports'), { inc: ['reports/x\ufffd'] });
  });
  it('the error is one line naming the offender and the rule', () => {
    const cases: [In[], RegExp][] = [
      [[], /^1 to 10 folders$/],
      [[join(t, 'nope')], /^".*nope" is not an existing directory/],
      [[d('link')], /^".*link" is not an existing directory/],
      [[d('.hid')], /^".*\.hid" has a name that is not allowed/],
      [[d('reports'), d('reports/sub')], /^".*sub" .*another folder$/],
      [[d('reports'), { inc: ['reports/.x'] }], /^include entry "reports\/\.x" /],
      [[d('reports'), { inc: ['other/a'] }], /^include entry "other\/a" /],
    ];
    for (const [a, re] of cases) expect(why(...a)).toMatch(re);
  });
  it('a hostile folder or include entry is quoted on one line: no raw newline, escape or file content', () => {
    for (const n of ['a\nb', 'a$b', '-lead', 'a|b', 'a[b', 'a*b', 'a b']) {
      const m = why(`${join(t, n)}x`);
      expect(m.split('\n')).toHaveLength(1);
      expect(m).toContain(JSON.stringify(join(t, n) + 'x'));
      const m2 = why(d('reports'), { inc: [`reports/${n}\u001b[31m`] });
      expect(m2.split('\n')).toHaveLength(1);
      expect(m2).not.toContain('\u001b');
    }
  });
});
