import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

/** The workflow's jobs as { name: text }: a job starts at a two-space key under `jobs:`. */
function jobsOf(text) {
  const body = text.split(/^jobs:\n/m)[1];
  const jobs = {};
  for (const part of body.split(/^(?= {2}[\w-]+:\n)/m)) {
    const name = part.match(/^ {2}([\w-]+):/m)?.[1];
    if (name) jobs[name] = part;
  }
  return jobs;
}

test('the job that runs dependency and build code has a read-only token that checkout does not keep', () => {
  const jobs = jobsOf(read('.github/workflows/desktop-release.yml'));
  const code = Object.entries(jobs).filter(([, t]) =>
    /pnpm install|setup-node/.test(t),
  );
  assert.ok(code.length >= 1, 'the fixture sees the build job');
  for (const [name, text] of code) {
    assert.doesNotMatch(
      text,
      /contents:\s*write/,
      `${name} holds a write token`,
    );
    for (const m of text.matchAll(
      /uses: actions\/checkout@[^\n]*\n((?: {8}[^\n]*\n)*)/g,
    ))
      assert.match(
        m[1],
        /persist-credentials:\s*false/,
        `${name}: checkout keeps the token`,
      );
    assert.match(text, /actions\/checkout/, `${name} checks out`);
  }
});

test('the job that holds contents: write runs no checkout, install or build', () => {
  const jobs = jobsOf(read('.github/workflows/desktop-release.yml'));
  const writers = Object.entries(jobs).filter(([, t]) =>
    /contents:\s*write/.test(t),
  );
  assert.deepEqual(
    writers.map(([n]) => n),
    ['publish'],
  );
  for (const [name, text] of writers)
    assert.doesNotMatch(text, /actions\/checkout|pnpm|setup-node|\bnx\b/, name);
  assert.match(jobs.publish, /environment: release/);
  assert.match(jobs.publish, /needs: build/);
});

test('CI uses the Node major the README requires', () => {
  const need = read('README.md').match(/^Node (\d+),/m)[1];
  assert.match(
    read('.github/workflows/desktop-release.yml'),
    new RegExp(`node-version: ${need}\\b`),
  );
});

test('every third-party action is pinned to a full commit SHA with its version in a trailing comment', () => {
  const uses = [...read('.github/workflows/desktop-release.yml').matchAll(/^\s*-?\s*uses:\s*(\S+)(.*)$/gm)];
  assert.ok(uses.length >= 5, 'the scan found the workflow steps');
  for (const [, ref, rest] of uses) {
    assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${ref} is not pinned to a commit SHA`);
    assert.match(rest, /^\s+#\s*v\d/, `${ref} has no version comment`);
  }
});

test('the README names the paid plan and the real menu item, and the removal steps sign out first', () => {
  const readme = read('README.md');
  assert.match(readme, /You need a paid Claude plan \(Pro or Max\)/);
  const steps = readme.split('### Removing job-hunt')[1].split('\n## ')[0];
  assert.match(steps, /Profile & settings/);
  assert.match(steps, /1\. .*Sign out of Claude.*Keychain/);
  assert.match(steps, /Start when I log in.*Quit job-hunt/s);
  assert.ok(!readme.includes('—'), 'no em-dashes');
});

test('the packaged-app check runs Playwright CLI as plain node through the Helper binary too, not only the main binary', () => {
  const text = read('.github/workflows/desktop-release.yml');
  const step = text.split('- name: Smoke test the packaged app')[1].split(/^ {6}- /m)[0];
  assert.match(step, /ELECTRON_RUN_AS_NODE=1 "\$app" "\$res\/api\/node_modules\/playwright\/cli\.js" --version/);
  const helper = step.match(/helper="([^"]+)"/)?.[1];
  assert.equal(
    helper,
    'dist/desktop/mac-arm64/job-hunt.app/Contents/Frameworks/job-hunt Helper.app/Contents/MacOS/job-hunt Helper',
  );
  assert.match(step, /ELECTRON_RUN_AS_NODE=1 "\$helper" "\$res\/api\/node_modules\/playwright\/cli\.js" --version/);
});

test('the tag is checked for its shape and against the package.json version before anything is built', () => {
  const text = read('.github/workflows/desktop-release.yml');
  const step = text.split('- name: Tag matches the version')[1].split(/^ {6}- /m)[0];
  assert.match(step, /grep -Eq '\^v\[0-9\]\{4\}\\\.\(\[1-9\]\|1\[0-2\]\)\\\.\(0\|\[1-9\]\[0-9\]\*\)\$'/);
  assert.match(step, /\[ "\$TAG" != "v\$version" \]/);
  assert.equal((step.match(/exit 1/g) ?? []).length, 2);
  assert.ok(text.indexOf('- name: Tag matches the version') < text.indexOf('pnpm install'), 'the check runs before the install');
});

test('the tag name reaches a script only through an env mapping, never pasted into the shell text', () => {
  const lines = read('.github/workflows/desktop-release.yml').split('\n').filter((l) => l.includes('github.ref_name'));
  assert.equal(lines.length, 3, 'the check, install.sh and publish steps');
  for (const l of lines) assert.match(l, /^ {10}TAG: \$\{\{ github\.ref_name \}\}$/, l);
});

test('the workflow runs on version tags only, with a read-only default token, a locked install, and fails on a missing file or a bad install.sh', () => {
  const text = read('.github/workflows/desktop-release.yml');
  assert.match(text, /^on:\n {2}push:\n {4}tags: \['v\*'\]\n/m);
  assert.match(text, /^permissions:\n {2}contents: read\n/m);
  assert.equal(text.match(/^permissions:/gm).length, 1, 'one top-level block; the publish job has its own at job level');
  assert.match(text, /pnpm install --frozen-lockfile/);
  assert.match(text, /sh -n dist\/desktop\/install\.sh/);
  assert.match(text, /if-no-files-found: error/);
});
