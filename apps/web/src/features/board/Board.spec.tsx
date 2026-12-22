import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { DragEndEvent } from '@dnd-kit/core';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { toast } from 'sonner';
import { localDay } from '@jh/shared';
import { useJobs } from '../../api/hooks';
import { Board } from './Board';

let onDragEnd: (e: DragEndEvent) => void;
let onDragStart: (e: { active: { id: number } }) => void;
const droppables = new Map<string, boolean | undefined>();
vi.mock('@dnd-kit/core', async (orig) => {
  const m = await orig<typeof import('@dnd-kit/core')>();
  return { ...m, useDroppable: (a: Parameters<typeof m.useDroppable>[0]) => { droppables.set(String(a.id), a.disabled); return m.useDroppable(a); }, DndContext: (p: React.ComponentProps<typeof m.DndContext>) => { onDragEnd = p.onDragEnd as never; onDragStart = p.onDragStart as never; return <m.DndContext {...p} />; } };
});
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

// dnd-kit's live region shows the latest announcement: in jsdom every rect is zero-size, so the card is "moved over" a column at once.
const LIFTED = /Picked up|was moved over/;
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
let store: ReturnType<typeof job>[];
let patches: { id: string; body: Record<string, unknown> }[];
let qcRef: ReturnType<typeof useQueryClient>;

function Harness({ onOpen = () => undefined, onChat = () => undefined }: { onOpen?: (id: number) => void; onChat?: (id: number) => void }) {
  qcRef = useQueryClient();
  const { data } = useJobs();
  return data ? <Board jobs={data.jobs} onOpen={onOpen} onChat={onChat} /> : null;
}
const view = async (jobs: typeof store, onOpen?: (id: number) => void) => {
  store = jobs;
  renderWithClient(<Harness onOpen={onOpen} />);
  await screen.findAllByText('Applied');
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
    store = [job(7, { company: 'Acme', hasChat: true })];
    renderWithClient(<Harness onOpen={onOpen} onChat={onChat} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Side chat about Acme' }));
    expect(onChat).toHaveBeenCalledWith(7);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('renders 9 columns with name, count and own empty copy; Initialized and Ingested say automatic', async () => {
    await view([job(1, { status: 'ingested' }), job(2, { status: 'ingested' })]);
    const names = ['Being read', 'Inbox', 'Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation', 'Snoozed', 'Done'];
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(names);
    expect(within(col('Inbox')).getByText('2')).toBeTruthy();
    expect(within(col('Being read')).getByText('0')).toBeTruthy();
    // Empty columns collapse on a wide screen; their copy is the strip button's tooltip.
    expect(within(col('Being read')).getByRole('button').title).toBe('Open Being read. Links you add appear here while they are read and researched.');
    expect(within(col('Applied')).getByRole('button').title).toBe('Open Applied. Drag a card here after you apply.');
    expect(within(col('Screening')).getByRole('button').title).toBe('Open Screening. Nothing here.');
    expect(within(col('Snoozed')).getByRole('button').title).toBe('Open Snoozed. Nothing snoozed.');
    expect(within(col('Inbox')).getByText('automatic')).toBeTruthy();
    expect(within(col('Applied')).queryByText('automatic')).toBeNull();
  });

  it('a system column says how many of its jobs are new instead of automatic', async () => {
    await view([job(1, { status: 'ingested', isNew: true }), job(2, { status: 'ingested', isNew: true }), job(3, { status: 'ingested' }),
      job(4, { status: 'initialized', isNew: true, progress: { step: 1, label: 'Reading' } }), job(5, { status: 'applied', isNew: true }),
      job(6, { status: 'initialized', isNew: true, error: { run: 'read', kind: 'removed', message: 'read failed' } })]);
    expect(within(col('Inbox')).getByText('3 new')).toBeTruthy();
    expect(within(col('Inbox')).queryByText('automatic')).toBeNull();
    expect(within(col('Being read')).getByText('1 new')).toBeTruthy();
    expect(within(col('Applied')).queryByText(/new$/)).toBeNull();
  });

  it('a non-empty Being read column with none new says automatic', async () => {
    await view([job(1, { status: 'initialized', progress: { step: 1, label: 'Reading' } })]);
    expect(within(col('Being read')).getByText('automatic')).toBeTruthy();
  });

  describe('wide screen: empty columns collapse', () => {
    it('empty columns are narrow strips with name and 0 that stay drop targets; columns with cards keep their width', async () => {
      await view([job(1, { status: 'ingested' }), job(2, { status: 'interviewing' })]);
      const collapsed = screen.getAllByRole('region').filter((r) => r.hasAttribute('data-collapsed')).map((r) => r.getAttribute('aria-label'));
      expect(collapsed).toEqual(['Being read', 'Applied', 'Screening', 'Offered', 'Negotiation', 'Snoozed', 'Done']);
      expect(col('Inbox').className).toContain('w-64');
      expect(col('Applied').className).not.toContain('w-64');
      expect(within(col('Applied')).getByText('Applied')).toBeTruthy();
      expect(within(col('Applied')).getByText('0')).toBeTruthy();
      await drop(1, 'screening');
      await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'screening', from: 'ingested' } }]));
      expect(within(col('Screening')).getByText('Co1')).toBeTruthy();
      expect(col('Screening').hasAttribute('data-collapsed')).toBe(false);
    });
    // m6: opening every strip at a drag's start pushed Done past the right edge at 1280. Nothing changes width mid-drag now,
    // so Done stays where it was (its live rect is measured in Chrome: the b5 report's m6 script).
    it('a drag changes no column: strips stay strips that take the drop, open columns keep their classes', async () => {
      await view([job(1, { status: 'ingested' }), job(2, { status: 'interviewing' })]);
      const classes = () => screen.getAllByRole('region', { hidden: true }).map((r) => [r.getAttribute('aria-label'), r.hasAttribute('data-collapsed'), r.className.replace(/ ?opacity-55/, '')]);
      const before = classes();
      act(() => onDragStart({ active: { id: 1 } }));
      expect(classes()).toEqual(before);
      await drop(1, 'done'); // Done, still a strip, asks for the outcome
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
    it('open columns may shrink to 184 px (6 open columns fit at 1280) before the board scrolls sideways', async () => {
      // jsdom cannot lay out: the widths at 1280 with 5 and 6 open columns are measured in Chrome (walk-3 batch-6 report).
      await view([job(1, { status: 'ingested' }), job(2, { status: 'interviewing' })]);
      for (const c of [col('Inbox'), col('Interviewing')]) expect(c.className.split(' ')).toEqual(expect.arrayContaining(['w-64', 'shrink', 'min-w-46']));
      expect(col('Applied').className.split(' ')).toEqual(expect.arrayContaining(['w-10', 'shrink-0']));
    });
    it('Done holding only hidden old jobs stays open, so Show is reachable', async () => {
      await view([job(1, { status: 'done', statusChangedAt: ago(30) })]);
      expect(col('Done').hasAttribute('data-collapsed')).toBe(false);
      expect(within(col('Done')).getByRole('button', { name: 'Show' })).toBeTruthy();
    });
    it('no column picker on a wide screen', async () => {
      await view([job(1, { status: 'ingested' })]);
      expect(screen.queryByRole('group', { name: 'Column' })).toBeNull();
    });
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
      // ponytail: the clock does not move here, so this pins the week's length only; that a pick's time is worked out at the pick is covered for 1 hour by 'Try again from another page' below. Upgrade: setSystemTime(NOW + 600_000) after menu(), then expect that plus 168 h.
      it('1 week sends snoozed with the time computed now and from the status the card was in', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        const m = await menu();
        expect(patches).toEqual([]);
        expect(within(col('Applied')).getByText('Co1')).toBeTruthy(); // the card stays until a time is chosen
        fireEvent.click(within(m).getByRole('menuitem', { name: /^1 week/ }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'applied', snoozeUntil: new Date(NOW.getTime() + 168 * 3_600_000).toISOString() } }]));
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
      it('a snooze toasts "Snoozed <company> until <time>." with Undo, and Undo sends the move\'s event; a plain move toasts nothing', async () => {
        answer(200, { eventId: 7 });
        const undone: unknown[] = [];
        server.use(http.post('*/api/jobs/:id/status/undo', async ({ request }) => { undone.push(await request.json()); return HttpResponse.json({}); }));
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        await drop(2, 'screening');
        await waitFor(() => expect(patches).toHaveLength(1));
        expect(toast).not.toHaveBeenCalled();
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^3 hours/ }));
        await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
        const [text, opts] = vi.mocked(toast).mock.calls[0] as unknown as [string, { action: { label: string; onClick: () => void } }];
        expect(text).toBe('Snoozed Co1 until Thu, Dec 17, 1:00 PM.');
        expect(opts.action.label).toBe('Undo');
        opts.action.onClick();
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
        const [text, opts] = vi.mocked(toast).mock.calls[0] as unknown as [string, { action: { label: string } }];
        expect([text, opts.action.label]).toEqual(['Snoozed Co1, no wake date.', 'Undo']);
      });
      it('no wake date: Try again after a refused one reopens the menu, and a retry from another page resends snoozeForever', async () => {
        answer(500, { message: 'Server is busy.' });
        store = [job(1, { status: 'applied' })];
        const r = renderWithClient(<Harness />);
        await screen.findAllByText('Applied');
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
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Specify a date…' }));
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
        await screen.findAllByText('Applied');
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
      describe('on a phone', () => {
        const real = window.matchMedia;
        beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: q === '(width < 640px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; });
        afterEach(() => { window.matchMedia = real; sessionStorage.clear(); });
        it('the choices are a bottom sheet; a choice sends the move, and closing it sends nothing and puts focus back on the card', async () => {
          await view([job(1, { status: 'ingested' })]);
          await drop(1, 'snoozed');
          const sheet = await screen.findByRole('dialog', { name: 'Snooze Co1 for' });
          expect(sheet.getAttribute('data-side')).toBe('bottom');
          expect(screen.queryByRole('menu')).toBeNull();
          fireEvent.keyDown(sheet, { key: 'Escape' });
          await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
          await waitFor(() => expect(document.activeElement).toBe(card()));
          expect(patches).toEqual([]);
          await drop(1, 'snoozed');
          fireEvent.click(within(await screen.findByRole('dialog', { name: 'Snooze Co1 for' })).getByRole('button', { name: /^1 day/ }));
          await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'ingested', snoozeUntil: new Date(NOW.getTime() + 24 * 3_600_000).toISOString() } }]));
        });
      });
      it('a keyboard drop takes the same path and its move carries from', async () => {
        await view([job(1, { status: 'screening' })]);
        await keyDrop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: /^1 hour/ }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'screening', snoozeUntil: new Date(NOW.getTime() + 3_600_000).toISOString() } }]));
      });
      it('Specify a date… opens the dialog (no move yet); Snooze sends that time, Cancel sends nothing and returns focus to the card', async () => {
        await view([job(1, { status: 'applied' })]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Specify a date…' }));
        const dlg = await screen.findByRole('dialog', { name: 'Snooze Co1 until' });
        expect(patches).toEqual([]);
        fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(card()));
        expect(patches).toEqual([]);
        await drop(1, 'snoozed');
        fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Specify a date…' }));
        fireEvent.click(within(await screen.findByRole('dialog', { name: 'Snooze Co1 until' })).getByRole('button', { name: 'Snooze' }));
        await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'snoozed', from: 'applied', snoozeUntil: new Date(2026, 11, 18, 9, 0).toISOString() } }]));
      });
    });
    it('a drag refused with 409 (the card moved elsewhere) toasts the reason and puts the card back', async () => {
      await view([job(1, { status: 'applied' })]);
      server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'This job has moved since you opened it.' }, { status: 409 })));
      await drop(1, 'screening');
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('moved since you opened it')));
      expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
    });
    it('a Done job cannot be dropped on Snoozed', async () => {
      await view([job(1, { status: 'done' })]);
      await drop(1, 'snoozed');
      await keyDrop(1, 'snoozed');
      expect(patches).toEqual([]);
    });
    it('a snoozed job can be dropped back on Applied', async () => {
      await view([job(1, { status: 'snoozed' })]);
      await drop(1, 'applied');
      await waitFor(() => expect(patches).toEqual([{ id: '1', body: expect.objectContaining({ status: 'applied' }) }]));
    });
    it('nothing moves to Being read from the board', async () => {
      await view([job(1, { status: 'applied' })]);
      await drop(1, 'initialized');
      expect(patches).toEqual([]);
    });
    it('a copy the AI moved to Done is not dropped back on To decide: no request, no toast, the card stays', async () => {
      await view([job(1, { status: 'done', moved: { eventId: 5, confidence: 92 } }), job(2, { status: 'done' })]);
      await drop(1, 'ingested');
      expect(patches).toEqual([]);
      expect(toast.error).not.toHaveBeenCalled();
      await drop(2, 'ingested');
      await waitFor(() => expect(patches).toEqual([{ id: '2', body: expect.objectContaining({ status: 'ingested' }) }]));
    });
    it('Inbox and Being read stay non-drop targets; every other column takes drops', async () => {
      await view([job(1, { status: 'applied' })]);
      expect(Object.fromEntries(droppables)).toEqual({ initialized: true, ingested: true, applied: false, screening: false, interviewing: false, offered: false, negotiation: false, snoozed: false, done: false });
    });
  });

  describe('wide screen: a column title folds and opens it', () => {
    beforeEach(() => localStorage.removeItem('jh.boardFolded'));
    const stored = () => localStorage.getItem('jh.boardFolded');
    it('the title folds an open column and opens it again', async () => {
      await view([job(1, { status: 'ingested' })]);
      const fold = within(col('Inbox')).getByRole('button', { name: /^Inbox\s*\d/ });
      expect(fold.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(fold);
      expect(col('Inbox').hasAttribute('data-collapsed')).toBe(true);
      expect(within(col('Inbox')).getByText('1')).toBeTruthy();
      fireEvent.click(within(col('Inbox')).getByRole('button', { name: 'Open Inbox' }));
      expect(col('Inbox').hasAttribute('data-collapsed')).toBe(false);
    });
    it('an empty strip names its empty copy and opens on click, remembered', async () => {
      await view([job(1, { status: 'ingested' })]);
      expect(within(col('Screening')).getByRole('button', { name: 'Open Screening. Nothing here.' })).toBeTruthy();
      const applied = within(col('Applied')).getByRole('button', { name: 'Open Applied. Drag a card here after you apply.' });
      expect(applied.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(applied);
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(false);
      expect(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }).getAttribute('aria-expanded')).toBe('true');
      expect(stored()).toBe('{"applied":false}');
    });
    it('Snoozed is folded by default with jobs in it and remembers an open', async () => {
      await view([job(1, { status: 'snoozed' }), job(2, { status: 'ingested' })]);
      expect(col('Snoozed').hasAttribute('data-collapsed')).toBe(true);
      expect(within(col('Snoozed')).queryByText('Co1')).toBeNull();
      expect(col('Inbox').hasAttribute('data-collapsed')).toBe(false);
      fireEvent.click(within(col('Snoozed')).getByRole('button', { name: 'Open Snoozed' }));
      expect(col('Snoozed').hasAttribute('data-collapsed')).toBe(false);
      expect(within(col('Snoozed')).getByText('Co1')).toBeTruthy();
      expect(stored()).toBe('{"snoozed":false}');
    });
    it('an open Snoozed stays open on the next visit', async () => {
      localStorage.setItem('jh.boardFolded', '{"snoozed":false}');
      await view([job(1, { status: 'snoozed' })]);
      expect(col('Snoozed').hasAttribute('data-collapsed')).toBe(false);
    });
    it('the open header keeps its count in its accessible name', async () => {
      await view([job(1, { status: 'ingested' }), job(2, { status: 'ingested' })]);
      expect(within(col('Inbox')).getByRole('button', { name: /^Inbox\s*2/ }).title).toBe('Fold Inbox');
    });
    it('a folded Done holding only hidden old jobs offers just Open, not "Nothing here"', async () => {
      localStorage.setItem('jh.boardFolded', '{"done":true}');
      await view([job(1, { status: 'done', statusChangedAt: ago(30) })]);
      expect(col('Done').hasAttribute('data-collapsed')).toBe(true);
      expect(within(col('Done')).getByRole('button').getAttribute('aria-label')).toBe('Open Done');
    });
    it('a card dropped on a folded column lands and the column stays folded with the new count', async () => {
      await view([job(1, { status: 'ingested' }), job(2, { status: 'applied' })]);
      fireEvent.click(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }));
      await drop(1, 'applied');
      await waitFor(() => expect(patches).toEqual([{ id: '1', body: expect.objectContaining({ status: 'applied' }) }]));
      await waitFor(() => expect(within(col('Applied')).getByText('2')).toBeTruthy());
      expect(col('Applied').hasAttribute('data-collapsed')).toBe(true);
    });
    describe('a keyboard drop onto a folded column', () => {
      const foldedApplied = async () => {
        await view([job(1, { status: 'ingested' }), job(2, { status: 'applied' })]);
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
      await view([job(1, { status: 'ingested' }), job(2, { status: 'applied' })]);
      await keyDrop(1, 'screening');
      await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
      await waitFor(() => expect(document.activeElement).toBe(within(col('Screening')).getByText('Co1').closest('article')));
    });
    it('a rejected keyboard drop leaves nothing pending: a later pointer move of the job there does not steal focus', async () => {
      await view([job(1, { status: 'ingested' }), job(2, { status: 'applied' })]);
      let reject = true;
      server.use(http.patch('*/api/jobs/:id/status', async ({ params, request }) => {
        if (reject) return HttpResponse.json({ message: 'Cannot move there' }, { status: 400 });
        const body = (await request.json()) as Record<string, unknown>;
        store = store.map((j) => (String(j.id) === params.id ? { ...j, status: body.status as never } : j));
        return HttpResponse.json({});
      }));
      await keyDrop(1, 'screening');
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      await waitFor(() => expect(within(col('Inbox')).getByText('Co1')).toBeTruthy());
      reject = false;
      await drop(1, 'screening');
      await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(document.activeElement).not.toBe(within(col('Screening')).getByText('Co1').closest('article'));
    });
    it('a rejected keyboard drop does not clear another card\'s pending keyboard drop: that card still gets focus', async () => {
      await view([job(1, { status: 'ingested' }), job(2, { status: 'ingested' }), job(3, { status: 'applied' })]);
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
      await view([job(1, { status: 'ingested' }), job(2, { status: 'applied' }), job(3, { status: 'ingested' })]);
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
      await waitFor(() => expect(within(col('Inbox')).getByText('Co1')).toBeTruthy());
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
        expect(document.activeElement).toBe(card('Applied', 'Co2'));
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
          const rejectFirst = async () => { release('1'); await waitFor(() => expect(within(col('Applied')).getByText('Co1')).toBeTruthy()); await settle(); };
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
        expect(document.activeElement).toBe(card('Applied', 'Co2'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co2'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co2'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co2'));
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
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
      });
      it('Cmd+Tab away and back still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Meta', code: 'MetaLeft', metaKey: true });
        act(() => { strip.dispatchEvent(new FocusEvent('blur')); strip.dispatchEvent(new FocusEvent('focus')); });
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
      });
      it('a lone Shift press on the strip still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
        fireEvent.keyUp(strip, { key: 'Shift', code: 'ShiftLeft' });
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
      });
      it('Ctrl+Tab to another browser tab and back still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
        act(() => { strip.dispatchEvent(new FocusEvent('blur')); strip.dispatchEvent(new FocusEvent('focus')); });
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
      });
      it('the drop\'s Space auto-repeats after the strip took focus; still rescues', async () => {
        const { release, strip } = await stripDrop();
        fireEvent.keyDown(strip, { key: ' ', code: 'Space', repeat: true });
        fireEvent.keyUp(strip, { key: ' ', code: 'Space' });
        release();
        await rejectedBack();
        expect(document.activeElement).toBe(card('Applied', 'Co1'));
      });
      it('a keyboard drop to Done keeps focus on the card in Done', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        await keyDrop(1, 'done');
        fireEvent.click(await screen.findByRole('button', { name: 'Move to Done' }));
        await waitFor(() => expect(document.activeElement).toBe(card('Done', 'Co1')));
      });
      it('a rejected keyboard drop to Done puts focus on the card back in its column', async () => {
        await view([job(1, { status: 'applied' }), job(2, { status: 'applied' })]);
        const release = gated();
        await keyDrop(1, 'done');
        fireEvent.click(await screen.findByRole('button', { name: 'Move to Done' }));
        await waitFor(() => expect(document.activeElement).toBe(card('Done', 'Co1')));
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
    it('a folded strip says how many are new and how many need attention', async () => {
      await view([job(1, { status: 'ingested', isNew: true }), job(2, { status: 'ingested', isNew: true })]);
      fireEvent.click(within(col('Inbox')).getByRole('button', { name: /^Inbox\s*\d/ }));
      expect(within(col('Inbox')).getByRole('button', { name: 'Open Inbox, 2 new' })).toBeTruthy();
    });
    it('a folded strip counts failed jobs as needing attention', async () => {
      await view([job(3, { status: 'ingested' }), job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })]);
      fireEvent.click(within(col('Inbox')).getByRole('button', { name: /^Inbox\s*\d/ }));
      expect(within(col('Inbox')).getByRole('button').getAttribute('aria-label')).toBe('Open Inbox, 1 need attention');
    });
    it('a folded column with cards has no section tooltip', async () => {
      await view([job(2, { status: 'applied' })]);
      fireEvent.click(within(col('Applied')).getByRole('button', { name: /^Applied\s*\d/ }));
      expect(col('Applied').getAttribute('title')).toBeNull();
    });
    it('a phone ignores a stored fold and shows no fold button', async () => {
      const real = window.matchMedia;
      window.matchMedia = ((q: string) => ({ matches: q === '(width < 640px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
      try {
        localStorage.setItem('jh.boardFolded', '{"ingested":true}');
        await view([job(2, { status: 'ingested' })]);
        expect(col('Inbox').hasAttribute('data-collapsed')).toBe(false);
        expect(within(col('Inbox')).queryByRole('button', { name: /^(Fold|Open) Inbox/ })).toBeNull();
      } finally { window.matchMedia = real; sessionStorage.clear(); }
    });
  });

  describe('phone: one column at a time', () => {
    const real = window.matchMedia;
    beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: q === '(width < 640px)', media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; });
    afterEach(() => { window.matchMedia = real; sessionStorage.clear(); vi.restoreAllMocks(); });
    const chips = () => within(screen.getByRole('group', { name: 'Column' })).getAllByRole('button');
    const jobs = () => [job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }), job(2, { status: 'ingested' }), job(3, { status: 'ingested' }), job(4, { status: 'applied' }), job(5, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })];

    it('a chip per column with its count; the Inbox is picked by default and is the only column shown', async () => {
      await view(jobs());
      expect(chips().map((c) => c.textContent)).toEqual(['Being read 1', 'Inbox 3', 'Applied 1', 'Screening 0', 'Interviewing 0', 'Offered 0', 'Negotiation 0', 'Snoozed 0', 'Done 0']);
      expect(chips().filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent)).toEqual(['Inbox 3']);
      expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Inbox']);
      expect(col('Inbox').className).toContain('w-full');
    });
    it('picking a chip shows that column, even when empty, with its copy; the pick is remembered for the session', async () => {
      await view(jobs());
      fireEvent.click(chips()[3]);
      expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Screening']);
      expect(within(col('Screening')).getByText('Nothing here.')).toBeTruthy();
      expect(col('Screening').hasAttribute('data-collapsed')).toBe(false);
      expect(sessionStorage.getItem('jh.boardColumn')).toBe('screening');
    });
    it('the picked chip is scrolled into view sideways on mount and on each pick, never the page vertically', async () => {
      sessionStorage.setItem('jh.boardColumn', 'done');
      const into = vi.spyOn(Element.prototype, 'scrollIntoView');
      await view(jobs());
      const calls = () => into.mock.contexts.map((el, i) => [(el as Element).textContent, into.mock.calls[i][0]]);
      const opts = { inline: 'nearest', block: 'nearest' };
      expect(calls()).toEqual([['Done 0', opts]]);
      into.mockClear();
      fireEvent.click(chips()[3]);
      expect(calls()).toEqual([['Screening 0', opts]]);
    });
    it('opens on the column remembered this session', async () => {
      sessionStorage.setItem('jh.boardColumn', 'applied');
      await view(jobs());
      expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Applied']);
    });
    it('blocked storage still shows the Inbox and a pick still works', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
      await view(jobs());
      expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Inbox']);
      fireEvent.click(chips()[2]);
      expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Applied']);
    });
    it('cards are not draggable, so touch scrolling is left alone: no drag attributes, no touch-none, Space does not lift, Enter opens', async () => {
      const onOpen = vi.fn();
      sessionStorage.setItem('jh.boardColumn', 'applied');
      await view(jobs(), onOpen);
      const card = within(col('Applied')).getByRole('article');
      expect(card.closest('[aria-roledescription]')).toBeNull();
      expect(card.closest('.touch-none')).toBeNull();
      expect(card.className).not.toContain('cursor-grab');
      fireEvent.keyDown(card, { key: ' ', code: 'Space' });
      fireEvent.pointerDown(card, { isPrimary: true, button: 0, clientX: 0, clientY: 0 });
      fireEvent.pointerMove(document, { isPrimary: true, clientX: 0, clientY: 40 });
      expect(document.body.textContent).not.toMatch(LIFTED);
      fireEvent.pointerUp(document);
      fireEvent.keyDown(card, { key: 'Enter', code: 'Enter' });
      expect(onOpen).toHaveBeenCalledWith(4);
    });
    it('an empty Applied column on a phone does not say to drag', async () => {
      sessionStorage.setItem('jh.boardColumn', 'applied');
      await view([job(2, { status: 'ingested' })]);
      expect(within(col('Applied')).queryByText(/Drag/)).toBeNull();
      expect(within(col('Applied')).getByText('Jobs you mark as applied appear here.')).toBeTruthy();
    });
  });

  it('the Inbox column sorts best fit first, unscored last, like the Inbox page', async () => {
    await view([job(1, { status: 'ingested', score: 1 }), job(2, { status: 'ingested', score: null }), job(3, { status: 'ingested', score: 7 }), job(4, { status: 'ingested', score: 3 }), job(5, { status: 'ingested', score: 8, ratedByYou: 2 })]);
    // Job 5's 8 is the score your ratings make (the summary's score), so it leads.
    expect(within(col('Inbox')).getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent)).toEqual(['Co5', 'Co3', 'Co4', 'Co1', 'Co2']);
  });

  it('a failed job leaves Being read for the Inbox column\'s "Needs your attention" section at the top; a re-run in flight stays', async () => {
    await view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }),
      job(3, { status: 'ingested', score: 5 }),
      job(4, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' }, error: { run: 'read', kind: 'removed', message: 'old' } }),
    ]);
    const names = (c: HTMLElement) => within(c).getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent);
    expect(names(col('Being read'))).toEqual(['Co1', 'Co4']);
    expect(within(col('Being read')).getByText('2')).toBeTruthy();
    expect(names(col('Inbox'))).toEqual(['Co2', 'Co3']);
    expect(within(col('Inbox')).getByText('2')).toBeTruthy();
    const heading = within(col('Inbox')).getByText('Needs your attention (1)');
    expect(heading.compareDocumentPosition(screen.getByText('Co2')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(col('Inbox')).getByText('To decide (1)')).toBeTruthy();
    expect(screen.getByText('Co2').closest('article')?.className).not.toContain('cursor-grab');
  });

  it('an Inbox column holding only a failed job shows the section, no empty copy and no To decide heading', async () => {
    await view([job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } })]);
    expect(within(col('Inbox')).getByText('Needs your attention (1)')).toBeTruthy();
    expect(within(col('Inbox')).queryByText('Researched jobs wait in your Inbox.')).toBeNull();
    expect(within(col('Inbox')).queryByText(/To decide/)).toBeNull();
    expect(within(col('Being read')).getByRole('button').title).toBe('Open Being read. Links you add appear here while they are read and researched.');
  });

  it('a possible duplicate sits in the Inbox column\'s "Needs your attention" section with its note and both buttons', async () => {
    await view([
      job(1, { status: 'ingested', score: 5 }),
      job(2, { status: 'initialized', score: null, duplicateOf: { id: 1, company: 'Co1', companySource: 'post', via: [], url: 'https://x.com/1', status: 'ingested', archived: false, title: 'Engineer', history: [] } }),
    ]);
    const names = (c: HTMLElement) => within(c).getAllByRole('article').map((a) => within(a).getByText(/^Co\d$/).textContent);
    expect(names(col('Inbox'))).toEqual(['Co2', 'Co1']);
    expect(within(col('Inbox')).getByText('Needs your attention (1)')).toBeTruthy();
    expect(within(col('Being read')).queryAllByRole('article')).toEqual([]);
    const card = document.querySelector('article[data-job-id="2"]') as HTMLElement;
    expect(within(card).getByText(/^Looks like the same role as/)).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Co1 - Engineer' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Different' })).toBeTruthy();
  });

  it('a similar role shows its note on the Board card too', async () => {
    await view([job(1, { status: 'ingested', score: 5, similarApplied: { id: 9, company: 'Rula', companySource: 'post', via: [], url: 'https://x.com/9', status: 'applied', archived: false, title: 'Senior Engineer', history: [{ kind: 'applied', at: '2026-12-02T12:00:00Z' }] } })]);
    expect(within(document.querySelector('article[data-job-id="1"]') as HTMLElement).getByText(/^You applied for another Rula role:/)).toBeTruthy();
  });

  it('no attention section when nothing failed', async () => {
    await view([job(1, { status: 'ingested' })]);
    expect(screen.queryByText(/Needs your attention/)).toBeNull();
    expect(screen.queryByText(/To decide/)).toBeNull();
  });

  it('a non-draggable card carries no aria-disabled, so its Retry button is not announced disabled; a draggable card keeps the drag attributes', async () => {
    await view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'unknown', message: 'slow' } }),
      job(3, { status: 'applied' }),
    ]);
    expect(screen.getByText('Co1').closest('[aria-disabled]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' }).closest('[aria-disabled]')).toBeNull();
    expect(screen.getByText('Co3').closest('[aria-roledescription]')).not.toBeNull();
  });

  it('only Initialized cards are not draggable; a re-run in flight does not freeze an Ingested card', async () => {
    await view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }),
      job(3, { status: 'ingested', progress: { step: 4, label: 'Scoring' } }),
      job(4, { status: 'applied' }),
    ]);
    const cls = (c: string) => screen.getByText(c).closest('article')!.className;
    expect(cls('Co1')).not.toContain('cursor-grab');
    expect(cls('Co2')).not.toContain('cursor-grab');
    expect(cls('Co3')).toContain('cursor-grab');
    expect(cls('Co4')).toContain('cursor-grab');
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
    fireEvent.pointerDown(card, { isPrimary: true, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 3, clientY: 0 });
    expect(document.body.textContent).not.toMatch(LIFTED);
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 10, clientY: 0 });
    await waitFor(() => expect(document.body.textContent).toMatch(LIFTED));
    fireEvent.pointerUp(document);
    // dnd-kit swallows clicks (document capture listener) for 50 ms after a drag ends; wait it out so the next test's clicks are not eaten.
    await act(() => new Promise((r) => setTimeout(r, 60)));
  });

  it('dropping on a column PATCHes the new status and the card moves', async () => {
    await view([job(1, { status: 'ingested' })]);
    await drop(1, 'screening');
    await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
    await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'screening', from: 'ingested' } }]));
  });

  it('drops on Initialized, Ingested, the same column, or nowhere send nothing', async () => {
    await view([job(1, { status: 'applied' })]);
    for (const o of ['initialized', 'ingested', 'applied', null]) await drop(1, o);
    expect(patches).toEqual([]);
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
  });

  it('an Initialized card cannot be dropped; an Ingested card mid re-run can', async () => {
    await view([job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'x' } }), job(2, { status: 'ingested', progress: { step: 2, label: 'x' } })]);
    await drop(1, 'applied');
    expect(patches).toEqual([]);
    await drop(2, 'applied');
    await waitFor(() => expect(patches).toEqual([{ id: '2', body: { status: 'applied', from: 'ingested', today: localDay() } }]));
  });

  it('drop on Done opens the dialog; the card stays until confirmed; Cancel sends nothing', async () => {
    await view([job(1, { status: 'applied' })]);
    await drop(1, 'done');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep in Applied' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(patches).toEqual([]);
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
  });

  it('confirming the dialog PATCHes done with outcome and note', async () => {
    await view([job(1, { status: 'applied' })]);
    await drop(1, 'done');
    fireEvent.click(screen.getByLabelText('Accepted'));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: ' no reply ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move to Done' }));
    await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'done', from: 'applied', outcome: 'Accepted', note: 'no reply' } }]));
    await waitFor(() => expect(within(col('Done')).getByText('Co1')).toBeTruthy());
  });

  it('a 400 puts the card back and toasts the server message', async () => {
    await view([job(1, { status: 'ingested' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'Cannot move there' }, { status: 400 })));
    await drop(1, 'offered');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Cannot move there')));
    expect(within(col('Inbox')).getByText('Co1')).toBeTruthy();
    expect(within(col('Offered')).queryByText('Co1')).toBeNull();
  });

  it('one failed move shows exactly one toast (production client wiring)', async () => {
    await view([job(1, { status: 'ingested' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'Cannot move there' }, { status: 400 })));
    await drop(1, 'offered');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(within(col('Inbox')).getByText('Co1')).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('first of two quick moves of one job refused before the second is sent: the card ends where the second answer puts it, with focus', async () => {
    await view([job(1, { status: 'ingested' })]);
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
    expect(within(col('Inbox')).queryByText('Co1')).toBeNull();
    expect(document.activeElement).toBe(within(col('Applied')).getByText('Co1').closest('article'));
  });

  it('after a failed move the list is refetched, so a change made elsewhere meanwhile shows', async () => {
    await view([job(1, { status: 'ingested' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => { store = [job(1, { status: 'screening' })]; return HttpResponse.json({ message: 'nope' }, { status: 400 }); }));
    await drop(1, 'offered');
    await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
    expect(within(col('Inbox')).queryByText('Co1')).toBeNull();
  });

  it('a failed move does not undo another card\'s settled move (multi-card): only its own row is restored', async () => {
    await view([job(1, { status: 'ingested' }), job(2, { status: 'ingested' })]);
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
    await waitFor(() => expect(within(col('Inbox')).getByText('Co1')).toBeTruthy());
    expect(within(col('Applied')).getByText('Co2')).toBeTruthy();
    expect(within(col('Offered')).queryByText('Co1')).toBeNull();
  });

  it('the optimistic Done card shows its outcome and is not hidden as old while the PATCH is pending', async () => {
    await view([job(1, { status: 'applied', statusChangedAt: ago(20) })]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/jobs/:id/status', async () => { await gate; return HttpResponse.json({}); }));
    await drop(1, 'done');
    fireEvent.click(screen.getByLabelText('Accepted'));
    fireEvent.click(screen.getByRole('button', { name: 'Move to Done' }));
    await waitFor(() => expect(within(col('Done')).getByText('Co1')).toBeTruthy());
    expect(within(col('Done')).getByText('Accepted')).toBeTruthy();
    expect(within(col('Done')).getByText('Today in Done')).toBeTruthy();
    release();
  });

  it('drag survives refetch: an old-status refetch during the mutation does not leave the card behind once it settles', async () => {
    await view([job(1, { status: 'ingested' })]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let gets = 0;
    server.use(
      http.get('*/api/jobs', () => { gets += 1; return HttpResponse.json({ jobs: gets === 1 ? [job(1, { status: 'ingested' })] : store }); }),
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
    expect(within(col('Inbox')).queryByText('Co1')).toBeNull();
  });

  describe('inner buttons are drag-safe', () => {
    // A draggable card (status applied) that shows the error buttons; Initialized columns dim while a drag is live.
    const errored = () => job(1, { status: 'applied', error: { run: 'read', kind: 'removed', message: 'gone' } });
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const dimmed = () => col('Being read').className.includes('opacity-55');

    it('control: Space on the card itself lifts it (the probe can see a drag)', async () => {
      const onOpen = vi.fn();
      await view([errored()], onOpen);
      const card = within(col('Applied')).getByRole('article');
      card.focus();
      fireEvent.keyDown(card, { code: 'Space', key: ' ' });
      await settle();
      expect(dimmed()).toBe(true);
    });
    it.each(['Space', 'Enter'])('%s on Retry starts no drag and opens nothing', async (code) => {
      const onOpen = vi.fn();
      await view([errored()], onOpen);
      for (const name of ['Retry']) {
        const b = within(col('Applied')).getByRole('button', { name });
        b.focus();
        fireEvent.keyDown(b, { code, key: code === 'Space' ? ' ' : 'Enter' });
        await settle();
        expect(dimmed()).toBe(false);
      }
      expect(onOpen).not.toHaveBeenCalled();
    });
    it('pointer-down then a move on an inner button starts no drag', async () => {
      await view([errored()]);
      const b = within(col('Applied')).getByRole('button', { name: 'Retry' });
      fireEvent.pointerDown(b, { pointerId: 1, isPrimary: true, button: 0, clientX: 0, clientY: 0 });
      fireEvent.pointerMove(document, { pointerId: 1, isPrimary: true, clientX: 40, clientY: 40 });
      await settle();
      expect(dimmed()).toBe(false);
    });
  });

  describe('Done filter', () => {
    const doneJobs = () => [
      job(1, { status: 'done', statusChangedAt: ago(6) }),
      job(2, { status: 'done', statusChangedAt: ago(8) }),
      job(3, { status: 'done', statusChangedAt: ago(30) }),
    ];
    it('hides jobs finished more than 7 days ago with a footer; Show reveals, Hide them hides', async () => {
      await view(doneJobs());
      expect(within(col('Done')).getByText('Co1')).toBeTruthy();
      expect(within(col('Done')).queryByText('Co2')).toBeNull();
      expect(within(col('Done')).getByText('1')).toBeTruthy();
      expect(within(col('Done')).getByText(/2 finished more than 7 days ago hidden\./)).toBeTruthy();
      fireEvent.click(within(col('Done')).getByRole('button', { name: 'Show' }));
      expect(within(col('Done')).getByText('Co3')).toBeTruthy();
      expect(within(col('Done')).getByText(/Showing 2 finished more than 7 days ago\./)).toBeTruthy();
      fireEvent.click(within(col('Done')).getByRole('button', { name: 'Hide them' }));
      expect(within(col('Done')).queryByText('Co3')).toBeNull();
    });
    it('footer reads "1 finished ..." and uses the stored day count', async () => {
      localStorage.setItem('jh.doneHideDays', '3');
      await view([job(1, { status: 'done', statusChangedAt: ago(4) }), job(2, { status: 'done', statusChangedAt: ago(1) })]);
      expect(within(col('Done')).getByText(/^1 finished more than 3 days ago hidden\./)).toBeTruthy();
    });
    it('footer says "1 day" for a one-day window, plural otherwise', async () => {
      localStorage.setItem('jh.doneHideDays', '1');
      await view([job(1, { status: 'done', statusChangedAt: ago(4) })]);
      expect(within(col('Done')).getByText(/^1 finished more than 1 day ago hidden\./)).toBeTruthy();
      fireEvent.click(within(col('Done')).getByRole('button', { name: 'Show' }));
      expect(within(col('Done')).getByText(/^Showing 1 finished more than 1 day ago\./)).toBeTruthy();
    });
    it('no footer when nothing is old', async () => {
      await view([job(1, { status: 'done', statusChangedAt: ago(1) })]);
      expect(within(col('Done')).queryByRole('button', { name: /^(Show|Hide them)$/ })).toBeNull();
    });
  });
});
