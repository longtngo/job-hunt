import { normDates, standsAt, type Block, type Career, type Cert, type Head, type Job, type Line, type ResumeDoc, type Run, type Study, type TextBlock } from '@jh/shared';
import { BULLET, join, norm, RESUME_HEADINGS, sourceText, tokens, type Person } from '../career/text';
import { figuresOf } from './figures';
import { cells, sub } from './print';

/** The general resume as a document: the uploaded text gives the order, the record every printed word (backlog 246). */

/** `emphasis`: per line of `sourceText().own`. */
export type BuildInput = { text: string; career: Career; emphasis: Run[][] | null; person: Person; city: string | null };
/** `line`: 1-based, into `sourceText().own`; null when `text` is a record line with no place in the upload. */
export type Built = { doc: ResumeDoc } | { refused: { line: number | null; text: string } };

/** Whether a job's head and lines print. */
export const printedJob = (j: Job) => j.status === 'in' && j.onResume === 'yes';
/** A heading that says the upload holds its own certifications (backlog 298). */
const CERT_HEAD = /certificat|licen[cs]e/i;
/** One certification, printed as Education prints one: the year beside the name, the issuer after a comma. */
const certBlock = (c: Cert): Block => ({
  kind: 'certification', id: c.id,
  head: { title: c.name, employer: c.issuer, place: '', dates: c.year },
  lines: [c.issuer ? `${c.name}, ${c.issuer}` : c.name],
});
/** Between the parts of a job's meta line; captured, so the line is put back as it was. */
const SEPARATOR = /(\s+[•|·]\s+)/;
const YEAR = /(?:19|20)\d{2}/;
const YEAR_LED = /^(?:19|20)\d{2}(?:\s*[-–—]\s*(?:19|20)\d{2})?\b/;
/** "February - May 2026": the start takes the end's year. */
const dateOf = (s: string) => normDates(s.replace(/^(\p{L}+\.?)(\s*(?:[-–—]|\bto\b)\s*\p{L}+\.?,? )((?:19|20)\d{2})$/iu, '$1 $3$2$3'));
const segments = (meta: string) => meta.split(SEPARATOR).filter((_, n) => n % 2 === 0);

/** The meta line with only the parts the person changed swapped; a changed field it never had goes at its end. */
function metaLine(meta: string, { picks }: Job, was: Head) {
  const parts = meta.split(SEPARATOR);
  const at = (test: (s: string) => boolean) => parts.findIndex((s, n) => n % 2 === 0 && test(s));
  const employer = at((s) => norm(s) === norm(was.employer));
  const place = at((s) => !!was.place && norm(s) === norm(was.place));
  const dates = parts.findIndex((s, n) => n % 2 === 0 && n !== employer && n !== place && YEAR.test(s));
  for (const [field, n] of [['employer', employer], ['place', place], ['dates', dates]] as const) {
    const now = picks[field]?.value;
    if (now === undefined || now === was[field]) continue;
    if (n < 0) parts.push(parts[1] ?? ' • ', now);
    else parts[n] = now;
  }
  return parts.reduce((out, s, n) => (n % 2 || !s ? out : out ? out + parts[n - 1] + s : s), '');
}

/** Where a new bullet goes: after the last one in the range, else at `otherwise`. */
function afterBullets(blocks: Block[], from: number, to: number, otherwise: number) {
  for (let n = to - 1; n >= from; n--) if (blocks[n].kind === 'bullet') return n + 1;
  return otherwise;
}

/** "Label:" at a line's start; "10:30" and a URL hold none. Longer than a pair's may be in the upload: a term lengthens it. */
const LABEL = /^[^:]{1,60}:(?=\s|$)/;

/** A bold label that was reworded stays a label, with or without its colon in the bold: its run takes the new words
 * (first run only: it is the one at the start). Raw text, as `inText` reads it: `print` alone swaps the characters. */
function relabelled(src: string, text: string, runs: Run[]) {
  const was = LABEL.exec(src)?.[0];
  const now = LABEL.exec(text)?.[0];
  return runs.map((run, n) => {
    if (n || !was || !now) return run;
    if (run.s === was) return { ...run, s: now };
    return run.s === was.slice(0, -1) ? { ...run, s: now.slice(0, -1) } : run;
  });
}

/** A bold run that only a swapped figure changed takes the new one: one word differs, a figure before and after. */
function swappedRuns(src: string, text: string, runs: Run[]) {
  const [a, b] = [src, text].map((s) => s.split(/\s+/));
  const changed = a.flatMap((w, n) => (w === b[n] ? [] : [n]));
  if (a.length !== b.length || changed.length !== 1) return runs;
  const [was, now] = [a[changed[0]], b[changed[0]]];
  // Both digits or both words, as a figure is swapped: "half" made "30%" is a rewording.
  if (!figuresOf(was).length || !figuresOf(now).length || /\d/.test(was) !== /\d/.test(now)) return runs;
  // Where the two differ, in characters.
  let from = 0;
  while (src[from] === text[from]) from++;
  let tail = 0;
  while (tail < Math.min(src.length, text.length) - from && src.at(-1 - tail) === text.at(-1 - tail)) tail++;
  return runs.map((run) => {
    const at = src.indexOf(run.s);
    return at < 0 || at > from || at + run.s.length < src.length - tail ? run : { ...run, s: text.slice(at, at + run.s.length + text.length - src.length) };
  });
}

/** `phrase` as `text` reads it from `from` on, with up to 4 words put between its own: what was bold stays bold with them. Not
 * over a sentence's or a clause's end, nor past `until`, where the next run stands. */
function widened(text: string, phrase: string, from: number, until: string | undefined): string | undefined {
  const words = phrase.split(/\s+/).filter(Boolean);
  if (words.length < 2) return undefined;
  const said = [...text.matchAll(/\S+/g)];
  const last = words.length - 1;
  for (let first = 0; first < said.length; first++) {
    const start = said[first].index + said[first][0].length - words[0].length;
    if (start < from || !said[first][0].endsWith(words[0])) continue;
    let at = first;
    let put = 0;
    let k = 1;
    for (let n = first + 1; n < said.length && k <= last && put <= 4; n++) {
      const [w] = said[n];
      if (k === last ? w.startsWith(words[k]) : w === words[k]) {
        at = n;
        k++;
      } else if (/[.;:]$/.test(w)) break;
      else put++;
    }
    if (k <= last || put > 4) continue;
    const end = said[at].index + words[last].length;
    const next = until ? text.indexOf(until, start) : -1;
    if (next < 0 || end <= next) return text.slice(start, end);
  }
  return undefined;
}

/** The runs an edited line keeps (I13): each only where the place `print` would mark it, in every part it prints on its own,
 * is whole words. A dropped run moves no part's place. */
function editedRuns(parts: string[], runs: Run[]) {
  const printed = parts.map(sub);
  const done = printed.map(() => 0);
  return runs.flatMap((run, i) => {
    let s = sub(run.s);
    const after = runs[i + 1] && sub(runs[i + 1].s);
    const wider = printed.some((text, n) => text.indexOf(s, done[n]) >= 0) ? undefined : printed.map((text, n) => widened(text, s, done[n], after)).find((x) => x !== undefined);
    s = wider ?? s;
    const found = printed.flatMap((text, n) => {
      const at = text.indexOf(s, done[n]);
      return at < 0 ? [] : [{ text, n, at }];
    });
    const keep = found.length > 0 && found.every(({ text, at }) => standsAt(text, s, at));
    if (!keep) return [];
    for (const { n, at } of found) done[n] = at + s.length;
    return [wider === undefined ? run : { ...run, s }];
  });
}

export function buildDocument({ text, career, emphasis, person, city }: BuildInput): Built {
  const t = sourceText(text, 'resume', person);
  // A name or a contact value in capitals is no heading.
  // ponytail: any other short line in capitals is one, an acronym-only line with no bullet too; the upload's font sizes would tell them apart.
  const isHeading = (l: string) =>
    !BULLET.test(l) && (RESUME_HEADINGS.test(l) || (l.length <= 40 && l === l.toUpperCase() && /\p{L}/u.test(l) && !/[:.]$/.test(l) && t.mask(l) === l));

  const cityWords = new Set(tokens(city ?? ''));
  const personal = (l: string, i: number) => t.contact[i] || t.mask(l).includes('[name]');
  const nothingElse = (l: string) => tokens(t.mask(l).replace(/\[name\]/g, '')).every((w) => cityWords.has(w));
  const firstHeading = t.own.findIndex(isHeading);
  // The header and its repeats go before lines are joined: one can fall inside a bullet.
  // Above the first heading, whatever else a line holds goes with its name or contact value (a postal code).
  const kept = t.own.flatMap((line, i) =>
    personal(line, i) && (i < firstHeading || (t.own.indexOf(line) !== t.own.lastIndexOf(line) && nothingElse(line))) ? [] : [{ line, i }]);

  const jobLines = career.jobs.flatMap((j) => j.lines);
  const used = new Set<Line>();
  /** Where a record line can stand: the current job's lines, the boxes, and every job's lines. */
  const placeables = (job: Job | null) => [...(job?.lines ?? []), ...career.summary, ...career.lists, ...career.unplaced, ...jobLines];
  /** The longest run of lines from `k` that is an item's source words, the current job's first. */
  const placed = (k: number, job: Job | null, certSection: boolean) => {
    const items = placeables(job);
    for (let n = Math.min(8, kept.length - k); n > 0; n--) {
      const run = kept.slice(k, k + n);
      const src = join(run.map((x) => x.line));
      // A line of the upload's own certifications section is a certification's name when the record holds it: the
      // certification prints as a certification below, so the line must not print as a line as well (backlog 298).
      const item = items.find((x) => !used.has(x) && x.src === src && !(certSection && certIn(run)));
      if (item) return { item, run };
    }
    return null;
  };
  const marked = (lines: typeof kept) => lines.flatMap((x) => emphasis?.[x.i] ?? []);
  const inText = (found: Run[], printed: string) => found.filter((r) => printed.includes(r.s));
  const runs = (lines: typeof kept, printed: string) => inText(marked(lines), printed);

  const headed = new Set<Job>();
  /** The job whose head is these two lines; its dates only tell two of one name apart. */
  const jobAt = (title: string, meta: string) => {
    const parts = segments(meta);
    const found = career.jobs.flatMap((j) => {
      const was = j.heads.resume;
      return j.onResume === 'yes' && !headed.has(j) && was && norm(was.title) === norm(title) && parts.some((s) => norm(s) === norm(was.employer))
        ? [{ job: j, was }] : [];
    });
    return found.find(({ was }) => parts.some((s) => dateOf(s) === was.dates)) ?? found[0];
  };

  const studied = new Set<Study>();
  /** A year-led line and what follows it, when the record holds two of its degree, school and year there. */
  const studyAt = (k: number) => {
    let end = k + 1;
    while (end < kept.length && !isHeading(kept[end].line) && !YEAR_LED.test(kept[end].line)) end++;
    const run = kept.slice(k, end);
    const words = new Set(tokens(run.map((x) => x.line).join(' ')));
    const held = (e: Study) => [e.degree, e.school, e.year].filter((v) => tokens(v).every((w) => words.has(w))).length;
    const study = [3, 2].flatMap((count) => career.education.filter((e) => !studied.has(e) && held(e) === count))[0];
    return study ? { study, run, edited: held(study) < 3 } : null;
  };

  const certified = new Set<Cert>();
  /** A certification of the record whose whole name is in one line of the upload's own certifications section, or in
   * two, whichever its status is: one left out of the record still stands in the upload, and its line has to be taken
   * from there or the build refuses it, as an education left out is (backlog 298). Never anywhere else: outside such a
   * section a line is what it always was. */
  /** The certification of the record whose whole name is in these lines' words, and not printed yet. */
  const certIn = (run: typeof kept) => {
    const words = new Set(tokens(run.map((x) => x.line).join(' ')));
    return career.certifications.find((c) => {
      const name = tokens(c.name);
      return !certified.has(c) && name.length > 0 && name.every((w) => words.has(w));
    });
  };
  const certAt = (k: number) => {
    for (let n = 1; n <= 2 && k + n <= kept.length; n++) {
      if (n > 1 && isHeading(kept[k + 1].line)) break;
      const cert = certIn(kept.slice(k, k + n));
      if (cert) return { cert, run: kept.slice(k, k + n) };
    }
    return null;
  };

  /** A "Label:" line, over up to four lines, that lists the job's skills. */
  const skillsAt = (k: number, job: Job) => {
    const label = /^[^:]+:/.exec(kept[k].line)?.[0];
    if (!label || !job.skills.length) return null;
    const want = norm(`${label} ${job.skills.join(', ')}`);
    for (let n = 1; n <= Math.min(4, kept.length - k); n++) {
      const run = kept.slice(k, k + n);
      if (norm(join(run.map((x) => x.line))) === want) return { label, run };
    }
    return null;
  };

  const sections: ResumeDoc['sections'] = [];
  /** The sections that held the summary's and the lists' own lines, in order. */
  const home = new Map<Line[], Set<ResumeDoc['sections'][number]>>();
  const skillLines = new Set<Block>();
  /** Placed lines whose words are no longer the upload's, with the upload's. */
  const reworded = new Map<TextBlock, string>();
  let job: Job | null = null;
  for (let k = 0; k < kept.length;) {
    const { line, i } = kept[k];
    const refused = { refused: { line: i + 1, text: line } };
    if (isHeading(line)) {
      sections.push({ title: line, blocks: [] });
      job = null;
      k++;
      continue;
    }
    const section = sections.at(-1);
    /** Whether this line sits inside the upload's own certifications section. */
    const certSection = section ? CERT_HEAD.test(section.title) : false;
    let block: Block | null = null;
    let taken = 1;
    let hit, head, years, study, skills, certHit;
    if ((hit = placed(k, job, certSection))) {
      const { item, run } = hit;
      used.add(item);
      const box = [career.summary, career.lists].find((b) => b.includes(item));
      if (box && section) home.set(box, (home.get(box) ?? new Set()).add(section));
      const owner = career.jobs.find((j) => j.lines.includes(item));
      if (item.status === 'in' && (!owner || printedJob(owner))) {
        const kind = BULLET.test(line) ? 'bullet' : 'plain';
        // An edited line's runs are judged below, against the line as printed.
        const bold = swappedRuns(item.src, item.text, relabelled(item.src, item.text, marked(run)));
        block = { kind, text: item.text, runs: item.text === item.src ? inText(bold, item.text) : bold, ids: [item.id] };
        if (item.text !== item.src) reworded.set(block, item.src);
      }
      taken = run.length;
    } else if (k + 1 < kept.length && (head = jobAt(line, kept[k + 1].line))) {
      const { job: found, was } = head;
      job = found;
      headed.add(found);
      const now = (f: keyof Head) => found.picks[f]?.value ?? was[f];
      const current = { title: now('title'), employer: now('employer'), place: now('place'), dates: now('dates') };
      if (printedJob(found)) block = { kind: 'job', id: found.id, head: current, lines: [current.title, metaLine(kept[k + 1].line, found, was)] };
      taken = 2;
    } else if ((years = YEAR_LED.exec(line)?.[0]) && (study = studyAt(k))) {
      const { study: e, run, edited } = study;
      studied.add(e);
      const lines = edited ? [e.degree, e.school] : [line.slice(years.length).trim(), ...run.slice(1).map((x) => x.line)];
      const head = { title: e.degree, employer: e.school, place: '', dates: edited ? e.year : years };
      if (e.status === 'in') block = { kind: 'education', id: e.id, head, lines: lines.filter(Boolean) };
      taken = run.length;
    } else if (job && (skills = skillsAt(k, job))) {
      if (printedJob(job)) {
        const text = `${skills.label} ${job.skills.join(', ')}`;
        block = { kind: 'plain', text, runs: runs(skills.run, text), ids: [] };
        skillLines.add(block);
      }
      taken = skills.run.length;
    } else if (!BULLET.test(line) && line.length <= 40 && line.endsWith(':')) {
      if (!job || printedJob(job)) block = { kind: 'label', text: line, runs: runs([kept[k]], line), ids: [] };
    } else if (certSection && (certHit = certAt(k))) {
      certified.add(certHit.cert);
      // The upload's line is the certification's name: a record line of the same words - unplaced, or filed under
      // Summary by the reading - is that line, and prints once, as the certification (backlog 298).
      const src = join(certHit.run.map((x) => x.line));
      const line = placeables(job).find((x) => !used.has(x) && x.src === src);
      if (line) used.add(line);
      // As Education does: one left out of the record is taken out of the upload and not printed.
      if (certHit.cert.status === 'in') block = certBlock(certHit.cert);
      taken = certHit.run.length;
    } else return refused;
    if (block) {
      if (!section) return refused;
      section.blocks.push(block);
    }
    k += taken;
  }

  // Every other `in` line of the record: with its job's bullets, or its section's.
  // Not `unplaced`: each is a line of the upload, and one missed here is a header line that must not print.
  const unused = (lines: Line[]) => lines.filter((x) => x.status === 'in' && !x.off && !used.has(x));
  const bullets = (lines: Line[]) => lines.map((x): Block => ({ kind: 'bullet', text: x.text, runs: [], ids: [x.id] }));
  const noPlace = (x: Line) => ({ refused: { line: null, text: x.text } });
  for (const j of career.jobs.filter(printedJob)) {
    const add = unused(j.lines);
    if (!add.length) continue;
    const isHead = (b: Block) => b.kind === 'job' && b.id === j.id;
    const blocks = sections.find((s) => s.blocks.some(isHead))?.blocks;
    if (!blocks) return noPlace(add[0]);
    const from = blocks.findIndex(isHead) + 1;
    const next = blocks.findIndex((b, n) => n >= from && 'head' in b);
    const to = next < 0 ? blocks.length : next;
    const tail = blocks.findIndex((b, n) => n >= from && n < to && (b.kind === 'label' || skillLines.has(b)));
    blocks.splice(afterBullets(blocks, from, to, tail < 0 ? to : tail), 0, ...bullets(add));
  }
  for (const box of [career.summary, career.lists]) {
    const add = unused(box);
    if (!add.length) continue;
    const held = [...(home.get(box) ?? [])];
    const bulleted = held.find((s) => s.blocks.some((b) => b.kind === 'bullet' && box.some((x) => x.id === b.ids[0])));
    const blocks = (bulleted ?? held[0])?.blocks;
    if (!blocks) return noPlace(add[0]);
    blocks.splice(afterBullets(blocks, 0, blocks.length, blocks.length), 0, ...bullets(add));
  }

  // A section of "Label: rest" lines is a table.
  for (const { blocks } of sections) {
    const rest = blocks.filter((b) => b.kind !== 'bullet');
    // A reworded line is as short-labelled as the upload's: its new label only has to still be there.
    const row = (b: TextBlock) => /^[^:]{1,40}: \S/.test(reworded.get(b) ?? b.text) && /^[^:]{1,60}: \S/.test(b.text);
    if (rest.every((b) => b.kind === 'plain' && row(b))) for (const b of rest) b.kind = 'pair';
  }
  // After the tables are made: a row's cells are marked one by one.
  for (const b of reworded.keys()) b.runs = editedRuns(b.kind === 'pair' ? cells(b.text) : [b.text], b.runs);

  // Backlog 298: the certifications the upload never named. Inside its own section they follow its last one and no
  // second section is made; nowhere else they make one, after Education's, in the record's order and in the letter
  // case the headings around it use. With none of status `in`, nothing here runs and the document is as it was.
  const left = career.certifications.filter((c) => c.status === 'in' && !certified.has(c));
  if (left.length) {
    const own = sections.find((s) => CERT_HEAD.test(s.title));
    if (own) {
      const last = own.blocks.map((b, n) => (b.kind === 'certification' ? n : -1)).filter((n) => n >= 0).at(-1);
      own.blocks.splice(last === undefined ? own.blocks.length : last + 1, 0, ...left.map(certBlock));
    } else {
      const edu = sections.find((s) => s.blocks.some((b) => b.kind === 'education'));
      const after = edu ?? sections.at(-1);
      sections.splice(edu ? sections.indexOf(edu) + 1 : sections.length, 0, {
        title: after && after.title === after.title.toUpperCase() ? 'CERTIFICATIONS' : 'Certifications',
        blocks: left.map(certBlock),
      });
    }
  }
  return { doc: { v: 1, sections } };
}
