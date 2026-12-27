import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { http, HttpResponse } from 'msw';
import { dismissMessage, toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { detail, testQueryClient } from '../../test/fixtures';
import { FollowUpDialog, useFollowUp } from './FollowUp';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

/** Saves "No follow-up" for job 1 with `page` on screen and focus on its first button, then runs the Undo. */
const undoWith = async (page: string) => {
  vi.mocked(toast).mockClear();
  const d = detail(1, { followUpOn: '2099-01-02' });
  let now = d;
  server.use(
    http.get('*/api/jobs/1', () => HttpResponse.json(now)),
    http.patch('*/api/jobs/1', async ({ request }) => { now = { ...now, ...(await request.json() as object) }; return HttpResponse.json(now); }),
  );
  document.body.innerHTML = page;
  const qc = testQueryClient(false);
  const { result } = renderHook(() => useFollowUp(d), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  await act(async () => { await result.current.save(null); });
  document.querySelector<HTMLElement>('#here')!.focus();
  await act(async () => { await vi.mocked(toast).mock.calls.at(-1)![1]!.undo!.run(); });
  await waitFor(() => expect(now.followUpOn).toBe('2099-01-02'));
  await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  return document.activeElement?.id;
};

it('Undo of a follow-up while another job is on screen leaves focus where it is', async () => {
  expect(await undoWith('<button id="here">x</button><div data-job-view="2"><div role="toolbar"><button id="bell" data-act="bell">Follow up</button></div></div>')).toBe('here');
});

it('and with a row of that job on screen, focus goes to the row', async () => {
  expect(await undoWith('<button id="here">x</button><div data-job-view="2"><button data-act="bell">Follow up</button></div><div role="tabpanel" data-state="active"><article data-job-id="1" tabindex="-1" id="row">Co1</article></div>')).toBe('row');
});

const boxed = async (o: Parameters<typeof detail>[1]) => {
  vi.mocked(toast).mockClear();
  let now = detail(1, o);
  const sent: object[] = [];
  server.use(
    http.get('*/api/jobs/1', () => HttpResponse.json(now)),
    http.patch('*/api/jobs/1', async ({ request }) => { const b = await request.json() as object; sent.push(b); now = { ...now, ...b }; return HttpResponse.json(now); }),
  );
  const qc = testQueryClient(false);
  const { result } = renderHook(() => useFollowUp(now), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  await act(async () => { result.current.inDays(7); });
  await waitFor(() => expect(toast).toHaveBeenCalled());
  return { sent, opts: vi.mocked(toast).mock.calls[0][1]!, now: () => now };
};

it('a quick day asks what to follow up on; Undo then puts back the day and the reason together', async () => {
  const { sent, opts, now } = await boxed({ status: 'applied', followUpOn: '2099-01-02', followUpReason: 'No reply yet?' });
  // The app's own words are not the person's: the box starts empty.
  expect([opts.box!.placeholder, opts.box!.text, opts.box!.saved, opts.box!.maxLength]).toEqual(['What to follow up on? (optional)', '', '', 120]);
  await act(async () => { await opts.box!.send('Call Priya'); });
  expect(sent.at(-1)).toEqual({ followUpReason: 'Call Priya' });
  await act(async () => { await opts.undo!.run(); });
  expect([now().followUpOn, now().followUpReason]).toEqual(['2099-01-02', 'No reply yet?']);
});

it('the words typed in the message, their Undo and the day\'s Undo say from where, as the day did', async () => {
  const { sent, opts } = await boxed({ followUpOn: '2099-01-02' });
  await act(async () => { await opts.box!.send('Call Priya'); });
  const words = vi.mocked(toast).mock.calls.length;
  await act(async () => { await opts.undo!.run(); });
  expect(words).toBe(1);
  expect(sent.map((b) => (b as { from?: string }).from)).toEqual(['ingested', 'ingested', 'ingested']);
});

it('a quick day on a job with a reason of the person\'s starts the box with it', async () => {
  const { opts } = await boxed({ status: 'applied', followUpOn: '2099-01-02', followUpReason: 'Ask Sam' });
  expect([opts.box!.text, opts.box!.saved]).toEqual(['Ask Sam', 'Ask Sam']);
});

it('Undo of the words puts back exactly what was there, the app\'s own words too', async () => {
  const { sent, opts } = await boxed({ status: 'applied', followUpOn: '2099-01-02', followUpReason: 'No reply yet?' });
  const said = await act(() => opts.box!.send('mine'));
  act(() => said(false));
  await act(async () => { await vi.mocked(toast).mock.calls.at(-1)![1]!.undo!.run(); });
  expect(sent.at(-1)).toEqual({ followUpReason: 'No reply yet?' });
});

it('Undo of the day still works after a save of the words was refused', async () => {
  const { opts, now } = await boxed({ status: 'applied', followUpOn: '2099-01-02', followUpReason: 'Ask Sam' });
  server.use(http.patch('*/api/jobs/1', () => new HttpResponse('', { status: 500 }), { once: true }));
  await act(() => opts.box!.send('mine').catch(() => undefined));
  await act(async () => { await opts.undo!.run(); });
  expect([now().followUpOn, now().followUpReason]).toEqual(['2099-01-02', 'Ask Sam']);
});

it('another day picked while the words are still being saved: the new box has them, and its Undo works', async () => {
  vi.mocked(toast).mockClear();
  let now = detail(1, { status: 'applied', followUpOn: '2099-01-02', followUpReason: 'Ask Sam' });
  let release!: () => void;
  server.use(
    http.get('*/api/jobs/1', () => HttpResponse.json(now)),
    http.patch('*/api/jobs/1', async ({ request }) => {
      const b = await request.json() as { followUpOn?: string };
      if (b.followUpOn === undefined) await new Promise<void>((r) => { release = r; });
      now = { ...now, ...b };
      return HttpResponse.json(now);
    }),
  );
  const qc = testQueryClient(false);
  const { result } = renderHook(() => useFollowUp(now), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  await act(async () => { result.current.inDays(7); });
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  const first = vi.mocked(toast).mock.calls[0][1]!;
  act(() => { void first.box!.send('Call Priya'); });
  await waitFor(() => expect(release).toBeTruthy());
  act(() => { result.current.inDays(14); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  await act(async () => release());
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  const second = vi.mocked(toast).mock.calls[1][1]!;
  expect([second.box!.text, second.box!.saved]).toEqual(['Call Priya', 'Call Priya']);
  await act(async () => { await second.undo!.run(); });
  expect(now.followUpReason).toBe('Call Priya');
  expect(now.followUpOn).not.toBe('2099-01-02');
});

/** A quick day, then 'Call Priya' sent from its box. The words' answer waits for `words(status)`; with `holdDay`, a later day's waits for `day()`. */
const sending = async (holdDay = false, before = 'Ask Sam') => {
  dismissMessage(); // A failure an earlier test left: the date box would send it again as it opens.
  vi.mocked(toast).mockClear();
  let now = detail(1, { status: 'applied', followUpOn: '2099-01-02', followUpReason: before });
  const sent: object[] = [];
  let words!: (status?: number) => void, day: (() => void) | undefined;
  let days = 0;
  server.use(
    http.get('*/api/jobs/1', () => HttpResponse.json(now)),
    http.patch('*/api/jobs/1', async ({ request }) => {
      const b = await request.json() as { followUpOn?: string };
      sent.push(b);
      if (b.followUpOn === undefined && sent.length === 2) {
        const status = await new Promise<number | undefined>((r) => { words = r; });
        if (status) return new HttpResponse('', { status });
      } else if (holdDay && b.followUpOn !== undefined && ++days === 2) await new Promise<void>((r) => { day = r; });
      now = { ...now, ...b };
      return HttpResponse.json(now);
    }),
  );
  const qc = testQueryClient(false);
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  const { result } = renderHook(() => useFollowUp(now), { wrapper });
  await act(async () => { result.current.inDays(7); });
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  act(() => { void vi.mocked(toast).mock.calls[0][1]!.box!.send('Call Priya').catch(() => undefined); });
  await waitFor(() => expect(words).toBeTruthy());
  const dialog = () => render(createElement(FollowUpDialog, { d: now, focus: 'reason', onSave: result.current.save, onClose: () => undefined }), { wrapper });
  return { sent, result, dialog, now: () => now, words: (status?: number) => act(async () => words(status)), day: async () => { await waitFor(() => expect(day).toBeTruthy()); await act(async () => day!()); } };
};
const field = () => screen.getByLabelText<HTMLInputElement>(/What to follow up on/);

it('the date box opened while words are being saved shows them, and what is stored again if the save fails', async () => {
  const t = await sending();
  t.dialog();
  expect(field().value).toBe('Call Priya');
  await t.words(500);
  await waitFor(() => expect(field().value).toBe('Ask Sam'));
});

it('and what is typed in the date box wins over the words being saved', async () => {
  const t = await sending();
  t.dialog();
  fireEvent.change(field(), { target: { value: 'Call Priya today' } });
  await t.words(500);
  expect(field().value).toBe('Call Priya today');
});

it('another day whose answer comes after the words: the new box has them, and its Undo works', async () => {
  const t = await sending(true);
  act(() => { t.result.current.inDays(14); });
  await t.words();
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  await t.day();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  const second = vi.mocked(toast).mock.calls[1][1]!;
  expect([second.box!.text, second.box!.saved]).toEqual(['Call Priya', 'Call Priya']);
  await act(async () => { await second.undo!.run(); });
  expect(t.now().followUpReason).toBe('Call Priya');
});

it('Undo of a day picked while words are being saved waits for them', async () => {
  const t = await sending();
  const first = t.now().followUpOn;
  act(() => { t.result.current.inDays(14); });
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  let ended = 'no';
  act(() => { void vi.mocked(toast).mock.calls[1][1]!.undo!.run().then(() => { ended = 'undone'; }, () => { ended = 'refused'; }); });
  await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
  expect([ended, t.sent.length]).toEqual(['no', 3]);
  await t.words();
  await waitFor(() => expect(ended).toBe('undone'));
  expect([t.now().followUpOn, t.now().followUpReason]).toEqual([first, 'Call Priya']);
});

it('a day answered after the words were refused starts its box with what is stored', async () => {
  const t = await sending(true);
  act(() => { t.result.current.inDays(14); });
  await t.words(500);
  await t.day();
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  expect(vi.mocked(toast).mock.calls[1][1]!.box!.saved).toBe('Ask Sam');
});

it('a date box already open follows words sent after it', async () => {
  dismissMessage();
  const { opts, now } = await boxed({ status: 'applied', followUpOn: '2099-01-02', followUpReason: 'Ask Sam' });
  const qc = testQueryClient(false);
  render(createElement(FollowUpDialog, { d: now(), focus: 'reason', onSave: () => Promise.resolve(), onClose: () => undefined }), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  let sent!: Promise<unknown>;
  act(() => { sent = opts.box!.send('Call Priya'); });
  expect(field().value).toBe('Call Priya');
  await act(() => sent);
});

it('Save on a date box left as it shows the words being saved sends nothing of its own', async () => {
  const t = await sending();
  const onSave = vi.fn(() => Promise.resolve());
  const qc = testQueryClient(false);
  render(createElement(FollowUpDialog, { d: t.now(), focus: 'reason', onSave, onClose: () => undefined }), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  expect(onSave).not.toHaveBeenCalled();
  await t.words();
});

it('a day saved with the words untouched, and its Undo, send no words: a refused save keeps them to send again', async () => {
  dismissMessage();
  const { sent, now } = await boxed({ status: 'applied', followUpOn: '2099-01-02', followUpReason: 'Ask Sam' });
  const qc = testQueryClient(false);
  const { result } = renderHook(() => useFollowUp(now()), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children) });
  sent.length = 0;
  vi.mocked(toast).mockClear();
  await act(async () => { await result.current.save('2099-03-04', 'Ask Sam'); });
  await act(async () => { await vi.mocked(toast).mock.calls[0][1]!.undo!.run(); });
  expect(sent).toEqual([{ followUpOn: '2099-03-04' }, { followUpOn: expect.any(String) }]);
});

for (const [how, status] of [['accepted', undefined], ['refused', 500]] as const) {
  for (const [what, before, typed] of [['cleared, none before', '', ''], ['typed back to the old', 'Ask Sam', 'Ask Sam']] as const) {
    it(`words still out, ${how}, then ${what} in the date box: the later words are stored`, async () => {
      const t = await sending(false, before);
      let saved!: Promise<unknown>;
      act(() => { saved = t.result.current.save('2099-03-04', typed); });
      await t.words(status);
      await act(() => saved);
      expect([t.now().followUpOn, t.now().followUpReason]).toEqual(['2099-03-04', typed]);
    });
  }

  it(`a day saved showing the words still out, ${how}: no words sent, and its Undo moves the day back`, async () => {
    const t = await sending();
    const day = t.now().followUpOn;
    await act(() => t.result.current.save('2099-03-04', 'Call Priya'));
    expect(t.sent.at(-1)).toEqual({ followUpOn: '2099-03-04' });
    await t.words(status);
    await act(async () => { await vi.mocked(toast).mock.calls.at(-1)![1]!.undo!.run(); });
    expect([t.now().followUpOn, t.now().followUpReason]).toEqual([day, status ? 'Ask Sam' : 'Call Priya']);
  });
}
