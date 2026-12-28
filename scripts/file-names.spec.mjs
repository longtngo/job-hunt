import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

/** Tracked paths that a Mac or Windows disk, or an import without its extension there, cannot tell apart: `Card.tsx` and `card.ts`. */
const clashes = (paths) => {
  const seen = new Map();
  return paths.flatMap((path) => {
    const name = path.replace(/\.(d\.ts|[cm]?[jt]sx?)$/, '');
    const first = seen.get(name.toLowerCase()) ?? name;
    seen.set(name.toLowerCase(), first);
    return first === name ? [] : [`${first} / ${name}`];
  });
};

test('it finds names that differ only in capitals, and passes the rest', () => {
  assert.deepEqual(clashes(['a/Card.tsx', 'a/card.ts', 'a/Card.spec.tsx', 'b/card.ts', 'A.md', 'a.md']), ['a/Card / a/card', 'A.md / a.md']);
});

test('no two tracked files differ only in capitals: a Mac build takes one for the other', () => {
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);
  assert.ok(paths.length > 100, `git listed ${paths.length} files`);
  assert.deepEqual(clashes(paths), []);
});
