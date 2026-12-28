// The commit hook, run by real git commits in throw-away repositories. A tool that a test is not about is a fake
// shell script; eslint and drizzle-kit are the real ones only where their own answer is what is tested.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { journal, migrations, testNotes } from './commit-checks.mjs';

const ROOT = join(import.meta.dirname, '..');
// The gate or a hook may be running this: no GIT_* of theirs, and no config of whoever runs it.
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const TEMP = mkdtempSync(join(tmpdir(), 'commit-checks-spec-'));
after(() => rmSync(TEMP, { recursive: true, force: true }));

const sh = (cwd, command, args, env) => spawnSync(command, args, { cwd, env: { ...ENV, ...env }, encoding: 'utf8' });
const git = (cwd, ...args) => {
  const r = sh(cwd, 'git', args);
  assert.equal(r.status, 0, `git ${args.join(' ')}\n${r.stderr}`);
  return r.stdout.trim();
};
function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}
const add = (dir, files) => { write(dir, files); git(dir, 'add', '-A'); };
const commit = (dir, ...args) => sh(dir, 'git', ['commit', '-q', '-m', 'x', ...args]);
const force = (dir, files) => { add(dir, files); git(dir, 'commit', '-qm', 'forced', '--no-verify'); };
function refused(r, ...wanted) {
  assert.equal(r.status, 1, `expected a refusal: ${r.stderr}`);
  assert.match(r.stderr, /To commit anyway: git commit --no-verify/);
  for (const w of wanted) assert.match(r.stderr, w);
}
const passes = (r) => assert.deepEqual([r.status, r.stderr], [0, '']);
const snapshots = (dir) => readdirSync(git(dir, 'rev-parse', '--absolute-git-dir')).filter((n) => n.startsWith('commit-checks-'));

/** Fake tools in node_modules/.bin, each the body of a sh script. */
function fakes(dir, tools) {
  for (const [name, body] of Object.entries(tools)) {
    write(dir, { [`node_modules/.bin/${name}`]: `#!/bin/sh\n${body}\n` });
    chmodSync(join(dir, 'node_modules/.bin', name), 0o755);
  }
}
const QUIET = { eslint: 'exit 0', 'drizzle-kit': 'echo "No schema changes, nothing to migrate"' };
const PARTS = ['.githooks/pre-commit', 'scripts/commit-checks.mjs', 'scripts/unused-exports.mjs'];

/** A repository with the hook on, `files` committed, and fake tools, the checkout's real ones, or none. */
function repo(files = {}, modules = QUIET) {
  const dir = mkdtempSync(join(TEMP, 'r'));
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['core.hooksPath', '.githooks']]) git(dir, 'config', k, v);
  for (const part of PARTS) cpSync(join(ROOT, part), join(dir, part));
  if (modules === 'real') symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  else if (modules) fakes(dir, modules);
  force(dir, { '.gitignore': 'node_modules\n', ...files });
  return dir;
}

const SQL = 'apps/api/drizzle/0000_a.sql';
const SNAP = 'apps/api/drizzle/meta/0000_snapshot.json';
const JOURNAL = 'apps/api/drizzle/meta/_journal.json';
const entries = (...tags) => JSON.stringify({ entries: tags.map((tag, i) => ({ tag, when: i + 1 })) });
const MIGRATED = { [SQL]: 'a\n', [SNAP]: '{}\n', [JOURNAL]: entries('0000_a') };

test('the hook is executable in git', () => {
  assert.match(sh(ROOT, 'git', ['ls-files', '-s', '.githooks/pre-commit']).stdout, /^100755 /);
});

test('a migration main has: edited or deleted is refused, a new one and a restored one pass', () => {
  const dir = repo(MIGRATED);
  for (const [path, how] of [[SQL, /was edited/], [SNAP, /was edited/]]) {
    add(dir, { [path]: 'b\n' });
    refused(commit(dir), how, new RegExp(`git --literal-pathspecs restore --source=\\w{40} --staged --worktree -- '${path}'`));
    git(dir, 'reset', '-q', '--hard');
  }
  git(dir, 'rm', '-q', SQL);
  refused(commit(dir), /was deleted/);
  git(dir, 'reset', '-q', '--hard');
  git(dir, 'switch', '-qc', 'work');
  add(dir, { 'apps/api/drizzle/0001_b.sql': 'mine\n', [JOURNAL]: entries('0000_a', '0001_b') });
  passes(commit(dir));
  add(dir, { 'apps/api/drizzle/0001_b.sql': 'mine, generated again\n' });
  passes(commit(dir));
  force(dir, { [SQL]: 'broken\n' });
  add(dir, { [SQL]: 'a\n' });
  passes(commit(dir));
});

test('amending a commit main has not got passes; origin/main wins over main', () => {
  const dir = repo(MIGRATED);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  add(dir, { 'apps/api/drizzle/0001_b.sql': 'one\n', [JOURNAL]: entries('0000_a', '0001_b') });
  passes(commit(dir));
  add(dir, { 'apps/api/drizzle/0001_b.sql': 'two\n' });
  passes(commit(dir, '--amend'));
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  add(dir, { 'apps/api/drizzle/0001_b.sql': 'three\n' });
  refused(commit(dir, '--amend'), /existing migration/);
});

test("a number that main has taken since the branch began is the branch's own file", () => {
  const dir = repo(MIGRATED);
  const snap = 'apps/api/drizzle/meta/0001_snapshot.json';
  git(dir, 'switch', '-qc', 'work');
  git(dir, 'switch', '-q', 'main');
  force(dir, { [snap]: 'theirs\n', 'apps/api/drizzle/0001_x.sql': 'x\n', [JOURNAL]: entries('0000_a', '0001_x') });
  git(dir, 'switch', '-q', 'work');
  add(dir, { [snap]: 'mine\n', 'apps/api/drizzle/0001_y.sql': 'y\n', [JOURNAL]: entries('0000_a', '0001_y') });
  passes(commit(dir));
  add(dir, { [snap]: 'mine, again\n' });
  passes(commit(dir));
});

test("a squashed branch still refuses an edit, and so does an edit after an unchecked one", () => {
  const dir = repo(MIGRATED);
  const own = 'apps/api/drizzle/0001_b.sql';
  git(dir, 'switch', '-qc', 'work');
  force(dir, { [own]: 'b\n', [JOURNAL]: entries('0000_a', '0001_b') });
  git(dir, 'switch', '-q', 'main');
  git(dir, 'merge', '-q', '--squash', 'work');
  git(dir, 'commit', '-qm', 'squash', '--no-verify');
  git(dir, 'switch', '-q', 'work');
  add(dir, { [own]: 'edited\n' });
  refused(commit(dir), /existing migration was edited/);
  git(dir, 'reset', '-q', '--hard');
  force(dir, { [SQL]: 'unchecked\n' });
  add(dir, { [SQL]: 'and again\n' });
  refused(commit(dir), /existing migration was edited/);
});

test("a conflicted merge that alters main's migration is refused", () => {
  const dir = repo({ ...MIGRATED, 'x.md': '1\n' });
  git(dir, 'switch', '-qc', 'work');
  force(dir, { 'x.md': 'work\n' });
  git(dir, 'switch', '-q', 'main');
  force(dir, { 'x.md': 'main\n', 'apps/api/drizzle/0001_x.sql': 'x\n', [JOURNAL]: entries('0000_a', '0001_x') });
  git(dir, 'switch', '-q', 'work');
  assert.notEqual(sh(dir, 'git', ['merge', 'main']).status, 0);
  add(dir, { 'x.md': 'both\n', 'apps/api/drizzle/0001_x.sql': 'altered\n' });
  refused(commit(dir), /existing migration was edited/, /0001_x\.sql/);
});

test('a branch unrelated to main is judged, not crashed on', () => {
  const dir = repo(MIGRATED);
  git(dir, 'checkout', '-q', '--orphan', 'alone');
  git(dir, 'commit', '-qm', 'root', '--no-verify');
  add(dir, { [SQL]: 'b\n' });
  refused(commit(dir), /existing migration was edited/); // it has main's copy in HEAD
});

test('a shared file or the drizzle config runs drizzle-kit, a shared spec does not', () => {
  const dir = repo(MIGRATED, { eslint: 'exit 0', 'drizzle-kit': 'echo ran; exit 3' });
  add(dir, { 'libs/shared/src/a.spec.ts': '1;\n', 'libs/shared/src/a.md': 'x\n', 'libs/other/a.ts': '1;\n' });
  passes(commit(dir));
  for (const path of ['libs/shared/src/deep/a.ts', 'apps/api/drizzle.config.ts']) {
    add(dir, { [path]: '2;\n' });
    refused(commit(dir), /could not tell/);
    git(dir, 'reset', '-q', '--hard');
  }
});

test('something staged while the checks run is refused; commit -a and commit <path> are not', () => {
  const dir = repo({ 'a.js': '1\n' }, { eslint: 'if [ "$LATE" ]; then echo x > "$LATE/late.js"; git -C "$LATE" add late.js; fi' });
  add(dir, { 'a.js': '2\n' });
  refused(sh(dir, 'git', ['commit', '-qm', 'x'], { LATE: dir }), /the index changed while it was being checked/, /fix: commit again/);
  assert.equal(git(dir, 'log', '--format=%s', '-1'), 'forced');
  passes(commit(dir));
  write(dir, { 'a.js': '3\n' });
  passes(commit(dir, '-a'));
  write(dir, { 'a.js': '4\n' });
  passes(commit(dir, 'a.js'));
});

test('a tool ended by a signal is said to be stopped', () => {
  const dir = repo(MIGRATED, { eslint: 'kill -KILL $$', 'drizzle-kit': 'kill -TERM $$' });
  add(dir, { 'a.js': '1\n', 'apps/api/src/db/schema.ts': '' });
  const r = commit(dir);
  refused(r, /eslint was stopped \(SIGKILL\), so nothing was checked/, /drizzle-kit was stopped \(SIGTERM\)/, /fix: commit again/);
  assert.doesNotMatch(r.stderr, /pnpm install/);
});

test('with no main at all, HEAD is what may not change; a first commit passes', () => {
  const dir = repo(MIGRATED);
  git(dir, 'branch', '-m', 'trunk');
  add(dir, { [SQL]: 'b\n' });
  refused(commit(dir), /existing migration/);
  git(dir, 'checkout', '-q', '--orphan', 'fresh');
  passes(commit(dir));
});

test('the journal: unreadable, not rising, a forgotten or an unlisted .sql', () => {
  const one = '{"entries":[{"tag":"0000_a","when":2}]}';
  assert.deepEqual(journal(one, ['0000_a']), []);
  assert.match(journal('{', [])[0], /cannot be read/);
  assert.match(journal('{"entries":[{"tag":"a"}]}', ['a'])[0], /cannot be read/);
  assert.match(journal('{"entries":[{"when":1}]}', [])[0], /cannot be read/);
  const two = (when) => JSON.stringify({ entries: [{ tag: 'a', when: 2 }, { tag: 'b', when }] });
  assert.deepEqual(journal(two(3), ['a', 'b']), []);
  for (const when of [2, 1]) assert.match(journal(two(when), ['a', 'b'])[0], /^b has a "when"/);
  assert.match(journal(one, [])[0], /0000_a\.sql is not committed/);
  assert.match(journal(one, ['0000_a', '0001_b'])[0], /0001_b\.sql is not listed/);
});

test('the hook refuses a broken journal, a forgotten .sql and a removed journal', () => {
  const dir = repo(MIGRATED);
  add(dir, { [JOURNAL]: entries('0000_a', '0001_b') });
  refused(commit(dir), /0001_b\.sql is not committed/);
  git(dir, 'rm', '-qf', JOURNAL);
  refused(commit(dir), /cannot be read/);
});

test('migrations: only numbered .sql and snapshots count, and one broken one does not hide the others', () => {
  const at = (o) => new Map(Object.entries(o).map(([p, oid]) => [p, { oid }]));
  const names = [SQL, SNAP, JOURNAL, 'apps/api/drizzle/0001_$ [*] |\n.sql', 'apps/api/drizzle/0002_same.sql'];
  const base = at(Object.fromEntries(names.map((n) => [n, '1'])));
  const next = at({ [SNAP]: '2', [JOURNAL]: '2', [names[3]]: '2', 'apps/api/drizzle/0002_same.sql': '1' });
  assert.deepEqual(migrations(names, base, next, [base]), [SQL, SNAP, names[3]]);
  assert.deepEqual(migrations(['apps/api/drizzle/0009_new.sql'], base, at({ 'apps/api/drizzle/0009_new.sql': '1' }), [base]), []);
  // A branch that never had main's copy has its own file under that name.
  assert.deepEqual(migrations(names, base, next, [next, at({})]), []);
  assert.deepEqual(migrations(names, base, next, [next, at({ [SNAP]: '1' })]), [SNAP]);
});

test('fewer tests, fewer assertions and a weaker one are noted; a moved test and another assertion are not', () => {
  const spec = (path, before, afterText) => ({ path, before, after: afterText });
  const one = "it('a', () => {\n  expect(x).toBe(1);\n});\n";
  assert.deepEqual(testNotes([spec('a.spec.ts', one, one)]), []);
  assert.deepEqual(testNotes([spec('a.spec.ts', one, ''), spec('b.spec.ts', '', one)]), []);
  const gone = testNotes([spec('a.spec.ts', one, '')]);
  assert.match(gone[0], /fewer tests: 1 -> 0, in a\.spec\.ts/);
  assert.match(gone[1], /fewer assertions: 1 -> 0/);
  const many = ['a', 'b', 'c', 'd', 'e'].map((n) => spec(`${n}.spec.ts`, "test.each([1])('n', f);\n", ''));
  assert.match(testNotes(many)[0], /in a\.spec\.ts, b\.spec\.ts, c\.spec\.ts and 2 more/);
  assert.match(testNotes([spec('s.spec.mjs', 'assert.equal(a, 1);\n', '')])[0], /fewer assertions/);
  for (const weak of ['toBeTruthy', 'toBeDefined', 'toBeFalsy']) assert.match(testNotes([spec('a.spec.ts', one, one.replace('toBe(1)', `${weak}()`))])[0], /strict assertion became/);
  // Another subject: a rewrite, not a weakening.
  assert.deepEqual(testNotes([spec('a.spec.ts', one, one.replace('x).toBe(1)', 'y).toBeTruthy()'))]), []);
  // The subject keeps its strict assertion and gets a weak one as well.
  assert.deepEqual(testNotes([spec('a.spec.ts', one, `${one}expect(x).toBeDefined();\n`)]), []);
  // It loses a strict assertion and already had its weak one.
  const both = `${one}expect(x).toBeDefined();\n`;
  assert.deepEqual(testNotes([spec('a.spec.ts', both, both.replace('  expect(x).toBe(1);\n', '  f();\n'))]).filter((n) => n.includes('strict')), []);
});

test('the notes reach the commit and do not stop it', () => {
  const spec = "it('a', () => { expect(1).toBe(1); });\n";
  const dir = repo({ 'libs/a.spec.ts': `${spec}${spec}`, 'libs/gone.test.ts': spec, 'libs/old.ts': 'export const untouched9 = 1;\n', 'libs/not-a-spec.ts': spec });
  git(dir, 'rm', '-q', 'libs/not-a-spec.ts');
  git(dir, 'rm', '-q', 'libs/gone.test.ts');
  add(dir, { 'libs/a.spec.ts': spec, 'libs/b.ts': 'export const lonely = 1;\n' });
  const r = commit(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /they do not block/);
  assert.match(r.stderr, /fewer tests: 3 -> 1/);
  assert.match(r.stderr, /libs\/b\.ts:1: nothing uses the export lonely/);
  assert.doesNotMatch(r.stderr, /untouched9|not-a-spec/);
});

const HOSTILE = ['apps/a b.mjs', 'apps/new\nline.mjs', 'apps/$HOME.mjs', 'apps/a|b.mjs', 'apps/[x].mjs', 'apps/*.mjs', '-lead.mjs'];
const CONFIG = `const always = { create: (c) => ({ Program: (node) => c.report({ node, message: 'needs the graph' }) }) };
export default [{ plugins: { '@nx': { rules: { 'enforce-module-boundaries': always } } },
  rules: { '@nx/enforce-module-boundaries': 'error', 'no-debugger': 'error', 'no-empty': 'warn' } }];
`;

test('lint judges what is staged, with the real eslint', () => {
  const dir = repo({ 'eslint.config.mjs': CONFIG, 'apps/sub/eslint.config.mjs': "export default [{ rules: { 'no-var': 'error' } }];\n", 'apps/a.mjs': '1;\n', 'apps/b.mjs': '1;\n' }, 'real');
  // Staged bad, mended on disk only: refused.
  add(dir, { 'apps/a.mjs': 'debugger;\nif (1) {}\n' });
  write(dir, { 'apps/a.mjs': '1;\n' });
  const r = commit(dir);
  refused(r, /commit refused: lint errors/, /where: apps\/a\.mjs/, /no-debugger/);
  assert.doesNotMatch(r.stderr, /no-empty|needs the graph|commit-checks-/);
  assert.deepEqual(snapshots(dir), []);
  assert.ok(existsSync(join(ROOT, 'node_modules/.bin/eslint')));
  // Staged good, broken on disk only: passes.
  add(dir, { 'apps/a.mjs': '2;\n' });
  write(dir, { 'apps/a.mjs': 'debugger;\n' });
  passes(commit(dir));
  // commit -a and commit <path> build their own index, and that one is judged.
  refused(commit(dir, '-a'), /no-debugger/);
  write(dir, { 'apps/a.mjs': '3;\n', 'apps/b.mjs': 'debugger;\n' });
  git(dir, 'add', 'apps/a.mjs');
  refused(commit(dir, 'apps/b.mjs'), /apps\/b\.mjs/);
  passes(commit(dir));
  git(dir, 'checkout', '-q', '.');
  // The config nearest the file counts, as under nx lint.
  add(dir, { 'apps/sub/c.mjs': 'var x = 1;\nx;\n' });
  refused(commit(dir), /no-var/);
  git(dir, 'reset', '-q', '--hard');
  add(dir, Object.fromEntries(HOSTILE.map((p) => [p, 'debugger;\n'])));
  const all = commit(dir);
  refused(all);
  assert.equal(all.stderr.match(/no-debugger/g).length, HOSTILE.length);
});

test('hostile names are quoted where printed, and the printed restore command restores that one file', () => {
  const name = "apps/api/drizzle/0001_a b$HOME|[*]'\n-x.sql";
  const other = 'apps/api/drizzle/0001_a b$HOME|x.sql';
  const tags = [name, other].map((p) => p.slice('apps/api/drizzle/'.length, -4));
  const dir = repo({ [name]: 'a\n', [other]: 'b\n', [JOURNAL]: entries(...tags), '-d/a b\n.spec.ts': "it('a', f);\n", 'libs/-a $\n[*].ts': '\n' });
  git(dir, 'rm', '-q', '--', '-d/a b\n.spec.ts');
  add(dir, { [name]: 'changed\n', 'libs/-a $\n[*].ts': 'export const lonely = 1;\n' });
  const r = commit(dir);
  refused(r, /fewer tests: 1 -> 0, in "-d\/a b\\n\.spec\.ts"/, /"libs\/-a \$\\n\[\*\]\.ts":1: nothing uses/);
  assert.ok(r.stderr.includes(`where: ${JSON.stringify(name)}\n`), r.stderr);
  write(dir, { [other]: 'not staged, and must survive\n' });
  const command = /fix: (git --literal-pathspecs restore [\s\S]*?), then change/.exec(r.stderr)[1];
  assert.equal(sh(dir, 'sh', ['-c', command]).status, 0);
  assert.equal(readFileSync(join(dir, name), 'utf8'), 'a\n');
  assert.equal(readFileSync(join(dir, other), 'utf8'), 'not staged, and must survive\n');
});

test('eslint that breaks is told apart from findings, and lints only code files that are there', () => {
  const dir = repo({ 'apps/old.ts': '1;\n' }, { eslint: 'echo "args: $*"; exit 2' });
  git(dir, 'rm', '-q', 'apps/old.ts');
  add(dir, { 'README.md': 'x\n' });
  symlinkSync('README.md', join(dir, 'link.js'));
  git(dir, 'add', 'link.js');
  passes(commit(dir));
  add(dir, { 'apps/a.tsx': '1;\n', 'b.cjs': '1;\n', 'c.json': '{}\n' });
  refused(commit(dir), /eslint broke \(exit 2\)/, /-- apps\/a\.tsx b\.cjs\n/);
  chmodSync(join(dir, 'node_modules/.bin/eslint'), 0o644);
  refused(commit(dir), /eslint broke \(exit 127\)/, /EACCES/);
});

test('a change under drizzle/ alone runs drizzle-kit, and a new file from it is refused whatever it says', () => {
  const dir = repo({}, { 'drizzle-kit': 'mkdir -p drizzle; touch drizzle/0001_drift.sql; echo "No schema changes, nothing to migrate"' });
  add(dir, MIGRATED);
  refused(commit(dir), /no migration is committed/);
});

test('files a sparse checkout leaves off disk are in the snapshot', () => {
  const dir = repo({ 'apps/off.js': '1\n' }, { eslint: '[ -f apps/off.js ]' });
  git(dir, 'update-index', '--skip-worktree', 'apps/off.js');
  rmSync(join(dir, 'apps/off.js'));
  add(dir, { 'a.js': '1\n' });
  passes(commit(dir));
});

test('without node_modules a docs commit passes and a code or schema commit is refused', () => {
  const dir = repo(MIGRATED, null);
  add(dir, { 'docs.md': 'x\n' });
  passes(commit(dir));
  add(dir, { 'a.ts': '1;\n' });
  refused(commit(dir), /eslint not installed/, /pnpm install --frozen-lockfile/);
  git(dir, 'reset', '-q', '--hard');
  add(dir, { 'apps/api/src/db/schema.ts': '' });
  refused(commit(dir), /drizzle-kit not installed/);
});

test('without node on PATH the commit is refused', () => {
  const dir = repo();
  const bin = mkdtempSync(join(TEMP, 'bin'));
  symlinkSync(sh(dir, 'sh', ['-c', 'command -v git']).stdout.trim(), join(bin, 'git'));
  add(dir, { 'docs.md': 'x\n' });
  refused(sh(dir, 'git', ['commit', '-qm', 'x'], { PATH: bin }), /node is not on PATH/);
});

test('a branch without the hook folder commits', () => {
  const dir = repo();
  git(dir, 'checkout', '-q', '--orphan', 'other');
  git(dir, 'rm', '-rqf', '.');
  add(dir, { 'a.ts': 'x' });
  passes(commit(dir));
});

test('a linked worktree is judged by its own index', () => {
  const dir = repo(MIGRATED);
  const linked = `${dir}-linked`;
  git(dir, 'worktree', 'add', '-q', '-b', 'side', linked);
  fakes(linked, QUIET);
  add(linked, { [SQL]: 'b\n' });
  refused(commit(linked), /existing migration/);
  assert.deepEqual(snapshots(linked), []);
});

test("in a merge, what main brought is not judged again; the merge's own changes are", () => {
  const dir = repo({ ...MIGRATED, 'x.md': '1\n' }, { eslint: 'for f; do if grep -qs debugger -- "$f"; then echo "$f"; exit 1; fi; done', 'drizzle-kit': QUIET['drizzle-kit'] });
  git(dir, 'switch', '-qc', 'work');
  force(dir, { 'x.md': 'work\n' });
  git(dir, 'switch', '-q', 'main');
  force(dir, { 'x.md': 'main\n', [SQL]: 'changed on main\n', 'main.js': 'debugger\n' });
  git(dir, 'switch', '-q', 'work');
  // main moves on after the merge starts: its tip no longer has what is being merged, and that must still pass.
  const merging = git(dir, 'rev-parse', 'main');
  git(dir, 'switch', '-q', 'main');
  force(dir, { [SQL]: 'changed again\n' });
  git(dir, 'switch', '-q', 'work');
  assert.notEqual(sh(dir, 'git', ['merge', merging]).status, 0);
  add(dir, { 'x.md': 'both\n', 'mine.js': 'debugger\n' });
  const r = commit(dir);
  refused(r, /where: mine\.js/);
  assert.doesNotMatch(r.stderr, /main\.js|existing migration/);
  add(dir, { 'mine.js': '1\n' });
  passes(commit(dir));
});

test('lint and drift run side by side', () => {
  // Each waits for the other to have started: one after the other, the first gives up.
  const meet = (me, you) => `touch "$MEET/${me}"; for i in $(seq 100); do [ -e "$MEET/${you}" ] && exit_ok=1 && break; sleep 0.05; done; [ "$exit_ok" ] || exit 1`;
  const dir = repo(MIGRATED, { eslint: meet('lint', 'drift'), 'drizzle-kit': `${meet('drift', 'lint')}; ${QUIET['drizzle-kit']}` });
  add(dir, { 'apps/api/src/db/schema.ts': '' });
  passes(sh(dir, 'git', ['commit', '-qm', 'x'], { MEET: mkdtempSync(join(TEMP, 'meet')) }));
});

test('tools get no GIT_ variables, no Nx daemon and no colour', () => {
  const dir = repo({}, { eslint: 'env | grep -E "^(GIT_|NX_DAEMON|FORCE_COLOR)" ; exit 1' });
  add(dir, { 'a.js': '1\n' });
  // nx sets FORCE_COLOR for what it runs, the specs included.
  const r = sh(dir, 'git', ['commit', '-qm', 'x'], { FORCE_COLOR: '1' });
  refused(r, /NX_DAEMON=false/, /FORCE_COLOR=0/);
  assert.doesNotMatch(r.stderr, /GIT_/);
});

test('a crash of the checks refuses the commit and leaves no snapshot', () => {
  const dir = repo();
  add(dir, { 'a.js': '1\n' });
  // checkout-index cannot write a blob that is gone.
  const oid = git(dir, 'rev-parse', ':a.js');
  rmSync(join(dir, '.git/objects', oid.slice(0, 2), oid.slice(2)));
  refused(sh(dir, process.execPath, ['scripts/commit-checks.mjs']), /the checks broke/);
  assert.deepEqual(snapshots(dir), []);
});

test('a snapshot left behind an hour ago is swept, a young one is not', () => {
  const dir = repo();
  for (const [name, hours] of [['old', 2], ['young', 0.5]]) {
    const path = join(dir, '.git', `commit-checks-${name}`);
    mkdirSync(path);
    const then = new Date(Date.now() - hours * 3_600_000);
    utimesSync(path, then, then);
  }
  add(dir, { 'a.js': '1\n' });
  passes(commit(dir));
  assert.deepEqual(snapshots(dir), ['commit-checks-young']);
});

test('a stopped run refuses and removes its snapshot', async () => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const dir = repo({}, { eslint: 'touch "$STARTED"; exec sleep 20' });
    add(dir, { 'a.js': '1\n' });
    const started = join(dir, 'node_modules/started');
    // Its own process group, so the signal reaches the tool too, as Ctrl-C does.
    const child = spawn(process.execPath, ['scripts/commit-checks.mjs'], { cwd: dir, env: { ...ENV, STARTED: started }, detached: true, stdio: 'ignore' });
    const ended = new Promise((done) => child.once('exit', (code) => done(code)));
    for (let i = 0; !existsSync(started); i++) {
      assert.ok(i < 500, 'eslint never started');
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.equal(snapshots(dir).length, 1);
    process.kill(-child.pid, signal);
    assert.equal(await ended, 1, signal);
    assert.deepEqual(snapshots(dir), [], signal);
  }
});

test('schema drift, with the real drizzle-kit', () => {
  const schema = (columns) => `import { sqliteTable, text } from 'drizzle-orm/sqlite-core';\nexport const things = sqliteTable('things', { ${columns} });\n`;
  const SCHEMA = 'apps/api/src/db/schema.ts';
  const dir = repo({ 'apps/api/drizzle.config.ts': readFileSync(join(ROOT, 'apps/api/drizzle.config.ts'), 'utf8'), [SCHEMA]: schema("a: text('a')"), 'eslint.config.mjs': 'export default [];\n' }, 'real');
  const generate = (name) => assert.equal(sh(join(dir, 'apps/api'), join(ROOT, 'node_modules/.bin/drizzle-kit'), ['generate', `--name=${name}`]).status, 0);
  generate('one');
  force(dir, {});
  const judged = (text) => { add(dir, { [SCHEMA]: text }); return commit(dir); };
  passes(judged(`// a comment\n${schema("a: text('a')")}`));
  refused(judged(schema("a: text('a'), b: text('b')")), /no migration is committed/, /npx drizzle-kit generate --name/, /git add apps\/api\/drizzle/);
  const renamed = judged(schema("z: text('z')"));
  refused(renamed, /could not tell/, /real terminal/);
  // The printed command, run as an agent would: it has no terminal of its own.
  const printed = /: (\(cd apps\/api && .*?\/dev\/null\)) \. /.exec(renamed.stderr)[1];
  const kept = join(TEMP, 'drizzle-kept');
  cpSync(join(dir, 'apps/api/drizzle'), kept, { recursive: true });
  assert.equal(sh(dir, 'sh', ['-c', printed]).status, 0);
  assert.match(readFileSync(join(dir, 'apps/api/drizzle/0001_short_name.sql'), 'utf8'), /RENAME COLUMN "a" TO "z"/);
  rmSync(join(dir, 'apps/api/drizzle'), { recursive: true });
  cpSync(kept, join(dir, 'apps/api/drizzle'), { recursive: true });
  refused(judged('export const (;\n'), /could not tell/);
  // The migration made, its .sql left out: drizzle-kit reads the snapshots and is content, the journal check is not.
  add(dir, { [SCHEMA]: schema("a: text('a'), b: text('b')") });
  generate('two');
  git(dir, 'add', 'apps/api/drizzle/meta');
  const forgot = commit(dir);
  refused(forgot, /0001_two\.sql is not committed/);
  assert.doesNotMatch(forgot.stderr, /drizzle-kit/);
  git(dir, 'add', 'apps/api/drizzle');
  passes(commit(dir));
  assert.deepEqual(snapshots(dir), []);
});
