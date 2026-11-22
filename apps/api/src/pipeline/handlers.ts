import { isLinkedinUrl, ParseCall, ParseOutput, Preferences, prompts, ResearchOutput, RoundOutput, RoundPerson, ScoreCall, ScreenOutput, type RunKind } from '@jh/shared';
import { Logger } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { normalizeScore, runTask } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { jobs, rounds, runs } from '../db/schema';
import { newestDone as newestDoneRun, researchSkip, type RunRow } from '../jobs/jobs.service';
import { profileIsEmpty } from '../profile/empty';
import { ReaderError, type PageReader, type ReaderKind } from '../reader/page-reader';
import type { Handler } from './pipeline.service';

type JobRow = typeof jobs.$inferSelect;

const People = z.array(RoundPerson);
type People = z.infer<typeof People>;
const parsePeople = (json: string | null): People | null => {
  try {
    const r = People.safeParse(JSON.parse(json ?? '[]'));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
};
/** Ruling R9: an interviewer page failing with one of these is skipped and named unavailable; any other failure fails the round.
 * linkedin_login too: a logged-out LinkedIn page should not sink the whole round. */
const SKIP_PAGE: ReaderKind[] = ['removed', 'needs_login', 'linkedin_login', 'too_little_text', 'site_blocked'];
const linkedinUrls = (people: People) => people.flatMap((p) => (p.linkedinUrl && isLinkedinUrl(p.linkedinUrl) ? [p.linkedinUrl] : []));

/** True only for runs that will navigate LinkedIn: a URL read with no pasted text, or a round naming a LinkedIn interviewer. */
export function needsLinkedinLane(run: Pick<RunRow, 'kind'>, job: Pick<JobRow, 'url' | 'sourceText'>, peopleJson: string | null): boolean {
  if (run.kind === 'read') return job.sourceText === null && isLinkedinUrl(job.url);
  if (run.kind === 'round') return linkedinUrls(parsePeople(peopleJson) ?? []).length > 0;
  return false;
}

export function handlers(deps: { handle: DbHandle; reader: Pick<PageReader, 'read'>; models: Models }): Record<RunKind, Handler> {
  const { handle, reader, models } = deps;
  const log = new Logger('pipeline');
  const db = () => handle.db;
  const jobRuns = (jobId: number) => db().select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all();
  const job = (id: number) => {
    const j = db().select().from(jobs).where(eq(jobs.id, id)).get();
    if (!j) throw new Error(`Job ${id} not found`);
    return j;
  };
  const doneOutput = (jobId: number, kind: RunKind): unknown => {
    const r = newestDoneRun(jobRuns(jobId), kind);
    return r?.outputJson ? JSON.parse(r.outputJson) : undefined;
  };
  /** A prerequisite's newest done output; the queue claims only once it exists (I4), so absence is a bug, not a wait. */
  const newestDone = <S extends z.ZodType>(jobId: number, kind: RunKind, schema: S): z.infer<S> => {
    const out = doneOutput(jobId, kind);
    if (out === undefined) throw new Error(`No finished ${kind} for job ${jobId}`);
    return schema.parse(out);
  };
  // Interviewer page texts (or the skip kind, R9) per round id, so a pause re-queue or re-run does not reopen pages
  // (design §4 "round"). ponytail: never evicted; one user's rounds are few. Upgrade path: delete on round completion.
  const pages = new Map<number, Map<string, { text: string } | { unavailable: ReaderKind }>>();

  return {
    read: async (run, { signal }) => {
      const j = job(run.jobId);
      const text = j.sourceText ?? (await reader.read(j.url, signal)).text;
      // A closed posting often redirects to the careers listing with HTTP 200: only the parse step can tell, and it fails
      // the read as removed so no research or score is spent on a page that is not a job. Text the user pasted or
      // uploaded is their own fallback and is never refused.
      const res = await runTask(models, 'parse', prompts.parse(text), ParseCall, signal);
      const { isJobPosting, ...output } = res.output;
      if (!isJobPosting && j.sourceText === null) throw new ReaderError('removed', {}, true);
      return { ...res, output };
    },

    // The quick check never blocks the job: an empty profile, or any failure but an abort or a Claude pause, finishes with no verdict and
    // research follows.
    screen: async (run, { signal, profile }) => {
      if (!profile || profileIsEmpty(profile)) return { output: null };
      try {
        const preferences = Preferences.partial().parse(JSON.parse(profile.prefsJson));
        const prompt = prompts.screen(
          { resumeText: profile.resumeText, linkedinText: profile.linkedinText, preferences: { ...preferences, dealbreakers: preferences.dealbreakers ?? [] } as Preferences },
          newestDone(run.jobId, 'read', ParseOutput),
        );
        return await runTask(models, 'screen', prompt, ScreenOutput, signal);
      } catch (e) {
        if (signal.aborted) throw e; // superseded or stopped: the queue must see the abort, not a finished run
        if (AI_PAUSE.includes(classify(e))) throw e; // logged out, out of quota...: the queue pauses Claude, as for any other step
        log.warn(`quick check for job ${run.jobId} failed, research follows: ${e instanceof Error ? e.message : String(e)}`);
        return { output: null };
      }
    },

    research: async (run, { signal }) =>
      runTask(models, 'research', prompts.research(newestDone(run.jobId, 'read', ParseOutput)), ResearchOutput, signal),

    score: async (run, { signal, profile }) => {
      if (!profile) throw new Error('Score run has no profile snapshot');
      const preferences = Preferences.partial().parse(JSON.parse(profile.prefsJson));
      // Nothing to score against: no AI call, and the run finishes with no score (a later profile makes it unscored, so it is re-scorable).
      if (profileIsEmpty(profile)) return { output: null };
      const dealbreakers = preferences.dealbreakers ?? [];
      const prompt = prompts.score(
        { resumeText: profile.resumeText, linkedinText: profile.linkedinText, preferences: { ...preferences, dealbreakers } as Preferences },
        newestDone(run.jobId, 'read', ParseOutput),
        // A research the quick check skipped is none, even when an older read's research exists.
        researchSkip(jobRuns(run.jobId)) ? null : newestDone(run.jobId, 'research', ResearchOutput),
      );
      const res = await runTask(models, 'score', prompt, ScoreCall, signal);
      return { ...res, output: normalizeScore(res.output, dealbreakers) };
    },

    round: async (run, { signal }) => {
      const r = run.roundId === null ? undefined : db().select().from(rounds).where(eq(rounds.id, run.roundId)).get();
      if (!r) throw new Error(`Round ${run.roundId} not found`);
      const people = parsePeople(r.peopleJson);
      if (!people) throw new Error(`Round ${r.id} has unreadable interviewer data`);
      const cache = pages.get(r.id) ?? new Map<string, { text: string } | { unavailable: ReaderKind }>();
      pages.set(r.id, cache);
      // One at a time through the reader, so each LinkedIn page waits its own lane gap and abort check (I8).
      for (const url of linkedinUrls(people)) {
        // A LinkedIn login wall is not remembered: the user may have logged in since, so a re-run tries that page again.
        const hit = cache.get(url);
        if (hit && !('unavailable' in hit && hit.unavailable === 'linkedin_login')) continue;
        try {
          cache.set(url, { text: (await reader.read(url, signal)).text });
        } catch (e) {
          if (!(e instanceof ReaderError && SKIP_PAGE.includes(e.kind))) throw e;
          cache.set(url, { unavailable: e.kind });
        }
      }
      const j = job(run.jobId);
      const post = ParseOutput.safeParse(doneOutput(j.id, 'read')); // a round may come before any read finished
      const host = new URL(j.url).hostname;
      const texts = people.map((p) => {
        const page = p.linkedinUrl ? cache.get(p.linkedinUrl) : undefined;
        const who = `${p.name}${p.role ? ` (${p.role})` : ''}`;
        if (page && 'unavailable' in page) return `${who}: page unavailable (${page.unavailable})`;
        return `${who}\n${page?.text ?? '(no LinkedIn page)'}`;
      });
      return runTask(
        models,
        'round',
        prompts.round(
          { companyName: post.data?.companyName ?? host, positionTitle: post.data?.positionTitle ?? 'the role' },
          { n: r.n, kind: r.kind },
          texts,
        ),
        RoundOutput,
        signal,
      );
    },
  };
}
