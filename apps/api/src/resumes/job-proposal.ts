import { isOut, lineOf, normNfc, WORDING_MAX_TEXT, type Career, type prompts, type JobResumeCall, type StoredMatch, type WordingChange, type WordingDraft } from '@jh/shared';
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

/** No request touches these (backlog 250): words the person typed, a "Yes" after them included, and a term they said they used. What reads
 * as its record line, or stands at its old words, is no one's. */
export const isLocked = (draft: Pick<WordingDraft, 'missing'>, c: WordingChange) =>
  c.status === 'new' && (draft.missing.some((m) => m.answer?.used && c.terms.includes(m.term)) || (lineOf(c) !== c.old && (!!c.yours || c.text !== c.ai)));

/** `over`: a request's reply (backlog 250). It lands on that draft, under the same checks: new words are compared with the general resume's
 * line or an added line's facts, never with the draft's. `landed` and `locked` are the changes it made, and those it may not touch. */
export function fromJobReply({ reply, terms, ctx, offers, sent, newId, over }: {
  reply: JobResumeCall;
  terms: Terms;
  ctx: CheckContext;
  offers: Offers;
  sent: SentLine[];
  newId: () => string;
  over?: { draft: WordingDraft; reason: string; backs: string[] };
}): { draft: WordingDraft; dropped: Record<string, number>; landed: string[]; locked: string[] } {
  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
  };
  // A request's answer may find the record changed: a line that is gone or has other words is not the one it was sent.
  const usable = new Map(sent.filter((l) => !over || (ctx.lines.get(l.id)?.text ?? ctx.record.get(l.id)) === l.text).map((l) => [l.id, l]));
  /** A printed line the AI saw; a hidden one takes no change. */
  const lineAt = (id: string) => (usable.has(id) ? ctx.lines.get(id) : undefined);
  const changes: WordingChange[] = over ? structuredClone(over.draft.changes) : [];
  const taken = new Set<string>();
  const landed = new Set<string>();
  const locked = new Set<string>();
  const why = (s: string) => over?.reason ?? reasonOf(s);
  /** What the draft makes of a line, by the line's id or an added line's own. One at its old words is no change. */
  const live = (id: string) => changes.find((c) => c.status === 'new' && (c.lineId === null ? c.id : c.lineId) === id);
  const make = (c: Pick<WordingChange, 'lineId' | 'job' | 'kind' | 'old' | 'ai' | 'text' | 'reason'> & Partial<WordingChange>): WordingChange =>
    ({ id: newId(), terms: [], plus: [], checked: null, status: 'new', ...c });
  const land = (c: Parameters<typeof make>[0]): boolean => {
    if (landed.size >= MAX.changes) {
      drop('over the cap');
      return false;
    }
    // One change per line: a line keeps the card it has.
    const at = over ? changes.findIndex((x) => (c.lineId === null ? x.id === c.id : x.lineId === c.lineId)) : -1;
    const next = make(at < 0 ? c : { ...c, id: changes[at].id });
    if (at < 0) changes.push(next);
    else changes[at] = next;
    landed.add(next.id);
    if (c.lineId !== null) taken.add(c.lineId);
    return true;
  };
  /** The person's: said, not changed. */
  const theirs = (id: string) => {
    const c = live(id);
    if (!over || !c || !isLocked(over.draft, c)) return false;
    locked.add(c.id);
    drop('your words');
    return true;
  };
  /** At its old words again. Its question waits for "Use the new version". */
  const takeBack = (c: WordingChange) => {
    const words = c.aiAsk ?? c.ask?.words;
    const { ask, before, yours, ...rest } = c;
    changes[changes.indexOf(c)] = { ...rest, status: 'old', checked: null, ...(words && { aiAsk: words }) };
    landed.add(c.id);
  };
  /** The line a change is for, or why it takes none. */
  const free = (id: string) => {
    const line = lineAt(id);
    if (!line) drop('not a line it was sent');
    else if (theirs(line.id)) return undefined;
    // A request's later word on a line replaces its earlier one.
    else if (!over && taken.has(line.id)) drop('second change to the line');
    else return line;
    return undefined;
  };

  /** The words of a printed line, punctuation aside, are not said a second time. */
  const printedAs = (text: string, but?: string) => [...ctx.lines.values()].some((l) => l.id !== but && bare(l.text) === bare(text));
  /** Nor by two proposals, nor by a line the draft prints already. */
  const proposed = (text: string, but?: WordingChange) => changes.some((c) => c !== but && c.status === 'new' && bare(lineOf(c)) === bare(text));

  const form = (word: string) => one(keyOf(word));
  const yours = [...ctx.record.values(), ...ctx.mine].flatMap(tokens).map(form);
  /** Offered terms `text` writes with a word that no record line and no skill of yours has: asked about, wherever they were offered. */
  const unbacked = (text: string) =>
    terms.worded.flatMap((t) => [t.term, ...t.or]).filter((name) => says(text, name) && tokens(name).some((w) => !small(w) && !yours.some((y) => sameWord(y, form(w)))));

  /** What an added line claims beyond its facts, or why it cannot stand. */
  const checkNew = (under: string, facts: SentLine[], text: string) => {
    const out = checkAdded(ctx, { under, facts, text });
    if ('drop' in out) return out;
    const claims = newClaims(facts.map((f) => ctx.record.get(f.id)!).join(' | '), text, ctx.mine, terms.worded.flatMap((t) => [t.term, ...t.or]));
    return askOf([...(out.ask ?? []), ...claims, ...unbacked(text)]);
  };

  for (const id of over?.backs ?? []) {
    const c = live(id);
    if (!c) drop('already there');
    else if (!theirs(id)) takeBack(c);
  }

  /** The terms a change says already: the first one stays. */
  const claimed = new Set<string>();
  for (const r of reply.rewords) {
    const text = oneLine(r.text);
    // A line this resume added: its facts are what it is held against.
    const added = over && live(r.lineId);
    if (added && added.lineId === null) {
      if (theirs(r.lineId)) continue;
      const facts = (added.facts ?? []).flatMap((f) => usable.get(f.id) ?? []);
      const no = text === oneLine(lineOf(added)) ? 'no new words' : unfit(text) ?? (printedAs(text) || proposed(text, added) ? 'already a line' : null);
      const out = no ? { drop: no } : checkNew(added.job!, facts, text);
      if ('drop' in out) drop(out.drop);
      else land({ id: added.id, lineId: null, job: added.job, kind: 'added', old: '', ai: text, text, reason: why(''), facts: added.facts, ...(added.after !== undefined && { after: added.after }), ...(out.ask && { ask: { words: out.ask, ok: false } }) });
      continue;
    }
    const line = free(r.lineId);
    if (!line) continue;
    const was = over && live(line.id);
    const moved = was?.kind === 'moved' ? { kind: 'moved' as const, after: was.after } : null;
    // Back at the general resume's words: a moved line keeps its place.
    if (was && text === oneLine(line.text) && text !== oneLine(lineOf(was))) {
      if (moved) land({ ...moved, lineId: line.id, job: null, old: line.text, ai: line.text, text: line.text, reason: why('') });
      else takeBack(was);
      continue;
    }
    const now = was ? lineOf(was) : line.text;
    const no =
      text === oneLine(now) ? 'no new words'
      : unfit(text) ?? (line.kind === 'list' && line.text.includes(':') && !/^[^:]*:.*[\p{L}\p{N}]/u.test(text) ? 'nothing left after its label'
      : line.kind === 'list' && labelOf(text) !== labelOf(line.text) ? 'a list\'s label changed'
      : printedAs(text, line.id) || proposed(text, was) ? 'already a line'
      : null);
    if (no) {
      drop(no);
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
      if (entries(text).length - entries(now).length > MAX.entries) {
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
    const carried = here.filter((t) => !again.includes(t) && (over || r.terms.some((name) => keyOf(name) === t.key)) && says(text, t.term)).map((t) => t.term);
    if (land({ lineId: line.id, job: null, ...(moved ?? { kind: 'reworded' }), old: line.text, ai: text, text, reason: why(r.reason), terms: [...new Set([...(was?.terms.filter((t) => says(text, t)) ?? []), ...carried])], ...(asked.length && { ask: { words: asked, ok: false } }) })) told.forEach((t) => claimed.add(t.key));
  }

  /** The line that introduces the summary or a job: nothing goes before it. */
  const firstOf = (job: string | null, gone?: Set<string | null>) =>
    [...ctx.lines.values()].find((l) => (job === null ? l.kind === 'summary' : l.job === job) && !gone?.has(l.id))?.id;

  /** A request's new line may be one that was taken out: its card comes back with the new words, so no second card prints the line twice.
   * The same words fit anywhere; another word only fits under a job on a fact it shares, and only where the card still holds the AI's own
   * words, so what the person typed is never overwritten. Of two that fit, the one with the same words, else the first. */
  const backOf = (under: string, text: string, facts: string[]) => {
    const takenOut = changes.filter((c) => c.lineId === null && c.status === 'old' && c.job === under);
    return takenOut.find((c) => bare(c.text) === bare(text))
      ?? (under === 'summary' ? undefined : takenOut.find((c) => c.text === c.ai && c.facts?.some((f) => facts.includes(f.id))));
  };

  let adds = 0;
  for (const a of reply.adds) {
    const text = oneLine(a.text);
    const facts = [...new Set(a.facts)].map((id) => usable.get(id));
    const known = facts.filter((f) => f !== undefined);
    const no =
      unfit(text) ?? (known.length < facts.length ? 'a fact it was not sent'
      : printedAs(text) || proposed(text) ? 'already a line'
      // A note of yours, or an earlier line, says that fact under the job already.
      : a.under !== 'summary' && changes.some((c) => c.lineId === null && c.status === 'new' && c.facts?.some((f) => a.facts.includes(f.id))) ? 'already a line'
      : null);
    if (no) {
      drop(no);
      continue;
    }
    const out = checkNew(a.under, known, text);
    // Under a job only what was never on the resume: the rest the job says already.
    if ('drop' in out) drop(out.drop);
    else if (a.under !== 'summary' && known.some((f) => !f.off)) drop('a job fact that is on the resume');
    else if (adds >= MAX.adds) drop('second added line');
    else {
      const { ask } = out;
      // A place outside the group the new line lands in would do nothing.
      const group = ctx.landing.get(a.under);
      const placed = a.after === null
        ? group?.[0] !== firstOf(a.under === 'summary' ? null : a.under)
        : !!lineAt(a.after) && !!group?.includes(a.after);
      // A line taken out and asked for again lands on its own card.
      const back = over ? backOf(a.under, text, known.map((f) => f.id)) : undefined;
      if (land({
        id: back?.id ?? newId(), lineId: null, job: a.under, kind: 'added', old: '', ai: text, text, reason: why(a.reason),
        facts: known.map((f) => ({ id: f.id, text: ctx.record.get(f.id)! })),
        // A note for a term the person said they used stays that term's.
        ...(back && { terms: back.terms.filter((t) => says(text, t)) }),
        ...(placed && { after: a.after }),
        ...(ask && { ask: { words: ask, ok: false } }),
      })) adds++;
    }
  }

  let summaryOuts = 0;
  // Lines each job still prints.
  const left = new Map<string, number>();
  const had = (job: string) => [...ctx.lines.values()].filter((l) => l.job === job).length;
  for (const c of changes.filter(isOut)) {
    const job = ctx.lines.get(c.lineId ?? '')?.job;
    if (job) left.set(job, (left.get(job) ?? had(job)) - 1);
  }
  for (const o of reply.outs) {
    const line = free(o.lineId);
    if (!line) continue;
    const was = live(line.id);
    if (was && isOut(was)) {
      drop('already there');
      continue;
    }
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
    if (!land({ lineId: line.id, job: null, kind: 'out', old: line.text, ai: '', text: '', reason: why(o.reason) })) continue;
    if (remain === null) summaryOuts++;
    else left.set(line.job!, remain);
  }

  // As `arrange` will move them, one after the other, and as it reads with the left-out lines gone.
  const order = ctx.groups.map((g) => [...g]);
  const moves = (group: string[]) => changes.filter((c) => c.status === 'new' && c.after !== undefined && c.lineId !== null && group.includes(c.lineId));
  const put = (group: string[], id: string, after: string | null) => {
    const next = group.filter((x) => x !== id);
    next.splice(after === null ? 0 : next.indexOf(after) + 1, 0, id);
    return next;
  };
  if (over) order.forEach((g, i) => { order[i] = moves(g).reduce((o, c) => put(o, c.lineId!, c.after!), g); });
  const gone = new Set(changes.filter(isOut).map((c) => c.lineId));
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
    const next = put(group, line.id, m.after);
    const [was, now] = [shown(group), shown(next)];
    if (now.join() === was.join()) {
      drop('already there');
      continue;
    }
    // A skills list has no opening line. A person who asks for it may put another one first.
    if (!over && line.kind !== 'list' && was[0] === firstOf(line.job, gone) && now[0] !== was[0]) {
      drop('before the first line');
      continue;
    }
    // The words it has stay, with their question.
    const c = live(line.id);
    const words = c ? lineOf(c) : line.text;
    if (land({
      lineId: line.id, job: null, kind: 'moved', old: line.text, ai: words, text: words, after: m.after, reason: why(m.reason), terms: c?.terms ?? [],
      ...(c?.ask && { ask: c.ask }), ...(c?.aiAsk && { aiAsk: c.aiAsk }),
    })) order[at] = next;
  }
  if (over) {
    // Each moved line hangs on the nearest earlier one that did not move, the last of them first: neither a second move nor one taken
    // back shifts another.
    for (const group of order) {
      const all = moves(group);
      if (!all.some((c) => landed.has(c.id))) continue;
      const places = all.map((c) => changes.indexOf(c));
      const stays = (id: string) => !all.some((c) => c.lineId === id);
      all.sort((a, b) => group.indexOf(b.lineId!) - group.indexOf(a.lineId!)).forEach((c, i) => {
        changes[places[i]] = { ...c, after: group.slice(0, group.indexOf(c.lineId!)).filter(stays).at(-1) ?? null };
      });
    }
    return { draft: { ...over.draft, changes }, dropped, landed: [...landed], locked: [...locked] };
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
    landed: [...landed],
    locked: [],
  };
}
