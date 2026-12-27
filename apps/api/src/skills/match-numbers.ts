import { effectiveSkills, indexSkills, skillScore, StoredMatch, type BreakdownKey, type ScoreRules } from '@jh/shared';
import { eq, sql } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { profile, skillMatches } from '../db/schema';
import { storedObject } from '../stored-json';
import { matchingOn, readSettings } from './state';

/** What a job's skill match gives its score. `score` and `counts` are null together: no match to use. */
export type MatchNumber = {
  score: number | null;
  counts: { matched: number; total: number } | null;
  /** A match is queued or running. */
  waiting: boolean;
  /** Its call can start: no AI pause, no hold after an account error, no error on the row. */
  canStart: boolean;
  /** The job's filter decision waits for the match. */
  owed: boolean;
};

/** The match as the score counts it. It reads tables only, so the jobs service can use it without the skills worker. */
export class MatchNumbers {
  constructor(
    private readonly handle: DbHandle,
    private readonly now: () => number,
    /** The AI pause and the worker's hold are in memory only, so whoever has them says. */
    public callsHeld: () => boolean,
  ) {}

  /** The rules of one public call: the settings and the skills are read once here, however many jobs are asked about. */
  rules(
    p: typeof profile.$inferSelect,
    weights: Record<BreakdownKey, number>,
  ): ScoreRules & { matchOf(jobId: number, shownScoreRunId: number | null): MatchNumber } {
    const s = readSettings(this.handle);
    const on = matchingOn(s, p);
    const index = on && s.list ? indexSkills(effectiveSkills(s.list, s.edits!, { window: s.window, year: new Date(this.now()).getFullYear() })) : null;
    const held = this.callsHeld();
    const rowOf = this.rowQuery(); // prepared once: a list asks about every job
    return {
      weights,
      share: s.mode === 'on' ? s.share : null,
      line: p.autoDismissBelow,
      matchOf: (jobId, shownScoreRunId) => {
        const row = rowOf.get({ jobId, scoreRunId: shownScoreRunId });
        const none: MatchNumber = {
          score: null, counts: null,
          waiting: on && (row?.state === 'queued' || row?.state === 'running'),
          canStart: !held && !row?.error,
          owed: row?.owed === 1,
        };
        if (!index || !row || row.readRunId === null || shownScoreRunId === null) return none;
        const reply = StoredMatch.safeParse(storedObject(row.replyJson)).data;
        if (!reply || row.readRunId < (row.readBefore ?? 0)) return none;
        const { score, required } = skillScore(reply, index);
        return score === null ? none : { ...none, score, counts: required };
      },
    };
  }

  /** A job's row, without the page text, and in `readBefore` the newest read finished before the shown score's run started (null
   * for none). A read that finished later does not take the match away. */
  private rowQuery() {
    const started = sql`(select coalesce(started_at, created_at) from runs where id = ${sql.placeholder('scoreRunId')})`;
    const readBefore = sql<number | null>`(select max(id) from runs where job_id = ${sql.placeholder('jobId')} and kind = 'read' and state = 'done' and finished_at <= ${started})`;
    return this.handle.db.select({
      state: skillMatches.state, error: skillMatches.error, owed: skillMatches.owed, readRunId: skillMatches.readRunId, replyJson: skillMatches.replyJson, readBefore,
    }).from(skillMatches).where(eq(skillMatches.jobId, sql.placeholder('jobId'))).prepare();
  }
}
