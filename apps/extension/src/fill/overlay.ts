// The tags on the fields (ui-spec "on a field", v1.html `on-fields`): who wrote each answer, why a field is left, and
// the strip with Looks right, Clear and Put back. Drawn in the filled document, a vendor's frame too, in one closed
// shadow root of our own, floating over the page: nothing goes into the page's layout and nothing to the top frame.
// Text of the user or the AI is in CSS generated content (attr) and aria-label only, so window.find() cannot read it (I9).
// Its fonts are generic names only: a page's @font-face of a named one is asked for character by character.
import { parseLook, registerSheet, setLook } from '../content/look';
import { keepFromPage, raise, SETTLE_MS, trusted, unwatch, watch } from '../content/press-guard';
import { deepActive, holdEnter, inOurs, OUR_HOSTS, typing } from '../content/submit-guard';
import { aiWords, TEXTS } from '../texts';
import type { createEngine, Entry } from './engine';
import { pointAt } from './point';
import { elementsOf, guarded, labelsOf, onePass, standIn } from './write';

type Engine = Pick<ReturnType<typeof createEngine>, 'pointed' | 'pointing' | 'entries' | 'clearable' | 'words' | 'check' | 'clear' | 'putBack' | 'blur' | 'next' | 'show'>;
type Act = 'ok' | 'ghost' | 'clear' | 'back';
/** Where the answer came from: a line, and for a saved answer the question it was saved for. */
type Source = { source?: string; question?: string };
/** `draft`: an essay's words, all of them. */
type Strip = Source & { acts: Act[]; draft?: string };
type View = {
  /** The outline round the field. */
  mark?: 'quiet' | 'ai' | 'left';
  /** The quiet icon of a detail that went in without a doubt. */
  mini?: true;
  tag?: { word: string; tone: 'ai' | 'checked' | 'left'; icon: keyof typeof PATHS };
  /** The tag is a button that opens the draft in the panel (backlog 300). */
  read?: true;
  /** With `strip` the tag is a button that opens it. */
  strip?: Strip;
  /** The check and the cross on the tag itself. `read`: the check opens the strip and approves nothing. */
  quick?: { read: boolean; cross: boolean };
  /** Under the field. */
  why?: string;
};
type Box = { left: number; top: number; right: number; bottom: number };
type Size = { w: number; h: number };
/** `whole`: all of it shows, so it may have an outline and an icon. */
type Shown = Box & { whole: boolean };
/** What one draw reads of the page: the window, and where its words and controls are. */
type Room = { vw: number; vh: number; fields: Box[]; words: Box[]; tags: Box[] };
/** What one field has drawn. The strip and the reason come and go; the rest stays while `sig` holds. */
type Item = {
  sig: string;
  box?: HTMLElement;
  mini?: HTMLElement;
  tag?: HTMLElement;
  /** The tag's word in its frame, when it is no button. */
  kind?: HTMLElement;
  /** The tag's button, when it opens a strip. */
  toggle?: HTMLButtonElement;
  /** The tag's check and cross. */
  quick?: HTMLButtonElement[];
  why?: HTMLElement;
  strip?: HTMLElement;
  /** What the open strip was built from. */
  stripSig?: string;
  buttons: HTMLButtonElement[];
  tagSize?: Size;
  whySize?: Size;
};

/** A field moved by anything that raises no scroll and no resize is followed this soon. */
const FOLLOW_MS = 250;
/** A tag with nowhere to stand is not drawn: it takes no cursor, and it measures nothing. */
const drawnTag = (item: Item | undefined) => (item?.tag?.classList.contains('off') ? undefined : item?.tag);
/** A tag that is its icon alone, at most this wide. */
const TIGHT = 32;
/** A strip squeezed below this would hide its own buttons. */
const STRIP_LEAST = 160;
/** Free room right of a field that lets its tag stand there. */
const BESIDE = 140;

const PATHS = {
  user: '<circle cx="8" cy="5" r="3"/><path d="M2.5 14c.6-3 2.7-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/>',
  key: '<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4 7h.1M7 7h.1M10 7h.1M5 9.5h6"/>',
  tick: '<path d="M3 8.5l3.5 3.5 6.5-8"/>',
  spark: '<path d="M8 1.5l1.8 4.7 4.7 1.8-4.7 1.8L8 14.5 6.2 9.8 1.5 8l4.7-1.8z"/>',
  pen: '<path d="M11 2.5l2.5 2.5L6 12.5l-3.5 1 1-3.5z"/>',
  disk: '<path d="M3 2.5h8l2.5 2.5v8.5h-10.5z"/><path d="M5.5 2.5v3h4v-3M5.5 13.5v-4h5v4"/>',
  ask: '<circle cx="8" cy="8" r="6.5"/><path d="M6 6.2a2 2 0 1 1 2.8 1.8c-.6.3-.8.7-.8 1.3M8 11.4h.01"/>',
  down: '<path d="M4 6l4 4 4-4"/>',
  cross: '<path d="M4 4l8 8M12 4l-8 8"/>',
};

const CSS = `
:host{all:initial!important;position:fixed!important;left:0!important;top:0!important;width:0!important;height:0!important;
  z-index:2147483000!important;zoom:1!important;direction:ltr!important}
@media print{:host{display:none!important}}
div,span,button{box-sizing:border-box;font:13px/1.35 system-ui,sans-serif;color:#1f2a2e}
.box,.mini,.tag,.why,.strip{position:fixed;margin:0}
[popover]{inset:auto;border:0;padding:0;overflow:visible;background:transparent}
[popover]::backdrop{display:none}
.box{pointer-events:none;border:1px solid #9db5ae;border-radius:5px}
.box.ai{border:2px solid #6a45b8}
.box.left{border:2px solid #a86a0f}
.mini{display:grid;place-items:center;width:18px;height:18px;border-radius:50%;color:#2f6b5e;background:#e4f0ec}
.tag{width:max-content;max-width:calc(100% - 8px)}
.tag:has(.act){display:flex}
/* One pill (v3.html .tagbox): the box has the border and the colour, a thin line stands before the check and the cross.
   A tag that is its icon alone keeps its own frame: the two are not drawn then. */
.tag:not(.tight):has(.act){padding:0 2px;border:1px solid currentColor;border-radius:8px;background:#f0eafb;color:#6a45b8}
.tag:not(.tight):has(.kind.left){background:#fbefd9;color:#845200}
.tag:not(.tight):has(.act)>.kind{min-height:26px;border:0;border-radius:6px;background:transparent}
.act{display:grid;place-items:center;width:26px;min-height:26px;padding:0;border:0;border-left:1px solid color-mix(in srgb,currentColor 35%,transparent);border-radius:0;cursor:pointer;background:transparent;color:inherit}
.act:last-child{border-radius:0 6px 6px 0}
.tag:not(.tight):has(.act)>button:hover{background:color-mix(in srgb,currentColor 12%,transparent)}
/* Inside the pill, so that all of the outline shows. */
.tag:not(.tight):has(.act)>button:focus-visible{outline-color:currentColor;outline-offset:-2px}
.tag:focus-visible,.strip:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
.tight .act{display:none}
.kind{display:inline-flex;align-items:center;gap:4px;margin:0;padding:2px 7px;border:1px solid currentColor;border-radius:8px;
  font-size:12px;font-weight:600;line-height:1.2;white-space:nowrap;text-align:left}
button.kind{min-height:28px;cursor:pointer}
.tight .kind>span,.tight .kind>svg~svg{display:none}
.kind:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
.kind *{font:inherit;color:inherit}
.ai{color:#6a45b8}
.checked{color:#2f6b5e}
.left{color:#845200}
.kind.ai{background:#f0eafb}
.kind.checked{background:#e4f0ec}
.kind.left{background:#fbefd9}
svg{width:13px;height:13px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.why{width:max-content;max-width:320px;padding:1px 6px;border-radius:6px;background:#fff;pointer-events:none}
.why[data-warn]{color:#845200}
.strip .why{position:static;max-width:100%}
.why.tip{display:none}
.tag:hover+.why.tip,.tag:focus-within+.why.tip{display:block}
.off{display:none!important}
.shield{position:fixed;margin:0}
.why::before,.src::before{content:attr(data-t);overflow-wrap:anywhere}
.why::before{font-size:12px;color:inherit}
.strip[popover]{display:flex;flex-direction:column;gap:8px;padding:8px 10px;max-height:calc(100% - 16px);overflow:auto;
  background:#fff;border:1px solid #9db5ae;border-radius:10px}
.src{max-height:6em;overflow:auto;flex:none}
/* The whole draft: it takes what the strip has left and scrolls there, with the buttons still in view. */
.src.draft{max-height:none;flex:0 1 auto;min-height:3em;white-space:pre-wrap}
.src::before{font-size:12px;color:#5f6d73}
.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.row{display:flex;gap:8px;flex-wrap:wrap}
.row button{display:inline-flex;align-items:center;gap:4px;min-height:30px;padding:4px 10px;border:1px solid #d8dfdc;border-radius:10px;background:#fff;cursor:pointer}
.row button *{color:inherit}
.row .ghost{visibility:hidden}
button:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
.say{position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (prefers-color-scheme:dark){
  div,span,button{color:#e2e8e6}
  .box.ai{border-color:#bda6f2}
  .box.left{border-color:#d9902b}
  .mini{color:#5fa693;background:#1f322d}
  .ai{color:#bda6f2}
  .checked{color:#5fa693}
  .left{color:#eeb765}
  .kind.ai{background:#2d2542}
  .tag:not(.tight):has(.act){background:#2d2542;color:#bda6f2}
  .tag:not(.tight):has(.kind.left){background:#3a2d17;color:#eeb765}
  .kind.checked{background:#1f322d}
  .kind.left{background:#3a2d17}
  .why{background:#1a201f}
  .why[data-warn]{color:#eeb765}
  .strip[popover],.row button{background:#1a201f;border-color:#34423f}
  .src::before{color:#9aa8a4}
}
`;

let sheet: CSSStyleSheet | undefined;
function styles(): CSSStyleSheet {
  if (sheet) return sheet;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  registerSheet(sheet);
  // The look the user chose, as the corner has it.
  chrome.storage.local.get('look').then(
    (v) => setLook(parseLook(v['look'])),
    () => setLook('page'),
  );
  return sheet;
}

const toCheck = (e: Entry) => e.state === 'ai' || !!e.unchecked;
/** engine.ts names a run so only when nothing has ever landed. */
const UNREACHED = new Set(['offline', 'old-app', 'busy', 'no-address', 'desktop', 'failed']);
function sourceOf(e: Entry): Source {
  if (e.basis === 'saved') return { source: TEXTS.savedFor, question: e.saved };
  if (e.basis === 'guess') return { source: TEXTS.guessSource };
  if (e.basis === 'self-id' && e.answer) return { source: TEXTS.selfId(e.answer) };
  return { source: e.quote ? TEXTS.fromResume(e.quote) : e.essay ? TEXTS.essaySource : undefined };
}

/** What an entry shows in a run of this name. A state not named here shows nothing. */
function view(e: Entry, run: string): View | undefined {
  // Another posting, or a run whose ask never got through (the bar says why): nothing to say on a field.
  if (run === 'next-page' || run === 'gone' || UNREACHED.has(run)) return;
  // After an Undo only what could not be taken back keeps a word.
  if ((run === 'undone' || run === 'undoing') && e.state !== 'stuck' && e.state !== 'draft') return;
  const source = sourceOf(e);
  switch (e.state) {
    case 'yours':
      return { mark: 'quiet', mini: true };
    case 'ai': {
      const { tag, icon } = aiWords(e.basis);
      return {
        mark: 'ai',
        tag: { word: tag, tone: 'ai', icon },
        strip: { ...source, acts: ['ok'] },
        quick: { read: !!e.essay, cross: true },
      };
    }
    case 'draft':
      return { mark: 'ai', tag: { word: TEXTS.tagDraft, tone: 'ai', icon: 'spark' }, read: true, ...(e.why && { why: TEXTS.why[e.why] }) };
    case 'checked':
      // Their own Fill it in: nothing of it to look at again.
      if (e.approved) return { mark: 'quiet', tag: { word: TEXTS.tagApproved, tone: 'checked', icon: 'tick' }, strip: { acts: ['ghost'] } };
      // The ghost holds Looks right's place, so Clear and Put back stand where they stood.
      return { mark: 'quiet', tag: { word: TEXTS.tagChecked, tone: 'checked', icon: 'tick' }, strip: { ...source, acts: ['ghost'] } };
    case 'edited':
      return { mark: 'quiet', tag: { word: TEXTS.tagEdited, tone: 'checked', icon: 'tick' } };
    case 'typed':
      return { mark: 'quiet', tag: { word: TEXTS.tagTyped, tone: 'checked', icon: 'key' } };
    case 'writing':
      return { mark: 'ai', tag: { word: e.taking ? TEXTS.takingOut : TEXTS.starting, tone: 'ai', icon: 'spark' } };
    case 'cleared':
      return {
        ...(e.required && { mark: 'left' }),
        tag: { word: TEXTS.tagCleared, tone: 'left', icon: 'pen' },
        strip: { ...source, acts: ['ghost', 'back'] },
      };
    case 'left': {
      const aimed = e.why === 'trap' || e.why === 'ai-use';
      if (!e.required && !aimed && e.why !== 'cant-read') return;
      return {
        ...(e.required && { mark: 'left' }),
        tag: { word: e.why === 'trap' ? TEXTS.tagAimed : TEXTS.tagLeft, tone: 'left', icon: 'pen' },
        ...(e.why && { why: TEXTS.why[e.why] }),
      };
    }
    case 'unread':
      return { mark: 'left', tag: { word: e.reading ? TEXTS.tagReading : TEXTS.tagUnread, tone: 'left', icon: 'ask' } };
    case 'stuck':
      return {
        mark: 'left',
        tag: { word: TEXTS.tagStuck, tone: 'left', icon: 'pen' },
        ...(e.unchecked && { strip: { ...source, acts: ['ok'] as Act[] }, quick: { read: !!e.essay, cross: false } }),
      };
  }
}

function make<K extends keyof HTMLElementTagNameMap>(name: K, cls: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(name);
  el.className = cls;
  return el;
}

function icon(name: keyof typeof PATHS): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  // Our own constant.
  svg.innerHTML = PATHS[name];
  return svg;
}

/** Text of others: drawn by CSS, so the page and window.find() cannot read it. */
function quiet(cls: string, value: string): HTMLElement {
  const el = make('div', cls);
  el.dataset['t'] = value;
  el.setAttribute('role', 'note');
  el.setAttribute('aria-label', value);
  return el;
}

/** Where the person sees each element of a field, and what clips it. Kept: working it out reads many styles. */
const shown = new WeakMap<Element, { at: Element[]; clips: Element[] }>();
function seenAt(el: HTMLInputElement): { at: Element[]; clips: Element[] } {
  const known = shown.get(el);
  if (known && known.at.every((a) => a.isConnected && a.getBoundingClientRect().width > 0)) return known;
  const choice = el.type === 'radio' || el.type === 'checkbox';
  const kind = el.getAttribute('role') === 'combobox' ? 'combobox' : el.type === 'file' ? 'file' : 'text';
  const at = [standIn(el, kind), ...(choice ? labelsOf(el) : [])];
  const clips: Element[] = [];
  for (let p = at[0].parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') clips.push(p);
  }
  const found = { at, clips };
  shown.set(el, found);
  return found;
}

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(v, high));
const meets = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const rect = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h });
const free = (r: Box, { vw, vh, fields, words, tags }: Room) =>
  r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh && ![fields, words, tags].some((all) => all.some((o) => meets(r, o)));

const VISIBLE = { visibilityProperty: true, opacityProperty: true };
/**
 * Where the page has words and controls in the window: nothing of ours that stays goes there.
 * ponytail: text in the page's own shadow roots and pictures are not seen. All text nodes are read at each draw.
 */
function wordsOf(vw: number, vh: number): Box[] {
  const found: Box[] = [];
  const add = (r: DOMRect) => {
    if (r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw) found.push(r);
  };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!/\S/.test(n.nodeValue!) || !n.parentElement?.checkVisibility(VISIBLE)) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) add(r);
  }
  for (const el of document.body.querySelectorAll('input, select, textarea, button'))
    if (el.checkVisibility(VISIBLE)) add(el.getBoundingClientRect());
  return found;
}

/** Nothing of the page lies over the field at this height of this element: no sticky header, no box of the page's. */
function showsAt(el: Element, own: Element[], part: number, { vw, vh }: Room): boolean {
  const r = el.getBoundingClientRect();
  const x = clamp(r.left + r.width / 2, 1, vw - 1);
  const y = clamp(r.top + clamp(r.height * part, 2, r.height - 2), 1, vh - 1);
  const hit = (el.getRootNode() as Document).elementsFromPoint(x, y).find((h) => !h.matches(OUR_HOSTS));
  // An ancestor is what is hit between the parts of a field, or where the field itself takes no pointer.
  return !!hit && own.some((o) => o.contains(hit) || hit.contains(o));
}

/** The field's box in the window; nothing when its middle does not show there. */
function boxOf(els: HTMLElement[], room: Room): Shown | undefined {
  const { vw, vh } = room;
  let box: Box | undefined;
  let clips: Element[] = [];
  const parts: Element[] = [];
  const own: Element[] = [];
  for (const el of els) {
    const seen = seenAt(el as HTMLInputElement);
    clips = seen.clips;
    own.push(...seen.at, ...((el as HTMLInputElement).labels ?? []));
    for (const a of seen.at) {
      const r = a.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      parts.push(a);
      box = box
        ? { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) }
        : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
  }
  if (!box || box.bottom <= 0 || box.top >= vh || box.right <= 0 || box.left >= vw) return;
  const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
  const cuts = clips.map((c) => c.getBoundingClientRect());
  if (cuts.some((r) => x < r.left || x > r.right || y < r.top || y > r.bottom)) return;
  if (!parts.some((a) => showsAt(a, own, 0.5, room))) return;
  const whole =
    cuts.every((r) => box.left >= r.left - 1 && box.right <= r.right + 1 && box.top >= r.top - 1 && box.bottom <= r.bottom + 1) &&
    parts.every((a) => showsAt(a, own, 0, room) && showsAt(a, own, 1, room));
  return { ...box, whole };
}

function place(el: HTMLElement | undefined, left: number, top: number, width?: number, height?: number): void {
  if (!el) return;
  const at = [`${Math.round(left)}px`, `${Math.round(top)}px`, width === undefined ? '' : `${Math.round(width)}px`, height === undefined ? '' : `${Math.round(height)}px`];
  const s = el.style;
  if (s.left !== at[0]) s.left = at[0];
  if (s.top !== at[1]) s.top = at[1];
  if (width !== undefined && s.width !== at[2]) s.width = at[2];
  if (height !== undefined && s.height !== at[3]) s.height = at[3];
}

/** The bar, which only the top document has (content/fill-bar.ts), in the same isolated world. */
const bar = globalThis as { jhRaiseBar?: () => void; jhStripAt?: number };

export function createOverlay(engine: Engine) {
  const host = document.createElement('span');
  host.setAttribute('data-jh-tags', '');
  keepFromPage(host);
  const root = host.attachShadow({ mode: 'closed' });
  root.adoptedStyleSheets = [styles()];
  const say = make('div', 'say');
  say.setAttribute('aria-live', 'polite');
  root.append(say);

  const items = new Map<string, Item>();
  let run = 'working';
  let openId: string | undefined;
  /** The strip the bar was last told of. */
  let toldOpen: string | undefined;
  let coveredId: string | undefined;
  /** The button that gets the focus once it is drawn: the one pressed is gone. */
  let wantFocus: string | undefined;
  let frame: number | undefined;
  let pointer: (() => void) | undefined;
  let gone = false;
  /** The person's Tab is moving the cursor on the page, this way. Set for the key's own task only. */
  let tabbing: { back: boolean } | undefined;
  /** The way round a tag: the element of the question they came from, and what the browser would have reached next. */
  let detour: { id: string; from: HTMLElement; next: HTMLElement | null; to: HTMLElement | null; at: number } | undefined;
  /** The page takes the cursor back from our tags (a dialog that keeps it): Tab makes no more detours here. */
  let pulled = false;
  let moving = false;
  /** The elements of each entry. A draw comes four times a second: the page is searched again only when one has gone. */
  const found = new Map<string, HTMLElement[]>();
  function fieldsOf(entries: Entry[]): void {
    // An empty list passes `every`: a form that was out of the page is searched for again.
    const held = (id: string) => found.get(id)?.length && found.get(id)!.every((el) => el.isConnected && (el.getAttribute('data-jh-f') ?? el.getAttribute('data-jh-g')) === id);
    if (entries.every((e) => held(e.id))) return;
    onePass(() => entries.forEach((e) => found.set(e.id, elementsOf(e.id))));
  }

  const announce = (text: string) => {
    say.textContent = '';
    say.textContent = text;
  };

  function draw(name?: string): void {
    if (name !== undefined) run = name;
    if (!gone) frame ??= requestAnimationFrame(render);
  }

  function close(): void {
    openId = wantFocus = undefined;
    draw();
  }

  /** The chosen option of a radio group or a Yes/No pair: with the cursor on it, one more Enter or Space changes nothing. */
  const chosenOf = (id: string): HTMLElement | undefined =>
    elementsOf(id).find((el) => (el.localName === 'button' ? el.getAttribute('aria-pressed') === 'true' : (el as HTMLInputElement).type === 'radio' && (el as HTMLInputElement).checked));

  /** Where Tab leaves a question: the chosen radio, else the last of its elements. */
  function lastStop(id: string): HTMLElement | undefined {
    const els = elementsOf(id);
    const first = els[0] as HTMLInputElement | undefined;
    return first?.type === 'radio' ? (els.find((e) => (e as HTMLInputElement).checked) ?? first) : els.at(-1);
  }

  /**
   * Where the cursor is left for a question the app goes to: a one-line text box left for the person or filled from their
   * details (they came to type), else the open strip, else our tag; a text area with neither and nothing to check takes it
   * itself. An answer to check, or just checked, never puts it in the page's text box, where an Enter would send the form.
   * Never an option or a button that acts: undefined, nowhere.
   */
  function landing(id: string): HTMLElement | undefined {
    const el = chosenOf(id) ?? elementsOf(id)[0];
    const e = engine.entries().find((x) => x.id === id);
    // A custom dropdown is an input too, and acts on Enter and Space.
    if ((e?.state === 'left' || e?.state === 'cleared' || e?.state === 'yours') && el?.matches('input:not([role]), input[role=textbox]') && typing(el)) return el;
    const item = items.get(id);
    return item?.strip ?? drawnTag(item) ?? (e && !toCheck(e) && el?.localName === 'textarea' ? el : undefined);
  }

  /** Scrolls to a field and puts the cursor in it. */
  function go(id: string): void {
    const el = chosenOf(id) ?? elementsOf(id)[0];
    if (!el) return;
    // A styled-away file input or radio shows as what is around it.
    (el.checkVisibility({ visibilityProperty: true }) ? el : (el.parentElement ?? el)).scrollIntoView({ block: 'center', behavior: 'instant' });
    holdEnter();
    guarded(() => el.focus({ preventScroll: true }));
  }

  /** Goes to a field and opens its strip, when it has one and `strip` asks for it. */
  function open(id: string, strip = true): void {
    const e = engine.entries().find((x) => x.id === id);
    openId = strip && e && view(e, run)?.strip ? id : undefined;
    wantFocus = undefined;
    go(id);
    // Drawn now, and the cursor moved on in the same task: no key finds it on an option.
    if (frame !== undefined) cancelAnimationFrame(frame);
    render();
    const to = landing(id);
    if (to) return void guarded(() => to.focus({ preventScroll: true }));
    guarded(() => (deepActive() as HTMLElement | null)?.blur());
    // Not drawn yet: the strip, or the tag, takes the cursor when it is.
    wantFocus = openId ? `strip:${id}` : `box:${id}`;
  }

  /** On to the next AI answer to check, round the form; the tag just checked when there is none. */
  function looksRight(id: string, drawn: string | undefined): void {
    // The page changed the words since the strip was drawn: it is drawn again, for these, and they stay to check.
    if (!engine.check(id, drawn)) return;
    const list = engine.entries();
    const from = list.findIndex((e) => e.id === id) + 1;
    const next = [...list.slice(from), ...list.slice(0, from)].find((e) => toCheck(e) && elementsOf(e.id).length);
    if (next) return open(next.id);
    open(id, false);
  }

  /** A second press of the same hand lands where the first did, not on the page, while what comes up there settles. */
  function shield(at: DOMRect): void {
    const el = make('div', 'shield');
    el.style.cssText = `left:${at.left}px;top:${at.top}px;width:${at.width}px;height:${at.height}px`;
    el.addEventListener('mousedown', (e) => e.preventDefault());
    root.append(el);
    raise(el);
    setTimeout(() => el.remove(), SETTLE_MS);
  }

  function button(key: string, id: string, question: () => Element[], act: (e: MouseEvent) => void): HTMLButtonElement {
    const b = make('button', '');
    b.type = 'button';
    // Reached only by our detour from the field: at the end of the document, the browser's own Tab would be held in it.
    b.tabIndex = -1;
    b.dataset['k'] = `${key}:${id}`;
    // A press on ours never takes the cursor out of a field: the blur would redraw what is being pressed.
    b.addEventListener('mousedown', (e) => {
      if (typing(deepActive())) e.preventDefault();
    });
    // As for any of our controls: seen, still, and not just come up (press-guard).
    b.addEventListener('click', (e) => {
      let told = false;
      const covered = () => {
        told = true;
        coveredId = id;
        announce(TEXTS.tagCovered);
        draw();
      };
      // A check or cross that came too soon after the page moved says so: it is pressed without opening anything.
      if (!trusted(e, [b, ...question()], covered, window !== window.top)) return void (!told && key.startsWith('tag-') && announce(TEXTS.tagMoved));
      // A cursor that was still waited for is waited for no longer: they are here now.
      coveredId = wantFocus = undefined;
      act(e);
      draw();
    });
    return b;
  }

  /** The outline, the quiet icon and the tag. */
  function build({ id, label }: Entry, v: View, sig: string): Item {
    const item: Item = { sig, buttons: [] };
    const add = <T extends HTMLElement>(el: T): T => root.appendChild(el);
    if (v.mark) item.box = add(make('div', `box ${v.mark}`));
    if (v.mini) {
      const mini = make('span', 'mini');
      mini.setAttribute('role', 'img');
      mini.setAttribute('aria-label', `${TEXTS.fromDetails}: ${label}`);
      mini.title = TEXTS.fromDetails;
      mini.append(icon('user'));
      item.mini = add(mini);
    }
    if (!v.tag) return item;
    item.tag = add(make('div', 'tag'));
    // It keeps the cursor after a check or a cross, and takes it for a question that is no text box.
    item.tag.tabIndex = -1;
    item.tag.dataset['k'] = `box:${id}`;
    item.tag.setAttribute('role', 'group');
    item.tag.setAttribute('aria-label', `${v.tag.word}: ${label}`);
    const words = make('span', '');
    words.textContent = v.tag.word;
    if (v.read) {
      const read = button('tag', id, () => [], () => engine.show(id));
      read.className = `kind ${v.tag.tone}`;
      read.setAttribute('aria-label', `${v.tag.word}: ${label}`);
      read.append(icon(v.tag.icon), words);
      item.tag.append(read);
      item.toggle = read;
      item.buttons.push(read);
      raise(item.tag);
      watch(read);
      return item;
    }
    if (!v.strip) {
      const kind = make('span', `kind ${v.tag.tone}`);
      // It can hold the cursor when it replaces a button that had it.
      kind.tabIndex = -1;
      kind.dataset['k'] = `tag:${id}`;
      kind.setAttribute('role', 'note');
      kind.setAttribute('aria-label', [`${v.tag.word}: ${label}`, v.why].filter(Boolean).join('. '));
      kind.append(icon(v.tag.icon), words);
      item.tag.append(kind);
      item.kind = kind;
      return item;
    }
    const toggle = button('tag', id, () => [], () => (openId = openId === id ? undefined : id));
    toggle.className = `kind ${v.tag.tone}`;
    toggle.setAttribute('aria-label', `${v.tag.word}: ${label}`);
    toggle.append(icon(v.tag.icon), words, icon('down'));
    item.tag.append(toggle);
    item.toggle = toggle;
    item.buttons.push(toggle);
    if (v.quick) {
      const { read, cross } = v.quick;
      // What the check approves: the words that stood there when the tag was drawn.
      const drawn = engine.words(id);
      const quick = (key: string, word: string, glyph: keyof typeof PATHS, act: () => void) => {
        const b = button(key, id, () => [], (e) => {
          // By mouse: a second click would land on what comes up there, or on the page.
          if (e.detail && !(read && key === 'tag-ok')) shield(item.tag!.getBoundingClientRect());
          act();
        });
        b.className = 'act';
        b.title = word;
        b.setAttribute('aria-label', `${word}: ${label}`);
        b.append(icon(glyph));
        item.tag!.append(b);
        (item.quick ??= []).push(b);
      };
      quick('tag-ok', read ? TEXTS.readIt : TEXTS.looksRight, 'tick', () => {
        if (read) return void (openId = id);
        if (engine.check(id, drawn)) return;
        // The page changed the words: the strip asks again, in sight. A cursor on us waits on it.
        openId = id;
        if (root.activeElement) wantFocus = `strip:${id}`;
      });
      if (cross)
        quick('tag-clear', TEXTS.clear, 'cross', () => void engine.clear(id));
    }
    raise(item.tag);
    watch(toggle);
    item.quick?.forEach(watch);
    return item;
  }

  function buildStrip(item: Item, { id, label }: Entry, { source, question, draft, acts }: Strip): void {
    const strip = root.appendChild(make('div', 'strip'));
    strip.dataset['id'] = id;
    strip.dataset['k'] = `strip:${id}`;
    strip.tabIndex = -1;
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', label);
    item.strip = strip;
    if (source) strip.append(quiet('src', source));
    if (question) {
      const asked = strip.appendChild(quiet('src clamp', `“${question}”`));
      asked.title = question;
    }
    if (draft) strip.append(quiet('src draft', draft));
    const drawn = engine.words(id);
    const row = strip.appendChild(make('div', 'row'));
    for (const act of acts) {
      const word = act === 'ok' || act === 'ghost' ? TEXTS.looksRight : act === 'clear' ? TEXTS.clear : TEXTS.putBack;
      const b = button(act, id, () => [strip], (e) => {
        if (act === 'ok') {
          // By mouse: the next strip comes up elsewhere, and a second click here would land on the page.
          if (e.detail) shield(b.getBoundingClientRect());
          return looksRight(id, drawn);
        }
        // Each gives way to the other, in the same place: the cursor waits on the strip. One left in a field stays there.
        if (root.activeElement) wantFocus = `strip:${id}`;
        if (act === 'clear') void engine.clear(id);
        else void engine.putBack(id);
      });
      b.setAttribute('aria-label', `${word}: ${label}`);
      if (act === 'ok' || act === 'ghost') b.append(icon('tick'));
      const words = make('span', '');
      words.textContent = word;
      b.append(words);
      row.append(b);
      if (act === 'ghost') {
        b.className = 'ghost';
        b.disabled = true;
        b.setAttribute('aria-hidden', 'true');
      } else item.buttons.push(b);
    }
    raise(strip);
    watch(strip);
    for (const b of item.buttons) if (b !== item.toggle) watch(b);
  }

  function dropStrip(item: Item): void {
    if (!item.strip) return;
    for (const b of item.buttons.filter((x) => x !== item.toggle)) unwatch(b);
    unwatch(item.strip);
    item.strip.remove();
    item.strip = undefined;
    item.buttons = item.toggle ? [item.toggle] : [];
  }

  function drop(id: string): void {
    const item = items.get(id);
    if (!item) return;
    dropStrip(item);
    if (item.toggle) unwatch(item.toggle);
    item.quick?.forEach(unwatch);
    for (const n of [item.box, item.mini, item.tag, item.why]) n?.remove();
    items.delete(id);
  }

  /** The reason under a field, or in the open strip, which lies over that place. */
  function reason(item: Item, v: View, id: string, modal: boolean): void {
    const text = coveredId === id ? TEXTS.tagCovered : item.strip ? undefined : v.why;
    if (item.why?.dataset['t'] === text && (item.strip ? item.why?.parentNode === item.strip : item.why?.parentNode === root)) return;
    item.why?.remove();
    item.why = item.whySize = undefined;
    if (!text) return;
    item.why = quiet('why', text);
    if (v.tag?.word === TEXTS.tagAimed || text === TEXTS.why['ai-use']) item.why.dataset['warn'] = '';
    if (item.strip) item.strip.append(item.why);
    // Right after its tag: the sheet shows it from there on hover and focus, when it has no free place.
    else if (item.tag) item.tag.after(item.why);
    else root.append(item.why);
    if (modal && !item.strip) raise(item.why);
  }

  /** Where each part of one field stands, from sizes read before. */
  function layout(item: Item, box: Shown, room: Room): void {
    const { left, top, right, bottom, whole } = box;
    const { vw, vh } = room;
    item.box?.classList.toggle('off', !whole);
    place(item.box, left - 3, top - 3, right - left + 6, bottom - top + 6);
    if (item.mini) {
      const [x, y] = [Math.min(right + 4, vw - 20), (top + bottom) / 2 - 9];
      item.mini.classList.toggle('off', !whole || !free(rect(x, y, 18, 18), room));
      place(item.mini, x, y);
    }
    let under = bottom + 4;
    if (item.tag && item.tagSize) {
      const { w, h } = item.tagSize;
      const x = clamp(right - w, 4, vw - w - 4);
      // Right of the field, under it, over it: the first that covers no word, no control and no field.
      // At whole pixels, as they are drawn: a part of one is no reason to lose the check.
      const spots = [vw - right >= BESIDE ? [right + 8, top] : undefined, [x, under], [x, top - h - 4]].map((s) => s?.map(Math.round));
      const at = spots.find((s) => s && free(rect(s[0], s[1], w, h), room));
      // None: the icon alone, on a corner of the field where it lies on no other tag: a click meant for one must not
      // act for another. No such corner: it is not drawn, and the strip still has both. Its name still says it all.
      item.tag.classList.toggle('tight', !at);
      const [east, west] = [clamp(right - TIGHT, 4, vw - TIGHT - 2), clamp(left, 4, vw - TIGHT - 2)];
      const corners = [[east, top - h / 2], [east, bottom - h / 2], [west, top - h / 2], [west, bottom - h / 2]];
      const spot = at ?? corners.find(([cx, cy]) => !room.tags.some((o) => meets(rect(cx, cy, TIGHT, h), o)));
      item.tag.classList.toggle('off', !spot);
      if (spot) {
        place(item.tag, spot[0], spot[1]);
        room.tags.push(rect(spot[0], spot[1], at ? w : TIGHT, h));
      }
      // The reason shares the line when both fit; else it goes below the tag.
      if (at === spots[1] && (!item.whySize || item.whySize.w + w + 8 > right - left)) under += h + 4;
    }
    if (!item.strip) {
      if (!item.why) return;
      const { w, h } = item.whySize!;
      const x = clamp(left, 4, vw - w - 4);
      const tip = item.why.dataset['t'] !== TEXTS.tagCovered && !!item.kind && !free(rect(x, under, w, h), room);
      item.why.classList.toggle('tip', tip);
      // A reason that shows on focus needs a tag our detour comes to.
      if (item.kind) item.kind.toggleAttribute('data-stop', tip);
      if (!tip) return place(item.why, x, under);
      // Then it stands by the tag that was pointed at, not on the words that left it no room.
      const tag = item.tag!;
      // Under the field too, never on its right edge.
      return place(item.why, clamp(parseFloat(tag.style.left), 4, vw - w - 4), Math.max(parseFloat(tag.style.top) + item.tagSize!.h, bottom) + 2);
    }
    const width = Math.min(Math.max(right - left, 240), 560, vw - 16);
    place(item.strip, clamp(left, 8, vw - width - 8), 0, width);
    // A long source or draft scrolls, by keyboard too.
    for (const src of item.strip.querySelectorAll<HTMLElement>('.src')) {
      if (src.scrollHeight <= src.clientHeight) continue;
      // Scrolls by keyboard, from our own walk of the strip.
      src.tabIndex = -1;
      src.dataset['k'] = `${src.classList.contains('draft') ? 'draft' : 'src'}:${item.strip.dataset['id']}`;
    }
    // Under the field, else over it, so that the answer it asks about shows, and never over its own tag, where the check
    // is; all of it in the window, or a press on a part outside is refused.
    const tag = drawnTag(item)?.getBoundingClientRect();
    const below = Math.max(under, tag ? tag.bottom + 4 : under);
    const above = Math.min(top, tag ? tag.top : top) - 4;
    // All it would take: what shows, and what it and the draft keep back to scroll.
    const draft = item.strip.querySelector('.draft');
    const h = item.strip.offsetHeight + item.strip.scrollHeight - item.strip.clientHeight + (draft ? draft.scrollHeight - draft.clientHeight : 0);
    const [down, up] = [vh - 8 - below, above - 8];
    const goesUnder = h <= down || (h > up && down >= up);
    // A tall strip is made to fit its side and scrolls. Where neither side has room for it, it lies over the field.
    const space = goesUnder ? down : up;
    const fits = h <= space || space >= STRIP_LEAST;
    item.strip.style.maxHeight = `${Math.round(fits ? space : vh - 16)}px`;
    const y = !fits ? Math.max(8, vh - 8 - h) : goesUnder ? below : above - Math.min(h, space);
    item.strip.style.top = `${Math.round(y)}px`;
  }

  function render(): void {
    frame = undefined;
    const held = (root.activeElement as HTMLElement | null)?.dataset['k'];
    // All reads of the page first, then all writes: one layout a draw.
    // The page moved on, or the run ended: nothing is pointed at any more.
    if (pointer && !engine.pointing()) pointer = void pointer();
    // None of them while the person looks for a question.
    const entries = pointer ? [] : engine.entries();
    fieldsOf(entries);
    // The window without its scroll bars: what reaches under one is cut.
    const se = document.scrollingElement ?? document.documentElement;
    const room: Room = { vw: se.clientWidth, vh: se.clientHeight, fields: [], words: [], tags: [] };
    const fields = entries.map((e) => ({ e, box: boxOf(found.get(e.id)!, room) }));
    room.fields = fields.flatMap((f) => (f.box ? [f.box] : []));
    // A native modal dialog makes all of ours inert, and lies over what is not in the top layer: words only, no buttons.
    const modal = !!document.querySelector('dialog:modal');
    const wanted = new Map<string, { e: Entry; v: View; box: Shown }>();
    for (const { e, box } of fields) {
      let v = box && view(e, run);
      if (v && modal) v = { tag: v.tag, why: v.why };
      if (box && v) wanted.set(e.id, { e, v, box });
    }
    if (wanted.size) room.words = wordsOf(room.vw, room.vh);
    for (const id of items.keys()) if (!wanted.has(id)) drop(id);
    if (wanted.size && !host.isConnected) document.documentElement.append(host);
    let raised = false;
    // Each field's words are read by its id: one search of the page for all of them.
    onePass(() => {
      for (const [id, { e, v }] of wanted) {
        // No cross where a Clear would do nothing: in doubt, or typed over.
        if (v.quick?.cross) v.quick.cross = engine.clearable(id);
        // With a check on the tag, the words it approves are part of what was drawn.
        const sig = JSON.stringify([v.mark, v.mini, v.tag, !!v.strip, v.quick, v.quick && engine.words(id), e.label, modal]);
        if (items.get(id)?.sig !== sig) {
          drop(id);
          const made = build(e, v, sig);
          items.set(id, made);
          raised ||= !!made.tag;
          if (modal && made.tag) raise(made.tag);
        }
        const item = items.get(id)!;
        const opened = openId === id && !!v.strip;
        item.toggle?.setAttribute('aria-expanded', String(opened));
        // Clear is asked about for the open one only (engine.clearable); a `stuck` answer has none.
        const draft = opened && e.essay ? engine.words(id) : undefined;
        const strip = opened ? { ...v.strip!, draft, acts: e.state !== 'stuck' && e.state !== 'cleared' && engine.clearable(id) ? [...v.strip!.acts, 'clear' as const] : v.strip!.acts } : undefined;
        const stripSig = strip && JSON.stringify(strip);
        if (item.stripSig !== stripSig) {
          dropStrip(item);
          if (strip) buildStrip(item, e, strip);
          item.stripSig = stripSig;
        }
        reason(item, v, id, modal);
      }
    });
    // A node's size does not change while it stands: read once, after all are in the page.
    for (const item of items.values()) {
      if (item.tag) item.tagSize ??= { w: item.tag.offsetWidth, h: item.tag.offsetHeight };
      if (item.why) item.whySize ??= { w: item.why.offsetWidth, h: item.why.offsetHeight };
    }
    for (const [id, { box }] of wanted) layout(items.get(id)!, box, room);
    // The bar goes above the tags just opened, and an open strip above the bar.
    if (raised && bar.jhRaiseBar) {
      bar.jhRaiseBar();
      for (const item of items.values()) {
        item.strip?.hidePopover();
        item.strip?.showPopover();
      }
    }
    if (openId !== toldOpen) {
      toldOpen = openId;
      bar.jhStripAt = openId === undefined ? undefined : performance.now();
    }
    keepFocus(held, entries);
  }

  /**
   * After a press and after a redraw the cursor is on something to use: the button meant to have it, the tag that replaced
   * ours, else the field, else the next question.
   */
  function keepFocus(held: string | undefined, entries: Entry[]): void {
    // A cursor waited for is not taken from them where they are now: a frame of the page's, or another document.
    const on = document.activeElement;
    if (held === undefined) {
      // Without the window's focus (find bar, address bar, devtools) nothing is taken, and the wait stays.
      if (!document.hasFocus()) return;
      if (on && on !== document.body && on !== host) wantFocus = undefined;
    }
    const key = wantFocus ?? held;
    if (key === undefined) return;
    const ofKey = (k: string) => [...root.querySelectorAll<HTMLElement>('[data-k]')].find((x) => x.dataset['k'] === k);
    const id = key.slice(key.indexOf(':') + 1);
    const meant = ofKey(key);
    // A check or cross whose tag shrank to its icon is not drawn: the cursor goes to the tag itself.
    const el = (meant?.matches('.tight .act') ? undefined : meant) ?? ofKey(`box:${id}`) ?? ofKey(`tag:${id}`);
    // Still wanted while only its stand-in is there.
    if (meant) wantFocus = undefined;
    if (el) {
      if (root.activeElement !== el) el.focus({ preventScroll: true });
      return;
    }
    if (held === undefined) return;
    // Only out of sight (its field scrolled away): the cursor is on nothing and waits for this tag, as a whole: a Space
    // meant to scroll must not press a button that acts. Never into the page: an Enter would send the form from a text box.
    const e = entries.find((x) => x.id === id);
    if (!items.has(id) && e && view(e, run)?.tag && elementsOf(id).length) return void (wantFocus = `box:${id}`);
    wantFocus = undefined;
    const to = [id, engine.next(id), ...entries.map((e) => e.id)].find((x) => x !== undefined && elementsOf(x).length);
    if (to === undefined) return;
    holdEnter();
    guarded(() => landing(to)?.focus({ preventScroll: true }));
  }

  /** The field and, for a choice, its labels. */
  const inField = (id: string, path: EventTarget[]) =>
    elementsOf(id).some((el) => path.includes(el) || [...((el as HTMLInputElement).labels ?? [])].some((l) => path.includes(l)));

  /** A click or a key of the person's: what moves the cursor from here on is them, not the page taking it back. */
  function theirs(ev: Event): void {
    if (ev.isTrusted && detour) detour.at = -Infinity;
  }

  /** The person is elsewhere: the strip closes. Once they are on the page, no focus of ours follows them. */
  function elsewhere(ev: Event): void {
    const path = ev.composedPath();
    if (path.includes(host)) return;
    if (ev.type === 'focusin') spoken(path[0]);
    // Moved within moments of our stop with no click or key of the person's: the page took the cursor back.
    if (ev.type === 'focusin' && detour && !moving && !inOurs() && performance.now() - detour.at < 500) {
      pulled = true;
      const to = detour.to;
      detour = undefined;
      if (to?.isConnected) return to.focus({ preventScroll: true });
    }
    // Our own write and our own move of the cursor close nothing.
    if (!ev.isTrusted || inOurs()) return;
    wantFocus = undefined;
    if (openId !== undefined && !inField(openId, path)) close();
  }

  /** An AI answer says so when the cursor comes into it. */
  function spoken(at: EventTarget | undefined): void {
    const id = at instanceof Element ? at.getAttribute('data-jh-f') : null;
    const e = id === null ? undefined : engine.entries().find((x) => x.id === id);
    announce(e && toCheck(e) && run !== 'undone' ? aiWords(e.basis).unchecked : '');
  }

  /** What the keyboard can stop at in the tags of one field, in order. */
  function stopsOf(item: Item): HTMLElement[] {
    const inStrip = [...(item.strip?.querySelectorAll<HTMLElement>('.src[tabindex], button:not(:disabled)') ?? [])];
    // A tag that is not drawn is no stop.
    if (item.tag && !drawnTag(item)) return inStrip;
    const tag = item.toggle ?? (item.kind?.hasAttribute('data-stop') ? item.kind : undefined);
    // With no room for them the check and the cross are in the strip only.
    const quick = item.tag?.classList.contains('tight') ? [] : (item.quick ?? []);
    return tag ? [tag, ...quick, ...inStrip] : inStrip;
  }

  /*
   * Our tags stand at the end of the document, so Tab makes a detour to them, and is never a trap: the browser moves the
   * cursor as the page has it, and only when it leaves a tagged question (or, backwards, comes into one) does it stop at
   * the tag on the way. From there it goes on to where the browser was going, or back to where it came from.
   */
  function leaving(ev: FocusEvent): void {
    const way = tabbing;
    if (!way || pulled || !ev.isTrusted || ev.composedPath().includes(host)) return;
    const from = ev.composedPath()[0] as HTMLElement;
    const to = ev.relatedTarget as HTMLElement | null;
    const [inside, outside] = way.back ? [to, from] : [from, to];
    if (!inside) return;
    for (const [id, item] of items) {
      if (!inField(id, [inside]) || (outside && inField(id, [outside]))) continue;
      tabbing = undefined;
      // An edit counts now: its tag may have no button, and then there is no detour.
      engine.blur(id);
      const e = engine.entries().find((x) => x.id === id);
      const stop = stopsOf(item)[0];
      if (!stop || (item.toggle && !(e && view(e, run)?.strip))) return;
      stop.focus({ preventScroll: true });
      if (root.activeElement === stop) detour = { id, to, at: performance.now(), ...(way.back ? { from: inside, next: from } : { from, next: to }) };
      // A focus trap of the page took the cursor back: on to where the browser was going.
      else if (to && deepActive() && deepActive() !== document.body) to.focus({ preventScroll: true });
      return;
    }
  }

  const moveTo = (el: HTMLElement) => {
    moving = true;
    el.focus({ preventScroll: false });
    moving = false;
    return deepActive() === el;
  };

  /** The default is prevented only when the cursor really moved: else the browser's own Tab does. */
  function tab(ev: KeyboardEvent): void {
    const on = root.activeElement as HTMLElement | null;
    if (!on) {
      tabbing = { back: ev.shiftKey };
      // The browser moves the cursor in the key's own task, before any timer.
      setTimeout(() => (tabbing = undefined));
      return;
    }
    const id = on.dataset['k']!.slice(on.dataset['k']!.indexOf(':') + 1);
    const item = items.get(id);
    const stops = item ? stopsOf(item) : [];
    const at = stops.indexOf(on);
    let within = at < 0 ? undefined : stops[at + (ev.shiftKey ? -1 : 1)];
    // From the tag itself, and from the open strip as a whole, on into what they hold.
    if (on === item?.tag && !ev.shiftKey) within = stops[0];
    else if (on === item?.strip) {
      const first = stops.findIndex((x) => item.strip!.contains(x));
      within = ev.shiftKey ? stops[(first < 0 ? stops.length : first) - 1] : stops[first];
    }
    if (within) {
      within.focus({ preventScroll: true });
      if (root.activeElement === within) ev.preventDefault();
      return;
    }
    const way = detour?.id === id ? detour : undefined;
    // Out of our tags by their own key: what moves the cursor next is them.
    detour = undefined;
    const from = way?.from.isConnected ? way.from : lastStop(id);
    if (ev.shiftKey) {
      if (from && moveTo(from)) ev.preventDefault();
    } else if (way?.next?.isConnected && moveTo(way.next)) ev.preventDefault();
    // Else back to the question, and the browser's own Tab goes on from there.
    else if (from) moveTo(from);
  }

  /**
   * A key that scrolls, at that end of a long source or draft: the browser would go on to scroll the page, and take the
   * field and this strip away.
   */
  function pastEnd({ key, shiftKey }: KeyboardEvent): boolean {
    const at = root.activeElement;
    if (!at?.matches('.src')) return false;
    if (['ArrowDown', 'PageDown', 'End'].includes(key) || (key === ' ' && !shiftKey)) return at.scrollTop + at.clientHeight >= at.scrollHeight - 1;
    return (['ArrowUp', 'PageUp', 'Home'].includes(key) || key === ' ') && at.scrollTop <= 0;
  }

  function onKey(ev: KeyboardEvent): void {
    if (!ev.isTrusted || pointer) return;
    // A key in our own tags is part of the detour; a page that takes the cursor back between two such keys is still told.
    if (!root.activeElement) theirs(ev);
    // Their Tab ends any wait for a tag of ours. With the cursor on nothing it has lost its place: back to the question,
    // unscrolled, and the browser's own Tab goes on from there.
    if (ev.key === 'Tab') {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      const from = wantFocus !== undefined && document.activeElement === document.body ? lastStop(wantFocus.slice(wantFocus.indexOf(':') + 1)) : undefined;
      if (from) {
        holdEnter();
        guarded(() => from.focus({ preventScroll: true }));
      }
      wantFocus = undefined;
      return tab(ev);
    }
    // Space on a tag or a strip as a whole acts on nothing, and would scroll the page under them.
    if ((ev.key === ' ' && root.activeElement?.matches('.tag, .strip, span.kind')) || pastEnd(ev)) return ev.preventDefault();
    if (ev.key !== 'Escape' || openId === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    const id = openId;
    const inside = root.activeElement !== null;
    close();
    if (inside) wantFocus = `tag:${id}`;
  }

  const redraw = () => draw();
  const listening = new AbortController();
  const { signal } = listening;
  addEventListener('scroll', redraw, { capture: true, passive: true, signal });
  addEventListener('resize', redraw, { passive: true, signal });
  addEventListener('keydown', onKey, { capture: true, signal });
  addEventListener('focusin', elsewhere, { capture: true, signal });
  addEventListener('focusout', leaving, { capture: true, signal });
  addEventListener('pointerdown', elsewhere, { capture: true, signal });
  addEventListener('pointerdown', theirs, { capture: true, signal });
  const follow = setInterval(redraw, FOLLOW_MS);

  return {
    draw,
    open,
    /** The person is to press the question we missed. */
    point(): void {
      openId = undefined;
      pointer?.();
      pointer = pointAt((at) => {
        pointer = undefined;
        void engine.pointed(at);
        draw();
      });
      draw();
    },
    /** They gave up in the panel. */
    unpoint(): void {
      pointer?.();
      pointer = undefined;
      draw();
    },
    destroy(): void {
      gone = true;
      pointer?.();
      listening.abort();
      clearInterval(follow);
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const id of items.keys()) drop(id);
      host.remove();
      if (toldOpen !== undefined) bar.jhStripAt = undefined;
    },
  };
}
