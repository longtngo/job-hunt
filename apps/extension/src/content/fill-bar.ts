// The fill's bar and its list: a fixed element of its own in the corner's closed root (design §4, I9, I10).
// User and page text (labels, the job's title) is in CSS generated content (attr) and aria-label only, so window.find()
// and the page cannot read it. No answer comes here: the fill's report has ids, states, labels and counts.
import type { FillMaybe, FillReply, JobPicks } from '@jh/shared';
import type { AiView } from '../fill/engine';
import type { FillDo, Msg, SentDo } from '../messages';
import { aiWords, TEXTS } from '../texts';
import { barRoot, focusSpot, ICON, keepBarClear, onCornerPlaced, releaseBar, sendMessage } from './corner';
import { DRAFT_CSS, draftFrame, grip, sizeBar, type Drafted } from './draft-view';
import { LINK_CSS, linkNews, linkSpoken, picker, twoButtons, typeInto, type LinkActs, type LinkState } from './fill-link';
import { registerSheet } from './look';
import { atForm, sentSpecs, sentSpoken, sentStatus, type SentView } from './sent-bar';
import { holdEnter, OUR_HOSTS } from './submit-guard';
import { raise, trusted, unwatch, watch } from './press-guard';
import { submitButtons } from './submits';

type BarEntry = { id: string; label: string; required: boolean; state: string; why?: string; unchecked?: boolean; basis?: string; taking?: boolean; reading?: boolean; draft?: Drafted; approved?: string };
type Job = { id: number; title: string; company: string; read?: string; /** Backlog 69: as in `FillJob`. */ standing?: string; other?: true; line?: string };
/** One report of a run (fill/engine.ts), and the site the worker says it fills. */
export type FillView = {
  name: 'fill';
  run: number;
  run_name: RunName;
  counts: { check: number; left: number; optional: number; writing: number; /** Seen on the page and not read (backlog 5). */ unread?: number; /** Drafts that wait for Fill it in (backlog 300). */ approve?: number };
  foldersFailed?: true;
  /** The tag of a draft was pressed on its field; `n` tells one press from the next. */
  show?: { id: string; n: number };
  more: number;
  entries: BarEntry[];
  job?: Job;
  maybe?: FillMaybe;
  resume?: FillReply['resume'];
  /** What of that resume stands in the form: our file, or answers written from it (backlog 303). */
  resumeIn?: 'file' | 'answers';
  /** The app answered for this page and named no job: every form of it can be linked from here (backlog 303). */
  noJob?: true;
  /** The resume of the job the page was on before is still in the form. */
  stuckFile?: boolean;
  post?: 'reading' | 'failed';
  /** While the post is read: the app does not answer. */
  away?: boolean;
  /** The app was not reached, or would not take an ask: what it said. */
  down?: string;
  /** Answers of ours stand in the form. */
  filled?: boolean;
  /** The run has taken answers out. */
  took?: boolean;
  /** After a Reset: the answers the person changed that could be cleared too. */
  changed?: number;
  site?: string;
  /** The form is in a vendor's frame. */
  framed?: boolean;
  /** The AI's reading of what the code missed (backlog 5). Without it there is none. */
  ai?: AiView;
};
export type BarState =
  | { name: 'error'; text: string; retry?: boolean; run?: number }
  | { name: 'starting' }
  | { name: 'ready' }
  /** A form that was submitted: in the run's place until it is closed (backlog 287). */
  | SentView
  | { name: 'sent-none' }
  | FillView;
/** The names of a report that the bar with its counts shows; every other name is a card with one line. */
const RUN_NAMES = ['working', 'done', 'ai-failed', 'stopped', 'undoing', 'undone', 'next-page'] as const;
type RunName = (typeof RUN_NAMES)[number];

const CSS = `
.jh-bar{left:8px;bottom:12px;width:min(312px,calc(100% - 24px));max-height:calc(100% - 24px);overflow:auto;
  box-sizing:border-box;padding:10px;display:flex;flex-direction:column;gap:8px;cursor:auto;text-align:left;
  font:13px/1.35 system-ui,sans-serif;color:#1f2a2e;background:#fff;border:1px solid #d8dfdc;
  border-radius:10px;box-shadow:0 8px 24px rgba(15,25,30,.22)}
.jh-h::before,.jh-t::before,.jh-s::before,.jh-l::before,.jh-w::before{content:attr(data-t);overflow-wrap:anywhere}
.jh-one::before{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jh-three::before{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.jh-h{font-size:15px;font-weight:700}
.jh-t{margin-top:8px}
.jh-s{margin-top:6px;font-size:12px;color:#5f6d73}
.jh-err::before{display:block;padding:8px 10px;border-radius:8px;color:#ab4137;background:#f7e1de}
.jh-row{display:flex;gap:8px;flex-wrap:wrap}
.jh-row button{font:inherit;color:inherit;min-height:30px;padding:4px 10px;border:1px solid #d8dfdc;border-radius:10px;background:#fff;cursor:pointer}
.jh-row button:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
.jh-row button.jh-pri{background:#2f6b5e;border-color:#2f6b5e;color:#fff;font-weight:600}
.jh-bar.jh-up{top:12px;bottom:auto}
/* Minimise stays in reach however far a long list scrolls. */
.jh-head{display:flex;align-items:center;gap:8px;position:sticky;top:-10px;z-index:1;margin:-10px -10px 0;padding:10px 10px 0;background:inherit}
.jh-row button[aria-disabled=true]{opacity:.6;cursor:default}
.jh-head .icon{width:20px;height:20px;flex:none}
.jh-title{flex:1;font-weight:700}
.jh-group{display:flex;flex-direction:column;gap:8px}
.jh-sum{margin:0;font-weight:600}
.jh-sum:focus-visible,.jh-bar summary:focus-visible,.jh-item:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
.jh-bar button,.jh-bar summary{font:inherit;color:inherit;cursor:pointer}
.jh-bar summary{font-size:12px;color:#5f6d73}
.jh-item{display:flex;gap:8px;align-items:baseline;width:100%;min-height:30px;padding:4px 6px;border:0;border-radius:6px;background:none;text-align:left}
.jh-item:hover{background:#eef2f0}
.jh-item .jh-l{flex:1;min-width:0}
.jh-item .jh-l::before{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.jh-w{flex:none;max-width:55%;font-size:12px;color:#5f6d73}
.jh-ai .jh-w{color:#6a45b8}
.jh-left .jh-w,.jh-mid{color:#845200}
.jh-busy{display:flex;gap:8px;align-items:center}
.jh-busy::after{content:"";order:-1;flex:none;width:12px;height:12px;border:2px solid #d8dfdc;border-top-color:#2f6b5e;border-radius:50%;animation:jh-turn 1s linear infinite}
@keyframes jh-turn{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.jh-busy::after{animation:none}}
.jh-row button.jh-txt{border:0;padding:4px 2px;background:none;color:#2f6b5e;text-decoration:underline;text-underline-offset:2px}
.jh-say{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
/* Out of the way of what it would cover: the head and the counts only. */
.jh-bar.jh-tight>:not(.jh-head,.jh-sum,.jh-say){display:none}
.jh-bar.jh-small{left:8px;right:auto;margin:0;width:auto;padding:0;border-radius:18px}
.jh-small button{display:flex;align-items:center;gap:6px;min-height:36px;padding:4px 12px;border:0;border-radius:18px;background:none}
.jh-small .icon{width:20px;height:20px}
/* A line of its own, where the window is not a small one: there each line hides more of the form. */
@media (min-width:1024px){.jh-row button.jh-txt{flex-basis:100%;text-align:left}}
@media (max-width:639px){.jh-bar button,.jh-bar summary{min-width:44px;min-height:44px}.jh-bar summary{box-sizing:border-box;padding:14px 0}}
@media (max-width:1023px){.jh-bar{left:0;right:0;margin:0 auto;width:min(520px,calc(100% - 24px))}}
@media (prefers-color-scheme:dark){
  .jh-bar{color:#e2e8e6;background:#1a201f;border-color:#34423f;box-shadow:0 8px 24px rgba(0,0,0,.55)}
  .jh-s{color:#9aa8a4}
  .jh-err::before{color:#f0948b;background:#3b2321}
  .jh-row button{background:#1a201f;border-color:#34423f}
  .jh-row button.jh-txt{background:none;color:#7fc2af}
  .jh-row button.jh-pri{background:#5fa693;border-color:#5fa693;color:#0f1a17}
  .jh-bar summary,.jh-w{color:#9aa8a4}
  .jh-item:hover{background:#232c2a}
  .jh-ai .jh-w{color:#bda6f2}
  .jh-left .jh-w,.jh-mid{color:#eeb765}
}
`;

let sheet: CSSStyleSheet | undefined;
let bar: HTMLElement | null = null;
let shownState = '';
let parts: Element[] = [];
let orphan: ReturnType<typeof setInterval> | undefined;
/** The page's element that last had the focus: where it goes back to once the question is answered. */
let pageFocus: Element | undefined;
/** Where the focus goes back to when our bar closes. */
let back: Element | undefined;

const ours = (el: Element) => el.matches(OUR_HOSTS);
document.addEventListener('focusin', (e) => {
  const el = e.target as Element;
  if (!ours(el)) pageFocus = el;
}, true);
// Focus let go of altogether is not somewhere to return to: to nothing, or to an element that is on no page, which is
// how our own write leaves a dropdown (dropdown.ts `close`, whose real focusout is kept from us).
document.addEventListener('focusout', (e) => {
  if (!(e.relatedTarget as Node | null)?.isConnected) pageFocus = undefined;
}, true);

function text(cls: string, value: string, attrs: Record<string, string> = {}): HTMLElement {
  const el = document.createElement('div');
  el.className = cls;
  el.dataset['t'] = value;
  el.setAttribute('aria-label', value);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function button(label: string, cls: string, onPress: (e: Event) => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('click', onPress);
  return b;
}

function row(...buttons: HTMLButtonElement[]): HTMLElement {
  const el = document.createElement('div');
  el.className = 'jh-row';
  el.append(...buttons);
  return el;
}

function close(): void {
  parts.forEach(unwatch);
  if (view || sent) bar?.querySelectorAll('*').forEach(unwatch);
  parts = [];
  typeInto(undefined);
  shownState = '';
  view = undefined;
  sent = undefined;
  listening?.abort();
  listening = undefined;
  clearInterval(orphan);
  bar?.remove();
  bar = null;
  releaseBar();
}

/** Never to the page's body: the pressed button is gone, and with it the keyboard's place. */
function giveFocusBack(): void {
  if (back?.isConnected) return (back as HTMLElement).focus({ preventScroll: true });
  if (!focusSpot()) bar?.focus({ preventScroll: true });
}

/* ---------- the bar of a run ---------- */

/** One thing the bar holds. `k` keeps its element from draw to draw: a button that is rebuilt starts its 700 ms again. */
export type Spec = {
  k: string;
  tag?: 'div' | 'button' | 'details' | 'summary' | 'span' | 'input' | 'iframe';
  /** Once, on the element as it is made. */
  bind?: (el: HTMLElement) => void;
  cls?: string;
  /** Words drawn by the sheet and named for a screen reader. */
  t?: string;
  /** Our own words, as text. */
  own?: string;
  /** Our own icon, before the words. */
  icon?: true;
  attrs?: Record<string, string>;
  kids?: (Spec | false | undefined)[];
  press?: () => void;
  /** It sends or writes: seen, still and not just come up, with the words of these (press-guard). */
  guard?: string[];
};

/**
 * What the bar keeps of one run. `away`: nothing was free of the field with this key, so it is small until the field is
 * left; `keep`: the person opened it there all the same.
 */
type Own = { /** The cursor goes to the reading's line, or to its button, once it is drawn. */ toAi?: boolean; toLink?: boolean; /** Closed by the person: nothing more of this run is drawn. */ closed?: boolean; run: number; small: boolean; list: number | undefined; answered?: number; last?: string; said?: string; adding?: boolean; away?: string; keep?: string; /** Update resume was pressed; then that the person came back from it. */ update?: 'open' | 'back'; /** The picker and what was last said of a link (backlog 69). */ link?: LinkState;
  /** The draft that is open, and since when (backlog 300). */
  reading?: { id: string; at: number; ready?: boolean; failed?: boolean };
  /** What the person made of each draft, kept over Close, and of which draft. */
  edits?: Map<string, { of: string; text: string }>;
  /** The drafts Fill it in and "without my files" were last pressed for, and the last press of the tag on a field. */
  put?: string; plain?: string; shown?: number };
let own: Own = { run: 0, small: false, list: undefined };
let view: FillView | undefined;
let sent: SentView | undefined;
/** The send the panel was last drawn for, its picker, and a small panel of the person's. */
let sentOwn: { key?: string; link?: LinkState; small?: boolean; at: number } = { at: 0 };
/** The run whose card the person closed: it stays closed until the next press. */
let shut: number | undefined;
/** The run of the card that is up. */
let cardRun: number | undefined;
/** Where a vendor frame's field and send buttons stand, in the frame's own window (fill/main.ts). */
let frame: { field: number[] | null; submits: number[][] } | undefined;
let listening: AbortController | undefined;
const presses = new WeakMap<Element, { press: () => void; guard?: string[] }>();
const g = globalThis as { jhRaiseBar?: () => void; jhStripAt?: number; jhFrameEl?: Element };

const byKey = (k: string) => [...(bar?.querySelectorAll<HTMLElement>('[data-k]') ?? [])].find((x) => x.dataset['k'] === k);

function fillDo(what: FillDo, id?: string, value?: string): void {
  send({ type: 'fill-do', what, ...(id !== undefined && { id }), ...(value !== undefined && { value }) });
}

/** A press to the worker: one that was not taken says so in the bar, in the worker's words where it has them. */
function send(msg: Msg, done?: (ok: boolean) => void): void {
  const run = own.run;
  own.said = undefined;
  // Nothing would ever answer.
  if (!chrome.runtime?.id) return fillBar.show({ name: 'error', text: TEXTS.updated });
  sendMessage(msg, (reply, failed) => {
    if (run !== own.run) return;
    const ok = !failed && reply?.ok === true;
    done?.(ok);
    if (!ok) own.said = failed || reply?.reason || TEXTS.unconfirmed;
    paint();
  });
}

/* ---------- the page is another post of a job the person has (backlog 69) ---------- */

/** The cursor to the first of these that stands. */
const focusOn = (...keys: string[]) => (keys.map(byKey).find(Boolean) ?? bar)?.focus({ preventScroll: true });

/** Asks the worker, and draws what came of it unless the run or the picker went on meanwhile. */
function askWorker(msg: Msg, done: (reply: Record<string, unknown> | undefined, why: string | undefined) => void): void {
  if (!chrome.runtime?.id) return fillBar.show({ name: 'error', text: TEXTS.updated });
  const { run, link } = own;
  own.said = undefined;
  sendMessage(msg, (reply, failed) => {
    if (run !== own.run || own.link !== link) return;
    done(!failed && reply?.ok === true ? (reply as Record<string, unknown>) : undefined, failed || reply?.reason);
    paint();
  });
}
const linkState = (o: Partial<LinkState> = {}): LinkState => ({ q: '', since: performance.now(), ...o });
/** The question about the same job is not asked again once it was answered by a link, a pick or an Undo. */
const answeredFor = () => { if (view?.maybe) own.answered = view.maybe.id; };

const linkActs: LinkActs = {
  open() {
    own.link = linkState({ mode: 'loading' });
    paint();
    focusOn('back');
    askWorker({ type: 'fill-jobs' }, (reply) => {
      const at = byKey('back');
      const held = at !== undefined && (at.getRootNode() as ShadowRoot).activeElement === at;
      own.link = reply ? linkState({ mode: 'pick', picks: reply['picks'] as JobPicks }) : linkState({ mode: 'off' });
      paint();
      if (held) focusOn(reply ? 'find' : 'reopen');
    });
  },
  back() {
    own.link = undefined;
    paint();
    focusOn('have', 'change', 'sum');
  },
  pick({ id, title }) {
    own.link = linkState({ saving: title });
    answeredFor();
    paint();
    focusOn('saving');
    askWorker({ type: 'fill-link', id }, (reply, why) => {
      const from = reply?.['from'];
      own.link = reply ? linkState({ note: { text: typeof from === 'string' ? TEXTS.movedFrom(from) : TEXTS.linked, change: reply['change'] as number } }) : linkState({ failed: { id, title, text: why } });
      // What waits for the answer has its question again.
      if (!reply && view?.maybe?.resume) own.answered = undefined;
      paint();
      focusOn(reply ? 'linked' : 'linkagain');
    });
  },
  unlink() {
    askWorker({ type: 'fill-unlink' }, (reply, why) => {
      own.link = reply ? linkState({ note: { text: TEXTS.unlinked, change: reply['change'] as number } }) : undefined;
      if (!reply) own.said = why ?? TEXTS.unconfirmed;
      answeredFor();
      paint();
      focusOn('linked', 'sum');
    });
  },
  undo(change) {
    const was = own.link?.note;
    askWorker({ type: 'fill-link-undo', change }, (reply, why) => {
      answeredFor();
      own.link = reply && was?.text === TEXTS.linked ? linkState({ note: { text: TEXTS.unlinked } }) : undefined;
      if (!reply) own.said = why ?? TEXTS.unconfirmed;
      paint();
      focusOn('linked', 'change', 'sum');
    });
  },
  add() {
    // Once: the app may take its time.
    if (own.adding) return;
    own.adding = true;
    own.link = undefined;
    send({ type: 'fill-do', what: 'add-job' }, (ok) => {
      if (!ok) own.adding = false;
    });
    paint();
  },
};

/* ---------- a form that was submitted (backlog 287) ---------- */

/** A press on the panel of a send: a second one right after what was there changed is the same press. */
function sentDo(what: SentDo): void {
  if (performance.now() - sentOwn.at < 350) return;
  sentOwn.at = performance.now();
  if (!chrome.runtime?.id) return fillBar.show({ name: 'error', text: TEXTS.updated });
  sendMessage({ type: 'fill-sent-do', what }, (reply, failed) => {
    if (sent && (failed || reply?.ok !== true)) {
      sent = { ...sent, err: failed || reply?.reason || TEXTS.unconfirmed };
      paint();
    }
  });
}
const sentLink: LinkActs = {
  ...linkActs,
  open() {
    const link = (sentOwn.link = linkState({ mode: 'loading' }));
    paint();
    focusOn('back');
    sendMessage({ type: 'fill-sent-jobs' }, (reply, failed) => {
      if (sentOwn.link !== link) return;
      const r = reply as Record<string, unknown> | undefined;
      const ok = !failed && r?.['ok'] === true;
      sentOwn.link = ok ? linkState({ mode: 'pick', picks: r['picks'] as JobPicks }) : linkState({ mode: 'off' });
      const held = holds();
      paint();
      if (held) focusOn(ok ? 'find' : 'reopen');
    });
  },
  back() {
    sentOwn.link = undefined;
    paint();
    focusOn('have', 'sum');
  },
  pick({ id, title }) {
    sentOwn.link = undefined;
    sentOwn.at = performance.now();
    sent = { ...sent!, state: 'linking', title, maybe: undefined, err: undefined, note: undefined };
    paint();
    focusOn('sum');
    sendMessage({ type: 'fill-sent-link', id, title }, (_reply, failed) => {
      if (failed && sent) sent = { ...sent, state: 'nojob', err: failed };
      paint();
    });
  },
  add() {
    sentOwn.link = undefined;
    sentDo('add');
  },
};
const sentHead = (v: SentView): Spec => {
  const small = atForm(v);
  const label = small ? TEXTS.minimise : v.state === 'nojob' || (v.state === 'unclear' && v.free) ? TEXTS.closeAskLater : TEXTS.close;
  return { k: 'head', cls: 'jh-head jh-row', kids: [{ k: 'icon', tag: 'span', own: '', icon: true }, { k: 'h', cls: 'jh-title', tag: 'span', own: TEXTS.appName },
    btn(small ? 'min' : 'x', small ? '−' : '×', () => {
      if (small) {
        sentOwn.small = true;
        paint();
        return focusOn('show');
      }
      const away = holds();
      back = pageFocus;
      sentDo('close');
      endSent();
      if (away) giveFocusBack();
    }, { attrs: { 'aria-label': label, title: label } })] };
};
/** The panel of the send goes; a run's that still stands comes back. */
function endSent(): void {
  sent = undefined;
  sentOwn = { at: 0 };
  if (view) paint();
  else if (bar?.dataset['card'] === undefined) close();
}
function showSent(v: SentView): void {
  const fresh = v.key !== sentOwn.key;
  const was = sent;
  if (fresh) sentOwn = { key: v.key, at: 0 };
  // A state that came after the press that led to it: the cursor stays on the panel, on its first line.
  const held = holds();
  if (!bar?.isConnected || bar.dataset['card'] !== undefined || (!view && !was)) {
    const run = view;
    close();
    open();
    watchPage();
    view = run;
  }
  sent = v;
  if (was && was.state !== v.state) {
    sentOwn.at = performance.now();
    if (v.state !== 'nojob') sentOwn.link = undefined;
    // What needs the person is not left small.
    if (!atForm(v)) sentOwn.small = false;
  }
  paint();
  if (held && !holds()) focusOn('sum', 'show');
}

/** Keys in the picker: Escape leaves it, the arrows walk the box and the rows, Enter takes the only result. */
function pickerKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    return (sent ? sentLink : linkActs).back();
  }
  const stops = [...(bar?.querySelectorAll<HTMLElement>('.jh-find, button.jh-pick') ?? [])];
  if (e.key === 'Enter' && !e.isComposing && stops.length === 2 && picked()?.q.trim()) {
    e.preventDefault();
    return stops[1].click();
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const at = stops.indexOf((bar!.getRootNode() as ShadowRoot).activeElement as HTMLElement);
  stops[Math.min(Math.max(at + (e.key === 'ArrowDown' ? 1 : -1), 0), stops.length - 1)]?.focus();
}

/** The picker that is up. */
const picked = () => (sent ? sentOwn.link : own.link);

function make(spec: Spec): HTMLElement {
  const el = document.createElement(spec.tag ?? 'div');
  el.dataset['k'] = spec.k;
  if (spec.tag === 'button') (el as HTMLButtonElement).type = 'button';
  if (spec.press) el.addEventListener('click', onPress);
  spec.bind?.(el);
  return el;
}

function onPress(e: Event): void {
  const el = e.currentTarget as HTMLElement;
  const act = presses.get(el);
  // A button that is at work takes no press and says nothing: faded, the guard would call it covered.
  if (!act || el.getAttribute('aria-disabled') === 'true') return;
  // Without a guard: a press that only shows or moves. In a closed root the page has nothing to press it with.
  if (act.guard) {
    const words = act.guard.map(byKey).filter((x): x is HTMLElement => !!x);
    const covered = () => {
      if (sent) sent = { ...sent, err: TEXTS.tagCovered };
      else own.said = TEXTS.tagCovered;
      paint();
    };
    if (!trusted(e, [el, ...words], covered)) return;
    // The extension was reloaded or updated: nothing would ever answer.
    if (!chrome.runtime?.id) return fillBar.show({ name: 'error', text: TEXTS.updated });
  }
  act.press();
}

/** Makes `parent` hold exactly `specs`, keeping the elements of the keys it had. */
function patch(parent: Element, specs: (Spec | false | undefined)[]): void {
  const want = specs.filter((s): s is Spec => !!s);
  const had = new Map([...parent.children].map((c) => [(c as HTMLElement).dataset['k'], c as HTMLElement]));
  for (const [k, el] of had) {
    if (want.some((s) => s.k === k)) continue;
    for (const x of [el, ...el.querySelectorAll('*')]) unwatch(x);
    el.remove();
  }
  want.forEach((spec, i) => {
    const el = had.get(spec.k) ?? make(spec);
    if (el.className !== (spec.cls ?? '')) el.className = spec.cls ?? '';
    for (const [k, v] of Object.entries(spec.attrs ?? {})) if (el.getAttribute(k) !== v) el.setAttribute(k, v);
    if (spec.t !== undefined && el.dataset['t'] !== spec.t) {
      el.dataset['t'] = spec.t;
      // A part of a row is silent: the row's button names it all.
      if (!el.hasAttribute('aria-hidden')) {
        el.setAttribute('aria-label', spec.t);
        el.setAttribute('role', 'note');
      }
    }
    if (spec.own !== undefined && el.dataset['own'] !== spec.own) {
      el.dataset['own'] = spec.own;
      el.textContent = spec.own;
      if (spec.icon) el.insertAdjacentHTML('afterbegin', ICON);
    }
    if (spec.press) presses.set(el, { press: spec.press, guard: spec.guard });
    if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
    if (spec.kids) patch(el, spec.kids);
    // The button and the words it answers, all from the moment they stand.
    if (spec.guard) [el, ...spec.guard.map(byKey)].forEach((x) => x && watch(x));
  });
}

const toCheck = (e: BarEntry) => e.state === 'ai' || !!e.unchecked;
const isOpen = (e: BarEntry) => e.required && (e.state === 'left' || e.state === 'cleared');
/** What the list has at its top, in the order of the form. */
const needs = (e: BarEntry) => e.state === 'draft' || toCheck(e) || isOpen(e) || e.state === 'unread' || e.state === 'writing' || e.state === 'stuck';
const whyOf = (e: BarEntry) => (e.why === undefined ? undefined : ((TEXTS.listWhy as Record<string, string>)[e.why] ?? (TEXTS.why as Record<string, string>)[e.why]));
/** The word of a list row. */
function word(e: BarEntry): { word: string; tone: string } {
  if (e.state === 'stuck') return { word: TEXTS.tagStuck, tone: 'jh-left' };
  if (e.state === 'draft') return { word: TEXTS.tagToApprove, tone: 'jh-ai' };
  if (e.state === 'unread') return { word: e.reading ? TEXTS.tagReading : TEXTS.tagUnread, tone: 'jh-left' };
  if (toCheck(e)) return { word: aiWords(e.basis).tag, tone: 'jh-ai' };
  if (e.state === 'writing') return { word: e.taking ? TEXTS.takingOut : TEXTS.starting, tone: 'jh-ai' };
  return { word: whyOf(e) ?? (e.required ? TEXTS.tagLeft : TEXTS.tagEmpty), tone: 'jh-left' };
}

/** A question with no answer because something stopped us: not "all checked". */
const unanswered = (e: BarEntry) => ['stopped', 'ai-failed', 'busy', 'unreached', 'app-busy', 'app-old', 'app-failed'].includes(e.why ?? '');

/** The counts, or what the run came to. */
function summary(v: FillView): string {
  const c = v.counts;
  const stuck = v.entries.filter((e) => e.state === 'stuck').length;
  switch (v.run_name) {
    case 'undoing':
      return TEXTS.takingOut;
    case 'undone': {
      const taken = stuck ? TEXTS.takenExcept(stuck) : v.took ? TEXTS.cleared : '';
      const edited = v.entries.filter((e) => e.state === 'edited').length;
      if (!taken && !edited) return TEXTS.nothingOut;
      return [taken, edited ? TEXTS.changedStay(edited) : TEXTS.typedStays].filter(Boolean).join(' ');
    }
    case 'next-page':
      return '';
    case 'working':
      return TEXTS.onTheWay(v.entries.filter((e) => ['yours', 'ai', 'checked', 'edited'].includes(e.state)).length, c.writing);
    default:
      if (c.approve) return TEXTS.toApprove(c.approve, c.check, c.left);
      if (c.check + c.left + c.writing > 0 || v.ai?.busy) return TEXTS.toCheck(c.check, c.left);
      return v.entries.some(unanswered) ? '' : c.unread ? TEXTS.notRead(c.unread) : TEXTS.allChecked;
  }
}

/** The run's own line of what went wrong or was stopped, and the button that takes it up again. */
function trouble(v: FillView): { text: string; again?: string; err?: true } | undefined {
  if (v.down) return { text: DOWN[v.down] ?? TEXTS.fillFailed, ...(RETRY.has(v.down) && { again: TEXTS.tryAgain }), err: true };
  if (v.run_name === 'ai-failed') return { text: TEXTS.aiFailedIn(v.counts.left), again: TEXTS.tryAgain, err: true };
  if (v.run_name === 'stopped') {
    // Stopped with nothing left unwritten is nothing to say.
    const n = v.entries.filter((e) => e.why === 'stopped').length;
    if (n) return { text: TEXTS.stoppedSome(n), again: TEXTS.writeThem };
    if (v.counts.check + v.counts.left > 0 && !v.ai?.note) return { text: TEXTS.stopped };
  }
  // Dropdowns the person's own typing kept waiting.
  if (v.run_name === 'done' && v.entries.some((e) => e.why === 'busy')) return { text: TEXTS.listsLate, again: TEXTS.tryAgain };
  return undefined;
}

/** What the AI's reading is doing, or came to, as the panel says it. `again`: the button that takes it up again. */
function aiLine(v: FillView): { text: string; sub?: string; again?: string; busy?: true; err?: true } | undefined {
  const { busy, note, n = 0 } = v.ai ?? {};
  const unread = v.counts.unread ?? 0;
  switch (busy) {
    case 'auto': return { text: TEXTS.readingAuto(v.entries.filter((e) => e.reading).length), sub: TEXTS.readingSends, busy: true };
    case 'more': return { text: TEXTS.readingMore, sub: TEXTS.readingSends, busy: true };
    case 'one': return { text: TEXTS.readingOne, sub: TEXTS.readingSends, busy: true };
    case 'page': return { text: TEXTS.readingPage, sub: `${TEXTS.noFormYet} ${TEXTS.readingSends}`, busy: true };
    case 'point': return { text: TEXTS.pointing, sub: TEXTS.pointingSends };
  }
  switch (note) {
    case 'read': return { text: TEXTS.readMore(n) };
    case 'found': return { text: TEXTS.foundMore(n) };
    case 'none': return { text: TEXTS.foundNone };
    case 'one': return { text: TEXTS.readOne };
    case 'already': return { text: TEXTS.oneIn };
    case 'left': return { text: TEXTS.oneLeft };
    case 'refused': return { text: TEXTS.oneRefused };
    case 'cant': return { text: TEXTS.oneCant };
    case 'page': return { text: TEXTS.readPageDone };
    case 'limit': return { text: TEXTS.readLimit };
    case 'long': return { text: TEXTS.readLong };
    case 'stopped': return { text: TEXTS.readStopped(unread), again: TEXTS.readThem };
    case 'stopped-more': return { text: TEXTS.readStopped(0) };
    case 'stopped-page': return { text: TEXTS.readStoppedPage, again: TEXTS.readPage };
    case 'failed': return { text: TEXTS.readFailed(unread), again: TEXTS.tryAgain, err: true };
  }
  return undefined;
}

/** Scrolls to a field and puts the cursor in it: the tags do that, in the field's own document. */
function go(e: BarEntry): void {
  own.last = e.id;
  // Still the Enter that pressed us, until the cursor is there.
  holdEnter();
  fillDo('go', e.id);
  // The list is in the way of what it led to (v1.html).
  if (own.list !== undefined) {
    own.list = undefined;
    paint();
  }
}

function nextOne(v: FillView): void {
  const from = v.entries.findIndex((e) => e.id === own.last) + 1;
  const next = [...v.entries.slice(from), ...v.entries.slice(0, from)].find((e) => toCheck(e) || isOpen(e) || e.state === 'unread');
  if (next) go(next);
}

function item(e: BarEntry, plain = false): Spec {
  const w = plain ? undefined : word(e);
  return {
    k: `go:${e.id}`, tag: 'button', cls: `jh-item ${w?.tone ?? ''}`.trim(),
    // The label is the page's own text: one line, drawn and never read as markup.
    attrs: { 'aria-label': w ? `${e.label}: ${w.word}` : e.label, title: e.label },
    press: () => go(e),
    kids: [{ k: 'l', tag: 'span', cls: 'jh-l', t: e.label, attrs: { 'aria-hidden': 'true' } },
      !!w && { k: 'w', tag: 'span', cls: 'jh-w', t: w.word, attrs: { 'aria-hidden': 'true' } }],
  };
}

const fold = (k: string, title: string, rows: BarEntry[], plain = false): Spec | false =>
  rows.length > 0 && { k, tag: 'details', kids: [{ k: 's', tag: 'summary', own: title }, ...rows.map((e) => item(e, plain))] };

const line = (k: string, t: string, cls = 'jh-s', attrs?: Record<string, string>): Spec => ({ k, cls, t, attrs });
const btn = (k: string, label: string, press: () => void, more: Partial<Spec> = {}): Spec => ({ k, tag: 'button', own: label, press, ...more });
const buttons = (k: string, ...kids: (Spec | false | undefined)[]): Spec | false => kids.some(Boolean) && { k, cls: 'jh-row', kids };

/* ---------- a draft that used the context folders (backlog 300) ---------- */

/** A second press of the same hand, on Read the draft or on the tag, lands on nothing that sends or writes. */
const DRAFT_ARM_MS = 800;
const waiting = (v: FillView) => v.entries.filter((e) => e.draft && ((e.state === 'draft' && (e.id !== own.put || !!e.why)) || e.state === 'left'));
/** With the one from the resume alone in its place. */
const other = (v: FillView) => v.entries.find((e) => e.draft && (e.state === 'ai' || e.state === 'checked') && !e.approved);
/** The draft that is open, while it can still be filled in. */
const openDraft = (v: FillView) => v.entries.find((e) => e.id === own.reading?.id && e.draft && ['draft', 'left', 'ai', 'checked'].includes(e.state) && !e.approved);
const edited = (e: BarEntry) => {
  const had = own.edits?.get(e.id);
  return had && had.of === e.draft!.value ? had.text : e.draft!.value;
};

function readDraft(id: string): void {
  // Open already: its frame has said that it is ready, and says so once.
  if (own.reading?.id === id && !own.reading.failed) return void byKey('q')?.focus({ preventScroll: true });
  own.reading = { id, at: performance.now() };
  own.small = false;
  own.list = own.away = undefined;
  paint();
  byKey('q')?.focus({ preventScroll: true });
}

function closeDraft(): void {
  own.reading = undefined;
  paint();
  focusOn('read', 'sum');
}

const armed = () => performance.now() - own.reading!.at >= DRAFT_ARM_MS;

function draftSpecs(e: BarEntry, head: Spec): (Spec | false | undefined)[] {
  const reading = own.reading!;
  const full = reading.ready === true && !!edited(e).trim();
  const q: Spec = line('q', e.label, 'jh-t jh-sum jh-three', { tabindex: '-1', title: e.label });
  return [
    // No List here: the draft has the panel.
    { ...head, kids: head.kids!.filter((k) => k && k.k !== 'list') },
    { k: 'grip', tag: 'button', cls: 'jh-grip', attrs: { 'aria-label': TEXTS.resizeLabel, title: TEXTS.resizeTip }, bind: (el) => grip(el, () => bar!) },
    own.said !== undefined && line('said', own.said, 'jh-t jh-err'),
    q,
    line('info', TEXTS.draftInfo),
    reading.failed ? line('noframe', TEXTS.draftNoFrame, 'jh-t jh-err') : {
      k: `frame:${e.id}`, tag: 'iframe', cls: 'jh-frame',
      bind: (el) => draftFrame(el as HTMLIFrameElement, { text: edited(e), files: e.draft!.files }, {
        ready: () => {
          reading.ready = true;
          paint();
        },
        failed: () => {
          reading.failed = true;
          paint();
        },
        edit: (text) => {
          (own.edits ??= new Map()).set(e.id, { of: e.draft!.value, text });
          paint();
        },
        escape: closeDraft,
      }),
    },
    e.why !== undefined && e.state === 'draft' && line('why', (TEXTS.why as Record<string, string>)[e.why] ?? TEXTS.fillFailed, 'jh-t jh-err'),
    buttons(
      'acts',
      btn('fill', TEXTS.fillIn, () => {
        if (!armed() || !full) return;
        own.put = e.id;
        own.reading = undefined;
        fillDo('draft', e.id, edited(e));
        // The next one that waits opens in its place.
        const next = view && waiting(view).find((x) => x.id !== e.id);
        if (next) return readDraft(next.id);
        paint();
        focusOn('sum');
      }, { cls: 'jh-pri', guard: ['q'], attrs: { 'aria-disabled': String(!full) } }),
      (e.state === 'draft' || e.state === 'left') && btn('plain', TEXTS.writePlain, () => {
        if (!armed()) return;
        own.plain = e.id;
        own.reading = undefined;
        fillDo('draft-plain', e.id);
        paint();
        focusOn('sum');
      }, { guard: ['q'] }),
      btn('shut', TEXTS.close, closeDraft),
    ),
  ];
}

/** What is said of a draft in the panel, over the counts. */
function draftNews(v: FillView): string | undefined {
  const is = (id: string | undefined, state: string) => v.entries.some((e) => e.id === id && e.state === state);
  if (is(own.plain, 'ai')) return TEXTS.plainDone;
  return v.entries.some((e) => e.id === own.put && e.state === 'checked' && e.approved) ? TEXTS.filledIn : undefined;
}

function specs(v: FillView): (Spec | false | undefined)[] {
  const name = v.run_name;
  const settled = name !== 'undoing' && name !== 'undone' && name !== 'next-page';
  const start = () => send({ type: 'fill-start' });
  const title = { k: 'h', cls: 'jh-title', tag: 'span' as const, own: TEXTS.appName };
  const minimise = btn('min', '−', () => {
    own.small = true;
    paint();
    byKey('show')?.focus({ preventScroll: true });
  }, { attrs: { 'aria-label': TEXTS.minimise, title: TEXTS.minimise } });
  const list = settled && v.entries.length > 0 && btn('list', TEXTS.list, () => {
    own.list = own.list === undefined ? performance.now() : undefined;
    paint();
  }, { attrs: { 'aria-expanded': String(own.list !== undefined) } });
  const head: Spec = { k: 'head', cls: 'jh-head jh-row', kids: [{ k: 'icon', tag: 'span', own: '', icon: true }, title, list, minimise] };
  if (settled && own.link?.mode) return picker(own.link, v.job?.other ? v.job : undefined, !!own.adding, linkActs);
  if (name === 'next-page') return [head, buttons('acts', btn('start', TEXTS.fillThisPage, start, { cls: 'jh-pri', guard: [] }))];
  const inPanel = settled ? openDraft(v) : undefined;
  if (inPanel) return draftSpecs(inPanel, head);
  const toApprove = settled ? waiting(v) : [];
  const withFiles = settled && !toApprove.length ? other(v) : undefined;
  const news = draftNews(v);

  const bad = trouble(v);
  const ai = settled ? aiLine(v) : undefined;
  const look = (what: 'missing' | 'point' | 'read') => () => {
    own.toAi = true;
    fillDo(what);
  };
  const reading = !!ai && [
    line('ai', ai.text, `jh-t ${ai.err ? 'jh-err' : 'jh-sum'}${ai.busy ? ' jh-busy' : ''}`, { tabindex: '-1' }),
    !!ai.sub && line('ai-sub', ai.sub),
    !!ai.again && buttons('ai-again', btn('ai-read', ai.again, look('read'), { cls: 'jh-pri', guard: ['ai'] })),
  ];
  const where = v.site !== undefined && line('site', TEXTS.site(v.site));
  if (v.ai?.busy === 'point') return [head, ...(reading || []), buttons('acts', btn('unpoint', TEXTS.cancel, () => fillDo('unpoint'))), where];
  // No form yet: nothing to count, and nothing to list.
  if (reading && !v.entries.length) {
    const close = btn('x', '×', () => {
      if (v.ai?.busy) send({ type: 'fill-stop' });
      own.closed = true;
      dismiss();
    }, { attrs: { 'aria-label': TEXTS.close, title: TEXTS.close } });
    return [{ k: 'head', cls: 'jh-head jh-row', kids: [{ k: 'icon', tag: 'span', own: '', icon: true }, title, close] }, ...reading,
      !!v.ai?.busy && buttons('acts', btn('stop', TEXTS.stop, () => send({ type: 'fill-stop' }), { guard: [] })), where];
  }
  // A job the app is only nearly sure of is used only after a yes.
  const ask = settled && v.maybe && own.answered !== v.maybe.id ? v.maybe : undefined;
  const link = own.link;
  // The job's own resume is out of date: nothing that reads one goes in before the person says which.
  const old = settled && v.resume && 'ask' in v.resume ? v.resume.ask : undefined;
  const used = v.resume && 'used' in v.resume ? v.resume.used : undefined;
  const general = (k: string) => btn('general', TEXTS.useGeneral, () => fillDo('general'), { guard: [k] });
  // Named once the app has used it.
  const job = v.job;
  // "Reading" only while we are asking about it.
  const read = v.post ?? (v.job?.read === 'failed' ? 'failed' : undefined);
  const needsJob = v.entries.some((e) => e.state === 'left' && e.why === 'needs-job');
  const open = v.entries.filter(needs);
  const optional = v.entries.filter((e) => !e.required && (e.state === 'left' || e.state === 'cleared'));
  const details = v.entries.filter((e) => e.state === 'yours');
  // Not said while the app is being asked about it, or is reading it.
  // Where the job stands is said of a page that was linked to it.
  const forWords = job ? TEXTS.forJob(job.title, job.company, job.other && job.standing) : '';
  // The app answered for this page and named no job, so every form of it can be linked from here (backlog 303). Not
  // while a question about a job is open, or a post is read, and not at all before the app has answered.
  const notInApp = !!v.noJob && !job && !ask && !read;
  // What of that resume is named: the file of ours in the form, or the answers written from it where no file is (backlog 303).
  const resumeLine = used?.name && !v.stuckFile && v.resumeIn
    ? v.resumeIn === 'file' ? TEXTS.resume(used.name, used.source) : TEXTS.answersFrom(used.name, used.source)
    : undefined;
  const sum = ai?.again && summary(v) === TEXTS.notRead(v.counts.unread ?? 0) ? '' : summary(v);
  const refusedOnes = v.entries.filter((e) => e.state === 'left' && e.why === 'refused').length;
  return [
    head,
    !!bad && line('bad', bad.text, bad.err ? 'jh-t jh-err' : 'jh-t'),
    !!bad?.again && buttons('again', btn('retry', bad.again, () => fillDo('retry'), { cls: 'jh-pri', guard: ['bad'] })),
    own.said !== undefined && line('said', own.said, 'jh-t jh-err'),
    !!ask && line('ask', TEXTS.isThis(ask.title, ask.company), 'jh-t jh-three', { title: TEXTS.isThis(ask.title, ask.company) }),
    !!ask?.link && line('ask-from', ask.link),
    !!ask && buttons(
      'answer',
      btn('yes', TEXTS.yes, () => {
        if (ask.link) return linkActs.pick(ask);
        own.answered = ask.id;
        send({ type: 'fill-do', what: 'job', id: String(ask.id) }, (ok) => {
          // Not taken: asked again.
          if (!ok) own.answered = undefined;
        });
        paint();
      }, { cls: 'jh-pri', guard: ['ask'] }),
      btn('no', TEXTS.no, () => {
        own.answered = ask.id;
        // What waited for the answer gets the general resume.
        if (ask.resume) send({ type: 'fill-do', what: 'general' }, (ok) => {
          if (!ok) own.answered = undefined;
        });
        paint();
      }, { guard: ['ask'] }),
    ),
    !!ask?.resume && line('ask-waits', TEXTS.maybeResume),
    !!old && line('old', old.locked ? TEXTS.sentOld(old.what) : !own.update ? TEXTS.resumeOld(old.what) : own.update === 'open' ? TEXTS.approveThere : TEXTS.notApproved, own.update === 'back' ? 'jh-t jh-err' : 'jh-t'),
    !!old && buttons(
      'which',
      !old.locked && !own.update && btn('update', TEXTS.updateResume, () => send({ type: 'fill-do', what: 'update-resume' }, (ok) => {
        if (ok) own.update = 'open';
      }), { cls: 'jh-pri', guard: ['old'] }),
      !old.locked && !!own.update && btn('updated', TEXTS.useUpdated, () => send({ type: 'fill-do', what: 'own' }, (ok) => {
        if (ok) own.update = 'back';
      }), { cls: 'jh-pri', guard: ['old'] }),
      general('old'),
    ),
    !!old && line('old-waits', TEXTS.resumeWaits),
    ...(reading || []),
    !!news && line('news', news, 'jh-t'),
    !!v.foldersFailed && line('folders', TEXTS.foldersFailed, 'jh-t jh-mid'),
    !!sum && { k: 'sum', cls: ai?.busy ? 'jh-t' : 'jh-t jh-sum', t: sum, attrs: { tabindex: '-1' } },
    settled && refusedOnes > 0 && v.ai?.note !== 'refused' && line('nottaken', TEXTS.notTaken(refusedOnes)),
    settled && name !== 'working' && !ai?.busy && !ai?.again && !!v.counts.unread && sum !== TEXTS.notRead(v.counts.unread) && line('unread-q', TEXTS.notRead(v.counts.unread)),
    sum === TEXTS.allChecked && v.filled && line('before', TEXTS.sentBefore),
    buttons(
      'acts',
      (name === 'working' || ai?.busy) && btn('stop', TEXTS.stop, () => send({ type: 'fill-stop' }), { guard: [] }),
      toApprove.length > 0 && btn('read', TEXTS.readDraft, () => readDraft(toApprove[0].id), { cls: 'jh-pri', guard: [] }),
      !!withFiles && btn('read', TEXTS.readFilesDraft, () => readDraft(withFiles.id), { guard: [] }),
      settled && !toApprove.length && name !== 'working' && v.counts.check + v.counts.left + (ai?.busy ? 0 : (v.counts.unread ?? 0)) > 0 &&
        btn('next', v.counts.check ? TEXTS.nextCheck : TEXTS.nextYou, () => nextOne(view!), { cls: bad || old || ask?.resume || ask?.link || link?.failed ? '' : 'jh-pri' }),
      settled && v.entries.length > 0 &&
        btn('undo', TEXTS.reset, () => fillDo('undo'), { attrs: { 'aria-label': TEXTS.resetLabel, title: TEXTS.resetTip }, guard: [] }),
      settled && name !== 'working' && !!v.ai?.link && btn('missing', v.ai.link === 'point' ? TEXTS.showQuestion : TEXTS.missing, look(v.ai.link), { cls: 'jh-txt', guard: [] }),
      name === 'undone' && btn('start', TEXTS.fillMenu, start, { cls: 'jh-pri', guard: [] }),
      name === 'undone' && v.entries.some((e) => e.state === 'cleared') && btn('back', TEXTS.putBack, () => fillDo('put-back'), { guard: [] }),
      name === 'undone' && !!v.changed && btn('theirs', TEXTS.clearChanged(v.changed), () => fillDo('clear-changed'), { guard: ['sum'] }),
    ),
    settled && v.more > 0 && buttons('more', btn('fresh', TEXTS.fillNew(v.more), () => fillDo('more'), { guard: [] })),
    settled && read === 'reading' && line('reading', v.away ? TEXTS.stillTrying : TEXTS.reading),
    settled && read === 'failed' && needsJob && line('unread', TEXTS.cantRead),
    settled && read === 'failed' && needsJob && buttons('app', btn('open', TEXTS.menuOpen, () => send({ type: 'open' }), { guard: ['unread'] }),
      name !== 'working' && btn('start', TEXTS.tryAgain, start, { guard: ['unread'] })),
    ...(settled ? linkNews(link, linkActs) : []),
    settled && notInApp && !link?.saving && needsJob && line('draft', TEXTS.why['needs-job']),
    settled && notInApp && !link?.saving && twoButtons(!!own.adding, linkActs),
    own.list !== undefined && settled && {
      k: 'rows', cls: 'jh-group', kids: [...open.map((e) => item(e)), fold('optional', TEXTS.optionalEmpty(optional.length), optional),
        fold('details', TEXTS.detailsIn(details.length), details, true)],
    },
    own.list === undefined && settled && fold('optional', TEXTS.optionalEmpty(optional.length), optional),
    settled && !!job?.line && line('warn', job.line, 'jh-t jh-warn'),
    !!(job?.title || job?.company) && { k: 'forrow', cls: 'jh-for', kids: [
      line('for', forWords, job.other ? 'jh-s jh-three' : 'jh-s jh-one', { title: forWords }),
      settled && !!job.other && !link?.note?.change && !link?.saving && btn('change', TEXTS.change, linkActs.open),
    ] },
    !!v.stuckFile && line('stuckfile', TEXTS.resumeStays, 'jh-s jh-mid'),
    !!resumeLine && line('resume', resumeLine, 'jh-s', { title: resumeLine }),
    !!used?.changed && !!v.resumeIn && line('changed', TEXTS.resumeChanged, 'jh-s jh-mid'),
    v.site !== undefined && line('site', notInApp ? `${TEXTS.site(v.site)}. ${TEXTS.notInApp}` : TEXTS.site(v.site)),
  ];
}

/** What a screen reader is told: our words and counts, never the page's or the job's. */
function spoken(v: FillView): string {
  if (v.run_name === 'next-page') return TEXTS.fillThisPage;
  const resume = v.entries.some((e) => e.state === 'left' && e.why === 'no-file');
  const picking = linkSpoken(own.link);
  if (picking) return picking;
  return [own.said, draftNews(v), v.foldersFailed ? TEXTS.foldersFailed : undefined, trouble(v)?.text, v.run_name !== 'undoing' && v.run_name !== 'undone' ? aiLine(v)?.text : undefined, resume ? TEXTS.why['no-file'] : undefined, summary(v), v.counts.unread && !v.ai?.busy && !aiLine(v)?.again && v.run_name !== 'working' && v.run_name !== 'undoing' && v.run_name !== 'undone' && summary(v) !== TEXTS.notRead(v.counts.unread) ? TEXTS.notRead(v.counts.unread) : undefined].filter(Boolean).join(' ');
}

function paint(): void {
  const v = view, s = sent;
  if ((!v && !s) || !bar) return;
  const root = bar.getRootNode() as ShadowRoot;
  const held = root.activeElement !== null && bar.contains(root.activeElement);
  const small = isSmall();
  bar.classList.toggle('jh-small', small);
  // The draft is gone from under us: the person's next press starts from the counts.
  if (v && own.reading && !openDraft(v)) own.reading = undefined;
  const open = v ? v.counts.check + v.counts.left + (v.counts.unread ?? 0) + (v.counts.approve ?? 0) : 0;
  const shown: (Spec | false | undefined)[] = s
    ? small ? [btn('show', TEXTS.appName, () => {
        sentOwn.small = false;
        if (own.away !== undefined) [own.keep, own.away] = [own.away, undefined];
        paint();
        focusOn('sum');
      }, { icon: true, attrs: { 'aria-label': TEXTS.showBar(sentStatus(s)) } })]
      : sentOwn.link?.mode ? picker(sentOwn.link, undefined, false, sentLink) : sentSpecs(s, sentHead(s), { send: sentDo, have: sentLink.open })
    : small
    ? [btn('show', open ? `${TEXTS.appName} ${open}` : TEXTS.appName, () => {
        own.small = false;
        if (own.away !== undefined) [own.keep, own.away] = [own.away, undefined];
        paint();
        byKey('sum')?.focus({ preventScroll: true });
      }, { icon: true, attrs: { 'aria-label': TEXTS.showBar(summary(v!)) } })]
    : specs(v!);
  // The live region stays first and is never rebuilt.
  patch(bar, [{ k: 'say', cls: 'jh-say', attrs: { 'aria-live': 'polite' } }, ...shown]);
  sizeBar(bar, !!byKey('grip'));
  const find = byKey('find') as HTMLInputElement | undefined;
  typeInto(find && { el: find, root, key: pickerKey, input: () => {
    picked()!.q = find.value;
    paint();
    byKey('rows')!.scrollTop = 0;
  } });
  const say = byKey('say')!;
  const text = s ? linkSpoken(sentOwn.link) ?? sentSpoken(s) : spoken(v!);
  if (say.textContent !== text) say.textContent = text;
  // A press that asked for a reading leads to what it says; the end of the pointing, back to its button.
  const to = s || small ? undefined : own.toAi ? byKey('ai') : own.toLink ? byKey('missing') : undefined;
  if (to) {
    own.toAi = own.toLink = false;
    return void (to.focus({ preventScroll: true }), settle());
  }
  // The pressed button is gone: never to the page's body.
  if (held && !(root.activeElement && bar.contains(root.activeElement))) (byKey('sum') ?? byKey('show') ?? bar).focus({ preventScroll: true });
  settle();
}

/** Small by the person's own press, or because nothing is free of the field they are in. */
const isSmall = () => (sent ? !!sentOwn.small : own.small) || own.away !== undefined;

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
const meets = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const keys = new WeakMap<Element, string>();
let keyed = 0;
const keyOf = (el: Element) => keys.get(el) ?? (keys.set(el, `t${++keyed}`), `t${keyed}`);

/** A rect of the frame's window, where the top document has it: inside the iframe's own box. Scales are not followed. */
function fromFrame(el: Element, [x, y, w, h]: number[]): Box {
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  const [ox, oy] = [r.left + el.clientLeft + (parseFloat(s.paddingLeft) || 0), r.top + el.clientTop + (parseFloat(s.paddingTop) || 0)];
  const [left, top] = [Math.max(ox + x, r.left), Math.max(oy + y, r.top)];
  const [right, bottom] = [Math.min(ox + x + w, r.right), Math.min(oy + y + h, r.bottom)];
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * What the bar must not lie on: the field the person is in (or was in before they came to us), with a key naming it, and
 * the buttons that send. In a vendor's frame these come from the frame.
 */
function inTheWay(): { field: string | undefined; avoid: Box[] } {
  const now = document.activeElement;
  // Focus that goes into another site's frame raises no focus event here.
  if (now?.localName === 'iframe') pageFocus = now;
  const at = !now || now === document.body || ours(now) ? pageFocus : now;
  const avoid: Box[] = submitButtons().map((el) => el.getBoundingClientRect());
  let field: string | undefined;
  const iframe = view?.framed && g.jhFrameEl?.isConnected ? g.jhFrameEl : undefined;
  if (iframe && frame) avoid.push(...frame.submits.map((r) => fromFrame(iframe, r)));
  if (at && at !== document.body && at.localName !== 'iframe') {
    avoid.push(at.getBoundingClientRect());
    field = keyOf(at);
  } else if (iframe && frame?.field) {
    avoid.push(fromFrame(iframe, frame.field));
    field = `f${frame.field[4]}`;
  }
  return { field, avoid: avoid.filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight) };
}

/** Whether something of the page's that stays on screen (a cookie bar, a chat button) is under this place. */
function onFixed(b: Box): boolean {
  if (!document.elementsFromPoint) return false;
  for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    for (const y of [0.15, 0.5, 0.85]) {
      const hit = document.elementsFromPoint(b.left + b.width * x, b.top + b.height * y).find((el) => !ours(el));
      for (let e = hit ?? null; e; e = e.parentElement) {
        const at = getComputedStyle(e).position;
        if (at !== 'fixed' && at !== 'sticky') continue;
        const r = e.getBoundingClientRect();
        // A whole app in a fixed box is no such thing: there only its controls count.
        if (r.width * r.height < (innerWidth * innerHeight) / 2 || hit!.closest('button, a, input, select, textarea, [role=button]')) return true;
        break;
      }
    }
  }
  return false;
}

/**
 * The bar lies on neither the field the person is in nor a button that sends the form, and off what stays on screen of
 * the page's where there is room: at the bottom, else at the top, else as its head and counts only, else small until the
 * field is left. A dialog of the page's makes all of ours dead: neither the bar nor a card is then drawn.
 */
function settle(): void {
  if (!bar) return;
  if (view || sent || bar.dataset['card'] !== undefined) bar.style.display = document.querySelector('dialog:modal') ? 'none' : '';
  // Never from under the pointer.
  if (bar.style.display === 'none' || bar.matches(':hover')) return;
  const { field, avoid } = inTheWay();
  if (own.away !== undefined && own.away !== field) {
    own.away = undefined;
    if (view || sent) return paint();
  }
  // The person is in our own list, not in the field: it stays whole.
  const picking = !!picked()?.mode || !!own.reading;
  const small = isSmall();
  /** `strict`: off what stays on screen too, at full size. */
  const place = (strict: boolean): boolean =>
    // A card with one line keeps its line: only the bar of a run has less to show.
    [[false, false], [true, false], ...((view || sent) && !small && !strict && !picking ? [[false, true], [true, true]] : [])].some(([up, tight]) => {
      bar!.classList.remove('jh-up');
      bar!.classList.toggle('jh-tight', tight);
      // Off the round button first (corner.ts).
      keepBarClear();
      if (up) bar!.classList.add('jh-up');
      const b = bar!.getBoundingClientRect();
      return !avoid.some((r) => meets(r, b)) && !(strict && onFixed(b));
    });
  if (place(true) || place(false)) return;
  if ((view || sent) && !small && !picking && field !== undefined && own.keep !== field) {
    own.away = field;
    paint();
  }
}

function watchPage(): void {
  listening = new AbortController();
  const { signal } = listening;
  let due: number | undefined;
  let checked = false;
  const soon = () => {
    due ??= requestAnimationFrame(() => {
      due = undefined;
      settle();
    });
  };
  for (const type of ['focusin', 'scroll', 'resize', 'close']) addEventListener(type, soon, { signal, capture: true });
  onCornerPlaced(() => void (signal.aborted || soon()));
  // A page may change at every frame: placing reads its layout, so for its changes at most every 250 ms (M8).
  let waits: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(waits));
  const dialogs = new MutationObserver((records) => {
    // A dialog that opens is not waited for: all of ours is dead under it.
    if (records.some((r) => r.attributeName === 'open')) soon();
    else waits ??= setTimeout(() => {
      waits = undefined;
      settle();
    }, 250);
    // The form's iframe left the page: nothing in it can say so.
    if (!checked && view?.framed && g.jhFrameEl && !g.jhFrameEl.isConnected) {
      checked = true;
      fillDo('check');
    }
  });
  dialogs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  signal.addEventListener('abort', () => dialogs.disconnect());
  // The first Escape closes what was opened last: the list, unless a strip was opened after it. A card closes by it
  // wherever the cursor is.
  addEventListener('keydown', (e) => {
    // A page's own made-up Escape could only close our list or card.
    if (e.key !== 'Escape') return;
    if (sent) return;
    if (view && own.reading && !isSmall()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return closeDraft();
    }
    if (!view) {
      if (bar?.dataset['card'] !== 'error' || bar.style.display === 'none' || g.jhStripAt !== undefined) return;
      return dismiss();
    }
    // The boxes of a form in a frame do not hear a key pressed out here.
    const pointing = view.ai?.busy === 'point';
    if (!pointing && (own.list === undefined || own.list < (g.jhStripAt ?? 0))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (pointing) return fillDo('unpoint');
    const root = bar!.getRootNode() as ShadowRoot;
    const inBar = root.activeElement !== null && bar!.contains(root.activeElement);
    own.list = undefined;
    paint();
    if (inBar) byKey('list')?.focus({ preventScroll: true });
  }, { signal, capture: true });
}

/** The tags were just opened in the top layer: the bar goes above them, with the cursor where it was. */
g.jhRaiseBar = () => {
  if (!bar?.isConnected) return;
  const at = (bar.getRootNode() as ShadowRoot).activeElement as HTMLElement | null;
  const held = at !== null && bar.contains(at);
  bar.hidePopover();
  bar.showPopover();
  if (held) at.focus({ preventScroll: true });
};

/** The element of a new bar, in the closed root and open in the top layer. */
function open(): HTMLElement {
  const root = barRoot();
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS + LINK_CSS + DRAFT_CSS);
    registerSheet(sheet);
  }
  if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  bar = document.createElement('aside');
  bar.className = 'jh-bar';
  bar.setAttribute('aria-label', TEXTS.appName);
  bar.tabIndex = -1;
  // In the page before its parts are built into it, so the live region is there to announce them.
  root.append(bar);
  raise(bar);
  return bar;
}

/** Whether the cursor is in our bar. */
const holds = () => {
  const at = (bar?.getRootNode() as ShadowRoot | undefined)?.activeElement;
  return !!at && bar!.contains(at);
};

function showRun(v: FillView): void {
  const fresh = v.run !== own.run;
  if (fresh) own = { run: v.run, small: false, list: undefined };
  if (v.post || v.job) own.adding = false;
  if (own.closed) return;
  if (view?.ai?.busy === 'point' && !v.ai?.busy && !v.ai?.note) own.toLink = true;
  // The send's panel stands in this one's place.
  if (sent) return void (view = v);
  // A new press brings back a bar the page took away.
  if (!view || (fresh && !bar?.isConnected)) {
    const held = holds();
    close();
    open();
    watchPage();
    view = v;
    paint();
    // I8: the cursor was on the card that this replaces.
    if (held) (byKey('sum') ?? bar!).focus({ preventScroll: true });
    return;
  }
  view = v;
  const tag = v.show && v.show.n !== own.shown ? v.show : undefined;
  own.shown = v.show?.n;
  if (tag) return readDraft(tag.id);
  paint();
}

/** Closed by the person: the cursor goes back to the page, unless it is in it already. */
function dismiss(): void {
  shut = cardRun;
  const now = document.activeElement;
  const away = !now || now === document.body || ours(now);
  back = pageFocus;
  close();
  if (away) giveFocusBack();
}

export const fillBar = {
  /** From fill.js in a vendor's frame: where its field and its send buttons stand. */
  places(at: { field: number[] | null; submits: number[][] }): void {
    frame = at;
    settle();
  },
  show(s: BarState): void {
    if (s.name === 'sent') return showSent(s);
    if (s.name === 'sent-none') return sent && endSent();
    if (s.name === 'fill') return showRun(s);
    if (sent) {
      // The run's own end, or a word about it: the send's panel stays.
      if (s.name !== 'starting' && !(s.name === 'error' && s.text === TEXTS.updated)) return void (view = undefined);
      sent = undefined;
    }
    const next = JSON.stringify(s);
    // The worker says "working" at every poll: the same state is left as it stands.
    if (next === shownState) return;
    const held = holds();
    if (s.name === 'ready') {
      back = pageFocus;
      close();
      if (held) giveFocusBack();
      return;
    }
    if (s.name === 'error') {
      if (s.run !== undefined && s.run === shut) return;
      // The worker's own word over a run is a line in its bar, not in its place: over answers that are still to check,
      // and its "stopped" (the address changed), which ends the run however young it is.
      const stopped = s.text === TEXTS.stopped;
      if (s.run === undefined && s.text !== TEXTS.noForm && s.text !== TEXTS.updated && view && (stopped || view.entries.some(toCheck))) {
        own.said = stopped ? TEXTS.runOver : s.text;
        // What was on its way will not come: it is left.
        const entries = view.entries.map((e) => (e.state === 'writing' ? { ...e, state: 'left', why: 'stopped' } : e));
        view = { ...view, run_name: 'done', entries, counts: { ...view.counts, left: entries.filter(isOpen).length, writing: 0 } };
        return paint();
      }
    }
    close();
    cardRun = s.name === 'error' ? s.run : undefined;
    const el = open();
    el.setAttribute('aria-live', 'polite');
    shownState = next;
    el.dataset['card'] = s.name;
    watchPage();
    if (s.name === 'starting') {
      el.append(text('jh-t', TEXTS.starting));
      // A reloaded extension leaves this page with no one to send the next state.
      orphan = setInterval(() => {
        if (!chrome.runtime?.id) fillBar.show({ name: 'error', text: TEXTS.updated });
      }, 1_000);
    } else {
      const words = text('jh-t jh-err', s.text);
      const shut = button(TEXTS.close, '', dismiss);
      if (!s.retry) el.append(words, row(shut));
      else {
        const again = button(TEXTS.tryAgain, 'jh-pri', (e) => {
          if (!trusted(e, [again, words])) return;
          fillBar.show({ name: 'starting' });
          sendMessage({ type: 'fill-do', what: 'retry' }, (reply, failed) => {
            if (failed || reply?.ok !== true) fillBar.show({ name: 'error', text: failed || TEXTS.unconfirmed });
          });
        });
        el.append(words, row(again, shut));
        parts = [words, again];
      }
    }
    settle();
    parts.forEach(watch);
    // I8: the cursor was on what this replaces.
    if (held) (el.querySelector('button') ?? el).focus({ preventScroll: true });
  },
};

const FAILED: Record<string, string> = {
  'no-form': TEXTS.noForm,
  'not-allowed': TEXTS.notAllowed,
  offline: TEXTS.offline,
  'no-ask': TEXTS.couldNotAsk,
  'old-app': TEXTS.oldApp,
  busy: TEXTS.busy,
  'no-address': TEXTS.setAddress,
  desktop: TEXTS.fillDesktop,
};

/** The line in the bar of a run for an ask the app did not take. "Nothing was filled" is not said there. */
const DOWN: Record<string, string> = {
  offline: TEXTS.unreached,
  busy: TEXTS.busy,
  'old-app': TEXTS.oldApp,
  'no-address': TEXTS.setAddress,
  desktop: TEXTS.fillDesktop,
};

/** Lines that end in a try: the app may be there, or free, the next time. */
const RETRY = new Set(['offline', 'busy', 'failed']);

/** A report with entries as the bar draws it: our own fill.js's words, taken field by field. */
function report(s: Record<string, unknown>, name: RunName): FillView {
  const o = s as Partial<FillView> & { entries: BarEntry[] };
  return {
    name: 'fill',
    run_name: name,
    run: typeof o.run === 'number' ? o.run : 0,
    counts: o.counts ?? { check: 0, left: 0, optional: 0, writing: 0 },
    more: typeof o.more === 'number' ? o.more : 0,
    entries: o.entries,
    ...(o.job && { job: o.job }),
    ...(o.maybe && { maybe: o.maybe }),
    ...(o.post && { post: o.post }),
    ...(o.resume && { resume: o.resume }),
    ...(o.resumeIn && { resumeIn: o.resumeIn }),
    ...(o.noJob && { noJob: true }),
    ...(o.away && { away: true }),
    ...(o.stuckFile && { stuckFile: true }),
    ...(typeof o.down === 'string' && { down: o.down }),
    ...(o.took && { took: true }),
    ...(o.filled && { filled: true }),
    ...(typeof o.changed === 'number' && { changed: o.changed }),
    ...(o.framed && { framed: true }),
    ...(typeof o.site === 'string' && { site: o.site }),
    ...(o.ai && { ai: o.ai }),
    ...(o.foldersFailed && { foldersFailed: true }),
    ...(o.show && { show: o.show }),
  };
}

/** The worker's `fill-ui` state (its own, or fill.js's relayed) as the bar draws it. An unknown name reads as a failure. */
export function barState(raw: unknown): BarState {
  const s = (raw ?? {}) as Record<string, unknown>;
  // The form is gone: sent, or its frame left.
  if (s['name'] === 'gone') return { name: 'ready' };
  if (s['name'] === 'sent' && typeof s['key'] === 'string') return s as never;
  if (s['name'] === 'sent-none') return { name: 'sent-none' };
  const run = RUN_NAMES.find((n) => n === s['name']);
  const reported = Array.isArray(s['entries']);
  if (run && reported) return report(s, run);
  if (run === 'working') return { name: 'starting' };
  if (run === 'done') return { name: 'ready' };
  // Said by the worker itself when the address changes under a run.
  if (run === 'stopped') return { name: 'error', text: TEXTS.stopped };
  const name = typeof s['name'] === 'string' ? s['name'] : '';
  const known = Object.hasOwn(FAILED, name) ? FAILED[name] : undefined;
  // A try again needs the run, which a report has and the worker's own word does not.
  return {
    name: 'error', text: known ?? TEXTS.fillFailed, ...(reported && RETRY.has(name) && { retry: true }),
    ...(typeof s['run'] === 'number' && { run: s['run'] }),
  };
}
