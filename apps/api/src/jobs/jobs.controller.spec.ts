import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { profile } from '../db/schema';
import { DB } from '../db/tokens';
import { ENQUEUER } from './enqueuer';
import { JobsController } from './jobs.controller';
import { CLOCK, JobsService } from './jobs.service';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
let app: INestApplication;
let base: string;
beforeEach(async () => {
  f = await makeFixture();
  const mod = await Test.createTestingModule({
    controllers: [JobsController],
    providers: [
      JobsService,
      { provide: DB, useValue: f.handle },
      { provide: ENQUEUER, useValue: { enqueue: (jobId: number, kind: string) => f.calls.push({ jobId, kind } as never), cancelJob: () => undefined, onScoreDone: () => undefined, state: () => ({ linkedinPaused: false }), waiting: () => undefined } },
      { provide: CLOCK, useValue: () => f.clock.t },
    ],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
};

describe('routes', () => {
  it('POST jobs creates, GET lists and shows detail, runs endpoint filters', async () => {
    const c = await call('POST', '/jobs', { urls: ['https://a.com/j/1'] });
    expect(c.status).toBe(201);
    const id = c.body.created[0].id;
    expect((await call('GET', '/jobs')).body.jobs).toHaveLength(1);
    expect((await call('GET', `/jobs/${id}`)).body.id).toBe(id);
    expect((await call('GET', `/jobs/${id}/runs?kind=read`)).body).toEqual([]);
    expect((await call('GET', `/jobs/${id}/runs?kind=bogus`)).status).toBe(400);
    expect((await call('GET', `/jobs/${id}/runs`)).status).toBe(400);
    expect((await call('GET', '/jobs/abc')).status).toBe(400);
    expect((await call('GET', '/jobs/999')).status).toBe(404);
  });

  it('POST jobs dryRun creates nothing; bad body is 400', async () => {
    const d = await call('POST', '/jobs', { urls: ['https://a.com/j/1'], dryRun: true });
    expect(d.body.new).toEqual(['https://a.com/j/1']);
    expect((await call('GET', '/jobs')).body.jobs).toEqual([]);
    expect((await call('POST', '/jobs', { urls: 'x' })).status).toBe(400);
    expect((await call('POST', '/jobs', {})).status).toBe(400);
  });

  it('PATCH status: valid move; system/invalid statuses and outcome rules are 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied' })).status).toBe(200);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'ingested' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'initialized' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'nope' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'done' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied', outcome: 'Rejected' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'done', outcome: 'Rejected' })).status).toBe(200);
    expect((await call('GET', `/jobs/${id}`)).body).toMatchObject({ status: 'done', outcome: 'Rejected' });
    expect((await call('PATCH', '/jobs/999/status', { status: 'applied' })).status).toBe(404);
  });

  it('PATCH job: notes and archived; unknown key 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('PATCH', `/jobs/${id}`, { notes: 'n', archived: true })).body.archived).toBe(true);
    expect((await call('PATCH', `/jobs/${id}`, { archived: 'yes' })).status).toBe(400);
    expect((await call('PATCH', '/jobs/999', { notes: 'n' })).status).toBe(404);
  });

  it('POST run enqueues; round and unknown kinds and unknown jobs are refused', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    f.calls.length = 0;
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'score' })).status).toBe(202);
    expect(f.calls).toEqual([{ jobId: id, kind: 'score' }]);
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'round' })).status).toBe(400);
    expect((await call('POST', '/jobs/999/run', { kind: 'read' })).status).toBe(404);
    expect(f.calls).toHaveLength(1);
  });

  it('POST run takes fromLink for a read only as a boolean, and clears the pasted text', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('POST', `/jobs/${id}/source`, { text: 'pasted' })).status).toBe(201);
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'read', fromLink: 'yes' })).status).toBe(400);
    expect(f.handle.sqlite.prepare('SELECT source_text AS t FROM jobs WHERE id = ?').get(id)).toEqual({ t: 'pasted' });
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'read', fromLink: true })).status).toBe(202);
    expect(f.handle.sqlite.prepare('SELECT source_text AS t FROM jobs WHERE id = ?').get(id)).toEqual({ t: null });
  });

  it('POST source: text ok; both/neither/missing pdf are 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('POST', `/jobs/${id}/source`, { text: 'pasted' })).status).toBe(201);
    expect((await call('POST', `/jobs/${id}/source`, {})).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/source`, { text: 'a', pdfPath: '/x' })).status).toBe(400);
    const real = join(__dirname, '../test/fixtures/job.pdf');
    expect((await call('POST', `/jobs/${id}/source`, { text: 'a', pdfPath: real })).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/source`, { pdfPath: real })).status).toBe(201);
    const r = await call('POST', `/jobs/${id}/source`, { pdfPath: '/definitely/missing.pdf' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("Couldn't read a PDF at that path: /definitely/missing.pdf");
  });
  it('POST auto-dismiss: moves and counts; off 400; stale line 409; bad body 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score: 1, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    const off = await call('POST', '/jobs/auto-dismiss', { below: 5 }); // off by default
    expect([off.status, off.body.message]).toEqual([400, 'Auto-dismiss is off']);
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    for (const below of [0, 11, 5.5, '5', null]) expect((await call('POST', '/jobs/auto-dismiss', { below })).status).toBe(400);
    expect((await call('POST', '/jobs/auto-dismiss', {})).status).toBe(400);
    expect((await call('POST', '/jobs/auto-dismiss', { below: 5, x: 1 })).status).toBe(400);
    const stale = await call('POST', '/jobs/auto-dismiss', { below: 6 });
    expect([stale.status, stale.body.message]).toEqual([409, 'the line changed']);
    const ok = await call('POST', '/jobs/auto-dismiss', { below: 5 });
    expect([ok.status, ok.body]).toEqual([201, { moved: 1 }]);
    expect((await call('GET', `/jobs/${id}`)).body).toMatchObject({ status: 'done', outcome: 'Abandoned' });
  });
});
