import { Controller, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { configureApp } from '../app/configure';
import { profile } from '../db/schema';
import { FillController } from './fill.controller';
import { FillService } from './fill.service';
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
  const mod = await Test.createTestingModule({ controllers: [FillController, OtherController], providers: [{ provide: FillService, useValue: new FillService(s.h, s.models, s.now, s.answers, s.home, s.jobResumes, s.links) }] }).compile();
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
