import { StrictMode, useState } from 'react';
import { QueryClientProvider, QueryObserver, useQueryClient } from '@tanstack/react-query';
import { useApply, useCreateJobs, useCreateManual, useJob, useSetNote, useSetStatus } from '../../api/hooks';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { canMove, copy, DEFAULT_WEIGHTS, effectiveScore, ErrorKind, STATUSES, type JobDetail } from '@jh/shared';
import { ApiError } from '../../api/client';
import { createQueryClient } from '../../api/query-client';
import { server } from '../../test/setup';
import { company, detail, openActions, parse, renderWithClient, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); }); // lets in-flight query results land inside act
const BAD = ['java', 'script:alert(1)'].join(''); // built so lint's script-URL rule does not flag the fixture
const calls: { method: string; url: string; body: unknown }[] = [];
// `res` may return a promise that never answers, which is how a test holds a request in flight (`run.isPending` stays true).
const rec = (method: string, res: () => Response | Promise<Response> = () => HttpResponse.json({})) => async ({ request }: { request: Request }) => {
  const text = await request.text();
  calls.push({ method, url: new URL(request.url).pathname + new URL(request.url).search, body: text ? JSON.parse(text) : undefined });
  return res();
};
const serveRuns = (kind: string, rows: object[]) => server.use(http.get('*/api/jobs/:id/runs', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('kind') === kind ? rows : [])));
// Every fixture this file puts on screen is collected here: `serve` is the one place a JobDetail is handed to MSW, and `open`,
// `mount` and `archiveUndo` all go through it, so nothing rendered is uncollected. The arm at the end reads them all.
const built: JobDetail[] = [];
const serve = (d: JobDetail) => { built.push(d); server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d))); };
const open = async (d: JobDetail, onClose = vi.fn()) => {
  serve(d);
  renderWithClient(<DetailSheet id={d.id} onClose={onClose} />);
  await screen.findByRole('button', { name: 'Close' });
  return onClose;
};
beforeEach(() => {
  localStorage.removeItem('detail-folds');
  calls.length = 0;
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast).mockClear();
  server.use(
    http.patch('*/api/jobs/:id', rec('PATCH')), http.patch('*/api/jobs/:id/status', rec('PATCH')), http.post('*/api/jobs/:id/run', rec('POST')),
    http.post('*/api/jobs/:id/rounds', rec('POST')), http.patch('*/api/rounds/:id', rec('PATCH')), http.post('*/api/rounds/:id/research', rec('POST')), http.delete('*/api/rounds/:id', rec('DELETE', () => new HttpResponse(null, { status: 204 }))),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
  );
});

// Your history starts folded: open it by hand, return its section.
const openHist = (name = 'Rula') => {
  const t = screen.getByText(`Your history at ${name}`);
  if (t.closest('button')!.getAttribute('data-state') === 'closed') fireEvent.click(t);
  return t.closest('div')!;
};

describe('DetailSheet', () => {
  describe('Your history at <Company> edges', () => {
    const o = (id: number, same: boolean, over: object = {}) => ({ id, company: 'Rula', companySource: 'post' as const, via: [], url: 'https://jobs.ashbyhq.com/rula/1', status: 'done' as const, archived: false, title: `T${id}`, history: [], same, ...over });
    it('no other jobs: says so and lists nothing', async () => {
      await open(detail(5, { company: 'Rula', companyJobs: [] }));
      const sec = openHist();
      expect(within(sec).getByText('No other Rula jobs on your board.')).toBeTruthy();
      expect(within(sec).queryByRole('list')).toBeNull();
    });
    it('a null or missing companyJobs (the company is unknown): no section', async () => {
      await open(detail(5, { company: 'Client not named', companyJobs: null as never }));
      expect(screen.queryByText(/^Your history at/)).toBeNull();
      cleanup();
      await open({ ...detail(5, { company: 'Rula' }), companyJobs: undefined } as unknown as JobDetail);
      expect(screen.queryByText(/^Your history at/)).toBeNull();
    });
    it('no company: no section', async () => {
      await open(detail(5, { company: null, companyJobs: [o(1, false)] }));
      expect(screen.queryByText(/^Your history at/)).toBeNull();
    });
    it('one job, none the same: singular and "None of them is this job."', async () => {
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false)] }));
      openHist();
      expect(screen.getByText('1 other job on your board. None of them is this job.')).toBeTruthy();
    });
    it('the AI-matched job reads "Same opening (AI)"; another same job reads "Same role"; a job with no poster is named by its link host', async () => {
      await open(detail(5, { company: 'Rula', matchedBy: 'ai', duplicateOf: o(1, true) as never, companyJobs: [o(1, true), o(2, true)] }));
      const items = within(openHist()).getAllByRole('listitem');
      expect(within(items[0]).getByText(/^Same opening \(AI\) · via Ashby · job 1$/)).toBeTruthy();
      expect(within(items[1]).getByText(/^Same role · via Ashby · job 2$/)).toBeTruthy();
    });
    it('one span per event with its own tone: applied green, rejected red, in your Inbox amber, set aside and archived muted', async () => {
      const hist = [{ kind: 'applied', at: '2026-12-04T12:00:00Z' }, { kind: 'done', outcome: 'Rejected', at: '2026-12-06T12:00:00Z' }, { kind: 'done', outcome: 'Abandoned', at: '2026-12-07T12:00:00Z' }, { kind: 'archived', at: '2026-12-08T12:00:00Z' }, { kind: 'inbox' }];
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false, { history: hist })] }));
      const li = within(openHist()).getByRole('listitem');
      const spans = ['Applied ', 'Rejected ', 'Set aside ', 'Archived ', 'In your Inbox'].map((t) => within(li).getByText(new RegExp(`^${t}`)));
      expect(spans.map((e) => e.querySelector('i')!.className.match(/bg-(hi|lo|mid|muted-foreground)/)![0])).toEqual(['bg-hi', 'bg-lo', 'bg-muted-foreground', 'bg-muted-foreground', 'bg-mid']);
      expect(spans[0].textContent).toBe('Applied Dec 4');
    });
    it('a move the AI made as a copy reads "Moved to Done by the AI as a copy", not "Set aside"', async () => {
      const hist = [{ kind: 'done', outcome: 'Abandoned', byAi: true, at: '2026-12-16T12:00:00Z' }];
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false, { history: hist })] }));
      const li = within(openHist()).getByRole('listitem');
      expect(within(li).getByText('Moved to Done by the AI as a copy Dec 16')).toBeTruthy();
      expect(within(li).queryByText(/Set aside/)).toBeNull();
    });
    it('a title-matched same job reads "Same role", not the AI wording', async () => {
      await open(detail(5, { company: 'Rula', matchedBy: 'title', duplicateOf: o(1, true) as never, companyJobs: [o(1, true)] }));
      openHist();
      expect(screen.getByText(/^Same role · via/)).toBeTruthy();
    });
    it('a title click opens that job', async () => {
      const onOpen = vi.fn();
      serve(detail(5, { company: 'Rula', companyJobs: [o(7, false)] }));
      renderWithClient(<DetailSheet id={5} onClose={vi.fn()} onOpen={onOpen} />);
      await screen.findByRole('button', { name: 'Close' });
      openHist();
      fireEvent.click(await screen.findByRole('button', { name: 'T7' }));
      expect(onOpen).toHaveBeenCalledWith(7);
    });
  });

  describe('Your history at <Company> fold', () => {
    const ev = (kind: string, over: object = {}) => ({ kind, at: '2026-12-04T12:00:00Z', ...over });
    const o = (id: number, same = false, history: object[] = []) => ({ id, company: 'Rula', companySource: 'post' as const, via: [], url: 'https://jobs.ashbyhq.com/rula/1', status: 'done' as const, archived: false, title: `T${id}`, history, same });
    const cards = () => within(openHist()).queryAllByRole('listitem');
    const more = () => screen.queryByRole('button', { name: 'Load more' });

    it('a job-499 shape (8 other jobs, none the same) starts closed with the counts in its summary', async () => {
      const jobs = [
        o(8, false, [ev('applied'), ev('done', { outcome: 'Rejected' })]), o(7, false, [ev('applied'), ev('done', { outcome: 'Rejected' })]), o(6, false, [ev('applied')]),
        o(5, false, [ev('done', { outcome: 'Abandoned' })]), o(4, false, [ev('done', { outcome: 'Abandoned', byAi: true })]), o(3, false, [ev('archived')]), o(2), o(1),
      ];
      await open(detail(9, { company: 'Rula', companyJobs: jobs as never }));
      expect(screen.getByText('Your history at Rula').closest('button')!.getAttribute('data-state')).toBe('closed');
      expect(screen.getByText('8 other jobs · applied 3 · rejected 2 · set aside 1')).toBeTruthy();
      expect(screen.queryByText('T8')).toBeNull();
    });

    it('12 jobs: five cards, then Load more adds five, then the last two and the button goes', async () => {
      await open(detail(99, { company: 'Rula', companyJobs: Array.from({ length: 12 }, (_, i) => o(12 - i)) as never }));
      expect(cards()).toHaveLength(5);
      fireEvent.click(more()!);
      expect(cards()).toHaveLength(10);
      fireEvent.click(more()!);
      expect(cards()).toHaveLength(12);
      expect(more()).toBeNull();
    });

    // PAGE is 5: five jobs is exactly the limit, so every card shows and the button must not appear.
    it('exactly five jobs: all five show and there is no Load more', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: Array.from({ length: 5 }, (_, i) => o(5 - i)) as never }));
      expect(cards()).toHaveLength(5);
      expect(more()).toBeNull();
    });

    // PAGE is 5: six is the first count past the limit, the one where `n > shown` and `n > shown + 1` disagree, so the first appearance is pinned.
    it('six jobs: Load more is there, and clicking it shows all six and the button goes', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: Array.from({ length: 6 }, (_, i) => o(6 - i)) as never }));
      expect(cards()).toHaveLength(5);
      expect(more()).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      expect(cards()).toHaveLength(6);
      expect(more()).toBeNull();
    });

    it('a same job starts it open, with the same card first even when it has the oldest id; the summary says "same job"', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: [o(5), o(4), o(3, true)] as never }));
      expect(screen.getByText('Your history at Rula').closest('button')!.getAttribute('data-state')).toBe('open');
      expect(screen.getByText('3 other jobs · same job')).toBeTruthy();
      expect(cards().map((li) => li.getAttribute('data-same'))).toEqual(['true', 'false', 'false']);
      expect(within(cards()[0]).getByText(/job 3$/)).toBeTruthy();
    });

    it('opening it by hand is remembered for the next job; Collapse all and Expand all are not', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: [o(1)] as never }));
      fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
      expect(localStorage.getItem('detail-folds')).toBeNull();
      openHist(); // already open from Expand all; fold it, then open it by hand
      fireEvent.click(screen.getByText('Your history at Rula'));
      fireEvent.click(screen.getByText('Your history at Rula'));
      expect(JSON.parse(localStorage.getItem('detail-folds')!)).toEqual({ history: false });
      cleanup();
      await open(detail(10, { company: 'Rula', companyJobs: [o(2)] as never }));
      expect(screen.getByText('Your history at Rula').closest('button')!.getAttribute('data-state')).toBe('open');
    });

    it('a hand fold of another section is not remembered: detail-folds stays null', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: [o(1)] as never }));
      const trigger = screen.getByText('Interview rounds').closest('button');
      expect(trigger?.getAttribute('data-state')).toBe('open'); // read before the click: the flip below proves toggle ran, so the test is not vacuous
      fireEvent.click(screen.getByText('Interview rounds'));
      expect(trigger?.getAttribute('data-state')).toBe('closed');
      expect(localStorage.getItem('detail-folds')).toBeNull();
    });

    it('with history folded the toggle still reads Collapse all; Collapse all closes it and Expand all opens it', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: [o(1)] as never }));
      expect(screen.getByText('Your history at Rula').closest('button')!.getAttribute('data-state')).toBe('closed');
      fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
      expect(screen.getByText('Your history at Rula').closest('button')!.getAttribute('data-state')).toBe('open');
      expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
    });
  });

  it('Your history at <Company>: every other job, same or different role, its board and timeline; the matched one highlighted', async () => {
    const h = [{ kind: 'applied' as const, at: '2026-12-02T12:00:00Z' }];
    await open(detail(5, { company: 'Rula', companyJobs: [
      { id: 36, company: 'Rula', companySource: 'post', via: [], url: 'https://jobs.ashbyhq.com/rula/1', status: 'done', archived: false, title: 'Staff SWE', history: h, same: true },
      { id: 171, company: 'Rula', companySource: 'post', via: ['Built In'], url: 'https://builtin.com/job/171', status: 'ingested', archived: false, title: 'Billing Eng', history: [], same: false },
    ] }));
    const sec = openHist();
    const items = within(sec).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-same'))).toEqual(['true', 'false']);
    expect(within(items[0]).getByText(/^Same role · via Ashby/)).toBeTruthy();
    expect(within(items[1]).getByText(/^Different role · via Built In/)).toBeTruthy();
    expect(within(sec).getByText('2 other jobs on your board. The highlighted one is the same job as this.')).toBeTruthy();
    expect(items[0].className).toContain('border-primary');
    expect(items[1].className).not.toContain('border-primary');
    expect(items[0].className).toContain('bg-accent');
    expect(items[1].className).not.toContain('bg-accent');
    const ev = within(items[0]).getByText(/^Applied /); // one span per event, text-xs muted, its own tone dot
    expect(ev.className).toContain('text-xs');
    expect(ev.className).toContain('text-muted-foreground');
    expect(ev.querySelector('i')!.className).toContain('bg-hi');
  });

  describe('the New mark', () => {
    const viewed: unknown[] = [];
    const record = (status = 201) => server.use(http.post('*/api/jobs/viewed', async ({ request }) => { viewed.push(await request.json()); return HttpResponse.json({ marked: 1 }, { status }); }));
    beforeEach(() => { viewed.length = 0; });

    // Signals, not fixed waits: the mutation cache holds every mark the panel asked for the moment it asked (mutate is synchronous), and
    // once that mark has settled and its refetch landed, nothing is left that could ask again.
    const mount = async (d: JobDetail | null) => {
      if (d) serve(d);
      const qc = testQueryClient();
      render(<QueryClientProvider client={qc}><DetailSheet id={7} onClose={vi.fn()} /></QueryClientProvider>);
      if (d) await screen.findByRole('button', { name: 'Close' });
      return { qc, marks: () => qc.getMutationCache().getAll() };
    };

    it("showing a new job's detail marks it viewed once", async () => {
      record();
      const { qc, marks } = await mount(detail(7, { isNew: true }));
      await waitFor(() => expect(marks().map((m) => m.state.status)).toEqual(['success']));
      await waitFor(() => expect(qc.isFetching()).toBe(0)); // the refetch after the mark has landed and rendered
      expect(marks()).toHaveLength(1);
      expect(viewed).toEqual([{ ids: [7] }]);
    });

    it('an already viewed job posts nothing', async () => {
      record();
      const { marks } = await mount(detail(7, { isNew: false }));
      expect(marks()).toHaveLength(0); // the loaded detail's effect has run
      expect(viewed).toEqual([]);
    });

    it('a detail that fails to load posts nothing', async () => {
      record();
      server.use(http.get('*/api/jobs/:id', () => new HttpResponse('{"message":"boom"}', { status: 500 })));
      const { qc, marks } = await mount(null);
      await waitFor(() => expect(qc.getQueryState(['job', 7])?.status).toBe('error'));
      await act(async () => undefined); // the failed state's render, whose effects have run
      expect(marks()).toHaveLength(0);
      expect(viewed).toEqual([]);
    });

    it('a mark that fails shows no toast', async () => {
      record(500);
      const { marks } = await mount(detail(7, { isNew: true }));
      // The MutationCache's onError (where toasts come from) runs before the mutation reads as failed.
      await waitFor(() => expect(marks().map((m) => m.state.status)).toEqual(['error']));
      expect(viewed).toHaveLength(1);
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('the Woke badge', () => {
    const seen: unknown[] = [];
    beforeEach(() => { seen.length = 0; server.use(http.post('*/api/jobs/wake-seen', async ({ request }) => { seen.push(await request.json()); return HttpResponse.json({ marked: 1 }, { status: 201 }); })); });
    const mount = async (d: JobDetail) => {
      serve(d);
      const qc = testQueryClient();
      render(<QueryClientProvider client={qc}><DetailSheet id={7} onClose={vi.fn()} /></QueryClientProvider>);
      await screen.findByRole('button', { name: 'Close' });
      return qc;
    };
    it("opening a woke job posts its id once", async () => {
      const qc = await mount(detail(7, { wokeAt: '2026-11-22T11:00:00' }));
      await waitFor(() => expect(seen).toEqual([{ ids: [7] }]));
      await waitFor(() => expect(qc.isFetching()).toBe(0));
      expect(seen).toHaveLength(1);
    });
    it('a job that has not woken posts nothing', async () => {
      const qc = await mount(detail(7, { wokeAt: null }));
      await waitFor(() => expect(qc.isFetching()).toBe(0));
      expect(qc.getMutationCache().getAll()).toHaveLength(0);
      expect(seen).toEqual([]);
    });
  });

  // A page another site sent the browser to (/?job=3) has had no user activation: the two writes the panel makes on its own wait for one.
  describe('writes on landing wait for the user', () => {
    let seq = 40; // staleAsked is per page load, so each test uses its own job
    const writes = { viewed: 0, runs: [] as unknown[] };
    const setActivation = (v: unknown) => Object.defineProperty(navigator, 'userActivation', { configurable: true, value: v });
    beforeEach(() => {
      writes.viewed = 0; writes.runs = [];
      server.use(
        http.post('*/api/jobs/viewed', () => { writes.viewed += 1; return HttpResponse.json({ marked: 1 }, { status: 201 }); }),
        http.post('*/api/jobs/:id/run', async ({ request }) => { writes.runs.push(await request.json()); return HttpResponse.json({ id: 1 }, { status: 201 }); }),
      );
    });
    afterEach(() => { delete (navigator as { userActivation?: unknown }).userActivation; vi.restoreAllMocks(); });
    const newAndStale = () => detail(++seq, { isNew: true, companyResearch: company({ research: { ...company().research, stale: true } as never }) });
    // StrictMode runs the mount effects twice (the mark is idempotent on the server), so the arms that count an immediate send turn it off.
    const land = async (d: JobDetail, strict = true) => {
      serve(d);
      const ui = <QueryClientProvider client={testQueryClient()}><DetailSheet id={d.id} onClose={vi.fn()} /></QueryClientProvider>;
      const view = render(strict ? <StrictMode>{ui}</StrictMode> : ui);
      await screen.findByRole('button', { name: 'Close' });
      await settle(80);
      return view;
    };

    it('no activation yet: nothing is sent; the first pointerdown sends the mark and the refresh once each', async () => {
      setActivation({ hasBeenActive: false });
      await land(newAndStale());
      expect(writes.viewed).toBe(0);
      expect(writes.runs).toEqual([]);
      act(() => { window.dispatchEvent(new Event('pointerdown')); });
      await waitFor(() => expect(writes.viewed).toBe(1));
      await waitFor(() => expect(writes.runs).toEqual([{ kind: 'research', intent: 'stale' }]));
      act(() => { window.dispatchEvent(new Event('pointerdown')); window.dispatchEvent(new Event('keydown')); });
      await settle(80);
      expect(writes.viewed).toBe(1);
      expect(writes.runs).toHaveLength(1);
    });

    it.each(['keydown', 'touchstart'])('a %s also counts as the first activation', async (type) => {
      setActivation({ hasBeenActive: false });
      await land(newAndStale());
      expect(writes.viewed + writes.runs.length).toBe(0);
      act(() => { window.dispatchEvent(new Event(type)); });
      await waitFor(() => expect(writes.viewed).toBe(1));
      await waitFor(() => expect(writes.runs).toHaveLength(1));
    });

    it('already active (opened by a click in the app): both are sent at once, as before', async () => {
      setActivation({ hasBeenActive: true });
      await land(newAndStale(), false);
      expect(writes.viewed).toBe(1);
      expect(writes.runs).toEqual([{ kind: 'research', intent: 'stale' }]);
    });

    it('a browser without the API counts as active', async () => {
      expect((navigator as { userActivation?: unknown }).userActivation).toBeUndefined();
      await land(newAndStale(), false);
      expect(writes.viewed).toBe(1);
      expect(writes.runs).toHaveLength(1);
    });

    it('the listeners are gone after the first activation and after an unmount', async () => {
      setActivation({ hasBeenActive: false });
      const live = new Map<string, number>();
      const bump = (t: string, d: number) => live.set(t, (live.get(t) ?? 0) + d);
      const add = window.addEventListener.bind(window), rem = window.removeEventListener.bind(window);
      const watched = ['pointerdown', 'keydown', 'touchstart'];
      vi.spyOn(window, 'addEventListener').mockImplementation((t: string, f: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => { if (watched.includes(t)) bump(t, 1); return add(t, f, o); });
      vi.spyOn(window, 'removeEventListener').mockImplementation((t: string, f: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => { if (watched.includes(t)) bump(t, -1); return rem(t, f, o); });
      const net = () => watched.map((t) => live.get(t) ?? 0);
      const first = await land(newAndStale());
      expect(Math.min(...net())).toBeGreaterThan(0); // waiting for the user: all three are listened to
      first.unmount();
      expect(net()).toEqual([0, 0, 0]); // none left behind by the unmount
      live.clear();
      await land(newAndStale());
      act(() => { window.dispatchEvent(new Event('keydown')); });
      await waitFor(() => expect(writes.viewed).toBe(1));
      expect(net().every((n) => n <= 0)).toBe(true); // the first activation removed what it added (React's StrictMode re-run included)
    });

    it('a gesture on an element whose React handler stops the event still counts (the listeners capture)', async () => {
      setActivation({ hasBeenActive: false });
      const d = newAndStale();
      serve(d);
      render(<StrictMode><QueryClientProvider client={testQueryClient()}><DetailSheet id={d.id} onClose={vi.fn()} /><div onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}><button>swallows</button></div></QueryClientProvider></StrictMode>);
      await screen.findByRole('button', { name: 'Close' });
      await settle(80);
      expect(writes.viewed + writes.runs.length).toBe(0);
      fireEvent.keyDown(screen.getByText('swallows'), { key: 'a' });
      await waitFor(() => expect(writes.viewed).toBe(1));
      await waitFor(() => expect(writes.runs).toHaveLength(1));
      fireEvent.pointerDown(screen.getByText('swallows'));
      await settle(80);
      expect(writes.viewed).toBe(1);
      expect(writes.runs).toHaveLength(1);
    });

    it('the pointerdown that a React handler stops counts too', async () => {
      setActivation({ hasBeenActive: false });
      const d = newAndStale();
      serve(d);
      render(<StrictMode><QueryClientProvider client={testQueryClient()}><DetailSheet id={d.id} onClose={vi.fn()} /><div onPointerDown={(e) => e.stopPropagation()}><button>swallows</button></div></QueryClientProvider></StrictMode>);
      await screen.findByRole('button', { name: 'Close' });
      fireEvent.pointerDown(screen.getByText('swallows'));
      await waitFor(() => expect(writes.viewed).toBe(1));
      await waitFor(() => expect(writes.runs).toHaveLength(1));
    });

    it('each listener is removed with the same capture flag it was added with', async () => {
      setActivation({ hasBeenActive: false });
      const added: [string, boolean][] = [], removed: [string, boolean][] = [];
      const add = window.addEventListener.bind(window), rem = window.removeEventListener.bind(window);
      const watched = ['pointerdown', 'keydown', 'touchstart'];
      vi.spyOn(window, 'addEventListener').mockImplementation((t: string, f: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => { if (watched.includes(t)) added.push([t, typeof o === 'object' ? !!o.capture : !!o]); return add(t, f, o); });
      vi.spyOn(window, 'removeEventListener').mockImplementation((t: string, f: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => { if (watched.includes(t)) removed.push([t, typeof o === 'object' ? !!o.capture : !!o]); return rem(t, f, o); });
      const view = await land(newAndStale(), false);
      view.unmount();
      expect(added.length).toBeGreaterThan(0);
      expect(added.every(([, capture]) => capture === true)).toBe(true);
      expect(removed.length).toBe(added.length);
      expect(removed.every(([, capture]) => capture === true)).toBe(true);
    });

    it('a job that is neither new nor stale sends nothing even when active', async () => {
      setActivation({ hasBeenActive: true });
      await land(detail(++seq, { isNew: false }));
      expect(writes.viewed).toBe(0);
      expect(writes.runs).toEqual([]);
    });
  });

  it('renders nothing when id is null', () => {
    renderWithClient(<DetailSheet id={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('header wraps by whole blocks, not inside words: a wrapping row whose title block keeps a minimum width and whose actions never shrink', async () => {
    // jsdom cannot measure; the 360 px reflow is measured in real Chrome (see the walk-3 batch-5 report).
    await open(detail(1, { company: 'Northwind Traders International' }));
    const up = (e: Element) => { if (!e.parentElement) throw new Error('no parent'); return e.parentElement; };
    const block = up(screen.getByText('Northwind Traders International'));
    const head = up(block);
    const actions = up(within(head).getByRole('button', { name: 'Close' }));
    expect(head.className).toMatch(/\bflex-wrap\b/);
    expect(head.className).not.toMatch(/\bgrid\b/);
    expect(block.className).toMatch(/\bbasis-48\b/);
    expect(block.className).toMatch(/\bflex-1\b/);
    expect(actions.className).toMatch(/\bshrink-0\b/);
    expect(actions.className).toMatch(/\bml-auto\b/);
  });

  it('sections appear in order Your history, Why, Interview rounds, Job description, Company insights, Timeline, Notes', async () => {
    await open(detail(1));
    expect(screen.getAllByTestId('section-title').map((e) => e.textContent)).toEqual(['Your history at Co1', 'Why 7.0', 'Interview rounds', 'Job description', 'Company insights', 'Timeline', 'Notes']);
  });

  it('Collapse all hides every section body and the toggle flips; Expand all restores', async () => {
    await open(detail(1));
    expect(screen.getByText('Strong match.')).toBeTruthy();
    expect(screen.queryByText('No other Co1 jobs on your board.')).toBeNull(); // folded, yet the toggle reads Collapse all
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByText('Strong match.')).toBeNull();
    expect(screen.queryByText('Build things.')).toBeNull();
    expect(screen.queryByLabelText('Notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('Strong match.')).toBeTruthy();
    expect(screen.getByText('No other Co1 jobs on your board.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
  });

  it('one section collapses on its own and the toggle then offers Expand all', async () => {
    await open(detail(1));
    fireEvent.click(screen.getByText('Job description'));
    expect(screen.queryByText('Build things.')).toBeNull();
    expect(screen.getByText('Strong match.')).toBeTruthy();
  });

  it('status select names the system statuses in the user\'s words: an Inbox job reads Inbox', async () => {
    await open(detail(1, { status: 'ingested' }));
    expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toBe('Inbox');
  });

  it('status select disables Initialized and Ingested; Done opens the outcome dialog, confirm PATCHes', async () => {
    await open(detail(1, { status: 'applied' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    expect(screen.queryByRole('option', { name: 'Being read' })).toBeNull();
    expect(screen.queryByRole('option', { name: /Inbox|To decide/ })).toBeNull(); // canMove: an Applied job is never moved back to the Inbox
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    expect(await screen.findByText(/How did Co1 end/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep in Applied' })).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Move to Done' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'done', outcome: 'Rejected', from: 'applied' } }]));
  });

  it('Done on a job still in the Inbox asks "Pass on" and sends Abandoned, with no outcome choice', async () => {
    await open(detail(1, { status: 'ingested' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    const dlg = await screen.findByRole('dialog', { name: 'Pass on Co1?' });
    expect(within(dlg).queryAllByRole('radio')).toEqual([]);
    expect(within(dlg).getByRole('button', { name: 'Keep in Inbox' })).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'done', outcome: 'Abandoned', from: 'ingested' } }]));
  });

  it('a plain status change PATCHes at once', async () => {
    await open(detail(1, { status: 'applied' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Screening' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'screening', from: 'applied' } }]));
  });

  describe('status menu moves', () => {
    const opts = () => screen.getAllByRole('option').map((o) => o.textContent);
    const checked = (name: string) => screen.getByRole('option', { name }).getAttribute('data-state') === 'checked';
    const menu = async (d: JobDetail) => { await open(d); fireEvent.click(screen.getByRole('combobox', { name: 'Status' })); };
    const status = (eventId: number | null, fail?: string) => server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
      calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}/status`, body: await request.json() });
      return fail ? HttpResponse.json({ message: fail }, { status: 400 }) : HttpResponse.json({ ...detail(Number(params.id)), eventId });
    }));
    const undo = () => server.use(http.post('*/api/jobs/:id/status/undo', async ({ request, params }) => { calls.push({ method: 'POST', url: `/api/jobs/${params.id}/status/undo`, body: await request.json() }); return HttpResponse.json(detail(Number(params.id))); }));
    const lastToast = () => vi.mocked(toast).mock.calls.at(-1)! as unknown as [string, { duration: number; action?: { label: string; onClick: () => void } }];

    it('offers exactly canMove(d.status, ·) plus the current status', async () => {
      for (const from of STATUSES.filter((s) => s !== 'initialized')) {
        cleanup();
        await menu(detail(1, { status: from, snoozedFrom: from === 'snoozed' ? 'applied' : null }));
        const want = STATUSES.filter((s) => s === from || (s !== 'snoozed' && canMove(from, s))).map((s) => (s === 'ingested' && from !== 'ingested' ? 'To decide' : s === 'ingested' ? 'Inbox' : s[0].toUpperCase() + s.slice(1)));
        expect(opts().map((o) => o!.replace(/ (where it was|clears the outcome)$/, '')).sort(), from).toEqual(want.sort());
      }
    });

    it('the current status option stays enabled (checked, focusable) for an open job and a snoozed job', async () => {
      await menu(detail(1, { status: 'applied' }));
      const cur = screen.getByRole('option', { name: 'Applied' });
      expect([cur.getAttribute('aria-disabled'), cur.getAttribute('data-state')]).toEqual([null, 'checked']);
      cleanup();
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'applied' }));
      expect(screen.getByRole('option', { name: 'Snoozed' }).getAttribute('aria-disabled')).toBeNull();
    });

    it('an open job\'s menu does not offer Snoozed: the split button is the way to snooze', async () => {
      await menu(detail(1, { status: 'applied' }));
      expect(opts()).toEqual(['Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation', 'Done']);
    });

    it('a snoozed job\'s menu lists "Back to where it was" with its snoozedFrom first, tagged "where it was"; Snoozed is checked', async () => {
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'screening' }));
      expect(screen.getByText('Back to where it was')).toBeTruthy();
      expect(opts()[0]).toBe('Screening where it was');
      expect(opts().filter((o) => /Screening/.test(o!))).toHaveLength(1);
      expect(screen.getByRole('option', { name: 'Snoozed' }).getAttribute('aria-disabled')).toBeNull(); // enabled so the menu can focus it
      expect(checked('Snoozed')).toBe(true);
      expect(screen.queryByRole('option', { name: /Being read/ })).toBeNull();
    });

    it('a snoozed job with no snoozedFrom goes back to To decide', async () => {
      await menu(detail(1, { status: 'snoozed', snoozedFrom: null }));
      expect(opts()[0]).toBe('To decide where it was');
    });

    it('a Done job\'s menu has To decide marked "clears the outcome" and no Snoozed', async () => {
      await menu(detail(1, { status: 'done', outcome: 'Rejected' }));
      expect(screen.getByRole('option', { name: /^To decide\s+clears the outcome$/ })).toBeTruthy();
      expect(screen.queryByRole('option', { name: /Snoozed/ })).toBeNull();
    });

    it('a Done copy the AI moved offers no To decide (the server answers it with OK or Not the same job); its other moves stay', async () => {
      await menu(detail(1, { status: 'done', outcome: 'Abandoned', moved: { eventId: 5, confidence: 90 } }));
      expect(screen.queryByRole('option', { name: /^To decide/ })).toBeNull();
      expect(screen.getByRole('option', { name: /^Applied/ })).toBeTruthy();
    });

    it('a move that wrote nothing (eventId null) toasts with no Undo', async () => {
      status(null);
      await menu(detail(1, { status: 'screening' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
      expect(lastToast()[1].action).toBeUndefined();
    });

    it('resuming to where it was toasts "back to <state>"; to another state it does not', async () => {
      status(5);
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'screening' }));
      fireEvent.click(screen.getByRole('option', { name: /^Screening\s+where it was$/ }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 back to Screening.'));
      cleanup(); vi.mocked(toast).mockClear();
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'screening' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 to Offered.'));
      cleanup(); vi.mocked(toast).mockClear();
      await menu(detail(1, { status: 'snoozed', snoozedFrom: null }));
      fireEvent.click(screen.getByRole('option', { name: /^To decide\s+where it was$/ }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 back to To decide.'));
    });

    it('To decide on a Done job toasts the outcome-cleared text', async () => {
      status(6);
      await menu(detail(1, { status: 'done', outcome: 'Rejected' }));
      fireEvent.click(screen.getByRole('option', { name: /^To decide\s+clears the outcome$/ }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 to To decide. The outcome (Rejected) was cleared.'));
    });

    it('Done after the outcome dialog toasts with Undo too', async () => {
      status(7);
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('option', { name: 'Done' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Move to Done' }));
      await waitFor(() => expect([lastToast()[0], lastToast()[1].action?.label]).toEqual(['Moved Co1 to Done.', 'Undo']));
    });

    it('a second move from the menu sends the status shown now, not the one the panel opened with', async () => {
      status(5);
      await menu(detail(1, { status: 'applied' }));
      serve(detail(1, { status: 'screening' })); // what the refetch after the move returns
      fireEvent.click(screen.getByRole('option', { name: 'Screening' }));
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toBe('Screening'));
      fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(calls.map((c) => c.body)).toEqual([{ status: 'screening', from: 'applied' }, { status: 'offered', from: 'screening' }]));
    });

    it('the status menu sends the status the user saw; a 409 toasts the reason with no Try again', async () => {
      server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
        calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}/status`, body: await request.json() });
        return HttpResponse.json({ message: 'This job has moved since you opened it.' }, { status: 409 });
      }));
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'applied' }));
      fireEvent.click(screen.getByRole('option', { name: /^Applied/ }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ status: 'applied', from: 'snoozed', today: expect.any(String) }]);
      const [text, o] = vi.mocked(toast.error).mock.calls[0] as unknown as [string, { duration: number; action?: unknown }];
      expect([text, o.action]).toEqual(["Couldn't move Co1. This job has moved since you opened it.", undefined]);
    });

    it('a refused move toasts "Couldn\'t move <company>. <reason>" once, with Try again, which sends the same move again', async () => {
      status(null, "Can't move a Done job to Offered");
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      const [text, o] = vi.mocked(toast.error).mock.calls[0] as unknown as [string, { duration: number; action: { label: string; onClick: () => void } }];
      expect([text, o.action.label, o.duration]).toEqual(["Couldn't move Co1. Can't move a Done job to Offered", 'Try again', 6000]);
      expect(vi.mocked(toast)).not.toHaveBeenCalled();
      status(8);
      act(() => o.action.onClick());
      await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 to Offered.'));
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    });

    it('Try again on a refused Done move sends the outcome and note again', async () => {
      status(null, 'no');
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('option', { name: 'Done' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Move to Done' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      calls.length = 0; status(3);
      act(() => (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick());
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'done', outcome: 'Rejected', from: 'applied' } }]));
    });

    it('a company name with $ | [ * or a leading - reads literally in the toast', async () => {
      status(9);
      await menu(detail(1, { status: 'applied', company: '-$1 |[a*]\nb' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved -$1 |[a*]\nb to Offered.'));
    });

    it('two jobs moved back to back: each toast\'s Undo undoes only its own move', async () => {
      server.use(http.patch('*/api/jobs/:id/status', ({ params }) => HttpResponse.json({ ...detail(Number(params.id)), eventId: Number(params.id) * 100 })));
      undo();
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(1));
      cleanup();
      await menu(detail(2, { status: 'applied' }));
      fireEvent.click(screen.getByRole('option', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(2));
      calls.length = 0;
      act(() => (vi.mocked(toast).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick());
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/status/undo', body: { eventId: 100 } }]));
    });
  });

  describe('Snooze split button', () => {
    // Thu 2026-12-17 10:00 in the machine's own zone (the times shown are local).
    const NOW = new Date(2026, 11, 17, 10, 0, 0);
    const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
    const H = 3_600_000;
    const move = (eventId: number | null, fail?: { status: number; message: string }) => server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
      calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}/status`, body: await request.json() });
      return fail ? HttpResponse.json({ message: fail.message }, { status: fail.status }) : HttpResponse.json({ ...detail(Number(params.id)), eventId });
    }));
    const undo = () => server.use(http.post('*/api/jobs/:id/status/undo', async ({ request, params }) => { calls.push({ method: 'POST', url: `/api/jobs/${params.id}/status/undo`, body: await request.json() }); return HttpResponse.json(detail(Number(params.id))); }));
    const toasts = () => vi.mocked(toast).mock.calls as unknown as [string, { duration: number; action?: { label: string; onClick: () => void } }][];
    const chevron = () => screen.getByRole('button', { name: 'Choose snooze time' });
    const openMenu = (el: HTMLElement = chevron()) => fireEvent.pointerDown(el, { button: 0, ctrlKey: false });
    const patches = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
    beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
    afterEach(() => { vi.useRealTimers(); localStorage.clear(); vi.unstubAllGlobals(); });

    it('an open job has the split button; Done and a snoozed job do not', async () => {
      for (const status of ['ingested', 'applied', 'screening', 'interviewing', 'offered', 'negotiation'] as const) {
        cleanup(); await open(detail(1, { status }));
        expect(screen.getByRole('button', { name: 'Snooze for 1 day' }), status).toBeTruthy();
      }
      for (const status of ['done', 'snoozed'] as const) {
        cleanup(); await open(detail(1, { status, snoozedFrom: 'applied' }));
        expect(screen.queryByRole('button', { name: /^Snooze/ }), status).toBeNull();
      }
    });

    it('the menu is captioned and lists the five choices with their times from the clock, then Specify a date', async () => {
      await open(detail(1, { status: 'applied', company: '-$1 |[a*]\nb' }));
      openMenu();
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem')).toHaveLength(7);
      expect(menu.textContent!.startsWith('Snooze -$1 |[a*]\nb for1 hour')).toBe(true);
      expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['1 hourThu 11:00 AM', '3 hoursThu 1:00 PM', '1 dayFri 10:00 AM', '3 daysSun 10:00 AM', '1 weekThu, Dec 24 10:00 AM', 'Specify a date…', 'Until I bring it back']);
    });

    it('the times are worked out when the menu opens: a panel left open an hour shows times from the later now', async () => {
      await open(detail(1, { status: 'applied' }));
      vi.setSystemTime(new Date(NOW.getTime() + H));
      openMenu();
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['1 hourThu 12:00 PM', '3 hoursThu 2:00 PM', '1 dayFri 11:00 AM', '3 daysSun 11:00 AM', '1 weekThu, Dec 24 11:00 AM', 'Specify a date…', 'Until I bring it back']);
    });

    it('the split pair is a group named Snooze', async () => {
      await open(detail(1, { status: 'applied' }));
      const g = screen.getByRole('group', { name: 'Snooze' });
      expect(within(g).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Snooze for 1 day', 'Choose snooze time']);
    });

    it('choosing a time sends {status, snoozeUntil, from}, remembers it for the main part, and toasts with Undo', async () => {
      move(41); undo();
      await open(detail(1, { status: 'applied' }));
      openMenu();
      fireEvent.click(await screen.findByRole('menuitem', { name: /^3 hours/ }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(3 * H), from: 'applied' }]));
      await waitFor(() => expect(toasts()).toHaveLength(1));
      expect([toasts()[0][0], toasts()[0][1].action?.label, toasts()[0][1].duration]).toEqual(['Snoozed Co1 until Thu, Dec 17, 1:00 PM.', 'Undo', 6000]);
      expect(localStorage.getItem('jh.snoozeLast')).toBe('"3h"');
      expect(screen.getByRole('button', { name: 'Snooze for 3 hours' })).toBeTruthy();
      act(() => toasts()[0][1].action!.onClick());
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'POST', url: '/api/jobs/1/status/undo', body: { eventId: 41 } }));
    });

    it('no wake date: Until I bring it back sends snoozeForever with no time, toasts with Undo, and the last choice stays timed', async () => {
      move(41); undo();
      await open(detail(1, { status: 'applied' }));
      openMenu();
      const items = await screen.findAllByRole('menuitem');
      expect(items.at(-1)!.textContent).toBe('Until I bring it back');
      fireEvent.click(items.at(-1)!);
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeForever: true, from: 'applied' }]));
      await waitFor(() => expect([toasts()[0][0], toasts()[0][1].action?.label]).toEqual(['Snoozed Co1, no wake date.', 'Undo']));
      expect(localStorage.getItem('jh.snoozeLast')).toBeNull();
      expect(screen.getByRole('button', { name: 'Snooze for 1 day' })).toBeTruthy();
    });

    it('picking 1 week sends a wake time exactly 7 days out', async () => {
      move(1);
      await open(detail(1, { status: 'applied' }));
      openMenu();
      fireEvent.click(await screen.findByRole('menuitem', { name: /^1 week/ }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(168 * H), from: 'applied' }]));
    });

    it('the time is computed when it is chosen, not when the menu opened', async () => {
      move(1);
      await open(detail(1, { status: 'applied' }));
      openMenu();
      const item = await screen.findByRole('menuitem', { name: /^1 hour/ });
      vi.setSystemTime(new Date(NOW.getTime() + 5 * 60_000));
      fireEvent.click(item);
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(5 * 60_000 + H), from: 'applied' }]));
    });

    it('the main part repeats jh.snoozeLast; no, bad or unknown storage means 1 day', async () => {
      move(1);
      for (const [stored, want] of [[null, '1 day'], ['{bad', '1 day'], ['"9d"', '1 day'], ['5', '1 day'], ['"1w"', '1 week'], ['"3d"', '3 days']] as const) {
        cleanup(); localStorage.clear(); if (stored != null) localStorage.setItem('jh.snoozeLast', stored);
        await open(detail(1, { status: 'applied' }));
        expect(screen.getByRole('button', { name: `Snooze for ${want}` }), String(stored)).toBeTruthy();
      }
      calls.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Snooze for 3 days' }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(72 * H), from: 'applied' }]));
    });

    it('a Snooze the server refuses toasts "Couldn\'t snooze <company>." with Try again, which sends it again with a fresh time', async () => {
      move(null, { status: 400, message: 'Pick a time after now.' });
      await open(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('button', { name: 'Snooze for 1 day' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      const [text, o] = vi.mocked(toast.error).mock.calls[0] as unknown as [string, { action: { label: string; onClick: () => void } }];
      expect([text, o.action.label]).toEqual(["Couldn't snooze Co1. Pick a time after now.", 'Try again']);
      move(2); vi.setSystemTime(new Date(NOW.getTime() + 60_000)); calls.length = 0;
      act(() => o.action.onClick());
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(60_000 + 24 * H), from: 'applied' }]));
    });

    it('a 409 on Snooze offers no Try again', async () => {
      move(null, { status: 409, message: 'This job has moved since you opened it.' });
      await open(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('button', { name: 'Snooze for 1 day' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      expect((vi.mocked(toast.error).mock.calls[0][1] as { action?: unknown }).action).toBeUndefined();
    });

    describe('Specify a date', () => {
      const specify = async () => { openMenu(); fireEvent.click(await screen.findByRole('menuitem', { name: 'Specify a date…' })); return screen.findByRole('dialog', { name: /^Snooze .* until$/ }); };
      const set = (dlg: HTMLElement, date: string, time: string) => { fireEvent.change(within(dlg).getByLabelText('Date'), { target: { value: date } }); fireEvent.change(within(dlg).getByLabelText('Time'), { target: { value: time } }); };
      const snoozeBtn = (dlg: HTMLElement) => within(dlg).getByRole('button', { name: 'Snooze' });
      const disabled = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true'; // the shared Button marks disabled with aria-disabled

      it('defaults to tomorrow 9:00 AM with the wake line; Snooze sends that time and does not change the main part', async () => {
        move(3);
        await open(detail(1, { status: 'applied' }));
        const dlg = await specify();
        expect((within(dlg).getByLabelText('Date') as HTMLInputElement).value).toBe('2026-12-18');
        expect((within(dlg).getByLabelText('Time') as HTMLInputElement).value).toBe('09:00');
        expect(within(dlg).getByText('Wakes Fri, Dec 18, 9:00 AM (in 23 h)')).toBeTruthy();
        fireEvent.click(snoozeBtn(dlg));
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: new Date(2026, 11, 18, 9, 0).toISOString(), from: 'applied' }]));
        await waitFor(() => expect(toasts()[0][0]).toBe('Snoozed Co1 until Fri, Dec 18, 9:00 AM.'));
        expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull();
        expect(localStorage.getItem('jh.snoozeLast')).toBeNull();
      });

      it('days away read "in n d"', async () => {
        await open(detail(1, { status: 'applied' }));
        const dlg = await specify();
        set(dlg, '2026-12-27', '10:00');
        expect(within(dlg).getByText('Wakes Sun, Dec 27, 10:00 AM (in 10 d)')).toBeTruthy();
      });

      it('a time not after now, an empty field and a time over a year out show their error and disable Snooze; the edges enable it', async () => {
        await open(detail(1, { status: 'applied' }));
        const dlg = await specify();
        for (const [date, time, msg] of [['2026-12-17', '10:00', 'Pick a time after now.'], ['2026-12-16', '09:00', 'Pick a time after now.'], ['2027-12-19', '10:01', 'Pick a time within a year.'], ['', '09:00', 'Not a valid time.'], ['2026-12-18', '', 'Not a valid time.']] as const) {
          set(dlg, date, time);
          expect(within(dlg).getByRole('alert').textContent, `${date} ${time}`).toBe(msg);
          expect(disabled(snoozeBtn(dlg)), `${date} ${time}`).toBe(true);
        }
        for (const [date, time] of [['2026-12-17', '10:01'], ['2027-12-18', '10:00']] as const) { // one minute from now; exactly 366 days
          set(dlg, date, time);
          expect(within(dlg).queryByRole('alert'), `${date} ${time}`).toBeNull();
          expect(disabled(snoozeBtn(dlg)), `${date} ${time}`).toBe(false);
        }
      });

      it('Enter in the date or time field snoozes a valid time and does nothing for a past or too-far one', async () => {
        move(3);
        await open(detail(1, { status: 'applied' }));
        const dlg = await specify();
        for (const [date, time] of [['2026-12-17', '09:00'], ['2027-12-19', '10:01'], ['', '09:00']] as const) {
          set(dlg, date, time);
          fireEvent.submit(within(dlg).getByLabelText('Time').closest('form')!);
        }
        await Promise.resolve();
        expect(patches()).toEqual([]);
        set(dlg, '2026-12-20', '08:30');
        fireEvent.submit(within(dlg).getByLabelText('Date').closest('form')!);
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: new Date(2026, 11, 20, 8, 30).toISOString(), from: 'applied' }]));
      });

      it('the main part is an icon with no visible text; its title and name say for how long', async () => {
        await open(detail(1, { status: 'applied' }));
        const main = screen.getByRole('button', { name: 'Snooze for 1 day' });
        expect(main.textContent).toBe('');
        expect(main.querySelector('svg')).toBeTruthy();
        expect(main.getAttribute('title')).toBe('Snooze · 1 day');
      });

      it('Cancel sends nothing', async () => {
        await open(detail(1, { status: 'applied' }));
        const dlg = await specify();
        fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        expect(calls).toEqual([]);
      });

      it('a refused Specify toasts with Try again, which reopens the dialog and sends nothing', async () => {
        move(null, { status: 400, message: 'Pick a time after now.' });
        await open(detail(1, { status: 'applied' }));
        fireEvent.click(snoozeBtn(await specify()));
        await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull();
        calls.length = 0;
        act(() => (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick());
        expect(await screen.findByRole('dialog', { name: /^Snooze .* until$/ })).toBeTruthy();
        expect(calls).toEqual([]);
      });

      it('Try again after a refused Specify reopens it at the date and time that was picked, not tomorrow 9:00', async () => {
        move(null, { status: 400, message: 'Network down.' });
        await open(detail(1, { status: 'applied' }));
        const dlg = await specify();
        set(dlg, '2026-12-25', '15:30');
        fireEvent.click(snoozeBtn(dlg));
        await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
        act(() => (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick());
        const again = await screen.findByRole('dialog', { name: /^Snooze .* until$/ });
        expect([(within(again).getByLabelText('Date') as HTMLInputElement).value, (within(again).getByLabelText('Time') as HTMLInputElement).value]).toEqual(['2026-12-25', '15:30']);
      });
    });

    it('on a phone the menu is a bottom sheet with the same choices', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      move(5);
      await open(detail(1, { status: 'applied' }));
      fireEvent.click(chevron());
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      expect(sheet.getAttribute('data-side')).toBe('bottom');
      expect(screen.queryByRole('menu')).toBeNull();
      expect(within(sheet).getAllByRole('button').map((b) => b.textContent)).toEqual(['1 hourThu 11:00 AM', '3 hoursThu 1:00 PM', '1 dayFri 10:00 AM', '3 daysSun 10:00 AM', '1 weekThu, Dec 24 10:00 AM', 'Specify a date…', 'Until I bring it back']);
      fireEvent.click(within(sheet).getByRole('button', { name: /^1 day/ }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(24 * H), from: 'applied' }]));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Snooze Co1 for' })).toBeNull());
    });

    it('no wake date: the phone sheet ends with Until I bring it back, and picking it sends snoozeForever', async () => {
      move(41); undo();
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      await open(detail(1, { status: 'applied' }));
      fireEvent.click(chevron());
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      const buttons = within(sheet).getAllByRole('button');
      expect(buttons.at(-1)!.textContent).toBe('Until I bring it back');
      fireEvent.click(buttons.at(-1)!);
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeForever: true, from: 'applied' }]));
    });

    it('on a phone the triggers announce the sheet and get focus back when it closes', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      await open(detail(1, { status: 'applied' }));
      const btn = chevron(); // the page behind an open sheet is hidden from queries: keep the element
      expect([btn.getAttribute('aria-haspopup'), btn.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
      fireEvent.click(btn);
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      expect(btn.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Snooze Co1 for' })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(btn));
      expect(btn.getAttribute('aria-expanded')).toBe('false');
    });

    it('on a phone Change… on a snoozed job announces the sheet and gets focus back', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      await open(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: new Date(2026, 11, 19, 15, 30).toISOString() }));
      const change = screen.getByRole('button', { name: 'Change…' });
      expect([change.getAttribute('aria-haspopup'), change.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
      fireEvent.click(change);
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      expect(change.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(document.activeElement).toBe(change));
    });

    it('the status select, the main part, the chevron, Open post, the ⋯ trigger, the fold toggle and Close share a size and grow to 40 px on a phone', async () => {
      await open(detail(1, { status: 'applied', url: 'https://x.test/1' }));
      // Open post is an asChild anchor: it carries the Button's classes, so it is measured like the rest of the toolbar.
      // The fold toggle reads 'Collapse all' while only history is folded: no duplicate company jobs and no saved fold here.
      const parts = [screen.getByRole('combobox', { name: 'Status' }), screen.getByRole('button', { name: 'Snooze for 1 day' }), chevron(), screen.getByRole('link', { name: 'Open post' }), screen.getByRole('button', { name: 'More actions' }), screen.getByRole('button', { name: 'Collapse all' }), screen.getByRole('button', { name: 'Close' })];
      // Mapped to names, so a red run says which part lost its phone height.
      expect(parts.filter((p) => !p.className.split(/\s+/).includes('max-sm:min-h-10')).map((p) => p.getAttribute('aria-label') ?? p.textContent)).toEqual([]);
      expect(parts.map((p) => /(^| )(h-7|size-7)( |$)|data-\[size=sm\]:h-7/.test(p.className))).toEqual([true, true, true, true, true, true, true]);
    });

    describe('focus stays in the panel', () => {
      // The detail follows the PATCH, as the real server's does: the panel swaps the split button for the strip (and back) while focus is on the button just used.
      const live = async (start: JobDetail) => {
        let cur = start;
        built.push(cur);
        server.use(
          http.get('*/api/jobs/:id', () => HttpResponse.json(cur)),
          http.patch('*/api/jobs/:id/status', async ({ request }) => {
            const b = await request.json() as { status: JobDetail['status']; snoozeUntil?: string };
            cur = { ...cur, status: b.status, snoozeUntil: b.snoozeUntil ?? null, snoozedFrom: b.status === 'snoozed' ? cur.status : null };
            return HttpResponse.json({ ...cur, eventId: 7 });
          }),
        );
        renderWithClient(<DetailSheet id={start.id} onClose={vi.fn()} />);
        await screen.findByRole('button', { name: 'Close' });
      };
      const focused = (name: string) => waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name })));
      const dialog = () => screen.findByRole('dialog', { name: /^Snooze .* until$/ });
      const viaSpecify = async (opener: () => HTMLElement) => { openMenu(opener()); fireEvent.click(await screen.findByRole('menuitem', { name: 'Specify a date…' })); return dialog(); };

      it('a snooze from the main part, the menu or Specify lands on Change…', async () => {
        await live(detail(1, { status: 'applied' }));
        fireEvent.click(screen.getByRole('button', { name: 'Snooze for 1 day' }));
        await focused('Change…');
        cleanup(); await live(detail(1, { status: 'applied' }));
        openMenu();
        fireEvent.click(await screen.findByRole('menuitem', { name: /^1 hour/ }));
        await focused('Change…');
        cleanup(); await live(detail(1, { status: 'applied' }));
        fireEvent.click(within(await viaSpecify(chevron)).getByRole('button', { name: 'Snooze' }));
        await focused('Change…');
      });

      it('Cancel and Escape on Specify go back to the button that opened it', async () => {
        await live(detail(1, { status: 'applied' }));
        fireEvent.click(within(await viaSpecify(chevron)).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        await focused('Choose snooze time');
        fireEvent.keyDown(await viaSpecify(chevron), { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        await focused('Choose snooze time');
        cleanup();
        await live(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: at(5 * H) }));
        fireEvent.click(within(await viaSpecify(() => screen.getByRole('button', { name: 'Change…' }))).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        await focused('Change…');
      });

      it('Wake now lands on the Snooze button of the job it returned to', async () => {
        await live(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: at(5 * H) }));
        fireEvent.click(screen.getByRole('button', { name: 'Wake now' }));
        await focused('Snooze for 1 day');
      });

      it('a refused snooze moves nothing and focus is not pulled anywhere', async () => {
        await live(detail(1, { status: 'applied' }));
        move(null, { status: 500, message: 'busy' });
        const main = screen.getByRole('button', { name: 'Snooze for 1 day' });
        main.focus();
        fireEvent.click(main);
        await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalled());
        expect(document.activeElement).toBe(main);
      });
    });

    describe('a snoozed job', () => {
      const snoozed = (o: Partial<JobDetail> = {}) => detail(1, { status: 'snoozed', snoozedFrom: 'screening', snoozeUntil: new Date(2026, 11, 19, 15, 30).toISOString(), ...o });

      it('shows the strip with when it wakes; its status menu keeps the way back', async () => {
        await open(snoozed());
        expect(screen.getByText('Snoozed until Sat, Dec 19, 3:30 PM')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Change…' })).toBeTruthy();
        fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
        expect(screen.getByText('Back to where it was')).toBeTruthy();
      });

      it('Wake now sends from snoozed, back to where it was, and toasts "Moved … back to …" with Undo', async () => {
        move(12);
        await open(snoozed());
        fireEvent.click(screen.getByRole('button', { name: 'Wake now' }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'screening', from: 'snoozed' }]));
        await waitFor(() => expect([toasts()[0][0], toasts()[0][1].action?.label]).toEqual(['Moved Co1 back to Screening.', 'Undo']));
      });

      it('Wake now with no snoozedFrom goes to To decide', async () => {
        move(12);
        await open(snoozed({ snoozedFrom: null }));
        fireEvent.click(screen.getByRole('button', { name: 'Wake now' }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'ingested', from: 'snoozed' }]));
      });

      it('Change… sends from snoozed with the new time; the answer wrote no event, so the toast has no Undo', async () => {
        move(null);
        await open(snoozed());
        openMenu(screen.getByRole('button', { name: 'Change…' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: /^1 day/ }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(24 * H), from: 'snoozed' }]));
        await waitFor(() => expect([toasts()[0][0], toasts()[0][1].action]).toEqual(['Snoozed Co1 until Fri, Dec 18, 10:00 AM.', undefined]));
      });

      it('no wake date: Change… to Until I bring it back sends snoozeForever from snoozed, with no Undo', async () => {
        move(null);
        await open(snoozed());
        openMenu(screen.getByRole('button', { name: 'Change…' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Until I bring it back' }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeForever: true, from: 'snoozed' }]));
        await waitFor(() => expect([toasts()[0][0], toasts()[0][1].action]).toEqual(['Snoozed Co1, no wake date.', undefined]));
      });

      it('no wake date: a snoozed job with no wake time shows the strip reading "Snoozed, no wake date"', async () => {
        await open(snoozed({ snoozeUntil: null }));
        expect(screen.getByRole('button', { name: 'Wake now' }).parentElement!.textContent).toBe('Snoozed, no wake dateWake nowChange…');
      });
    });
  });

  // The row and the ⋯ menu, in every job state: the row's controls in order, the menu's items in order once it is open, the item whose
  // condition fails left out of that open menu (a closed menu renders nothing, so absence proves nothing), and the menu never empty.
  describe('the row and the ⋯ menu', () => {
    // The row's controls left to right, each by its accessible name: its direct children in order (the ⋯ trigger carries no visible text).
    const rowNames = () => [...(screen.getByRole('button', { name: 'Collapse all' }).parentElement as HTMLElement).children]
      .map((c) => (c as HTMLElement).getAttribute('aria-label') ?? (c as HTMLElement).textContent!.trim());
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    const queued = { step: 3 as const, label: 'Researching company', waiting: 'Waiting its turn' };
    // `sep` is the divider's count: the three above it are all gone in a stopped copy, so there the line would be empty.
    const states: { name: string; d: JobDetail; row: string[]; menu: string[]; gone: string[]; sep: number; aria?: Record<string, string | null> }[] = [
      { name: 'a normal job with a link', d: detail(1), row: ['💬 Chat', 'Open post', 'More actions', 'Collapse all'], menu: ['Re-read the post', 'Re-run research', 'Re-score', 'Archive'], gone: [], sep: 1 },
      // A stopped copy is carried on only from its note: the three would skip that decision, so the menu holds Archive alone.
      { name: 'a stopped copy', d: detail(2, { status: 'initialized', duplicateOf: other }), row: ['💬 Chat', 'Open post', 'More actions', 'Collapse all'], menu: ['Archive'], gone: ['Re-read the post', 'Re-run research', 'Research now', 'Re-score'], sep: 0 },
      // Its Why's Score it is the one way to score it: a Re-score here would send a second request.
      { name: 'a hand job with no AI score', d: detail(1, { byHand: true, score: null, scoreDetail: null, url: 'https://x.test/j' }), row: ['💬 Chat', 'Open post', 'More actions', 'Collapse all'], menu: ['Re-read the post', 'Re-run research', 'Archive'], gone: ['Re-score'], sep: 1 },
      // Nothing to read again, and no Open post in the row. Re-score's condition is url-independent, so it stays.
      { name: 'a job with no link', d: detail(1, { url: '' }), row: ['💬 Chat', 'More actions', 'Collapse all'], menu: ['Re-run research', 'Re-score', 'Archive'], gone: ['Re-read the post'], sep: 1 },
      // Both of those gone at once: Research is the only one left above the divider, so the line still draws. This is the state the
      // divider's own conditions and a narrower proxy part company in — the divider counts the three, not the link.
      { name: 'a job with no link and no AI score', d: detail(1, { url: '', byHand: true, score: null, scoreDetail: null }), row: ['💬 Chat', 'More actions', 'Collapse all'], menu: ['Re-run research', 'Archive'], gone: ['Re-read the post', 'Re-score'], sep: 1 },
      // The running window: `progress` is set and nothing is pending, so the two that follow a run are disabled and Re-score
      // (which disables on `run.isPending` alone) stays. The other window — `run.isPending`, the run's POST still in flight —
      // is the test further down that holds the POST and greys all three.
      { name: 'a run running', d: detail(1, { status: 'ingested', progress: queued }), row: ['💬 Chat', 'Open post', 'More actions', 'Collapse all'], menu: ['Re-read the post', 'Re-run research', 'Re-score', 'Archive'], gone: [], sep: 1, aria: { 'Re-read the post': 'true', 'Re-run research': 'true', 'Re-score': null } },
      // The job's open apply run stays in the row, ahead of Chat.
      { name: 'an apply run open', d: detail(1, { status: 'ingested', applying: { runId: 9, state: 'stopped' } }), row: ['Open run', '💬 Chat', 'Open post', 'More actions', 'Collapse all'], menu: ['Re-read the post', 'Re-run research', 'Re-score', 'Archive'], gone: [], sep: 1 },
    ];
    it.each(states)('$name: the row and the menu keep their order, the failed condition left out', async (s) => {
      await open(s.d);
      expect(rowNames()).toEqual(s.row);
      const m = await openActions();
      expect(within(m).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(s.menu); // the open menu's own list, so the menu is not empty
      expect(within(m).queryAllByRole('separator')).toHaveLength(s.sep);
      // Archive is last and set apart: the divider is the element directly before it.
      if (s.sep) expect(within(m).getByRole('menuitem', { name: 'Archive' }).previousElementSibling?.getAttribute('role')).toBe('separator');
      for (const g of s.gone) expect(within(m).queryByRole('menuitem', { name: g })).toBeNull();
      for (const [n, v] of Object.entries(s.aria ?? {})) expect(within(m).getByRole('menuitem', { name: n }).getAttribute('aria-disabled')).toBe(v);
    });

    // The divider renders only when at least one of the three is present, so a stopped copy's menu holds Archive alone
    // and draws no empty line above it. The table row above counts the same two things; this is the pin a reader looks for when the
    // divider's condition changes.
    it('a stopped copy holds Archive alone, with no divider above it', async () => {
      await open(detail(2, { status: 'initialized', duplicateOf: other }));
      const m = await openActions();
      expect(within(m).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Archive']);
      expect(within(m).queryAllByRole('separator')).toHaveLength(0);
    });

    // The trigger announces the menu it opens and whether it is open, and the menu is aligned to the trigger's end.
    it('the ⋯ trigger announces the menu, and the menu is aligned to its end', async () => {
      await open(detail(1));
      const trigger = screen.getByRole('button', { name: 'More actions' });
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      const m = await screen.findByRole('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(m.getAttribute('data-align')).toBe('end'); // the repo has no jest-dom, so the attribute is read, not matched
    });

    it('Escape from the open menu closes it, keeps the sheet open and returns focus to the ⋯', async () => {
      await open(detail(1));
      const trigger = screen.getByRole('button', { name: 'More actions' });
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    });

    // Archive from the menu: the menu closes, the patch runs, and the panel hands focus to where the page behind it rests — the section's
    // heading, which apps/web-e2e/src/focus.spec.ts already checks for the in-sheet button this replaces. Not <body>.
    it('Archive from the menu closes the menu, patches and leaves focus on the page behind it', async () => {
      serve(detail(1));
      // The card that opened the panel leaves the list with it, so the panel hands focus to the section's resting heading.
      const Host = () => {
        const [id, setId] = useState<number | null>(null);
        const [listed, setListed] = useState(true);
        return (<div role="tabpanel" data-state="active">
          <h2 tabIndex={-1} data-focus-home>To decide</h2>
          {listed && <article data-job-id="1" tabIndex={0} onClick={() => setId(1)}>card</article>}
          <DetailSheet id={id} onClose={() => { setId(null); setListed(false); }} />
        </div>);
      };
      renderWithClient(<Host />);
      const card = screen.getByRole('article');
      card.focus(); // what the panel hands focus back from: the card that opened it
      fireEvent.click(card);
      await screen.findByRole('button', { name: 'Close' });
      fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/jobs/1', body: { archived: true } }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'To decide' })));
    });
  });

  it('actions: research and score from the menu post runs; Open post links the url; Archive patches then closes', async () => {
    const onClose = await open(detail(1));
    const post = screen.getByRole('link', { name: 'Open post' });
    expect(post.getAttribute('href')).toBe('https://x.test/1');
    expect(post.getAttribute('target')).toBe('_blank');
    expect(post.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Re-run research' }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Re-score' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ kind: 'research', intent: 'refresh' }, { kind: 'score' }]));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/jobs/1', body: { archived: true } });
  });

  // The toast outlives the panel: Undo runs after the sheet has closed and its body unmounted.
  const archiveUndo = async (d: JobDetail, text: string, then?: () => void) => {
    serve(d);
    // The job's card (on the page under the panel) and something else the user may move focus to.
    const Host = () => { const [id, setId] = useState<number | null>(d.id); return <><article data-job-id={d.id} tabIndex={0}>card</article><button>elsewhere</button><DetailSheet id={id} onClose={() => setId(null)} /></>; };
    renderWithClient(<Host />);
    await screen.findByRole('button', { name: 'Close' }); // the head, in every panel shape; below it nothing exists while the job loads
    // Archive sits in the row's ⋯ menu. A failed read's panel has no row at all, and FailedSource carries its own Archive button.
    const archive = screen.queryByRole('button', { name: 'More actions' })
      ? within(await openActions()).getByRole('menuitem', { name: 'Archive' })
      : screen.getByRole('button', { name: 'Archive' });
    fireEvent.click(archive);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull());
    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1);
    const [msg, opts] = vi.mocked(toast).mock.calls[0];
    expect(msg).toBe(text);
    const action = opts?.action as { label: string; onClick: () => void };
    expect(action.label).toBe('Undo');
    (document.activeElement as HTMLElement | null)?.blur(); // the toast's Undo button goes with the toast, leaving focus on body
    act(() => { action.onClick(); });
    then?.();
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: `/api/jobs/${d.id}`, body: { archived: false } }));
    await settle(50); // the Undo's focus lands in this test, not in the next one's open panel
  };

  it('Archive Undo focuses the job\'s card once it is back', async () => {
    await archiveUndo(detail(1), 'Archived Co1 · Engineer.');
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('article[data-job-id="1"]')));
  });

  it('Archive Undo leaves alone a focus the user moved elsewhere meanwhile', async () => {
    await archiveUndo(detail(1), 'Archived Co1 · Engineer.', () => screen.getByRole('button', { name: 'elsewhere' }).focus());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'elsewhere' }));
  });

  it('Archive toasts "Archived <company · title>." with an Undo that restores the job', () => archiveUndo(detail(1), 'Archived Co1 · Engineer.'));

  it('a job with no client found is named by its post in the Archive toast', () =>
    archiveUndo(detail(1, { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }), 'Archived the Ladders → Dice post · Engineer.'));

  it('a failed read\'s Archive toasts with Undo too', () =>
    archiveUndo(detail(2, { status: 'initialized', score: null, title: null, parse: null, companyResearch: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'gone' } }), 'Archived Co2.'));

  it('a failed Archive toasts nothing but the error', async () => {
    server.use(http.patch('*/api/jobs/:id', () => new HttpResponse('{"message":"boom"}', { status: 500 })));
    await open(detail(1));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(toast)).not.toHaveBeenCalled();
  });

  it('Why: a list with nothing in it shows no heading', async () => {
    await open(detail(1, { scoreDetail: { score: 7, rationale: 'r', strengths: ['TS'], gaps: [], dealbreakersHit: [] } }));
    expect(screen.getByText('Strengths')).toBeTruthy();
    expect(screen.queryByText('Gaps')).toBeNull();
  });

  it('Job description: "Benefits listed" sits a line apart from the description', async () => {
    await open(detail(1, { parse: { ...parse, benefits: ['Health', 'Pension'] } }));
    const p = screen.getByText('Benefits listed:').parentElement as HTMLElement;
    expect(p.textContent).toBe('Benefits listed: Health, Pension');
    expect(p.className).toMatch(/\bmt-2\b/);
  });

  it('Job description shows the salary as posted; the header shows the short one', async () => {
    const posted = '$187,500–$364,000 USD (Level 4); $232,500–$442,000 USD (Level 5)';
    await open(detail(1, { salary: posted, salaryShort: '$188K - $364K/yr + more' }));
    const dd = screen.getByText('Salary as posted').nextElementSibling as HTMLElement;
    expect(dd.textContent).toBe(posted);
    expect(dd.className).toMatch(/\bbreak-words\b/);
    expect(screen.getByText('$188K - $364K/yr + more')).toBeTruthy();
  });

  it('Job description: a job with no posted salary says Not listed', async () => {
    await open(detail(1, { salary: null, salaryShort: null }));
    expect((screen.getByText('Salary as posted').nextElementSibling as HTMLElement).textContent).toBe(copy.notListed);
  });

  it('Job description: no technologies and an empty description say Not listed, not a blank', async () => {
    await open(detail(1, { parse: { ...parse, technologies: [], description: '' } }));
    expect(screen.getByText('Technologies').nextElementSibling!.textContent).toBe(copy.notListed);
    expect(screen.getByText('Salary as posted').parentElement!.nextElementSibling!.textContent).toBe(copy.notListed);
  });

  it('Job description: listed technologies and a written description show as they are', async () => {
    await open(detail(1, { parse: { ...parse, technologies: ['React'], description: 'Build things.' } }));
    expect(screen.getByText('Technologies').nextElementSibling!.textContent).toBe('React');
    expect(screen.getByText('Build things.')).toBeTruthy();
    expect(screen.queryByText(copy.notListed, { selector: 'p' })).toBeNull();
  });

  it('Job description: a stored parse with no technologies or description still renders', async () => {
    const { technologies: _t, description: _d, ...bare } = parse as Record<string, unknown>;
    await open(detail(1, { parse: bare as unknown as typeof parse }));
    expect(screen.getByText('Technologies').nextElementSibling!.textContent).toBe(copy.notListed);
    expect(screen.getByText('Salary as posted').parentElement!.nextElementSibling!.textContent).toBe(copy.notListed);
  });

  it('Job description: a job not read yet leaves Salary as posted empty, not Not listed', async () => {
    await open(detail(1, { parse: null, salary: null, salaryShort: null }));
    expect(screen.getByText('Not read yet.')).toBeTruthy();
    expect((screen.getByText('Salary as posted').nextElementSibling as HTMLElement).textContent).toBe('');
  });

  it('a skipped research: the note shows and "Research now" (not "Re-run research") runs research', async () => {
    await open(detail(1, { companyResearch: null, researchSkipped: { reason: 'Sales role.' } }));
    expect(screen.getByText('Quick check: Sales role. Research skipped.')).toBeTruthy();
    const m = await openActions(); // open first: a closed menu renders nothing, so the absence below would prove nothing
    expect(within(m).queryByRole('menuitem', { name: 'Re-run research' })).toBeNull();
    fireEvent.click(within(m).getByRole('menuitem', { name: 'Research now' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'research' } }]));
  });

  it('a researched job has no quick-check note and keeps "Re-run research"', async () => {
    await open(detail(1));
    expect(screen.queryByText(/Quick check/)).toBeNull();
    const m = await openActions();
    expect(within(m).queryByRole('menuitem', { name: 'Research now' })).toBeNull();
    expect(within(m).getByRole('menuitem', { name: 'Re-run research' })).toBeTruthy();
  });

  it('Re-read the post runs read again, keeping any pasted text (the server reads that text, else the link)', async () => {
    await open(detail(1, { status: 'applied' }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Re-read the post' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'read' } }]));
  });

  it('a failed re-read past Inbox offers the PDF or text fallback above the sections, with Retry the link and no second Archive', async () => {
    server.use(http.post('*/api/jobs/:id/source', rec('POST')));
    await open(detail(3, { status: 'screening', error: { run: 'read', kind: 'needs_login', message: 'The page needs a login.' } }));
    expect(screen.getAllByTestId('section-title')).toHaveLength(7);
    // The button half of "no second Archive": the row's own is the menuitem counted at the end, so the inline fallback must not add one of
    // its own beside it. Checked before the menu opens, because the sheet is aria-hidden once it does.
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'Senior dev at X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/3/source', body: { text: 'Senior dev at X' } }]));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the link' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'POST', url: '/api/jobs/3/run', body: { kind: 'read', fromLink: true } }));
    // The menuitem half, last because the sheet is aria-hidden while a menu is open and the fallback's buttons above cannot be queried
    // then. Counting menuitems, so a menu that dropped Archive reads 0 rather than a missing button.
    await openActions();
    expect(screen.getAllByRole('menuitem', { name: 'Archive' })).toHaveLength(1);
  });

  it.each([
    ['queued', { step: 3 as const, label: 'Researching company', waiting: 'Waiting its turn' }],
    ['running', { step: 4 as const, label: 'Scoring' }],
  ])('Re-read the post is disabled while a pipeline run is %s, and pressing it sends nothing', async (_, progress) => {
    await open(detail(1, { status: 'ingested', progress }));
    const item = within(await openActions()).getByRole('menuitem', { name: 'Re-read the post' });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    // A menuitem has no `disabled` attribute to stop a press the way the row's button did, so Radix's own guard is what is checked here.
    fireEvent.click(item);
    await settle(50);
    expect(calls).toEqual([]);
  });

  // The queued window, which the two arms above do not reach: `progress` is still unset, so what greys the three is
  // `run.isPending` alone. The held POST is recorded on the way in, so a press that gets through is counted rather than lost to a
  // request that never answers — an unrecorded handler would let a fired action pass for a guarded one.
  it('a run queued: all three are disabled while the POST is in flight, and pressing any of them sends nothing', async () => {
    server.use(http.post('*/api/jobs/:id/run', rec('POST', () => new Promise<never>(() => undefined)))); // never answers: the run stays queued
    await open(detail(1, { status: 'ingested' }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Re-score' })); // queues the run; the menu closes on select
    const m = await openActions();
    const three = ['Re-read the post', 'Re-run research', 'Re-score'];
    for (const n of three) expect(within(m).getByRole('menuitem', { name: n }).getAttribute('aria-disabled')).toBe('true');
    // A menuitem carries no `disabled` attribute, so each press goes to Radix's own guard: reverting any of the three to `onClick`
    // fires its action instead, and the count below catches it.
    for (const n of three) fireEvent.click(within(m).getByRole('menuitem', { name: n }));
    await settle(50);
    expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]); // only the press that queued the run
  });

  it('Re-read the post is enabled when nothing runs, even after a failed re-run', async () => {
    await open(detail(1, { status: 'ingested', error: { run: 'research', kind: 'ai_quota', message: 'x' } }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Re-read the post' }).getAttribute('aria-disabled')).toBe(null);
  });

  it('a failed Archive keeps the sheet open', async () => {
    server.use(http.patch('*/api/jobs/:id', () => new HttpResponse('{"message":"boom"}', { status: 500 })));
    const onClose = await open(detail(1));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled()); // the refusal landed: without it the assertion below could pass before the patch answered
    expect(onClose).not.toHaveBeenCalled(); // and so the sheet is still open
  });

  it('stale banner appears only when stale and Re-score posts a score run', async () => {
    await open(detail(1));
    expect(screen.queryByText(/older version of your profile/)).toBeNull();
  });

  it('the stale x clears the banner before the request answers', async () => {
    server.use(http.post('*/api/jobs/stale-ok', () => new Promise<never>(() => undefined))); // never answers: only the optimistic write can clear it
    await open(detail(1, { stale: true }));
    expect(screen.getByText(copy.staleProfile)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy.staleOk.aria }));
    await waitFor(() => expect(screen.queryByText(copy.staleProfile)).toBeNull());
  });

  it('stale banner text and its Re-score button', async () => {
    await open(detail(1, { stale: true }));
    const banner = screen.getByText(/This score used an older version of your profile/).parentElement as HTMLElement;
    fireEvent.click(within(banner).getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('the Why heading shows the score the job shows, with a "yours" badge beside it only when the score is all yours', async () => {
    await open(detail(1, { score: 5.2, ratedByYou: 2, scoreDetail: { score: 5, rationale: 'Ok.', strengths: [], gaps: [], dealbreakersHit: [] } }));
    const title = screen.getAllByTestId('section-title')[1];
    expect(title.textContent).toBe('Why 5.2');
    expect(within(title.parentElement as HTMLElement).queryByText('yours')).toBeNull();
    expect(screen.getAllByTestId('score')[0].textContent).toBe('5.2'); // some rated: the tile carries no word
    cleanup();
    await open(detail(1, { score: 4.8, ratedByYou: 5, scoreYours: true }));
    const yours = screen.getAllByTestId('section-title')[1];
    expect(yours.textContent).toBe('Why 4.8');
    expect(within(yours.parentElement as HTMLElement).getByText('yours')).toBeTruthy();
    expect(screen.getAllByTestId('score')[0].textContent).toBe('4.8'); // five of six: the tile's word needs all six; the heading badge reads its own rule (the score is all yours)
    expect(screen.getByRole('button', { name: /^Why 4\.8 yours/ })).toBeTruthy();
    expect(screen.getByText('strengths and gaps')).toBeTruthy();
  });

  it('a never-scored job: the Score section says so, no banner, no "Why no score yet"; the toolbar Re-score posts a score run', async () => {
    await open(detail(1, { score: null, scoreDetail: null, unscored: true }));
    expect(screen.getByText('Score', { selector: '[data-testid="section-title"]' })).toBeTruthy();
    expect(screen.getByText('No score yet. Re-score from the ⋯ menu to get one.')).toBeTruthy();
    expect(screen.queryByText('Not scored yet.')).toBeNull();
    expect(screen.queryByText(/older version of your profile/)).toBeNull();
    expect(screen.queryByText(/Why no score yet/)).toBeNull();
    expect(screen.queryByText(/Add your resume and preferences/)).toBeNull();
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Re-score' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('no score and no profile keeps "Why no score yet" and its set-up text, with no banner', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true }));
    expect(screen.getByText(/Why no score yet/)).toBeTruthy();
    expect(screen.getByText(/Add your resume and preferences/)).toBeTruthy();
    expect(screen.queryByText('Not scored yet.')).toBeNull();
  });

  it('no score, a profile exists and the job is not unscored (failed score run): nothing about the profile', async () => {
    await open(detail(1, { score: null, scoreDetail: null, unscored: false, noProfile: false }));
    expect(screen.queryByText(/Add your resume and preferences/)).toBeNull();
    expect(screen.queryByText(/Why no score yet/)).toBeNull();
  });

  it('header tile: no score with an empty profile says "No profile yet"', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true }));
    expect(screen.getByTestId('score').getAttribute('title')).toBe('No profile yet');
  });

  it('header tile keeps the score when a re-run past Ingested failed', async () => {
    await open(detail(1, { status: 'applied', error: { run: 'research', kind: 'ai_quota', message: 'x' } }));
    expect(screen.getByTestId('score').textContent).toContain('7.0');
  });

  it('header tile: an Initialized job whose read failed shows the failed tile', async () => {
    await open(detail(1, { status: 'initialized', score: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'gone' } }));
    expect(screen.getByTestId('score').textContent).toBe('!');
  });

  it('a failed re-read past Ingested keeps the job view, not the PDF or text form', async () => {
    await open(detail(1, { status: 'applied', error: { run: 'read', kind: 'removed', message: 'gone' } }));
    expect(screen.queryByText("Couldn't read this job post")).toBeNull();
    expect(screen.getAllByTestId('section-title').length).toBeGreaterThan(0);
  });

  it('Why lists strengths, gaps and the capped-score line only when a dealbreaker was hit', async () => {
    await open(detail(1));
    expect(screen.getByText('TS')).toBeTruthy();
    expect(screen.getByText('Go', { selector: 'li' })).toBeTruthy();
    expect(screen.queryByText(/Dealbreaker hit/)).toBeNull();
  });

  it('Why shows the six sub-scores as labelled bars with the number, banded like the score tile', async () => {
    const breakdown = { skills: 8.5, level: 6.96, location: 10, pay: 3.9, bonus_equity: 8.4, culture: 4 };
    await open(detail(1, { scoreDetail: { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown } }));
    const rows = within(screen.getByRole('list', { name: 'Fit breakdown' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Skills8.5', 'Level7.0', 'Location10.0', 'Pay3.9', 'Bonus & equity8.4', 'Culture4.0']);
    // The bar is the control, so its own background is the fill: the band colour up to the value, nothing past it.
    const bar = (i: number) => rows[i].querySelector('[data-testid="bar"]') as HTMLElement;
    expect([0, 1, 2, 3, 4, 5].map((i) => bar(i).style.backgroundImage)).toEqual([
      'linear-gradient(to right, var(--hi) 85%, transparent 85%)',
      'linear-gradient(to right, var(--hi) 70%, transparent 70%)',
      'linear-gradient(to right, var(--hi) 100%, transparent 100%)',
      'linear-gradient(to right, var(--lo) 39%, transparent 39%)',
      'linear-gradient(to right, var(--hi) 84%, transparent 84%)',
      'linear-gradient(to right, var(--mid) 40%, transparent 40%)',
    ]);
  });

  it('Why on a run scored before the breakdown existed: six empty bars to rate', async () => {
    await open(detail(1));
    expect(screen.getByText('Strong match.')).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'Fit breakdown' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Skills–', 'Level–', 'Location–', 'Pay–', 'Bonus & equity–', 'Culture–']);
  });

  it('Why says which profile version the score used', async () => {
    await open(detail(1, { profileVersion: 4, scoredAt: '2026-11-19T10:00:00.000Z' }));
    expect(screen.getByText('Scored Nov 19 against profile v4.')).toBeTruthy();
  });

  it('Why omits the scored line when the version is unknown', async () => {
    await open(detail(1, { profileVersion: null, scoredAt: '2026-11-19T10:00:00.000Z' }));
    expect(screen.queryByText(/Scored/)).toBeNull();
  });

  it('dealbreaker hit adds the cap line', async () => {
    // The tile carries the capped 2 the API stores for this score output, not the 7 the shared fixture default carries.
    await open(detail(1, { score: 2, scoreDetail: { score: 2, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: ['on-call', 'crypto'] } }));
    // The capped number is the score the job shows, not the AI's: the AI's own average is capped too.
    expect(screen.getByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeTruthy();
  });

  it('fact badges (match and conflict only), labels, links and the summary', async () => {
    const facts = [...company().research!.facts.filter((f) => f.key !== 'benefits'), { key: 'news' as const, value: 'Quiet.', sources: [], vsPost: 'conflicting' as const }];
    await open(detail(1, { companyResearch: company({ research: { ...company().research!, facts } }) }));
    const ins = within(screen.getByText('Company insights', { selector: '[data-testid="section-title"]' }).closest('[data-slot="collapsible"]') as HTMLElement);
    fireEvent.click(ins.getByRole('button', { name: 'Expand all insights' }));
    fireEvent.click(ins.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/^Co1 · researched /)).toBeTruthy();
    expect(screen.getByText('matches post').className).toContain('bg-hi-soft');
    expect(screen.getByText('conflicts with post').className).toContain('bg-mid-soft');
    expect(screen.queryByText(/not in post/)).toBeNull();
    expect(screen.getByText('Employee sentiment')).toBeTruthy();
    const a = screen.getByRole('link', { name: 'linkedin.com' });
    expect(a.getAttribute('href')).toBe('https://linkedin.com/company/acme');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('a non-http source is not rendered as a link', async () => {
    await open(detail(1, { companyResearch: company({ research: { ...company().research!, facts: [{ key: 'news', value: 'v', sources: [BAD], vsPost: 'not_in_post' }] } }) }));
    fireEvent.click(within(screen.getByText('Company insights', { selector: '[data-testid="section-title"]' }).closest('[data-slot="collapsible"]') as HTMLElement).getByRole('button', { name: 'Expand all insights' }));
    expect(screen.queryByRole('link', { name: /script:/ })).toBeNull();
    expect(screen.getByText(BAD)).toBeTruthy();
  });

  it('timeline lists status events, naming each status by its label', async () => {
    await open(detail(1, { timeline: [
      { fromStatus: null, toStatus: 'initialized', outcome: null, note: null, at: '2026-11-19T10:00:00.000Z' },
      { fromStatus: 'initialized', toStatus: 'ingested', outcome: null, note: null, at: '2026-11-19T10:01:00.000Z' },
      { fromStatus: 'ingested', toStatus: 'applied', outcome: null, note: null, at: '2026-11-19T10:02:00.000Z' },
    ] }));
    expect(screen.getByText(/Link added/)).toBeTruthy();
    expect(screen.getByText(/Moved to Inbox/)).toBeTruthy();
    expect(screen.getByText(/Moved to Applied/)).toBeTruthy();
    expect(screen.queryByText(/Moved to Ingested/)).toBeNull();
  });

  it('notes save 600 ms after the last keystroke, once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open(detail(1, { notes: 'old' }));
      const box = screen.getByLabelText('Notes') as HTMLTextAreaElement;
      expect(box.value).toBe('old');
      fireEvent.change(box, { target: { value: 'a' } });
      await act(() => vi.advanceTimersByTimeAsync(400));
      fireEvent.change(box, { target: { value: 'ab' } });
      await act(() => vi.advanceTimersByTimeAsync(599));
      expect(calls).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(2));
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'ab' } }]));
    } finally { vi.useRealTimers(); }
  });

  it('collapsing Notes with an unsaved edit still saves it', async () => {
    await open(detail(1));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'draft' } }]), { timeout: 300 }); // well inside the 600 ms debounce
  });

  describe('rounds', () => {
    it('Add round posts kind, ISO-Z scheduledAt and people (blank rows dropped)', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Technical' } });
      fireEvent.change(screen.getByLabelText('Date and time'), { target: { value: '2026-11-24T13:00' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Priya Raman' } });
      fireEvent.change(screen.getByLabelText('Role 1'), { target: { value: 'EM' } });
      fireEvent.change(screen.getByLabelText('LinkedIn URL 1'), { target: { value: 'https://linkedin.com/in/priya' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
      fireEvent.change(screen.getByLabelText('Notes for round'), { target: { value: 'bring laptop' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls).toHaveLength(1));
      const { method, url, body } = calls[0] as { method: string; url: string; body: { scheduledAt: string } };
      expect([method, url]).toEqual(['POST', '/api/jobs/1/rounds']);
      expect(body).toEqual({ kind: 'Technical', scheduledAt: new Date('2026-11-24T13:00').toISOString(), people: [{ name: 'Priya Raman', role: 'EM', linkedinUrl: 'https://linkedin.com/in/priya' }], notes: 'bring laptop' });
      expect(body.scheduledAt).toMatch(/Z$/);
    });

    // Chrome's year segment takes up to six digits unless max caps it, so typing a date straight through ran into the year
    // and left the field empty (measured in real Chrome); a four-digit max year makes the year segment advance to the hour.
    it('the round date field caps the year at four digits so typed dates advance to the time', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      expect(screen.getByLabelText('Date and time').getAttribute('max')).toMatch(/^\d{4}-/);
    });

    it('a round date outside 2000-2100 fails the field check, so the form is not sent', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      const when = screen.getByLabelText('Date and time') as HTMLInputElement;
      expect([when.min, when.max]).toEqual(['2000-01-01T00:00', '2100-12-31T23:59']);
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Technical' } });
      fireEvent.change(when, { target: { value: '0002-11-24T13:00' } });
      expect(when.validity.rangeUnderflow).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      fireEvent.change(when, { target: { value: '2101-01-01T00:00' } });
      expect(when.validity.rangeOverflow).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      fireEvent.change(when, { target: { value: '2026-11-24T13:00' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls).toHaveLength(1)); // only the in-range save went out
    });

    it('Add person stops at the API cap of 10 people', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      const add = screen.getByRole('button', { name: 'Add person' }) as HTMLButtonElement;
      for (let i = 0; i < 9; i++) fireEvent.click(add);
      expect(screen.getAllByLabelText(/^Name \d+$/)).toHaveLength(10);
      expect(add.getAttribute('aria-disabled')).toBe('true');
    });

    it('without a date scheduledAt is null; without a kind it does not post', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect(calls).toEqual([]);
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Recruiter screen' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls[0]?.body).toEqual({ kind: 'Recruiter screen', scheduledAt: null, people: [], notes: '' }));
    });

    const withRound = () => detail(1, { rounds: [{ id: 7, n: 1, kind: 'Technical', scheduledAt: '2026-11-24T13:00:00.000Z', people: [{ name: 'Priya', role: 'EM', linkedinUrl: 'https://linkedin.com/in/p' }], notes: 'n', outcome: 'Pending' }] });

    const roundOut = JSON.stringify({ people: [{ name: 'Priya', summary: 'Ran Billing at Shopify', sources: ['https://x.test/p', BAD] }], likelyTopics: ['migrations'], tips: ['ask about on-call'] });
    const rr = (id: number, state: string, o: object = {}) => ({ id, kind: 'round', state, error: null, outputJson: null, createdAt: '2026-11-12T10:00:00.000Z', roundId: 7, ...o });

    it('round card shows the newest done run for THIS round: summary, links, topics, tips', async () => {
      serveRuns('round', [rr(1, 'done', { outputJson: JSON.stringify({ people: [{ name: 'Old', summary: 'old run', sources: [] }], likelyTopics: [], tips: [] }) }), rr(2, 'done', { outputJson: roundOut }), rr(3, 'done', { roundId: 8, outputJson: JSON.stringify({ people: [{ name: 'Other', summary: 'other round', sources: [] }], likelyTopics: [], tips: [] }) })]);
      await open(withRound());
      expect(await screen.findByText(/Researched Nov 12/)).toBeTruthy();
      expect(screen.getByText('Ran Billing at Shopify')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'x.test/p' }).getAttribute('href')).toBe('https://x.test/p');
      expect(screen.queryByRole('link', { name: /script:/ })).toBeNull();
      expect(screen.getByText(BAD)).toBeTruthy();
      expect(screen.getByText('migrations')).toBeTruthy();
      expect(screen.getByText('ask about on-call')).toBeTruthy();
      expect(screen.queryByText('old run')).toBeNull();
      expect(screen.queryByText('other round')).toBeNull();
    });

    it('a run for another round leaves this round\'s Research button enabled', async () => {
      serveRuns('round', [rr(1, 'running', { roundId: 8 })]);
      await open(withRound());
      await settle(50);
      expect(screen.queryByText('Researching…')).toBeNull();
      expect(screen.getByRole('button', { name: 'Research this round' }).getAttribute('aria-disabled')).toBe(null);
    });

    it.each(['queued', 'running'])('round card: a %s run for this round disables the button, which reads Researching…', async (state) => {
      serveRuns('round', [rr(2, state)]);
      await open(withRound());
      const b = (await screen.findByRole('button', { name: 'Researching…' })) as HTMLButtonElement;
      expect(b.getAttribute('aria-disabled')).toBe('true');
      expect(screen.queryByRole('button', { name: 'Research this round' })).toBeNull();
    });

    it('round card: while the research request is in flight the button reads Researching… and is disabled', async () => {
      let release = () => undefined as void;
      server.use(http.post('*/api/rounds/:id/research', () => new Promise<Response>((r) => { release = () => r(new HttpResponse(null, { status: 200 })); })));
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Research this round' }));
      expect((await screen.findByRole('button', { name: 'Researching…' })).getAttribute('aria-disabled')).toBe('true');
      release();
      expect(await screen.findByRole('button', { name: 'Research this round' })).toBeTruthy();
    });

    it('round card: newest run failed shows its first error line', async () => {
      serveRuns('round', [rr(1, 'done', { outputJson: roundOut }), rr(2, 'failed', { error: 'The model refused.\nstack line' })]);
      await open(withRound());
      expect(await screen.findByText('The model refused.')).toBeTruthy();
      expect(screen.queryByText(/stack line/)).toBeNull();
    });

    it('round card: an older failure behind a newer done run shows the result, not the error', async () => {
      serveRuns('round', [rr(1, 'failed', { error: 'old failure' }), rr(2, 'done', { outputJson: roundOut })]);
      await open(withRound());
      expect(await screen.findByText('Ran Billing at Shopify')).toBeTruthy();
      expect(screen.queryByText('old failure')).toBeNull();
    });

    it('round card: Research this round posts; outcome select patches; Edit prefills and patches', async () => {
      await open(withRound());
      expect(screen.getByText('Round 1')).toBeTruthy();
      expect(screen.getByText(/Priya/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Research this round' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/rounds/7/research', body: undefined }]));
      fireEvent.click(screen.getByRole('combobox', { name: 'Outcome of round 1' }));
      fireEvent.click(screen.getByRole('option', { name: 'Passed' }));
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/rounds/7', body: { outcome: 'Passed' } }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      expect((screen.getByLabelText('Kind') as HTMLInputElement).value).toBe('Technical');
      expect((screen.getByLabelText('Name 1') as HTMLInputElement).value).toBe('Priya');
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'System design' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/rounds/7', body: { kind: 'System design', scheduledAt: '2026-11-24T13:00:00.000Z', people: [{ name: 'Priya', role: 'EM', linkedinUrl: 'https://linkedin.com/in/p' }], notes: 'n' } }));
    });

    it('a rejected round save keeps the form open with its input', async () => {
      server.use(http.post('*/api/jobs/:id/rounds', () => new HttpResponse('{"message":"bad person"}', { status: 400 })));
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Tech' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect(await screen.findByText('bad person')).toBeTruthy();
      expect((screen.getByLabelText('Kind') as HTMLInputElement).value).toBe('Tech');
    });

    it.each([
      [400, 'kind: Too small: expected string to have >=1 characters', 'Kind'],
      [400, 'scheduledAt: must be a date in 2000-2100', 'Date and time'],
      [400, 'notes: Invalid input', 'Notes for round'],
      [400, 'people.0.name: Too big: expected string to have <=120 characters', 'Name 1'],
      [400, 'people.0.linkedinUrl: must be an http(s) URL', 'LinkedIn URL 1'],
      [400, 'people.0.role: Invalid input', 'Role 1'],
      [400, 'nope: a path this form does not have', null],
      [500, 'kind: Internal server error', null],
      [500, 'people.0.name: Internal server error', null],
    ])('R-PR1: a round save refused (%s, %s) is named by the field it names, and by no other', async (status, message, label) => {
      server.use(http.post('*/api/jobs/:id/rounds', () => new HttpResponse(JSON.stringify({ message }), { status })));
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Tech' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Priya' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      const alert = await screen.findByRole('alert');
      const fields = ['Kind', 'Date and time', 'Notes for round', 'Name 1', 'Role 1', 'LinkedIn URL 1'].map((n) => screen.getByLabelText(n));
      const marked = fields.filter((f) => f.getAttribute('aria-invalid') === 'true');
      expect(marked).toHaveLength(label ? 1 : 0);
      if (label) {
        expect(marked[0]).toBe(screen.getByLabelText(label));
        expect(marked[0].getAttribute('aria-describedby')).toBe(alert.id);
        expect(alert.id).toBeTruthy();
      }
      expect(fields.filter((f) => f.hasAttribute('aria-describedby'))).toHaveLength(label ? 1 : 0); // an unnamed error links nothing
    });

    // m3: two or three side-by-side columns are too narrow on a phone; they stack below sm and sit side by side from sm up.
    it('round form fields stack on narrow screens and share a row from sm up', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      const cols = (el: Element | null) => [...(el?.classList ?? [])].filter((c) => c.includes('grid-cols'));
      expect(cols(screen.getByLabelText('Kind').parentElement?.parentElement ?? null)).toEqual(['sm:grid-cols-2']);
      expect(cols(screen.getByLabelText('Name 1').parentElement)).toEqual(['sm:grid-cols-3']);
    });

    it('a link without http(s) is caught before the save, in plain words, on the field it belongs to', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Tech' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Ann' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
      fireEvent.change(screen.getByLabelText('Name 2'), { target: { value: 'Bo' } });
      fireEvent.change(screen.getByLabelText('LinkedIn URL 2'), { target: { value: 'linkedin.com/in/bo' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect((await screen.findByRole('alert')).textContent).toBe("Interviewer 2's LinkedIn link must start with http:// or https://");
      expect(screen.getByLabelText('LinkedIn URL 2').getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByLabelText('LinkedIn URL 1').getAttribute('aria-invalid')).toBeNull();
      expect(document.activeElement).toBe(screen.getByLabelText('LinkedIn URL 2'));
      await settle(20);
      expect(calls).toEqual([]);
      fireEvent.change(screen.getByLabelText('LinkedIn URL 2'), { target: { value: 'https://linkedin.com/in/bo' } });
      expect(screen.getByLabelText('LinkedIn URL 2').getAttribute('aria-invalid')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls[0]?.body).toMatchObject({ people: [{ name: 'Ann' }, { name: 'Bo', linkedinUrl: 'https://linkedin.com/in/bo' }] }));
    });

    const roundForm = async (people: [string, string][]) => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Tech' } });
      people.forEach(([name, link], i) => {
        if (i > 0) fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
        fireEvent.change(screen.getByLabelText(`Name ${i + 1}`), { target: { value: name } });
        fireEvent.change(screen.getByLabelText(`LinkedIn URL ${i + 1}`), { target: { value: link } });
      });
    };
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save round' }));

    it.each([
      ['a space inside the link', ['Ann', 'https://exa mple.com'], "Interviewer 1's LinkedIn link can't contain spaces", 'LinkedIn URL 1'],
      ['a space after the scheme', ['Ann', 'https:// x.example'], "Interviewer 1's LinkedIn link can't contain spaces", 'LinkedIn URL 1'],
      // Node's own parser (this test's) accepts this one, so only the no-spaces rule refuses it.
      ['a space in the path', ['Ann', 'https://x.example/a b'], "Interviewer 1's LinkedIn link can't contain spaces", 'LinkedIn URL 1'],
      ['a 121-character name', ['a'.repeat(121), ''], "Interviewer 1's name must be at most 120 characters", 'Name 1'],
    ] as const)('the client refuses %s in plain words and marks the field', async (_n, person, text, field) => {
      await roundForm([[...person]]);
      save();
      expect((await screen.findByRole('alert')).textContent).toBe(text);
      expect(screen.getByLabelText(field).getAttribute('aria-invalid')).toBe('true');
      await settle(20);
      expect(calls).toEqual([]);
    });

    it('surrounding spaces in a link are trimmed, not refused', async () => {
      await roundForm([['Ann', '  https://x.test/ann  ']]);
      save();
      await waitFor(() => expect(calls[0]?.body).toMatchObject({ people: [{ name: 'Ann', linkedinUrl: 'https://x.test/ann' }] }));
    });

    it('a row with no name is not sent, so its link is not checked', async () => {
      await roundForm([['', 'not a link'], ['Bo', '']]);
      save();
      await waitFor(() => expect(calls[0]?.body).toMatchObject({ people: [{ name: 'Bo' }] }));
    });

    it("a server field error names the interviewer as the user counts them, never the raw path", async () => {
      server.use(http.post('*/api/jobs/:id/rounds', () => new HttpResponse('{"message":"people.0.linkedinUrl: must be an http(s) URL"}', { status: 400 })));
      await roundForm([['', ''], ['Bo', 'https://x.test/bo']]);
      save();
      expect((await screen.findByRole('alert')).textContent).toBe("Interviewer 2's LinkedIn link isn't a valid web address");
      expect(screen.queryByText(/people\./)).toBeNull();
    });

    it('a new save or a client block clears the last server error', async () => {
      server.use(http.post('*/api/jobs/:id/rounds', () => new HttpResponse('{"message":"Job 1 not found"}', { status: 404 })));
      await roundForm([['Ann', '']]);
      save();
      expect(await screen.findByText('Job 1 not found')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('LinkedIn URL 1'), { target: { value: 'nope' } });
      save();
      expect((await screen.findByRole('alert')).textContent).toBe("Interviewer 1's LinkedIn link must start with http:// or https://");
      expect(screen.queryByText('Job 1 not found')).toBeNull();
    });

    it('the × on an interviewer row removes that row only', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Tech' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Ann' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
      fireEvent.change(screen.getByLabelText('Name 2'), { target: { value: 'Bo' } });
      fireEvent.click(screen.getByRole('button', { name: 'Remove interviewer 1' }));
      expect((screen.getByLabelText('Name 1') as HTMLInputElement).value).toBe('Bo');
      expect(screen.queryByLabelText('Name 2')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add person' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls[0]?.body).toMatchObject({ people: [{ name: 'Bo' }] }));
    });

    it('Delete round asks first: Keep sends nothing, Delete sends DELETE', async () => {
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Delete round' }));
      expect(screen.getByText('Delete round 1 and its research?')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
      expect(screen.queryByText('Delete round 1 and its research?')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete round' }));
      await settle(20);
      expect(calls).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Delete round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', url: '/api/rounds/7', body: undefined }]));
    });

    it('the confirm takes focus on Keep; Escape cancels the confirm only, not the panel', async () => {
      const onClose = await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Delete round' }));
      const keep = screen.getByRole('button', { name: 'Keep' });
      expect(document.activeElement).toBe(keep);
      fireEvent.keyDown(keep, { key: 'Escape' });
      expect(screen.queryByText('Delete round 1 and its research?')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete round' }));
      expect(onClose).not.toHaveBeenCalled();
    });

    it('Delete round is disabled while research runs for the round', async () => {
      serveRuns('round', [rr(2, 'running')]);
      await open(withRound());
      await screen.findByRole('button', { name: 'Researching…' });
      expect(screen.getByRole('button', { name: 'Delete round' }).getAttribute('aria-disabled')).toBe('true');
    });

    it('a delete while the add form is open sends focus to the form, not the panel', async () => {
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Kind')));
    });

    it('a refused delete shows the server reason on the card', async () => {
      server.use(http.delete('*/api/rounds/:id', () => new HttpResponse('{"message":"Research for this round is still running. Delete it once that finishes."}', { status: 409 })));
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Delete round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText(/still running/)).toBeTruthy();
      expect(screen.getByText('Round 1')).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('failed and ingesting jobs', () => {
    const failed = (o: Partial<JobDetail> = {}) => detail(2, { status: 'initialized', score: null, parse: null, companyResearch: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'This posting looks removed (HTTP 404).' }, ...o });

    it('shows FailedSource, not the sections', async () => {
      await open(failed());
      expect(screen.getByText(/This posting looks removed \(HTTP 404\)\./)).toBeTruthy();
      expect(screen.getByLabelText('PDF file path')).toBeTruthy();
      expect(screen.queryByTestId('section-title')).toBeNull();
    });

    it('F9: both source boxes are described by the refusal while it shows', async () => {
      server.use(http.post('*/api/jobs/:id/source', () => new HttpResponse(JSON.stringify({ message: "Couldn't read a PDF at that path: /tmp/a.pdf" }), { status: 400 })));
      await open(failed());
      const pdf = screen.getByLabelText('PDF file path');
      const paste = screen.getByLabelText('Paste the job post text');
      expect(pdf.hasAttribute('aria-describedby')).toBe(false);
      fireEvent.change(pdf, { target: { value: '/tmp/a.pdf' } });
      fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
      await screen.findByRole('alert');
      expect(screen.getByRole('textbox', { name: 'PDF file path', description: /^Couldn't read a PDF at that path/ })).toBe(pdf);
      expect(screen.getByRole('textbox', { name: 'Paste the job post text', description: /^Couldn't read a PDF at that path/ })).toBe(paste);
    });

    it.each([[400, "Couldn't read a PDF at that path: /tmp/a.pdf", 'true'], [400, 'text: Too small', null], [500, "Couldn't read a PDF at that path: /tmp/a.pdf", null]])('PR1: the PDF path box is invalid only for the 400 that refuses the path (%s, %s)', async (status, message, invalid) => {
      server.use(http.post('*/api/jobs/:id/source', () => new HttpResponse(JSON.stringify({ message }), { status })));
      await open(failed());
      fireEvent.change(screen.getByLabelText('PDF file path'), { target: { value: '/tmp/a.pdf' } });
      fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
      await screen.findByRole('alert');
      expect(screen.getByLabelText('PDF file path').getAttribute('aria-invalid')).toBe(invalid);
      expect(screen.getByLabelText('Paste the job post text').hasAttribute('aria-invalid')).toBe(false);
    });

    it('PDF 400 shows the server message inline and keeps the typed path; success clears it', async () => {
      server.use(http.post('*/api/jobs/:id/source', () => new HttpResponse(JSON.stringify({ message: "Couldn't read a PDF at that path: /tmp/a b.pdf" }), { status: 400 })));
      await open(failed());
      fireEvent.change(screen.getByLabelText('PDF file path'), { target: { value: '/tmp/a b.pdf' } });
      fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
      expect(await screen.findByText(/Couldn't read a PDF at that path/)).toBeTruthy();
      expect((screen.getByLabelText('PDF file path') as HTMLInputElement).value).toBe('/tmp/a b.pdf');
      expect(toast.error).not.toHaveBeenCalled(); // one notice only: the inline one
    });

    it('Read it sends the PDF path, or the pasted text when no path; Read it is disabled with neither', async () => {
      server.use(http.post('*/api/jobs/:id/source', rec('POST')));
      await open(failed());
      const read = screen.getByRole('button', { name: 'Read it' }) as HTMLButtonElement;
      expect(read.getAttribute('aria-disabled')).toBe('true');
      fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'Senior dev at X' } });
      fireEvent.click(read);
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/source', body: { text: 'Senior dev at X' } }]));
      fireEvent.change(screen.getByLabelText('PDF file path'), { target: { value: '/x.pdf' } });
      fireEvent.click(read);
      await waitFor(() => expect(calls.at(-1)?.body).toEqual({ pdfPath: '/x.pdf' }));
    });

    it('Retry the link runs read from the link; Archive patches and closes', async () => {
      const onClose = await open(failed());
      fireEvent.click(screen.getByRole('button', { name: 'Retry the link' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/run', body: { kind: 'read', fromLink: true } }]));
      fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(calls.at(-1)?.body).toEqual({ archived: true });
    });

    it('an unknown failure shows its message once; the stack sits in a collapsed Details, without the message line', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        return HttpResponse.json(kind === 'read' ? [{ id: 3, kind, state: 'failed', error: 'HTTP 500 from www.x.com\nError: HTTP 500 from www.x.com\n    at extract (page-reader.ts:40)' }] : []);
      }));
      await open(failed({ error: { run: 'read', kind: 'unknown', message: 'HTTP 500 from www.x.com' } }));
      const raw = await screen.findByLabelText('Raw error');
      expect(raw.textContent).toBe('Error: HTTP 500 from www.x.com\n    at extract (page-reader.ts:40)');
      const details = raw.closest('details') as HTMLDetailsElement;
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')?.textContent).toBe('Details');
      // Outside the collapsed Details the message shows exactly once.
      const visible = screen.getAllByText(/HTTP 500 from www\.x\.com/).filter((el) => !el.closest('details'));
      expect(visible).toHaveLength(1);
    });

    it('site_blocked: no Retry the link, which would fail the same way', async () => {
      await open(failed({ error: { run: 'read', kind: 'site_blocked', message: copy.errorMessage('site_blocked') } }));
      expect(screen.getByLabelText('Paste the job post text')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry the link' })).toBeNull();
    });

    it('linkedin_login: Retry the link is offered again, beside the paste fallback', async () => {
      await open(failed({ error: { run: 'read', kind: 'linkedin_login', message: copy.errorMessage('linkedin_login') } }));
      expect(screen.getByLabelText('Paste the job post text')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Retry the link' })).toBeTruthy();
    });

    it('a site that blocks automated reading offers the paste and PDF fallback with one clean message', async () => {
      const message = copy.errorMessage('site_blocked');
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(failed({ error: { run: 'read', kind: 'site_blocked', message } }));
      expect(screen.getAllByText(/blocks automated reading/)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Retry the link' })).toBeNull();
      expect(screen.getByLabelText('PDF file path')).toBeTruthy();
      expect(screen.getByLabelText('Paste the job post text')).toBeTruthy();
      await settle(30);
      expect(hit).toBe(false);
    });

    // The panel already says to give the post another way; the reason must not repeat that advice.
    it.each([
      ['site_blocked', {}],
      ['removed', { status: 410 }],
      ['removed', {}],
      ['too_little_text', { chars: 12 }],
      ['linkedin_login', {}],
    ] as const)('a %s read failure states the reason without repeating the paste or PDF advice', async (kind, ctx) => {
      await open(failed({ error: { run: 'read', kind, message: copy.errorMessage(kind, ctx) } }));
      const reason = screen.getByText(/Give the app the post another way/);
      expect(reason.textContent).not.toMatch(/paste|pdf/i);
    });

    // The reason and the advice are two sentences: a full stop is added only where the reason lacks one.
    it.each([
      ...ErrorKind.options.map((kind) => [kind, copy.errorMessage(kind, { host: 'x.com', status: 403, chars: 12 })]),
      ['unknown', 'HTTP 500 from unknown.example.net'],
      ['unknown', 'HTTP 500 from unknown.example.net  '],
    ])('a %s failure reading "%s" ends its sentence once before the advice', async (kind, message) => {
      await open(failed({ error: { run: 'read', kind: kind as ErrorKind, message } }));
      const text = screen.getByText(/Give the app the post another way/).textContent ?? '';
      expect(text).toBe(`${message.trimEnd().replace(/(?<![.!?])$/, '.')} Give the app the post another way and it will parse, research and score it from that.`);
      expect(text).not.toMatch(/[.!?]\./);
    });

    it('an unknown failure shows the raw error and the stderr tail from the failed run', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        return HttpResponse.json(kind === 'read' ? [{ id: 3, kind, state: 'failed', error: 'Something went wrong.\nError: spawn ENOENT\n    at stack' }] : []);
      }));
      await open(failed({ error: { run: 'read', kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/spawn ENOENT/)).toBeTruthy();
    });

    it.each(['research', 'score'] as const)('an unknown %s failure shows the raw error and tail beside the message', async (run) => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        return HttpResponse.json(kind === run ? [{ id: 8, kind, state: 'failed', error: 'Something went wrong.\nError: claude exited 1\n    at stack' }] : []);
      }));
      await open(detail(4, { status: 'applied', error: { run, kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/claude exited 1/)).toBeTruthy();
    });

    it('a newer blocked run does not hide the root unknown failure: the raw error is the root run\'s', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        if (kind === 'research') return HttpResponse.json([{ id: 5, kind, state: 'failed', error: 'Something went wrong.\nError: claude exited 1\n    at stack' }]);
        if (kind === 'score') return HttpResponse.json([{ id: 9, kind, state: 'failed', error: 'Research failed earlier; re-run it first.' }]);
        return HttpResponse.json([]);
      }));
      await open(detail(4, { status: 'applied', error: { run: 'research', kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/claude exited 1/)).toBeTruthy();
      expect(screen.getByLabelText('Raw error').textContent).not.toContain('re-run it first');
    });

    it('a research failure on a job still ingesting offers Archive beside Retry; Archive patches and closes. A read failure keeps its one Archive', async () => {
      const onClose = await open(detail(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out after 5 minutes.' } }));
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/jobs/4', body: { archived: true } });
      cleanup();
      await open(detail(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }));
      expect(screen.getAllByRole('button', { name: 'Archive' })).toHaveLength(1);
    });

    it('an unknown failure on a job still ingesting shows the raw error too', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('kind') === 'research' ? [{ id: 8, kind: 'research', state: 'failed', error: 'Something went wrong.\nError: claude exited 1' }] : [])));
      await open(detail(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/claude exited 1/)).toBeTruthy();
    });

    it('a known research failure does not fetch run history', async () => {
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(detail(4, { status: 'applied', companyResearch: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out after 5 minutes.' } }));
      await settle(30);
      expect(hit).toBe(false);
    });

    it('a known failure does not fetch run history', async () => {
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(failed());
      await settle(30);
      expect(hit).toBe(false);
    });

    it('an ingesting job shows its progress and no sections', async () => {
      await open(detail(3, { status: 'initialized', score: null, progress: { step: 3, label: 'Researching company' } }));
      expect(screen.getByText('Step 3 of 4: Researching company')).toBeTruthy();
      expect(screen.queryByTestId('section-title')).toBeNull();
    });

    it('a job still being read, with no title or company, is titled by its link, as its Inbox row is', async () => {
      await open(detail(3, { status: 'initialized', score: null, title: null, company: null, url: 'https://www.jobs.ashbyhq.com/acme/42/?ref=x', progress: { step: 1, label: 'Reading' } }));
      expect(screen.getByRole('heading', { name: 'jobs.ashbyhq.com/acme/42' })).toBeTruthy();
    });

    it('a job with a company but no title keeps the plain Job title', async () => {
      await open(detail(3, { status: 'initialized', score: null, title: null, company: 'Acme', progress: { step: 1, label: 'Reading' } }));
      expect(screen.getByRole('heading', { name: 'Job' })).toBeTruthy();
    });

    it('an Initialized job whose research failed shows the research copy and re-runs research, with no PDF fallback', async () => {
      await open(detail(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out after 5 minutes.' } }));
      expect(screen.getByText('Research failed: Timed out after 5 minutes.')).toBeTruthy();
      expect(screen.queryByLabelText('PDF file path')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Give PDF or text' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/4/run', body: { kind: 'research' } }]));
    });
  });

  describe('a re-run on a job past Ingested', () => {
    it('a failed re-score shows the error above all sections and Retry re-scores', async () => {
      await open(detail(5, { status: 'applied', error: { run: 'score', kind: 'unknown', message: 'boom' } }));
      expect(screen.getByText('Scoring failed: boom')).toBeTruthy();
      expect(screen.getAllByTestId('section-title')).toHaveLength(7);
      expect(screen.getByRole('combobox', { name: 'Status' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/5/run', body: { kind: 'score' } }]));
    });

    it('a re-run in flight shows its progress and keeps the sections and the score', async () => {
      await open(detail(6, { status: 'applied', progress: { step: 4, label: 'Scoring fit' } }));
      expect(screen.getByText('Step 4 of 4: Scoring fit')).toBeTruthy();
      expect(screen.getAllByTestId('section-title')).toHaveLength(7);
      expect(screen.getByTestId('score').textContent).toContain('7.0');
    });
  });

  describe('follow-up', () => {
    // The browser's calendar day is Sat, Nov 28 2026 (local noon).
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 10, 28, 12));
    });
    afterEach(() => vi.useRealTimers());
    const row = () => within(screen.getByRole('group', { name: 'Follow up' }));
    const patches = () => calls.filter((c) => c.url === '/api/jobs/1').map((c) => c.body);

    it('with none set: says so, offers a date and the quick buttons, no Clear and no reason', async () => {
      await open(detail(1, { status: 'applied' }));
      expect(row().getByText('No follow-up set')).toBeTruthy();
      expect((row().getByLabelText('Follow-up date') as HTMLInputElement).value).toBe('');
      expect(row().queryByRole('button', { name: 'Clear follow-up' })).toBeNull();
      expect(row().queryByLabelText('Reason')).toBeNull();
    });

    it('quick buttons count from today across the month and year; each saves at once', async () => {
      await open(detail(1, { status: 'applied' }));
      fireEvent.click(row().getByRole('button', { name: '+3 days' }));
      fireEvent.click(row().getByRole('button', { name: '+1 week' }));
      fireEvent.click(row().getByRole('button', { name: '+2 weeks' }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-01' }, { followUpOn: '2026-12-05' }, { followUpOn: '2026-12-12' }]));
    });

    it('with a date: "Follow up on <day>", the date input, Clear follow-up (it takes the reason too), and a reason that saves when you leave it', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01', followUpReason: 'No reply yet?' }));
      expect(row().getByText('Follow up on Tue, Dec 1')).toBeTruthy();
      expect(screen.queryByText(/^Follow up Dec/)).toBeNull(); // no header badge: the row says it
      const date = row().getByLabelText('Follow-up date') as HTMLInputElement;
      expect(date.value).toBe('2026-12-01');
      fireEvent.change(date, { target: { value: '' } }); // a half-typed date: nothing to save
      fireEvent.blur(date);
      fireEvent.change(date, { target: { value: '2027-01-15' } });
      fireEvent.blur(date);
      fireEvent.click(row().getByRole('button', { name: '+3 days' })); // from today, not from the set day
      const reason = row().getByLabelText('Reason') as HTMLInputElement;
      expect([reason.value, reason.maxLength]).toEqual(['No reply yet?', 120]);
      fireEvent.change(reason, { target: { value: 'Ask about the team' } });
      fireEvent.blur(reason);
      fireEvent.blur(reason); // nothing changed since: no second save
      fireEvent.click(row().getByRole('button', { name: 'Clear follow-up' }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2027-01-15' }, { followUpOn: '2026-12-01' }, { followUpReason: 'Ask about the team' }, { followUpOn: null }]));
    });

    it('a typed date saves only when you leave the field or press Enter, never part-way through the year', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      const date = row().getByLabelText('Follow-up date') as HTMLInputElement;
      expect([date.min, date.max]).toEqual(['2000-01-01', '2100-12-31']);
      for (const v of ['0002-12-15', '0020-12-15', '0202-12-15', '2026-12-15']) { fireEvent.keyDown(date, { key: '2' }); fireEvent.change(date, { target: { value: v } }); }
      await settle(50);
      expect(patches()).toEqual([]);
      expect(date.value).toBe('2026-12-15'); // the typed value stays while the server value has not changed
      fireEvent.blur(date);
      fireEvent.blur(date); // unchanged since: no second save
      fireEvent.change(date, { target: { value: '2026-12-20' } });
      fireEvent.keyDown(date, { key: 'Enter' });
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-15' }, { followUpOn: '2026-12-20' }]));
    });

    it('a day picked from the calendar saves at once, with no blur; after typing, a pick still does (the pointer ends the typing)', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      const date = row().getByLabelText('Follow-up date') as HTMLInputElement;
      fireEvent.change(date, { target: { value: '2026-12-10' } }); // no key pressed in the field: a pick
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-10' }]));
      fireEvent.keyDown(date, { key: '2' });
      fireEvent.change(date, { target: { value: '2026-12-11' } }); // typed: waits
      await settle(30);
      expect(patches()).toHaveLength(1);
      fireEvent.pointerDown(date);
      fireEvent.change(date, { target: { value: '2026-12-12' } }); // then a pick from the calendar
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-10' }, { followUpOn: '2026-12-12' }]));
    });

    it('a failed save is sent again on the next Enter; a typed day outside 2000-2100 goes back to the saved one', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      const date = row().getByLabelText('Follow-up date') as HTMLInputElement;
      let down = true, sent = 0;
      server.use(http.patch('*/api/jobs/1', () => (sent++, down ? new HttpResponse('', { status: 502 }) : HttpResponse.json(detail(1, { status: 'applied', followUpOn: '2026-12-15' })))));
      fireEvent.keyDown(date, { key: '1' });
      fireEvent.change(date, { target: { value: '2026-12-15' } });
      fireEvent.keyDown(date, { key: 'Enter' });
      await waitFor(() => expect(sent).toBe(1));
      await settle(30);
      down = false;
      serve(detail(1, { status: 'applied', followUpOn: '2026-12-15' }));
      fireEvent.keyDown(date, { key: 'Enter' });
      await waitFor(() => expect(sent).toBe(2));
      await waitFor(() => expect(row().getByText('Follow up on Tue, Dec 15')).toBeTruthy());
      fireEvent.keyDown(date, { key: '1' });
      fireEvent.change(date, { target: { value: '1999-01-01' } });
      fireEvent.blur(date);
      expect(date.value).toBe('2026-12-15'); // back to the saved day, nothing sent
    });

    it('a new saved day (a quick button) replaces the date shown, and Enter keeps focus in the field', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      const date = row().getByLabelText('Follow-up date') as HTMLInputElement;
      date.focus();
      fireEvent.change(date, { target: { value: '2026-12-20' } });
      fireEvent.keyDown(date, { key: 'Enter' });
      serve(detail(1, { status: 'applied', followUpOn: '2026-12-20' }));
      await waitFor(() => expect(row().getByText('Follow up on Sun, Dec 20')).toBeTruthy());
      expect(document.activeElement).toBe(row().getByLabelText('Follow-up date'));
      serve(detail(1, { status: 'applied', followUpOn: '2026-12-05' }));
      fireEvent.click(row().getByRole('button', { name: '+1 week' }));
      await waitFor(() => expect((row().getByLabelText('Follow-up date') as HTMLInputElement).value).toBe('2026-12-05'));
      fireEvent.change(row().getByLabelText('Follow-up date'), { target: { value: '2026-12-20' } }); // the day sent before, now not the saved one
      fireEvent.blur(row().getByLabelText('Follow-up date'));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-20' }, { followUpOn: '2026-12-05' }, { followUpOn: '2026-12-20' }]));
    });

    it('an edited reason still saves when the panel closes before you leave the field', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      fireEvent.change(row().getByLabelText('Reason'), { target: { value: 'Call Priya' } });
      cleanup();
      await waitFor(() => expect(patches()).toEqual([{ followUpReason: 'Call Priya' }]));
    });

    it.each([
      ['a Done job', { status: 'done' as const }],
      ['an archived job', { status: 'applied' as const, archived: true }],
    ])('%s: no follow-up row when none is set', async (_l, o) => {
      await open(detail(1, o));
      expect(screen.queryByRole('group', { name: 'Follow up' })).toBeNull();
      expect(screen.queryByLabelText('Follow-up date')).toBeNull();
    });

    it.each([
      ['a Done job', { status: 'done' as const }, 'Not in Up next while Done.'],
      ['an archived job', { status: 'applied' as const, archived: true }, 'Not in Up next while archived.'],
    ])('%s with a follow-up shows it read-only, says why, and offers only Clear follow-up', async (_l, o, why) => {
      await open(detail(1, { ...o, followUpOn: '2026-12-01', followUpReason: 'Ask Priya' }));
      expect(row().getByText('Follow up on Tue, Dec 1')).toBeTruthy();
      expect(row().getByText('Ask Priya')).toBeTruthy();
      expect(row().getByText(why)).toBeTruthy();
      expect(row().queryByLabelText('Follow-up date')).toBeNull();
      expect(row().queryByLabelText('Reason')).toBeNull();
      for (const name of ['+3 days', '+1 week', '+2 weeks']) expect(row().queryByRole('button', { name })).toBeNull();
      fireEvent.click(row().getByRole('button', { name: 'Clear follow-up' }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: null }]));
    });

    it('Applied from the status menu sends today', async () => {
      await open(detail(1, { status: 'screening' }));
      fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
      fireEvent.click(screen.getByRole('option', { name: 'Applied' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'applied', from: 'screening', today: '2026-11-28' } }]));
    });
  });

  it('a possible duplicate shows the note with the name link and Different', async () => {
    const onOpen = vi.fn();
    server.use(http.post('*/api/jobs/:id/not-duplicate', rec('POST')));
    serve(detail(2, { status: 'initialized', duplicateOf: { id: 1, company: 'Acme', companySource: 'post', via: [], url: 'https://x.com/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } }));
    renderWithClient(<DetailSheet id={2} onClose={vi.fn()} onOpen={onOpen} />);
    expect(await screen.findByText(/^Looks like the same role as/)).toBeTruthy();
    // Re-score, research and re-read would skip the decision (or wait on a research that never ran): only the note's buttons carry it on.
    const m = await openActions();
    for (const name of ['Re-score', 'Re-run research', 'Research now', 'Re-read the post']) expect(within(m).queryByRole('menuitem', { name })).toBeNull();
    expect(within(m).getByRole('menuitem', { name: 'Archive' })).toBeTruthy();
    fireEvent.keyDown(m, { key: 'Escape' }); // shut before the note's buttons below: the sheet is aria-hidden while a menu is open
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Acme - Engineer' }));
    expect(onOpen).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/not-duplicate', body: undefined }]));
  });

  it('a copy waiting for you shows Same, Different and Apply anyway? in the sheet (the card has no Apply anyway?)', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: other, matchedBy: 'ai', matchConfidence: 61 }));
    const row = screen.getByRole('button', { name: 'Different' }).parentElement!;
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different', 'Apply anyway?']);
  });

  it('an overridden copy keeps Re-score and shows the sheet note with Undo; a similar role shows its sentence', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'ingested', duplicateOf: other, applyAgain: true, similarApplied: { ...other, id: 3, title: 'Other role', history: [{ kind: 'applied', at: '2026-12-02T12:00:00Z' }] } }));
    expect(screen.getByText(/You chose to apply again\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(within(await openActions()).getByRole('menuitem', { name: 'Re-score' })).toBeTruthy();
    expect(screen.getByText(/^You applied for another Acme role:/)).toBeTruthy();
  });

  it('an overridden Initialized copy and a flagged Ingested job both keep Re-score (neither is a stopped copy)', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'initialized', duplicateOf: other, applyAgain: true }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Re-score' })).toBeTruthy();
  });

  it('a flagged Ingested job keeps Re-score and its score tile', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(3, { status: 'ingested', duplicateOf: other }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Re-score' })).toBeTruthy();
    expect(screen.getByTestId('score')).toBeTruthy();
  });

  it('a possible duplicate with no score shows no "-" score tile; a pasted post\'s source reads "Pasted text", not its link', async () => {
    await open(detail(2, { status: 'initialized', score: null, scoreDetail: null, companyResearch: null, pasted: true, url: 'https://www.linkedin.com/login', duplicateOf: { id: 1, company: 'Acme', companySource: 'post', via: [], url: 'https://x.com/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } }));
    expect(screen.queryByTestId('score')).toBeNull();
    const jd = within(screen.getByText('Source').closest('dl') as HTMLElement);
    expect(jd.getByText('Pasted text')).toBeTruthy();
    expect(jd.queryByText('https://www.linkedin.com/login')).toBeNull();
  });

  it('a job read from its link shows the link as its source, and its score tile', async () => {
    await open(detail(1));
    expect(screen.getByTestId('score')).toBeTruthy();
    expect(within(screen.getByText('Link').closest('dl') as HTMLElement).getByRole('link', { name: 'https://x.test/1' })).toBeTruthy();
  });

  it('a job not flagged has no duplicate note', async () => {
    await open(detail(1));
    expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
    const m = await openActions();
    for (const name of ['Re-score', 'Re-run research', 'Re-read the post']) expect(within(m).getByRole('menuitem', { name })).toBeTruthy();
  });

  describe('a job added by hand', () => {
    const hand = (o: Partial<JobDetail> = {}) => detail(1, { byHand: true, score: null, scoreDetail: null, url: '', status: 'ingested', ...o });
    it('with no link: no Open post, no Re-read, no Link row, Timeline starts "Added by hand"', async () => {
      await open(hand());
      expect(screen.queryByText('Open post')).toBeNull(); // not a role query: React drops an empty href, so the link role would be absent anyway
      const m = await openActions(); // nothing to read again, so the item is not offered; open first, or the absence proves nothing
      expect(within(m).queryByRole('menuitem', { name: 'Re-read the post' })).toBeNull();
      expect(screen.queryByText('Link', { selector: 'dt' })).toBeNull();
      expect(screen.getByText(/Added by hand/)).toBeTruthy();
      expect(screen.queryByText(/Link added/)).toBeNull();
    });
    it('pasted text with no link still shows its Source row', async () => {
      await open(hand({ pasted: true }));
      expect(screen.getByText('Source', { selector: 'dt' })).toBeTruthy();
    });
    it('with a link it keeps Open post and Re-read', async () => {
      await open(hand({ url: 'https://x.test/j' }));
      expect(screen.getByRole('link', { name: 'Open post' })).toBeTruthy();
      expect(within(await openActions()).getByRole('menuitem', { name: 'Re-read the post' }).getAttribute('aria-disabled')).toBe(null);
      expect(screen.getByText(/Added by hand/)).toBeTruthy();
    });
    it('a job read from a link says "Link added"', async () => {
      await open(detail(1));
      expect(screen.getByText(/Link added/)).toBeTruthy();
    });
    it('unscored: one Score section says so and its Score it posts a score run', async () => {
      await open(hand());
      expect(screen.getAllByTestId('section-title').map((e) => e.textContent).filter((t) => t === 'Score' || t?.startsWith('Why'))).toEqual(['Score']);
      expect(screen.getByText(/^No AI score yet/).textContent).toBe(`${copy.yours.handNoAi} ${copy.yours.scoreIt}`);
      expect(screen.getByRole('button', { name: copy.yours.scoreIt }).className).toMatch(/(^|\s)underline(\s|$)/);
      expect(screen.getByText('not scored yet')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: copy.yours.scoreIt }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
    });
    // Score it is the one way to score it: a Re-score beside it would send a second request. Each case it does not cover keeps it.
    it.each([
      ['unscored', {}],
      ['while its chain runs', { progress: { step: 2, label: 'Quick check' } }],
      ['rated by you, no AI score', { score: 6, ratedByYou: 1, yourScores: { skills: 6 } }],
    ] as const)('no Re-score on a hand job with no AI score (%s)', async (_n, o) => {
      await open(hand(o as Partial<JobDetail>));
      expect(within(await openActions()).queryByRole('menuitem', { name: 'Re-score' })).toBeNull();
    });
    it.each([
      ['scored by the AI', { score: 5, scoreDetail: { score: 5, rationale: 'Ok.', strengths: [], gaps: [], dealbreakersHit: [] } }],
      ['whose score ran empty', { unscored: true }],
      ['with no profile', { noProfile: true }],
    ] as const)('a hand job %s keeps Re-score', async (_n, o) => {
      await open(hand(o as Partial<JobDetail>));
      expect(within(await openActions()).getByRole('menuitem', { name: 'Re-score' })).toBeTruthy();
    });
    it('with no profile only "Why no score yet" shows, with no Score it', async () => {
      await open(hand({ noProfile: true }));
      expect(screen.getAllByText(/Why no score yet/)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
    });
    it('a hand job whose score ran empty shows one Score section, the existing one', async () => {
      await open(hand({ unscored: true }));
      expect(screen.getAllByTestId('section-title').map((e) => e.textContent).filter((t) => t === 'Score')).toHaveLength(1);
      expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
    });
    // Focus left on nothing after Score it goes to the Why, until the user moves it out of the Why; the Rounds toggle re-renders the panel.
    it.each([
      ['left on Score it', false, 'why'],
      ['moved out of the Why first', true, 'body'],
    ] as const)('after Score it, focus %s, then lost', async (_n, moveOut, want) => {
      await open(hand());
      const btn = screen.getByRole('button', { name: copy.yours.scoreIt });
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(1));
      if (moveOut) screen.getByRole('button', { name: 'Collapse all' }).focus();
      (document.activeElement as HTMLElement).blur();
      fireEvent.click(screen.getByText('Interview rounds'));
      const a = document.activeElement as HTMLElement;
      expect(a === document.body ? 'body' : a.dataset.testid).toBe(want);
    });
    it('focus goes to the Why once: lost again later, it stays where it fell', async () => {
      await open(hand());
      const btn = screen.getByRole('button', { name: copy.yours.scoreIt });
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(1));
      btn.blur();
      const focus = vi.spyOn(HTMLElement.prototype, 'focus');
      fireEvent.click(screen.getByText('Interview rounds'));
      expect((document.activeElement as HTMLElement).dataset.testid).toBe('why');
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
      focus.mockRestore();
      (document.activeElement as HTMLElement).blur();
      fireEvent.click(screen.getByText('Interview rounds'));
      expect(document.activeElement).toBe(document.body);
    });
    it('a Score it that failed can be pressed again, and its failure pulls no focus later', async () => {
      server.use(http.post('*/api/jobs/:id/run', rec('POST', () => HttpResponse.json({ message: 'boom' }, { status: 500 }))));
      await open(hand());
      const btn = screen.getByRole('button', { name: copy.yours.scoreIt });
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      btn.blur();
      fireEvent.click(screen.getByText('Interview rounds'));
      expect(document.activeElement).toBe(document.body);
      fireEvent.click(screen.getByRole('button', { name: copy.yours.scoreIt }));
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(2));
    });
    // A hand job's Why stays while a run is out with no score yet, so Score it's focus has somewhere to go.
    it('a hand job with no score keeps its Why section while its run is out', async () => {
      await open(hand({ progress: { step: 2, label: 'Quick check' } }));
      expect(screen.getAllByTestId('section-title').map((e) => e.textContent).filter((t) => t === 'Score' || t?.startsWith('Why'))).toEqual(['Score']);
    });
    it('while a run is queued there is no Score it', async () => {
      await open(hand({ progress: { step: 2, label: 'Researching' } }));
      expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
    });
    it('a hand job you rated keeps its Why section, headed by your score, while a run is queued', async () => {
      await open(hand({ score: 6, ratedByYou: 2, progress: { step: 4, label: 'x' } }));
      expect(screen.getAllByTestId('section-title').map((e) => e.textContent).filter((t) => t === 'Score' || t?.startsWith('Why'))).toEqual(['Why 6.0']);
    });
    it('a failed read with no link offers no Retry the link', async () => {
      server.use(http.post('*/api/jobs/:id/source', rec('POST')));
      await open(hand({ status: 'initialized', error: { run: 'read', kind: 'needs_login', message: 'x' } }));
      expect(screen.getByRole('button', { name: 'Read it' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry the link' })).toBeNull();
    });
  });

  describe('Apply for me', () => {
    const at = '2026-11-28T10:47:00.000Z';
    const record = { host: 'acme.example', pages: 1, answered: 0, tookControl: 0, confirmation: null, sent: [], fields: [{ page: 1, label: 'Email', value: 'a@b.c', source: 'profile' as const }] };

    it('a job with an open run has Open run, which opens it in the run panel', async () => {
      const onOpenRun = vi.fn();
      serve(detail(1, { status: 'ingested', applying: { runId: 9, state: 'stopped' } }));
      renderWithClient(<DetailSheet id={1} onClose={vi.fn()} onOpenRun={onOpenRun} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Open run' }));
      expect(onOpenRun).toHaveBeenCalledWith(9, 1);
    });

    describe('Apply for me off', () => {
      const off = () => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0 })));
      it('a stopped run has no Open run', async () => {
        off();
        serve(detail(1, { status: 'ingested', applying: { runId: 9, state: 'stopped' } }));
        renderWithClient(<DetailSheet id={1} onClose={vi.fn()} onOpenRun={vi.fn()} />);
        await screen.findByRole('button', { name: '💬 Chat' });
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Open run' })).toBeNull());
      });
      it('a run at "Did it go through?" keeps Open run, which opens it', async () => {
        off();
        const onOpenRun = vi.fn();
        serve(detail(1, { status: 'ingested', applying: { runId: 9, state: 'confirm' } }));
        render(<QueryClientProvider client={testQueryClient(false)}><DetailSheet id={1} onClose={vi.fn()} onOpenRun={onOpenRun} /></QueryClientProvider>); // no seeded read: off from the start
        fireEvent.click(await screen.findByRole('button', { name: 'Open run' }));
        expect(onOpenRun).toHaveBeenCalledWith(9, 1);
      });
    });

    it('💬 Chat opens the job\'s chat, then closes the popup', async () => {
      const onChat = vi.fn(), onClose = vi.fn();
      serve(detail(1, { status: 'ingested' }));
      renderWithClient(<DetailSheet id={1} onClose={onClose} onChat={onChat} />);
      fireEvent.click(await screen.findByRole('button', { name: '💬 Chat' }));
      expect(onChat).toHaveBeenCalledWith(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a job with no open run has no Open run', async () => {
      await open(detail(1, { status: 'ingested' }));
      expect(screen.queryByRole('button', { name: 'Open run' })).toBeNull();
    });

    it('what the agent sent sits above Interview rounds, and its step log opens the run', async () => {
      const onOpenRun = vi.fn();
      serve(detail(1, { status: 'applied', applyRecord: { runId: 5, at, record } }));
      renderWithClient(<DetailSheet id={1} onClose={vi.fn()} onOpenRun={onOpenRun} />);
      const sent = await screen.findByRole('region', { name: 'Application sent by the agent' });
      const rounds = screen.getByRole('button', { name: /Interview rounds/ });
      expect(sent.compareDocumentPosition(rounds) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(within(sent).getByRole('button', { name: "Open the run's step log" }));
      expect(onOpenRun).toHaveBeenCalledWith(5, 1);
    });
  });
});

describe('a job that does not load', () => {
  let hits = 0;
  const answer = (status: number) => server.use(http.get('*/api/jobs/:id', () => { hits += 1; return HttpResponse.json({ message: 'no' }, { status }); }));
  beforeEach(() => { hits = 0; });

  it('404: says the job is not here, names it, and offers Close and Back to Inbox', async () => {
    answer(404);
    const onClose = vi.fn();
    const onInbox = vi.fn();
    renderWithClient(<DetailSheet id={9} onClose={onClose} onInbox={onInbox} />);
    expect(await screen.findByText("This job isn't here any more")).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/^It was deleted/); // announced: the explanation sits in a live region
    expect(screen.getByText('Job #9')).toBeTruthy();
    expect(screen.queryByText("Couldn't load this job")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Inbox' }));
    expect(onInbox).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onInbox).toHaveBeenCalledTimes(1);
  });

  it('404: the status region is already in the page while it loads, and the not-here text arrives inside that same region', async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.get('*/api/jobs/:id', async () => { await gate; return HttpResponse.json({ message: 'no' }, { status: 404 }); }));
    renderWithClient(<DetailSheet id={9} onClose={vi.fn()} />);
    const region = await screen.findByRole('status');
    expect(region.textContent).toBe('Loading');
    expect(screen.getByText('Job detail')).toBeTruthy(); // the dialog is named while it loads
    release();
    expect(await screen.findByText("This job isn't here any more")).toBeTruthy(); // and by the visible title once it is gone
    expect(screen.getByRole('status')).toBe(region); // the same element, not a new one that mounted with its text
    expect(region.textContent).toMatch(/^It was deleted/);
    expect(screen.getByRole('dialog', { name: "This job isn't here any more" })).toBeTruthy();
  });

  it('404 with no onInbox: no Back to Inbox button (it would do nothing)', async () => {
    answer(404);
    renderWithClient(<DetailSheet id={9} onClose={vi.fn()} />);
    await screen.findByText("This job isn't here any more");
    expect(screen.queryByRole('button', { name: 'Back to Inbox' })).toBeNull();
  });

  it.each([500, 503, 403])('%i: says it could not load, never that the job is gone, with Retry', async (status) => {
    answer(status);
    renderWithClient(<DetailSheet id={9} onClose={vi.fn()} onInbox={vi.fn()} />);
    expect(await screen.findByText("Couldn't load this job")).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Something went wrong loading it.'); // true for every failure, not only an unanswered request
    expect(screen.queryByText(/didn't answer/)).toBeNull();
    expect(screen.getByText('Job #9')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText("This job isn't here any more")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to Inbox' })).toBeNull();
  });

  it('Retry asks again, and the job shows when the second answer succeeds', async () => {
    answer(503);
    renderWithClient(<DetailSheet id={9} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(hits).toBe(2));
    expect(await screen.findByText("Couldn't load this job")).toBeTruthy(); // the second answer failed too: still the failure, not a blank
    serve(detail(9, { title: 'Staff SWE' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Staff SWE')).toBeTruthy();
    expect(screen.queryByText("Couldn't load this job")).toBeNull();
  });

  it('while the second ask is slow, the panel reads Loading (no Retry to click twice), then shows the job', async () => {
    answer(503);
    renderWithClient(<DetailSheet id={9} onClose={vi.fn()} />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.get('*/api/jobs/:id', async () => { hits += 1; await gate; return HttpResponse.json(detail(9, { title: 'Staff SWE' })); }));
    fireEvent.click(retry);
    expect(await screen.findByText('Loading')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText("Couldn't load this job")).toBeNull();
    release();
    expect(await screen.findByText('Staff SWE')).toBeTruthy();
    expect(hits).toBe(2);
  });

  describe('with the production query policy (retry once, one second apart)', () => {
    const prod = (qc = createQueryClient()) => render(<QueryClientProvider client={qc}><DetailSheet id={9} onClose={vi.fn()} /></QueryClientProvider>);

    it('404: a window focus neither asks again nor flips the notice back to Loading', async () => {
      answer(404);
      prod();
      await screen.findByText("This job isn't here any more", {}, { timeout: 500 });
      act(() => { window.dispatchEvent(new Event('focus')); });
      await settle(100);
      expect(hits).toBe(1);
      expect(screen.getByText("This job isn't here any more")).toBeTruthy();
      expect(screen.queryByText('Loading')).toBeNull();
    });

    it('503: still retried once (two requests) before the failure shows, and a focus still refreshes it', async () => {
      answer(503);
      const qc = createQueryClient();
      qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } }); // the production retry count; only the wait is shortened
      prod(qc);
      expect(await screen.findByText("Couldn't load this job")).toBeTruthy();
      expect(hits).toBe(2);
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(hits).toBe(4));
    });

    // Every kind of refresh the app fires (the shared REFRESHED set, the exact ['job', id] key, the Apply poll), each through its real hook.
    function Fire() {
      const qc = useQueryClient();
      const status = useSetStatus({ silent: true }), note = useSetNote(9), create = useCreateJobs(), manual = useCreateManual();
      useApply();
      return <>
        <button onClick={() => status.mutate({ id: 9, status: 'applied' })}>fire status</button>
        <button onClick={() => note.mutate({ note: { skills: 'x' } })}>fire note</button>
        <button onClick={() => create.mutate({ urls: [] })}>fire create</button>
        <button onClick={() => manual.mutate({} as never)}>fire manual</button>
        <button onClick={() => void qc.invalidateQueries({ queryKey: ['apply'] })}>fire apply</button>
      </>;
    }
    const FIRES = ['fire status', 'fire note', 'fire create', 'fire manual', 'fire apply'];
    let applyHits = 0;
    const serveWrites = () => server.use(
      http.patch('*/api/jobs/:id/status', () => HttpResponse.json({})), http.put('*/api/jobs/:id/scores', () => HttpResponse.json({})),
      http.post('*/api/jobs', () => HttpResponse.json({})), http.post('*/api/jobs/manual', () => HttpResponse.json({})),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })), http.get('*/api/activity', () => HttpResponse.json({})),
      // the poll sees a different run each time, which is what makes it refresh the jobs and details
      http.get('*/api/apply', () => { applyHits += 1; return HttpResponse.json({ now: { id: applyHits, state: 'running' }, queue: [], finished: [], paused: false, needsYou: 0, enabled: true }); }),
    );
    const mountJob = async (status = 404) => {
      applyHits = 0;
      serveWrites();
      answer(status);
      const qc = createQueryClient();
      qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } });
      render(<QueryClientProvider client={qc}><DetailSheet id={9} onClose={vi.fn()} /><Fire /></QueryClientProvider>);
      await waitFor(() => expect(applyHits).toBeGreaterThan(0)); // the Apply poll has its first answer
      return status === 404 ? screen.findByText("This job isn't here any more") : screen.findByText("Couldn't load this job");
    };

    it.each(FIRES)('404: %s refreshes the job queries but does not ask for the missing job again or flip its notice to Loading', async (fire) => {
      await mountJob();
      expect(hits).toBe(1);
      fireEvent.click(screen.getByText(fire));
      await waitFor(() => expect(applyHits).toBeGreaterThan(fire === 'fire apply' ? 1 : 0));
      await settle(100);
      expect(hits).toBe(1);
      expect(screen.getByText("This job isn't here any more")).toBeTruthy();
      expect(screen.queryByText('Loading')).toBeNull();
    });

    it.each(FIRES.slice(0, 4))('%s: a 503 job still refreshes (only a 404 is left alone; a healthy one is in the one-client test below)', async (fire) => {
      await mountJob(503);
      const before = hits;
      fireEvent.click(screen.getByText(fire));
      await waitFor(() => expect(hits).toBeGreaterThan(before));
    });

    // The sheet for job 9 opened and closed by buttons, with the production client; `extra` mounts a second watcher of job 9 beside it.
    const Host = ({ extra }: { extra?: boolean }) => {
      const [id, setId] = useState<number | null>(9);
      const [watching, setWatching] = useState(!!extra);
      return <><DetailSheet id={id} onClose={() => setId(null)} /><button onClick={() => setId(9)}>reopen</button><button onClick={() => setId(null)}>shut</button><button onClick={() => setWatching(false)}>unwatch</button>{watching && <Watcher />}</>;
    };
    const Watcher = () => { useJob(9); return null; };
    const cached = (qc: ReturnType<typeof createQueryClient>) => qc.getQueryCache().find({ queryKey: ['job', 9] });
    const mount = (qc: ReturnType<typeof createQueryClient>, extra?: boolean) => render(<QueryClientProvider client={qc}><Host extra={extra} /></QueryClientProvider>);

    it('404, closed, the job now exists, same id reopened: asks again and shows the job', async () => {
      answer(404);
      const qc = createQueryClient();
      mount(qc);
      await screen.findByText("This job isn't here any more");
      fireEvent.click(screen.getByText('shut'));
      await waitFor(() => expect(cached(qc)).toBeUndefined()); // nothing shows it, so the 404 is dropped
      server.use(http.get('*/api/jobs/:id', () => { hits += 1; return HttpResponse.json(detail(9, { title: 'Staff SWE' })); }));
      await qc.invalidateQueries({ queryKey: ['job'] });
      fireEvent.click(screen.getByText('reopen'));
      expect(await screen.findByText('Staff SWE')).toBeTruthy();
      expect(hits).toBe(2);
      expect(screen.queryByText("This job isn't here any more")).toBeNull();
    });

    it.each([['the sheet itself stays open', false], ['another watcher of the same job stays after the sheet closes', true]])('404 is kept while something still shows it: %s', async (_n, extra) => {
      answer(404);
      const qc = createQueryClient();
      mount(qc, extra);
      await screen.findByText("This job isn't here any more");
      if (extra) fireEvent.click(screen.getByText('shut'));
      await settle(100);
      expect(cached(qc)?.state.error).toBeTruthy();
      expect(hits).toBe(1);
      if (!extra) expect(screen.getByText("This job isn't here any more")).toBeTruthy();
      else { fireEvent.click(screen.getByText('unwatch')); await waitFor(() => expect(cached(qc)).toBeUndefined()); } // the last watcher goes: now it is dropped
    });

    // The answer for job 9 is parked until `release()`, so the sheet can close while the request is still out.
    const held = (status: number) => {
      let release = () => undefined as void;
      const gate = new Promise<void>((r) => { release = r; });
      server.use(http.get('*/api/jobs/:id', async () => { hits += 1; await gate; return HttpResponse.json({ message: 'no' }, { status }); }));
      return release;
    };
    const hasJob = () => server.use(http.get('*/api/jobs/:id', () => { hits += 1; return HttpResponse.json(detail(9, { title: 'Staff SWE' })); }));

    it.each([['plainly', false], ['in StrictMode', true]])('a 404 that lands after the sheet closed is dropped too: the job now exists, same id reopened (%s)', async (_n, strict) => {
      const release = held(404);
      const qc = createQueryClient();
      qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } });
      const host = <QueryClientProvider client={qc}><Host /></QueryClientProvider>;
      render(strict ? <StrictMode>{host}</StrictMode> : host);
      await waitFor(() => expect(hits).toBe(1));
      fireEvent.click(screen.getByText('shut'));
      await settle(50);
      release();
      await waitFor(() => expect(cached(qc)).toBeUndefined()); // the 404 landed on a query nothing watches: dropped
      hasJob();
      fireEvent.click(screen.getByText('reopen'));
      expect(await screen.findByText('Staff SWE')).toBeTruthy();
      expect(screen.queryByText("This job isn't here any more")).toBeNull();
      expect(hits).toBe(2);
    });

    it('a 404 that lands while another watcher still shows the job is kept; it goes when that watcher does', async () => {
      const release = held(404);
      const qc = createQueryClient();
      mount(qc, true);
      await waitFor(() => expect(hits).toBe(1));
      fireEvent.click(screen.getByText('shut'));
      release();
      await waitFor(() => expect(cached(qc)?.state.error).toBeTruthy());
      await settle(50);
      expect(cached(qc)).toBeDefined();
      expect(hits).toBe(1);
      fireEvent.click(screen.getByText('unwatch'));
      await waitFor(() => expect(cached(qc)).toBeUndefined());
    });

    it('a 503 that lands after the sheet closed is kept', async () => {
      const release = held(503);
      const qc = createQueryClient();
      qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } });
      mount(qc);
      await waitFor(() => expect(hits).toBe(1));
      fireEvent.click(screen.getByText('shut'));
      release();
      await waitFor(() => expect(cached(qc)?.state.error).toBeTruthy());
      await settle(50);
      expect(cached(qc)).toBeDefined();
    });

    it('a 404 run query that lands after its watcher left is kept too (only a job query is dropped on the 404 landing)', async () => {
      const qc = createQueryClient();
      let fail = () => undefined as void;
      const o = new QueryObserver(qc, { queryKey: ['apply', 'runs', 7], queryFn: () => new Promise((_r, rej) => { fail = () => rej(new ApiError(404, 'no')); }), retry: false });
      const off = o.subscribe(() => undefined);
      await waitFor(() => expect(o.getCurrentResult().isFetching).toBe(true));
      off();
      fail();
      await waitFor(() => expect(qc.getQueryCache().find({ queryKey: ['apply', 'runs', 7] })?.state.error).toBeTruthy());
      await settle(50);
      expect(qc.getQueryCache().find({ queryKey: ['apply', 'runs', 7] })).toBeDefined();
    });

    it.each([['a healthy job', false], ['a 503', true]])('%s is kept in the cache when its sheet closes', async (_n, fails) => {
      if (fails) answer(503); else server.use(http.get('*/api/jobs/:id', () => { hits += 1; return HttpResponse.json(detail(9, { title: 'Staff SWE' })); }));
      const qc = createQueryClient();
      qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } });
      mount(qc);
      await (fails ? screen.findByText("Couldn't load this job") : screen.findByText('Staff SWE'));
      fireEvent.click(screen.getByText('shut'));
      await settle(100);
      expect(cached(qc)).toBeDefined();
      fireEvent.click(screen.getByText('reopen'));
      if (!fails) expect(screen.queryByText('Loading')).toBeNull(); // a healthy job's cached data shows at once
    });

    it('a 404 job and a healthy one in one client: the invalidation refreshes only the healthy one', async () => {
      const seen: Record<string, number> = {};
      server.use(http.get('*/api/jobs/:id', ({ params }) => { const id = String(params.id); seen[id] = (seen[id] ?? 0) + 1; return id === '9' ? HttpResponse.json({ message: 'no' }, { status: 404 }) : HttpResponse.json(detail(2, { title: 'Healthy one' })); }));
      serveWrites();
      const qc = createQueryClient();
      function Two() { const a = useJob(9), b = useJob(2); return <p>{a.error ? 'gone' : 'wait'} / {b.data?.title ?? 'wait'}</p>; }
      render(<QueryClientProvider client={qc}><Two /><Fire /></QueryClientProvider>);
      await screen.findByText('gone / Healthy one');
      fireEvent.click(screen.getByText('fire status'));
      await waitFor(() => expect(seen['2']).toBe(2));
      await settle(100);
      expect(seen['9']).toBe(1);
      expect(screen.getByText('gone / Healthy one')).toBeTruthy();
    });
  });

  it('Retry that then meets a 404 turns into the not-here notice', async () => {
    answer(500);
    renderWithClient(<DetailSheet id={9} onClose={vi.fn()} onInbox={vi.fn()} />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    answer(404);
    fireEvent.click(retry);
    expect(await screen.findByText("This job isn't here any more")).toBeTruthy();
  });
});

describe('the Archived badge', () => {
  it('an archived job shows one Archived badge beside its title', async () => {
    await open(detail(5, { title: 'Staff SWE', archived: true }));
    const badge = screen.getByText('Archived');
    expect(badge.closest('div')).toBe(screen.getByText('Staff SWE').closest('div'));
    expect(screen.getAllByText('Archived')).toHaveLength(1);
  });
  it('a job that is not archived shows none', async () => {
    await open(detail(5, { title: 'Staff SWE', archived: false }));
    expect(screen.queryByText('Archived')).toBeNull();
  });
  it('an archived job still being read (no sections yet) shows it too', async () => {
    await open(detail(5, { title: 'Staff SWE', archived: true, status: 'initialized', progress: { step: 1, label: 'Reading' } }));
    expect(screen.getByText('Archived')).toBeTruthy();
  });
});

describe('Open post in every state', () => {
  const url = 'https://www.linkedin.com/jobs/view/4505986417/';
  const job = (o: Partial<JobDetail>) => detail(1, { url, status: 'initialized', score: null, scoreDetail: null, ...o });
  const readError = { run: 'read' as const, kind: 'removed' as const, message: 'gone' };
  it.each([
    ['a failed read', job({ error: readError })],
    ['failed research on an initialized job', job({ error: { run: 'research', kind: 'unknown', message: 'Reached maximum number of turns (12)' } })],
    ['a job being read', job({ progress: { step: 1, label: 'Reading' } })],
    ['the normal view', detail(1, { url })],
  ])('%s: exactly one Open post, to the post in a new tab', async (_, d) => {
    await open(d);
    const links = screen.getAllByRole('link', { name: 'Open post' });
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe(url);
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByRole('button', { name: 'Close' }).className.split(/\s+/)).toContain('max-sm:min-h-10');
  });
  it('a failed job with no URL: no Open post', async () => {
    await open(job({ url: '', error: readError }));
    expect(screen.queryByText('Open post')).toBeNull(); // not a role query: React drops an empty href
  });
});

// Invariant 10 over every fixture this file puts on screen whose breakdown makes the box average criteria: the tile shows
// `d.score` to one decimal (ScoreTile.tsx:13,19) and the box shows effectiveScore(scoreDetail, yourScores, scoreWeights ??
// DEFAULT_WEIGHTS).score to one decimal, so a literal the box would not show is a fixture no arm can
// read both sides of. Without a breakdown the box reads the AI's own score, which backlog 24 did not move. Last in the file, so
// `built` is whole. ponytail: compared as shown, the rule the box itself uses to strike the AI's number, so a
// 5.04 tile beside a breakdown of 5s is not stale. Upgrade path: compare raw scores once no fixture rounds deliberately.
describe('the tile literal is the number the box computes, in every fixture with a breakdown', () => {
  const shown = (s: number | null) => (s == null ? null : Number(s.toFixed(1)));
  it('no fixture carries a tile the box would not show', () => {
    const stale = built
      .filter((d) => d.scoreDetail?.breakdown != null)
      .flatMap((d) => {
        const box = effectiveScore(d.scoreDetail, d.yourScores, d.scoreWeights ?? DEFAULT_WEIGHTS).score;
        return shown(d.score) === shown(box) ? [] : [JSON.stringify({ score: d.score, box, yourScores: d.yourScores, weights: d.scoreWeights ?? null, breakdown: d.scoreDetail?.breakdown })];
      });
    expect(stale).toEqual([]);
  });
});
