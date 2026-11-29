import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { StrictMode, type ReactNode } from 'react';
import { toast } from 'sonner';
import { server } from '../test/setup';
import { testQueryClient } from '../test/fixtures';
import { hasPending, useAddHit, useJob, useJobs, useLostSave, useMoveBack, useRun, useRuns, useSearches, useSearchRuns, useSetScores, useSetStatus } from './hooks';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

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

  it('a move to Applied sends the browser\'s calendar day as today; other moves send none', async () => {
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
      await act(() => result.current.mutateAsync({ id: 1, status: 'screening' }));
    } finally {
      vi.useRealTimers();
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    }
    expect(bodies).toEqual([{ status: 'applied', today: '2026-11-21' }, { status: 'applied', today: '2026-11-22' }, { status: 'screening' }]);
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

describe('useSearches', () => {
  const s = (id: number, running: boolean) => ({ id, name: `S${id}`, queries: '', sites: '', everyHours: null, cap: 10, nextRunAt: null, running, last: null });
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
    server.use(http.get('*/api/searches/1/runs', () => (runsN++, HttpResponse.json([]))));
    const qc = await mount({ searches: [{ ...s(1, false), last: { at: '2026-11-28T07:00:00.000Z', state: 'done', added: 1 } }] });
    renderHook(() => useSearchRuns(1, false), { wrapper: wrap(qc) });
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
