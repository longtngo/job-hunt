import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { lineOf, openAsk, WORDING_MAX_TEXT, WORDING_REFUSED, type Career, type ResumeWordingCall, type WordingChange, type WordingDraft, type WordingMissing, type WordingPut } from '@jh/shared';
import { applyEdit } from '../career/edit';
import { norm } from '../career/text';
import { askEdit } from './job-check';
import { checkChange, type CheckContext } from './wording-check';
import { keyOf, says, type FoundTerm, type findTerms } from './wording-find';

/** Backlog 247, the draft (design 4): the AI's reply and the person's answers, folded into line changes. */

/** The most skills in the box, both kinds together. The ones you keep off come after them. */
const BOX = 12;

const changed = () => new ConflictException('It changed. Look again.');

const named = (term: FoundTerm, name: string) => term.spellings.some((s) => keyOf(s) === keyOf(name));
const asked = (jobs: number, term: string) => `${jobs} jobs ask for ${term}.`;
/** An entry of the box. */
export const missingOf = (
  { term, key, spellings, jobs, choices }: Pick<WordingMissing, 'term' | 'key' | 'spellings' | 'jobs' | 'choices'>,
  home: string | null,
  answer: WordingMissing['answer'],
): WordingMissing => ({ term, key, spellings, jobs, home, answer, ...(choices && { choices }) });
const fresh = (c: Pick<WordingChange, 'id' | 'lineId' | 'job' | 'kind' | 'old' | 'ai' | 'text' | 'reason' | 'terms' | 'plus'>): WordingChange =>
  ({ ...c, checked: null, status: 'new' });

export function fromProposal(
  found: ReturnType<typeof findTerms>,
  groups: { lineId: string; terms: { term: string }[] }[],
  reply: ResumeWordingCall,
  ctx: CheckContext,
  newId: () => string,
): WordingDraft {
  const others = new Set<string>();
  const changes: WordingChange[] = [];
  for (const r of reply.changes) {
    const old = ctx.lines.get(r.lineId)?.text ?? '';
    const text = r.text.trim();
    // Only what this line was offered and its new words say. A term is offered to one line, so no two changes count it.
    const offered = groups.find((g) => g.lineId === r.lineId)?.terms.map((t) => t.term) ?? [];
    const terms = [...new Set(r.terms.flatMap((name) => found.worded.filter((t) => named(t, name))))]
      .filter((t) => offered.includes(t.term) && says(text, t.term));
    if (text === old || text.length > WORDING_MAX_TEXT) continue;
    // With no term left, the check drops it.
    const out = checkChange(ctx, { lineId: r.lineId, job: null, old, text, spellings: terms.map((t) => t.term), typed: false, others });
    if ('drop' in out) continue;
    others.add(r.lineId);
    changes.push({
      ...fresh({
        id: newId(), lineId: r.lineId, job: null, kind: 'reworded', old, ai: text, text, plus: [],
        terms: terms.map((t) => t.term),
        reason: `${asked(terms[0].jobs, terms[0].term)} ${Array.from(r.reason).slice(0, 120).join('')}`,
      }),
      ...(out.ask && { ask: { words: out.ask, ok: false } }),
    });
  }
  const counted = [...found.worded, ...found.missing];
  const miss = (t: FoundTerm, answer: WordingMissing['answer']) =>
    missingOf(t, reply.homes.find((h) => named(t, h.term) && ctx.lines.get(h.lineId)?.kind === 'list')?.lineId ?? null, answer);
  // A skill no kept change names joins the ones the resume does not have.
  const open = counted.filter((t) => !changes.some((c) => says(c.text, t.term)))
    .sort((a, b) => b.jobs - a.jobs || (a.key < b.key ? -1 : 1)).slice(0, BOX);
  return {
    terms: counted.map(({ term, key, spellings, jobs, group }) => ({ term, key, spellings, jobs, group })),
    changes,
    missing: [...open.map((t) => miss(t, null)), ...found.kept.map((t) => miss(t, { used: false }))],
    jobs: new Set(counted.flatMap((t) => t.jobIds)).size,
    removed: 0,
  };
}

/** A term no change carries any more is unanswered again. One the + wrote to the record stays answered: it is there. */
function free(d: WordingDraft, terms: string[]): void {
  for (const m of d.missing)
    if (!m.wrote && terms.includes(m.term) && !d.changes.some((c) => c.terms.includes(m.term))) m.answer = null;
}

/** +: the term goes at the end of its home line, and a note under its job. */
export function add(d: WordingDraft, m: WordingMissing, { job, note }: { job: string; note: string }, ctx: CheckContext, newId: () => string, reason = asked(m.jobs, m.term)): void {
  if (!ctx.jobLines.has(job)) throw new BadRequestException('That job is not on your resume.');
  let c = d.changes.find((x) => x.lineId !== null && x.lineId === m.home);
  const line = ctx.lines.get(m.home ?? '');
  // A home is a skills-list line: `fromProposal` kept no other.
  if (!c && line) {
    c = fresh({ id: newId(), lineId: line.id, job: null, kind: 'added', old: line.text, ai: line.text, text: line.text, reason, terms: [], plus: [] });
    d.changes.push(c);
  }
  if (c) {
    // Moved back, then +: the line stays where it was (248), with the terms that had been put on it.
    if (c.kind === 'moved' && c.status === 'old') {
      const plus = c.terms.filter((t) => says(c.text, t) && !says(c.old, t));
      Object.assign(c, { kind: 'added', status: 'new', ai: c.old, text: c.old, plus, reason });
      delete c.after;
      delete c.aiAsk;
    }
    // A cleared line starts again from its old words.
    if (c.status === 'old' || !c.text) {
      const out = c.text ? c.plus : c.terms;
      c.text ||= c.old;
      c.status = 'new';
      c.plus = [];
      c.terms = c.terms.filter((t) => !out.includes(t));
      free(d, out);
    }
    c.terms.push(m.term);
    // A line that already says it gets it once.
    if (!says(c.text, m.term)) c.plus.push(m.term);
  } else if (!note) throw new BadRequestException('Write what you did with it.');
  if (note) d.changes.push(fresh({ id: newId(), lineId: null, job, kind: 'added', old: '', ai: '', text: note, reason, terms: [m.term], plus: [] }));
}

/** Undo of +. */
export function takeOut(d: WordingDraft, m: WordingMissing): void {
  const c = d.changes.find((x) => x.lineId !== null && x.lineId === m.home && x.terms.includes(m.term));
  if (c) {
    // Only their own words can still say it: once they take it out there, Undo goes through.
    if (c.text !== c.ai && says(c.text, m.term))
      throw new ConflictException(`${WORDING_REFUSED.yourWords} Take ${m.term} out there.`);
    c.plus = c.plus.filter((t) => t !== m.term);
    c.terms = c.terms.filter((t) => t !== m.term);
  }
  d.changes = d.changes.filter((x) => !(x === c && x.text === x.old && x.ai === x.old && !x.plus.length) && !(x.lineId === null && x.terms.includes(m.term)));
}

type PutChange = WordingPut['changes'][number];
/** A job's save (backlog 248): a change may name a line with no change yet, empty text leaves a line out, and `answer` writes the
 * one term pressed. */
export type JobPut = { answer?: (next: WordingDraft) => void; /** A question "It's right" cannot close. */ blocked?: (c: WordingChange) => boolean };

/** The person's whole state over the stored draft. Every line is checked again; `draft` is not changed. */
export function applyPut(
  draft: WordingDraft,
  put: Omit<WordingPut, 'changes'> & { changes: (Omit<PutChange, 'id'> & { id?: string; lineId?: string })[] },
  ctx: CheckContext,
  newId: () => string,
  job?: JobPut,
): WordingDraft {
  const next = structuredClone(draft);
  const oks = new Set<string>();
  for (const p of put.changes) {
    let c = next.changes.find((x) => x.id === p.id);
    const line = job && !p.id ? ctx.lines.get(p.lineId ?? '') : undefined;
    // A line that has a change is edited by its id.
    if (line && !next.changes.some((x) => x.lineId === line.id)) {
      c = { ...fresh({ id: newId(), lineId: line.id, job: null, kind: 'reworded', old: line.text, ai: line.text, text: line.text, reason: '', terms: [], plus: [] }), facts: [{ id: line.id, text: line.text }] };
      next.changes.push(c);
    }
    if (!c) throw changed();
    if (p.ok) oks.add(c.id);
    // The editor shows the printed line; a PUT that only carries the card along sends its text.
    // At its old words the editor showed those, or words from before them: what it sends is meant.
    const typed = p.typed ? c.status === 'old' || p.text !== lineOf(c) : p.text !== c.text;
    // A cleared added line has no old words to lose: it is taken out, its words kept for "Use the new version".
    const cleared = !!job && typed && !p.text && !c.old;
    if (typed && !cleared) {
      if (!p.text && !job) throw new BadRequestException('Type the text.');
      c.text = p.text;
      // Back on the AI's words, the + terms they lack go on again. A card holds a `missing` term only by a + on its home line.
      // What was typed is the whole line: nothing goes on after it, and nothing after a cleared one.
      c.plus = c.text && !p.typed && c.text === c.ai ? c.terms.filter((t) => draft.missing.some((m) => m.term === t) && !says(c.ai, t)) : [];
      // Left out by the AI, then by the person: no words tell the two apart (backlog 250).
      if (job && p.typed && !c.text && !c.ai) c.yours = true;
    }
    // Words typed on a card at its old words are meant to print.
    c.status = cleared ? 'old' : typed && p.status === c.status ? 'new' : p.status;
    c.checked = p.checked;
  }
  // A line opened and left as it was is no change.
  if (job) next.changes = next.changes.filter((c) => !(c.kind === 'reworded' && !c.terms.length && !c.plus.length && c.ai === c.old && c.text === c.old));
  job?.answer?.(next);
  // A term sent twice is answered once.
  for (const p of new Map(put.missing.map((x) => [x.term, x])).values()) {
    // Against the stored answer: one a + here just freed is sent as it was, which is no new answer.
    const was = draft.missing.find((x) => x.term === p.term)?.answer;
    const m = next.missing.find((x) => x.term === p.term);
    if (was === undefined || !m) throw changed();
    const now = p.answer;
    if (isDeepStrictEqual(was, now)) continue;
    if (was === null && now?.used) add(next, m, now, ctx, newId);
    else if (was?.used && now === null) takeOut(next, m);
    else if (!(was === null && now?.used === false) && !(was?.used === false && now === null))
      throw new BadRequestException('Undo that answer first.');
    m.answer = now;
  }
  // Words of the AI about to be typed over: their questions are kept for "Use the new version".
  if (job)
    for (const c of next.changes) {
      const was = draft.changes.find((x) => x.id === c.id);
      if (was?.ask && was.text === was.ai) c.aiAsk ??= was.ask.words;
    }
  recheck(next, draft, oks, ctx, job);
  return next;
}

/** Every change of `next` asked again, in place. `draft` is what was stored; `oks` are the changes "It's right" is pressed on. */
export function recheck(next: WordingDraft, draft: WordingDraft, oks: Set<string>, ctx: CheckContext, job?: JobPut): void {
  for (const c of next.changes) {
    const was = draft.changes.find((x) => x.id === c.id);
    // The editor sends the printed line back: a longer one could never be saved. Only + terms make one.
    if (c.status === 'new' && lineOf(c).length > WORDING_MAX_TEXT)
      throw new BadRequestException(`That line is too long to take ${c.plus.at(-1)}.`);
    // The term itself too: a term kept off earlier has no entry in `terms`. A merged name counts only written whole, and not by the AI.
    const spellings = c.terms.flatMap((t) => [t, ...(next.terms.find((x) => x.term === t)?.spellings ?? []).filter((s) => says(lineOf(c), s) && !says(c.ai, s))]);
    let words: string[] | null;
    if (job) {
      words = askEdit(ctx, c, spellings);
    } else {
      const out = checkChange(ctx, { lineId: c.lineId, job: c.job, old: c.old, text: lineOf(c), spellings, typed: true, ai: c.ai, others: new Set() });
      words = 'ask' in out ? out.ask : null;
    }
    if (words) {
      // "It's right" answers the words shown for the text shown.
      const ok = oks.has(c.id) && was?.text === c.text && isDeepStrictEqual(was.ask?.words, words) && !job?.blocked?.({ ...c, ask: { words, ok: false } });
      c.ask = { words, ok };
    } else delete c.ask;
    if (c.checked !== lineOf(c) || openAsk(c)) c.checked = null;
    if (!job) continue;
    // "Put the old line back": what stood before the edit that opened the question; a second edit under it keeps the first.
    if (!openAsk(c)) delete c.before;
    else if (c.text !== (was?.text ?? c.old) || c.status !== (was?.status ?? 'new')) c.before ??= { text: was?.text ?? c.old, status: was?.status ?? 'new' };
  }
}

/** Drops what the record no longer holds: a change of a line that changed, a note of a job or summary that no longer prints, an
 * added line whose record lines changed or now print by themselves. A move that changed no word takes its line's new words instead. */
export function rebase(draft: WordingDraft, ctx: CheckContext): { draft: WordingDraft; removed: number } {
  const summary = [...ctx.lines.values()].some((l) => l.kind === 'summary');
  const stays = (c: WordingChange) => {
    if (c.lineId === null && c.facts?.some((f) => ctx.record.get(f.id) !== f.text)) return false;
    // A new resume now holds the added line: it prints by itself, and would print twice.
    if (c.lineId === null && c.facts?.some((f) => norm(ctx.lines.get(f.id)?.text ?? '') === norm(c.text) && ctx.lines.has(f.id))) return false;
    if (c.lineId === null) return c.job === 'summary' ? summary : ctx.jobLines.has(c.job ?? '');
    const words = ctx.lines.get(c.lineId)?.text;
    if (c.kind !== 'moved') return words === c.old;
    const group = ctx.groups.find((g) => g.includes(c.lineId!));
    return !!group && (c.after == null || group.includes(c.after)) && (words === c.old || c.text === c.old);
  };
  const next = structuredClone(draft);
  // A + note (no AI words) a new upload now prints: words the person edited go on that line, or it would print twice.
  for (const c of next.changes) {
    const line = c.lineId === null && c.ai === '' ? ctx.lines.get(c.facts?.[0]?.id ?? '') : undefined;
    if (line && norm(c.text) !== norm(c.facts![0].text) && norm(c.text) !== norm(line.text)) Object.assign(c, { lineId: line.id, job: null, kind: 'reworded', old: line.text, ai: line.text, terms: [], facts: undefined, after: undefined });
  }
  const dropped = next.changes.filter((c) => !stays(c));
  next.changes = next.changes.filter(stays);
  for (const c of next.changes) {
    const words = c.kind === 'moved' ? ctx.lines.get(c.lineId!)!.text : c.old;
    // A + term the new words say by themselves is not put on them a second time.
    if (words !== c.old) Object.assign(c, { old: words, ai: words, text: words, plus: c.plus.filter((t) => !says(words, t)), checked: null });
  }
  free(next, dropped.flatMap((c) => c.terms));
  // What another record line confirmed is asked again when that line changes or goes.
  for (const c of next.changes) {
    if (!c.facts?.some((f) => ctx.record.get(f.id) !== f.text)) continue;
    c.facts = c.facts.flatMap(({ id }) => {
      const text = ctx.record.get(id);
      return text === undefined ? [] : [{ id, text }];
    });
    const words = askEdit(ctx, c, c.terms);
    // A word already answered is not asked again while the words are the same.
    if (!words || (c.ask?.ok && words.every((w) => c.ask!.words.includes(w)))) continue;
    Object.assign(c, { ask: { words, ok: false }, checked: null });
    c.before ??= { text: c.old, status: 'old' };
  }
  // A skill whose rewrite went joins the box, unless the resume names it now. Its place there is a list line it was reworded on.
  const lines = [...ctx.lines.values()];
  for (const { term, key, spellings, jobs } of next.terms) {
    // By the AI's words: they also hold a skill it did not list, or one you edited out.
    const from = dropped.filter((x) => says(x.ai, term));
    if (!from.length || next.missing.some((m) => m.term === term) || [...lines, ...next.changes].some((x) => says(x.text, term))) continue;
    const home = from.find((x) => ctx.lines.get(x.lineId ?? '')?.kind === 'list')?.lineId ?? null;
    const at = next.missing.findIndex((m) => m.jobs < jobs || !next.terms.some((t) => t.term === m.term));
    next.missing.splice(at < 0 ? next.missing.length : at, 0, missingOf({ term, key, spellings, jobs }, home, null));
  }
  // A home that no longer prints takes no +.
  for (const m of next.missing) if (m.home !== null && !ctx.lines.has(m.home)) m.home = null;
  const removed = draft.changes.length - next.changes.length;
  next.removed += removed;
  return { draft: next, removed };
}

/** The record with the draft applied, and each change's line in it. Throws `EditRefused`. */
export function draftRecord(record: Career, draft: WordingDraft): { career: Career; ids: Record<string, string> } {
  const ids: Record<string, string> = {};
  let career = record;
  for (const c of draft.changes) {
    if (c.lineId !== null) ids[c.id] = c.lineId;
    const text = lineOf(c);
    // A left-out line stays in the record: `arrange` takes it out of the document.
    if (c.status !== 'new' || !text || text === c.old) continue;
    // The id `applyEdit` gives the new line.
    if (c.lineId === null) ids[c.id] = `c${career.next}`;
    career = applyEdit(career, c.lineId === null ? { op: 'addLine', job: c.job!, text } : { op: 'line', id: c.lineId, text }, 0).career;
  }
  return { career, ids };
}

export const dismissedOf = (draft: WordingDraft): string[] => draft.missing.filter((m) => m.answer?.used === false).map((m) => m.key);

/** The shared "not used" list after a save of 247's window: only the terms whose answer changed in it are added or taken out, so
 * it forgets nothing a job's window wrote. A take-back forgets every name of its group: it may have been stored under an earlier
 * main spelling. */
export function dismissed247(kept: string[], before: WordingDraft, after: WordingDraft): string[] {
  const [was, now] = [new Set(dismissedOf(before)), new Set(dismissedOf(after))];
  // A term you now say you used is off the list too, also when a job's window put it there.
  const used = (m: WordingMissing) => !!m.answer?.used && !before.missing.find((x) => x.term === m.term)?.answer?.used;
  const back = new Set([...before.missing.filter((m) => was.has(m.key) && !now.has(m.key)), ...after.missing.filter(used)].flatMap((m) => [m.key, ...m.spellings.map(keyOf)]));
  return [...new Set([...kept.filter((t) => !back.has(keyOf(t))), ...[...now].filter((t) => !was.has(t))])];
}
