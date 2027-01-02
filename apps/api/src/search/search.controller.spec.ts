import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApp } from '../app/configure';
import { fakeModels } from '../ai/models';
import { searchHits, searchRuns } from '../db/schema';
import { makeFixture, type Fixture } from '../jobs/test-helpers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

let f: Fixture;
let app: NestExpressApplication;
let base: string;
beforeEach(async () => {
  f = await makeFixture();
  const svc = new SearchService(f.handle, { state: () => ({ inFlightAi: 0 }), pauseAi: () => undefined } as unknown as PipelineService, fakeModels(), () => f.clock.t, f.svc, null, [], { fetch: globalThis.fetch, lane: null, now: () => f.clock.t });
  svc.onModuleInit();
  const mod = await Test.createTestingModule({ controllers: [SearchController], providers: [{ provide: SearchService, useValue: svc }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const json = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-job-hunt': '1' }) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const input = { name: 'S', queries: 'q', sites: '', everyHours: 24, cap: 10 };

describe('searches API', () => {
  it('POST then GET lists it; PUT updates; DELETE removes', async () => {
    const made = await json('POST', '/searches', input);
    expect(made).toMatchObject({ status: 201, body: { id: expect.any(Number), name: 'S', cap: 10 } });
    expect((await json('GET', '/searches')).body.searches).toHaveLength(1);
    expect(await json('PUT', `/searches/${made.body.id}`, { ...input, name: 'T' })).toMatchObject({ status: 200, body: { name: 'T' } });
    expect((await json('DELETE', `/searches/${made.body.id}`)).status).toBe(204);
    expect((await json('GET', '/searches')).body.searches).toHaveLength(0);
  });

  it('a bad body is 400 on create and update; a missing search is 404; a non-numeric id is 400', async () => {
    expect((await json('POST', '/searches', { ...input, cap: 0 })).status).toBe(400);
    expect((await json('POST', '/searches', { ...input, extra: 1 })).status).toBe(400);
    const { body } = await json('POST', '/searches', input);
    expect((await json('PUT', `/searches/${body.id}`, { ...input, cap: 0 })).status).toBe(400);
    expect((await json('PUT', '/searches/999', input)).status).toBe(404);
    expect((await json('GET', '/searches/999/runs')).status).toBe(404);
    expect((await json('GET', '/searches/x/runs')).status).toBe(400);
  });

  it('the runs list is {runs, olderCount}; ?days takes a positive whole number, anything else is 400', async () => {
    const { body } = await json('POST', '/searches', input);
    expect(await json('GET', `/searches/${body.id}/runs`)).toMatchObject({ status: 200, body: { runs: [], olderCount: 0 } });
    expect(await json('GET', `/searches/${body.id}/runs?days=7`)).toMatchObject({ status: 200, body: { runs: [], olderCount: 0 } });
    for (const bad of ['0', '-1', '1.5', 'x', '']) expect((await json('GET', `/searches/${body.id}/runs?days=${bad}`)).status, `days=${bad}`).toBe(400);
  });

  it('run is 202, then the runs list shows it; the run\'s hits load from their own route (404 for a run or search that is not there, 400 for a non-numeric id or run id); hits/:id/add reaches addAnyway (404 for an unknown hit)', async () => {
    const { body } = await json('POST', '/searches', input);
    const started = await json('POST', `/searches/${body.id}/run`);
    expect(started).toMatchObject({ status: 202, body: { runId: expect.any(Number) } });
    const runs = (await json('GET', `/searches/${body.id}/runs`)).body.runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: 'manual' });
    expect(await json('POST', '/searches/hits/999/add')).toMatchObject({ status: 404 });
    await vi.waitFor(async () => expect((await json('GET', `/searches/${body.id}/runs`)).body.runs[0].state).not.toBe('running'));
    expect(await json('GET', `/searches/${body.id}/runs/${started.body.runId}/hits`)).toMatchObject({ status: 200, body: expect.any(Array) });
    expect((await json('GET', `/searches/${body.id}/runs/999/hits`)).status).toBe(404); // the run is not this search's
    expect((await json('GET', `/searches/999/runs/1/hits`)).status).toBe(404);
    expect((await json('GET', `/searches/x/runs/1/hits`)).status).toBe(400);
    expect((await json('GET', `/searches/${body.id}/runs/x/hits`)).status).toBe(400); // the run id is its own input surface: not a 404 for "that run is not here"
  });

  it('POST and DELETE hits/:id/pass are 204 and reach pass and unpass (404 for a hit that is not there, 400 for a non-numeric id, 403 without the header)', async () => {
    const s = (await json('POST', '/searches', input)).body as { id: number };
    const runId = f.handle.db.insert(searchRuns).values({ searchId: s.id, trigger: 'manual', state: 'done', startedAt: new Date(), finishedAt: new Date(), found: 1, added: 0 }).returning({ id: searchRuns.id }).get()!.id;
    const hitId = f.handle.db.insert(searchHits).values({ runId, url: 'https://boards.greenhouse.io/co/1', urlKey: 'boards.greenhouse.io/co/1', title: 'T', company: 'C', location: null, workMode: null, salary: null, snippet: 's', verdict: 'over_cap' }).returning({ id: searchHits.id }).get()!.id;
    const row = () => f.handle.db.select().from(searchHits).where(eq(searchHits.id, hitId)).get()!;
    expect(await json('POST', `/searches/hits/${hitId}/pass`)).toMatchObject({ status: 204, body: undefined });
    expect(row()).toMatchObject({ verdict: 'dropped', reason: 'passed', detail: null });
    expect((await json('POST', `/searches/hits/${hitId}/pass`)).status).toBe(400); // passed once
    expect(await json('DELETE', `/searches/hits/${hitId}/pass`)).toMatchObject({ status: 204, body: undefined });
    expect(row()).toMatchObject({ verdict: 'over_cap', reason: null });
    expect((await json('DELETE', `/searches/hits/${hitId}/pass`)).status).toBe(400); // undone once
    expect((await json('POST', '/searches/hits/999/pass')).status).toBe(404);
    expect((await json('DELETE', '/searches/hits/999/pass')).status).toBe(404);
    expect((await json('POST', '/searches/hits/x/pass')).status).toBe(400);
    expect((await json('DELETE', '/searches/hits/x/pass')).status).toBe(400);
    expect((await json('POST', '/searches/hits/999/pass', undefined, {})).status).toBe(403);
    expect((await json('DELETE', '/searches/hits/999/pass', undefined, {})).status).toBe(403);
  });

  it('a write without the x-job-hunt header is refused; a read is not', async () => {
    expect((await json('POST', '/searches', input, {})).status).toBe(403);
    expect((await json('POST', '/searches/1/run', undefined, {})).status).toBe(403);
    expect((await json('GET', '/searches', undefined, {})).status).toBe(200);
  });
});
