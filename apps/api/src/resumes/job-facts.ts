import { numberTokens, QUANTITY, WORDING_REFUSED, type Career, type FolderFact, type FolderFacts, type ResumeFactsCall, type WordingDraft } from '@jh/shared';
import { ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { applyEdit } from '../career/edit';
import { allLines } from '../career/merge';
import { fileRef, type FolderUse } from '../context-folders/context-folders';
import { itChanged } from './draft-run';
import type { SourceText } from '../career/text';
import type { CheckContext } from './wording-check';
import { sendable } from './wording-lines';

/** Backlog 300: what the context folders hold for a job's resume. The AI proposes; each fact is checked here against the file it names. */

const MAX_FACTS = 5;
const MAX_TEXT = 300;
/** A shorter quote could stand in any file. */
const MIN_QUOTE = 20;
const flat = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
const same = (s: string) => flat(s).toLowerCase().replace(/[.,;:]+$/, '');

/** `texts`: the files it read and no other, as the AI saw them. Why each dropped one was dropped is counted, never said. */
export function checkedFacts({ reply, use, texts, post, record, ctx, source, city, newId }: {
  reply: ResumeFactsCall; use: FolderUse; texts: Map<string, string | null>; post: string; record: Career; ctx: CheckContext;
  source: Pick<SourceText, 'mask' | 'names'>; city: string | null; newId: () => string;
}): { items: FolderFact[]; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  const said = new Set(allLines(record).map(({ line }) => same(line.text)));
  const items: FolderFact[] = [];
  const why = (f: ResumeFactsCall['facts'][number]): string | null => {
    const text = flat(f.text);
    const quote = flat(f.quote);
    const asks = flat(f.asks);
    if (items.length >= MAX_FACTS) return 'too many';
    if (!ctx.jobLines.has(f.job)) return 'no such job';
    if (!text || text.length > MAX_TEXT || `${text}${quote}`.includes('[hidden]')) return 'bad text';
    if (!asks || asks.length > 80 || !flat(post).toLowerCase().includes(asks.toLowerCase())) return 'not in the post';
    if (quote.length < MIN_QUOTE || !flat(texts.get(f.path) ?? '').includes(quote)) return 'quote not in the file';
    // Every number of the line is the quote's; one said in words is there in the same words.
    const held = numberTokens(quote).map((n) => n.token);
    if (numberTokens(text).some((n) => !held.includes(n.token))) return 'a figure the quote lacks';
    const counts = (s: string) => [...s.toLowerCase().matchAll(new RegExp(QUANTITY, 'gi'))].map((m) => m[0]);
    const inQuote = new Set(counts(quote));
    if (counts(text).some((c) => !inQuote.has(c))) return 'a figure the quote lacks';
    if (said.has(same(text))) return 'already there';
    if (source.mask(text) !== text || !sendable([{ text }], source, city).length) return 'private';
    return null;
  };
  for (const f of reply.facts) {
    const no = why(f);
    if (no) {
      dropped[no] = (dropped[no] ?? 0) + 1;
      continue;
    }
    said.add(same(f.text));
    items.push({ id: newId(), job: f.job, text: flat(f.text), asks: flat(f.asks), file: fileRef(f.path, use.read.get(f.path)), answer: null });
  }
  return { items, dropped };
}

/** The facts with a new look's: answered ones stay, one that is there already is not asked twice. */
export function withFound(was: FolderFacts | undefined, state: FolderFacts['state'], items: FolderFact[]): FolderFacts {
  const kept = (was?.items ?? []).filter((f) => f.answer !== null || state !== 'found');
  const texts = new Set(kept.map((f) => same(f.text)));
  const all = [...kept, ...items.filter((f) => !texts.has(same(f.text)))];
  return { state: state === 'none' && all.length ? 'found' : state, items: all };
}

/** A press on one fact, on `draft` (changed in place). Returns the record to save; null when it is not written.
 * Yes: a record line kept off the general resume, and a line of this resume made from it. No AI: the words are the ones confirmed. */
export function answerFact(draft: WordingDraft, record: Career, id: string, answer: FolderFact['answer'], ctx: CheckContext, newId: () => string, now: number): Career | null {
  const f = draft.folders?.items.find((x) => x.id === id);
  if (!f) throw itChanged();
  if (isDeepStrictEqual(f.answer, answer)) return null;
  if (f.answer === 'yes') {
    const { fact, change } = f;
    // As the Undo of a +: their own words on that line are not thrown away.
    const theirs = draft.changes.find((c) => c.id === change);
    if (theirs && theirs.text && theirs.text !== theirs.ai && theirs.status === 'new') throw new ConflictException(`${WORDING_REFUSED.yourWords} Leave that line out there first.`);
    draft.changes = draft.changes.filter((c) => c.id !== change);
    delete f.fact;
    delete f.change;
    f.answer = answer;
    // Changed since, so it stays.
    const line = allLines(record).find((l) => l.line.id === fact)?.line;
    if (!line || line.status !== 'in' || !line.off || line.text !== f.text) {
      if (line && line.status === 'in') draft.stays = true;
      return null;
    }
    return applyEdit(record, { op: 'remove', id: line.id }, now).career;
  }
  f.answer = answer;
  if (answer !== 'yes') return null;
  if (!ctx.jobLines.has(f.job)) throw itChanged();
  const { career } = applyEdit(record, { op: 'addLine', job: f.job, text: f.text }, now);
  const line = career.jobs.find((j) => j.id === f.job)!.lines.at(-1)!;
  line.off = true;
  const change = newId();
  draft.changes.push({
    id: change, lineId: null, job: f.job, kind: 'added', terms: [], plus: [], old: '', ai: f.text, text: f.text,
    reason: `The post asks for ${f.asks}.`, checked: null, status: 'new', facts: [{ id: line.id, text: line.text }],
  });
  Object.assign(f, { fact: line.id, change });
  draft.wrote = true;
  return career;
}
