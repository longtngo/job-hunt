import { Lexer, Tokenizer, type Token, type Tokens } from 'marked';

// Message text is untrusted: job posts and web pages reach it through the AI. Only marked's lexer is used; the elements are ours.

const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}]/u; // written without spaces: they touch a star
const word = (c: string) => /[\p{L}\p{N}*]/u.test(c) && !CJK.test(c);

/** A table row's cells, split as marked splits them: at a pipe after an even number of backslashes; only space and tab are trimmed. */
function cellsOf(line: string) {
  const cells = line.split(/\|(?<=(?<!\\)(?:\\\\)*\|)/); // the pipe first: the lookbehind then runs only at pipes
  const empty = (c: string | undefined) => c !== undefined && !/[^ \t]/.test(c);
  if (empty(cells[0])) cells.shift();
  if (empty(cells.at(-1))) cells.pop();
  return cells.map((c) => c.replace(/^[ \t]+|(?<![ \t])[ \t]+$/g, '').replace(/\\\|/g, '|'));
}

class Strict extends Tokenizer {
  /** Table cells built so far in this message. */
  private cells = 0;
  // marked strips the leading spaces of a list item's or quote's further lines: pasted code and forms need them. (A paragraph's: see `lex`.)
  override text(src: string) {
    const lexer = this.lexer;
    this.lexer = { state: lexer.state, inline: () => [] } as unknown as typeof lexer; // lex once, below: marked counts on one pass per block
    let t: Tokens.Text | undefined;
    try { t = super.text(src); } finally { this.lexer = lexer; }
    if (t) { t.text = chomp(t.raw); t.tokens = lexer.inline(t.text); }
    return t;
  }
  // A "\" at a line's end stays (shell commands), and the spaces after a break are the next line's indentation.
  override br(src: string) {
    const t = src.startsWith('\\') ? undefined : super.br(src);
    if (t) t.raw = t.raw.replace(/\n[ \t]+$/, '\n');
    return t;
  }
  // A line of "_" is a form's blank, not a rule.
  override hr(src: string) { return /^ {0,3}_/.test(src) ? undefined : super.hr(src); }
  // Stars between letters, digits or slashes are sums, globs and code: they stay as typed.
  override emStrong(src: string, masked: string, prev = '') {
    const before = [...prev].at(-1) ?? '';
    // Three or more "_" are a blank to fill in. (marked never passes "_" as `prev`, hence `masked`.)
    if (word(before) || src.startsWith('___') || (src[0] === '_' && masked[masked.length - src.length - 1] === '_')) return undefined;
    const lexer = this.lexer;
    let t: Tokens.Em | Tokens.Strong | undefined;
    this.lexer = { inlineTokens: () => [] } as unknown as typeof lexer; // match first, lex the inside only once accepted: a refused pair costs no recursion
    try { t = super.emStrong(src, masked, prev); } finally { this.lexer = lexer; }
    if (!t) return undefined;
    const after = [...src.slice(t.raw.length)][0] ?? '';
    // "__init__.py" is a file name.
    if (src[0] === '_' && /^\.\p{L}/u.test(src.slice(t.raw.length))) return undefined;
    if ((src[0] === '_' && (after === '_' || t.raw.endsWith('___'))) || word(after) || t.text.startsWith('/') || t.text.endsWith('/') || (t.type === 'em' && (before === '/' || after === '/'))) return undefined;
    t.tokens = lexer.inlineTokens(t.text);
    return t;
  }
  override del(src: string, masked: string, prev = '') { return src.startsWith('~~') ? super.del(src, masked, prev) : undefined; }
  override code() { return undefined; } // pasted form text is often indented
  override lheading() { return undefined; }
  // A definition line would vanish from the screen, and marked drops a repeated one for good: it is ordinary text.
  override def() { return undefined; }
  override blockquote(src: string) { return /^ {0,3}>(?:[ \t>]|\n|$)/.test(src) ? super.blockquote(src) : undefined; } // ">50k" is not a quote
  // Cells past the header's count would be dropped: they join the last one.
  override table(src: string) {
    // marked pads every row to the header's width, so cells are columns times rows whatever the length: counted before it builds any.
    // Once over, every later table is as typed, and nothing is counted again.
    if (this.cells > MAX_CELLS) return undefined;
    const delimiter = /^[^\n]*\n([ \t|:-]+)(?:\n|$)/.exec(src)?.[1];
    const columns = delimiter?.match(/-+/g)?.length ?? 0;
    if (columns && (this.cells += columns * (src.split(/\n[ \t]*(?:\n|$)/, 1)[0].split('\n').length - 1)) > MAX_CELLS) return undefined;
    const t = super.table(src);
    if (!t) return t;
    const lines = chomp(t.raw).split('\n').slice(2);
    t.rows.forEach((row, i) => {
      const cells = cellsOf(lines[i] ?? '');
      const last = row.at(-1);
      if (!last || cells.length <= row.length) return;
      last.text = cells.slice(row.length - 1).join(' | ');
      last.tokens = this.lexer.inline(last.text);
    });
    return t;
  }
}

/** The caps on what is parsed; past any of them the text shows as typed. The lexer's cost grows with the square of the length and of the
 * marks, and marked reads the rest of a message again at every level of nesting. ponytail: an honest answer is a few thousand characters
 * with a few dozen marks. */
const TOO_LONG = 20_000; // characters
const TOO_MANY_MARKS = 1_000; // characters in runs of *, _ or ~ that can mark something
/** A run that can mark: any of * or ~, and of _ one without a letter or digit on some side (snake_case marks nothing). */
const RUNS = /\*+|~+|(?<![\p{L}\p{N}_])_+|(?<!_)_+(?![\p{L}\p{N}_])/gu;
/** A line opening more than 40 lists or quotes. */
const DEEP = /^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|>[ \t]*){41}/m;
/** Table cells built for one message; a table past it is as typed. */
const MAX_CELLS = 5_000;
/** Nesting drawn or copied as Markdown; deeper shows as typed. */
export const MAX_DEPTH = 20;

/** Nothing typed in a message may end or change a bidi run: that would undo the isolate around a link and swap addresses. Embeddings,
 * overrides and isolates go. Separators (of paragraphs, and of segments but tab) and line separator and form feed become a space, so
 * words do not join. A newline stays. */
// eslint-disable-next-line no-control-regex -- the control characters are what is removed
export const clean = (s: string) => s.replace(/[\u202A-\u202E\u2066-\u2069]/g, '').replace(/[\u000B\u000C\u001C-\u001F\u0085\u2028\u2029]/g, ' ');

export function lex(source: string): Token[] {
  const text = clean(source); // here once, so the screen, the copy and the links agree
  const asTyped: Token[] = [{ type: 'paragraph', raw: text, text, tokens: [{ type: 'text', raw: text, text }] }];
  if (text.length > TOO_LONG || DEEP.test(text) || (text.match(RUNS)?.join('').length ?? 0) > TOO_MANY_MARKS) return asTyped;
  // Deep nesting overflows the lexer's stack.
  try {
    const tokenizer = new Strict();
    const lexer = new Lexer({ gfm: true, breaks: true, tokenizer });
    // Keeps the leading spaces of a paragraph's lines. Not an override of `paragraph`: marked rejoins a cut paragraph only when that method is its own.
    tokenizer.rules = { ...tokenizer.rules, other: { ...tokenizer.rules.other, leadingSpaceTabGlobal: /(?!)/g } };
    return lexer.lex(text);
  } catch { return asTyped; }
}

const INVISIBLE = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;
/** A label as it reads: line breaks and runs of space as one, invisible characters out. */
const visible = (s: string) => s.replace(/\s+/g, ' ').replace(INVISIBLE, '').trim();
/** An address as shown when not opened by us: nothing invisible in it can reorder or hide it. */
export const shownHref = (href: string) => href.replace(INVISIBLE, encodeURIComponent);
export const blank = (s: string) => !visible(s);
/** Newlines off the end. The lookbehind keeps a long run of them linear. */
export const chomp = (s: string) => s.replace(/(?<!\n)\n+$/, '');
// "。" is a dot, as URL reads it, unless it touches Japanese, Chinese and the like: there it ends a sentence.
const IDEO_DOT = new RegExp(`(?<=[\\p{L}\\p{N}-])(?<!${CJK.source})。(?!${CJK.source})(?=\\p{L})`, 'gu');
/** A host as compared: "www." and the root's dot name the same site. */
const siteOf = (hostname: string) => hostname.replace(/^www\./, '').replace(/\.$/, '');
/** Punctuation, brackets and symbols around a label are not part of the name in it. The lookbehind keeps a long run linear. */
const OUTER = /^[\p{P}\p{S}\s]+|(?<![\p{P}\p{S}\s])[\p{P}\p{S}\s]+$/gu;
const SITE = /^(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?::\d+)?(?:[/?#]\S*)?$/iu;
const FILE = /\.(?:js|ts|json|pdf|txt|html|css|md)$/i; // "Node.js", "report.pdf"
/** The sites a label says it goes to: all of it a site, or an address inside it. */
function sitesIn(label: string): string[] {
  const s = visible(label.normalize('NFKC').replace(IDEO_DOT, '.'));
  const whole = SITE.exec(s.replace(OUTER, ''))?.[1];
  const found = [...s.matchAll(/(?:https?:\/\/|www\.)(\[[^\]\s]{0,45}\]|[^\s/?#:]+)/giu)].map((m) => m[1]);
  if (whole && !FILE.test(whole)) found.push(whole);
  return found.map((h) => { try { return siteOf(new URL(`https://${h}`).hostname); } catch { return h; } });
}
const related = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
const short = (s: string) => s.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');

/** null unless http or https. `goes`: the text names another site, or the address carries a user name. `data`: a long query or hash.
 * `bare`: the text already is the site it opens, so no second address. */
export function linkOf(href: string, label: string) {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const site = siteOf(u.hostname);
  const warn = u.username || u.password || sitesIn(label).some((s) => !related(s, site)) ? 'goes' as const : u.search.length + u.hash.length > 40 ? 'data' as const : null;
  const said = label.trim(); // as typed: an invisible character in it is never "the site itself"
  const origin = `${u.protocol}//${u.host}`;
  // A label with an invisible character in it may read as another address. A typed address is its own only when the host follows the scheme.
  const bare = !warn && (blank(said) || (visible(said) === said && (short(said).toLowerCase() === short(u.host) || short(said) === short(u.href) || (said === href && href.toLowerCase().startsWith(origin) && /^[/?#]/.test(href.slice(origin.length))))));
  return { href: u.href, host: u.host, rest: (u.pathname + u.search + u.hash).replace(/^\/$/, ''), warn, bare };
}

/** `&amp;` as written in a link's address, except inside <...> or a bare address, which are taken as they are. */
export const hrefOf = (t: Tokens.Link) => ((t as { autolink?: boolean }).autolink ? t.href : t.href.replace(/&amp;/g, '&'));

/** A link's or an image's text as drawn inside a link's label or copied: marks gone. */
export function words(tokens: Token[], inLink = false, d = 0): string {
  return tokens.map((t) => {
    if (d > MAX_DEPTH) return t.raw;
    switch (t.type) {
      // The raw text: marked's own `text` rewrites & when a numeric entity is near.
      case 'text': return t.tokens ? words(t.tokens, inLink, d + 1) : t.raw;
      case 'escape': case 'codespan': return t.text as string;
      case 'br': return '\n';
      case 'strong': case 'em': case 'del': return words(t.tokens ?? [], inLink, d + 1);
      case 'image': return t.title ? t.raw : inLink ? (t.text as string) : `${t.text || 'no name'} (${shownHref(t.href)})`;
      case 'link': {
        if (inLink || t.title) return t.raw;
        const label = words(t.tokens ?? [], true, d + 1);
        const l = linkOf(hrefOf(t as Tokens.Link), label);
        if (!l) return t.raw;
        if (blank(label)) return l.href;
        return (t as { autolink?: boolean }).autolink || label === l.href ? label : `${label} (${l.href})`;
      }
      default: return t.raw;
    }
  }).join('');
}

const info = (t: Token) => ((t as Tokens.Code).lang ?? '').trim();
export const isDraft = (t: Token) => t.type === 'code' && info(t).split(/\s+/)[0].toLowerCase() === 'answer';
/** A fence's first line is a mark when it holds one word (a language); more than that is someone's words, shown as typed. */
export const isCode = (t: Token) => t.type === 'code' && /^[\w+#.-]*$/.test(info(t));

/** The draft as shown and as copied: blank ends off, a bold pair around whole words removed, nothing else. */
export function draftOf(t: Tokens.Code) {
  const lines = t.text.split('\n'); // CRLF is already LF: the lexer does that
  let from = 0, to = lines.length;
  while (from < to && !lines[from].trim()) from++;
  while (to > from && !lines[to - 1].trim()) to--;
  return lines.slice(from, to).join('\n').replace(/(?<![\p{L}\p{N}*/])\*\*(?=[^\s*])([^*\n]*?[^\s*])\*\*(?![\p{L}\p{N}*/])/gu, '$1');
}

/** Whether a fenced block has had its closing line. */
export function closed(t: Tokens.Code) {
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(t.raw)?.[1];
  return !!fence && new RegExp(`\\n {0,3}${fence[0]}{${fence.length},}[ \\t]*\\n*$`).test(t.raw);
}

/** A list item's own number and its mark ("." or ")"). */
export const numberOf = (item: Tokens.ListItem) => /^\s*(\d{1,9})([.)])/.exec(item.raw);

function copied(tokens: Token[], drafts: boolean, d: number): string {
  return tokens.map((t) => {
    if (d > MAX_DEPTH) return t.raw;
    switch (t.type) {
      case 'space': return '';
      case 'paragraph': case 'heading': return words(t.tokens ?? []);
      case 'text': return words([t]);
      case 'code': return drafts && isDraft(t) ? draftOf(t as Tokens.Code) : isDraft(t) || isCode(t) ? (t.text as string) : chomp(t.raw);
      case 'blockquote': return copied(t.tokens ?? [], false, d + 1);
      case 'list': return (t as Tokens.List).items.map((item) => {
        const n = numberOf(item);
        // The checkbox is part of its line; a list within goes under it, indented.
        const parts = item.tokens.map((x) => (x.type === 'list' ? `  ${copied([x], drafts, d + 1).replace(/\n/g, '\n  ')}` : copied([x], drafts, d + 1)));
        return (n ? `${n[1]}${n[2]} ` : '- ') + parts.reduce((all, part, i) => (!part ? all : !all ? part : all + (item.tokens[i - 1]?.type === 'checkbox' ? '' : '\n') + part), '');
      }).join('\n');
      case 'table': return [(t as Tokens.Table).header, ...(t as Tokens.Table).rows].map((row) => row.map((c) => words(c.tokens)).join('\t')).join('\n');
      default: return chomp(t.raw);
    }
  }).filter(Boolean).join('\n\n');
}

/** The message's words without its marks. `drafts`: ```answer blocks are read as their cards. */
export const plain = (text: string, { drafts = false }: { drafts?: boolean } = {}) => copied(lex(text), drafts, 0);
