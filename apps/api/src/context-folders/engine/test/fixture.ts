import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Builds two copies of one tree (a git work tree and a plain dir) under a fresh temp dir,
// plus an `outside` dir that symlinks point at. Nothing is created outside the temp dir.
async function populate(dir: string, outside: string): Promise<void> {
  const w = async (rel: string, body = `hello ${rel}\n`) => {
    await mkdir(join(dir, rel, '..'), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  await w('pub/a.md');
  await w('pub/b.MD');
  await w('pub/c.txt');
  await w('pub/d.json');
  await w('.gitignore', 'secret.md\nsnapshots/\n');
  await w('secret.md');
  await w('snapshots/dump.txt');
  await w('.hidden/h.md');
  await w('node_modules/x.md');
  await w('big.md', 'x'.repeat(1_200_000));
  await w('priv/p.md');
  await w('inc/i.md');
  await w('.ignore', '!snapshots/\n');
  await w('p:12:q.md');
  await w('n.md:1:z.md');
  await w('x\nvis.md');
  await w('priv\ninc/x.md');
  for (let b = 0x80; b <= 0x8b; b++) {
    // a lone continuation byte is invalid UTF-8; the name is written as raw bytes
    await writeFile(Buffer.concat([Buffer.from(dir + '/n'), Buffer.from([b]), Buffer.from('.md')]), 'bad\n');
  }
  execFileSync('mkfifo', [join(dir, 'pipe.md')]);
  await symlink(join(outside, 'o.md'), join(dir, 'link-out'));
  await symlink('.hidden', join(dir, 'link-hid'));
  // same, but with a visible extension, so only rg (not the name rule) can exclude them
  await symlink(join(outside, 'o.md'), join(dir, 'evil.md'));
  await symlink('.hidden', join(dir, 'dir.md'));
}

export async function buildFixture(): Promise<{ git: string; plain: string; outside: string; cleanup(): Promise<void> }> {
  const base = await mkdtemp(join(tmpdir(), 'rmcp-fix-'));
  const git = join(base, 'git');
  const plain = join(base, 'plain');
  const outside = join(base, 'outside');
  for (const d of [git, plain, outside]) await mkdir(d);
  await writeFile(join(outside, 'o.md'), 'outside\n');
  // a .rgignore in the parent dir: rg would honour it unless --no-ignore-dot is given
  await writeFile(join(base, '.rgignore'), 'inc/\n');
  await populate(git, outside);
  await populate(plain, outside);
  execFileSync('git', ['init', '-q'], { cwd: git });
  return { git, plain, outside, cleanup: () => rm(base, { recursive: true, force: true }) };
}

// A throwaway plain tree from {relative path: body}, at <realpath temp>/tree; cleanup removes the temp parent.
export async function mkTree(files: Record<string, string>): Promise<{ root: string; cleanup(): Promise<void> }> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'rmcp-tree-')));
  const root = join(base, 'tree');
  await mkdir(root);
  await fill(root, files);
  return { root, cleanup: () => rm(base, { recursive: true, force: true }) };
}

async function fill(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, body] of Object.entries(files)) {
    await mkdir(join(root, rel, '..'), { recursive: true });
    await writeFile(join(root, rel), body);
  }
}

// One root per [name, files] pair at <realpath temp>/<name>; cleanup removes the temp parent.
export async function mkRoots(spec: [string, Record<string, string>][]): Promise<{ roots: { name: string; dir: string }[]; cleanup(): Promise<void> }> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'rmcp-roots-')));
  const roots = [];
  for (const [name, files] of spec) {
    const dir = join(base, name);
    await mkdir(dir);
    await fill(dir, files);
    roots.push({ name, dir });
  }
  return { roots, cleanup: () => rm(base, { recursive: true, force: true }) };
}

// Does a sealed cursor carry any of `tokens` (each at least 5 bytes)?
// Looks for each token as plain text, hex text, and base64url text at any of the 3 byte alignments, in the decoded bytes and in the cursor string.
// Chance matches: decoded bytes (256 symbols) below 1e-9 for 5 bytes; cursor string (64 symbols) about length x 64^-k for k matching characters,
// so every base64url needle is at least 6 characters (5 bytes at any shift; below 2e-9 for 100 characters) and a plain 5-character token is below 1e-7.
// A fixed 4-character probe like '4064' is valid hex and matches random ciphertext about once in 500 runs; this cannot.
export function cursorLeaks(cursor: string, tokens: string[]): string[] {
  const hay = [Buffer.from(cursor, 'base64url'), Buffer.from(cursor)];
  const hits: string[] = [];
  for (const t of tokens) {
    if (Buffer.byteLength(t) < 5) throw new Error(`token too short to be a sound probe: ${t}`);
    const needles: [string, string][] = [['utf8', t], ['hex', Buffer.from(t).toString('hex')]];
    // base64url of the token after s unknown bytes: drop the characters the unknown bytes touch and a last character that needs the next byte.
    for (let s = 0; s < 3; s++) {
      const n = s + Buffer.byteLength(t);
      const core = Buffer.concat([Buffer.alloc(s), Buffer.from(t)]).toString('base64url').slice(Math.ceil((8 * s) / 6), Math.floor((8 * n) / 6));
      needles.push([`base64url+${s}`, core]);
    }
    for (const [enc, needle] of needles) if (hay.some((h) => h.includes(needle))) hits.push(`${t} (${enc})`);
  }
  return hits;
}

// CPU time of this thread in ms, not wall clock. Per-call CPU is divided by a reference workload timed here, so core speed cancels; a red on a much slower or emulated machine is less likely, not impossible.
export const cpuMs = (): number => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000; };
let refMs = 0;
export const reference = (): number => refMs ||= Math.min(...[0, 1, 2].map(() => {
  const s = 'ab-cd.ef '.repeat(450); let n = 0; const t = cpuMs();
  do { s.replace(/\b[\w.-]{1,40}x/g, ''); n++; } while (cpuMs() - t < 20);
  return (cpuMs() - t) / n;
}));
export const CALL_BOUND = 300;
