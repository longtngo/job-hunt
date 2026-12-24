import { useSyncExternalStore } from 'react';
import { ApiError } from '@/api/client';

/** One decision that can be taken back. `run` sends it, and rejects when it can no longer be done. */
export interface Undo { /** What it says once it is done. */ said: string; /** How a refusal starts; the reason follows. */ failed: string; run: () => Promise<unknown> }
/** `run` may resolve with what to say instead of `said`, or with this when it has already said how it ended. */
export const SAID = Symbol('said');
export interface Options {
  id?: string;
  /** A message stays 10 seconds, longer only when this says so. */
  duration?: number;
  /** A second button: Open, Add a reason, Try again. */
  action?: { label: string; onClick: () => void };
  /** The decision this message is about: kept for Z, and offered as its Undo button. */
  undo?: Undo;
  /** Background work, not an answer to a press: it waits while a menu, a dialog or a text box is in use, and never replaces another such. */
  waits?: boolean;
  /** News of a kind: several waiting are said as one, "3 jobs were read." */
  kind?: { name: string; n: number; many: (n: number) => string };
}
export interface Message extends Options { text: string; error?: boolean; key: number; /** An Undo was refused: it goes once the person acts again. */ refused?: boolean }

const STAYS = 10_000;
/** Each one's time while other news waits behind it. */
const NEWS = 5_000;
const STEP = 250;
/** How long after a key a text box still counts as being typed in. */
const TYPING = 3_000;
const DEPTH = 20;
let shown: Message | null = null;
let queue: Message[] = [];
let undos: Undo[] = [];
let undoing = false;
let hovered = false;
let seen = 0; // ms the shown message has had while the person was free to read it
let typedAt = -Infinity;
let keys = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** A text box the person is in: keys there are theirs, and nothing may move under them. */
export const typing = (el: Element | null) => !!el?.matches('textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="range"])');
/** A menu or a box is open. */
export const covered = () => !!document.querySelector('[role="menu"], [role="listbox"], [role="dialog"][data-state="open"], [role="alertdialog"]');
const busy = () => covered() || (typing(document.activeElement) && Date.now() - typedAt < TYPING);
for (const t of ['keydown', 'input']) globalThis.document?.addEventListener(t, () => { typedAt = Date.now(); }, true);
const focusInBar = () => !!document.activeElement?.closest('[data-message-bar]');
const held = () => {
  if (hovered) return true;
  if (!focusInBar()) return false;
  // Focus a click left behind does not hold the message; a selector the engine does not know (jsdom) holds it.
  try { return document.activeElement!.matches(':focus-visible'); } catch { return true; }
};
export const holdMessage = (on: boolean) => { hovered = on; };

// ponytail: polled, not observed: a menu closing or focus leaving a box is looked for every quarter second.
function after(ms: number, f: () => void) { clearTimeout(timer); timer = setTimeout(f, ms); }
/** A message's time runs only while the person is free: not in a menu, a box or mid-typing, and not holding it. */
function tick() {
  if (!shown) return;
  if (!(busy() || held())) seen += STEP;
  if (seen >= (shown.waits && !shown.undo && !shown.action && queue.length ? NEWS : Math.max(STAYS, shown.duration ?? 0))) return next();
  after(STEP, tick);
}
/** The shown message goes, and the next one that may show takes its place. */
function next() {
  const i = queue.findIndex((m) => !m.waits || !(busy() || focusInBar()));
  if (i < 0) return show(null);
  let [m] = queue.splice(i, 1);
  const { kind } = m;
  const alike = kind ? queue.filter((q) => q.kind?.name === kind.name) : [];
  if (kind && alike.length) {
    queue = queue.filter((q) => !alike.includes(q));
    m = { ...m, action: undefined, text: kind.many(alike.reduce((n, q) => n + q.kind!.n, kind.n)) };
  }
  show(m);
}
function show(m: Message | null) {
  shown = m;
  seen = 0;
  hovered &&= !!m;
  clearTimeout(timer);
  if (m) after(STEP, tick);
  else if (queue.length) after(500, next);
  changed();
}

/** One message at a time, the newest. Two things wait instead: what would replace a failure still showing (it is never replaced unseen), and
 * background work while the person is busy, or while the shown one offers Undo or another button, which keeps its full time. */
function push(text: string, o: Options, error?: boolean, refused?: boolean) {
  const m: Message = { ...o, text, error, refused, key: ++keys };
  if (o.undo && !undos.includes(o.undo)) { undos.push(o.undo); if (undos.length > DEPTH) undos.shift(); }
  if (m.id) queue = queue.filter((q) => q.id !== m.id);
  const same = !!m.id && shown?.id === m.id;
  const holds = !!shown?.error && !(shown.refused && !m.waits);
  const wait = !same && (holds || (!!m.waits && (busy() || focusInBar() || !!(shown?.waits || shown?.undo || shown?.action))));
  if (!wait) return show(m);
  // Of the answers waiting, only the newest is still news; failures and background news all get their turn.
  if (!m.error && !m.waits) queue = queue.filter((q) => q.error || q.waits);
  queue.push(m);
  if (!shown) after(500, next);
}

export const toast = Object.assign((text: string, o: Options = {}) => push(text, o), {
  error: (text: string, o: Options = {}) => push(text, o, true),
  /** Takes away every message and forgets every Undo (tests). */
  dismiss: () => { queue = []; undos = []; undoing = false; show(null); },
});

/** The message's X, or its action was taken. */
export const dismissMessage = () => next();

/** Takes back one decision, the newest by default. One at a time: a second press while it is out does nothing. A refusal drops that one
 * only; anything that may pass (the server away, a 5xx) keeps it, with Undo to try again. */
export function runUndo(u: Undo | undefined = undos.at(-1)) {
  const at = u ? undos.indexOf(u) : -1;
  if (undoing || !u || at < 0) return;
  undoing = true;
  undos.splice(at, 1);
  changed();
  const done = () => { undoing = false; };
  // What the Undo just did is shown at once. A refusal, or its own earlier failure, goes; another failure comes back after.
  const say = (text: string, undo: Undo | undefined, error?: boolean, refused?: boolean) => {
    done();
    if (shown?.error) {
      if (!shown.refused && shown.undo !== u) queue.unshift(shown);
      shown = null;
    }
    push(text, { undo }, error, refused);
  };
  void u.run().then(
    (v) => (v === SAID ? done() : say(typeof v === 'string' ? v : u.said, undos.at(-1))),
    (e: Error) => {
      const refused = e instanceof ApiError && e.status < 500;
      if (!refused) undos.splice(at, 0, u);
      say(`${u.failed} ${e.message === 'Nothing to undo.' ? 'It has changed since.' : e.message}`, refused ? undefined : u, true, refused);
    },
  );
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useMessage = () => useSyncExternalStore(subscribe, () => shown);
/** Whether the message's Undo can still be pressed. */
export const useCanUndo = (u: Undo | undefined) => useSyncExternalStore(subscribe, () => !!u && (undos.includes(u) || undoing));
