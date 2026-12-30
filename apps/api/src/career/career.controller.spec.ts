import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AppModule } from '../app/app.module';
import { IntegrationsService } from '../integrations/integrations.service';
import { CareerService } from './career.service';

let home: string;
let app: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>>;
let url: string;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-career-http-'));
  process.env.JOB_HUNT_HOME = home;
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const server = module.createNestApplication();
  await server.listen(0, '127.0.0.1');
  app = server as never;
  url = `${await server.getUrl()}/career`;
});
afterAll(async () => {
  await app.close();
  delete process.env.JOB_HUNT_HOME;
  rmSync(home, { recursive: true, force: true });
});

const post = async (path: string, body?: unknown) => {
  const res = await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

it('the routes answer, refuse another shape, and the LinkedIn read has the career service', async () => {
  expect(await (await fetch(url)).json()).toMatchObject({ on: false, state: 'none', career: null, questions: [] });
  expect(await post('/on', { on: 'yes' })).toMatchObject({ status: 400 });
  expect(await post('/on', { on: true })).toMatchObject({ status: 200, body: { on: true } });
  expect(await post('/read')).toMatchObject({ status: 409 });
  expect(await post('/stop')).toMatchObject({ status: 409 });
  expect(await post('/edit', { op: 'nope' })).toMatchObject({ status: 400 });
  expect(await post('/edit', { op: 'seen' })).toMatchObject({ status: 200, body: { undo: [], view: { on: true } } });
  expect((app.get(IntegrationsService) as unknown as { career: unknown }).career).toBe(app.get(CareerService));
});
