import { type ListSkill, type StoredMatch } from '@jh/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_TOOLS_OPTS } from '../ai-tools/ai-tools.service';
import { DbModule } from '../db/db.module';
import { jobs, mcpServers, reportFiles, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PROFILE_HOME } from '../profile/profile.service';
import { putScan, ReportReader } from './report-reader';
import { SkillsModule } from './skills.module';
import { putList } from './state';
import { fakes, HOLD, skill } from './test-helpers';

const stub = join(__dirname, '../ai-tools/test/stub-texts.mjs');
const YEAR = 2023; // the fixture clock's year

let f: Fixture;
let app: INestApplication;
let base: string;
let tmp: string;
let root: string;
let ai: ReturnType<typeof fakes>;
beforeEach(async () => {
  f = await makeFixture();
  vi.stubEnv('JOB_HUNT_HOME', f.home);
  vi.stubEnv('JOB_HUNT_AI', 'fake');
  vi.stubEnv('JOB_HUNT_READER', 'fake');
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jh-routes-')));
  root = join(tmp, 'reports');
  mkdirSync(root);
  ai = fakes();
  ai.plan = () => HOLD;
  const mod = await Test.createTestingModule({ imports: [DbModule, SkillsModule] })
    .overrideProvider(DB).useValue(f.handle)
    .overrideProvider(PROFILE_HOME).useValue(f.home)
    .overrideProvider(CLOCK).useValue(() => f.clock.t)
    .overrideProvider(AI_MODELS).useValue(ai.models)
    .overrideProvider(AI_TOOLS_OPTS).useValue({ cfg: { allowCustomMcp: false }, home: tmp, path: '' })
    .compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api/report-skills`;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  vi.unstubAllEnvs();
  f.cleanup();
  rmSync(tmp, { recursive: true, force: true });
});

const db = () => f.handle.db;
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const get = async (path = '') => {
  const r = await call('GET', path);
  expect(r.status).toBe(200);
  return r.body;
};
const link = (...include: string[]) => {
  const bin = join(tmp, 'reports-mcp');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`);
  chmodSync(bin, 0o755);
  db().insert(mcpServers).values({ name: 'Reports', kind: 'reports', configJson: JSON.stringify({ bin, roots: [{ root, include }] }), createdAt: new Date() }).run();
};
/** `n` is the day of January. */
const file = (folder: string, n: number, name: string, text: string) => {
  const day = `2026-01-${String(n).padStart(2, '0')}`;
  const path = join(root, folder, '2026-01', day, `${day}-${name}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
/** A stored report row; `n` is the day of January. */
const row = (n: number, skills: { name: string; kind?: string }[], o: Partial<typeof reportFiles.$inferInsert> = {}) => {
  const day = `2026-01-${String(n).padStart(2, '0')}`;
  db().insert(reportFiles).values({ path: `reports/a/${day}`, folder: 'reports/a', day, title: `Title ${n}`, hash: `h${n}`, skillsJson: JSON.stringify(skills), how: 'ai', readAt: new Date(), ...o }).run();
};
const list = (skills: ListSkill[], editsJson = '{}') => putList(f.handle, { mode: 'off', listJson: JSON.stringify(skills), editsJson });
const found = () => get('/found') as Promise<{ name: string; answer: string | null; kind: string; jobs: { n: number; names: string[] }; reports: object }[]>;
const answer = (name: string, a: 'yes' | 'no' | null, edit?: object) => call('PUT', '/answer', { name, answer: a, ...(edit && { edit }) });
const mine = () => (JSON.parse(f.handle.sqlite.prepare('select edits_json from skill_list').pluck().get() as string) as object);

const item = (names: string[], match: 'yes' | 'no' = 'no', listSkill: string | null = null) => ({
  name: names[0], need: 'required' as const, importance: 'core' as const, similarOk: false, quote: 'q',
  options: names.map((s) => ({ skill: s, match, evidence: '', listSkill, proven: false })),
});
let posted = 0;
/** A job of `company` whose stored match has these items. */
function job(company: string, ...items: StoredMatch['items']): number {
  const { id } = f.svc.create([`https://a.com/r/${++posted}`], false).created[0];
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: company, positionTitle: 'Widget Engineer', workMode: 'Remote', technologies: [], description: 'words' } });
  db().insert(skillMatches).values({ jobId: id, state: 'done', replyJson: JSON.stringify({ items, mainLanguage: null, kindOfWork: null }) }).run();
  return id;
}

describe('GET /report-skills', () => {
  it('is null with no Reports tool, and there is nothing found, answered or folded', async () => {
    row(1, [{ name: 'Rust' }]);
    expect(await get()).toBeNull(); // the word, not an empty body
    expect(await found()).toEqual([]);
    expect((await answer('Rust', 'yes')).status).toBe(400);
    expect((await call('PUT', '/folders', { key: 'reports/a', on: false })).status).toBe(400);
  });

  it('counts the ticked folders\' files and rows, and a left out folder by its names', async () => {
    link('a', 'b', 'gone');
    file('a', 1, 'lined', 'Skills used: Go');
    file('a', 2, 'new', 'new one');
    file('a', 3, 'bad', 'bad one');
    file('a', 4, 'done', 'done one');
    file('a', 5, 'shut', 'shut one');
    file('b', 1, 'one', 'one');
    file('b', 2, 'two', 'two');
    expect((await get()).folders).toEqual([{ key: 'reports/a', name: 'a', files: 5, on: true }, { key: 'reports/b', name: 'b', files: 2, on: true }, { key: 'reports/gone', name: 'gone', files: 0, on: true }]);
    const scan = (await app.get(ReportReader).scan())!.files;
    const stored = (title: string, how: 'ai' | 'failed' | 'hidden') => {
      const s = scan.find((x) => x.path.endsWith(`-${title}.md`))!;
      db().insert(reportFiles).values({ path: s.path, folder: s.folder, day: s.day, title, hash: s.hash, how, readAt: new Date() }).run();
    };
    stored('done', 'ai');
    stored('bad', 'failed');
    stored('shut', 'hidden'); // not read, and never tried again as a failed one is
    // A row for an earlier text of a file does not count as read.
    const changed = scan.find((x) => x.path.endsWith('-new.md'))!;
    db().insert(reportFiles).values({ path: changed.path, folder: changed.folder, day: changed.day, title: 't', hash: 'earlier', how: 'ai', readAt: new Date() }).run();
    expect((await call('PUT', '/folders', { key: 'reports/b', on: false })).body).toEqual({
      state: 'idle', error: null, readAt: null,
      folders: [{ key: 'reports/a', name: 'a', files: 5, on: true }, { key: 'reports/b', name: 'b', files: 2, on: false }, { key: 'reports/gone', name: 'gone', files: 0, on: true }],
      total: 5, read: 1, fresh: 2, needAi: 2, minutes: 1, failed: 1,
    });
    // The next press tries the failed report too, in every state: it is counted above, and here.
    putScan(f.handle, { state: 'failed', error: 'why', readAt: new Date(0) });
    expect(await get()).toMatchObject({ state: 'failed', error: 'why', readAt: '1970-01-01T00:00:00.000Z', fresh: 2, needAi: 2 });
    // Stopped too: with only failed ones left, a read that uses the AI must not look free.
    putScan(f.handle, { state: 'stopped', error: null });
    expect(await get()).toMatchObject({ state: 'stopped', fresh: 2, needAi: 2, failed: 1 });
    // A second folder left out leaves the first one so.
    expect((await call('PUT', '/folders', { key: 'reports/gone', on: false })).body.folders.map((x: { on: boolean }) => x.on)).toEqual([true, false, false]);
    expect((await call('PUT', '/folders', { key: 'reports/b', on: true })).body).toMatchObject({ total: 7, needAi: 4 });
  });

  it('reports a `running` row with no run as failed, its failed reports counted for the next press', async () => {
    link('a');
    file('a', 1, 'one', 'one');
    putScan(f.handle, { state: 'running' }); // as a run whose last write failed leaves it: this one was not there at boot
    const [report] = (await app.get(ReportReader).scan())!.files;
    db().insert(reportFiles).values({ path: report.path, folder: report.folder, day: report.day, title: 't', hash: report.hash, how: 'failed', readAt: new Date() }).run();
    expect(await get()).toMatchObject({ state: 'failed', error: 'Your reports could not be read.', needAi: 1 });
  });

  it('gives the minutes of every batch', async () => {
    link('a');
    for (let i = 1; i <= 31; i++) file('a', i, 'r', `report ${i}`); // four batches of ten: 168 s
    expect(await get()).toMatchObject({ needAi: 31, minutes: 3 });
  });
});

describe('reading', () => {
  it('starts, refuses a second press and a folder change while it runs, and stops', async () => {
    link('a');
    file('a', 1, 'one', 'one');
    const started = await call('POST', '/read');
    expect(started).toMatchObject({ status: 202, body: { state: 'running', total: 1 } });
    expect((await call('POST', '/read')).status).toBe(409);
    expect((await call('PUT', '/folders', { key: 'reports/a', on: false })).status).toBe(409);
    expect(await call('POST', '/stop')).toMatchObject({ status: 200, body: { state: 'stopped', folders: [{ on: true }] } });
    expect((await call('POST', '/stop')).status).toBe(409);
  });

  it('sends the word null when the tool was unlinked meanwhile', async () => {
    link('a');
    file('a', 1, 'one', 'one');
    await call('POST', '/read');
    await vi.waitFor(() => expect(ai.of('reportSkills')).toHaveLength(1), { timeout: 10_000, interval: 20 });
    db().delete(mcpServers).run();
    expect(await call('POST', '/stop')).toEqual({ status: 200, body: null });
  });

  it.each([
    ['folders', { key: 'reports/other', on: false }],
    ['folders', { key: 'reports/a' }],
    ['answer', { name: 'Rust', answer: 'maybe' }],
  ])('refuses a bad %s body %j', async (path, body) => {
    link('a');
    row(1, [{ name: 'Rust' }]);
    expect((await call('PUT', `/${path}`, body)).status).toBe(400);
  });
});

describe('GET /report-skills/found', () => {
  beforeEach(() => link('a'));

  it('puts the reports of one skill together, with a kind, and leaves out what My skills has', async () => {
    row(1, [{ name: 'Terraform' }, { name: 'Test-Driven Development' }, { name: 'postgres', kind: 'tool' }]);
    row(2, [{ name: 'PostgreSQL' }, { name: 'Postgres' }, { name: 'Mine' }]);
    row(3, [{ name: 'Postgres' }, { name: 'Terraform' }]);
    row(4, [{ name: 'Postgres' }], { title: 'Newest', folder: 'reports/x/y' });
    list([skill('Mine'), skill('Test-Driven Development (TDD)')]);
    expect(await found()).toEqual([
      {
        name: 'Postgres', kind: 'tool', answer: null, jobs: { n: 0, names: [] },
        reports: { n: 4, newest: [{ title: 'Newest', folder: 'x/y', day: '2026-01-04' }, { title: 'Title 3', folder: 'a', day: '2026-01-03' }, { title: 'Title 2', folder: 'a', day: '2026-01-02' }] },
      },
      expect.objectContaining({ name: 'Terraform', kind: 'tool' }), // two reports before one
      expect.objectContaining({ name: 'PostgreSQL', kind: 'database' }), // no AI row names one
    ]);
  });

  it('counts the jobs that miss each skill, orders by them, and names six companies at most', async () => {
    row(1, [{ name: 'Alpha' }, { name: 'Beta' }]);
    row(2, [{ name: 'Beta' }, { name: 'Gamma' }]);
    list([skill('Mine')]);
    for (let i = 1; i <= 7; i++) job(`Company ${i}`, item(['Alpha', 'alpha']));
    job('Company 7', item(['Alpha']), item(['Alpha'])); // one job, one count; a name once
    job('Met', item(['Gamma'], 'yes', 'Mine'));
    const gone = job('Archived', item(['Gamma']));
    db().update(jobs).set({ archivedAt: new Date() }).where(eq(jobs.id, gone)).run();
    db().insert(skillMatches).values({ jobId: f.svc.create(['https://a.com/r/none'], false).created[0].id }).run();
    expect((await found()).map((s) => [s.name, s.jobs])).toEqual([
      ['Alpha', { n: 8, names: ['Company 7', 'Company 6', 'Company 5', 'Company 4', 'Company 3', 'Company 2'] }],
      ['Beta', { n: 0, names: [] }],
      ['Gamma', { n: 0, names: [] }],
    ]);
  });

  it('counts nothing without a list', async () => {
    row(1, [{ name: 'Alpha' }]);
    job('Company', item(['Alpha']));
    expect((await found())[0].jobs.n).toBe(0);
  });
});

describe('PUT /report-skills/answer', () => {
  beforeEach(() => {
    link('a');
    row(1, [{ name: 'Alpha', kind: 'language' }, { name: 'Beta' }]);
    list([skill('Mine')]);
    job('Company', item(['Alpha']));
  });
  const alpha = async () => (await found()).find((s) => s.name === 'Alpha')!;

  it('adds a skill with yes, keeps it listed with its count, and takes it out with no or null', async () => {
    expect(mine()).toEqual({});
    const added = await answer('alpha', 'yes');
    expect(added.status).toBe(200);
    expect(added.body[0]).toMatchObject({ name: 'Alpha', answer: 'yes', jobs: { n: 1 } });
    expect(mine()).toEqual({ alpha: { kind: 'language', counts: 'always', name: 'Alpha' } });
    // Changed in My skills since: a second yes leaves it, no takes it out all the same.
    list([skill('Mine')], JSON.stringify({ alpha: { kind: 'tool', counts: 'half', name: 'Alpha' } }));
    await answer('Alpha', 'yes');
    expect(mine()).toMatchObject({ alpha: { counts: 'half' } });
    await answer('Alpha', 'no');
    expect(mine()).toEqual({});
    expect(await alpha()).toMatchObject({ answer: 'no' });
    await answer('Alpha', 'yes');
    await answer('Alpha', null);
    expect(mine()).toEqual({});
    expect(await alpha()).toMatchObject({ answer: null });
  });

  it('puts back the edit an Undo sends', async () => {
    await answer('Alpha', 'yes', { counts: 'half', lastYear: YEAR });
    expect(mine()).toEqual({ alpha: { kind: 'language', counts: 'half', lastYear: YEAR, name: 'Alpha' } });
    await answer('Alpha', 'yes', { kind: 'tool' });
    expect(mine()).toEqual({ alpha: { kind: 'tool', name: 'Alpha' } });
  });

  it('reads as unanswered once the skill is gone from My skills, and leaves edits it did not add', async () => {
    await answer('Alpha', 'yes');
    list([skill('Mine')]);
    expect(await alpha()).toMatchObject({ answer: null });
    // Only its kind changed there, then gone from the list: the edit stays, the skill does not.
    list([skill('Mine')], JSON.stringify({ alpha: { kind: 'tool', listKind: 'language', name: 'Alpha' } }));
    expect(await alpha()).toMatchObject({ answer: null });
    // A remembered edit that shows no skill: no `yes` before it, so `no` and null leave it.
    list([skill('Mine')], JSON.stringify({ beta: { listKind: 'tool', name: 'Beta', lastYear: YEAR } }));
    expect((await found()).find((s) => s.name === 'Beta')).toBeUndefined(); // it shows, so it is in My skills
    list([skill('Mine')], JSON.stringify({ beta: { listKind: 'tool', kind: 'tool', name: 'Beta' } }));
    await answer('Beta', 'no');
    expect(mine()).toHaveProperty('beta');
    await answer('Beta', null);
    expect(mine()).toHaveProperty('beta');
    expect((await found()).find((s) => s.name === 'Beta')).toMatchObject({ answer: null }); // the `no` is undone
  });

  it('turns off an added skill that the resume names too, and an Undo brings it back', async () => {
    await answer('Alpha', 'yes', { lastYear: YEAR });
    const edits = JSON.stringify(mine());
    list([skill('Mine'), skill('Alpha')], edits);
    await answer('Alpha', 'no');
    expect(mine()).toEqual({ alpha: { kind: 'language', lastYear: YEAR, counts: 'never', name: 'Alpha', listKind: 'tool' } });
    expect(await alpha()).toMatchObject({ answer: 'no' }); // still listed, though My skills has it
    expect((await answer('Alpha', 'yes', { lastYear: YEAR })).status).toBe(200);
    expect(mine()).toEqual({ alpha: { kind: 'language', lastYear: YEAR, name: 'Alpha', listKind: 'tool' } });
  });

  it('offers again an added skill set Off in My skills, but not one turned off that was never answered', async () => {
    await answer('Alpha', 'yes');
    const off = (name: string) => ({ kind: 'tool', counts: 'never', name });
    list([skill('Mine'), skill('Beta')], JSON.stringify({ alpha: off('Alpha'), beta: off('Beta') }));
    expect((await found()).map((s) => [s.name, s.answer, s.jobs.n])).toEqual([['Alpha', null, 1]]);
    await answer('Alpha', 'yes');
    expect(mine()).toMatchObject({ alpha: { counts: 'always' } });
    expect(await alpha()).toMatchObject({ answer: 'yes' });
  });

  it('does not bring an old yes back when a later resume names a removed skill', async () => {
    await answer('Alpha', 'yes');
    list([skill('Mine'), skill('Alpha')]); // removed in My skills, then read from the resume
    expect((await found()).map((s) => s.name)).toEqual(['Beta']);
  });

  it('keeps the other answers', async () => {
    await answer('Beta', 'no');
    await answer('Alpha', 'yes');
    expect((await found()).map((s) => [s.name, s.answer])).toEqual([['Alpha', 'yes'], ['Beta', 'no']]);
  });

  it('takes only a found name', async () => {
    for (const name of ['Nowhere', 'Mine']) expect((await answer(name, 'yes')).status).toBe(400);
    expect(mine()).toEqual({});
  });

  it('adds nothing when the answer cannot be saved', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); // the 500's own log
    f.handle.sqlite.exec("create trigger refuse before insert on report_scan begin select raise(abort, 'no'); end");
    expect((await answer('Alpha', 'yes')).status).toBe(500);
    expect(mine()).toEqual({});
  });
});
