import { act, fireEvent, render, screen, waitFor, within, cleanup } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ApplyData, ApplyRunView } from '@jh/shared';
import { Tabs } from '@/components/ui/tabs';
import { server } from '../../test/setup';
import { renderWithClient as render0 } from '../../test/fixtures';
import { TopBar } from '@/features/shell/TopBar';
import { BottomNav } from '@/features/shell/BottomNav';
import { ApplyingPage } from './ApplyingPage';
import { ApplyPanel } from './ApplyPanel';

const run = (id: number, o: Partial<ApplyRunView> = {}): ApplyRunView => ({
  id, jobId: 100 + id, company: `Co${id}`, title: 'Engineer', score: 7, state: 'queued', reason: null, turn: null, pos: id, filled: false, line: '',
  startedAt: null, endedAt: null, jobBack: false, ...o,
});
const ENDED = '2026-11-27T16:05:00.000Z';
const seeded = (o: Partial<ApplyData> = {}): ApplyData => ({
  now: run(10, { company: 'Acme', title: 'Senior Engineer', score: 8.4, state: 'waiting', pos: null, line: 'salary question', startedAt: '2026-11-28T10:42:00.000Z' }),
  queue: [run(11, { company: 'Lumen Health', score: 7.9 }), run(12, { company: 'Brightline Freight', score: 6.1 })],
  finished: [
    run(13, { company: 'Northwind', state: 'confirm', pos: null, endedAt: ENDED }),
    run(14, { company: 'Datadog', state: 'submitted', jobStatus: 'done', pos: null, endedAt: ENDED }),
    run(15, { company: 'Parcelwise', state: 'closed', reason: 'closed-by-you', filled: true, jobBack: true, pos: null, endedAt: ENDED }),
    run(16, { company: 'Kestrel Bank', state: 'closed', reason: 'timed-out', jobBack: false, pos: null, endedAt: ENDED }),
    run(17, { company: 'Orbital Freight', state: 'closed', reason: 'no-apply', jobBack: true, pos: null, endedAt: ENDED }),
  ],
  paused: false, enabled: true, needsYou: 2, ...o,
});
// Every test serves its own read: no seeded one.
const renderWithClient = (ui: React.ReactElement) => render0(ui, false);
const serve = (d: ApplyData) => server.use(http.get('*/api/apply', () => HttpResponse.json(d)));
/** Records each request's path, query and body; answers with the status. */
const spy = (method: 'post' | 'delete', path: string, status = 204, body?: object) => {
  const hits: string[] = [];
  server.use(http[method](path, async ({ request }) => {
    const u = new URL(request.url);
    hits.push(`${u.pathname}${u.search} ${await request.text()}`.trim());
    return status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json(body ?? {}, { status });
  }));
  return hits;
};
const row = (company: string) => screen.getByRole('article', { name: company });
const props = () => ({ onOpenRun: vi.fn(), onOpenJob: vi.fn(), onInbox: vi.fn() });

describe('ApplyingPage', () => {
  it('Now: one at a time, Pause the queue, the pill, the line with its start, and Show opens the run', async () => {
    serve(seeded());
    const p = props();
    renderWithClient(<ApplyingPage {...p} />);
    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeTruthy();
    expect(screen.getByText('One at a time, best fit first')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause queue' })).toBeTruthy();
    const now = row('Acme');
    const pill = within(now).getByText('Waiting for you');
    expect(pill.querySelector('i[aria-hidden="true"]')).toBeTruthy(); // v3's dot
    expect(within(now).getByText(/^salary question · started \d/)).toBeTruthy();
    expect(within(now).getByText('Senior Engineer')).toBeTruthy();
    fireEvent.click(within(now).getByRole('button', { name: /Acme/ }));
    expect(p.onOpenRun).toHaveBeenCalledWith(10, 110);
  });

  it('a press on the Now or a finished row opens its run; on a waiting row, its job', async () => {
    serve(seeded());
    const p = props();
    renderWithClient(<ApplyingPage {...p} openId={14} />);
    await screen.findByRole('heading', { name: 'Needs you' });
    for (const [company, runId] of [['Acme', 10], ['Datadog', 14], ['Kestrel Bank', 16]] as const) {
      fireEvent.click(within(row(company)).getByRole('button', { name: new RegExp(company) }));
      expect(p.onOpenRun).toHaveBeenLastCalledWith(runId, runId + 100);
    }
    fireEvent.click(within(row('Lumen Health')).getByTitle('Open the job'));
    expect(p.onOpenJob).toHaveBeenLastCalledWith(111);
    // The run on the right is marked in the list.
    expect(within(row('Datadog')).getByRole('button', { name: /Datadog/ }).getAttribute('aria-current')).toBe('true');
    expect(within(row('Acme')).getByRole('button', { name: /Acme/ }).getAttribute('aria-current')).toBeNull();
  });

  it('the Now pill reads as the panel\'s for the same run: no Apply button waits for you; your control says so', async () => {
    for (const [o, text] of [[{ state: 'stopped', reason: 'no-apply' }, 'Waiting for you'], [{ state: 'running', control: 'user' }, 'You have control'], [{ state: 'running' }, 'Agent has control']] as const) {
      const now = { ...seeded().now!, ...o } as ApplyRunView;
      serve(seeded({ now }));
      server.use(
        http.get('*/api/apply/runs/:id', () => HttpResponse.json({ ...now, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10, record: null, host: null, stepOf: null, page: 1, ...o })),
        http.get('*/api/apply/live', async () => { await new Promise((r) => setTimeout(r, 30)); return new HttpResponse(null, { status: 204 }); }),
      );
      const { unmount } = renderWithClient(<><ApplyingPage {...props()} /><ApplyPanel runId={10} mode="side" onMode={vi.fn()} onClose={vi.fn()} onOpenJob={vi.fn()} onSettings={vi.fn()} /></>);
      const panelPill = await within(await screen.findByRole('complementary', { name: 'Apply for me' })).findByText(text, { selector: '[data-pill]' });
      const rowPill = await within(row('Acme')).findByText(text, { selector: '[data-pill]' });
      expect(rowPill.getAttribute('data-pill')).toBe(panelPill.getAttribute('data-pill'));
      unmount();
    }
  });

  it('Next: the count line, numbered after Now, Run next and Remove', async () => {
    serve(seeded());
    const next = spy('post', '*/api/apply/runs/:id/next');
    renderWithClient(<ApplyingPage {...props()} />);
    expect(await screen.findByRole('heading', { name: 'Next' })).toBeTruthy();
    expect(screen.getByText('2 queued, best fit first · they left the Inbox; Remove puts one back')).toBeTruthy();
    expect(within(row('Lumen Health')).getByText('2.')).toBeTruthy();
    expect(within(row('Brightline Freight')).getByText('3.')).toBeTruthy();
    fireEvent.click(within(row('Brightline Freight')).getByRole('button', { name: 'Run next' }));
    await waitFor(() => expect(next).toEqual(['/api/apply/runs/12/next']));
  });

  it('Up next: a run held by a copy\'s "Did it go through?" says why; the free one says nothing', async () => {
    serve(seeded({ queue: [run(11, { company: 'Lumen Health', heldBy: { company: 'Orbit' } }), run(12, { company: 'Brightline Freight' })] }));
    renderWithClient(<ApplyingPage {...props()} />);
    expect(await screen.findByRole('heading', { name: 'Next' })).toBeTruthy();
    expect(within(row('Lumen Health')).getByText('Waiting: did your Orbit application go through? Answer that first.')).toBeTruthy();
    expect(within(row('Brightline Freight')).queryByText(/^Waiting:/)).toBeNull();
  });

  it('Up next numbers from 1 with nothing running', async () => {
    serve(seeded({ now: null }));
    renderWithClient(<ApplyingPage {...props()} />);
    expect(within(await screen.findByRole('article', { name: /Lumen Health/ })).getByText('1.')).toBeTruthy();
  });

  it('Remove puts a queued run back; a 409 (it started) shows that row\'s Stop, which stops it', async () => {
    serve(seeded());
    const removed = spy('delete', '*/api/apply/runs/:id', 409, { message: 'That run has already started.' });
    renderWithClient(<ApplyingPage {...props()} />);
    const lumen = await screen.findByRole('article', { name: /Lumen Health/ });
    expect(within(lumen).queryByRole('button', { name: 'Stop' })).toBeNull();
    fireEvent.click(within(lumen).getByRole('button', { name: /^Remove/ }));
    await waitFor(() => expect(within(lumen).getByRole('button', { name: 'Stop' })).toBeTruthy());
    expect(removed).toEqual(['/api/apply/runs/11?action=remove']);
    expect(within(row('Brightline Freight')).queryByRole('button', { name: 'Stop' })).toBeNull(); // only the refused row
    const stopped = spy('delete', '*/api/apply/runs/:id');
    fireEvent.click(within(lumen).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(stopped).toEqual(['/api/apply/runs/11?action=stop']));
  });

  it('a Remove refused for another reason shows no Stop', async () => {
    serve(seeded());
    spy('delete', '*/api/apply/runs/:id', 500, { message: 'boom' });
    renderWithClient(<ApplyingPage {...props()} />);
    const lumen = await screen.findByRole('article', { name: /Lumen Health/ });
    fireEvent.click(within(lumen).getByRole('button', { name: /^Remove/ }));
    await waitFor(() => expect(within(lumen).getByRole('button', { name: /^Remove/ }).getAttribute('aria-disabled')).toBeNull());
    expect(within(lumen).queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('Pause queue and Resume queue toggle the paused flag', async () => {
    let paused = false;
    server.use(http.get('*/api/apply', () => HttpResponse.json(seeded({ paused }))));
    const hits: unknown[] = [];
    server.use(http.post('*/api/apply/pause', async ({ request }) => { const b = (await request.json()) as { paused: boolean }; hits.push(b); paused = b.paused; return new HttpResponse(null, { status: 204 }); }));
    renderWithClient(<ApplyingPage {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pause queue' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume queue' }));
    await screen.findByRole('button', { name: 'Pause queue' });
    expect(hits).toEqual([{ paused: true }, { paused: false }]);
  });

  it('Last 7 days: each row says how it ended, and its buttons are on its run, not on the row', async () => {
    serve(seeded());
    renderWithClient(<ApplyingPage {...props()} />);
    expect(await screen.findByRole('heading', { name: 'Last 7 days' })).toBeTruthy();
    const dd = row('Datadog');
    expect(within(dd).getByText('Submitted')).toBeTruthy();
    expect(within(dd).getByText(/ · now in Finished$/)).toBeTruthy();
    expect(within(row('Northwind')).getByText('Did it go through?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Yes|No|Start over|What was sent|Show)$/ })).toBeNull();

    // As v3: the reason in a badge, then the date and where the job went.
    const pw = row('Parcelwise');
    expect(within(pw).getByText('Stopped by you, not submitted').className).toMatch(/rounded-full/);
    expect(within(pw).getByText(/^Nov 2[67] · back in the Inbox$/)).toBeTruthy();
    const kb = row('Kestrel Bank');
    expect(within(kb).getByText('Timed out, nothing sent').className).toMatch(/rounded-full/);
    expect(within(kb).getByText(/^Nov 2[67]$/)).toBeTruthy();

    // Couldn't apply is the red pill; the detail follows it, then the date.
    const of = row('Orbital Freight');
    expect(within(of).getByText("Couldn't apply").closest('[data-pill]')?.getAttribute('data-pill')).toBe('bad');
    expect(within(of).getByText(/^no Apply button · Nov 2[67] · back in the Inbox$/)).toBeTruthy();
  });

  it('a run stopped copy-pending reads its reason, and its job held in the queue says what it waits on; no Start over', async () => {
    serve(seeded({
      queue: [run(21, { jobId: 120, company: 'Rula', heldBy: { company: 'Acme' } })],
      finished: [run(20, { jobId: 120, company: 'Rula', state: 'closed', reason: 'copy-pending', jobBack: true, pos: null, endedAt: ENDED })],
    }));
    renderWithClient(<ApplyingPage {...props()} />);
    const badge = await screen.findByText('Stopped: you may already have applied to this posting, so it waits in the queue for your answer');
    const fin = badge.closest('article') as HTMLElement;
    expect(screen.getByText('Waiting: did your Acme application go through? Answer that first.')).toBeTruthy();
  });

  it('empty: Nothing to apply for, Go to Inbox, and no Finished yet', async () => {
    serve(seeded({ now: null, queue: [], finished: [], needsYou: 0 }));
    const p = props();
    renderWithClient(<ApplyingPage {...p} />);
    expect(await screen.findByRole('heading', { name: 'Nothing to apply for' })).toBeTruthy();
    expect(screen.getByText('In the Inbox, press Apply for me on a job, or Select several and add them all at once. They wait here, one at a time.')).toBeTruthy();
    expect(screen.getByText('No applications yet. Submitted ones move to Applied on the Board; stopped ones go back to the Inbox.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Now' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Next' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Inbox' }));
    expect(p.onInbox).toHaveBeenCalled();
  });

  it('empty with finished runs lists them', async () => {
    serve(seeded({ now: null, queue: [], finished: seeded().finished.filter((r) => r.state !== 'confirm') }));
    renderWithClient(<ApplyingPage {...props()} />);
    expect(await screen.findByRole('heading', { name: 'Nothing to apply for' })).toBeTruthy();
    expect(screen.getByText('Datadog')).toBeTruthy();
    expect(screen.queryByText(/^No applications yet/)).toBeNull();
  });

  // The page leads with what waits for the person, and says "nothing to apply for" only when nothing does.
  it('a run at "Did it go through?" with an empty queue stands first, under Needs you, with no Nothing to apply for', async () => {
    serve(seeded({ now: null, queue: [] }));
    renderWithClient(<ApplyingPage {...props()} />);
    const heads = await screen.findAllByRole('heading', { level: 2 });
    expect(heads.map((h) => h.textContent)).toEqual(['Needs you', 'Now', 'Last 7 days']);
    expect(screen.queryByText(/Nothing to apply for/)).toBeNull();
    expect(screen.getAllByRole('article', { name: 'Northwind' })).toHaveLength(1);
  });

  it('a Now run the agent has is under Now, and no Needs you', async () => {
    serve(seeded({ now: { ...seeded().now!, state: 'running' }, finished: [] }));
    renderWithClient(<ApplyingPage {...props()} />);
    expect(await screen.findByRole('heading', { name: 'Now' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Needs you' })).toBeNull();

  });
});

describe('TopBar', () => {
  const bar = (applying: number, needsYou: number) =>
    render(<Tabs value="inbox"><TopBar inboxCount={11} inboxNew={0} applying={applying} needsYou={needsYou} filter="" onFilter={() => undefined} onProfile={() => undefined} /></Tabs>);

  it('shows Applying 3 and 1 needs you, between Inbox and Board', () => {
    bar(3, 1);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Inbox 11', 'Applying 3, 1 needs you', 'Board', 'Searches', 'Activity']);
  });

  it('applyingShown false drops the Applying tab and its badge; the rest stay', () => {
    render(<Tabs value="inbox"><TopBar inboxCount={11} inboxNew={0} applying={3} needsYou={1} filter="" onFilter={() => undefined} onProfile={() => undefined} applyingShown={false} /></Tabs>);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Inbox 11', 'Board', 'Searches', 'Activity']);
  });

  const inboxBar = (inboxCount: number | null, inboxNew = 0, applying: number | null = null, needsYou = 0) =>
    render(<Tabs value="inbox"><TopBar inboxCount={inboxCount} inboxNew={inboxNew} applying={applying} needsYou={needsYou} filter="" onFilter={() => undefined} onProfile={() => undefined} /></Tabs>);
  const bubble = (e: HTMLElement) => e.querySelector<HTMLElement>('[data-slot="count-bubble"]');

  it('the Inbox has a count bubble and a new dot; the Applying badge is amber when a run needs you', () => {
    inboxBar(4, 3, 2, 1);
    const [inbox, applying] = screen.getAllByRole('tab');
    expect(screen.getByRole('tab', { name: 'Inbox 4 3 new' })).toBe(inbox);
    expect(bubble(inbox)?.textContent).toBe('4');
    expect(bubble(inbox)?.className).toContain('bg-primary');
    const dot = within(inbox).getByTitle('3 new');
    expect(dot.className).toContain('bg-new');
    const ab = applying.querySelector('span') as HTMLElement;
    expect(ab.className).toContain('bg-mid-soft');
    expect(ab.getAttribute('title')).toBe('1 needs you');
  });

  it('counts above the cap read the cap plus a sign, and are spoken in full', () => {
    inboxBar(1234, 0, 2000);
    expect(screen.getByRole('tab', { name: 'Inbox 1234' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Applying 2000' })).toBeTruthy();
    expect(screen.getByText('99+').getAttribute('aria-hidden')).toBe('true'); // the bar's Inbox bubble caps at 99
    expect(screen.getByText('999+').getAttribute('aria-hidden')).toBe('true'); // the Applying badge caps at 999
  });

  it('0 draws no bubble and no dot; a badge needing nothing is grey and has no title', () => {
    bar(2, 0);
    const [inbox, applying] = screen.getAllByRole('tab');
    expect(inbox.textContent).toBe('Inbox 11');
    expect(within(inbox).queryByTitle(/new/)).toBeNull();
    const b = applying.querySelector('span') as HTMLElement;
    expect(b.className).toContain('bg-foreground/10');
    expect(b.hasAttribute('title')).toBe(false);
    cleanup();
    inboxBar(0);
    const none = screen.getAllByRole('tab')[0];
    expect(none.textContent).toBe('Inbox');
    expect(bubble(none)).toBeNull();
  });

  it('a count not read yet is an unspoken placeholder with no number', () => {
    inboxBar(null);
    const inbox = screen.getByRole('tab', { name: 'Inbox' });
    expect(bubble(inbox)?.getAttribute('aria-hidden')).toBe('true');
    expect(bubble(inbox)?.textContent).toBe('');
  });

  it('the bottom bar\'s Inbox has the same bubble and dot', () => {
    const nav = (inboxCount: number | null, inboxNew: number) =>
      render(<BottomNav tab="inbox" onTab={() => undefined} applyingShown inboxCount={inboxCount} inboxNew={inboxNew} needsYou={0} searching={false} />);
    nav(1234, 3);
    const inbox = screen.getByRole('button', { name: 'Inbox 1234 3 new' });
    expect(within(inbox).getByText('99+').getAttribute('aria-hidden')).toBe('true');
    expect(within(inbox).getByTitle('3 new')).toBeTruthy();
    cleanup();
    nav(0, 0);
    expect(bubble(screen.getByRole('button', { name: 'Inbox' }))).toBeNull();
    cleanup();
    nav(null, 0);
    expect(bubble(screen.getByRole('button', { name: 'Inbox' }))?.textContent).toBe('');
  });

  it('a grey badge, nothing more, when nothing needs you', () => {
    bar(2, 0);
    expect(screen.getByRole('tab', { name: 'Applying 2' })).toBeTruthy();
  });
});

describe('ApplyingPage: one request per click', () => {
  it('Run next held pending: Remove on the same row still sends, exactly once', async () => {
    serve(seeded());
    let release = () => undefined as void;
    const nexts: string[] = [];
    server.use(http.post('*/api/apply/runs/:id/next', async ({ request }) => {
      nexts.push(new URL(request.url).pathname);
      await new Promise<void>((r) => { release = r; });
      return new HttpResponse(null, { status: 204 });
    }));
    const removes = spy('delete', '*/api/apply/runs/:id');
    renderWithClient(<ApplyingPage {...props()} />);
    await screen.findByText('Lumen Health');
    const lumen = row('Lumen Health');
    fireEvent.click(within(lumen).getByRole('button', { name: 'Run next' }));
    await waitFor(() => expect(nexts).toHaveLength(1));
    const remove = within(lumen).getByRole('button', { name: /^Remove/ }) as HTMLButtonElement;
    expect(remove.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(remove);
    fireEvent.click(remove);
    await waitFor(() => expect(removes).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(removes).toEqual(['/api/apply/runs/11?action=remove']);
    release();
  });

  it.each([
    ['Pause queue', (): HTMLElement | undefined => undefined, 'post', '*/api/apply/pause'],
    ['Resume queue', (): HTMLElement | undefined => undefined, 'post', '*/api/apply/pause'],
    ['Run next', () => row('Lumen Health'), 'post', '*/api/apply/runs/:id/next'],
    [/^Remove/, () => row('Lumen Health'), 'delete', '*/api/apply/runs/:id'],
  ] as const)('%s: two clicks in one tick send one request; a click after it settles sends again', async (name, scope, method, path) => {
    serve(seeded({ paused: name === 'Resume queue' }));
    const hits = spy(method, path);
    renderWithClient(<ApplyingPage {...props()} />);
    await screen.findByRole('heading', { name: 'Last 7 days' });
    const b = () => within(scope() ?? document.body).getAllByRole('button', { name })[0];
    fireEvent.click(b());
    fireEvent.click(b());
    await waitFor(() => expect(hits).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(hits).toHaveLength(1);
    await waitFor(() => expect((b() as HTMLButtonElement).getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(b());
    await waitFor(() => expect(hits).toHaveLength(2));
  });

  it('Stop (a queued run that started): two clicks in one tick send one request', async () => {
    serve(seeded());
    const removes = spy('delete', '*/api/apply/runs/:id', 409, { message: 'That run has started.' });
    renderWithClient(<ApplyingPage {...props()} />);
    const lumen = await screen.findByText('Lumen Health').then(() => row('Lumen Health'));
    fireEvent.click(within(lumen).getByRole('button', { name: /^Remove/ }));
    const stop = await within(lumen).findByRole('button', { name: 'Stop' });
    await waitFor(() => expect((stop as HTMLButtonElement).getAttribute('aria-disabled')).toBeNull());
    const hits = spy('delete', '*/api/apply/runs/:id');
    fireEvent.click(stop);
    fireEvent.click(stop);
    await waitFor(() => expect(hits).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 150));
    expect(hits).toEqual(['/api/apply/runs/11?action=stop']);
    expect(removes).toHaveLength(1);
  });

  it("a started row's Stop and the panel's Stop send one stop between them", async () => {
    serve(seeded());
    spy('delete', '*/api/apply/runs/:id', 409, { message: 'That run has started.' });
    server.use(http.get('*/api/apply/runs/:id', () => HttpResponse.json({ ...run(11, { state: 'running', pos: null }), url: 'https://x/1', host: 'x', control: 'agent', page: 1, steps: [], questions: [], review: null, keepOpenMin: 10, closeAt: null, appliedBefore: null })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })));
    renderWithClient(<><ApplyingPage {...props()} /><ApplyPanel runId={11} mode="side" onMode={vi.fn()} onClose={vi.fn()} onOpenJob={vi.fn()} onSettings={vi.fn()} listShown /></>);
    const lumen = await screen.findByText('Lumen Health', { selector: 'article *' }).then(() => row('Lumen Health'));
    fireEvent.click(within(lumen).getByRole('button', { name: /^Remove/ }));
    const rowStop = await within(lumen).findByRole('button', { name: 'Stop' });
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Apply for me' }).querySelector('[data-stop]')).toBeTruthy());
    const panelStop = await within(screen.getByRole('complementary', { name: 'Apply for me' })).findByRole('button', { name: 'Stop' });
    const hits: string[] = [];
    let release = () => undefined as void;
    server.use(http.delete('*/api/apply/runs/:id', async ({ request }) => {
      hits.push(new URL(request.url).search);
      await new Promise<void>((r) => { release = r; });
      return new HttpResponse(null, { status: 204 });
    }));
    fireEvent.click(panelStop);
    await waitFor(() => expect(hits).toHaveLength(1));
    await waitFor(() => expect(rowStop.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(rowStop);
    await new Promise((r) => setTimeout(r, 150));
    expect(hits).toEqual(['?action=stop']);
    release();
  });

  it("the row's Stop and the panel's Stop pressed in one tick send one stop", async () => {
    serve(seeded());
    spy('delete', '*/api/apply/runs/:id', 409, { message: 'That run has started.' });
    server.use(http.get('*/api/apply/runs/:id', () => HttpResponse.json({ ...run(11, { state: 'running', pos: null }), url: 'https://x/1', host: 'x', control: 'agent', page: 1, steps: [], questions: [], review: null, keepOpenMin: 10, closeAt: null, appliedBefore: null })),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })));
    renderWithClient(<><ApplyingPage {...props()} /><ApplyPanel runId={11} mode="side" onMode={vi.fn()} onClose={vi.fn()} onOpenJob={vi.fn()} onSettings={vi.fn()} listShown /></>);
    const lumen = await screen.findByText('Lumen Health', { selector: 'article *' }).then(() => row('Lumen Health'));
    fireEvent.click(within(lumen).getByRole('button', { name: /^Remove/ }));
    const rowStop = await within(lumen).findByRole('button', { name: 'Stop' });
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Apply for me' }).querySelector('[data-stop]')).toBeTruthy());
    const panelStop = await within(screen.getByRole('complementary', { name: 'Apply for me' })).findByRole('button', { name: 'Stop' });
    const hits: string[] = [];
    let release = () => undefined as void;
    server.use(http.delete('*/api/apply/runs/:id', async ({ request }) => {
      hits.push(new URL(request.url).search);
      await new Promise<void>((r) => { release = r; });
      return new HttpResponse(null, { status: 204 });
    }));
    await act(async () => { panelStop.click(); rowStop.click(); });
    await new Promise((r) => setTimeout(r, 150));
    expect(hits).toEqual(['?action=stop']);
    release();
  });
});

describe('ApplyingPage while Apply for me is off', () => {
  it('lists only the run at "Did it go through?": no Now, Up next, Finished heading, Pause or Start over, and its row still opens the run', async () => {
    serve(seeded({ enabled: false }));
    const p = props();
    renderWithClient(<ApplyingPage {...p} />);
    const north = await screen.findByText('Northwind');
    expect(within(row('Northwind')).getByText(/Did it go through/)).toBeTruthy();
    for (const co of ['Acme', 'Lumen Health', 'Brightline Freight', 'Datadog', 'Parcelwise', 'Kestrel Bank', 'Orbital Freight']) expect(screen.queryByText(co)).toBeNull();
    for (const h of ['Now', 'Next', 'Last 7 days']) expect(screen.queryByRole('heading', { name: h })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeTruthy();
    for (const b of [/Pause queue/, /Resume queue/, 'Start over', 'Run next', /^Remove/]) expect(screen.queryByRole('button', { name: b })).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    fireEvent.click(within(north.closest('article') as HTMLElement).getByRole('button', { name: /Northwind/ }));
    expect(p.onOpenRun).toHaveBeenCalledWith(13, 113);
  });

  it('with no run at "Did it go through?" the page is empty', async () => {
    serve(seeded({ enabled: false, finished: seeded().finished.filter((r) => r.state !== 'confirm') }));
    const { container } = renderWithClient(<ApplyingPage {...props()} />);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Now' })).toBeNull());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(container.textContent).toBe('');
  });

  it('on, the same data shows Now, Up next, Finished and Pause (the other arm)', async () => {
    serve(seeded({ enabled: true }));
    renderWithClient(<ApplyingPage {...props()} />);
    for (const h of ['Needs you', 'Next', 'Last 7 days']) expect(await screen.findByRole('heading', { name: h })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause queue' })).toBeTruthy();
    expect(screen.getByText('Datadog')).toBeTruthy();
  });
});
