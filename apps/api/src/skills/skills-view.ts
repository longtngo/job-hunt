import { BadRequestException, ConflictException, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { copy, effectiveSkills, indexSkills, normText, skillKey, skillScore, StoredMatch, type EffectiveSkill, type JobSkills, type SkillsData, type SkillsPatch, type SkillsReason } from '@jh/shared';
import { desc, eq, gte, ne } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { foldsOf } from '../jobs/duplicates';
import { skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { readOutput } from '../learning/state';
import { PipelineService } from '../pipeline/pipeline.service';
import { storedObject } from '../stored-json';
import { SkillsService } from './skills.service';
import { aboutOf, changedSources, failedNow, hashOf, LIST_FAILED, listDiff, listWanted, madeForList, matchingOn, newestRead, putList, readSettings, resumeKeyOf, type About } from './state';

const BAD_EDITS = 'Your saved skill edits cannot be read';
const BAD_REPLY = 'The stored match cannot be read';
const MAX_EDITS = 500;

/** A list read is running, or one is to be made: with the mode off none is. */
const reading = (s: ReturnType<typeof readSettings>, about: About) => s.state === 'running' || (s.mode === 'on' && listWanted(s, about));

/** By hand: /\.+$/ takes quadratic time on a long run of dots with more after it. */
const undot = (w: string) => {
  let end = w.length;
  while (w[end - 1] === '.') end--;
  return w.slice(0, end);
};
/** A name as its words, each compared as skill names are and without a version or a plural "s": "ASP.NET" is "asp" and ".net". */
// ponytail: whole words only, so it can only hide the note wrongly ("web" is inside "Amazon Web Services") and it misses
// synonyms ("Postgres"); a list of aliases would be the next step.
export const words = (name: string) => normText(name).split(/[^\p{L}\p{N}+#.]+/u).flatMap((w) =>
  skillKey(undot(w)).replace(/(?<=\D{3})\d+(\.\d+)*$/, '').replace(/s$/, '').split(/(?<=.)(?=\.)/)).filter(Boolean);
/** `part` stands in `all`, word for word; a name with no words stands nowhere. */
const holds = (all: string[], part: string[]) => part.length > 0 && all.some((_, i) => part.every((w, j) => all[i + j] === w));

/** What the skills routes read and write; the matching itself is SkillsService's. */
@Injectable()
export class SkillsView implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(SkillsService) private readonly worker: SkillsService,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(CLOCK) private readonly now: () => number,
  ) {}

  onModuleInit(): void {
    this.jobs.onCallsHeld(() => this.worker.held() || this.pipeline.state().aiPaused !== undefined);
  }

  private get db() {
    return this.handle.db;
  }

  private year() {
    return new Date(this.now()).getFullYear();
  }

  /** The settings, the skills as judged today, and whether the list was made from this resume (the worker's own rule). */
  private current() {
    const s = readSettings(this.handle);
    const about = aboutOf(this.handle);
    const key = resumeKeyOf(about);
    const current = key !== null && s.resumeKey === key && s.state === 'done' && s.list !== null;
    const skills = effectiveSkills(s.list ?? [], s.edits ?? {}, { window: s.window, year: this.year() });
    return { s, about, key, current, skills };
  }

  data(): SkillsData {
    const { s, about, current, skills } = this.current();
    const failed = failedNow(s, about);
    const held = this.worker.held();
    const change = this.change(s, skills);
    const made = s.list !== null && (s.resumeHash !== null || s.linkedinHash !== null);
    const matches = { none: 0, queued: 0, running: 0, done: 0, failed: 0 };
    const folds = foldsOf(this.handle); // a folded copy is not a job
    for (const r of this.db.select({ id: skillMatches.jobId, state: skillMatches.state }).from(skillMatches).all()) if (!folds.has(r.id)) matches[r.state]++;
    // ponytail: the newest queuedAt, which is the failure's time only for a row that failed for good.
    // LIST_FAILED is a code (the list's error says why); `ne` leaves out the rows with no error too.
    const last = this.db.select({ error: skillMatches.error }).from(skillMatches).where(ne(skillMatches.error, LIST_FAILED))
      .orderBy(desc(skillMatches.queuedAt), desc(skillMatches.jobId)).limit(1).get();
    return {
      skills,
      settings: { window: s.window, share: s.share, mode: s.mode, autoResume: s.autoResume, autoLinkedin: s.autoLinkedin },
      list: {
        // A failure for other texts is not one to show; a `done` whose list cannot be read is none: the worker makes it again.
        state: s.state === 'done' || (s.state === 'failed' && !failed) ? (s.list ? 'done' : 'none') : s.state,
        error: !s.edits ? BAD_EDITS : failed || (held && s.state !== 'failed') ? s.error : null,
        current,
        madeAt: s.madeAt?.toISOString() ?? null,
        changed: s.list ? changedSources(s, about) : [],
        // What the list was made from; the texts there are when that is not known, or none is left.
        sources: made && resumeKeyOf(about) !== null
          ? { resume: s.resumeHash !== null, linkedin: s.linkedinHash !== null }
          : { resume: hashOf(about.resumeText) !== null, linkedin: hashOf(about.linkedinText) !== null },
        canStop: s.list !== null && reading(s, about),
        held: s.heldWhy,
        change,
      },
      matches,
      lastError: last?.error ?? null,
      paused: held || this.pipeline.state().aiPaused !== undefined,
    };
  }

  /** What the last read changed of what My skills shows; a skill your edit already decides is not news. */
  private change(s: ReturnType<typeof readSettings>, skills: EffectiveSkill[]): SkillsData['list']['change'] {
    if (!s.prev || !s.list) return null;
    const edits = new Map(Object.entries(s.edits ?? {}));
    const diff = listDiff(s.prev.list, s.list, (key) => edits.get(key)?.kind !== undefined || edits.get(key)?.lastYear !== undefined);
    const keys = (list: EffectiveSkill[]) => new Set(list.map((x) => skillKey(x.name)));
    const had = keys(effectiveSkills(s.prev.list, s.edits ?? {}, { window: s.window, year: this.year() })); // yours, before it was read
    const has = keys(skills); // one your edits keep is not gone
    const added = diff.added.filter((name) => !had.has(skillKey(name)));
    const gone = diff.gone.filter((name) => !has.has(skillKey(name)));
    return added.length + gone.length + diff.other ? { added, gone, other: diff.other } : null;
  }

  /** All or nothing. */
  put(p: SkillsPatch): SkillsData {
    this.db.transaction(() => {
      const was = readSettings(this.handle);
      // A switch going on asks for a read again.
      const switchedOn = (p.autoResume && !was.autoResume) || (p.autoLinkedin && !was.autoLinkedin);
      const set = {
        ...(switchedOn && { heldKey: null, heldWhy: null }),
        ...(p.edits && { editsJson: this.edited(p.edits) }),
        ...(p.window !== undefined && { windowYears: p.window }),
        ...(p.share !== undefined && { share: p.share }),
        ...(p.autoResume !== undefined && { autoResume: p.autoResume }),
        ...(p.autoLinkedin !== undefined && { autoLinkedin: p.autoLinkedin }),
      };
      if (Object.keys(set).length) putList(this.handle, set);
      if (p.autoResume || p.autoLinkedin) this.worker.wake(); // a text that changed meanwhile is read now
      if (p.mode) this.worker.setMode(p.mode);
    });
    return this.data();
  }

  /** Read the resume and LinkedIn profile again. */
  read(): SkillsData {
    const { s, key } = this.current();
    if (s.mode !== 'on') throw new ConflictException('off');
    if (key === null) throw new ConflictException('no resume');
    if (!s.edits) throw new ConflictException(BAD_EDITS);
    this.worker.readAgain();
    return this.data(); // the worker starts after this reply is built
  }

  /** Stop the read; the stored list stays. */
  stop(): SkillsData {
    const { s, about } = this.current();
    if (!s.list || !reading(s, about)) throw new ConflictException('There is no read to stop');
    this.worker.stopRead();
    return this.data();
  }

  /** Put the list before the last read back. */
  undo(): SkillsData {
    const { s, about, key } = this.current();
    if (!s.prev) throw new ConflictException('There is nothing to undo');
    if (reading(s, about)) throw new ConflictException('The list is being read: stop that first');
    const { list, madeAt, ...before } = s.prev;
    this.db.transaction(() => {
      putList(this.handle, {
        ...before, listJson: JSON.stringify(list), madeAt: madeAt === null ? null : new Date(madeAt),
        prevJson: null, state: 'done', error: null, heldKey: key, heldWhy: 'undone',
      });
      // Matches made with the undone list read as stale. A stored change always has that list's date.
      this.db.update(skillMatches).set({ resumeKey: null }).where(gte(skillMatches.matchedAt, s.madeAt!)).run();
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
    const { s, about, key, skills } = this.current();
    const row = this.db.select().from(skillMatches).where(eq(skillMatches.jobId, jobId)).get();
    const reply = StoredMatch.safeParse(storedObject(row?.replyJson)).data;
    // Without a list every option reads as unknown: a confident 0, not a result.
    const result = reply && s.list ? skillScore(reply, indexSkills(skills)) : null;
    const noList = failedNow(s, about) && !s.list ? 'list failed' : 'list pending';
    const ready = s.list !== null && !listWanted(s, about); // the worker matches with the stored list
    const held = this.worker.holdError(); // an account error holds every call, whichever row or list met it
    const paused = held !== null || this.pipeline.state().aiPaused !== undefined;
    const rowError = row?.error === LIST_FAILED ? null : (row?.error ?? null); // a code, never shown
    const reason: SkillsReason | null =
      s.mode !== 'on' ? 'off'
      : key === null ? 'no resume'
      : row?.state === 'running' ? 'running'
      : row?.state === 'queued' ? (noList === 'list failed' ? noList : paused ? 'paused' : ready ? 'queued' : noList)
      : !s.list && (reply || row?.error === LIST_FAILED) ? noList
      : row?.state === 'failed' ? 'failed'
      : row?.state === 'done' ? (!result ? 'failed' : result.score === null ? 'no skills listed' : null)
      : job.scoreDetail ? 'not matched' : 'not scored yet';
    const error = !s.edits ? BAD_EDITS
      : row?.state === 'done' && !reply ? BAD_REPLY
      : (rowError ?? (reason === 'list failed' || (reason === 'list pending' && s.state !== 'failed') ? s.error : null));
    // ponytail: one name must hold the other, so an option "Java 17" against a post's "Java 21" (and no plain "Java" anywhere) still
    // counts as no technology; upgrade path: compare the names without their version numbers.
    const terms = [...job.techs, ...skills.filter((x) => x.kind !== 'practice').map((x) => x.name)].map(words);
    const named = (option: string) => {
      const text = words(option);
      return terms.some((t) => holds(text, t) || holds(t, text)); // either name may be the longer one
    };
    return {
      reason,
      error,
      attempts: row?.attempts ?? 0,
      source: row?.source ?? null,
      matchedAt: row?.matchedAt?.toISOString() ?? null,
      stale: !!result && (row!.readRunId !== newestRead(this.handle, jobId)?.id || !madeForList(s, row!)),
      result,
      aiSkills: job.scoreDetail?.breakdown?.skills ?? null,
      waiting: row?.state === 'queued' && matchingOn(s, about) ? (held ?? rowError ?? (paused ? copy.waiting.claudePaused : null)) : null,
      noTechnology: !!result?.items.length && ![...reply!.items, reply!.mainLanguage, reply!.kindOfWork].some((g) => g?.options.some((o) => named(o.skill))),
    };
  }

  /** Match this job now, or again. */
  match(jobId: number): JobSkills {
    this.jobs.job(jobId); // 404 before anything else
    const { s, key } = this.current();
    if (s.mode !== 'on') throw new ConflictException('off');
    if (key === null) throw new ConflictException('no resume');
    if (!s.edits) throw new ConflictException(BAD_EDITS); // the worker could not use them, so the job would only sit queued
    if (!readOutput(newestRead(this.handle, jobId))) throw new ConflictException('no finished read');
    this.worker.queue(jobId);
    return this.job(jobId); // the worker starts after this reply is built
  }
}
