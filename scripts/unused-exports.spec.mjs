import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { unusedExports } from './unused-exports.mjs';

test('unused exports: each kind of export, and what counts as a use', () => {
  const found = (...texts) => unusedExports(texts.map((t, i) => [`${i}.ts`, t])).map((u) => u.name);
  for (const kind of ['const', 'let', 'var', 'function', 'async function', 'function*', 'function *', 'class', 'abstract class', 'type', 'interface', 'enum', 'const enum', 'declare const']) {
    assert.deepEqual(found(`export ${kind} alone$1 = 1;`), ['alone$1'], kind);
  }
  assert.deepEqual(found('export const ünused = 1;'), ['ünused']);
  assert.deepEqual(found('export const a1 = 1;\nconst b = a1;'), []);
  assert.deepEqual(found('export const a1 = 1;', "import { a1 } from './0';"), []);
  assert.deepEqual(found('export const a1 = 1;', 'const a12 = 2;'), ['a1']);
  assert.deepEqual(found('export default function main() {}'), []);
  assert.deepEqual(unusedExports([['x.ts', '\n\nexport const z9 = 1;\nexport const z8 = 2;']]).map((u) => u.line), [3, 4]);
});

test('this repository has no export that nothing uses', () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'unused-exports.mjs')], { encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout], [0, '']);
});

test('the command reads the tracked sources on disk, names each unused export and fails', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'unused-exports-spec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, { cwd: dir, env });
  git('init', '-q');
  cpSync(join(import.meta.dirname, 'unused-exports.mjs'), join(dir, 'scripts/unused-exports.mjs'));
  cpSync(join(import.meta.dirname, 'unused-exports.mjs'), join(dir, 'libs/untracked.mjs'));
  writeFileSync(join(dir, 'libs/a.ts'), 'export const lonely = 1;\n');
  writeFileSync(join(dir, 'libs/gone.ts'), 'export const gone = 1;\n');
  writeFileSync(join(dir, 'notes.ts'), 'export const outside = 1;\n');
  git('add', 'libs/a.ts', 'libs/gone.ts', 'notes.ts');
  rmSync(join(dir, 'libs/gone.ts'));
  const r = spawnSync(process.execPath, ['scripts/unused-exports.mjs'], { cwd: dir, env, encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout], [1, 'libs/a.ts:1 lonely\n']);
});
