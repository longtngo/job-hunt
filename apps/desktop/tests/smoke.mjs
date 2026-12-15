// Desktop smoke test: builds api, web and desktop, then drives the real Electron app on an X display.
//   Linux: the menu bar icon (new Tray) needs a GTK display connection, so --ozone-platform=headless aborts (SIGABRT). The display is DISPLAY if set,
//   else an Xvfb the smoke starts (CI), else the login session's Xwayland (a shell that lost DISPLAY); none of them: the smoke refuses to run.
//   arm 1  --smoke: the API origin loads, window.open('https://example.com') opens no window (the URL goes to openExternal),
//          every local screen loads with the preload bridge; exit 0.
//   arm 2  squatter: the API child is killed by pid, something else takes its port; the window must already be on the
//          local Restarting screen and the squatter must never see x-job-hunt-shell.
// Run: pnpm nx run desktop:smoke   (SMOKE_SKIP_BUILD=1 skips the builds; SMOKE_SHOTS=<dir> keeps the screenshots.)
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// The real binary, not the .bin shim: signals sent to the shim never reach the app.
const electron = createRequire(join(root, 'package.json'))('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
let xvfb = null; // the Xvfb this run started, if any (ours to stop)
const launched = new Set(); // apps still running: { pid, userData }
const killGroup = (pid) => {
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`refusing to signal group of pid ${pid}`); // -1 would signal every process of the user
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // no such group: already gone
  }
};

/** `ps` pinned to UTC and the C locale, exactly as the API pinned it when it wrote children.json. */
function psField(field, pid) {
  try {
    return execFileSync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], {
      env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}
/**
 * The API's tracked children (browser install, login) run in their own process groups, outside the app's. children.json records
 * them; one is ours to signal only while its pid is valid and start time and command still match the record (the API's reapStale rule).
 */
function recordedChildren(userData) {
  try {
    const records = JSON.parse(readFileSync(join(userData, 'home', 'children.json'), 'utf8'));
    return records.filter(
      (r) => r && Number.isInteger(r.pid) && r.pid > 1 && r.pid <= 0x3fffffff && r.start && r.command && psField('lstart', r.pid) === r.start && psField('command', r.pid) === r.command,
    );
  } catch {
    return [];
  }
}
/** The app must not have registered itself as a login item (on macOS that would be the dev Electron binary). */
const noLoginItem = (app, what) => check(!app.shellLog().includes('login item registered'), `${what}: no login item registered`);
const killApp = (app) => {
  for (const r of recordedChildren(app.userData)) killGroup(r.pid); // read before the group dies: the API cannot clean up its record
  killGroup(app.pid);
};
const cleanup = () => {
  xvfb?.kill('SIGKILL'); // only the pid we spawned
  for (const app of launched) killApp(app);
  launched.clear();
  rmSync(canary, { force: true }); // the file only: the folder is the installed app's when TMPDIR is unset
};
process.on('exit', cleanup); // an uncaught error must not leave the app behind
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (cleanup(), process.exit(1))); // a default-handled signal skips 'exit'
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

if (!process.env.SMOKE_SKIP_BUILD) {
  for (const target of ['api:build:production', 'web:build', 'desktop:build']) {
    execFileSync('pnpm', ['nx', 'run', target], { cwd: root, stdio: 'inherit', env: { ...process.env, NX_DAEMON: 'false' } });
  }
}

const parentTmp = process.env.TMPDIR || tmpdir();
const work = mkdtempSync('/tmp/jhs-'); // short on purpose: Chromium's socket paths (in userData and TMPDIR) must stay under ~100 chars
// The API empties <tmpdir>/job-hunt at boot: a file planted in the parent's must survive, because the app gets its own TMPDIR.
const canaryDir = join(parentTmp, 'job-hunt');
mkdirSync(canaryDir, { recursive: true });
const canary = join(canaryDir, `smoke-canary-${process.pid}`);
writeFileSync(canary, 'planted by desktop smoke; safe to delete');
const shots = process.env.SMOKE_SHOTS || join(work, 'shots');
mkdirSync(shots, { recursive: true });
const display = await displayEnv(); // after the canary: a refusal still runs cleanup

function bindable(port) {
  return new Promise((resolve) => {
    const s = createTcp();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
async function freePort(from = 4800) {
  for (let p = from; p < 4850; p++) if (await bindable(p)) return p;
  throw new Error('no free port in 4800-4849');
}

/**
 * The environment that gives Electron an X display on Linux (undefined elsewhere: macOS needs nothing). Throws when there is none.
 * The tray cannot be created without one, so a display-less run would only prove the harness, not the app.
 */
async function displayEnv() {
  if (process.platform !== 'linux') return undefined;
  if (process.env.DISPLAY) return {};
  const uid = process.getuid?.();
  const auths = existsSync(`/run/user/${uid}`) ? readdirSync(`/run/user/${uid}`).filter((f) => f.startsWith('.mutter-Xwaylandauth.')) : [];
  const sockets = existsSync('/tmp/.X11-unix') ? readdirSync('/tmp/.X11-unix').filter((f) => /^X\d+$/.test(f)) : [];
  if (spawnSync('Xvfb', ['-version'], { stdio: 'ignore' }).error === undefined) {
    for (let n = 90; n < 110; n++) {
      if (sockets.includes(`X${n}`) || existsSync(`/tmp/.X${n}-lock`)) continue;
      xvfb = spawn('Xvfb', [`:${n}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
      for (let i = 0; i < 100 && !existsSync(`/tmp/.X11-unix/X${n}`); i++) await sleep(50);
      if (existsSync(`/tmp/.X11-unix/X${n}`)) return { DISPLAY: `:${n}` };
      xvfb.kill('SIGKILL');
      xvfb = null;
    }
  }
  if (auths.length === 1 && sockets.includes('X0')) return { DISPLAY: ':0', XAUTHORITY: `/run/user/${uid}/${auths[0]}` }; // GNOME's Xwayland
  throw new Error('no X display: set DISPLAY, or install Xvfb (the smoke starts it itself)');
}
/** Starts the app on a fresh userData whose saved port is `port`; returns the handles the arms need. */
function launch(name, port, extraArgs, debugPort, extraEnv = {}) {
  const userData = join(work, name);
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, 'port'), `${port}\n`);
  writeFileSync(join(userData, 'login-item-set'), ''); // the app's first-launch login registration must never run on a developer's machine
  const out = join(work, `${name}.out`);
  const tmp = join(work, `${name}-tmp`);
  mkdirSync(tmp, { recursive: true });
  // --disable-gpu: on a real desktop display (no Xvfb) the GL swap path waits for the compositor's presentation feedback, which stops coming after
  // a few dozen frames; every Page.captureScreenshot then takes ~4.7-5.0 s, against the app's 5 s bound (measured 81 shots: p50 4685 ms, max 4967 ms).
  // Software compositing never waits on it (60 shots: all under 110 ms).
  const child = spawn(electron, [join(root, 'dist/apps/desktop/main.js'), '--no-sandbox', '--disable-gpu', ...(display ? ['--ozone-platform=x11'] : []), `--user-data-dir=${userData}`, ...(debugPort ? [`--remote-debugging-port=${debugPort}`] : []), ...extraArgs], {
    cwd: root,
    env: { ...process.env, ...display, TMPDIR: tmp, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake', JOB_HUNT_SHOTS_DIR: shots, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // its own process group: one signal reaches the app, its helpers and the API child
  });
  const handle = { pid: child.pid, userData };
  launched.add(handle);
  const chunks = [];
  child.stdout.on('data', (c) => chunks.push(c));
  child.stderr.on('data', (c) => chunks.push(c));
  const exited = new Promise((resolve) => child.once('exit', (code, sig) => resolve({ code, sig })));
  const shellLog = () => (existsSync(join(userData, 'logs/shell.log')) ? readFileSync(join(userData, 'logs/shell.log'), 'utf8') : '');
  const dump = () => writeFileSync(out, Buffer.concat(chunks)) || out;
  return { child, exited, shellLog, dump, userData, handle };
}

/** Runs `expression` in the app's current page over the DevTools protocol (the page itself must do the asking). */
async function inPage(debugPort, expression) {
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = () => reject(new Error('devtools socket')))));
  const result = new Promise((resolve) => (ws.onmessage = (m) => resolve(JSON.parse(m.data))));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const r = await result;
  ws.close();
  return r.result?.result?.value;
}

/**
 * After an arm: nothing of the app may still run, neither its process group nor the API's recorded children. Leftovers are killed.
 * `expectClean` false (the arm SIGKILLed the API itself, which orphans its children by design): they are killed and reported, not failed.
 */
async function reap(app, what, expectClean = true) {
  const groupAlive = () => {
    try {
      process.kill(-app.handle.pid, 0);
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  };
  const orphans = recordedChildren(app.userData); // taken first: the records go away with the API
  const orphanAlive = () => orphans.some((r) => psField('lstart', r.pid) === r.start && psField('command', r.pid) === r.command);
  for (let i = 0; i < 50 && (groupAlive() || orphanAlive()); i++) await sleep(100);
  const leaked = groupAlive() || orphanAlive();
  if (leaked) killApp(app.handle);
  for (const r of orphans) if (orphanAlive()) killGroup(r.pid);
  launched.delete(app.handle); // gone: the exit net must never signal a group id the OS may reuse
  if (expectClean) check(!leaked, `${what}: no process of the app or of its API children is left`);
  else console.log(`info ${what}: ${leaked ? 'leftovers killed' : 'nothing left'} (${orphans.length} recorded API children)`);
}

async function until(what, fn, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const listenOn = (server, port) =>
  new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => resolve(true));
  });

async function arm1() {
  const port = await freePort();
  const app = launch('arm1', port, ['--smoke']);
  try {
    const res = await Promise.race([app.exited, sleep(90_000).then(() => 'timeout')]);
    check(res !== 'timeout' && res.code === 0, `--smoke exits 0 (got ${JSON.stringify(res)})`);
    const log = app.shellLog();
    check(log.includes(`loaded http://127.0.0.1:${port}/`), 'the API origin loaded in the window');
    check(log.includes('openExternal https://example.com/'), 'window.open went to openExternal, not into a window');
    check(/diagnostics [1-9]\d* chars, health live \(smoke: clipboard untouched\)/.test(log), 'copyDiagnostics ran and left the clipboard alone');
    check(/^\S+ tray job-hunt is running$/m.test(log), 'the menu bar polled /api/health with the shell header and shows Running');
    check(/smoke ok/.test(log), 'smoke finished ok (one window, bridge on every local screen)');
    check(await bindable(port), 'the API child is gone after exit (port free)');
    check(existsSync(join(shots, 'app.png')), 'screenshot of the app window');
  } finally {
    if (app.child.exitCode === null) killApp(app.handle);
  }
  noLoginItem(app, 'arm 1');
  await reap(app, 'arm 1');
  if (failures.length) console.log(`app output: ${app.dump()}`);
}

/** The window's close is prevented while a tray exists; a quit (SIGTERM -> app.quit, like Quit and Cmd-Q) must still end the app. */
async function armQuit() {
  const port = await freePort();
  const app = launch('arm3', port, []);
  try {
    await until('API origin load', () => app.shellLog().includes(`loaded http://127.0.0.1:${port}/`));
    check(app.shellLog().includes('tray job-hunt is running'), 'quit arm: the menu bar is up');
    app.child.kill('SIGTERM');
    const res = await Promise.race([app.exited, sleep(20_000).then(() => 'timeout')]);
    check(res !== 'timeout' && res.code === 0, `quit arm: app.quit() ends the app with exit 0 (got ${JSON.stringify(res)})`);
    check(await bindable(port), 'quit arm: the API child is gone (port free)');
  } finally {
    if (app.child.exitCode === null) killApp(app.handle);
  }
  noLoginItem(app, 'quit arm');
  await reap(app, 'quit arm');
  if (failures.length) console.log(`app output: ${app.dump()}`);
}

/** No tray (some Linux desktops): there is no way back to a hidden window, so close must close; the login item and App Nap block are still set up. */
async function armNoTray() {
  const port = await freePort();
  const app = launch('arm4', port, ['--smoke'], undefined, { JOB_HUNT_TEST_NO_TRAY: '1' });
  try {
    const res = await Promise.race([app.exited, sleep(90_000).then(() => 'timeout')]);
    const log = app.shellLog();
    check(res !== 'timeout' && res.code === 0 && !log.includes('smoke FAILED') && log.includes('closing the window must end the app'), `no-tray arm: closing the window ended the app with exit 0 (got ${JSON.stringify(res)})`);
    check(log.includes('tray unavailable'), 'no-tray arm: the missing tray was logged');
  } finally {
    if (app.child.exitCode === null) killApp(app.handle);
  }
  noLoginItem(app, 'no-tray arm');
  await reap(app, 'no-tray arm');
  if (failures.length) console.log(`app output: ${app.dump()}`);
}

async function arm2() {
  const port = await freePort();
  const debugPort = await freePort(port + 1);
  const app = launch('arm2', port, [], debugPort);
  const requests = [];
  let squatter = null;
  try {
    await until('API origin load', () => app.shellLog().includes(`loaded http://127.0.0.1:${port}/`));
    const pid = Number(/api spawned pid=(\d+)/.exec(app.shellLog())?.[1]);
    if (!Number.isInteger(pid) || pid <= 1) throw new Error(`bad API pid in shell.log: ${pid}`); // never signal pid 0/1
    await sleep(2500); // let the page settle
    // The page asks every 5 ms: right after the kill it is still on the API origin until the shell navigates it away.
    await inPage(debugPort, `setInterval(() => fetch('/api/health').catch(() => {}), 5), 0`);
    const before = app.shellLog().split('\n').length;
    process.kill(pid, 'SIGKILL');
    // The squatter binds once the shell has handled the child's exit (the line is logged just before the token is dropped, in one tick). A bind
    // before that is a race nothing can close: the exit event reaches the shell ~15 ms after the port is free, and the page's requests in that gap
    // legitimately carry the live token (this failed ~1 run in 6 even before the menu bar existed).
    await until('the shell to see the child exit', () => app.shellLog().split('\n').slice(before - 1).some((l) => l.includes('api exit')), 10_000);
    // The squatter then binds as soon as the dead child's port is free.
    squatter = createServer((req, res) => {
      requests.push({ url: req.url, shell: req.headers['x-job-hunt-shell'] });
      res.statusCode = 200;
      res.end('squatter');
    });
    for (let tries = 0; !(await listenOn(squatter, port)); tries++) {
      if (tries > 5000) throw new Error('could not take the dead child port');
      await sleep(1);
    }
    const onScreen = await until('Restarting screen after the child died', () => app.shellLog().split('\n').slice(before).some((l) => l.endsWith('screen restarting')), 10_000).then(() => true, () => false);
    check(onScreen, 'the window showed the local Restarting screen after the child died');
    // A page left on the API origin polls on its own only when visible (never headless), so make the current page ask, as often as it likes.
    const poke = `fetch('http://127.0.0.1:${port}/api/health', { mode: 'no-cors' }).then(() => 'sent', () => 'refused')`;
    const answers = [];
    for (let i = 0; i < 5; i++) {
      answers.push(await inPage(debugPort, poke));
      await sleep(400);
    }
    check(answers.every((a) => a === 'sent' || a === 'refused'), `the page's own requests were made (${answers.join(',')})`);
    check(answers.every((a) => a === 'refused'), 'the window could not send a request to the squatter after the child died');
    check(!requests.some((r) => r.shell !== undefined), `the squatter never saw x-job-hunt-shell (${requests.length} requests, ${requests.filter((r) => r.shell !== undefined).length} with it)`);
    check(requests.length === 0, 'the squatter saw no request at all from the window');
    check(existsSync(join(shots, 'restarting.png')), 'screenshot of the Restarting screen');
  } catch (e) {
    check(false, `squatter arm: ${e.message}`);
  } finally {
    squatter?.close();
    if (app.child.exitCode === null) {
      app.child.kill('SIGTERM');
      const res = await Promise.race([app.exited, sleep(25_000).then(() => 'timeout')]);
      if (res === 'timeout') killApp(app.handle);
    }
  }
  noLoginItem(app, 'arm 2');
  await reap(app, 'arm 2', false);
  if (failures.length) console.log(`app output: ${app.dump()}`);
}

try {
  await arm1();
  await arm2();
  await armQuit();
  await armNoTray();
  check(existsSync(canary), "a file in the parent's TMPDIR/job-hunt survived (the app cleared its own temp folder, not ours)");
} finally {
  cleanup();
  if (!failures.length && !process.env.SMOKE_SHOTS) rmSync(work, { recursive: true, force: true });
  else console.log(`kept ${work}`);
}
process.exit(failures.length ? 1 : 0);
