import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AppModule } from '../app/app.module';
import { WordingService } from './wording.service';

let home: string;
let app: { close(): Promise<void>; get<T>(token: unknown): T };
let url: string;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-wording-http-'));
  process.env.JOB_HUNT_HOME = home;
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const server = module.createNestApplication();
  await server.listen(0, '127.0.0.1');
  app = server as never;
  url = `${await server.getUrl()}/resumes/general/wording`;
});
afterAll(async () => {
  await app.close();
  delete process.env.JOB_HUNT_HOME;
  rmSync(home, { recursive: true, force: true });
});

const send = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${url}${path}`, { method, ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'), text: await res.text() };
};

it('the controller maps every route (I7)', async () => {
  const svc = app.get<WordingService>(WordingService);
  const spy = <K extends 'get' | 'find' | 'stop' | 'put' | 'approve' | 'undo'>(name: K) => vi.spyOn(svc, name).mockResolvedValue({ name } as never);
  const spies = { get: spy('get'), find: spy('find'), stop: spy('stop'), put: spy('put'), approve: spy('approve'), undo: spy('undo') };
  vi.spyOn(svc, 'pdf').mockResolvedValue({ name: 'AD-Resume.pdf', bytes: Buffer.from('%PDF-w') });
  const put = { updatedAt: 1, changes: [], missing: [] };
  const approve = { updatedAt: 1, hash: 'h' };
  const routes = [['get', 'GET', ''], ['find', 'POST', '/find'], ['stop', 'POST', '/stop'], ['put', 'PUT', '', put], ['approve', 'POST', '/approve', approve], ['undo', 'POST', '/undo']] as const;
  for (const [name, method, path, body] of routes) expect(await send(method, path, body)).toMatchObject({ status: 200, text: JSON.stringify({ name }) });
  expect([spies.put.mock.calls, spies.approve.mock.calls]).toEqual([[[put]], [[approve]]]);
  expect(await send('GET', '/pdf')).toMatchObject({ status: 200, type: 'application/pdf', disposition: 'attachment; filename="AD-Resume.pdf"', text: '%PDF-w' });
  // Another shape never reaches the service.
  expect([(await send('PUT', '', { ...put, also: 1 })).status, (await send('POST', '/approve', { hash: 'h' })).status, (await send('POST', '/approve', { ...approve, also: 1 })).status]).toEqual([400, 400, 400]);
  expect([spies.put.mock.calls.length, spies.approve.mock.calls.length]).toEqual([1, 1]);
});
