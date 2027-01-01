import { isOut, type Block, type Career, type Gap, type ResumeDoc, type WordingChange } from '@jh/shared';
import { printedLines } from './wording-lines';

/** Backlog 248, a job's document (design 3): the general one, with its record lines moved and left out. Nothing else is touched. */

/** A head, a label, a skills line and a line of no record item have none. */
const idOf = (b: Block) => ('ids' in b && b.ids.length === 1 ? b.ids[0] : undefined);

/** The runs of record lines with no other block between them, inside one section: a line moves only within its own. */
export function groupsOf(doc: ResumeDoc, recordIds: Set<string>): string[][] {
  const groups: string[][] = [];
  for (const { blocks } of doc.sections) {
    let run: string[] | null = null;
    for (const b of blocks) {
      const id = idOf(b);
      if (id === undefined || !recordIds.has(id)) run = null;
      else if (run) run.push(id);
      else groups.push((run = [id]));
    }
  }
  return groups;
}

/** The group a new line of `under`, a printed job's id or "summary", joins: `buildDocument` puts it after the last bullet of the
 * summary's section (the one with its `own` lines) or of the job, else after the last block. Empty when that is no record line. */
export function landingGroup(doc: ResumeDoc, under: string, own: Set<string>, recordIds: Set<string>): string[] {
  const bullet = (b: Block) => 'kind' in b && b.kind === 'bullet';
  const mine = (b: Block) => own.has(idOf(b) ?? '');
  const isHead = (b: Block) => 'kind' in b && b.kind === 'job' && b.id === under;
  let blocks: Block[];
  if (under === 'summary') {
    const held = doc.sections.filter((s) => s.blocks.some(mine));
    blocks = (held.find((s) => s.blocks.some((b) => bullet(b) && mine(b))) ?? held[0])?.blocks ?? [];
  } else {
    const section = doc.sections.find((s) => s.blocks.some(isHead))?.blocks ?? [];
    const rest = section.slice(section.findIndex(isHead) + 1);
    const next = rest.findIndex((b) => 'head' in b);
    blocks = next < 0 ? rest : rest.slice(0, next);
  }
  let anchor = [...blocks].reverse().find(bullet);
  if (!anchor) {
    const tail = under === 'summary' ? -1 : blocks.findIndex((b) => 'kind' in b && b.kind === 'label');
    anchor = blocks[(tail < 0 ? blocks.length : tail) - 1];
  }
  const id = anchor && idOf(anchor);
  return groupsOf(doc, recordIds).find((g) => g.includes(id ?? '')) ?? [];
}

/** `doc` holds the added lines already and `record` is what it was built from; `ids` is change id to line id. */
export function arrange(doc: ResumeDoc, changes: WordingChange[], ids: Record<string, string>, record: Career): { doc: ResumeDoc; gaps: Gap[] } {
  const sections = doc.sections.map(({ title, blocks }) => ({ title, blocks: [...blocks] }));
  // The same lines `rebase` groups: a printed line of no place in the record breaks a group.
  const all = new Set(printedLines(doc, record).map((l) => l.id));

  for (const c of changes) {
    if (c.status !== 'new' || c.after === undefined) continue;
    const line = ids[c.id];
    const group = groupsOf({ v: 1, sections }, all).find((g) => g.includes(line));
    if (!group || c.after === line || (c.after !== null && !group.includes(c.after))) continue;
    const { blocks } = sections.find((s) => s.blocks.some((b) => idOf(b) === line))!;
    const at = (id: string) => blocks.findIndex((b) => idOf(b) === id);
    // The group's first place: it is the same with the line taken out.
    const start = at(group[0]);
    const [moved] = blocks.splice(at(line), 1);
    blocks.splice(c.after === null ? start : at(c.after) + 1, 0, moved);
  }

  const out = new Map(changes.filter(isOut).map((c) => [ids[c.id], c.id]));
  const gone = (b: Block) => idOf(b) !== undefined && out.has(idOf(b)!);
  const gaps: Gap[] = [];
  const kept: ResumeDoc['sections'] = [];
  for (const { title, blocks } of sections) {
    const drop = blocks.map((b, n) => {
      if (gone(b)) return true;
      if (!('text' in b) || b.kind !== 'label') return false;
      // A label goes when it had lines under it and none stays.
      let end = n + 1;
      while (end < blocks.length && idOf(blocks[end]) !== undefined) end++;
      return end > n + 1 && blocks.slice(n + 1, end).every(gone);
    });
    const left = blocks.filter((_, n) => !drop[n]);
    // With its whole section gone, this points at the start of the next one.
    blocks.forEach((b, n) => {
      if (gone(b)) gaps.push({ changeId: out.get(idOf(b)!)!, section: kept.length, index: drop.slice(0, n).filter((d) => !d).length });
    });
    if (left.length || !blocks.length) kept.push({ title, blocks: left });
  }
  return { doc: { v: 1, sections: kept }, gaps };
}
