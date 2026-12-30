import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AppModule } from './app.module';
import { configureApp } from './configure';

let home: string;
let app: NestExpressApplication | undefined;
const ENV = ['JOB_HUNT_HOME', 'JOB_HUNT_AI', 'JOB_HUNT_READER'];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-boot-'));
  Object.assign(process.env, { JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake' });
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const k of ENV) delete process.env[k];
  rmSync(home, { recursive: true, force: true });
});

it('the real AppModule boots (every module wired) and serves profile and jobs over HTTP', async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app); // what main.ts runs
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api`;
  const profile = await fetch(`${base}/profile`);
  expect(profile.status).toBe(200);
  expect(await profile.json()).toMatchObject({ version: 1, staleCount: 0 });
  const jobs = await fetch(`${base}/jobs`);
  const fill = await fetch(`${base}/fill`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: JSON.stringify({ pageUrl: 'https://acme.test/x', fields: [] }) });
  expect([fill.status, (await fill.json()).items]).toEqual([200, []]);
  expect(jobs.status).toBe(200);
  expect(await jobs.json()).toMatchObject({ jobs: [] });
  // A 50,000-character LinkedIn paste of 3-byte characters is a ~150 KB body: over the 100 KB default, under the 1 MB limit.
  const put = await fetch(`${base}/profile`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: JSON.stringify({ linkedinText: '€'.repeat(50_000) }) });
  expect(put.status).toBe(200);
});

it('JOB_HUNT_AI=fake drives both quick-check paths end to end: a "Misfit:" post skips research, "Research now" runs it', async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app); // what main.ts runs
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api`;
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: JSON.stringify(body) });
  const get = async (path: string) => (await fetch(`${base}${path}`)).json();
  const settled = async (id: number, done: (j: { score: number | null; progress?: unknown; researchSkipped: unknown }) => boolean) => {
    for (let i = 0; i < 80; i++) {
      const j = await get(`/jobs/${id}`);
      if (!j.progress && done(j)) return j;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`job ${id} did not settle`);
  };
  await send('PUT', '/profile', { resumeText: 'Ten years of TypeScript' });
  const created = (await (await send('POST', '/jobs', { urls: ['https://a.example.com/j/1', 'https://b.example.com/j/2'] })).json()).created;
  const [misfit, fit] = created.map((c: { id: number }) => c.id);
  await send('POST', `/jobs/${misfit}/source`, { text: 'A sales post\nMisfit: Sales role, not engineering.\nApply now' });

  const skipped = await settled(misfit, (j) => j.researchSkipped !== null && j.score !== null);
  // research may show from the link's own first read (an earlier read's research is never hidden)
  expect(skipped).toMatchObject({ researchSkipped: { reason: 'Sales role, not engineering.' }, scoreDetail: { breakdown: { skills: 8 } } });
  // Both posts are Acme's: whichever researched second reused the first's company record, so its own output names the client only.
  expect(await settled(fit, (j) => j.score !== null)).toMatchObject({ researchSkipped: null, companyResearch: { client: { name: 'Acme' } } });

  expect((await send('POST', `/jobs/${misfit}/run`, { kind: 'research' })).status).toBe(202);
  const researched = await settled(misfit, (j) => j.researchSkipped === null && j.score !== null);
  expect(researched).toMatchObject({ companyResearch: { client: { name: 'Acme' } }, score: 7.8 }); // the AI's 7 with the skill match
  // At least one of the two researched Acme with the AI (20 topics); a later one reuses that record. Both show its facts.
  const outputs = (await Promise.all([misfit, fit].map((id) => get(`/jobs/${id}/runs?kind=research`)))).flat()
    .filter((r: { state: string }) => r.state === 'done').map((r: { outputJson: string }) => JSON.parse(r.outputJson));
  expect(outputs.some((o) => o.facts?.length === 20)).toBe(true);
  expect(researched.companyResearch.research.facts).toHaveLength(20);
  const scores = await get(`/jobs/${misfit}/runs?kind=score`);
  expect(scores.filter((r: { state: string }) => r.state === 'done').length).toBeGreaterThanOrEqual(2); // re-scored after research
});

it('a status note a user types in the refresh-dismiss wording over HTTP is not listed as rejected automatically', async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api`;
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: JSON.stringify(body) });
  const id = (await (await send('POST', '/jobs', { urls: ['https://a.example.com/j/1?login'] })).json()).created[0].id;
  const note = 'Auto-dismissed after a research refresh: fit score 3.0 is below your line of 5.';
  expect((await send('PATCH', `/jobs/${id}/status`, { status: 'done', outcome: 'Abandoned', note, refresh: { score: 3, below: 5 }, refreshScore: 3, refreshBelow: 5, dismiss: { score: 3, below: 5 }, dismissScore: 3, dismissBelow: 5 })).status).toBe(200);
  expect((await (await fetch(`${base}/jobs`)).json()).rejected).toEqual([]);
});
