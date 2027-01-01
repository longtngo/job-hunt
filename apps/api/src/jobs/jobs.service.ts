import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { STATUSES,
  addDays, BREAKDOWN_KEYS, chipHits, MatchOutput, PIPELINE_STEPS, roleKey, scoreStale, staleOkKey, statusLabel, autoDismissAfterRefreshNote, bareName, leadingUrl, autoDismissNote, companyKey, isOldResearch, isSystemStatus, localDay, rejectName, researchExpiresAt, belowLine, copy, shortSalary, postedBand, errorMessage, clearsLine, canMove, urlKey, overall, hasRatings, foldRatings, foldNotes, agreement, learnedLine, scoreWeightsFromProfile, postLine, StoredPostLine, type PostLine,
  LOOK_CAP, skillKey, type Look, type Client, type CompanyInfo, type CompanyView, type HistoryItem, type RejectedEntry, type DuplicateEntry, type SignalKind, type CreateJobsResult, type FoldedLink, type OtherPost, siteName, type CreateManualResult, type ManualJobInput, type ErrorKind, type JobDetail, type JobRef, type LearnedLine, type JobSummary, type JobsData, type Outcome, ParseOutput,
  type PipelineKind, ResearchOutput, type RunKind, type RunRow as RunDto, type ScoreOutput, type ScreenOutput, type Status, type ScoreKey, type RatingRow, type YourScores, type YourScoresPatch, type BreakdownKey,
  APPLY_OPEN_STATES, protectedApplying, SNOOZE_WAKE_NOTE, type ApplyRecord, type ApplyState,
  endedBy, type Ending,
  isLinkedinUrl, type ClosedEntry, type ClosedReason, type JobCheck,
} from '@jh/shared';
import { z } from 'zod';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extractText } from 'unpdf';
import type { DbHandle } from '../db/db';
import { closedJobIds, isListed, parseCheck, parseReason, unansweredClosing } from './closed';
import { clearAnswerRemoved, knownPost, linkedElsewhere, markAnswerRemoved, otherPostsOf, sureKnownPost, writePostRemoved } from './job-posts';
import { aiSame, answeredPairs, copyOfOutput, isSame, listedDup, lookOf, matchOf, movedCopy, moveOf, settle, settleRows, unchecked, closedGroups, waitingCopies, waitsForAnswer, writeDupAnswer, copiesOf, dismissedOn, foldsIn, foldsOf, foldsThrough, rootOf, rowsKey, RATED_KINDS, type Fold, type Move } from './duplicates';
import { applyRuns, chatMessages, duplicateAnswers, jobs, jobPosts, learnedPrefs, learnRuns, profile, ratingEvents, resumeDrafts, resumes, rounds, runs, searchHits, sentForms, skillMatches, statusEvents, type RunJson } from '../db/schema';
import { storedRun } from '../stored-json';
import { activePrefs, CHUNK, dismissals, learnedOf, lessonCount, out, researchOutput, ratingRows, readOutput, ruleMin, ruleStates, ruleIsOff, scoreOutput, screenOutput, scoreInputsChanged, storedPairs, useLearned, commentJobs } from '../learning/state';
import { isEmployerUrl, postsOwed } from '../pipeline/posts'; // it imports this module back: function bodies only
import { DB } from '../db/tokens';
import { toRound } from '../rounds/to-round';
import { MatchNumbers } from '../skills/match-numbers';
import { profileIsEmpty } from '../profile/empty';
import { PREREQ } from '../pipeline/prereq';
import { queueMatch } from '../skills/state';
import { ENQUEUER, type Enqueuer } from './enqueuer';
import { recordSent, sentEvents } from '../resumes/sent';
import { openForms, sentFormsOf } from './sent-forms';
import { APPLIED_RUN_STATES, APPLIED_STATUSES, appliedAt, appliedOf, type Applied, type ApplySignal } from './applied';

export const CLOCK = Symbol('CLOCK');
export type RunRow = typeof runs.$inferSelect;
type JobRow = typeof jobs.$inferSelect;
type StatusEventRow = typeof statusEvents.$inferSelect;
/** A move to Done the user made: the app's own three (an auto-dismiss, a moved copy, a closed post) say so on the event. */
const isUsersDone = (e: StatusEventRow) => e.toStatus === 'done' && e.dismissScore === null && e.dupRun === null && e.closedJson === null;
/** `id` is the one look `settle` still asks about. */
const onlyAsked = (s: { asked: Look[] }, id: number | null) => s.asked.length === 1 && s.asked[0].id === id;
/** A look known only by the flag or a dismissed id, with no verdict stored: asked, as the same title is. */
const titleLook = (id: number): Look => ({ id, exact: true, via: 'title', verdict: null });
/** The user's "Same" on a waiting copy (`sameCopy`): the note is the app's word for it, not a reason of theirs. */
const isSameCopy = (e: StatusEventRow) => isUsersDone(e) && (e.linkId != null || (e.fromStatus === 'initialized' && e.note === 'duplicate'));
/** Finished by the user's Same: `last` is the job's newest event. */
const finishedSame = (j: JobRow, last: StatusEventRow | null | undefined) => j.status === 'done' && !!last && isSameCopy(last);
/** `JobDetail.doneMove`: none on a "Same" answer, which takes no reason. */
const doneMove = (e: StatusEventRow | undefined): Pick<JobDetail, 'doneMove'> =>
  e && isUsersDone(e) && !isSameCopy(e) ? { doneMove: { eventId: e.id, note: e.note } } : {};
/** A Done job's `ended`, or nothing for one the app moved and the user has said nothing about. */
const endedOf = (outcome: Outcome | null, e: StatusEventRow | null): Pick<JobSummary, 'ended' | 'sameCopy'> =>
  outcome !== 'Abandoned' || e?.ending || (e && isUsersDone(e)) ? { ended: endedBy(outcome, e?.ending), ...(outcome === 'Abandoned' && e && !e.ending && isSameCopy(e) && { sameCopy: true as const }) } : {};
/** A moved copy per job id, with its match run's output and whether it still waits for its answer. */
type Moves = Map<number, Move & { flag: number | null; dismissed: number[]; /** Still waiting for its answer (`waitsForAnswer`). */ listed: boolean; match: MatchOutput | null }>;

/** How long after a move or an answer its Undo is still taken. */
export const UNDO_WINDOW = 10 * 60_000;
/** The same for the agent's confirmed send (the Submitted card's Undo), and for a move-back Undo from a page too old to name its event. */
const SHORT_UNDO = 60_000;
/** What `unfold` writes in its event's undo_json: what its Undo puts back, and what it left, so a change of the user's since refuses it. */
const UnfoldRecord = z.object({ unfold: z.object({
  outcome: z.string(), at: z.number(), of: z.number(), notDuplicates: z.array(z.number()).nullable(), notDuplicateOf: z.number().nullable(),
  dismissed: z.array(z.number()), posts: z.array(z.number()), answer: z.number().nullable(), lastAnswer: z.number(), client: z.string().nullable(), text: z.string().nullable(),
  checkAt: z.number().nullable(), checkJson: z.string().nullable(),
  followUpOn: z.string().nullable(), followUpReason: z.string().nullable(), noAdjust: z.boolean(),
}) });
/** The one done -> initialized event with an undo record: no user move goes to `initialized`, and an answer's own event has none. */
export const isUnfold = (e: Pick<StatusEventRow, 'fromStatus' | 'toStatus' | 'undoJson'>) => e.fromStatus === 'done' && e.toStatus === 'initialized' && e.undoJson !== null;
/** The 400 for any hand move of a copy the AI moved to Done back to To decide. */
const MOVED_COPY_REFUSAL = 'A moved copy is answered with Same job or Different job, not moved back.';
const NOT_LISTED = 'That job is no longer in Filtered.';
const SNOOZE_MAX = 366 * 86_400_000;
const SnoozeIso = z.iso.datetime({ offset: true }); // an explicit offset; also rejects date-only and rolled-over days (2027-02-30)
/** Round outcomes that close a round; a null or Pending round is still upcoming. */
const SETTLED = ['Passed', 'Failed'];
const STEP = { read: [1, 'Reading the post'], match: [1, 'Reading the post'], screen: [2, 'Quick check'], research: [3, copy.researching.company], score: [4, 'Scoring fit'] } as const;
const isPipelineKind = (k: string): k is PipelineKind => Object.keys(STEP).includes(k);
/** `f`'s value, computed on the first call only. */
const once = <T>(f: () => T): (() => T) => {
  let v: { x: T } | undefined;
  return () => (v ??= { x: f() }).x;
};
/** The newest done run of a kind in `rs` (oldest first), the one every consumer reads its output from. */
export const newestDone = (rs: RunRow[], kind: RunKind): RunRow | undefined => rs.filter((r) => r.kind === kind && r.state === 'done').at(-1);
/** The newest run of a kind in `rs` (oldest first), in any state. */
const newestRun = (rs: RunRow[], kind: RunKind): RunRow | undefined => rs.filter((r) => r.kind === kind).at(-1);
/** The newest done run of `kind` (with `anyState`, the newest in any state) when it ran after the newest done read (by id); undefined
 * with no read. */
export const sinceRead = (rs: RunRow[], kind: RunKind, anyState = false): RunRow | undefined => {
  const read = newestDone(rs, 'read');
  const r = anyState ? newestRun(rs, kind) : newestDone(rs, kind);
  return read && r && r.id > read.id ? r : undefined;
};
/** A live search gave evidence as "<url> (what the page shows)" and search snippets: an entry is kept only when an http(s) URL leads it,
 * and only that URL, once. */
export const bareUrls = (evidence: string[]): string[] => [...new Set(evidence.flatMap((e) => leadingUrl(e) ?? []))];
const WHY_MAX = 300;
/** A live search's how ran to 1,869 characters; what is stored as why is cut to WHY_MAX, the last one an ellipsis. */
export const clip = (s: string): string => {
  const cs = [...s]; // by code point, so a cut never splits a surrogate pair
  return cs.length <= WHY_MAX ? s : `${cs.slice(0, WHY_MAX - 1).join('')}…`;
};
/** The employer to research, the first that holds: the name the user typed; the post's employer unless it is a placeholder or the
 * poster; a direct post's company; the client this job's research since the read found by search, cut as a new answer is (research
 * stored before the cut kept "Trase Systems (an incubated portfolio company of …)" and a 1,900-character why). Null: run the client search. */
export function pickClient(job: { clientOverride: string | null }, post: ParseOutput, sinceReadResearch: ResearchOutput | null): Client | null {
  if (job.clientOverride) return { name: job.clientOverride, how: 'user' };
  const employer = post.employer && bareName(post.employer); // the parse may describe it too
  if (employer && !rejectName(employer, (post.postedBy ?? []).map((p) => p.name), false)) return { name: employer, how: 'post' };
  if (post.postedBy?.length === 0) return { name: post.companyName, how: 'post' };
  const kept = sinceReadResearch?.client;
  if (kept?.how !== 'search') return null;
  return { ...kept, name: bareName(kept.name), ...(kept.why !== undefined && { why: clip(kept.why) }), ...(kept.evidence && { evidence: bareUrls(kept.evidence) }) };
}
/** A stored research output read strictly, or null when it is missing, not JSON or not research-shaped. */
export const researchOf = (r?: RunRow): ResearchOutput | null => {
  const o = ResearchOutput.safeParse(out(r));
  return o.success ? o.data : null;
};
/** Whether a research run that settled on key `k` makes the company search, rather than reuse `k`'s record `rec` (the handler's rule and the
 * company page's). A refresh forces only the company it was asked for: one whose search lands elsewhere reuses that company's fresh record.
 * A kept client is keyed as named ("Acme (Europe)") or, if kept from before the cut, as its bare name: either one forces.
 * With no research since the read (`prev`; a re-read the quick check skipped), the Company section shows the job's `newest` research: a
 * refresh that lands on that company, by its key or its client's name or bare name, forces it too (I8). */
export function refreshSearches(k: string, prev: ResearchOutput | null, newest: ResearchOutput | null, rec: Pick<RunRow, 'finishedAt'> | undefined, now: number, refresh: boolean): boolean {
  const shown = prev ?? newest;
  const forced = refresh
    && ((!!shown?.client && [shown.client.name, bareName(shown.client.name)].some((n) => companyKey(n) === k)) || (!prev && shown?.companyKey === k));
  return forced || !rec?.finishedAt || now >= researchExpiresAt(rec.finishedAt.getTime());
}
/** The key a refresh of `job` would settle on with no client search, as the research handler picks and checks it; null when it would search
 * for the client first, find no name to research, or fail on a post the handler's strict parse refuses. */
export function refreshKey(job: { clientOverride: string | null }, post: ParseOutput | null, prev: ResearchOutput | null): string | null {
  const client = post && pickClient(job, post, prev);
  if (!client || rejectName(bareName(client.name), (post.postedBy ?? []).map((p) => p.name), client.how === 'user')) return null;
  return companyKey(client.name);
}
/** The company record for key `k`: the done research run, on any job, whose output has that key and a facts array, newest started first
 * (a refresh that started later wins over an older run that lands after it, I8). A malformed or null output never matches.
 * ponytail: scans every done research row's JSON (no index); one user's tracker holds hundreds. Upgrade path: an expression index on
 * the CASE companyKey term, or a stored company_key column. */
export const companyRecord = (handle: DbHandle, k: string): RunRow | undefined =>
  handle.db.select().from(runs)
    .where(and(
      eq(runs.kind, 'research'), eq(runs.state, 'done'),
      sql`CASE WHEN json_valid(${runs.outputJson}) THEN json_extract(${runs.outputJson}, '$.companyKey') END = ${k}`,
      sql`(CASE WHEN json_valid(${runs.outputJson}) THEN json_type(${runs.outputJson}, '$.facts') END) = 'array'`,
    ))
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .limit(1)
    .get();
/** The run whose research the job shows (design §2): the company record for the key of the job's newest done research, or that run
 * itself when its output is the old shape ({facts}). None when that output found no client, is null or is malformed. `rs`: the job's runs. */
export const shownResearch = (handle: DbHandle, rs: RunRow[], record = (k: string) => companyRecord(handle, k)): RunRow | undefined => {
  const r = newestDone(rs, 'research');
  const o = researchOutput(r);
  if (isOldResearch(o)) return r;
  return o?.client && o.companyKey ? record(o.companyKey) : undefined;
};
/** One of the jobs `ids` has research queued or running. */
const researching = (ids: number[], idx: CopyIndex): boolean =>
  ids.some((id) => idx.runs.get(id)?.some((r) => r.kind === 'research' && (r.state === 'queued' || r.state === 'running')));
/** Research run `r` (shown for job `jobId`, whose runs are `rs`) is that job's own, done since its newest read: the score gives its facts
 * vsPost (I5, I10) and the Company section shows it as the job's own. */
export const isOwnResearch = (r: RunRow, jobId: number, rs: RunRow[]): boolean => {
  const read = newestDone(rs, 'read');
  return r.jobId === jobId && !!read && r.id > read.id;
};
/** A failed run's user-facing text: line 1 of its stored error is already that text (Ruling R4), else its error kind's message. */
export const runMessage = (r: Pick<RunRow, 'error' | 'errorKind'>): string => r.error?.split('\n')[0] || errorMessage(r.errorKind as ErrorKind);
/** I12: the newest research run is a failed refresh and the research done since the newest read still stands (it has a client, so a
 * record, or is old-shape research). Such a failure never blocks the score and shows only as the Company section's note. */
export const refreshCovered = (rs: RunRow[]): boolean => {
  const last = newestRun(rs, 'research');
  if (last?.state !== 'failed' || last.intent !== 'refresh') return false;
  const o = researchOutput(sinceRead(rs, 'research'));
  return !!o?.client || isOldResearch(o);
};
/** JobSummary.via: the post's posters; a parse made before the chain has none, so the poster the newest client search since the read named
 * (a client typed after that search keeps it). Only a non-empty string stored as poster counts. */
const viaOf = (parse: ParseOutput, rs: RunRow[]): string[] => {
  if (parse.postedBy) return parse.postedBy.map((p) => p.name);
  const read = newestDone(rs, 'read');
  const posters = rs.filter((r) => read && r.kind === 'research' && r.state === 'done' && r.id > read.id)
    .map((r) => (researchOutput(r)?.client as { poster?: unknown } | null | undefined)?.poster)
    .filter((p): p is string => typeof p === 'string' && p.trim() !== '');
  return posters.length ? [posters.at(-1)!] : [];
};
/** JobSummary.company (design §2) and its source: the client of the research done since the read; "Client not named" when that research
 * found none; else the post's employer unless it is a placeholder or the poster (pickClient with nothing typed or kept); else the post's
 * company. Whatever its source, a company whose companyKey is a poster's is 'poster' ("Ladders Inc" posted by Ladders, found or typed). */
const companyOf = (parse: ParseOutput, rs: RunRow[], typed: boolean): { name: string; source: NonNullable<JobSummary['companySource']> } => {
  const o = researchOutput(sinceRead(rs, 'research'));
  // a typed company the research cannot use (a placeholder) is still the name the user gave the job.
  if (o?.client === null && !typed) return { name: copy.clientNotNamed, source: 'notNamed' };
  const name = o?.client?.name ?? pickClient({ clientOverride: null }, parse, null)?.name;
  const shown = name ?? parse.companyName;
  const k = companyKey(shown);
  if (k && viaOf(parse, rs).some((p) => companyKey(p) === k)) return { name: shown, source: 'poster' };
  return { name: shown, source: o?.client ? 'client' : 'post' };
};
/** The job's newest done read is what the user typed: a hand job's first run is its typed read, and a read from its link replaces it. */
const typedRead = (byHand: boolean, pipeline: RunRow[]): boolean => byHand && !!pipeline[0] && newestDone(pipeline, 'read') === pipeline[0];
/** A job's card company from all its runs (oldest first), as view() names it; null with no read. */
export const cardCompany = (rs: RunRow[], byHand: boolean): string | null => {
  const pipeline = rs.filter((r) => isPipelineKind(r.kind));
  const parse = barePosters(readOutput(newestDone(pipeline, 'read')));
  return parse && companyOf(parse, pipeline, typedRead(byHand, pipeline)).name;
};
/** Design §4: the company a role is keyed by, as a companyKey (so "Stripe, Inc." and "Stripe" are one, whichever source named them),
 * classified positively; null when the employer is unknown or its key is empty. `clientOverride`: the name the user typed on the job. */
export const roleCompanyKey = (parse: ParseOutput, rs: RunRow[], clientOverride: string | null = null): string | null => {
  const o = researchOutput(sinceRead(rs, 'research'));
  if (o?.client === null) return null; // "Client not named": nothing keys, not even a direct post's own name
  const name = o?.client?.name ?? pickClient({ clientOverride }, parse, null)?.name ?? (parse.postedBy === undefined ? parse.companyName : null);
  const bare = name && bareName(name); // the tail is cut before the placeholder check: "Confidential (Fintech)" is a placeholder
  return bare && !rejectName(bare, [], true) ? companyKey(bare) || null : null;
};
/** The parse with each poster cut to its bare name ("Ladders (theladders.com)" is Ladders), as the view shows and labels it. */
const barePosters = (p: ParseOutput | null): ParseOutput | null => p?.postedBy ? { ...p, postedBy: p.postedBy.map((x) => ({ ...x, name: bareName(x.name) })) } : p;
/** The research step's label (design §2 UI) and phase: the employer pickClient settles on, else the poster the client search looks behind. */
const researchLabel = (j: JobRow, parse: ParseOutput | null, rs: RunRow[]): { label: string; phase: 'finding' | 'researching' } => {
  const c = parse && pickClient(j, parse, researchOutput(sinceRead(rs, 'research')));
  const poster = parse?.postedBy?.[0]?.name;
  if (!c && poster) return { label: copy.researching.finding(poster), phase: 'finding' };
  return { label: c ? copy.researching.client(c.name) : copy.researching.company, phase: 'researching' };
};
/** A live research run asked for since the newest finished read ("Research now", or a re-run while the read or check ran). */
export const researchSinceRead = (rs: RunRow[]): boolean => {
  const read = newestDone(rs, 'read');
  return !!read && rs.some((r) => r.kind === 'research' && r.id > read.id && r.state !== 'superseded');
};
/** The quick check's verdict to skip research: the newest done screen checked the newest finished read, said obvious misfit, and no
 * research was asked for since that read. */
export const researchSkip = (rs: RunRow[]): { reason: string } | null => {
  const read = newestDone(rs, 'read');
  const screen = newestDone(rs, 'screen');
  const verdict = screenOutput(screen);
  if (!read || !screen || screen.id < read.id || verdict?.obviousMisfit !== true || researchSinceRead(rs)) return null;
  return { reason: verdict.reason };
};
/** Each job's newest done read, in the order of its first done read: the one reads query the exact check and the copy judge share. */
const newestReads = (db: DbHandle['db']): { out: string | null; job: JobRow }[] => {
  const reads = db.select({ out: runs.outputJson, job: jobs }).from(runs).innerJoin(jobs, eq(jobs.id, runs.jobId))
    .where(and(eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(asc(runs.id)).all();
  const closed = closedJobIds(db); // a closed post is nobody's original
  return [...new Map(reads.map((r) => [r.job.id, r])).values()].filter((r) => !closed.has(r.job.id)); // later rows overwrite: each job's newest done read
};
/** The jobs the exact check, the copy judge and known-post matching never offer for `me`: itself, a job flagged a copy of it or folding
 * into it through others, and a pair dismissed either way round, with the job itself or with the one it is a folded post of. */
export const copySkip = (db: DbHandle['db'], me: Pick<JobRow, 'id' | 'notDuplicates' | 'notDuplicateOf'>) => {
  const mine = dismissedOf(me);
  const folds = foldsIn(db);
  const saidNo = new Set(db.select({ id: jobs.id }).from(jobs).where(dismissedOn(me.id)).all().map((r) => r.id));
  return (o: JobRow): boolean => {
    const root = folds.get(o.id)?.root ?? o.id;
    return o.id === me.id || o.duplicateOf === me.id || foldsThrough(folds, o.id, me.id) || saidNo.has(o.id) || saidNo.has(root) || mine.includes(o.id) || mine.includes(root);
  };
};
/** The jobs whose newest done read names the role `key` (roleKey) for `title`, in the order of each job's first done read. `skip` drops a
 * job before its runs load. A row that breaks the schema is no match and the scan goes on (a `duplicate-scan` warning). */
export function sameRoleJobs(db: DbHandle['db'], title: string, key: string, runsOf: (jobId: number) => RunRow[], log: Logger, skip: (j: JobRow) => boolean = () => false): JobRow[] {
  return newestReads(db).filter(({ out: o, job }) => {
    if (skip(job)) return false;
    try {
      const p = out<ParseOutput>({ outputJson: o }); // malformed: no key, no match (a field of the wrong type throws below: logged, no match)
      if (!p || roleKey('x', p.positionTitle) !== roleKey('x', title)) return false; // title first: no runs loaded
      return roleKey(roleCompanyKey(p, runsOf(job.id), job.clientOverride), p.positionTitle) === key;
    } catch (e) {
      log.warn({ event: 'duplicate-scan', jobId: job.id, error: String(e) });
      return false;
    }
  }).map((r) => r.job);
}
/** The ATS board and posting id of a job URL: Ashby /<board>/<id>, Greenhouse /<board>/jobs/<id> (either host), Lever /<board>/<id>; null for any other URL.
 * ponytail: three ATSs only, by pathname shape. Upgrade path: add a row for another ATS whose board id sits in the path. */
const ATS = [
  { host: /^jobs\.ashbyhq\.com$/, path: /^\/([^/]+)\/([^/]+)\/?$/, ats: 'ashby' },
  { host: /^(job-)?boards\.greenhouse\.io$/, path: /^\/([^/]+)\/jobs\/([^/]+)\/?$/, ats: 'greenhouse' },
  { host: /^jobs\.lever\.co$/, path: /^\/([^/]+)\/([^/]+)\/?$/, ats: 'lever' },
];
export const atsPosting = (url: string) => {
  try {
    const u = new URL(url);
    for (const a of ATS) {
      const m = a.host.test(u.hostname) && a.path.exec(u.pathname);
      if (m) return { board: `${a.ats}/${m[1].toLowerCase()}`, id: m[2].toLowerCase() };
    }
  } catch { /* not a URL: no board */ }
  return null;
};
/** Two postings on one ATS board under different ids are two jobs: a company never posts one job twice on its own board. */
export const sameBoardOtherPosting = (a: string, b: string) => {
  const [x, y] = [atsPosting(a), atsPosting(b)];
  return !!x && !!y && x.board === y.board && x.id !== y.id;
};

/** The exact copy check: another job, Done and archived included, whose newest read names the same role; one with applied
 * history first, else the oldest. A pair the user dismissed (either way round) and a job flagged as a copy of this one never match.
 * `addedAfter`: only a job added since then counts. */
export function exactCopyOf(db: DbHandle['db'], me: JobRow, post: ParseOutput, rs: RunRow[], runsOf: (id: number) => RunRow[], log: Logger, addedAfter?: Date): number | undefined {
  const key = roleKey(roleCompanyKey(post, rs, me.clientOverride), post.positionTitle);
  if (!key) return undefined;
  const skip = copySkip(db, me);
  const matches = sameRoleJobs(db, post.positionTitle, key, runsOf, log, (o) => skip(o) || (!!addedAfter && o.createdAt <= addedAfter));
  const applied = appliedOf(db, matches.map((m) => m.id));
  return (matches.find((m) => applied.has(m.id)) ?? matches[0])?.id;
}
/** Every look-alike of `me`, in the order the user sees them: the known post; the same title (applied first, then oldest); another title at
 * the same company (applied first, then newest); at most LOOK_CAP. Every look but the known post carries its read. `rs`: me's runs.
 * A job with another posting on me's own ATS board is no other-title look. A row that breaks the schema is no look (`duplicate-scan`).
 * ponytail: loads each read job's runs to key its company; one user's tracker. Upgrade path: a stored company key column. */
export function lookAlikes(db: DbHandle['db'], me: JobRow, post: ParseOutput, rs: RunRow[], runsOf: (id: number) => RunRow[], log: Logger): { looks: (Look & { post?: ParseOutput })[]; capped: boolean } {
  const ck = roleCompanyKey(post, rs, me.clientOverride);
  const title = roleKey('x', post.positionTitle);
  const skip = copySkip(db, me);
  const exact: { id: number; post: ParseOutput }[] = [];
  const other: typeof exact = [];
  for (const { out: o, job } of ck ? newestReads(db) : []) { // no company of mine: nothing keys
    if (skip(job)) continue;
    try {
      const p = out<ParseOutput>({ outputJson: o });
      if (!p) continue;
      const theirs = roleKey('x', p.positionTitle);
      const group = theirs !== title ? (sameBoardOtherPosting(me.url, job.url) ? null : other) : title !== null ? exact : null;
      if (group && roleCompanyKey(p, runsOf(job.id), job.clientOverride) === ck) group.push({ id: job.id, post: p });
    } catch (e) {
      log.warn({ event: 'duplicate-scan', jobId: job.id, error: String(e) });
    }
  }
  const applied = appliedOf(db, [...exact, ...other].map((c) => c.id));
  const first = (a: { id: number }, b: { id: number }) => Number(applied.has(b.id)) - Number(applied.has(a.id));
  exact.sort(first); // stable: oldest first read within each group, as exactCopyOf picks
  other.sort((a, b) => first(a, b) || b.id - a.id);
  const kp = knownPost(db, me.urlKey, me);
  const looks: (Look & { post?: ParseOutput })[] = [
    ...(kp ? [{ id: kp.owner, exact: false, via: 'post' as const, verdict: 'same' as const, confidence: kp.confidence, reason: `Research found this post on ${localDay(kp.createdAt)}`, foundAt: kp.createdAt.toISOString() }] : []),
    ...exact.filter((c) => c.id !== kp?.owner).map((c) => ({ ...c, exact: true, via: 'title' as const, verdict: null })),
    ...other.filter((c) => c.id !== kp?.owner).map((c) => ({ ...c, exact: false, via: 'ai' as const, verdict: null })),
  ];
  return { looks: looks.slice(0, LOOK_CAP), capped: looks.length > LOOK_CAP };
}
/** Everything the copy checks read, from one read of each table: built when the rows changed, else reused (copyIndex); a single-job path reads
 * one too (a full scan, as there is no role-key column). */
export interface CopyIndex {
  jobs: Map<number, JobRow>;
  runs: Map<number, RunRow[]>;
  events: Map<number, StatusEventRow[]>;
  applied: Map<number, Applied>;
  role: Map<number, string>;
  byRole: Map<string, number[]>;
  company: Map<number, string>;
  byCompany: Map<string, number[]>;
  copiesOf: Map<number, number[]>;
  notSame: Map<number, Set<number>>;
  /** `closedJobIds`, for `settle` on the list path. */
  closed: Set<number>;
  /** Each job's answer rows about its looks, newest first. */
  answers: Map<number, { runId: number; otherId: number | null; same: boolean | null; at: Date }[]>;
}
export const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
/** A job as a line of text names it: its company as the job's own summary shows it, and its title; null while it has no readable read. */
export function originalLabel(db: DbHandle['db'], jobId: number): { company: string; title: string } | null {
  const o = db.select({ byHand: jobs.byHand }).from(jobs).where(eq(jobs.id, jobId)).get();
  const rs = db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all().filter((r) => isPipelineKind(r.kind));
  const post = o && barePosters(readOutput(newestDone(rs, 'read')));
  return post ? { company: companyOf(post, rs, typedRead(o.byHand, rs)).name, title: post.positionTitle } : null;
}
/** `originalLabel` remembered per job: a caller that labels many moves of the same few originals reads each original once. */
export function labeller(db: DbHandle['db']): (jobId: number) => { company: string; title: string } | null {
  const seen = new Map<number, { company: string; title: string } | null>();
  return (jobId) => { if (!seen.has(jobId)) seen.set(jobId, originalLabel(db, jobId)); return seen.get(jobId)!; };
}
/** The runs with `ids`, read once, by id. */
export const runsById = (db: DbHandle['db'], ids: number[]): Map<number, RunRow> =>
  new Map(ids.length ? db.select().from(runs).where(inArray(runs.id, ids)).all().map((r) => [r.id, r]) : []);
export const matchOutput = (r?: RunRow): MatchOutput | null => { const o = MatchOutput.safeParse(out(r)); return o.success ? o.data : null; };
/** The match output a card reads and its answers act on: a moved copy's move run, else the newest done match since the read. */
const judgedOutput = (rs: RunRow[], moved: { runId: number } | null | undefined): MatchOutput | null => matchOutput(moved ? rs.find((r) => r.id === moved.runId) : sinceRead(rs, 'match'));
/** JobRef.history, oldest first: appliedAt, each move to Done (the newest with the job's current outcome: an outcome edit writes no
 * event), the archive, and "in your Inbox". */
export function historyOf(o: JobRow, events: StatusEventRow[], applied: Applied | null, rs: RunRow[] = []): HistoryItem[] {
  const done = events.filter((e) => e.toStatus === 'done');
  const items: HistoryItem[] = [
    ...(applied ? [{ kind: 'applied' as const, at: applied.at.toISOString() }] : []),
    ...done.map((e) => {
      // The newest move of a Done job carries the job's current outcome: an outcome edit writes no event.
      const outcome = ((e === done.at(-1) && o.status === 'done' ? o.outcome : e.outcome) ?? undefined) as Outcome | undefined;
      return { kind: 'done' as const, outcome, at: e.at.toISOString(), ...(e.dupRun != null && { byAi: true as const }), ...(e.dupRun != null && matchOutput(rs.find((r) => r.id === e.dupRun))?.knownPost && { byPost: true as const }), ...(e.closedJson !== null && { closed: true as const }), ...endedOf(outcome ?? null, e) };
    }),
    ...(o.archivedAt ? [{ kind: 'archived' as const, at: o.archivedAt.toISOString() }] : []),
    ...(o.status === 'ingested' && !o.archivedAt ? [{ kind: 'inbox' as const, at: o.statusChangedAt.toISOString() }] : []),
  ];
  return items.sort((a, b) => a.at.localeCompare(b.at));
}
/** The move to Applied that the agent's confirmed send made on a snoozed job: agentApplied's setStatus marks its undo record `agent`. A user's Wake now writes the same move without it. */
export function sentWhileSnoozed(e: Pick<StatusEventRow, 'fromStatus' | 'toStatus' | 'undoJson'>): boolean {
  if (e.fromStatus !== 'snoozed' || e.toStatus !== 'applied') return false;
  try { return JSON.parse(e.undoJson ?? 'null')?.agent === true; } catch { return false; }
}

/** In the Inbox: ingested and not archived (a row has `archivedAt`, a summary `archived`). */
export const inInbox = (j: { status: string; archivedAt?: Date | null; archived?: boolean }): boolean => j.status === 'ingested' && !j.archivedAt && !j.archived;
export const onBoard = (j: Pick<JobRow, 'archivedAt' | 'status'>): boolean => j.archivedAt === null && j.status !== 'done';
/** The carry-on step for Not the same job and Apply anyway: the first of screen, research,
 * score with no done run since the newest done read; a quick check's obvious misfit skips research. Null when every step is done. */
export const resumeStep = (pipeline: RunRow[]): PipelineKind | null => {
  const read = newestDone(pipeline, 'read');
  if (!read) return null;
  const done = (k: RunKind) => pipeline.some((r) => r.kind === k && r.state === 'done' && r.id > read.id);
  if (!done('screen')) return 'screen';
  if (!done('research') && !researchSkip(pipeline)) return 'research';
  return done('score') ? null : 'score';
};
/** What carries a stopped chain on (Not the same job, Apply anyway, and a match's completion): the steps to queue, empty when the step is a
 * research or score already queued or running (its completion carries the chain on; a re-queue would supersede it); null when every step
 * is done (the Inbox). A live screen is no such run: the step is queued, and the live
 * screen is superseded and run again. A screen queues nothing after a research since the read, so when the step is the
 * screen and a research since the read failed or finished with no score run since, or with a done one, that research or the score is queued with it: only
 * here is a failed research run again, never by an ordinary job's quick check. */
export const carrySteps = (pipeline: RunRow[]): PipelineKind[] | null => {
  const step = resumeStep(pipeline);
  if (step === null) return null;
  const live = (k: RunKind) => pipeline.some((r) => r.kind === k && (r.state === 'queued' || r.state === 'running'));
  if ((step === 'research' || step === 'score') && live(step)) return [];
  if (step !== 'screen') return [step];
  // A run cut by Undo or archive (superseded) never hides the one before it: judge by the newest uncut run since the read.
  const uncut = pipeline.filter((r) => r.state !== 'superseded');
  const research = sinceRead(uncut, 'research', true);
  if (research?.state === 'failed') return ['screen', 'research'];
  // A score made while the copy was aside is made again: the quick check queues nothing after a research, and a job that went to To decide at once could not be undone.
  const score = sinceRead(uncut, 'score', true);
  if (research?.state === 'done' && (!score || score.state === 'done' || score.id < research.id)) return ['screen', 'score'];
  return ['screen'];
};
/** The intent a carry-on step is queued with: a research runs as the refresh that a cut (Undo, archive) newest research since the read
 * was (I8). */
export const carryIntent = (pipeline: RunRow[], k: PipelineKind): 'refresh' | undefined => {
  const research = sinceRead(pipeline, 'research', true);
  return k === 'research' && research?.state === 'superseded' && research.intent === 'refresh' ? 'refresh' : undefined;
};
/** A copy a note button carried on and not in the Inbox yet: Apply anyway on a flagged job, or Not the same job dismissed one. Its chain
 * goes on by carrySteps, which restore (resumeJob) adds when the cut step it re-queues would not carry the chain on itself. */
export const carriedCopy = (j: Pick<JobRow, 'duplicateOf' | 'applyAgainAt' | 'status' | 'notDuplicates' | 'notDuplicateOf'>): boolean =>
  j.status === 'initialized' && ((j.duplicateOf !== null && j.applyAgainAt !== null) || (j.duplicateOf === null && dismissedOf(j).length > 0));
/** The jobs the user said this one is not a duplicate of, the one from before the list included. */
export const dismissedOf = (j: Pick<JobRow, 'notDuplicates' | 'notDuplicateOf'>): number[] =>
  [...(j.notDuplicates ?? []), ...(j.notDuplicateOf === null ? [] : [j.notDuplicateOf])];
/** A copy stopped by its flag: flagged, not overridden by Apply anyway, and not in the Inbox yet. Independent of
 * which step ran last, so it holds however the chain interleaved with the flag. */
export const stoppedByFlag = (j: Pick<JobRow, 'duplicateOf' | 'applyAgainAt' | 'status'>): boolean =>
  j.duplicateOf !== null && j.applyAgainAt === null && j.status === 'initialized';
/** The score a job shows: its newest done score run with real output; an output-less (empty-profile) run never hides it. */
const newestRealScore = (rs: RunRow[]): RunRow | undefined => rs.filter((r) => r.kind === 'score' && r.state === 'done' && scoreOutput(r) !== null).at(-1);
/** JobSummary.movedBack (R9): an Inbox job whose newest status event is a move back out of Done or Snoozed. Only a move back writes
 * done -> ingested or snoozed -> ingested (canMove refuses every other user move to a system status; I applied's Undo deletes its event,
 * leaving the move back newest again). */
const isMovedBack = (j: Pick<JobRow, 'status'>, newest: StatusEventRow | null): boolean =>
  j.status === 'ingested' && (newest?.fromStatus === 'done' || newest?.fromStatus === 'snoozed') && newest.toStatus === 'ingested';

/** Why `scoreWeightsFromProfile` reported a loss (invariant 9): the three causes the warn names, and the keys it rejected.
 * Shared has no logger, so the boundary that resolved classifies. Only reached when the reader already set `fellBack`.
 * ponytail: the reader's three rules are mirrored here, not shared, so a change to `scoreWeightsFromProfile` can leave this
 * cause stale (the weights themselves always come from the reader). Upgrade path: return `{ cause, keys }` from
 * `scoreWeightsFromProfile` and delete this function. */
function weightFallback(raw: string): { cause: 'unparseable' | 'non-object' | 'key-rejected'; keys: BreakdownKey[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { cause: 'unparseable', keys: [] };
  }
  // The reader's own three clauses, in its own order: null parses, and an array is an object.
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { cause: 'non-object', keys: [] };
  const o = parsed as Record<string, unknown>;
  const keys = BREAKDOWN_KEYS.filter((k) => o[k] !== undefined && !(typeof o[k] === 'number' && o[k] >= 0 && o[k] <= 5));
  return { cause: 'key-rejected', keys };
}

/** What an apply run's fields_json shows as its record (a run that never reached a form has no host). */
export const applyRecordOf = (j: RunJson): ApplyRecord => ({
  host: j.host ?? '', pages: j.pages, fields: j.fields, answered: j.answered, tookControl: j.tookControl, confirmation: j.confirmation, sent: j.sent,
});
type Applying = NonNullable<JobSummary['applying']>;
type Rules = ReturnType<MatchNumbers['rules']>;

@Injectable()
export class JobsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(ENQUEUER) private readonly enqueuer: Enqueuer,
    @Inject(CLOCK) private readonly now: () => number,
  ) {
    this.matches = new MatchNumbers(handle, now, () => enqueuer.state().aiPaused !== undefined);
  }

  private readonly matches: MatchNumbers;
  private readonly lessonHooks: (() => void)[] = [];
  private readonly ingestedHooks: (() => void)[] = [];
  private readonly leftHooks: ((jobId: number) => void)[] = [];

  /** `fn(jobId)` runs after a move out of `ingested` (setStatus) or an archive (patch) has committed, never inside the request. */
  onLeftInbox(fn: (jobId: number) => void): void {
    this.leftHooks.push(fn);
  }

  /** `fn`: whether no AI call can start. The skills worker's hold is in no table, so it registers both at boot. */
  onCallsHeld(fn: () => boolean): void {
    this.matches.callsHeld = fn;
  }

  /** `fn` runs after a move into the Inbox by the app has committed. */
  onIngested(fn: () => void): void {
    this.ingestedHooks.push(fn);
  }

  leftInbox(jobId: number): void {
    // After the outer transaction too: a move inside a caller's transaction (dismissBelowLine) runs its hook once that commits.
    setImmediate(() => {
      for (const fn of this.leftHooks) {
        try {
          fn(jobId);
        } catch (e) {
          this.log.warn({ event: 'left-inbox-hook', error: e instanceof Error ? e.message : String(e) });
        }
      }
    });
  }

  /** Every job's open apply run, by job id (one query). */
  private openRuns(jobId?: number): Map<number, Applying> {
    const open = inArray(applyRuns.state, [...APPLY_OPEN_STATES]);
    const rows = this.db.select({ jobId: applyRuns.jobId, runId: applyRuns.id, state: applyRuns.state }).from(applyRuns)
      .where(jobId === undefined ? open : and(open, eq(applyRuns.jobId, jobId))).all();
    return new Map(rows.map((r) => [r.jobId, { runId: r.runId, state: r.state as ApplyState }]));
  }

  /** Jobs with at least one chat message (one job when `jobId` is given). */
  private chattedJobs(jobId?: number): Set<number> {
    return new Set(this.db.selectDistinct({ jobId: chatMessages.jobId }).from(chatMessages).where(jobId === undefined ? undefined : eq(chatMessages.jobId, jobId)).all().map((r) => r.jobId));
  }
  /** The jobs the agent submitted an application for, each with the day of its first send (one query). */
  private sentJobs(jobId?: number): Map<number, Date> {
    const sent = eq(applyRuns.state, 'submitted');
    const rs = this.db.select({ jobId: applyRuns.jobId, endedAt: applyRuns.endedAt, createdAt: applyRuns.createdAt })
      .from(applyRuns).where(jobId === undefined ? sent : and(sent, eq(applyRuns.jobId, jobId))).orderBy(desc(applyRuns.id)).all();
    return new Map(rs.map((r) => [r.jobId, r.endedAt ?? r.createdAt])); // newest first, so a job's first send is the one kept
  }

  /** `fn` runs after every write that can add a lesson (a rating, a signal, their undos) has committed, never inside the request. */
  onLessons(fn: () => void): void {
    this.lessonHooks.push(fn);
  }

  private lessonsChanged(): void {
    setImmediate(() => {
      for (const fn of this.lessonHooks) {
        try {
          fn();
        } catch (e) {
          this.log.warn({ event: 'lessons-hook', error: e instanceof Error ? e.message : String(e) });
        }
      }
    });
  }

  onModuleInit(): void {
    this.enqueuer.onDupMove((jobId, runId) => {
      this.setStatus(jobId, 'done', 'system', { outcome: 'Abandoned', note: 'duplicate', dupRun: runId });
      this.enqueuer.cancelJob(jobId); // I10: nothing the system queued for the copy runs on
      this.log.log({ event: 'duplicate-moved', jobId, runId });
    });
    this.enqueuer.onCarried((jobId) => this.markIngested(jobId));
    this.enqueuer.onReadClosed((jobId, reason) => this.closeAtRead(jobId, reason));
    this.enqueuer.onScoreDone((jobId, score) => {
      this.markIngested(jobId);
      const scored = score !== null; // an output-less run has no score of its own; never act on an older one
      if (!this.waitsForMatch(jobId, scored) && scored) this.decide(jobId);
    });
  }

  /** Asks for a scored job's match and stores whether its decision is owed until that match is in. A match never fails the score. */
  private waitsForMatch(jobId: number, scored: boolean): boolean {
    try {
      return this.db.transaction(() => {
        const owed = scored && queueMatch(this.handle, jobId, this.now());
        this.db.update(skillMatches).set({ owed: owed ? 1 : 0 }).where(eq(skillMatches.jobId, jobId)).run();
        return owed;
      });
    } catch (e) {
      this.log.warn({ event: 'skill-match-failed', jobId, error: String(e) });
      // An earlier score's decision still owed is made for this one: deciding now too would make it twice.
      return this.db.select({ owed: skillMatches.owed }).from(skillMatches).where(eq(skillMatches.jobId, jobId)).get()?.owed === 1;
    }
  }

  /** The decision on the job's newest score, as it stands now: at the score, or once the match it waited for has settled. */
  decide(jobId: number): ReturnType<typeof overall> {
    // Resolved here, not by a caller: one decision is its own boundary (invariant 9).
    const st = this.scoreState(jobId, undefined, undefined, this.rules());
    this.recordRescore(jobId, st);
    this.autoDismiss(jobId, st);
    return st.eff;
  }

  /** What a job's effective score is made from: its pipeline runs, the newest score run with real output, and the user's ratings.
   * `rules` is the caller's resolved set (invariant 9): every caller resolves once at its own boundary, never per job.
   * `eff` is the score with the skill match where one counts, else the AI's: never the display's pending null. */
  private scoreState(
    jobId: number,
    pipeline = this.pipelineRuns(jobId),
    mine = this.ratings(jobId),
    rules: Rules,
  ) {
    const scoreRun = newestRealScore(pipeline);
    const ai = scoreOutput(scoreRun);
    const match = rules.matchOf(jobId, scoreRun?.id ?? null);
    return { pipeline, scoreRun, ai, mine, match, eff: overall(ai, mine, rules, match.score) };
  }

  /** Each job's score as it stands now, also where the screen shows none because its match is on the way. */
  scoresOf(jobIds: number[]): Map<number, number | null> {
    const rules = this.rules(); // once for the batch, not once per id
    return new Map(jobIds.map((id) => [id, this.scoreState(id, undefined, undefined, rules).eff.score]));
  }

  /** Dismisses an Inbox job whose fresh score, with the user's ratings applied, lands under the line; `belowLine` keeps every other case. */
  private autoDismiss(jobId: number, { pipeline: rs, eff }: ReturnType<JobsService['scoreState']>): void {
    const p = this.profileRow();
    const j = this.job(jobId);
    const after = eff.score;
    // progress: undefined: a later read or research supersedes a running score (SUPERSEDES), so a score that completes is the newest step.
    const job = { status: j.status as Status, archived: j.archivedAt !== null, progress: undefined, score: after, movedBack: isMovedBack(j, this.newestEvent(jobId)) };
    if (after === null || !belowLine(job, { enabled: p.autoDismissOn, below: p.autoDismissBelow })) return;
    if (protectedApplying({ applying: this.openRuns(jobId).get(jobId) })) return; // any open run, stopped included (its form may be in use): never dismissed under it
    // The first score after a refresh (the research since the read is one) says so, and the Inbox lists it (I17). The hook runs after
    // this score run is done, so it is the only done score after the refresh; a later rescore (a profile edit) gets the plain note.
    const r = sinceRead(rs, 'research');
    const refresh = r?.intent === 'refresh' && rs.filter((x) => x.kind === 'score' && x.state === 'done' && x.id > r.id).length <= 1;
    this.dismiss(jobId, after, p.autoDismissBelow, p.autoDismissQuiet, refresh);
  }

  /** A new AI score on a rated job: records the score it now makes, with the runs in force (the hook gets no run id). */
  private recordRescore(jobId: number, { pipeline, scoreRun, ai, mine, eff }: ReturnType<JobsService['scoreState']>): void {
    if (!hasRatings(mine)) return;
    this.db.insert(ratingEvents).values({
      jobId, kind: 'rescore', by: 'system', aiScore: ai?.score ?? null, score: eff.score,
      scoreRunId: scoreRun?.id ?? null, readRunId: newestDone(pipeline, 'read')?.id ?? null, at: new Date(this.now()),
    }).run();
  }

  private dismiss(jobId: number, score: number, below: number, quiet: boolean, refresh = false): void {
    const note = (refresh ? autoDismissAfterRefreshNote : autoDismissNote)(score, below);
    this.setStatus(jobId, 'done', 'system', { outcome: 'Abandoned', note, dismiss: { score, below, refresh, quiet } });
  }

  /** Dismisses every job `belowLine` picks from its list summary, all or nothing. `below` is the line the user saw. */
  dismissBelowLine(below: number): { moved: number } {
    const p = this.profileRow();
    if (!p.autoDismissOn) throw new BadRequestException('Auto-dismiss is off');
    if (p.autoDismissBelow !== below) throw new ConflictException('the line changed');
    const noProfile = profileIsEmpty(p);
    const rules = this.rules(p); // once for the whole sweep, not once per job
    return this.db.transaction(() => {
      const newest = this.newestEvents();
      const mineOf = this.allRatings();
      const applying = this.openRuns();
      const sent = this.sentJobs();
      const chatted = this.chattedJobs();
      const idx = this.copyIndex();
      const hits = [...idx.jobs.values()]
        .map((j) => this.view(j, p.version, noProfile, p.homeCity, rules, newest.get(j.id) ?? null, mineOf(j.id), applying, sent, chatted, idx).summary)
        .filter((j) => !protectedApplying(j) && belowLine(j, { enabled: p.autoDismissOn, below }));
      for (const j of hits) this.dismiss(j.id, j.score!, below, p.autoDismissQuiet); // belowLine passed only scored jobs
      return { moved: hits.length };
    });
  }

  /** Writes one 'score' row per key whose value changes, each with the AI snapshot and the score after the whole patch, plus one
   * 'note' row per noted entry. A rating never moves the job. Returns the effective score after the patch. */
  setScores(jobId: number, patch: YourScoresPatch, source?: 'back' | 'undo'): { score: number | null } {
    const r = this.writeScores(jobId, patch, this.rules(), source);
    this.lessonsChanged();
    return r;
  }

  /** setScores without the lessons hook, for a caller whose own transaction may still roll back.
   * `rules` precedes `source` so it can be required — TS1016 forbids a required parameter after an optional one, and an
   * omitted `rules` would score silently on all-1 with no error and no warn. The compiler is the guard, so it must fire. */
  private writeScores(jobId: number, patch: YourScoresPatch, rules: Rules, source?: 'back' | 'undo'): { score: number | null } {
    this.job(jobId);
    // `note` is a key of the patch but never a ScoreKey. Pulled out before the loop below, or it enters that loop and is
    // bound as a positional value: an object cannot bind, so better-sqlite3 throws and the save stores nothing.
    const { note, ...scores } = patch;
    return this.db.transaction(() => {
      const { pipeline, scoreRun, ai, mine, match } = this.scoreState(jobId, undefined, undefined, rules);
      const changed = (Object.entries(scores) as [BreakdownKey, number | null | undefined][])
        .filter(([k, v]) => v !== undefined && v !== (mine[k] ?? null)) as [BreakdownKey, number | null][];
      for (const [k, v] of changed) {
        if (v === null) delete mine[k];
        else mine[k] = v;
      }
      // The weighted score is what the 'score' rows store: activity.service.ts:91 renders it back to the user.
      const { score } = overall(ai, mine, rules, match.score);
      const at = new Date(this.now());
      const readRunId = newestDone(pipeline, 'read')?.id ?? null;
      if (changed.length)
        this.db.insert(ratingEvents).values(changed.map(([k, v]) => ({
          jobId, kind: 'score', by: 'user', criterion: k, value: v,
          aiValue: ai?.breakdown?.[k] ?? null, aiScore: ai?.score ?? null,
          score, scoreRunId: scoreRun?.id ?? null, readRunId, source: source ?? null, at,
        }))).run();
      // One 'note' row per noted entry, in this same transaction: no value, no AI snapshot and no source, but `by`
      // (notNull), and today's `score` so the row is complete in the audit log. Empty or whitespace-only stores as NULL.
      // The stored text is trimmed before the clip; the clip is by code point, so a cut never splits a surrogate pair (slice(0, 500) would store U+FFFD).
      // ponytail: the 500 is spelled here, not shared with a column bound; the schema caps nothing, so a longer note is
      // clipped rather than refused. Upgrade path: name the bound once if a second writer ever appears.
      for (const [criterion, text] of Object.entries(note ?? {})) {
        try {
          this.db.insert(ratingEvents).values({
            jobId, kind: 'note', by: 'user', criterion, note: text != null && text.trim() !== '' ? Array.from(text.trim()).slice(0, 500).join('') : null,
            score, at,
          }).run();
        } catch (e) {
          // Job-scoped, as the duplicate scan below: which job and which criterion failed. Rethrown, so the transaction
          // rolls the score rows and the notes already written back with it.
          this.log.warn({ event: 'note-save', jobId, criterion, error: String(e) });
          throw e;
        }
      }
      return { score };
    });
  }

  /** The user's current ratings: the shared fold of the job's 'score' rows ('rescore' rows never count). */
  private ratings(jobId: number): YourScores {
    return foldRatings(ratingRows(this.handle, jobId));
  }

  /** Every job's ratings from one read of the table, for a view of many jobs. */
  private allRatings(): (jobId: number) => YourScores {
    const by = new Map<number, RatingRow[]>();
    for (const r of ratingRows(this.handle)) {
      const rows = by.get(r.jobId);
      if (rows) rows.push(r);
      else by.set(r.jobId, [r]);
    }
    return (jobId) => foldRatings(by.get(jobId) ?? []);
  }

  /** The row a move back out of a listed Done leaves. `returned` is no signal, so no lesson, nothing against a rule and nothing towards the
   * next learn run: the app's own housekeeping (Bring them back, an Undo), or a job whose rule was off at that moment. */
  private movedBack(jobId: number, eventId: number, dismissedAt: Date, rules: Rules, housekeeping: boolean): void {
    const kind = housekeeping || ruleIsOff(this.handle, { jobId, at: dismissedAt }) ? 'returned' : 'moved_back';
    this.signal(jobId, kind, eventId, 'user', rules);
  }

  /** One signal row: what the user did to the job (`kind`) on status event `statusEventId`, with the scores and runs in force.
   * `rules` comes from the caller's boundary, resolved once: `okRejected` loops this per item, up to LISTED_MAX. */
  private signal(
    jobId: number,
    kind: SignalKind | 'returned' | 'closed_ok',
    statusEventId: number | null,
    by: 'user' | 'agent' = 'user',
    rules: Rules,
  ): void {
    const { pipeline, scoreRun, ai, eff } = this.scoreState(jobId, undefined, undefined, rules);
    this.db.insert(ratingEvents).values({
      jobId, kind, by, criterion: null, value: null, aiScore: ai?.score ?? null, score: eff.score,
      scoreRunId: scoreRun?.id ?? null, readRunId: newestDone(pipeline, 'read')?.id ?? null, statusEventId, at: new Date(this.now()),
    }).run();
  }

  /** I3: the job is listed in Filtered with this event, as below the line (`rejectedEntries`' rule) or as closed (`unansweredClosing`),
   * else 409; an unknown job is 404. Says which. `batch`: the confirmed events and every job's newest event, read once by a caller that
   * checks many items. */
  private requireListed(jobId: number, eventId: number, batch?: { okd: Set<number | null>; newest: Map<number, StatusEventRow> }): 'closed' | 'rejected' {
    const j = this.job(jobId);
    const okd = batch?.okd ?? this.okEvents();
    const e = batch ? (batch.newest.get(jobId) ?? null) : this.newestEvent(jobId);
    const closed = unansweredClosing(j, e, okd);
    const listed = closed ? e!.id : e && this.rejectedEntries([j], new Map([[jobId, e]]), okd)[0]?.eventId;
    if (listed !== eventId) throw new ConflictException(NOT_LISTED);
    return closed ? 'closed' : 'rejected';
  }

  private okEvents(): Set<number | null> {
    // Two `=`, not `in`: a read scoped by kind, as the list's one-read-of-the-ratings test counts it.
    return new Set(this.db.select({ id: ratingEvents.statusEventId }).from(ratingEvents).where(or(eq(ratingEvents.kind, 'ok'), eq(ratingEvents.kind, 'closed_ok'))).all().map((r) => r.id));
  }

  /** OK (all): one `ok` signal per listed item on its dismissal event (`closed_ok` for a closed post, which teaches nothing), all or
   * nothing (I3). */
  okRejected(items: { jobId: number; eventId: number; same?: true; other?: number }[]): { cleared: number } {
    const r = this.db.transaction(() => {
      // One read of each for the batch; an OK writes no status event, so `newest` stays true while the loop runs.
      const batch = { okd: this.okEvents(), newest: this.newestEventsOf(items.map((i) => i.jobId)) };
      const rules = this.rules(); // one resolve for the batch: signal() runs per item, up to LISTED_MAX
      for (const { jobId, eventId, same, other } of items) {
        const dup = batch.newest.get(jobId)?.dupRun != null ? listedDup(this.db, jobId) : null; // the batch's one event read says which items are moves
        if (dup) {
          // A moved copy: its answer row only, never a rating signal (I11). A repeated item finds its answer and falls to requireListed's 409.
          if (dup.eventId !== eventId) throw new ConflictException(NOT_LISTED);
          const j = this.job(jobId);
          if (other !== undefined) {
            // "Same" on one row of a copy: only a look still asked, which the copy is then flagged against
            if (!this.sameable(j, this.looksOf(jobId).looks, true).includes(other)) throw new ConflictException(copy.copies.listChanged);
            this.db.update(jobs).set({ duplicateOf: other }).where(eq(jobs.id, jobId)).run();
          }
          writeDupAnswer(this.db, jobId, dup.runId, same ?? null, new Date(this.now()), other ?? j.duplicateOf);
          continue;
        }
        const listed = this.requireListed(jobId, eventId, batch);
        if (same || other !== undefined) throw new BadRequestException('Only a moved copy can be answered the same job.'); // a client mistake is refused, not ignored
        this.signal(jobId, listed === 'closed' ? 'closed_ok' : 'ok', eventId, 'user', rules);
        batch.okd.add(eventId); // as the row just written: a repeated item is refused too
      }
      return { cleared: items.length };
    });
    this.lessonsChanged();
    return r;
  }

  /** A true undo of OK: deletes each item's `ok` row, only while every one is within UNDO_WINDOW; all or nothing (I6). */
  undoOk(items: { jobId: number; eventId: number }[]): { restored: number } {
    // A repeated item is one OK to undo, not a second one that is gone.
    const unique = [...new Map(items.map((i) => [`${i.jobId}:${i.eventId}`, i])).values()];
    const r = this.db.transaction(() => {
      for (const { jobId, eventId } of unique) {
        const move = this.db.select({ dupRun: statusEvents.dupRun }).from(statusEvents).where(and(eq(statusEvents.id, eventId), eq(statusEvents.jobId, jobId))).get();
        if (move?.dupRun != null) { // a moved copy: its OK is the newest answer row of the run, not a rating row
          if (this.newestEvent(jobId)?.id !== eventId) throw new BadRequestException(copy.rejected.undoRefused); // a later answer's event follows the move
          // not by the flag, which a later Different may have moved: the newest answer that is no Different is the OK
          const a = this.answersOn(jobId, move.dupRun).find((r) => r.same !== false);
          if (!a || this.now() - a.at.getTime() > UNDO_WINDOW) throw new BadRequestException('Too late to undo that.');
          // with the copies of it `pointCopies` wrote about another job: they keep its time
          this.db.delete(duplicateAnswers).where(and(eq(duplicateAnswers.jobId, jobId), eq(duplicateAnswers.runId, move.dupRun), eq(duplicateAnswers.at, a.at), or(isNull(duplicateAnswers.same), eq(duplicateAnswers.same, true)))).run();
          const j = this.job(jobId);
          const { flag } = this.settled(j, this.looksOf(jobId).looks, dismissedOf(j), true, [j.duplicateOf]);
          this.db.update(jobs).set({ duplicateOf: flag?.id ?? j.duplicateOf }).where(eq(jobs.id, jobId)).run();
          continue;
        }
        const ok = this.db.select().from(ratingEvents)
          .where(and(eq(ratingEvents.jobId, jobId), inArray(ratingEvents.kind, ['ok', 'closed_ok']), eq(ratingEvents.statusEventId, eventId))).get();
        if (!ok || this.now() - ok.at.getTime() > UNDO_WINDOW) throw new BadRequestException('Too late to undo that.');
        if (this.newestEvent(jobId)?.id !== eventId) throw new BadRequestException(copy.rejected.undoRefused);
        this.db.delete(ratingEvents).where(eq(ratingEvents.id, ok.id)).run();
      }
      return { restored: unique.length };
    });
    this.lessonsChanged();
    return r;
  }

  /** The answer rows of one run, newest first, each with the job it is about (a row with no `otherId` is about the run's `copyOf`). */
  private answersOn(jobId: number, runId: number) {
    const copyOf = matchOutput(this.db.select().from(runs).where(eq(runs.id, runId)).get())?.copyOf ?? null;
    return this.db.select().from(duplicateAnswers).where(and(eq(duplicateAnswers.jobId, jobId), eq(duplicateAnswers.runId, runId))).orderBy(desc(duplicateAnswers.id)).all()
      .map((a) => ({ ...a, other: a.otherId ?? copyOf }));
  }

  /** The looks an answer can still name: not dismissed, and neither closed nor flagged against this job unless `answerable`. */
  private openLooks(jobId: number, looks: Look[], dismissed: number[], answerable: (number | null)[], rows = settleRows(this.db, jobId)): Look[] {
    const { flaggingMe, closed } = rows;
    return looks.filter((l) => !dismissed.includes(l.id) && (answerable.includes(l.id) || (!flaggingMe.includes(l.id) && !closed.has(l.id))));
  }

  /** The look the user answered "the same job" about on a moved copy's run (an OK or Same row) and has not dismissed: the copy stays flagged
   * against it, whatever `settle` would put first. */
  private confirmed(jobId: number, runId: number, dismissed: number[]): number | null {
    return this.answersOn(jobId, runId).find((a) => a.same !== false && a.other !== null && !dismissed.includes(a.other))?.other ?? null;
  }

  /** `settle` for job `j`, with its inputs from the other jobs. `answerable`: jobs still asked about although closed since. */
  private settled(j: JobRow, looks: Look[], dismissed: number[], aiMoved: boolean, answerable: (number | null)[] = [], rows = settleRows(this.db, j.id)) {
    const closed = new Set(rows.closed); // a copy: `rows` may be the cached index's
    for (const id of answerable) if (id !== null) closed.delete(id);
    return settle(looks, { dismissed, flaggingMe: rows.flaggingMe, closed, held: j.duplicateOf, aiMoved });
  }

  /** The looks a Same is taken on, the one rule `sameCopy`, `okRejected` and the view's `canSame` share: on a copy waiting for you
   * (unarchived, `stoppedByFlag`) or a moved copy still listed (`listed`: `waitsForAnswer`), the looks still asked (`settle`). `rows`:
   * `settle`'s inputs from other jobs when the caller holds them (the list reads none per job). */
  private sameable(j: JobRow, looks: Look[], listed: boolean, rows?: { flaggingMe: number[]; closed: Set<number> }): number[] {
    if (!listed && (j.archivedAt || !stoppedByFlag(j))) return [];
    return this.settled(j, looks, dismissedOf(j), listed, [j.duplicateOf], rows).asked.map((l) => l.id);
  }

  /** The looks a Different is taken on, the one rule `answerDifferent` and the view's `canDifferent` share: none on an archived copy or
   * one finished by the user's Same (`last`: its newest event), else the open looks (the flag stays answerable when its job closed since)
   * less those answered Same on the judged run (`same`). `rows`: `settle`'s inputs from other jobs when the caller holds them. */
  private differentable(j: JobRow, looks: Look[], last: StatusEventRow | null | undefined, same: (number | null)[], rows?: { flaggingMe: number[]; closed: Set<number> }): number[] {
    if (j.archivedAt || finishedSame(j, last)) return [];
    return this.openLooks(j.id, looks, dismissedOf(j), [j.duplicateOf], rows).map((l) => l.id).filter((id) => !same.includes(id));
  }

  /** A moved copy, also after its OK. `same`: "Same job, apply anyway" appends the answer, puts the job back to `initialized` (a done ->
   * initialized event) and carries on as `applyAgain(on)` does. Else "Not the same job" on the looks `others`, as `notDuplicate` (and returns what it does): the copy
   * stays moved while a look is left to ask, and goes back with none. `eventId` must be the move event: a stale tab is a 409 and nothing
   * is written. All or nothing. */
  dupAnswer(jobId: number, same: boolean, eventId: number, others?: number[]): { others: number[] } | void {
    return this.db.transaction(() => {
      const m = movedCopy(this.db, jobId);
      if (!m || eventId !== m.eventId) throw new ConflictException(NOT_LISTED);
      if (!same) return this.answerDifferent(jobId, others);
      // an archived copy: applyAgain refuses it below, and the transaction takes the answer back
      writeDupAnswer(this.db, jobId, m.runId, true, new Date(this.now()), this.job(jobId).duplicateOf);
      this.setStatus(jobId, 'initialized', 'system');
      this.applyAgain(jobId, true);
    });
  }

  /** Undo of an answer on a moved copy: deletes the answer rows and dismissals it takes back and settles the flag again. `others`: those
   * Different pairs. Without it (an old tab) the newest answer, a Different only while its look is the one asked or open. A copy the answer moved
   * back is Done again, only while that done -> initialized event is still the job's newest, and loses what the answer queued (never a
   * running match). `eventId` is the move event the answer was given on. An id of `others` that is no Different of this move is skipped (a
   * look closed mid-answer got none); none left is a 409, anything else a 400; nothing changes. */
  undoDupAnswer(jobId: number, eventId: number, others?: number[]): void {
    this.db.transaction(() => {
      const j = this.job(jobId);
      const move = this.db.select().from(statusEvents).where(and(eq(statusEvents.jobId, jobId), isNotNull(statusEvents.dupRun))).orderBy(desc(statusEvents.id)).get();
      if (!move?.dupRun || move.id !== eventId) throw new BadRequestException(copy.rejected.undoRefused); // a toast of an earlier move (the copy was moved again) is stale
      const since = this.db.select().from(statusEvents).where(and(eq(statusEvents.jobId, jobId), gt(statusEvents.id, move.id))).orderBy(asc(statusEvents.id)).all();
      const back = since.length === 1 && since[0].fromStatus === 'done' && since[0].toStatus === 'initialized' && since[0].backFrom === null && !isUnfold(since[0]);
      if (j.archivedAt || !(back || (!since.length && movedCopy(this.db, jobId)))) throw new BadRequestException(copy.rejected.undoRefused);
      const rows = this.answersOn(jobId, move.dupRun);
      const dismissed = dismissedOf(j);
      // Apply anyway on: the answer to take back is a Same, else a Different. An OK row (same null) is neither.
      const same = !others && j.applyAgainAt !== null;
      const picked = others
        ? [...new Set(others)].flatMap((id) => {
            const row = rows.find((r) => r.other === id);
            return row?.same === false && dismissed.includes(id) ? [row] : [];
          })
        : rows.filter((r) => r.same === same).slice(0, 1);
      if (others && !picked.length) throw new ConflictException(copy.copies.listChanged);
      if (!rows.length || picked.some((a) => this.now() - a.at.getTime() > UNDO_WINDOW)) throw new BadRequestException('Too late to undo that.');
      const ids = picked.flatMap((a) => (a.other === null ? [] : [a.other]));
      const output = matchOutput(this.db.select().from(runs).where(eq(runs.id, move.dupRun)).get());
      // Apply anyway must still be as the answer left it
      if (!output || !ids.length || (j.applyAgainAt !== null) !== same) throw new BadRequestException(copy.rejected.undoRefused);
      const listed = output.looks ?? [];
      // a row stored before looks, or a flag no look lists: known by the run's top fields, or by its id
      const unlisted = (id: number) => (listed.some((l) => l.id === id) ? [] : [lookOf(output, id) ?? titleLook(id)]);
      const looks = [...ids.flatMap(unlisted), ...listed];
      const kept = dismissed.filter((id) => !ids.includes(id));
      if (!others && !same && this.openLooks(jobId, looks, kept, []).length > 1 && !onlyAsked(this.settled(j, looks, kept, true, [...ids, j.duplicateOf]), ids[0])) throw new ConflictException(copy.copies.listChanged);
      const flag = same ? ids[0] : this.confirmed(jobId, move.dupRun, kept) ?? this.settled(j, looks, kept, true, [...ids, j.duplicateOf]).flag?.id ?? null;
      for (const a of picked) this.db.delete(duplicateAnswers).where(eq(duplicateAnswers.id, a.id)).run();
      for (const id of ids) clearAnswerRemoved(this.db, id, j.urlKey);
      this.db.update(jobs).set({ duplicateOf: flag, notDuplicates: kept.length ? kept : null, notDuplicateOf: null, applyAgainAt: null,
        ...(back && { status: 'done' as const, outcome: move.outcome as Outcome | null, statusChangedAt: move.at }) }).where(eq(jobs.id, jobId)).run();
      if (!back) return;
      this.db.delete(statusEvents).where(eq(statusEvents.id, since[0].id)).run();
      // I10: whatever the answer queued (a screen, a research) is cut again; a Check again that is out goes on
      if (this.looksOf(jobId).live) this.supersedeQueued(jobId, ['screen', 'research', 'score', 'posts']);
      else this.enqueuer.cancelJob(jobId);
    });
  }

  /** The pairs `applyAgain(off)` takes back on a copy moved back at `since`: the newest Different and every other one given since. Undefined
   * with Apply anyway on (that Undo takes back a Same) or with no Different. */
  private differentSince(jobId: number, runId: number, since: Date): number[] | undefined {
    if (this.job(jobId).applyAgainAt !== null) return undefined;
    const ids = this.answersOn(jobId, runId).filter((a) => a.same === false)
      .flatMap((a, i) => (a.other !== null && (i === 0 || a.at >= since) ? [a.other] : []));
    return ids.length ? [...new Set(ids)] : undefined;
  }

  /** Not right: a listed job back to the Inbox, saving `scores` first; with scores it moves only if they clear the current line (I4),
   * else 409 and nothing is saved. A closed post takes no scores, is never checked again, and its move back teaches nothing. The writer of a
   * done -> ingested event besides a user's own move (setStatus; isMovedBack reads both). No outcome (R7). */
  moveBack(jobId: number, eventId: number, scores?: YourScoresPatch, housekeeping = false): number {
    this.job(jobId);
    const sent = this.db.select({ dupRun: statusEvents.dupRun, at: statusEvents.at }).from(statusEvents).where(and(eq(statusEvents.id, eventId), eq(statusEvents.jobId, jobId))).get();
    if (sent && sent.dupRun !== null) throw new BadRequestException(MOVED_COPY_REFUSAL);
    // Resolved at the TOP, before the transaction: the `moved_back` row is written on the no-scores path too (Rejected.tsx
    // sends `{ eventId }` alone), so resolving inside `if (scores)` leaves that row on the default weights. `p` is read once
    // and feeds both the weights and the line check below, so threading adds no second profile select.
    const p = this.profileRow();
    const rules = this.rules(p);
    const moved = this.db.transaction(() => {
      const listed = this.requireListed(jobId, eventId);
      if (listed === 'closed' && scores) throw new BadRequestException('A closed post is moved back without scores.');
      if (scores) {
        const { score } = this.writeScores(jobId, scores, rules);
        const below = p.autoDismissBelow;
        if (!clearsLine(score, below)) throw new ConflictException(`Your scores keep it below your line of ${below}.`);
      }
      const at = new Date(this.now());
      this.db.update(jobs).set({ status: 'ingested', outcome: null, statusChangedAt: at, ...(listed === 'closed' && { checkAt: null, checkJson: null }) }).where(eq(jobs.id, jobId)).run();
      const ev = this.db.insert(statusEvents).values({ jobId, fromStatus: 'done', toStatus: 'ingested', at, followUpSet: false })
        .returning({ id: statusEvents.id }).get();
      if (listed === 'closed') this.takeCopyBack(jobId);
      this.movedBack(jobId, ev.id, sent!.at, rules, housekeeping || listed === 'closed');
      return ev.id;
    });
    this.lessonsChanged();
    return moved;
  }

  /** A true undo of a move back, as I applied's: drops its event and signal and puts back Done as the dismissal left it. A follow-up set
   * meanwhile stays, and ratings the save wrote stay (R8). `eventId` is the move back's; without it the window is the short one. */
  undoMoveBack(jobId: number, eventId?: number): void {
    this.db.transaction(() => {
      const j = this.job(jobId);
      const [last, prior] = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(2).all();
      const signal = last && this.db.select().from(ratingEvents)
        .where(and(inArray(ratingEvents.kind, ['moved_back', 'returned']), eq(ratingEvents.statusEventId, last.id))).get();
      if (!isMovedBack(j, last ?? null) || !signal || !prior || (prior.dismissScore === null && prior.closedJson === null) || j.archivedAt || (eventId !== undefined && last.id !== eventId)) throw new BadRequestException('Nothing to undo.');
      if (this.now() - last.at.getTime() > (eventId === undefined ? SHORT_UNDO : UNDO_WINDOW)) throw new BadRequestException('Too late to undo that.');
      this.refuseIfMaySent(jobId, last.at);
      this.db.delete(ratingEvents).where(eq(ratingEvents.statusEventId, last.id)).run(); // foreign keys need it gone first
      this.db.delete(statusEvents).where(eq(statusEvents.id, last.id)).run();
      this.db.update(jobs).set({ status: 'done', outcome: prior.outcome, statusChangedAt: prior.at })
        .where(eq(jobs.id, jobId)).run();
    });
    this.lessonsChanged();
    this.leftInbox(jobId); // back to Done: out of the Inbox
  }

  /**
   * A true Undo of the user's newest move (the toast's, eventId from setStatus): deletes the event and its signals and puts back what
   * undo_json recorded. The agent's confirmed-send signal is detached, not deleted (that application really went out). A follow-up
   * is restored only when the move changed it (it set one, or Done cleared it), so a later hand edit survives.
   */
  undoMove(jobId: number, eventId: number): void {
    const nothing = () => new BadRequestException('Nothing to undo.');
    let toStatus: Status;
    this.db.transaction((tx) => {
      const j = this.job(jobId);
      const last = tx.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get();
      if (!last || last.id !== eventId || !last.fromStatus || j.archivedAt) throw nothing();
      // Positive parse: an unreadable record (or none: a system move, a move back) refuses rather than restoring garbage.
      let u: Partial<Record<'outcome' | 'followUpOn' | 'followUpReason' | 'statusChangedAt' | 'snoozeUntil' | 'snoozeForever' | 'flagged' | 'cleared', unknown>> | null;
      try { u = JSON.parse(last.undoJson ?? 'null'); } catch { throw nothing(); }
      const str = (v: unknown) => v === null || typeof v === 'string';
      if (!u || !str(u.outcome) || !str(u.followUpOn) || !str(u.followUpReason) || !Number.isFinite(u.statusChangedAt)) throw nothing();
      // Only a move out of snoozed carries a wake time to put back; a record without the key (an older move) restores none.
      if (u.snoozeUntil != null && !Number.isFinite(u.snoozeUntil)) throw nothing();
      if (u.snoozeForever !== undefined && typeof u.snoozeForever !== 'boolean') throw nothing(); // a record without the key (an older move) restores no flag
      // A copy that was waiting when moved, its flag since cleared by Different: putting it back would leave it initialized with nothing queued and no way on.
      if (u.flagged === true && j.duplicateOf === null) throw nothing();
      this.requireUndoable(last);
      // A finished job sent back to the Inbox by its status menu is a move back too (undoMoveBack).
      if (last.fromStatus === 'done' && last.toStatus === 'ingested') this.refuseIfMaySent(jobId, last.at);
      tx.update(ratingEvents).set({ statusEventId: null }).where(and(eq(ratingEvents.statusEventId, last.id), eq(ratingEvents.by, 'agent'))).run();
      tx.delete(ratingEvents).where(eq(ratingEvents.statusEventId, last.id)).run(); // foreign keys need it gone first
      // Same on a waiting copy (initialized -> done) wrote its same=true answer at the event's own time: take it back too. Not told by the
      // note, which the user can change after.
      if (last.fromStatus === 'initialized' && last.toStatus === 'done') {
        tx.delete(duplicateAnswers).where(and(eq(duplicateAnswers.jobId, jobId), eq(duplicateAnswers.same, true), eq(duplicateAnswers.at, last.at))).run();
      }
      tx.delete(statusEvents).where(eq(statusEvents.id, last.id)).run();
      // One the move cleared comes back only while the job still has none: a date set since stays.
      const followUp = last.followUpSet || last.toStatus === 'done' || (u.cleared === true && j.followUpOn === null) ? { followUpOn: u.followUpOn as string | null, followUpReason: u.followUpReason as string | null } : {};
      tx.update(jobs).set({ status: last.fromStatus as Status, outcome: u.outcome as Outcome | null, statusChangedAt: new Date(u.statusChangedAt as number),
        snoozeUntil: last.fromStatus === 'snoozed' && u.snoozeUntil != null ? new Date(u.snoozeUntil as number) : null,
        snoozeForever: last.fromStatus === 'snoozed' && u.snoozeForever === true, ...followUp }).where(eq(jobs.id, jobId)).run();
      toStatus = last.toStatus as Status;
    });
    this.lessonsChanged();
    if (toStatus! === 'ingested') this.leftInbox(jobId); // back out of the Inbox
    // Its steps may all have run while it was away: nothing else would take it to To decide.
    const rs = this.job(jobId).status === 'initialized' ? this.pipelineRuns(jobId) : [];
    if (newestDone(rs, 'read') && !rs.some((r) => r.state === 'queued' || r.state === 'running') && carrySteps(rs) === null) this.markIngested(jobId);
  }

  /** An Undo that would take the job out of the Inbox is refused once an application may have gone out since the act at `since`. */
  private refuseIfMaySent(jobId: number, since: Date): void {
    const run = this.db.select({ id: applyRuns.id }).from(applyRuns)
      .where(and(eq(applyRuns.jobId, jobId), inArray(applyRuns.state, ['confirm', 'submitting', 'submitted']), gte(applyRuns.startedAt, since))).get();
    if (run) throw new BadRequestException('An application may have been sent since, so the job stays in your Inbox.');
  }

  /** A move to Applied or any other is taken back within its window; a hand "I applied" not at all once an application went out after it. */
  private requireUndoable(e: StatusEventRow): void {
    let agent = false;
    try { agent = JSON.parse(e.undoJson ?? 'null')?.agent === true; } catch { /* unreadable: the hand window */ }
    if (this.now() - e.at.getTime() > (agent ? SHORT_UNDO : UNDO_WINDOW)) throw new BadRequestException('Too late to undo that move');
    if (agent || e.toStatus !== 'applied') return;
    const sent = this.db.select({ id: applyRuns.id }).from(applyRuns)
      .where(and(eq(applyRuns.jobId, e.jobId), eq(applyRuns.state, 'submitted'), gt(applyRuns.endedAt, e.at))).get();
    if (sent) throw new BadRequestException('An application was sent since, so the job stays in Applied.');
  }

  /** Every job's newest status event (by id), in one read; a job with none is absent. */
  private newestEvents(): Map<number, StatusEventRow> {
    // ponytail: reads every status event to find each job's newest; fine for one user. Upgrade path: max(id) grouped by job.
    return new Map(this.db.select().from(statusEvents).orderBy(asc(statusEvents.id)).all().map((e) => [e.jobId, e])); // later rows win
  }

  /** The newest status event of each of `jobIds` (by id), one statement per CHUNK ids (SQLite's bound-parameter limit): an OK of one item reads one job's events, not the board's. */
  private newestEventsOf(jobIds: number[]): Map<number, StatusEventRow> {
    const ids = [...new Set(jobIds)];
    const newestOf = new Map<number, StatusEventRow>();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const newest = this.db.select({ id: sql<number>`max(${statusEvents.id})` }).from(statusEvents)
        .where(inArray(statusEvents.jobId, ids.slice(i, i + CHUNK))).groupBy(statusEvents.jobId);
      for (const e of this.db.select().from(statusEvents).where(inArray(statusEvents.id, newest)).all()) newestOf.set(e.jobId, e);
    }
    return newestOf;
  }

  /** Ms the Submitted card's Undo has left, from now: 0 unless the job is in Applied, not archived, and the agent's send is its newest event (or the user's move from the Inbox), and the move is inside SHORT_UNDO. Never above 0 where the server would refuse. */
  sendUndoMs(jobId: number): number {
    const j = this.job(jobId);
    const last = this.newestEvent(jobId);
    if (!(j.status === 'applied' && !j.archivedAt && !!last && (last.fromStatus === 'ingested' || sentWhileSnoozed(last)))) return 0;
    return Math.max(0, SHORT_UNDO - (this.now() - last.at.getTime()));
  }

  /** A job's newest status event (by id); null with none. */
  private newestEvent(jobId: number): StatusEventRow | null {
    return this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(1).get() ?? null;
  }

  markViewed(ids: number[]): { marked: number } {
    const r = this.db.update(jobs).set({ viewedAt: new Date(this.now()) }).where(and(inArray(jobs.id, ids), isNull(jobs.viewedAt))).run();
    return { marked: r.changes };
  }

  markWakeSeen(ids: number[]): { marked: number } {
    const r = this.db.update(jobs).set({ wakeSeenAt: new Date(this.now()) }).where(inArray(jobs.id, ids)).run();
    return { marked: r.changes };
  }

  /** Dismiss the Score stale label on those of `ids` whose card shows it now (the summary's own test), under the current profile version and Home city. Returns the ids dismissed. */
  dismissStale(ids: number[]): { ids: number[] } {
    const p = this.profileRow(); // one snapshot: the stale check and the key written both use it
    const stale = this.summariesOf(ids, p).filter((j) => j.stale).map((j) => j.id);
    if (!stale.length) return { ids: [] };
    return { ids: this.db.update(jobs).set({ staleOk: staleOkKey(p.version, p.homeCity) }).where(inArray(jobs.id, stale)).returning({ id: jobs.id }).all().map((r) => r.id) };
  }

  /** Undo of a dismissal: clear the key on those of `ids` that hold one. Returns the ids cleared. */
  undoStaleOk(ids: number[]): { ids: number[] } {
    const out: number[] = [];
    this.db.transaction(() => { // one statement per CHUNK ids, all or nothing
      for (let i = 0; i < ids.length; i += CHUNK) out.push(...this.db.update(jobs).set({ staleOk: null }).where(and(inArray(jobs.id, ids.slice(i, i + CHUNK)), isNotNull(jobs.staleOk))).returning({ id: jobs.id }).all().map((r) => r.id));
    });
    return { ids: out };
  }

  private profileRow() {
    return this.db.select().from(profile).where(eq(profile.id, 1)).get()!; // row 1 always exists (db.ts)
  }

  /** The weights this operation scores every job with, resolved ONCE (invariant 9): a corrupt column gets one warn here,
   * never one per job. `p` defaults to a fresh read, for a boundary that holds no profile row of its own; a boundary that
   * already read one passes it, so threading adds no second select. The warn goes out before the operation commits, so it
   * can fire for a request that then writes nothing (a refused batch still resolved). */
  private weights(p: { scoreWeights: string | null } = this.profileRow()): Record<BreakdownKey, number> {
    const { weights, fellBack } = scoreWeightsFromProfile(p.scoreWeights);
    // fellBack implies a stored value: a NULL column is "no weights", not corruption (design §4).
    if (fellBack) this.log.warn({ event: 'score-weights-fallback', ...weightFallback(p.scoreWeights!) });
    return weights;
  }

  /** `weights` and the skill match of this operation, both resolved once. */
  private rules(p = this.profileRow()): Rules {
    return this.matches.rules(p, this.weights(p));
  }

  private readonly log = new Logger('jobs');

  private get db() {
    return this.handle.db;
  }

  /** One job row, or a 404: the cheap existence check (detail() builds the whole view). */
  job(id: number): JobRow {
    const j = this.db.select().from(jobs).where(eq(jobs.id, id)).get();
    if (!j) throw new NotFoundException(`Job ${id} not found`);
    return j;
  }

  /** `posts: false` (a search, Add anyway): a known post is a new job; a link that is a job still answers. A copy's link answers with its job. */
  create(urls: string[], dryRun: boolean, { posts = true } = {}): CreateJobsResult {
    const res: CreateJobsResult = { created: [], new: [], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] };
    const seen = new Set<string>();
    const existing = (url: string, key: string, canonical: string) => {
      const own = this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.urlKey, key)).get()?.id;
      const found = own ?? (posts ? sureKnownPost(this.db, key, canonical) : null);
      if (found === null) return false;
      const row = this.job(rootOf(this.handle, found)); // a copy is a post of its job
      if (row.archivedAt) res.archived.push({ url, id: row.id, archivedAt: row.archivedAt.toISOString() });
      else res.duplicates.push({ url, id: row.id, status: row.status as Status, ...(row.id !== own && { post: this.rootRef(row.id) }) });
      return true;
    };
    for (const raw of urls) {
      const url = raw.trim();
      if (!url) continue;
      const k = urlKey(url);
      if ('invalid' in k) res.invalid.push(url);
      else if (seen.has(k.key)) res.repeatedInBatch.push(url);
      else {
        seen.add(k.key);
        if (existing(url, k.key, k.canonicalUrl)) continue;
        if (dryRun) {
          res.new.push(url);
          continue;
        }
        const at = new Date(this.now());
        // Job and its read run commit together: no initialized job without a read (Ruling R3).
        const row = this.db.transaction(() => {
          const r = this.db
            .insert(jobs)
            .values({ url: k.canonicalUrl, urlKey: k.key, status: 'initialized', statusChangedAt: at, createdAt: at })
            .onConflictDoNothing({ target: jobs.urlKey })
            .returning({ id: jobs.id })
            .get();
          if (r) {
            // The Timeline's first entry ("Link added").
            this.db.insert(statusEvents).values({ jobId: r.id, fromStatus: null, toStatus: 'initialized', at }).run();
            this.enqueuer.enqueue(r.id, 'read');
          }
          return r;
        });
        if (!row) existing(url, k.key, k.canonicalUrl); // lost a race: whoever inserted first owns the key
        else res.created.push({ url, id: row.id });
      }
    }
    // Counts only, never a URL: the log says an extension send arrived and what came of it, not what was sent.
    this.log.log({ event: 'jobs-create', created: res.created.length, duplicates: res.duplicates.length, archived: res.archived.length, invalid: res.invalid.length, repeated: res.repeatedInBatch.length, dryRun });
    return res;
  }

  /** Saves a job typed by hand: a finished read of what was typed, no pipeline run (nothing to read). Warns instead of saving when the
   * link is already a job (even with `anyway`) or the role is (company and title, unless `anyway`). */
  createManual(input: z.output<typeof ManualJobInput>): CreateManualResult {
    const { company, title, url, anyway } = input;
    const k = url ? urlKey(url) : null;
    if (k && 'invalid' in k) throw new BadRequestException(copy.notAJobLink);
    // employer null: a direct post's company shows uncut ("Acme (Europe)"); the role key still cuts it.
    const typed: ParseOutput = {
      companyName: company, employer: null, positionTitle: title, location: input.location || null, workMode: input.workMode ?? null,
      salary: input.salary || null, description: input.description ?? '', technologies: [], benefits: [], companyClaims: [], postedBy: [],
    };
    const p = this.profileRow();
    const rules = this.rules(p);
    const summary = (j: JobRow) => this.view(j, p.version, profileIsEmpty(p), p.homeCity, rules).summary;
    return this.db.transaction((): CreateManualResult => {
      if (k) {
        const row = this.db.select().from(jobs).where(eq(jobs.urlKey, k.key)).get();
        if (row) return { duplicate: summary(this.job(rootOf(this.handle, row.id))), sameLink: true };
      }
      const kp = k && !anyway ? knownPost(this.db, k.key, { url: k.canonicalUrl }) : null;
      if (kp) return { duplicate: summary(this.job(rootOf(this.handle, kp.owner))), sameLink: false };
      const want = roleKey(roleCompanyKey(typed, [], null), title);
      if (!anyway && want !== null) {
        // ponytail: reads every finished read, then the runs of each job with the same title; fine for one user's tracker. Upgrade path: a stored role key column.
        const matches = sameRoleJobs(this.db, title, want, (id) => this.pipelineRuns(id), this.log).sort((a, b) => a.id - b.id) // by id, not by first read
          .map((m) => this.job(rootOf(this.handle, m.id)));
        const match = matches.find((m) => m.archivedAt === null) ?? matches[0];
        if (match) return { duplicate: summary(match), sameLink: false };
      }
      const at = new Date(this.now());
      const { id } = this.db.insert(jobs).values({
        url: k?.canonicalUrl ?? '', urlKey: k?.key ?? `#hand:${randomUUID()}`, status: 'ingested', byHand: true, notes: input.notes || null,
        statusChangedAt: at, createdAt: at,
      }).returning({ id: jobs.id }).get();
      this.db.insert(statusEvents).values({ jobId: id, fromStatus: null, toStatus: 'ingested', at }).run();
      this.db.insert(runs).values({
        jobId: id, kind: 'read', state: 'done', attempts: 0, outputJson: JSON.stringify(typed), model: null, createdAt: at, startedAt: at, finishedAt: at,
      }).run();
      return { created: { id } };
    });
  }

  /** The person's × on one of the job's other posts, and its Undo. */
  setPostRemoved(jobId: number, urlKey: string, removed: boolean): void {
    this.job(jobId);
    const at = new Date(this.now());
    // The list shows its copies' links too.
    const family = [jobId, ...copiesOf(foldsOf(this.handle), jobId)];
    const rows = this.db.select({ id: jobPosts.jobId, at: jobPosts.removedAt, by: jobPosts.removedBy, linked: jobPosts.linkedAt }).from(jobPosts)
      .where(and(eq(jobPosts.urlKey, urlKey), inArray(jobPosts.jobId, family))).all();
    const live = rows.filter((r) => r.at === null);
    const gone = rows.filter((r) => r.by === 'person');
    // An × takes off what is there. Its Undo brings back what the last one took, not a row that went before it, and nothing twice.
    let these = removed && live.length ? live : rows;
    if (!removed) {
      if (live.some((r) => r.id === jobId || r.linked)) return;
      if (gone.length && linkedElsewhere(this.db, urlKey, family)) throw new ConflictException('You linked this post to another job since.');
      const last = Math.max(...gone.map((r) => r.at!.getTime()));
      these = rows.filter((r) => !(r.by === 'person' && r.at!.getTime() < last));
    }
    const all = this.db.transaction(() => these.map((r) => writePostRemoved(this.db, r.id, urlKey, removed, at)));
    const wrote = all.find((w) => w === 'done') ?? all.find((w) => w !== 'missing') ?? 'missing';
    if (wrote === 'missing') throw new NotFoundException('That post is not listed for this job.');
    if (wrote === 'answered') throw new ConflictException('Your Different job answer took this post off. Undo that answer first.');
  }

  /** A resume was made for it (backlog 248). A deleted one left nothing an Undo could lose. */
  private hasResume(jobId: number): boolean {
    return !!this.db.select({ id: resumes.id }).from(resumes).where(eq(resumes.jobId, jobId)).get()
      || !!this.db.select({ id: resumeDrafts.id }).from(resumeDrafts).where(and(eq(resumeDrafts.jobId, jobId), ne(resumeDrafts.state, 'deleted'))).get();
  }

  /** Takes a hand-typed job away again (its Undo), so the same link can be saved once more. Only inside SHORT_UNDO and only while it is
   * as `createManual` left it: anything done to it since is the person's, and it stays. `notes`: what was typed, so an edit is seen. */
  undoManual(jobId: number, notes?: string): void {
    this.db.transaction(() => {
      const j = this.job(jobId);
      const events = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).all();
      const reads = this.db.select().from(runs).where(eq(runs.jobId, jobId)).all();
      const added = [rounds, ratingEvents, chatMessages, applyRuns, duplicateAnswers, sentForms].some((t) => this.db.select({ id: t.id }).from(t).where(eq(t.jobId, jobId)).get())
        || !!this.db.select({ id: duplicateAnswers.id }).from(duplicateAnswers).where(eq(duplicateAnswers.otherId, jobId)).get()
        || !!this.db.select({ id: skillMatches.jobId }).from(skillMatches).where(eq(skillMatches.jobId, jobId)).get() // keyed by its job, no id of its own
        || this.hasResume(jobId);
      const untouched = j.byHand && j.status === 'ingested' && !j.archivedAt && j.followUpOn === null && j.clientOverride === null && (j.notes ?? '') === (notes ?? '')
        && events.length === 1 && reads.length === 1 && reads[0].kind === 'read' && reads[0].model === null && !added
        && !this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.duplicateOf, jobId)).get()
        && !this.db.select({ id: jobPosts.id }).from(jobPosts).where(and(eq(jobPosts.jobId, jobId), isNotNull(jobPosts.linkedAt))).get()
        && !this.db.select({ id: searchHits.id }).from(searchHits).where(or(eq(searchHits.jobId, jobId), eq(searchHits.addedAnywayJobId, jobId))).get();
      if (!untouched) throw new BadRequestException('This job has changed since you saved it, so it stays.');
      if (this.now() - j.createdAt.getTime() > SHORT_UNDO) throw new BadRequestException('Too late to undo that.');
      this.db.delete(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).run(); // the mark of a deleted one
      this.db.delete(runs).where(eq(runs.jobId, jobId)).run();
      this.db.delete(statusEvents).where(eq(statusEvents.jobId, jobId)).run();
      this.db.delete(jobs).where(eq(jobs.id, jobId)).run();
    });
  }

  /** Undo of a job the extension added for a form just sent (backlog 287): out again, whatever its own steps have done by now, but only while
   * the person has done nothing with it. Its steps are stopped first, a turn ahead, or the one under way would hold its place in the queue. */
  async removeAdded(jobId: number): Promise<boolean> {
    const mine = () => {
      const j = this.db.select().from(jobs).where(eq(jobs.id, jobId)).get();
      const has = (t: typeof rounds | typeof ratingEvents | typeof chatMessages | typeof applyRuns | typeof sentForms) => !!this.db.select({ id: t.id }).from(t).where(eq(t.jobId, jobId)).get();
      return !j || this.now() - j.createdAt.getTime() > UNDO_WINDOW || j.byHand || (j.status !== 'initialized' && j.status !== 'ingested') || !!j.archivedAt || j.followUpOn !== null || j.clientOverride !== null || !!j.notes?.trim()
        || has(rounds) || has(ratingEvents) || has(chatMessages) || has(applyRuns) || has(sentForms) || this.hasResume(jobId)
        || this.db.select({ n: sql<number>`count(*)` }).from(duplicateAnswers).where(or(eq(duplicateAnswers.jobId, jobId), eq(duplicateAnswers.otherId, jobId))).get()!.n > 0
        || !!this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.duplicateOf, jobId)).get()
        || !!this.db.select({ id: jobPosts.id }).from(jobPosts).where(and(eq(jobPosts.jobId, jobId), isNotNull(jobPosts.linkedAt))).get()
        || !!this.db.select({ id: searchHits.id }).from(searchHits).where(or(eq(searchHits.jobId, jobId), eq(searchHits.addedAnywayJobId, jobId))).get();
    };
    if (mine()) return false;
    this.enqueuer.cancelJob(jobId);
    await new Promise((r) => setTimeout(r));
    return this.db.transaction(() => {
      if (mine()) return false;
      this.db.delete(skillMatches).where(eq(skillMatches.jobId, jobId)).run();
      this.db.delete(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).run();
      this.db.delete(runs).where(eq(runs.jobId, jobId)).run();
      this.db.delete(statusEvents).where(eq(statusEvents.jobId, jobId)).run();
      this.db.delete(jobs).where(eq(jobs.id, jobId)).run();
      return true;
    });
  }

  /** Role key -> label of the first job (by id) whose newest done read names that role, keyed as createManual keys it; one pass over all runs. */
  roleIndex(): Map<string, string> {
    const byJob = new Map<number, RunRow[]>();
    for (const r of this.db.select().from(runs).orderBy(asc(runs.id)).all()) {
      if (!isPipelineKind(r.kind)) continue;
      const rs = byJob.get(r.jobId);
      if (rs) rs.push(r);
      else byJob.set(r.jobId, [r]);
    }
    const index = new Map<string, string>();
    const closed = closedJobIds(this.db);
    const folds = foldsOf(this.handle);
    const all = new Map(this.db.select().from(jobs).orderBy(asc(jobs.id)).all().map((j) => [j.id, j]));
    for (const j of all.values()) {
      const root = all.get(folds.get(j.id)?.root ?? j.id)!; // a copy's role is a role of its job
      if (closed.has(root.id)) continue;
      const rs = byJob.get(j.id) ?? [];
      try {
        const p = out<ParseOutput>(newestDone(rs, 'read'));
        const k = p && roleKey(roleCompanyKey(p, rs, j.clientOverride), p.positionTitle);
        if (k && !index.has(k)) index.set(k, this.label(root, byJob.get(root.id) ?? []));
      } catch (e) {
        this.log.warn({ event: 'duplicate-scan', jobId: j.id, error: String(e) }); // a row that breaks the schema keys nothing
      }
    }
    return index;
  }

  /** "<company> - <title> (<status>)" as the job's card shows it (a finished job: "Finished, <outcome>"); its link while it has no read. */
  jobLabel(id: number): string {
    return this.label(this.job(id), this.pipelineRuns(id));
  }

  /** The label of the job this link is another post of; null when it is none. */
  knownPostLabel(url: string): string | null {
    const k = urlKey(url);
    const kp = 'key' in k ? knownPost(this.db, k.key, { url: k.canonicalUrl }) : null;
    return kp && this.jobLabel(rootOf(this.handle, kp.owner));
  }

  private label(j: JobRow, rs: RunRow[]): string {
    const p = out<ParseOutput>(newestDone(rs, 'read'));
    // A finished job shows its outcome: "Finished, Rejected" (only done carries one; every other status write clears it).
    const status = j.archivedAt ? copy.search.archived : `${statusLabel(j.status)}${j.outcome ? `, ${j.outcome}` : ''}`;
    return `${p ? `${cardCompany(rs, j.byHand)} - ${p.positionTitle}` : j.url} (${status})`;
  }

  /** `today` is the user's calendar day (the browser's), for the follow-up a move to Applied sets or a later stage clears; else the server's local day. `from`: the status the user saw; a different current one is a 409 with nothing written. */
  setStatus(jobId: number, to: Status, by: 'user' | 'system', opts: { outcome?: Outcome; note?: string; today?: string; from?: Status; dismiss?: { score: number; below: number; refresh: boolean; quiet?: boolean }; agentSignal?: boolean; snoozeUntil?: string; snoozeForever?: true; dupRun?: number; ending?: Ending | null; keepFollowUp?: true; closed?: ClosedReason; backFrom?: number; /** A submitted form made the move: whether the resume in it is what we attached for this job. */ form?: 'ours' | 'other' } = {}): { eventId: number | null; followUpCleared?: true } {
    if (to === 'done' && !opts.outcome) throw new BadRequestException('Done needs an outcome');
    if (to !== 'done' && opts.outcome) throw new BadRequestException('An outcome only goes with Done');
    if (opts.ending !== undefined && opts.outcome !== 'Abandoned') throw new BadRequestException('No reply and Withdrew only go with an Abandoned job');
    if ((opts.snoozeUntil !== undefined || opts.snoozeForever) && to !== 'snoozed') throw new BadRequestException('A wake time or no wake date only goes with Snoozed');
    // True when the move wrote or dropped a signal: the lessons hook fires only then.
    let left = false;
    let eventId: number | null = null; // null when nothing was written
    let cleared = false;
    const signalled = this.db.transaction((tx): boolean => {
      let j = tx.select().from(jobs).where(eq(jobs.id, jobId)).get();
      if (!j) throw new NotFoundException(`Job ${jobId} not found`);
      // The check closed the job after the user's view of To decide was drawn: a move from there is taken as if the closing had not
      // landed (a refusal below rolls that back too).
      if (by === 'user' && opts.from === 'ingested' && canMove('ingested', to)) j = this.reopen(j);
      // `from` is the status the user saw when they chose the move: a stale view writes nothing (before the same-status case, so a stale outcome edit is caught too).
      if (opts.from !== undefined && opts.from !== j.status) throw new ConflictException('This job has moved since you opened it.');
      // Invariant 10: a move into snoozed (user or system) needs a wake time in (now, now + 366 days], or no wake date (snoozeForever).
      let until: Date | null = null;
      const forever = to === 'snoozed' && !!opts.snoozeForever;
      if (forever && opts.snoozeUntil !== undefined) throw new BadRequestException('Pick a wake time or no wake date, not both.');
      if (to === 'snoozed' && !forever) {
        if (!SnoozeIso.safeParse(opts.snoozeUntil).success) throw new BadRequestException('Not a valid time.');
        const t = Date.parse(opts.snoozeUntil!);
        if (t <= this.now()) throw new BadRequestException('Pick a time after now.');
        if (t > this.now() + SNOOZE_MAX) throw new BadRequestException('Pick a time within a year.');
        until = new Date(t);
      }
      if (j.status === to) {
        // Change...: snoozed -> snoozed moves only the wake time (no event, like the outcome edit below).
        if (to === 'snoozed') tx.update(jobs).set({ snoozeUntil: until, snoozeForever: forever }).where(eq(jobs.id, jobId)).run();
        // Outcome edit on a Done job: not a move, so no event and statusChangedAt stays (I12).
        return to === 'done' && this.editOutcome(j, opts.outcome!, opts.ending);
      }
      // The one user move to a system status besides Done/Snoozed back to To decide: undoing "I applied" (applied -> ingested), checked against the newest event below.
      if (by === 'user' && to === 'ingested' && j.status === 'applied') {
        // A true undo: drop the applied event and put back the time the job entered the Inbox, so no trace of the misclick is left.
        const [last, prior] = tx.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(2).all();
        // The agent's confirmed send moved a snoozed job to Applied: its card's Undo puts the snooze back (the event's saved record), not the Inbox.
        if (last && sentWhileSnoozed(last)) { this.undoMove(jobId, last.id); return false; }
        if (last?.fromStatus !== 'ingested' || last.toStatus !== 'applied' || !prior) {
          throw new BadRequestException('Only a move from the Inbox to Applied can be undone');
        }
        if (j.archivedAt) throw new BadRequestException('An archived job cannot be moved back to the Inbox');
        this.requireUndoable(last);
        // Its applied signal goes with it, unless the agent's confirmed send made the move: that application really went out, so the signal stays (detached from the event).
        tx.update(ratingEvents).set({ statusEventId: null }).where(and(eq(ratingEvents.statusEventId, last.id), eq(ratingEvents.by, 'agent'))).run();
        const dropped = tx.delete(ratingEvents).where(eq(ratingEvents.statusEventId, last.id)).run().changes > 0; // foreign keys need it gone first
        tx.delete(statusEvents).where(eq(statusEvents.id, last.id)).run();
        // The job had no follow-up before the move set one, so none is put back; one the user changed since (patch) stays.
        const followUp = last.followUpSet ? { followUpOn: null, followUpReason: null } : {};
        tx.update(jobs).set({ status: 'ingested', statusChangedAt: prior.at, ...followUp }).where(eq(jobs.id, jobId)).run();
        return dropped;
      }
      if (by === 'user' && !canMove(j.status, to)) throw new BadRequestException(`Can't move a ${statusLabel(j.status)} job to ${statusLabel(to)}`);
      // A copy the AI moved to Done is answered (OK, Not the same job), never moved back by hand: the same refusal as moveBack.
      if (by === 'user' && j.status === 'done' && to === 'ingested' && movedCopy(this.db, jobId)) throw new BadRequestException(MOVED_COPY_REFUSAL);
      // A Done job the user moves back while it is listed under Rejected automatically is a "not right" too (the same moved_back signal as moveBack).
      const newestBefore = by === 'user' && j.status === 'done' && to === 'ingested' ? this.newestEvent(jobId) : null;
      const okd = newestBefore ? this.okEvents() : new Set<number | null>();
      const wasClosed = unansweredClosing(j, newestBefore, okd);
      const wasListed = wasClosed || (!!newestBefore && this.rejectedEntries([j], new Map([[jobId, newestBefore]]), okd, true).length > 0); // quiet ones too: moving one back by hand is still the user's signal
      // Where a snoozed job came from (its snooze event, newest while it is snoozed) decides which signal its next move writes.
      const origin = j.status === 'snoozed' ? (this.newestEvent(jobId)?.fromStatus ?? null) : j.status;
      const at = new Date(this.now());
      // Applied with no follow-up gets one a week out; Done needs none.
      const followUpSet = to === 'applied' && j.followUpOn === null;
      // The person's move on from a waiting stage answers a follow-up that is due: it goes with the move.
      // Not a round added (`keepFollowUp`): that move says nothing and offers no Undo.
      cleared = by === 'user' && !opts.keepFollowUp && (j.status === 'applied' || j.status === 'screening' || j.status === 'interviewing') && to !== 'snoozed' && to !== 'done'
        && STATUSES.indexOf(to) > STATUSES.indexOf(j.status) && j.followUpOn !== null && j.followUpOn <= (opts.today ?? localDay(at));
      const followUp = followUpSet ? { followUpOn: addDays(opts.today ?? localDay(at), 7), followUpReason: copy.followUpDefault }
        : (to === 'done' && !opts.closed) || cleared ? { followUpOn: null, followUpReason: null } : {}; // a closed post keeps the job's follow-up
      // Moved back after a closing: the last check no longer speaks for the job.
      const forget = newestBefore && newestBefore.closedJson !== null ? { checkAt: null, checkJson: null } : {};
      tx.update(jobs).set({ status: to, outcome: opts.outcome ?? null, statusChangedAt: at, snoozeUntil: until, snoozeForever: forever, ...followUp, ...forget }).where(eq(jobs.id, jobId)).run();
      left = j.status === 'ingested';
      const reopened = j.status === 'done' && to !== 'done' && this.newestEvent(jobId)?.closedJson != null;
      const ev = tx.insert(statusEvents)
        .values({
          jobId, fromStatus: j.status, toStatus: to, outcome: opts.outcome ?? null, note: opts.closed ? copy.closedPost.note(opts.closed) : opts.note?.trim() || null, closedJson: opts.closed ? JSON.stringify(opts.closed) : null, ending: opts.ending ?? null, at, followUpSet,
          // What Undo puts back: the row as it was before a user's move.
          undoJson: by === 'user' ? JSON.stringify({ outcome: j.outcome, followUpOn: j.followUpOn, followUpReason: j.followUpReason, statusChangedAt: j.statusChangedAt.getTime(), snoozeUntil: j.snoozeUntil?.getTime() ?? null, snoozeForever: j.snoozeForever, agent: opts.agentSignal !== undefined || undefined, flagged: stoppedByFlag(j) || undefined, setOn: followUpSet ? followUp.followUpOn : undefined, cleared: cleared || undefined }) : null,
          refreshScore: opts.dismiss?.refresh ? opts.dismiss.score : null, refreshBelow: opts.dismiss?.refresh ? opts.dismiss.below : null, dismissScore: opts.dismiss?.score ?? null, dismissBelow: opts.dismiss?.below ?? null, dismissQuiet: opts.dismiss?.quiet || null, dupRun: opts.dupRun ?? null, backFrom: opts.backFrom ?? null,
        })
        .returning({ id: statusEvents.id }).get();
      eventId = ev.id;
      if (reopened) this.takeCopyBack(jobId);
      // "I applied" (backlog 249): the resume that went out is kept as it was. Not for what Apply for me sent, a job that was applied to
      // already, or a round added to a job (`keepFollowUp`), which offers no Undo.
      const byApp = () => tx.select({ id: applyRuns.id }).from(applyRuns).where(and(eq(applyRuns.jobId, jobId), inArray(applyRuns.state, [...APPLIED_RUN_STATES]))).get();
      const before = () => tx.select({ id: statusEvents.id }).from(statusEvents).where(and(eq(statusEvents.jobId, jobId), inArray(statusEvents.toStatus, [...APPLIED_STATUSES]), lt(statusEvents.id, ev.id))).get();
      if (opts.form === 'ours') recordSent(this.handle, { id: jobId, company: '' }, { statusEventId: ev.id, at, inForm: true });
      else if (opts.form === undefined && by === 'user' && opts.agentSignal === undefined && !opts.keepFollowUp && APPLIED_STATUSES.includes(to) && !APPLIED_STATUSES.includes(origin ?? '') && !(origin === 'done' && before()) && !byApp()) {
        recordSent(this.handle, { id: jobId, company: originalLabel(this.db, jobId)?.company ?? '' }, { statusEventId: ev.id, at });
      }
      // What the user decided on an Inbox job teaches the scorer (I5); every other move writes no signal.
      let kind: SignalKind | null = null;
      // The agent's confirmed send decides its own applied signal (agentApplied: exactly one per job).
      // A hand move after an Undo of the agent's send adds no second one (it is kept: exactly one per job).
      const hasAgent = () => !!tx.select().from(ratingEvents).where(and(eq(ratingEvents.jobId, jobId), eq(ratingEvents.kind, 'applied'), eq(ratingEvents.by, 'agent'))).get();
      if (by === 'user' && to === 'applied' && (opts.agentSignal ?? (origin === 'ingested' && !hasAgent()))) kind = 'applied';
      if (by === 'user' && origin === 'ingested' && to === 'done' && opts.outcome === 'Abandoned') kind = 'pass';
      // Resolved here, not at the top: a move that writes no signal (a system one, an outcome edit) resolves nothing.
      if (kind) this.signal(jobId, kind, ev.id, opts.agentSignal ? 'agent' : 'user', this.rules());
      if (wasListed) this.movedBack(jobId, ev.id, newestBefore!.at, this.rules(), wasClosed);
      return kind !== null || wasListed || (by === 'user' && to === 'done' && opts.outcome === 'Abandoned' && !!opts.note?.trim());
    });
    if (signalled) this.lessonsChanged();
    if (left) this.leftInbox(jobId);
    return cleared ? { eventId, followUpCleared: true } : { eventId };
  }

  /** A job with an unanswered closing is put back in To decide as if the check had never landed: the closing event and its rating rows go,
   * and so does the check. Any other job is returned as it is. Inside the caller's transaction. */
  private reopen(j: JobRow): JobRow {
    const e = this.newestEvent(j.id);
    if (!unansweredClosing(j, e, this.okEvents())) return j;
    this.db.delete(ratingEvents).where(eq(ratingEvents.statusEventId, e!.id)).run(); // foreign keys need them gone first
    this.db.delete(statusEvents).where(eq(statusEvents.id, e!.id)).run();
    const back = { status: 'ingested', outcome: null, statusChangedAt: this.newestEvent(j.id)?.at ?? j.createdAt, checkAt: null, checkJson: null };
    this.db.update(jobs).set(back).where(eq(jobs.id, j.id)).run();
    this.takeCopyBack(j.id);
    return { ...j, ...back };
  }

  /** `of` is no longer closed: every copy that came back for it goes aside again, for `root`. One whose own post closed since stays closed;
   * the copy that came back for that one is the one to put aside. */
  private takeCopyBack(of: number, root = of): void {
    const closed = closedJobIds(this.db);
    for (const back of this.db.select().from(statusEvents).where(eq(statusEvents.backFrom, of)).orderBy(desc(statusEvents.id)).all()) {
      if (closed.has(back.jobId)) this.takeCopyBack(back.jobId, root);
      else this.putAside(back, root);
    }
  }

  /** The copy of the return `back` goes aside for `of` as if it never had come back, and so do the copies pointed at it. Only while nothing but
   * the app touched it since; else both stay. */
  private putAside(back: StatusEventRow, of: number): void {
    const id = back.jobId;
    const j = this.job(id);
    const all = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all();
    const move = all.filter((e) => e.id < back.id).at(-1);
    const since = all.filter((e) => e.id > back.id);
    // A resume made for it since it came back (backlog 251): back in Done with its old date, the clean-up would take it.
    const theirs = [applyRuns, rounds, chatMessages, resumeDrafts, resumes].some((t) => this.db.select({ id: t.id }).from(t).where(eq(t.jobId, id)).get())
      || !!this.db.select({ id: ratingEvents.id }).from(ratingEvents).where(and(eq(ratingEvents.jobId, id), eq(ratingEvents.by, 'user'), gte(ratingEvents.at, back.at))).get()
      || !!this.db.select({ id: duplicateAnswers.id }).from(duplicateAnswers).where(and(eq(duplicateAnswers.jobId, id), gte(duplicateAnswers.at, back.at))).get();
    // Before To decide it goes aside whatever was written on it: left there, its own research would flag it under `of` again.
    const untouched = j.archivedAt === null && j.applyAgainAt === null && (j.status === 'initialized' || (j.status === 'ingested' && j.followUpOn === null && !j.notes && j.sourceText === null && j.clientOverride === null
      && since.every((e) => e.fromStatus === 'initialized' && e.toStatus === 'ingested' && e.undoJson === null) && !theirs));
    // A copy of a copy the user said is not `of`'s job stays too, as does one the user said is a different job (its unfold).
    if (!untouched || since.some(isUnfold) || move?.dupRun == null || dismissedOf(j).includes(of) || dismissedOf(this.job(of)).includes(id)) return;
    for (const e of [...since, back]) this.db.delete(statusEvents).where(eq(statusEvents.id, e.id)).run();
    this.db.update(jobs).set({ status: 'done', outcome: move.outcome as Outcome | null, statusChangedAt: move.at, duplicateOf: of, checkAt: null, checkJson: null }).where(eq(jobs.id, id)).run();
    this.enqueuer.cancelJob(id);
    this.pointCopies(this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.duplicateOf, id)).all().map((r) => r.id), of);
    this.log.log({ event: 'copy-taken-back', jobId: id, of });
  }

  /** The still-open check's jobs (`id`: that one): in To decide, or a copy that waits to return, unarchived, with an http(s) link, no pasted text, no open apply run and no
   * closing ever (one moved back is never checked again). */
  private eligible(id?: number, copies = waitingCopies(this.db), from: Status = 'ingested') {
    return and(
      id === undefined ? undefined : eq(jobs.id, id), or(eq(jobs.status, from), inArray(jobs.id, copies.map((c) => c.id))), isNull(jobs.archivedAt), isNull(jobs.sourceText),
      or(like(jobs.url, 'http://%'), like(jobs.url, 'https://%')),
      notInArray(jobs.id, this.db.select({ id: statusEvents.jobId }).from(statusEvents).where(isNotNull(statusEvents.closedJson))),
      notInArray(jobs.id, this.db.select({ id: applyRuns.jobId }).from(applyRuns).where(inArray(applyRuns.state, [...APPLY_OPEN_STATES]))),
    );
  }

  /** Every eligible job with what the check needs of it, the longest unread first: `base` is its last check, else its newest done read,
   * else when it was added. Two statements, however many jobs. */
  checkable(): { id: number; url: string; title: string | null; base: number; check: JobCheck | null; readAt: number | null }[] {
    const where = this.eligible();
    const found = this.db.select().from(jobs).where(where).all();
    const reads = new Map(this.db.select({ jobId: runs.jobId, outputJson: runs.outputJson, finishedAt: runs.finishedAt }).from(runs).innerJoin(jobs, eq(jobs.id, runs.jobId))
      .where(and(where, eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(asc(runs.id)).all().map((r) => [r.jobId, r])); // later rows win
    return found.map((j) => {
      const read = reads.get(j.id);
      const readAt = read?.finishedAt?.getTime() ?? null;
      return { id: j.id, url: j.url, title: readOutput(read)?.positionTitle ?? null, base: j.checkAt?.getTime() ?? readAt ?? j.createdAt.getTime(), check: parseCheck(j.checkJson), readAt };
    }).sort((a, b) => a.base - b.base || a.id - b.id);
  }

  /** Stores what a read of `url` found, only while the check is on, the job still eligible and its link the one that was read; with `closed`
   * the job also moves to Done. All in one transaction. */
  saveCheck(id: number, url: string, check: JobCheck, closed?: ClosedReason): 'saved' | 'closed' | 'skipped' {
    return this.db.transaction(() => {
      if (this.profileRow().closedEveryHours === null) return 'skipped';
      const copies = waitingCopies(this.db);
      const copyOf = copies.find((c) => c.id === id)?.of;
      const j = this.db.select({ url: jobs.url }).from(jobs).where(this.eligible(id, copies)).get();
      if (j?.url !== url) return 'skipped';
      this.db.update(jobs).set({ checkAt: new Date(this.now()), checkJson: JSON.stringify(check) }).where(eq(jobs.id, id)).run();
      if (copyOf !== undefined) {
        // A closed copy stays aside and is not read again; one nobody could judge is tried at its next time. A page of a site with no closed rule
        // counts as open, as it does for a job in To decide.
        if (!closed && (check.result === 'open' || check.why === 'no-rule')) this.returnCopy(id, copyOf);
        return 'saved';
      }
      if (!closed) return 'saved';
      this.setStatus(id, 'done', 'system', { from: 'ingested', outcome: 'Abandoned', closed });
      return 'closed';
    }, { behavior: 'immediate' });
  }

  /** The first read found the post closed: true when the job went to Done as the still-open check closes one, through To decide, so its
   * events are the same. Not with the check off, nor for a copy that waits for its answer (markIngested leaves it), nor for a job the check
   * itself would leave alone. */
  private closeAtRead(id: number, closed: ClosedReason): boolean {
    const j = this.db.select().from(jobs).where(this.eligible(id, [], 'initialized')).get();
    if (!j || stoppedByFlag(j) || this.profileRow().closedEveryHours === null) return false;
    this.enqueuer.cancelJob(id); // a research asked for while the post was read
    this.markIngested(id);
    return this.saveCheck(id, j.url, { result: 'closed' }, closed) === 'closed';
  }

  /** The post of `of` closed and its copy `id` is open: the copy goes back into the steps it was stopped before, and the other copies of `of`
   * point at it. A copy the AI is sure is also another job stays aside, for that job; one it is less sure of comes back as a question. */
  private returnCopy(id: number, of: number): void {
    const j = this.job(id);
    const others = [...closedGroups(this.db)].filter(([x, a]) => a === of && x !== id).map(([x]) => x);
    // Nor one whose job is gone: a job typed by hand can be taken away again.
    const known = new Set(this.db.select({ id: jobs.id }).from(jobs).all().map((r) => r.id));
    const looks = this.looksOf(id).looks.filter((l) => l.id !== of && !others.includes(l.id) && known.has(l.id));
    const { asked } = settle(looks, { dismissed: dismissedOf(j), ...settleRows(this.db, id), held: null, aiMoved: false });
    const p = this.profileRow();
    const sure = asked.find((l) => p.dupAutoOn && aiSame(l) && l.confidence !== undefined && l.confidence >= p.dupAutoMin && !sameBoardOtherPosting(j.url, this.job(l.id).url));
    if (sure) {
      this.pointCopies([id], sure.id);
      this.log.log({ event: 'copy-stays', jobId: id, from: of, to: sure.id });
      return;
    }
    this.setStatus(id, 'initialized', 'system', { note: copy.closedPost.back, backFrom: of });
    // New again: its row says why it is back until it is opened
    this.db.update(jobs).set({ duplicateOf: asked[0]?.id ?? null, viewedAt: null }).where(eq(jobs.id, id)).run();
    this.pointCopies(others, id);
    if (!asked.length) this.carryOn(id, this.pipelineRuns(id));
    this.log.log({ event: 'copy-returned', jobId: id, from: of, others: others.length, asks: asked[0]?.id ?? null });
  }

  /** Flags `ids` against `to` in place of the job each is flagged against now. A moved copy already answered about that one stays answered (an answer row that is not
   * counted), so Filtered does not list it again. */
  private pointCopies(ids: number[], to: number): void {
    for (const id of ids) {
      const j = this.job(id);
      const from = j.duplicateOf;
      if (dismissedOf(j).includes(to) || dismissedOf(this.job(to)).includes(id)) continue; // the user said these two are not the same job
      this.db.update(jobs).set({ duplicateOf: to }).where(eq(jobs.id, id)).run();
      const m = movedCopy(this.db, id);
      const rows = m ? this.answersOn(id, m.runId) : [];
      const a = rows.find((r) => r.other === from);
      if (m && a && a.same !== false && !rows.some((r) => r.other === to)) writeDupAnswer(this.db, id, m.runId, null, a.at, to);
    }
  }

  /** The closings up to `upTo` were shown. Only forward, and never past now: a closing still to come is not seen. */
  markClosedSeen(upTo: string): void {
    const t = Date.parse(upTo);
    if (Number.isNaN(t)) throw new BadRequestException('Not a valid time.');
    const at = new Date(Math.min(t, this.now()));
    this.db.update(profile).set({ closedSeenAt: at }).where(and(eq(profile.id, 1), or(isNull(profile.closedSeenAt), lt(profile.closedSeenAt, at)))).run();
  }

  /** Why a closing closed. A stored value that cannot be read still lists the job, as gone (a warning). */
  private reasonOf(e: StatusEventRow): ClosedReason {
    const reason = parseReason(e.closedJson);
    if (!reason) this.log.warn({ event: 'closed-reason', jobId: e.jobId, eventId: e.id });
    return reason ?? { code: 'gone' };
  }

  /** The unanswered closings, newest first; `unseen` after `seenAt`. */
  private closedEntries(rows: JobRow[], newest: Map<number, StatusEventRow>, okd: Set<number | null>, seenAt: Date | null): ClosedEntry[] {
    return rows.flatMap((j) => {
      const e = newest.get(j.id);
      return unansweredClosing(j, e, okd) ? [{ jobId: j.id, eventId: e!.id, at: e!.at.toISOString(), reason: this.reasonOf(e!), unseen: !seenAt || e!.at > seenAt }] : [];
    }).sort((a, b) => b.eventId - a.eventId);
  }

  /** Another outcome, or another ending, for a job already Done; true when what the learner counts changed. `ending` undefined keeps the
   * stored one under the same outcome; a new outcome drops it. */
  private editOutcome(j: JobRow, outcome: Outcome, ending: Ending | null | undefined): boolean {
    const e = this.newestEvent(j.id);
    const was = e?.ending ?? null;
    const now = ending !== undefined ? ending : j.outcome === outcome ? was : null;
    const write = () => {
      if (j.outcome !== outcome) this.db.update(jobs).set({ outcome }).where(eq(jobs.id, j.id)).run();
      if (e && now !== was) this.db.update(statusEvents).set({ ending: now }).where(eq(statusEvents.id, e.id)).run();
    };
    if (e) return this.relearn(j.id, e.id, write);
    write();
    return false;
  }

  /** The note of the user's newest move to Done, added, changed or (blank) removed; its Undo is the same call with the old note. */
  setMoveNote(jobId: number, eventId: number, note: string): void {
    const changed = this.db.transaction(() => {
      this.job(jobId); // 404 before 409
      const last = this.newestEvent(jobId);
      if (!last || last.id !== eventId || !isUsersDone(last) || last.linkId !== null) throw new ConflictException('This job has moved since you opened it.');
      const text = note.trim() || null;
      if (text === last.note) return false;
      return this.relearn(jobId, eventId, () => this.db.update(statusEvents).set({ note: text }).where(eq(statusEvents.id, eventId)).run(), true);
    });
    if (changed) this.lessonsChanged();
  }

  /** Runs `write` and tells the learner when the note it counts changed though the event is old: a 'comment' rating row, holding the note
   * counted before (commentJobs takes its time and id, newLessons the id). Back at what the last learn run read (done, or still going; a
   * failed one read nothing), the rows since that run go, so a round trip nets 0 and the note keeps its old time. An Undo of the move
   * deletes the rows with the event.
   * A 'comment' row also marks an old move with no undo record and no pass signal as the user's, so only an edit of the note itself
   * (`editsNote`) writes one there: with `value` 0 (not counted before) and the words it replaced, which put back take the rows away. */
  private relearn(jobId: number, eventId: number, write: () => void, editsNote = false): boolean {
    // ponytail: reads every comment job twice per edit; fine for one user. Upgrade path: a job id filter on commentJobs.
    const counted = () => commentJobs(this.handle).find((c) => c.jobId === jobId)?.note ?? null;
    const words = () => this.db.select({ note: statusEvents.note, undo: statusEvents.undoJson }).from(statusEvents).where(eq(statusEvents.id, eventId)).get()!;
    const old = words();
    const marked = old.undo !== null || !!this.db.select({ id: ratingEvents.id }).from(ratingEvents)
      .where(and(eq(ratingEvents.statusEventId, eventId), inArray(ratingEvents.kind, ['pass', 'comment']), eq(ratingEvents.by, 'user'))).get();
    const before = counted();
    write();
    if (!marked && !editsNote) return false;
    // Written before `after` is read: the row is what marks such a move.
    const { id } = this.db.insert(ratingEvents)
      .values({ jobId, kind: 'comment', by: 'user', ...(marked ? { note: before } : { note: old.note?.trim() ?? '', value: 0 }), statusEventId: eventId, at: new Date(this.now()) })
      .returning({ id: ratingEvents.id }).get();
    const after = counted();
    if (!marked) return after !== null;
    if (after === before) {
      this.db.delete(ratingEvents).where(eq(ratingEvents.id, id)).run();
      return false;
    }
    const readTo = this.db.select({ id: learnRuns.maxEventId }).from(learnRuns).where(inArray(learnRuns.state, ['done', 'running'])).orderBy(desc(learnRuns.id)).get()?.id ?? 0;
    const since = and(eq(ratingEvents.jobId, jobId), eq(ratingEvents.kind, 'comment'), eq(ratingEvents.statusEventId, eventId), gt(ratingEvents.id, readTo));
    const read = this.db.select({ note: ratingEvents.note, value: ratingEvents.value }).from(ratingEvents).where(since).orderBy(asc(ratingEvents.id)).limit(1).get();
    if (read && read.note === (read.value === 0 ? words().note?.trim() ?? '' : after)) this.db.delete(ratingEvents).where(since).run();
    return true;
  }

  /** Ids of the snoozed, unarchived jobs whose wake time has come; a null wake time counts as due (a row from before the column) unless the job is snoozed with no wake date. A wake time wins over the flag. */
  dueSnoozed(now: number): number[] {
    return this.db.select({ id: jobs.id }).from(jobs)
      .where(and(eq(jobs.status, 'snoozed'), isNull(jobs.archivedAt), or(and(isNull(jobs.snoozeUntil), eq(jobs.snoozeForever, false)), lte(jobs.snoozeUntil, new Date(now)))))
      .all().map((r) => r.id);
  }

  /**
   * Moves a due snoozed job back to where it came from (Inbox if unknown), as the system: no signal, no undo. BEGIN IMMEDIATE and a
   * re-read inside it, so a user move, Change... or archive that got in first wins and this is a no-op (false).
   */
  wake(jobId: number): boolean {
    const moved = this.db.transaction((tx) => {
      const j = tx.select().from(jobs).where(eq(jobs.id, jobId)).get();
      if (!j || j.status !== 'snoozed' || j.archivedAt || (j.snoozeUntil && j.snoozeUntil.getTime() > this.now()) || (j.snoozeForever && !j.snoozeUntil)) return null;
      const to = this.newestEvent(jobId)?.fromStatus ?? 'ingested';
      this.setStatus(jobId, to as Status, 'system', { note: SNOOZE_WAKE_NOTE });
      return to;
    }, { behavior: 'immediate' });
    if (moved) this.log.log({ event: 'snooze-wake', id: jobId, from: 'snoozed', to: moved });
    return moved !== null;
  }

  /**
   * The agent's send the user confirmed (its run created at `since`): the user's answer says it went, so a pass recorded
   * since then is dropped; the job gets an applied signal only when it has none (exactly one); from the Inbox or Done it
   * moves to Applied, a job in Applied or past it keeps its status.
   */
  agentApplied(jobId: number, since: Date): void {
    this.db.transaction(() => {
      this.db.delete(ratingEvents).where(and(eq(ratingEvents.jobId, jobId), eq(ratingEvents.kind, 'pass'), gte(ratingEvents.at, since))).run();
      const none = !this.db.select().from(ratingEvents).where(and(eq(ratingEvents.jobId, jobId), eq(ratingEvents.kind, 'applied'))).get();
      const j = this.job(jobId);
      // Snoozed from the Inbox, the send still went out: Applied, which also clears the wake time that would return it to To decide.
      // Snoozed from Applied or later keeps its snooze (and its place).
      if (j.status === 'ingested' || j.status === 'done' || (j.status === 'snoozed' && this.newestEvent(jobId)?.fromStatus === 'ingested')) this.setStatus(jobId, 'applied', 'user', { agentSignal: none });
      // The other branch moves the job through setStatus, which resolves its own weights for its signal: one resolve per call.
      else if (none) this.signal(jobId, 'applied', this.newestEvent(jobId)?.id ?? null, 'agent', this.rules());
    });
    this.lessonsChanged();
  }

  /** The only path to `ingested`. Synchronous, so the check and the move cannot interleave with a user move. */
  markIngested(jobId: number): void {
    const j = this.job(jobId);
    if (j.status !== 'initialized' || stoppedByFlag(j)) return;
    this.setStatus(jobId, 'ingested', 'system');
    // A copy whose steps had all run by the user's answer: no run ends after it, so this lets its owed decision be made.
    queueMicrotask(() => {
      for (const fn of this.ingestedHooks) fn();
    });
  }

  /** `notesWas`: the note the writer started from. Another one stored now is someone else's newer words: refused, unless it is these words.
   * `from: 'ingested'`: the follow-up was set from a page that shows the job in To decide. */
  patch(jobId: number, p: { notes?: string; notesWas?: string; archived?: boolean; followUpOn?: string | null; followUpReason?: string; from?: 'ingested' }): void {
    const wasArchived = this.db.transaction(() => {
      let j = this.job(jobId);
      // Up next leaves out Done and archived jobs, so a follow-up set there would never remind; clearing one is still allowed.
      if (p.followUpOn != null || p.followUpReason !== undefined) {
        if (p.archived ?? j.archivedAt) throw new BadRequestException('Restore the job first.');
        // Set from a page that still shows the job in To decide, like a move from there: a closing nobody has answered is taken as if it
        // had not landed (a refusal below rolls that back too). From anywhere else the job stays finished.
        if (p.from === 'ingested') j = this.reopen(j);
        if (j.status === 'done') throw new BadRequestException('A finished job has no follow-up. Move it out of Finished first.');
      }
      if (p.notes !== undefined && p.notesWas !== undefined && ![p.notesWas, p.notes].includes(j.notes ?? '')) throw new ConflictException(copy.notesClash);
      const set: Partial<JobRow> = {};
      if (p.notes !== undefined) set.notes = p.notes;
      if (p.followUpOn !== undefined) set.followUpOn = p.followUpOn;
      // A reason belongs to a date: clearing the date drops it, and there is none to give without one.
      const on = p.followUpOn === undefined ? j.followUpOn : p.followUpOn;
      if (p.followUpReason !== undefined && on === null) throw new BadRequestException('Set a follow-up date first');
      if (p.followUpReason !== undefined || on === null) set.followUpReason = p.followUpReason || null;
      if (p.archived !== undefined) set.archivedAt = p.archived ? (j.archivedAt ?? new Date(this.now())) : null;
      if (Object.keys(set).length) this.db.update(jobs).set(set).where(eq(jobs.id, jobId)).run();
      // A follow-up the user changed is theirs: undoing "I applied" no longer takes it back with the move. Put back as the move set it (the
      // edit's own Undo), it is the move's again.
      if (p.followUpOn !== undefined || p.followUpReason !== undefined) this.markFollowUp(jobId);
      // An archived job must never hold an AI slot; restoring resumes what archive cut.
      if (p.archived) {
        this.enqueuer.cancelJob(jobId);
      } else if (p.archived === false && j.archivedAt) {
        this.enqueuer.resumeJob(jobId);
      }
      return j.archivedAt;
    });
    if (p.archived && !wasArchived) this.leftInbox(jobId);
  }

  private markFollowUp(jobId: number): void {
    const now = this.job(jobId);
    for (const e of this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).all()) {
      let on: unknown;
      try { on = JSON.parse(e.undoJson ?? 'null')?.setOn; } catch { /* unreadable: not the move's */ }
      const mine = typeof on === 'string' && now.followUpOn === on && now.followUpReason === copy.followUpDefault;
      if (mine !== e.followUpSet) this.db.update(statusEvents).set({ followUpSet: mine }).where(eq(statusEvents.id, e.id)).run();
    }
  }

  /** The looks an answer acts on: a running match's progress, else the newest done match since the read (a moved copy: its move run's). The
   * flag is always among them (a legacy row, or a flag no match listed). `runId`: the run an answer row goes on (the one whose looks these are), null with
   * none since the read. `live`: a match is queued or running, so an answer writes the flag only. `judging`: the looks are a running match's progress.
   * `from`: the job's rows when the caller holds them (the list reads none per job). */
  looksOf(jobId: number, from?: { j: JobRow; rs: RunRow[]; moved: { runId: number } | null }): { looks: Look[]; runId: number | null; live: boolean; judging: boolean; capped: boolean } {
    const { j, rs, moved } = from ?? { j: this.job(jobId), rs: this.pipelineRuns(jobId), moved: movedCopy(this.db, jobId) };
    const flag = j.duplicateOf;
    const open = rs.filter((r) => r.kind === 'match' && (r.state === 'queued' || r.state === 'running')).at(-1);
    const o = judgedOutput(rs, moved);
    const progress = !moved && open ? this.enqueuer.progress(open.id) : undefined;
    const looks = progress || o?.looks || [];
    return {
      looks: flag === null || looks.some((l) => l.id === flag) ? looks : [...looks, lookOf(o, flag) ?? titleLook(flag)],
      // the run whose looks the card shows: a queued run lists none yet, and its output leaves out every job answered before it ran
      runId: moved?.runId ?? (progress ? open!.id : sinceRead(rs, 'match')?.id ?? open?.id ?? sinceRead(rs, 'match', true)?.id) ?? null,
      live: !!open,
      judging: !!progress,
      capped: !!o?.capped,
    };
  }

  /** `settleRows`, from the index. */
  private indexRows(j: JobRow, idx: CopyIndex): { flaggingMe: number[]; closed: Set<number> } {
    return { flaggingMe: [...(idx.copiesOf.get(j.id) ?? []), ...(idx.notSame.get(j.id) ?? [])], closed: idx.closed };
  }

  /** The looks as a card shows them: each look's job in place of its id (one whose job or read is gone is left out), whether the user
   * dismissed it or said Same (and until when its Undo is taken), whether a Same is taken on it, and how many of this post's skills its
   * newest read lists. */
  private cardLooks(j: JobRow, post: ParseOutput | null, rs: RunRow[], moved: { runId: number; listed: boolean } | null, idx: CopyIndex, last: StatusEventRow | null | undefined): Pick<JobSummary, 'looks' | 'lookProgress' | 'lookCapped'> {
    const { looks, runId, judging, capped } = this.looksOf(j.id, { j, rs, moved });
    const dismissed = dismissedOf(j);
    const mine = [...new Set(post?.technologies?.map(skillKey))];
    const rows = this.indexRows(j, idx);
    const can = this.sameable(j, looks, !!moved?.listed, rows);
    const answers = idx.answers.get(j.id) ?? [];
    const other = (a: (typeof answers)[number]) => a.otherId ?? matchOutput(rs.find((r) => r.id === a.runId))?.copyOf ?? null;
    const differ = this.differentable(j, looks, last, answers.filter((a) => a.runId === runId && isSame(a)).map(other), rows);
    // The newest answer about a look, which a moved copy's "You said Same" reads and an Undo of Different takes back: on a moved copy the newest on its move run (`undoDupAnswer`'s), else the newest about the
    // look (`answersAbout`'s rule).
    const about = (id: number) => answers.find((a) => (!moved || a.runId === moved.runId) && other(a) === id);
    const views = looks.flatMap(({ id, ...look }) => {
      const o = idx.jobs.get(id);
      const job = o && this.jobRef(o, idx);
      if (!job) return [];
      const theirs = new Set(readOutput(newestDone(idx.runs.get(id) ?? [], 'read'))?.technologies?.map(skillKey));
      const last = moved && !dismissed.includes(id) ? about(id) : undefined;
      const said = last && isSame(last) ? last.at : undefined;
      const different = dismissed.includes(id) ? about(id) : undefined;
      const at = said ?? (different?.same === false ? different.at : undefined);
      return [{ ...look, job, dismissed: dismissed.includes(id), ...(!dismissed.includes(id) && rows.flaggingMe.includes(id) && { answeredThere: true as const }), ...(said && { same: true as const }), ...(at && { undoUntil: new Date(at.getTime() + UNDO_WINDOW).toISOString() }),
        ...(can.includes(id) && { canSame: true as const }), ...(differ.includes(id) && { canDifferent: true as const }), skills: { shared: mine.filter((k) => theirs.has(k)).length, total: mine.length } }];
    });
    return {
      looks: views,
      ...(judging && { lookProgress: { done: views.filter((l) => l.verdict !== null).length, of: views.length } }),
      ...(capped && { lookCapped: true as const }),
    };
  }

  /** "Same" on a copy waiting in Needs your attention, about the flag or another look still asked (else 409): moves it to Done as a duplicate
   * of that job and, when its newest match looked at it, records a counted same=true answer so the AI check learns. All or nothing. Undo
   * is undoMove with the returned eventId. `into`: the job the link is now under, the root of the one named. */
  sameCopy(jobId: number, other?: number): { eventId: number; into: JobRef } {
    const j = this.job(jobId);
    if (j.archivedAt) throw new BadRequestException('Restore the job first');
    if (!stoppedByFlag(j)) throw new BadRequestException('This job is not a copy waiting for you');
    return this.db.transaction(() => {
      const target = other ?? j.duplicateOf!;
      if (!this.sameable(j, this.looksOf(jobId).looks, false).includes(target)) throw new ConflictException(copy.copies.listChanged);
      this.db.update(jobs).set({ duplicateOf: target }).where(eq(jobs.id, jobId)).run();
      const eventId = this.setStatus(jobId, 'done', 'user', { outcome: 'Abandoned', note: 'duplicate' }).eventId!;
      const said = sinceRead(this.pipelineRuns(jobId), 'match');
      if (said && lookOf(matchOutput(said), target) && !this.answersOn(jobId, said.id).some((a) => a.other === target)) {
        writeDupAnswer(this.db, jobId, said.id, true, this.db.select().from(statusEvents).where(eq(statusEvents.id, eventId)).get()!.at, target);
      }
      this.enqueuer.cancelJob(jobId); // I10: nothing queued or running for the copy goes on, as for the AI's own move
      return { eventId, into: this.rootRef(rootOf(this.handle, target)) }; // the named job may itself be folded, and so hidden
    });
  }

  /** "Not the same job", on the looks `others` (none: the flag, only while it is the one look asked or open): dismisses each pair, records a counted
   * same=false answer for it, and moves or clears the flag (`settle`); a stopped copy with nothing left to ask carries on. No match is ever
   * queued. A job blocked with no flag dismisses its blocking job. Ids not open (`differentable`) are skipped; none left is a 409. Given
   * `others`, returns those it dismissed: the only ones its Undo may name, as a skipped one may carry another window's answer. */
  notDuplicate(jobId: number, others?: number[]): { others: number[] } | void {
    const m = movedCopy(this.db, jobId); // a copy the AI moved (outcome still its own): the answer is the same button's other path
    if (m) return this.dupAnswer(jobId, false, m.eventId, others);
    return this.answerDifferent(jobId, others);
  }

  private answerDifferent(jobId: number, others: number[] | undefined): { others: number[] } | void {
    const j = this.job(jobId);
    if (j.archivedAt) throw new BadRequestException('Restore the job first');
    // Finished by the user's Same (another surface, another tab): that answer is undone first.
    const last = this.newestEvent(jobId);
    if (finishedSame(j, last)) throw new ConflictException(copy.copies.listChanged);
    const { looks, runId, live } = this.looksOf(jobId);
    const rows = settleRows(this.db, jobId);
    // The flag stays answerable when its job closed since: nothing else could take it off.
    const open = this.openLooks(jobId, looks, dismissedOf(j), [j.duplicateOf], rows);
    const can = this.differentable(j, looks, last, runId === null ? [] : this.answersOn(jobId, runId).filter(isSame).map((a) => a.other), rows);
    if (!others && j.duplicateOf === null) {
      const blocking = this.appliedCopy(j, this.copyIndex())?.id;
      if (blocking !== undefined) return this.dismissPairs(j, looks, [blocking], null, live); // no look was shown, so no answer row
      if (!open.length) throw new BadRequestException('This job is not marked as a possible duplicate');
    }
    // no body (a tab from before the card named its jobs): the flag, when no other look is asked about or none is open beside it
    const alone = open.length === 1 || onlyAsked(this.settled(j, looks, dismissedOf(j), false, [j.duplicateOf], rows), j.duplicateOf);
    const named = others ?? (alone ? [j.duplicateOf] : []);
    const ids = can.filter((id) => named.includes(id));
    // Never a Different beside a Same about the same job, alone or among others: a moved copy answered Same takes its Undo first.
    if (!ids.length || open.some((l) => named.includes(l.id) && !can.includes(l.id))) throw new ConflictException(copy.copies.listChanged);
    this.dismissPairs(j, looks, ids, runId, live);
    return others && { others: ids };
  }

  private dismissPairs(j: JobRow, looks: Look[], ids: number[], runId: number | null, live: boolean): void {
    this.db.transaction(() => {
      const notDuplicates = [...dismissedOf(j), ...ids];
      const move = movedCopy(this.db, j.id);
      const moved = move !== null;
      const settled = this.settled(j, looks, notDuplicates, moved, [j.duplicateOf]);
      // an answered copy keeps the job the user confirmed: a Different about another look never asks again
      const kept = move ? this.confirmed(j.id, move.runId, notDuplicates) : null;
      const flag = kept ?? settled.flag?.id ?? null;
      const status = kept === null ? settled.status : 'moved';
      // A moved copy with nothing left to ask goes back, before its rows are written: `applyAgain(off)` takes the rows no older than this event.
      if (moved && status === 'carried') this.setStatus(j.id, 'initialized', 'system');
      const at = new Date(this.now());
      this.db.update(jobs).set({ duplicateOf: flag, notDuplicates, notDuplicateOf: null }).where(eq(jobs.id, j.id)).run();
      if (runId !== null) for (const id of ids) writeDupAnswer(this.db, j.id, runId, false, at, id);
      // on a known post the answer also says this link is no post of its owner (backlog 85)
      for (const l of looks) if (l.via === 'post' && ids.includes(l.id)) markAnswerRemoved(this.db, l.id, j.urlKey, at);
      // A flag ended the chain at the match (a waiting copy, or an Inbox job's re-read): with none left it goes on, as a moved copy that went
      // back does. A Done job gets no AI work.
      if (!live && status === 'carried' && (moved || (j.status !== 'done' && j.duplicateOf !== null))) this.carryOn(j.id, this.pipelineRuns(j.id));
    });
  }

  /** "Different job" on a folded copy (backlog 289): it is a job of its own again, its check carried on, with one counted Different about
   * the job it was flagged against. The flag is cleared here and not through `settle`, which would ask about the next look or keep a
   * confirmed one; every job it could fold into is dismissed, save the copies flagged against it, which now fold into it. */
  unfold(jobId: number): { eventId: number } {
    return this.db.transaction(() => {
      const was = this.job(jobId);
      const folds = foldsOf(this.handle);
      const fold = folds.get(jobId);
      if (!fold) throw new ConflictException(copy.copies.listChanged);
      const { looks, runId, live } = this.looksOf(jobId);
      const dismissed = dismissedOf(was);
      const rows = settleRows(this.db, jobId);
      const asked = this.settled(was, looks, dismissed, true, [], rows).asked.map((l) => l.id);
      const group = [fold.root, ...[...folds].filter(([, f]) => f.root === fold.root).map(([id]) => id)];
      const ids = [...new Set([fold.of, ...group, ...asked])].filter((id) => id !== jobId && !dismissed.includes(id) && (id === fold.of || (!rows.flaggingMe.includes(id) && !foldsThrough(folds, id, jobId)))); // a copy that folds in through this job stays with it
      const eventId = this.setStatus(jobId, 'initialized', 'system').eventId!;
      const { at } = this.db.select({ at: statusEvents.at }).from(statusEvents).where(eq(statusEvents.id, eventId)).get()!;
      const lastAnswer = () => this.db.select({ id: sql<number>`coalesce(max(${duplicateAnswers.id}), 0)` }).from(duplicateAnswers).get()!.id;
      const run = runId === null ? undefined : this.db.select().from(runs).where(eq(runs.id, runId)).get();
      let answer: number | null = null;
      if (run && lookOf(matchOutput(run), fold.of)) {
        writeDupAnswer(this.db, jobId, run.id, false, at, fold.of);
        answer = lastAnswer();
      }
      // a known post's owner loses this link; only a live row is taken, so the Undo gives back no other removal
      const posts = looks.filter((l) => l.via === 'post' && ids.includes(l.id)).map((l) => l.id)
        .filter((owner) => this.db.select({ id: jobPosts.id }).from(jobPosts).where(and(eq(jobPosts.jobId, owner), eq(jobPosts.urlKey, was.urlKey), isNull(jobPosts.removedAt))).get());
      for (const owner of posts) markAnswerRemoved(this.db, owner, was.urlKey, at);
      const notDuplicates = [...dismissed, ...ids];
      this.db.update(jobs).set({ duplicateOf: null, notDuplicates, notDuplicateOf: null }).where(eq(jobs.id, jobId)).run();
      const record: z.input<typeof UnfoldRecord> = { unfold: {
        outcome: was.outcome!, at: was.statusChangedAt.getTime(), of: was.duplicateOf!, notDuplicates: was.notDuplicates, notDuplicateOf: was.notDuplicateOf,
        dismissed: notDuplicates, posts, answer, lastAnswer: lastAnswer(), client: was.clientOverride, text: was.sourceText,
        checkAt: was.checkAt?.getTime() ?? null, checkJson: was.checkJson,
        followUpOn: was.followUpOn, followUpReason: was.followUpReason, noAdjust: was.noAdjust,
      } };
      this.db.update(statusEvents).set({ undoJson: JSON.stringify(record) }).where(eq(statusEvents.id, eventId)).run();
      if (!live) this.carryOn(jobId, this.pipelineRuns(jobId)); // a running match carries it on when it ends
      return { eventId };
    });
  }

  /** Undo of `unfold`: only while every later event is the app's own (the job reached To decide, or was dismissed there for its score)
   * and the user has done nothing with the job since. The job is a folded copy again, as the record has it. */
  undoUnfold(jobId: number, eventId: number): void {
    this.db.transaction(() => {
      const refused = () => new BadRequestException(copy.rejected.undoRefused);
      const j = this.job(jobId);
      const [first, ...later] = this.db.select().from(statusEvents).where(and(eq(statusEvents.jobId, jobId), gte(statusEvents.id, eventId))).orderBy(asc(statusEvents.id)).all();
      if (first?.id !== eventId || !isUnfold(first)) throw refused();
      const u = UnfoldRecord.parse(JSON.parse(first.undoJson!)).unfold;
      if (this.now() - first.at.getTime() > UNDO_WINDOW) throw new BadRequestException('Too late to undo that.');
      const apps = later.every((e) => (e.fromStatus === 'initialized' && e.toStatus === 'ingested') || (e.fromStatus === 'ingested' && e.toStatus === 'done' && e.dismissScore !== null));
      const any = (table: typeof chatMessages | typeof rounds) => !!this.db.select({ id: table.id }).from(table).where(eq(table.jobId, jobId)).get();
      const theirs = j.outcome !== (later.at(-1) ?? first).outcome // an outcome edit on a Done job writes no event
        || j.archivedAt !== null || j.applyAgainAt !== null || !!j.notes?.trim()
        || j.followUpOn !== u.followUpOn || j.followUpReason !== u.followUpReason || (j.noAdjust && !u.noAdjust) || j.clientOverride !== u.client || j.sourceText !== u.text
        || String(dismissedOf(j)) !== String(u.dismissed)
        || any(chatMessages) || any(rounds) || this.hasResume(jobId)
        || !!this.db.select({ id: ratingEvents.id }).from(ratingEvents).where(and(eq(ratingEvents.jobId, jobId), eq(ratingEvents.by, 'user'), inArray(ratingEvents.kind, RATED_KINDS))).get()
        || !!this.db.select({ id: applyRuns.id }).from(applyRuns).where(and(eq(applyRuns.jobId, jobId), gte(applyRuns.createdAt, first.at))).get()
        || !!this.db.select({ id: duplicateAnswers.id }).from(duplicateAnswers).where(and(eq(duplicateAnswers.jobId, jobId), gt(duplicateAnswers.id, u.lastAnswer))).get()
        || !!this.db.select({ id: jobPosts.id }).from(jobPosts).where(and(eq(jobPosts.jobId, jobId), inArray(jobPosts.removedBy, ['person', 'both']), gte(jobPosts.removedAt, first.at))).get();
      if (!apps || theirs) throw refused();
      this.db.delete(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).run(); // only a deleted one's: with it the copy would not fold again
      for (const owner of u.posts) clearAnswerRemoved(this.db, owner, j.urlKey);
      if (u.answer !== null) this.db.delete(duplicateAnswers).where(eq(duplicateAnswers.id, u.answer)).run();
      this.db.delete(statusEvents).where(and(eq(statusEvents.jobId, jobId), gte(statusEvents.id, eventId))).run();
      this.db.update(jobs).set({ duplicateOf: u.of, status: 'done', outcome: u.outcome, statusChangedAt: new Date(u.at), notDuplicates: u.notDuplicates, notDuplicateOf: u.notDuplicateOf,
        checkAt: u.checkAt === null ? null : new Date(u.checkAt), checkJson: u.checkJson })
        .where(eq(jobs.id, jobId)).run();
      this.enqueuer.cancelJob(jobId);
    });
  }

  /** For each job of `others`, the newest answer row about it, on any run: the one that counts. */
  private answersAbout(jobId: number, others: number[]) {
    const all = this.db.select({ id: duplicateAnswers.id, at: duplicateAnswers.at, same: duplicateAnswers.same, otherId: duplicateAnswers.otherId, runId: duplicateAnswers.runId, output: runs.outputJson })
      .from(duplicateAnswers).innerJoin(runs, eq(runs.id, duplicateAnswers.runId)).where(eq(duplicateAnswers.jobId, jobId)).orderBy(desc(duplicateAnswers.id)).all();
    return others.map((id) => ({ id, row: all.find((a) => (a.otherId ?? copyOfOutput(a.output)) === id) }));
  }

  /** Undo of `notDuplicate`: takes back the dismissal and answer of each of `others` and settles the flag again, in any order. An id that
   * is no dismissed Different is skipped (a look closed mid-answer got none); none left is a 409. A copy stopped by it again leaves the Inbox it reached since the answer and loses its queued steps; a queued match stays; a running one is restarted with its verdicts reused.
   * One an unfold wrote is that unfold's Undo (`undoUnfold`). A dismissal with no answer row (a job blocked with no flag, or none of its matches since the read) is undone from the dismissed list
   * alone. Only while the job has done no more than reach the Inbox, and no application may have gone out since. */
  undoNotDuplicate(jobId: number, others: number[]): void {
    // What an unfold wrote is taken back by its own Undo: here the job would be left a flagged copy waiting.
    const unfold = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(asc(statusEvents.id)).all().filter(isUnfold).at(-1);
    if (unfold) {
      const u = UnfoldRecord.parse(JSON.parse(unfold.undoJson!)).unfold;
      const before = dismissedOf(u);
      if (others.some((id) => u.dismissed.includes(id) && !before.includes(id))) return this.undoUnfold(jobId, unfold.id);
    }
    let back = false;
    this.db.transaction(() => {
      const j = this.job(jobId);
      const [last, prior] = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(2).all();
      const arrived = j.status === 'ingested' && last?.fromStatus === 'initialized' && last.undoJson === null && !!prior;
      if (j.archivedAt || j.applyAgainAt !== null || !(arrived || j.status === 'initialized')) throw new BadRequestException(copy.rejected.undoRefused);
      const dismissed = dismissedOf(j);
      const undone = this.answersAbout(jobId, [...new Set(others)]).filter((u) => dismissed.includes(u.id) && (!u.row || u.row.same === false));
      if (!undone.length) throw new ConflictException(copy.copies.listChanged);
      for (const { row } of undone) {
        const answered = row?.at ?? (arrived ? last.at : null);
        if (answered && this.now() - answered.getTime() > UNDO_WINDOW) throw new BadRequestException('Too late to undo that.');
      }
      if (arrived) this.refuseIfMaySent(jobId, last.at); // applying takes the Inbox: a job not there since the answer had no run
      const { looks: shown, live, judging } = this.looksOf(jobId);
      const looks = this.restoreLooks(jobId, shown, undone);
      const kept = dismissed.filter((id) => !undone.some((u) => u.id === id));
      const { flag } = this.settled(j, looks, kept, false, [j.duplicateOf, ...undone.map((u) => u.id)]);
      // an Inbox job that was already there when every answer taken back was given stays there
      back = !live && !!flag && arrived && undone.some((u) => !u.row || u.row.at <= last.at);
      this.db.update(jobs).set({ duplicateOf: flag?.id ?? null, notDuplicates: kept.length ? kept : null, notDuplicateOf: null,
        ...(back && { status: 'initialized' as const, statusChangedAt: prior.at }) }).where(eq(jobs.id, jobId)).run();
      for (const { id, row } of undone) {
        if (row) this.db.delete(duplicateAnswers).where(eq(duplicateAnswers.id, row.id)).run();
        clearAnswerRemoved(this.db, id, j.urlKey);
      }
      if (back) this.db.delete(statusEvents).where(eq(statusEvents.id, last.id)).run();
      if (!live && flag && (back || j.status === 'initialized')) this.supersedeQueued(jobId, ['screen', 'research', 'score', 'posts']);
      // A running pass lists no job dismissed when it started and settles on its own list: a new one takes its place, verdicts reused.
      if (judging) this.enqueuer.enqueue(jobId, 'match');
    });
    if (back) this.leftInbox(jobId);
  }

  /** `looks` with every look of `undone` a later match left out (it skips dismissed jobs), read from the answer's own run, else the newest
   * done match of this read that holds it, and put back in that run's order. They are written into the newest done match too, so the card lists them again. A look no run of this read holds is
   * a title look in front. */
  private restoreLooks(jobId: number, looks: Look[], undone: { id: number; row?: { runId: number; output: string | null } }[]): Look[] {
    const rs = this.pipelineRuns(jobId);
    const run = sinceRead(rs, 'match');
    const output = matchOutput(run);
    const read = newestDone(rs, 'read')?.id ?? 0;
    const all = [...looks];
    const stored = output?.looks && [...output.looks];
    const put = (into: Look[], l: Look, order: number[]) => {
      if (into.some((x) => x.id === l.id)) return;
      const rank = (id: number) => (order.includes(id) ? order.indexOf(id) : order.length); // a job the answer's run never saw comes after
      const at = into.findIndex((x) => rank(x.id) > rank(l.id));
      into.splice(at < 0 ? into.length : at, 0, l);
    };
    for (const { id, row } of undone) {
      if (all.some((l) => l.id === id)) continue;
      let from = row?.runId ?? 0;
      let source = matchOf(row?.output ?? null);
      if (!lookOf(source, id)) { // an answer given during a pass an Undo cut: that run has no output
        const had = [...rs].reverse().find((r) => r.kind === 'match' && r.state === 'done' && r.id > read && lookOf(matchOutput(r), id));
        if (had) [from, source] = [had.id, matchOutput(had) ?? undefined];
      }
      const look = lookOf(source, id);
      if (!look) { all.unshift(titleLook(id)); continue; }
      const order = source!.looks?.map((l) => l.id) ?? [id]; // a row stored before looks has the one: in front
      put(all, look, order);
      if (stored && from > read) put(stored, look, order); // a verdict on an older read is never kept as this one's
    }
    if (stored && stored.length > output!.looks!.length) {
      const checked = stored.filter((l) => l.verdict !== null).map((l) => l.id);
      this.db.update(runs).set({ outputJson: JSON.stringify({ ...output, looks: stored, checked }) }).where(eq(runs.id, run!.id)).run();
    }
    return all;
  }

  private supersedeQueued(jobId: number, kinds: RunKind[]): void {
    this.db.update(runs).set({ state: 'superseded', finishedAt: new Date(this.now()) })
      .where(and(eq(runs.jobId, jobId), eq(runs.state, 'queued'), inArray(runs.kind, kinds))).run();
  }

  /** Apply anyway (on) and its Undo (off): on carries a stopped copy on once, never through the judge; off
   * blocks again and cancels the carry-on step while it is queued (the queued pipeline runs of a job the flag stops, which is a flagged
   * job not yet in the Inbox; any other job keeps its queue). On needs something to override: a flag, an applied copy or a recorded applied-before stop. */
  applyAgain(jobId: number, on: boolean): void {
    const m = movedCopy(this.db, jobId);
    if (m && on) return void this.dupAnswer(jobId, true, m.eventId);
    if (!on) { // off on a job whose newest event is an answer's done -> initialized is that answer's Undo, never today's off
      const [last, before] = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, jobId)).orderBy(desc(statusEvents.id)).limit(2).all();
      if (last?.fromStatus === 'done' && last.toStatus === 'initialized' && last.backFrom === null && !isUnfold(last) && before?.dupRun != null) {
        return this.undoDupAnswer(jobId, before.id, this.differentSince(jobId, before.dupRun, last.at));
      }
    }
    const j = this.job(jobId);
    if (j.archivedAt) throw new BadRequestException('Restore the job first');
    if (on === (j.applyAgainAt !== null)) return;
    if (on && j.duplicateOf === null && !this.appliedCopy(j, this.copyIndex()) && !this.stoppedAppliedBefore(jobId)) throw new BadRequestException('Nothing to re-apply: this job has no possible duplicate');
    this.db.transaction(() => {
      this.db.update(jobs).set({ applyAgainAt: on ? new Date(this.now()) : null }).where(eq(jobs.id, jobId)).run();
      if (on && j.duplicateOf !== null) this.carryOn(jobId, this.pipelineRuns(jobId)); // a stopped copy, or an Inbox job whose re-read the judge flagged
      if (!on && stoppedByFlag({ ...j, applyAgainAt: null })) { // only a job the flag stops again: a normal chain blocked via blockedBy keeps its queue
        this.supersedeQueued(jobId, ['match', 'screen', 'research', 'score', 'posts']);
      }
    });
  }

  /** The job's newest apply run recorded `appliedBefore`: the runner's stop (a landed page another applied job already used) names a
   * job the flag and the key never did, so Apply anyway has something to override. An unreadable record counts as none. */
  private stoppedAppliedBefore(jobId: number): boolean {
    const r = this.db.select({ json: applyRuns.fieldsJson }).from(applyRuns).where(eq(applyRuns.jobId, jobId)).orderBy(desc(applyRuns.id)).limit(1).get();
    try {
      return typeof (JSON.parse(r?.json ?? 'null') as RunJson | null)?.appliedBefore === 'number';
    } catch {
      return false;
    }
  }

  /** The resume step, or the Inbox when every step already ran (a score that finished under the side-path guard). Nothing while a
   * step of the chain is queued or running: that step carries the chain on, and queueing its kind again would supersede it. */
  private carryOn(jobId: number, pipeline: RunRow[]): void {
    const steps = carrySteps(pipeline);
    // Before the steps: a research among them supersedes it and queues its own.
    if (postsOwed(this.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all())) this.enqueuer.enqueue(jobId, 'posts');
    if (steps === null) this.markIngested(jobId);
    else for (const k of steps) this.enqueuer.enqueue(jobId, k, undefined, carryIntent(pipeline, k));
  }

  /** The job a flagged copy names, whatever its status (copies are never released); null while it has no readable read. */
  private duplicateOf(j: JobRow, idx?: CopyIndex): JobSummary['duplicateOf'] {
    if (j.duplicateOf === null) return null;
    const o = idx ? idx.jobs.get(j.duplicateOf) : this.db.select().from(jobs).where(eq(jobs.id, j.duplicateOf)).get();
    return o ? this.jobRef(o, idx) : null;
  }

  /** Another job as the user knows it: its resolved company, that company's source and the posters, as the job's own summary has them (the
   * web names it in a sentence from these), and its title; null while it has no readable read. `idx`: take its runs, events and applied
   * date from the index (the copy index) instead of reading them. */
  private jobRef(o: JobRow, idx?: CopyIndex): JobRef | null {
    const rs = idx ? (idx.runs.get(o.id) ?? []) : this.pipelineRuns(o.id);
    const post = barePosters(readOutput(newestDone(rs, 'read')));
    if (!post) return null;
    const c = companyOf(post, rs, typedRead(o.byHand, rs));
    const events = idx ? (idx.events.get(o.id) ?? []) : this.db.select().from(statusEvents).where(eq(statusEvents.jobId, o.id)).orderBy(asc(statusEvents.id)).all();
    const applied = idx ? (idx.applied.get(o.id) ?? null) : (appliedOf(this.db, [o.id]).get(o.id) ?? null);
    return { id: o.id, company: c.name, companySource: c.source, via: viaOf(post, rs), url: o.url, status: o.status as Status, archived: o.archivedAt !== null, title: post.positionTitle,
      history: historyOf(o, events, applied, rs) };
  }

  /** The index is a pure function of the rows, so it is kept while they are unchanged (`rowsKey`); one built inside an open transaction
   * is never kept. */
  private copyCache?: { key: string; idx: CopyIndex };
  private copyIndex(): CopyIndex {
    const { sqlite } = this.handle;
    const key = rowsKey(sqlite);
    if (this.copyCache?.key === key) return this.copyCache.idx;
    const idx = this.buildCopyIndex();
    this.copyCache = sqlite.inTransaction ? undefined : { key, idx };
    return idx;
  }

  private buildCopyIndex(): CopyIndex {
    const idx: CopyIndex = { jobs: new Map(), runs: new Map(), events: new Map(), applied: new Map(), role: new Map(), byRole: new Map(), company: new Map(), byCompany: new Map(), copiesOf: new Map(), notSame: new Map(), closed: closedJobIds(this.db), answers: new Map() };
    for (const j of this.db.select().from(jobs).orderBy(asc(jobs.id)).all()) idx.jobs.set(j.id, j);
    for (const r of this.db.select().from(runs).orderBy(asc(runs.id)).all()) if (isPipelineKind(r.kind)) push(idx.runs, r.jobId, r);
    for (const e of this.db.select().from(statusEvents).orderBy(asc(statusEvents.id)).all()) push(idx.events, e.jobId, e);
    for (const { jobId, ...a } of this.db.select({ jobId: duplicateAnswers.jobId, runId: duplicateAnswers.runId, otherId: duplicateAnswers.otherId, same: duplicateAnswers.same, at: duplicateAnswers.at })
      .from(duplicateAnswers).orderBy(desc(duplicateAnswers.id)).all()) push(idx.answers, jobId, a);
    const signals = new Map<number, ApplySignal[]>();
    for (const { jobId, ...a } of openForms(this.db)) push(signals, jobId, a);
    for (const a of this.db.select({ jobId: applyRuns.jobId, state: applyRuns.state, startedAt: applyRuns.startedAt, endedAt: applyRuns.endedAt, createdAt: applyRuns.createdAt })
      .from(applyRuns).where(inArray(applyRuns.state, [...APPLIED_RUN_STATES])).all()) push(signals, a.jobId, a);
    const pair = (a: number, b: number) => {
      for (const [x, y] of [[a, b], [b, a]]) idx.notSame.set(x, (idx.notSame.get(x) ?? new Set<number>()).add(y));
    };
    for (const j of idx.jobs.values()) {
      const a = appliedAt(j, idx.events.get(j.id) ?? [], signals.get(j.id) ?? []);
      if (a) idx.applied.set(j.id, a);
      if (j.duplicateOf !== null) push(idx.copiesOf, j.duplicateOf, j.id);
      for (const o of dismissedOf(j)) pair(j.id, o);
      const rs = idx.runs.get(j.id) ?? [];
      try {
        const p = out<ParseOutput>(newestDone(rs, 'read'));
        const ck = p && roleCompanyKey(p, rs, j.clientOverride);
        if (!p || !ck) continue;
        idx.company.set(j.id, ck);
        push(idx.byCompany, ck, j.id);
        const k = roleKey(ck, p.positionTitle);
        if (k) { idx.role.set(j.id, k); push(idx.byRole, k, j.id); }
      } catch (e) {
        this.log.warn({ event: 'duplicate-scan', jobId: j.id, error: String(e) }); // a row that breaks the schema keys nothing
      }
    }
    return idx;
  }

  /** appliedCopy, computed live: the first job with appliedAt among the flag, the reverse flags and the same exact role (a
   * definite signal before a pending one); dismissed pairs (either way) and the job itself never count. */
  private appliedCopy(j: JobRow, idx: CopyIndex): { id: number; pending: boolean } | null {
    const role = idx.role.get(j.id);
    const ids = [...(j.duplicateOf === null ? [] : [j.duplicateOf]), ...(idx.copiesOf.get(j.id) ?? []), ...((role && idx.byRole.get(role)) || [])]
      .filter((o) => o !== j.id && !idx.notSame.get(j.id)?.has(o) && idx.applied.has(o));
    const id = ids.find((o) => !idx.applied.get(o)!.pending) ?? ids[0];
    return id === undefined ? null : { id, pending: idx.applied.get(id)!.pending };
  }

  private similarApplied(j: JobRow, idx: CopyIndex, blocking: number | undefined): JobRef | null {
    const ck = idx.company.get(j.id);
    const role = idx.role.get(j.id);
    const best = ((ck && idx.byCompany.get(ck)) || [])
      .filter((o) => o !== j.duplicateOf && !idx.copiesOf.get(j.id)?.includes(o) && o !== blocking && idx.role.get(o) !== role && idx.applied.has(o)) // never itself: its role is `role`
      .sort((a, b) => idx.applied.get(b)!.at.getTime() - idx.applied.get(a)!.at.getTime())[0];
    return best === undefined ? null : this.jobRef(idx.jobs.get(best)!, idx);
  }

  /** The latest other job of this job's company that was applied to, and how many more (backlog 248). A send not confirmed does not count. */
  appliedAtCompany(jobId: number): { jobId: number; title: string; at: string; more: number } | null {
    const idx = this.copyIndex();
    const ck = idx.company.get(jobId);
    const applied = ((ck && idx.byCompany.get(ck)) || [])
      .flatMap((o) => { const a = idx.applied.get(o); return o !== jobId && a && !a.pending ? [{ o, at: a.at }] : []; })
      .sort((a, b) => b.at.getTime() - a.at.getTime());
    const ref = applied[0] && this.jobRef(idx.jobs.get(applied[0].o)!, idx);
    return ref ? { jobId: ref.id, title: ref.title, at: applied[0].at.toISOString(), more: applied.length - 1 } : null;
  }

  private companyJobs(j: JobRow, idx: CopyIndex): JobDetail['companyJobs'] {
    const ck = idx.company.get(j.id);
    if (!ck) return null; // no company key (not named, poster only, placeholder): there is no company to list jobs of
    const role = idx.role.get(j.id);
    const blocking = this.appliedCopy(j, idx)?.id;
    const folds = foldsOf(this.handle);
    return (idx.byCompany.get(ck) ?? []).filter((o) => o !== j.id && !folds.has(o)).sort((a, b) => b - a).flatMap((o) => {
      const ref = this.jobRef(idx.jobs.get(o)!, idx);
      return ref ? [{ ...ref, same: !idx.notSame.get(j.id)?.has(o) && (o === j.duplicateOf || !!idx.copiesOf.get(j.id)?.includes(o) || o === blocking || (!!role && idx.role.get(o) === role)) }] : [];
    });
  }

  /** What the company page shows beside the jobs (which the list already has): the company's research, and the job a refresh of it runs on. */
  company(key: string): CompanyInfo {
    const idx = this.copyIndex();
    const ids = idx.byCompany.get(key);
    if (!ids) throw new NotFoundException('No jobs at this company.');
    const runsOf = (id: number) => idx.runs.get(id) ?? [];
    const records = new Map<string, RunRow | undefined>(); // looked up once, not once per job: each look reads every research run
    const record = (k: string) => (records.has(k) ? records : records.set(k, companyRecord(this.handle, k))).get(k);
    const rec = ids.flatMap((id) => {
      const rs = runsOf(id);
      const s = shownResearch(this.handle, rs, record);
      const so = researchOutput(s);
      if (!s) return [];
      if (isOldResearch(so)) return isOwnResearch(s, id, rs) ? [s] : [];
      const own = researchOutput(newestDone(rs, 'research'))?.client; // the job's own research names the company, not the record it shares
      return own && companyKey(bareName(own.name)) === key ? [s] : [];
    }).sort((a, b) => (b.startedAt?.getTime() ?? 0) - (a.startedAt?.getTime() ?? 0) || b.id - a.id)[0];
    const ro = researchOutput(rec);

    const row = (id: number) => idx.jobs.get(id)!;
    const folds = foldsOf(this.handle);
    const runnable = ids.filter((id) => row(id).archivedAt === null && !folds.has(id)); // run() refuses an archived job; a folded copy is not a job
    // Decided and open, then the Inbox, then finished: the refresh scores its job again, and a new score can file an Inbox job.
    const rank = (id: number) => (row(id).status === 'done' ? 2 : isSystemStatus(row(id).status as Status) ? 1 : 0);
    const inOrder = [...runnable].sort((a, b) => rank(a) - rank(b) || row(b).statusChangedAt.getTime() - row(a).statusChangedAt.getTime() || b - a);
    /** A refresh of `id` settles on the shown record's key and searches it again. */
    const searches = (id: number) => {
      const rs = runsOf(id);
      const post = ParseOutput.safeParse(out(newestDone(rs, 'read')));
      const prev = researchOf(sinceRead(rs, 'research'));
      const k = refreshKey(row(id), post.success ? post.data : null, prev);
      if (k === null || (isOldResearch(ro) ? id !== rec.jobId : k !== ro?.companyKey)) return false;
      return refreshSearches(k, prev, researchOf(newestDone(rs, 'research')), record(k), this.now(), true);
    };
    // The company's last research run, when it failed and the research shown is not newer.
    const newest = runnable.flatMap((id) => sinceRead(runsOf(id), 'research', true) ?? []).sort((a, b) => b.id - a.id)[0];
    const last = newest?.state === 'failed' && !(rec && rec.id > newest.id) ? newest : null;
    const researchJobId = (rec ? inOrder.find(searches) : last?.jobId ?? inOrder[0]) ?? null;
    return {
      research: rec?.finishedAt && ro?.facts ? {
        name: ro.client?.name ?? key, researchedAt: rec.finishedAt.toISOString(), ...this.expiry(rec.finishedAt),
        forJob: null, own: false, old: isOldResearch(ro), summaries: ro.summaries ?? null, facts: ro.facts,
      } : null,
      researchJobId,
      refreshing: researching(ids, idx),
      ...(last && { researchError: { message: runMessage(last), at: (last.finishedAt ?? last.createdAt).toISOString() } }),
    };
  }

  /** The applied job that blocks Apply for me on `jobId` unless Apply anyway; `pending` while its only signal is a confirm run. */
  applyBlock(jobId: number): { other: number; pending: boolean } | null {
    const idx = this.copyIndex();
    const j = idx.jobs.get(jobId);
    const c = j && j.applyAgainAt === null ? this.appliedCopy(j, idx) : null;
    return c ? { other: c.id, pending: c.pending } : null;
  }

  /** Another job whose link, or whose run (sent, sending or at "Did it go through?") landed on the employer page, has `url`'s key and that was
   * applied to, one with a definite signal first; `pending` when its only signal is a "Did it go through?". Null for none. */
  appliedPosting(url: string, self: number): { other: number; pending: boolean } | null {
    const k = urlKey(url);
    if ('invalid' in k) return null;
    const ids = new Set(this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.urlKey, k.key)).all().map((r) => r.id));
    const landed = this.db.select({ jobId: applyRuns.jobId, json: applyRuns.fieldsJson }).from(applyRuns)
      .where(and(inArray(applyRuns.state, [...APPLIED_RUN_STATES]), sql`case when json_valid(${applyRuns.fieldsJson}) then json_extract(${applyRuns.fieldsJson}, '$.landedUrl') end is not null`)).all();
    for (const r of landed) {
      const landed = (JSON.parse(r.json!) as RunJson).landedUrl;
      if (typeof landed !== 'string') continue; // a stored value is data: only a string is a URL
      const l = urlKey(landed);
      if (!('invalid' in l) && l.key === k.key) ids.add(r.jobId);
    }
    const roots = new Set([...ids].map((id) => rootOf(this.handle, id))); // a copy's link is its job's
    roots.delete(self);
    const applied = appliedOf(this.db, [...roots]);
    const hits = [...roots].flatMap((id) => { const a = applied.get(id); return a ? [{ other: id, pending: a.pending }] : []; });
    return hits.find((h) => !h.pending) ?? hits[0] ?? null;
  }

  /** Another job as a sentence names it (the run panel's applied-before line). */
  ref(id: number): JobRef | null {
    return this.jobRef(this.job(id));
  }

  private pipelineRuns(jobId: number): RunRow[] {
    return this.db.select().from(runs).where(eq(runs.jobId, jobId)).orderBy(asc(runs.id)).all().filter((r) => isPipelineKind(r.kind));
  }

  async setSource(jobId: number, src: { pdfPath: string } | { pdf: Buffer } | { text: string }): Promise<void> {
    this.job(jobId);
    let text: string;
    if ('text' in src) text = src.text;
    else {
      const path = 'pdfPath' in src ? src.pdfPath : null;
      const bad = (why: string) => new BadRequestException(path === null ? why : `Couldn't read a PDF at that path: ${path}`);
      try {
        text = (await extractText(new Uint8Array('pdf' in src ? src.pdf : await readFile(src.pdfPath)), { mergePages: true })).text;
      } catch {
        throw bad("Couldn't read that file as a PDF.");
      }
      if (!text.trim()) throw bad("Couldn't find any text in that file.");
    }
    this.db.transaction(() => {
      // Read here, not above: an Archive can land while the PDF is read.
      if (this.job(jobId).archivedAt) throw new BadRequestException('Restore the job first');
      // With pasted text the job is never checked again, so what the last check said goes too.
      this.db.update(jobs).set({ sourceText: text, checkAt: null, checkJson: null }).where(eq(jobs.id, jobId)).run();
      this.enqueuer.enqueue(jobId, 'read');
    });
  }

  /** `fromLink` (a read only) drops pasted text first, so the read goes back to the URL. Research only (design §4 "Runs and intent"):
   * `stale` runs as a refresh only when the stale guard passes, else nothing is written; a request with neither intent nor client takes
   * the refresh of a research that failed since the newest read (Retry); `client` is stored with its plain run in one transaction. */
  run(jobId: number, kind: RunKind, fromLink = false, opts: { intent?: 'refresh' | 'stale'; client?: string; force?: boolean } = {}): void {
    const j = this.job(jobId);
    const rs = this.pipelineRuns(jobId);
    // A hand job without a link has nothing to read but pasted text; a read from the link would also wipe that text.
    if (kind === 'read' && j.url === '' && (fromLink || j.sourceText === null)) throw new BadRequestException('This job has no link to read.');
    // Every pipeline run (read, screen, research, score) carries on to a score: with one live, a second request (Score it, then Re-score)
    // would only abort or repeat that score's AI call. Only a request whose inputs changed replaces it: `force` (the adjust flag), a
    // running score or screen claimed under an older profile (both snapshot the profile when claimed), or a running score whose learned
    // inputs changed since it read them.
    const live = rs.filter((r) => r.state === 'queued' || r.state === 'running');
    // A stale running screen is replaced by the chain from a new screen; a stale running score by a new score.
    let staleScreen = false;
    if (kind === 'score' && !opts.force && live.length) {
      const version = this.profileRow().version;
      const olderProfile = (r: RunRow) => r.profileVersion !== null && r.profileVersion < version;
      const stale = live.filter((r) => r.state === 'running' && ((r.kind === 'score' && (olderProfile(r) || scoreInputsChanged(this.handle, r))) || (r.kind === 'screen' && olderProfile(r))));
      if (!stale.length) return;
      staleScreen = stale.some((r) => r.kind === 'screen');
    }
    // A hand job's score with no research since the read and nothing already deciding the chain asks for the chain, from its screen
    // (I14). A linked job's score stays blocked there: its chain ran after its read, and a re-score must not search the web.
    if (kind === 'score' && j.byHand && newestDone(rs, 'read') && !sinceRead(rs, 'research', true) && !researchSkip(rs) && !stoppedByFlag(j)
      && (!live.length || staleScreen)) kind = 'screen';
    const research = kind === 'research'; // an intent and a typed client belong to a research run only
    const client = research ? opts.client : undefined;
    if (research && opts.intent === 'stale' && !this.staleGuard(j, rs)) return;
    // After the stale guard, so an automatic request on an archived job stays silent; a user's request is told why (patch: no AI slot).
    if (j.archivedAt) throw new BadRequestException('Restore the job first');
    // A quick check on a stopped copy would carry it on with the note left in place.
    if (kind === 'screen' && stoppedByFlag(j)) throw new BadRequestException('Answer Same or Different first, or Re-apply.');
    // Only one intent is ever stored: a stale request that passed the guard is a refresh like any other (I13).
    let intent = research && opts.intent ? ('refresh' as const) : undefined;
    const last = sinceRead(rs, 'research', true);
    if (research && !opts.intent && client === undefined && last?.state === 'failed' && last.intent === 'refresh') intent = 'refresh';
    // Words left but all placeholders ("Confidential"): say so, since the user did type something. The tail is cut first, as the role
    // key cuts it ("Confidential (Fintech)" is a placeholder); a real name keeps its tail as typed.
    if (client !== undefined && rejectName(bareName(client), [], true)) {
      throw new BadRequestException(companyKey(client) ? "That is a placeholder, not a company name. Type the employer's name." : "Type the company's name.");
    }
    // The company the research done since the read already settled on: the name is kept and nothing runs (I16).
    const settled = last?.state === 'done' ? researchOutput(last)?.client : undefined;
    const same = client !== undefined && !!settled && companyKey(settled.name) === companyKey(client);
    this.db.transaction(() => {
      if (kind === 'read' && fromLink) this.db.update(jobs).set({ sourceText: null }).where(eq(jobs.id, jobId)).run();
      if (client !== undefined) this.db.update(jobs).set({ clientOverride: client }).where(eq(jobs.id, jobId)).run();
      if (!same) this.enqueuer.enqueue(jobId, kind, undefined, intent);
    });
  }

  /** I13: an automatic refresh runs only on an open job with nothing but a score or round live, whose newest research run is done since
   * the newest read, and whose shown research has expired by the server clock (researchExpiresAt; the view's `stale` is the same test).
   * Never on a stopped copy (stoppedByFlag): the refresh would carry it on to the score with the note gone. Nor while another job of the
   * company is researched: stepping through its jobs would start one research each. */
  private staleGuard(j: JobRow, rs: RunRow[]): boolean {
    if (!onBoard(j) || stoppedByFlag(j)) return false;
    // A live research is the newest research run, so the second check refuses it.
    if (rs.some((r) => (r.kind === 'read' || r.kind === 'screen') && (r.state === 'queued' || r.state === 'running'))) return false;
    if (sinceRead(rs, 'research', true)?.state !== 'done') return false;
    const shown = shownResearch(this.handle, rs);
    if (!shown?.finishedAt || !this.expiry(shown.finishedAt).stale) return false;
    const idx = this.copyIndex();
    return !researching(idx.byCompany.get(idx.company.get(j.id) ?? '') ?? [], idx);
  }

  runs(jobId: number, kind: RunKind): RunDto[] {
    this.job(jobId);
    return this.db.select().from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, kind))).orderBy(asc(runs.id)).all()
      .map((r) => ({ id: r.id, kind: r.kind as RunKind, state: r.state as RunDto['state'], error: r.error, outputJson: r.outputJson, createdAt: r.createdAt.toISOString(), roundId: r.roundId }));
  }

  list(): JobsData {
    // ponytail: a rebuilt copyIndex (cached while data_version and total_changes are unchanged) reads every job, run, status event and apply signal (and keys every read's company) in memory; fine for a single user's tracker. Upgrade path: stored role and company key columns.
    const p = this.profileRow();
    const noProfile = profileIsEmpty(p);
    const rules = this.rules(p); // once for the list, not once per job
    const idx = this.copyIndex();
    const all = [...idx.jobs.values()].reverse();
    const { aiPaused } = this.enqueuer.state();
    const newest = this.newestEvents();
      const mineOf = this.allRatings();
      const applying = this.openRuns();
      const sent = this.sentJobs();
      const chatted = this.chattedJobs();
      const moves = this.movesOf(all, newest);
      const folds = foldsOf(this.handle);
      const summaries = all.filter((j) => !folds.has(j.id)).map((j) => this.view(j, p.version, noProfile, p.homeCity, rules, newest.get(j.id) ?? null, mineOf(j.id), applying, sent, chatted, idx, moves.get(j.id)).summary);
    const duplicates = this.duplicateEntries(moves, newest).filter((d) => !folds.has(d.jobId));
    const folded = this.foldedLinks(folds, idx, moves);
    const okd = this.okEvents();
    const closed = this.closedEntries(all, newest, okd, p.closedSeenAt);
    // To decide's LinkedIn jobs the check could not read, until the sign-in is good again.
    const linkedinUnchecked = p.linkedinLogin === 'ok' ? 0 : all.filter((j) => inInbox(j) && isLinkedinUrl(j.url) && parseCheck(j.checkJson)?.result === 'signed_out').length;
    return { jobs: summaries, ...(aiPaused && { aiPaused }), noProfile, rejected: this.withCause(this.rejectedEntries(all, newest, okd)), ...(duplicates.length && { duplicates }), ...(folded.length && { folded }), closed, ...(linkedinUnchecked && { linkedinUnchecked }), line: p.autoDismissBelow, now: new Date().toISOString() };
  }

  /** The list summaries of `ids` only (the apply queue's rows), with the open runs and sent jobs read once. */
  summariesOf(ids: number[], p = this.profileRow()): JobSummary[] { // `p`: a caller that already read the profile passes it, so the batch judges under that same row
    if (!ids.length) return [];
    const noProfile = profileIsEmpty(p);
    const rules = this.rules(p); // once for the batch, not once per id
    const applying = this.openRuns();
    const sent = this.sentJobs();
    const chatted = this.chattedJobs();
    const idx = this.copyIndex();
    const rows: JobRow[] = [];
    const unique = [...new Set(ids)]; // an id repeated across chunks must not return its row twice
    for (let i = 0; i < unique.length; i += CHUNK) rows.push(...this.db.select().from(jobs).where(inArray(jobs.id, unique.slice(i, i + CHUNK))).all());
    return rows.map((j) => this.view(j, p.version, noProfile, p.homeCity, rules, undefined, undefined, applying, sent, chatted, idx).summary);
  }

  /** The moved copies among `rows` (`moveOf` on the job and newest event the list already holds), each with its match run's output and
   * whether its run has an answer row: one read of the answers and one of the runs for all of them, never one per copy. */
  private movesOf(rows: JobRow[], newest: Map<number, StatusEventRow>): Moves {
    const moves = rows.flatMap((j) => { const m = moveOf(j, newest.get(j.id)); return m ? [{ jobId: j.id, flag: j.duplicateOf, dismissed: dismissedOf(j), ...m }] : []; });
    if (!moves.length) return new Map();
    const runIds = moves.map((m) => m.runId);
    const answered = answeredPairs(this.db, runIds);
    const runRows = runsById(this.db, runIds);
    return new Map(moves.map((m) => {
      const match = matchOutput(runRows.get(m.runId));
      return [m.jobId, { ...m, listed: waitsForAnswer(m, m.flag ?? match?.copyOf, answered), match }];
    }));
  }

  /** `moved` of a summary: the AI's move of a job whose newest event is that move, answered with OK or not (the one way back after OK is its two answers). An archived copy keeps it (its note says so); the web offers it no answer. */
  private movedOf(m: { eventId: number; match: MatchOutput | null } | undefined): { moved?: { eventId: number; confidence: number } } {
    const confidence = m?.match?.confidence;
    return m && confidence !== undefined ? { moved: { eventId: m.eventId, confidence } } : {};
  }

  /** I1: a job is listed iff it is Done, not archived, its newest status event is a below-the-line dismissal, its outcome is still that
   * event's, and no OK confirmed that event (`isListed`). Best score first, ties newest dismissal first (R3). Every other case (moved since, a user's
   * Pass, re-dismissed: its new event; an outcome the user set since, which writes no event: they decided it) is not listed. */
  private rejectedEntries(rows: JobRow[], newest: Map<number, StatusEventRow>, okd = this.okEvents(), withQuiet = false): RejectedEntry[] {
    return rows.flatMap((j) => {
      const e = newest.get(j.id);
      if (!isListed(j, e, okd) || e.dismissScore === null || e.dismissBelow === null || (e.dismissQuiet && !withQuiet)) return [];
      return [{ jobId: j.id, eventId: e.id, score: e.dismissScore, below: e.dismissBelow, refresh: e.refreshScore !== null, at: e.at.toISOString() }];
    }).sort((a, b) => b.score - a.score || b.eventId - a.eventId);
  }

  /** Each entry with what rejected it: the learned rule (as it stands now) or the user's own dealbreaker. List path only. */
  private withCause(entries: RejectedEntry[]): RejectedEntry[] {
    if (!entries.length) return entries;
    const states = ruleStates(this.handle);
    const min = ruleMin(this.handle);
    // One read of the score runs and ratings, one of the hit rule rows and one of the deleted lineages, for every entry: never one per entry.
    const dismissed = dismissals(this.handle, entries.map((en) => ({ jobId: en.jobId, at: new Date(en.at) })));
    const rids = [...new Set(dismissed.flatMap((d) => (d.rule === null ? [] : [d.rule])))];
    const hits = new Map<number, typeof learnedPrefs.$inferSelect>();
    for (let i = 0; i < rids.length; i += CHUNK) {
      for (const r of this.db.select().from(learnedPrefs).where(inArray(learnedPrefs.id, rids.slice(i, i + CHUNK))).all()) hits.set(r.id, r);
    }
    const lineages = [...new Set([...hits.values()].flatMap((h) => (h.lineageId === null ? [] : [h.lineageId])))];
    const deleted = new Set<number>();
    for (let i = 0; i < lineages.length; i += CHUNK) {
      for (const r of this.db.select({ l: learnedPrefs.lineageId }).from(learnedPrefs).where(and(inArray(learnedPrefs.lineageId, lineages.slice(i, i + CHUNK)), eq(learnedPrefs.state, 'deleted'))).all()) deleted.add(r.l!);
    }
    return entries.map((en, i) => {
      const { output: o, rule: rid } = dismissed[i];
      const hit = rid === null ? undefined : hits.get(rid);
      if (hit) {
        const why = o?.dealbreakerWhy?.[`d${rid}`] ?? null;
        const active = hit.lineageId === null ? undefined : states.find((s) => s.row.lineageId === hit.lineageId);
        if (active) return { ...en, rule: { id: active.row.id, text: active.row.text, why, support: active.support, movedBack: active.moveBacks.length, min, deleted: false } };
        const gone = hit.lineageId !== null && deleted.has(hit.lineageId);
        // A deleted rule keeps its why; a rewritten or dropped one shows none (its card names the old text only).
        return { ...en, rule: { id: null, text: hit.text, why: gone ? why : null, support: 0, movedBack: 0, min, deleted: gone } };
      }
      const dealbreaker = chipHits(o?.dealbreakersHit, o?.learnedHits)[0];
      return dealbreaker === undefined ? en : { ...en, dealbreaker };
    });
  }

  /** The moved copies waiting for an answer (unarchived, unanswered: `listedDup`'s rule), newest move first; `dupOf` is the job the copy is
   * flagged against, `confidence` comes from the move's match run. A copy with no original or confidence is left out. */
  private duplicateEntries(moves: Moves, newest: Map<number, StatusEventRow>): DuplicateEntry[] {
    return [...moves].flatMap(([jobId, m]) => {
      const o = m.match;
      const dupOf = m.flag ?? o?.copyOf ?? null;
      return m.listed && o && dupOf !== null && o.confidence !== undefined
        ? [{ jobId, eventId: m.eventId, dupOf, confidence: o.confidence, at: newest.get(jobId)!.at.toISOString(),
          looks: o.looks?.filter((l) => (l.exact || aiSame(l)) && !m.dismissed.includes(l.id)).length ?? 1 }] : [];
    }).sort((a, b) => b.eventId - a.eventId);
  }

  /** `JobsData.folded`, newest first. */
  private foldedLinks(folds: Map<number, Fold>, idx: CopyIndex, moves: Moves): FoldedLink[] {
    if (!folds.size) return [];
    // links a search added by itself; one the user added with "Add anyway" is theirs
    const searched = new Set(this.db.select({ added: searchHits.jobId }).from(searchHits).where(isNotNull(searchHits.jobId)).all().map((h) => h.added));
    return [...folds].sort(([, a], [, b]) => b.at.getTime() - a.at.getTime() || b.eventId - a.eventId).map(([id, f]) => {
      const copyRow = idx.jobs.get(id)!;
      const ref = this.jobRef(copyRow, idx);
      const { ended } = endedOf(copyRow.outcome as Outcome | null, idx.events.get(id)?.at(-1) ?? null);
      return {
        jobId: id, eventId: f.eventId, at: f.at.toISOString(), by: f.by, ...(f.confidence !== undefined && { confidence: f.confidence }),
        waiting: !!moves.get(id)?.listed, mine: f.by === 'app' && !searched.has(id),
        title: ref?.title ?? null, company: ref?.company ?? null, url: copyRow.url, into: this.rootRef(f.root, idx), ...(ended && { ended }),
      };
    });
  }

  /** The job a folded copy is a post of, as a sentence names it; with no readable read, by its link. */
  rootRef(id: number, idx?: CopyIndex): JobRef {
    const o = idx ? idx.jobs.get(id)! : this.job(id);
    return this.jobRef(o, idx)
      ?? { id, company: null, companySource: null, via: [], url: o.url, status: o.status as Status, archived: o.archivedAt !== null, title: o.url, history: [] };
  }

  /** Every job the user can name, newest first, with its company's key: not a folded copy, nor one with no readable read. */
  named(): { ref: JobRef; key: string | null }[] {
    const idx = this.copyIndex();
    const folds = foldsOf(this.handle);
    return [...idx.jobs.values()].reverse().flatMap((j) => {
      const ref = folds.has(j.id) ? null : this.jobRef(j, idx);
      return ref ? [{ ref, key: idx.company.get(j.id) ?? null }] : [];
    });
  }

  /** The folded copies of `id` as its other posts list them; `title` only when it differs from the job's own, as a found post's. */
  private foldedPosts(id: number, folds: Map<number, Fold>, idx: CopyIndex, company: string | null, title: string | null): OtherPost[] {
    const fold = (t: string) => t.trim().toLowerCase();
    return [...folds].filter(([, f]) => f.root === id).map(([copyId, f]) => {
      const c = idx.jobs.get(copyId)!;
      const theirs = readOutput(newestDone(idx.runs.get(copyId) ?? [], 'read'))?.positionTitle.trim();
      return {
        urlKey: c.urlKey, url: c.url, site: siteName(c.url), title: theirs && fold(theirs) !== fold(title ?? '') ? theirs : null,
        employer: !!company && isEmployerUrl(c.url, company),
        folded: { jobId: copyId, at: f.at.toISOString(), ...(f.confidence !== undefined && { confidence: f.confidence }) },
      };
    });
  }

  detail(id: number): JobDetail {
    const j = this.job(id);
    const p = this.profileRow();
    const noProfile = profileIsEmpty(p);
    // Resolved once here and sent on the response: the browser's overall box must average with the same weights this job's
    // score was computed with (invariant 9's resolve-once, carried across the HTTP boundary instead of re-resolved there).
    const rules = this.rules(p);
    const idx = this.copyIndex();
    const { summary, pipeline, parse, score, scoreRun, mine, match, eff } = this.view(j, p.version, noProfile, p.homeCity, rules, undefined, undefined, undefined, undefined, undefined, idx);
    const roundRows = this.db.select().from(rounds).where(eq(rounds.jobId, id)).orderBy(asc(rounds.n)).all();
    const events = this.db.select().from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.id)).all();
    const applyRecords = this.db.select().from(applyRuns).where(and(eq(applyRuns.jobId, id), eq(applyRuns.state, 'submitted'))).orderBy(asc(applyRuns.id)).all().flatMap((r) => {
      const record = storedRun(r.fieldsJson);
      return record ? [{ runId: r.id, at: (r.endedAt ?? r.createdAt).toISOString(), record: applyRecordOf(record) }] : [];
    });
    const forms = sentFormsOf(this.db, id);
    // The agent's send moves the job as it ends: its move is the nearest one to Applied within a minute, that no form of yours made.
    const runOf = new Map(applyRecords.flatMap((r) => {
      const near = events.filter((e) => e.toStatus === 'applied' && !forms.byEvent.has(e.id)).map((e) => ({ id: e.id, off: Math.abs(e.at.getTime() - Date.parse(r.at)) })).sort((a, b) => a.off - b.off)[0];
      return near && near.off <= 60_000 ? [[near.id, r.runId] as const] : [];
    }));
    // What the still-open check says: its last read while the job waits in To decide, and the closing it was moved back from.
    const check = parseCheck(j.checkJson);
    const shown = check?.result === 'open' || check?.result === 'signed_out' || check?.result === 'blocked' ? check.result : null;
    const before = j.status === 'ingested' ? events.filter((e) => e.closedJson !== null).at(-1) : undefined;
    const folds = foldsOf(this.handle);
    const into = folds.get(id);
    const resumeSent = new Set(events.length ? sentEvents(this.handle, id) : []);
    return {
      ...summary,
      ...(into && { foldedInto: {
        job: this.rootRef(into.root, idx), eventId: into.eventId, at: into.at.toISOString(), by: into.by,
        ...(into.confidence !== undefined && { confidence: into.confidence }), waiting: !!listedDup(this.db, id),
      } }),
      ...(j.status === 'ingested' && j.checkAt && shown && { postCheck: { result: shown, at: j.checkAt.toISOString() } }),
      ...(before && { closedBefore: { reason: this.reasonOf(before), at: before.at.toISOString() } }),
      ...(applyRecords.length && { applyRecords }),
      ...(forms.list.length && { sentForms: forms.list }),
      parse,
      otherPosts: otherPostsOf(this.db, id, this.foldedPosts(id, folds, idx, summary.company, summary.title), copiesOf(folds, id)),
      postLine: this.postLineOf(id),
      companyResearch: this.companySection(j, pipeline, summary.company),
      companyJobs: this.companyJobs(j, idx),
      postRange: postedBand(parse?.salary ?? null, p.homeCity),
      scoreDetail: score,
      yourScores: mine,
      // The notes are folded out of the job's own rows: `scoreState` folds them into `mine` and drops them, so they are
      // not in scope here. Job-scoped, unlike the all-jobs read the learned line may take below.
      yourNotes: foldNotes(ratingRows(this.handle, id)),
      scoreWeights: rules.weights,
      skillScore: match.score,
      skillCounts: match.counts,
      scoreShare: rules.share,
      scoreLine: rules.line,
      rounds: roundRows.map(toRound),
      timeline: events.map((e) => ({
        fromStatus: e.fromStatus as Status | null, toStatus: e.toStatus as Status, outcome: e.outcome as Outcome | null,
        note: e.note, at: e.at.toISOString(), ...(e.closedJson !== null && { closed: true as const }), ...(resumeSent.has(e.id) && { resumeSent: true as const }),
        ...(forms.byEvent.has(e.id) && { form: forms.byEvent.get(e.id)! }), ...(runOf.has(e.id) && { run: runOf.get(e.id)! }),
      })),
      ...doneMove(events.at(-1)),
      noProfile,
      notes: j.notes ?? '',
      pasted: j.sourceText !== null,
      profileVersion: scoreRun?.profileVersion ?? null,
      scoredAt: scoreRun?.finishedAt?.toISOString() ?? null,
      learning: this.learning(j, pipeline, scoreRun, score, mine, rules.weights, eff.by === 'match'),
    };
  }

  /** The post's line aimed at applicants or AI: the newest read's stored one, else that of the newest search snippet for this link.
   * A detail view's lookup, never a list row's. */
  postLineOf(jobId: number): PostLine | null {
    const read = this.db.select({ outputJson: runs.outputJson }).from(runs).where(and(eq(runs.jobId, jobId), eq(runs.kind, 'read'), eq(runs.state, 'done'))).orderBy(desc(runs.id)).get();
    const stored = StoredPostLine.safeParse(out(read));
    // A read that found none says null and is believed; a read from before this, or an unreadable key, falls back to the snippet.
    if (stored.success) return stored.data.aiLine;
    const hit = this.db.select({ snippet: searchHits.snippet }).from(searchHits).where(eq(searchHits.urlKey, this.job(jobId).urlKey)).orderBy(desc(searchHits.id)).get();
    return hit ? postLine(hit.snippet) : null;
  }

  /** The line under the score (design section 4); null with no real score, since a job never scored has nothing to say how it moved.
   * Each learning read runs only when the line's case asks for it, once: detail() never reads every rating row for a line that does
   * not show a count or the agreement drop. */
  private learning(j: JobRow, pipeline: RunRow[], scoreRun: RunRow | undefined, score: ScoreOutput | null, mine: YourScores, weights: Record<BreakdownKey, number>, byMatch: boolean): LearnedLine | null {
    if (!scoreRun || !score) return null;
    // A screen or research queued now ends in a score run, so the re-score is already coming (the card shows its step).
    const LIVE_FOR_LINE = ['screen', 'research', 'score'];
    const prev = scoreOutput(newestRealScore(pipeline.filter((r) => r.id < scoreRun.id)));
    const rows = once(() => ratingRows(this.handle));
    const deleted = once(() => new Set(this.db.select({ id: learnedPrefs.id }).from(learnedPrefs).where(eq(learnedPrefs.state, 'deleted')).all().map((p) => p.id)));
    const rated = once(() => lessonCount(this.handle, rows()));
    const use = once(() => useLearned(this.handle));
    const active = once(() => activePrefs(this.handle).length);
    // Only the adjusted line shows the drop; agreement reads every rated job's score run.
    const dropped = once(() => agreement(storedPairs(this.handle, rows()), this.now()).dropped);
    return learnedLine({
      noAdjust: j.noAdjust,
      scoreLive: pipeline.some((r) => LIVE_FOR_LINE.includes(r.kind) && (r.state === 'queued' || r.state === 'running')),
      newest: { ...score, learned: learnedOf(score) },
      mine,
      weights,
      byMatch,
      previous: prev && { breakdown: prev.breakdown, learned: learnedOf(prev) },
      get deleted() { return deleted(); },
      get rated() { return rated(); },
      get use() { return use(); },
      get active() { return active(); },
      get dropped() { return dropped(); },
    });
  }

  /** Don't adjust this job (false) and Adjust it again (true): the flag and a score run in one transaction, through run() so a score with
   * no research since the read asks for the chain. */
  setAdjust(jobId: number, adjust: boolean): void {
    // run() throws the 404 for a missing job, rolling the flag back with it.
    this.db.transaction(() => {
      this.db.update(jobs).set({ noAdjust: !adjust }).where(eq(jobs.id, jobId)).run();
      this.run(jobId, 'score', false, { force: true }); // a score already live used the old flag
    });
  }

  /** The Company section (design §4 View and DTO). Null while no research is done, or its output is malformed (counts as none). */
  private companySection(j: JobRow, pipeline: RunRow[], company: string | null): CompanyView | null {
    const r = newestDone(pipeline, 'research');
    const o = researchOutput(r);
    if (!r || !o) return null;
    const s = shownResearch(this.handle, pipeline);
    const so = researchOutput(s);
    const last = newestRun(pipeline, 'research')!; // r is a research run
    const read = newestDone(pipeline, 'read');
    return {
      client: o.client ?? null,
      sinceRead: !!read && r.id > read.id,
      ...(o.why !== undefined && { why: o.why }),
      ...(o.client === null && r.finishedAt && { searchedAt: r.finishedAt.toISOString() }),
      research: s?.finishedAt && so?.facts ? {
        // An old-shape output names no client: it is the job's own research of the company its view shows.
        name: so.client?.name ?? company ?? (j.url ? new URL(j.url).hostname : ''),
        researchedAt: s.finishedAt.toISOString(),
        ...this.expiry(s.finishedAt),
        // ponytail: a record whose job has no readable read shows as no other job; research needs a read, so only a corrupted row does this.
        forJob: s.jobId === j.id ? null : this.jobRef(this.job(s.jobId)),
        own: isOwnResearch(s, j.id, pipeline),
        old: isOldResearch(so),
        summaries: so.summaries ?? null,
        facts: so.facts,
      } : null,
      pay: o.pay != null || o.payError
        ? { figures: o.pay ?? [], summary: o.paySummary ?? null, error: o.payError ?? null, title: o.payTitle ?? null, checkedAt: (r.finishedAt ?? r.createdAt).toISOString() }
        : null,
      refreshing: pipeline.some((x) => x.kind === 'research' && x.intent === 'refresh' && (x.state === 'queued' || x.state === 'running')),
      ...(refreshCovered(pipeline) && {
        refreshError: { message: runMessage(last), at: (last.finishedAt ?? last.createdAt).toISOString() },
      }),
    };
  }

  /** Research that finished at `finished` is kept until it expires, and is stale from that instant on (the stale guard's own test). */
  private expiry(finished: Date): { keptUntil: string; stale: boolean } {
    const t = researchExpiresAt(finished.getTime());
    return { keptUntil: new Date(t).toISOString(), stale: this.now() >= t };
  }

  /** `rules`: the caller's resolved set, once per operation (invariant 9) — all five callers resolve before the call.
   * `idx`: the copy index, cached while the database is unchanged (keyed on data_version and total_changes). `newest`: the job's newest status event, `mine`: the user's ratings, `applying`/`sent`/`chatted`: open apply runs, submitted jobs and jobs with a chat (list() passes each from one read). */
  private view(j: JobRow, profileVersion: number, noProfile: boolean, homeCity: string | null, rules: Rules, newest = this.newestEvent(j.id), mine?: YourScores, applying = this.openRuns(j.id), sent = this.sentJobs(j.id), chatted = this.chattedJobs(j.id), idx: CopyIndex = this.copyIndex(), move = newest ? this.movesOf([j], new Map([[j.id, newest]])).get(j.id) : undefined) {
    const pipeline = idx.runs.get(j.id) ?? [];
    const parse = barePosters(readOutput(newestDone(pipeline, 'read')));
    const { scoreRun, ai: score, mine: ratings, match, eff } = this.scoreState(j.id, pipeline, mine, rules);
    // Display only: no number yet, as the match that can still start will give it. Only for a job's first score: one scored before
    // keeps the AI's number while it waits. Your own Skills needs no match.
    const matching = match.waiting && match.canStart && match.score === null && !!score && ratings.skills == null
      && !newestRealScore(pipeline.filter((r) => r.id < scoreRun!.id));
    const active = pipeline.filter((r) => r.state === 'queued' || r.state === 'running').at(-1);
    const skip = researchSkip(pipeline);
    const covered = refreshCovered(pipeline);
    // A failure counts only while it is the newest run of its kind (a later run of that kind replaces it), and never for a skipped research
    // or a covered refresh failure (I12: the Company section's note shows that one).
    const failures = pipeline.filter((r) => r.state === 'failed' && r === pipeline.filter((x) => x.kind === r.kind).at(-1) && !((skip || covered) && r.kind === 'research'));
    // A `blocked` run only says an earlier step failed; show that root failure so Retry re-runs it, not the blocked step again.
    const failed = failures.filter((r) => r.errorKind !== 'blocked').at(-1) ?? failures.at(-1);
    const roundRows = this.db.select().from(rounds).where(eq(rounds.jobId, j.id)).orderBy(asc(rounds.n)).all();
    const t = this.now();
    const next = roundRows
      .filter((r) => !SETTLED.includes(r.outcome ?? '') && r.scheduledAt && r.scheduledAt.getTime() >= t)
      .sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime())[0];
    const company = parse && companyOf(parse, pipeline, typedRead(j.byHand, pipeline));
    const salary = parse ? (parse.salary ?? copy.notListed) : null;
    const copyOf = this.appliedCopy(j, idx);
    const judged = judgedOutput(pipeline, move);
    // What the judge said about the flagged job: its own look, whatever the run's top level or a move's run names.
    const look = lookOf(judged, j.duplicateOf);
    const verdict = look?.verdict === 'different' || look?.verdict === 'unsure' ? look.verdict : undefined;
    const known = look?.via === 'post';
    // With no flag, a look the judge never answered is the failed check: the job carried on, and its card says so.
    const unflaggedFail = j.duplicateOf === null && unchecked(judged?.looks ?? [], [...dismissedOf(j), ...this.indexRows(j, idx).flaggingMe]);
    const card = j.duplicateOf !== null || !!move || unflaggedFail || pipeline.some((r) => r.kind === 'match' && (r.state === 'queued' || r.state === 'running'));
    const flagged = this.duplicateOf(j, idx);
    const flaggedKey = flagged ? roleKey('x', flagged.title) : null; // a blank title has no key: nothing to compare
    const sameTitle = !!parse && flaggedKey !== null && flaggedKey === roleKey('x', parse.positionTitle);
    // The copy's own return while nothing but the app moved it since: that event, or the arrival in To decide right after it.
    const evs = j.status === 'initialized' || j.status === 'ingested' ? (idx.events.get(j.id) ?? []) : [];
    const [prior, last] = [evs.at(-2), evs.at(-1)];
    const backFrom = last?.backFrom ?? (last?.fromStatus === 'initialized' && last.toStatus === 'ingested' ? prior?.backFrom : null);
    const summary: JobSummary = {
      id: j.id, url: j.url, status: j.status as Status, outcome: j.outcome as Outcome | null,
      ...(j.status === 'done' && endedOf(j.outcome as Outcome | null, newest)),
      ...(j.status === 'done' && !(newest && isUsersDone(newest)) && { appMoved: true as const }),
      ...(idx.company.has(j.id) && { companyKey: idx.company.get(j.id) }),
      company: company?.name ?? null, companySource: company?.source ?? null, via: parse ? viaOf(parse, pipeline) : [], title: parse?.positionTitle ?? null, workMode: parse?.workMode ?? null,
      location: parse ? (parse.location ?? copy.notListed) : null, salary, salaryShort: shortSalary(salary, homeCity),
      techs: parse?.technologies ?? [], score: matching ? null : eff.score, ...(matching && { matching }), ...(match.owed && { owed: true as const }), ratedByYou: eff.rated, scoreYours: eff.yours,
      // Stale only for a real score under a non-empty profile; no recorded version or city: not stale; a snoozed job is paused, so none until it wakes (same rules as ProfileService's counts).
      stale: !noProfile && j.archivedAt === null && j.status !== 'snoozed' && scoreStale({ version: scoreRun?.profileVersion ?? null, city: score?.homeCity, salary: parse?.salary ?? null, staleOk: j.staleOk }, { version: profileVersion, homeCity }),
      unscored: !noProfile && !scoreRun && !!newestDone(pipeline, 'score'),
      dealbreakerHit: (score?.dealbreakersHit.length ?? 0) > 0,
      isNew: j.viewedAt === null,
      movedBack: isMovedBack(j, newest),
      snoozedFrom: j.status === 'snoozed' ? ((newest?.fromStatus ?? null) as Status | null) : null, // P3: the newest event of a snoozed job is its snooze
      snoozeUntil: j.snoozeUntil?.toISOString() ?? null, wokeAt: newest?.fromStatus === 'snoozed' && newest.note === SNOOZE_WAKE_NOTE && newest.undoJson === null && !(j.wakeSeenAt && j.wakeSeenAt >= newest.at) ? newest.at.toISOString() : null, // the newest event is the wake; the next move replaces it
      ...(backFrom != null && { backFrom }),
      byHand: j.byHand,
      statusChangedAt: j.statusChangedAt.toISOString(),
      roundCount: roundRows.length, why: score?.rationale ?? null, archived: j.archivedAt !== null, researchSkipped: skip,
      duplicateOf: flagged,
      blockedBy: copyOf ? this.jobRef(idx.jobs.get(copyOf.id)!, idx) : null,
      copyBlock: !!copyOf && j.applyAgainAt === null,
      applyAgain: j.applyAgainAt !== null,
      stopped: stoppedByFlag(j),
      similarApplied: this.similarApplied(j, idx, copyOf?.id),
      matchFailed: judged?.looks ? unflaggedFail || (!!look && !known && look.verdict === null) : judged?.failed === true, // a row with looks: the flag's own call, else any call
      ...(verdict && { matchVerdict: verdict }),
      ...(look?.confidence !== undefined && { matchConfidence: look.confidence }),
      ...(look?.reason && !known && { matchReason: look.reason }),
      ...this.movedOf(move),
      // 'ai' only when the AI named this original under a different title: an exact company+title copy is the title's flag, the AI only confirmed it.
      matchedBy: j.duplicateOf === null ? null : known ? 'post' : look && aiSame(look) && !sameTitle ? 'ai' : 'title',
      ...(known && look.foundAt && { knownPostAt: look.foundAt }),
      ...(card && this.cardLooks(j, parse, pipeline, move ?? null, idx, newest)),
      followUpOn: j.followUpOn, followUpReason: j.followUpReason, hasChat: chatted.has(j.id),
    };
    // The move to Applied, or the agent's confirmed send (its move may be undone). Not idx.applied: that also counts a later stage, a send
    // nobody confirmed, and the day a finished job ended.
    const appliedOn = idx.events.get(j.id)?.find((e) => e.toStatus === 'applied')?.at ?? sent.get(j.id);
    if (appliedOn) summary.appliedOn = appliedOn.toISOString();
    if (next) summary.nextRound = { n: next.n, kind: next.kind, scheduledAt: next.scheduledAt?.toISOString() ?? null };
    const run = applying.get(j.id);
    if (run) summary.applying = run;
    if (sent.has(j.id)) summary.agentApplied = true;
    if (active) {
      const kind = active.kind as PipelineKind;
      const [step, plain] = STEP[kind];
      const shown = kind === 'research' ? researchLabel(j, parse, pipeline)
        : kind === 'match' && sinceRead(pipeline, 'screen', true) ? { label: copy.copies.checking } : { label: plain };
      // Only a running run is on its step; a queued one says what holds it (a pause) or that it waits its turn.
      const waiting = this.enqueuer.waiting(active) ?? (active.state === 'queued' ? copy.waiting.queued[kind] : undefined);
      // A hand job's read happened when it was typed in, so its chain runs one step fewer: numbered from the first step that runs.
      const skipsRead = kind !== 'read' && typedRead(j.byHand, pipeline);
      summary.progress = { step, ...shown, ...(waiting && { waiting }), ...(skipsRead && { at: step - 1, of: PIPELINE_STEPS - 1 }) };
    }
    // A stopped copy hides failures older than its newest done read, match or research (the runs that can set the flag: a failure before it is
    // moot and its Retry would be refused); a failed run created after those (one the user started beside the flag) shows.
    const flagRunId = Math.max(0, ...pipeline.filter((r) => r.state === 'done' && (r.kind === 'read' || r.kind === 'match' || r.kind === 'research')).map((r) => r.id));
    if (failed && (!stoppedByFlag(j) || failed.id > flagRunId) && (!active || active.id < failed.id)) {
      const kind = failed.errorKind as ErrorKind;
      // Blocked on a step that never ran (no root failure above): Retry runs that step, since re-queuing this one would block again.
      const missing = kind === 'blocked' ? PREREQ[failed.kind as RunKind].find((k) => !newestDone(pipeline, k)) : undefined;
      summary.error = { run: (missing ?? failed.kind) as PipelineKind, kind, message: runMessage(failed) };
    }
    return { summary, pipeline, parse, score, scoreRun, skip, mine: ratings, match, eff };
  }
}
