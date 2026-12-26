import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { testQueryClient } from '../../test/fixtures';
import { Notes } from './Sections';

const wait = (ms = 30) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const DEBOUNCE = 700;
const SAID = 'Not saved. It is sent again when you type or leave.';
/** Each PATCH waits for its own `answer(status)`; `sent` is the notes it carried. */
const serve = () => {
  const sent: string[] = [];
  const answers: ((status: number) => void)[] = [];
  server.use(http.patch('*/api/jobs/41', async ({ request }) => {
    sent.push(((await request.json()) as { notes: string }).notes);
    const status = await new Promise<number>((r) => answers.push(r));
    return HttpResponse.json({}, { status });
  }));
  return { sent, answer: async (i: number, status: number) => { answers[i](status); await wait(); } };
};
const start = () => {
  const qc = testQueryClient();
  const view = () => render(<QueryClientProvider client={qc}><Notes id={41} initial="old" /></QueryClientProvider>);
  return { view, first: view() };
};
const box = () => screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

it('words typed while a save is out stay when it lands, though their own save is refused later', async () => {
  const api = serve();
  const { view, first } = start();
  type('call');
  await wait(DEBOUNCE);
  type('call Sam');
  await wait(DEBOUNCE);
  await api.answer(0, 200);
  await api.answer(1, 500);
  first.unmount();
  view();
  expect(box().value).toBe('call Sam');
  cleanup(); // leaving sends the refused words again: answered here, not after the test
  await wait();
  await api.answer(2, 200);
});

it('a refused note says it is not saved, and is sent again on leaving, from this box or the next', async () => {
  const api = serve();
  const { view, first } = start();
  type('call Sam');
  await wait(DEBOUNCE);
  expect(screen.queryByText(SAID)).toBeNull();
  await api.answer(0, 500);
  expect(screen.getByRole('alert').textContent).toBe(SAID);
  first.unmount(); // leaving
  await wait();
  expect(api.sent).toEqual(['call Sam', 'call Sam']);
  const next = view(); // back while that one is out
  await api.answer(1, 500);
  expect(screen.getByRole('alert').textContent).toBe(SAID);
  next.unmount();
  await wait();
  expect(api.sent).toEqual(['call Sam', 'call Sam', 'call Sam']);
  view();
  await api.answer(2, 200);
  expect(screen.queryByText(SAID)).toBeNull();
});

it('the next keystroke sends refused words again, and the line goes once they are saved', async () => {
  const api = serve();
  start();
  type('call Sam');
  await wait(DEBOUNCE);
  await api.answer(0, 500);
  expect(screen.getByRole('alert').textContent).toBe(SAID);
  type('call Sam today');
  await wait(DEBOUNCE);
  expect(api.sent).toEqual(['call Sam', 'call Sam today']);
  await api.answer(1, 200);
  expect(screen.queryByText(SAID)).toBeNull();
});

it('leaving the box sends refused words again, once: the box stays drawn behind another tab of the job', async () => {
  const api = serve();
  const { first } = start();
  type('call Sam');
  await wait(DEBOUNCE);
  await api.answer(0, 500);
  fireEvent.blur(box());
  await wait();
  expect(api.sent).toEqual(['call Sam', 'call Sam']);
  fireEvent.blur(box()); // that one is still out
  first.unmount();
  await wait();
  expect(api.sent).toEqual(['call Sam', 'call Sam']);
  await api.answer(1, 200);
});
