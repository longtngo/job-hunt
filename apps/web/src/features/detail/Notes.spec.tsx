import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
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
    return status ? HttpResponse.json({}, { status }) : HttpResponse.error();
  }));
  return { sent, was, answer: async (i: number, status: number) => { answers[i](status); await wait(); } };
};
const start = () => {
  const qc = testQueryClient();
  const drawn = (initial: string) => <QueryClientProvider client={qc}><Notes id={41} initial={initial} /></QueryClientProvider>;
  const view = (initial = 'old') => render(drawn(initial));
  return { qc, view, drawn, first: view() };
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
  expect(asksBeforeUnload()).toBe(false);
  type('c');
  expect(asksBeforeUnload()).toBe(true); // from the first letter: nothing is stored yet
  type('call Sam');
  await wait(DEBOUNCE);
  expect(asksBeforeUnload()).toBe(true); // and while the save is out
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

  const theirs = () => {
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    server.use(http.get('*/api/jobs/41', async () => { await held; return HttpResponse.json({ notes: 'theirs' }); }));
    return async () => { answer(); await wait(); };
  };

  it('typed after Use the other was pressed: its late answer changes nothing and the question stands', async () => {
    const { api } = await clash();
    const answer = theirs();
    await press('Use the other');
    type('call Sam, one more');
    await answer();
    expect(box().value).toBe('call Sam, one more');
    expect(screen.getByRole('alert').textContent).toContain(CHANGED);
    await wait(DEBOUNCE);
    expect(api.sent).toEqual(['call Sam']);
    await press('Use mine');
    await api.answer(1, 200);
  });

  it.each([['is out', undefined], ['was stored', 200], ['was refused', 409]])('Use mine pressed after Use the other, and it %s when the other arrives: mine stays', async (_n, status) => {
    const { api } = await clash();
    const answer = theirs();
    await press('Use the other');
    await press('Use mine');
    if (status) await api.answer(1, status);
    await answer();
    expect(box().value).toBe('call Sam');
    if (!status) await api.answer(1, 200);
  });

  it('left and come back to while the other is read: the answer changes nothing', async () => {
    const { first, view } = await clash();
    const answer = theirs();
    await press('Use the other');
    first.unmount();
    view();
    await answer();
    expect(box().value).toBe('call Sam');
    expect(screen.getByRole('alert').textContent).toContain(CHANGED);
    expect(asksBeforeUnload()).toBe(true); // the words still wait
  });

  it('a save queued behind the refused one lands after all (the note was put back): the question goes', async () => {
    const api = serve();
    start();
    type('one');
    await wait(DEBOUNCE);
    type('one two');
    await wait(DEBOUNCE);
    await api.answer(0, 409);
    await api.answer(1, 200);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asksBeforeUnload()).toBe(false);
  });

  it('a save still out when the other was taken asks nothing when it is refused: its note is not the base any more', async () => {
    const api = serve();
    start();
    type('one');
    await wait(DEBOUNCE);
    type('one two');
    await wait(DEBOUNCE); // queued behind the first
    await api.answer(0, 409);
    server.use(http.get('*/api/jobs/41', () => HttpResponse.json({ notes: 'theirs' })));
    await press('Use the other');
    await api.answer(1, 409);
    expect(box().value).toBe('theirs');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asksBeforeUnload()).toBe(false);
  });

  it('Use the other that cannot be read keeps my words and the question', async () => {
    await clash();
    server.use(http.get('*/api/jobs/41', () => HttpResponse.json({}, { status: 500 })));
    await press('Use the other');
    expect(box().value).toBe('call Sam');
    expect(screen.getByRole('alert').textContent).toContain(CHANGED);
  });
});

describe('words not stored yet', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('with the connection lost the box says so, keeps asking before unload, and sends once when it is back', async () => {
    const api = serve();
    start();
    act(() => onlineManager.setOnline(false));
    expect(screen.queryByText(SAID)).toBeNull(); // nothing typed
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(0, 0);
    expect(screen.getByRole('alert').textContent).toBe(SAID);
    expect(asksBeforeUnload()).toBe(true);
    act(() => onlineManager.setOnline(true));
    await wait();
    expect(api.sent).toEqual(['call Sam', 'call Sam']);
    await api.answer(1, 200);
    expect(screen.queryByText(SAID)).toBeNull();
    expect(asksBeforeUnload()).toBe(false);
  });

  it('words of a box that was closed with no connection are sent once when it is back', async () => {
    const api = serve();
    const { first } = start();
    act(() => onlineManager.setOnline(false));
    type('call Sam');
    first.unmount();
    await wait();
    await api.answer(0, 0);
    act(() => onlineManager.setOnline(true));
    await wait();
    expect(api.sent).toEqual(['call Sam', 'call Sam']);
    await api.answer(1, 200);
    expect(asksBeforeUnload()).toBe(false);
  });

  it('words that never left are not taken for stored: a save that landed before them raises no question', async () => {
    const api = serve();
    start();
    type('call'); // it lands, and its answer is lost
    await wait(DEBOUNCE);
    await api.answer(0, 0);
    act(() => onlineManager.setOnline(false));
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(1, 0);
    act(() => onlineManager.setOnline(true));
    await wait();
    await api.answer(2, 409); // 'call' is stored
    expect(api.was).toEqual(['old', 'old', 'old', 'call']);
    await api.answer(3, 200);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a save that got no answer', () => {
  it.each([['the connection dropped', 0], ['the server failed', 502]])('%s and it had landed: typing on raises no question', async (_n, status) => {
    const api = serve();
    start();
    type('call');
    await wait(DEBOUNCE);
    await api.answer(0, status);
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(1, 409); // 'call' is stored
    expect(api.was).toEqual(['old', 'old', 'call']);
    await api.answer(2, 200);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asksBeforeUnload()).toBe(false);
  });

  it('refused with those words too: somebody else wrote, so the person is asked, once more tried only once', async () => {
    const api = serve();
    start();
    type('call');
    await wait(DEBOUNCE);
    await api.answer(0, 0);
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(1, 409);
    await api.answer(2, 409);
    expect(screen.getByRole('alert').textContent).toContain('changed somewhere else');
    expect(api.sent).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Use mine' }));
    await wait();
    await api.answer(3, 200);
  });

  it('words from before a save that landed are not tried again', async () => {
    const api = serve();
    start();
    type('call');
    await wait(DEBOUNCE);
    await api.answer(0, 0);
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(1, 200);
    type('call Sam today');
    await wait(DEBOUNCE);
    await api.answer(2, 409); // someone put 'call' back on purpose: that is theirs
    expect(screen.getByRole('alert').textContent).toContain('changed somewhere else');
    expect(api.sent).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Use mine' }));
    await wait();
    await api.answer(3, 200);
  });
});

describe('the stored note', () => {
  it('words found waiting keep the note they were typed over, whatever is stored by now', async () => {
    const api = serve();
    const { first, view } = start();
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(0, 500);
    first.unmount();
    await wait();
    await api.answer(1, 500);
    view('theirs');
    expect(box().value).toBe('call Sam');
    fireEvent.blur(box());
    await wait();
    expect(api.was[2]).toBe('old');
    await api.answer(2, 200);
  });

  it('a save that lands writes the cached job, so the next box starts from it', async () => {
    const api = serve();
    const { qc } = start();
    qc.setQueryData(['job', 41], { notes: 'old' });
    type('call Sam');
    await wait(DEBOUNCE);
    await api.answer(0, 200);
    expect(qc.getQueryData(['job', 41])).toEqual({ notes: 'call Sam' });
  });

  it('a box with nothing waiting and no focus follows it, and writes over it without a question', async () => {
    const api = serve();
    const { first, drawn } = start();
    first.rerender(drawn('theirs'));
    expect(box().value).toBe('theirs');
    type('theirs, and Sam');
    await wait(DEBOUNCE);
    expect(api.was).toEqual(['theirs']);
    await api.answer(0, 200);
  });

  it('a box with focus keeps what it shows until focus leaves', async () => {
    const { first, drawn } = start();
    box().focus();
    first.rerender(drawn('theirs'));
    expect(box().value).toBe('old');
    act(() => box().blur());
    expect(box().value).toBe('theirs');
  });

  it('a box with words waiting keeps them', async () => {
    const api = serve();
    const { first, drawn } = start();
    type('call Sam');
    first.rerender(drawn('theirs'));
    expect(box().value).toBe('call Sam');
    await wait(DEBOUNCE);
    expect(api.was).toEqual(['old']);
    await api.answer(0, 200);
  });
});
