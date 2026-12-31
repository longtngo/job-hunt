import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { lineOf, openAsk, normNfc, standsIn, WORDING_MAX_TEXT, WORDING_REFUSED, type Career, type ResumeWordingCall, type WordingChange, type WordingDraft, type WordingMissing, type WordingPut } from '@jh/shared';
import { applyEdit } from '../career/edit';
import { checkChange, type CheckContext } from './wording-check';
import { keyOf, type FoundTerm, type findTerms } from './wording-find';

/** Backlog 247, the draft (design 4): the AI's reply and the person's answers, folded into line changes. */

/** The most skills in the box, both kinds together. The ones you keep off come after them. */
const BOX = 12;

const changed = () => new ConflictException('It changed. Look again.');

const named = (term: FoundTerm, name: string) => term.spellings.some((s) => keyOf(s) === keyOf(name));
const says = (text: string, term: string) => standsIn(normNfc(text), normNfc(term));
const asked = (jobs: number, term: string) => `${jobs} jobs ask for ${term}.`;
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
  const miss = (t: FoundTerm, answer: WordingMissing['answer']): WordingMissing => ({
    term: t.term, key: t.key, spellings: t.spellings, jobs: t.jobs,
    home: reply.homes.find((h) => named(t, h.term) && ctx.lines.get(h.lineId)?.kind === 'list')?.lineId ?? null,
    answer,
  });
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

/** A term no change carries any more is unanswered again. */
function free(d: WordingDraft, terms: string[]): void {
  for (const m of d.missing)
    if (terms.includes(m.term) && !d.changes.some((c) => c.terms.includes(m.term))) m.answer = null;
}

/** +: the term goes at the end of its home line, and a note under its job. */
function add(d: WordingDraft, m: WordingMissing, { job, note }: { job: string; note: string }, ctx: CheckContext, newId: () => string): void {
  if (!ctx.jobLines.has(job)) throw new BadRequestException('That job is not on your resume.');
  const reason = asked(m.jobs, m.term);
  let c = d.changes.find((x) => x.lineId !== null && x.lineId === m.home);
  const line = ctx.lines.get(m.home ?? '');
  // A home is a skills-list line: `fromProposal` kept no other.
  if (!c && line) {
    c = fresh({ id: newId(), lineId: line.id, job: null, kind: 'added', old: line.text, ai: line.text, text: line.text, reason, terms: [], plus: [] });
    d.changes.push(c);
  }
  if (c) {
    if (c.status === 'old') {
      const out = c.plus;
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
function takeOut(d: WordingDraft, m: WordingMissing): void {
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

/** The person's whole state over the stored draft. Every line is checked again; `draft` is not changed. */
export function applyPut(draft: WordingDraft, put: WordingPut, ctx: CheckContext, newId: () => string): WordingDraft {
  const next = structuredClone(draft);
  for (const p of put.changes) {
    const c = next.changes.find((x) => x.id === p.id);
    if (!c) throw changed();
    // The editor shows the printed line; a PUT that only carries the card along sends its text.
    // At its old words the editor showed those, or words from before them: what it sends is meant.
    const typed = p.typed ? c.status === 'old' || p.text !== lineOf(c) : p.text !== c.text;
    if (typed) {
      if (!p.text) throw new BadRequestException('Type the text.');
      c.text = p.text;
      // Back on the AI's words, the + terms they lack go on again. A card holds a `missing` term only by a + on its home line.
      // What was typed is the whole line: nothing goes on after it.
      c.plus = !p.typed && c.text === c.ai ? c.terms.filter((t) => draft.missing.some((m) => m.term === t) && !says(c.ai, t)) : [];
    }
    // Words typed on a card at its old words are meant to print.
    c.status = typed && p.status === c.status ? 'new' : p.status;
    c.checked = p.checked;
  }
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
  for (const c of next.changes) {
    const was = draft.changes.find((x) => x.id === c.id);
    // The editor sends the printed line back: a longer one could never be saved. Only + terms make one.
    if (c.status === 'new' && lineOf(c).length > WORDING_MAX_TEXT)
      throw new BadRequestException(`That line is too long to take ${c.plus.at(-1)}.`);
    // The term itself too: a term kept off earlier has no entry in `terms`. A merged name counts only written whole, and not by the AI.
    const spellings = c.terms.flatMap((t) => [t, ...(next.terms.find((x) => x.term === t)?.spellings ?? []).filter((s) => says(lineOf(c), s) && !says(c.ai, s))]);
    const out = checkChange(ctx, { lineId: c.lineId, job: c.job, old: c.old, text: lineOf(c), spellings, typed: true, ai: c.ai, others: new Set() });
    const words = 'ask' in out ? out.ask : null;
    if (words) {
      // "It's right" answers the words shown for the text shown.
      const ok = !!put.changes.find((p) => p.id === c.id)?.ok && was?.text === c.text && isDeepStrictEqual(was.ask?.words, words);
      c.ask = { words, ok };
    } else delete c.ask;
    if (c.checked !== lineOf(c) || openAsk(c)) c.checked = null;
  }
  return next;
}

/** Drops what the record no longer holds: a change of a line that changed, a note of a job that no longer prints. */
export function rebase(draft: WordingDraft, ctx: CheckContext): { draft: WordingDraft; removed: number } {
  const stays = (c: WordingChange) => (c.lineId === null ? ctx.jobLines.has(c.job ?? '') : ctx.lines.get(c.lineId)?.text === c.old);
  const next = structuredClone(draft);
  next.changes = next.changes.filter(stays);
  const dropped = draft.changes.filter((c) => !stays(c));
  free(next, dropped.flatMap((c) => c.terms));
  // A skill whose rewrite went joins the box, unless the resume names it now. Its place there is a list line it was reworded on.
  const lines = [...ctx.lines.values()];
  for (const { term, key, spellings, jobs } of next.terms) {
    // By the AI's words: they also hold a skill it did not list, or one you edited out.
    const from = dropped.filter((x) => says(x.ai, term));
    if (!from.length || next.missing.some((m) => m.term === term) || [...lines, ...next.changes].some((x) => says(x.text, term))) continue;
    const home = from.find((x) => ctx.lines.get(x.lineId ?? '')?.kind === 'list')?.lineId ?? null;
    const at = next.missing.findIndex((m) => m.jobs < jobs || !next.terms.some((t) => t.term === m.term));
    next.missing.splice(at < 0 ? next.missing.length : at, 0, { term, key, spellings, jobs, home, answer: null });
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
    if (c.status !== 'new' || text === c.old) continue;
    // The id `applyEdit` gives the new line.
    if (c.lineId === null) ids[c.id] = `c${career.next}`;
    career = applyEdit(career, c.lineId === null ? { op: 'addLine', job: c.job!, text } : { op: 'line', id: c.lineId, text }, 0).career;
  }
  return { career, ids };
}

export const dismissedOf = (draft: WordingDraft): string[] => draft.missing.filter((m) => m.answer?.used === false).map((m) => m.key);
