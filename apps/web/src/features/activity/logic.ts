import { copy, ACTIVITY_KINDS, IsoDate, MIN_DAY, addDays, daysBetween, endedWord, localDay, statusLabel, type ActivityEvent, type ActivityKind, type ActivityWho, type JobSummary } from '@jh/shared';
import { jobInSentence } from '@/lib/format';
import type { NamedJob } from '@/lib/folded';

export type Preset = 'today' | '7' | '30' | 'month' | 'all' | 'custom';
export type TileKey = 'added' | 'applied' | 'rounds' | 'dismissed' | 'rated' | 'failed';
export interface ActivityFilters { group: 'day' | 'job'; preset: Preset; from: string | null; to: string | null; kinds: ActivityKind[]; who: 'all' | ActivityWho; q: string; failedOnly: boolean; tile: TileKey | null; kept?: Kept }
/** Where the list was, kept with the filters for coming back from a job: rows loaded, job groups the person opened or shut, those showing
 * all their rows, and the row last opened (dropped once focus is back on it). A filter change starts over. */
export interface Kept { page?: number; open?: Record<string, boolean>; full?: Record<string, boolean>; row?: string }

export const DEFAULT_FILTERS: ActivityFilters = { group: 'day', preset: '7', from: null, to: null, kinds: ACTIVITY_KINDS.filter((k) => k !== 'ai'), who: 'all', q: '', failedOnly: false, tile: null };

export const KINDS: { kind: ActivityKind; label: string }[] = [
  { kind: 'added', label: 'Jobs added' },
  { kind: 'status', label: 'Stage changes' },
  { kind: 'dismiss', label: 'Passed, filtered or archived' },
  { kind: 'rating', label: 'Ratings' },
  { kind: 'round', label: 'Interviews' },
  { kind: 'ai', label: 'AI work' },
  { kind: 'learning', label: 'Learned preferences' },
  { kind: 'search', label: 'Search runs' },
];

const kindName = (k: ActivityKind) => KINDS.find((x) => x.kind === k)!.label;
export const TILES: { key: TileKey; label: string; pick: (e: ActivityEvent) => boolean }[] = [
  { key: 'added', label: kindName('added'), pick: (e) => e.kind === 'added' },
  { key: 'applied', label: 'Applied', pick: (e) => e.applied },
  { key: 'rounds', label: kindName('round'), pick: (e) => e.kind === 'round' },
  { key: 'dismissed', label: kindName('dismiss'), pick: (e) => e.kind === 'dismiss' },
  { key: 'rated', label: kindName('rating'), pick: (e) => e.kind === 'rating' },
  { key: 'failed', label: 'Failures', pick: (e) => e.failed },
];

export interface Row extends ActivityEvent { day: string; key: string; name: string; search: string }

/** Memo 1 (depends on events only): the local day and a unique key per event. An event whose time cannot be read has no day, so it
 * is left out rather than given a malformed one that would pass an open-ended range. */
export function withDays(events: ActivityEvent[]): Omit<Row, 'name' | 'search'>[] {
  const seen = new Map<string, number>();
  return events.flatMap((e) => {
    const at = new Date(e.at);
    if (Number.isNaN(at.getTime())) return [];
    const base = `${e.at}|${e.kind}|${e.jobId}|${e.text}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [{ ...e, day: localDay(at), key: `${base}|${n}` }];
  });
}

/** The server's stored sentence in the app's words: Finished, Filtered. `ended` is how the job stands now, given for its newest move only. */
export function words(text: string, ended?: JobSummary['ended']): string {
  const finished = statusLabel('done');
  if (text === `${finished}: Abandoned`) return ended ? endedWord(ended) : finished;
  // Each pattern is the server's sentence from its start: a name a person typed, further in, is left as typed.
  return text
    .replace(new RegExp(`^Moved to ${finished} by the AI as a copy(?=:|$)`), 'Filtered as a copy')
    .replace(/^Auto-dismissed/, 'Filtered');
}

/** The kind a row counts as, by what it reads: the server stores some passes and filtered copies as stage changes. Row, totals, menu and
 * chart all take it from here. */
const kindOf = (kind: ActivityKind, text: string): ActivityKind => (kind === 'status' && (/^(Passed$|Filtered\b)/.test(text) || text.startsWith(copy.copies.movedHistory)) ? 'dismiss' : kind);

/** Memo 2 (depends on rows and jobs): the words shown, the job's name and the lowercased search text. Rows arrive newest first. */
export function withNames(rows: ReturnType<typeof withDays>, jobs: NamedJob[] | undefined): Row[] {
  const byId = new Map(jobs?.map((j) => [j.id, j]));
  const moved = new Set<number>(); // jobs whose newest move is already past
  return rows.map((r) => {
    const job = r.jobId == null ? undefined : byId.get(r.jobId);
    const name = r.jobId == null ? '' : job ? [jobInSentence(job), job.title].filter(Boolean).join(', ') : `Job #${r.jobId}`;
    let ended: NamedJob['ended'];
    if (r.jobId != null && (r.kind === 'status' || r.kind === 'dismiss') && r.text !== 'Archived' && !moved.has(r.jobId)) { moved.add(r.jobId); ended = job?.ended; }
    const text = words(r.text, ended);
    // In the order a row reads, so a row can be searched as it stands.
    return { ...r, kind: kindOf(r.kind, text), text, name, search: `${text} ${name} ${r.detail ?? ''}`.toLowerCase() };
  });
}

export function range(f: ActivityFilters, today: string): { from: string | null; to: string } {
  switch (f.preset) {
    case 'today': return { from: today, to: today };
    case '7': return { from: addDays(today, -6), to: today };
    case '30': return { from: addDays(today, -29), to: today };
    case 'month': return { from: `${today.slice(0, 8)}01`, to: today };
    case 'all': return { from: null, to: today };
    case 'custom': return { from: f.from, to: f.to && f.to < today ? f.to : today };
  }
}

/** The range, the trimmed query and the tile predicate are worked out once, then the returned test runs per row. */
export function matcher(f: ActivityFilters, today: string, skip: ReadonlySet<'kind' | 'tile'>): (r: Row) => boolean {
  const { from, to } = range(f, today);
  const q = f.q.trim().toLowerCase();
  const pick = !skip.has('tile') && f.tile ? TILES.find((t) => t.key === f.tile)!.pick : null;
  return (r) => {
    if ((from && r.day < from) || r.day > to) return false;
    if (!skip.has('kind') && !r.failed && !f.kinds.includes(r.kind)) return false; // a failed row is never hidden by the kind facet
    if (f.who !== 'all' && r.who !== f.who) return false;
    if (q && !r.search.includes(q)) return false;
    if (f.failedOnly && !r.failed) return false;
    return !pick || pick(r);
  };
}

/** Events per day over the span, zero days included; [] when there is nothing, or the span is one day. A range of a quarter or less is
 * drawn whole, so it reads as the time picked; a longer one starts at its first event. */
export function chartDays(rows: Row[], f: ActivityFilters, today: string): { day: string; n: number }[] {
  if (!rows.length) return [];
  const counts = new Map<string, number>();
  let first = rows[0].day;
  for (const r of rows) { counts.set(r.day, (counts.get(r.day) ?? 0) + 1); if (r.day < first) first = r.day; }
  const { from, to } = range(f, today);
  if (from && from <= to && daysBetween(from, to) <= 92) first = from;
  const start = first > MIN_DAY ? first : MIN_DAY; // never before MIN_DAY: a row dated year 2 must not draw 700,000 bars
  if (start >= to) return [];
  const days: { day: string; n: number }[] = [];
  for (let d = start; d <= to; d = addDays(d, 1)) days.push({ day: d, n: counts.get(d) ?? 0 });
  return days;
}

/** The tallest bar (at least 1). A loop, not Math.max(...): a spread of a long list throws. */
export const busiest = (bars: { n: number }[]) => bars.reduce((m, b) => (b.n > m ? b.n : m), 1);

/** IsoDate already holds the MIN_DAY..MAX_DAY bound, so a half-typed year such as 0002 is refused. */
export const isDayInput = (v: string) => IsoDate.safeParse(v).success;

export function differs(f: ActivityFilters): boolean {
  const d = DEFAULT_FILTERS;
  return f.preset !== d.preset || f.from !== d.from || f.to !== d.to || f.who !== d.who || f.q !== d.q || f.failedOnly !== d.failedOnly || f.tile !== d.tile
    || f.kinds.length !== d.kinds.length || d.kinds.some((k) => !f.kinds.includes(k));
}
