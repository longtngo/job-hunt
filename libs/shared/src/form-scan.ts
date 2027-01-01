// The form reader (design §4.2, I10, I13, I14): finds the visible, enabled fields of the application form, stamps them
// with data-jh-f (controls with data-jh-c), and reads the page's forward control, Apply controls, wall, confirmation
// phrases and step indicator. Shared by the API (Playwright's page.evaluate) and the extension (quietScan). No imports,
// and not in index.ts: a content script takes it without zod.

export type FieldKind =
  | 'text'
  | 'email'
  | 'tel'
  | 'url'
  | 'number'
  | 'date'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'file'
  | 'buttons' /* Ashby's Yes/No pair: 2-4 aria-pressed buttons beside an input the page hides */
  | 'combobox' /* a text input with a suggestion list (role=combobox, aria-autocomplete=list): typed into, the option picked from the list */;
export type Field = {
  id: string /* data-jh-f value */;
  kind: FieldKind;
  label: string;
  name: string | null;
  required: boolean;
  options: string[];
  /** An Ashby checkbox group (grouped by its fieldset): the input name of each option, aligned with `options`. */
  optionNames?: string[];
  /** With `optionNames`: each input's value attribute (`on` by default) and whether it was ticked as read. */
  optionValues?: string[];
  optionTicked?: boolean[];
  value: string;
  /** The option texts a select (not a multiple one), radio group or checkbox group has selected or ticked as read, defaults included (`value` reads a default as empty), and the values a react-select box shows. Absent for any other kind. */
  chosen?: string[];
  /** A checkbox group of 2+ inputs sharing one name: every ticked input's value attribute, as sent. */
  formValues?: string[];
  /** The id this question had before the page relabelled its node (only on the read that restamps it). */
  was?: string;
  stamped: boolean /* had data-jh-f before this read */;
  userValue: boolean /* non-empty and not what the agent wrote */;
  formValue: string /* what the form sends for it as read: the control's value, a group's checked one, '' for none */;
  attrs: string /* the element's id, autocomplete, placeholder, aria-label, title and nearby text (300 characters), then, under Ashby's question title, the field's own text: with name and label, how a secret or voluntary field is told */;
  placeholder: string | null /* a select's own empty choice (an option with an empty value, or disabled), still among options */;
  section: string /* its fieldset's legend, else the nearest heading before it in its form; '' for none */;
  maxLength?: number /* a text input's or textarea's maxlength, when it has one */;
  /** A phone box whose own country picker shows no country: react-phone-number-input's select on "International" (ZZ), or intl-tel-input's globe. The page would read a bare number as a foreign one. */
  noCountry?: boolean;
  /** A list the page draws itself (bunq's box over a native one it hides; one the AI named): written by pressing its box and the option. */
  drawn?: true;
  /** The AI named it (backlog 5): this reader had not read it. */
  found?: true;
  /** By it stands text that gives orders to an AI. */
  aimed?: true;
};
/**
 * A question the AI named and this reader had not read (backlog 5), kept by the extension from read to read: its elements in the order of its
 * choices. Its label must still stand by them, and the reader takes everything else from the page. `signs`: how its elements are told once the page has drawn them anew.
 */
export type Found = { els: Element[]; kind: FieldKind; label: string; required: boolean; options: string[]; drawn?: true; aimed?: true; signs?: string[]; /** All the page says of it, as first read: another text there is another question. */ says?: string; /** What a person presses for a file box the page hides: the AI named that. */ at?: Element };
/** The form as numbered lines for the AI, and the element of each number (1 is the first). */
export type Outline = { text: string; els: Element[] };
/** A question the form shows that no field was read for (backlog 5). `kind` is what stands there, for the log: no word of the page. */
export type Gap = { id: string /* data-jh-g value */; label: string; required: boolean; kind: 'list' | 'choice' | 'text' | 'file' | 'buttons' };
/** A field whose name, id, autocomplete or label looks secret: never recorded from a body, never sent to the AI or guessed. */
// Letter-bounded where a word is short or common ("pin" in opinion, "code" in zip code, "tax" in tax status).
const SECRET =
  /captcha|password|passwd|personnummer|geburtsdatum|date de naissance|fecha de nacimiento|codice fiscale|sozialversicherungsnummer|num[eé]ro de s[eé]curit[eé] sociale|(?<![a-z])(?:birth|passport|secret(?!ar)|maiden|aadhaa?r|medicare|routing|iban|swift[- _]?(?:code|bic|number|no)|cvv|cvc)|(?<![a-z])(?:pwd?|dni|nie|nif|passcode|otp|one[- _]?time|(?:verification|security|access|auth|sms|sort)[- _]?code|security[- _]?question|token|[cx]srf|pin|ssn|social[- _]?(?:security|insurance)|national[- _]?(?:id|insurance)|ni[- _]?(?:number|no)|tax[- _]?(?:id|number|file[- _]?number|identification)|tax[- _]?payer[- _]?(?:id|number)|tfn|steuer[- _]?id|cpf|pesel|bsn|government[- _]?id|id[- _]?(?:number|no)|alien[- _]?reg(?:istration)?|a[-_]number|(?:visa|work[- _]?permit|health[- _]?insurance|medical[- _]?aid)[- _]?(?:number|no)|security[- _]?answer|sin(?!-)|tin|card[- _]?expir(?:y|ation)|expir(?:y|ation)[- _]?date[- _]?of[- _]?(?:the[- _]?)?card|bday|dob|driver(?:['’]?s)?[- _]?licen[cs]e|licen[cs]e[- _]?(?:number|no)|(?:bank[- _]?)?account[- _]?(?:number|no)|bank[- _]?account|bic|(?:credit|debit)[- _]?card|card[- _]?(?:number|no)|pan(?!-)|nric|nhs(?:[- _]?(?:number|no))?|personal[- _]?(?:id|number|identity))(?![a-z])/i;
export const isSecret = (f: Pick<Field, 'name' | 'attrs' | 'label'>): boolean => SECRET.test(`${f.name} ${f.attrs} ${f.label}`);
export type Control = { id: string /* data-jh-c value */; text: string; names: string[] /* every name it has: visible text, aria-label, value; or its text */ };
export type PageRead = {
  url: string;
  doc: string /* per-document token */;
  formSeen: boolean;
  fields: Field[];
  forward: Control | null;
  apply: Control[];
  wall: 'password' | 'captcha' | 'code' | null;
  phrases: number;
  stepOf: { n: number; m: number } | null;
  text: string /* body innerText, first 4000 chars */;
  /** No application fields, but a visible 300x200 iframe (not a CAPTCHA) or an open shadow root with 2+ visible inputs. */
  embedded: boolean;
  /** Labels of required custom controls (a radiogroup, a Yes/No button pair) the agent cannot read: reviewed whatever the policy. */
  unread: string[];
  /** Greenhouse's upload groups that hold a chip and no input (the file went up: the input is gone): their label and the file's name. Never unread. */
  chips: { label: string; name: string }[];
  /** What the form asks and `fields` does not hold. Empty with no form. */
  gaps: Gap[];
  /** An `Outline` when asked for. null: there is nothing here that looks like an application. */
  outline?: unknown;
};

/** Tested after trimming non-letters at both ends. */
const APPLY_TEXT =
  /^(apply|apply now|apply for this job|easy apply|start (your )?application)\b/i;
/** Not an Apply control whatever it starts with: a sign-in method, a filter or a coupon. */
const APPLY_NOT = /^apply\s+(with|using|via)\b|^apply\s+filters?\b|^apply\s+(coupon|code|promo)/i;
/** An exact Apply ranks before "Easy Apply" and the rest. */
const APPLY_EXACT = /^(apply|apply now|apply for this job)$/i;
const FORWARD_TEXT =
  /\b(next|continue|review|submit|send|apply|finish)\b/i;
export const CONFIRMATION =
  /application (was |has been )?(received|submitted)|thank(s| you) for (applying|your application)|we('ve| have) received your application/gi;
const STEP_OF = /\b(?:step|page)\s+(\d+)\s+of\s+(\d+)\b/i;
/** A required mark ("*", "✱", "(required)") at the end of a label, with the space before it. A match starts only where the run of
 * marks does (the lookbehind), so a long run that is not at the end is read once. */
// "* Required" too (Teamtailor: the word in an element of its own after the star); the word alone may be the question's own.
export const REQUIRED_MARK = /(?<![\s*✱]|\(required\))(?:\s*(?:[*✱]|\(required\)))+(?:(?<=[*✱])\s*required)?\s*$/i;

export type Known = {
  /** Hosts whose upload chip is a file's value (default: Greenhouse's two; a spec points it at its fixture). */
  chipHosts?: string[];
  formKnown: boolean;
  written: Record<string, string>;
  nextId: number;
  /** An `InPage`, from `quietScan` alone: it holds elements, which no other caller can pass into the page. */
  inPage?: unknown;
};
/** What only a caller in the page itself can give (backlog 5). */
export type InPage = {
  /** The questions the AI named, in this document. Their `els` follow the page. */
  found?: Found[];
  /** Fields the AI says the page marks as required. */
  raised?: WeakSet<Element>;
  /** Write the outline too: of the form, or of the block `at`. */
  outline?: { at?: Element };
};
type Re = { s: string; f: string };
const re = (r: RegExp): Re => ({ s: r.source, f: r.flags });

/** What "shown" means for an element: the one rule the page read and the review watch both use. */
export const SHOWN = { checkVisibilityCSS: true, visibilityProperty: true };

export const GREENHOUSE_HOSTS = ['job-boards.greenhouse.io', 'boards.greenhouse.io'];
export const scanArgs = (known: Known, probe?: Probe) => ({
  ...known,
  chipHosts: known.chipHosts ?? GREENHOUSE_HOSTS,
  shown: SHOWN,
  res: [re(APPLY_TEXT), re(FORWARD_TEXT), re(CONFIRMATION), re(STEP_OF), re(APPLY_NOT), re(APPLY_EXACT), re(REQUIRED_MARK)],
  probe,
});

/** Which pair to probe: the one under its input's name, else the one stamped with its id. `rs`: the react-select box stamped `id` instead.
 * `wall`: neither, but whether the page is a sign-in wall; with `press`, whether that click or Enter would send the form. */
export type Probe = { name: string | null; id: string; rs?: true; wall?: true; press?: { x: number; y: number } | 'enter' };

/** Runs in the page: self-contained, no closures over module scope. */
export function scan(
  a: Known & { chipHosts: string[]; res: Re[]; shown: typeof SHOWN; probe?: Probe },
): Omit<PageRead, 'url'> & { nextId: number } {
  const [APPLY, FORWARD, CONFIRM, STEP, NOT_APPLY, EXACT_APPLY, MARK] = a.res.map(
    (r) => new RegExp(r.s, r.f),
  );
  let nextId = a.nextId;
  const given = (a.inPage ?? {}) as InPage;
  /** Text read off the page: no control or bidi-override characters (a newline and a tab stay). */
  const strip = (t: string) => t.replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, '');
  // Collapsed again after the strip: a mark between two spaces leaves two, and a text normed twice must read the same.
  const norm = (t: string | null | undefined) => strip((t ?? '').replace(/\s+/g, ' ')).replace(/\s+/g, ' ').trim();
  const NOT_TEXT = 'select, option, textarea, script, style, noscript';
  const CAPTCHA = /recaptcha|hcaptcha|turnstile|captcha/i;
  const cssShown = (el: Element) => el.checkVisibility(a.shown as CheckVisibilityOptions);

  /** Text nodes under `root` in order: none inside select/option/textarea, none the page hides. */
  const textOf = (root: Node, upTo?: Node, skipIn: Element[] = []) => {
    const out: string[] = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (
        upTo &&
        !(n.compareDocumentPosition(upTo) & Node.DOCUMENT_POSITION_FOLLOWING)
      )
        break;
      const p = n.parentElement;
      if (
        !p ||
        p.closest(NOT_TEXT) ||
        !cssShown(p) ||
        skipIn.some((s) => s.contains(n))
      )
        continue;
      const t = norm(n.textContent);
      if (t) out.push(t);
    }
    return out;
  };
  const joined = (root: Node) => textOf(root).join(' ');
  /** The text of the elements an aria-labelledby names (its ids), '' for none. */
  const labelledBy = (el: Element) =>
    norm(
      (el.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .map((n) => (n ? joined(n) : ''))
        .join(' '),
    );
  /** A required marker on its own ("*", "✱", "required", "(required)") is no text a label can be. */
  const MARKER = /^(?:[*✱]+|[*✱]? ?\(?required\)?)$/i;
  /** What tells the reader of a form about the marks ("Required fields are marked with *") asks nothing. */
  const ABOUT_MARKS = /^[^?]*(?:\b(?:marked|indicated|denoted)\b|\bwith (?:an? |the )?(?:[*✱]|asterisk|star)|(?:[*✱]|\basterisk)\W*(?:=|indicates?|denotes?|means|marks)\b)[^?]*$/i;
  const REQUIRED_FIELDS = /^\W*(?:required|mandatory) (?:fields?|questions?)\W*$/i;
  /** The nearest text before `el` inside `box`, marker-only text skipped. */
  const before = (box: Element | null, el: Node, skipIn: Element[] = []) =>
    box ? (textOf(box, el, skipIn).filter((t) => !MARKER.test(t)).pop() ?? '') : '';

  /** The box after scrolling `el` into view, and whether it misses the viewport. */
  const place = (el: Element) => {
    // 'instant': a page's CSS scroll-behavior: smooth would leave the box below read before the scroll lands.
    // The wall look never scrolls: a scroll event closes menus on some pages.
    if (!a.probe?.wall) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const b = el.getBoundingClientRect();
    // Unscrolled, a box is off only past the left or top edge of everything it scrolls in, or, fixed (a closed drawer),
    // outside the window.
    // ponytail: a box clipped, or right of or below a scroller, reads as shown; an IntersectionObserver would tell.
    if (a.probe?.wall) {
      let [x, y] = [b.right, b.bottom];
      for (let e: Element | null = el; e; e = e.parentElement) {
        if (getComputedStyle(e).position === 'fixed') {
          const f = e.getBoundingClientRect();
          return { b, off: x <= 0 || y <= 0 || f.left >= innerWidth || f.top >= innerHeight };
        }
        // The page's own scroll is its root element's (the body's in quirks mode).
        x += e.parentElement?.scrollLeft ?? 0;
        y += e.parentElement?.scrollTop ?? 0;
      }
      return { b, off: x <= 0 || y <= 0 };
    }
    const off =
      b.right <= 0 ||
      b.bottom <= 0 ||
      b.left >= innerWidth ||
      b.top >= innerHeight;
    return { b, off };
  };
  const visible = (el: Element) => {
    if (!cssShown(el)) return false;
    const { b, off } = place(el);
    if (b.width <= 4 || b.height <= 4 || off) return false;
    let o = 1;
    for (let e: Element | null = el; e; e = e.parentElement)
      o *= Number(getComputedStyle(e).opacity);
    return o > 0.1;
  };
  const enabled = (el: Element) => !el.matches(':disabled');

  type Input = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  /** A field's element: an input, or one button of a `buttons` pair. */
  type Own = Input | HTMLButtonElement;
  const KIND: Record<string, FieldKind> = {
    text: 'text',
    search: 'text',
    email: 'email',
    tel: 'tel',
    url: 'url',
    number: 'number',
    date: 'date',
    radio: 'radio',
    checkbox: 'checkbox',
    file: 'file',
  };
  /** A react-select box (keyed on react-select's own live region, a child of its container): that container, within 6 ancestors. */
  // ponytail: keyed on react-select v5's live-region id (v3/v4 have none and read as before). Upgrade path: another key per
  // version or library once a live page needs it.
  const rsBox = (el: Element) => {
    let p = el.parentElement;
    for (let i = 0; p && i < 6; i++, p = p.parentElement)
      if ([...p.children].some((c) => c.id.startsWith('react-select-') && c.id.endsWith('-live-region'))) return p;
    return null;
  };
  /** What a react-select box shows (its input is left ''): the text of each child of its value container, its placeholder
   *  (react-select's own id) and empty ones skipped. A child of another shape counts as a value, so a box is never read empty
   *  while it shows something. */
  const rsValues = (el: Element, box: Element) => {
    const live = [...box.children].find((c) => c.id.startsWith('react-select-') && c.id.endsWith('-live-region'));
    const ph = live ? live.id.replace(/-live-region$/, '-placeholder') : null;
    return [...(el.parentElement?.parentElement?.children ?? [])].filter((c) => c.id !== ph).map(joined).filter(Boolean);
  };
  /** A react-select box's options, as the page's helper (rs-helper.ts) reads them off its props: the LAST reply, kept only
   *  as an array of strings. No reply (no helper, no react-select behind the box) or any other shape gives []. The ask
   *  crosses worlds: Fill the form reads from its content script, Apply for me from page.evaluate. */
  const rsOptions = (el: Element): string[] => {
    let got: unknown;
    const on = (e: Event) => (got = (e as CustomEvent).detail);
    el.addEventListener('jh-rs-said', on);
    try {
      el.dispatchEvent(new CustomEvent('jh-rs-ask', { detail: JSON.stringify({ op: 'list' }), composed: true }));
    } finally {
      el.removeEventListener('jh-rs-said', on);
    }
    let v: unknown;
    try {
      v = (JSON.parse(String(got)) as { options?: unknown } | null)?.options;
    } catch {
      v = undefined;
    }
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.map(norm).filter(Boolean) : [];
  };
  // ponytail: time, month, week, datetime-local, range and color inputs are not read (an unread required one stops the
  // form moving on, a waiting turn). Upgrade path: a kind per type once the fill step can set them.
  // A read-only list box (Workable's "Notice period / availability") is pressed, not typed in: no kind of its own, so the
  // gap walker asks it as a list and the AI reading fills it by opening and pressing. All of it is needed;
  // Ashby's and react-select's boxes are not read-only and still read as combobox (backlog 301). One that holds a
  // choice is read with it, as any field is: it is kept, and told with what was sent.
  const kindOf = (el: Input): FieldKind | null =>
    el instanceof HTMLTextAreaElement
      ? 'textarea'
      : el instanceof HTMLSelectElement
        ? 'select'
        : el instanceof HTMLInputElement && el.readOnly && el.value === '' && el.matches('[role=combobox][aria-haspopup=listbox]')
          ? null
          : (el.type === 'text' || el.type === 'search') && el.matches('[role=combobox][aria-autocomplete=list]') && (el.matches('[data-field-path] *') || rsBox(el) !== null)
            ? 'combobox'
            : (KIND[el.type] ?? null);

  /** The field's own names, in order: label, aria-labelledby, aria-label; '' for none. Nearby text, title and placeholder come after. */
  const named = (el: Own) => {
    const ls = [...(el.labels ?? [])];
    for (const l of [
      ls.find((x) => x.htmlFor !== '' && x.htmlFor === el.id),
      ls.find((x) => x.contains(el)),
    ]) {
      const t = l ? joined(l) : '';
      if (t) return t;
    }
    // A list drawn by the page may have its name on the box alone (Radix).
    const box = drawnBox(el) as HTMLButtonElement | null;
    return labelledBy(el) || norm(el.getAttribute('aria-label')) || (box ? [...(box.labels ?? [])].map(joined).join(' ') || labelledBy(box) || norm(box.getAttribute('aria-label')) : '');
  };
  /** What the page says only in attributes: title, then placeholder (a placeholder never wins over nearby text). */
  const attrLabel = (el: Own) => norm(el.getAttribute('title')) || norm(el.getAttribute('placeholder'));
  const labelOf = (el: Input) => named(el) || before(el.parentElement, el) || attrLabel(el);
  const checkable = (el: Input): el is HTMLInputElement =>
    el instanceof HTMLInputElement &&
    (el.type === 'radio' || el.type === 'checkbox');
  // A radio, checkbox or file input styled away (Ashby's 1 px resume input) is shown through a visible label of its own; an
  // unlabeled hidden file input (Ashby's "Autofill from resume") is not a field. A Lever question's file input (opacity 0, laid
  // under the visible link of its own) is shown when that link is.
  const LEVER_Q = 'form#application-form .application-question';
  const isFile = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'file';
  /** Greenhouse's upload: a file input (labelled only "Attach", visually hidden) in a labelled group holding no other file input. */
  const fileGroup = (el: Element) => {
    const g = isFile(el) ? el.closest('[role=group][aria-labelledby]') : null;
    return g && g.querySelectorAll('input[type=file]').length === 1 ? g : null;
  };
  // A react-select's input is a few px wide when empty: shown when CSS shows it and its box is visible.
  const rsShown = (el: Input) => {
    const box = kindOf(el) === 'combobox' ? rsBox(el) : null;
    return box !== null && cssShown(el) && visible(box);
  };
  /** A radio or checkbox drawn as the element its aria-labelledby names (Recruitee's consent box: the input is 1 px). None
   *  where others of its name carry the same one: that is their question, and no option's words. */
  const drawnLabels = (el: Input) => {
    const ids = checkable(el) && !el.labels?.length ? el.getAttribute('aria-labelledby') : null;
    if (!ids || [...document.querySelectorAll<HTMLInputElement>(`input[type=${el.type}]`)].some((o) => o !== el && o.name === el.name && o.form === el.form && o.getAttribute('aria-labelledby') === ids)) return [];
    return ids.split(/\s+/).flatMap((id) => (id && document.getElementById(id)) || []);
  };
  /** The box a page draws for a native list it hides (bunq): the one combobox beside the one select, within 3 ancestors. A
   *  button with no type would send the form, so it is never one. Nor is a list with nothing to choose (BambooHR fills its
   *  own as it opens): that question stays a gap. */
  // ponytail: keyed on role=combobox beside a select with its choices in it. Upgrade path: backlog 5's AI reading.
  const drawnBox = (el: Element): Element | null => {
    if (!(el instanceof HTMLSelectElement) || el.multiple || !el.matches('[aria-hidden=true], [tabindex="-1"]') || visible(el) || ![...el.options].some((o) => o.value !== '' && norm(o.text))) return null;
    for (let p = parentOf(el), i = 0; p && i < 3; p = parentOf(p), i++) {
      const boxes = p.querySelectorAll('[role=combobox]');
      if (p.querySelectorAll('select, input:not([type=hidden]), textarea').length > 1 || boxes.length > 1) return null;
      if (boxes.length) return boxes[0].matches(':not(input, button, a), button[type=button]') && visible(boxes[0]) ? boxes[0] : null;
    }
    return null;
  };
  const shownField = (el: Input) =>
    visible(el) ||
    (drawnLabels(el).some(visible) && cssShown(el) && !place(el).off) ||
    drawnBox(el) !== null ||
    ((checkable(el) || isFile(el)) && [...(el.labels ?? [])].some(visible)) ||
    (isFile(el) && el.closest(LEVER_Q) !== null && el.parentElement !== null && visible(el.parentElement)) ||
    rsShown(el) ||
    (fileGroup(el) !== null && visible(fileGroup(el) as Element));
  // A field an ancestor cuts away is no question (backlog 294): bunq's "Website" trap is a text input in a wrapper of
  // 1 px by 1 px that clips, while the input's own box is 185x21, so `visible` reads it as shown. An ancestor cuts one
  // away only when its own box is at most 4 px in BOTH width and height and it clips, the screen-reader-only idiom (a
  // 1 px box, overflow hidden, clip). A radio, checkbox, file or react-select box is shown through a label or a group of
  // its own, so it is never cut here.
  // ponytail: a wrapper small and clipping that lays the field beside itself (a 1 px scroller) reads as cut. Upgrade
  // path: hit-test the field's own box, which is what the writer's `seen` does.
  const CUT = 4;
  // A form answers `parentElement` with the field of that name, so the walk takes the node's own parent when the getter
  // answers with something else: a control named `parentElement` must not stand in a field's chain.
  const parentOf = (el: Element): Element | null => {
    const p = el.parentNode;
    return p instanceof Element && el.parentElement !== p ? p : el.parentElement;
  };
  const cutAway = (el: Element) => {
    for (let p = parentOf(el); p; p = parentOf(p)) {
      const b = p.getBoundingClientRect();
      if (b.width > CUT || b.height > CUT) continue;
      const s = getComputedStyle(p);
      if (
        ((s.overflowX === 'hidden' || s.overflowX === 'clip') &&
          (s.overflowY === 'hidden' || s.overflowY === 'clip')) ||
        s.clip !== 'auto' ||
        s.clipPath !== 'none'
      )
        return true;
    }
    return false;
  };
  /** A text-like field or a select an ancestor cuts away: not listed, not counted, not written. */
  const CUTTABLE = new Set<FieldKind>(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select']);
  const trap = (el: Input, kind: FieldKind | null = kindOf(el)) =>
    kind !== null && CUTTABLE.has(kind) && cutAway(el);
  /** `alone`: a checkbox that is no group's, so the words drawn beside it can be no other option's. */
  const optionOf = (el: HTMLInputElement, alone = false) => {
    const next = el.nextSibling;
    return (
      (el.labels?.[0] && joined(el.labels[0])) ||
      (next?.nodeType === Node.TEXT_NODE ? norm(next.textContent) : '') ||
      drawnLabels(el).map(joined).join(' ').trim() ||
      // The text in the element right after it (Breezy's and Manatal's consent): its value says nothing to a person.
      (alone && el.nextElementSibling?.matches('span, label') && !(el.nextElementSibling as HTMLLabelElement).control ? joined(el.nextElementSibling) : '') ||
      el.value
    );
  };

  // One unit per field; radios and checkboxes grouped by (form, name), except an Ashby checkbox inside its question's own fieldset (grouped by that fieldset).
  type Unit = {
    els: Own[];
    kind: FieldKind;
    /** A `buttons` unit's hidden input: read for its name and required flag, never stamped. */
    input?: HTMLInputElement;
    label: string;
    form: HTMLFormElement | null;
    /** In Ashby's question: a field's own label, its legend or its title carries a shown CSS star, or its title a text one. */
    marked?: boolean;
    /** In Ashby's question, the field's own text as main read it when the title replaced it (a group's question text, a
     *  text field's title or placeholder): its voluntary words, and a group's personal-detail text. */
    plain?: string;
    /** Grouped by its own fieldset: each option is an input of its own name. */
    byFieldset?: boolean;
  };
  // Ashby draws its required star as CSS content on a label's ::after, which no text read sees. It counts only when it
  // can be seen: shown, not see-through, not zero-sized, not clipped or moved off the page.
  // ponytail: a left or top past minus the viewport covers the -9999px idiom; a large negative right or bottom, or a
  // star covered by another element, is not detected.
  // Upgrade path: hit-test a real element given the ::after's computed style.
  const cssMarked = (l: Element | null) => {
    if (!l || !cssShown(l)) return false;
    const s = getComputedStyle(l, '::after');
    const far = Math.max(innerWidth, innerHeight);
    return (
      s.display !== 'none' &&
      s.visibility === 'visible' &&
      Number(s.opacity) > 0 &&
      !/^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(s.color) &&
      parseFloat(s.fontSize) > 0 &&
      s.clipPath === 'none' &&
      s.clip === 'auto' &&
      // A placed star resolves its offsets to page positions (a large top far down a long form), so only a large
      // negative left or top moves it off the page.
      [s.left, s.top].every((v) => !(parseFloat(v) <= -far)) &&
      MARK.test(s.content.replace(/^(["'])(.*)\1$/, '$2'))
    );
  };
  // Every rule below that main lacks (Ashby's title, the CSS star, the consent join) applies only inside Ashby's
  // per-question container; everywhere else the reader computes what main does.
  const inAshby = (u: Unit) => u.els[0].closest('[data-field-path]') !== null;
  // Ashby's Yes/No pair, inside its question container only: an input it hides (hidden or tabindex=-1) whose box (its
  // parent, else the element before it) holds 2-4 shown buttons that each say whether they are pressed, and no other
  // control. A toolbar's pressed buttons have no such input.
  const PAIR_OTHER =
    'input, select, textarea, button, a[href], [role=button], [role=combobox], [contenteditable]';
  const pairOf = (el: HTMLInputElement): HTMLButtonElement[] | null => {
    if (
      !el.closest('[data-field-path]') ||
      !(el.type === 'hidden' || el.getAttribute('tabindex')?.trim() === '-1')
    )
      return null;
    for (const box of [el.parentElement, el.previousElementSibling]) {
      const bs = box ? [...box.querySelectorAll('button')] : [];
      if (
        box &&
        bs.length >= 2 &&
        bs.length <= 4 &&
        bs.every((b) => b.hasAttribute('aria-pressed') && cssShown(b)) &&
        [...box.querySelectorAll(PAIR_OTHER)].every(
          (e) => e === el || bs.includes(e as HTMLButtonElement),
        )
      )
        return bs;
    }
    return null;
  };
  const pairIn = (el: Element) =>
    el instanceof HTMLInputElement && !shownField(el) && enabled(el) ? pairOf(el) : null;
  if (a.probe?.rs) {
    const el = [...document.querySelectorAll('[data-jh-f]')].find((e) => e.getAttribute('data-jh-f') === a.probe?.id);
    const box = el ? rsBox(el) : null;
    return { shows: el && box ? rsValues(el, box) : [] } as never;
  }
  if (a.probe && !a.probe.wall) {
    const { name, id } = a.probe;
    let bs: Element[] = [];
    if (name === null) bs = [...document.querySelectorAll('[data-jh-f]')].filter((e) => e.getAttribute('data-jh-f') === id);
    else {
      // The reader's rule scrolls each input into view to place it; the user is reading review, so every box it may have
      // scrolled goes back where it was within this same task (no frame is painted in between), and the decision stays the reader's.
      const ins = [...document.querySelectorAll('[data-field-path] input')].filter((e) => e.getAttribute('name') === name);
      const boxes = [document.scrollingElement, ...ins.flatMap((e) => { const up: Element[] = []; for (let p = e.parentElement; p; p = p.parentElement) up.push(p); return up; })];
      const at = [...new Set(boxes)].filter((b) => b !== null).map((b) => [b, b.scrollLeft, b.scrollTop] as const);
      const ps = ins.map(pairIn).filter((p) => p !== null);
      // Unconditional: on a smooth-scrolling page the scroll has only started, and an instant scroll cancels it.
      for (const [b, l, t] of at) b.scrollTo({ left: l, top: t, behavior: 'instant' });
      if (ps.length === 1) bs = ps[0];
    }
    return { pressed: bs.map((b) => b.getAttribute('aria-pressed') === 'true') } as never;
  }
  const units: Unit[] = [];
  const groups = new Map<string | Element, Unit>();
  for (const el of document.querySelectorAll<Input>(
    'input, textarea, select',
  )) {
    const pair = pairIn(el);
    if (pair) {
      units.push({ els: pair, kind: 'buttons', input: el as HTMLInputElement, label: '', form: el.form });
      continue;
    }
    const kind = kindOf(el);
    if (!kind || !enabled(el) || !shownField(el) || trap(el, kind)) continue;
    // Ashby names each checkbox of a group by its option text: one inside its question's own fieldset is grouped by that
    // fieldset (the element itself, so no name string can collide), else by name as everywhere.
    const ashbyQ = kind === 'checkbox' ? el.closest('[data-field-path]') : null;
    const fs = ashbyQ && el.closest('fieldset');
    // Checkbox only: Lever's radio questions share one name already. Lever's checkboxes of one question (the nameless "Custom" among them) are grouped by the question's own element.
    const leverQ = kind === 'checkbox' && !ashbyQ ? el.closest(LEVER_Q) : null;
    const byFs = fs && ashbyQ?.contains(fs) ? fs : null;
    const key = byFs ?? leverQ ?? (checkable(el) && el.name ? `${kind}\n${el.name}` : null);
    const g = key ? groups.get(key) : undefined;
    if (g && g.form === el.form) {
      g.els.push(el);
      continue;
    }
    const u: Unit = { els: [el], kind, label: '', form: el.form, ...(byFs ? { byFieldset: true } : {}) };
    units.push(u);
    if (key) groups.set(key, u);
  }
  const all = units.flatMap((u) => u.els);
  // Ashby's question title (a label whose `for=` names no element, only its own [data-field-path] container) names the
  // field it sits over, found by walking up from the field until an ancestor holds a label before it; any other control
  // on the way means the label may be that control's, and any other label is no title, so there is none.
  const STOP =
    'input:not([type=hidden]), select, textarea, button, [role=combobox], [aria-required]';
  const questionLabel = (el: Element, own: Element[]) => {
    for (let a = el.parentElement; a; a = a.parentElement) {
      if ([...a.querySelectorAll(STOP)].some((s) => !own.includes(s)))
        return null;
      const ls = [...a.querySelectorAll('label')].filter(
        (l) =>
          l.control === null &&
          l.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      if (!ls.length) continue;
      const l = ls[ls.length - 1];
      return l.htmlFor !== '' &&
        document.getElementById(l.htmlFor) === null &&
        l.closest('[data-field-path]')?.getAttribute('data-field-path') ===
          l.htmlFor &&
        l.closest('[data-field-path]') === el.closest('[data-field-path]')
        ? l
        : null;
    }
    return null;
  };
  // A typeahead's popup toggle (Ashby: <div><input role=combobox><button>) is the field's own, not another control.
  // A pair's input is its own too (the walk would stop at it).
  const ownOf = (u: Unit): Element[] =>
    u.input
      ? [...u.els, u.input]
      : u.els[0].matches('input[role=combobox]')
        ? [
            ...u.els,
            ...(u.els[0].parentElement?.querySelectorAll(':scope > button') ??
              []),
          ]
        : u.els;
  /** The unit's Ashby title's text, '' for none or outside Ashby; a CSS or text star on it marks the unit required. */
  const orphanOf = (u: Unit) => {
    const l = inAshby(u) ? questionLabel(u.els[0], ownOf(u)) : null;
    const t = l ? joined(l) : '';
    u.marked ||= cssMarked(l) || MARK.test(t);
    return t.replace(MARK, '');
  };
  for (const u of units) {
    const [first] = u.els;
    if (!(u.kind === 'radio' || u.kind === 'checkbox' || u.kind === 'buttons')) {
      // An option's label is no question's: only a text field's own label marks it.
      u.marked = inAshby(u) && [...(first.labels ?? [])].some(cssMarked);
      const fg = fileGroup(first);
      u.label = (fg && labelledBy(fg)) || named(first);
      continue;
    }
    // The question: the fieldset's legend when the fieldset holds only this group, else the group's labelling text.
    const fs = first.closest('fieldset');
    const legend =
      fs && (!inAshby(u) || first.closest('[data-field-path]')?.contains(fs)) && all.every((e) => !fs.contains(e) || u.els.includes(e))
        ? fs.querySelector(':scope > legend')
        : null;
    u.marked ||= inAshby(u) && cssMarked(legend);
    const group = first.closest('[role=radiogroup], [role=group]');
    const byRg = group ? labelledBy(group) : '';
    let box = first.parentElement;
    while (box && !u.els.every((e) => box?.contains(e)))
      box = box.parentElement;
    const optionLabels = u.els.flatMap((e) => [...(e.labels ?? [])]);
    u.label =
      (legend && joined(legend)) ||
      byRg ||
      (u.els.length === 1 ? optionOf(first as HTMLInputElement, u.kind === 'checkbox') : '') ||
      before(box, first, optionLabels) ||
      (box ? before(box.parentElement, box) : '');
    // Ashby's title names the group over its own text, which stays as `plain`; a lone consent checkbox reads the title
    // and the option agreed to as one label.
    const q = legend || byRg ? '' : orphanOf(u);
    // A consent box drawn as its text, under a section's legend: both say what is agreed to. A long text stays its option's
    // alone: a label past 300 characters reads as cut.
    const agreed = !q && legend && u.els.length === 1 && drawnLabels(first as HTMLInputElement).length ? `${u.label}: ${optionOf(first as HTMLInputElement, true)}` : '';
    if (agreed && agreed.length < 300) u.label = agreed;
    if (!q) continue;
    u.plain = u.label;
    u.label =
      u.kind === 'checkbox' && u.els.length === 1
        ? `${q}${/[?:]$/.test(q) ? ' ' : ': '}${optionOf(first as HTMLInputElement, true)}`
        : q;
  }

  // A field with no name of its own takes the text before it, unless another field already has that text as its label;
  // then a text field Ashby's title over it (its own title or placeholder kept as `plain`), then its title, then its
  // placeholder.
  const taken = new Set(units.map((u) => u.plain ?? u.label));
  /** A label whose page left its `for` empty (Manatal), before the one field it shares a small box with. */
  const looseLabel = (el: Element) => {
    for (let p = parentOf(el), i = 0; p && i < 3; p = parentOf(p), i++) {
      if (all.some((e) => e !== el && p?.contains(e))) return '';
      const l = [...p.querySelectorAll('label')].find((x) => x.getAttribute('for') === '' && x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (l) return joined(l);
    }
    return '';
  };
  for (const u of units) {
    if (u.label) continue;
    const t = before(u.els[0].parentElement, u.els[0]);
    if (t && !taken.has(t)) {
      u.label = t;
      // The mark in an element of its own between the question and its field, which `before` passes over.
      u.marked ||= MARKER.test(textOf(u.els[0].parentElement as Element, u.els[0]).pop() ?? '');
      taken.add(t);
      continue;
    }
    const q = orphanOf(u);
    const own = attrLabel(u.els[0]);
    u.label = q || (inAshby(u) ? '' : looseLabel(u.els[0])) || own;
    if (q && own) u.plain = own;
  }

  // Lever's question text (.application-label, in the same .application-question) is the label of the question's first field,
  // over whatever was read before (a placeholder, an option's text, the whole wrapping label); its star marks it required.
  // A later field of the question (Pronouns' "Custom" text box) keeps its own label but carries the question text in `plain`,
  // so its attrs name the topic (voluntary, secret). Ashby's containers are not Lever's.
  // ponytail: keyed on Lever's class names; a markup rename reverts to main's reading. Upgrade path: a re-capture and a new selector.
  const leverTitled = new Set<Element>();
  for (const u of units) {
    const q = inAshby(u) ? null : u.els[0].closest(LEVER_Q);
    if (!q) continue;
    const l = q.querySelector('.application-label');
    const t = l ? joined(l) : '';
    if (!t) continue;
    if (leverTitled.has(q)) u.plain = t;
    else u.label = t;
    leverTitled.add(q);
  }

  // The application form (I13). A form whose only field is a search or email box is never it.
  const isEmail = (u: Unit) => u.kind === 'email' || /e-?mail/i.test(u.label);
  const isSearch = (u: Unit) => {
    const el = u.els[0];
    return (
      u.kind === 'text' &&
      ((el as HTMLInputElement).type === 'search' ||
        el.matches('[role=searchbox], [role=search] *') ||
        /search/i.test(
          `${u.label} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''}`,
        ))
    );
  };
  const CONTROLS =
    'button, a, [role=button], input[type=button], input[type=submit]';
  /** What the control says: its visible text, else aria-label, else an input's value, else Chrome's "Submit" for a submit. */
  const textOfControl = (el: Element) =>
    (el instanceof HTMLInputElement ? '' : joined(el)) ||
    norm(el.getAttribute('aria-label')) ||
    (el instanceof HTMLInputElement ? norm(el.value) : '') ||
    (isSubmit(el) ? 'Submit' : '');
  /** Every name the control has: visible text, aria-label, aria-labelledby text, title, an input's value (none: its text, so a blank submit is "Submit"). */
  const namesOfControl = (el: Element) => {
    const labelledBy = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((id) => norm(document.getElementById(id)?.textContent)).filter(Boolean).join(' ');
    const all = [el instanceof HTMLInputElement ? '' : joined(el), norm(el.getAttribute('aria-label')), labelledBy, norm(el.getAttribute('title')), el instanceof HTMLInputElement ? norm(el.value) : ''].filter(Boolean);
    return all.length ? all : [textOfControl(el)];
  };
  const usable = (el: Element) => enabled(el) && visible(el);
  const trimmed = (el: Element) => textOfControl(el).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  const isApply = (el: Element) => {
    const t = trimmed(el);
    return APPLY.test(t) && !NOT_APPLY.test(t) && usable(el);
  };
  /** Controls that may move a page-scoped read forward: never a link (nav "Apply"). */
  const BUTTONS =
    'button, [role=button], input[type=button], input[type=submit]';
  const isSubmit = (el: Element) =>
    (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) &&
    el.type === 'submit';
  /** Some usable control of `els` has a forward word for its text ("apply" not counted with `ignoreApply`), or with `submit` is a submit control. */
  const forwardIn = (els: Iterable<Element>, o: { ignoreApply?: boolean; submit?: boolean } = {}) =>
    [...els].some(
      (el) =>
        usable(el) &&
        ((o.submit === true && isSubmit(el)) || FORWARD.test(o.ignoreApply ? textOfControl(el).replace(/\bapply\b/gi, '') : textOfControl(el))),
    );
  const goesForward = (f: HTMLFormElement, submit = false) => forwardIn(f.querySelectorAll(CONTROLS), { submit });

  const excluded = new Set<HTMLFormElement>();
  // Counted over every readable field, shown or not, so hidden voluntary fields keep an Email-only page a form. A
  // honeypot is not counted: an input inside aria-hidden, one an ancestor cuts away (backlog 294), or one not shown
  // that is tabindex=-1 or off-screen. A shown input is never one for its tabindex alone, whatever it is.
  const honeypot = (el: Input) =>
    el.closest('[aria-hidden=true]') !== null ||
    (!shownField(el) &&
      (el.getAttribute('tabindex')?.trim() === '-1' ||
        (cssShown(el) && place(el).off))) ||
    trap(el);
  for (const form of document.forms) {
    const els = [
      ...form.querySelectorAll<Input>('input, textarea, select'),
    ].flatMap((el) => {
      if (honeypot(el)) return [];
      const kind = kindOf(el);
      return kind ? [{ els: [el], kind, label: labelOf(el), form }] : [];
    });
    // A lone select with no submit or forward-word control is a picker (language), never the application form.
    const picker = els[0]?.kind === 'select' && !goesForward(form, true);
    if (els.length === 1 && (isSearch(els[0]) || isEmail(els[0]) || picker))
      excluded.add(form);
  }
  // A role=search form is always a search; a GET form is one unless spared.
  // A GET form is spared when it looks like an application a script submits (Greenhouse): a file input and two required
  // questions (a thank-you page's search or talent form has not both). ponytail: a GET application under that bar still reads 0 fields warm; upgrade path: a stronger shape rule.
  const isGet = (f: HTMLFormElement) => f.getAttribute('method')?.trim().toLowerCase() === 'get';
  // Required QUESTIONS, not elements: hidden inputs are skipped, a radio or checkbox group counts once by name, and an
  // aria-required wrapper counts only when it holds no counted control. aria-hidden helpers (Greenhouse's requiredInput) are skipped;
  // unnamed radios and checkboxes count once per fieldset.
  const REQ = '[required], [aria-required=true i]';
  const requiredQuestions = (f: HTMLFormElement) => {
    const ctl = [...f.querySelectorAll<HTMLInputElement>('input, select, textarea')].filter((e) => e.matches(REQ) && e.type !== 'hidden' && !e.closest('[aria-hidden=true]'));
    const keys = new Set(ctl.map((e) => ((e.type === 'radio' || e.type === 'checkbox') ? (e.name ? `${e.type}:${e.name}` : e.closest('fieldset') ?? e) : e)));
    const wrappers = [...f.querySelectorAll(REQ)].filter((e) => !e.matches('input, select, textarea') && !ctl.some((c) => e.contains(c)));
    return keys.size + wrappers.length;
  };
  const spared = (f: HTMLFormElement) => f.querySelector('input[type=file]') !== null && requiredQuestions(f) >= 2;
  const dropped = (f: HTMLFormElement) =>
    excluded.has(f) || f.matches('[role=search]') || (isGet(f) && !spared(f));
  // 'page': whatever is outside every form, for loose fields or a page with no form left to be the application form.
  let scope: HTMLFormElement | 'page' | null = null;
  const inScope = (el: Element) =>
    scope === 'page'
      ? !el.closest('form')
      : scope !== null && scope.contains(el);
  // A job-alert form often sits above the application, so the box with an upload wins: 2 a resume, 1 another file, 0 none.
  const uploadRank = (el: HTMLInputElement) => {
    const g = fileGroup(el);
    return /r[ée]sum[ée]|(?<![a-z])cv(?![a-z])/i.test(`${el.name} ${el.id} ${(g && labelledBy(g)) || labelOf(el)}`) ? 2 : 1;
  };
  /** `now`, or the higher rank `on` had before (many sites remove the input after an upload); the wall look writes none. */
  const keptRank = (on: Element, ...now: number[]) => {
    const p = on as unknown as { __jhRank?: number };
    const rank = Math.max(p.__jhRank ?? 0, ...now);
    if (rank && !a.probe?.wall) p.__jhRank = rank;
    return rank;
  };
  /** The highest-ranked of `forms` (the first of a tie); with every form at 0, the fields outside every form that have an email,
   *  a name field and a rank; else null. The first of `forms` wins whatever the ranks once its own button has said application,
   *  apply or a step of one. */
  const withUpload = (forms: HTMLFormElement[]) => {
    let best: HTMLFormElement | 'page' | null = null;
    let top = 0;
    const offer = (box: HTMLFormElement | 'page', rank: number) => {
      if (rank > top) [best, top] = [box, rank];
    };
    // The DOM's inputs, hidden ones too (a page hides it once a file is attached); Greenhouse's chip stands for a removed one.
    // One querySelectorAll: a control named `querySelector` hides that method of its form.
    for (const f of forms)
      offer(f, keptRank(f, ...[...f.querySelectorAll('.file-upload__filename, input[type=file]')].map((e) => (isFile(e) ? uploadRank(e) : 2))));
    // Read fields only: a chat widget leaves hidden file inputs on a page.
    const loose = units.filter((u) => !u.els[0].closest('form'));
    const email = loose.find(isEmail)?.els[0];
    if (!top && email && loose.some((u) => u.kind === 'text' && /\bname\b/i.test(u.label))) offer('page', keptRank(email, ...loose.filter((u) => u.kind === 'file').map((u) => uploadRank(u.els[0] as HTMLInputElement))));
    // Asked after every rank is read and kept. A button disabled until the form is valid or while it sends still counts, and
    // the form stays kept when the text changes ("Submitting...", a last step's "Submit").
    // ponytail: English words. Upgrade path: another word once a live form needs it.
    const step = (el: Element) => visible(el) && /\b(?:apply|application|next|continue|review)\b/i.test(textOfControl(el));
    const first = forms[0] as (HTMLFormElement & { __jhStep?: boolean }) | undefined;
    // Its own buttons, one outside it with `form=` too.
    const own = (el: Element) => el.closest('form') === first || (el as HTMLButtonElement).form === first;
    if (first && (first.__jhStep || [...document.querySelectorAll(BUTTONS)].some((el) => own(el) && step(el)))) {
      if (!a.probe?.wall) first.__jhStep = true;
      return first;
    }
    return best as HTMLFormElement | 'page' | null;
  };
  let formSeen = false;
  if (a.formKnown) {
    formSeen = true;
    // A form or the loose fields with an upload (withUpload), over the non-GET forms, then the spared GET ones, that hold a
    // non-select field. With no upload anywhere: the first non-GET form holding a visible non-search, non-select field;
    // else a spared GET form with one (a script-submitted application: it beats a picker, a cookie box or a review step, which the cold read ignores too); else loose fields; else a fieldless form whose
    // button is a forward word (a review step); else a form of selects only (a sort form loses to all of these), but
    // beside a usable forward button outside every form only when its own control says next, continue, review,
    // submit, send or finish ("Go", "Sort", "OK" and "Apply" are what a language or sort picker says); else the page.
    const kept = [...document.forms].filter((f) => !dropped(f));
    // Spared GET forms rank right after the first non-GET form with a field, ahead of loose fields and the fallbacks; the spare rule (file input and two required) already drops searches, alerts and filters.
    const forms = kept.filter((f) => !isGet(f));
    const getForms = kept.filter(isGet);
    const asks = (u: Unit) => !isSearch(u);
    const has = (f: HTMLFormElement, p: (u: Unit) => boolean) =>
      units.some((u) => u.form === f && asks(u) && p(u));
    const pageForward = () =>
      forwardIn(
        [...document.querySelectorAll(BUTTONS)].filter(
          (el) => !el.closest('form'),
        ),
      );
    const stepWord = (f: HTMLFormElement) => forwardIn(f.querySelectorAll(CONTROLS), { ignoreApply: true });
    const typed = (f: HTMLFormElement) => has(f, (u) => u.kind !== 'select');
    scope =
      withUpload([...forms.filter(typed), ...getForms.filter(typed)]) ??
      forms.find(typed) ??
      getForms.find(typed) ??
      (units.some((u) => u.form === null && asks(u)) ? 'page' : null) ??
      forms.find((f) => !units.some((u) => u.form === f) && goesForward(f)) ??
      forms.find(
        (f) => has(f, () => true) && (stepWord(f) || !pageForward()),
      ) ??
      'page';
  } else {
    const boxes: Element[] = document.forms.length
      ? [...document.forms]
      : [document.body];
    // ponytail: "name" is a text field labelled with the word name. Upgrade path: autocomplete=name tokens.
    // A form with neither is the form only on a page with no Apply control: 3 fillable fields (no select, no search box), 2 of
    // them personal details (name, phone, address, city, birth, SSN), and a forward word on a control (not a bare submit).
    const SIGNUP = /\b(?:subscribe|join|sign\s*up|notify|get updates|create alert)\b/i;
    const PERSONAL = /\b(?:(?:first|last|given|family|full|legal|middle)\s*names?|surname|phone|mobile|cell|address|city|birth|dob|ssn|social security)\b/i;
    // A group under Ashby's title is a personal detail, an email field or a newsletter part by its own text, as main read
    // it, never by the title (a consent box's question names the email address and phone it agrees to).
    const ownText = (u: Unit): Unit =>
      u.kind === 'radio' || u.kind === 'checkbox' || u.kind === 'buttons' ? { ...u, label: u.plain ?? u.label } : u;
    const unitsIn = (box: Element) => units.filter((u) => box.contains(u.els[0])).map(ownText);
    // A newsletter: a form with no file input and nothing but name parts, an email and a consent box, that says
    // subscribe, join or alert on its own submit button or sits in a footer, nav or header. A real form is never one.
    const isNewsletter = (box: Element, us: Unit[]) =>
      box instanceof HTMLFormElement &&
      us.every((u) => u.kind !== 'file' && (isEmail(u) || u.kind === 'checkbox' || (u.kind === 'text' && /\bname\b|^(?:first|last|given|family|full|surname)/i.test(u.label)))) &&
      ([...box.querySelectorAll('button:not([type=button]):not([type=reset]), input[type=submit]')].filter(usable).some((el) => SIGNUP.test(textOfControl(el))) ||
        box.closest('footer, nav, header, [role=contentinfo], [role=navigation]') !== null);
    const looksLikeForm = (box: Element) => {
      const ctl = [...box.querySelectorAll(box instanceof HTMLFormElement ? CONTROLS : BUTTONS)].filter(usable);
      const us = unitsIn(box);
      if (isNewsletter(box, us)) return false;
      const fillable = us.filter((u) => u.kind !== 'select' && !isSearch(u));
      const forward = () => forwardIn(ctl, { ignoreApply: true });
      const applies = [...document.querySelectorAll(CONTROLS)].filter(isApply);
      // An Apply control beside the form (not its own button, not a sort or search picker's) says the form is something else.
      const hasApply = applies.some((el) => !box.contains(el) && el.closest('form')?.method !== 'get');
      const hasName = us.some((u) => u.kind === 'text' && /\bname\b/i.test(u.label));
      // With an Apply control on the page, a file input or name + email + one more personal detail; without, the lighter rules.
      if (hasApply)
        return us.some((u) => u.kind === 'file') || (us.some(isEmail) && hasName && us.filter((u) => PERSONAL.test(u.label) || isEmail(u)).length >= 3);
      return (
        us.some((u) => u.kind === 'file') ||
        (us.some(isEmail) && hasName) ||
        (fillable.length >= 3 && fillable.filter((u) => PERSONAL.test(u.label)).length >= 2 && forward() && !applies.length)
      );
    };
    // Beside an Apply control an application stops passing once its upload input is gone: a remembered rank still passes it.
    // Not for the wall look, whose answer must not change.
    const hadUpload = (box: Element) =>
      !a.probe?.wall && '__jhRank' in box && units.some((u) => u.kind !== 'select' && box.contains(u.els[0]));
    const passing = boxes.filter((b) => looksLikeForm(b) || hadUpload(b));
    const box = withUpload(passing.filter((b): b is HTMLFormElement => b instanceof HTMLFormElement && !dropped(b))) ?? passing[0];
    if (box) {
      formSeen = true;
      scope = box instanceof HTMLFormElement ? box : 'page';
    }
  }

  /** What stands in the way of the form: a password, CAPTCHA or code step. */
  const wallOf = (): PageRead['wall'] => {
    const inputs = [...document.querySelectorAll('input')];
    return inputs.some(
      (i) => i.type === 'password' && visible(i),
    )
      ? 'password'
      : [...document.querySelectorAll('iframe')].some(
            (f) =>
              CAPTCHA.test(f.src) &&
              // An invisible reCAPTCHA's badge is not a challenge.
              !f.closest('.grecaptcha-badge') &&
              !/[?&]size=invisible(&|$)/i.test(f.src) &&
              visible(f),
          )
        ? 'captcha'
        : inputs.some(
              (i) =>
                visible(i) &&
                (/\bone-time-code\b/i.test(
                  i.getAttribute('autocomplete') ?? '',
                ) ||
                  /verification code|one-time code/i.test(labelOf(i))),
            )
          ? 'code'
          : null;
  };

  // Whether the person's click or Enter presses a control that sends the form: what a request's body cannot tell (a one-click
  // "Submit application" posts no more than analytics does). Where the words cannot tell, it sends (the safe side).
  const sends = (press: NonNullable<Probe['press']>) => {
    let hit: Element | null = null;
    let el: Element | null = null;
    // Down the open shadow roots: the innermost control wins.
    for (let root: Document | ShadowRoot = document; ; ) {
      const e: Element | null = press === 'enter' ? root.activeElement : root.elementFromPoint(press.x, press.y);
      if (!e || e === hit) break;
      hit = e;
      el = e.closest(CONTROLS) ?? el;
      if (!e.shadowRoot) break;
      root = e.shadowRoot;
    }
    // Enter in a field presses its form's default button; in a textarea or an open suggestion list it sends nothing.
    if (!el && press === 'enter' && hit instanceof HTMLInputElement && hit.getAttribute('aria-expanded') !== 'true') el = [...(hit.form?.elements ?? [])].find(isSubmit) ?? null;
    // "Submit application" says it, whatever the element and the form. For what is no control: only a short text of its own,
    // never a heading, a legend or a box holding one ("Submit your application").
    const said = el ?? (press === 'enter' ? null : hit);
    const t = said ? trimmed(said) : '';
    const HEADING = 'h1, h2, h3, h4, h5, h6, legend, [role=heading]';
    const prose = !el && said !== null && (t.length > 40 || said.closest(HEADING) !== null || said.querySelector(HEADING) !== null);
    if (!prose && /^(?:submit|send)\b(?!\s+me\b).{0,20}\bapplication\b/i.test(t) && !/\blater\b/i.test(t)) return true;
    if (!el) return false;
    const own = (el as HTMLButtonElement).form ?? el.closest('form'); // a button may name its form from outside it
    if (own ? dropped(own) : !el.matches(BUTTONS)) return false; // a search or picker; a link outside every form
    // "Save and finish later", and a cookie box's buttons.
    if (NOT_APPLY.test(t) || /\blater\b|\bmy choices\b|\bwithout accepting\b/i.test(t)) return false;
    const asked = units.filter((u) => own && u.form === own);
    if (own !== scope && /\bapply\b/i.test(t) && asked.length && asked.every((u) => u.kind === 'select')) return false; // a language picker's "Apply"
    if (/\b(?:submit|send|apply|finish|complete)\b/i.test(t)) return true;
    // A form with no field is the application's too when the read is page-wide or its button goes forward: a review step's
    // "Confirm" (the read may have taken a newsletter for the form).
    const word = FORWARD.test(t) || /\bconfirm\b/i.test(t);
    if (own !== scope && (asked.length > 0 || (scope !== 'page' && !(own && word)))) return false;
    // A cookie box or a sign-in provider's button that is its own form (no field, after the line above).
    if (own && own !== scope && (/\bcookies?\b/i.test(joined(own)) || /^continue with\b/i.test(t))) return false;
    if (word) {
      const step = STEP.exec(document.body.innerText);
      return !/\bnext\b/i.test(t) && !(step && Number(step[1]) < Number(step[2]));
    }
    // No word we know: a submit, unless another control of the form goes forward (this one is then "Save draft").
    return isSubmit(el) && !forwardIn(own ? own.querySelectorAll(CONTROLS) : [...document.querySelectorAll(CONTROLS)].filter(inScope));
  };

  // A sign-in wall: a wall on a page that is not the application by the cold rule, and that embeds no other form. A field
  // that asks (no search box, select, checkbox or field of a dropped form) may be a later step's, and a textarea, radio or
  // file field is never a user name. A button that says submit, send, finish or complete and later application may
  // send one, unless it begins as a sign-in ("Sign in to submit your application"); beside a CAPTCHA frame, which
  // stays once solved, so may any button saying submit, send, apply or application. Returns before the stamps: the page is not changed.
  if (a.probe?.wall) {
    if (a.probe.press) return { sends: sends(a.probe.press) } as never;
    const w = wallOf();
    const asked = units.filter((u) => !isSearch(u) && u.kind !== 'select' && u.kind !== 'checkbox' && !(u.form && dropped(u.form)));
    const named = (re: RegExp) => [...document.querySelectorAll(BUTTONS)].some((el) => re.test(textOfControl(el)) && usable(el));
    const signIn =
      !formSeen &&
      !embeds() &&
      !named(/^(?!\W*(?:sign|log)[\s-]*in\b).*\b(?:submit|send|finish|complete)\b.*\bapplication\b/i) &&
      (w === 'code' ||
        (w === 'password' && asked.length <= 1 && !asked.some((u) => u.kind === 'textarea' || u.kind === 'radio' || u.kind === 'file')) ||
        (w === 'captcha' && asked.length === 0 && !named(/\b(?:appl(?:y|ication)|submit|send)\b/i)));
    return { signIn } as never;
  }

  // Stamps: a stamp is ours only when it is a number this run could have issued; anything else is restamped.
  const ours = (v: string | null) =>
    v !== null && /^[1-9]\d*$/.test(v) && Number(v) < nextId;
  // A page that clones a stamped row copies its attribute but not a property: the stamp stays on the element that
  // was given it (the property says so), wherever the clone sits in the DOM, and the clone is stamped anew. A stamped
  // field whose label changed is another question on the same node: it is stamped anew too (`was`: the id it had).
  const stamp = (els: Element[], attr: 'jhF' | 'jhC' | 'jhG', label?: string) => {
    const prop = `__${attr}`;
    const props = (e: Element) => e as unknown as Record<string, unknown>;
    const own = els.flatMap((e) => {
      const v = (e as HTMLElement).dataset[attr] ?? null;
      return ours(v) && props(e)[prop] === v ? [{ v, same: props(e)[`${prop}L`] === label }] : [];
    });
    const had = own.find((o) => o.same)?.v ?? null;
    const id = had ?? String(nextId++);
    for (const e of els) {
      (e as HTMLElement).dataset[attr] = id;
      props(e)[prop] = id;
      props(e)[`${prop}L`] = label;
    }
    return { id, stamped: had !== null, was: had === null ? (own[0]?.v ?? null) : null };
  };

  const aloneIn = (u: Unit) => u.kind === 'checkbox' && u.els.length === 1;
  const valueOf = (u: Unit): string => {
    const el = u.els[0];
    // ponytail: a page's default selection (a select's first or `selected` option, a `checked` box) is nobody's value,
    // so it is never kept as the user's; picking the default back reads as empty. Upgrade path: record the read value.
    if (el instanceof HTMLSelectElement) {
      const def =
        [...el.options].filter((o) => o.defaultSelected).pop() ?? el.options[0];
      return [...el.selectedOptions]
        .filter(
          (o) =>
            (el.multiple ? !o.defaultSelected : o !== def) && o.value !== '',
        )
        .map((o) => norm(o.text))
        .join(', ');
    }
    // ponytail: exactly one aria-pressed="true" button is an answer; none, several, or "mixed" read as none. Upgrade path: a tri-state kind if a site uses it.
    if (u.kind === 'buttons') {
      const on = u.els.filter((b) => b.getAttribute('aria-pressed') === 'true');
      return on.length === 1 ? textOfControl(on[0]) : '';
    }
    if (u.kind === 'radio' || u.kind === 'checkbox') {
      return (u.els as HTMLInputElement[])
        .filter((e) => e.checked && !e.defaultChecked)
        .map((e) => optionOf(e, aloneIn(u)))
        .join(', ');
    }
    if (u.kind === 'file') {
      const names = [...((el as HTMLInputElement).files ?? [])].map((f) => f.name).join(', ');
      // A resume Greenhouse attached from the signed-in account shows as a chip (name + "Remove file") and leaves the input empty: the chip is the value (I10).
      const chip = names === '' && a.chipHosts.includes(location.hostname) ? fileGroup(el)?.querySelector('.file-upload__filename') : null;
      if (!chip) return names;
      const c = chip.cloneNode(true) as Element;
      c.querySelectorAll('button, svg').forEach((e) => e.remove());
      return norm(c.textContent);
    }
    const box = u.kind === 'combobox' ? rsBox(el) : null;
    // A react-select box's value is what it shows; text typed into it is never sent (blur drops it).
    return box ? rsValues(el, box).join(', ') : el.value;
  };

  /** A phone box whose own country picker shows no country, so the page reads a bare number as a foreign one (backlog 288).
   *  Two shapes, recognised positively; anything else stays unmarked. react-phone-number-input: the country `<select>` sits
   *  inside the box's own wrapper, at opacity 0 on purpose, so it is looked for directly and the fields listed stay the
   *  same. intl-tel-input: the box is inside `.iti`, whose globe is its no-country flag.
   *  ponytail: the wrapper is the closest ancestor holding only this one text or tel input, so a picker one level above it
   *  is not seen; both shapes are keyed on the two libraries' markup. Upgrade path: a re-capture and a wider walk once a
   *  live page needs it. */
  const noCountry = (el: HTMLInputElement): boolean => {
    if (el.type !== 'tel') return false;
    const iti = el.closest('.iti');
    if (iti !== null) return iti.querySelector('.iti__globe') !== null;
    const OTHER = 'input[type=text], input[type=tel], textarea';
    for (let box = el.parentElement, up = 0; box && up < 3; up++, box = box.parentElement) {
      // A wrapper holding another text or tel input is not this box's own: the walk goes on past it.
      if ([...box.querySelectorAll(OTHER)].some((x) => x !== el)) continue;
      const sel = box.querySelector('select');
      return sel !== null && sel.value === 'ZZ' && [...sel.options].some((o) => o.value !== 'ZZ' && /^[A-Z]{2}$/.test(o.value));
    }
    return false;
  };

  /** The fieldset legend, else the nearest heading before `el` inside its form (a page heading is the job's, not a section). */
  const sectionOf = (el: Element, within: Element | null = (el as Own).form): string => {
    const legend = el.closest('fieldset')?.querySelector(':scope > legend');
    const t = legend ? joined(legend) : '';
    if (t || !within) return t;
    const heads = [...within.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')].filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const h = heads.at(-1);
    return h ? joined(h) : '';
  };
  const groupName = (el: Element) => {
    const g = el.matches('input[type=radio], input[type=checkbox]') ? null : el.closest('[role=group][aria-labelledby], [role=group][aria-label]');
    const t = g ? labelledBy(g) || norm(g.getAttribute('aria-label')) : '';
    return ABOUT_MARKS.test(t) ? '' : t;
  };
  const fields: Field[] = units
    .filter((u) => inScope(u.els[0]))
    .map((u) => {
      const el = u.els[0];
      // A live counter ("(12/500)", "12/500 characters") is no part of the question.
      // A counter that ends the label and matches the field's maxlength (when it has one).
      const ctr = /\s*\(?\b(\d+)\s*\/\s*(\d+)(?:\s*characters)?\)?\s*(?=[*✱]?\s*$)/i.exec(u.label);
      const max = (el as HTMLInputElement).maxLength;
      const counted = ctr !== null && (u.kind === 'text' || u.kind === 'textarea') && (max < 0 || max === Number(ctr[2]));
      const whole = norm(counted ? u.label.replace(ctr[0], ' ') : u.label);
      const label = whole.length > 300 ? `${whole.slice(0, 299)}…` : whole;
      // The same question with a required mark added or dropped is the same node's field.
      const { id, stamped, was } = stamp(u.els, 'jhF', label.replace(MARK, ''));
      const drawn = u.kind === 'select' ? drawnBox(el) : null;
      if (drawn) (drawn as HTMLElement).dataset['jhD'] = id;
      const value = strip(valueOf(u));
      const box = u.kind === 'combobox' ? rsBox(el) : null;
      const chosen =
        el instanceof HTMLSelectElement && !el.multiple
          ? [...el.selectedOptions].map((o) => norm(o.text))
          : (u.kind === 'radio' || u.kind === 'checkbox') && checkable(el as Input)
            ? (u.els as HTMLInputElement[]).filter((e) => e.checked).map((e) => optionOf(e, aloneIn(u)))
            : box
              ? rsValues(el, box)
              : undefined;
      return {
        id,
        kind: u.kind,
        label,
        // A fieldset group's inputs are named by their options (a first option "Passport" is no secret question): the group is its container's path.
        name: u.byFieldset ? (el.closest('[data-field-path]')?.getAttribute('data-field-path') ?? null) : (u.input ?? el).getAttribute('name'),
        required:
          [...u.els, ...(u.input ? [u.input] : []), ...[fileGroup(el)].filter((g) => g !== null)].some((e) => ('required' in e && e.required) || e.getAttribute('aria-required') === 'true') ||
          MARK.test(u.label) ||
          // Its group's name carries the mark (Personio: "Name*" over First and Last).
          (MARK.test(groupName(el)) && !/\boptional\b/i.test(u.label)) ||
          given.raised?.has(el) === true ||
          !!u.marked,
        options:
          u.kind === 'buttons'
            ? u.els.map(textOfControl)
            : el instanceof HTMLSelectElement
              ? [...el.options].map((o) => norm(o.text)).filter(Boolean)
              : checkable(el as Input)
                ? (u.els as HTMLInputElement[]).map((e) => optionOf(e, aloneIn(u)))
                : box
                  ? rsOptions(el)
                  : [],
        ...(u.byFieldset
          ? {
              optionNames: (u.els as HTMLInputElement[]).map((e) => e.name),
              optionValues: (u.els as HTMLInputElement[]).map((e) => e.value),
              optionTicked: (u.els as HTMLInputElement[]).map((e) => e.checked),
            }
          : {}),
        value,
        stamped,
        ...(u.kind === 'checkbox' && u.els.length > 1 && { formValues: (u.els as HTMLInputElement[]).filter((e) => e.checked).map((e) => e.value) }),
        ...(chosen ? { chosen } : {}),
        ...(was ? { was } : {}),
        // What the agent wrote for the question this node had before its relabel is nobody's value.
        // An option field the agent wrote to stays the agent's whatever the page does to it afterwards (a handler that resets a list is not the user): it is the user's only after the user changes it under Take control (hand-back forgets what the agent wrote).
        userValue:
          value !== '' &&
          (chosen !== undefined
            ? a.written[id] === undefined && a.written[was ?? ''] === undefined
            : value !== strip(a.written[id] ?? '') && value !== strip(a.written[was ?? ''] ?? '')),
        formValue:
          u.kind === 'buttons'
            ? value
            : u.kind === 'radio' || u.kind === 'checkbox'
              ? ((u.els as HTMLInputElement[]).find((e) => e.checked)?.value ?? '')
              : u.kind === 'file'
                ? ''
                : box
                  ? value
                  : (el as HTMLInputElement).value,
        // Nearby text only when the field has no label of its own: it is the neighbour's otherwise. Main's attrs, then past
        // their 300-character cut the field's own text when Ashby's title replaced it, so neither a long id nor a long
        // question can push the other's words (secret, voluntary) out.
        attrs:
          [el.id, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('title'), named(el) ? '' : before(el.parentElement, el)].map(norm).join(' ').slice(0, 300) +
          (u.plain ? ` ${norm(u.plain)}` : ''),
        section: sectionOf(el),
        placeholder:
          el instanceof HTMLSelectElement
            ? ([...el.options].map((o) => (o.value === '' || o.disabled ? norm(o.text) : '')).find(Boolean) ?? null)
            : null,
        ...((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.maxLength > 0 ? { maxLength: el.maxLength } : {}),
        ...(u.kind === 'tel' && el instanceof HTMLInputElement && noCountry(el) ? { noCountry: true } : {}),
        ...(drawn ? { drawn: true as const } : {}),
      };
    });

  // The questions the AI named (backlog 5). The words that decide what may be told (section, name, nearby text) are read here, never the AI's.
  const squash = (t: string) => t.toLowerCase().replace(/[\s*✱]+/g, '');
  const listedEls = new Set<Element>(units.filter((u) => inScope(u.els[0])).flatMap((u) => [...u.els, ...[u.input, drawnBox(u.els[0])].filter((e) => !!e)]));
  const foundEls = new Set<Element>();
  /** What tells an element from its neighbours after a redraw. A list's own label may say what is chosen in it. */
  const signOf = (q: Found, e: Element) =>
    JSON.stringify([e.localName, ...['type', 'role', 'name', 'placeholder', 'aria-haspopup', ...(q.drawn ? [] : ['aria-label'])].map((x) => e.getAttribute(x)), q.els.length > 1 || e.hasAttribute('aria-pressed') ? joined(e) : '']);
  const CONTROL =
    'input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image]), textarea, select, [role=radio], [role=checkbox], [role=switch], [role=combobox], [role=listbox], [role=textbox], [role=searchbox], [role=spinbutton], [role=slider], [contenteditable]:not([contenteditable=false]), button[aria-haspopup=listbox], [role=button][aria-haspopup=listbox]';
  const HEADS = 'label, legend, h1, h2, h3, h4, h5, h6, [role=heading]';
  const blockOf = (n: Node): Element | null => {
    let p = n.parentElement;
    while (p && p !== document.body && /^(?:inline|contents)/.test(getComputedStyle(p).display)) p = p.parentElement;
    return p;
  };
  const isAfter = (x: Node, y: Node) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const isBox = (e: Element) => (e instanceof HTMLInputElement ? checkable(e) : e.matches('[role=radio], [role=checkbox], [role=switch]'));
  /** What answers a question: the controls a person sees, what the code reads, what the AI named. */
  let answers: Element[] | undefined;
  const answersNow = () => {
    answers ??= [...new Set([...[...document.querySelectorAll(CONTROL)].filter((e) => visible(e) && !cutAway(e)), ...listedEls, ...(given.found ?? []).flatMap((q) => q.els).filter((e) => e.isConnected)])];
    return answers;
  };
  const apart = (o: Element, els: Element[]) => !els.some((e) => e === o || e.contains(o) || o.contains(e));
  /** The controls before and after these, in the page's order. */
  const around = (el: Element, els: Element[]) => {
    const last = els.at(-1)!;
    let prev: Element | undefined;
    let next: Element | undefined;
    for (const o of answersNow()) {
      if (!apart(o, els)) continue;
      if (isAfter(o, el)) { if (!prev || isAfter(prev, o)) prev = o; }
      else if (isAfter(last, o) && (!next || isAfter(o, next))) next = o;
    }
    return { prev, next };
  };
  type Line = { at: Element | null; t: string };
  /** The shown text from `from` to `to`, one entry for each block of the page. */
  const linesIn = (from: Element | null, to: Element | null, within: Element = document.body, but: Element[] = []): Line[] => {
    const out: Line[] = [];
    const w = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
    if (from) w.currentNode = from;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (to && (to.contains(n) || !isAfter(n, to))) break;
      const t = n as Text;
      if (from?.contains(t) || but.some((e) => e.contains(t)) || !t.data.trim() || !t.parentElement || t.parentElement.closest(NOT_TEXT) || !cssShown(t.parentElement)) continue;
      const at = blockOf(t);
      if (out.length && out.at(-1)!.at === at) out.at(-1)!.t += t.data;
      else out.push({ at, t: t.data });
    }
    return out.map((l) => ({ ...l, t: norm(l.t) })).filter((l) => l.t !== '');
  };
  /** The boxes around these elements that hold no other question's control, the smallest first. */
  const ownBoxes = (els: Element[]): Element[] => {
    const out: Element[] = [];
    for (let p = parentOf(els[0]); p && p !== document.body && !answersNow().some((o) => apart(o, els) && p?.contains(o)); p = parentOf(p)) out.push(p);
    return out;
  };
  /** Labels in one row and their controls in the next: the label at this one's place. */
  const inRow = (up: Line[], el: Element, prev: Element | undefined): Line[] => {
    const run = [el];
    for (let p = prev; p && !linesIn(p, run[0]).length; p = around(p, [p]).prev) run.unshift(p);
    const at = run.length - 1;
    for (let n = around(el, [el]).next; n && !linesIn(run.at(-1)!, n).length; n = around(n, [n]).next) run.push(n);
    if (run.length < 2) return up;
    const first = at ? linesIn(around(run[0], [run[0]]).prev ?? null, run[0]) : up;
    const row = first.slice(-run.length);
    const like = (l: Line) => `${l.at?.localName} ${l.at?.className}`;
    return row.length === run.length && row.every((l) => like(l) === like(row[0]) && l.at?.parentElement === row[0].at?.parentElement) ? [row[at]] : up;
  };
  /**
   * What the page itself asks at these elements, when that holds the AI's words; null when it does not. Only the text after the control
   * before them counts, and their own names: one question's words are never taken for its neighbour's. `label`: the whole of the line that
   * says it, for the AI may say less than the page ("Email" for "Your manager's email"); `near`: all that stands there.
   */
  const asks = (q: Found, els: Element[]): { label: string; near: string } | null => {
    const want = squash(q.label.replace(MARK, ''));
    if (want === '') return null;
    const [el] = els;
    // A file box the page hides may stand anywhere: its button is where the question is.
    const at = q.at ?? el;
    const { prev, next } = around(at, q.at ? [...els, q.at] : els);
    // What stands in the box of the control before is that one's hint, or its label.
    const theirs = prev && ownBoxes([prev]).at(-1);
    const up = inRow(linesIn(prev ?? null, at).filter((l) => !(l.at && theirs?.contains(l.at))), at, prev).map((l) => l.t).slice(-12);
    const near = up.slice(-4).join(' ').slice(-290);
    /** The words nearest around it that are in no other question's box. */
    const box = ownBoxes(q.at ? [q.at, ...els] : els).map((p) => linesIn(null, null, p, els).map((l) => l.t)).find((l) => l.length) ?? [];
    const from = (lines: string[]) => {
      // The fewest lines together that say it, the nearest first.
      for (let n = 1; n <= Math.min(6, lines.length); n++)
        for (let i = lines.length - n; i >= 0; i--) {
          const t = lines.slice(i, i + n).join(' ');
          if (squash(t).includes(want)) return { label: t, near };
        }
      return null;
    };
    const group = el.closest('[role=radiogroup], [role=group], fieldset');
    const labels = [...((el as HTMLInputElement).labels ?? [])].map(joined);
    const own = [el, ...(group && els.every((e) => group.contains(e)) && ![...listedEls].some((o) => group.contains(o)) ? [group] : [])]
      .flatMap((e) => [labelledBy(e), ...['aria-label', 'placeholder', 'title'].map((x) => norm(e.getAttribute(x)))]);
    own.push(...labels);
    if (q.at) own.push(joined(q.at));
    // A list's own name may say what is chosen in it, and then changes with it: the words over it go first.
    const shows = q.drawn ? joined(el) : '';
    const names = (q.drawn ? from(up) : null) ?? from(own.map((t) => (shows ? norm(t.replace(shows, '')) : t)).filter((t) => t !== '' && !(q.drawn && q.options.includes(t))));
    if (q.els.length > 1 || !isBox(el)) return names ?? from(up) ?? from(box);
    // One box: its words are right by it, mostly after it, and those before it are the box's before it.
    const beside = joined(el) || labels[0] || labelledBy(el) || (box.length === 1 ? box[0] : '') || linesIn(el, next ?? null)[0]?.t || '';
    if (beside === '') return names ?? from(up);
    const said = names ?? from([beside]);
    if (said) return { ...said, near };
    const [words] = q.options;
    return words && squash(words) !== want && squash(beside).includes(squash(words)) && !(prev && isBox(prev)) ? from(up) : null;
  };
  /** How many are chosen, which a label may count: "Skills (0 of 1)". */
  const counted = (t: string) => t.replace(/\(?\d+\s*(?:of|\/)\s*\d+\)?|\(\d+\)/g, '').replace(/\s+/g, ' ').trim();
  /** More at the same place is the page's complaint, or another question. */
  const COMPLAINS = /\b(?:required|invalid|error|please|must|missing|can(?:no|')t)\b/i;
  /** The elements of a question the page drew anew: the only ones like them that stand by its label. */
  const held = new Set((given.found ?? []).flatMap((q) => q.els).filter((e) => e.isConnected));
  const lost = (given.found ?? []).filter((q) => q.signs && q.els.some((e) => !e.isConnected));
  const again = (q: Found): Element[] | null => {
    const like = q.signs!.map((sign) => {
      const [tag] = JSON.parse(sign) as [string];
      return [...document.querySelectorAll(CSS.escape(tag))].filter((e) => !listedEls.has(e) && !held.has(e) && signOf(q, e) === sign);
    });
    const firsts = like[0].filter((e) => asks(q, [e]));
    // Two that read the same ("State" twice): in the order they had, when none of them is missing.
    const twins = lost.filter((o) => o.says === q.says && o.signs?.join() === q.signs!.join());
    if (!firsts.length || firsts.length !== twins.length) return null;
    const out = [firsts[twins.indexOf(q)]];
    for (const more of like.slice(1)) {
      const next = more.find((e) => out.at(-1)!.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (!next) return null;
      out.push(next);
    }
    return out;
  };
  // All of them before any is taken: each is looked for beside the others.
  const refound = new Map(lost.map((q) => [q, again(q)]));
  const foundField = (q: Found): Field[] => {
    const now = refound.get(q);
    if (now) q.els = now;
    const { els, kind } = q;
    const [el] = els;
    // What the code reads itself is the code's.
    if (!els.every((e) => e.isConnected && enabled(e) && !listedEls.has(e) && !foundEls.has(e))) return [];
    const said = asks(q, els);
    if (!said) return [];
    const says = said.label.replace(MARK, '').trim();
    const same = q.says === undefined || counted(q.says) === counted(says) || (says.startsWith(q.says) && COMPLAINS.test(says.slice(q.says.length)));
    // Drawn anew, it is not that question. In place it is a new one on the same element, as with one the code reads.
    if (!same && now) return [];
    q.says = same ? (q.says ?? says) : says;
    const label = q.says.length > 299 ? `${q.says.slice(0, 299)}…` : q.says;
    // Only a choice or a file box may be styled away, and then what is around it shows.
    const styled = (e: Element) => {
      if (!checkable(e as Input) && !isFile(e)) return false;
      if (q.at && visible(q.at)) return true;
      for (let p = parentOf(e), i = 0; p && i < 4 && ![...listedEls].some((o) => p?.contains(o)); p = parentOf(p), i++) if (visible(p)) return true;
      return false;
    };
    if (!els.every((e) => (visible(e) && !cutAway(e)) || styled(e))) return [];
    q.signs = els.map((e) => signOf(q, e));
    for (const e of els) foundEls.add(e);
    const on = (e: Element) => (checkable(e as Input) ? (e as HTMLInputElement).checked : (e.getAttribute('aria-checked') ?? e.getAttribute('aria-pressed')) === 'true');
    const group = kind === 'radio' || kind === 'checkbox' || kind === 'buttons';
    const shows = q.drawn ? joined(el) || norm((el as HTMLInputElement).value) : '';
    const chosen = group ? q.options.filter((_, i) => on(els[i]))
      : q.drawn ? q.options.filter((o) => o === shows)
        : el instanceof HTMLSelectElement ? [...el.selectedOptions].map((o) => norm(o.text)) : undefined;
    const value = strip(group || q.drawn ? chosen!.join(', ') : valueOf({ els: els as Own[], kind, label, form: null }));
    const box = el.closest('form') ?? document.body;
    const near = [named(el as Own), before(parentOf(el), el), groupName(el)].filter((t) => t && squash(t) !== squash(label));
    const { id, stamped, was } = stamp(els, 'jhF', label);
    return [{
      id, kind, label, name: el.getAttribute('name'), found: true,
      required: q.required || MARK.test(said.label) || els.some((e) => e.matches(REQ)),
      options: el instanceof HTMLSelectElement ? [...el.options].map((o) => norm(o.text)).filter(Boolean) : q.options,
      value, stamped, userValue: value !== '', formValue: group || q.drawn ? value : isFile(el) ? '' : (el as HTMLInputElement).value,
      ...(chosen && { chosen }), ...(was && { was }), ...(q.drawn && { drawn: true as const }), ...(q.aimed && { aimed: true as const }),
      attrs: [el.id, ...['autocomplete', 'placeholder', 'aria-label', 'title'].map((x) => el.getAttribute(x)), ...near].map(norm).join(' ').slice(0, 300) + (squash(said.near) === squash(says) ? '' : ` ${said.near}`),
      section: sectionOf(el, box),
      placeholder: el instanceof HTMLSelectElement ? ([...el.options].map((o) => (o.value === '' || o.disabled ? norm(o.text) : '')).find(Boolean) ?? null) : null,
      ...((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.maxLength > 0 && { maxLength: el.maxLength }),
      ...(kind === 'tel' && noCountry(el as HTMLInputElement) && { noCountry: true }),
    }];
  };
  fields.push(...(given.found ?? []).flatMap(foundField));

  const asControl = (el: Element | undefined): Control | null =>
    el ? { id: stamp([el], 'jhC').id, text: textOfControl(el), names: namesOfControl(el) } : null;
  const controls = [...document.querySelectorAll(CONTROLS)];
  const scoped = controls.filter((el) => inScope(el) && usable(el));
  const submits = scoped.filter(isSubmit);
  const last = <T>(xs: T[]) => xs[xs.length - 1];
  // By text: any control inside the form, but only a button when the scope is the page (never a nav link).
  const byText = scoped.filter(
    (el) =>
      (scope !== 'page' || el.matches(BUTTONS)) &&
      FORWARD.test(textOfControl(el)),
  );
  const forward = asControl(last(submits) ?? last(byText));
  const applies = controls.filter(isApply);
  const exactApply = (el: Element) => Number(EXACT_APPLY.test(trimmed(el)));
  const apply = applies.sort((a, b) => exactApply(b) - exactApply(a)).map((el) => asControl(el) as Control); // an exact Apply first, the page's order kept

  // An option this read did not list (disabled, hidden since) of a group it did read loses its stamp: a group's locator is
  // this read's options. A field's own stamp stays whatever it is for one read: it returns with its id and its answer.
  const read = new Set(fields.map((f) => f.id));
  for (const e of document.querySelectorAll<HTMLElement>('input[type=radio][data-jh-f], input[type=checkbox][data-jh-f], button[data-jh-f]'))
    // A button is stamped only as part of a pair this read took (only an Ashby pair has one), so one outside every pair
    // drops its stamp whether or not its question is read now.
    if (!all.includes(e as Input) && !foundEls.has(e) && (e.localName === 'button' || read.has(e.dataset['jhF'] ?? ''))) delete e.dataset['jhF'];

  // Required custom controls with no readable input: any aria-required element this read did not list (a radiogroup, a
  // react-select's 2 px input), a button pair with its own label beside a hidden input (Ashby; a pager has none).
  const unread: string[] = [];
  // Greenhouse (signed out) replaces an uploaded resume's group with a chip and no input: the chip is the field, so the group is no unread control.
  const chipGroups = new Map<Element, string>();
  if (a.chipHosts.includes(location.hostname))
    for (const g of document.querySelectorAll('[role=group][aria-labelledby]')) {
      const chip = g.querySelector('.file-upload__filename');
      if (!chip || g.querySelector('input[type=file]') || !visible(g)) continue;
      const c = chip.cloneNode(true) as Element;
      c.querySelectorAll('button, svg').forEach((e) => e.remove());
      if (norm(c.textContent)) chipGroups.set(g, norm(c.textContent));
    }
  if (formSeen) {
    const nameOf = (g: Element) => {
      const forLabel = g.id ? document.querySelector(`label[for="${CSS.escape(g.id)}"]`) : null;
      return labelledBy(g) || norm(g.getAttribute('aria-label')) || (forLabel ? joined(forLabel) : '');
    };
    const hiddenPairs = [...document.querySelectorAll('input[type=hidden][required]')].flatMap((h) => {
      const g = h.previousElementSibling;
      return g && g.querySelectorAll('button').length >= 2 && nameOf(g) ? [g] : [];
    });
    // Ashby only: a pair the reader did not take (a button lost its aria-pressed) beside the input it hides with
    // tabindex=-1 is listed by its question, with no aria-pressed or required condition.
    const titled = new Map<Element, string>();
    for (const h of document.querySelectorAll('[data-field-path] input[tabindex="-1"]'))
      for (const g of [h.previousElementSibling, h.parentElement]) {
        const bs = g ? [...g.querySelectorAll('button')] : [];
        if (!g || bs.length < 2) continue;
        const q = questionLabel(bs[0], [...bs, h]);
        const name = nameOf(g) || (q ? joined(q).replace(MARK, '').trim() : '');
        if (name) {
          titled.set(g, name);
          break;
        }
      }
    const groups = [...document.querySelectorAll('[aria-required=true]'), ...hiddenPairs, ...titled.keys()];
    for (const g of groups) {
      const own = g.matches('input, textarea, select');
      // An input is judged by CSS alone (a react-select's is 2 px wide); a honeypot or disabled one is not asked.
      if (!inScope(g) || chipGroups.has(g) || all.some((e) => drawnBox(e) === g) || all.some((e) => g.contains(e)) || (own ? !cssShown(g) || !enabled(g) || honeypot(g as Input) : !visible(g))) continue;
      const label = (nameOf(g) || titled.get(g) || before(g.parentElement, g) || 'a required control').slice(0, 300);
      if (!unread.includes(label)) unread.push(label);
    }
  }


  // The questions no field was read for (backlog 5). The form is walked once in page order: what asks (a label, a heading, a
  // text with a required mark or a "?"), the fields read, and what a person could answer with. A question owns what follows
  // it up to the next one. It is a gap when that holds a control and no field, or no more than links and buttons that answer.
  const gaps: Gap[] = [];
  const gapEls = new Set<Element>();
  /** Outside every form: no further than what the fields read have around them. */
  const formRoot = () => {
    let root: Element | null = scope instanceof HTMLFormElement ? scope : document.body;
    if (scope === 'page') {
      const own = units.filter((u) => inScope(u.els[0])).map((u) => u.els[0] as Element);
      root = own[0] ?? null;
      do root = root?.parentElement ?? null;
      while (root && !own.every((e) => root?.contains(e)));
    }
    return root;
  };
  const isSearchBox = (e: Element) =>
    e.matches('[type=search], [role=searchbox], [role=search] *') ||
    (e.matches('input[type=text], input:not([type]), [role=textbox]') && /search/i.test(['name', 'aria-label', 'placeholder'].map((x) => e.getAttribute(x) ?? '').join(' ')));
  const findGaps = () => {
    const root = formRoot();
    if (!root) return;
    const PRESS = 'button, a[href], [role=button], input[type=button]';
    const HEAD = 'label, legend, h1, h2, h3, h4, h5, h6, [role=heading]';
    const OUT = 'nav, header, footer, [role=search], [role=navigation], [role=contentinfo], [role=dialog], [role=alertdialog], [role=menu], [role=alert]';
    const ACTS = /^(?:yes|no|(?:add|upload|attach|choose|select|browse|record|sign|draw)\b.*)$/i;
    const FILE = /^(?:upload|attach|choose|select|browse)\b.*\b(?:files?|r[ée]sum[ée]|cv|cover letter|documents?)(?![a-zé])/i;
    const mine = new Set<Element>([...all, ...units.flatMap((u) => [u.input, drawnBox(u.els[0]), rsBox(u.els[0]), fileGroup(u.els[0])]), ...chipGroups.keys(), ...foundEls].filter((e) => e !== undefined && e !== null));
    const around = new Set<Element>();
    for (const m of mine) for (let p = parentOf(m); p && !around.has(p); p = parentOf(p)) around.add(p);
    const holdsField = (e: Element) => mine.has(e) || around.has(e);
    const ofField = (e: Element) => [...mine].some((m) => m.contains(e));
    /** A file input laid see-through over the button a page draws for it (Bootstrap): a person presses it. */
    const seeThrough = (e: Element) => {
      if (!isFile(e)) return false;
      const { b, off } = place(e);
      return !off && b.width > 4 && b.height > 4 && e.parentElement !== null && visible(e.parentElement);
    };
    /** Words of its own, not only of what is in it. */
    const says = (x: Element) => x.matches(HEAD) || [...x.childNodes].some((c) => c.nodeType === Node.TEXT_NODE && norm(c.textContent));
    const kindOfGap = (e: Element): Gap['kind'] =>
      isFile(e) ? 'file'
        : e.matches('[role=radio], [role=checkbox], [role=switch], input[type=radio], input[type=checkbox]') ? 'choice'
          : e.matches('select, [role=combobox], [role=listbox], [aria-haspopup=listbox]') ? 'list' : 'text';
    /** Part of what a listed field shows: a phone box's country list, a typeahead's button, the page's twin of a control. */
    const partOf = (e: Element) => {
      for (let p = e.parentElement, i = 0; p && p !== root && i < 4; i++, p = p.parentElement) {
        const inside = [...mine].filter((m) => p?.contains(m));
        if (!inside.length) continue;
        const [m] = inside;
        // One field, and no question of the control's own between them.
        return inside.length === 1 && !p.querySelector('legend, h2, h3, h4') && (p.querySelectorAll('label').length <= 1) &&
          (m.matches('input[type=tel], [role=combobox], [type=file]') || e.closest('[aria-hidden=true]') !== null);
      }
      return false;
    };
    type Ask = { el: Element; text: string; marked: boolean; field: boolean; /** A file field is among them. */ file?: boolean; /** Its button carries the required mark. */ starred?: boolean; ctl: Element[]; press: Element[] };
    let now: Ask | null = null;
    const close = () => {
      const q = now;
      now = null;
      if (!q || q.field) return;
      const [c] = q.ctl;
      const acts = q.press.filter((e) => ACTS.test(trimmed(e)));
      const must = MARK.test(q.text) || q.starred === true;
      // A required mark makes any link or button its answer; a "?" alone does not ("Not ready yet? Save it for later").
      const at = c ?? acts[0] ?? (must ? q.press[0] : undefined);
      if (at) return add(q, at, must);
      // A required label with nothing under it that we know (stars, a box with no role, a frame) is told itself, once the
      // next question comes and no field that was read did.
      const control = (q.el as HTMLLabelElement).control;
      if (must && q.el.matches('label') && (!control || (enabled(control) && cssShown(control)))) bare = q;
    };
    /** The required label that waits to be told. */
    let bare: Ask | null = null;
    const add = (q: Ask, at: Element, must: boolean) => {
      if (gapEls.has(at)) return;
      const [c] = q.ctl;
      let said = q.text || (at.nextElementSibling ? joined(at.nextElementSibling) : '');
      for (let p = at.parentElement; !said && p && root.contains(p); p = p.parentElement) said = before(p, at);
      said ||= 'A question with no words';
      const label = said.length > 300 ? `${said.slice(0, 299)}…` : said;
      const required = MARK.test(said) || must || q.ctl.some((e) => e.matches(REQ) || e.closest('[role=radiogroup]')?.getAttribute('aria-required') === 'true');
      gapEls.add(at);
      gaps.push({ id: stamp([at], 'jhG', label.replace(MARK, '')).id, label, required, kind: c ? kindOfGap(c) : 'buttons' });
    };
    const tell = () => {
      if (bare) add(bare, bare.el, true);
      bare = null;
    };
    const ask = (el: Element, text: string, marked: boolean) => {
      close();
      // A help line that ends in "?" is no next question to it.
      if ((bare as Ask | null)?.el !== el && (el.matches(HEAD) || MARK.test(text) || el.matches(CONTROL))) tell();
      now = { el, text, marked, field: false, ctl: [], press: [] };
    };
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (n) => {
      const e = n as Element;
      if (e.matches('script, style, svg, noscript, template')) return NodeFilter.FILTER_REJECT;
      // A field read is taken before anything is left out: it may be 1 px, or see-through.
      if (holdsField(e)) return NodeFilter.FILTER_ACCEPT;
      if (getComputedStyle(e).display === 'contents') return NodeFilter.FILTER_SKIP;
      return e.matches(OUT) || e.getAttribute('aria-hidden') === 'true' || !cssShown(e) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    });
    for (let n = w.nextNode() as Element | null; n; n = w.nextNode() as Element | null) {
      const e = n;
      if (mine.has(e)) {
        // The words before it were its question, unless a control was found after them: that is then a gap of its own.
        if (now?.ctl.length) close();
        bare = null;
        now ??= { el: e, text: '', marked: false, field: true, ctl: [], press: [] };
        now.field = true;
        now.file ||= isFile(e);
        continue;
      }
      if (ofField(e)) continue;
      if (e.matches(CONTROL) && !holdsField(e)) {
        if (!enabled(e) || [...gapEls, ...(now?.ctl ?? [])].some((g) => g.contains(e)) || partOf(e)) continue;
        if (isSearchBox(e) || cutAway(e) || !(visible(e) || seeThrough(e) || (checkable(e as Input) && e.parentElement !== null && visible(e.parentElement)))) continue;
        // A choice's own name is an option's: its group's is the question.
        const named = kindOfGap(e) === 'choice' && !e.matches('[role=switch]') ? e.closest('[role=radiogroup], [role=group]') : e;
        const own = named ? [...((named as HTMLInputElement).labels ?? [])].map(joined).join(' ') || labelledBy(named) || norm(named.getAttribute('aria-label')) : '';
        // A heading is a section's, and a field has had its question: this control asks for itself.
        const q = now as Ask | null;
        if (q === null || q.field || (own && e.matches('[role=switch]')) || (own && ((q.ctl.length > 0 && !q.ctl.some((c) => named?.contains(c))) || (!q.marked && !q.el.matches('label'))))) ask(e, own, false);
        (now as unknown as Ask).ctl.push(e);
        continue;
      }
      if (holdsField(e)) {
        // The label around a field, or words beside it in its own box, end the question before it.
        if (e.matches('label') || says(e)) {
          close();
          bare = null;
        }
        continue;
      }
      if (e.matches(PRESS)) {
        // Stars and bare numbers are answers too: their text as it stands.
        const t = trimmed(e) || textOfControl(e);
        // A link in the question's own words answers nothing.
        if (!t || now?.el.contains(e) || !usable(e) || (isSubmit(e) && !/^(?:yes|no)$/i.test(t))) continue;
        // A link or button that is the question itself ("Upload Resume *"), or asks for a file where no file field is.
        const q = now as Ask | null;
        const marked = MARK.test(joined(e));
        // "+ Add" named "Add Education" (Workable): a part of its own, whatever stands before it.
        const adds = norm(e.getAttribute('aria-label'));
        if (/^add\s+\S/i.test(adds) && !(q && !q.field && q.marked)) {
          ask(e, adds, false);
          (now as Ask | null)?.press.push(e);
          continue;
        }
        if (marked && q && !q.field && !q.ctl.length && !q.press.length) q.marked = q.starred = true;
        else if (marked || (FILE.test(t) && (q === null || (q.field && !q.file)))) ask(e, joined(e), marked);
        (now as Ask | null)?.press.push(e);
        continue;
      }
      if (e.closest(PRESS) || e.parentElement?.closest(HEAD)) continue;
      const head = e.matches(HEAD);
      // Text of its own, not a box's: a question is the smallest element that says it.
      let text = says(e) ? joined(e) : '';
      // A mark on its own beside the question's words.
      if (MARKER.test(text) && e.parentElement && !says(e.parentElement) && !holdsField(e.parentElement)) text = joined(e.parentElement);
      if (!text || text.length > 600 || MARKER.test(text) || ABOUT_MARKS.test(text) || REQUIRED_FIELDS.test(text)) continue;
      const marked = MARK.test(text) || /\?$/.test(text);
      if (head || marked) {
        // The label of a field read ends the question before it, and is none to look for.
        if (e.matches('label') && mine.has((e as HTMLLabelElement).control as Element)) {
          close();
          bare = null;
        } else ask(e, text, marked);
      }
    }
    close();
    tell();
  };
  if (formSeen) findGaps();
  // A gap that is none any more, and a page's copy of one.
  for (const e of document.querySelectorAll<HTMLElement>('[data-jh-g]')) if (!gapEls.has(e)) delete e.dataset['jhG'];

  /**
   * The form as the AI reads it (backlog 5, design §2): its shown words, and a numbered line for each element that could be an answer. Never
   * what a control holds: no value, no text of an editable box, no choice a list shows, no state of a choice, no file's name.
   */
  const outlineOf = (at?: Element): Outline | null => {
    const OUTSIDE = 'nav, footer, [role=search], [role=navigation], [role=contentinfo]';
    let root = at ?? (formSeen ? formRoot() : null);
    // A question may stand just outside what the fields read have around them.
    if (!at && scope === 'page' && root?.parentElement && root !== document.body && !root.parentElement.matches('body, main')) root = root.parentElement;
    if (!root) {
      const mains = document.querySelectorAll('main, [role=main]');
      const main = mains.length === 1 ? mains[0] : document.body;
      const asks = [...main.querySelectorAll(CONTROL)].filter((e) => !e.closest(`header, ${OUTSIDE}`) && !isSearchBox(e) && visible(e));
      const said = [document.title, location.href, ...[...document.querySelectorAll('h1, h2, h3, [role=heading]')].map(joined)].join(' ');
      if (asks.length < 2 || document.querySelector('input[type=password]') || !/\b(?:appl(?:y|ying|ications?|icants?)|candida\w*|bewerb\w*|solicit\w*|postul\w*)\b/i.test(said)) return null;
      root = main;
    }
    const LIST = '[role=combobox], [aria-haspopup=listbox]';
    /** A button that opens something, or shows that it did, may show what was chosen in it. */
    const OPENS = ':is(button, a, [role=button], input[type=button]):is([aria-haspopup]:not([aria-haspopup=false]), [aria-expanded])';
    const SILENT = `${LIST}, ${OPENS}, [role=textbox], [role=searchbox], [role=spinbutton], [role=slider], [contenteditable]:not([contenteditable=false])`;
    const quiet = (e: Element) =>
      e.matches(SILENT) &&
      // One that only folds a part of the page open says what the part is, unless a question stands right over it.
      !(e.matches(OPENS) && !e.matches('[aria-haspopup], [role=combobox]') && !/[*✱?:]\s*$/.test(linesIn(null, e).at(-1)?.t ?? '')) && !(e.matches(OPENS) && !e.matches(LIST) && (e.closest(HEADS) !== null || e.querySelector(HEADS) !== null || /[*✱?]\s*$|^(?:add|upload|attach|browse|record)\b/i.test(joined(e))));
    const ROLES = new Set(['button', 'link', 'radio', 'checkbox', 'switch', 'combobox', 'listbox', 'textbox', 'searchbox', 'spinbutton', 'slider', 'tab', 'menuitem']);
    const ATTRS = ['type', 'role', 'aria-label', 'placeholder', 'required', 'aria-required', 'aria-haspopup', 'accept'];
    /** What the person wrote, which a page may print again beside it. */
    const typed = [...document.querySelectorAll<HTMLInputElement>('textarea, input, [contenteditable]:not([contenteditable=false])')]
      .filter((e) => !['radio', 'checkbox', 'file', 'hidden', 'submit', 'button', 'reset', 'image', 'range'].includes(e.type))
      .map((e) => norm(e.value ?? e.textContent)).filter((v) => v.length > 2);
    const ofTyped = (t: string, n: Node) => {
      const low = t.toLowerCase();
      // The words of a choice or a question stay, whatever was typed elsewhere.
      if (n.parentElement?.closest(`${HEADS}, button, [role=option], [role=radio], [role=checkbox]`)) return t;
      const asked = /[*✱?:]\s*$/.test(t);
      for (const v of typed) {
        const has = v.toLowerCase();
        if (low === has || (low.length > 11 && has.includes(low))) return '';
        if (!asked && has.length > 4 && low.includes(has)) t = t.split(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')).join('[removed]');
      }
      return t;
    };
    const REMOVES = /^(?:(?:remove|delete|deselect)\b.*|[×✕✖⨯x])$/i;
    /** A chosen thing with its own "Remove". */
    const chips = new Set<Element>();
    for (const b of root.querySelectorAll(BUTTONS)) {
      if (!REMOVES.test(textOfControl(b)) && !REMOVES.test(norm(b.getAttribute('aria-label')))) continue;
      const own = joined(b);
      let p = parentOf(b);
      while (p && p !== root && !p.querySelector(CONTROL) && joined(p).replace(own, '').trim() === '') p = parentOf(p);
      if (p && p !== root && !p.querySelector(`${CONTROL}, ${HEADS}`) && !p.matches(HEADS) && joined(p).length < 120 && !MARK.test(joined(p))) chips.add(p);
    }
    /**
     * Text right by a list that may be what is chosen in it: in the smallest box around the list with any, where the question's words stand
     * further out. A list with one text alone by it keeps that: it is its question.
     */
    const beside = new Set<Text>();
    for (const el of root.querySelectorAll(`select, ${LIST}, ${OPENS}`)) {
      const texts = (p: Element) => {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        const out: Text[] = [];
        for (let n = w.nextNode(); n; n = w.nextNode()) if (!el.contains(n) && norm(n.nodeValue) && n.parentElement && !n.parentElement.closest(NOT_TEXT) && cssShown(n.parentElement)) out.push(n as Text);
        return out;
      };
      const asked = (t: Text) => t.parentElement!.closest('label, legend') !== null || /[*✱?:]\s*$/.test(t.data);
      const names = squash(labelledBy(el));
      const { prev } = around(el, [el]);
      let own: Element | undefined;
      for (let p = parentOf(el), i = 0; p && i < 5; p = parentOf(p), i++) {
        // With another question in the same box, what stands after the list may be that one's.
        const shared = [...p.querySelectorAll(CONTROL)].some((o) => o !== el && !o.contains(el) && !el.contains(o) && visible(o));
        const near = texts(p).filter((t) => !(prev && !isAfter(prev, t)) && !(shared && !isAfter(t, el) && !own?.contains(t)) && !t.parentElement!.closest('label')?.control);
        if (!near.length) continue;
        // Past the words that are plainly the question, a short text is the choice. With no such words nothing is told apart.
        const at = near.reduce((was, t, n) => (asked(t) && isAfter(t, el) ? n : was), -1);
        if (at >= 0) for (const t of near.slice(at + 1)) if (norm(t.data).length < 60 && !asked(t) && !t.parentElement!.closest(`${HEADS}, ${BUTTONS}`) && !(names && names.includes(squash(t.data)))) beside.add(t);
        if (at >= 0 || shared || p === root) break;
        own = p;
      }
    }
    /** What a list shows as chosen, where it shows it. */
    const shown = [...units.filter((u) => inScope(u.els[0]) && (u.kind === 'select' || u.kind === 'combobox' || u.kind === 'file')).map((u) => ({ el: u.els[0] as Element, t: valueOf(u) })), ...fields.filter((f) => f.found && f.drawn).map((f) => ({ el: [...foundEls].find((e) => (e as HTMLElement).dataset['jhF'] === f.id)!, t: f.value }))]
      .filter((x) => x.t !== '')
      .map(({ el, t }) => {
        let box = el;
        for (let p = parentOf(el), i = 0; p && i < 5 && ![...listedEls, ...foundEls].some((o) => o !== el && p?.contains(o)); p = parentOf(p), i++) box = p;
        return { box, t: squash(t) };
      });
    const els: Element[] = [];
    const lines: string[] = [];
    const put = (d: number, t: string) => void lines.push(' '.repeat(d) + t);
    const choices = (d: number, all: string[]) => all.length > 0 && put(d, `choices: ${all.slice(0, 30).join(' | ')}${all.length > 30 ? ` (+${all.length - 30})` : ''}`);
    const optionsOf = (sel: HTMLSelectElement) => [...sel.options].map((o) => norm(o.text)).filter(Boolean);
    /** The native list a page hides behind the box it draws. */
    const behind = (e: Element) => {
      for (let p = parentOf(e), i = 0; p && i < 3; p = parentOf(p), i++) {
        const sels = p.querySelectorAll('select');
        if (sels.length) return sels.length === 1 && p.querySelectorAll(LIST).length === 1 && !visible(sels[0]) ? sels[0] : null;
      }
      return null;
    };
    const walk = (n: Node, d: number, silent: boolean): void => {
      if (n.nodeType === Node.TEXT_NODE) {
        let t = ofTyped(norm(n.textContent), n);
        // A file's name may have spaces: all of a short text that holds one.
        const FILE = /[\p{L}\p{N})_-]\.(?:pdf|docx?|odt|rtf|txt|pages)\b/iu;
        if (FILE.test(t)) t = t.length < 120 && !/[?*:]\s*$/.test(t) ? '[file]' : t.replace(/[^\s/]+\.(?:pdf|docx?|odt|rtf|txt|pages)\b/gi, '[file]');
        if (!silent && t && !beside.has(n as Text) && !shown.some((x) => x.box.contains(n) && squash(t) === x.t && !n.parentElement?.closest('label, legend, [role=option]'))) put(d, t);
        return;
      }
      if (!(n instanceof Element) || chips.has(n) || n.matches('output, script, style, svg, noscript, template, option, iframe, input[type=hidden]')) return;
      const e = n;
      const control = e.matches('input, textarea, select');
      const styled = (isFile(e) || checkable(e as Input)) && parentOf(e) !== null && visible(parentOf(e) as Element);
      if (!styled && !cssShown(e)) return;
      if (e.matches(OUTSIDE) || (!formSeen && !at && e.matches('header'))) return;
      // What a page says as things change ("Ohio selected").
      if (!e.querySelector(CONTROL) && e.matches('[aria-live]:not([aria-live=off]), [role=status], [role=log], [role=alert]')) return;
      if (control && ((!styled && !rsShown(e as Input) && (!visible(e) || cutAway(e))) || !enabled(e))) return;
      // What is drawn for the eye alone is no answer; a star in it says "required".
      const drawnOnly = !styled && e.closest('[aria-hidden=true]') !== null;
      if (control && drawnOnly) return;
      const role = e.getAttribute('role');
      const ref = !drawnOnly && (control || e.matches('button, a[href]') || (role !== null && ROLES.has(role)));
      let nd = d;
      if (ref || e.matches('label, fieldset, legend, h1, h2, h3, h4, h5, h6, [role=group], [role=radiogroup]')) {
        if (ref) els.push(e);
        const list = e.matches(`${LIST}, ${OPENS}`);
        const holds = control && !checkable(e as Input) ? norm((e as HTMLInputElement).value) : '';
        const at = ATTRS.filter((x) => e.hasAttribute(x) && !(x === 'placeholder' && (list || e.matches('[readonly]')))).map((x) => {
          let v = norm(e.getAttribute(x));
          if (x === 'aria-label' && (list || silent || holds)) {
            // A list may say its choice in its name, and a box what was typed in it.
            const line = list ? (linesIn(null, e).at(-1)?.t ?? '').replace(MARK, '').trim() : '';
            v = v.replace(/\s*[,:;(\u2013\u2014].*$|\s*(?:currently )?selected\b.*$/i, '');
            if (line && v.toLowerCase().startsWith(line.toLowerCase())) v = line;
            for (const t of [holds, joined(e)]) if (t && v.toLowerCase().includes(t.toLowerCase())) v = v.toLowerCase() === t.toLowerCase() ? '' : v.split(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')).join('').trim();
          }
          return `${x}="${v.slice(0, 300)}"`;
        });
        if (e.matches('input[type=submit], input[type=reset]')) at.push(`text="${norm((e as HTMLInputElement).value)}"`);
        put(d, `<${ref ? `#${els.length} ` : ''}${e.localName}${at.length ? ` ${at.join(' ')}` : ''}>`);
        nd++;
      }
      if (e instanceof HTMLSelectElement) return void choices(nd, optionsOf(e));
      if (e.matches(LIST)) {
        const sel = behind(e);
        if (sel) choices(nd, optionsOf(sel));
      }
      const many = e.matches('ul, [role=listbox]') && !e.querySelector(CONTROL) ? [...e.querySelectorAll('[role=option], li')] : [];
      if (many.length > 30) return void choices(nd, many.map(joined));
      for (const c of e.childNodes) walk(c, nd, silent || quiet(e) || control);
    };
    walk(root, 0, false);
    return { text: lines.join('\n'), els };
  };
  const outline = given.outline && outlineOf(given.outline.at);

  const wall = wallOf();

  /** An open shadow root (nested ones included) holding 2+ visible inputs. */
  function shadowForm() {
    const roots: (Document | ShadowRoot)[] = [document];
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i];
      for (const e of r.querySelectorAll('*'))
        if (e.shadowRoot) roots.push(e.shadowRoot);
      if (
        i > 0 &&
        [...r.querySelectorAll('input, textarea, select')].filter(visible)
          .length >= 2
      )
        return true;
    }
    return false;
  }
  /** Another form may be inside the page: a large iframe or a shadow root (a declaration: the wall look calls it too). */
  function embeds() {
    return (
      [...document.querySelectorAll('iframe')].some((f) => {
        const b = f.getBoundingClientRect();
        return (
          !CAPTCHA.test(f.src) && visible(f) && b.width >= 300 && b.height >= 200
        );
      }) || shadowForm()
    );
  }
  const embedded = fields.length === 0 && embeds();

  const body = strip(document.body?.innerText ?? '');
  const step = STEP.exec(body);
  const root = document.documentElement;
  if (!root.dataset['jhDoc'])
    root.dataset['jhDoc'] = [...crypto.getRandomValues(new Uint8Array(16))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  return {
    doc: root.dataset['jhDoc'],
    formSeen,
    fields,
    forward,
    apply,
    wall,
    phrases: body.match(CONFIRM)?.length ?? 0,
    stepOf: step ? { n: Number(step[1]), m: Number(step[2]) } : null,
    text: body.slice(0, 4000),
    embedded,
    unread,
    gaps,
    ...(outline !== undefined && { outline }),
    chips: [...chipGroups].map(([g, name]) => ({ label: labelledBy(g), name })),
    nextId,
  };
}

type ScanArgs = Parameters<typeof scan>[0];

/**
 * For a content script (the isolated world: the page's own calls are untouched). Inside `run`, `scrollIntoView` moves
 * only this document's scrollers, never a page around the frame, and every one is put back before the task ends, so no
 * other scroll position is painted. `run` must be synchronous.
 */
export function quietly<T>(run: () => T): T {
  const real = Element.prototype.scrollIntoView;
  const was = new Map<Element, [number, number]>();
  // ponytail: centres on each ancestor's border box and ignores transforms and scroll-margin: the read only asks
  // whether the element can be brought on screen.
  Element.prototype.scrollIntoView = function (this: Element) {
    const top = document.scrollingElement;
    // The flat tree, as the browser scrolls it: a slot, else the parent, else the shadow root's host.
    const up = (e: Element): Element | undefined => e.assignedSlot ?? e.parentElement ?? (e.getRootNode() as ShadowRoot).host;
    // An element that is no scroll container ignores scrollBy, so none is asked for its style.
    const move = (box: Element, x: number, y: number) => {
      if (!was.has(box)) was.set(box, [box.scrollLeft, box.scrollTop]);
      const b = this.getBoundingClientRect();
      box.scrollBy({ left: b.left + b.width / 2 - x, top: b.top + b.height / 2 - y, behavior: 'instant' });
    };
    for (let p = up(this); p && p !== top; p = up(p)) {
      const r = p.getBoundingClientRect();
      move(p, r.left + r.width / 2, r.top + r.height / 2);
    }
    // The scrolling element scrolls the window: its centre is the viewport's.
    if (top) move(top, innerWidth / 2, innerHeight / 2);
  };
  try {
    return run();
  } finally {
    Element.prototype.scrollIntoView = real;
    // 'instant': a page's CSS scroll-behavior: smooth would otherwise paint the way back.
    for (const [box, [left, top]] of was) box.scrollTo({ left, top, behavior: 'instant' });
  }
}

/** `scan` scrolls each field into view to place it: in a content script it does so quietly. */
export function quietScan(args: ScanArgs, inPage?: InPage): Omit<ReturnType<typeof scan>, 'outline'> & { outline?: Outline | null } {
  return quietly(() => scan({ ...args, inPage })) as ReturnType<typeof quietScan>;
}
