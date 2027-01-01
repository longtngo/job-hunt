import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

it('in shell mode, reports an AI pause kind without its message', async () => {
  shell.SHELL = {};
  const app = await boot();
  const health = app.get(HealthController);
  // An installed desktop app from before 2027 reads no status at all without `apply`.
  expect(health.health()).toMatchObject({ ok: true, shell: { apply: { queued: 0, running: false, paused: false, enabled: false } } });
  expect(health.health()).not.toHaveProperty('shell.aiPaused');
  app.get(PipelineService).pauseAi('ai_auth', 'secret account text');
  const body = health.health() as { shell: { aiPaused: Record<string, unknown> } };
  expect(body.shell.aiPaused).toStrictEqual({ kind: 'ai_auth' });
  expect(JSON.stringify(body)).not.toContain('secret');
  await app.close();
});

it('in shell mode, busy is present only while the agent works: a pipeline claim or queued run, a search, a learning run, a skill match or a report read', async () => {
  shell.SHELL = {};
  const app = await boot();
  const health = app.get(HealthController);
  const pipeline = app.get(PipelineService);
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
