import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApplyService } from '../apply/apply.service';
import { LearningService } from '../learning/learning.service';
import { PipelineService } from '../pipeline/pipeline.service';
import { SearchService } from '../search/search.service';
import { ReportReader } from '../skills/report-reader';
import { SkillsService } from '../skills/skills.service';
import { AppModule } from './app.module';
import { HealthController } from './health.controller';

const shell = vi.hoisted(() => ({ SHELL: null as object | null }));
vi.mock('../shell/shell-mode', () => ({ get SHELL() { return shell.SHELL; } }));

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-health-'));
  process.env.JOB_HUNT_HOME = home;
});
afterEach(() => {
  shell.SHELL = null;
  delete process.env.JOB_HUNT_HOME;
  rmSync(home, { recursive: true, force: true });
});

const boot = async () => {
  const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await app.init();
  return app;
};

it('off shell, reports only ok, version and commit', async () => {
  const app = await boot();
  const body = app.get(HealthController).health();
  expect(body).toStrictEqual({ ok: true, version: 'dev', commit: 'dev' });
  app.get(PipelineService).pauseAi('ai_auth', 'x'); // a pause alone does not leak outside the shell
  expect(Object.keys(app.get(HealthController).health())).toEqual(['ok', 'version', 'commit']);
  await app.close();
});

it('in shell mode, reports apply status and an AI pause kind without its message', async () => {
  shell.SHELL = {};
  const app = await boot();
  const health = app.get(HealthController);
  expect(health.health()).toMatchObject({ ok: true, shell: { apply: { queued: 0, running: false, paused: false } } });
  expect(health.health()).not.toHaveProperty('shell.aiPaused');
  app.get(PipelineService).pauseAi('ai_auth', 'secret account text');
  const body = health.health() as { shell: { aiPaused: Record<string, unknown> } };
  expect(body.shell.aiPaused).toStrictEqual({ kind: 'ai_auth' });
  expect(JSON.stringify(body)).not.toContain('secret');
  await app.close();
});

it('in shell mode, maps the apply summary to counts and flags', async () => {
  shell.SHELL = {};
  const app = await boot();
  vi.spyOn(app.get(ApplyService), 'summary').mockReturnValue({ now: {}, queue: [{}, {}], paused: true } as never);
  expect(app.get(HealthController).health()).toMatchObject({ shell: { apply: { queued: 2, running: true, paused: true } } });
  await app.close();
});

it('in shell mode, shell.apply.enabled reflects the flag', async () => {
  shell.SHELL = {};
  const app = await boot();
  const apply = app.get(ApplyService);
  const enabled = () => (app.get(HealthController).health() as { shell: { apply: { enabled: boolean } } }).shell.apply.enabled;
  vi.spyOn(apply, 'summary').mockReturnValue({ now: null, queue: [], paused: false, enabled: false } as never);
  expect(enabled()).toBe(false);
  vi.mocked(apply.summary).mockReturnValue({ now: null, queue: [], paused: false, enabled: true } as never);
  expect(enabled()).toBe(true);
  await app.close();
});

it('in shell mode, busy is present only while the agent works: a pipeline claim or queued run, an Apply run, a search, a learning run, a skill match or a report read', async () => {
  shell.SHELL = {};
  const app = await boot();
  const health = app.get(HealthController);
  const pipeline = app.get(PipelineService);
  const apply = app.get(ApplyService);
  const search = app.get(SearchService);
  const learning = app.get(LearningService);
  expect(health.health()).not.toHaveProperty('shell.busy');
  const state = pipeline.state();
  vi.spyOn(pipeline, 'state').mockReturnValue({ ...state, inFlightAi: 1 });
  expect(health.health()).toMatchObject({ shell: { busy: true } });
  vi.mocked(pipeline.state).mockReturnValue({ ...state, inFlightAi: 0 });
  expect(health.health()).not.toHaveProperty('shell.busy');
  vi.spyOn(pipeline, 'hasQueued').mockReturnValue(true); // a LinkedIn read waiting out its pacing gap
  expect(health.health()).toMatchObject({ shell: { busy: true } });
  vi.mocked(pipeline.hasQueued).mockReturnValue(false);
  vi.spyOn(search, 'isRunning').mockReturnValue(true);
  expect(health.health()).toMatchObject({ shell: { busy: true } });
  vi.mocked(search.isRunning).mockReturnValue(false);
  vi.spyOn(learning, 'isRunning').mockReturnValue(true);
  expect(health.health()).toMatchObject({ shell: { busy: true } });
  vi.mocked(learning.isRunning).mockReturnValue(false);
  expect(health.health()).not.toHaveProperty('shell.busy');
  vi.spyOn(app.get(SkillsService), 'working').mockReturnValue(true);
  expect(health.health()).toMatchObject({ shell: { busy: true } });
  vi.mocked(app.get(SkillsService).working).mockReturnValue(false);
  vi.spyOn(app.get(ReportReader), 'running').mockReturnValue(true);
  expect(health.health()).toMatchObject({ shell: { busy: true } });
  await app.close();
});

describe('busy from the Apply summary (only the agent acting counts; waiting on the user is idle)', () => {
  const view = (state: string, extra: object = {}) => ({ state, ...extra });
  const busyFor = async (summary: object) => {
    shell.SHELL = {};
    const app = await boot();
    vi.spyOn(app.get(ApplyService), 'summary').mockReturnValue({ now: null, queue: [], finished: [], paused: false, needsYou: 0, ...summary } as never);
    const body = app.get(HealthController).health() as { shell: { busy?: true } };
    await app.close();
    return body.shell.busy === true;
  };
  it.each(['starting', 'running', 'submitting'])('slot state %s is busy', async (state) => {
    expect(await busyFor({ now: view(state) })).toBe(true);
  });
  it.each(['review', 'waiting', 'stopped'])('slot state %s waits on the user: idle, even with a free run queued behind it', async (state) => {
    expect(await busyFor({ now: view(state), queue: [view('queued')] })).toBe(false);
  });
  describe('a stopped slot whose keep-open close timer is pending', () => {
    const stopped = { now: view('stopped'), closing: true };
    it('is busy while a startable run is queued behind it (the queue advances when the timer fires)', async () => {
      expect(await busyFor({ ...stopped, queue: [view('queued')] })).toBe(true);
      expect(await busyFor({ ...stopped, queue: [view('queued', { heldBy: { company: 'Acme' } }), view('queued')] })).toBe(true);
    });
    it('is idle with nothing queued, only held runs queued, a paused queue or a sign-in holding the browser', async () => {
      expect(await busyFor(stopped)).toBe(false);
      expect(await busyFor({ ...stopped, queue: [view('queued', { heldBy: { company: 'Acme' } })] })).toBe(false);
      expect(await busyFor({ ...stopped, queue: [view('queued')], paused: true })).toBe(false);
      expect(await busyFor({ ...stopped, queue: [view('queued')], signIn: true })).toBe(false);
    });
    it('review and waiting stay idle even with the flag and a startable run queued', async () => {
      for (const state of ['review', 'waiting']) expect(await busyFor({ now: view(state), closing: true, queue: [view('queued')] })).toBe(false);
    });
  });
  it('a plain queued run with a free slot is busy; a paused queue is idle', async () => {
    expect(await busyFor({ queue: [view('queued')] })).toBe(true);
    expect(await busyFor({ queue: [view('queued')], paused: true })).toBe(false);
  });
  it('a queued run held by "Did it go through?" is idle; a free run behind it is busy', async () => {
    const held = view('queued', { heldBy: { company: 'Acme' } });
    expect(await busyFor({ queue: [held] })).toBe(false);
    expect(await busyFor({ queue: [held, view('queued')] })).toBe(true);
  });
  it('a sign-in view holding the browser is idle even with a free run queued', async () => {
    expect(await busyFor({ queue: [view('queued')], signIn: true })).toBe(false);
  });
  it('nothing queued, nothing in the slot: idle', async () => {
    expect(await busyFor({})).toBe(false);
  });
});
