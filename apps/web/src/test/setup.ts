import { afterAll, afterEach, beforeAll } from 'vitest';
import { setupServer } from 'msw/node';

export const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// jsdom has no matchMedia (sonner reads it).
const noop = () => undefined;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener: noop, removeEventListener: noop })) as never;

// jsdom lacks what Radix Select touches when opened.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= noop;
Element.prototype.releasePointerCapture ??= noop;
Element.prototype.scrollIntoView ??= noop;

// jsdom has no ResizeObserver (the Company section's clamp re-measures on resize); a test that needs one firing stubs its own.
globalThis.ResizeObserver ??= class { observe = noop; unobserve = noop; disconnect = noop; };
