import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../app/configure';
import { Test } from '@nestjs/testing';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BREAKDOWN_KEYS } from '@jh/shared';
import { profile, skillList } from '../db/schema';
import { DB } from '../db/tokens';
import { openDb, type DbHandle } from '../db/db';
import { PipelineService } from '../pipeline/pipeline.service';
import { ProfileController } from './profile.controller';
import { PROFILE_HOME, ProfileService } from './profile.service';

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
const pipe = { resumeAi: vi.fn(), enqueue: vi.fn() };
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-profc-'));
  handle = await openDb(home);
  const mod = await Test.createTestingModule({
    controllers: [ProfileController],
    providers: [
      ProfileService,
      { provide: DB, useValue: handle },
      { provide: PipelineService, useValue: pipe },
      { provide: PROFILE_HOME, useValue: home },
    ],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  handle.close();
  rmSync(home, { recursive: true, force: true });
  vi.clearAllMocks();
});

const json = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-job-hunt': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const upload = async (name: string, bytes: Buffer, field = 'file', path = 'profile/resume') => {
  const f = new FormData();
  f.append(field, new Blob([new Uint8Array(bytes)]), name);
  const r = await fetch(`${base}/${path}`, { method: 'POST', headers: { 'x-job-hunt': '1' }, body: f });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : undefined };
};
const PDF = readFileSync(join(__dirname, '../test/fixtures/job.pdf'));

describe('routes', () => {
  it('GET /profile', async () => {
    expect((await json('GET', '/profile')).body).toMatchObject({ preferences: {}, version: 1, staleCount: 0 });
  });

  it('PUT /profile validates: bad preferences and non-string resumeText -> 400; good -> new GET', async () => {
    expect((await json('PUT', '/profile', { preferences: { workMode: 'nope' } })).status).toBe(400);
    expect((await json('PUT', '/profile', { resumeText: 5 })).status).toBe(400);
    expect((await json('PUT', '/profile', { resumeText: 'cv' })).body.version).toBe(2);
    expect((await json('PUT', '/profile', { resumeText: 'cv' })).body.version).toBe(2);
  });

  it('closedEveryHours reads 24, PUT and PATCH save 12-168 or null (off) without a version bump, and a stale expect is 409', async () => {
    const read = async () => (await json('GET', '/profile')).body;
    expect((await read()).closedEveryHours).toBe(24);
    const p = await json('PATCH', '/profile', { closedEveryHours: 72 });
    expect(p.body).toMatchObject({ closedEveryHours: 72, version: 1, replaced: { closedEveryHours: 24 } });
    const undo = await json('PATCH', '/profile', { closedEveryHours: 12, expect: { closedEveryHours: 24 } });
    expect(undo.status).toBe(409);
    expect(await read()).toMatchObject({ closedEveryHours: 72, version: 1 });
    expect((await json('PATCH', '/profile', { closedEveryHours: null })).body).toMatchObject({ closedEveryHours: null, replaced: { closedEveryHours: 72 } });
    expect((await json('PATCH', '/profile', { closedEveryHours: 168, expect: { closedEveryHours: null } })).body.closedEveryHours).toBe(168);
    expect((await json('PUT', '/profile', { closedEveryHours: 12 })).body).toMatchObject({ closedEveryHours: 12, version: 1 });
    for (const method of ['PUT', 'PATCH']) expect((await json(method, '/profile', { closedEveryHours: 5 })).status).toBe(400);
    expect((await json('PUT', '/profile', { closedEveryHours: null })).body.closedEveryHours).toBeNull();
    expect((await json('PUT', '/profile', {})).body.closedEveryHours).toBeNull(); // not sent: left as it is
  });

  it('PUT rejects below 11 with 400; a valid autoDismiss is saved', async () => {
    expect((await json('PUT', '/profile', { autoDismiss: { enabled: true, below: 6 } })).status).toBe(400); // quiet is required
    expect((await json('PUT', '/profile', { autoDismiss: { enabled: true, below: 11, quiet: false } })).status).toBe(400);
    expect((await json('GET', '/profile')).body.autoDismiss).toEqual({ enabled: false, below: 6, quiet: false });
    const ok = await json('PUT', '/profile', { autoDismiss: { enabled: true, below: 7, quiet: false } });
    expect(ok.body).toMatchObject({ autoDismiss: { enabled: true, below: 7, quiet: false }, version: 1 });
  });

  it('PUT dupAuto: min 49 and 101 and a non-whole min are 400 and nothing is saved; 50 and a switch round-trip through GET', async () => {
    for (const min of [49, 101, 85.5]) expect((await json('PUT', '/profile', { dupAuto: { enabled: true, min } })).status).toBe(400);
    expect((await json('GET', '/profile')).body.dupAuto).toEqual({ enabled: true, min: 85 });
    const ok = await json('PUT', '/profile', { dupAuto: { enabled: false, min: 50 } });
    expect(ok.body).toMatchObject({ dupAuto: { enabled: false, min: 50 }, version: 1 });
    expect((await json('GET', '/profile')).body).toMatchObject({ dupAuto: { enabled: false, min: 50 }, dupAnswers: [] });
  });

  it('PUT /profile scoreWeights: all six save and come back; a partial map or a seventh key is refused', async () => {
    const six = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
    expect((await json('GET', '/profile')).body.scoreWeights).toEqual(six); // nothing stored yet reads all 1
    const saved = { ...six, skills: 3, pay: 0.5, bonus_equity: 5, culture: 2.5 };
    const ok = await json('PUT', '/profile', { scoreWeights: saved });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ scoreWeights: saved, version: 1 }); // invariant 3: a weight save does not bump the version
    expect((await json('GET', '/profile')).body.scoreWeights).toEqual(saved);
    // All six are required: one key alone is refused, and the stored weights are unchanged.
    const partial = await json('PUT', '/profile', { scoreWeights: { pay: 2 } });
    expect(partial.status).toBe(400);
    expect(partial.body.message).toBe('scoreWeights.skills: Invalid input: expected number, received undefined');
    // Strict at both levels: a seventh weight key and an unknown body key are refused, never stripped and stored.
    const extra = await json('PUT', '/profile', { scoreWeights: { ...six, growth: 1 } });
    expect(extra.status).toBe(400);
    expect(extra.body.message).toBe('scoreWeights: Unrecognized key: "growth"');
    expect((await json('PUT', '/profile', { scoreWeights: six, note: 'x' })).body.message).toBe('Unrecognized key: "note"');
    expect((await json('GET', '/profile')).body.scoreWeights).toEqual(saved);
  });

  // One arm per key: a body missing exactly one key is refused, so making any single key optional is caught.
  it.each(BREAKDOWN_KEYS)('PUT /profile scoreWeights: missing only %s is 400 (all six are required)', async (key) => {
    const six = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
    const r = await json('PUT', '/profile', { scoreWeights: Object.fromEntries(Object.entries(six).filter(([k]) => k !== key)) });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe(`scoreWeights.${key}: Invalid input: expected number, received undefined`);
    expect((await json('GET', '/profile')).body.scoreWeights).toEqual(six); // nothing stored
  });

  it('PUT /profile scoreWeights: off the 0.5 step, out of range, or a wrong type is 400 and nothing is stored', async () => {
    const six = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
    const offStep = await json('PUT', '/profile', { scoreWeights: { ...six, skills: 0.3 } });
    expect(offStep.status).toBe(400);
    expect(offStep.body.message).toBe('scoreWeights.skills: Invalid number: must be a multiple of 0.5');
    // No Infinity arm: JSON.stringify(Infinity) is null, so it would repeat the null arm over HTTP.
    for (const bad of [{ ...six, skills: 5.5 }, { ...six, skills: -0.5 }, { ...six, skills: '2' }, { ...six, skills: null }])
      expect((await json('PUT', '/profile', { scoreWeights: bad })).status).toBe(400);
    expect((await json('GET', '/profile')).body.scoreWeights).toEqual(six);
  });

  it('PUT /profile application details: a save keeps the version, a bad value or a setting that is gone is 400', async () => {
    expect((await json('PUT', '/profile', { apply: { gender: 'x' } })).status).toBe(400);
    for (const gone of [{ applyStop: 'always' }, { applyReviewAt: 'end' }, { applyKeepOpenMin: 10 }]) expect((await json('PUT', '/profile', gone)).status).toBe(400);
    const v = (await json('GET', '/profile')).body.version;
    expect((await json('PUT', '/profile', { apply: { city: 'Austin' } })).body).toMatchObject({ apply: { city: 'Austin' }, version: v });
  });

  it('PUT /profile toolCalls: 1 and 50 save and read back; 0, 51, 8.5, a string and null are 400 naming the field', async () => {
    expect((await json('GET', '/profile')).body.toolCalls).toBe(8);
    for (const n of [1, 50]) {
      expect((await json('PUT', '/profile', { toolCalls: n })).body.toolCalls).toBe(n);
      expect((await json('GET', '/profile')).body.toolCalls).toBe(n);
    }
    for (const bad of [0, 51, 8.5, '8', null]) {
      const r = await json('PUT', '/profile', { toolCalls: bad });
      expect(r.status).toBe(400);
      expect(r.body.message).toBe('toolCalls: Enter a whole number of calls from 1 to 50.');
    }
    expect((await json('GET', '/profile')).body.toolCalls).toBe(50);
  });
  it('PUT /profile essayInstructions: saves trimmed, blank becomes null, 2,001 after the trim is a 400 with a plain message', async () => {
    expect((await json('GET', '/profile')).body.essayInstructions).toBeNull();
    const v = (await json('GET', '/profile')).body.version;
    expect((await json('PUT', '/profile', { essayInstructions: '  Keep it short.  ' })).body).toMatchObject({ essayInstructions: 'Keep it short.', version: v });
    expect((await json('GET', '/profile')).body.essayInstructions).toBe('Keep it short.');
    expect((await json('PUT', '/profile', { essayInstructions: '  \n ' })).body.essayInstructions).toBeNull();
    expect((await json('PUT', '/profile', { essayInstructions: 'a'.repeat(2000) })).body.essayInstructions).toBe('a'.repeat(2000));
    const bad = await json('PUT', '/profile', { essayInstructions: `  ${'a'.repeat(2001)}  ` });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('Essay instructions can be at most 2000 characters.');
    expect((await json('GET', '/profile')).body.essayInstructions).toBe('a'.repeat(2000)); // the refused write stored nothing
    expect((await json('PUT', '/profile', { essayInstructions: 5 } as never)).status).toBe(400);
  });

  it('PATCH /profile essayInstructions on its own saves; a PATCH of another field leaves it alone', async () => {
    expect((await json('PATCH', '/profile', { essayInstructions: 'New words.' })).body.essayInstructions).toBe('New words.');
    expect((await json('PATCH', '/profile', { autoDismiss: { enabled: true, below: 7, quiet: false } })).body.essayInstructions).toBe('New words.');
    expect((await json('GET', '/profile')).body.essayInstructions).toBe('New words.');
  });

  it('PUT /profile useLearned: a boolean saves; anything else is 400', async () => {
    expect((await json('PUT', '/profile', { useLearned: false })).body.useLearned).toBe(false);
    expect((await json('PUT', '/profile', { useLearned: 'no' })).status).toBe(400);
    expect((await json('GET', '/profile')).body.useLearned).toBe(false);
  });

  it('PUT learnRuleMin 1 and 10 save; 0, 11 and 2.5 are 400', async () => {
    const stored = () => handle.db.select({ n: profile.learnRuleMin }).from(profile).get()!.n;
    for (const n of [1, 10]) {
      expect((await json('PUT', '/profile', { learnRuleMin: n })).status).toBe(200);
      expect(stored()).toBe(n);
    }
    for (const n of [0, 11, 2.5]) expect((await json('PUT', '/profile', { learnRuleMin: n })).status).toBe(400);
    expect(stored()).toBe(10);
    const v = (await json('GET', '/profile')).body.version;
    await json('PUT', '/profile', { learnRuleMin: 3 });
    expect((await json('GET', '/profile')).body.version).toBe(v); // no version bump
  });

  it('PUT /profile homeCity: a listed city saves; an unlisted one is 400 and not stored', async () => {
    expect((await json('PUT', '/profile', { homeCity: 'Denver, CO' })).status).toBe(200);
    expect((await json('GET', '/profile')).body.homeCity).toBe('Denver, CO');
    expect((await json('PUT', '/profile', { homeCity: 'Atlantis' })).status).toBe(400);
    expect((await json('GET', '/profile')).body.homeCity).toBe('Denver, CO');
    expect((await json('PUT', '/profile', { homeCity: null })).status).toBe(200);
    expect((await json('GET', '/profile')).body.homeCity).toBeNull();
  });

  it('POST /profile/resume: pdf ok; txt -> 400 with the copy; missing file field -> 400', async () => {
    const ok = await upload('cv.pdf', PDF);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ resumeFile: 'cv.pdf', version: 2 });
    expect(await upload('cv.txt', Buffer.from('hello'))).toMatchObject({ status: 400, body: { message: 'Upload a PDF or Word file.' } });
    expect((await upload('cv.pdf', PDF, 'other')).status).toBe(400);
  });

  it('POST /profile/resume over 10 MB -> 413 and the previous resume is unchanged', async () => {
    await upload('cv.pdf', PDF);
    const before = await json('GET', '/profile');
    const big = await upload('big.pdf', Buffer.alloc(10 * 1024 * 1024 + 1));
    expect(big.status).toBe(413);
    expect(await json('GET', '/profile')).toEqual(before);
    expect(readdirSync(join(home, 'resume'))).toEqual(['cv.pdf']);
  });

  it('POST /profile/linkedin: a LinkedIn Save-to-PDF becomes the LinkedIn text (file not kept); txt -> 400', async () => {
    const ok = await upload('Profile.pdf', PDF, 'file', 'profile/linkedin');
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ version: 2, resumeFile: null });
    expect((await json('GET', '/profile/linkedin-text')).body.text).toContain('Engineer');
    expect(existsSync(join(home, 'resume'))).toBe(false);
    expect(await upload('p.txt', Buffer.from('hello'), 'file', 'profile/linkedin')).toMatchObject({ status: 400, body: { message: 'Upload a PDF or Word file.' } });
    expect((await upload('p.pdf', PDF, 'other', 'profile/linkedin')).status).toBe(400);
  });

  it('PUT /profile linkedinText: pasted text is stored and trimmed; blank or null removes it; non-string -> 400', async () => {
    const put = await json('PUT', '/profile', { linkedinText: '  Staff engineer at Acme  ' });
    expect(put.body).toMatchObject({ version: 2 });
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: 'Staff engineer at Acme' });
    expect((await json('PUT', '/profile', { linkedinText: '   ' })).body).toMatchObject({ version: 3 });
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    await json('PUT', '/profile', { linkedinText: 'x' });
    await json('PUT', '/profile', { linkedinText: null });
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    expect((await json('PUT', '/profile', { linkedinText: 5 })).status).toBe(400);
  });

  it('LinkedIn text up to 50,000 characters saves even as 3-byte characters (over the 100 KB default body); 50,001 -> 400 with the limit', async () => {
    expect((await json('PUT', '/profile', { linkedinText: '€'.repeat(50_000) })).status).toBe(200);
    expect((await json('GET', '/profile/linkedin-text')).body.text).toHaveLength(50_000);
    expect(await json('PUT', '/profile', { linkedinText: 'a'.repeat(50_001) })).toMatchObject({ status: 400, body: { message: 'linkedinText: LinkedIn text can be at most 50,000 characters.' } });
  });

  it('POST /profile/linkedin/import is gone (404): the browser import no longer exists', async () => {
    expect((await json('POST', '/profile/linkedin/import')).status).toBe(404);
  });

  it('GET /profile/linkedin-text -> {text:null} before any text, the saved text after', async () => {
    expect((await json('GET', '/profile/linkedin-text')).body).toEqual({ text: null });
    await json('PUT', '/profile', { linkedinText: 'Ada Lovelace profile text' });
    const r = await json('GET', '/profile/linkedin-text');
    expect(r.status).toBe(200);
    expect(typeof r.body.text).toBe('string');
    expect(r.body.text.length).toBeGreaterThan(0);
    expect(r.body.text).toBe('Ada Lovelace profile text');
  });

  it('POST /jobs/rescore-stale with fewer seen than would run -> 409 with the count, nothing queued', async () => {
    vi.spyOn(app.get(ProfileService) as unknown as { staleAndUnscored: () => { stale: number[]; unscored: number[] } }, 'staleAndUnscored').mockReturnValue({ stale: [1, 2], unscored: [] });
    expect(await json('POST', '/jobs/rescore-stale', { seen: 1 })).toMatchObject({ status: 409, body: { message: '2 jobs need a new score now.' } });
    expect(pipe.enqueue).not.toHaveBeenCalled();
  });

  it('POST /jobs/rescore-stale -> {queued}; POST /ai/resume -> resumeAi', async () => {
    expect((await json('POST', '/jobs/rescore-stale')).body).toEqual({ queued: 0 });
    expect((await json('POST', '/jobs/rescore-stale', { seen: 0 })).body).toEqual({ queued: 0 });
    expect((await json('POST', '/jobs/rescore-stale', { seen: 'all' })).status).toBe(400);
    expect((await json('POST', '/ai/resume')).status).toBe(201);
    expect(pipe.resumeAi).toHaveBeenCalledTimes(1);
  });
});

describe('POST jobs/stale-ok/all', () => {
  it('is a body-less 201 with the dismissed ids', async () => {
    expect(await json('POST', '/jobs/stale-ok/all')).toEqual({ status: 201, body: { ids: [] } });
  });
});


describe('PATCH /profile: only what changed', () => {
  const get = async () => (await json('GET', '/profile')).body;
  const PREFS = { minSalary: '100000', workMode: 'any', locations: ['Oslo'], titles: 'Staff', companySize: '', preferredTech: [], dealbreakers: ['onsite'], note: '' };
  const seed = () => json('PUT', '/profile', { preferences: PREFS, autoDismiss: { enabled: true, below: 5, quiet: true }, dupAuto: { enabled: true, min: 85 }, scoreWeights: Object.fromEntries(BREAKDOWN_KEYS.map((k) => [k, 1])) });

  it('two writers each keep the other\'s field, in every object', async () => {
    await seed();
    for (const body of [
      { preferences: { minSalary: '200000' } }, { preferences: { workMode: 'remote-only' } },
      { autoDismiss: { enabled: false } }, { autoDismiss: { below: 7 } },
      { dupAuto: { enabled: false } }, { dupAuto: { min: 90 } },
      { scoreWeights: { pay: 3 } }, { scoreWeights: { skills: 2 } },
    ]) expect((await json('PATCH', '/profile', body)).status).toBe(200);
    expect(await get()).toMatchObject({
      preferences: { ...PREFS, minSalary: '200000', workMode: 'remote-only' },
      autoDismiss: { enabled: false, below: 7, quiet: true }, dupAuto: { enabled: false, min: 90 },
      scoreWeights: { pay: 3, skills: 2, level: 1, location: 1, bonus_equity: 1, culture: 1 },
    });
  });

  it('answers the whole profile, and bumps the version only when the preferences change', async () => {
    await seed();
    const v = (await get()).version as number;
    expect((await json('PATCH', '/profile', { preferences: { minSalary: '100000' }, homeCity: null })).body).toMatchObject({ version: v, preferences: PREFS });
    expect((await json('PATCH', '/profile', { preferences: { note: 'x' } })).body.version).toBe(v + 1);
  });

  it('on a profile with no preferences yet, one field is stored with the rest at their defaults', async () => {
    const r = await json('PATCH', '/profile', { preferences: { titles: 'Staff' } });
    expect(r.body.preferences).toEqual({ minSalary: '', workMode: 'remote-or-hybrid', locations: [], titles: 'Staff', companySize: '', preferredTech: [], dealbreakers: [], note: '' });
  });

  it.each([
    [{ preferences: { minSalary: '190000', workMode: 'nope' } }],
    [{ preferences: { minSalary: '190000', nope: 1 } }],
    [{ autoDismiss: { quiet: true, below: 11 } }],
    [{ autoDismiss: { quiet: true, nope: 1 } }],
    [{ dupAuto: { enabled: false, min: 49 } }],
    [{ scoreWeights: { pay: 2, skills: 6 } }],
    [{ scoreWeights: { pay: 2, nope: 1 } }],
    [{ preferences: { minSalary: '190000' }, nope: 1 }],
    [{ preferences: { minSalary: '190000' }, learnRuleMin: 0 }],
  ])('%j is refused and the row stays as it was', async (body) => {
    await seed();
    const before = await get();
    expect((await json('PATCH', '/profile', body)).status).toBe(400);
    expect(await get()).toEqual(before);
  });

  const patch = (body: unknown) => json('PATCH', '/profile', body);

  it.each(['PATCH', 'PUT'])('%s refuses a lowest salary that is not an amount, by its reason, and stores nothing', async (method) => {
    await seed();
    const before = await get();
    const r = await json(method, '/profile', { preferences: { ...PREFS, dealbreakers: method === 'PATCH' ? { add: [], remove: [] } : [], minSalary: 'abc' } });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('Enter a yearly amount');
    expect(await get()).toEqual(before);
  });

  it('answers with the values it replaced, only for what was sent, and sending them back puts them back', async () => {
    await seed();
    const before = await get();
    const r = await patch({ preferences: { workMode: 'remote-only', dealbreakers: { add: ['Travel ', ' ONSITE'], remove: [] } }, autoDismiss: { enabled: false }, dupAuto: { min: 90 }, scoreWeights: { pay: 3 }, homeCity: null });
    expect(r.body.replaced).toEqual({ preferences: { workMode: 'any', dealbreakers: { add: [], remove: ['Travel'] } }, autoDismiss: { enabled: true }, dupAuto: { min: 85 }, scoreWeights: { pay: 1 }, homeCity: null });
    await patch(r.body.replaced);
    const after = await get();
    expect({ ...after, version: 0 }).toEqual({ ...before, version: 0 });
  });

  const share = () => handle.db.select().from(skillList).get()?.share;

  it('saves the share of skills with the weights, and sending the replaced values back undoes both', async () => {
    await seed();
    const v = (await get()).version as number;
    const r = await patch({ skillShare: 0, scoreWeights: { pay: 3 } });
    expect([r.status, share()]).toEqual([200, 0]);
    expect(r.body).toMatchObject({ version: v, scoreWeights: { pay: 3 }, replaced: { skillShare: 80, scoreWeights: { pay: 1 } } });
    expect(handle.db.select().from(skillList).get()!.mode).toBe('on'); // the row it made reads as a missing one did
    expect((await patch({ skillShare: 100 })).body.replaced).toEqual({ skillShare: 0 });
    expect(share()).toBe(100);
    await patch(r.body.replaced);
    expect([share(), (await get()).scoreWeights.pay]).toEqual([80, 1]);
  });

  it.each([101, -1, 1.5, '50', null])('refuses a share of %j, and nothing is saved', async (skillShare) => {
    await seed();
    await patch({ skillShare: 40 });
    const before = await get();
    expect((await patch({ skillShare, scoreWeights: { pay: 3 } })).status).toBe(400);
    expect([share(), await get()]).toEqual([40, before]);
  });

  it('keeps the old share when the weights cannot be saved', async () => {
    await seed();
    await patch({ skillShare: 40 });
    handle.sqlite.exec("CREATE TRIGGER no_profile BEFORE UPDATE ON profile BEGIN SELECT RAISE(ABORT, 'no'); END");
    expect((await patch({ skillShare: 60, scoreWeights: { pay: 3 } })).status).toBe(500);
    expect(share()).toBe(40);
  });

  it('PUT does not take the share', async () => {
    expect((await json('PUT', '/profile', { skillShare: 50 })).status).toBe(400);
    expect(share()).toBeUndefined();
  });

  it('dealbreakers are added and removed one by one, so another writer\'s stay; case and spaces do not count', async () => {
    await seed();
    await patch({ preferences: { dealbreakers: { add: ['Travel'], remove: [] } } });
    await patch({ preferences: { dealbreakers: { add: [' No crypto ', 'travel', '  '], remove: [] } } });
    expect((await get()).preferences.dealbreakers).toEqual(['onsite', 'Travel', 'No crypto']);
    const r = await patch({ preferences: { dealbreakers: { add: [], remove: [' OnSite '] } } });
    expect(r.body.preferences.dealbreakers).toEqual(['Travel', 'No crypto']);
    expect(r.body.replaced.preferences.dealbreakers).toEqual({ add: ['onsite'], remove: [] });
  });

  it('a stored value that does not parse takes its default for the merge and blocks no neighbour', async () => {
    await seed();
    handle.db.update(profile).set({ prefsJson: JSON.stringify({ ...PREFS, workMode: 'nope', titles: null }), autoDismissBelow: 0, scoreWeights: JSON.stringify({ skills: 1, level: 1, location: 1, pay: 0.3, bonus_equity: 1, culture: 1 }) }).run();
    const r = await patch({ preferences: { minSalary: '300000' }, autoDismiss: { quiet: false }, scoreWeights: { skills: 2 } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ preferences: { ...PREFS, minSalary: '300000', workMode: 'remote-or-hybrid', titles: '' }, autoDismiss: { enabled: true, below: 6, quiet: false }, scoreWeights: { skills: 2, pay: 1 } });
  });

  it('only then: a group not sent keeps its stored value, and a bad value sent is refused by name', async () => {
    await seed();
    const stored = JSON.stringify({ ...PREFS, workMode: 'nope' });
    handle.db.update(profile).set({ prefsJson: stored }).run();
    await patch({ autoDismiss: { quiet: false } });
    expect(handle.db.select().from(profile).get()!.prefsJson).toBe(stored);
    const r = await patch({ preferences: { workMode: 'still-nope' } });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/^preferences\.workMode: /);
  });

  it.each([
    ['the low score filter', { autoDismiss: { enabled: false } }, { autoDismiss: { enabled: true } }, { autoDismiss: { enabled: false } }],
    ['no confirming', { autoDismiss: { quiet: false } }, { autoDismiss: { quiet: true } }, { autoDismiss: { quiet: false } }],
    ['the copy filter', { dupAuto: { enabled: false } }, { dupAuto: { enabled: true } }, { dupAuto: { enabled: false } }],
  ])('an Undo of %s names what it expects to replace: changed since, it is refused and nothing is stored', async (_n, mine, theirs, back) => {
    await seed();
    await patch(mine);
    await patch(theirs); // another tab, or the phone
    const r = await patch({ ...back, expect: mine });
    expect([r.status, r.body.message]).toEqual([409, 'This setting was changed somewhere else. Nothing was undone.']);
    expect(await get()).toMatchObject(theirs);
    expect((await patch({ ...back, expect: theirs })).status).toBe(200);
    expect(await get()).toMatchObject(back);
  });

  it('application details: two writers keep each other\'s field, null or blank unsets, and Undo gets the replaced values', async () => {
    await json('PUT', '/profile', { apply: { fullName: 'Sample Person', email: 'a@example.com', basicsConfirmed: true } });
    await patch({ apply: { phone: ' 555-0100 ' } });
    await patch({ apply: { city: 'Austin, TX' } });
    expect((await get()).apply).toEqual({ fullName: 'Sample Person', email: 'a@example.com', basicsConfirmed: true, phone: '555-0100', city: 'Austin, TX' });
    const r = await patch({ apply: { email: null, phone: '  ', gender: 'Female' } });
    expect(r.body.apply).toEqual({ fullName: 'Sample Person', basicsConfirmed: true, city: 'Austin, TX', gender: 'Female' });
    expect(r.body.replaced.apply).toEqual({ email: 'a@example.com', phone: '555-0100', gender: null });
    await patch(r.body.replaced);
    expect((await get()).apply).toEqual({ fullName: 'Sample Person', email: 'a@example.com', basicsConfirmed: true, phone: '555-0100', city: 'Austin, TX' });
  });

  it('fillSelfId: PATCH alone, replaced null when unset, a stale expect is 409 and stores nothing, no other apply key in expect', async () => {
    const on = await json('PATCH', '/profile', { apply: { fillSelfId: true } });
    expect(on.body).toMatchObject({ apply: { fillSelfId: true }, replaced: { apply: { fillSelfId: null } } });
    expect((await json('PATCH', '/profile', { apply: { fillSelfId: false }, expect: { apply: { fillSelfId: true } } })).body.apply.fillSelfId).toBe(false);
    const stale = await json('PATCH', '/profile', { apply: { fillSelfId: false }, expect: { apply: { fillSelfId: true } } });
    expect(stale.status).toBe(409);
    expect((await json('GET', '/profile')).body.apply.fillSelfId).toBe(false);
    expect((await json('PATCH', '/profile', { expect: { apply: { gender: 'Male' } } })).status).toBe(400);
    expect((await json('PATCH', '/profile', { expect: { apply: { fillSelfId: 'false' } } })).status).toBe(400);
  });

  it('application details: the basics are confirmed from what is stored, not from what a page shows', async () => {
    await json('PUT', '/profile', { apply: { fullName: 'Sample Person', email: 'a@example.com' } });
    expect((await patch({ apply: { city: 'Austin, TX' } })).body.apply.basicsConfirmed).toBeUndefined();
    expect((await patch({ apply: { phone: '1' } })).body.apply.basicsConfirmed).toBe(true);
  });

  it('application details: a bad or unknown field is refused by name and nothing changes; a bad stored one does not block its neighbours', async () => {
    await json('PUT', '/profile', { apply: { fullName: 'Sample Person' } });
    for (const apply of [{ phone: '1', gender: 'x' }, { phone: '1', nope: 'y' }]) expect((await patch({ apply })).status).toBe(400);
    expect((await patch({ apply: { gender: 'x' } })).body.message).toMatch(/^apply\.gender: /);
    expect((await get()).apply).toEqual({ fullName: 'Sample Person' });
    handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Sample Person', sponsorship: 'maybe' }) }).run();
    expect((await patch({ apply: { phone: '1' } })).body.apply).toEqual({ fullName: 'Sample Person', phone: '1' });
  });
});
