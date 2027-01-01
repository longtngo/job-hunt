import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { browser, ended, files, listed, plan, share, timed, wrong } from './gate.mjs';

const list = (names, total = names.length) => `Listing tests:\n${names.map((n) => `  [chromium] › ${n}\n`).join('')}Total: ${total} tests in 9 files\n`;
const some = ['a.spec.ts:1:1 › one', 'a.spec.ts:2:1 › group › two', 'b.spec.ts:1:1 › one', 'typed.spec.ts:1:1 › one', 'typed.spec.ts:2:1 › two', 'c.spec.ts:1:1 › one'];

test('the list is read whole, or refused', () => {
  assert.deepEqual(listed(list(some))[1], { project: 'chromium', file: 'a.spec.ts', title: 'group › two' });
  assert.throws(() => listed(list(some, 7)), /read 6 tests from the list, which says 7/);
  assert.throws(() => listed('Total: 0 tests in 0 files\n'), /read 0 tests/);
  assert.throws(() => listed('SyntaxError'), /read 0 tests/);
});

test('every test lands in one shard; a file stays whole unless its tests may be split', () => {
  const tests = listed(list(some));
  for (const n of [1, 2, 3, 4]) {
    const shards = plan(tests, { 'a.spec.ts': 100, 'gone.spec.ts': 5 }, n);
    assert.deepEqual(shards.flat().map((t) => `${t.file} ${t.title}`).sort(), tests.map((t) => `${t.file} ${t.title}`).sort());
    assert.equal(shards.filter((s) => s.some((t) => t.file === 'a.spec.ts')).length, 1);
  }
  assert.equal(plan(tests, { 'a.spec.ts': 1, 'b.spec.ts': 1, 'c.spec.ts': 1, 'typed.spec.ts › one': 50, 'typed.spec.ts › two': 50 }, 2).filter((s) => s.some((t) => t.file === 'typed.spec.ts')).length, 2);
});

test('a part is named as 2/5', () => {
  assert.deepEqual(share('2/5'), [2, 5]);
  for (const no of ['0/5', '6/5', '2', '2/5/1', '', '1/0']) assert.throws(() => share(no), /is no part/, no);
});

test('times are added up per file, per test of a split one', () => {
  const log = ['  ✓  1 [chromium] › src/a.spec.ts:1:1 › one (1.5s)', '  ✓  2 [chromium] › src/a.spec.ts:2:1 › two (500ms)', '  ✓  3 [last] › src/typed.spec.ts:1:1 › one (1.0m)'].join('\n');
  const unit = ' ✓  api  src/slow.spec.ts (14 tests) 14517ms\n ✓  web  src/fast.spec.tsx (1 test) 20ms\n ✓  alone  test/a-cost.chrome.spec.ts (1 test) 9000ms\n   ✓ a group (2)\n';
  assert.deepEqual(timed([log, unit]), { 'a.spec.ts': 2, 'api/src/slow.spec.ts': 14.5, 'extension/test/a-cost.chrome.spec.ts': 9, 'typed.spec.ts › one': 60 });
});

test('a suite that ran another number of test files than there are is wrong', () => {
  const log = '> nx run web:test\n\n Test Files  1 passed (1)\n> nx run api:test  --shard\n\n Test Files  5 passed | 2 skipped (7)\n';
  assert.equal(files(log, 'api', 7), '');
  assert.equal(files(log, 'api', 8), 'api ran 7 test files of 8');
  assert.equal(files(log, 'desktop', 3), 'desktop ran 0 test files of 3');
  assert.equal(files(log, 'desktop', 0), 'desktop ran 0 test files of 0');
});

test('a Vitest that was killed says so, with the last thing it did', () => {
  assert.equal(ended({ code: 0, log: '' }), '');
  assert.equal(ended({ code: 1, log: ' Test Files  1 failed (1)\n' }), 'exit 1');
  assert.equal(ended({ code: 'SIGKILL', log: ' RUN v5\n ✓  api  a.spec.ts (1 test) 5ms\n\n' }), 'killed by SIGKILL before the end, after: ✓  api  a.spec.ts (1 test) 5ms');
  assert.equal(ended({ code: 'SIGTERM', late: true, log: '' }), 'ran out of time');
});

test('only a shard whose every test passed is right', () => {
  const ok = { code: 0, late: false, want: 3, log: '  3 passed (1.0m)\n' };
  assert.equal(wrong(ok), '');
  for (const [change, why] of [
    [{ log: '' }, '0 of 3 passed'], [{ log: '  0 passed (1s)', want: 0 }, '0 of 0 passed'], [{ log: '  2 passed (1s)' }, '2 of 3 passed'], [{ log: '  4 passed (1s)' }, '4 of 3 passed'],
    [{ code: 1 }, 'exit 1'], [{ code: 'SIGKILL' }, 'exit SIGKILL'], [{ late: true, code: 'SIGTERM' }, 'ran out of time'],
    ...['failed', 'flaky', 'skipped', 'interrupted', 'did not run'].map((w) => [{ log: `  1 ${w}\n  3 passed (1s)\n` }, `1 ${w}`]),
  ]) assert.match(wrong({ ...ok, ...change }), new RegExp(why), JSON.stringify(change));
});

// The real thing but for pnpm: a stand-in that lists eight tests and passes them, and goes wrong in shard 2 (or before it) as MODE says.
const STAND_IN = `#!/bin/sh
[ -n "$CI$GITHUB_ACTIONS" ] && exit 1
case " $* " in
  *" --list "*) [ "$MODE" = nolist ] && exit 1
    [ "$MODE" = empty ] && { echo "Total: 0 tests in 0 files"; exit 0; }
    for i in 1 2 3 4 5 6 7 8; do echo "  [chromium] › f$i.spec.ts:1:1 › t$i"; done; echo "Total: 8 tests in 8 files"; exit 0 ;;
  *" playwright "*) ;;
  *) [ "$MODE" = nobuild ] && exit 1; exit 0 ;;
esac
for list; do :; done
n=$(wc -l < "$list" | tr -d ' ')
if [ "$E2E_SHARD" = 2 ]; then case "$MODE" in
  none) exit 0 ;; dies) kill -9 $$ ;; hangs) echo "  $n passed (1s)"; sleep 30 ;; fails) echo "  1 failed"; echo "  $((n - 1)) passed (1s)"; exit 1 ;;
esac; fi
echo "  $n passed (1s)"
`;

test('the browser suite goes red for each way a shard can go wrong, and says every shard', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-'));
  const { PATH: path, CI } = process.env;
  t.after(() => { process.env.PATH = path; delete process.env.MODE; if (CI === undefined) delete process.env.CI; rmSync(dir, { recursive: true, force: true }); });
  writeFileSync(join(dir, 'pnpm'), STAND_IN);
  chmodSync(join(dir, 'pnpm'), 0o755);
  process.env.PATH = dir + delimiter + path;
  process.env.CI = 'true'; // as on GitHub: the suites must not see it
  const go = async (mode, more) => {
    process.env.MODE = mode;
    const said = [];
    return [await browser({ out: dir, shards: 4, api: 3680, web: 4680, limit: 20, grace: 1, say: (s) => said.push(s), ...more }), said];
  };
  const [ok, said] = await go('ok');
  assert.equal(ok, '');
  assert.equal(said.length, 4);
  assert.match((await go('none'))[0], /^shard 2: 0 of 2 passed$/);
  assert.match((await go('dies'))[0], /^shard 2: 0 of 2 passed, exit SIGKILL$/);
  assert.match((await go('hangs', { limit: 1 }))[0], /^shard 2: 2 of 2 passed, ran out of time$/);
  const [one, all] = await go('fails');
  assert.match(one, /^shard 2: 1 of 2 passed, exit 1, 1 failed$/);
  assert.equal(all.length, 4); // the others ran on
  assert.equal((await go('nobuild'))[0], 'the build failed');
  assert.equal((await go('nolist'))[0], 'the tests could not be listed');
  assert.match((await go('empty'))[0], /read 0 tests/);
  assert.equal((await go('ok', { only: ['f1.spec.ts'] }))[0], '');
  assert.equal((await go('ok', { only: ['typo.spec.ts'] }))[0], 'no test in typo.spec.ts');
  assert.match((await go('ok', { shards: 9 }))[0], /shard 9 has no tests/);
  assert.match((await go('ok', { shards: 9, part: 9 }))[0], /shard 9 has no tests/);
  assert.deepEqual(await go('ok', { part: 1 }), ['', ['  shard 1: 2 passed']]);
  assert.match((await go('fails', { part: 2 }))[0], /^shard 2: 1 of 2 passed/);
  const taken = createServer();
  taken.unref(); // a failed check below must not keep this process alive
  await new Promise((r) => taken.listen(4683, '127.0.0.1', r));
  assert.equal((await go('ok'))[0], 'port 4683 is in use');
  await new Promise((r) => taken.close(r));
});
