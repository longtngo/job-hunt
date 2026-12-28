// What .githooks/pre-commit runs: checks of what is about to be committed (the index, not the files on disk).
// Blocks: lint errors, a migration of main that this branch changes, a broken migration journal, schema drift,
// an index that changed during the checks.
// Reports, without blocking: fewer tests or assertions, a weaker assertion, an export nothing uses.
// A clean commit prints nothing. The diff checks take two revisions, so they can be run over history too.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { SOURCE, unusedExports } from './unused-exports.mjs';

const CODE = /\.[cm]?[jt]sx?$/;
const SPEC = /\.(spec|test)\.[cm]?[jt]sx?$/;
const SCHEMA = 'apps/api/src/db/schema.ts';
const DRIZZLE = 'apps/api/drizzle/';
const CONFIG = 'apps/api/drizzle.config.ts';
// schema.ts builds its SQL from constants of the shared library.
const SHARED = 'libs/shared/src/';
const JOURNAL = `${DRIZZLE}meta/_journal.json`;
const MIGRATION = /^apps\/api\/drizzle\/(\d+_[^/]*\.sql|meta\/\d+_snapshot\.json)$/;
const SWEEP_AFTER_MS = 3_600_000; // a run takes seconds; a snapshot this old was left by a killed one

/** git in `root`, with the caller's environment: in a hook, GIT_INDEX_FILE says which index is being committed. */
const git = (root, args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 1 << 29, stdio: ['pipe', 'pipe', 'pipe'] });
/** The object a name stands for, or null when there is none. */
const resolve = (root, name) => {
  try { return git(root, ['rev-parse', '-q', '--verify', name]).toString().trim(); } catch (e) { if (e.status === 1) return null; throw e; }
};
/** The commits two revisions both come from: none for unrelated histories. */
const forks = (root, a, b) => {
  try { return git(root, ['merge-base', '--all', a, b]).toString().split('\n').filter(Boolean); } catch (e) { if (e.status === 1) return []; throw e; }
};
const split = (out) => out.toString().split('\0').filter(Boolean);
const lines = (text) => text.trim().replaceAll('\n', '\n    ');
/** A path as printed: quoted when it has anything that could be read as something else. */
const named = (path) => (/^[\w./@-]+$/.test(path) ? path : JSON.stringify(path));
/** A path as pasted into a shell. */
const quoted = (path) => `'${path.replaceAll("'", `'\\''`)}'`;

/** path → { mode, oid } of a revision, or of the index when there is none. */
export function tree(root, rev) {
  const out = split(git(root, rev ? ['ls-tree', '-r', '-z', '--full-tree', rev] : ['ls-files', '-s', '-z']));
  return new Map(out.map((entry) => {
    const tab = entry.indexOf('\t');
    const meta = entry.slice(0, tab).split(' ');
    return [entry.slice(tab + 1), { mode: meta[0], oid: meta[rev ? 2 : 1] }];
  }));
}

/** The text of each object, in one git process. */
function texts(root, oids) {
  if (!oids.length) return [];
  const out = git(root, ['cat-file', '--batch'], oids.join('\n'));
  let at = 0;
  return oids.map(() => {
    const start = out.indexOf('\n', at) + 1;
    const size = Number(out.toString('utf8', at, start - 1).split(' ')[2]);
    at = start + size + 1;
    return out.toString('utf8', start, start + size);
  });
}

/** The paths that differ between `from` and `to` (the index when there is none). */
export function changed(root, from, to) {
  return split(git(root, ['diff', ...(to ? [] : ['--cached']), '--name-only', '--no-renames', '-z', from, ...(to ? [to] : []), '--']));
}

/**
 * A migration (or its snapshot) of main (`base`) that `next` changes or drops, and that this branch has had as main
 * has it, in one of `had`: it may have run on real data. Without that it is the branch's own file of the same number.
 */
export function migrations(paths, base, next, had) {
  return paths.filter((p) => MIGRATION.test(p) && base.has(p) && base.get(p).oid !== next.get(p)?.oid
    && had.some((t) => t.get(p)?.oid === base.get(p).oid));
}

/** What is wrong with the journal's text, given the names of the .sql files beside it. */
export function journal(text, sql) {
  let entries;
  try {
    entries = JSON.parse(text).entries;
    if (!entries.every((e) => typeof e.tag === 'string' && Number.isFinite(e.when))) throw new Error('an entry has no tag or no "when"');
  } catch (e) {
    return [`it cannot be read: ${e.message}`];
  }
  const tags = new Set(entries.map((e) => e.tag)), files = new Set(sql);
  return [
    // drizzle skips, without a word, a migration older than the newest one a database has run.
    ...entries.filter((e, i) => i && !(e.when > entries[i - 1].when)).map((e) => `${named(e.tag)} has a "when" no later than the entry before it, so databases would skip it`),
    ...[...tags].filter((t) => !files.has(t)).map((t) => `it lists ${named(t)}, but ${named(`${t}.sql`)} is not committed`),
    ...[...files].filter((f) => !tags.has(f)).map((f) => `${named(`${f}.sql`)} is not listed in it`),
  ];
}

const TEST = /^\s*(?:it|test)(?:\.each)?\s*\(|^\s*(?:it|test)\.each/gm;
const EXPECT = /\bexpect(?:\.poll|\.soft)?\(|\bassert(?:\.\w+)?\(/g;
// An assertion on one line, by its subject: expect(<subject>).<matcher>(
const STRICT = /\bexpect(?:\.soft)?\((.*)\)\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength|toHaveBeenCalledWith|toThrow)\(/g;
const WEAK = /\bexpect(?:\.soft)?\((.*)\)\.(?:toBeTruthy|toBeDefined|toBeFalsy)\(\)/g;
const count = (text, what) => text.match(what)?.length ?? 0;
const subjects = (text, what) => [...text.matchAll(what)].map((m) => m[1]);
const times = (list, one) => list.filter((x) => x === one).length;

/** Whether some subject lost a strict assertion and got a weak one. */
function weakened({ before, after }) {
  const [was, is] = [before, after].map((text) => ({ strict: subjects(text, STRICT), weak: subjects(text, WEAK) }));
  return is.weak.some((x) => times(is.weak, x) > times(was.weak, x) && times(is.strict, x) < times(was.strict, x));
}

/** Notes on what a change took from the tests. `specs`: [{ path, before, after }]. Counted over all of them, so a moved test is no loss. */
export function testNotes(specs) {
  const notes = [[TEST, 'tests'], [EXPECT, 'assertions']].flatMap(([what, word]) => {
    const total = (side) => specs.reduce((n, s) => n + count(s[side], what), 0);
    const was = total('before'), is = total('after');
    if (is >= was) return [];
    const lost = specs.filter((s) => count(s.after, what) < count(s.before, what)).map((s) => named(s.path));
    const where = lost.length > 3 ? `${lost.slice(0, 3).join(', ')} and ${lost.length - 3} more` : lost.join(', ');
    return [`fewer ${word}: ${was} -> ${is}, in ${where}. Fix: put them back, or say in your report which went and why.`];
  });
  return notes.concat(specs.filter(weakened).map((s) => `${named(s.path)}: a strict assertion became toBeTruthy, toBeDefined or toBeFalsy. Fix: assert the value.`));
}

/**
 * The checks that need only git: what is wrong with going from `from` to `to` (the index when there is none).
 * `base`: the revision whose migrations may not change. `had`: what the branch has had. `paths`: what to judge.
 */
export function diffChecks(root, { from, to, base = from, had = [from], paths = changed(root, from, to) }) {
  const was = tree(root, from), next = tree(root, to);
  const blocks = migrations(paths, tree(root, base), next, had.map((rev) => tree(root, rev))).map((p) => ({
    what: `an existing migration was ${next.has(p) ? 'edited' : 'deleted'}. It may have run on real data.`,
    where: named(p),
    fix: `git --literal-pathspecs restore --source=${base.slice(0, 40)} --staged --worktree -- ${quoted(p)}, then change the schema with a new migration.`,
  }));
  const drift = paths.some((p) => p === SCHEMA || p === CONFIG || p.startsWith(DRIZZLE)
    || (p.startsWith(SHARED) && CODE.test(p) && !SPEC.test(p)));
  if (drift) {
    const sql = [...next.keys()].filter((p) => p.startsWith(DRIZZLE) && p.endsWith('.sql')).map((p) => p.slice(DRIZZLE.length, -4));
    const text = next.has(JOURNAL) ? texts(root, [next.get(JOURNAL).oid])[0] : '';
    for (const what of journal(text, sql)) {
      blocks.push({ what, where: JOURNAL, fix: 'git add apps/api/drizzle if a file was forgotten; else delete your own migration, its snapshot and its entry, and generate it again.' });
    }
  }
  const specs = paths.filter((p) => SPEC.test(p));
  const sides = [was, next].map((t) => {
    const found = specs.filter((p) => t.has(p));
    const read = texts(root, found.map((p) => t.get(p).oid));
    return new Map(found.map((p, i) => [p, read[i]]));
  });
  const notes = testNotes(specs.map((path) => ({ path, before: sides[0].get(path) ?? '', after: sides[1].get(path) ?? '' })));
  return { blocks, notes, drift, next };
}

/** A note for each export in `paths` that nothing in the sources of `next` uses. */
export function unusedNotes(root, next, paths) {
  const judged = new Set(paths);
  if (!paths.some((p) => SOURCE.test(p) && next.has(p))) return [];
  const sources = [...next.keys()].filter((p) => SOURCE.test(p) && next.get(p).mode.startsWith('100'));
  const read = texts(root, sources.map((p) => next.get(p).oid));
  return unusedExports(sources.map((p, i) => [p, read[i]])).filter((u) => judged.has(u.file))
    .map((u) => `${named(u.file)}:${u.line}: nothing uses the export ${u.name}. Fix: delete it, or commit what uses it (the tests of scripts fail on it).`);
}

/** A tool that a signal ended said nothing about the code. */
const stopped = (tool, signal) => ({ what: `${tool} was stopped (${signal}), so nothing was checked`, where: 'the whole commit', fix: 'commit again.' });

/** Runs a tool with no GIT_* variables (they would point it at this repository, not the snapshot) and in plain text. */
function run(command, args, cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env: { ...env, NX_DAEMON: 'false', FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { out += d; });
    child.once('error', (e) => done({ status: 127, out: String(e) }));
    child.once('close', (status, signal) => done({ status: status ?? signal, out }));
  });
}

async function lint(root, snapshot, files) {
  const { status, out } = await run(join(root, 'node_modules/.bin/eslint'), ['--flag', 'v10_config_lookup_from_file', '--no-warn-ignored', '--quiet',
    // It needs the Nx project graph, and without one says so at length and checks nothing. `nx lint` still runs it.
    '--rule', '@nx/enforce-module-boundaries: off', '--', ...files], snapshot);
  if (status === 0) return [];
  if (typeof status === 'string') return [stopped('eslint', status)];
  const found = lines(out.replaceAll(`${snapshot}/`, ''));
  return [status === 1
    ? { what: 'lint errors', where: found, fix: 'correct them, then git add the files.' }
    : { what: `eslint broke (exit ${status}), so nothing was linted`, where: found, fix: 'pnpm install --frozen-lockfile, or correct the eslint config.' }];
}

const IN_A_TERMINAL = `(cd apps/api && (sleep 5; printf '\\033[B\\r') | timeout 60 script -qec 'npx drizzle-kit generate --name short_name' /dev/null)`;

async function schemaDrift(root, snapshot) {
  const folder = join(snapshot, DRIZZLE);
  const sql = () => readdirSync(folder).filter((f) => f.endsWith('.sql'));
  const before = new Set(sql());
  const { status, out } = await run(join(root, 'node_modules/.bin/drizzle-kit'), ['generate', '--name=drift'], join(snapshot, 'apps/api'));
  if (typeof status === 'string') return [stopped('drizzle-kit', status)];
  const added = sql().filter((f) => !before.has(f));
  // Only its own words are a pass: on a renamed column or a syntax error it writes nothing and still exits 0.
  if (status === 0 && !added.length && out.includes('No schema changes, nothing to migrate')) return [];
  const again = 'If the migration exists: git add apps/api/drizzle. After a rebase, first delete your own migration, its snapshot and its journal entry: the bare command would add what main added a second time.';
  return [added.length
    ? { what: 'the schema changed and no migration is committed for it', where: SCHEMA, fix: `cd apps/api && npx drizzle-kit generate --name short_name, then git add drizzle. ${again}` }
    : { what: `drizzle-kit could not tell that the migrations match the schema (exit ${status})`, where: lines(out.replaceAll(`${snapshot}/`, '')), fix: `cd apps/api && npx drizzle-kit generate --name short_name in a real terminal (a renamed column asks a question there). An agent can give it one and answer, from the repository root (\\033[B is "rename"; leave it out for "new column"): ${IN_A_TERMINAL} . ${again} If it did not start: pnpm install --frozen-lockfile.` }];
}

/** Lint and drift, side by side, on a copy of the index in this worktree's own git folder. */
async function onSnapshot(root, files, drift) {
  const needed = [files.length && 'eslint', drift && 'drizzle-kit'].filter(Boolean);
  if (!needed.length) return [];
  const missing = needed.filter((tool) => !existsSync(join(root, 'node_modules/.bin', tool)));
  if (missing.length) return [{ what: `${missing.join(' and ')} not installed, so the code cannot be checked`, where: root, fix: 'pnpm install --frozen-lockfile' }];
  const gitDir = git(root, ['rev-parse', '--absolute-git-dir']).toString().trim();
  for (const name of readdirSync(gitDir).filter((n) => n.startsWith('commit-checks-'))) {
    const age = Date.now() - (statSync(join(gitDir, name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > SWEEP_AFTER_MS) rmSync(join(gitDir, name), { recursive: true, force: true });
  }
  const snapshot = mkdtempSync(join(gitDir, 'commit-checks-'));
  try {
    git(root, ['checkout-index', '-a', '--ignore-skip-worktree-bits', `--prefix=${snapshot}/`]);
    symlinkSync(join(root, 'node_modules'), join(snapshot, 'node_modules'));
    return (await Promise.all([files.length ? lint(root, snapshot, files) : [], drift ? schemaDrift(root, snapshot) : []])).flat();
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

async function main() {
  const root = git('.', ['rev-parse', '--show-toplevel']).toString().replace(/\n$/, '');
  const index = () => git(root, ['ls-files', '-s', '-z']);
  const judged = index();
  const born = resolve(root, 'HEAD');
  const head = born ?? git(root, ['hash-object', '-t', 'tree', '--stdin'], '').toString().trim();
  const base = resolve(root, 'refs/remotes/origin/main') ?? resolve(root, 'refs/heads/main') ?? head;
  const merged = resolve(root, 'MERGE_HEAD');
  let paths = changed(root, head);
  // In a merge, what either side already had was judged there: only what differs from both is new.
  if (merged) { const other = new Set(changed(root, merged)); paths = paths.filter((p) => other.has(p)); }
  const had = [head, ...(born ? forks(root, born, base) : []), ...(merged ? [merged] : [])];
  const { blocks, notes, drift, next } = diffChecks(root, { from: head, base, had, paths });
  notes.push(...unusedNotes(root, next, paths));
  const files = paths.filter((p) => CODE.test(p) && next.get(p)?.mode.startsWith('100'));
  blocks.push(...(await onSnapshot(root, files, drift)));
  // git commits the index as it is when the hook ends, not as it was judged.
  if (!index().equals(judged)) blocks.push({ what: 'the index changed while it was being checked', where: 'something was staged or unstaged during the commit', fix: 'commit again.' });
  if (notes.length) console.error(['Notes on this commit (they do not block it):', ...notes.map((n) => `  - ${n}`)].join('\n'));
  if (!blocks.length) return;
  for (const b of blocks) console.error(`commit refused: ${b.what}\n  where: ${b.where}\n  fix: ${b.fix}`);
  console.error('To commit anyway: git commit --no-verify, and say why in the message.');
  process.exitCode = 1;
}

// `!== false`: a node too old to know import.meta.main must run the checks, not pass the commit without them.
if (import.meta.main !== false) {
  // Stay alive so that the snapshot is removed. The tools get the signal too, and their end is reported.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { /* see above */ });
  await main().catch((e) => {
    console.error(`commit refused: the checks broke.\n  where: ${lines(String(e.stack ?? e))}\n  fix: correct scripts/commit-checks.mjs, or pnpm install --frozen-lockfile.\nTo commit anyway: git commit --no-verify, and say why in the message.`);
    process.exitCode = 1;
  });
}
