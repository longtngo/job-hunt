import { Controller, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { configureApp } from '../app/configure';
import { profile } from '../db/schema';
import { FillController } from './fill.controller';
import { FormReads } from './form-reads';
import { FillService } from './fill.service';
import { SentFormsController } from './sent-forms.controller';
import { SentFormsService } from './sent-forms.service';
import { JobsService } from '../jobs/jobs.service';
import { DETAILS, field, setup, type Setup } from './test-fill';

@Controller('other')
class OtherController {
  @Post() post() { return { ok: true }; }
}

let s: Setup;
let app: NestExpressApplication;
let port: number;
beforeAll(async () => {
  s = await setup();
  const mod = await Test.createTestingModule({ controllers: [SentFormsController, FillController, OtherController], providers: [{ provide: SentFormsService, useValue: new SentFormsService(s.h, s.now, s.jobs, s.links, s.home) }, { provide: JobsService, useValue: s.jobs }, { provide: FillService, useValue: new FillService(s.h, s.models, s.now, s.answers, s.home, s.jobResumes, s.links, s.folders) }, { provide: FormReads, useValue: new FormReads(s.h, s.models, s.now, s.answers) }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  port = Number(new URL(await app.getUrl()).port);
});
afterAll(async () => { await app.close(); s.close(); });

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-job-hunt': '1' }) =>
  new Promise<{ status: number; body: any; cache?: string }>((resolve, reject) => {
    const text = typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json', ...(text !== undefined && { 'content-length': String(Buffer.byteLength(text)) }), ...headers } }, (res) => {
      let out = '';
      res.on('data', (d) => (out += d));
      res.on('end', () => {
        let json: unknown = null;
        try { json = JSON.parse(out); } catch { /* 204 */ }
        resolve({ status: res.statusCode ?? 0, body: json, cache: res.headers['cache-control'] });
      });
    });
    req.on('error', reject);
    req.end(text);
  });

const page = 'https://acme.test/x';
const body = (fields: unknown[]) => ({ pageUrl: page, fields });
/** A valid body of about `bytes`, the bulk in a key the API drops. */
const padded = (bytes: number) => ({ ...body([]), pad: 'p'.repeat(bytes) });

describe('/api/fill', () => {
  it('start, poll and stop', async () => {
    const r = await send('POST', '/api/fill', body([field('f', 'Full name')]));
    expect([r.status, r.cache, r.body.items[0].value]).toEqual([200, 'no-store', 'Ada Byron']);
    const got = await send('GET', `/api/fill/${r.body.id}`);
    expect([got.status, got.cache, got.body.id]).toEqual([200, 'no-store', r.body.id]);
    expect((await send('DELETE', `/api/fill/${r.body.id}`)).status).toBe(204);
    expect((await send('GET', `/api/fill/${r.body.id}`)).status).toBe(404);
  });

  // Backlog 288: the mark on a phone box must survive the request's own schema, or the rules never see it.
  it('a marked phone box arrives marked and takes the US code; an unmarked one keeps the saved number', async () => {
    s.h.db.update(profile).set({ applyJson: JSON.stringify({ ...DETAILS, phone: '5125550100', city: 'Austin, TX' }) }).where(eq(profile.id, 1)).run();
    try {
      const marked = await send('POST', '/api/fill', body([field('p', 'Phone', { kind: 'tel', noCountry: true })]));
      expect(marked.body.items[0]).toMatchObject({ state: 'fill', value: '+15125550100' });
      const plain = await send('POST', '/api/fill', body([field('q', 'Phone', { kind: 'tel' })]));
      expect(plain.body.items[0]).toMatchObject({ state: 'fill', value: '5125550100' });
    } finally {
      s.h.db.update(profile).set({ applyJson: JSON.stringify(DETAILS) }).where(eq(profile.id, 1)).run();
    }
  });

  // Backlog 5: what was not read is for the log only, so a kind this app does not know refuses nothing.
  it('gaps of a known and of an unknown kind both leave the fill as it is', async () => {
    for (const gaps of [[{ kind: 'list', required: true }], [{ kind: 'hologram', required: true }], 'x'])
      expect((await send('POST', '/api/fill', { ...body([field('f', 'Full name')]), gaps })).status).toBe(200);
  });

  it('101 fields: 100 answered, one left', async () => {
    const r = await send('POST', '/api/fill', body(Array.from({ length: 101 }, (_, i) => field(`f${i}`, 'Full name'))));
    expect(r.body.items.map((i: { state: string }) => i.state)).toEqual([...Array(100).fill('fill'), 'left']);
  });

  it('accepts a 459-character option', async () => {
    const r = await send('POST', '/api/fill', body([field('f', 'City', { kind: 'select', options: ['o'.repeat(459), 'Austin'] })]));
    expect(r.body.items[0]).toMatchObject({ state: 'fill', value: 'Austin', option: 1 });
  });

  it('a body of the wrong shape is 400', async () => {
    for (const bad of [{ fields: [] }, body([{ id: 'f' }]), body([{ ...field('f', 'x'), kind: 'nope' }]), body([field('', 'x')]), { ...body([]), jobId: 1.5 }]) {
      expect((await send('POST', '/api/fill', bad)).status).toBe(400);
    }
  });

  it('takes a body up to 2 MB, and other routes still 1 MB', async () => {
    expect((await send('POST', '/api/fill', padded(1_900_000))).status).toBe(200);
    expect((await send('POST', '/api/fill?x=1', padded(1_900_000))).status).toBe(200);
    expect((await send('POST', '/api/fill', padded(2_100_000))).status).toBe(413);
    expect((await send('POST', '/api/other', padded(1_100_000))).status).toBe(413);
    expect((await send('POST', '/api/fillx', padded(1_100_000))).status).toBe(413);
  });

  it('a text/plain body is not read as JSON', async () => {
    expect((await send('POST', '/api/fill', body([]), { 'x-job-hunt': '1', 'content-type': 'text/plain' })).status).toBe(400);
  });

  it('malformed JSON is refused without a word of the body', async () => {
    for (const bad of ['{"label": SECRETLABEL', '"SECRETLABEL"']) {
      const r = await send('POST', '/api/fill', bad);
      expect([r.status, r.body.message]).toEqual([400, 'The form could not be read.']);
      expect(JSON.stringify(r.body)).not.toContain('SECRET');
    }
    // Other routes keep the parser's own answer.
    expect((await send('POST', '/api/other', '{"a": ')).body.message).not.toBe('The form could not be read.');
    expect((await send('POST', '/api/fill', padded(2_100_000))).status).toBe(413);
  });

  it('a write without x-job-hunt is 403', async () => {
    expect((await send('POST', '/api/fill', body([]), {})).status).toBe(403);
    expect((await send('DELETE', '/api/fill/x', undefined, {})).status).toBe(403);
  });
});

describe('a submitted form (backlog 287)', () => {
  const sent = (o: object = {}) => ({ key: '3f0b0c0a-7a4e-4b6e-9b5e-0c7f3a1d2e4f', pageUrl: 'https://jobs.lever.co/acme/0a1b2c3d-1111-4222-8333-444455556666', at: '2026-12-31T20:14:00.000Z', confirmed: null, selfId: 0, answers: [{ label: 'City', value: 'Austin' }], ...o });

  it('save, answer on the job page, its undo, and undo by the extension', async () => {
    const id = s.job(sent().pageUrl);
    const r = await send('POST', '/api/fill/sent', sent());
    expect([r.status, r.cache, r.body.state]).toEqual([200, 'no-store', 'open']);
    const yes = await send('POST', `/api/jobs/${id}/sent/${r.body.id}`, { sent: true });
    expect([yes.status, yes.body.status, yes.body.sentForms[0].by]).toEqual([200, 'applied', 'user']);
    expect((await send('POST', `/api/jobs/${id}/sent/${r.body.id}/undo`)).body.sentForms[0].state).toBe('open');
    expect((await send('POST', '/api/fill/sent/undo', { key: sent().key })).body).toEqual({ stage: 'To decide' });
    // A reply that was lost: asked again, it is no error.
    expect((await send('POST', '/api/fill/sent/undo', { key: sent().key }))).toMatchObject({ status: 200, body: {} });
    expect((await send('POST', `/api/jobs/${id}/sent/99`, { sent: true })).status).toBe(404);
  });

  it('refuses another shape, and a page\'s own request', async () => {
    for (const bad of [{ key: 'x' }, { confirmed: 'page' }, { at: 'now' }, { answers: [{ label: 1, value: '' }] }, { selfId: -1 }]) expect((await send('POST', '/api/fill/sent', sent(bad))).status).toBe(400);
    for (const path of ['/api/fill/sent', '/api/fill/sent/undo', '/api/jobs/1/sent/1', '/api/jobs/1/sent/1/undo']) expect((await send('POST', path, sent(), {})).status).toBe(403);
  });
});
