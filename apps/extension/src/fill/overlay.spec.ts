// @vitest-environment jsdom
// The tags and strips in jsdom, with a layout made up here: what they say, where they stand, what presses and the cursor
// do. A real browser's layout, focus and presses are in test/fill-overlay*.chrome.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEXTS } from '../texts';
import type { Entry } from './engine';

vi.mock('../content/look', () => ({ parseLook: () => 'page', registerSheet: vi.fn(), setLook: vi.fn() }));
vi.mock('../content/press-guard', () => ({ keepFromPage: vi.fn(), raise: vi.fn(), SETTLE_MS: 700, trusted: vi.fn(() => true), unwatch: vi.fn(), watch: vi.fn() }));

let root: ShadowRoot;
let overlay: ReturnType<typeof import('./overlay').createOverlay>;
/** The sheet's text: the module makes it once. */
let css: string;

beforeEach(() => {
  // jsdom has no constructable sheets: the text is kept to be read.
  vi.stubGlobal('CSSStyleSheet', class { replaceSync(text: string) { css = text; } });
  // As a window in use: jsdom says so only once something has had the focus.
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.stubGlobal('chrome', { storage: { local: { get: async () => ({}) } } });
  // jsdom lays nothing out and draws nothing in a top layer: every field shows, at one place.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } as DOMRect);
  Object.assign(Element.prototype, { checkVisibility: () => true, scrollIntoView: () => undefined, showPopover: () => undefined, hidePopover: () => undefined });
  Object.assign(document, { elementsFromPoint: () => [document.querySelector('input')] });
  for (const [side, size] of [['clientWidth', 800], ['clientHeight', 600]] as const) vi.spyOn(Element.prototype, side, 'get').mockReturnValue(size);
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element) {
    return (root = attach.call(this, { mode: 'open' }));
  });
});
afterEach(() => {
  overlay.destroy();
  vi.restoreAllMocks();
});

/** One field (to check, unless `more` says), its strip open and the cursor in it. */
async function drawn(more: Partial<Entry>, words = 'No') {
  document.body.innerHTML = '<input data-jh-f="a">';
  const entry: Entry = { id: 'a', label: 'Felony?', required: true, state: 'ai', long: false, ...more };
  const { createOverlay } = await import('./overlay');
  overlay = createOverlay({ entries: () => [entry], clearable: () => false, words: () => words } as never);
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  overlay.draw('done');
  await frame();
  overlay.open('a');
  await frame();
  document.querySelector('input')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  const tag = root.querySelector('button.kind')!;
  return {
    tag: tag.getAttribute('aria-label'),
    tone: tag.className,
    icon: tag.querySelector('path')!.getAttribute('d'),
    source: [...root.querySelectorAll<HTMLElement>('.strip .src')].map((e) => [e.className, e.dataset['t'], e.title]),
    stops: [...root.querySelectorAll<HTMLElement>('.strip .src')].map((e) => [e.getAttribute('tabindex'), e.dataset['k']]),
    // What a screen reader is told of each line, and what the page's own text holds of it (nothing: I9).
    lines: [...root.querySelectorAll<HTMLElement>('.strip .src')].map((e) => [e.getAttribute('aria-label'), e.textContent]),
    said: root.querySelector('.say')!.textContent,
  };
}

describe('a saved answer on the field', () => {
  const question = 'Have you ever been convicted of a felony?';

  it('has its own tag, disk icon and spoken text, and the strip gives the question it was saved for', async () => {
    const got = await drawn({ basis: 'saved', saved: question });
    expect(got.tag).toBe(`${TEXTS.tagSaved}: Felony?`);
    expect(got.icon).toMatch(/^M3 2\.5h8/);
    expect(got.source).toEqual([['src', TEXTS.savedFor, ''], ['src clamp', `“${question}”`, question]]);
    expect(got.said).toBe(TEXTS.savedNotChecked);
    expect(got.tone).toBe('kind ai');
    expect(got.lines).toEqual([[TEXTS.savedFor, ''], [`“${question}”`, '']]);
  });

  it.each([{ state: 'cleared' }, { state: 'checked' }, { state: 'stuck', unchecked: true }] as const)('keeps its source lines when $state', async (more) => {
    const got = await drawn({ ...more, basis: 'saved', saved: question });
    expect(got.source.map((l) => l[1])).toEqual([TEXTS.savedFor, `“${question}”`]);
  });

  it('is named only by basis `saved`: without it the answer reads as written by AI', async () => {
    const got = await drawn({ saved: question, quote: 'seven years' });
    expect([got.tag, got.said]).toEqual([`${TEXTS.tagAi}: Felony?`, TEXTS.notChecked]);
    expect(got.source).toEqual([['src', TEXTS.fromResume('seven years'), '']]);
  });
});

describe('an AI answer on the field', () => {
  it('that is a guess has its own tag, question mark, line and spoken text', async () => {
    const got = await drawn({ basis: 'guess' });
    expect([got.tag, got.said]).toEqual([`${TEXTS.tagGuess}: Felony?`, TEXTS.guessNotChecked]);
    expect(got.icon).toMatch(/^M6 6\.2/);
    expect(got.source).toEqual([['src', TEXTS.guessSource, '']]);
  });

  it('matched from a self-ID answer gives that answer; with none it says only that the AI wrote it', async () => {
    const got = await drawn({ basis: 'self-id', answer: 'I am not a veteran' });
    expect([got.tag, got.said]).toEqual([`${TEXTS.tagAi}: Felony?`, TEXTS.notChecked]);
    expect(got.source).toEqual([['src', TEXTS.selfId('I am not a veteran'), '']]);
    overlay.destroy();
    expect((await drawn({ basis: 'self-id' })).source).toEqual([]);
  });

  it('an essay shows its whole draft under where it came from, out of the page text, and a long one scrolls by keyboard', async () => {
    const draft = `First line of the draft.\n\n${'And more of it. '.repeat(200)}`;
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('draft') ? 900 : 0;
    });
    const got = await drawn({ essay: true, long: true }, draft);
    expect(got.source).toEqual([['src', TEXTS.essaySource, ''], ['src draft', draft, '']]);
    expect(got.lines[1]).toEqual([draft, '']);
    expect(got.stops).toEqual([[null, undefined], ['-1', 'draft:a']]);
  });
});

/** Several fields, each its own element, on an engine the test changes under the overlay's feet. */
async function fields(html: string, list: Partial<Entry>[], more: Record<string, unknown> = {}) {
  document.body.innerHTML = html;
  // The body holds every field: each one is hit at its own place.
  Object.assign(document, { elementsFromPoint: () => [document.body] });
  const entries = list.map((e, i) => ({ id: 'abc'[i], label: `Q${'abc'[i]}`, required: true, state: 'ai', long: false, ...e }) as Entry);
  const words: Record<string, string> = { a: 'one', b: 'two', c: 'three' };
  const engine = {
    entries: () => entries.map((e) => ({ ...e })),
    clearable: () => true,
    words: (id: string) => words[id],
    check: vi.fn((id: string) => ((entries.find((e) => e.id === id)!.state = 'checked'), true)),
    clear: vi.fn(async (id: string) => void (entries.find((e) => e.id === id)!.state = 'cleared')),
    putBack: vi.fn(),
    blur: vi.fn(),
    next: (after?: string) => entries.find((e) => e.id !== after)?.id,
    ...more,
  };
  const { createOverlay } = await import('./overlay');
  overlay = createOverlay(engine as never);
  overlay.draw('done');
  await frame();
  return { entries, words, engine };
}
const frame = () => new Promise((done) => requestAnimationFrame(done));
const named = (name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
/** The cursor: in our root by its key, else the page's element by name. */
const at = () => (root.activeElement as HTMLElement | null)?.dataset['k'] ?? (document.activeElement as HTMLElement).getAttribute('name') ?? document.activeElement!.localName;
const said = () => root.querySelector('.say')!.textContent;
const TEXT = '<input data-jh-f="a" name="a">';

describe('the check and the cross on a tag', () => {
  const tagButtons = () => [...root.querySelectorAll<HTMLButtonElement>('.tag .act')].map((b) => [b.getAttribute('aria-label'), b.title, b.dataset['k']]);

  it('are named for their question; a value in doubt and a stuck one have no cross, and an essay is read first', async () => {
    await fields(`${TEXT}<input data-jh-f="b"><input data-jh-f="c">`, [{}, {}, { state: 'stuck', unchecked: true, essay: true }], { clearable: (id: string) => id !== 'b' });
    expect(tagButtons()).toEqual([
      ['Looks right: Qa', 'Looks right', 'tag-ok:a'],
      ['Clear: Qa', 'Clear', 'tag-clear:a'],
      ['Looks right: Qb', 'Looks right', 'tag-ok:b'],
      ['Read it: Qc', 'Read it', 'tag-ok:c'],
    ]);
  });

  it('the check approves the words drawn, and the cursor stays on the tag', async () => {
    const { engine, words } = await fields(TEXT, [{}]);
    // Changed since the tag was drawn: what was drawn is what is approved, or nothing.
    words['a'] = 'swapped';
    named('Looks right: Qa').focus();
    named('Looks right: Qa').click();
    await frame();
    expect(engine.check).toHaveBeenCalledWith('a', 'one');
    expect(at()).toBe('box:a');
    expect(root.querySelector('.tag')!.getAttribute('aria-label')).toBe(`${TEXTS.tagChecked}: Qa`);
    expect(root.querySelector('.strip, .shield')).toBeNull();
  });

  it('words the page changed since are drawn again, and those are what the check approves', async () => {
    const { engine, words } = await fields(TEXT, [{}]);
    words['a'] = '1.0';
    overlay.draw();
    await frame();
    named('Looks right: Qa').click();
    expect(engine.check).toHaveBeenCalledWith('a', '1.0');
  });

  it('words changed under the press open the strip and put the cursor on it', async () => {
    await fields(TEXT, [{}], { check: () => false });
    named('Looks right: Qa').focus();
    named('Looks right: Qa').click();
    await frame();
    expect(at()).toBe('strip:a');
  });

  it('the cross clears, and the cursor stays on the tag, which says so', async () => {
    const { engine } = await fields(TEXT, [{}]);
    named('Clear: Qa').focus();
    named('Clear: Qa').click();
    await frame();
    expect(engine.clear).toHaveBeenCalledWith('a');
    expect(at()).toBe('box:a');
    expect(root.querySelector('.tag')!.textContent).toBe(TEXTS.tagCleared);
  });

  it('by mouse leaves a shield where the tag was, so that a second click lands on it', async () => {
    await fields(TEXT, [{}]);
    named('Clear: Qa').dispatchEvent(new MouseEvent('click', { detail: 1 }));
    expect(root.querySelectorAll('.shield')).toHaveLength(1);
  });

  it('Read it opens the strip with the draft and approves nothing', async () => {
    const { engine } = await fields(TEXT, [{ essay: true }]);
    named('Read it: Qa').dispatchEvent(new MouseEvent('click', { detail: 1 }));
    await frame();
    expect(root.querySelector<HTMLElement>('.strip .draft')!.dataset['t']).toBe('one');
    expect([engine.check.mock.calls.length, root.querySelectorAll('.shield').length]).toEqual([0, 0]);
  });

  it('a press that came too soon is said; a covered one is said as covered; the tag itself says neither', async () => {
    const { trusted } = await import('../content/press-guard');
    await fields(TEXT, [{}]);
    vi.mocked(trusted).mockReturnValueOnce(false);
    named('Looks right: Qa').click();
    expect(said()).toBe(TEXTS.tagMoved);
    vi.mocked(trusted).mockImplementationOnce((_e, _p, covered) => (covered!(), false));
    named('Clear: Qa').click();
    expect(said()).toBe(TEXTS.tagCovered);
    root.querySelector('.say')!.textContent = '';
    vi.mocked(trusted).mockReturnValueOnce(false);
    named(`${TEXTS.tagAi}: Qa`).click();
    expect(said()).toBe('');
  });

  it('a Clear being carried out says Clearing, a write says Writing', async () => {
    await fields(`${TEXT}<input data-jh-f="b">`, [{ state: 'writing', taking: true }, { state: 'writing' }]);
    expect([...root.querySelectorAll('.tag')].map((t) => t.textContent)).toEqual([TEXTS.takingOut, TEXTS.starting]);
  });

  it('after the strip\'s Clear the cursor waits on the strip, not on Put back', async () => {
    await fields(TEXT, [{}]);
    overlay.open('a');
    root.querySelector<HTMLButtonElement>('.strip [data-k="clear:a"]')!.focus();
    root.querySelector<HTMLButtonElement>('.strip [data-k="clear:a"]')!.click();
    await frame();
    expect(at()).toBe('strip:a');
  });
});

describe('where the app leaves the cursor', () => {
  const radios = '<input type="radio" name="r" data-jh-f="a"><input type="radio" name="r" data-jh-f="a">';

  it.each([
    // An Enter in the page's text box would send the form.
    ['a one-line text box to check: its open strip', TEXT, {}, 'strip:a'],
    ['a one-line text box left for the user: itself', TEXT, { state: 'left' }, 'a'],
    ['a one-line text box filled from their details: itself', TEXT, { state: 'yours' }, 'a'],
    ['a text area: its open strip', '<textarea name="a" data-jh-f="a"></textarea>', {}, 'strip:a'],
    ['a select: its open strip', '<select name="a" data-jh-f="a"></select>', {}, 'strip:a'],
    ['a choice left for the user: its tag', radios, { state: 'left' }, 'box:a'],
    ['a choice with no tag: nowhere', radios, { state: 'left', required: false }, 'body'],
    ['a text area with no tag: itself', '<textarea name="a" data-jh-f="a"></textarea>', { state: 'left', required: false }, 'a'],
  ] as const)('%s', async (_name, html, entry, want) => {
    await fields(html, [entry]);
    overlay.open('a');
    expect(at()).toBe(want);
  });

  it('a question that left the page hands it to the next one\'s tag, never to its option', async () => {
    const { entries } = await fields(`${TEXT}<input type="radio" name="r" data-jh-f="b">`, [{}, { state: 'left' }]);
    named(`${TEXTS.tagAi}: Qa`).focus();
    entries.shift();
    document.querySelector('[data-jh-f="a"]')!.remove();
    overlay.draw();
    await frame();
    expect(at()).toBe('box:b');
  });

  it('a question whose element goes a draw before its entry hands the cursor on too', async () => {
    const { entries } = await fields(`${TEXT}<select name="b" data-jh-f="b"></select>`, [{}, {}]);
    named('Looks right: Qa').focus();
    document.querySelector('[data-jh-f="a"]')!.remove();
    overlay.draw();
    await frame();
    entries.shift();
    overlay.draw();
    await frame();
    expect(at()).toBe('box:b');
  });

  it('a draw that was waiting when the app went to a field draws nothing after the overlay is gone', async () => {
    await fields(TEXT, [{}]);
    overlay.draw();
    overlay.open('a');
    overlay.destroy();
    await frame();
    expect(document.querySelector('[data-jh-tags]')).toBeNull();
  });

  it.each([TEXT, '<textarea name="a" data-jh-f="a"></textarea>'])('after the last check from a strip: the tag just checked, not its field (%s)', async (html) => {
    await fields(html, [{}]);
    overlay.open('a');
    root.querySelector<HTMLButtonElement>('.strip [data-k="ok:a"]')!.click();
    await frame();
    expect(at()).toBe('box:a');
  });
});

describe('an open strip', () => {
  it('follows the draft when the page changes it, with no check on the tag to redraw it', async () => {
    const { words } = await fields(TEXT, [{ state: 'checked', essay: true }]);
    overlay.open('a');
    words['a'] = 'rewritten';
    overlay.draw();
    await frame();
    expect(root.querySelector<HTMLElement>('.strip .draft')!.dataset['t']).toBe('rewritten');
  });

  it('Tab walks the tag, then a source and a draft that both scroll, then the buttons, and Shift+Tab back', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('src') ? 900 : 0;
    });
    // jsdom cannot make a trusted key: the listener itself is handed one.
    const listen = vi.spyOn(globalThis, 'addEventListener');
    await fields(TEXT, [{ essay: true }]);
    overlay.open('a');
    const key = listen.mock.calls.find(([type]) => type === 'keydown')![1] as (e: unknown) => void;
    const step = (shiftKey: boolean) => (key({ isTrusted: true, key: 'Tab', shiftKey, preventDefault: () => undefined }), at());
    const stops = ['tag:a', 'tag-ok:a', 'tag-clear:a', 'src:a', 'draft:a', 'ok:a', 'clear:a'];
    named(`${TEXTS.tagAi}: Qa`).focus();
    expect([at(), ...stops.slice(1).map(() => step(false))]).toEqual(stops);
    expect(stops.slice(1).map(() => step(true))).toEqual(stops.slice(0, -1).reverse());
  });
});

const rectOf = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

describe('where the app goes and the page is not ready', () => {
  it('a field not yet in the window: the strip takes the cursor once it is drawn, and our scroll does not glide', async () => {
    let top = 2000;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => rectOf(10, top, 100, 30));
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await fields('<select name="a" data-jh-f="a"></select>', [{}]);
    overlay.open('a');
    top = 200;
    overlay.draw();
    await frame();
    expect(at()).toBe('strip:a');
    expect(scrolled).toHaveBeenCalledWith({ block: 'center', behavior: 'instant' });
  });

  it.each([
    ['a text area with a strip', '<textarea name="a" data-jh-f="a"></textarea>', {}],
    ['a choice with no tag', '<input type="radio" name="a" data-jh-f="a">', { state: 'left', required: false }],
  ] as const)('the blur the app causes on %s is ours', async (_name, html, entry) => {
    const { inOurs } = await import('../content/submit-guard');
    await fields(html, [entry]);
    const seen: boolean[] = [];
    document.querySelector('[name=a]')!.addEventListener('blur', () => seen.push(inOurs()));
    overlay.open('a');
    expect(seen).toEqual([true]);
  });

  it('a custom dropdown is no text box: the cursor waits on its strip', async () => {
    await fields('<input role="combobox" name="a" data-jh-f="a">', [{}]);
    overlay.open('a');
    expect(at()).toBe('strip:a');
  });

  it('the focus on the next question, when its own has gone, is ours', async () => {
    const { inOurs } = await import('../content/submit-guard');
    const { entries } = await fields(`${TEXT}<input name="b" data-jh-f="b">`, [{}, { state: 'left' }]);
    const seen: boolean[] = [];
    document.querySelector('[name=b]')!.addEventListener('focus', () => seen.push(inOurs()));
    named(`${TEXTS.tagAi}: Qa`).focus();
    entries.shift();
    document.querySelector('[data-jh-f="a"]')!.remove();
    overlay.draw();
    await frame();
    expect(seen).toEqual([true]);
  });
});

describe('the tags as they stand', () => {
  it('the focus ring of a button inside the pill has the colour of its words, which show in the dark', async () => {
    await fields(TEXT, [{}]);
    expect(css).toMatch(/\.tag:not\(\.tight\):has\(\.act\)>button:focus-visible\{[^}]*outline-color:currentColor/);
  });

  it('no tag lies on another, the icon alone included', async () => {
    // Under the first field its tag; over the second field, that same place; under it, the send button.
    const tops: Record<string, number> = { a: 100, b: 170 };
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tag') ? 180 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tag') ? 28 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.localName === 'button' ? rectOf(10, 210, 780, 40) : rectOf(10, tops[this.getAttribute('name') ?? ''] ?? 0, 780, 30);
    });
    await fields(`${TEXT}<input data-jh-f="b" name="b"><button>Send</button>`, [{}, {}]);
    const [a, b] = [...root.querySelectorAll<HTMLElement>('.tag')].map((t) => rectOf(parseFloat(t.style.left), parseFloat(t.style.top), t.classList.contains('tight') ? 32 : 180, 28));
    expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, JSON.stringify([a, b])).toBe(false);
  });

  it('two tags that only touch once drawn do not count as lying on each other', async () => {
    // Under the first field 308.4 to 336.4, over the second 335.5 to 363.5: drawn at whole pixels, 308 to 336 and on.
    const at: Record<string, DOMRect> = { a: rectOf(10, 265, 780, 39.4), b: rectOf(10, 367.5, 780, 260) };
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tag') ? 180 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tag') ? 28 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return at[this.getAttribute('name') ?? ''] ?? rectOf(0, 0, 0, 0);
    });
    await fields(`${TEXT}<input data-jh-f="b" name="b">`, [{}, {}]);
    expect([...root.querySelectorAll<HTMLElement>('.tag')].map((t) => t.className)).toEqual(['tag', 'tag']);
  });

  it('one draw reads any number of answers with one search of the page', async () => {
    const { elementsOf } = await import('./write');
    const searches = async (n: number) => {
      const ids = Array.from({ length: n }, (_, i) => `f${i}`);
      await fields(ids.map((id) => `<input data-jh-f="${id}">`).join(''), ids.map((id) => ({ id })), { words: (id: string) => elementsOf(id)[0]!.getAttribute('data-jh-f') });
      const spy = vi.spyOn(Document.prototype, 'querySelectorAll');
      overlay.draw();
      await frame();
      const made = spy.mock.calls.filter(([s]) => s === '[data-jh-f]').length;
      spy.mockRestore();
      overlay.destroy();
      return made;
    };
    expect(await searches(8)).toBe(await searches(1));
  });

  it('a Clear that would do nothing has no cross, also when that comes to be so later', async () => {
    let clearable = true;
    await fields(TEXT, [{}], { clearable: () => clearable });
    expect(named('Clear: Qa')).not.toBeNull();
    // No other word in the field, and no other state: only that it cannot be cleared now.
    clearable = false;
    overlay.draw();
    await frame();
    expect(named('Clear: Qa')).toBeNull();
  });

  it('the check and the cross are no longer watched once they are gone', async () => {
    const { unwatch } = await import('../content/press-guard');
    await fields(TEXT, [{}]);
    const gone = [named('Looks right: Qa'), named('Clear: Qa')];
    gone[0].click();
    await frame();
    const released = vi.mocked(unwatch).mock.calls.map(([el]) => el);
    expect(gone.map((b) => released.includes(b))).toEqual([true, true]);
  });

  it('words changed under the press leave a cursor that is in a field there', async () => {
    await fields(TEXT, [{}], { check: () => false });
    document.querySelector<HTMLElement>('[name=a]')!.focus();
    named('Looks right: Qa').click();
    await frame();
    expect(root.querySelector('.strip')).not.toBeNull();
    expect(at()).toBe('a');
  });

  it('a tag and its open strip are groups named for their question', async () => {
    await fields(TEXT, [{}]);
    overlay.open('a');
    expect([...root.querySelectorAll('.tag, .strip')].map((e) => [e.getAttribute('role'), e.getAttribute('aria-label')])).toEqual([['group', `${TEXTS.tagAi}: Qa`], ['group', 'Qa']]);
  });

  it('Space is kept from scrolling the page on a tag or a strip, and left to a button', async () => {
    const listen = vi.spyOn(globalThis, 'addEventListener');
    await fields(TEXT, [{}]);
    overlay.open('a');
    const key = listen.mock.calls.find(([type]) => type === 'keydown')![1] as (e: unknown) => void;
    const kept = (el: HTMLElement) => {
      el.focus();
      const preventDefault = vi.fn();
      key({ isTrusted: true, key: ' ', preventDefault });
      return preventDefault.mock.calls.length;
    };
    expect([root.querySelector<HTMLElement>('.tag')!, root.querySelector<HTMLElement>('.strip')!, named('Looks right: Qa')].map(kept)).toEqual([1, 1, 0]);
  });
});

describe('a tag with nowhere to stand', () => {
  // On the screen: a, b, c, then a button; in the page a, c, b. a's tag stands under a, c's over c: none is left for b's.
  const tops: Record<string, number> = { a: 420, b: 486, c: 552 };
  async function packed(state: 'ai' | 'left') {
    const off = (e: Element) => !!e.closest('.off');
    const sized = (side: 'offsetWidth' | 'offsetHeight', tag: number, strip: number) =>
      vi.spyOn(HTMLElement.prototype, side, 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('tag') ? tag : this.classList.contains('strip') ? strip : 0;
      });
    sized('offsetWidth', 170, 0);
    sized('offsetHeight', 28, 120);
    // The strip shows all it has: nothing of it is scrolled out.
    for (const [side, other] of [['clientHeight', 600], ['scrollHeight', 0]] as const)
      vi.spyOn(Element.prototype, side, 'get').mockImplementation(function (this: Element) {
        return this.classList.contains('strip') ? 120 : other;
      });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const el = this as HTMLElement;
      // As a browser does: what is not drawn measures nothing, and takes no cursor.
      if (el.classList.contains('tag')) return off(el) ? rectOf(0, 0, 0, 0) : rectOf(parseFloat(el.style.left), parseFloat(el.style.top), 170, 28);
      const name = el.getAttribute('name') ?? '';
      return name in tops ? rectOf(640, tops[name], 150, 30) : el.localName === 'button' ? rectOf(640, 584, 150, 14) : rectOf(0, 0, 0, 0);
    });
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, o) {
      if (!off(this)) focus.call(this, o);
    });
    // The third field, `c` to the engine, is named `b`: the middle one on the screen.
    await fields('<input type="radio" name="a" data-jh-f="a"><input type="radio" name="c" data-jh-f="b"><input type="radio" name="b" data-jh-f="c"><button>Send</button>', [{}, {}, { state }], {
      words: () => 'x',
    });
    return root.querySelector<HTMLElement>('.tag[data-k="box:c"]')!;
  }

  it('is not drawn; its strip stands off its field and is all that Tab finds', async () => {
    const listen = vi.spyOn(globalThis, 'addEventListener');
    expect((await packed('ai')).classList).toContain('off');
    overlay.open('c');
    expect(at()).toBe('strip:c');
    const top = parseFloat(root.querySelector<HTMLElement>('.strip')!.style.top);
    expect(top >= tops['b'] + 30 || top + 120 <= tops['b'], `strip at ${top}`).toBe(true);
    const key = listen.mock.calls.filter(([type]) => type === 'keydown').at(-1)![1] as (e: unknown) => void;
    const tab = (shiftKey: boolean) => (key({ isTrusted: true, key: 'Tab', shiftKey, preventDefault: () => undefined }), at());
    // Back from the strip is back to the field, not to a tag that is not there.
    expect([tab(false), tab(true)]).toEqual(['ok:c', 'b']);
  });

  it('a choice left for the user does not keep the cursor on its option', async () => {
    expect((await packed('left')).classList).toContain('off');
    overlay.open('c');
    expect(at()).toBe('body');
  });
});

it('a press of ours ends the wait for a strip that is not drawn yet', async () => {
  let top = 2000;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rectOf(10, this.getAttribute('name') === 'b' ? top : 100, 100, 30);
  });
  await fields(`${TEXT}<select name="b" data-jh-f="b"></select>`, [{}, {}]);
  overlay.open('b');
  named('Looks right: Qa').focus();
  named('Looks right: Qa').click();
  await frame();
  top = 200;
  overlay.draw();
  await frame();
  expect(at()).toBe('box:a');
});

it('a tag that shrinks to its icon under the cursor keeps it, on the tag', async () => {
  let words = false;
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('tag') ? 170 : 0;
  });
  // Words come to stand all over the window: no free place is left.
  Range.prototype.getClientRects = () => (words ? [rectOf(0, 0, 800, 600)] : []) as unknown as DOMRectList;
  await fields(`<p>Apply</p>${TEXT}`, [{}]);
  // As a browser does: a button that is not drawn lets the cursor go.
  named('Looks right: Qa').focus();
  words = true;
  const toggle = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, o) {
    if (!this.matches('.tight .act')) toggle.call(this, o);
  });
  overlay.draw();
  await frame();
  expect(root.querySelector('.tag')!.classList).toContain('tight');
  expect(at()).toBe('box:a');
});

it.each([
  ['Space', { key: ' ' }, 849, 1],
  ['Space', { key: ' ' }, 400, 0],
  ['Space back up', { key: ' ', shiftKey: true }, 0, 1],
  ['ArrowDown', { key: 'ArrowDown' }, 849, 1],
  ['ArrowUp', { key: 'ArrowUp' }, 849, 0],
  ['ArrowUp', { key: 'ArrowUp' }, 0, 1],
] as const)('%s on a long draft (%#): the page is not scrolled on from its end', async (_name, press, scrolled, kept) => {
  for (const [side, size] of [['scrollHeight', 900], ['clientHeight', 50]] as const)
    vi.spyOn(Element.prototype, side, 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('draft') ? size : 600;
    });
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockReturnValue(scrolled);
  const listen = vi.spyOn(globalThis, 'addEventListener');
  await fields(TEXT, [{ essay: true }]);
  overlay.open('a');
  root.querySelector<HTMLElement>('.draft')!.focus();
  expect(at()).toBe('draft:a');
  const key = listen.mock.calls.filter(([type]) => type === 'keydown').at(-1)![1] as (e: unknown) => void;
  const preventDefault = vi.fn();
  key({ isTrusted: true, shiftKey: false, ...press, preventDefault });
  expect(preventDefault.mock.calls.length).toBe(kept);
});

describe('a tag that scrolls away under the cursor', () => {
  let top: number;
  const scroll = async (to: number) => {
    top = to;
    overlay.draw();
    await frame();
  };
  async function on(name: string, html = TEXT) {
    top = 100;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => rectOf(10, top, 100, 30));
    const listen = vi.spyOn(globalThis, 'addEventListener');
    await fields(html, [{}]);
    (name ? named(name) : root.querySelector<HTMLElement>('.tag')!).focus();
    await scroll(2000);
    // What a person does: jsdom cannot make a trusted event, so the listener itself is handed one.
    return (type: string, more: object) => (listen.mock.calls.find(([t]) => t === type)![1] as (e: unknown) => void)({ type, isTrusted: true, preventDefault: () => undefined, ...more });
  }

  // Never back on a button that acts: a Space meant to scroll the page would approve the answer.
  it.each(['Looks right: Qa', ''])('the cursor is on nothing of the page, and comes back to the tag as a whole (from "%s")', async (name) => {
    await on(name);
    expect(at()).toBe('body');
    await scroll(2100);
    await scroll(100);
    expect(at()).toBe('box:a');
  });

  it('a cursor the person put in a field meanwhile is not taken from them', async () => {
    const person = await on('Looks right: Qa');
    const field = document.querySelector<HTMLElement>('[name=a]')!;
    field.focus();
    person('focusin', { composedPath: () => [field] });
    await scroll(100);
    expect(at()).toBe('a');
  });

  it('their Tab goes on from the question, which is not scrolled to, and an Enter right after it is held', async () => {
    const person = await on('Looks right: Qa');
    const { keepEnter } = await import('../content/submit-guard');
    delete (globalThis as { jhEnter?: unknown }).jhEnter;
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const preventDefault = vi.fn();
    // Another program's or the browser's own keys: no Tab of theirs on the page.
    for (const held of ['ctrlKey', 'altKey', 'metaKey']) person('keydown', { key: 'Tab', [held]: true });
    expect([at(), focus.mock.calls.length]).toEqual(['body', 0]);
    person('keydown', { key: 'Tab', preventDefault });
    expect([at(), focus.mock.calls, preventDefault.mock.calls.length]).toEqual(['a', [[{ preventScroll: true }]], 0]);
    const enter = vi.fn();
    keepEnter({ isTrusted: true, type: 'keydown', key: 'Enter', preventDefault: enter, stopImmediatePropagation: () => undefined });
    expect(enter).toHaveBeenCalled();
    await scroll(100);
    expect(at()).toBe('a');
  });

  it('the wait ends when the person is in an embedded frame', async () => {
    await on('Looks right: Qa', `${TEXT}<iframe name="frame"></iframe>`);
    // Chrome raises no focusin here for a click into a frame, so none is raised: the document only says where they are.
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.querySelector('iframe'));
    await scroll(2100);
    await scroll(100);
    expect(at()).toBe('frame');
  });

  it('nothing is taken while the window has no focus (find bar, devtools), and the wait is still there after', async () => {
    await on('Looks right: Qa');
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await scroll(100);
    expect(at()).toBe('body');
    focused.mockReturnValue(true);
    await scroll(100);
    expect(at()).toBe('box:a');
  });

  it('their Tab onto a field of a page that submits on focus sends nothing', async () => {
    const person = await on('Looks right: Qa', `<form>${TEXT}</form>`);
    const sent: boolean[] = [];
    const form = document.querySelector('form')!;
    document.querySelector('[name=a]')!.addEventListener('focus', () => {
      const e = new Event('submit', { bubbles: true, cancelable: true });
      sent.push(form.dispatchEvent(e));
    });
    person('keydown', { key: 'Tab' });
    expect(sent).toEqual([false]);
  });
});
