/* eslint-disable @typescript-eslint/no-explicit-any -- guards over parsed JSON, and a replacer's groups */
// Pure redaction (no I/O). Rules: design 4A Redaction + 12b. Every quantifier is bounded; lines are capped at 4,000 chars first.
const HIDDEN = '[hidden]';
const CAP = 4000;
const ALLOW = new Set(['SHA', 'UTF', 'ISO', 'RFC', 'CVE', 'TLS', 'HTTP', 'COVID', 'ES', 'PEP']);
const DATE_LIKE = /(?:^|\D)(?:19|20)\d\d[-/.](?:\d\d|(?:19|20)\d\d)(?:\D|$)/;
const SECRET_WORD = 'secret(?:[_-]?key)?|token|passw(?:or)?d|pwd|api[_-]?key|private[_-]?key|access[_-]?key|auth|authorization|credentials?|passphrase';

// htpasswd: `-b` puts the password on the command line; `-n` means no file argument. Words end at an unquoted `, #, >, |, & or ; (and at a digit-prefixed redirect like 2>).
function hideHtpasswd(m: string): string {
  const words: { t: string; at: number }[] = [];
  let i = 0;
  scan: while (i < m.length) {
    while (i < m.length && /\s/.test(m[i]!)) i++;
    const at = i;
    let q = '';
    for (; i < m.length; i++) {
      const c = m[i]!;
      if (q) { if (c === q) q = ''; continue; }
      if (c === "'" || c === '"') { q = c; continue; }
      if (/\s/.test(c)) break;
      if ('`#>|&;'.includes(c)) {
        if (c === '>' && /^\d+$/.test(m.slice(at, i)) && at < i) { i = at; }
        if (i > at) words.push({ t: m.slice(at, i), at });
        break scan;
      }
    }
    if (i > at) words.push({ t: m.slice(at, i), at });
  }
  words.shift(); // the command itself
  const pos: { t: string; at: number }[] = [];
  let flags = '';
  for (let j = 0; j < words.length; j++) {
    const w = words[j]!;
    if (/^-\w+$/.test(w.t)) { flags += w.t; if (/[Cr]$/.test(w.t)) j++; } else pos.push(w);
  }
  if (!/b/.test(flags)) return m;
  const want = /n/.test(flags) ? 2 : 3;
  const pw = pos[want - 1];
  if (pw === undefined || /^\[hidden\]/.test(pw.t)) return m;
  return m.slice(0, pw.at) + HIDDEN + m.slice(pw.at + pw.t.length);
}

type Rule = [RegExp, string | ((m: string, ...g: any[]) => string)];
// One rule per line: the tests delete each in turn to prove its table row goes red.
// ponytail: names/addresses are not pattern-matchable (design 12); `DCR4064`, `DCR 4064`, `1-800-555-0199` are known misses. Upgrade: an NER pass.
const RULES: Rule[] = [
  [/\b[a-z][a-z0-9+.-]{0,15}:\/\/[^\s/@]{1,200}@\S{0,300}/gi, HIDDEN], // URL with credentials (before email)
  [/\b[\w.+-]{1,64}(?:@|%40|\s?\[at\]\s?)[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}\b/gi, HIDDEN], // email
  [/\b(?:Bearer|Basic)\s+[\w.~+/=-]{4,500}/gi, HIDDEN],
  [/([?&][\w-]{0,30}(?:token|key|secret|sig|auth)[\w-]{0,30}=)[^&\s]{1,300}/gi, `$1${HIDDEN}`],
  [/\b(?:sk-[A-Za-z0-9_-]{16,200}|gh[pousr]_[A-Za-z0-9]{20,100}|github_pat_\w{20,100}|xox[bp]-[\w-]{10,100}|AKIA[0-9A-Z]{16}|eyJ[\w-]{8,500}\.[\w-]{8,500}\.[\w-]{8,500})/g, HIDDEN], // token shapes
  // secret word must END the key (so max_tokens, Co-Authored-By stay); value hidden to end of line
  [new RegExp(`(\\\\?["']?\\b[\\w.-]{0,40}(?:${SECRET_WORD})\\\\?["']?\\s{0,3}[:=]\\s{0,3})(?=\\S)[^\\n]*`, 'gi'), `$1${HIDDEN}`],
  // `pass` alone only with `=` and only as a whole key or after `_`/`-` (PASS=, PWA_PASS=; not bypass=, passed=, compass=); `Pass: 12 tests` stays
  [/((?<![\w])(?:[\w.-]{0,40}[_-])?pass["']?\s{0,3}=\s{0,3})(?=\S)[^\n]*/gi, `$1${HIDDEN}`],
  // command-line passwords: the value after the flag, quoted or bare. `-p` alone, `-P <port>` and `--password-stdin` stay.
  // from the first client word to the end of the line (one match, so linear): every `-pX` after it
  [/\b(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump|mariadb-admin)\b[^\n]*/g, (m) => m.replace(/(\s-p)(?=\S)(?:'[^'\n]{0,300}'|"[^"\n]{0,300}"|\S{1,300})/g, `$1${HIDDEN}`)],
  [/(--passw(?:or)?d\s{1,5})(?![\s-])(?:'[^'\n]{0,300}'|"[^"\n]{0,300}"|\S{1,300})/gi, `$1${HIDDEN}`],
  [/(\bsshpass\b[^\n]{0,200}?\s-p\s{0,5})(?![\s-])(?:'[^'\n]{0,300}'|"[^"\n]{0,300}"|\S{1,300})/g, `$1${HIDDEN}`],
  [/(\bredis-cli\b[^\n]{0,200}?\s(?:-a|--pass|AUTH)\s{1,5})(?![\s-])(?:'[^'\n]{0,300}'|"[^"\n]{0,300}"|\S{1,300})/g, `$1${HIDDEN}`],
  [/(\bcurl\b[^\n]{0,200}?\s(?:-u\s{0,5}|--user\s{1,5})['"]?[^\s:'"]{0,100}:)(?=[^\s'"])[^\s'"]{1,300}/g, `$1${HIDDEN}`], // curl -u user:pass, -uuser:pass, -u :pass
  [/(^\s{0,10}(?:redis\s)?[\w.[\]:-]{0,60}>\s{0,3}AUTH\s{1,5})(?![\s-])\S{1,300}(?:\s{1,5}(?![\s-])\S{1,300})?/gi, `$1${HIDDEN}`], // redis shell: AUTH [user] pass
  [/(\b(?:docker|podman|helm)\b[^\n]{0,200}?\blogin\b[^\n]{0,200}?\s-p\s{1,5})(?![\s-])(?:'[^'\n]{0,300}'|"[^"\n]{0,300}"|\S{1,300})/g, `$1${HIDDEN}`],
  [/(\bmongo(?:sh|dump|restore|export|import|stat|top|files)?\b[^\n]{0,200}?\s-p\s{1,5})(?![\s-])(?:'[^'\n]{0,300}'|"[^"\n]{0,300}"|\S{1,300})/g, `$1${HIDDEN}`],
  [/\bhtpasswd\b[^\n]{0,500}/g, hideHtpasswd], // htpasswd -b [file] user PW (no file with -n); words counted up to the first > | & ;
  [/\b[\w-]{1,63}\.(?:internal|local|lan|corp|intra)\b|\b[\w.-]{1,100}\.amazonaws\.com\b|\b[\w.-]{1,100}\.rds\.[\w.-]{1,100}/gi, HIDDEN], // hostnames
  [/(?<![\w/.-])([A-Za-z]{2,10})[-_]\d{3,}(?![A-Za-z0-9])/g, (m, p) => (ALLOW.has(p.toUpperCase()) ? m : HIDDEN)], // ticket id
  [/(?<![\d.])(?<!\b(?:version|v)\s{0,2})(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/gi, (m) => (m.split('.').every((n) => +n < 256) && !m.startsWith('127.') ? HIDDEN : m)], // IPv4
  [/(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}:?){0,6}(?![\w:])/gi, (m) => (/\d/.test(m) && !/\d{2}:\d{2}:\d{2}/.test(m) ? HIDDEN : m)], // IPv6
  [/(?<![\w-])(?:\+\d{10,15}|\+\d{1,3}[ .-]?(?:\(\d{1,4}\)|\d{1,4})(?:[ .-]\d{1,4}){1,4}|(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}|\d{10})(?![\w-])/g, (m) => (DATE_LIKE.test(m) || m.replace(/\D/g, '').length < 8 ? m : HIDDEN)], // phone + guard
];

export function redactLine(line: string): string {
  let s = line.slice(0, CAP);
  if (!s.startsWith('/') && /^[A-Za-z0-9+/=]{40,4000}$/.test(s.trim())) return HIDDEN; // base64 run line
  for (const [re, to] of RULES) s = s.replace(re, to as string);
  // what is left of `user@host / password` once the email is hidden, on a line that names a login
  if (/passw|login|cred/i.test(line)) {
    s = s.replace(/(\[hidden\]`?\s{0,3}[/:]\s{0,3}`?)(?!\[hidden\])[^\s`|]{1,200}/g, `$1${HIDDEN}`);
    s = s.replace(/(\[hidden\]`?\s{0,3}[/:]\s{0,3}`?\[hidden\]`?\s{1,3}`?)(?!\[hidden\])[^\s`|)]{1,200}/g, `$1${HIDDEN}`);
  }
  if (/passw|cred/i.test(line)) s = hideProseSecrets(s);
  return s;
}

// A backticked token that looks like a credential (8+ chars, lower and upper case, a digit or symbol) within about twelve words after `passw`/`cred`.
function hideProseSecrets(s: string): string {
  const spans = new Map<number, number>();
  for (const k of s.matchAll(/passw|cred/gi)) {
    const rest = s.slice(k.index!, k.index! + 260);
    for (const t of rest.matchAll(/`([^`\n]{8,200})`/g)) {
      const v = t[1]!;
      const gap = rest.slice(0, t.index!).split(/\s+/).length - 1;
      if (gap > 13 || !/[a-z]/.test(v) || !/[A-Z]/.test(v) || !/[\d\W_]/.test(v) || /[\s/]/.test(v)) continue;
      spans.set(k.index! + t.index! + 1, k.index! + t.index! + 1 + v.length);
    }
  }
  for (const [a, b] of [...spans].sort((x, y) => y[0] - x[0])) s = s.slice(0, a) + HIDDEN + s.slice(b);
  return s;
}

export const redactPath = (path: string): string => path.split('/').map(redactLine).join('/');

const PEM_BEGIN = /-----BEGIN (?:[A-Z ]{0,30}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
const PEM_END = /-----END [A-Z ]{0,30}-----/;

// Context a line needs beyond itself: inside a private-key block, and the secret columns of the markdown table it sits in.
// `prev` is the previous line when it held a pipe (a candidate header row).
type LineState = { inKey: boolean; cols: number[] | null; body: boolean; prev: string | null };
export const newLineState = (): LineState => ({ inKey: false, cols: null, body: false, prev: null });

const SECRET_HEADER = new RegExp(`(?:${SECRET_WORD.split('[_-]?').join('[_\\s-]?')})(?:\\s{0,3}\\([^)]{0,40}\\))?[^\\w]{0,6}$`, 'i');
// outer pipes off, split on unescaped pipes; `pre`/`post` hold what was cut so a row can be put back together
function splitRow(line: string): { pre: string; cells: string[]; post: string } {
  let a = 0;
  while (a < line.length && (line[a] === ' ' || line[a] === '\t')) a++;
  if (line[a] === '|') a++;
  let b = line.length;
  while (b > a && (line[b - 1] === ' ' || line[b - 1] === '\t')) b--;
  if (b > a && line[b - 1] === '|' && line[b - 2] !== '\\') b--;
  return { pre: line.slice(0, a), cells: line.slice(a, b).split(/(?<!\\)\|/), post: line.slice(b) };
}
const isSeparator = (cells: string[]): boolean => cells.every((c) => /^\s{0,20}:?-{1,200}:?\s{0,20}$/.test(c));

const resetTable = (st: LineState): void => { st.cols = null; st.body = false; st.prev = null; };
// A line hidden whole (inside or opening a key block); a line past the cap is marked as cut.
const hiddenLine = (raw: string): string => (raw.length > CAP ? `${HIDDEN} [line cut]` : HIDDEN);

// Advances the table state past `raw`. Cheap: only lines holding a pipe are split.
function tableStep(st: LineState, raw: string): void {
  if (!raw.includes('|')) { resetTable(st); return; }
  if (st.cols === null && st.prev !== null && raw.includes('-')) {
    const sep = splitRow(raw).cells;
    if (isSeparator(sep)) {
      const hdr = splitRow(st.prev).cells;
      const cols = hdr.flatMap((c, i) => (SECRET_HEADER.test(c.replace(/[*`]/g, '').trim()) ? [i] : []));
      st.cols = cols.length ? cols : null;
      st.body = true;
      st.prev = null;
      return;
    }
  }
  st.prev = raw;
}

// A key/value row: the first cell names a secret, so every cell after it is the value.
const isKeyCell = (c: string | undefined): boolean => c !== undefined && SECRET_HEADER.test(c.replace(/[*`_]/g, '').trim());

function hideCells(line: string, cols: number[] | null): string {
  const { pre, cells, post } = splitRow(line);
  const hide = new Set(cols ?? []);
  if (isKeyCell(cells[0])) for (let i = 1; i < cells.length; i++) hide.add(i);
  cols = [...hide];
  let hit = false;
  for (const i of cols) {
    const c = cells[i];
    if (c !== undefined && c.trim() !== '') { cells[i] = `${c.slice(0, c.length - c.trimStart().length)}${HIDDEN}${c.slice(c.trimEnd().length)}`; hit = true; }
  }
  return hit ? pre + cells.join('|') + post : line;
}

// One line in context. `text: false` only advances the state (what search does for the lines before a match).
// Hidden whole: a key block's lines. A line past 4,000 chars is cut at its last whitespace, hidden-cell and redacted, and marked.
export function stepLine(st: LineState, raw: string, text = true): string {
  const wasTable = st.cols, wasBody = st.body;
  if (st.inKey) {
    if (PEM_END.test(raw)) st.inKey = false;
    return hiddenLine(raw);
  }
  const b = PEM_BEGIN.exec(raw); // on the raw line, past the 4,000 cap too
  if (b) {
    st.inKey = !PEM_END.test(raw.slice(b.index + b[0].length));
    resetTable(st);
    return hiddenLine(raw);
  }
  tableStep(st, raw);
  if (!text) return '';
  const long = raw.length > CAP;
  let line = long ? cutAt(raw, CAP) : raw;
  if (wasBody && raw.includes('|')) line = hideCells(line, wasTable);
  return (long ? redactLine(line) + ' [line cut]' : redactLine(line));
}

export function redactLines(lines: string[]): string[] {
  const st = newLineState();
  return lines.map((raw) => stepLine(st, raw));
}

export function cutAt(line: string, max: number): string {
  if (line.length <= max) return line;
  for (let i = max; i > 0; i--) if (/\s/.test(line[i]!)) return line.slice(0, i);
  return line.slice(0, max);
}
