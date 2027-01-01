import { readFileSync } from 'node:fs';
import { copy, type ResumeSource } from '@jh/shared';
import { basename, extname, join } from 'node:path';
import { eq, isNull } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { readCareer } from '../career/state';
import type { DbHandle } from '../db/db';
import { profile, resumes } from '../db/schema';
import { storedObject } from '../stored-json';

/** Which resume applications get, and its text: the one place that decides (backlog 246). Imported by services, imports none. */
export type Source = ResumeSource;
export type ResumeFile = { name: string; mimeType: string; buffer: Buffer };

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/** The approved general resume, only while the switch is on. */
export const approved = <T extends Record<string, SQLiteColumn>>(h: DbHandle, columns: T) => (readCareer(h).enabled ? h.db.select(columns).from(resumes).where(isNull(resumes.jobId)).get() : undefined);
const profileRow = (h: DbHandle) => h.db.select().from(profile).where(eq(profile.id, 1)).get();

export function effectiveText(h: DbHandle): { text: string | null; source: Source } {
  const row = approved(h, { approvedText: resumes.approvedText }); // not the PDF: every `aboutOf` comes here
  return row ? { text: row.approvedText, source: 'general' } : { text: profileRow(h)?.resumeText ?? null, source: 'uploaded' };
}

/** Letters NFKD does not take apart. */
const PLAIN: Record<string, string> = { đ: 'd', Đ: 'D', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ß: 'ss', ẞ: 'SS' };
/** Accents dropped: NFKD puts a letter before its marks. */
const plainLetters = (s: string) => s.replace(/[đĐøØłŁæÆœŒßẞ]/g, (c) => PLAIN[c]).normalize('NFKD');
/** The first letter of each name, of A-Z names only. */
const initials = (fullName: string | null | undefined) =>
  plainLetters(fullName ?? '').split(/\s+/).map((word) => word.charAt(0).toUpperCase()).filter((c) => /^[A-Z]$/.test(c)).join('');

export function generalName(fullName: string | null | undefined): string {
  const who = initials(fullName);
  return who ? `${who}-Resume.pdf` : 'Resume.pdf';
}

/** `LN-Quietloom-2044.pdf`. Only A-Z, a-z and 0-9 get into it, so it needs no escaping in a header. */
export function jobResumeName(fullName: string | null | undefined, company: string, jobId: number): string {
  // A post that names no client has these words for its company: no part of the file's name.
  const named = company === copy.clientNotNamed ? '' : company;
  return `${[initials(fullName), plainLetters(named).replace(/[^A-Za-z0-9]/g, '').slice(0, 10), jobId].filter(Boolean).join('-')}.pdf`;
}

export const uploadName = (p: ReturnType<typeof profileRow>): string | null => basename(p?.resumeFile ?? '') || null;
function fullNameOf(p: ReturnType<typeof profileRow>): string | null {
  const fullName = storedObject<{ fullName: unknown }>(p?.applyJson)?.fullName;
  return typeof fullName === 'string' ? fullName : null;
}
const approvedName = (p: ReturnType<typeof profileRow>) => generalName(fullNameOf(p));
/** The name of the file applications get and where it is from, by the same switch rule, with no PDF column and no file bytes. An upload
 * keeps its stored name also when the file is gone: a run stops on it (`resumeFor`'s `file`), and labels say what the profile says. */
export function resumeLabel(h: DbHandle): { name: string | null; source: Exclude<Source, 'job'> | null } {
  const row = approved(h, { approvedAt: resumes.approvedAt });
  const p = profileRow(h);
  if (row) return { name: approvedName(p), source: 'general' };
  const name = uploadName(p);
  return name ? { name, source: 'uploaded' } : { name: null, source: null };
}

export const resumeName = (h: DbHandle): string | null => resumeLabel(h).name;

/** The uploaded file as applications send it; null when there is none or it cannot be read. */
function uploaded(home: string, name: string | null): ResumeFile | null {
  if (!name) return null;
  try {
    return { name, mimeType: MIME[extname(name).toLowerCase()] ?? 'application/octet-stream', buffer: readFileSync(join(home, 'resume', name)) };
  } catch {
    return null;
  }
}

/** Whether the job has an approved resume of its own (backlog 249), only while the switch is on. */
export const hasOwn = (h: DbHandle, jobId: number): boolean =>
  readCareer(h).enabled && !!h.db.select({ id: resumes.id }).from(resumes).where(eq(resumes.jobId, jobId)).get();

/** `job`: one the caller is sure of; its own approved resume goes out when it has one. `name` is set whenever the profile has a resume
 * file, also one that cannot be read, or was cleaned up (`file` null; `JobResumeService.withFile` prints it again). */
export function resumeFor(h: DbHandle, home: string, job: { id: number; company: string } | null): { text: string | null; file: ResumeFile | null; name: string | null; source: Source; approvedAt: string | null } {
  const columns = { approvedText: resumes.approvedText, approvedAt: resumes.approvedAt, approvedPdf: resumes.approvedPdf, fileCleanedAt: resumes.fileCleanedAt };
  const own = job && readCareer(h).enabled ? h.db.select(columns).from(resumes).where(eq(resumes.jobId, job.id)).get() : undefined;
  const row = own ?? approved(h, columns);
  const p = profileRow(h);
  if (!row) {
    const name = uploadName(p);
    return { text: p?.resumeText ?? null, source: 'uploaded', approvedAt: null, name, file: uploaded(home, name) };
  }
  const name = own ? jobResumeName(fullNameOf(p), job!.company, job!.id) : approvedName(p);
  return {
    text: row.approvedText,
    source: own ? 'job' : 'general',
    approvedAt: row.approvedAt.toISOString(),
    name,
    file: row.fileCleanedAt ? null : { name, mimeType: 'application/pdf', buffer: row.approvedPdf },
  };
}
