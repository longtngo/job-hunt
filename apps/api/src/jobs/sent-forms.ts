import { and, asc, eq, inArray } from 'drizzle-orm';
import type { SentAnswer, SentFile, SentForm } from '@jh/shared';
import type { DbHandle } from '../db/db';
import { sentForms } from '../db/schema';
import { storedObject } from '../stored-json';

type Db = DbHandle['db'];
export type SentRow = typeof sentForms.$inferSelect;
/** `archivedAt`: when the job had been archived before the send took it out. */
export type FormJson = { answers: SentAnswer[]; selfId: number; file?: SentFile; archivedAt?: number };

export function formOf(row: Pick<SentRow, 'formJson'>): FormJson {
  const f = storedObject<FormJson>(row.formJson);
  return { ...f, answers: Array.isArray(f?.answers) ? f.answers : [], selfId: typeof f?.selfId === 'number' ? f.selfId : 0 };
}
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };
/** How many answers there are, those left empty aside. */
export const answered = (f: FormJson): number => f.answers.filter((a) => a.value).length;

/** The job's submitted forms, and the one that made each move. */
export function sentFormsOf(db: Db, jobId: number): { list: SentForm[]; byEvent: Map<number, number> } {
  const rows = db.select().from(sentForms).where(and(eq(sentForms.jobId, jobId), inArray(sentForms.state, ['open', 'sent']))).orderBy(asc(sentForms.at), asc(sentForms.id)).all();
  return {
    list: rows.map((r) => {
      const f = formOf(r);
      return { id: r.id, at: r.at.toISOString(), state: r.state as SentForm['state'], ...(r.saidBy && { by: r.saidBy }), ...(r.statusEventId !== null && { moved: true as const }), host: hostOf(r.pageUrl), pageUrl: r.pageUrl, file: f.file?.name ?? null, selfId: f.selfId, answers: f.answers };
    }),
    byEvent: new Map(rows.flatMap((r) => (r.statusEventId === null ? [] : [[r.statusEventId, r.id] as const]))),
  };
}

/** Forms the site did not confirm, as a sign that the person may have applied. */
export const openForms = (db: Db, ids?: number[]): { jobId: number; state: 'confirm'; startedAt: Date; endedAt: null; createdAt: Date }[] =>
  db.select({ jobId: sentForms.jobId, at: sentForms.at }).from(sentForms).where(and(eq(sentForms.state, 'open'), ids && inArray(sentForms.jobId, ids))).all()
    .map(({ jobId, at }) => ({ jobId, state: 'confirm' as const, startedAt: at, endedAt: null, createdAt: at }));
