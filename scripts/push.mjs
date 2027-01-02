// The only way to push from the maintainer's machine (CONTRIBUTING.md, "Push and open a pull request"):
//   node scripts/push.mjs [--dry-run] [--replace] [--seen <file or folder/>]... <branch>
//   node scripts/push.mjs <commit, branch or tag>:<refs/heads/... or refs/tags/...> ...      :refs/heads/<name> deletes
// --replace is for a rebased branch. main only ever moves forward, and a tag on GitHub stays as it is.
//   node scripts/push.mjs --check <revision>      checks, pushes nothing
//
// This repository is public, so everything pushed is public at once and for good: every commit, not only the last state.
// Before a push, each commit GitHub does not have yet is read (added lines, file names, message, author) for private data:
// home paths, this machine's and the tailnet's names, emails, phone numbers, keys, and any text of the live database.
// The words to look for are read at that moment, kept in memory only, and never printed.
// Whatever stops the check (no database, an error, a timeout) also stops the push.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';

/** Words in a row that count as copied from the live database: fewer for the user's own words and job titles, as chance repeats (measured on past releases) are rare there. */
const RUN = 7, OWN = 5;
const LIMIT_MS = 10 * 60_000;
/** What stops a push with words that are safe to print. Any other error may quote what it was reading. */
class Refused extends Error {}
/** Companies of the job list that the app itself has to name. */
const NAMED = new Set(['Microsoft', // the vendor in the names of certifications
  'BambooHR']); // a site whose forms the extension fills

/** What half of all posts and forms say in the same words, so it tells nothing of any of them. Add one only when several employers write it, or any interviewer would ask it. */
const PLAIN = ['be authorized to work in the us without', 'be authorized to work in the u s without', 'authorized to work in the us for any employer', 'authorized to work in the u s for any employer',
  'why are you interested in this role'].map((t) => ` ${t} `);

/** What looks private by its form alone. `ok`: made up or public by design, each with its reason. */
const FORMS = [
  { what: 'a home folder', find: /(?:\/|\\+)(?:home|Users)(?:\/|\\+)([A-Za-z][\w.-]*)/g,
    ok: (m) => /^(u|alex|alexer|alex-x|friend|you|me|user|name)$/.test(m[1]) // made-up people in tests
      || /^(runner|Shared)$/.test(m[1]) }, // GitHub's own machines; a macOS system folder
  { what: 'an email address', find: /(?<![\w.%+-])[\w.%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![\w-])/g,
    ok: (m) => /(^|\.)(example(\.\w+)?|test|invalid|localhost)$/i.test(m[1]) // names set aside for examples
      || /^(x\.io|y\.io|b\.c|c\.d|y\.z)$/i.test(m[1]) // the made-up people of the older tests
      || /\.(js|ts|mjs|json|md)$/i.test(m[1]) // a package file, as in ng@b.js
      || /(^|[\w.%+-])(git|noreply)@/i.test(m[0]) }, // git@github.com, no-reply senders
  { what: 'a phone number', find: /(?<![\w.-])(?:\+?1[-. ]?)?(?:\(\d{3}\)[\s\p{Pd}./]{0,3}|\d{3}[ \u00a0\p{Pd}./]{1,3})\d{3}[ \u00a0\p{Pd}./]{1,3}\d{4}(?![\w-])|(?<![\w.])\+\d{10,15}(?!\d)|(?<![\w.])\+\d{1,3}(?:[ \u00a0-]\(?\d{2,4}\)?){3,4}(?![\w-])/gu,
    ok: (m) => /555\D?\d{4}$|^\D*1?\D*555|^\+44 20 7946 0/.test(m[0]) }, // numbers set aside for fiction, in America and in London
  { what: 'a tailnet name', find: /(?<![a-z0-9.-])(?:[a-z0-9-]+\.)+ts\.net\b/gi, ok: (m) => /(^|\.)example\.ts\.net$/i.test(m[0]) },
  { what: 'a tailnet address', find: /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?![\d.])/g,
    ok: (m) => /^100\.(64\.0\.[01]|127\.255\.255)$/.test(m[0]) }, // the ends of the range, in tests of what is private
  { what: 'a key or token', find: new RegExp([
    'gh[pousr]_\\w{30,}', 'github_pat_\\w{30,}', '(?<![\\w-])sk-[\\w-]{20,}', 'xox[abprs]-[\\w-]{10,}', 'AKIA[0-9A-Z]{16}', 'AIza[\\w-]{35}', 'npm_\\w{36}', 'tskey-[\\w-]{10,}',
    'eyJ[\\w-]{15,}\\.eyJ[\\w-]{15,}\\.[\\w-]{10,}', '-----BEGIN [A-Z ]*PRIVATE KEY-----',
  ].join('|'), 'g'), ok: () => false },
];

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
/** What is no word of its own: tags, and escapes in HTML and in strings. */
const NOISE = /<\/?[a-z][^<>\n]{0,200}>|&#?\w{1,8};|\\u[0-9a-f]{4}|\\[nrt]/gi;
/** The words of a text, lower case. */
const wordsOf = (text, lower = true) => [...text.replace(NOISE, (m) => ' '.repeat(m.length)).matchAll(WORD)].map((m) => ({ w: (lower ? m[0].toLowerCase() : m[0]).normalize('NFC'), at: m.index }));
/** git in `root`; replaced and grafted objects are not what is sent, so they are not what is read. */
const git = (root, args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } });
const list = (out, by = '\n') => out.toString().split(by).filter(Boolean);

/** Objects by id, in one git process. */
function objects(root, oids) {
  const ids = [...new Set(oids)];
  const all = new Map();
  if (!ids.length) return all;
  const out = git(root, ['cat-file', '--batch'], `${ids.join('\n')}\n`);
  let at = 0;
  for (const id of ids) {
    const start = out.indexOf(10, at) + 1;
    const head = out.toString('latin1', at, start - 1).split(' ');
    if (head.length !== 3) throw new Error(`git has no object ${id}`);
    at = start + Number(head[2]) + 1;
    all.set(id, out.subarray(start, at - 1));
  }
  return all;
}

const typeOf = (root, rev) => git(root, ['cat-file', '-t', rev]).toString().trim();
/** The files of a commit: [id, path]. */
const filesOf = (root, rev) => list(git(root, ['ls-tree', '-r', '-z', rev]), '\0').map((e) => e.split('\t')).filter(([meta]) => meta.split(' ')[1] === 'blob').map(([meta, ...path]) => [meta.split(' ')[2], path.join('\t')]);

/** Everything `revs` would make public that `known` has not: [{ where, text, old?, binary? }], `old` being the lines that were there before. A file that `main` has as it is, is public, and so is a file name of `main`. */
export function added(root, revs, known, main) {
  const onMain = main ? filesOf(root, main) : [];
  const there = new Set(onMain.map(([oid]) => oid));
  const not = known.length ? ['--not', ...known] : [];
  const commits = list(git(root, ['rev-list', '--reverse', ...revs, ...not]));
  const parts = [], files = [];
  for (let rev of revs) {
    let type = typeOf(root, rev);
    for (; type === 'tag'; type = typeOf(root, rev)) { // a tag can name another tag
      const raw = git(root, ['cat-file', 'tag', rev]).toString();
      const end = raw.indexOf('\n\n');
      parts.push({ where: `tag ${rev.slice(0, 10)}, its message`, text: `${/^tag (.*)$/m.exec(raw)?.[1]}\n${raw.slice(end + 2)}` }, { where: `tag ${rev.slice(0, 10)}, its tagger`, text: raw.slice(0, end), people: true });
      rev = /^object (\w+)$/m.exec(raw)[1];
    }
    if (type !== 'commit') throw new Refused('a tag of a file or a folder is not pushed');
  }
  for (const c of commits) {
    const short = c.slice(0, 10);
    const raw = git(root, ['cat-file', 'commit', c]).toString();
    const end = raw.indexOf('\n\n');
    // A merged signed tag leaves its whole text in the head of the commit.
    const head = raw.slice(0, end);
    parts.push({ where: `commit ${short}, its message`, text: raw.slice(end + 2) }, { where: `commit ${short}, its author fields`, text: head, people: true },
      { where: `commit ${short}, its other fields`, text: head.replace(/^(author|committer|tree|parent|gpgsig.*|[ ]?tagger)\b.*$/gm, '') });
    const parent = /^parent (\w+)$/m.exec(head)?.[1];
    const out = list(git(root, ['diff-tree', '-r', '-z', '-M', '--no-commit-id', ...(parent ? [parent, c] : ['--root', c])]), '\0');
    for (let i = 0; i < out.length; i += 2) {
      const [was, mode, from, oid, state] = out[i].slice(1).split(' ');
      if (/^[RC]/.test(state)) i++; // the old name comes first
      if (state !== 'D') files.push({ path: out[i + 1], oid: mode === '160000' || there.has(oid) ? null : oid, from: /^(0+|160000)$/.test(was) ? null : from, short });
    }
  }
  const blobs = objects(root, files.flatMap((f) => [f.oid, f.from].filter(Boolean)));
  const seen = new Set(onMain.map(([, path]) => path));
  for (const { path, oid, from, short } of files) {
    if (!seen.has(path)) parts.push({ where: `commit ${short}, a file name`, text: path, file: path });
    seen.add(path);
    if (!oid) continue;
    const data = blobs.get(oid);
    const binary = data.includes(0);
    const read = (b) => b.toString(binary ? 'latin1' : 'utf8');
    parts.push({ path, where: `commit ${short}`, text: read(data), old: from ? new Set(read(blobs.get(from)).split('\n')) : undefined, binary });
  }
  return { commits, parts };
}

/** Leaf texts of a database value, each with the key it is under: JSON is read, as its quotes and escapes are not in the text as written. */
function* leaves(value, key = '') {
  if (typeof value === 'string' && /^\s*[[{]/.test(value)) { try { value = JSON.parse(value); } catch { /* plain text */ } }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) yield* leaves(v, Array.isArray(value) ? key : k);
  else if (typeof value === 'string' || typeof value === 'number') yield [String(value), key];
}

/** Columns whose short values count too, each as a whole: who the user is, what they answered, where they apply. */
const SHORT = { profile: ['apply_json'], saved_answers: ['answer'], career: ['career_json'], jobs: ['url', 'notes'], rounds: ['people_json', 'notes'] };
/** Tables and columns of the user's own words, and job titles. */
const MINE = /^(profile|career|resumes|resume_drafts|sent_resumes|rounds|skill_list)\.|^(saved_answers\.answer|jobs\.(notes|url|follow_up_reason)|rating_events\.note|search_hits\.title|job_posts\.title)$/;
/** Columns that hold a form as it was sent: what the user answered is theirs, the questions are the employer's. */
const FORM = /^(apply_runs\.fields_json|sent_forms\.form_json)$/;
/** The words of a form's questions: anyone who opens the form reads them, and a rule about a question is tested with its words. */
const asked = (rows) => rows.filter(({ table, column }) => FORM.test(`${table}.${column}`)).flatMap(({ v }) => [...leaves(v)].filter(([, key]) => key === 'label').map(([text]) => ` ${wordsOf(text).map((x) => x.w).join(' ')} `));
/** Columns that must hold something, or the word list cannot be right and nothing is pushed. */
const NEEDED = [['profile', 'resume_text'], ['profile', 'apply_json'], ['career', 'career_json'], ['saved_answers', 'answer'], ['jobs', 'url'], ['runs', 'output_json']];

/** What is private on this machine, read now: { names, exact, short, texts() }. Throws when any of it cannot be read. */
export function live(home = homedir()) {
  const root = join(home, '.job-hunt');
  const files = ['', ...readdirSync(root)].map((d) => join(root, d, 'jobs.sqlite')).filter((f) => existsSync(f));
  if (!files.length) throw new Refused('no live database');
  const rows = [];
  for (const file of files) {
    const db = new DatabaseSync(`file:${encodeURI(file)}?mode=ro`, { readOnly: true, timeout: 10_000 });
    try {
      for (const { name: table } of db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all())
        for (const { name: column, type } of db.prepare(`pragma table_info("${table}")`).all()) {
          if (type.toUpperCase() !== 'TEXT') continue;
          for (const { v } of db.prepare(`select distinct "${column}" v from "${table}" where "${column}" <> ''`).iterate()) rows.push({ table, column, v });
        }
    } finally { db.close(); }
  }
  for (const [table, column] of NEEDED) if (!rows.some((r) => r.table === table && r.column === column)) throw new Refused(`the live database has nothing in ${table}.${column}`);
  const net = JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }));
  const machines = [net.Self, ...Object.values(net.Peer ?? {})];
  if (!net.Self?.HostName || !net.MagicDNSSuffix) throw new Refused('tailscale does not say the tailnet name');
  const names = [hostname(), net.MagicDNSSuffix.split('.')[0], ...machines.flatMap((m) => [m.HostName, m.DNSName?.split('.')[0]])].filter((n) => n && n !== 'localhost');
  const secrets = existsSync(join(home, '.secrets')) ? [...readFileSync(join(home, '.secrets'), 'utf8').matchAll(/=\s*["']?([^\s"'#]{12,})/g)].map((m) => m[1]) : [];
  const apply = JSON.parse(rows.find((r) => r.table === 'profile' && r.column === 'apply_json').v);
  return {
    asked: asked(rows),
    user: userInfo().username,
    companies: new Set(rows.flatMap(({ table, column, v }) => (['search_hits.company', 'jobs.client_override'].includes(`${table}.${column}`) ? [v] : table === 'runs' && column === 'output_json' ? [companyIn(v)] : [])).filter((v) => v?.length >= 4 && !NAMED.has(v)).map((v) => wordsOf(v, false).map((x) => x.w).join(' '))),
    exact: [...[apply.email, apply.phone?.replace(/\D/g, '').slice(-10)].map((v) => [v, "the user's email or phone"]), ...secrets.map((v) => [v, 'a key from ~/.secrets']), ...machines.flatMap((m) => m.TailscaleIPs ?? []).map((v) => [v, 'a tailnet address'])].filter(([v]) => v),
    texts: [...names.map((text) => ({ from: "a machine's name", text, name: true })), ...rows.flatMap(({ table, column, v }) => [...leaves(v)].map(([text, key]) => {
      const answer = FORM.test(`${table}.${column}`) && key === 'value';
      return { from: `text of ${table}.${column} in the live database`, text, run: answer || MINE.test(`${table}.${column}`) ? OWN : RUN, short: answer || SHORT[table]?.includes(column) };
    }))],
  };
}

const companyIn = (v) => { try { return JSON.parse(v)?.companyName; } catch { return undefined; } };

/** Letters and digits only, with where each came from: a value is found however it is broken up. */
function squash(text) {
  let out = '';
  const at = [];
  for (const m of text.matchAll(/[A-Za-z0-9]+/g)) { out += m[0].toLowerCase(); for (let i = 0; i < m[0].length; i++) at.push(m.index + i); }
  return { out, at };
}
/** The text with its lines joined where one goes on in the next: without the quotes, comment marks and pluses around a line end. */
function join2(text) {
  let out = '', from = 0;
  const cuts = []; // [where in `out`, where that is in `text`]
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    const start = i ? line.length - line.trimStart().replace(/^(\/\/+|\*+|#+|>+)?\s*\+?\s*['"`]?/, '').length : 0;
    const end = i < lines.length - 1 ? line.trimEnd().replace(/[+\\]$/, '').trimEnd().replace(/['"`]$/, '').length : line.length;
    cuts.push([out.length, from + start]);
    out += line.slice(start, Math.max(start, end));
    from += line.length + 1;
  }
  const last = (i) => { let lo = 0, hi = cuts.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (cuts[mid][0] <= i) lo = mid + 1; else hi = mid; } return cuts[lo - 1]; };
  return { out, shift: (i) => { const [at, was] = last(i); return was + i - at; }, seam: (i, n) => { const c = cuts[cuts.indexOf(last(i)) + 1]?.[0]; return c > i && c < i + n ? c - i : 0; } };
}

/** Findings: [{ where, line, what, text }]. `open`: what is public already, as { run(words), has(text), people }. `text` is for tests and is never printed. */
export function scan(parts, mine, open) {
  const found = new Map();
  const grams = new Map(); // size of run -> words -> where
  const ids = new Map();
  const lower = new Set([...mine.companies].map((c) => c.toLowerCase()));
  const sizes = new Set([RUN, OWN]);
  const shorts = mine.texts.filter((t) => t.short || t.name).map((t) => ({ ...t, words: wordsOf(t.text).map((x) => x.w) }))
    .filter(({ words, text, name }) => words.length && words.length < RUN && (name || telling(words, text)));
  for (const s of shorts) sizes.add(s.words.length);
  for (const n of sizes) grams.set(n, new Map());
  const hit = (doc, from, to, what, text) => {
    const first = doc.line(from), last = doc.line(to);
    for (let l = first; l <= last; l++) if (doc.fresh(l)) { const key = `${doc.part.where}\0${doc.part.path}\0${l}\0${what}`; if (!found.has(key)) found.set(key, { where: doc.part.where, path: doc.part.path, file: doc.part.file, line: l + 1, what, text }); return; }
  };
  const docs = parts.map((part) => {
    const starts = [0];
    for (let i = part.text.indexOf('\n'); i >= 0; i = part.text.indexOf('\n', i + 1)) starts.push(i + 1);
    const lines = part.text.split('\n');
    const line = (at) => { let lo = 0, hi = starts.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= at) lo = mid + 1; else hi = mid; } return lo - 1; };
    return { part, line, fresh: (l) => !part.old?.has(lines[l]) };
  });
  for (const doc of docs) {
    const { part } = doc;
    if (part.people) {
      for (const m of part.text.matchAll(/^(?:author|committer|tagger) (.*>) \d+ [+-]\d+$/gm)) if (!open.people.has(m[1])) hit(doc, m.index, m.index, 'a name or email no public commit has', m[1]);
      continue;
    }
    const joined = join2(part.text);
    for (const { what, find, ok } of [...FORMS, { what: 'a home folder', find: new RegExp(`\\b(?:home|users)[-/\\\\]+${mine.user}\\b`, 'gi'), ok: () => false }]) {
      for (const m of part.text.matchAll(find)) if (!ok(m) && !open.has(m[0])) hit(doc, m.index, m.index + m[0].length - 1, what, m[0]);
      for (const m of joined.out.matchAll(find)) {
        const seam = joined.seam(m.index, m[0].length);
        // Whole before the line ends: it was looked at as it is, and the next line is another word.
        if (!seam || ok(m) || open.has(m[0]) || [...m[0].slice(0, seam).matchAll(find)].some((b) => b[0].length === seam)) continue;
        hit(doc, joined.shift(m.index), joined.shift(m.index + m[0].length - 1), what, m[0]);
      }
    }
    const flat = squash(part.text);
    for (const [value, what] of mine.exact) {
      const v = squash(value).out;
      if (v) for (let i = flat.out.indexOf(v); i >= 0; i = flat.out.indexOf(v, i + 1)) hit(doc, flat.at[i], flat.at[i + v.length - 1], what, value);
    }
    const words = wordsOf(part.text);
    const on = words.map(({ w, at }) => { if (!ids.has(w)) ids.set(w, ids.size); return doc.fresh(doc.line(at)); });
    const next = []; // the first new word from each word on
    for (let i = on.length - 1, at = Infinity; i >= 0; i--) next[i] = at = on[i] ? i : at;
    const cased = wordsOf(part.text, false);
    for (let i = 0; i < cased.length; i++) for (let n = 1; n <= 4 && i + n <= cased.length; n++) {
      const name = cased.slice(i, i + n).map((x) => x.w).join(' ');
      if (next[i] < i + n && mine.companies.has(name) && !open.name(name) && !(n === 1 && open.run(name.toLowerCase()))) hit(doc, cased[i].at, cased[i + n - 1].at, 'a company of the job list', name);
    }
    // An address and a file name have no capitals to tell a company by.
    for (const [at, text] of part.file !== undefined ? [[0, part.text]] : [...part.text.matchAll(/https?:\/\/[^\s'"`<>]{1,500}/g)].map((m) => [m.index, m[0]])) {
      const low = wordsOf(text);
      for (let i = 0; i < low.length; i++) for (let n = 1; n <= 4 && i + n <= low.length; n++) {
        const name = low.slice(i, i + n).map((x) => x.w).join(' ');
        if (name.length >= 5 && lower.has(name) && !open.run(name)) hit(doc, at + low[i].at, at + low[i + n - 1].at, 'a company of the job list', name);
      }
    }
    for (const [n, all] of grams) for (let i = 0; i + n <= words.length; i++) {
      if (next[i] >= i + n) continue;
      let key = '';
      for (let j = i; j < i + n; j++) key += `${ids.get(words[j].w)} `;
      if (!all.has(key)) all.set(key, []);
      all.get(key).push([doc, words[i].at, words[i + n - 1].at]);
    }
  }
  const inside = (texts, words) => texts.some((t) => t.includes(` ${words} `));
  const match = (n, words, from, own) => {
    for (let i = 0; i + n <= words.length; i++) {
      let key = '';
      for (let j = i; j < i + n && key !== null; j++) key = ids.has(words[j]) ? `${key}${ids.get(words[j])} ` : null;
      const places = key && grams.get(n).get(key);
      if (!places) continue;
      const text = words.slice(i, i + n).join(' ');
      if (!open.run(text) && !inside(PLAIN, text) && (own || !inside(mine.asked, text))) for (const p of places) hit(...p, from, text);
    }
  };
  for (const s of shorts) match(s.words.length, s.words, s.from, true);
  for (const t of mine.texts) { const words = wordsOf(t.text).map((x) => x.w); if (words.length >= t.run) match(t.run, words, t.from, t.run === OWN); }
  return [...found.values()];
}
/** Whether a short value says something by itself: "Yes", "2024" and "New York" do not. */
const telling = (words, text) => words.length >= 3 || text.length >= 12;

/** What the public main says now, looked up only for what was found, so it does not stop every push after it. What was taken out of main is not in it. */
export function open(root, known, main) {
  const people = new Set(known.length ? list(git(root, ['log', '--format=%an <%ae>%n%cn <%ce>', ...known])) : []);
  let text, run, name;
  const all = () => text ??= [...objects(root, filesOf(root, main).map(([oid]) => oid)).values()]
    .filter((b) => !b.includes(0)).map(String).join('\n');
  const joined = (lower) => ` ${wordsOf(all(), lower).map((x) => x.w).join(' ')} `;
  return {
    people,
    has: (s) => all().includes(s),
    run: (words) => (run ??= joined(true)).includes(` ${words} `),
    name: (words) => (name ??= joined(false)).includes(` ${words} `),
  };
}

/** The findings as lines to print: where, and what kind, never the text itself. A file name that is a finding is not printed either. */
export function report(found, unread = []) {
  const hidden = new Set(found.filter((f) => f.file !== undefined).map((f) => f.file));
  const named = (path) => (hidden.has(path) ? '(a file name that is itself private)' : JSON.stringify(path).slice(1, -1));
  return [...new Set([...found.map((f) => `${f.path === undefined ? f.where : `${named(f.path)}:${f.line} (${f.where})`}: ${f.what}`), ...unread.map((p) => `${named(p)}: no text, so it was not read. Look at it, then name it with --seen`)])].sort();
}

/** Every reason not to make `revs` public, [] when there is none. `names`: what they are pushed as. `seen`: files that are no text, which someone has looked at. */
export function check({ root, revs, remote, names = [], seen = [], mine }) {
  const main = remote.get('refs/heads/main');
  const has = list(git(root, ['cat-file', '--batch-check=%(objectname)'], `${[...new Set(remote.values())].join('\n')}\n`)).filter((l) => !l.endsWith(' missing'));
  if (!main || !has.includes(main)) throw new Refused('this clone does not have the main of GitHub: git fetch origin');
  const { commits, parts } = added(root, revs, has, main);
  parts.push(...names.map((text) => ({ where: 'the name it is pushed as', text })));
  const unread = [...new Set(parts.filter((p) => p.binary && !seen.some((s) => p.path === s || (s.endsWith('/') && p.path.startsWith(s)))).map((p) => p.path))];
  return { commits, bad: report(scan(parts, mine, open(root, has, main)), unread) };
}

const URL_OF = (root) => git(root, ['config', '--get', 'remote.origin.url']).toString().trim();
function main() {
  const { values: o, positionals } = parseArgs({ allowPositionals: true, options: {
    'dry-run': { type: 'boolean' }, replace: { type: 'boolean' }, seen: { type: 'string', multiple: true, default: [] }, check: { type: 'boolean' }, name: { type: 'string', multiple: true, default: [] },
  } });
  if (!positionals.length) throw new Refused('say what to push: a branch, a tag, or <commit>:<full ref>');
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const url = URL_OF(root);
  const remote = new Map(list(git(root, ['ls-remote', url])).map((l) => l.split('\t').reverse()));
  const sha = (name) => { try { return git(root, ['rev-parse', '-q', '--verify', '--end-of-options', name]).toString().trim(); } catch { throw new Refused('no such commit, branch or tag here'); } };
  const fullName = (name) => { sha(name); return git(root, ['rev-parse', '--symbolic-full-name', name]).toString().trim(); };
  if (o.check) {
    // A check that hangs, or whose push was stopped, ends itself: this thread is busy, so another one watches.
    new Worker(`const from = process.ppid, until = Date.now() + ${LIMIT_MS}; setInterval(() => { if (process.ppid !== from || Date.now() > until) process.kill(process.pid, 'SIGKILL'); }, 1000)`, { eval: true }).unref();
    const { commits, bad } = check({ root, revs: positionals.map(sha), remote, names: o.name, seen: o.seen, mine: live() });
    for (const b of bad) console.error(`  ${b}`);
    console.log(bad.length ? `private data check: ${bad.length} found in ${commits.length} commits` : `private data check: nothing found in ${commits.length} new commits`);
    return bad.length ? 1 : 0;
  }
  const specs = positionals.map((p) => {
    const at = p.indexOf(':');
    const from = at < 0 ? p : p.slice(0, at);
    const to = at < 0 ? fullName(p) : p.slice(at + 1);
    if (!/^refs\/(heads|tags)\/./.test(to)) throw new Refused('say where to: <commit>:refs/heads/<name>, or refs/tags/<name>');
    if (to === 'refs/heads/main' && (o.replace || !from)) throw new Refused('main is never replaced or deleted');
    if (to.startsWith('refs/tags/') && (!from || remote.has(to))) throw new Refused(`${to} is a tag: GitHub's are never moved or deleted`);
    return { from: from && sha(from), to };
  });
  const own = readFileSync(import.meta.filename);
  let theirs;
  try { theirs = git(root, ['cat-file', 'blob', `${remote.get('refs/heads/main')}:scripts/push.mjs`]); } catch { /* not fetched, or not there yet */ }
  if (!theirs?.equals(own)) console.error(`note: ${import.meta.filename} is not the one on GitHub's main: it may be behind`);
  const sent = specs.filter((s) => s.from);
  if (sent.length) {
    // Its own process: a crash, a kill or a check that hangs is a refusal like any other.
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', import.meta.filename, '--check', ...sent.map((s) => `--name=${s.to}`), ...o.seen.map((s) => `--seen=${s}`), ...sent.map((s) => s.from)], { cwd: root, stdio: 'inherit', timeout: LIMIT_MS, killSignal: 'SIGKILL' });
    if (r.status !== 0) throw new Refused(r.status === 1 ? 'private data. Take it out of every commit that has it (git rebase -i), not only the last' : 'the check did not finish');
  }
  // The ids that were checked, not the names: a branch may have moved since. And only them: no tags that happen to point there.
  const args = ['-c', `url.${url}.pushInsteadOf=${url}`, 'push', '--no-follow-tags', '--recurse-submodules=no', ...(o['dry-run'] ? ['--dry-run'] : []),
    ...(o.replace ? specs.map((s) => `--force-with-lease=${s.to}:${remote.get(s.to) ?? ''}`) : []), url, ...specs.map((s) => `${s.from}:${s.to}`)];
  const end = spawnSync('git', args, { cwd: root, stdio: 'inherit' }).status ?? 1;
  if (end === 0) for (const s of specs) console.log(`${o['dry-run'] ? 'would push' : 'pushed'} ${s.from || 'a delete'} to ${s.to}`);
  return end;
}

if (import.meta.main) {
  try { process.exitCode = main(); } catch (e) {
    console.error(`not pushed: ${e instanceof Refused ? e.message : `the check failed (${e.code ?? e.name}${/\n\s+at .*?([\w.-]+:\d+):\d+/.exec(e.stack ?? '')?.[1].replace(/^/, ' at ') ?? ''})`}`);
    process.exitCode = 2;
  }
}
