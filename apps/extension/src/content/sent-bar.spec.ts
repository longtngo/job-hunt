// @vitest-environment jsdom
// The panel of a submitted form (backlog 287): each state's words and buttons, and that it neither closes by itself nor takes the cursor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SentView } from '../fill/sent';
import { TEXTS } from '../texts';

let root: ShadowRoot;
const corner = {
  barRoot: () => root, releaseBar: vi.fn(), sendMessage: vi.fn(), keepBarClear: vi.fn(), focusSpot: vi.fn(() => true), ICON: '<svg></svg>', onCornerPlaced: vi.fn(),
};
vi.mock('./corner', () => corner);
vi.mock('./press-guard', () => ({ trusted: () => true, watch: vi.fn(), unwatch: vi.fn(), raise: vi.fn(), keepFromPage: vi.fn(), SETTLE_MS: 700 }));
vi.mock('./look', () => ({ registerSheet: vi.fn() }));
vi.mock('./submit-guard', () => ({ holdEnter: vi.fn(), OUR_HOSTS: '[data-jh-corner]' }));
let m: typeof import('./fill-bar');
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('CSSStyleSheet', class { replaceSync() { /* jsdom has no constructable sheets */ } });
  vi.stubGlobal('chrome', { runtime: { id: 'x' } });
  document.body.innerHTML = '<input id="a">';
  const host = document.createElement('span');
  host.setAttribute('data-jh-corner', '');
  document.documentElement.append(host);
  root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [];
  vi.resetModules();
  m = await import('./fill-bar');
});
afterEach(() => {
  m.fillBar.show({ name: 'sent-none' });
  m.fillBar.show({ name: 'ready' });
  vi.clearAllMocks();
  vi.useRealTimers();
  document.querySelectorAll('[data-jh-corner]').forEach((e) => e.remove());
  vi.unstubAllGlobals();
});

const view = (state: SentView['state'], more: Partial<SentView> = {}): SentView => ({ name: 'sent', key: 'k', state, n: 7, site: 'jobs.lever.co', job: { title: 'Engineer', company: 'Acme' }, stage: 'Applied', ...more });
const show = (...a: Parameters<typeof view>) => {
  m.fillBar.show(m.barState(view(...a) as never));
  vi.advanceTimersByTime(400);
};
const words = () => [...root.querySelectorAll<HTMLElement>('[data-t]')].map((e) => e.dataset['t']);
const labels = () => [...root.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent);
const press = (label: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!.click();
const told = () => corner.sendMessage.mock.calls.map((c) => c[0]);
const FOR = TEXTS.forJob('Engineer', 'Acme');

it.each<[string, Parameters<typeof view>, (string | undefined)[], (string | null)[]]>([
  ['waiting', ['sending'], [TEXTS.sentWaiting, TEXTS.sentNoted, FOR], [TEXTS.minimise]],
  ['refused', ['refused'], [TEXTS.sentRefused, FOR], [TEXTS.minimise]],
  ['moved', ['done'], ['Moved to Applied.', '7 answers are saved.', FOR], [TEXTS.close, 'Undo', TEXTS.sentSee]],
  ['one answer', ['done', { n: 1 }], ['Moved to Applied.', '1 answer is saved.', FOR], [TEXTS.close, 'Undo', TEXTS.sentSee]],
  ['later stage', ['done', { kept: true, stage: 'Interviewing' }], ['Answers saved. Already in Interviewing.', '7 answers are saved.', FOR], [TEXTS.close, 'Undo', TEXTS.sentSee]],
  ['added', ['done', { via: 'added' }], ['Added, and moved to Applied.', '7 answers are saved.', FOR], [TEXTS.close, 'Undo', TEXTS.sentSee]],
  ['undone', ['undone', { stage: 'Interested' }], ['Back in Interested. Saved answers removed.', FOR], [TEXTS.close, TEXTS.putBack]],
  ['unclear', ['unclear'], [TEXTS.sentAsk, TEXTS.sentUnsaid, FOR], [TEXTS.close, TEXTS.sentYes, TEXTS.no]],
  ['unclear, and the job page asks too', ['unclear', { later: true }], [TEXTS.sentAsk, TEXTS.sentLater, FOR], [TEXTS.close, TEXTS.sentYes, TEXTS.no]],
  ['no', ['no'], [TEXTS.sentNo, FOR], [TEXTS.close, 'Undo']],
  ['Job hunt away', ['offline'], [TEXTS.sentOk, TEXTS.sentAway, FOR], [TEXTS.close, TEXTS.tryAgain]],
  ['still away', ['offline', { tried: true }], [TEXTS.sentOk, TEXTS.sentStillAway, FOR], [TEXTS.close, TEXTS.tryAgain]],
  ['no job', ['nojob', { job: undefined, free: true }], [TEXTS.sentNoJob, TEXTS.sentAddOrLink, TEXTS.site('jobs.lever.co')], [TEXTS.closeAskLater, TEXTS.addJob, TEXTS.haveJob, TEXTS.sentDrop]],
  ['a job it may be', ['nojob', { job: undefined, free: true, maybe: { title: 'Eng', company: 'B' } }], [TEXTS.sentNoJob, TEXTS.isThis('Eng', 'B'), TEXTS.site('jobs.lever.co')], [TEXTS.closeAskLater, TEXTS.yes, TEXTS.no]],
  ['the link failed', ['nojob', { job: undefined, free: true, err: 'Failed.' }], ['Failed.', TEXTS.sentAddOrLink, TEXTS.site('jobs.lever.co')], [TEXTS.closeAskLater, TEXTS.tryAgain, TEXTS.addJob, TEXTS.haveJob, TEXTS.sentDrop]],
  ['dropped', ['dropped', { job: undefined, free: true }], [TEXTS.sentDropped, TEXTS.site('jobs.lever.co')], [TEXTS.close, 'Undo']],
])('%s', (_n, v, text, buttons) => {
  show(...v);
  expect(words()).toEqual(text);
  expect(labels()).toEqual(buttons);
});

describe('the panel', () => {
  it('says each change in the same line, and never takes the cursor for one that came by itself', () => {
    document.getElementById('a')!.focus();
    show('sending');
    const line = root.querySelector('[data-k="sum"]') ?? root.querySelector('.jh-sum');
    show('done');
    expect(root.querySelector('[data-k="sum"]') ?? root.querySelector('.jh-sum')).toBe(line);
    expect(document.activeElement!.id).toBe('a');
  });
  it('each press tells the worker, once for a double press', () => {
    show('unclear');
    press(TEXTS.sentYes);
    press(TEXTS.sentYes);
    expect(told()).toEqual([{ type: 'fill-sent-do', what: 'yes' }]);
  });
  it('a press that could not be taken says why', () => {
    show('done');
    press('Undo');
    corner.sendMessage.mock.calls[0][1]({ ok: false, reason: 'no luck' }, false);
    expect(words()).toContain('no luck');
  });
  it("the run's own end, and a word about it, leave it standing", () => {
    show('sending');
    m.fillBar.show({ name: 'ready' });
    m.fillBar.show({ name: 'error', text: TEXTS.runOver });
    expect(words()[0]).toBe(TEXTS.sentWaiting);
  });
  it('Fill the form again takes its place', () => {
    show('done');
    m.fillBar.show({ name: 'starting' });
    expect(words()).toEqual([TEXTS.starting]);
  });
  it('closes by its own button, and the worker is told', () => {
    show('done');
    press(TEXTS.close);
    expect(told()).toEqual([{ type: 'fill-sent-do', what: 'close' }]);
    expect(root.querySelector('aside')).toBeNull();
  });
  it('made small at the form, it comes back when it needs the person, not for a refusal', () => {
    show('sending');
    press(TEXTS.minimise);
    expect(words()).toEqual([]);
    show('refused');
    expect(labels()).toEqual([TEXTS.showBar(TEXTS.sentRefused)]);
    show('unclear');
    expect(words()[0]).toBe(TEXTS.sentAsk);
  });
  it('I already have this job opens the list; Back leaves it; a pick is told with its title', () => {
    show('nojob', { job: undefined, free: true });
    press(TEXTS.haveJob);
    expect(told()).toEqual([{ type: 'fill-sent-jobs' }]);
    corner.sendMessage.mock.calls[0][1]({ ok: true, picks: { company: 'Acme', near: [], rest: [{ id: 3, title: 'Engineer', company: 'Acme', standing: 'Interested', site: 'x.test' }] } }, false);
    vi.advanceTimersByTime(1_000);
    expect(root.querySelector('input')).not.toBeNull();
    press(TEXTS.back);
    expect(words()[0]).toBe(TEXTS.sentNoJob);
    press(TEXTS.haveJob);
    corner.sendMessage.mock.calls[1][1]({ ok: true, picks: { company: 'Acme', near: [], rest: [{ id: 3, title: 'Engineer', company: 'Acme', standing: 'Interested', site: 'x.test' }] } }, false);
    vi.advanceTimersByTime(1_000);
    root.querySelector<HTMLElement>('[data-k="pick3"]')!.click();
    expect(told().at(-1)).toEqual({ type: 'fill-sent-link', id: 3, title: 'Engineer' });
    expect(words()[0]).toBe(TEXTS.linking('Engineer'));
  });
});
