import type { Round } from '@jh/shared';
import type { rounds } from '../db/schema';

/** A round's people: the stored list, or [] when the column is not JSON or not a list (a malformed row never breaks the job's detail). */
const peopleOf = (json: string | null): Round['people'] => {
  try {
    const v: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(v) ? (v.filter((p) => typeof p === 'object' && p !== null && !Array.isArray(p)) as Round['people']) : [];
  } catch {
    return [];
  }
};

/** The one place a rounds row becomes the API's Round; kept apart from the service so jobs.service can use it without an import cycle. */
export const toRound = (r: typeof rounds.$inferSelect): Round => ({
  id: r.id, n: r.n, kind: r.kind, scheduledAt: r.scheduledAt?.toISOString() ?? null,
  people: peopleOf(r.peopleJson), notes: r.notes ?? '', outcome: r.outcome as Round['outcome'],
});
