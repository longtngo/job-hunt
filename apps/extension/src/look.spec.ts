import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseLook, relativeLuminance } from './content/look';

describe('parseLook', () => {
  it('keeps the three looks and reads everything else as page', () => {
    expect(parseLook('light')).toBe('light');
    expect(parseLook('dark')).toBe('dark');
    expect(parseLook('page')).toBe('page');
    for (const bad of ['x', '', 'LIGHT', ' dark', undefined, null, 1, {}, ['dark']]) expect(parseLook(bad)).toBe('page');
  });
});

describe('relativeLuminance', () => {
  it('white is 1, black is 0, and the dark/light threshold 0.179 falls between the fixtures', () => {
    expect(relativeLuminance(255, 255, 255)).toBeCloseTo(1, 5);
    expect(relativeLuminance(0, 0, 0)).toBe(0);
    expect(relativeLuminance(17, 22, 31)).toBeLessThan(0.179);
    expect(relativeLuminance(247, 247, 247)).toBeGreaterThan(0.179);
  });
});

// stopLook is the hidden-site switch: a `state` reply landing after it must start no observer, and a running look
// must stop watching. The real-Chrome arms cannot order those two on demand.
describe('setLook after stopLook', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubDom() {
    const disconnect = vi.fn();
    const observed: unknown[] = [];
    vi.stubGlobal('MutationObserver', class { constructor() { observed.push(this); } observe = vi.fn(); disconnect = disconnect; });
    const mq = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('matchMedia', () => mq);
    vi.stubGlobal('CSSMediaRule', class {});
    vi.stubGlobal('getComputedStyle', () => ({ backgroundColor: 'rgba(0, 0, 0, 0)', colorScheme: 'normal' }));
    vi.stubGlobal('OffscreenCanvas', class {
      getContext = () => ({ clearRect: vi.fn(), fillRect: vi.fn(), getImageData: () => ({ data: [0, 0, 0, 0] }) });
    });
    vi.stubGlobal('document', { documentElement: {}, body: null, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    return { observed, disconnect, mq };
  }

  it('starts no observer or listener once stopped', async () => {
    const { observed, mq } = stubDom();
    vi.resetModules();
    const { setLook, stopLook } = await import('./content/look');
    stopLook();
    setLook('page');
    expect(observed, 'setLook built an observer after stopLook').toHaveLength(0);
    expect(mq.addEventListener, 'setLook listened after stopLook').not.toHaveBeenCalled();
  });

  it('watches only while the look is page, and stopLook ends it', async () => {
    const { observed, disconnect, mq } = stubDom();
    vi.resetModules();
    const { setLook, stopLook } = await import('./content/look');
    setLook('page');
    expect(observed).toHaveLength(1);
    setLook('dark');
    expect(disconnect, 'an explicit look kept watching the page').toHaveBeenCalledTimes(1);
    expect(mq.removeEventListener).toHaveBeenCalledTimes(1);
    setLook('page');
    stopLook();
    expect(disconnect, 'stopLook left the observer running').toHaveBeenCalledTimes(2);
  });
});

// The resolve/apply path under stubs: what a browser cannot count (writes) or make unparseable on demand.
describe('apply path', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(bg: () => string) {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal('MutationObserver', class { constructor(cb: () => void) { callbacks.push(cb); } observe = vi.fn(); disconnect = vi.fn(); });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    class Rule {
      writes: string[] = [];
      media: { mediaText: string };
      constructor(public conditionText: string) {
        const writes = this.writes;
        this.media = { set mediaText(v: string) { writes.push(v); } } as { mediaText: string };
      }
    }
    const make = (c: string): Rule => new Rule(c);
    vi.stubGlobal('CSSMediaRule', Rule);
    vi.stubGlobal('getComputedStyle', () => ({ backgroundColor: bg(), colorScheme: 'normal' }));
    // A canvas whose fillStyle ignores what it cannot parse, like the real one: only rgb() and transparent take.
    vi.stubGlobal('OffscreenCanvas', class {
      getContext = () => {
        let fill = '#000000';
        return {
          clearRect: vi.fn(), fillRect: vi.fn(),
          set fillStyle(v: string) { if (v.startsWith('rgb') || v === 'transparent') fill = v; },
          getImageData: () => ({ data: fill === 'transparent' ? [0, 0, 0, 0] : fill === '#000000' ? [0, 0, 0, 255] : [255, 255, 255, 255] }),
        };
      };
    });
    vi.stubGlobal('document', { documentElement: {}, body: {}, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    return { callbacks, make };
  }

  it('an attribute change that leaves the look as it was writes no media rule', async () => {
    const { callbacks, make } = setup(() => 'rgb(255, 255, 255)');
    vi.resetModules();
    const { registerSheet, setLook } = await import('./content/look');
    const rule = make('(prefers-color-scheme:dark)');
    registerSheet({ cssRules: [rule] } as unknown as CSSStyleSheet);
    setLook('page');
    const first = rule.writes.length;
    expect(first, 'the first resolve wrote nothing').toBeGreaterThan(0);
    callbacks[0]?.();
    callbacks[0]?.();
    expect(rule.writes, 'an unchanged look rewrote the rule').toHaveLength(first);
  });

  it('only a prefers-color-scheme media rule is flipped', async () => {
    const { make } = setup(() => 'rgb(255, 255, 255)');
    vi.resetModules();
    const { registerSheet, setLook } = await import('./content/look');
    const other = make('(min-width:1px)');
    const scheme = make('(prefers-color-scheme:dark)');
    registerSheet({ cssRules: [other, scheme] } as unknown as CSSStyleSheet);
    setLook('dark');
    expect(other.writes, 'an unrelated media rule was flipped').toHaveLength(0);
    expect(scheme.writes).toEqual(['all']);
  });

  it('an unparseable background reads as light, not as the canvas default black', async () => {
    const { make } = setup(() => 'oklch(not a colour)');
    vi.resetModules();
    const { registerSheet, setLook } = await import('./content/look');
    const rule = make('(prefers-color-scheme:dark)');
    registerSheet({ cssRules: [rule] } as unknown as CSSStyleSheet);
    setLook('page');
    expect(rule.writes.at(-1)).toBe('not all');
  });
});
