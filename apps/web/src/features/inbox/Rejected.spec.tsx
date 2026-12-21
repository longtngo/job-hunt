import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, type DuplicateEntry, type JobsData, type JobSummary, type RejectedEntry } from '@jh/shared';
import { Toaster } from '@/components/ui/sonner';
import { useJobs } from '@/api/hooks';
import { server } from '../../test/setup';
import { detail, job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { Inbox } from './Inbox';
import { RejectedSection } from './Rejected';
import { Folds } from './InboxSection';
import { readFold, saveFold } from '@/lib/folds';
import { Tabs } from '@/components/ui/tabs';
import { TopBar } from '@/features/shell/TopBar';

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
  return q.data ? <RejectedSection entries={q.data.rejected} duplicates={q.data.duplicates} jobs={q.data.jobs} line={q.data.line} onOpen={onOpen} /> : null;
};
// The Inbox's own fold state (jh.inboxFolded), for the groups' fold buttons.
const FoldedLive = () => {
  const [folded, setFolded] = useState(() => Object.fromEntries(['inbox-rejected-dup', 'inbox-rejected-low'].map((k) => [k, readFold('jh.inboxFolded', k) ?? false])));
  return <Folds value={{ folded, setFold: (k, f) => { setFolded((m) => ({ ...m, [k]: f })); saveFold('jh.inboxFolded', k, f); } }}><Live /></Folds>;
};
const liveFolds = async () => {
  render(<QueryClientProvider client={testQueryClient()}><div role="tabpanel" data-state="active"><FoldedLive /></div><Toaster /></QueryClientProvider>);
  await screen.findAllByRole('article');
};
const live = async (onOpen?: (id: number) => void) => {
  const qc = testQueryClient();
  render(<QueryClientProvider client={qc}><div role="tabpanel" data-state="active"><Live onOpen={onOpen} /></div><Toaster /></QueryClientProvider>);
  await screen.findAllByRole('article');
  return qc;
};
const card = (company: string) => screen.getByText(company).closest('article') as HTMLElement;
const btn = (company: string, name: string) => within(card(company)).getByRole('button', { name });
const undoIn = async (text: string) => within((await screen.findByText(text)).closest('li') as HTMLElement).getByRole('button', { name: 'Undo' });
const companies = () => screen.queryAllByRole('article').map((a) => within(a).getByText(/^Co\d+$/).textContent);

describe('a rejected card', () => {
  it('shows the tile, company, title, "Moved to Done <date>" with no outcome badge, and the reason', () => {
    renderWithClient(<RejectedSection entries={[entry(1, { score: 2.96 })]} jobs={[done(1, { score: 6.4, ratedByYou: 6, scoreYours: true, isNew: true })]} line={5} onOpen={noop} />);
    const a = card('Co1');
    expect(within(a).getByTestId('score').textContent).toBe(`6.4${copy.yours.badge}`); // the job's current score
    for (const k of ['row-span-2', 'max-[700px]:row-span-1']) expect(within(a).getByTestId('score').classList.contains(k)).toBe(true); // the tile runs both rows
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

  it('an overall-only rating: the score is all yours, yet with nothing rated the tile carries no word', () => {
    renderWithClient(<RejectedSection entries={[entry(1, { score: 2.96 })]} jobs={[done(1, { score: 6.4, ratedByYou: 0, scoreYours: true, isNew: true })]} line={5} onOpen={noop} />);
    expect(within(card('Co1')).getByTestId('score').textContent).toBe('6.4'); // the control: a gate reverted to scoreYours reads "6.4yours"
  });

  describe('after the line moved, a card names the line it fell below, the Low score group the line now', () => {
    const header = () => screen.getByText(/moved to Done$/).textContent;
    const group = () => screen.getByRole('group', { name: /^Low score/ });
    it('raised: the card names the line it fell below, in the past; the header names no line', () => {
      renderWithClient(<RejectedSection entries={[entry(1, { below: 5 }), entry(2, { below: 5 })]} jobs={[done(1), done(2)]} line={6} onOpen={noop} />);
      expect(screen.getAllByText('Fit 3.0 was below your line of 5 when it moved.')).toHaveLength(2);
      expect(within(screen.getAllByRole('article')[0]).queryByText(/line of 6/)).toBeNull(); // the Low score group names the line now, the cards the one they fell below
      expect(header()).toBe('2 moved to Done');
    });
    it('lowered: the same', () => {
      renderWithClient(<RejectedSection entries={[entry(1, { below: 5, refresh: true })]} jobs={[done(1)]} line={4} onOpen={noop} />);
      expect(screen.getByText('Fit 3.0 was below your line of 5 when it moved, after a research refresh.')).toBeTruthy();
      expect(within(screen.getAllByRole('article')[0]).queryByText(/line of 4/)).toBeNull();
      expect(header()).toBe('1 moved to Done');
    });
    it('mixed: a card dismissed against the line now reads the present; the header names no line', () => {
      renderWithClient(<RejectedSection entries={[entry(1, { below: 6 }), entry(2, { below: 5 })]} jobs={[done(1), done(2)]} line={6} onOpen={noop} />);
      expect(within(card('Co1')).getByText('Fit 3.0 is below your line of 6.')).toBeTruthy();
      expect(within(card('Co2')).getByText('Fit 3.0 was below your line of 5 when it moved.')).toBeTruthy();
      expect(header()).toBe('2 moved to Done');
    });
    it('every listed job dismissed against the line now: the header names it', () => {
      renderWithClient(<RejectedSection entries={[entry(1, { below: 6 }), entry(2, { below: 6 })]} jobs={[done(1), done(2)]} line={6} onOpen={noop} />);
      expect(header()).toBe('2 moved to Done');
    expect(within(group()).getByText('below your line of 6')).toBeTruthy();
      expect(screen.getAllByText('Fit 3.0 is below your line of 6.')).toHaveLength(2);
    });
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

  it('with the server down (an empty 502), OK toasts plain words, never a bare status', async () => {
    setData(1);
    server.use(http.post('*/api/jobs/rejected/ok', () => new HttpResponse('', { status: 502 })));
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    expect(await screen.findByText("The app's server isn't answering. Try again in a moment.")).toBeTruthy();
    expect(screen.queryByText(/HTTP 502/)).toBeNull();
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
    const undo = await undoIn(copy.rejected.okAllToast(3));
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

describe('after a failed request, a later refetch moves no focus', () => {
  // Another tab or the Board takes the job off the list later, with focus on <body>: nothing the user just did, so focus stays.
  const later = async (qc: ReturnType<typeof testQueryClient>, ids: number[]) => {
    fail = null;
    drop(ids);
    (document.activeElement as HTMLElement | null)?.blur();
    await qc.invalidateQueries({ queryKey: ['jobs'] });
    await waitFor(() => expect(companies()).not.toContain(`Co${ids[0]}`));
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(document.body);
  };
  it('a card\'s OK', async () => {
    setData(3);
    fail = 'rejected/ok';
    const qc = await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    await screen.findByText('That job is no longer in Rejected automatically.');
    await waitFor(() => expect(btn('Co1', copy.rejected.ok).getAttribute('aria-disabled')).toBeNull());
    await later(qc, [1]);
  });
  it("one card's failure leaves another card's leaving alone: focus still goes on from that card", async () => {
    setData(3);
    fail = 'rejected/ok';
    let release: () => void = noop;
    hold = new Promise((r) => { release = r; });
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok)); // fails
    btn('Co2', copy.rejected.notRight).focus();
    fireEvent.click(btn('Co2', copy.rejected.notRight)); // goes
    await waitFor(() => expect(calls).toHaveLength(2));
    release();
    await waitFor(() => expect(companies()).toEqual(['Co1', 'Co3']));
    await waitFor(() => expect(document.activeElement).toBe(btn('Co3', copy.rejected.ok)));
  });
  it('OK all, on three cards', async () => {
    setData(3);
    fail = 'rejected/ok';
    const qc = await live();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(3) }));
    await screen.findByText('That job is no longer in Rejected automatically.');
    expect(companies()).toEqual(['Co1', 'Co2', 'Co3']);
    await later(qc, [1, 2]); // one left: OK all is gone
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

describe("a toast's Undo and OK all exclude each other", () => {
  const holdPosts = () => { let release: () => void = noop; hold = new Promise((r) => { release = r; }); return () => { hold = null; release(); }; };
  it("a card toast's Undo pressed while OK all is out waits, then runs once OK all settles, without a second press", async () => {
    setData(3);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    const undo = await undoIn(copy.rejected.okToast('Co1'));
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3']));
    const release = holdPosts();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.click(undo);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(2); // not beside OK all
    release();
    await screen.findByText(copy.rejected.okAllToast(2));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toEqual({ url: '/api/jobs/rejected/ok/undo', body: { items: [{ jobId: 1, eventId: 10 }] } });
    await waitFor(() => expect(companies()).toEqual(['Co1']));
  });

  it('a queued Undo is announced while it waits and when its job is back, and the job takes focus after OK all moved it', async () => {
    setData(3);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    const undo = await undoIn(copy.rejected.okToast('Co1'));
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3']));
    const release = holdPosts();
    const all = screen.getByRole('button', { name: copy.rejected.okAll(2) });
    all.focus();
    fireEvent.click(all);
    await waitFor(() => expect(calls).toHaveLength(2));
    const said = () => within(document.querySelector('section[aria-labelledby="inbox-rejected"]') as HTMLElement).getByRole('status').textContent;
    fireEvent.click(undo);
    expect(said()).toBe(copy.rejected.undoWaits);
    release();
    await waitFor(() => expect(companies()).toEqual(['Co1']));
    await waitFor(() => expect(said()).toBe(copy.rejected.undoBack('Co1')));
    await waitFor(() => expect(document.activeElement).toBe(card('Co1'))); // not OK all's landing on the heading
  });

  it('a queued Undo leaves focus alone when the user moved it while it waited (decided at the press)', async () => {
    setData(3);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    const undo = await undoIn(copy.rejected.okToast('Co1'));
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3']));
    const release = holdPosts();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.click(undo);
    const mine = document.getElementById('inbox-rejected') as HTMLElement; // stays on the page, unlike the cards OK all clears
    fireEvent.pointerDown(mine);
    mine.focus();
    release();
    await waitFor(() => expect(companies()).toEqual(['Co1']));
    await new Promise((r) => setTimeout(r, 100));
    expect(document.activeElement).toBe(mine);
  });

  it("an Undo that is not queued is announced when its job is back", async () => {
    setData(2);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.notRight));
    fireEvent.click(await undoIn(copy.rejected.backToast('Co1')));
    await waitFor(() => expect(within(document.querySelector('section[aria-labelledby="inbox-rejected"]') as HTMLElement).getByRole('status').textContent).toBe(copy.rejected.undoBack('Co1')));
  });

  it('two Undos pressed while OK all is out both run once it settles', async () => {
    setData(4);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    const u1 = await undoIn(copy.rejected.okToast('Co1'));
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3', 'Co4']));
    fireEvent.click(btn('Co2', copy.rejected.notRight));
    const u2 = await undoIn(copy.rejected.backToast('Co2'));
    await waitFor(() => expect(companies()).toEqual(['Co3', 'Co4']));
    const release = holdPosts();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls).toHaveLength(3));
    fireEvent.click(u1);
    fireEvent.click(u2);
    release();
    await waitFor(() => expect(calls).toHaveLength(5));
    expect(calls.slice(3).map((c) => c.url).sort()).toEqual(['/api/jobs/2/move-back/undo', '/api/jobs/rejected/ok/undo']);
    await waitFor(() => expect(companies()).toEqual(['Co1', 'Co2']));
  });

  it("an Undo pressed while OK all is out still runs when OK all fails", async () => {
    setData(3);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.ok));
    const undo = await undoIn(copy.rejected.okToast('Co1'));
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3']));
    const release = holdPosts();
    fail = 'rejected/ok';
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.click(undo);
    release();
    await screen.findByText('That job is no longer in Rejected automatically.');
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].url).toBe('/api/jobs/rejected/ok/undo');
    await waitFor(() => expect(companies()).toEqual(['Co1', 'Co2', 'Co3']));
  });

  it("while a toast's Undo is out, OK all sends nothing and is aria-disabled; it is free again after", async () => {
    setData(4);
    await live();
    fireEvent.click(btn('Co1', copy.rejected.notRight));
    const undo = await undoIn(copy.rejected.backToast('Co1'));
    await waitFor(() => expect(companies()).toEqual(['Co2', 'Co3', 'Co4']));
    const release = holdPosts();
    fireEvent.click(undo);
    await waitFor(() => expect(calls).toHaveLength(2));
    const all = screen.getByRole('button', { name: copy.rejected.okAll(3) });
    await waitFor(() => expect(all.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(all);
    release();
    await waitFor(() => expect(companies()).toEqual(['Co1', 'Co2', 'Co3', 'Co4']));
    expect(calls.map((c) => c.url)).toEqual(['/api/jobs/1/move-back', '/api/jobs/1/move-back/undo']);
    await waitFor(() => expect(screen.getByRole('button', { name: copy.rejected.okAll(4) }).getAttribute('aria-disabled')).toBeNull());
  });

  it("OK all's own Undo pressed while a second OK all is out (the filter changed between) runs once that one settles", async () => {
    setData(4);
    const qc = testQueryClient();
    const view = (entries: RejectedEntry[]) => <QueryClientProvider client={qc}><RejectedSection entries={entries} jobs={data.jobs} line={5} onOpen={noop} /><Toaster /></QueryClientProvider>;
    const [first, second] = [data.rejected.slice(0, 2), data.rejected.slice(2)];
    const r = render(view(first));
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    const undo = await undoIn(copy.rejected.okAllToast(2));
    r.rerender(view(second));
    const release = holdPosts();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.click(undo);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(2);
    release();
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toEqual({ url: '/api/jobs/rejected/ok/undo', body: { items: [{ jobId: 1, eventId: 10 }, { jobId: 2, eventId: 20 }] } });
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
    render(<QueryClientProvider client={testQueryClient()}><Tabs value="inbox"><TopBar inboxCount={0} inboxNew={0} applying={0} needsYou={0} filter="co1" onFilter={noop} onProfile={noop} /></Tabs><div role="tabpanel" data-state="active"><Filtered filter="co1" /></div><Toaster /></QueryClientProvider>);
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

  it('without checkVisibility (Safari before 17.4) it still renders and focuses To decide\'s heading', async () => {
    const saved = Element.prototype.checkVisibility;
    delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility;
    try {
      await filtered([done(1), job(10), job(2)]);
      await leave(copy.rejected.ok);
      await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-todecide')));
    } finally { Element.prototype.checkVisibility = saved; }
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
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Filter' })));
  });

  it("an Undo under the filter is announced even though the section went with its last card", async () => {
    for (const [others, name] of [[[job(10)], 'To decide left'], [[job(2)], 'nothing else matches']] as const) {
      toast.dismiss();
      await filtered([done(1), ...others]);
      // The same element throughout: a live region put back already filled is often not read out.
      const line = document.querySelector('[role="tabpanel"] > p[role="status"]');
      expect(line, name).toBeTruthy();
      await leave(copy.rejected.ok);
      fireEvent.click(await undoIn(copy.rejected.okToast('Co1')));
      await waitFor(() => expect(screen.getByText(copy.rejected.undoBack('Co1')), name).toBe(line));
      expect(line?.isConnected, name).toBe(true);
      cleanup();
    }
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
    const f = screen.getByRole('searchbox', { name: 'Filter' });
    f.focus();
    release();
    await waitFor(() => expect(screen.queryByRole('heading', { name: copy.rejected.title })).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(f);
  });
});

describe('a rejected card names its cause', () => {
  const rule = (o: Partial<NonNullable<RejectedEntry['rule']>> = {}) => ({ id: 7, text: 'no C# roles', why: 'C#', support: 3, movedBack: 1, min: 2, deleted: false, ...o });
  const reason = () => within(card('Co1')).getByText(/Fit 3\.0/).closest('[data-reason]') as HTMLElement;
  const show = (e: Partial<RejectedEntry>, onRule: (id: number) => void = noop) =>
    renderWithClient(<RejectedSection entries={[entry(1, e)]} jobs={[done(1)]} line={5} onOpen={noop} onRule={onRule} />);

  it('a learned rule card: Learned rule: <link> (C#). Score capped at 2. and Backed by 3 comments. Moved back 1 of 2.', () => {
    show({ rule: rule() });
    expect(reason().textContent).toContain('Learned rule: no C# roles (C#). Score capped at 2.');
    expect(reason().textContent).toContain('Backed by 3 comments. Moved back 1 of 2.');
    expect(within(reason()).getByRole('button', { name: 'no C# roles' })).toBeTruthy();
  });

  it('one comment reads comment, not comments', () => {
    show({ rule: rule({ support: 1 }) });
    expect(reason().textContent).toContain('Backed by 1 comment. Moved back');
  });

  it('the rule link calls onRule with the rule id', () => {
    const onRule = vi.fn();
    const onOpen = vi.fn();
    renderWithClient(<RejectedSection entries={[entry(1, { rule: rule() })]} jobs={[done(1)]} line={5} onOpen={onOpen} onRule={onRule} />);
    fireEvent.click(within(reason()).getByRole('button', { name: 'no C# roles' }));
    expect(onRule.mock.calls).toEqual([[7]]);
    expect(onOpen).not.toHaveBeenCalled(); // the link does not open the job under it
  });

  it('a deleted rule: (rule since deleted), no link, no backed line', () => {
    show({ rule: rule({ id: null, deleted: true }) });
    expect(reason().textContent).toContain('Learned rule: no C# roles (C#) (rule since deleted). Score capped at 2.');
    expect(within(reason()).queryByRole('button')).toBeNull();
    expect(reason().textContent).not.toContain('Backed by');
  });

  it('a rewritten rule: the hit text, no link', () => {
    show({ rule: rule({ id: null, why: null }) });
    expect(reason().textContent).toContain('Learned rule: no C# roles. Score capped at 2.');
    expect(reason().textContent).not.toContain('since deleted');
    expect(within(reason()).queryByRole('button')).toBeNull();
    expect(reason().textContent).not.toContain('Backed by');
  });

  it('a user dealbreaker: Your dealbreaker: no full onsite. Score capped at 2.', () => {
    show({ dealbreaker: 'no full onsite' });
    expect(reason().textContent).toContain('Your dealbreaker: no full onsite. Score capped at 2.');
    expect(reason().textContent).not.toContain('Learned rule');
  });

  it('a card with a rule and a dealbreaker names the rule only', () => {
    show({ rule: rule(), dealbreaker: 'no full onsite' });
    expect(reason().textContent).not.toContain('Your dealbreaker');
  });

  it('a card with neither shows only the score reason', () => {
    show({});
    expect(reason().textContent).toBe('Fit 3.0 is below your line of 5.');
  });

  it('Not right still sends move-back for a rule card', async () => {
    setData(1, () => ({ rule: rule() }));
    await live();
    fireEvent.click(btn('Co1', copy.rejected.notRight));
    await waitFor(() => expect(calls).toEqual([{ url: '/api/jobs/1/move-back', body: { eventId: 10 } }]));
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

describe('Duplicates: copies the AI moved to Done', () => {
  const DEC4 = new Date(2026, 11, 4, 12).toISOString();
  const orig = (o: object = {}) => ({ id: 99, company: 'Zillow', companySource: 'post' as const, via: [], url: 'https://boards.greenhouse.io/z/1', status: 'done' as const, archived: false, title: 'Senior Software Development Engineer', history: [{ kind: 'applied' as const, at: DEC4 }], ...o });
  const dupJob = (id: number, o: Partial<JobSummary> = {}) => done(id, { company: `Co${id}`, title: 'Senior Software Engineer', url: 'https://www.linkedin.com/jobs/1', salaryShort: '$178k-$214k', matchReason: 'Same team (Rentals), same duties.', duplicateOf: orig(), ...o });
  const move = (jobId: number, o: Partial<DuplicateEntry> = {}): DuplicateEntry => ({ jobId, eventId: jobId * 10, dupOf: 99, confidence: 92, at: new Date(2026, 11, 16, 12).toISOString(), ...o });
  const pool = new Map<number, DuplicateEntry>();
  let refuse: string | null = null;
  const gone = (id: number) => { const m = data.duplicates?.find((x) => x.jobId === id); if (m) pool.set(id, m); data = { ...data, duplicates: (data.duplicates ?? []).filter((x) => x.jobId !== id) }; };
  const back = (id: number) => { const m = pool.get(id); if (m) data = { ...data, duplicates: [...(data.duplicates ?? []), m] }; };
  const seed = (dups: [JobSummary, DuplicateEntry][], low: number[] = []) => {
    data = {
      jobs: [done(99, { company: 'Zillow', salaryShort: '$178k-$214k' }), ...dups.map(([j]) => j), ...low.map((i) => done(i))],
      rejected: low.map((i) => entry(i)), duplicates: dups.map(([, d]) => d), noProfile: false, line: 5,
    };
  };
  beforeEach(() => {
    pool.clear(); refuse = null;
    server.use(
      post('rejected/ok', (b: { items: { jobId: number }[] }) => gone(b.items[0].jobId)),
      post('rejected/ok/undo', (b: { items: { jobId: number }[] }) => back(b.items[0].jobId)),
      post(':id/duplicate-answer', (_b, id) => { gone(id); }),
      http.post('*/api/jobs/:id/duplicate-answer/undo', async ({ request, params }) => {
        calls.push({ url: new URL(request.url).pathname, body: await request.json() });
        if (refuse) return HttpResponse.json({ message: refuse }, { status: 400 });
        back(Number(params.id));
        return HttpResponse.json({});
      }),
    );
  });

  it('twelve waiting copies never hide the low scores: each group pages on its own', async () => {
    seed(Array.from({ length: 12 }, (_, i) => [dupJob(i + 1), move(i + 1)] as [JobSummary, DuplicateEntry]), [50, 51]);
    await live();
    expect(screen.queryByText(copy.rejected.lowEmpty(5))).toBeNull();
    expect(companies().filter((c) => c === 'Co50' || c === 'Co51')).toHaveLength(2);
    expect(companies()).toHaveLength(12);
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.more(2) }));
    await waitFor(() => expect(companies()).toHaveLength(14));
  });

  it('each group has its own "Show N more" inside it, sized by its own remainder; one pages without the other, and focus goes to its first new card', async () => {
    seed(Array.from({ length: 12 }, (_, i) => [dupJob(i + 1), move(i + 1)] as [JobSummary, DuplicateEntry]), Array.from({ length: 25 }, (_, i) => 50 + i));
    await live();
    const dupGroup = () => within(screen.getByRole('group', { name: /^Duplicates/ }));
    const lowGroup = () => within(screen.getByRole('group', { name: /^Low score/ }));
    expect([dupGroup().getAllByRole('article').length, lowGroup().getAllByRole('article').length]).toEqual([10, 10]);
    expect(dupGroup().getByRole('button', { name: copy.rejected.more(2) })).toBeTruthy();
    expect(lowGroup().getByRole('button', { name: copy.rejected.more(15) })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Show \d+ more$/ })).toHaveLength(2); // none after both groups
    fireEvent.click(lowGroup().getByRole('button', { name: copy.rejected.more(15) }));
    await waitFor(() => expect(lowGroup().getAllByRole('article')).toHaveLength(25));
    expect(dupGroup().getAllByRole('article')).toHaveLength(10); // the other group did not move
    expect(lowGroup().queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('article')[20])); // 10 copies shown, then the low group's 11th
    fireEvent.click(dupGroup().getByRole('button', { name: copy.rejected.more(2) }));
    await waitFor(() => expect(dupGroup().getAllByRole('article')).toHaveLength(12));
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('article')[10]));
  });

  describe('the groups fold like the Inbox sections', () => {
    const copies = (n: number) => Array.from({ length: n }, (_, i) => [dupJob(i + 1), move(i + 1)] as [JobSummary, DuplicateEntry]);
    const fold = (name: RegExp) => within(screen.getByRole('heading', { name })).getByRole('button');
    beforeEach(() => localStorage.removeItem('jh.inboxFolded'));

    it('Duplicates folds away its cards and Show more, Low score stays open, and it opens again', async () => {
      seed(copies(12), [50, 51]);
      await liveFolds();
      const b = fold(/^Duplicates/);
      expect(screen.getByRole('heading', { name: 'Duplicates (12) AI at least 85% sure' })).toBeTruthy();
      fireEvent.click(b);
      expect(b.getAttribute('aria-expanded')).toBe('false');
      const dup = within(screen.getByRole('group', { name: /^Duplicates/ }));
      expect(dup.queryAllByRole('article')).toHaveLength(0);
      expect(dup.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
      expect(companies()).toEqual(['Co50', 'Co51']);
      expect(fold(/^Low score/).getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByRole('heading', { name: 'Duplicates (12) AI at least 85% sure' })).toBeTruthy();
      fireEvent.click(b);
      expect(b.getAttribute('aria-expanded')).toBe('true');
      expect(dup.getAllByRole('article')).toHaveLength(10);
      expect(dup.getByRole('button', { name: copy.rejected.more(2) })).toBeTruthy();
    });

    it('a folded empty group hides its empty line', async () => {
      seed([], [50]);
      await liveFolds();
      expect(screen.getByText(copy.rejected.dupEmpty(85))).toBeTruthy();
      fireEvent.click(fold(/^Duplicates/));
      expect(screen.queryByText(copy.rejected.dupEmpty(85))).toBeNull();
    });

    it('Show more in Low score, with Duplicates folded, focuses the first newly shown Low score card', async () => {
      seed(copies(12), Array.from({ length: 25 }, (_, i) => 50 + i));
      await liveFolds();
      fireEvent.click(fold(/^Duplicates/));
      fireEvent.click(screen.getByRole('button', { name: copy.rejected.more(15) }));
      await waitFor(() => expect(companies()).toHaveLength(25));
      await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole('article')[10]));
      expect(document.activeElement!.closest('[data-group]')!.getAttribute('data-group')).toBe('inbox-rejected-low');
    });

    it('OK on the last copy with Low score folded sends focus to the heading, not into the folded group', async () => {
      seed(copies(1), [50, 51]);
      await liveFolds();
      fireEvent.click(fold(/^Low score/));
      btn('Co1', copy.copies.same).focus();
      fireEvent.click(btn('Co1', copy.copies.same));
      await waitFor(() => expect(companies()).toEqual([]));
      await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-rejected')));
    });

    it('OK on the last copy with Low score folded focuses the previous copy, not a hidden card', async () => {
      seed(copies(3), [50]);
      await liveFolds();
      fireEvent.click(fold(/^Low score/));
      btn('Co3', copy.copies.same).focus();
      fireEvent.click(btn('Co3', copy.copies.same));
      await waitFor(() => expect(companies()).toEqual(['Co1', 'Co2']));
      await waitFor(() => expect(document.activeElement).toBe(btn('Co2', copy.copies.same)));
    });
  });

  it('shows the Duplicates and Low score groups with their counts and notes, copies first', async () => {
    seed([[dupJob(1), move(1)], [dupJob(2), move(2, { confidence: 88 })]], [5]);
    await live();
    expect(screen.getByRole('heading', { name: 'Duplicates (2) AI at least 85% sure' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Low score (1) below your line of 5' })).toBeTruthy();
    expect(screen.getByText('3 moved to Done')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Duplicates (2)' })).getAllByRole('article')).toHaveLength(2);
    expect(within(screen.getByRole('group', { name: /^Low score/ })).getAllByRole('article')).toHaveLength(1);
  });

  it('a copy card: the tile, the reason line naming the other job and its state, Same and Different, then Compare posts', async () => {
    seed([[dupJob(1), move(1)]]);
    await live();
    const a = card('Co1');
    expect(within(a).getByTestId('score').getAttribute('aria-label')).toBe('92% same');
    expect(within(a).getByTestId('score').textContent).toBe('92%same');
    for (const k of ['row-span-2', 'max-[700px]:row-span-1']) expect(within(a).getByTestId('score').classList.contains(k)).toBe(true); // the tile runs both rows
    expect(within(a).getByText('Moved to Done Dec 16')).toBeTruthy();
    const why = a.querySelector('[data-reason]') as HTMLElement;
    expect(why.textContent).toBe('Same job as Zillow - Senior Software Development Engineer (you applied Dec 4), 92% sure');
    expect(within(a).getAllByRole('button').map((b) => b.textContent)).toEqual(['Zillow - Senior Software Development Engineer', 'Same', 'Different', 'Compare posts']); // the first is the other job's link
    expect(within(a).queryByRole('button', { name: copy.rejected.change })).toBeNull();
    expect(within(a).queryByRole('button', { name: /apply anyway/i })).toBeNull();
  });

  it('a copy with the same title says "Same title and same job as"', async () => {
    seed([[dupJob(1, { title: 'Senior Software Development Engineer' }), move(1)]]);
    await live();
    expect((card('Co1').querySelector('[data-reason]') as HTMLElement).textContent).toMatch(/^Same title and same job as Zillow/);
  });

  it('Compare posts opens a two-column table, marks the rows that differ, gives the AI reason; Hide comparison closes it', async () => {
    seed([[dupJob(1, { company: 'Zillow' }), move(1)]]);
    await live();
    const a = screen.getByRole('article');
    const open = within(a).getByRole('button', { name: 'Compare posts' });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(open);
    expect(within(a).getByText('Compare the two posts')).toBeTruthy();
    expect(within(a).getAllByText('Company - same')).toHaveLength(2); // Zillow on both sides
    expect(within(a).getAllByText('Pay - same')).toHaveLength(2);
    expect(within(a).getAllByText('Title')).toHaveLength(2); // differs: no "- same"
    expect(within(a).getByText('LinkedIn')).toBeTruthy();
    expect(within(a).getByText('Greenhouse')).toBeTruthy();
    expect(within(a).getByText('New, moved to Done by the AI')).toBeTruthy();
    expect(within(a).getByText('Applied Dec 4')).toBeTruthy();
    expect(a.querySelectorAll('.grid-cols-2 .bg-mid-soft').length).toBe(6); // Title, Board, Status on both sides
    expect(within(a).getByText("The AI's reason, 92% sure:").parentElement?.textContent).toBe("The AI's reason, 92% sure: Same team (Rentals), same duties.");
    fireEvent.click(within(a).getByRole('button', { name: 'Hide comparison' }));
    expect(within(a).queryByText('Compare the two posts')).toBeNull();
  });

  it('Same on a copy sends same:true for that move; its Undo sends today\'s body, with no same', async () => {
    seed([[dupJob(1), move(1)], [dupJob(2), move(2)]]);
    await live();
    fireEvent.click(btn('Co1', copy.copies.same));
    const undo = await undoIn(copy.rejected.okToast('Co1'));
    expect(calls).toEqual([{ url: '/api/jobs/rejected/ok', body: { items: [{ jobId: 1, eventId: 10, same: true }] } }]);
    await waitFor(() => expect(companies()).toEqual(['Co2']));
    fireEvent.click(undo);
    await waitFor(() => expect(companies()).toHaveLength(2));
    expect(calls[1]).toEqual({ url: '/api/jobs/rejected/ok/undo', body: { items: [{ jobId: 1, eventId: 10 }] } });
  });

  it('OK all sends every copy and low-score job with no same (not counted), and says they stay in Done', async () => {
    seed([[dupJob(1), move(1)], [dupJob(2), move(2)]], [5]);
    await live();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(3) }));
    await screen.findByText(copy.rejected.okAllToast(3));
    expect(calls[0].body).toEqual({ items: [{ jobId: 1, eventId: 10 }, { jobId: 2, eventId: 20 }, { jobId: 5, eventId: 50 }] });
  });

  it('Different answers same:false for the move, the card leaves, Undo names that move and brings it back', async () => {
    seed([[dupJob(1), move(1)], [dupJob(2), move(2)]]);
    await live();
    fireEvent.click(btn('Co1', 'Different'));
    const undo = await undoIn(copy.rejected.backToast('Co1'));
    expect(calls).toEqual([{ url: '/api/jobs/1/duplicate-answer', body: { same: false, eventId: 10 } }]);
    await waitFor(() => expect(companies()).toEqual(['Co2']));
    fireEvent.click(undo);
    await waitFor(() => expect(companies()).toHaveLength(2));
    expect(calls[1]).toEqual({ url: '/api/jobs/1/duplicate-answer/undo', body: { eventId: 10 } });
  });

  it('a refused Undo shows the server\'s message and the card stays gone; the other copy is untouched', async () => {
    seed([[dupJob(1), move(1)], [dupJob(2), move(2)]]);
    await live();
    fireEvent.click(btn('Co1', 'Different'));
    const undo = await undoIn(copy.rejected.backToast('Co1'));
    refuse = copy.rejected.undoRefused;
    fireEvent.click(undo);
    expect(await screen.findByText("Can't undo: this job has moved on")).toBeTruthy();
    expect(companies()).toEqual(['Co2']);
  });

  it('a failed answer keeps the card and toasts the server message once', async () => {
    seed([[dupJob(1), move(1)]]);
    await live();
    server.use(http.post('*/api/jobs/:id/duplicate-answer', () => HttpResponse.json({ message: 'That copy was already answered.' }, { status: 400 })));
    fireEvent.click(btn('Co1', 'Different'));
    expect(await screen.findByText('That copy was already answered.')).toBeTruthy();
    expect(companies()).toEqual(['Co1']);
  });

  it('a listed move whose job names no original, or whose job is not in the list, shows no card and is not in OK all', async () => {
    seed([[dupJob(1), move(1)], [dupJob(2, { duplicateOf: null }), move(2)]], [5]);
    data = { ...data, duplicates: [...data.duplicates!, move(3)] }; // job 3 is not in `jobs`
    await live();
    expect(companies()).toEqual(['Co1', 'Co5']);
    expect(screen.getByRole('heading', { name: 'Duplicates (1) AI at least 85% sure' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls[0].body).toEqual({ items: [{ jobId: 1, eventId: 10 }, { jobId: 5, eventId: 50 }] }));
  });

  it('an older API sends no duplicates: the Low score cards show, and the Duplicates group says none', async () => {
    setData(2);
    await live();
    expect(screen.getByRole('heading', { name: 'Duplicates (0) AI at least 85% sure' })).toBeTruthy();
    expect(screen.getByText(copy.rejected.dupEmpty(85))).toBeTruthy();
    expect(companies()).toEqual(['Co1', 'Co2']);
  });

  it('the switch off reads "off" and its own empty line', () => {
    renderWithClient(<RejectedSection entries={[]} jobs={[]} line={5} dup={{ enabled: false, min: 85 }} onOpen={noop} />);
    expect(screen.getByRole('heading', { name: 'Duplicates (0) off' })).toBeTruthy();
    expect(screen.getByText(copy.rejected.dupOff)).toBeTruthy();
  });

  it('hostile names (space, newline, $, |, [, *, leading -) are text in the card, the reason line and the table', async () => {
    const bad = '-A $1 | [x] *y*\nz <i>q</i>';
    seed([[dupJob(1, { company: bad, title: bad, duplicateOf: orig({ company: bad, title: bad }) }), move(1)]]);
    await live();
    const a = screen.getByRole('article');
    expect(a.querySelector('i')).toBeNull();
    expect((a.querySelector('[data-reason]') as HTMLElement).textContent).toContain(`Same title and same job as ${bad} - ${bad}`);
    fireEvent.click(within(a).getByRole('button', { name: 'Compare posts' }));
    expect(a.querySelector('i:not([aria-hidden])')).toBeNull();
    expect(within(a).getAllByText((_, n) => n?.textContent === bad && n.tagName === 'DIV').length).toBeGreaterThan(0);
  });
});
