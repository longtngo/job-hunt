// stopPlus is the hidden-site switch. The real-Chrome arms prove the end state; this one pins the ordering a
// browser cannot reach on demand: a `state` reply that lands after the `hidden` message must build nothing.
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('startPlus after stopPlus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('builds nothing: no observer, no sheet, no listener', async () => {
    const observers: unknown[] = [];
    vi.stubGlobal('MutationObserver', class { constructor() { observers.push(this); } observe = vi.fn(); disconnect = vi.fn(); });
    const listen = vi.fn();
    vi.stubGlobal('document', { readyState: 'complete', addEventListener: listen, removeEventListener: vi.fn() });
    vi.stubGlobal('window', { addEventListener: listen, removeEventListener: vi.fn() });
    vi.resetModules();
    const { startPlus, stopPlus } = await import('./plus');
    stopPlus();
    startPlus(() => true);
    expect(observers, 'startPlus built an observer after stopPlus').toHaveLength(0);
    expect(listen, 'startPlus added a listener after stopPlus').not.toHaveBeenCalled();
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
