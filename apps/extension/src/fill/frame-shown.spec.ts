import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameShown } from './frame-shown';

const EDGES = {
  borderLeftWidth: '0px', borderTopWidth: '0px', borderRightWidth: '0px', borderBottomWidth: '0px',
  paddingLeft: '0px', paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px',
};
const PLAIN = {
  opacity: '1', visibility: 'visible', maskImage: 'none', clipPath: 'none', clip: 'auto', mixBlendMode: 'normal', filter: 'none',
  transform: 'none', rotate: 'none', scale: 'none', offsetPath: 'none', '-webkit-mask-box-image-source': 'none', ...EDGES,
};
type Style = Partial<typeof PLAIN>;
type Rect = { left: number; top: number; width: number; height: number };
const rect = (r: Rect) => ({ ...r, right: r.left + r.width, bottom: r.top + r.height });
const AT = { left: 100, top: 100, width: 600, height: 400 };

/** An iframe in a div in a body. `source` is what answered the nonce; `seen`: what the browser says shows of it. */
function page(o: {
  frame?: Style; box?: Style; at?: Partial<Rect>; seen?: Partial<Rect>; layout?: { width?: number; height?: number }; draws?: false; lookThrows?: true; top?: 'other'; host?: boolean; svg?: true; body?: Style; namedParent?: true; zoom?: number | 'unknown'; answered?: 'no' | 'late' | 'stranger';
} = {}) {
  const source = {};
  const order: string[] = [];
  const scrolled: Array<[string, number, number]> = [];
  const make = (name: string, style: Style, parentElement: unknown) => ({
    name, style: { ...PLAIN, ...style, getPropertyValue(n: string) { return (this as unknown as Record<string, string>)[n]; } }, parentElement, real: parentElement, scrollLeft: 3, scrollTop: name === 'body' ? 40 : 0,
    scrollTo(to: { left: number; top: number }) { scrolled.push([name, to.left, to.top]); order.push('back'); },
  });
  const body = make('body', o.body ?? {}, null);
  const box = Object.assign(make('box', o.box ?? {}, body), { namespaceURI: o.svg ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml' });
  // A form answers `parentElement` with its field of that name; the browser's own getter gives the parent.
  if (o.namedParent) box.parentElement = null;
  vi.stubGlobal('Node', class {
    get parentElement() { return (this as unknown as { real: unknown }).real; }
  });
  const at = { ...AT, ...o.at };
  // The layout size: the size on screen, unless a transform scales it.
  const frame = Object.assign(make('frame', o.frame ?? {}, box), {
    offsetWidth: o.layout?.width ?? at.width, offsetHeight: o.layout?.height ?? at.height,
    currentCSSZoom: o.zoom === 'unknown' ? undefined : (o.zoom ?? 1), contentWindow: source, scrollIntoView: vi.fn(() => order.push('scroll')),
  });
  const seen = new Map<string, unknown>();
  if (o.answered === 'late') setTimeout(() => seen.set('n', source), 200);
  else if (o.answered !== 'no') seen.set('n', o.answered === 'stranger' ? {} : source);
  const elementFromPoint = vi.fn(() => { order.push('hit'); return o.top === 'other' ? box : frame; });
  const observers = { live: 0 };
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly done: (e: unknown[]) => void) { observers.live++; }
    observe(target: unknown) {
      order.push('observe');
      if (o.lookThrows) throw new Error('observe');
      if (o.draws !== false) setTimeout(() => this.done([{ target, boundingClientRect: rect(at), intersectionRect: rect({ ...at, ...o.seen }) }]), 1);
    }
    disconnect() { observers.live--; }
  });
  vi.stubGlobal('jhFrames', seen);
  vi.stubGlobal('document', { querySelectorAll: () => [frame], elementFromPoint });
  vi.stubGlobal('getComputedStyle', (e: { style: Style }) => e.style);
  vi.stubGlobal('chrome', { dom: { openOrClosedShadowRoot: (e: unknown) => (o.host && e === box ? {} : null) } });
  return { frame, scrolled, elementFromPoint, order, observers };
}
const sides = (prefix: 'border' | 'padding', px: number) => Object.fromEntries(['Left', 'Top', 'Right', 'Bottom'].map((s) => [prefix === 'border' ? `border${s}Width` : `padding${s}`, `${px}px`]));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('frameShown', () => {
  it('a plain frame is seen, hit-tested at its centre, and every scroller is put back', async () => {
    const p = page();
    expect(await frameShown('n')).toBe(true);
    expect(p.frame.scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'center', behavior: 'instant' });
    expect(p.elementFromPoint).toHaveBeenCalledWith(400, 300);
    expect(p.scrolled).toEqual([['frame', 3, 0], ['box', 3, 0], ['body', 3, 40]]);
  });

  it('the smallest frame that counts', async () => {
    page({ at: { width: 200, height: 100 } });
    expect(await frameShown('n')).toBe(true);
  });

  it('is hit-tested in the middle of the part that shows', async () => {
    const p = page({ seen: { left: 300, top: 200, width: 250, height: 150 } });
    expect(await frameShown('n')).toBe(true);
    expect(p.elementFromPoint).toHaveBeenCalledWith(425, 275);
  });

  it('looks after it scrolled and before it puts back, and lets the observer go', async () => {
    const p = page();
    await frameShown('n');
    expect(p.order).toEqual(['scroll', 'observe', 'hit', 'back', 'back', 'back']);
    expect(p.observers.live).toBe(0);
  });

  it('a border and padding that leave enough of the content', async () => {
    page({ at: { width: 260, height: 160 }, frame: { ...sides('border', 20), ...sides('padding', 10) } });
    expect(await frameShown('n')).toBe(true);
  });

  it.each([
    ['twice the size', { at: { width: 400, height: 200 }, layout: { width: 200, height: 100 } }],
    ['half the size', { layout: { width: 1200, height: 800 } }],
    ['three times the size', { at: { width: 900, height: 600 }, layout: { width: 300, height: 200 } }],
    ['twice the size, the content of its own pixels enough inside a border', { at: { width: 440, height: 240 }, layout: { width: 220, height: 120 }, frame: sides('border', 10) }],
  ])('seen when scaled: %s', async (_name, o) => {
    page(o);
    expect(await frameShown('n')).toBe(true);
  });

  it('moved and sized by its styles is seen', async () => {
    page({ box: { transform: 'matrix(0.8, 0, 0, 0.8, 40, 30)', scale: '0.8 1.25' } });
    expect(await frameShown('n')).toBe(true);
  });

  it.each([
    ['not rotated at all', { box: { rotate: '0deg' } }],
    ['zoomed to half', { zoom: 0.5 }],
  ])('seen: %s', async (_name, o) => {
    page(o);
    expect(await frameShown('n')).toBe(true);
  });

  it.each([
    ['slanted down', { transform: 'matrix(1, 0.0001, 0, 1, 0, 0)' }],
    ['slanted up', { transform: 'matrix(1, -0.0001, 0, 1, 0, 0)' }],
    ['slanted right', { transform: 'matrix(1, 0, 0.0001, 1, 0, 0)' }],
    ['slanted left', { transform: 'matrix(1, 0, -0.0001, 1, 0, 0)' }],
    ['mirrored across', { transform: 'matrix(-1, 0, 0, 1, 0, 0)' }],
    ['mirrored down', { transform: 'matrix(1, 0, 0, -1, 0, 0)' }],
    ['in 3D', { transform: 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)' }],
    ['rotated', { rotate: '180deg' }],
    ['scaled negatively', { scale: '-1 1' }],
    ['on a path', { offsetPath: 'path("M 0 0 L 100 100")' }],
  ])('not seen, itself or in a box: %s', async (_name, style) => {
    page({ frame: style });
    expect(await frameShown('n')).toBe(false);
    page({ box: style });
    expect(await frameShown('n')).toBe(false);
  });

  // Twice the size: 440x240 on screen is 220x120 of its own, so a 21px edge leaves 199 or 99.
  const twice = { at: { width: 440, height: 240 }, layout: { width: 220, height: 120 } };
  it.each([
    ['below half', { layout: { width: 1225 } }],
    ['below half in height', { layout: { height: 816 } }],
    ['above three times', { at: { width: 903 }, layout: { width: 300 } }],
    ['above three times in height', { at: { height: 603 }, layout: { height: 200 } }],
    ['no layout size', { layout: { width: 0 } }],
    ['narrow in its own pixels', { at: { width: 398 }, layout: { width: 199 } }],
    ['low in its own pixels', { at: { height: 198 }, layout: { height: 99 } }],
    ['left border at its scale', { ...twice, frame: { borderLeftWidth: '21px' } }],
    ['right border at its scale', { ...twice, frame: { borderRightWidth: '21px' } }],
    ['top border at its scale', { ...twice, frame: { borderTopWidth: '21px' } }],
    ['bottom border at its scale', { ...twice, frame: { borderBottomWidth: '21px' } }],
    ['width and height each at its own scale', { at: { width: 440 }, layout: { width: 220 }, frame: { borderLeftWidth: '21px' } }],
    ['height at its own scale', { at: { height: 240 }, layout: { height: 120 }, frame: { borderTopWidth: '21px' } }],
  ])('not seen when scaled: %s', async (_name, o) => {
    page(o);
    expect(await frameShown('n')).toBe(false);
  });

  it('a tab that draws nothing is given 1 s, then the page is put back', async () => {
    const p = page({ draws: false });
    vi.useFakeTimers();
    let answer: boolean | undefined;
    void frameShown('n').then((a) => (answer = a));
    await vi.advanceTimersByTimeAsync(999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBe(false);
    expect(p.scrolled).toHaveLength(3);
    expect(p.observers.live).toBe(0);
  });

  it('the page is put back when looking fails', async () => {
    const p = page({ lookThrows: true });
    await expect(frameShown('n')).rejects.toThrow('observe');
    expect(p.scrolled).toHaveLength(3);
  });

  it('a slow answer is waited for', async () => {
    page({ answered: 'late' });
    expect(await frameShown('n')).toBe(true);
  });

  it.each([
    ['masked', { box: { maskImage: 'linear-gradient(black, black)' } }],
    ['clipped by path', { box: { clipPath: 'inset(50%)' } }],
    ['clipped by rect', { frame: { clip: 'rect(0px, 0px, 0px, 0px)' } }],
    ['blended', { box: { mixBlendMode: 'multiply' } }],
    ['filtered', { box: { filter: 'opacity(0)' } }],
    ['transparent', { frame: { opacity: '0' } }],
    ['faded together', { frame: { opacity: '0.3' }, box: { opacity: '0.3' } }],
    ['hidden', { frame: { visibility: 'hidden' } }],
    ['narrow', { seen: { width: 199 } }],
    ['low', { seen: { height: 99 } }],
    ['nothing of it showing', { seen: { left: 0, top: 0, width: 0, height: 0 } }],
    ['all left border', { frame: { borderLeftWidth: '401px' } }],
    ['all top border', { frame: { borderTopWidth: '301px' } }],
    ['all right border', { frame: { borderRightWidth: '401px' } }],
    ['all bottom border', { frame: { borderBottomWidth: '301px' } }],
    ['all left padding', { frame: { paddingLeft: '401px' } }],
    ['all top padding', { frame: { paddingTop: '301px' } }],
    ['all right padding', { frame: { paddingRight: '401px' } }],
    ['all bottom padding', { frame: { paddingBottom: '301px' } }],
    ['border and padding together', { at: { width: 259 }, frame: { ...sides('border', 20), ...sides('padding', 10) } }],
    ['covered', { top: 'other' as const }],
    ['inside a shadow host', { host: true }],
    ['inside an SVG', { svg: true as const }],
    ['masked by a box image', { box: { '-webkit-mask-box-image-source': 'linear-gradient(transparent, transparent)' } }],
    ['zoomed below half', { zoom: 0.49 }],
    ['of a zoom the browser does not say', { zoom: 'unknown' as const }],
    ['never answered', { answered: 'no' as const }],
    ['answered by no iframe of ours', { answered: 'stranger' as const }],
  ])('not seen: %s', async (_name, o) => {
    page(o);
    expect(await frameShown('n')).toBe(false);
  });

  it('a form with a field named parentElement does not hide the faded box above it', async () => {
    page({ body: { opacity: '0.05' }, namedParent: true });
    expect(await frameShown('n')).toBe(false);
  });

  it('not seen with no content script to hold the answers, or another value', async () => {
    page();
    expect(await frameShown('other')).toBe(false);
    vi.stubGlobal('jhFrames', undefined);
    expect(await frameShown('n')).toBe(false);
  });
});
