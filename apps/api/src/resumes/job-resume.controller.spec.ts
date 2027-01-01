import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AppModule } from '../app/app.module';
import { JobResumeService } from './job-resume.service';

let home: string;
let app: { close(): Promise<void>; get<T>(token: unknown): T };
let url: string;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-job-resume-http-'));
  process.env.JOB_HUNT_HOME = home;
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const server = module.createNestApplication();
  await server.listen(0, '127.0.0.1');
  app = server as never;
  url = `${await server.getUrl()}/resumes/jobs`;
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
const approve = { updatedAt: 1, hash: 'h' };
const request = { updatedAt: 1, text: 'Shorten it' };
const undo = { was: 'keep', at: 1 };
const save = { updatedAt: 1, changes: [{ lineId: 'c1', text: 'x', checked: null, status: 'new', ok: false }], answer: { term: 'AWS', was: null, now: { used: true, job: 'j1', note: '', skill: 'AWS' } }, yes: null };
const ROUTES = [['put', 'PUT', '/7', save], ['list', 'GET', ''], ['get', 'GET', '/7'], ['make', 'POST', '/7/make'], ['stop', 'POST', '/7/stop'], ['approve', 'POST', '/7/approve', approve],
  ['undo', 'POST', '/7/undo', undo], ['reopen', 'POST', '/7/reopen'], ['keep', 'POST', '/7/keep'], ['delete', 'DELETE', '/7'], ['ask', 'POST', '/7/ask', request], ['stopAsk', 'POST', '/7/ask/stop'], ['sentFile', 'GET', '/7/sent/3'], ['pdf', 'GET', '/7/pdf?of=draft']] as const;

// The switch is off in a new home.
it('off: every route is a 404 that says so (J7)', async () => {
  for (const [, method, path, body] of ROUTES) {
    const res = await send(method, path, body);
    expect([path, res.status, JSON.parse(res.text).message]).toEqual([path, 404, 'Optimized resumes is off.']);
  }
});

it('the controller maps every route', async () => {
  const svc = app.get<JobResumeService>(JobResumeService);
  const spies = Object.fromEntries(ROUTES.map(([name]) => [name, vi.spyOn(svc, name).mockResolvedValue((name === 'pdf' ? { name: 'AD-Acme-7.pdf', bytes: Buffer.from('%PDF-j') } : { name }) as never)]));
  for (const [name, method, path, body] of ROUTES.slice(0, -2)) expect(await send(method, path, body)).toMatchObject({ status: 200, text: JSON.stringify({ name }) });
  expect(await send('GET', '/7/pdf?of=approved')).toMatchObject({ status: 200, type: 'application/pdf', disposition: 'attachment; filename="AD-Acme-7.pdf"', text: '%PDF-j' });
  spies.sentFile.mockReturnValue({ mimeType: 'application/msword', bytes: Buffer.from('DOC') } as never);
  expect(await send('GET', '/7/sent/3')).toMatchObject({ status: 200, type: 'application/msword', disposition: 'attachment', text: 'DOC' });
  expect(spies.sentFile.mock.calls).toEqual([[7, 3, 'pdf']]);
  expect([spies.delete.mock.calls, await send('DELETE', '/7?sent=true').then(() => spies.delete.mock.calls.at(-1))]).toEqual([[[7, false], [7, true]], [7, true]]);
  expect(await send('GET', '/7/pdf?of=approved&as=word')).toMatchObject({ status: 200, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  expect([spies.put.mock.calls, spies.approve.mock.calls, spies.undo.mock.calls, spies.pdf.mock.calls]).toEqual([[[7, save]], [[7, approve]], [[7, undo]], [[7, 'approved', 'pdf'], [7, 'approved', 'word']]]);
  // Another shape never reaches the service.
  const bad = [send('POST', '/7/approve', { ...approve, also: 1 }), send('POST', '/7/undo', { was: 'delete', at: 1 }), send('GET', '/7/pdf?of=x'), send('GET', '/7/pdf?of=draft&as=rtf'), send('DELETE', '/7?sent=1'), send('GET', '/x'), send('POST', '/7/ask', { ...request, text: '  ' }), send('POST', '/7/ask', { ...request, text: 'x'.repeat(501) }),
    // A change names a change or a line, not both and not neither.
    send('PUT', '/7', { ...save, changes: [{ ...save.changes[0], id: 'w1' }] })];
  expect((await Promise.all(bad)).map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400, 400, 400, 400]);
});
