import type { Block, Gap, HeadBlock, ResumeDoc, TextBlock, WordingChange, WordingDraft } from '@jh/shared';

/** Backlog 250, Side-by-side: each line of the general resume once on the left, each of this job's once on the right, in both orders. */

export type Item = { title: string } | { head: HeadBlock } | { line: TextBlock };
/** `stands`: the line moved, and its own place on the left is further down or up. `out`: what stands on the right is a place, not a line:
 * "1 line left out", or an added line taken out. */
export type Row = { key: string; left: Item | null; right: Item | null; stands?: 'lower' | 'higher'; change?: WordingChange; out?: true };

type Entry = { key: string; item: Item; section: number };
const itemOf = (b: Block): Item => ('head' in b ? { head: b } : { line: b });

/** Every title and block, named so that the same one in two documents has one name; a name used twice gets its count. */
function entries(doc: ResumeDoc): Entry[] {
  const seen = new Map<string, number>();
  const name = (s: string) => {
    const n = (seen.get(s) ?? 0) + 1;
    seen.set(s, n);
    return n > 1 ? `${s}#${n}` : s;
  };
  return doc.sections.flatMap(({ title, blocks }, section) => [
    { key: name(`s:${title}`), item: { title }, section },
    ...blocks.map((b) => ({ key: name('head' in b ? `h:${b.id}` : b.ids.length === 1 ? `l:${b.ids[0]}` : `t:${b.text}`), item: itemOf(b), section })),
  ]);
}

export function sideRows({ general, doc, draft, ids, gaps }: { general: ResumeDoc; doc: ResumeDoc; draft: Pick<WordingDraft, 'changes'>; ids: Record<string, string>; gaps: Gap[] }): Row[] {
  const left = entries(general);
  const sectionOf = new Map(left.map((e) => [e.key, general.sections[e.section].title]));
  const byLine = new Map<string, WordingChange>(draft.changes.flatMap((c) => (ids[c.id] ? [[`l:${ids[c.id]}`, c] as const] : [])));
  const moved = new Set<string>(draft.changes.filter((c) => c.status === 'new' && c.after !== undefined && c.lineId !== null).map((c) => `l:${c.lineId}`));

  // This job's entries, with the left-out places among them.
  const right: { key: string; item: Item | null }[] = [];
  const places = gaps.map((g) => ({ ...g, key: `l:${ids[g.changeId]}` }));
  const put = (at: (g: (typeof places)[number]) => boolean) => { for (const g of places.filter(at)) right.push({ key: g.key, item: null }); };
  const own = entries(doc);
  doc.sections.forEach((s, n) => {
    const mine = own.filter((e) => e.section === n);
    // The last of a section that went whole stands before the next one's title.
    const before = (g: (typeof places)[number]) => g.section === n && g.index === 0 && sectionOf.get(g.key) !== s.title;
    put(before);
    right.push(mine[0]);
    mine.slice(1).forEach((e, k) => {
      put((g) => g.section === n && g.index === k && !before(g));
      right.push(e);
    });
    put((g) => g.section === n && g.index >= s.blocks.length && !before(g));
  });
  put((g) => g.section >= doc.sections.length);

  const rows: Row[] = [];
  let i = 0;
  const flush = (to: number) => { for (; i < to; i++) rows.push({ key: `-${left[i].key}`, left: left[i].item, right: null }); };
  for (const { key, item } of right) {
    const change = byLine.get(key);
    const more = { right: item, ...(change && { change }), ...(!item && { out: true as const }) };
    const at = left.findIndex((e) => e.key === key);
    // A moved line: the left says where it stands there, and keeps it in its own place.
    if (at >= 0 && moved.has(key)) rows.push({ key, left: null, stands: at >= i ? 'lower' : 'higher', ...more });
    else if (at < i) rows.push({ key, left: null, ...more });
    else {
      flush(at);
      rows.push({ key, left: left[i++].item, ...more });
    }
  }
  flush(left.length);

  // An added line taken out prints nowhere: it waits at the end of its job, or of the first section.
  for (const c of draft.changes.filter((x) => x.status === 'old' && x.lineId === null)) {
    const start = c.job === 'summary' ? 0 : rows.findIndex((r) => r.right && 'head' in r.right && r.right.head.id === c.job);
    if (start < 0) continue;
    const next = rows.findIndex((r, n) => n > start && !!r.right && !('line' in r.right));
    rows.splice(next < 0 ? rows.length : next, 0, { key: `+${c.id}`, left: null, right: null, change: c, out: true });
  }
  return rows;
}
