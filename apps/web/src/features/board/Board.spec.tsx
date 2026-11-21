import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { DragEndEvent } from '@dnd-kit/core';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { toast } from 'sonner';
import type { JobsData } from '@jh/shared';
import { useJobs } from '../../api/hooks';
import { Board } from './Board';

let onDragEnd: (e: DragEndEvent) => void;
vi.mock('@dnd-kit/core', async (orig) => {
  const m = await orig<typeof import('@dnd-kit/core')>();
  return { ...m, DndContext: (p: React.ComponentProps<typeof m.DndContext>) => { onDragEnd = p.onDragEnd as never; return <m.DndContext {...p} />; } };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
let store: ReturnType<typeof job>[];
let patches: { id: string; body: Record<string, unknown> }[];
let qcRef: ReturnType<typeof useQueryClient>;

function Harness({ onOpen = () => undefined }: { onOpen?: (id: number) => void }) {
  qcRef = useQueryClient();
  const { data } = useJobs();
  return data ? <Board jobs={data.jobs} onOpen={onOpen} /> : null;
}
const view = async (jobs: typeof store, onOpen?: (id: number) => void) => {
  store = jobs;
  renderWithClient(<Harness onOpen={onOpen} />);
  await screen.findByText('Applied');
};
const col = (name: string) => screen.getByRole('region', { name, hidden: true });
const drop = (id: number, over: string | null) => act(async () => onDragEnd({ active: { id }, over: over ? { id: over } : null } as never));

beforeEach(() => {
  patches = [];
  vi.mocked(toast.error).mockClear();
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ jobs: store, linkedinPaused: false })),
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
  it('renders 8 columns with name, count and own empty copy; Initialized and Ingested say automatic', async () => {
    await view([job(1, { status: 'ingested' }), job(2, { status: 'ingested' })]);
    const names = ['Initialized', 'Ingested', 'Applied', 'Screening', 'Interviewing', 'Offered', 'Negotiation', 'Done'];
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(names);
    expect(within(col('Ingested')).getByText('2')).toBeTruthy();
    expect(within(col('Initialized')).getByText('0')).toBeTruthy();
    expect(within(col('Initialized')).getByText('Links you add appear here while they are read and researched.')).toBeTruthy();
    expect(within(col('Applied')).getByText('Drag a card here after you apply.')).toBeTruthy();
    expect(within(col('Screening')).getByText('Nothing here.')).toBeTruthy();
    expect(screen.getAllByText('automatic')).toHaveLength(2);
    expect(within(col('Applied')).queryByText('automatic')).toBeNull();
  });

  it('only Initialized cards are not draggable; a re-run in flight does not freeze an Ingested card', async () => {
    await view([
      job(1, { status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } }),
      job(2, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }),
      job(3, { status: 'ingested', progress: { step: 2, label: 'Scoring' } }),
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
    expect(document.body.textContent).not.toMatch(/Picked up/);
    fireEvent.keyDown(card, { key: ' ', code: 'Space' });
    await waitFor(() => expect(document.body.textContent).toMatch(/Picked up/));
  });

  it('a pointer press that moves under 5 px does not lift the card; 10 px does', async () => {
    await view([job(4, { status: 'applied' })]);
    const card = screen.getByText('Co4').closest('article')!;
    fireEvent.pointerDown(card, { isPrimary: true, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 3, clientY: 0 });
    expect(document.body.textContent).not.toMatch(/Picked up/);
    fireEvent.pointerMove(document, { isPrimary: true, clientX: 10, clientY: 0 });
    await waitFor(() => expect(document.body.textContent).toMatch(/Picked up/));
    fireEvent.pointerUp(document);
    // dnd-kit swallows clicks (document capture listener) for 50 ms after a drag ends; wait it out so the next test's clicks are not eaten.
    await act(() => new Promise((r) => setTimeout(r, 60)));
  });

  it('dropping on a column PATCHes the new status and the card moves', async () => {
    await view([job(1, { status: 'ingested' })]);
    await drop(1, 'screening');
    await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
    await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'screening' } }]));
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
    await waitFor(() => expect(patches).toEqual([{ id: '2', body: { status: 'applied' } }]));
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
    await waitFor(() => expect(patches).toEqual([{ id: '1', body: { status: 'done', outcome: 'Accepted', note: 'no reply' } }]));
    await waitFor(() => expect(within(col('Done')).getByText('Co1')).toBeTruthy());
  });

  it('a 400 puts the card back and toasts the server message', async () => {
    await view([job(1, { status: 'ingested' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'Cannot move there' }, { status: 400 })));
    await drop(1, 'offered');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Cannot move there')));
    expect(within(col('Ingested')).getByText('Co1')).toBeTruthy();
    expect(within(col('Offered')).queryByText('Co1')).toBeNull();
  });

  it('one failed move shows exactly one toast (production client wiring)', async () => {
    await view([job(1, { status: 'ingested' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => HttpResponse.json({ message: 'Cannot move there' }, { status: 400 })));
    await drop(1, 'offered');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(within(col('Ingested')).getByText('Co1')).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('first of two quick moves of one job fails after the second settled: the stale row is not restored', async () => {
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
    await drop(1, 'offered');
    await drop(1, 'applied');
    await waitFor(() => expect(calls).toBe(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Hold every refetch from here on: the guard alone, not the invalidate, must keep the row out of Ingested.
    server.use(http.get('*/api/jobs', () => new Promise(() => undefined)));
    fail();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(within(col('Applied')).getByText('Co1')).toBeTruthy();
    expect(within(col('Ingested')).queryByText('Co1')).toBeNull();
  });

  it('after a failed move the list is refetched, so a change made elsewhere meanwhile shows', async () => {
    await view([job(1, { status: 'ingested' })]);
    server.use(http.patch('*/api/jobs/:id/status', () => { store = [job(1, { status: 'screening' })]; return HttpResponse.json({ message: 'nope' }, { status: 400 }); }));
    await drop(1, 'offered');
    await waitFor(() => expect(within(col('Screening')).getByText('Co1')).toBeTruthy());
    expect(within(col('Ingested')).queryByText('Co1')).toBeNull();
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
    await waitFor(() => expect(within(col('Ingested')).getByText('Co1')).toBeTruthy());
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
    expect(within(col('Done')).getByText('0d in done')).toBeTruthy();
    release();
  });

  it('drag survives refetch: an old-status refetch during the mutation does not leave the card behind once it settles', async () => {
    await view([job(1, { status: 'ingested' })]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let gets = 0;
    server.use(
      http.get('*/api/jobs', () => { gets += 1; return HttpResponse.json({ jobs: gets === 1 ? [job(1, { status: 'ingested' })] : store, linkedinPaused: false }); }),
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
    expect(within(col('Ingested')).queryByText('Co1')).toBeNull();
  });

  it('the optimistic move cancels in-flight list fetches first', async () => {
    await view([job(1, { status: 'ingested' })]);
    const spy = vi.spyOn(qcRef, 'cancelQueries');
    await drop(1, 'applied');
    expect(spy).toHaveBeenCalledWith({ queryKey: ['jobs'] });
    const d = qcRef.getQueryData<JobsData>(['jobs']);
    expect(d).toBeTruthy();
  });

  describe('inner buttons are drag-safe', () => {
    // A draggable card (status applied) that shows the error buttons; Initialized columns dim while a drag is live.
    const errored = () => job(1, { status: 'applied', error: { run: 'read', kind: 'removed', message: 'gone' } });
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const dimmed = () => col('Initialized').className.includes('opacity-55');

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
      expect(within(col('Done')).queryByRole('button')).toBeNull();
    });
  });
});
