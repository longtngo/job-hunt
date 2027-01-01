// The person's own submit of a form we filled, seen from its document (backlog 287): the press, what the form held at it, and what the page shows
// after. It never sends, holds back or changes anything. content/submit-guard.ts calls it from the first listener on the window.
import type { Msg } from '../messages';
import type { Noted } from './engine';

/** Not a send, whatever else it says: a way back, a draft, a code, another service's form. */
const NOT = /\b(?:back|previous|cancel|drafts?|later|codes?|coupon|filters?|with|via|using|upload|attach|remove|search|sign[- ]?in|log[- ]?in|subscribe|newsletter|feedback|another)\b/i;
const SEND = /\b(?:submit|send|apply|finish|complete)\b/i;
const STEP = /^(?:save\s*(?:and|&|\+)\s*)?(?:next|continue|proceed|review)\b/i;
const words = (b: Element) => ((b as HTMLInputElement).value || b.textContent || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();

/** What a press on this button means; 'maybe': only the submit it may raise tells. */
export function pressKind(b: Element): 'send' | 'step' | 'maybe' | null {
  const t = words(b);
  if (NOT.test(t)) return null;
  if (SEND.test(t)) return 'send';
  if (STEP.test(t)) return 'step';
  return (b as HTMLButtonElement).form && (b as HTMLButtonElement).type === 'submit' ? 'maybe' : null;
}

/** Ashby's own boxes. Its page stays at the form's address. */
const BOX = '[class*="ashby-application-form-success-container"]';
const NO_BOX = '[class*="ashby-application-form-failure-container"], [class*="ashby-application-form-blocked-application-container"]';
const seen = (el: Element) => el.checkVisibility?.({ visibilityProperty: true }) !== false;
const shownBoxes = (q: string) => [...document.querySelectorAll(q)].filter(seen);

/** How long a page may take to mark what it refuses, and how long a mark from the try before may stand. */
const MARK_MS = 300;
const OLD_MARK_MS = 2_500;
/** A press this soon after the last one is the same press, unless that one was refused. */
export const SAME_MS = 2_000;
/** Below the 30 s after which a worker with nothing to do is stopped: a press that has to wake it can be lost with its page. */
export const AWAKE_MS = 20_000;

type Io = {
  note: (inForm: (el: Element) => boolean) => Noted | null;
  filled: () => boolean;
  send: (m: Extract<Msg, { type: `fill-sent${string}` }>) => unknown;
  /** The press's form, when it has none of its own: what stands after our fields. */
  after: (button: Element) => boolean;
};

export function watchSends(io: Io) {
  const forms = new WeakMap<Element, number>();
  let n = 0;
  const numberOf = (form: Element | null) => (form ? (forms.get(form) ?? (forms.set(form, ++n), n)) : 0);
  /** The form of a press that says nothing by itself. It is read only if a submit follows: Enter in a dropdown's box picks, and a reading in the middle of that
   * would take the person's pick for the page's. */
  let maybe: Element | undefined;
  /** The last send and what was told of it. */
  let open: { at: number; form: Element | null; href: string; boxes: Element[]; marks: Element[]; told: Set<string> } | undefined;
  let last: Event | undefined;

  const tell = (kind: 'send' | 'step', form: Element | null, noted: Noted) => {
    if (kind === 'send') {
      if (open && open.form === form && performance.now() - open.at < SAME_MS && !open.told.has('refused')) return;
      open = { at: performance.now(), form, href: location.href, boxes: shownBoxes(BOX), marks: marksIn(form), told: new Set() };
      for (const ms of [0, MARK_MS + 50, 1_000, OLD_MARK_MS + 50, 5_000]) setTimeout(check, ms);
    }
    io.send({ type: 'fill-sent', kind, form: numberOf(form), ...noted });
  };
  const marksIn = (form: Element | null) => [...(form ?? document).querySelectorAll('[aria-invalid="true"]')].filter(seen);
  const sign = (what: 'accepted' | 'refused' | 'moved', once: string = what) => {
    if (!open || open.told.has(once)) return;
    open.told.add(once);
    io.send({ type: 'fill-sent-sign', what });
  };

  function check(): void {
    if (!open) return;
    if (shownBoxes(BOX).some((b) => !open!.boxes.includes(b))) return sign('accepted');
    if (location.href !== open.href) return sign('moved', location.href);
    const since = performance.now() - open.at;
    if (since < MARK_MS || (open.form && !open.form.isConnected)) return;
    // A mark from the try before may still stand while the page looks again.
    if (marksIn(open.form).some((m) => since > OLD_MARK_MS || !open!.marks.includes(m)) || (since > OLD_MARK_MS && shownBoxes(NO_BOX).length)) sign('refused');
  }

  /** From notePress: the person's click on a button, or Enter in a line of text. */
  function press(e: Event, el: Element): void {
    if (e === last) return; // both bundles hear it
    last = e;
    const enter = e.type !== 'click';
    const form = (el as HTMLInputElement).form ?? el.closest('form');
    const kind = enter ? 'maybe' : pressKind(el);
    if (!kind || (enter && !form)) return;
    if (!form && (kind === 'maybe' || !io.after(el))) return;
    maybe = kind === 'maybe' ? form! : undefined;
    if (kind !== 'maybe') read(kind, form);
  }
  function read(kind: 'send' | 'step', form: Element | null): void {
    const noted = io.note((x) => (form ? form.contains(x) || (x as HTMLInputElement).form === form : !x.closest('form')));
    if (noted) tell(kind, form, noted);
  }
  function submitted(e: Event): void {
    const m = maybe;
    maybe = undefined;
    if (!m || e.target !== m) return;
    // By the button that raised it: Enter presses the form's own first one.
    const by = (e as SubmitEvent).submitter;
    const kind = by ? pressKind(by) : 'maybe';
    if (kind) read(kind === 'step' ? 'step' : 'send', m);
  }
  const g = globalThis as { jhOnPress?: typeof press; jhOnSubmit?: typeof submitted };
  [g.jhOnPress, g.jhOnSubmit] = [press, submitted];
  // The browser's own check stopped it.
  addEventListener('invalid', (e) => {
    if (e.isTrusted && open && performance.now() - open.at < 1_000 && (e.target as HTMLInputElement).form === open.form) sign('refused');
  }, true);

  let pinged = 0;
  const ping = () => {
    if (performance.now() - pinged < AWAKE_MS / 2 || !chrome.runtime?.id || !io.filled()) return;
    pinged = performance.now();
    io.send({ type: 'fill-sent-awake' });
  };
  setInterval(ping, AWAKE_MS);
  // A page in the background is held to one timer a minute: awake again before the person can press.
  document.addEventListener('visibilitychange', ping);
  addEventListener('pointermove', ping, { capture: true, passive: true });
  return { check };
}
