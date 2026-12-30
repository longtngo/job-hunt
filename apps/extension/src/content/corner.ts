// The corner drop button, top frame only: a `span` host with a closed shadow root holding a 44 px round button that
// carries the app icon. Drag it to move it, drop a link on it to send that link, double-click to open the app, and
// click or right-click for the menu: fill, open, Options, hide the Fill button, hide on this site.
//
// Three shapes it shares with the plus signs in content/plus.ts, which this task does not touch: hosts are plain
// `span`s, because a page can pre-register a custom element to block attachShadow on a tag it chose; the state lives
// inside the closed root, so the page can read neither the button's classes nor its labels; and one CSSStyleSheet is
// adopted for the document rather than a `<style>` element per host.
//
// THREE listeners are not inside the root, because each sits on the host, the document or the window: the host's
// `drop` (gated on `isTrusted`, which the spec's forged-drop arm turns red when the gate is removed), the document's
// capture `pointerdown` (gated too, and the spec's forged-pointerdown arm turns red when that gate goes), and the
// window's `resize` (ungated, and harmless: `place()` is idempotent, so a forged resize leaves the box unchanged -
// measured). A page can dispatch a synthetic event at any of those three. It cannot reach inside a closed root, so
// every other handler is unreachable to it, and gating those would be a guard no test can fail.
import { isHttpUrl, type Msg } from '../messages';
import { MENU, menuHeight } from './corner-geometry';
import { TEXTS } from '../texts';
import { registerSheet } from './look';
import { keepFromPage, raise, trusted, unwatch, watch } from './press-guard';

const MARKER = 'data-jh-corner';
/** ui-spec: the check or the X stays about 2 s, then idle. The same window the plus badges use. */
const FEEDBACK_MS = 2_000;
/** The brief: a move under 4 px is a click, not a drag. */
const DRAG_PX = 4;
/** ui-spec: 44 px round, bottom-right with a 16 px inset. */
const SIZE = 44;
const INSET = 16;
/** The room the pill takes beside the button: nearer the left edge than this, it goes on its right. */
const PILL_ROOM = 130;
/** The widest of the menu, the bubble and the tooltip, with a clear edge: a button nearer the left edge moves them right. */
const WIDEST = 240;
/** How long the bubble that says where the Fill button can be shown again stays. */
const HIDDEN_SAID_MS = 6_000;
/** How long a pressed control's place stays ours: longer than a double-click. */
const SHIELD_MS = 800;

// The app icon, inlined as static markup. A page cannot load an extension resource - measured: an
// `<img src="chrome-extension://...">` in a page does not load, and the manifest declares no
// web_accessible_resources - so the only way to draw the icon inside a closed root is to carry the SVG here. The two
// ids are namespaced because an SVG fragment reference resolves against the document, where the page may own `tile`.
// ponytail: the ceiling is that this art is duplicated from public/icons/icon.svg, so re-rendering the icons will not
// reach it. Upgrade path: declare the icon in web_accessible_resources and use an <img src>, which drops this block.
export const ICON = `<svg class="icon" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><defs><clipPath id="jh-tile"><rect width="100" height="100" rx="22"/></clipPath><linearGradient id="jh-storm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b2340"/><stop offset="1" stop-color="#2c385a"/></linearGradient></defs><g clip-path="url(#jh-tile)"><rect width="100" height="100" fill="url(#jh-storm)"/><circle cx="20" cy="20" r="18" fill="#4f5a78"/><circle cx="8" cy="32" r="14" fill="#4f5a78"/><circle cx="36" cy="28" r="14" fill="#4f5a78"/><circle cx="82" cy="66" r="19" fill="#4f5a78"/><circle cx="66" cy="72" r="14" fill="#4f5a78"/><circle cx="97" cy="70" r="15" fill="#4f5a78"/><circle cx="28" cy="86" r="18" fill="#4f5a78"/><circle cx="46" cy="90" r="13" fill="#4f5a78"/><circle cx="74" cy="14" r="15" fill="#68769a"/><circle cx="90" cy="24" r="12" fill="#68769a"/><circle cx="10" cy="58" r="16" fill="#68769a"/><circle cx="26" cy="62" r="12" fill="#68769a"/><circle cx="90" cy="94" r="14" fill="#68769a"/><polygon points="108,-6 76,-6 0,106 38,106" fill="#ffc43d"/><polygon points="104,-4 88,-4 14,106 28,106" fill="#fffbea"/></g></svg>`;
const CHECK = '<svg class="check" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M2.3 6.3l2.4 2.4 5-5.4"/></svg>';
const CROSS = '<svg class="cross" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 3l6 6M9 3l-6 6"/></svg>';

// Geometry and colours are ui-spec v3 and the prototype's `.spot1`: grey ring, pine hover and drag-over ring, amber
// setup ring and warning dot, solid green check, solid red X, and the OS theme via prefers-color-scheme. The menu's
// own numbers come from MENU, so the CSS below and the spec's click points cannot drift apart.
const CSS = `
/* The host takes nothing from the page's styles. Where it stands is in a second sheet of its own (geometry). */
:host{all:initial!important;position:fixed!important;z-index:2147483000!important;display:block!important;
  box-sizing:border-box!important;width:44px!important;height:44px!important;direction:ltr!important;zoom:1!important;
  font:13px/1.35 system-ui,sans-serif!important;color:#1f2a2e!important;cursor:grab!important;
  touch-action:none!important;user-select:none!important}
@media print{:host{display:none!important}}
.spot{position:relative;width:100%;height:100%}
/* The pill, the menu, the bar and the shield are opened in the top layer, where the page's styles do not cut them.
   They take their places from the window there, not from the host: geometry() writes them in pixels. No custom
   property: a page can register a name of ours and so draw the pill in one place while it is pressed in another. */
[popover]{position:fixed;inset:auto;margin:0;overflow:visible;color:inherit}
[popover]::backdrop{display:none}
.btn{position:relative;display:grid;place-items:center;width:100%;height:100%;padding:0;margin:0;font:inherit;color:inherit;
  border:1px solid #d8dfdc;border-radius:50%;background:#fff;cursor:inherit;box-shadow:0 4px 14px rgba(15,25,30,.28)}
.btn:focus-visible{outline:2px solid #2f6b5e;outline-offset:3px}
.btn::after{content:attr(data-tip);display:none;position:absolute;bottom:calc(100% + 8px);right:0;z-index:2;width:max-content;
  padding:4px 8px;border-radius:6px;background:#1f2a2e;color:#fff;font:12px/1.3 system-ui,sans-serif;white-space:nowrap;
  pointer-events:none}
.btn:hover::after,.btn:focus-visible::after{display:block}
.below .btn::after{top:calc(100% + 8px);bottom:auto}
.menu-open .btn::after,.spot:has(.bub.show) .btn::after,.btn:active::after{display:none}
.art{display:grid;place-items:center;width:28px;height:28px}
.icon{display:block;width:28px;height:28px}
.check,.cross{display:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.busy .icon,.ok .icon,.err .icon{display:none}
.ok .check,.err .cross{display:block}
.busy{color:#2f6b5e}
.ok{color:#2d774b}
.err{color:#ab4137}
.spin{display:none;width:20px;height:20px;box-sizing:border-box;border-radius:50%;
  border:3px solid color-mix(in srgb,#2f6b5e 25%,transparent);border-top-color:#2f6b5e;
  animation:jh-corner-spin .8s linear infinite}
.busy .spin{display:block}
@keyframes jh-corner-spin{to{transform:rotate(1turn)}}
.over .btn{border-color:#2f6b5e;box-shadow:0 0 0 6px color-mix(in srgb,#2f6b5e 30%,transparent),0 4px 14px rgba(15,25,30,.28)}
.setup .btn{border-color:#d9902b;box-shadow:0 0 0 3px color-mix(in srgb,#d9902b 35%,transparent),0 4px 14px rgba(15,25,30,.28)}
.dot{display:none;position:absolute;top:-3px;right:-3px;width:13px;height:13px;border-radius:50%;background:#d9902b;
  border:2px solid #fff}
.warn .dot{display:block}
.menu{display:none;width:${MENU.width}px;max-height:calc(100% - ${SIZE + MENU.gap + 2 * MENU.border}px);padding:0;overflow-y:auto;
  border:${MENU.border}px solid #d8dfdc;border-radius:10px;background:#fff;box-shadow:0 8px 24px rgba(15,25,30,.22)}
.menu.open{display:block}
.menu button{display:block;position:relative;width:100%;height:${MENU.itemHeight}px;padding:0 10px;font:inherit;color:inherit;text-align:left;
  border:0;background:none;cursor:pointer}
.menu button:hover,.menu button:focus-visible{background:#eef2f0}
.menu button:focus-visible{outline:2px solid #2f6b5e;outline-offset:-2px}
.menu button:nth-child(2),.menu button:nth-child(4){border-top:1px solid #d8dfdc}
.menu kbd{float:right;font:inherit;font-size:12px;color:#5f6d73}
/* "Fill the form", shown beside the button when the worker says there is a form. */
.pill{display:none;height:36px;padding:0 16px;white-space:nowrap;font:inherit;
  font-weight:600;color:#fff;border:1px solid #2f6b5e;border-radius:18px;background:#2f6b5e;cursor:pointer;
  box-shadow:0 4px 14px rgba(15,25,30,.28)}
.pill:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
.can-fill .pill{display:block}
/* While the fill bar is up it speaks for the fill, and on a narrow window it would lie over the pill. */
.spot:has(~ .jh-bar) .pill{display:none}
/* The menu takes the pill's place and may reach the question: both step aside while it is open. */
.menu-open .pill{display:none}
.menu-open ~ .jh-bar{visibility:hidden}
.jh-shield{border:0;padding:0;background:none;cursor:default}
.bub{display:none;position:absolute;bottom:calc(100% + ${MENU.gap}px);right:0;z-index:2;box-sizing:border-box;width:max-content;max-width:230px;
  padding:5px 9px;border:1px solid #d8dfdc;border-radius:8px;background:#fff;color:#1f2a2e;
  font:500 12px/1.3 system-ui,sans-serif;text-align:left}
.err .bub{border-color:#ab4137;background:#f7e1de;color:#ab4137}
.bub.show{display:block}
/* Not enough room above the button and enough below it: both open below instead, so a spot near the top of the
   viewport keeps them on screen. place() weighs the room on each side. */
.below .bub{top:calc(100% + ${MENU.gap}px);bottom:auto}
/* A phone-sized window: targets a finger can hit. menuHeight() is told the same width. */
@media (max-width:${MENU.narrow - 1}px){.menu button{height:${MENU.narrowItemHeight}px}.pill{height:${MENU.narrowItemHeight}px}}
@media (prefers-color-scheme:dark){
  :host{color:#e2e8e6!important}
  .btn{background:#1a201f;border-color:#34423f;box-shadow:0 4px 14px rgba(0,0,0,.5)}
  .busy{color:#5fa693}
  .ok{color:#7ccf9a}
  .err{color:#f0948b}
  .spin{border-color:color-mix(in srgb,#5fa693 25%,transparent);border-top-color:#5fa693}
  .over .btn{border-color:#5fa693;box-shadow:0 0 0 6px color-mix(in srgb,#5fa693 30%,transparent),0 4px 14px rgba(0,0,0,.5)}
  .dot{border-color:#1a201f}
  .menu{background:#1a201f;border-color:#34423f;box-shadow:0 8px 24px rgba(0,0,0,.5)}
  .menu button:hover,.menu button:focus-visible{background:#232c2a}
  .menu button:nth-child(2),.menu button:nth-child(4){border-top-color:#34423f}
  .menu kbd{color:#93a19d}
  .pill{background:#5fa693;border-color:#5fa693;color:#0f1a17}
  .bub{background:#1a201f;color:#e2e8e6;border-color:#34423f}
  .err .bub{background:#3b2321;color:#f0948b;border-color:#f0948b}
}
`;

type CornerState = {
  configured: boolean;
  rules: unknown[] | null;
  hidden: boolean;
  /** Where the user last dragged the button, or null for the default bottom-right corner. */
  pos: { x: number; y: number } | null;
  /** False while the user has hidden the "Fill the form" pill. */
  fill: boolean;
};
type Reply = { ok?: boolean; reason?: string };
type Kind = 'idle' | 'busy' | 'ok' | 'err';
type Ui = { host: HTMLElement; spot: HTMLElement; btn: HTMLButtonElement; bub: HTMLElement; menu: HTMLElement; showFill: HTMLElement; guarded: Element[] };
type Drag = { id: number; x0: number; y0: number; dx: number; dy: number };

let ui: Ui | null = null;
/** The host and its closed root: the button's, and the fill bar's, which a hidden site shows without a button. */
let shell: { host: HTMLElement; root: ShadowRoot; geo: CSSStyleSheet } | null = null;
/** Where the host stands, once a button has been placed. */
let spotAt: { left: number; top: number } | null = null;
/** The worker's word that there is a form to fill; kept for a button built after it. */
let canFill = false;
let state: CornerState | null = null;
/** Top frame only: one button per page, and a framed copy would put a second drop spot over the host page's UI. */
const TOP_FRAME = window === window.top;
let sheet: CSSStyleSheet | null = null;
/** Where the button is now, before clamping; null means the default bottom-right corner. */
let pos: { x: number; y: number } | null = null;
let draggedHref: string | null = null;
let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
let drag: Drag | null = null;
/** The press that is ending, or the last one, moved the button: its click is not a click. */
let dragged = false;
let menuOpen = false;

/** Installs the worker's feedback listener. The button itself is built on the first state reply, so a site the user
 *  hid never flashes one, and a worker that never answers leaves no button rather than a dead one. */
export function startCorner(): void {
  if (!TOP_FRAME) return;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message === null || typeof message !== 'object') return;
    const msg = message as { type?: unknown; result?: unknown };
    if (msg.type !== 'feedback') return;
    sendResponse({ shown: showFeedback(msg.result) });
    // No `true`: the reply is synchronous, so the channel closes with it.
  });
  // A shrink can push the button off-screen; re-clamp against the new viewport rather than losing it. Not mid-drag:
  // the pointer is holding the button, and moving it under the pointer loses the drag.
  window.addEventListener('resize', () => {
    if (ui !== null && drag === null) place(pos?.x ?? null, pos?.y ?? null);
  });
}

/** Shows or hides the "Fill the form" pill. */
export function setCanFill(on: boolean): void {
  canFill = on;
  showPill();
}

function showPill(): void {
  ui?.spot.classList.toggle('can-fill', canFill && state?.fill !== false);
}

function shellOf(): { host: HTMLElement; root: ShadowRoot } {
  if (shell === null) {
    const host = document.createElement('span');
    host.setAttribute(MARKER, '');
    keepFromPage(host);
    const root = host.attachShadow({ mode: 'closed' });
    const geo = new CSSStyleSheet();
    root.adoptedStyleSheets = [sheet ?? (sheet = makeSheet()), geo];
    document.documentElement.appendChild(host);
    shell = { host, root, geo };
  } else if (!shell.host.isConnected) {
    // The page took it out: a new press brings it back. press-guard.ts opens its popovers again.
    document.documentElement.appendChild(shell.host);
  }
  return shell;
}

/** A sheet and not the host's style attribute: the reset above beats that, and the page can write it. */
function geometry(): void {
  // Without a button the host takes no room, so it covers nothing of the page.
  if (ui === null || spotAt === null) return shell?.geo.replaceSync(ui === null ? ':host{width:0!important;height:0!important}' : ':host{}');
  const { left: x, top: y } = spotAt;
  shell?.geo.replaceSync(`:host{left:${x}px!important;top:${y}px!important}
.menu{bottom:calc(100% - ${y - MENU.gap}px);right:calc(100% - ${Math.max(x + SIZE, WIDEST)}px)}
.bub,.btn::after{right:${Math.min(x + SIZE - WIDEST, 0)}px}
.pill{top:${window.innerWidth < MENU.narrow ? y : y + 4}px;right:calc(100% - ${x - 8}px)}
.lead-right .pill{right:auto;left:${x + SIZE + 8}px}
.below .menu{top:${y + SIZE + MENU.gap}px;bottom:auto}`);
}

/** Where the fill bar goes. */
export function barRoot(): ShadowRoot {
  const { root } = shellOf();
  geometry();
  return root;
}

/** The host goes once it holds nothing: no button, bar or shield. */
export function releaseBar(): void {
  if (shell === null) return;
  if (shell.root.childElementCount > 0) return geometry();
  shell.host.remove();
  shell = null;
}

/** The corner was placed again, which puts the bar back: what placed it for the page's sake does so once more. */
let replaced: (() => void) | undefined;
export function onCornerPlaced(then: () => void): void {
  replaced = then;
}

/** The question moves to the top of the window while it would lie on the round button. */
export function keepBarClear(): void {
  const bar = shell?.root.querySelector<HTMLElement>('.jh-bar');
  if (!bar) return;
  bar.classList.remove('jh-up');
  if (ui === null) return;
  const b = bar.getBoundingClientRect();
  const meets = (r: DOMRect) => r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
  if (meets(ui.host.getBoundingClientRect())) bar.classList.add('jh-up');
}

/** Holds a pressed control's place for a moment, so the second click of a double-click does not reach the page. */
export function shield(at: DOMRect): void {
  const el = document.createElement('div');
  el.className = 'jh-shield';
  el.style.cssText = `left:${at.left}px;top:${at.top}px;width:${at.width}px;height:${at.height}px`;
  // Nor does it move the focus.
  el.addEventListener('mousedown', (e) => e.preventDefault());
  barRoot().append(el);
  raise(el);
  setTimeout(() => {
    el.remove();
    releaseBar();
  }, SHIELD_MS);
}

/** False when there is no round button to take the focus. */
export function focusSpot(): boolean {
  ui?.btn.focus({ preventScroll: true });
  return ui !== null;
}

/** The drag capture hands the link it saw to this; null clears it (see installDragCapture in content/capture.ts). */
export function setDraggedHref(href: string | null): void {
  draggedHref = href;
}

/** Applies one `state` reply: build or remove the button, and set the two looks the reply can carry. */
export function applyState(next: CornerState): void {
  // The same top-frame gate startCorner uses. The button is BUILT here rather than at startup, so a gate that lived
  // only in startCorner left every iframe with one: measured, a same-origin iframe's content script built a host.
  if (!TOP_FRAME) return;
  state = next;
  if (next.hidden) {
    removeCorner();
    return;
  }
  // The stored spot is adopted only while this frame has no spot of its own: a later state reply must not pull a
  // button the user has already dragged this session back to where it was last time. No third `drag === null` conjunct
  // here: measured, removing it reddens no arm, because pointerup re-reads the box and overwrites `pos`, so the value
  // a mid-drag adoption would write is never the one that ships.
  if (pos === null && next.pos !== null) pos = { x: next.pos.x, y: next.pos.y };
  if (ui === null) build();
  if (ui === null) return;
  ui.spot.classList.toggle('setup', !next.configured);
  // Rules unavailable is the warning dot, not a missing button: the drop still works (TEXTS says so).
  ui.spot.classList.toggle('warn', next.rules === null);
  ui.btn.dataset.tip = next.configured ? TEXTS.cornerTip : TEXTS.setAddress;
  ui.showFill.textContent = next.fill ? TEXTS.menuHideFill : TEXTS.menuShowFill;
  showPill();
  // Not mid-drag either: a reply landing during one re-places the button at the stored or default spot, pointerup then
  // records WHERE THE REPLY PUT IT and persists that. With rules unavailable a page load gets STATE_TRIES replies
  // (state.ts), so this is the normal first-run shape, not a race to be won.
  if (drag === null) place(pos?.x ?? null, pos?.y ?? null);
}

/** The worker's feedback for a context-menu send. `false` means nothing was shown: the site is hidden. */
export function showFeedback(result: unknown): boolean {
  if (ui === null) return false;
  const reply = result as Reply | undefined;
  if (reply?.ok === true) {
    ui.btn.setAttribute('aria-label', TEXTS.sent);
    show('ok');
    return true;
  }
  show('err', reasonOf(reply));
  return true;
}

function reasonOf(reply: Reply | undefined): string {
  // The worker already formats every refusal (HTTP code, unreachable, no address), so the reason is shown as-is.
  return typeof reply?.reason === 'string' && reply.reason !== '' ? reply.reason : TEXTS.unreachable;
}

function build(): void {
  const { host, root } = shellOf();

  const spot = document.createElement('div');
  spot.className = 'spot';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn';
  btn.setAttribute('aria-label', TEXTS.appName);
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  const art = document.createElement('span');
  art.className = 'art';
  art.innerHTML = ICON + CHECK + CROSS + '<i class="spin"></i>';
  btn.appendChild(art);

  // `role="img"` with a title is what puts the string in the accessibility tree - a bare span with a title reads as
  // generic with only a description (measured) - and it is also the native tooltip the brief asks for.
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.setAttribute('role', 'img');
  dot.title = TEXTS.rulesUnavailable;

  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', TEXTS.appName);
  const items = ([
    [TEXTS.menuOpen, openApp],
    [TEXTS.menuOptions, openOptions],
    [TEXTS.menuHideFill, toggleFillButton],
    [TEXTS.menuHide, hideOnThisSite],
  ] as Array<[string, () => void]>).map(([label, act]) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = label;
    item.addEventListener('click', () => {
      closeToButton();
      act();
    });
    menu.appendChild(item);
    return item;
  });

  const fill = document.createElement('button');
  fill.type = 'button';
  const keys = document.createElement('kbd');
  keys.textContent = TEXTS.fillKeys;
  keys.setAttribute('aria-hidden', 'true');
  fill.append(TEXTS.fillMenu, keys);
  fill.addEventListener('click', (e) => {
    if (!trusted(e, [fill], sayCovered)) return;
    shield(fill.getBoundingClientRect());
    closeToButton();
    startFill();
  });
  menu.prepend(fill);
  for (const item of menu.children) item.setAttribute('role', 'menuitem');

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill';
  pill.textContent = TEXTS.fillMenu;
  pill.title = TEXTS.fillKeys;
  pill.addEventListener('click', (e) => {
    if (!trusted(e, [pill], sayCovered)) return;
    shield(pill.getBoundingClientRect());
    startFill();
  });

  const bub = document.createElement('div');
  bub.className = 'bub';
  bub.setAttribute('role', 'status');

  // The pill last: nothing of ours is painted over it.
  spot.append(btn, dot, menu, bub, pill);
  // First: the sheet's rules for the bar are about what follows the spot.
  root.prepend(spot);
  raise(pill);
  raise(menu);
  watch(pill);
  watch(fill);

  btn.addEventListener('pointerdown', onPointerDown);
  btn.addEventListener('pointermove', onPointerMove);
  btn.addEventListener('pointerup', onPointerUp);
  btn.addEventListener('pointercancel', onPointerUp);
  btn.addEventListener('click', onClick);
  btn.addEventListener('dblclick', onDblClick);
  btn.addEventListener('contextmenu', onContextMenu);
  btn.addEventListener('dragover', onDragOver);
  btn.addEventListener('dragleave', onDragLeave);
  spot.addEventListener('keydown', onKeyDown);
  // The host is in the page's DOM, so `drop` is the one handler a page can dispatch at. See the file header.
  host.addEventListener('drop', onDrop);
  document.addEventListener('pointerdown', onOutsidePointerDown, true);

  ui = { host, spot, btn, bub, menu, showFill: items[2], guarded: [pill, fill] };
  place(pos?.x ?? null, pos?.y ?? null);
}

/** Takes the button off the page: the site was hidden. */
export function removeCorner(): void {
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
  if (ui === null) return;
  ui.guarded.forEach(unwatch);
  ui.spot.remove();
  ui = null;
  menuOpen = false;
  drag = null;
  releaseBar();
}

function makeSheet(): CSSStyleSheet {
  const s = new CSSStyleSheet();
  s.replaceSync(CSS);
  registerSheet(s);
  return s;
}

function place(x: number | null, y: number | null): void {
  if (ui === null) return;
  // Clamped to the viewport: a stored or dragged position can outlive a smaller window.
  const maxX = Math.max(0, window.innerWidth - SIZE);
  const maxY = Math.max(0, window.innerHeight - SIZE);
  const left = x === null ? window.innerWidth - SIZE - INSET : Math.min(Math.max(x, 0), maxX);
  let top = y === null ? window.innerHeight - SIZE - INSET : Math.min(Math.max(y, 0), maxY);
  // Which side the menu opens is decided by the room on each side, not by the top edge alone: the menu and the bubble
  // both need `above` px measured from the button's near edge. Checking only the room above opened the menu below
  // in a short window, where there is less room there - measured: a 160 px window clipped 94 px of a 98 px menu that
  // would have fitted above. When neither side has the room, the button drops to the lowest spot that comes closest,
  // so in a window shorter than `above` + SIZE the menu scrolls instead of being pushed off-screen.
  const above = menuHeight(window.innerWidth) + MENU.gap;
  const below = top < above && window.innerHeight - top - SIZE >= above;
  if (!below && top < above) top = Math.min(above, maxY);
  spotAt = { left: Math.round(left), top: Math.round(top) };
  geometry();
  ui.spot.classList.toggle('below', below);
  ui.spot.classList.toggle('lead-right', left < PILL_ROOM);
  keepBarClear();
  replaced?.();
}

function onDragOver(event: DragEvent): void {
  if (ui === null) return;
  // Without this the browser will not dispatch `drop` here at all.
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  ui.spot.classList.add('over');
}

function onDragLeave(): void {
  ui?.spot.classList.remove('over');
}

function onDrop(event: DragEvent): void {
  // Invariant 1: only a trusted user action sends. This is the handler on the host, where a page can dispatch a
  // synthetic event carrying a real URL, which is what makes the gate worth having.
  if (!event.isTrusted || ui === null) return;
  event.preventDefault();
  ui.spot.classList.remove('over');
  const url = dropUrl(event);
  if (url === null) {
    show('err', TEXTS.notALink);
    return;
  }
  // No not-set-up branch here: with no address stored the worker answers {ok:false, reason: setAddress} without
  // fetching, so the same X arrives and the worker stays the single source of the reason. Measured: a local branch
  // could not be told apart by any arm, and a guard no test can fail is not a guard.
  sendLink(url);
}

/** The URL a drop carries, in the brief's order: the link whose dragstart was seen, then the drag data. */
function dropUrl(event: DragEvent): string | null {
  // The recorded link wins over the drag data, because a page's own dragstart handler can rewrite what the drag
  // carries. It is cleared on dragend, on a cancelled dragstart, and here, so a drop with no dragstart of its own
  // cannot reuse it.
  const recorded = draggedHref;
  // Consumed by this drop: a dragend that never reaches the window (the link removed mid-drag) cannot leave it for the
  // next one.
  draggedHref = null;
  if (recorded !== null && isHttpUrl(recorded)) return recorded;
  const data = event.dataTransfer;
  if (data === null) return null;
  const first = data.getData('text/uri-list').split('\n')[0]?.trim() ?? '';
  if (isHttpUrl(first)) return first;
  // Only when the WHOLE text is one URL: "see https://acme.test/jobs/555 now" is a note, not a link.
  const plain = data.getData('text/plain').trim();
  return isHttpUrl(plain) ? plain : null;
}


function sendLink(url: string): void {
  show('busy');
  sendMessage({ type: 'send', url }, (reply, failed) => {
    if (failed) {
      show('err', failed);
      return;
    }
    if (reply?.ok === true) {
      ui?.btn.setAttribute('aria-label', TEXTS.sent);
      show('ok');
      return;
    }
    show('err', reasonOf(reply));
  });
}

function sayCovered(): void {
  show('err', TEXTS.covered);
}

function startFill(): void {
  sendMessage({ type: 'fill-start' }, (_reply, failed) => {
    if (failed) show('err', failed);
  });
}

function openApp(): void {
  sendMessage({ type: 'open' }, (reply, failed) => {
    if (failed) {
      show('err', failed);
      return;
    }
    // openFor gives a reason in desktop mode and none when no address is stored; it opens the stored origin only.
    if (reply?.ok !== true) {
      show('err', typeof reply?.reason === 'string' ? reply.reason : TEXTS.setAddress);
      return;
    }
    show('idle', TEXTS.openingTab);
  });
}

function toggleFillButton(): void {
  const on = state?.fill === false;
  sendMessage({ type: 'show-fill', on }, (reply, failed) => {
    if (failed || reply?.ok !== true) {
      show('err', failed || reasonOf(reply));
      return;
    }
    // The pill and the label follow the next state reply. The focus is on the button already (the item press).
    if (!on) show('idle', TEXTS.fillHidden, HIDDEN_SAID_MS);
  });
}

function openOptions(): void {
  sendMessage({ type: 'open', page: 'options' }, (reply, failed) => {
    if (failed) {
      show('err', failed);
      return;
    }
    if (reply?.ok !== true) {
      show('err', TEXTS.setAddress);
      return;
    }
    // The check stands in for the result; the Options page itself is the visible outcome.
    show('ok');
  });
}

function hideOnThisSite(): void {
  sendMessage({ type: 'hide' }, (reply, failed) => {
    // The button goes when the worker says the site is stored. A failed hide keeps it, so the user can retry.
    if (failed || reply?.ok !== true) return;
    removeCorner();
  });
}

/** What a send that hit `lastError` says. Nothing receiving is a dead worker, where trying again can never help. */
export function failText(error: { message?: string }): string {
  return error.message?.includes('Receiving end does not exist') ? TEXTS.reloadExtension : TEXTS.unconfirmed;
}

/** `failed` is the text to show when the channel failed, else false. */
export function sendMessage(msg: Msg, onReply: (reply: Reply | undefined, failed: string | false) => void): void {
  // The orphaned tab: `chrome.runtime.id` is gone and `sendMessage` throws SYNCHRONOUSLY, so `onReply` below would
  // never run and the button would stay in whatever look it had. Every one of its callers goes through here, so
  // the check is here; the corner renders its own X its own way, through `show`, which is the only renderer of this
  // state. `hideOnThisSite` keeps its button, which is right - it could not have stored the hide.
  if (!chrome.runtime?.id) {
    show('err', TEXTS.updated);
    return;
  }
  chrome.runtime.sendMessage(msg, (reply) => {
    // Read it: an unchecked lastError logs to the page's console.
    const error = chrome.runtime.lastError;
    const failed = error !== undefined && failText(error);
    onReply(failed ? undefined : (reply as Reply | undefined), failed);
  });
}

function onPointerDown(event: PointerEvent): void {
  if (ui === null || event.button !== 0) return;
  dragged = false;
  const box = ui.host.getBoundingClientRect();
  drag = {
    id: event.pointerId,
    x0: event.clientX,
    y0: event.clientY,
    dx: event.clientX - box.left,
    dy: event.clientY - box.top,
  };
  // Capture, so the move keeps coming to the button once the pointer has left it.
  ui.btn.setPointerCapture(event.pointerId);
}

function onPointerMove(event: PointerEvent): void {
  if (ui === null || drag === null || event.pointerId !== drag.id) return;
  // The brief: a move under 4 px is a click, not a drag.
  if (!dragged && Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) < DRAG_PX) return;
  dragged = true;
  place(event.clientX - drag.dx, event.clientY - drag.dy);
}

function onPointerUp(event: PointerEvent): void {
  if (ui === null || drag === null || event.pointerId !== drag.id) return;
  drag = null;
  if (ui.btn.hasPointerCapture(event.pointerId)) ui.btn.releasePointerCapture(event.pointerId);
  if (!dragged) return;
  // A shrink landing after the last pointermove and before the let-go leaves the box off-screen, and the resize guard
  // is what leaves it there; nothing brings it back, because with rules available content.ts stops retrying after the
  // first reply. Re-place at the spot the drag reached.
  // ponytail: the stored spot stays the dragged coordinate, so it can be off-screen. Ceiling: nothing reads it before
  // place() clamps it - measured, a reload in the shrunken window puts the button back on-screen, and a window that
  // grows again restores where the user dragged to. Upgrade path: store the re-placed box, which also needs the
  // "a state reply landing during a drag" arm to expect the clamped spot rather than the dragged one.
  const box = ui.host.getBoundingClientRect();
  place(box.left, box.top);
  pos = { x: Math.round(box.left), y: Math.round(box.top) };
  sendMessage({ type: 'pos', x: pos.x, y: pos.y }, () => undefined);
}

function onClick(event: MouseEvent): void {
  // The second click of a double-click is onDblClick's. A click by key has no press behind it, so it is never a drag's.
  if (event.detail > 1 || (event.detail !== 0 && dragged)) return;
  // The not-set-up look: a click offers Options, because there is nothing to send to yet.
  if (state !== null && !state.configured) openOptions();
  else toggleMenu();
}

function onDblClick(): void {
  // The setup look's click already opened Options; a double-click there would open a second one.
  if (state !== null && !state.configured) return;
  toggleMenu(false);
  openApp();
}

function onContextMenu(event: MouseEvent): void {
  event.preventDefault();
  if (menuOpen) closeToButton();
  else toggleMenu(true);
}

function onKeyDown(event: KeyboardEvent): void {
  // A held Enter would open the menu and then press its first item.
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
  if (!menuOpen || ui === null) return;
  // Tab is not prevented: it goes on from the button.
  if (event.key === 'Tab') closeToButton();
  else if (event.key === 'Escape') {
    closeToButton();
    event.preventDefault();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const items = [...ui.menu.querySelectorAll('button')];
    const at = items.indexOf((ui.spot.getRootNode() as ShadowRoot).activeElement as HTMLButtonElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    event.preventDefault();
  }
}

/** Closes the menu and gives the focus back to the round button. */
function closeToButton(): void {
  toggleMenu(false);
  focusSpot();
}

function onOutsidePointerDown(event: PointerEvent): void {
  // This listener is on the document, where a page CAN dispatch, so the gate is what keeps the page from closing the
  // menu - the same invariant the drop gate serves.
  if (!menuOpen || ui === null || !event.isTrusted) return;
  if (event.composedPath().includes(ui.host)) return;
  toggleMenu(false);
}

function toggleMenu(open?: boolean): void {
  if (ui === null) return;
  menuOpen = open ?? !menuOpen;
  ui.menu.classList.toggle('open', menuOpen);
  ui.spot.classList.toggle('menu-open', menuOpen);
  ui.btn.setAttribute('aria-expanded', String(menuOpen));
  if (!menuOpen) return;
  ui.menu.scrollTop = 0;
  ui.menu.querySelector('button')?.focus({ preventScroll: true });
}

function show(kind: Kind, reason?: string, ms = FEEDBACK_MS): void {
  if (ui === null) return;
  ui.spot.classList.remove('idle', 'busy', 'ok', 'err');
  ui.spot.classList.add(kind);
  // A second failure cancels the first timer, so the earlier bubble cannot clear the newer one early.
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
  if (reason === undefined || reason === '') hideBubble();
  else {
    ui.bub.textContent = reason;
    ui.bub.classList.add('show');
  }
  if (kind === 'busy') return; // the spinner runs until the worker answers; no timer
  feedbackTimer = setTimeout(() => {
    feedbackTimer = null;
    toIdle();
  }, ms);
}

function toIdle(): void {
  if (ui === null) return;
  ui.spot.classList.remove('busy', 'ok', 'err');
  ui.spot.classList.add('idle');
  hideBubble();
  ui.btn.setAttribute('aria-label', TEXTS.appName);
}

function hideBubble(): void {
  if (ui === null) return;
  ui.bub.textContent = '';
  ui.bub.classList.remove('show');
}