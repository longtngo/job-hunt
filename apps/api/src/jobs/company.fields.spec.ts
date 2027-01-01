import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { bareName, companyKey, DAY } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { applyRuns, statusEvents } from '../db/schema';
import { CompaniesController } from './companies.controller';
import { JobsService } from './jobs.service';
import { makeFixture, seedRun, type Fixture } from './test-helpers';
import { agentSend } from './agent-send.kit';

let f: Fixture;
beforeEach(async () => { f = await makeFixture(); });
afterEach(() => f.cleanup());

const facts = [{ key: 'news', value: 'x', sources: [], vsPost: 'confirmed' }];
const post = (company: string, title = 'Eng') => ({ companyName: company, positionTitle: title, location: 'Berlin', workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [], postedBy: [], employer: null });
const rec = (name: string) => ({ client: { name, how: 'post' }, companyKey: companyKey(name), facts });
let n = 0;
const job = (company = 'Acme', out?: unknown, ago = DAY) => {
  const id = f.svc.create([`https://x.com/n/${++n}`], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: post(company, `Eng ${n}`), startedAt: f.clock.t - 90 * DAY, finishedAt: f.clock.t - 90 * DAY });
  if (out !== undefined) seedRun(f, { jobId: id, kind: 'research', state: 'done', output: out, startedAt: f.clock.t - ago, finishedAt: f.clock.t - ago });
  f.svc.markIngested(id);
  f.clock.t += 1000;
  return id;
};
const sum = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!;
const iso = (t: number) => new Date(t).toISOString();
const later = () => (f.clock.t += DAY);
const applyRun = (jobId: number, state: string, at: number) => {
  f.handle.db.insert(applyRuns).values({ jobId, state, createdAt: new Date(at - 1000), startedAt: new Date(at), ...(state === 'submitted' && { endedAt: new Date(at) }) } as never).run();
};

describe('I11 appliedOn', () => {
  it('to decide: none', () => { expect(sum(job())).not.toHaveProperty('appliedOn'); });
  it.each(['Rejected', 'Offer', 'Accepted'])('%s with no applied event: none', (outcome) => {
    const id = job(); later();
    f.svc.setStatus(id, 'done', 'user', { outcome: outcome as never });
    expect(sum(id)).not.toHaveProperty('appliedOn');
  });
  it('rejected after an applied event: that day', () => {
    const id = job(); const at = later();
    f.svc.setStatus(id, 'applied', 'user'); later();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' as never });
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it('applied then passed: the day applied', () => {
    const id = job(); const at = later();
    f.svc.setStatus(id, 'applied', 'user'); later();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Abandoned' as never });
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it('a pending apply run: none', () => {
    const id = job(); applyRun(id, 'confirm', later());
    expect(sum(id)).not.toHaveProperty('appliedOn');
  });
  it('a submitted run: its day', () => {
    const id = job(); const at = later(); applyRun(id, 'submitted', at);
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it.each([['an unconfirmed run', (id: number) => applyRun(id, 'confirm', f.clock.t)], ['a move to Interviewing', (id: number) => f.svc.setStatus(id, 'interviewing', 'user')]])(
    'a submitted run after %s: the day of the send, not of the earlier signal', (_n, before) => {
      const id = job(); later(); before(id); const at = later(); applyRun(id, 'submitted', at); later(); applyRun(id, 'submitted', f.clock.t);
      expect(sum(id).appliedOn).toBe(iso(at)); // the first of the two sends
    });
  it('moved to Applied, then sent by the agent: the day of the move', () => {
    const id = job(); const at = later();
    f.svc.setStatus(id, 'applied', 'user'); applyRun(id, 'submitted', later());
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it('a submitted run with no end time: the day it was made', () => {
    const id = job(); const at = later();
    f.handle.db.insert(applyRuns).values({ jobId: id, state: 'submitted', createdAt: new Date(at) }).run();
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it('applied by the app: the day it was sent, kept when the move is undone', () => {
    const id = job(); const at = later(); applyRun(id, 'submitted', at);
    agentSend(f, id);
    expect(sum(id)).toMatchObject({ status: 'applied', appliedOn: iso(at) });
    const ev = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!;
    f.svc.undoMove(id, ev.id);
    expect(sum(id)).toMatchObject({ status: 'ingested', appliedOn: iso(at) });
  });
  it('applied, moved on and moved to Applied again: the first day', () => {
    const id = job(); const at = later(); f.svc.setStatus(id, 'applied', 'user'); later();
    f.svc.setStatus(id, 'screening', 'user'); later(); f.svc.setStatus(id, 'applied', 'user');
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it('a confirm run on a rejected job: not the unconfirmed day', () => {
    const id = job(); applyRun(id, 'confirm', later()); later();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' as never });
    expect(sum(id)).not.toHaveProperty('appliedOn');
  });
  it('a confirm run before the real applied event: the event day, not the unconfirmed one', () => {
    const id = job(); applyRun(id, 'confirm', later()); const at = later();
    f.svc.setStatus(id, 'applied', 'user');
    expect(sum(id).appliedOn).toBe(iso(at));
  });
  it('straight from To decide to Interviewing: the day of the interview stage is not an applied day', () => {
    const id = job(); later();
    f.svc.setStatus(id, 'interviewing', 'user');
    expect(sum(id)).not.toHaveProperty('appliedOn');
  });
  it('interviewing then rejected, never Applied: none', () => {
    const id = job(); later(); f.svc.setStatus(id, 'interviewing', 'user'); later();
    f.svc.setStatus(id, 'done', 'user', { outcome: 'Rejected' as never });
    expect(sum(id)).not.toHaveProperty('appliedOn');
  });
});

describe('I8 / I9 the refresh job can really be run', () => {
  const run = (id: number) => { try { f.svc.run(id, 'research', false, { intent: 'refresh' }); return 'ok'; } catch (e) { return (e as Error).message; } };
  it('the only job with research is archived: run() would refuse it, so it is never named', () => {
    const a = job('Acme', rec('Acme')); job();
    f.svc.patch(a, { archived: true });
    expect(run(a)).toBe('Restore the job first');
    expect(f.svc.company('acme').researchJobId).toBeNull();
    expect(f.svc.company('acme').research).not.toBeNull(); // still shown
  });
  it('a failed first research on an archived job: another job is named', () => {
    const a = job(); const b = job();
    seedRun(f, { jobId: a, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'Search broke' });
    f.svc.patch(a, { archived: true });
    expect(f.svc.company('acme').researchJobId).toBe(b);
    expect(run(f.svc.company('acme').researchJobId!)).toBe('ok');
  });
  it('no research, one done and one newer archived job: the done one', () => {
    const d = job(); const a = job();
    f.svc.setStatus(d, 'done', 'user', { outcome: 'Abandoned' as never }); later();
    f.svc.setStatus(a, 'done', 'user', { outcome: 'Abandoned' as never });
    f.svc.patch(a, { archived: true });
    expect(f.svc.company('acme').researchJobId).toBe(d);
  });
});

describe('I9 errors', () => {
  it('a failed refresh keeps the old research and says so', () => {
    const a = job('Acme', rec('Acme'));
    seedRun(f, { jobId: a, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'Search broke', intent: 'refresh', startedAt: f.clock.t, finishedAt: f.clock.t });
    expect(f.svc.company('acme')).toMatchObject({ research: { name: 'Acme' }, researchJobId: a, researchError: { message: 'Search broke' } });
  });
  it('a refresh that failed before another job refreshed the research is no longer an error', () => {
    const a = job('Acme', rec('Acme'), 9 * DAY);
    seedRun(f, { jobId: a, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'Search broke', intent: 'refresh', startedAt: f.clock.t, finishedAt: f.clock.t });
    later();
    const b = job('Acme', rec('Acme'), 0);
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' as never });
    const p = f.svc.company('acme');
    expect(p.researchJobId).toBe(a);
    expect(p).not.toHaveProperty('researchError');
  });
  it('a refresh that fails on a job which then is decided: the error stays with the page', () => {
    const a = job('Acme', rec('Acme'));
    const b = job('Acme', rec('Acme'), 2 * DAY); // newest open: picked
    expect(f.svc.company('acme').researchJobId).toBe(b);
    seedRun(f, { jobId: b, kind: 'research', state: 'failed', errorKind: 'unknown', error: 'Search broke', intent: 'refresh', startedAt: f.clock.t, finishedAt: f.clock.t });
    f.svc.setStatus(b, 'done', 'user', { outcome: 'Abandoned' as never });
    expect(f.svc.company('acme')).toMatchObject({ researchJobId: a, researchError: { message: 'Search broke' } });
  });
  describe('a failure from before the job was read as this company', () => {
    const failed = (jobId: number, error: string) => seedRun(f, { jobId, kind: 'research', state: 'failed', errorKind: 'unknown', error, startedAt: f.clock.t, finishedAt: f.clock.t });
    const reread = (jobId: number) => seedRun(f, { jobId, kind: 'read', state: 'done', output: post('Acme', `Eng again ${jobId}`), startedAt: f.clock.t, finishedAt: f.clock.t });
    it('research shown: not its error', () => {
      job('Acme', rec('Acme'));
      const a = job('Globex');
      failed(a, 'Globex broke'); reread(a);
      const p = f.svc.company('acme');
      expect(p.research).toMatchObject({ name: 'Acme' });
      expect(p).not.toHaveProperty('researchError');
    });
    it('none shown: not its error, and its job is not the one picked', () => {
      const a = job('Globex');
      const b = job();
      failed(a, 'Globex broke'); reread(a);
      const p = f.svc.company('acme');
      expect(p).toMatchObject({ research: null, researchJobId: b });
      expect(p).not.toHaveProperty('researchError');
    });
    it('a failure since the read still shows, over an older-read one on a newer run', () => {
      const a = job('Globex'); job(); const c = job('Globex');
      reread(a); failed(a, 'Search broke');
      failed(c, 'Globex broke'); reread(c);
      expect(f.svc.company('acme')).toMatchObject({ researchJobId: a, researchError: { message: 'Search broke' } });
    });
  });
});

describe('the route', () => {
  let app: NestExpressApplication; let base: string;
  beforeEach(async () => {
    const mod = await Test.createTestingModule({ controllers: [CompaniesController], providers: [{ provide: JobsService, useValue: f.svc }] }).compile();
    app = mod.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/companies/`;
  });
  afterEach(() => app.close());
  const get = async (p: string) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() as Record<string, unknown> }; };
  it.each([['spaces', 'Red Cell Partners'], ['accents', 'Crédit Générale'], ['decomposed accents', 'Cre\u0301dit'], ['Japanese', '株式会社メルカリ'], ['full width', 'ＡＣＭＥ'], ['200 characters', 'a'.repeat(200)], ['Thai marks', 'บริษัท ไทย']])('%s round-trips', async (_n, name) => {
    job(name);
    const k = f.svc.list().jobs[0].companyKey!;
    expect(k).toBe(companyKey(bareName(name)));
    expect(await get(encodeURIComponent(k))).toEqual({ status: 200, body: { research: null, researchJobId: 1, refreshing: false } });
  });
  it.each([['unknown', 'nope', 404], ['encoded slash', 'a%2Fb', 404], ['prototype name', '__proto__', 404], ['blank', '%20', 404], ['not decodable', '%E0%A4%A', 400], ['case is not folded', 'ACME', 404], ['20,000 characters', 'x'.repeat(20_000), 431]])('%s', async (_n, p, status) => {
    job();
    const r = await fetch(base + p); const t = await r.text();
    expect([r.status, t.slice(0, 120)]).toEqual([status, expect.any(String)]);
  });
});
