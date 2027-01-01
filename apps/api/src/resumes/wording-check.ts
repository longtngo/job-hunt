import { numberTokens, QUANTITY, normNfc, standsAt, standsIn, type Career, type ResumeDoc, type StoredMatch } from '@jh/shared';
import { inLines } from '../career/merge';
import { printedJob } from './document';
import { groupsOf, landingGroup } from './job-document';
import { printedLines, type PrintedLine } from './wording-lines';

/** Backlog 247, Check (design 2.3): code decides whether an AI rewrite is dropped or asked about, and whether typed text is. */
export type CheckContext = {
  lines: Map<string, PrintedLine>;
  /** Every job's titles, employers and dates, as each source and your picks give them. */
  heads: string[];
  /** The names a skill may be written under, in any case. */
  known: string[];
  /** My skills, without the ones switched off. */
  mine: string[];
  /** Its keys are the jobs that print. */
  jobLines: Map<string, string[]>;
  /** The skills-list and summary lines. */
  shared: string[];
  /** The words of every `in` line of the record, `off` ones too: what an added line is made from. */
  record: Map<string, string>;
  /** The printed lines' groups: a line moves only inside its own. */
  groups: string[][];
  /** By job id and "summary": the group a new line there joins. */
  landing: Map<string, string[]>;
};

export function buildContext(doc: ResumeDoc, career: Career, matches: StoredMatch[], mine: string[]): CheckContext {
  const lines = printedLines(doc, career);
  const ids = new Set(lines.map((l) => l.id));
  const options = matches.flatMap((m) => [...m.items, m.mainLanguage, m.kindOfWork].flatMap((g) => g?.options ?? []));
  return {
    lines: new Map(lines.map((l) => [l.id, l])),
    heads: career.jobs.flatMap(({ heads, picks }) => [
      ...[heads.resume, heads.linkedin].flatMap((h) => (h ? [h.title, h.employer, h.dates] : [])),
      ...[picks.title, picks.employer, picks.dates].flatMap((p) => (p ? [p.value] : [])),
    ]),
    known: [...new Set([...options.flatMap((o) => (o.listSkill === null ? [o.skill] : [o.skill, o.listSkill])), ...mine])],
    mine,
    jobLines: new Map(career.jobs.filter(printedJob).map((j) => [j.id, j.lines.filter((l) => l.status === 'in').map((l) => l.text)])),
    shared: lines.filter((l) => l.kind !== 'job').map((l) => l.text),
    record: new Map([...inLines(career).values()].map((l) => [l.id, l.text])),
    groups: groupsOf(doc, ids),
    landing: new Map(['summary', ...career.jobs.filter(printedJob).map((j) => j.id)].map((under) => {
      const own = lines.filter((l) => (under === 'summary' ? l.kind === 'summary' : l.job === under));
      return [under, landingGroup(doc, under, new Set(own.map((l) => l.id)), ids)];
    })),
  };
}

type Change = {
  lineId: string | null;
  /** Set on a note: the job its new line goes under. */
  job: string | null;
  old: string;
  text: string;
  spellings: string[];
  typed: boolean;
  /** The AI's words. Text that is still them is asked about figures as Find asked. */
  ai?: string;
  /** Lines that already have a change. */
  others: Set<string>;
  /** Backlog 248: false for a job's lines, which need not carry a term. */
  needTerm?: boolean;
  /** Record lines behind the change: what stands in one is not asked about. */
  facts?: string[];
};

/** A fact says `t`'s figure, and not of another word. */
export const holdsFigure = (told: { token: string; after: string }[], t: { token: string; after: string }) => {
  const same = told.filter((f) => f.token.toLowerCase() === t.token.toLowerCase());
  return same.length > 0 && (!t.after || same.every((f) => !f.after) || same.some((f) => f.after === t.after));
};

/** "15-25x", "15ms-25ms", "5 to 10": two figures that say one thing. */
const END = String.raw`[$]?\d[\d,.]*(?:\s?[KMB]\b|%|\p{L}{1,3}(?!\p{L}))?\+?`;
const RANGE = new RegExp(String.raw`(?<![\p{L}\p{N}])${END}(?:\s?[-–—]\s?|\s+to\s+)${END}`, 'gu');
const ranges = (s: string) => (s.match(RANGE) ?? []).map((r) => numberTokens(r).map((t) => t.token));

/** `same`: both lines hold the same figures. `words`: when `same`, the ones that moved or changed their word; else the ones
 * whose word is not one they had (added ones too), and what is left of a broken range. A figure only taken away says nothing. */
function figures(old: string, text: string) {
  const was = numberTokens(old);
  const now = numberTokens(text);
  const left = [...was];
  const take = (hit: (t: (typeof was)[number]) => boolean) => {
    const i = left.findIndex(hit);
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  };
  // Those that kept their word go first, so a repeated figure finds its own.
  const reworded = now.filter((t) => !take((w) => w.token === t.token && w.after === t.after));
  const added = reworded.filter((t) => !take((w) => w.token === t.token));
  if (!added.length && !left.length)
    return { same: true, words: now.filter((t, i) => t.token !== was[i].token || t.after !== was[i].after).map((t) => t.token) };
  const kept = new Set(ranges(text).map(String));
  const cut = ranges(old)
    .filter((r) => !kept.has(String(r)))
    .flat()
    .filter((end) => now.some((t) => t.token === end));
  return { same: false, words: [...reworded.map((t) => t.token), ...cut] };
}

/** `text` with each part's digits blanked where it stands as whole words, in any case; its words stay. The rest keeps its own: "$45K" is not "$45M". */
function without(text: string, parts: string[]): string {
  let out = text.normalize('NFC');
  const low = out.toLowerCase();
  // A letter that grows in lower case would shift the places: nothing is blanked, so more is asked.
  if (low.length !== out.length) return text;
  for (const part of parts.map(normNfc))
    for (let i = low.indexOf(part); i >= 0; i = low.indexOf(part, i + 1))
      if (standsAt(low, part, i)) out = out.slice(0, i) + out.slice(i, i + part.length).replace(/\p{N}/gu, '_') + out.slice(i + part.length);
  return out;
}

/** Sentence punctuation around a word; its own signs stay ("C#", "45K+", ".NET"). */
const EDGES = /^[([{"'“‘…–—-]+|[.,;:!?)\]}"'”’…–—-]+$/gu;
/** Letters only, hyphens and apostrophes inside. Any other word holds a digit or a sign. */
const PLAIN = /^[\p{L}\p{M}]+(?:[-‑'’][\p{L}\p{M}]+)*$/u;
const CAPITAL = /[\p{Lu}\p{Lt}]/u;
/** One capital, at the start: how a line's first word is written. */
const OPENER = /^[\p{Lu}\p{Lt}][^\p{Lu}\p{Lt}]*$/u;
/** What splits a name into its parts. */
const JOINS = / (?:and|or) | ?[&/,] ?/;
const claims = (word: string, first: boolean) =>
  !PLAIN.test(word) || QUANTITY.test(word) || (CAPITAL.test(word) && !(first && OPENER.test(word)));

/** The words of `text` that say something, and that neither the old line, the term, the job, the lists, the summary nor My skills say. */
export function newWords(ctx: CheckContext, { lineId, job, old, text, spellings, facts = [] }: Pick<Change, 'lineId' | 'job' | 'old' | 'text' | 'spellings' | 'facts'>): string[] {
  const own = ctx.lines.get(lineId ?? '')?.job ?? job;
  const near = [old, ...spellings].map(normNfc);
  const allowed = [...near, ...[...facts, ...(ctx.jobLines.get(own ?? '') ?? []), ...ctx.shared, ...ctx.mine].map(normNfc)];
  const stands = (sources: string[], word: string) => sources.some((s) => standsIn(s, normNfc(word)));
  const said = text.split(/\s+/).map((w) => w.replace(EDGES, '')).filter((w) => /[\p{L}\p{N}%\p{Sc}]/u.test(w));
  const words = said
    .filter((w, i) => claims(w, i === 0) && !stands(allowed, w))
    // "Postgres/Redis" is two names; a figure with a slash ("$45K+/year") is one.
    .flatMap((w) => (/\p{N}/u.test(w) ? [w] : w.split('/').filter((part) => part && !stands(allowed, part))));
  const whole = normNfc(text);
  // A name is not new when the old line or the term holds each of its parts, whole.
  const names = ctx.known.filter(
    (k) => standsIn(whole, normNfc(k)) && !stands(allowed, k) && !normNfc(k).split(JOINS).every((part) => stands(near, part)),
  );
  return [...words, ...names];
}

/** A word of a phrase that is asked about is not asked again. */
export function askOf(words: string[]): { ask: string[] | null } {
  const found = new Map(words.map((w) => [normNfc(w), w]));
  const ask = [...found].filter(([key]) => ![...found.keys()].some((k) => k !== key && standsIn(k, key))).map(([, w]) => w);
  return { ask: ask.length ? ask : null };
}

/** AI text that breaks a rule is dropped. Typed text is never dropped: what it breaks is asked about. */
export function checkChange(ctx: CheckContext, c: Change): { drop: string } | { ask: string[] | null } {
  if (!c.typed) {
    const line = ctx.lines.get(c.lineId ?? '');
    if (!line) return { drop: 'not a printed line' };
    if (c.others.has(line.id)) return { drop: 'second change to the line' };
    if (c.old !== line.text) return { drop: 'the line changed' };
  }
  if (c.text === c.old) return { ask: null };
  const text = normNfc(c.text);
  const old = normNfc(c.old);
  // In typed text a term's own figure ("ISO 27001") says nothing new. A term with none stays: the word after a figure
  // is part of what it says.
  const own = c.typed && c.text !== c.ai ? c.spellings.filter((s) => numberTokens(s).length) : [];
  const numbers = figures(without(c.old, own), without(c.text, own));
  const heads = ctx.heads.filter((h) => standsIn(text, normNfc(h)) && !standsIn(old, normNfc(h)));
  if (!c.typed) {
    if (!numbers.same) return { drop: 'numbers changed' };
    if (heads.length) return { drop: 'adds a date, title or employer' };
    if (c.needTerm !== false && !c.spellings.some((s) => standsIn(text, normNfc(s)))) return { drop: 'no term' };
  }
  const told = (c.facts ?? []).flatMap(numberTokens);
  const had = new Set(numberTokens(c.old).map((t) => t.token));
  const now = numberTokens(c.text);
  // A fact answers for a figure the line did not have; one of its own that moved is still asked.
  const figured = numbers.words.filter((w) => had.has(w) || !now.filter((t) => t.token === w).every((t) => holdsFigure(told, t)));
  const named = heads.filter((h) => !c.facts?.some((f) => standsIn(normNfc(f), normNfc(h))));
  return askOf([...figured, ...named, ...newWords(ctx, c)]);
}
