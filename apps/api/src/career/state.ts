import type { Career } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { DbHandle } from '../db/db';
import { career } from '../db/schema';
import { storedObject } from '../stored-json';

export type CareerRow = typeof career.$inferSelect;

/** The one row; the column defaults before the first write. */
export function readCareer(h: DbHandle): CareerRow {
  return h.db.select().from(career).where(eq(career.id, 1)).get() ?? {
    id: 1, enabled: false, state: 'none', error: null, careerJson: null, pagesJson: null,
    resumeHash: null, linkedinHash: null, resumeReadAt: null, linkedinReadAt: null, heldKey: null, version: 0, cleanDays: 90,
  };
}

export function putCareer(h: DbHandle, set: Partial<typeof career.$inferInsert>): void {
  h.db.insert(career).values({ ...set, id: 1 }).onConflictDoUpdate({ target: career.id, set }).run();
}

/** The record and what goes with it, in the caller's transaction. The version moves only when the record itself changes. */
export function saveCareer(h: DbHandle, c: Career, set: Partial<typeof career.$inferInsert> = {}): void {
  const row = readCareer(h);
  const json = JSON.stringify(c);
  const changed = !isDeepStrictEqual(JSON.parse(json), storedObject(row.careerJson));
  const all = { ...set, ...(changed && { careerJson: json, version: row.version + 1 }) };
  if (Object.keys(all).length) putCareer(h, all);
}
