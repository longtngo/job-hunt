import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const generator = join(here, 'make-install-sh.mjs');
const root = mkdtempSync(join(tmpdir(), 'jhi-'));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const gen = (dmg, version, env = {}) =>
  spawnSync(
    'node',
    [generator, dmg, version, join(dmg + '.out', 'install.sh')],
    { encoding: 'utf8', env: { ...process.env, ...env } },
  );

/** A dmg fixture under `dir`/`name`; returns { dmg, script } with the script generated into a sibling folder. */
function release(dir, name, version = '2026.12.0', content = 'dmg bytes') {
  mkdirSync(dir, { recursive: true });
  const dmg = join(dir, name);
  writeFileSync(dmg, content);
  mkdirSync(dmg + '.out', { recursive: true });
  const r = gen(dmg, version);
  return { dmg, script: join(dmg + '.out', 'install.sh'), r };
}

test('the script holds the exact URL and checksum, is one function called on the last line', () => {
  const { script, r } = release(
    join(root, 'plain'),
    'job-hunt-2026.12.0-arm64.dmg',
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(statSync(script).mode & 0o100, 'the script is executable');
  const text = readFileSync(script, 'utf8');
  assert.match(
    text,
    new RegExp(
      `url='https://github.com/longtngo/job-hunt/releases/download/v2026\\.12\\.0/job-hunt-2026\\.12\\.0-arm64\\.dmg'`,
    ),
  );
  assert.ok(text.includes(`sha256='${sha('dmg bytes')}'`));
  assert.ok(
    text.includes(`curl -fsSL --proto '=https'`) &&
      text.includes(`osascript -e 'quit app "job-hunt"'`),
  );
  assert.ok(!/@[A-Z0-9_]+@/.test(text), 'no placeholder left');
  assert.equal(text.trimEnd().split('\n').at(-1), 'main "$@"');
  assert.equal((text.match(/^main\(\)/gm) ?? []).length, 1);
  execFileSync('sh', ['-n', script]);
});

test('a file name with anything after .dmg is refused', () => {
  for (const [i, name] of ['job-hunt.dmg$(x)', 'job-hunt.dmg;x', 'job-hunt.dmg\n', 'job-hunt.dmg.sh', 'job-hunt.dmg x'].entries()) {
    const bad = release(join(root, `sfx-${i}`), name);
    assert.notEqual(bad.r.status, 0, `file name ${JSON.stringify(name)} must be refused`);
    assert.ok(!existsSync(bad.script));
  }
});

test('hostile names: a hostile folder is harmless, a hostile file, version or repo is refused and writes nothing', () => {
  const hostile = [
    'a b',
    'a\nb',
    'a$b',
    'a|b',
    'a[b',
    'a*b',
    '-a',
    "a'b",
    'a;b',
    'a`b`',
  ];
  for (const [i, h] of hostile.entries()) {
    const ok = release(
      join(root, `dir-${i}-${h}`),
      'job-hunt-2026.12.0-arm64.dmg',
    );
    assert.equal(ok.r.status, 0, `folder ${JSON.stringify(h)}: ${ok.r.stderr}`);
    execFileSync('sh', ['-n', ok.script]);
    const bad = release(join(root, `file-${i}`), `${h}.dmg`);
    assert.notEqual(
      bad.r.status,
      0,
      `file name ${JSON.stringify(h)} must be refused`,
    );
    assert.ok(
      !existsSync(bad.script),
      `file name ${JSON.stringify(h)} wrote a script`,
    );
  }
  for (const v of [
    ...hostile.map((h) => `2026.12.0${h}`),
    '2026.13.0',
    '2026.12.01',
    'v2026.12.0',
    '',
    '2026.12.0\n',
  ]) {
    const bad = release(
      join(root, `ver-${Buffer.from(v).toString('hex')}`),
      'a.dmg',
      v,
    );
    assert.notEqual(
      bad.r.status,
      0,
      `version ${JSON.stringify(v)} must be refused`,
    );
    assert.ok(!existsSync(bad.script));
  }
  for (const repo of hostile
    .filter((h) => h !== '-a')
    .map((h) => `o/r${h}`)
    .concat(['o', 'o/r/x', '/r', 'o/'])) {
    const dmg = join(root, 'plain', 'job-hunt-2026.12.0-arm64.dmg');
    const out = join(root, `repo-${Buffer.from(repo).toString('hex')}.sh`);
    const r = spawnSync('node', [generator, dmg, '2026.12.0', out], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REPOSITORY: repo },
    });
    assert.notEqual(
      r.status,
      0,
      `repo ${JSON.stringify(repo)} must be refused`,
    );
    assert.ok(!existsSync(out));
  }
});

// ---- running the script against stand-ins for the Mac tools ----------------------------------------------------------
const generated = release(
  join(root, 'run'),
  'job-hunt-2026.12.0-arm64.dmg',
  '2026.12.0',
  'the real dmg',
);
const template = readFileSync(generated.script, 'utf8');

/** Runs `text` with fake Mac tools first on PATH. Returns { status, calls, apps, work }. */
function run(
  text,
  {
    uname = ['Darwin', 'arm64'],
    curlBody = 'the real dmg',
    stillRunning = false,
    runningFor = 0, // how many pgrep calls answer "running" (the app quits after that)
    dittoFails = false,
    attachFails = false,
    detachFails = false,
    preinstalled = true,
    appsName = 'apps',
    mvFails = false, // the move of job-hunt.app.new into place fails
    rmOldFails = false, // deleting job-hunt.app.old fails once the new app is in place
    interrupt = undefined, // { after: 'ditto' | 'swap', signal: 'INT' | 'TERM' | 'HUP' }: the user hits Ctrl-C (or the system stops it) at that step
    seed = undefined, // called with the apps folder before the run, to plant stale files
  } = {},
) {
  const dir = mkdtempSync(join(root, 'run-'));
  const bin = join(dir, 'bin');
  const apps = join(dir, appsName);
  const tmp = join(dir, 'tmp');
  const log = join(dir, 'calls.log');
  for (const d of [bin, apps, tmp]) mkdirSync(d);
  if (preinstalled) {
    mkdirSync(join(apps, 'job-hunt.app'));
    writeFileSync(join(apps, 'job-hunt.app', 'version'), 'old');
  }
  seed?.(apps);
  const stub = (name, body) => {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`,
    );
    chmodSync(join(bin, name), 0o755);
  };
  stub('uname', `[ "$1" = -s ] && echo ${uname[0]} || echo ${uname[1]}`);
  stub(
    'curl',
    `while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done; printf '%s' '${curlBody}' > "$out"`,
  );
  stub('shasum', 'sha256sum "$3"');
  stub('osascript', 'true');
  stub(
    'pgrep',
    `c=$(cat '${dir}/pgrep.n' 2>/dev/null || echo 0); echo $((c + 1)) > '${dir}/pgrep.n'; [ "$c" -lt ${stillRunning ? 1000 : runningFor} ]`,
  );
  stub('sleep', 'true');
  stub('hdiutil', '[ "$1" = attach ] && for a; do m="$a"; done; true');
  stub(
    'ditto',
    dittoFails
      ? 'mkdir -p "$2"; echo partial > "$2/partial"; exit 1'
      : 'mkdir -p "$2" && echo new > "$2/version"',
  );
  stub('open', 'true');
  if (mvFails)
    stub(
      'mv',
      'case "$1" in *job-hunt.app.new) exit 1;; esac; exec /bin/mv "$@"',
    );
  if (rmOldFails)
    stub(
      'rm',
      'for a; do case "$a" in *job-hunt.app.old) [ "$(cat "${a%.old}/version" 2>/dev/null)" = new ] && exit 1;; esac; done; exec /bin/rm "$@"',
    );
  if (interrupt) {
    // The signal goes to the installer (the stub's parent); the stub then outlives it a moment, as a slow copy or move would.
    const hit = `kill -${interrupt.signal} $PPID; /bin/sleep 1`;
    if (interrupt.after === 'ditto')
      stub('ditto', `mkdir -p "$2" && echo new > "$2/version"; ${hit}`);
    else
      stub('mv', `/bin/mv "$@"; case "$1" in */job-hunt.app) ${hit};; esac`);
  }
  // hdiutil attach must leave the app inside the mountpoint: its fake does so for the last-but-one argument
  stub(
    'hdiutil',
    `if [ "$1" = attach ]; then ${attachFails ? 'exit 1;' : ''} while [ $# -gt 0 ]; do [ "$1" = -mountpoint ] && m="$2"; shift; done; mkdir -p "$m/job-hunt.app"; : > '${dir}/mounted'; fi
     if [ "$1" = detach ]; then ${detachFails ? 'exit 1;' : ''} rm -f '${dir}/mounted'; fi`,
  );
  const script = join(dir, 'install.sh');
  writeFileSync(script, text.replace('apps=/Applications', `apps='${apps}'`));
  if (text === template)
    assert.ok(
      readFileSync(script, 'utf8').includes(`apps='${apps}'`),
      'the test redirected /Applications',
    );
  const r = spawnSync('sh', [script], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: tmp },
  });
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8').split('\n').filter(Boolean)
    : [];
  const version = (p) =>
    existsSync(join(apps, p, 'version'))
      ? readFileSync(join(apps, p, 'version'), 'utf8').trim()
      : null;
  return {
    ...r,
    calls,
    appVersion: version('job-hunt.app'),
    newVersion: version('job-hunt.app.new'),
    oldVersion: version('job-hunt.app.old'),
    apps,
    appsEntries: readdirSync(apps),
    mounted: existsSync(join(dir, 'mounted')),
    leftovers: readdirSync(tmp),
  };
}
const names = (calls) => calls.map((c) => c.split(' ')[0]);

test('a full run: quit, download with the pinned flags, verify, mount, copy, unmount, open; temp files gone', () => {
  const r = run(template, { runningFor: 2 });
  assert.equal(r.status, 0, r.stderr);
  const order = names(r.calls).filter((n) =>
    ['osascript', 'curl', 'shasum', 'hdiutil', 'ditto', 'open'].includes(n),
  );
  assert.deepEqual(order, [
    'curl',
    'shasum',
    'osascript', // the app was running
    'hdiutil',
    'ditto',
    'hdiutil',
    'open',
  ]);
  assert.ok(r.calls.some((c) => c.startsWith('curl -fsSL --proto =https ')));
  assert.ok(r.calls.some((c) => c.startsWith('shasum -a 256 ')), 'SHA-256, not another digest');
  assert.ok(r.calls.some((c) => c.startsWith('hdiutil attach -nobrowse -readonly ')), 'mounted read-only and out of the Finder');
  assert.ok(r.calls.some((c) => c === 'osascript -e quit app "job-hunt"'));
  assert.equal(r.appVersion, 'new');
  assert.deepEqual(r.leftovers, []);
});

test('refusals leave the installed app alone and touch nothing', () => {
  const wrongSum = run(template, { curlBody: 'tampered' });
  assert.notEqual(wrongSum.status, 0);
  assert.ok(
    !names(wrongSum.calls).some((n) =>
      ['osascript', 'hdiutil', 'ditto', 'open'].includes(n),
    ),
    'a bad checksum stops before anything changes',
  );
  assert.equal(wrongSum.appVersion, 'old');
  assert.deepEqual(wrongSum.leftovers, []);

  const intel = run(template, { uname: ['Darwin', 'x86_64'] });
  assert.notEqual(intel.status, 0);
  assert.ok(!names(intel.calls).includes('curl'));

  const linux = run(template, { uname: ['Linux', 'arm64'] });
  assert.notEqual(linux.status, 0);
  assert.ok(!names(linux.calls).includes('curl'));

  const running = run(template, { stillRunning: true });
  assert.notEqual(running.status, 0);
  assert.ok(
    !names(running.calls).some((n) => ['hdiutil', 'ditto', 'open'].includes(n)),
    'a copy that will not quit is not replaced',
  );
  assert.equal(running.appVersion, 'old');

  const copyFails = run(template, { dittoFails: true });
  assert.notEqual(copyFails.status, 0);
  assert.ok(!names(copyFails.calls).includes('open'));
  assert.equal(copyFails.appVersion, 'old', 'a failed copy keeps the old app');
  assert.deepEqual(
    copyFails.appsEntries,
    ['job-hunt.app'],
    'a failed copy leaves no partial job-hunt.app.new',
  );
  assert.equal(copyFails.mounted, false);

  const attachFails = run(template, { attachFails: true });
  assert.notEqual(attachFails.status, 0);
  assert.ok(
    !names(attachFails.calls).some((n) => ['ditto', 'open'].includes(n)),
  );
  assert.equal(attachFails.appVersion, 'old');
  assert.deepEqual(attachFails.appsEntries, ['job-hunt.app']);
  assert.equal(attachFails.mounted, false);
  assert.ok(
    copyFails.calls.some((c) => c.startsWith('hdiutil detach')),
    'the image is unmounted after a failure',
  );
});

for (const signal of ['INT', 'TERM', 'HUP']) {
  for (const after of ['ditto', 'swap']) {
    test(`${signal} after the ${after} step (dash skips the EXIT trap on a signal): the old app is back, no .new, image unmounted, temp gone`, () => {
      const r = run(template, { interrupt: { after, signal } });
      assert.equal(r.status, { INT: 130, TERM: 143, HUP: 129 }[signal], r.stderr);
      assert.equal(r.appVersion, 'old');
      assert.deepEqual(r.appsEntries, ['job-hunt.app']);
      assert.equal(r.mounted, false);
      assert.deepEqual(r.leftovers, []);
      assert.ok(!names(r.calls).includes('open'));
    });
  }
}

test('an app that takes several seconds to quit is waited for, one second at a time', () => {
  const r = run(template, { runningFor: 10 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(names(r.calls).filter((n) => n === 'sleep').length >= 5);
  assert.equal(r.appVersion, 'new');
});

test('a first install does not ask any app to quit; a running app is asked once', () => {
  const first = run(template, { preinstalled: false });
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!names(first.calls).includes('osascript'));
  assert.equal(first.appVersion, 'new');
  const running = run(template, { runningFor: 2 });
  assert.equal(names(running.calls).filter((n) => n === 'osascript').length, 1);
});

test('once the new app is in place, a failed unmount warns and still opens it; the folder is kept while mounted', () => {
  for (const appsName of ['apps', 'my apps $x;`y`*[z]\nw']) {
    const r = run(template, { detachFails: true, appsName });
    assert.equal(r.status, 0, `${JSON.stringify(appsName)}: ${r.stderr}`);
    assert.match(r.stderr, /Could not unmount/);
    assert.ok(names(r.calls).includes('open'), 'the app is still opened');
    assert.equal(r.appVersion, 'new');
    assert.deepEqual(r.appsEntries, ['job-hunt.app']);
    assert.ok(
      r.calls.filter((c) => c.startsWith('hdiutil detach')).length >= 2,
      'the exit trap tries again',
    );
    assert.deepEqual(
      r.leftovers.length,
      1,
      'the work folder is not deleted into a mounted image',
    );
  }
  const ok = run(template, { detachFails: false, appsName: 'a b$x' });
  assert.equal(ok.status, 0);
  assert.deepEqual(ok.leftovers, []);
});

const plant = (name, version, extra) => (apps) => {
  mkdirSync(join(apps, name), { recursive: true });
  writeFileSync(join(apps, name, 'version'), version);
  if (extra) writeFileSync(join(apps, name, extra), 'junk');
};

test('a failed move of the new app into place puts the old app back, exits non-zero, mounts nothing', () => {
  for (const appsName of ['apps', 'my apps $x;`y`*[z]\nw']) {
    const r = run(template, { mvFails: true, appsName });
    assert.notEqual(r.status, 0);
    assert.equal(r.appVersion, 'old', 'the old app is back at job-hunt.app');
    assert.deepEqual(r.appsEntries, ['job-hunt.app'], 'no .new or .old left');
    assert.ok(!names(r.calls).includes('open'));
    assert.equal(r.mounted, false);
    assert.deepEqual(r.leftovers, []);
  }
});

test('a failed delete of the old copy after the swap warns; the new app stays and the install succeeds', () => {
  for (const appsName of ['apps', 'my apps $x;`y`*[z]\nw']) {
    const r = run(template, { rmOldFails: true, appsName });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Could not remove the old copy/);
    assert.equal(r.appVersion, 'new');
    assert.equal(r.oldVersion, 'old', 'the old copy is left for the user');
    assert.ok(names(r.calls).includes('open'));
    assert.equal(r.mounted, false);
  }
});

test('files left by an interrupted run are handled, not mistaken for this run', () => {
  // stale .new (partial) and stale .old beside an installed app: both go, the new app is installed
  const both = run(template, {
    seed: (a) => {
      plant('job-hunt.app.new', 'partial', 'junk')(a);
      plant('job-hunt.app.old', 'stale')(a);
    },
  });
  assert.equal(both.status, 0, both.stderr);
  assert.equal(both.appVersion, 'new');
  assert.deepEqual(both.appsEntries, ['job-hunt.app']);
  assert.ok(!existsSync(join(both.apps, 'job-hunt.app', 'junk')));
  // killed between the two moves: only .old exists, and it is the only copy of the app
  const orphan = (extra) =>
    run(template, {
      preinstalled: false,
      seed: (a) => {
        plant('job-hunt.app.old', 'the only copy')(a);
        plant('job-hunt.app.new', 'partial')(a);
      },
      ...extra,
    });
  const recovered = orphan({ mvFails: true });
  assert.notEqual(recovered.status, 0);
  assert.equal(recovered.appVersion, 'the only copy');
  assert.deepEqual(recovered.appsEntries, ['job-hunt.app']);
  // a failure before anything is touched leaves the only copy where it was
  const early = orphan({ attachFails: true });
  assert.notEqual(early.status, 0);
  assert.equal(early.oldVersion, 'the only copy');
  const ok = orphan({});
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.appVersion, 'new');
  assert.deepEqual(ok.appsEntries, ['job-hunt.app']);
});

test('a first install with a failed move keeps the copy it made (it is the only one)', () => {
  const r = run(template, { preinstalled: false, mvFails: true });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.appsEntries, ['job-hunt.app.new']);
});

test('a download cut at ANY byte runs nothing, except cuts that already hold the whole program and its final call', () => {
  const dir = mkdtempSync(join(root, 'cut-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const n of [
    'uname',
    'mktemp',
    'curl',
    'hdiutil',
    'ditto',
    'rm',
    'mv',
    'open',
    'osascript',
  ]) {
    writeFileSync(
      join(bin, n),
      `#!/bin/sh\necho ${n} >> '${dir}/log'\necho Linux\n`,
    );
    chmodSync(join(bin, n), 0o755);
  }
  const script = join(dir, 'install.sh');
  writeFileSync(script, template);
  const len = Buffer.byteLength(template);
  const driver = `
    for n in $2; do
      head -c "$n" "$1" > "$3/p"; : > "$3/log"
      PATH="$4" /bin/sh "$3/p" >/dev/null 2>&1 </dev/null
      [ -s "$3/log" ] && echo "$n"
    done; true`;
  // every byte of the tail (where the call is), and a coarse grid plus every line boundary before it
  const cuts = new Set();
  for (let i = Math.max(1, len - 300); i <= len; i++) cuts.add(i);
  for (let i = 1; i < len; i += 7) cuts.add(i);
  for (const m of template.matchAll(/\n/g)) cuts.add(m.index + 1);
  const list = [...cuts].sort((a, b) => a - b).join(' ');
  const out = spawnSync('sh', ['-c', driver, 'x', script, list, dir, bin], {
    encoding: 'utf8',
  }).stdout;
  const ran = out.split('\n').filter(Boolean).map(Number);
  const mainCall = template.lastIndexOf('\nmain "$@"') + 1; // byte offset of the final call
  // From the word `main` on, the prefix is the whole function plus a call to it: the complete program.
  assert.ok(ran.length > 0, 'the harness sees a run when the call is there');
  assert.ok(
    ran.every((n) => n >= mainCall + 4),
    `cuts that ran something before the final call: ${ran.filter((n) => n < mainCall + 4).slice(0, 5)}`,
  );
  // `main`, `main `, `main "$@"` and `main "$@"\n`: a cut inside the quotes is a syntax error and runs nothing
  assert.deepEqual(
    ran,
    [4, 5, 9, 10].map((k) => mainCall + k),
  );
});

test.after(() => rmSync(root, { recursive: true, force: true }));
