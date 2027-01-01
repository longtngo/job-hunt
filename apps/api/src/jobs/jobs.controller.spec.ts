import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copy, JOBS_BATCH_MAX, LOOK_CAP } from '@jh/shared';
import { and, eq } from 'drizzle-orm';
import { configureApp } from '../app/configure';
import { applyRuns, duplicateAnswers, jobs, profile, ratingEvents, runs, statusEvents, jobPosts } from '../db/schema';
import { DB } from '../db/tokens';
import { ENQUEUER } from './enqueuer';
import { JobsController } from './jobs.controller';
import { CLOCK, JobsService } from './jobs.service';
import { LinksService } from './links.service';
import { makeFixture, seedRun, type Fixture } from './test-helpers';

let f: Fixture;
let app: NestExpressApplication;
let base: string;
beforeEach(async () => {
  f = await makeFixture();
  const mod = await Test.createTestingModule({
    controllers: [JobsController],
    providers: [
      JobsService,
      LinksService,
      { provide: DB, useValue: f.handle },
      { provide: ENQUEUER, useValue: { enqueue: (jobId: number, kind: string, _r?: number, intent?: string) => f.calls.push({ jobId, kind, ...(intent && { intent }) } as never), cancelJob: () => undefined, onScoreDone: () => undefined, onDupMove: () => undefined, onCarried: () => undefined, onReadClosed: () => undefined, state: () => ({}), waiting: () => undefined, progress: () => undefined } },
      { provide: CLOCK, useValue: () => f.clock.t },
    ],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app); // what main.ts runs: writes need the x-job-hunt header
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

const call = async (method: string, path: string, body?: unknown, header = true) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(header && { 'x-job-hunt': '1' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
};

describe('routes', () => {
  it('POST jobs creates, GET lists and shows detail, runs endpoint filters', async () => {
    const c = await call('POST', '/jobs', { urls: ['https://a.com/j/1'] });
    expect(c.status).toBe(201);
    const id = c.body.created[0].id;
    expect((await call('GET', '/jobs')).body.jobs).toHaveLength(1);
    expect((await call('GET', `/jobs/${id}`)).body.id).toBe(id);
    expect((await call('GET', `/jobs/${id}/runs?kind=read`)).body).toEqual([]);
    expect((await call('GET', `/jobs/${id}/runs?kind=bogus`)).status).toBe(400);
    expect((await call('GET', `/jobs/${id}/runs`)).status).toBe(400);
    expect((await call('GET', '/jobs/abc')).status).toBe(400);
    expect((await call('GET', '/jobs/999')).status).toBe(404);
  });

  it('POST jobs dryRun creates nothing; bad body is 400', async () => {
    const d = await call('POST', '/jobs', { urls: ['https://a.com/j/1'], dryRun: true });
    expect(d.body.new).toEqual(['https://a.com/j/1']);
    expect((await call('GET', '/jobs')).body.jobs).toEqual([]);
    expect((await call('POST', '/jobs', { urls: 'x' })).status).toBe(400);
    expect((await call('POST', '/jobs', {})).status).toBe(400);
  });

  it(`POST jobs takes up to ${JOBS_BATCH_MAX} links and refuses more with a 400 naming the limit`, async () => {
    const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://a.com/j/${i}`);
    expect((await call('POST', '/jobs', { urls: urls(JOBS_BATCH_MAX), dryRun: true })).status).toBe(201);
    const over = await call('POST', '/jobs', { urls: urls(JOBS_BATCH_MAX + 1) });
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body)).toContain(String(JOBS_BATCH_MAX));
    expect((await call('GET', '/jobs')).body.jobs).toHaveLength(0); // refused whole: nothing created
  });

  it('PATCH status: valid move; system/invalid statuses and outcome rules are 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    const moved = await call('PATCH', `/jobs/${id}/status`, { status: 'applied' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ status: 'applied', eventId: f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id });
    // A due follow-up cleared by the move is said in the answer (the web's message).
    await call('PATCH', `/jobs/${id}`, { followUpOn: '2000-01-01' });
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'screening' })).body).toMatchObject({ followUpCleared: true, followUpOn: null });
    await call('PATCH', `/jobs/${id}/status`, { status: 'applied', today: '2026-11-22' });
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied' })).body).toMatchObject({ eventId: null });
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'ingested' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'initialized' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'nope' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'done' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied', outcome: 'Rejected' })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'done', outcome: 'Rejected' })).status).toBe(200);
    expect((await call('GET', `/jobs/${id}`)).body).toMatchObject({ status: 'done', outcome: 'Rejected' });
    expect((await call('PATCH', '/jobs/999/status', { status: 'applied' })).status).toBe(404);
  });

  it('PATCH status with `from`: a stale view is 409 and writes nothing; a matching or missing `from` moves as before', async () => {
    const mk = async (n: number) => (await call('POST', '/jobs', { urls: [`https://a.com/j/${n}`] })).body.created[0].id as number;
    const [a, b, c, d] = [await mk(1), await mk(2), await mk(3), await mk(4)];
    f.svc.markIngested(a); f.svc.markIngested(b); f.svc.markIngested(c); f.svc.markIngested(d);
    // a: Done in another tab. b: snoozed, then resumed by a stale tab that still shows it Snoozed. c: Applied. d: matches.
    expect((await call('PATCH', `/jobs/${a}/status`, { status: 'done', outcome: 'Rejected' })).status).toBe(200);
    expect((await call('PATCH', `/jobs/${c}/status`, { status: 'applied' })).status).toBe(200);
    const snap = (id: number) => JSON.stringify([f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get(), f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all(), f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all()]);
    const [sa, sb, sc] = [snap(a), snap(b), snap(c)];
    // Done -> Applied is a legal move, so only `from` stops it.
    expect((await call('PATCH', `/jobs/${a}/status`, { status: 'applied', from: 'snoozed' })).status).toBe(409);
    // A To decide job "resumed" to Applied by a stale tab: no fresh applied signal.
    expect((await call('PATCH', `/jobs/${b}/status`, { status: 'applied', from: 'snoozed' })).status).toBe(409);
    // The same status as now, from a stale view: still 409 (the check comes before the same-status case).
    const stale = await call('PATCH', `/jobs/${c}/status`, { status: 'applied', from: 'ingested' });
    expect([stale.status, stale.body.message]).toEqual([409, 'This job has moved since you opened it.']);
    expect([snap(a), snap(b), snap(c)]).toEqual([sa, sb, sc]);
    // The other jobs still move, with `from` matching and with `from` omitted.
    expect((await call('PATCH', `/jobs/${d}/status`, { status: 'applied', from: 'ingested' })).body).toMatchObject({ status: 'applied' });
    expect((await call('PATCH', `/jobs/${b}/status`, { status: 'applied' })).body).toMatchObject({ status: 'applied' });
    expect((await call('PATCH', `/jobs/${c}/status`, { status: 'applied', from: 'applied' })).body).toMatchObject({ eventId: null });
    expect((await call('PATCH', `/jobs/${d}/status`, { status: 'applied', from: 'bogus' })).status).toBe(400);
  });

  it('PATCH job: notes and archived; unknown key 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('PATCH', `/jobs/${id}`, { notes: 'n', archived: true })).body.archived).toBe(true);
    expect((await call('PATCH', `/jobs/${id}`, { archived: 'yes' })).status).toBe(400);
    expect((await call('PATCH', '/jobs/999', { notes: 'n' })).status).toBe(404);
  });

  it('PATCH job: notes with the note they started from are refused once another is stored, unless it is the same words', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    const patch = (notes: string, notesWas?: string) => call('PATCH', `/jobs/${id}`, { notes, notesWas });
    const stored = async () => (await call('GET', `/jobs/${id}`)).body.notes;
    expect((await patch('a', '')).status).toBe(200); // none stored yet reads as ''
    expect(await patch('b', '')).toMatchObject({ status: 409, body: { message: 'This note was changed somewhere else. Yours is not saved.' } });
    expect(await stored()).toBe('a');
    expect((await patch('a', '')).status).toBe(200); // sent again after its answer was lost
    expect((await patch('b', 'a')).status).toBe(200);
    expect((await patch('c')).status).toBe(200); // no note to compare: written
    expect(await stored()).toBe('c');
  });

  it('PATCH job: follow-up date as YYYY-MM-DD (a real day) or null, reason up to 120 characters', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    const ok = await call('PATCH', `/jobs/${id}`, { followUpOn: '2024-02-29', followUpReason: 'r'.repeat(120) });
    expect([ok.status, ok.body.followUpOn, ok.body.followUpReason]).toEqual([200, '2024-02-29', 'r'.repeat(120)]);
    for (const followUpOn of ['0026-11-25', '2101-01-01', '2026-02-29', '2026-13-01', '2026-11-5', '2026-11-25T00:00:00Z', 'soon', 20261125]) {
      const r = await call('PATCH', `/jobs/${id}`, { followUpOn });
      expect([r.status, String(followUpOn)]).toEqual([400, String(followUpOn)]);
    }
    expect((await call('PATCH', `/jobs/${id}`, { followUpReason: 'r'.repeat(121) })).status).toBe(400);
    expect((await call('GET', `/jobs/${id}`)).body.followUpOn).toBe('2024-02-29');
    expect((await call('PATCH', `/jobs/${id}`, { followUpOn: null })).body).toMatchObject({ followUpOn: null, followUpReason: null });
    const r = await call('PATCH', `/jobs/${id}`, { followUpReason: 'x' });
    expect([r.status, r.body.message]).toEqual([400, 'Set a follow-up date first']);
  });

  it('PATCH job: `from` is ingested or absent', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/from'] })).body.created[0].id;
    expect((await call('PATCH', `/jobs/${id}`, { followUpOn: '2030-01-01', from: 'ingested' })).body).toMatchObject({ followUpOn: '2030-01-01' });
    const bad = await call('PATCH', `/jobs/${id}`, { followUpOn: '2031-01-01', from: 'done' });
    expect([bad.status, (await call('GET', `/jobs/${id}`)).body.followUpOn]).toEqual([400, '2030-01-01']);
  });

  it('PATCH status: today (the browser\'s date) sets the Applied default; a bad today is 400 and moves nothing', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied', today: '2026-02-30' })).status).toBe(400);
    expect((await call('GET', `/jobs/${id}`)).body).toMatchObject({ status: 'initialized', followUpOn: null });
    const r = await call('PATCH', `/jobs/${id}/status`, { status: 'applied', today: '2026-12-29' });
    expect(r.body).toMatchObject({ status: 'applied', followUpOn: '2027-01-05', followUpReason: 'No reply yet?' });
  });

  it('POST run enqueues; round and unknown kinds and unknown jobs are refused', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    f.calls.length = 0;
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'score' })).status).toBe(202);
    expect(f.calls).toEqual([{ jobId: id, kind: 'score' }]);
    // Retry of a failed quick check (an interrupted one) posts its own kind.
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'screen' })).status).toBe(202);
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'match' })).status).toBe(202); // Check again
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'round' })).status).toBe(400);
    expect((await call('POST', '/jobs/999/run', { kind: 'read' })).status).toBe(404);
    expect(f.calls).toHaveLength(3);
  });

  it('POST run takes fromLink for a read only as a boolean, and clears the pasted text', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('POST', `/jobs/${id}/source`, { text: 'pasted' })).status).toBe(201);
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'read', fromLink: 'yes' })).status).toBe(400);
    expect(f.handle.sqlite.prepare('SELECT source_text AS t FROM jobs WHERE id = ?').get(id)).toEqual({ t: 'pasted' });
    expect((await call('POST', `/jobs/${id}/run`, { kind: 'read', fromLink: true })).status).toBe(202);
    expect(f.handle.sqlite.prepare('SELECT source_text AS t FROM jobs WHERE id = ?').get(id)).toEqual({ t: null });
  });

  it('POST run: intent and client are research only, one at a time; client is trimmed, 1-120 characters, and not all generic', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    f.calls.length = 0;
    const run = (body: object) => call('POST', `/jobs/${id}/run`, { kind: 'research', ...body });
    for (const bad of [
      { kind: 'score', intent: 'refresh' }, { kind: 'read', client: 'Stripe' }, { intent: 'refresh', client: 'Stripe' }, { intent: 'search' },
      { client: '   ' }, { client: 'x'.repeat(121) }, { client: 7 },
    ]) expect([bad, (await run(bad)).status]).toEqual([bad, 400]);
    const generic = await run({ client: ' Confidential ' });
    expect([generic.status, generic.body.message]).toEqual([400, "That is a placeholder, not a company name. Type the employer's name."]);
    expect(f.calls).toEqual([]);
    expect((await run({ intent: 'refresh' })).status).toBe(202);
    expect((await run({ intent: 'stale' })).status).toBe(202); // the guard refuses (nothing researched): 202, nothing written
    expect((await run({ client: ` ${'y'.repeat(120)} ` })).status).toBe(202);
    expect(f.handle.sqlite.prepare('SELECT client_override AS c FROM jobs WHERE id = ?').get(id)).toEqual({ c: 'y'.repeat(120) });
    expect(f.calls).toEqual([{ jobId: id, kind: 'research', intent: 'refresh' }, { jobId: id, kind: 'research' }]);
  });

  it('POST run: a typed client has each run of whitespace collapsed to one space and is trimmed before the length check and storage', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    f.calls.length = 0;
    const run = (client: string) => call('POST', `/jobs/${id}/run`, { kind: 'research', client });
    const stored = () => (f.handle.sqlite.prepare('SELECT client_override AS c FROM jobs WHERE id = ?').get(id) as { c: string | null }).c;
    expect((await run('  Acme \n\t Corp  ')).status).toBe(202);
    expect(stored()).toBe('Acme Corp');
    for (const bad of [' \n\t ', `${'a'.repeat(60)} ${'b'.repeat(60)}`]) expect([bad.length, (await run(bad)).status]).toEqual([bad.length, 400]);
    const spaced = `${'a'.repeat(60)}${' '.repeat(30)}${'b'.repeat(59)}`; // 149 sent, 120 after collapsing
    expect((await run(spaced)).status).toBe(202);
    expect(stored()).toBe(`${'a'.repeat(60)} ${'b'.repeat(59)}`);
    expect(f.calls).toEqual([{ jobId: id, kind: 'research' }, { jobId: id, kind: 'research' }]);
  });

  it('POST not-duplicate: clears the flag and carries on; an unflagged or unknown job is refused', async () => {
    const [a, b] = (await call('POST', '/jobs', { urls: ['https://a.com/j/1', 'https://b.com/j/2'] })).body.created.map((c: { id: number }) => c.id);
    const post = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
    for (const jobId of [a, b]) seedRun(f, { jobId, kind: 'read', state: 'done', output: post });
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
    expect((await call('GET', `/jobs/${b}`)).body.duplicateOf).toEqual({ id: a, company: 'Acme', companySource: 'post', via: [], url: 'https://a.com/j/1', status: 'initialized', archived: false, title: 'Eng', history: expect.any(Array) });
    f.calls.length = 0;
    expect((await call('POST', `/jobs/${b}/not-duplicate`)).status).toBe(202);
    expect(f.calls).toEqual([{ jobId: b, kind: 'screen' }]);
    expect((await call('GET', `/jobs/${b}`)).body.duplicateOf).toBeNull();
    expect((await call('POST', `/jobs/${b}/not-duplicate`)).status).toBe(400);
    expect((await call('POST', '/jobs/999/not-duplicate')).status).toBe(404);
  });

  it('the answer routes on a waiting copy: named looks, the old bodies, 400 for a malformed one, 409 for a list that changed', async () => {
    const [a, b, c] = (await call('POST', '/jobs', { urls: ['https://a.com/j/1', 'https://b.com/j/2', 'https://c.com/j/3'] })).body.created.map((x: { id: number }) => x.id);
    const post = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
    for (const jobId of [a, b, c]) seedRun(f, { jobId, kind: 'read', state: 'done', output: post });
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, c)).run();
    const changed = { status: 409, body: { statusCode: 409, message: copy.copies.listChanged, error: 'Conflict' } };
    expect(await call('POST', `/jobs/${c}/not-duplicate`, { others: [999] })).toEqual(changed);
    expect(await call('POST', `/jobs/${c}/same`, { other: b })).toEqual(changed);
    for (const body of [{ others: [] }, { others: 'x' }, { others: Array.from({ length: 101 }, (_, i) => i + 1) }, { other: a }]) {
      expect((await call('POST', `/jobs/${c}/not-duplicate`, body)).status).toBe(400);
    }
    expect((await call('POST', `/jobs/${c}/same`, { others: [a] })).status).toBe(400);
    expect((await call('POST', `/jobs/${c}/not-duplicate/undo`, {})).status).toBe(400);
    expect((await call('POST', `/jobs/${c}/not-duplicate`)).status).toBe(202);
    expect((await call('POST', `/jobs/${c}/not-duplicate/undo`, { other: a })).status).toBe(202);
    expect((await call('POST', `/jobs/${c}/not-duplicate`, { others: [a] })).status).toBe(202);
    expect((await call('POST', `/jobs/${c}/not-duplicate/undo`, { others: [a] })).status).toBe(202);
    expect(await call('POST', `/jobs/${c}/same`, { other: a })).toMatchObject({ status: 201, body: { into: { id: a } } });
  });

  it('POST source: text ok; both/neither/missing pdf are 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('POST', `/jobs/${id}/source`, { text: 'pasted' })).status).toBe(201);
    expect((await call('POST', `/jobs/${id}/source`, {})).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/source`, { text: 'a', pdfPath: '/x' })).status).toBe(400);
    const real = join(__dirname, '../test/fixtures/job.pdf');
    expect((await call('POST', `/jobs/${id}/source`, { text: 'a', pdfPath: real })).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/source`, { pdfPath: real })).status).toBe(201);
    const r = await call('POST', `/jobs/${id}/source`, { pdfPath: '/definitely/missing.pdf' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("Couldn't read a PDF at that path: /definitely/missing.pdf");
  });
  it('POST jobs/viewed marks; a bad body is 400', async () => {
    const id = f.svc.create(['https://a.com/1'], false).created[0].id;
    const bad: unknown[] = [{ ids: [] }, { ids: [0] }, { ids: [1.5] }, { ids: '1' }, { ids: [1], x: 1 }, { ids: Array.from({ length: 10_001 }, (_, i) => i + 1) }];
    for (const body of bad) expect((await call('POST', '/jobs/viewed', body)).status).toBe(400);
    expect(f.svc.list().jobs[0].isNew).toBe(true);
    const ok = await call('POST', '/jobs/viewed', { ids: [id] });
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ marked: 1 });
  });
  it('POST jobs/wake-seen marks; a bad body is 400', async () => {
    const id = f.svc.create(['https://a.com/1'], false).created[0].id;
    for (const body of [{ ids: 'x' }, { ids: [] }, { ids: [1], x: 1 }]) expect((await call('POST', '/jobs/wake-seen', body)).status).toBe(400);
    expect(await call('POST', '/jobs/wake-seen', { ids: [id] })).toEqual({ status: 201, body: { marked: 1 } });
  });
  it('Mark all viewed of 1001 or 10,000 shown jobs is one request', async () => {
    const ids = f.svc.create(Array.from({ length: 1001 }, (_, i) => `https://a.com/v/${i}`), false).created.map((c) => c.id);
    expect(await call('POST', '/jobs/viewed', { ids })).toEqual({ status: 201, body: { marked: 1001 } });
    expect(await call('POST', '/jobs/viewed', { ids: Array.from({ length: 10_000 }, (_, i) => Number.MAX_SAFE_INTEGER - i) })).toEqual({ status: 201, body: { marked: 0 } });
  });

  it('POST auto-dismiss: moves and counts; off 400; stale line 409; bad body 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score: 1, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    const off = await call('POST', '/jobs/auto-dismiss', { below: 5 }); // off by default
    expect([off.status, off.body.message]).toEqual([400, 'Auto-dismiss is off']);
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    for (const below of [0, 11, 5.5, '5', null]) expect((await call('POST', '/jobs/auto-dismiss', { below })).status).toBe(400);
    expect((await call('POST', '/jobs/auto-dismiss', {})).status).toBe(400);
    expect((await call('POST', '/jobs/auto-dismiss', { below: 5, x: 1 })).status).toBe(400);
    const stale = await call('POST', '/jobs/auto-dismiss', { below: 6 });
    expect([stale.status, stale.body.message]).toEqual([409, 'the line changed']);
    const ok = await call('POST', '/jobs/auto-dismiss', { below: 5 });
    expect([ok.status, ok.body]).toEqual([201, { moved: 1 }]);
    expect((await call('GET', `/jobs/${id}`)).body).toMatchObject({ status: 'done', outcome: 'Abandoned' });
  });
});

describe('POST /jobs/manual', () => {
  const ok = { company: 'Linear', title: 'Engineer' };
  it('saves and returns 201 with the id, flagged byHand', async () => {
    const r = await call('POST', '/jobs/manual', { ...ok, company: ' Linear ' });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ created: { id: expect.any(Number) } });
    expect(f.calls).toEqual([]);
    const j = (await call('GET', '/jobs')).body.jobs[0];
    expect(j).toMatchObject({ company: 'Linear', byHand: true });
  });
  it('a duplicate is 201 with the other job', async () => {
    await call('POST', '/jobs/manual', ok);
    const r = await call('POST', '/jobs/manual', ok);
    expect(r).toMatchObject({ status: 201, body: { duplicate: { company: 'Linear' }, sameLink: false } });
  });
  // each refusal says in plain words what to fix, never zod's text.
  it.each([
    ['an unknown key', { ...ok, extra: 1 }, copy.manualInvalid.other],
    ['a body that is not an object', [1], copy.manualInvalid.other],
    ['a whitespace-only company', { ...ok, company: '  \n ' }, copy.manualInvalid.company],
    ['a 201-char company', { ...ok, company: 'x'.repeat(201) }, copy.manualInvalid.company],
    ['a number for a company', { ...ok, company: 5 }, copy.manualInvalid.company],
    ['a 201-char title', { ...ok, title: 'x'.repeat(201) }, copy.manualInvalid.title],
    ['a missing title', { company: 'Linear' }, copy.manualInvalid.title],
    ['a whitespace-only title', { ...ok, title: '  ' }, copy.manualInvalid.title],
    ['a 2,001-char link', { ...ok, url: `https://a.com/${'x'.repeat(2000)}` }, copy.manualInvalid.url],
    ['a 201-char location', { ...ok, location: 'x'.repeat(201) }, copy.manualInvalid.location],
    ['a 501-char salary', { ...ok, salary: 'x'.repeat(501) }, copy.manualInvalid.salary],
    ['a 50,001-char description', { ...ok, description: 'x'.repeat(50_001) }, copy.manualInvalid.description],
    ['a 50,001-char notes', { ...ok, notes: 'x'.repeat(50_001) }, copy.manualInvalid.notes],
    ['a bad workMode', { ...ok, workMode: 'Moon' }, copy.manualInvalid.workMode],
    ['a non-boolean anyway', { ...ok, anyway: 'yes' }, copy.manualInvalid.other],
  ])('rejects %s with 400 and its plain message', async (_n, body, message) => {
    expect(await call('POST', '/jobs/manual', body)).toMatchObject({ status: 400, body: { message } });
    expect((await call('GET', '/jobs')).body.jobs).toEqual([]);
  });
  it('accepts 50,000-char notes', async () => {
    expect((await call('POST', '/jobs/manual', { ...ok, notes: 'x'.repeat(50_000) })).status).toBe(201);
  });
  it('accepts a 200-char company and title', async () => {
    expect((await call('POST', '/jobs/manual', { company: 'x'.repeat(200), title: 'y'.repeat(200) })).status).toBe(201);
  });
  it('a bad link is 400 Not a job link', async () => {
    expect(await call('POST', '/jobs/manual', { ...ok, url: 'nope' })).toMatchObject({ status: 400, body: { message: 'Not a job link' } });
  });
});

describe('PUT /jobs/:id/scores', () => {
  it('takes whole numbers 0-10 or null for the six keys; anything else is 400 and writes nothing (I6)', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    // `overall` is computed, never set: refused like any unknown key, a null or a note beside it included.
    for (const bad of [{ pay: 7.5 }, { pay: 11 }, { pay: -1 }, { pay: '7' }, { foo: 1 }, {}, { pay: 7, foo: 1 }, { overall: 7 }, { overall: null }, { pay: 7, overall: 7 }])
      expect((await call('PUT', `/jobs/${id}/scores`, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(f.handle.db.select().from(ratingEvents).all()).toEqual([]);
    const ok = await call('PUT', `/jobs/${id}/scores`, { pay: 7 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id, yourScores: { pay: 7 }, score: 7, ratedByYou: 1 });
    expect((await call('PUT', `/jobs/${id}/scores`, { pay: null })).body.yourScores).toEqual({});
    expect((await call('PUT', '/jobs/999/scores', { pay: 7 })).status).toBe(404);
  });

  it('rates bonus_equity: 0-10 or null is stored under that criterion; out of range or camelCase is 400 and writes nothing (I6)', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    for (const bad of [{ bonus_equity: 11 }, { bonus_equity: -1 }, { bonusEquity: 5 }])
      expect((await call('PUT', `/jobs/${id}/scores`, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(f.handle.db.select().from(ratingEvents).all()).toEqual([]);
    const ok = await call('PUT', `/jobs/${id}/scores`, { bonus_equity: 8 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id, yourScores: { bonus_equity: 8 }, ratedByYou: 1 });
    expect(f.handle.db.select().from(ratingEvents).all().map((r) => [r.criterion, r.value])).toEqual([['bonus_equity', 8]]);
    const cleared = await call('PUT', `/jobs/${id}/scores`, { bonus_equity: null, pay: 4 });
    expect(cleared.status).toBe(200);
    expect(cleared.body.yourScores).toEqual({ pay: 4 });
  });

  it('takes an optional source (back | undo) that is stored on the rows and is never a criterion', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect(await call('PUT', `/jobs/${id}/scores`, { source: 'back' })).toMatchObject({ status: 400, body: { message: 'Give at least one score' } });
    expect((await call('PUT', `/jobs/${id}/scores`, { pay: 5, source: 'evil' })).status).toBe(400);
    expect(f.handle.db.select().from(ratingEvents).all()).toEqual([]);
    expect((await call('PUT', `/jobs/${id}/scores`, { pay: 6 })).status).toBe(200);
    expect((await call('PUT', `/jobs/${id}/scores`, { pay: null, skills: null, source: 'back' })).status).toBe(200);
    expect((await call('PUT', `/jobs/${id}/scores`, { pay: 4, source: 'undo' })).status).toBe(200);
    const rows = f.handle.db.select().from(ratingEvents).all();
    expect(rows.map((r) => [r.criterion, r.value, r.source])).toEqual([['pay', 6, null], ['pay', null, 'back'], ['pay', 4, 'undo']]);
    expect(rows.some((r) => r.criterion === 'source')).toBe(false);
  });

  it('takes a note per criterion beside the scores, and refuses one that is not a criterion or a body with neither', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    const notes = () => f.handle.db.select().from(ratingEvents).all().filter((r) => r.kind === 'note').map((r) => [r.criterion, r.note, r.value]);
    expect((await call('PUT', `/jobs/${id}/scores`, { pay: 7, note: { pay: 'worth it', culture: null } })).status).toBe(200);
    const hostile = 'a $b | c [d] * e -f\nsecond line';
    expect((await call('PUT', `/jobs/${id}/scores`, { note: { skills: hostile }, source: 'undo' })).status).toBe(200);
    expect(notes()).toEqual([['pay', 'worth it', null], ['culture', null, null], ['skills', hostile, null]]);
    expect(await call('PUT', `/jobs/${id}/scores`, { note: { growth: 'x' } })).toMatchObject({ status: 400, body: { message: 'note: Unrecognized key: "growth"' } });
    expect(await call('PUT', `/jobs/${id}/scores`, { note: {} })).toMatchObject({ status: 400, body: { message: 'Give at least one score' } });
    expect(notes()).toHaveLength(3); // both refusals wrote nothing
  });
});

describe('PUT /jobs/:id/adjust', () => {
  it('sets the flag, asks for a score and returns the detail; refuses a bad body and a missing job', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    f.calls.length = 0;
    for (const bad of [{}, { adjust: 'no' }, { adjust: null }, { adjust: false, x: 1 }]) {
      expect((await call('PUT', `/jobs/${id}/adjust`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(f.calls).toEqual([]);
    const r = await call('PUT', `/jobs/${id}/adjust`, { adjust: false });
    expect(r).toMatchObject({ status: 200, body: { id, learning: null } });
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.noAdjust).toBe(true);
    expect(f.calls).toEqual([{ jobId: id, kind: 'score' }]);
    expect((await call('PUT', `/jobs/${id}/adjust`, { adjust: true })).status).toBe(200);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.noAdjust).toBe(false);
    expect((await call('PUT', '/jobs/999/adjust', { adjust: false })).status).toBe(404);
  });
});

describe('Rejected automatically: OK, move back and their Undos', () => {
  const dismissed = (url: string) => {
    const id = f.svc.create([url], false).created[0].id;
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    f.svc.markIngested(id);
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score: 3, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    f.svc.dismissBelowLine(5);
    const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
    return { jobId: id, eventId };
  };
  const signals = () => f.handle.db.select().from(ratingEvents).all().map((r) => r.kind);

  it('a moved copy is listed in GET /jobs; OK with same:true answers it, writes no rating, and a second OK is 409', async () => {
    const [orig, id] = f.svc.create(['https://o.com/j/1', 'https://a.com/j/1'], false).created.map((c) => c.id);
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 91 }) }).returning().get();
    f.handle.db.update(jobs).set({ duplicateOf: orig }).where(eq(jobs.id, id)).run(); // the flag a move always leaves
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
    expect((await call('GET', '/jobs')).body.folded).toEqual([expect.objectContaining({ jobId: id, eventId, into: expect.objectContaining({ id: orig }), confidence: 91, waiting: true })]);
    expect(await call('POST', '/jobs/rejected/ok', { items: [{ jobId: id, eventId, same: true }] })).toEqual({ status: 201, body: { cleared: 1 } });
    expect(f.handle.db.select().from(duplicateAnswers).all()).toEqual([expect.objectContaining({ jobId: id, runId: run.id, same: true })]);
    expect(signals()).toEqual([]);
    expect((await call('GET', '/jobs')).body.folded).toEqual([expect.objectContaining({ jobId: id, waiting: false })]);
    expect((await call('POST', '/jobs/rejected/ok', { items: [{ jobId: id, eventId }] })).status).toBe(409);
    expect((await call('POST', `/jobs/${id}/move-back`, { eventId })).status).toBe(400);
  });

  it("today's not-duplicate and apply-again{on:true} on a moved copy answer it and return an empty 202", async () => {
    const orig = f.svc.create(['https://o.com/j/1'], false).created[0].id;
    for (const [n, path, body, same] of [[1, 'not-duplicate', undefined, false], [2, 'apply-again', { on: true }, true]] as const) {
      const id = f.svc.create([`https://a.com/j/${n}`], false).created[0].id;
      const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 91 }) }).returning().get();
      f.handle.db.update(jobs).set({ duplicateOf: orig }).where(eq(jobs.id, id)).run();
      f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
      const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
      expect(await call('POST', `/jobs/${id}/${path}`, body)).toEqual({ status: 202, body: undefined });
      expect(f.handle.db.select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, id)).all().map((a) => a.same)).toEqual([same]);
    }
  });

  it.each(['waiting', 'moved'])('a %s copy with more open looks than the cap (a held flag, Undos): every id is taken, 101 are not', async (kind) => {
    const [flag, id, ...near] = f.svc.create(Array.from({ length: LOOK_CAP + 3 }, (_, i) => `https://o${i}.com/j/1`), false).created.map((c) => c.id);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } });
    const looks = near.map((other) => ({ id: other, exact: true, via: 'title', verdict: 'same', confidence: 91 }));
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: flag, checked: near, failed: false, looks }) }).returning().get();
    f.handle.db.update(jobs).set({ duplicateOf: flag }).where(eq(jobs.id, id)).run();
    const others = [...near, flag];
    const tooMany = Array.from({ length: 101 }, (_, i) => others[i] ?? 1000 + i);
    const moved = kind === 'moved';
    if (moved) f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
    const path = moved ? 'duplicate-answer' : 'not-duplicate';
    const answer = (ids: number[]) => call('POST', `/jobs/${id}/${path}`, moved ? { same: false, eventId, others: ids } : { others: ids });
    const undo = (ids: number[]) => call('POST', `/jobs/${id}/${path}/undo`, moved ? { eventId, others: ids } : { others: ids });
    expect(others).toHaveLength(14);
    expect((await answer(tooMany)).status).toBe(400);
    const answered = await answer(others);
    expect(answered.status).toBe(202);
    expect(new Set(answered.body.others)).toEqual(new Set(others)); // what was applied: the Undo names these
    expect(f.handle.db.select().from(duplicateAnswers).where(eq(duplicateAnswers.jobId, id)).all()).toHaveLength(14);
    expect((await undo(tooMany)).status).toBe(400);
    expect((await undo(others)).status).toBe(202);
  });

  it('POST unfold and its undo on a folded copy: 200 each, a bad body is 400', async () => {
    const [orig, id] = f.svc.create(['https://o.com/j/1', 'https://a.com/j/1'], false).created.map((c) => c.id);
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 91 }) }).returning().get();
    f.handle.db.update(jobs).set({ duplicateOf: orig }).where(eq(jobs.id, id)).run();
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    const unfolded = await call('POST', `/jobs/${id}/unfold`);
    expect(unfolded).toEqual({ status: 200, body: { eventId: expect.any(Number) } });
    for (const body of [{}, { eventId: 0 }, { ...unfolded.body, x: 1 }]) expect((await call('POST', `/jobs/${id}/unfold/undo`, body)).status).toBe(400);
    expect(await call('POST', `/jobs/${id}/unfold/undo`, unfolded.body)).toEqual({ status: 200, body: {} });
    expect((await call('GET', '/jobs')).body.folded).toEqual([expect.objectContaining({ jobId: id })]);
  });

  it('POST duplicate-answer and its undo on a moved copy: 202 each, a stale event is 409, bad bodies are 400 and write nothing', async () => {
    const [orig, id] = f.svc.create(['https://o.com/j/1', 'https://a.com/j/1'], false).created.map((c) => c.id);
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: orig, checked: [orig], failed: false, confidence: 91 }) }).returning().get();
    f.handle.db.update(jobs).set({ duplicateOf: orig }).where(eq(jobs.id, id)).run();
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } }); // a step left after the answer: the chain does not finish at once
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
    const answers = () => f.handle.db.select().from(duplicateAnswers).all().map((a) => a.same);
    for (const body of [{ same: 'yes', eventId }, { same: true }, { eventId }, { same: true, eventId: 0 }, { same: true, eventId, x: 1 }]) {
      expect((await call('POST', `/jobs/${id}/duplicate-answer`, body)).status).toBe(400);
    }
    expect((await call('POST', `/jobs/${id}/duplicate-answer`, { same: false, eventId: eventId - 1 })).status).toBe(409);
    expect(answers()).toEqual([]);
    expect((await call('POST', `/jobs/${id}/duplicate-answer`, { same: false, eventId })).status).toBe(202);
    expect(answers()).toEqual([false]);
    expect((await call('POST', `/jobs/${id}/duplicate-answer/undo`, { eventId, x: 1 })).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/duplicate-answer/undo`, {})).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/duplicate-answer/undo`, { eventId: eventId - 1 })).status).toBe(400); // another event: moved on
    expect(answers()).toEqual([false]);
    expect((await call('POST', `/jobs/${id}/duplicate-answer/undo`, { eventId })).status).toBe(202);
    expect([answers(), f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.status]).toEqual([[], 'done']);
    expect((await call('POST', `/jobs/${id}/duplicate-answer/undo`, { eventId })).status).toBe(400);
    expect((await call('POST', '/jobs/999/duplicate-answer', { same: true, eventId })).status).toBe(409);
  });

  it('per look on a moved copy: 409 for a look not open or several for a bodyless tab, 400 for others with same, the old undo body still works', async () => {
    const [a, b, id] = f.svc.create(['https://o.com/j/1', 'https://p.com/j/1', 'https://a.com/j/1'], false).created.map((c) => c.id);
    const looks = [a, b].map((other) => ({ id: other, exact: true, via: 'title', verdict: 'same', confidence: 91 }));
    const run = f.handle.db.insert(runs).values({ jobId: id, kind: 'match', state: 'done', createdAt: new Date(), outputJson: JSON.stringify({ copyOf: a, checked: [a, b], failed: false, confidence: 91, looks }) }).returning().get();
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, id)).run();
    f.svc.setStatus(id, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: run.id });
    const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
    const answer = (body: object) => call('POST', `/jobs/${id}/duplicate-answer`, body);
    const undo = (body: object) => call('POST', `/jobs/${id}/duplicate-answer/undo`, { eventId, ...body });
    const ok = (item: object) => call('POST', '/jobs/rejected/ok', { items: [{ jobId: id, eventId, ...item }] });
    const changed = { status: 409, body: { statusCode: 409, message: copy.copies.listChanged, error: 'Conflict' } };
    expect(await answer({ same: false, eventId, others: [999] })).toEqual(changed);
    expect(await answer({ same: false, eventId })).toEqual(changed);
    expect((await answer({ same: true, eventId, others: [a] })).status).toBe(400);
    for (const others of [[], Array.from({ length: 101 }, (_, i) => i + 1), [0]]) expect((await answer({ same: false, eventId, others })).status).toBe(400);
    expect((await ok({ same: true, other: 0 })).status).toBe(400);
    expect(await ok({ same: true, other: 999 })).toEqual(changed);
    expect(f.handle.db.select().from(duplicateAnswers).all()).toEqual([]);
    expect((await answer({ same: false, eventId, others: [a] })).status).toBe(202);
    for (const body of [{ others: [a], other: a }, { others: [] }, { other: 0 }, { others: Array.from({ length: 101 }, (_, i) => i + 1) }]) expect((await undo(body)).status).toBe(400);
    expect((await undo({ other: a })).status).toBe(202);
    expect((await answer({ same: false, eventId, others: [b] })).status).toBe(202);
    expect((await undo({ others: [b] })).status).toBe(202);
    expect(f.handle.db.select().from(duplicateAnswers).all()).toEqual([]);
    // a look named on a plain OK is refused by the schema: the service would move the flag to it and record an OK about it
    expect((await ok({ other: b })).status).toBe(400);
    expect(f.handle.db.select().from(duplicateAnswers).all()).toEqual([]);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.duplicateOf).toBe(a);
    expect((await ok({ same: true, other: b })).status).toBe(201);
    expect(f.handle.db.select().from(duplicateAnswers).all()).toEqual([expect.objectContaining({ otherId: b, same: true })]);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.duplicateOf).toBe(b);
    // a look picked on an item that is no moved copy is a client mistake
    const low = dismissed('https://low.com/j/1');
    expect(await call('POST', '/jobs/rejected/ok', { items: [{ ...low, same: true, other: a }] })).toMatchObject({ status: 400, body: { message: 'Only a moved copy can be answered the same job.' } });
    expect(signals()).toEqual([]);
  });

  it('OK then its Undo; a second OK is 409', async () => {
    const item = dismissed('https://a.com/j/1');
    expect(await call('POST', '/jobs/rejected/ok', { items: [item] })).toEqual({ status: 201, body: { cleared: 1 } });
    expect(await call('POST', '/jobs/rejected/ok', { items: [item] })).toMatchObject({ status: 409, body: { message: 'That job is no longer in Filtered.' } });
    expect(await call('POST', '/jobs/rejected/ok/undo', { items: [item] })).toEqual({ status: 201, body: { restored: 1 } });
    expect(await call('POST', '/jobs/rejected/ok/undo', { items: [item] })).toMatchObject({ status: 400, body: { message: 'Too late to undo that.' } });
  });

  it('move back with scores returns the detail; the 409 names the line; its Undo returns the Done detail', async () => {
    const { jobId, eventId } = dismissed('https://a.com/j/1');
    expect(await call('POST', `/jobs/${jobId}/move-back`, { eventId, scores: { pay: 4, skills: 5 } }))
      .toMatchObject({ status: 409, body: { message: 'Your scores keep it below your line of 5.' } });
    expect(await call('POST', `/jobs/${jobId}/move-back`, { eventId, scores: { pay: 10, skills: 9 } }))
      .toMatchObject({ status: 201, body: { id: jobId, status: 'ingested', movedBack: true, yourScores: { pay: 10, skills: 9 } } });
    expect(await call('POST', `/jobs/${jobId}/move-back/undo`)).toMatchObject({ status: 201, body: { id: jobId, status: 'done', outcome: 'Abandoned' } });
    expect(await call('POST', `/jobs/${jobId}/move-back/undo`)).toMatchObject({ status: 400, body: { message: 'Nothing to undo.' } });
    // The move back answers with its event id, which the Undo names.
    const again = await call('POST', `/jobs/${jobId}/move-back`, { eventId, scores: { pay: 10, skills: 9 } });
    expect(again).toMatchObject({ status: 201, body: { eventId: expect.any(Number) } });
    expect((await call('POST', `/jobs/${jobId}/move-back/undo`, { eventId })).status).toBe(400); // the dismissal's id is not the move's
    expect((await call('POST', `/jobs/${jobId}/move-back/undo`, { eventId: again.body.eventId })).status).toBe(201);
    expect((await call('POST', '/jobs/999/move-back', { eventId })).status).toBe(404);
  });

  it('move back carries a note with its scores, and the line refusing them discards both', async () => {
    const { jobId, eventId } = dismissed('https://a.com/j/1');
    expect(await call('POST', `/jobs/${jobId}/move-back`, { eventId, scores: { pay: 1, note: { pay: 'worth it anyway' } } }))
      .toMatchObject({ status: 409, body: { message: 'Your scores keep it below your line of 5.' } });
    expect(f.handle.db.select().from(ratingEvents).all()).toHaveLength(0); // the score row and the note row both rolled back
    expect(await call('POST', `/jobs/${jobId}/move-back`, { eventId, scores: { pay: 10, note: { pay: 'worth it' } } }))
      .toMatchObject({ status: 201, body: { id: jobId, status: 'ingested', yourScores: { pay: 10 } } });
    expect(f.handle.db.select().from(ratingEvents).all().filter((r) => r.kind === 'note').map((r) => [r.criterion, r.note])).toEqual([['pay', 'worth it']]);
  });

  it.each([
    ['no items', {}],
    ['empty items', { items: [] }],
    ['an extra key', { items: [{ jobId: 1, eventId: 1 }], x: 1 }],
    ['an extra item key', { items: [{ jobId: 1, eventId: 1, x: 1 }] }],
    ['eventId 0', { items: [{ jobId: 1, eventId: 0 }] }],
    ['jobId 0', { items: [{ jobId: 0, eventId: 1 }] }],
    ['a fractional eventId', { items: [{ jobId: 1, eventId: 1.5 }] }],
    ['a string eventId', { items: [{ jobId: 1, eventId: '1' }] }],
    ['same: false', { items: [{ jobId: 1, eventId: 1, same: false }] }],
    ['same: "yes"', { items: [{ jobId: 1, eventId: 1, same: 'yes' }] }],
    ['10,001 items', { items: Array.from({ length: 10_001 }, () => ({ jobId: 1, eventId: 1 })) }],
  ])('OK and OK Undo: %s is a validation 400 and writes nothing', async (_n, body) => {
    dismissed('https://a.com/j/1'); // job 1, so a body that got past validation would be a 409 (OK) or "Too late" (Undo)
    expect((await call('POST', '/jobs/rejected/ok', body)).status).toBe(400);
    const undo = await call('POST', '/jobs/rejected/ok/undo', body);
    expect([undo.status, undo.body.message === 'Too late to undo that.']).toEqual([400, false]);
    expect(signals()).toEqual([]);
  });

  it('Undo refuses same:true as a validation 400 (only OK takes it); OK refuses it on a Low score item', async () => {
    const item = dismissed('https://a.com/j/1');
    await call('POST', '/jobs/rejected/ok', { items: [item] });
    const undo = await call('POST', '/jobs/rejected/ok/undo', { items: [{ ...item, same: true }] });
    expect([undo.status, undo.body.message === 'Too late to undo that.']).toEqual([400, false]);
    expect(signals()).toEqual(['ok']);
    const other = dismissed('https://b.com/j/1');
    expect(await call('POST', '/jobs/rejected/ok', { items: [{ ...other, same: true }] })).toMatchObject({ status: 400, body: { message: 'Only a moved copy can be answered the same job.' } });
    expect(signals()).toEqual(['ok']);
  });

  it('10,000 items with the largest ids pass validation and the body limit (the repeated item is then a 409, not a 400)', async () => {
    const item = dismissed('https://a.com/j/1');
    const big = { jobId: Number.MAX_SAFE_INTEGER, eventId: Number.MAX_SAFE_INTEGER };
    expect((await call('POST', '/jobs/rejected/ok', { items: [item, ...Array.from({ length: 9_999 }, () => big)] })).status).toBe(404);
    expect((await call('POST', '/jobs/rejected/ok', { items: Array.from({ length: 10_000 }, () => item) })).status).toBe(409);
    expect(signals()).toEqual([]);
  });

  it('OK all of 1001 listed jobs is one request: every one cleared, and its Undo restores them all', async () => {
    const urls = Array.from({ length: 1001 }, (_, i) => `https://a.com/m/${i}`);
    const ids = f.svc.create(urls, false).created.map((c) => c.id);
    f.handle.db.update(profile).set({ autoDismissOn: true, autoDismissBelow: 5 }).run();
    for (const id of ids) {
      f.svc.markIngested(id);
      seedRun(f, { jobId: id, kind: 'score', state: 'done', output: { score: 3, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] } });
    }
    f.svc.dismissBelowLine(5);
    const items = f.svc.list().rejected.map(({ jobId, eventId }) => ({ jobId, eventId }));
    expect(items).toHaveLength(1001);
    expect(await call('POST', '/jobs/rejected/ok', { items })).toEqual({ status: 201, body: { cleared: 1001 } });
    expect(f.svc.list().rejected).toEqual([]);
    expect(await call('POST', '/jobs/rejected/ok/undo', { items })).toEqual({ status: 201, body: { restored: 1001 } });
    expect(f.svc.list().rejected).toHaveLength(1001);
  }, 60_000);

  it('OK on an unknown job is 404; a repeated item in an Undo is undone once; a body on move-back Undo is 400', async () => {
    const item = dismissed('https://a.com/j/1');
    expect(await call('POST', '/jobs/rejected/ok', { items: [item, { jobId: 999, eventId: item.eventId }] })).toMatchObject({ status: 404 });
    expect(signals()).toEqual([]);
    await call('POST', '/jobs/rejected/ok', { items: [item] });
    expect(await call('POST', '/jobs/rejected/ok/undo', { items: [item, item] })).toEqual({ status: 201, body: { restored: 1 } });
    expect(signals()).toEqual([]);
    await call('POST', `/jobs/${item.jobId}/move-back`, { eventId: item.eventId });
    for (const body of [{ eventId: item.eventId }, { x: 1 }, [1]]) {
      expect((await call('POST', `/jobs/${item.jobId}/move-back/undo`, body)).status).toBe(400);
    }
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, item.jobId)).get()!.status).toBe('ingested');
    expect((await call('POST', `/jobs/${item.jobId}/move-back/undo`, {})).status).toBe(201);
  });

  it.each([
    ['no eventId', {}],
    ['eventId 0', { eventId: 0 }],
    ['an extra key', { eventId: 1, x: 1 }],
    ['bad scores', { eventId: 1, scores: { pay: 11 } }],
    ['empty scores', { eventId: 1, scores: {} }],
    ['a source', { eventId: 1, source: 'back' }],
  ])('move back: %s is 400 and moves nothing', async (_n, body) => {
    const { jobId } = dismissed('https://a.com/j/1'); // event 1 is its creation: past validation, a 409
    expect((await call('POST', `/jobs/${jobId}/move-back`, body)).status).toBe(400);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, jobId)).get()!.status).toBe('done');
    expect(signals()).toEqual([]);
  });

  it('every new write without the x-job-hunt header is 403 and changes nothing', async () => {
    const item = dismissed('https://a.com/j/1');
    expect((await call('POST', '/jobs/rejected/ok', { items: [item] }, false)).status).toBe(403);
    expect((await call('POST', `/jobs/${item.jobId}/move-back`, { eventId: item.eventId }, false)).status).toBe(403);
    expect(signals()).toEqual([]);
    await call('POST', '/jobs/rejected/ok', { items: [item] });
    expect((await call('POST', '/jobs/rejected/ok/undo', { items: [item] }, false)).status).toBe(403);
    expect(signals()).toEqual(['ok']);
    await call('POST', '/jobs/rejected/ok/undo', { items: [item] });
    await call('POST', `/jobs/${item.jobId}/move-back`, { eventId: item.eventId });
    expect((await call('POST', `/jobs/${item.jobId}/move-back/undo`, undefined, false)).status).toBe(403);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, item.jobId)).get()!.status).toBe('ingested');
  });

  // the run's stop (a landed-URL hit) names a job the flag and key never did, so the job has no copy flag, only the run's appliedBefore.
  it('POST apply-again {on} after a run stopped applied-before is taken (202); a newer run without it, or an unreadable one, is not', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    const other = (await call('POST', '/jobs', { urls: ['https://b.com/j/2'] })).body.created[0].id;
    const addRun = (fieldsJson: string) => f.handle.db.insert(applyRuns).values({ jobId: id, state: 'closed', reason: 'applied-before', fieldsJson, createdAt: new Date(f.clock.t) }).run();
    const at = () => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.applyAgainAt;
    addRun(JSON.stringify({ appliedBefore: other }));
    addRun('{not json'); // the newest run is unreadable: nothing recorded, so nothing to override
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: true })).status).toBe(400);
    addRun(JSON.stringify({ landedUrl: 'https://emp.example/x' })); // the newest run was a later try that was not stopped
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: true })).status).toBe(400);
    expect(at()).toBeNull();
    addRun(JSON.stringify({ appliedBefore: other }));
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: true })).status).toBe(202);
    expect(at()).not.toBeNull();
  });

  it('POST apply-again: {on} is taken (202); a bad body is 400; an unknown job 404', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://a.com/j/1'] })).body.created[0].id;
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: true })).status).toBe(400); // nothing to override
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.applyAgainAt).toBeNull();
    const other = (await call('POST', '/jobs', { urls: ['https://b.com/j/2'] })).body.created[0].id;
    f.handle.db.update(jobs).set({ duplicateOf: other }).where(eq(jobs.id, id)).run();
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: true }, false)).status).toBe(403);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.applyAgainAt).toBeNull();
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: true })).status).toBe(202);
    expect(f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()?.applyAgainAt).not.toBeNull();
    expect((await call('POST', `/jobs/${id}/apply-again`, { on: 'yes' })).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/apply-again`, {})).status).toBe(400);
    expect((await call('POST', '/jobs/999/apply-again', { on: true })).status).toBe(404);
  });
});

describe('PATCH /jobs/:id/status snoozeUntil', () => {
  it('carries the wake time through; a bad one is a 400 with the reason and the job stays', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://t.com/wake'] })).body.created[0].id;
    f.svc.markIngested(id);
    const until = new Date(f.clock.t + 3_600_000).toISOString();
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'snoozed', snoozeUntil: '2023-11-14' }))).toMatchObject({ status: 400, body: { message: 'Not a valid time.' } });
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied', snoozeUntil: until })).status).toBe(400);
    expect((await call('GET', `/jobs/${id}`)).body.status).toBe('ingested');
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'snoozed', snoozeUntil: until })).status).toBe(200);
    expect((await call('GET', `/jobs/${id}`)).body.snoozeUntil).toBe(until);
  });
});

describe('PATCH /jobs/:id/status snoozeForever', () => {
  it('no wake date: status body accepts snoozeForever true, refuses false', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://t.com/forever'] })).body.created[0].id;
    f.svc.markIngested(id);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'snoozed', snoozeForever: false })).status).toBe(400);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'snoozed', snoozeForever: false, snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() })).status).toBe(400); // false is not a dated snooze in disguise
    expect((await call('GET', `/jobs/${id}`)).body.status).toBe('ingested');
    const p = await call('PATCH', `/jobs/${id}/status`, { status: 'snoozed', from: 'ingested', snoozeForever: true });
    expect([p.status, p.body.status, p.body.snoozeUntil, typeof p.body.eventId]).toEqual([200, 'snoozed', null, 'number']);
    expect((await call('PATCH', `/jobs/${id}/status`, { status: 'applied', snoozeForever: true })).status).toBe(400);
  });
});

describe('POST /jobs/:id/status/undo', () => {
  it('PATCH returns eventId; the undo returns 201 detail; a repeat or a missing eventId is 400', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://t.com/undo'] })).body.created[0].id;
    f.svc.markIngested(id);
    const p = await call('PATCH', `/jobs/${id}/status`, { status: 'snoozed', snoozeUntil: new Date(f.clock.t + 3_600_000).toISOString() });
    expect([p.status, p.body.status, typeof p.body.eventId]).toEqual([200, 'snoozed', 'number']);
    expect(await call('POST', `/jobs/${id}/status/undo`, { eventId: p.body.eventId })).toMatchObject({ status: 201, body: { id, status: 'ingested' } });
    expect(await call('POST', `/jobs/${id}/status/undo`, { eventId: p.body.eventId })).toMatchObject({ status: 400, body: { message: 'Nothing to undo.' } });
    expect((await call('POST', `/jobs/${id}/status/undo`, {})).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/status/undo`, { eventId: 1.5 })).status).toBe(400);
    expect((await call('POST', `/jobs/${id}/status/undo`, { eventId: 1, extra: 1 })).status).toBe(400);
  });
});

describe('Dismiss score stale: stale-ok and its Undo', () => {
  const READ = { companyName: 'Acme', positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] };
  const SCORE = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
  /** A job whose newest score ran under profile version `v`; the profile is at version 1 and non-empty. */
  const scored = (v: number) => {
    const id = f.svc.create([`https://a.com/s/${Math.random()}`], false).created[0].id;
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: READ });
    seedRun(f, { jobId: id, kind: 'score', state: 'done', output: SCORE, profileVersion: v });
    return id;
  };
  const staleOf = (id: number) => f.svc.list().jobs.find((j) => j.id === id)!.stale;
  const column = (id: number) => f.handle.db.select().from(jobs).where(eq(jobs.id, id)).get()!.staleOk;
  beforeEach(() => {
    f.handle.sqlite.prepare("UPDATE profile SET resume_text = 'cv' WHERE id = 1").run();
  });

  it('dismisses only the ids whose card shows stale, and Undo brings them back', async () => {
    const fresh = scored(1);
    const stale = scored(0);
    expect(await call('POST', '/jobs/stale-ok', { ids: [fresh, stale] })).toEqual({ status: 201, body: { ids: [stale] } });
    expect(column(fresh)).toBeNull(); // not stale: nothing written, so a later profile change cannot be pre-dismissed
    expect(staleOf(stale)).toBe(false);
    expect(await call('POST', '/jobs/stale-ok/undo', { ids: [stale, fresh] })).toEqual({ status: 201, body: { ids: [stale] } });
    expect(staleOf(stale)).toBe(true);
    expect(column(stale)).toBeNull();
  });

  it('a dismissal made at a Home city holds until a band move changes the city (the label comes back)', async () => {
    const id = scored(1);
    f.handle.db.update(profile).set({ homeCity: 'Austin, TX' }).where(eq(profile.id, 1)).run();
    f.handle.db.update(runs).set({ outputJson: JSON.stringify({ ...SCORE, homeCity: 'Austin, TX' }) }).where(eq(runs.jobId, id)).run();
    f.handle.db.update(runs).set({ outputJson: JSON.stringify({ ...READ, salary: '$180,000 - $240,000 USD; $210,000 - $270,000 NYC/SF' }) }).where(and(eq(runs.jobId, id), eq(runs.kind, 'read'))).run();
    f.handle.db.update(runs).set({ profileVersion: 0 }).where(eq(runs.jobId, id)).run();
    expect(staleOf(id)).toBe(true);
    await call('POST', '/jobs/stale-ok', { ids: [id] });
    expect(staleOf(id)).toBe(false);
    f.handle.db.update(profile).set({ homeCity: 'New York, NY' }).where(eq(profile.id, 1)).run();
    expect(staleOf(id)).toBe(true);
  });

  it.each([
    ['empty', []], ['a fraction', [1.5]], ['a string', ['1']], ['zero', [0]], ['too many', Array.from({ length: 10_001 }, (_, i) => i + 1)],
  ])('refuses %s ids with a 400 on both routes', async (_l, ids) => {
    for (const path of ['/jobs/stale-ok', '/jobs/stale-ok/undo']) expect((await call('POST', path, { ids })).status).toBe(400);
  });
  it('refuses a body without ids or with another key (400)', async () => {
    expect((await call('POST', '/jobs/stale-ok', {})).status).toBe(400);
    expect((await call('POST', '/jobs/stale-ok', { ids: [1], x: 1 })).status).toBe(400);
  });

  const made = async (url: string) => (await call('POST', '/jobs', { urls: [url] })).body.created[0].id as number;
  const status = (id: number, body: object) => call('PATCH', `/jobs/${id}/status`, body);
  const ready = async (url: string, to: 'ingested' | 'applied' = 'applied') => {
    const id = await made(url);
    f.handle.db.update(jobs).set({ status: to }).where(eq(jobs.id, id)).run();
    return id;
  };
  const finished = async (url: string, body: object) => {
    const id = await ready(url);
    const r = await status(id, { status: 'done', ...body });
    return { id, eventId: r.body.eventId as number, body: r.body };
  };
  const ended = async (id: number) => (await call('GET', `/jobs/${id}`)).body.ended;
  const note = (id: number, eventId: number, text: string) => call('PATCH', `/jobs/${id}/status/note`, { eventId, note: text });

  it('PATCH status takes an ending with Abandoned only, and every Done job says how it ended', async () => {
    const id = await ready('https://a.com/j/1');
    for (const bad of [{ status: 'done', outcome: 'Rejected', ending: 'noReply' }, { status: 'done', outcome: 'Accepted', ending: null }, { status: 'ingested', ending: 'withdrew' }, { status: 'done', outcome: 'Abandoned', ending: 'passed' }]) {
      expect([bad, (await status(id, bad)).status]).toEqual([bad, 400]);
    }
    expect(await ended(id)).toBeUndefined(); // not Done
    const all = [
      [{ outcome: 'Abandoned' }, 'passed'], [{ outcome: 'Abandoned', ending: 'noReply' }, 'noReply'], [{ outcome: 'Abandoned', ending: 'withdrew' }, 'withdrew'],
      [{ outcome: 'Accepted' }, 'accepted'], [{ outcome: 'Rejected' }, 'rejected'],
    ] as const;
    const ids = [];
    for (const [i, [body, want]] of all.entries()) {
      const d = await finished(`https://b.com/j/${i}`, body);
      expect([want, d.body.ended, d.body.outcome]).toEqual([want, want, body.outcome]);
      ids.push(d.id);
    }
    const list = (await call('GET', '/jobs')).body.jobs as { id: number; ended?: string }[];
    expect(ids.map((i) => list.find((j) => j.id === i)!.ended)).toEqual(all.map(([, w]) => w));
  });

  it('a job the app moved has no ending and no note to change, until the user says how it ended', async () => {
    const dismissed = await ready('https://a.com/j/1', 'ingested'), copyOf = await ready('https://a.com/j/2', 'ingested');
    f.svc.setStatus(dismissed, 'done', 'system', { outcome: 'Abandoned', note: 'low', dismiss: { score: 2, below: 5, refresh: false } });
    seedRun(f, { jobId: copyOf, kind: 'match', state: 'done', output: {} });
    f.svc.setStatus(copyOf, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: f.handle.db.select().from(runs).all().at(-1)!.id });
    for (const id of [dismissed, copyOf]) {
      const d = (await call('GET', `/jobs/${id}`)).body;
      expect([d.status, d.ended, d.doneMove, d.appMoved]).toEqual(['done', undefined, undefined, true]);
      const eventId = f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.id;
      expect((await note(id, eventId, 'mine')).status).toBe(409);
    }
    await status(dismissed, { status: 'done', outcome: 'Rejected' });
    expect(await ended(dismissed)).toBe('rejected');
    await status(dismissed, { status: 'done', outcome: 'Abandoned' });
    expect(await ended(dismissed)).toBeUndefined();
    const mine = await finished('https://b.com/j/9', { outcome: 'Abandoned' });
    expect(mine.body.appMoved).toBeUndefined();
  });

  it('an outcome edit keeps the ending honest', async () => {
    const { id } = await finished('https://a.com/j/1', { outcome: 'Abandoned', ending: 'noReply' });
    const edit = async (body: object) => {
      expect((await status(id, { status: 'done', ...body })).body.eventId).toBeNull();
      return [await ended(id), f.handle.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).all().at(-1)!.ending];
    };
    expect(await edit({ outcome: 'Abandoned' })).toEqual(['noReply', 'noReply']); // nothing said: kept
    expect(await edit({ outcome: 'Rejected' })).toEqual(['rejected', null]);
    expect(await edit({ outcome: 'Abandoned' })).toEqual(['passed', null]); // the old No reply does not come back
    expect(await edit({ outcome: 'Abandoned', ending: 'withdrew' })).toEqual(['withdrew', 'withdrew']);
    expect(await edit({ outcome: 'Abandoned', ending: null })).toEqual(['passed', null]);
  });

  it('PATCH status/note changes the newest user move to Done and refuses any other event', async () => {
    const { id, eventId, body } = await finished('https://a.com/j/1', { outcome: 'Rejected' });
    expect(body.doneMove).toEqual({ eventId, note: null });
    const set = await note(id, eventId, ' no visa ');
    expect([set.status, set.body.doneMove, set.body.timeline.at(-1).note]).toEqual([200, { eventId, note: 'no visa' }, 'no visa']);
    expect((await note(id, eventId, '')).body.doneMove).toEqual({ eventId, note: null });
    expect((await call('PATCH', `/jobs/${id}/status/note`, { eventId })).status).toBe(400);
    expect((await note(999, eventId, 'x')).status).toBe(404);
    await status(id, { status: 'ingested' });
    expect((await note(id, eventId, 'stale')).status).toBe(409); // no longer Done
    const again = await status(id, { status: 'done', outcome: 'Abandoned' });
    expect((await note(id, eventId, 'stale')).status).toBe(409); // Done again, by a newer move
    expect((await note(id, again.body.eventId, 'now')).status).toBe(200);
  });

  it('Undo of the move still works after a note was changed, and restores the job', async () => {
    const id = await ready('https://a.com/j/1');
    f.handle.db.update(jobs).set({ followUpOn: '2027-01-05', followUpReason: 'ping' }).where(eq(jobs.id, id)).run();
    const { eventId } = (await status(id, { status: 'done', outcome: 'Abandoned', ending: 'withdrew' })).body;
    await note(id, eventId, 'first');
    await note(id, eventId, 'second');
    const u = await call('POST', `/jobs/${id}/status/undo`, { eventId });
    expect([u.status, u.body.status, u.body.followUpOn, u.body.followUpReason, u.body.ended, u.body.doneMove]).toEqual([201, 'applied', '2027-01-05', 'ping', undefined, undefined]);
    expect(f.handle.db.select().from(ratingEvents).where(eq(ratingEvents.jobId, id)).all()).toEqual([]);
  });

  it('Undo of Same copy still takes its answer back after the note was changed', async () => {
    const [a, b] = [await made('https://a.com/j/1'), await made('https://a.com/j/2')];
    f.handle.db.update(jobs).set({ duplicateOf: a }).where(eq(jobs.id, b)).run();
    seedRun(f, { jobId: b, kind: 'read', state: 'done', output: {} });
    seedRun(f, { jobId: b, kind: 'match', state: 'done', output: { copyOf: a, checked: [a], failed: false } });
    const { eventId } = (await call('POST', `/jobs/${b}/same`)).body;
    expect(f.handle.db.select().from(duplicateAnswers).all()).toHaveLength(1);
    await note(b, eventId, 'seen it');
    expect((await call('POST', `/jobs/${b}/status/undo`, { eventId })).status).toBe(201);
    expect(f.handle.db.select().from(duplicateAnswers).all()).toEqual([]);
  });

  const send = async (id: number, bytes: Buffer | null, header = true) => {
    const form = new FormData();
    if (bytes) form.append('file', new Blob([new Uint8Array(bytes)]), 'post.pdf');
    const r = await fetch(`${base}/jobs/${id}/source/file`, { method: 'POST', headers: header ? { 'x-job-hunt': '1' } : {}, body: form });
    const t = await r.text();
    return [r.status, t ? (JSON.parse(t).message as string) : ''];
  };
  const PDF = readFileSync(join(__dirname, '../test/fixtures/job.pdf'));
  const text = (id: number) => (f.handle.sqlite.prepare('SELECT source_text AS t FROM jobs WHERE id = ?').get(id) as { t: string | null }).t;

  it('POST source/file reads an uploaded PDF as the path form does', async () => {
    const id = await made('https://a.com/j/1');
    f.calls.length = 0;
    expect(await send(id, PDF)).toEqual([201, '']);
    expect(text(id)!.trim()).not.toBe('');
    expect(f.calls).toEqual([{ jobId: id, kind: 'read' }]);
  });

  it('POST source/file refuses a file that is not a PDF, is empty, has no text, is too big, is missing, or lacks the header', async () => {
    const id = await made('https://a.com/j/1');
    f.calls.length = 0;
    expect(await send(id, Buffer.from('hello, not a pdf'))).toEqual([400, "Couldn't read that file as a PDF."]);
    expect(await send(id, Buffer.alloc(0))).toEqual([400, "Couldn't read that file as a PDF."]);
    expect(await send(id, readFileSync(join(__dirname, '../test/fixtures/blank.pdf')))).toEqual([400, "Couldn't find any text in that file."]);
    expect(await send(id, Buffer.alloc(10 * 1024 * 1024 + 1))).toEqual([413, 'File is over 10 MB.']);
    expect(await send(id, null)).toEqual([400, 'Upload a PDF file.']);
    expect((await send(id, PDF, false))[0]).toBe(403);
    expect((await send(999, PDF))[0]).toBe(404);
    expect([text(id), f.calls]).toEqual([null, []]);
  });
});

describe('POST /jobs/:id/manual/undo', () => {
  const typed = { company: 'Undo Co', title: 'Engineer', url: 'https://jobs.test/undo/1', notes: 'call Sam' };
  const save = async (b: object = typed) => ((await call('POST', '/jobs/manual', b)).body as { created: { id: number } }).created.id;
  const undo = (id: number, b: object = { notes: typed.notes }) => call('POST', `/jobs/${id}/manual/undo`, b);
  const listed = async (id: number) => (await call('GET', '/jobs')).body.jobs.some((j: { id: number }) => j.id === id);

  it('takes the job away, and the same link can be saved again', async () => {
    const id = await save();
    expect((await undo(id)).status).toBe(200);
    expect(await listed(id)).toBe(false);
    expect((await call('GET', `/jobs/${id}`)).status).toBe(404);
    expect(await save()).not.toBe(id);
  });

  it.each([
    ['its notes were edited', (id: number) => call('PATCH', `/jobs/${id}`, { notes: 'called' })],
    ['it has a follow-up', (id: number) => call('PATCH', `/jobs/${id}`, { followUpOn: '2027-01-01' })],
    ['it was moved', (id: number) => call('PATCH', `/jobs/${id}/status`, { status: 'applied' })],
    ['it was archived', (id: number) => call('PATCH', `/jobs/${id}`, { archived: true })],
    ['it was scored by the user', (id: number) => call('PUT', `/jobs/${id}/scores`, { skills: 7 })],
  ])('is refused once %s, and the job stays', async (_why, act) => {
    const id = await save();
    expect((await act(id)).status).toBeLessThan(300);
    const r = await undo(id);
    expect([r.status, r.body.message]).toEqual([400, 'This job has changed since you saved it, so it stays.']);
    expect((await call('GET', `/jobs/${id}`)).status).toBe(200);
  });

  it('is refused for a job that was not typed by hand', async () => {
    const id = (await call('POST', '/jobs', { urls: ['https://jobs.test/read/1'] })).body.created[0].id;
    expect((await undo(id, {})).status).toBe(400);
    expect((await call('GET', `/jobs/${id}`)).status).toBe(200);
  });
});

it('POST /jobs/:id/run takes kind posts (Try again) and still refuses an intent on it', async () => {
  const id = f.svc.create(['https://example.com/jobs/1'], false).created[0].id;
  f.calls.length = 0;
  expect((await call('POST', `/jobs/${id}/run`, { kind: 'posts' })).status).toBe(202);
  expect(f.calls).toEqual([{ jobId: id, kind: 'posts' }]);
  expect((await call('POST', `/jobs/${id}/run`, { kind: 'posts', intent: 'refresh' })).status).toBe(400);
  expect(f.calls).toHaveLength(1);
});

it('I12: PATCH /jobs/:id/posts removes and restores only a post the job has', async () => {
  const [A, B] = f.svc.create(['https://example.com/jobs/1', 'https://example.com/jobs/2'], false).created.map((c) => c.id);
  const key = 'x.com/a b\n$|[*-';
  for (const [jobId, urlKey] of [[A, key], [A, 'y.com/2'], [B, 'z.com/3']] as const) {
    f.handle.db.insert(jobPosts).values({ jobId, url: `https://${urlKey}`, urlKey, site: 'Board', employer: false, confidence: 90, createdAt: new Date() }).run();
  }
  const rows = () => f.handle.db.select().from(jobPosts).all().map((p) => [p.jobId, p.urlKey, p.removedBy]);
  const before = rows();
  const patch = (id: number, body: unknown) => call('PATCH', `/jobs/${id}/posts`, body);
  for (const [id, urlKey] of [[A, 'https://nope.example/1'], [B, key]] as const) {
    const r = await patch(id, { urlKey, removed: true });
    expect([r.status, r.body.message]).toEqual([404, 'That post is not listed for this job.']);
  }
  const gone = await patch(9999, { urlKey: key, removed: true });
  expect([gone.status, gone.body.message === 'That post is not listed for this job.']).toEqual([404, false]);
  for (const body of [{ removed: true }, { urlKey: '', removed: true }, { urlKey: key }, { urlKey: key, removed: 'true' }, { urlKey: key, removed: true, other: 1 }]) {
    expect((await patch(A, body)).status).toBe(400);
  }
  expect(rows()).toEqual(before);
  expect((await patch(A, { urlKey: key, removed: true })).status).toBe(204);
  expect(rows()).toEqual([[A, key, 'person'], [A, 'y.com/2', null], [B, 'z.com/3', null]]);
  expect((await patch(A, { urlKey: key, removed: false })).status).toBe(204);
  expect((await patch(A, { urlKey: key, removed: false })).status).toBe(204); // live already
  expect(rows()).toEqual(before);
  for (let i = 0; i < 2; i++) expect((await patch(A, { urlKey: key, removed: true })).status).toBe(204);
  for (const by of ['answer', 'both'] as const) {
    f.handle.db.update(jobPosts).set({ removedBy: by }).where(and(eq(jobPosts.jobId, A), eq(jobPosts.urlKey, key))).run();
    expect((await patch(A, { urlKey: key, removed: true })).status).toBe(204);
    const r = await patch(A, { urlKey: key, removed: false });
    expect([r.status, r.body.message]).toEqual([409, 'Your Different job answer took this post off. Undo that answer first.']);
    expect(rows()[0]).toEqual([A, key, 'both']);
  }
});
