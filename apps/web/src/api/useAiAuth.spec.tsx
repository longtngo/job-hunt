import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { server } from '../test/setup';
import { testQueryClient } from '../test/fixtures';
import { useAiAuth, type AiAuth } from './hooks';

let auth: AiAuth;
let asked: number;
beforeEach(() => {
  auth = { loggedIn: true, method: 'claude.ai' };
  asked = 0;
  server.use(http.get('*/api/ai/auth', () => { asked++; return HttpResponse.json(auth); }));
});

const wrap = (qc: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const jobs = (aiPaused?: { kind: string; message: string }) => ({ jobs: [], noProfile: false, rejected: [], line: 5, ...(aiPaused && { aiPaused }) });
const start = async (opts: { poll?: boolean; jobsData?: object } = {}) => {
  const qc = testQueryClient();
  if (opts.jobsData) qc.setQueryData(['jobs'], opts.jobsData);
  const hook = renderHook(() => useAiAuth(true, opts.poll), { wrapper: wrap(qc) });
  await waitFor(() => expect(hook.result.current.data).toBeTruthy());
  asked = 0; // count only what the hook asks from here on
  return { qc, hook };
};
/** Moves the fake clock; the mocked network still answers in real time, so a request that was made has been counted after `settle`. */
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)); });
const focus = () => act(async () => { window.dispatchEvent(new Event('focus')); });

describe('useAiAuth polling (counted by the requests it makes)', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('signed in with no pause: no request in 5 minutes and none on focus', async () => {
    await start();
    await advance(300_000);
    await focus();
    await settle();
    expect(asked).toBe(0);
  });

  it('signed out: asks every 30 s and on focus (and not before 30 s)', async () => {
    auth = { loggedIn: false, method: null };
    await start();
    await advance(29_000);
    await settle();
    expect(asked).toBe(0);
    await advance(2_000);
    await waitFor(() => expect(asked).toBe(1));
    await advance(30_000);
    await waitFor(() => expect(asked).toBe(2));
    await focus();
    await waitFor(() => expect(asked).toBe(3));
  });

  it('signed in but the AI is paused for sign-in: asks every 30 s and on focus', async () => {
    await start({ jobsData: jobs({ kind: 'ai_auth', message: 'Not logged in' }) });
    await advance(31_000);
    await waitFor(() => expect(asked).toBe(1));
    await focus();
    await waitFor(() => expect(asked).toBe(2));
  });

  it('signed in with a pause of another kind: not polled, not asked on focus', async () => {
    await start({ jobsData: jobs({ kind: 'ai_quota', message: 'Limit reached' }) });
    await advance(120_000);
    await focus();
    await settle();
    expect(asked).toBe(0);
  });

  it('a sign-in is open: every 2 s, signed in or not', async () => {
    await start({ poll: true });
    await advance(2_100);
    await waitFor(() => expect(asked).toBe(1));
    await advance(2_000);
    await waitFor(() => expect(asked).toBe(2));
    await advance(2_000);
    await waitFor(() => expect(asked).toBe(3));
  });

  it('a sign-out the API reports through the ai_auth pause shows at once, without waiting for a tick', async () => {
    const { qc, hook } = await start();
    await advance(60_000);
    await settle();
    expect(asked).toBe(0); // quiet while signed in
    auth = { loggedIn: false, method: null };
    act(() => { qc.setQueryData(['jobs'], jobs({ kind: 'ai_auth', message: 'Not logged in' })); });
    await waitFor(() => expect(hook.result.current.data?.loggedIn).toBe(false));
    expect(asked).toBe(1);
    await advance(31_000); // and from then on it watches every 30 s
    await waitFor(() => expect(asked).toBe(2));
  });

  it('a first answer that failed keeps asking (not known to be quiet)', async () => {
    let n = 0;
    server.use(http.get('*/api/ai/auth', () => { n++; return new HttpResponse(null, { status: 500 }); }));
    const qc = testQueryClient();
    const hook = renderHook(() => useAiAuth(true), { wrapper: wrap(qc) });
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    const before = n;
    await advance(31_000);
    await waitFor(() => expect(n).toBeGreaterThan(before));
  });

  it('never fetches the jobs list itself', async () => {
    let fetched = 0;
    server.use(http.get('*/api/jobs', () => { fetched++; return HttpResponse.json(jobs()); }));
    await start();
    await settle();
    expect(fetched).toBe(0);
  });
});
