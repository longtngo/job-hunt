// Injected into the one document being filled (design §4 "Extension"): the engine of one fill over the real page and the
// worker. It stays after its run has ended, for Undo, Clear, Put back and the questions an answer reveals.
import { postingOf, urlKey } from '@jh/shared';
import { held, OUR_HOSTS, sentSince } from '../content/submit-guard';
import { submitButtons } from '../content/submits';
import { idle, readOptions, type TopIdle } from './dropdown';
import { createEngine, type EngineIo, type Kept } from './engine';
import { createOverlay } from './overlay';
import { watchSends } from './send-watch';
import { cantRead, readForm, worth, type ReadWhat } from './read-form';
import { elementsOf, gaps, locate, onePass, readBack, readFields, restore, sleep, touched, gave, gestureSince, writeField } from './write';

const SETTLE_MS = 500;
const LATEST_MS = 2_000;
const QUIET_REPLY_MS = 1_000;
/** The page around a frame is asked no more often than this. */
const QUIET_GAP_MS = 500;
/** The report names under which a run is still at work: a second injection leaves it alone. */
const BUSY = new Set(['working', 'undoing']);

type Engine = ReturnType<typeof createEngine>;
type Fill = {
  /** One press of the start. */
  press: () => void;
  /** The run of this document, for what is drawn in the page. */
  engine: () => Engine | undefined;
};
const g = globalThis as { jhFill?: Fill };

/** A reloaded extension throws at once, a stopped worker rejects: both read as no answer. */
async function send<T>(message: Record<string, unknown>): Promise<T | undefined> {
  try {
    return (await chrome.runtime.sendMessage(message)) as T;
  } catch {
    return undefined;
  }
}

/** A frame cannot see the page around it: the worker asks the top document. No answer is not quiet. */
let askedAt = -Infinity;
let asked: Promise<boolean> | undefined;
/** All who wait at once share one question and its answer. */
const askTop: TopIdle = () =>
  (asked ??= (async () => {
    // Never below 0: a timer takes a large negative delay as a long one.
    // A clock that only goes forward: the wall clock set back would hold the question as long.
    await sleep(Math.max(0, askedAt + QUIET_GAP_MS - performance.now()));
    askedAt = performance.now();
    const answer = await Promise.race([send<{ quiet?: boolean }>({ type: 'fill-quiet' }), sleep(QUIET_REPLY_MS).then(() => undefined)]);
    return answer?.quiet === true;
  })().finally(() => (asked = undefined)));

/** Which job this document shows: a vendor's posting, else the address as the app keys it. */
function page(): string {
  const posting = postingOf(location.href);
  if (posting?.id) return `${posting.vendor} ${posting.board} ${posting.id}`;
  const key = urlKey(location.href);
  return 'key' in key ? key.key : location.href;
}

const element = (id: string): HTMLElement | undefined => elementsOf(id)[0];

/**
 * In a vendor's frame the bar is in the page around us: it is told where the field the person is in and the buttons
 * that send stand in our own window. Numbers only; the worker passes them to the top document's extension.
 */
function tellPlaces(): () => void {
  const ids = new WeakMap<Element, number>();
  let n = 0;
  let field: Element | undefined;
  let said = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map(Math.round);
  };
  const tell = () => {
    timer = undefined;
    if (!chrome.runtime?.id) return;
    const at = document.activeElement;
    if (at && at !== document.body && !at.matches(OUR_HOSTS)) field = at;
    // Left for nothing, with the cursor still in here. One that went to the bar, or out of the frame, is remembered.
    else if (at === document.body && document.hasFocus()) field = undefined;
    if (field && !ids.has(field)) ids.set(field, ++n);
    const places = {
      field: field?.isConnected && field.getClientRects().length ? [...box(field), ids.get(field)!] : null,
      submits: submitButtons().map(box).filter(([, , w]) => w > 0).slice(0, 8),
    };
    const now = JSON.stringify(places);
    if (now === said) return;
    said = now;
    void send({ type: 'fill-rects', ...places });
  };
  const soon = () => void (timer ??= setTimeout(tell, 50));
  for (const type of ['focusin', 'focusout', 'scroll', 'resize']) addEventListener(type, soon, { capture: true, passive: true });
  return soon;
}

/** What changes in what we draw says nothing about the page. */
const ownNode = (n: Node) => n instanceof Element && n.matches(OUR_HOSTS);
/** A change of the page's: not one of ours, and not an attribute written with the value it had. */
const changed = (r: MutationRecord) =>
  r.type === 'attributes'
    ? !ownNode(r.target) && (r.target as Element).getAttribute(r.attributeName!) !== r.oldValue
    : ![...r.addedNodes, ...r.removedNodes].every(ownNode);

/**
 * Calls `cb` 500 ms after the page settles, 2 s at the latest. The reader's own marks are not in the filter, so reading
 * the page never calls it again.
 * ponytail: a page that changes for ever is read every 2 s. Upgrade path: watch only the application's box.
 */
function watch(cb: () => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due: number | undefined;
  const soon = () => {
    due ??= Date.now() + LATEST_MS;
    clearTimeout(timer);
    timer = setTimeout(() => {
      due = undefined;
      cb();
    }, Math.min(SETTLE_MS, due - Date.now()));
  };
  new MutationObserver((records) => {
    if (records.some(changed)) soon();
  }).observe(document, {
    subtree: true, childList: true, attributes: true, attributeOldValue: true,
    attributeFilter: ['class', 'style', 'hidden', 'type', 'disabled', 'open', 'aria-hidden', 'aria-required', 'required'],
  });
  // A page that changes its address and nothing else.
  (globalThis as { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', soon);
}

function boot(): Fill {
  let engine: Engine | undefined;
  /** What is drawn on the fields of this run. */
  let tags: ReturnType<typeof createOverlay> | undefined;
  let name = '';
  /** The worker said stop: the next injection is a new press, whatever the run still reports. */
  let stopped = false;
  /** A Stop that came from the worker is not sent back to it. */
  let hearing = false;
  const topIdle = window === window.top ? undefined : askTop;
  /**
   * Which press this is, for the bar: what it keeps (minimised, the list, a closed card) is for one run. From the clock,
   * so that a frame's new document does not count from where the last one did.
   */
  let runs = Date.now();
  const places = window === window.top ? undefined : tellPlaces();
  /** What we wrote, for as long as the document lives. */
  const memory = new WeakMap<Element, Kept>();
  const sends = watchSends({
    note: (inForm) => engine?.note(inForm) ?? null,
    filled: () => !!engine?.filled(),
    send: (m) => void send(m),
    after: (b) => {
      const first = document.querySelector('[data-jh-f]');
      return !!first && !!(first.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    },
  });

  function start(): void {
    const run = ++runs;
    const from = performance.now();
    const report: EngineIo['report'] = (state) => {
      // A run that was replaced says nothing more.
      if (mine !== engine) return;
      name = String(state['name']);
      tags?.draw(name);
      void send({ type: 'fill-state', state: { ...state, run } });
      places?.();
    };
    const mine: Engine = createEngine({
      // A run that was replaced, and finishes late, changes nothing of what the next one remembers.
      memory: {
        get: (el) => memory.get(el),
        set: (el, kept) => (mine === engine ? memory.set(el, kept) : memory),
        delete: (el) => mine === engine && memory.delete(el),
      },
      readFields, gaps, element, locate, held, writeField, readBack, touched, gave, gestureSince, restore, idle, topIdle, page, report, once: onePass,
      ask: (fields, resume) => send({ type: 'fill-ask', fields, gaps: gaps().map(({ kind, required }) => ({ kind, required })), ...(resume && { resume }) }),
      poll: () => send({ type: 'fill-poll' }),
      plain: (id, field) => send({ type: 'fill-plain', id, field }),
      // Never there, in the page or in a frame of it: the worker and the app say no too.
      ...(!/(^|\.)linkedin\.com$/.test(location.hostname) && {
        worth, cantRead,
        read: (what: ReadWhat, signal: AbortSignal) =>
          readForm(what, {
            start: (body) => send({ type: 'fill-read', ...body, wrote: mine.wrote(), page: page() }),
            poll: (id) => send({ type: 'fill-read-poll', id }),
            stop: (id) => void send({ type: 'fill-read-stop', id }),
            options: readOptions, idle, topIdle, wait: sleep, clock: () => Date.now(),
          }, signal),
      }),
      stop: () => {
        if (!hearing && mine === engine) void send({ type: 'fill-stop' });
      },
      wait: sleep,
      // The wall clock: it goes on while the machine sleeps.
      clock: () => Date.now(),
      sent: () => sentSince(from),
    });
    const old = engine;
    old?.keep();
    engine = mine;
    tags?.destroy();
    tags = createOverlay(mine);
    // Replaced first, so it says nothing of this.
    old?.leave();
    [name, stopped] = ['working', false];
    mine.start().catch(() => report({ name: 'failed' }));
  }

  chrome.runtime.onMessage.addListener((message: unknown) => {
    const m = message as { type?: unknown; what?: unknown; id?: unknown; own?: unknown; value?: unknown } | null;
    if (!engine) return;
    if (m?.type === 'fill-stop') {
      [stopped, hearing] = [true, true];
      engine.stop();
      hearing = false;
      return;
    }
    if (m?.type !== 'fill-do') return;
    const id = typeof m.id === 'string' ? m.id : undefined;
    if (m.what === 'undo') void engine.undo();
    else if (m.what === 'clear-changed') void engine.clearChanged();
    else if (m.what === 'put-back') void engine.putBack(id);
    else if (m.what === 'go') {
      if (id !== undefined) tags?.open(id);
    }
    else if (m.what === 'draft') {
      if (id !== undefined && typeof m.value === 'string') void engine.approve(id, m.value);
    } else if (m.what === 'draft-plain') {
      if (id !== undefined) void engine.writePlain(id);
    }
    else if (m.what === 'missing') void engine.missing();
    else if (m.what === 'read') void engine.readAgain();
    else if (m.what === 'point') {
      engine.point();
      if (engine.pointing()) tags?.point();
    } else if (m.what === 'unpoint') {
      tags?.unpoint();
      void engine.pointed();
    }
    else if (m.what === 'retry') void engine.retry();
    else if (m.what === 'more') void engine.more();
    else if (m.what === 'add-job') void engine.readPost();
    // The worker has the job by now: the long answers that needed it.
    else if (m.what === 'job') void engine.askLong();
    // The page is another job's now, or none's.
    else if (m.what === 'linked') void engine.relink(m.own === true);
    // And which resume to send.
    else if (m.what === 'general' || m.what === 'own') void engine.askResume();
  });

  // The user left a field: an edit counts now. (The engine takes nothing of a write under way for typing.)
  addEventListener(
    'focusout',
    (e) => {
      const id = e.isTrusted ? (e.composedPath()[0] as Element).getAttribute?.('data-jh-f') : null;
      if (id) engine?.blur(id);
    },
    true,
  );
  // Back from the browser's page cache: the worker has dropped the run, so nothing of it is waited for.
  addEventListener('pageshow', (e) => {
    if (!e.isTrusted || !e.persisted || !engine) return;
    stopped = true;
    engine.leave();
  });
  watch(() => {
    sends.check();
    if (chrome.runtime?.id) engine?.refresh();
  });

  return {
    press: () => {
      // An Undo that waits ends first: nothing may run beside it, or it would empty what the new run wrote.
      if (!engine || (name !== 'undoing' && (stopped || !BUSY.has(name)))) start();
    },
    engine: () => engine,
  };
}

(g.jhFill ??= boot()).press();
