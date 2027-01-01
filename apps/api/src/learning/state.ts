import { Logger } from '@nestjs/common';
import { BREAKDOWN_KEYS, LEARN_MIN, LearnedOutput, lessonStats, nets, normText, pairs, ParseOutput, round1, scoreBefore, ScoreOutput as ScoreSchema, ScreenOutput as ScreenSchema, StoredInsights, type Bias, type RatingRow, type ResearchOutput, type ScoreOutput, type ScreenOutput } from '@jh/shared';
import type { z } from 'zod';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { jobs, learnedPrefs, learnRuns, profile, ratingEvents, runs, statusEvents } from '../db/schema';

export type LearnedPrefRow = typeof learnedPrefs.$inferSelect;
export type LearnRunRow = typeof learnRuns.$inferSelect;
export const CHUNK = 5000; // SQLite's bound-parameter limit (32,766): an id list is read CHUNK at a time
const append = <K, V>(m: Map<K, V[]>, k: K, v: V): void => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };

const log = new Logger('stored-output');
const warned = new Set<string>();
/** One warning per distinct malformed output, not one per read: a list reads every row each time. Bounded at 500 keys. */
const warnOnce = (raw: string, what: string) => {
  const key = `${raw.length}:${raw.slice(0, 120)}`; // not the whole text: a few huge rows must not sit in memory
  if (warned.has(key)) return;
  if (warned.size >= 500) warned.clear(); // bounded; a repeat after a clear logs again, which is better than going silent
  warned.add(key);
  log.warn({ event: 'malformed-output', what, sample: raw.slice(0, 80) });
};

/** A run's stored output: an object, else null (none, not JSON, or JSON that is not an object: a number, string, array or boolean). A
 * malformed row never breaks a reader; it is logged once. Here, not in jobs.service, so the learning state jobs.service reads imports nothing
 * back from it. */
export const out = <T>(r?: Pick<typeof runs.$inferSelect, 'outputJson'> | null): T | null => {
  const raw = r?.outputJson;
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (v === null) return null;
    if (typeof v === 'object' && !Array.isArray(v)) return v as T;
    warnOnce(raw, 'not an object');
  } catch {
    warnOnce(raw, 'not JSON');
  }
  return null;
};

/** `o` with every field of `shape` that is present but of the wrong type neutralised: null, [] or '' when the field takes it, else removed.
 * With `fill`, an absent field is neutralised too. Returns the same object when nothing was wrong. */
function repair(shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }>, o: Record<string, unknown>, fill: boolean): { value: Record<string, unknown>; fixed: string[] } {
  const value = { ...o };
  const fixed: string[] = [];
  for (const [k, field] of Object.entries(shape)) {
    if (field.safeParse(o[k]).success || (o[k] === undefined && !fill)) continue;
    fixed.push(k);
    const neutral = field.safeParse(undefined).success ? undefined : [null, [], ''].find((n) => field.safeParse(n).success);
    if (neutral === undefined) delete value[k];
    else value[k] = neutral;
  }
  return { value: fixed.length ? value : o, fixed };
}

/** A read run's stored output: `out`, with each field of the wrong type neutralised (a non-string salary reads as null). A field that is
 * absent stays absent. */
export const readOutput = (r?: Pick<typeof runs.$inferSelect, 'outputJson'> | null): ParseOutput | null => {
  const o = out<Record<string, unknown>>(r);
  if (!o) return null;
  const { value, fixed } = repair(ParseOutput.shape, o, false);
  if (fixed.length) warnOnce(r?.outputJson ?? '', `read output fields ${fixed.join(', ')}`);
  delete value['aiLine']; // the read's post line is not part of the parse (jobs.service postLineOf reads it)
  return value as ParseOutput;
};

/** A research run's stored output: `out`, each field of the wrong type neutralised. A client that is not a named employer reads as no client
 * (null: not enough info); facts that are not facts are dropped. */
export const researchOutput = (r?: Pick<typeof runs.$inferSelect, 'outputJson'> | null): (ResearchOutput & Partial<z.output<typeof StoredInsights>>) | null => {
  const o = out<Record<string, unknown>>(r);
  if (!o) return null;
  const value = { ...o };
  const fixed: string[] = [];
  // Lenient on purpose: a stored client or fact missing an optional field is old data, not damage. Only what a reader would throw on goes.
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  if (value.client !== undefined && value.client !== null && !(isObj(value.client) && typeof value.client.name === 'string')) {
    value.client = null;
    fixed.push('client');
  }
  if (value.facts !== undefined && (!Array.isArray(value.facts) || !value.facts.every(isObj))) {
    if (Array.isArray(value.facts)) value.facts = value.facts.filter(isObj);
    else delete value.facts;
    fixed.push('facts');
  }
  for (const k of ['companyKey', 'why'] as const) if (value[k] !== undefined && typeof value[k] !== 'string') {
      delete value[k];
      fixed.push(k);
    }
  if (fixed.length) warnOnce(r?.outputJson ?? '', `research output fields ${fixed.join(', ')}`);
  // The insight fields read leniently on their own: junk in one is null, never a throw, and never touches the strict read.
  return { ...(value as ResearchOutput), ...StoredInsights.parse(o) };
};

/** A screen run's stored output: `out`, or null unless it has a boolean verdict. */
export const screenOutput = (r?: Pick<typeof runs.$inferSelect, 'outputJson'> | null): ScreenOutput | null => {
  const o = out<Record<string, unknown>>(r);
  if (!o) return null;
  const { value, fixed } = repair(ScreenSchema.shape, o, true);
  if (fixed.length) warnOnce(r?.outputJson ?? '', `screen output fields ${fixed.join(', ')}`);
  return typeof value.obviousMisfit === 'boolean' ? (value as ScreenOutput) : null;
};

/** A score run's stored output: `out`, fields of the wrong type neutralised and absent ones filled; null when it has no numeric score (such a
 * run is no score). */
export const scoreOutput = (r?: Pick<typeof runs.$inferSelect, 'outputJson'> | null): ScoreOutput | null => {
  const o = out<Record<string, unknown>>(r);
  if (!o) return null;
  const { value, fixed } = repair(ScoreSchema.shape, o, true);
  if (fixed.length) warnOnce(r?.outputJson ?? '', `score output fields ${fixed.join(', ')}`);
  if (typeof value.score !== 'number' || !Number.isFinite(value.score)) return null;
  // repair only checks that the breakdown parses (a bad one is already gone); its parsed value drops a wrong-type bonus_equity (the schema's catch).
  const breakdown = ScoreSchema.shape.breakdown.safeParse(value.breakdown).data;
  const kept = (breakdown ? { ...value, breakdown } : value) as Record<string, unknown>;
  // Same for bonusEquityFrom: repair keeps a raw 42; the schema's catch reads it as null. Only when stored, so absent stays absent.
  if ('bonusEquityFrom' in kept) kept.bonusEquityFrom = ScoreSchema.shape.bonusEquityFrom.parse(kept.bonusEquityFrom);
  return kept as ScoreOutput;
};

/** Rating events as the learning rules read them, in id order; one job's when `jobId` is given. */
export const ratingRows = (handle: DbHandle, jobId?: number): RatingRow[] =>
  handle.db.select().from(ratingEvents).where(jobId === undefined ? undefined : eq(ratingEvents.jobId, jobId)).orderBy(asc(ratingEvents.id)).all()
    .map((r) => ({ ...r, at: r.at.getTime() }));

/** `markId`: the newest 'comment' rating row, written when the user added or changed the note after the move (0 for none). */
export type CommentJob = { jobId: number; eventId: number; note: string; at: number; markId: number };

/** The jobs the user moved to Done with a note, newest event first: the job's newest status event ("Same job" aside) is a user's Done move with a non-blank note and the job's CURRENT
 * outcome Abandoned (an outcome edit on Done moves no event, so the job row is the truth), not ended with No reply, not an auto-dismiss, a moved copy or a closed post. A user's plain
 * move carries `undoJson`; a legacy pass (before undo_json) is told by its user `pass` signal row, and a note added later by its `comment` row. `at` is when the note
 * was written. The blank test is JS trim: SQLite's trim leaves a newline or tab. */
export const commentJobs = (handle: DbHandle): CommentJob[] =>
  handle.db.select({ e: statusEvents, markId: ratingEvents.id, markAt: ratingEvents.at }).from(statusEvents)
    // the event's newest 'comment' row, in the same statement: every reader of the comment jobs reads them in one
    .leftJoin(ratingEvents, sql`${ratingEvents.id} = (select max(c.id) from rating_events c where c.job_id = ${statusEvents.jobId} and c.status_event_id = ${statusEvents.id} and c.kind = 'comment')`)
    .where(and(
      // "Same copy" closes a waiting copy with this word for a note: not the user's comment. A note they write on it later is one.
      sql`not (${statusEvents.fromStatus} is 'initialized' and ${statusEvents.note} is 'duplicate')`,
      sql`${statusEvents.id} = (select max(s.id) from status_events s where s.job_id = ${statusEvents.jobId} and s.link_id is null)`,
      eq(statusEvents.toStatus, 'done'), sql`exists (select 1 from jobs j where j.id = ${statusEvents.jobId} and j.outcome = 'Abandoned')`, isNotNull(statusEvents.note), isNull(statusEvents.dismissScore), isNull(statusEvents.dupRun), isNull(statusEvents.closedJson),
      or(isNull(statusEvents.ending), eq(statusEvents.ending, 'withdrew')),
      or(isNotNull(statusEvents.undoJson), sql`exists (select 1 from rating_events r where r.status_event_id = ${statusEvents.id} and r.kind in ('pass', 'comment') and r.by = 'user')`),
    )).orderBy(desc(statusEvents.id)).all()
    .map(({ e, markId, markAt }) => ({ jobId: e.jobId, eventId: e.id, note: (e.note ?? '').trim(), at: (markAt ?? e.at).getTime(), markId: markId ?? 0 }))
    .filter((c) => c.note !== '');

/** Jobs the scorer has learned from: rated ones plus comment jobs, each counted once. */
export const lessonCount = (handle: DbHandle, rows = ratingRows(handle), comments = commentJobs(handle)): number => lessonStats(rows, comments.map((c) => c.jobId)).lessons;

/** The status event id the newest learn run (any state) had read up to; 0 when no run stored one (old code leaves null). */
export const commentCursor = (handle: DbHandle): number =>
  handle.db.select({ m: learnRuns.maxStatusEventId }).from(learnRuns).where(isNotNull(learnRuns.maxStatusEventId)).orderBy(desc(learnRuns.id)).get()?.m ?? 0;

/** What dismissed each of `evs`, in order: the score output (its newest done score run finished by `at`, so a later rescore of the Done job is
 * ignored; a newer unreadable one is skipped) and the one learned rule that rejected it, or null. A rule is named only when it was the only
 * dealbreaker the score hit (the one chip-or-rule text, the same text) and the user had not rated the overall by `at` (a rating then, not the
 * rule, decided it). One statement per CHUNK jobs for the runs and one for the ratings, however many entries. */
export function dismissals(handle: DbHandle, evs: { jobId: number; at: Date }[]): { output: ScoreOutput | null; rule: number | null }[] {
  const ids = [...new Set(evs.map((e) => e.jobId))];
  const scores = new Map<number, (typeof runs.$inferSelect)[]>(); // newest first
  const overalls = new Map<number, { value: number | null; at: number }[]>(); // newest first
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    for (const r of handle.db.select().from(runs).where(and(inArray(runs.jobId, chunk), eq(runs.kind, 'score'), eq(runs.state, 'done'), isNotNull(runs.finishedAt)))
      .orderBy(desc(runs.finishedAt), desc(runs.id)).all()) append(scores, r.jobId, r);
    for (const r of handle.db.select({ jobId: ratingEvents.jobId, value: ratingEvents.value, at: ratingEvents.at }).from(ratingEvents)
      .where(and(inArray(ratingEvents.jobId, chunk), eq(ratingEvents.kind, 'score'), eq(ratingEvents.by, 'user'), eq(ratingEvents.criterion, 'overall')))
      .orderBy(desc(ratingEvents.at), desc(ratingEvents.id)).all()) append(overalls, r.jobId, { value: r.value, at: r.at.getTime() });
  }
  return evs.map((ev) => {
    const at = ev.at.getTime();
    let output: ScoreOutput | null = null;
    for (const r of scores.get(ev.jobId) ?? []) {
      if (r.finishedAt!.getTime() > at) continue;
      output = scoreOutput(r);
      if (output) break;
    }
    const hit = output?.learnedHits?.length === 1 && output.dealbreakersHit.length === 1
      && normText(output.dealbreakersHit[0]) === normText(output.learnedHits[0].text);
    const overall = (overalls.get(ev.jobId) ?? []).find((r) => r.at <= at);
    return { output, rule: hit && overall?.value == null ? output!.learnedHits![0].id : null };
  });
}

/** Whether the rule behind this dismissal is off, by the person's switch or the app's block: the active row of its lineage, which a restated
 * rule carries. */
export function ruleIsOff(handle: DbHandle, dismissed: { jobId: number; at: Date }): boolean {
  const rule = dismissals(handle, [dismissed])[0].rule;
  if (rule === null) return false;
  const lineage = handle.db.select({ l: learnedPrefs.lineageId }).from(learnedPrefs).where(eq(learnedPrefs.id, rule)).get()?.l;
  return lineage != null && activeRules(handle).some((r) => r.lineageId === lineage && !(r.userOn ?? r.block === null));
}

/** Every move-back out of Done that a rule's rejection caused: its lineage, job and time, in rating-event order (a row restated with the
 * same text keeps its lineage, so its count carries). A move-back whose dismissal named no rule, or whose rule row is gone, counts for none. */
export function moveBackEvents(handle: DbHandle): { lineageId: number; jobId: number; at: number }[] {
  // One statement: each move-back's dismissal is the job's newest status event before the move-back (the max id under it), and counts only
  // when that event is a Done carrying a dismissal score. The score runs, ratings and rule rows below are one statement each too.
  const dismissed = handle.db.select({ jobId: ratingEvents.jobId, at: statusEvents.at, movedAt: ratingEvents.at }).from(ratingEvents)
    .innerJoin(statusEvents, sql`${statusEvents.id} = (select max(s.id) from status_events s where s.job_id = ${ratingEvents.jobId} and s.id < ${ratingEvents.statusEventId})`)
    .where(and(eq(ratingEvents.kind, 'moved_back'), isNotNull(ratingEvents.statusEventId), eq(statusEvents.toStatus, 'done'), isNotNull(statusEvents.dismissScore)))
    .orderBy(asc(ratingEvents.id)).all();
  const rules = dismissals(handle, dismissed).map((d) => d.rule);
  const rids = [...new Set(rules.filter((r): r is number => r !== null))];
  const lineage = new Map<number, number | null>();
  for (let i = 0; i < rids.length; i += CHUNK) {
    for (const r of handle.db.select({ id: learnedPrefs.id, lineageId: learnedPrefs.lineageId }).from(learnedPrefs).where(inArray(learnedPrefs.id, rids.slice(i, i + CHUNK))).all()) lineage.set(r.id, r.lineageId);
  }
  return dismissed.flatMap((m, i) => {
    const l = rules[i] === null ? null : (lineage.get(rules[i]!) ?? null);
    return l === null ? [] : [{ lineageId: l, jobId: m.jobId, at: m.movedAt.getTime() }];
  });
}

/** Lineage id -> the jobs moved back out of Done after that lineage's rule rejected them. */
export const byLineage = (events: { lineageId: number; jobId: number }[]): Map<number, number[]> => {
  const out = new Map<number, number[]>();
  for (const e of events) append(out, e.lineageId, e.jobId);
  return out;
};

export const moveBacksByLineage = (handle: DbHandle): Map<number, number[]> => byLineage(moveBackEvents(handle));

const activeOf = (handle: DbHandle, kind: 'pref' | 'dealbreaker'): LearnedPrefRow[] =>
  handle.db.select().from(learnedPrefs).where(and(eq(learnedPrefs.state, 'active'), eq(learnedPrefs.kind, kind))).orderBy(asc(learnedPrefs.id)).all();

export const activePrefs = (handle: DbHandle): LearnedPrefRow[] => activeOf(handle, 'pref');

/** The active learned dealbreaker rules, by support desc then id desc (rows are written least supported first, so the id is the lineage age). The stored `support` is refreshed only at learn time: this order is for the readers that need a deterministic order without backing (the learn prompt, finish); `ruleStates` re-sorts by the current backing. Kept apart from `activePrefs` so a rule never counts toward the cap or the prefs list. */
export const activeRules = (handle: DbHandle): LearnedPrefRow[] => activeOf(handle, 'dealbreaker').sort((a, b) => (b.support ?? 0) - (a.support ?? 0) || b.id - a.id);

type Backing = Map<number, { comment: string | null; commentAt: number | null; overall: number | null; overallAt: number | null; below: boolean }>;

/** The jobs that can back a rule: every comment job, and every job whose newest user overall rating (null = cleared) is under the
 * auto-dismiss threshold (`below`). A job is backing when it has a comment or is `below`. */
export function backing(handle: DbHandle, comments = commentJobs(handle)): Backing {
  const threshold = handle.db.select({ b: profile.autoDismissBelow }).from(profile).where(eq(profile.id, 1)).get()?.b ?? 0;
  const out: Backing = new Map();
  for (const c of comments) out.set(c.jobId, { comment: c.note, commentAt: c.at, overall: null, overallAt: null, below: false });
  const newest = new Map<number, { value: number | null; at: number }>();
  const rows = handle.db.select().from(ratingEvents).where(and(eq(ratingEvents.kind, 'score'), eq(ratingEvents.criterion, 'overall'), eq(ratingEvents.by, 'user')))
    .orderBy(asc(ratingEvents.at), asc(ratingEvents.id)).all();
  for (const r of rows) newest.set(r.jobId, { value: r.value, at: r.at.getTime() });
  for (const [jobId, { value, at }] of newest) {
    if (value === null) continue;
    const below = value < threshold;
    const e = out.get(jobId);
    if (e) Object.assign(e, { overall: value, overallAt: at, below });
    else if (below) out.set(jobId, { comment: null, commentAt: null, overall: value, overallAt: at, below });
  }
  return out;
}

/** The N a rule needs (`profile.learnRuleMin`). Row 1 always exists (db.ts). */
export const ruleMin = (handle: DbHandle): number => handle.db.select({ n: profile.learnRuleMin }).from(profile).where(eq(profile.id, 1)).get()!.n;

type RuleState = { row: LearnedPrefRow; support: number; moveBacks: number[]; on: boolean; state: 'paused' | 'waiting' | 'off' | 'rejecting' };

/** Each active rule with how it stands now. N is `profile.learnRuleMin`; `support` counts the cited jobs that still back it. The state is
 * the first that holds: paused (N move-backs), waiting (support under N), off (the user's switch, else a blocked rule is off), rejecting. */
export function ruleStates(handle: DbHandle, comments?: CommentJob[], back?: Backing): RuleState[] {
  const rules = activeRules(handle);
  if (!rules.length) return [];
  back ??= backing(handle, comments);
  const n = ruleMin(handle);
  const moves = moveBacksByLineage(handle);
  const states: RuleState[] = rules.map((row) => {
    const jobs = row.jobsJson ?? [];
    const support = jobs.filter((j) => back.has(j)).length;
    const moveBacks = (row.lineageId === null ? undefined : moves.get(row.lineageId)) ?? [];
    const on = row.userOn ?? row.block === null;
    const state = moveBacks.length >= n ? 'paused' : support < n ? 'waiting' : !on ? 'off' : 'rejecting';
    return { row, support, moveBacks, on, state };
  });
  return states.sort((a, b) => b.support - a.support || b.row.id - a.row.id); // what the page shows, so the page and the score prompt list by it
}

export const newestDoneRun = (handle: DbHandle): LearnRunRow | undefined =>
  handle.db.select().from(learnRuns).where(eq(learnRuns.state, 'done')).orderBy(desc(learnRuns.id)).get();

export const newestRun = (handle: DbHandle): LearnRunRow | undefined => handle.db.select().from(learnRuns).orderBy(desc(learnRuns.id)).get();

// Row 1 always exists (db.ts); were it missing, nothing learned would adjust a score.
export const useLearned = (handle: DbHandle): boolean => handle.db.select().from(profile).where(eq(profile.id, 1)).get()?.useLearned === true;

/** What a score prompt of `jobId` gets (I3, I12): the active preferences, the rejecting rules and the newest done learn run, or null when the switch is off,
 * the job is not to be adjusted (or is gone), fewer than LEARN_MIN jobs are rated, or no preference or rule applies. Synchronous, so the
 * caller reads one consistent state when it builds the prompt (I15). */
export function scorePrefs(handle: DbHandle, jobId: number): { prefs: { id: number; text: string }[]; rules: { id: number; text: string }[]; runId: number | null } | null {
  if (!useLearned(handle)) return null;
  const job = handle.db.select({ noAdjust: jobs.noAdjust }).from(jobs).where(eq(jobs.id, jobId)).get();
  if (job?.noAdjust !== false) return null;
  const comments = commentJobs(handle);
  if (lessonCount(handle, ratingRows(handle), comments) < LEARN_MIN) return null;
  const prefs = activePrefs(handle).map(({ id, text }) => ({ id, text }));
  // A user dealbreaker chip with the same text already covers the rule: sending both would let attribution name the rule, not the chip (I15).
  const chips = new Set(((JSON.parse(handle.db.select({ p: profile.prefsJson }).from(profile).where(eq(profile.id, 1)).get()?.p ?? '{}') as { dealbreakers?: string[] }).dealbreakers ?? []).map(normText));
  const rules = ruleStates(handle, comments).filter((r) => r.state === 'rejecting' && !chips.has(normText(r.row.text))).map(({ row }) => ({ id: row.id, text: row.text }));
  return prefs.length || rules.length ? { prefs, rules, runId: newestDoneRun(handle)?.id ?? null } : null;
}

// What each running score read of the learned inputs (scorePrefs) when it started, by run id, per database. In memory: a run left
// running by a restart is claimed again, and its handler notes them again.
const noted = new WeakMap<DbHandle, Map<number, string>>();
// Rules by id, not by order: a backing change that only reorders the same rules does not make a running score stale.
const inputsKey = (l: ReturnType<typeof scorePrefs>) => JSON.stringify(l && { ...l, rules: [...l.rules].sort((x, y) => x.id - y.id) });
export const noteScoreInputs = (handle: DbHandle, runId: number, l: ReturnType<typeof scorePrefs>) => {
  if (!noted.has(handle)) noted.set(handle, new Map());
  noted.get(handle)?.set(runId, inputsKey(l));
};
export const forgetScoreInputs = (handle: DbHandle, runId: number) => { noted.get(handle)?.delete(runId); };
/** The learned inputs a running score noted differ from what a score started now would read (a preference added, edited or deleted, a
 * learn run, Use these when scoring). A run not noted yet reads them as they are now: not changed. */
export const scoreInputsChanged = (handle: DbHandle, run: { id: number; jobId: number }): boolean => {
  const was = noted.get(handle)?.get(run.id);
  return was !== undefined && was !== inputsKey(scorePrefs(handle, run.jobId));
};

/** A score output's `learned`, the only way stored `learned` is read: one that is not a LearnedOutput (missing `sent` or `adjustments`)
 * reads as absent, so one malformed row never breaks a reader. */
export const learnedOf = (o: ScoreOutput | null): LearnedOutput | undefined => {
  const r = LearnedOutput.safeParse(o?.learned);
  return r.success ? r.data : undefined;
};

/** A job rated on the overall alone counts toward the criteria only when its score run moved nothing and hit no dealbreaker: else the
 * pre-adjustment overall is a derived number (design P1). The one rule the learner (distill) and the bias (learnedBias) share. */
export const overallCounts = (o: ScoreOutput | null, netsOf: (o: ScoreOutput | null) => Record<string, number>): boolean =>
  !!o && Object.values(netsOf(o)).every((x) => x === 0) && o.dealbreakersHit.length === 0;

/** Every rated cell with the AI value it was rated against BEFORE any learned adjustment, and the user's gap from it. The same rows
 * agreement pairs each cell with, without agreement's learned-from-this-job drop: the learn prompt wants every rated cell. */
export function gapCells(handle: DbHandle, rows: RatingRow[]) {
  const ps = pairs(rows, () => null, () => new Set());
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Every score run the cells were set against, in one statement per CHUNK ids rather than one per rated job: a score reads this each time.
  const outputs = new Map<number, ScoreOutput | null>();
  const ids = [...new Set(ps.flatMap((p) => (p.scoreRunId === null ? [] : [p.scoreRunId])))];
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const r of handle.db.select({ id: runs.id, outputJson: runs.outputJson }).from(runs).where(inArray(runs.id, ids.slice(i, i + CHUNK))).all()) outputs.set(r.id, scoreOutput(r));
  }
  const scoreOf = (id: number | null) => (id === null ? null : (outputs.get(id) ?? null));
  const netsOf = (o: ScoreOutput | null) => {
    const l = learnedOf(o);
    return l && o?.breakdown ? nets(l.adjustments, o.breakdown) : {};
  };
  const cells = ps.map((p) => {
    const row = byId.get(p.rowId)!;
    const n = netsOf(scoreOf(p.scoreRunId));
    const before = p.key === 'overall' ? scoreBefore(row.aiScore!, n) : row.aiValue !== null ? row.aiValue - (n[p.key] ?? 0) : row.aiScore!;
    return { p, before, gap: p.value - before };
  });
  return { cells, scoreOf, netsOf };
}

/** What the lessons show per criterion and direction (see Bias): a rated cell counts the way learning counts evidence, at a gap of 1 or
 * more in integer tenths. A learned adjustment may not exceed this (capLearned). */
export function learnedBias(handle: DbHandle): Bias {
  const { cells, scoreOf, netsOf } = gapCells(handle, ratingRows(handle));
  const mean = (gs: number[]) => round1(gs.reduce((s, g) => s + g, 0) / gs.length);
  const out: Bias = {};
  // A job rated on the overall alone speaks for every criterion, as learning counts its evidence (`counts`), on the same terms.
  const first = new Map<number, (typeof cells)[number]>();
  const other = new Set<number>(); // jobs with a cell on a criterion
  for (const c of cells) {
    if (!first.has(c.p.jobId)) first.set(c.p.jobId, c);
    if (c.p.key !== 'overall') other.add(c.p.jobId);
  }
  const overallOnly = new Set([...first].filter(([j, c]) => !other.has(j) && overallCounts(scoreOf(c.p.scoreRunId), netsOf)).map(([j]) => j));
  for (const k of BREAKDOWN_KEYS) {
    const gaps = cells.filter((c) => c.p.key === k || (c.p.key === 'overall' && overallOnly.has(c.p.jobId))).map((c) => c.gap);
    const lower = gaps.filter((g) => Math.round(g * 10) <= -10);
    const higher = gaps.filter((g) => Math.round(g * 10) >= 10);
    if (lower.length || higher.length) out[k] = { ...(lower.length > 0 && { lower: mean(lower) }), ...(higher.length > 0 && { higher: mean(higher) }) };
  }
  return out;
}

/** Agreement pairs over the stored rows (I11): a cell is dropped when its score run had learned from its job. The score runs the cells
 * were set against are read in one statement per CHUNK ids (SQLite's bound-parameter limit), each learned-from set built once. */
export function storedPairs(handle: DbHandle, rows: RatingRow[]) {
  const done = handle.db.select({ id: learnRuns.id, jobIds: learnRuns.jobIds }).from(learnRuns).where(eq(learnRuns.state, 'done')).all();
  // Only a hand-set score cell is ever paired (pairs reads no-source 'score' rows).
  const ids = [...new Set(rows.flatMap((r) => (r.kind === 'score' && r.source === null && r.scoreRunId !== null ? [r.scoreRunId] : [])))];
  const learnedRun = new Map<number, number | null>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const got = handle.db.select({ id: runs.id, outputJson: runs.outputJson }).from(runs).where(inArray(runs.id, ids.slice(i, i + CHUNK))).all();
    for (const r of got) learnedRun.set(r.id, learnedOf(scoreOutput(r))?.runId ?? null);
  }
  // One pass in id order: the first done run that sent each job. A run up to `runId` sent it exactly when that first one is <= runId.
  const firstSent = new Map<number, number>();
  for (const r of [...done].sort((a, b) => a.id - b.id)) for (const j of r.jobIds) if (!firstSent.has(j)) firstSent.set(j, r.id);
  const sentBy = (runId: number) => ({ has: (jobId: number) => (firstSent.get(jobId) ?? Infinity) <= runId });
  return pairs(rows, (scoreRunId) => learnedRun.get(scoreRunId) ?? null, sentBy);
}
