// Content script: runs at document_start in every frame (manifest `all_frames`). It owns the plus signs and the
// corner drop button, and the capture listeners that guard and feed them.
//
// The capture listeners go in first, before any state is known: they only ever act on a host that exists, and
// there are none until the rules arrive. State comes from the worker by message, never from storage, which is
// TRUSTED_CONTEXTS (the content script cannot read or rewrite it).
// First: its submit listener is to be on the window before anything else.
import { quietNow } from './content/submit-guard';
import { compileRules, makeMatcher } from '@jh/shared';
import { installCapture, installDragCapture } from './content/capture';
import { installFrameAnswers } from './content/frame-answers';
import { applyState, removeCorner, setCanFill, setDraggedHref, startCorner } from './content/corner';
import { barState, fillBar } from './content/fill-bar';
import { hasForm, watchForm } from './content/form-check';
import { handleFor, matchedCount, plusStarts, setState, startPlus, stopPlus } from './content/plus';
import { startHandshake } from './content/handshake';
import { isWatching, parseLook, setLook, sheetCount, stopLook } from './content/look';
import { onJobSite } from './content/known';
import { STATE_RETRY_MS, STATE_TRIES } from './content/state';
import { isHttpUrl } from './messages';

// The top frame only: it is asked whether its iframes can be seen, and it draws the pill and the fill bar.
if (window === window.top) {
  installFrameAnswers();
  // Back from the browser's page cache: the worker has dropped the run, so a wait of it goes.
  addEventListener('pageshow', (e) => {
    if (e.isTrusted && e.persisted) fillBar.show({ name: 'ready' });
  });
  chrome.runtime.onMessage.addListener((message: unknown, _sender, reply) => {
    const m = message as { type?: unknown; state?: unknown; on?: unknown } | null;
    if (m?.type === 'fill-quiet') reply({ quiet: quietNow() });
    else if (m?.type === 'fill-pill') setCanFill(m.on === true);
    else if (m?.type === 'fill-ui') {
      fillBar.show(barState(m.state));
      // Without this the worker says it by notification.
      reply({ shown: true });
    }
    else if (m?.type === 'fill-rects') fillBar.places(m as never);
  });
}
// Every frame says how many questions its application shows, 0 included: the worker picks the frame from that.
let stopForm: (() => void) | null = null;
function startForm(): void {
  stopForm ??= watchForm((n) => {
    chrome.runtime.sendMessage({ type: 'fill-form', n }, () => void chrome.runtime.lastError);
  }, () => chrome.runtime?.id !== undefined);
}
startForm();
installCapture(handleFor);
installDragCapture(setDraggedHref);
startCorner();
startHandshake();

// Test-only, the shape the worker's `jhRefreshRules` export uses (see the comment at the bottom of background.ts):
// a bundled module's functions are not reachable from a test's evaluate, and a spec about `matched`'s retention has
// to read its size. No page can see it - the content script runs in its own isolated world - and no production path
// consumes it.
const g = globalThis as Record<string, unknown>;
g.jhMatchedCount = matchedCount;
g.jhLookWatching = isWatching;
g.jhPlusStarts = plusStarts;
g.jhLookSheets = sheetCount;
g.jhHasForm = () => hasForm(document);

// A page loaded before the rules exist is the normal first-run shape, and asking once left it with no plus signs
// until a reload (finding 7). So `state` is asked again until rules is an array, bounded by STATE_TRIES.
let lastErrorLogged = false;
/** Numbers the asks. A reply to an older one is dropped: it was written before what made us ask again, or hide. */
let asked = 0;

/** The site is hidden: nothing of ours reads or marks the page until a reply says otherwise. */
function hide(): void {
  stopPlus();
  stopLook();
  stopForm?.();
  stopForm = null;
}

/**
 * A spot coordinate the host can be given: finite, not merely a number. NaN and Infinity would render as "NaNpx" and
 * park the button off-screen. No arm can fail it either way - measured: `chrome.storage.local` drops non-finite keys
 * rather than storing them - so this is edge-case correctness at the trust boundary, not a covered behaviour.
 */
function isFiniteCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function askState(attempt = 0, ask = ++asked): void {
  // The orphaned tab: `chrome.runtime.id` is gone and `sendMessage` throws SYNCHRONOUSLY, which would escape this
  // retry as an uncaught error (measured: it reaches the page's pageerror). There is no X to render here - no plus
  // exists and no reply would answer - so the only thing to do is stop asking.
  if (!chrome.runtime?.id) return;
  chrome.runtime.sendMessage({ type: 'state' }, (reply) => {
    if (ask !== asked) return void chrome.runtime.lastError;
    // Read it, and say so once: a worker that does not answer would otherwise be silent (A-Q2). Cost if wrong: one
    // console line.
    const error = chrome.runtime.lastError;
    if (error && !lastErrorLogged) {
      lastErrorLogged = true;
      // eslint-disable-next-line no-restricted-properties -- an extension has no log file: its console is where this is read
      console.warn('[jh] the worker answered no state:', error.message);
    }
    const s = reply as { configured?: unknown; rules?: unknown; hidden?: unknown; pos?: unknown; look?: unknown; plus?: unknown; fill?: unknown } | undefined;
    // The corner button is built on the first real reply, and every later reply re-sets its two looks. It is built
    // here rather than at startup so a site the user hid never flashes one, and a worker that answers nothing leaves
    // no button rather than a dead one.
    if (s !== undefined) {
      const p = s.pos as { x?: unknown; y?: unknown } | null | undefined;
      applyState({
        configured: s.configured === true,
        rules: Array.isArray(s.rules) ? s.rules : null,
        hidden: s.hidden === true,
        // A malformed spot would put an invalid left/top on the host, so it reads as the default corner instead.
        pos: p !== null && p !== undefined && isFiniteCoord(p.x) && isFiniteCoord(p.y) ? { x: p.x, y: p.y } : null,
        fill: s.fill !== false,
      });
      // A hidden site shows nothing, so nothing is resolved or watched there (no look observers).
      if (s.hidden !== true) {
        setLook(parseLook(s.look));
        startForm();
      } else hide();
    }
    const rules = s?.rules;
    // Rules unavailable means no plus signs at all, not plus signs that match nothing (operator-path table).
    if (!Array.isArray(rules)) {
      if (attempt + 1 < STATE_TRIES) setTimeout(() => askState(attempt + 1, ask), STATE_RETRY_MS);
      return;
    }
    if (s?.hidden === true) return;
    // The Options switch for plus signs. It sits after the rules retry above on purpose: the corner's rules warning
    // clears only on a reply carrying rules, so the retry has to run with plus off too. Absent reads as on.
    if (s?.plus === false) {
      stopPlus();
      return;
    }
    const compiled = compileRules(rules);
    startPlus(makeMatcher(compiled), onJobSite(compiled, location.origin));
  });
}

// The worker broadcasts to every frame of the tab: `hidden` when the site is hidden, `plus` when a switch or the
// hidden sites changed, `sent` when a link was sent from one of them (the corner's own listener is the top frame's and
// answers other types).
chrome.runtime.onMessage.addListener((message: unknown) => {
  const type = (message as { type?: unknown } | null)?.type;
  // Ask again: the reply says what this frame shows now.
  if (type === 'plus') askState();
  if (type === 'sent') {
    const url = (message as { url?: unknown }).url;
    if (isHttpUrl(url)) setState(url, 'ok');
  }
  if (type !== 'hidden') return;
  asked += 1;
  hide();
  // The reply that would have removed it may be the one just made old (a hide from the toolbar menu).
  removeCorner();
});

askState();