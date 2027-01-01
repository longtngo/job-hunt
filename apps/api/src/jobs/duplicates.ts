import { APPLY_OPEN_STATES, companyKey, MatchOutput, ParseOutput, type Look, type MatchExample } from '@jh/shared';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQLWrapper } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { closedJobIds, parseCheck } from './closed';
import { applyRuns, chatMessages, duplicateAnswers, jobs, ratingEvents, resumeDrafts, resumes, rounds, sentForms, runs, statusEvents } from '../db/schema';
import { APPLIED_RUN_STATES, APPLIED_STATUSES } from './applied';
// jobs.service imports this module: use this only inside function bodies, so the import cycle stays harmless.
import { dismissedOf } from './jobs.service';

const parseJson = (raw: string | null) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

export const matchOf = (raw: string | null) => MatchOutput.safeParse(parseJson(raw)).data;
/** The `copyOf` a stored `match` output names; null when it names none. */
export const copyOfOutput = (raw: string | null): number | null => matchOf(raw)?.copyOf ?? null;

/** The newest answer row per (job, run, answered job) from rows given newest first: the one that counts. A row with no `otherId` is about
 * its run's `copyOf`. */
export function newestAnswers<T extends { jobId: number; runId: number; otherId: number | null }>(rows: T[], copyOf: (runId: number) => number | null): T[] {
  const seen = new Set<string>();
  return rows.filter((a) => { const k = `${a.jobId}:${a.runId}:${a.otherId ?? copyOf(a.runId)}`; return !seen.has(k) && !!seen.add(k); });
}

/** Past counted answers of the user (the newest row per run and answered job; OK-all rows, `same` null, are not counted) as prompt examples for the copy
 * judge: same company first, then newest, at most `limit`, and at least 2 "different" ones whenever any exist (all-"same" examples
 * pushed same-team pairs over the line). */
export function matchExamples(db: DbHandle['db'], company: string, limit = 6): MatchExample[] {
  const answers = db.select({ runId: duplicateAnswers.runId, jobId: duplicateAnswers.jobId, otherId: duplicateAnswers.otherId, same: duplicateAnswers.same, output: runs.outputJson })
    .from(duplicateAnswers).innerJoin(runs, eq(runs.id, duplicateAnswers.runId))
    .orderBy(desc(duplicateAnswers.at), desc(duplicateAnswers.id)).all();
  const outputs = new Map(answers.map((r) => [r.runId, matchOf(r.output)]));
  const rows = newestAnswers(answers, (id) => outputs.get(id)?.copyOf ?? null)
    .filter((r) => r.same !== null); // the newest row decides; an OK-all newest hides older answers
  // a known post's answer was never about the judge (backlog 85)
  const pairs = rows.flatMap((r) => {
    const o = outputs.get(r.runId);
    const b = r.otherId ?? o?.copyOf ?? null;
    return o && b !== null && lookOf(o, b)?.via !== 'post' ? [{ same: r.same === true, a: r.jobId, b }] : [];
  });
  const titles = new Map<number, ParseOutput>();
  const reads = pairs.length ? db.select().from(runs).where(and(eq(runs.kind, 'read'), eq(runs.state, 'done'), inArray(runs.jobId, pairs.flatMap((p) => [p.a, p.b])))).orderBy(runs.id).all() : [];
  for (const r of reads) { const p = ParseOutput.safeParse(parseJson(r.outputJson)); if (p.success) titles.set(r.jobId, p.data); }
  const mine = companyKey(company);
  const all = pairs.flatMap((p) => {
    const [a, b] = [titles.get(p.a), titles.get(p.b)];
    return a && b ? [{ own: companyKey(a.companyName) === mine, ex: { company: a.companyName, titleA: a.positionTitle, titleB: b.positionTitle, same: p.same } }] : [];
  });
  all.sort((x, y) => Number(y.own) - Number(x.own)); // stable: newest first within each group
  const pick = all.slice(0, limit);
  const rest = all.slice(limit).filter((x) => !x.ex.same);
  for (let i = pick.length; i-- > 0 && rest.length && pick.filter((x) => !x.ex.same).length < 2;) if (pick[i].ex.same) pick[i] = rest.shift()!;
  return pick.map((x) => x.ex);
}

/** The only test of "the AI said same": a known post, or a `same` verdict. */
export const aiSame = (l: Look): boolean => l.via === 'post' || l.verdict === 'same';

/** Did a judge call leave a look unanswered: a look with no verdict, not a known post, and not in `ruledOut` (the job's dismissals and
 * `settleRows`' `flaggingMe`: a pair closed from either side asks no call). With no flag, that is a failed check. */
export const unchecked = (looks: Look[], ruledOut: readonly number[]): boolean => looks.some((l) => l.via !== 'post' && l.verdict === null && !ruledOut.includes(l.id));

type CopyState = 'waiting' | 'moved' | 'carried';

/** The only place a copy's flag and state are decided: from its looks (in look order) and the current answers, with no history.
 * `held`: the job's current `duplicate_of`; its look stays asked when the judge's call on it failed (a failed call says nothing).
 * `asked`: the open looks the user still has to answer; `flag`: the first of them. A moved copy stays moved while any is left. */
export function settle(looks: Look[], s: { dismissed: readonly number[]; flaggingMe: readonly number[]; closed: ReadonlySet<number>; held: number | null; aiMoved: boolean }): { flag: Look | null; asked: Look[]; status: CopyState } {
  const asked = looks.filter((l) => !s.dismissed.includes(l.id) && !s.flaggingMe.includes(l.id) && !s.closed.has(l.id)
    && (l.exact || aiSame(l) || (l.id === s.held && l.verdict === null && l.via !== 'post')));
  const flag = asked[0] ?? null;
  return { flag, asked, status: !flag ? 'carried' : s.aiMoved ? 'moved' : 'waiting' };
}

/** The jobs the user dismissed `jobId` on. */
export const dismissedOn = (jobId: number) => or(eq(jobs.notDuplicateOf, jobId), sql`exists (select 1 from json_each(${jobs.notDuplicates}) where value = ${jobId})`);

/** `settle`'s inputs that come from other jobs: the closed ones, and `flaggingMe`, the other side of the pair rule (`copySkip`): those
 * flagged against `jobId` (no mutual flags) and those the user dismissed it on (a pair answered on either card is answered for both). */
export const settleRows = (db: DbHandle['db'], jobId: number): { flaggingMe: number[]; closed: Set<number> } =>
  ({ flaggingMe: db.select({ id: jobs.id }).from(jobs).where(or(eq(jobs.duplicateOf, jobId), dismissedOn(jobId))).all().map((r) => r.id), closed: closedJobIds(db) });

/** The flag in the top-level fields of a `match` output: `copyOf` only when the AI said same, else its own `different`/`unsure` answer. */
export function mirror(flag: Look | null): Pick<MatchOutput, 'copyOf' | 'reason' | 'confidence' | 'verdict' | 'knownPost'> {
  if (!flag) return { copyOf: null };
  const why = { ...(flag.reason !== undefined && { reason: flag.reason }), ...(flag.confidence !== undefined && { confidence: flag.confidence }) };
  if (aiSame(flag)) return { copyOf: flag.id, ...why, ...(flag.via === 'post' && { knownPost: { foundAt: flag.foundAt } }) };
  return flag.verdict === 'different' || flag.verdict === 'unsure' ? { copyOf: null, verdict: flag.verdict, ...why } : { copyOf: null };
}

/** What a `match` output says about job `id`. A row with no `looks` (stored before them) is read as `view()` reads it. */
export function lookOf(o: MatchOutput | null | undefined, id: number | null): Look | undefined {
  if (!o || id === null) return undefined;
  if (o.looks) return o.looks.find((l) => l.id === id);
  const why = { reason: o.reason, confidence: o.confidence };
  if (o.copyOf === id) return { id, exact: false, via: o.knownPost ? 'post' : 'ai', verdict: 'same', ...why, ...(o.knownPost && { foundAt: o.knownPost.foundAt }) };
  return o.verdict && o.checked.includes(id) ? { id, exact: true, via: 'title', verdict: o.verdict, ...why } : undefined;
}

export type Move = { eventId: number; runId: number; archived: boolean };

/** The move of a job from rows already read: it is Done, its newest status event is a move to Done (it has `dup_run`), and its outcome is
 * still that event's (an outcome the user set since writes no event: they decided it, as for a low-score dismissal). Null for every other job. */
export function moveOf(j: Pick<typeof jobs.$inferSelect, 'status' | 'outcome' | 'archivedAt'>, e: Pick<typeof statusEvents.$inferSelect, 'id' | 'toStatus' | 'outcome' | 'dupRun'> | null | undefined): Move | null {
  return j.status === 'done' && e?.toStatus === 'done' && e.dupRun !== null && j.outcome === e.outcome ? { eventId: e.id, runId: e.dupRun, archived: j.archivedAt !== null } : null;
}

/** A moved copy (`moveOf`), answered or not, read for one job. Null for every other job. */
export function movedCopy(db: DbHandle['db'], jobId: number): Move | null {
  const j = db.select({ status: jobs.status, outcome: jobs.outcome, archivedAt: jobs.archivedAt }).from(jobs).where(eq(jobs.id, jobId)).get();
  const e = db.select({ id: statusEvents.id, toStatus: statusEvents.toStatus, outcome: statusEvents.outcome, dupRun: statusEvents.dupRun }).from(statusEvents)
    .where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get();
  return j ? moveOf(j, e) : null;
}

/** A moved copy still waiting for its answer: unarchived, and no answer row of `(job, dup_run)` is about the job it is flagged against
 * (`duplicate_of`, else the run's `copyOf`). Null for every other job. */
export function listedDup(db: DbHandle['db'], jobId: number): { eventId: number; runId: number } | null {
  const m = movedCopy(db, jobId);
  if (!m || m.archived) return null;
  const flag = db.select({ of: jobs.duplicateOf }).from(jobs).where(eq(jobs.id, jobId)).get()!.of
    ?? copyOfOutput(db.select({ output: runs.outputJson }).from(runs).where(eq(runs.id, m.runId)).get()?.output ?? null);
  return waitsForAnswer({ ...m, jobId }, flag, answeredPairs(db, [m.runId])) ? { eventId: m.eventId, runId: m.runId } : null;
}

/** `listedDup`'s rule on rows already read (the list's moves): unarchived, and `answered` has no row about `flag`, the job it is flagged against. */
export const waitsForAnswer = (m: { jobId: number; runId: number; archived: boolean }, flag: number | null | undefined, answered: Set<string>): boolean =>
  !m.archived && !answered.has(`${m.jobId}:${m.runId}:${flag}`);

/** An answer row that says "the same job": what a look reads as "You said Same", and what refuses a Different about it. An OK (`same`
 * null) is none. */
export const isSame = (a: { same: boolean | null }) => a.same === true;

/** The keys `${jobId}:${runId}:${answered job}` with any answer, for `runIds` in one read (the list's per-copy "answered" check). */
export function answeredPairs(db: DbHandle['db'], runIds: number[]): Set<string> {
  if (!runIds.length) return new Set();
  return new Set(db.select({ jobId: duplicateAnswers.jobId, runId: duplicateAnswers.runId, otherId: duplicateAnswers.otherId, output: runs.outputJson })
    .from(duplicateAnswers).innerJoin(runs, eq(runs.id, duplicateAnswers.runId)).where(inArray(duplicateAnswers.runId, runIds)).all()
    .map((a) => `${a.jobId}:${a.runId}:${a.otherId ?? copyOfOutput(a.output)}`));
}

/** Appends the user's answer to a moved copy (same null = OK all, never counted), about the job `other`. Append-only: the newest row per (job, run, other) is the answer. */
export function writeDupAnswer(db: DbHandle['db'], jobId: number, runId: number, same: boolean | null, at: Date, other: number | null): void {
  db.insert(duplicateAnswers).values({ jobId, runId, same, at, otherId: other }).run();
}

/** Every copy that hangs on a closed job, with that job: flagged against it, or against another copy put aside for it (a copy is often
 * flagged against the copy before it, whose post closes without a closing event). */
export function closedGroups(db: DbHandle['db']): Map<number, number> {
  const of = new Map<number, number>();
  const closed = closedJobIds(db);
  let from = [...closed];
  while (from.length) {
    const next = db.select({ id: jobs.id, to: jobs.duplicateOf, status: jobs.status }).from(jobs).where(inArray(jobs.duplicateOf, from)).all().filter((r) => !of.has(r.id) && !closed.has(r.id)); // a closed job heads its own copies
    for (const r of next) of.set(r.id, of.get(r.to!) ?? r.to!);
    // On through a job put aside as a copy only (finished before it reached To decide, by the app or the user): any other job is an original of its own.
    from = next.filter((r) => {
      const e = r.status === 'done' ? db.select({ from: statusEvents.fromStatus, link: statusEvents.linkId }).from(statusEvents).where(eq(statusEvents.jobId, r.id)).orderBy(desc(statusEvents.id)).limit(1).get() : undefined;
      return e?.from === 'initialized' || e?.link != null;
    }).map((r) => r.id);
  }
  return of;
}

/** The copies that wait to return, with the closed job each was put aside for (backlog 194): moved by the app and unarchived, hanging on
 * a job whose post closed (`closedGroups`), never answered Same, and not known closed themselves. None while another copy of the same job is
 * still with the user, or was finished by them: they decided on this job. Read from the rows each time, so nothing is owed that a restart could lose. */
export function waitingCopies(db: DbHandle['db']): { id: number; of: number }[] {
  const group = closedGroups(db);
  if (!group.size) return [];
  const rows = db.select().from(jobs).where(inArray(jobs.id, [...group.keys()])).all();
  const decided = (j: (typeof rows)[number]) => {
    const e = db.select().from(statusEvents).where(eq(statusEvents.jobId, j.id)).orderBy(desc(statusEvents.id)).limit(1).get();
    // An outcome the user changed since writes no event.
    return !!e && (j.outcome !== e.outcome || (e.dismissScore === null && e.fromStatus !== 'initialized' && e.linkId === null));
  };
  const held = new Set(rows.filter((j) => (j.status === 'done' ? decided(j) : j.archivedAt === null)).map((j) => group.get(j.id)));
  return rows.flatMap((j) => {
    const of = group.get(j.id)!;
    if (held.has(of) || parseCheck(j.checkJson)?.result === 'closed') return [];
    const m = movedCopy(db, j.id);
    if (!m) return [];
    const same = db.select({ id: duplicateAnswers.id }).from(duplicateAnswers)
      .where(and(eq(duplicateAnswers.jobId, j.id), eq(duplicateAnswers.runId, m.runId), eq(duplicateAnswers.same, true))).get();
    return same ? [] : [{ id: j.id, of }];
  });
}

/** The rows as they are now: `data_version` moves on a commit by another connection, `total_changes()` on every row this one wrote (a
 * rolled-back write moves it too: only more rebuilds). What a cache built from the rows is keyed on; one built inside an open transaction
 * is never kept, since a rollback would leave rows the key cannot see. */
export const rowsKey = (sqlite: DbHandle['sqlite']): string =>
  `${sqlite.pragma('data_version', { simple: true }) as number}:${(sqlite.prepare('select total_changes() as n').get() as { n: number }).n}`;

/** A copy that is another post of the job `root`, not a job of its own (backlog 289). `of`: the job it is flagged against; `said`: the user
 * said it is the same job; `eventId`, `at`: the move to Done; `confidence`: the app's, only while `of` is the job its run named. */
export type Fold = { root: number; of: number; by: 'app' | 'person'; said: boolean; eventId: number; at: Date; confidence?: number };

/** The user's own rating rows that are work on a copy; a move's `comment` and `pass` rows are not. */
export const RATED_KINDS = ['score', 'note'] as const;

/** The user's words on a finished copy that say it is a copy. */
const SAID_DUPLICATE = /^(duplicate|duplicated|same job)$/i;

/** Which of `ids` hold work of the user's own, by column. A job with any is never folded: it would show nowhere. */
export function workedOn(db: DbHandle['db'], ids: number[] | SQLWrapper): Set<number> {
  const worked = new Set<number>();
  for (const r of [
    ...db.select({ id: statusEvents.jobId }).from(statusEvents).where(and(inArray(statusEvents.toStatus, [...APPLIED_STATUSES]), inArray(statusEvents.jobId, ids))).all(),
    ...db.select({ id: chatMessages.jobId }).from(chatMessages).where(inArray(chatMessages.jobId, ids)).all(),
    // A resume of its own (backlog 248): a folded job would show it nowhere.
    ...[resumeDrafts, resumes].flatMap((t) => db.select({ id: t.jobId }).from(t).where(inArray(t.jobId, ids)).all().map((r) => ({ id: r.id! }))),
    ...db.select({ id: sentForms.jobId }).from(sentForms).where(inArray(sentForms.jobId, ids)).all(),
    ...db.select({ id: rounds.jobId }).from(rounds).where(inArray(rounds.jobId, ids)).all(),
    ...db.select({ id: ratingEvents.jobId }).from(ratingEvents).where(and(eq(ratingEvents.by, 'user'), inArray(ratingEvents.kind, RATED_KINDS), inArray(ratingEvents.jobId, ids))).all(),
    ...db.select({ id: applyRuns.jobId }).from(applyRuns).where(and(inArray(applyRuns.state, [...APPLY_OPEN_STATES, ...APPLIED_RUN_STATES]), inArray(applyRuns.jobId, ids))).all(),
  ]) worked.add(r.id);
  return worked;
}

const folded = new WeakMap<DbHandle['sqlite'], { key: string; folds: Map<number, Fold> }>();

/** Every folded copy by id, read from the rows alone: nothing is stored, so nothing drifts from the answers, Undos and returns. */
export function foldsOf(handle: Pick<DbHandle, 'db' | 'sqlite'>): Map<number, Fold> {
  const key = rowsKey(handle.sqlite);
  const hit = folded.get(handle.sqlite);
  if (hit?.key === key) return hit.folds;
  const folds = readFolds(handle.db);
  if (!handle.sqlite.inTransaction) folded.set(handle.sqlite, { key, folds });
  return folds;
}

/** `foldsOf` for a caller that holds the database and not its handle (drizzle keeps the connection on it; a transaction does not). */
export const foldsIn = (db: DbHandle['db']): Map<number, Fold> => foldsOf({ db, sqlite: db.$client });

/** Is `id` a copy that folds into the job `into`, directly or through other copies. */
export const foldsThrough = (folds: Map<number, Fold>, id: number, into: number): boolean => {
  for (let at = folds.get(id)?.of; at !== undefined; at = folds.get(at)?.of) if (at === into) return true;
  return false;
};

/** The copies folded into `root`. */
export const copiesOf = (folds: Map<number, Fold>, root: number): number[] => [...folds].filter(([, f]) => f.root === root).map(([id]) => id);

/** The job `id` is a post of; `id` itself for a job. */
export const rootOf = (handle: DbHandle, id: number): number => foldsOf(handle).get(id)?.root ?? id;

function readFolds(db: DbHandle['db']): Map<number, Fold> {
  // Condition 1 and the job's own columns of condition 2: Done as Abandoned, flagged, nothing typed or chosen on it.
  const candidate = and(isNotNull(jobs.duplicateOf), eq(jobs.status, 'done'), eq(jobs.outcome, 'Abandoned'), isNull(jobs.archivedAt), eq(jobs.byHand, false), isNull(jobs.applyAgainAt));
  const rows = db.select().from(jobs).where(candidate).all();
  if (!rows.length) return new Map();
  const ids = db.select({ id: jobs.id }).from(jobs).where(candidate);
  const originals = new Map(db.select().from(jobs).where(inArray(jobs.id, db.select({ id: jobs.duplicateOf }).from(jobs).where(candidate))).all().map((j) => [j.id, j]));
  const byId = new Map([...originals, ...rows.map((j) => [j.id, j] as const)]);
  const last = new Map<number, typeof statusEvents.$inferSelect>();
  const worked = workedOn(db, ids);
  for (const e of db.select().from(statusEvents).where(inArray(statusEvents.jobId, ids)).orderBy(statusEvents.id).all()) last.set(e.jobId, e);
  const answers = db.select().from(duplicateAnswers).where(inArray(duplicateAnswers.jobId, ids)).orderBy(desc(duplicateAnswers.id)).all();
  const moveRuns = [...last.values()].flatMap((e) => e.dupRun ?? []);
  const outputs = new Map(db.select({ id: runs.id, output: runs.outputJson }).from(runs).where(inArray(runs.id, moveRuns)).all().map((r) => [r.id, matchOf(r.output)]));

  /** Condition 3: what the job's newest event says about it being a post of `of`; null when it does not. */
  const sure = (j: (typeof rows)[number], e: typeof statusEvents.$inferSelect, of: number): Omit<Fold, 'root'> | null => {
    const base = { of, eventId: e.id, at: e.at };
    // "Same job" (backlog 69), from any status.
    if (e.linkId !== null) return e.toStatus === 'done' && e.outcome === j.outcome ? { ...base, by: 'person', said: true } : null;
    const move = moveOf(j, e);
    if (move) {
      const out = outputs.get(move.runId);
      if (!out) return null;
      const answer = answers.find((a) => a.runId === move.runId && (a.otherId ?? out.copyOf) === of); // a run is one job's
      // The run named a job the user has not dismissed (`of` itself, or one the app moved the flag on from: 194), or an answer about `of` is no
      // Different. A flag that is no longer the run's own job, after a Different on this run, may be a look the AI never called the same.
      const movedOff = out.copyOf !== of && answers.some((a) => a.runId === move.runId && a.same === false);
      const is = (out.copyOf !== null && !movedOff && !dismissedOf(j).includes(out.copyOf)) || (!!answer && answer.same !== false);
      return is ? { ...base, by: 'app', said: answer?.same === true, ...(out.copyOf === of && out.confidence !== undefined && { confidence: out.confidence }) } : null;
    }
    // The user's own finish before To decide. An event with no Undo record is older than the records, and counts as it is.
    const theirs = e.fromStatus === 'initialized' && e.toStatus === 'done' && e.outcome === j.outcome && e.closedJson === null && e.dismissScore === null
      && (e.undoJson === null || SAID_DUPLICATE.test((e.note ?? '').trim()));
    return theirs ? { ...base, by: 'person', said: true } : null;
  };
  const ok = new Map<number, Omit<Fold, 'root'>>();
  for (const j of rows) {
    const o = originals.get(j.duplicateOf!);
    const e = last.get(j.id);
    if (!o || !e || j.notes?.trim() || worked.has(j.id) || dismissedOf(j).includes(o.id) || dismissedOf(o).includes(j.id)) continue; // the direct pair; the root's below
    const fold = sure(j, e, o.id);
    if (fold) ok.set(j.id, fold);
  }

  // a cycle's lowest id does not fold
  for (const [id, { of }] of ok) {
    const path = [id];
    let at = of;
    while (ok.has(at) && !path.includes(at)) {
      path.push(at);
      at = ok.get(at)!.of;
    }
    if (path.includes(at)) ok.delete(Math.min(...path.slice(path.indexOf(at))));
  }
  // From the end of each chain down: a copy said to differ from the job there, by either side, does not fold, and that ends the chain for those behind it.
  const folds = new Map<number, Fold>();
  const rootFor = (id: number): number => {
    const fold = ok.get(id);
    if (!fold) return id;
    const known = folds.get(id);
    if (known) return known.root;
    const root = rootFor(fold.of);
    if (dismissedOf(byId.get(id)!).includes(root) || dismissedOf(byId.get(root)!).includes(id)) return id;
    folds.set(id, { ...fold, root });
    return root;
  };
  for (const id of ok.keys()) rootFor(id);
  return folds;
}
