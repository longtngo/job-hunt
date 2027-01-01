import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { addDays, copy, DAY, daysSince, localDay, type ClosedEntry, type ClosedReason, type FoldedLink, type JobsData, type LookView, type JobSummary, type RejectedEntry } from '@jh/shared';
import { MessageBar } from '@/features/shell/MessageBar';
import { useJobs, usePatchJob } from '@/api/hooks';
import { CompanyHistory } from '@/features/detail/CompanyHistory';
import { companyNotes } from '@/lib/company';
import { inboxLists, type ListId } from '@/lib/lists';
import { server } from '../../test/setup';
import { detail, job, POSTED_BY, posterStates, renderWithClient, testQueryClient } from '../../test/fixtures';
import { Inbox } from './Inbox';
import { sayWhenRead } from './read-watch';
import { inboxGroups } from './groups';

// Counts the rows that draw (each draws its chat button once).
const drawn = vi.hoisted(() => ({ n: 0 }));
vi.mock('@/features/chat/ChatButton', async (load) => {
  const m = await load<typeof import('@/features/chat/ChatButton')>();
  return { ChatButton: (p: Parameters<typeof m.ChatButton>[0]) => { drawn.n++; return m.ChatButton(p); } };
});

const today = localDay();
/** Longer than the gap that makes two presses one. */
const gap = () => act(() => new Promise<void>((r) => setTimeout(r, 360)));
const ago = (days: number) => new Date(Date.now() - days * DAY - 60_000).toISOString();
const noop = () => undefined;
const entry = (jobId: number, o: Partial<RejectedEntry> = {}): RejectedEntry => ({ jobId, eventId: jobId * 10, score: 3, below: 5, refresh: false, at: ago(1), ...o });
const filtered = (id: number, o: Partial<JobSummary> = {}) => job(id, { status: 'done', outcome: 'Abandoned', score: 3, ...o });
const failed = (id: number, o: Partial<JobSummary> = {}) => job(id, { status: 'initialized', score: null, title: null, company: null, error: { run: 'read', kind: 'unknown', message: `No posting at ${id}.` }, ...o });
const reading = (id: number, o: Partial<JobSummary> = {}) => job(id, { status: 'initialized', score: null, title: null, company: null, progress: { step: 3, label: 'Researching the company' }, ...o });

/** Two or more jobs in every place. */
const EVERY = (): JobsData => ({
  noProfile: false, line: 5,
  jobs: [
    job(1, { score: 6 }), job(2, { score: 9 }),
    job(3, { status: 'initialized', score: null, matchConfidence: 61, duplicateOf: { id: 1, company: 'Co1', companySource: 'post', via: [], url: 'https://x.test/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } }),
    job(4, { status: 'applied', followUpOn: addDays(today, -2) }), job(5, { status: 'screening', followUpOn: addDays(today, -9), followUpReason: 'Ask about the next round' }),
    job(6, { score: 8, followUpOn: today }), // undecided and due: in To decide and in Follow up
    job(7, { status: 'applied', followUpOn: addDays(today, 3) }), job(8, { status: 'interviewing' }),
    job(9, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: null }), job(10, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: new Date(Date.now() + 9 * DAY).toISOString(), followUpOn: addDays(today, -1) }),
    filtered(11), filtered(12),
    failed(13), failed(14),
    reading(15), reading(16),
    job(17, { status: 'done', outcome: 'Rejected' }),
  ],
  rejected: [entry(11, { at: ago(5) }), entry(12, { at: ago(1) })],
});

const calls: { method: string; path: string; body: unknown }[] = [];
let data: JobsData;
let fail: RegExp | null = null;
const write = (method: 'post' | 'patch', path: string, apply: (id: number, body: Record<string, unknown>) => unknown = () => ({})) =>
  http[method](`*/api/${path}`, async ({ request, params }) => {
    const url = new URL(request.url).pathname;
    const text = request.headers.get('content-type')?.includes('multipart') ? '' : await request.text();
    const body = text ? JSON.parse(text) : null;
    calls.push({ method: request.method, path: url, body });
    if (fail?.test(url)) return HttpResponse.json({ message: 'It moved on.' }, { status: 409 });
    return HttpResponse.json((apply(Number(params.id), body) ?? {}) as object);
  });
const change = (id: number, o: Partial<JobSummary>) => { data = { ...data, jobs: data.jobs.map((j) => (j.id === id ? { ...j, ...o } : j)) }; };
const before = new Map<number, JobSummary>();
beforeEach(() => {
  calls.length = 0; fail = null; data = EVERY(); before.clear(); localStorage.clear(); toast.dismiss();
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json(data)),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(data.jobs.find((j) => j.id === Number(params.id)) ?? {})),
    write('patch', 'jobs/:id/status', (id, b) => { before.set(id, data.jobs.find((j) => j.id === id)!); change(id, { status: b.status as JobSummary['status'], outcome: (b.outcome ?? null) as JobSummary['outcome'] }); return { eventId: id * 100 }; }),
    write('post', 'jobs/:id/status/undo', (id) => change(id, before.get(id)!)),
    write('patch', 'jobs/:id', (id, b) => change(id, b as Partial<JobSummary>)),
    write('patch', 'jobs/:id/status/note'),
    write('post', 'jobs/:id/run'), write('post', 'jobs/:id/source'), write('post', 'jobs/:id/source/file'), write('post', 'jobs/viewed'), write('post', 'jobs/wake-seen'),
    write('post', 'jobs/rejected/ok'), write('post', 'jobs/rejected/ok/undo'),
    write('post', 'jobs/:id/move-back', (id) => ({ eventId: id * 1000 })), write('post', 'jobs/:id/move-back/undo'),
    write('post', 'jobs/:id/duplicate-answer'), write('post', 'jobs/:id/duplicate-answer/undo'),
    write('post', 'post-check/seen', (_id, b) => { data = { ...data, closed: data.closed?.map((c) => (c.at <= (b.upTo as string) ? { ...c, unseen: false } : c)) }; return {}; }),
    write('post', 'apply', () => ({ queued: [{ jobId: 2, runId: 7 }], skipped: [{ id: 6, why: 'open' }] })),
  );
});

type P = Partial<React.ComponentProps<typeof Inbox>>;
/** The Inbox fed from the live list, as app.tsx does, inside the active tab panel the focus helpers look in. */
function Live({ start = 'decide', ...p }: P & { start?: ListId }) {
  const q = useJobs();
  const [list, setList] = useState<ListId>(start);
  if (!q.data) return null;
  const jobs = q.data.jobs.filter((j) => !j.archived);
  return <Inbox jobs={jobs} all={q.data.jobs} list={list} onList={setList} rejected={q.data.rejected} duplicates={q.data.duplicates} closed={q.data.closed} folded={q.data.folded} linkedinUnchecked={q.data.linkedinUnchecked} line={q.data.line} noProfile={q.data.noProfile} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} {...p} />;
}
const live = async (p: P & { start?: ListId } = {}, qc = testQueryClient()) => {
  const r = render(<QueryClientProvider client={qc}><div role="tabpanel" data-state="active"><Live {...p} /></div><MessageBar /></QueryClientProvider>);
  await waitFor(() => expect(r.container.querySelector('[role="tabpanel"] button')).toBeTruthy());
  return { ...r, qc };
};
const view = (jobs: JobSummary[], p: P = {}) =>
  renderWithClient(<Inbox jobs={jobs} list="decide" onList={noop} rejected={[]} line={5} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} {...p} />);
// Read from the page: an open box hides the rest from the role queries.
const ids = () => [...document.querySelectorAll<HTMLElement>('article')].map((a) => Number(a.dataset.jobId));
const row = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!;
// The wide spaces between a line's facts read as one bar here.
const line = (id: number) => row(id).querySelector('[data-line]')!.textContent!.replace(/\u2002\u00a0/g, ' | ');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));

// First in the file: an earlier test's Undo goes on looking for its row for a while, and would take the focus these assert.
describe('folded links in Filtered', () => {
  const into = { id: 1, company: 'Co1', companySource: 'post' as const, via: [], url: 'https://x.test/1', status: 'done' as const, archived: false, title: 'Engineer', history: [{ kind: 'done' as const, outcome: 'Abandoned' as const, ended: 'passed' as const, at: '2026-12-04T12:00:00.000Z' }] };
  const link = (id: number, o: Partial<FoldedLink> = {}): FoldedLink => ({ jobId: id, eventId: id * 10, at: ago(1), by: 'app', confidence: 95, waiting: true, mine: true, title: `Role ${id}`, company: `Co${id}`, url: `https://www.linkedin.com/jobs/view/${id}`, into, ...o });
  const head = () => screen.getByRole('button', { name: /^Links added to/ });
  const heads = () => [...document.querySelectorAll('[data-group-head] h3 button')].map((b) => `${b.textContent}${b.getAttribute('aria-expanded') === 'true' ? '' : ' (shut)'}`);
  const arrow = (id: number) => row(id).querySelector<HTMLElement>('button')!;
  const bin = (n: number) => button(n === 1 ? 'Clear it: it stays on its job' : `Clear all ${n}: they stay on their jobs`);
  const posts = () => calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body]);
  /** An unfold takes the link from the list, as the server does, and its Undo puts it back. */
  const gone = new Map<number, FoldedLink>();
  const without = (ids: number[]) => { for (const l of data.folded!) if (ids.includes(l.jobId)) gone.set(l.jobId, l); data = { ...data, folded: data.folded!.filter((l) => !ids.includes(l.jobId)) }; };
  const back = (ids: number[]) => { data = { ...data, folded: [...data.folded!, ...ids.map((id) => gone.get(id)!)].sort((a, b) => a.jobId - b.jobId) }; };
  /** The bin's answer leaves the link in the list, no longer waiting, as the server does. */
  const wait = (ids: number[], waiting: boolean) => { data = { ...data, folded: data.folded!.map((l) => (ids.includes(l.jobId) ? { ...l, waiting } : l)) }; };
  beforeEach(() => {
    document.dispatchEvent(new Event('input')); // an earlier test's Undo follows its row for a second: a move of the person's ends it
    data = { noProfile: false, line: 5, jobs: [filtered(11)], rejected: [entry(11)], folded: [link(101), link(102), link(103), link(104, { waiting: false })] };
    server.use(
      write('post', 'jobs/:id/unfold', (id) => { without([id]); return { eventId: id * 100 }; }),
      write('post', 'jobs/:id/unfold/undo', (id) => back([id])),
      http.post('*/api/jobs/rejected/ok', async ({ request }) => { const body = (await request.json()) as { items: { jobId: number }[] }; calls.push({ method: 'POST', path: '/api/jobs/rejected/ok', body }); wait(body.items.map((i) => i.jobId), false); return HttpResponse.json({}); }),
      http.post('*/api/jobs/rejected/ok/undo', async ({ request }) => { const body = (await request.json()) as { items: { jobId: number }[] }; calls.push({ method: 'POST', path: '/api/jobs/rejected/ok/undo', body }); wait(body.items.map((i) => i.jobId), true); return HttpResponse.json({}); }),
    );
  });

  // First: the Undo's focus is asserted, and no earlier test's Undo may still be after it.
  it('the bin clears the waiting ones; focus goes to its Undo, which opens the group again', async () => {
    await live({ start: 'filtered' });
    bin(3).focus();
    fireEvent.click(bin(3));
    expect(await screen.findByText('Cleared. The 3 links stay on their jobs.', { selector: ':not([data-announcer] *)' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-undo')).toBe(true));
    const items = [101, 102, 103].map((id) => ({ jobId: id, eventId: id * 10 }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Links added to/ })).toBeNull());
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(document.activeElement).toBe(row(101)));
    expect(posts()).toEqual([['/api/jobs/rejected/ok', { items }], ['/api/jobs/rejected/ok/undo', { items }]]);
  });

  it('are the first group, shut, in no count; a row says whose it is and opens; only waiting ones are listed', async () => {
    const onOpen = vi.fn();
    await live({ start: 'filtered', onOpen });
    // One kind of job under them has its header too.
    expect(heads()).toEqual(['Links added to jobs you have 3 (shut)', 'Below 5 1']);
    expect(ids()).toEqual([11]);
    expect(button(/^Filtered/).textContent).toBe('Filtered 1');
    fireEvent.click(head());
    expect(ids()).toEqual([101, 102, 103, 11]);
    expect(row(101).textContent).toBe('Co101Role 101LinkedIn link, 95% sure. Job you passed Dec 4');
    expect(within(row(101)).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Different job: Co101, Role 101']);
    fireEvent.click(row(101));
    expect(onOpen).toHaveBeenCalledWith(101);
  });

  it('alone they keep their header, with no words of an empty list; with none waiting there is no group', () => {
    const { unmount } = view([], { list: 'filtered', folded: [link(101)] });
    expect(heads()).toEqual(['Links added to a job you have 1 (shut)']);
    expect(screen.queryByText('Nothing filtered out')).toBeNull();
    unmount();
    view([], { list: 'filtered', folded: [link(104, { waiting: false })] });
    expect(heads()).toEqual([]);
    expect(screen.getByText('Nothing filtered out')).toBeTruthy();
  });

  it('the open link\'s group is open', () => {
    view([], { list: 'filtered', folded: [link(101)], selectedId: 101 });
    expect(row(101).getAttribute('aria-current')).toBe('true');
  });

  it('Different job, several in a row: focus to the next arrow, then the header, then the Undo; each Undo takes back the newest', async () => {
    await live({ start: 'filtered' });
    fireEvent.click(head());
    const different = async (id: number) => { arrow(id).focus(); fireEvent.click(arrow(id)); await waitFor(() => expect(row(id)).toBeNull()); };
    await different(101);
    await waitFor(() => expect(document.activeElement).toBe(arrow(102)));
    expect(await screen.findByText('Role 101, Co101 is its own job now. It goes to To decide once scored.', { selector: ':not([data-announcer] *)' })).toBeTruthy();
    await different(103);
    await waitFor(() => expect(document.activeElement).toBe(head()));
    await different(102);
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-undo')).toBe(true));
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(row(102)).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(row(102)));
    fireEvent.click(await screen.findByRole('button', { name: /^Undo/ }));
    await waitFor(() => expect(row(103)).toBeTruthy());
    expect(posts()).toEqual([['/api/jobs/101/unfold', null], ['/api/jobs/103/unfold', null], ['/api/jobs/102/unfold', null],
      ['/api/jobs/102/unfold/undo', { eventId: 10200 }], ['/api/jobs/103/unfold/undo', { eventId: 10300 }]]);
  });

  it('the bin, refused because one link was answered elsewhere, sends the links left', async () => {
    server.use(http.post('*/api/jobs/rejected/ok', () => { wait([101], false); return HttpResponse.json({ message: 'That job is no longer in Filtered.' }, { status: 409 }); }, { once: true }));
    await live({ start: 'filtered' });
    fireEvent.click(bin(3));
    await screen.findByText('Cleared. The 2 links stay on their jobs.', { selector: ':not([data-announcer] *)' });
    expect(posts()).toEqual([['/api/jobs/rejected/ok', { items: [{ jobId: 102, eventId: 1020 }, { jobId: 103, eventId: 1030 }] }]]);
  });

  it('while an arrow is out the bin takes no press, and while the bin is out no arrow does', async () => {
    let release = () => undefined as void;
    const held = (path: string) => http.post(path, async ({ request }) => { calls.push({ method: 'POST', path: new URL(request.url).pathname, body: null }); await new Promise<void>((r) => { release = r; }); return HttpResponse.json({ eventId: 1 }); }, { once: true });
    server.use(held('*/api/jobs/:id/unfold'), held('*/api/jobs/rejected/ok'));
    await live({ start: 'filtered' });
    fireEvent.click(head());
    await gap();
    fireEvent.click(arrow(101));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(bin(3).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(bin(3));
    act(() => release());
    await waitFor(() => expect(bin(3).getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(bin(3));
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.click(arrow(102));
    await gap();
    expect(calls.map((c) => c.path)).toEqual(['/api/jobs/101/unfold', '/api/jobs/rejected/ok']);
    act(() => release());
    await screen.findByText(/^Cleared\./, { selector: ':not([data-announcer] *)' }); // said here, not into the next test
  });

  it('two arrows before the first answer: focus goes to the link that followed them, not to a place in the list', async () => {
    const release = new Map<number, () => void>();
    server.use(http.post('*/api/jobs/:id/unfold', async ({ params }) => { const id = Number(params.id); await new Promise<void>((r) => release.set(id, r)); without([id]); return HttpResponse.json({ eventId: 1 }); }));
    data = { ...data, folded: [101, 102, 103, 105].map((id) => link(id)) };
    await live({ start: 'filtered' });
    fireEvent.click(head());
    for (const id of [101, 102]) { arrow(id).focus(); fireEvent.click(arrow(id)); }
    await waitFor(() => expect(release.size).toBe(2));
    for (const id of [101, 102]) { act(() => release.get(id)!()); await waitFor(() => expect(row(id)).toBeNull()); }
    await waitFor(() => expect(document.activeElement).toBe(arrow(103)));
  });

  it('the last drawn link taken out: focus to the arrow of the one drawn in its place', async () => {
    data = { ...data, folded: Array.from({ length: 21 }, (_, i) => link(201 + i)) };
    await live({ start: 'filtered' });
    fireEvent.click(head());
    arrow(220).focus();
    fireEvent.click(arrow(220));
    await waitFor(() => expect(row(220)).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(arrow(221)));
  });

  it.each([
    ['the bin', () => bin(1)],
    ['the last arrow', () => arrow(102)],
  ])('over a failed Undo still showing, %s leaves focus on the list\'s heading, not on that Undo', async (_n, control) => {
    data = { ...data, folded: [link(101), link(102)] };
    server.use(http.post('*/api/jobs/:id/unfold/undo', () => HttpResponse.json({ message: 'down' }, { status: 503 })));
    await live({ start: 'filtered' });
    fireEvent.click(head());
    fireEvent.click(arrow(101));
    fireEvent.click(await screen.findByRole('button', { name: /^Undo/ }));
    await waitFor(() => expect(document.querySelector('[data-message-bar="error"]')).toBeTruthy());
    await gap();
    control().focus();
    fireEvent.click(control());
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Links added to/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('inbox-list')));
  });

  it('after a link has gone, a finger\'s press on the next arrow or the bin is not taken at once', async () => {
    await live({ start: 'filtered' });
    fireEvent.click(head());
    await gap();
    fireEvent.click(arrow(101), { detail: 1 });
    await waitFor(() => expect(row(101)).toBeNull());
    fireEvent.click(arrow(102), { detail: 1 });
    fireEvent.click(bin(2), { detail: 1 });
    await gap();
    expect(posts()).toEqual([['/api/jobs/101/unfold', null]]);
    await act(() => new Promise<void>((r) => setTimeout(r, 500))); // a row gone holds presses for 800 ms
    fireEvent.click(arrow(102), { detail: 1 });
    await waitFor(() => expect(row(102)).toBeNull());
  });

  it('a link read again and folded is said to be in Filtered; one you added yourself is left to the app\'s own message', async () => {
    const qc = testQueryClient();
    qc.setQueryData(['jobs'], { ...data, folded: [link(102, { mine: true }), link(101, { mine: false }), link(104, { mine: false, waiting: false })] });
    render(<MessageBar />);
    act(() => sayWhenRead(qc, 102, 'x.test/102', noop));
    act(() => sayWhenRead(qc, 104, 'x.test/104', noop)); // cleared: not in Filtered
    expect(screen.queryByText(/is in Filtered/)).toBeNull();
    act(() => sayWhenRead(qc, 101, 'x.test/101', noop));
    expect(await screen.findByText('Co101 is in Filtered.', { selector: ':not([data-announcer] *)' })).toBeTruthy();
  });

  it('over jobs of two kinds and no closed post, the list is stepped through in its groups\' order', () => {
    const jobs = [filtered(1), filtered(2)];
    const ctx = { today, rejected: [entry(1, { at: ago(1) })], duplicates: [{ jobId: 2, eventId: 20, at: ago(5) }] };
    expect(inboxLists(jobs, { ...ctx, links: [{ jobId: 9 }] }).filtered.map((j) => j.id)).toEqual([2, 1]);
  });
});

describe('the four lists', () => {
  it('each holds exactly its jobs, in its order, with the count on its button', async () => {
    await live();
    const buttons = () => within(screen.getByRole('group', { name: 'Show' })).getAllByRole('button').map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
    expect(buttons()).toEqual(['To decide 6*', 'Follow up 3', 'Snoozed 2', 'Filtered 2']);
    expect(ids()).toEqual([3, 2, 6, 1]); // a possible copy first of all, then best fit; 15 and 16 are folded
    press('Reading 2 new jobs');
    expect(ids()).toEqual([15, 16, 3, 2, 6, 1]);
    press('Follow up 3');
    expect(ids()).toEqual([5, 4, 6]); // the most overdue first; 10 is snoozed
    press('Snoozed 2');
    expect(ids()).toEqual([10, 9]); // soonest back first, no wake date last
    press('Filtered 2');
    expect(ids()).toEqual([12, 11]); // newest first
    expect(buttons()).toEqual(['To decide 6', 'Follow up 3', 'Snoozed 2', 'Filtered 2*']);
    press('To decide 6');
    press('2 links could not be read');
    expect(ids()).toEqual([13, 14]);
  });

  it('each button has its count in a bubble of its own tone', async () => {
    await live();
    const bubble = (name: string) => button(name).querySelector<HTMLElement>('[data-slot="count-bubble"]')!;
    for (const [name, tone] of [['To decide 6', 'bg-primary'], ['Follow up 3', 'bg-mid'], ['Snoozed 2', 'bg-muted'], ['Filtered 2', 'bg-muted']]) {
      expect(bubble(name).classList).toContain(tone);
    }
  });

  it('a count of 0 draws no bubble', () => {
    view([job(1)]);
    const group = screen.getByRole('group', { name: 'Show' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['To decide 1', 'Follow up', 'Snoozed', 'Filtered']);
    expect(group.querySelectorAll('[data-slot="count-bubble"]')).toHaveLength(1);
  });

  it('a count above 99 reads "99+" and is spoken in full', () => {
    view(Array.from({ length: 100 }, (_, i) => job(i + 1, { status: 'applied', followUpOn: today })));
    expect(within(button('Follow up 100')).getByText('99+').getAttribute('aria-hidden')).toBe('true');
  });

  it('the same function counts for the top bar: no job is in two lists but a due undecided one', () => {
    const l = inboxLists(data.jobs, { today, rejected: data.rejected });
    expect(Object.values(l).flat().map((j) => j.id).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 6, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('the third line says the one thing about each job', async () => {
    await live();
    expect(line(3)).toBe('Maybe a job you already have');
    expect(within(row(3)).getByTestId('score').textContent).toBe('61% sure it is a job you have');
    press('Follow up 3');
    expect(line(5)).toBe('9 days overdue: Ask about the next round');
    expect(line(4)).toBe(`2 days overdue, applied ${daysSince('2026-11-01')} days ago`);
    expect(line(6)).toBe('Due today, not decided');
    press('Snoozed 2');
    expect(line(9)).toBe('Snoozed until you bring it back');
    expect(line(10)).toMatch(/^1 day overdue\. Back in Applied \w{3} \d+$/); // its due follow-up shows on the Snoozed row
    press('Filtered 2');
    expect(line(11)).toBe('Below your score line of 5');
    expect(row(11).querySelector('[data-line]')!.getAttribute('title')).toMatch(/^Fit 3\.0 is below your line of 5\. Filtered \w{3} \d/);
  });

  it('a filtered job names the rule, the dealbreaker or the copy that put it there', async () => {
    data = { ...data, jobs: [filtered(1), filtered(2), filtered(3, { duplicateOf: { id: 9, company: 'Acme', companySource: 'post', via: [], url: 'https://x.test/9', status: 'ingested', archived: false, title: 'Engineer', history: [] }, matchConfidence: 94 })],
      rejected: [entry(1, { rule: { id: 7, text: 'no C# roles', why: null, support: 3, movedBack: 1, min: 2, deleted: false } }), entry(2, { dealbreaker: 'no onsite' })], duplicates: [{ jobId: 3, eventId: 30, dupOf: 9, confidence: 94, at: ago(1), looks: 1 }] };
    await live({ start: 'filtered' });
    expect([1, 2, 3].map(line)).toEqual(['Rule: no C# roles', 'Your dealbreaker: no onsite', 'Looks like a job you already have']);
    expect(row(1).querySelector('[data-line]')!.getAttribute('title')).toContain('Score capped at 2. Backed by 3 comments. Moved back 1 of 2.');
    expect(row(3).querySelector('[data-line]')!.getAttribute('title')).toContain('Same title and same job as Acme - Engineer, 94% sure.');
    expect(screen.getByText('1 copy, 2 below your line of 5')).toBeTruthy();
    expect(within(row(3)).getByTestId('score').textContent).toContain('94%');
  });

  it('a row: company, title, pay and place; age only from 3 days; a follow-up date with a bell; New pale blue with its label', () => {
    view([
      job(1, { isNew: true, statusChangedAt: ago(2) }),
      job(2, { statusChangedAt: ago(3), salaryShort: null, location: null, workMode: null }),
      job(3, { statusChangedAt: ago(30), followUpOn: addDays(today, 5) }),
    ]);
    expect(line(1)).toBe('$100k | Remote, Berlin');
    expect(row(1).textContent).not.toMatch(/\dd|days ago/);
    expect(row(1).className).toContain('bg-new-soft');
    expect(within(row(1)).getByText('New')).toBeTruthy();
    expect(row(2).className).not.toContain('bg-new-soft');
    expect(row(2).textContent).toContain('3d, added 3 days ago');
    expect(line(2)).toBe('Pay not listed | Location not listed');
    expect(within(row(3)).getByTitle(/^Follow up /).textContent).toMatch(/^Follow up \w{3} \d+$/);
    expect(row(3).textContent).not.toContain('30d');
  });

  it.each([
    ['a running step', { progress: { step: 4, label: 'Scoring fit' } }, 'Scoring fit, step 4 of 4'],
    ['a hand job counts the steps that run', { byHand: true, status: 'initialized', score: null, progress: { step: 3, label: 'Scoring', at: 1, of: 3 } }, 'Scoring, step 1 of 3'],
    ['a waiting run', { progress: { step: 1, label: 'Reading', waiting: 'Waiting for the first one' } }, 'Waiting for the first one'],
    ['a failed score run', { error: { run: 'score', kind: 'unknown', message: 'boom' } }, 'Scoring failed'],
    ['a failed re-read', { error: { run: 'read', kind: 'unknown', message: 'boom' } }, "Couldn't read the post"],
    ['research that failed on a new job', { status: 'initialized', score: null, error: { run: 'research', kind: 'unknown', message: 'boom' } }, 'Research failed'],
    ['an unscored hand job', { byHand: true, score: null }, 'Not scored | $100k | Remote, Berlin'],
    ['an interview ahead', { nextRound: { n: 1, kind: 'Technical', scheduledAt: '2026-12-24T12:00:00.000Z' } }, 'Interview Dec 24 | $100k | Remote, Berlin'],
  ] as const)('third line: %s', (_n, o, text) => {
    view([job(1, o as Partial<JobSummary>)]);
    expect(line(1)).toBe(text);
  });

  it('no profile: a job with no score says so', () => {
    view([job(1, { score: null })], { noProfile: true });
    expect(line(1)).toContain('No score yet: set up your profile');
    expect(screen.getByTestId('score').textContent).toContain('-');
  });

  it.each([
    ['stale', { stale: true }, 'Old score'], ['a dealbreaker', { dealbreakerHit: true }, 'Dealbreaker'], ['skipped research', { researchSkipped: { reason: 'Sales role.' } }, 'Not researched'],
    ['all your scores', { scoreYours: true, ratedByYou: 6 }, 'Your score'], ['some of your scores', { ratedByYou: 3 }, copy.yours.ratedOf5(3)], ['back from snooze', { wokeAt: ago(1) }, 'Woke'],
  ] as const)('one mark: %s', (_n, o, text) => {
    view([job(1, o as Partial<JobSummary>)]);
    expect(screen.getByText(new RegExp(`^${text}`))).toBeTruthy();
    expect(screen.queryByText('New')).toBeNull();
  });

  it.each(posterStates)('a poster shown as the company reads "posted by" its chain, %s', (_n, o) => {
    view([job(1, o)]);
    expect(within(row(1)).getByText(POSTED_BY)).toBeTruthy();
  });

  it('a row opens its job by click or Enter; its buttons do not; chat opens the chat', () => {
    const onOpen = vi.fn(), onChat = vi.fn();
    view([job(3, { company: 'Acme', hasChat: true })], { onOpen, onChat });
    press('Ask about Acme, has a chat');
    expect(onChat).toHaveBeenCalledWith(3);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(row(3));
    fireEvent.keyDown(row(3), { key: 'Enter' });
    expect(onOpen.mock.calls).toEqual([[3], [3]]);
  });

  it('each row has the same two places: Pass, a bell or an answer first, then chat', async () => {
    await live();
    const names = (id: number) => within(row(id)).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names(1)).toEqual(['Pass on Co1', 'Ask about Co1']);
    expect(names(3)).toEqual(['Ask about Co3']); // a possible copy is answered in the job
    press('Follow up 3');
    expect(names(4)).toEqual(['Follow up with Co4', 'Ask about Co4']);
    press('Snoozed 2');
    expect(names(9)).toEqual(['Ask about Co9']);
    press('Filtered 2');
    expect(names(11)).toEqual(['Move to Inbox: Co11', 'Ask about Co11']);
  });

  it('an empty list says why, and offers the way on', async () => {
    data = { ...data, jobs: [job(4, { status: 'applied', followUpOn: today })], rejected: [] };
    const onBoard = vi.fn(), onAdd = vi.fn();
    await live({ onBoard, onAdd });
    expect(screen.getByText('Every job has a decision')).toBeTruthy();
    press('Add jobs');
    expect(onAdd).toHaveBeenCalled();
    press('See 1 follow-up');
    expect(ids()).toEqual([4]);
    press('Snoozed');
    expect(screen.getByText('Nothing snoozed')).toBeTruthy();
    press('Filtered');
    expect(screen.getByText('Jobs that score below your line of 5 are listed here, so you can check them.')).toBeTruthy();
    press('See jobs to decide');
    expect(screen.getByRole('button', { name: 'To decide' }).getAttribute('aria-pressed')).toBe('true');
    expect(onBoard).not.toHaveBeenCalled();
  });

  it('a job that wakes into no list of the Board keeps the Board groups right', () => {
    expect(inboxGroups([job(2, { status: 'initialized', stopped: true }), job(3, { status: 'initialized' })]).failed.map((j) => j.id)).toEqual([2]);
  });
});

describe('the (i) after a company', () => {
  const at = (id: number, o: Partial<JobSummary> = {}) => job(id, { company: 'Acme', companyKey: 'acme', ...o });
  const tip = (id: number) => within(row(id)).queryByTitle(/other job/)?.getAttribute('title') ?? null;

  it('only when you did something with another job there; one only waiting in the Inbox does not count', () => {
    view([at(1), at(2, { company: 'ACME, Inc.' }), job(3)]);
    expect([tip(1), tip(2), tip(3)]).toEqual([null, null, null]);
  });

  it('counts every other job once, archived too, and says what the History tab says', () => {
    const others = [
      at(4, { status: 'done', outcome: 'Rejected', ended: 'rejected' }),
      at(3, { status: 'applied' }),
      at(2, { archived: true }),
    ];
    const jobs = [at(1), ...others];
    view(jobs.filter((j) => !j.archived), { all: jobs });
    const said = '3 other jobs: 1 rejected, 1 applied, 1 archived';
    expect(tip(1)).toBe(said);
    const history = (j: JobSummary) => ({ id: j.id, company: j.company, companySource: j.companySource, via: [], url: j.url, status: j.status, archived: j.archived, title: 'Engineer', same: false,
      history: j.status === 'done' ? [{ kind: 'done' as const, at: ago(1), ended: j.ended, outcome: j.outcome ?? undefined }] : [] });
    render(<CompanyHistory d={detail(1, { company: 'Acme', companyJobs: others.map(history) })} onOpen={noop} />);
    expect(screen.getByText((t) => t.startsWith(said), { selector: 'p' })).toBeTruthy();
  });

  it('goes by the server\'s company key, not the name: a typed client and an agency hiring for itself count', () => {
    expect([...companyNotes([at(1, { company: 'Acme', companySource: 'poster' }), at(2, { company: 'Acme', companySource: 'poster', status: 'applied' })]).keys()]).toEqual([1]);
    expect([...companyNotes([at(1, { companyKey: undefined }), at(2, { companyKey: undefined, status: 'applied' })])]).toEqual([]);
    expect([...companyNotes([at(1, { companyKey: 'a' }), at(2, { companyKey: 'b', status: 'applied' })])]).toEqual([]);
  });

  it('a job only the app filtered does not raise it, though the count lists it', () => {
    const app = at(2, { status: 'done', outcome: 'Abandoned', appMoved: true });
    expect([...companyNotes([at(1), app])]).toEqual([]);
    expect(companyNotes([at(1), app, at(3, { status: 'applied' })]).get(1)).toMatch(/^2 other jobs: 1 [a-z]+, 1 applied$/);
  });
});

describe('Pass on a row', () => {
  it('passes at once, twice in a row, with no question; Undo puts the job back in its place', async () => {
    await live();
    press('Pass on Co2');
    await waitFor(() => expect(ids()).toEqual([3, 6, 1]));
    await gap();
    press('Pass on Co6');
    await waitFor(() => expect(ids()).toEqual([3, 1]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.map((c) => c.body)).toEqual([{ status: 'done', from: 'ingested', outcome: 'Abandoned' }, { status: 'done', from: 'ingested', outcome: 'Abandoned' }]);
    // Newest first: the message's Undo is the last pass, and what it then offers is the one before.
    await screen.findByText('Passed on Co6.');
    fireEvent.click(button('Undo'));
    await screen.findByText('Co6 is back in To decide.');
    expect(calls.at(-1)).toMatchObject({ path: '/api/jobs/6/status/undo', body: { eventId: 600 } });
    fireEvent.click(button('Undo'));
    await waitFor(() => expect(ids()).toEqual([3, 2, 6, 1]));
    expect(calls.at(-1)).toMatchObject({ path: '/api/jobs/2/status/undo', body: { eventId: 200 } });
  });

  it.each([[360, 3], [200, 2]])('three presses %i ms apart pass %i jobs: a press that is not taken does not put off the next', async (apart, passed) => {
    data = { ...data, jobs: [1, 2, 3, 4].map((n) => job(n, { score: 10 - n })) };
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    await live();
    for (const n of [1, 2, 3]) {
      // The list redraws between the presses, as it does under a finger.
      press(`Pass on Co${[...document.querySelectorAll<HTMLElement>('article')][0].dataset.jobId}`);
      await act(() => new Promise<void>((r) => setTimeout(r, 30)));
      now += apart;
      void n;
    }
    await waitFor(() => expect(calls).toHaveLength(passed));
    clock.mockRestore();
  });

  it('a double click passes one job: its second click lands on the next row', async () => {
    await live();
    press('Pass on Co2');
    press('Pass on Co6');
    await act(() => new Promise<void>((r) => setTimeout(r, 30)));
    expect(calls).toHaveLength(1);
  });

  it('the message holds a box for the reason, and Enter saves it on the job passed', async () => {
    await live();
    press('Pass on Co2');
    const box = await screen.findByRole('textbox', { name: 'Reason' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(box, { target: { value: 'too junior' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findByText('Reason saved.');
    expect(calls.at(-1)).toMatchObject({ path: '/api/jobs/2/status/note', body: { eventId: 200, note: 'too junior' } });
  });

  it('passing the next job saves what was typed for the one before', async () => {
    await live();
    press('Pass on Co2');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Reason' }), { target: { value: 'too far' } });
    await waitFor(() => expect(ids()).toEqual([3, 6, 1]));
    await gap();
    press('Pass on Co6');
    await screen.findByText('Passed on Co6.');
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/note'))).toMatchObject([{ path: '/api/jobs/2/status/note', body: { eventId: 200, note: 'too far' } }]));
    expect((screen.getByRole('textbox', { name: 'Reason' }) as HTMLInputElement).value).toBe('');
  });

  it('a refused pass keeps the job and says why', async () => {
    fail = /status$/;
    await live();
    press('Pass on Co2');
    expect(await screen.findByText("Couldn't move Co2. It moved on.")).toBeTruthy();
    expect(ids()).toEqual([3, 2, 6, 1]);
  });

  it('focus goes to the row now in that place, and to the heading once the list is empty', async () => {
    data = { ...data, jobs: [job(1, { score: 9 }), job(2)], rejected: [] };
    await live();
    const passIt = (n: number) => { button(`Pass on Co${n}`).focus(); press(`Pass on Co${n}`); };
    passIt(1);
    await waitFor(() => expect(document.activeElement).toBe(row(2)));
    await gap();
    passIt(2);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Every job has a decision' })));
  });
});

describe('the bell on a Follow up row', () => {
  const open = async (id: number) => fireEvent.pointerDown(await screen.findByRole('button', { name: `Follow up with Co${id}` }), { button: 0, ctrlKey: false });

  it('moves the day or drops it, and Undo puts back the day and the reason', async () => {
    await live({ start: 'follow' });
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^In 1 week/ }));
    await waitFor(() => expect(ids()).toEqual([4, 6]));
    expect(calls.at(-1)!.body).toEqual({ followUpOn: addDays(today, 7) });
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(ids()).toEqual([5, 4, 6]));
    expect(calls.at(-1)!.body).toEqual({ followUpOn: addDays(today, -9) }); // the reason never changed
    await open(4);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'No follow-up' }));
    await waitFor(() => expect(ids()).toEqual([5, 6]));
  });

  /** The save of a day waits for `answer()`. */
  const hold = (status = 200) => {
    let answer!: () => void;
    const wait = new Promise<void>((r) => { answer = r; });
    server.use(http.patch('*/api/jobs/:id', async ({ params, request }) => {
      const b = (await request.json()) as Partial<JobSummary>;
      await wait;
      if (status === 200) change(Number(params.id), b);
      return HttpResponse.json(status === 200 ? {} : { message: 'It moved on.' }, { status });
    }));
    return () => answer();
  };

  it('the row leaves at the press, before the save is answered, and a refused save brings it back', async () => {
    const refuse = hold(409);
    await live({ start: 'follow' });
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'No follow-up' }));
    await waitFor(() => expect(ids()).toEqual([4, 6]));
    refuse();
    await waitFor(() => expect(ids()).toEqual([5, 4, 6]));
  });

  it('a day that is still due shows at once with its reason, and stays once saved', async () => {
    const answer = hold();
    await live({ start: 'follow' });
    await open(4);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date…' }));
    fireEvent.change(await screen.findByLabelText('Date'), { target: { value: addDays(today, -1) } });
    fireEvent.change(screen.getByLabelText('What to follow up on (optional)'), { target: { value: 'Ask Sam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(line(4)).toMatch(/^1 day overdue: Ask Sam/));
    answer();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(line(4)).toMatch(/^1 day overdue: Ask Sam/);
  });

  it('a new day that is still due keeps the reason it had; another save of a due job (its notes) moves nothing', async () => {
    const answer = hold();
    const { qc } = await live({ start: 'follow' });
    let patch!: ReturnType<typeof usePatchJob>;
    const Side = () => { patch = usePatchJob(); return null; };
    render(<QueryClientProvider client={qc}><Side /></QueryClientProvider>);
    act(() => patch.mutate({ id: 4, notes: 'x' }));
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date…' }));
    fireEvent.change(await screen.findByLabelText('Date'), { target: { value: addDays(today, -1) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(line(5)).toMatch(/^1 day overdue: Ask about the next round/));
    expect(ids()).toContain(4);
    answer();
  });

  it('a row stays gone when its day was saved but the list read after it fails', async () => {
    await live({ start: 'follow' });
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ message: 'x' }, { status: 500 })));
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'No follow-up' }));
    await screen.findByText(/^No follow-up for/);
    await gap();
    expect(ids()).toEqual([4, 6]);
  });

  // The reason emptied and a day picked before that save is answered: Undo compares with what is stored.
  it('Undo works when the reason was emptied just before', async () => {
    const gates: (() => void)[] = [];
    server.use(http.patch('*/api/jobs/:id', async ({ params, request }) => {
      const b = (await request.json()) as Partial<JobSummary>;
      await new Promise<void>((r) => gates.push(r));
      change(Number(params.id), { ...b, ...(b.followUpReason !== undefined && { followUpReason: b.followUpReason || null }) });
      return HttpResponse.json({});
    }));
    await live({ start: 'follow' });
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Change the reason' }));
    fireEvent.change(await screen.findByLabelText('What to follow up on (optional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^In 1 week/ }));
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    await gap();
    gates[1]();
    await screen.findByText(/^Follow up with Co5 on/);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(gates).toHaveLength(3)); // refused, nothing would be sent
    gates[2]();
  });

  // Job 6 is undecided and due: its row is drawn as waiting, though a check may have closed it since the list was read.
  it('on a job still in To decide, the bell, its Undo and the date box say so', async () => {
    await live({ start: 'follow' });
    await open(6);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^In 1 week/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => c.body)).toEqual([{ followUpOn: addDays(today, 7), from: 'ingested' }, { followUpOn: today, from: 'ingested' }]));
    await waitFor(() => expect(ids()).toContain(6));
    await open(6);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date…' }));
    fireEvent.change(await screen.findByLabelText('Date'), { target: { value: addDays(today, 30) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ followUpOn: addDays(today, 30), from: 'ingested' }));
  });

  it('a date and a reason are typed in a box that stays when the row leaves', async () => {
    await live({ start: 'follow' });
    await open(5);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date…' }));
    const date = await screen.findByLabelText('Date');
    fireEvent.change(date, { target: { value: addDays(today, 30) } });
    fireEvent.change(screen.getByLabelText('What to follow up on (optional)'), { target: { value: 'Ask Sam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(ids()).toEqual([4, 6]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.map((c) => c.body)).toEqual([{ followUpOn: addDays(today, 30), followUpReason: 'Ask Sam' }]);
  });
});

describe('a waiting copy in To decide', () => {
  it.each([['post', 'Another post of a job you have'], ['ai', 'Maybe a job you already have']] as const)('matched by %s: the row says "%s" and keeps how sure', async (matchedBy, said) => {
    data = { ...data, jobs: data.jobs.map((j) => (j.id === 3 ? { ...j, stopped: true, matchedBy } : j)) };
    await live();
    expect(line(3)).toBe(said);
    expect(within(row(3)).getByTestId('score').textContent).toContain('61%');
  });
});

describe('the Filtered list', () => {
  const orig = { id: 1, company: 'Valon', companySource: 'post' as const, via: [], url: 'https://x.test/1', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
  const found = new Date(2026, 11, 20, 12).toISOString();
  const copyRows = (o: Partial<JobSummary>) => { data = { ...data, jobs: data.jobs.map((j) => (j.id === 11 || j.id === 12 ? { ...j, duplicateOf: orig, matchConfidence: 82, ...o } : j)), rejected: [], duplicates: [11, 12].map((jobId) => ({ jobId, eventId: jobId * 10, dupOf: 1, confidence: 82, at: ago(1), looks: 1 })) }; };
  const title = (id: number) => row(id).querySelector('[data-line]')!.getAttribute('title');

  it('a known post: link tile with no %, "Another post of a job you have", and when research found it', async () => {
    copyRows({ matchedBy: 'post', knownPostAt: found });
    await live({ start: 'filtered' });
    const tile = within(row(11)).getByTestId('score');
    expect(tile.textContent).toBe('Another post of a job you have');
    expect(tile.querySelector('svg.lucide-link')).toBeTruthy();
    expect(tile.className).toContain('bg-muted');
    expect(line(11)).toBe('Another post of a job you have');
    expect(title(11)).toMatch(/^Research found this post on Dec 20\. Filtered \w{3} \d+\.$/);
  });

  it('a known post with no date says only when it was filtered', async () => {
    copyRows({ matchedBy: 'post' });
    await live({ start: 'filtered' });
    expect(title(11)).toMatch(/^Filtered \w{3} \d+\.$/);
  });

  it('an AI copy keeps its wording (control)', async () => {
    copyRows({ matchedBy: 'ai' });
    await live({ start: 'filtered' });
    expect(within(row(11)).getByTestId('score').textContent).toContain('82%');
    expect(line(11)).toBe('Looks like a job you already have');
    expect(title(11)).toContain('82% sure.');
  });

  it('Move to Inbox sends the move, and its Undo takes it back', async () => {
    await live({ start: 'filtered' });
    expect(button('Move to Inbox: Co11').querySelector('svg.lucide-undo-2')).toBeTruthy();
    press('Move to Inbox: Co11');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/11/move-back', { eventId: 110 }], ['/api/jobs/11/move-back/undo', { eventId: 11000 }]]));
    expect(await screen.findByText(copy.rejected.undoBack('Co11'))).toBeTruthy();
  });

  it('Different job answers the copy, and its Undo names that move', async () => {
    data = { ...data, rejected: [], duplicates: [{ jobId: 11, eventId: 110, dupOf: 1, confidence: 90, at: ago(1), looks: 1 }] };
    await live({ start: 'filtered' });
    expect(button('Different job, move to To decide: Co11').querySelector('svg.lucide-undo-2')).toBeTruthy();
    press('Different job, move to To decide: Co11');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/11/duplicate-answer', { same: false, eventId: 110 }], ['/api/jobs/11/duplicate-answer/undo', { eventId: 110 }]]));
  });

  it('a double press on a row\'s "Different job" answers one job, and leaves "Keep all out" enabled', async () => {
    data = { ...data, jobs: [...data.jobs, filtered(19)], rejected: [], duplicates: [11, 12, 19].map((jobId) => ({ jobId, eventId: jobId * 10, dupOf: 1, confidence: 90, at: ago(1), looks: 1 })) };
    server.use(write('post', 'jobs/:id/duplicate-answer', (id) => { data = { ...data, duplicates: data.duplicates!.filter((d) => d.jobId !== id) }; }));
    await live({ start: 'filtered' });
    fireEvent.click(button('Different job, move to To decide: Co11'), { detail: 1 });
    await waitFor(() => expect(ids()).not.toContain(11));
    await waitFor(() => expect(button('Keep all 2 out').getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(button('Different job, move to To decide: Co12'), { detail: 1 });
    expect(button('Keep all 2 out').getAttribute('aria-disabled')).toBeNull();
    await act(() => new Promise<void>((r) => setTimeout(r, 30)));
    expect(calls.map((c) => c.path)).toEqual(['/api/jobs/11/duplicate-answer']);
  });

  it('a refused answer says the server\'s reason once and keeps the row', async () => {
    fail = /move-back$/;
    await live({ start: 'filtered' });
    press('Move to Inbox: Co11');
    await waitFor(() => expect(screen.getAllByText('It moved on.')).toHaveLength(1));
    expect(ids()).toEqual([12, 11]);
    expect(button('Move to Inbox: Co11')).toBeTruthy();
  });

  it('Keep all out sends every filtered job at once, with one Undo; a second press sends nothing', async () => {
    await live({ start: 'filtered' });
    const all = button('Keep all 2 out');
    fireEvent.click(all);
    fireEvent.click(all);
    const items = [{ jobId: 12, eventId: 120 }, { jobId: 11, eventId: 110 }];
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/rejected/ok', { items }], ['/api/jobs/rejected/ok/undo', { items }]]));
  });

  it('comes in pages of 20, and Keep all out still takes them all', async () => {
    data = { ...data, jobs: Array.from({ length: 45 }, (_, i) => filtered(i + 1)), rejected: Array.from({ length: 45 }, (_, i) => entry(i + 1, { at: ago(i) })) };
    await live({ start: 'filtered' });
    expect(ids()).toHaveLength(20);
    press('Show 20 more');
    expect(ids()).toHaveLength(40);
    press('Show 5 more');
    expect(ids()).toHaveLength(45);
    press('Keep all 45 out');
    await waitFor(() => expect((calls[0].body as { items: unknown[] }).items).toHaveLength(45));
  });
});

describe('guards', () => {
  /** Holds the answers of `path` until `release`. */
  const hold = (path: string, answer: object = {}) => {
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => { release = () => r(); });
    server.use(http.post(`*/api/${path}`, async ({ request }) => { calls.push({ method: request.method, path: new URL(request.url).pathname, body: null }); await gate; return HttpResponse.json(answer); }));
    return () => release();
  };

  it('a row\'s answer is not sent while Keep all out runs', async () => {
    const release = hold('jobs/rejected/ok');
    await live({ start: 'filtered' });
    press('Keep all 2 out');
    press('Move to Inbox: Co11');
    release();
    await screen.findByText(/^Kept 2 jobs out/);
    expect(calls.map((c) => c.path)).toEqual(['/api/jobs/rejected/ok']);
  });

  it('Keep all out is not sent while a row\'s answer runs', async () => {
    const release = hold('jobs/:id/move-back');
    await live({ start: 'filtered' });
    // Both before the list draws again, so the button has not yet gone dim.
    const [move, all] = [button('Move to Inbox: Co11'), button('Keep all 2 out')];
    act(() => { move.click(); all.click(); });
    release();
    await screen.findByText('Co11 is back in To decide.', { exact: false }).catch(() => undefined);
    await act(() => new Promise<void>((r) => setTimeout(r, 30)));
    expect(calls.map((c) => c.path)).toEqual(['/api/jobs/11/move-back']);
  });

  it('the line keeps its place once shown: two passes that empty it do not move the rows up', async () => {
    data = { noProfile: false, line: 5, rejected: [], jobs: [job(1, { isNew: true, score: 9 }), job(2, { isNew: true, score: 8 }), job(3, { score: 7 })] };
    await live({}, testQueryClient());
    const bar = () => screen.getByRole('button', { name: /new as seen/ }).parentElement!;
    const line = bar();
    press('Pass on Co1');
    await waitFor(() => expect(ids()).toEqual([2, 3]));
    await gap();
    press('Pass on Co2');
    await waitFor(() => expect(ids()).toEqual([3]));
    expect(line.isConnected).toBe(true);
  });
});

describe('after the first round', () => {
  const openList = async (qc = testQueryClient()) => { const r = await live({}, qc); press('2 links could not be read'); return r; };
  const poll = (qc: QueryClient) => act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });

  it('a link that leaves and comes back does not take the keyboard', async () => {
    const { qc } = await openList();
    const out = document.body.appendChild(document.createElement('input'));
    press('Paste text or PDF for x.test/13');
    expect(document.activeElement).toBe(screen.getByLabelText('Text of the job post'));
    out.focus();
    change(13, { archived: true });
    await poll(qc);
    await waitFor(() => expect(ids()).toEqual([14]));
    change(13, { archived: false });
    await poll(qc);
    await waitFor(() => expect(ids()).toEqual([13, 14]));
    expect(screen.getByLabelText('Text of the job post')).toBeTruthy();
    expect(document.activeElement).toBe(out);
    out.remove();
  });

  it('Try again says it is reading, then that it was tried, with the reason', async () => {
    server.use(write('post', 'jobs/:id/run', (id) => change(id, { progress: { step: 1, label: 'Reading' }, error: undefined })));
    const { qc } = await openList();
    press('Try again: x.test/13');
    await screen.findByText('Reading it again, step 1 of 4');
    expect(screen.queryByRole('button', { name: 'Try again: x.test/13' })).toBeNull();
    change(13, { progress: undefined, error: { run: 'read', kind: 'unknown', message: 'Still nothing.' } });
    await poll(qc);
    expect(await screen.findByText('Tried again just now. Still nothing.')).toBeTruthy();
    expect(screen.getByText('Could not read x.test/13. Still nothing.')).toBeTruthy();
  });

  it('pasted text says it is being read, and the end is said with Open after the person has left', async () => {
    const onOpen = vi.fn();
    server.use(write('post', 'jobs/:id/source', (id) => change(id, { progress: { step: 1, label: 'Reading' }, error: undefined })));
    const qc = testQueryClient();
    const { unmount } = await live({ onOpen }, qc);
    press('2 links could not be read');
    press('Paste text or PDF for x.test/13');
    fireEvent.change(screen.getByLabelText('Text of the job post'), { target: { value: 'Rust engineer at Acme' } });
    press('Read it');
    expect(await screen.findByText('Reading it now. The job shows up in To decide.')).toBeTruthy();
    unmount();
    render(<MessageBar />);
    change(13, { status: 'ingested', progress: undefined, company: 'Acme' });
    await act(async () => { await qc.fetchQuery({ queryKey: ['jobs'], queryFn: () => Promise.resolve({ ...data }), staleTime: 0 }); });
    expect(await screen.findByText('Acme is in To decide.')).toBeTruthy();
    fireEvent.click(button('Open'));
    expect(onOpen).toHaveBeenCalledWith(13);
  });

  it.each([
    ['filtered at once', { status: 'done', outcome: 'Abandoned' }, true, 'Acme is in Filtered.'],
    ['closed at once', { status: 'done', outcome: 'Abandoned' }, 'closed', 'Acme is in Filtered.'],
    ['a possible copy', { status: 'initialized', stopped: true }, false, 'Acme is in To decide, as a possible copy.'],
    ['still scoring', { status: 'ingested', progress: { step: 4, label: 'Scoring' } }, false, null],
    ['archived while still being read', { status: 'initialized', progress: { step: 1, label: 'Reading' }, archived: true }, false, null],
  ] as const)('the end of a read says where the job is: %s', async (_n, o, filteredOut, said) => {
    const qc = testQueryClient();
    qc.setQueryData(['jobs'], { ...data, jobs: [job(13, { company: 'Acme', status: 'initialized', progress: { step: 1, label: 'Reading' } })] });
    const onEnd = vi.fn();
    render(<MessageBar />);
    act(() => sayWhenRead(qc, 13, 'x.test/13', noop, onEnd));
    act(() => { qc.setQueryData(['jobs'], { ...data, rejected: filteredOut === true ? [entry(13)] : [], closed: filteredOut === 'closed' ? [gone(13, 1)] : undefined, jobs: [job(13, { company: 'Acme', ...o })] }); });
    if (said) expect(await screen.findByText(said)).toBeTruthy();
    else {
      await act(() => new Promise<void>((r) => setTimeout(r, 30)));
      expect(screen.queryByText(/^Acme is in/)).toBeNull();
    }
    expect(onEnd).toHaveBeenCalledTimes(said || 'archived' in o ? 1 : 0);
  });

  it('Archive all leaves focus on the page\'s heading', async () => {
    data = { ...data, jobs: data.jobs.filter((j) => !j.progress) };
    await openList();
    button('Archive all 2').focus();
    press('Archive all 2');
    await waitFor(() => expect(screen.getByText('No links are left.')).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Links that could not be read' }));
  });

  it('a link being read from before a reload is not "none left"', async () => {
    data = { ...data, jobs: [reading(15), job(1)] };
    await live({ start: 'unread' });
    expect(screen.getByText('Reading 1 link.')).toBeTruthy();
    expect(screen.queryByText('No links are left.')).toBeNull();
  });

  it('"Show more" focuses the first newly shown row', async () => {
    data = { ...data, jobs: Array.from({ length: 45 }, (_, i) => filtered(i + 1)), rejected: Array.from({ length: 45 }, (_, i) => entry(i + 1, { at: ago(i) })) };
    await live({ start: 'filtered' });
    press('Show 20 more');
    expect(document.activeElement).toBe(row(21));
    press('Show 5 more');
    expect(document.activeElement).toBe(row(41));
  });

  it('a filtered job past its follow-up day says why it was filtered', () => {
    view([filtered(1, { followUpOn: addDays(today, -1) })], { list: 'filtered', rejected: [entry(1)] });
    expect(line(1)).toContain('Below your score line of 5');
    expect(line(1)).not.toContain('overdue');
  });

  it('a row whose research failed has Pass', () => {
    view([job(1, { status: 'initialized', score: null, error: { run: 'research', kind: 'unknown', message: 'x' } })]);
    expect(button('Pass on Co1')).toBeTruthy();
  });

  it('New and its blue row are for To decide alone', () => {
    view([job(1, { status: 'applied', isNew: true, followUpOn: addDays(today, -1) })], { list: 'follow' });
    expect(within(row(1)).queryByText('New')).toBeNull();
    expect(row(1).className).not.toContain('bg-new-soft');
  });

  it('a job you moved back says so, with the day', () => {
    view([job(1, { movedBack: true, statusChangedAt: new Date().toISOString() })]);
    expect(within(row(1)).getByText('Moved back by you today')).toBeTruthy();
  });

  it('a copy that is back says why, until it is first opened', () => {
    view([job(1, { backFrom: 9, isNew: true })]);
    expect(line(1)).toBe('Original post closed');
    expect(row(1).querySelector('[data-line]')!.getAttribute('title')).toBe('Back because the post it copied has closed.');
    expect(within(row(1)).getByText('New')).toBeTruthy(); // New is still there
  });

  it('a copy that is back but not new says what it said without it', () => {
    view([job(1, { backFrom: 9, isNew: false }), job(2)]);
    expect(line(1)).toBe(line(2));
    expect(line(1)).not.toContain('Original post closed');
  });

  it('a copy that is back with a step that failed says the failure, not the return', () => {
    view([job(1, { backFrom: 9, isNew: true, status: 'initialized', score: null, error: { run: 'research', kind: 'unknown', message: 'x' } })]);
    expect(line(1)).not.toContain('Original post closed');
    expect(line(1)).toContain('Research failed');
  });

  it('Keep all out with one job answered elsewhere keeps the rest out and counts them', async () => {
    server.use(http.post('*/api/jobs/rejected/ok', async ({ request }) => {
      const body = (await request.json()) as { items: { jobId: number }[] };
      calls.push({ method: 'POST', path: '/api/jobs/rejected/ok', body });
      if (!body.items.some((i) => i.jobId === 11)) return HttpResponse.json({});
      data = { ...data, rejected: data.rejected.filter((e) => e.jobId !== 11), jobs: data.jobs.filter((j) => j.id !== 11) };
      return HttpResponse.json({ message: 'That job is no longer in Filtered.' }, { status: 409 });
    }));
    await live({ start: 'filtered' });
    press('Keep all 2 out');
    expect(await screen.findByText(/^Kept 1 job/)).toBeTruthy();
    expect(calls.map((c) => (c.body as { items: { jobId: number }[] }).items.map((i) => i.jobId))).toEqual([[12, 11], [12]]);
    expect(screen.queryByText('That job is no longer in Filtered.')).toBeNull();
    expect(ids()).toEqual([12]);
  });
});

describe('the line above To decide', () => {
  it('"Mark <n> new as seen" posts the new jobs of To decide, once', async () => {
    data = { ...data, jobs: [job(1, { isNew: true }), job(2, { isNew: true }), job(3), reading(4, { isNew: true }), job(5, { status: 'snoozed', isNew: true })], rejected: [] };
    await live();
    const mark = button('Mark 3 new as seen');
    fireEvent.click(mark);
    fireEvent.click(mark);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].path).toBe('/api/jobs/viewed');
    expect((calls[0].body as { ids: number[] }).ids.sort()).toEqual([1, 2, 4]);
  });

  it('jobs being read are folded into one line that opens to their step', async () => {
    const onOpen = vi.fn();
    await live({ onOpen });
    expect(screen.queryByRole('progressbar')).toBeNull();
    press('Reading 2 new jobs');
    expect(screen.getAllByRole('progressbar').map((p) => p.getAttribute('value'))).toEqual(['3', '3']);
    expect(within(row(15)).getByText('Step 3 of 4: Researching the company')).toBeTruthy();
    expect(within(row(15)).getByText('x.test/15')).toBeTruthy();
    fireEvent.click(row(15));
    expect(onOpen).toHaveBeenCalledWith(15);
  });
});

describe('links that could not be read', () => {
  const openList = async () => { await live(); press('2 links could not be read'); };

  it('shows each link with its reason; Try again, Open and back', async () => {
    const onOpen = vi.fn();
    await live({ onOpen });
    press('2 links could not be read');
    expect(screen.getByRole('link', { name: 'x.test/13' }).getAttribute('href')).toBe('https://x.test/13');
    expect(screen.getByText('No posting at 13.')).toBeTruthy();
    press('Try again: x.test/13');
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ path: '/api/jobs/13/run', body: { kind: 'read' } }));
    press('Open x.test/14');
    expect(onOpen).toHaveBeenCalledWith(14);
    press('Inbox');
    expect(screen.getByRole('group', { name: 'Show' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button('2 links could not be read')));
  });

  it('a site that blocks bots has no Try again', async () => {
    data = { ...data, jobs: [failed(13, { error: { run: 'read', kind: 'site_blocked', message: 'Blocked.' } })] };
    await live();
    press('1 link could not be read');
    expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull();
  });

  it('pasted text is sent; so is a chosen PDF', async () => {
    await openList();
    const pdfForm = () => press('Paste text or PDF for x.test/13');
    press('Paste text or PDF for x.test/13');
    const read = button('Read it') as HTMLButtonElement;
    expect(read.getAttribute('aria-disabled') ?? String(read.disabled)).toBe('true');
    fireEvent.change(screen.getByLabelText('Text of the job post'), { target: { value: 'Rust engineer at Acme' } });
    press('Read it');
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ path: '/api/jobs/13/source', body: { text: 'Rust engineer at Acme' } }));
    await waitFor(() => expect(screen.queryByLabelText('PDF of the job post')).toBeNull());
    pdfForm();
    fireEvent.change(screen.getByLabelText('PDF of the job post'), { target: { files: [new File(['%PDF'], 'post.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(calls.at(-1)!.path).toBe('/api/jobs/13/source/file'));
  });

  it('typed text stays with its link through Archive and Undo; Cancel drops it', async () => {
    await openList();
    press('Paste text or PDF for x.test/13');
    fireEvent.change(screen.getByLabelText('Text of the job post'), { target: { value: 'half a post' } });
    press('Archive x.test/13');
    await waitFor(() => expect(ids()).toEqual([14]));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(ids()).toEqual([13, 14]));
    if (!screen.queryByLabelText('Text of the job post')) press('Paste text or PDF for x.test/13');
    expect((screen.getByLabelText('Text of the job post') as HTMLTextAreaElement).value).toBe('half a post');
    press('Cancel');
    press('Paste text or PDF for x.test/13');
    expect((screen.getByLabelText('Text of the job post') as HTMLTextAreaElement).value).toBe('');
  });

  it('Archive all archives every link with one Undo', async () => {
    data = { ...data, jobs: data.jobs.filter((j) => !j.progress) };
    await openList();
    press('Archive all 2');
    await waitFor(() => expect(screen.getByText('No links are left.')).toBeTruthy());
    expect(screen.getByText('Archived 2 links.')).toBeTruthy();
    fireEvent.click(button('Undo'));
    await waitFor(() => expect(ids()).toEqual([13, 14]));
    expect(calls.map((c) => c.body)).toEqual([{ archived: true }, { archived: true }, { archived: false }, { archived: false }]);
  });
});

it('a poll that changes one job draws that row alone, of 200', async () => {
  data = { noProfile: false, line: 5, rejected: [], jobs: Array.from({ length: 200 }, (_, i) => job(i + 1)) };
  const { qc } = await live();
  await waitFor(() => expect(ids()).toHaveLength(200));
  drawn.n = 0;
  change(7, { title: 'Staff Engineer' });
  await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
  await screen.findByText('Staff Engineer');
  expect(drawn.n).toBe(1);
});

/** A closed job, and its entry. `n` orders them: a higher one is newer. */
const gone = (jobId: number, n: number, reason: ClosedReason = { code: 'gone', status: 404 }, o: Partial<ClosedEntry> = {}): ClosedEntry =>
  ({ jobId, eventId: jobId * 10, at: new Date(Date.parse(ago(1)) + n * 1000).toISOString(), reason, unseen: false, ...o });
const said = (code: 'not_accepting' | 'removed' | 'unavailable', words: string): ClosedReason => ({ code, said: words });
const LINKEDIN = said('not_accepting', 'No longer accepting applications');
const at = (id: number, url: string) => filtered(id, { url, score: 8 });
/** Three closed posts, two copies, two low scores; 1 and 2 wait in To decide. */
const WITH_CLOSED = (o: { unseen?: boolean } = {}): JobsData => ({
  noProfile: false, line: 5,
  jobs: [job(1, { score: 6 }), job(2, { score: 9 }), at(21, 'https://www.linkedin.com/jobs/view/21'), at(22, 'https://boards.greenhouse.io/a/jobs/22'), at(23, 'https://jobs.lever.co/a/23'),
    filtered(31), filtered(32), filtered(11), filtered(12)],
  rejected: [entry(11, { at: ago(5) }), entry(12, { at: ago(4) })],
  duplicates: [31, 32].map((id) => ({ jobId: id, eventId: id * 10, dupOf: 1, confidence: 90, at: ago(id === 32 ? 2 : 3), looks: 1 })),
  closed: [gone(21, 3, LINKEDIN, { unseen: !!o.unseen }), gone(22, 2, undefined, { unseen: !!o.unseen }), gone(23, 1, said('removed', 'Sorry, this job was removed'), { at: ago(3) })],
});
const heads = () => [...document.querySelectorAll<HTMLElement>('[data-group-head] button[aria-expanded]')].map((b) => `${b.textContent}${b.getAttribute('aria-expanded') === 'true' ? '' : ' (shut)'}`);
const head = (name: RegExp) => within(document.querySelector<HTMLElement>('section')!).getByRole('button', { name });
const seenPosts = () => calls.filter((c) => c.path === '/api/post-check/seen').map((c) => c.body);
const isNew = (id: number) => !!within(row(id)).queryByText('New');

/** An earlier test's press on a message holds pointer presses near it for a while (lib/too-soon): these tests are past that. */
const unheld = () => { vi.spyOn(performance, 'now').mockReturnValue(1e9); };

describe('closed posts in Filtered', () => {
  beforeEach(() => { data = WITH_CLOSED(); unheld(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('folding groups, in order, each with its count; a fold hides its rows alone', async () => {
    await live({ start: 'filtered' });
    expect(heads()).toEqual(['Post closed 3', 'Copies 2', 'Below 5 2']);
    expect(ids().slice(0, 3)).toEqual([21, 22, 23]);
    expect(ids().slice(3, 5).sort()).toEqual([31, 32]);
    expect(ids().slice(5)).toEqual([12, 11]);
    expect(screen.queryByText(/below your line of 5$/)).toBeNull(); // no count line above the groups
    fireEvent.click(head(/^Copies/));
    expect(heads()).toEqual(['Post closed 3', 'Copies 2 (shut)', 'Below 5 2']);
    expect(ids()).toEqual([21, 22, 23, 12, 11]);
    fireEvent.click(head(/^Copies/));
    expect(ids()).toHaveLength(7);
  });

  it('a header gives its full words on hover, short ones for the line; Keep all is an icon with its name', async () => {
    data = { ...data, line: 7.2 };
    await live({ start: 'filtered' });
    expect(head(/^Below/).textContent).toBe('Below 7.2 2');
    expect(head(/^Below/).title).toBe('Below your line of 7.2');
    expect(head(/^Copies/).title).toBe('Copies');
    expect(button('Keep all 3 out').title).toBe('Keep all 3 out');
    expect(button('Keep all 3 out').textContent).toBe('');
  });

  it('the headers are 44 px in the phone layout', async () => {
    await live({ start: 'filtered' });
    expect(head(/^Post closed/).className).toContain('max-[840px]:h-11');
    expect(head(/^Post closed/).className).toContain('[@media(height<480px)]:h-11');
  });

  it('a pointer press on a header just after the list changed is not taken; a key press, and a later one, are', async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await live({ start: 'filtered' });
      fireEvent.click(head(/^Copies/), { detail: 1 });
      expect(heads()[1]).toBe('Copies 2');
      now += 801;
      fireEvent.click(head(/^Copies/), { detail: 1 });
      expect(heads()[1]).toBe('Copies 2 (shut)');
      press('To decide 2');
      press('Filtered 7');
      fireEvent.click(head(/^Post closed/), { detail: 1 });
      expect(heads()[0]).toBe('Post closed 3');
      fireEvent.click(head(/^Post closed/)); // a key press
      expect(heads()[0]).toBe('Post closed 3 (shut)');
    } finally { clock.mockRestore(); }
  });

  it('each row says why it closed, with the whole words on hover', async () => {
    await live({ start: 'filtered' });
    expect([21, 22, 23].map(line)).toEqual(['Not accepting applications', 'Page not found (404)', 'Job was removed']);
    const hover = (id: number) => row(id).querySelector('[data-line]')!.getAttribute('title');
    const [first, , third] = data.closed!.map((c) => (daysSince(c.at) > 0 ? new Date(c.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'today'));
    expect(hover(21)).toBe(`LinkedIn: "No longer accepting applications". Filtered ${first}.`);
    expect(hover(22)).toMatch(/^Greenhouse: page not found \(404\)\. Filtered /);
    expect(hover(23)).toBe(`Lever: "Sorry, this job was removed". Filtered ${third}.`);
    expect(row(23).textContent).toContain('3d, filtered 3 days ago');
    expect(within(row(21)).getByRole('button', { name: 'Move to Inbox: Co21' })).toBeTruthy();
  });

  it('a post closed today says "today" on hover', async () => {
    data = { ...data, closed: [gone(21, 1, LINKEDIN, { at: new Date().toISOString() }), data.closed![1], data.closed![2]] };
    await live({ start: 'filtered' });
    expect(row(21).querySelector('[data-line]')!.getAttribute('title')).toBe('LinkedIn: "No longer accepting applications". Filtered today.');
  });

  it('a site with no rule of its own, and a status-less page', async () => {
    data = { ...data, closed: [gone(21, 3, said('unavailable', 'Sorry this job is no longer available')), gone(22, 2, { code: 'gone' }), gone(23, 1, { code: 'gone', status: 410 })] };
    await live({ start: 'filtered' });
    expect([21, 22, 23].map(line)).toEqual(['No longer available', 'Page not found', 'Page not found (410)']);
  });

  it('Move to Inbox on a closed row sends its event, and Undo takes it back', async () => {
    await live({ start: 'filtered' });
    press('Move to Inbox: Co21');
    await waitFor(() => expect(calls.find((c) => c.path === '/api/jobs/21/move-back')?.body).toEqual({ eventId: 210 }));
  });

  it('one kind only: the live header with "3 closed posts", no groups, and "Closed: " on each row', async () => {
    data = { ...data, rejected: [], duplicates: [] };
    await live({ start: 'filtered' });
    expect(screen.getByText('3 closed posts')).toBeTruthy();
    expect(heads()).toEqual([]);
    expect([21, 22, 23].map(line)).toEqual(['Closed: not accepting applications', 'Closed: page not found (404)', 'Closed: job was removed']);
    press('Keep all 3 out');
    await waitFor(() => expect(calls.find((c) => c.path === '/api/jobs/rejected/ok')?.body).toEqual({ items: [21, 22, 23].map((id) => ({ jobId: id, eventId: id * 10 })) }));
  });

  it.each([
    ['1 closed post', { rejected: [], duplicates: [], closed: [gone(21, 1)] }],
    ['2 copies', { rejected: [], closed: [] as ClosedEntry[] }],
    ['1 copy', { rejected: [], duplicates: [{ jobId: 31, eventId: 310, dupOf: 1, confidence: 90, at: ago(2), looks: 1 }], closed: [] as ClosedEntry[] }],
    ['2 below your line of 5', { duplicates: [], closed: [] as ClosedEntry[] }],
  ])('one kind only reads "%s"', async (words, o) => {
    data = { ...data, ...o };
    await live({ start: 'filtered' });
    expect(screen.getByText(words)).toBeTruthy();
    expect(heads()).toEqual([]);
  });

  it('each group keeps only its own out, with one Undo; a group of one says "Keep it out"', async () => {
    data = { ...data, rejected: [entry(11)] };
    await live({ start: 'filtered' });
    expect(screen.getAllByRole('button', { name: /^Keep (all|it)/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Keep all 3 out', 'Keep all 2 out', 'Keep it out']);
    expect(button('Keep all 2 out').getAttribute('aria-describedby')).toBe(head(/^Copies/).id);
    expect(button('Keep it out').getAttribute('aria-describedby')).toBe(head(/^Below/).id);
    press('Keep all 2 out');
    await waitFor(() => expect(calls.find((c) => c.path === '/api/jobs/rejected/ok')?.body).toEqual({ items: [32, 31].map((id) => ({ jobId: id, eventId: id * 10 })) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/jobs/rejected/ok/undo')?.body).toEqual({ items: [32, 31].map((id) => ({ jobId: id, eventId: id * 10 })) }));
  });

  it('a closed post alone in its group: a double "Keep it out" sends only it, once, and Undo says "1 job"', async () => {
    data = { ...data, closed: [gone(21, 1)], jobs: data.jobs.filter((j) => j.id !== 22 && j.id !== 23) };
    await live({ start: 'filtered' });
    press('Keep it out');
    press('Keep it out');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('1 job is back in Filtered.')).toBeTruthy();
    const body = { items: [{ jobId: 21, eventId: 210 }] };
    expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/rejected/ok', body], ['/api/jobs/rejected/ok/undo', body]]);
  });

  it('Keep all on closed posts answered elsewhere sends the closed ones left', async () => {
    let first = true;
    server.use(http.post('*/api/jobs/rejected/ok', async ({ request }) => {
      calls.push({ method: 'POST', path: '/api/jobs/rejected/ok', body: await request.json() });
      if (!first) return HttpResponse.json({});
      first = false;
      data = { ...data, closed: data.closed!.slice(1) };
      return HttpResponse.json({ message: 'That job is no longer in Filtered.' }, { status: 409 });
    }));
    await live({ start: 'filtered' });
    press('Keep all 3 out');
    await screen.findByText('Kept 2 jobs out. They stay in Finished.');
    expect(calls.filter((c) => c.path === '/api/jobs/rejected/ok').at(-1)!.body).toEqual({ items: [{ jobId: 22, eventId: 220 }, { jobId: 23, eventId: 230 }] });
  });

  it('a second press on another group\'s Keep all, as the rows leave, is not taken', async () => {
    const posts = () => calls.filter((c) => c.path === '/api/jobs/rejected/ok').length;
    server.use(http.post('*/api/jobs/rejected/ok', () => {
      calls.push({ method: 'POST', path: '/api/jobs/rejected/ok', body: null });
      data = { ...data, closed: [], jobs: data.jobs.filter((j) => ![21, 22, 23].includes(j.id)) };
      return HttpResponse.json({});
    }));
    await live({ start: 'filtered' });
    press('Keep all 3 out');
    await waitFor(() => expect(row(21)).toBeNull());
    const next = () => screen.getAllByRole('button', { name: 'Keep all 2 out' })[0]; // the copies', moved up
    await waitFor(() => expect(next().hasAttribute('disabled')).toBe(false));
    fireEvent.click(next(), { detail: 1 });
    await gap();
    expect(posts()).toBe(1);
  });

  const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
  /** `c` closed posts from 100, and `d` low scores from 200. */
  const big = (c: number, d = 2): JobsData => {
    const closedIds = many(100, c), lowIds = many(200, d);
    return { ...data, jobs: [...closedIds, ...lowIds].map((id) => filtered(id)), duplicates: [], closed: closedIds.map((id) => gone(id, 300 - id)),
      rejected: lowIds.map((id) => entry(id, { at: new Date(Date.parse(ago(2)) - id * 1000).toISOString() })) };
  };
  const moreButtons = () => screen.queryAllByRole('button', { name: /^Show \d+ more/ });

  it('a row takes no pointer press just after "Show N more"; a key press, and a later one, are', async () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const clock = { later: () => { now += 801; }, done: () => spy.mockRestore() };
    try {
      const opened = vi.fn();
      data = big(25);
      await live({ start: 'filtered', onOpen: opened });
      clock.later();
      fireEvent.click(moreButtons()[0], { detail: 1 });
      fireEvent.click(row(120), { detail: 1 }); // the second of a double press
      expect(opened).not.toHaveBeenCalled();
      fireEvent.click(row(120), { detail: 0 });
      clock.later();
      fireEvent.click(row(120), { detail: 1 });
      expect(opened.mock.calls).toEqual([[120], [120]]);
    } finally { clock.done(); }
  });

  it('each group pages by itself: its first 20, then its own "Show N more" at its end; focus goes to the first new row', async () => {
    data = big(25, 23);
    await live({ start: 'filtered' });
    expect(heads()).toEqual(['Post closed 25', 'Below 5 23']);
    expect(ids()).toEqual([...many(100, 20), ...many(200, 20)]);
    expect(moreButtons().map((b) => [b.textContent, b.getAttribute('aria-describedby')])).toEqual([['Show 5 more', 'group-closed'], ['Show 3 more', 'group-score']]);
    // At the group's end: after its 20th row, before the next header.
    const [closedMore] = moreButtons();
    expect(row(119).compareDocumentPosition(closedMore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(head(/^Below/).compareDocumentPosition(closedMore) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    fireEvent.click(moreButtons()[1]);
    expect(ids()).toEqual([...many(100, 20), ...many(200, 23)]);
    expect(document.activeElement).toBe(row(220));
    fireEvent.click(moreButtons()[0]);
    expect(ids()).toEqual([...many(100, 25), ...many(200, 23)]);
    expect(document.activeElement).toBe(row(120));
  });

  it('Keep all takes a whole group, shown or not', async () => {
    data = big(25);
    await live({ start: 'filtered' });
    press('Keep all 25 out');
    await waitFor(() => expect((calls.find((c) => c.path === '/api/jobs/rejected/ok')!.body as { items: unknown[] }).items).toHaveLength(25));
  });

  it('a group is drawn as far as the open job in it', async () => {
    data = big(45);
    await live({ start: 'filtered', selectedId: 141 });
    expect(ids()).toEqual([...many(100, 45), 200, 201]);
  });

  function Open({ first }: { first: number }) {
    const [open, setOpen] = useState(first);
    return <><button type="button" onClick={() => setOpen(31)}>open 31</button><button type="button" onClick={() => setOpen(32)}>open 32</button><button type="button" onClick={() => setOpen(11)}>open 11</button><Live start="filtered" selectedId={open} /></>;
  }
  const openAt = async (first: number) => {
    render(<QueryClientProvider client={testQueryClient()}><Open first={first} /></QueryClientProvider>);
    await waitFor(() => expect(row(first)).toBeTruthy());
  };

  it('a folded group unfolds when the open job comes to be in it; folding the group of the open job keeps it folded', async () => {
    await openAt(21);
    fireEvent.click(head(/^Copies/));
    expect(heads()[1]).toBe('Copies 2 (shut)');
    press('open 31');
    expect(heads()[1]).toBe('Copies 2');
    expect(row(31)).toBeTruthy();
    fireEvent.click(head(/^Copies/));
    expect(heads()[1]).toBe('Copies 2 (shut)'); // the open job's own group: the person's fold stands
    press('open 11');
    expect(heads()[1]).toBe('Copies 2 (shut)');
    press('open 32'); // the open job changed: its group shows
    expect(heads()[1]).toBe('Copies 2');
    fireEvent.click(head(/^Copies/));
    press('open 31'); // another job of the same group
    expect(heads()[1]).toBe('Copies 2');
  });

  it('Undo of Keep all unfolds the group and puts focus on its first row', async () => {
    const before = data;
    server.use(http.post('*/api/jobs/rejected/ok', () => { data = { ...data, duplicates: [], jobs: data.jobs.filter((j) => j.id !== 31 && j.id !== 32) }; return HttpResponse.json({}); }),
      http.post('*/api/jobs/rejected/ok/undo', () => { data = before; return HttpResponse.json({}); }));
    await live({ start: 'filtered' });
    fireEvent.click(head(/^Copies/));
    fireEvent.click(screen.getAllByRole('button', { name: 'Keep all 2 out' })[0]); // the copies'
    await waitFor(() => expect(heads()).toHaveLength(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(row(32)).toBeTruthy());
    await gap();
    await waitFor(() => expect(document.activeElement).toBe(row(32)));
    expect(heads()[1]).toBe('Copies 2');
  });

  it('an open header has no fill of its own; hover still fills it', async () => {
    await live({ start: 'filtered' });
    expect(head(/^Copies/).className).toContain('aria-expanded:not-hover:bg-transparent');
    expect(head(/^Copies/).className).toContain('hover:bg-muted');
  });

  it('a new closing that arrives while Filtered is open leaves Post closed folded, and shows New once unfolded', async () => {
    const { qc } = await live({ start: 'filtered' });
    fireEvent.click(head(/^Post closed/));
    data = { ...data, jobs: [...data.jobs, at(24, 'https://x.test/24')], closed: [gone(24, 9, LINKEDIN, { unseen: true }), ...data.closed!] };
    await act(() => qc.refetchQueries({ queryKey: ['jobs'] }));
    await waitFor(() => expect(heads()[0]).toBe('Post closed 4 (shut)'));
    await waitFor(() => expect(seenPosts()).toHaveLength(1));
    fireEvent.click(head(/^Post closed/));
    expect(isNew(24)).toBe(true);
  });

  it('"Your answers here teach the AI." only with copies or low scores listed', async () => {
    await live({ start: 'filtered' });
    expect(screen.getByText('Your answers here teach the AI.')).toBeTruthy();
  });
  it('no such line under closed posts alone', async () => {
    data = { ...data, rejected: [], duplicates: [] };
    await live({ start: 'filtered' });
    expect(screen.queryByText('Your answers here teach the AI.')).toBeNull();
  });

  it.each([
    [{ closedEvery: 24 }, 'Low scores, copies and closed posts appear here.'],
    [{ closedEvery: null }, 'Low scores and copies appear here.'],
    [{ closedEvery: 24, dup: { enabled: false, sure: 90 } }, 'Low scores and closed posts appear here.'],
    [{ closedEvery: 24, lowOn: false }, 'Copies and closed posts appear here.'],
    [{ closedEvery: null, lowOn: false }, 'Copies appear here.'],
    [{ closedEvery: null, lowOn: false, dup: { enabled: false, sure: 90 } }, 'Nothing is filtered out automatically.'],
    [{}, 'Jobs that score below your line of 5 are listed here, so you can check them.'],
  ])('empty Filtered names only the filters that are on: %j', async (p, words) => {
    data = { ...data, jobs: [job(1)], rejected: [], duplicates: [], closed: undefined };
    await live({ start: 'filtered', ...(p as P) });
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('an older API: no groups, no line, the header as today', async () => {
    data = { ...data, closed: undefined, jobs: data.jobs.filter((j) => ![21, 22, 23].includes(j.id)) };
    await live({ start: 'filtered' });
    expect(heads()).toEqual([]);
    expect(screen.getByText('2 copies, 2 below your line of 5')).toBeTruthy();
    press('To decide 2');
    expect(screen.queryByText(/closed|not checked/)).toBeNull();
  });
});

describe('the closed line above To decide', () => {
  beforeEach(() => { data = WITH_CLOSED({ unseen: true }); unheld(); });
  afterEach(() => { vi.restoreAllMocks(); });
  const newest = () => data.closed![0].at;

  it('says how many are unseen, and the X marks them seen up to the newest', async () => {
    const want = data.closed![0].at;
    await live();
    expect(screen.getByText('2 posts closed.')).toBeTruthy();
    expect(button('Dismiss notice').getAttribute('title')).toBe('Dismiss notice');
    press('Dismiss notice');
    expect(screen.queryByText('2 posts closed.')).toBeNull();
    await waitFor(() => expect(seenPosts()).toEqual([{ upTo: want }]));
    press('Filtered 7');
    expect(isNew(21)).toBe(false);
  });

  it('one post reads "See it"; none unseen draws no line', async () => {
    data = { ...data, closed: [gone(21, 1, LINKEDIN, { unseen: true })] };
    await live();
    expect(screen.getByText('1 post closed.')).toBeTruthy();
    expect(button('See it')).toBeTruthy();
  });

  it('a new closing brings a new line', async () => {
    const { qc } = await live();
    press('Dismiss notice');
    await waitFor(() => expect(seenPosts()).toHaveLength(1));
    data = { ...data, closed: [gone(31, 50, LINKEDIN, { unseen: true }), ...data.closed!] };
    await act(() => qc.refetchQueries({ queryKey: ['jobs'] }));
    await screen.findByText('1 post closed.');
  });

  it('See them goes to Filtered, focuses the first closed job, posts once, and New stays until the list is left', async () => {
    const want = newest();
    const { qc } = await live();
    press('See them');
    expect(button('Filtered 7').getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(row(21));
    expect([21, 22, 23].map(isNew)).toEqual([true, true, false]);
    expect(row(21).className).toContain('bg-new-soft');
    expect(row(23).className).not.toContain('bg-new-soft');
    await waitFor(() => expect(seenPosts()).toEqual([{ upTo: want }]));
    await act(() => qc.refetchQueries({ queryKey: ['jobs'] }));
    expect(data.closed!.some((c) => c.unseen)).toBe(false);
    expect([21, 22].map(isNew)).toEqual([true, true]);
    press('To decide 2');
    expect(screen.queryByText(/closed\.$/)).toBeNull();
    press('Filtered 7');
    expect([21, 22].map(isNew)).toEqual([false, false]);
    expect(seenPosts()).toHaveLength(1);
  });

  it('See them unfolds a group the person had shut', async () => {
    data = WITH_CLOSED();
    const { qc } = await live({ start: 'filtered' });
    fireEvent.click(head(/^Post closed/));
    press('To decide 2');
    data = WITH_CLOSED({ unseen: true });
    await act(() => qc.refetchQueries({ queryKey: ['jobs'] }));
    fireEvent.click(await screen.findByRole('button', { name: 'See them' }));
    expect(heads()[0]).toBe('Post closed 3');
    expect(document.activeElement).toBe(row(21));
  });

  it('the Filtered tab does what See them does', async () => {
    const want = newest();
    await live();
    press('Filtered 7');
    expect([21, 22].map(isNew)).toEqual([true, true]);
    await waitFor(() => expect(seenPosts()).toEqual([{ upTo: want }]));
  });

  it('New comes back after Undo', async () => {
    await live();
    press('See them');
    data = { ...data, closed: data.closed!.map((c) => ({ ...c, unseen: false })) };
    const before = data;
    server.use(http.post('*/api/jobs/rejected/ok', () => { data = { ...data, closed: [], jobs: data.jobs }; return HttpResponse.json({}); }),
      http.post('*/api/jobs/rejected/ok/undo', () => { data = before; return HttpResponse.json({}); }));
    press('Keep all 3 out');
    await waitFor(() => expect(row(21)).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(row(21)).toBeTruthy());
    expect([21, 22, 23].map(isNew)).toEqual([true, true, false]);
  });

  it('an older API that has no such route (404) is silent', async () => {
    server.use(http.post('*/api/post-check/seen', () => { calls.push({ method: 'POST', path: '/api/post-check/seen', body: null }); return HttpResponse.json({ message: 'Cannot POST' }, { status: 404 }); }));
    const error = vi.spyOn(toast, 'error');
    await live();
    press('Dismiss notice');
    await waitFor(() => expect(seenPosts()).toHaveLength(1));
    await gap();
    expect(error).not.toHaveBeenCalled();
    expect(screen.queryByText('Cannot POST')).toBeNull();
    error.mockRestore();
  });

  it('signed out: the closed line wins; once dismissed, the LinkedIn line, with no X, opens Accounts', async () => {
    data = { ...data, linkedinUnchecked: 9 };
    const onSignIn = vi.fn();
    await live({ onSignIn, closedEvery: 24 });
    expect(screen.queryByText('9 jobs not checked.')).toBeNull();
    press('Dismiss notice');
    expect(screen.getByText('9 jobs not checked.').className).toContain('text-mid');
    expect(screen.queryByRole('button', { name: 'Dismiss notice' })).toBeNull();
    press('Sign in to LinkedIn');
    expect(onSignIn).toHaveBeenCalled();
  });

  it('one job reads "1 job not checked.", and with the check off there is no such line', async () => {
    data = { ...WITH_CLOSED(), linkedinUnchecked: 1 };
    const r = await live({ closedEvery: 24 });
    expect(screen.getByText('1 job not checked.')).toBeTruthy();
    r.unmount();
    await live({ closedEvery: null });
    expect(screen.queryByText(/not checked/)).toBeNull();
  });

  it('the closed line comes before the unread links, which keep their place', async () => {
    data = { ...data, jobs: [...data.jobs, failed(13)] };
    await live();
    const bar = button('1 link could not be read').parentElement!.parentElement!;
    expect(bar.textContent!.indexOf('2 posts closed.')).toBeGreaterThanOrEqual(0);
    expect(bar.textContent!.indexOf('2 posts closed.')).toBeLessThan(bar.textContent!.indexOf('1 link could not be read'));
  });

  it('the line alone, with no other reason for it, still shows', async () => {
    data = { ...data, jobs: data.jobs.filter((j) => j.id !== 1 && j.id !== 2) };
    await live();
    expect(screen.getByText('2 posts closed.')).toBeTruthy();
  });

  const clockAt = () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    return { later: () => { now += 801; }, done: () => spy.mockRestore() };
  };
  const passes = () => calls.filter((c) => c.method === 'PATCH');
  it('the bar: the notice, then X at the end of the first row; the unread link and the mark-as-seen on a second', async () => {
    data = { ...data, jobs: [...data.jobs, failed(13), job(3, { isNew: true })] };
    await live();
    const bar = button('Dismiss notice').parentElement!;
    const x = button('Dismiss notice');
    expect(x.previousElementSibling!.textContent).toContain('2 posts closed.');
    const second = x.nextElementSibling!;
    expect(second.className).toContain('basis-full');
    expect([...second.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['1 link could not be read', 'Mark 1 new as seen']);
    expect(bar.children).toHaveLength(3);
  });

  it('a row\'s buttons take no pointer press just after the X; a key press and a later one are taken', async () => {
    const clock = clockAt();
    try {
      const opened = vi.fn();
      await live({ onOpen: opened });
      fireEvent.click(button('Dismiss notice'), { detail: 1 });
      fireEvent.click(button('Pass on Co2'), { detail: 1 }); // the second of a double press
      fireEvent.click(row(2), { detail: 1 });
      await gap(); // the send is not at once
      expect(passes()).toHaveLength(0);
      expect(opened).not.toHaveBeenCalled();
      press('Pass on Co2');
      await waitFor(() => expect(passes()).toHaveLength(1));
      clock.later();
      fireEvent.click(row(1), { detail: 1 });
      expect(opened).toHaveBeenCalledWith(1);
    } finally { clock.done(); }
  });

  it('a fresh list holds no press: the X takes its first one', async () => {
    const clock = clockAt();
    try {
      await live();
      fireEvent.click(button('Dismiss notice'), { detail: 1 });
      expect(screen.queryByText('2 posts closed.')).toBeNull();
    } finally { clock.done(); }
  });

  it('the rows that "Reading" unfolds take a press at once', async () => {
    const clock = clockAt(), opened = vi.fn();
    data = { ...data, jobs: [...data.jobs, reading(15)] };
    try {
      await live({ onOpen: opened });
      fireEvent.click(button('Reading 1 new job'), { detail: 1 });
      fireEvent.click(document.querySelector('article[data-job-id="15"]')!, { detail: 1 });
      expect(opened).toHaveBeenCalledWith(15);
    } finally { clock.done(); }
  });

  it.each([
    ['"Mark as seen" has gone', () => { change(2, { isNew: false }); press(/new as seen/); }, () => !screen.queryByRole('button', { name: /new as seen/ })],
    ['the X', () => press('Dismiss notice'), () => !screen.queryByText('2 posts closed.')],
  ])('just after the person\'s own %s no row takes a pointer press; a later one does', async (_n, act2, done) => {
    change(2, { isNew: true });
    const clock = clockAt(), opened = vi.fn();
    try {
      await live({ onOpen: opened });
      act2();
      await waitFor(() => expect(done()).toBe(true));
      await gap();
      fireEvent.click(row(2), { detail: 1 });
      expect(opened).not.toHaveBeenCalled();
      clock.later();
      fireEvent.click(row(2), { detail: 1 });
      expect(opened).toHaveBeenCalledTimes(1);
    } finally { clock.done(); }
  });

  it('just after "See them" no row of Filtered takes a pointer press', async () => {
    const clock = clockAt(), opened = vi.fn();
    try {
      await live({ onOpen: opened });
      press('See them');
      fireEvent.click(row(11), { detail: 1 });
      expect(opened).not.toHaveBeenCalled();
      clock.later();
      fireEvent.click(row(11), { detail: 1 });
      expect(opened).toHaveBeenCalledWith(11);
    } finally { clock.done(); }
  });

  it.each([
    ['"Mark as seen" goes', 'Dismiss notice', () => change(2, { isNew: true }), () => change(2, { isNew: false }), () => !screen.queryByRole('button', { name: /new as seen/ })],
    ['the unread link comes', 'Mark 1 new as seen', () => { change(2, { isNew: true }); data = { ...data, jobs: data.jobs.filter((j) => j.id !== 13 && j.id !== 14) }; }, () => { data = { ...data, jobs: [...data.jobs, failed(13)] }; }, () => !!screen.queryByRole('button', { name: /could not be read/ })],
  ])('when %s by itself, the bar\'s buttons take a press at once', async (_n, name, at, then, drawn) => {
    at();
    const clock = clockAt();
    try {
      const { qc } = await live();
      clock.later();
      then();
      await act(() => qc.refetchQueries({ queryKey: ['jobs'] }));
      await waitFor(() => expect(drawn()).toBe(true));
      fireEvent.click(button(name), { detail: 1 });
      await waitFor(() => expect(!screen.queryByRole('button', { name: 'Dismiss notice' }) || calls.some((c) => c.path.endsWith('jobs/viewed'))).toBe(true));
    } finally { clock.done(); }
  });

  it('just after the X the bar\'s buttons take no pointer press, then they do', async () => {
    data = { ...data, jobs: [...data.jobs, failed(13), job(3, { isNew: true })] };
    const clock = clockAt(), onList = vi.fn();
    try {
      await live({ onList });
      clock.later();
      fireEvent.click(button('Dismiss notice'), { detail: 1 });
      for (const name of ['Mark 1 new as seen', '1 link could not be read']) fireEvent.click(button(name), { detail: 1 });
      await gap();
      expect(onList).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.path.endsWith('jobs/viewed'))).toHaveLength(0);
      clock.later();
      fireEvent.click(button('1 link could not be read'), { detail: 1 });
      expect(onList).toHaveBeenCalledWith('unread');
    } finally { clock.done(); }
  });

  it('a row\'s press is taken as soon as the list is first drawn', async () => {
    const clock = clockAt();
    try {
      await live();
      fireEvent.click(button('Pass on Co2'), { detail: 1 });
      await waitFor(() => expect(passes()).toHaveLength(1));
    } finally { clock.done(); }
  });

  it('Keep all takes no pointer press just after See them', async () => {
    const clock = clockAt();
    try {
      await live();
      press('See them');
      fireEvent.click(button('Keep all 3 out'), { detail: 1 });
      await gap();
      expect(calls.filter((c) => c.path === '/api/jobs/rejected/ok')).toHaveLength(0);
      clock.later();
      fireEvent.click(button('Keep all 3 out'), { detail: 1 });
      await waitFor(() => expect(calls.filter((c) => c.path === '/api/jobs/rejected/ok')).toHaveLength(1));
    } finally { clock.done(); }
  });

  it('a failed "seen" keeps New for the session and is sent again on the next entry', async () => {
    let down = true;
    server.use(http.post('*/api/post-check/seen', async ({ request }) => {
      calls.push({ method: 'POST', path: '/api/post-check/seen', body: await request.json() });
      return down ? HttpResponse.json({ message: 'no' }, { status: 500 }) : HttpResponse.json({});
    }));
    const want = newest();
    await live();
    press('See them');
    await waitFor(() => expect(seenPosts()).toHaveLength(1));
    await gap();
    press('To decide 2');
    expect(screen.queryByText('2 posts closed.')).toBeNull();
    down = false;
    press('Filtered 7');
    expect([21, 22].map(isNew)).toEqual([true, true]);
    await waitFor(() => expect(seenPosts()).toEqual([{ upTo: want }, { upTo: want }]));
    await gap();
    press('To decide 2');
    press('Filtered 7');
    expect([21, 22].map(isNew)).toEqual([false, false]);
    await gap();
    expect(seenPosts()).toHaveLength(2);
  });

  it('a failed X is sent again when Filtered is next entered, and its posts show New', async () => {
    let down = true;
    server.use(http.post('*/api/post-check/seen', async ({ request }) => {
      calls.push({ method: 'POST', path: '/api/post-check/seen', body: await request.json() });
      return down ? HttpResponse.json({ message: 'no' }, { status: 500 }) : HttpResponse.json({});
    }));
    await live();
    press('Dismiss notice');
    await waitFor(() => expect(seenPosts()).toHaveLength(1));
    await gap();
    down = false;
    press('Filtered 7');
    expect([21, 22].map(isNew)).toEqual([true, true]);
    await waitFor(() => expect(seenPosts()).toHaveLength(2));
  });
});

describe('rows of a post with several look-alikes', () => {
  const ref = (id: number) => ({ id, company: 'Co1', companySource: 'post' as const, via: [], url: `https://x.test/${id}`, status: 'done' as const, archived: false, title: `Role ${id}`, history: [] });
  const look = (id: number, o: Partial<LookView> = {}): LookView => ({ job: ref(id), exact: true, via: 'title', verdict: 'same', confidence: 82, dismissed: false, canDifferent: true, skills: { shared: 0, total: 0 }, ...o });
  const differs = (id: number, o: Partial<LookView> = {}) => look(id, { verdict: 'different', confidence: 72, ...o });
  const waiting = (looks: LookView[], o: Partial<JobSummary> = {}) => job(3, { status: 'initialized', stopped: true, score: null, duplicateOf: looks[0]?.job, matchedBy: 'title', matchConfidence: 94, looks, ...o });

  it.each<[string, JobSummary, string, string]>([
    ['the strongest open AI-same look', waiting([look(1, { confidence: 61 }), look(2, { confidence: 88 }), look(4, { confidence: 99, dismissed: true })]), 'Maybe a job you already have', '88% sure it is a job you have'],
    ['none AI-same', waiting([differs(1), differs(2, { confidence: 60 })]), 'Same title as a job you have', '?AI: different, 72% sure'],
    ['not sure', waiting([differs(1), look(2, { verdict: 'unsure', confidence: undefined })]), 'Same title as a job you have', '?AI: not sure'],
    ['an open known post', waiting([look(1, { via: 'post' }), look(2)]), 'Another post of a job you have', 'Another post of a job you have'],
    ['some answered, none left the same', waiting([look(1, { dismissed: true }), differs(2), differs(4)]), '2 left to answer', '?AI: different, 72% sure'],
    ['every check failed', waiting([look(1, { verdict: null }), look(2, { verdict: null })]), 'Copy check did not finish', '?Copy check failed'],
    ['an unknown verdict', waiting([look(1, { verdict: 'maybe' as never }), differs(2)]), 'Same title as a job you have', '?AI: different, 72% sure'],
  ])('%s', (_name, j, text, tile) => {
    view([j]);
    expect(line(3)).toBe(text);
    expect(within(row(3)).getByTestId('score').textContent).toBe(tile);
    expect(!!within(row(3)).getByTestId('score').querySelector('svg.lucide-link')).toBe(tile === 'Another post of a job you have');
  });

  it('counts the held flag answered on the other job, which still takes Different', () => {
    const there = { answeredThere: true as const, canDifferent: undefined };
    view([waiting([look(1, { verdict: null, answeredThere: true }), look(2, there), differs(4, there)])]);
    expect(line(3)).toBe('1 left to answer');
  });

  it('says it is checking while a match runs, and the tile carries its tooltip', () => {
    view([waiting([look(1), look(2, { verdict: null })], { lookProgress: { done: 1, of: 2 } }), job(5, { status: 'initialized', stopped: true, score: null, duplicateOf: ref(1), looks: [differs(1), differs(2)] })]);
    expect(line(3)).toBe('Checking for copies');
    // The tooltip sits on what screen readers skip, so the words are heard once.
    const tip = within(row(5)).getByTestId('score').querySelector('[title]')!;
    expect([tip.getAttribute('title'), tip.getAttribute('aria-hidden')]).toEqual(['AI: different, 72% sure', 'true']);
    expect(within(row(5)).getByTestId('score').getAttribute('title')).toBeNull();
  });

  const movedCopies = (looks: LookView[]) => {
    data = { ...data, rejected: [], jobs: data.jobs.map((j) => (j.id === 11 || j.id === 12 ? { ...j, company: 'Capital <i>One</i>', duplicateOf: ref(1), matchedBy: 'ai', matchConfidence: 82, moved: { eventId: j.id * 10, confidence: 82 }, looks } : j)),
      duplicates: [11, 12].map((jobId) => ({ jobId, eventId: jobId * 10, dupOf: 1, confidence: 50, at: ago(1), looks: looks.length })) };
  };
  const name = 'move to To decide: Capital <i>One</i>';
  const FOUR = () => [look(1), differs(2), look(4, { verdict: null }), differs(5)];

  it('a filtered moved copy answers every open look-alike at once, with the same ids on Undo; a refused one leaves the other row', async () => {
    movedCopies([...FOUR(), differs(6, { exact: false, via: 'ai' }), differs(7, { exact: false, via: 'ai', canDifferent: undefined })]);
    await live({ start: 'filtered' });
    expect([line(11), line(12)]).toEqual(['4 jobs look alike', '4 jobs look alike']);
    expect(within(row(11)).getByTestId('score').textContent).toBe('82% sure it is a job you have');
    fireEvent.click(within(row(11)).getByRole('button', { name: `Different from all 4, ${name}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    const others = [1, 2, 4, 5, 6];
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/11/duplicate-answer', { same: false, eventId: 110, others }], ['/api/jobs/11/duplicate-answer/undo', { eventId: 110, others }]]));
    fail = /duplicate-answer$/;
    await gap();
    fireEvent.click(within(row(12)).getByRole('button', { name: `Different from all 4, ${name}` }));
    await waitFor(() => expect(screen.getByText('It moved on.')).toBeTruthy());
    expect([line(11), line(12)]).toEqual(['4 jobs look alike', '4 jobs look alike']);
  });

  it('the filtered row\'s Undo names only what the answer applied, not a look another window had answered', async () => {
    movedCopies(FOUR());
    server.use(write('post', 'jobs/:id/duplicate-answer', () => ({ others: [2, 5] })));
    await live({ start: 'filtered' });
    fireEvent.click(within(row(11)).getByRole('button', { name: `Different from all 4, ${name}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ path: '/api/jobs/11/duplicate-answer/undo', body: { eventId: 110, others: [2, 5] } }));
  });

  it('a filtered moved copy with one look names the quiet ones too, and Undo what was applied', async () => {
    movedCopies([look(1), differs(2, { exact: false, via: 'ai' }), differs(5, { exact: false, via: 'ai' })]);
    server.use(write('post', 'jobs/:id/duplicate-answer', () => ({ others: [1, 2] })));
    await live({ start: 'filtered' });
    fireEvent.click(within(row(11)).getByRole('button', { name: `Different job, ${name}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/11/duplicate-answer', { same: false, eventId: 110, others: [1, 2, 5] }], ['/api/jobs/11/duplicate-answer/undo', { eventId: 110, others: [1, 2] }]]));
  });

  it('once one is answered it says how many are left, and names only those the server takes', async () => {
    movedCopies([look(1, { dismissed: true, canDifferent: undefined }), differs(2), differs(4), differs(5)]);
    await live({ start: 'filtered' });
    expect(line(11)).toBe('3 left to answer');
    fireEvent.click(within(row(11)).getByRole('button', { name: `Different from other 3, ${name}` }));
    await waitFor(() => expect(calls.map((c) => c.body)).toEqual([{ same: false, eventId: 110, others: [2, 4, 5] }]));
  });

  it.each([
    ['none takes a Different', [differs(1, { canDifferent: undefined }), differs(2, { canDifferent: undefined })]],
    ['one was answered Same', [look(1, { same: true }), differs(2)]],
  ])('%s: the filtered row offers no Different', async (_name, looks) => {
    movedCopies(looks);
    await live({ start: 'filtered' });
    expect(within(row(11)).queryByRole('button', { name: /^Different/ })).toBeNull();
  });
});

// Follow up holds 5, 4 and 6, in that order.
describe('closing several follow-ups (backlog 279)', () => {
  const box = (n: number) => within(row(n)).getByRole<HTMLInputElement>('checkbox');
  const all = (n: number) => screen.getByRole<HTMLInputElement>('checkbox', { name: `All ${n}` });
  const sends = () => calls.filter((c) => c.path.startsWith('/api/jobs/close'));
  const said = () => document.querySelector('[data-message-bar] span:not(.sr-only)')?.textContent;
  const pick = async (why: string) => { fireEvent.keyDown(screen.getByRole('combobox', { name: 'Reason for all of them' }), { key: 'Enter' }); fireEvent.click(await screen.findByRole('option', { name: why })); };
  let left: { id: number; done: boolean }[];
  let reads: number;
  let gate: Promise<void> | undefined;
  beforeEach(() => {
    left = []; reads = 0; gate = undefined;
    server.use(
      http.get('*/api/jobs', () => { reads++; return HttpResponse.json(data); }),
      http.post('*/api/jobs/close', async ({ request }) => {
        const body = await request.json() as { items: { id: number }[]; outcome: JobSummary['outcome'] };
        calls.push({ method: 'POST', path: '/api/jobs/close', body });
        await gate;
        if (fail?.test('/api/jobs/close')) return HttpResponse.json({ message: 'The disk is full.' }, { status: 500 });
        const closed = body.items.filter((i) => !left.some((l) => l.id === i.id)).map(({ id }) => ({ id, eventId: id * 100 }));
        for (const { id } of closed) { before.set(id, data.jobs.find((j) => j.id === id)!); change(id, { status: 'done', outcome: body.outcome, followUpOn: null }); }
        return HttpResponse.json({ closed, left });
      }),
      write('post', 'jobs/close/undo', (_id, b) => { const back = (b.items as { id: number }[]).map((i) => i.id).filter((id) => id !== 999); for (const id of back) change(id, before.get(id)!); return { back, left: [] }; }),
    );
  });
  const select = async (p: P = {}) => { const r = await live({ start: 'follow', ...p }); fireEvent.click(button('Select')); return r; };

  it('closing them all leaves the empty list and its heading', async () => {
    await select();
    fireEvent.click(all(3));
    button('Close 3').focus();
    fireEvent.click(button('Close 3'));
    const h = await screen.findByRole('heading', { name: 'No follow-ups due' });
    await waitFor(() => expect(document.activeElement).toBe(h));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('closes the ticked ones with one request and one list read, and one Undo brings them all back', async () => {
    await live({ start: 'follow' });
    expect(screen.getByText('3 due')).toBeTruthy();
    fireEvent.click(button('Select'));
    expect(button('Close').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(box(5)); fireEvent.click(box(6));
    expect([all(3).checked, all(3).indeterminate, screen.getByRole('status').textContent]).toEqual([false, true, '2 selected']);
    const was = reads;
    let open = () => undefined as void;
    gate = new Promise((r) => { open = r; });
    button('Close 2').focus();
    fireEvent.click(button('Close 2'));
    await waitFor(() => expect(ids()).toEqual([4])); // at the press: the answer is still out
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(row(4)));
    open();
    await waitFor(() => expect(said()).toBe('Closed 2 jobs: no reply.'));
    await gap();
    expect(reads - was).toBe(1);
    expect(sends()).toEqual([{ method: 'POST', path: '/api/jobs/close', body: { outcome: 'Abandoned', ending: 'noReply', items: [{ id: 5, from: 'screening', followUpOn: addDays(today, -9) }, { id: 6, from: 'ingested', followUpOn: today }] } }]);
    fireEvent.click(button('Undo'));
    await waitFor(() => expect(ids()).toEqual([5, 4, 6]));
    expect(sends()[1].body).toEqual({ outcome: 'Abandoned', ending: 'noReply', items: [{ id: 5, eventId: 500 }, { id: 6, eventId: 600 }] });
    await waitFor(() => expect(said()).toBe('2 jobs are back in Follow up.'));
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('All ticks and clears every one; the reason goes with the close, and is No reply again at the next start', async () => {
    await select();
    fireEvent.click(all(3));
    expect(button('Close 3')).toBeTruthy();
    fireEvent.click(all(3));
    fireEvent.click(box(4));
    await pick('They said no');
    fireEvent.click(button('Close 1'));
    await waitFor(() => expect(said()).toBe('Closed Co4: rejected.'));
    expect(sends()[0].body).toEqual({ outcome: 'Rejected', items: [{ id: 4, from: 'applied', followUpOn: addDays(today, -2) }] });
    await gap();
    fireEvent.click(button('Select'));
    expect(screen.getByRole('combobox').textContent).toBe('No reply');
  });

  it('a second press of Close sends nothing more', async () => {
    await select();
    fireEvent.click(box(4));
    const b = button('Close 1');
    fireEvent.click(b, { detail: 1 }); fireEvent.click(b, { detail: 2 });
    await waitFor(() => expect(said()).toContain('Closed Co4'));
    expect(sends()).toHaveLength(1);
  });

  it('a refused close puts the rows back, still ticked, with the reason; Try again sends them once more', async () => {
    await select();
    fail = /close$/;
    fireEvent.click(box(5)); fireEvent.click(box(4));
    await pick('I withdrew');
    fireEvent.click(button('Close 2'));
    await waitFor(() => expect(said()).toBe("Couldn't close 2 jobs. The disk is full."));
    await waitFor(() => expect(ids()).toEqual([5, 4, 6]));
    expect([box(5).checked, box(4).checked, box(6).checked, screen.getByRole('combobox').textContent]).toEqual([true, true, false, 'I withdrew']);
    fail = null;
    fireEvent.click(button('Try again'));
    await waitFor(() => expect(said()).toBe('Closed 2 jobs: I withdrew.'));
    expect(ids()).toEqual([6]);
  });

  it('Cancel and Escape leave Select, close nothing and take the failure away; a fresh Select has no ticks', async () => {
    await select();
    fail = /close$/;
    fireEvent.click(box(4));
    fireEvent.click(button('Close 1'));
    await screen.findByRole('button', { name: 'Try again' });
    await gap();
    fireEvent.click(button('Cancel'));
    await waitFor(() => expect(said()).toBeUndefined());
    await gap();
    fireEvent.click(button('Select'));
    expect(box(4).checked).toBe(false);
    fireEvent.keyDown(box(4), { key: 'Escape' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(sends()).toHaveLength(1);
  });

  it.each([
    [[{ id: 4, done: false }], 'Closed Co5: no reply. Co4 changed in another window and stays.'],
    [[{ id: 4, done: true }], 'Closed Co5: no reply. Co4 was already closed.'],
    [[{ id: 5, done: false }, { id: 4, done: false }], 'No job was closed. Co5 and 1 more changed in another window and stay.'],
  ])('what had changed meanwhile stays and is named: %j', async (stay, text) => {
    await select();
    left = stay;
    fireEvent.click(box(5)); fireEvent.click(box(4));
    fireEvent.click(button('Close 2'));
    await waitFor(() => expect(said()).toBe(text));
    await waitFor(() => expect(row(4)).toBeTruthy());
    expect(!!screen.queryByRole('button', { name: 'Undo' })).toBe(stay.length === 1);
  });

  it('a close refused after a new Select began is said, and leaves the new ticks and reason alone; Try again sends its own', async () => {
    await select();
    fail = /close$/;
    let open = () => undefined as void;
    gate = new Promise((r) => { open = r; });
    fireEvent.click(box(5));
    await pick('I withdrew');
    fireEvent.click(button('Close 1'));
    await gap();
    fireEvent.click(button('Select'));
    fireEvent.click(box(4));
    open();
    await waitFor(() => expect(said()).toBe("Couldn't close Co5. The disk is full."));
    await waitFor(() => expect(box(5).checked).toBe(false));
    expect([button('Close 1') && box(4).checked, screen.getByRole('combobox').textContent]).toEqual([true, 'No reply']);
    fireEvent.click(button('Try again'));
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1].body).toMatchObject({ ending: 'withdrew', items: [{ id: 5 }] });
  });

  it('refused after a new Select was left again: its own ticks and reason come back', async () => {
    await select();
    fail = /close$/;
    let open = () => undefined as void;
    gate = new Promise((r) => { open = r; });
    fireEvent.click(box(5));
    await pick('I withdrew');
    fireEvent.click(button('Close 1'));
    await gap();
    fireEvent.click(button('Select'));
    await gap();
    fireEvent.click(button('Cancel'));
    open();
    await waitFor(() => expect(box(5).checked).toBe(true));
    expect(screen.getByRole('combobox').textContent).toBe('I withdrew');
  });

  it('refused while on another list: the failure is still there on the way back', async () => {
    await select();
    fail = /close$/;
    let open = () => undefined as void;
    gate = new Promise((r) => { open = r; });
    fireEvent.click(box(5));
    fireEvent.click(button('Close 1'));
    fireEvent.click(button(/^To decide/));
    open();
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(button(/^Follow up \d/));
    expect(button('Try again')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a double tap on Select does not press the Cancel that takes its place', async () => {
    await live({ start: 'follow' });
    fireEvent.click(button('Select'), { detail: 1 }); fireEvent.click(button('Cancel'), { detail: 2 });
    expect(all(3)).toBeTruthy();
  });

  it('only those closed leave the list while it is read again', async () => {
    await select();
    left = [{ id: 6, done: false }];
    fireEvent.click(box(4)); fireEvent.click(box(6));
    server.use(http.get('*/api/jobs', () => new Promise<never>(() => undefined)));
    button('Close 2').focus();
    fireEvent.click(button('Close 2'));
    await waitFor(() => expect(said()).toContain('Closed Co4'));
    await waitFor(() => expect(ids()).toEqual([5, 6]));
  });

  it('Undo says which job had changed since', async () => {
    server.use(write('post', 'jobs/close/undo', () => { change(5, before.get(5)!); return { back: [5], left: [4] }; }));
    await select();
    fireEvent.click(box(5)); fireEvent.click(box(4));
    fireEvent.click(button('Close 2'));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(said()).toBe('Co5 is back in Follow up. Co4 has changed since.'));
  });

  it('a ticked job that leaves by itself is said and no longer counted; a new one comes unticked', async () => {
    const { qc } = await select();
    fireEvent.click(all(3));
    change(5, { followUpOn: addDays(today, 9) }); change(7, { followUpOn: today });
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await waitFor(() => expect(said()).toBe('Co5 left Follow up. 2 still selected.'));
    expect([button('Close 2') && box(7).checked, all(3).indeterminate]).toEqual([false, true]);
    fireEvent.click(button('Close 2'));
    await waitFor(() => expect((sends()[0].body as { items: { id: number }[] }).items.map((i) => i.id)).toEqual([4, 6]));
  });

  it('while selecting, a row opens nothing and has no bell or chat; other lists have no Select, and going to one ends it', async () => {
    const onOpen = vi.fn();
    await select({ onOpen });
    fireEvent.click(row(5)); fireEvent.keyDown(row(5), { key: 'Enter' });
    expect([onOpen.mock.calls.length, within(row(5)).queryAllByRole('button').length, row(5).tabIndex]).toEqual([0, 0, -1]);
    fireEvent.click(box(5));
    fireEvent.click(button(/^To decide/));
    expect(screen.queryByRole('button', { name: /^(Select|Cancel|Close)/ })).toBeNull();
    fireEvent.click(button(/^Follow up \d/));
    expect(button('Select')).toBeTruthy();
    fireEvent.click(row(5));
    expect(onOpen).toHaveBeenCalledWith(5);
  });

  it.each([[[], 1], [[{ id: 4, done: false }], 0]])('the open job, closed with others, gives way to one that was not (stayed: %j)', async (stay, moved) => {
    const go = vi.fn(), onPassedOpen = vi.fn(() => ({ go, reopen: () => () => undefined }));
    await select({ selectedId: 4, onPassedOpen });
    left = stay;
    fireEvent.click(box(5)); fireEvent.click(box(4));
    fireEvent.click(button('Close 2'));
    await waitFor(() => expect(said()).toContain('Closed'));
    expect(onPassedOpen).toHaveBeenCalledWith(4, new Set([5, 4]));
    expect(go).toHaveBeenCalledTimes(moved);
  });
});
