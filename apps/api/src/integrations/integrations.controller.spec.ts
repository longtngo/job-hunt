import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureApp } from '../app/configure';
import { APPLY_GATE } from '../apply/apply-browser';
import { ApplyService } from '../apply/apply.service';
import { openDb, type DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { PAGE_READER } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { PROFILE_HOME, ProfileService } from '../profile/profile.service';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { GreenhouseViewer } from './greenhouse-viewer';
import { LinkedinViewer } from './linkedin-viewer';

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
let gate: Promise<void>;
/** What the Greenhouse view did to the apply gate, in order, and the self request's answer. */
let gateLog: string[];
let selfStatus: number;
let cookieLog: unknown[];
const fakeGate = {
  reset: () => void gateLog.push('reset'),
  armUser: () => void gateLog.push('armUser'),
  noteUserAction: (t: string) => void gateLog.push(`note ${t}`),
  closeUser: () => void gateLog.push('closeUser'),
};
/** The default start page the view loads, and the guard's verdict on each request the page asks for (CDP Fetch.requestPaused). */
let gotoLog: string[];
let fetchLog: string[];
let paused: ((e: unknown) => void)[];
const ghCtx = {
  newPage: async () => ({ on: () => undefined, goto: async (u: string) => void gotoLog.push(u), url: () => 'https://my.greenhouse.io/users/sign_in', close: async () => undefined }),
  newCDPSession: async () => ({
    on: (ev: string, h: (e: unknown) => void) => void (ev === 'Fetch.requestPaused' && paused.push(h)),
    send: async (m: string, p: { errorReason?: string }) => void (m.startsWith('Fetch.') && m !== 'Fetch.enable' && fetchLog.push(`${m} ${p.errorReason ?? ''}`.trim())),
    detach: async () => undefined,
  }),
  on: () => undefined,
  off: () => undefined,
  route: async () => undefined,
  unroute: async () => undefined,
  request: { get: async () => ({ status: () => selfStatus, text: async () => '{"id":1}' }) },
  clearCookies: async (o: unknown) => void cookieLog.push(o),
};
const fakeApply = {
  loginGuard: () => ({ busy: false, holderLabels: () => [], acquire: async () => () => undefined }),
  context: async () => ghCtx,
};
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
  gateLog = [];
  gotoLog = [];
  fetchLog = [];
  paused = [];
  selfStatus = 401;
  cookieLog = [];
  handle = await openDb(home);
  const mod = await Test.createTestingModule({
    controllers: [IntegrationsController],
    providers: [
      IntegrationsService,
      LinkedinViewer,
      GreenhouseViewer,
      ProfileService,
      { provide: ApplyService, useValue: fakeApply },
      { provide: APPLY_GATE, useValue: fakeGate },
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
  await app.get(GreenhouseViewer).close('shutdown');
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

it('Greenhouse routes: add, check (202), logout deletes only my.greenhouse.io cookies, remove; LinkedIn untouched', async () => {
  expect((await call('GET', '', false)).body.greenhouse).toEqual({ added: false, login: { state: 'none', at: null }, task: null, view: 'none' });
  expect(await call('POST', '/greenhouse')).toMatchObject({ status: 201, body: { greenhouse: { added: true, login: { state: 'none' } } } });
  selfStatus = 200;
  expect(await call('POST', '/greenhouse/check')).toMatchObject({ status: 202, body: { greenhouse: { task: { running: true } } } });
  await settle();
  expect((await call('GET', '')).body.greenhouse).toMatchObject({ login: { state: 'ok' }, task: { running: false } });
  expect(await call('POST', '/greenhouse/logout')).toMatchObject({ status: 201, body: { greenhouse: { login: { state: 'none' } }, linkedin: { added: false } } });
  expect(cookieLog).toEqual([{ domain: 'my.greenhouse.io' }]);
  expect(await call('DELETE', '/greenhouse')).toMatchObject({ status: 200, body: { greenhouse: { added: false } } });
  expect(cookieLog).toHaveLength(2);
});

it.each([
  ['POST', '/greenhouse'],
  ['DELETE', '/greenhouse'],
  ['POST', '/greenhouse/check'],
  ['POST', '/greenhouse/logout'],
  ['POST', '/greenhouse/view'],
  ['POST', '/greenhouse/view/input'],
  ['DELETE', '/greenhouse/view'],
])('%s %s without the header → 403, nothing changes', async (method, path) => {
  app.get(ProfileService).addGreenhouse();
  expect((await call(method, path, false)).status).toBe(403);
  await settle();
  expect((await call('GET', '')).body.greenhouse).toMatchObject({ added: true, task: null, view: 'none', login: { state: 'none', at: null } });
  expect(cookieLog).toEqual([]);
  expect(gateLog).toEqual([]);
});

it('Greenhouse view routes: needs add, the user window opens and closes with the view, input forwarded, tasks refused while open (I12, I20)', async () => {
  expect(await call('POST', '/greenhouse/view')).toMatchObject({ status: 409, body: { message: 'Add Greenhouse first.' } });
  expect(gateLog).toEqual([]);
  await call('POST', '/greenhouse');
  expect(await call('POST', '/greenhouse/view')).toMatchObject({ status: 201, body: { greenhouse: { view: 'starting' } } });
  expect(await call('POST', '/greenhouse/view')).toMatchObject({ status: 409, body: { message: 'The Greenhouse browser is already open in another window.' } });
  await settle();
  expect(gateLog).toEqual(['reset', 'armUser']);
  const f = await call('GET', '/greenhouse/view/frame?after=0', false);
  expect(f).toMatchObject({ status: 200, cache: 'no-store', body: { state: 'open', viewId: expect.any(String) } });
  for (const [m, p] of [['POST', '/greenhouse/check'], ['POST', '/greenhouse/logout'], ['DELETE', '/greenhouse']]) {
    expect(await call(m, p)).toMatchObject({ status: 409, body: { message: 'Close the Greenhouse login first.' } });
  }
  expect((await call('POST', '/greenhouse/view/input', true, { type: 'key', key: 'F5' })).status).toBe(400);
  expect((await call('GET', '/greenhouse/view/frame?after=-1')).status).toBe(400);
  expect(await call('POST', '/greenhouse/view/input', true, { type: 'click', x: 1, y: 1, clickCount: 1 })).toMatchObject({ status: 204 });
  expect(gateLog).toEqual(['reset', 'armUser', 'note click']);
  expect(await call('DELETE', '/greenhouse/view')).toMatchObject({ status: 200, body: { greenhouse: { view: 'none' } } });
  expect(gateLog.at(-1)).toBe('closeUser');
  expect((await call('GET', '/greenhouse/view/frame?after=0')).body).toMatchObject({ state: 'closed', reason: 'delete', viewId: f.body.viewId });
  expect((await call('POST', '/greenhouse/view/input', true, { type: 'back' })).status).toBe(409);
  expect(cookieLog).toEqual([]);
  expect((await call('GET', '')).body.linkedin.view).toBe('none');
});

it('a Greenhouse login on the view ends it as logged-in, stores ok, and closes the user window', async () => {
  await call('POST', '/greenhouse');
  selfStatus = 200;
  await call('POST', '/greenhouse/view');
  await new Promise((r) => setTimeout(r, 2_300)); // the view's own 2 s login poll
  expect((await call('GET', '/greenhouse/view/frame?after=0')).body).toMatchObject({ state: 'logged-in' });
  expect((await call('GET', '')).body.greenhouse).toMatchObject({ view: 'none', login: { state: 'ok' } });
  expect(gateLog.at(-1)).toBe('closeUser');
}, 10_000);

it.each([[401], [302], [406], [500]])('a %i answer to the view\'s login poll leaves the view open and the login unchanged', async (status) => {
  await call('POST', '/greenhouse');
  selfStatus = status;
  await call('POST', '/greenhouse/view');
  await new Promise((r) => setTimeout(r, 2_300));
  expect((await call('GET', '')).body.greenhouse).toMatchObject({ view: 'open', login: { state: 'none' } });
}, 10_000);

it('the default Greenhouse config: start page, self URL, and exactly the sign-in and SSO hosts may be visited', async () => {
  await call('POST', '/greenhouse');
  expect(app.get(GreenhouseViewer).selfUrl).toBe('https://my.greenhouse.io/users/self');
  await call('POST', '/greenhouse/view');
  await settle();
  expect(gotoLog).toEqual(['https://my.greenhouse.io/users/sign_in']);
  const hop = (host: string) => paused.forEach((h) => h({ frameId: 'main', requestId: host, request: { url: `https://${host}/x` } }));
  const verdict = (host: string) => {
    fetchLog = [];
    hop(host);
    return fetchLog.join();
  };
  for (const ok of ['my.greenhouse.io', 'accounts.google.com', 'appleid.apple.com', 'www.linkedin.com']) expect([ok, verdict(ok)]).toEqual([ok, 'Fetch.continueRequest']);
  // Only the exact names (a sibling, a suffix and a lookalike are not allowed hosts); the guard fails them.
  for (const no of ['greenhouse.io', 'job-boards.greenhouse.io', 'my.greenhouse.io.example', 'notgoogle.com', 'linkedin.com']) expect([no, verdict(no)]).toEqual([no, 'Fetch.failRequest BlockedByClient']);
});
