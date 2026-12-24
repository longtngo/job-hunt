import { act, render, screen, waitFor } from '@testing-library/react';
import type { JobSummary } from '@jh/shared';
import { MessageBar } from '@/features/shell/MessageBar';
import { dismissMessage, toast } from '@/lib/messages';
import { job } from '../test/fixtures';
import { useWakeToasts } from './useWakeToasts';

// The module keeps the keys already shown for the life of the page, so each test uses its own job ids.
const opened = vi.fn();
function Probe({ jobs }: { jobs: JobSummary[] | undefined }) { useWakeToasts(jobs, opened); return null; }
const view = (jobs: JobSummary[] | undefined) => render(<><Probe jobs={jobs} /><MessageBar /></>);
const T = (m: number) => `2026-12-17T10:${String(m).padStart(2, '0')}:00.000Z`;
const woke = (id: number, m: number, o: Partial<JobSummary> = {}) => job(id, { company: `Acme${id}`, status: 'applied', wokeAt: T(m), ...o });
// Long enough for sonner to draw a toast it was just given, so "nothing shown" is not read before it could appear.
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
const texts = () => screen.queryAllByText(/is back in/).map((e) => e.textContent);

beforeEach(() => toast.dismiss());

describe('useWakeToasts', () => {
  it('nothing toasts on the first load, however recently a job woke', async () => {
    view([woke(100, 5)]);
    await flush();
    expect(texts()).toEqual([]);
  });

  it('a job whose wokeAt is newer than the first list toasts once with Open and no Undo, however often the list re-renders', async () => {
    const first = [woke(110, 5), job(111, { company: 'Plain' })];
    const { rerender } = view(first);
    const later = [...first, woke(112, 6, { status: 'ingested' })];
    rerender(<><Probe jobs={later} /><MessageBar /></>);
    expect(await screen.findByText('Acme112 is back in To decide.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    act(() => screen.getByRole('button', { name: 'Open' }).click());
    expect(opened).toHaveBeenCalledWith(112);
    // Closed by the user, then a refetch returns the same job again: sonner's id alone would show it afresh, so only our own record stops it.
    toast.dismiss();
    await waitFor(() => expect(texts()).toEqual([]));
    rerender(<><Probe jobs={[...later]} /><MessageBar /></>);
    rerender(<><Probe jobs={[...later]} /><MessageBar /></>);
    await flush();
    expect(texts()).toEqual([]);
  });

  it('two jobs woken in one refetch toast once each; a job that was already woken in the first list does not', async () => {
    const first = [woke(120, 5)];
    const { rerender } = view(first);
    rerender(<><Probe jobs={[...first, woke(121, 7), woke(122, 8, { status: 'screening' })]} /><MessageBar /></>);
    // One at a time: the second waits for the first to go.
    await screen.findByText('Acme121 is back in Applied.');
    expect(texts()).toEqual(['Acme121 is back in Applied.']);
    rerender(<><Probe jobs={[...first, woke(121, 7), woke(122, 8, { status: 'screening' })]} /><MessageBar /></>);
    await flush();
    act(() => dismissMessage());
    expect(texts()).toEqual(['Acme122 is back in Screening.']);
    act(() => dismissMessage());
    expect(texts()).toEqual([]);
  });

  it('three or more woken in one refetch make one toast; two keep one each; none of the three toasts again later', async () => {
    const first = [woke(150, 5)];
    const { rerender } = view(first);
    const three = [...first, woke(151, 7), woke(152, 8), woke(153, 9)];
    rerender(<><Probe jobs={three} /><MessageBar /></>);
    await screen.findByText('3 jobs are back from snooze.');
    expect(texts()).toEqual([]); // no per-job toast beside it
    toast.dismiss();
    await waitFor(() => expect(screen.queryByText(/jobs are back/)).toBeNull());
    rerender(<><Probe jobs={[...three, woke(154, 10)]} /><MessageBar /></>); // one more: a per-job toast, and the three are not counted again
    await screen.findByText('Acme154 is back in Applied.');
    await flush();
    expect(screen.queryByText(/jobs are back/)).toBeNull();
    expect(texts()).toEqual(['Acme154 is back in Applied.']);
  });

  it('the same job woken again later (a new wokeAt) toasts again; the same or an older wokeAt does not', async () => {
    const { rerender } = view([woke(130, 5)]);
    rerender(<><Probe jobs={[woke(130, 9)]} /><MessageBar /></>);
    await screen.findByText('Acme130 is back in Applied.');
    rerender(<><Probe jobs={[woke(130, 9, { status: 'screening' })]} /><MessageBar /></>); // same key: no repeat
    rerender(<><Probe jobs={[woke(130, 3, { status: 'offered' })]} /><MessageBar /></>); // older than the cutoff
    await flush();
    expect(texts()).toEqual(['Acme130 is back in Applied.']);
    act(() => dismissMessage());
    expect(texts()).toEqual([]);
    rerender(<><Probe jobs={[woke(130, 12, { status: 'negotiation' })]} /><MessageBar /></>);
    await screen.findByText('Acme130 is back in Negotiation.');
  });

  it('a list that has not loaded yet sets no cutoff: the first list that arrives is the quiet one', async () => {
    const { rerender } = view(undefined);
    rerender(<><Probe jobs={[woke(140, 5)]} /><MessageBar /></>);
    await flush();
    expect(texts()).toEqual([]);
  });
});
