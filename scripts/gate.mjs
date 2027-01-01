// The full test run before a release, with its long suites side by side:  node scripts/gate.mjs
//
// 1. lint, typecheck, build   2. the small unit suites and the extension's, alone: its timing tests need a quiet machine
// 3. the web unit tests, alone: many of them wait a fixed short time for the page
// 4. side by side: the browser tests in shards (each with its own API, database, home folder and ports) and the api tests
//
// Every suite runs even after a red one, and a red one is said at once. A suite is also red when it hangs, or runs another number of
// tests than there are: Vitest and Playwright can both exit 0 having run none.
// Exit: 0 all green | 1 red | 2 green, but only part was asked for (--only, --part, --files): that is no gate.
// GitHub runs every part on a machine of its own (.github/workflows/full-tests.yml): --only api --part 2/3.
// It needs about 8 GB of memory and 12 cores. Logs: dist/gate/<start time>/.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = join(import.meta.dirname, '..');
const TIMINGS = join(import.meta.dirname, 'gate-timings.json');
/** Files whose tests may go to different shards: each test makes its own job. Every other file stays whole, as its tests may build on each other. */
const SPLIT = new Set(['typed.spec.ts']);
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, ''); // eslint-disable-line no-control-regex
const read = (file) => plain(readFileSync(file, 'utf8'));
const seconds = (n, unit) => Number(n) * { ms: 0.001, s: 1, m: 60 }[unit];

/** The tests of `playwright test --list`, in order. Throws when the list and its own total differ, or it is empty. */
export function listed(text) {
  const tests = [...plain(text).matchAll(/^\s+\[(\S+)\] › (?:src\/)?(\S+?):\d+:\d+ › (.*)$/gm)].map(([, project, file, title]) => ({ project, file, title: title.trim() }));
  const total = Number(/^Total: (\d+) tests?/m.exec(plain(text))?.[1] ?? NaN);
  if (!tests.length || tests.length !== total) throw new Error(`read ${tests.length} tests from the list, which says ${total}`);
  return tests;
}

const unit = (t) => (SPLIT.has(t.file) ? `${t.file} › ${t.title}` : t.file);
/** Every test in exactly one of `n` shards, evened out by the last measured times. Old times cost balance, never a test. */
export function plan(tests, timings, n) {
  const units = new Map();
  for (const t of tests) units.set(unit(t), [...(units.get(unit(t)) ?? []), t]);
  const cost = ([key, of]) => timings[key] ?? (key.includes('/') ? 1 : of.length * 3); // a unit test file, api/src/a.spec.ts: the slow ones have a time
  const shards = Array.from({ length: n }, () => ({ cost: 0, keys: new Set() }));
  for (const u of [...units].sort((a, b) => cost(b) - cost(a))) {
    const least = shards.reduce((a, b) => (b.cost < a.cost ? b : a));
    least.cost += cost(u);
    least.keys.add(u[0]);
  }
  return shards.map((s) => tests.filter((t) => s.keys.has(unit(t))));
}

/** "2/5": the second of five parts. */
export function share(text) {
  const [, i, n] = /^(\d+)\/(\d+)$/.exec(text)?.map(Number) ?? [];
  if (!(i >= 1 && i <= n)) throw new Error(`"${text}" is no part, such as 2/5`);
  return [i, n];
}

/** Seconds per file (per test of a SPLIT file) from the logs of a run, for `plan`. */
export function timed(logs) {
  const sum = {};
  for (const [, project, file, n, u] of logs.map(plain).join('\n').matchAll(/^ *[✓❯] +(api|extension|alone|web) +(\S+) \(\d+ tests?[^)]*\) +(\d+(?:\.\d+)?)(ms|s)\s*$/gm)) if (seconds(n, u) >= 3) sum[`${project === 'alone' ? 'extension' : project}/${file}`] = seconds(n, u);
  for (const [, file, title, n, u] of logs.map(plain).join('\n').matchAll(/^\s*\S\s+\d+ \[\S+\] › (?:src\/)?(\S+?):\d+:\d+ › (.*) \((\d+(?:\.\d+)?)(ms|s|m)\)\s*$/gm)) {
    const key = unit({ file, title: title.trim() });
    sum[key] = (sum[key] ?? 0) + seconds(n, u);
  }
  return Object.fromEntries(Object.entries(sum).sort().map(([k, s]) => [k, Math.round(s * 10) / 10]));
}

/** What is wrong with a shard that was given `want` tests, or '' when each of them passed. */
export function wrong({ code, late, log, want }) {
  const count = (what) => Number([...plain(log).matchAll(new RegExp(`^ +(\\d+) ${what}`, 'gm'))].at(-1)?.[1] ?? 0);
  const passed = count('passed');
  const bad = ['failed', 'flaky', 'skipped', 'interrupted', 'did not run'].filter((w) => count(w)).map((w) => `${count(w)} ${w}`);
  if (late) bad.unshift('ran out of time');
  else if (code !== 0) bad.unshift(`exit ${code}`);
  return bad.length || passed !== want || !(want > 0) ? [`${passed} of ${want} passed`, ...bad].join(', ') : '';
}

/** What is wrong with the number of test files `project` ran, by the nx log, or ''. */
export function files(log, project, want) {
  const own = plain(log).split(/^(?=> nx run )/m).filter((part) => new RegExp(`^> nx run ${project}:test\\b`).test(part)).join('');
  const ran = Number([...own.matchAll(/^ *Test Files .*\((\d+)\)/gm)].at(-1)?.[1] ?? 0);
  return want > 0 && ran === want ? '' : `${project} ran ${ran} test files of ${want}`;
}

/** How Vitest itself ended when that is wrong, or ''. Without its summary it was killed or crashed: then also the last thing it said. */
export function ended({ code, late, log }) {
  if (late) return 'ran out of time';
  if (code === 0) return '';
  const how = typeof code === 'string' ? `killed by ${code}` : `exit ${code}`;
  return /^ *Test Files /m.test(plain(log)) ? how : `${how} before the end, after: ${plain(log).trim().split('\n').at(-1)?.trim() || 'nothing'}`;
}

const free = (port) => Promise.all(['127.0.0.1', '::1'].map((host) => new Promise((done) => {
  const s = createServer();
  s.once('error', (e) => done(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'));
  s.listen(port, host, () => s.close(() => done(true)));
}))).then((all) => all.every(Boolean));

const running = new Set();
const stop = (child, signal) => { try { process.kill(-child.pid, signal); } catch { /* gone */ } };
/** Runs a command with its output in `log`. `late`: it was stopped after `limit` seconds. */
function run(cmd, args, { log, limit, env, cwd = ROOT, grace = 30 }) {
  return new Promise((done) => {
    const out = openSync(log, 'w');
    // Its own process group, so a stop reaches everything it started.
    // The same run everywhere: for GitHub, nx writes its log in another form, and Nx's Playwright preset tries a failed test again.
    const child = spawn(cmd, args, { cwd, env: { ...process.env, CI: undefined, GITHUB_ACTIONS: undefined, NX_DAEMON: 'false', ...env }, stdio: ['ignore', out, out], detached: true });
    closeSync(out);
    running.add(child);
    let late = false, hard;
    const soft = setTimeout(() => { late = true; stop(child, 'SIGTERM'); hard = setTimeout(() => stop(child, 'SIGKILL'), grace * 1000); }, limit * 1000);
    const end = (code) => { clearTimeout(soft); clearTimeout(hard); running.delete(child); done({ code, late }); };
    child.once('error', (e) => { writeFileSync(log, String(e)); end(127); });
    child.once('exit', (code, signal) => end(code ?? signal));
  });
}

/** The browser suite. Resolves to what is wrong, or ''. */
export async function browser({ out, shards: n, part, api = 3600, web = 4600, only, limit = 1500, grace, say = console.log }) {
  const ports = Array.from({ length: n }, (_, i) => [api + i + 1, web + i + 1]);
  for (const p of ports.flat()) if (!(await free(p))) return `port ${p} is in use`;
  const nx = await run('pnpm', ['nx', 'run-many', '-t', 'build', '-p', 'api', 'extension', '--configuration=development', '--skip-nx-cache', '--output-style=static'], { log: join(out, 'browser-build.log'), limit: 600, grace });
  if (nx.code !== 0) return 'the build failed';
  const playwright = ['exec', 'playwright', 'test', '-c', 'playwright.shard.config.mts', '--no-deps', '--forbid-only'];
  const cwd = join(ROOT, 'apps/web-e2e');
  const list = join(out, 'browser-list.txt');
  if ((await run('pnpm', [...playwright, '--list'], { log: list, limit: 300, cwd, grace })).code !== 0) return 'the tests could not be listed';
  let of;
  try { of = plan(listed(read(list)), JSON.parse(readFileSync(TIMINGS, 'utf8')), n); } catch (e) { return e.message; }
  if (part) of = of.map((tests, i) => (i + 1 === part ? tests : null));
  if (only) of = of.map((tests) => tests.filter((t) => only.includes(t.file)));
  if (!of.flat().length) return `no test in ${only}`;
  const found = await Promise.all(of.map(async (tests, i) => {
    if (!tests) return '';
    if (!tests.length) return only ? '' : `shard ${i + 1} has no tests`;
    const mine = join(out, `shard${i + 1}.txt`), log = join(out, `shard${i + 1}.log`);
    writeFileSync(mine, tests.map((t) => `[${t.project}] › ${t.file} › ${t.title}\n`).join(''));
    const env = { E2E_SHARD: String(i + 1), E2E_API_PORT: String(ports[i][0]), E2E_WEB_PORT: String(ports[i][1]) };
    const end = await run('pnpm', [...playwright, '--workers=1', '--reporter=list', '--test-list', mine], { log, limit, env, cwd, grace });
    const left = [];
    for (const p of ports[i]) if (!(await free(p))) left.push(p);
    const bad = [wrong({ ...end, log: read(log), want: tests.length }), left.length && `left a server on port ${left.join(' and ')}`].filter(Boolean).join(', ');
    say(`  shard ${i + 1}: ${bad ? `RED, ${bad}` : `${tests.length} passed`}`);
    return bad && `shard ${i + 1}: ${bad}`;
  }));
  return found.filter(Boolean).join('; ');
}

async function main() {
  const { values: o } = parseArgs({ options: {
    shards: { type: 'string', default: '4' }, 'api-workers': { type: 'string', default: '6' }, 'web-workers': { type: 'string', default: '6' }, out: { type: 'string' },
    only: { type: 'string' }, part: { type: 'string' }, files: { type: 'string' }, 'api-files': { type: 'string' }, timings: { type: 'string', multiple: true },
  } });
  if (o.timings) return writeFileSync(TIMINGS, `${JSON.stringify(timed(o.timings.map((f) => readFileSync(f, 'utf8'))), null, 2)}\n`);
  const part = o.only ?? o.part ?? o.files ?? o['api-files'];
  const mine = o.part && share(o.part);
  if (mine && !['api', 'extension', 'web', 'browser'].includes(o.only)) throw new Error('--part needs one suite: --only api, extension, web or browser');
  if (!part && execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })) throw new Error('the tree has changes that are in no commit');
  const out = o.out ? resolve(o.out) : join(ROOT, 'dist/gate', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(out, { recursive: true });
  const start = Date.now();
  const tracked = (dir) => execFileSync('git', ['ls-files', dir], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => /\.(test|spec)\.([cm]?[jt]s|[jt]sx)$/.test(f));
  const nx = async (name, args, workers) => {
    const log = join(out, `${name}.log`);
    const { code, late } = await run('pnpm', ['nx', ...args], { log, limit: 1800, env: workers && { VITEST_MAX_WORKERS: String(workers) } });
    return { log: read(log), bad: late ? 'ran out of time' : code === 0 ? '' : `exit ${code}` };
  };
  const flags = ['--skip-nx-cache', '--output-style=static'];
  /** One project's Vitest files, or this part of them. */
  const vitest = async (project, workers, only) => {
    let specs = tracked(`apps/${project}`).map((f) => f.slice('apps/'.length));
    if (mine) specs = plan(specs.map((file) => ({ file })), JSON.parse(readFileSync(TIMINGS, 'utf8')), mine[1])[mine[0] - 1].map((t) => t.file);
    const pick = only ?? (mine ? specs.map((f) => f.slice(project.length + 1)) : []);
    const built = project === 'extension' ? await nx('extension-build', ['run-many', '-t', 'build', '-p', 'extension', 'api', ...flags]) : { bad: '' };
    if (built.bad) return `the build failed, ${built.bad}`;
    // Not through nx, which says of a killed Vitest only that it "exited with non-zero status code".
    const log = join(out, `${project}.log`);
    const { code, late } = await run(process.execPath, [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--allowOnly=false', ...pick], { log, limit: 1800, cwd: join(ROOT, 'apps', project), env: { VITEST_MAX_WORKERS: String(workers) } });
    return ended({ code, late, log: read(log) }) || (only ? '' : files(`> nx run ${project}:test\n${read(log)}`, project, specs.length));
  };
  const suites = {
    static: async () => (await nx('static', ['run-many', '-t', 'lint', 'typecheck', 'build', '--parallel=2', ...flags])).bad,
    // Two calls: only Vitest takes --allowOnly=false (a focused test then fails), and everything else, a new project too, runs as it is.
    small: async () => {
      const small = (name, pick, rest = []) => nx(name, ['run-many', '-t', 'test', '--parallel=1', ...pick, ...flags, ...rest], 2);
      const { log, bad } = await small('small', ['-p', 'shared', 'desktop'], ['--', '--allowOnly=false']);
      const other = await small('small-node', ['--exclude=api,web,extension,shared,desktop']);
      const node = [...other.log.matchAll(/^ℹ pass [1-9]/gm)].length; // the scripts and site suites run on node --test
      return [bad, other.bad, files(log, 'shared', tracked('libs/shared').length), files(log, 'desktop', tracked('apps/desktop/src').length), node < 2 && 'scripts or site ran no tests'].filter(Boolean).join(', ');
    },
    extension: () => vitest('extension', 2),
    browser: () => browser({ out, shards: mine?.[1] ?? Number(o.shards), part: mine?.[0], only: o.files?.split(',') }),
    api: () => vitest('api', o['api-workers'], o['api-files']?.split(',')),
    web: () => vitest('web', o['web-workers']),
  };
  const wanted = o.only?.split(',') ?? Object.keys(suites);
  for (const w of wanted) if (!suites[w]) throw new Error(`no suite "${w}": ${Object.keys(suites).join(', ')}`);
  const minutes = (from) => `${((Date.now() - from) / 60_000).toFixed(1)} min`;
  const red = [];
  const suite = async (name) => {
    if (!wanted.includes(name)) return;
    const from = Date.now();
    const bad = await suites[name]().catch((e) => String(e));
    if (bad) red.push(name);
    console.log(`${bad ? 'RED  ' : 'green'} ${name}, ${minutes(from)}${bad ? `: ${bad}` : ''}`);
  };
  console.log(`logs: ${out}`);
  await suite('static');
  await suite('small');
  await suite('extension');
  await suite('web');
  await Promise.all(['browser', 'api'].map(suite));
  console.log(`${red.length ? `RED: ${red.join(', ')}` : part ? 'green, but only a part: not a gate' : 'GATE GREEN'}, ${minutes(start)}`);
  process.exitCode = red.length ? 1 : part ? 2 : 0;
}

if (import.meta.main) {
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => { for (const c of running) stop(c, 'SIGTERM'); console.log(`RED: stopped by ${s}`); process.exit(1); });
  await main().catch((e) => { console.error(`RED: ${e.message}`); process.exitCode = 1; });
}
