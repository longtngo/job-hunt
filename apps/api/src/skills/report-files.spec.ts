import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countReports, ReportFiles, stillScanned } from './report-files';

const hook = vi.hoisted(() => ({ onRead: undefined as (() => void) | undefined }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, readFile: (...args: Parameters<typeof real.readFile>) => (hook.onRead?.(), real.readFile(...args)) };
});

let tmp: string;
let root: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jh-reports-')));
  root = join(tmp, 'reports');
  mkdirSync(root);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const put = (rel: string, text: string | Buffer, base = root) => {
  mkdirSync(dirname(join(base, rel)), { recursive: true });
  writeFileSync(join(base, rel), text);
};
const at = (folder: string, day: string, name: string) => `${folder}/${day.slice(0, 7)}/${day}/${day}-${name}.md`;
const link = (...include: string[]) => ({ roots: [{ root, include }] });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('scan', () => {
  it('lists the dated files of the ticked folders, follows no symlink, and leaves out big and binary files', async () => {
    const odd = '-a $b|[c]* d\ne';
    const text = '# A title \r\ntext\nSkills used: TypeScript, Redis\n';
    put(at('a', '2026-01-02', odd), 'no heading');
    put(at('a', '2026-02-03', 'x'), text);
    put(at('b b', '2026-02-03', 'y'), 'y');
    put(at('unticked', '2026-02-03', 'z'), 'z');
    put(at('a', '2026-02-03', 'fits'), 'f'.repeat(1024 * 1024));
    put(at('a', '2026-02-03', 'big'), 'f'.repeat(1024 * 1024 + 1));
    put(at('a', '2026-02-03', 'binary'), 'a\0b');
    put('a/2026-02/2026-02-03/notes.md', 'not dated');
    put('a/2026-02/2026-02-03/2026-02-03-log.txt', 'not markdown');
    put('a/drafts/2026-02-03/2026-02-03-m.md', 'not a month');
    put('a/2026-02/old/old-m.md', 'not a day');
    const out = join(tmp, 'outside');
    put(at('o', '2026-03-04', 'secret'), 'secret', out);
    symlinkSync(join(out, 'o'), join(root, 'linked'));
    mkdirSync(join(root, 'a/2026-04'));
    symlinkSync(join(out, 'o/2026-03'), join(root, 'a/2026-03'));
    symlinkSync(join(out, 'o/2026-03/2026-03-04'), join(root, 'a/2026-04/2026-03-04'));
    symlinkSync(join(out, at('o', '2026-03-04', 'secret')), join(root, 'a/2026-02/2026-02-03/2026-02-03-link.md'));

    const got = await new ReportFiles().scan(link('a', 'b b', 'linked', 'gone'));

    expect(got.folders).toEqual(['reports/a', 'reports/b b']);
    expect(got.files.map((f) => f.path)).toEqual([
      `reports/${at('a', '2026-02-03', 'fits')}`, `reports/${at('a', '2026-02-03', 'x')}`, `reports/${at('b b', '2026-02-03', 'y')}`, `reports/${at('a', '2026-01-02', odd)}`,
    ]);
    expect(got.files[1]).toEqual({ path: `reports/${at('a', '2026-02-03', 'x')}`, folder: 'reports/a', day: '2026-02-03', title: 'A title', size: text.length, hash: sha(text), line: ['TypeScript', 'Redis'] });
    expect(got.files[3]).toMatchObject({ title: `2026-01-02-${odd}`, line: null });
  });

  it('keeps the rest when something cannot be read, and does not call that folder read', async () => {
    put(at('a', '2026-01-01', 'locked'), 'l');
    put(at('a', '2026-01-01', 'open'), 'o');
    put(at('b', '2026-01-01', 'p'), 'p');
    put(at('b', '2026-01-02', 'q'), 'q');
    put(at('c', '2026-01-01', 'r'), 'r');
    const locked = [join(root, at('a', '2026-01-01', 'locked')), join(root, 'b/2026-01/2026-01-02')];
    for (const p of locked) chmodSync(p, 0);
    const got = await new ReportFiles().scan(link('a', 'b', 'c'));
    chmodSync(locked[1], 0o755);
    expect(got.files.map((f) => f.title)).toEqual(['2026-01-01-open', '2026-01-01-p', '2026-01-01-r']);
    expect(got.folders).toEqual(['reports/c']);
  });

  it('does not call a folder read that was moved away during the walk', async () => {
    put(at('a', '2026-01-01', 'x'), 'x');
    put(at('a', '2026-01-02', 'y'), 'y');
    hook.onRead = () => {
      hook.onRead = undefined;
      renameSync(join(root, 'a'), join(tmp, 'away'));
    };
    const got = await new ReportFiles().scan(link('a'));
    expect(got.folders).toEqual([]);
  });

  it('takes the title from a heading outside code fences, past a byte order mark, cut to 200 letters', async () => {
    put(at('a', '2026-01-02', 'long'), `\uFEFF\`\`\`\n# fenced\n\`\`\`\n# ${'T'.repeat(300)}`);
    put(at('a', '2026-01-01', 'bom'), '\uFEFF# Marked');
    const got = await new ReportFiles().scan(link('a'));
    expect(got.files.map((f) => f.title)).toEqual(['T'.repeat(200), 'Marked']);
  });

  it('opens a file again only when its size or time changed', async () => {
    const rel = at('a', '2026-01-01', 'x');
    const when = new Date('2026-01-01T00:00:00Z');
    let now = 0;
    const files = new ReportFiles(() => now);
    const hashAfter = async (text: string, mtime: Date) => {
      put(rel, text);
      utimesSync(join(root, rel), mtime, mtime);
      now += 1000;
      return (await files.scan(link('a'))).files[0].hash;
    };
    expect(await hashAfter('one', when)).toBe(sha('one'));
    expect(await hashAfter('two', when)).toBe(sha('one')); // not opened
    expect(await hashAfter('two', new Date('2026-01-01T00:00:01Z'))).toBe(sha('two'));
    expect(await hashAfter('three', new Date('2026-01-01T00:00:01Z'))).toBe(sha('three'));
  });

  it('shares one walk, reuses it for 1 s, and walks other folders only after it', async () => {
    for (let i = 0; i < 50; i++) put(at('a', '2026-01-01', `n${i}`), 'x');
    let now = 0;
    const files = new ReportFiles(() => now);
    const order: string[] = [];
    const first = files.scan(link('a'));
    now = 5000; // still running: age does not count yet
    expect(files.scan(link('a'))).toBe(first);
    const other = files.scan(link('b'));
    expect(other).not.toBe(first);
    await Promise.all([first.then(() => order.push('a')), other.then(() => order.push('b'))]);
    expect(order).toEqual(['a', 'b']);
    now += 999;
    expect(files.scan(link('b'))).toBe(other);
    now += 1;
    expect(files.scan(link('b'))).not.toBe(other);
  });
});

describe('stillScanned', () => {
  it('is true only for the same bytes, still in a ticked folder and behind no symlink', async () => {
    const rel = at('a', '2026-01-01', 'x');
    put(rel, 'one');
    const file = { path: `reports/${rel}`, hash: sha('one') };
    const is = () => stillScanned(link('a'), file);
    expect(await is()).toBe(true);
    expect(await stillScanned(link('other'), file)).toBe(false);
    put(rel, 'two');
    expect(await is()).toBe(false);
    rmSync(join(root, rel));
    expect(await is()).toBe(false);
    put('copy.md', 'one', tmp);
    symlinkSync(join(tmp, 'copy.md'), join(root, rel));
    expect(await is()).toBe(false);
    rmSync(join(root, 'a/2026-01'), { recursive: true });
    put('2026-01-01/2026-01-01-x.md', 'one', tmp);
    mkdirSync(join(root, 'a/2026-01'));
    symlinkSync(join(tmp, '2026-01-01'), join(root, 'a/2026-01/2026-01-01'));
    expect(await is()).toBe(false);
    // the same bytes under a path that is not a report's, or names another root, are not it
    const real = at('a', '2026-02-02', 'x');
    for (const p of [real, 'a/x/2026-02-02/2026-02-02-x.md', 'a/2026-02/x/x-x.md', 'a/2026-02/2026-02-02/x.md']) put(p, 'one');
    const same = (path: string) => stillScanned(link('a'), { ...file, path });
    expect(await same(`reports/${real}`)).toBe(true);
    for (const path of [`other/${real}`, `reports/${real}/more`, 'reports/a/x/2026-02-02/2026-02-02-x.md', 'reports/a/2026-02/x/x-x.md', 'reports/a/2026-02/2026-02-02/x.md']) expect(await same(path), path).toBe(false);
  });
});

it('counts a folder by its names alone, with the scan\'s shape rules and no symlink, and opens no file', async () => {
  put(at('a', '2026-01-02', 'x'), 'x');
  put(at('a', '2026-02-03', 'y'), 'y');
  put('a/2026-02/2026-02-03/notes.md', 'not dated');
  put('a/drafts/2026-02-03/2026-02-03-m.md', 'not a month');
  const out = join(tmp, 'outside');
  put(at('o', '2026-03-04', 'secret'), 'secret', out);
  symlinkSync(join(out, 'o'), join(root, 'linked'));
  symlinkSync(join(out, 'o/2026-03'), join(root, 'a/2026-03'));
  symlinkSync(join(out, at('o', '2026-03-04', 'secret')), join(root, 'a/2026-02/2026-02-03/2026-02-03-link.md'));
  let opened = 0;
  hook.onRead = () => opened++;
  const counts = await countReports(link('a', 'linked', 'gone').roots);
  hook.onRead = undefined;
  expect([...counts]).toEqual([['reports/a', 2]]);
  expect(opened).toBe(0);
});
