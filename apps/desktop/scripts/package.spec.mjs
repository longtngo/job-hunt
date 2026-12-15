import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  apiPackageJson,
  externalsOf,
  versionsNotInLockfile,
} from './package.mjs';

test('externalsOf: package names only, scoped and sub-path requires folded, built-ins and relative paths ignored', () => {
  const src = `require("zod");require("@nestjs/core");require("drizzle-orm/better-sqlite3/migrator");require("@modelcontextprotocol/sdk/client/index.js");
    require("node:fs");require("fs/promises");require("path");require("./local");require("/abs");require("playwright");require("zod")`;
  assert.deepEqual(externalsOf(src), [
    '@modelcontextprotocol/sdk',
    '@nestjs/core',
    'drizzle-orm',
    'playwright',
    'zod',
  ]);
  assert.deepEqual(externalsOf('nothing here'), []);
});

test('apiPackageJson: ranges come from the root, a name the root lacks is refused', () => {
  const pkg = apiPackageJson(['a', '@s/b'], {
    a: '^1.0.0',
    '@s/b': '2.0.0',
    unused: '3',
  });
  assert.deepEqual(pkg.dependencies, { a: '^1.0.0', '@s/b': '2.0.0' });
  assert.throws(() => apiPackageJson(['a', 'ghost'], { a: '1' }), /ghost/);
});

test('versionsNotInLockfile: installed name@version must be a lockfile key, nested and scoped packages and hostile folder names included', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jhp-'));
  const pkg = (at, name, version, folder = name) => {
    mkdirSync(join(dir, at, folder), { recursive: true });
    writeFileSync(
      join(dir, at, folder, 'package.json'),
      JSON.stringify({ name, version }),
    );
  };
  const nm = join(dir, 'node_modules');
  pkg('node_modules', 'a', '1.0.0');
  pkg('node_modules', '@s/b', '2.0.0');
  pkg('node_modules/a/node_modules', 'c', '3.0.0');
  // folders that are not packages, or are hidden, are skipped, whatever their name
  mkdirSync(join(nm, 'x y\n$z;`w`'), { recursive: true });
  mkdirSync(join(nm, '.bin'));
  const lock = `packages:\n\n  a@1.0.0:\n    resolution: {}\n\n  '@s/b@2.0.0':\n    resolution: {}\n\n  c@3.0.0(peer@1.0.0):\n    resolution: {}\n`;
  try {
    assert.deepEqual(versionsNotInLockfile(nm, lock), []);
    pkg('node_modules/a/node_modules', 'deep', '9.9.9'); // nested drift
    pkg('node_modules', '@s/scoped', '1.0.0'); // scoped drift
    pkg('node_modules', 'hostile', '1.0.0', 'x y\n$z;`w`'); // hostile folder holding a package
    pkg('node_modules', 'a', '1.0.1', 'a2'); // same name, other version
    assert.deepEqual(versionsNotInLockfile(nm, lock).sort(), [
      '@s/scoped@1.0.0',
      'a@1.0.1',
      'deep@9.9.9',
      'hostile@1.0.0',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apps/desktop/package.json lists no dependencies: pnpm would install them as an unlocked island', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
    assert.equal(pkg[k], undefined, k);
});

/** package.mjs run end to end in a fixture repo: pnpm and electron-builder are stubs that record how they were called. */
function packageRun(installedZod) {
  const fx = mkdtempSync(join(tmpdir(), 'jhp-'));
  const scripts = join(fx, 'apps', 'desktop', 'scripts');
  const bin = join(fx, 'stubs');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(fx, 'node_modules', '.bin'), { recursive: true });
  mkdirSync(join(fx, 'node_modules', 'electron'), { recursive: true });
  mkdirSync(join(fx, 'dist', 'apps', 'api'), { recursive: true });
  mkdirSync(join(fx, 'dist', 'apps', 'desktop'), { recursive: true });
  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'package.mjs'), join(scripts, 'package.mjs'));
  writeFileSync(join(fx, 'package.json'), JSON.stringify({ version: '2026.12.7', dependencies: { zod: '^4.0.0' } }));
  writeFileSync(join(fx, 'node_modules', 'electron', 'package.json'), JSON.stringify({ version: '45.1.2' }));
  writeFileSync(join(fx, 'pnpm-lock.yaml'), 'packages:\n\n  zod@4.0.0:\n    resolution: {}\n');
  writeFileSync(join(fx, 'dist', 'apps', 'api', 'main.js'), 'require("zod");require("node:fs");');
  writeFileSync(join(fx, 'dist', 'apps', 'desktop', 'app-paths.js'), `exports.devClaudeBin = () => ${JSON.stringify(join(fx, 'claude-dir', 'claude'))};`);
  const stub = (file, body) => {
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };
  stub(join(bin, 'pnpm'), `echo "$@" > "${fx}/pnpm.args"; mkdir -p node_modules/zod; echo '{"name":"zod","version":"${installedZod}"}' > node_modules/zod/package.json`);
  stub(join(fx, 'node_modules', '.bin', 'electron-builder'), `echo "$@" > "${fx}/eb.args"; echo "$JH_CLAUDE_DIR" > "${fx}/eb.claude"`);
  const r = spawnSync('node', [join(scripts, 'package.mjs'), '--mac'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const read = (p) => (existsSync(join(fx, p)) ? readFileSync(join(fx, p), 'utf8') : null);
  return { r, fx, read, done: () => rmSync(fx, { recursive: true, force: true }) };
}

test('package.mjs: prepares the API folder from the root lockfile, installs production only without scripts, then runs electron-builder with the root version', () => {
  const { r, fx, read, done } = packageRun('4.0.0');
  try {
    assert.equal(r.status, 0, r.stderr);
    const api = 'dist/apps/api';
    assert.deepEqual(JSON.parse(read(`${api}/package.json`)).dependencies, { zod: '^4.0.0' });
    assert.equal(read(`${api}/pnpm-lock.yaml`), read('pnpm-lock.yaml'), 'the root lockfile is what the install resolves from');
    assert.match(read(`${api}/pnpm-workspace.yaml`), /nodeLinker: hoisted/);
    assert.match(read('pnpm.args'), /install --prod --no-frozen-lockfile --ignore-scripts/);
    const args = read('eb.args');
    assert.match(args, /-c\.extraMetadata\.version=2026\.12\.7/);
    assert.match(args, /-c\.electronVersion=45\.1\.2/);
    assert.match(args, /--mac/);
    assert.equal(read('eb.claude').trim(), relative(join(fx, 'apps', 'desktop'), join(fx, 'claude-dir')));
  } finally {
    done();
  }
});

test('package.mjs: an installed version the root lockfile does not list fails the build before electron-builder runs', () => {
  const { r, read, done } = packageRun('4.0.1');
  try {
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /does not list: zod@4\.0\.1/);
    assert.equal(read('eb.args'), null, 'nothing was packaged');
  } finally {
    done();
  }
});
