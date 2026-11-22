import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { LINKEDIN_MAX, Preferences, type AutoDismiss, type ProfileData } from '@jh/shared';
import { eq, sql } from 'drizzle-orm';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbHandle } from '../db/db';
import { profile } from '../db/schema';
import { DB } from '../db/tokens';
import { PipelineService } from '../pipeline/pipeline.service';
import { profileIsEmpty } from './empty';
import { readResume } from './extract';

export const PROFILE_HOME = Symbol('PROFILE_HOME');

const canon = (p: Preferences) => JSON.stringify(Preferences.parse(p));
/** Per active (not archived, R10) job: its newest real score's profile version (realId null: it never had one) and whether any score run finished. */
const SCORES = `SELECT j.id AS jobId, r.id AS realId, r.profile_version AS version,
    EXISTS (SELECT 1 FROM runs WHERE job_id = j.id AND kind = 'score' AND state = 'done') AS anyDone
  FROM jobs j LEFT JOIN runs r ON r.id = (SELECT MAX(id) FROM runs WHERE job_id = j.id AND kind = 'score' AND state = 'done'
    AND output_json IS NOT NULL AND output_json <> 'null')
  WHERE j.archived_at IS NULL`;

@Injectable()
export class ProfileService {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly pipeline: PipelineService,
    @Inject(PROFILE_HOME) private readonly home: string,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private row() {
    return this.db.select().from(profile).where(eq(profile.id, 1)).get()!;
  }
  /** Job ids to re-score under the current profile, split in JS; none while it is empty (a score then would be empty). */
  private staleAndUnscored(p: ReturnType<ProfileService['row']>): { stale: number[]; unscored: number[] } {
    const out: { stale: number[]; unscored: number[] } = { stale: [], unscored: [] };
    if (profileIsEmpty(p)) return out;
    for (const r of this.handle.sqlite.prepare(SCORES).all() as { jobId: number; realId: number | null; version: number | null; anyDone: number }[]) {
      if (r.realId === null) {
        if (r.anyDone) out.unscored.push(r.jobId);
      } else if (r.version !== null && r.version < p.version) out.stale.push(r.jobId);
    }
    return out;
  }

  get(): ProfileData {
    const p = this.row();
    const { stale, unscored } = this.staleAndUnscored(p);
    let resumeImportedAt: number | null = null;
    try {
      // ponytail: the file's mtime stands in for an import timestamp (no column). Upgrade: add resume_imported_at.
      if (p.resumeFile) resumeImportedAt = statSync(join(this.home, 'resume', p.resumeFile)).mtimeMs;
    } catch {
      /* file gone: unknown */
    }
    return {
      preferences: JSON.parse(p.prefsJson) as Partial<Preferences>,
      resumeFile: p.resumeFile,
      resumeImportedAt,
      linkedinImportedAt: p.linkedinImportedAt?.getTime() ?? null,
      linkedinChars: p.linkedinText?.length ?? 0,
      version: p.version,
      staleCount: stale.length,
      unscoredCount: unscored.length,
      autoDismiss: { enabled: p.autoDismissOn, below: p.autoDismissBelow },
    };
  }

  linkedinText(): { text: string | null } {
    return { text: this.row().linkedinText ?? null };
  }

  /** Bumps the profile version once, and only if `set` changes stored content (I11). */
  private store(set: Partial<typeof profile.$inferInsert>) {
    if (!Object.keys(set).length) return;
    this.db.transaction((tx) => {
      const cur = tx.select().from(profile).where(eq(profile.id, 1)).get()!;
      const changed = (['prefsJson', 'resumeText', 'linkedinText'] as const).some((k) => k in set && set[k] !== cur[k]);
      tx.update(profile).set({ ...set, ...(changed && { version: sql`${profile.version} + 1` }) }).where(eq(profile.id, 1)).run();
    });
  }

  update(b: { preferences?: Preferences; resumeText?: string; linkedinText?: string | null; autoDismiss?: AutoDismiss }) {
    // Pasted LinkedIn text; blank or null removes it.
    const li = b.linkedinText === undefined ? undefined : b.linkedinText?.trim() || null;
    // Typed text replaces the uploaded file as the resume source, so the file name must not linger.
    this.store({ ...(b.preferences && { prefsJson: canon(b.preferences) }), ...(b.resumeText !== undefined && { resumeText: b.resumeText, resumeFile: null }), ...(li !== undefined && { linkedinText: li, linkedinImportedAt: li ? new Date() : null }), ...(b.autoDismiss && { autoDismissOn: b.autoDismiss.enabled, autoDismissBelow: b.autoDismiss.below }) }); // autoDismiss columns stay out of store()'s `changed`: the line never bumps the profile version
    return this.get();
  }

  async uploadResume(originalName: string, bytes: Buffer) {
    const { file, text } = await readResume(originalName, bytes);
    mkdirSync(join(this.home, 'resume'), { recursive: true });
    writeFileSync(join(this.home, 'resume', file), bytes);
    // ponytail: a re-upload under another name leaves the old file behind; harmless, and never deleted without a user ask.
    this.store({ resumeFile: file, resumeText: text });
    return this.get();
  }

  /** The text only: unlike a resume, the file is not kept. */
  async uploadLinkedin(originalName: string, bytes: Buffer) {
    const text = (await readResume(originalName, bytes)).text.trim(); // trimmed like a paste, so both share one limit
    if (text.length > LINKEDIN_MAX) throw new BadRequestException('That file has more than 50,000 characters of text; is it your LinkedIn profile?');
    this.store({ linkedinText: text, linkedinImportedAt: new Date() });
    return this.get();
  }

  rescoreStale(): { queued: number } {
    const { stale, unscored } = this.staleAndUnscored(this.row());
    const ids = [...stale, ...unscored];
    this.db.transaction(() => ids.forEach((id) => this.pipeline.enqueue(id, 'score')));
    return { queued: ids.length };
  }
}
