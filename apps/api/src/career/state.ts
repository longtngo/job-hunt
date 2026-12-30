import { eq } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { career } from '../db/schema';

export type CareerRow = typeof career.$inferSelect;

/** The one row; the column defaults before the first write. */
export function readCareer(h: DbHandle): CareerRow {
  return h.db.select().from(career).where(eq(career.id, 1)).get() ?? {
    id: 1, enabled: false, state: 'none', error: null, careerJson: null, pagesJson: null,
    resumeHash: null, linkedinHash: null, resumeReadAt: null, linkedinReadAt: null, heldKey: null, version: 0,
  };
}

export function putCareer(h: DbHandle, set: Partial<typeof career.$inferInsert>): void {
  h.db.insert(career).values({ ...set, id: 1 }).onConflictDoUpdate({ target: career.id, set }).run();
}
