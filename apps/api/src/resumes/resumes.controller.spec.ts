import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyCareer } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AppModule } from '../app/app.module';
import { putCareer } from '../career/state';
import type { DbHandle } from '../db/db';
import { profile } from '../db/schema';
import { DB } from '../db/tokens';
import { hashOf } from '../skills/state';
import { PRINTER, type Printer } from './resumes.service';

const TEXT = 'SUMMARY\nI build web services.';
const stub: Printer = async () => ({ pdf: Buffer.from('%PDF-draft'), check: { ok: true, pages: 1 } });

let home: string;
let app: { close(): Promise<void>; get<T>(token: unknown): T };
let url: string;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-resumes-http-'));
  process.env.JOB_HUNT_HOME = home;
  const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PRINTER).useValue(stub).compile();
  const server = module.createNestApplication();
  await server.listen(0, '127.0.0.1');
  app = server as never;
  url = `${await server.getUrl()}/resumes/general`;
});
afterAll(async () => {
  await app.close();
  delete process.env.JOB_HUNT_HOME;
  rmSync(home, { recursive: true, force: true });
});

const get = async (path = '') => {
  const res = await fetch(`${url}${path}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const approve = async (body: unknown) => {
  const res = await fetch(`${url}/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

it('the routes: 404 off; view, attachment and approve; another shape is refused', async () => {
  expect([(await get()).status, (await get('/view?hash=x')).status, (await get('/pdf')).status, (await approve({ hash: 'x' })).status]).toEqual([404, 404, 404, 404]);
  const h = app.get<DbHandle>(DB);
  h.db.update(profile).set({ resumeText: TEXT, applyJson: JSON.stringify({ fullName: 'Alex Doe' }) }).where(eq(profile.id, 1)).run();
  const career = { ...emptyCareer(), summary: [{ id: 's1', source: 'resume', status: 'in', onResume: 'yes', src: 'I build web services.', text: 'I build web services.' }] };
  putCareer(h, { enabled: true, state: 'done', resumeHash: hashOf(TEXT), careerJson: JSON.stringify(career) });

  expect(await get()).toMatchObject({ status: 200, body: { state: 'printing' } });
  const { body } = await get();
  expect(body).toMatchObject({ state: 'ready', check: { pages: 1 } });
  expect(await get(`/view?hash=${body['hash']}`)).toMatchObject({ status: 200, body: { html: expect.stringContaining('I build web services.') } });
  expect([(await get('/view')).status, (await get('/view?hash=a&hash=b')).status]).toEqual([400, 400]);

  const pdf = await fetch(`${url}/pdf`);
  expect([pdf.status, pdf.headers.get('content-type'), pdf.headers.get('content-disposition'), await pdf.text()]).toEqual([200, 'application/pdf', 'attachment; filename="AD-Resume.pdf"', '%PDF-draft']);

  expect([(await approve({})).status, (await approve({ hash: 7 })).status, (await approve({ hash: 'x', also: 1 })).status]).toEqual([400, 400, 400]);
  expect(await approve({ hash: 'x' })).toMatchObject({ status: 409, body: { message: 'It changed, look again.' } });
  expect(await approve({ hash: body['hash'] })).toMatchObject({ status: 200, body: { changed: false, approvedAt: expect.any(String) } });
});
