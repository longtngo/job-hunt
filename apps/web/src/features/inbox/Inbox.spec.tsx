import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { addDays, copy, DAY, daysSince, localDay, type JobsData, type JobSummary, type RejectedEntry } from '@jh/shared';
import { MessageBar } from '@/features/shell/MessageBar';
import { useJobs } from '@/api/hooks';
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
    job(17, { status: 'done', outcome: 'Rejected' }), job(18, { applying: { runId: 1, state: 'running' } }),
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
  return <Inbox jobs={jobs} all={q.data.jobs} list={list} onList={setList} rejected={q.data.rejected} duplicates={q.data.duplicates} line={q.data.line} noProfile={q.data.noProfile} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} {...p} />;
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

  it('a count above 999 reads "999+" and is spoken in full', () => {
    view(Array.from({ length: 1000 }, (_, i) => job(i + 1, { status: 'applied', followUpOn: today })));
    expect(within(button('Follow up 1000')).getByText('999+').getAttribute('aria-hidden')).toBe('true');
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
    data = { ...data, jobs: [filtered(1), filtered(2), filtered(3, { duplicateOf: { id: 9, company: 'Acme', companySource: 'post', via: [], url: 'https://x.test/9', status: 'ingested', archived: false, title: 'Engineer', history: [] } })],
      rejected: [entry(1, { rule: { id: 7, text: 'no C# roles', why: null, support: 3, movedBack: 1, min: 2, deleted: false } }), entry(2, { dealbreaker: 'no onsite' })], duplicates: [{ jobId: 3, eventId: 30, dupOf: 9, confidence: 94, at: ago(1) }] };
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
    ['a stopped apply run', { applying: { runId: 1, state: 'stopped' } }, 'Apply for me stopped'],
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

describe('the Filtered list', () => {
  it('Move to Inbox sends the move, and its Undo takes it back', async () => {
    await live({ start: 'filtered' });
    press('Move to Inbox: Co11');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/11/move-back', { eventId: 110 }], ['/api/jobs/11/move-back/undo', { eventId: 11000 }]]));
    expect(await screen.findByText(copy.rejected.undoBack('Co11'))).toBeTruthy();
  });

  it('Different job answers the copy, and its Undo names that move', async () => {
    data = { ...data, rejected: [], duplicates: [{ jobId: 11, eventId: 110, dupOf: 1, confidence: 90, at: ago(1) }] };
    await live({ start: 'filtered' });
    press('Different job: Co11');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/jobs/11/duplicate-answer', { same: false, eventId: 110 }], ['/api/jobs/11/duplicate-answer/undo', { eventId: 110 }]]));
  });

  it('a double press on a row\'s "Different job" answers one job, and leaves "Keep all out" enabled', async () => {
    data = { ...data, jobs: [...data.jobs, filtered(19)], rejected: [], duplicates: [11, 12, 19].map((jobId) => ({ jobId, eventId: jobId * 10, dupOf: 1, confidence: 90, at: ago(1) })) };
    server.use(write('post', 'jobs/:id/duplicate-answer', (id) => { data = { ...data, duplicates: data.duplicates!.filter((d) => d.jobId !== id) }; }));
    await live({ start: 'filtered' });
    fireEvent.click(button('Different job: Co11'), { detail: 1 });
    await waitFor(() => expect(ids()).not.toContain(11));
    await waitFor(() => expect(button('Keep all 2 out').getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(button('Different job: Co12'), { detail: 1 });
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

  it('a bulk start that queues nothing keeps Select on, with the ticks', async () => {
    const qc = testQueryClient();
    qc.setQueryData(['profile'], { apply: { basicsConfirmed: true } });
    server.use(http.post('*/api/apply', () => HttpResponse.json({ queued: [], skipped: [{ id: 2, why: 'open' }] })));
    await live({}, qc);
    press('Select');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Co2' }));
    press('Start 1');
    await screen.findByText(/couldn't start Co2/i);
    expect((screen.getByRole('checkbox', { name: 'Select Co2' }) as HTMLInputElement).checked).toBe(true);
  });

  it('a picked job that can no longer start is dropped from the start', async () => {
    const qc = testQueryClient();
    qc.setQueryData(['profile'], { apply: { basicsConfirmed: true } });
    await live({}, qc);
    press('Select');
    for (const n of [1, 2]) fireEvent.click(screen.getByRole('checkbox', { name: `Select Co${n}` }));
    change(2, { agentApplied: true });
    await act(async () => { await qc.refetchQueries({ queryKey: ['jobs'] }); });
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Select Co2' })).toBeNull());
    press('Start 1');
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ ids: [1] }));
  });

  it('the line keeps its place once shown: two passes that empty it do not move the rows up', async () => {
    data = { noProfile: false, line: 5, rejected: [], jobs: [job(1, { isNew: true, score: 9 }), job(2, { isNew: true, score: 8 }), job(3, { score: 7 })] };
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false })));
    await live({}, testQueryClient(false));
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
    ['a possible copy', { status: 'initialized', stopped: true }, false, 'Acme is in To decide, as a possible copy.'],
    ['still scoring', { status: 'ingested', progress: { step: 4, label: 'Scoring' } }, false, null],
    ['archived while still being read', { status: 'initialized', progress: { step: 1, label: 'Reading' }, archived: true }, false, null],
  ] as const)('the end of a read says where the job is: %s', async (_n, o, filteredOut, said) => {
    const qc = testQueryClient();
    qc.setQueryData(['jobs'], { ...data, jobs: [job(13, { company: 'Acme', status: 'initialized', progress: { step: 1, label: 'Reading' } })] });
    const onEnd = vi.fn();
    render(<MessageBar />);
    act(() => sayWhenRead(qc, 13, 'x.test/13', noop, onEnd));
    act(() => { qc.setQueryData(['jobs'], { ...data, rejected: filteredOut ? [entry(13)] : [], jobs: [job(13, { company: 'Acme', ...o })] }); });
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

  it('with Apply for me on: Select, then Start in the list\'s order; a refusal is named beside the count', async () => {
    const qc = testQueryClient();
    qc.setQueryData(['profile'], { apply: { basicsConfirmed: true } });
    await live({}, qc);
    press('Select');
    for (const n of [1, 2, 6]) fireEvent.click(screen.getByRole('checkbox', { name: `Select Co${n}` }));
    expect(screen.queryByRole('checkbox', { name: 'Select Co3' })).toBeNull();
    press('Start 3');
    expect(await screen.findByText("Queued 1; couldn't start Co6: the agent is already applying for this job.", { exact: false })).toBeTruthy();
    expect(calls.at(-1)!.body).toEqual({ ids: [2, 6, 1] });
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  });

  it('Cancel ends Select and sends nothing; basics never confirmed are asked for first', async () => {
    await live();
    press('Select');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Co1' }));
    press('Start 1');
    expect(document.querySelector('[data-basics]')).toBeTruthy();
    press('Cancel');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(document.querySelector('[data-basics]')).toBeNull();
    expect(calls.filter((c) => c.path === '/api/apply')).toEqual([]);
  });

  it('off: no Select, and the stopped run is not named', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false })));
    data = { ...data, jobs: [job(1, { applying: { runId: 1, state: 'stopped' } }), job(2)] };
    await live({}, testQueryClient(false));
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
    expect(line(1)).toContain('Berlin');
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
