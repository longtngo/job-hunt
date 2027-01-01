import { Inject, Injectable } from '@nestjs/common';
import {
  autoDismissAfterRefreshNote, autoDismissNote, copy, RunKind, SCORE_LABEL, SNOOZE_WAKE_NOTE, statusLabel,
  type ActivityData, type ActivityEvent, type ScoreKey,
} from '@jh/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { duplicateAnswers, jobs, learnRuns, ratingEvents, rounds, runs, searches, searchHits, searchRuns, statusEvents } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, isUnfold, labeller, matchOutput, runMessage, runsById } from '../jobs/jobs.service';

const DONE: Record<RunKind, string> = { read: 'Read the post', match: 'Checked for copies', screen: 'Quick check', research: 'Researched the company', score: 'Scored', round: 'Prepared for round', posts: 'Looked for other posts' };
const FAILED: Record<RunKind, string> = { read: 'Reading the post failed', match: 'Copy check failed', screen: 'Quick check failed', research: 'Research failed', score: 'Scoring failed', round: 'Round prep failed', posts: 'Looking for other posts failed' };
const MOVED = copy.copies.movedHistory;
/** "Added by the AI to a job you have: same job as <Company - Title>, 92% sure" from the move's match output and the original it names. */
const movedText = (o: ReturnType<typeof matchOutput>, label: ReturnType<typeof labeller>): string => {
  const orig = o?.copyOf == null ? undefined : label(o.copyOf);
  if (!o || !orig) return MOVED;
  if (o.knownPost) return `${copy.copies.movedKnown}: ${orig.company} - ${orig.title}`;
  return `${MOVED}: same job as ${orig.company} - ${orig.title}${o.confidence === undefined ? '' : `, ${o.confidence}% sure`}`;
};
const firstLine = (s: string | null): string | null => s?.split('\n')[0] || null;
const label = (c: string | null): string => SCORE_LABEL[c as ScoreKey] ?? c ?? '';
/** An event before its time is written out: the Date is kept so list() can drop an unreadable one and sort by the number. */
type Ev = Omit<ActivityEvent, 'at'> & { at: Date };
const ev = (e: Pick<Ev, 'kind' | 'who' | 'text' | 'at'> & Partial<Ev>): Ev => ({ jobId: null, failed: false, applied: false, detail: null, ...e });

/** Every recorded event, newest first. Read-only; the browser filters by range. */
@Injectable()
export class ActivityService {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(CLOCK) private readonly now: () => number,
  ) {}

  list(): ActivityData {
    // ponytail: every table is scanned whole (no time index); fine at the measured 20k-event load (P1 gate). Upgrade path: a `since` parameter plus an index on the time columns.
    const events = [...this.status(), ...this.archive(), ...this.ratings(), ...this.rounds(), ...this.runs(), ...this.learn(), ...this.searches()];
    // A row whose time cannot be read is left out (the browser does the same), not a 500 for every row. One stable sort on the time:
    // equal times keep source order, then id order.
    return { events: events.filter((e) => !Number.isNaN(e.at.getTime())).sort((a, b) => b.at.getTime() - a.at.getTime()).map((e) => ({ ...e, at: e.at.toISOString() })) };
  }

  private status(): Ev[] {
    const { db } = this.handle;
    // The search that found a job: its lowest hit id, any search (deleted too). Add anyway sets another column, so it is not a find.
    const found = new Map<number | null, string>();
    for (const h of db.select({ jobId: searchHits.jobId, name: searches.name }).from(searchHits)
      .innerJoin(searchRuns, eq(searchRuns.id, searchHits.runId)).innerJoin(searches, eq(searches.id, searchRuns.searchId))
      .where(isNotNull(searchHits.jobId)).orderBy(asc(searchHits.id)).all()) {
      if (!found.has(h.jobId)) found.set(h.jobId, h.name);
    }
    const rows = db.select({
      jobId: statusEvents.jobId, from: statusEvents.fromStatus, to: statusEvents.toStatus, outcome: statusEvents.outcome, note: statusEvents.note, undoJson: statusEvents.undoJson, at: statusEvents.at,
      id: statusEvents.id, dupRun: statusEvents.dupRun, closed: isNotNull(statusEvents.closedJson), backFrom: statusEvents.backFrom, linkId: statusEvents.linkId,
      dismissScore: statusEvents.dismissScore, dismissBelow: statusEvents.dismissBelow, refreshScore: statusEvents.refreshScore, byHand: jobs.byHand,
    }).from(statusEvents).innerJoin(jobs, eq(jobs.id, statusEvents.jobId)).orderBy(desc(statusEvents.at), desc(statusEvents.id)).all();
    // The run of the move right before each done -> initialized event of a job: that event is an answer's, not the user's own.
    const prevRun = new Map<number, number>(); // event id -> the preceding event's dup_run
    const lastRun = new Map<number, number | null>(); // job id -> newest dup_run so far, by id
    for (const r of [...rows].sort((x, y) => x.id - y.id)) {
      const run = lastRun.get(r.jobId);
      if (r.from === 'done' && r.to === 'initialized' && run != null) prevRun.set(r.id, run);
      lastRun.set(r.jobId, r.dupRun);
    }
    const answers = this.handle.db.select().from(duplicateAnswers).orderBy(desc(duplicateAnswers.id)).all();
    /** The answer given on the move before event `e`, as `same`; not a boolean for an event no counted answer wrote (an OK is not one). */
    const answerOf = (e: (typeof rows)[number]): boolean | undefined => {
      const run = prevRun.get(e.id);
      return run === undefined ? undefined : answers.find((a) => a.jobId === e.jobId && a.runId === run && a.at.getTime() <= e.at.getTime() && a.same !== null)?.same ?? undefined;
    };
    const moves = runsById(db, rows.flatMap((r) => (r.to === 'done' && r.dupRun !== null ? [r.dupRun] : []))); // the match runs, once
    const label = labeller(db);
    const out: Ev[] = [];
    for (const r of rows) {
      const base = { at: r.at, jobId: r.jobId, detail: r.note ? `Note: ${r.note}` : null };
      const name = found.get(r.jobId);
      // An unfold is "Different job" whether or not it had a check to answer; else only a done -> initialized event that follows a move has one.
      const same = isUnfold({ fromStatus: r.from, toStatus: r.to, undoJson: r.undoJson }) ? false : answerOf(r);
      if (r.from === null) {
        out.push(ev({ ...base, kind: 'added', who: name === undefined ? 'you' : 'app', text: r.byHand ? copy.addedByHand : name === undefined ? copy.linkAdded : `Found by search "${name}"` }));
      } else if (r.from === 'initialized' && r.to === 'ingested') {
        continue; // the system finishing a read
      } else if (r.linkId !== null) {
        out.push(ev({ ...base, detail: null, kind: 'status', who: 'you', text: 'Same job as another' }));
      } else if (r.to === 'done' && r.dupRun !== null) { // the AI moved a copy: never the user-choice wording below
        out.push(ev({ ...base, kind: 'status', who: 'app', text: movedText(matchOutput(moves.get(r.dupRun)), label) }));
      } else if (r.to === 'done' && r.closed) {
        out.push(ev({ ...base, detail: null, kind: 'dismiss', who: 'app', text: r.note! })); // the closing's note is the sentence
      } else if (r.to === 'done' && r.dismissScore !== null && r.dismissBelow !== null) {
        const text = (r.refreshScore !== null ? autoDismissAfterRefreshNote : autoDismissNote)(r.dismissScore, r.dismissBelow);
        out.push(ev({ ...base, detail: r.note === text ? null : base.detail, kind: 'dismiss', who: 'app', text })); // the sweep stores the sentence as the note: shown once
      } else if (r.to === 'done') {
        const passed = r.from === 'ingested' && r.outcome === 'Abandoned';
        out.push(ev({ ...base, kind: passed ? 'dismiss' : 'status', who: 'you', text: passed ? 'Passed' : r.outcome ? `Finished: ${r.outcome}` : `Moved to ${statusLabel('done')}` }));
      } else if (r.from === 'snoozed' && r.note === SNOOZE_WAKE_NOTE && r.undoJson === null) {
        out.push(ev({ ...base, detail: null, kind: 'status', who: 'app', text: SNOOZE_WAKE_NOTE })); // the waker stores the sentence as the note: shown once
      } else if (r.backFrom !== null) {
        out.push(ev({ ...base, detail: null, kind: 'status', who: 'app', text: r.note! }));
      } else if (typeof same === 'boolean') {
        out.push(ev({ ...base, kind: 'status', who: 'you', text: same ? 'Back in the Inbox to re-apply' : 'Back in the Inbox: you said it is not the same job' }));
      } else {
        const back = r.from === 'done' && r.to === 'ingested';
        out.push(ev({ ...base, kind: 'status', who: 'you', text: back ? 'Moved back to the Inbox' : `Moved to ${statusLabel(r.to)}`, applied: r.to === 'applied' }));
      }
    }
    return out;
  }

  private archive(): Ev[] {
    return this.handle.db.select({ id: jobs.id, at: jobs.archivedAt }).from(jobs).where(isNotNull(jobs.archivedAt)).orderBy(desc(jobs.archivedAt), desc(jobs.id)).all()
      .map((j) => ev({ at: j.at!, kind: 'dismiss', who: 'you', jobId: j.id, text: 'Archived' }));
  }

  /** One event per (job, time): a rating action writes one row per criterion with the same `at`. Only the user's 'score' rows; rescore and signal rows are not ratings. */
  private ratings(): Ev[] {
    const rows = this.handle.db.select({ jobId: ratingEvents.jobId, criterion: ratingEvents.criterion, value: ratingEvents.value, source: ratingEvents.source, score: ratingEvents.score, at: ratingEvents.at })
      .from(ratingEvents).where(eq(ratingEvents.kind, 'score')).orderBy(desc(ratingEvents.at), desc(ratingEvents.id)).all()
      .filter((r) => r.source !== 'migration'); // a data migration's rows are not the user's doing
    const groups = new Map<string, typeof rows>(); // first seen = highest id
    for (const r of rows) {
      const k = `${r.jobId}|${r.at.getTime()}`;
      groups.set(k, [r, ...(groups.get(k) ?? [])]); // rows come newest first; a group reads in write order
    }
    return [...groups.values()].map((g) => {
      const rated = g.filter((r) => r.value !== null).map((r) => `${label(r.criterion)} ${r.value}`);
      const cleared = g.filter((r) => r.value === null).map((r) => label(r.criterion));
      const text = g[0].source === 'back' ? "Went back to the AI's scores"
        : g[0].source === 'undo' ? "Undid going back to the AI's scores"
          : `You ${[rated.length && `rated ${rated.join(', ')}`, cleared.length && `cleared ${cleared.join(', ')}`].filter(Boolean).join(' and ')}`;
      return ev({ at: g[0].at, kind: 'rating', who: 'you', jobId: g[0].jobId, text, detail: g[0].score === null ? null : `Score now ${g[0].score.toFixed(1)}` });
    });
  }

  private rounds(): Ev[] {
    // The comparison leaves out a round with no schedule (NULL) as well as one after now.
    return this.handle.db.select({ jobId: rounds.jobId, n: rounds.n, kind: rounds.kind, outcome: rounds.outcome, at: rounds.scheduledAt }).from(rounds)
      .where(lte(rounds.scheduledAt, new Date(this.now()))).orderBy(desc(rounds.scheduledAt), desc(rounds.id)).all()
      .map((r) => ev({ at: r.at!, kind: 'round', who: 'you', jobId: r.jobId, text: `Round ${r.n} (${r.kind})`, detail: r.outcome ? `Outcome: ${r.outcome}` : null }));
  }

  /** Runs shown: finished, of a known kind, and either done with a model (it did AI work) or failed with a real error kind (not 'blocked'; a NULL kind fails the comparison too). Never `output_json` whole. */
  private runs(): Ev[] {
    const score = sql<unknown>`CASE WHEN ${runs.kind} = 'score' AND json_valid(${runs.outputJson}) THEN json_extract(${runs.outputJson}, '$.score') END`;
    const rows = this.handle.db.select({ jobId: runs.jobId, kind: runs.kind, state: runs.state, errorKind: runs.errorKind, error: runs.error, at: runs.finishedAt, score, n: rounds.n })
      .from(runs).leftJoin(rounds, eq(rounds.id, runs.roundId))
      .where(and(
        isNotNull(runs.finishedAt), inArray(runs.kind, RunKind.options),
        or(and(eq(runs.state, 'done'), isNotNull(runs.model)), and(eq(runs.state, 'failed'), ne(runs.errorKind, 'blocked'))),
      )).orderBy(desc(runs.finishedAt), desc(runs.id)).all();
    return rows.map((r) => {
      const kind = r.kind as RunKind;
      const base = { at: r.at!, kind: 'ai' as const, who: 'ai' as const, jobId: r.jobId };
      if (r.state === 'failed') return ev({ ...base, text: FAILED[kind], detail: runMessage(r), failed: true });
      const text = kind === 'score' ? (typeof r.score === 'number' ? `AI scored it ${r.score.toFixed(1)}` : DONE.score) : kind === 'round' && r.n !== null ? `Prepared for round ${r.n}` : DONE[kind];
      return ev({ ...base, text });
    });
  }

  private learn(): Ev[] {
    return this.handle.db.select({ state: learnRuns.state, rated: learnRuns.rated, error: learnRuns.error, at: learnRuns.finishedAt }).from(learnRuns)
      .where(and(isNotNull(learnRuns.finishedAt), inArray(learnRuns.state, ['done', 'failed']))).orderBy(desc(learnRuns.finishedAt), desc(learnRuns.id)).all()
      .map((r) => r.state === 'failed'
        ? ev({ at: r.at!, kind: 'learning', who: 'ai', text: 'Learning failed', detail: firstLine(r.error), failed: true })
        : ev({ at: r.at!, kind: 'learning', who: 'ai', text: copy.learning.learnedJobs(r.rated) }));
  }

  /** The search's name is read through search_runs, deleted searches included. */
  private searches(): Ev[] {
    return this.handle.db.select({ state: searchRuns.state, trigger: searchRuns.trigger, error: searchRuns.error, found: searchRuns.found, added: searchRuns.added, at: searchRuns.finishedAt, name: searches.name })
      .from(searchRuns).innerJoin(searches, eq(searches.id, searchRuns.searchId))
      .where(and(isNotNull(searchRuns.finishedAt), inArray(searchRuns.state, ['done', 'failed']))).orderBy(desc(searchRuns.finishedAt), desc(searchRuns.id)).all()
      .map((r) => {
        const base = { at: r.at!, kind: 'search' as const, who: r.trigger === 'manual' ? ('you' as const) : ('app' as const) };
        return r.state === 'failed'
          ? ev({ ...base, text: `Search "${r.name}" failed`, detail: firstLine(r.error), failed: true })
          : ev({ ...base, text: `Search "${r.name}" ran`, detail: `${r.found} found, ${r.added} added` });
      });
  }
}
