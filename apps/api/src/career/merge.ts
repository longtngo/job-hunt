import { FIELDS, skillKey, type Career, type CareerCompareCall, type Cert, type Job, type Line, type Study } from '@jh/shared';
import { norm, tokens, type Extract, type Kind } from './text';

/** A new reading of one source merged into the record. Exact pairs are found by code; the rest is what the AI is asked. */

const BOXES = ['summary', 'lists', 'unplaced'] as const;
type Box = (typeof BOXES)[number];

/** A field's value: the pick, else the resume's, else LinkedIn's. */
export const fieldValue = (j: Job, f: (typeof FIELDS)[number]) => j.picks[f]?.value ?? j.heads.resume?.[f] ?? j.heads.linkedin?.[f] ?? '';

/** Every line of the record with the job it stands in, or the list's name. */
export const allLines = (c: Career): { line: Line; box: string }[] => [
  ...c.jobs.flatMap((j) => j.lines.map((line) => ({ line, box: j.id }))),
  ...BOXES.flatMap((box) => c[box].map((line) => ({ line, box }))),
];

/** The lines that are in the record, by id. */
export const inLines = (c: Career) => new Map(allLines(c).flatMap(({ line }) => (line.status === 'in' ? [[line.id, line] as const] : [])));

export const allItems = (c: Career) => [...c.jobs, ...allLines(c).map((l) => l.line), ...c.education, ...c.certifications];

/** The read's lines under ids of their own, which do not depend on the record. */
const newLines = (read: Extract) => [
  ...read.jobs.flatMap((j, job) => j.lines.map((text) => ({ text, job: job as number | null, box: null as Box | null }))),
  ...(['summary', 'lists', 'unplaced'] as const).flatMap((box) => read[box].map((text) => ({ text, job: null, box: box as Box | null }))),
].map((l, i) => ({ ...l, id: `nl${i + 1}` }));

const years = (dates: string) => {
  const y = dates.match(/\d{4}/g)?.map(Number);
  return y && [y[0], dates.endsWith('Present') ? Infinity : y[y.length - 1]];
};
const overlap = (a: string, b: string) => {
  const x = years(a);
  const y = years(b);
  return !!x && !!y && x[0] <= y[1] && y[0] <= x[1];
};

/** A LinkedIn line judged to say what the record says: under its job's id, or under none. */
const knownKey = (job: string | undefined, text: string) => `${job ?? ''}|${norm(text)}`;

const studyKey = (s: { degree: string; school: string }) => `${norm(s.degree)}|${norm(s.school)}`;
const certKey = (c: { name: string }) => norm(c.name);

/** The pairs code is sure of: new position in the read -> the record's id. */
function exactPairs(c: Career, read: Extract) {
  const jobs = new Map<number, string>();
  const taken = new Set<string>();
  const like = (n: Extract['jobs'][number], j: Job, when: (a: string, b: string) => boolean) =>
    Object.values(j.heads).some((h) => norm(h.employer) === norm(n.head.employer) && norm(h.title) === norm(n.head.title) && when(h.dates, n.head.dates));
  read.jobs.forEach((n, i) => {
    const j = c.jobs.find((j) => !taken.has(j.id) && like(n, j, (a, b) => a === b));
    if (j) {
      jobs.set(i, j.id);
      taken.add(j.id);
    }
  });
  const rest = read.jobs.map((n, i) => ({ n, i })).filter(({ i }) => !jobs.has(i));
  const free = c.jobs.filter((j) => !taken.has(j.id));
  for (const { n, i } of rest) {
    const found = free.filter((j) => like(n, j, overlap));
    if (found.length === 1 && rest.filter((o) => like(o.n, found[0], overlap)).length === 1) jobs.set(i, found[0].id);
  }

  const lines = new Map<string, string>();
  const used = new Set<string>();
  const record = allLines(c);
  const pass = (inJob: boolean) => {
    for (const l of newLines(read)) {
      const box = l.job === null ? undefined : jobs.get(l.job);
      if (lines.has(l.id) || (inJob && !box)) continue;
      const free = record.filter((r) => !used.has(r.line.id) && (!inJob || r.box === box));
      // A line off the general resume is known by the person's words too: they are the ones a new resume takes up.
      const found = free.find((r) => norm(r.line.src) === norm(l.text)) ?? free.find((r) => r.line.off && norm(r.line.text) === norm(l.text));
      if (found) {
        lines.set(l.id, found.line.id);
        used.add(found.line.id);
      }
    }
  };
  pass(true);
  pass(false);

  const byKey = <T>(fresh: T[], old: (T & { id: string })[], key: (x: T) => string) => {
    const pairs = new Map<number, string>();
    const got = new Set<string>();
    fresh.forEach((n, i) => {
      const found = old.find((o) => !got.has(o.id) && key(o) === key(n));
      if (found) {
        pairs.set(i, found.id);
        got.add(found.id);
      }
    });
    return pairs;
  };
  return {
    jobs, lines,
    education: byKey(read.education, c.education, studyKey),
    certifications: byKey(read.certifications, c.certifications, certKey),
  };
}

/** What the AI is asked to compare, or null: nothing is left over, or there is nothing to compare with. */
export function comparison(c: Career, source: Kind, read: Extract) {
  if (!allItems(c).length) return null;
  const pairs = exactPairs(c, read);
  const known = (l: { text: string; job: number | null }) => source === 'linkedin' && (l.job === null || pairs.jobs.has(l.job)) && c.known.includes(knownKey(pairs.jobs.get(l.job!), l.text));
  const left = newLines(read).filter((l) => !pairs.lines.has(l.id) && !known(l));
  const jobs = read.jobs.flatMap((j, i) => {
    const lines = left.filter((l) => l.job === i).map(({ id, text }) => ({ id, text }));
    return pairs.jobs.has(i) && !lines.length ? [] : [{ id: `nj${i + 1}`, title: j.head.title, employer: j.head.employer, dates: j.head.dates, lines }];
  });
  // An unplaced line is not sent: a withheld header line may hold a number no pattern knows. It pairs on its words alone.
  const noJob = left.filter((l) => l.job === null && l.box !== 'unplaced').map(({ id, text }) => ({ id, text }));
  const education = read.education.flatMap((e, i) => (pairs.education.has(i) ? [] : [{ id: `ne${i + 1}`, ...e }]));
  const certifications = read.certifications.flatMap((e, i) => (pairs.certifications.has(i) ? [] : [{ id: `nc${i + 1}`, ...e }]));
  if (!jobs.length && !noJob.length && !education.length && !certifications.length) return null;
  const line = ({ id, text }: Line) => ({ id, text });
  return {
    old: {
      jobs: c.jobs.map((j) => ({ id: j.id, title: fieldValue(j, 'title'), employer: fieldValue(j, 'employer'), dates: fieldValue(j, 'dates'), lines: j.lines.map(line) })),
      noJob: [...c.summary, ...c.lists].map(line),
      education: c.education.map(({ id, degree, school, year }) => ({ id, degree, school, year })),
      certifications: c.certifications.map(({ id, name, issuer, year }) => ({ id, name, issuer, year })),
    },
    new: { jobs, noJob, education, certifications },
  };
}

/** A LinkedIn thing the person has not answered. */
const unanswered = (x: { source: string; status: string }) => x.source === 'linkedin' && x.status === 'ask';

/** `reply` is the answer to `comparison` of this read; ids it names that do not fit are ignored. */
export function merge(record: Career, source: Kind, read: Extract, reply: CareerCompareCall | null, now: number): Career {
  const c = structuredClone(record);
  const resume = source === 'resume';
  const wasGone = new Set(allItems(c).filter((x) => x.onResume === 'gone').map((x) => x.id));
  /** A resume was read before: what it did not hold then is new now. */
  const later = allItems(c).some((x) => x.onResume);
  const seen = new Set<string>();
  const newId = () => `c${c.next++}`;
  const hold = (x: { source: string; status: string; onResume?: string }) => {
    if (!resume) return;
    if (x.source === 'linkedin' && (x.status === 'ask' || x.status === 'out')) x.status = 'in';
    x.onResume = x.onResume ? 'yes' : later ? 'new' : 'yes';
  };

  const pairs = exactPairs(c, read);
  const aiPairs = (prefix: string, count: number, got: Map<number, string>, old: { id: string }[]) => {
    for (const p of reply?.pairs ?? []) {
      const i = Array.from({ length: count }, (_, i) => i).find((i) => p.new === `${prefix}${i + 1}`);
      if (i !== undefined && !got.has(i) && old.some((o) => o.id === p.old) && ![...got.values()].includes(p.old)) got.set(i, p.old);
    }
  };
  aiPairs('nj', read.jobs.length, pairs.jobs, c.jobs);
  aiPairs('ne', read.education.length, pairs.education, c.education);
  aiPairs('nc', read.certifications.length, pairs.certifications, c.certifications);

  const jobs = read.jobs.map((n, i) => {
    let job = c.jobs.find((j) => j.id === pairs.jobs.get(i));
    const fresh = !job;
    if (!job) {
      job = { id: newId(), source, status: resume ? 'in' : 'ask', heads: {}, picks: {}, lines: [], skills: [] };
      c.jobs.push(job);
    }
    job.heads[source] = n.head;
    hold(job);
    // The AI names a few more or less each time: one that the job's own lines, or LinkedIn's added ones, still say stays, spelled as they are now.
    if (resume || job.status === 'ask') {
      const added = job.lines.filter((l) => l.source === 'linkedin' && l.status === 'in').flatMap((l) => tokens(l.text));
      const kept = job.skills.filter((s) => tokens(s).every((w) => n.words.includes(w) || added.includes(w)));
      job.skills = [...new Map([...kept, ...n.skills].map((s) => [skillKey(s), s])).values()];
    }
    seen.add(job.id);
    return { job, fresh };
  });

  const held = allLines(c);
  const used = new Set(pairs.lines.values());
  const known = new Set(c.known);
  if (!resume) c.known = [];
  for (const n of newLines(read)) {
    const target = n.job === null ? null : jobs[n.job];
    const key = knownKey(target?.job.id, n.text);
    if (!resume && !pairs.lines.has(n.id) && known.has(key)) {
      c.known.push(key);
      continue;
    }
    let found = held.find((r) => r.line.id === pairs.lines.get(n.id));
    const said = found ? undefined : reply?.lines.find((l) => l.line === n.id);
    const adds = said?.says === 'more' && n.text.includes(said.adds) ? said.adds.slice(0, 80) : '';
    if (said && said.says !== 'new') {
      const old = held.find((r) => r.line.id === said.old);
      const free = !!old && !used.has(old.line.id);
      if (old && resume) {
        // Within its paired job; a line with no job pairs with one that has none.
        const same = target ? old.box === target.job.id : (BOXES as readonly string[]).includes(old.box);
        if (free && same) found = old;
      } else if (old && !target?.fresh) {
        if (free && unanswered(old.line)) {
          // Still not answered: it takes LinkedIn's new words.
          old.line.src = old.line.text = n.text;
          if (old.line.adds !== undefined) old.line.adds = adds;
          found = old;
        } else if (said.says === 'same') {
          // What it matches may yet leave LinkedIn unanswered: then this one is asked.
          if (!unanswered(old.line)) c.known.push(key);
          continue;
        }
      }
    }
    if (found) {
      const { line } = found;
      used.add(line.id);
      seen.add(line.id);
      if (resume) {
        // The resume now has it under another job (a title split in two): it goes there.
        const from = c.jobs.find((j) => j.id === found.box);
        if (target && from && from !== target.job) target.job.lines.push(...from.lines.splice(from.lines.indexOf(line), 1));
        // A line nobody changed takes the file's words, also one off the general resume, which the file now has: it prints again.
        if (line.text === line.src && (line.off || line.source !== 'you')) line.text = n.text;
        delete line.off;
        line.src = n.text;
        hold(line);
      }
      continue;
    }
    const line: Line = { id: newId(), source, status: resume ? 'in' : 'ask', src: n.text, text: n.text };
    // A new job brings its lines; a line asked on its own says what it adds.
    if (!resume && target?.job.status !== 'ask') line.adds = adds;
    hold(line);
    seen.add(line.id);
    (target ? target.job.lines : c[n.box as Box]).push(line);
  }

  const items = <T extends Study | Cert>(list: T[], fresh: Omit<T, 'id' | 'source' | 'status'>[], got: Map<number, string>) => {
    fresh.forEach((n, i) => {
      let item = list.find((x) => x.id === got.get(i));
      if (!item) {
        item = { ...n, id: newId(), source, status: resume ? 'in' : 'ask' } as T;
        list.push(item);
      } else if ((resume && item.source !== 'you' && !(item as Cert).edited) || unanswered(item)) Object.assign(item, n);
      hold(item);
      seen.add(item.id);
    });
  };
  items<Study>(c.education, read.education, pairs.education);
  items<Cert>(c.certifications, read.certifications, pairs.certifications);

  if (resume) {
    for (const x of allItems(c)) if (x.onResume && !seen.has(x.id)) x.onResume = 'gone';
    c.news = allItems(c).some((x) => x.status === 'in' && (x.onResume === 'new' || (x.onResume === 'gone' && !wasGone.has(x.id)))) ? now : null;
    return c;
  }
  const there = (...words: string[]) => words.every((w) => read.words.includes(norm(w)));
  return dropItems(c, (x) => unanswered(x) && !seen.has(x.id), {
    line: (l) => !there(l.src),
    job: (j) => !there(j.heads.linkedin?.title ?? '', j.heads.linkedin?.employer ?? ''),
    education: (e) => !there(e.degree, e.school),
    certification: (e) => !there(e.name),
  });
}

/** Takes out what `may` go and is also `gone`; a job goes only when all its lines may go too, so nothing answered is lost. */
function dropItems(
  c: Career,
  may: (x: { id: string; source: string; status: string }) => boolean,
  gone: { line: (l: Line) => boolean; job: (j: Job) => boolean; education: (e: Study) => boolean; certification: (e: Cert) => boolean },
): Career {
  const keepLine = (l: Line) => !(may(l) && gone.line(l));
  c.jobs = c.jobs.filter((j) => !(may(j) && gone.job(j) && j.lines.every(may)));
  for (const j of c.jobs) j.lines = j.lines.filter(keepLine);
  for (const box of BOXES) c[box] = c[box].filter(keepLine);
  c.education = c.education.filter((e) => !(may(e) && gone.education(e)));
  c.certifications = c.certifications.filter((e) => !(may(e) && gone.certification(e)));
  return c;
}

/** LinkedIn was removed: what nobody answered goes, and its heads go from jobs the resume also has. */
export function removeLinkedin(record: Career): Career {
  const c = structuredClone(record);
  c.known = [];
  for (const j of c.jobs) if (j.heads.resume) delete j.heads.linkedin;
  const all = () => true;
  return dropItems(c, unanswered, { line: all, job: all, education: all, certification: all });
}
