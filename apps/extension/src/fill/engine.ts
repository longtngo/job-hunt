// One fill run in one document, as logic only (design §4 "Extension", I7, I8, I11, I14, I15, I16). The page, the app and
// the worker are all behind `io`. No value of the user goes into a report.
import type { FileRef, FillField, FillItem, FillReply, LeftWhy } from '@jh/shared';
import type { Field, Gap } from '@jh/shared/form-scan';
import { namesResume, neverSaved } from '@jh/shared/private-answers';
import type { NotedAnswer } from '../messages';
import type { AskResult } from './api';
import { canReturn, opens } from './choice';
import type { held } from '../content/submit-guard';
import type { idle, TopIdle } from './dropdown';
import type { Read, ReadWhat } from './read-form';
import type { PollReply } from './runs';
import type { gave, gestureSince, locate, readBack, readFields, restore, Target, touched, writeField } from './write';

const POLL_MS = 2_000;
const MAX_FAILED = 5;
/** After the last item landed: above the app's own 240 s. */
const WAIT_MS = 300_000;
/** A timer that came back this late slept: what failed before it says nothing now. */
const SLEPT_MS = 5 * POLL_MS;
/** How long a write that is `busy` is tried again, and how far apart. All dropdowns share one such clock. */
const BUSY_MS = 60_000;
const BUSY_GAP_MS = 1_000;
const RESCAN_MS = 500;
/** Revealed questions sent without a press: at most this many asks and fields. */
const AUTO_ASKS = 3;
const AUTO_FIELDS = 10;
/** A restore that failed may have met the person in the field: each further try waits for `idle` first. */
const TRIES = 3;
/** Questions gone from the page that are still known. */
const GONE_KEPT = 100;
/** The app takes 2 MB. */
const MAX_BODY = 1_800_000;

export type EntryState = 'yours' | 'ai' | 'checked' | 'edited' | 'typed' | 'left' | 'writing' | 'cleared' | 'draft' /* written with the context folders: not in the page until the person says so (backlog 300) */ | 'stuck' /* a question the reader saw and could not read (backlog 5) */ | 'unread';
/** Why an ask was not taken, as said under its fields. */
type Unsent = 'unreached' | 'app-busy' | 'app-old' | 'app-failed';
const UNSENT: Record<string, Unsent> = { busy: 'app-busy', 'old-app': 'app-old', failed: 'app-failed' };
export type Entry = {
  id: string;
  label: string;
  required: boolean;
  state: EntryState;
  /** A `LeftWhy`, or 'stopped', 'more' (waits for `more`), 'new' (not looked at yet). */
  why?: LeftWhy | 'stopped' | 'more' | 'new' | 'cant-read' | Unsent;
  quote?: string;
  /** What an AI answer rests on; 'saved': the user's saved answer to the question `saved`. */
  basis?: Extract<FillItem, { state: 'fill' }>['basis'];
  saved?: string;
  /** The self-ID answer an AI answer was matched from. Never in a report. */
  answer?: string;
  long: boolean;
  /** A `stuck` AI answer the user has not checked. */
  unchecked?: boolean;
  /** A draft written from the resume and the job post. */
  essay?: boolean;
  /** `writing` for a Clear: it is being taken out. */
  taking?: boolean;
  /** `unread`: the AI is reading it. */
  reading?: boolean;
  /** The draft written with the context folders. It stays while the one from the resume alone stands in its place. */
  draft?: { value: string; files: FileRef[] };
  /** The person's Fill it in put it there, as it was or changed by them. */
  approved?: 'as-is' | 'edited';
};

/** What a reading by the AI is for (backlog 5): what the code missed; `more`: Something is missing; `one`: the question pointed at; `page`: no form was found. */
export type Look = 'auto' | 'more' | 'one' | 'page';
/** The reading as the panel shows it. `note`: what the last one came to, `n` questions; `link`: the button that asks for another. */
export type AiView = {
  busy?: Look | 'point';
  note?: 'read' | 'found' | 'none' | 'one' | 'already' | 'left' | 'refused' | 'cant' | 'stopped' | 'stopped-more' | 'stopped-page' | 'failed' | 'limit' | 'long' | 'page';
  n?: number;
  link?: 'missing' | 'point';
};

/** What we wrote into an element, as its run left it, for a later run in the same document. */
export type Kept = Pick<Rec, 'wrote' | 'was' | 'item' | 'at' | 'doubt'> & { entry: Entry; page: string };

export type EngineIo = {
  /** Runs a reading of many fields that changes nothing, with one search of the page for all of them. */
  once?: <T>(read: () => T) => T;
  /** By element, for the life of the document: a later run takes its own writes up again. */
  memory?: Pick<WeakMap<Element, Kept>, 'get' | 'set' | 'delete'>;
  readFields: typeof readFields;
  /** What the last read of the page saw asked and could not read, without those the person has answered since. */
  gaps?: () => Gap[];
  /** The first element of the field that carries this id. */
  element: (id: string) => Element | undefined;
  /** Which element a question is, for one whose element is gone. */
  locate: typeof locate;
  /** One reading by the AI. Without it there is none (LinkedIn). */
  read?: (what: ReadWhat, signal: AbortSignal) => Promise<Read>;
  /** The questions a reading may still answer, and whether one was read for in vain. */
  worth?: () => string[];
  cantRead?: (id: string) => boolean;
  /** The 5 s after the person's press on a button of the page. */
  held: typeof held;
  writeField: typeof writeField;
  readBack: typeof readBack;
  /** The person's own key or click in the field since a moment (`performance.now`). */
  touched: typeof touched;
  /** The person entered or picked a value in the field since then. */
  gave: typeof gave;
  /** The person did anything on the page since then. */
  gestureSince: typeof gestureSince;
  restore: typeof restore;
  idle: typeof idle;
  topIdle?: TopIdle;
  /** `resume`: with the first ask after the page's job changed, whether the last file is out of the form. */
  ask: (fields: FillField[], resume?: 'out' | 'stuck') => Promise<AskResult | undefined>;
  poll: () => Promise<PollReply | undefined>;
  /** That essay of that ask again, without the context folders. */
  plain?: (run: string, field: string) => Promise<FillReply | undefined>;
  stop: () => unknown;
  report: (state: Record<string, unknown>) => unknown;
  wait: (ms: number) => Promise<void>;
  clock: () => number;
  /** The page's posting, or its urlKey. */
  page: () => string;
  /** A submit of the person's own went through since this run began. */
  sent?: () => boolean;
};

/** The states in which a field holds what we wrote. */
const OURS = new Set<EntryState>(['yours', 'ai', 'checked', 'stuck']);
const isOpen = (e: Entry) => e.state === 'left' || e.state === 'cleared';
const toCheck = (e: Entry) => e.state === 'ai' || !!e.unchecked;
/** Nothing of ours is in the field yet: what stands in it is the person's. */
const waitsOnPerson = (r: { entry: Entry }) => r.entry.state === 'draft';
/** The kinds whose words can be written again; a checkbox or a dropdown only when they are one of its options. */
const AGAIN = new Set<Field['kind']>(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea']);

export function counts(entries: Entry[]): { check: number; left: number; optional: number; writing: number; unread?: number; approve?: number } {
  const n = (test: (e: Entry) => boolean) => entries.filter(test).length;
  const unread = n((e) => e.state === 'unread');
  const approve = n((e) => e.state === 'draft');
  return {
    check: n(toCheck),
    left: n((e) => e.required && isOpen(e)),
    optional: n((e) => !e.required && isOpen(e)),
    writing: n((e) => e.state === 'writing'),
    ...(unread && { unread }),
    ...(approve && { approve }),
  };
}

export const allChecked = (entries: Entry[]): boolean => {
  const c = counts(entries);
  return c.check + c.left + c.writing + (c.unread ?? 0) + (c.approve ?? 0) === 0;
};

type Rec = {
  entry: Entry;
  t: Target;
  /** Vanished from the page: not listed, kept so the same element is never a new question. */
  gone?: boolean;
  /** The run that holds it, and the id it was sent under. */
  run?: string;
  sentId?: string;
  /** Its answer is here and on its way into the page. */
  queued?: boolean;
  item?: FillItem;
  /** What the page showed after our write, and before it. */
  wrote?: string;
  was?: string;
  /** Its state when it was cleared: 'edited' means the words taken out are the person's (`theirs`). */
  before?: EntryState;
  theirs?: string;
  /** The element of our last write: what the person did to it counts after a redraw too. */
  on?: Element;
  /**
   * What the person does after this moment (`performance.now`) is after our last write: its start for a plain field,
   * whose read-back they can type into; its end for a dropdown, which may have waited long; the end of a take-out.
   */
  at?: number;
  /** It shows other words than ours, and whose they are cannot be told: stays to check, and is not taken out. */
  doubt?: boolean;
  /** The form it stood in when it was first seen. */
  form?: Element | null;
  /** A dropdown that waits to be picked. */
  waits?: boolean;
  /** When the write that is under way began (`performance.now`). */
  under?: number;
  /** How many writes it has had: a Clear from before the last one is over. */
  writes?: number;
  /** Clears and Undos on their way: each says whether it is still wanted. */
  taking?: (() => boolean)[];
};

export type Noted = { answers: NotedAnswer[]; selfId: number; file?: { name: string; ours?: true } };
/** A field's final answer as a person reads it. */
function shownValue(f: Field): string {
  if (f.chosen) return f.chosen.filter((c) => c !== '' && c !== f.placeholder).join(', ');
  // A box alone: its label is what was agreed to.
  if (f.kind === 'checkbox') return f.formValue || f.value ? 'Yes' : '';
  return f.value || (f.kind === 'file' ? '' : f.formValue);
}

export type Whose = 'ours' | 'theirs' | 'doubt';
/**
 * Whose the value of a field is, the one rule for every kind of field, also after a redraw (ruling O4b). `same`: our
 * very words. `gave`: the person entered or picked a value in the field since our write. `inField`: they did anything in
 * it, a key too. `acted`: they did anything anywhere on the page since. In doubt nothing is deleted and nothing hidden.
 */
export function whose({ same, gave, inField, acted }: { same: boolean; gave: boolean; inField: boolean; acted: boolean }): Whose {
  if (gave || (!same && inField)) return 'theirs';
  return same || !acted ? 'ours' : 'doubt';
}

/**
 * The kinds the person cannot change without a key or a click we hear on the element: what a write that is still under
 * way shows is taken for ours only there, or when it is our very words.
 */
const HEARD = new Set<Field['kind']>(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'radio', 'checkbox', 'buttons']);
/** The mark our answer gets. */
const markOf = (r: Pick<Rec, 'item'>): EntryState => (r.item?.state === 'fill' && r.item.from === 'ai' ? 'ai' : 'yours');
/** A label the reader cut, and lists dropped largest first until the body fits, are marked `cut`. */
function fit(fields: Field[]): FillField[] {
  const out: FillField[] = fields.map((f) => (f.label.length >= 300 ? { ...f, cut: true } : f));
  const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  while (size(out) > MAX_BODY) {
    const sizes = out.map((f) => (f.options.length ? size(f.options) : 0));
    const i = sizes.indexOf(Math.max(...sizes));
    if (!sizes[i]) break;
    out[i] = { ...out[i], options: [], cut: true };
  }
  return out;
}

export function createEngine(io: EngineIo) {
  const recs: Rec[] = [];
  const once = io.once ?? (<T>(read: () => T) => read());
  /** Ends what waits to take a value out, once this run is left behind. */
  let takeStop = new AbortController();
  let page: string | undefined;
  /** Changes on Stop, Undo and a new page: what was on its way then is dropped. */
  let gen = 0;
  let over: 'stopped' | 'undone' | 'next-page' | 'no-form' | 'sent' | undefined;
  /** Why the open answers have none: nothing is sent by itself. */
  let failure: 'ai-failed' | Unsent | undefined;
  /** The person's send went through and what was asked about cannot be seen: the bar goes, until it can. */
  let away = false;
  /** The app was not reached, or would not take the ask: what it said. It names the run only while nothing of ours is in. */
  let down: string | undefined;
  /** The job's post is being read and the app does not answer just now. */
  let silent = false;
  const live = new Set<string>();
  let asking = 0;
  /** When the app last answered; 0: never. */
  let landed = 0;
  let undoing = 0;
  /** Ends the waits in dropdown.ts: on Stop, at the end of the run, and when the dropdowns' clock runs out. */
  let boxStop = new AbortController();
  let due = 0;
  let watching = false;
  let polling = -1;
  let autoAsks = 0;
  let autoFields = 0;
  /** An ask's essays were written without the folders, which could not be read. */
  let foldersFailed = false;
  /** The draft whose tag on the field was pressed; `n` tells one press from the next. */
  let shown: { id: string; n: number } | undefined;
  let job: FillReply['job'] = null;
  let maybe: FillReply['maybe'];
  /** The app answered for this page and named no job: every form of it can be linked from the panel (backlog 303). */
  let noJob = false;
  /** Which resume the newest ask used, or what it asks about it. */
  let resume: FillReply['resume'];
  /** The page's job changed and the file of the one before would not come out. */
  let stuckFile = false;
  /** A relink that has not ended, and whether a job's own resume is to come out by it. */
  let swapDue: boolean | undefined;
  /** What the next ask says of that file. */
  let fileNow: 'out' | 'stuck' | undefined;
  /** The job post a press asked the app to read: under way, or given up on. */
  let post: 'reading' | 'failed' | undefined;
  /** The reading that is under way, and what ends it. */
  let looking: Look | undefined;
  let lookStop = new AbortController();
  let pointing = false;
  let note: { k: NonNullable<AiView['note']>; ids?: string[] } | undefined;
  /** The last one, for Try again. None by itself after a Stop, a failure or a refusal. */
  let last: { look: Look; at?: Element } | undefined;
  let noAuto = false;
  let soon = false;
  /** Lists that are opened for their choices before they are questions. */
  let opening: { id: string; label: string; required: boolean }[] = [];
  let pressed = false;
  let limit = false;
  const inflight = new Set<Promise<unknown>>();
  let queue: Promise<unknown> = Promise.resolve();

  /** An entry that waits for its Clear says so. */
  let gaps: Gap[] = [];
  let worth = new Set<string>();
  const entries = (): Entry[] =>
    recs
      .filter((r) => !r.gone)
      .map((r) =>
        r.taking?.some((wanted) => wanted())
          ? { ...r.entry, state: 'writing' as const, unchecked: undefined, taking: true }
          : { ...r.entry },
      )
      .concat(gaps.map(({ id, label, required }) =>
        io.cantRead?.(id) ? { id, label, required, state: 'left' as const, why: 'cant-read' as const, long: false }
          : { id, label, required, state: 'unread' as const, long: false, ...(looking && worth.has(id) && { reading: true }) }))
      .concat(opening.map((o) => ({ ...o, state: 'unread' as const, long: false, reading: true })));
  const moved = () => io.page() !== page;
  const rec = (id: string) => recs.find((r) => !r.gone && r.entry.id === id);
  /** The person's words stand there, and could be put back once taken out. */
  function changed(r: Rec): boolean {
    if (r.gone || r.entry.state !== 'edited') return false;
    const { kind, options } = r.t.field;
    const now = io.readBack(r.t);
    // A list is written by its options only: other words could not be put back.
    return !!now && (AGAIN.has(kind) || ((kind === 'select' || kind === 'checkbox' || kind === 'combobox') && options.filter((o) => o === now).length === 1));
  }

  /** Ours is remembered for the next run; what the user made theirs is forgotten. */
  function remember(): void {
    for (const r of recs) {
      const { state } = r.entry;
      if (r.wrote && OURS.has(state))
        io.memory?.set(r.t.el, { entry: { ...r.entry }, wrote: r.wrote, was: r.was, item: r.item, at: r.at, doubt: r.doubt, page: page! });
      else if (state !== 'writing') io.memory?.delete(r.t.el);
    }
  }

  /** An element that still shows what an earlier run wrote keeps its state: not asked again, and ours to take out. */
  function takeUp(f: Field, el: Element, { entry, page: at, ...ours }: Kept): void {
    const taken: Entry = { ...entry, id: f.id, label: f.label, required: f.required };
    // "Checked" holds only for the job and the question it was checked for.
    if ((at !== page || entry.label !== f.label) && markOf(ours) === 'ai') {
      if (taken.state === 'checked') taken.state = 'ai';
      if (taken.state === 'stuck') taken.unchecked = true;
    }
    recs.push({ entry: taken, t: { el, field: f }, on: el, form: el.closest?.('form'), ...ours });
  }

  function emit(): void {
    remember();
    gaps = io.gaps?.() ?? [];
    worth = new Set(io.worth?.() ?? []);
    const list = entries();
    const left = (why: Entry['why']) => list.some((e) => e.why === why);
    // What stands in the fields, not how the last ask went: with an answer of ours in, the bar stays.
    const holds = recs.some((r) => !r.gone && r.wrote !== undefined && (OURS.has(r.entry.state) || r.entry.state === 'edited'));
    const ended = (!landed && !holds && down) || (left('stopped') ? 'stopped' : left('ai-failed') ? 'ai-failed' : 'done');
    const writing = list.some((e) => e.state === 'writing');
    // The form is no longer there: nothing to check, and nothing to send.
    const vanished = recs.length > 0 && !writing && over !== 'next-page' && (recs.every((r) => r.gone) || recs.every((r) => !r.t.el.isConnected));
    const running = over === 'undone' && undoing ? 'undoing' : (over ?? (writing || looking === 'page' ? 'working' : !recs.length ? 'stopped' : ended));
    const name = vanished || away || over === 'sent' ? 'gone' : running;
    // What of the resume the app used stands in the form: nothing of it is said when the app says nothing.
    const inForm = resume ? resumeIn() : undefined;
    io.report({
      name,
      ...(down && { down }),
      ...(silent && { away: silent }),
      ...(holds && { filled: true }),
      took: recs.some((r) => r.before !== undefined),
      changed: over === 'undone' ? recs.filter(changed).length : 0,
      counts: counts(list),
      more: list.filter((e) => e.why === 'more').length,
      entries: list.map(({ id, label, required, state, why, long, unchecked, basis, taking, reading, draft, approved }) => ({ id, label, required, state, why, long, unchecked, basis, taking, reading, draft, approved })),
      ...(foldersFailed && { foldersFailed }),
      ...(shown && { show: shown }),
      ...(io.read && { ai: aiView() }),
      ...(job && { job }),
      ...(maybe && { maybe }),
      ...(noJob && { noJob: true }),
      ...(post && { post }),
      ...(resume && { resume }),
      ...(inForm && { resumeIn: inForm }),
      ...(stuckFile && { stuckFile }),
    });
  }

  function set(r: Rec, state: EntryState, why?: Entry['why']): void {
    r.entry.state = state;
    r.entry.why = why;
    r.entry.unchecked = undefined;
  }

  /** Taken out of the field. `words`: the person's own (`before` is then 'edited'), for Put back. */
  function cleared(r: Rec, before: EntryState, words?: string): void {
    if (words !== undefined) r.theirs = words;
    r.before = before;
    r.at = performance.now();
    set(r, 'cleared');
  }

  /** An answer given up on: one on its way back stays cleared, so Put back is still there. */
  function giveUp(r: Rec, why: Entry['why']): void {
    if (r.before === undefined) set(r, 'left', why);
    else set(r, 'cleared');
  }

  /** The run is over: nothing more is asked or written. */
  function halt(name: NonNullable<typeof over>): void {
    const running = live.size > 0 || asking > 0;
    over = name;
    gen++;
    endLook(name === 'stopped' ? 'stopped' : undefined);
    live.clear();
    post = down = undefined;
    silent = false;
    dropBoxes();
    for (const r of recs) if (r.entry.state === 'writing') giveUp(r, 'stopped');
    if (running) io.stop();
    emit();
  }
  // After the person's own send, a new address is where the send led.
  const newPage = () => halt(io.sent?.() ? 'sent' : 'next-page');

  function dropBoxes(): void {
    boxStop.abort();
    boxStop = new AbortController();
  }

  const waiting = () => recs.filter((r) => r.waits && r.entry.state === 'writing');

  /** All dropdowns that wait share one clock, started by the first and again by each pick that was tried. */
  function waitBox(r: Rec): void {
    if (!waiting().some((o) => o !== r)) due = io.clock() + BUSY_MS;
    r.waits = true;
    void watch();
  }

  async function watch(): Promise<void> {
    if (watching) return;
    watching = true;
    while (waiting().length) {
      await io.wait(BUSY_GAP_MS);
      expire();
    }
    watching = false;
  }

  /** The clock ran out: they are left together. */
  function expire(): void {
    const late = waiting();
    if (!late.length || io.clock() < due) return;
    dropBoxes();
    for (const r of late) giveUp(r, 'busy');
    emit();
  }

  /** The AI part is over, or the app is gone: what has no answer yet is left. */
  function failAi(why: NonNullable<typeof failure> = 'ai-failed'): void {
    failure = why;
    live.clear();
    for (const r of recs) if (r.entry.state === 'writing' && !r.queued) set(r, 'left', why);
  }

  function add(f: Field, el: Element, state: EntryState, why?: Entry['why']): void {
    recs.push({ entry: { id: f.id, label: f.label, required: f.required, state, why, long: f.kind === 'textarea' }, t: { el, field: f }, form: el.closest?.('form') });
  }

  /**
   * Whose what the field shows is now. Unless it is the person's, it becomes `wrote`, and `doubt` says whether it may be
   * taken out. After a Clear only our very words are ours again.
   */
  function judge(r: Rec): Whose {
    const now = io.readBack(r.t);
    if (r.at === undefined || (!now && now !== r.wrote)) return 'theirs';
    const answer = r.item?.state === 'fill' ? r.item.value : r.item?.state === 'file' ? r.item.name : undefined;
    const same = now === r.wrote || now === answer;
    if (!same && (answer === undefined || r.before !== undefined || r.entry.state === 'cleared')) return 'theirs';
    // The element we wrote too: a redraw leaves the record of what they did on the old one.
    const ats = r.on && r.on !== r.t.el ? [r.t, { ...r.t, el: r.on }] : [r.t];
    const at = r.at;
    const found = whose({ same, gave: ats.some((t) => io.gave(t, at)), inField: ats.some((t) => io.touched(t, at)), acted: io.gestureSince(at) });
    if (found === 'theirs') return found;
    // What they checked is not what it shows now.
    if (now !== r.wrote) {
      if (r.entry.state === 'checked') r.entry.state = 'ai';
      else if (r.entry.state === 'stuck' && markOf(r) === 'ai') r.entry.unchecked = true;
    }
    r.wrote = now;
    if (now === answer) r.doubt = undefined;
    else if (!same) {
      r.doubt = found === 'doubt';
    }
    return r.doubt ? 'doubt' : 'ours';
  }

  /** What the field holds now says what the entry is, for what the user does without leaving a field. */
  function settle(r: Rec, f: Field): void {
    const s = r.entry.state;
    const value = r.wrote === undefined ? f.value : io.readBack(r.t);
    if (s === 'left' || s === 'cleared') {
      if (f.value === '' && (r.at === undefined || value === '')) return;
      set(r, judge(r) === 'theirs' ? 'typed' : markOf(r));
    } else if (s === 'draft') {
      if (value !== '') set(r, 'typed');
    } else if (s === 'yours' || s === 'ai' || s === 'checked' || s === 'edited' || s === 'typed' || s === 'stuck') {
      if (value === '') set(r, 'left');
      else if (OURS.has(s)) judge(r);
    }
  }

  /** The page as it is now against what is listed: the same element, else the one write.ts finds for it, else gone. */
  const reconcile = () => once(redraw);
  function redraw(): void {
    const all = io.readFields();
    const read = all.flatMap((f) => {
      const el = io.element(f.id);
      return el ? [{ f, el }] : [];
    });
    const holder = (el: Element) => recs.find((r) => r.t.el === el);
    for (const r of recs) {
      if (r.t.el.isConnected) continue;
      const t = { ...r.t };
      if (typeof io.locate(t, all) !== 'string' && !holder(t.el)) r.t.el = t.el;
    }
    // An answer the user has not checked, on a new element we cannot tell: it stays to be checked.
    for (const { f, el } of read) {
      if (holder(el)) continue;
      const r = recs.find(
        (o) =>
          !o.t.el.isConnected &&
          toCheck(o.entry) &&
          o.t.field.kind === f.kind &&
          (o.t.field.label === f.label || (!!f.name && o.t.field.name === f.name)) &&
          io.readBack({ el, field: f }) === o.wrote,
      );
      if (r) r.t = { el, field: f };
    }
    const unknown = read.filter((x) => !holder(x.el));
    for (const r of recs) {
      const x = read.find((o) => o.el === r.t.el);
      if (!x) {
        // A file the page took away still shows its name: that one stays listed.
        r.gone = !(r.wrote !== undefined && io.readBack(r.t) === r.wrote);
        continue;
      }
      r.gone = false;
      Object.assign(r.entry, { id: x.f.id, label: x.f.label, required: x.f.required });
      // A pending answer stays with the question it was asked for (I14).
      if (r.entry.state !== 'writing' && (r.wrote === undefined || (r.entry.state === 'edited' && x.f.value) || io.readBack(r.t) === r.wrote))
        // A dropdown read again may bring no options: those an earlier read gave stay.
        r.t.field = x.f.kind === 'combobox' && !x.f.options.length ? { ...x.f, options: r.t.field.options } : x.f;
      settle(r, x.f);
    }
    // A gone question is kept, so that the same one back (a form in steps) is not asked again. The oldest beyond
    // GONE_KEPT leave, or a page that keeps replacing its questions grows the list for ever.
    let spare = recs.filter((r) => r.gone).length - GONE_KEPT;
    for (let i = 0; spare > 0 && i < recs.length; i++) {
      const r = recs[i];
      if (!r.gone || r.wrote !== undefined || r.t.el.isConnected || r.entry.state === 'writing') continue;
      recs.splice(i--, 1);
      spare--;
    }
    // What the AI found is taken up when its reading ends (`take`).
    for (const x of unknown) if (x.f.required && !(looking && x.f.found)) add(x.f, x.el, x.f.value ? 'typed' : 'left', x.f.value ? undefined : 'new');
  }

  function apply(reply: FillReply): void {
    job = reply.job;
    maybe = reply.maybe;
    // What the app says of the page's job is what the panel goes by, whatever else this reply brought.
    noJob = !reply.job;
    foldersFailed ||= !!reply.foldersFailed;
    const done = !reply.items.some((i) => i.state === 'pending');
    // A country's list may bring other lists with it (BambooHR's states): it goes first.
    const first = (r: Rec) => Number(!!r.t.field.found && opens(r.t.field) && /\bcountry\b/i.test(r.entry.label));
    for (const r of [...recs].sort((a, b) => first(b) - first(a))) {
      if (r.run !== reply.id || r.entry.state !== 'writing' || r.queued) continue;
      const item = reply.items.find((i) => i.id === r.sentId);
      if (item?.state === 'pending') {
        if (item.essay) r.entry.long = r.entry.essay = true;
        continue;
      }
      landed = io.clock();
      if (!item) set(r, 'left', 'ai-failed');
      else if (item.state === 'left') set(r, 'left', item.why);
      else if (item.state === 'keep') set(r, 'typed');
      // Never written from here: only the person's Fill it in does that (`approve`).
      else if (item.state === 'draft') {
        set(r, 'draft');
        Object.assign(r.entry, { essay: true, draft: { value: item.value, files: item.files } });
      }
      else {
        r.queued = true;
        r.item = item;
        if (item.state === 'fill') Object.assign(r.entry, { quote: item.quote, basis: item.basis, saved: item.saved, answer: 'answer' in item ? item.answer : undefined });
        void write(r, item, gen);
      }
    }
    if (done) live.delete(reply.id);
    // A job the app had not read yet when the fill started: waited for as one just added.
    if (post === undefined && job?.read === 'reading' && recs.some((r) => !r.gone && r.entry.why === 'needs-job')) void readPost();
  }

  /** Plain fields one at a time; dropdowns wait in dropdown.ts. */
  function inTurn<T>(box: boolean, run: () => Promise<T>): Promise<T> {
    if (box) return run();
    const turn = queue.then(run);
    queue = turn;
    return turn;
  }

  /**
   * One write, tried again while `busy`. Dropdowns wait for quiet in their own queue (dropdown.ts) so they are not in
   * ours: a box that waits for the user holds back no other field.
   */
  async function write(r: Rec, item: FillItem, g: number): Promise<void> {
    const box = opens(r.t.field);
    r.writes = (r.writes ?? 0) + 1;
    // Put back of the person's own words: they stay theirs, and are kept until they stand in the field.
    const theirs = r.before === 'edited';
    const { signal } = boxStop;
    const dropped = () => g !== gen || (box && signal.aborted);
    if (box) waitBox(r);
    const deadline = io.clock() + BUSY_MS;
    const attempt = async () => {
      if (dropped() || r.entry.state !== 'writing') return undefined;
      // No await between this check and the write.
      if (moved()) return void newPage();
      try {
        const was = r.was;
        r.was = io.readBack(r.t);
        r.under = performance.now();
        const result = await io.writeField(r.t, item, io.topIdle, signal);
        // Nothing touched, and after a write of ours: what stood there before that one still counts, not our own text.
        if (result === 'busy' && r.at !== undefined) r.was = was;
        const stays = result === 'ok' || result === 'doubt';
        if (stays && !theirs) r.wrote = io.readBack(r.t);
        // The others touched nothing of the field.
        if (stays || result === 'refused' || result === 'gone')
          [r.at, r.on, r.doubt] = [box ? performance.now() : r.under, r.t.el, result === 'doubt' || undefined];
        return result;
      } catch {
        return 'refused' as const;
      }
    };
    for (;;) {
      const turn = inTurn(box, attempt);
      inflight.add(turn);
      const result = await turn;
      r.under = undefined;
      inflight.delete(turn);
      // From before a Stop or Undo: only that it did write still counts. The field may be in a new ask by now.
      if (dropped() && result !== 'ok' && result !== 'doubt') return;
      if (result === undefined) break;
      // N4: it was tried, through or not. `busy` was not, or the person's presence would restart it for ever.
      if (box && result !== 'busy') due = io.clock() + BUSY_MS;
      if (result === 'ok' || result === 'doubt') {
        set(r, theirs ? 'edited' : result === 'ok' && (r.before === 'checked' || r.entry.approved) ? 'checked' : markOf(r));
        r.before = undefined;
        break;
      }
      if (result !== 'busy') {
        if (theirs) set(r, 'cleared');
        else set(r, 'left', result === 'refused' ? 'refused' : 'not-seen');
        break;
      }
      const value = r.wrote === undefined ? io.readFields().find((f) => f.id === r.entry.id)?.value : io.readBack(r.t);
      if (value) {
        // What we wrote ourselves is not the user's.
        set(r, judge(r) === 'theirs' ? 'typed' : markOf(r));
        break;
      }
      if (!box && io.clock() >= deadline) {
        giveUp(r, 'busy');
        break;
      }
      // A plain field put back waits for no quiet: `writeField` itself says busy under the hold.
      if (box || r.before === undefined) await Promise.race([io.idle(io.topIdle), io.wait((box ? due : deadline) - io.clock())]);
      await io.wait(BUSY_GAP_MS);
    }
    r.queued = false;
    emit();
    if (inflight.size || g !== gen) return;
    // Not awaited: `putBack` is done when its writes are.
    void io.wait(RESCAN_MS).then(() => {
      if (!inflight.size && g === gen) refresh();
    });
  }

  /** The reading as it stands. */
  function aiView(): AiView {
    const busy = pointing ? 'point' as const : looking;
    const out: AiView = { ...(busy && { busy }) };
    if (note) {
      const of = (note.ids ?? []).flatMap((id) => rec(id) ?? []);
      const open = (r: Rec) => isOpen(r.entry) || r.entry.state === 'writing';
      out.note = note.k;
      if (note.k === 'found') out.n = of.length;
      if (note.k === 'read') out.n = of.filter((r) => !open(r)).length;
      if (note.k === 'one' && of[0]) {
        const { state, why } = of[0].entry;
        if (state === 'writing') [out.busy, out.note] = ['one', undefined];
        else if (isOpen(of[0].entry)) out.note = why === 'refused' ? 'refused' : 'left';
      }
      // Nothing of it was filled: the counts say what is left.
      if (note.k === 'read' && !out.n) delete out.note;
    }
    if (!out.busy && !limit && !['stopped', 'stopped-page', 'failed'].includes(out.note ?? '')) out.link = pressed ? 'point' : 'missing';
    return out;
  }

  /** Ends the reading under way. `stopped`: the person did. */
  function endLook(why?: 'stopped'): void {
    pointing = false;
    if (!looking) return;
    lookStop.abort();
    note = why && { k: looking === 'page' ? 'stopped-page' : looking === 'auto' ? 'stopped' : 'stopped-more' };
    looking = undefined;
    opening = [];
    noAuto = true;
    // The lists it had yet to open are questions nobody read.
    if (!moved()) io.readFields();
  }

  /** New questions in the form's own order, and their answers asked for. */
  async function take(ids: string[], g: number): Promise<void> {
    if (!ids.length || g !== gen) return;
    for (const f of io.readFields()) {
      const el = ids.includes(f.id) ? io.element(f.id) : undefined;
      if (!el || recs.some((r) => r.t.el === el)) continue;
      // A list that would not open has no choices to answer with.
      add(f, el, f.value ? 'typed' : 'left', f.value ? undefined : f.drawn && !f.options.length ? 'cant-read' : 'new');
      const at = recs.findIndex((r) => r.t.el !== el && el.compareDocumentPosition?.(r.t.el) & 4 /* follows */);
      if (at >= 0) recs.splice(at, 0, recs.pop()!);
    }
    reconcile();
    const fresh = recs.filter((r) => !r.gone && ids.includes(r.entry.id) && r.entry.why === 'new');
    if (fresh.length) await send(fresh);
  }

  /** One reading by the AI, and the answers of what it finds. */
  async function look(kind: Look, at?: Element): Promise<void> {
    if (!io.read || looking || dead()) return;
    if (moved()) return newPage();
    const g = gen;
    const { signal } = (lookStop = new AbortController());
    last = { look: kind, at };
    [looking, note, pointing] = [kind, undefined, false];
    if (kind !== 'auto') pressed = true;
    emit();
    const r: Read = await io.read({ ...(kind === 'one' && { one: true as const, at }), ...(kind === 'more' && { more: true as const }) }, signal).catch(() => ({ ok: false, why: 'failed' }));
    // A Stop has said so itself.
    if (signal.aborted) return;
    if (!r.ok) {
      looking = undefined;
      noAuto = true;
      if (r.why === 'form') limit = true;
      if (kind === 'page' && r.why !== 'failed' && r.why !== 'long') return halt('no-form');
      // By itself: what is not read says so on its own.
      if (r.why === 'failed' || r.why === 'long') note = { k: r.why };
      else if (kind !== 'auto') note = { k: r.why === 'form' ? 'limit' : kind === 'one' ? 'cant' : 'none' };
      return emit();
    }
    // Plain fields at once; a list waits for the person to stop typing, and is opened for its choices.
    opening = r.opening;
    const plain = take(r.ids, g);
    const late = await r.late.catch(() => []);
    await plain;
    if (signal.aborted || g !== gen) return;
    opening = [];
    const asked = take(late, g);
    looking = undefined;
    const ids = [...r.ids, ...late];
    if (kind === 'page' && !ids.length) return halt('no-form');
    note = { k: kind === 'auto' ? 'read' : kind === 'page' ? 'page' : kind === 'more' ? (ids.length ? 'found' : 'none') : ids.length ? 'one' : 'cant', ids };
    emit();
    await asked;
  }

  /** What the code could not read starts a reading, once it has stood for a moment. */
  async function lookIfMissed(): Promise<void> {
    if (!io.read || noAuto || soon || over || failure || looking || pointing || !(io.worth?.() ?? []).length) return;
    const g = gen;
    soon = true;
    await io.wait(RESCAN_MS);
    soon = false;
    if (g !== gen || over || looking || pointing || noAuto) return;
    if (io.worth!().length) await look('auto');
  }

  async function poll(): Promise<void> {
    if (polling === gen) return;
    const g = (polling = gen);
    let failed = 0;
    let slept = false;
    while (live.size && g === gen) {
      const from = io.clock();
      await io.wait(POLL_MS);
      if (g !== gen) return;
      if (io.clock() - from > SLEPT_MS) {
        failed = 0;
        slept = true;
      }
      if (moved()) return newPage();
      const got = await io.poll().catch(() => undefined);
      if (g !== gen) return;
      // The worker may still hold runs we are done with: only ours count.
      const ours = new Set(live);
      const mine = (id: string) => ours.has(id);
      failed = !got || got.failed.some(mine) ? failed + 1 : 0;
      if (!failed) slept = false;
      for (const reply of got?.replies ?? []) if (mine(reply.id)) apply(reply);
      // After the replies: what this poll brought counts, however long the machine slept.
      if (failed === MAX_FAILED) {
        down = 'offline';
        failAi('unreached');
      } else if (got?.gone.some(mine) || (live.size && !slept && io.clock() - landed >= WAIT_MS)) failAi();
      emit();
    }
    if (polling === g) polling = -1;
  }

  async function ask(asked: Rec[], g: number): Promise<void> {
    if (!asked.length || g !== gen) return;
    if (moved()) return newPage();
    const sent = asked.map((r) => r.t.field);
    asking++;
    const was = fileNow;
    fileNow = undefined;
    const res = await io.ask(fit(sent), was).catch(() => undefined);
    asking--;
    if (g !== gen) return;
    if (!res?.ok) {
      down = res?.why ?? 'failed';
      const why = (failure = UNSENT[down] ?? 'unreached');
      for (const r of asked) if (r.entry.state === 'writing') set(r, 'left', why);
      return emit();
    }
    landed = io.clock();
    asked.forEach((r, i) => Object.assign(r, { run: res.reply.id, sentId: sent[i].id }));
    live.add(res.reply.id);
    // Not from a poll: an earlier ask's reply still has its question.
    resume = res.reply.resume ?? resume;
    apply(res.reply);
    emit();
    void poll();
  }

  /** Every chosen field goes in one ask; a react-select box carries the options its read gave. */
  async function send(chosen: Rec[]): Promise<void> {
    const g = gen;
    for (const r of chosen) {
      set(r, 'writing');
      r.entry.draft = r.entry.approved = undefined;
      // What we know of an earlier write stays: the page may show it late.
      Object.assign(r, { run: undefined, queued: false, waits: false });
    }
    emit();
    await ask(chosen, g);
  }

  const dead = () => page === undefined || over === 'next-page' || over === 'no-form' || over === 'sent';

  /** Asks again for the listed fields left for one of `whys` that are still open. */
  async function again(...whys: NonNullable<Entry['why']>[]): Promise<void> {
    // A run that is over says so again: the worker took this for a run that goes on.
    if (dead()) return void (page !== undefined && emit());
    if (moved()) return newPage();
    over = failure = down = undefined;
    reconcile();
    await send(recs.filter((r) => !r.gone && r.entry.state === 'left' && whys.includes(r.entry.why!)));
  }

  /**
   * Asks the app about the job until its post is read, or for WAIT_MS; then the answers that needed it. An ask of no
   * fields is the reading of the job. A Stop, an Undo or a new page ends it.
   */
  async function readPost(): Promise<void> {
    if (dead() || post === 'reading') return;
    const g = gen;
    post = 'reading';
    emit();
    const from = io.clock();
    while (io.clock() - from < WAIT_MS) {
      const res = await io.ask([]).catch(() => undefined);
      if (g !== gen) return;
      if (res?.ok) [job, noJob] = [res.reply.job, !res.reply.job];
      if (silent === !!res?.ok) {
        silent = !res?.ok;
        emit();
      }
      if (job?.read === 'ready' || job?.read === 'failed') break;
      await io.wait(POLL_MS);
      if (g !== gen) return;
      if (moved()) return newPage();
    }
    const read = job?.read === 'ready';
    post = read ? undefined : 'failed';
    silent = false;
    if (read) await again('needs-job');
    else emit();
  }

  /** A form that cannot be seen. `el`: a field of it, for a form drawn as no box of its own (display: contents). */
  function hiddenForm(form: Element, el: Element): boolean {
    const seen = (x: Element) => x.checkVisibility?.({ visibilityProperty: true });
    return !form.isConnected || (seen(form) === false && seen(el) !== true);
  }

  /**
   * After the person's send. 'away': the form of every question that was asked about is gone or hidden (a thank-you, or
   * a send under way). 'next': and another form asks something, a step that is offered and never filled by itself.
   * A form that only moved on a step stays. Not final: a send the site refuses brings the form back.
   */
  function afterSend(): 'away' | 'next' | undefined {
    if (!io.sent?.()) return;
    const goneFor = (r: Rec) => {
      const form = r.t.el.isConnected ? r.t.el.closest?.('form') : r.form;
      return !!form && hiddenForm(form, r.t.el);
    };
    const known = recs.filter((r) => r.entry.why !== 'new');
    if (!known.length || !known.every(goneFor)) return;
    return recs.some((r) => !r.gone && r.entry.why === 'new' && !!r.form && !goneFor(r)) ? 'next' : 'away';
  }

  /** Reads the page again: after our writes, and on the caller's word that it changed. */
  function refresh(): void {
    // After a send on to a new address, the next step may be drawn late.
    if (over === 'sent') {
      reconcile();
      if (afterSend() === 'next') halt('next-page');
      return;
    }
    if (dead()) return;
    if (moved()) {
      newPage();
      return refresh();
    }
    reconcile();
    const sent = afterSend();
    if (sent === 'next') return halt('next-page');
    away = sent === 'away';
    // Nothing is asked or said of the page a send led to.
    if (away) return emit();
    const fresh = recs.filter((r) => !r.gone && r.entry.why === 'new');
    if (over || failure) {
      for (const r of fresh) r.entry.why = over ? 'stopped' : failure;
    } else if (fresh.length) {
      const now = autoAsks < AUTO_ASKS ? fresh.slice(0, AUTO_FIELDS - autoFields) : [];
      for (const r of fresh) r.entry.why = 'more';
      if (now.length) {
        autoAsks++;
        autoFields += now.length;
        void send(now);
        return;
      }
    }
    void lookIfMissed();
    emit();
  }

  /**
   * Takes our value out of one field, unless `wanted` says no by then. A plain field at once, or after the hold; a
   * dropdown, and a field whose restore failed, after quiet. `words`: the person's own, as read at their press.
   */
  async function takeOut(r: Rec, wanted = () => true, words?: string): Promise<void> {
    const state = r.entry.state;
    let unchecked = toCheck(r.entry);
    const { writes } = r;
    const { signal } = takeStop;
    const still = () => !signal.aborted && r.writes === writes && wanted();
    const box = opens(r.t.field);
    /** What the page put where `words` were taken out, and when that try began. */
    let refill: { text: string; began: number } | undefined;
    const giveBack = async () => {
      await io.restore(r.t, words!, io.topIdle, refill!.text, signal).catch(() => false);
      const now = io.readBack(r.t);
      if (!now) cleared(r, 'edited', words);
      return now !== refill!.text;
    };
    /** True: nothing more to do. */
    const attempt = async (): Promise<boolean> => {
      if (!still()) return true;
      if (moved()) {
        newPage();
        return true;
      }
      reconcile();
      if (words !== undefined) {
        const now = io.readBack(r.t);
        if (refill && now === refill.text && !io.gave(r.t, refill.began)) return giveBack();
        if (now !== words) {
          // Empty: our try, or the page, took it out. Other words came since the press: those stay.
          if (!now) cleared(r, 'edited', words);
          return true;
        }
        const began = performance.now();
        if (await io.restore(r.t, r.was!, io.topIdle, now, signal).catch(() => false)) {
          cleared(r, 'edited', words);
          return true;
        }
        const left = io.readBack(r.t);
        if (!left || left === words || io.gave(r.t, began)) return false;
        // The page will not have it empty: their words go back over what it put there.
        refill = { text: left, began };
        return giveBack();
      }
      // Another press may have taken it out while we waited.
      if (!ours(r)) return true;
      // Only what is surely ours is taken out (I11): the person's stays theirs, and in doubt it stays as it is.
      const now = io.readBack(r.t);
      const same = now === r.wrote;
      const found = judge(r);
      unchecked = toCheck(r.entry);
      if (found === 'theirs') set(r, !now ? 'left' : same ? 'typed' : 'edited');
      else if (found === 'doubt') return true;
      else if (await io.restore(r.t, r.was!, io.topIdle, r.wrote, signal).catch(() => false)) cleared(r, state);
      else return false;
      return true;
    };
    (r.taking ??= []).push(still);
    let done = false;
    for (let failed = 0; !done && failed < TRIES; ) {
      if (box || failed) await io.idle(io.topIdle, signal);
      else while (io.held()) await io.wait(BUSY_GAP_MS);
      done = await inTurn(box, attempt);
      if (!done) failed++;
    }
    r.taking.splice(r.taking.indexOf(still), 1);
    if (!done && words !== undefined) {
      // What could not be taken out stays as theirs.
      if (!io.readBack(r.t)) cleared(r, 'edited', words);
    } else if (!done) {
      set(r, 'stuck');
      r.entry.unchecked = unchecked;
    }
    emit();
  }

  const ours = (r: Rec) => r.wrote !== undefined && OURS.has(r.entry.state);
  const isFile = (r: Rec) => r.item?.state === 'file';
  /** An answer of ours the AI wrote from the resume alone: not one of the person's own saved answer or self-ID. */
  const fromResume = (r: Rec) => isFile(r) || (toCheck(r.entry) && r.item?.state === 'fill' && r.item.from === 'ai' && (!r.item.basis || r.item.basis === 'guess'));
  /** What of our resume stands in the form: the file itself, or answers written from it (backlog 303). */
  function resumeIn(): 'file' | 'answers' | undefined {
    const stands = (r: Rec) => !r.gone && ours(r);
    return recs.some((r) => stands(r) && isFile(r)) ? 'file' : recs.some((r) => stands(r) && fromResume(r)) ? 'answers' : undefined;
  }

  /**
   * Writes again what was cleared. Writing one can make the page empty another: the person's own words that are gone
   * again go in once more (`more`), and what will not stay is `cleared`, with its Put back.
   */
  async function writeBack(chosen: Rec[], more: boolean): Promise<void> {
    over = undefined;
    const g = gen;
    const theirs = chosen.filter((r) => r.before === 'edited');
    const from = io.clock();
    const back = chosen.map((r) => {
      set(r, 'writing');
      r.queued = true;
      const item: FillItem = r.before === 'edited' ? { id: r.entry.id, required: r.entry.required, state: 'fill', value: r.theirs!, from: 'details' } : r.item!;
      return write(r, item, g);
    });
    emit();
    await Promise.all(back);
    if (theirs.length && g === gen && !moved()) reconcile();
    const lost = theirs.filter((r) => ['edited', 'left', 'cleared'].includes(r.entry.state) && !io.readBack(r.t) && !io.gave(r.t, r.at!));
    if (!lost.length) return;
    for (const r of lost) cleared(r, 'edited', r.theirs);
    // All of them lost: nothing else was written that could have done it, and another try would meet the same.
    // Nor after a wait that ran out: the person is in the field.
    if (more && g === gen && lost.length < chosen.length && io.clock() - from < BUSY_MS) return writeBack(lost, false);
    emit();
  }

  /** On the person's press: also after a Stop. */
  async function userLook(kind: Look, at?: Element): Promise<void> {
    if (over === 'stopped') over = undefined;
    noAuto = false;
    await look(kind, at);
  }

  return {
    entries,
    refresh,

    /**
     * A Clear would take it out: ours, not in doubt (O4b), and with something to go back to (`canReturn`). Asked for one field at a time: it searches the page, which
     * a list of all of them, read at every draw, must not.
     */
    clearable(id: string): boolean {
      const r = rec(id);
      return !!r && ours(r) && !r.doubt && !io.gave(r.t, r.at!) && canReturn(r.t.field, r.was!);
    },

    async start(): Promise<void> {
      if (page !== undefined) return;
      page = io.page();
      once(() => {
        for (const f of io.readFields()) {
          const el = io.element(f.id);
          if (!el) continue;
          const kept = io.memory?.get(el);
          if (kept && io.readBack({ el, field: f }) === kept.wrote) takeUp(f, el, kept);
          else add(f, el, f.value ? 'typed' : 'writing');
        }
      });
      // No form the code knows: the AI reads the page, when it looks like an application.
      if (!recs.length) return io.read ? look('page') : halt('no-form');
      void lookIfMissed();
      await send(recs.filter((r) => r.entry.state === 'writing'));
    },

    stop(): void {
      // A second Stop, or the worker's echo of ours, does nothing.
      if (page === undefined || over) return;
      // Only a reading is under way: the run itself is done, and stays so.
      if (looking && recs.length && !live.size && !asking && !recs.some((r) => r.entry.state === 'writing')) {
        endLook('stopped');
        return emit();
      }
      halt('stopped');
    },

    /** Something is missing: the form is read again. */
    missing: () => userLook('more'),
    /** Read them, Try again, Read the page. */
    readAgain: () => userLook(last?.look ?? 'auto', last?.at),
    /** Show us the question: the person is to press it (overlay.ts). */
    point(): void {
      if (dead() || looking) return;
      [pointing, note] = [true, undefined];
      emit();
    },
    pointing: () => pointing,
    /** What they pressed; nothing: they gave up. */
    async pointed(at?: Element): Promise<void> {
      if (!pointing) return;
      pointing = false;
      const r = at && recs.find((x) => !x.gone && at.contains(x.t.el));
      if (!at) return emit();
      if (!r) return userLook('one', at);
      const { state, why } = r.entry;
      note = { k: state === 'stuck' || why === 'refused' ? 'refused' : isOpen(r.entry) ? 'left' : 'already' };
      emit();
    },

    /**
     * Before another run takes over: the page may have been redrawn since this one last looked, and a write may still be
     * under way. What it wrote is remembered where it is now; only the user's own key or click makes it theirs.
     */
    keep(): void {
      if (page === undefined) return;
      reconcile();
      for (const r of recs) {
        // The person's own words on their way back are never ours.
        if (r.under === undefined || r.before === 'edited' || io.touched(r.t, r.under)) continue;
        const now = io.readBack(r.t);
        // A dropdown still waits for quiet here, and can be picked in unheard: there only our very answer is ours.
        const answer = r.item?.state === 'fill' ? r.item.value : r.item?.state === 'file' ? r.item.name : undefined;
        if (!now || now === r.was || (now !== answer && (!HEARD.has(r.t.field.kind) || r.t.field.drawn))) continue;
        [r.wrote, r.at, r.on, r.doubt] = [now, performance.now(), r.t.el, now !== answer && io.gestureSince(r.under)];
        set(r, markOf(r));
      }
      remember();
    },

    /** This run is left behind (the page came back from the browser's cache, or a new press): nothing of it waits on. */
    leave(): void {
      endLook();
      const waiting = live.size > 0 || asking > 0 || recs.some((r) => r.entry.state === 'writing');
      takeStop.abort();
      takeStop = new AbortController();
      if (waiting) return halt(over ?? 'stopped');
      gen++;
      emit();
    },

    // A Stop in the middle of a relink left it to be ended.
    retry(): Promise<void> {
      return swapDue !== undefined ? this.relink(swapDue) : again('ai-failed', 'stopped', 'busy', 'unreached', 'app-busy', 'app-old', 'app-failed');
    },
    more: () => again('more', 'new'),
    /** After the job is confirmed: the long answers that needed it. */
    askLong: () => {
      // With nothing that waited for it, the app is still told which job the form is for: it keeps what was attached.
      if (!recs.some((r) => !r.gone && r.entry.state === 'left' && (r.entry.why === 'needs-job' || r.entry.why === 'needs-resume'))) void io.ask([]).catch(() => undefined);
      return again('needs-job', 'needs-resume');
    },
    /** After the person said which resume: what waited for it. */
    askResume: () => {
      resume = undefined;
      return again('needs-resume');
    },
    /** After the job is added. */
    readPost,

    /**
     * The page is another post of a job now, or of none. What was written for the job before and not checked goes, and, when a
     * job's own resume comes or goes (`swap`), the file and the AI answers written from it; then those are asked for again.
     */
    async relink(swap: boolean): Promise<void> {
      if (dead()) return;
      if (moved()) return newPage();
      const g = ++gen;
      // One that is overtaken told nobody that the file is out.
      swapDue = swapDue || swap;
      live.clear();
      over = failure = down = post = undefined;
      // The page is another post now: what the app said of the job before is not said of this one until it answers again.
      noJob = false;
      silent = false;
      dropBoxes();
      for (const r of recs) if (r.entry.state === 'writing' && !r.taking?.length) giveUp(r, 'needs-job');
      // A draft was written for the job before.
      for (const r of recs) {
        r.entry.draft = undefined;
        if (waitsOnPerson(r)) set(r, 'left', 'needs-job');
      }
      await Promise.all(inflight);
      if (g !== gen) return;
      swap = swapDue ?? swap;
      const out = recs.filter((r) => !r.gone && ours(r) && (swap ? fromResume(r) : toCheck(r.entry) && !!r.entry.essay));
      // Each as it comes out, whatever takes over meanwhile: what was the other job's is never there to put back.
      const taken = Promise.all(out.map(async (r) => {
        await takeOut(r);
        if (r.entry.state !== 'cleared') return;
        // Asked for as it stands now: with our old answer still in it, the app takes that for the person's own words.
        const f = io.readFields().find((x) => x.id === r.entry.id);
        if (f) r.t.field = f.options.length ? f : { ...f, options: r.t.field.options };
        r.before = undefined;
        set(r, 'left', 'needs-job');
      }));
      emit();
      await taken;
      if (g !== gen) return;
      swapDue = undefined;
      if (swap) stuckFile = recs.some((r) => !r.gone && isFile(r) && ours(r));
      if (swap) fileNow = stuckFile ? 'stuck' : 'out';
      [job, maybe, resume] = [null, undefined, undefined];
      if (recs.some((r) => !r.gone && r.entry.state === 'left' && (r.entry.why === 'needs-job' || r.entry.why === 'needs-resume'))) return again('needs-job', 'needs-resume');
      // Nothing waits for it: the app still says which job this is.
      const res = await io.ask([], fileNow).catch(() => undefined);
      fileNow = undefined;
      if (g !== gen) return;
      if (res?.ok) [job, maybe, noJob] = [res.reply.job, res.reply.maybe, !res.reply.job];
      else down = res?.why ?? 'failed';
      emit();
    },

    /**
     * The form as the person sends it (backlog 287), read at their press: each question with what stands in it now, who wrote that, and whether the
     * file is the very one we attached. Self-ID answers, passwords and codes are left out here, before anything of them leaves the page.
     * null: nothing of ours stands in it. `inForm`: whether an element is of the form that is sent.
     */
    note(inForm: (el: Element) => boolean): Noted | null {
      if (page === undefined || over === 'no-form') return null;
      reconcile();
      const holds = (r: Rec) => r.wrote !== undefined && (OURS.has(r.entry.state) || r.entry.state === 'edited');
      // One we filled that still stands, in another form: this press is not for what we filled. A form in steps has taken its first ones away.
      const mine = recs.filter(holds);
      if (!mine.length || (mine.some((r) => r.t.el.isConnected) && !mine.some((r) => r.t.el.isConnected && inForm(r.t.el)))) return null;
      const out: Noted = { answers: [], selfId: 0 };
      let other: string | undefined;
      for (const f of io.readFields()) {
        const el = io.element(f.id);
        if (!el || !inForm(el)) continue;
        const why = neverSaved(f);
        const value = shownValue(f);
        if (why) {
          if (why === 'self-id' && value) out.selfId++;
          continue;
        }
        const r = recs.find((x) => !x.gone && x.entry.id === f.id);
        const ours = r && holds(r) && value ? r : undefined;
        const theirs = !!ours && (ours.entry.state === 'edited' || ours.entry.approved === 'edited' || judge(ours) === 'theirs');
        if (f.kind === 'file') {
          // The resume is told as the file, not as an answer too.
          if (ours?.item?.state === 'file') {
            out.file = { name: value, ...(!theirs && { ours: true as const }) };
            continue;
          }
          if (value && other === undefined && namesResume(`${f.label} ${f.name} ${f.attrs}`)) {
            other = value;
            continue;
          }
        }
        const item = ours?.item?.state === 'fill' ? ours.item : undefined;
        const from = ours && (item?.from === 'ai' ? (item.basis === 'saved' ? 'saved' as const : 'ai' as const) : 'details' as const);
        out.answers.push({ q: `${f.section}\n${f.label}`, label: f.label.replace(/\s*[*✱]+\s*$/, ''), value, ...(f.kind === 'textarea' && { long: true as const }), ...(from && { from }), ...(theirs && { changed: true as const }) });
      }
      // A page may take the file's box away once it is up: its name still stands by our own record of it.
      const up = out.file ? undefined : recs.find((r) => holds(r) && r.item?.state === 'file' && !r.gone);
      if (up) out.file = { name: io.readBack(up.t), ...(judge(up) !== 'theirs' && { ours: true as const }) };
      if (!out.file && other) out.file = { name: other };
      return out;
    },
    /** What we put into text boxes: a page that prints it back is not to send it to the AI that reads the form. */
    wrote: (): string[] => [...new Set(recs.flatMap((r) => (r.wrote && AGAIN.has(r.t.field.kind) ? [r.wrote] : [])))],
    /** Something of ours stands in the form. */
    filled: () => recs.some((r) => r.wrote !== undefined && (OURS.has(r.entry.state) || r.entry.state === 'edited')),

    /** What the field shows now: what a strip drawn now is about. */
    words(id: string): string | undefined {
      const r = rec(id);
      return r && io.readBack(r.t);
    },

    /**
     * Looks right. `drawn`: what the field showed when the button was drawn. Other words since, and not the user's: they
     * were not looked at, so it stays to check and this answers false.
     * ponytail: a page can also lie about its own field, by covering or fading its words (known limit, review M2).
     */
    check(id: string, drawn?: string): boolean {
      const r = rec(id);
      if (!r || !toCheck(r.entry)) return true;
      const now = io.readBack(r.t);
      const theirs = !!now && judge(r) === 'theirs';
      const unseen = !theirs && drawn !== undefined && now !== drawn;
      if (!unseen) {
        if (r.entry.state === 'stuck') r.entry.unchecked = undefined;
        else set(r, !now ? 'left' : theirs ? 'edited' : 'checked');
      }
      emit();
      return !unseen;
    },

    /** The next one to look at after `after`, round the form. */
    next(after?: string): string | undefined {
      const list = entries();
      const from = list.findIndex((e) => e.id === after) + 1;
      return [...list.slice(from), ...list.slice(0, from)].find((e) => toCheck(e) || e.state === 'unread' || (e.required && isOpen(e)))?.id;
    },

    /** The user left a field: an edit counts here, and only with a changed text. */
    blur(id: string): void {
      const r = rec(id);
      const f = r && io.readFields().find((x) => x.id === id);
      if (!r || !f) return;
      const value = r.wrote === undefined ? f.value : io.readBack(r.t);
      if (r.entry.state === 'writing') {
        // A write of ours under way is no typing: only an answer still awaited is dropped.
        if (r.queued || value === '') return;
        // An earlier write of ours that shows only now keeps its mark.
        set(r, judge(r) === 'theirs' ? 'typed' : markOf(r));
      } else if (waitsOnPerson(r)) {
        if (value === '') return;
        set(r, 'typed');
      } else if (value === '') {
        if (r.entry.state === 'left' || r.entry.state === 'cleared') return;
        set(r, 'left');
      } else if (isOpen(r.entry)) {
        // Ours shown late, or the very words we had taken out, typed again by the user.
        set(r, judge(r) === 'theirs' ? 'typed' : markOf(r));
      } else if (r.wrote === undefined) set(r, 'typed');
      else {
        const changed = value !== r.wrote;
        if ((changed || OURS.has(r.entry.state)) && judge(r) === 'theirs') set(r, changed ? 'edited' : 'typed');
        else if (!changed) return;
      }
      emit();
    },

    /** The tag of a draft was pressed: the panel opens it. */
    show(id: string): void {
      shown = { id, n: (shown?.n ?? 0) + 1 };
      emit();
    },

    /** Fill it in: the draft, as the person left it, goes in the page and counts as checked. */
    async approve(id: string, value: string): Promise<void> {
      const r = rec(id);
      const draft = r?.entry.draft;
      if (!r || !draft || !value.trim() || dead()) return;
      if (moved()) return newPage();
      // The setter goes past maxlength, and the person may have made it longer.
      if (r.t.field.maxLength !== undefined && value.length > r.t.field.maxLength) {
        if (!ours(r)) set(r, 'draft', 'too-long');
        return emit();
      }
      const g = gen;
      // The one from the resume alone stands there: it comes out first, unless the person changed it.
      if (ours(r)) {
        if (judge(r) !== 'ours') return;
        if (!(await io.restore(r.t, r.was!, io.topIdle, r.wrote, takeStop.signal).catch(() => false)) || g !== gen) return;
        r.wrote = undefined;
      } else if (r.entry.state !== 'draft' && r.entry.state !== 'left') return;
      over = undefined;
      set(r, 'writing');
      r.entry.approved = value === draft.value ? 'as-is' : 'edited';
      r.queued = true;
      r.item = { id: r.sentId!, required: r.entry.required, state: 'fill', value, from: 'ai' };
      Object.assign(r.entry, { quote: undefined, basis: undefined, saved: undefined });
      await write(r, r.item, g);
      // Not in the page: the draft is not lost, and it says why.
      if (g === gen && (r.entry.state as EntryState) === 'left') {
        const { why } = r.entry;
        r.entry.approved = undefined;
        set(r, 'draft', why);
        emit();
      }
    },

    /** Write it without my files: that essay again from the resume alone, which then goes in as any other does. */
    async writePlain(id: string): Promise<void> {
      const r = rec(id);
      if (!r?.entry.draft || (r.entry.state !== 'draft' && r.entry.state !== 'left') || !io.plain || dead()) return;
      if (moved()) return newPage();
      const g = gen;
      over = undefined;
      set(r, 'writing');
      // Its answer may be the one of a poll that was already out.
      r.queued = true;
      emit();
      const reply = await io.plain(r.run!, r.sentId!).catch(() => undefined);
      r.queued = false;
      if (g !== gen) return;
      if (!reply) {
        set(r, 'draft', 'app-failed');
        return emit();
      }
      landed = io.clock();
      live.add(reply.id);
      apply(reply);
      emit();
      void poll();
    },

    async clear(id: string): Promise<void> {
      const r = rec(id);
      if (!r || !ours(r)) return;
      const out = takeOut(r);
      emit();
      await out;
    },

    async undo(): Promise<void> {
      if (page === undefined || over === 'next-page' || over === 'sent') return;
      undoing++;
      const { signal } = takeStop;
      // Read at the press: taking our answers out can make the page empty theirs.
      const theirs = recs.filter(changed).map((r) => [r, io.readBack(r.t)] as const);
      halt('undone');
      await Promise.all(inflight);
      const still = () => over === 'undone' && !signal.aborted;
      const out = recs.filter((r) => ours(r) && still()).map((r) => takeOut(r, still));
      emit();
      await Promise.all(out);
      if (theirs.length && still() && !moved()) {
        reconcile();
        for (const [r, words] of theirs) if (!io.readBack(r.t)) cleared(r, 'edited', words);
      }
      undoing--;
      emit();
    },

    /** After a Reset, on the person's press: what they changed is taken out too, and Put back gives it back. */
    async clearChanged(): Promise<void> {
      undoing++;
      const { signal } = takeStop;
      const still = () => over === 'undone' && !signal.aborted;
      // All read now: clearing one can make the page empty another.
      const out = recs.filter(changed).map((r) => takeOut(r, still, io.readBack(r.t)));
      emit();
      await Promise.all(out);
      undoing--;
      emit();
    },

    /** Writes again what was cleared, one or all, with no new ask. */
    async putBack(id?: string): Promise<void> {
      const chosen = recs.filter((r) => !r.gone && r.entry.state === 'cleared' && (id === undefined || r.entry.id === id));
      if (!chosen.length || over === 'next-page' || over === 'sent') return;
      await writeBack(chosen, true);
    },
  };
}
