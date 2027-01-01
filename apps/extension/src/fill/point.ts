// "Show us the question" (backlog 5): every part of the form that looks like a question gets a dashed box the person can press. Drawn in a
// closed shadow root of our own over the page; nothing goes into the page, and no press of theirs reaches a field meanwhile.
import { REQUIRED_MARK } from '@jh/shared/form-scan';
import { parseLook, registerSheet, setLook } from '../content/look';
import { keepFromPage, raise } from '../content/press-guard';
import { OUR_HOSTS } from '../content/submit-guard';
import { TEXTS } from '../texts';
import { norm } from './write';

const CONTROL = 'input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image]), textarea, select, button, [role], [contenteditable]:not([contenteditable=false]), [tabindex], a[href]';
const ASKS = 'label, legend, h1, h2, h3, h4, h5, h6, [role=heading]';
/** A control that is a part of the form, not of a question. */
const PLAIN = 'button[type=submit], input[type=submit], [role=presentation], [role=none], [role=img], [role=heading], [role=alert], [role=status], [role=dialog]';

const seen = (e: Element) => {
  const r = e.getBoundingClientRect();
  return e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 4 && r.height > 4;
};
const marked = '[data-jh-f], [data-jh-g]';

/** The form: what holds every question known, as far as its `<form>`, and a step further where there is none. */
function formBox(): Element {
  const all = [...document.querySelectorAll(marked)];
  const form = all.map((e) => e.closest('form')).find(Boolean);
  if (form) return form;
  let box = all[0]?.parentElement ?? null;
  while (box && !all.every((e) => box!.contains(e))) box = box.parentElement;
  return box?.parentElement ?? document.body;
}

/** The parts of the form that look like one question each, in page order: the words that ask, and the controls after them. */
export function blocks(): { el: Element; label: string }[] {
  const box = formBox();
  type Part = { all: Element[]; label: string; asks: boolean; control: boolean };
  const parts: Part[] = [];
  const own = (e: Element) => norm([...e.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.nodeValue).join(' '));
  const choice = (e: Element | null) => e?.matches('input[type=radio], input[type=checkbox]') === true;
  const several = (e: Element) => !!(e as HTMLInputElement).name && box.querySelectorAll(`input[name="${CSS.escape((e as HTMLInputElement).name)}"]`).length > 1;
  let words: Element | undefined;
  for (const e of box.querySelectorAll('*')) {
    if (e.matches('script, style, svg, svg *, option, template') || !seen(e)) {
      // A box styled away is a control all the same.
      if (!choice(e) && !e.matches('input[type=file]')) continue;
    }
    if (words?.contains(e) && !e.matches(CONTROL)) continue;
    const text = e.matches(ASKS) ? norm(e.textContent) : own(e);
    const option = e.matches('label') && choice((e as HTMLLabelElement).control) && several((e as HTMLLabelElement).control!);
    if (text && !option && !e.matches('button, a') && (e.matches(ASKS) || REQUIRED_MARK.test(text) || /\?$/.test(text))) {
      const last = parts.at(-1);
      // A mark or a help line right under the question is the question's.
      if (last && !last.control && !e.matches('label, legend')) last.all.push(e);
      else parts.push({ all: [e], label: text, asks: /\?$/.test(text) || REQUIRED_MARK.test(text) || e.matches('label, legend'), control: false });
      words = e;
    }
    if (!e.matches(CONTROL) || e.matches(PLAIN) || e.matches(ASKS)) continue;
    if (!parts.length) parts.push({ all: [], label: '', asks: false, control: false });
    const at = parts.at(-1)!;
    at.all.push(e);
    at.control = true;
  }
  const kept = parts.filter((p) => p.all.length && (p.control || p.asks));
  /** As far up as it holds nothing of another question. */
  const around = (el: Element, mine: Element[]) => {
    const others = kept.flatMap((o) => o.all).filter((e) => !mine.includes(e));
    for (let up = el.parentElement; up && up !== box && !others.some((o) => up!.contains(o)); up = up.parentElement) el = up;
    return el;
  };
  const out = kept.flatMap((p) => {
    const el = around(p.all.find((e) => !e.matches(ASKS)) ?? p.all[0], p.all);
    const whole = [{ el, label: p.label || norm(el.textContent).slice(0, 120) }];
    // A control further on, after words that do not look like a question: most likely the very one that was missed.
    for (const e of p.all) {
      if (whole.some((w) => w.el.contains(e)) || e.matches(ASKS)) continue;
      const own = around(e, [e]);
      whole.push({ el: own, label: norm(own.textContent).slice(0, 120) || p.label });
    }
    return whole;
  });
  return out.filter((b, i) => seen(b.el) && out.findIndex((o) => o.el === b.el) === i);
}

const CSS_TEXT = `
:host{all:initial!important;position:fixed!important;left:0!important;top:0!important;width:0!important;height:0!important;z-index:2147483000!important}
button{all:unset;box-sizing:border-box;position:fixed;margin:0;inset:auto;border:2px dashed #2f6b5e;border-radius:8px;cursor:pointer}
button:hover,button:focus-visible{background:rgba(47,107,94,.16);border-style:solid}
button:focus-visible{outline:2px solid #2f6b5e;outline-offset:2px}
@media (prefers-color-scheme:dark){button{border-color:#5fa693}button:hover,button:focus-visible{background:rgba(95,166,147,.24)}button:focus-visible{outline-color:#5fa693}}
@media print{:host{display:none!important}}`;

/** Draws the boxes until one is pressed or Escape is. Gives back what takes them away. */
export function pointAt(done: (at?: Element) => void): () => void {
  const host = document.createElement('span');
  host.setAttribute('data-jh-tags', '');
  keepFromPage(host);
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS_TEXT);
  registerSheet(sheet);
  chrome.storage.local.get('look').then((v) => setLook(parseLook(v['look'])), () => setLook('page'));
  root.adoptedStyleSheets = [sheet];
  document.documentElement.append(host);
  const ends = new AbortController();
  const { signal } = ends;
  let frame = 0;
  const end = () => {
    ends.abort();
    cancelAnimationFrame(frame);
    host.remove();
  };
  const hits = blocks().map(({ el, label }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.tabIndex = -1;
    b.setAttribute('aria-label', TEXTS.thisOne(label));
    b.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      end();
      done(el);
    });
    root.append(b);
    raise(b);
    return { b, el };
  });
  // The panel stays above them.
  (globalThis as { jhRaiseBar?: () => void }).jhRaiseBar?.();
  const place = () => {
    const at = hits.map(({ el }) => (el.isConnected ? el.getBoundingClientRect() : undefined));
    hits.forEach(({ b }, i) => {
      const r = at[i];
      b.style.cssText = r ? `left:${r.left - 5}px;top:${r.top - 5}px;width:${r.width + 10}px;height:${r.height + 10}px` : 'display:none';
    });
    frame = requestAnimationFrame(place);
  };
  place();
  const focus = (i: number) => {
    const hit = hits[(i + hits.length) % hits.length];
    if (!hit) return;
    // The middle of the window: clear of the panel.
    hit.el.scrollIntoView({ block: 'center', behavior: 'instant' });
    hit.b.focus({ preventScroll: true });
  };
  addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      end();
      return done();
    }
    if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey || !hits.length) return;
    const at = hits.findIndex(({ b }) => b === root.activeElement);
    e.preventDefault();
    e.stopImmediatePropagation();
    focus(at < 0 ? (e.shiftKey ? -1 : 0) : at + (e.shiftKey ? -1 : 1));
  }, { capture: true, signal });
  // The page's own fields take no cursor meanwhile.
  addEventListener('focusin', (e) => {
    const on = e.composedPath()[0] as Element;
    if (on.matches(OUR_HOSTS) || on.getRootNode() instanceof ShadowRoot) return;
    (on as HTMLElement).blur();
    hits.find(({ el }) => el.contains(on))?.b.focus({ preventScroll: true });
  }, { capture: true, signal });
  return end;
}
