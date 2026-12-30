// stopPlus is the hidden-site switch and the plus switch going off: it takes down all that startPlus set up, and a
// site shown again starts it anew.
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('startPlus after stopPlus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('watches again', async () => {
    const observers: unknown[] = [];
    vi.stubGlobal('MutationObserver', class { constructor() { observers.push(this); } observe = vi.fn(); disconnect = vi.fn(); });
    vi.stubGlobal('document', { readyState: 'complete', addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelectorAll: () => [] });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('CSSStyleSheet', class { replaceSync = vi.fn(); cssRules = []; });
    vi.resetModules();
    const { startPlus, stopPlus } = await import('./plus');
    stopPlus();
    startPlus(() => true);
    expect(observers, 'startPlus did not start after stopPlus').toHaveLength(1);
  });

  it('tears down what a running startPlus set up: observer, navigation listener, load listeners', async () => {
    const disconnect = vi.fn();
    vi.stubGlobal('MutationObserver', class { observe = vi.fn(); disconnect = disconnect; });
    const docRemove = vi.fn();
    const winRemove = vi.fn();
    const navRemove = vi.fn();
    vi.stubGlobal('navigation', { addEventListener: vi.fn(), removeEventListener: navRemove });
    vi.stubGlobal('document', {
      readyState: 'interactive',
      addEventListener: vi.fn(),
      removeEventListener: docRemove,
      querySelectorAll: () => [],
      createElement: () => ({}),
    });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: winRemove });
    vi.stubGlobal('CSSStyleSheet', class { replaceSync = vi.fn(); cssRules = []; });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.resetModules();
    const { startPlus, stopPlus } = await import('./plus');
    startPlus(() => true);
    stopPlus();
    expect(disconnect, 'the observer kept watching').toHaveBeenCalledTimes(1);
    expect(navRemove.mock.calls[0]?.[0], 'the navigation listener stayed').toBe('currententrychange');
    expect(docRemove.mock.calls[0]?.[0], 'the DOMContentLoaded scan stayed').toBe('DOMContentLoaded');
    expect(winRemove.mock.calls[0]?.[0], 'the load re-place stayed').toBe('load');
  });
});
