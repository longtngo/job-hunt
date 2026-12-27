import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { profile } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { PostCheckController } from './post-check.controller';
import { PostCheckService } from './post-check.service';

let f: Fixture;
let app: NestExpressApplication;
let base: string;
let release: (v: { text: string }) => void;
beforeEach(async () => {
  f = await makeFixture();
  const pipeline = { linkedinReadQueued: () => false } as unknown as PipelineService;
  const svc = new PostCheckService(f.handle, f.svc, pipeline, new LinkedinLane(() => 0), { read: () => new Promise((r) => (release = r)) }, null, () => f.clock.t);
  const mod = await Test.createTestingModule({ controllers: [PostCheckController], providers: [{ provide: PostCheckService, useValue: svc }, { provide: JobsService, useValue: f.svc }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const json = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-job-hunt': '1' }) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};

const addJob = () => {
  const id = f.svc.create(['https://builtin.com/job/1'], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done' });
  f.svc.markIngested(id);
};

it('GET gives the state; POST run is 202, then 409 while it runs', async () => {
  addJob();
  expect(await json('GET', '/post-check')).toEqual({ status: 200, body: { last: null, running: null, blocked: [], eligible: 1 } });
  expect(await json('POST', '/post-check/run')).toEqual({ status: 202, body: { started: 1 } });
  expect((await json('GET', '/post-check')).body.running).toEqual({ n: 1, of: 1, minutesLeft: 1 });
  expect(await json('POST', '/post-check/run')).toMatchObject({ status: 409, body: { message: 'A check is already running.' } });
  release({ text: 'x' });
});

it('POST run with nothing to read is 202, started 0, and no round', async () => {
  expect(await json('POST', '/post-check/run')).toEqual({ status: 202, body: { started: 0 } });
  expect((await json('GET', '/post-check')).body).toMatchObject({ running: null, last: null });
});

it('POST run while off is 400', async () => {
  f.handle.db.update(profile).set({ closedEveryHours: null }).run();
  expect(await json('POST', '/post-check/run')).toMatchObject({ status: 400, body: { message: 'Turn the check on first.' } });
});

it('POST seen moves closed_seen_at', async () => {
  const upTo = new Date(f.clock.t - 1000).toISOString();
  expect(await json('POST', '/post-check/seen', { upTo })).toEqual({ status: 200, body: {} });
  expect(f.handle.db.select().from(profile).get()!.closedSeenAt?.toISOString()).toBe(upTo);
});

it.each([[undefined], [{}], [{ upTo: 'yesterday' }], [{ upTo: 5 }], [{ upTo: 'January 1, 2026' }], [{ upTo: '2026-01-01T00:00:00.000Z', extra: 1 }]])('POST seen refuses %j', async (body) => {
  expect((await json('POST', '/post-check/seen', body)).status).toBe(400);
});

it.each(['run', 'seen'])('POST %s needs the app header', async (path) => {
  expect((await json('POST', `/post-check/${path}`, { upTo: '2026-01-01T00:00:00.000Z' }, {})).status).toBe(403);
});
