// The run bookkeeping over a fake chrome: storage that answers a tick later (so a lost update would show), frames a
// test can change, and an app that records what it is asked.
import { TEXTS } from '../texts';
import { postingOf } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FillMsg } from '../messages';
import type { Frame } from './runs';

const APP = 'http://127.0.0.1:9';
const U = '0b6c9a1e-1111-4222-8333-944455556666';
const tick = () => new Promise((r) => setTimeout(r, 1));

const frame = (frameId: number, documentId: string, url: string, origin = new URL(url).origin): Frame => ({ frameId, documentId, url, origin });
const company = frame(0, 'top-1', 'https://acme.test/careers?gh_jid=1');
const ghFrame = (board: string, documentId = `gh-${board}`, frameId = 3) =>
  frame(frameId, documentId, `https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=1`);

function fakes() {
  const area = () => {
    const data = new Map<string, unknown>();
    return {
      data,
      get: async (keys: string | string[] | null) => {
        const out = Object.fromEntries([keys ?? [...data.keys()]].flat().filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))]));
        await tick();
        return out;
      },
      set: async (o: Record<string, unknown>) => { await tick(); for (const [k, v] of Object.entries(o)) data.set(k, structuredClone(v)); },
      remove: async (k: string) => { await tick(); data.delete(k); },
    };
  };
  const world = {
    local: area(), session: area(),
    tabs: new Map<number, Frame[]>(),
    /** Documents whose iframe the top frame can see. */
    visible: new Set<string>(),
    injected: [] as string[],
    /** What the top document answers to "are you quiet?". */
    quiet: { quiet: true } as unknown,
    failInject: false,
    /** Documents the react-select helper went into, in the page's own world; `mainFails` refuses that call. */
    mains: [] as string[],
    mainFails: false,
    /** An injection that is never answered. */
    stuck: (_i: { tabId: number; files?: string[]; allFrames?: boolean; documentIds?: string[]; frameIds?: number[]; func?: unknown }) => false,
    /** Every script the worker asked to put into a page. */
    scripts: 0,
    /** Frames inside a frame: their parent is not the top, and it passes on what it is posted. */
    nested: new Map<string, string>(),
    /** Runs when fill.js is being put in. */
    onInject: undefined as undefined | (() => Promise<unknown>),
    /** Runs while one document is being asked what it is. */
    onAsk: undefined as undefined | (() => Promise<unknown>),
    /** The top frame, asked alone, refuses. */
    noTop: false,
    /** POST answers carry this job as `maybe`. */
    maybe: undefined as number | undefined,
    /** More of what POST answers, and the addresses opened. */
    more: {} as Record<string, unknown>,
    opened: [] as string[],
    /** executeScript refuses the whole tab, or one document's post to its parent. */
    noScripting: false,
    noPost: new Set<string>(),
    /** No listener in the page. */
    deaf: false,
    said: [] as Array<{ tabId: number; documentId: string; message: { type: string; state?: Record<string, unknown> } }>,
    /** The popup set per tab, and every ask page that connected. A tab's window has the tab's own id. */
    popups: new Map<number, string>(),
    asks: [] as Array<{ tabId: number; token: string; data?: unknown; open: boolean; say: (m: Record<string, unknown>) => void }>,
    connect: undefined as undefined | ((port: chrome.runtime.Port) => void),
    requests: [] as Array<{ method: string; path: string; body: unknown }>,
    /** The full address of each. */
    urls: [] as string[],
    /** Answers GET /api/fill/:id by id. */
    gets: new Map<string, number>(),
    nextId: 0,
    /** A request of this method waits for release(). */
    hold: undefined as string | undefined,
    release: () => undefined as void,
    postStatus: 200,
  };
  const posted = new Map<string, string>();
  world.local.data.set('address', APP);
  vi.stubGlobal('chrome', {
    storage: { local: world.local, session: world.session },
    runtime: { id: 'me', getURL: (path: string) => `chrome-extension://me/${path}` },
    action: {
      setPopup: async ({ tabId, popup }: { tabId: number; popup: string }) => void (popup ? world.popups.set(tabId, popup) : world.popups.delete(tabId)),
      openPopup: async ({ windowId: tabId }: { windowId: number }) => {
        const page = world.popups.get(tabId)!;
        const listeners: Array<(m: unknown) => void> = [];
        const ask = { tabId, token: new URL(page, 'chrome-extension://me/').searchParams.get('t')!, data: undefined as unknown, open: true, say: (m: Record<string, unknown>) => listeners.forEach((l) => l(m)) };
        world.asks.push(ask);
        world.connect!({
          sender: { id: 'me', url: `chrome-extension://me/${page}` },
          onMessage: { addListener: (l: (m: unknown) => void) => listeners.push(l) },
          onDisconnect: { addListener: () => undefined },
          postMessage: (m: unknown) => (ask.data = m),
          disconnect: () => (ask.open = false),
        } as unknown as chrome.runtime.Port);
      },
    },
    scripting: {
      executeScript: async ({ target, func, args, files, injectImmediately, world: realm }: { target: { tabId: number; allFrames?: boolean; documentIds?: string[]; frameIds?: number[] }; func?: unknown; args?: string[]; files?: string[]; injectImmediately?: boolean; world?: string }) => {
        world.scripts++;
        await tick();
        // Without it Chrome waits for the document to finish loading.
        if (!injectImmediately || world.stuck({ ...target, files, func })) return new Promise<never>(() => undefined);
        const frames = world.tabs.get(target.tabId) ?? [];
        if (world.noScripting) throw new Error('Cannot access contents of the page');
        const where = (f: Frame) => ({ frameId: f.frameId, documentId: f.documentId, result: { url: f.url, origin: f.origin } });
        if (target.allFrames) return frames.map(where);
        if (target.frameIds && world.noTop) throw new Error('Cannot access contents of the page');
        if (target.frameIds) return frames.filter((f) => target.frameIds!.includes(f.frameId)).map(where);
        const [doc] = target.documentIds!;
        const found = frames.find((f) => f.documentId === doc);
        if (!found) throw new Error('no document');
        if (realm === 'MAIN') {
          world.mains.push(doc);
          if (world.mainFails) throw new Error('Frame with ID 0 was removed');
          return [{ documentId: doc, frameId: 0, result: { page: 'controlled' } }];
        }
        if (func && !args) {
          await world.onAsk?.();
          return [where(found)];
        }
        if (files) {
          if (world.failInject) throw new Error('gone');
          await world.onInject?.();
          world.injected.push(`${doc}:${files.join()}`);
          return [];
        }
        if ((func as { name: string }).name === 'frameShown') return [{ result: world.visible.has(posted.get(args![0])!) }];
        if (world.noPost.has(doc)) throw new Error('frame was removed');
        const top = { postMessage: (m: { jhFrame: string }) => posted.set(m.jhFrame, doc) };
        const middle = world.nested.get(doc);
        vi.stubGlobal('window', { top });
        vi.stubGlobal('parent', middle ? { postMessage: (m: { jhFrame: string }) => posted.set(m.jhFrame, middle) } : top);
        (func as (n: string) => void)(args![0]);
        return [];
      },
    },
    tabs: {
      get: async (tabId: number) => ({ active: true, windowId: tabId }),
      create: async ({ url }: { url: string }) => void world.opened.push(url),
      sendMessage: async (tabId: number, message: { type: string }, { documentId }: { documentId: string }) => {
        world.said.push({ tabId, documentId, message });
        if (world.deaf) throw new Error('Receiving end does not exist');
        return message.type === 'fill-quiet' ? world.quiet : message.type === 'fill-ui' ? { shown: true } : undefined;
      },
    },
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.slice(APP.length);
    const method = init.method!;
    world.requests.push({ method, path, body: init.body ? JSON.parse(init.body as string) : undefined });
    world.urls.push(`${method} ${url}`);
    if (world.hold === method) await new Promise<void>((r) => (world.release = r));
    if (method === 'DELETE') return new Response(null, { status: 204 });
    const id = method === 'POST' ? `run-${++world.nextId}` : path.split('/').pop()!;
    const status = method === 'POST' ? world.postStatus : (world.gets.get(id) ?? 200);
    return new Response(JSON.stringify({ id, job: null, ...(world.maybe && { maybe: { id: world.maybe, title: 'T', company: 'C' } }), items: [{ id: 'f1', state: 'file', base64: 'UkVTVU1F', value: 'ann@example.test' }], ...world.more }), { status });
  });
  return world;
}

let world: ReturnType<typeof fakes>;
let runs: typeof import('./runs');

beforeEach(async () => {
  world = fakes();
  vi.resetModules();
  runs = await import('./runs');
  world.connect = (await import('./question')).onAskConnect;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const TAB = 7;
const sender = (f: Frame, tabId = TAB) => ({
  tab: { id: tabId, url: world.tabs.get(tabId)?.[0].url }, frameId: f.frameId, documentId: f.documentId, origin: f.origin, url: f.url,
}) as chrome.runtime.MessageSender;
const send = (msg: FillMsg, f: Frame, tabId = TAB) => runs.onFillMessage(msg, sender(f, tabId));
/** The question last asked in the tab, once its ask page is up. No timer: some specs run on a fake clock. */
const asked = async (tabId = TAB) => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
  return world.asks.filter((a) => a.tabId === tabId).at(-1)!;
};
/** Waits for the tab's turn to pass: a report from a frame that is nobody's and may not be served. */
const turn = (tabId = TAB) => send({ type: 'fill-form', n: 0 }, frame(99, 'barrier', 'http://barrier.test/'), tabId);
/** A press on the ask page of the question last asked. */
const answer = async (yes: boolean, tabId = TAB) => {
  const ask = await asked(tabId);
  ask.say({ token: ask.token, yes });
  await turn(tabId);
};
const run = (tabId = TAB) => world.session.data.get(`run:${tabId}`) as { documentId: string; ids: string[]; asking: boolean; key: string | null; token: string } | undefined;
const states = () => world.said.filter((s) => s.message.type === 'fill-ui').map((s) => s.message.state);
const calls = (method: string) => world.requests.filter((r) => r.method === method).map((r) => r.path);
const fields = [{ id: 'f1' }];

/** A company page framing Acme's Greenhouse form, reported and visible. */
async function framed(board = 'Acme', tabId = TAB) {
  const top = tabId === TAB ? company : frame(0, `top-${tabId}`, 'https://acme.test/careers');
  const child = ghFrame(board, `gh-${board}-${tabId}`);
  world.tabs.set(tabId, [top, child]);
  world.visible.add(child.documentId);
  await send({ type: 'fill-form', n: 8 }, child, tabId);
  return { top, child };
}
/** Started and agreed to: fill.js is in the frame. */
async function going(board = 'Acme', tabId = TAB) {
  const f = await framed(board, tabId);
  await runs.startFill(tabId);
  if (run(tabId)?.asking) await answer(true, tabId);
  return f;
}

describe('allowed and consentKey', () => {
  it.each([
    ['https://a.test', 'https://a.test/x', true],
    ['http://127.0.0.1:5', 'http://127.0.0.1:5/x', true],
    ['http://localhost:5', 'http://localhost:5/x', true],
    ['http://a.test', 'http://a.test/x', false],
    ['http://127.0.0.1.a.test', 'http://127.0.0.1.a.test/x', false],
    ['null', 'https://a.test/x', false],
    ['https://a.test', 'https://b.test/x', false],
    ['null', 'about:srcdoc', false],
    ['null', 'data:text/html,x', false],
    ['chrome-extension://abc', 'chrome-extension://abc/x', false],
    ['https://a.test', undefined, false],
    [undefined, 'https://a.test', false],
  ])('%s at %s: %s', (origin, url, want) => expect(runs.allowed(origin, url)).toBe(want));

  it.each([
    ['https://acme.test/apply', 'https://acme.test'],
    ['https://job-boards.greenhouse.io/embed/job_app?for=Acme&token=1', 'https://job-boards.greenhouse.io acme'],
    ['https://boards.greenhouse.io/acme/jobs/1', 'https://boards.greenhouse.io acme'],
    [`https://jobs.ashbyhq.com/Acme/${U}/application`, 'https://jobs.ashbyhq.com acme'],
    [`https://jobs.lever.co/acme/${U}`, 'https://jobs.lever.co acme'],
    [`https://jobs.eu.lever.co/acme/${U}`, 'https://jobs.eu.lever.co acme'],
    ['https://jobs.lever.co/a%20b', null],
    ['https://job-boards.greenhouse.io/embed/job_app?for=a&for=b&token=1', null],
    ['https://jobs.ashbyhq.com/', null],
    ['https://greenhouse.io/acme', 'https://greenhouse.io'],
    ['https://job-boards.eu.greenhouse.io/acme/jobs/1', null],
    ['https://job-boards.greenhouse.io./acme/jobs/1', null],
    ['https://jobs.lever.co./acme', null],
    ['https://www.ashbyhq.com/careers', null],
    ['https://greenhouse.io.acme.test/', 'https://greenhouse.io.acme.test'],
  ])('%s: %s', async (url, want) => {
    expect(runs.consentKey(new URL(url).origin, postingOf(url))).toBe(want);
  });
});

describe('pickFrame', () => {
  const lever = frame(4, 'lv', `https://jobs.lever.co/acme/${U}/apply`);
  const other = frame(5, 'ads', 'https://ads.test/form');
  const pick = async (frames: Frame[], n: Record<string, number>, clicked?: { frameId?: number }, hidden: string[] = []) => {
    const got = await runs.pickFrame(frames, (f) => n[f.documentId] ?? 0, async (f) => !hidden.includes(f.documentId), clicked);
    return 'frame' in got ? got.frame.documentId : got.none;
  };
  const gh = ghFrame('acme');

  it('the top form first, else the vendor frame with the most fields', async () => {
    expect(await pick([company, gh, lever], { 'top-1': 1, 'gh-acme': 9 })).toBe('top-1');
    expect(await pick([company, gh, lever], { 'gh-acme': 3, lv: 9 })).toBe('lv');
    expect(await pick([company, gh, lever], { 'gh-acme': 9, lv: 3 })).toBe('gh-acme');
  });
  it('another host with more fields is never chosen', async () => {
    expect(await pick([company, gh, other], { 'gh-acme': 2, ads: 40 })).toBe('gh-acme');
    expect(await pick([company, other], { ads: 40 })).toBe('not-allowed');
  });
  it('a frame the person cannot see is passed over', async () => {
    expect(await pick([company, gh, lever], { 'gh-acme': 9, lv: 3 }, undefined, ['gh-acme'])).toBe('lv');
    expect(await pick([company, gh], { 'gh-acme': 9 }, undefined, ['gh-acme'])).toBe('not-allowed');
  });
  it.each([
    ['a look-alike host', 'https://job-boards.greenhouse.io.evil.test/acme/jobs/1'],
    ['http', `http://jobs.lever.co/acme/${U}`],
    ['a port', `https://jobs.lever.co:8443/acme/${U}`],
  ])('a vendor frame with %s is refused', async (_name, url) => {
    expect(await pick([company, frame(3, 'x', url)], { x: 9 })).toBe('not-allowed');
  });
  it('a sandboxed vendor frame is refused', async () => {
    expect(await pick([company, frame(3, 'x', gh.url, 'null')], { x: 9 })).toBe('not-allowed');
  });
  it('an http or sandboxed top page is refused, whatever it frames', async () => {
    expect(await pick([frame(0, 't', 'http://acme.test/'), gh], { t: 3, 'gh-acme': 9 })).toBe('not-allowed');
    expect(await pick([frame(0, 't', 'https://acme.test/', 'null')], { t: 3 })).toBe('not-allowed');
    expect(await pick([gh], { 'gh-acme': 9 })).toBe('not-allowed');
  });
  it('a right-click in a frame names it, with no count; in the top frame it chooses as the button does', async () => {
    expect(await pick([company, gh, lever], { 'top-1': 9 }, { frameId: 4 })).toBe('lv');
    expect(await pick([company, gh], { 'gh-acme': 9 }, { frameId: 0 })).toBe('gh-acme');
    expect(await pick([company, other], {}, { frameId: 5 })).toBe('not-allowed');
    expect(await pick([company, gh], {}, { frameId: 3 }, ['gh-acme'])).toBe('not-allowed');
    expect(await pick([company, gh], { 'gh-acme': 9 }, { frameId: 99 })).toBe('no-form');
  });
  it('no form anywhere', async () => expect(await pick([company, gh], {})).toBe('no-form'));
  it('the menu or the hotkey starts with nothing counted: a vendor frame in sight, else the page', async () => {
    expect(await pick([company, gh], {}, {})).toBe('gh-acme');
    expect(await pick([company, gh], {}, { frameId: 0 })).toBe('gh-acme');
    expect(await pick([company, other, gh], {}, {}, ['gh-acme'])).toBe('top-1');
    expect(await pick([company, other], { ads: 40 }, {})).toBe('top-1');
    expect(await pick([company], {}, {})).toBe('top-1');
    expect(await pick([company, gh], { 'gh-acme': 9 }, {}, ['gh-acme'])).toBe('not-allowed');
    expect(await pick([frame(0, 't', 'http://acme.test/')], {}, {})).toBe('not-allowed');
  });
});

describe('chooseDocument', () => {
  it('counts only the report of the document that is in the frame now', async () => {
    await framed();
    expect(await runs.chooseDocument(TAB)).toEqual({
      documentId: `gh-Acme-${TAB}`, frameId: 3, origin: 'https://job-boards.greenhouse.io', url: ghFrame('Acme').url, top: 'top-1',
      posting: expect.objectContaining({ board: 'acme' }),
    });
    world.tabs.set(TAB, [company, ghFrame('Acme', 'swapped')]);
    world.visible.add('swapped');
    expect(await runs.chooseDocument(TAB)).toEqual({ none: 'no-form', top: 'top-1' });
  });
  it('reports from two frames at once are both kept', async () => {
    const a = ghFrame('a', 'a', 3);
    const b = ghFrame('b', 'b', 4);
    world.tabs.set(TAB, [company, a, b]);
    await Promise.all([send({ type: 'fill-form', n: 2 }, a), send({ type: 'fill-form', n: 5 }, b)]);
    expect(world.session.data.get(`forms:${TAB}`)).toEqual({ 3: { documentId: 'a', n: 2, vendor: true }, 4: { documentId: 'b', n: 5, vendor: true } });
  });
  it('a report from a refused origin is not kept, and gets no reply', async () => {
    expect(await send({ type: 'fill-form', n: 2 }, frame(0, 't', 'http://acme.test/'))).toBeUndefined();
    expect(world.session.data.size).toBe(0);
  });
});

describe('the question', () => {
  it('is asked once per board, naming it as the address writes it, and nothing is sent before the yes', async () => {
    const { child } = await framed();
    await runs.startFill(TAB);
    expect((await asked()).data).toEqual({ site: 'job-boards.greenhouse.io', board: 'Acme' });
    // The page is told to take down an older bar, and nothing of the question.
    expect([states(), world.injected]).toEqual([[], []]);
    expect(await send({ type: 'fill-ask', fields }, child)).toBeUndefined();
    expect(await send({ type: 'fill-poll' }, child)).toBeUndefined();
    expect(world.requests).toEqual([]);
    expect(world.injected).toEqual([]);
    await answer(true);
    expect(world.local.data.get('fillSites')).toEqual(['https://job-boards.greenhouse.io acme']);
    expect(world.injected).toEqual([`${child.documentId}:fill.js`]);
    expect(states()).toEqual([{ name: 'working' }]);
  });

  it('is not asked again for that board, and is for another', async () => {
    world.local.data.set('fillSites', ['https://job-boards.greenhouse.io acme']);
    await framed('Acme');
    await runs.startFill(TAB);
    expect(states()).toEqual([]);
    expect(world.injected).toHaveLength(1);
    await framed('Other', 8);
    await runs.startFill(8);
    expect((await asked(8)).data).toEqual({ site: 'job-boards.greenhouse.io', board: 'Other' });
    expect(world.injected).toHaveLength(1);
  });

  it('a second yes adds to the sites agreed before', async () => {
    await going('A');
    await going('B', 8);
    expect(world.local.data.get('fillSites')).toEqual(['https://job-boards.greenhouse.io a', 'https://job-boards.greenhouse.io b']);
  });

  it('with no board to name is asked every time and never stored', async () => {
    const top = frame(0, 't', 'https://jobs.lever.co/a%20b');
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    await answer(true);
    expect(world.injected).toEqual(['t:fill.js']);
    expect(world.local.data.get('fillSites')).toBeUndefined();
    await runs.forgetTab(TAB);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    await asked();
    expect(world.asks).toHaveLength(2);
  });

  it.each([false, true])('the react-select helper goes into the run’s document before fill.js; one that fails ends nothing (fails: %s)', async (fails) => {
    world.mainFails = fails;
    let before: string[] = [];
    world.onInject = async () => void (before = [...world.mains]);
    const top = frame(0, 't', 'https://jobs.lever.co/a%20b');
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    await answer(true);
    expect([before, world.injected, states().at(-1)]).toEqual([['t'], ['t:fill.js'], { name: 'working' }]);
  });

  it('"Not now" stores nothing and ends the run', async () => {
    await framed();
    await runs.startFill(TAB);
    await answer(false);
    expect(world.local.data.get('fillSites')).toBeUndefined();
    expect(run()).toBeUndefined();
    expect(world.injected).toEqual([]);
  });

  it('an answer with another token changes nothing', async () => {
    await framed();
    await runs.startFill(TAB);
    (await asked()).say({ token: 'another', yes: true });
    await turn();
    expect(run()?.asking).toBe(true);
    expect(world.local.data.get('fillSites')).toBeUndefined();
  });

  it('a second press shows the same question, not another', async () => {
    await framed();
    await runs.startFill(TAB);
    const [first, token] = [await asked(), run()!.token];
    await runs.startFill(TAB);
    await runs.startFill(TAB, {});
    await asked();
    expect([world.asks.length, first.open, run()!.token]).toEqual([1, true, token]);
  });

  it('the run ending takes the question down', async () => {
    await framed();
    await runs.startFill(TAB);
    const first = await asked();
    await runs.forgetTab(TAB);
    expect([first.open, world.popups.size]).toEqual([false, 0]);
    first.say({ token: first.token, yes: true });
    await turn();
    expect([run(), world.injected, world.local.data.get('fillSites')]).toEqual([undefined, [], undefined]);
  });

  it('Chrome refusing to show it ends the run and says to press again', async () => {
    await framed();
    chrome.action.openPopup = async () => { throw new Error('Cannot show popup for an inactive window.'); };
    await runs.startFill(TAB);
    await asked();
    await turn();
    expect([run(), world.injected, world.popups.size, states().at(-1)]).toEqual([undefined, [], 0, { name: 'no-ask' }]);
  });

  it('at the worker start a question of the worker before is dropped; a run being filled stays', async () => {
    await going('A', 8);
    world.session.data.set(`run:${TAB}`, { asking: true, token: 't', ids: [], documentId: 'd', top: 'd', frameId: 0 });
    world.popups.set(TAB, 'ask.html?t=t');
    await runs.dropQuestions();
    expect([run(), world.popups.size, run(8)?.asking]).toEqual([undefined, 0, false]);
    await framed();
    await runs.startFill(TAB);
    await asked();
    await runs.dropQuestions();
    expect(run()).toMatchObject({ asking: true });
  });

  it.each([
    ['another document in the frame', () => world.tabs.set(TAB, [company, ghFrame('Acme', 'swapped')])],
    ['another board in the same document', () => world.tabs.set(TAB, [company, ghFrame('Other', `gh-Acme-${TAB}`)])],
    ['a frame hidden meanwhile', () => world.visible.clear()],
  ])('a yes with %s by then injects nothing', async (_name, change) => {
    await framed();
    await runs.startFill(TAB);
    change();
    await answer(true);
    expect(world.injected).toEqual([]);
    expect(run()).toBeUndefined();
    expect(states().at(-1)).toEqual({ name: 'no-form' });
  });

  it('a document that will not take the script ends the run', async () => {
    world.failInject = true;
    await going();
    expect(run()).toBeUndefined();
    expect(states().at(-1)).toEqual({ name: 'no-form' });
  });

  it('a page with no form says so to the top frame and keeps no run', async () => {
    world.tabs.set(TAB, [company]);
    await runs.startFill(TAB);
    expect(states()).toEqual([{ name: 'no-form' }]);
    expect(run()).toBeUndefined();
  });
});

describe('a press that came to nothing', () => {
  const notes = () => {
    const made: string[] = [];
    Object.assign(chrome, { notifications: { create: async (_id: string, o: { message: string }) => void made.push(o.message) } });
    return made;
  };

  it('is said by notification only where the page does not show it', async () => {
    const made = notes();
    world.tabs.set(TAB, [company]);
    await runs.startFill(TAB, { frameId: 5 });
    expect([states(), made]).toEqual([[{ name: 'no-form' }], []]);
    world.deaf = true;
    world.noScripting = true;
    await runs.startFill(TAB, {});
    expect(made).toEqual([TEXTS.notAllowed]);
  });

  it('a paired desktop app and a page with no listener: the notification', async () => {
    const made = notes();
    world.local.data.set('pairing', { port: 9, key: 'k'.repeat(43) });
    world.deaf = true;
    await runs.startFill(TAB, {});
    expect(made).toEqual([TEXTS.fillDesktop]);
  });

  it('a page that never answers: the notification, after the frame limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const made = notes();
    world.noScripting = true;
    chrome.tabs.sendMessage = () => new Promise<never>(() => undefined);
    const press = runs.startFill(TAB, {});
    await vi.advanceTimersByTimeAsync(runs.FRAME_LIMIT_MS + 100);
    await press;
    expect(made).toEqual([TEXTS.notAllowed]);
    vi.useRealTimers();
  });
});

describe('an address that names two boards', () => {
  const two = 'https://job-boards.greenhouse.io/evilco/jobs/9?for=acme';
  it('names no company, is asked every time and is stored for neither', async () => {
    const top = frame(0, 't', two);
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    expect((await asked()).data).toEqual({ site: 'job-boards.greenhouse.io' });
    await answer(true);
    expect([world.injected, world.local.data.get('fillSites')]).toEqual([['t:fill.js'], undefined]);
  });
  it.each(['https://job-boards.greenhouse.io/Acme/jobs/9?for=acme', 'https://job-boards.greenhouse.io/Acme/jobs/9?gh_src=x'])('%s names one', async (url) => {
    const top = frame(0, 't', url);
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    expect((await asked()).data).toEqual({ site: 'job-boards.greenhouse.io', board: 'Acme' });
  });
});

describe('a second press', () => {
  it('does nothing while the run lives, two at once included', async () => {
    const { top } = await framed();
    world.local.data.set('fillSites', ['https://job-boards.greenhouse.io acme']);
    await Promise.all([runs.startFill(TAB), runs.startFill(TAB)]);
    await send({ type: 'fill-start' }, top);
    expect(world.injected).toHaveLength(1);
  });
  it('an answer to a question already answered changes nothing', async () => {
    await going();
    await answer(true);
    await answer(false);
    expect(world.injected).toHaveLength(1);
    expect(run()).toBeDefined();
  });
  it('starts over once the document or the board is another, and deletes the old runs', async () => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    await framed('Other');
    await runs.startFill(TAB);
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
    expect(run()).toMatchObject({ documentId: `gh-Other-${TAB}`, asking: true, ids: [] });
    await runs.forgetTab(TAB);
    const again = await going();
    await framed('Acme');
    world.tabs.set(TAB, [company, ghFrame('Third', again.child.documentId)]);
    await send({ type: 'fill-form', n: 4 }, ghFrame('Third', again.child.documentId));
    await runs.startFill(TAB);
    expect(run()).toMatchObject({ key: 'https://job-boards.greenhouse.io third', asking: true });
  });
  it('a press after the frame was swapped with no report deletes the old runs', async () => {
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    await send({ type: 'fill-form', n: 2 }, top);
    world.tabs.set(TAB, [top, ghFrame('Acme', 'swapped')]);
    await runs.startFill(TAB);
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
    expect(run()?.documentId).toBe(top.documentId);
  });
  it('from a child frame is not a press', async () => {
    const { child } = await framed();
    expect(await send({ type: 'fill-start' }, child)).toBeUndefined();
    expect(run()).toBeUndefined();
  });
});

describe('relay', () => {
  it('posts the page and frame addresses the browser names, and keeps ids only', async () => {
    const { child } = await going();
    const got = await send({ type: 'fill-ask', fields }, child);
    expect(got).toMatchObject({ ok: true, reply: { id: 'run-1' } });
    expect(world.requests).toEqual([{ method: 'POST', path: '/api/fill', body: { pageUrl: company.url, frameUrl: child.url, drafts: true, fields } }]);
    expect(run()?.ids).toEqual(['run-1']);
    const kept = JSON.stringify([...world.session.data, ...world.local.data]);
    expect(kept).not.toContain('UkVTVU1F');
    expect(kept).not.toContain('ann@example.test');
  });

  it('a top-frame form has no frame address', async () => {
    const top = frame(0, 't', 'https://acme.test/apply');
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    await answer(true);
    await send({ type: 'fill-ask', fields }, top);
    expect(world.requests[0].body).toEqual({ pageUrl: top.url, drafts: true, fields });
  });

  it('an essay is written again without the folders for an ask of this run only', async () => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    await send({ type: 'fill-plain', id: 'run-9', field: 'f1' }, child);
    expect(calls('POST')).toEqual(['/api/fill']);
    await send({ type: 'fill-plain', id: 'run-1', field: 'f1' }, child);
    expect(world.requests.at(-1)).toEqual({ method: 'POST', path: '/api/fill/run-1/plain', body: { field: 'f1' } });
  });

  it('a refused POST is handed on and no id is kept', async () => {
    const { child } = await going();
    world.postStatus = 404;
    expect(await send({ type: 'fill-ask', fields }, child)).toEqual({ ok: false, why: 'old-app' });
    expect(run()?.ids).toEqual([]);
  });

  it('two asks at once keep both ids', async () => {
    const { child } = await going();
    await Promise.all([send({ type: 'fill-ask', fields }, child), send({ type: 'fill-ask', fields }, child)]);
    expect(run()?.ids.sort()).toEqual(['run-1', 'run-2']);
  });

  it.each([
    ['a second frame', (f: Frame) => ({ ...f, frameId: 4 })],
    ['an old document', (f: Frame) => ({ ...f, documentId: 'old' })],
    ['another origin', (f: Frame) => frame(f.frameId, f.documentId, 'https://evil.test/')],
    ['a sandboxed origin', (f: Frame) => ({ ...f, origin: 'null' })],
    ['another board in the address', (f: Frame) => ({ ...f, url: ghFrame('Other').url })],
  ])('%s gets no reply and reaches no app', async (_name, forge) => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    const before = world.requests.length;
    for (const msg of [{ type: 'fill-ask', fields }, { type: 'fill-poll' }, { type: 'fill-state', state: { name: 'done' } }] as FillMsg[]) {
      expect(await send(msg, forge(child))).toBeUndefined();
    }
    expect(world.requests).toHaveLength(before);
    expect(states().map((s) => s?.['name'])).not.toContain('done');
  });

  it('a top-frame run refuses its document under another origin', async () => {
    const top = frame(0, 't', 'https://acme.test/apply');
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    await answer(true);
    expect(await send({ type: 'fill-ask', fields }, frame(0, 't', 'https://evil.test/apply'))).toBeUndefined();
    expect(world.requests).toEqual([]);
  });

  it('no run, or a tab of its own, no reply', async () => {
    const { child } = await going();
    expect(await send({ type: 'fill-poll' }, child, 8)).toBeUndefined();
    expect(await runs.onFillMessage({ type: 'fill-poll' }, { ...sender(child), tab: undefined })).toBeUndefined();
  });

  it('a state goes to the top document', async () => {
    const { top, child } = await going();
    expect(await send({ type: 'fill-state', state: { name: 'done' } }, child)).toEqual({ ok: true });
    // The site is the filled document's, as the browser names it: the bar says where the answers went.
    expect(world.said.at(-1)).toEqual({ tabId: TAB, documentId: top.documentId, message: { type: 'fill-ui', state: { name: 'done', site: 'job-boards.greenhouse.io', framed: true } } });
  });

  it('a site a document names itself is not taken', async () => {
    const { child } = await going();
    await send({ type: 'fill-state', state: { name: 'done', site: 'bank.test' } }, child);
    expect(world.said.at(-1)?.message.state?.['site']).toBe('job-boards.greenhouse.io');
  });

  describe('Add to Job hunt', () => {
    const add = { type: 'fill-do', what: 'add-job' } as const;
    const posts = () => world.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs').map((r) => r.body);
    const told = () => world.said.filter((s) => s.message.type === 'fill-do');

    it('posts the frame\'s own posting link, then tells the document to read the job', async () => {
      const { top, child } = await framed();
      const posting = frame(3, child.documentId, 'https://job-boards.greenhouse.io/Acme/jobs/55?utm_source=x');
      world.tabs.set(TAB, [top, posting]);
      await runs.startFill(TAB);
      await answer(true);
      await send({ type: 'fill-state', state: { name: 'done' } }, posting);
      expect(await send(add, top)).toEqual({ ok: true });
      expect(posts()).toEqual([{ urls: ['https://job-boards.greenhouse.io/Acme/jobs/55'] }]);
      expect(told()).toEqual([{ tabId: TAB, documentId: posting.documentId, message: add }]);
    });

    it('posts the page, without its tracking, when the frame names no posting', async () => {
      const top = frame(0, 'top-1', 'https://careers.acme.test/apply?id=1&utm_source=x');
      world.tabs.set(TAB, [top]);
      await send({ type: 'fill-form', n: 8 }, top);
      await runs.startFill(TAB);
      await answer(true);
      await send(add, top);
      expect(posts()).toEqual([{ urls: ['https://careers.acme.test/apply?id=1'] }]);
    });

    it('a refusal is answered with its words, and the document is told nothing', async () => {
      const { top } = await going();
      world.postStatus = 500;
      expect(await send(add, top)).toEqual({ ok: false, reason: 'Job hunt refused the link (HTTP 500)' });
      expect(told()).toEqual([]);
    });

    it('nothing is posted for a frame that now holds another form', async () => {
      const { top, child } = await going();
      world.tabs.set(TAB, [top, ghFrame('Other', child.documentId)]);
      await send(add, top);
      expect(posts()).toEqual([]);
    });
  });

  it('a reading of the job is deleted at once and is no run to poll', async () => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    expect(await send({ type: 'fill-ask', fields: [] }, child)).toMatchObject({ ok: true, reply: { id: 'run-2' } });
    expect(run()?.ids).toEqual(['run-1']);
    await tick();
    expect(calls('DELETE')).toEqual(['/api/fill/run-2']);
  });

  it('fill-do goes to the document being filled, from the top frame only', async () => {
    const { top, child } = await going();
    expect(await send({ type: 'fill-do', what: 'undo' }, child)).toBeUndefined();
    expect(await send({ type: 'fill-do', what: 'undo' }, { ...top, documentId: 'old' })).toBeUndefined();
    expect(await send({ type: 'fill-do', what: 'undo' }, top)).toEqual({ ok: true });
    expect(world.said.filter((s) => s.message.type === 'fill-do')).toEqual([{ tabId: TAB, documentId: child.documentId, message: { type: 'fill-do', what: 'undo' } }]);
  });

  it('fill-do and fill-stop wait for the question', async () => {
    const { top } = await framed();
    await runs.startFill(TAB);
    expect(await send({ type: 'fill-do', what: 'retry' }, top)).toBeUndefined();
    expect(await send({ type: 'fill-stop' }, top)).toBeUndefined();
  });

  it('a poll reads every run: the good, the gone and the failed each on its own', async () => {
    const { child } = await going();
    for (let i = 0; i < 3; i++) await send({ type: 'fill-ask', fields }, child);
    world.gets.set('run-2', 404).set('run-3', 500);
    expect(await send({ type: 'fill-poll' }, child)).toMatchObject({ replies: [{ id: 'run-1' }], gone: ['run-2'], failed: ['run-3'] });
    expect(run()?.ids).toEqual(['run-1', 'run-3']);
  });

  it('a restarted worker goes on from storage at the next poll', async () => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    vi.resetModules();
    runs = await import('./runs');
    expect(await send({ type: 'fill-poll' }, child)).toMatchObject({ replies: [{ id: 'run-1' }] });
  });

  it('two tabs keep two runs', async () => {
    const a = await going('A');
    const b = await going('B', 8);
    await send({ type: 'fill-ask', fields }, a.child);
    await send({ type: 'fill-ask', fields }, b.child, 8);
    expect([run()?.ids, run(8)?.ids]).toEqual([['run-1'], ['run-2']]);
    await send({ type: 'fill-stop' }, a.top);
    expect(run(8)?.ids).toEqual(['run-2']);
  });
});

describe('from the document being filled (9b)', () => {
  const others = (top: Frame, child: Frame) =>
    [{ ...child, documentId: 'gh-old' }, { ...child, frameId: 4 }, frame(5, 'ad', 'https://ads.test/'), { ...child, frameId: 0, documentId: top.documentId }];

  it('its own Stop deletes its runs, also from a frame, and is not sent back; no other document may', async () => {
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    for (const f of [{ ...child, documentId: 'gh-old' }, { ...child, frameId: 4 }, frame(5, 'ad', 'https://ads.test/')]) {
      expect(await send({ type: 'fill-stop' }, f)).toBeUndefined();
    }
    expect(calls('DELETE')).toEqual([]);
    expect(await send({ type: 'fill-stop' }, child)).toEqual({ ok: true });
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
    expect(await send({ type: 'fill-poll' }, child)).toBeUndefined();
    expect(world.said.filter((s) => s.message.type === 'fill-stop')).toEqual([]);
    expect(run()?.documentId).toBe(child.documentId);
    expect(top.documentId).not.toBe(child.documentId);
  });

  it('its own Stop is acted on when the frame shows another posting of another board', async () => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    expect(await send({ type: 'fill-stop' }, { ...child, url: ghFrame('Other').url })).toEqual({ ok: true });
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
  });

  it('a Stop from the frame still being asked about is not acted on: the question stands', async () => {
    const { child } = await framed();
    await runs.startFill(TAB);
    expect(run()?.asking).toBe(true);
    const token = (run() as { token?: string }).token;
    expect(await send({ type: 'fill-stop' }, child)).toBeUndefined();
    expect((run() as { token?: string }).token).toBe(token);
  });

  it('asks the top document whether it is quiet, also after a Stop', async () => {
    const { top, child } = await going();
    expect(await send({ type: 'fill-quiet' }, child)).toEqual({ quiet: true });
    expect(world.said.at(-1)).toEqual({ tabId: TAB, documentId: top.documentId, message: { type: 'fill-quiet' } });
    await send({ type: 'fill-stop' }, top);
    expect(await send({ type: 'fill-quiet' }, child)).toEqual({ quiet: true });
  });

  it.each([[{ quiet: false }], [undefined], [{ quiet: 'true' }], [{}]])('a top document that answers %j is not quiet', async (answer) => {
    const { child } = await going();
    world.quiet = answer;
    expect(await send({ type: 'fill-quiet' }, child)).toEqual({ quiet: false });
  });

  it('a top document with no listener is not quiet', async () => {
    const { child } = await going();
    world.deaf = true;
    expect(await send({ type: 'fill-quiet' }, child)).toEqual({ quiet: false });
  });

  it('only the run\'s own frame is told', async () => {
    const { top, child } = await going();
    for (const f of others(top, child)) expect(await send({ type: 'fill-quiet' }, f)).toBeUndefined();
    expect(world.said.filter((s) => s.message.type === 'fill-quiet')).toEqual([]);
  });

  it('a run in the top frame is not asked about itself', async () => {
    world.local.data.set('fillSites', ['https://acme.test']);
    const top = frame(0, 't1', 'https://acme.test/apply');
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    expect(await send({ type: 'fill-quiet' }, top)).toBeUndefined();
  });
});

describe('the end of a run', () => {
  const inFlight = async (method: string) => {
    while (!world.requests.some((r) => r.method === method && world.hold === method)) await tick();
    world.hold = undefined;
  };

  it('Stop deletes every run of the tab and tells the document', async () => {
    const { top, child } = await going();
    for (let i = 0; i < 2; i++) await send({ type: 'fill-ask', fields }, child);
    expect(await send({ type: 'fill-stop' }, { ...child, documentId: 'gh-old' })).toBeUndefined();
    expect(await send({ type: 'fill-stop' }, top)).toEqual({ ok: true });
    expect(calls('DELETE')).toEqual(['/api/fill/run-1', '/api/fill/run-2']);
    expect(run()?.ids).toEqual([]);
    expect(world.said.at(-1)).toEqual({ tabId: TAB, documentId: child.documentId, message: { type: 'fill-stop' } });
  });

  it('a POST on the wire at Stop is deleted and not answered', async () => {
    const { top, child } = await going();
    world.hold = 'POST';
    const asked = send({ type: 'fill-ask', fields }, child);
    await inFlight('POST');
    await send({ type: 'fill-stop' }, top);
    world.release();
    expect(await asked).toBeUndefined();
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
    expect(run()?.ids).toEqual([]);
  });

  it('a poll on the wire at Stop is not answered', async () => {
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    world.hold = 'GET';
    const polled = send({ type: 'fill-poll' }, child);
    await inFlight('GET');
    await send({ type: 'fill-stop' }, top);
    world.release();
    expect(await polled).toBeUndefined();
  });

  it('a closed tab is forgotten and its runs deleted', async () => {
    const { child } = await going();
    for (let i = 0; i < 2; i++) await send({ type: 'fill-ask', fields }, child);
    await runs.forgetTab(TAB);
    expect([...world.session.data.keys()]).toEqual([]);
    expect(calls('DELETE')).toEqual(['/api/fill/run-1', '/api/fill/run-2']);
  });

  it('a run ended while an id is being written stays ended', async () => {
    const { child } = await going();
    world.hold = 'POST';
    const asked = send({ type: 'fill-ask', fields }, child);
    await inFlight('POST');
    // The tab closes between the read and the write of that id.
    const get = world.session.get;
    let closed: Promise<void> | undefined;
    world.session.get = async (keys) => {
      world.session.get = get;
      const read = await get(keys);
      closed = runs.forgetTab(TAB);
      for (let i = 0; i < 10; i++) await tick();
      return read;
    };
    world.release();
    await asked;
    await closed;
    expect(run()).toBeUndefined();
  });

  it('a report from the new page does not end the run a press is making for it', async () => {
    world.local.data.set('fillSites', ['https://acme.test']);
    const old = frame(0, 't1', 'https://acme.test/apply');
    world.tabs.set(TAB, [old]);
    await send({ type: 'fill-form', n: 3 }, old);
    await runs.startFill(TAB);
    const next = { ...old, documentId: 't2' };
    world.tabs.set(TAB, [next]);
    world.session.data.set(`forms:${TAB}`, { 0: { documentId: 't2', n: 3 } });
    // The press lands right after the report has read the old run.
    const get = world.session.get;
    let pressed: Promise<void> | undefined;
    world.session.get = async (keys) => {
      world.session.get = get;
      const read = await get(keys);
      pressed = runs.startFill(TAB);
      for (let i = 0; i < 30; i++) await tick();
      return read;
    };
    await send({ type: 'fill-form', n: 3 }, next);
    await pressed;
    expect(run()?.documentId).toBe('t2');
  });

  it('a tab closed during a press leaves nothing behind', async () => {
    await framed();
    await Promise.all([runs.startFill(TAB), runs.forgetTab(TAB)]);
    expect([...world.session.data.keys()]).toEqual([]);
  });

  it('Stop on a tab just closed does not bring the run back', async () => {
    const { top } = await going();
    await Promise.all([send({ type: 'fill-stop' }, top), runs.forgetTab(TAB)]);
    expect(run()).toBeUndefined();
  });

  it('a tab the extension may not run in is left alone, and nothing is broadcast', async () => {
    world.noScripting = true;
    await framed();
    await runs.startFill(TAB);
    expect(states()).toEqual([{ name: 'not-allowed' }]);
    expect(run()).toBeUndefined();
  });

  it('a frame that cannot be asked is not chosen', async () => {
    const { child } = await framed();
    world.noPost.add(child.documentId);
    await runs.startFill(TAB);
    expect(states()).toEqual([{ name: 'not-allowed' }]);
  });

  it('a page with no listener does not stop anything', async () => {
    world.deaf = true;
    const { top, child } = await going();
    expect(await send({ type: 'fill-state', state: { name: 'done' } }, child)).toEqual({ ok: true });
    expect(await send({ type: 'fill-do', what: 'undo' }, top)).toEqual({ ok: true });
    expect(world.injected).toHaveLength(1);
  });

  it.each([['the top frame', 0], ['the filled frame', 3]])('a new document in %s ends it', async (_name, frameId) => {
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    const next = frameId === 0 ? { ...top, documentId: 'top-2' } : { ...child, documentId: 'gh-2' };
    await send({ type: 'fill-form', n: 1 }, next);
    expect(run()).toBeUndefined();
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
  });

  it('a report from another frame, or the same document again, does not end it', async () => {
    const { top, child } = await going();
    await send({ type: 'fill-form', n: 1 }, frame(5, 'ad', 'https://ads.test/'));
    await send({ type: 'fill-form', n: 1 }, child);
    await send({ type: 'fill-form', n: 1 }, top);
    expect(run()?.documentId).toBe(child.documentId);
  });
});

describe('a paired desktop app', () => {
  const PAIRING = { port: 9, key: 'k'.repeat(43) }; // APP's port
  const toFrame = () => vi.spyOn(chrome.tabs, 'sendMessage');

  it('a press says so and does nothing else: nothing put in, asked or sent, from the pill, the menu or the hotkey', async () => {
    const { top } = await framed();
    world.local.data.set('pairing', PAIRING);
    const sent = toFrame();
    const injections = vi.spyOn(chrome.scripting, 'executeScript');
    for (const press of [() => send({ type: 'fill-start' }, top), () => runs.startFill(TAB, { frameId: 0 }), () => runs.startFill(TAB, {})]) {
      sent.mockClear();
      await press();
      expect(sent.mock.calls).toEqual([[TAB, { type: 'fill-ui', state: { name: 'desktop' } }, { frameId: 0 }]]);
    }
    expect(injections).not.toHaveBeenCalled();
    expect([world.requests, world.injected, run()]).toEqual([[], [], undefined]);
  });

  it('paired while a run waits for its answer: the ask sends nothing and says why, and unpairing lets a press start over', async () => {
    const { top, child } = await framed();
    await runs.startFill(TAB);
    await answer(true);
    world.local.data.set('pairing', PAIRING);
    expect(await send({ type: 'fill-ask', fields }, child)).toEqual({ ok: false, why: 'desktop' });
    await send({ type: 'fill-state', state: { name: 'desktop' } }, child);
    expect(world.requests).toEqual([]);
    world.local.data.delete('pairing');
    await runs.startFill(TAB);
    expect(world.injected).toHaveLength(2);
  });

  it('shows no pill', async () => {
    world.local.data.set('pairing', PAIRING);
    world.tabs.set(TAB, [company]);
    await send({ type: 'fill-form', n: 3 }, company);
    expect(world.said.filter((s) => s.message.type === 'fill-pill')).toEqual([]);
  });
});

describe('no script goes into a page once a desktop app is paired (I3)', () => {
  const PAIRING = { port: 9, key: 'k'.repeat(43) };
  const pair = () => void world.local.data.set('pairing', PAIRING);
  const desktop = () => states().filter((s) => s?.['name'] === 'desktop').length;
  type F = Awaited<ReturnType<typeof framed>>;
  const asked = async () => {
    const f = await framed();
    await runs.startFill(TAB);
    return f;
  };
  const again = async () => {
    world.maybe = 5;
    const f = await going();
    await send({ type: 'fill-ask', fields }, f.child);
    return f;
  };

  it.each<[string, () => Promise<F>, (f: F) => Promise<unknown>, number]>([
    ['a press of the hotkey', framed, () => runs.startFill(TAB, {}), 1],
    ['the right-click item', framed, () => runs.startFill(TAB, { frameId: 3 }), 1],
    // The top frame has no form of its own: only then does the pill look at the frames.
    ['the look for the pill', framed, (f) => send({ type: 'fill-form', n: 0 }, f.top), 0],
    ['a yes to the question', asked, (f) => answer(true), 1],
    ['Try again', again, (f) => send({ type: 'fill-do', what: 'retry' }, f.top), 1],
    ['More', again, (f) => send({ type: 'fill-do', what: 'more' }, f.top), 1],
    ['yes to the job', again, (f) => send({ type: 'fill-do', what: 'job', id: '5' }, f.top), 1],
    ['a press on the next page', async () => {
      const f = await going();
      await send({ type: 'fill-state', state: { name: 'next-page' } }, f.child);
      return f;
    }, (f) => send({ type: 'fill-start' }, f.top), 1],
  ])('%s', async (_what, before, path, told) => {
    const f = await before();
    const [scripts, injected, sites] = [world.scripts, [...world.injected], world.local.data.get('fillSites')];
    pair();
    await path(f);
    expect([world.scripts - scripts, world.injected, desktop(), world.local.data.get('fillSites')]).toEqual([0, injected, told, sites]);
    expect(world.said.filter((s) => s.message.type === 'fill-do')).toEqual([]);
  });

  it('paired while a press looks at the frames: no question, nothing put in', async () => {
    await framed();
    world.stuck = (i) => (i.allFrames && pair(), false);
    await runs.startFill(TAB);
    expect([states(), run(), world.injected]).toEqual([[{ name: 'desktop' }], undefined, []]);
  });

  it('paired while the react-select helper goes in: the press ends there, with no other call into the page', async () => {
    await asked();
    const warned = vi.spyOn(console, 'warn');
    world.stuck = (i) => ((i.func as { name?: string } | undefined)?.name === 'rsHelper' && pair(), false);
    await answer(true);
    expect([world.injected, desktop(), world.said.filter((s) => s.message.type === 'fill-stop'), warned.mock.calls]).toEqual([[], 1, [], []]);
    warned.mockRestore();
  });

  it('paired while fill.js goes in: it is told to stop', async () => {
    const f = await asked();
    world.onInject = async () => pair();
    await answer(true);
    expect(world.said.filter((s) => s.message.type === 'fill-stop').map((s) => s.documentId)).toEqual([f.child.documentId]);
  });
});

describe('the address or the pairing changes (I3, M3)', () => {
  const NEW = 'http://127.0.0.1:10';
  const PAIRING = { port: 10, key: 'k'.repeat(43) };
  /** As Chrome reports it: stored already, with what was there before. */
  const change = (next: { address?: string; pairing?: unknown }) => {
    const changes = Object.fromEntries(Object.entries(next).map(([k, v]) => [k, { oldValue: world.local.data.get(k), newValue: v }]));
    for (const [k, v] of Object.entries(next)) world.local.data.set(k, v);
    return runs.targetChanged(changes);
  };
  const deletes = () => world.urls.filter((u) => u.startsWith('DELETE')).map((u) => u.slice('DELETE '.length));
  const two = async () => {
    const a = await going();
    await send({ type: 'fill-ask', fields }, a.child);
    const b = await framed('Other', 8);
    await runs.startFill(8);
    return { a, b };
  };

  it.each<[string, { address: string; pairing?: unknown }, string]>([
    ['another web address', { address: NEW }, 'stopped'],
    ['a desktop app paired', { address: NEW, pairing: PAIRING }, 'desktop'],
  ])('%s: every run and open question ends, deleted at the old address', async (_what, next, told) => {
    const { a, b } = await two();
    world.said.length = 0;
    await change(next);
    expect([run(), run(8), deletes()]).toEqual([undefined, undefined, [`${APP}/api/fill/run-1`]]);
    expect(states()).toEqual([{ name: told }, { name: told }]);
    expect(world.said.filter((s) => s.message.type === 'fill-stop').map((s) => s.documentId)).toEqual([a.child.documentId]);
    await answer(true, 8);
    expect(world.injected).toHaveLength(1);
  });

  it('the address it ran at paired as the desktop app: nothing is sent there', async () => {
    await two();
    await change({ pairing: { port: 9, key: PAIRING.key } });
    expect([run(), deletes()]).toEqual([undefined, []]);
  });

  it('a finished run is forgotten and deleted with nothing on screen', async () => {
    const f = await going();
    await send({ type: 'fill-ask', fields }, f.child);
    await send({ type: 'fill-state', state: { name: 'done' } }, f.child);
    world.said.length = 0;
    await change({ address: NEW });
    expect([run(), deletes().length, states()]).toEqual([undefined, 1, []]);
  });
});

describe('the pill', () => {
  const pills = () => world.said.filter((s) => s.message.type === 'fill-pill').map((s) => [s.documentId, (s.message as unknown as { on: boolean }).on]);
  const report = (f: Frame, n: number) => send({ type: 'fill-form', n }, f);
  const ad = frame(5, 'ad', 'https://ads.test/');
  const gh = ghFrame('Acme');

  it('shows for the top frame\'s own form, says so once, and goes when the form goes', async () => {
    world.tabs.set(TAB, [company]);
    await report(company, 0);
    expect(pills()).toEqual([]);
    await report(company, 3);
    await report(company, 4);
    expect(pills()).toEqual([['top-1', true]]);
    await report(company, 0);
    expect(pills()).toEqual([['top-1', true], ['top-1', false]]);
    await report(company, 2);
    expect(pills().at(-1)).toEqual(['top-1', true]);
    expect(pills()).toHaveLength(3);
  });
  it('shows for a vendor frame\'s form, whichever reports first, and not for another frame\'s', async () => {
    world.tabs.set(TAB, [company, gh, ad]);
    await report(ad, 9);
    await report(company, 0);
    expect(pills()).toEqual([]);
    await report(gh, 4);
    expect(pills()).toEqual([['top-1', true]]);
    await report(gh, 0);
    expect(pills().at(-1)).toEqual(['top-1', false]);
  });
  it('waits for the top frame\'s own report', async () => {
    world.tabs.set(TAB, [company, gh]);
    await report(gh, 4);
    expect(pills()).toEqual([]);
    await report(company, 0);
    expect(pills()).toEqual([['top-1', true]]);
  });
  it('does not show for a vendor frame of the page before, and is told anew to a new top document', async () => {
    world.tabs.set(TAB, [company, gh]);
    await report(gh, 4);
    await report(company, 0);
    const next = frame(0, 'top-2', 'https://acme.test/about');
    world.tabs.set(TAB, [next]);
    await report(next, 0);
    expect(pills()).toEqual([['top-1', true]]);
    await report(next, 2);
    expect(pills()).toEqual([['top-1', true], ['top-2', true]]);
  });
});

describe('a hidden frame is never chosen (C1)', () => {
  it('a vendor frame inside another frame is not taken for that frame', async () => {
    const { child } = await framed();
    // A visible frame of the page holds the hidden vendor frame and passes on what it is posted.
    world.nested.set(child.documentId, 'middle');
    world.visible = new Set(['middle']);
    await runs.startFill(TAB);
    expect(states()).toEqual([{ name: 'not-allowed' }]);
    expect(run()).toBeUndefined();
  });
});

describe('a tab that does not answer (I1)', () => {
  it.each([
    ['its documents', (i: { files?: string[] }) => !i.files],
    // The page goes quiet once chosen: the react-select helper's call and fill.js, and the press waits for one limit only.
    ['the run\'s scripts', (i: { files?: string[]; func?: unknown }) => !!i.files || (i.func as { name?: string } | undefined)?.name === 'rsHelper'],
  ])('holds only itself, and the press ends with a message: %s', async (name, what) => {
    vi.useFakeTimers();
    try {
      world.local.data.set('fillSites', ['https://job-boards.greenhouse.io a', 'https://job-boards.greenhouse.io b']);
      const report = async (board: string, tabId: number) => {
        const p = framed(board, tabId);
        await vi.advanceTimersByTimeAsync(100);
        return p;
      };
      const a = await report('a', TAB);
      await report('b', 8);
      // With no run yet, the top frame's own report (content.js sends one) says where to put the failure. A run names it.
      if (name === 'its documents') {
        const told = send({ type: 'fill-form', n: 0 }, a.top);
        await vi.advanceTimersByTimeAsync(100);
        await told;
      }
      world.stuck = (i) => i.tabId === TAB && what(i);
      let pressed = false;
      const hung = runs.startFill(TAB).then(() => (pressed = true));
      const other = runs.startFill(8);
      await vi.advanceTimersByTimeAsync(200);
      await other;
      expect(world.injected).toEqual(['gh-b-8:fill.js']);
      const limit = name === 'the run\'s scripts' ? runs.INJECT_LIMIT_MS : 2 * runs.FRAME_LIMIT_MS;
      await vi.advanceTimersByTimeAsync(limit - 500);
      expect(pressed).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(pressed).toBe(true);
      await hung;
      expect(world.said.filter((s) => s.tabId === TAB && s.message.type === 'fill-ui').map((s) => [s.documentId, s.message.state])).toEqual([[a.top.documentId, { name: 'failed' }]]);
      expect(run()).toBeUndefined();
      // And the tab can be tried again.
      world.stuck = () => false;
      const again = runs.startFill(TAB);
      await vi.advanceTimersByTimeAsync(200);
      await again;
      expect(world.injected).toContain('gh-a-7:fill.js');
    } finally {
      vi.useRealTimers();
    }
  });

  it('two tabs saying yes at once both keep their site', async () => {
    const a = await framed('a');
    const b = await framed('b', 8);
    await runs.startFill(TAB);
    await runs.startFill(8);
    await Promise.all([answer(true), answer(true, 8)]);
    expect((world.local.data.get('fillSites') as string[]).sort()).toEqual(['https://job-boards.greenhouse.io a', 'https://job-boards.greenhouse.io b']);
  });
});

describe('a yes belongs to its question (I2)', () => {
  it('a yes to the question before, given while a press is under way, stores and injects nothing', async () => {
    const { top } = await framed('A');
    await runs.startFill(TAB);
    const seen = await asked();
    world.tabs.set(TAB, [company, ghFrame('B', 'b')]);
    world.visible.add('b');
    await send({ type: 'fill-form', n: 4 }, ghFrame('B', 'b'));
    await Promise.all([runs.startFill(TAB), Promise.resolve().then(() => seen.say({ token: seen.token, yes: true }))]);
    await turn();
    expect(world.local.data.get('fillSites')).toBeUndefined();
    expect(world.injected).toEqual([]);
    expect(run()).toMatchObject({ key: 'https://job-boards.greenhouse.io b', asking: true });
  });

  it('a yes that waits behind a press which replaces the run is not one to the new question', async () => {
    await framed('A');
    await runs.startFill(TAB);
    const seen = await asked();
    // Another document in the frame, which has not reported itself: only the press finds out.
    world.tabs.set(TAB, [company, ghFrame('B', 'b')]);
    world.visible.add('b');
    const press = runs.startFill(TAB, {});
    seen.say({ token: seen.token, yes: true });
    await press;
    await turn();
    expect([world.injected, world.local.data.get('fillSites')]).toEqual([[], undefined]);
    expect(run()).toMatchObject({ asking: true });
  });
});

describe('an ended run, and only an ended one, gives way to a new press (rulings)', () => {
  const state = (name: string, f: Frame) => send({ type: 'fill-state', state: { name } }, f);
  /** A press of its own, not the second of a double one. */
  const pressedAgain = async () => {
    const before = world.injected.length;
    const later = Date.now() + 1_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await runs.startFill(TAB);
    vi.mocked(Date.now).mockRestore();
    return world.injected.length > before;
  };

  it.each<[string, number, number]>([['two quick presses', 150, 1], ['a press half a second later', 500, 2], ['the clock set back', -3_600_000, 2]])(
    '%s after done', async (_what, gap, injections) => {
      const { child } = await framed();
      world.local.data.set('fillSites', ['https://job-boards.greenhouse.io acme']);
      const now = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
      await runs.startFill(TAB);
      await state('done', child);
      now.mockReturnValue(5_000_000 + gap);
      await runs.startFill(TAB);
      now.mockRestore();
      expect(world.injected).toHaveLength(injections);
    });

  it('a press at once after "no form" starts over', async () => {
    const { child } = await going();
    await state('no-form', child);
    const before = world.injected.length;
    await runs.startFill(TAB);
    expect(world.injected.length).toBe(before + 1);
  });

  it('a press at once after Stop starts over', async () => {
    const { top } = await going();
    await send({ type: 'fill-stop' }, top);
    const before = world.injected.length;
    await runs.startFill(TAB);
    expect(world.injected.length).toBe(before + 1);
  });

  it.each([false, true])('a press while an Undo waits is ignored: no run, no question, the old one stays (stopped: %s)', async (stopped) => {
    // An unnamed board is asked every time: a new run would bring the question.
    const top = frame(0, 'top-1', 'https://jobs.lever.co/a%20b/x');
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-form', n: 3 }, top);
    await runs.startFill(TAB);
    await answer(true);
    await send({ type: 'fill-ask', fields }, top);
    if (stopped) await send({ type: 'fill-stop' }, top);
    await send({ type: 'fill-do', what: 'undo' }, top);
    await state('undoing', top);
    const [held, said] = [run(), world.said.length];
    expect(await pressedAgain()).toBe(false);
    expect([run(), world.said.length, calls('DELETE').length]).toEqual([held, said, stopped ? 1 : 0]);
    await state('undone', top);
    expect(await pressedAgain()).toBe(false);
    expect(run()).toMatchObject({ asking: true });
  });

  it.each(['done', 'ai-failed', 'offline', 'old-app', 'busy', 'no-address', 'failed', 'no-form', 'stopped', 'undone', 'gone'])('after %s', async (name) => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    await state(name, child);
    expect(await pressedAgain()).toBe(true);
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
  });
  it.each(['working', 'something-else'])('not after %s', async (name) => {
    const { child } = await going();
    await state(name, child);
    expect(await pressedAgain()).toBe(false);
  });
  it('a name not listed leaves an ended run ended', async () => {
    const { child } = await going();
    await state('done', child);
    await state('something-else', child);
    expect(await pressedAgain()).toBe(true);
  });
  it('a run that works again is live again', async () => {
    const { child } = await going();
    await state('ai-failed', child);
    await state('working', child);
    expect(await pressedAgain()).toBe(false);
  });
  it.each(['retry', 'more'] as const)('%s makes a stopped run live again', async (what) => {
    const { top, child } = await going();
    await send({ type: 'fill-stop' }, top);
    await send({ type: 'fill-do', what }, top);
    expect(await send({ type: 'fill-ask', fields }, child)).toMatchObject({ ok: true });
    expect(await pressedAgain()).toBe(false);
  });
  it('a "done" that lands together with a retry leaves the run live, and fill.js is not put in again', async () => {
    const { top, child } = await going();
    world.onAsk = () => {
      world.onAsk = undefined;
      return state('done', child);
    };
    await send({ type: 'fill-do', what: 'retry' }, top);
    expect(world.injected).toEqual([`${child.documentId}:fill.js`]);
    expect(await pressedAgain()).toBe(false);
  });
  it('after next-page a press starts over', async () => {
    const { child } = await going();
    await state('next-page', child);
    expect(await pressedAgain()).toBe(true);
  });
  it.each(['retry', 'put-back'] as const)('%s after a done run reaches the same fill.js and injects nothing', async (what) => {
    const { top, child } = await going();
    await state('done', child);
    await send({ type: 'fill-do', what }, top);
    expect(world.injected).toHaveLength(1);
    expect(world.said.filter((s) => s.message.type === 'fill-do')).toEqual([{ tabId: TAB, documentId: child.documentId, message: { type: 'fill-do', what } }]);
  });
  it.each([['put-back', true], ['go', false]] as const)('after Stop, %s lets the document ask again: %s', async (what, may) => {
    const { top, child } = await going();
    await send({ type: 'fill-stop' }, top);
    await send({ type: 'fill-do', what }, top);
    expect((await send({ type: 'fill-ask', fields }, child)) !== undefined).toBe(may);
  });
  it.each(['retry', 'more', 'job'] as const)('%s after the board changed ends that run, says so, and leaves the other tab', async (what) => {
    world.maybe = 4;
    const { top, child } = await going();
    const other = await going('B', 8);
    await send({ type: 'fill-ask', fields }, child);
    await send({ type: 'fill-ask', fields }, other.child, 8);
    await state('ai-failed', child);
    world.tabs.set(TAB, [top, { ...child, url: ghFrame('Other').url }]);
    const before = world.injected.length;
    await send({ type: 'fill-do', what, ...(what === 'job' && { id: '4' }) }, top);
    expect(world.injected).toHaveLength(before);
    expect(world.said.filter((s) => s.message.type === 'fill-do')).toEqual([]);
    expect(states().at(-1)).toEqual({ name: 'failed' });
    expect(run()).toBeUndefined();
    expect(run(8)?.ids).toEqual(['run-2']);
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
  });
  it('a retry whose document is gone says there is no form', async () => {
    const { top } = await going();
    world.tabs.set(TAB, [top]);
    await send({ type: 'fill-do', what: 'retry' }, top);
    expect(states().at(-1)).toEqual({ name: 'no-form' });
    expect(run()).toBeUndefined();
  });
  it.each(['undo', 'clear-changed'] as const)('%s ends it, another action does not', async (what) => {
    const { top } = await going();
    await send({ type: 'fill-do', what: 'go' }, top);
    expect(await pressedAgain()).toBe(false);
    await send({ type: 'fill-do', what }, top);
    expect(await pressedAgain()).toBe(true);
  });
  it('a stopped run asks and polls no more, and a late "working" does not revive it', async () => {
    const { top, child } = await going();
    await send({ type: 'fill-stop' }, top);
    await state('working', child);
    expect(await send({ type: 'fill-ask', fields }, child)).toBeUndefined();
    expect(await send({ type: 'fill-poll' }, child)).toBeUndefined();
    expect(world.requests).toEqual([]);
    expect(await pressedAgain()).toBe(true);
  });
  it('the worker stopped between the yes and the injection: the next press starts over', async () => {
    const { child } = await framed();
    world.local.data.set('fillSites', ['https://job-boards.greenhouse.io acme']);
    await runs.startFill(TAB);
    // As storage is when the worker dies there: agreed, not yet injected.
    const { injected: _gone, ...left } = run() as ReturnType<typeof run> & { injected?: true };
    world.session.data.set(`run:${TAB}`, left);
    vi.resetModules();
    runs = await import('./runs');
    expect(await pressedAgain()).toBe(true);
    expect(world.injected.at(-1)).toBe(`${child.documentId}:fill.js`);
  });
  it('a Stop while fill.js is going in is kept: the script is told, and its ask gets nothing', async () => {
    const { top, child } = await framed();
    await runs.startFill(TAB);
    world.onInject = () => send({ type: 'fill-stop' }, top);
    await answer(true);
    expect(world.said.filter((s) => s.message.type === 'fill-stop').map((s) => s.documentId)).toEqual([child.documentId, child.documentId]);
    expect(await send({ type: 'fill-ask', fields }, child)).toBeUndefined();
    expect(world.requests).toEqual([]);
  });
  it('a run that is replaced tells its script to stop, one still asking has none', async () => {
    await framed();
    await runs.startFill(TAB);
    await runs.startFill(TAB);
    expect(world.said.filter((s) => s.message.type === 'fill-stop')).toEqual([]);
    await runs.forgetTab(TAB);
    const { child } = await going();
    await framed('Other');
    await runs.startFill(TAB);
    expect(world.said.filter((s) => s.message.type === 'fill-stop').map((s) => s.documentId)).toEqual([child.documentId]);
  });
});

describe('the job question (ruling)', () => {
  const posted = () => world.requests.filter((r) => r.method === 'POST').at(-1)!.body as { jobId?: number };

  it('its yes sends that job with the next ask', async () => {
    world.maybe = 4;
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    expect(posted().jobId).toBeUndefined();
    await send({ type: 'fill-state', state: { name: 'done' } }, child);
    expect(await send({ type: 'fill-do', what: 'job', id: '4' }, top)).toEqual({ ok: true });
    expect(world.said.at(-1)).toMatchObject({ documentId: child.documentId, message: { type: 'fill-do', what: 'job', id: '4' } });
    await send({ type: 'fill-ask', fields }, child);
    expect(posted().jobId).toBe(4);
    // fill.js had left with "done": it is in again, and the run is live.
    await runs.startFill(TAB);
    expect(world.injected).toHaveLength(1);
  });

  it.each([['another job', 4, '5'], ['no id', 4, undefined], ['a run that asked about none', undefined, '4']])('%s is not believed', async (_name, maybe, id) => {
    world.maybe = maybe;
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    expect(await send({ type: 'fill-do', what: 'job', ...(id && { id }) }, top)).toBeUndefined();
    await send({ type: 'fill-ask', fields }, child);
    expect(posted().jobId).toBeUndefined();
  });
});

describe('one form gets one resume (backlog 249)', () => {
  const posted = () => world.requests.filter((r) => r.method === 'POST').at(-1)!.body as { jobId?: number; resume?: string };
  const used = (source: string) => ({ resume: { used: { source, name: 'x.pdf' } } });
  const ask = async (child: Frame) => {
    await send({ type: 'fill-ask', fields }, child);
    return [posted().resume, posted().jobId];
  };
  const press = async (child: Frame) => {
    await send({ type: 'fill-state', state: { name: 'done' } }, child);
    await runs.startFill(TAB, undefined);
    if (run()?.asking) await answer(true);
  };
  const late = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);

  it.each([['job', 'job'], ['general', 'general'], ['uploaded', 'general']])('a file from %s: every later ask says %s, the next press too', async (source, says) => {
    world.more = used(source);
    const { child } = await going();
    expect(await ask(child)).toEqual([undefined, undefined]);
    expect(await ask(child)).toEqual([says, undefined]);
    late();
    await press(child);
    expect(await ask(child)).toEqual([says, undefined]);
  });

  it('says that the file is in the form only once one went in', async () => {
    const said = () => (posted() as { attached?: true }).attached;
    world.more = { ...used('general'), items: [] };
    const { top, child } = await going();
    await ask(child);
    await send({ type: 'fill-do', what: 'general' }, top);
    await ask(child);
    expect([posted().resume, said()]).toEqual(['general', undefined]);
    world.more = used('general');
    await ask(child);
    await ask(child);
    expect(said()).toBe(true);
    late();
    await press(child);
    await ask(child);
    expect(said()).toBe(true);
  });

  it('an answer without a file in it, or from an app that says nothing of it, binds nothing', async () => {
    const { child } = await going();
    await ask(child);
    world.more = { ...used('job'), items: [] };
    expect(await ask(child)).toEqual([undefined, undefined]);
    expect(await ask(child)).toEqual([undefined, undefined]);
  });

  it('a Reset before the next press starts from nothing; one put back does not', async () => {
    world.more = used('general');
    for (const [whats, says] of [[['undo'], undefined], [['undo', 'put-back'], 'general']] as const) {
      const { top, child } = await going();
      await ask(child);
      for (const what of whats) await send({ type: 'fill-do', what }, top);
      late();
      await press(child);
      expect(await ask(child)).toEqual([says, undefined]);
      await runs.forgetTab(TAB);
    }
  });

  it.each([['address', 'https://acme.test/jobs/1', 'https://acme.test/jobs/2'], ['hash', 'https://acme.test/#/jobs/1', 'https://acme.test/#/jobs/2']])('another posting in the same document, told by its %s, starts from nothing', async (_, first, second) => {
    world.more = used('job');
    const page = frame(0, 'top-1', first);
    world.tabs.set(TAB, [page]);
    await send({ type: 'fill-form', n: 3 }, page);
    await runs.startFill(TAB);
    await answer(true);
    await ask(page);
    const next = { ...page, url: second };
    world.tabs.set(TAB, [next]);
    late();
    await press(next);
    expect(await ask(next)).toEqual([undefined, undefined]);
  });

  it("the job the user said yes to goes with its resume to the next press", async () => {
    world.maybe = 4;
    const { top, child } = await going();
    await ask(child);
    await send({ type: 'fill-do', what: 'job', id: '4' }, top);
    world.more = used('job');
    expect(await ask(child)).toEqual([undefined, 4]);
    late();
    await press(child);
    expect(await ask(child)).toEqual(['job', 4]);
  });

  it('out of date: Update opens that job in the app, Use general says so with the next ask, Use updated asks as before', async () => {
    world.more = { job: { id: 12, title: 'T', company: 'C', read: 'ready' }, resume: { ask: { what: 'a number changed' } }, items: [{ id: 'f1', state: 'left', why: 'needs-resume' }] };
    const { top, child } = await going();
    expect(await send({ type: 'fill-do', what: 'update-resume' }, top)).toEqual({ ok: false });
    await ask(child);
    expect(await send({ type: 'fill-do', what: 'update-resume', id: '99' }, top)).toEqual({ ok: true });
    expect(world.opened).toEqual([`${APP}/?job=12&show=resume`]);
    await send({ type: 'fill-state', state: { name: 'done' } }, child);
    for (const [what, says] of [['own', undefined], ['general', 'general']] as const) {
      expect(await send({ type: 'fill-do', what }, top)).toEqual({ ok: true });
      expect(world.said.at(-1)).toMatchObject({ documentId: child.documentId, message: { type: 'fill-do', what } });
      expect(await ask(child)).toEqual([says, undefined]);
    }
  });
});

describe('leaving for a page we do not serve', () => {
  it.each([
    ['http', frame(0, 'top-2', 'http://acme.test/')],
    ['a sandboxed page', frame(0, 'top-2', 'https://acme.test/', 'null')],
  ])('%s ends the run and deletes it in the app', async (_name, next) => {
    const { child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    expect(await send({ type: 'fill-form', n: 0 }, next)).toBeUndefined();
    expect(run()).toBeUndefined();
    expect(calls('DELETE')).toEqual(['/api/fill/run-1']);
    expect((world.session.data.get(`forms:${TAB}`) as Record<number, { documentId: string }>)[0]?.documentId).not.toBe('top-2');
  });
});

describe('an unnamed board is only itself', () => {
  const lever = (path: string, id = 't') => frame(0, id, `https://jobs.lever.co/${path}`);
  const asked = async (f: Frame) => {
    world.tabs.set(TAB, [f]);
    await send({ type: 'fill-form', n: 3 }, f);
    await runs.startFill(TAB);
  };

  it('a yes given after the document moved to another one injects nothing', async () => {
    await asked(lever('a%20b'));
    world.tabs.set(TAB, [lever('c%20d')]);
    await answer(true);
    expect(world.injected).toEqual([]);
  });
  it('the run does not answer under another address, and does under a hash of its own', async () => {
    await asked(lever('a%20b'));
    await answer(true);
    expect(await send({ type: 'fill-ask', fields }, lever('c%20d'))).toBeUndefined();
    expect(world.requests).toEqual([]);
    expect(await send({ type: 'fill-ask', fields }, lever('a%20b#apply'))).toMatchObject({ ok: true });
  });
});

describe('a silent frame never holds up a fill', () => {
  const ad = frame(5, 'ad', 'https://ads.test/');
  /** As Chrome: a call for all frames waits for the silent one too. */
  const silent = (...docs: string[]) => (i: { allFrames?: boolean; documentIds?: string[]; frameIds?: number[] }) =>
    !!i.allFrames || !!i.documentIds?.some((d) => docs.includes(d)) || (!!i.frameIds && docs.includes('top-1'));
  /** Runs `p` on a fake clock and says how long it took, up to 20 s. */
  async function timed(p: () => Promise<unknown>) {
    let ms = 0;
    let done = false;
    const running = p().then(() => (done = true));
    while (!done && ms < 20_000) {
      await vi.advanceTimersByTimeAsync(100);
      ms += 100;
    }
    expect(done).toBe(true);
    await running;
    return ms;
  }
  const withAd = async (board = 'Acme') => {
    const { top, child } = await framed(board);
    world.tabs.set(TAB, [top, child, ad]);
    await send({ type: 'fill-form', n: 9 }, ad);
    world.local.data.set('fillSites', ['https://job-boards.greenhouse.io acme']);
    return { top, child };
  };
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());
  const set = async () => {
    const p = withAd();
    await vi.advanceTimersByTimeAsync(500);
    return p;
  };

  it('a press goes on with the frames that answer', async () => {
    const { child } = await set();
    world.stuck = silent('ad');
    expect(await timed(() => runs.startFill(TAB))).toBeLessThanOrEqual(2 * runs.FRAME_LIMIT_MS + 500);
    expect(world.injected).toEqual([`${child.documentId}:fill.js`]);
    expect(states()).toEqual([]);
  });

  it('a right-click in the top frame starts with nothing counted and a silent frame', async () => {
    const top = frame(0, 'top-1', 'https://acme.test/apply');
    world.tabs.set(TAB, [top, ad]);
    world.stuck = silent('ad');
    await timed(() => runs.startFill(TAB, {}));
    expect(run()).toMatchObject({ documentId: 'top-1', asking: true });
  });

  it('a silent frame with the only form is no form', async () => {
    const top = frame(0, 'top-1', 'https://acme.test/careers');
    const child = ghFrame('Acme', 'gh', 3);
    world.tabs.set(TAB, [top, child]);
    world.visible.add('gh');
    await timed(() => send({ type: 'fill-form', n: 8 }, child));
    world.stuck = silent('gh');
    await timed(() => runs.startFill(TAB));
    expect(states()).toEqual([{ name: 'no-form' }]);
  });

  it('a silent frame that does not post its value is passed over', async () => {
    const { child } = await set();
    world.stuck = (i) => !!i.documentIds?.includes(child.documentId) && !!i.func && (i.func as () => void).toString().includes('postMessage');
    expect(await timed(() => runs.startFill(TAB))).toBeLessThan(runs.INJECT_LIMIT_MS);
    expect(states()).toEqual([{ name: 'not-allowed' }]);
  });

  it.each([['another frame', ['ad']], ['its own document', ['ad', 'gh-Acme-7']], ['the whole page', ['ad', 'gh-Acme-7', 'top-1']]])(
    'a press leaves a live run alone while %s is silent', async (_name, docs) => {
      const { child } = await set();
      await timed(() => runs.startFill(TAB));
      await timed(() => send({ type: 'fill-ask', fields }, child));
      world.stuck = silent(...docs);
      await timed(() => runs.startFill(TAB));
      expect(run()?.ids).toEqual(['run-1']);
      expect(calls('DELETE')).toEqual([]);
      expect(states()).toEqual([]);
      expect(world.injected).toHaveLength(1);
    });

  it.each([['retry', undefined], ['more', undefined], ['job', '4']] as const)(
    '%s leaves a live run as it is while its document is silent', async (what, id) => {
      world.maybe = 4;
      const { top, child } = await set();
      await timed(() => runs.startFill(TAB));
      await timed(() => send({ type: 'fill-ask', fields }, child));
      const before = run();
      const heard = world.said.length;
      world.stuck = silent(child.documentId);
      await timed(() => send({ type: 'fill-do', what, ...(id && { id }) }, top));
      expect(run()).toEqual(before);
      expect(calls('DELETE')).toEqual([]);
      expect(world.said).toHaveLength(heard);
      expect(world.injected).toHaveLength(1);
    });

  it('a yes whose document is silent by then ends the run with a message', async () => {
    const { top, child } = await set();
    world.local.data.delete('fillSites');
    await timed(() => runs.startFill(TAB));
    world.stuck = silent(child.documentId);
    await timed(() => answer(true));
    expect(world.injected).toEqual([]);
    expect(run()).toBeUndefined();
    expect(states().at(-1)).toEqual({ name: 'failed' });
  });

  it('a top frame that refuses when asked alone ends the press with a message', async () => {
    const { top } = await set();
    await timed(() => send({ type: 'fill-form', n: 0 }, top));
    world.stuck = silent('ad');
    world.noTop = true;
    await timed(() => runs.startFill(TAB));
    expect(states()).toEqual([{ name: 'failed' }]);
    expect(world.injected).toEqual([]);
  });

  it('Stop does not wait for the pill to look at the frames', async () => {
    const { top, child } = await set();
    await timed(() => runs.startFill(TAB));
    world.stuck = silent('ad');
    // Two reports whose pill has to look for a live vendor frame.
    const reports = [send({ type: 'fill-form', n: 0 }, top), send({ type: 'fill-form', n: 0 }, top)];
    await vi.advanceTimersByTimeAsync(100);
    const told = () => world.said.filter((s) => s.message.type === 'fill-stop').map((s) => s.documentId);
    const stopping = send({ type: 'fill-stop' }, top);
    await vi.advanceTimersByTimeAsync(100);
    expect(told()).toEqual([child.documentId]);
    await timed(() => Promise.all([stopping, ...reports]));
  });
});

describe('an action after the run has ended (N2)', () => {
  const ended = async (name = 'done') => {
    world.maybe = 4;
    const f = await going();
    await send({ type: 'fill-ask', fields }, f.child);
    await send({ type: 'fill-state', state: { name } }, f.child);
    return f;
  };

  it.each([['retry', undefined], ['more', undefined], ['job', '4']] as const)('%s tells the fill.js that is there, and may ask again', async (what, id) => {
    const { top, child } = await ended();
    await send({ type: 'fill-do', what, ...(id && { id }) }, top);
    expect(world.injected).toEqual([`${child.documentId}:fill.js`]);
    expect(world.said.filter((s) => s.message.type === 'fill-do').map((s) => s.documentId)).toEqual([child.documentId]);
    expect(await send({ type: 'fill-ask', fields }, child)).toMatchObject({ ok: true });
  });

  it('not while it runs, and not for an action that asks nothing', async () => {
    const { top, child } = await going();
    await send({ type: 'fill-do', what: 'retry' }, top);
    await send({ type: 'fill-state', state: { name: 'done' } }, child);
    await send({ type: 'fill-do', what: 'go' }, top);
    await send({ type: 'fill-do', what: 'undo' }, top);
    expect(world.injected).toHaveLength(1);
  });

  it('a document that is gone by then ends the run', async () => {
    const { top } = await ended();
    world.tabs.set(TAB, [company]);
    await send({ type: 'fill-do', what: 'retry' }, top);
    expect(run()).toBeUndefined();
    expect(states().at(-1)).toEqual({ name: 'no-form' });
  });

  /** What the filled frame was sent. */
  const sent = (child: Frame) => world.said.filter((s) => s.documentId === child.documentId).map((s) => s.message.type);
  const stopOnce = (top: Frame) => async () => {
    world.onAsk = undefined;
    await send({ type: 'fill-stop' }, top);
  };

  it.each(['working', 'done'])('a Stop while a retry asks the document is not followed by it (%s)', async (name) => {
    const { top, child } = await ended(name);
    world.onAsk = stopOnce(top);
    await send({ type: 'fill-do', what: 'retry' }, top);
    expect(sent(child)).toEqual(['fill-stop']);
    expect(world.injected).toHaveLength(1);
  });

  it('nor by a retry that was waiting its turn when it came', async () => {
    const { top, child } = await ended();
    world.onAsk = stopOnce(top);
    await Promise.all([send({ type: 'fill-do', what: 'retry' }, top), send({ type: 'fill-do', what: 'retry' }, top)]);
    expect(sent(child)).toEqual(['fill-stop']);
    expect(world.injected).toHaveLength(1);
  });

  it('does not touch a run that replaced this one meanwhile', async () => {
    const { top, child } = await ended();
    // Another frame of the page, with more fields: the next press takes it.
    const other = ghFrame('Other', 'gh-Other', 4);
    world.tabs.set(TAB, [company, child, other]);
    world.visible.add(other.documentId);
    await send({ type: 'fill-form', n: 9 }, other);
    // The press lands right after the retry has read the run it was for.
    const get = world.session.get;
    let pressed: Promise<void> | undefined;
    world.session.get = async (keys) => {
      world.session.get = get;
      const read = await get(keys);
      // A press of its own, not the second of a double one.
      const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000);
      pressed = runs.startFill(TAB);
      later.mockRestore();
      for (let i = 0; i < 30; i++) await tick();
      return read;
    };
    expect(await send({ type: 'fill-do', what: 'retry' }, top)).toEqual({ ok: false, reason: TEXTS.runOver });
    await pressed;
    expect(run()).toMatchObject({ documentId: other.documentId, asking: true });
    expect(world.said.filter((s) => s.message.type === 'fill-do')).toEqual([]);
  });
});

describe('the bar in the page around a frame (Task 11a review)', () => {
  const toTop = () => world.said.filter((s) => s.documentId === 'top-1').map((s) => s.message);
  const over = { type: 'fill-ui', state: { name: 'gone' } };

  it('I2: the form\'s frame goes to another page: its run ends and the bar is told', async () => {
    await going();
    const next = ghFrame('Acme', 'gh-thanks');
    world.tabs.set(TAB, [company, next]);
    await send({ type: 'fill-form', n: 0 }, next);
    expect(run()).toBeUndefined();
    expect(toTop()).toContainEqual(over);
  });

  it('I2: a removed frame, which can say nothing, is looked for on the bar\'s word', async () => {
    const { top } = await going();
    expect(await send({ type: 'fill-do', what: 'check' }, top)).toEqual({ ok: true });
    expect([run()?.documentId, toTop().includes(over)]).toEqual([expect.any(String), false]);
    expect(toTop()).not.toContainEqual(over);
    world.tabs.set(TAB, [company]);
    await send({ type: 'fill-do', what: 'check' }, top);
    expect(run()).toBeUndefined();
    expect(toTop()).toContainEqual(over);
  });

  it.each([{ type: 'fill-do', what: 'undo' }, { type: 'fill-stop' }] as const)('I3: %j with no run left says why', async (msg) => {
    const { top } = await framed();
    expect(await send(msg, top)).toEqual({ ok: false, reason: TEXTS.runOver });
  });

  it('I7: a frame\'s places go to the top document as numbers, from the run\'s own document only', async () => {
    const { child } = await going();
    const places = { type: 'fill-rects', field: [1, 2, 3, 4, 1], submits: [[5, 6, 7, 8]] } as const;
    const got = () => toTop().filter((m) => (m as { type?: string }).type === 'fill-rects');
    expect(await send({ ...places, field: [...places.field], submits: [[5, 6, 7, 8]] }, { ...child, documentId: 'other' })).toBeUndefined();
    expect(got()).toEqual([]);
    await send({ ...places, field: [...places.field], submits: [[5, 6, 7, 8]] }, child);
    expect(got()).toEqual([places]);
  });
});

describe('a page linked to a job (backlog 69)', () => {
  const last = () => world.requests.filter((r) => r.method === 'POST').at(-1)!;
  const told = () => world.said.filter((x) => x.message.type === 'fill-do').map((x) => [x.documentId, x.message]);
  const used = (source: string) => ({ resume: { used: { source, name: 'x.pdf' } } });

  it('the page is named by the browser, with its frame; the jobs, the link and its Undo go to the app, and the form is told', async () => {
    const { top, child } = await going();
    world.more = { near: [], rest: [], company: null };
    expect(await send({ type: 'fill-jobs' }, top)).toMatchObject({ ok: true, picks: { near: [] } });
    expect(last()).toMatchObject({ path: '/api/fill/jobs', body: { pageUrl: company.url, frameUrl: child.url } });
    await send({ type: 'fill-ask', fields }, child);
    world.more = { change: 5, own: true, from: 'Old' };
    expect(await send({ type: 'fill-link', id: 12 }, top)).toEqual({ ok: true, change: 5, from: 'Old' });
    expect(last()).toMatchObject({ path: '/api/fill/link', body: { jobId: 12, pageUrl: company.url, frameUrl: child.url } });
    expect(told()).toEqual([[child.documentId, { type: 'fill-do', what: 'linked', own: true }]]);
    expect([run()!.ids, calls('DELETE')]).toEqual([[], ['/api/fill/run-2']]); // what was asked for the job before
    expect(await send({ type: 'fill-link-undo', change: 4 }, top)).toBeUndefined(); // no change of this run
    world.more = { change: 5, off: true };
    expect(await send({ type: 'fill-link-undo', change: 5 }, top)).toEqual({ ok: true });
    expect(await send({ type: 'fill-link-undo', change: 5 }, top)).toBeUndefined();
  });

  it.each([['job', true], ['general', false]] as const)('the file in the form is of job 7 (its %s resume): the app is told so, and its own goes whatever the app says', async (source, own) => {
    const { top, child } = await going();
    world.more = { ...used(source), job: { id: 7, title: 'T', company: 'C', read: 'ready' } };
    await send({ type: 'fill-ask', fields }, child);
    world.more = { change: 5 };
    await send({ type: 'fill-link', id: 12 }, top);
    expect(last().body).toMatchObject({ jobId: 12, on: 7, attached: true });
    expect(told()).toEqual([[child.documentId, { type: 'fill-do', what: 'linked', own }]]);
  });

  it('a yes given for another job is none of the next ask', async () => {
    const { top, child } = await going();
    world.maybe = 7;
    await send({ type: 'fill-ask', fields }, child);
    await send({ type: 'fill-do', what: 'job', id: '7' }, top);
    world.maybe = undefined;
    world.more = { change: 5 };
    await send({ type: 'fill-link', id: 12 }, top);
    world.more = {};
    await send({ type: 'fill-ask', fields }, child);
    expect(last().body).not.toHaveProperty('jobId');
  });

  it('linked already, by a try whose reply was lost: the form is told, and there is nothing to undo', async () => {
    const { top, child } = await going();
    world.more = { own: true };
    expect(await send({ type: 'fill-link', id: 12 }, top)).toEqual({ ok: true });
    expect([told(), (run() as { changes?: number[] }).changes]).toEqual([[[child.documentId, { type: 'fill-do', what: 'linked', own: true }]], []]);
  });

  it('nobody but the top document asks, and a refusal is passed on with nothing told to the form', async () => {
    const { top, child } = await going();
    for (const from of [child, frame(0, 'another', company.url)]) expect(await send({ type: 'fill-link', id: 12 }, from)).toBeUndefined();
    expect(calls('POST')).toEqual([]);
    world.more = { refused: 'It stays.' };
    expect(await send({ type: 'fill-link', id: 12 }, top)).toEqual({ ok: false, reason: 'It stays.' });
    world.more = { message: 'no' };
    world.postStatus = 500;
    expect(await send({ type: 'fill-link', id: 12 }, top)).toEqual({ ok: false });
    world.postStatus = 409;
    expect(await send({ type: 'fill-unlink' }, top)).toEqual({ ok: false, reason: 'no' });
    expect(told()).toEqual([]);
  });

  it.each([
    ['out', 'general', {}, undefined, undefined],
    ['out', 'job', { off: true }, 'general', undefined],
    ['stuck', 'general', {}, 'general', true],
    ['stuck', 'job', {}, 'general', undefined],
  ] as const)('the last file is %s, and was %s: what the next ask says of the resume', async (file, source, more, resume, attached) => {
    world.more = used(source);
    const { top, child } = await going();
    await send({ type: 'fill-ask', fields }, child);
    world.more = { change: 5, own: true, ...more };
    await send({ type: 'fill-link', id: 12 }, top);
    world.more = {};
    await send({ type: 'fill-ask', fields, resume: file }, child);
    const body = last().body as { resume?: string; attached?: true };
    expect([body.resume, body.attached]).toEqual([resume, attached]);
  });
});
