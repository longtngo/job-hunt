import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AI_MODELS, PAGE_READER } from '../pipeline/pipeline.module';
import type { DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { JobsService } from '../jobs/jobs.service';
import { PIPELINE_LINKEDIN_GATE, PipelineService } from '../pipeline/pipeline.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { FakeReader, PlaywrightReader } from '../reader/page-reader';
import type { Models } from '../ai/models';
import { AppModule } from './app.module';

let home: string;
const ENV = ['JOB_HUNT_HOME', 'JOB_HUNT_AI', 'JOB_HUNT_READER'];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-app-'));
  process.env.JOB_HUNT_HOME = home;
});
afterEach(() => {
  for (const k of ENV) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

const boot = async () => {
  const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await app.init();
  return app;
};

it('closes the database when the app shuts down', async () => {
  const app = await boot();
  const handle = app.get<DbHandle>(DB);
  expect(handle.sqlite.open).toBe(true);
  await app.close();
  expect(handle.sqlite.open).toBe(false);
});

it('real config: Playwright reader on the shared LinkedIn lane, real AI models; nothing launched at boot', async () => {
  const app = await boot();
  const reader = app.get(PAGE_READER);
  const lane = app.get(LinkedinLane);
  expect(reader).toBeInstanceOf(PlaywrightReader);
  expect(app.get(PIPELINE_LINKEDIN_GATE)).toBe(lane);
  expect((reader as unknown as { opts: { lane: unknown } }).opts.lane).toBe(lane);
  expect((app.get<Models>(AI_MODELS).parse() as { modelId: string }).modelId).not.toBe('fake');
  await app.close();
});

it('fake config: FakeReader + fake models; pipeline starts on bootstrap and a job reaches ingested', async () => {
  process.env.JOB_HUNT_AI = 'fake';
  process.env.JOB_HUNT_READER = 'fake';
  const app = await boot();
  expect(app.get(PAGE_READER)).toBeInstanceOf(FakeReader);
  expect((app.get<Models>(AI_MODELS).parse() as { modelId: string }).modelId).toBe('fake');
  const jobs = app.get(JobsService);
  const id = jobs.create(['https://a.com/j/1'], false).created[0].id;
  await vi.waitFor(() => expect(jobs.detail(id).status).toBe('ingested'), { timeout: 5000, interval: 50 });
  await app.close();
});

it('fake config: two links are two roles and both reach ingested; two copies of one pasted post: the second is flagged and stops', async () => {
  process.env.JOB_HUNT_AI = 'fake';
  process.env.JOB_HUNT_READER = 'fake';
  const app = await boot();
  const jobs = app.get(JobsService);
  const [a, b] = jobs.create(['https://a.com/j/1', 'https://b.com/j/2'], false).created.map((c) => c.id);
  await vi.waitFor(() => expect([jobs.detail(a).status, jobs.detail(b).status]).toEqual(['ingested', 'ingested']), { timeout: 5000, interval: 50 });
  expect(jobs.detail(b).duplicateOf).toBeNull();
  const [c, d] = jobs.create(['https://c.com/j/3', 'https://d.com/j/4'], false).created.map((x) => x.id);
  for (const id of [c, d]) await jobs.setSource(id, { text: 'Title: Platform Engineer\nCompany: Initech\nBuild things.' });
  await vi.waitFor(() => expect(jobs.detail(c).status).toBe('ingested'), { timeout: 5000, interval: 50 });
  await vi.waitFor(() => expect(jobs.detail(d).duplicateOf).toEqual({ id: c, company: 'Initech', title: 'Platform Engineer' }), { timeout: 5000, interval: 50 });
  expect(jobs.detail(d)).toMatchObject({ status: 'initialized', score: null });
  await app.close();
});

it('shutdown stops the pipeline before the database closes, and closes the reader', async () => {
  const app = await boot();
  const order: string[] = [];
  const pipe = app.get(PipelineService);
  const handle = app.get<DbHandle>(DB);
  const reader = app.get<PlaywrightReader>(PAGE_READER);
  const stop = pipe.stop.bind(pipe);
  vi.spyOn(pipe, 'stop').mockImplementation(() => (order.push('stop'), stop()));
  const close = handle.close.bind(handle);
  vi.spyOn(handle, 'close').mockImplementation(() => (order.push('db'), close()));
  vi.spyOn(reader, 'close').mockImplementation(async () => void order.push('reader'));
  await app.close();
  expect(order[0]).toBe('stop');
  expect(order).toContain('reader');
  expect(order.indexOf('db')).toBeGreaterThan(order.indexOf('stop'));
});
