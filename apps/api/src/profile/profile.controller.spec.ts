import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../db/tokens';
import { openDb, type DbHandle } from '../db/db';
import { LinkedinLane } from '../reader/linkedin-lane';
import { PAGE_READER } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { FakeReader } from '../reader/page-reader';
import { ProfileController } from './profile.controller';
import { PROFILE_HOME, ProfileService } from './profile.service';

let home: string;
let handle: DbHandle;
let app: INestApplication;
let base: string;
const pipe = { resumeAi: vi.fn(), resumeLinkedin: vi.fn(), pauseLinkedin: vi.fn(), enqueue: vi.fn() };
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-profc-'));
  handle = await openDb(home);
  const mod = await Test.createTestingModule({
    controllers: [ProfileController],
    providers: [
      ProfileService,
      { provide: DB, useValue: handle },
      { provide: PipelineService, useValue: pipe },
      { provide: LinkedinLane, useValue: new LinkedinLane(() => 0) },
      { provide: PAGE_READER, useValue: new FakeReader() },
      { provide: PROFILE_HOME, useValue: home },
    ],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  handle.close();
  rmSync(home, { recursive: true, force: true });
  vi.clearAllMocks();
});

const json = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const upload = async (name: string, bytes: Buffer, field = 'file') => {
  const f = new FormData();
  f.append(field, new Blob([new Uint8Array(bytes)]), name);
  const r = await fetch(`${base}/profile/resume`, { method: 'POST', body: f });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const PDF = readFileSync(join(__dirname, '../test/fixtures/job.pdf'));

describe('routes', () => {
  it('GET /profile', async () => {
    expect((await json('GET', '/profile')).body).toMatchObject({ preferences: {}, version: 1, staleCount: 0, linkedinChars: 0 });
  });

  it('PUT /profile validates: bad preferences and non-string resumeText -> 400; good -> new GET', async () => {
    expect((await json('PUT', '/profile', { preferences: { workMode: 'nope' } })).status).toBe(400);
    expect((await json('PUT', '/profile', { resumeText: 5 })).status).toBe(400);
    expect((await json('PUT', '/profile', { resumeText: 'cv' })).body.version).toBe(2);
    expect((await json('PUT', '/profile', { resumeText: 'cv' })).body.version).toBe(2);
  });

  it('PUT rejects below 11 with 400; a valid autoDismiss is saved', async () => {
    expect((await json('PUT', '/profile', { autoDismiss: { enabled: true, below: 11 } })).status).toBe(400);
    expect((await json('GET', '/profile')).body.autoDismiss).toEqual({ enabled: false, below: 5 });
    const ok = await json('PUT', '/profile', { autoDismiss: { enabled: true, below: 7 } });
    expect(ok.body).toMatchObject({ autoDismiss: { enabled: true, below: 7 }, version: 1 });
  });

  it('POST /profile/resume: pdf ok; txt -> 400 with the copy; missing file field -> 400', async () => {
    const ok = await upload('cv.pdf', PDF);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ resumeFile: 'cv.pdf', version: 2 });
    expect(await upload('cv.txt', Buffer.from('hello'))).toMatchObject({ status: 400, body: { message: 'Upload a PDF or Word file.' } });
    expect((await upload('cv.pdf', PDF, 'other')).status).toBe(400);
  });

  it('POST /profile/resume over 10 MB -> 413 and the previous resume is unchanged', async () => {
    await upload('cv.pdf', PDF);
    const before = await json('GET', '/profile');
    const big = await upload('big.pdf', Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(big.status).toBe(413);
    expect(await json('GET', '/profile')).toEqual(before);
    expect(readdirSync(join(home, 'resume'))).toEqual(['cv.pdf']);
  });

  it('POST /profile/linkedin/import -> {state:done}', async () => {
    const r = await json('POST', '/profile/linkedin/import');
    expect(r.body).toEqual({ state: 'done' });
    expect(pipe.resumeLinkedin).toHaveBeenCalled();
  });

  it('GET /profile/linkedin-text -> {text:null} before an import, the imported text after', async () => {
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    await json('POST', '/profile/linkedin/import');
    const r = await json('GET', '/profile/linkedin-text');
    expect(r.status).toBe(200);
    expect(typeof r.body.text).toBe('string');
    expect(r.body.text.length).toBeGreaterThan(0);
    expect(r.body.text.length).toBe((await json('GET', '/profile')).body.linkedinChars);
  });

  it('POST /jobs/rescore-stale -> {queued}; POST /ai/resume -> resumeAi', async () => {
    expect((await json('POST', '/jobs/rescore-stale')).body).toEqual({ queued: 0 });
    expect((await json('POST', '/ai/resume')).status).toBe(201);
    expect(pipe.resumeAi).toHaveBeenCalledTimes(1);
  });
});
