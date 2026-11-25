import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureApp } from '../app/configure';
import { openDb, type DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { PAGE_READER } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { PROFILE_HOME, ProfileService } from '../profile/profile.service';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { LinkedinViewer } from './linkedin-viewer';

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
let gate: Promise<void>;
let open: () => void;
const browser = {
  check: async () => ({ kind: 'ok' }),
  hasSession: async () => false,
  page: async () => ({ goto: async () => undefined, close: async () => undefined }),
  wipe: async () => undefined,
  // The live view's page: opens at once, sends nothing back.
  context: async () => ({
    newPage: async () => ({ on: () => undefined, goto: async () => undefined, url: () => 'https://www.linkedin.com/login', close: async () => undefined }),
    newCDPSession: async () => ({ on: () => undefined, send: async () => undefined, detach: async () => undefined }),
    on: () => undefined,
    off: () => undefined,
    route: async () => undefined,
    unroute: async () => undefined,
  }),
};
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-integc-'));
  gate = new Promise((r) => (open = r));
  handle = await openDb(home);
  const mod = await Test.createTestingModule({
    controllers: [IntegrationsController],
    providers: [
      IntegrationsService,
      LinkedinViewer,
      ProfileService,
      { provide: DB, useValue: handle },
      { provide: PipelineService, useValue: {} },
      { provide: PROFILE_HOME, useValue: home },
      { provide: LinkedinLane, useValue: new LinkedinLane() },
      { provide: LinkedinBrowser, useValue: browser },
      { provide: PAGE_READER, useValue: { read: async () => (await gate, { text: 'profile' }) } },
    ],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api/integrations`;
});
afterEach(async () => {
  await app.get(LinkedinViewer).close('shutdown');
  await app.close();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const call = async (method: string, path: string, header = true, body?: unknown) => {
  const headers: Record<string, string> = header ? { 'x-job-hunt': '1' } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined, cache: r.headers.get('cache-control') };
};
const settle = () => new Promise((r) => setTimeout(r, 20));

it('routes are reachable with the header', async () => {
  expect(await call('GET', '', false)).toMatchObject({ status: 200, body: { linkedin: { added: false, task: null, view: 'none' } } });
  expect(await call('POST', '/linkedin')).toMatchObject({ status: 201, body: { linkedin: { added: true, login: { state: 'none' } } } });
  expect(await call('POST', '/linkedin/check')).toMatchObject({ status: 202, body: { linkedin: { task: { kind: 'check', running: true } } } });
  await settle();
  expect((await call('GET', '')).body.linkedin).toMatchObject({ login: { state: 'ok' }, task: { kind: 'check', running: false } });
  expect(await call('POST', '/linkedin/profile/read')).toMatchObject({ status: 202, body: { linkedin: { task: { kind: 'profile', running: true } } } });
  expect(await call('POST', '/linkedin/check')).toMatchObject({ status: 409, body: { message: 'LinkedIn is busy; try again when the current check finishes.' } });
  open();
  await settle();
  expect((await call('GET', '')).body.linkedin).toMatchObject({ profile: { source: 'linkedin', chars: 16 } });
  expect(await call('POST', '/linkedin/logout')).toMatchObject({ status: 201, body: { linkedin: { login: { state: 'none' } } } });
  expect(await call('DELETE', '/linkedin')).toMatchObject({ status: 200, body: { linkedin: { added: false, profile: null } } });
});

it.each([
  ['POST', '/linkedin'],
  ['DELETE', '/linkedin'],
  ['POST', '/linkedin/check'],
  ['POST', '/linkedin/profile/read'],
  ['POST', '/linkedin/logout'],
  ['POST', '/linkedin/view'],
])('%s %s without the header → 403, nothing changes', async (method, path) => {
  app.get(ProfileService).addLinkedin();
  expect((await call(method, path, false)).status).toBe(403);
  await settle();
  expect((await call('GET', '')).body.linkedin).toMatchObject({ added: true, task: null, view: 'none', login: { state: 'none', at: null } });
});

it('live view routes: start, second start 409, frame, input validated, tasks refused while open, close', async () => {
  app.get(ProfileService).addLinkedin();
  expect(await call('POST', '/linkedin/view')).toMatchObject({ status: 201, body: { linkedin: { view: 'starting' } } });
  expect(await call('POST', '/linkedin/view')).toMatchObject({ status: 409, body: { message: 'The LinkedIn browser is already open in another window.' } });
  await settle();
  const f = await call('GET', '/linkedin/view/frame?after=0', false);
  expect(f).toMatchObject({ status: 200, cache: 'no-store', body: { state: 'open', viewId: expect.any(String) } });
  expect((await call('GET', '')).body.linkedin.view).toBe('open');
  for (const [m, p] of [['POST', '/linkedin/check'], ['POST', '/linkedin/profile/read'], ['POST', '/linkedin/logout'], ['DELETE', '/linkedin']]) {
    expect(await call(m, p)).toMatchObject({ status: 409, body: { message: 'Close the LinkedIn login first.' } });
  }
  expect((await call('GET', '/linkedin/view/frame?after=-1')).status).toBe(400);
  expect((await call('GET', '/linkedin/view/frame?after=x')).status).toBe(400);
  expect((await call('POST', '/linkedin/view/input', true, { type: 'click', x: 1, y: 1, clickCount: 1, button: 'middle' })).status).toBe(400);
  expect((await call('POST', '/linkedin/view/input', true, { type: 'key', key: 'F5' })).status).toBe(400);
  expect((await call('POST', '/linkedin/view/input', false, { type: 'back' })).status).toBe(403);
  expect(await call('POST', '/linkedin/view/input', true, { type: 'click', x: 1, y: 1, clickCount: 1 })).toMatchObject({ status: 204, body: undefined });
  expect(await call('DELETE', '/linkedin/view')).toMatchObject({ status: 200, body: { linkedin: { view: 'none' } } });
  expect((await call('GET', '/linkedin/view/frame?after=0')).body).toMatchObject({ state: 'closed', reason: 'delete', viewId: f.body.viewId });
  expect((await call('POST', '/linkedin/view/input', true, { type: 'back' })).status).toBe(409);
  expect((await call('POST', '/linkedin/check')).status).toBe(202);
});

it('frame: 204 with no body when nothing changed; 404 before any view', async () => {
  expect((await call('GET', '/linkedin/view/frame?after=0')).status).toBe(404);
  vi.spyOn(app.get(LinkedinViewer), 'frame').mockResolvedValueOnce(null);
  expect(await call('GET', '/linkedin/view/frame?after=5')).toMatchObject({ status: 204, body: undefined });
});
