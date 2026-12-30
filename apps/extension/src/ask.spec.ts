// @vitest-environment jsdom
// The ask page's own rules: what it shows of a name, when "Fill the form" takes a press, and what answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import html from './ask.html?raw';
import { TEXTS } from './texts';

type Listener = (m?: unknown) => void;
let sent: unknown[];
let hear: Listener;
let gone: Listener;
let focused: boolean;
const closed = vi.fn();
const added: Array<[string, EventListenerOrEventListenerObject]> = [];

beforeEach(async () => {
  vi.useFakeTimers();
  sent = [];
  focused = true;
  closed.mockClear();
  document.documentElement.innerHTML = html.slice(html.indexOf('<head>'), html.indexOf('<script'));
  history.replaceState(null, '', '/ask.html?t=t1');
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  vi.spyOn(window, 'close').mockImplementation(closed);
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, l: EventListenerOrEventListenerObject) => {
    added.push([type, l]);
    add(type, l);
  });
  vi.stubGlobal('chrome', { runtime: { connect: () => ({
    onDisconnect: { addListener: (l: Listener) => (gone = l) },
    onMessage: { addListener: (l: Listener) => (hear = l) },
    postMessage: (m: unknown) => sent.push(m),
  }) } });
  vi.resetModules();
  await import('./ask');
});
afterEach(() => {
  added.splice(0).forEach(([type, l]) => window.removeEventListener(type, l));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const el = (id: string) => document.getElementById(id)!;
const yes = () => el('yes') as HTMLButtonElement;
const ask = (more: object = {}) => hear({ site: 'job-boards.greenhouse.io', board: 'Acme', ...more });
const leave = () => { focused = false; dispatchEvent(new Event('blur')); };
const back = () => { focused = true; dispatchEvent(new Event('focus')); };

describe('what it asks', () => {
  it.each([
    ['job-boards.greenhouse.io', 'Acme', "Fill in Acme's form on greenhouse.io?"],
    ['jobs.lever.co', 'acme', "Fill in acme's form on lever.co?"],
    ['jobs.ashbyhq.com', 'Acme', "Fill in Acme's form on ashbyhq.com?"],
    ['careers.acme.test', undefined, 'Fill in careers.acme.test?'],
    ['greenhouse.io.evil.test', undefined, 'Fill in greenhouse.io.evil.test?'],
    ['evilgreenhouse.io', undefined, 'Fill in evilgreenhouse.io?'],
    ['job-boards.greenhouse.io', 'a b"<x>', 'Fill in greenhouse.io?'],
  ])('%s with board %s, the site whole on its own line', (site, board, heading) => {
    hear({ site, ...(board && { board }) });
    expect([el('question').textContent, el('site').textContent, el('board').hidden]).toEqual([heading, site, true]);
    expect(el('sees').textContent).toBe(TEXTS.askSees);
  });

  it('cuts a long name at 40 and shows the whole one below', () => {
    ask({ board: 'a'.repeat(41) });
    expect(el('question').textContent).toBe(`Fill in ${'a'.repeat(40)}…'s form on greenhouse.io?`);
    expect([el('board').hidden, el('board').textContent]).toEqual([false, 'a'.repeat(41)]);
    ask({ board: 'b'.repeat(40) });
    expect(el('board').hidden).toBe(true);
  });
});

describe('"Fill the form"', () => {
  it('takes a press only 500 ms after the question is drawn, and is not focused by itself', async () => {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(yes().disabled).toBe(true);
    ask();
    await vi.advanceTimersByTimeAsync(499);
    expect(yes().disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect([yes().disabled, document.activeElement]).toEqual([false, document.body]);
  });

  it('starts over when the page loses the focus and gets it back', async () => {
    ask();
    await vi.advanceTimersByTimeAsync(1_000);
    leave();
    expect(yes().disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(yes().disabled).toBe(true);
    back();
    await vi.advanceTimersByTimeAsync(499);
    expect(yes().disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(yes().disabled).toBe(false);
  });

  it('counts no time before the question is drawn, and none from before the page was left', async () => {
    back();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(yes().disabled).toBe(true);
    ask();
    await vi.advanceTimersByTimeAsync(300);
    leave();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(yes().disabled).toBe(true);
  });

  it.each([
    ['not focused', () => (focused = false)],
    ['not shown', () => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')],
  ])('stays off while the page is %s', async (_name, make) => {
    make();
    ask();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(yes().disabled).toBe(true);
  });

  it('a made-up click answers nothing', async () => {
    ask();
    await vi.advanceTimersByTimeAsync(1_000);
    yes().click();
    el('no').click();
    expect(sent).toEqual([]);
  });

  it('keeps the worker awake while it is open', async () => {
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toEqual([{}]);
  });
});

it('closes when the question is over or the worker is gone', () => {
  gone();
  expect(closed).toHaveBeenCalled();
});

it.each([
  ['a press elsewhere', () => dispatchEvent(new Event('blur'))],
  ['Escape', () => dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))],
])('in a window of its own, %s closes it; in the popup Chrome does', (_name, act) => {
  ask();
  act();
  expect(closed).not.toHaveBeenCalled();
  ask({ window: true });
  act();
  expect(closed).toHaveBeenCalled();
});
