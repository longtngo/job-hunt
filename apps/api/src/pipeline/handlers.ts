import {
  addDays, bareName, classifyPost, localDay, ClientCall, companyKey, isLinkedinUrl, ParseCall, ParseOutput, PayCall, postLine, Preferences, prompts, rejectName, ResearchCall,
  capLearned, listedHomeCity, MatchVerdict, type Look, normalizeAdjustments, payNote, PostsCall, siteName, RoundOutput, RoundPerson, ScoreCall, Summaries, ScoreLearnedCall, ScreenOutput, type Client, type ScoreOutput, type Fact, type MatchExample, type RunKind,
} from '@jh/shared';
import { Logger } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { normalizeScore, runTask } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { jobs, profile as profileTable, rounds, runs } from '../db/schema';
import { matchExamples } from '../jobs/duplicates';
import { refusedKeys, type StoredPost } from '../jobs/job-posts';
import { bareUrls, clip, companyRecord, isOwnResearch, lookAlikes, matchOutput, newestDone as newestDoneRun, pickClient, push, refreshSearches, researchOf, researchSkip, roleCompanyKey, shownResearch, sinceRead, type RunRow } from '../jobs/jobs.service';
import { activePrefs, forgetScoreInputs, learnedBias, noteScoreInputs, out, scorePrefs } from '../learning/state';
import { profileIsEmpty } from '../profile/empty';
import { ReaderError, type PageReader, type ReaderKind } from '../reader/page-reader';
import { savePage } from '../skills/state';
import type { Lookup } from '../search/liveness';
import type { Handler, MatchProgress } from './pipeline.service';
import { BOARD_SURE, employerBoard, JUDGE_TEXT, knownBoards, MAX_BOARDS, onBoard, pickFromBoard, type BoardPost, type BoardReader } from './boards';
import { asParse, isEmployerUrl, JUDGE_MS, keepCandidates, POST_MIN, postsCompany } from './posts';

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

/** Why a run found no employer when no search ran (the post's name was a placeholder). */
const NO_NAME = 'The post does not name a company that can be researched.';
/** The score's error for a research output it cannot use: not JSON, or JSON of the wrong shape. */
const UNREADABLE = 'Research data unreadable. Re-run research.';

/** Every key null: the research ran and found nothing to say (null itself marks research from before insights). */
const NO_SUMMARIES = Summaries.parse({});
/** Copy-judge calls in flight at once, per match run. */
export const JUDGE_PAR = 3;
/** What the match handler returns: every look with its verdict (null: the call failed), and the ids that have one. */
export type MatchPass = { looks: Look[]; checked: number[]; capped?: true };
/** A judge's confidence is a whole 0-100; anything else is dropped, never clamped. */
const validConfidence = (raw: number | undefined) => (raw !== undefined && Number.isInteger(raw) && raw >= 0 && raw <= 100 ? raw : undefined);

export function handlers(deps: { handle: DbHandle; reader: Pick<PageReader, 'read'>; models: Models; now: () => number; lookup?: Lookup; progress?: MatchProgress; boards?: BoardReader }): Record<RunKind, Handler> {
  const { handle, reader, models, now, lookup, progress, boards } = deps;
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
    const o = doneOutput(jobId, kind);
    if (o === undefined) throw new Error(`No finished ${kind} for job ${jobId}`);
    return schema.parse(o);
  };
  /** The score's research (I5, I10): none when skipped or no employer was found; else the facts shown for the job, with vsPost only when
   * that research is the job's own since its newest read. An old-shape output ({facts}) is the job's own research. */
  const scoreResearch = (jobId: number): { facts: Fact[]; ownPost: boolean } | { none: 'skipped' | 'unknown' } => {
    const rs = jobRuns(jobId);
    if (researchSkip(rs)) return { none: 'skipped' };
    const r = newestDoneRun(rs, 'research');
    if (!r?.outputJson) throw new Error(`No finished research for job ${jobId}`);
    // Not JSON (out gives null) or JSON of the wrong shape: one plain message, never the parser's text.
    const o = researchOf(r);
    if (!o) throw new Error(UNREADABLE);
    if (o.client === null) return { none: 'unknown' };
    const shown = shownResearch(handle, rs);
    if (!shown) throw new Error(`No research record for job ${jobId}`);
    const facts = researchOf(shown)?.facts; // the record query checked JSON and a facts array, not each fact
    if (!facts) throw new Error(UNREADABLE);
    return { facts, ownPost: isOwnResearch(shown, jobId, rs) };
  };
  // Interviewer page texts (or the skip kind, R9) per round id, so a pause re-queue or re-run does not reopen pages
  // (design §4 "round"). ponytail: never evicted; one user's rounds are few. Upgrade path: delete on round completion.
  const pages = new Map<number, Map<string, { text: string } | { unavailable: ReaderKind }>>();

  return {
    // The other posts of this opening. The employer's own job board first, when the app has a link to it: a post found there ends the run, with no
    // web search. Else one web search, then the copy judge on each link, one at a time; a link it gives to the employer's board has that board
    // read too, since the search cannot open every board's pages. No whole-run deadline: each call has its own. A judge failure is counted and
    // the rest are still judged; an abort or a Claude pause is rethrown.
    posts: async (run, { signal }) => {
      const startedAt = now();
      const me = job(run.jobId);
      const post = newestDone(run.jobId, 'read', ParseOutput);
      const rs = jobRuns(run.jobId);
      const company = postsCompany(researchOf(sinceRead(rs, 'research'))?.client, post);
      const candidates: { url: string; verdict: MatchVerdict['verdict'] | 'failed' | 'dropped'; confidence?: number; reason?: string }[] = [];
      const posts: StoredPost[] = [];
      let failedJudges = 0;
      let costUsd: number | null = null;
      let model: string | undefined;
      const paid = (c: number | null) => { if (c !== null) costUsd = (costUsd ?? 0) + c; };
      if (!company) return { output: { posts, candidates, failedJudges, costUsd } };
      const fold = (t: string) => t.trim().toLowerCase();
      const keep = (c: { url: string; urlKey: string; title: string | null }, confidence: number, employer = isEmployerUrl(c.url, company)) => {
        const title = c.title?.trim() ?? '';
        posts.push({ url: c.url, urlKey: c.urlKey, site: siteName(c.url), title: title && fold(title) !== fold(post.positionTitle) ? title : null, employer, confidence });
      };
      /** The judge's confidence that `c` is the same opening, or null when it is not, or not sure enough to keep. */
      const judge = async (c: PostsCall['posts'][number]): Promise<number | null> => {
        try {
          const res = await runTask(models, 'match', prompts.match(post, asParse(c, company), []), MatchVerdict, signal, JUDGE_MS);
          paid(res.costUsd);
          model ??= res.model;
          const confidence = validConfidence(res.output.confidence);
          candidates.push({ url: c.url, verdict: res.output.verdict, ...(confidence !== undefined && { confidence }), reason: res.output.reason });
          return res.output.verdict !== 'same' || confidence === undefined || confidence < POST_MIN ? null : confidence;
        } catch (e) {
          if (signal.aborted || AI_PAUSE.includes(classify(e))) throw e;
          failedJudges++;
          candidates.push({ url: c.url, verdict: 'failed' });
          const { origin, pathname } = new URL(c.url); // a query or fragment can carry a token
          log.warn({ event: 'posts-judge-failed', jobId: run.jobId, url: origin + pathname, error: e instanceof Error ? e.message : String(e) });
          return null;
        }
      };

      const lists = new Map<string, BoardPost[]>();
      const tried = new Set<string>();
      const settled = new Set<BoardPost>(); // what a board's pass decided
      let from: string | null = null; // the board whose post was kept
      const mine = employerBoard(me.url, company); // the job is on this board itself: every other post there is another opening
      /** One post at most from the boards: a company does not list one opening twice. `named`: the links the web search gave. */
      const fromBoards = async (names: string[], named: { url: string; urlKey: string }[] = []) => {
        for (const board of boards ? names : []) {
          if (posts.length || tried.size >= MAX_BOARDS) return;
          if (board === mine || tried.has(board)) continue;
          tried.add(board);
          const list = await boards!(board, signal);
          if (!list || onBoard(list, me.urlKey)) continue;
          lists.set(board, list);
          const ids = new Set(named.flatMap((n) => onBoard(list, n.urlKey)?.id.toLowerCase() ?? []));
          const { sure, ask } = pickFromBoard(post, list, ids);
          const refused = refusedKeys(db(), me.id);
          // The board's links are checked as the search's are: data from the web.
          const { kept } = await keepCandidates(me, (sure ? [sure] : ask).map((p) => ({ url: p.url, site: null, title: p.title, location: p.places.join('; ') || null, workMode: null, salary: null, technologies: null, description: p.text.slice(0, JUDGE_TEXT) })), lookup, signal);
          signal.throwIfAborted();
          const open = kept.filter((c) => !refused.has(c.urlKey));
          for (const c of open) settled.add(onBoard(list, c.urlKey)!);
          if (sure) {
            if (!open[0]) continue;
            candidates.push({ url: open[0].url, verdict: 'same', confidence: BOARD_SURE, reason: "On the employer's own job board, with the same title or number, place and work" });
            keep(open[0], BOARD_SURE, true);
            from = board;
            continue;
          }
          const said: { c: (typeof open)[number]; confidence: number }[] = [];
          for (const c of open) { const confidence = await judge(c); if (confidence !== null) said.push({ c, confidence }); }
          said.sort((a, b) => b.confidence - a.confidence);
          // Two that fit equally well: neither is known to be this one.
          if (!said[0] || said[0].confidence === said[1]?.confidence) continue;
          keep(said[0].c, said[0].confidence, true);
          from = board;
        }
      };

      const key = roleCompanyKey(post, rs, me.clientOverride);
      if (boards && key) await fromBoards(knownBoards(db(), key, company, jobRuns));
      const searched = !posts.length;
      if (searched) {
        // A job added by hand has no link, so no host.
        const host = URL.canParse(me.url) ? new URL(me.url).hostname : null;
        const found = await runTask(models, 'posts', prompts.posts({ company, title: post.positionTitle, location: post.location, host, description: post.description }), PostsCall, signal);
        paid(found.costUsd);
        model = found.model;
        const { kept, dropped } = await keepCandidates(me, found.output.posts, lookup, signal);
        signal.throwIfAborted(); // an abort leaves every link unchecked: not a search that found nothing
        candidates.push(...dropped.map((d) => ({ url: d.url, verdict: 'dropped' as const, reason: d.why })));
        await fromBoards(kept.flatMap((c) => employerBoard(c.url, company) ?? []), kept);
        for (const c of kept) {
          if (posts.some((p) => p.urlKey === c.urlKey)) continue;
          const board = employerBoard(c.url, company);
          const listed = board && onBoard(lists.get(board) ?? [], c.urlKey);
          if (listed && settled.has(listed)) continue;
          if (board && board === from) { candidates.push({ url: c.url, verdict: 'dropped', reason: 'same-board' }); continue; }
          const confidence = await judge(c);
          if (confidence !== null) keep(c, confidence);
        }
      }
      log.log({ event: 'posts', runId: run.id, jobId: run.jobId, candidates: candidates.length, kept: posts.length, failedJudges, costUsd, ms: now() - startedAt, boards: [...tried], searched });
      if (!posts.length && failedJudges) throw new Error(`No post kept; ${failedJudges} judge calls failed`);
      return { output: { posts, candidates, failedJudges, costUsd }, model };
    },
    read: async (run, { signal }) => {
      const j = job(run.jobId);
      // No page of a job link is read from a private address (LinkedIn pages ignore it); pasted text is not read at all.
      const text = j.sourceText ?? (await reader.read(j.url, signal, { publicOnly: true })).text;
      try { savePage(handle, run.jobId, run.id, text); } catch (e) { log.warn(`skills page save for job ${run.jobId} failed: ${String(e)}`); } // the skill match never fails a read
      // A closed posting often redirects to the careers listing with HTTP 200: only the parse step can tell, and it fails
      // the read as removed so no research or score is spent on a page that is not a job. Text the user pasted or
      // uploaded is their own fallback and is never refused.
      const res = await runTask(models, 'parse', prompts.parse(text), ParseCall, signal);
      const { isJobPosting, ...output } = res.output;
      if (!isJobPosting && j.sourceText === null) throw new ReaderError('removed', {}, true);
      // Beside ParseOutput, not in it: a later prompt parses the output with that schema, so the line never reaches one.
      const aiLine = postLine(text);
      if (aiLine) log.log({ event: 'post-line', jobId: run.jobId, kind: aiLine.kind });
      // The post may be closed already: the queue then moves the job on instead of checking it. Pasted text says nothing about the page.
      const v = j.sourceText === null ? classifyPost(j.url, output.positionTitle, text) : null;
      return { ...res, output: { ...output, aiLine }, ...(v?.result === 'closed' && { closed: v.reason }) };
    },

    // The copy judge: every look-alike in one pass, JUDGE_PAR calls at a time, reusing the verdicts of this read's last finished match.
    // Like the quick check it never blocks the job: a failed call leaves its look with no verdict and the rest are judged, but an abort
    // or a Claude pause stops every call and is rethrown once all have settled.
    match: async (run, { signal }) => {
      const startedAt = now();
      const me = job(run.jobId);
      const post = newestDone(run.jobId, 'read', ParseOutput);
      const byJob = new Map<number, RunRow[]>(); // one read of every run, not one query per same-company job
      for (const r of db().select().from(runs).orderBy(asc(runs.id)).all()) push(byJob, r.jobId, r);
      const rs = byJob.get(run.jobId) ?? [];
      const { looks, capped } = lookAlikes(db(), me, post, rs, (id) => byJob.get(id) ?? [], log);
      // A post verdict is not the judge's, on either side: the known post keeps its own, and a removed one is judged.
      const prev = matchOutput(sinceRead(rs, 'match'))?.looks ?? [];
      let reused = 0;
      for (const l of looks) {
        const p = l.via !== 'post' && prev.find((x) => x.id === l.id && x.via !== 'post' && x.verdict !== null);
        if (!p) continue;
        reused++;
        Object.assign(l, { verdict: p.verdict, reason: p.reason, ...(p.confidence !== undefined && { confidence: p.confidence }) });
      }
      const queue = looks.filter((l) => l.verdict === null);
      // A look's parse is for the prompt only: progress and the output never carry it.
      const strip = (): Look[] => looks.map(({ post: _post, ...l }) => l);
      log.log({ event: 'match-start', jobId: run.jobId, runId: run.id, ids: looks.map((l) => l.id), toJudge: queue.length, reused, capped });
      // A link research already found as another post of a job is answered with no AI call.
      const kp = looks.find((l) => l.via === 'post');
      if (kp) log.log({ event: 'known-post', jobId: run.jobId, runId: run.id, owner: kp.id, confidence: kp.confidence, ms: now() - startedAt });
      let examples: MatchExample[] = [];
      try { examples = matchExamples(db(), post.companyName); } catch (e) { log.warn({ event: 'match-examples-failed', jobId: run.jobId, error: String(e) }); } // no examples beats no judgement
      progress?.set(run.id, signal, strip());
      const stop = new AbortController();
      const sig = AbortSignal.any([signal, stop.signal]);
      let halt: unknown;
      let inFlight = 0;
      let model: string | undefined; // none when no call succeeded: a null `model` key would end probe mode
      const worker = async () => { // never rejects, so Promise.all waits for every sibling
        for (let l = queue.shift(); l && !sig.aborted; l = queue.shift()) {
          const t0 = now();
          inFlight++;
          try {
            const res = await runTask(models, 'match', prompts.match(post, l.post!, examples), MatchVerdict, sig);
            model = res.model;
            const raw = res.output.confidence;
            const confidence = validConfidence(raw);
            Object.assign(l, { verdict: res.output.verdict, reason: res.output.reason, ...(confidence !== undefined && { confidence }) });
            log.log({ event: 'match-verdict', jobId: run.jobId, runId: run.id, otherId: l.id, verdict: l.verdict, reason: l.reason, confidence, ...(confidence === undefined && raw !== undefined && { droppedConfidence: raw }), ms: now() - t0 });
            progress?.update(run.id, signal, strip());
          } catch (e) {
            if (sig.aborted || AI_PAUSE.includes(classify(e))) {
              if (halt === undefined) {
                halt = e;
                log.warn({ event: 'match-aborted', jobId: run.jobId, runId: run.id, cause: classify(e), inFlight: inFlight - 1, ms: now() - startedAt });
                stop.abort(e);
              }
              return;
            }
            log.warn({ event: 'match-failed', jobId: run.jobId, runId: run.id, otherId: l.id, error: e instanceof Error ? e.message : String(e), ms: now() - t0 });
          } finally {
            inFlight--;
          }
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(JUDGE_PAR, queue.length) }, worker));
      } finally {
        progress?.drop(run.id, signal);
      }
      signal.throwIfAborted(); // a superseded run rethrows the abort, never a sibling's rejection
      if (halt !== undefined) throw halt;
      const checked = looks.filter((l) => l.verdict !== null).map((l) => l.id);
      return { output: { looks: strip(), checked, ...(capped && { capped: true as const }) } satisfies MatchPass, ...(model && { model }) };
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

    // Design §4: settle on the employer (pickClient, else a web search), check the name, then reuse its company record for 30 days unless
    // this is a refresh of that same company. A run with no AI call returns no model, so it never ends probe mode (I4); a run that reaches
    // a client always makes the pay call after the company step, so the model-less returns are the no-client and placeholder ones and a reused
    // company record whose pay call failed with a non-pause error and which made no client search.
    research: async (run, { signal }) => {
      const post = newestDone(run.jobId, 'read', ParseOutput);
      const prev = researchOf(sinceRead(jobRuns(run.jobId), 'research'));
      let client: Client | null = pickClient(job(run.jobId), post, prev);
      // A parse with no chain names its poster only through the search: a refresh of a client searched before `poster` was kept searches
      // once more for the poster alone. The client stays as kept whatever that search answers.
      const relearn = run.intent === 'refresh' && !post.postedBy && client?.how === 'search' && client.poster === undefined;
      let s: { output: ClientCall; model: string } | undefined;
      if (!client || relearn) {
        const res = await runTask(models, 'client', prompts.client(post), ClientCall, signal);
        // The model is asked for bare names but adds descriptions ("Trase Systems (an incubated portfolio company of …)"): cut them before
        // keying or comparing, or the name keys differently per answer and a description naming the poster rejects the client.
        const o = res.output;
        s = { ...res, output: { ...o, client: o.client && bareName(o.client), how: clip(o.how), evidence: bareUrls(o.evidence) } };
        const poster = s.output.poster && !s.output.direct ? bareName(s.output.poster) : null;
        if (client) {
          // A poster that is the kept client by name is no poster: it would read "posted by" the client.
          client = { ...client, poster: poster && !rejectName(client.name, [poster], false) ? poster : null };
        } else {
          const { client: name, confidence, how, evidence } = s.output;
          if (name === null || confidence === 'low') return { output: { client: null, why: how }, model: s.model };
          client = { name, how: 'search', sure: confidence, why: how, evidence, poster };
        }
      }
      // The poster the search names is a poster only when the employer did not post the job itself (the kept client was checked when found).
      const posters = [...(post.postedBy ?? []).map((p) => p.name), ...(s?.output.poster && !s.output.direct && !relearn ? [s.output.poster] : [])];
      // bareName: a typed name keeps its tail, but "Confidential (Fintech)" is still a placeholder, as the role key reads it.
      if (rejectName(bareName(client.name), posters, client.how === 'user')) return { output: { client: null, why: s?.output.how ?? NO_NAME }, model: s?.model };
      const k = companyKey(client.name);
      const rec = companyRecord(handle, k);
      // The company step: a fresh record is reused, else one research call. A failure here fails the run and no pay call starts (I12).
      const reuse = !refreshSearches(k, prev, researchOf(newestDoneRun(jobRuns(run.jobId), 'research')), rec, now(), run.intent === 'refresh');
      const f = reuse ? undefined : await runTask(models, 'research', prompts.research(client.name, post), ResearchCall, signal);
      // This job's outside pay for its title, after the company step (one model call at a time per run). Any failure but an abort or a
      // Claude pause leaves the run done with the reason in `payError`.
      let payRes: { output: PayCall; model: string } | undefined;
      const today = localDay(new Date(now()));
      let payError: string | undefined;
      try {
        payRes = await runTask(models, 'pay', prompts.pay(client.name, post.positionTitle, today), PayCall, signal);
      } catch (e) {
        if (signal.aborted || AI_PAUSE.includes(classify(e))) throw e;
        log.warn(`pay lookup for job ${run.jobId} run ${run.id} (${run.kind}) failed, the run keeps its company facts: ${e instanceof Error ? e.message : String(e)}`);
        payError = classify(e);
      }
      // I9: a figure's date is when its page says it was last updated, never the run's own day; the model stamps "today" anyway. A date on or
      // after the day before the run (a year or month that holds that day too) cannot be told from such a stamp, so it is dropped.
      const lastDated = addDays(today, -1);
      const output = {
        client, companyKey: k,
        // a call whose summaries came back null stores all-null ones: `summaries === null` stays the pre-insights marker only.
        ...(f && { facts: f.output.facts, summaries: f.output.summaries ?? NO_SUMMARIES }),
        pay: payRes?.output.pay.map((p) => ({ ...p, asOf: p.asOf !== null && p.asOf >= lastDated.slice(0, p.asOf.length) ? null : p.asOf })) ?? null, paySummary: payRes?.output.summary ?? null, payTitle: post.positionTitle,
        ...(payError && { payError }),
      };
      return { output, model: f?.model ?? payRes?.model ?? s?.model };
    },

    score: async (run, { signal, profile }) => {
      if (!profile) throw new Error('Score run has no profile snapshot');
      const preferences = Preferences.partial().parse(JSON.parse(profile.prefsJson));
      // Nothing to score against: no AI call, and the run finishes with no score (a later profile makes it unscored, so it is re-scorable).
      if (profileIsEmpty(profile)) return { output: null };
      const dealbreakers = preferences.dealbreakers ?? [];
      // Read once, here: what the prompt sends is what the output records, whatever changes during the call (I15).
      const learned = scorePrefs(handle, run.jobId);
      // A request made while this runs replaces it when these change under it (JobsService.run).
      noteScoreInputs(handle, run.id, learned);
      try {
      const parsed = newestDone(run.jobId, 'read', ParseOutput);
      const rules = learned?.rules ?? [];
      // Rules alone take the plain path: a preferences list, bias and `learned` output exist only when preferences were sent.
      const withPrefs = learned && learned.prefs.length > 0 ? learned : null;
      const bias = withPrefs ? learnedBias(handle) : {};
      const origins = new Map(activePrefs(handle).map((p) => [p.id, p.origin]));
      const homeCity = listedHomeCity(db().select({ c: profileTable.homeCity }).from(profileTable).where(eq(profileTable.id, 1)).get()?.c);
      const prompt = prompts.score(
        { resumeText: profile.resumeText, linkedinText: profile.linkedinText, preferences: { ...preferences, dealbreakers } as Preferences },
        parsed,
        // A research the quick check skipped is none, even when an older read's research exists.
        scoreResearch(run.jobId),
        withPrefs?.prefs.map((p) => ({ ...p, origin: origins.get(p.id) })),
        payNote(parsed.salary, homeCity),
        bias,
        rules,
      );
      // After normalizing: a rule hit is logged; a learnedHit that is malformed, or names no sent rule id (rule text instead), is warned (only when rules were sent).
      const note = (raw: string[] | null, o: ScoreOutput) => {
        if (rules.length && (raw === null || (raw.length > 0 && !o.learnedHits))) log.warn({ event: 'learned-hit-malformed', runId: run.id, jobId: run.jobId });
        for (const h of o.learnedHits ?? []) log.log({ event: 'learned-rule-hit', runId: run.id, jobId: run.jobId, ruleId: h.id });
      };
      if (!withPrefs) {
        const res = await runTask(models, 'score', prompt, ScoreCall, signal);
        const scored = normalizeScore(res.output, dealbreakers, rules);
        note(res.output.learnedHit, scored);
        return { ...res, output: { ...scored, homeCity } };
      }
      const res = await runTask(models, 'score', prompt, ScoreLearnedCall, signal);
      const { adjustments, ...rest } = res.output;
      const scored = normalizeScore(rest, dealbreakers, rules);
      note(rest.learnedHit, scored);
      const sent = withPrefs.prefs.map((p) => p.id);
      const asked = normalizeAdjustments(adjustments, sent, scored.breakdown);
      const capped = capLearned(scored, asked, bias, (id) => origins.get(id) === 'learned');
      // The stored output keeps only what was kept: this is the one trace that the cap cut or dropped what the model asked for.
      if (JSON.stringify(capped.adjustments) !== JSON.stringify(asked)) log.log({ event: 'learned-capped', runId: run.id, jobId: run.jobId, asked: asked.length, kept: capped.adjustments.length });
      return { ...res, output: { ...capped.scored, learned: { sent, runId: withPrefs.runId, adjustments: capped.adjustments }, homeCity } };
      } finally {
        forgetScoreInputs(handle, run.id);
      }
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
      // The employer when it is known (typed, named by the post, a direct post, or found by search), not the poster.
      const employer = post.success ? pickClient(j, post.data, researchOf(sinceRead(jobRuns(j.id), 'research')))?.name : undefined;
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
          { companyName: employer ?? post.data?.companyName ?? (j.url ? new URL(j.url).hostname : ''), positionTitle: post.data?.positionTitle ?? 'the role' },
          { n: r.n, kind: r.kind },
          texts,
        ),
        RoundOutput,
        signal,
      );
    },
  };
}
