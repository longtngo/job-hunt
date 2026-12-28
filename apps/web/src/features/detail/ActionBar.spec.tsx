import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { toast, type MessageBox } from '@/lib/messages';
import type { JobDetail, OtherPost } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, openActions, openTab, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import { resetRemoved } from './other-posts';
import type { Lists } from './ActionBar';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const calls: { method: string; url: string; body: unknown }[] = [];
// As a press reaches a menu's button: the desktop menu opens on the press, the phone layout's sheet on the click.
const press = (el: HTMLElement) => { fireEvent.pointerDown(el, { button: 0, ctrlKey: false }); if (el.getAttribute('aria-haspopup') === 'menu') fireEvent.click(el); };
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const phone = (on: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: on, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
const applyRead = (enabled: boolean) => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled })));

beforeEach(() => {
  calls.length = 0; localStorage.clear(); vi.mocked(toast).mockClear();
  const rec = async ({ request }: { request: Request }) => {
    const text = await request.text();
    calls.push({ method: request.method, url: new URL(request.url).pathname.replace('/api/', ''), body: text ? JSON.parse(text) : undefined });
    return HttpResponse.json({ eventId: 41 });
  };
  server.use(
    http.patch('*/api/jobs/:id', rec), http.patch('*/api/jobs/:id/status', rec), http.patch('*/api/jobs/:id/status/note', rec),
    http.post('*/api/jobs/:id/status/undo', rec), http.post('*/api/jobs/rejected/ok', rec), http.post('*/api/jobs/:id/move-back', rec),
    http.post('*/api/jobs/:id/same', rec), http.post('*/api/jobs/:id/not-duplicate', rec), http.post('*/api/jobs/:id/duplicate-answer', rec),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
  );
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const other = { id: 9, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.test/9', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
const LOW = { jobId: 1, eventId: 5, score: 2, below: 6, refresh: false, at: '2026-12-01T00:00:00Z' };
const COPY = { jobId: 1, eventId: 6, dupOf: 9, confidence: 94, at: '2026-12-01T00:00:00Z' };

const mount = async (d: JobDetail, { lists, apply = false }: { lists?: Lists; apply?: boolean } = {}) => {
  applyRead(apply);
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
  const qc = testQueryClient(false);
  render(<QueryClientProvider client={qc}><DetailSheet id={d.id} lists={lists} onClose={vi.fn()} /></QueryClientProvider>);
  await screen.findByRole('toolbar', { name: `Actions for ${d.company}` });
  await waitFor(() => expect(qc.getQueryData(['apply'])).toBeTruthy());
};
const bar = () => screen.getByRole('toolbar', { name: /^Actions for/ });
/** A control's name as spoken: its label, else its text without what is hidden from screen readers. Open post's label names the site,
 * which its own tests below assert in full. */
const nameOf = (e: Element) => {
  if (e.getAttribute('aria-label')) return e.getAttribute('aria-label')!.replace(/^Open post on .*/, 'Open post');
  const c = e.cloneNode(true) as Element;
  c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove());
  return c.textContent!;
};
const controls = () => [...bar().querySelectorAll('button, a')];
const textOf = (e: Element) => { const c = e.cloneNode(true) as Element; c.querySelectorAll('kbd').forEach((x) => x.remove()); return c.textContent!; };
const TOOLS = /^(Ask about |More actions for |Close$)/;
const placeButtons = () => controls().filter((e) => !TOOLS.test(nameOf(e)));
const main = () => controls().filter((e) => /(^| )bg-primary( |$)/.test(e.className)).map(nameOf);

/** The "..." menu with each submenu opened in turn: entry -> its items (null for a plain entry). */
const menuTree = async () => {
  const m = await openActions();
  const items = () => within(m).getAllByRole('menuitem');
  const tree: Record<string, string[] | null> = {};
  for (const name of items().map(textOf)) {
    const it = items().find((i) => textOf(i) === name)!;
    if (!it.querySelector('.lucide-chevron-right')) { tree[name] = null; continue; }
    fireEvent.click(it);
    tree[name] = items().map(textOf).filter((t) => t !== 'Back');
    fireEvent.click(within(m).getByRole('menuitem', { name: 'Back' }));
  }
  fireEvent.keyDown(m, { key: 'Escape' });
  return tree;
};

const STAGES = ['Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation'];
const ENDS = ['Finish: accepted', 'Finish: rejected', 'Finish: no reply', 'Finish: I withdrew'];
const RUNS = ['Read the post again', 'Research the company again', 'Score again'];
const SNOOZE = [expect.stringMatching(/^1 hour|^1h/), expect.anything(), expect.anything(), expect.anything(), expect.anything(), 'Pick a date and time…', 'Until I bring it back'];
const FOLLOW = [expect.stringMatching(/^In 3 days/), expect.stringMatching(/^In 1 week/), expect.stringMatching(/^In 2 weeks/), 'Pick a date…'];

interface Row {
  name: string; d: JobDetail; lists?: Lists;
  wide: string[]; narrow: string[]; main: string | null;
  menu: string[]; narrowMenu?: string[];
  /** With Apply for me on, where it differs. */
  on?: { wide: string[]; narrow: string[]; main: string; narrowMenu: string[] };
}
const ROWS: Row[] = [
  {
    name: 'to decide', d: detail(1),
    wide: ['Pass', 'Snooze for 1 day', 'Choose snooze time', 'Set a follow-up', 'Open post', 'I applied'], narrow: ['Pass', 'Snooze', 'Set a follow-up', 'Open post', 'I applied'], main: 'I applied',
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Archive'],
    on: { wide: ['Pass', 'Snooze for 1 day', 'Choose snooze time', 'Set a follow-up', 'Open post', 'I applied', 'Apply for me'], narrow: ['Pass', 'Snooze', 'I applied', 'Apply for me'], main: 'Apply for me', narrowMenu: ['Open post', 'Ask about this job', 'Set a follow-up', 'Change stage or finish', ...RUNS, 'Archive'] },
  },
  {
    name: 'follow-up due', d: detail(1, { status: 'applied', followUpOn: '2000-01-02' }),
    wide: ['No reply, close', 'Follow up in 1 week', 'Follow up at another time', 'Open post', 'They replied'], narrow: ['No reply, close', 'Follow up in 1 week', 'They replied'], main: 'They replied',
    menu: ['Ask about this job', 'Snooze', 'Change stage or finish', ...RUNS, 'Archive'],
    narrowMenu: ['Open post', 'Ask about this job', 'Follow up Jan 2', 'Snooze', 'Change stage or finish', ...RUNS, 'Archive'],
  },
  {
    name: 'in a stage', d: detail(1, { status: 'screening' }),
    wide: ['Stage: Screening. Change', 'Set a follow-up', 'Open post'], narrow: ['Stage: Screening. Change', 'Set a follow-up', 'Open post'], main: null,
    menu: ['Ask about this job', 'Snooze', ...RUNS, 'Archive'],
  },
  {
    name: 'snoozed', d: detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: '2099-01-01T10:00:00Z' }),
    wide: ['Change date', 'Open post', 'Move back to Applied'], narrow: ['Change date', 'Open post', 'Move back to Applied'], main: 'Move back to Applied',
    menu: ['Ask about this job', 'Set a follow-up', 'Change stage or finish', ...RUNS, 'Archive'],
  },
  {
    name: 'filtered, low score', d: detail(1, { status: 'done', outcome: 'Abandoned', appMoved: true, score: 2 }), lists: { rejected: [LOW] },
    wide: ['Keep out', 'Open post', 'Move to Inbox'], narrow: ['Keep out', 'Open post', 'Move to Inbox'], main: 'Move to Inbox',
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Archive'],
  },
  {
    name: 'a waiting copy', d: detail(1, { status: 'initialized', duplicateOf: other, stopped: true, score: null, scoreDetail: null }),
    wide: ['Same job', 'Open post', 'Different job'], narrow: ['Same job', 'Open post', 'Different job'], main: 'Different job',
    menu: ['Ask about this job', 'Set a follow-up', 'Change stage or finish', 'Archive'],
  },
  {
    name: 'a copy the app filtered', d: detail(1, { status: 'done', outcome: 'Abandoned', appMoved: true, duplicateOf: other, moved: { eventId: 6, confidence: 94 }, score: null, scoreDetail: null }), lists: { rejected: [], duplicates: [COPY] },
    wide: ['Same job', 'Open post', 'Different job'], narrow: ['Same job', 'Open post', 'Different job'], main: 'Different job',
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Archive'],
  },
  {
    name: 'finished', d: detail(1, { status: 'done', outcome: 'Rejected', ended: 'rejected' }),
    wide: ['Open post', 'Move back to Inbox'], narrow: ['Open post', 'Move back to Inbox'], main: null,
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Archive'],
  },
];

describe.each(ROWS)('the bar: $name', (row) => {
  it.each([['wide', false], ['wide', true], ['narrow', false], ['narrow', true]] as const)('%s, Apply for me %s: its buttons, one filled at most, and the rest in "..."', async (size, apply) => {
    phone(size === 'narrow');
    await mount(row.d, { lists: row.lists, apply });
    const on = apply ? row.on : undefined;
    const want = on?.[size] ?? row[size];
    await waitFor(() => expect(placeButtons().map(nameOf)).toEqual(want));
    const filled = on?.main ?? row.main;
    expect(main()).toEqual(filled ? [filled] : []);
    // The chat button and "..." are in the bar when wide, in the job's top line in the phone layout.
    expect(screen.getByRole('button', { name: 'Ask about Co1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(Object.keys(await menuTree())).toEqual(size === 'wide' ? row.menu : (on?.narrowMenu ?? row.narrowMenu ?? row.menu));
  });
});

describe('the submenus hold what the old header held', () => {
  it.each([
    ['to decide', detail(1), { 'Change stage or finish': STAGES }],
    ['follow-up due', detail(1, { status: 'applied', followUpOn: '2000-01-02' }), { Snooze: SNOOZE, 'Change stage or finish': [...STAGES.slice(1), ...ENDS] }],
    ['snoozed', detail(1, { status: 'snoozed', snoozedFrom: 'applied' }), { 'Set a follow-up': FOLLOW, 'Change stage or finish': ['Appliedwhere it was', ...STAGES.slice(1), 'Back to Inbox', ...ENDS] }],
    ['finished', detail(1, { status: 'done', outcome: 'Rejected' }), { 'Change stage or finish': [...STAGES, 'Back to Inboxclears the outcome'] }],
  ] as const)('%s', async (_n, d, subs) => {
    await mount(d);
    const tree = await menuTree();
    for (const [name, items] of Object.entries(subs)) expect(tree[name], name).toEqual(items);
  });

  it('a follow-up due: "They replied" offers the later stages and the no', async () => {
    await mount(detail(1, { status: 'applied', followUpOn: '2000-01-02' }));
    press(screen.getByRole('button', { name: 'They replied' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Moving to screening', 'Moving to interviewing', 'They made an offer', 'They said no']);
  });
});

const boxOf = () => (vi.mocked(toast).mock.calls[0][1] as unknown as { box: MessageBox }).box;
/** Enter in the message's box: the words are sent, then it is said. */
const send = async (text: string) => { const said = await act(() => boxOf().send(text)); act(() => said(false)); };
const stage = async (item: string) => { press(screen.getByRole('button', { name: /^Stage: / })); fireEvent.click(await screen.findByRole('menuitem', { name: item })); };

describe('finishing acts at once, with no dialog', () => {
  // As after "Pass" moved on: the job now on screen has Snooze, and a second Enter must not press it.
  it.each([
    ['Finish: accepted', { outcome: 'Accepted' }, 'Add a note (optional)', 'Finished Co1: accepted.'],
    ['Finish: rejected', { outcome: 'Rejected' }, 'Add a note (optional)', 'Finished Co1: rejected.'],
    ['Finish: no reply', { outcome: 'Abandoned', ending: 'noReply' }, 'Add a note (optional)', 'Finished Co1: no reply.'],
    ['Finish: I withdrew', { outcome: 'Abandoned', ending: 'withdrew' }, 'Why? (optional)', 'Finished Co1: I withdrew.'],
  ])('%s writes the status, outcome and ending, and the message asks "%s"', async (item, body, asks, text) => {
    await mount(detail(1, { status: 'screening' }));
    await stage(item);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: 'jobs/1/status', body: { status: 'done', from: 'screening', ...body } }]));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    expect([vi.mocked(toast).mock.calls[0][0], boxOf().placeholder]).toEqual([text, asks]);
    // The server holds the note from the save on, which is what its Undo looks for.
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'done', doneMove: { eventId: 41, note: 'the team moved on' } }))));
    // The note goes to the move just made.
    await send('the team moved on');
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: 'jobs/1/status/note', body: { eventId: 41, note: 'the team moved on' } });
    expect(vi.mocked(toast).mock.calls[1][0]).toBe(asks.startsWith('Why') ? 'Reason saved.' : 'Note saved.');
    // Its Undo takes back the note alone, never the finish.
    act(() => { (vi.mocked(toast).mock.calls[1][1] as unknown as { undo: { run: () => void } }).undo.run(); });
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: 'jobs/1/status/note', body: { eventId: 41, note: '' } }));
    expect(calls.filter((c) => c.url.endsWith('/undo'))).toEqual([]);
    expect(calls.filter((c) => c.url === 'jobs/1/status')).toHaveLength(1);
  });

  it.each([
    ['Pass', detail(1), () => fireEvent.click(screen.getByRole('button', { name: 'Pass' })), { status: 'done', from: 'ingested', outcome: 'Abandoned' }, 'Why? (optional)'],
    ['No reply, close', detail(1, { status: 'applied', followUpOn: '2000-01-02' }), () => fireEvent.click(screen.getByRole('button', { name: 'No reply, close' })), { status: 'done', from: 'applied', outcome: 'Abandoned', ending: 'noReply' }, 'Add a note (optional)'],
    ['They said no', detail(1, { status: 'applied', followUpOn: '2000-01-02' }), async () => { press(screen.getByRole('button', { name: 'They replied' })); fireEvent.click(await screen.findByRole('menuitem', { name: 'They said no' })); }, { status: 'done', from: 'applied', outcome: 'Rejected' }, 'Add a note (optional)'],
  ])('%s', async (_n, d, go, body, asks) => {
    await mount(d);
    await go();
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: 'jobs/1/status', body }]));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    expect(boxOf().placeholder).toBe(asks);
  });

  it('the header says the reason on every tab, or offers to add one, and never the word the app wrote on a "Same job" move', async () => {
    await mount(detail(1, { status: 'done', outcome: 'Abandoned', ended: 'withdrew', doneMove: { eventId: 8, note: 'another offer' } }));
    for (const tab of [/^Why/, /^Job post/, /^Progress/]) {
      await openTab(tab);
      expect(screen.getByText('Your reason: another offer').closest('[role="tabpanel"]')).toBeNull();
    }
    expect(screen.getAllByRole('button', { name: 'Change the reason' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Change the reason' }));
    const box = await screen.findByRole('dialog', { name: 'Reason for Co1' });
    expect((within(box).getByRole('textbox') as HTMLTextAreaElement).value).toBe('another offer');
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'x' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    expect(calls).toEqual([]);
    cleanup();
    await mount(detail(1, { status: 'done', outcome: 'Abandoned', ended: 'passed', doneMove: { eventId: 8, note: 'duplicate' } }));
    expect(screen.getByRole('button', { name: 'Add a reason' }).closest('[role="tabpanel"]')).toBeNull();
    expect(screen.queryByText(/duplicate/)).toBeNull();
  });

  it('a note the server refuses stays in the box with the reason', async () => {
    server.use(http.patch('*/api/jobs/:id/status/note', () => HttpResponse.json({ message: 'This job has moved since you opened it.' }, { status: 409 })));
    await mount(detail(1, { status: 'done', outcome: 'Rejected', ended: 'rejected', doneMove: { eventId: 8, note: null } }));
    await openTab(/^Progress/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }));
    const box = await screen.findByRole('dialog', { name: 'Note for Co1' });
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'kept' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    expect((await within(box).findByRole('alert')).textContent).toBe('This job has moved since you opened it.');
    expect((within(box).getByRole('textbox') as HTMLTextAreaElement).value).toBe('kept');
  });
});

describe('the answers on a job the app put aside', () => {
  const click = async (d: JobDetail, lists: Lists | undefined, name: string) => { await mount(d, { lists }); fireEvent.click(screen.getByRole('button', { name })); await waitFor(() => expect(calls).toHaveLength(1)); return calls[0]; };
  const [, , , , low, waiting, moved] = ROWS;

  const icon = (name: string, cls: string) => expect(screen.getByRole('button', { name }).querySelector(`svg.lucide-${cls}`)).toBeTruthy();

  it('each answer has its icon beside the words', async () => {
    await mount(low.d, { lists: low.lists });
    icon('Keep out', 'trash-2');
    icon('Move to Inbox', 'undo-2');
    cleanup();
    await mount(moved.d, { lists: moved.lists });
    icon('Different job', 'undo-2');
  });

  it('Keep out confirms the dismissal; Move to Inbox moves it back', async () => {
    expect(await click(low.d, low.lists, 'Keep out')).toEqual({ method: 'POST', url: 'jobs/rejected/ok', body: { items: [{ jobId: 1, eventId: 5 }] } });
    calls.length = 0; cleanup();
    expect(await click(low.d, low.lists, 'Move to Inbox')).toEqual({ method: 'POST', url: 'jobs/1/move-back', body: { eventId: 5 } });
  });

  it('a waiting copy: Same job and Different job', async () => {
    expect(await click(waiting.d, undefined, 'Same job')).toEqual({ method: 'POST', url: 'jobs/1/same', body: undefined });
    calls.length = 0; cleanup();
    expect(await click(waiting.d, undefined, 'Different job')).toEqual({ method: 'POST', url: 'jobs/1/not-duplicate', body: undefined });
  });

  it('a copy the app filtered: Same job agrees, Different job answers the move', async () => {
    expect(await click(moved.d, moved.lists, 'Same job')).toEqual({ method: 'POST', url: 'jobs/rejected/ok', body: { items: [{ jobId: 1, eventId: 6, same: true }] } });
    calls.length = 0; cleanup();
    expect(await click(moved.d, moved.lists, 'Different job')).toEqual({ method: 'POST', url: 'jobs/1/duplicate-answer', body: { same: false, eventId: 6 } });
  });
});

it('a second press within 350 ms, on the next job\'s button, does nothing', async () => {
  server.use(http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))));
  const Host = () => { const [id, setId] = useState(1); return <><button onClick={() => setId(2)}>next</button><DetailSheet id={id} onClose={vi.fn()} /></>; };
  render(<QueryClientProvider client={testQueryClient()}><Host /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Pass' }));
  fireEvent.click(screen.getByText('next'));
  await screen.findByRole('toolbar', { name: 'Actions for Co2' });
  const pass = screen.getByRole('button', { name: 'Pass' });
  fireEvent.click(pass);
  await wait(50);
  expect(calls.map((c) => c.url)).toEqual(['jobs/1/status']);
  await wait(350);
  fireEvent.click(pass);
  await waitFor(() => expect(calls.map((c) => c.url)).toEqual(['jobs/1/status', 'jobs/2/status']));
});

it('the tabs carry their marks: research failed, rounds, other jobs', async () => {
  await mount(detail(1, { status: 'applied', error: { run: 'research', kind: 'ai_timeout', message: 'x' }, companyJobs: [{ ...other, same: false }] }));
  expect(screen.getByRole('tab', { name: 'Company, research failed' }).getAttribute('title')).toBe('Research failed');
  expect(screen.getByRole('tab', { name: 'History 1' })).toBeTruthy();
});

// Fix round 1. `serve`: the detail follows the writes, as the real server's does.
const serve = async (start: JobDetail, props: { lists?: Lists; onClose?: () => void; answer?: (cur: JobDetail, body: Record<string, unknown>) => Partial<JobDetail> } = {}) => {
  let cur = start;
  server.use(
    http.get('*/api/jobs/:id', () => HttpResponse.json(cur)),
    http.patch('*/api/jobs/:id', async ({ request }) => { const b = await request.json() as Partial<JobDetail>; calls.push({ method: 'PATCH', url: 'jobs/1', body: b }); cur = { ...cur, ...b, ...(b.followUpOn === null && { followUpReason: null }) }; return HttpResponse.json({}); }),
    http.patch('*/api/jobs/:id/status', async ({ request }) => {
      const b = await request.json() as Record<string, unknown>; calls.push({ method: 'PATCH', url: 'jobs/1/status', body: b });
      cur = { ...cur, ...props.answer?.(cur, b) };
      return HttpResponse.json({ eventId: cur.status === 'snoozed' && b.status === 'snoozed' ? null : 41 });
    }),
  );
  applyRead(false);
  const qc = testQueryClient(false);
  render(<QueryClientProvider client={qc}><DetailSheet id={start.id} lists={props.lists} onClose={props.onClose ?? vi.fn()} /></QueryClientProvider>);
  await screen.findByRole('toolbar', { name: `Actions for ${start.company}` });
  return { qc, set: (o: Partial<JobDetail>) => { cur = { ...cur, ...o }; } };
};
const panel = () => document.querySelector<HTMLElement>('[data-job-host]')!;
const lastToast = (): [string, { undo?: { run: () => void } }] => vi.mocked(toast).mock.calls.at(-1) as never;
const undoToast = () => act(async () => { lastToast()[1].undo!.run(); });
const named = (name: string | RegExp) => screen.getByRole('button', { name });
const focused = (el: () => Element) => waitFor(() => expect(document.activeElement).toBe(el()));
const menuItem = async (opener: HTMLElement, name: string | RegExp) => { press(opener); fireEvent.click(await screen.findByRole('menuitem', { name })); };

describe('focus moves only for a control that went away while it had it', () => {
  it('a refetch after the user left the bar moves nothing', async () => {
    const s = await serve(detail(1));
    named('Snooze for 1 day').focus();
    act(() => panel().focus()); // a click on the job's text
    s.set({ status: 'applied' }); // the refetch swaps every button
    await act(() => s.qc.invalidateQueries());
    await screen.findByRole('button', { name: 'Stage: Applied. Change' });
    expect(document.activeElement).toBe(panel());
  });

  it('a refetch that removes the focused button moves to the heading, not to the button in its place', async () => {
    const s = await serve(detail(1));
    named('Snooze for 1 day').focus();
    s.set({ status: 'applied' });
    await act(() => s.qc.invalidateQueries());
    await focused(() => screen.getByRole('heading', { level: 2 }));
  });

  it.each(['Cancel', 'Escape'])('the follow-up date dialog closed by %s gives focus back to the bell', async (how) => {
    await serve(detail(1));
    named('Set a follow-up').focus();
    await menuItem(named('Set a follow-up'), 'Pick a date…');
    const box = await screen.findByRole('dialog', { name: /^Follow up with/ });
    if (how === 'Cancel') fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    else fireEvent.keyDown(box, { key: 'Escape' });
    await focused(() => named('Set a follow-up'));
  });

  it('Undo of a follow-up puts the day and the reason back, and focus on the heading', async () => {
    await serve(detail(1, { followUpOn: '2099-01-02', followUpReason: 'ask Sam' }));
    await menuItem(named(/^Follow up .*Change$/), 'No follow-up');
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    act(() => panel().focus());
    await undoToast();
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ followUpOn: '2099-01-02', followUpReason: 'ask Sam', from: 'ingested' }));
    await focused(() => screen.getByRole('heading', { level: 2 }));
  });

  it('a follow-up date picked in the dialog says so, with an Undo to the old one', async () => {
    await serve(detail(1, { followUpOn: '2099-01-02', followUpReason: 'ask Sam' }));
    await menuItem(named(/^Follow up .*Change$/), 'Pick a date…');
    fireEvent.change(await screen.findByLabelText('Date'), { target: { value: '2099-02-03' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(lastToast()?.[0]).toBe('Follow up with Co1 on Tue, Feb 3.'));
    await undoToast();
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ followUpOn: '2099-01-02', from: 'ingested' })); // the reason never changed
  });

  it('a new date for a snoozed job says so, with an Undo to the old one', async () => {
    await serve(detail(1, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: '2099-01-01T10:00:00.000Z' }), { answer: (cur, b) => ({ snoozeUntil: (b.snoozeUntil as string) ?? cur.snoozeUntil }) });
    await menuItem(named('Change date'), /^1 hour/);
    await waitFor(() => expect(lastToast()?.[0]).toMatch(/^Snoozed Co1 until /));
    await undoToast();
    await waitFor(() => expect(calls.at(-1)!.body).toMatchObject({ status: 'snoozed', snoozeUntil: '2099-01-01T10:00:00.000Z' }));
  });

  const redate = async (old: string) => {
    const s = await serve(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: old }), { answer: (cur, b) => ({ snoozeUntil: (b.snoozeUntil as string) ?? cur.snoozeUntil }) });
    await menuItem(named('Change date'), /^1 hour/);
    await waitFor(() => expect(lastToast()?.[0]).toMatch(/^Snoozed Co1 until /));
    return s;
  };

  it('Undo of a new date whose old time has passed brings the job back awake where it was, and says so', async () => {
    await redate('2020-01-01T10:00:00.000Z');
    await expect(lastToast()![1].undo!.run()).resolves.toBe('The old wake time has passed: Co1 is back in Applied.');
    expect(calls.at(-1)!.body).toMatchObject({ status: 'applied', from: 'snoozed' });
  });

  it('Undo of a new date leaves focus on the heading, not on Change date', async () => {
    await redate('2099-01-01T10:00:00.000Z');
    act(() => panel().focus());
    await undoToast();
    await focused(() => screen.getByRole('heading', { level: 2 }));
  });

  it('Undo of an answer leaves focus on the heading, not on the Snooze the answer had brought', async () => {
    localStorage.setItem('jh.afterMove', '"stay"'); // the job stays on screen: no reopen puts focus
    const lists = { rejected: [LOW] };
    const s = await serve(detail(1, { status: 'done', outcome: 'Abandoned', appMoved: true, score: 2 }), { lists });
    fireEvent.click(named('Move to Inbox'));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    s.set({ status: 'ingested', outcome: null, appMoved: undefined });
    lists.rejected.length = 0;
    await act(() => s.qc.invalidateQueries());
    await screen.findByRole('button', { name: 'Snooze for 1 day' });
    act(() => panel().focus());
    // Held: at the answer the bar still shows the Inbox's buttons.
    server.use(http.post('*/api/jobs/rejected/ok/undo', () => HttpResponse.json({})), http.post('*/api/jobs/:id/move-back/undo', () => HttpResponse.json({})));
    await undoToast();
    await focused(() => screen.getByRole('heading', { level: 2 }));
  });

  it('Undo of a new date writes nothing once the date was changed since', async () => {
    const s = await redate('2099-01-01T10:00:00.000Z');
    s.set({ snoozeUntil: '2099-05-05T10:00:00.000Z' });
    const before = calls.length;
    await expect(lastToast()![1].undo!.run()).rejects.toThrow('It has changed since.');
    expect(calls).toHaveLength(before);
  });

  it('Undo of a follow-up writes nothing once it was changed since', async () => {
    const s = await serve(detail(1, { followUpOn: '2099-01-02' }));
    await menuItem(named(/^Follow up .*Change$/), 'No follow-up');
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    s.set({ followUpOn: '2099-03-03' });
    const before = calls.length;
    await expect(lastToast()![1].undo!.run()).rejects.toThrow('It has changed since.');
    expect(calls).toHaveLength(before);
  });
});

describe('the note box', () => {
  const rejected = detail(1, { status: 'done', outcome: 'Rejected', ended: 'rejected', doneMove: { eventId: 8, note: null } });
  const open = async () => {
    await serve(rejected);
    await openTab(/^Progress/);
    named('Add a note').focus();
    fireEvent.click(named('Add a note'));
    return screen.findByRole('dialog', { name: 'Note for Co1' });
  };
  const text = (box: HTMLElement) => within(box).getByRole('textbox') as HTMLTextAreaElement;

  it('opens on the text box; Escape keeps what was typed, Cancel throws it away', async () => {
    let box = await open();
    await focused(() => text(box));
    fireEvent.change(text(box), { target: { value: 'half' } });
    fireEvent.keyDown(text(box), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Note for Co1' })).toBeNull());
    await focused(() => named('Add a note'));
    fireEvent.click(named('Add a note'));
    box = await screen.findByRole('dialog', { name: 'Note for Co1' });
    expect(text(box).value).toBe('half');
    fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(named('Add a note'));
    expect(text(await screen.findByRole('dialog', { name: 'Note for Co1' })).value).toBe('');
  });
});

describe('a note box belongs to its own job', () => {
  const done = (id: number) => detail(id, { status: 'done', outcome: 'Rejected', ended: 'rejected', doneMove: { eventId: 80 + id, note: null } });
  let answer = () => undefined as void;
  const open = async () => {
    server.use(
      http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(done(Number(params.id)))),
      http.patch('*/api/jobs/:id/status/note', async () => { await new Promise<void>((r) => { answer = r; }); return HttpResponse.json({}); }),
    );
    const Host = () => { const [id, setId] = useState(1); return <><button onClick={() => setId(2)}>next</button><DetailSheet id={id} onClose={vi.fn()} /></>; };
    render(<QueryClientProvider client={testQueryClient()}><Host /></QueryClientProvider>);
    await screen.findByRole('toolbar', { name: 'Actions for Co1' });
  };
  const add = async (name: string) => { await openTab(/^Progress/); fireEvent.click(named('Add a note')); return screen.findByRole('dialog', { name }); };
  const goOn = async (box: HTMLElement) => {
    fireEvent.keyDown(within(box).getByRole('textbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Note for Co1' })).toBeNull());
    fireEvent.click(screen.getByText('next'));
    await screen.findByRole('toolbar', { name: 'Actions for Co2' });
  };

  it('what was typed for one job is not shown for another', async () => {
    await open();
    const box = await add('Note for Co1');
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'about Co1' } });
    await goOn(box);
    expect((within(await add('Note for Co2')).getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });

  it('a slow save of one job\'s note leaves the next job\'s box open', async () => {
    await open();
    const box = await add('Note for Co1');
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'slow' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Save' }));
    await goOn(box);
    await add('Note for Co2');
    await act(async () => answer());
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    expect(screen.getByRole('dialog', { name: 'Note for Co2' })).toBeTruthy();
  });
});

describe('what the bar offers', () => {
  it('an open submenu stays the same one when the entries above it change', async () => {
    const s = await serve(detail(1));
    press(named(/^More actions/));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Change stage or finish' }));
    const names = () => screen.getAllByRole('menuitem').map((e) => e.textContent);
    const opened = names();
    s.set({ status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: '2099-01-01T10:00:00Z' }); // as things stand now: other entries
    await act(() => s.qc.invalidateQueries());
    await act(() => new Promise<void>((r) => setTimeout(r, 50)));
    expect(names()).toEqual(opened); // the entries are those at opening, so none moves under the pointer
  });

  it.each([['to decide', detail(1, { archived: true })], ['in a stage', detail(1, { status: 'applied', archived: true })], ['follow-up due', detail(1, { status: 'applied', archived: true, followUpOn: '2000-01-02' })]])('an archived job %s is offered no follow-up to set', async (_n, d) => {
    await mount(d);
    expect(controls().map(nameOf).filter((n) => /follow[- ]up/i.test(n))).toEqual([]);
    expect(Object.keys(await menuTree()).filter((n) => /Set a follow|^Follow up/.test(n))).toEqual([]);
  });

  it('an archived copy takes neither answer', async () => {
    await mount(detail(1, { status: 'initialized', duplicateOf: other, stopped: true, archived: true, score: null, scoreDetail: null }));
    expect(placeButtons().map(nameOf)).toEqual(['Open post']);
  });

  it('Apply for me is not offered where a copy blocks it', async () => {
    await mount(detail(1, { copyBlock: true }), { apply: true });
    expect(placeButtons().map(nameOf)).not.toContain('Apply for me');
  });

  it('a snoozed job never applied for can be passed; one applied for cannot', async () => {
    await serve(detail(1, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: '2099-01-01T10:00:00Z' }));
    await menuItem(named(/^More actions/), 'Change stage or finish');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pass' }));
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ status: 'done', from: 'snoozed', outcome: 'Abandoned' }));
    cleanup();
    await mount(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: '2099-01-01T10:00:00Z' }));
    expect((await menuTree())['Change stage or finish']).not.toContain('Pass');
  });

  it('a copy answered "Same job" says that, and asks for no reason', async () => {
    await mount(detail(1, { status: 'done', outcome: 'Abandoned', ended: 'passed', sameCopy: true }));
    expect(screen.getByText(/^Same job as another/)).toBeTruthy();
    await openTab(/^Progress/);
    expect(screen.queryByRole('button', { name: /reason|note/i })).toBeNull();
  });

  it('a held key does nothing on the bar', async () => {
    await mount(detail(1));
    const applied = named('I applied');
    expect(fireEvent.keyDown(applied, { key: 'Enter', repeat: true })).toBe(false); // the browser's click is cancelled
    expect(fireEvent.keyDown(applied, { key: ' ', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(applied, { key: 'Enter' })).toBe(true);
    fireEvent.keyDown(named('Set a follow-up'), { key: 'Enter', repeat: true });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('arrow keys, Home and End move along the bar, which is one Tab stop', async () => {
    await mount(detail(1));
    const stops = () => controls().filter((e) => (e as HTMLElement).tabIndex === 0);
    expect(stops().map(nameOf)).toEqual(['Pass']);
    named('Pass').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(named('Snooze for 1 day'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(named('Close'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(named('Pass'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(named('Close'));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(named('Pass'));
    expect(stops()).toHaveLength(1);
  });

  it('every tab points at a panel that is there', async () => {
    await mount(detail(1));
    for (const t of screen.getAllByRole('tab')) expect(document.getElementById(t.getAttribute('aria-controls')!)).toBeTruthy();
    expect(screen.queryByText('Notes')).toBeNull(); // still drawn on the first visit only
  });
});

describe('Undo of an answer says what it put back', () => {
  beforeEach(() => server.use(http.post('*/api/jobs/rejected/ok/undo', () => HttpResponse.json({})), http.post('*/api/jobs/:id/move-back/undo', () => HttpResponse.json({}))));
  const [, , , , low, , moved] = ROWS;

  it.each([['Keep out', low], ['Move to Inbox', low]])('%s', async (name, row) => {
    await mount(row.d, { lists: row.lists });
    fireEvent.click(named(name));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(1));
    await undoToast();
    expect((lastToast()[1].undo as unknown as { said: string }).said).toBe('Co1 is back in Filtered.');
  });

  it('a refused Undo of "Different job" is said, not thrown', async () => {
    server.use(http.post('*/api/jobs/:id/duplicate-answer/undo', () => HttpResponse.json({ message: 'This job has moved on.' }, { status: 400 })));
    await mount(moved.d, { lists: moved.lists });
    fireEvent.click(named('Different job'));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledTimes(1));
    await expect((lastToast()[1].undo!.run as () => unknown)()).rejects.toThrow('This job has moved on.');
  });
});

describe('Open post goes to the employer\'s own post', () => {
  const ASHBY = 'https://jobs.ashbyhq.com/acme/1', LINKEDIN = 'https://www.linkedin.com/jobs/view/1';
  const NAMED = "Open post on Ashby (employer's site)", ADDED = 'Open post on LinkedIn';
  const post: OtherPost = { urlKey: 'a', site: 'Ashby', title: null, employer: true, url: ASHBY };
  const withPosts = (items: OtherPost[], o: Partial<JobDetail> = {}) => detail(1, { url: LINKEDIN, otherPosts: { state: 'done', items }, ...o });
  // The PATCH never answers, so no refetch can be what switched the link.
  beforeEach(() => { server.use(http.patch('*/api/jobs/:id/posts', () => new Promise<never>(() => undefined))); });
  afterEach(() => { resetRemoved(); });

  const link = () => screen.getByRole('link', { name: /^Open post on/ });
  const points = (e: HTMLElement, href: string, name: string) => {
    expect(e.getAttribute('href')).toBe(href);
    expect(e.getAttribute('aria-label')).toBe(name);
    expect(e.getAttribute('title')).toBe(name);
    expect(e.getAttribute('rel')).toBe('noopener noreferrer');
  };
  const openRows = async (tab: RegExp) => {
    await openTab(tab);
    fireEvent.click(within(screen.getByRole('heading', { name: /Other posts of this job/ })).getByRole('button'), { detail: 1 });
  };
  const remove = () => fireEvent.click(screen.getByRole('button', { name: 'Not this job: Ashby' }), { detail: 1 });
  /** The bar without what may change with the target. */
  const shape = () => { const c = bar().cloneNode(true) as HTMLElement; c.querySelectorAll('a').forEach((a) => ['href', 'title', 'aria-label'].forEach((n) => a.removeAttribute(n))); return c.innerHTML.replace(/ id="radix-[^"]*"/g, ''); };

  it('I7: the bar opens it, named so; × switches to the added post at once and Undo switches back; the bar is otherwise unchanged', async () => {
    await mount(withPosts([post]));
    points(link(), ASHBY, NAMED);
    const before = shape();
    await openRows(/^Job post$/);
    remove();
    await waitFor(() => points(link(), LINKEDIN, ADDED));
    expect(shape()).toBe(before);
    await wait(400); // a press on the control that just took another's place is ignored
    fireEvent.click(screen.getByRole('button', { name: 'Undo removing Ashby' }), { detail: 1 });
    await waitFor(() => points(link(), ASHBY, NAMED));
  });

  it('the bar is the same element for element with and without an employer post', async () => {
    await mount(withPosts([post]));
    const own = shape();
    cleanup();
    await mount(withPosts([{ ...post, employer: false }]));
    points(link(), LINKEDIN, ADDED);
    expect(shape()).toBe(own);
  });

  it('the phone ... menu item carries the same target and name, before and after ×', async () => {
    phone(true);
    await mount(withPosts([post], { status: 'applied', followUpOn: '2000-01-02' }));
    const item = async () => within(await openActions()).getByRole('menuitem', { name: /^Open post on/ });
    points(await item(), ASHBY, NAMED);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await openRows(/^(Job p|P)ost$/);
    remove();
    points(await item(), LINKEDIN, ADDED);
  });

  it.each([['another scheme', 'javascript:alert(1)'], ['no scheme', '//evil.example/1'], ['a scheme inside', 'data:text/html,http://x']])('an employer link with %s is not opened: the added link is', async (_, url) => {
    await mount(withPosts([{ ...post, url }]));
    points(link(), LINKEDIN, ADDED);
  });

  it('a job with no added link still opens the employer post', async () => {
    await mount(withPosts([post], { url: '' }));
    points(link(), ASHBY, NAMED);
  });

  it.each([['flagged and stopped', { duplicateOf: other, stopped: true }], ['flagged, carried on', { duplicateOf: other, stopped: false }], ['stopped, the other job unreadable', { duplicateOf: null, stopped: true }]])("a copy's own page (%s): Open post opens the copy's own link, not an employer post it still holds", async (_, o) => {
    await mount(withPosts([post], { status: 'initialized', score: null, scoreDetail: null, ...o }));
    points(link(), LINKEDIN, ADDED);
  });

  it('two employer posts, the first not a web link: the next employer post is opened', async () => {
    await mount(withPosts([{ ...post, urlKey: 'bad', site: 'Bad', url: 'javascript:alert(1)' }, post]));
    points(link(), ASHBY, NAMED);
  });
});
