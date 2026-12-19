import type { NestExpressApplication } from '@nestjs/platform-express';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const TOKEN = 'tok-' + 'x'.repeat(40);
const ENV = ['JOB_HUNT_HOME', 'JOB_HUNT_AI', 'JOB_HUNT_READER', 'JOB_HUNT_SHELL_TOKEN', 'CLAUDE_BIN', 'CLAUDE_CONFIG_DIR', 'PORT'];
let home: string;
let app: NestExpressApplication | undefined;
let port: number;

// The first import of ../main pays the cold transform; load it here, under its own bound, not inside the first test's 5 s.
beforeAll(() => import('../main'), 60_000);
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  home = mkdtempSync(join(tmpdir(), 'jh-shellmod-'));
  const bin = join(home, 'claude');
  writeFileSync(bin, '#!/bin/sh\necho \'{"loggedIn":false}\'\nexit 1\n');
  chmodSync(bin, 0o755);
  Object.assign(process.env, { JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake', CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: join(home, 'cc') });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
  for (const k of ENV) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

async function boot(shell: boolean) {
  port = await new Promise<number>((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
  });
  process.env.PORT = String(port);
  if (shell) process.env.JOB_HUNT_SHELL_TOKEN = TOKEN;
  vi.resetModules();
  const { createApp } = await import('../main');
  app = await createApp();
  await app.listen(port, '127.0.0.1');
}
// node:http, because fetch forbids setting Host.
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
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

it('shell mode off: the desktop-only routes are 404', async () => {
  await boot(false);
  expect((await get('/api/ai/auth')).status).toBe(404);
  expect((await get('/api/browser')).status).toBe(404);
  expect((await get('/api/health')).status).toBe(200);
});

it('shell mode on: both routes answer with the shell header, and not without it', async () => {
  await boot(true);
  expect((await get('/api/ai/auth')).status).toBe(403);
  expect((await get('/api/browser')).status).toBe(403);
  const a = await get('/api/ai/auth', auth);
  expect(a.status, a.body).toBe(200);
  expect(JSON.parse(a.body).loggedIn).toBe(false);
  const b = await get('/api/browser', auth);
  expect(b.status).toBe(200);
  expect(JSON.parse(b.body)).toHaveProperty('installed');
});

it('setup flag: kept in the data folder, so it outlives the app and a new port', async () => {
  await boot(true);
  expect(JSON.parse((await get('/api/setup', auth)).body)).toEqual({ done: false });
  expect((await get('/api/setup/done', auth, 'POST')).status).toBe(403); // a write needs x-job-hunt too
  expect((await get('/api/setup/done', { ...auth, 'x-job-hunt': '1' }, 'POST')).status).toBe(204);
  expect(JSON.parse((await get('/api/setup', auth)).body)).toEqual({ done: true });
  await app?.close();
  await boot(true); // a new port, so a new origin: only the data folder carries over
  expect(JSON.parse((await get('/api/setup', auth)).body)).toEqual({ done: true });
});

it('setup flag: a fresh data folder is not done, and shell mode off has no such route', async () => {
  await boot(false);
  expect((await get('/api/setup')).status).toBe(404);
  await app?.close();
  await boot(true);
  expect(JSON.parse((await get('/api/setup', auth)).body)).toEqual({ done: false });
  expect((await get('/api/setup')).status).toBe(403);
});
