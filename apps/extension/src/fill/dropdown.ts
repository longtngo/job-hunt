// Dropdowns and typeaheads (design §4 "Anything that opens a dropdown", I14, I16). They need several tasks, so they
// run one at a time and only while the user is not typing or sending, the task that picks checks everything again, and
// the menu is closed and focus and scroll are given back on every way out. No key is ever sent to close a menu: it would reach the
// page around the widget.
import { placeOption } from '@jh/shared';
import {
  allSeen,
  clickPlanned,
  dispatch,
  gestureSince,
  lastKey,
  listOf,
  locate,
  norm,
  readBack,
  READ_BACK_MS,
  setValue,
  sleep,
  typedInto,
  type Result,
  type Target,
} from './write';
import { beforePress, deepActive, held, typing } from '../content/submit-guard';

const QUIET_MS = 1_000;
/** How long a write waits for the user to stop before the field is left. */
const BUSY_MS = 60_000;
/** Listing a box, at most. */
const LIST_MS = 1_000;
/** The list has stopped growing after this many equal reads, 50 ms apart. */
const SETTLED = 5;
/** An exact option, typed for or not, has this long to show. The probe's slow lists took 300 ms. */
const PICK_MS = 3_000;
const POLL_MS = 50;
/** A menu that scrolls the page to itself does so as it opens: react-select's animation is 16 frames. */
const PIN_MS = 400;

/** Whether the page around this frame is quiet too. A frame cannot see it for itself. */
export type TopIdle = () => Promise<boolean>;
/** The top document has no page around it. A frame that is told nothing is never idle. */
const onTop: TopIdle = async () => window === window.top;

/** False too once `signal` says the wait is no longer wanted. */
async function quiet(ms: number, topIdle: TopIdle, signal?: AbortSignal): Promise<boolean> {
  for (const started = performance.now(); ; await sleep(100)) {
    if (signal?.aborted) return false;
    const here = () => !held() && !typing(deepActive()) && performance.now() - lastKey() >= QUIET_MS;
    // Asked again after the answer: the person may have started while the page around was asked.
    if (here() && (await topIdle()) && here() && !signal?.aborted) return true;
    if (performance.now() - started >= ms) return false;
  }
}
/** No editable has focus, no key for 1 s here and in the page around, and no sign of sending for 5 s. */
export async function idle(topIdle: TopIdle = onTop, signal?: AbortSignal): Promise<void> {
  await quiet(Infinity, topIdle, signal);
}

let queue: Promise<unknown> = Promise.resolve();
/** One menu open at a time. */
function alone<T>(run: () => Promise<T>): Promise<T> {
  const done = queue.then(run);
  queue = done.catch(() => undefined);
  return done;
}

/** A key for the box itself: react-select opens on ArrowDown and clears on Backspace. */
const key = (el: Element, name: string) =>
  dispatch(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name, bubbles: true, cancelable: true })));

/** Closes the menu as leaving the box does, without a key. `back`: we put the cursor in the box, and it returns there. */
function close(el: HTMLElement, back?: Element | null): void {
  if (back !== undefined) return dispatch(() => el.blur(), back, back);
  dispatch(() => {
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
}

const options = (el: Element): HTMLElement[] =>
  [...(listOf(el)?.querySelectorAll<HTMLElement>('[role=option]') ?? [])].filter(
    (o) => o.checkVisibility() && o.getAttribute('aria-disabled') !== 'true',
  );

/** react-select: the reader gives its box `chosen`. */
const isRs = (t: Target) => t.field.chosen !== undefined;

/**
 * Holds every scroll position above `el` for a while after `pin`, before each frame is painted, then lets go. A position
 * the person may have moved (a key, press, touch or wheel since) is theirs.
 */
function scrollKeeper(el: Element) {
  const since = performance.now();
  const boxes: Element[] = [];
  for (let p: Element | null = el.parentElement; p; p = p.parentElement) boxes.push(p);
  const at = boxes.map((b) => [b, b.scrollLeft, b.scrollTop] as const);
  let until = 0;
  const hold = () => {
    if (gestureSince(since)) return;
    for (const [b, left, top] of at) if (b.scrollLeft !== left || b.scrollTop !== top) b.scrollTo({ left, top, behavior: 'instant' });
  };
  // ponytail: a frame callback queued after the menu's own runs after it; a menu that opens from a later timer may
  // paint one frame elsewhere, and a hidden tab runs no frames. Upgrade path: a ResizeObserver as the last step.
  const frame = () => {
    if (performance.now() >= until) return;
    hold();
    requestAnimationFrame(frame);
  };
  return {
    /** Call right after what opens the menu. */
    async pin(): Promise<void> {
      // The page's own microtasks first (React renders the menu in one): its scroll, then our frame after its frame.
      await null;
      hold();
      until = performance.now() + PIN_MS;
      requestAnimationFrame(frame);
    },
    async end(): Promise<void> {
      // Past the window a position is no longer one the menu set.
      const left = until - performance.now();
      if (left <= 0) return;
      await sleep(left);
      hold();
    },
  };
}

/**
 * Runs `work` on a box and puts everything back: typed text that was not picked, the menu, focus and the scroll. A box
 * the user has typed into since is left to them.
 */
async function around<T>(
  el: HTMLInputElement,
  work: (typed: (text: string) => void, pin: () => Promise<void>, focus: () => void, chose: () => void) => Promise<T>,
  done: (r: T) => boolean,
): Promise<T> {
  const started = performance.now();
  const prev = deepActive();
  const scroll = scrollKeeper(el);
  let ours = '';
  /** An option is clicked: what the box reads is no longer only typed. */
  let picked = false;
  let ok = false;
  let focused = false;
  const focus = () => {
    dispatch(() => el.focus({ preventScroll: true }), el);
    focused = deepActive() === el;
  };
  // The person's wish to send: our unpicked text goes at the press itself, not in the middle of the page's own check.
  const pressed = () => {
    if (held() && !picked && ours && el.value === ours) beforePress(() => setValue(el, '', false));
  };
  for (const type of ['click', 'keydown']) addEventListener(type, pressed, true);
  try {
    const result = await work((text) => (ours = text), scroll.pin, focus, () => (picked = true));
    ok = done(result);
    return result;
  } finally {
    for (const type of ['click', 'keydown']) removeEventListener(type, pressed, true);
    if (!(deepActive() === el && typedInto([el], started))) {
      if (!ok && ours && el.value === ours) setValue(el, '', false);
      // Only the cursor we put in the box, and that is still there, is moved.
      const back = focused && deepActive() === el;
      if (prev !== el && (ours !== '' || deepActive() === el || el.getAttribute('aria-expanded') === 'true'))
        close(el, back ? prev : undefined);
    }
    await scroll.end();
  }
}

/** The texts the box offers; null when it could not be listed (only react-select lists with nothing typed). */
export function listOptions(t: Target, topIdle: TopIdle = onTop, signal?: AbortSignal): Promise<string[] | null> {
  return alone(async () => {
    if (!isRs(t) || !(await quiet(BUSY_MS, topIdle, signal))) return null;
    if (typeof locate(t) === 'string') return null;
    const el = t.el as HTMLInputElement;
    return around(
      el,
      async (_typed, pin) => {
        key(el, 'ArrowDown');
        await pin();
        let last = '';
        let same = 0;
        for (const started = performance.now(); performance.now() - started < LIST_MS; ) {
          await sleep(POLL_MS);
          const texts = options(el).map((o) => norm(o.textContent));
          const sign = `${texts.length}\n${texts.join('\n')}`;
          same = sign === last ? same + 1 : 1;
          last = sign;
          if (texts.length && same >= SETTLED) return texts;
        }
        return null;
      },
      (r) => r !== null,
    );
  });
}

/**
 * The checks of a write, again: the same page address, field and label, the box holding `typed` (ours) and nothing
 * else, focus nowhere the user types but this box, and seen. In the caller's task.
 */
function check(t: Target, href: string, typed: string, signal?: AbortSignal): Result | null {
  // Stopped since: nothing more is typed or picked.
  if (signal?.aborted) return 'busy';
  if (location.href !== href) return 'gone';
  const now = locate(t);
  if (typeof now === 'string') return now;
  const active = deepActive();
  const box = now.els[0] as HTMLInputElement;
  // react-select keeps typed text out of its value; a typeahead's value is its text.
  if (held() || box.value !== typed || (isRs(t) && now.field.value !== '') || (active !== box && typing(active))) return 'busy';
  return allSeen(now.els, 'combobox') ? null : 'not-seen';
}

/** Picks the option that reads exactly `value`, else the one naming that place. In the caller's turn of the queue. */
async function choose(t: Target, value: string, href: string, topIdle: TopIdle, signal?: AbortSignal): Promise<Result> {
  const el = t.el as HTMLInputElement;
  const first = check(t, href, '', signal);
  if (first) return first;
  return around(
    el,
    async (typed, pin, focus, chose) => {
      /** Two options that read the same and are not the same to the page: neither. */
      const named = (want: string) => {
        const hits = options(el).filter((o) => norm(o.textContent) === want);
        return new Set(hits.map((o) => o.textContent)).size === 1 ? hits[0] : undefined;
      };
      let listed = '';
      let same = 0;
      /** The exact option; else, once the list has settled, the one `value` names as a place. */
      const find = () => {
        const exact = named(value);
        if (exact) return exact;
        const texts = options(el).map((o) => norm(o.textContent));
        const sign = texts.join('\n');
        same = sign === listed ? same + 1 : 1;
        listed = sign;
        const place = same < SETTLED ? null : placeOption(texts, value);
        return place === null ? undefined : named(place);
      };
      let text = '';
      const type = async () => {
        if (el.maxLength >= 0 && value.length > el.maxLength) return false;
        focus();
        setValue(el, value, false);
        typed((text = el.value));
        await pin();
        return true;
      };
      if (isRs(t)) {
        key(el, 'ArrowDown');
        await pin();
      } else if (!(await type())) return 'refused';
      const started = performance.now();
      let option = find();
      // Their wish to send ends the wait (`around` has taken the text out at the press).
      while (!option && !held() && !signal?.aborted && performance.now() - started < PICK_MS) {
        await sleep(POLL_MS);
        option = find();
        // A box that lists only what is typed (Location): type once the plain list has had its turn.
        if (!option && !text && isRs(t) && performance.now() - started >= LIST_MS / 2) {
          if (!(await topIdle())) return 'busy';
          if (check(t, href, '', signal) || !(await type())) break;
        }
      }
      const stop = check(t, href, text, signal);
      if (stop) return stop;
      if (!option) return 'refused';
      // Read before the click: a typeahead empties its list.
      const clicked = norm(option.textContent);
      if (!clickPlanned(option, t)) return 'refused';
      chose();
      await sleep(READ_BACK_MS);
      // Which question the box is now: the page heard the pick.
      const after = locate(t);
      if (typeof after === 'string') {
        take(t);
        return after;
      }
      return picked(t, clicked) && (isRs(t) || took(el, option)) ? 'ok' : 'refused';
    },
    (r: Result) => r === 'ok',
  );
}

/** react-select may show an option shorter than it lists it ("+1" for "Canada +1"). */
function picked(t: Target, value: string): boolean {
  const shows = readBack(t).trim();
  return shows === value || (isRs(t) && shows.startsWith('+') && value.endsWith(` ${shows}`));
}

/** A typeahead already reads what we typed, so only its list closing says the click did anything. */
const took = (el: Element, option: HTMLElement) =>
  !option.isConnected || !option.checkVisibility() || el.getAttribute('aria-expanded') === 'false';

/** Takes the box's value out by what it offers for that: Backspace for react-select, its own text for a typeahead. */
function take(t: Target): void {
  if (isRs(t)) key(t.el, 'Backspace');
  else setValue(t.el, '');
}

function empty(t: Target): Promise<boolean> {
  const el = t.el as HTMLInputElement;
  return around(
    el,
    async (_typed, _pin, focus) => {
      // Focused, so that a list the emptying opens is closed by the blur.
      if (!isRs(t)) focus();
      take(t);
      await sleep(READ_BACK_MS);
      return readBack(t) === '';
    },
    (r) => r,
  );
}

export function pickOption(t: Target, value: string, topIdle: TopIdle = onTop, signal?: AbortSignal): Promise<Result> {
  const href = location.href;
  return alone(async () => {
    const started = performance.now();
    if (!(await quiet(BUSY_MS, topIdle, signal))) return 'busy';
    const result = await choose(t, value, href, topIdle, signal);
    // What the pick left that is not what we meant is taken out again (the box was empty).
    if (result === 'refused' && !typedInto([t.el], started) && readBack(t) !== '') await empty(t);
    return result;
  });
}

export function clearBox(t: Target, was: string, topIdle: TopIdle = onTop, holds?: string, signal?: AbortSignal): Promise<boolean> {
  const href = location.href;
  return alone(async () => {
    // The wait may be long: a page that shows another job by then is left as it is.
    if (!(await quiet(BUSY_MS, topIdle, signal)) || location.href !== href || typeof locate(t) === 'string') return false;
    // The person may have chosen another while we waited: theirs stays.
    if (holds !== undefined && readBack(t) !== holds) return false;
    if (was === '') return empty(t);
    if (!(await empty(t))) return false;
    return (await choose(t, was, href, topIdle, signal)) === 'ok';
  });
}
