// @vitest-environment jsdom
// What a tag and its strip say for a saved answer. Layout, focus and presses are in test/fill-overlay*.chrome.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEXTS } from '../texts';
import type { Entry } from './engine';

vi.mock('../content/look', () => ({ parseLook: () => 'page', registerSheet: vi.fn(), setLook: vi.fn() }));
vi.mock('../content/press-guard', () => ({ keepFromPage: vi.fn(), raise: vi.fn(), SETTLE_MS: 700, trusted: vi.fn(() => true), unwatch: vi.fn(), watch: vi.fn() }));

let root: ShadowRoot;
let overlay: ReturnType<typeof import('./overlay').createOverlay>;

beforeEach(() => {
  vi.stubGlobal('CSSStyleSheet', class { replaceSync() { /* jsdom has no constructable sheets */ } });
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
async function drawn(more: Partial<Entry>) {
  document.body.innerHTML = '<input data-jh-f="a">';
  const entry: Entry = { id: 'a', label: 'Felony?', required: true, state: 'ai', long: false, ...more };
  const { createOverlay } = await import('./overlay');
  overlay = createOverlay({ entries: () => [entry], clearable: () => false, words: () => 'No' } as never);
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
