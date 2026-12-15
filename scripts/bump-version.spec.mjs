import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextVersion } from './bump-version.mjs';

// The desktop updater's tag regex (plain node cannot import its .ts); read it as text so the two cannot drift.
const tagRe = new RegExp(
  /const TAG_RE = \/(.+)\/;/.exec(
    readFileSync(
      new URL('../apps/desktop/src/updates.ts', import.meta.url),
      'utf8',
    ),
  )[1],
);
const isReleaseTag = (tag) => tagRe.test(tag);

const d = (y, m, day) => new Date(y, m - 1, day);

test('tag regex was read from updates.ts', () => {
  assert.ok(
    isReleaseTag('v2026.12.0') &&
      !isReleaseTag('v2026.13.0') &&
      !isReleaseTag('v2026.12.01'),
  );
});

test('spec examples', () => {
  assert.equal(nextVersion('0.0.0', d(2026, 12, 12)), '2026.12.0');
  assert.equal(nextVersion('2026.12.0', d(2026, 12, 20)), '2026.12.1');
  assert.equal(nextVersion('2026.12.4', d(2027, 1, 2)), '2027.1.0');
});

test('same month counts past 9; earlier month in same year resets', () => {
  assert.equal(nextVersion('2026.12.9', d(2026, 12, 20)), '2026.12.10');
  assert.equal(nextVersion('2026.3.7', d(2026, 11, 1)), '2026.11.0');
});

test('refuses malformed or future versions', () => {
  for (const bad of [
    '',
    'x',
    '2026.12',
    '2026.12.01',
    '2026.012.1',
    '2026.13.0',
    '2026.0.1',
    '1.2.3',
    '2026.12.0-beta',
    ' 2026.12.0',
    '2026.12.0\n',
    '2026.12.-1',
  ])
    assert.throws(
      () => nextVersion(bad, d(2026, 12, 12)),
      /YYYY\.M\.N/,
      JSON.stringify(bad),
    );
  assert.throws(
    () => nextVersion('2027.1.0', d(2026, 12, 12)),
    /later than today/,
  );
  assert.throws(
    () => nextVersion('2026.12.3', d(2026, 11, 30)),
    /later than today/,
  );
});

test('every produced version is an accepted release tag (all 12 months)', () => {
  for (let m = 1; m <= 12; m++) {
    for (const cur of ['0.0.0', '2026.1.0', `2026.${m}.9`, '2020.12.99']) {
      const v = nextVersion(cur, d(2026, m, 15));
      assert.ok(isReleaseTag(`v${v}`), v);
    }
  }
});

test('CLI writes root package.json and prints the version', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bump-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(
    new URL('./bump-version.mjs', import.meta.url),
    join(dir, 'scripts/bump-version.mjs'),
  );
  writeFileSync(
    join(dir, 'package.json'),
    '{\n  "name": "x",\n  "version": "0.0.0"\n}\n',
  );
  const out = execFileSync(
    process.execPath,
    [join(dir, 'scripts/bump-version.mjs')],
    { encoding: 'utf8' },
  ).trim();
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.version, out);
  assert.ok(isReleaseTag(`v${out}`));
  assert.equal(pkg.name, 'x');
});
