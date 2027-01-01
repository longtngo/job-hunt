import { isOut, lineOf, plural, type Career, type JobResumeCall, type prompts, type ResumeAskCall, type ResumeDoc, type WordingChange, type WordingDraft } from '@jh/shared';
import type { SourceText } from '../career/text';
import type { jobPromptInput } from './job-proposal';
import { printedLines, sendable } from './wording-lines';

/** Backlog 250, "Ask for a change": what the call is sent, and what the person is told. The checks are `fromJobReply`'s. */

type AskInput = Parameters<typeof prompts.resumeAsk>[0];

/** The lines in the order the draft prints them, then those it leaves out and those it may only use as facts. `made`: the draft's document, the
 * record it was built from and the line each change prints as. A line whose words, old or new, hold anything to hide is left out. */
export function askInput({ request, base, draft, made, source, city }: {
  request: string;
  base: ReturnType<typeof jobPromptInput>;
  draft: WordingDraft;
  made: { doc: ResumeDoc; record: Career; ids: Record<string, string> };
  source: Pick<SourceText, 'mask' | 'names'>;
  city: string | null;
}): AskInput {
  const live = draft.changes.filter((c) => c.status === 'new');
  const changed = new Map(live.filter((c) => c.lineId !== null).map((c) => [c.lineId, c]));
  const added = new Map(live.filter((c) => c.lineId === null).map((c) => [made.ids[c.id], c]));
  const order = new Map(printedLines(made.doc, made.record).map((l, i) => [l.id, i]));
  const at = (id: string) => order.get(id) ?? order.size;
  const lines = base.input.lines.map((l): { at: number; line: AskInput['lines'][number] } => {
    const c = changed.get(l.id);
    const now = c && lineOf(c);
    return { at: l.off ? order.size + 1 : at(l.id), line: { ...l, ...(now !== undefined && now !== l.text && { now }) } };
  });
  for (const [id, c] of added) {
    const job = c.job === 'summary' ? null : c.job;
    lines.push({ at: at(id), line: { id: c.id, kind: job === null ? 'summary' : 'job', job, added: true, facts: (c.facts ?? []).map((f) => f.id), text: lineOf(c) } });
  }
  return {
    request: source.mask(request),
    post: base.input.post,
    jobs: base.input.jobs,
    lines: lines.sort((a, b) => a.at - b.at).map((l) => l.line).filter((l) => sendable([{ text: l.text }, { text: l.now ?? '' }], source, city).length === 2),
  };
}

/** As Make's reply; the reason is code's. */
export const asCall = ({ rewords, adds, moves, outs }: ResumeAskCall): JobResumeCall => ({
  rewords: rewords.map((r) => ({ ...r, terms: [], reason: '' })),
  adds: adds.map((a) => ({ ...a, reason: '' })),
  moves: moves.map((m) => ({ ...m, reason: '' })),
  outs: outs.map((lineId) => ({ lineId, reason: '' })),
  homes: [],
});

/** The reason on each card a request made. */
export const askedFor = (request: string) => {
  const all = Array.from(request.replace(/\s+/g, ' ').trim());
  return `You asked: "${all.length > 100 ? `${all.slice(0, 99).join('').trimEnd()}…` : all.join('')}"`;
};

const SAYS = {
  figure: 'A number is not changed here. Edit the line yourself.',
  head: 'Titles, dates and employers are changed in My career.',
  claim: 'Your record does not say that. If it is true, edit the line yourself.',
  other: 'Only the words, order and choice of lines can be changed here.',
  list: 'A skills list is not left out here. Edit the line and clear it yourself.',
  place: 'A line moves only within its own list of lines.',
  already: 'It reads like that already.',
  room: 'A skills list takes at most 3 new entries at a time.',
  two: 'A job keeps at least 2 lines.',
  cap: 'At most 12 lines change at a time.',
  unclear: 'No line fits that. Name the line or job you mean.',
};
/** The checks' words, where they tell the person something. Any other drop reads as "no line fits". */
const WHY: Record<string, keyof typeof SAYS> = {
  'numbers changed': 'figure', 'a figure no fact has': 'figure', 'holds a figure': 'figure',
  'adds a date, title or employer': 'head',
  'a limiting word gone': 'claim', 'no fact': 'claim', 'a fact of another job': 'claim', 'a job fact that is on the resume': 'claim', 'words joined to a list entry': 'claim',
  'no new words': 'already', 'already a line': 'already', 'already there': 'already', 'a term another line says': 'already',
  'too many new entries in a list': 'room',
  'a job keeps 2 lines': 'two',
  'over the cap': 'cap',
  'not a summary or job line': 'list',
  'not in its group': 'place',
};

/** What the person reads once a request is answered, and the change "Show it" goes to. */
export function askSaid({ no }: Pick<ResumeAskCall, 'no'>, { draft, dropped, landed, locked }: { draft: WordingDraft; dropped: Record<string, number>; landed: string[]; locked: string[] }): { said: string; show: string | null } {
  const made = draft.changes.filter((c) => landed.includes(c.id));
  const asks = made.filter((c) => c.ask && !c.ask.ok);
  const why = Object.keys(dropped).filter((d) => d !== 'your words').map((d) => WHY[d] ?? 'unclear');
  const [first] = no !== 'none' ? [no] : (['figure', 'head', 'claim', 'room', 'two', 'cap', 'list', 'place', 'already'] as const).filter((k) => why.includes(k));
  const parts = made.length
    ? [`Changed ${plural(made.length, 'line')}.`, asks.length > 0 && (made.length === 1 ? 'It has a question for you.' : `${asks.length} of them ${asks.length > 1 ? 'have' : 'has'} a question for you.`), locked.length > 0 && `${plural(locked.length, 'line')} with your words ${locked.length > 1 ? 'stay' : 'stays'}.`, first && first !== 'already' && SAYS[first]]
    : locked.length ? [`${locked.length > 1 ? 'Those lines have' : 'That line has'} your words. Undo them first.`] : [SAYS[first ?? 'unclear']];
  return { said: parts.filter(Boolean).join(' '), show: (asks[0] ?? made.find((c: WordingChange) => c.status === 'new' && !isOut(c)) ?? made[0])?.id ?? locked[0] ?? null };
}
