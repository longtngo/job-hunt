import { ListSkill, SkillEdits, type SkillsMode } from '@jh/shared';
import { eq, isNull, lte, or } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DbHandle } from '../db/db';
import { skillList, skillMatches } from '../db/schema';
import { storedArray, storedObject } from '../stored-json';

/** The settings row, with the column defaults when there is none. An unreadable list reads as none (it is made again); unreadable
 * edits read as null. */
export function readSettings(h: DbHandle) {
  const r = h.db.select().from(skillList).where(eq(skillList.id, 1)).get();
  return {
    window: r?.windowYears ?? 5,
    share: r?.share ?? 80,
    mode: (r?.mode ?? 'off') as SkillsMode,
    edits: SkillEdits.safeParse(storedObject(r?.editsJson ?? '{}')).data ?? null,
    list: z.array(ListSkill).safeParse(storedArray(r?.listJson)).data ?? null,
    resumeKey: r?.resumeKey ?? null,
    state: r?.state ?? ('none' as const),
    error: r?.error ?? null,
  };
}

/** `readSettings` for the writers: unreadable edits throw, so nothing ever writes an empty set over them. */
export function skillSettings(h: DbHandle) {
  const s = readSettings(h);
  if (!s.edits) throw new Error('The stored skill edits cannot be read');
  return { ...s, edits: s.edits };
}

/** Writes columns of the one settings row, making it if needed. */
export function putList(h: DbHandle, set: Partial<typeof skillList.$inferInsert>): void {
  h.db.insert(skillList).values({ ...set, id: 1 }).onConflictDoUpdate({ target: skillList.id, set }).run();
}

/** What a list and a match were made from; null when there is neither a resume nor a LinkedIn text. */
export function resumeKeyOf(p: { resumeText: string | null; linkedinText: string | null }): string | null {
  const texts = [p.resumeText ?? '', p.linkedinText ?? ''];
  return texts.some((t) => t.trim()) ? createHash('sha256').update(JSON.stringify(texts)).digest('hex') : null;
}

/** Keeps a read's page text for the job's match. Nothing when the mode is off, and never over a newer read's text. */
export function savePage(h: DbHandle, jobId: number, readRunId: number, text: string): void {
  if (skillSettings(h).mode === 'off') return;
  const page = { pageReadId: readRunId, pageText: text };
  h.db.insert(skillMatches).values({ jobId, ...page })
    .onConflictDoUpdate({ target: skillMatches.jobId, set: page, setWhere: or(isNull(skillMatches.pageReadId), lte(skillMatches.pageReadId, readRunId)) })
    .run();
}
