import { copy, type ListSkill, type StoredMatch } from '@jh/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { APICallError } from 'ai';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { DbModule } from '../db/db.module';
import { profile, skillList, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { makeFixture, scoreOut, seedRun, type Fixture } from '../jobs/test-helpers';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { PROFILE_HOME } from '../profile/profile.service';
import { SkillsModule } from './skills.module';
import { SkillsService } from './skills.service';
import { hashOf, LIST_FAILED, putList, resumeKeyOf } from './state';

// The clock reads 2023: "this year" comes from it, not from the machine.
const YEAR = 2023;
const RESUME = 'I built widgets for years.';
const KEY = resumeKeyOf({ resumeText: RESUME, linkedinText: null })!;
const skill = (name: string, o: Partial<ListSkill> = {}): ListSkill => ({ name, kind: 'tool', lastYear: YEAR, platform: null, from: 'list', evidence: '', ...o });
const LIST = [skill('C#', { kind: 'language' }), skill('CI/CD', { kind: 'practice' }), skill('Node.js', { kind: 'framework' }), skill('Cobol', { kind: 'language', lastYear: 2010 })];
const item = (name: string, match: 'yes' | 'no' = 'yes') => ({
  name, need: 'required' as const, importance: 'core' as const, similarOk: false, quote: name,
  options: [{ skill: name, match, evidence: '', listSkill: name, proven: false }],
});
/** Two required items: one met by a current skill, one by a skill last used in 2010. */
const REPLY: StoredMatch = { items: [item('Node.js'), item('Cobol')], mainLanguage: null, kindOfWork: null };
const BREAKDOWN = { skills: 3, level: 5, location: 5, pay: 5, bonus_equity: 5, culture: 5 };

let f: Fixture;
let app: INestApplication;
let base: string;
let modelCalls = 0;
let listError: Error | undefined;
let matchError: Error | undefined;
/** What the list call answers instead of the fake's fixed list, once a test sets it. */
let listReply: unknown;
beforeEach(async () => {
  f = await makeFixture();
  vi.stubEnv('JOB_HUNT_HOME', f.home);
  vi.stubEnv('JOB_HUNT_AI', 'fake');
  vi.stubEnv('JOB_HUNT_READER', 'fake');
  modelCalls = 0;
  listReply = undefined;
  listError = undefined;
  matchError = undefined;
  const models = Object.fromEntries(Object.entries(fakeModels()).map(([task, make]) => [task, () => {
    modelCalls++;
    const model = (make as unknown as () => { doGenerate(o: unknown): Promise<object> })();
    const error = task === 'skillList' ? listError : task === 'skillMatch' ? matchError : undefined;
    if (error) return { ...model, doGenerate: async () => Promise.reject(error) };
    if (task !== 'skillList' || listReply === undefined) return model;
    return { ...model, doGenerate: async (o: unknown) => ({ ...(await model.doGenerate(o)), content: [{ type: 'text', text: JSON.stringify(listReply) }] }) };
  }])) as unknown as Models;
  const mod = await Test.createTestingModule({ imports: [DbModule, SkillsModule] })
    .overrideProvider(DB).useValue(f.handle)
    .overrideProvider(PROFILE_HOME).useValue(f.home)
    .overrideProvider(CLOCK).useValue(() => f.clock.t)
    .overrideProvider(AI_MODELS).useValue(models)
    .compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
  setResume(RESUME);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  vi.unstubAllEnvs();
  f.cleanup();
});

const db = () => f.handle.db;
const setResume = (resumeText: string | null) => db().update(profile).set({ resumeText, linkedinText: null }).run();
/** `body` as text is sent as it is, for what JSON.stringify cannot say (a "__proto__" key). */
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const get = async (path: string) => {
  const r = await call('GET', path);
  expect(r.status).toBe(200);
  return r.body;
};
const put = (body: unknown) => call('PUT', '/skills', body);
/** A PUT that must succeed. */
const saved = async (body: unknown) => {
  const r = await put(body);
  expect(r.status).toBe(200);
  return r.body;
};
const named = (data: { skills: { name: string }[] }, name: string) => data.skills.find((s) => s.name === name);
/** The settings row written directly: nothing kicks the worker. */
const seedList = (o: Partial<typeof skillList.$inferInsert> = {}) =>
  putList(f.handle, { mode: 'on', resumeKey: KEY, resumeHash: hashOf(RESUME), state: 'done', listJson: JSON.stringify(LIST), ...o });
let n = 0;
function job(o: { read?: boolean; score?: number | null; breakdown?: Record<string, number> } = {}): number {
  const { id } = f.svc.create([`https://a.com/s/${++n}`], false).created[0];
  if (o.read !== false) seedRead(id);
  if (o.score !== null && o.score !== undefined) seedRun(f, { jobId: id, kind: 'score', state: 'done', output: scoreOut(o.score, o.breakdown) });
  return id;
}
const seedRead = (jobId: number, technologies: string[] = []) => seedRun(f, { jobId, kind: 'read', state: 'done', output: { companyName: 'Initech', positionTitle: 'Widget Engineer', workMode: 'Remote', technologies, description: 'words' } });
/** The score the job shows. */
const shown = async (jobId: number) => (await get(`/jobs/${jobId}`)).score;
const pauseAi = () => vi.spyOn(app.get(PipelineService), 'state').mockReturnValue({ aiPaused: { kind: 'ai_quota', message: 'm' }, inFlightAi: 0 });
const readIds = (jobId: number) => f.handle.sqlite.prepare("select id from runs where job_id = ? and kind = 'read' and state = 'done' order by id desc").pluck().all(jobId) as number[];
/** A match row; `done` with REPLY against the newest read unless told otherwise. */
function seedMatch(jobId: number, o: Partial<typeof skillMatches.$inferInsert> = {}) {
  const set = {
    state: 'done' as const, attempts: 1, readRunId: readIds(jobId)[0], resumeKey: KEY, source: 'page' as const,
    replyJson: JSON.stringify(REPLY), matchedAt: new Date(f.clock.t), queuedAt: new Date(f.clock.t), ...o,
  };
  db().insert(skillMatches).values({ jobId, ...set }).onConflictDoUpdate({ target: skillMatches.jobId, set }).run();
}
/** Every row of every table. */
const dump = () => {
  const tables = f.handle.sqlite.prepare("select name from sqlite_master where type = 'table' order by name").pluck().all() as string[];
  return JSON.stringify(tables.map((t) => [t, f.handle.sqlite.prepare(`select * from "${t}"`).all()]));
};

describe('GET /skills', () => {
  it('gives the defaults on a fresh database', async () => {
    expect(await get('/skills')).toEqual({
      skills: [], settings: { window: 5, share: 80, mode: 'on', autoResume: true, autoLinkedin: true },
      list: { state: 'none', error: null, current: false, madeAt: null, changed: [], sources: { resume: true, linkedin: false }, canStop: false, held: null, change: null },
      matches: { none: 0, queued: 0, running: 0, done: 0, failed: 0 }, lastError: null, paused: false,
    });
  });

  it('gives the list judged by the window, the match counts, the newest error and the pause', async () => {
    seedList({ error: 'list words' });
    const [a, b, c] = [job(), job(), job()];
    seedMatch(a, { state: 'failed', error: 'older', queuedAt: new Date(f.clock.t - 1000) });
    seedMatch(b, { state: 'failed', error: 'newer' });
    seedMatch(c);
    vi.spyOn(app.get(PipelineService), 'state').mockReturnValue({ aiPaused: { kind: 'ai_quota', message: 'm' } } as ReturnType<PipelineService['state']>);
    const d = await get('/skills');
    expect(named(d, 'C#')).toMatchObject({ state: 'now', why: 'recent', added: false, edit: null });
    expect(named(d, 'Cobol')).toMatchObject({ state: 'old', why: 'old', lastYear: 2010 });
    expect(d.list).toEqual({ state: 'done', error: null, current: true, madeAt: null, changed: [], sources: { resume: true, linkedin: false }, canStop: false, held: null, change: null });
    expect(d.matches).toEqual({ none: 0, queued: 0, running: 0, done: 1, failed: 2 });
    expect(d.lastError).toBe('newer');
    expect(d.paused).toBe(true);
  });

  it.each<[string, Partial<typeof skillList.$inferInsert>, boolean]>([
    ['another resume', { resumeKey: 'other' }, true],
    ['a list still being made', { state: 'running' }, true],
    ['an unreadable list', { listJson: '{{' }, false],
    ['a failed list', { state: 'failed', listJson: null, triedKey: KEY }, false],
  ])('is not current for %s', async (_n, o, kept) => {
    seedList(o);
    const d = await get('/skills');
    expect(d.list.current).toBe(false);
    expect(d.list.state).toBe(o.state ?? (kept ? 'done' : 'none')); // never a `done` with no list
    expect(d.skills.length > 0).toBe(kept);
  });

  it('is not current without a resume', async () => {
    seedList({ resumeKey: null });
    setResume(null);
    expect((await get('/skills')).list.current).toBe(false);
  });
});

describe('PUT /skills edits', () => {
  beforeEach(() => putList(f.handle, { mode: 'off', resumeKey: KEY, state: 'done', listJson: JSON.stringify(LIST) })); // mode off: no calls

  it('edits by name, the same edit for every spelling, and null removes it', async () => {
    let d = await saved({ edits: { 'c#': { counts: 'never' }, ' CI/CD ': { counts: 'always' }, 'Node.js': { lastYear: 2012 } } });
    expect(named(d, 'C#')).toMatchObject({ state: 'no', why: 'never', edit: { counts: 'never', name: 'c#' } });
    expect(named(d, 'CI/CD')).toMatchObject({ state: 'now', why: 'always', edit: { name: 'CI/CD' } });
    expect(named(d, 'Node.js')).toMatchObject({ state: 'old', lastYear: 2012 });

    // The whole edit is replaced: the year is gone.
    d = await saved({ edits: { NodeJS: { counts: 'always' } } });
    expect(named(d, 'Node.js')).toMatchObject({ state: 'now', lastYear: YEAR, edit: { counts: 'always', name: 'NodeJS' } });
    expect(named(d, 'Node.js')).not.toHaveProperty('edit.lastYear');

    d = await saved({ edits: { nodejs: null, 'C#': null, unknown: null } });
    expect([named(d, 'Node.js'), named(d, 'C#')]).toMatchObject([{ edit: null }, { edit: null }]);
    expect(named(d, 'CI/CD')).toMatchObject({ edit: { counts: 'always' } }); // the others are kept
    expect((await get('/skills')).skills).toEqual(d.skills);
  });

  it('adds a skill with a kind, keeps it added through a later edit without one, and removes it with null', async () => {
    let d = await saved({ edits: { Go: { kind: 'language' } } });
    expect(named(d, 'Go')).toMatchObject({ added: true, state: 'now', why: 'added', kind: 'language' });
    d = await saved({ edits: { golang: { lastYear: 1970 } } });
    expect(named(d, 'golang')).toMatchObject({ added: true, state: 'old', kind: 'language', lastYear: 1970 });
    d = await saved({ edits: { golang: { lastYear: YEAR, kind: 'tool' } } });
    expect(named(d, 'golang')).toMatchObject({ kind: 'tool', lastYear: YEAR });
    d = await saved({ edits: { Go: null } });
    expect(d.skills).toHaveLength(LIST.length);
  });

  it('does not carry a listed skill\'s kind override into the next edit', async () => {
    await saved({ edits: { 'C#': { kind: 'tool' } } });
    const d = await saved({ edits: { 'C#': { counts: 'always' } } });
    expect(named(d, 'C#')).toMatchObject({ kind: 'language' });
  });

  it('keeps an edited listed skill as yours when a new resume\'s list drops it (I7)', async () => {
    const proven = (i: ReturnType<typeof item>) => ({ ...i, options: i.options.map((o) => ({ ...o, proven: true })) });
    const a = job({ score: 5 });
    // Node.js is proven in the text: losing the "never" would read it as met. Cobol is not: losing the "always" would lose it.
    seedMatch(a, { replyJson: JSON.stringify({ ...REPLY, items: [proven(item('Node.js')), item('Cobol'), item('CI/CD')] }) });
    await saved({ edits: { nodejs: { counts: 'never' }, Cobol: { counts: 'always' }, 'CI/CD': { lastYear: 2012 } } });
    const before = (await get(`/jobs/${a}/skills`)).result;
    expect(before).toMatchObject({ score: 3.3, required: { matched: 1, total: 3 } });

    listReply = { skills: [skill('C#', { kind: 'language' })] };
    setResume('A new resume with other work.');
    await saved({ mode: 'on' });
    await vi.waitFor(async () => expect((await get('/skills')).list).toMatchObject({ state: 'done', current: true }));
    const d = await get('/skills');
    expect(d.skills.map((s: { name: string }) => s.name)).toEqual(['C#', 'nodejs', 'Cobol', 'CI/CD']);
    expect(named(d, 'nodejs')).toMatchObject({ added: true, state: 'no', why: 'never', kind: 'framework' });
    expect(named(d, 'Cobol')).toMatchObject({ added: true, state: 'now', why: 'always', kind: 'language' });
    expect(named(d, 'CI/CD')).toMatchObject({ added: true, state: 'old', lastYear: 2012, kind: 'practice' });
    const after = (await get(`/jobs/${a}/skills`)).result;
    expect([after.score, after.required]).toEqual([before.score, before.required]);

    // A later edit of a dropped skill needs no kind, and null removes it entirely.
    expect(named(await saved({ edits: { Cobol: { lastYear: 2020 } } }), 'Cobol')).toMatchObject({ added: true, kind: 'language', lastYear: 2020 });
    const gone = await saved({ edits: { Cobol: null, nodejs: null, 'CI/CD': null } });
    expect(gone.skills.map((s: { name: string }) => s.name)).toEqual(['C#']);
  });

  it('does not make an old skill current through a kind-only edit once a new resume drops it', async () => {
    const a = job({ score: 5 });
    const { options, similarOk, quote, name } = item('Cobol');
    seedMatch(a, { replyJson: JSON.stringify({ ...REPLY, mainLanguage: { name, options, similarOk, quote } }) });
    await saved({ edits: { Cobol: { kind: 'language' } } });
    expect((await get(`/jobs/${a}/skills`)).result.limit).toMatchObject({ by: 'language' });

    listReply = { skills: [skill('Node.js', { kind: 'framework' })] };
    setResume('A new resume with other work.');
    await saved({ mode: 'on' });
    await vi.waitFor(async () => expect((await get('/skills')).list).toMatchObject({ state: 'done', current: true }));
    expect((await get('/skills')).skills.map((s: { name: string }) => s.name)).toEqual(['Node.js']);
    expect((await get(`/jobs/${a}/skills`)).result.limit).toMatchObject({ by: 'language' });

    // Adding it by hand says you have it.
    expect(named(await saved({ edits: { Cobol: { kind: 'language' } } }), 'Cobol')).toMatchObject({ added: true, state: 'now' });
    expect((await get(`/jobs/${a}/skills`)).result.limit).toBeNull();
    expect(named(await saved({ edits: { Cobol: null } }), 'Cobol')).toBeUndefined();
  });

  it('takes the list\'s kind while the skill is in the list, and your own kind over both', async () => {
    await saved({ edits: { 'C#': { counts: 'always' }, Cobol: { kind: 'tool' } } });
    seedList({ mode: 'off', listJson: JSON.stringify([skill('C#', { kind: 'framework', evidence: 'new words' }), skill('Cobol', { kind: 'language' })]) });
    const d = await get('/skills');
    expect(named(d, 'C#')).toMatchObject({ added: false, kind: 'framework', evidence: 'new words' });
    expect(named(d, 'Cobol')).toMatchObject({ added: false, kind: 'tool' });
  });

  it('keeps at most 500 edits, and writes nothing of a request that would pass it', async () => {
    const many = (from: number, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${from + i}`, { kind: 'tool' }]));
    for (const [from, n] of [[0, 200], [200, 200], [400, 100]]) await saved({ edits: many(from, n) });
    const before = dump();
    const r = await put({ window: 9, mode: 'on', edits: { 'C#': { counts: 'never' } } });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('You can keep at most 500 skill edits: remove some first');
    expect(dump()).toBe(before);
    // Changing one, or swapping one for another, is still 500.
    await saved({ edits: { s0: { kind: 'database' } } });
    await saved({ edits: { s1: null, 'C#': { counts: 'never' } } });
  });

  it('takes hostile names as they are', async () => {
    const names = ['two words', 'new\nline', '$HOME', 'a|b', '[x]', 'C*', '-rf', 'constructor'];
    const d = await saved({ edits: Object.fromEntries(names.map((name) => [name, { kind: 'tool' }])) });
    for (const name of names) expect(named(d, name)).toMatchObject({ added: true, edit: { name } });
  });

  it.each([
    ['an unknown key', { nope: 1 }],
    ['an unknown edit key', { edits: { 'C#': { years: 3 } } }],
    ['an empty edit', { edits: { 'C#': {} } }],
    ['an unknown edit key beside a good one', { edits: { 'C#': { counts: 'never', years: 3 } } }],
    ['window 0', { window: 0 }],
    ['window 31', { window: 31 }],
    ['window 1.5', { window: 1.5 }],
    ['share -1', { share: -1 }],
    ['share 101', { share: 101 }],
    ['an unknown mode', { mode: 'shadow' }],
    ['a blank name', { edits: { '  \n': { kind: 'tool' } } }],
    ['an 81 character name', { edits: { ['x'.repeat(81)]: { kind: 'tool' } } }],
    ['a 500 character name', { edits: { ['x'.repeat(500)]: { kind: 'tool' } } }],
    ['a year in the future', { edits: { 'C#': { lastYear: YEAR + 1 } } }],
    ['a year before 1970', { edits: { 'C#': { lastYear: 1969 } } }],
    ['a new skill without a kind', { edits: { Rust: { counts: 'always' } } }],
    ['201 edits', { edits: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`s${i}`, { kind: 'tool' }])) }],
    ['edits as a list', { edits: [['C#', { counts: 'never' }]] }],
    ['edits as null', { edits: null }],
    ['edits as a number', { edits: 5 }],
    ['edits as an empty list', { edits: [] }],
    ['one skill twice', { edits: { 'Node.js': { counts: 'never' }, NodeJS: { counts: 'always' } } }],
    ['a __proto__ name', '{"edits":{"__proto__":{"kind":"tool"}}}'],
    ['a name that folds to __proto__', { edits: { ' __PROTO__.js': { kind: 'tool' } } }],
  ])('400 on %s, and nothing is written', async (_n, body) => {
    await saved({ window: 7, edits: { 'CI/CD': { counts: 'never' } } });
    const before = dump();
    // A good change in the same request is not written either.
    const whole = typeof body === 'string' ? body : { share: 10, ...body, ...('edits' in body && typeof body.edits === 'object' && body.edits && !Array.isArray(body.edits) && Object.keys(body.edits).length <= 200 && { edits: { 'C#': { counts: 'always' }, ...body.edits } }) };
    const r = await put(whole);
    expect(r.status).toBe(400);
    expect(dump()).toBe(before);
  });

  it.each<[string, string, object]>([
    ['a blank name', '  \n', { kind: 'tool' }],
    ['a name too long', 'x'.repeat(81), { kind: 'tool' }],
    ['a future year', 'C#', { lastYear: YEAR + 1 }],
    ['a year before 1970', 'C#', { lastYear: 1969 }],
    ['an unknown key in the edit', 'CI/CD', { counts: 'never', years: 3 }],
    ['an empty edit', 'C*', {}],
  ])('names the skill refused for %s', async (_n, name, edit) => {
    const r = await put({ edits: { Fine: { kind: 'tool' }, [name]: edit } });
    expect(r.status).toBe(400);
    expect(r.body.message.startsWith(JSON.stringify(name))).toBe(true);
  });

  it('takes the bounds themselves', async () => {
    const d = await saved({ window: 30, share: 100, edits: { ['x'.repeat(80)]: { kind: 'tool', lastYear: YEAR }, 'C#': { lastYear: 1970 } } });
    expect(d.settings).toMatchObject({ window: 30, share: 100, mode: 'off' });
    expect((await saved({ window: 1, share: 0 })).settings).toMatchObject({ window: 1, share: 0, mode: 'off' });
    expect((await saved({ edits: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`s${i}`, { kind: 'tool' }])) })).skills).toHaveLength(LIST.length + 201);
  });

  it('names the skill that needs a kind', async () => {
    const r = await put({ edits: { 'Rust': { lastYear: 2020 } } });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('"Rust" is not in the list: give it a kind to add it');
  });

  it('is all or nothing when a later write fails', async () => {
    f.handle.sqlite.exec('DROP TABLE skill_matches'); // switching off clears the page texts, after the other writes
    const r = await put({ window: 9, edits: { 'C#': { counts: 'never' } }, mode: 'off' });
    expect(r.status).toBe(500);
    expect(db().select().from(skillList).get()).toMatchObject({ windowYears: 5, editsJson: '{}' });
  });

  it('switches the mode through the worker', async () => {
    const a = job();
    seedMatch(a);
    db().update(skillMatches).set({ pageText: 'PAGE' }).run();
    expect((await saved({ mode: 'on' })).settings.mode).toBe('on');
    expect((await saved({ mode: 'off' })).settings.mode).toBe('off');
    expect(db().select().from(skillMatches).get()!.pageText).toBeNull();
  });

  it.each(['{{', '[]', '{"c#":{}}'])('unreadable stored edits (%s): GET answers, an edit is refused, the rest still works', async (editsJson) => {
    putList(f.handle, { editsJson });
    const a = job({ score: 5 });
    seedMatch(a);
    const msg = 'Your saved skill edits cannot be read';
    const d = await get('/skills');
    expect(d.list.error).toBe(msg);
    expect(d.skills).toHaveLength(LIST.length);
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ error: msg, result: { score: 5 } });
    const before = dump();
    const r = await put({ window: 9, edits: { 'C#': null } });
    expect(r.status).toBe(409);
    expect(dump()).toBe(before);
    expect((await saved({ window: 9 })).settings.window).toBe(9);
    expect(db().select().from(skillList).get()!.editsJson).toBe(editsJson);
  });
});

describe('window and share (I6)', () => {
  it('change both numbers at once, with no model call', async () => {
    seedList();
    const a = job({ score: 5, breakdown: BREAKDOWN });
    seedMatch(a);
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ result: { score: 5, required: { matched: 1, total: 2 } }, aiSkills: 3 });
    expect(await shown(a)).toBe(5);
    await saved({ window: 30 });
    expect((await get(`/jobs/${a}/skills`)).result.score).toBe(10);
    expect(await shown(a)).toBe(9);
    await saved({ share: 50 });
    expect(await shown(a)).toBe(7.5);
    expect(modelCalls).toBe(0);
  });
});

describe('GET /jobs/:id/skills', () => {
  it('gives a finished match whole', async () => {
    seedList();
    const a = job({ score: 5, breakdown: BREAKDOWN });
    seedMatch(a);
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({
      reason: null, error: null, attempts: 1, source: 'page', matchedAt: new Date(f.clock.t).toISOString(), stale: false,
      result: { score: 5, limit: null, items: [{ name: 'Node.js', result: 'match' }, { name: 'Cobol', result: 'close' }] },
    });
  });

  const tool = (name: string) => skill(name, { kind: 'tool' });
  const gateOf = (name: string) => ({ name, options: [{ skill: name, match: 'no' as const, evidence: '', listSkill: null, proven: false }], similarOk: false, quote: name });
  const itemsOf = (...names: string[]) => ({ items: names.map((x) => item(x, 'no')) });
  it.each<[string, boolean, Partial<StoredMatch>, string[]?, ListSkill[]?]>([
    ['only general skills', true, itemsOf('communication', 'ownership'), ['PostgreSQL']],
    ['a technology of the read inside an option', false, itemsOf('PostgreSQL databases'), ['PostgreSQL']],
    ['a technology inside a longer word', true, itemsOf('Google Workspace'), ['Go']],
    ['a technology spelled another way', false, itemsOf('backend Node services'), ['NodeJS']],
    ['a technology before a full stop', false, itemsOf('we write Go.'), ['Go']],
    ['a technology beside a slash', false, itemsOf('AWS/Azure'), ['AWS']],
    ['every word of a technology', false, itemsOf('Ruby on Rails apps'), ['Ruby on Rails']],
    ['only one word of a technology', true, itemsOf('Ruby scripts'), ['Ruby on Rails']],
    ['a longer language name', true, itemsOf('C# services'), ['C'], []],
    ['a listed skill that is no practice', false, itemsOf('C# services'), [], [skill('C#', { kind: 'language' })]],
    ['a listed practice', true, itemsOf('CI/CD pipelines'), [], [skill('CI/CD', { kind: 'practice' })]],
    ['the technology in the second item only', false, itemsOf('ownership', 'Terraform'), [], [tool('Terraform')]],
    ['the technology as the main language', false, { ...itemsOf('ownership'), mainLanguage: gateOf('Elixir') }, ['Elixir']],
    ['the technology as the kind of work', false, { ...itemsOf('ownership'), kindOfWork: { ...gateOf('Kafka pipelines'), product: null } }, ['Kafka']],
    ['technologies with no words', true, itemsOf('ownership'), ['', ' () ', '.'], []],
    ['no items', false, { items: [], mainLanguage: gateOf('ownership') }, []],
    ['a full stop for a technology', true, itemsOf('ownership.'), ['.'], []],
    ['a plural technology', false, itemsOf('LLM'), ['LLMs']],
    ['a plural technology inside a longer option', false, itemsOf('LLM applications'), ['LLMs']],
    ['a plural option', false, itemsOf('REST APIs'), ['REST API']],
    ['an option inside the technology name', false, itemsOf('Kafka'), ['Apache Kafka']],
    ['a technology with a version', false, itemsOf('Python'), ['Python 3']],
    ['an option with a version', false, itemsOf('Python3 services'), ['Python']],
    ['an abbreviation in the technology name', false, itemsOf('AWS'), ['Amazon Web Services (AWS)']],
    ['Node JS for Node.js', false, itemsOf('Node JS'), ['Node.js']],
    ['Node.js for Node JS', false, itemsOf('Node.js'), ['Node JS']],
    ['a C++ standard', false, itemsOf('C++17'), ['C++']],
    ['a dotted platform', false, itemsOf('ASP.NET'), ['.NET']],
    ['a platform of a dotted technology', false, itemsOf('.NET'), ['ASP.NET']],
    ['a letter of a code review', true, itemsOf('Code review'), ['C'], []],
    ['a word that only starts like a technology', true, itemsOf('Restful sleep'), ['REST'], []],
    ['a digit that is part of a short name', true, itemsOf('EC regulations'), ['EC2'], []],
  ])('noTechnology for %s', async (_n, expected, reply, technologies = [], list = []) => {
    seedList({ listJson: JSON.stringify(list) });
    const a = job({ read: false, score: 5 });
    seedRead(a, technologies);
    seedMatch(a, { replyJson: JSON.stringify({ ...REPLY, ...reply }) });
    expect((await get(`/jobs/${a}/skills`)).noTechnology).toBe(expected);
  });

  it('has no noTechnology without a result', async () => {
    seedList();
    const a = job({ score: 5 });
    expect((await get(`/jobs/${a}/skills`)).noTechnology).toBe(false);
    seedMatch(a, { replyJson: JSON.stringify({ ...REPLY, items: [item('ownership')] }) });
    expect((await get(`/jobs/${a}/skills`)).noTechnology).toBe(true);
    seedList({ listJson: null, state: 'none' });
    expect((await get(`/jobs/${a}/skills`)).noTechnology).toBe(false);
  });

  it('says why a queued match waits: its error, else the AI pause', async () => {
    seedList();
    const [a, b] = [job(), job()];
    const waiting = async (id: number) => (await get(`/jobs/${id}/skills`)).waiting;
    seedMatch(a, { state: 'queued' });
    seedMatch(b, { state: 'queued', error: 'row words' });
    expect([await waiting(a), await waiting(b)]).toEqual([null, 'row words']);
    pauseAi();
    expect([await waiting(a), await waiting(b)]).toEqual([copy.waiting.claudePaused, 'row words']);
    for (const state of ['running', 'failed', 'done', 'none'] as const) {
      seedMatch(a, { state });
      seedMatch(b, { state, error: 'row words' });
      expect([await waiting(a), await waiting(b)]).toEqual([null, null]);
    }
    seedMatch(a, { state: 'queued' });
    seedList({ mode: 'off' });
    expect(await waiting(a)).toBeNull();
    seedList();
    setResume(null);
    expect(await waiting(a)).toBeNull();
    setResume(RESUME);
    seedList({ editsJson: '{{' });
    expect(await waiting(a)).toBeNull();
  });

  const quota = () => new APICallError({ message: 'out of quota', url: 'x', requestBodyValues: {}, data: { errorKind: 'rate_limit' } });

  it.each(['match', 'list'])('says every queued job is paused after an account error of the %s call', async (kind) => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    seedList(kind === 'list' ? { state: 'none', listJson: null } : {});
    const [a, b] = [job(), job()];
    seedMatch(a, { state: 'queued', replyJson: null, queuedAt: new Date(f.clock.t - 1000) });
    seedMatch(b, { state: 'queued', replyJson: null, error: 'older words' });
    if (kind === 'list') listError = quota();
    else matchError = quota();
    expect((await call('POST', `/jobs/${a}/skills`)).status).toBe(202); // already queued: this only wakes the worker
    await vi.waitFor(async () => expect((await get('/skills')).paused).toBe(true));
    const why = kind === 'list' ? db().select().from(skillList).get()!.error : db().select().from(skillMatches).where(eq(skillMatches.jobId, a)).get()!.error;
    expect(why).toBeTruthy();
    for (const id of [a, b]) expect(await get(`/jobs/${id}/skills`)).toMatchObject({ reason: 'paused', waiting: why });
    f.clock.t += app.get(SkillsService).retryMs + 1; // the hold is over
    const after = await get(`/jobs/${b}/skills`);
    expect([after.reason === 'paused', after.waiting]).toEqual([false, 'older words']);
  });

  it('never shows the list-failed code', async () => {
    seedList({ state: 'failed', listJson: null, error: 'list words', triedKey: KEY });
    const [a, b] = [job(), job()];
    const none = { state: 'failed' as const, replyJson: null, error: LIST_FAILED };
    seedMatch(a, none);
    const view = () => get(`/jobs/${a}/skills`);
    expect(await view()).toMatchObject({ reason: 'list failed', error: 'list words', waiting: null });
    expect((await get('/skills')).lastError).toBeNull();
    seedMatch(b, { ...none, error: 'row words', queuedAt: new Date(f.clock.t - 1000) });
    expect((await get('/skills')).lastError).toBe('row words'); // the newer list-failed row is passed over
    // Another text waits for its own list: the old error is not this one's.
    seedList({ state: 'failed', listJson: null, error: 'list words', triedKey: 'other' });
    expect(await view()).toMatchObject({ reason: 'list pending', error: null });
    // A good list queued the row again and kept the code.
    seedList();
    seedMatch(a, { ...none, state: 'queued' });
    expect(await view()).toMatchObject({ reason: 'queued', error: null, waiting: null });
    pauseAi();
    expect(await view()).toMatchObject({ reason: 'paused', error: null, waiting: copy.waiting.claudePaused });
    expect(JSON.stringify([await view(), await get('/skills')])).not.toContain(LIST_FAILED);
  });

  it.each<[string, Partial<typeof skillList.$inferInsert>, string]>([
    ['unreadable', { listJson: '{{' }, 'list pending'],
    ['missing', { listJson: null, state: 'none' }, 'list pending'],
    ['failed', { listJson: null, state: 'failed', error: 'list words', triedKey: KEY }, 'list failed'],
  ])('gives no result from a stored reply when the list is %s', async (_n, o, reason) => {
    seedList(o);
    const [a, b, c] = [job({ score: 5, breakdown: BREAKDOWN }), job({ score: 5 }), job({ score: 5 })];
    seedMatch(a);
    seedMatch(b, { state: 'failed' });
    seedMatch(c, { replyJson: '{{' });
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ reason, result: null, stale: false, error: o.error ?? null });
    expect((await get(`/jobs/${b}/skills`)).reason).toBe(reason);
    expect(await get(`/jobs/${c}/skills`)).toMatchObject({ reason: 'failed', error: 'The stored match cannot be read' });
  });

  type Seed = (id: number) => void;
  const off: Seed = () => seedList({ mode: 'off' });
  it.each<[string, string | null, Seed, { score?: number | null; read?: boolean }?]>([
    ['off', 'off', off],
    ['no settings row at all: on', 'not matched', () => db().delete(skillList).run()],
    ['no resume', 'no resume', () => (seedList(), setResume(null))],
    ['a queued job before the list is made', 'list pending', (id) => (seedList({ state: 'none', listJson: null }), seedMatch(id, { state: 'queued', replyJson: null }))],
    ['a queued job under another resume\'s list', 'list pending', (id) => (seedList({ resumeKey: 'other', resumeHash: 'other', state: 'failed' }), seedMatch(id, { state: 'queued', replyJson: null }))],
    ['a failed list', 'list failed', (id) => (seedList({ state: 'failed', listJson: null, triedKey: KEY }), seedMatch(id, { state: 'queued', replyJson: null }))],
    ['queued', 'queued', (id) => (seedList(), seedMatch(id, { state: 'queued', replyJson: null }))],
    ['running', 'running', (id) => (seedList(), seedMatch(id, { state: 'running', replyJson: null }))],
    ['failed', 'failed', (id) => (seedList(), seedMatch(id, { state: 'failed', replyJson: null }))],
    ['an unreadable reply', 'failed', (id) => (seedList(), seedMatch(id, { replyJson: '{{' }))],
    ['a reply of another shape', 'failed', (id) => (seedList(), seedMatch(id, { replyJson: '{"items":1}' }))],
    ['done with no reply', 'failed', (id) => (seedList(), seedMatch(id, { replyJson: null }))],
    ['no skills listed', 'no skills listed', (id) => (seedList(), seedMatch(id, { replyJson: JSON.stringify({ ...REPLY, items: [] }) }))],
    ['not scored yet', 'not scored yet', () => seedList(), { score: null }],
    ['not scored and no read', 'not scored yet', () => seedList(), { score: null, read: false }],
    ['not matched', 'not matched', () => seedList()],
    ['a row that was never queued', 'not matched', (id) => (seedList(), seedMatch(id, { state: 'none', replyJson: null }))],
  ])('%s -> %s', async (_n, reason, seed, o = {}) => {
    const a = job({ score: 5, ...o });
    seed(a);
    const before = dump();
    expect((await get(`/jobs/${a}/skills`)).reason).toBe(reason);
    await get('/skills');
    expect(dump()).toBe(before);
  });

  it('says paused for a queued job while the pipeline is paused', async () => {
    seedList({ state: 'none', listJson: null });
    const a = job();
    seedMatch(a, { state: 'queued', replyJson: null });
    vi.spyOn(app.get(PipelineService), 'state').mockReturnValue({ aiPaused: { kind: 'ai_quota', message: 'm' } } as ReturnType<PipelineService['state']>);
    expect((await get(`/jobs/${a}/skills`)).reason).toBe('paused');
  });

  it('gives the error of the row, else of the list, and says when a stored reply cannot be read', async () => {
    seedList({ state: 'failed', listJson: null, error: 'list words', triedKey: KEY });
    const [a, b] = [job(), job()];
    seedMatch(a, { state: 'queued', replyJson: null, attempts: 0, readRunId: null, resumeKey: null, source: null, matchedAt: null }); // never matched
    seedMatch(b, { state: 'failed', replyJson: null, attempts: 2, error: 'row words' });
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ reason: 'list failed', error: 'list words', attempts: 0, result: null, stale: false });
    expect(await get(`/jobs/${b}/skills`)).toMatchObject({ reason: 'failed', error: 'row words', attempts: 2 });
    expect(await get(`/jobs/${job({ score: 5 })}/skills`)).toMatchObject({ reason: 'not matched', error: null }); // the list's error is not this job's
    seedList();
    seedMatch(b, { replyJson: '{{', error: null });
    expect(await get(`/jobs/${b}/skills`)).toMatchObject({ error: 'The stored match cannot be read', result: null });
  });

  it('keeps the old result while a new match is queued, and marks it stale after a new read or resume', async () => {
    seedList();
    const [a, b] = [job(), job()];
    seedMatch(a, { state: 'queued' });
    seedMatch(b);
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ reason: 'queued', stale: false, result: { score: 5 } });
    seedRead(a);
    expect((await get(`/jobs/${a}/skills`)).stale).toBe(true);
    expect((await get(`/jobs/${b}/skills`)).stale).toBe(false);
    setResume('another resume');
    expect((await get(`/jobs/${b}/skills`)).stale).toBe(false); // the stored list is still the one it was made for
    seedList({ resumeKey: 'other' });
    expect((await get(`/jobs/${b}/skills`)).stale).toBe(true);
  });

  it('404s an unknown job and 400s a bad id, on GET and POST, before any write', async () => {
    seedList();
    const before = dump();
    for (const method of ['GET', 'POST']) {
      expect((await call(method, '/jobs/999/skills')).status).toBe(404);
      expect((await call(method, '/jobs/abc/skills')).status).toBe(400);
    }
    expect(dump()).toBe(before);
  });
});

describe('POST /jobs/:id/skills', () => {
  it('202 with the job queued, then the worker matches it', async () => {
    seedList();
    const [a, b] = [job({ score: 5 }), job({ score: 5 })];
    const r = await call('POST', `/jobs/${a}/skills`);
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ reason: 'queued', attempts: 0, result: null });
    await vi.waitFor(async () => expect((await get(`/jobs/${a}/skills`)).result).not.toBeNull());
    expect(modelCalls).toBe(1); // the counter the I6 test reads can see a call
    expect((await get(`/jobs/${b}/skills`)).reason).toBe('not matched');
  });

  it.each<[string, string, () => void, { read?: boolean }?]>([
    ['off', 'off', () => seedList({ mode: 'off' })],
    ['no resume', 'no resume', () => (seedList(), setResume(' \n'))],
    ['no finished read', 'no finished read', () => seedList(), { read: false }],
  ])('409 when %s, and nothing is written', async (_n, message, seed, o = {}) => {
    const a = job(o);
    seed();
    const before = dump();
    const r = await call('POST', `/jobs/${a}/skills`);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe(message);
    expect(dump()).toBe(before);
  });

  it('matches a failed job again, its error gone', async () => {
    seedList();
    const a = job({ score: 5 });
    seedMatch(a, { state: 'failed', replyJson: null, attempts: 2, error: 'row words' });
    const r = await call('POST', `/jobs/${a}/skills`);
    expect([r.status, r.body]).toMatchObject([202, { reason: 'queued', attempts: 0, error: null, waiting: null }]);
    await vi.waitFor(async () => expect(await get(`/jobs/${a}/skills`)).toMatchObject({ reason: null, error: null }));
  });

  it('tries a failed list again, and then matches', async () => {
    seedList({ state: 'failed', listJson: null, error: 'list words', triedKey: KEY });
    const [a, b] = [job({ score: 5 }), job({ score: 5 })];
    for (const id of [a, b]) seedMatch(id, { state: 'failed', replyJson: null, error: LIST_FAILED });
    const r = await call('POST', `/jobs/${a}/skills`);
    expect([r.status, r.body]).toMatchObject([202, { reason: 'list pending', error: null, waiting: null }]);
    await vi.waitFor(async () => expect((await get(`/jobs/${a}/skills`)).result).not.toBeNull());
    await vi.waitFor(async () => expect((await get(`/jobs/${b}/skills`)).result).not.toBeNull()); // the other one too
  });

  it('409 with unreadable stored edits, and nothing is queued', async () => {
    seedList({ editsJson: '{{' });
    const a = job();
    const before = dump();
    const r = await call('POST', `/jobs/${a}/skills`);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('Your saved skill edits cannot be read');
    expect(dump()).toBe(before);
  });

  it('409 when the read\'s stored output cannot be read', async () => {
    seedList();
    const a = job({ read: false });
    seedRun(f, { jobId: a, kind: 'read', state: 'done', outputRaw: '{{' });
    expect((await call('POST', `/jobs/${a}/skills`)).status).toBe(409);
    expect(db().select().from(skillMatches).where(eq(skillMatches.jobId, a)).get()).toBeUndefined();
  });
});

describe('the list and its sources', () => {
  const read = () => call('POST', '/skills/read');
  const failedSeed = { state: 'failed' as const, error: 'list words' };

  it('202 on Read again, and the list is read and dated', async () => {
    seedList();
    const r = await read();
    expect(r.status).toBe(202);
    expect(r.body.list.state).toBe('none');
    await vi.waitFor(async () => expect((await get('/skills')).list).toMatchObject({ state: 'done', madeAt: new Date(f.clock.t).toISOString(), changed: [] }));
    expect(modelCalls).toBe(1);
  });

  it('Stop and Undo answer 200 with the data, and 409 with why when there is nothing to do', async () => {
    const prev = { list: [skill('Cobol')], resumeKey: KEY, resumeHash: hashOf(RESUME), linkedinHash: null, madeAt: null };
    seedList({ state: 'running', prevJson: JSON.stringify(prev) });
    const stopped = await call('POST', '/skills/stop');
    expect([stopped.status, stopped.body.list.held]).toEqual([200, 'stopped']);
    expect(await call('POST', '/skills/stop')).toMatchObject({ status: 409, body: { message: 'There is no read to stop' } });
    const undone = await call('POST', '/skills/undo');
    expect([undone.status, undone.body.list.held, undone.body.skills.map((s: { name: string }) => s.name)]).toEqual([200, 'undone', ['Cobol']]);
    expect(undone.body.list.madeAt).toBeNull(); // a list from before the date was stored stays without one
    expect(await call('POST', '/skills/undo')).toMatchObject({ status: 409, body: { message: 'There is nothing to undo' } });
  });

  it.each<[string, () => void]>([
    ['off', () => seedList({ mode: 'off' })],
    ['no resume', () => (seedList(), setResume(' \n'))],
  ])('409 %s on Read again, and nothing is written', async (message, seed) => {
    seed();
    const before = dump();
    const r = await read();
    expect([r.status, r.body.message]).toEqual([409, message]);
    expect(dump()).toBe(before);
  });

  it('shows the error only for the texts as they are', async () => {
    seedList({ ...failedSeed, triedKey: KEY });
    expect((await get('/skills')).list).toMatchObject({ state: 'failed', error: 'list words' });
    seedList({ ...failedSeed, triedKey: 'other' });
    expect((await get('/skills')).list).toMatchObject({ state: 'done', error: null });
    seedList({ ...failedSeed, triedKey: 'other', listJson: null });
    expect((await get('/skills')).list).toMatchObject({ state: 'none', error: null });
  });

  it('says which texts changed since the list was made', async () => {
    seedList({ resumeHash: hashOf(RESUME), linkedinHash: hashOf('mine') });
    expect((await get('/skills')).list.changed).toEqual(['linkedin']);
    setResume('another');
    expect((await get('/skills')).list.changed).toEqual(['resume', 'linkedin']);
  });

  it('a queued job under a changed text with auto off is queued, not waiting for a list', async () => {
    seedList({ resumeHash: hashOf(RESUME), autoResume: false });
    setResume('another');
    const a = job();
    seedMatch(a, { state: 'queued', replyJson: null });
    expect((await get(`/jobs/${a}/skills`)).reason).toBe('queued');
  });

  it('a blank text is none', async () => {
    seedList({ resumeHash: null }); // so the present texts are named
    db().update(profile).set({ resumeText: ' \n', linkedinText: 'mine' }).run();
    expect((await get('/skills')).list.sources).toEqual({ resume: false, linkedin: true });
  });

  it('a queued job after a failed list call: queued with a stored list, and no old error without one', async () => {
    seedList({ ...failedSeed, triedKey: KEY });
    const a = job();
    seedMatch(a, { state: 'queued', replyJson: null });
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ reason: 'queued', error: null });
    seedList({ ...failedSeed, triedKey: 'other', listJson: null });
    expect(await get(`/jobs/${a}/skills`)).toMatchObject({ reason: 'list pending', error: null });
  });

  it('saves the switches; turning one on reads a text that changed meanwhile', async () => {
    seedList({ resumeHash: hashOf('before'), autoResume: false });
    expect((await saved({ autoLinkedin: false })).settings).toMatchObject({ autoResume: false, autoLinkedin: false });
    expect(modelCalls).toBe(0);
    expect((await saved({ autoResume: true })).settings).toMatchObject({ autoResume: true, autoLinkedin: false });
    await vi.waitFor(() => expect(modelCalls).toBe(1));
  });
});

describe('the list: sources, the hold and Read again', () => {
  it('names the sources the list was made from, else the texts there are', async () => {
    seedList({ resumeHash: hashOf(RESUME), linkedinHash: hashOf('gone since') });
    expect((await get('/skills')).list.sources).toEqual({ resume: true, linkedin: true });
    seedList({ resumeHash: null, linkedinHash: hashOf('mine') });
    expect((await get('/skills')).list.sources).toEqual({ resume: false, linkedin: true });
    seedList({ resumeHash: null, linkedinHash: null });
    expect((await get('/skills')).list.sources).toEqual({ resume: true, linkedin: false });
    seedList({ resumeHash: null, linkedinHash: hashOf('mine'), listJson: null });
    expect((await get('/skills')).list.sources).toEqual({ resume: true, linkedin: false });
  });

  it('names no source once both texts are gone, whatever the list was made from', async () => {
    seedList({ resumeHash: hashOf(RESUME), linkedinHash: hashOf('gone since') });
    setResume(' \n');
    expect((await get('/skills')).list.sources).toEqual({ resume: false, linkedin: false });
  });

  it('is paused and shows the list error while an account error holds the calls', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    seedList();
    listError = new APICallError({ message: 'please log in', url: 'x', requestBodyValues: {}, data: { errorKind: 'rate_limit' } });
    expect((await call('POST', '/skills/read')).status).toBe(202);
    await vi.waitFor(async () => expect((await get('/skills')).paused).toBe(true));
    const d = await get('/skills');
    expect(d.list.error).toEqual(expect.any(String));
    f.clock.t += 600_000;
    expect(await get('/skills')).toMatchObject({ paused: false, list: { error: null } });
  });

  it('does not show an older text\'s failure during a hold', async () => {
    seedList({ state: 'failed', error: 'old words', triedKey: 'other' });
    vi.spyOn(app.get(SkillsService), 'held').mockReturnValue(true);
    expect(await get('/skills')).toMatchObject({ paused: true, list: { error: null } });
  });

  it('a match is stale once its list was read again', async () => {
    const at = new Date(f.clock.t);
    seedList({ madeAt: at });
    const a = job();
    seedMatch(a);
    expect((await get(`/jobs/${a}/skills`)).stale).toBe(false);
    seedList({ madeAt: new Date(f.clock.t + 1) });
    expect((await get(`/jobs/${a}/skills`)).stale).toBe(true);
  });

  it('409 on Read again with unreadable stored edits, and nothing is written', async () => {
    seedList({ editsJson: '{{' });
    const before = dump();
    const r = await call('POST', '/skills/read');
    expect([r.status, r.body.message]).toEqual([409, 'Your saved skill edits cannot be read']);
    expect(dump()).toBe(before);
  });
});

it('after an account error, shows every waiting job by the AI, not only the one that failed', async () => {
  seedList();
  const [a, b] = [job({ score: 5 }), job({ score: 5 })];
  seedMatch(a, { state: 'queued', replyJson: null });
  seedMatch(b, { state: 'queued', replyJson: null });
  expect(await get(`/jobs/${b}`)).toMatchObject({ score: null, matching: true });
  vi.spyOn(app.get(SkillsService), 'held').mockReturnValue(true);
  expect(await get(`/jobs/${b}`)).toMatchObject({ score: 5 });
  vi.restoreAllMocks();
  vi.spyOn(app.get(PipelineService), 'state').mockReturnValue({ aiPaused: { kind: 'unknown', message: 'paused' }, inFlightAi: 0 });
  expect(await get(`/jobs/${b}`)).toMatchObject({ score: 5 });
});
