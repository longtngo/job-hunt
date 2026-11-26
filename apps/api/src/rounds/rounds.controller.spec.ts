import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runs } from '../db/schema';
import { DB } from '../db/tokens';
import { ENQUEUER } from '../jobs/enqueuer';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { makeFixture, type Fixture } from '../jobs/test-helpers';
import { RoundsController } from './rounds.controller';
import { RoundsService } from './rounds.service';

let f: Fixture;
let app: INestApplication;
let base: string;
let id: number;
beforeEach(async () => {
  f = await makeFixture();
  const mod = await Test.createTestingModule({
    controllers: [RoundsController],
    providers: [RoundsService, JobsService, { provide: DB, useValue: f.handle }, { provide: ENQUEUER, useValue: f.enq }, { provide: CLOCK, useValue: () => f.clock.t }],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
  id = f.svc.create(['https://a.com/j/1'], false).created[0].id;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const ok = { kind: 'Phone', people: [] };

describe('routes', () => {
  it('POST creates, PATCH edits, research returns a run id', async () => {
    const c = await call('POST', `/jobs/${id}/rounds`, { ...ok, people: [{ name: 'Ann', linkedinUrl: 'https://www.linkedin.com/in/ann' }], scheduledAt: '2030-01-01T10:00:00.000Z' });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ n: 1, kind: 'Phone' });
    const p = await call('PATCH', `/rounds/${c.body.id}`, { outcome: 'Failed' });
    expect(p.body.outcome).toBe('Failed');
    const r = await call('POST', `/rounds/${c.body.id}/research`);
    expect(r.status).toBe(202);
    expect(typeof r.body.runId).toBe('number');
    expect(f.svc.detail(id).status).toBe('interviewing');
  });

  it.each([
    ['empty kind', { ...ok, kind: '' }],
    ['missing people', { kind: 'x' }],
    ['11 people', { ...ok, people: Array.from({ length: 11 }, () => ({ name: 'a' })) }],
    ['empty name', { ...ok, people: [{ name: '' }] }],
    ['121-char name', { ...ok, people: [{ name: 'a'.repeat(121) }] }],
    ['javascript url', { ...ok, people: [{ name: 'a', linkedinUrl: 'javascript:alert(1)' }] }],
    ['ftp url', { ...ok, people: [{ name: 'a', linkedinUrl: 'ftp://x.com/y' }] }],
    ['non-iso date', { ...ok, scheduledAt: 'tomorrow' }],
    ['bad outcome on create', { ...ok, outcome: 'Passed' }],
  ])('POST 400 on %s, and nothing is written', async (_n, body) => {
    expect((await call('POST', `/jobs/${id}/rounds`, body)).status).toBe(400);
    expect(f.svc.detail(id).rounds).toEqual([]);
    expect(f.svc.detail(id).status).toBe('initialized');
  });

  it('accepts 10 people, 120-char name, http url; PATCH 400 on bad outcome, 404s unknown', async () => {
    const people = Array.from({ length: 10 }, () => ({ name: 'a'.repeat(120), linkedinUrl: 'http://x.com/y' }));
    const c = await call('POST', `/jobs/${id}/rounds`, { ...ok, people });
    expect(c.status).toBe(201);
    expect((await call('PATCH', `/rounds/${c.body.id}`, { outcome: 'Maybe' })).status).toBe(400);
    expect((await call('PATCH', `/rounds/${c.body.id}`, { n: 5 })).status).toBe(400);
    expect((await call('PATCH', '/rounds/999', { kind: 'x' })).status).toBe(404);
    expect((await call('POST', '/rounds/999/research')).status).toBe(404);
    expect((await call('POST', '/jobs/999/rounds', ok)).status).toBe(404);
    expect((await call('PATCH', '/rounds/abc', {})).status).toBe(400);
  });

  it('DELETE removes the round (204), 404s a missing one, and 409s while its research runs', async () => {
    const c = await call('POST', `/jobs/${id}/rounds`, ok);
    const d = await call('POST', `/jobs/${id}/rounds`, ok);
    f.handle.db.insert(runs).values({ jobId: id, roundId: d.body.id, kind: 'round', state: 'running', createdAt: new Date() }).run();
    expect(await call('DELETE', `/rounds/${c.body.id}`)).toEqual({ status: 204, body: undefined });
    expect(f.svc.detail(id).rounds.map((r) => r.id)).toEqual([d.body.id]);
    expect((await call('DELETE', `/rounds/${c.body.id}`)).status).toBe(404);
    const busy = await call('DELETE', `/rounds/${d.body.id}`);
    expect(busy.status).toBe(409);
    expect(busy.body.message).toMatch(/still running/);
    expect(f.svc.detail(id).rounds.map((r) => r.id)).toEqual([d.body.id]);
  });
});
