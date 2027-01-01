import { escapeRegExp, normNfc, standsIn, type Career, type Line, type prompts, type ResumeDoc } from '@jh/shared';
import { ADDRESS, tokens, type SourceText } from '../career/text';
import { printedJob } from './document';
import { type FoundTerm } from './wording-find';

/** Backlog 247, Propose (design 2.2): the resume lines the AI may reword, and which of them holds each term. */
export type PrintedLine = { id: string; text: string; kind: 'summary' | 'list' | 'job'; job: string | null };

/** The record's lines that the document prints, in its order. */
export function printedLines(doc: ResumeDoc, career: Career): PrintedLine[] {
  const known = new Map<string, Pick<PrintedLine, 'kind' | 'job'>>();
  const add = (lines: Line[], kind: PrintedLine['kind'], job: string | null) => {
    for (const x of lines) if (x.status === 'in') known.set(x.id, { kind, job });
  };
  add(career.summary, 'summary', null);
  add(career.lists, 'list', null);
  for (const j of career.jobs.filter(printedJob)) add(j.lines, 'job', j.id);
  return doc.sections.flatMap((s) => s.blocks).flatMap((b) => {
    if (!('ids' in b) || b.ids.length !== 1) return [];
    const at = known.get(b.ids[0]);
    return at ? [{ id: b.ids[0], text: b.text, ...at }] : [];
  });
}

/** The line that holds a term's resume-side words: a skills list named for the term, else the most hints, else none. */
export function homeLine(term: Pick<FoundTerm, 'term' | 'hints'>, lines: PrintedLine[]): string | null {
  // The shown word only: a merged spelling's filler word ("cost", "design") would name another list.
  const words = new Set(tokens(term.term));
  const found = lines.map((line) => {
    const label = tokens(/^([^:]*):/.exec(line.text)?.[1] ?? '');
    const text = normNfc(line.text);
    return {
      id: line.id,
      named: line.kind === 'list' && label.some((w) => words.has(w)),
      hits: term.hints.filter((hint) => standsIn(text, hint)).length,
      services: label.some((w) => w === 'service' || w === 'services'),
    };
  }).filter((f) => f.named || f.hits);
  // The sort is stable: print order decides what is left of a tie.
  found.sort((a, b) => Number(b.named) - Number(a.named) || b.hits - a.hits || Number(a.services) - Number(b.services));
  return found[0]?.id ?? null;
}

/** `text` as whole words, with any space between them. */
const wholeWords = (text: string, flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${text.split(/\s+/).map(escapeRegExp).join('\\s+')}(?![\\p{L}\\p{N}])`, flags);

/** The lines the AI may see. A line with anything to hide is left out whole, not cut: its rewrite would come back without it (I8, I18). */
export function sendable<L extends { text: string }>(lines: L[], { mask, names }: Pick<SourceText, 'mask' | 'names'>, city: string | null): L[] {
  // The city without its region: a line names the one and seldom the other.
  const town = city?.split(',')[0].trim().normalize('NFC');
  // A first or last name on its own; as written, so that a plain word spelled the same stays.
  const parts = names.flatMap((n) => n.match(/[\p{L}\p{M}'’-]+/gu) ?? []).filter((p) => (p.match(/\p{L}/gu)?.length ?? 0) >= 2);
  const hidden = [...(town ? [wholeWords(town, 'iu')] : []), ...parts.map((p) => wholeWords(p, 'u'))];
  return lines.filter((l) => {
    const text = l.text.normalize('NFC');
    return mask(text) === text && !ADDRESS.test(text) && !hidden.some((re) => re.test(text));
  });
}

/** What the AI is sent. */
export function promptInput(
  lines: PrintedLine[],
  worded: FoundTerm[],
  missing: FoundTerm[],
  kept: FoundTerm[],
  source: Pick<SourceText, 'mask' | 'names'>,
  city: string | null,
): Parameters<typeof prompts.resumeWording>[0] {
  const sent = sendable(lines, source, city);
  const asked = ({ term, jobs }: FoundTerm) => ({ term, jobs });
  const groups = new Map<string, ReturnType<typeof asked>[]>();
  const nowhere: FoundTerm[] = [];
  for (const term of worded) {
    const id = homeLine(term, sent);
    if (id) groups.set(id, [...(groups.get(id) ?? []), asked(term)]);
    else nowhere.push(term);
  }
  return {
    lines: sent.map(({ id, kind, text }) => ({ id, kind, text })),
    groups: [...groups].map(([lineId, terms]) => ({ lineId, terms })),
    missing: [...missing, ...nowhere, ...kept].map(asked),
  };
}
