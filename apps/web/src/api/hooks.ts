import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { localDay, type AutoDismiss, type CreateJobsResult, type CreateManualResult, type JobDetail, type JobsData, type LearningData, type LinkedinIntegration, type ManualJobInput, type Outcome, type Preferences, type ProfileData, type RoundInput, type RoundPatch, type RunKind, type RunRow, SCORE_KEYS, hasRatings, type Status, type YourScores, type YourScoresPatch, type ViewFrame, type SearchesData, type SearchInput, type SearchRunView, type SearchView, type ActivityData } from '@jh/shared';
import { toast } from 'sonner';
import { useMounted } from '@/lib/use-mounted';
import { api } from './client';

export const hasPending = (d?: JobsData) => !!d && (!!d.aiPaused || d.jobs.some((j) => j.progress));

export const useJobs = () =>
  useQuery({ queryKey: ['jobs'], queryFn: () => api<JobsData>('GET', 'jobs'), refetchInterval: (q) => (hasPending(q.state.data) ? 2000 : 30_000), refetchOnWindowFocus: true }); // idle: catches jobs added from another tab or the API

export const useActivity = () =>
  useQuery({ queryKey: ['activity'], queryFn: () => api<ActivityData>('GET', 'activity'), refetchInterval: 30_000, refetchOnWindowFocus: true });

export const useJob = (id: number | null) =>
  useQuery({ queryKey: ['job', id], enabled: id != null, queryFn: () => api<JobDetail>('GET', `jobs/${id}`), refetchInterval: (q) => (q.state.data?.progress ? 2000 : false), refetchOnWindowFocus: true });

export const useRuns = (id: number, kind: RunKind) =>
  useQuery({
    queryKey: ['runs', id, kind], queryFn: () => api<RunRow[]>('GET', `jobs/${id}/runs?kind=${kind}`),
    refetchInterval: (q) => (q.state.data?.some((r) => r.state === 'queued' || r.state === 'running') ? 2000 : false),
  });

export const useIntegrations = () =>
  useQuery({ queryKey: ['integrations'], queryFn: () => api<{ linkedin: LinkedinIntegration }>('GET', 'integrations'), refetchInterval: (q) => (q.state.data?.linkedin.task?.running ? 2000 : false) });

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
function useApi<V, R = unknown>(fn: (v: V) => Promise<R>, extra: string[] = [], meta?: { silent: true }, scope?: { id: string }, writesActivity: (v: V) => boolean = () => true) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    meta,
    scope, // one scope id runs its mutations one at a time, in the order they were made
    onSuccess: (_r, v) => Promise.all([...REFRESHED.filter((k) => k !== 'activity' || writesActivity(v)), ...extra].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
}

type SetStatus = { id: number; status: Status; outcome?: Outcome; note?: string };
const setStatusIn = (d: JobsData | undefined, { id, status, outcome }: SetStatus) =>
  d && { ...d, jobs: d.jobs.map((j) => (j.id === id ? { ...j, status, outcome: outcome ?? null, statusChangedAt: new Date().toISOString() } : j)) };

// Optimistic: the card moves at once; on error only THIS job's previous row is restored, so a concurrent successful move is not undone.
export function useSetStatus() {
  const qc = useQueryClient();
  const refresh = () => Promise.all(REFRESHED.map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return useMutation({
    // A move to Applied sets a follow-up a week from the user's own calendar day, so it carries the browser's today.
    mutationFn: ({ id, ...b }: SetStatus) => api('PATCH', `jobs/${id}/status`, b.status === 'applied' ? { ...b, today: localDay() } : b),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ['jobs'] });
      const prev = qc.getQueryData<JobsData>(['jobs'])?.jobs.find((j) => j.id === v.id);
      qc.setQueryData<JobsData>(['jobs'], (d) => setStatusIn(d, v));
      return { prev };
    },
    // The toast comes from the app's MutationCache. Restore the captured row only if the cache still shows THIS mutation's optimistic
    // status; a later move of the same job has superseded it, so the refetch below settles the truth instead.
    onError: (_e, v, ctx) => {
      if (ctx?.prev) qc.setQueryData<JobsData>(['jobs'], (d) => d && { ...d, jobs: d.jobs.map((j) => (j.id === v.id && j.status === v.status ? ctx.prev! : j)) });
      void refresh();
    },
    onSuccess: refresh,
  });
}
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
export const useRun = (meta?: { silent: true }) => useApi(({ id, ...b }: RunBody) => api('POST', `jobs/${id}/run`, b), ['runs'], meta, undefined, queuesOnly);
// Don't adjust this job (false) and Adjust it again (true); each queues a score run. The detail line shows the error inline.
export const useSetAdjust = () => useApi(({ id, adjust }: { id: number; adjust: boolean }) => api('PUT', `jobs/${id}/adjust`, { adjust }), ['runs'], { silent: true }, undefined, queuesOnly);
export const useNotDuplicate = () => useApi((id: number) => api('POST', `jobs/${id}/not-duplicate`), ['runs'], undefined, undefined, queuesOnly);
type JobPatch = { id: number; notes?: string; archived?: boolean; followUpOn?: string | null; followUpReason?: string };
const QUIET_KEYS = new Set(['id', 'notes', 'followUpOn', 'followUpReason']);
const writesEvent = (v: JobPatch) => !Object.keys(v).every((k) => QUIET_KEYS.has(k)); // notes and follow-up writes record no event; any other key is taken to write one
const queuesOnly = () => false; // a run is only queued: its event appears when it ends, and the poll picks that up
export const usePatchJob = () => useApi(({ id, ...b }: JobPatch) => api('PATCH', `jobs/${id}`, b), [], undefined, undefined, writesEvent);
export const useSetSource = () => useApi(({ id, ...b }: { id: number } & ({ pdfPath: string } | { text: string })) => api('POST', `jobs/${id}/source`, b), [], { silent: true }); // FailedSource shows the error inline
export const useAddRound = () => useApi(({ id, input }: { id: number; input: RoundInput }) => api('POST', `jobs/${id}/rounds`, input), [], { silent: true }); // RoundForm shows the error inline
export const usePatchRound = () => useApi(({ id, ...b }: { id: number } & RoundPatch) => api('PATCH', `rounds/${id}`, b), [], { silent: true }); // RoundForm and RoundCard show the error inline
export const useDeleteRound = () => useApi((id: number) => api('DELETE', `rounds/${id}`), ['runs'], { silent: true }); // RoundCard shows the error inline
export const useResearchRound = () => useApi((roundId: number) => api('POST', `rounds/${roundId}/research`), ['runs'], undefined, undefined, queuesOnly);
export const usePutProfile = () => useApi((b: { preferences?: Preferences; homeCity?: string | null; resumeText?: string; linkedinText?: string | null; autoDismiss?: AutoDismiss; useLearned?: boolean }) => api('PUT', 'profile', b), ['profile', 'integrations', 'learning'], { silent: true }, { id: 'profile-put' }); // Preferences, Home city and Auto-dismiss show the error inline (a toast if the card is gone); every profile PUT runs one at a time, so a later choice is never overtaken
export const useUploadResume = () => useApi((file: File) => { const f = new FormData(); f.append('file', file); return api('POST', 'profile/resume', f); }, ['profile'], { silent: true }); // ProfilePage shows the error inline
export const useUploadLinkedin = () => useApi((file: File) => { const f = new FormData(); f.append('file', file); return api('POST', 'profile/linkedin', f); }, ['profile', 'integrations'], { silent: true }); // the LinkedIn row shows the error inline
// One scope per job, so a Set then a reset of one score never land out of order (I9). Each row holds its own instance (6a F1).
export const useSetScores = (jobId: number, meta?: { silent: true }) =>
  useApi((b: YourScoresPatch & { source?: 'back' | 'undo' }) => api('PUT', `jobs/${jobId}/scores`, b), [], meta, { id: `scores-${jobId}` });
/** Back to the AI's scores: one PUT clearing all six, in the job's scope. It resolves to the ratings it cleared, for Undo, read when the
 * request runs (so a Set queued ahead of it is in them); with none it sends nothing and resolves to null (a double press). */
export function useBackToAi(jobId: number) {
  const qc = useQueryClient();
  return useApi(async (): Promise<YourScores | null> => {
    const was = qc.getQueryData<JobDetail>(['job', jobId])?.yourScores ?? {};
    if (!hasRatings(was)) return null;
    await api('PUT', `jobs/${jobId}/scores`, { ...Object.fromEntries(SCORE_KEYS.map((k) => [k, null])), source: 'back' });
    return was;
  }, [], { silent: true }, { id: `scores-${jobId}` });
}
/** The ratings the job shows: its saves still out (Set, reset, Undo), folded in the order made over the saved ones. A failed save is not
 * pending, so it shows what the server has. Only a save's patch names ratings at its top level; Back (no variables: its ratings stay until
 * it lands, so a row can still be changed under it) and a move back (`{ eventId, scores }`) add nothing. One source for the rows and the
 * overall, so they always agree. */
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
// Rejected automatically. Not right shares the job's scores scope, so a card save and a move back never land out of order; the card's
// editor passes `silent` and shows the error itself, the plain Not right button leaves it to the toast.
type RejectedItem = { jobId: number; eventId: number };
export const useOkRejected = () => useApi((b: { items: RejectedItem[] }) => api('POST', 'jobs/rejected/ok', b));
export const useUndoOk = () => useApi((b: { items: RejectedItem[] }) => api('POST', 'jobs/rejected/ok/undo', b));
export const useMoveBack = (jobId: number, meta?: { silent: true }) =>
  useApi((b: { eventId: number; scores?: YourScoresPatch }) => api('POST', `jobs/${jobId}/move-back`, b), [], meta, { id: `scores-${jobId}` });
export const useUndoMoveBack = () => useApi((jobId: number) => api('POST', `jobs/${jobId}/move-back/undo`));
export const useResumeAi = () => useApi(() => api('POST', 'ai/resume'));
export const useRescoreStale = () => useApi(() => api('POST', 'jobs/rescore-stale'), ['profile']);
// How the scorer learns from you. Polls while a run is running, so its end shows; the section shows every error inline.
export const useLearning = () =>
  useQuery({ queryKey: ['learning'], queryFn: () => api<LearningData>('GET', 'learning'), refetchInterval: (q) => (q.state.data?.run?.state === 'running' ? 2000 : false) });
export const useLearn = () => useApi((b: { fresh?: true }) => api('POST', 'learning/run', b), ['learning'], { silent: true });
export const useAddPref = () => useApi((text: string) => api('POST', 'learning/prefs', { text }), ['learning'], { silent: true });
export const usePatchPref = () => useApi(({ id, ...b }: { id: number } & ({ text: string } | { state: 'deleted' | 'active' })) => api('PATCH', `learning/prefs/${id}`, b), ['learning'], { silent: true });
export const useAutoDismissNow = () => useApi((below: number) => api<{ moved: number }>('POST', 'jobs/auto-dismiss', { below }), ['profile'], { silent: true }); // the Auto-dismiss card shows the error inline

// The LinkedIn row shows these errors (a 409 carries the reason) inline.
export const useAddLinkedin = () => useApi(() => api('POST', 'integrations/linkedin'), ['integrations'], { silent: true });
export const useRemoveLinkedin = () => useApi(() => api('DELETE', 'integrations/linkedin'), ['integrations', 'profile'], { silent: true });
export const useLinkedinTask = (kind: 'check' | 'profile') => useApi(() => api('POST', kind === 'check' ? 'integrations/linkedin/check' : 'integrations/linkedin/profile/read'), ['integrations'], { silent: true });
export const useLinkedinLogout = () => useApi(() => api('POST', 'integrations/linkedin/logout'), ['integrations', 'profile'], { silent: true });

/** One answer from the live LinkedIn view; undefined when nothing changed within 15 s (204). */
export const pollFrames = (after: number, signal?: AbortSignal) => api<ViewFrame | undefined>('GET', `integrations/linkedin/view/frame?after=${after}`, undefined, signal);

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
export const useSearchRuns = (id: number, live: boolean) =>
  useQuery({ queryKey: ['searches', 'runs', id], queryFn: () => api<SearchRunView[]>('GET', `searches/${id}/runs`), refetchInterval: (q) => (live || q.state.data?.[0]?.state === 'running' ? 2000 : false) });
export const useSaveSearch = () => useApi(({ id, input }: { id: number | null; input: SearchInput }) => api<SearchView>(id == null ? 'POST' : 'PUT', id == null ? 'searches' : `searches/${id}`, input), ['searches'], { silent: true });
/** The deleted search's runs leave the cache before the list refreshes, so they are never refetched (the API answers 404 for them). */
export function useDeleteSearch() {
  const qc = useQueryClient();
  return useApi((id: number) => api('DELETE', `searches/${id}`).then(() => qc.removeQueries({ queryKey: ['searches', 'runs', id] })), ['searches'], { silent: true });
}
export const useRunSearch = () => useApi((id: number) => api('POST', `searches/${id}/run`), ['searches'], { silent: true });
export const useAddHit = () => useApi((hitId: number) => api<{ jobId: number }>('POST', `searches/hits/${hitId}/add`), ['searches']);
