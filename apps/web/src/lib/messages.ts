import { useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { ApiError, noAnswer } from '@/api/client';

/** One decision that can be taken back. `run` sends it, and rejects when it can no longer be done. */
export interface Undo {
  /** What it says once it is done. */ said: string; /** How a refusal starts; the reason follows. */ failed: string; run: () => Promise<unknown>;
  /** The setting it puts back (`forgetUndo`). */ control?: string;
  /** Offered only until the next decision: Z pressed for that one never reaches this. */ alone?: boolean;
}
/** `run` may resolve with what to say instead of `said`, or with this when it has already said how it ended. */
export const SAID = Symbol('said');
/** A one-line box in a message, for words about what it says. */
export interface MessageBox {
  /** The failure of its save takes the place of what says it is being saved. */
  id?: string;
  /** What its words are written to (`saveWords`). */
  words?: string;
  /** The decision its words are about, where the message that holds it has no Undo of its own. */
  of?: Undo;
  label: string;
  placeholder: string;
  maxLength?: number;
  /** The words it holds already. */
  saved: string;
  /** What is typed. Never lost: while it differs from `saved` the message stays, and it is sent when it goes or the person moves on. */
  text: string;
  /** Where the person was at the last key. */
  at?: string;
  /** A failed save's words the person has since saved another way (`savedElsewhere`): sent only by its own Save. */
  replaced?: boolean;
  /** Sends the words. Resolves with how to say they are saved; a failure it says itself. */
  send: (text: string, of?: Undo) => Promise<(waits: boolean) => void>;
}
export interface Options {
  box?: MessageBox;
  /** The failure of a save: its words wait in it, and closing it drops them. */
  drops?: boolean;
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
/** With a box, while it is empty and nobody is in it. */
const BOX_STAYS = 20_000;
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
let boxes = 0;
/** Saves still out, by the decision their words are about: its Undo waits for them. */
const saving = new Map<Undo, { box: MessageBox; done: Promise<boolean> }>();
/** Decisions being or already taken back: nothing is said of their words. */
const takenBack = new WeakSet<Undo>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** A text box the person is in: keys there are theirs, and nothing may move under them. */
export const typing = (el: Element | null) => !!el?.matches('textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="range"])');
/** A menu or a box is open. */
export const covered = () => !!document.querySelector('[role="menu"], [role="listbox"], [role="dialog"][data-state="open"], [role="alertdialog"]');
const busy = () => covered() || (typing(document.activeElement) && Date.now() - typedAt < TYPING);
for (const t of ['keydown', 'input']) globalThis.document?.addEventListener(t, () => { typedAt = Date.now(); }, true);
const focusInBar = () => !!document.activeElement?.closest('[data-message-bar]');
const focusInBox = () => !!document.activeElement?.matches('[data-message-box]');
const held = () => {
  if (hovered) return true;
  if (!focusInBar()) return false;
  // Focus a click left behind does not hold the message; a selector the engine does not know (jsdom) holds it.
  try { return document.activeElement!.matches(':focus-visible'); } catch { return true; }
};
export const holdMessage = (on: boolean) => { hovered = on; };
let savedAt = -Infinity;
/** A Save was taken: a second tap aimed at it lands on what took its place, so the bar takes no press for this long. */
export const SAVE_HOLDS = 800;
/** Said of every Save that is taken, however it was pressed: the shortcuts read it too (`SAVED`). */
export const SAVED = 'jh-saved';
export const saveTaken = () => { savedAt = performance.now(); document.dispatchEvent(new Event(SAVED)); };
export const justSaved = () => performance.now() - savedAt < SAVE_HOLDS;

/** Whether the box holds words that are not saved. */
export const unsent = (b: MessageBox | undefined) => !!b && b.text.trim() !== b.saved.trim();

/** Saves of words still out, the latest by what it writes. */
const lanes = new Map<string, Promise<unknown>>();
/** Those waiting for the one before: a page being left sends them at once. */
const waiting = new Set<() => unknown>();
let leaving = false;
/** Refusals of words that newer ones have taken the place of: nothing is said of them. */
const outdated = new WeakSet<Error>();
/** Takes away messages whose words are not to be sent again. */
function drop(gone: (m: Message) => boolean) {
  queue = queue.filter((m) => !gone(m));
  if (!shown || !gone(shown)) return;
  shown = { ...shown, box: undefined };
  next();
}

/** Whether the message said under `id` is still showing or waiting its turn. */
export const isSaid = (id: string) => shown?.id === id || queue.some((m) => m.id === id);

/** Takes away the message said under `id`: what it says is out of date. Z keeps its Undo, as for one that timed out. */
export const unsay = (id: string) => drop((m) => m.id === id);

/** The words the person saved last win. `key` is what they are written to, one job's: a save waits for the one still out, and an older
 * one's failure goes, or is not said, so it is never sent again. */
export function saveWords<T>(key: string, send: () => Promise<T>): Promise<T> {
  let sent: Promise<T> | undefined;
  const go = () => { waiting.delete(go); return (sent ??= send()); };
  const before = leaving ? undefined : lanes.get(key);
  drop((m) => !!m.drops && m.box?.words === key && !m.box.replaced);
  if (before && !onlineManager.isOnline()) {
    // Never sent later (see query-client). The one still out is older than these words: its failure is not said.
    const older: Promise<unknown> = before.catch(() => undefined).finally(() => { if (lanes.get(key) === older) lanes.delete(key); });
    lanes.set(key, older);
    return Promise.reject(noAnswer());
  }
  if (before) waiting.add(go);
  const out: Promise<T> = (before ? before.then(go, go) : go()).catch((e: Error) => {
    if (lanes.get(key) !== out) outdated.add(e);
    throw e;
  });
  lanes.set(key, out);
  const end = () => { if (lanes.get(key) === out) lanes.delete(key); };
  void out.then(end, end);
  return out;
}

/** The words written to `key` were saved another way (the date box). A failed save of them stays, but nothing sends it again by itself:
 * only its Save does. One that holds those very words goes. */
export function savedElsewhere(key: string, words: string) {
  const mine = (m: Message) => !!m.drops && m.box?.words === key;
  drop((m) => mine(m) && m.box!.text.trim() === words);
  const kept = (m: Message) => (mine(m) ? { ...m, box: { ...m.box!, replaced: true } } : m);
  queue = queue.map(kept);
  if (!shown) return;
  shown = kept(shown);
  changed();
}

/** A message's box. `send` saves; where it is refused, `failed` and the reason are said in a message that holds the words again. */
export function messageBox({ send, failed, saved = '', ...b }: { words?: string; label: string; placeholder: string; maxLength?: number; saved?: string; failed: string; send: (text: string) => ReturnType<MessageBox['send']> }): MessageBox {
  const box: MessageBox = { ...b, id: `box-${++boxes}`, saved, text: saved, send: (text, of) => send(text).catch((e: Error) => {
    if (outdated.has(e)) drop((m) => m.id === box.id && !unsent(m.box));
    else if (!of || !takenBack.has(of)) toast.error(`${failed} ${e.message}`, { id: box.id, drops: true, box: { ...box, text, of } });
    throw e;
  }) };
  return box;
}

export function typeBox(text: string) {
  if (!shown?.box) return;
  shown = { ...shown, box: { ...shown.box, text, at: window.location.href, replaced: false } };
  changed();
}

/** Sends the box's words, once: the box goes with them. `asked`: by Enter or Save, so it says when it is done. `except`: a date box
 * is opening, and a failed save of what it writes is not sent again: its Save decides. */
export function sendBox(asked?: boolean, except?: string) {
  const m = shown;
  if (!m || !unsent(m.box) || (!asked && m.box!.replaced) || (!!m.drops && !!except && m.box!.words === except)) return;
  seen = 0;
  // A retry: the failure goes as it is sent, and the words stay on screen until they are saved or refused again.
  const retry = m.drops || (asked && m.error);
  shown = retry
    ? { ...m, id: m.box!.id, text: 'Saving…', error: false, refused: false, drops: false, box: { ...m.box!, saved: m.box!.text } }
    : { ...m, box: undefined };
  changed();
  const out = send(m, asked);
  // Sent again by itself, nothing is said once it is saved: "Saving…" goes, or says so where new words hold it.
  if (retry && !asked) void out?.then((ok) => {
    if (!ok || shown?.key !== m.key) return;
    if (!unsent(shown.box)) return next();
    shown = { ...shown, text: 'Saved.' };
    changed();
  });
}
function send(m: Message | null, asked?: boolean) {
  if (!m || !unsent(m.box) || (!asked && m.box!.replaced)) return;
  const box = m.box!, text = box.text.trim(), of = m.undo ?? box.of;
  // Said at once in the place of its own message; after anything newer, in its turn.
  const done = box.send(text, of).then((said) => {
    if (asked && !(of && takenBack.has(of))) said(shown?.key !== m.key);
    return true;
  }, () => false);
  if (!of) return done;
  const out = { box: { ...box, text }, done };
  saving.set(of, out);
  void done.then(() => { if (saving.get(of) === out) saving.delete(of); });
  return done;
}
// A reload or a closed tab: what is shown, and the failures waiting behind it. ponytail: relies on the save's `keepalive`; a browser killed
// outright loses the words.
globalThis.window?.addEventListener('pageshow', () => { leaving = false; });
globalThis.window?.addEventListener('pagehide', () => {
  leaving = true;
  waiting.forEach((go) => void go());
  sendBox();
  queue.forEach((m) => send(m));
  queue = queue.map((m) => ({ ...m, box: undefined }));
});

// ponytail: polled, not observed: a menu closing or focus leaving a box is looked for every quarter second.
function after(ms: number, f: () => void) { clearTimeout(timer); timer = setTimeout(f, ms); }
/** A message's time runs only while the person is free: not in a menu, a box or mid-typing, and not holding it. */
function tick() {
  if (!shown) return;
  // The person went elsewhere (another job, another page) with words unsent. A refused send waits for them instead.
  if (shown.box && !shown.drops && !focusInBox() && shown.box.at && shown.box.at !== window.location.href) sendBox();
  if (!(busy() || held() || unsent(shown.box))) seen += STEP;
  if (seen >= (shown.waits && !shown.undo && !shown.action && queue.length ? NEWS : Math.max(shown.box ? BOX_STAYS : STAYS, shown.duration ?? 0))) return next();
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
  // Words left in the one that goes are sent. A failed save's are dropped: it goes only when the person closes it.
  if (shown && !shown.drops && shown.key !== m?.key) void send(shown);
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
  if (o.undo && !undos.includes(o.undo)) { undos = undos.filter((u) => !u.alone); undos.push(o.undo); if (undos.length > DEPTH) undos.shift(); }
  if (m.id) queue = queue.filter((q) => q.id !== m.id);
  const same = !!m.id && shown?.id === m.id;
  // The same thing said again replaces its box: words not sent go on in the new one (another day picked), and with none they are dropped
  // (no follow-up takes no reason).
  if (same && shown!.box) {
    if (m.box && unsent(shown!.box)) m.box = { ...m.box, text: shown!.box.text, at: shown!.box.at };
    shown = { ...shown!, box: undefined };
  }
  const holds = !!shown?.error && !(shown.refused && !m.waits);
  // Nothing takes the box from under the person in it, and a failed save never takes the place of a box: what is typed there next would
  // go on to the job that failed.
  const wait = !same && (holds || (!!shown?.box && (focusInBox() || !!m.drops)) || (!!m.waits && (busy() || focusInBar() || !!(shown?.waits || shown?.undo || shown?.action))));
  if (!wait) {
    // A failed save takes the screen at once, but the Undo of the message it takes it from is kept for after.
    if (m.drops && !same && shown?.undo && !shown.error) queue.unshift({ ...shown, box: undefined });
    return show(m);
  }
  // Of the answers waiting, only the newest is still news; failures and background news all get their turn.
  if (!m.error && !m.waits) queue = queue.filter((q) => q.error || q.waits);
  queue.push(m);
  if (!shown) after(500, next);
}

export const toast = Object.assign((text: string, o: Options = {}) => push(text, o), {
  error: (text: string, o: Options = {}) => push(text, o, true),
  /** Takes away every message and forgets every Undo (tests). */
  dismiss: () => { queue = []; undos = []; undoing = false; shown = null; show(null); },
});

/** A setting was changed so that the app stops more: nothing may put it back by a press meant for something else. Its earlier Undos
 * go, and so does the one of a change still on its way (`undoEpoch`). */
export function forgetUndo(control: string) {
  epochs.set(control, undoEpoch(control) + 1);
  undos = undos.filter((u) => u.control !== control);
  changed();
}
const epochs = new Map<string, number>();
export const undoEpoch = (control: string) => epochs.get(control) ?? 0;

/** The message's X, or its action was taken. */
export const dismissMessage = () => next();

/** Takes back one decision, the newest by default. One at a time: a second press while it is out does nothing. A refusal drops that one
 * only; anything that may pass (the server away, a 5xx) keeps it, with Undo to try again. */
export function runUndo(u: Undo | undefined = undos.at(-1)) {
  const at = u ? undos.indexOf(u) : -1;
  if (undoing || !u || at < 0) return;
  undoing = true;
  undos.splice(at, 1);
  // What was typed about the decision goes with it, a failed save of it too, and comes back if it cannot be taken back.
  const failedSave = (m: Message) => !!m.drops && m.box?.of === u;
  const held = [shown, ...queue].find((m) => m && (m.undo === u || failedSave(m)) && m.box)?.box;
  const stale = shown && failedSave(shown) ? shown.key : undefined;
  // A message still waiting to say what is now taken back is not said.
  queue = queue.filter((q) => !failedSave(q) && !(q.undo === u && !q.error));
  if (shown?.box && (shown.undo === u || failedSave(shown))) shown = { ...shown, box: undefined };
  changed();
  const done = () => { undoing = false; };
  // What the Undo just did is shown at once. A refusal, or its own earlier failure, goes; another failure comes back after.
  const say = (text: string, undo: Undo | undefined, error?: boolean, refused?: boolean, box?: MessageBox) => {
    done();
    if (shown?.error) {
      if (shown.key !== stale) {
        if (!shown.refused && shown.undo !== u) queue.unshift(shown);
        else void send(shown);
      }
      shown = null;
    }
    push(text, { undo, box }, error, refused);
  };
  // Words still being saved are waited for: the save must not land on what is taken back.
  takenBack.add(u);
  const out = saving.get(u);
  let lost = held;
  void (out ? out.done.then((ok) => { if (!ok) lost = out.box; return u.run(); }) : u.run()).then(
    (v) => (v === SAID ? done() : say(typeof v === 'string' ? v : u.said, undos.at(-1))),
    (e: Error) => {
      takenBack.delete(u);
      const refused = e instanceof ApiError && e.status < 500;
      if (!refused) undos.splice(at, 0, u);
      // The decision stands, so words not saved are still about it: they go when their message goes, like any others.
      say(`${u.failed} ${e.message === 'Nothing to undo.' ? 'It has changed since.' : e.message}`, refused ? undefined : u, true, refused, unsent(lost) ? { ...lost!, of: u, at: window.location.href } : undefined);
    },
  );
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useMessage = () => useSyncExternalStore(subscribe, () => shown);
/** Whether the message's Undo can still be pressed. */
export const useCanUndo = (u: Undo | undefined) => useSyncExternalStore(subscribe, () => !!u && (undos.includes(u) || undoing));
/** Whether Z would take a step back now: what `runUndo` with no answer of its own checks. */
export const undoRuns = () => !undoing && undos.length > 0;
