// Whether a document holds a job application (design §4 "Extension"). Runs in every frame of every page, so it only
// reads: never `scan`, no scroll, no stamp, no write, no layout read. A box (a form, or what is outside every form)
// counts when it shows what only an application asks for; every other box is 0.
//
// ponytail: English words and three vendors' markers. A first step that asks only name, email and phone reads 0, and
// shadow DOM and off-screen honeypots are not looked at. Upgrade path: another word or marker once a live form needs it.
const FIELDS = 'input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image]), textarea, select';
const VENDOR_FORM = 'form#application-form, form#application_form';
const ASKS = /\b(?:r[ée]sum[ée]|cv|curriculum vitae|cover ?letter|linked ?in|sponsorship|work authori[sz]ation|authori[sz]ed to work|years? of (?:work )?experience|current (?:company|employer))\b/i;
/** What the form calls itself in its id or name (bunq's form says no more). */
const NAMED = /\bjob ?application/i;
const CARD = /\b(?:card ?(?:number|holder)|cvv|cvc)\b/i;
const APPLY = /^\s*(?:apply(?: now)?|apply for (?:this )?(?:job|role|position)|(?:submit|send)(?: your| my)? application)\s*$/i;
// ponytail: the first 500 controls of a page; the largest application forms have about 100.
const MOST = 500;

/** What a page about applying says somewhere: in a label, a heading, its title or its address. */
const APPLYING = /(?<!\p{L})(?:apply|application|r[ée]sum[ée]|cv)(?!\p{L})/iu;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const SHOWN = { visibilityProperty: true, checkVisibilityCSS: true } as CheckVisibilityOptions;
const cssShown = (el: Element) => el.checkVisibility(SHOWN);

/** A file input, radio or checkbox the page styled away still shows through its label or its box. */
function shown(el: Control): boolean {
  if (el.closest('[aria-hidden=true]')) return false;
  if (cssShown(el)) return true;
  if (!['file', 'radio', 'checkbox'].includes(el.type)) return false;
  return [...(el.labels ?? []), el.parentElement].some((x) => x !== null && cssShown(x));
}

/** What the page calls this field, with `_`, `-` and brackets as spaces so whole words match. */
function words(el: Control): string {
  const attrs = ['name', 'id', 'aria-label', 'placeholder', 'autocomplete'].map((a) => el.getAttribute(a) ?? '');
  return [...attrs, ...[...(el.labels ?? [])].map((l) => l.textContent ?? '')].join(' ').replace(/[_[\]-]+/g, ' ');
}

function isApplication(box: HTMLFormElement | null, fields: Control[]): boolean {
  const text = fields.map(words);
  if (fields.some((f) => f.type === 'password') || text.some((t) => CARD.test(t)) || fields.some((f) => f.getAttribute('autocomplete')?.startsWith('cc-'))) return false;
  if (box?.matches(VENDOR_FORM) || fields.some((f) => f.closest('[data-field-path]'))) return true;
  // A lone field is a search, a newsletter or a coupon, whatever its words.
  if (fields.length < 2) return false;
  if (text.some((t) => ASKS.test(t))) return true;
  if (box && NAMED.test([box.id, box.getAttribute('name') ?? ''].join(' ').replace(/[_-]+/g, ' '))) return true;
  if (!fields.some((f, i) => f.type === 'email' || /\be ?mail\b/i.test(text[i]))) return false;
  if (fields.some((f) => f.type === 'file' && /pdf|doc/i.test(f.getAttribute('accept') ?? ''))) return true;
  return box !== null && [...box.querySelectorAll<HTMLElement>('button, input[type=submit]')].some(
    (b) => APPLY.test((b instanceof HTMLInputElement ? b.value : b.textContent) ?? ''));
}

/** How many questions the page's application shows; 0 = none. */
export function hasForm(doc: Document): number {
  const boxes = new Map<HTMLFormElement | null, Control[]>();
  for (const el of [...doc.querySelectorAll<Control>(FIELDS)].slice(0, MOST)) {
    if (el.matches(':disabled') || !shown(el)) continue;
    const fields = boxes.get(el.form);
    if (fields) fields.push(el);
    else boxes.set(el.form, [el]);
  }
  let n = 0;
  const asked: Control[] = [];
  for (const [box, fields] of boxes) {
    if (!isApplication(box, fields)) continue;
    // A radio or checkbox group is one question.
    asked.push(...fields);
    n += new Set(fields.map((f) => ((f.type === 'radio' || f.type === 'checkbox') && f.name ? `${f.type} ${f.name}` : f))).size;
  }
  // The pill's second condition: a file to attach, or a word of applying. Other forms are reached by right-click.
  if (!n || asked.some((f) => f.type === 'file')) return n;
  const headings = [...doc.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, [role=heading]')].map((h) => h.textContent ?? '');
  return [doc.title, doc.location.pathname, ...headings, ...asked.map(words)].some((t) => APPLYING.test(t)) ? n : 0;
}

const SETTLE_MS = 500;
const LATEST_MS = 2_000;

/**
 * Calls `cb` with `hasForm` after load and whenever it changes: 500 ms after the page settles, 2 s at the latest.
 * The returned function ends the watching; the one report after load still goes, since it tells the worker that
 * the page was left. `alive` false (the extension was reloaded and this page is orphaned) ends it too.
 */
export function watchForm(cb: (n: number) => void, alive: () => boolean = () => true): () => void {
  let last: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due: number | undefined;
  const run = () => {
    clearTimeout(timer);
    due = undefined;
    if (!alive()) return stop();
    const n = hasForm(document);
    if (n !== last) cb((last = n));
  };
  const soon = () => {
    due ??= Date.now() + LATEST_MS;
    clearTimeout(timer);
    timer = setTimeout(run, Math.min(SETTLE_MS, due - Date.now()));
  };
  // Back from the back/forward cache: the worker has seen other documents since, so say it again.
  const again = (e: PageTransitionEvent) => {
    if (!e.persisted) return;
    last = undefined;
    run();
  };
  const changes = new MutationObserver(soon);
  changes.observe(document, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'type', 'disabled', 'open', 'aria-hidden'],
  });
  const stop = () => {
    changes.disconnect();
    clearTimeout(timer);
    removeEventListener('pageshow', again);
  };
  addEventListener('pageshow', again);
  if (document.readyState === 'complete') run();
  else addEventListener('load', run, { once: true });
  return stop;
}
