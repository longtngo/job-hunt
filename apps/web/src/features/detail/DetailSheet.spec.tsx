import { StrictMode, useState } from 'react';
import { QueryClientProvider, QueryObserver, useQueryClient } from '@tanstack/react-query';
import { useCreateJobs, useCreateManual, useJob, useSetNote, useSetStatus } from '../../api/hooks';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { saveTaken, toast } from '@/lib/messages';
import { canMove, copy, DEFAULT_WEIGHTS, effectiveScore, ErrorKind, STATUSES, type JobDetail } from '@jh/shared';
import { ApiError } from '../../api/client';
import { createQueryClient } from '../../api/query-client';
import { server } from '../../test/setup';
import { company, detail, openActions, openTab, parse, renderWithClient, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), saveTaken: vi.fn(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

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
const openSheet = async (d: JobDetail, onClose = vi.fn()) => {
  serve(d);
  renderWithClient(<DetailSheet id={d.id} onClose={onClose} />);
  await screen.findByRole('button', { name: 'Close' });
  return onClose;
};
const open = openSheet;
/** Opens the job, then its `tab`. */
const openOn = (tab: string | RegExp) => async (d: JobDetail) => { const c = await openSheet(d); await openTab(tab); return c; };
const press = (el: HTMLElement) => fireEvent.pointerDown(el, { button: 0, ctrlKey: false });
/** The job's stage menu: the bar's button on an application, else "..." then "Change stage or finish". */
const stageMenu = async () => {
  const stage = screen.queryByRole('button', { name: /^Stage: / });
  if (stage) press(stage);
  else fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Change stage or finish' }));
};
/** An item's text as it is spoken: what is hidden from screen readers left out. */
const spoken = (e: Element) => { const c = e.cloneNode(true) as Element; c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove()); return c.textContent; };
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

const openHist = (name = 'Rula') => {
  fireEvent.mouseDown(screen.getByRole('tab', { name: /^History/ }), { button: 0 });
  return screen.getByRole('region', { name: `Your history at ${name}` });
};

const otherRole = { id: 7, company: 'Co1', companySource: 'post' as const, via: [], url: 'https://x.test/7', status: 'done' as const, archived: false, title: 'Other', history: [] };
const round = () => ({ id: 7, n: 1, kind: 'Screen', scheduledAt: null, people: [], notes: '', outcome: 'Pending' as const, research: null });

describe('DetailSheet', () => {
  describe('Your history at <Company> edges', () => {
    const o = (id: number, same: boolean, over: object = {}) => ({ id, company: 'Rula', companySource: 'post' as const, via: [], url: 'https://jobs.ashbyhq.com/rula/1', status: 'done' as const, archived: false, title: `T${id}`, history: [], same, ...over });
    it('no other jobs: no History tab', async () => {
      await open(detail(5, { company: 'Rula', companyJobs: [] }));
      expect(screen.queryByRole('tab', { name: /^History/ })).toBeNull();
    });
    it('a null or missing companyJobs (the company is unknown): no section', async () => {
      await open(detail(5, { company: 'Client not named', companyJobs: null as never }));
      expect(screen.queryByRole('tab', { name: /^History/ })).toBeNull();
      cleanup();
      await open({ ...detail(5, { company: 'Rula' }), companyJobs: undefined } as unknown as JobDetail);
      expect(screen.queryByRole('tab', { name: /^History/ })).toBeNull();
    });
    it('no company: no section', async () => {
      await open(detail(5, { company: null, companyJobs: [o(1, false)] }));
      expect(screen.queryByRole('tab', { name: /^History/ })).toBeNull();
    });
    it('one job, none the same: counted under its last state, a different role', async () => {
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false)] }));
      openHist();
      expect(screen.getByText('1 other job: 1 filtered. It is a different role.')).toBeTruthy();
    });
    it('the AI-matched job reads "Same opening (AI)"; another same job reads "Same role"; a job with no poster is named by its link host', async () => {
      await open(detail(5, { company: 'Rula', matchedBy: 'ai', duplicateOf: o(1, true) as never, companyJobs: [o(1, true), o(2, true)] }));
      const items = within(openHist()).getAllByRole('listitem');
      expect(within(items[0]).getByText('Same opening (AI)').parentElement!.textContent).toBe('Same opening (AI), on Ashby');
      expect(within(items[1]).getByText('Same role').parentElement!.textContent).toBe('Same role, on Ashby');
    });
    it('each event in words with its own tone: applied green, rejected red, the rest muted; how a job ended as the server says it', async () => {
      const at = (d: number) => `2026-12-${String(d).padStart(2, '0')}T12:00:00Z`;
      const hist = [{ kind: 'applied', at: at(4) }, { kind: 'done', outcome: 'Rejected', ended: 'rejected', at: at(6) }, { kind: 'done', outcome: 'Abandoned', ended: 'passed', at: at(7) }, { kind: 'done', outcome: 'Abandoned', ended: 'noReply', at: at(8) }, { kind: 'done', outcome: 'Abandoned', ended: 'withdrew', at: at(9) },
        { kind: 'done', outcome: 'Abandoned', ended: 'passed', sameCopy: true, at: at(10) }, { kind: 'done', outcome: 'Abandoned', at: at(11) }, { kind: 'done', outcome: 'Rejected', at: at(12) }, { kind: 'archived', at: at(13) }, { kind: 'inbox' }];
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false, { history: hist })] }));
      const li = within(openHist()).getByRole('listitem');
      const spans = ['Applied Dec 4', 'Rejected Dec 6', 'Passed Dec 7', 'No reply Dec 8', 'Withdrew Dec 9', 'Same job as another Dec 10', 'Filtered Dec 11', 'Rejected Dec 12', 'Archived Dec 13', 'In your Inbox'].map((t) => within(li).getByText(t));
      expect(spans.map((e) => e.className.match(/text-(primary|lo|muted-foreground)/)![1])).toEqual(['primary', 'lo', 'muted-foreground', 'muted-foreground', 'muted-foreground', 'muted-foreground', 'muted-foreground', 'lo', 'muted-foreground', 'muted-foreground']);
    });
    it.each([['passed', 'passed'], ['noReply', 'no reply'], ['withdrew', 'withdrew'], ['accepted', 'accepted'], ['rejected', 'rejected'], [undefined, 'filtered']])('a job that ended %s is counted as %s', async (ended, word) => {
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false, { status: 'done', history: [{ kind: 'done', outcome: 'Abandoned', ended, at: '2026-12-07T12:00:00Z' }] })] }));
      openHist();
      expect(screen.getByText(`1 other job: 1 ${word}. It is a different role.`)).toBeTruthy();
    });
    it('a move the AI made as a copy reads "Added by the AI to a job you have", not how it ended', async () => {
      const hist = [{ kind: 'done', outcome: 'Abandoned', byAi: true, at: '2026-12-16T12:00:00Z' }];
      await open(detail(5, { company: 'Rula', companyJobs: [o(1, false, { history: hist })] }));
      const li = within(openHist()).getByRole('listitem');
      expect(within(li).getByText('Added by the AI to a job you have Dec 16')).toBeTruthy();
      expect(within(li).queryByText(/Passed|Filtered/)).toBeNull();
    });
    it('a title-matched same job reads "Same role", not the AI wording', async () => {
      await open(detail(5, { company: 'Rula', matchedBy: 'title', duplicateOf: o(1, true) as never, companyJobs: [o(1, true)] }));
      openHist();
      expect(screen.getByText('Same role')).toBeTruthy();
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

  describe('Your history at <Company> list', () => {
    const ev = (kind: string, over: object = {}) => ({ kind, at: '2026-12-04T12:00:00Z', ...over });
    const o = (id: number, same = false, history: object[] = [], over: object = {}) => ({ id, company: 'Rula', companySource: 'post' as const, via: [], url: 'https://jobs.ashbyhq.com/rula/1', status: 'done' as const, archived: false, title: `T${id}`, history, same, ...over });
    const cards = () => within(openHist()).queryAllByRole('listitem');
    const more = () => screen.queryByRole('button', { name: 'Show more' });

    it('counts each job once under its last state, with the count on the tab', async () => {
      const jobs = [
        o(8, false, [ev('applied'), ev('done', { outcome: 'Rejected' })]), o(7, false, [ev('applied'), ev('done', { outcome: 'Rejected' })]), o(6, false, [ev('applied')], { status: 'applied' }),
        o(5, false, [ev('done', { outcome: 'Abandoned' })]), o(4, false, [ev('done', { outcome: 'Abandoned', byAi: true })]), o(3, false, [ev('archived')], { archived: true }), o(2, false, [], { status: 'ingested' }), o(1, false, [ev('done', { outcome: 'Accepted' })]),
      ];
      await open(detail(9, { company: 'Rula', companyJobs: jobs as never }));
      expect(screen.getByRole('tab', { name: 'History 8' })).toBeTruthy();
      expect(within(openHist()).getByText('8 other jobs: 2 rejected, 1 applied, 2 filtered, 1 archived, 1 in your Inbox, 1 accepted. All are different roles.')).toBeTruthy();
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
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      expect(cards()).toHaveLength(6);
      expect(more()).toBeNull();
    });

    it('the same role comes first and is marked, whatever its id', async () => {
      await open(detail(9, { company: 'Rula', companyJobs: [o(5), o(4), o(3, true)] as never }));
      expect(cards().map((li) => li.getAttribute('data-same'))).toEqual(['true', 'false', 'false']);
      expect(screen.getByText(/The marked one is the same role as this\.$/)).toBeTruthy();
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
    expect(within(items[0]).getByText('Same role').parentElement!.textContent).toBe('Same role, on Ashby');
    expect(within(items[1]).getByText(/^Different role/).parentElement!.textContent).toMatch(/^Different role, on Built In/);
    expect(within(sec).getByText('2 other jobs: 1 filtered, 1 in your Inbox. The marked one is the same role as this.')).toBeTruthy();
    expect(items[0].className).toContain('bg-accent');
    expect(items[1].className).not.toContain('bg-accent');
    const ev = within(items[0]).getByText(/^Applied /); // one span per event, in its own tone
    expect(ev.className).toContain('text-xs');
    expect(ev.className).toContain('text-primary');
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
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('tabs in order: Why, Job post, Company, Progress, and History only with other jobs', async () => {
    await open(detail(1));
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Why 7.0', 'Job post', 'Company', 'Progress']);
    cleanup();
    await open(detail(1, { rounds: [round()], companyJobs: [{ ...otherRole, same: false }] }));
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Why 7.0', 'Job post', 'Company', 'Progress 1', 'History 1']);
  });

  it('what is typed in a tab survives a look at another', async () => {
    await open(detail(1));
    await openTab(/^Progress/);
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'half a thought' } });
    await openTab('Job post');
    await openTab(/^Progress/);
    expect((screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement).value).toBe('half a thought');
  });

  it('a plain status change PATCHes at once', async () => {
    await open(detail(1, { status: 'applied' }));
    await stageMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Screening' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'screening', from: 'applied', today: expect.any(String) } }]));
  });

  it('a move that cleared a due follow-up says so', async () => {
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ ...detail(1, { status: 'screening' }), eventId: 5, followUpCleared: true })));
    await open(detail(1, { status: 'applied', followUpOn: '2099-01-01' }));
    await stageMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Screening' }));
    await waitFor(() => expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toBe('Moved Co1 to Screening. Follow-up cleared.'));
  });

  describe('status menu moves', () => {
    const opts = () => screen.getAllByRole('menuitem').map((o) => o.textContent).filter((t) => t !== 'Back');
    const menu = async (d: JobDetail) => { await open(d); await stageMenu(); };
    const status = (eventId: number | null, fail?: string) => server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
      calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}/status`, body: await request.json() });
      return fail ? HttpResponse.json({ message: fail }, { status: 400 }) : HttpResponse.json({ ...detail(Number(params.id)), eventId });
    }));
    const undo = () => server.use(http.post('*/api/jobs/:id/status/undo', async ({ request, params }) => { calls.push({ method: 'POST', url: `/api/jobs/${params.id}/status/undo`, body: await request.json() }); return HttpResponse.json(detail(Number(params.id))); }));
    const lastToast = () => vi.mocked(toast).mock.calls.at(-1)! as unknown as [string, { undo?: { run: () => void } }];

    const ENDS = ['Finish: accepted', 'Finish: rejected', 'Finish: no reply', 'Finish: I withdrew'];

    it('an application offers the other stages and the four ways it ends, never its own stage, Snoozed or the Inbox', async () => {
      await menu(detail(1, { status: 'applied' }));
      expect(opts()).toEqual(['Screening', 'Interviewing', 'Offered', 'Negotiation', ...ENDS]);
    });

    it('a snoozed job\'s menu marks where it was and can finish it', async () => {
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'screening' }));
      expect(opts()).toEqual(['Applied', 'Screeningwhere it was', 'Interviewing', 'Offered', 'Negotiation', 'Back to Inbox', ...ENDS]);
    });

    it('a snoozed job with no snoozedFrom goes back to the Inbox, marked so', async () => {
      await menu(detail(1, { status: 'snoozed', snoozedFrom: null }));
      expect(opts()).toContain('Back to Inboxwhere it was');
    });

    it('a Done job\'s menu has Back to Inbox marked "clears the outcome" and no way to finish it again', async () => {
      await menu(detail(1, { status: 'done', outcome: 'Rejected' }));
      expect(opts()).toContain('Back to Inboxclears the outcome');
      expect(opts().filter((o) => o!.startsWith('Finish'))).toEqual([]);
    });

    it('a Done copy the AI moved offers no Back to Inbox (the server answers it with Same job or Different job); its other moves stay', async () => {
      await menu(detail(1, { status: 'done', outcome: 'Abandoned', moved: { eventId: 5, confidence: 90 } }));
      expect(screen.queryByRole('menuitem', { name: /Inbox/ })).toBeNull();
      expect(screen.getByRole('menuitem', { name: /^Applied/ })).toBeTruthy();
    });

    it('a move that wrote nothing (eventId null) toasts with no Undo', async () => {
      status(null);
      await menu(detail(1, { status: 'screening' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
      expect(lastToast()[1].undo).toBeUndefined();
    });

    it('resuming to where it was toasts "back to <state>"; to another state it does not', async () => {
      status(5);
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'screening' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /^Screening\s*where it was$/ }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 back to Screening.'));
      cleanup(); vi.mocked(toast).mockClear();
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'screening' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 to Offered.'));
      cleanup(); vi.mocked(toast).mockClear();
      await menu(detail(1, { status: 'snoozed', snoozedFrom: null }));
      fireEvent.click(screen.getByRole('menuitem', { name: /^Back to Inbox\s*where it was$/ }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 back to To decide.'));
    });

    it('To decide on a Done job toasts the outcome-cleared text', async () => {
      status(6);
      await menu(detail(1, { status: 'done', outcome: 'Rejected' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /^Back to Inbox\s*clears the outcome$/ }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 to To decide. The outcome (Rejected) was cleared.'));
    });

    it('a second move from the menu sends the status shown now, not the one the panel opened with', async () => {
      status(5);
      await menu(detail(1, { status: 'applied' }));
      serve(detail(1, { status: 'screening' })); // what the refetch after the move returns
      fireEvent.click(screen.getByRole('menuitem', { name: 'Screening' }));
      await screen.findByRole('button', { name: 'Stage: Screening. Change' });
      await settle(360); // a press sooner is a double press
      await stageMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(calls.map((c) => c.body)).toEqual([{ status: 'screening', from: 'applied', today: expect.any(String) }, { status: 'offered', from: 'screening', today: expect.any(String) }]));
    });

    it('the status menu sends the status the user saw; a 409 toasts the reason with no Try again', async () => {
      server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
        calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}/status`, body: await request.json() });
        return HttpResponse.json({ message: 'This job has moved since you opened it.' }, { status: 409 });
      }));
      await menu(detail(1, { status: 'snoozed', snoozedFrom: 'applied' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /^Applied/ }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ status: 'applied', from: 'snoozed', today: expect.any(String) }]);
      const [text, o] = vi.mocked(toast.error).mock.calls[0] as unknown as [string, { duration: number; action?: unknown }];
      expect([text, o.action]).toEqual(["Couldn't move Co1. This job has moved since you opened it.", undefined]);
    });

    it('a refused move toasts "Couldn\'t move <company>. <reason>" once, with Try again, which sends the same move again', async () => {
      status(null, "Can't move a Done job to Offered");
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      const [text, o] = vi.mocked(toast.error).mock.calls[0] as unknown as [string, { duration: number; action: { label: string; onClick: () => void } }];
      expect([text, o.action.label]).toEqual(["Couldn't move Co1. Can't move a Done job to Offered", 'Try again']);
      expect(vi.mocked(toast)).not.toHaveBeenCalled();
      status(8);
      act(() => o.action.onClick());
      await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved Co1 to Offered.'));
      expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    });

    it('Try again on a refused finish sends the outcome again', async () => {
      status(null, 'no');
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Finish: rejected' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      calls.length = 0; status(3);
      act(() => (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick());
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'done', outcome: 'Rejected', from: 'applied' } }]));
    });

    it('a company name with $ | [ * or a leading - reads literally in the toast', async () => {
      status(9);
      await menu(detail(1, { status: 'applied', company: '-$1 |[a*]\nb' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(lastToast()[0]).toBe('Moved -$1 |[a*]\nb to Offered.'));
    });

    it('two jobs moved back to back: each toast\'s Undo undoes only its own move', async () => {
      server.use(http.patch('*/api/jobs/:id/status', ({ params }) => HttpResponse.json({ ...detail(Number(params.id)), eventId: Number(params.id) * 100 })));
      undo();
      await menu(detail(1, { status: 'applied' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(1));
      cleanup();
      await menu(detail(2, { status: 'applied' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Offered' }));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(2));
      calls.length = 0;
      act(() => { (vi.mocked(toast).mock.calls[0][1] as unknown as { undo: { run: () => void } }).undo.run(); });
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
    const toasts = () => vi.mocked(toast).mock.calls as unknown as [string, { undo?: { run: () => void } }][];
    const chevron = () => screen.getByRole('button', { name: 'Choose snooze time' });
    const openMenu = (el: HTMLElement = chevron()) => fireEvent.pointerDown(el, { button: 0, ctrlKey: false });
    const patches = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
    beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
    afterEach(() => { vi.useRealTimers(); localStorage.clear(); vi.unstubAllGlobals(); });

    it('a job to decide has the split button; an application has Snooze in "..."; Done and a snoozed job have neither', async () => {
      await open(detail(1, { status: 'ingested' }));
      expect(screen.getByRole('button', { name: 'Snooze for 1 day' })).toBeTruthy();
      for (const status of ['applied', 'screening', 'interviewing', 'offered', 'negotiation'] as const) {
        cleanup(); await open(detail(1, { status }));
        expect(screen.queryByRole('button', { name: /^Snooze/ }), status).toBeNull();
        expect(within(await openActions()).getByRole('menuitem', { name: 'Snooze' }), status).toBeTruthy();
      }
      for (const status of ['done', 'snoozed'] as const) {
        cleanup(); await open(detail(1, { status, snoozedFrom: 'applied' }));
        expect(screen.queryByRole('button', { name: /^Snooze/ }), status).toBeNull();
        expect(within(await openActions()).queryByRole('menuitem', { name: 'Snooze' }), status).toBeNull();
      }
    });

    it('the menu is captioned and lists the five choices with their times from the clock, then Specify a date', async () => {
      await open(detail(1, { status: 'ingested', company: '-$1 |[a*]\nb' }));
      openMenu();
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem')).toHaveLength(7);
      expect(menu.textContent!.startsWith('Snooze -$1 |[a*]\nb for1h1 hour')).toBe(true);
      expect(within(menu).getAllByRole('menuitem').map(spoken)).toEqual(['1 hourThu 11:00 AM', '3 hoursThu 1:00 PM', '1 dayFri 10:00 AM', '3 daysSun 10:00 AM', '1 weekThu, Dec 24 10:00 AM', 'Pick a date and time…', 'Until I bring it back']);
    });

    it('the times are worked out when the menu opens: a panel left open an hour shows times from the later now', async () => {
      await open(detail(1, { status: 'ingested' }));
      vi.setSystemTime(new Date(NOW.getTime() + H));
      openMenu();
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem').map(spoken)).toEqual(['1 hourThu 12:00 PM', '3 hoursThu 2:00 PM', '1 dayFri 11:00 AM', '3 daysSun 11:00 AM', '1 weekThu, Dec 24 11:00 AM', 'Pick a date and time…', 'Until I bring it back']);
    });

    it('the split pair is a group named Snooze', async () => {
      await open(detail(1, { status: 'ingested' }));
      const g = screen.getByRole('group', { name: 'Snooze' });
      expect(within(g).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Snooze for 1 day', 'Choose snooze time']);
    });

    it('choosing a time sends {status, snoozeUntil, from}, remembers it for the main part, and toasts with Undo', async () => {
      move(41); undo();
      await open(detail(1, { status: 'ingested' }));
      openMenu();
      fireEvent.click(await screen.findByRole('menuitem', { name: /^3 hours/ }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(3 * H), from: 'ingested' }]));
      await waitFor(() => expect(toasts()).toHaveLength(1));
      expect([toasts()[0][0], !!toasts()[0][1].undo]).toEqual(['Snoozed Co1 until Thu, Dec 17, 1:00 PM.', true]);
      expect(localStorage.getItem('jh.snoozeLast')).toBe('"3h"');
      expect(screen.getByRole('button', { name: 'Snooze for 3 hours' })).toBeTruthy();
      act(() => { toasts()[0][1].undo!.run(); });
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'POST', url: '/api/jobs/1/status/undo', body: { eventId: 41 } }));
    });

    it('no wake date: Until I bring it back sends snoozeForever with no time, toasts with Undo, and the last choice stays timed', async () => {
      move(41); undo();
      await open(detail(1, { status: 'ingested' }));
      openMenu();
      const items = await screen.findAllByRole('menuitem');
      expect(items.at(-1)!.textContent).toBe('Until I bring it back');
      fireEvent.click(items.at(-1)!);
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeForever: true, from: 'ingested' }]));
      await waitFor(() => expect([toasts()[0][0], !!toasts()[0][1].undo]).toEqual(['Snoozed Co1, no wake date.', true]));
      expect(localStorage.getItem('jh.snoozeLast')).toBeNull();
      expect(screen.getByRole('button', { name: 'Snooze for 1 day' })).toBeTruthy();
    });

    it('picking 1 week sends a wake time exactly 7 days out', async () => {
      move(1);
      await open(detail(1, { status: 'ingested' }));
      openMenu();
      fireEvent.click(await screen.findByRole('menuitem', { name: /^1 week/ }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(168 * H), from: 'ingested' }]));
    });

    it('the time is computed when it is chosen, not when the menu opened', async () => {
      move(1);
      await open(detail(1, { status: 'ingested' }));
      openMenu();
      const item = await screen.findByRole('menuitem', { name: /^1 hour/ });
      vi.setSystemTime(new Date(NOW.getTime() + 5 * 60_000));
      fireEvent.click(item);
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(5 * 60_000 + H), from: 'ingested' }]));
    });

    it('the main part repeats jh.snoozeLast; no, bad or unknown storage means 1 day', async () => {
      move(1);
      for (const [stored, want] of [[null, '1 day'], ['{bad', '1 day'], ['"9d"', '1 day'], ['5', '1 day'], ['"1w"', '1 week'], ['"3d"', '3 days']] as const) {
        cleanup(); localStorage.clear(); if (stored != null) localStorage.setItem('jh.snoozeLast', stored);
        await open(detail(1, { status: 'ingested' }));
        expect(screen.getByRole('button', { name: `Snooze for ${want}` }), String(stored)).toBeTruthy();
      }
      calls.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Snooze for 3 days' }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(72 * H), from: 'ingested' }]));
    });

    it('a Snooze the server refuses toasts "Couldn\'t snooze <company>." with Try again, which sends it again with a fresh time', async () => {
      move(null, { status: 400, message: 'Pick a time after now.' });
      await open(detail(1, { status: 'ingested' }));
      fireEvent.click(screen.getByRole('button', { name: 'Snooze for 1 day' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      const [text, o] = vi.mocked(toast.error).mock.calls[0] as unknown as [string, { action: { label: string; onClick: () => void } }];
      expect([text, o.action.label]).toEqual(["Couldn't snooze Co1. Pick a time after now.", 'Try again']);
      move(2); vi.setSystemTime(new Date(NOW.getTime() + 60_000)); calls.length = 0;
      act(() => o.action.onClick());
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(60_000 + 24 * H), from: 'ingested' }]));
    });

    it('a 409 on Snooze offers no Try again', async () => {
      move(null, { status: 409, message: 'This job has moved since you opened it.' });
      await open(detail(1, { status: 'ingested' }));
      fireEvent.click(screen.getByRole('button', { name: 'Snooze for 1 day' }));
      await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
      expect((vi.mocked(toast.error).mock.calls[0][1] as { action?: unknown }).action).toBeUndefined();
    });

    describe('Specify a date', () => {
      const specify = async () => { openMenu(); fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date and time…' })); return screen.findByRole('dialog', { name: /^Snooze .* until$/ }); };
      const set = (dlg: HTMLElement, date: string, time: string) => { fireEvent.change(within(dlg).getByLabelText('Date'), { target: { value: date } }); fireEvent.change(within(dlg).getByLabelText('Time'), { target: { value: time } }); };
      const snoozeBtn = (dlg: HTMLElement) => within(dlg).getByRole('button', { name: 'Snooze' });
      const disabled = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true'; // the shared Button marks disabled with aria-disabled

      it('defaults to tomorrow 9:00 AM with the wake line; Snooze sends that time and does not change the main part', async () => {
        move(3);
        await open(detail(1, { status: 'ingested' }));
        const dlg = await specify();
        expect((within(dlg).getByLabelText('Date') as HTMLInputElement).value).toBe('2026-12-18');
        expect((within(dlg).getByLabelText('Time') as HTMLInputElement).value).toBe('09:00');
        expect(within(dlg).getByText('Wakes Fri, Dec 18, 9:00 AM (in 23 h)')).toBeTruthy();
        fireEvent.click(snoozeBtn(dlg));
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: new Date(2026, 11, 18, 9, 0).toISOString(), from: 'ingested' }]));
        await waitFor(() => expect(toasts()[0][0]).toBe('Snoozed Co1 until Fri, Dec 18, 9:00 AM.'));
        expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull();
        expect(localStorage.getItem('jh.snoozeLast')).toBeNull();
      });

      it('days away read "in n d"', async () => {
        await open(detail(1, { status: 'ingested' }));
        const dlg = await specify();
        set(dlg, '2026-12-27', '10:00');
        expect(within(dlg).getByText('Wakes Sun, Dec 27, 10:00 AM (in 10 d)')).toBeTruthy();
      });

      it('a time not after now, an empty field and a time over a year out show their error and disable Snooze; the edges enable it', async () => {
        await open(detail(1, { status: 'ingested' }));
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
        await open(detail(1, { status: 'ingested' }));
        const dlg = await specify();
        for (const [date, time] of [['2026-12-17', '09:00'], ['2027-12-19', '10:01'], ['', '09:00']] as const) {
          set(dlg, date, time);
          fireEvent.submit(within(dlg).getByLabelText('Time').closest('form')!);
        }
        await Promise.resolve();
        expect(patches()).toEqual([]);
        set(dlg, '2026-12-20', '08:30');
        fireEvent.submit(within(dlg).getByLabelText('Date').closest('form')!);
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: new Date(2026, 11, 20, 8, 30).toISOString(), from: 'ingested' }]));
      });

      it('the main part shows only the short time; its tooltip and name say for how long', async () => {
        await open(detail(1, { status: 'ingested' }));
        const main = screen.getByRole('button', { name: 'Snooze for 1 day' });
        expect(main.textContent).toBe('1d');
        expect(main.querySelector('svg')).toBeTruthy();
        expect(main.getAttribute('data-tip')).toBe('Snooze for 1 day');
        expect(main.hasAttribute('title')).toBe(false);
      });

      it('Cancel sends nothing', async () => {
        await open(detail(1, { status: 'ingested' }));
        const dlg = await specify();
        fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        expect(calls).toEqual([]);
      });

      it('a refused Specify toasts with Try again, which reopens the dialog and sends nothing', async () => {
        move(null, { status: 400, message: 'Pick a time after now.' });
        await open(detail(1, { status: 'ingested' }));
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
        await open(detail(1, { status: 'ingested' }));
        const dlg = await specify();
        set(dlg, '2026-12-25', '15:30');
        fireEvent.click(snoozeBtn(dlg));
        await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
        act(() => (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick());
        const again = await screen.findByRole('dialog', { name: /^Snooze .* until$/ });
        expect([(within(again).getByLabelText('Date') as HTMLInputElement).value, (within(again).getByLabelText('Time') as HTMLInputElement).value]).toEqual(['2026-12-25', '15:30']);
      });
    });

    const phoneSnooze = () => screen.getByRole('button', { name: 'Snooze' });

    it('on a phone the menu is a bottom sheet with the same choices', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      move(5);
      await open(detail(1, { status: 'ingested' }));
      fireEvent.click(phoneSnooze());
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      expect(sheet.getAttribute('data-side')).toBe('bottom');
      expect(screen.queryByRole('menu')).toBeNull();
      expect(within(sheet).getAllByRole('button').map(spoken)).toEqual(['1 hourThu 11:00 AM', '3 hoursThu 1:00 PM', '1 dayFri 10:00 AM', '3 daysSun 10:00 AM', '1 weekThu, Dec 24 10:00 AM', 'Pick a date and time…', 'Until I bring it back']);
      fireEvent.click(within(sheet).getByRole('button', { name: /1 day/ }));
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(24 * H), from: 'ingested' }]));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Snooze Co1 for' })).toBeNull());
    });

    it('no wake date: the phone sheet ends with Until I bring it back, and picking it sends snoozeForever', async () => {
      move(41); undo();
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      await open(detail(1, { status: 'ingested' }));
      fireEvent.click(phoneSnooze());
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      const buttons = within(sheet).getAllByRole('button');
      expect(buttons.at(-1)!.textContent).toBe('Until I bring it back');
      fireEvent.click(buttons.at(-1)!);
      await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeForever: true, from: 'ingested' }]));
    });

    it('on a phone the trigger announces the sheet and gets focus back when it closes', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      await open(detail(1, { status: 'ingested' }));
      const btn = phoneSnooze(); // the page behind an open sheet is hidden from queries: keep the element
      expect([btn.getAttribute('aria-haspopup'), btn.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
      fireEvent.click(btn);
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      expect(btn.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Snooze Co1 for' })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(btn));
      expect(btn.getAttribute('aria-expanded')).toBe('false');
    });

    it('on a phone Change date on a snoozed job announces the sheet and gets focus back', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
      await open(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: new Date(2026, 11, 19, 15, 30).toISOString() }));
      const change = screen.getByRole('button', { name: 'Change date' });
      expect([change.getAttribute('aria-haspopup'), change.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
      fireEvent.click(change);
      const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
      expect(change.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(document.activeElement).toBe(change));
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
      // A browser focuses the button it presses; fireEvent.click alone leaves focus on the heading the panel opened with.
      const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
      const focused = (name: string) => waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name })));
      const onHeading = () => waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 })));
      const dialog = () => screen.findByRole('dialog', { name: /^Snooze .* until$/ });
      const viaSpecify = async (opener: () => HTMLElement) => { openMenu(opener()); fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date and time…' })); return dialog(); };

      it('a snooze from the main part, the menu or Specify lands on the heading, never on Change date', async () => {
        await live(detail(1, { status: 'ingested' }));
        press(screen.getByRole('button', { name: 'Snooze for 1 day' }));
        await screen.findByRole('button', { name: 'Change date' });
        await onHeading();
        cleanup(); await live(detail(1, { status: 'ingested' }));
        openMenu();
        fireEvent.click(await screen.findByRole('menuitem', { name: /^1 hour/ }));
        await screen.findByRole('button', { name: 'Change date' });
        await onHeading();
        cleanup(); await live(detail(1, { status: 'ingested' }));
        fireEvent.click(within(await viaSpecify(chevron)).getByRole('button', { name: 'Snooze' }));
        await screen.findByRole('button', { name: 'Change date' });
        await onHeading();
      });

      it('Cancel and Escape on Specify go back to the button that opened it', async () => {
        await live(detail(1, { status: 'ingested' }));
        fireEvent.click(within(await viaSpecify(chevron)).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        await focused('Choose snooze time');
        fireEvent.keyDown(await viaSpecify(chevron), { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        await focused('Choose snooze time');
        cleanup();
        await live(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: at(5 * H) }));
        fireEvent.click(within(await viaSpecify(() => screen.getByRole('button', { name: 'Change date' }))).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Snooze .* until$/ })).toBeNull());
        await focused('Change date');
      });

      it('Cancel on Specify opened from "..." goes back to "...", not to the button that delays the job', async () => {
        await live(detail(1, { status: 'applied', followUpOn: '2026-01-01' }));
        openMenu(screen.getByRole('button', { name: /^More actions/ }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Snooze' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date and time…' }));
        fireEvent.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^More actions/ })));
      });

      it('Move back lands on the heading, not on the button that delays or moves the job', async () => {
        await live(detail(1, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: at(5 * H) }));
        press(screen.getByRole('button', { name: 'Move back to Inbox' }));
        await screen.findByRole('button', { name: 'Snooze for 1 day' });
        await onHeading();
        cleanup(); await live(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: at(5 * H) }));
        press(screen.getByRole('button', { name: 'Move back to Applied' }));
        await screen.findByRole('button', { name: 'Stage: Applied. Change' });
        await onHeading();
      });

      it('a refused snooze moves nothing and focus is not pulled anywhere', async () => {
        await live(detail(1, { status: 'ingested' }));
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

      it('says when it wakes; "Change stage or finish" keeps the way back', async () => {
        await open(snoozed());
        expect(screen.getByText('Snoozed until Sat, Dec 19, 3:30 PM')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Move back to Screening' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Change date' })).toBeTruthy();
        await stageMenu();
        expect(screen.getByRole('menuitem', { name: /where it was$/ })).toBeTruthy();
      });

      it('Move back sends from snoozed, back to where it was, and toasts "Moved … back to …" with Undo', async () => {
        move(12);
        await open(snoozed());
        fireEvent.click(screen.getByRole('button', { name: 'Move back to Screening' }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'screening', from: 'snoozed', today: expect.any(String) }]));
        await waitFor(() => expect([toasts()[0][0], !!toasts()[0][1].undo]).toEqual(['Moved Co1 back to Screening.', true]));
      });

      it('Move back with no snoozedFrom goes to the Inbox', async () => {
        move(12);
        await open(snoozed({ snoozedFrom: null }));
        fireEvent.click(screen.getByRole('button', { name: 'Move back to Inbox' }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'ingested', from: 'snoozed' }]));
      });

      it('Change… sends from snoozed with the new time; the toast\'s Undo is for the old date', async () => {
        move(null);
        await open(snoozed());
        openMenu(screen.getByRole('button', { name: 'Change date' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: /1 day/ }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeUntil: at(24 * H), from: 'snoozed' }]));
        await waitFor(() => expect([toasts()[0][0], toasts()[0][1].undo]).toEqual(['Snoozed Co1 until Fri, Dec 18, 10:00 AM.', expect.objectContaining({ said: 'The snooze of Co1 is as it was.' })]));
      });

      it('no wake date: Change… to Until I bring it back sends snoozeForever from snoozed, with an Undo', async () => {
        move(null);
        await open(snoozed());
        openMenu(screen.getByRole('button', { name: 'Change date' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Until I bring it back' }));
        await waitFor(() => expect(patches()).toEqual([{ status: 'snoozed', snoozeForever: true, from: 'snoozed' }]));
        await waitFor(() => expect([toasts()[0][0], toasts()[0][1].undo]).toEqual(['Snoozed Co1, no wake date.', expect.objectContaining({ said: 'The snooze of Co1 is as it was.' })]));
      });

      it('no wake date: a snoozed job with no wake time reads "Snoozed, no wake date"', async () => {
        await open(snoozed({ snoozeUntil: null }));
        expect(screen.getByText('Snoozed, no wake date')).toBeTruthy();
      });
    });
  });

  describe('the ⋯ menu', () => {
    // The trigger announces the menu it opens and whether it is open, and the menu is aligned to the trigger's end.
    it('the ⋯ trigger announces the menu, and the menu is aligned to its end', async () => {
      await open(detail(1));
      const trigger = screen.getByRole('button', { name: /^More actions/ });
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      const m = await screen.findByRole('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(m.getAttribute('data-align')).toBe('end'); // the repo has no jest-dom, so the attribute is read, not matched
    });

    it('Escape from the open menu closes it, keeps the sheet open and returns focus to the ⋯', async () => {
      await open(detail(1));
      const trigger = screen.getByRole('button', { name: /^More actions/ });
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    });

    // Archive from the menu: the menu closes, the patch runs, and the panel hands focus to where the page behind it rests — the section's
    // heading, which apps/web-e2e/src/focus.spec.ts already checks for the in-sheet button this replaces. Not <body>.
  });

  it('actions: research and score from the menu post runs; Open post links the url; Archive patches then closes', async () => {
    const onClose = await open(detail(1));
    const post = screen.getByRole('link', { name: /^Open post/ });
    expect(post.getAttribute('href')).toBe('https://x.test/1');
    expect(post.getAttribute('target')).toBe('_blank');
    expect(post.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Research the company again' }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Score again' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ kind: 'research', intent: 'refresh' }, { kind: 'score' }]));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/jobs/1', body: { archived: true } });
  });

  // The toast outlives the panel: Undo runs after the sheet has closed and its body unmounted.
  const archiveUndo = async (d: JobDetail, text: string, then?: () => void) => {
    serve(d);
    let archived = false; // the server holds what was written, which is what the Undo looks for
    server.use(
      http.get('*/api/jobs/:id', () => HttpResponse.json({ ...d, archived })),
      http.patch('*/api/jobs/:id', async ({ request, params }) => { const b = await request.json() as { archived: boolean }; calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}`, body: b }); archived = b.archived; return HttpResponse.json({}); }),
    );
    // The job's card (on the page under the panel) and something else the user may move focus to.
    const Host = () => { const [id, setId] = useState<number | null>(d.id); return <><article data-job-id={d.id} tabIndex={0}>card</article><button>elsewhere</button><DetailSheet id={id} onClose={() => setId(null)} /></>; };
    renderWithClient(<Host />);
    await screen.findByRole('button', { name: 'Close' }); // the head, in every panel shape; below it nothing exists while the job loads
    // Archive sits in the row's ⋯ menu. A failed read's panel has no row at all, and FailedSource carries its own Archive button.
    const archive = screen.queryByRole('button', { name: /^More actions/ })
      ? within(await openActions()).getByRole('menuitem', { name: 'Archive' })
      : screen.getByRole('button', { name: 'Archive' });
    fireEvent.click(archive);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull());
    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1);
    const [msg, opts] = vi.mocked(toast).mock.calls[0];
    expect(msg).toBe(text);
    const undo = (opts as unknown as { undo: { run: () => void } }).undo;
    (document.activeElement as HTMLElement | null)?.blur(); // the toast's Undo button goes with the toast, leaving focus on body
    act(() => { undo.run(); });
    then?.();
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: `/api/jobs/${d.id}`, body: { archived: false } }));
    await settle(50); // the Undo's focus lands in this test, not in the next one's open panel
  };

  it('Archive Undo focuses the job\'s card once it is back', async () => {
    localStorage.setItem('jh.afterMove', '"stay"'); // under the others the Undo reopens the job, which takes focus instead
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
    await openOn('Job post')(detail(1, { parse: { ...parse, benefits: ['Health', 'Pension'] } }));
    const p = screen.getByText('Benefits listed:').parentElement as HTMLElement;
    expect(p.textContent).toBe('Benefits listed: Health, Pension');
    expect(p.className).toMatch(/\bmt-2\b/);
  });

  it('Job description shows the salary as posted; the header shows the short one', async () => {
    const posted = '$187,500–$364,000 USD (Level 4); $232,500–$442,000 USD (Level 5)';
    await openOn('Job post')(detail(1, { salary: posted, salaryShort: '$188K - $364K/yr + more' }));
    const dd = screen.getByText('Salary as posted').nextElementSibling as HTMLElement;
    expect(dd.textContent).toBe(posted);
    expect(dd.className).toMatch(/\bbreak-words\b/);
    expect(screen.getByText('$188K - $364K/yr + more')).toBeTruthy();
  });

  it('Job description: a job with no posted salary says Not listed', async () => {
    await openOn('Job post')(detail(1, { salary: null, salaryShort: null }));
    expect((screen.getByText('Salary as posted').nextElementSibling as HTMLElement).textContent).toBe(copy.notListed);
  });

  it('Job description: no technologies and an empty description say Not listed, not a blank', async () => {
    await openOn('Job post')(detail(1, { parse: { ...parse, technologies: [], description: '' } }));
    expect(screen.getByText('Technologies').nextElementSibling!.textContent).toBe(copy.notListed);
    expect(screen.getByText('Salary as posted').parentElement!.nextElementSibling!.textContent).toBe(copy.notListed);
  });

  it('Job description: listed technologies and a written description show as they are', async () => {
    await openOn('Job post')(detail(1, { parse: { ...parse, technologies: ['React'], description: 'Build things.' } }));
    expect(screen.getByText('Technologies').nextElementSibling!.textContent).toBe('React');
    expect(screen.getByText('Build things.')).toBeTruthy();
    expect(screen.queryByText(copy.notListed, { selector: 'p' })).toBeNull();
  });

  it('Job description: a stored parse with no technologies or description still renders', async () => {
    const { technologies: _t, description: _d, ...bare } = parse as Record<string, unknown>;
    await openOn('Job post')(detail(1, { parse: bare as unknown as typeof parse }));
    expect(screen.getByText('Technologies').nextElementSibling!.textContent).toBe(copy.notListed);
    expect(screen.getByText('Salary as posted').parentElement!.nextElementSibling!.textContent).toBe(copy.notListed);
  });

  it('Job description: a job not read yet leaves Salary as posted empty, not Not listed', async () => {
    await openOn('Job post')(detail(1, { parse: null, salary: null, salaryShort: null }));
    expect(screen.getByText('Not read yet.')).toBeTruthy();
    expect((screen.getByText('Salary as posted').nextElementSibling as HTMLElement).textContent).toBe('');
  });

  it('a skipped research: the note shows and "Research now" (not "Research the company again") runs research', async () => {
    await open(detail(1, { companyResearch: null, researchSkipped: { reason: 'Sales role.' } }));
    expect(screen.getByText('Quick check: Sales role. Research skipped.')).toBeTruthy();
    const m = await openActions(); // open first: a closed menu renders nothing, so the absence below would prove nothing
    expect(within(m).queryByRole('menuitem', { name: 'Research the company again' })).toBeNull();
    fireEvent.click(within(m).getByRole('menuitem', { name: 'Research now' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'research' } }]));
  });

  it('a researched job has no quick-check note and keeps "Research the company again"', async () => {
    await open(detail(1));
    expect(screen.queryByText(/Quick check/)).toBeNull();
    const m = await openActions();
    expect(within(m).queryByRole('menuitem', { name: 'Research now' })).toBeNull();
    expect(within(m).getByRole('menuitem', { name: 'Research the company again' })).toBeTruthy();
  });

  it('Re-read the post runs read again, keeping any pasted text (the server reads that text, else the link)', async () => {
    await open(detail(1, { status: 'applied' }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Read the post again' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'read' } }]));
  });

  it('a failed re-read past Inbox offers the PDF or text fallback above the tabs, with Retry the link and no second Archive', async () => {
    server.use(http.post('*/api/jobs/:id/source', rec('POST')));
    await open(detail(3, { status: 'screening', error: { run: 'read', kind: 'needs_login', message: 'The page needs a login.' } }));
    expect(screen.getByRole('tablist', { name: 'About this job' })).toBeTruthy();
    // The button half of "no second Archive": the row's own is the menuitem counted at the end, so the inline fallback must not add one of
    // its own beside it. Checked before the menu opens, because the sheet is aria-hidden once it does.
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'Senior dev at X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/3/source', body: { text: 'Senior dev at X' } }]));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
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
    const item = within(await openActions()).getByRole('menuitem', { name: 'Read the post again' });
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
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Score again' })); // queues the run; the menu closes on select
    const m = await openActions();
    const three = ['Read the post again', 'Research the company again', 'Score again'];
    for (const n of three) expect(within(m).getByRole('menuitem', { name: n }).getAttribute('aria-disabled')).toBe('true');
    // A menuitem carries no `disabled` attribute, so each press goes to Radix's own guard: reverting any of the three to `onClick`
    // fires its action instead, and the count below catches it.
    for (const n of three) fireEvent.click(within(m).getByRole('menuitem', { name: n }));
    await settle(50);
    expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]); // only the press that queued the run
  });

  it('Re-read the post is enabled when nothing runs, even after a failed re-run', async () => {
    await open(detail(1, { status: 'ingested', error: { run: 'research', kind: 'ai_quota', message: 'x' } }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Read the post again' }).getAttribute('aria-disabled')).toBe(null);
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

  it('Keep it clears the banner before the request answers', async () => {
    server.use(http.post('*/api/jobs/stale-ok', () => new Promise<never>(() => undefined))); // never answers: only the optimistic write can clear it
    await open(detail(1, { stale: true }));
    expect(screen.getByText(copy.staleProfile)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByText(copy.staleProfile)).toBeNull());
  });

  it('stale banner text and its Re-score button', async () => {
    await open(detail(1, { stale: true }));
    const banner = screen.getByText(/This score used an older version of your profile/).parentElement as HTMLElement;
    fireEvent.click(within(banner).getByRole('button', { name: 'Score again' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('the Why tab shows the score the job shows, with a "yours" mark by the tile only when the score is all yours', async () => {
    await open(detail(1, { score: 5.2, ratedByYou: 2, scoreDetail: { score: 5, rationale: 'Ok.', strengths: [], gaps: [], dealbreakersHit: [] } }));
    expect(screen.getByRole('tab', { name: 'Why 5.2' })).toBeTruthy();
    expect(screen.queryByText('yours')).toBeNull();
    expect(screen.getAllByTestId('score')[0].textContent).toBe('5.2'); // some rated: the tile carries no word
    cleanup();
    await open(detail(1, { score: 4.8, ratedByYou: 5, scoreYours: true }));
    expect(screen.getByRole('tab', { name: 'Why 4.8' })).toBeTruthy();
    expect(screen.getByText('yours')).toBeTruthy();
    expect(screen.getAllByTestId('score')[0].textContent).toBe('4.8'); // five of six: the tile's word needs all six; the mark reads its own rule (the score is all yours)
  });

  it('a never-scored job: the Why tab says so, no banner; Score again posts a score run', async () => {
    await open(detail(1, { score: null, scoreDetail: null, unscored: true }));
    expect(screen.getByRole('tab', { name: 'Why' })).toBeTruthy();
    expect(screen.getByText('No score yet. Use Score again in the ⋯ menu to get one.')).toBeTruthy();
    expect(screen.queryByText('Not scored yet.')).toBeNull();
    expect(screen.queryByText(/older version of your profile/)).toBeNull();
    expect(screen.queryByText(/Add your resume and preferences/)).toBeNull();
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Score again' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('no score and no profile keeps the set-up text, with no banner', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true }));
    expect(screen.getByText(/Add your resume and preferences/)).toBeTruthy();
    expect(screen.queryByText('Not scored yet.')).toBeNull();
  });

  it('no score, a profile exists and the job is not unscored (failed score run): nothing about the profile', async () => {
    await open(detail(1, { score: null, scoreDetail: null, unscored: false, noProfile: false }));
    expect(screen.queryByText(/Add your resume and preferences/)).toBeNull();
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
    expect(screen.getByRole('tablist', { name: 'About this job' })).toBeTruthy();
  });

  it('Why lists strengths, gaps and the capped-score line only when a dealbreaker was hit', async () => {
    await open(detail(1));
    expect(screen.getByText('TS')).toBeTruthy();
    expect(screen.getByText('Go', { selector: 'li > span' })).toBeTruthy();
    expect(screen.queryByText(/Dealbreaker hit/)).toBeNull();
  });

  it('Why shows the six sub-scores as labelled bars with the number, banded like the score tile', async () => {
    const breakdown = { skills: 8.5, level: 6.96, location: 10, pay: 3.9, bonus_equity: 8.4, culture: 4 };
    await open(detail(1, { scoreDetail: { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown } }));
    const rows = within(screen.getByRole('list', { name: 'Score breakdown' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Skills8.5', 'Level7.0', 'Location10.0', 'Pay3.9', 'Bonus and equity8.4', 'Culture4.0']);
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
    const rows = within(screen.getByRole('list', { name: 'Score breakdown' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Skills–', 'Level–', 'Location–', 'Pay–', 'Bonus and equity–', 'Culture–']);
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
    await openOn(/^Company/)(detail(1, { companyResearch: company({ research: { ...company().research!, facts } }) }));
    const ins = within(screen.getByRole('tabpanel'));
    fireEvent.click(ins.getByRole('button', { name: 'Open all' }));
    fireEvent.click(ins.getByRole('button', { name: 'Details' }));
    expect(screen.getByRole('tab', { name: 'Company' }).title).toMatch(/^Co1 · researched /);
    expect(screen.getByText('Matches the post').className).toContain('text-hi');
    expect(screen.getByText('Conflicts with the post').className).toContain('text-mid');
    expect(screen.queryByText(/not in post/)).toBeNull();
    expect(screen.getByText('Employee sentiment')).toBeTruthy();
    const a = screen.getByRole('link', { name: 'linkedin.com' });
    expect(a.getAttribute('href')).toBe('https://linkedin.com/company/acme');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('a non-http source is not rendered as a link', async () => {
    await openOn(/^Company/)(detail(1, { companyResearch: company({ research: { ...company().research!, facts: [{ key: 'news', value: 'v', sources: [BAD], vsPost: 'not_in_post' }] } }) }));
    fireEvent.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Open all' }));
    expect(screen.queryByRole('link', { name: /script:/ })).toBeNull();
    expect(screen.getByText(BAD)).toBeTruthy();
  });

  it('timeline lists status events, naming each status by its label', async () => {
    await openOn(/^Progress/)(detail(1, { timeline: [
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
    // Faked only once the page is open, and never following real time: with `shouldAdvanceTime` the few real milliseconds between two steps
    // added to the fake clock, and 599 of them could be 600.
    await openOn(/^Progress/)(detail(1, { notes: 'old' }));
    vi.useFakeTimers();
    try {
      const box = screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
      expect(box.value).toBe('old');
      fireEvent.change(box, { target: { value: 'a' } });
      await act(() => vi.advanceTimersByTimeAsync(400));
      fireEvent.change(box, { target: { value: 'ab' } });
      await act(() => vi.advanceTimersByTimeAsync(599));
      expect(calls).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(1));
      vi.useRealTimers();
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'ab', notesWas: 'old' } }]));
    } finally { vi.useRealTimers(); }
  });

  describe('rounds', () => {
    const open = openOn(/^Progress/);
    it('Add round posts kind, ISO-Z scheduledAt and people (blank rows dropped)', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Technical' } });
      fireEvent.change(screen.getByLabelText('Date and time'), { target: { value: '2026-11-24T13:00' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Priya Raman' } });
      fireEvent.change(screen.getByLabelText('Role 1'), { target: { value: 'EM' } });
      fireEvent.change(screen.getByLabelText('LinkedIn URL 1'), { target: { value: 'https://linkedin.com/in/priya' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add an interviewer' }));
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
    it.each([['Add a round', '*/api/jobs/:id/rounds', 'post'], ['Edit round 1', '*/api/rounds/:id', 'patch']] as const)('%s: while its save is out the form is read-only and says Saving..., and one request is made; refused, it is editable with all in it', async (opener, path, method) => {
      let answer: () => void = () => undefined;
      let posts = 0;
      await open(detail(1, { rounds: [{ id: 7, n: 1, kind: 'Technical', scheduledAt: null, people: [{ name: 'Priya', role: '', linkedinUrl: '' }], notes: '', outcome: 'Pending' }] }));
      server.use(http[method](path, () => { posts++; return new Promise<Response>((r) => { answer = () => r(HttpResponse.json({ message: 'no' }, { status: 500 })); }); }));
      fireEvent.click(screen.getByRole('button', { name: opener }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } });
      const save = screen.getByRole('button', { name: 'Save round' });
      save.focus();
      fireEvent.click(save);
      await waitFor(() => expect(save.textContent).toBe('Saving...'));
      expect(document.activeElement).toBe(save);
      fireEvent.click(save);
      const form = save.closest('form')!;
      const boxes = () => [...form.querySelectorAll<HTMLInputElement>('input, textarea')];
      expect(boxes().map((b) => b.readOnly)).toEqual(boxes().map(() => true));
      for (const name of ['Add an interviewer', 'Remove interviewer 1']) expect(within(form).getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true');
      await settle(30);
      await act(async () => answer());
      await settle(30);
      expect(posts).toBe(1);
      expect(boxes().map((b) => b.readOnly)).toEqual(boxes().map(() => false));
      expect((screen.getByLabelText('What kind of round') as HTMLInputElement).value).toBe('Tech');
      expect(save.textContent).toBe('Save round');
    });

    it('the round date field caps the year at four digits so typed dates advance to the time', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      expect(screen.getByLabelText('Date and time').getAttribute('max')).toMatch(/^\d{4}-/);
    });

    it('a round date outside 2000-2100 fails the field check, so the form is not sent', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      const when = screen.getByLabelText('Date and time') as HTMLInputElement;
      expect([when.min, when.max]).toEqual(['2000-01-01T00:00', '2100-12-31T23:59']);
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Technical' } });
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
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      const add = screen.getByRole('button', { name: 'Add an interviewer' }) as HTMLButtonElement;
      for (let i = 0; i < 9; i++) fireEvent.click(add);
      expect(screen.getAllByLabelText(/^Name \d+$/)).toHaveLength(10);
      expect(add.getAttribute('aria-disabled')).toBe('true');
    });

    it('without a date scheduledAt is null; without a kind it does not post', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect(calls).toEqual([]);
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Recruiter screen' } });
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
      expect(screen.getByRole('button', { name: 'Research again' })).toBeTruthy();
    });

    it('round card: after a failed research with no result the button reads Research again', async () => {
      serveRuns('round', [rr(1, 'failed', { error: 'The model refused.' })]);
      await open(withRound());
      expect(await screen.findByRole('button', { name: 'Research again' })).toBeTruthy();
    });

    it('round card: an older failure behind a newer done run shows the result, not the error', async () => {
      serveRuns('round', [rr(1, 'failed', { error: 'old failure' }), rr(2, 'done', { outputJson: roundOut })]);
      await open(withRound());
      expect(await screen.findByText('Ran Billing at Shopify')).toBeTruthy();
      expect(screen.queryByText('old failure')).toBeNull();
    });

    it('round card: Research this round posts; outcome select patches; Edit prefills and patches', async () => {
      await open(withRound());
      expect(screen.getByRole('heading', { name: /^Round 1:/ })).toBeTruthy();
      expect(screen.getByText(/Priya/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Research this round' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/rounds/7/research', body: undefined }]));
      fireEvent.click(screen.getByRole('combobox', { name: 'Outcome of round 1' }));
      fireEvent.click(screen.getByRole('option', { name: 'Passed' }));
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/rounds/7', body: { outcome: 'Passed' } }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit round 1' }));
      expect((screen.getByLabelText('What kind of round') as HTMLInputElement).value).toBe('Technical');
      expect((screen.getByLabelText('Name 1') as HTMLInputElement).value).toBe('Priya');
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'System design' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/rounds/7', body: { kind: 'System design', scheduledAt: '2026-11-24T13:00:00.000Z', people: [{ name: 'Priya', role: 'EM', linkedinUrl: 'https://linkedin.com/in/p' }], notes: 'n' } }));
    });

    it('a rejected round save keeps the form open with its input', async () => {
      server.use(http.post('*/api/jobs/:id/rounds', () => new HttpResponse('{"message":"bad person"}', { status: 400 })));
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect(await screen.findByText('bad person')).toBeTruthy();
      expect((screen.getByLabelText('What kind of round') as HTMLInputElement).value).toBe('Tech');
    });

    it.each([
      [400, 'kind: Too small: expected string to have >=1 characters', 'What kind of round'],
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
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Priya' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      const alert = await screen.findByRole('alert');
      const fields = ['What kind of round', 'Date and time', 'Notes for round', 'Name 1', 'Role 1', 'LinkedIn URL 1'].map((n) => screen.getByLabelText(n));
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
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      const cols = (el: Element | null) => [...(el?.classList ?? [])].filter((c) => c.includes('grid-cols'));
      expect(cols(screen.getByLabelText('What kind of round').parentElement?.parentElement ?? null)).toEqual(['sm:grid-cols-2']);
      expect(cols(screen.getByLabelText('Name 1').parentElement)).toEqual(['sm:grid-cols-3']);
    });

    it('a link without http(s) is caught before the save, in plain words, on the field it belongs to', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Ann' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add an interviewer' }));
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
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } });
      people.forEach(([name, link], i) => {
        if (i > 0) fireEvent.click(screen.getByRole('button', { name: 'Add an interviewer' }));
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
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Ann' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add an interviewer' }));
      fireEvent.change(screen.getByLabelText('Name 2'), { target: { value: 'Bo' } });
      fireEvent.click(screen.getByRole('button', { name: 'Remove interviewer 1' }));
      expect((screen.getByLabelText('Name 1') as HTMLInputElement).value).toBe('Bo');
      expect(screen.queryByLabelText('Name 2')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add an interviewer' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls[0]?.body).toMatchObject({ people: [{ name: 'Bo' }] }));
    });

    it('Delete round asks first: Keep sends nothing, Delete sends DELETE', async () => {
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' }));
      expect(screen.getByText('Delete round 1 and its research?')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
      expect(screen.queryByText('Delete round 1 and its research?')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete round 1' }));
      await settle(20);
      expect(calls).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', url: '/api/rounds/7', body: undefined }]));
    });

    it.each([['Add a round', 'Add a round'], ['Edit round 1', 'Edit round 1']])('Escape in the %s form closes the form only; the next one closes the panel', async (_n, opener) => {
      const onClose = await openOn(/^Progress/)(detail(1, { rounds: [round()] }));
      fireEvent.click(screen.getByRole('button', { name: opener }));
      const kind = screen.getByLabelText('What kind of round');
      fireEvent.change(kind, { target: { value: 'Half typed' } });
      fireEvent.keyDown(kind, { key: 'Escape' });
      expect(screen.queryByLabelText('What kind of round')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: opener })));
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('the confirm takes focus on Keep; Escape cancels the confirm only, not the panel', async () => {
      const onClose = await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' }));
      const keep = screen.getByRole('button', { name: 'Keep' });
      expect(document.activeElement).toBe(keep);
      fireEvent.keyDown(keep, { key: 'Escape' });
      expect(screen.queryByText('Delete round 1 and its research?')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete round 1' }));
      expect(onClose).not.toHaveBeenCalled();
    });

    it('Delete round is disabled while research runs for the round', async () => {
      serveRuns('round', [rr(2, 'running')]);
      await open(withRound());
      await screen.findByRole('button', { name: 'Researching…' });
      expect(screen.getByRole('button', { name: 'Delete round 1' }).getAttribute('aria-disabled')).toBe('true');
    });

    it('a delete while the add form is open sends focus to the form, not the panel', async () => {
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('What kind of round')));
    });

    it('a refused delete shows the server reason on the card', async () => {
      server.use(http.delete('*/api/rounds/:id', () => new HttpResponse('{"message":"Research for this round is still running. Delete it once that finishes."}', { status: 409 })));
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText(/still running/)).toBeTruthy();
      expect(screen.getByRole('heading', { name: /^Round 1:/ })).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('failed and ingesting jobs', () => {
    const failed = (o: Partial<JobDetail> = {}) => detail(2, { status: 'initialized', score: null, parse: null, companyResearch: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'This posting looks removed (HTTP 404).' }, ...o });

    it('shows FailedSource, not the tabs', async () => {
      await open(failed());
      expect(screen.getByText(/This posting looks removed \(HTTP 404\)\./)).toBeTruthy();
      expect(screen.getByLabelText('PDF file path')).toBeTruthy();
      expect(screen.queryByRole('tablist')).toBeNull();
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

    it('choose a PDF file sends the file at once; a refusal shows under the boxes and keeps the typed text', async () => {
      const sent: string[] = [];
      server.use(http.post('*/api/jobs/:id/source/file', async ({ request }) => {
        // The part's file name depends on which File class the test environment hands to fetch, so only the field is read.
        sent.push((await request.text()).match(/name="file"; filename="/) ? 'file' : '?');
        return HttpResponse.json({ message: "That file isn't a PDF." }, { status: 400 });
      }));
      await open(failed());
      fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'typed' } });
      expect(screen.getByRole('button', { name: 'choose a PDF file' })).toBeTruthy();
      fireEvent.change(screen.getByLabelText('PDF of the job post'), { target: { files: [new File(['%PDF'], 'post.pdf', { type: 'application/pdf' })] } });
      expect((await screen.findByRole('alert')).textContent).toBe("That file isn't a PDF.");
      expect(sent).toEqual(['file']);
      expect((screen.getByLabelText('Paste the job post text') as HTMLTextAreaElement).value).toBe('typed');
    });

    it('Try again runs read from the link; Archive patches and closes', async () => {
      const onClose = await open(failed());
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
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
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('linkedin_login: Retry the link is offered again, beside the paste fallback', async () => {
      await open(failed({ error: { run: 'read', kind: 'linkedin_login', message: copy.errorMessage('linkedin_login') } }));
      expect(screen.getByLabelText('Paste the job post text')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });

    it('a site that blocks automated reading offers the paste and PDF fallback with one clean message', async () => {
      const message = copy.errorMessage('site_blocked');
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(failed({ error: { run: 'read', kind: 'site_blocked', message } }));
      expect(screen.getAllByText(/blocks automated reading/)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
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
    ])('a %s failure reading "%s" ends its sentence once', async (kind, message) => {
      await open(failed({ error: { run: 'read', kind: kind as ErrorKind, message } }));
      const text = screen.getByText("Couldn't read the post.").parentElement!.textContent ?? '';
      expect(text).toBe(`Couldn't read the post. ${message.trimEnd().replace(/(?<![.!?])$/, '.')}`);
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
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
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

    it('an ingesting job shows its progress and no tabs', async () => {
      await open(detail(3, { status: 'initialized', score: null, progress: { step: 3, label: 'Researching company' } }));
      expect(screen.getByText('Researching company').parentElement!.textContent).toBe('Researching company Step 3 of 4. You can carry on with other jobs.');
      expect(screen.queryByRole('tablist')).toBeNull();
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
      expect(screen.getByText('Research failed.').parentElement!.textContent).toBe('Research failed. Timed out after 5 minutes.');
      expect(screen.queryByLabelText('PDF file path')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Give PDF or text' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/4/run', body: { kind: 'research' } }]));
    });
  });

  describe('a re-run on a job past Ingested', () => {
    it('a failed re-score shows the error above the tabs and Try again re-scores', async () => {
      await open(detail(5, { status: 'applied', error: { run: 'score', kind: 'unknown', message: 'boom' } }));
      expect(screen.getByText('Scoring failed.').parentElement!.textContent).toBe('Scoring failed. boom');
      expect(screen.getByRole('tablist', { name: 'About this job' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Stage: Applied. Change' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/5/run', body: { kind: 'score' } }]));
    });

    it('a re-run in flight shows its progress and keeps the tabs and the score', async () => {
      await open(detail(6, { status: 'applied', progress: { step: 4, label: 'Scoring fit' } }));
      expect(screen.getByText('Scoring fit').parentElement!.textContent).toContain('Step 4 of 4.');
      expect(screen.getByRole('tablist', { name: 'About this job' })).toBeTruthy();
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
    const patches = () => calls.filter((c) => c.url === '/api/jobs/1').map((c) => c.body);
    // Backlog 65: where the line under the facts is the button, the menu opens from it; elsewhere it stays behind "...".
    const LINE = /^(Set a follow-up|Follow up on |Follow-up )/;
    const line = () => screen.getByRole('button', { name: LINE });
    // A page whose query client is held: a test refetches it after a write, as the real page does on a focus or a list read.
    const openLive = async (d: JobDetail) => {
      serve(d);
      const qc = testQueryClient();
      render(<QueryClientProvider client={qc}><DetailSheet id={d.id} onClose={vi.fn()} /></QueryClientProvider>);
      await screen.findByRole('button', { name: 'Close' });
      return qc;
    };
    const show = async (d: JobDetail, qc: ReturnType<typeof testQueryClient>) => {
      server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
      await act(async () => { await qc.invalidateQueries({ queryKey: ['job', 1] }); });
    };
    const followMenu = async () => {
      const b = screen.queryByRole('button', { name: LINE });
      if (b) { press(b); fireEvent.click(b); }
      else fireEvent.click(within(await openActions()).getByRole('menuitem', { name: /^(Set follow-up|Follow up )/ }));
    };
    const item = async (name: string | RegExp) => { await followMenu(); fireEvent.click(screen.getByRole('menuitem', { name })); };
    const box = () => screen.getByRole('dialog', { name: /^Follow up with/ });
    const row = () => within(box());
    const open = async (d: JobDetail) => { await openSheet(d); };
    const dated = async (d: JobDetail) => { await open(d); await item('Pick a date…'); await screen.findByRole('dialog', { name: /^Follow up with/ }); };

    it('with none set: the menu offers three days and a date, no reason and no way to clear', async () => {
      await open(detail(1, { status: 'applied' }));
      await followMenu();
      expect(screen.getAllByRole('menuitem').map((i) => i.textContent).filter((t) => t !== 'Back')).toEqual(['In 3 daysDec 1', 'In 1 weekDec 5', 'In 2 weeksDec 12', 'Pick a date…']);
    });

    it('the three quick days count from today across the month and year; each saves at once, with an Undo', async () => {
      await open(detail(1, { status: 'applied' }));
      for (const n of [/^In 3 days/, /^In 1 week/, /^In 2 weeks/]) { await settle(360); await item(n); }
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-01' }, { followUpOn: '2026-12-05' }, { followUpOn: '2026-12-12' }]));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(3));
      expect(vi.mocked(toast).mock.calls[0][0]).toBe('Follow up with Co1 on Tue, Dec 1.');
      // The newest one's Undo, as the message offers: the server holds its day.
      server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'applied', followUpOn: '2026-12-12' }))));
      const last = vi.mocked(toast).mock.calls[2][1] as unknown as { undo: { run: () => void } };
      act(() => { last.undo.run(); });
      await waitFor(() => expect(patches().at(-1)).toEqual({ followUpOn: null }));
    });

    it('with a date: the menu and the heading say it; one Save writes the date and the reason together; No follow-up takes both', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01', followUpReason: 'No reply yet?' }));
      // The day is on the line button's name, not behind "...": no follow-up entry is there while the button holds it.
      expect(line().getAttribute('aria-label')).toBe('Follow up on Tue, Dec 1: No reply yet?. Change');
      expect(screen.getByText('Follow up on Tue, Dec 1: No reply yet?')).toBeTruthy();
      expect(within(await openActions()).queryByRole('menuitem', { name: /^(Set follow-up|Follow up )/ })).toBeNull();
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await item('Change the reason');
      const reason = (await screen.findByLabelText('What to follow up on (optional)')) as HTMLInputElement;
      expect([reason.value, reason.maxLength, document.activeElement === reason]).toEqual(['No reply yet?', 120, true]);
      const date = row().getByLabelText('Date') as HTMLInputElement;
      expect(date.value).toBe('2026-12-01');
      fireEvent.change(date, { target: { value: '2027-01-15' } });
      fireEvent.blur(date);
      fireEvent.change(reason, { target: { value: '  Ask about the team ' } });
      fireEvent.blur(reason);
      await settle(30);
      expect(patches()).toEqual([]); // nothing before Save
      vi.mocked(saveTaken).mockClear();
      fireEvent.click(row().getByRole('button', { name: 'Save' }));
      expect(saveTaken).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Follow up with/ })).toBeNull());
      // Saved: back to the line button, which says the day just saved.
      await waitFor(() => expect(document.activeElement).toBe(line()));
      await item('No follow-up');
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2027-01-15', followUpReason: 'Ask about the team' }, { followUpOn: null }]));
    });

    const field = () => ({ date: row().getByLabelText('Date') as HTMLInputElement, reason: row().getByLabelText('What to follow up on (optional)') as HTMLInputElement });
    const submit = () => fireEvent.submit(field().date.closest('form')!);
    const shut = () => waitFor(() => expect(screen.queryByRole('dialog', { name: /^Follow up with/ })).toBeNull());

    it('with none set, both fields at once; Save without a date in range says what is missing and sends nothing', async () => {
      await dated(detail(1, { status: 'applied' }));
      expect([field().date.value, field().reason.labels![0].textContent, field().date.min, field().date.max]).toEqual(['', 'What to follow up on (optional)', '2000-01-01', '2100-12-31']);
      fireEvent.change(field().reason, { target: { value: 'Call Priya' } });
      for (const v of ['', '0202-12-15', '1999-01-01']) {
        fireEvent.change(field().date, { target: { value: v } });
        submit();
        expect(row().getByRole('alert').textContent).toBe('Pick a date.');
      }
      await settle(30);
      expect(patches()).toEqual([]);
      fireEvent.change(field().date, { target: { value: '2026-12-15' } });
      expect(row().queryByRole('alert')).toBeNull();
      submit();
      await shut();
      expect(patches()).toEqual([{ followUpOn: '2026-12-15', followUpReason: 'Call Priya' }]);
    });

    it('Escape keeps what was typed and saves nothing; Cancel throws it away', async () => {
      const again = async () => { await settle(360); await item('Pick a date…'); await screen.findByRole('dialog', { name: /^Follow up with/ }); };
      await dated(detail(1, { status: 'applied', followUpOn: '2026-12-01', followUpReason: 'Ask Sam' }));
      fireEvent.change(field().reason, { target: { value: 'Call Priya' } });
      fireEvent.keyDown(field().reason, { key: 'Escape' });
      await shut();
      await again();
      expect(field().reason.value).toBe('Call Priya');
      fireEvent.click(row().getByRole('button', { name: 'Cancel' }));
      await shut();
      await again();
      expect(field().reason.value).toBe('Ask Sam');
      submit(); // nothing changed: nothing sent
      await shut();
      expect(patches()).toEqual([]);
    });

    it('a refused save keeps the box and its words', async () => {
      await dated(detail(1, { status: 'applied' }));
      server.use(http.patch('*/api/jobs/1', () => new HttpResponse('', { status: 502 })));
      fireEvent.change(field().date, { target: { value: '2026-12-15' } });
      fireEvent.change(field().reason, { target: { value: 'Call Priya' } });
      submit();
      await settle(50);
      expect([field().date.value, field().reason.value]).toEqual(['2026-12-15', 'Call Priya']);
    });

    it.each([
      ['a Done job', { status: 'done' as const }],
      ['an archived job', { status: 'applied' as const, archived: true }],
    ])('%s with none set: no way to add one', async (_l, o) => {
      await open(detail(1, o));
      if (o.status === 'done') {
        expect(screen.queryByRole('button', { name: /follow-up/i })).toBeNull();
        expect(within(await openActions()).queryByRole('menuitem', { name: /follow-up/i })).toBeNull();
      }
    });

    it.each([
      ['a Done job', { status: 'done' as const }, 'finished'],
      ['an archived job', { status: 'done' as const, archived: true }, 'archived'],
    ])('%s with a follow-up says it and why it is not listed, and the menu clears it', async (_l, o, why) => {
      await open(detail(1, { ...o, followUpOn: '2026-12-01', followUpReason: 'Ask Priya' }));
      expect(screen.getByText(`Follow up on Tue, Dec 1: Ask Priya. Not in Follow up while ${why}.`)).toBeTruthy();
      fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Clear follow-up' }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: null }]));
    });

    it('Applied from the stage menu sends today', async () => {
      await open(detail(1, { status: 'screening' }));
      await stageMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Applied' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'applied', from: 'screening', today: '2026-11-28' } }]));
    });

    it('the line button opens the menu: a quick day saves at once, and a second one goes too', async () => {
      await open(detail(1, { status: 'applied' }));
      expect(line().getAttribute('aria-label')).toBe('Set a follow-up');
      press(line()); fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 week/ }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-05' }]));
      await settle(360); // the second press is not a double press of the first
      press(line()); fireEvent.click(screen.getByRole('menuitem', { name: /^In 3 days/ }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-05' }, { followUpOn: '2026-12-01' }]));
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(2));
    });

    it('no day to a day and back by Undo, with the focus on the line button', async () => {
      const qc = await openLive(detail(1, { status: 'applied' }));
      press(line()); fireEvent.click(screen.getByRole('menuitem', { name: /^In 1 week/ }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2026-12-05' }]));
      await show(detail(1, { status: 'applied', followUpOn: '2026-12-05' }), qc); // the day is stored: the page says it
      await waitFor(() => expect(line().getAttribute('aria-label')).toBe('Follow up on Sat, Dec 5. Change'));
      act(() => { (vi.mocked(toast).mock.calls.at(-1)![1] as { undo: { run: () => unknown } }).undo.run(); });
      await waitFor(() => expect(patches().at(-1)).toEqual({ followUpOn: null }));
      await show(detail(1, { status: 'applied' }), qc);
      await waitFor(() => expect(line().getAttribute('aria-label')).toBe('Set a follow-up'));
      await waitFor(() => expect(document.activeElement).toBe(line()));
    });

    it('"No follow-up" leaves "Set a follow-up", with the focus on it', async () => {
      const qc = await openLive(detail(1, { status: 'applied', followUpOn: '2026-12-01', followUpReason: 'No reply yet?' }));
      press(line()); fireEvent.click(screen.getByRole('menuitem', { name: 'No follow-up' }));
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: null }]));
      await show(detail(1, { status: 'applied' }), qc);
      await waitFor(() => expect(line().getAttribute('aria-label')).toBe('Set a follow-up'));
      await waitFor(() => expect(document.activeElement).toBe(line()));
    });

    it('the reason goes through the box, and the line button says it', async () => {
      const qc = await openLive(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      press(line()); fireEvent.click(screen.getByRole('menuitem', { name: 'Pick a date…' }));
      await screen.findByRole('dialog', { name: /^Follow up with/ });
      fireEvent.change(field().date, { target: { value: '2027-01-15' } });
      fireEvent.change(field().reason, { target: { value: 'Ask about the team' } });
      fireEvent.click(row().getByRole('button', { name: 'Save' }));
      await shut();
      await waitFor(() => expect(patches()).toEqual([{ followUpOn: '2027-01-15', followUpReason: 'Ask about the team' }]));
      await show(detail(1, { status: 'applied', followUpOn: '2027-01-15', followUpReason: 'Ask about the team' }), qc);
      await waitFor(() => expect(line().getAttribute('aria-label')).toBe('Follow up on Fri, Jan 15: Ask about the team. Change'));
      await waitFor(() => expect(document.activeElement).toBe(line()));
    });

    it('a save refused keeps the box and its words, and the line is untouched', async () => {
      await open(detail(1, { status: 'applied', followUpOn: '2026-12-01' }));
      const said = line().textContent; // read before the box opens: the page behind it is hidden from the accessibility tree
      server.use(http.patch('*/api/jobs/1', () => new HttpResponse('', { status: 502 })));
      press(line()); fireEvent.click(screen.getByRole('menuitem', { name: 'Pick a date…' }));
      await screen.findByRole('dialog', { name: /^Follow up with/ });
      fireEvent.change(field().date, { target: { value: '2026-12-15' } });
      fireEvent.change(field().reason, { target: { value: 'Call Priya' } });
      submit();
      await settle(50);
      expect([field().date.value, field().reason.value]).toEqual(['2026-12-15', 'Call Priya']);
      // The dialog is open, so the page behind it is hidden from the accessibility tree: the line is read off the element.
      expect(document.querySelector('[data-follow-line]')!.textContent).toBe(said);
    });
  });

  it('a possible duplicate shows the note with the name link; Different job is in the bar', async () => {
    const onOpen = vi.fn();
    server.use(http.post('*/api/jobs/:id/not-duplicate', rec('POST')));
    serve(detail(2, { status: 'initialized', duplicateOf: { id: 1, company: 'Acme', companySource: 'post', via: [], url: 'https://x.com/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } }));
    renderWithClient(<DetailSheet id={2} onClose={vi.fn()} onOpen={onOpen} />);
    expect(await screen.findByText(/^Looks like the same role as/)).toBeTruthy();
    // Re-score, research and re-read would skip the decision (or wait on a research that never ran): only the note's buttons carry it on.
    const m = await openActions();
    for (const name of ['Score again', 'Research the company again', 'Research now', 'Read the post again']) expect(within(m).queryByRole('menuitem', { name })).toBeNull();
    expect(within(m).getByRole('menuitem', { name: 'Archive' })).toBeTruthy();
    fireEvent.keyDown(m, { key: 'Escape' }); // shut before the note's buttons below: the sheet is aria-hidden while a menu is open
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Acme - Engineer' }));
    expect(onOpen).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Different job' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/not-duplicate', body: undefined }]));
  });

  it('a copy waiting for you: Same job and Different job in the bar, the posts compared', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: other, matchedBy: 'ai', matchConfidence: 61 }));
    expect(within(screen.getByRole('toolbar', { name: 'Actions for Co2' })).getByRole('button', { name: 'Same job' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Different job' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Same|Different)$/ })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Compare' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Compare the two posts' })).toBeTruthy();
  });

  it("the AI's reason shows once on the job's view: under the comparison, not in the note too", async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: other, matchedBy: 'ai', matchConfidence: 61, matchReason: 'Same team, same duties.' }));
    expect(screen.getAllByText('Same team, same duties.')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Why the AI thinks so, 61% sure' })).toBeTruthy();
  });

  it('a copy whose check did not finish is compared too, with no reason from before', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: other, matchFailed: true, matchReason: 'Old reason.' }));
    expect(screen.getByRole('heading', { name: 'Compare the two posts' })).toBeTruthy();
    expect(screen.queryByText(/Why the AI thinks so|Old reason/)).toBeNull();
  });

  it('several look-alikes: Compare opens, and the card toggles and the table read one list', async () => {
    const look = (id: number) => ({ job: { id, company: 'Co2', companySource: 'post' as const, via: [], url: `https://x.com/${id}`, status: 'done' as const, archived: false, title: `Role ${id}`, history: [] }, exact: true, via: 'title' as const, verdict: 'same' as const, dismissed: false, canDifferent: true as const, skills: { shared: 0, total: 0 } });
    // no confidence on the move's own summary: several look-alikes are compared all the same
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: look(11).job, matchedBy: 'title', looks: [look(11), look(12), look(13)] }));
    const cols = () => [...document.querySelectorAll<HTMLElement>('thead th[data-th]')].map((t) => t.dataset.th);
    const toggle = (id: number) => document.querySelector<HTMLElement>(`li[data-id="${id}"] button[aria-label*="able"], li[data-id="${id}"] button[aria-label^="Compare:"]`)!;
    expect(screen.getByRole('tab', { name: 'Compare' })).toBeTruthy();
    expect(cols()).toEqual(['11', '12']);
    expect(toggle(13).textContent).toBe('Compare');
    fireEvent.click(screen.getByRole('tab', { name: 'Job post' }), { button: 0 });
    fireEvent.click(toggle(13));
    expect(cols()).toEqual(['12', '13']);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Compare the posts' }));
    expect([toggle(11).textContent, toggle(13).textContent]).toEqual(['Compare', 'Remove from table']);
    expect(screen.getByText('2 of 2 in table. Replaced', { exact: false })).toBeTruthy();
  });

  it('a one-look moved copy after OK or Same: no "Different job" anywhere, "You said Same · Undo" on the card, and Undo brings the ask back', async () => {
    const job = { id: 11, company: 'Co2', companySource: 'post' as const, via: [], url: 'https://x.com/11', status: 'done' as const, archived: false, title: 'Role 11', history: [] };
    const asked = detail(2, { status: 'done', outcome: 'Abandoned', score: null, scoreDetail: null, duplicateOf: job, matchedBy: 'ai', matchConfidence: 90, moved: { eventId: 5, confidence: 90 },
      looks: [{ job, exact: false, via: 'ai', verdict: 'same', confidence: 90, dismissed: false, canDifferent: true, skills: { shared: 0, total: 0 } }] });
    await open({ ...asked, looks: [{ ...asked.looks![0], same: true }] });
    expect(screen.queryByRole('button', { name: /Different/ })).toBeNull();
    expect(screen.getByText('You said Same')).toBeTruthy();
    server.use(http.post('*/api/jobs/rejected/ok/undo', async ({ request }) => {
      calls.push({ method: 'POST', url: '/api/jobs/rejected/ok/undo', body: await request.json() });
      serve(asked);
      return HttpResponse.json({});
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo answer on Role 11' }), { detail: 0 });
    expect(await screen.findByRole('button', { name: 'Different job' })).toBeTruthy();
    expect(calls.at(-1)).toEqual({ method: 'POST', url: '/api/jobs/rejected/ok/undo', body: { items: [{ jobId: 2, eventId: 5 }] } });
    expect(screen.queryByText('You said Same')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it.each([['Same job', 'Different job', 'same'], ['Different job', 'Same job', 'not-duplicate']] as const)('an answer out from the bar\'s "%s" leaves its "%s" nothing to press', async (first, other, path) => {
    const job = { id: 11, company: 'Co2', companySource: 'post' as const, via: [], url: 'https://x.com/11', status: 'done' as const, archived: false, title: 'Role 11', history: [] };
    server.use(http.post(`*/api/jobs/:id/${path}`, () => new Promise<never>(() => undefined)));
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: job, matchedBy: 'ai', matchConfidence: 61 }));
    const button = (name: string) => screen.getByRole('button', { name });
    expect(button(other).getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(button(first));
    await waitFor(() => expect(button(other).getAttribute('aria-disabled')).toBe('true'));
  });

  it('an answer out from a look\'s row leaves the bar\'s "Different from all" nothing to press', async () => {
    const look = (id: number) => ({ job: { id, company: 'Co2', companySource: 'post' as const, via: [], url: `https://x.com/${id}`, status: 'done' as const, archived: false, title: `Role ${id}`, history: [] }, exact: true, via: 'title' as const, verdict: 'same' as const, dismissed: false, canDifferent: true as const, skills: { shared: 0, total: 0 } });
    server.use(http.post('*/api/jobs/:id/not-duplicate', () => new Promise<never>(() => undefined)));
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: look(11).job, matchedBy: 'title', looks: [look(11), look(12)] }));
    const all = () => screen.getByRole('button', { name: 'Different from all 2' });
    fireEvent.click(document.querySelector<HTMLElement>('li[data-id="11"] button[aria-label^="Different job from"]')!);
    await waitFor(() => expect(all().getAttribute('aria-disabled')).toBe('true'));
  });

  const valon = { id: 1, company: 'Valon', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
  const found = new Date(2026, 11, 20, 12).toISOString();
  it.each([
    ['moved', { status: 'done' as const, outcome: 'Abandoned' as const, moved: { eventId: 5, confidence: 82 } }],
    ['waiting', { status: 'initialized' as const, stopped: true }],
  ])('a known post %s: the status line says so, Compare says when research found it, and no AI reason', async (_name, o) => {
    await open(detail(2, { score: null, scoreDetail: null, duplicateOf: valon, matchedBy: 'post', matchConfidence: 82, matchReason: 'Old reason.', knownPostAt: found, ...o }));
    expect(screen.getByText('Another post of a job you have')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Compare the two posts' })).toBeTruthy();
    expect(screen.getByText('Research found this post on Dec 20.')).toBeTruthy();
    expect(screen.queryByText(/Why the AI thinks so|Old reason/)).toBeNull();
  });

  it('a known post with no date prints no found line', async () => {
    await open(detail(2, { status: 'initialized', stopped: true, score: null, scoreDetail: null, duplicateOf: valon, matchedBy: 'post', matchConfidence: 82 }));
    expect(screen.getByRole('heading', { name: 'Compare the two posts' })).toBeTruthy();
    expect(screen.queryByText(/Research found this post/)).toBeNull();
  });

  it('a known post: the history labels the original "Another post", other jobs as before', async () => {
    const o = (id: number) => ({ ...valon, id, title: `T${id}`, history: [], same: true });
    await open(detail(5, { company: 'Valon', matchedBy: 'post', duplicateOf: o(1) as never, companyJobs: [o(1), o(3)] }));
    const items = within(openHist('Valon')).getAllByRole('listitem');
    expect(within(items[0]).getByText('Another post')).toBeTruthy();
    expect(within(items[1]).getByText('Same role')).toBeTruthy();
  });

  it('the company history words a known post move as a post and an AI move as the AI\'s', async () => {
    const o = (id: number, over: object) => ({ ...valon, id, title: `T${id}`, same: true, history: [{ kind: 'done' as const, outcome: 'Abandoned' as const, byAi: true as const, at: found, ...over }] });
    await open(detail(5, { company: 'Valon', companyJobs: [o(3, { byPost: true }), o(1, {})] }));
    const items = within(openHist('Valon')).getAllByRole('listitem');
    expect(within(items[0]).getByText('Added as another post Dec 20')).toBeTruthy();
    expect(within(items[1]).getByText('Added by the AI to a job you have Dec 20')).toBeTruthy();
  });

  it('an overridden copy keeps Re-score and shows the sheet note with Undo; a similar role shows its sentence', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'ingested', duplicateOf: other, applyAgain: true, similarApplied: { ...other, id: 3, title: 'Other role', history: [{ kind: 'applied', at: '2026-12-02T12:00:00Z' }] } }));
    expect(screen.getByText(/You chose to apply again\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(within(await openActions()).getByRole('menuitem', { name: 'Score again' })).toBeTruthy();
    expect(screen.getByText(/^You applied for another Acme role:/)).toBeTruthy();
  });

  it('an overridden Initialized copy and a flagged Ingested job both keep Re-score (neither is a stopped copy)', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(2, { status: 'initialized', duplicateOf: other, applyAgain: true }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Score again' })).toBeTruthy();
  });

  it('a flagged Ingested job keeps Re-score and its score tile', async () => {
    const other = { id: 1, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
    await open(detail(3, { status: 'ingested', duplicateOf: other }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Score again' })).toBeTruthy();
    expect(screen.getByTestId('score')).toBeTruthy();
  });

  it('a possible duplicate with no score shows no "-" score tile; a pasted post\'s source reads "Pasted text", not its link', async () => {
    await openOn('Job post')(detail(2, { status: 'initialized', score: null, scoreDetail: null, companyResearch: null, pasted: true, url: 'https://www.linkedin.com/login', duplicateOf: { id: 1, company: 'Acme', companySource: 'post', via: [], url: 'https://x.com/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } }));
    expect(screen.queryByTestId('score')).toBeNull();
    const jd = within(screen.getByText('Source').closest('dl') as HTMLElement);
    expect(jd.getByText('Pasted text')).toBeTruthy();
    expect(jd.queryByText('https://www.linkedin.com/login')).toBeNull();
  });

  it('a job read from its link shows the link as its source, and its score tile', async () => {
    await openOn('Job post')(detail(1));
    expect(screen.getByTestId('score')).toBeTruthy();
    expect(within(screen.getByText('Link').closest('dl') as HTMLElement).getByRole('link', { name: 'https://x.test/1' })).toBeTruthy();
  });

  it('a job not flagged has no duplicate note', async () => {
    await open(detail(1));
    expect(screen.queryByRole('button', { name: /^Different/ })).toBeNull();
    const m = await openActions();
    for (const name of ['Score again', 'Research the company again', 'Read the post again']) expect(within(m).getByRole('menuitem', { name })).toBeTruthy();
  });

  describe('a job added by hand', () => {
    const hand = (o: Partial<JobDetail> = {}) => detail(1, { byHand: true, score: null, scoreDetail: null, url: '', status: 'ingested', ...o });
    it('with no link: no Open post, no Re-read, no Link row, Timeline starts "Added by hand"', async () => {
      await open(hand());
      expect(screen.queryByText('Open post')).toBeNull(); // not a role query: React drops an empty href, so the link role would be absent anyway
      const m = await openActions(); // nothing to read again, so the item is not offered; open first, or the absence proves nothing
      expect(within(m).queryByRole('menuitem', { name: 'Read the post again' })).toBeNull();
      fireEvent.keyDown(m, { key: 'Escape' });
      await openTab('Job post');
      await openTab(/^Progress/);
      expect(screen.queryByText('Link', { selector: 'dt' })).toBeNull();
      expect(screen.getByText(/Added by hand/)).toBeTruthy();
      expect(screen.queryByText(/Link added/)).toBeNull();
    });
    it('pasted text with no link still shows its Source row', async () => {
      await openOn('Job post')(hand({ pasted: true }));
      expect(screen.getByText('Source', { selector: 'dt' })).toBeTruthy();
    });
    it('with a link it keeps Open post and Re-read', async () => {
      await open(hand({ url: 'https://x.test/j' }));
      expect(screen.getByRole('link', { name: /^Open post/ })).toBeTruthy();
      const m = await openActions();
      expect(within(m).getByRole('menuitem', { name: 'Read the post again' }).getAttribute('aria-disabled')).toBe(null);
      fireEvent.keyDown(m, { key: 'Escape' });
      await openTab(/^Progress/);
      expect(screen.getByText(/Added by hand/)).toBeTruthy();
    });
    it('a job read from a link says "Link added"', async () => {
      await openOn(/^Progress/)(detail(1));
      expect(screen.getByText(/Link added/)).toBeTruthy();
    });
    it('unscored: the Why tab says so and its Score it posts a score run', async () => {
      await open(hand());
      expect(screen.getByRole('tab', { name: 'Why' })).toBeTruthy();
      expect(screen.getByText(/^No AI score yet/).textContent).toBe(`${copy.yours.handNoAi} ${copy.yours.scoreIt}`);
      expect(screen.getByRole('button', { name: copy.yours.scoreIt }).className).toMatch(/(^|\s)underline(\s|$)/);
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
      expect(within(await openActions()).queryByRole('menuitem', { name: 'Score again' })).toBeNull();
    });
    it.each([
      ['scored by the AI', { score: 5, scoreDetail: { score: 5, rationale: 'Ok.', strengths: [], gaps: [], dealbreakersHit: [] } }],
      ['whose score ran empty', { unscored: true }],
      ['with no profile', { noProfile: true }],
    ] as const)('a hand job %s keeps Re-score', async (_n, o) => {
      await open(hand(o as Partial<JobDetail>));
      expect(within(await openActions()).getByRole('menuitem', { name: 'Score again' })).toBeTruthy();
    });
    it('with no profile only the set-up text shows, with no Score it', async () => {
      await open(hand({ noProfile: true }));
      expect(screen.getAllByText(/Add your resume and preferences/)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
    });
    it('a hand job whose score ran empty shows one Why tab and no Score it', async () => {
      await open(hand({ unscored: true }));
      expect(screen.getAllByRole('tab', { name: /^Why/ })).toHaveLength(1);
      expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
    });
    // A re-render that moves no focus: the job's cache entry changes under the open view.
    let qc: ReturnType<typeof testQueryClient>;
    const again = () => act(async () => { qc.setQueryData<JobDetail>(['job', 1], (x) => ({ ...x!, notes: `${x!.notes}.` })); await new Promise((r) => setTimeout(r, 20)); });
    const mounted = async (d: JobDetail) => {
      serve(d);
      qc = testQueryClient();
      render(<QueryClientProvider client={qc}><DetailSheet id={d.id} onClose={vi.fn()} /></QueryClientProvider>);
      await screen.findByRole('button', { name: 'Close' });
    };
    // Focus left on nothing after Score it goes to the Why, until the user moves it out of the Why; a change to the job re-renders the view.
    it.each([
      ['left on Score it', false, 'why'],
      ['moved out of the Why first', true, 'box'],
    ] as const)('after Score it, focus %s, then lost', async (_n, moveOut, want) => {
      await mounted(hand());
      const btn = screen.getByRole('button', { name: copy.yours.scoreIt });
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(1));
      if (moveOut) screen.getByRole('heading', { level: 2 }).focus();
      (document.activeElement as HTMLElement).blur();
      await again();
      const a = document.activeElement as HTMLElement;
      // `box`: the pane holds focus that was lost in it (never the body), and it does not go on to the Why.
      expect(a.hasAttribute('data-job-host') ? 'box' : a.dataset.testid).toBe(want);
    });
    it('focus goes to the Why once: lost again later, it stays where it fell', async () => {
      await mounted(hand());
      const btn = screen.getByRole('button', { name: copy.yours.scoreIt });
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(1));
      btn.blur();
      const focus = vi.spyOn(HTMLElement.prototype, 'focus');
      await again();
      expect((document.activeElement as HTMLElement).dataset.testid).toBe('why');
      expect((focus.mock.contexts as HTMLElement[]).filter((e) => e.dataset.testid === 'why')).toHaveLength(1);
      focus.mockRestore();
      (document.activeElement as HTMLElement).blur();
      await again();
      // The pane holds focus that was lost in it; it does not go back to the Why.
      expect(document.activeElement).toBe(document.querySelector('[data-job-host]'));
    });
    it('a Score it that failed can be pressed again, and its failure pulls no focus later', async () => {
      server.use(http.post('*/api/jobs/:id/run', rec('POST', () => HttpResponse.json({ message: 'boom' }, { status: 500 }))));
      await mounted(hand());
      const btn = screen.getByRole('button', { name: copy.yours.scoreIt });
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      btn.blur();
      await again();
      // The pane holds focus that was lost in it; it does not go back to the Why.
      expect(document.activeElement).toBe(document.querySelector('[data-job-host]'));
      fireEvent.click(screen.getByRole('button', { name: copy.yours.scoreIt }));
      await waitFor(() => expect(calls.filter((c) => c.url === '/api/jobs/1/run')).toHaveLength(2));
    });
    // A hand job's Why stays while a run is out with no score yet, so Score it's focus has somewhere to go.
    it('a hand job with no score keeps its Why tab while its run is out', async () => {
      await open(hand({ progress: { step: 2, label: 'Quick check' } }));
      expect(screen.getByTestId('why')).toBeTruthy();
    });
    it('while a run is queued there is no Score it', async () => {
      await open(hand({ progress: { step: 2, label: 'Researching' } }));
      expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
    });
    it('a hand job you rated keeps its Why tab, headed by your score, while a run is queued', async () => {
      await open(hand({ score: 6, ratedByYou: 2, progress: { step: 4, label: 'x' } }));
      expect(screen.getByRole('tab', { name: 'Why 6.0' })).toBeTruthy();
    });
    it('a failed read with no link offers no Retry the link', async () => {
      server.use(http.post('*/api/jobs/:id/source', rec('POST')));
      await open(hand({ status: 'initialized', error: { run: 'read', kind: 'needs_login', message: 'x' } }));
      expect(screen.getByRole('button', { name: 'Read it' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
  });

  it('Ask about opens the job\'s chat, and the job stays', async () => {
    const onChat = vi.fn(), onClose = vi.fn();
    serve(detail(1, { status: 'ingested' }));
    renderWithClient(<DetailSheet id={1} onClose={onClose} onChat={onChat} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Co1' }));
    expect(onChat).toHaveBeenCalledWith(1);
    expect(onClose).not.toHaveBeenCalled();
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
    expect(screen.getByRole('heading', { name: 'Job detail' })).toBeTruthy(); // headed while it loads
    release();
    expect(await screen.findByText("This job isn't here any more")).toBeTruthy(); // and by the visible title once it is gone
    expect(screen.getByRole('status')).toBe(region); // the same element, not a new one that mounted with its text
    expect(region.textContent).toMatch(/^It was deleted/);
    expect(within(screen.getByRole('region', { name: 'Open job' })).getByRole('heading', { name: "This job isn't here any more" })).toBeTruthy();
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

    // Every kind of refresh the app fires (the shared REFRESHED set, the exact ['job', id] key), each through its real hook.
    function Fire() {
      const status = useSetStatus({ silent: true }), note = useSetNote(9), create = useCreateJobs(), manual = useCreateManual();
      return <>
        <button onClick={() => status.mutate({ id: 9, status: 'applied' })}>fire status</button>
        <button onClick={() => note.mutate({ note: { skills: 'x' } })}>fire note</button>
        <button onClick={() => create.mutate({ urls: [] })}>fire create</button>
        <button onClick={() => manual.mutate({} as never)}>fire manual</button>
      </>;
    }
    const FIRES = ['fire status', 'fire note', 'fire create', 'fire manual'];
    const serveWrites = () => server.use(
      http.patch('*/api/jobs/:id/status', () => HttpResponse.json({})), http.put('*/api/jobs/:id/scores', () => HttpResponse.json({})),
      http.post('*/api/jobs', () => HttpResponse.json({})), http.post('*/api/jobs/manual', () => HttpResponse.json({})),
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })), http.get('*/api/activity', () => HttpResponse.json({})),
    );
    const mountJob = async (status = 404) => {
      serveWrites();
      answer(status);
      const qc = createQueryClient();
      qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retryDelay: 0 } });
      render(<QueryClientProvider client={qc}><DetailSheet id={9} onClose={vi.fn()} /><Fire /></QueryClientProvider>);
      return status === 404 ? screen.findByText("This job isn't here any more") : screen.findByText("Couldn't load this job");
    };

    it.each(FIRES)('404: %s refreshes the job queries but does not ask for the missing job again or flip its notice to Loading', async (fire) => {
      await mountJob();
      expect(hits).toBe(1);
      fireEvent.click(screen.getByText(fire));
      await settle(100);
      expect(hits).toBe(1);
      expect(screen.getByText("This job isn't here any more")).toBeTruthy();
      expect(screen.queryByText('Loading')).toBeNull();
    });

    it.each(FIRES)('%s: a 503 job still refreshes (only a 404 is left alone; a healthy one is in the one-client test below)', async (fire) => {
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
  const states: [string, JobDetail][] = [
    ['a failed read', job({ error: readError })],
    ['failed research on an initialized job', job({ error: { run: 'research', kind: 'unknown', message: 'Reached maximum number of turns (12)' } })],
    ['a job being read', job({ progress: { step: 1, label: 'Reading' } })],
    ['the normal view', detail(1, { url })],
  ];
  const phone = () => vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
  afterEach(() => { vi.unstubAllGlobals(); });
  it.each(states.flatMap(([name, d]) => [[name, 'desktop', d], [name, 'phone', d]] as const))('%s, %s: exactly one Open post, to the post in a new tab', async (_name, size, d) => {
    if (size === 'phone') phone();
    await open(d);
    // The phone's way out is 44 px high.
    if (size === 'phone') expect(screen.getByRole('button', { name: 'Close' }).className.split(/\s+/)).toContain('h-11');
    const links = screen.queryAllByRole('link', { name: /^Open post/ });
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe(url);
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
  });
  it.each(['desktop', 'phone'])('a failed job with no URL, %s: no Open post', async (size) => {
    if (size === 'phone') phone();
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
