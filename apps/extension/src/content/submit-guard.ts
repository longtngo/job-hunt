import { SETTLE_MS } from './press-guard';

// The guard against the extension ever sending a form (design I1, P4): while armed, a submit is stopped at the window
// before the page's own listeners hear it. When the person shows they mean to send, nothing new is written and their
// submit goes through for 5 s. content.ts registers it at document_start; fill.js arms it around every write. Both
// bundles keep the counts, the mark and the press on the isolated world's globalThis, which no page script can see or set.
const g = globalThis as {
  jhArmed?: number; jhOurs?: number; jhPressed?: number; jhMark?: object; jhNow?: object; jhKeyAt?: number;
  jhEnter?: { until: number; held: boolean; again?: boolean };
  jhSent?: number;
  /** fill.js's ears for the person's press to send and for the submit it raised (backlog 287): called from here, the first on the window, so no page script can keep them from it. */
  jhOnPress?: (e: Event, el: Element) => void; jhOnSubmit?: (e: Event) => void;
};

/**
 * A button of ours is moving the cursor into a field of the page. The Enter that pressed it stays ours until it is let
 * go, and any Enter for the settle time after: in the field it would send the form, or add lines to a text box. So is
 * Space on a button, a list or a box to tick, where it acts too.
 */
export function holdEnter(): void {
  g.jhEnter = { until: performance.now() + SETTLE_MS, held: true };
}
const SPACE_ACTS =
  'button, select, input[type=checkbox], input[type=radio], input[type=button], input[type=submit], input[type=reset], input[type=image], [role=button], [role=checkbox], [role=combobox], [role=radio], [role=switch]';
export function keepEnter(e: { isTrusted: boolean; type: string; key?: string; repeat?: boolean; preventDefault: () => void; stopImmediatePropagation: () => void }): void {
  const hold = g.jhEnter;
  if (!hold || !e.isTrusted || !(e.key === 'Enter' || (e.key === ' ' && deepActive()?.matches(SPACE_ACTS)))) return;
  const now = performance.now();
  // Still the press that moved the cursor, however long it is held: the settle time starts when it is let go.
  if (hold.held && (e.type !== 'keydown' || e.repeat)) {
    if (!hold.again) hold.until = now + SETTLE_MS;
    hold.held = e.type !== 'keyup';
  } else {
    if (now >= hold.until) return void delete g.jhEnter;
    // Pressed again too soon: this one is kept until it is let go, too, and its release starts no new wait.
    hold.held = hold.again = e.type === 'keydown';
  }
  e.preventDefault();
  e.stopImmediatePropagation();
}
// First of all the key listeners: what is kept is no press to send (`notePress`) and no key of theirs (`noteKey`).
for (const type of ['keydown', 'keypress', 'keyup']) addEventListener(type, keepEnter as (e: Event) => void, true);

/** The hosts of what we draw: the corner with its bar, the plus badges, the tags on the fields. */
export const OUR_HOSTS = '[data-jh-corner], [data-jh-plus], [data-jh-tags]';

/** As long as a page may take to check a form before it sends it. */
const HOLD_MS = 5_000;
export const held = () => performance.now() - (g.jhPressed ?? -Infinity) < HOLD_MS;
/** A submit of the person's own went through after this moment (`performance.now`). */
export const sentSince = (at: number) => (g.jhSent ?? -Infinity) > at;

/** Counted, so one write's late disarm cannot open the next one's window. */
export function armGuard(on: boolean): void {
  g.jhArmed = (g.jhArmed ?? 0) + (on ? 1 : -1);
}

/**
 * Runs one of our dispatches: a submit raised inside it, or from a microtask or a 0 ms timer of the page it set off, is
 * ours, held or not (a value put back under the hold). A press to send after it lets through only what is sent in the
 * press's own task (`notePress`).
 */
export function ours<T>(dispatch: () => T): T {
  const mark = (g.jhMark = {});
  g.jhOurs = (g.jhOurs ?? 0) + 1;
  try {
    return dispatch();
  } finally {
    g.jhOurs--;
    // Set after the page's own 0 ms timers, so it runs after them.
    setTimeout(() => {
      if (g.jhMark === mark) delete g.jhMark;
    });
  }
}
/** Ours, run at the press: what the page sends for it (its microtasks run before the page hears the press) is not theirs. */
export function beforePress(run: () => void): void {
  const now = g.jhNow;
  delete g.jhNow;
  run();
  queueMicrotask(() => {
    if (now) g.jhNow = now;
  });
}
export const inOurs = () => (g.jhOurs ?? 0) > 0;

export const deepActive = (): Element | null => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
};

/** Positively not a place to type: nothing, the page itself, a button or link, a box to tick. */
export function typing(a: Element | null): boolean {
  if (a === null || a === document.body || a === document.documentElement) return false;
  if ((a as HTMLElement).isContentEditable) return true;
  if (a.localName === 'input') return !/^(checkbox|radio|button|submit|reset|file|image)$/.test((a as HTMLInputElement).type);
  return a.localName === 'textarea' || a.localName === 'select';
}

/** The person's key, for `quietNow`. */
export function noteKey(e: { isTrusted: boolean }): void {
  if (e.isTrusted && !inOurs()) g.jhKeyAt = performance.now();
}
addEventListener('keydown', noteKey, true);

/** For a frame's fill, about the top document: the cursor in no field, no key for 1 s, no sign of sending. */
export const quietNow = () => !held() && !typing(deepActive()) && performance.now() - (g.jhKeyAt ?? -Infinity) >= 1_000;

/** The page's controls a click on which may send. Enter or Space on a focused button arrives as such a click. */
const BUTTON = 'button, input[type=submit], input[type=image], input[type=button], a, [role=button]';
const LINE = /^(text|email|tel|url|number|search|password|date|datetime-local|month|week|time)$/;

/** "The person means to send": their click on a button of the page, or their Enter in a single-line input. */
export function notePress(e: { isTrusted: boolean; type: string; key?: string; composedPath: () => EventTarget[] }): void {
  if (!e.isTrusted) return;
  const path = e.composedPath().filter((n): n is Element => n instanceof Element);
  // Anything of ours says nothing about the page's form.
  if (path.some((n) => n.matches(OUR_HOSTS))) return;
  const sends =
    e.type === 'click'
      ? path.some((n) => n.matches(BUTTON))
      : e.key === 'Enter' && path[0]?.localName === 'input' && LINE.test((path[0] as HTMLInputElement).type);
  if (!sends) return;
  g.jhPressed = performance.now();
  try {
    g.jhOnPress?.(e as Event, e.type === 'click' ? path.find((n) => n.matches(BUTTON))! : path[0]);
  } catch { /* what is noted of a press must never cost the press */ }
  // What their press sends in its own task passes our mark. A timer they set from it runs after the mark's own, and so
  // passes too: the mark is gone by then.
  const now = (g.jhNow = {});
  const over = () => {
    if (g.jhNow === now) delete g.jhNow;
  };
  // Runs before a timer that is already due; jsdom has no scheduler.
  const { scheduler } = globalThis as { scheduler?: { postTask: (f: () => void, o: object) => Promise<void> } };
  if (scheduler) void scheduler.postTask(over, { priority: 'user-blocking' });
  else setTimeout(over);
}
addEventListener('click', notePress, true);
addEventListener('keydown', notePress, true);

addEventListener(
  'submit',
  (e) => {
    // Stopped when it is ours, and while armed (a count above zero) unless the person has the hold.
    // ponytail: a page that sends itself some time after a change (two timers, a frame) is past our mark, and can do so
    // when the person clicks a button during a fill. From here it looks like their own submit after a check.
    if (!inOurs() && (!g.jhMark || g.jhNow) && (!((g.jhArmed ?? 0) > 0) || held())) {
      if (e.isTrusted && held()) {
        g.jhSent = performance.now();
        g.jhOnSubmit?.(e);
      }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
