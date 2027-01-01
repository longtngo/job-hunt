import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsMutating, onlineManager, type QueryClient, keepPreviousData, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { APPLY_OPEN_STATES, copy, localDay, type AnswerInput, type ApplyData, type ApplyDetails, endedBy, type Ending, type EnabledResult, type ExtensionPairing, type ApplyReviewAt, type ApplyRunDetail, type ApplyStop, type AutoDismiss, type DupAuto, type BreakdownKey, type CareerEdit, type CareerPatch, type CareerView, type CompanyInfo, type CreateJobsResult, type CreateManualResult, type JobDetail, type JobRef, type JobPicks, type JobSummary, type LinkResult, type JobsData, LISTED_MAX, type LastCheck, type LearningData, type PostCheckData, type GreenhouseIntegration, type LinkedinIntegration, type ManualJobInput, type Outcome, type Preferences, type ProfileData, type RoundInput, type RoundPatch, type RunKind, type RunRow, SCORE_KEYS, hasRatings, type SavedAnswer, type SavedAnswerInput, type Status, type YourScores, type YourScoresPatch, type ViewFrame, type SearchesData, type SearchHitView, type SearchInput, type SearchRunsData, type SearchView, type ActivityData, type AddServer, type McpServerView, type PatchServer, type ReportsFolder, type ReportsRootView, type JobSkills, type SkillsData, type SkillsPatch, type FoundSkill, type ReportFolderPatch, type ReportSkillsStatus, type GeneralView, working, type WordingPut, type WordingView, type JobResumeAsked, type JobResumePut, type JobResumeRow, type JobResumeView, type ResumeCleanup } from '@jh/shared';
import { saveWords, toast, forgetUndo, unsay } from '@/lib/messages';
import { useMounted } from '@/lib/use-mounted';
import { api, apiBlob, ApiError, DOWN, noAnswer, notFound } from './client';

export const hasPending = (d?: JobsData) => !!d && (!!d.aiPaused || d.jobs.some((j) => j.progress || j.matching));

// The list as the server last sent it, with every move still out shown over it in the order made, so a refetch cannot send a pending
// card back and a refused move simply stops showing.
const fetchJobs = () => api<JobsData>('GET', 'jobs');
export function useJobs() {
  const moves = useMutationState({ filters: { mutationKey: MOVES, status: 'pending' }, select: (m) => ({ ...(m.state.variables as SetStatus), at: m.state.submittedAt }) });
  // A follow-up day being saved shows over the list too, until the list read after it is in.
  const days = useMutationState({ filters: { mutationKey: DECIDES, status: 'pending' }, select: (m) => m.state.variables as Partial<JobPatch> | undefined });
  const select = useCallback((d: JobsData) => days.reduce<JobsData>(followUpIn, moves.reduce<JobsData>((acc, v) => setStatusIn(acc, v, v.at), d)), [moves, days]);
  return useQuery({ queryKey: ['jobs'], queryFn: fetchJobs, select, refetchInterval: (q) => (hasPending(q.state.data) ? 2000 : 30_000), refetchOnWindowFocus: true }); // idle: catches jobs added from another tab or the API
}

/** The longest a timer can wait (a larger delay fires at once); a wake further out is armed by a later poll, once it is in range. */
const TIMER_MAX = 2 ** 31 - 1;
/**
 * A woken job shows up about a second after its time, not on the next 30 s poll: one timer for the soonest wake time that still has attempts
 * left refetches the list (the server wakes within a second). Called once, from the App; `updatedAt` (the list's dataUpdatedAt) re-runs it
 * after every poll. Archived jobs are skipped (the server never wakes them, so their time would stay stuck and block every later one). A
 * time is tried up to 3 times, at +1 s, +2 s and +4 s after it (a browser clock a little ahead of the server, or a wake a few ms late, misses
 * the first); one attempt that shows the job woken ends it, since the time leaves the list. After the third it waits for the normal poll, so
 * a server that is down or slow is not asked in a loop. `now` is the server's clock in that same response: the wake times are the server's,
 * so the device's offset from it (`updatedAt` is when the response arrived on the device) is added to each wait, and a device clock ahead of or
 * behind the server still fires after the server has woken the job. Without `now` (an older API) the offset is 0.
 */
export function useWakeRefetch(jobs: JobSummary[] | undefined, updatedAt: number, now?: string) {
  const qc = useQueryClient();
  const tries = useRef(new Map<number, number>());
  const times = [...new Set((jobs ?? []).filter((j) => j.status === 'snoozed' && !j.archived && j.snoozeUntil).map((j) => Date.parse(j.snoozeUntil!)))].filter(Number.isFinite).sort((a, b) => a - b);
  const key = times.join();
  const server = Date.parse(now ?? '');
  const offset = Number.isFinite(server) ? updatedAt - server : 0;
  useEffect(() => {
    for (const t of tries.current.keys()) if (!times.includes(t)) tries.current.delete(t); // a time that left the list (woken, moved, changed) starts fresh if it returns
    const next = times.find((t) => (tries.current.get(t) ?? 0) < 3);
    if (next === undefined) return;
    const n = tries.current.get(next) ?? 0;
    const wait = Math.max(0, next + offset + 1000 * 2 ** n - Date.now());
    if (wait > TIMER_MAX) return;
    const t = setTimeout(() => { tries.current.set(next, n + 1); void qc.invalidateQueries({ queryKey: ['jobs'] }); }, wait);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `times` is derived from `key`
  }, [key, updatedAt, qc]);
}

/** An open detail follows the list: a job whose status, score or matching in the list as the server sent it differs from its cached detail (a
 * wake, any move made elsewhere, or a held skill match settling, which the detail does not poll for) has its detail refetched, so the panel does not keep showing the old state. Called once, from the App, with the list; it
 * reads the raw list, not the shown one, so a move still out (already shown over the list) does not refetch the detail mid-flight. */
export function useFollowJobs(jobs: JobSummary[] | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    for (const j of jobs ? (qc.getQueryData<JobsData>(['jobs'])?.jobs ?? []) : []) {
      const d = qc.getQueryData<JobDetail>(['job', j.id]);
      if (d && (d.status !== j.status || d.score !== j.score || d.matching !== j.matching)) void qc.invalidateQueries({ queryKey: ['job', j.id], exact: true });
    }
  }, [jobs, qc]);
}

/** The copies setting from the cached profile, never fetched here (the App's useProfile fetches it); subscribed, so a note re-renders once it loads. */
export const useDupAuto = () =>
  useQuery({ queryKey: ['profile'], queryFn: () => api<ProfileData>('GET', 'profile'), enabled: false, select: (d: ProfileData) => d.dupAuto }).data;

export const useActivity = () =>
  useQuery({ queryKey: ['activity'], queryFn: () => api<ActivityData>('GET', 'activity'), refetchInterval: 30_000, refetchOnWindowFocus: true });

/** A job's detail, as every view of it reads it. */
export const jobQuery = (id: number | null) => ({ queryKey: ['job', id], queryFn: () => api<JobDetail>('GET', `jobs/${id}`) });
export const useJob = (id: number | null) =>
  useQuery({ ...jobQuery(id), enabled: (q) => id != null && !notFound(q.state.error), refetchInterval: (q) => (q.state.data?.progress || q.state.data?.matching || q.state.data?.otherPosts?.state === 'loading' ? 2000 : false) }); // a job that is not there stays so: a disabled query is skipped by focus, interval and every invalidation (a refetch would flip its notice back to Loading); refetch() still works

/** What is known about a company. One not there is not asked for again, as a job (useJob). */
export const useCompany = (key: string) =>
  useQuery({ queryKey: ['company', key], enabled: (q) => !notFound(q.state.error), queryFn: () => api<CompanyInfo>('GET', `companies/${encodeURIComponent(key)}`), refetchInterval: (q) => (q.state.data?.refreshing ? 2000 : 30_000), refetchOnWindowFocus: true });

export const useRuns = (id: number, kind: RunKind) =>
  useQuery({
    queryKey: ['runs', id, kind], queryFn: () => api<RunRow[]>('GET', `jobs/${id}/runs?kind=${kind}`),
    refetchInterval: (q) => (q.state.data?.some((r) => r.state === 'queued' || r.state === 'running') ? 2000 : false),
  });

export const useIntegrations = () =>
  useQuery({ queryKey: ['integrations'], queryFn: () => api<{ linkedin: LinkedinIntegration; greenhouse?: GreenhouseIntegration }>('GET', 'integrations'), refetchInterval: (q) => (q.state.data?.linkedin.task?.running || q.state.data?.greenhouse?.task?.running ? 2000 : false) }); // an older API has no greenhouse

export const useProfile = () => useQuery({ queryKey: ['profile'], queryFn: () => api<ProfileData>('GET', 'profile') });

export const useLinkedinText = (enabled: boolean) => useQuery({ queryKey: ['profile', 'linkedin-text'], enabled, queryFn: () => api<{ text: string | null }>('GET', 'profile/linkedin-text') });

// Module-wide, not per mount: a save held by a card the user left must not pass for the newest after coming back. It counts saves, not
// values, so A, B, A cannot let the first A pass either.
const saves = new Map<string, number>();

/** For a save whose error shows inline, in a card that may be gone by the time it fails. Call `track(id, lost, shown?)` as the save is
 * made: `newest()` says whether a later save under `id` has been made since; `alive()` whether the card is still mounted (a late success
 * must not act for a card that is gone); `failed()`, on its rejection, toasts `lost` (toast id `id`, so repeats replace) only for the
 * newest save, and only when its error has nowhere to show: the card is gone, or `shown()` (the form holding the error) says it closed. */
export function useLostSave() {
  const mounted = useMounted();
  return (id: string, lost: string, shown: () => boolean = () => true) => {
    const mine = (saves.get(id) ?? 0) + 1;
    saves.set(id, mine);
    const newest = () => saves.get(id) === mine;
    const alive = () => mounted.current;
    return { newest, alive, failed: () => { if (newest() && !(alive() && shown())) toast.error(lost, { id }); } };
  };
}

// Every mutation refreshes the list, all open details (prefix match on ['job']) and the Activity report, except one that writes no activity event
// (`writesActivity` says so for its variables).
const REFRESHED = ['jobs', 'job', 'activity'];
/** The key of every move, answer and archive while it is out: Z waits for them. */
export const DECIDES = ['decision'];
const MOVES = [...DECIDES, 'status'];
/** The key of an answer's Undo while it is out: no look-alike is answered meanwhile. */
export const UNDOES = ['answer-undo'];
export function useApi<V, R = unknown>(fn: (v: V) => Promise<R>, extra: string[] = [], meta?: { silent: true }, scope?: { id: string }, writesActivity: (v: V) => boolean = () => true, mutationKey?: string[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey,
    mutationFn: fn,
    meta,
    scope, // one scope id runs its mutations one at a time, in the order they were made
    onSuccess: (_r, v) => Promise.all([...REFRESHED.filter((k) => k !== 'activity' || writesActivity(v)), ...extra].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
    // An answer or its Undo refused as already made (another tab): the list and the open job are read again, or every next press is refused the same way.
    onError: (e) => { if ((mutationKey === DECIDES || mutationKey === UNDOES) && e instanceof ApiError && e.status === 409) for (const k of ['jobs', 'job']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
}

/** What a status PATCH answers: the job as the detail panel shows it, and the event the move wrote (null when nothing changed, so nothing to Undo). */
type MoveResult = JobDetail & { eventId: number | null; followUpCleared?: true };
const DATED: ReadonlySet<Status> = new Set<Status>(['applied', 'screening', 'interviewing', 'offered', 'negotiation']);
/**
 * `from`: the status the user saw when they chose the move; the server refuses (409) when the job is no longer there.
 * `snoozeUntil`: ISO with offset (`date.toISOString()`), sent for a move into Snoozed (and Change…, Snoozed to Snoozed); the server refuses it with any other target.
 * `snoozeForever`: a move into Snoozed with no wake date; never sent together with `snoozeUntil`.
 * `ending`: with outcome Abandoned only. On a job already Done, null clears it (a pass) and leaving it out keeps it.
 */
type SetStatus = { id: number; status: Status; outcome?: Outcome; note?: string; from?: Status; snoozeUntil?: string; snoozeForever?: true; ending?: Ending | null };
/** `ended` as the server will send it: a Done job edited with no word on its ending keeps it under the same outcome, and one the app
 * moved, edited to Abandoned with no ending, has none. */
const endedAfter = (j: JobSummary, { status, outcome, ending }: SetStatus): JobSummary['ended'] => {
  if (status !== 'done') return undefined;
  if (j.status === 'done' && ending === undefined && j.outcome === outcome) return j.ended;
  return j.appMoved && outcome === 'Abandoned' && !ending ? undefined : endedBy(outcome ?? null, ending);
};
function setStatusIn(d: JobsData, v: SetStatus, at: number): JobsData {
  const { id, status, outcome, snoozeUntil, snoozeForever } = v;
  return { ...d, jobs: d.jobs.map((j) => (j.id === id ? { ...j, status, outcome: outcome ?? null, ended: endedAfter(j, v), appMoved: status === 'done' && j.status === 'done' ? j.appMoved : undefined, snoozeUntil: status === 'snoozed' ? (snoozeForever ? null : (snoozeUntil ?? j.snoozeUntil)) : null, snoozedFrom: status === 'snoozed' ? (j.status === 'snoozed' ? j.snoozedFrom : j.status) : null, wokeAt: null, statusChangedAt: new Date(at).toISOString() } : j)) };
}
function followUpIn(d: JobsData, v: Partial<JobPatch> | undefined): JobsData {
  if (v?.followUpOn === undefined) return d; // another decision: it changes no day
  const { id, followUpOn, followUpReason } = v;
  return { ...d, jobs: d.jobs.map((j) => (j.id === id ? { ...j, followUpOn, followUpReason: followUpOn === null ? null : followUpReason === undefined ? j.followUpReason : followUpReason || null } : j)) };
}

// Per client, so one client's held PATCH never blocks another's.
const chains = new WeakMap<QueryClient, Map<number, Promise<unknown>>>();

// Shown by useJobs while out; one job's moves run in the order made; a refused move stops showing, with nothing to roll back. The success
// write keeps the move if the refresh fails, and the refresh is not awaited so a slow list or detail cannot hold the move open.
export function useSetStatus(meta?: { silent: true }) {
  const qc = useQueryClient();
  // A move to Applied keeps the resume that went out.
  const refresh = () => Promise.all([...REFRESHED, 'resumes'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return useMutation({
    mutationKey: MOVES,
    meta, // silent: the caller shows the error inline; otherwise the toast comes from the app's MutationCache
    // A move to Applied sets a follow-up a week from the user's own calendar day, and a later stage clears a due one: both carry the browser's today.
    mutationFn: ({ id, ...b }: SetStatus) => {
      const moving = chains.get(qc) ?? chains.set(qc, new Map()).get(qc)!;
      if (moving.has(id) && !onlineManager.isOnline()) return Promise.reject(noAnswer());
      const send = () => api<MoveResult>('PATCH', `jobs/${id}/status`, DATED.has(b.status) ? { ...b, today: localDay() } : b);
      const run = (moving.get(id) ?? Promise.resolve()).then(send, send);
      moving.set(id, run);
      const done = () => { if (moving.get(id) === run) moving.delete(id); };
      run.then(done, done);
      return run;
    },
    onError: () => void refresh(),
    onSuccess: (_r, v) => { qc.setQueryData<JobsData>(['jobs'], (d) => d && setStatusIn(d, v, Date.now())); void refresh(); },
  });
}
// The Undo on a move toast: the server takes back only the move that event recorded, and refuses (400) once the job has moved on. A refusal toasts from the MutationCache.
export const useUndoMove = () => useApi(({ id, eventId }: { id: number; eventId: number }) => api<JobDetail>('POST', `jobs/${id}/status/undo`, { eventId }), ['resumes'], { silent: true }, undefined, undefined, UNDOES);
// Undo mutations are silent: the Undo's message says why it was refused (lib/messages).
/** Before an Undo the server would not refuse (a plain write): throws once the job no longer holds what that decision left. */
export async function stillSo(id: number, same: (now: JobDetail) => boolean) {
  if (!same(await api<JobDetail>('GET', `jobs/${id}`))) throw new ApiError(409, 'It has changed since.');
}
/** The note of the move that left the job Done (`JobDetail.doneMove`); '' removes it, and its Undo is the same call with the old note. */
export const useSetMoveNote = () => useApi(({ id, ...b }: { id: number; eventId: number; note: string }) => saveWords(`note:${id}`, () => api<JobDetail>('PATCH', `jobs/${id}/status/note`, b, undefined, true)), ['learning'], { silent: true }, undefined, undefined, DECIDES);
export const useCreateJobs = () => useApi((b: { urls: string[]; dryRun?: boolean }) => api<CreateJobsResult>('POST', 'jobs', b));
// HandForm shows the error inline. A duplicate answer created nothing: it shows at once, with no list refetch to wait for.
export function useCreateManual() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: ManualJobInput) => api<CreateManualResult>('POST', 'jobs/manual', b),
    meta: { silent: true },
    onSuccess: (r) => ('duplicate' in r ? undefined : Promise.all(REFRESHED.map((k) => qc.invalidateQueries({ queryKey: [k] })))),
  });
}
// `intent` and `client` go with a research run, one at a time (the server answers 400 to both). `silent`: the caller shows the error itself.
type RunBody = { id: number; kind: RunKind; fromLink?: boolean } & ({ intent?: 'refresh' | 'stale'; client?: never } | { client: string; intent?: never });
export const useMarkViewed = (meta?: { silent: true }) => useApi((b: { ids: number[] }) => api('POST', 'jobs/viewed', b), [], meta, undefined, () => false); // a viewed mark writes no event
/** The closings up to `upTo` were shown. Silent: an older API has no such route. */
export const useClosedSeen = () => useApi((b: { upTo: string }) => api('POST', 'post-check/seen', b), [], { silent: true }, undefined, () => false);
export const useMarkWakeSeen = (meta?: { silent: true }) => useApi((b: { ids: number[] }) => api('POST', 'jobs/wake-seen', b), [], meta, undefined, () => false); // dismissing the badge writes no event
export const useRun = (meta?: { silent: true }) => useApi(({ id, ...b }: RunBody) => api('POST', `jobs/${id}/run`, b), ['runs', 'company'], meta, undefined, queuesOnly);
/** × (removed) and Undo on one of a job's other posts. */
export const usePostRemoved = () => useApi(({ id, urlKey, removed }: { id: number; urlKey: string; removed: boolean }) => api('PATCH', `jobs/${id}/posts`, { urlKey, removed }), [], undefined, { id: 'posts' }, () => false); // one at a time: an Undo never lands before its ×
/** "Did it go through?" about a form you submitted (backlog 287), and its Undo. The box says what went wrong. */
export const useAnswerSent = (jobId: number) => useApi(({ id, sent }: { id: number; sent: boolean }) => api<JobDetail>('POST', `jobs/${jobId}/sent/${id}`, { sent }), ['resumes'], { silent: true }, undefined, undefined, DECIDES);
export const useReopenSent = (jobId: number) => useApi((id: number) => api<JobDetail>('POST', `jobs/${jobId}/sent/${id}/undo`), ['resumes'], { silent: true }, undefined, undefined, UNDOES);
// A link or a job made another post of a job (backlog 69), and its Undo. The boxes say what went wrong.
export const useLinkPost = () => useApi(({ id, ...b }: { id: number; url: string; confirm?: number }) => api<LinkResult>('POST', `jobs/${id}/links`, b), ['picks'], { silent: true });
export const useSameAs = () => useApi(({ id, into }: { id: number; into: number }) => api<LinkResult>('POST', `jobs/${id}/same-as`, { into }), ['picks'], { silent: true }, undefined, undefined, DECIDES);
export const useUndoLink = () => useApi((change: number) => api('POST', 'jobs/links/undo', { change }), ['picks'], { silent: true }, undefined, undefined, UNDOES);
/** The jobs to pick from for one job: read at each opening. */
export const usePicks = (id: number) => useQuery({ queryKey: ['picks', id], queryFn: () => api<JobPicks>('GET', `jobs/${id}/picks`), gcTime: 0 });
// Don't adjust this job (false) and Adjust it again (true); each queues a score run. The detail line shows the error inline.
export const useSetAdjust = () => useApi(({ id, adjust }: { id: number; adjust: boolean }) => api('PUT', `jobs/${id}/adjust`, { adjust }), ['runs'], { silent: true }, undefined, queuesOnly);
// `others`: the look-alikes answered Different; without them the server takes the flagged job.
/** What a Different says it applied: its Undo names these, never a look it skipped (another window had answered it). */
type Applied = { others?: number[] } | undefined;
export const useNotDuplicate = () => useApi((v: number | { id: number; others: number[] }) => {
  const { id, others } = typeof v === 'number' ? { id: v, others: undefined } : v;
  return api<Applied>('POST', `jobs/${id}/not-duplicate`, others && { others });
}, ['runs'], undefined, undefined, queuesOnly, DECIDES);
/** Its Undo, on a copy that was waiting: `others` are the jobs that answer named. */
export const useUndoNotDuplicate = () => useApi(({ id, others }: { id: number; others: number[] }) => api('POST', `jobs/${id}/not-duplicate/undo`, { others }), ['runs'], { silent: true }, undefined, undefined, UNDOES);
/** `other`: the look-alike the post is the same job as; without it, the flagged one. `into`: the job the link went to (an old API sends none). */
export const useSameCopy = () => useApi((v: number | { id: number; other: number }) => {
  const { id, other } = typeof v === 'number' ? { id: v, other: undefined } : v;
  return api<{ eventId: number; into?: JobRef }>('POST', `jobs/${id}/same`, other === undefined ? undefined : { other });
}, [], undefined, undefined, undefined, DECIDES);
export const useApplyAgain = () => useApi(({ id, on }: { id: number; on: boolean }) => api('POST', `jobs/${id}/apply-again`, { on }), ['runs'], undefined, undefined, queuesOnly);
/** What a notes write knows of the stored note. All read as the request goes, so a write queued behind another sees what that one did.
 * `get`: the note it starts from (undefined: written over whatever is stored). `unanswered`: the last words sent that got no answer, which
 * may have landed. */
type NoteBase = { get: () => string | undefined; unanswered: () => string | undefined; lost: (sent: string) => void; set: (stored: string) => void };
type JobPatch = { id: number; notes?: string; was?: NoteBase; archived?: boolean; followUpOn?: string | null; followUpReason?: string; from?: 'ingested' };
const QUIET_KEYS = new Set(['id', 'notes', 'was', 'followUpOn', 'followUpReason']);
const writesEvent = (v: JobPatch) => !Object.keys(v).every((k) => QUIET_KEYS.has(k)); // notes and follow-up writes record no event; any other key is taken to write one
const queuesOnly = () => false; // a run is only queued: its event appears when it ends, and the poll picks that up
/** `scope`: a job's note, so two saves of it keep their order. The server refuses (409) a note written over one it did not start from. */
export const usePatchJob = (meta?: { silent: true }, scope?: { id: string }) => {
  const qc = useQueryClient();
  return useApi(({ id, was, ...b }: JobPatch) => {
    const send = (notesWas: string | undefined) => api('PATCH', `jobs/${id}`, { ...b, notesWas }, undefined, b.followUpReason !== undefined);
    const write = async () => {
      const from = was?.get();
      const connected = onlineManager.isOnline();
      const r = await send(from).catch((e: unknown) => {
        // Refused, though these may be our own words stored: a write that got no answer landed. Once more, from those.
        const last = was?.unanswered();
        if (e instanceof ApiError && e.status === 409 && last !== undefined && last !== from) return send(last);
        throw e;
      }).catch((e: unknown) => {
        // No answer (dropped, or the server failed part way): the words may be stored. With no connection they never left.
        if (connected && b.notes !== undefined && !(e instanceof ApiError && e.status < 500)) was?.lost(b.notes);
        throw e;
      });
      if (b.notes !== undefined) was?.set(b.notes);
      // Kept though the list read after it fails or is called off, as a status move is.
      qc.setQueryData<JobsData>(['jobs'], (d) => d && followUpIn(d, { id, ...b }));
      return r;
    };
    return b.followUpReason === undefined ? write() : saveWords(`follow:${id}`, write);
  }, [], meta, scope, writesEvent, DECIDES);
};
export const useSetSource = () => useApi(({ id, ...b }: { id: number } & ({ pdfPath: string } | { text: string })) => api('POST', `jobs/${id}/source`, b), [], { silent: true }); // FailedSource shows the error inline
/** As useSetSource, with a PDF chosen in the browser (at most 10 MB). */
export const useSetSourceFile = () => useApi(({ id, file }: { id: number; file: File }) => { const f = new FormData(); f.append('file', file); return api('POST', `jobs/${id}/source/file`, f); }, [], { silent: true });
export const useAddRound = () => useApi(({ id, input }: { id: number; input: RoundInput }) => api('POST', `jobs/${id}/rounds`, input), [], { silent: true }); // RoundForm shows the error inline
export const usePatchRound = () => useApi(({ id, ...b }: { id: number } & RoundPatch) => api('PATCH', `rounds/${id}`, b), [], { silent: true }); // RoundForm and RoundCard show the error inline
export const useDeleteRound = () => useApi((id: number) => api('DELETE', `rounds/${id}`), ['runs'], { silent: true }); // RoundCard shows the error inline
export const useResearchRound = () => useApi((roundId: number) => api('POST', `rounds/${roundId}/research`), ['runs'], undefined, undefined, queuesOnly);
export const usePutProfile = () => useApi((b: { preferences?: Preferences; homeCity?: string | null; resumeText?: string; linkedinText?: string | null; autoDismiss?: AutoDismiss; scoreWeights?: Record<BreakdownKey, number>; useLearned?: boolean; learnRuleMin?: number; apply?: ApplyDetails; applyStop?: ApplyStop; applyReviewAt?: ApplyReviewAt; applyKeepOpenMin?: number; toolCalls?: number; dupAuto?: DupAuto }) => api('PUT', 'profile', b), ['profile', 'integrations', 'learning', 'ai-tools', 'resumes'], { silent: true }, { id: 'profile-put' }); // Preferences, Home city and Auto-dismiss show the error inline (a toast if the card is gone); every profile PUT runs one at a time, so a later choice is never overtaken
/** Only what the person changed: the server merges it, so a page showing old values puts nothing else back. Chips go as added and removed. */
export type ProfilePatch = { preferences?: Partial<Omit<Preferences, 'dealbreakers'>> & { dealbreakers?: { add: string[]; remove: string[] } }; autoDismiss?: Partial<AutoDismiss>; dupAuto?: Partial<DupAuto>; scoreWeights?: Partial<Record<BreakdownKey, number>>; homeCity?: string | null; useLearned?: boolean; learnRuleMin?: number; closedEveryHours?: ProfileData['closedEveryHours'];
  apply?: { [K in keyof ApplyDetails]?: ApplyDetails[K] | null }; applyStop?: ApplyStop; applyReviewAt?: ApplyReviewAt; applyKeepOpenMin?: number; toolCalls?: number; skillShare?: number;
  /** An Undo's: the values it expects to replace. Another one stored is a 409 and nothing changes. */
  expect?: Pick<ProfilePatch, 'applyStop' | 'applyReviewAt' | 'autoDismiss' | 'dupAuto' | 'closedEveryHours'> & { apply?: { fillSelfId?: boolean } } };

/** The answer replaces the cached profile. It resolves to the stored values this write replaced, for the fields it sent: what an Undo
 * sends back, whatever this page was showing. */
export function usePatchProfile() {
  const qc = useQueryClient();
  return useApi(async (b: ProfilePatch) => {
    const { replaced, ...profile } = await api<ProfileData & { replaced: ProfilePatch }>('PATCH', 'profile', b).catch((e: unknown) => {
      // Changed somewhere else: this page shows an old value.
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ['profile'] });
      throw e;
    });
    qc.setQueryData(['profile'], profile);
    // Shown at once: the skills' own re-read below may fail.
    const share = b.skillShare;
    if (share !== undefined) qc.setQueryData<SkillsData>(['skills'], (d) => d && { ...d, settings: { ...d.settings, share } });
    return replaced;
  }, ['profile', 'integrations', 'learning', 'ai-tools', 'post-check', 'skills', 'resumes'], { silent: true }, { id: 'profile-put' }); // one scope with the PUT, so the two never land out of order
}
/**
 * The still-open check's state, asked every 2 s while a round runs. `started` says how many jobs a round seen starting will read.
 * A round seen ending, or one that came and went between two reads (the last check's time moved), refetches the jobs, then `finished`.
 */
export function usePostCheck(on: { started: (of: number) => void; finished: (last: LastCheck) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['post-check'], queryFn: () => api<PostCheckData>('GET', 'post-check'), refetchInterval: (q) => (q.state.data?.running ? 2000 : 60_000) });
  // `at`: the last check's time when no round was running; unknown until one such answer. A round writes it as it goes.
  const seen = useRef<{ running: boolean; at?: string | null }>(undefined);
  useEffect(() => {
    const d = q.data;
    if (!d) return;
    const was = seen.current;
    if (d.running) {
      if (was && !was.running && d.running.of) on.started(d.running.of);
      seen.current = { running: true, at: was?.at };
      return;
    }
    seen.current = { running: false, at: d.last?.at ?? null };
    if (was && d.last && d.last.at !== was.at) {
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      on.finished(d.last);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new answer is the only news; `on` is that render's
  }, [q.data]);
  return q;
}
export const useRunPostCheck = () => useApi(() => api<{ started?: number } | undefined>('POST', 'post-check/run'), ['post-check'], { silent: true });
export const useUploadResume = () => useApi((file: File) => { const f = new FormData(); f.append('file', file); return api('POST', 'profile/resume', f); }, ['profile', 'career', 'resumes'], { silent: true }); // ProfilePage shows the error inline
export const useUploadLinkedin = () => useApi((file: File) => { const f = new FormData(); f.append('file', file); return api('POST', 'profile/linkedin', f); }, ['profile', 'integrations', 'resumes'], { silent: true }); // the LinkedIn row shows the error inline
// One scope per job, so two score writes (a save, a note, a move back) never land out of order (I9).
export const useSetScores = (jobId: number, meta?: { silent: true }) =>
  useApi((b: YourScoresPatch) => api('PUT', `jobs/${jobId}/scores`, b), [], meta, { id: `scores-${jobId}` });
/** One criterion's note, on the same PUT as a rating (its rows ride on `rating_events`), in the job's scope so it never lands out
 * of order with a rating. `silent`: the row shows its own line. A note writes no activity event and lives only on this job's detail
 * (foldNotes over the 'note' rows), so — unlike the useApi default, which refreshes the list and every open detail — only
 * ['job', jobId] is invalidated: the list carries no note (a byte-identical refetch) and an exact key leaves another detail alone. */
export const useSetNote = (jobId: number) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { note: NonNullable<YourScoresPatch['note']> }) => api('PUT', `jobs/${jobId}/scores`, b),
    meta: { silent: true },
    scope: { id: `scores-${jobId}` }, // the job's scores scope, shared with a rating save so the two never land out of order
    onSuccess: () => qc.invalidateQueries({ queryKey: ['job', jobId] }),
  });
};
/** The ratings the job shows: its saves still out, folded in the order made over the saved ones. A failed save is not pending, so it
 * shows what the server has. Only a save's patch names ratings at its top level; a move back (`{ eventId, scores }`) adds nothing.
 * One source for the rows and the overall, so they always agree. */
export function usePendingScores(d: Pick<JobDetail, 'id' | 'yourScores'>): YourScores {
  const pending = useMutationState({
    filters: { status: 'pending', predicate: (m) => m.options.scope?.id === `scores-${d.id}` },
    select: (m) => m.state.variables as Record<string, unknown> | undefined,
  });
  const shown: YourScores = { ...d.yourScores };
  for (const vars of pending) {
    if (vars) for (const k of SCORE_KEYS) {
      if (!(k in vars)) continue;
      const v = vars[k];
      if (typeof v === 'number') shown[k] = v; else delete shown[k];
    }
  }
  return shown;
}
// The Filtered list. A move back shares the job's scores scope, so a card save and a move back never land out of order; the card's
// editor passes `silent` and shows the error itself, the plain Not right button leaves it to the toast.
type RejectedItem = { jobId: number; eventId: number };
// `same`: OK on a moved copy, the user's agreement, on the look-alike `other`; OK all sends neither (not counted). Its Undo takes neither.
type OkItem = RejectedItem & { same?: true; other?: number };
export const useOkRejected = (meta?: { silent: true }) => useApi((b: { items: OkItem[] }) => api('POST', 'jobs/rejected/ok', b), [], meta, undefined, undefined, DECIDES);
export const useUndoOk = () => useApi((b: { items: RejectedItem[] }) => api('POST', 'jobs/rejected/ok/undo', b), [], { silent: true }, undefined, undefined, UNDOES);
export const useMoveBack = (jobId: number, meta?: { silent: true }) =>
  useApi((b: { eventId: number; scores?: YourScoresPatch }) => api<{ eventId?: number }>('POST', `jobs/${jobId}/move-back`, b), [], meta, { id: `scores-${jobId}` }, undefined, DECIDES);
export const useUndoMoveBack = () => useApi(({ id, eventId }: { id: number; eventId?: number }) => api('POST', `jobs/${id}/move-back/undo`, { eventId }), [], { silent: true });
// An answer on a moved copy: Not the same job (same false) or Same job, apply anyway (same true); `eventId` is the move's. Its Undo names the same move.
export const useDupAnswer = (jobId: number) => useApi((b: { same: boolean; eventId: number; others?: number[] }) => api<Applied>('POST', `jobs/${jobId}/duplicate-answer`, b), [], undefined, undefined, undefined, DECIDES);
export const useUndoDupAnswer = (jobId: number) => useApi((b: { eventId: number; others?: number[] }) => api('POST', `jobs/${jobId}/duplicate-answer/undo`, b), [], { silent: true }, undefined, undefined, UNDOES);
// Different job on a folded link (backlog 289): it is a job again. Its Undo names the event the unfold wrote.
export const useUnfold = () => useApi(({ id }: { id: number }) => api<{ eventId: number }>('POST', `jobs/${id}/unfold`), [], undefined, undefined, undefined, DECIDES);
export const useUndoUnfold = () => useApi(({ id, eventId }: { id: number; eventId: number }) => api('POST', `jobs/${id}/unfold/undo`, { eventId }), [], { silent: true }, undefined, undefined, UNDOES);
// Dismissing the "score stale" label (one job, or every stale one). The label goes at once and comes back if the request fails; one error toast
// (silent: the MutationCache stays out), one Undo toast on success. ponytail: Undo sends back the ids the server changed; a refused one is said by the message itself.
const setStale = (qc: QueryClient, ids: Set<number>, stale: boolean) => {
  qc.setQueriesData<JobsData>({ queryKey: ['jobs'] }, (d) => d && { ...d, jobs: d.jobs.map((j) => (ids.has(j.id) ? { ...j, stale } : j)) });
  for (const id of ids) qc.setQueryData<JobDetail>(['job', id], (d) => d && { ...d, stale });
};
function useStaleOkUndo() {
  const qc = useQueryClient();
  return useMutation({
    // Dismiss all can return more ids than one request may carry (LISTED_MAX): send them LISTED_MAX at a time.
    mutationFn: async ({ ids }: { ids: number[] }) => {
      const out: number[] = [];
      for (let i = 0; i < ids.length; i += LISTED_MAX) out.push(...(await api<{ ids: number[] }>('POST', 'jobs/stale-ok/undo', { ids: ids.slice(i, i + LISTED_MAX) })).ids);
      return { ids: out };
    },
    meta: { silent: true },
    onSettled: () => Promise.all(['jobs', 'job', 'profile'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
}
function useDismissStale<V>(send: (v: V) => Promise<{ ids: number[] }>, which: (qc: QueryClient, v: V) => number[], all = false) {
  const qc = useQueryClient();
  const undo = useStaleOkUndo();
  return useMutation({
    mutationKey: DECIDES,
    mutationFn: send,
    meta: { silent: true },
    onMutate: async (v: V) => {
      const ids = new Set(which(qc, v));
      await Promise.all([qc.cancelQueries({ queryKey: ['jobs'] }), qc.cancelQueries({ queryKey: ['profile'] }), ...[...ids].map((id) => qc.cancelQueries({ queryKey: ['job', id] }))]);
      // The Profile banner's count drops at once too: all -> 0; per job -> minus the ids that show the label now and that the server's count includes (never below 0).
      const staleNow = (qc.getQueryData<JobsData>(['jobs'])?.jobs ?? []).filter((j) => ids.has(j.id) && j.stale).length;
      const prev = qc.getQueryData<ProfileData>(['profile'])?.staleCount;
      qc.setQueryData<ProfileData>(['profile'], (d) => d && { ...d, staleCount: all ? 0 : Math.max(0, d.staleCount - staleNow) });
      setStale(qc, ids, false);
      return { ids, prev };
    },
    onError: (_e, _v, c) => {
      if (c) {
        setStale(qc, c.ids, true);
        if (c.prev !== undefined) qc.setQueryData<ProfileData>(['profile'], (d) => d && { ...d, staleCount: c.prev! });
      }
      toast.error(copy.staleOk.failed);
    },
    onSuccess: ({ ids }) => { if (ids.length) toast(copy.staleOk.done, { undo: { said: copy.staleOk.undone, failed: copy.staleOk.undoFailed, run: () => undo.mutateAsync({ ids }) } }); else toast(copy.staleOk.none); },
    onSettled: () => Promise.all(['jobs', 'job', 'profile'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
}
export const useStaleOk = () => useDismissStale((b: { ids: number[] }) => api<{ ids: number[] }>('POST', 'jobs/stale-ok', b), (_qc, b) => b.ids);
export const useStaleOkAll = () => useDismissStale(() => api<{ ids: number[] }>('POST', 'jobs/stale-ok/all'), (qc) => (qc.getQueryData<JobsData>(['jobs'])?.jobs ?? []).filter((j) => j.stale).map((j) => j.id), true);
export const useResumeAi = () => useApi(() => api('POST', 'ai/resume'));
export const useRescoreStale = () => useApi((seen: number) => api('POST', 'jobs/rescore-stale', { seen }), ['profile'], { silent: true }); // the banner says its own failure
// How the scorer learns from you. Polls while a run is running, so its end shows; the section shows every error inline.
export const useLearning = () =>
  useQuery({ queryKey: ['learning'], queryFn: () => api<LearningData>('GET', 'learning'), refetchInterval: (q) => (q.state.data?.run?.state === 'running' ? 2000 : false) });
export const useLearn = () => useApi((b: { fresh?: true }) => api('POST', 'learning/run', b), ['learning'], { silent: true });
export const useAddPref = () => useApi((text: string) => api('POST', 'learning/prefs', { text }), ['learning'], { silent: true });
export const usePatchPref = () => useApi(({ id, ...b }: { id: number } & ({ text: string } | { state: 'deleted' | 'active' } | { on: boolean })) => api('PATCH', `learning/prefs/${id}`, b), ['learning'], { silent: true });
export const useAutoDismissNow = () => useApi((below: number) => api<{ moved: number }>('POST', 'jobs/auto-dismiss', { below }), ['profile'], { silent: true }); // the Auto-dismiss card shows the error inline

// The LinkedIn row shows these errors (a 409 carries the reason) inline.
export const useAddLinkedin = () => useApi(() => api('POST', 'integrations/linkedin'), ['integrations'], { silent: true });
export const useRemoveLinkedin = () => useApi(() => api('DELETE', 'integrations/linkedin'), ['integrations', 'profile', 'resumes'], { silent: true });
export const useLinkedinTask = (kind: 'check' | 'profile') => useApi(() => api('POST', kind === 'check' ? 'integrations/linkedin/check' : 'integrations/linkedin/profile/read'), ['integrations'], { silent: true });
// The Greenhouse row shows these errors inline.
export const useAddGreenhouse = () => useApi(() => api('POST', 'integrations/greenhouse'), ['integrations'], { silent: true });
export const useRemoveGreenhouse = () => useApi(() => api('DELETE', 'integrations/greenhouse'), ['integrations'], { silent: true });
export const useGreenhouseCheck = () => useApi(() => api('POST', 'integrations/greenhouse/check'), ['integrations'], { silent: true });
export const useGreenhouseLogout = () => useApi(() => api('POST', 'integrations/greenhouse/logout'), ['integrations'], { silent: true });
export const useLinkedinLogout = () => useApi(() => api('POST', 'integrations/linkedin/logout'), ['integrations', 'profile'], { silent: true });

/** One answer from the live LinkedIn view; undefined when nothing changed within 15 s (204). */
export const pollFrames = <F = ViewFrame>(after: number, signal?: AbortSignal, path = 'integrations/linkedin/view/frame') => api<F | undefined>('GET', `${path}?after=${after}`, undefined, signal);

// Scheduled searches. One key prefix, so a search mutation refreshes the list and every open run history. The page shows each error inline,
// except Add anyway's (the toast).
export function useSearches() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['searches'],
    queryFn: async () => {
      const prev = qc.getQueryData<SearchesData>(['searches'])?.searches;
      const before = new Map(Array.isArray(prev) ? prev.map((s) => [s.id, s]) : []);
      const d = await api<SearchesData>('GET', 'searches');
      // A run that ended (seen running, or started and ended between two polls) may have added jobs and has a new card: the Inbox and
      // that search's history show them now, not on their own polls.
      const ended = (Array.isArray(d?.searches) ? d.searches : []).filter((s) => {
        const b = before.get(s.id);
        return b && !s.running && (b.running || b.last?.at !== s.last?.at || b.last?.state !== s.last?.state);
      });
      if (ended.length) for (const k of ['jobs', 'activity']) void qc.invalidateQueries({ queryKey: [k] });
      for (const s of ended) void qc.invalidateQueries({ queryKey: ['searches', 'runs', s.id] });
      return d;
    },
    refetchInterval: (q) => (q.state.data?.searches?.some((s) => s.running) ? 2000 : 30_000),
  });
}
/** `live`: the search list says this search runs, so a run started by the schedule shows without waiting for its own poll. */
export const useSearchRuns = (id: number, live: boolean, days: number | null) =>
  useQuery({ queryKey: ['searches', 'runs', id, days], placeholderData: keepPreviousData, queryFn: () => api<SearchRunsData>('GET', `searches/${id}/runs${days === null ? '' : `?days=${days}`}`), refetchInterval: (q) => (live || q.state.data?.runs?.[0]?.state === 'running' ? 2000 : false) });
/** One run's hit rows, fetched only while its card is open: the runs list carries counts, not rows. The key sits under ['searches'], so every search mutation refetches the open rows with the list; a finished run's own rows fetch when its card shows them, not from a refresh. `enabled` guards a future `forceMount` - today the card's unmounting already enforces the laziness. */
export const useRunHits = (searchId: number, runId: number, enabled: boolean) =>
  useQuery({ queryKey: ['searches', 'runs', searchId, 'hits', runId], queryFn: () => api<SearchHitView[]>('GET', `searches/${searchId}/runs/${runId}/hits`), enabled });
export const useSaveSearch = () => useApi(({ id, input }: { id: number | null; input: SearchInput }) => api<SearchView>(id == null ? 'POST' : 'PUT', id == null ? 'searches' : `searches/${id}`, input), ['searches'], { silent: true });
/** The deleted search's runs leave the cache before the list refreshes, so they are never refetched (the API answers 404 for them). */
export function useDeleteSearch() {
  const qc = useQueryClient();
  return useApi((id: number) => api('DELETE', `searches/${id}`).then(() => qc.removeQueries({ queryKey: ['searches', 'runs', id] })), ['searches'], { silent: true });
}
export const useRunSearch = () => useApi((id: number) => api('POST', `searches/${id}/run`), ['searches'], { silent: true });
export const useAddHit = () => useApi((hitId: number) => api<{ jobId: number }>('POST', `searches/hits/${hitId}/add`), ['searches']);

/**
 * One write at a time per button (every Apply for me write button): a click while that button's write is in flight does
 * nothing. `isPending` disables a button only after the next render, so two clicks in one tick would both send (the second
 * refused, as a toast); the ref is set at once. Each button has its own key, so no button waits on another: Stop is never
 * blocked by Take control. `pending(key)` is that button's own in-flight state, for its `disabled`.
 */
export function useOnce(): { once: (key: string, write: () => Promise<unknown>) => void; pending: (key: string) => boolean } {
  const busy = useRef(new Set<string>());
  const [, rerender] = useState(0);
  return {
    once: (key, write) => {
      if (busy.current.has(key)) return;
      busy.current.add(key);
      rerender((n) => n + 1);
      // The error is the mutation's own (a toast, or the card's inline line); here it only ends the write.
      void write().catch(() => undefined).finally(() => { busy.current.delete(key); rerender((n) => n + 1); });
    },
    pending: (key) => busy.current.has(key),
  };
}

// Apply for me. Every write refreshes the Applying tab, the run, its basics and saved answers (prefix ['apply']), and the jobs.
const OPEN: readonly string[] = APPLY_OPEN_STATES;
/** Each run's id and state, in the summary's order: what the Inbox and Board show of a run (applying, Applied, back in the Inbox). */
const runStates = (d?: ApplyData) => d && [d.now, ...d.queue, ...d.finished].map((r) => r && `${r.id}:${r.state}`).join();
// A run moving (stopped, closed, submitted) or the live run changing moves its job between the Inbox, the Applying tab and the Board:
// the jobs refresh with the poll that saw it, not on their own 30 s idle poll.
export const useApply = () => {
  const qc = useQueryClient();
  return useQuery({ queryKey: ['apply'], queryFn: async () => {
    const before = runStates(qc.getQueryData<ApplyData>(['apply']));
    const d = await api<ApplyData>('GET', 'apply');
    if (before !== undefined && before !== runStates(d)) void Promise.all(['jobs', 'job'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    return d;
  }, refetchInterval: (q) => (q.state.data?.now || q.state.data?.queue.length ? 2000 : 30_000), refetchOnWindowFocus: true });
};
/** Labs: Apply for me (Beta) is on. False while loading or when the read failed: every surface that gates on it stays hidden until it is known. */
export const useApplyEnabled = (): boolean => useApply().data?.enabled === true;
/** Whether a run may be drawn (its panel tab): Labs is on, or the run is at "Did it go through?", which stays until you answer it. */
export const useRunShown = () => {
  const d = useApply().data;
  return (runId: number) => d?.enabled === true || !!d?.finished.some((r) => r.id === runId && r.state === 'confirm');
};
/** Turn it on or off. Off with runs answers 409 until their ids are in `stopRuns`; the Labs card shows its own error. */
export const useSetApplyEnabled = () => useApi((b: { enabled: boolean; stopRuns?: number[] }) => api<EnabledResult>('POST', 'apply/enabled', b), ['apply', 'health'], { silent: true });
export const useApplyRun = (id: number | null) =>
  useQuery({ queryKey: ['apply', 'runs', id], enabled: id != null, queryFn: () => api<ApplyRunDetail>('GET', `apply/runs/${id}`), refetchInterval: (q) => (q.state.data && OPEN.includes(q.state.data.state) ? 1000 : false) });
export const useApplyBasics = () =>
  useQuery({ queryKey: ['apply', 'basics'], queryFn: () => api<{ fullName: string | null; email: string | null; phone: string | null; city: string | null }>('GET', 'apply/basics') });
export const useSavedAnswers = () => useQuery({ queryKey: ['apply', 'answers'], queryFn: () => api<SavedAnswer[]>('GET', 'apply/answers') });

type Skip = 'copy-applied' | 'not-in-inbox' | 'already-submitted' | 'no-url' | 'url-refused' | 'open';
/** POST /apply's answer: the jobs it queued, with their runs, and the ones it refused, with why. */
export type Enqueued = { queued: { jobId: number; runId: number }[]; skipped: { id: number; why: Skip }[] };
export const useEnqueue = (meta?: { silent: true }) => useApi((ids: number[]) => api<Enqueued>('POST', 'apply', { ids }), ['apply'], meta);
export const useApplyAction = () => useApi(({ id, action }: { id: number; action: 'remove' | 'close' }) => api('DELETE', `apply/runs/${id}?action=${action}`), ['apply']);
const STOP = ['apply', 'stop'];
/** How long a Stop waits for its answer before the buttons are free again. */
export const STOP_GIVES_UP = 10_000;
/** When each run's Stop was last answered. */
const answered = new WeakMap<QueryClient, Map<number, number>>();
/**
 * The one Stop of a run, whatever button it is on: a second stop is read by the server as "close the form". `stopping` holds every such
 * button: while a stop is out, and after one was taken until what the button is drawn from (`readFrom`) has been read again.
 * `stop` asks again inside the click, so two presses in one tick send one. Refused because the run ended while the press was on its
 * way: its card says how, so no error. No answer in 10 s: an error, the buttons free, and the run read again.
 */
export function useStop(runId: number, readFrom: unknown[]) {
  const qc = useQueryClient();
  const out = { mutationKey: STOP, predicate: (m: { state: { variables?: unknown } }) => m.state.variables === runId };
  const run = useApi(async (id: number) => {
    const late = new AbortController();
    const t = setTimeout(() => late.abort(new ApiError(503, DOWN)), STOP_GIVES_UP);
    try {
      try { await api('DELETE', `apply/runs/${id}?action=stop`, undefined, late.signal); }
      catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        const { state } = await api<ApplyRunDetail>('GET', `apply/runs/${id}`, undefined, late.signal);
        if (state !== 'submitted' && state !== 'confirm' && state !== 'closed') throw e;
      }
    } catch (e) {
      void qc.invalidateQueries({ queryKey: ['apply'] });
      throw e;
    } finally { clearTimeout(t); }
    if (!answered.has(qc)) answered.set(qc, new Map());
    answered.get(qc)!.set(id, Date.now());
  }, ['apply'], undefined, undefined, undefined, STOP);
  const taken = () => (answered.get(qc)?.get(runId) ?? -1) >= (qc.getQueryState(readFrom)?.dataUpdatedAt ?? 0);
  const busy = useIsMutating(out) > 0;
  return {
    stopping: busy || taken(),
    stop: () => (qc.isMutating(out) || taken() ? Promise.resolve() : run.mutateAsync(runId)),
  };
}
export const useRunNext = () => useApi((id: number) => api('POST', `apply/runs/${id}/next`), ['apply']);
export const usePauseQueue = () => useApi((paused: boolean) => api('POST', 'apply/pause', { paused }), ['apply']);
export const useStartOver = () => useApi((id: number) => api<{ id: number }>('POST', `apply/runs/${id}/start-over`), ['apply']);
/** Open a closed run's last page again, under your control: a new run. A 409 says why not, in the message bar. */
const reopenKey = (runId: number) => ['apply', 'reopen', String(runId)];
export const useReopen = (runId: number) => useApi(() => api<{ id: number }>('POST', `apply/runs/${runId}/reopen`), ['apply'], undefined, undefined, undefined, reopenKey(runId));
/** Whether this run's reopen is still out, read wherever it is drawn. */
export const useReopening = (runId: number) => useIsMutating({ mutationKey: reopenKey(runId) }) > 0;
// A refusal (4xx) says its own reason; anything else, that the answer did not go. The box keeps it either way.
export const useAnswer = (runId: number) => useApi((b: AnswerInput) => api('POST', `apply/runs/${runId}/answer`, b).catch((e: unknown) => {
  throw e instanceof ApiError && e.status < 500 ? e : new ApiError(503, "Couldn't send your answer. Try again.");
}), ['apply']);
/** `mine`: your edited box, rewritten instead of a fresh draft. `drafted: false`: no new draft, the earlier one is kept. */
export const useDraftAgain = (runId: number) => useApi((b: { fieldId: string; mine?: string }) => api<{ drafted: boolean }>('POST', `apply/runs/${runId}/draft`, b), ['apply']);
/** Reload the run's page: the input route's `reload`, which answers once it has loaded, or refuses (409) with why. */
export const useReload = (runId: number) => useApi(() => api('POST', `apply/runs/${runId}/input`, { type: 'reload' }), ['apply']);
export const useControl = (runId: number) => useApi((take: boolean) => api('POST', `apply/runs/${runId}/control`, { take }), ['apply']);
/** `page`: the server's name for the page that was checked (`review.key`); it refuses if another one waits now. */
export const useApprove = (runId: number) => useApi((page?: string) => api('POST', `apply/runs/${runId}/submit`, page ? { page } : undefined), ['apply']);
export const useConfirmSent = (runId: number) => useApi((sent: boolean) => api('POST', `apply/runs/${runId}/confirm`, { sent }), ['apply']);
export type AttachResult = { result: 'taken' } | { result: 'refused'; reason: string };
const attachScope = (runId: number) => `attach-${runId}`;
/** Attach a file you chose, or your saved resume (`'saved'`), to the open form. Errors show in the card, not as a toast. */
export const useAttachFile = (runId: number) =>
  useApi((file: File | 'saved') => {
    if (file === 'saved') return api<AttachResult>('POST', `apply/runs/${runId}/file`, { saved: true });
    const body = new FormData();
    body.append('file', file);
    return api<AttachResult>('POST', `apply/runs/${runId}/file`, body);
  }, ['apply'], { silent: true }, { id: attachScope(runId) });
/** True while an attach is in flight: Take control, Hand back and Try again answer 409 meanwhile. */
export const useAttaching = (runId: number) =>
  useMutationState({ filters: { status: 'pending', predicate: (m) => m.options.scope?.id === attachScope(runId) } }).length > 0;
export const useKeepOpen = (runId: number) => useApi(() => api('POST', `apply/runs/${runId}/keep-open`), ['apply']);
// The Saved answers form shows the error inline.
export const useAddAnswer = () => useApi((b: SavedAnswerInput) => api<SavedAnswer>('POST', 'apply/answers', b), ['apply'], { silent: true });
export const usePatchAnswer = () => useApi(({ id, ...b }: { id: number } & SavedAnswerInput) => api<SavedAnswer>('PATCH', `apply/answers/${id}`, b), ['apply'], { silent: true });
export const useDeleteAnswer = () => useApi((id: number) => api('DELETE', `apply/answers/${id}`), ['apply']);

// AI tools (MCP servers). Every write refreshes the list, a refused one too (a 409 means the screen was stale). Both add forms (Add server, and Add report folder via usePatchMcpServerInline) show their own error (a failed start has output to show); the rest toast.
export type AiToolsData = { servers: McpServerView[]; customAllowed: boolean; reportsRoot: string };
export type AiProbe = { name: string; folders?: ReportsFolder[]; tail: string };
export const useAiTools = () => useQuery({ queryKey: ['ai-tools'], queryFn: () => api<AiToolsData>('GET', 'ai-tools') });
/** The folders under a Reports root (a probe starts the server, so it is cached under its own key, which a write does not refresh). */
// Retry once, unless it would only say the same again: a refusal (4xx) or a 503 with the server's own reason (reports-mcp missing). A dropped connection reads as DOWN and is tried once more.
export const useAiProbe = (root: string | null, enabled = true) =>
  useQuery({ queryKey: ['ai-probe', root], enabled: enabled && !!root, staleTime: 60_000, retry: (n, e) => !(e instanceof ApiError && ((e.status >= 400 && e.status < 500) || (e.status === 503 && e.message !== DOWN))) && n < 1, queryFn: () => api<AiProbe>('POST', 'ai-tools/probe', { kind: 'reports', root }) });
function useAiMutation<V, R = unknown>(fn: (v: V) => Promise<R>, meta?: { silent: true }) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, meta, onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['ai-tools'] }), qc.invalidateQueries({ queryKey: ['chat'] })]) });
}
export const useAddMcpServer = () => useAiMutation((b: AddServer) => api<McpServerView>('POST', 'ai-tools/servers', b), { silent: true });
const patchServer = ({ id, ...b }: { id: number } & PatchServer) => api<McpServerView>('PATCH', `ai-tools/servers/${id}`, b);
/** A roots save: the new list, and `base`, the list the screen rendered, so the server refuses it when another write got there first. */
const plain = (l: { root: string; include: string[] }[]) => l.map(({ root, include }) => ({ root, include })); // the schema is strict: no name or folders
export const rootsPatch = (id: number, rendered: ReportsRootView[], next: { root: string; include: string[] }[]) => ({ id, roots: plain(next), base: plain(rendered) });
/** Removing the server from its last folder's trash: `base` is the list rendered, so the server stays when another tab added a folder. The plain Remove sends no base. */
export const rootsRemove = (id: number, rendered?: ReportsRootView[]) => ({ id, base: rendered && plain(rendered) });
export const usePatchMcpServer = () => useAiMutation(patchServer);
/** The "+ Add report folder" form's own patch: its failure shows under the form (a toast cannot carry a start failure's output). */
export const usePatchMcpServerInline = () => useAiMutation(patchServer, { silent: true });
export const useRemoveMcpServer = () => useAiMutation(({ id, base }: ReturnType<typeof rootsRemove>) => api('DELETE', `ai-tools/servers/${id}`, base && { base }));
export const useTestMcpServer = () => useAiMutation((id: number) => api<McpServerView>('POST', `ai-tools/servers/${id}/test`));

// Desktop shell only: the API has a `shell` key on /health, and answers /ai/auth and /browser, only there. Off the shell nothing below runs.
export interface AiAuth { loggedIn: boolean; method: string | null; /** Error lines the sign-in CLI has printed so far (a counter: two identical lines are two). */ errors?: number; /** False once the API's sign-in CLI has ended (its time cap, a cancel); absent from an older API. */ loginOpen?: boolean; email?: string | null }
export interface BrowserState { installed: boolean; installing: boolean; percent: number | null; error: 'disk' | 'install' | 'config' | null; /** With error 'disk': free bytes on the short folder (null when unknown). */ freeBytes?: number | null }
// Re-asked every 5 s until it answers once (the API may still be starting); shell mode never changes in a run.
export const useHealth = () => useQuery({ queryKey: ['health'], queryFn: () => api<{ shell?: object }>('GET', 'health'), refetchInterval: (q) => (q.state.data ? false : 5000), refetchOnWindowFocus: false });
/** Whether the setup page was finished, kept by the API in its data folder (browser storage is per origin and the shell's port changes). */
export const useSetup = (enabled: boolean) => useQuery({ queryKey: ['setup'], enabled, staleTime: Infinity, refetchOnWindowFocus: false, queryFn: () => api<{ done: boolean }>('GET', 'setup') });
/** Moves on at once; a failed save only means the setup page shows again next time. */
export function useFinishSetup() {
  const qc = useQueryClient();
  return () => { qc.setQueryData(['setup'], { done: true }); api('POST', 'setup/done').catch(() => undefined); };
}
/**
 * `poll`: a sign-in is open, so ask every 2 s. Otherwise ask every 30 s (and on focus) only while it can matter: signed out, or the API
 * paused the AI for sign-in (so a sign-out done elsewhere shows). A signed-in user with no such pause is not polled. Anything not
 * recognised as that quiet state keeps asking.
 */
export function useAiAuth(enabled: boolean, poll = false) {
  const qc = useQueryClient();
  // Reads the jobs list's cache without fetching it (disabled): App's own useJobs keeps it fresh.
  const authPause = useQuery({ queryKey: ['jobs'], queryFn: fetchJobs, enabled: false, select: (d: JobsData) => d.aiPaused?.kind === 'ai_auth' }).data === true;
  const watching = (loggedIn: boolean | undefined) => loggedIn !== true || authPause;
  // A pause for sign-in just appeared: ask now rather than at the next tick.
  useEffect(() => { if (enabled && authPause) void qc.invalidateQueries({ queryKey: ['ai-auth'] }); }, [enabled, authPause, qc]);
  return useQuery({
    queryKey: ['ai-auth'], enabled, queryFn: () => api<AiAuth>('GET', 'ai/auth'),
    refetchInterval: (q) => (poll ? 2000 : watching(q.state.data?.loggedIn) ? 30_000 : false),
    refetchOnWindowFocus: (q) => watching(q.state.data?.loggedIn),
  });
}
export const useBrowser = (enabled: boolean) => useQuery({ queryKey: ['browser'], enabled, queryFn: () => api<BrowserState>('GET', 'browser'), refetchInterval: (q) => (q.state.data?.installing ? 1000 : 30_000) });
/** Starts the download; the status it answers with is shown at once, then polled. */
export function useInstallBrowser() {
  const qc = useQueryClient();
  return () => api<BrowserState>('POST', 'browser/install').then((s) => qc.setQueryData(['browser'], s), () => qc.invalidateQueries({ queryKey: ['browser'] }));
}

export const skillsQuery = { queryKey: ['skills'], queryFn: () => api<SkillsData>('GET', 'skills') };
/** A list is being read, or about to be: a changed text is read by itself where its switch is on. With the match off only a read
 * already running counts. */
export const listReading = (d: SkillsData) => (d.list.sources.resume || d.list.sources.linkedin) && (d.list.state === 'running' || (d.list.state === 'none' && d.settings.mode === 'on'));
export const useSkills = () => useQuery({
  ...skillsQuery,
  refetchInterval: (q) => {
    const d = q.state.data;
    const due = !!d && (listReading(d) || (d.settings.mode === 'on' && d.list.state === 'done' && !d.list.held && d.list.changed.some((k) => (k === 'resume' ? d.settings.autoResume : d.settings.autoLinkedin))));
    return !due ? false : d.paused ? 10_000 : 2000;
  },
});

/** Why a job's skills are not in yet: a match queued or running, or waiting on the list or a pause. */
const SKILLS_PENDING = new Set<JobSkills['reason']>(['queued', 'running', 'paused', 'list pending']);
export function useJobSkills(d: Pick<JobDetail, 'id' | 'matching' | 'skillScore' | 'scoredAt' | 'scoreShare'>) {
  const qc = useQueryClient();
  const q = useQuery({
    // The job's own numbers are in the key: a new score or a settled match asks again.
    queryKey: ['jobSkills', d.id, `${d.matching} ${d.skillScore} ${d.scoredAt}`],
    enabled: d.scoreShare != null,
    queryFn: () => api<JobSkills>('GET', `jobs/${d.id}/skills`),
    placeholderData: (was, of) => (of?.queryKey[1] === d.id ? was : undefined),
    refetchInterval: (x) => (!SKILLS_PENDING.has(x.state.data?.reason ?? null) ? false : x.state.data?.waiting ? 10_000 : 2000),
  });
  // A match that waited on a pause settles without the job polling: the job and the list are asked again.
  const pending = SKILLS_PENDING.has(q.data?.reason ?? null);
  const was = useRef(pending);
  useEffect(() => {
    if (was.current && !pending) for (const key of [['job', d.id], ['jobs']]) void qc.invalidateQueries({ queryKey: key });
    was.current = pending;
  }, [pending, d.id, qc]);
  return q;
}

/** PUT /skills, one at a time. A patch given as a function is made from the list as it is when its turn comes, so its Undo is
 * true after the change before it. */
export type SkillsBody = Omit<SkillsPatch, 'edits'> & { edits?: Record<string, NonNullable<SkillsPatch['edits']>[number][1]> };
export const usePutSkills = () => {
  const qc = useQueryClient();
  return useApi(
    async (b: SkillsBody | ((skills: SkillsData['skills']) => Promise<SkillsBody | null>)) => {
      const body = typeof b === 'function' ? await b((await qc.fetchQuery({ ...skillsQuery, staleTime: 0 })).skills) : b;
      return body && api<SkillsData>('PUT', 'skills', body); // null: nothing left to change
    },
    ['skills', 'jobSkills', 'report-found'], { silent: true }, { id: 'skills' }, () => false,
  );
};
const useListAction = (path: 'read' | 'stop' | 'undo') => useReportWrite(() => api<SkillsData>('POST', `skills/${path}`), ['skills', 'jobSkills', 'jobs', 'job']);
export const useReadSkills = () => useListAction('read');
export const useStopSkills = () => useListAction('stop');
/** Puts back the list from before the last read. */
export const useUndoSkills = () => useListAction('undo');
/** The reading of your reports; null when no Reports tool is linked. */
export const useReportSkills = () => useQuery({
  queryKey: ['report-skills'], queryFn: () => api<ReportSkillsStatus | null>('GET', 'report-skills'),
  refetchInterval: (q) => (q.state.data?.state === 'running' ? 2000 : false),
});
/** The last list that loaded: a load that fails, on a new key too, takes nothing off the screen. */
const lastFound = new WeakMap<QueryClient, FoundSkill[]>();
/** The skills your reports show: asked again as a reading moves on, and after a new list of your own skills. */
export function useFoundSkills() {
  const { data: status } = useReportSkills();
  // Only the list's date, from what My skills has read: a fetch of its own at every mount would ask twice.
  const { data: madeAt } = useQuery({ ...skillsQuery, refetchOnMount: false, select: (d) => d.list.madeAt });
  const qc = useQueryClient();
  const found = useQuery({
    queryKey: ['report-found', status?.state, status?.read, status?.readAt, madeAt], enabled: !!status,
    queryFn: async () => { const list = await api<FoundSkill[]>('GET', 'report-skills/found'); lastFound.set(qc, list); return list; },
  });
  return { data: found.data ?? lastFound.get(qc), dataUpdatedAt: found.dataUpdatedAt, isError: found.isError, refetch: found.refetch };
}
/** A write about the reports, or about the reading of your list. Whatever its answer, a refusal too, what it is about is asked again: a page left behind would have
 * every next press refused as well, and with the tool unlinked meanwhile the box goes. */
function useReportWrite<V, R>(fn: (v: V) => Promise<R>, keys = ['report-skills', 'report-found'], own?: { meta: { silent: true }; scope: { id: string } }) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, ...own, onSettled: () => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] }))) });
}
export const useReadReports = () => useReportWrite(() => api<ReportSkillsStatus | null>('POST', 'report-skills/read'));
export const useStopReports = () => useReportWrite(() => api<ReportSkillsStatus | null>('POST', 'report-skills/stop'));
export const useReportFolder = () => useReportWrite((b: ReportFolderPatch) => api<ReportSkillsStatus | null>('PUT', 'report-skills/folders', b));
/** An answer changes My skills too, so `turn`, which saves it or takes it back, takes its turn with the other writes of it. */
export const useReportAnswer = () => useReportWrite(
  (turn: () => Promise<string | void>) => turn(), ['report-found', 'report-skills', 'skills', 'jobSkills', 'jobs', 'job'], { meta: { silent: true }, scope: { id: 'skills' } },
);
export const useMatchJob = (id: number) => useApi(() => api<JobSkills>('POST', `jobs/${id}/skills`), ['jobSkills'], undefined, undefined, () => false);

/** The code the Chrome extension pairs with. Desktop app only: the route answers only the shell. */
const PAIRING = ['extension-pairing'];
export function useExtensionPairing(enabled: boolean) {
  return useQuery({ queryKey: PAIRING, enabled, queryFn: () => api<ExtensionPairing>('GET', 'extension-pairing'), refetchOnWindowFocus: true });
}
/** A new code; the old one stops at once. Silent: the screen says a failure itself. */
export function useNewPairing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ExtensionPairing>('POST', 'extension-pairing'),
    meta: { silent: true },
    // A read still out from before the change would bring the dead code back over the new one.
    onSuccess: async (d) => { await qc.cancelQueries({ queryKey: PAIRING }); qc.setQueryData(PAIRING, d); },
  });
}

/** The career record (Labs, Optimized resumes). Data comes also while it is off: show by `on`. */
const CAREER = ['career'];
export const useCareer = () => useQuery({ queryKey: CAREER, queryFn: () => api<CareerView>('GET', 'career'), refetchInterval: (q) => (q.state.data?.state === 'running' ? 2000 : false) });
export type CareerDone = { view: CareerView; undo: CareerPatch[]; undone?: number };
/** Every write answers with the record: it is shown at once. One at a time, so each Undo restores the state before its own. */
function useCareerWrite<V, R>(fn: (v: V) => Promise<R>, view: (r: R) => CareerView, meta?: { silent: true }, stale: string[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn, meta, scope: { id: 'career' },
    onMutate: () => qc.cancelQueries({ queryKey: CAREER }),
    onSuccess: (r) => { qc.setQueryData(CAREER, view(r)); for (const k of stale) void qc.invalidateQueries({ queryKey: [k] }); },
    onError: () => { void qc.invalidateQueries({ queryKey: CAREER }); },
  });
}
export const useCareerEdit = () => useCareerWrite((e: CareerEdit) => api<CareerDone>('POST', 'career/edit', e), (r) => r.view, { silent: true }, ['resumes']);
export const useCareerRead = () => useCareerWrite(() => api<CareerView>('POST', 'career/read'), (r) => r, undefined, ['resumes']);
export const useCareerStop = () => useCareerWrite(() => api<CareerView>('POST', 'career/stop'), (r) => r);
// The switch changes which resume applications get, so everything that names or matches against it is read again.
export const useCareerOn = () => useCareerWrite((on: boolean) => api<CareerView>('POST', 'career/on', { on }), (r) => r, { silent: true }, ['jobs', 'job', 'skills', 'resumes', 'profile']);

/** The general resume (Resumes tab). Every route is a 404 while Optimized resumes is off, so `on` says whether to ask. */
export const useGeneralResume = (on: boolean) => useQuery({ queryKey: ['resumes'], enabled: on, queryFn: () => api<GeneralView>('GET', 'resumes/general'), refetchInterval: (q) => (working(q.state.data?.state) ? 1000 : false) });
/** The reading view of one print; a print never changes, so each hash is asked for once. */
export const useResumeView = (hash: string | null) => useQuery({ queryKey: ['resumes', 'view', hash], enabled: hash !== null, staleTime: Infinity, queryFn: () => api<{ html: string }>('GET', `resumes/general/view?hash=${encodeURIComponent(hash!)}`) });
export const useApproveResume = () => useApi((hash: string) => api<GeneralView>('POST', 'resumes/general/approve', { hash }), ['skills', 'resumes', 'profile'], { silent: true }); // the page shows the error inline
export type As = 'pdf' | 'word';
async function saveFile(path: string, as?: string): Promise<void> {
  const { blob, name } = await apiBlob(path);
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: as ?? name ?? 'resume.pdf' }).click();
  // Later, not now: older Safari and iOS read the address after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url));
}
export const downloadGeneral = (as: As) => saveFile(`resumes/general/pdf?as=${as}`);
/** A failure is toasted (query-client). */
export const useDownloadResume = () => useMutation({ mutationFn: downloadGeneral });

/** Wording suggestions for the general resume. Under `['resumes']`, so whatever reads the resume again reads these too. */
const WORDING = ['resumes', 'wording'];
const WORDING_PATH = 'resumes/general/wording';
export const useWording = (on: boolean) => useQuery({ queryKey: WORDING, enabled: on, queryFn: () => api<WordingView>('GET', WORDING_PATH), refetchInterval: (q) => (q.state.data?.state === 'finding' ? 2000 : false) });
/** One write at a time; each answers with the view. Silent: the page says a failure in place. */
function useWordingWrite<V>(fn: (v: V) => Promise<WordingView>, stale: string[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn, meta: { silent: true }, scope: { id: 'wording' },
    // A read still out from before the write would bring the old draft back over the new one.
    onMutate: () => qc.cancelQueries({ queryKey: WORDING }),
    onSuccess: (r) => { qc.setQueryData(WORDING, r); for (const k of stale) void qc.invalidateQueries({ queryKey: [k] }); },
  });
}
export const useWordingFind = () => useWordingWrite(() => api<WordingView>('POST', `${WORDING_PATH}/find`));
export const useWordingStop = () => useWordingWrite(() => api<WordingView>('POST', `${WORDING_PATH}/stop`));
/** The body is made when its turn comes, from the view as it then is: a second press does not send the first one's `updatedAt`. */
export function usePutWording() {
  const qc = useQueryClient();
  return useWordingWrite((body: (v: WordingView) => WordingPut) => api<WordingView>('PUT', WORDING_PATH, body(qc.getQueryData<WordingView>(WORDING)!)));
}
export const useApproveWording = () => useWordingWrite((shown: { updatedAt: number; hash: string }) => api<WordingView>('POST', `${WORDING_PATH}/approve`, shown), ['resumes', 'skills', 'profile']);
export const useUndoWording = () => useWordingWrite(() => api<WordingView>('POST', `${WORDING_PATH}/undo`), ['resumes', 'skills', 'profile']);
export const downloadWording = (as: As) => saveFile(`${WORDING_PATH}/pdf?as=${as}`);

/** A resume for one job (backlog 248). The list's key is the views' prefix: invalidate it `exact`. */
const JOB_RESUMES = ['resumes', 'jobs'];
export const jobResumeKey = (jobId: number) => [...JOB_RESUMES, jobId];
export const useJobResume = (jobId: number) => useQuery({ queryKey: jobResumeKey(jobId), queryFn: () => api<JobResumeView>('GET', `resumes/jobs/${jobId}`), refetchInterval: (q) => (q.state.data?.state === 'making' || q.state.data?.asking ? 2000 : false) });
export const useJobResumes = (on: boolean) => useQuery({ queryKey: JOB_RESUMES, enabled: on, queryFn: () => api<JobResumeRow[]>('GET', 'resumes/jobs'), refetchInterval: (q) => (q.state.data?.some((r) => r.state === 'making') ? 2000 : false) });
export const approvedNews = (jobId: number) => `approved-${jobId}`;
/** One write at a time per job (`isMutating({ mutationKey: ['job-resume', id] })` says one is out); each answers with the job's view.
 * `ends`: what stood approved no longer does, so the Undo of "Approved." goes. */
function useJobResumeWrite<V>(jobId: number, fn: (v: V) => Promise<JobResumeView>, stale: (v: V) => boolean = () => false, ends = false) {
  const qc = useQueryClient();
  const key = jobResumeKey(jobId);
  return useMutation({
    mutationKey: ['job-resume', jobId], mutationFn: fn, meta: { silent: true }, scope: { id: `job-resume:${jobId}` },
    // A read still out from before the write would bring the old view back over the new one.
    onMutate: () => qc.cancelQueries({ queryKey: key, exact: true }),
    // Refused as gone or changed: what is on screen is behind.
    onError: (e) => { if (e instanceof ApiError && (e.status === 409 || e.status === 404)) for (const k of [key, JOB_RESUMES]) void qc.invalidateQueries({ queryKey: k, exact: true }); },
    onSuccess: (r, v) => {
      if (ends) { unsay(approvedNews(jobId)); forgetUndo(approvedNews(jobId)); }
      qc.setQueryData(key, r);
      void qc.invalidateQueries({ queryKey: JOB_RESUMES, exact: true });
      if (stale(v)) for (const k of ['career', 'skills', 'resumes', 'jobs', 'job']) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
}
/** make, stop, reopen, keep: no body. */
export const useJobResumeAct = (jobId: number, act: 'make' | 'stop' | 'reopen' | 'keep') => useJobResumeWrite(jobId, () => api<JobResumeView>('POST', `resumes/jobs/${jobId}/${act}`), undefined, act === 'reopen');
/** The body is made when its turn comes, from the view as it then is. A + , a x, an Undo or a Yes writes outside the draft. */
export function usePutJobResume(jobId: number) {
  const qc = useQueryClient();
  const sent = useRef(new WeakSet<object>());
  return useJobResumeWrite(jobId, async (body: (v: JobResumeView) => JobResumePut) => {
    const made = body(qc.getQueryData<JobResumeView>(jobResumeKey(jobId))!);
    if (made.answer || made.yes) sent.current.add(body);
    return api<JobResumeView>('PUT', `resumes/jobs/${jobId}`, made);
  }, (body) => sent.current.has(body));
}
export const useApproveJobResume = (jobId: number) => useJobResumeWrite(jobId, (shown: { updatedAt: number; hash: string }) => api<JobResumeView>('POST', `resumes/jobs/${jobId}/approve`, shown), undefined, true);
export const useUndoJobResume = (jobId: number) => useJobResumeWrite(jobId, (sent: { was: 'approve' | 'keep'; at: number }) => api<JobResumeView>('POST', `resumes/jobs/${jobId}/undo`, sent));
export const useDeleteJobResume = (jobId: number, sent = false) => useJobResumeWrite(jobId, () => api<JobResumeView>('DELETE', `resumes/jobs/${jobId}${sent ? '?sent=true' : ''}`), undefined, true);
/** "Ask for a change" (backlog 250). It is out for as long as the AI takes, so it is no part of the one-at-a-time writes: a line can be saved
 * meanwhile. Its key is theirs, so what waits for a write to end waits for it too. */
export function useAskJobResume(jobId: number) {
  const qc = useQueryClient();
  const key = jobResumeKey(jobId);
  return useMutation({
    mutationKey: ['job-resume', jobId, 'ask'], meta: { silent: true },
    mutationFn: (ask: { updatedAt: number; text: string }) => api<JobResumeAsked>('POST', `resumes/jobs/${jobId}/ask`, ask),
    onSuccess: async ({ view }) => {
      await qc.cancelQueries({ queryKey: key, exact: true });
      // What was answered meanwhile may be newer: a save, or a Keep that left no draft.
      const now = qc.getQueryData<JobResumeView>(key)?.review?.updatedAt ?? Infinity;
      if ((view.review?.updatedAt ?? 0) >= now) qc.setQueryData(key, view);
      else void qc.invalidateQueries({ queryKey: key, exact: true });
    },
    onError: () => { void qc.invalidateQueries({ queryKey: key, exact: true }); },
  });
}
export const useStopAskJobResume = (jobId: number) => useMutation({ meta: { silent: true }, mutationFn: () => api<JobResumeView>('POST', `resumes/jobs/${jobId}/ask/stop`) });
export const downloadSentResume = (jobId: number, sent: { id: number; name: string }, as: As) => saveFile(`resumes/jobs/${jobId}/sent/${sent.id}?as=${as}`, as === 'word' ? sent.name.replace(/\.pdf$/, '.docx') : sent.name);
export const downloadJobResume = (jobId: number, of: 'draft' | 'approved', as: As) => saveFile(`resumes/jobs/${jobId}/pdf?of=${of}&as=${as}`);

/** The clean-up and Purge now (backlog 251). Read again whenever Labs opens: which jobs are Done changes everywhere. */
const CLEANUP = ['resumes', 'cleanup'];
export const useResumeCleanup = () => useQuery({ queryKey: CLEANUP, staleTime: 0, refetchOnMount: 'always', queryFn: () => api<ResumeCleanup>('GET', 'resumes/cleanup') });
export function useResumeDays() {
  const qc = useQueryClient();
  return useMutation({ meta: { silent: true }, mutationFn: (days: number) => api<ResumeCleanup>('PUT', 'resumes/cleanup', { days }), onSuccess: (r) => { qc.setQueryData(CLEANUP, r); } });
}
/** `key`: the list on screen. Whatever comes back, what is shown of resumes is read again. */
export function usePurgeResumes() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true }, mutationFn: (key: string) => api<ResumeCleanup>('POST', 'resumes/purge', { key }),
    onSuccess: (r) => { qc.setQueryData(CLEANUP, r); for (const k of ['resumes', 'job']) void qc.invalidateQueries({ queryKey: [k] }); },
    onError: () => { void qc.invalidateQueries({ queryKey: ['resumes'] }); },
  });
}
