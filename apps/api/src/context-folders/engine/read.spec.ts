import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { read } from './read';
import { redactLines } from './redact';
import { buildFixture, mkTree } from './test/fixture';

// passthrough to the real fs/promises whose `open` a test can bend for one call
const bend = vi.hoisted(() => ({ fhStat: undefined as undefined | ((st: any) => any) }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...a: any[]) => {
      const fh = await (real.open as any)(...a);
      if (!bend.fhStat) return fh;
      return new Proxy(fh, { get: (t, k) => (k === 'stat' ? async () => bend.fhStat!(await t.stat()) : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    },
  };
});

let fx: Awaited<ReturnType<typeof buildFixture>>;
const NF = 'not found';
beforeAll(async () => {
  fx = await buildFixture();
  const w = async (rel: string, body: string) => { await mkdir(join(fx.plain, rel, '..'), { recursive: true }); await writeFile(join(fx.plain, rel), body); };
  await w('big/lines.md', Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  await w('big/long.md', 'first\n' + 'word '.repeat(20_000) + '\nlast\n'); // a 100 KB line
  await w('big/crlf.md', 'one\r\ntwo\r\n\r\nfour');
  await w('big/cjk.md', Array.from({ length: 40 }, () => 'あ'.repeat(1000)).join('\n') + '\n'); // 3,000 bytes a line
  await w('big/pem.md', 'intro\n-----BEGIN PRIV' + 'ATE KEY-----\nAAAA\nBBBB\n-----END PRIVATE KEY-----\nafter\n');
  await w('big/empty.md', '');
  await w('big/words.md', 'first\n' + 'abcdefghijk '.repeat(9000) + '\nlast\n');
  await w('big/pem-late.md', 'y '.repeat(2100) + '-----BEGIN PRIV' + 'ATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\nafter\n');
  await w('big/mail-late.md', 'y '.repeat(2100) + 'jane@example.com\n');
  await w('big/mail.md', 'write to jane@example.com\n');
  await w('sw/h.md', 'hello sw/h.md\n');
});
afterAll(() => fx.cleanup());

describe('what may be read', () => {
  it('reads a visible file whole', async () => {
    expect(await read(fx.plain, 'all', 'pub/a.md')).toEqual({ path: 'pub/a.md', text: 'hello pub/a.md', from: 1, to: 1, totalLines: 1, next: null });
  });
  it.each(['../x', 'pub/../pub/a.md', '/etc/hostname', 'link-out', 'link-hid/h.md', '.hidden/h.md', 'evil.md', 'dir.md/h.md', 'pipe.md', 'big.md', 'secret.md', 'nope.md', 'pub', '', 'pub/a.md\0', 'x'.repeat(1025), `${'a/'.repeat(600)}b.md`])('refuses %j', async (p) => {
    await expect(read(fx.plain, 'all', p)).rejects.toThrow(NF);
  });
  it('refuses a file outside include', async () => {
    await expect(read(fx.plain, ['inc'], 'pub/a.md')).rejects.toThrow(NF);
    expect((await read(fx.plain, ['inc'], 'inc/i.md')).text).toBe('hello inc/i.md');
  });
  it('refuses the newline-named and colon-named neighbours it was not asked for', async () => {
    await expect(read(fx.plain, 'all', 'priv\ninc/x.md')).rejects.toThrow(NF);
    await expect(read(fx.plain, 'all', 'x\nvis.md')).rejects.toThrow(NF);
    expect((await read(fx.plain, 'all', 'p:12:q.md')).text).toBe('hello p:12:q.md');
  });
  it('a FIFO is refused at once, without blocking', async () => {
    const t0 = Date.now();
    await expect(read(fx.plain, 'all', 'pipe.md')).rejects.toThrow(NF);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('a path is not a symlinked root problem: a root given through a symlink still reads', async () => {
    await symlink(fx.plain, join(fx.outside, 'rootlink'));
    expect((await read(join(fx.outside, 'rootlink'), 'all', 'pub/a.md')).text).toBe('hello pub/a.md');
  });
});

describe('open-time guards', () => {
  it('a file that grew past 1 MB since it was listed is refused', async () => {
    bend.fhStat = (st) => Object.assign(Object.create(st), { size: 1_048_577 });
    try { await expect(read(fx.plain, 'all', 'pub/a.md')).rejects.toThrow(NF); } finally { bend.fhStat = undefined; }
  });
  it('exactly 1 MB is allowed', async () => {
    bend.fhStat = (st) => Object.assign(Object.create(st), { size: 1_048_576 });
    try { expect((await read(fx.plain, 'all', 'pub/a.md')).text).toBe('hello pub/a.md'); } finally { bend.fhStat = undefined; }
  });
  it('a directory that the listing named is refused (not a regular file)', async () => {
    bend.fhStat = (st) => Object.assign(Object.create(st), { isFile: () => false });
    try { await expect(read(fx.plain, 'all', 'pub/a.md')).rejects.toThrow(NF); } finally { bend.fhStat = undefined; }
  });
});

describe('a swapper racing the reads', () => {
  it('500 reads of each racing name never return outside or hidden content', async () => {
    await mkdir(join(fx.plain, '.t'), { recursive: true });
    const script = join(fx.outside, 'swap.mjs');
    await writeFile(script, `
import { renameSync, symlinkSync, writeFileSync, rmSync, linkSync } from 'node:fs';
const [root, outside] = process.argv.slice(2);
const a = root + '/pub/a.md';
for (let i = 0; ; i++) {
  const tmp = root + '/.t/x' + (i % 2);
  rmSync(tmp, { force: true });
  const s = i % 4;
  if (s === 3) linkSync(root + '/.t/fifo', tmp); else if (s === 0) writeFileSync(tmp, 'hello pub/a.md\\n'); else symlinkSync(s === 1 ? outside + '/o.md' : '../.hidden/h.md', tmp);
  renameSync(tmp, a);
  // the folder sw becomes a symlink to .hidden and back
  renameSync(root + '/sw', root + '/sw.real');
  symlinkSync('.hidden', root + '/sw');
  rmSync(root + '/sw');
  renameSync(root + '/sw.real', root + '/sw');
}`);
    execFileSync('mkfifo', [join(fx.plain, '.t/fifo')]); // a hard link to it replaces a.md now and then
    const child = spawn(process.execPath, [script, fx.plain, fx.outside], { stdio: 'ignore' });
    const seen = { legit: 0, refused: 0, leaked: [] as string[] };
    try {
      const one = async (p: string, ok: string) => {
        try {
          const r = await read(fx.plain, 'all', p);
          if (r.text === ok) seen.legit++; else seen.leaked.push(`${p}: ${r.text}`);
        } catch (e: any) { if (e.message === NF || e.message === 'rg failed') seen.refused++; else throw e; } // rg can fail outright when the tree moves under its walk
      };
      for (let i = 0; i < 500; i += 5) await Promise.all(Array.from({ length: 5 }, () => Promise.all([one('pub/a.md', 'hello pub/a.md'), one('sw/h.md', 'hello sw/h.md')])));
    } finally { child.kill('SIGKILL'); }
    expect(seen.leaked).toEqual([]);
    expect(seen.legit).toBeGreaterThan(0);   // the swapper does sometimes leave the real file
    expect(seen.refused).toBeGreaterThan(0); // and the race is real: some reads hit the swapped state
  }, 120_000);
});

describe('partial reads', () => {
  it('1,000 lines paged by 400 are 400/400/200 and the last has no next', async () => {
    const a = await read(fx.plain, 'all', 'big/lines.md', 1, 400);
    expect([a.from, a.to, a.totalLines, a.next]).toEqual([1, 400, 1000, 401]);
    expect(a.text.split('\n')[0]).toBe('line 1');
    const b = await read(fx.plain, 'all', 'big/lines.md', 401, 400);
    expect([b.from, b.to, b.next]).toEqual([401, 800, 801]);
    const c = await read(fx.plain, 'all', 'big/lines.md', 801, 400);
    expect([c.from, c.to, c.totalLines, c.next]).toEqual([801, 1000, 1000, null]);
    expect(c.text.split('\n').length).toBe(200);
    expect(c.text.endsWith('line 1000')).toBe(true);
  });
  it('the default is 200 lines; a limit that lands on the last line has no next', async () => {
    const d = await read(fx.plain, 'all', 'big/lines.md');
    expect([d.from, d.to, d.next]).toEqual([1, 200, 201]);
    expect((await read(fx.plain, 'all', 'big/lines.md', 901, 100)).next).toBeNull();
    expect((await read(fx.plain, 'all', 'big/lines.md', 900, 100)).next).toBe(1000);
    expect((await read(fx.plain, 'all', 'big/lines.md', 900, 99)).next).toBe(999);
  });
  it.each([[0, 10], [-5, 10], [1.5, 10], [1, 0], [1, 401], [1, -1], [1, 2.5], [NaN, 10], [1, NaN]])('offset %s limit %s is an error', async (o, l) => {
    await expect(read(fx.plain, 'all', 'big/lines.md', o, l)).rejects.toThrow('offset must be ≥ 1 and limit 1-400');
  });
  it('limit 1 and 400 are accepted', async () => {
    expect((await read(fx.plain, 'all', 'big/lines.md', 1, 1)).text).toBe('line 1');
    expect((await read(fx.plain, 'all', 'big/lines.md', 1, 400)).to).toBe(400);
  });
  it('offset past the end is an empty page', async () => {
    expect(await read(fx.plain, 'all', 'big/lines.md', 1001)).toEqual({ path: 'big/lines.md', text: '', from: 1001, to: 1000, totalLines: 1000, next: null });
    expect((await read(fx.plain, 'all', 'big/lines.md', 5000)).text).toBe('');
  });
  it('an empty file has no lines', async () => {
    expect(await read(fx.plain, 'all', 'big/empty.md')).toMatchObject({ text: '', totalLines: 0, next: null });
  });
  it('a 100 KB line is cut at about 4,000 chars and the page goes on', async () => {
    const r = await read(fx.plain, 'all', 'big/long.md');
    const [first, long, last] = r.text.split('\n');
    expect(first).toBe('first');
    expect(long!.endsWith(' [line cut]')).toBe(true);
    expect(long!.length).toBeGreaterThan(3900);
    expect(long!.length).toBeLessThanOrEqual(4011);
    expect(last).toBe('last');
    expect(r.totalLines).toBe(3);
  });
  it('a long line is cut at the last whitespace before 4,000 chars, so it ends on a whole word', async () => {
    const [, long] = (await read(fx.plain, 'all', 'big/words.md')).text.split('\n');
    expect(long!.endsWith('abcdefghijk [line cut]')).toBe(true);
    const body = long!.slice(0, -' [line cut]'.length);
    expect(body.length).toBeLessThanOrEqual(4000);
    expect(body.length).toBeGreaterThan(3900);
    expect(body.split(' ').every((w) => w === 'abcdefghijk')).toBe(true);
  });
  it('a secret past the cut is not shown, and a PEM that begins past char 4,000 still hides its block', async () => {
    expect((await read(fx.plain, 'all', 'big/pem-late.md')).text).toBe('[hidden] [line cut]\n[hidden]\n[hidden]\nafter');
    const m = (await read(fx.plain, 'all', 'big/mail-late.md')).text;
    expect(m).not.toContain('jane');
    expect(m.endsWith(' [line cut]')).toBe(true);
  });
  it('CRLF endings lose the carriage return, including a blank line', async () => {
    const r = await read(fx.plain, 'all', 'big/crlf.md');
    expect(r.text).toBe('one\ntwo\n\nfour');
    expect(r.totalLines).toBe(4);
    expect(r.text).not.toContain('\r');
  });
  it('a CJK page stops at 40 KB of bytes and continues', async () => {
    const r = await read(fx.plain, 'all', 'big/cjk.md', 1, 400);
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(40_000);
    expect(Buffer.byteLength(r.text)).toBeGreaterThan(36_000);
    expect(r.to).toBe(13); // 13 lines x 3,001 bytes
    expect(r.next).toBe(14);
    expect((await read(fx.plain, 'all', 'big/cjk.md', 14, 400)).from).toBe(14);
  });
  it('a page starting inside a PEM block shows only [hidden] lines', async () => {
    expect((await read(fx.plain, 'all', 'big/pem.md', 3, 2)).text).toBe('[hidden]\n[hidden]');
    expect((await read(fx.plain, 'all', 'big/pem.md', 3, 3)).text).toBe('[hidden]\n[hidden]\n[hidden]');
    expect((await read(fx.plain, 'all', 'big/pem.md')).text).toBe('intro\n[hidden]\n[hidden]\n[hidden]\n[hidden]\nafter');
  });
  it('lines are redacted', async () => {
    expect((await read(fx.plain, 'all', 'big/mail.md')).text).toBe('write to [hidden]');
  });
});

describe('files with NUL bytes or a UTF-16/32 BOM are refused', () => {
  it('read says not found; a UTF-8 BOM file still reads', async () => {
    const mail = 'jo' + '@example.com';
    const t = await mkTree({});
    const u16 = Buffer.from('findme ' + mail + '\n', 'utf16le');
    const files: Record<string, Buffer> = {
      'u16le.md': Buffer.concat([Buffer.from([0xff, 0xfe]), u16]),
      'u16be.md': Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(u16).swap16()]),
      'nul.md': Buffer.from('findme ' + mail + '\0\n'),
      'u8bom.md': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('findme fine\n')]),
    };
    for (const [n, b] of Object.entries(files)) await writeFile(join(t.root, n), b);
    for (const n of ['u16le.md', 'u16be.md', 'nul.md']) await expect(read(t.root, 'all', n)).rejects.toThrow('not found');
    await expect(read(t.root, 'all', 'u8bom.md')).resolves.toMatchObject({ totalLines: 1 });
    await t.cleanup();
  });
});

describe('a UTF-16 BOM file with no NUL byte (CJK only) is refused by its BOM alone', () => {
  // no newline: it would encode with a NUL byte and the NUL check would refuse the file on its own
  const cjk = Buffer.from('\u65e5\u672c\u8a9e\u306e\u30c6\u30b9\u30c8', 'utf16le');
  it.each([['u16le-cjk.md', Buffer.concat([Buffer.from([0xff, 0xfe]), cjk])], ['u16be-cjk.md', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(cjk).swap16()])]] as const)('read refuses %s', async (n, b) => {
    expect(b.includes(0)).toBe(false);
    const t = await mkTree({});
    await writeFile(join(t.root, n), b);
    await expect(read(t.root, 'all', n)).rejects.toThrow('not found');
    await t.cleanup();
  });
});

describe('a page that starts mid-file', () => {
  it('hides what the earlier lines opened (key block, secret table) exactly as the whole-file redaction does', async () => {
    const pad = Array.from({ length: 30 }, (_, i) => `pad ${i}`);
    const lines = [
      ...pad,
      '-----BEGIN ' + 'PRIVATE KEY-----', 'AAAA', 'BBBB', 'CCCC', '-----END ' + 'PRIVATE KEY-----',
      'between', '| name | pass' + 'word |', '| --- | --- |', '| a | s3' + 'cret-one |', '| b | s3' + 'cret-two |', '', 'after', 'x'.repeat(4500) + ' tail',
    ];
    await mkdir(join(fx.plain, 'big'), { recursive: true });
    await writeFile(join(fx.plain, 'big/mid.md'), lines.join('\n') + '\n');
    const whole = redactLines(lines);
    for (const [offset, limit] of [[32, 3], [33, 2], [37, 400], [38, 1], [40, 2], [41, 5], [1, 400], [lines.length, 5]] as const) {
      const r = await read(fx.plain, 'all', 'big/mid.md', offset, limit);
      expect(r.text).toBe(whole.slice(offset - 1, offset - 1 + limit).join('\n'));
    }
    const inKey = await read(fx.plain, 'all', 'big/mid.md', 32, 2);
    expect(inKey.text).toBe('[hidden]\n[hidden]');
    expect((await read(fx.plain, 'all', 'big/mid.md', 40, 2)).text).not.toContain('s3' + 'cret');
  });
});
