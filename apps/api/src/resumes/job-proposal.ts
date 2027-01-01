import { lineOf, normNfc, WORDING_MAX_TEXT, type Career, type prompts, type JobResumeCall, type StoredMatch, type WordingChange, type WordingDraft } from '@jh/shared';
import { allLines, fieldValue } from '../career/merge';
import { tokens, type SourceText } from '../career/text';
import { printedJob } from './document';
import { figuresOf } from './figures';
import { checkAdded, checkReword, newClaims } from './job-check';
import { echoes, one, oneLine, sameWord, small, together, type JobTerm, type jobTerms } from './job-terms';
import { askOf, type CheckContext } from './wording-check';
import { missingOf } from './wording-draft';
import { keyOf, says } from './wording-find';
import { sendable, type PrintedLine } from './wording-lines';

/** Backlog 248 (design 4.3, 4.4): what one job's call is sent, and what of its reply becomes the draft. Code decides; a proposal that
 * fails is dropped and the old words stay. */

/** `off`: in the record, not on the general resume. */
export type SentLine = PrintedLine & { off?: true };
type Terms = ReturnType<typeof jobTerms>;
/** Each worded term with the lines that say it in other words, best first. */
type Offers = { term: string; or?: string[]; need: JobTerm['need']; lines: string[] }[];

const MAX = { changes: 12, adds: 1, box: 8, reason: 100, lines: 3, entries: 3 };

/** The lines that hold a term's words; the one that holds most of them first. */
function linesFor({ hints, term, or }: JobTerm, lines: PrintedLine[]): string[] {
  return lines
    .map(({ id, text }) => ({ id, held: hints.filter((h) => echoes(normNfc(text), h, [term, ...or])).reduce((n, h) => n + h.split(/\s+/).length, 0) }))
    .filter((l) => l.held)
    .sort((a, b) => b.held - a.held)
    .slice(0, MAX.lines)
    .map((l) => l.id);
}

export function jobPromptInput({ post, match, career, ctx, terms, source, city }: {
  post: string;
  match: StoredMatch | null;
  career: Career;
  ctx: CheckContext;
  terms: Terms;
  source: Pick<SourceText, 'mask' | 'names'>;
  city: string | null;
}): { input: Parameters<typeof prompts.jobResume>[0]; sent: SentLine[]; offers: Offers } {
  const off = allLines(career).flatMap(({ line, box }): SentLine[] => {
    if (line.status !== 'in' || !line.off || ctx.lines.has(line.id)) return [];
    const at = ctx.jobLines.has(box) ? { kind: 'job' as const, job: box } : box === 'summary' ? { kind: 'summary' as const, job: null } : box === 'lists' ? { kind: 'list' as const, job: null } : null;
    return at ? [{ id: line.id, text: line.text, ...at, off: true }] : [];
  });
  const sent = sendable<SentLine>([...ctx.lines.values(), ...off], source, city);
  const printed = sent.filter((l) => !l.off);
  const offers = terms.worded.map((t) => ({ term: t.term, ...(t.or.length && { or: t.or }), need: t.need, lines: linesFor(t, printed) }));
  const safe = (text: string) => (sendable([{ text }], source, city).length ? text : '');
  return {
    sent,
    offers,
    input: {
      post,
      items: (match?.items ?? []).map(({ name, need, importance, quote }) => ({ name, need, importance, quote })),
      jobs: career.jobs.filter(printedJob).map((j) => ({ id: j.id, title: safe(fieldValue(j, 'title')), employer: safe(fieldValue(j, 'employer')) })),
      lines: sent.map(({ id, kind, job, off, text }) => {
        const group = ctx.groups.findIndex((g) => g.includes(id));
        return { id, kind, job, group: group < 0 ? null : group, ...(off && { off }), text };
      }),
      terms: offers,
      missing: [...terms.held, ...terms.missing].map((t) => t.term),
    },
  };
}

const WORD = /[\p{L}\p{N}]/u;
const bare = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** A word of Latin letters and another script's: it reads as one word and is not it. */
const mixed = (text: string) =>
  (text.match(/[\p{L}\p{M}]+/gu) ?? []).some((w) => /\p{Script=Latin}/u.test(w) && /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])\p{L}/u.test(w));
/** Why an AI line cannot stand, whatever it would replace. */
const unfit = (text: string) => (!WORD.test(text) ? 'no new words' : text.length > WORDING_MAX_TEXT ? 'too long' : mixed(text) ? 'mixed scripts' : null);

/** A skills list's name. */
const labelOf = (s: string) => /^[^:]*:/.exec(s)?.[0] ?? '';
/** What a skills list names, one in brackets on its own too. */
const entries = (s: string) =>
  s.slice(labelOf(s).length).split(/[,()[\]]/).map((e) => e.trim().replace(/[.;]+$/, '')).filter((e) => WORD.test(e));
const low = (s: string) => s.normalize('NFC').toLowerCase();

/** At most `MAX.reason` characters, cut between words. */
const cut = (s: string) => {
  const all = Array.from(s);
  if (all.length <= MAX.reason) return s;
  const head = all.slice(0, MAX.reason).join('');
  const at = head.lastIndexOf(' ');
  return `${at > 0 ? head.slice(0, at).trimEnd() : all.slice(0, MAX.reason - 1).join('')}…`;
};

/** The sentence about My skills is code's alone. */
const reasonOf = (s: string) => {
  const reason = cut(oneLine(s));
  return reason.normalize('NFKC').replace(/\P{L}/gu, '').toLowerCase().includes('myskills') ? '' : reason;
};

export function fromJobReply({ reply, terms, ctx, offers, sent, newId }: {
  reply: JobResumeCall;
  terms: Terms;
  ctx: CheckContext;
  offers: Offers;
  sent: SentLine[];
  newId: () => string;
}): { draft: WordingDraft; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
  };
  const usable = new Map(sent.map((l) => [l.id, l]));
  /** A printed line the AI saw; a hidden one takes no change. */
  const lineAt = (id: string) => (usable.has(id) ? ctx.lines.get(id) : undefined);
  const changes: WordingChange[] = [];
  const taken = new Set<string>();
  const make = (c: Pick<WordingChange, 'lineId' | 'job' | 'kind' | 'old' | 'ai' | 'text' | 'reason'> & Partial<WordingChange>): WordingChange =>
    ({ id: newId(), terms: [], plus: [], checked: null, status: 'new', ...c });
  const land = (c: Parameters<typeof make>[0]): boolean => {
    if (changes.length >= MAX.changes) {
      drop('over the cap');
      return false;
    }
    changes.push(make(c));
    if (c.lineId !== null) taken.add(c.lineId);
    return true;
  };
  /** The line a change is for, or why it takes none. */
  const free = (id: string) => {
    const line = lineAt(id);
    if (!line) drop('not a line it was sent');
    else if (taken.has(line.id)) drop('second change to the line');
    else return line;
    return undefined;
  };

  /** The words of a printed line, punctuation aside, are not said a second time. */
  const printedAs = (text: string, but?: string) => [...ctx.lines.values()].some((l) => l.id !== but && bare(l.text) === bare(text));
  /** Nor by two proposals. */
  const proposed = (text: string) => changes.some((c) => bare(c.ai) === bare(text));

  const form = (word: string) => one(keyOf(word));
  const yours = [...ctx.record.values(), ...ctx.mine].flatMap(tokens).map(form);
  /** Offered terms `text` writes with a word that no record line and no skill of yours has: asked about, wherever they were offered. */
  const unbacked = (text: string) =>
    terms.worded.flatMap((t) => [t.term, ...t.or]).filter((name) => says(text, name) && tokens(name).some((w) => !small(w) && !yours.some((y) => sameWord(y, form(w)))));

  /** The terms a change says already: the first one stays. */
  const claimed = new Set<string>();
  for (const r of reply.rewords) {
    const line = free(r.lineId);
    if (!line) continue;
    const text = oneLine(r.text);
    const why =
      text === oneLine(line.text) ? 'no new words'
      : unfit(text) ?? (line.kind === 'list' && line.text.includes(':') && !/^[^:]*:.*[\p{L}\p{N}]/u.test(text) ? 'nothing left after its label'
      : line.kind === 'list' && labelOf(text) !== labelOf(line.text) ? 'a list\'s label changed'
      : printedAs(text, line.id) || proposed(text) ? 'already a line'
      : null);
    if (why) {
      drop(why);
      continue;
    }
    // A skills list says what you have: any term the resume says elsewhere may stand there.
    const here = terms.worded.filter((t) => line.kind === 'list' || offers.some((o) => o.term === t.term && o.lines.includes(line.id)));
    const out = checkReword(ctx, { lineId: line.id, old: line.text, text, spellings: here.flatMap((t) => t.spellings) });
    if ('drop' in out) {
      drop(out.drop);
      continue;
    }
    const said = (name: string) => says(text, name) && !says(line.text, name);
    const told = terms.worded.filter((t) => [t.term, ...t.or].some(said));
    const again = told.filter((t) => claimed.has(t.key));
    if (again.length && again.length === told.length) {
      drop('a term another line says');
      continue;
    }
    // A known name the line has: "incident-investigation" says "Incident investigation".
    let asked = (out.ask ?? []).filter((w) => !ctx.known.includes(w) || !together(line.text, w));
    if (line.kind !== 'list') {
      // A term on a line that does not hold it, and another name for one that does, are asked about as they stand.
      const sure = here.filter((t) => t.spellings.includes(t.term)).map((t) => t.term);
      const names = terms.worded.flatMap((t) => [t.term, ...t.or]).filter((name) => !sure.includes(name));
      asked = askOf([...asked, ...newClaims(line.text, text, [...sure, ...ctx.mine], names)]).ask ?? [];
    } else {
      const had = new Set(entries(line.text).map(low));
      const fresh = entries(text).filter((e) => !had.has(low(e)));
      // A list says what you have: "this or that" says neither.
      if (fresh.some((e) => /\S\s+or\s+\S/i.test(e))) {
        drop('an "or" entry in a list');
        continue;
      }
      if (entries(text).length - entries(line.text).length > MAX.entries) {
        drop('too many new entries in a list');
        continue;
      }
      const named = new Set([...here.flatMap((t) => t.spellings), ...ctx.mine].map(keyOf));
      const unknown = fresh.filter((e) => !named.has(keyOf(e)) && !together(line.text, e));
      // "CloudWatch observability" is neither; "API latency" is a name the post has for what "Latency" said.
      const others = new Set(here.flatMap((t) => [t.term, ...t.or]).map(keyOf));
      if (unknown.some((e) => !others.has(keyOf(e)) && [...had].some((h) => says(e, h)))) {
        drop('words joined to a list entry');
        continue;
      }
      asked = askOf([...asked, ...unknown]).ask ?? [];
    }
    asked = askOf([...asked, ...unbacked(text)]).ask ?? [];
    const carried = here.filter((t) => !again.includes(t) && r.terms.some((name) => keyOf(name) === t.key) && says(text, t.term)).map((t) => t.term);
    if (land({ lineId: line.id, job: null, kind: 'reworded', old: line.text, ai: text, text, reason: reasonOf(r.reason), terms: carried, ...(asked.length && { ask: { words: asked, ok: false } }) })) told.forEach((t) => claimed.add(t.key));
  }

  /** The line that introduces the summary or a job: nothing goes before it. */
  const firstOf = (job: string | null, gone?: Set<string | null>) =>
    [...ctx.lines.values()].find((l) => (job === null ? l.kind === 'summary' : l.job === job) && !gone?.has(l.id))?.id;

  let adds = 0;
  for (const a of reply.adds) {
    const text = oneLine(a.text);
    const facts = [...new Set(a.facts)].map((id) => usable.get(id));
    const known = facts.filter((f) => f !== undefined);
    const why =
      unfit(text) ?? (known.length < facts.length ? 'a fact it was not sent'
      : printedAs(text) || proposed(text) ? 'already a line'
      : null);
    if (why) {
      drop(why);
      continue;
    }
    const out = checkAdded(ctx, { under: a.under, facts: known, text });
    // Under a job only what was never on the resume: the rest the job says already.
    if ('drop' in out) drop(out.drop);
    else if (a.under !== 'summary' && known.some((f) => !f.off)) drop('a job fact that is on the resume');
    else if (adds >= MAX.adds) drop('second added line');
    else {
      const claims = newClaims(known.map((f) => ctx.record.get(f.id)!).join(' | '), text, ctx.mine, terms.worded.flatMap((t) => [t.term, ...t.or]));
      const ask = askOf([...(out.ask ?? []), ...claims, ...unbacked(text)]).ask;
      // A place outside the group the new line lands in would do nothing.
      const group = ctx.landing.get(a.under);
      const placed = a.after === null
        ? group?.[0] !== firstOf(a.under === 'summary' ? null : a.under)
        : !!lineAt(a.after) && !!group?.includes(a.after);
      if (land({
        lineId: null, job: a.under, kind: 'added', old: '', ai: text, text, reason: reasonOf(a.reason),
        facts: known.map((f) => ({ id: f.id, text: ctx.record.get(f.id)! })),
        ...(placed && { after: a.after }),
        ...(ask && { ask: { words: ask, ok: false } }),
      })) adds++;
    }
  }

  let summaryOuts = 0;
  // Lines each job still prints.
  const left = new Map<string, number>();
  const had = (job: string) => [...ctx.lines.values()].filter((l) => l.job === job).length;
  for (const o of reply.outs) {
    const line = free(o.lineId);
    if (!line) continue;
    if (line.kind !== 'summary' && line.kind !== 'job') {
      drop('not a summary or job line');
      continue;
    }
    if (figuresOf(line.text).length) {
      drop('holds a figure');
      continue;
    }
    if (line.kind === 'summary' && summaryOuts) {
      drop('a second summary line');
      continue;
    }
    const remain = line.job === null ? null : (left.get(line.job) ?? had(line.job)) - 1;
    if (remain !== null && remain < Math.min(2, had(line.job!))) {
      drop('a job keeps 2 lines');
      continue;
    }
    if (!land({ lineId: line.id, job: null, kind: 'out', old: line.text, ai: '', text: '', reason: reasonOf(o.reason) })) continue;
    if (remain === null) summaryOuts++;
    else left.set(line.job!, remain);
  }

  // As `arrange` will move them, one after the other, and as it reads with the left-out lines gone.
  const order = ctx.groups.map((g) => [...g]);
  const gone = new Set(changes.filter((c) => c.kind === 'out').map((c) => c.lineId));
  const shown = (group: string[]) => group.filter((id) => !gone.has(id));
  for (const m of reply.moves) {
    const line = free(m.lineId);
    if (!line) continue;
    const at = order.findIndex((g) => g.includes(line.id));
    const group = order[at];
    if (!group || m.after === line.id || (m.after !== null && !group.includes(m.after))) {
      drop('not in its group');
      continue;
    }
    const next = group.filter((id) => id !== line.id);
    next.splice(m.after === null ? 0 : next.indexOf(m.after) + 1, 0, line.id);
    const [was, now] = [shown(group), shown(next)];
    if (now.join() === was.join()) {
      drop('already there');
      continue;
    }
    // A skills list has no opening line.
    if (line.kind !== 'list' && was[0] === firstOf(line.job, gone) && now[0] !== was[0]) {
      drop('before the first line');
      continue;
    }
    if (land({ lineId: line.id, job: null, kind: 'moved', old: line.text, ai: line.text, text: line.text, after: m.after, reason: reasonOf(m.reason) })) order[at] = next;
  }

  /** The skills list the AI names for a term. */
  const homeOf = (term: string) =>
    reply.homes.filter((h) => keyOf(oneLine(h.term)) === keyOf(term)).map((h) => lineAt(h.lineId)).find((l) => l?.kind === 'list');
  const homes = new Map<PrintedLine, JobTerm[]>();
  const homeless: JobTerm[] = [];
  for (const t of terms.held) {
    const line = homeOf(t.term);
    if (line) homes.set(line, [...(homes.get(line) ?? []), t]);
    else homeless.push(t);
  }
  const placed: JobTerm[] = [];
  // A term the person's own lists hold is added by code, past the cap on the AI's proposals.
  for (const [line, all] of homes) {
    let c = changes.find((x) => x.lineId === line.id);
    const base = c?.text ?? line.text;
    const room = Math.max(0, MAX.entries - Math.max(0, entries(base).length - entries(line.text).length));
    const fits = new Set(all.filter((t) => !says(base, t.term)).slice(0, room));
    const list = all.filter((t) => says(base, t.term) || fits.has(t));
    homeless.push(...all.filter((t) => !list.includes(t)));
    if (!list.length) continue;
    const names = list.map((t) => t.term).filter((name) => !says(base, name));
    const text = [base.replace(/[\s.,;]+$/, ''), ...names].join(', ');
    if (text.length > WORDING_MAX_TEXT) {
      homeless.push(...list);
      continue;
    }
    if (!c) changes.push((c = make({ lineId: line.id, job: null, kind: 'added', old: line.text, ai: line.text, text: line.text, reason: '' })));
    c.terms = [...c.terms, ...list.map((t) => t.term)];
    placed.push(...list);
    // The AI's own words say them: its card stays as it is.
    if (!names.length) continue;
    const reason = c.reason ? `${c.reason} ${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} in My skills.` : `The post asks for ${names.join(', ')}. ${names.length > 1 ? 'They are' : 'It is'} in My skills.`;
    Object.assign(c, { kind: c.kind === 'moved' ? 'moved' : 'added', ai: text, text, reason });
  }

  // What a change already writes is not asked about.
  const written = ({ term, choices = [] }: JobTerm) => [term, ...choices].some((name) => changes.some((c) => says(lineOf(c), name)));
  const box = [...homeless, ...terms.missing].filter((t) => !written(t)).sort((a, b) => Number(a.need === 'nice') - Number(b.need === 'nice')).slice(0, MAX.box);
  const entry = (group: 'worded' | 'missing') => ({ term, key, spellings }: JobTerm) => ({ term, key, spellings, jobs: 1, group });
  const miss = (t: JobTerm) => missingOf({ ...t, spellings: [t.term, ...(t.choices ?? [])], jobs: 1 }, homeOf(t.term)?.id ?? null, null);
  return {
    draft: { terms: [...[...terms.worded, ...placed].map(entry('worded')), ...box.map(entry('missing'))], changes, missing: box.map(miss), jobs: 1, removed: 0 },
    dropped,
  };
}
