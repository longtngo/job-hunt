import { readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { eq, isNull } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { readCareer } from '../career/state';
import type { DbHandle } from '../db/db';
import { profile, resumes } from '../db/schema';
import { storedObject } from '../stored-json';

/** Which resume applications get, and its text: the one place that decides (backlog 246). Imported by services, imports none. */
export type Source = 'uploaded' | 'general';
export type ResumeFile = { name: string; mimeType: string; buffer: Buffer };

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/** The approved general resume, only while the switch is on. */
export const approved = <T extends Record<string, SQLiteColumn>>(h: DbHandle, columns: T) => (readCareer(h).enabled ? h.db.select(columns).from(resumes).where(isNull(resumes.jobId)).get() : undefined);
const profileRow = (h: DbHandle) => h.db.select().from(profile).where(eq(profile.id, 1)).get();

export function effectiveText(h: DbHandle): { text: string | null; source: Source } {
  const row = approved(h, { approvedText: resumes.approvedText }); // not the PDF: every `aboutOf` comes here
  return row ? { text: row.approvedText, source: 'general' } : { text: profileRow(h)?.resumeText ?? null, source: 'uploaded' };
}

/** Initials of A-Z names, accents dropped: NFKD puts a letter before its marks, so the first character of a word is the letter. */
export function generalName(fullName: string | null | undefined): string {
  const initials = (fullName ?? '').replace(/[đĐ]/g, 'D').replace(/[øØ]/g, 'O').replace(/[łŁ]/g, 'L').replace(/[æÆ]/g, 'AE').normalize('NFKD')
    .split(/\s+/).map((word) => word.charAt(0).toUpperCase()).filter((c) => /^[A-Z]$/.test(c)).join('');
  return initials ? `${initials}-Resume.pdf` : 'Resume.pdf';
}

export const uploadName = (p: ReturnType<typeof profileRow>): string | null => basename(p?.resumeFile ?? '') || null;
function approvedName(p: ReturnType<typeof profileRow>): string {
  const fullName = storedObject<{ fullName: unknown }>(p?.applyJson)?.fullName;
  return generalName(typeof fullName === 'string' ? fullName : null);
}
/** The name of the file applications get and where it is from, by the same switch rule, with no PDF column and no file bytes. An upload
 * keeps its stored name also when the file is gone: a run stops on it (`resumeFor`'s `file`), and labels say what the profile says. */
export function resumeLabel(h: DbHandle): { name: string | null; source: Source | null } {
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

// ponytail: `_jobId` is only null until resumes per job exist; they will select by it.
/** `name` is set whenever the profile has a resume file, also one that cannot be read (`file` null). */
export function resumeFor(h: DbHandle, home: string, _jobId: null): { text: string | null; file: ResumeFile | null; name: string | null; source: Source; approvedAt: string | null } {
  const row = approved(h, { approvedText: resumes.approvedText, approvedAt: resumes.approvedAt, approvedPdf: resumes.approvedPdf });
  const p = profileRow(h);
  if (!row) {
    const name = uploadName(p);
    return { text: p?.resumeText ?? null, source: 'uploaded', approvedAt: null, name, file: uploaded(home, name) };
  }
  const name = approvedName(p);
  return {
    text: row.approvedText,
    source: 'general',
    approvedAt: row.approvedAt.toISOString(),
    name,
    file: { name, mimeType: 'application/pdf', buffer: row.approvedPdf },
  };
}
