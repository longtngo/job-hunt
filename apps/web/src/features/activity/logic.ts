import { ACTIVITY_KINDS, IsoDate, MIN_DAY, addDays, localDay, type ActivityEvent, type ActivityKind, type ActivityWho, type JobSummary } from '@jh/shared';
import { jobAndTitle } from '@/lib/format';

export type Preset = 'today' | '7' | '30' | 'month' | 'all' | 'custom';
export type TileKey = 'added' | 'applied' | 'rounds' | 'dismissed' | 'rated' | 'failed';
export interface ActivityFilters { group: 'day' | 'job'; preset: Preset; from: string | null; to: string | null; kinds: ActivityKind[]; who: 'all' | ActivityWho; q: string; failedOnly: boolean; tile: TileKey | null }

export const DEFAULT_FILTERS: ActivityFilters = { group: 'day', preset: '7', from: null, to: null, kinds: ACTIVITY_KINDS.filter((k) => k !== 'ai'), who: 'all', q: '', failedOnly: false, tile: null };

export const KINDS: { kind: ActivityKind; label: string }[] = [
  { kind: 'added', label: 'Jobs added' },
  { kind: 'status', label: 'Status changes' },
  { kind: 'dismiss', label: 'Dismissed & archived' },
  { kind: 'rating', label: 'Your ratings' },
  { kind: 'round', label: 'Interview rounds' },
  { kind: 'ai', label: 'AI work (read, screen, research, score)' },
  { kind: 'learning', label: 'Learned preferences' },
  { kind: 'search', label: 'Search runs' },
];

export const TILES: { key: TileKey; label: string; pick: (e: ActivityEvent) => boolean }[] = [
  { key: 'added', label: 'Jobs added', pick: (e) => e.kind === 'added' },
  { key: 'applied', label: 'Applied', pick: (e) => e.applied },
  { key: 'rounds', label: 'Interview rounds', pick: (e) => e.kind === 'round' },
  { key: 'dismissed', label: 'Dismissed', pick: (e) => e.kind === 'dismiss' },
  { key: 'rated', label: 'Ratings given', pick: (e) => e.kind === 'rating' },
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

/** Memo 2 (depends on rows and jobs): the job's name and the lowercased search text. */
export function withNames(rows: ReturnType<typeof withDays>, jobs: JobSummary[] | undefined): Row[] {
  const byId = new Map(jobs?.map((j) => [j.id, j]));
  return rows.map((r) => {
    const job = r.jobId == null ? undefined : byId.get(r.jobId);
    const name = r.jobId == null ? '' : job ? jobAndTitle(job) : `Job #${r.jobId}`;
    return { ...r, name, search: `${name} ${r.text} ${r.detail ?? ''}`.toLowerCase() };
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

/** Events per day over the span, zero days included; [] when the span is one day or less. */
export function chartDays(rows: Row[], f: ActivityFilters, today: string): { day: string; n: number }[] {
  if (!rows.length) return [];
  const counts = new Map<string, number>();
  let first = rows[0].day;
  for (const r of rows) { counts.set(r.day, (counts.get(r.day) ?? 0) + 1); if (r.day < first) first = r.day; }
  const { to } = range(f, today);
  const start = first > MIN_DAY ? first : MIN_DAY; // the rows are already cut to the range; never before MIN_DAY: a row dated year 2 must not draw 700,000 bars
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
