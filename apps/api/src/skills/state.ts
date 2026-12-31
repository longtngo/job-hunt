import { ListSkill, SkillEdits, skillKey, type SkillsMode } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { and, desc, eq, isNull, lte, or } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DbHandle } from '../db/db';
import { jobs, profile, runs, skillList, skillMatches } from '../db/schema';
import { effectiveText } from '../resumes/current';
import { storedArray, storedObject } from '../stored-json';

/** A queued match's error when the list failed for good and there is none stored. */
export const LIST_FAILED = 'list-failed';

const log = new Logger('skills');

export type About = { resumeText: string | null; linkedinText: string | null };
export type Source = 'resume' | 'linkedin';

const PrevList = z.object({
  list: z.array(ListSkill), resumeKey: z.string().nullable(), resumeHash: z.string().nullable(), linkedinHash: z.string().nullable(), madeAt: z.number().nullable(),
});
export type PrevList = z.infer<typeof PrevList>;

/** The settings row, with the column defaults when there is none (but the mode, which reads as on). An unreadable list reads as none (it is made again); unreadable
 * edits read as null. */
export function readSettings(h: DbHandle) {
  const r = h.db.select().from(skillList).where(eq(skillList.id, 1)).get();
  return {
    window: r?.windowYears ?? 5,
    share: r?.share ?? 80,
    mode: (r?.mode ?? 'on') as SkillsMode,
    edits: SkillEdits.safeParse(storedObject(r?.editsJson ?? '{}')).data ?? null,
    list: z.array(ListSkill).safeParse(storedArray(r?.listJson)).data ?? null,
    resumeKey: r?.resumeKey ?? null,
    state: r?.state ?? ('none' as const),
    error: r?.error ?? null,
    resumeHash: r?.resumeHash ?? null,
    linkedinHash: r?.linkedinHash ?? null,
    autoResume: r?.autoResume ?? true,
    autoLinkedin: r?.autoLinkedin ?? true,
    madeAt: r?.madeAt ?? null,
    triedKey: r?.triedKey ?? null,
    prev: PrevList.safeParse(storedObject(r?.prevJson)).data ?? null,
    heldKey: r?.heldKey ?? null,
    heldWhy: r?.heldWhy ?? null,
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
  h.db.insert(skillList).values({ mode: 'on', ...set, id: 1 }).onConflictDoUpdate({ target: skillList.id, set }).run();
}

/** What a list and a match were made from; null when there is neither a resume nor a LinkedIn text. */
export function resumeKeyOf(p: About): string | null {
  const texts = [p.resumeText ?? '', p.linkedinText ?? ''];
  return texts.some((t) => t.trim()) ? createHash('sha256').update(JSON.stringify(texts)).digest('hex') : null;
}

/** The resume applications get (backlog 246) and LinkedIn: what jobs are judged against. */
export function aboutOf(h: DbHandle): About {
  return { ...uploadedAbout(h), resumeText: effectiveText(h).text };
}

/** The texts as uploaded: what My career reads. */
export function uploadedAbout(h: DbHandle): About {
  return h.db.select({ resumeText: profile.resumeText, linkedinText: profile.linkedinText }).from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
}

export function newestRead(h: DbHandle, jobId: number) {
  return h.db.select({ id: runs.id, outputJson: runs.outputJson, finishedAt: runs.finishedAt }).from(runs)
    .where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(desc(runs.id)).limit(1).get();
}

/** A queued or running match can come to an end: with the mode off, no text or unreadable edits none does, so nothing waits for it. */
export function matchingOn(s: ReturnType<typeof readSettings>, about: About): boolean {
  return s.mode === 'on' && resumeKeyOf(about) !== null && s.edits !== null;
}

/** One source's text; null for none. */
export function hashOf(text: string | null): string | null {
  return text?.trim() ? createHash('sha256').update(text).digest('hex') : null;
}

/** The sources whose present text is not the one the stored list was made from. */
export function changedSources(s: ReturnType<typeof readSettings>, about: About): Source[] {
  return (['resume', 'linkedin'] as const).filter((k) => hashOf(about[`${k}Text`]) !== s[`${k}Hash`]);
}

/** The list call for the texts as they are now has failed for good. */
export function failedNow(s: ReturnType<typeof readSettings>, about: About): boolean {
  return s.state === 'failed' && s.triedKey === resumeKeyOf(about);
}

export function listWanted(s: ReturnType<typeof readSettings>, about: About): boolean {
  if (resumeKeyOf(about) === null) return false;
  if (s.state === 'none') return true; // asked for, or never made
  if (s.list && s.heldKey === resumeKeyOf(about)) return false; // stopped or undone for these texts
  const auto = { resume: s.autoResume, linkedin: s.autoLinkedin };
  const stored = { resume: s.resumeHash, linkedin: s.linkedinHash };
  // A first text of a source reads whatever its switch says.
  return !failedNow(s, about) && (!s.list || changedSources(s, about).some((k) => auto[k] || stored[k] === null));
}

/** How a newer list differs from the one before, by skill: its name, kind and year. `other` counts no skill that is `decided`. */
export function listDiff(before: ListSkill[], after: ListSkill[], decided: (key: string) => boolean = () => false) {
  const was = new Map(before.map((s) => [skillKey(s.name), s]));
  const now = new Map(after.map((s) => [skillKey(s.name), s]));
  return {
    added: [...now].filter(([k]) => !was.has(k)).map(([, s]) => s.name),
    gone: [...was].filter(([k]) => !now.has(k)).map(([, s]) => s.name),
    other: [...now].filter(([k, s]) => !decided(k) && was.has(k) && (was.get(k)!.kind !== s.kind || was.get(k)!.lastYear !== s.lastYear)).length,
  };
}

/** The match was made with the list as stored now: for its texts, and not before that list was. */
export function madeForList(s: ReturnType<typeof readSettings>, m: { resumeKey: string | null; matchedAt: Date | null }): boolean {
  return m.resumeKey === s.resumeKey && (s.madeAt === null || (m.matchedAt !== null && m.matchedAt >= s.madeAt));
}

/** A new request for a match: with no list stored, a failed one is tried again. A stored one is only replaced by Read again or a new text. */
export function retryList(h: DbHandle): void {
  if (!readSettings(h).list) h.db.update(skillList).set({ state: 'none', error: null }).where(eq(skillList.state, 'failed')).run();
}

/** Puts the job's match in the queue; whether its decision is owed stays as it is. */
export function queueRow(h: DbHandle, jobId: number, now: number): void {
  retryList(h);
  const set = { state: 'queued' as const, attempts: 0, error: null, queuedAt: new Date(now) };
  h.db.insert(skillMatches).values({ jobId, ...set }).onConflictDoUpdate({ target: skillMatches.jobId, set }).run();
  log.log({ event: 'skill-match-queued', jobId });
}

/** Asks for the job's match when it needs one. True when a match is on its way, so the filter's decision waits for it. The caller,
 * inside a pipeline run's transaction, catches what it throws and kicks the worker after the commit. */
export function queueMatch(h: DbHandle, jobId: number, now: number): boolean {
  const s = readSettings(h);
  const about = aboutOf(h);
  const read = newestRead(h, jobId);
  if (!matchingOn(s, about) || !read) return false;
  const row = h.db.select().from(skillMatches).where(eq(skillMatches.jobId, jobId)).get();
  if (row?.state === 'queued' || row?.state === 'running') return true;
  // A Done job is matched only while it still has its page: re-scoring everything must not queue years of old jobs.
  const status = h.db.select({ s: jobs.status }).from(jobs).where(eq(jobs.id, jobId)).get()?.s;
  if (status === 'done' && !(row?.pageReadId === read.id && row.pageText !== null)) return false;
  // Current: made for the stored list, and that list is not about to be replaced.
  if (row?.state === 'done' && row.readRunId === read.id && madeForList(s, row) && !listWanted(s, about)) return false;
  // It already failed for this read and list (queuedAt is then the failure's time).
  if (row?.state === 'failed' && s.list && row.queuedAt !== null && row.queuedAt.getTime() > Math.max(read.finishedAt?.getTime() ?? 0, s.madeAt?.getTime() ?? 0)) return false;
  queueRow(h, jobId, now);
  return true;
}

/** Keeps a read's page text for the job's match. Nothing when the mode is off, and never over a newer read's text. */
export function savePage(h: DbHandle, jobId: number, readRunId: number, text: string): void {
  if (skillSettings(h).mode === 'off') return;
  const page = { pageReadId: readRunId, pageText: text };
  h.db.insert(skillMatches).values({ jobId, ...page })
    .onConflictDoUpdate({ target: skillMatches.jobId, set: page, setWhere: or(isNull(skillMatches.pageReadId), lte(skillMatches.pageReadId, readRunId)) })
    .run();
}
