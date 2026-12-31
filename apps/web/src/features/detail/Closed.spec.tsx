import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { DAY, type ClosedEntry, type JobDetail } from '@jh/shared';
import { clock, shortDate } from '@/lib/format';
import { server } from '../../test/setup';
import { detail, openActions, openTab, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import type { Lists } from './ActionBar';

// The job page and a post that closed.
vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

// A fixed noon, local time: "today" and "2 days ago" are the same whenever and wherever this runs.
const NOW = new Date(2026, 11, 20, 12);
vi.setSystemTime(NOW);
const calls: { method: string; url: string; body: unknown }[] = [];
/** A path that is refused, and how. */
let refuse: Record<string, { status: number; body: object }> = {};
let queued: { queued: { jobId: number; runId: number }[]; skipped: { jobId: number; why: string }[] };
beforeEach(() => {
  vi.setSystemTime(NOW);
  calls.length = 0; refuse = {}; queued = { queued: [{ jobId: 1, runId: 7 }], skipped: [] };
  localStorage.clear(); vi.mocked(toast).mockClear(); vi.mocked(toast.error).mockClear();
  const rec = (answer: () => object) => async ({ request }: { request: Request }) => {
    const text = await request.text();
    const url = new URL(request.url).pathname.replace('/api/', '');
    calls.push({ method: request.method, url, body: text ? JSON.parse(text) : undefined });
    const no = refuse[url];
    return no ? HttpResponse.json(no.body, { status: no.status }) : HttpResponse.json(answer());
  };
  const ok = rec(() => ({ eventId: 41 }));
  server.use(
    http.patch('*/api/jobs/:id/status', ok), http.post('*/api/jobs/:id/status/undo', ok), http.post('*/api/jobs/rejected/ok', ok), http.post('*/api/jobs/rejected/ok/undo', ok),
    http.post('*/api/jobs/:id/move-back', ok), http.post('*/api/jobs/:id/move-back/undo', ok), http.post('*/api/apply', rec(() => queued)),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: true })),
  );
});
afterEach(cleanup);

const NOT_ACCEPTING = { code: 'not_accepting' as const, said: 'No longer accepting applications' };
const closing = (o: Partial<ClosedEntry> = {}): ClosedEntry => ({ jobId: 1, eventId: 55, at: new Date().toISOString(), reason: NOT_ACCEPTING, unseen: true, ...o });
const URL1 = 'https://www.linkedin.com/jobs/view/1';
const waiting = (o: Partial<JobDetail> = {}) => detail(1, { url: URL1, ...o });
/** As the server answers once the check has closed it. */
const closedDetail = (o: Partial<JobDetail> = {}) => waiting({ status: 'done', outcome: 'Abandoned', appMoved: true, ...o });
const lists = (c = closing(), o: Partial<Lists> = {}): Lists => ({ rejected: [], closed: [c], ...o });

const onOpenRun = vi.fn();
const mount = async (d: JobDetail, props: { lists?: Lists; closedUnder?: boolean; toDecide?: boolean; basics?: boolean; closedEveryHours?: null; onOpen?: (id: number) => void } = {}) => {
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
  const qc = testQueryClient(false);
  qc.setQueryData(['profile'], { apply: { basicsConfirmed: props.basics ?? true }, ...(props.closedEveryHours === null && { closedEveryHours: null }) });
  onOpenRun.mockClear();
  render(<QueryClientProvider client={qc}><DetailSheet id={1} lists={props.lists} closedUnder={props.closedUnder} toDecide={props.toDecide} onClose={vi.fn()} onOpenRun={onOpenRun} onOpen={props.onOpen} /></QueryClientProvider>);
  await screen.findByRole('toolbar', { name: 'Actions for Co1' });
  await waitFor(() => expect(qc.getQueryData(['apply'])).toBeTruthy());
  return qc;
};
const under = (o: Parameters<typeof mount>[1] = {}, d = waiting()) => mount(d, { lists: lists(), closedUnder: true, ...o });
const bar = () => screen.getByRole('toolbar', { name: 'Actions for Co1' });
const names = () => [...bar().querySelectorAll('[data-bar-row] button, [data-bar-row] a')].map((e) => e.getAttribute('aria-label')?.replace(/^Open post on .*/, 'Open post') ?? e.textContent!.replace(/[A-Z]$/, ''));
const press = (name: string) => fireEvent.click(within(bar()).getByRole('button', { name }));
const note = () => document.querySelector<HTMLElement>('[data-closed-note]');
const lines = () => [...note()!.querySelectorAll('p > *')].map((e) => e.textContent);
const facts = () => document.querySelector<HTMLElement>('[data-facts]')!;
const said = () => vi.mocked(toast).mock.calls.map((c) => c[0]);
const errors = () => vi.mocked(toast.error).mock.calls.map((c) => c[0]);
const undoOf = () => (vi.mocked(toast).mock.calls.at(-1)![1] as unknown as { undo: { said: string; run: () => Promise<unknown> } }).undo;
const run = () => act(async () => { await undoOf().run(); });
const sent = () => calls.map((c) => `${c.method} ${c.url}`);

describe('a closed job, filtered', () => {
  const filtered = (c = closing(), o: Partial<Lists> = {}) => mount(closedDetail(), { lists: lists(c, o) });

  it('says why and when in one calm note, and when it was filtered in the facts line', async () => {
    const at = new Date().toISOString();
    await filtered(closing({ at }));
    expect(lines()).toEqual(['Post closed.', 'LinkedIn: "No longer accepting applications".', `Checked today at ${clock(at)}.`]);
    expect(facts().textContent).toContain('Filtered today');
  });

  it('a closing of an earlier day is dated, not timed', async () => {
    const at = new Date(Date.now() - 3 * DAY).toISOString();
    await filtered(closing({ at, reason: { code: 'gone', status: 404 } }));
    expect(lines()).toEqual(['Post closed.', 'LinkedIn: page not found (404).', `Checked ${shortDate(at)}.`]);
    expect(facts().textContent).toContain(`Filtered ${shortDate(at)}`);
  });

  it('has Filtered\'s bar, and Keep out answers the closing', async () => {
    await filtered();
    expect(names()).toEqual(['Keep out', 'Open post', 'Move to Inbox']);
    press('Keep out');
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: 'jobs/rejected/ok', body: { items: [{ jobId: 1, eventId: 55 }] } }]));
    await waitFor(() => expect(said()).toEqual(['Co1 kept out. It stays in Finished.']));
    expect(undoOf().said).toBe('Co1 is back in Filtered.');
    await run();
    expect(calls.at(-1)).toEqual({ method: 'POST', url: 'jobs/rejected/ok/undo', body: { items: [{ jobId: 1, eventId: 55 }] } });
  });

  it('Move to Inbox moves the closing back, and its Undo filters it again', async () => {
    await filtered();
    press('Move to Inbox');
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: 'jobs/1/move-back', body: { eventId: 55 } }]));
    await waitFor(() => expect(said()).toEqual(['Co1 moved back to To decide.']));
    await run();
    expect(calls.at(-1)).toEqual({ method: 'POST', url: 'jobs/1/move-back/undo', body: { eventId: 41 } });
  });

  it('a closed job that also fell below the line answers the closing, and says nothing of the score', async () => {
    await filtered(closing(), { rejected: [{ jobId: 1, eventId: 5, score: 2, below: 6, refresh: false, at: '2026-12-01T00:00:00Z' }], line: 6 });
    expect(screen.queryByText(/below your line/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
    expect(screen.queryByText(/your line of/)).toBeNull();
    press('Keep out');
    await waitFor(() => expect(calls[0].body).toEqual({ items: [{ jobId: 1, eventId: 55 }] }));
  });

  it('another job\'s closing changes nothing here', async () => {
    await mount(waiting(), { lists: lists(closing({ jobId: 2 })), closedUnder: true });
    expect(note()).toBeNull();
    expect(names()).toContain('Pass');
  });
});

describe('a job read as done while the list still has it to decide', () => {
  it('with no entry for it anywhere, it is drawn as it waited', async () => {
    await mount(closedDetail(), { lists: { rejected: [] }, toDecide: true });
    expect(names()).toContain('Pass');
    expect(facts().textContent).not.toMatch(/Filtered|Set aside/);
    expect(note()).toBeNull();
  });

  it.each([
    ['its closing', lists()],
    ['a score entry', { rejected: [{ jobId: 1, eventId: 5, score: 2, below: 6, refresh: false, at: '2026-12-01T00:00:00Z' }] }],
    ['a copy entry', { rejected: [], duplicates: [{ jobId: 1, eventId: 6, matchJobId: 2, matchEventId: 4, confidence: 0.9, at: '2026-12-01T00:00:00Z' }] }],
  ])('with %s, it is drawn as done', async (_n, l) => {
    await mount(closedDetail(), { lists: l as Lists, toDecide: true });
    expect(facts().textContent).not.toContain('Added ');
  });
});

describe('a post that closed while the job was open', () => {
  it.each([['before', waiting()], ['after', closedDetail({ statusChangedAt: new Date().toISOString() })]])('keeps To decide\'s buttons and facts, %s the job is read again', async (_n, d) => {
    await under({}, d);
    expect(names()).toEqual(['Pass', 'Snooze for 1 day', 'Choose snooze time', 'Open post', 'I applied', 'Apply for me']);
    expect(lines()[0]).toBe('Post closed.');
    expect(facts().textContent).toContain('Added ');
    expect(facts().textContent).not.toMatch(/Filtered|Set aside|Post open/);
    expect(screen.queryByRole('button', { name: /reason/ })).toBeNull();
  });

  it('once read again, the facts line keeps the day it had while it waited', async () => {
    let now = waiting({ statusChangedAt: new Date(Date.now() - 5 * DAY).toISOString() });
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(now)));
    const qc = testQueryClient(false);
    const view = (p: { closedUnder?: boolean; lists?: Lists }) => <QueryClientProvider client={qc}><DetailSheet id={1} onClose={vi.fn()} {...p} /></QueryClientProvider>;
    const { rerender } = render(view({}));
    await screen.findByText('Added 5 days ago');
    // Moved and undone while it was open: it waits again, from another day.
    now = waiting({ statusChangedAt: new Date(Date.now() - 2 * DAY).toISOString() });
    await act(() => qc.invalidateQueries({ queryKey: ['job', 1] }));
    await screen.findByText('Added 2 days ago');
    now = closedDetail({ statusChangedAt: new Date().toISOString(), title: 'Read again' });
    rerender(view({ closedUnder: true, lists: lists() }));
    await act(() => qc.invalidateQueries({ queryKey: ['job', 1] }));
    await screen.findByRole('heading', { name: 'Read again' });
    expect(facts().textContent).toContain('Added 2 days ago');
  });

  it.each<[string, Partial<JobDetail>, string]>([
    ['moved back', { movedBack: true, statusChangedAt: NOW.toISOString() }, 'Moved back by you today'],
    ['woken', { wokeAt: NOW.toISOString(), statusChangedAt: new Date(NOW.getTime() - 5 * DAY).toISOString() }, 'Back from snooze today'],
  ])('once read again, the facts line of a job %s stays as it was', async (_n, was, line) => {
    let now = waiting(was);
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(now)));
    const qc = testQueryClient(false);
    const view = (p: { closedUnder?: boolean; lists?: Lists }) => <QueryClientProvider client={qc}><DetailSheet id={1} onClose={vi.fn()} {...p} /></QueryClientProvider>;
    const { rerender } = render(view({}));
    await screen.findByText(line);
    now = closedDetail({ statusChangedAt: new Date(NOW.getTime() - DAY).toISOString(), title: 'Read again' });
    rerender(view({ closedUnder: true, lists: lists() }));
    await act(() => qc.invalidateQueries({ queryKey: ['job', 1] }));
    await screen.findByRole('heading', { name: 'Read again' });
    expect(facts().textContent).toContain(line);
  });

  it('without having waited in To decide, it has Filtered\'s bar', async () => {
    await mount(closedDetail(), { lists: lists() });
    expect(names()).toEqual(['Keep out', 'Open post', 'Move to Inbox']);
  });

  it('a second Keep out or Pass is not sent while the first is out, also after leaving the job and coming back', async () => {
    let answer!: () => void;
    const out = new Promise<void>((r) => { answer = r; });
    server.use(http.post('*/api/jobs/rejected/ok', async () => { calls.push({ method: 'POST', url: 'jobs/rejected/ok', body: undefined }); await out; return HttpResponse.json({}); }));
    const past = () => act(() => new Promise((r) => setTimeout(r, 500))); // past the double-press gate
    await under();
    press('Pass');
    await past();
    press('Pass');
    cleanup();
    await mount(closedDetail(), { lists: lists() });
    press('Keep out');
    await past();
    expect(sent()).toEqual(['POST jobs/rejected/ok']);
    await act(async () => { answer(); });
    await waitFor(() => expect(said()).toHaveLength(1));
    await past();
    press('Keep out'); // answered: it sends again
    await waitFor(() => expect(sent()).toHaveLength(2));
  });

  it.each([
    ['shown closed', () => under(), 'ingested'],
    ['done, and the list not in yet', () => mount(closedDetail(), { lists: { rejected: [] }, toDecide: true }), 'ingested'],
    ['waiting, which the server may have closed since', () => mount(waiting(), { lists: { rejected: [] } }), 'ingested'],
    ['past To decide', () => mount(detail(1, { status: 'applied' }), { lists: { rejected: [] } }), undefined],
  ])('a follow-up set on a job %s says from where only when it shows in To decide', async (_n, open, from) => {
    server.use(http.patch('*/api/jobs/:id', async ({ request }) => { calls.push({ method: 'PATCH', url: 'jobs/1', body: await request.json() }); return HttpResponse.json({}); }));
    await open();
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Set follow-up' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^In 3 days/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect((calls[0].body as { from?: string }).from).toBe(from);
  });

  it('Pass is Keep out, and its Undo puts it in Filtered', async () => {
    await under();
    press('Pass');
    await waitFor(() => expect(said()).toEqual(['Co1 kept out. It stays in Finished.']));
    expect(calls).toEqual([{ method: 'POST', url: 'jobs/rejected/ok', body: { items: [{ jobId: 1, eventId: 55 }] } }]);
    expect(undoOf().said).toBe('Co1 is back in Filtered.');
    await run();
    expect(sent().at(-1)).toBe('POST jobs/rejected/ok/undo');
  });

  it.each([
    ['I applied', 'applied', 'Co1 marked applied.'],
    ['Snooze for 1 day', 'snoozed', expect.stringMatching(/^Co1 snoozed until \w{3}, \w{3} \d+, \d+:\d\d [AP]M\.$/)],
  ])('%s is the ordinary move from To decide, and its Undo says so', async (name, status, text) => {
    await under({}, closedDetail());
    press(name);
    await waitFor(() => expect(said()).toEqual([text]));
    expect(calls[0]).toMatchObject({ url: 'jobs/1/status', body: { status, from: 'ingested' } });
    expect(undoOf().said).toBe('Co1 is back in To decide.');
    await run();
    expect(calls.at(-1)).toEqual({ method: 'POST', url: 'jobs/1/status/undo', body: { eventId: 41 } });
  });

  it('another stage from "..." is said as any move', async () => {
    await under();
    const open = within(bar()).getByRole('button', { name: 'More actions for Co1' });
    fireEvent.pointerDown(open, { button: 0, ctrlKey: false });
    fireEvent.click(open);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Change stage or finish' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Screening' }));
    await waitFor(() => expect(said()).toEqual(['Moved Co1 to Screening.']));
    expect(calls[0]).toMatchObject({ url: 'jobs/1/status', body: { status: 'screening', from: 'ingested' } });
  });

  it.each(['I applied', 'Snooze for 1 day'])('%s with no closing has today\'s message', async (name) => {
    await mount(waiting(), { lists: { rejected: [] } });
    press(name);
    await waitFor(() => expect(said()).toEqual([expect.stringMatching(/^(Moved Co1 to Applied|Snoozed Co1 until .*)\.$/)]));
  });

  it('Apply for me moves it back first, then starts', async () => {
    await under();
    press('Apply for me');
    await waitFor(() => expect(onOpenRun).toHaveBeenCalledWith(7, 1));
    expect(calls).toEqual([{ method: 'POST', url: 'jobs/1/move-back', body: { eventId: 55 } }, { method: 'POST', url: 'apply', body: { ids: [1] } }]);
    expect(said()).toEqual([]);
    expect(errors()).toEqual([]);
  });

  it('a move back that is refused starts nothing', async () => {
    refuse['jobs/1/move-back'] = { status: 409, body: { message: 'Not listed any more.' } };
    await under();
    press('Apply for me');
    await waitFor(() => expect(errors()).toEqual(['Not listed any more.']));
    expect(sent()).toEqual(['POST jobs/1/move-back']);
  });

  it('a start that fails after the move back says both', async () => {
    refuse.apply = { status: 500, body: { message: 'The agent is off.' } };
    await under();
    press('Apply for me');
    await waitFor(() => expect(errors()).toEqual(['Co1 is back in To decide, but did not start. The agent is off.']));
    expect(sent()).toEqual(['POST jobs/1/move-back', 'POST apply']);
    expect(onOpenRun).not.toHaveBeenCalled();
  });

  it('a start that skips the job after the move back says why', async () => {
    queued = { queued: [], skipped: [{ jobId: 1, why: 'url-refused' }] };
    await under();
    press('Apply for me');
    await waitFor(() => expect(errors()).toEqual(["Co1 is back in To decide, but did not start: the agent doesn't open this job's link."]));
    expect(onOpenRun).not.toHaveBeenCalled();
  });

  it('with the basics unconfirmed, it moves back, says so, and asks for them', async () => {
    server.use(http.get('*/api/apply/basics', () => HttpResponse.json({ fullName: '', email: '', phone: '', city: '' })), http.get('*/api/profile', () => HttpResponse.json({ apply: {} })));
    await under({ basics: false });
    press('Apply for me');
    await waitFor(() => expect(said()).toEqual(['Co1 moved back to To decide.']));
    expect(document.querySelector('[data-basics]')).toBeTruthy();
    expect(sent()).toEqual(['POST jobs/1/move-back']);
  });
});

describe('what the last check of a waiting job said', () => {
  const today = new Date().toISOString();
  const old = new Date(Date.now() - 2 * DAY).toISOString();
  const line = () => facts().querySelector('[data-post-check]');

  it.each([
    [{ result: 'open' as const, at: today }, 'Post open, checked today', false],
    [{ result: 'open' as const, at: old }, `Post open, checked ${shortDate(old)}`, false],
    [{ result: 'signed_out' as const, at: today }, 'Not checked: LinkedIn is signed out', true],
    [{ result: 'blocked' as const, at: today }, 'Not checked: LinkedIn blocked it', false],
  ])('%o', async (postCheck, text, amber) => {
    await mount(waiting({ postCheck }));
    expect(line()!.textContent).toBe(text);
    expect(line()!.className.includes('text-mid')).toBe(amber);
  });

  it.each([
    ['never checked', waiting(), {}],
    ['a result this page does not know', waiting({ postCheck: { result: 'unsure' as never, at: today } }), {}],
    ['the check turned off', waiting({ postCheck: { result: 'open', at: today } }), { closedEveryHours: null }],
    ['not waiting in To decide', waiting({ status: 'applied', postCheck: { result: 'open', at: today } }), {}],
    ['closed since', waiting({ postCheck: { result: 'open', at: today } }), { lists: lists(), closedUnder: true }],
  ] as const)('nothing: %s', async (_n, d, props) => {
    await mount(d, props);
    expect(line()).toBeNull();
  });
});

describe('a job moved back after its post closed', () => {
  const at = '2026-11-03T12:00:00.000Z';
  const box = () => document.querySelector('[data-moved-back-note]');

  it('says what the site said, and that it is not checked again', async () => {
    await mount(waiting({ closedBefore: { reason: NOT_ACCEPTING, at } }));
    expect([...box()!.querySelectorAll('p > *')].map((e) => e.textContent)).toEqual([`LinkedIn said it closed on ${shortDate(at)}.`, 'You moved it back. Not checked again.']);
  });

  it.each([['today', 0], ['on its date', 3]])('the facts line says when it was moved back: %s', async (_n, days) => {
    const moved = new Date(Date.now() - days * DAY).toISOString();
    await mount(waiting({ closedBefore: { reason: NOT_ACCEPTING, at }, movedBack: true, statusChangedAt: moved }));
    expect(facts().textContent).toContain(`Moved back by you ${days ? shortDate(moved) : 'today'}`);
  });

  it('nothing for a job never closed', async () => {
    await mount(waiting());
    expect(box()).toBeNull();
  });
});

describe('a copy that is back because the post it copied closed', () => {
  const box = () => document.querySelector('[data-back-note]');
  const back = () => waiting({ backFrom: 9, statusChangedAt: new Date().toISOString() });

  it('says why it is back, and links to the closed job', async () => {
    await mount(back());
    expect([...box()!.querySelectorAll('p > *')].map((e) => e.textContent)).toEqual(['Back because the post it copied has closed.', 'See the closed post']);
    expect(facts().textContent).toContain('Back today');
    expect(facts().textContent).not.toContain('Added');
  });

  it('"See the closed post" opens the job it copied', async () => {
    const onOpen = vi.fn();
    await mount(back(), { onOpen });
    fireEvent.click(screen.getByRole('button', { name: 'See the closed post' }));
    expect(onOpen).toHaveBeenCalledWith(9);
  });

  it('the note is there while a step of the job has failed', async () => {
    const d = waiting({ backFrom: 9, status: 'initialized', error: { run: 'score', kind: 'unknown', message: 'x' } });
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
    const qc = testQueryClient(false);
    qc.setQueryData(['profile'], { apply: { basicsConfirmed: true } });
    render(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={vi.fn()} onOpenRun={onOpenRun} /></QueryClientProvider>);
    // Such a job may have no toolbar to wait for: wait for the box in its place.
    await waitFor(() => expect(box()).toBeTruthy());
    expect(box()!.textContent).toContain('Back because the post it copied has closed.');
  });

  it('nothing for a job that is not back', async () => {
    await mount(waiting());
    expect(box()).toBeNull();
  });

  it('its own post closing while it is open says that instead', async () => {
    await under({}, waiting({ backFrom: 9 }));
    expect(box()).toBeNull();
    expect(note()).toBeTruthy();
  });
});

it('another job here that the check closed is not one you set aside', async () => {
  const at = '2026-12-16T12:00:00.000Z';
  const other = { id: 9, company: 'Co1', companySource: 'post' as const, via: [], url: 'https://x.test/9', status: 'done' as const, archived: false, title: 'Designer', same: false, history: [{ kind: 'done' as const, outcome: 'Abandoned' as const, at, closed: true as const }] };
  await mount(waiting({ companyJobs: [other] }));
  await openTab(/^History/);
  expect(screen.getByText(`Post closed ${shortDate(at)}`)).toBeTruthy();
});

it('the timeline names the closing as the post\'s, not as a move of yours', async () => {
  await mount(closedDetail({ timeline: [{ fromStatus: 'ingested', toStatus: 'done', outcome: 'Abandoned', note: 'Post closed: No longer accepting applications.', at: '2026-11-03T12:00:00.000Z', closed: true }] }), { lists: lists() });
  await openTab(/^Progress/);
  expect(screen.getByText('Post closed: No longer accepting applications.')).toBeTruthy();
  expect(screen.queryByText(/Moved to Done/)).toBeNull();
});
