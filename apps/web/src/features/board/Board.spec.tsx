import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { Announcements, DragEndEvent } from '@dnd-kit/core';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { toast } from '@/lib/messages';
import { localDay } from '@jh/shared';
import { useJobs } from '../../api/hooks';
import { useState } from 'react';
import { boardLists, type Stage } from '@/lib/lists';
import { Board } from './Board';

let onDragEnd: (e: DragEndEvent) => void;
let onDragStart: (e: { active: { id: number } }) => void;
let announce: Announcements;
const droppables = new Map<string, boolean | undefined>();
vi.mock('@dnd-kit/core', async (orig) => {
  const m = await orig<typeof import('@dnd-kit/core')>();
  return { ...m, useDroppable: (a: Parameters<typeof m.useDroppable>[0]) => { droppables.set(String(a.id), a.disabled); return m.useDroppable(a); }, DndContext: (p: React.ComponentProps<typeof m.DndContext>) => { onDragEnd = p.onDragEnd as never; onDragStart = p.onDragStart as never; announce = p.accessibility!.announcements!; return <m.DndContext {...p} />; } };
});
vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

// dnd-kit's live region shows the latest announcement: in jsdom every rect is zero-size, so the card is "moved over" a column at once.
const LIFTED = /Picked up|is over /;
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
let store: ReturnType<typeof job>[];
let patches: { id: string; body: Record<string, unknown> }[];
let qcRef: ReturnType<typeof useQueryClient>;

function Harness({ onOpen = () => undefined, onChat = () => undefined }: { onOpen?: (id: number) => void; onChat?: (id: number) => void }) {
  qcRef = useQueryClient();
  const { data } = useJobs();
  const [stage, setStage] = useState<Stage>('applied');
  return data ? <Board lists={boardLists(data.jobs, { today: localDay(), rejected: data.rejected ?? [], duplicates: data.duplicates })} all={data.jobs} stage={stage} onStage={setStage} selectedId={null} onOpen={onOpen} onChat={onChat} /> : null;
}
const view = async (jobs: typeof store, onOpen?: (id: number) => void) => {
  store = jobs;
  renderWithClient(<Harness onOpen={onOpen} />);
  await screen.findByRole('heading', { name: 'Applications' });
};
const col = (name: string) => screen.getByRole('region', { name, hidden: true });
const drop = (id: number, over: string | null) => act(async () => onDragEnd({ active: { id }, over: over ? { id: over } : null } as never));
const keyDrop = (id: number, over: string) => act(async () => onDragEnd({ active: { id }, over: { id: over }, activatorEvent: new KeyboardEvent('keydown', { code: 'Space' }) } as never));

beforeEach(() => {
  patches = [];
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast).mockClear();
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs: store })),
    http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push({ id: String(params.id), body });
      store = store.map((j) => (String(j.id) === params.id ? { ...j, statusChangedAt: new Date().toISOString(), status: body.status as never, outcome: (body.outcome as never) ?? null } : j));
      return HttpResponse.json({});
    }),
  );
});
afterEach(() => localStorage.clear());

describe('Board', () => {
  it('a card\'s 💬 opens that job\'s chat and not the detail', async () => {
    const onOpen = vi.fn(), onChat = vi.fn();
    store = [job(7, { company: 'Acme', hasChat: true, status: 'applied' })];
    renderWithClient(<Harness onOpen={onOpen} onChat={onChat} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about Acme, has a chat' }));
    expect(onChat).toHaveBeenCalledWith(7);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('has the five stages only, each open even when empty, and an undecided, snoozed or filtered job is nowhere on it', async () => {
    const mine = { jobId: 6 }, copy = { jobId: 7 };
    store = [job(1, { status: 'ingested' }), job(2, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(3, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }), job(4, { status: 'snoozed' }),
      job(5, { status: 'ingested', followUpOn: localDay() }), job(6, { status: 'done' }), job(7, { status: 'done' }),
      job(8, { status: 'applied', followUpOn: localDay() }), job(9, { status: 'done' })];
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: store, rejected: [mine], duplicates: [copy] })));
    await view(store);
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation']);
    // A due application is in Follow up and in its column.
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('data-job-id'))).toEqual(['8']);
    expect(screen.getByRole('button', { name: 'Finished 1' })).toBeTruthy();
    for (const c of ['Screening', 'Negotiation']) expect(col(c).hasAttribute('data-collapsed')).toBe(false);
    expect(within(col('Screening')).getByText('Nothing here.')).toBeTruthy();
  });

  it('a column shows what is due first, the most overdue first, then best fit', async () => {
    await view([job(1, { status: 'applied', score: 9 }), job(2, { status: 'applied', score: 2, followUpOn: localDay() }), job(3, { status: 'applied', score: 1, followUpOn: '2026-01-01' }),
      job(4, { status: 'applied', score: 5 }), job(5, { status: 'applied', score: 7, followUpOn: '2099-01-01' })]);
    expect(within(col('Applied')).getAllByRole('article').map((a) => a.getAttribute('data-job-id'))).toEqual(['3', '2', '1', '5', '4']);
  });

  describe('drops are gated by canMove', () => {
    describe('a drop on Snoozed opens the time menu and sends nothing until a time is chosen', () => {
      const NOW = new Date(2026, 11, 17, 10, 0);
      beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
      afterEach(() => vi.useRealTimers());
      const card = () => document.querySelector<HTMLElement>('article[data-job-id="1"]')!;
      const menu = async () => { const m = await screen.findByRole('menu', { name: 'Snooze Co1 for' }); expect(m.textContent!.startsWith('Snooze Co1 for')).toBe(true); return m; };
      it('3 days sends snoozed with the time computed now and from the status the card was in', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        const m = await menu();
        expect(patches).toEqual([]);
        expect(within(col('Applied')).getByText('Co1')).toBeTruthy(); // the card stays until a time is chosen
        fireEvent.click(within(m).getByRole('menuitem', { name: /^3 days/ }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'applied', snoozeUntil: new Date(NOW.getTime() + 72 * 3_600_000).toISOString() } }]));
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      });
      it('1 week sends snoozed with the time computed now and from the status the card was in', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        const m = await menu();
        expect(patches).toEqual([]);
        expect(within(col('Applied')).getByText('Co1')).toBeTruthy(); // the card stays until a time is chosen
        vi.setSystemTime(new Date(NOW.getTime() + 600_000)); // ten minutes pass before the pick, so the wake time is worked out at the pick
        fireEvent.click(within(m).getByRole('menuitem', { name: /^1 week/ }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'applied', snoozeUntil: new Date(NOW.getTime() + 600_000 + 168 * 3_600_000).toISOString() } }]));
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      });
      it('the menu hangs from a fixed zero-height span over the column', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        await menu();
        const anchor = document.querySelector<HTMLElement>('span[aria-haspopup="menu"]')!;
        expect(anchor.style.position).toBe('fixed');
        expect(anchor.style.height).toBe('0px');
      });
      it('Escape sends nothing, closes the menu and puts focus back on the card', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        const m = await menu();
        fireEvent.keyDown(m, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(card()));
        expect(patches).toEqual([]);
        expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
      });
      const answer = (status: number, body: object) => server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => { patches.push({ id: String(params.id), body: (await request.json()) as Record<string, unknown> }); return HttpResponse.json(body, { status }); }));
      it('a drop that cleared a due follow-up says so', async () => {
        answer(200, { eventId: 7, followUpCleared: true });
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'screening');
        await waitFor(() => expect(vi.mocked(toast).mock.calls[0]?.[0]).toBe('Moved Co1 to Screening. Follow-up cleared.'));
      });
      it('a snooze toasts "Snoozed <company> until <time>." with Undo, and Undo sends the move\'s event; a a plain move toasts with Undo too', async () => {
        answer(200, { eventId: 7 });
        const undone: unknown[] = [];
        server.use(http.post('*/api/jobs/:id/status/undo', async ({ request }) => { undone.push(await request.json()); return HttpResponse.json({}); }));
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        await drop(2, 'screening');
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        expect(vi.mocked(toast).mock.calls[0]).toMatchObject(['Moved Co2 to Screening.', { undo: { said: 'Co2 is back in Applied.' } }]);
        vi.mocked(toast).mockClear();
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^3 hours/ }));
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        const [text, opts] = vi.mocked(toast).mock.calls[0] as unknown as [string, { undo: { run: () => void } }];
        expect(text).toBe('Snoozed Co1 until Thu, Dec 17, 1:00 PM.');
        expect(opts.undo).toBeTruthy();
        opts.undo.run();
        await waitFor(() => expect(undone).toEqual([{ eventId: 7 }]));
      });
      it('no wake date: Until I bring it back sends snoozeForever with no snoozeUntil and toasts "Snoozed <job>, no wake date." with Undo', async () => {
        answer(200, { eventId: 7 });
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Until I bring it back' }));
        await waitFor(() => expect(patches).toHaveLength(1));
        expect(patches[0].body).toEqual({ status: 'snoozed', from: 'applied', snoozeForever: true });
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        const [text, opts] = vi.mocked(toast).mock.calls[0] as unknown as [string, { undo: object }];
        expect([text, !!opts.undo]).toEqual(['Snoozed Co1, no wake date.', true]);
      });
      it('no wake date: Try again after a refused one reopens the menu, and a retry from another page resends snoozeForever', async () => {
        answer(500, { message: 'Server is busy.' });
        store = [job(1, { status: 'applied' })];
        const r = renderWithClient(<Harness />);
        await screen.findByRole('heading', { name: 'Applications' });
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Until I bring it back' }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        const again = (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick;
        r.unmount();
        answer(200, { eventId: 8 });
        act(() => again());
        await waitFor(() => expect(patches).toHaveLength(2));
        expect(patches[1].body).toEqual({ status: 'snoozed', from: 'applied', snoozeForever: true });
      });
      it('a refused snooze toasts "Couldn\'t snooze" with Try again once, and a 409 has no Try again', async () => {
        answer(500, { message: 'Server is busy.' });
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^1 hour/ }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        expect(vi.mocked(toast.error).mock.calls[0][0]).toBe("Couldn't snooze Co1. Server is busy.");
        expect(vi.mocked(toast.error).mock.calls[0][1]).toMatchObject({ action: { label: 'Try again' } });
        vi.mocked(toast.error).mockClear();
        answer(409, { message: 'This job has moved since you opened it.' });
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^1 hour/ }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        expect(vi.mocked(toast.error).mock.calls[0][0]).toBe("Couldn't snooze Co1. This job has moved since you opened it.");
        expect(vi.mocked(toast.error).mock.calls[0][1]).not.toHaveProperty('action');
      });
      it('Try again after a refused snooze reopens the time menu and sends nothing until a time is picked', async () => {
        answer(500, { message: 'Server is busy.' });
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^1 hour/ }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
        const again = (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick;
        act(() => again());
        const m = await menu();
        expect(patches).toHaveLength(1); // the retry itself sent nothing
        answer(200, { eventId: 8 });
        fireEvent.click(within(m).getByRole('menuitem', { name: /^3 hours/ }));
        await waitFor(() => expect(patches).toHaveLength(2));
        expect(patches[1].body).toMatchObject({ status: 'snoozed', from: 'applied', snoozeUntil: new Date(NOW.getTime() + 3 * 3_600_000).toISOString() });
      });
      it('Try again after a refused Specify reopens the dialog at the time typed and sends nothing until it is submitted', async () => {
        answer(500, { message: 'Server is busy.' });
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Pick a date and time…' }));
        const dlg = await screen.findByRole('dialog', { name: 'Snooze Co1 until' });
        fireEvent.change(within(dlg).getByLabelText('Date'), { target: { value: '2026-12-25' } });
        fireEvent.change(within(dlg).getByLabelText('Time'), { target: { value: '15:30' } });
        fireEvent.click(within(dlg).getByRole('button', { name: 'Snooze' }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        const again = (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick;
        act(() => again());
        const back = await screen.findByRole('dialog', { name: 'Snooze Co1 until' });
        expect(screen.queryByRole('menu')).toBeNull();
        expect([(within(back).getByLabelText('Date') as HTMLInputElement).value, (within(back).getByLabelText('Time') as HTMLInputElement).value]).toEqual(['2026-12-25', '15:30']);
        expect(patches).toHaveLength(1); // the retry itself sent nothing
        answer(200, { eventId: 8 });
        fireEvent.click(within(back).getByRole('button', { name: 'Snooze' }));
        await waitFor(() => expect(patches).toHaveLength(2));
        expect(patches[1].body.snoozeUntil).toBe(new Date(2026, 11, 25, 15, 30).toISOString());
      });
      it('Try again from another page (the Board unmounted) sends at once: a menu choice from now, not from the first try', async () => {
        answer(500, { message: 'Server is busy.' });
        store = [job(1, { status: 'applied' })];
        const r = renderWithClient(<Harness />);
        await screen.findByRole('heading', { name: 'Applications' });
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^1 hour/ }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        const again = (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action.onClick;
        r.unmount();
        vi.setSystemTime(new Date(NOW.getTime() + 600_000)); // ten minutes pass on the other page
        answer(200, { eventId: 8 });
        act(() => again());
        await waitFor(() => expect(patches).toHaveLength(2));
        expect(patches[1].body).toMatchObject({ status: 'snoozed', from: 'applied', snoozeUntil: new Date(NOW.getTime() + 600_000 + 3_600_000).toISOString() });
      });
      it('a keyboard drop takes the same path and its move carries from', async () => {
        await view([job(1, { status: 'screening' })]);
        await keyDrop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^1 hour/ }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'screening', snoozeUntil: new Date(NOW.getTime() + 3_600_000).toISOString() } }]));
      });
      it('Pick a date and time… opens the dialog (no move yet); Snooze sends that time, Cancel sends nothing and returns focus to the card', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Pick a date and time…' }));
        const dlg = await screen.findByRole('dialog', { name: 'Snooze Co1 until' });
        expect(patches).toEqual([]);
        fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(card()));
        expect(patches).toEqual([]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Pick a date and time…' }));
        fireEvent.click(within(await screen.findByRole('dialog', { name: 'Snooze Co1 until' })).getByRole('button', { name: 'Snooze' }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'applied', snoozeUntil: new Date(2026, 11, 18, 9, 0).toISOString() } }]));
      });
    });
    it('a drag refused with 409 (the card moved elsewhere) toasts the reason and puts the card back', async () => {
      await view([job(1, { status: 'applied' })]);
      server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'This job has moved since you opened it.' }, { status: 409 })));
      await drop(1, 'screening');
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('moved since you opened it'), expect.not.objectContaining({ action: expect.anything() })));
      expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
    });
    it('nothing moves to Being read or To decide from the board', async () => {
      await view([job(1, { status: 'applied' })]);
      await drop(1, 'initialized');
      await drop(1, 'ingested');
      expect(patches).toEqual([]);
    });
    it('the targets are the five stages, Snooze and Finished', async () => {
      await view([job(1, { status: 'applied' })]);
      expect([...droppables.keys()].sort()).toEqual(['applied', 'done', 'interviewing', 'negotiation', 'offered', 'screening', 'snoozed']);
    });
  });

  describe('wide screen: a column title folds and opens it', () => {
    beforeEach(() => localStorage.removeItem('jh.boardFolded'));
    const stored = () => localStorage.getItem('jh.boardFolded');
    it('the title folds an open column to a strip with its count, and the strip opens it', async () => {
      await view([job(1, { status: 'applied', followUpOn: localDay(), isNew: true })]);
      const fold = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
      expect([fold.getAttribute('aria-expanded'), fold.title]).toEqual(['true', 'Fold Applied']);
      fireEvent.click(fold);
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(true);
      expect(within(col('Applied')).queryByRole('article')).toBeNull();
      expect(stored()).toBe('{"applied":true}');
      fireEvent.click(within(col('Applied')).getByRole('button', { name: 'Open Applied, 1 job, 1 to follow up, 1 new' }));
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(false);
      expect(stored()).toBe('{"applied":false}');
    });
    it('a card dropped on a folded column lands and the column stays folded with the new count', async () => {
      await view([job(1, { status: 'negotiation' }), job(2, { status: 'applied' })]);
      fireEvent.click(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }));
      await drop(1, 'applied');
      await waitFor(() => expect(patches).toEqual([{ id: '1', body: expect.objectContaining({ status: 'applied' }) }]));
      await waitFor(() => expect(within(col('Applied')).getByText('2')).toBeTruthy());
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(true);
    });
    describe('a keyboard drop onto a folded column', () => {
      const foldedApplied = async () => {
        await view([job(1, { status: 'negotiation' }), job(2, { status: 'applied' })]);
        fireEvent.click(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }));
        await keyDrop(1, 'applied');
        await waitFor(() => expect(within(col('Applied')).getByText('2')).toBeTruthy());
      };
      it('puts focus on that column\'s strip button', async () => {
        await foldedApplied();
        expect(document.activeElement).toBe(within(col('Applied')).getByRole('button', { name: /^Open Applied/ }));
      });
      it('leaves nothing pending: opening the strip and starting then cancelling a drag does not pull focus to the card', async () => {
        await foldedApplied();
        fireEvent.click(within(col('Applied')).getByRole('button', { name: /^Open Applied/ }));
        const header = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
        header.focus();
        const card = screen.getByText('Co2').closest('article')!;
        fireEvent.keyDown(card, { key: ' ', code: 'Space' });
        await waitFor(() => expect(document.body.textContent).toMatch(LIFTED));
        fireEvent.keyDown(card, { key: 'Escape', code: 'Escape' });
        await waitFor(() => expect(document.body.textContent).not.toMatch(LIFTED));
        expect(document.activeElement).not.toBe(screen.getByText('Co1').closest('article'));
      });
    });
    it('a keyboard drop into an empty (rule-folded) column focuses the moved card', async () => {
      await view([job(1, { status: 'negotiation' }), job(2, { status: 'applied' })]);
      await keyDrop(1, 'screening');
      await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
      await waitFor(() => expect(document.activeElement).toBe(within(col('Screening')).getByText('Co1').closest('article')));
    });
  it('a mouse drop of the card that has focus takes focus with it; one of another card moves none', async () => {
    await view([job(1, { status: 'applied' }), job(2, { status: 'applied' }), job(3, { status: 'offered' })]);
    const cardIn = (name: string, co: string) => within(col(name)).getByText(co).closest('article')!;
    cardIn('Applied', 'Co1').focus(); // the press that starts the drag focuses it
    await drop(1, 'screening');
    await waitFor(() => expect(document.activeElement).toBe(cardIn('Screening', 'Co1')));
    cardIn('Offered', 'Co3').focus();
    await drop(2, 'screening');
    await waitFor(() => expect(within(col('Screening')).getByText('Co2')).toBeTruthy());
    expect(document.activeElement).toBe(cardIn('Offered', 'Co3'));
  });
    it('a rejected keyboard drop leaves nothing pending: a later pointer move of the job there does not steal focus', async () => {
      await view([job(1, { status: 'negotiation' }), job(2, { status: 'applied' })]);
      let reject = true;
      server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
        if (reject) return HttpResponse.json({ message: 'Cannot move there' }, { status: 400 });
        const body = (await request.json()) as Record<string, unknown>;
        store = store.map((j) => (String(j.id) === params.id ? { ...j, status: body.status as never } : j));
        return HttpResponse.json({});
      }));
      await keyDrop(1, 'screening');
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      // The refusal puts focus back on the card a frame later. Move it off: a mouse drop of the card that has focus takes focus with it.
      await waitFor(() => expect(document.activeElement).toBe(within(col('Negotiation')).getByText('Co1').closest('article')));
      const other = within(col('Applied')).getByText('Co2').closest('article')!;
      other.focus();
      reject = false;
      await drop(1, 'screening');
      await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(document.activeElement).toBe(other);
    });
    it('a rejected keyboard drop does not clear another card\'s pending keyboard drop: that card still gets focus', async () => {
      await view([job(1, { status: 'negotiation' }), job(2, { status: 'negotiation' }), job(3, { status: 'applied' })]);
      let releaseA!: () => void; const gateA = new Promise<void>((r) => { releaseA = r; });
      let releaseB!: () => void; const gateB = new Promise<void>((r) => { releaseB = r; });
      server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        if (params.id === '1') { await gateA; return HttpResponse.json({ message: 'Cannot move there' }, { status: 400 }); }
        if (params.id === '2') await gateB; // card 2's own PATCH is held, so its drop is still out when card 1 is refused
        store = store.map((j) => (String(j.id) === params.id ? { ...j, status: body.status as never } : j));
        return HttpResponse.json({});
      }));
      await keyDrop(1, 'screening');
      (document.activeElement as HTMLElement | null)?.blur();
      await act(async () => { onDragEnd({ active: { id: 2 }, over: { id: 'screening' }, activatorEvent: new KeyboardEvent('keydown', { code: 'Space' }) } as never); releaseA(); await new Promise((r) => setTimeout(r, 150)); });
      expect(toast.error).toHaveBeenCalled();
      await act(async () => { releaseB(); await new Promise((r) => setTimeout(r, 150)); });
      await waitFor(() => expect(within(col('Screening')).getByText('Co2')).toBeTruthy());
      expect(document.activeElement).toBe(within(col('Screening')).getByText('Co2').closest('article'));
    });
    it('a rejected keyboard drop superseded by another move still leaves nothing pending: a later move there does not steal focus', async () => {
      await view([job(1, { status: 'negotiation' }), job(2, { status: 'applied' }), job(3, { status: 'negotiation' })]);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      let rejectOne = true;
      server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        if (params.id === '1' && rejectOne) { await gate; return HttpResponse.json({ message: 'Cannot move there' }, { status: 400 }); }
        store = store.map((j) => (String(j.id) === params.id ? { ...j, status: body.status as never } : j));
        return HttpResponse.json({});
      }));
      await keyDrop(1, 'screening');
      await drop(3, 'applied');
      await waitFor(() => expect(within(col('Applied')).getByText('Co3')).toBeTruthy());
      release();
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      await waitFor(() => expect(within(col('Negotiation')).getByText('Co1')).toBeTruthy());
      (document.activeElement as HTMLElement | null)?.blur();
      rejectOne = false;
      await drop(1, 'screening');
      await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(document.activeElement).not.toBe(within(col('Screening')).getByText('Co1').closest('article'));
    });
    describe('a rejected keyboard move', () => {
      // PATCH of a job in `rejected` waits for release(), then answers 400; other jobs move. The card shows in the target column first.
      const gated = () => {
        let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
        server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          if (params.id === '1') { await gate; return HttpResponse.json({ message: 'Cannot move there' }, { status: 400 }); }
          store = store.map((j) => (String(j.id) === params.id ? { ...j, status: body.status as never, outcome: (body.outcome as never) ?? null } : j));
          return HttpResponse.json({});
        }));
        return release;
      };
      // Each of jobs 1 and 2 has its own PATCH, answered 400 on release(id) (no id: both); `lands` is a job whose PATCH succeeds on its release instead.
      const rejectEach = (lands = '') => {
        const open: Record<string, () => void> = {}; const gate: Record<string, Promise<void>> = {};
        for (const id of ['1', '2']) gate[id] = new Promise<void>((r) => { open[id] = r; });
        server.use(
          http.get('*/api/jobs', () => HttpResponse.json({ jobs: store })),
          http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
            const id = String(params.id);
            await gate[id];
            if (id !== lands) return HttpResponse.json({ message: 'Cannot move there' }, { status: 400 });
            const body = (await request.json()) as Record<string, unknown>;
            store = store.map((j) => (String(j.id) === id ? { ...j, status: body.status as never } : j));
            return HttpResponse.json({});
          }),
        );
        return { release: (id?: string) => { for (const i of id ? [id] : ['1', '2']) open[i](); } };
      };
      const card = (column: string, co: string) => within(col(column)).getByText(co).closest('article');
      const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)); });
      // Animation frames the test runs itself (`now`: the first one synchronously, as the rescue schedules it, before React commits the rollback).
      let raf: { mockRestore: () => void } | undefined;
      afterEach(() => raf?.mockRestore());
      const frames = (now = false) => {
        const queue: FrameRequestCallback[] = [];
        let first = now;
        raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { if (first) { first = false; cb(0); } else queue.push(cb); return queue.length; });
        return () => { for (const cb of queue.splice(0)) cb(0); };
      };
      const rejectedBack = async () => { await waitFor(() => expect(toast.error).toHaveBeenCalled()); await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy()); await settle(); };

      it('a slowly rejected keyboard drop puts focus on the card back in its own column', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
        release();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('a rejected keyboard drop into a column the user folded moves focus from its strip to the card', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(within(col('Screening')).getByRole('button', { name: /^Open Screening/ })));
        release();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('a rejected keyboard drop leaves focus where the user moved it in the target column', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'screening' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
        const co2 = card('Screening', 'Co2')!;
        act(() => co2.focus());
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(co2);
      });
      it('a rejected keyboard drop leaves focus on a control the user moved to elsewhere', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'screening' }), job(3, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
        const header = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
        act(() => header.focus());
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(header);
      });
      it('a rejected keyboard drop leaves focus on the page where the user\'s click on blank space put it', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'screening' }), job(3, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
        const header = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
        act(() => header.focus());
        const run = frames();
        release();
        // The rejection is handled, the card not back yet (no frame has run): the user clicks blank page, so focus is lost by them.
        await waitFor(() => expect(toast.error).toHaveBeenCalled());
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); header.blur(); });
        await waitFor(() => { act(run); expect(within(col('Applied')).getByText('Co1')).toBeTruthy(); });
        act(run);
        expect(document.activeElement).toBe(document.body);
      });
      it('a rejected keyboard drop into a folded column waits for the card to be back before it moves focus', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        const strip = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        await waitFor(() => expect(document.activeElement).toBe(strip));
        // The first frame runs before the rollback renders: the card is in no column then (a folded one shows no cards), not yet back.
        const run = frames(true);
        release();
        await waitFor(() => expect(toast.error).toHaveBeenCalled());
        await waitFor(() => { act(run); expect(document.activeElement).toBe(card('Applied', 'Co1')); });
      });
      it('two keyboard drops in flight, the first rejected: the second card keeps focus', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(card('Screening', 'Co2'));
      });
      it('a rejected keyboard drop into a folded column does not take the strip from a later keyboard drop there', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        const strip = () => within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(strip()));
        await keyDrop(2, 'screening');
        await waitFor(() => expect(store.find((j) => j.id === 2)?.status).toBe('screening'));
        await settle();
        act(() => strip().focus());
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(strip());
      });
      it('two keyboard drops into an open column rejected together: focus goes to the card dropped last', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
      });
      // Each job's PATCH is rejected on its own release.
      describe('an earlier keyboard drop rejected after a later one', () => {
        const setup = async () => {
          await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
          const { release } = rejectEach();
          await keyDrop(1, 'screening');
          await keyDrop(2, 'screening');
          await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
          const rejectSecondFirst = async () => { release('2'); await waitFor(() => expect(within(col('Applied')).getByText('Co2')).toBeTruthy()); await settle(); };
          const rejectFirst = async () => { release('1'); await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy()); await settle(); await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1'))); };
          return { rejectSecondFirst, rejectFirst };
        };
        it('still gets its card back in focus (slow refetch)', async () => {
          const { rejectSecondFirst, rejectFirst } = await setup();
          act(() => card('Screening', 'Co1')!.focus());
          await rejectSecondFirst();
          await rejectFirst();
          expect(document.activeElement).toBe(card('Applied', 'Co1'));
        });
        it('still gets its card back in focus when the user focused it after the later rejection', async () => {
          const { rejectSecondFirst, rejectFirst } = await setup();
          await rejectSecondFirst();
          await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2'))); // Co2's rescue must land before Co1 is focused, or it steals focus later
          act(() => card('Screening', 'Co1')!.focus());
          await rejectFirst();
          expect(document.activeElement).toBe(card('Applied', 'Co1'));
        });
      });
      it('the earlier drop rejected first: the pending later card stays in its column with focus, then is rescued on its own rejection', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        release('1');
        await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy());
        await settle();
        expect(within(col('Screening')).getByText('Co2')).toBeTruthy();
        expect(document.activeElement).toBe(card('Screening', 'Co2'));
        release('2');
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
        await settle(); await settle();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
      });
      it('a list refresh while both drops are pending leaves both in their column; the later card gets focus back when both are rejected', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        await act(async () => { await qcRef.invalidateQueries({ queryKey: ['jobs'] }); }); // the pending-jobs poll
        await settle();
        expect(within(col('Screening')).getByText('Co2')).toBeTruthy(); expect(within(col('Screening')).getByText('Co1')).toBeTruthy();
        expect(document.activeElement).toBe(card('Screening', 'Co2'));
        release('1');
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        await settle();
        release('2');
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
        await settle(); await settle();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
      });
      it('a later move that already succeeded leaves the earlier pending card in its column with focus, and does not hold back its rescue', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach('2');
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        act(() => (card('Screening', 'Co1') as HTMLElement).focus());
        release('2'); // Co2's move lands; its refetch leaves the still-pending Co1 where it is, with focus
        await settle();
        expect(within(col('Screening')).getByText('Co1')).toBeTruthy();
        expect(document.activeElement).toBe(card('Screening', 'Co1'));
        release('1');
        await waitFor(() => expect(toast.error).toHaveBeenCalled());
        await settle();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('a refresh with two pending cards leaves both in place; rejected together, focus goes to the later card', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        await act(async () => { await qcRef.invalidateQueries({ queryKey: ['jobs'] }); }); // the pending-jobs poll
        await settle();
        expect(within(col('Screening')).getByText('Co2')).toBeTruthy();
        expect(document.activeElement).toBe(card('Screening', 'Co2'));
        release();
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
        await settle(); await settle();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
      });
      it('an earlier rejected move still gets focus back when a frame runs between its rejection and its rollback render', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        act(() => card('Screening', 'Co1')!.focus());
        // Manual frames; the rescue scheduled second (job 1's, from its catch, before its rollback renders) first runs the frame due.
        const queue: FrameRequestCallback[] = []; let calls = 0;
        raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { if (++calls === 2) for (const f of queue.splice(0)) f(0); queue.push(cb); return calls; });
        const run = () => { for (const f of queue.splice(0)) f(0); };
        release('2');
        await waitFor(() => expect(within(col('Applied')).getByText('Co2')).toBeTruthy());
        expect(document.activeElement).toBe(card('Screening', 'Co1'));
        release('1');
        await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy());
        for (let i = 0; i < 5; i++) act(run);
        await settle();
        expect(calls).toBeGreaterThanOrEqual(2);
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
      });
      it('focus on nothing belongs to the latest keyboard move still out (V3)', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(2, 'screening');
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
        act(() => (document.activeElement as HTMLElement).blur());
        release('2');
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
        await settle();
        expect(document.activeElement).not.toBe(card('Applied', 'Co2'));
        expect(document.activeElement).toBe(document.body);
      });
      it('the user folds the target column while the drop is in flight: rejection leaves focus on the strip they folded', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'screening' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
        const header = within(col('Screening')).getByRole('button', { name: /^Screening\s*\d/ });
        act(() => header.focus());
        fireEvent.click(header);
        const strip = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        expect(document.activeElement).toBe(strip);
        release();
        await rejectedBack();
        expect(col('Screening').hasAttribute('data-collapsed')).toBe(true);
        expect(document.activeElement).toBe(strip);
      });
      it('folded target: the user tabs away and back to the strip before the rejection; focus stays on the strip', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        const strip = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        await waitFor(() => expect(document.activeElement).toBe(strip));
        const header = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
        fireEvent.keyDown(strip, { key: 'Tab' }); act(() => header.focus());
        fireEvent.keyDown(header, { key: 'Tab', shiftKey: true }); act(() => strip.focus());
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(strip);
      });
      it('a later move rejected first: the earlier pending card stays in its column with focus, and is still rescued on its own rejection', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co2')));
        act(() => (card('Screening', 'Co1') as HTMLElement).focus());
        release('2'); // its refetch leaves the still-pending Co1 where it is, with focus
        await settle();
        expect(within(col('Screening')).getByText('Co1')).toBeTruthy();
        expect(document.activeElement).toBe(card('Screening', 'Co1'));
        release('1');
        await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
        await settle();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('the user opens then refolds the strip the drop focused: rejection leaves focus on the strip they folded', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        const strip0 = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        await waitFor(() => expect(document.activeElement).toBe(strip0));
        fireEvent.pointerDown(strip0); fireEvent.click(strip0);
        await waitFor(() => expect(col('Screening').hasAttribute('data-collapsed')).toBe(false));
        const header = within(col('Screening')).getByRole('button', { name: /^Screening\s*\d/ });
        if (document.activeElement !== header) act(() => header.focus());
        fireEvent.pointerDown(header); fireEvent.click(header);
        const strip = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        if (document.activeElement !== strip) act(() => strip.focus());
        expect(document.activeElement).toBe(strip);
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(strip);
      });
      it('the window loses and regains focus while the strip holds it: rejection still moves focus to the card', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'screening');
        const strip = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        await waitFor(() => expect(document.activeElement).toBe(strip));
        // What a browser does on a window switch: blur then focus on the still-active element.
        act(() => { strip.dispatchEvent(new FocusEvent('blur')); strip.dispatchEvent(new FocusEvent('focus')); });
        await settle();
        expect(document.activeElement).toBe(strip);
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('an earlier rejection does not take a later drop\'s strip in another folded column', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true,"interviewing":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(within(col('Screening')).getByRole('button', { name: /^Open Screening/ })));
        act(() => card('Applied', 'Co2')!.focus());
        await keyDrop(2, 'interviewing');
        const stripI = within(col('Interviewing')).getByRole('button', { name: /^Open Interviewing/ });
        await waitFor(() => expect(document.activeElement).toBe(stripI));
        release('1');
        await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy());
        await settle(); await settle();
        expect(document.activeElement).toBe(stripI);
      });
      it('an earlier rejection does not take a later drop\'s strip in the same folded column', async () => {
        localStorage.setItem('jh.boardFolded', '{"screening":true}');
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const { release } = rejectEach();
        await keyDrop(1, 'screening');
        const strip = within(col('Screening')).getByRole('button', { name: /^Open Screening/ });
        await waitFor(() => expect(document.activeElement).toBe(strip));
        act(() => card('Applied', 'Co2')!.focus());
        await keyDrop(2, 'screening');
        await waitFor(() => expect(document.activeElement).toBe(within(col('Screening')).getByRole('button', { name: /^Open Screening/ })));
        release('1');
        await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy());
        await settle(); await settle();
        expect(document.activeElement).toBe(within(col('Screening')).getByRole('button', { name: /^Open Screening/ }));
        release('2');
        await waitFor(() => expect(within(col('Applied')).getByText('Co2')).toBeTruthy());
        await settle(); await settle();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
      });
      const stripDrop = async (to = 'screening', name = 'Screening') => {
        localStorage.setItem('jh.boardFolded', JSON.stringify({ [to]: true }));
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, to);
        const strip = within(col(name)).getByRole('button', { name: new RegExp('^Open ' + name) });
        await waitFor(() => expect(document.activeElement).toBe(strip));
        return { release, strip };
      };
      it('Alt+Tab away and back (Alt keydown reaches the page) still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Alt', code: 'AltLeft', altKey: true });
        act(() => { strip.dispatchEvent(new FocusEvent('blur')); strip.dispatchEvent(new FocusEvent('focus')); });
        fireEvent.keyUp(strip, { key: 'Alt', code: 'AltLeft' });
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('Cmd+Tab away and back still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Meta', code: 'MetaLeft', metaKey: true });
        act(() => { strip.dispatchEvent(new FocusEvent('blur')); strip.dispatchEvent(new FocusEvent('focus')); });
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('a lone Shift press on the strip still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
        fireEvent.keyUp(strip, { key: 'Shift', code: 'ShiftLeft' });
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('Ctrl+Tab to another browser tab and back still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
        act(() => { strip.dispatchEvent(new FocusEvent('blur')); strip.dispatchEvent(new FocusEvent('focus')); });
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('the drop\'s Space auto-repeats after the strip took focus; still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: ' ', code: 'Space', repeat: true });
        fireEvent.keyUp(strip, { key: ' ', code: 'Space' });
        release();
        await rejectedBack();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('a keyboard drop to Finished moves focus to the card beside the one that left', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        await keyDrop(1, 'done');
        fireEvent.click(await screen.findByRole('button', { name: 'Rejected' }));
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
      });
      it('a rejected keyboard drop to Finished puts focus on the card back in its column', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'done');
        fireEvent.click(await screen.findByRole('button', { name: 'Rejected' }));
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
        release();
        await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co1')));
      });
      it('a rejected pointer drop does not move focus onto the card', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        const header = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
        header.focus();
        await drop(1, 'screening');
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(header);
      });
    });
    it('focus stays on the header or strip button through fold, open, fold', async () => {
      await view([job(2, { status: 'applied' })]);
      const header = within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ });
      header.focus();
      fireEvent.click(header);
      const strip = within(col('Applied')).getByRole('button', { name: /^Open Applied/ });
      expect(document.activeElement).toBe(strip);
      fireEvent.click(strip);
      expect(document.activeElement).toBe(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }));
    });
    it('a fold is remembered across a remount', async () => {
      localStorage.setItem('jh.boardFolded', '{"applied":true}');
      await view([job(2, { status: 'applied' })]);
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(true);
    });
    it('a never-touched column with cards stays open', async () => {
      await view([job(2, { status: 'applied' })]);
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(false);
    });
    it('a folded column with cards has no section tooltip', async () => {
      await view([job(2, { status: 'applied' })]);
      fireEvent.click(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }));
      expect(col('Applied').getAttribute('title')).toBeNull();
    });
  });

  describe('phone: one list at a time', () => {
    const real = window.matchMedia;
    beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: q === '(width < 840px) or (height < 480px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; });
    afterEach(() => { window.matchMedia = real; });
    const stages = () => within(screen.getByRole('group', { name: 'Stage' })).getAllByRole('button');
    const jobs = () => [job(1, { status: 'applied', followUpOn: localDay() }), job(2, { status: 'screening' }), job(3, { status: 'ingested' }), job(4, { status: 'done', ended: 'withdrew' })];
    const listed = () => screen.queryAllByRole('article').map((a) => a.getAttribute('data-job-id'));

    it('a button per stage and Finished, with counts; one list shows, as rows, and nothing drags', async () => {
      await view(jobs());
      expect(stages().map((b) => b.textContent)).toEqual(['Applied 1', 'Screening 1', 'Interviewing 0', 'Offered 0', 'Negotiation 0', 'Finished 1']);
      expect(stages().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent)).toEqual(['Applied 1']);
      expect(listed()).toEqual(['1']);
      expect(screen.getByRole('button', { name: 'Follow up with Co1' })).toBeTruthy();
      expect(screen.queryAllByRole('region')).toEqual([]);
      expect(document.querySelector('[aria-roledescription], .touch-none')).toBeNull();
      fireEvent.click(stages()[1]);
      expect(listed()).toEqual(['2']);
      fireEvent.click(stages()[5]);
      expect(listed()).toEqual(['4']);
      expect(screen.getByText(/^Withdrew [A-Z][a-z]{2} \d+$/)).toBeTruthy();
      fireEvent.click(stages()[2]);
      expect(screen.getByRole('heading', { name: 'Nothing in Interviewing' })).toBeTruthy();
    });

    it('moving an overdue follow-up with the row\'s bell leaves focus on the row, before the save is answered', async () => {
      let answer!: () => void;
      const held = new Promise<void>((r) => { answer = r; });
      server.use(http.patch('*/api/jobs/:id', async ({ request }) => {
        const body = (await request.json()) as { followUpOn: string };
        await held;
        store = store.map((j) => (j.id === 1 ? { ...j, followUpOn: body.followUpOn } : j));
        return HttpResponse.json({});
      }));
      await view(jobs());
      const bell = screen.getByRole('button', { name: 'Follow up with Co1' });
      bell.focus();
      fireEvent.keyDown(bell, { key: 'Enter' });
      fireEvent.click(await screen.findByRole('menuitem', { name: /^In 1 week/ }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Follow up with Co1' })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('article')));
      answer();
    });
  });

  it('Finished is its own list, newest first, each with how it ended and the date, and a way back', async () => {
    const at = (d: number) => `2026-12-${String(d).padStart(2, '0')}T12:00:00Z`;
    store = [job(1, { status: 'done', ended: 'rejected', statusChangedAt: at(2) }), job(2, { status: 'done', ended: 'noReply', statusChangedAt: at(20) }),
      job(3, { status: 'done', ended: 'accepted', statusChangedAt: at(9) }), job(4, { status: 'done', sameCopy: true, statusChangedAt: at(1) }), job(5, { status: 'done', statusChangedAt: at(1) })];
    renderWithClient(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finished 5' }));
    expect(screen.getByRole('heading', { name: 'Finished 5' })).toBeTruthy();
    expect(screen.getAllByRole('article').map((a) => a.querySelector('[data-line]')!.textContent)).toEqual(['No reply Dec 20', 'Accepted Dec 9', 'Rejected Dec 2', 'Same job as another Dec 1', 'Filtered Dec 1']);
    fireEvent.click(screen.getByRole('button', { name: 'Back to applications' }));
    expect(screen.getByRole('region', { name: 'Applied' })).toBeTruthy();
  });

  describe('Try again after a refused drop', () => {
    const refuseOnce = () => {
      let refused = false;
      server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
        if (!refused) { refused = true; return HttpResponse.json({ message: 'nope' }, { status: 500 }); }
        const body = (await request.json()) as Record<string, unknown>;
        store = store.map((j) => (String(j.id) === params.id ? { ...j, status: body.status as never } : j));
        return HttpResponse.json({ eventId: 7 });
      }));
    };
    const tryAgain = async () => {
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      const action = (vi.mocked(toast.error).mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action;
      // The pressed button has focus, and goes with its message a moment later.
      const toaster = document.body.appendChild(Object.assign(document.createElement('ol'), { innerHTML: '<li><button>Try again</button></li>' }));
      toaster.setAttribute('data-message-bar', '');
      act(() => toaster.querySelector('button')!.focus());
      await act(async () => action.onClick());
      await act(() => new Promise((r) => setTimeout(r, 200)));
      toaster.remove();
    };
    const card = (name: string, co: string) => within(col(name)).getByText(co).closest('article');

    it.each([['mouse', drop], ['keyboard', keyDrop]] as const)('a %s move to a stage leaves focus on the card in its new column', async (_, how) => {
      await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
      refuseOnce();
      await how(1, 'screening');
      await tryAgain();
      await waitFor(() => expect(document.activeElement).toBe(card('Screening', 'Co1')));
    });
    it.each([['mouse', drop], ['keyboard', keyDrop]] as const)('a %s drop to Finished leaves focus on the card beside the one that left', async (_, how) => {
      await view([job(1, { status: 'applied', score: 9 }), job(2, { status: 'applied', score: 8 })]);
      refuseOnce();
      await how(1, 'done');
      fireEvent.click(await screen.findByRole('button', { name: 'Rejected' }));
      await tryAgain();
      await waitFor(() => expect(document.activeElement).toBe(card('Applied', 'Co2')));
    });
  });

  describe('the card goes while it is in the air', () => {
    it('says it moved elsewhere, sends nothing, and focuses the next card', async () => {
      await view([job(1, { status: 'applied', company: 'Acme', score: 9 }), job(2, { status: 'applied', score: 8 })]);
      act(() => onDragStart({ active: { id: 1 } }));
      store = store.map((j) => (j.id === 1 ? { ...j, status: 'done' as const } : j));
      await act(async () => { await qcRef.refetchQueries({ queryKey: ['jobs'] }); });
      await waitFor(() => expect(within(col('Applied')).queryByText('Acme')).toBeNull());
      expect(announce.onDragEnd!({ active: { id: 1 }, over: { id: 'screening' } } as never)).toBe('Acme moved elsewhere, so it was not dropped.');
      await drop(1, 'screening');
      expect(patches).toEqual([]);
      await waitFor(() => expect(document.activeElement).toBe(within(col('Applied')).getByText('Co2').closest('article')));
    });
  });

  it('a card says the one thing to know: overdue, the interview, the follow-up day, else its age', async () => {
    await view([
      job(1, { status: 'applied', followUpOn: '2026-01-01' }),
      job(2, { status: 'applied', nextRound: { n: 1, kind: 'Onsite', scheduledAt: '2099-03-04T12:00:00Z' }, followUpOn: '2099-01-01' }),
      job(3, { status: 'applied', followUpOn: '2099-01-02' }),
      job(4, { status: 'applied', statusChangedAt: ago(3) }),
      job(5, { status: 'applied', error: { run: 'research', kind: 'ai_timeout', message: 'slow' } }),
    ]);
    const says = (id: number, words: RegExp) => expect(within(document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`)!).getByText(words)).toBeTruthy();
    says(1, /days overdue$/); says(2, /^Interview Mar 4$/); says(3, /^Follow up Jan 2/); says(4, /^3 days ago$/); says(5, /^Research failed$/);
  });

  it('a card carries its drag instructions, so a screen reader hears them on the card', async () => {
    await view([job(4, { status: 'applied' })]);
    const card = screen.getByText('Co4').closest('article')!;
    expect(document.getElementById(card.getAttribute('aria-describedby')!)!.textContent).toMatch(/press Space.*arrow keys.*Escape cancels/);
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await waitFor(() => expect(document.body.textContent).toMatch(/Co4 is over |Picked up Co4/));
    fireEvent.keyDown(card, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(document.body.textContent).toContain('Cancelled. Co4 did not move.'));
  });

  it('a click opens the card', async () => {
    const onOpen = vi.fn();
    await view([job(4, { status: 'applied' })], onOpen);
    fireEvent.click(screen.getByText('Co4'));
    expect(onOpen).toHaveBeenCalledWith(4);
  });

  it('Space on a draggable card lifts it via the keyboard sensor; Enter still opens', async () => {
    const onOpen = vi.fn();
    await view([job(4, { status: 'applied' })], onOpen);
    const card = screen.getByText('Co4').closest('article')!;
    fireEvent.keyDown(card, { key: 'Enter', code: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith(4);
    expect(document.body.textContent).not.toMatch(LIFTED);
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await waitFor(() => expect(document.body.textContent).toMatch(LIFTED));
  });

  it('a lifted card moves as a copy in <body>, outside every column, so no column scroll box clips it', async () => {
    await view([job(4, { status: 'applied' })]);
    const card = screen.getByText('Co4').closest('article')!;
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await waitFor(() => expect(document.body.textContent).toMatch(LIFTED));
    const copies = [...document.querySelectorAll('article')].filter((a) => a.textContent?.includes('Co4'));
    expect(copies).toHaveLength(2);
    const moving = copies.find((a) => !a.closest('section, [role="region"]'))!;
    expect(moving).toBeTruthy();
    expect(moving.closest('[aria-hidden]')).toBeTruthy(); // screen readers hear the drag announcements, not a second card
    expect(card.parentElement!.className).toContain('opacity-40');
    fireEvent.keyDown(card, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect([...document.querySelectorAll('article')].filter((a) => a.textContent?.includes('Co4'))).toHaveLength(1));
  });

  it('a pointer press that moves under 5 px does not lift the card; 10 px does', async () => {
    await view([job(4, { status: 'applied' })]);
    const card = screen.getByText('Co4').closest('article')!;
    fireEvent.mouseDown(card, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.mouseMove(document, { clientX: 3, clientY: 0 });
    expect(document.body.textContent).not.toMatch(LIFTED);
    fireEvent.mouseMove(document, { clientX: 10, clientY: 0 });
    await waitFor(() => expect(document.body.textContent).toMatch(LIFTED));
    fireEvent.mouseUp(document);
    // dnd-kit swallows clicks (document capture listener) for 50 ms after a drag ends; wait it out so the next test's clicks are not eaten.
    await act(() => new Promise((r) => setTimeout(r, 60)));
  });

  it('dropping on a column PATCHes the new status and the card moves', async () => {
    await view([job(1, { status: 'negotiation' })]);
    await drop(1, 'screening');
    await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
    await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'screening', from: 'negotiation', today: expect.any(String) } }]));
  });

  it('drops on the same column or nowhere send nothing', async () => {
    await view([job(1, { status: 'applied' })]);
    for (const o of ['applied', null]) await drop(1, o);
    expect(patches).toEqual([]);
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
  });

  it('a drop on Finished asks how it ended; the card stays until one is picked; Keep it where it is sends nothing and returns to the card', async () => {
    await view([job(1, { status: 'applied' })]);
    await drop(1, 'done');
    const box = screen.getByRole('dialog', { name: 'How did Co1 end?' });
    expect(within(box).getAllByRole('button').map((b) => b.textContent).filter((t) => t !== 'Close')).toEqual(['Rejected', 'No reply', 'I withdrew', 'Accepted', 'Keep it where it is']);
    expect(document.activeElement).toBe(within(box).getByRole('button', { name: 'Keep it where it is' }));
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Keep it where it is' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('article[data-job-id="1"]')));
    expect(patches).toEqual([]);
  });

  it.each([
    ['Rejected', { outcome: 'Rejected' }, 'Finished Co1: rejected.', 'Add a note (optional)'],
    ['No reply', { outcome: 'Abandoned', ending: 'noReply' }, 'Finished Co1: no reply.', 'Add a note (optional)'],
    ['I withdrew', { outcome: 'Abandoned', ending: 'withdrew' }, 'Finished Co1: I withdrew.', 'Why? (optional)'],
    ['Accepted', { outcome: 'Accepted' }, 'Finished Co1: accepted.', 'Add a note (optional)'],
  ])('%s at the drop finishes the job, with Undo and a box for the words', async (pick, body, said, asks) => {
    server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => { patches.push({ id: String(params.id), body: (await request.json()) as Record<string, unknown> }); return HttpResponse.json({ eventId: 7 }); }));
    const undone: unknown[] = [];
    server.use(http.post('*/api/jobs/:id/status/undo', async ({ request }) => { undone.push(await request.json()); return HttpResponse.json({}); }));
    const noted: unknown[] = [];
    server.use(http.patch('*/api/jobs/:id/status/note', async ({ request }) => { noted.push(await request.json()); return HttpResponse.json({}); }));
    await view([job(1, { status: 'applied' })]);
    await drop(1, 'done');
    fireEvent.click(screen.getByRole('button', { name: pick }));
    await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'done', from: 'applied', ...body } }]));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    const [text, opts] = vi.mocked(toast).mock.calls[0] as unknown as [string, { box: { placeholder: string; send: (t: string) => Promise<unknown> }; undo: { run: () => void } }];
    expect([text, !!opts.undo, opts.box.placeholder]).toEqual([said, true, asks]);
    await act(() => opts.box.send('gone quiet'));
    expect(noted).toEqual([{ eventId: 7, note: 'gone quiet' }]);
    opts.undo.run();
    await waitFor(() => expect(undone).toEqual([{ eventId: 7 }]));
  });

  it('a 400 puts the card back and toasts the server message', async () => {
    await view([job(1, { status: 'negotiation' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'Cannot move there' }, { status: 400 })));
    await drop(1, 'offered');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Cannot move there'), expect.objectContaining({ action: expect.objectContaining({ label: 'Try again' }) })));
    expect(within(col('Negotiation')).getByText('Co1')).toBeTruthy();
    expect(within(col('Offered')).queryByText('Co1')).toBeNull();
  });

  it('one failed move shows exactly one toast (production client wiring)', async () => {
    await view([job(1, { status: 'negotiation' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'Cannot move there' }, { status: 400 })));
    await drop(1, 'offered');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(within(col('Negotiation')).getByText('Co1')).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('first of two quick moves of one job refused before the second is sent: the card ends where the second answer puts it, with focus', async () => {
    await view([job(1, { status: 'negotiation' })]);
    let fail!: () => void;
    const gate = new Promise<void>((r) => { fail = r; });
    let calls = 0;
    server.use(http.patch('*/api/jobs/:id/status', async ({ request }) => {
      const body = (await request.json()) as { status: never };
      calls += 1;
      if (calls === 1) { await gate; return HttpResponse.json({ message: 'nope' }, { status: 400 }); }
      store = store.map((j) => ({ ...j, status: body.status }));
      return HttpResponse.json({});
    }));
    await keyDrop(1, 'offered');
    await keyDrop(1, 'applied');
    expect(calls).toBe(1); // one job's PATCHes run one at a time: the second waits for the first
    fail();
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
    expect(within(col('Negotiation')).queryByText('Co1')).toBeNull();
    expect(document.activeElement).toBe(within(col('Applied')).getByText('Co1').closest('article'));
  });

  it('after a failed move the list is refetched, so a change made elsewhere meanwhile shows', async () => {
    await view([job(1, { status: 'negotiation' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => { store = [job(1, { status: 'screening' })]; return HttpResponse.json({ message: 'nope' }, { status: 400 }); }));
    await drop(1, 'offered');
    await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
    expect(within(col('Negotiation')).queryByText('Co1')).toBeNull();
  });

  it('a failed move does not undo another card\'s settled move (multi-card): only its own row is restored', async () => {
    await view([job(1, { status: 'negotiation' }), job(2, { status: 'negotiation' })]);
    let fail!: () => void;
    const gate = new Promise<void>((r) => { fail = r; });
    server.use(http.patch('*/api/jobs/:id/status', async ({ params }) => {
      if (params.id === '1') { await gate; return HttpResponse.json({ message: 'nope' }, { status: 400 }); }
      store = store.map((j) => (j.id === 2 ? { ...j, status: 'applied' } : j));
      return HttpResponse.json({});
    }));
    await drop(1, 'offered');
    await drop(2, 'applied');
    await waitFor(() => expect(within(col('Applied')).getByText('Co2')).toBeTruthy());
    fail();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(within(col('Negotiation')).getByText('Co1')).toBeTruthy());
    expect(within(col('Applied')).getByText('Co2')).toBeTruthy();
    expect(within(col('Offered')).queryByText('Co1')).toBeNull();
  });

  it('drag survives refetch: an old-status refetch during the mutation does not leave the card behind once it settles', async () => {
    await view([job(1, { status: 'negotiation' })]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let gets = 0;
    server.use(
      http.get('*/api/jobs', () => { gets += 1; return HttpResponse.json({ jobs: gets === 1 ? [job(1, { status: 'negotiation' })] : store }); }),
      http.patch('*/api/jobs/:id/status', async () => {
        await gate;
        store = [job(1, { status: 'applied' })];
        return HttpResponse.json({});
      }),
    );
    await drop(1, 'applied');
    await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy());
    await act(async () => { await qcRef.refetchQueries({ queryKey: ['jobs'] }); });
    release();
    await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy());
    expect(within(col('Negotiation')).queryByText('Co1')).toBeNull();
  });

  describe('the chat icon is drag-safe', () => {
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const lifted = () => LIFTED.test(document.body.textContent!);

    it('control: Space on the card itself lifts it (the probe can see a drag)', async () => {
      await view([job(1, { status: 'applied' })]);
      fireEvent.keyDown(within(col('Applied')).getByRole('article'), { code: 'Space', key: ' ' });
      await settle();
      expect(lifted()).toBe(true);
    });
    it.each(['Space', 'Enter'])('%s on it starts no drag and opens nothing', async (code) => {
      const onOpen = vi.fn();
      await view([job(1, { status: 'applied' })], onOpen);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Ask about Co1' }), { code, key: code === 'Space' ? ' ' : 'Enter' });
      await settle();
      expect(lifted()).toBe(false);
      expect(onOpen).not.toHaveBeenCalled();
    });
    it('pointer-down then a move on it starts no drag', async () => {
      await view([job(1, { status: 'applied' })]);
      fireEvent.mouseDown(screen.getByRole('button', { name: 'Ask about Co1' }), { button: 0, clientX: 0, clientY: 0 });
      fireEvent.mouseMove(document, { clientX: 40, clientY: 40 });
      await settle();
      expect(lifted()).toBe(false);
    });
  });
});
