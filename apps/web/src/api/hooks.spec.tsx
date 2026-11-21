import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { server } from '../test/setup';
import { hasPending, useJob, useJobs, useRun, useRuns, useSetStatus } from './hooks';

const wrap = (qc: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const j = (progress?: object) => ({ id: 1, status: 'initialized', ...(progress && { progress }) });

describe('hasPending', () => {
  it('true for progress or aiPaused; false otherwise', () => {
    expect(hasPending({ jobs: [j({ step: 1, label: 'x' }) as never], linkedinPaused: false, noProfile: false })).toBe(true);
    expect(hasPending({ jobs: [j() as never], aiPaused: { kind: 'ai_auth', message: '' }, linkedinPaused: false, noProfile: false })).toBe(true);
    expect(hasPending({ jobs: [j() as never], linkedinPaused: false, noProfile: false })).toBe(false);
    expect(hasPending(undefined)).toBe(false);
  });
});

describe('hooks', () => {
  it('useJobs polls every 2s while pending and stops after', async () => {
    let n = 0;
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [j(++n < 3 ? { step: 1, label: 'x' } : undefined)], linkedinPaused: false, noProfile: false })));
    const qc = new QueryClient();
    renderHook(() => useJobs(), { wrapper: wrap(qc) });
    await waitFor(() => expect(n).toBe(3), { timeout: 6000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect(n).toBe(3);
  }, 12000);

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
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [j()], linkedinPaused: false, n: ++list })),
      http.get('*/api/jobs/1', () => HttpResponse.json({ ...j(), n: ++one })),
      http.patch('*/api/jobs/1/status', async ({ request }) => HttpResponse.json(await request.json())),
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => ({ a: useJobs(), b: useJob(1), m: useSetStatus() }), { wrapper: wrap(qc) });
    await waitFor(() => expect(list + one).toBe(2));
    await act(() => result.current.m.mutateAsync({ id: 1, status: 'applied' }));
    await waitFor(() => expect(list + one).toBe(4));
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
