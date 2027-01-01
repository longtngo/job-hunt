import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { StrictMode, type ReactNode } from 'react';
import { copy } from '@jh/shared';
import { toast } from '@/lib/messages';
import { server } from '../test/setup';
import { detail, testQueryClient } from '../test/fixtures';
import { createQueryClient } from './query-client';
import {
  hasPending, useActivity, useAddAnswer, useAnswer, useApply, useApplyAction, useApplyRun, useApprove, useConfirmSent, useControl, useCreateManual, useDeleteAnswer, useDeleteRound, useDraftAgain, useEnqueue,
  useDupAnswer, useJob, useJobs, useKeepOpen, useOkRejected, useSameCopy, useUndoDupAnswer, useUndoNotDuplicate, useUndoOk, useMarkViewed, useMoveBack, useNotDuplicate, usePatchAnswer, usePatchJob, usePauseQueue, useResearchRound, useRun, useRunNext, useRuns, useSetAdjust, useSetNote, useSetScores, useSetStatus, useStartOver, useUndoMove, useSetMoveNote, useSetSourceFile,
  usePutProfile, useLostSave, useJobSkills, useMatchJob, useSkills, useSearches, useSearchRuns, useAddHit, useAiProbe, useWakeRefetch,
  usePostRemoved, downloadGeneral, useApproveResume, useCareerOn, useGeneralResume, useUploadResume,
} from './hooks';
vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: { error: vi.fn() } }));


const wrap = (qc: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const j = (progress?: object) => ({ id: 1, status: 'initialized', ...(progress && { progress }) });

describe('hasPending', () => {
  it('true for progress or aiPaused; false otherwise', () => {
    expect(hasPending({ jobs: [j({ step: 1, label: 'x' }) as never], noProfile: false, rejected: [], line: 5 })).toBe(true);
    expect(hasPending({ jobs: [j() as never], aiPaused: { kind: 'ai_auth', message: '' }, noProfile: false, rejected: [], line: 5 })).toBe(true);
    expect(hasPending({ jobs: [j() as never], noProfile: false, rejected: [], line: 5 })).toBe(false);
    expect(hasPending(undefined)).toBe(false);
  });
});

// The production client with only the wait between tries shortened: the retry count is the real one.
const productionClient = () => { const qc = createQueryClient(); qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } }); return qc; };

describe('useAiProbe retry', () => {
  // the production client retries a failed query once; retryDelay 0 keeps the retry arm fast
  const retrying = productionClient;
  const calls = async (status: number) => {
    let n = 0;
    server.use(http.post('*/api/ai-tools/probe', () => { n++; return HttpResponse.json({ message: 'nope' }, { status }); }));
    const { result } = renderHook(() => useAiProbe('/home/u/x'), { wrapper: wrap(retrying()) });
    await waitFor(() => expect(result.current.isError).toBe(true));
    return n;
  };
  it('does not retry a 4xx: the folder was refused, asking again cannot help', async () => {
    expect(await calls(400)).toBe(1);
    expect(await calls(404)).toBe(1);
  });
  it('still retries a 5xx once', async () => { expect(await calls(500)).toBe(2); });
});

describe('hooks', () => {
  it('useJobs polls every 2s while pending, then slows down', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [j(++n < 3 ? { step: 1, label: 'x' } : undefined)], noProfile: false, rejected: [], line: 5 })));
    const qc = new QueryClient();
    renderHook(() => useJobs(), { wrapper: wrap(qc) });
    await waitFor(() => expect(n).toBe(3), { timeout: 6000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(3);
  }, 12000);

  it('useJobs polls every 2s while pending and every 30s when idle', async () => {
    let pending = true;
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [j(pending ? { step: 1, label: 'x' } : undefined)], noProfile: false, rejected: [], line: 5 })));
    const qc = new QueryClient();
    renderHook(() => useJobs(), { wrapper: wrap(qc) });
    const interval = () => {
      const q = qc.getQueryCache().find({ queryKey: ['jobs'] });
      const f = q?.observers[0]?.options.refetchInterval;
      return typeof f === 'function' && q ? f(q) : f;
    };
    await waitFor(() => expect(qc.getQueryData(['jobs'])).toBeTruthy());
    expect(interval()).toBe(2000);
    pending = false;
    await act(() => qc.refetchQueries({ queryKey: ['jobs'] }));
    expect(interval()).toBe(30_000);
  });

  it('useJobs refetches when the window or the tab regains focus', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs', () => { n++; return HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }); }));
    renderHook(() => useJobs(), { wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect(n).toBe(1));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(n).toBe(2));
    act(() => { window.dispatchEvent(new Event('visibilitychange')); }); // a browser-tab switch still counts
    await waitFor(() => expect(n).toBe(3));
  });

  it('useJob polls while the job has progress', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json(j(++n < 2 ? { step: 2, label: 'x' } : undefined))));
    renderHook(() => useJob(1), { wrapper: wrap(new QueryClient()) });
    await waitFor(() => expect(n).toBe(2), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(2);
  }, 12000);

  it('useJob polls while the other posts are being looked for', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs/1', () => HttpResponse.json({ ...j(), otherPosts: { state: ++n < 2 ? 'loading' : 'done', items: [] } })));
    renderHook(() => useJob(1), { wrapper: wrap(new QueryClient()) });
    await waitFor(() => expect(n).toBe(2), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(2);
  }, 12000);

  it('usePostRemoved sends the post and the choice, refetches the job, and leaves the Activity report alone', async () => {
    let one = 0, act_ = 0;
    const sent: unknown[] = [];
    server.use(
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...j(), n: ++one })),
      http.get('*/api/activity', () => HttpResponse.json({ events: [], n: ++act_ })),
      http.patch('*/api/jobs/1/posts', async ({ request }) => { sent.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
    );
    const { result } = renderHook(() => ({ b: useJob(1), a: useActivity(), m: usePostRemoved() }), { wrapper: wrap(new QueryClient()) });
    await waitFor(() => expect([one, act_]).toEqual([1, 1]));
    await act(() => result.current.m.mutateAsync({ id: 1, urlKey: 'a', removed: true }));
    expect(sent).toEqual([{ urlKey: 'a', removed: true }]);
    await waitFor(() => expect(one).toBe(2));
    expect(act_).toBe(1);
  });

  it('mutation invalidates jobs and job queries', async () => {
    let list = 0, one = 0;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [j()], n: ++list })),
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...j(), n: ++one })),
      http.patch('*/api/jobs/1/status', async ({ request }) => HttpResponse.json(await request.json())),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ a: useJobs(), b: useJob(1), m: useSetStatus() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(list + one).toBe(2));
    await act(() => result.current.m.mutateAsync({ id: 1, status: 'applied' }));
    await waitFor(() => expect(list + one).toBe(4));
  });

  it('a profile save invalidates jobs too (Rejected cards read the setting), with profile, integrations and learning', async () => {
    server.use(http.put('*/api/profile', async ({ request }) => HttpResponse.json(await request.json())));
    const qc = new QueryClient();
    const inv = vi.spyOn(qc, 'invalidateQueries');
    const { result } = renderHook(() => usePutProfile(), { wrapper: wrap(qc) });
    await act(() => result.current.mutateAsync({ learnRuleMin: 3 }));
    const keys = inv.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    for (const k of ['profile', 'integrations', 'learning', 'jobs']) expect(keys).toContain(JSON.stringify([k]));
  });

  it('a note-only save refreshes only that job\'s detail: not the list, not Activity, not another open detail', async () => {
    // The note lives on JobDetail (foldNotes over the 'note' rows), never on the list's JobSummary, so
    // refetching ['jobs'] for a note pulls a byte-identical payload. The exact ['job', id] key also leaves
    // another open detail alone, where the ['job'] prefix refetches every open job.
    let list = 0, one = 0, two = 0, act_ = 0;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5, n: ++list })),
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...j(), n: ++one })),
      http.get('*/api/jobs/2', () => HttpResponse.json({ ...j(), n: ++two })),
      http.get('*/api/activity', () => HttpResponse.json({ events: [], n: ++act_ })),
      http.put('*/api/jobs/1/scores', async ({ request }) => HttpResponse.json(await request.json())),
    );
    const qc = new QueryClient();
    const { result } = renderHook(
      () => ({ a: useJobs(), b: useJob(1), c: useJob(2), act: useActivity(), note: useSetNote(1) }),
      { wrapper: wrap(qc) },
    );
    await waitFor(() => expect(list + one + two + act_).toBe(4));
    await act(() => result.current.note.mutateAsync({ note: { pay: 'x' } }));
    await waitFor(() => expect(one).toBe(2)); // the noted job's detail refreshes
    await new Promise((r) => setTimeout(r, 200));
    expect(list).toBe(1); // the list carries no note, so it is not refetched
    expect(two).toBe(1); // another open detail is not refetched: the key is exact, not the ['job'] prefix
    expect(act_).toBe(1); // a note writes no activity event
  });

  it('a move to Applied or a later stage sends the browser\'s calendar day as today; other moves send none', async () => {
    const bodies: unknown[] = [];
    server.use(http.patch('*/api/jobs/1/status', async ({ request }) => { bodies.push(await request.json()); return HttpResponse.json({}); }));
    const { result } = renderHook(() => useSetStatus(), { wrapper: wrap(new QueryClient()) });
    const TZ = process.env.TZ;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-22T03:30:00Z'));
      process.env.TZ = 'America/Los_Angeles'; // still the 21st there
      await act(() => result.current.mutateAsync({ id: 1, status: 'applied' }));
      process.env.TZ = 'Asia/Tokyo';
      await act(() => result.current.mutateAsync({ id: 1, status: 'applied' }));
      for (const status of ['screening', 'interviewing', 'offered', 'negotiation', 'ingested'] as const) await act(() => result.current.mutateAsync({ id: 1, status }));
    } finally {
      vi.useRealTimers();
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    }
    const tokyo = (status: string) => ({ status, today: '2026-11-22' });
    expect(bodies).toEqual([{ status: 'applied', today: '2026-11-21' }, ...['applied', 'screening', 'interviewing', 'offered', 'negotiation'].map(tokyo), { status: 'ingested' }]);
  });

  it('every mutation also refreshes the Activity report (a delete, status move, manual add)', async () => {
    let n = 0;
    server.use(
      http.get('*/api/activity', () => HttpResponse.json({ events: [], n: ++n })),
      http.delete('*/api/rounds/1', () => HttpResponse.json({})),
      http.patch('*/api/jobs/1/status', async ({ request }) => HttpResponse.json(await request.json())),
      http.post('*/api/jobs/manual', () => HttpResponse.json({ jobId: 2 })),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ a: useActivity(), del: useDeleteRound(), st: useSetStatus(), man: useCreateManual() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(n).toBe(1));
    await act(() => result.current.del.mutateAsync(1));
    await waitFor(() => expect(n).toBe(2));
    await act(() => result.current.st.mutateAsync({ id: 1, status: 'applied' }));
    await waitFor(() => expect(n).toBe(3));
    await act(() => result.current.man.mutateAsync({ company: 'C', title: 'T' } as never));
    await waitFor(() => expect(n).toBe(4));
  });

  it('edits that write no activity event leave the Activity report alone: mark viewed and a notes-only patch', async () => {
    let act_ = 0;
    let jobsN = 0;
    server.use(
      http.get('*/api/activity', () => HttpResponse.json({ events: [], n: ++act_ })),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], rejected: [], noProfile: false, line: 5, n: ++jobsN })),
      http.post('*/api/jobs/viewed', () => HttpResponse.json({})),
      http.patch('*/api/jobs/1', () => HttpResponse.json({})),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ a: useActivity(), j: useJobs(), view: useMarkViewed(), patch: usePatchJob() }), { wrapper: wrap(qc) });
    await waitFor(() => expect([act_, jobsN]).toEqual([1, 1]));
    await act(() => result.current.view.mutateAsync({ ids: [1] }));
    await waitFor(() => expect(jobsN).toBe(2)); // the list still refreshes
    await act(() => result.current.patch.mutateAsync({ id: 1, notes: 'n' }));
    await waitFor(() => expect(jobsN).toBe(3));
    expect(act_).toBe(1);
    await act(() => result.current.patch.mutateAsync({ id: 1, archived: true }));
    await waitFor(() => expect(act_).toBe(2)); // an archive writes an event
    await act(() => result.current.patch.mutateAsync({ id: 1, notes: 'n', archived: false }));
    await waitFor(() => expect(act_).toBe(3)); // notes with anything else is not notes-only
  });

  it('a follow-up-only patch and the edits that only queue a run leave Activity alone; an archive and a delete refetch it', async () => {
    let act_ = 0;
    server.use(
      http.get('*/api/activity', () => HttpResponse.json({ events: [], n: ++act_ })),
      http.patch('*/api/jobs/1', () => HttpResponse.json({})),
      http.post('*/api/jobs/1/run', () => HttpResponse.json({})),
      http.put('*/api/jobs/1/adjust', () => HttpResponse.json({})),
      http.post('*/api/jobs/1/not-duplicate', () => HttpResponse.json({})),
      http.post('*/api/rounds/1/research', () => HttpResponse.json({})),
      http.delete('*/api/rounds/1', () => HttpResponse.json({})),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ a: useActivity(), patch: usePatchJob(), run: useRun(), adj: useSetAdjust(), nd: useNotDuplicate(), rr: useResearchRound(), del: useDeleteRound() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(act_).toBe(1));
    const still = async (go: () => Promise<unknown>) => { await act(go); await new Promise((r) => setTimeout(r, 50)); expect(act_).toBe(1); };
    await still(() => result.current.patch.mutateAsync({ id: 1, followUpOn: '2026-12-01', followUpReason: 'x' }));
    await still(() => result.current.patch.mutateAsync({ id: 1, followUpOn: null, notes: 'n' }));
    await still(() => result.current.run.mutateAsync({ id: 1, kind: 'research' }));
    await still(() => result.current.adj.mutateAsync({ id: 1, adjust: true }));
    await still(() => result.current.nd.mutateAsync(1));
    await still(() => result.current.rr.mutateAsync(1));
    await act(() => result.current.patch.mutateAsync({ id: 1, followUpOn: null, archived: true }));
    await waitFor(() => expect(act_).toBe(2)); // one key outside the list writes an event
    await act(() => result.current.del.mutateAsync(1));
    await waitFor(() => expect(act_).toBe(3));
  });

  it('useRun also refreshes the run index', async () => {
    let runs = 0;
    server.use(
      http.get('*/api/jobs/1/runs', () => HttpResponse.json([{ n: ++runs }])),
      http.post('*/api/jobs/1/run', () => HttpResponse.json({})),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ a: useRuns(1, 'research'), m: useRun() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(runs).toBe(1));
    await act(() => result.current.m.mutateAsync({ id: 1, kind: 'research' }));
    await waitFor(() => expect(runs).toBe(2));
  });
});

describe('a refused answer', () => {
  it('a 409 on any answer or its Undo reads the list and the open job again; another failure or another write does not', async () => {
    let lists = 0, details = 0, status = 409;
    const refuse = () => HttpResponse.json({ message: 'x' }, { status });
    server.use(
      http.get('*/api/jobs', () => { lists++; return HttpResponse.json({ jobs: [] }); }),
      http.get('*/api/jobs/1', () => { details++; return HttpResponse.json(detail(1)); }),
      http.post('*/api/jobs/*', refuse),
      http.patch('*/api/jobs/1/posts', refuse),
    );
    const { result } = renderHook(() => ({ j: useJobs(), d: useJob(1), same: useSameCopy(), not: useNotDuplicate(), undoNot: useUndoNotDuplicate(), dup: useDupAnswer(1), undoDup: useUndoDupAnswer(1), ok: useOkRejected(), undoOk: useUndoOk(), post: usePostRemoved() }), { wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect([lists, details]).toEqual([1, 1]));
    const answers = [
      () => result.current.same.mutateAsync(1),
      () => result.current.not.mutateAsync(1),
      () => result.current.undoNot.mutateAsync({ id: 1, others: [2] }),
      () => result.current.dup.mutateAsync({ same: false, eventId: 1 }),
      () => result.current.undoDup.mutateAsync({ eventId: 1 }),
      () => result.current.ok.mutateAsync({ items: [] }),
      () => result.current.undoOk.mutateAsync({ items: [] }),
    ];
    for (const [i, answer] of answers.entries()) {
      await act(() => expect(answer()).rejects.toThrow());
      await waitFor(() => expect([i, lists, details]).toEqual([i, i + 2, i + 2]));
    }
    const still = async (go: () => Promise<unknown>) => { await act(() => expect(go()).rejects.toThrow()); await new Promise((r) => setTimeout(r, 50)); expect([lists, details]).toEqual([8, 8]); };
    await still(() => result.current.post.mutateAsync({ id: 1, urlKey: 'u', removed: true }));
    status = 500;
    await still(() => result.current.not.mutateAsync(1));
  });
});

describe('useWakeRefetch', () => {
  const NOW = Date.parse('2026-12-20T10:00:00Z');
  const snz = (id: number, ms: number | null, status = 'snoozed') => ({ id, status, snoozeUntil: ms === null ? null : new Date(NOW + ms).toISOString() }) as never;
  let qc: QueryClient;
  let inv: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); qc = new QueryClient(); inv = vi.spyOn(qc, 'invalidateQueries'); });
  afterEach(() => { vi.useRealTimers(); });
  const mount = (jobs: unknown[], at = 1, now?: string) => renderHook((p: { jobs: unknown[]; at: number }) => useWakeRefetch(p.jobs as never, p.at, now), { wrapper: wrap(qc), initialProps: { jobs, at } });

  it('refetches the list about a second after the soonest wake time, once', () => {
    mount([snz(1, 60_000), snz(2, 5_000), snz(3, 1_000, 'ingested'), snz(4, null)]);
    vi.advanceTimersByTime(5_900);
    expect(inv).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(inv).toHaveBeenCalledTimes(1);
    expect(inv).toHaveBeenCalledWith({ queryKey: ['jobs'] });
  });
  it('a wake time already past gets an immediate refetch, then at most two more, and no loop when the server still lists it snoozed', () => {
    const view = mount([snz(1, -30_000)]);
    vi.advanceTimersByTime(0);
    expect(inv).toHaveBeenCalledTimes(1);
    for (let i = 2; i < 8; i++) { view.rerender({ jobs: [snz(1, -30_000)], at: i }); vi.advanceTimersByTime(30_000); }
    expect(inv).toHaveBeenCalledTimes(3);
  });
  it('no wake date: a job with no wake time arms no timer, while a dated job in the same list still does', () => {
    mount([snz(1, null)]);
    vi.advanceTimersByTime(600_000);
    expect(inv).not.toHaveBeenCalled();
    mount([snz(2, null), snz(3, 5_000)]);
    vi.advanceTimersByTime(6_100);
    expect(inv).toHaveBeenCalledTimes(1);
  });
  it('a failed refetch (the list is not updated) is not retried in a loop', () => {
    mount([snz(1, 1_000)]);
    vi.advanceTimersByTime(300_000);
    expect(inv).toHaveBeenCalledTimes(1);
  });
  it('an archived snoozed job is never armed, and does not block a later wake', () => {
    mount([{ ...(snz(1, 1_000) as object), archived: true }, snz(2, 5_000)]);
    vi.advanceTimersByTime(2_500);
    expect(inv).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3_600);
    expect(inv).toHaveBeenCalledTimes(1);
  });
  it('a time that has used its attempts does not block a later one', () => {
    const jobs = [snz(1, -30_000), snz(2, 10_000)];
    const view = mount(jobs);
    for (let i = 2; i < 6; i++) { vi.advanceTimersByTime(0); view.rerender({ jobs, at: i }); }
    expect(inv).toHaveBeenCalledTimes(3); // job 1: three attempts
    vi.advanceTimersByTime(10_900);
    expect(inv).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(200);
    expect(inv).toHaveBeenCalledTimes(4); // job 2 at +1 s
  });
  it('a wake time is tried at +1 s, +2 s and +4 s, then waits for the poll', () => {
    const view = mount([snz(1, 5_000)]);
    const at = (ms: number, n: number, i: number) => { vi.advanceTimersByTime(ms); expect(inv).toHaveBeenCalledTimes(n); view.rerender({ jobs: [snz(1, 5_000)], at: i }); };
    vi.advanceTimersByTime(5_900);
    expect(inv).not.toHaveBeenCalled();
    at(200, 1, 2); // +1.0 s
    at(800, 1, 3); // +1.9 s: not yet
    at(200, 2, 4); // +2.1 s
    at(1_700, 2, 5); // +3.9 s: not yet
    at(300, 3, 6); // +4.2 s
    vi.advanceTimersByTime(60_000);
    expect(inv).toHaveBeenCalledTimes(3);
  });
  it('a clock ahead of the server: the first attempt is early and the second catches the wake', () => {
    const jobs = [snz(1, 5_000)];
    const view = mount(jobs);
    vi.advanceTimersByTime(6_100);
    expect(inv).toHaveBeenCalledTimes(1); // the server (1.5 s behind) has not woken it
    view.rerender({ jobs, at: 2 });
    vi.advanceTimersByTime(1_000);
    expect(inv).toHaveBeenCalledTimes(2);
    view.rerender({ jobs: [snz(1, 5_000, 'ingested')], at: 3 }); // woken: the time leaves the list
    vi.advanceTimersByTime(60_000);
    expect(inv).toHaveBeenCalledTimes(2);
  });
  // The device clock is the system time (NOW); the response arrived at NOW (`at`) carrying the server's clock; the wake is the server's time.
  const skewed = (skew: number, wakeAfter: number) => mount([snz(1, wakeAfter - skew)], NOW, new Date(NOW - skew).toISOString());
  it.each([
    ['5 s ahead', 5_000, 5_000],
    ['60 s ahead', 60_000, 10_000],
    ['30 s behind', -30_000, 5_000],
  ])('device clock %s of the server: the first refetch is +1 s after the server wakes it', (_n, skew, wakeAfter) => {
    skewed(skew, wakeAfter);
    vi.advanceTimersByTime(wakeAfter + 900);
    expect(inv).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(inv).toHaveBeenCalledTimes(1);
  });
  it('a wake time that used its 3 attempts, left the list and came back is tried again', () => {
    const jobs = [snz(1, -30_000)];
    const view = mount(jobs);
    for (let i = 2; i < 6; i++) { vi.advanceTimersByTime(0); view.rerender({ jobs, at: i }); }
    expect(inv).toHaveBeenCalledTimes(3);
    view.rerender({ jobs: [], at: 6 }); // woken or moved: the time leaves the list
    view.rerender({ jobs, at: 7 }); // re-snoozed to the same time
    vi.advanceTimersByTime(0);
    expect(inv).toHaveBeenCalledTimes(4);
  });
  it('a changed wake time re-arms, and the list emptied of snoozed jobs disarms', () => {
    const view = mount([snz(1, 3_000)]);
    view.rerender({ jobs: [snz(1, 20_000)], at: 2 });
    vi.advanceTimersByTime(10_000);
    expect(inv).not.toHaveBeenCalled();
    view.rerender({ jobs: [snz(1, 20_000, 'ingested')], at: 3 });
    vi.advanceTimersByTime(30_000);
    expect(inv).not.toHaveBeenCalled();
  });
  it('a wake further out than a timer can wait is armed once it is in range', () => {
    const far = 40 * 86_400_000;
    const view = mount([snz(1, far)]);
    vi.advanceTimersByTime(30_000);
    expect(inv).not.toHaveBeenCalled(); // not armed (would fire at once)
    vi.setSystemTime(NOW + far - 5_000);
    view.rerender({ jobs: [snz(1, far)], at: 2 });
    vi.advanceTimersByTime(6_100);
    expect(inv).toHaveBeenCalledTimes(1);
  });
  it('unmounting clears the timer', () => {
    mount([snz(1, 5_000)]).unmount();
    vi.advanceTimersByTime(10_000);
    expect(inv).not.toHaveBeenCalled();
  });
});

describe('useSearches', () => {
  const s = (id: number, running: boolean) => ({ id, name: `S${id}`, queries: '', sites: '', everyHours: null, cap: 10, nextRunAt: null, running, last: null, adapters: [] });
  let list: object;
  let jobsN: number;
  const mount = async (first: object) => {
    list = first;
    jobsN = 0;
    server.use(
      http.get('*/api/searches', () => HttpResponse.json(list)),
      http.get('*/api/jobs', () => (jobsN++, HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }))),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ s: useSearches(), j: useJobs() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(result.current.s.data && jobsN === 1).toBe(true));
    return qc;
  };

  it('a run that ends refreshes the jobs at once (the Inbox shows what it added)', async () => {
    await mount({ searches: [s(1, true)] });
    list = { searches: [s(1, false)] };
    await waitFor(() => expect(jobsN).toBe(2), { timeout: 3500 });
  });

  it('a run that ends also refreshes the Activity report', async () => {
    let act_ = 0;
    server.use(http.get('*/api/activity', () => HttpResponse.json({ events: [], n: ++act_ })));
    const qc = await mount({ searches: [s(1, true)] });
    renderHook(() => useActivity(), { wrapper: wrap(qc) });
    await waitFor(() => expect(act_).toBe(1));
    list = { searches: [s(1, false)] };
    await waitFor(() => expect(act_).toBe(2), { timeout: 3500 });
  });

  it('a run that ends as the next one starts still refreshes the jobs', async () => {
    await mount({ searches: [s(1, true), s(2, false)] });
    list = { searches: [s(1, false), s(2, true)] };
    await waitFor(() => expect(jobsN).toBe(2), { timeout: 3500 });
  });

  it('a list with no run ending does not refresh the jobs: still running, idle, or one just starting', async () => {
    const qc = await mount({ searches: [s(1, false)] });
    const again = async () => {
      await act(() => qc.refetchQueries({ queryKey: ['searches'] }));
      await new Promise((r) => setTimeout(r, 200));
      expect(jobsN).toBe(1);
    };
    await again(); // idle stays idle
    list = { searches: [s(1, true)] };
    await again(); // one starts
    await again(); // still running
  });

  it('a run that started and ended between two polls refreshes the jobs and that search\'s run history', async () => {
    let runsN = 0;
    server.use(http.get('*/api/searches/1/runs', () => (runsN++, HttpResponse.json({ runs: [], olderCount: 0 }))));
    const qc = await mount({ searches: [{ ...s(1, false), last: { at: '2026-11-28T07:00:00.000Z', state: 'done', added: 1 } }] });
    renderHook(() => useSearchRuns(1, false, 7), { wrapper: wrap(qc) });
    await waitFor(() => expect(runsN).toBe(1));
    list = { searches: [{ ...s(1, false), last: { at: '2026-11-28T09:00:00.000Z', state: 'done', added: 2 } }] };
    await act(() => qc.refetchQueries({ queryKey: ['searches'], exact: true }));
    await waitFor(() => expect([jobsN, runsN]).toEqual([2, 2]));
  });

  it('a malformed list does not throw, and polls at the idle rate', async () => {
    const qc = await mount({});
    const q = qc.getQueryCache().find({ queryKey: ['searches'] })!;
    const f = q.observers[0].options.refetchInterval;
    expect(typeof f === 'function' ? f(q as never) : f).toBe(30_000);
    expect(q.state.status).toBe('success');
  });

  it('Add anyway refreshes the jobs', async () => {
    server.use(http.post('*/api/searches/hits/7/add', () => HttpResponse.json({ jobId: 1 })));
    await mount({ searches: [] });
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ j: useJobs(), m: useAddHit() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(jobsN).toBe(2));
    await act(() => result.current.m.mutateAsync(7));
    await waitFor(() => expect(jobsN).toBe(3));
  });
});

describe('useMoveBack', () => {
  it("is sent only after the same job's score save settles: they share the job's scores scope", async () => {
    const order: string[] = [];
    let release = () => undefined as void;
    const hold = new Promise<void>((r) => { release = r; });
    server.use(
      http.put('*/api/jobs/1/scores', async () => { order.push('put'); await hold; order.push('put done'); return HttpResponse.json({}); }),
      http.post('*/api/jobs/1/move-back', () => { order.push('move'); return HttpResponse.json({}); }),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 })),
      http.get('*/api/jobs/:id', () => HttpResponse.json({})),
    );
    const { result } = renderHook(() => ({ set: useSetScores(1, { silent: true }), back: useMoveBack(1, { silent: true }) }), { wrapper: wrap(testQueryClient()) });
    let a!: Promise<unknown>, b!: Promise<unknown>;
    act(() => { a = result.current.set.mutateAsync({ pay: 9 }); b = result.current.back.mutateAsync({ eventId: 10 }); });
    await waitFor(() => expect(order).toContain('put'));
    await new Promise((r) => setTimeout(r, 50)); // room for an unscoped move back to go out
    expect(order).toEqual(['put']);
    release();
    await act(async () => { await Promise.all([a, b]); });
    expect(order).toEqual(['put', 'put done', 'move']);
  });
});

describe('useLostSave', () => {
  beforeEach(() => vi.mocked(toast.error).mockClear());
  // A card that starts saves on demand: `start()` returns that save's tracker.
  const card = (id: string, lost: string) => {
    let track!: ReturnType<typeof useLostSave>;
    function Card() { track = useLostSave(); return null; }
    const r = render(<StrictMode><Card /></StrictMode>);
    return { start: () => track(id, lost), unmount: r.unmount };
  };

  it('a save failing after its card is gone toasts, under its one id', () => {
    const c = card('t-gone', 'Lost it.');
    const s = c.start();
    c.unmount();
    s.failed();
    expect(toast.error).toHaveBeenCalledWith('Lost it.', { id: 't-gone' });
  });

  it('while the card is mounted (StrictMode re-mounts it in dev) a failure stays inline: no toast', () => {
    const c = card('t-mounted', 'Lost it.');
    c.start().failed();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('only the newest save under an id toasts; newest() says which', () => {
    const c = card('t-newest', 'Lost it.');
    const a = c.start();
    const b = c.start();
    expect([a.newest(), b.newest()]).toEqual([false, true]);
    c.unmount();
    a.failed();
    expect(toast.error).not.toHaveBeenCalled();
    b.failed();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('leaving and coming back: a save held by the old card is not the newest once the new card saved', () => {
    const old = card('t-return', 'Lost it.');
    const held = old.start();
    old.unmount();
    const now = card('t-return', 'Lost it.');
    const fresh = now.start();
    now.unmount();
    held.failed();
    expect(toast.error).not.toHaveBeenCalled();
    fresh.failed();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('two ids failing at once both toast, each under its own id: one save never hides another', () => {
    const x = card('t-two-x', 'X lost.');
    const y = card('t-two-y', 'Y lost.');
    const [sx, sy] = [x.start(), y.start()];
    x.unmount(); y.unmount();
    sx.failed(); sy.failed();
    expect(vi.mocked(toast.error).mock.calls).toEqual([['X lost.', { id: 't-two-x' }], ['Y lost.', { id: 't-two-y' }]]);
  });
});

describe('apply hooks', () => {
  const view = (state: string) => ({ id: 5, jobId: 1, state });
  const intervalOf = (qc: QueryClient, key: unknown[]) => {
    const q = qc.getQueryCache().find({ queryKey: key, exact: true });
    const f = q?.observers[0]?.options.refetchInterval;
    return typeof f === 'function' && q ? f(q) : f;
  };

  it('useApply polls every 2 s while a run is in the slot or queued, else every 30 s', async () => {
    let d: object = { now: view('running'), queue: [], finished: [], paused: false, needsYou: 0 };
    server.use(http.get('*/api/apply', () => HttpResponse.json(d)));
    const qc = new QueryClient();
    renderHook(() => useApply(), { wrapper: wrap(qc) });
    await waitFor(() => expect(qc.getQueryData(['apply'])).toBeTruthy());
    expect(intervalOf(qc, ['apply'])).toBe(2000);
    for (const [o, ms] of [[{ now: null, queue: [view('queued')] }, 2000], [{ now: null, queue: [] }, 30_000]] as const) {
      d = { ...d, ...o };
      await act(() => qc.refetchQueries({ queryKey: ['apply'], exact: true }));
      expect(intervalOf(qc, ['apply'])).toBe(ms);
    }
  });

  it('C4: the jobs refresh within one apply poll of any run changing state or the live run, and not otherwise', async () => {
    let d: { now: object | null; queue: object[]; finished: object[] } = { now: view('running'), queue: [], finished: [] };
    let jobsReads = 0;
    server.use(
      http.get('*/api/apply', () => HttpResponse.json({ ...d, paused: false, needsYou: 0 })),
      http.get('*/api/jobs', () => { jobsReads++; return HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }); }),
    );
    const qc = new QueryClient();
    renderHook(() => ({ apply: useApply(), jobs: useJobs() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(jobsReads).toBe(1));
    const poll = () => act(() => qc.refetchQueries({ queryKey: ['apply'], exact: true }));
    await poll(); // the same summary: nothing changed
    await new Promise((r) => setTimeout(r, 50));
    expect(jobsReads).toBe(1);
    const steps: [typeof d, string][] = [
      [{ now: view('stopped'), queue: [], finished: [] }, 'running -> stopped'],
      [{ now: null, queue: [], finished: [view('closed')] }, 'stopped -> closed'],
      [{ now: { ...view('running'), id: 6 }, queue: [], finished: [view('closed')] }, 'the live run id'],
      [{ now: null, queue: [], finished: [view('submitted'), { ...view('closed'), id: 6 }] }, 'submitted'],
    ];
    let seen = jobsReads;
    for (const [next, why] of steps) {
      d = next;
      await poll();
      const want = ++seen;
      await waitFor(() => expect(jobsReads, why).toBe(want));
    }
  });

  it('useApplyRun polls every second while the run is open, stops once it ended, and asks nothing without an id', async () => {
    let state = 'queued';
    let n = 0;
    server.use(http.get('*/api/apply/runs/:id', () => { n++; return HttpResponse.json(view(state)); }));
    const qc = new QueryClient();
    const { rerender } = renderHook(({ id }) => useApplyRun(id), { wrapper: wrap(qc), initialProps: { id: null as number | null } });
    await new Promise((r) => setTimeout(r, 50));
    expect(n).toBe(0);
    rerender({ id: 5 });
    const key = ['apply', 'runs', 5];
    for (const [s, ms] of [['queued', 1000], ['waiting', 1000], ['confirm', 1000], ['submitted', false], ['closed', false]] as const) {
      state = s;
      await act(() => qc.refetchQueries({ queryKey: key }));
      expect([s, intervalOf(qc, key)]).toEqual([s, ms]);
    }
  });

  it('each write calls its route and refreshes the Applying tab, the open run and the jobs', async () => {
    const hits: string[] = [];
    let reads = 0;
    server.use(
      http.get('*/api/apply', () => { reads++; return HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: true }); }),
      http.get('*/api/apply/runs/5', () => { reads++; return HttpResponse.json(view('closed')); }),
      http.get('*/api/jobs', () => { reads++; return HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }); }),
      http.all('*/api/apply/*', async ({ request }) => {
        const u = new URL(request.url);
        hits.push(`${request.method} ${u.pathname}${u.search} ${await request.text()}`.trim());
        return HttpResponse.json({});
      }),
      http.post('*/api/apply', async ({ request }) => { hits.push(`POST /api/apply ${await request.text()}`); return HttpResponse.json({ queued: [], skipped: [] }); }),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({
      list: useApply(), run: useApplyRun(5), jobs: useJobs(),
      enqueue: useEnqueue(), action: useApplyAction(), next: useRunNext(), pause: usePauseQueue(), over: useStartOver(),
      answer: useAnswer(5), draft: useDraftAgain(5), control: useControl(5), approve: useApprove(5), confirm: useConfirmSent(5), keep: useKeepOpen(5),
      add: useAddAnswer(), patch: usePatchAnswer(), del: useDeleteAnswer(),
    }), { wrapper: wrap(qc) });
    await waitFor(() => expect(reads).toBe(3));
    const r = result.current;
    const calls: [() => Promise<unknown>, string][] = [
      [() => r.enqueue.mutateAsync([3, 4]), 'POST /api/apply {"ids":[3,4]}'],
      [() => r.action.mutateAsync({ id: 5, action: 'remove' }), 'DELETE /api/apply/runs/5?action=remove'],
      [() => r.action.mutateAsync({ id: 5, action: 'close' }), 'DELETE /api/apply/runs/5?action=close'],
      [() => r.next.mutateAsync(5), 'POST /api/apply/runs/5/next'],
      [() => r.pause.mutateAsync(true), 'POST /api/apply/pause {"paused":true}'],
      [() => r.over.mutateAsync(5), 'POST /api/apply/runs/5/start-over'],
      [() => r.answer.mutateAsync({ fieldId: 'f1', value: 'x', remember: false }), 'POST /api/apply/runs/5/answer {"fieldId":"f1","value":"x","remember":false}'],
      [() => r.draft.mutateAsync({ fieldId: 'f2' }), 'POST /api/apply/runs/5/draft {"fieldId":"f2"}'],
      [() => r.draft.mutateAsync({ fieldId: 'f2', mine: 'Mine' }), 'POST /api/apply/runs/5/draft {"fieldId":"f2","mine":"Mine"}'],
      [() => r.control.mutateAsync(true), 'POST /api/apply/runs/5/control {"take":true}'],
      [() => r.approve.mutateAsync(), 'POST /api/apply/runs/5/submit'],
      [() => r.confirm.mutateAsync(false), 'POST /api/apply/runs/5/confirm {"sent":false}'],
      [() => r.keep.mutateAsync(), 'POST /api/apply/runs/5/keep-open'],
      [() => r.add.mutateAsync({ question: 'Q', answer: 'A' }), 'POST /api/apply/answers {"question":"Q","answer":"A"}'],
      [() => r.patch.mutateAsync({ id: 7, question: 'Q', answer: 'B' }), 'PATCH /api/apply/answers/7 {"question":"Q","answer":"B"}'],
      [() => r.del.mutateAsync(7), 'DELETE /api/apply/answers/7'],
    ];
    const readsNow = () => reads;
    for (const [i, [call, want]] of calls.entries()) {
      await act(call);
      expect(hits.at(-1)).toBe(want);
      const after = 3 * (i + 2); // the list, the run and the jobs each read again
      await waitFor(() => expect(readsNow()).toBe(after));
    }
  });
});

describe('useSetStatus with useJobs', () => {
  type Held = { status: string; settle: (ok: boolean) => void };
  const body = (rows: unknown[]) => ({ jobs: rows, noProfile: false, rejected: [], line: 5 });
  // One test's server: `store` is what the list serves; each PATCH is held until the test settles it, and arrivals are recorded in order.
  const setup = (rows = [{ id: 1, status: 'applied' }, { id: 2, status: 'applied' }]) => {
    const store = rows.map((r) => ({ ...r }));
    const held: Held[] = []; const arrivals: string[] = []; const lists = { n: 0, hold: null as Promise<void> | null, fail: false };
    server.use(
      http.get('*/api/jobs', async () => {
        lists.n++;
        if (lists.hold) await lists.hold;
        if (lists.fail) return HttpResponse.json({ message: 'down' }, { status: 500 });
        return HttpResponse.json(body(store));
      }),
      http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
        const b = (await request.json()) as { status: string; outcome?: string };
        arrivals.push(`${params.id}:${b.status}`);
        const ok = await new Promise<boolean>((res) => held.push({ status: `${params.id}:${b.status}`, settle: res }));
        if (!ok) return HttpResponse.json({ message: 'no' }, { status: 400 });
        const row = store.find((x) => x.id === Number(params.id))!; row.status = b.status;
        return HttpResponse.json({});
      }),
    );
    const qc = testQueryClient();
    const seen: unknown[] = [];
    const hook = renderHook(() => { const jobs = useJobs(); const set = useSetStatus(); seen.push(jobs.data?.jobs.find((x) => x.id === 1)?.status); return { jobs, set }; }, { wrapper: wrap(qc) });
    const row = (id: number) => hook.result.current.jobs.data?.jobs.find((x) => x.id === id);
    const shown = (id: number) => row(id)?.status;
    const move = (id: number, status: string, outcome?: string, snoozeUntil?: string, snoozeForever?: true) => act(() => { void hook.result.current.set.mutateAsync({ id, status, outcome, snoozeUntil, snoozeForever } as never).catch(() => undefined); });
    const arrived = (n: number) => waitFor(() => expect(arrivals.length).toBe(n));
    const settle = async (status: string, ok: boolean) => { await waitFor(() => expect(held.find((h) => h.status === status)).toBeTruthy()); await act(async () => { held.find((h) => h.status === status)!.settle(ok); await new Promise((r) => setTimeout(r, 30)); }); };
    // A refetch that has also reached the component: refetchQueries resolves before TanStack notifies observers, so wait for the new dataUpdatedAt and a render tick.
    const refetched = async () => {
      const at = qc.getQueryState(['jobs'])?.dataUpdatedAt;
      await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
      await waitFor(() => expect(qc.getQueryState(['jobs'])?.dataUpdatedAt).not.toBe(at));
      await act(() => new Promise((r) => setTimeout(r, 30)));
    };
    return { qc, refetched, store, arrivals, lists, seen, row, shown, move, arrived, settle, ready: () => waitFor(() => expect(shown(1)).toBe('applied')) };
  };

  it('a refetch while a move is out keeps the moved status (I1)', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    await t.refetched();
    expect(t.store[0].status).toBe('applied');
    expect(t.shown(1)).toBe('screening');
    await t.settle('1:screening', true);
    expect(t.shown(1)).toBe('screening');
  });

  it('a move of one job leaves another job and its own outcome as made', async () => {
    const t = setup([{ id: 1, status: 'applied', outcome: 'x' } as never, { id: 2, status: 'applied' }]); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    expect(t.shown(2)).toBe('applied');
    expect((t.row(1) as { outcome: unknown }).outcome).toBeNull(); // a move without an outcome clears it
    await t.settle('1:screening', false);
    t.move(1, 'done', 'hired'); await t.arrived(2);
    expect((t.row(1) as { outcome: unknown }).outcome).toBe('hired');
    await t.settle('1:done', false);
  });

  it('a snooze shows the job as snoozed from its old status before the refetch; any other move clears it; a snooze of a snoozed job keeps it', async () => {
    const t = setup([{ id: 1, status: 'screening', snoozedFrom: null, wokeAt: '2026-12-17T09:00:00.000Z' }, { id: 2, status: 'snoozed', snoozedFrom: 'applied' }] as never);
    await waitFor(() => expect(t.shown(1)).toBe('screening'));
    t.move(1, 'snoozed', undefined, '2026-12-20T10:00:00.000Z'); await t.arrived(1);
    expect(t.row(1)?.snoozedFrom).toBe('screening');
    expect(t.row(1)?.wokeAt).toBeNull(); // any move clears the woken mark, as the server does
    expect(t.row(1)?.snoozeUntil).toBe('2026-12-20T10:00:00.000Z'); // the wake time shows at once
    t.move(2, 'snoozed', undefined, '2026-12-21T10:00:00.000Z'); await t.arrived(2);
    expect(t.row(2)?.snoozedFrom).toBe('applied'); // already snoozed: a repeat must not record "snoozed" as where it was
    expect(t.row(2)?.snoozeUntil).toBe('2026-12-21T10:00:00.000Z'); // Change… moves the wake time
    await t.settle('2:snoozed', false); // one job's moves run in order: the next waits for this one
    t.move(2, 'applied'); await t.arrived(3);
    expect(t.row(2)?.snoozedFrom).toBeNull();
    expect(t.row(2)?.snoozeUntil).toBeNull(); // out of Snoozed: no wake time
    await t.settle('1:snoozed', false); await t.settle('2:applied', false);
  });

  it('no wake date: Change… between dated and no date shows at once, leaving no stale time', async () => {
    const t = setup([{ id: 1, status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: '2026-12-20T10:00:00.000Z' }] as never); await waitFor(() => expect(t.shown(1)).toBe('snoozed'));
    t.move(1, 'snoozed', undefined, undefined, true); await t.arrived(1);
    expect(t.row(1)?.snoozeUntil).toBeNull();
    expect(t.row(1)?.snoozedFrom).toBe('applied');
    await t.settle('1:snoozed', false);
    t.move(1, 'snoozed', undefined, '2026-12-22T10:00:00.000Z'); await t.arrived(2);
    expect(t.row(1)?.snoozeUntil).toBe('2026-12-22T10:00:00.000Z');
    await t.settle('1:snoozed', false);
  });

  it('a shown move keeps one statusChangedAt, the time it was made', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    const at = t.qc.getMutationCache().getAll()[0].state.submittedAt;
    expect(t.row(1)?.statusChangedAt).toBe(new Date(at).toISOString());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    await t.refetched();
    expect(t.row(1)?.statusChangedAt).toBe(new Date(at).toISOString());
    await t.settle('1:screening', false);
  });

  it('a refused move shows the server status at once, never an earlier refused move (I2)', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); t.move(1, 'interviewing');
    await waitFor(() => expect(t.shown(1)).toBe('interviewing'));
    let release!: () => void; t.lists.hold = new Promise<void>((r) => { release = r; }); // from now the list is slow
    t.seen.length = 0;
    await t.settle('1:screening', false); // m1 refused; m2's PATCH goes out
    expect(t.shown(1)).toBe('interviewing');
    await t.settle('1:interviewing', false);
    expect(t.shown(1)).toBe('applied');
    expect(t.seen).not.toContain('screening');
    release();
  });

  it('a refused move refreshes the list', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    const n = t.lists.n;
    await t.settle('1:screening', false);
    await waitFor(() => expect(t.lists.n).toBeGreaterThan(n));
  });

  it('a success keeps its status when the refresh fails (I3)', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    t.lists.fail = true;
    await t.settle('1:screening', true);
    await waitFor(() => expect(t.qc.getQueryState(['jobs'])?.fetchStatus).toBe('idle'));
    expect(t.shown(1)).toBe('screening');
  });

  it('the overlay ends when the PATCH settles, not when the refresh does (I7)', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    let release!: () => void; t.lists.hold = new Promise<void>((r) => { release = r; });
    await t.settle('1:screening', true);
    expect(t.qc.isMutating({ mutationKey: ['setStatus'] })).toBe(0);
    expect(t.shown(1)).toBe('screening');
    release();
  });

  it.each([
    [true, true, 'interviewing'], [true, false, 'screening'], [false, true, 'interviewing'], [false, false, 'applied'],
  ])('two moves of one job go to the server one at a time, in the order made (I4) ok=%s,%s', async (ok1, ok2, final) => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); t.move(1, 'interviewing');
    await t.arrived(1);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(t.arrivals).toEqual(['1:screening']); // the second waits for the first
    expect(t.shown(1)).toBe('interviewing');
    await t.settle('1:screening', ok1);
    await t.arrived(2);
    expect(t.shown(1)).toBe('interviewing');
    await t.settle('1:interviewing', ok2);
    expect(t.arrivals).toEqual(['1:screening', '1:interviewing']);
    await waitFor(() => expect(t.shown(1)).toBe(final));
    expect(t.store[0].status).toBe(final);
  });

  it('a move made after the first of two settles still waits for the second', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); t.move(1, 'interviewing');
    await t.arrived(1);
    await t.settle('1:screening', true);
    await t.arrived(2);
    t.move(1, 'offer');
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(t.arrivals).toEqual(['1:screening', '1:interviewing']); // offer is behind the held second
    await t.settle('1:interviewing', true); await t.arrived(3);
    await t.settle('1:offer', true);
  });

  it('a success refreshes the list', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); await t.arrived(1);
    const n = t.lists.n;
    await t.settle('1:screening', true);
    await waitFor(() => expect(t.lists.n).toBeGreaterThan(n));
  });

  it('another mutation still out does not show over the list', async () => {
    const t = setup(); await t.ready();
    server.use(http.patch('*/api/jobs/1', () => new Promise(() => undefined)));
    const other = renderHook(() => usePatchJob(), { wrapper: wrap(t.qc) });
    act(() => { void other.result.current.mutateAsync({ id: 1, notes: 'n' }); });
    await waitFor(() => expect(t.qc.isMutating()).toBe(1));
    expect(t.shown(1)).toBe('applied');
  });

  it.each([true, false])('a settled chain leaves no entry for the job (ok=%s)', async (ok) => {
    const t = setup(); await t.ready();
    const del = vi.spyOn(Map.prototype, 'delete');
    try {
      t.move(1, 'screening'); await t.arrived(1);
      expect(del).not.toHaveBeenCalledWith(1);
      await t.settle('1:screening', ok);
      await waitFor(() => expect(del).toHaveBeenCalledWith(1));
    } finally { del.mockRestore(); }
  });

  it('a held move in one client does not hold a move of the same job in another (V1)', async () => {
    const a = setup(); await a.ready();
    a.move(1, 'screening'); await a.arrived(1);
    const qcB = testQueryClient();
    const b = renderHook(() => useSetStatus(), { wrapper: wrap(qcB) });
    act(() => { void b.result.current.mutateAsync({ id: 1, status: 'interviewing' }).catch(() => undefined); });
    await waitFor(() => expect(a.arrivals).toEqual(['1:screening', '1:interviewing']));
    await a.settle('1:screening', false); await a.settle('1:interviewing', false);
  });

  it('moves of different jobs are not queued behind each other', async () => {
    const t = setup(); await t.ready();
    t.move(1, 'screening'); t.move(2, 'screening');
    await waitFor(() => expect(t.arrivals).toEqual(['1:screening', '2:screening']));
    await t.settle('1:screening', false); await t.settle('2:screening', false);
  });
});

describe('useUndoMove', () => {
  it('POSTs the event id to the job\'s undo route and refreshes the lists and the open detail', async () => {
    const hits: string[] = []; const reads = { jobs: 0, job: 0 };
    server.use(
      http.post('*/api/jobs/:id/status/undo', async ({ request, params }) => { hits.push(`${params.id} ${await request.text()}`); return HttpResponse.json({ id: 4 }); }),
      http.get('*/api/jobs', () => { reads.jobs++; return HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }); }),
      http.get('*/api/jobs/:id', () => { reads.job++; return HttpResponse.json({ id: 4 }); }),
    );
    const qc = testQueryClient();
    const { result } = renderHook(() => ({ jobs: useJobs(), job: useJob(4), undo: useUndoMove() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(reads).toEqual({ jobs: 1, job: 1 }));
    await act(() => result.current.undo.mutateAsync({ id: 4, eventId: 77 }));
    expect(hits).toEqual(['4 {"eventId":77}']);
    await waitFor(() => expect(reads).toEqual({ jobs: 2, job: 2 }));
  });
});

describe('how a job ended: the calls', () => {
  it('a move still out shows `ended` as the server will send it', async () => {
    const rows = [
      { id: 1, status: 'applied' }, { id: 2, status: 'applied' }, { id: 3, status: 'done', outcome: 'Abandoned', ended: 'noReply' }, { id: 4, status: 'done', outcome: 'Abandoned', ended: 'noReply' },
      { id: 5, status: 'done', outcome: 'Abandoned', ended: 'withdrew' },
    ];
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: rows, noProfile: false, rejected: [], line: 5 })), http.patch('*/api/jobs/:id/status', () => new Promise<never>(() => undefined)));
    const qc = testQueryClient();
    const hook = renderHook(() => ({ jobs: useJobs(), set: useSetStatus() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(hook.result.current.jobs.data?.jobs).toHaveLength(5));
    act(() => {
      const { mutate } = hook.result.current.set;
      mutate({ id: 1, status: 'done', outcome: 'Abandoned', ending: 'withdrew' });
      mutate({ id: 2, status: 'done', outcome: 'Abandoned' });
      mutate({ id: 3, status: 'done', outcome: 'Abandoned' });
      mutate({ id: 4, status: 'done', outcome: 'Abandoned', ending: null });
      mutate({ id: 5, status: 'ingested' });
    });
    await waitFor(() => expect(hook.result.current.jobs.data?.jobs.map((x) => x.ended)).toEqual(['withdrew', 'passed', 'noReply', 'passed', undefined]));
  });

  it('a job the app moved, edited to Rejected and back, has no `ended` while the move is out, as the server says', async () => {
    const rows = [
      { id: 1, status: 'done', outcome: 'Rejected', ended: 'rejected', appMoved: true }, { id: 2, status: 'done', outcome: 'Rejected', ended: 'rejected', appMoved: true },
      { id: 3, status: 'done', outcome: 'Abandoned', appMoved: true },
    ];
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: rows, noProfile: false, rejected: [], line: 5 })), http.patch('*/api/jobs/:id/status', () => new Promise<never>(() => undefined)));
    const hook = renderHook(() => ({ jobs: useJobs(), set: useSetStatus() }), { wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect(hook.result.current.jobs.data?.jobs).toHaveLength(3));
    act(() => {
      const { mutate } = hook.result.current.set;
      mutate({ id: 1, status: 'done', outcome: 'Abandoned' });
      mutate({ id: 2, status: 'done', outcome: 'Abandoned', ending: 'withdrew' });
      mutate({ id: 3, status: 'ingested' });
    });
    await waitFor(() => expect(hook.result.current.jobs.data?.jobs[2].status).toBe('ingested'));
    act(() => { hook.result.current.set.mutate({ id: 3, status: 'done', outcome: 'Abandoned' }); });
    // the user's own move now: a pass, and no longer the app's
    await waitFor(() => expect(hook.result.current.jobs.data?.jobs.map((x) => [x.ended, x.appMoved])).toEqual([[undefined, true], ['withdrew', true], ['passed', undefined]]));
  });

  it('the note and the PDF file go to their own routes', async () => {
    const got: string[] = [];
    server.use(
      http.patch('*/api/jobs/:id/status/note', async ({ request, params }) => { got.push(`${params.id} ${await request.text()}`); return HttpResponse.json({}); }),
      // the multipart body itself is read by the API spec: jsdom's File cannot be read back here
      http.post('*/api/jobs/:id/source/file', ({ request, params }) => { got.push(`${params.id} ${request.headers.get('content-type')?.split(';')[0]}`); return HttpResponse.json({}); }),
    );
    const hook = renderHook(() => ({ note: useSetMoveNote(), file: useSetSourceFile() }), { wrapper: wrap(testQueryClient()) });
    await act(() => hook.result.current.note.mutateAsync({ id: 4, eventId: 77, note: 'why' }));
    await act(() => hook.result.current.file.mutateAsync({ id: 4, file: new File(['%PDF'], 'post.pdf') }));
    expect(got).toEqual(['4 {"eventId":77,"note":"why"}', '4 multipart/form-data']);
  });
});

describe('a job\'s skills', () => {
  const d = (id: number, o = {}) => detail(id, { scoreShare: 80, ...o });
  const answer = (reason: string | null, waiting: string | null = null) => ({ reason, error: null, result: null, waiting });

  it('keeps what it showed while the same job is asked again, and shows nothing of it on another job', async () => {
    let hold = false;
    let asked = 0;
    server.use(http.get('*/api/jobs/:id/skills', async () => {
      asked++;
      if (hold) await new Promise(() => undefined);
      return HttpResponse.json(answer('not matched'));
    }));
    const { result, rerender } = renderHook((job: ReturnType<typeof d>) => useJobSkills(job), { initialProps: d(1), wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect(result.current.data?.reason).toBe('not matched'));
    hold = true;
    rerender(d(1, { scoredAt: '2026-12-25T10:00:00.000Z' }));
    await waitFor(() => expect(asked).toBe(2));
    expect(result.current.data?.reason).toBe('not matched');
    rerender(d(2));
    await waitFor(() => expect(asked).toBe(3));
    expect(result.current.data).toBeUndefined();
  });

  it('are asked again once a match is asked for', async () => {
    let now = answer('not matched');
    server.use(
      http.get('*/api/jobs/:id/skills', () => HttpResponse.json(now)),
      http.post('*/api/jobs/:id/skills', () => { now = answer(null); return HttpResponse.json(now, { status: 202 }); }),
    );
    const job = d(1);
    const { result } = renderHook(() => ({ q: useJobSkills(job), match: useMatchJob(1) }), { wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect(result.current.q.data?.reason).toBe('not matched'));
    await act(() => result.current.match.mutateAsync(undefined));
    await waitFor(() => expect(result.current.q.data?.reason).toBeNull());
  });

  /** `ms` of the fake clock, then how often the server has been asked. */
  const polls = async (use: () => unknown, path: string, body: object, every: number) => {
    let asked = 0;
    server.use(http.get(path, () => { asked++; return HttpResponse.json(body); }));
    vi.useFakeTimers();
    try {
      const { unmount } = renderHook(use, { wrapper: wrap(testQueryClient()) });
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await pass(10);
      expect(asked).toBe(1);
      await pass(every - 100);
      expect(asked).toBe(1);
      await pass(200);
      expect(asked).toBe(2);
      unmount();
    } finally { vi.useRealTimers(); }
  };
  it.each([
    ['queued', null, 2000],
    ['list pending', null, 2000],
    ['list pending', 'Waiting: Claude paused', 10_000],
    ['paused', 'Waiting: Claude paused', 10_000],
  ])('are polled while %s (waiting: %s) every %i ms', async (reason, waiting, every) => {
    const job = d(1);
    await polls(() => useJobSkills(job), '*/api/jobs/:id/skills', answer(reason, waiting), every);
  });
  it.each([[false, 2000], [true, 10_000]])('the list being read, paused %s, is polled every %i ms', async (paused, every) => {
    await polls(() => useSkills(), '*/api/skills', { paused, settings: { mode: 'on' }, list: { state: 'running', sources: { resume: true, linkedin: false }, changed: [] } }, every);
  });
});

describe('the answers on a copy name their jobs (backlog 200)', () => {
  it('each hook sends exactly the body its route takes', async () => {
    const sent: [string, unknown][] = [];
    server.use(http.post('*/api/jobs/*', async ({ request }) => {
      const body = await request.text();
      sent.push([new URL(request.url).pathname.replace('/api/jobs/', ''), body ? JSON.parse(body) : undefined]);
      return HttpResponse.json({});
    }));
    const { result: { current: h } } = renderHook(() => ({ not: useNotDuplicate(), undoNot: useUndoNotDuplicate(), same: useSameCopy(), answer: useDupAnswer(5), undo: useUndoDupAnswer(5), ok: useOkRejected() }), { wrapper: wrap(testQueryClient()) });
    await act(async () => {
      await h.not.mutateAsync(977);
      await h.not.mutateAsync({ id: 977, others: [807, 949] });
      await h.undoNot.mutateAsync({ id: 977, others: [807, 949] });
      await h.same.mutateAsync(977);
      await h.same.mutateAsync({ id: 977, other: 949 });
      await h.answer.mutateAsync({ same: false, eventId: 6, others: [807, 949] });
      await h.undo.mutateAsync({ eventId: 6, others: [807, 949] });
      await h.ok.mutateAsync({ items: [{ jobId: 5, eventId: 6, same: true, other: 949 }, { jobId: 7, eventId: 8 }] });
    });
    expect(sent).toStrictEqual([
      ['977/not-duplicate', undefined],
      ['977/not-duplicate', { others: [807, 949] }],
      ['977/not-duplicate/undo', { others: [807, 949] }],
      ['977/same', undefined],
      ['977/same', { other: 949 }],
      ['5/duplicate-answer', { same: false, eventId: 6, others: [807, 949] }],
      ['5/duplicate-answer/undo', { eventId: 6, others: [807, 949] }],
      ['rejected/ok', { items: [{ jobId: 5, eventId: 6, same: true, other: 949 }, { jobId: 7, eventId: 8 }] }],
    ]);
  });

  // A pin: DECIDES already re-reads on a 409.
  it('a Different refused because the list changed reads the list again, once', async () => {
    let gets = 0;
    server.use(
      http.get('*/api/jobs', () => { gets++; return HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }); }),
      http.post('*/api/jobs/977/not-duplicate', () => HttpResponse.json({ message: copy.copies.listChanged }, { status: 409 })),
    );
    const { result } = renderHook(() => ({ j: useJobs(), not: useNotDuplicate() }), { wrapper: wrap(testQueryClient()) });
    await waitFor(() => expect(gets).toBe(1));
    await act(() => result.current.not.mutateAsync(977).catch(() => undefined));
    await waitFor(() => expect(gets).toBe(2));
    await new Promise((r) => setTimeout(r, 100));
    expect(gets).toBe(2);
  });
});

describe('the general resume', () => {
  const KEYS = ['jobs', 'job', 'skills', 'resumes', 'profile'];
  const refreshed = async (run: (wrapper: ReturnType<typeof wrap>) => Promise<void>) => {
    const qc = testQueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await run(wrap(qc));
    return new Set(spy.mock.calls.map(([f]) => f?.queryKey?.[0]));
  };

  it('approve posts the hash and refreshes jobs, job, skills, resumes and profile', async () => {
    let sent: unknown;
    server.use(http.post('*/api/resumes/general/approve', async ({ request }) => { sent = await request.json(); return HttpResponse.json({}); }));
    const keys = await refreshed(async (wrapper) => {
      const { result } = renderHook(() => useApproveResume(), { wrapper });
      await act(() => result.current.mutateAsync('h1'));
    });
    expect(sent).toEqual({ hash: 'h1' });
    for (const k of KEYS) expect(keys, k).toContain(k);
  });

  it('switching Optimized resumes refreshes the same keys', async () => {
    server.use(http.post('*/api/career/on', () => HttpResponse.json({ on: true })));
    const keys = await refreshed(async (wrapper) => {
      const { result } = renderHook(() => useCareerOn(), { wrapper });
      await act(() => result.current.mutateAsync(true));
    });
    for (const k of KEYS) expect(keys, k).toContain(k);
  });

  it('a new upload refreshes the general resume', async () => {
    server.use(http.post('*/api/profile/resume', () => HttpResponse.json({})));
    const keys = await refreshed(async (wrapper) => {
      const { result } = renderHook(() => useUploadResume(), { wrapper });
      await act(() => result.current.mutateAsync(new File(['x'], 'cv.pdf')));
    });
    expect(keys).toContain('resumes');
  });

  it('reads nothing while off, polls every second while reading or printing, and stops when ready', async () => {
    let n = 0;
    const states = ['reading', 'printing', 'ready'];
    server.use(http.get('*/api/resumes/general', () => HttpResponse.json({ state: states[Math.min(n++, 2)] })));
    const { result, rerender } = renderHook(({ on }) => useGeneralResume(on), { wrapper: wrap(testQueryClient()), initialProps: { on: false } });
    await new Promise((r) => setTimeout(r, 50));
    expect(n).toBe(0);
    rerender({ on: true });
    await waitFor(() => expect(result.current.data?.state).toBe('ready'), { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 1300));
    expect(n).toBe(3);
  }, 12000);

  it('downloadGeneral clicks a link named by the server and frees its address', async () => {
    server.use(http.get('*/api/resumes/general/pdf', () => new HttpResponse('%PDF', { headers: { 'content-disposition': 'attachment; filename="AD-Resume.pdf"' } })));
    const made = vi.fn(() => 'blob:x'), freed = vi.fn();
    Object.assign(URL, { createObjectURL: made, revokeObjectURL: freed });
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(`${this.download} ${this.href} ${freed.mock.calls.length}`); });
    await downloadGeneral('pdf');
    click.mockRestore();
    expect(clicked).toEqual(['AD-Resume.pdf blob:x 0']);
    // Not in the click's own turn: older Safari has not started on the address yet.
    expect(freed).not.toHaveBeenCalled();
    await waitFor(() => expect(freed).toHaveBeenCalledWith('blob:x'));
  });
});
