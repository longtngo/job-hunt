import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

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

/** Boots main.ts's createApp on a real, free port (the guard checks Host against it). */
async function boot(shell: boolean, webDir?: string) {
  port = await new Promise<number>((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
  });
  process.env.PORT = String(port);
  if (shell) process.env.JOB_HUNT_SHELL_TOKEN = TOKEN;
  if (webDir) process.env.JOB_HUNT_WEB_DIR = webDir;
  vi.resetModules();
  const { createApp } = await import('../main');
  app = await createApp();
  await app.listen(port, '127.0.0.1');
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
const send = (method: string, path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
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
