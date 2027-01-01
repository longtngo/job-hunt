import { isOut, type Block, type HeadBlock, type Outdated, ResumeDoc, type WordingDraft, type WordingView } from '@jh/shared';
import { isDeepStrictEqual } from 'node:util';
import { figuresOf } from './figures';

/** Backlog 248 (design 6.2): how an approved copy differs from what its draft prints on today's record. */

export type Sheet = { doc: ResumeDoc; contact: NonNullable<WordingView['contact']>; ids: Record<string, string>; draft: WordingDraft };

/** The approved draft as the copy would print on today's record: a line it leaves out stays out whatever became of its words, and one
 * gone from the record takes nothing from the copy. */
export function stillOut(draft: WordingDraft, lines: ReadonlyMap<string, { text: string }>): WordingDraft {
  const changes = draft.changes.flatMap((c) => {
    if (!isOut(c) || c.lineId === null) return [c];
    const line = lines.get(c.lineId);
    return line ? [{ ...c, old: line.text }] : [];
  });
  return { ...draft, changes };
}

/** A block's record lines, under a name that stays: an added line's id moves with the record, its change's does not. */
function linesOf({ doc, ids, draft }: Sheet): Map<string, string> {
  const added = new Map(draft.changes.filter((c) => c.lineId === null).map((c) => [ids[c.id], c.id]));
  return new Map(doc.sections.flatMap((s) => s.blocks).flatMap((b) => ('ids' in b && b.ids.length ? [[b.ids.map((id) => added.get(id) ?? id).join(), b.text] as const] : [])));
}

const headsOf = ({ sections }: ResumeDoc) =>
  new Map(sections.flatMap((s) => s.blocks).flatMap((b: Block) => ('head' in b ? [[`${b.kind} ${b.id}`, b] as const] : [])));
/** Who a head is named by: a job's employer, an education's school, and a certification's name, because its issuer may
 * be empty and the name is the one thing always there (backlog 298). */
const who = (b: HeadBlock) => (b.kind === 'certification' ? b.head.title : b.head.employer);
/** "Feb 2021 - May 2024": which end of it moved. */
function dates(was: string, now: string): string {
  const [a, b] = [was, now].map((s) => s.split(/\s*[-–—]\s*|\s+to\s+/));
  return a.length === 2 && b.length === 2 && a[0] === b[0] ? 'end date' : a.length === 2 && b.length === 2 && a[1] === b[1] ? 'start date' : 'dates';
}

function headChange(was: ResumeDoc, now: ResumeDoc): string | null {
  const [a, b] = [headsOf(was), headsOf(now)];
  const kind = (x: HeadBlock) => x.kind;
  for (const [key, x] of a) {
    const y = b.get(key);
    if (!y) return `your ${who(x)} ${kind(x)} is gone`;
    // A certification prints as one line under its name and year, so there is no title, employer or place to name apart:
    // anything that moved is the certification itself (backlog 298).
    if (x.kind === 'certification') {
      if (!isDeepStrictEqual([x.head, x.lines], [y.head, y.lines])) return `your ${who(y)} certification changed`;
      continue;
    }
    if (x.head.title !== y.head.title) return `your ${who(y)} title changed`;
    if (x.head.employer !== y.head.employer) return 'an employer name changed';
    if (x.head.place !== y.head.place) return `your ${who(y)} place changed`;
    if (x.head.dates !== y.head.dates) return `your ${who(y)} ${dates(x.head.dates, y.head.dates)} changed`;
    if (!isDeepStrictEqual(x.lines, y.lines)) return `your ${who(y)} ${kind(y)} changed`;
  }
  const added = [...b].find(([key]) => !a.has(key))?.[1];
  return added ? `your ${who(added)} ${kind(added)} was added` : null;
}

const figures = (s: string) => figuresOf(s).map((f) => f.token.toLowerCase());
const words = (doc: ResumeDoc) => doc.sections.map(({ title, blocks }) => [title, ...blocks.map((b) => ('head' in b ? [...b.lines, b.head.dates] : b.text))]);

/** `today` is null while no document can be built: nothing is claimed then. `dropped`: changes today's record no longer takes.
 * `record`: the words of its lines. */
export function outdatedOf(approved: Sheet, today: (Sheet & { dropped: number; record: Map<string, string> }) | null): Outdated | null | undefined {
  if (!today) return undefined;
  const serious = (what: string): Outdated => ({ serious: true, what });
  if (!isDeepStrictEqual(approved.contact, today.contact)) return serious('your contact details changed');
  const head = headChange(approved.doc, today.doc);
  if (head) return serious(head);
  const now = linesOf(today);
  for (const [key, text] of linesOf(approved)) {
    const same = now.get(key);
    const change = approved.draft.changes.find((c) => (c.lineId ?? c.id) === key && c.status !== 'old');
    // A fact counts only while the printed words need it: an added line, or typed words with a figure the old ones lack that it holds.
    let facts = change?.facts ?? [];
    if (change && change.lineId !== null) {
      const had = new Set(figures(change.old));
      const needs = change.text === change.ai ? [] : figures(change.text).filter((f) => !had.has(f));
      facts = facts.filter((f) => figures(f.text).some((x) => needs.includes(x)));
    }
    const pairsOfFacts = facts
      .map((f): [string, string | undefined] => [f.text, today.record.get(f.id)]);
    // An added line is also dropped when a record line it was made from has other words: those lines say what became of it.
    const pairs: [string, string | undefined][] = same === undefined && change?.lineId === null && pairsOfFacts.length ? pairsOfFacts : [[text, same], ...pairsOfFacts];
    if (pairs.some(([, now]) => now === undefined)) return serious('a line on it is no longer in your record');
    if (pairs.some(([was, now]) => !isDeepStrictEqual(figures(was), figures(now!)))) return serious('a number changed');
  }
  return today.dropped || !isDeepStrictEqual(words(approved.doc), words(today.doc)) ? { serious: false, what: 'some wording changed' } : null;
}
