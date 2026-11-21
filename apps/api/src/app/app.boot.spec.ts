import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AppModule } from './app.module';

let home: string;
let app: INestApplication | undefined;
const ENV = ['JOB_HUNT_HOME', 'JOB_HUNT_AI', 'JOB_HUNT_READER'];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-boot-'));
  Object.assign(process.env, { JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake' });
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const k of ENV) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

it('the real AppModule boots (every module wired) and serves profile and jobs over HTTP', async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api`;
  const profile = await fetch(`${base}/profile`);
  expect(profile.status).toBe(200);
  expect(await profile.json()).toMatchObject({ version: 1, staleCount: 0 });
  const jobs = await fetch(`${base}/jobs`);
  expect(jobs.status).toBe(200);
  expect(await jobs.json()).toMatchObject({ jobs: [], linkedinPaused: false });
});
