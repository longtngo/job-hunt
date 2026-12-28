import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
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

test('the release builds on both the Mac and Ubuntu 24.04, and the Ubuntu leg runs the sandbox check', () => {
  const jobs = jobsOf(read('.github/workflows/desktop-release.yml'));
  assert.match(jobs.build, /^ {10}- os: macos-latest/m);
  assert.match(jobs.build, /^ {10}- os: ubuntu-24\.04/m);
  assert.match(jobs.build, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.match(jobs.build, /fail-fast: true/);
  const step = jobs.build.split('- name: Check the installed Ubuntu app')[1].split(/^ {6}- /m)[0];
  assert.match(step, /if: runner\.os == 'Linux'/);
  assert.match(step, /bash apps\/desktop\/scripts\/linux-sandbox-check\.sh dist\/desktop\/job-hunt-amd64\.deb/);
});

test('publish gathers every OS upload and lists the .deb beside the Mac files', () => {
  const pub = jobsOf(read('.github/workflows/desktop-release.yml')).publish;
  assert.match(pub, /pattern: release-files-\*\n\s+merge-multiple: true/);
  assert.match(pub, /^ {10}files=\(.*files\/job-hunt-amd64\.deb[^)]*\)$/m);
});

test('each OS uploads only its own files, so a missing one fails that leg', () => {
  const build = jobsOf(read('.github/workflows/desktop-release.yml')).build;
  const ups = [...build.matchAll(/- if: (runner\.os == '\w+')\n\s+uses: actions\/upload-artifact@[^\n]*\n((?: {8}[^\n]*\n)*)/g)];
  assert.deepEqual(ups.map((m) => m[1]), ["runner.os == 'macOS'", "runner.os == 'Linux'", "runner.os == 'Linux'"]); // the third is the extension zip
  for (const m of ups.slice(0, 2)) assert.match(m[2], /name: release-files-\$\{\{ runner\.os \}\}[\s\S]*if-no-files-found: error/);
  assert.match(ups[1][2], /path: dist\/desktop\/job-hunt-amd64\.deb\n/);
});

test('no sandbox-off flag or env var appears in the workflow or the check, except the check\'s unset', () => {
  const lines = [
    ...read('.github/workflows/desktop-release.yml').split('\n'),
    ...read('apps/desktop/scripts/linux-sandbox-check.sh').split('\n'),
  ].filter((l) => /--no-sandbox|ELECTRON_DISABLE_SANDBOX/.test(l));
  assert.deepEqual(lines, ['unset ELECTRON_DISABLE_SANDBOX']);
});

test('the README Ubuntu section has the exact install command and the apt removal step, and no em-dash', () => {
  const section = read('README.md').split('## Install on Ubuntu')[1].split('\n## ')[0];
  assert.ok(
    section.includes(
      'd=$(mktemp -d) && wget -qO "$d/job-hunt-amd64.deb" https://github.com/longtngo/job-hunt/releases/latest/download/job-hunt-amd64.deb && sudo apt install "$d/job-hunt-amd64.deb"',
    ),
  );
  assert.ok(section.includes('sudo apt remove job-hunt'));
  assert.ok(!section.includes('—'), 'no em-dashes');
});

/** Runs `linux-sandbox-check.sh --scan-pid` on a stand-in process whose argv is `flags`; resolves to the script's exit code and stderr. */
async function scanWith(...flags) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)', '--', ...flags], { stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const r = spawnSync('bash', [join(root, 'apps/desktop/scripts/linux-sandbox-check.sh'), '--scan-pid', String(child.pid)], { encoding: 'utf8' });
    return { code: r.status, err: r.stderr };
  } finally {
    child.kill();
  }
}

// --scan-pid reads /proc, which macOS lacks
test('the argv scan passes a clean renderer and fails each sandbox-off flag', { skip: process.platform !== 'linux' && 'needs /proc' }, async () => {
  assert.equal((await scanWith('--type=renderer')).code, 0);
  for (const flag of ['--no-sandbox', '--disable-gpu-sandbox', '--disable-seccomp-filter-sandbox', '--disable-namespace-sandbox', '--disable-setuid-sandbox=1']) {
    const r = await scanWith('--type=renderer', flag);
    assert.equal(r.code, 1, flag);
    assert.match(r.err, /argv scan: pid \d+ runs with --/, flag);
  }
});

test('the check keeps every launch inside its scratch folder, restores the userns setting, and proves the autostart redirect', () => {
  const sh = read('apps/desktop/scripts/linux-sandbox-check.sh');
  assert.match(sh, /^export TMPDIR="\$ud\/tmp" XDG_CONFIG_HOME="\$ud\/xdg"$/m); // not $ud/job-hunt, which the API empties at start
  assert.match(sh, /^prior=\$\(cat \/proc\/sys\/kernel\/apparmor_restrict_unprivileged_userns\)$/m);
  assert.match(sh, /sysctl -w "kernel\.apparmor_restrict_unprivileged_userns=\$prior"/);
  assert.match(sh, /\$ud\/xdg\/autostart\/job-hunt\.desktop/);
  assert.ok(sh.indexOf('export TMPDIR') < sh.indexOf('run_app --smoke'));
  assert.ok(sh.indexOf('trap cleanup EXIT') < sh.indexOf('sudo sysctl -w kernel'));
});

test('the check installs the package it was given even when the same or a newer version is installed', () => {
  assert.match(read('apps/desktop/scripts/linux-sandbox-check.sh'), /^sudo apt-get install -y --reinstall --allow-downgrades "\$deb"$/m);
});

test('the Linux package has a one-line summary', () => {
  assert.match(read('apps/desktop/electron-builder.yml'), /^ {2}synopsis: Job hunt tracker$/m);
});

test('the Mac and Linux builds each point at an app icon that is a 1024x1024 PNG', () => {
  const yml = read('apps/desktop/electron-builder.yml');
  for (const section of ['mac', 'linux']) {
    const block = yml.match(new RegExp(`^${section}:.*\\n((?: {2}.*\\n|\\s*\\n)+)`, 'm'));
    assert.ok(block, `${section}: section found`);
    const icon = block[1].match(/^ {2}icon: (\S+)/m);
    assert.ok(icon, `${section}.icon is set`);
    const png = readFileSync(join(root, 'apps/desktop', icon[1]));
    assert.equal(png.subarray(1, 4).toString(), 'PNG', `${section}.icon is a PNG`);
    assert.equal(png.readUInt32BE(16), 1024, `${section}.icon width`);
    assert.equal(png.readUInt32BE(20), 1024, `${section}.icon height`);
  }
});

test('the release attaches the extension zip from its own Linux upload, and publishes it', () => {
  const jobs = jobsOf(read('.github/workflows/desktop-release.yml'));
  const step = jobs.build.split(/\n(?= {6}- )/).find((s) => /name: release-files-extension\b/.test(s));
  assert.ok(step, 'no upload step named release-files-extension');
  assert.match(step, /if: runner\.os == 'Linux'/);
  assert.match(step, /path: dist\/apps\/web\/job-hunt-extension\.zip\n/);
  assert.match(step, /if-no-files-found: error/);
  assert.doesNotMatch(step, /job-hunt-amd64\.deb/);
  assert.match(jobs.publish, /files=\([^)]*files\/job-hunt-extension\.zip[^)]*\)/);
  assert.match(jobs.publish, /pattern: release-files-\*/);
});
