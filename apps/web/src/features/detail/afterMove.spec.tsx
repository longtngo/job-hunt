import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import type { JobDetail, JobSummary } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, job, openActions, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import { readAfterMove } from './afterMove';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const rows = (ids: number[]) => ids.map((i) => `<article data-job-id="${i}" tabindex="0"></article>`).join('');
// Two sections as the Inbox draws them: 11-14, then 21-22. `withList: false` is a job opened from Searches or Activity.
const LIST = `<section>${rows([11, 12, 13, 14])}</section><section>${rows([21, 22])}</section>`;
const calls: { method: string; url: string; body: unknown }[] = [];
const onOpen = vi.fn();
const onClose = vi.fn();
const clickUndo = (i = 0) => act(() => (vi.mocked(toast).mock.calls[i][1] as unknown as { action: { onClick: () => void } }).action.onClick());

const mount = async (d: JobDetail, { mode = 'stay', list = LIST, reading = [] as number[], cached = [] as JobSummary[], delay }: { mode?: string; list?: string; reading?: number[]; cached?: JobSummary[]; delay?: Promise<void> } = {}) => {
  localStorage.setItem('jh.afterMove', JSON.stringify(mode));
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
  server.use(http.patch('*/api/jobs/:id/status', async ({ request, params }) => {
    calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}/status`, body: await request.json() });
    await delay;
    return d.title === 'FAIL' ? HttpResponse.json({ message: 'no' }, { status: 500 }) : HttpResponse.json({ ...d, eventId: 7 });
  }));
  const qc = testQueryClient();
  qc.setQueryData(['jobs'], { jobs: [...reading.map((id) => job(id, { status: 'initialized' })), ...cached], noProfile: false });
  render(
    <QueryClientProvider client={qc}>
      <div role="tabpanel" data-state="active" dangerouslySetInnerHTML={{ __html: list }} />
      <DetailSheet id={d.id} onClose={onClose} onOpen={onOpen} />
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'Close' });
};
const moveTo = (name: string) => { fireEvent.pointerDown(screen.getByRole('button', { name: /^Stage: / }), { button: 0, ctrlKey: false }); fireEvent.click(screen.getByRole('menuitem', { name })); };
const patched = () => waitFor(() => expect(calls).toHaveLength(1));

beforeEach(() => {
  localStorage.clear(); calls.length = 0; onOpen.mockClear(); onClose.mockClear(); vi.mocked(toast).mockClear(); vi.mocked(toast.error).mockClear();
  server.use(
    http.post('*/api/jobs/:id/status/undo', async ({ request, params }) => { calls.push({ method: 'POST', url: `/api/jobs/${params.id}/status/undo`, body: await request.json() }); return HttpResponse.json(detail(Number(params.id))); }),
    http.patch('*/api/jobs/:id', async ({ request, params }) => { calls.push({ method: 'PATCH', url: `/api/jobs/${params.id}`, body: await request.json() }); return HttpResponse.json({}); }),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
  );
});
afterEach(cleanup);

describe('after a move: next', () => {
  it('opens the following row from a middle row', async () => {
    await mount(detail(12, { status: 'applied' }), { mode: 'next' });
    moveTo('Offered');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('skips a row still being read (initialized in the cache)', async () => {
    await mount(detail(12, { status: 'applied' }), { mode: 'next', reading: [13] });
    moveTo('Offered');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(14));
  });

  it.each([
    ['failed', { error: { run: 'research', kind: 'ai_timeout', message: 'Timed out.' } }],
    ['stopped copy', { stopped: true }],
  ] as const)('opens a %s initialized next row: it waits on the user', async (_l, o) => {
    await mount(detail(12, { status: 'applied' }), { mode: 'next', cached: [job(13, { status: 'initialized', ...o })] });
    moveTo('Offered');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
  });

  it('from the last row of a section opens the one before it, not into the next section', async () => {
    await mount(detail(14, { status: 'applied' }), { mode: 'next' });
    moveTo('Offered');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('only rendered rows are candidates (a filter hid 13)', async () => {
    await mount(detail(12, { status: 'applied' }), { mode: 'next', list: `<section>${rows([11, 12, 14])}</section>` });
    moveTo('Offered');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(14));
  });

  it('a job not on screen closes', async () => {
    await mount(detail(99, { status: 'applied' }), { mode: 'next' });
    moveTo('Offered');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('is decided before the move resolves: the row leaving the list while the PATCH is pending does not change it', async () => {
    let release!: () => void;
    await mount(detail(12, { status: 'applied' }), { mode: 'next', delay: new Promise<void>((r) => { release = r; }) });
    moveTo('Offered');
    await patched();
    document.querySelector('article[data-job-id="12"]')!.remove();
    release();
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
  });

  it('a failed move neither closes nor opens', async () => {
    await mount(detail(12, { status: 'applied', title: 'FAIL' }), { mode: 'next' });
    moveTo('Offered');
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('snooze from the split button opens the next row', async () => {
    await mount(detail(12, { status: 'ingested' }), { mode: 'next' });
    fireEvent.click(screen.getByRole('button', { name: 'Snooze for 1 day' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
  });

  it('Change date on a snoozed job does not navigate', async () => {
    await mount(detail(12, { status: 'snoozed', snoozedFrom: 'ingested', snoozeUntil: '2026-12-30T10:00:00.000Z' }), { mode: 'next' });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Change date' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: /^3 hours/ }));
    await patched();
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Archive opens the next row', async () => {
    await mount(detail(12, { status: 'applied' }), { mode: 'next' });
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Undo on the toast reopens the moved job and sends the undo', async () => {
    await mount(detail(12, { status: 'applied' }), { mode: 'next' });
    moveTo('Offered');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
    clickUndo();
    await waitFor(() => expect(onOpen).toHaveBeenLastCalledWith(12));
    expect(calls.at(-1)).toEqual({ method: 'POST', url: '/api/jobs/12/status/undo', body: { eventId: 7 } });
  });
});

describe('after a move: close and stay', () => {
  it('close closes', async () => {
    await mount(detail(12, { status: 'applied' }), { mode: 'close' });
    moveTo('Offered');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('stay neither closes nor opens, and Undo does not reopen', async () => {
    await mount(detail(12, { status: 'applied' }));
    moveTo('Offered');
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    clickUndo();
    await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/jobs/12/status/undo'));
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Archive under stay closes, as today', async () => {
    await mount(detail(12, { status: 'applied' }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
  });
});

// Under close and next the Undo reopens the panel, which takes focus: the card behind it must never get it. Under stay the card does.
describe.each([['close', false], ['next', false], ['stay', true]] as const)("Undo of the panel's Archive under %s", (mode, onCard) => {
  it(onCard ? 'focuses the card: nothing reopens' : 'keeps focus off the card behind the panel it reopens', async () => {
    await mount(detail(12, { status: 'applied' }), { mode });
    const focused = vi.fn();
    document.querySelector('article[data-job-id="12"]')!.addEventListener('focusin', focused);
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
    clickUndo();
    await waitFor(() => expect(calls).toHaveLength(2));
    if (!onCard) await waitFor(() => expect(onOpen).toHaveBeenLastCalledWith(12));
    await act(() => new Promise<void>((r) => setTimeout(r, 200))); // past the card's 50 ms settle steps
    expect(focused.mock.calls.length > 0, 'the card got focus').toBe(onCard);
  });
});

it('a refused Undo of Archive under close reopens nothing and leaves no unhandled rejection', async () => {
  await mount(detail(12, { status: 'applied' }), { mode: 'close' });
  server.use(http.patch('*/api/jobs/:id', async ({ request }) => {
    const body = await request.json() as { archived: boolean };
    calls.push({ method: 'PATCH', url: '/api/jobs/12', body });
    return body.archived ? HttpResponse.json({}) : HttpResponse.json({ message: 'no' }, { status: 500 });
  }));
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Archive' }));
  await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
  clickUndo();
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(() => new Promise<void>((r) => setTimeout(r, 200))); // past the refusal and Node's unhandled check
  process.off('unhandledRejection', unhandled);
  expect(unhandled, 'the refused Undo was not handled').not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
});

// An Initialized job's panel has no menu: its Archive is the failed read's or the failed run's own button.
describe.each(['read', 'research'] as const)('after a move: Archive on a failed %s', (failed) => {
  const archiveFailed = async (mode?: string) => {
    await mount(detail(12, { status: 'initialized', error: { run: failed, kind: 'ai_timeout', message: 'Timed out.' } }), { mode });
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalled());
  };
  const undone = () => waitFor(() => expect(calls).toHaveLength(2)); // archive, then restore

  it('next opens a failed neighbour', async () => {
    const error = { run: failed, kind: 'ai_timeout', message: 'Timed out.' } as const;
    await mount(detail(12, { status: 'initialized', error }), { mode: 'next', cached: [job(13, { status: 'initialized', error })] });
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(13));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('next opens the following row, and Undo reopens the archived job', async () => {
    await archiveFailed('next');
    expect(onOpen).toHaveBeenCalledWith(13);
    expect(onClose).not.toHaveBeenCalled();
    clickUndo();
    await waitFor(() => expect(onOpen).toHaveBeenLastCalledWith(12));
  });

  it('close closes, and Undo reopens the archived job', async () => {
    await archiveFailed('close');
    expect(onClose).toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    clickUndo();
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(12));
  });

  it('stay closes, and Undo does not reopen', async () => {
    await archiveFailed();
    expect(onClose).toHaveBeenCalled();
    clickUndo();
    await undone();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(onOpen).not.toHaveBeenCalled();
  });
});

// The server refuses AI work on an archived job with "Restore the job first": where Archive was, the panel offers that.
describe('an archived job offers Restore where it offered Archive', () => {
  const error = (run: 'read' | 'research') => ({ run, kind: 'ai_timeout', message: 'Timed out.' }) as const;
  it.each([
    ['the ⋯ menu', { status: 'applied' }, true],
    ["a failed read's panel", { status: 'initialized', error: error('read') }, false],
    ["a failed research's panel", { status: 'initialized', error: error('research') }, false],
  ] as const)('%s: Restore sends archived false and the panel stays', async (_l, o, menu) => {
    await mount(detail(12, { ...o, archived: true }), { mode: 'next' });
    const at = within(menu ? await openActions() : screen.getByRole('dialog'));
    const role = menu ? 'menuitem' : 'button';
    expect(at.queryByRole(role, { name: 'Archive' })).toBeNull();
    fireEvent.click(at.getByRole(role, { name: 'Restore' }));
    await patched();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/12', body: { archived: false } }]);
    expect(vi.mocked(toast)).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// The second click of a double click lands on what the first put there (the next job's Archive, or Archive where Restore was).
describe.each(['read', 'research'] as const)("a failed %s's Archive button ignores a double click's second click", (failed) => {
  it.each([[2, 0], [1, 1], [0, 1]])('a click with detail %i sends %i PATCH', async (clicks, sent) => {
    await mount(detail(12, { status: 'initialized', error: { run: failed, kind: 'ai_timeout', message: 'Timed out.' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }), { detail: clicks });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(calls).toHaveLength(sent);
  });
});

describe('readAfterMove', () => {
  it.each([[null], ['not json'], ['"sideways"'], ['3']])('reads %s as next, the default', (v) => {
    localStorage.clear();
    if (v !== null) localStorage.setItem('jh.afterMove', v);
    expect(readAfterMove()).toBe('next');
  });
  it('reads the stored choices', () => {
    localStorage.setItem('jh.afterMove', '"stay"');
    expect(readAfterMove()).toBe('stay');
    localStorage.setItem('jh.afterMove', '"next"');
    expect(readAfterMove()).toBe('next');
    localStorage.setItem('jh.afterMove', '"close"');
    expect(readAfterMove()).toBe('close');
  });
});
