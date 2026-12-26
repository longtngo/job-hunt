import { useEffect } from 'react';
import { refused } from '@/lib/too-soon';

/**
 * The one rule for a button that sends, answers, records, stops, closes or restarts (every button under `[data-guard]`). It takes a press only if
 * (a) it has stood at the same place on screen, with the same meaning, for `stood` ms (`scrolled` after the person's own scroll moved it), and
 * (b) the press before this one on the page, wherever it landed, was more than `quiet` ms ago or was on this button as it is now.
 * Meaning: its own `data-sig`, else its words; plus the `data-sig` around it. Place: a keyboard press has no finger, so it is not asked.
 * Stop (`data-stop`, the run's id) is the safe side: the same button in every state, no (b), and `stop` ms is enough.
 * What came where the person just acted (`data-late`: a later question card, a list row that changed place, Pause turned Resume) takes a finger's
 * press after `late` ms, or once the person has been in it (`data-card`), or has moved the mouse off it (`data-away`).
 * A refused press shows on the button for a moment, so the person presses again.
 */
export const TIMES = { stood: 800, quiet: 500, scrolled: 300, stop: 300, late: 2000 };
const SLACK = 3; // px: a pressed button sinks by one
const GUARDED = '[data-guard] button';

type Seen = { key: string; at: number[]; meant: number; ready: number; late: string | null; lateAt: number };
const seen = new WeakMap<Element, Seen>();
const meaning = (b: Element) => {
  const stop = b.getAttribute('data-stop');
  if (stop !== null) return `stop|${stop}`;
  return `${b.getAttribute('data-sig') ?? `${b.textContent}|${b.getAttribute('aria-label')}`}|${b.parentElement?.closest('[data-sig]')?.getAttribute('data-sig')}`;
};

/** Which of five points of the button are its own on screen: a message, a dialog or a bar over it (or off screen) is not "standing there". */
function shown(b: Element, r: DOMRect) {
  if (!document.elementFromPoint) return 0; // jsdom has no layout
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  return [[x, y], [x, r.y + 4], [x, r.bottom - 4], [r.x + 4, y], [r.right - 4, y]].reduce((bits, [px, py], i) => {
    const top = document.elementFromPoint(px, py);
    return top && b.contains(top) ? bits | (1 << i) : bits;
  }, 0);
}

// The person's own scroll: a wheel, a finger, a scrolling key or the scrollbar, and the scrolling that carries on from it.
let hand = -Infinity;
let scrolled = -Infinity;

function look(b: Element, now: number): Seen {
  const r = b.getBoundingClientRect();
  // ponytail: the cover is sampled at five points; a sliver uncovered between them is not seen. Weighted by 100 so a change beats the slack.
  const at = [r.x, r.y, r.width, r.height, shown(b, r) * 100];
  const stop = b.hasAttribute('data-stop');
  const key = meaning(b);
  const late = b.closest('[data-late]')?.getAttribute('data-late') ?? null;
  const s = seen.get(b);
  const changed = !s || s.key !== key;
  const moved = !changed && s.at.some((v, i) => Math.abs(v - at[i]) > SLACK);
  const wait = stop ? TIMES.stop : moved && now - scrolled < 100 ? TIMES.scrolled : TIMES.stood;
  // The place is kept from when it settled, so a slow drift is a move too. A wait still running is never cut short by a later move.
  const next = {
    key, late,
    at: changed || moved ? at : s.at,
    meant: changed ? now : s.meant,
    ready: changed ? now + wait : moved ? Math.max(s.ready, now + wait) : s.ready,
    lateAt: s && s.late === late ? s.lateAt : now,
  };
  seen.set(b, next);
  return next;
}

/** The cards the person has touched or focused, by `data-card`. */
const been = new Set<string>();
const early = (s: Seen, now: number) => s.late !== null && !been.has(s.late) && now - s.lateAt < TIMES.late;

/** Where a row went with nothing of its list coming up into its place: a finger's press there takes nothing for `late` ms. */
let hole: { r: DOMRect; until: number } | undefined;
export const spent = (r: DOMRect) => { hole = { r, until: performance.now() + TIMES.late }; };
/** The page is left: what stands there next is not that list's. */
export const unspent = () => { hole = undefined; };
const inHole = ({ detail, clientX: x, clientY: y, target }: MouseEvent) => !!hole && detail > 0 && performance.now() < hole.until
  && x >= hole.r.left && x < hole.r.right && y >= hole.r.top && y < hole.r.bottom && !(target as Element).closest?.('[data-message-bar]');

type Press = { t: number; el: Element; key: string };
let last: Press | null = null;
let before: Press | null = null;
function press(e: Event) {
  const t = e.target as Element;
  const el = t.closest?.('button') ?? t;
  before = last;
  last = { t: performance.now(), el, key: meaning(el) };
}
/** A press on the button that waits is not being in its card: it may be the second press meant for the card before. */
let moving = false;
/** A focus the app moves itself: the person has not been in that card. */
export function focusFor(el: HTMLElement) { moving = true; el.focus({ preventScroll: true }); moving = false; }
function visit(e: Event) {
  if (moving) return;
  const t = e.target as Element;
  const card = !t.closest?.('button[data-late], span[data-late] button') && t.closest?.('[data-card]')?.getAttribute('data-card');
  if (card) been.add(card);
}
/** A mouse that moved outside what waits has to come back to press it: that is the person looking again. */
let mouse = '';
function away(e: MouseEvent) {
  const at = `${e.clientX},${e.clientY}`;
  if (at === mouse) return; // the page moved under a still mouse
  mouse = at;
  for (const el of document.querySelectorAll('[data-away]')) {
    const card = el.closest('[data-card]');
    if (card && !card.contains(e.target as Node)) been.add(card.getAttribute('data-card') as string);
  }
}
const SCROLLS = /^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/;
if (typeof document !== 'undefined') {
  const by = () => { hand = performance.now(); };
  for (const t of ['wheel', 'touchmove']) document.addEventListener(t, by, { capture: true, passive: true });
  let bar = false; // the scrollbar is held
  document.addEventListener('pointerdown', (e) => { const t = e.target as HTMLElement; bar = !!t.clientWidth && e.offsetX >= t.clientWidth; if (bar) by(); }, true);
  document.addEventListener('pointerup', () => { bar = false; }, true);
  document.addEventListener('pointermove', () => { if (bar) by(); }, true);
  document.addEventListener('scroll', () => { const now = performance.now(); if (now - hand < 200 || now - scrolled < 150) scrolled = now; }, true);
  for (const t of ['pointerdown', 'focusin', 'input']) document.addEventListener(t, visit, true);
  document.addEventListener('mousemove', away, true);
  document.addEventListener('pointerdown', press, true);
  document.addEventListener('keydown', (e) => {
    if (SCROLLS.test(e.key)) by();
    if (e.key !== 'Enter' && e.key !== ' ') return;
    // A held key is one press: its repeats click nothing that acts.
    if (!e.repeat) press(e);
    else if ((e.target as Element).closest?.(GUARDED)) e.preventDefault();
  }, true);
  document.addEventListener('click', (e) => {
    if (inHole(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    const b = (e.target as Element).closest?.<HTMLElement>(GUARDED);
    if (!b) return;
    const now = performance.now();
    const s = look(b, now);
    const stop = b.hasAttribute('data-stop');
    const finger = e.detail > 0;
    // This click's own press is the last one noted; the one before it is what counts.
    const prior = last?.el === b ? before : last;
    const stood = now >= (finger ? s.ready : s.meant + (stop ? TIMES.stop : TIMES.stood));
    const quiet = stop || !prior || now - prior.t >= TIMES.quiet || (prior.el === b && prior.key === s.key);
    if (stood && quiet && !(finger && !stop && early(s, now))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    refused(b);
  }, true);
}

/** Watches where the guarded buttons stand while the caller is mounted. `data-armed` says which take a press by now (the browser specs wait on it). */
let watchers = 0;
let timer: ReturnType<typeof setInterval> | undefined;
function tick() {
  const now = performance.now();
  for (const b of document.querySelectorAll(GUARDED)) {
    const s = look(b, now);
    b.toggleAttribute('data-armed', now >= s.ready && (b.hasAttribute('data-stop') || !early(s, now)));
  }
}
export function useGuard() {
  useEffect(() => {
    if (!watchers++) timer = setInterval(tick, 50);
    tick();
    return () => { if (!--watchers) clearInterval(timer); };
  }, []);
}
