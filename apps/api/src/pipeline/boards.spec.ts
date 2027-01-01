import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boardReader, employerBoard, onBoard, pickFromBoard, type BoardPost } from './boards';

const WORK = 'Build mission planning screens in React and TypeScript with telemetry maps, operators, pilots, radio links, flight logs, debrief playback, alerts, sensors, waypoints, geofences, simulators';
const OTHER = 'Run payroll, onboarding, benefits enrolment, vendor contracts, office leases, travel policy, recruiting events, compliance training and quarterly headcount reports for the finance group';
let n = 0;
const bp = (o: Partial<BoardPost> = {}): BoardPost => { const id = o.id ?? `id-${++n}`; return { id, url: `https://jobs.ashbyhq.com/initech/${id}`, title: 'Staff Engineer', req: null, places: ['United States'], text: WORK, ...o }; };
const job = (o: object = {}) => ({ companyName: 'Initech', positionTitle: 'Staff Engineer', location: 'United States', description: WORK, ...o });
const filler = Array.from({ length: 6 }, (_, i) => bp({ title: `Payroll Lead ${i}`, text: OTHER }));
const pick = (j: object, ...posts: BoardPost[]) => { const r = pickFromBoard(job(j), [...filler, ...posts]); return { sure: r.sure?.id ?? null, ask: r.ask.map((p) => p.id) }; };

describe('pickFromBoard', () => {
  it('the same title, place and work is sure, and nothing is asked', () => {
    expect(pick({}, bp({ id: 'a' }))).toEqual({ sure: 'a', ask: [] });
  });
  it('the same title and place about other work is asked, not sure: another company of this name, or an older opening', () => {
    expect(pick({}, bp({ id: 'a', text: OTHER }))).toEqual({ sure: null, ask: ['a'] });
  });
  it('a job with too few words of its own is never sure', () => {
    expect(pick({ description: 'Build mission planning screens' }, bp({ id: 'a' })).sure).toBeNull();
  });
  it('the place picks between two posts of one title, and another country alone is never sure', () => {
    expect(pick({}, bp({ id: 'ca', places: ['Remote Canada', 'Canada'] }), bp({ id: 'us', places: ['Remote - US'] }))).toEqual({ sure: 'us', ask: [] });
    expect(pick({}, bp({ id: 'ca', places: ['Canada'] }))).toEqual({ sure: null, ask: ['ca'] });
  });
  it('two posts that fit as well, or one beside it with no place, are asked', () => {
    expect(pick({}, bp({ id: 'a' }), bp({ id: 'b' }))).toEqual({ sure: null, ask: ['a', 'b'] });
    expect(pick({}, bp({ id: 'a' }), bp({ id: 'b', places: ['Remote'] }))).toEqual({ sure: null, ask: ['a', 'b'] });
  });
  it('a requisition number posted once is sure wherever it is filed; posted for two places, the place decides', () => {
    const titled = { positionTitle: 'Staff Engineer, Maps (R5192)', location: 'San Diego, CA' };
    expect(pick(titled, bp({ id: 'a', title: 'Staff Engineer - Maps (R5192)', places: ['Remote'] }), bp({ id: 'b', title: 'Staff Engineer, Maps (R5193)' })).sure).toBe('a');
    expect(pick(titled, bp({ id: 'a', req: 'R5192', title: 'Maps Engineer', places: ['Denver, CO'] }), bp({ id: 'b', req: 'R-5192', title: 'Maps Engineer', places: ['San Diego'] })).sure).toBe('b');
    expect(pick(titled, bp({ id: 'a', req: '5192', title: 'Maps Engineer' })).sure).toBeNull();
    expect(pick(titled, bp({ id: 'a', req: 'R5192', title: 'Field Trainer', places: ['Tokyo'] })).sure).toBeNull();
    expect(pick({ ...titled, location: 'United States' }, bp({ id: 'a', title: 'Staff Engineer, Maps (R5193)' }))).toEqual({ sure: null, ask: ['a'] });
  });
  it.each([['C# Developer', 'C++ Developer'], ['C Developer', 'C# Developer'], ['C Developer', 'C++ Developer']])('%s is not %s', (a, b) => {
    expect(pick({ positionTitle: a }, bp({ id: 'a', title: b })).sure).toBeNull();
  });
  it.each([
    ['Austin, TX, USA', 'Austin'], ['New York, NY; Remote (United States)', 'US - Remote'], ['U.S.', 'Remote: United States'], ['Boston (hybrid) or Denver', 'Denver, CO'], ['Boston, USA', 'Boston, MA'], ['Remote in USA', 'US'], ['Portland, OR', 'Portland, OR, US'],
  ])('%s and %s are one place', (a, b) => {
    expect(pick({ location: a }, bp({ id: 'a', places: [b] })).sure).toBe('a');
  });
  it.each([['Houston, TX', 'Remote US'], ['Springfield, IL', 'Springfield, MA'], ['United States, San Francisco', 'United States'], ['Portland, OR', 'Portland, ME'], ['Bloomington, IN', 'Bloomington, IL'], [null, 'United States'], ['Remote', 'Remote']])('%s and %s are not', (a, b) => {
    expect(pick({ location: a }, bp({ id: 'a', places: [b] })).sure).toBeNull();
  });
  it('asks about at most three, the same title first, then a link the search named', () => {
    const near = [1, 2, 3].map((i) => bp({ id: `n${i}`, title: `Engineer ${i}` }));
    const r = pickFromBoard(job(), [...filler, ...near, bp({ id: 't', text: OTHER }), bp({ id: 'N', title: 'Clerk', text: OTHER })], new Set(['n']));
    expect(r.ask.map((p) => p.id)).toEqual(['t', 'N', 'n1']);
  });
  it('a board with nothing like the job asks nothing', () => {
    expect(pick({})).toEqual({ sure: null, ask: [] });
  });
});

describe('employerBoard and onBoard', () => {
  it('is the board of a link named after the company, never one of another name or site', () => {
    expect(employerBoard('https://jobs.ashbyhq.com/Initech/1/application?utm_source=x', 'Initech')).toBe('ashby/initech');
    expect(employerBoard('https://jobs.lever.co/jobgether/1', 'Initech')).toBeNull();
    expect(employerBoard('https://initech.com/jobs/1', 'Initech')).toBeNull();
    expect(employerBoard('not a link', 'Initech')).toBeNull();
  });
  it('finds a post listed under the company site by its id on the board', () => {
    const p = bp({ id: '77', url: 'https://careers.initech.com/jobs?gh_jid=77' });
    expect(onBoard([p], 'job-boards.greenhouse.io/initech/jobs/77')).toBe(p);
    expect(onBoard([p], 'careers.initech.com/jobs?gh_jid=77')).toBe(p);
    expect(onBoard([p], 'job-boards.greenhouse.io/initech/jobs/78')).toBeUndefined();
  });
});

describe('boardReader', () => {
  let home: string;
  let now: number;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'jh-boards-')); now = Date.now(); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });
  const live = () => new AbortController().signal;
  const answer = (body: unknown, status = 200) => vi.fn(async (..._a: Parameters<typeof fetch>) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
  const reader = (f: typeof fetch | null) => boardReader({ home, fetch: f, now: () => now });

  it('reads each site\'s list with a plain GET, and leaves out an entry it cannot read', async () => {
    const ashby = answer({ jobs: [
      { id: 'a', title: 'Eng', jobUrl: 'https://jobs.ashbyhq.com/initech/a', location: 'Remote', address: { postalAddress: { addressLocality: 'San Diego', addressRegion: 'CA', addressCountry: 'United States' } }, secondaryLocations: [{ location: 'Austin' }], descriptionPlain: 'd' },
      { id: 'broken' },
    ] });
    expect(await reader(ashby)('ashby/initech', live())).toEqual([{ id: 'a', url: 'https://jobs.ashbyhq.com/initech/a', title: 'Eng', req: null, places: ['San Diego, CA', 'United States', 'Austin'], text: 'd' }]);
    expect(ashby.mock.calls[0][0]).toBe('https://api.ashbyhq.com/posting-api/job-board/initech');
    expect(ashby.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
    const gh = answer({ jobs: [{ id: 7, title: 'Eng', absolute_url: 'https://careers.initech.com/7', location: { name: 'Remote Canada' }, offices: [{ name: 'Remote US' }], requisition_id: 'R1', content: '&lt;p&gt;Build &amp;amp; run&lt;/p&gt;' }] });
    expect(await reader(gh)('greenhouse/initech', live())).toEqual([{ id: '7', url: 'https://careers.initech.com/7', title: 'Eng', req: 'R1', places: ['Remote Canada'], text: 'Build &amp; run' }]);
    const lever = answer([{ id: 'l', text: 'Eng', hostedUrl: 'https://jobs.lever.co/initech/l', country: 'US', categories: { location: 'Remote' }, descriptionPlain: 'd', lists: [{ text: 'Needs', content: '<li>Go</li>' }] }]);
    expect(await reader(lever)('lever/initech', live())).toEqual([{ id: 'l', url: 'https://jobs.lever.co/initech/l', title: 'Eng', req: null, places: ['United States'], text: 'd\nNeeds Go' }]);
  });

  it('a link to another job site is the post\'s page on the board instead', async () => {
    const f = answer({ jobs: ['https://www.linkedin.com/jobs/view/a1', 'https://initech.com/careers', 'javascript:alert(1)//a1', 'https://initech.com/jobs/a1'].map((jobUrl) => ({ id: 'a1', title: 'Eng', jobUrl })) });
    const own = 'https://jobs.ashbyhq.com/initech/a1';
    expect((await reader(f)('ashby/initech', live()))?.map((p) => p.url)).toEqual([own, own, own, 'https://initech.com/jobs/a1']);
  });

  it('an answer the disk would not take is still kept for the day', async () => {
    writeFileSync(join(home, 'boards'), 'a file in the way');
    const f = answer({ jobs: [] });
    const read = reader(f);
    expect([await read('ashby/a', live()), await read('ashby/a', live())]).toEqual([[], []]);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('asks a board once a day, over a restart and for a failure too', async () => {
    const good = answer({ jobs: [] });
    const bad = answer('no', 500);
    for (let i = 0; i < 2; i++) { expect(await reader(good)('ashby/one', live())).toEqual([]); expect(await reader(bad)('ashby/two', live())).toBeNull(); }
    expect([good.mock.calls.length, bad.mock.calls.length]).toEqual([1, 1]);
    now += 86_400_000;
    await reader(good)('ashby/one', live());
    expect(good).toHaveBeenCalledTimes(2);
  });

  it('a list far larger than a feed\'s is read', async () => {
    expect(await reader(answer(`{"jobs":[]}${' '.repeat(12_000_000)}`))('ashby/big', live())).toEqual([]);
  });

  it('a page that is no list, a body over the limit and a broken kept file are no answer, never a throw', async () => {
    expect(await reader(answer('<html>'))('ashby/a', live())).toBeNull();
    expect(await reader(answer({ error: 'x' }))('ashby/b', live())).toBeNull();
    expect(await reader(answer(`{"jobs":[]}${' '.repeat(20_000_001)}`))('ashby/c', live())).toBeNull();
    mkdirSync(join(home, 'boards'), { recursive: true });
    writeFileSync(join(home, 'boards/ashby-d.json'), '{"at":');
    expect(await reader(answer({ jobs: [] }))('ashby/d', live())).toEqual([]);
  });

  it('a stopped run rethrows and keeps nothing', async () => {
    const ac = new AbortController();
    const reason = new Error('superseded');
    const f = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, no) => { init!.signal!.addEventListener('abort', () => no(init!.signal!.reason)); ac.abort(reason); }));
    await expect(reader(f as typeof fetch)('ashby/a', ac.signal)).rejects.toBe(reason);
    expect(await reader(answer({ jobs: [] }))('ashby/a', live())).toEqual([]);
  });

  it('a board name never leaves the list\'s path or the kept folder', async () => {
    const f = answer({ jobs: [] });
    await reader(f)('ashby/..', live());
    expect(f).not.toHaveBeenCalled();
    await reader(f)('ashby/../x?y#z', live());
    expect(f.mock.calls[0][0]).toBe('https://api.ashbyhq.com/posting-api/job-board/..%2Fx%3Fy%23z');
    expect(readdirSync(join(home, 'boards'))).toEqual(['ashby-..%2Fx%3Fy%23z.json']);
  });

  it('offline reads nothing, and a list older than a day is cleared at the next read', async () => {
    expect(await reader(null)('ashby/a', live())).toBeNull();
    mkdirSync(join(home, 'boards'));
    const old = join(home, 'boards/lever-old.json');
    writeFileSync(old, '{}');
    utimesSync(old, new Date(now - 90_000_000), new Date(now - 90_000_000));
    await reader(answer({ jobs: [] }))('ashby/a', live());
    expect(readdirSync(join(home, 'boards'))).toEqual(['ashby-a.json']);
  });
});
