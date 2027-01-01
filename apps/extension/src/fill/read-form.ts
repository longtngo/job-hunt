// The AI reading of what the reader missed (backlog 5, design §2-§5): the form's outline goes out, and what comes back is checked here
// against the page before it is a question. The AI only names elements by their number: it writes nothing, presses nothing, and what its
// question is about is read off the page again by the reader.
import type { FormReading } from '@jh/shared';
import { REQUIRED_MARK, type FieldKind, type Found, type Gap, type Outline } from '@jh/shared/form-scan';
import type { idle, readOptions, TopIdle } from './dropdown';
import { addFound, dropFound, elementsOf, gaps, labelsOf, LISTS, norm, outline, raise, readFields, type Target } from './write';

/** What a reading has looked at and could not make a question of, so that it is not read for again by itself. */
const tried = new WeakSet<Element>();
/** Plain buttons and links answer nothing we may press: no reading is worth its cost for them. */
const mayAnswer = (g: Gap) => {
  const el = elementsOf(g.id)[0];
  // A button over a file box the page hides (BambooHR, Breezy): that box may be set.
  const over = (e: Element) => [1, 2, 3].reduce<Element | null>((p) => p?.parentElement ?? null, e)?.querySelector('input[type=file]:not([data-jh-f])') != null;
  return g.kind !== 'buttons' || (!!el && (el.matches('[aria-pressed], [aria-haspopup]') || over(el)));
};
/** The questions a reading may still answer. */
export const worth = (): string[] => gaps().filter((g) => mayAnswer(g) && !tried.has(elementsOf(g.id)[0])).map((g) => g.id);
/** Read for, and not found. */
export const cantRead = (id: string): boolean => tried.has(elementsOf(id)[0]);

type Asked = Extract<FormReading, { state: 'done' }>['questions'][number];
/** `one`: the person pointed at the block `at`. */
export type ReadWhat = { one?: true; at?: Element; /** Something is missing: the whole form anew. */ more?: true };
/** `cant`: an application, and nothing in it that may be answered by us. `none`: nothing here looks like one. */
export type Read =
  | { ok: true; /** Ids of the new questions. */ ids: string[]; /** Those whose choices are looked up first, and when that is done. */ opening: { id: string; label: string; required: boolean }[]; late: Promise<string[]> }
  | { ok: false; why: 'failed' | 'page' | 'form' | 'site' | 'long' | 'none' | 'stopped' };
export type ReadIo = {
  start: (body: { outline: string; one?: true }) => Promise<FormReading | undefined>;
  poll: (id: string) => Promise<FormReading | undefined>;
  stop: (id: string) => void;
  options: typeof readOptions;
  idle: typeof idle;
  topIdle?: TopIdle;
  wait: (ms: number) => Promise<void>;
  clock: () => number;
};

const POLL_MS = 1_000;
/** Above the app's own 30 s. */
const WAIT_MS = 40_000;
/** A list the person, or the page, keeps from being opened is tried again. */
const TRIES = 3;
const SENDS = 'button:not([type=button]):not([type=reset]), input[type=submit], input[type=image], a';
const squash = (t: string | null | undefined) => norm(t).toLowerCase().replace(/[\s*✱]+/g, '');
const TYPED: Record<string, FieldKind> = { text: 'text', search: 'text', email: 'email', tel: 'tel', url: 'url', number: 'number', date: 'date' };
/** A list's own way of saying that nothing is chosen. "Choose not to say" is a choice. */
const NOTHING = /^[^\p{L}\p{N}]*(?:(?:please )?(?:select|choose|pick)(?: (?:an?|one|your|from|the|here|options?)\b.*)?[^\p{L}\p{N}]*)?$/iu;

/** The words of a choice: its label or name, its own text, else what stands between it and the next one. */
function wordsOf(el: Element, next: Element | undefined): string {
  const own = labelsOf(el).map((l) => norm(l.textContent)).join(' ') || norm(el.getAttribute('aria-label')) || norm(el.textContent);
  if (own) return own;
  const box = next ? nearest(el, (p) => p.contains(next)) : el.parentElement;
  let out = '';
  const w = document.createTreeWalker(box ?? el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode())
    if (el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING && !(next && next.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)) out += ` ${n.nodeValue}`;
  return norm(out);
}
function nearest(el: Element, is: (p: Element) => boolean): Element | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (is(p)) return p;
  return null;
}

/** What the elements of a question are to the extension, or null: no kind we may answer. The one place that says what may be pressed. */
export function kindOf(q: Asked, els: Element[]): Pick<Found, 'els' | 'kind' | 'drawn' | 'options' | 'at'> | null {
  const input = (e: Element, ...types: string[]) => e.localName === 'input' && types.includes((e as HTMLInputElement).type);
  if (q.kind === 'text') {
    const el = els.find((e) => e.matches('textarea, input') && !e.matches(LISTS));
    const kind = el?.localName === 'textarea' ? 'textarea' as const : el && TYPED[(el as HTMLInputElement).type];
    return el && kind ? { els: [el], kind, options: [] } : null;
  }
  if (q.kind === 'list') {
    const el = els.find((e) => e.localName === 'select') ?? els.find((e) => e.matches(LISTS));
    if (!el || el.closest(SENDS)) return null;
    if (el.localName === 'select') return (el as HTMLSelectElement).multiple ? null : { els: [el], kind: 'select', options: [] };
    // A box to type in narrows its list as one types.
    return input(el, 'text', 'search') && !(el as HTMLInputElement).readOnly ? { els: [el], kind: 'combobox', options: [] } : { els: [el], kind: 'select', drawn: true, options: [] };
  }
  if (q.kind === 'file') {
    const files = els.filter((e) => input(e, 'file'));
    // Of several (Recruitee's video has four) the one a person sees.
    const el = files.find((e) => e.hasAttribute('data-jh-g')) ?? files.find((e) => e.checkVisibility()) ?? files[0] ?? els.map((e) => nearest(e, (p) => p.querySelector('input[type=file]') !== null)?.querySelectorAll('input[type=file]')).find((all) => all?.length === 1)?.[0];
    return el ? { els: [el], kind: 'file', options: [], ...(!el.checkVisibility() && { at: els.find((e) => e !== el && e.checkVisibility()) }) } : null;
  }
  if (q.kind === 'add' || !els.length || els.some((e) => e.closest(SENDS))) return null;
  const same = (['radio', 'checkbox'] as const).find((type) => els.every((e) => input(e, type) || e.matches(type === 'checkbox' ? '[role=checkbox], [role=switch]' : '[role=radio]')));
  const kind = same ?? (els.every((e) => e.matches('button[aria-pressed]')) ? 'buttons' as const : undefined);
  if (!kind) return null;
  // The AI's order of the choices is borne out by the words at each: the same words, for "Agree" is in "Disagree".
  const says = els.map((e, i) => wordsOf(e, els[i + 1]));
  const bears = q.choices.length === els.length && q.choices.every((c, i) => squash(c) !== '' && squash(c) === squash(says[i]));
  // One box may be its own question. One radio is a part of one.
  if (els.length === 1) return kind === 'radio' || !(bears || !q.choices.length) ? null : { els, kind, options: [norm(q.choices[0]) || says[0] || norm(q.label)] };
  if (!bears || new Set(q.choices.map(squash)).size !== els.length) return null;
  return { els, kind, options: q.choices.map(norm) };
}

/** No other question's control stands between a text and this one's. */
function beside(text: Element, els: Element[], all: Element[]): boolean {
  const order = (a: Node, b: Node) => (a === b || a.contains(b) || b.contains(a) ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  return els.some((el) => !all.some((o) => !els.includes(o) && order(text, o) * order(o, el) > 0));
}
/** The smallest elements that say these words. */
function saying(words: string): Element[] {
  const want = squash(words);
  const has = (e: Element) => squash(e.textContent).includes(want);
  return want === '' ? [] : [...document.body.querySelectorAll('*')].filter((e) => !e.matches('script, style') && has(e) && ![...e.children].some(has));
}

/** What of the AI's reply the page bears out (design §4). An element the code reads stays the code's; of it only "required" is taken. */
export function checkReply(reply: { questions: Asked[]; aimedAtAi: string[] }, { els: all }: Outline): { found: Found[]; raised: Element[] } {
  // The box a page draws over a native list it hides is that list's own.
  const listOfBox = (e: Element) => elementsOf(e.getAttribute('data-jh-d') ?? '')[0];
  const taken = new Set<Element>(document.querySelectorAll('[data-jh-f], [data-jh-d]'));
  const controls = [...taken];
  const found: Found[] = [];
  const raised: Element[] = [];
  for (const q of reply.questions) {
    const els = [...new Set(q.refs.map((n) => all[n - 1]))];
    if (!els.length || els.includes(undefined as never) || !els.every((e) => e.isConnected)) continue;
    if (els.some((e) => taken.has(e))) {
      if (q.required) raised.push(...els.flatMap((e) => (e.hasAttribute('data-jh-f') ? [e] : (listOfBox(e) ?? []))));
      continue;
    }
    const as = kindOf(q, els);
    const label = norm(q.label);
    if (!as || !label || as.els.some((e) => taken.has(e))) continue;
    for (const e of as.els) taken.add(e);
    controls.push(...as.els);
    found.push({ ...as, label: label.length > 300 ? `${label.slice(0, 299)}…` : label, required: q.required || REQUIRED_MARK.test(label) });
  }
  for (const text of reply.aimedAtAi.flatMap(saying)) for (const q of found) if (beside(text, q.els, controls)) q.aimed = true;
  return { found, raised };
}

const target = (q: Found): Target | undefined => {
  const field = readFields().find((f) => f.found && elementsOf(f.id).includes(q.els[0] as HTMLElement));
  return field && { el: q.els[0], field };
};
const idOf = (q: Found) => q.els[0].getAttribute('data-jh-f')!;

/** Lists a Stop or a new press kept from being opened: named already, so the next reading asks the AI nothing for them. */
let waiting: Found[] = [];

/** One reading. `signal`: a Stop; what was found by then is not used. */
export async function readForm(what: ReadWhat, io: ReadIo, signal: AbortSignal): Promise<Read> {
  readFields();
  const again = what.one || what.more ? [] : addFound(waiting.filter((q) => q.els.every((e) => e.isConnected)));
  // One question alone leaves the others to wait on; the whole form read anew names them again.
  if (!what.one) waiting = [];
  if (again.length) return opened([], again, io, signal);
  const form = outline(what.at);
  if (!form || !form.text) return { ok: false, why: 'none' };
  const from = io.clock();
  let r = await Promise.race([io.start({ outline: form.text, ...(what.one && { one: true }) }), io.wait(WAIT_MS).then(() => undefined)]);
  const id = r && 'id' in r ? r.id : undefined;
  while (r && 'state' in r && r.state === 'reading' && !signal.aborted && io.clock() - from < WAIT_MS) {
    await io.wait(POLL_MS);
    // One poll that is lost says nothing.
    r = (await io.poll(id!)) ?? r;
  }
  if (signal.aborted || (r && 'state' in r && r.state === 'reading')) {
    if (id) io.stop(id);
    return { ok: false, why: signal.aborted ? 'stopped' : 'failed' };
  }
  if (r && 'refused' in r) return { ok: false, why: r.refused === 'busy' ? 'failed' : r.refused };
  if (!r || r.state !== 'done') return { ok: false, why: 'failed' };
  const { found, raised } = checkReply(r, form);
  raised.forEach(raise);
  const kept = addFound(found);
  // The whole form was read, or this part of it: what is still unknown in it stays so.
  for (const g of gaps()) {
    const el = elementsOf(g.id)[0];
    if (el && (!what.at || what.at.contains(el))) tried.add(el);
  }
  return opened(kept.filter((q) => !q.drawn), kept.filter((q) => q.drawn), io, signal);
}

/** The new questions; `lists` are opened for their choices first, each once the person is not typing. */
function opened(plain: Found[], lists: Found[], io: ReadIo, signal: AbortSignal): Read {
  const putBack = () => {
    waiting = lists;
    dropFound(lists);
  };
  const late = (async () => {
    const ids: string[] = [];
    if (signal.aborted) putBack();
    else signal.addEventListener('abort', putBack, { once: true });
    for (const q of lists) {
      for (let n = 0, got: string[] | 'busy' = 'busy'; n < TRIES && got === 'busy'; n++) {
        await io.idle(io.topIdle, signal);
        const t = signal.aborted ? undefined : target(q);
        if (!t) break;
        got = await io.options(t, io.topIdle, signal);
        if (got !== 'busy' && !signal.aborted) q.options = got.filter((o) => !NOTHING.test(o));
      }
      if (signal.aborted) return [];
      // Read again: the question has its choices now.
      if (target(q)) ids.push(idOf(q));
    }
    signal.removeEventListener('abort', putBack);
    return ids;
  })();
  return { ok: true, ids: plain.map(idOf), opening: lists.map((q) => ({ id: idOf(q), label: q.says ?? q.label, required: q.required })), late };
}
