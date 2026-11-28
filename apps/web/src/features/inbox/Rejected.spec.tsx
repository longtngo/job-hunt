import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, type JobsData, type JobSummary, type RejectedEntry } from '@jh/shared';
import { Toaster } from '@/components/ui/sonner';
import { useJobs } from '@/api/hooks';
import { server } from '../../test/setup';
import { detail, job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { Inbox } from './Inbox';
import { RejectedSection } from './Rejected';

const noop = () => undefined;
// Local noon, so no timezone moves the day.
const NOV20 = new Date(2026, 10, 20, 12).toISOString();
const entry = (jobId: number, o: Partial<RejectedEntry> = {}): RejectedEntry => ({ jobId, eventId: jobId * 10, score: 3, below: 5, refresh: false, at: NOV20, ...o });
const done = (id: number, o: Partial<JobSummary> = {}) => job(id, { status: 'done', outcome: 'Abandoned', score: 3, ...o });

// The server's list: OK and Not right take the job off it, their Undos put it back, as the API does.
let data: JobsData;
const calls: { url: string; body: unknown }[] = [];
let fail: string | null = null;
let hold: Promise<void> | null = null;
const post = (path: string, apply: (b: never, id: number) => void) =>
  http.post(`*/api/jobs/${path}`, async ({ request, params }) => {
    const text = await request.text();
    const body = text ? JSON.parse(text) : null;
    calls.push({ url: new URL(request.url).pathname, body });
    await hold;
    if (fail === path) return HttpResponse.json({ message: 'That job is no longer in Rejected automatically.' }, { status: 409 });
    apply(body as never, Number(params.id));
    return HttpResponse.json({});
  });
const kept = new Map<number, RejectedEntry>();
const drop = (ids: number[]) => { for (const e of data.rejected.filter((x) => ids.includes(x.jobId))) kept.set(e.jobId, e); data = { ...data, rejected: data.rejected.filter((x) => !ids.includes(x.jobId)) }; };
const restore = (ids: number[]) => { data = { ...data, rejected: [...data.rejected, ...ids.flatMap((i) => kept.get(i) ?? [])].sort((a, b) => b.score - a.score) }; };
beforeEach(() => {
  calls.length = 0; fail = null; hold = null; kept.clear();
  toast.dismiss(); // sonner keeps an earlier test's toasts
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json(data)),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))), // the card's score editor
    post('rejected/ok', (b: { items: { jobId: number }[] }) => drop(b.items.map((i) => i.jobId))),
    post('rejected/ok/undo', (b: { items: { jobId: number }[] }) => restore(b.items.map((i) => i.jobId))),
    post(':id/move-back', (_b, id) => { drop([id]); data = { ...data, jobs: data.jobs.map((j) => (j.id === id ? { ...j, status: 'ingested', outcome: null, movedBack: true } : j)) }; }),
    post(':id/move-back/undo', (_b, id) => { restore([id]); data = { ...data, jobs: data.jobs.map((j) => (j.id === id ? { ...j, status: 'done', outcome: 'Abandoned', movedBack: false } : j)) }; }),
  );
});

const setData = (n: number, o: (i: number) => Partial<RejectedEntry> = () => ({})) => {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  data = { jobs: ids.map((i) => done(i)), rejected: ids.map((i) => entry(i, { score: 4 - i / 100, ...o(i) })), noProfile: false, line: 5 };
};
// The section fed from the live list, as app.tsx does, inside the active tab panel the focus helpers look in.
const Live = ({ onOpen = noop }: { onOpen?: (id: number) => void }) => {
  const q = useJobs();
  return q.data ? <RejectedSection entries={q.data.rejected} jobs={q.data.jobs} line={q.data.line} onOpen={onOpen} /> : null;
};
const live = async (onOpen?: (id: number) => void) => {
  render(<QueryClientProvider client={testQueryClient()}><div role="tabpanel" data-state="active"><Live onOpen={onOpen} /></div><Toaster /></QueryClientProvider>);
  await screen.findAllByRole('article');
};
const card = (company: string) => screen.getByText(company).closest('article') as HTMLElement;
const btn = (company: string, name: string) => within(card(company)).getByRole('button', { name });
const undoIn = async (text: string) => within((await screen.findByText(text)).closest('li') as HTMLElement).getByRole('button', { name: 'Undo' });
const companies = () => screen.queryAllByRole('article').map((a) => within(a).getByText(/^Co\d+$/).textContent);

describe('a rejected card', () => {
  it('shows the tile, company, title, "Moved to Done <date>" with no outcome badge, and the reason', () => {
    renderWithClient(<RejectedSection entries={[entry(1, { score: 2.96 })]} jobs={[done(1, { score: 6.4, scoreYours: true, isNew: true })]} line={5} onOpen={noop} />);
    const a = card('Co1');
    expect(within(a).getByTestId('score').textContent).toBe(`6.4${copy.yours.badge}`); // the job's current score
    expect(within(a).getByText('New')).toBeTruthy();
    expect(within(a).getByText('Engineer')).toBeTruthy();
    expect(within(a).getByText('Moved to Done Nov 20')).toBeTruthy();
    expect(within(a).queryByText('Abandoned')).toBeNull();
    expect(within(a).queryByText(/in Done/)).toBeNull();
    const why = within(a).getByText('Fit 3.0 is below your line of 5.');
    expect(why.className).toMatch(/bg-lo-soft/);
    expect(why.className).toMatch(/text-lo/);
    expect(within(a).getByRole('button', { name: copy.rejected.change })).toBeTruthy();
  });

  it('the reason names the line the job fell below, not the line now', () => {
    renderWithClient(<RejectedSection entries={[entry(1, { below: 5 })]} jobs={[done(1)]} line={6} onOpen={noop} />);
    expect(screen.getByText('Fit 3.0 is below your line of 5.')).toBeTruthy();
    expect(screen.queryByText('Fit 3.0 is below your line of 6.')).toBeNull();
  });

  it('a dismissal after a research refresh says so', () => {
    renderWithClient(<RejectedSection entries={[entry(1, { refresh: true, score: 2.5 })]} jobs={[done(1)]} line={5} onOpen={noop} />);
    expect(screen.getByText('Fit 2.5 is below your line of 5, after a research refresh.')).toBeTruthy();
  });

  it('clicking the card body opens the detail; its buttons do not', () => {
    const onOpen = vi.fn();
    renderWithClient(<RejectedSection entries={[entry(1)]} jobs={[done(1)]} line={5} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.change }));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Engineer'));
    expect(onOpen).toHaveBeenCalledWith(1);
    fireEvent.keyDown(card('Co1'), { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("Enter on a card's button does not open the job; Enter on the card does", () => {
    const onOpen = vi.fn();
    renderWithClient(<RejectedSection entries={[entry(1)]} jobs={[done(1)]} line={5} onOpen={onOpen} />);
    for (const name of [copy.rejected.ok, copy.rejected.notRight, copy.rejected.change]) fireEvent.keyDown(btn('Co1', name), { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(card('Co1'), { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith(1);
  });

  it('Change scores toggles the editor slot open and shut', () => {
    renderWithClient(<RejectedSection entries={[entry(1)]} jobs={[done(1)]} line={5} onOpen={noop} />);
    const b = screen.getByRole('button', { name: copy.rejected.change });
    expect(b.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(b);
    expect(b.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(b);
    expect(b.getAttribute('aria-expanded')).toBe('false');
  });

  it('an entry whose job is not in the list draws no card', () => {
    renderWithClient(<RejectedSection entries={[entry(1), entry(2)]} jobs={[done(2)]} line={5} onOpen={noop} />);
    expect(companies()).toEqual(['Co2']);
  });
});

describe('OK', () => {
  it('posts {items:[{jobId, eventId}]}, toasts the OK copy, and the card leaves; Undo posts the same items to /ok/undo and it is back', async () => {
    setData(2);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    const undo = await undoIn(copy.rejected.okToast('Co1'));
    expect(calls).toEqual([{ url: '/api/jobs/rejected/ok', body: { items: [{ jobId: 1, eventId: 10 }] } }]);
    await waitFor(() => expect(companies()).toEqual(['Co2']));
    fireEvent.click(undo);
    await waitFor(() => expect(companies()).toEqual(['Co1', 'Co2']));
    expect(calls[1]).toEqual({ url: '/api/jobs/rejected/ok/undo', body: { items: [{ jobId: 1, eventId: 10 }] } });
    await waitFor(() => expect(document.activeElement).toBe(card('Co1'))); // focusAfterUndo
  });

  it('a double click sends one request, and the buttons are inert while it is out', async () => {
    setData(2);
    let release: () => void = noop;
    hold = new Promise((r) => { release = r; });
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    fireEvent.click(btn('Co1', copy.rejected.ok));
    fireEvent.click(btn('Co1', copy.rejected.notRight));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(btn('Co1', copy.rejected.ok).getAttribute('aria-disabled')).toBe('true');
    expect(btn('Co1', copy.rejected.notRight).getAttribute('aria-disabled')).toBe('true');
    expect(btn('Co2', copy.rejected.ok).getAttribute('aria-disabled')).toBeNull(); // only that card
    release();
    await waitFor(() => expect(companies()).toEqual(['Co2']));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(1);
  });

  it('a failure toasts the server reason, keeps the card and frees its buttons', async () => {
    setData(1);
    fail = 'rejected/ok';
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    expect(await screen.findByText('That job is no longer in Rejected automatically.')).toBeTruthy();
    expect(screen.queryByText(copy.rejected.okToast('Co1'))).toBeNull();
    await waitFor(() => expect(btn('Co1', copy.rejected.ok).getAttribute('aria-disabled')).toBeNull());
    expect(companies()).toEqual(['Co1']);
  });

  describe('focus once the card is gone', () => {
    it('goes to the next card\'s OK', async () => {
      setData(3);
      await live();
      btn('Co2', copy.rejected.ok).focus();
      fireEvent.click(btn('Co2', copy.rejected.ok));
      await waitFor(() => expect(companies()).toEqual(['Co1', 'Co3']));
      await waitFor(() => expect(document.activeElement).toBe(btn('Co3', copy.rejected.ok)));
    });

    it('else the previous card\'s OK', async () => {
      setData(2);
      await live();
      btn('Co2', copy.rejected.ok).focus();
      fireEvent.click(btn('Co2', copy.rejected.ok));
      await waitFor(() => expect(companies()).toEqual(['Co1']));
      await waitFor(() => expect(document.activeElement).toBe(btn('Co1', copy.rejected.ok)));
    });

    it('else the section heading', async () => {
      setData(1);
      await live();
      btn('Co1', copy.rejected.notRight).focus();
      fireEvent.click(btn('Co1', copy.rejected.notRight));
      await waitFor(() => expect(companies()).toEqual([]));
      await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-rejected')));
    });

    it('is left alone when the user moved focus meanwhile', async () => {
      setData(2);
      let release: () => void = noop;
      hold = new Promise((r) => { release = r; });
      await live();
      fireEvent.click(btn('Co1', copy.rejected.ok));
      await waitFor(() => expect(calls).toHaveLength(1));
      const other = btn('Co2', copy.rejected.notRight);
      other.focus();
      release();
      await waitFor(() => expect(companies()).toEqual(['Co2']));
      await new Promise((r) => setTimeout(r, 50));
      expect(document.activeElement).toBe(other);
    });

    it('stays put when the request fails (the card is still there)', async () => {
      setData(2);
      fail = 'rejected/ok';
      await live();
      const b = btn('Co1', copy.rejected.ok);
      b.focus();
      fireEvent.click(b);
      await screen.findByText('That job is no longer in Rejected automatically.');
      await new Promise((r) => setTimeout(r, 50));
      expect(document.activeElement).toBe(b);
    });
  });
});

describe('OK all', () => {
  it('shows only for more than one; posts every listed entry; toasts; Undo posts the same items; focus goes to the heading', async () => {
    setData(3);
    await live();
    const all = screen.getByRole('button', { name: copy.rejected.okAll(3) });
    all.focus();
    fireEvent.click(all);
    const undo = await undoIn('Cleared 3 jobs. They stay in Done on the Board.');
    const items = [{ jobId: 1, eventId: 10 }, { jobId: 2, eventId: 20 }, { jobId: 3, eventId: 30 }];
    expect(calls).toEqual([{ url: '/api/jobs/rejected/ok', body: { items } }]);
    await waitFor(() => expect(companies()).toEqual([]));
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-rejected')));
    fireEvent.click(undo);
    await waitFor(() => expect(companies()).toHaveLength(3));
    expect(calls[1]).toEqual({ url: '/api/jobs/rejected/ok/undo', body: { items } });
    await waitFor(() => expect(document.activeElement).toBe(card('Co1'))); // focusAfterUndo: the first restored card
  });

  it('acts on the entries it is given (the filtered list), and a second press sends nothing', async () => {
    setData(4);
    let release: () => void = noop;
    hold = new Promise((r) => { release = r; });
    renderWithClient(<><RejectedSection entries={data.rejected.slice(1, 3)} jobs={data.jobs} line={5} onOpen={noop} /><Toaster /></>);
    const all = screen.getByRole('button', { name: copy.rejected.okAll(2) });
    fireEvent.click(all);
    fireEvent.click(all);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(all.getAttribute('aria-disabled')).toBe('true');
    expect(calls[0].body).toEqual({ items: [{ jobId: 2, eventId: 20 }, { jobId: 3, eventId: 30 }] });
    release();
    await screen.findByText(copy.rejected.okAllToast(2));
    expect(calls).toHaveLength(1);
  });

  it('with 12 rejected and 10 shown, OK all reads and sends all 12', async () => {
    setData(12);
    await live();
    expect(screen.getAllByRole('article')).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'OK all 12' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ items: Array.from({ length: 12 }, (_, i) => ({ jobId: i + 1, eventId: (i + 1) * 10 })) });
  });

  it('one entry has no OK all', () => {
    renderWithClient(<RejectedSection entries={[entry(1)]} jobs={[done(1)]} line={5} onOpen={noop} />);
    expect(screen.queryByRole('button', { name: /^OK all/ })).toBeNull();
  });
});

describe('OK all and a card\'s buttons are inert to each other', () => {
  it('while OK all is out, a card\'s OK and Not right send nothing and are aria-disabled', async () => {
    setData(3);
    let release: () => void = noop;
    hold = new Promise((r) => { release = r; });
    await live();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(3) }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(btn('Co2', copy.rejected.ok).getAttribute('aria-disabled')).toBe('true'));
    expect(btn('Co2', copy.rejected.notRight).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(btn('Co2', copy.rejected.ok));
    fireEvent.click(btn('Co3', copy.rejected.notRight));
    release();
    await screen.findByText(copy.rejected.okAllToast(3));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(1);
  });

  it('while a card\'s request is out, OK all sends nothing and is aria-disabled; it is free again after', async () => {
    setData(3);
    let release: () => void = noop;
    hold = new Promise((r) => { release = r; });
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    await waitFor(() => expect(calls).toHaveLength(1));
    const all = screen.getByRole('button', { name: copy.rejected.okAll(3) });
    await waitFor(() => expect(all.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(all);
    release();
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3']));
    expect(calls).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('button', { name: copy.rejected.okAll(2) }).getAttribute('aria-disabled')).toBeNull());
  });
});

describe('under a filter, the last matching rejected job leaving hides the section', () => {
  // As app.tsx: the filter narrows the jobs, and rejected to the jobs shown; the filter input is on the page.
  const Filtered = ({ filter }: { filter: string }) => {
    const q = useJobs();
    if (!q.data) return null;
    const shown = q.data.jobs.filter((j) => (j.company ?? '').toLowerCase().includes(filter));
    return <Inbox jobs={shown} rejected={q.data.rejected.filter((e) => shown.some((j) => j.id === e.jobId))} line={q.data.line} filter={filter} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} />;
  };
  const filtered = async (jobs: JobSummary[]) => {
    data = { jobs, rejected: [entry(1)], noProfile: false, line: 5 };
    render(<QueryClientProvider client={testQueryClient()}><input aria-label="Filter" /><div role="tabpanel" data-state="active"><Filtered filter="co1" /></div><Toaster /></QueryClientProvider>);
    await screen.findByRole('heading', { name: copy.rejected.title });
  };
  const leave = async (name: string) => {
    const b = btn('Co1', name);
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryByRole('heading', { name: copy.rejected.title })).toBeNull());
  };

  it('focus goes to To decide\'s heading (before Up next\'s)', async () => {
    await filtered([done(1), job(10), job(2), job(11, { status: 'applied', followUpOn: '2026-01-01' })]);
    await leave(copy.rejected.ok);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-todecide')));
  });

  it('else Up next\'s heading', async () => {
    await filtered([done(1), job(11, { status: 'applied', followUpOn: '2026-01-01' })]);
    await leave(copy.rejected.ok);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-upnext')));
  });

  it('Not right: the job itself is now in To decide, and focus goes to its heading', async () => {
    await filtered([done(1), job(11, { status: 'applied', followUpOn: '2026-01-01' })]);
    await leave(copy.rejected.notRight);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-todecide')));
  });

  it('else the filter input ("No jobs match" alone)', async () => {
    await filtered([done(1), job(2)]);
    await leave(copy.rejected.ok);
    await screen.findByText(/No jobs match/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Filter' })));
  });

  it('a page that opens under a filter with no rejected match takes no focus', () => {
    renderWithClient(<Inbox jobs={[job(10)]} rejected={[]} line={5} filter="co1" selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} />);
    expect(document.activeElement).toBe(document.body);
  });

  it('is left alone when the user put focus somewhere since', async () => {
    let release: () => void = noop;
    hold = new Promise((r) => { release = r; });
    await filtered([done(1), job(10)]);
    fireEvent.click(btn('Co1', copy.rejected.ok));
    await waitFor(() => expect(calls).toHaveLength(1));
    const f = screen.getByRole('textbox', { name: 'Filter' });
    f.focus();
    release();
    await waitFor(() => expect(screen.queryByRole('heading', { name: copy.rejected.title })).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(f);
  });
});

describe('Not right', () => {
  it('posts move-back with no scores, toasts, and the card leaves; Undo posts /move-back/undo and it is back', async () => {
    setData(2);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.notRight));
    const undo = await undoIn('Co1 moved back to To decide.');
    expect(calls).toEqual([{ url: '/api/jobs/1/move-back', body: { eventId: 10 } }]);
    await waitFor(() => expect(companies()).toEqual(['Co2']));
    fireEvent.click(undo);
    await waitFor(() => expect(companies()).toEqual(['Co1', 'Co2']));
    expect(calls[1]).toEqual({ url: '/api/jobs/1/move-back/undo', body: null });
    await waitFor(() => expect(document.activeElement).toBe(card('Co1')));
  });

  it('a failure toasts (the plain button is not silent) and keeps the card', async () => {
    setData(1);
    fail = ':id/move-back';
    await live();
    fireEvent.click(btn('Co1', copy.rejected.notRight));
    expect(await screen.findByText('That job is no longer in Rejected automatically.')).toBeTruthy();
    expect(companies()).toEqual(['Co1']);
  });

  it('a toast names a poster job by its post', async () => {
    setData(1);
    data = { ...data, jobs: [done(1, { company: 'Ladders', companySource: 'poster', via: ['Ladders'] })] };
    await live();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.notRight }));
    expect(await screen.findByText('The Ladders post moved back to To decide.')).toBeTruthy();
  });
});

describe('Show more', () => {
  it('30 show 10 and "Show 20 more"; after it all 30 and no button; focus on the first newly shown card', async () => {
    setData(30);
    await live();
    expect(companies()).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'Show 20 more' }));
    expect(companies()).toHaveLength(30);
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('article')[10]));
  });

  it('25 show "Show 15 more"', async () => {
    setData(25);
    await live();
    fireEvent.click(screen.getByRole('button', { name: 'Show 15 more' }));
    expect(companies()).toHaveLength(25);
  });

  it('10 show no button', async () => {
    setData(10);
    await live();
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
  });

  it('45 show 10, then 30, then 45', async () => {
    setData(45);
    await live();
    fireEvent.click(screen.getByRole('button', { name: 'Show 20 more' }));
    expect(companies()).toHaveLength(30);
    fireEvent.click(screen.getByRole('button', { name: 'Show 15 more' }));
    expect(companies()).toHaveLength(45);
  });
});

describe('To decide rows of jobs moved back', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 12));
  });
  afterEach(() => vi.useRealTimers());
  const view = (jobs: JobSummary[]) => renderWithClient(<Inbox jobs={jobs} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} />);

  it('read "Moved back by you today", or its date, in place of the days in the Inbox; other rows keep theirs', () => {
    view([
      job(1, { movedBack: true, statusChangedAt: new Date(2026, 10, 22, 9).toISOString() }),
      job(2, { movedBack: true, statusChangedAt: NOV20 }),
      job(3, { statusChangedAt: NOV20 }),
    ]);
    const meta = (id: number) => within(screen.getByText(`Co${id}`).closest('article') as HTMLElement);
    expect(meta(1).getByText('Moved back by you today')).toBeTruthy();
    expect(meta(1).queryByText(/in Inbox/)).toBeNull();
    expect(meta(2).getByText('Moved back by you Nov 20')).toBeTruthy();
    expect(meta(3).getByText('2 days in Inbox')).toBeTruthy();
    expect(meta(3).queryByText(/Moved back/)).toBeNull();
  });
});

// act keeps a stray state update after a test from warning.
afterEach(async () => { await act(async () => undefined); });
