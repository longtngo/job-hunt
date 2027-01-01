import { request } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { JOB_LINK_RULES } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { JobLinkRulesController } from './job-link-rules.controller';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { LinksService } from './links.service';

let app: NestExpressApplication;
let port: number;
beforeEach(async () => {
  const mod = await Test.createTestingModule({
    // JobsController is registered too, so the route-order sanity test sees the real shadowing risk.
    controllers: [JobLinkRulesController, JobsController],
    providers: [{ provide: JobsService, useValue: { list: () => [], detail: () => ({}) } }, { provide: LinksService, useValue: {} }],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  port = Number(new URL(await app.getUrl()).port);
});
afterEach(async () => {
  await app.close();
});

// node:http, because fetch forbids setting Host and Sec-Fetch-*.
const send = (path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { data += chunk; });
      res.on('end', () => {
        let body: unknown = data;
        try { body = JSON.parse(data); } catch { /* not JSON: keep the text */ }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject);
    req.end();
  });

describe('GET /api/job-link-rules', () => {
  it('is 200 the rules as { id, pattern }, with sec-fetch-site: none (how a service worker arrives)', async () => {
    const r = await send('/api/job-link-rules', { 'sec-fetch-site': 'none' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual(JOB_LINK_RULES.map(({ id, pattern }) => ({ id, pattern })));
  });

  it('is 200 with no sec-fetch-site at all', async () => {
    expect((await send('/api/job-link-rules')).status).toBe(200);
  });

  it('a cross-site request is 403 by the unchanged guard', async () => {
    expect((await send('/api/job-link-rules', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });

  it('the route is not under /api/jobs, so JobsController\'s :id does not shadow it', async () => {
    expect((await send('/api/job-link-rules')).status).toBe(200);
    expect((await send('/api/jobs/job-link-rules')).status).toBe(400);
  });

  it('never carries a sample: the body is id and pattern only', async () => {
    const body = (await send('/api/job-link-rules')).body as { id: string }[];
    expect(Object.keys(body[0]).sort()).toEqual(['id', 'pattern']);
    expect(JSON.stringify(body)).not.toContain('sample');
  });
});