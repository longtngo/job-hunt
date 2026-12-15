// bootstrap() as the desktop shell runs it: the order of what it arms before the port opens, and what it tells the shell.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const t = vi.hoisted(() => {
  process.env.JOB_HUNT_SHELL_TOKEN = `tok-${'x'.repeat(40)}`; // shell mode is decided when shell-mode.ts loads
  const order: string[] = [];
  const post = vi.fn((m: unknown) => void order.push(`message ${JSON.stringify(m)}`));
  (process as unknown as { parentPort: unknown }).parentPort = { postMessage: post };
  return { order, post, servers: [] as Server[], apps: [] as INestApplication[] };
});
vi.mock('./shell/children', async (orig) => ({
  ...(await orig<typeof import('./shell/children')>()),
  reapStale: vi.fn((home: string) => void t.order.push(`reapStale ${home}`)),
  clearShellTmp: vi.fn(() => void t.order.push('clearShellTmp')),
  killOnShutdown: vi.fn((server: import('node:http').Server) => (t.servers.push(server), void t.order.push('killOnShutdown'))),
}));
vi.mock('./shell/process-handlers', () => {
  const writeCrash = vi.fn();
  return { writeCrash, installShellProcessHandlers: vi.fn((log: unknown) => void t.order.push(`handlers ${log === writeCrash}`)) };
});

import { bootstrap } from './main';

let home: string;
const ENV = ['JOB_HUNT_HOME', 'JOB_HUNT_AI', 'JOB_HUNT_READER', 'PORT'];
beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true); // Nest's JSON boot log
  home = mkdtempSync(join(tmpdir(), 'jh-bootstrap-'));
  Object.assign(process.env, { JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const a of t.apps.splice(0)) await a.close(); // DB handle and timers
  for (const s of t.servers.splice(0)) await new Promise((r) => s.close(r));
  for (const k of ENV) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

it('arms crash handling, reaps the last run, clears the temp folder and arms shutdown, in that order, before the port opens; then tells the shell the port, on loopback only', async () => {
  const port = await new Promise<number>((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
  });
  process.env.PORT = String(port);
  const sigterm = process.listenerCount('SIGTERM');
  const listen = Server.prototype.listen;
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...a: Parameters<Server['listen']>) {
    t.order.push('listen');
    return listen.apply(this, a);
  });
  const create = NestFactory.create.bind(NestFactory) as (...a: unknown[]) => Promise<INestApplication>;
  vi.spyOn(NestFactory, 'create').mockImplementation((async (...a: unknown[]) => { const app = await create(...a); t.apps.push(app); return app; }) as never);
  await bootstrap();
  expect(process.listenerCount('SIGTERM')).toBeGreaterThan(sigterm); // Nest's shutdown hooks: SIGTERM from the shell runs the module destroy hooks
  expect(t.order).toEqual(['handlers true', `reapStale ${home}`, 'clearShellTmp', 'killOnShutdown', 'listen', `message ${JSON.stringify({ type: 'listening', port })}`]);
  expect(t.servers).toHaveLength(1);
  expect(t.servers[0].address()).toMatchObject({ address: '127.0.0.1', port });
});
