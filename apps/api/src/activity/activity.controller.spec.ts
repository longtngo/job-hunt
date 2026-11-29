import { request } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { makeFixture, type Fixture } from '../jobs/test-helpers';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';

let f: Fixture;
let app: NestExpressApplication;
let base: string;
beforeEach(async () => {
  f = await makeFixture();
  const mod = await Test.createTestingModule({
    controllers: [ActivityController],
    providers: [{ provide: ActivityService, useValue: new ActivityService(f.handle, () => f.clock.t) }],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

describe('GET /api/activity', () => {
  it('is 200 { events } with the job added so far, newest first', async () => {
    expect(await (await fetch(`${base}/activity`)).json()).toEqual({ events: [] });
    const id = f.svc.create(['https://example.com/jobs/1'], false).created[0].id;
    const r = await fetch(`${base}/activity`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      events: [{ at: new Date(f.clock.t).toISOString(), kind: 'added', who: 'you', jobId: id, failed: false, applied: false, text: 'Link added', detail: null }],
    });
  });

  it('a foreign Host header is refused by the guard', async () => {
    const port = new URL(base).port;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/activity', headers: { host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });
});
