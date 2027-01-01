// When the page side asks the app about links, and how often.
import { compileRules, JOB_LINK_RULES } from '@jh/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Known = typeof import('./known');
let k: Known;
let doc: { visibilityState: string };
let calls: { urls: string[]; reply: (r: unknown) => void }[];
const answer = vi.fn();
const links = (n: number, tag = 'a'): string[] => Array.from({ length: n }, (_, i) => `https://acme.test/${tag}/${i}`);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  answer.mockReset();
  calls = [];
  doc = { visibilityState: 'visible' };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('chrome', { runtime: { id: 'x', sendMessage: (m: { urls: string[] }, reply: (r: unknown) => void) => calls.push({ urls: m.urls, reply }) } });
  k = await import('./known');
  k.startKnown(answer);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('asks 200 at a time, the next only after the answer, and never twice for a link', () => {
  for (const href of links(270)) k.askKnown(href);
  vi.advanceTimersByTime(k.QUIET_MS - 1);
  expect(calls).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(calls[0]?.urls).toEqual(links(270).slice(0, 200));
  k.askKnown('https://acme.test/late');
  vi.advanceTimersByTime(60_000);
  expect(calls, 'a second call went out beside the first').toHaveLength(1);
  calls[0]?.reply({ known: [true] });
  expect(answer).toHaveBeenCalledExactlyOnceWith(links(270).slice(0, 200), [true]);
  for (const href of links(270)) k.askKnown(href);
  vi.advanceTimersByTime(k.QUIET_MS - 1);
  expect(calls).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(calls[1]?.urls).toEqual([...links(270).slice(200), 'https://acme.test/late']);
  calls[1]?.reply({ known: [] });
  vi.advanceTimersByTime(60_000);
  expect(calls).toHaveLength(2);
});

it('links that keep coming are asked about together, MAX_WAIT_MS after the first', () => {
  for (let t = 0; t < k.MAX_WAIT_MS; t += 100) {
    k.askKnown(`https://acme.test/${t}`);
    expect(calls).toHaveLength(0);
    vi.advanceTimersByTime(100);
  }
  expect(calls.map((c) => c.urls.length)).toEqual([k.MAX_WAIT_MS / 100]);
});

it('no answer changes nothing and does not stop the next question', () => {
  for (const reply of [undefined, { known: null }, { ok: false }]) {
    k.askAgain(links(1));
    vi.advanceTimersByTime(k.QUIET_MS);
    calls.at(-1)?.reply(reply);
  }
  expect(calls).toHaveLength(3);
  expect(answer).not.toHaveBeenCalled();
});

it('a hidden tab asks nothing, also when it was hidden after the link came', () => {
  k.askKnown('https://acme.test/1');
  doc.visibilityState = 'hidden';
  vi.advanceTimersByTime(60_000);
  k.askKnown('https://acme.test/2');
  vi.advanceTimersByTime(60_000);
  expect(calls).toHaveLength(0);
  doc.visibilityState = 'visible';
  k.askAgain(['https://acme.test/1', 'https://acme.test/2']);
  vi.advanceTimersByTime(k.QUIET_MS);
  expect(calls[0]?.urls).toEqual(['https://acme.test/1', 'https://acme.test/2']);
});

it('a page that keeps adding links is slowed to one call per SLOW_WAIT_MS, across a stop too', () => {
  for (const href of links(k.FAST_LINKS + 100)) k.askKnown(href);
  for (let i = 0; i < k.FAST_LINKS / 200; i += 1) {
    vi.advanceTimersByTime(k.QUIET_MS);
    calls.at(-1)?.reply({ known: [] });
  }
  expect(calls).toHaveLength(k.FAST_LINKS / 200);
  k.stopKnown();
  k.startKnown(answer);
  k.askKnown('https://acme.test/b');
  vi.advanceTimersByTime(k.SLOW_WAIT_MS - 1);
  k.askKnown('https://acme.test/c');
  expect(calls).toHaveLength(k.FAST_LINKS / 200);
  vi.advanceTimersByTime(1);
  expect(calls).toHaveLength(k.FAST_LINKS / 200 + 1);
});

it('coming back to the tab is not slowed, however many links were asked about before', () => {
  for (let i = 0; i <= k.FAST_LINKS / 200; i += 1) {
    k.askAgain(links(200));
    vi.advanceTimersByTime(k.QUIET_MS);
    calls.at(-1)?.reply({ known: [] });
  }
  expect(calls).toHaveLength(k.FAST_LINKS / 200 + 1);
});

it('a stop drops what waits and an answer still on its way; a restart asks again', () => {
  k.askKnown('https://acme.test/1');
  vi.advanceTimersByTime(k.QUIET_MS);
  k.askKnown('https://acme.test/2');
  k.stopKnown();
  k.startKnown(answer);
  calls[0]?.reply({ known: [true] });
  vi.advanceTimersByTime(60_000);
  expect(answer).not.toHaveBeenCalled();
  expect(calls).toHaveLength(1);
  k.askKnown('https://acme.test/1');
  vi.advanceTimersByTime(k.QUIET_MS);
  expect(calls[1]?.urls).toEqual(['https://acme.test/1']);
});

it('back on the tab: a link that was off the page asks again, and a question whose reply never comes holds up nothing', () => {
  k.askKnown('https://acme.test/1');
  vi.advanceTimersByTime(k.QUIET_MS);
  calls[0]?.reply({ known: [] });
  k.askKnown('https://acme.test/2');
  vi.advanceTimersByTime(k.QUIET_MS);
  k.askAgain(['https://acme.test/2']);
  k.askKnown('https://acme.test/1');
  vi.advanceTimersByTime(k.QUIET_MS);
  expect(calls.map((c) => c.urls)).toEqual([['https://acme.test/1'], ['https://acme.test/2'], ['https://acme.test/2', 'https://acme.test/1']]);
  answer.mockReset();
  calls[1]?.reply({ known: [true] });
  expect(answer, 'the old question was answered after all, and used').not.toHaveBeenCalled();
});

it('an orphaned tab asks nothing and throws nothing', () => {
  k.askKnown('https://acme.test/1');
  vi.stubGlobal('chrome', { runtime: {} });
  expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
});

it('only a page on a job site itself may ask', () => {
  const may = (origin: string) => k.onJobSite(compileRules(JOB_LINK_RULES), origin);
  for (const o of ['www.linkedin.com', 'linkedin.com', 'www.dice.com', 'jobs.ashbyhq.com', 'jobs.lever.co', 'boards.greenhouse.io', 'job-boards.greenhouse.io', 'builtin.com']) expect(may(`https://${o}`), o).toBe(true);
  // "null": an about:blank or srcdoc frame. A port: another server on that host. The last three: every company there may run its own scripts.
  const no = ['null', 'http://www.linkedin.com', 'https://www.linkedin.com:8443', 'https://evillinkedin.com', 'https://linkedin.com.evil.com', 'https://acme.com', 'https://acme.bamboohr.com', 'https://careers-acme.icims.com', 'https://acme.myworkdayjobs.com'];
  for (const o of no) expect(may(o), o).toBe(false);
});
