import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { copy } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { fakeModels } from '../ai/models';
import { learnedPrefs } from '../db/schema';
import { makeFixture, type Fixture, historyOverall } from '../jobs/test-helpers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { LearningController } from './learning.controller';
import { LearningService } from './learning.service';

let f: Fixture;
let app: NestExpressApplication;
let base: string;
beforeEach(async () => {
  f = await makeFixture();
  const svc = new LearningService(f.handle, { state: () => ({ inFlightAi: 0 }), pauseAi: () => undefined } as unknown as PipelineService, fakeModels(), () => f.clock.t, f.svc);
  const mod = await Test.createTestingModule({ controllers: [LearningController], providers: [{ provide: LearningService, useValue: svc }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const json = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};

describe('preferences (I8)', () => {
  it('add at the cap: 409 with the design copy; 200 characters save, 201 or blank are 400', async () => {
    expect((await json('POST', '/learning/prefs', { text: '😀'.repeat(200) })).status).toBe(201); // characters, not UTF-16 units
    expect((await json('POST', '/learning/prefs', { text: 'x'.repeat(201) })).status).toBe(400);
    expect((await json('POST', '/learning/prefs', { text: '   ' })).status).toBe(400);
    expect((await json('POST', '/learning/prefs', { text: 'a', extra: 1 })).status).toBe(400);
    for (let i = 1; i < 8; i++) expect((await json('POST', '/learning/prefs', { text: `p${i}` })).status).toBe(201);
    expect(await json('POST', '/learning/prefs', { text: 'ninth' })).toMatchObject({ status: 409, body: { message: copy.learning.full } });
    expect((await json('GET', '/learning')).body.prefs).toHaveLength(8);
  });

  it('edit trims and makes it yours; delete; restore at the cap is 409; a bad state or both fields is 400', async () => {
    const { body } = await json('POST', '/learning/prefs', { text: 'a' });
    const id = body.prefs[0].id;
    expect((await json('PATCH', `/learning/prefs/${id}`, { text: '  b  ' })).body.prefs[0]).toMatchObject({ id, text: 'b', origin: 'user' });
    expect((await json('PATCH', `/learning/prefs/${id}`, { text: 'x'.repeat(201) })).status).toBe(400);
    expect((await json('PATCH', `/learning/prefs/${id}`, { text: 'c', state: 'deleted' })).status).toBe(400);
    expect((await json('PATCH', `/learning/prefs/${id}`, { state: 'replaced' })).status).toBe(400);
    expect((await json('PATCH', `/learning/prefs/${id}`, { state: 'deleted' })).body.prefs).toHaveLength(0);
    for (let i = 0; i < 8; i++) await json('POST', '/learning/prefs', { text: `p${i}` });
    expect(await json('PATCH', `/learning/prefs/${id}`, { state: 'active' })).toMatchObject({ status: 409, body: { message: copy.learning.full } });
    expect(await json('PATCH', '/learning/prefs/999', { state: 'deleted' })).toMatchObject({ status: 404, body: { message: copy.learning.notFound(999) } });
  });
});

describe('POST /learning/run', () => {
  it('202 with the run id; below 5 rated 409; a strict body', async () => {
    expect((await json('POST', '/learning/run', {})).status).toBe(409);
    expect((await json('POST', '/learning/run', { fresh: 'yes' })).status).toBe(400);
    expect((await json('POST', '/learning/run', { other: true })).status).toBe(400);
    for (let i = 0; i < 5; i++) {
      const r = f.svc.createManual({ company: `C${i}`, title: `T${i}`, anyway: true });
      const id = 'created' in r ? r.created.id : -1;
      f.svc.setScores(id, historyOverall(6));
    }
    expect(await json('POST', '/learning/run', { fresh: true })).toMatchObject({ status: 202, body: { runId: expect.any(Number) } });
    // No body at all is a normal run, with or without a JSON content type.
    expect(await json('POST', '/learning/run')).toMatchObject({ status: 202, body: { runId: expect.any(Number) } });
    expect((await fetch(`${base}/learning/run`, { method: 'POST', headers: { 'x-job-hunt': '1' } })).status).toBe(202);
    expect((await json('GET', '/learning')).body).toMatchObject({ rated: 5, run: { state: expect.any(String) } });
  });
});

describe('PATCH /learning/prefs/:id { on }', () => {
  it('{ on } routes to setRuleOn; { on, text } is 400', async () => {
    const cs = ['C', 'D'].map((co) => {
      const r = f.svc.createManual({ company: co, title: 'T', anyway: true });
      const id = 'created' in r ? r.created.id : -1;
      f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned', note: `no ${co}` });
      return id;
    });
    const at = new Date(f.clock.t);
    const id = f.handle.db.insert(learnedPrefs).values({ text: 'Rule', origin: 'learned', kind: 'dealbreaker', state: 'active', jobsJson: cs, createdAt: at, updatedAt: at }).returning({ id: learnedPrefs.id }).get().id;
    expect(await json('PATCH', `/learning/prefs/${id}`, { on: false, text: 'x' })).toMatchObject({ status: 400 });
    expect(await json('PATCH', `/learning/prefs/${id}`, { on: 'no' })).toMatchObject({ status: 400 });
    const ok = await json('PATCH', `/learning/prefs/${id}`, { on: false });
    expect(ok.status).toBe(200);
    expect(ok.body.dealbreakers[0]).toMatchObject({ id, on: false, state: 'off' });
  });
});
