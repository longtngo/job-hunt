import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { effectiveSkills, newOverall, skillKey, skillScore, StoredMatch, type JobSkills, type SkillsData, type SkillsPatch, type SkillsReason } from '@jh/shared';
import { count, desc, eq, isNotNull } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { profile, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import { PipelineService } from '../pipeline/pipeline.service';
import { storedObject } from '../stored-json';
import { SkillsService } from './skills.service';
import { putList, readSettings, resumeKeyOf } from './state';

const BAD_EDITS = 'Your saved skill edits cannot be read';
const BAD_REPLY = 'The stored match cannot be read';
const MAX_EDITS = 500;

/** What the skills routes read and write; the matching itself is SkillsService's. */
@Injectable()
export class SkillsView {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(SkillsService) private readonly worker: SkillsService,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(CLOCK) private readonly now: () => number,
  ) {}

  private get db() {
    return this.handle.db;
  }

  private year() {
    return new Date(this.now()).getFullYear();
  }

  /** The settings, the skills as judged today, and whether the list was made from this resume (the worker's own rule). */
  private current() {
    const s = readSettings(this.handle);
    const key = resumeKeyOf(this.worker.about());
    const current = key !== null && s.resumeKey === key && s.state === 'done' && s.list !== null;
    const skills = effectiveSkills(s.list ?? [], s.edits ?? {}, { window: s.window, year: this.year() });
    return { s, key, current, skills };
  }

  data(): SkillsData {
    const { s, current, skills } = this.current();
    const matches = { none: 0, queued: 0, running: 0, done: 0, failed: 0 };
    for (const r of this.db.select({ state: skillMatches.state, n: count() }).from(skillMatches).groupBy(skillMatches.state).all()) matches[r.state] = r.n;
    // ponytail: the newest queued job's error, not the newest failure: no failure time is stored.
    const last = this.db.select({ error: skillMatches.error }).from(skillMatches).where(isNotNull(skillMatches.error))
      .orderBy(desc(skillMatches.queuedAt), desc(skillMatches.jobId)).limit(1).get();
    return {
      skills,
      settings: { window: s.window, share: s.share, mode: s.mode },
      // A `done` whose list cannot be read is none: the worker makes it again.
      list: { state: s.state === 'done' && !s.list ? 'none' : s.state, error: s.edits ? s.error : BAD_EDITS, current },
      matches,
      lastError: last?.error ?? null,
      paused: this.pipeline.state().aiPaused !== undefined,
    };
  }

  /** All or nothing. */
  put(p: SkillsPatch): SkillsData {
    this.db.transaction(() => {
      const set = {
        ...(p.edits && { editsJson: this.edited(p.edits) }),
        ...(p.window !== undefined && { windowYears: p.window }),
        ...(p.share !== undefined && { share: p.share }),
      };
      if (Object.keys(set).length) putList(this.handle, set);
      if (p.mode) this.worker.setMode(p.mode);
    });
    return this.data();
  }

  /** The stored edits with `patch` applied, as JSON. Throws before anything is written. */
  private edited(patch: NonNullable<SkillsPatch['edits']>): string {
    const s = readSettings(this.handle);
    if (!s.edits) throw new ConflictException(`${BAD_EDITS}, so they were not changed`);
    const next = new Map(Object.entries(s.edits));
    const listed = new Map((s.list ?? []).map((x) => [skillKey(x.name), x.kind]));
    const seen = new Set<string>();
    for (const [name, edit] of patch) {
      // Never empty: the name is trimmed and not blank.
      const key = skillKey(name);
      const refuse = (why: string) => new BadRequestException(`${JSON.stringify(name)} ${why}`);
      if (key === '__proto__') throw refuse('is not a skill name');
      if (seen.has(key)) throw refuse('is in the request twice');
      seen.add(key);
      if (!edit) {
        next.delete(key);
        continue;
      }
      if (edit.lastYear !== undefined && edit.lastYear > this.year()) throw refuse('has a lastYear in the future');
      // A skill that is not in the list exists only through a kind: yours, or the one kept from when it was listed.
      const listKind = listed.get(key);
      const prior = listKind ? undefined : next.get(key);
      const kept = listKind ?? (edit.kind ? undefined : prior?.listKind);
      if (!edit.kind && !prior?.kind && !kept) throw refuse('is not in the list: give it a kind to add it');
      next.set(key, { ...(prior?.kind && { kind: prior.kind }), ...(kept && { listKind: kept }), ...edit, name });
    }
    if (next.size > MAX_EDITS) throw new BadRequestException(`You can keep at most ${MAX_EDITS} skill edits: remove some first`);
    return JSON.stringify(Object.fromEntries(next));
  }

  job(jobId: number): JobSkills {
    const job = this.jobs.detail(jobId); // 404s an unknown job
    const { s, key, current, skills } = this.current();
    const row = this.db.select().from(skillMatches).where(eq(skillMatches.jobId, jobId)).get();
    const reply = StoredMatch.safeParse(storedObject(row?.replyJson)).data;
    // Without a list every option reads as unknown: a confident 0, not a result.
    const result = reply && s.list ? skillScore(reply, skills) : null;
    const noList = s.resumeKey === key && s.state === 'failed' ? 'list failed' : 'list pending';
    const paused = this.pipeline.state().aiPaused !== undefined;
    const reason: SkillsReason | null =
      s.mode !== 'shadow' ? 'off'
      : key === null ? 'no resume'
      : row?.state === 'running' ? 'running'
      : row?.state === 'queued' ? (noList === 'list failed' ? noList : paused ? 'paused' : current ? 'queued' : noList)
      : reply && !s.list ? noList
      : row?.state === 'failed' ? 'failed'
      : row?.state === 'done' ? (!result ? 'failed' : result.score === null ? 'no skills listed' : null)
      : job.scoreDetail ? 'not matched' : 'not scored yet';
    const error = !s.edits ? BAD_EDITS
      : row?.state === 'done' && !reply ? BAD_REPLY
      : (row?.error ?? (reason === 'list failed' || reason === 'list pending' ? s.error : null));
    const line = this.db.select({ b: profile.autoDismissBelow }).from(profile).where(eq(profile.id, 1)).get()!.b; // row 1 always exists (db.ts)
    return {
      reason,
      error,
      attempts: row?.attempts ?? 0,
      source: row?.source ?? null,
      matchedAt: row?.matchedAt?.toISOString() ?? null,
      stale: !!result && (row!.readRunId !== this.worker.newestRead(jobId)?.id || row!.resumeKey !== key),
      result,
      aiSkills: job.scoreDetail?.breakdown?.skills ?? null,
      today: job.score,
      // Without a skills number of its own it would only re-weigh the AI's. detail() always sends the weights, and a real score
      // always gives the job an overall.
      next: job.scoreDetail && (result?.score != null || job.yourScores.skills != null)
        ? newOverall(job.scoreDetail, job.yourScores, job.scoreWeights!, { skills: result?.score ?? null, share: s.share, line, today: job.score! })
        : null,
    };
  }

  /** Match this job now, or again. */
  match(jobId: number): JobSkills {
    this.jobs.job(jobId); // 404 before anything else
    const { s, key } = this.current();
    if (s.mode !== 'shadow') throw new ConflictException('off');
    if (key === null) throw new ConflictException('no resume');
    if (!s.edits) throw new ConflictException(BAD_EDITS); // the worker could not use them, so the job would only sit queued
    if (!readOutput(this.worker.newestRead(jobId))) throw new ConflictException('no finished read');
    this.worker.queue(jobId);
    return this.job(jobId); // the worker starts after this reply is built
  }
}
