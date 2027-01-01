import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureApp } from '../app/configure';
import { openDb, type DbHandle } from '../db/db';
import { applyRuns, jobs } from '../db/schema';
import { DB } from '../db/tokens';
import { PastRunsController } from './past-runs.controller';

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-ctl-'));
  vi.stubEnv('JOB_HUNT_HOME', home);
  handle = await openDb(home);
  const mod = await Test.createTestingModule({ controllers: [PastRunsController], providers: [{ provide: DB, useValue: handle }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  handle.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
const get = (path: string) => fetch(`${base}/apply/runs/${path}`);
const job = (url: string) => handle.db.insert(jobs).values({ url, urlKey: url, status: 'applied', createdAt: new Date(1), statusChangedAt: new Date(1) }).returning({ id: jobs.id }).get().id;
const run = (jobId: number, fieldsJson: string | null) => handle.db.insert(applyRuns).values({ jobId, state: 'submitted', fieldsJson, createdAt: new Date(1) }).returning({ id: applyRuns.id }).get().id;

it("a run's job, its record as a download and its screenshot", async () => {
  job('https://a.com/1');
  const jobId = job('https://a.com/2');
  const id = run(jobId, JSON.stringify({ host: 'acme.example', pages: 1, fields: [{ page: 1, label: 'SSN', value: '(hidden)', source: 'you' }], answered: 0, tookControl: 0, confirmation: null, sent: [], landedUrl: 'https://acme.example/x' }));
  expect(await (await get(`${id}`)).json()).toEqual({ jobId });
  const rec = await get(`${id}/record`);
  expect([rec.status, rec.headers.get('content-disposition')]).toEqual([200, `attachment; filename="application-${id}.json"`]);
  const body = await rec.json() as object;
  expect(body).toMatchObject({ host: 'acme.example', fields: [{ label: 'SSN', value: '(hidden)' }] });
  expect(body).not.toHaveProperty('landedUrl');
  expect((await get(`${id}/screenshot`)).status).toBe(404); // kept for some runs only
  mkdirSync(join(home, 'apply'));
  writeFileSync(join(home, 'apply', `${id}.jpg`), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const shot = await get(`${id}/screenshot`);
  expect([shot.status, shot.headers.get('content-type'), Buffer.from(await shot.arrayBuffer())]).toEqual([200, 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
});

it('404 for a run that is not there, one with no record and one whose record cannot be read; 400 for no number', async () => {
  const jobId = job('https://a.com/1');
  for (const path of ['99', '99/record', '99/screenshot', `${run(jobId, null)}/record`, `${run(jobId, '{not json')}/record`]) expect([path, (await get(path)).status]).toEqual([path, 404]);
  expect((await get('abc')).status).toBe(400);
});
