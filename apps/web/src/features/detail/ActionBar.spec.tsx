import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { toast, type MessageBox } from '@/lib/messages';
import { addDays, localDay, type JobDetail, type LookView, type OtherPost } from '@jh/shared';
import { dayLabel } from '@/lib/follow-up';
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
    http.post('*/api/jobs/:id/not-duplicate/undo', rec), http.post('*/api/jobs/:id/duplicate-answer/undo', rec),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
  );
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const other = { id: 9, company: 'Acme', companySource: 'post' as const, via: [], url: 'https://x.test/9', status: 'done' as const, archived: false, title: 'Engineer', history: [] };
const LOW = { jobId: 1, eventId: 5, score: 2, below: 6, refresh: false, at: '2026-12-01T00:00:00Z' };
const COPY = { jobId: 1, eventId: 6, dupOf: 9, confidence: 94, at: '2026-12-01T00:00:00Z', looks: 1 };

const mount = async (d: JobDetail, { lists }: { lists?: Lists } = {}) => {
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
  const qc = testQueryClient();
  render(<QueryClientProvider client={qc}><DetailSheet id={d.id} lists={lists} onClose={vi.fn()} /></QueryClientProvider>);
  await screen.findByRole('toolbar', { name: `Actions for ${d.company}` });
  return qc;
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
}
const ROWS: Row[] = [
  {
    name: 'to decide', d: detail(1),
    wide: ['Pass', 'Snooze for 1 day', 'Choose snooze time', 'Open post', 'I applied'], narrow: ['Pass', 'Snooze', 'Open post', 'I applied'], main: 'I applied',
    menu: ['Ask about this job', 'Set follow-up', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
  },
  {
    name: 'follow-up due', d: detail(1, { status: 'applied', followUpOn: '2000-01-02' }),
    wide: ['No reply, close', 'Follow up in 1 week', 'Follow up at another time', 'Open post', 'They replied'], narrow: ['No reply, close', 'Follow up in 1 week', 'They replied'], main: 'They replied',
    menu: ['Ask about this job', 'Snooze', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
    narrowMenu: ['Open post', 'Ask about this job', 'Follow up Jan 2', 'Snooze', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
  },
  {
    name: 'in a stage', d: detail(1, { status: 'screening' }),
    wide: ['Stage: Screening. Change', 'Open post'], narrow: ['Stage: Screening. Change', 'Open post'], main: null,
    menu: ['Ask about this job', 'Snooze', ...RUNS, 'Same job as another...', 'Archive'], // the line is the button (backlog 65): no entry here
  },
  {
    name: 'snoozed', d: detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: '2099-01-01T10:00:00Z' }),
    wide: ['Change date', 'Open post', 'Move back to Applied'], narrow: ['Change date', 'Open post', 'Move back to Applied'], main: 'Move back to Applied',
    menu: ['Ask about this job', 'Set follow-up', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
  },
  {
    name: 'filtered, low score', d: detail(1, { status: 'done', outcome: 'Abandoned', appMoved: true, score: 2 }), lists: { rejected: [LOW] },
    wide: ['Keep out', 'Open post', 'Move to Inbox'], narrow: ['Keep out', 'Open post', 'Move to Inbox'], main: 'Move to Inbox',
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
  },
  {
    name: 'a waiting copy', d: detail(1, { status: 'initialized', duplicateOf: other, stopped: true, score: null, scoreDetail: null }),
    wide: ['Same job', 'Open post', 'Different job'], narrow: ['Same job', 'Open post', 'Different job'], main: 'Different job',
    menu: ['Ask about this job', 'Set follow-up', 'Change stage or finish', 'Same job as another...', 'Archive'],
  },
  {
    name: 'a copy the app filtered', d: detail(1, { status: 'done', outcome: 'Abandoned', appMoved: true, duplicateOf: other, moved: { eventId: 6, confidence: 94 }, score: null, scoreDetail: null }), lists: { rejected: [], duplicates: [COPY] },
    wide: ['Same job', 'Open post', 'Different job'], narrow: ['Same job', 'Open post', 'Different job'], main: 'Different job',
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
  },
  {
    name: 'finished', d: detail(1, { status: 'done', outcome: 'Rejected', ended: 'rejected' }),
    wide: ['Open post', 'Move back to Inbox'], narrow: ['Open post', 'Move back to Inbox'], main: null,
    menu: ['Ask about this job', 'Change stage or finish', ...RUNS, 'Same job as another...', 'Archive'],
  },
];

describe.each(ROWS)('the bar: $name', (row) => {
  it.each(['wide', 'narrow'] as const)('%s: its buttons, one filled at most, and the rest in "..."', async (size) => {
    phone(size === 'narrow');
    await mount(row.d, { lists: row.lists });
    await waitFor(() => expect(placeButtons().map(nameOf)).toEqual(row[size]));
    expect(main()).toEqual(row.main ? [row.main] : []);
    // The chat button and "..." are in the bar when wide, in the job's top line in the phone layout.
    expect(screen.getByRole('button', { name: 'Ask about Co1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(Object.keys(await menuTree())).toEqual(size === 'wide' ? row.menu : (row.narrowMenu ?? row.menu));
  });
});

describe('the submenus hold what the old header held', () => {
  it.each([
    ['to decide', detail(1), { 'Change stage or finish': STAGES }],
    ['follow-up due', detail(1, { status: 'applied', followUpOn: '2000-01-02' }), { Snooze: SNOOZE, 'Change stage or finish': [...STAGES.slice(1), ...ENDS] }],
    ['snoozed', detail(1, { status: 'snoozed', snoozedFrom: 'applied' }), { 'Set follow-up': FOLLOW, 'Change stage or finish': ['Appliedwhere it was', ...STAGES.slice(1), 'Back to Inbox', ...ENDS] }],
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

  it('a waiting copy\'s Same job names the job the server says the link went to', async () => {
    server.use(http.post('*/api/jobs/:id/same', () => HttpResponse.json({ eventId: 41, into: { ...other, id: 5, title: 'Baker' } })));
    await mount(waiting.d);
    fireEvent.click(screen.getByRole('button', { name: 'Same job' }));
    await waitFor(() => expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toMatch(/^Link added to Baker, Acme \(/));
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
  const qc = testQueryClient();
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
/** The "..." menu's follow-up entry, then the choice in it. */
const FOLLOW_ENTRY = /^(Set follow-up|Follow up )/;
// Backlog 65: the menu opens from the line under the facts when that is the button, else from the "..." entry as today.
const followFrom = async () => {
  const b = screen.queryByRole('button', { name: /^(Set a follow-up|Follow up on |Follow-up )/ });
  if (b) { press(b); fireEvent.click(b); return b; }
  // Taken before the menu opens: while it is open the "..." is outside it and no longer an accessible button.
  const more = named(/^More actions/);
  fireEvent.click(within(await openActions()).getByRole('menuitem', { name: FOLLOW_ENTRY }));
  return more;
};
const followItem = async (name: string | RegExp) => { await followFrom(); fireEvent.click(screen.getByRole('menuitem', { name })); };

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

  it.each(['Cancel', 'Escape'])('the follow-up date dialog closed by %s gives focus back to "..."', async (how) => {
    await serve(detail(1));
    named(/^More actions/).focus();
    await followItem('Pick a date…');
    const box = await screen.findByRole('dialog', { name: /^Follow up with/ });
    if (how === 'Cancel') fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
    else fireEvent.keyDown(box, { key: 'Escape' });
    await focused(() => named(/^More actions/));
  });

  it('Undo of a follow-up puts the day and the reason back, and focus on the line button', async () => {
    await serve(detail(1, { followUpOn: '2099-01-02', followUpReason: 'ask Sam' }));
    await followItem('No follow-up');
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    act(() => panel().focus());
    await undoToast();
    await waitFor(() => expect(calls.at(-1)!.body).toEqual({ followUpOn: '2099-01-02', followUpReason: 'ask Sam', from: 'ingested' }));
    await focused(() => screen.getByRole('button', { name: /^Follow up on |^Follow-up / }));
  });

  it('a follow-up date picked in the dialog says so, with an Undo to the old one', async () => {
    await serve(detail(1, { followUpOn: '2099-01-02', followUpReason: 'ask Sam' }));
    await followItem('Pick a date…');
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
    await followItem('No follow-up');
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
    expect(Object.keys(await menuTree()).filter((n) => /Set follow-up|^Follow up/.test(n))).toEqual([]);
  });

  it.each([['to decide', 'wide', detail(1)], ['in a stage', 'narrow', detail(1, { status: 'screening' })]] as const)('%s (%s): the bar holds no follow-up button; the menu (the line when that is the button) has Pick a date, with the date and the words', async (_n, size, d) => {
    phone(size === 'narrow');
    await mount(d);
    expect(controls().map(nameOf).filter((n) => /follow[- ]up/i.test(n))).toEqual([]);
    await followItem('Pick a date…');
    const box = within(await screen.findByRole('dialog', { name: /^Follow up with/ }));
    expect(box.getByLabelText('Date')).toBeTruthy();
    expect(box.getByLabelText('What to follow up on (optional)')).toBeTruthy();
  });

  it('an archived copy takes neither answer', async () => {
    await mount(detail(1, { status: 'initialized', duplicateOf: other, stopped: true, archived: true, score: null, scoreDetail: null }));
    expect(placeButtons().map(nameOf)).toEqual(['Open post']);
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
    fireEvent.keyDown(named(/^More actions/), { key: 'Enter', repeat: true });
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
  // `tip` names where the row says its name twice: the bar's own link in a tooltip attribute, a menu's row in its title.
  const points = (e: HTMLElement, href: string, name: string, tip: 'data-tip' | 'title' = 'data-tip') => {
    expect(e.getAttribute('href')).toBe(href);
    expect(e.getAttribute('aria-label')).toBe(name);
    expect(e.getAttribute(tip)).toBe(name);
    if (tip === 'data-tip') expect(e.hasAttribute('title')).toBe(false);
    expect(e.getAttribute('rel')).toBe('noopener noreferrer');
  };
  const openRows = async (tab: RegExp) => {
    await openTab(tab);
    fireEvent.click(within(screen.getByRole('heading', { name: /Other posts of this job/ })).getByRole('button'), { detail: 1 });
  };
  const remove = () => fireEvent.click(screen.getByRole('button', { name: 'Not this job: Ashby' }), { detail: 1 });
  /** The bar without what may change with the target: where it goes, what it is called, and what the tooltip says about it. */
  const shape = () => { const c = bar().cloneNode(true) as HTMLElement; c.querySelectorAll('a').forEach((a) => ['href', 'title', 'aria-label', 'data-tip', 'data-tip-does', 'data-tip-key'].forEach((n) => a.removeAttribute(n))); return c.innerHTML.replace(/ id="radix-[^"]*"/g, ''); };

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
    points(await item(), ASHBY, NAMED, 'title');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await openRows(/^(Job p|P)ost$/);
    remove();
    points(await item(), LINKEDIN, ADDED, 'title');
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

describe('several look-alikes: one answer for all of them', () => {
  const look = (id: number, o: Partial<LookView> = {}): LookView => ({ job: { ...other, id }, exact: true, via: 'title', verdict: 'same', confidence: 82, dismissed: false, canDifferent: true, skills: { shared: 6, total: 8 }, ...o });
  const quiet = (id: number, o: Partial<LookView> = {}) => look(id, { exact: false, via: 'ai', verdict: 'different', ...o });
  const failed = (id: number) => look(id, { verdict: null });
  const FOUR = () => [look(9), look(10), look(11), look(12)];
  const post = (looks: LookView[], o: Partial<JobDetail> = {}) => detail(1, { status: 'initialized', duplicateOf: other, stopped: true, score: null, scoreDetail: null, looks, ...o });
  const movedPost = (looks: LookView[]) => post(looks, { status: 'done', stopped: false, outcome: 'Abandoned', moved: { eventId: 6, confidence: 94 } });

  it.each<[string, JobDetail, string[], string | null, string?]>([
    ['none answered', post(FOUR()), ['Open post', 'Different from all 4'], 'Different from all 4'],
    ['one answered', post([look(9, { dismissed: true, verdict: null }), look(10), look(11), look(12)]), ['Open post', 'Different from other 3'], 'Different from other 3'],
    ['one left', post([look(9, { dismissed: true }), look(10, { dismissed: true }), look(11, { dismissed: true }), look(12)]), ['Open post', 'Different from last one'], 'Different from last one'],
    ['two of the open not checked', post([look(9), look(10), failed(11), failed(12)]), ['Open post', 'Different from all 4'], 'Different from all 4', '2 not checked.'],
    ['nothing checked: outline', post([failed(9), failed(10)]), ['Open post', 'Different from all 2'], null, '2 not checked.'],
    ['an answered row was checked: still filled', post([look(9, { dismissed: true }), failed(10)]), ['Open post', 'Different from last one'], 'Different from last one', '1 not checked.'],
    ['one answered on the other job is not one not checked', post([look(9), look(10), { ...failed(11), canDifferent: undefined, answeredThere: true }]), ['Open post', 'Different from other 2'], 'Different from other 2'],
    ['the held flag answered on the other job still takes Different', post([{ ...failed(9), answeredThere: true }, look(10, { canDifferent: undefined, answeredThere: true })]), ['Open post', 'Different from last one'], 'Different from last one', '1 not checked.'],
    ['a match is running', post([look(9), failed(10)], { status: 'done', stopped: false, moved: { eventId: 6, confidence: 94 }, lookProgress: { done: 1, of: 2 } }), ['Open post'], null],
    ['Same said on a moved copy', movedPost([look(9, { same: true }), look(10), failed(11)]), ['Open post'], null],
    ['every row answered', post([look(9, { dismissed: true }), look(10, { dismissed: true })]), ['Open post'], null],
    ['archived', post(FOUR(), { archived: true }), ['Open post'], null],
    ['a look closed since counts no Different', post([look(9), look(10), look(11, { canDifferent: undefined })]), ['Open post', 'Different from other 2'], 'Different from other 2'],
    ['no look takes a Different', post([look(9, { canDifferent: undefined }), look(10, { canDifferent: undefined })]), ['Open post'], null],
    ['one look-alike, with others not alike', post([look(9), quiet(72)]), ['Same job', 'Open post', 'Different job'], 'Different job'],
  ])('%s', async (_name, d, buttons, filled, note) => {
    await mount(d);
    expect(placeButtons().map(nameOf)).toEqual(buttons);
    expect(main()).toEqual(filled ? [filled] : []);
    expect(within(bar()).queryByText(/not checked\./)?.textContent).toBe(note);
    const all = within(bar()).queryByRole('button', { name: /^Different from/ });
    if (all) expect(all.querySelector('.lucide-undo-2')).toBeTruthy();
  });

  // Open, one already answered, one unchecked, then two judged not alike, one of them answered before.
  const LOOKS = () => [look(9), look(10, { dismissed: true }), look(11), failed(12), quiet(72), quiet(66, { dismissed: true })];
  const OTHERS = [9, 11, 12, 72];
  it.each([
    ['a waiting copy', post(LOOKS()), 'Now scoring.', 'jobs/1/not-duplicate', { others: OTHERS }, { others: OTHERS }],
    ['a moved copy', movedPost(LOOKS()), 'Back in To decide.', 'jobs/1/duplicate-answer', { same: false, eventId: 6, others: OTHERS }, { eventId: 6, others: OTHERS }],
  ])('%s: every open one and those not alike are named, and Undo names the same', async (_name, d, tail, url, body, undone) => {
    await mount(d);
    await wait(400);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Different from other 3' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(calls).toEqual([{ method: 'POST', url, body }]);
    const [text, o] = vi.mocked(toast).mock.calls[0] as unknown as [string, { undo: { run: () => Promise<unknown> } }];
    expect(text).toBe(`Different from all 4, and 1 other. ${tail}`);
    await act(async () => { await o.undo.run(); });
    expect(calls[1]).toEqual({ method: 'POST', url: `${url}/undo`, body: undone });
  });

  it.each([
    ['a waiting copy', post(LOOKS()), 'jobs/:id/not-duplicate', 'jobs/1/not-duplicate/undo', { others: [9, 12] }],
    ['a moved copy', movedPost(LOOKS()), 'jobs/:id/duplicate-answer', 'jobs/1/duplicate-answer/undo', { eventId: 6, others: [9, 12] }],
  ])('%s: Undo names only what the answer applied, not a look another window had answered', async (_name, d, path, url, body) => {
    server.use(http.post(`*/api/${path}`, () => HttpResponse.json({ others: [9, 12] })));
    await mount(d);
    await wait(400);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Different from other 3' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [, o] = vi.mocked(toast).mock.calls[0] as unknown as [string, { undo: { run: () => Promise<unknown> } }];
    await act(async () => { await o.undo.run(); });
    expect(calls.at(-1)).toEqual({ method: 'POST', url, body });
  });

  // The real run's job 977: one listed look beside looks judged different. "Different job" names what "Different from all" would.
  it.each([
    ['a waiting copy', post([look(9), quiet(72), quiet(66)]), 'jobs/:id/not-duplicate', 'jobs/1/not-duplicate', { others: [9, 72, 66] }, { others: [9, 72] }],
    ['a moved copy', movedPost([look(9), quiet(72), quiet(66)]), 'jobs/:id/duplicate-answer', 'jobs/1/duplicate-answer', { same: false, eventId: 6, others: [9, 72, 66] }, { eventId: 6, others: [9, 72] }],
  ])('%s with one look: Different job names the quiet ones too, and Undo what was applied', async (_name, d, path, url, body, undone) => {
    server.use(http.post(`*/api/${path}`, async ({ request }) => { calls.push({ method: 'POST', url, body: await request.json().catch(() => undefined) }); return HttpResponse.json({ others: [9, 72] }); }));
    await mount(d);
    await wait(400);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Different job' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(calls).toEqual([{ method: 'POST', url, body }]);
    const [, o] = vi.mocked(toast).mock.calls[0] as unknown as [string, { undo: { run: () => Promise<unknown> } }];
    await act(async () => { await o.undo.run(); });
    expect(calls.at(-1)).toEqual({ method: 'POST', url: `${url}/undo`, body: undone });
  });

  it('only looks the server takes a Different on are named', async () => {
    await mount(post([look(9), look(10), look(11, { canDifferent: undefined }), quiet(72), quiet(66, { canDifferent: undefined })]));
    await wait(400);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Different from other 2' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(calls).toEqual([{ method: 'POST', url: 'jobs/1/not-duplicate', body: { others: [9, 10, 72] } }]);
  });

  const line = () => document.querySelector('[data-answered]')?.textContent ?? null;
  // The server's next read of the job, once it has taken the answer.
  const then = (path: string, after: JobDetail, before: JobDetail) => server.use(
    http.post(path, () => { server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(after))); return HttpResponse.json({ eventId: 41 }); }),
    http.post(`${path.replace(/same$/, 'status')}/undo`, async ({ request }) => {
      calls.push({ method: 'POST', url: new URL(request.url).pathname.replace('/api/', ''), body: await request.json() });
      server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(before)));
      return HttpResponse.json({});
    }),
  );

  it.each([
    ['Different from all 4', 'jobs/:id/not-duplicate', { status: 'initialized' as const, duplicateOf: null, stopped: false, looks: undefined }, 'Different from all 4 jobs. Now being scored.', 'jobs/1/not-duplicate/undo', { others: [9, 10, 11, 12] }],
    ['a look\'s row\'s Same', 'jobs/:id/same', { status: 'done' as const, outcome: 'Abandoned' as const, sameCopy: true as const, stopped: false }, 'Another post of Engineer', 'jobs/1/status/undo', { eventId: 41 }],
  ])('after %s the job says so until it is left, with its Undo', async (name, path, after, said, undone, body) => {
    const d = post(FOUR().map((l) => ({ ...l, canSame: true as const })));
    const qc = await mount(d);
    then(`*/api/${path}`, { ...d, ...after }, d);
    await wait(400);
    expect(line()).toBeNull();
    fireEvent.click(name.startsWith('Diff') ? within(bar()).getByRole('button', { name }) : document.querySelector<HTMLElement>('li[data-id="9"] button[aria-label^="Same job as"]')!);
    await waitFor(() => expect(line()).toContain(said));
    await wait(400);
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-answered]')!).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(line()).toBeNull());
    expect(calls.at(-1)).toEqual({ method: 'POST', url: undone, body });
    cleanup();
    expect(qc.getQueryData(['answered', 1])).toBeUndefined();
  });

  const WAITING = () => FOUR().map((l) => ({ ...l, canSame: true as const }));
  const ONE_LEFT = () => [look(9, { canSame: true }), look(10, { dismissed: true })];
  const oneLook = (o: Partial<LookView> = {}) => movedPost([look(9, { canSame: true, ...o })]);
  const MOVED = { jobId: 1, eventId: 6, dupOf: 9, confidence: 94, at: '2026-12-01T00:00:00Z', looks: 1 };
  const listedCopy: Lists = { rejected: [], duplicates: [MOVED], closed: [] };
  const rowBtn = (name: string) => () => document.querySelector<HTMLElement>(`li[data-id="9"] button[aria-label^="${name}"]`)!;
  const barBtn = (name: string) => () => within(bar()).getByRole('button', { name });
  const done = { status: 'done' as const, stopped: false, outcome: 'Abandoned' as const, sameCopy: true as const };
  const scored = { status: 'initialized' as const, stopped: false, outcome: null, duplicateOf: null, moved: undefined, looks: undefined };

  it.each<[string, JobDetail, () => HTMLElement, string, Partial<JobDetail>, string, Lists?]>([
    ['the bar\'s Same on a waiting copy', post([look(9)]), barBtn('Same job'), 'jobs/:id/same', done, 'Another post of Engineer'],
    ['the bar\'s Same on a moved copy', oneLook(), barBtn('Same job'), 'jobs/rejected/ok', { looks: [look(9, { same: true })] }, 'Another post of Engineer', listedCopy],
    ['a row\'s Same on a moved copy', movedPost(WAITING()), rowBtn('Same job as'), 'jobs/rejected/ok', { looks: [look(9, { same: true }), look(10)] }, 'Another post of Engineer'],
    ['the last row\'s Different', post(ONE_LEFT()), rowBtn('Different job from'), 'jobs/:id/not-duplicate', scored, 'Different from all 2 jobs. Now being scored.'],
    ['the bar\'s answer for all of a moved copy', movedPost(FOUR()), barBtn('Different from all 4'), 'jobs/:id/duplicate-answer', scored, 'Different from all 4 jobs. Back in To decide.'],
  ])('%s is said in the status line, and goes when the answer is taken back elsewhere', async (_name, d, button, path, after, said, lists) => {
    const qc = await mount(d, { lists });
    server.use(http.post(`*/api/${path}`, () => { server.use(http.get('*/api/jobs/:id', () => HttpResponse.json({ ...d, ...after }))); return HttpResponse.json({ eventId: 41 }); }));
    await wait(400);
    fireEvent.click(button());
    await waitFor(() => expect(line()).toContain(said));
    expect(screen.queryByText(/^Same job as another/)).toBeNull(); // the line stands in for where the job is
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
    await act(() => qc.invalidateQueries({ queryKey: ['job', 1] }));
    await waitFor(() => expect(line()).toBeNull());
  });

  it('the status line\'s Undo goes when the server would refuse it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const d = post(FOUR());
    await mount(d);
    then('*/api/jobs/:id/not-duplicate', { ...d, stopped: false, duplicateOf: null, looks: undefined }, d);
    await wait(400);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Different from all 4' }));
    await waitFor(() => expect(line()).toContain('Undo'));
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(line()).toBe('Different from all 4 jobs. Now being scored.');
    vi.useRealTimers();
  });

  it.each<[string, Partial<LookView>[], string]>([
    ['the strongest open one the AI calls the same', [{ confidence: 61 }, { confidence: 88 }, { confidence: 97, dismissed: true }], '88% sure it is a job you have'],
    ['none the same', [{ verdict: 'different', confidence: 72 }, { verdict: 'different', confidence: 60 }], '?AI: different, 72% sure'],
  ])('the score tile takes %s, not the move run\'s number', async (_name, looks, said) => {
    await mount({ ...post(looks.map((o, i) => look(9 + i, o))), matchConfidence: 94, matchVerdict: 'different' });
    expect(screen.getByTestId('score').textContent).toBe(said);
  });

  it.each<[string, JobDetail, boolean]>([
    ['asked', post(FOUR()), true],
    ['finished by your Same', post([], { status: 'done', stopped: false, sameCopy: true }), false],
    ['moved, answered Same', movedPost([look(9, { same: true }), look(10)]), false],
    ['being checked', post([look(9), failed(10)], { lookProgress: { done: 1, of: 2 } }), false],
    ['with a score of its own', post([], { status: 'done', stopped: false, sameCopy: true, score: 7 }), true],
  ])('the score tile of a copy %s', async (_name, d, there) => {
    await mount(d);
    expect(!!screen.queryByTestId('score')).toBe(there);
  });

  it.each([
    ['a waiting copy', post(FOUR()), '*/api/jobs/:id/not-duplicate'],
    ['a moved copy', movedPost(FOUR()), '*/api/jobs/:id/duplicate-answer'],
  ])('%s: a refused answer is said, and no success message offers an Undo', async (_name, d, path) => {
    await mount(d);
    server.use(http.post(path, () => HttpResponse.json({ message: 'The list changed.' }, { status: 409 })));
    await wait(400);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Different from all 4' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The list changed.'));
    expect(toast).not.toHaveBeenCalled();
    expect(within(bar()).getByRole('button', { name: 'Different from all 4' })).toBeTruthy();
  });
});

// Backlog 65: the line under the facts is the button that opens the follow-up menu, and "..." holds no follow-up entry while it is.
describe('the follow-up line is the button', () => {
  // The day as spoken, e.g. "Sat, Jan 2": a future day, so no job of these is due and none is in the Follow up list by date.
  const DAY = '2099-01-02';
  const on = dayLabel(DAY);
  const LINE = /^(Set a follow-up|Follow up on |Follow-up )/;
  const lineButton = () => screen.getByRole('button', { name: LINE });
  const noLineButton = () => expect(screen.queryByRole('button', { name: LINE })).toBeNull();
  const followEntries = async () => Object.keys(await menuTree()).filter((n) => /Set follow-up|^Follow up/.test(n));
  const folded = { job: { ...other, title: 'Engineer', history: [] }, eventId: 6, at: '2026-12-01T00:00:00Z', by: 'app' as const, waiting: false };

  it('in a stage with a day: the button says the day and the reason, and "..." holds no follow-up entry', async () => {
    await mount(detail(1, { status: 'applied', followUpOn: DAY, followUpReason: 'ask Sam' }));
    expect(lineButton().getAttribute('aria-label')).toBe(`Follow up on ${on}: ask Sam. Change`);
    expect(lineButton().textContent).toBe(`Follow up on ${on}: ask Sam`);
    expect(await followEntries()).toEqual([]);
  });

  it('in a stage with no day: the button says "Set a follow-up", and "..." holds no follow-up entry', async () => {
    await mount(detail(1, { status: 'screening' }));
    expect(lineButton().getAttribute('aria-label')).toBe('Set a follow-up');
    expect(lineButton().textContent).toBe('Set a follow-up');
    expect(await followEntries()).toEqual([]);
  });

  it('to decide with a day: the button says the day, and "..." holds no follow-up entry', async () => {
    await mount(detail(1, { followUpOn: DAY }));
    expect(lineButton().getAttribute('aria-label')).toBe(`Follow up on ${on}. Change`);
    expect(lineButton().textContent).toBe(`Follow up on ${on}`);
    expect(await followEntries()).toEqual([]);
  });

  it('to decide with no day: no line at all, and "..." holds "Set follow-up" as today', async () => {
    await mount(detail(1));
    noLineButton();
    expect(await followEntries()).toEqual(['Set follow-up']);
  });

  it('snoozed with a day: the button says the day, and "..." holds no follow-up entry', async () => {
    await mount(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: '2099-01-01T10:00:00Z', followUpOn: DAY }));
    expect(lineButton().getAttribute('aria-label')).toBe(`Follow up on ${on}. Change`);
    expect(await followEntries()).toEqual([]);
  });

  it('snoozed with no day: no line at all, and "..." holds "Set follow-up" as today', async () => {
    await mount(detail(1, { status: 'snoozed', snoozedFrom: 'applied', snoozeUntil: '2099-01-01T10:00:00Z' }));
    noLineButton();
    expect(await followEntries()).toEqual(['Set follow-up']);
  });

  it('in the Follow up list: the line and "..." are as today, wide and narrow', async () => {
    const d = detail(1, { status: 'applied', followUpOn: '2000-01-01', followUpReason: 'ask Sam' });
    await mount(d);
    expect(screen.getByText('Follow up: ask Sam').closest('button')).toBeNull();
    noLineButton();
    expect(await followEntries()).toEqual([]);
    cleanup();
    phone(true);
    await mount(d);
    expect(screen.getByText('Follow up: ask Sam').closest('button')).toBeNull();
    expect(await followEntries()).toEqual([`Follow up Jan 1`]);
  });

  it('a due day outside the Follow up list is the button in the due colour', async () => {
    // To decide holds a due day: not the Follow up list, so the line is the button, said in the due colour.
    await mount(detail(1, { followUpOn: addDays(localDay(), -1) }));
    const b = lineButton();
    expect(b.textContent).toBe('Follow-up 1 day overdue');
    expect(b.className).toContain('text-mid');
    expect(await followEntries()).toEqual([]);
  });

  it('archived or finished with a day: plain text as today, and "..." clears it', async () => {
    await mount(detail(1, { status: 'applied', archived: true, followUpOn: DAY, followUpReason: 'ask Sam' }));
    expect(screen.getByText(`Follow up on ${on}: ask Sam. Not in Follow up while archived.`).closest('button')).toBeNull();
    noLineButton();
    expect(Object.keys(await menuTree())).toContain('Clear follow-up');
    expect(await followEntries()).toEqual([]);
    cleanup();
    await mount(detail(1, { status: 'done', outcome: 'Rejected', ended: 'rejected', followUpOn: DAY, followUpReason: 'ask Sam' }));
    expect(screen.getByText(`Follow up on ${on}: ask Sam. Not in Follow up while finished.`).closest('button')).toBeNull();
    expect(Object.keys(await menuTree())).toContain('Clear follow-up');
    expect(await followEntries()).toEqual([]);
  });

  it('a copy, a folded link and a job being read: as today', async () => {
    await mount(detail(1, { status: 'initialized', duplicateOf: other, stopped: true, followUpOn: DAY }));
    expect(screen.getByText(`Follow up on ${on}`).closest('button')).toBeNull();
    noLineButton();
    expect(await followEntries()).toEqual(['Follow up Jan 2']);
    // Folded and being read draw no "..." at all: only what the line holds is checked.
    cleanup();
    await mount(detail(1, { status: 'applied', followUpOn: DAY, foldedInto: folded }));
    noLineButton();
    expect(screen.queryByText(`Follow up on ${on}`)).toBeNull();
    // A job being read draws no toolbar at all, so it is rendered without waiting for one.
    cleanup();
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(detail(1, { status: 'initialized', progress: { step: 2, label: 'Reading the post' }, followUpOn: DAY }))));
    render(<QueryClientProvider client={testQueryClient()}><DetailSheet id={1} onClose={vi.fn()} /></QueryClientProvider>);
    await screen.findByText('Reading the post');
    noLineButton();
    expect(screen.queryByText(`Follow up on ${on}`)).toBeNull();
  });
});
