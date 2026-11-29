import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../app/configure';
import { Test } from '@nestjs/testing';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../db/tokens';
import { openDb, type DbHandle } from '../db/db';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileController } from './profile.controller';
import { PROFILE_HOME, ProfileService } from './profile.service';

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
const pipe = { resumeAi: vi.fn(), enqueue: vi.fn() };
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-profc-'));
  handle = await openDb(home);
  const mod = await Test.createTestingModule({
    controllers: [ProfileController],
    providers: [
      ProfileService,
      { provide: DB, useValue: handle },
      { provide: PipelineService, useValue: pipe },
      { provide: PROFILE_HOME, useValue: home },
    ],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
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
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const upload = async (name: string, bytes: Buffer, field = 'file', path = 'profile/resume') => {
  const f = new FormData();
  f.append(field, new Blob([new Uint8Array(bytes)]), name);
  const r = await fetch(`${base}/${path}`, { method: 'POST', headers: { 'x-job-hunt': '1' }, body: f });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const PDF = readFileSync(join(__dirname, '../test/fixtures/job.pdf'));

describe('routes', () => {
  it('GET /profile', async () => {
    expect((await json('GET', '/profile')).body).toMatchObject({ preferences: {}, version: 1, staleCount: 0 });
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

  it('PUT /profile apply fields: valid saves, applyKeepOpenMin outside 1-120 or a bad enum is 400', async () => {
    expect((await json('PUT', '/profile', { applyKeepOpenMin: 0 })).status).toBe(400);
    expect((await json('PUT', '/profile', { applyKeepOpenMin: 121 })).status).toBe(400);
    expect((await json('PUT', '/profile', { applyKeepOpenMin: 2.5 })).status).toBe(400);
    // Settings shows this message under the minutes field, so it reads as a sentence for every bad value.
    for (const bad of [0, 121, 2.5, null, 'ten']) expect((await json('PUT', '/profile', { applyKeepOpenMin: bad })).body.message).toBe('applyKeepOpenMin: Enter a whole number of minutes from 1 to 120.');
    expect((await json('PUT', '/profile', { applyStop: 'sometimes' })).status).toBe(400);
    expect((await json('PUT', '/profile', { applyReviewAt: 'final' })).status).toBe(400);
    expect((await json('PUT', '/profile', { applyReviewAt: null })).status).toBe(400);
    expect((await json('GET', '/profile')).body.applyReviewAt).toBe('page');
    expect((await json('PUT', '/profile', { apply: { gender: 'x' } })).status).toBe(400);
    const v = (await json('GET', '/profile')).body.version;
    const ok = (await json('PUT', '/profile', { apply: { city: 'Austin' }, applyStop: 'always', applyKeepOpenMin: 120 })).body;
    expect(ok).toMatchObject({ apply: { city: 'Austin' }, applyStop: 'always', applyKeepOpenMin: 120, version: v });
    expect((await json('PUT', '/profile', { applyReviewAt: 'end' })).body).toMatchObject({ applyReviewAt: 'end', applyStop: 'always', version: v });
    expect((await json('GET', '/profile')).body.applyReviewAt).toBe('end');
    expect((await json('PUT', '/profile', { applyReviewAt: 'page' })).body.applyReviewAt).toBe('page');
  });

  it('PUT /profile useLearned: a boolean saves; anything else is 400', async () => {
    expect((await json('PUT', '/profile', { useLearned: false })).body.useLearned).toBe(false);
    expect((await json('PUT', '/profile', { useLearned: 'no' })).status).toBe(400);
    expect((await json('GET', '/profile')).body.useLearned).toBe(false);
  });

  it('PUT /profile homeCity: a listed city saves; an unlisted one is 400 and not stored', async () => {
    expect((await json('PUT', '/profile', { homeCity: 'Denver, CO' })).status).toBe(200);
    expect((await json('GET', '/profile')).body.homeCity).toBe('Denver, CO');
    expect((await json('PUT', '/profile', { homeCity: 'Atlantis' })).status).toBe(400);
    expect((await json('GET', '/profile')).body.homeCity).toBe('Denver, CO');
    expect((await json('PUT', '/profile', { homeCity: null })).status).toBe(200);
    expect((await json('GET', '/profile')).body.homeCity).toBeNull();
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

  it('POST /profile/linkedin: a LinkedIn Save-to-PDF becomes the LinkedIn text (file not kept); txt -> 400', async () => {
    const ok = await upload('Profile.pdf', PDF, 'file', 'profile/linkedin');
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ version: 2, resumeFile: null });
    expect((await json('GET', '/profile/linkedin-text')).body.text).toContain('Engineer');
    expect(existsSync(join(home, 'resume'))).toBe(false);
    expect(await upload('p.txt', Buffer.from('hello'), 'file', 'profile/linkedin')).toMatchObject({ status: 400, body: { message: 'Upload a PDF or Word file.' } });
    expect((await upload('p.pdf', PDF, 'other', 'profile/linkedin')).status).toBe(400);
  });

  it('PUT /profile linkedinText: pasted text is stored and trimmed; blank or null removes it; non-string -> 400', async () => {
    const put = await json('PUT', '/profile', { linkedinText: '  Staff engineer at Acme  ' });
    expect(put.body).toMatchObject({ version: 2 });
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: 'Staff engineer at Acme' });
    expect((await json('PUT', '/profile', { linkedinText: '   ' })).body).toMatchObject({ version: 3 });
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    await json('PUT', '/profile', { linkedinText: 'x' });
    await json('PUT', '/profile', { linkedinText: null });
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    expect((await json('PUT', '/profile', { linkedinText: 5 })).status).toBe(400);
  });

  it('LinkedIn text up to 50,000 characters saves even as 3-byte characters (over the 100 KB default body); 50,001 -> 400 with the limit', async () => {
    expect((await json('PUT', '/profile', { linkedinText: '€'.repeat(50_000) })).status).toBe(200);
    expect((await json('GET', '/profile/linkedin-text')).body.text).toHaveLength(50_000);
    expect(await json('PUT', '/profile', { linkedinText: 'a'.repeat(50_001) })).toMatchObject({ status: 400, body: { message: 'linkedinText: LinkedIn text can be at most 50,000 characters.' } });
  });

  it('POST /profile/linkedin/import is gone (404): the browser import no longer exists', async () => {
    expect((await json('POST', '/profile/linkedin/import')).status).toBe(404);
  });

  it('GET /profile/linkedin-text -> {text:null} before any text, the saved text after', async () => {
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    await json('PUT', '/profile', { linkedinText: 'Ada Lovelace profile text' });
    const r = await json('GET', '/profile/linkedin-text');
    expect(r.status).toBe(200);
    expect(typeof r.body.text).toBe('string');
    expect(r.body.text.length).toBeGreaterThan(0);
    expect(r.body.text).toBe('Ada Lovelace profile text');
  });

  it('POST /jobs/rescore-stale -> {queued}; POST /ai/resume -> resumeAi', async () => {
    expect((await json('POST', '/jobs/rescore-stale')).body).toEqual({ queued: 0 });
    expect((await json('POST', '/ai/resume')).status).toBe(201);
    expect(pipe.resumeAi).toHaveBeenCalledTimes(1);
  });
});
