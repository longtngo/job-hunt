import { useEffect } from 'react';

/**
 * The one rule for a button that sends, answers, records, stops, closes or restarts (every button under `[data-guard]`). It takes a press only if
 * (a) it has stood at the same place on screen, with the same meaning, for `stood` ms, and (b) the press before this one on the page, wherever it
 * landed, was more than `quiet` ms ago or was on this button as it is now. A press it does not take is dropped without a word: the next one works.
 * Meaning: the button's words and its nearest `[data-sig]` (the state of what it acts on). Place: a keyboard press has no finger, so it is not asked.
 */
export const TIMES = { stood: 800, quiet: 500 };
const SLACK = 3; // px: a pressed button sinks by one
const GUARDED = '[data-guard] button';

type Seen = { key: string; at: number[]; meant: number; placed: number };
const seen = new WeakMap<Element, Seen>();
const meaning = (b: Element) => `${b.textContent}|${b.getAttribute('aria-label')}|${b.closest('[data-sig]')?.getAttribute('data-sig')}`;

function look(b: Element, now: number): Seen {
  const r = b.getBoundingClientRect();
  const at = [r.x, r.y, r.width, r.height];
  const key = meaning(b);
  const s = seen.get(b);
  const meant = s && s.key === key ? s.meant : now;
  const placed = s && meant === s.meant && s.at.every((v, i) => Math.abs(v - at[i]) <= SLACK) ? s.placed : now;
  // The place is kept from when it settled, so a slow drift is a move too.
  const next = { key, at: placed === now ? at : s!.at, meant, placed };
  seen.set(b, next);
  return next;
}

type Press = { t: number; el: Element; key: string };
let last: Press | null = null;
let before: Press | null = null;
function press(e: Event) {
  const t = e.target as Element;
  const el = t.closest?.('button') ?? t;
  before = last;
  last = { t: performance.now(), el, key: meaning(el) };
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', press, true);
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) press(e); }, true);
  document.addEventListener('click', (e) => {
    const b = (e.target as Element).closest?.(GUARDED);
    if (!b) return;
    const now = performance.now();
    const s = look(b, now);
    // This click's own press is the last one noted; the one before it is what counts.
    const prior = last?.el === b ? before : last;
    const stood = now - (e.detail > 0 ? s.placed : s.meant) >= TIMES.stood;
    const quiet = !prior || now - prior.t >= TIMES.quiet || (prior.el === b && prior.key === s.key);
    if (stood && quiet) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

/** Watches where the guarded buttons stand while the caller is mounted. `data-armed` says which have stood long enough (the browser specs wait on it). */
let watchers = 0;
let frame = 0;
function tick() {
  const now = performance.now();
  for (const b of document.querySelectorAll(GUARDED)) b.toggleAttribute('data-armed', now - look(b, now).placed >= TIMES.stood);
  frame = requestAnimationFrame(tick);
}
export function useGuard() {
  useEffect(() => {
    if (!watchers++) tick();
    return () => { if (!--watchers) cancelAnimationFrame(frame); };
  }, []);
}
