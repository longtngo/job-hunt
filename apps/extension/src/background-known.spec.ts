// The worker's answer about a page's links (background.ts, knownOf).
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

vi.mock('./fill/runs', () => ({ forgetTab: vi.fn(), dropQuestions: vi.fn(), targetChanged: vi.fn(), onFillMessage: vi.fn(), startFill: vi.fn() }));

const JOB = 'https://jobs.lever.co/acme/1';
type Listener = (...args: any[]) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
const listeners: Record<string, Listener> = {};
const event = (name: string) => ({ addListener: (l: Listener) => (listeners[name] = l) });
beforeAll(async () => {
  vi.stubGlobal('chrome', {
    storage: { local: { setAccessLevel: async () => undefined, get: async () => ({ address: 'http://127.0.0.1:1', rules: [] }), set: async () => undefined }, session: { get: async () => ({}), set: async () => undefined }, onChanged: event('storage') },
    runtime: { id: 'me', onConnect: event('connect'), onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup') },
    contextMenus: { onClicked: event('menu') },
    commands: { onCommand: event('command') },
    action: { onClicked: event('action') },
    tabs: { onRemoved: event('removed'), onActivated: event('activated'), onUpdated: event('updated'), query: async () => [] },
    windows: { onFocusChanged: event('focus') },
  });
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) =>
    new Response(JSON.stringify({ duplicates: (JSON.parse(init.body) as { urls: string[] }).urls.filter((u) => !u.includes('new')).map((url) => ({ url })), archived: [] }), { status: 201 }));
  await import('./background');
});
afterAll(() => vi.unstubAllGlobals());

it('answers yes or no for every link, in their order: the page must not read a longer answer for a known job', async () => {
  const urls = ['https://jobs.lever.co/acme/new', JOB, `${JOB}?ref=x`, 'https://jobs.lever.co/acme/new?ref=x'];
  const reply = await new Promise((done) => listeners['message']({ type: 'known', urls }, { id: 'me' }, done));
  expect(reply).toEqual({ known: [false, true, true, false] });
});
