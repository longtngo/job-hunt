import { Career, effectiveSkills, emptyCareer, errorMessage, openAsk, StoredMatch, WordingDraft, type EffectiveSkill, type ResumeDoc, type WordingView } from '@jh/shared';
import { ConflictException, NotFoundException, type Logger } from '@nestjs/common';
import { eq, isNotNull, isNull, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout } from '../ai/tasks';
import { badReply } from '../career/career.service';
import { EditRefused } from '../career/edit';
import { readCareer, type CareerRow } from '../career/state';
import type { DbHandle } from '../db/db';
import { profile, resumeDrafts, resumes, skillMatches } from '../db/schema';
import { foldsOf } from '../jobs/duplicates';
import type { PipelineService } from '../pipeline/pipeline.service';
import { bounded, failure } from '../skills/skills.service';
import { hashOf, readSettings } from '../skills/state';
import { storedArray, storedObject } from '../stored-json';
import type { CheckContext } from './wording-check';
import { draftRecord } from './wording-draft';

/** What the general resume's wording (247) and a job's resume (248) do alike. */

/** A record a resume was built from, so it parses. */
export const recordOf = ({ careerJson }: CareerRow): Career => (careerJson === null ? emptyCareer() : Career.parse(storedObject(careerJson)));
export const draftIn = (json: string | null | undefined) => WordingDraft.safeParse(storedObject(json)).data ?? null;
export const itChanged = () => new ConflictException('It changed. Look again.');

export function mustBeOn(h: DbHandle): void {
  if (!readCareer(h).enabled) throw new NotFoundException('Optimized resumes is off.');
}
export const profileOf = (h: DbHandle) => h.db.select().from(profile).where(eq(profile.id, 1)).get()!;

/** Inside a transaction (I16): the switch still on, and the upload the one the record was read from. */
export function stillRead(h: DbHandle): CareerRow {
  const career = readCareer(h);
  if (!career.enabled || hashOf(profileOf(h).resumeText) !== career.resumeHash) throw itChanged();
  return career;
}

/** Inside a run's landing transaction: no draft lands once the switch went off or the upload changed, also when it was read again. */
export function mayLand(h: DbHandle, from: CareerRow): void {
  const career = readCareer(h);
  if (!career.enabled) throw new Error('Optimized resumes is off.');
  if (hashOf(profileOf(h).resumeText) !== career.resumeHash || career.resumeHash !== from.resumeHash) throw new Error('Your resume changed.');
}

/** Undo of Approve: the earlier approved row back with its PDF, or no row where there was none. */
export function putBack(h: DbHandle, where: SQL, row: Omit<typeof resumes.$inferSelect, 'approvedPdf'> | null, pdf: Buffer | null): void {
  if (row) h.db.update(resumes).set({ ...row, approvedPdf: pdf ?? Buffer.alloc(0), fileCleanedAt: pdf?.length ? null : new Date(row.updatedAt), approvedAt: new Date(row.approvedAt), updatedAt: new Date(row.updatedAt) }).where(where).run();
  else h.db.delete(resumes).where(where).run();
}

/** A change whose line is gone cannot be applied. */
export function applied(record: Career, draft: WordingDraft): ReturnType<typeof draftRecord> {
  try {
    return draftRecord(record, draft);
  } catch (e) {
    throw e instanceof EditRefused ? itChanged() : e;
  }
}

export function answered(draft: WordingDraft): void {
  const words = draft.changes.map(openAsk).find((w) => w);
  if (words) throw new ConflictException(`Answer the question about ${words[0]} first.`);
}

export function matchOf(h: DbHandle, jobId: number): StoredMatch | null {
  const row = h.db.select({ json: skillMatches.replyJson }).from(skillMatches).where(eq(skillMatches.jobId, jobId)).get();
  return StoredMatch.safeParse(storedObject(row?.json)).data ?? null;
}

export function storedMatches(h: DbHandle): { jobId: number; match: StoredMatch }[] {
  const folds = foldsOf(h); // a folded copy is not a job
  return h.db.select({ jobId: skillMatches.jobId, json: skillMatches.replyJson }).from(skillMatches).where(isNotNull(skillMatches.replyJson)).all()
    .flatMap(({ jobId, json }) => {
      const match = folds.has(jobId) ? undefined : StoredMatch.safeParse(storedObject(json)).data;
      return match ? [{ jobId, match }] : [];
    });
}

/** The terms no resume is to say: kept on the general resume's draft row. */
export function keptOff(h: DbHandle): string[] {
  const row = h.db.select({ json: resumeDrafts.dismissedJson }).from(resumeDrafts).where(isNull(resumeDrafts.jobId)).get();
  return (storedArray<unknown>(row?.json) ?? []).filter((t): t is string => typeof t === 'string');
}

/** The general row holds the list; its `updatedAt` stays, so 247's window is not told it changed. */
export function setKeptOff(h: DbHandle, terms: string[], now: number): void {
  const dismissedJson = JSON.stringify(terms);
  if (!h.db.update(resumeDrafts).set({ dismissedJson }).where(isNull(resumeDrafts.jobId)).run().changes) h.db.insert(resumeDrafts).values({ jobId: null, dismissedJson, updatedAt: new Date(now) }).run();
}

/** My skills as they count now. Edits that cannot be read give none: more words are then asked about. */
export function mySkills(h: DbHandle, now: number): EffectiveSkill[] {
  const { list, edits, window } = readSettings(h);
  return edits ? effectiveSkills(list ?? [], edits, { window, year: new Date(now).getFullYear() }) : [];
}
export const skillNames = (skills: EffectiveSkill[]) => skills.filter((s) => s.state !== 'no').map((s) => s.name);

/** The window's jobs and skills lists. */
export function places(doc: ResumeDoc | undefined, ctx: CheckContext | undefined): Pick<WordingView, 'jobs' | 'lists'> {
  return {
    jobs: (doc?.sections ?? []).flatMap((s) => s.blocks).flatMap((b) => (b.kind === 'job' ? [{ id: b.id, title: b.head.title, employer: b.head.employer }] : [])),
    lists: [...(ctx?.lines.values() ?? [])].filter((l) => l.kind === 'list').map(({ id, text }) => ({ id, label: text.includes(':') ? text.split(':')[0].trim() : 'your skills list' })),
  };
}

/** One structured call: a reply of the wrong shape is asked for once more, and `ms` is for both tries together. */
export async function askAi<S extends z.ZodType>({ models, pipeline, task, prompt, schema, signal, ms, refused }: {
  models: Models;
  pipeline: PipelineService;
  task: 'resumeWording' | 'jobResume' | 'resumeAsk' | 'resumeFacts';
  prompt: string;
  schema: S;
  signal: AbortSignal;
  ms: number;
  /** A first reply was refused. */
  refused: () => void;
}) {
  const { aiPaused } = pipeline.state();
  if (aiPaused) throw new Error(errorMessage(aiPaused.kind, { message: aiPaused.message }));
  const until = Date.now() + ms;
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await bounded(models, task, prompt, schema, signal, Math.max(0, until - Date.now()));
    } catch (e) {
      if (e instanceof AiTimeout) throw new AiTimeout(ms);
      if (!badReply(e) || attempt === 2) throw e;
      refused();
    }
  }
}

/** What a failed run shows and logs. */
export function whyFailed(e: unknown): { why: string; kind: string } {
  // The SDK's words for a reply that is not the asked shape mean nothing to the person.
  return badReply(e) ? { why: 'the AI reply could not be read', kind: 'bad_reply' } : { why: failure(e).error.replace(/\.+$/, ''), kind: classify(e) };
}

export function warnNotSaved(log: Logger, event: string) {
  return (e: unknown) => log.error({ event, kind: e instanceof Error ? e.name : typeof e });
}
