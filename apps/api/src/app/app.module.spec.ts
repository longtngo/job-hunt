import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AI_MODELS, PAGE_READER } from '../pipeline/pipeline.module';
import type { DbHandle } from '../db/db';
import { jobs, runs } from '../db/schema';
import { DB } from '../db/tokens';
import { JobsService } from '../jobs/jobs.service';
import { SnoozeWaker } from '../jobs/snooze-waker';
import { MatchProgress, PIPELINE_HANDLERS, PIPELINE_LINKEDIN_GATE, PipelineService, type Handler } from '../pipeline/pipeline.service';
import { PostCheckService } from '../post-check/post-check.service';
import { SearchService } from '../search/search.service';
import { SkillsService } from '../skills/skills.service';
import { LinkedinBrowser } from '../reader/linkedin-browser';
import { LinkedinLane } from '../reader/linkedin-lane';
import { FakeReader, PlaywrightReader } from '../reader/page-reader';
import type { Models } from '../ai/models';
import { IntegrationsService } from '../integrations/integrations.service';
import { LinkedinViewer } from '../integrations/linkedin-viewer';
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

it('the match handler writes the progress the pipeline service reads', async () => {
  process.env.JOB_HUNT_AI = 'fake';
  process.env.JOB_HUNT_READER = 'fake';
  const app = await boot();
  const { db } = app.get<DbHandle>(DB);
  const job = db.insert(jobs).values({ url: 'https://a.com/1', urlKey: 'a.com/1', status: 'initialized', statusChangedAt: new Date(), createdAt: new Date() }).returning().get();
  const run = (kind: string, state: 'done' | 'running', outputJson?: string) => db.insert(runs).values({ jobId: job.id, kind, state, outputJson, attempts: 1, createdAt: new Date() }).returning().get();
  run('read', 'done', JSON.stringify({ companyName: 'Initech', positionTitle: 'Staff Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null }));
  const progress = app.get(MatchProgress);
  const set = progress.set.bind(progress);
  let seen: unknown;
  vi.spyOn(progress, 'set').mockImplementation((id, claim, looks) => { set(id, claim, looks); seen = app.get(PipelineService).progress(id); });
  await app.get<Record<'match', Handler>>(PIPELINE_HANDLERS).match(run('match', 'running'), { signal: new AbortController().signal });
  expect(seen).toEqual([]);
  await app.close();
});

it('the snooze waker stops before the database closes', async () => {
  const app = await boot();
  const handle = app.get<DbHandle>(DB);
  let openAtStop: boolean | undefined;
  vi.spyOn(app.get(SnoozeWaker), 'stop').mockImplementation(() => { openAtStop = handle.sqlite.open; });
  await app.close();
  expect(openAtStop).toBe(true);
});

it('real config: Playwright reader on the shared LinkedIn lane, real AI models; nothing launched at boot', async () => {
  const app = await boot();
  const reader = app.get(PAGE_READER);
  const lane = app.get(LinkedinLane);
  expect(reader).toBeInstanceOf(PlaywrightReader);
  expect(app.get(PIPELINE_LINKEDIN_GATE)).toBe(lane);
  const linkedin = app.get(LinkedinBrowser);
  expect((reader as unknown as { opts: { linkedin: unknown } }).opts.linkedin).toBe(linkedin);
  expect((linkedin as unknown as { opts: { lane: unknown } }).opts.lane).toBe(lane);
  expect((app.get<Models>(AI_MODELS).parse() as { modelId: string }).modelId).not.toBe('fake');
  // Integrations work on the same lane and browser, and route read outcomes to the login state.
  const integ = app.get(IntegrationsService) as unknown as { lane: unknown; browser: unknown };
  expect([integ.lane, integ.browser]).toEqual([lane, linkedin]);
  expect(linkedin.onReadOutcome).toBeTypeOf('function');
  // The live view gates tasks, and closes on shutdown before the browser context does.
  const viewer = app.get(LinkedinViewer);
  vi.spyOn(viewer, 'state', 'get').mockReturnValue('open');
  expect(app.get(IntegrationsService).get().linkedin.view).toBe('open');
  // A view login drops a finished task's error.
  (app.get(IntegrationsService) as unknown as { task: unknown }).task = { kind: 'check', running: false, error: 'old' };
  viewer.onLogin();
  expect(app.get(IntegrationsService).get().linkedin.task).toBeNull();
  const order: string[] = [];
  vi.spyOn(viewer, 'close').mockImplementation(async (r) => void order.push(`view ${r}`));
  vi.spyOn(linkedin, 'close').mockImplementation(async () => void order.push('browser'));
  await app.close();
  expect(order).toEqual(['view shutdown', 'browser']);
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
  await vi.waitFor(() => expect(jobs.detail(d).duplicateOf).toEqual({ id: c, company: 'Initech', companySource: 'client', via: [], url: 'https://c.com/j/3', status: 'ingested', archived: false, title: 'Platform Engineer', history: expect.any(Array) }), { timeout: 5000, interval: 50 });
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
  vi.spyOn(app.get(LinkedinBrowser), 'close').mockImplementation(async () => void order.push('linkedin'));
  await app.close();
  expect(order[0]).toBe('stop');
  expect(order).toEqual(expect.arrayContaining(['reader', 'linkedin']));
  expect(order.indexOf('db')).toBeGreaterThan(order.indexOf('stop'));
});

it('shutdown stops the search timer before the database closes', async () => {
  const app = await boot();
  const order: string[] = [];
  const search = app.get(SearchService);
  const handle = app.get<DbHandle>(DB);
  const stop = search.stopTimer.bind(search);
  vi.spyOn(search, 'stopTimer').mockImplementation(() => (order.push('search'), stop()));
  const close = handle.close.bind(handle);
  vi.spyOn(handle, 'close').mockImplementation(() => (order.push('db'), close()));
  await app.close();
  expect(order.indexOf('search')).toBeGreaterThanOrEqual(0);
  expect(order.indexOf('db')).toBeGreaterThan(order.indexOf('search'));
});

it('shutdown stops the skills worker', async () => {
  const app = await boot();
  const stop = vi.spyOn(app.get(SkillsService), 'onModuleDestroy');
  await app.close();
  expect(stop).toHaveBeenCalled();
});

it('bootstrap starts the search timer', async () => {
  const start = vi.spyOn(SearchService.prototype, 'startTimer');
  const app = await boot();
  expect(start).toHaveBeenCalledTimes(1);
  await app.close();
  start.mockRestore();
});

it('fake config: the still-open check works offline: a ?closes post reads fine, then closes its job', async () => {
  process.env.JOB_HUNT_AI = 'fake';
  process.env.JOB_HUNT_READER = 'fake';
  const app = await boot();
  const jobs = app.get(JobsService);
  const id = jobs.create(['https://a.com/j/1?closes'], false).created[0].id;
  await vi.waitFor(() => expect(jobs.detail(id).status).toBe('ingested'), { timeout: 5000, interval: 50 });
  await app.get(PostCheckService).checkNow().round;
  expect(jobs.list().closed!.map((c) => c.jobId)).toEqual([id]);
  await app.close();
});

it('bootstrap starts the check timer; shutdown stops the check before the database closes', async () => {
  const start = vi.spyOn(PostCheckService.prototype, 'start');
  const app = await boot();
  expect(start).toHaveBeenCalledTimes(1);
  start.mockRestore();
  const handle = app.get<DbHandle>(DB);
  const check = app.get(PostCheckService);
  let openAtStop: boolean | undefined;
  const destroy = check.onModuleDestroy.bind(check);
  vi.spyOn(check, 'onModuleDestroy').mockImplementation(() => { openAtStop = handle.sqlite.open; return destroy(); });
  await app.close();
  expect(openAtStop).toBe(true);
});
