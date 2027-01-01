// Dropdowns and typeaheads (design §4 "Anything that opens a dropdown", I14, I16). They need several tasks, so they
// run one at a time and only while the user is not typing or sending, the task that picks checks everything again, and
// the menu is closed and focus and scroll are given back on every way out. No key is ever sent to close a menu: it would reach the
// page around the widget.
import { countryOption, placeOption, rsAsk } from '@jh/shared';
import { quietly } from '@jh/shared/form-scan';
import {
  allSeen,
  clickPlanned,
  dispatch,
  drawnFor,
  gestureSince,
  lastKey,
  listOf,
  locate,
  norm,
  opened,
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
/** How long a pick waits on the plain list before typing. */
const TYPE_AFTER_MS = 500;
/** The list has stopped growing after this many equal reads, 50 ms apart. */
const SETTLED = 5;
/** An exact option, typed for or not, has this long to show. The probe's slow lists took 300 ms. */
const PICK_MS = 3_000;
/** A list that has drawn its rows without it is scrolled for it after this. */
const SHORT_MS = 500;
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

let menuUntil = -Infinity;
/** A menu of ours may be open, or not drawn away yet: what it covers is seen once it is gone. */
export const menuOpen = () => performance.now() < menuUntil;

/** Closes the menu as leaving the box does, without a key. `back`: we put the cursor in the box, and it returns there. */
function close(el: HTMLElement, back?: Element | null): void {
  dispatch(
    () => {
      if (back !== undefined) {
        // The blur's own focusout is kept from the page: with ours after it, a page that checks a field as it is left would check twice.
        const keep = (e: Event) => e.stopImmediatePropagation();
        addEventListener('focusout', keep, true);
        el.blur();
        removeEventListener('focusout', keep, true);
      } else el.dispatchEvent(new FocusEvent('blur'));
      // A blur goes to nowhere, and floating-ui (Ashby) then leaves its list open over the form: it closes only when the
      // focus goes to an element that does not hold the list. One that is on no page is that, and no field is entered.
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: document.createElement('i') }));
    },
    back,
    back,
  );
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
  menuUntil = Infinity;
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
    menuUntil = performance.now() + READ_BACK_MS;
  }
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

/** A helper ask that changes the box. The page's onChange runs inside it, so it goes as one of our dispatches: a cursor
 *  the page moves (Greenhouse, to the phone number) goes back, or every later box would wait for it as for a person. */
function askToChange(el: Element, q: Parameters<typeof rsAsk>[1]): boolean {
  let ok = false;
  dispatch(() => void (ok = rsAsk(el, q)?.['ok'] === true));
  return ok;
}

/** react-select: the pick through the page's helper (rs-helper.ts), only for an option the read listed (an answer the
 *  page did not list never reaches it). Null: not tried, or the helper said no; the keys then. */
async function viaHelper(t: Target, value: string, seen: { after?: string }): Promise<Result | null> {
  const label = t.field.options.includes(value) ? value : (placeOption(t.field.options, value) ?? countryOption(t.field.options, value));
  if (label === null || !askToChange(t.el, { op: 'pick', label })) return null;
  await sleep(READ_BACK_MS);
  const after = locate(t);
  if (typeof after === 'string') {
    take(t);
    return after;
  }
  seen.after = readBack(t);
  return picked(t, label) ? 'ok' : 'refused';
}

/**
 * Picks the option that reads exactly `value`, else the one naming that place. In the caller's turn of the queue.
 * `seen.after` is what the box showed right after a pick of ours; unset when none was made.
 */
async function choose(
  t: Target,
  value: string,
  href: string,
  topIdle: TopIdle,
  signal: AbortSignal | undefined,
  seen: { after?: string },
): Promise<Result> {
  const el = t.el as HTMLInputElement;
  let first = check(t, href, '', signal);
  // The menu before this one may lie over the box until it is drawn away.
  while (first === 'not-seen' && menuOpen()) {
    await sleep(POLL_MS);
    first = check(t, href, '', signal);
  }
  if (first) return first;
  if (isRs(t)) {
    const r = await viaHelper(t, value, seen);
    if (r) return r;
  }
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
      /** The exact option; else, once the list has settled, the one `value` names as a place or as a country. */
      const find = () => {
        const exact = named(value);
        if (exact) return exact;
        const texts = options(el).map((o) => norm(o.textContent));
        const sign = texts.join('\n');
        same = sign === listed ? same + 1 : 1;
        listed = sign;
        const place = same < SETTLED ? null : (placeOption(texts, value) ?? countryOption(texts, value));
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
        if (!option && !text && isRs(t) && performance.now() - started >= TYPE_AFTER_MS) {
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
      seen.after = readBack(t);
      return picked(t, clicked) && (isRs(t) || took(el, option)) ? 'ok' : 'refused';
    },
    (r: Result) => r === 'ok',
  );
}

/** react-select may show an option shorter than it lists it ("+1" for "Canada +1"). The page may draw that in two text
 *  nodes, which read with a space between ("+ 1"). */
function picked(t: Target, value: string): boolean {
  const shows = readBack(t).trim();
  const short = shows.replace(/\s+/g, '');
  // As shown, too: a number may have a space of its own ("+44 1534").
  return shows === value || (isRs(t) && shows.startsWith('+') && (value.endsWith(` ${shows}`) || value.endsWith(` ${short}`)));
}

/** A typeahead already reads what we typed, so only its list closing says the click did anything. */
const took = (el: Element, option: HTMLElement) =>
  !option.isConnected || !option.checkVisibility() || el.getAttribute('aria-expanded') === 'false';

/**
 * Takes the box's value out by what it offers for that. react-select: the page's helper, else Backspace (the helper
 * leaves a multi box, and Backspace clears a single one only when it is clearable). A typeahead: its own text.
 */
function take(t: Target): void {
  if (!isRs(t)) setValue(t.el, '');
  else if (!askToChange(t.el, { op: 'clear' })) key(t.el, 'Backspace');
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
    const seen: { after?: string } = {};
    const result = await choose(t, value, href, topIdle, signal, seen);
    // What the pick left that is not what we meant is taken out again (the box was empty). A typeahead may rewrite
    // our typed text, clicked or not. In a react-select only what our own pick showed: a choice made meanwhile stays.
    const left = readBack(t);
    const ours = !isRs(t) || left === seen.after;
    if (result === 'refused' && !typedInto([t.el], started) && left !== '' && ours) await empty(t);
    return result;
  });
}

type Open = {
  /** The options a person sees now, in the page's order. */
  offered: () => HTMLElement[];
  /** Why nothing more may be pressed; undefined: go on. */
  stop: (open?: boolean) => Result | undefined;
  /** Runs `look` on what is drawn, then down the list: a long one draws only what shows (Recruitee's countries). */
  through: <T>(look: (now: HTMLElement[]) => T | undefined) => Promise<T | undefined>;
  pin: () => Promise<void>;
};
/** A list that draws 6 rows at a time has 250 countries in 52 steps. */
const MAX_STEPS = 80;

/**
 * A list the page draws (bunq, Radix, BambooHR): opens it, runs `work` on it, and closes it. `holds`: what it must still
 * show when its turn comes, for a choice taken back.
 */
function openList<T>(t: Target, topIdle: TopIdle, signal: AbortSignal | undefined, holds: string, work: (o: Open) => Promise<T>): Promise<T | Result> {
  const href = location.href;
  return alone(async (): Promise<T | Result> => {
    if (!(await quiet(BUSY_MS, topIdle, signal))) return 'busy';
    const box = drawnFor(t.el)!;
    /** In the task that presses: the same page and question, showing what it did, the person not at it, and seen. */
    const stop = (open = false): Result | undefined => {
      if (signal?.aborted || held()) return 'busy';
      if (location.href !== href) return 'gone';
      const now = locate(t);
      if (typeof now === 'string') return now;
      const at = deepActive();
      // The list may have a search box of its own, and put the cursor there.
      if (readBack(t) !== holds || (typing(at) && !(open && (listOf(box)?.parentElement?.contains(at) || inMenu(at))))) return 'busy';
      return open || allSeen(now.els, 'select') ? undefined : 'not-seen';
    };
    const isOpen = () => box.getAttribute('aria-expanded') === 'true';
    // Options a person sees before the press are another question's, unless the box names its list. One kept on the page while
    // it is closed is see-through, hidden or cut to nothing.
    const named = t.field.found ? listOf(box) !== null : box.hasAttribute('aria-controls') || box.hasAttribute('aria-owns');
    const shows = (o: Element) => {
      if (!o.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      for (let p: Element | null = o; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible' && p.getBoundingClientRect().height < 2) return false;
      return true;
    };
    const every = () => [...document.querySelectorAll<HTMLElement>('[role=option]')].filter(shows);
    let others = new Set<HTMLElement>();
    const offered = () => {
      // A list the AI named may stand anywhere on the page, with nothing in the box that says where (BambooHR).
      const all = t.field.found && !listOf(box) ? every().filter((o) => o.getAttribute('aria-disabled') !== 'true') : options(box);
      const now = all.filter((o) => !others.has(o));
      for (const o of now) opened.add(o);
      return now;
    };
    /** The cursor is in the open list's own search box. */
    const inMenu = (at: Element | null) => {
      for (let p: Element | null = offered()[0] ?? null; at && p && !p.contains(box); p = p.parentElement) if (p.contains(at)) return true;
      return false;
    };
    let no = stop();
    while (no === 'not-seen' && menuOpen()) {
      await sleep(POLL_MS);
      no = stop();
    }
    if (no) return no;
    const prev = deepActive();
    const scroll = scrollKeeper(box);
    /** Its innermost part under its middle: the page may listen there, and a press on the box itself never gets so far in. */
    const press = async () => {
      const part = quietly(() => {
        box.scrollIntoView();
        const b = box.getBoundingClientRect();
        return (box.getRootNode() as Document).elementsFromPoint(b.left + b.width / 2, b.top + b.height / 2).find((e) => box.contains(e));
      });
      const at = part ?? box;
      // As the mouse does: some open only when the cursor is in them (BambooHR).
      if (box.matches('button, [tabindex]')) dispatch(() => box.focus({ preventScroll: true }), box);
      if (!clickPlanned(at, t, 'down')) return false;
      // Radix takes the first release after it opens for the one of the press that opened it, and picks nothing on it.
      await scroll.pin();
      await sleep(POLL_MS);
      if (at.isConnected) clickPlanned(at, t, 'up');
      await scroll.pin();
      return true;
    };
    if (isOpen()) return 'busy';
    others = new Set(named ? [] : every());
    menuUntil = Infinity;
    try {
      if (!(await press())) return 'refused';
      const through: Open['through'] = async (look) => {
        const hit = look(offered());
        if (hit !== undefined) return hit;
        let list: HTMLElement | null = offered()[0] ?? null;
        while (list && !(list.scrollHeight > list.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(list).overflowY))) list = list.parentElement;
        if (!list || list.contains(box)) return undefined;
        list.scrollTo({ top: 0, behavior: 'instant' });
        for (let i = 0, was = ''; i < MAX_STEPS && !held() && !signal?.aborted; i++) {
          await sleep(POLL_MS);
          const found = look(offered());
          if (found !== undefined) return found;
          // All of it is drawn at once: nothing comes by scrolling.
          const now = offered().map((o) => norm(o.textContent)).join('\n');
          if (now === was || list.scrollTop + list.clientHeight >= list.scrollHeight - 1) return undefined;
          was = now;
          list.scrollBy({ top: list.clientHeight * 0.8, behavior: 'instant' });
        }
        return undefined;
      };
      return await work({ offered, stop, through, pin: scroll.pin });
    } finally {
      // The same press closes it. Never a key: it would reach the page around it.
      // A page may not say that it is open.
      if (box.isConnected && (isOpen() || offered().some(shows)) && !held()) await press();
      const at = deepActive();
      if (at !== prev && (!typing(at) || at === box || inMenu(at))) dispatch(() => (prev && prev !== document.body ? (prev as HTMLElement).focus({ preventScroll: true }) : (at as HTMLElement | null)?.blur()), prev, prev);
      await scroll.end();
      menuUntil = performance.now() + READ_BACK_MS;
    }
  });
}

/** Opens the list, presses the option that reads `value`, and reads back what the page then shows. */
export function pressOption(t: Target, value: string, topIdle: TopIdle = onTop, signal?: AbortSignal, holds = ''): Promise<Result> {
  return openList(t, topIdle, signal, holds, async ({ offered, stop, through, pin }) => {
    /** The one option with these words: two that read the same are told apart by nothing. */
    const wanted = (now = offered()) => {
      const hits = now.filter((o) => norm(o.textContent) === value);
      return hits.length === 1 ? hits[0] : undefined;
    };
    const started = performance.now();
    let option = wanted();
    while (!option && !held() && !signal?.aborted && performance.now() - started < (t.field.found && offered().length ? SHORT_MS : PICK_MS)) {
      await sleep(POLL_MS);
      option = wanted();
    }
    option ??= await through(wanted);
    const late = stop(true);
    if (late) return late;
    if (!option || !clickPlanned(option, t)) return 'refused';
    await pin();
    await sleep(READ_BACK_MS);
    const after = locate(t);
    if (typeof after === 'string') return after;
    return readBack(t) === value ? 'ok' : 'refused';
  });
}

/** The choices of a list that are not on the page until it is opened (backlog 5). [] when it did not open; 'busy': not now. */
export async function readOptions(t: Target, topIdle: TopIdle = onTop, signal?: AbortSignal): Promise<string[] | 'busy'> {
  const got = await openList(t, topIdle, signal, readBack(t), async ({ offered, through }) => {
    const all: string[] = [];
    const started = performance.now();
    for (let n = 0, same = 0; same < SETTLED && !held() && !signal?.aborted && performance.now() - started < PICK_MS; await sleep(POLL_MS)) {
      const now = offered().length;
      same = now && now === n ? same + 1 : 0;
      n = now;
    }
    await through((now) => {
      for (const o of now) if (!all.includes(norm(o.textContent))) all.push(norm(o.textContent));
      return undefined;
    });
    return all.filter(Boolean);
  });
  return got === 'busy' ? got : typeof got === 'string' ? [] : got;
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
    return (await choose(t, was, href, topIdle, signal, {})) === 'ok';
  });
}
