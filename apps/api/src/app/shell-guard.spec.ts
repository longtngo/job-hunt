import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { proofFor } from './pairing';

const TOKEN = 'tok-' + 'x'.repeat(40);
let home: string;
let web: string;
let app: NestExpressApplication | undefined;
let port: number;
const ENV = ['JOB_HUNT_HOME', 'JOB_HUNT_AI', 'JOB_HUNT_READER', 'JOB_HUNT_SHELL_TOKEN', 'JOB_HUNT_WEB_DIR', 'PORT'];

// The first import of ../main pays the cold transform; load it here, under its own bound, not inside the first test's 5 s.
beforeAll(() => import('../main'), 60_000);
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true); // Nest's JSON boot log
  home = mkdtempSync(join(tmpdir(), 'jh-shell-'));
  web = mkdtempSync(join(tmpdir(), 'jh-web-'));
  writeFileSync(join(web, 'index.html'), '<p>web</p>');
  writeFileSync(join(web, 'a.js'), 'console.log(1)');
  Object.assign(process.env, { JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
  for (const k of ENV) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
  rmSync(web, { recursive: true, force: true });
});

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
  });

/** Boots main.ts's createApp on a real, free port (the guard checks Host against it). */
async function boot(shell: boolean, webDir?: string, pick = freePort) {
  if (webDir) process.env.JOB_HUNT_WEB_DIR = webDir;
  // The guard is built from PORT, so the port is chosen before boot and can be taken before we listen: pick again.
  for (let tries = 1; ; tries++) {
    port = await pick();
    process.env.PORT = String(port);
    if (shell) process.env.JOB_HUNT_SHELL_TOKEN = TOKEN; // each load of the app takes it out of the environment
    vi.resetModules();
    const { createApp } = await import('../main');
    app = await createApp();
    try {
      await app.listen(port, '127.0.0.1');
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || tries === 5) throw e;
      await app.close();
    }
  }
}

// node:http, because fetch forbids setting Host.
const get = (path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), body }));
    });
    req.on('error', reject);
    req.end();
  });
const send = (method: string, path: string, headers: Record<string, string>, payload?: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end(payload);
  });
const auth = { 'x-job-hunt-shell': TOKEN };

it('shell mode: /api/health needs the shell token; chat GET too', async () => {
  await boot(true);
  expect((await get('/api/health')).status).toBe(403);
  expect((await get('/api/jobs/1/chat')).status).toBe(403);
  expect((await get('/api/health', auth)).status).toBe(200);
});

it('shell mode: wrong tokens (same length, shorter, longer, empty) are 403 and do not crash', async () => {
  await boot(true);
  for (const t of ['y'.repeat(TOKEN.length), TOKEN.slice(1), TOKEN + 'x', '']) {
    expect((await get('/api/health', { 'x-job-hunt-shell': t })).status).toBe(403);
  }
  expect((await get('/api/health', auth)).status).toBe(200);
});

it('shell mode: Host localhost:<port> or a wrong port is 403 even with the token', async () => {
  await boot(true);
  expect((await get('/api/health', { ...auth, host: `localhost:${port}` })).status).toBe(403);
  expect((await get('/api/health', { ...auth, host: `127.0.0.1:${port + 1}` })).status).toBe(403);
});

it('shell mode keeps the request guard: cross-site is still 403 with the token', async () => {
  await boot(true);
  expect((await get('/api/health', { ...auth, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
});

it('shell mode with a web dir serves index.html, files, SPA routes; /api misses stay JSON 404; the web files need the token', async () => {
  await boot(true, web);
  expect((await get('/')).status).toBe(403);
  expect((await get('/a.js')).status).toBe(403);
  const root = await get('/', auth);
  expect(root.status).toBe(200);
  expect(root.body).toContain('web');
  expect((await get('/searches', auth)).body).toBe('<p>web</p>');
  const js = await get('/a.js', auth);
  expect(js.status).toBe(200);
  expect(js.body).toBe('console.log(1)');
  const post = await send('POST', '/searches', { ...auth, 'x-job-hunt': '1' });
  expect(post.status).toBe(404);
  expect(post.body).not.toContain('web');
  const miss = await get('/api/nope', auth);
  expect(miss.status).toBe(404);
  expect(miss.type).toContain('application/json');
  expect(JSON.parse(miss.body)).toMatchObject({ statusCode: 404 });
  expect((await get('/api', auth)).type).toContain('application/json');
});

it('shell mode without a web dir serves no web files', async () => {
  await boot(true);
  expect((await get('/', auth)).status).toBe(404);
});

it('shell mode off: no token needed, nothing is served at /', async () => {
  await boot(false, web);
  expect((await get('/api/health')).status).toBe(200);
  expect((await get('/')).status).toBe(404);
});

const P = 'x-job-hunt-pairing';
const C = 'x-job-hunt-pairing-challenge';
const NONCE = '8PHy8_T19vf4-fr7_P3-_w';
const pairing = async () => JSON.parse((await get('/api/extension-pairing', auth)).body) as { code: string; lastUsedAt: string | null };
const keyOf = (code: string) => code.slice(`jh1-${port}-`.length);
const jobsPost = (headers: Record<string, string>, urls: string[] = []) =>
  send('POST', '/api/jobs', { 'x-job-hunt': '1', 'content-type': 'application/json', ...headers }, JSON.stringify({ urls }));
const root = process.getuid?.() === 0;

it('pairing: the code is jh1-<port>-<key>, the same key after a restart, the file 0600 (I6)', async () => {
  await boot(true);
  const first = await pairing();
  expect(first.code).toMatch(new RegExp(`^jh1-${port}-[A-Za-z0-9_-]{43}$`));
  expect(first.lastUsedAt).toBeNull();
  expect(statSync(join(home, 'extension-pairing.json')).mode & 0o777).toBe(0o600);
  const key = keyOf(first.code);
  await app?.close(); app = undefined;
  await boot(true);
  expect(keyOf((await pairing()).code)).toBe(key);
});

it('pairing: a challenge gets the proof for this port, ends at the guard, no-store; the key opens the two routes', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  const ch = await get('/api/job-link-rules', { [C]: NONCE });
  expect(ch.status).toBe(200);
  expect(JSON.parse(ch.body)).toEqual({ proof: proofFor(key, port, NONCE) });
  expect((await get('/api/job-link-rules', { [P]: key })).status).toBe(200);
  expect((await jobsPost({ [P]: key })).status).toBe(201);
  expect((await get('/api/job-link-rules', { [P]: key, origin: 'chrome-extension://abc' })).status).toBe(200); // I3: an extension Origin
});

it('pairing: a key reaches nothing else - every registered route, the web files and spelling variants are 403 (I1, I15)', async () => {
  await boot(true, web);
  const key = keyOf((await pairing()).code);
  type Layer = { route?: { path: string; methods: Record<string, boolean> } };
  const ex = (app as NestExpressApplication).getHttpAdapter().getInstance() as unknown as { router: { stack: Layer[] } };
  const routes = ex.router.stack.flatMap((l) => (l.route ? Object.keys(l.route.methods).map((m) => [m.toUpperCase(), (l.route as NonNullable<Layer['route']>).path.replace(/:\w+/g, '1')] as const) : []));
  expect(routes.length, 'the walk must see the registered routes').toBeGreaterThan(50);
  const extra: (readonly [string, string])[] = [['GET', '/'], ['GET', '/index.html'], ['GET', '/a.js'], ['GET', '/job-hunt-extension.zip'], ['GET', '/searches'],
    ['POST', '/API/jobs'], ['POST', '/api/jobs/'], ['POST', '/api/jobs?x'], ['POST', '//api/jobs'], ['POST', '/api/x/../jobs'], ['POST', '/api/%2e%2e/api/jobs'],
    ['POST', `http://127.0.0.1:${port}/api/jobs`], ['HEAD', '/api/job-link-rules'], ['GET', '/api/job-link-rules/'], ['GET', '/api/extension-pairing'], ['POST', '/api/extension-pairing']];
  for (const [m, path] of [...routes, ...extra]) {
    const allowed = (m === 'GET' && path === '/api/job-link-rules') || (m === 'POST' && path === '/api/jobs');
    const r = await send(m, path, { [P]: key, 'x-job-hunt': '1', 'content-type': 'application/json' }, m === 'GET' || m === 'HEAD' ? undefined : '{"urls":[]}');
    expect([m, path, r.status === 403]).toEqual([m, path, !allowed]);
  }
});

it('pairing: a key is refused the fill routes, reason route (item 95)', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  const headers = { 'x-job-hunt': '1', 'content-type': 'application/json' };
  for (const [method, path] of [['POST', '/api/fill'], ['GET', '/api/fill/x'], ['DELETE', '/api/fill/x']]) {
    const r = await send(method, path, { [P]: key, ...headers }, method === 'POST' ? '{}' : undefined);
    expect([method, r.status, JSON.parse(r.body).message]).toEqual([method, 403, 'pairing: route']);
    // The route is there: the shell is let through to it.
    expect((await send(method, path, { ...auth, ...headers }, method === 'POST' ? '{}' : undefined)).status).not.toBe(403);
  }
});

it('pairing: Host, Sec-Fetch-Site and Origin are checked on key and challenge (I2, I3, I15)', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  for (const h of [{ host: `evil.test:${port}` }, { host: `localhost:${port}` }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-origin' }, { origin: 'http://evil.test' }] as Record<string, string>[]) {
    expect((await get('/api/job-link-rules', { [P]: key, ...h })).status).toBe(403);
    expect((await get('/api/job-link-rules', { [C]: NONCE, ...h })).status).toBe(403);
  }
  expect((await get('/api/job-link-rules', { [P]: key })).status).toBe(200); // Origin absent passes (GET)
});

it('pairing: both headers, wrong keys of any length, a bad nonce are 403 with their reason and do not crash (I11, I21)', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  const both = await get('/api/job-link-rules', { [P]: key, [C]: NONCE });
  expect([both.status, JSON.parse(both.body).message]).toEqual([403, 'pairing: both']);
  for (const k of ['', 'x', key.slice(1), key + 'x', 'y'.repeat(43)]) {
    const r = await get('/api/job-link-rules', { [P]: k });
    expect([r.status, JSON.parse(r.body).message]).toEqual([403, 'pairing: key']);
  }
  expect(JSON.parse((await get('/api/job-link-rules', { [C]: 'x' })).body).message).toBe('pairing: challenge');
  expect((await get('/api/health', auth)).status).toBe(200);
});

it('pairing: New code stops the old key at once, writes lastUsedAt on the next use, survives a restart, stays 0600 (I4, I16)', async () => {
  await boot(true);
  const old = keyOf((await pairing()).code);
  const rotated = await send('POST', '/api/extension-pairing', { ...auth, 'x-job-hunt': '1' });
  expect(rotated.status).toBe(200);
  const fresh = keyOf((JSON.parse(rotated.body) as { code: string }).code);
  expect(fresh).not.toBe(old);
  expect(JSON.parse((await get('/api/job-link-rules', { [P]: old })).body).message).toBe('pairing: key');
  expect((await get('/api/job-link-rules', { [P]: fresh })).status).toBe(200);
  expect(statSync(join(home, 'extension-pairing.json')).mode & 0o777).toBe(0o600);
  await app?.close(); app = undefined;
  await boot(true);
  const after = await pairing();
  expect(keyOf(after.code)).toBe(fresh);
  expect(after.lastUsedAt).not.toBeNull();
});

it('pairing: the key never reaches a log line or a refusal body; the pairing routes refuse a key (I5)', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const bodies: string[] = [];
  bodies.push((await get('/api/job-link-rules', { [P]: key.slice(1) + 'A' })).body);
  bodies.push((await get('/api/profile', { [P]: key })).body);
  bodies.push((await get('/api/extension-pairing', { [P]: key })).body);
  await get('/api/job-link-rules', { [P]: key });
  await send('POST', '/api/extension-pairing', { ...auth, 'x-job-hunt': '1' });
  expect(JSON.parse(bodies[2] as string).statusCode).toBe(403);
  const written = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('');
  expect(JSON.stringify(warn.mock.calls) + written + bodies.join('')).not.toContain(key);
  expect(JSON.stringify(warn.mock.calls)).toContain('pairing: route'); // the refusal is logged, by reason
});

it.skipIf(root)('pairing: an unreadable key file is never replaced; pairing 403 unavailable, GET 500, Try again re-reads (I17)', async () => {
  const f = join(home, 'extension-pairing.json');
  const K = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
  writeFileSync(f, JSON.stringify({ key: K, lastUsedAt: null }));
  chmodSync(f, 0o000);
  await boot(true);
  expect(JSON.parse((await get('/api/job-link-rules', { [P]: K })).body).message).toBe('pairing: unavailable');
  expect(JSON.parse((await get('/api/job-link-rules', { [C]: NONCE })).body).message).toBe('pairing: unavailable');
  expect((await get('/api/extension-pairing', auth)).status).toBe(500);
  chmodSync(f, 0o600);
  expect(readFileSync(f, 'utf8')).toBe(JSON.stringify({ key: K, lastUsedAt: null }));
  expect(keyOf((await pairing()).code)).toBe(K);
  expect((await get('/api/job-link-rules', { [P]: K })).status).toBe(200);
});

it('pairing: no shell mode, no pairing routes', async () => {
  await boot(false);
  expect((await get('/api/extension-pairing')).status).toBe(404);
});

it('pairing: a challenge is not a use: no-store, nothing marked paired, lastUsedAt untouched; a key request is marked', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  const { paired } = await import('./pairing'); // the instance this boot loaded
  const marked = vi.spyOn(paired, 'add');
  const cache = await new Promise<string | undefined>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/api/job-link-rules', headers: { host: `127.0.0.1:${port}`, [C]: NONCE } }, (res) => { res.resume(); resolve(res.headers['cache-control']); }).on('error', reject).end();
  });
  expect(cache).toBe('no-store');
  expect(marked).not.toHaveBeenCalled();
  expect((await pairing()).lastUsedAt).toBeNull();
  await get('/api/job-link-rules', { [P]: key });
  expect(marked.mock.calls.map(([req]) => req.url)).toEqual(['/api/job-link-rules']);
});

it('pairing: the replies that carry the key are no-store, on GET and POST', async () => {
  await boot(true);
  const cache = (method: string) => new Promise<[number | undefined, string | undefined]>((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/api/extension-pairing', method, headers: { host: `127.0.0.1:${port}`, ...auth, 'x-job-hunt': '1' } }, (res) => { res.resume(); resolve([res.statusCode, res.headers['cache-control']]); }).on('error', reject).end();
  });
  expect(await cache('GET')).toEqual([200, 'no-store']);
  expect(await cache('POST')).toEqual([200, 'no-store']);
});

it('boot picks another port when the one it picked is taken before it listens', async () => {
  const taken = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => taken.once('listening', r));
  const busy = (taken.address() as { port: number }).port;
  let picks = 0;
  try {
    await boot(true, undefined, async () => (picks++ ? freePort() : busy));
    expect([picks, port === busy]).toEqual([2, false]);
    expect((await get('/api/health', auth)).status).toBe(200);
    expect((await get('/api/health')).status).toBe(403); // still shell mode
  } finally {
    taken.close();
  }
});

it('pairing: a healthy store is not re-read, so a key file removed under it does not mint a new code', async () => {
  await boot(true);
  const first = (await pairing()).code;
  rmSync(join(home, 'extension-pairing.json'));
  expect((await pairing()).code).toBe(first);
});

it.skipIf(root)('pairing: New code that cannot be saved is a 500 and the old key keeps working; an unreadable file names itself', async () => {
  await boot(true);
  const old = keyOf((await pairing()).code);
  chmodSync(home, 0o500);
  try {
    expect((await send('POST', '/api/extension-pairing', { ...auth, 'x-job-hunt': '1' })).status).toBe(500);
    expect(keyOf((await pairing()).code)).toBe(old);
    expect((await get('/api/job-link-rules', { [P]: old })).status).toBe(200);
  } finally {
    chmodSync(home, 0o700);
  }
  await app?.close(); app = undefined;
  chmodSync(join(home, 'extension-pairing.json'), 0o000);
  await boot(true);
  const res = await get('/api/extension-pairing', auth);
  expect([res.status, JSON.parse(res.body).message]).toEqual([500, "Couldn't read the pairing file"]);
});

it('pairing: a paired POST /api/jobs answers {} - no duplicate or archive detail; the shell still gets the full body (I14)', async () => {
  await boot(true);
  const key = keyOf((await pairing()).code);
  const url = 'https://boards.greenhouse.io/acme/jobs/1';
  const shellFirst = await jobsPost(auth, [url]);
  expect(Object.keys(JSON.parse(shellFirst.body))).toEqual(expect.arrayContaining(['created', 'duplicates', 'archived']));
  const keyed = await jobsPost({ [P]: key }, [url]);
  expect([keyed.status, JSON.parse(keyed.body)]).toEqual([201, {}]);
  const shellAgain = JSON.parse((await jobsPost(auth, [url])).body) as { duplicates: unknown[] };
  expect(shellAgain.duplicates).toHaveLength(1);
  // the trimmed answer is not a skipped add: a link only the extension sent is on the board
  const own = 'https://boards.greenhouse.io/acme/jobs/2';
  expect(JSON.parse((await jobsPost({ [P]: key }, [own])).body)).toEqual({});
  expect((JSON.parse((await jobsPost(auth, [own])).body) as { duplicates: unknown[] }).duplicates).toHaveLength(1);
});

it.each([{}, { pass: false }, { passed: true }])('pairing: a verdict of %j is not a pass: 403, nothing marked paired, no use recorded', async (verdict) => {
  vi.doMock('./pairing', async (original) => ({ ...(await original<typeof import('./pairing')>()), checkPairing: () => verdict }));
  try {
    await boot(true);
    const { paired } = await import('./pairing');
    const marked = vi.spyOn(paired, 'add');
    const r = await get('/api/job-link-rules');
    expect([r.status, JSON.parse(r.body).message]).toEqual([403, 'Missing shell token']);
    expect(marked).not.toHaveBeenCalled();
    expect((await pairing()).lastUsedAt).toBeNull();
  } finally {
    vi.doUnmock('./pairing');
  }
});
