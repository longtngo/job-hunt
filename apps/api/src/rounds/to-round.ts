import type { Round } from '@jh/shared';
import type { rounds } from '../db/schema';

/** The one place a rounds row becomes the API's Round; kept apart from the service so jobs.service can use it without an import cycle. */
export const toRound = (r: typeof rounds.$inferSelect): Round => ({
  id: r.id, n: r.n, kind: r.kind, scheduledAt: r.scheduledAt?.toISOString() ?? null,
  people: r.peopleJson ? JSON.parse(r.peopleJson) : [], notes: r.notes ?? '', outcome: r.outcome as Round['outcome'],
});
