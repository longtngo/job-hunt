// @vitest-environment jsdom
// What a plus shows of the app's answer, and what an answer may never overwrite.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TEXTS } from '../texts';
import { QUIET_MS } from './known';

const A = 'https://acme.test/jobs/1';
const B = 'https://acme.test/jobs/2';
type Msg = { type: string; urls?: string[]; url?: string };
let sent: { msg: Msg; reply: (r: unknown) => void }[];
let badges: HTMLElement[];
let plus: typeof import('./plus');
const of = (type: string) => sent.filter((s) => s.msg.type === type);
const press = (i: number) => plus.handleFor(document.querySelectorAll('[data-jh-plus]')[i] ?? null)?.activate();
/** The app's answer to question `i`: it has these. */
const tell = (i: number, ...have: string[]) => {
  const q = of('known')[i];
  q?.reply({ known: q.msg.urls?.map((u) => have.includes(u)) });
};
const classes = () => badges.map((b) => b.className);
/** Chrome's own event: jsdom's dispatchEvent cannot make a trusted one. */
let shown: (e: { isTrusted: boolean }) => void;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  sent = [];
  badges = [];
  vi.stubGlobal('CSSStyleSheet', class { cssRules = []; replaceSync() { /* jsdom has no constructable sheets */ } });
  vi.stubGlobal('chrome', { runtime: { id: 'x', sendMessage: (msg: Msg, reply: (r: unknown) => void) => sent.push({ msg, reply }) } });
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element) {
    const root = attach.call(this, { mode: 'open' });
    root.adoptedStyleSheets = [];
    queueMicrotask(() => badges.push(root.querySelector('.badge') as HTMLElement));
    return root;
  });
  const listen = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, f: unknown, o?: unknown) => {
    if (type === 'visibilitychange') shown = f as typeof shown;
    else listen(type, f as EventListener, o as AddEventListenerOptions);
  });
  document.body.innerHTML = `<p><a href="${A}">One</a></p><p><a href="${B}">Two</a></p>`;
  plus = await import('./plus');
  plus.startPlus(() => true, true);
  await Promise.resolve();
  vi.advanceTimersByTime(QUIET_MS);
});
afterEach(() => {
  plus.stopPlus();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('a link the app has gets the grey check, in words too, and a click on it sends nothing', () => {
  expect(of('known').map((s) => s.msg.urls)).toEqual([[A, B]]);
  tell(0, B);
  expect(classes()).toEqual(['badge', 'badge known']);
  expect(badges.map((b) => [b.title, b.getAttribute('aria-label'), b.getAttribute('aria-disabled'), b.tabIndex])).toEqual([
    [TEXTS.plusLabel, TEXTS.plusLabel, 'false', 0],
    [TEXTS.known, TEXTS.known, 'true', 0],
  ]);
  const glyphs = () => badges.map((b) => b.querySelector('path')?.getAttribute('d'));
  const [, grey] = glyphs();
  press(1);
  expect(of('send')).toEqual([]);
  press(0);
  expect(of('send').map((s) => s.msg.url)).toEqual([A]);
  of('send')[0]?.reply({ ok: true });
  expect(glyphs(), 'the grey mark is not the check a sent job shows').toEqual([grey, grey]);
});

it('an answer never overwrites a click: in flight, sent or failed', () => {
  press(0);
  press(1);
  tell(0, A, B);
  expect(classes()).toEqual(['badge busy', 'badge busy']);
  of('send')[0]?.reply({ ok: true });
  of('send')[1]?.reply({ ok: false, reason: 'no' });
  shown({ isTrusted: true });
  vi.advanceTimersByTime(QUIET_MS);
  tell(1, B);
  expect(classes()).toEqual(['badge ok', 'badge err']);
});

it('back on the tab it asks again: a job added since is marked, one deleted since loses its mark', () => {
  tell(0, B);
  shown({ isTrusted: false });
  vi.advanceTimersByTime(60_000);
  expect(of('known'), 'a page event made it ask').toHaveLength(1);
  shown({ isTrusted: true });
  vi.advanceTimersByTime(QUIET_MS);
  tell(1, A);
  expect(classes()).toEqual(['badge known', 'badge']);
  press(1);
  expect(of('send').map((s) => s.msg.url)).toEqual([B]);
});

it('a link whose address changes is asked about under its new one', async () => {
  tell(0, B);
  document.querySelectorAll('a')[0]?.setAttribute('href', 'https://acme.test/jobs/3');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(of('known')[1]?.msg.urls).toEqual(['https://acme.test/jobs/3']);
});

it('a site just hidden, or the plus switch off, asks nothing more', async () => {
  tell(0, B);
  document.querySelectorAll('a')[0]?.setAttribute('href', 'https://acme.test/jobs/3');
  await vi.advanceTimersByTimeAsync(50);
  plus.stopPlus();
  vi.advanceTimersByTime(60_000);
  expect(of('known')).toHaveLength(1);
});

it('an answer that says nothing new draws nothing', () => {
  tell(0, B);
  const draws = badges.map((b) => vi.spyOn(b.querySelector('path') as Element, 'setAttribute'));
  shown({ isTrusted: true });
  vi.advanceTimersByTime(QUIET_MS);
  tell(1, B);
  expect(draws.map((d) => d.mock.calls.length)).toEqual([0, 0]);
});

it('a page that may not ask asks nothing, also when its tab is shown again', async () => {
  plus.stopPlus();
  sent = [];
  plus.startPlus(() => true);
  shown({ isTrusted: true });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent).toEqual([]);
});
