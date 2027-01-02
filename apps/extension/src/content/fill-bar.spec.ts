// @vitest-environment jsdom
// What the bar draws and sends. The closed root is corner.ts's; here it is opened by a stand-in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEXTS } from '../texts';

let root: ShadowRoot;
const corner = {
  barRoot: () => root, releaseBar: vi.fn(), sendMessage: vi.fn(), keepBarClear: vi.fn(),
  focusSpot: vi.fn(() => true), ICON: '<svg></svg>',
  onCornerPlaced: vi.fn<(then: () => void) => void>(),
};
const runtime: { id?: string } = { id: 'x' };
const press = { trusted: vi.fn(), watch: vi.fn(), unwatch: vi.fn(), raise: vi.fn(), keepFromPage: vi.fn(), SETTLE_MS: 700 };
vi.mock('./corner', () => corner);
vi.mock('./press-guard', () => press);
vi.mock('./look', () => ({ registerSheet: vi.fn() }));
const holdEnter = vi.fn();
vi.mock('./submit-guard', () => ({ holdEnter, OUR_HOSTS: '[data-jh-corner]' }));
let m: typeof import('./fill-bar');

beforeEach(async () => {
  vi.stubGlobal('CSSStyleSheet', class { replaceSync() { /* jsdom has no constructable sheets */ } });
  runtime.id = 'x';
  vi.stubGlobal('chrome', { runtime });
  document.body.innerHTML = '<input id="a"><input id="b">';
  const host = document.createElement('span');
  host.setAttribute('data-jh-corner', '');
  host.tabIndex = 0;
  document.documentElement.append(host);
  root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [];
  press.trusted.mockReturnValue(true);
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
  vi.resetModules();
  m = await import('./fill-bar');
});
afterEach(() => {
  // Its listeners on the window go with the bar.
  m.fillBar.show({ name: 'ready' });
  vi.clearAllMocks();
  vi.useRealTimers();
  corner.focusSpot.mockReturnValue(true);
  document.querySelectorAll('[data-jh-corner]').forEach((e) => e.remove());
  vi.unstubAllGlobals();
});

const bars = () => root.querySelectorAll('aside');
const words = () => [...root.querySelectorAll<HTMLElement>('[data-t]')].map((e) => e.dataset['t']);
const buttons = () => [...root.querySelectorAll('button')];
const labels = () => buttons().map((b) => b.textContent);
const click = (label: string) => buttons().find((b) => b.textContent === label)!.click();
const card = () => m.fillBar.show({ name: 'error', text: 'x' });

describe('after a press, "Writing..."', () => {
  it('a reload under it says so within a second, and a closed bar is not looked after', () => {
    vi.useFakeTimers();
    m.fillBar.show({ name: 'starting' });
    vi.advanceTimersByTime(5_000);
    expect(words()).toEqual([TEXTS.starting]);
    delete runtime.id;
    vi.advanceTimersByTime(1_000);
    expect(words()).toEqual([TEXTS.updated]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the bar', () => {
  it('is one, and the same state again leaves it as it stands', () => {
    card();
    const first = bars()[0];
    card();
    expect(bars()[0]).toBe(first);
    m.fillBar.show({ name: 'starting' });
    expect(bars()).toHaveLength(1);
    expect(words()).toEqual([TEXTS.starting]);
    expect(root.adoptedStyleSheets).toHaveLength(1);
  });

  it('an error can be closed, and shown again', () => {
    m.fillBar.show({ name: 'error', text: 'x' });
    expect(labels()).toEqual([TEXTS.close]);
    click(TEXTS.close);
    expect(bars()).toHaveLength(0);
    expect(corner.releaseBar).toHaveBeenCalled();
    m.fillBar.show({ name: 'error', text: 'x' });
    expect(words()).toEqual(['x']);
  });

  it('"ready" closes it', () => {
    m.fillBar.show({ name: 'starting' });
    m.fillBar.show({ name: 'ready' });
    expect(bars()).toHaveLength(0);
  });
});

it.each([
  [{ name: 'consent', token: 't', host: 'h' }, { name: 'error', text: TEXTS.fillFailed }],
  [{ name: 'no-ask' }, { name: 'error', text: TEXTS.couldNotAsk }],
  [{ name: 'working' }, { name: 'starting' }],
  [{ name: 'done' }, { name: 'ready' }],
  [{ name: 'no-form' }, { name: 'error', text: TEXTS.noForm }],
  [{ name: 'not-allowed' }, { name: 'error', text: TEXTS.notAllowed }],
  [{ name: 'offline' }, { name: 'error', text: TEXTS.offline }],
  [{ name: 'ai-failed' }, { name: 'error', text: TEXTS.fillFailed }],
  [{ name: 'old-app' }, { name: 'error', text: TEXTS.oldApp }],
  [{ name: 'busy' }, { name: 'error', text: TEXTS.busy }],
  [{ name: 'no-address' }, { name: 'error', text: TEXTS.setAddress }],
  [{ name: 'desktop' }, { name: 'error', text: TEXTS.fillDesktop }],
  [{ name: 'failed' }, { name: 'error', text: TEXTS.fillFailed }],
  [{ name: 'toString' }, { name: 'error', text: TEXTS.fillFailed }],
  [null, { name: 'error', text: TEXTS.fillFailed }],
])('the worker\'s %o', (raw, state) => {
  expect(m.barState(raw)).toEqual(state);
});

describe('the bar of a run', () => {
  type E = { id: string; label: string; required: boolean; state: string; why?: string; unchecked?: boolean; basis?: string; taking?: boolean };
  const e = (id: string, state: string, more: Partial<E> = {}): E => ({ id, label: `Q ${id}`, required: true, state, ...more });
  const counts = (entries: E[]) => ({
    check: entries.filter((x) => x.state === 'ai' || x.unchecked).length,
    left: entries.filter((x) => x.required && (x.state === 'left' || x.state === 'cleared')).length,
    optional: 0,
    writing: entries.filter((x) => x.state === 'writing').length,
  });
  const FORM = [e('1', 'yours'), e('2', 'ai'), e('3', 'left', { why: 'pay' }), e('4', 'left', { required: false, why: 'voluntary' }), e('5', 'yours')];
  const state = (name: string, entries: E[] = FORM, more: Record<string, unknown> = {}) =>
    m.barState({ name, entries, counts: counts(entries), more: 0, run: 1, site: 'jobs.example', ...more });
  const show = (name: string, entries?: E[], more?: Record<string, unknown>) => m.fillBar.show(state(name, entries, more));
  const q = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector<T>(`aside [data-k="${k}"]`);
  const drawnWords = () => words().filter(Boolean);
  const shownButtons = () => [...root.querySelectorAll<HTMLElement>('aside button')].map((b) => b.dataset['k']);
  const sent = () => corner.sendMessage.mock.calls.map((c) => c[0]);
  const press1 = (k: string) => q(k)!.click();
  const say = () => q('say')!.textContent;
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['done', FORM, {}, '1 to check, 1 left for you', ['list', 'min', 'next', 'undo']],
    ['done', [e('1', 'yours'), e('2', 'checked')], {}, 'All checked. Submit it yourself when ready.', ['list', 'min', 'undo']],
    ['working', [e('1', 'yours'), e('2', 'writing'), e('3', 'writing')], {}, '1 filled. 2 more on their way', ['list', 'min', 'stop', 'undo']],
    ['undoing', FORM, {}, 'Clearing...', ['min']],
    ['undone', [e('1', 'left'), e('2', 'cleared')], { took: true }, 'Cleared. What you typed stays.', ['min', 'start', 'back']],
    ['undone', [e('1', 'stuck'), e('2', 'stuck')], {}, 'Cleared, except 2. What you typed stays.', ['min', 'start']],
    ['undone', [e('1', 'cleared'), e('2', 'edited')], { took: true, changed: 1 }, 'Cleared. The answer you changed stays.', ['min', 'start', 'back', 'theirs']],
    ['undone', [e('1', 'edited'), e('2', 'edited')], { changed: 2 }, 'The 2 answers you changed stay.', ['min', 'start', 'theirs']],
    ['undone', [e('1', 'typed'), e('2', 'left')], {}, TEXTS.nothingOut, ['min', 'start']],
    ['working', [e('1', 'typed'), e('2', 'typed'), e('3', 'writing')], {}, '0 filled. 1 more on their way', ['list', 'min', 'stop', 'undo']],
    ['next-page', FORM, {}, undefined, ['min', 'start']],
  ])('%s of %j says %s', (name, entries, more, sum, keys) => {
    show(name, entries, more);
    expect(q('sum')?.dataset['t']).toBe(sum);
    expect(shownButtons().filter((k) => !k!.startsWith('go:'))).toEqual(keys);
    expect(words()).not.toContain(TEXTS.fillFailed);
  });

  it.each([
    ['ai-failed', FORM, TEXTS.aiFailedIn(1), TEXTS.tryAgain],
    ['stopped', [e('1', 'left', { why: 'stopped' }), e('2', 'left', { why: 'stopped' })], 'Stopped. 2 answers not written.', TEXTS.writeThem],
    ['stopped', [e('1', 'left', { why: 'stopped' })], 'Stopped. 1 answer not written.', TEXTS.writeThem],
    ['stopped', FORM, TEXTS.stopped, undefined],
    ['done', [e('1', 'left', { why: 'busy' }), e('2', 'yours')], 'Some lists were not filled.', TEXTS.tryAgain],
  ])('%s: its line, and %s takes it up', (name, entries, line, again) => {
    show(name, entries);
    expect(q('bad')!.dataset['t']).toBe(line);
    expect(q('retry')?.textContent).toBe(again);
    if (!again) return;
    press1('retry');
    expect(sent()).toEqual([{ type: 'fill-do', what: 'retry' }]);
  });

  // Only optional ones are left, so no count says it.
  it.each(['busy', 'app-busy', 'app-old', 'app-failed'])('a question left as %s is not "All checked"', (why) => {
    show('done', [e('1', 'yours'), e('2', 'left', { required: false, why })]);
    expect(q('sum')).toBeNull();
  });

  it('a question the app could not answer says that in the list', () => {
    show('done', [e('1', 'left', { why: 'app-failed' })]);
    press1('list');
    expect(q('go:1')!.getAttribute('aria-label')).toBe("Q 1: Job hunt couldn't answer");
  });

  it.each([
    ['', '', undefined],
    ['', 'Acme', 'For: Acme'],
    ['Engineer', '', 'For: Engineer'],
  ])('a job titled "%s" at "%s" is named as %s', (title, company, named) => {
    show('done', FORM, { job: { id: 1, title, company } });
    expect(q('for')?.dataset['t']).toBe(named);
  });

  it.each([
    ['stop', 'working', { type: 'fill-stop' }],
    ['undo', 'done', { type: 'fill-do', what: 'undo' }],
    ['back', 'undone', { type: 'fill-do', what: 'put-back' }],
    ['theirs', 'undone', { type: 'fill-do', what: 'clear-changed' }],
    ['start', 'undone', { type: 'fill-start' }],
    ['start', 'next-page', { type: 'fill-start' }],
  ])('%s of %s is a guarded press', (k, name, msg) => {
    show(name, name === 'working' ? [e('1', 'writing')] : k === 'back' ? [e('1', 'cleared')] : FORM, { changed: 1 });
    const b = q(k)!;
    expect(press.watch.mock.calls.map((c) => c[0])).toContain(b);
    press.trusted.mockReturnValue(false);
    press1(k);
    expect(sent()).toEqual([]);
    press.trusted.mockReturnValue(true);
    press1(k);
    expect(sent()).toEqual([msg]);
    expect(press.trusted.mock.calls.at(-1)![1]).toEqual(k === 'theirs' ? [b, q('sum')] : [b]);
  });

  it('a press on a covered control says so', () => {
    show('done');
    press.trusted.mockImplementation((_e, _p, covered) => (covered?.(), false));
    press1('undo');
    expect(q('said')!.dataset['t']).toBe(TEXTS.tagCovered);
  });

  it('a press the extension can no longer carry says to reload', () => {
    show('done');
    delete runtime.id;
    press1('undo');
    expect(words()).toEqual([TEXTS.updated]);
    expect(sent()).toEqual([]);
  });

  it('a button stays the same element from report to report, so its 700 ms are not started again', () => {
    show('working', [e('1', 'writing'), e('2', 'writing')]);
    const stop = q('stop')!;
    const undo = q('undo')!;
    show('working', [e('1', 'ai'), e('2', 'writing')]);
    expect(q('stop')).toBe(stop);
    expect(q('undo')).toBe(undo);
    expect(press.unwatch).not.toHaveBeenCalledWith(stop);
    show('done', [e('1', 'ai'), e('2', 'ai')]);
    expect(press.unwatch).toHaveBeenCalledWith(stop);
    expect(q('undo')).toBe(undo);
  });

  describe('the list', () => {
    const rows = () => [...root.querySelectorAll<HTMLElement>('[data-k="rows"] > button')].map((b) => b.getAttribute('aria-label'));
    const open = (entries?: E[]) => {
      show('done', entries);
      press1('list');
    };

    it('has the open items first, then the optional ones and the details folded', () => {
      open([e('1', 'yours'), e('2', 'ai'), e('3', 'left', { why: 'pay' }), e('4', 'left', { required: false, why: 'voluntary' }),
        e('5', 'checked'), e('6', 'stuck'), e('7', 'writing'), e('8', 'cleared', { basis: 'saved' }), e('9', 'typed'), e('10', 'edited')]); // 8: cleared, so no longer named saved
      expect(rows()).toEqual([
        `Q 2: ${TEXTS.tagAi}`, `Q 3: ${TEXTS.listWhy.pay}`, `Q 6: ${TEXTS.tagStuck}`, `Q 7: ${TEXTS.starting}`, `Q 8: ${TEXTS.tagLeft}`,
      ]);
      const folded = [...root.querySelectorAll('[data-k="rows"] > details')].map((d) =>
        [d.querySelector('summary')!.textContent, [...d.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))]);
      expect(folded).toEqual([['1 optional left empty', ['Q 4: Never sent to the AI']], ['1 from your details', ['Q 1']]]);
    });

    it('gives a left question its own shorter word where the text under the field is longer', () => {
      open([e('1', 'left', { why: 'you' }), e('2', 'left', { why: 'consent' })]);
      expect(rows()).toEqual([`Q 1: ${TEXTS.listWhy.you}`, `Q 2: ${TEXTS.why.consent}`]);
    });

    it('names a saved answer to check by its own word', () => {
      open([e('1', 'ai', { basis: 'saved' }), e('2', 'ai'), e('3', 'ai', { basis: 'guess' })]);
      expect(rows()).toEqual([`Q 1: ${TEXTS.tagSaved}`, `Q 2: ${TEXTS.tagAi}`, `Q 3: ${TEXTS.tagGuess}`]);
    });

    it('a row whose Clear is being carried out says so', () => {
      open([e('1', 'writing', { taking: true }), e('2', 'writing')]);
      expect(rows()).toEqual([`Q 1: ${TEXTS.takingOut}`, `Q 2: ${TEXTS.starting}`]);
    });

    it('draws a label as the page wrote it, never as markup or as text a find could read', () => {
      const label = '<img src=x onerror=alert(1)> -$|[* \n second line';
      open([e('1', 'left', { label, why: 'you' })]);
      const row = q('go:1')!;
      expect(row.querySelector<HTMLElement>('.jh-l')!.dataset['t']).toBe(label);
      expect(root.querySelector('img')).toBeNull();
      expect(row.textContent).toBe('');
      // The row's own name says it all: its parts are silent.
      expect([...row.children].map((c) => [c.getAttribute('aria-hidden'), c.getAttribute('aria-label')])).toEqual([['true', null], ['true', null]]);
      expect(row.getAttribute('title')).toBe(label);
    });

    it('a row scrolls to its field, with the Enter that pressed it kept off the page', () => {
      open();
      press1('go:3');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'go', id: '3' }]);
      expect(holdEnter).toHaveBeenCalled();
      // The list gives way to the field.
      expect(q('rows')).toBeNull();
    });

    it('has neither Looks right nor Clear', () => {
      open();
      expect(labels()).not.toContain(TEXTS.looksRight);
      expect(labels()).not.toContain(TEXTS.clear);
    });

    it('is closed again by List, and by Escape, which the page does not then get', () => {
      open();
      press1('list');
      expect(q('rows')).toBeNull();
      press1('list');
      const page = vi.fn();
      document.addEventListener('keydown', page);
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.getElementById('a')!.dispatchEvent(esc);
      expect([q('rows'), esc.defaultPrevented, page.mock.calls.length]).toEqual([null, true, 0]);
      // Nothing of ours open: the page's own.
      const again = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.getElementById('a')!.dispatchEvent(again);
      expect(again.defaultPrevented).toBe(false);
      document.removeEventListener('keydown', page);
    });

    it('leaves the Escape to a strip opened after it', () => {
      open();
      (globalThis as { jhStripAt?: number }).jhStripAt = performance.now() + 1;
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.getElementById('a')!.dispatchEvent(esc);
      expect([!!q('rows'), esc.defaultPrevented]).toEqual([true, false]);
      delete (globalThis as { jhStripAt?: number }).jhStripAt;
    });
  });

  it('Next to check goes round what is open, from where it went last', () => {
    show('done', [e('1', 'ai'), e('2', 'yours'), e('3', 'left'), e('4', 'ai')]);
    for (let i = 0; i < 4; i++) press1('next');
    expect(sent().map((x) => (x as { id: string }).id)).toEqual(['1', '3', '4', '1']);
  });

  it.each([
    [[e('1', 'ai'), e('2', 'left')], TEXTS.nextCheck],
    [[e('1', 'checked'), e('2', 'left')], TEXTS.nextYou],
  ])('the main button says what it goes to next', (entries, word) => {
    show('done', entries);
    expect(q('next')!.dataset['t'] ?? q('next')!.textContent).toBe(word);
  });

  it('with only optional ones left there is nothing to go to, and no button for it', () => {
    const entries = [e('1', 'checked'), e('2', 'left', { required: false })];
    m.fillBar.show(state('done', entries, { counts: { ...counts(entries), optional: 1 } }));
    expect(q('next')).toBeNull();
  });

  it('minimised stays for the run, and a new run opens again', () => {
    show('done');
    press1('min');
    expect(shownButtons()).toEqual(['show']);
    expect(q('show')!.getAttribute('aria-label')).toBe('Job hunt: 1 to check, 1 left for you. Show');
    expect(root.activeElement).toBe(q('show'));
    show('done', [e('1', 'ai')]);
    expect(shownButtons()).toEqual(['show']);
    press1('show');
    expect(root.activeElement).toBe(q('sum'));
    press1('min');
    show('done', FORM, { run: 2 });
    expect(shownButtons()).toContain('undo');
  });

  it('a pressed button that goes leaves the cursor in the bar, not on the body', () => {
    show('working', [e('1', 'writing')]);
    q('stop')!.focus();
    show('done', [e('1', 'ai')]);
    expect(root.activeElement).toBe(q('sum'));
  });

  describe('which resume (backlog 249)', () => {
    const line = (k: string) => q(k)?.dataset['t'];
    it.each([['job', 'made for this job'], ['general', 'your general resume'], ['uploaded', 'your uploaded file']])('names one from %s, and warns only when its wording changed', (source, words) => {
      const used = { source, name: 'AD-Acme-7.pdf' };
      // Its file is in the form, so the resume is named (backlog 303).
      show('done', undefined, { resume: { used }, resumeIn: 'file' });
      expect([line('resume'), line('changed')]).toEqual([`Resume: AD-Acme-7.pdf, ${words}`, undefined]);
      show('done', undefined, { resume: { used: { ...used, changed: true } }, resumeIn: 'file' });
      expect(line('changed')).toBe(TEXTS.resumeChanged);
    });
    it('says nothing of a resume the app says nothing of, or that has no name', () => {
      show('done');
      expect(q('resume')).toBeNull();
      show('done', undefined, { resume: { used: { source: 'uploaded', name: null } } });
      expect(q('resume')).toBeNull();
    });
    const old = { resume: { ask: { what: 'a number changed' } } };
    it('out of date: says why, and Update leads to the app, then to trying the updated one', () => {
      show('done', undefined, old);
      expect([line('old'), line('old-waits')]).toEqual(['Your resume for this job is out of date: a number changed.', TEXTS.resumeWaits]);
      expect(shownButtons().filter((k) => ['update', 'updated', 'general'].includes(k!))).toEqual(['update', 'general']);
      expect(q('next')!.className).toBe(''); // one main button
      press1('update');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'update-resume' }]);
      corner.sendMessage.mock.calls[0][1]({ ok: true }, false);
      expect([line('old'), q('update')]).toEqual([TEXTS.approveThere, null]);
      press1('updated');
      expect(sent()[1]).toEqual({ type: 'fill-do', what: 'own' });
      corner.sendMessage.mock.calls[1][1]({ ok: true }, false);
      show('done', undefined, old);
      expect(line('old')).toBe(TEXTS.notApproved);
      press1('general');
      expect(sent()[2]).toEqual({ type: 'fill-do', what: 'general' });
    });
    it('Update that is not taken stays', () => {
      show('done', undefined, old);
      press1('update');
      corner.sendMessage.mock.calls[0][1]({ ok: false }, false);
      expect([line('said'), q('update') !== null]).toEqual([TEXTS.unconfirmed, true]);
    });
    it('one that was sent cannot be updated', () => {
      show('done', undefined, { resume: { ask: { what: 'a number changed', locked: true } } });
      expect([line('old'), q('update'), q('general') !== null]).toEqual(['The resume you sent for this job is out of date: a number changed.', null, true]);
    });
    it('each choice is a press on what the line says', () => {
      show('done', undefined, old);
      for (const k of ['update', 'general']) {
        press1(k);
        expect(press.trusted.mock.calls.at(-1)![1].map((x: unknown) => (x as HTMLElement).dataset['k'])).toEqual([k, 'old']);
      }
    });
    it('a job we are nearly sure of that has its own: No takes the general one, and a No not taken asks again', () => {
      const maybe = { id: 7, title: 'Engineer', company: 'Acme', resume: true };
      show('done', undefined, { maybe });
      expect(line('ask-waits')).toBe(TEXTS.maybeResume);
      press1('no');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'general' }]);
      expect(q('ask')).toBeNull();
      corner.sendMessage.mock.calls[0][1]({ ok: false }, false);
      expect(q('ask')).not.toBeNull();
    });
  });

  describe('a job the app is nearly sure of', () => {
    const maybe = { id: 7, title: 'Engineer', company: 'Acme' };
    const entries = [e('1', 'left', { why: 'needs-job' })];
    it('asks, and neither names the job nor offers to add it before the answer', () => {
      show('done', entries, { maybe });
      expect(q('ask')!.dataset['t']).toBe('Is this Engineer at Acme?');
      expect(q('site')!.dataset['t']).toBe('Site: jobs.example');
      expect([q('for'), q('job')]).toEqual([null, null]);
      expect(root.querySelector('aside')!.textContent).not.toContain('Engineer');
    });
    it('Yes sends the job, and it is named once the app has used it', () => {
      show('done', entries, { maybe });
      press1('yes');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'job', id: '7' }]);
      corner.sendMessage.mock.calls[0][1]({ ok: true }, false);
      expect([q('ask'), q('for')]).toEqual([null, null]);
      show('done', entries, { maybe, job: maybe });
      expect(q('for')!.dataset['t']).toBe('For: Engineer, Acme');
      expect(q('job')).toBeNull();
    });
    it.each([['refused in words', { ok: false, reason: 'why' }, false, 'why'], ['not taken', undefined, false, TEXTS.unconfirmed], ['not delivered', undefined, TEXTS.unconfirmed, TEXTS.unconfirmed]])(
      'a Yes that is %s says so and asks again', (_n, reply, failed, words) => {
        show('done', entries, { maybe });
        press1('yes');
        corner.sendMessage.mock.calls[0][1](reply, failed);
        expect([q('said')!.dataset['t'], q('ask') !== null, q('for')]).toEqual([words, true, null]);
      });
    it('No sends nothing and then offers to add it', () => {
      show('done', entries, { maybe, noJob: true });
      press1('no');
      expect(sent()).toEqual([]);
      expect([q('ask'), q('for')]).toEqual([null, null]);
      expect(q('job')!.textContent).toBe(TEXTS.addJob);
    });
    it('both answers are presses on what the question says', () => {
      show('done', entries, { maybe });
      press1('no');
      expect(press.trusted.mock.calls[0][1].map((x: unknown) => (x as HTMLElement).dataset['k'])).toEqual(['no', 'ask']);
      expect(press.watch.mock.calls.map((c) => (c[0] as HTMLElement).dataset['k'])).toContain('ask');
    });
  });

  describe('the page is another post of a job you have (backlog 69)', () => {
    const entries = [e('1', 'left', { why: 'needs-job' }), e('2', 'yours')];
    const near = { id: 11, title: 'Staff Engineer, DSP', company: 'Harbor AI', standing: 'To decide', site: 'LinkedIn' };
    const other = { id: 12, title: 'Backend Engineer', company: 'Toast', standing: 'Passed Dec 16', site: 'Dice' };
    const maybe = { id: 11, title: 'Staff Engineer, DSP', company: 'Harbor AI' };
    const picks = { company: 'Harbor AI', near: [near], rest: [other] };
    afterEach(() => void vi.restoreAllMocks());
    /** Answers the message sent last. */
    const reply = (r: unknown, failed: string | false = false) => corner.sendMessage.mock.calls.at(-1)![1](r, failed);
    const text = (k: string) => q(k)?.dataset['t'];
    const at = () => (root.activeElement as HTMLElement | null)?.dataset['k'];
    const find = () => root.querySelector<HTMLInputElement>('.jh-find')!;
    /** As the browser's own event reaches the window: trusted, and at our host. */
    const own = async (type: string, k = '') => {
      const { keepTyping } = await import('./fill-link');
      const stop = vi.fn(), prevent = vi.fn();
      keepTyping({ type, key: k, isTrusted: true, target: (root as ShadowRoot).host, stopImmediatePropagation: stop, preventDefault: prevent } as never);
      return stop.mock.calls.length > 0;
    };
    const later = (ms = 400) => { const t = performance.now(); vi.spyOn(performance, 'now').mockReturnValue(t + ms); };
    const open = () => {
      show('done', entries, { noJob: true });
      press1('have');
      reply({ ok: true, picks });
    };
    const type = async (words: string) => { find().value = words; await own('input'); };

    it('two buttons; the picker takes the whole bar, its search box has the cursor, and Back gives it back', () => {
      show('done', entries, { noJob: true });
      expect([q('job')!.textContent, q('have')!.textContent]).toEqual(['Add to Job hunt', 'I already have this job']);
      press1('have');
      expect([text('getting'), q('sum'), at()]).toEqual(['Getting your jobs...', null, 'back']);
      expect(sent()).toEqual([{ type: 'fill-jobs' }]);
      reply({ ok: true, picks });
      expect([text('near'), text('rest'), at()]).toEqual(['At Harbor AI, closest title first', 'Other jobs, newest first', 'find']);
      expect([...root.querySelectorAll('button.jh-pick')].map((b) => b.getAttribute('aria-label'))).toEqual(['Staff Engineer, DSP, Harbor AI · To decide · LinkedIn', 'Backend Engineer, Toast · Passed Dec 16 · Dice']);
      // the jobs' words are drawn, never text in the page
      expect(root.querySelector('.jh-rows')!.textContent).toBe('');
      press1('back');
      expect(at()).toBe('have');
    });

    it('a pick links it; the run goes on, with Undo; the same question is not asked again', () => {
      show('done', entries, { maybe, noJob: true });
      press1('no');
      press1('have');
      reply({ ok: true, picks });
      later();
      press1('pick12');
      expect([sent().at(-1), text('saving'), at(), q('have')]).toEqual([{ type: 'fill-link', id: 12 }, 'Linking to Backend Engineer...', 'saving', null]);
      reply({ ok: true, change: 5 });
      expect([text('linked'), at()]).toEqual(['Linked to your job.', 'linked']);
      show('done', [e('1', 'ai')], { job: { ...other, other: true, standing: 'Applied Dec 30', line: 'You applied to this job Dec 30.' } });
      expect([text('for'), text('warn'), q('change')]).toEqual(['For: Backend Engineer, Toast (applied Dec 30)', 'You applied to this job Dec 30.', null]);
      press1('undolink');
      expect(sent().at(-1)).toEqual({ type: 'fill-link-undo', change: 5 });
      reply({ ok: true });
      show('done', entries, { maybe, noJob: true });
      expect([text('linked'), q('undolink'), q('have')!.textContent]).toEqual(['Link removed. Its unchecked drafts are cleared.', null, 'I already have this job']);
    });

    it('a press that was meant for what the list replaced picks nothing', () => {
      open();
      press1('pick11');
      expect(sent()).toHaveLength(1);
    });

    it('one close match is asked by name; Yes links it, No leaves the two buttons', () => {
      const likely = { ...maybe, link: 'To decide, from LinkedIn' };
      show('done', entries, { maybe: likely, noJob: true });
      expect([text('ask-from'), q('have'), q('next')?.className ?? '']).toEqual(['To decide, from LinkedIn', null, '']);
      press1('yes');
      expect(sent()).toEqual([{ type: 'fill-link', id: maybe.id }]);
      reply({ ok: false });
      expect([text('linkbad'), q('ask'), q('have')!.textContent]).toEqual([`Couldn't link to ${maybe.title}. Nothing changed.`, null, 'I already have this job']);
      press1('linkagain');
      expect(sent()).toHaveLength(2);
      reply({ ok: false, reason: 'This page is on that job already.' });
      expect([text('linkbad'), q('linkagain')]).toEqual(['This page is on that job already.', null]);
      show('done', entries, { maybe: likely, noJob: true, run: 2 });
      press1('no');
      expect([q('ask'), q('have')!.textContent]).toEqual([null, 'I already have this job']);
    });

    it('on a later visit: Change marks the job it is on, moves it, or takes it off', () => {
      const job = { ...near, other: true as const };
      show('done', [e('1', 'ai')], { job });
      press1('change');
      reply({ ok: true, picks });
      expect([text('now'), q('now11')!.tagName, q('pick12')!.tagName]).toEqual(['Now: Staff Engineer, DSP, Harbor AI', 'DIV', 'BUTTON']);
      later();
      press1('pick12');
      reply({ ok: true, change: 6, from: 'Staff Engineer, DSP' });
      expect(text('linked')).toBe('Moved here from Staff Engineer, DSP.');
      press1('undolink');
      reply({ ok: true });
      show('done', [e('1', 'ai')], { job });
      expect([q('linked'), q('change')!.textContent]).toEqual([null, 'Change']);
      press1('change');
      reply({ ok: true, picks });
      press1('unlink');
      reply({ ok: true, change: 7 });
      expect([sent().at(-1), text('linked'), q('undolink')!.textContent]).toEqual([{ type: 'fill-unlink' }, 'Link removed. Its unchecked drafts are cleared.', 'Undo']);
      show('done', [e('1', 'ai')], { job: near, run: 3 }); // its own link
      expect(q('change')).toBeNull();
    });

    it('the app is not reached: says so, and Try again asks again', () => {
      show('done', entries, { noJob: true });
      press1('have');
      reply(undefined, 'Could not reach');
      expect([text('off'), at()]).toEqual(["Couldn't reach Job hunt. Check that it is running, then try again.", 'reopen']);
      press1('reopen');
      expect(sent()).toHaveLength(2);
    });

    it('the search: by any words, its count is told, Enter takes the only one, Escape goes back; the page hears none of it', async () => {
      open();
      await type('toast back');
      expect([...root.querySelectorAll<HTMLElement>('button.jh-pick')].map((b) => b.dataset['k'])).toEqual(['pick12']);
      expect(q('say')!.textContent).toBe('1 job');
      await type('zzz');
      expect([text('none'), q('job')!.textContent]).toEqual(['No job of yours matches "zzz". Try fewer words.', 'Add to Job hunt']);
      await own('keydown', 'Enter');
      expect(sent()).toHaveLength(1);
      await type('dsp');
      later();
      await own('keydown', 'Enter');
      expect(sent().at(-1)).toEqual({ type: 'fill-link', id: 11 });
      reply({ ok: false });
      press1('have');
      reply({ ok: true, picks });
      for (const t of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionupdate', 'paste', 'copy', 'cut']) expect([t, await own(t, 'a')]).toEqual([t, true]);
      await own('keydown', 'ArrowDown');
      expect(at()).toBe('pick11');
      // on a row: the arrows are ours, other keys go the bar's usual way
      expect([await own('keydown', 'Enter'), await own('keydown', 'ArrowUp'), at()]).toEqual([false, true, 'find']);
      await own('keydown', 'Escape');
      expect([at(), await own('keydown', 'a')]).toEqual(['have', false]);
    });

    it('an answer that comes after the person went back, or for another run, changes nothing', () => {
      show('done', entries, { noJob: true });
      press1('have');
      press1('back');
      reply({ ok: true, picks });
      expect(q('find')).toBeNull();
      press1('have');
      show('done', entries, { run: 9 });
      reply({ ok: true, picks });
      expect(q('find')).toBeNull();
    });

    it('a resume of the job before that would not come out is said, in place of the resume line', () => {
      show('done', entries, { stuckFile: true, resume: { used: { source: 'general', name: 'x.pdf' } } });
      expect([text('stuckfile'), q('resume')]).toEqual(['The earlier resume is still in the form. Change it yourself.', null]);
    });
  });

  describe('a job that is not in the app', () => {
    const entries = [e('1', 'left', { why: 'needs-job' }), e('2', 'yours')];
    it('says so, and Add to Job hunt is sent', () => {
      show('done', entries, { noJob: true });
      expect(q('draft')!.dataset['t']).toBe('Add or link this job to get a draft');
      expect(q('site')!.dataset['t']).toBe('Site: jobs.example. Not in Job hunt yet.');
      press1('job');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'add-job' }]);
    });
    it('a refusal is said', () => {
      show('done', entries, { noJob: true });
      press1('job');
      corner.sendMessage.mock.calls[0][1]({ ok: false, reason: 'Job hunt refused the link (HTTP 500)' }, false);
      expect(q('said')!.dataset['t']).toBe('Job hunt refused the link (HTTP 500)');
    });
    it('a refusal that comes back after a new run is not said in it', () => {
      show('done', entries, { noJob: true });
      press1('job');
      show('done', entries, { run: 2 });
      corner.sendMessage.mock.calls[0][1]({ ok: false, reason: 'refused' }, false);
      show('done', entries, { run: 2, more: 1 });
      expect(q('said')).toBeNull();
    });
    it('reading the post, then could not', () => {
      show('done', entries, { post: 'reading' });
      expect([q('reading')!.dataset['t'], q('job')]).toEqual([TEXTS.reading, null]);
      expect(q('site')!.dataset['t']).toBe('Site: jobs.example');
      show('done', entries, { post: 'failed' });
      expect([q('unread')!.dataset['t'], q('job')]).toEqual([TEXTS.cantRead, null]);
      press1('open');
      expect(sent()).toEqual([{ type: 'open' }]);
      // Pasted in the app since: a new fill reads it.
      expect(q('start')!.textContent).toBe(TEXTS.tryAgain);
      press1('start');
      expect(sent()).toEqual([{ type: 'open' }, { type: 'fill-start' }]);
      show('working', [...entries, e('3', 'writing')], { post: 'failed' });
      expect(q('start')).toBeNull();
    });
    it('a job being read is said to be read only while we ask about it', () => {
      show('done', entries, { job: { id: 1, title: 'T', company: 'C', read: 'reading' } });
      expect(q('reading')).toBeNull();
      show('done', entries, { job: { id: 1, title: 'T', company: 'C', read: 'reading' }, post: 'reading' });
      expect(q('reading')!.dataset['t']).toBe(TEXTS.reading);
      expect(q('for')!.dataset['t']).toBe('For: T, C');
    });
  });

  describe('a form of a job the app names none (backlog 303)', () => {
    /** No essay was left for the job: the two buttons are the only way to link this form. */
    const plain = [e('1', 'yours'), e('2', 'left', { why: 'pay' })];
    const essay = [e('1', 'left', { why: 'needs-job' }), e('2', 'yours')];
    it('with no essay: the two buttons, and no line that an essay was left for the job', () => {
      show('done', plain, { noJob: true });
      expect([q('job')!.textContent, q('have')!.textContent, q('draft'), q('site')!.dataset['t']])
        .toEqual(['Add to Job hunt', 'I already have this job', null, 'Site: jobs.example. Not in Job hunt yet.']);
    });
    it('with an essay left for it: that line stays above the buttons', () => {
      show('done', essay, { noJob: true });
      expect([q('draft')!.dataset['t'], q('job')!.textContent, q('have')!.textContent]).toEqual([TEXTS.why['needs-job'], 'Add to Job hunt', 'I already have this job']);
    });
    it('a job the app names: no buttons, and the job is named', () => {
      show('done', plain, { job: { id: 1, title: 'T', company: 'C' } });
      expect([q('job'), q('have'), q('draft'), q('for')!.dataset['t']]).toEqual([null, null, null, 'For: T, C']);
    });
    it('a question about a job is open: nothing before the answer, the buttons after a No, a Yes takes them', () => {
      const maybe = { id: 7, title: 'Engineer', company: 'Acme' };
      show('done', plain, { noJob: true, maybe });
      expect([q('ask')!.dataset['t'], q('job'), q('have'), q('site')!.dataset['t']]).toEqual(['Is this Engineer at Acme?', null, null, 'Site: jobs.example']);
      press1('no');
      expect([q('ask'), q('job')!.textContent, q('have')!.textContent]).toEqual([null, 'Add to Job hunt', 'I already have this job']);
      // A Yes is the job taken: the app's next answer names it, and the buttons go with it. A new run, so the No is not its answer.
      show('done', plain, { noJob: true, maybe, run: 2 });
      press1('yes');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'job', id: '7' }]);
      show('done', plain, { job: { id: 7, title: 'Engineer', company: 'Acme' } });
      expect([q('ask'), q('job'), q('have'), q('for')!.dataset['t']]).toEqual([null, null, null, 'For: Engineer, Acme']);
    });
    it('the app is not reached: nothing is said of a job, and no buttons', () => {
      show('done', plain, { down: 'offline' });
      expect([q('job'), q('have'), q('site')!.dataset['t']]).toEqual([null, null, 'Site: jobs.example']);
    });
    it('the app answered and is gone later: the buttons stay', () => {
      show('done', plain, { noJob: true, down: 'offline' });
      expect([q('job')!.textContent, q('have')!.textContent]).toEqual(['Add to Job hunt', 'I already have this job']);
    });
    it('before the app has answered: no buttons', () => {
      show('working', [e('1', 'writing')]);
      expect([q('job'), q('have')]).toEqual([null, null]);
    });
    it('the post is being read: no buttons, and the reading is said', () => {
      show('done', plain, { noJob: true, post: 'reading' });
      expect([q('job'), q('have'), q('reading')!.dataset['t'], q('site')!.dataset['t']]).toEqual([null, null, TEXTS.reading, 'Site: jobs.example']);
    });
    it('after a Stop the buttons stay, and after a Reset no panel of them is drawn', () => {
      show('stopped', plain, { noJob: true });
      expect(q('job')!.textContent).toBe('Add to Job hunt');
      show('undone', plain, { noJob: true });
      expect([q('job'), q('have')]).toEqual([null, null]);
    });
    it('a second Fill offers them again, and a job named in it takes them away', () => {
      show('done', plain, { noJob: true });
      press1('job');
      expect(sent()).toEqual([{ type: 'fill-do', what: 'add-job' }]);
      show('done', plain, { noJob: true, run: 2 });
      expect([q('job')!.textContent, q('job')!.getAttribute('aria-disabled')]).toEqual(['Add to Job hunt', 'false']);
      show('done', plain, { run: 3, job: { id: 1, title: 'T', company: 'C' } });
      expect([q('job'), q('have')]).toEqual([null, null]);
    });
    it('the screen reader is told nothing of it that is not so', () => {
      show('done', plain, { noJob: true });
      expect(say()).toBe('0 to check, 1 left for you');
    });
  });

  describe('the resume line (backlog 303)', () => {
    const used = { source: 'general' as const, name: 'AL-Resume.pdf' };
    const entries = [e('1', 'yours')];
    it.each([
      ['file', 'Resume: AL-Resume.pdf, your general resume'],
      ['answers', 'Answers written from AL-Resume.pdf, your general resume'],
    ])('what stands in the form as %s is named as %s', (resumeIn, line) => {
      show('done', entries, { resume: { used }, resumeIn });
      expect([q('resume')!.dataset['t'], q('resume')!.getAttribute('title')]).toEqual([line, line]);
    });
    it('nothing of ours stands in it: no line, and no "Some wording changed" either', () => {
      show('done', entries, { resume: { used: { ...used, changed: true } } });
      expect([q('resume'), q('changed')]).toEqual([null, null]);
    });
    it('what stands in it: "Some wording changed" stays under it', () => {
      show('done', entries, { resume: { used: { ...used, changed: true } }, resumeIn: 'answers' });
      expect([q('resume')!.dataset['t'], q('changed')!.dataset['t']]).toEqual(['Answers written from AL-Resume.pdf, your general resume', TEXTS.resumeChanged]);
    });
    it('the earlier resume that would not come out stands over it', () => {
      show('done', entries, { resume: { used }, resumeIn: 'file', stuckFile: true });
      expect([q('resume'), q('stuckfile')!.dataset['t']]).toEqual([null, TEXTS.resumeStays]);
    });
  });

  it('new questions wait behind Fill N new questions', () => {
    show('done', FORM, { more: 3 });
    expect(q('fresh')!.textContent).toBe('Fill 3 new questions');
    press1('fresh');
    expect(sent()).toEqual([{ type: 'fill-do', what: 'more' }]);
  });

  it('is placed again after the corner is, which puts it back at the bottom', async () => {
    document.body.innerHTML = '<input id="a">';
    const field = document.getElementById('a')!;
    const box = (top: number) => ({ left: 0, right: 100, top, bottom: top + 100, width: 100, height: 100 }) as DOMRect;
    field.getBoundingClientRect = () => box(600);
    field.focus();
    show('done');
    const aside = root.querySelector('aside')!;
    // At the bottom it lies on the field; at the top it does not.
    aside.getBoundingClientRect = () => box(aside.classList.contains('jh-up') ? 0 : 600);
    const placed = corner.onCornerPlaced.mock.calls.at(-1)![0];
    placed();
    await new Promise((r) => setTimeout(r, 5));
    expect(aside.classList.contains('jh-up')).toBe(true);
    // As the corner's own look does.
    aside.classList.remove('jh-up');
    placed();
    await new Promise((r) => setTimeout(r, 5));
    expect(aside.classList.contains('jh-up')).toBe(true);
  });

  it('announces the counts and what went wrong in our words only', () => {
    show('done', FORM, { job: { id: 1, title: 'Secret title', company: 'C' } });
    expect(say()).toBe('1 to check, 1 left for you');
    show('ai-failed', [e('1', 'left', { label: 'Resume/CV', why: 'no-file' })]);
    expect(say()).toBe(`${TEXTS.aiFailedIn(1)} Attach your resume yourself. 0 to check, 1 left for you`);
  });

  it('a page that opens a dialog of its own hides the bar, and gets it back', async () => {
    const modal = vi.spyOn(document, 'querySelector').mockImplementation((s) => (s === 'dialog:modal' ? document.body : null));
    show('done');
    expect(root.querySelector<HTMLElement>('aside')!.style.display).toBe('none');
    modal.mockRestore();
    show('done', FORM, { more: 1 });
    expect(root.querySelector<HTMLElement>('aside')!.style.display).toBe('');
  });

  it.each([
    ['offline', true], ['busy', true], ['failed', true], ['old-app', false], ['no-address', false], ['desktop', false], ['no-form', false],
  ])('%s with a report offers a try again: %s', (name, retry) => {
    show(name as string, FORM);
    expect(labels()).toEqual(retry ? [TEXTS.tryAgain, TEXTS.close] : [TEXTS.close]);
    if (!retry) return;
    click(TEXTS.tryAgain);
    expect(sent()).toEqual([{ type: 'fill-do', what: 'retry' }]);
    expect(words()).toEqual([TEXTS.starting]);
  });

  it('the worker\'s own word has no run to try again, and a stop of its own is no failure', () => {
    m.fillBar.show(m.barState({ name: 'failed' }));
    expect(labels()).toEqual([TEXTS.close]);
    m.fillBar.show(m.barState({ name: 'stopped' }));
    expect(words()).toEqual([TEXTS.stopped]);
  });

  it.each([
    ['offline', TEXTS.unreached, TEXTS.tryAgain],
    ['busy', TEXTS.busy, TEXTS.tryAgain],
    ['failed', TEXTS.fillFailed, TEXTS.tryAgain],
    ['old-app', TEXTS.oldApp, undefined],
  ])('C1: %s over answers is a line in their bar, with no word that nothing was filled', (down, line, again) => {
    show('done', FORM, { down });
    expect([q('bad')!.dataset['t'], q('retry')?.textContent, q('undo') !== null, q('sum')!.dataset['t']]).toEqual([line, again, true, '1 to check, 1 left for you']);
    expect(words().join()).not.toContain('Nothing was filled');
  });

  it.each(['offline', 'desktop', 'stopped', 'failed'])('C1: the worker\'s %s does not take the bar away from answers to check', (name) => {
    show('working', [e('1', 'ai'), e('2', 'writing')]);
    m.fillBar.show(m.barState({ name }));
    expect([q('undo') !== null, q('said') !== null, q('stop')]).toEqual([true, true, null]);
  });

  it('M2: no "All checked" over questions something stopped', () => {
    show('ai-failed', [e('1', 'yours'), e('2', 'left', { required: false, why: 'ai-failed' })]);
    expect([q('sum'), q('bad')!.dataset['t']]).toEqual([null, "The AI didn't answer. Your details are in. Try again."]);
  });

  it('M5: while the app is away from a reading, it is said', () => {
    show('done', [e('1', 'left', { why: 'needs-job' })], { post: 'reading', away: true });
    expect(q('reading')!.dataset['t']).toBe(TEXTS.stillTrying);
  });

  it('I2: "gone" closes the bar', () => {
    expect(m.barState({ name: 'gone', entries: [], run: 1 })).toEqual({ name: 'ready' });
    show('done');
    m.fillBar.show(m.barState({ name: 'gone' }));
    expect(bars()).toHaveLength(0);
  });

  it('M3: Add to Job hunt says it is adding, keeps the cursor, and is taken once', () => {
    show('done', [e('1', 'left', { why: 'needs-job' })], { noJob: true });
    press1('job');
    press1('job');
    expect([q('job')!.textContent, q('job')!.getAttribute('aria-disabled'), sent().length]).toEqual([TEXTS.adding, 'true', 1]);
    corner.sendMessage.mock.calls[0][1]({ ok: false, reason: 'no' }, false);
    expect([q('job')!.textContent, q('job')!.getAttribute('aria-disabled')]).toEqual([TEXTS.addJob, 'false']);
    press1('job');
    expect(sent()).toHaveLength(2);
  });

  it('N3: a press on the button that is adding says nothing', () => {
    show('done', [e('1', 'left', { why: 'needs-job' })], { noJob: true });
    press1('job');
    press.trusted.mockImplementation((_e, _parts, covered) => (covered?.(), false));
    press1('job');
    expect([q('said'), sent().length]).toEqual([null, 1]);
  });

  it('N6: an address changed while a run is young leaves the bar with its counts, and says the fill ended', () => {
    show('working', [e('1', 'yours'), e('2', 'writing'), e('3', 'writing')]);
    m.fillBar.show(m.barState({ name: 'stopped' }));
    expect([q('said')!.dataset['t'], q('sum')!.dataset['t'], q('stop'), q('undo') !== null])
      .toEqual([TEXTS.runOver, '0 to check, 2 left for you', null, true]);
  });

  it.each([
    ['not delivered', undefined, TEXTS.unconfirmed],
    ['nobody took it', undefined, false],
  ])('I3: an Undo that is %s says so', (_n, reply, failed) => {
    show('done');
    press1('undo');
    corner.sendMessage.mock.calls[0][1](reply, failed);
    expect(q('said')!.dataset['t']).toBe(TEXTS.unconfirmed);
  });

  // Through corner.ts's real sendMessage, so the error the browser gives is what the bar answers.
  it.each([
    ['Undo', () => (show('done'), press1('undo'))],
    ['Try again', () => (m.fillBar.show({ name: 'error', text: 'x', retry: true }), click(TEXTS.tryAgain))],
  ])('%s with nothing receiving it says to reload the extension', async (_n, act) => {
    const real = await vi.importActual<typeof import('./corner')>('./corner');
    corner.sendMessage.mockImplementationOnce(real.sendMessage);
    const lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
    vi.stubGlobal('chrome', { runtime: { id: 'x', lastError, sendMessage: (_msg: unknown, reply: () => void) => reply() } });
    act();
    expect(words()).toContain(TEXTS.reloadExtension);
  });

  it('I5: a closed card stays closed until the next press', () => {
    const card = (run: number) => m.fillBar.show(m.barState({ name: 'offline', entries: [], run }));
    card(5);
    click(TEXTS.close);
    card(5);
    expect(bars()).toHaveLength(0);
    card(6);
    expect(bars()).toHaveLength(1);
  });

  it('I8: a card that replaces what had the cursor takes it', () => {
    show('undone', [e('1', 'left')]);
    q('start')!.focus();
    m.fillBar.show(m.barState({ name: 'offline', entries: [], run: 2 }));
    expect(root.activeElement?.textContent).toBe(TEXTS.tryAgain);
    m.fillBar.show({ name: 'starting' });
    expect(root.activeElement).toBe(bars()[0]);
    show('done', FORM, { run: 3 });
    expect((root.activeElement as HTMLElement).dataset['k']).toBe('sum');
  });

  it('I9: a card is not drawn over a dialog of the page\'s own', async () => {
    // jsdom knows no ":modal".
    const real = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((s: string) => real(s === 'dialog:modal' ? 'dialog[open]' : s));
    document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>');
    m.fillBar.show(m.barState({ name: 'offline', entries: [], run: 1 }));
    expect((bars()[0] as HTMLElement).style.display).toBe('none');
    document.querySelectorAll('dialog').forEach((d) => d.remove());
    await vi.waitFor(() => expect((bars()[0] as HTMLElement).style.display).toBe(''));
  });

  it('M9: a new press brings back a bar the page took away', () => {
    show('done');
    bars()[0].remove();
    show('done', FORM, { run: 1, more: 1 });
    expect(bars()).toHaveLength(0);
    show('done', FORM, { run: 2 });
    expect(bars()).toHaveLength(1);
  });

  it('M10: Escape closes a card with the cursor in the page, and leaves it there', () => {
    const field = document.getElementById('b') as HTMLElement;
    m.fillBar.show({ name: 'error', text: TEXTS.noForm });
    field.focus();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect([bars().length, document.activeElement]).toEqual([0, field]);
  });

  it('M8: a page that changes without end has the bar placed again at most every 250 ms', async () => {
    show('done');
    await new Promise((r) => setTimeout(r, 300));
    vi.useFakeTimers();
    corner.keepBarClear.mockClear();
    let places = 0;
    corner.keepBarClear.mockImplementation(() => void places++);
    for (let i = 0; i < 20; i++) {
      document.body.append(document.createElement('i'));
      await vi.advanceTimersByTimeAsync(50);
    }
    // One place tries at most eight spots; twenty changes in a second are placed about four times, not twenty.
    expect(places).toBeGreaterThan(0);
    expect(places).toBeLessThanOrEqual(5);
  });

  it('focus let go to an element on no page (our own dropdown left) is forgotten', () => {
    const field = document.getElementById('a') as HTMLElement;
    field.focus();
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.createElement('i') }));
    field.blur = () => undefined;
    m.fillBar.show(m.barState({ name: 'no-form' }));
    buttons()[0].focus();
    click(TEXTS.close);
    expect(document.activeElement).not.toBe(field);
  });

  it('Close gives the cursor back to the page, and Escape in the card does the same', () => {
    const field = document.getElementById('a') as HTMLElement;
    field.focus();
    for (const shut of [() => click(TEXTS.close), () => buttons()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))]) {
      m.fillBar.show(m.barState({ name: 'no-form' }));
      buttons()[0].focus();
      shut();
      expect(bars()).toHaveLength(0);
      expect(document.activeElement).toBe(field);
    }
  });
});
