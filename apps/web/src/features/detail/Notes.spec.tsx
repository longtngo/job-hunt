import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { testQueryClient } from '../../test/fixtures';
import { Notes } from './Sections';

const wait = (ms = 30) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const DEBOUNCE = 700;
const SAID = 'Not saved. It is sent again when you type or leave.';
const CHANGED = 'This note was changed somewhere else. Yours is not saved.';
/** Each PATCH waits for its own `answer(status)`; `sent` is the notes it carried, `was` the note each started from. */
const serve = () => {
  const sent: string[] = [];
  const was: (string | undefined)[] = [];
  const answers: ((status: number) => void)[] = [];
  server.use(http.patch('*/api/jobs/41', async ({ request }) => {
    const body = (await request.json()) as { notes: string; notesWas?: string };
    sent.push(body.notes);
    was.push(body.notesWas);
    const status = await new Promise<number>((r) => answers.push(r));
    return HttpResponse.json({}, { status });
  }));
  return { sent, was, answer: async (i: number, status: number) => { answers[i](status); await wait(); } };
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

const asksBeforeUnload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

it('the tab asks before it unloads while refused words wait, though the box has gone, and not once they are saved', async () => {
  const api = serve();
  const { view, first } = start();
  type('call Sam');
  await wait(DEBOUNCE);
  expect(asksBeforeUnload()).toBe(false);
  await api.answer(0, 500);
  expect(asksBeforeUnload()).toBe(true);
  first.unmount();
  await wait();
  await api.answer(1, 500);
  expect(asksBeforeUnload()).toBe(true);
  view();
  type('call Sam today');
  await wait(DEBOUNCE);
  await api.answer(2, 200);
  expect(asksBeforeUnload()).toBe(false);
});

it('two saves keep their order, and each carries the note the server then has', async () => {
  const api = serve();
  start();
  type('call');
  await wait(DEBOUNCE);
  type('call Sam');
  await wait(DEBOUNCE);
  expect(api.sent).toEqual(['call']); // the second waits for the first
  await api.answer(0, 200);
  expect(api.sent).toEqual(['call', 'call Sam']);
  expect(api.was).toEqual(['old', 'call']);
  await api.answer(1, 200);
});

it('after a save that failed, the next still starts from the note saved last', async () => {
  const api = serve();
  start();
  type('call');
  await wait(DEBOUNCE);
  await api.answer(0, 500);
  type('call Sam');
  await wait(DEBOUNCE);
  expect(api.was).toEqual(['old', 'old']);
  await api.answer(1, 200);
});

describe('the note was changed somewhere else', () => {
  const clash = async () => {
    const api = serve();
    const s = start();
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(0, 409);
    return { api, ...s };
  };
  const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await wait(); };

  it('says so, keeps the words, and sends nothing by itself: not on typing, leaving or coming back', async () => {
    const { api, view, first } = await clash();
    expect(screen.getByRole('alert').textContent).toContain(CHANGED);
    expect(screen.queryByText(SAID)).toBeNull();
    type('call Sam today');
    await wait(DEBOUNCE);
    fireEvent.blur(box());
    first.unmount();
    await wait();
    view();
    expect(box().value).toBe('call Sam today');
    expect(screen.getByRole('alert').textContent).toContain(CHANGED);
    expect(api.sent).toEqual(['call Sam']);
    expect(asksBeforeUnload()).toBe(true);
    await press('Use mine');
    await api.answer(1, 200);
  });

  it('Use mine writes my words over it', async () => {
    const { api } = await clash();
    await press('Use mine');
    expect(api.sent).toEqual(['call Sam', 'call Sam']);
    expect(api.was[1]).toBeUndefined();
    await api.answer(1, 200);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box().value).toBe('call Sam');
    expect(document.activeElement).toBe(box());
    expect(asksBeforeUnload()).toBe(false);
  });

  it('Use the other shows the stored note and drops mine', async () => {
    const { api } = await clash();
    server.use(http.get('*/api/jobs/41', () => HttpResponse.json({ notes: 'theirs' })));
    await press('Use the other');
    expect(box().value).toBe('theirs');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(box());
    expect(asksBeforeUnload()).toBe(false);
    type('theirs, and Sam');
    await wait(DEBOUNCE);
    expect(api.was[1]).toBe('theirs');
    await api.answer(1, 200);
  });

  it('Use the other that cannot be read keeps my words and the question', async () => {
    await clash();
    server.use(http.get('*/api/jobs/41', () => HttpResponse.json({}, { status: 500 })));
    await press('Use the other');
    expect(box().value).toBe('call Sam');
    expect(screen.getByRole('alert').textContent).toContain(CHANGED);
  });
});
