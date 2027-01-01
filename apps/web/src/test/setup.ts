import { afterAll, afterEach, beforeAll } from 'vitest';
import { configure } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { TIMES } from '../features/applying/press';

// Off the desktop shell by default (no `shell` key); a test of shell mode overrides it. resetHandlers() returns to this.
// Apply for me (Beta) is on by default, so a spec of a surface it gates sees the surface; an off arm overrides the read with `enabled: false`.
export const server = setupServer(
  http.get('*/api/health', () => HttpResponse.json({ ok: true, version: 'test', commit: 'test' })),
  http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: true })),
  // No jobs by default: an Apply for me run's tile asks the list whether its job's skills are being matched.
  http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], rejected: [], noProfile: false, line: 7 })),
  // My skills asks about the reports: by default no Reports tool is linked.
  http.get('*/api/report-skills', () => HttpResponse.json(null)),
  http.get('*/api/report-skills/found', () => HttpResponse.json([])),
  // Optimized resumes is off by default, so Settings shows nothing of My career.
  http.get('*/api/career', () => HttpResponse.json({ on: false, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })),
  // No job has a resume by default.
  http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
  http.get('*/api/resumes/cleanup', () => HttpResponse.json({ days: 90, purge: { key: 'k0', jobs: [] } })),
  // A job whose match is on asks for its skills: by default there is nothing to show.
  http.get('*/api/jobs/:id/skills', () => HttpResponse.json({ reason: 'off', error: null, result: null, waiting: null })),
);
// A message is read out as well as shown: queries by text mean the shown one.
configure({ defaultIgnore: 'script, style, [data-announcer], [data-announcer] *' });
// Messages and the Undo stack live for the page's life: each test starts with none.
afterEach(async () => (await import('@/lib/messages')).toast.dismiss?.());
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
// A theme a test picked (next-themes stores it and sets the class and colour-scheme) never leaks into the next test.
afterEach(() => { sessionStorage.clear(); localStorage.removeItem('theme'); localStorage.removeItem('jh.tabs'); document.documentElement.classList.remove('dark'); document.documentElement.removeAttribute('style'); });
// Every test starts at `/`: the app writes its place to the address, which would otherwise carry into the next test.
afterEach(() => window.history.replaceState(null, '', '/'));
afterAll(() => server.close());

// jsdom has no matchMedia (next-themes 0.4.6 also calls the legacy addListener/removeListener).
const noop = () => undefined;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop })) as never;

// jsdom lacks what Radix Select touches when opened.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= noop;
Element.prototype.releasePointerCapture ??= noop;
Element.prototype.scrollIntoView ??= noop;

// jsdom has no ResizeObserver (the Company section's clamp re-measures on resize); a test that needs one firing stubs its own.
globalThis.ResizeObserver ??= class { observe = noop; unobserve = noop; disconnect = noop; };

// jsdom has no checkVisibility (the Inbox's focus hand-on reads it); every element counts as shown here, so visibility is guarded by the real-Chrome e2e.
Element.prototype.checkVisibility ??= () => true;

// A button that acts takes no press until it has stood a moment (features/applying/press.ts). Behaviour tests run without the wait; the
// rule's own tests (press.spec.tsx) set it.
Object.assign(TIMES, { stood: 0, quiet: 0, scrolled: 0, stop: 0, late: 0 });
