import { onTestFinished } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Profiler, useState } from 'react';
import { http, HttpResponse, delay } from 'msw';
import type { ApplyData, ApplyFrame, ApplyRunDetail, ApplyRunView } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { clock, shortDate } from '@/lib/format';
import { toast } from '@/lib/messages';
import { MessageBar } from '@/features/shell/MessageBar';
import { ApplyPanel, type PanelMode } from './ApplyPanel';
import { beforeFrames, lastFrames, rememberReopen, RunLive } from './RunLive';

const AT = '2026-11-28T10:42:00.000Z';
const detail = (o: Partial<ApplyRunDetail> = {}): ApplyRunDetail => ({
  id: 1, jobId: 101, company: 'Northwind Robotics', title: 'Senior Backend Engineer', score: 8.4, state: 'running', reason: null, turn: null, pos: null,
  filled: false, line: 'Typing your phone number', startedAt: AT, endedAt: null, jobBack: true,
  control: 'agent', steps: [{ at: AT, kind: 'ok', text: 'Opened the job post', sub: 'job-boards.greenhouse.io' }, { at: AT, kind: 'now', text: 'Typing your phone number' }],
  questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: 'job-boards.greenhouse.io', stepOf: null, page: 1, appliedBefore: null, savedResume: null, pageUrl: null, reopenOf: null, opening: false, startBlock: null, ...o,
});
const view = (id: number, company: string): ApplyRunView => ({ id, jobId: 100 + id, company, title: 'Engineer', score: 7, state: 'queued', reason: null, turn: null, pos: id, filled: false, line: '', startedAt: null, endedAt: null, jobBack: false });

type Hit = { method: string; path: string; body: string };
/** Serves the run (`d` may change between reads), the queue and the live frames in order (then 204s); records every write. */
function serve(get: () => ApplyRunDetail, { frames = [] as ApplyFrame[], queue = [] as ApplyRunView[] } = {}) {
  const hits: Hit[] = [];
  const write = async ({ request }: { request: Request }) => {
    const u = new URL(request.url);
    hits.push({ method: request.method, path: `${u.pathname}${u.search}`, body: await request.text() });
    return new HttpResponse(null, { status: 204 });
  };
  server.use(
    http.get('*/api/apply/runs/:id', () => HttpResponse.json(get())),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue, finished: [], paused: false, enabled: true, needsYou: 0 } satisfies ApplyData)),
    http.get('*/api/apply/live', async ({ request }) => {
      const after = Number(new URL(request.url).searchParams.get('after'));
      const f = frames.find((x) => x.seq > after);
      if (f) return HttpResponse.json(f);
      await delay(30);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post('*/api/apply/runs/:id/*', write),
    http.delete('*/api/apply/runs/:id', write),
    http.post('*/api/jobs/:id/apply-again', write),
    http.post('*/api/apply', write),
    // An ended run reads its job for the post's address.
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json({ id: Number(params.id), url: `https://jobs.example/${params.id}` })),
  );
  return hits;
}
const props = (mode: PanelMode = 'side') => ({ runId: 1, mode, onMode: vi.fn(), onClose: vi.fn(), onOpenJob: vi.fn(), onSettings: vi.fn(), onApplying: vi.fn(), onChat: vi.fn() });
/** The run's own Stop: while the run loads, a dead one holds its place. */
const liveStop = () => waitFor(() => { const b = screen.getByRole('button', { name: 'Stop' }); expect(b.dataset.stop).toBeTruthy(); return b; });
const panel = () => screen.findByRole('complementary', { name: 'Apply for me' });
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const btn = (name: string | RegExp) => screen.getByRole('button', { name });
/** A tool of the panel: its icon alone, named by `aria-label`, with the same words as its tooltip. */
const iconOnly = (name: string) => {
  const b = btn(name);
  expect([b.getAttribute('aria-label'), b.title, b.textContent], name).toEqual([name, name, '']);
  expect(b.querySelector('svg'), name).toBeTruthy();
  expect([b.getAttribute('data-size'), b.classList.contains('size-9')], `${name}: square`).toEqual(['icon-lg', true]);
};

/** A button that lets the agent go on is off for a moment after it appears. */
const armed = async (name: string | RegExp) => { const b = () => screen.getAllByRole('button', { name }).at(-1)!; await waitFor(() => expect(b().getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 }); return b(); };
describe('ApplyPanel', () => {
  afterEach(() => { vi.useRealTimers(); lastFrames.clear(); beforeFrames.clear(); toast.dismiss(); });

  it('while the agent drives, a frame is one commit of the live page, not two', async () => {
    const frames = Array.from({ length: 10 }, (_, i): ApplyFrame => ({ seq: i + 1, runId: 1, jpeg: `F${i + 1}`, path: '/', host: 'h' }));
    serve(() => detail(), { frames });
    let commits = 0;
    renderWithClient(
      <Profiler id="live" onRender={() => commits++}>
        <RunLive runId={1} jobId={101} enabled={false} you={false} pageUrl={null} reloadable={false} endedAt={null} reopenOf={null} />
      </Profiler>,
    );
    await waitFor(() => expect(screen.getByRole<HTMLImageElement>('img', { name: 'Live view of the application page' }).src).toContain('F10'), { timeout: 5000 });
    // One per frame, and a few for the mount.
    expect(commits).toBeGreaterThanOrEqual(10);
    expect(commits).toBeLessThanOrEqual(14);
  });

  describe('a posting already applied to', () => {
    const other = { id: 36, company: 'Rula', companySource: 'post' as const, via: [], url: 'https://x/36', status: 'done' as const, archived: false, title: 'Staff SWE', history: [{ kind: 'applied' as const, at: '2026-12-02T12:00:00Z' }, { kind: 'done' as const, outcome: 'Rejected' as const, at: '2026-12-07T12:00:00Z' }] };
    const off = (el: HTMLElement) => el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
    const renderRun = (o: Partial<ApplyRunDetail>, onOpenJob = vi.fn()) => {
      const hits = serve(() => detail({ jobId: 9, appliedBefore: other, ...o }));
      renderWithClient(<ApplyPanel {...props()} onOpenJob={onOpenJob} />);
      return hits;
    };

    it('applied-before: says where you applied, nothing was sent; Re-apply (confirmed) clears the block and starts over; Remove closes', async () => {
      const hits = renderRun({ state: 'stopped', reason: 'applied-before' });
      const bold = await screen.findByText('Stopped before filling anything.');
      expect(bold.tagName).toBe('B');
      const box = bold.parentElement!;
      expect(box.textContent).toBe(`Stopped before filling anything. You already applied to this posting on ${shortDate('2026-12-02T12:00:00Z')} (Rula - Staff SWE), and Rula rejected you on ${shortDate('2026-12-07T12:00:00Z')}. Nothing was sent.`);
      expect(screen.getByText('Nothing was sent.')).toBeTruthy();
      expect(screen.getByText("The agent checks the employer's own page because boards repost the same job under other titles.")).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
      expect(hits).toEqual([]); // the first press only arms
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      await waitFor(() => expect(hits.map((c) => c.path)).toEqual(['/api/jobs/9/apply-again', '/api/apply/runs/1/start-over']));
      expect(JSON.parse(hits[0].body)).toEqual({ on: true });
      await armed('Remove');
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(hits.at(-1)?.path).toBe('/api/apply/runs/1?action=close'));
    });

    it('names the applied job as a link that opens it', async () => {
      const onOpenJob = vi.fn();
      renderRun({ state: 'stopped', reason: 'applied-before' }, onOpenJob);
      fireEvent.click(await screen.findByRole('button', { name: 'Rula - Staff SWE' }));
      expect(onOpenJob).toHaveBeenCalledWith(36);
    });

    it('copy-pending: says it waits in the queue for your answer; no Start over or Apply anyway', async () => {
      renderRun({ state: 'closed', reason: 'copy-pending', endedAt: AT });
      expect(await within(await panel()).findByText('Stopped: you may already have applied to this posting, so it waits in the queue for your answer')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Re-apply/ })).toBeNull();
    });

    it('applied-before: no rejection clause when the other job was not rejected', async () => {
      renderRun({ state: 'stopped', reason: 'applied-before', appliedBefore: { ...other, history: [other.history[0]] } });
      const bold = await screen.findByText('Stopped before filling anything.');
      expect(bold.parentElement!.textContent).toBe(`Stopped before filling anything. You already applied to this posting on ${shortDate('2026-12-02T12:00:00Z')} (Rula - Staff SWE). Nothing was sent.`);
    });

    it('copy-applied after the form was filled: its own lead, never "Stopped before filling anything" or "this posting"; names the copy and its history; Not submitted', async () => {
      renderRun({ state: 'stopped', reason: 'copy-applied', filled: true });
      const bold = await screen.findByText('Removed: a copy of a job you already applied to');
      const box = bold.parentElement!;
      expect(box.textContent).toContain('Rula - Staff SWE');
      expect(box.textContent).toContain(`You applied on ${shortDate('2026-12-02T12:00:00Z')}`);
      expect(screen.getByText('Not submitted.')).toBeTruthy();
      expect(screen.queryByText(/Stopped before filling anything/)).toBeNull();
      expect(screen.queryByText(/this posting/)).toBeNull();
      expect(screen.queryByText(/boards repost/)).toBeNull();
    });

    it('no Re-apply once the job has left the Inbox (jobBack false)', async () => {
      renderRun({ state: 'stopped', reason: 'applied-before', jobBack: false });
      await screen.findByRole('button', { name: 'Remove' });
      expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull();
    });

    it('a requeue the server skips shows its reason', async () => {
      renderRun({ state: 'closed', reason: 'copy-applied' });
      server.use(http.post('*/api/apply', () => HttpResponse.json({ queued: [], skipped: [{ id: 9, why: 'not-in-inbox' }] })));
      fireEvent.click(await screen.findByRole('button', { name: 'Re-apply' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't start: the job is no longer in the Inbox.");
    });

    it('a later successful requeue clears the earlier skipped reason', async () => {
      renderRun({ state: 'closed', reason: 'copy-applied' });
      server.use(http.post('*/api/apply', () => HttpResponse.json({ queued: [], skipped: [{ id: 9, why: 'not-in-inbox' }] })));
      fireEvent.click(await screen.findByRole('button', { name: 'Re-apply' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      await screen.findByRole('alert');
      server.use(http.post('*/api/apply', () => HttpResponse.json({ queued: [{ jobId: 9, runId: 2 }], skipped: [] })));
      fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('Remove is disabled while the Apply anyway sequence runs', async () => {
      const hits = renderRun({ state: 'stopped', reason: 'applied-before' });
      server.use(http.post('*/api/jobs/:id/apply-again', async () => { await delay(300); return new HttpResponse(null, { status: 204 }); }));
      fireEvent.click(await screen.findByRole('button', { name: 'Re-apply' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      await waitFor(() => expect(off(screen.getByRole('button', { name: 'Remove' }))).toBe(true));
      await waitFor(() => expect(hits.map((c) => c.path)).toEqual(['/api/apply/runs/1/start-over']));
      await waitFor(() => expect(off(screen.getByRole('button', { name: 'Remove' }))).toBe(false));
    });

    it('copy-applied (a removed run): Re-apply clears the block and queues the job again; there is no Remove', async () => {
      const hits = renderRun({ state: 'closed', reason: 'copy-applied' });
      await screen.findByRole('button', { name: 'Re-apply' });
      expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      await waitFor(() => expect(hits.map((c) => c.path)).toEqual(['/api/jobs/9/apply-again', '/api/apply']));
      expect(JSON.parse(hits[1].body)).toEqual({ ids: [9] });
    });

    it('a failed apply-again does not start the run over', async () => {
      const hits = renderRun({ state: 'stopped', reason: 'applied-before' });
      server.use(http.post('*/api/jobs/:id/apply-again', () => new HttpResponse(null, { status: 500 })));
      fireEvent.click(await screen.findByRole('button', { name: 'Re-apply' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
      await wait(150);
      expect(hits.map((c) => c.path)).toEqual([]);
    });

    it('no appliedBefore (the other job is gone): still stopped before filling, with no name and no date', async () => {
      renderRun({ state: 'stopped', reason: 'applied-before', appliedBefore: null });
      expect((await screen.findByText('Stopped before filling anything.')).parentElement!.textContent).toBe('Stopped before filling anything. You already applied to this posting. Nothing was sent.');
      expect(screen.getByText('Nothing was sent.')).toBeTruthy();
      expect(screen.queryByText(/Invalid Date/)).toBeNull();
    });
  });



  it('side: head, title, pill, Take control / Stop, Expand / Close, the page and What the agent did with times', async () => {
    serve(() => detail({ state: 'starting', steps: [{ at: AT, kind: 'now', text: 'Opening the job post', sub: 'job-boards.greenhouse.io' }] }));
    renderWithClient(<ApplyPanel {...props()} />);
    const p = await panel();
    expect(await within(p).findByText('Northwind Robotics', { selector: '[data-run-company]' })).toBeTruthy();
    expect(within(p).getByText('Senior Backend Engineer')).toBeTruthy();
    expect(within(p).getByText('Starting')).toBeTruthy();
    for (const n of ['Take control', 'Stop', 'Expand', 'Close']) expect(within(p).getByRole('button', { name: n })).toBeTruthy();
    expect(within(p).getByText('Opening the post…')).toBeTruthy();
    const steps = within(p).getByRole('region', { name: 'What the agent did' });
    expect(within(steps).getByText(/^started \d/)).toBeTruthy();
    expect(within(steps).getByText('Opening the job post')).toBeTruthy();
    expect(within(steps).getByText('now')).toBeTruthy();
  });

  it('running: Agent has control, the steps with their times, no card of its own', async () => {
    serve(() => detail());
    renderWithClient(<ApplyPanel {...props()} />);
    const p = await panel();
    expect(await within(p).findByText('Agent has control')).toBeTruthy();
    const ok = within(p).getByText('Opened the job post').closest('li')!;
    expect(ok.textContent).toMatch(/job-boards\.greenhouse\.io\d{1,2}:42/);
    expect(within(p).queryByText(/Hand back|Not submitted|Nothing was sent/, { ignore: '[aria-hidden]' })).toBeNull();
  });

  it('Take control POSTs control {take:true}; the pill becomes You have control with the control card, Hand back and the blue outline', async () => {
    let d = detail();
    const hits = serve(() => d, { frames: [{ seq: 1, runId: 1, jpeg: 'MINE', path: '/apply', host: 'job-boards.greenhouse.io' }] });
    renderWithClient(<ApplyPanel {...props()} />);
    await screen.findByText('Agent has control');
    d = detail({ control: 'user' });
    fireEvent.click(btn('Take control'));
    await waitFor(() => expect(hits).toEqual([{ method: 'POST', path: '/api/apply/runs/1/control', body: '{"take":true}' }]));
    expect(await screen.findByText('You have control', { selector: '[data-pill]' })).toBeTruthy();
    expect(screen.getByText(/Click and type in the form below\. The agent is paused and watches/)).toBeTruthy();
    // Said once beside the status pill, by the line above the page: the card has no heading that repeats it.
    expect(screen.getAllByText(/You have control/, { ignore: '[data-pill]' }).map((e) => e.closest('p')?.textContent)).toEqual(['You have control. Type in the page; the agent waits.']);
    expect(screen.getByAltText('Live view of the application page').closest('.ring-2')).toBeTruthy();
    // One way to hand back: the card's.
    expect(screen.queryByRole('button', { name: 'Hand back' })).toBeNull();
    // Blue, in both themes, with a ring of its own for the keyboard: never the default green (ui-spec, "blue Hand back").
    const classes = btn('Hand back to the agent').className.split(' ');
    expect(classes).toEqual(expect.arrayContaining(['bg-blue-600', 'text-white', 'hover:bg-blue-700', 'focus-visible:border-blue-600', 'focus-visible:ring-blue-600/50', 'dark:focus-visible:ring-blue-400/60']));
    expect(classes.filter((c) => /primary/.test(c))).toEqual([]);
    fireEvent.click(await armed('Hand back to the agent'));
    await waitFor(() => expect(hits.at(-1)).toEqual({ method: 'POST', path: '/api/apply/runs/1/control', body: '{"take":false}' }));
  });



  it('input reaches the run only while you have control', async () => {
    let d = detail();
    const hits = serve(() => d, { frames: [{ seq: 1, runId: 1, jpeg: 'MINE', path: '/apply', host: 'job-boards.greenhouse.io' }] });
    renderWithClient(<ApplyPanel {...props()} />);
    const page = await screen.findByLabelText('Application page: click and type here');
    expect(screen.getByAltText('Live view of the application page').closest('.ring-2')).toBeNull();
    fireEvent.click(page);
    fireEvent.keyDown(page, { key: 'Enter' });
    await wait();
    expect(hits).toEqual([]);
    d = detail({ control: 'user' });
    await screen.findByText('You have control', { selector: '[data-pill]' }, { timeout: 3000 });
    fireEvent.keyDown(screen.getByLabelText('Application page: click and type here'), { key: 'Enter' });
    await waitFor(() => expect(hits).toEqual([{ method: 'POST', path: '/api/apply/runs/1/input', body: '{"type":"key","key":"Enter"}' }]));
  });

  it('a reopen that is loading says it is opening the last page', async () => {
    serve(() => detail({ state: 'starting', reopenOf: 3, opening: true }));
    renderWithClient(<ApplyPanel {...props()} />);
    const p = await panel();
    expect(await within(p).findByText('Opening the last page…')).toBeTruthy();
    expect(within(p).queryByText('Opening the post…')).toBeNull();
  });

  it("frames of another run id are not shown, and never replace this run's frame", async () => {
    const frames: ApplyFrame[] = [{ seq: 1, runId: 2, jpeg: 'OTHER', path: '/x', host: 'other.test' }];
    serve(() => detail(), { frames });
    renderWithClient(<ApplyPanel {...props()} />);
    await screen.findByText('Agent has control');
    await wait(250);
    expect(screen.queryByRole('img', { name: 'Live view of the application page' })).toBeNull();
    expect(screen.getByText('Opening the post…')).toBeTruthy();
    frames.push({ seq: 2, runId: 1, jpeg: 'MINE', path: '/apply', host: 'job-boards.greenhouse.io' }, { seq: 3, runId: 2, jpeg: 'OTHER', path: '/x', host: 'other.test' }, { seq: 4, runId: null });
    const img = await screen.findByRole('img', { name: 'Live view of the application page' });
    expect(img.getAttribute('src')).toBe('data:image/jpeg;base64,MINE');
    await wait(400);
    expect(screen.getByRole('img', { name: 'Live view of the application page' }).getAttribute('src')).toBe('data:image/jpeg;base64,MINE');
    expect(screen.getByText('job-boards.greenhouse.io/apply')).toBeTruthy();
  });

  describe('the address bar and the last picture', () => {
    const frame: ApplyFrame = { seq: 1, runId: 1, jpeg: 'MINE', path: '/apply', host: 'job-boards.greenhouse.io' };
    const RELOAD = 'Reload the page (what is typed may clear)';
    const CLOSED = 'Reload the page (closed)';
    const off = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';

    it('ended with a frame: grey, tagged with its closing time, kept for a later look', async () => {
      let d = detail();
      serve(() => d, { frames: [frame] });
      const first = renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('img', { name: 'Live view of the application page' });
      expect(screen.queryByText(/Not the live page/)).toBeNull();
      first.unmount();
      d = detail({ state: 'closed', reason: 'timed-out', endedAt: AT });
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText(`Last picture, ${clock(AT)}. Not the live page.`)).toBeTruthy();
      expect(screen.getByRole('img', { name: 'Last picture of the application page' }).className).toContain('grayscale');
      expect(screen.queryByLabelText('Application page: click and type here')).toBeNull();
      expect(screen.queryByText('No picture of this page')).toBeNull();
    });

    it('ended without a frame: says there is no picture, and the address is the page', async () => {
      serve(() => detail({ state: 'closed', reason: 'timed-out', endedAt: AT, pageUrl: 'https://jobs.example/apply/7' }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText('No picture of this page')).toBeTruthy();
      expect(screen.getByText('jobs.example/apply/7')).toBeTruthy();
      expect(screen.queryByText(/Last picture/)).toBeNull();
      expect(off(btn(CLOSED))).toBe(true);
    });

    it('opening it in your browser says its form starts empty there', async () => {
      serve(() => detail({ state: 'closed', reason: 'timed-out', endedAt: AT, pageUrl: 'https://jobs.example/apply/7' }));
      renderWithClient(<ApplyPanel {...props('expanded')} />);
      fireEvent.click(await screen.findByRole('link', { name: 'Open in your browser (its form starts empty)' }));
      expect(await screen.findByText('Opened jobs.example in your browser. Its form starts empty there.')).toBeTruthy();
    });

    it('reload is on for a stopped page, with no frame yet; one press at a time, saying Reloading…', async () => {
      const hits = serve(() => detail({ state: 'stopped', reason: 'by-you' }), { frames: [frame] });
      let done = () => undefined as void;
      server.use(http.post('*/api/apply/runs/:id/input', async ({ request }) => {
        hits.push({ method: 'POST', path: new URL(request.url).pathname, body: await request.text() });
        await new Promise<void>((r) => { done = r; });
        return new HttpResponse(null, { status: 204 });
      }));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('img', { name: 'Live view of the application page' });
      fireEvent.click(btn(RELOAD));
      fireEvent.click(btn(RELOAD));
      expect(await screen.findByText('Reloading…')).toBeTruthy();
      expect(screen.queryByRole('img', { name: 'Live view of the application page' })).toBeNull();
      await wait();
      expect(hits).toEqual([{ method: 'POST', path: '/api/apply/runs/1/input', body: '{"type":"reload"}' }]);
      done();
      await screen.findByRole('img', { name: 'Live view of the application page' });
      expect(screen.queryByText('Reloading…')).toBeNull();
    });

    it('reload is off while the agent works, and on once you have control', async () => {
      let d = detail();
      serve(() => d, { frames: [frame] });
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('img', { name: 'Live view of the application page' });
      expect(off(btn(RELOAD))).toBe(true);
      d = detail({ control: 'user' });
      await waitFor(() => expect(off(btn(RELOAD))).toBe(false), { timeout: 3000 });
    });

    it('reload is off on a closed run', async () => {
      serve(() => detail({ state: 'closed', reason: 'timed-out', endedAt: AT }));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByText('No picture of this page');
      expect(off(btn(CLOSED))).toBe(true);
      expect(screen.queryByRole('button', { name: RELOAD })).toBeNull();
    });

    it('a refused reload says why in the message bar', async () => {
      serve(() => detail({ state: 'stopped', reason: 'by-you' }));
      server.use(http.post('*/api/apply/runs/:id/input', () => HttpResponse.json({ message: 'The page did not reload.' }, { status: 409 })));
      renderWithClient(<ApplyPanel {...props('expanded')} />);
      fireEvent.click(await screen.findByRole('button', { name: RELOAD }));
      expect(await screen.findByText('The page did not reload.')).toBeTruthy();
    });

    it('a run shown again counts as the newest', async () => {
      for (const id of [1, 12, 13, 14, 15]) lastFrames.set(id, { jpeg: `J${id}`, path: '/', host: 'h' });
      serve(() => detail(), { frames: [frame] });
      renderWithClient(<ApplyPanel {...props()} />);
      await waitFor(() => expect([...lastFrames.keys()]).toEqual([12, 13, 14, 15, 1]));
    });

    it('keeps the 5 newest runs, and carries a reopened run its earlier picture', async () => {
      for (const id of [11, 12, 13, 14, 15]) lastFrames.set(id, { jpeg: `J${id}`, path: '/', host: 'h' });
      serve(() => detail(), { frames: [frame] });
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('img', { name: 'Live view of the application page' });
      expect([...lastFrames.keys()]).toEqual([12, 13, 14, 15, 1]);
      rememberReopen(1, 2);
      expect(beforeFrames.get(2)?.jpeg).toBe('MINE');
      expect(lastFrames.has(2)).toBe(false); // never shown as the new run's own page
      rememberReopen(99, 3);
      expect(beforeFrames.has(3)).toBe(false);
    });
  });

  describe('take control of a stopped or closed run', () => {
    const later = () => new Date(Date.now() + 20 * 60_000).toISOString();
    const closed = (o: Partial<ApplyRunDetail> = {}) => detail({ state: 'closed', reason: 'timed-out', endedAt: AT, ...o });
    const off = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';
    const slots = () => [...document.querySelectorAll('[data-actions] button')].map((b) => b.getAttribute('aria-label') ?? b.textContent).filter((n) => !['Ask chat', 'Expand', 'Close'].includes(n!));
    const line = () => screen.getByRole('region', { name: 'The form, live' }).querySelector('p')?.textContent ?? null;
    const summary = (o: Partial<ApplyData>) => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0, ...o } satisfies ApplyData)));
    const MINE: ApplyFrame = { seq: 1, runId: 1, jpeg: 'MINE', path: '/apply', host: 'job-boards.greenhouse.io' };

    it.each([
      ['stopped by you', { state: 'stopped', reason: 'by-you' }, ['Take control', 'Start over']],
      ["couldn't apply", { state: 'stopped', reason: 'no-apply' }, ['Stop', 'Take control', 'Try again']],
      ["couldn't apply on a reopened run", { state: 'stopped', reason: 'unreachable', reopenOf: 7 }, ['Stop', 'Take control']],
      ['no Apply button after a reopened run was handed back', { state: 'stopped', reason: 'no-apply', reopenOf: 7 }, ['Stop', 'Take control', 'Try again']],
      ['timed out', { state: 'closed', reason: 'timed-out', endedAt: AT }, ['Take control', 'Start over']],
      ['another end', { state: 'closed', reason: 'crash', endedAt: AT }, ['Take control', 'Start over']],
    ] as [string, Partial<ApplyRunDetail>, string[]][])('%s: Take control in the first slot, filled, with the hand', async (_n, o, want) => {
      serve(() => detail(o));
      renderWithClient(<ApplyPanel {...props()} />);
      const take = await screen.findByRole('button', { name: 'Take control' });
      await waitFor(() => expect(slots()).toEqual(want));
      expect(take.getAttribute('data-variant')).toBe('default');
      expect(take.querySelector('svg')).toBeTruthy();
      const second = screen.queryByRole('button', { name: /Start over|Try again/ });
      if (second) expect(second.getAttribute('data-variant')).toBe('outline');
    });

    it("expanded, couldn't apply: one Take control", async () => {
      serve(() => detail({ state: 'stopped', reason: 'no-apply' }));
      renderWithClient(<ApplyPanel {...props('expanded')} />);
      await screen.findByRole('button', { name: 'Try again' });
      expect(screen.getAllByRole('button', { name: 'Take control' })).toHaveLength(1);
    });

    it.each([
      ['applied before', { state: 'stopped', reason: 'applied-before' }],
      ['copy applied, stopped', { state: 'stopped', reason: 'copy-applied' }],
      ['applied before, closed', { state: 'closed', reason: 'applied-before', endedAt: AT }],
      ['copy applied, closed', { state: 'closed', reason: 'copy-applied', endedAt: AT }],
      ['copy pending', { state: 'closed', reason: 'copy-pending', endedAt: AT }],
      ['the job left the Inbox', { state: 'closed', reason: 'timed-out', endedAt: AT, jobBack: false }],
    ] as [string, Partial<ApplyRunDetail>][])('%s: no Take control and no line promising it', async (_n, o) => {
      serve(() => detail(o));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('region', { name: 'The form, live' });
      await wait();
      expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
      expect(line()).toBeNull();
    });

    // The live detail of both: a closed or stopped run, job back in the Inbox, with the start check's refusal.
    it.each([
      ['timed out, applied then undone', { state: 'closed', reason: 'timed-out', startBlock: 'You already applied to this job.' }],
      ['closed by you, a copy applied to', { state: 'closed', reason: 'closed-by-you', startBlock: 'You already applied to a copy of this job.' }],
    ] as [string, Partial<ApplyRunDetail>][])('%s: neither Take control nor Start over', async (_n, o) => {
      serve(() => closed(o));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('region', { name: 'The form, live' });
      await wait();
      expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
      expect(line()).toBeNull();
    });

    it('stopped, with a start refusal: no Start over, and Take control of the open page stays', async () => {
      serve(() => detail({ state: 'stopped', reason: 'by-you', startBlock: 'You already applied to this job.' }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByRole('button', { name: 'Take control' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
    });

    it('a newer run of the job: neither Take control nor Start over', async () => {
      serve(() => closed(), { queue: [{ ...view(9, 'Northwind Robotics'), jobId: 101 }] });
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByText('No picture of this page');
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull());
      expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
      expect(line()).toBeNull();
    });

    it('closed: one POST for a double press, then the new run, which gets the old picture', async () => {
      let d = detail();
      const hits = serve(() => d, { frames: [MINE] });
      let carried: unknown;
      const onRun = vi.fn(() => { carried = beforeFrames.get(2); });
      const first = renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('img', { name: 'Live view of the application page' });
      first.unmount();
      d = closed();
      server.use(http.post('*/api/apply/runs/:id/reopen', ({ request }) => { hits.push({ method: 'POST', path: new URL(request.url).pathname, body: '' }); return HttpResponse.json({ id: 2 }, { status: 201 }); }));
      renderWithClient(<ApplyPanel {...props()} onRun={onRun} />);
      const take = await armed('Take control');
      fireEvent.click(take);
      fireEvent.click(take);
      await waitFor(() => expect(onRun).toHaveBeenCalledWith(2));
      await wait();
      expect(hits.map((h) => h.path)).toEqual(['/api/apply/runs/1/reopen']);
      expect(onRun).toHaveBeenCalledOnce();
      expect(carried).toMatchObject({ jpeg: 'MINE', at: AT }); // carried before the new run is shown
    });

    it('while the reopen is out it says Opening… and takes no press; a 409 shows why and gives Take control back', async () => {
      const hits = serve(() => closed());
      let answer = () => undefined as void;
      server.use(http.post('*/api/apply/runs/:id/reopen', async () => {
        hits.push({ method: 'POST', path: 'reopen', body: '' });
        await new Promise<void>((r) => { answer = r; });
        return HttpResponse.json({ message: 'This job already has a run.' }, { status: 409 });
      }));
      const onRun = vi.fn();
      renderWithClient(<><ApplyPanel {...props()} onRun={onRun} /><MessageBar /></>);
      fireEvent.click(await armed('Take control'));
      const opening = await screen.findByRole('button', { name: 'Opening…' });
      expect(off(opening)).toBe(true);
      expect(slots()).toEqual(['Opening…', 'Start over']);
      expect(opening.className).toContain('aria-disabled:opacity-100'); // full strength
      fireEvent.click(opening);
      await wait();
      expect(hits).toHaveLength(1);
      answer();
      expect(await screen.findByText('This job already has a run.')).toBeTruthy();
      expect(await screen.findByRole('button', { name: 'Take control' })).toBeTruthy();
      expect(onRun).not.toHaveBeenCalled();
    });

    it('while the reopen is out: the opening line and Opening…, even once the new run is listed', async () => {
      serve(() => closed());
      let answer = () => undefined as void;
      server.use(http.post('*/api/apply/runs/:id/reopen', async () => {
        await new Promise<void>((r) => { answer = r; });
        return HttpResponse.json({ id: 2 }, { status: 201 });
      }));
      const client = testQueryClient();
      render(<QueryClientProvider client={client}><ApplyPanel {...props()} /></QueryClientProvider>);
      fireEvent.click(await armed('Take control'));
      await waitFor(() => expect(line()).toBe('Opening the last page. The agent does not act.'));
      summary({ now: { ...view(2, 'Northwind Robotics'), jobId: 101 } });
      await act(() => client.invalidateQueries({ queryKey: ['apply'] }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull()); // the new run is read
      expect(slots()).toEqual(['Opening…']);
      expect(line()).toBe('Opening the last page. The agent does not act.');
      answer();
    });

    it('a reopened page that did not load shows one error line, not the card as well', async () => {
      serve(() => detail({ state: 'stopped', reason: 'unreachable', reopenOf: 7, closeAt: later() }));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('alert');
      expect(screen.queryByText("Couldn't open the job post.")).toBeNull();
      expect(screen.getByRole('button', { name: 'Take control' })).toBeTruthy();
    });

    it.each([
      ['unreachable', 'Take control', 'Opening…'],
      ['no-apply', 'Take control', 'Take control'],
      ['unreachable', 'Try again', 'Take control'],
    ] as const)('on a %s stop, while %s is out the Take control button reads %s', async (reason, pressed, name) => {
      const hits = serve(() => detail({ state: 'stopped', reason }));
      let answer = () => undefined as void;
      server.use(http.post('*/api/apply/runs/:id/control', async () => {
        hits.push({ method: 'POST', path: 'control', body: '' });
        await new Promise<void>((r) => { answer = r; });
        return HttpResponse.json({ message: 'The page did not reload.' }, { status: 409 });
      }));
      renderWithClient(<><ApplyPanel {...props()} /><MessageBar /></>);
      fireEvent.click(await armed(pressed));
      await waitFor(() => expect(hits).toHaveLength(1));
      const button = await screen.findByRole('button', { name });
      await waitFor(() => expect(off(button) || (button as HTMLButtonElement).disabled).toBe(true));
      if (name === 'Opening…') {
        expect(off(button)).toBe(true);
        expect(button.className).toContain('aria-disabled:opacity-100'); // full strength, with the spinner, as the reopen's
        expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
      } else expect(screen.queryByRole('button', { name: 'Opening…' })).toBeNull();
      fireEvent.click(button);
      await wait();
      expect(hits).toHaveLength(1);
      answer();
      await waitFor(() => expect((screen.getByRole('button', { name: 'Take control' }) as HTMLButtonElement).disabled).toBe(false));
      expect(screen.queryByRole('button', { name: 'Opening…' })).toBeNull();
    });

    it.each([
      ['another run', { now: view(2, 'Beacon Holdings') }, 'Beacon Holdings'],
      ['a sign-in', { signIn: true as const }, 'A sign-in'],
    ])('busy with %s: Take control is off and the line says who, and when it can', async (_n, o, who) => {
      serve(() => closed());
      summary(o);
      renderWithClient(<ApplyPanel {...props()} />);
      await waitFor(() => expect(line()).toBe(`Closed at ${clock(AT)}. ${who} is using the browser. Take control opens it again, empty, when it stops.`));
      expect(off(btn('Take control'))).toBe(true);
    });

    it("the run's own slot is not busy", async () => {
      serve(() => detail({ state: 'stopped', reason: 'by-you', closeAt: later() }));
      summary({ now: view(1, 'Northwind Robotics') });
      renderWithClient(<ApplyPanel {...props()} />);
      expect(off(await screen.findByRole('button', { name: 'Take control' }))).toBe(false);
    });

    it.each(['starting', 'running'] as const)('a reopened run still loading (%s): Opening… in the first slot, no other Take control, its own line', async (state) => {
      const hits = serve(() => detail({ state, reopenOf: 7, opening: true }));
      renderWithClient(<ApplyPanel {...props()} />);
      const opening = await screen.findByRole('button', { name: 'Opening…' });
      expect(off(opening)).toBe(true);
      expect(slots()[1]).toBe('Opening…');
      expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
      expect(line()).toBe('Opening the last page. The agent does not act.');
      fireEvent.click(opening);
      await wait();
      expect(hits).toEqual([]);
    });

    it('expanded, still loading: Opening… and no Take control in the header', async () => {
      serve(() => detail({ reopenOf: 7, opening: true }));
      renderWithClient(<ApplyPanel {...props('expanded')} />);
      await screen.findByRole('button', { name: 'Opening…' });
      expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
    });

    it.each([
      ['a stopped page', { state: 'stopped', reason: 'by-you', closeAt: '2026-11-28T11:00:00.000Z' }, `Page open. Closes at ${clock('2026-11-28T11:00:00.000Z')} unless you use it.`],
      ['closed, no picture', { state: 'closed', reason: 'timed-out', endedAt: AT }, 'The page is closed. Take control opens it again, empty.'],
      ['you have control', { control: 'user' }, 'You have control. Type in the page; the agent waits.'],
      ['reopened and yours', { state: 'stopped', reason: 'by-you', control: 'user', reopenOf: 7, closeAt: '2026-11-28T11:00:00.000Z' }, `You have control. Opened again, empty. Closes ${clock('2026-11-28T11:00:00.000Z')} if left.`],
      ['stopped and yours, never reopened', { state: 'stopped', reason: 'by-you', control: 'user' }, 'You have control. Type in the page; the agent waits.'],
      ['reopened, filled since', { state: 'stopped', reason: 'by-you', control: 'user', reopenOf: 7, filled: true }, 'You have control. Type in the page; the agent waits.'],
      ['reopened, taken again while the agent works', { control: 'user', reopenOf: 7 }, 'You have control. Type in the page; the agent waits.'],
      ['reopened, then did not load, under your control', { state: 'stopped', reason: 'unreachable', control: 'user', reopenOf: 7 }, 'You have control. Type in the page; the agent waits.'],
      ['the agent working', {}, 'The agent is working.'],
      ['a reopened run handed back', { reopenOf: 7 }, 'The agent is working.'],
    ] as [string, Partial<ApplyRunDetail>, string][])('the line above the page: %s', async (_n, o, want) => {
      serve(() => detail(o));
      renderWithClient(<ApplyPanel {...props()} />);
      await waitFor(() => expect(line()).toBe(want));
      expect(screen.getByRole('region', { name: 'The form, live' }).querySelector('p')!.className.includes('text-blue-700')).toBe(want.startsWith('You have control'));
    });

    it.each([
      ['its own host', 'jobs.lever.example', 'jobs.lever.example'],
      ['no form ever read: the address it tried', null, 'ats.example'],
    ])('a reopened page that did not load says so, with %s', async (_n, host, shown) => {
      serve(() => detail({ state: 'stopped', reason: 'unreachable', reopenOf: 7, host, pageUrl: 'https://ats.example/form', closeAt: later() }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect((await screen.findByRole('alert')).textContent).toBe(`Couldn't open the page again: ${shown} did not answer.`);
      expect(screen.getByRole('alert').querySelector('button')).toBeNull();
    });

    it.each([
      ['a first run that did not load', { state: 'stopped', reason: 'unreachable' }],
      ['a reopened run with no Apply button', { state: 'stopped', reason: 'no-apply', reopenOf: 7 }],
      ['a reopened run that did not load, under your control', { state: 'stopped', reason: 'unreachable', reopenOf: 7, control: 'user' }],
    ] as [string, Partial<ApplyRunDetail>][])('%s does not say the page failed to open again', async (_n, o) => {
      serve(() => detail({ ...o, closeAt: later() }));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('region', { name: 'The form, live' });
      await wait();
      expect(screen.queryByText(/open the page again/)).toBeNull();
    });

    /** Chrome's error page: a frame of this run with no host (item 219). */
    const ERROR: ApplyFrame = { seq: 1, runId: 1, jpeg: 'ERR', path: '', host: '' };
    const LOADED: ApplyFrame = { seq: 2, runId: 1, jpeg: 'POST', path: '/apply', host: 'jobs.example' };
    const POST_LOADED = 'The job post has loaded now. Take control or try again.';
    /** Waits until the frame with this jpeg is the one on screen. */
    const showing = async (jpeg: string) => {
      await waitFor(() => expect(screen.getByRole<HTMLImageElement>('img', { name: 'Live view of the application page' }).src).toContain(jpeg), { timeout: 5000 });
    };
    /** The card's line is set in the commit AFTER the frame's own (RunLive reports it up from an effect), so give that commit time to land. */
    const settled = () => act(async () => { await wait(250); });

    it.each([
      ['unreachable', "Couldn't open the job post.", POST_LOADED],
      ['no-apply', "Couldn't find an Apply button on this page.", "Couldn't find an Apply button on this page."],
    ] as ['unreachable' | 'no-apply', string, string][])('%s: the card says %s while the page did not load, and %s once it has', async (reason, before, after) => {
      const frames: ApplyFrame[] = [ERROR];
      serve(() => detail({ state: 'stopped', reason }), { frames });
      renderWithClient(<ApplyPanel {...props()} />);
      // This run's own frame is Chrome's error page: no host, so the card keeps its own line.
      await showing('ERR');
      expect(screen.getByText(before)).toBeTruthy();
      expect(screen.queryByText(POST_LOADED)).toBeNull();
      frames.push(LOADED);
      await showing('POST');
      if (after !== before) await screen.findByText(after, undefined, { timeout: 5000 });
      else await settled(); // nothing is to change
      expect(screen.getByText(after)).toBeTruthy();
      expect(screen.queryByText(reason === 'unreachable' ? before : POST_LOADED)).toBeNull();
      // Nothing else on the card changes: the same buttons and the same note.
      expect(screen.getByRole('button', { name: 'Take control' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(screen.getByText(/^Nothing was sent\. If you apply/)).toBeTruthy();
    });

    it('a frame of another run with a host does not make this run say the post has loaded', async () => {
      const frames: ApplyFrame[] = [ERROR, { seq: 2, runId: 2, jpeg: 'OTHER', path: '/x', host: 'other.test' }];
      serve(() => detail({ state: 'stopped', reason: 'unreachable' }), { frames });
      renderWithClient(<ApplyPanel {...props()} />);
      await showing('ERR');
      frames.push({ seq: 3, runId: 2, jpeg: 'OTHER2', path: '/y', host: 'other.test' });
      await wait(400);
      expect(screen.queryByText(POST_LOADED)).toBeNull();
      expect(screen.getByText("Couldn't open the job post.")).toBeTruthy();
      expect(screen.getByRole<HTMLImageElement>('img', { name: 'Live view of the application page' }).src).toContain('ERR');
    });

    it('a reopened run that did not load: once its page has loaded the alert line goes, the stopped line takes its place, and no card text appears', async () => {
      const closeAt = later();
      const frames: ApplyFrame[] = [ERROR];
      serve(() => detail({ state: 'stopped', reason: 'unreachable', reopenOf: 7, host: 'ats.example', pageUrl: 'https://ats.example/form', closeAt }), { frames });
      renderWithClient(<ApplyPanel {...props()} />);
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't open the page again: ats.example did not answer.");
      frames.push(LOADED);
      await showing('POST');
      await settled(); // the card's turn, which must stay empty
      expect(screen.queryByRole('alert')).toBeNull();
      expect(line()).toBe(`Page open. Closes at ${clock(closeAt)} unless you use it.`);
      expect(screen.queryByText(POST_LOADED)).toBeNull();
      expect(screen.queryByText("Couldn't open the job post.")).toBeNull();
      expect(screen.getByRole('button', { name: 'Take control' })).toBeTruthy();
    });

    it.each([['yours', 'user', false], ['not yours', 'agent', true]] as const)('a stopped page that is %s: the grey line shows %s', async (_n, control, grey) => {
      serve(() => detail({ state: 'stopped', reason: 'by-you', control }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByRole('button', { name: 'Close the form' })).toBeTruthy();
      expect(screen.queryByText('Stopped. Nothing was sent.') !== null).toBe(grey);
    });

    it('the line for a closed run with its picture', async () => {
      let d = detail();
      serve(() => d, { frames: [MINE] });
      const first = renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('img', { name: 'Live view of the application page' });
      first.unmount();
      d = closed();
      renderWithClient(<ApplyPanel {...props()} />);
      await waitFor(() => expect(line()).toBe(`Closed at ${clock(AT)}. This is its last picture. Take control opens it again, empty.`));
    });

    it('after a reopen: See the last picture shows the grey earlier one, with no typing, until any other press', async () => {
      lastFrames.set(7, { jpeg: 'OLD', path: '/old', host: 'old.example' });
      rememberReopen(7, 1, AT);
      serve(() => detail({ state: 'stopped', reason: 'by-you', control: 'user', reopenOf: 7 }), { frames: [MINE] });
      renderWithClient(<ApplyPanel {...props()} />);
      const img = () => screen.getByRole<HTMLImageElement>('img', { name: /(Live view|Last picture) of the application page/ });
      await screen.findByRole('img', { name: 'Live view of the application page' });
      const see = btn('See the last picture');
      fireEvent.click(see);
      expect(img().src).toContain('OLD');
      expect(img().className).toContain('grayscale');
      expect(img().closest('.ring-2')).toBeNull();
      expect(screen.getByText(`Last picture, ${clock(AT)}. Not the live page.`)).toBeTruthy();
      expect(screen.queryByLabelText('Application page: click and type here')).toBeNull();
      // Its name says why it is off (v2): neither "may clear" nor "closed".
      expect(off(btn('Reload the page (back to the live page first)'))).toBe(true);
      expect(line()).toBe('You have control. Back to the live page to type.');
      expect(see.textContent).toBe('Back to the live page');
      fireEvent.click(see);
      expect(img().src).toContain('MINE');
      expect(off(btn('Reload the page (what is typed may clear)'))).toBe(false);
      // Any other press ends it, a finger's or a key's; a key on the link itself is that link's own press.
      for (const press of [() => fireEvent.click(screen.getByText('What the agent did')), () => fireEvent.keyDown(document.body, { key: 'Escape' })]) {
        fireEvent.click(see);
        fireEvent.keyDown(see, { key: 'Enter' });
        expect(img().src).toContain('OLD');
        press();
        expect(img().src).toContain('MINE');
        expect(see.textContent).toBe('See the last picture');
      }
    });

    it.each([
      ['not a reopened run', { state: 'stopped', reason: 'by-you', control: 'user' }],
      ['not yours', { state: 'stopped', reason: 'by-you', reopenOf: 7 }],
    ] as [string, Partial<ApplyRunDetail>][])('no See the last picture: %s', async (_n, o) => {
      beforeFrames.set(1, { jpeg: 'OLD', path: '/', host: 'h' });
      serve(() => detail(o));
      renderWithClient(<ApplyPanel {...props()} />);
      await screen.findByRole('region', { name: 'The form, live' });
      await wait();
      expect(screen.queryByRole('button', { name: 'See the last picture' })).toBeNull();
    });

    describe('focus', () => {
      const page = () => screen.getByLabelText('Application page: click and type here');
      const title = () => document.querySelector('[data-run-title]');
      const run = (o: Partial<ApplyRunDetail> = {}) => {
        let d = detail(o);
        serve(() => d, { frames: [MINE] });
        const qc = testQueryClient();
        render(<QueryClientProvider client={qc}><ApplyPanel {...props()} /><input aria-label="Elsewhere" /></QueryClientProvider>);
        return async (next: Partial<ApplyRunDetail>) => { d = detail(next); await act(async () => { await qc.invalidateQueries({ queryKey: ['apply'] }); }); };
      };

      it('goes to the page when control arrives, and to the job title after Hand back', async () => {
        const read = run();
        await screen.findByRole('img', { name: 'Live view of the application page' });
        (title() as HTMLElement).focus(); // somewhere in the panel
        await read({ control: 'user' });
        await waitFor(() => expect(document.activeElement).toBe(page()));
        const back = await armed(/Hand back/);
        back.focus();
        await read({ control: 'agent' });
        await waitFor(() => expect(document.activeElement).toBe(title()));
      });

      it('does not go to a page that arrives after control has left', async () => {
        const frames: ApplyFrame[] = [];
        let d = detail();
        serve(() => d, { frames });
        const qc = testQueryClient();
        render(<QueryClientProvider client={qc}><ApplyPanel {...props()} /></QueryClientProvider>);
        await screen.findByText('Agent has control');
        for (const control of ['user', 'agent'] as const) {
          d = detail({ control });
          await act(async () => { await qc.invalidateQueries({ queryKey: ['apply'] }); });
          await screen.findByText(control === 'user' ? 'You have control' : 'Agent has control', { selector: '[data-pill]' });
        }
        frames.push(MINE);
        await screen.findByRole('img', { name: 'Live view of the application page' });
        await wait();
        expect(document.activeElement).toBe(document.body);
      });

      it('control lost ends the earlier picture: it is the live page when control comes back', async () => {
        lastFrames.set(7, { jpeg: 'OLD', path: '/old', host: 'old.example' });
        rememberReopen(7, 1, AT);
        const read = run({ state: 'stopped', reason: 'by-you', control: 'user', reopenOf: 7 });
        fireEvent.click(await screen.findByRole('button', { name: 'See the last picture' }));
        await read({ state: 'stopped', reason: 'by-you', reopenOf: 7 });
        await waitFor(() => expect(screen.queryByRole('button', { name: /last picture|live page/ })).toBeNull());
        await read({ state: 'stopped', reason: 'by-you', control: 'user', reopenOf: 7 });
        expect((await screen.findByRole('button', { name: 'See the last picture' })).getAttribute('aria-pressed')).toBe('false');
      });

      it('goes to the job title after Stop', async () => {
        const read = run();
        (await liveStop()).focus();
        await read({ state: 'stopped', reason: 'by-you' });
        await waitFor(() => expect(document.activeElement).toBe(title()));
      });

      it('stays where the person is when they are elsewhere', async () => {
        const read = run();
        await screen.findByRole('img', { name: 'Live view of the application page' });
        screen.getByLabelText('Elsewhere').focus();
        await read({ control: 'user' });
        await screen.findByText('You have control', { selector: '[data-pill]' });
        await wait();
        expect(document.activeElement).toBe(screen.getByLabelText('Elsewhere'));
      });

      it('does not move on a run first read under your control', async () => {
        run({ control: 'user' });
        await screen.findByLabelText('Application page: click and type here');
        await wait();
        expect(document.activeElement).toBe(document.body);
      });
    });
  });

  it.each(['side', 'expanded'] as const)('submitting (%s): words true for a Next and for the send; Stop stops, nothing to take', async (mode) => {
    const hits = serve(() => detail({ state: 'submitting' }));
    renderWithClient(<ApplyPanel {...props(mode)} />);
    expect(await screen.findByText("Sending this page and waiting for the site to answer. Don't close the app.", { exact: false })).toBeTruthy();
    expect(screen.getByText('Agent has control')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull();
    fireEvent.click(btn('Stop'));
    await waitFor(() => expect(hits.map((h) => `${h.method} ${h.path}`)).toEqual(['DELETE /api/apply/runs/1?action=stop']));
  });

  it('a Stop that was taken stays taken while the reads after it fail: a second press would close the form', async () => {
    let broken = false;
    const hits = serve(() => detail({ state: 'running' }));
    server.use(
      http.get('*/api/apply/runs/:id', () => (broken ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(detail({ state: 'running' })))),
      http.delete('*/api/apply/runs/:id', ({ request }) => { broken = true; hits.push({ method: 'DELETE', path: new URL(request.url).search, body: '' }); return new HttpResponse(null, { status: 204 }); }),
    );
    renderWithClient(<ApplyPanel {...props()} />);
    const stop = await liveStop();
    fireEvent.click(stop);
    await wait(1500);
    expect(screen.getByRole('button', { name: 'Stop' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await wait(100);
    expect(hits.map((h) => h.path)).toEqual(['?action=stop']);
  });

  it('a Stop without an answer frees the button after 10 seconds', async () => {
    const hits = serve(() => detail({ state: 'running' }));
    server.use(http.delete('*/api/apply/runs/:id', async ({ request }) => { hits.push({ method: 'DELETE', path: new URL(request.url).search, body: '' }); await delay('infinite'); return new HttpResponse(null, { status: 204 }); }));
    renderWithClient(<ApplyPanel {...props()} />);
    const stop = await liveStop();
    // Not performance.now: it would start again at 0, and Stop, already seen standing on the real clock, would refuse the press as too soon.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fireEvent.click(stop);
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(stop.getAttribute('aria-disabled')).toBe('true');
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await waitFor(() => expect(stop.getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(stop);
    await waitFor(() => expect(hits).toHaveLength(2));
  });

  it('a run you stopped while you have control shows no Stop (a second one closes the form); Close is its own button', async () => {
    const hits = serve(() => detail({ state: 'stopped', reason: 'by-you', control: 'user' }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByRole('button', { name: 'Hand back to the agent' })).toBeTruthy();
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
    fireEvent.click(btn('Close the form'));
    await waitFor(() => expect(hits.map((h) => `${h.method} ${h.path}`)).toEqual(['DELETE /api/apply/runs/1?action=close']));
  });

  it.each([
    ['Take control', 'Stop', {}],
    ['Hand back to the agent', 'Stop', { control: 'user' }],
    ['Try again', 'Stop', { state: 'stopped', reason: 'no-apply' }],
    ['Keep it open and finish myself', 'Close now', { state: 'stopped', reason: 'by-you', closeAt: new Date(Date.now() + 50_000).toISOString() }],
    ['Take control', 'Close the form', { state: 'stopped', reason: 'by-you', filled: true, closeAt: new Date(Date.now() + 20 * 60_000).toISOString() }],
  ] as const)('%s held pending: %s still sends, exactly once', async (held, out, o) => {
    const hits = serve(() => detail(o as Partial<ApplyRunDetail>));
    let release = () => undefined as void;
    server.use(http.post('*/api/apply/runs/:id/*', async ({ request }) => {
      hits.push({ method: 'POST', path: new URL(request.url).pathname, body: await request.text() });
      await new Promise<void>((r) => { release = r; });
      return new HttpResponse(null, { status: 204 });
    }));
    renderWithClient(<ApplyPanel {...props()} />);
    await screen.findByRole('button', { name: held });
    fireEvent.click(await armed(held));
    await waitFor(() => expect(hits).toHaveLength(1));
    // The way out is never blocked by another button's pending write: enabled, and it sends; a second click of it does not.
    const exit = (await armed(out)) as HTMLButtonElement;
    expect(exit.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(exit);
    fireEvent.click(exit);
    await waitFor(() => expect(hits.filter((h) => h.method === 'DELETE')).toHaveLength(1));
    await wait(150);
    expect(hits.filter((h) => h.method === 'DELETE')).toHaveLength(1);
    release();
  });

  it.each([
    ['Take control', {}, 'POST /api/apply/runs/1/control'],
    ['Stop', {}, 'DELETE /api/apply/runs/1?action=stop'],
    ['Stop', { state: 'waiting', turn: 'sign-in' }, 'DELETE /api/apply/runs/1?action=stop'],
    ['Stop', { state: 'review', turn: null, review: { page: 1, final: true, reason: 'always', unread: [], answered: 0, guessed: 0, fields: [], sentBefore: [] } }, 'DELETE /api/apply/runs/1?action=stop'],
    ['Hand back to the agent', { control: 'user' }, 'POST /api/apply/runs/1/control'],
    ['Take control', { state: 'stopped', reason: 'by-you', filled: true, closeAt: new Date(Date.now() + 20 * 60_000).toISOString() }, 'POST /api/apply/runs/1/control'],
    ['Start over', { state: 'stopped', reason: 'by-you', closeAt: new Date(Date.now() + 20 * 60_000).toISOString() }, 'POST /api/apply/runs/1/start-over'],
    ['Try again', { state: 'stopped', reason: 'no-apply' }, 'POST /api/apply/runs/1/control'],
    ['Keep it open and finish myself', { state: 'stopped', reason: 'by-you', closeAt: new Date(Date.now() + 50_000).toISOString() }, 'POST /api/apply/runs/1/keep-open'],
    ['Close now', { state: 'stopped', reason: 'by-you', closeAt: new Date(Date.now() + 50_000).toISOString() }, 'DELETE /api/apply/runs/1?action=close'],
  ] as const)('%s: two clicks in one tick send one request', async (name, o, want) => {
    const hits = serve(() => detail(o as Partial<ApplyRunDetail>));
    renderWithClient(<ApplyPanel {...props()} />);
    if (name === 'Stop') await liveStop();
    const b = await screen.findByRole('button', { name });
    await waitFor(() => expect(b.getAttribute('aria-disabled')).toBeNull(), { timeout: 2000 });
    fireEvent.click(b);
    fireEvent.click(b);
    await waitFor(() => expect(hits.length).toBeGreaterThan(0));
    await wait(200);
    expect(hits.map((h) => `${h.method} ${h.path}`)[0]).toBe(want);
    // Keep it open then takes control: one of each, never two keep-opens.
    expect(hits.filter((h) => `${h.method} ${h.path}` === want)).toHaveLength(1);
  });

  it('stopped: Stopped pill, Not submitted once the agent typed, the live minutes; Take control takes it, Close closes the page', async () => {
    const hits = serve(() => detail({ state: 'stopped', reason: 'by-you', filled: true, keepOpenMin: 25, closeAt: new Date(Date.now() + 20 * 60_000).toISOString() }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText('Stopped. Not submitted.')).toBeTruthy();
    expect(screen.getByText('Stopped', { selector: '[data-pill]' })).toBeTruthy();
    expect(screen.getByText(/It closes after 25 minutes without use; any click or key in it restarts the 25 minutes\./)).toBeTruthy();
    expect(screen.getByText('Answers you gave in this run are kept in Saved answers.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open it and finish myself' })).toBeNull();
    fireEvent.click(await armed('Take control'));
    await waitFor(() => expect(hits).toEqual([{ method: 'POST', path: '/api/apply/runs/1/control', body: '{"take":true}' }]));
    await armed('Close the form');
    fireEvent.click(btn('Close the form'));
    await waitFor(() => expect(hits.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/apply/runs/1?action=close' }));
    await waitFor(() => expect(btn('Start over').getAttribute('aria-disabled')).toBeNull());
    await armed('Start over');
    fireEvent.click(btn('Start over'));
    await waitFor(() => expect(hits.at(-1)).toMatchObject({ method: 'POST', path: '/api/apply/runs/1/start-over' }));
  });

  it('stopped with nothing typed reads Nothing was sent; no Start over once the job left the Inbox', async () => {
    serve(() => detail({ state: 'stopped', reason: 'by-you', filled: false, jobBack: false }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText('Stopped. Nothing was sent.')).toBeTruthy();
    expect(screen.getByText(/Nothing was filled in.*closes after 10 minutes/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  });

  it('closing: from a minute before closeAt, Closes in m:ss ticks each second; Keep it open keeps it open, then takes control', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const hits = serve(() => detail({ state: 'stopped', reason: 'by-you', filled: true, closeAt: new Date(Date.now() + 58_000).toISOString() }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText('Closes in 0:58.')).toBeTruthy();
    expect(screen.getByText(/Not submitted\. The form has had no clicks or keys for 9 minutes; any use keeps it open another 10 minutes\./)).toBeTruthy();
    expect(screen.queryByText(/^Stopped\./)).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText('Closes in 0:57.')).toBeTruthy();
    fireEvent.click(btn('Keep it open and finish myself'));
    await waitFor(() => expect(hits.map((h) => `${h.path} ${h.body}`)).toEqual(['/api/apply/runs/1/keep-open ', '/api/apply/runs/1/control {"take":true}']));
  });

  it('closing: Close now closes the page', async () => {
    const hits = serve(() => detail({ state: 'stopped', reason: 'by-you', closeAt: new Date(Date.now() + 30_000).toISOString() }));
    renderWithClient(<ApplyPanel {...props()} />);
    await screen.findByRole('button', { name: 'Close now' });
    fireEvent.click(await armed('Close now'));
    await waitFor(() => expect(hits).toMatchObject([{ method: 'DELETE', path: '/api/apply/runs/1?action=close' }]));
  });

  it('a stopped run more than a minute from closeAt shows no countdown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    serve(() => detail({ state: 'stopped', reason: 'by-you', closeAt: new Date(Date.now() + 61_000).toISOString() }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText('Stopped. Nothing was sent.')).toBeTruthy();
    expect(screen.queryByText(/Closes in/)).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText('Closes in 1:00.')).toBeTruthy();
  });

  it('timed out with 1 minute kept says "1 minute"', async () => {
    serve(() => detail({ state: 'closed', reason: 'timed-out', filled: true, endedAt: AT, keepOpenMin: 1 }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect((await screen.findByRole('button', { name: 'Settings, Apply for me' })).parentElement!.textContent).toBe('Change the 1 minute in Settings, Apply for me.');
  });

  it('timed out: closed after the minutes, Not submitted, no discard sentence when typed; Start over and Close', async () => {
    const hits = serve(() => detail({ state: 'closed', reason: 'timed-out', filled: true, endedAt: AT }));
    const p = props();
    renderWithClient(<ApplyPanel {...p} />);
    expect(await screen.findByText('Closed after 10 minutes without use. Not submitted.')).toBeTruthy();
    expect(screen.queryByText(/discards/)).toBeNull();
    const settings = btn('Settings, Apply for me');
    expect(settings.parentElement!.textContent).toBe('Change the 10 minutes in Settings, Apply for me.');
    fireEvent.click(settings);
    expect(p.onSettings).toHaveBeenCalledOnce();
    expect(screen.getByText('Stopped', { selector: '[data-pill]' })).toBeTruthy();
    expect(screen.getByText('No picture of this page')).toBeTruthy();
    await armed('Start over');
    fireEvent.click(btn('Start over'));
    await waitFor(() => expect(hits).toMatchObject([{ method: 'POST', path: '/api/apply/runs/1/start-over' }]));
    fireEvent.click(btn('Close'));
    expect(p.onClose).toHaveBeenCalled();
  });

  describe.each<[string, Partial<ApplyRunDetail>, string]>([
    ['submitted', { state: 'submitted', endedAt: AT, record: { host: 'h', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] } }, 'See what was sent'],
    ['timed-out', { state: 'closed', reason: 'timed-out', endedAt: AT }, 'Start over'],
  ])('one way out on a %s run', (_, o, card) => {
    it.each([
      ['side', false, 'Close'], ['expanded', false, 'Show the list'],
      ['side', true, 'Back to Applying'], ['expanded', true, 'Show the list'],
    ] as const)('%s, phone %s: %s', async (mode, phone, out) => {
      if (phone) {
        const media = vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
        onTestFinished(() => media.mockRestore());
      }
      serve(() => detail(o));
      const p = props(mode);
      renderWithClient(<ApplyPanel {...p} />);
      await screen.findByRole('button', { name: card });
      const ways = screen.getAllByRole('button', { name: /^(Close|Show the list|Back to Applying)$/ });
      expect(ways.map((b) => b.getAttribute('aria-label'))).toEqual([out]);
      fireEvent.click(ways[0]!);
      if (out === 'Show the list') expect(p.onMode).toHaveBeenCalledExactlyOnceWith('side');
      else expect(p.onClose).toHaveBeenCalledOnce();
    });
  });

  it('timed out with nothing typed keeps the discard sentence', async () => {
    serve(() => detail({ state: 'closed', reason: 'timed-out', filled: false, endedAt: AT }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText('Closed after 10 minutes without use. Nothing was sent.')).toBeTruthy();
    expect(screen.getByText(/^The site discards what was typed into its form\./)).toBeTruthy();
  });

  it('another end reads as its Finished line', async () => {
    serve(() => detail({ state: 'closed', reason: 'restart', filled: true, jobBack: false, endedAt: AT, control: 'user' }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText('Stopped: the app restarted, not submitted')).toBeTruthy();
    // An ended run has no page to control, whatever control says.
    expect(screen.getByText('Stopped', { selector: '[data-pill]' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Hand back|Take control/ })).toBeNull();
  });

  it('error (no Apply button): Waiting for you; Take control first, Try again hands back, Stop stops', async () => {
    const hits = serve(() => detail({ state: 'stopped', reason: 'no-apply' }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText("Couldn't find an Apply button on this page.")).toBeTruthy();
    expect(screen.getByText('Waiting for you', { selector: '[data-pill]' })).toBeTruthy();
    expect(screen.getByText('Nothing was sent. If you apply some other way, use I applied on the card.')).toBeTruthy();
    expect(screen.queryByText(/^Stopped\./)).toBeNull();
    fireEvent.click(btn('Take control'));
    await waitFor(() => expect(hits).toHaveLength(1));
    fireEvent.click(await armed('Try again'));
    await waitFor(() => expect(hits).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop' }).at(-1)!);
    await waitFor(() => expect(hits.map((h) => `${h.method} ${h.path} ${h.body}`)).toEqual([
      'POST /api/apply/runs/1/control {"take":true}', 'POST /api/apply/runs/1/control {"take":false}', 'DELETE /api/apply/runs/1?action=stop ',
    ]));
  });

  it('error (needs a file): its own line, Take control, no Try again, Stop stays', async () => {
    serve(() => detail({ state: 'stopped', reason: 'needs-file' }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText("This form asks for a file the agent can't attach.")).toBeTruthy();
    expect(screen.getByText('Waiting for you', { selector: '[data-pill]' })).toBeTruthy();
    expect(btn('Take control').getAttribute('data-variant')).toBe('outline');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Stop' }).length).toBeGreaterThan(0);
  });

  describe('file ask', () => {
    const ask = (o: Partial<NonNullable<ApplyRunDetail['ask']>> = {}) => ({ key: 'resume', label: 'Resume/CV', resume: true, from: 'stop' as const, seq: 1, ...o });
    const stopped = (o: Partial<ApplyRunDetail> = {}) => detail({ state: 'stopped', reason: 'needs-file', ask: ask(), savedResume: 'Alex.pdf', ...o });
    const tryAgain = () => btn('Try again');
    const off = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true';

    it('needs-file stop: the file card, Try again off until the field is attached, then on and it hands back', async () => {
      let run = stopped();
      const hits = serve(() => run);
      const qc = testQueryClient();
      render(<QueryClientProvider client={qc}><ApplyPanel {...props()} /></QueryClientProvider>);
      expect(await screen.findByText('Resume/CV needs a file.')).toBeTruthy();
      expect(screen.queryByText(/can't attach/)).toBeNull(); // the heading is the field's need alone; the step list says why
      expect(tryAgain().getAttribute('data-variant')).toBe('outline'); // off until a file is in
      expect(btn('Use my saved resume (Alex.pdf)')).toBeTruthy();
      expect(btn('Choose a file…')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(btn('Take control').getAttribute('data-variant')).toBe('outline');
      expect(off(tryAgain())).toBe(true);
      fireEvent.click(tryAgain());
      await wait();
      expect(hits).toEqual([]);
      // The server took the file and cleared the ask: the next poll carries ask null.
      run = stopped({ ask: null });
      await act(async () => { await qc.invalidateQueries({ queryKey: ['apply'] }); });
      await waitFor(() => expect(off(tryAgain())).toBe(false));
      expect(screen.queryByRole('button', { name: 'Choose a file…' })).toBeNull();
      expect(screen.getByText('The file is in. The agent waits until you click Try again.')).toBeTruthy();
      expect(tryAgain().getAttribute('data-variant')).toBe('default'); // the way forward is the primary button
      expect(screen.queryByText(/can't attach/)).toBeNull(); // and no banner says the agent cannot
      fireEvent.click(tryAgain());
      await waitFor(() => expect(hits.map((h) => `${h.path} ${h.body}`)).toEqual(['/api/apply/runs/1/control {"take":false}']));
    });

    it('a reopened run handed back, then stopped for a file: Try again is there for the note to name', async () => {
      const hits = serve(() => stopped({ ask: null, reopenOf: 7 }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText('The file is in. The agent waits until you click Try again.')).toBeTruthy();
      fireEvent.click(await armed('Try again'));
      await waitFor(() => expect(hits.map((h) => `${h.path} ${h.body}`)).toEqual(['/api/apply/runs/1/control {"take":false}']));
    });

    it('the attach in flight turns off Take control and Hand back', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      serve(() => detail({ control: 'user', ask: ask({ from: 'page' }), savedResume: 'Alex.pdf' }));
      server.use(http.post('*/api/apply/runs/:id/file', async () => { await gate; return HttpResponse.json({ result: 'taken' }); }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText('The page asked for a file for Resume/CV.')).toBeTruthy();
      await armed(/Hand back/);
    expect(screen.getAllByRole('button', { name: /Hand back/ }).every((b) => !off(b))).toBe(true);
      fireEvent.click(btn('Use my saved resume (Alex.pdf)'));
      await screen.findByText(/Uploading…/);
      expect(screen.getAllByRole('button', { name: /Hand back/ }).every(off)).toBe(true);
      release();
      await waitFor(() => expect(screen.getAllByRole('button', { name: /Hand back/ }).every((b) => !off(b))).toBe(true));
    });

    it('expanded: the header\'s Take control (stopped) and Hand back (you have control) are off while the attach is in flight', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const run = stopped();
      serve(() => run);
      server.use(http.post('*/api/apply/runs/:id/file', async () => { await gate; return HttpResponse.json({ result: 'taken' }); }));
      renderWithClient(<ApplyPanel {...props('expanded')} />);
      const take = () => screen.getAllByRole('button', { name: 'Take control' });
      expect((await screen.findAllByRole('button', { name: 'Take control' })).every((b) => !off(b))).toBe(true);
      fireEvent.click(btn('Use my saved resume (Alex.pdf)'));
      await screen.findByText(/Uploading…/);
      expect(take().every(off)).toBe(true);
      release();
      await waitFor(() => expect(take().every((b) => !off(b))).toBe(true));
    });

    it.each([
      ['stopped by you, you have control', { state: 'stopped', reason: 'by-you', control: 'user' }],
      ['needs-file stop, you took control', { state: 'stopped', reason: 'needs-file', control: 'user' }],
      ['running, you have control', { state: 'running', reason: null, control: 'user' }],
    ] as const)('%s: the page\'s file request shows its card, with Cancel', async (_n, o) => {
      serve(() => stopped({ ...o, ask: ask({ from: 'page' }) }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText('The page asked for a file for Resume/CV.')).toBeTruthy();
      expect(btn('Choose a file…')).toBeTruthy();
      expect(btn('Cancel')).toBeTruthy();
      expect(screen.getAllByText('The page asked for a file for Resume/CV.')).toHaveLength(1);
    });

    it('older API (no ask field): today\'s needs-file card, no file buttons, no Try again', async () => {
      serve(() => stopped({ ask: undefined }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText("This form asks for a file the agent can't attach.")).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Choose a file…|Try again|saved resume/ })).toBeNull();
    });

    it('other stops are unchanged: Try again stays on, no file card', async () => {
      serve(() => detail({ state: 'stopped', reason: 'no-apply', ask: null }));
      renderWithClient(<ApplyPanel {...props()} />);
      expect(await screen.findByText("Couldn't find an Apply button on this page.")).toBeTruthy();
      await armed('Try again');
    expect(off(tryAgain())).toBe(false);
      expect(screen.queryByRole('button', { name: 'Choose a file…' })).toBeNull();
    });
  });

  it("error in its last keep-open minute keeps its own card and note, with the countdown as a line", async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    serve(() => detail({ state: 'stopped', reason: 'no-apply', closeAt: new Date(Date.now() + 30_000).toISOString() }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText("Couldn't find an Apply button on this page.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeTruthy();
    expect(screen.getByText('Nothing was sent. If you apply some other way, use I applied on the card.')).toBeTruthy();
    expect(screen.getByText('Closes in 0:30.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Keep it open and finish myself' })).toBeNull();
  });

  it('you have control of a stopped page in its last minute: the control card stays, with the countdown line', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    serve(() => detail({ state: 'stopped', reason: 'by-you', control: 'user', closeAt: new Date(Date.now() + 30_000).toISOString() }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByRole('button', { name: 'Hand back to the agent' })).toBeTruthy();
    expect(screen.getByText('Closes in 0:30.')).toBeTruthy();
  });

  it("error (unreachable) says it couldn't open the post; Not submitted once typed", async () => {
    serve(() => detail({ state: 'stopped', reason: 'unreachable', filled: true }));
    renderWithClient(<ApplyPanel {...props()} />);
    expect(await screen.findByText("Couldn't open the job post.")).toBeTruthy();
    expect(screen.getByText(/^Not submitted\. If you apply/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take control' })).toBeTruthy();
  });

  it('the queue line names the others and links to the list', async () => {
    serve(() => detail(), { queue: [view(1, 'Northwind Robotics'), view(2, 'Lumen Health'), view(3, 'Brightline Freight')] });
    const p = props();
    renderWithClient(<ApplyPanel {...p} />);
    expect(await screen.findByText(/^2 more queued: Lumen Health, Brightline Freight ·/)).toBeTruthy();
    fireEvent.click(btn('See the list'));
    expect(p.onApplying).toHaveBeenCalled();
  });

  describe('a run at "Did it go through?"', () => {
    const open = (enabled: boolean) => {
      serve(() => detail({ state: 'confirm' }), { queue: [view(2, 'Lumen Health')] });
      server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [view(2, 'Lumen Health')], finished: [], paused: false, enabled, needsYou: 0 } satisfies ApplyData)));
      return renderWithClient(<ApplyPanel {...props()} />, false); // no seeded read: the read is what it says from the start
    };
    it('on, the queue line shows beside the card', async () => {
      open(true);
      expect(await screen.findByText(/^1 more queued: Lumen Health ·/)).toBeTruthy();
      expect(btn('Yes, it was sent')).toBeTruthy();
    });
    it('off, only the card: no queue line pointing at the Applying tab', async () => {
      open(false);
      expect(await screen.findByRole('button', { name: 'Yes, it was sent' })).toBeTruthy();
      await wait(150);
      expect(screen.queryByText(/more queued/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'See the list' })).toBeNull();
    });
  });

  it('side: the top bar starts with Stop and ends Ask chat, Expand, Close; the pill row has no buttons', async () => {
    serve(() => detail());
    renderWithClient(<ApplyPanel {...props()} />);
    const p = await panel();
    await liveStop();
    const bar = [...p.querySelector('[data-actions]')!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(bar[0]).toBe('Stop');
    expect(bar.slice(-3)).toEqual(['Ask chat', 'Expand', 'Close']);
    for (const n of ['Ask chat', 'Expand', 'Close']) iconOnly(n);
    expect(p.querySelector('[data-pill]')!.parentElement!.querySelectorAll('button')).toHaveLength(0);
    expect(within(p).getAllByRole('button', { name: 'Close' })).toHaveLength(1);
    expect(p.querySelectorAll('[data-run-chat]')).toHaveLength(1);
  });

  it('phone: an icon-only Ask chat and Expand are in the header; the bottom bar has no tools', async () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
    onTestFinished(() => media.mockRestore());
    serve(() => detail());
    renderWithClient(<ApplyPanel {...props()} />);
    await liveStop();
    for (const n of ['Ask chat', 'Expand']) iconOnly(n);
    const bar = within(document.querySelector<HTMLElement>('[data-actions]')!);
    expect(bar.queryByRole('button', { name: /Ask chat|Expand|Close/ })).toBeNull();
  });

  it('loading keeps the top bar: a disabled Stop, Close, and no run yet', async () => {
    serve(() => detail());
    server.use(http.get('*/api/apply/runs/:id', async () => { await delay('infinite'); return HttpResponse.json(detail()); }));
    const p = props();
    renderWithClient(<ApplyPanel {...p} />);
    expect(btn('Stop').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Loading');
    iconOnly('Close');
    fireEvent.click(btn('Close'));
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it('phone loading: Back to Applying, as the loaded header has, and no Close', async () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
    onTestFinished(() => media.mockRestore());
    serve(() => detail());
    server.use(http.get('*/api/apply/runs/:id', async () => { await delay('infinite'); return HttpResponse.json(detail()); }));
    const p = props();
    renderWithClient(<ApplyPanel {...p} />);
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(btn('Back to Applying'));
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it('a run that cannot be read says so, and Try again reads it again', async () => {
    serve(() => detail());
    let fail = true;
    server.use(http.get('*/api/apply/runs/:id', () => (fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(detail()))));
    renderWithClient(<ApplyPanel {...props()} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load this run.');
    fail = false;
    btn('Try again').focus();
    fireEvent.click(btn('Try again'));
    expect(await screen.findByRole('button', { name: 'Take control' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-run-title]')));
    expect(screen.queryByText('Could not load this run.')).toBeNull();
  });

  it('a Try again that fails again keeps its button, and focus stays on it', async () => {
    serve(() => detail());
    let reads = 0;
    let answer!: () => void;
    server.use(http.get('*/api/apply/runs/:id', async () => {
      if (++reads > 1) await new Promise<void>((done) => { answer = done; });
      return new HttpResponse(null, { status: 500 });
    }));
    renderWithClient(<ApplyPanel {...props()} />);
    await screen.findByRole('alert');
    const again = btn('Try again');
    again.focus();
    fireEvent.click(again);
    // While the retry is out: the same button, off, still focused.
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(again.getAttribute('aria-disabled')).toBe('true'));
    expect(document.activeElement).toBe(again);
    fireEvent.click(again); // off: no third read
    answer();
    await waitFor(() => expect(again.getAttribute('aria-disabled')).toBeNull());
    expect(reads).toBe(2);
    expect(document.activeElement).toBe(again);
    expect(screen.getByRole('alert').textContent).toBe('Could not load this run.');
  });

  it('Expand and Show the list switch modes; Close closes; Ask chat opens the chat about the job', async () => {
    serve(() => detail());
    const p = props();
    const qc = testQueryClient();
    const { rerender } = render(<QueryClientProvider client={qc}><ApplyPanel {...p} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    expect(p.onMode).toHaveBeenLastCalledWith('expanded');
    fireEvent.click(btn('Ask chat'));
    expect(p.onChat).toHaveBeenCalledWith(detail().jobId);
    fireEvent.click(btn('Close'));
    expect(p.onClose).toHaveBeenCalledTimes(1);

    rerender(<QueryClientProvider client={qc}><ApplyPanel {...p} mode="expanded" /></QueryClientProvider>);
    const run = await screen.findByRole('region', { name: 'Run screen' });
    expect(within(run).getByRole('complementary', { name: 'What the agent is doing' })).toBeTruthy();
    expect(within(run).getByText('Agent has control')).toBeTruthy();
    expect(within(run).getByRole('button', { name: 'Take control' })).toBeTruthy();
    for (const n of ['Ask chat', 'Show the list']) iconOnly(n);
    fireEvent.click(within(run).getByRole('button', { name: 'Show the list' }));
    expect(p.onMode).toHaveBeenLastCalledWith('side');
  });

  it('focus follows each switch: Expand to Show the list, and back to Expand', async () => {
    serve(() => detail());
    const qc = testQueryClient();
    const Host = () => { const [mode, setMode] = useState<PanelMode>('side'); return <ApplyPanel {...props()} mode={mode} onMode={setMode} />; };
    render(<QueryClientProvider client={qc}><Host /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Expand' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show the list' })));
    fireEvent.click(screen.getByRole('button', { name: 'Show the list' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expand' })));
  });

  it('no focus move on first open, even with the run already cached', async () => {
    serve(() => detail());
    const qc = testQueryClient();
    qc.setQueryData(['apply', 'runs', 1], detail()); // drawn on the first render, so its buttons exist when the effect runs
    render(<QueryClientProvider client={qc}><ApplyPanel {...props()} /></QueryClientProvider>);
    await screen.findByRole('button', { name: 'Expand' });
    expect(document.activeElement).toBe(document.body);
  });



});
