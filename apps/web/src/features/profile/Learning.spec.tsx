import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, type LearningData } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { Learning } from './Learning';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const L = copy.learning;
const PREFS: LearningData['prefs'] = [
  { id: 1, text: 'Base pay matters more than equity.', criterion: 'pay', origin: 'learned', support: 9 },
  { id: 2, text: 'Remote only.', criterion: 'location', origin: 'learned', support: 6 },
];
const learning = (o: Partial<LearningData> = {}): LearningData => ({
  rated: 25, ratedNames: [],
  agreement: { counted: 25, last: { within: 8, of: 10 }, all: { within: 19, of: 25 }, trend: [0.45, 0.5, 0.58, 0.6, 0.68, 0.72, 0.8], dropped: null },
  differ: [{ criterion: 'pay', delta: -1.5 }, { criterion: 'level', delta: 0.8 }, { criterion: 'skills', delta: 0.2 }],
  prefs: PREFS, use: true,
  signals: { rated: 25, movedBack: 1, applied: 12, pass: 9, ok: 6, weight: 37 },
  run: { state: 'done', at: '2026-11-26T10:00:00.000Z' },
  ...o,
});

// A stateful fake: GET serves `data`; every write is recorded and may change `data`.
let data: LearningData;
let sent: { method: string; path: string; body: unknown }[];
const fail = (status: number, message: string) => HttpResponse.json({ message }, { status });
function serve(d: LearningData, writes: Record<string, (body: unknown, id?: string) => Response | void | Promise<Response | void>> = {}) {
  data = d; sent = [];
  const write = (method: string) => async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
    const body = await request.json().catch(() => undefined);
    const path = new URL(request.url).pathname.replace(/^\/api\//, '');
    sent.push({ method, path, body });
    const key = `${method} ${path.replace(/\d+$/, ':id')}`;
    return (await writes[key]?.(body, params.id as string)) ?? HttpResponse.json(data, { status: method === 'POST' && path === 'learning/run' ? 202 : 200 });
  };
  server.use(
    http.get('*/api/learning', () => HttpResponse.json(data)),
    http.post('*/api/learning/run', write('POST')),
    http.post('*/api/learning/prefs', write('POST')),
    http.patch('*/api/learning/prefs/:id', write('PATCH')),
    http.put('*/api/profile', write('PUT')),
  );
}
const show = async (d: LearningData, writes?: Parameters<typeof serve>[1]) => {
  serve(d, writes);
  renderWithClient(<Learning />);
  await screen.findByText(L.signalsTitle);
};
/** A click as a user makes it: the button takes focus first (fireEvent alone does not). */
const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const row = (text: string) => screen.getByText(text).closest('li') as HTMLElement;
/** A write held until `open()`, then answered by `then`. */
const gate = (then: () => Response | void) => { let open!: () => void; const held = new Promise<void>((r) => (open = r)); return { open, fn: () => held.then(then) }; };
// A refetch the section did not start: the switch's save invalidates ['learning'] too.
const refetch = () => fireEvent.click(screen.getByRole('switch', { name: L.use }));

beforeEach(() => vi.mocked(toast.error).mockClear());

describe('Learning', () => {
  it('0 ratings: a call to rate, an empty meter, and the signals that count once 5 are rated', async () => {
    await show(learning({ rated: 0, signals: { rated: 0, movedBack: 0, applied: 2, pass: 3, ok: 1, weight: 0 }, prefs: [] }));
    expect(screen.getByText(L.zeroTitle)).toBeTruthy();
    expect(screen.getByText(L.zeroBody)).toBeTruthy();
    expect(screen.getByText('0 of 5 ratings')).toBeTruthy();
    expect(screen.getByText(/These count once you have rated 5 jobs yourself\./)).toBeTruthy();
    expect(screen.queryByText(L.jobsRated)).toBeNull();
  });

  it('3 ratings: not enough yet, how many more, and the 3 rated companies', async () => {
    await show(learning({ rated: 3, ratedNames: ['Trase Systems', 'Datadog', 'Stripe'] }));
    expect(screen.getByText('3 jobs rated. Not enough to learn from yet.')).toBeTruthy();
    expect(screen.getByText('2 more and the scorer starts using them.')).toBeTruthy();
    expect(screen.getByText('3 of 5 ratings · Trase Systems, Datadog, Stripe')).toBeTruthy();
    expect(screen.queryByText(L.learnedTitle)).toBeNull();
  });

  it('25 ratings: the stats, the trend, where you differ and the signal weights', async () => {
    await show(learning());
    const rated = screen.getByText(L.jobsRated).parentElement as HTMLElement;
    expect(within(rated).getByText('25')).toBeTruthy();
    expect(within(rated).getByText('20 since it started learning')).toBeTruthy();
    expect(screen.getByText('8 of 10')).toBeTruthy();
    expect(screen.getByText('AI is within 1 point of you on 8 of your last 10 rated jobs (19 of all 25).')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Agreement by week, from 45% to 80%' })).toBeTruthy();
    expect(screen.getByText('You rate pay 1.5 lower than the AI')).toBeTruthy();
    expect(screen.getByText('You rate level 0.8 higher than the AI')).toBeTruthy();
    expect(screen.getByText('About the same')).toBeTruthy();
    const weights = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent);
    expect(weights).toEqual(['1', '1', '0.5', '0.5', '0.25']);
    const soFar = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[2].textContent);
    expect(soFar).toEqual(['25', '1', '12', '9', '6']);
    expect(screen.getByText(/Weighted, that is 37 lessons\./)).toBeTruthy();
    expect(screen.queryByText(/These count once/)).toBeNull();
    expect(screen.queryByText(L.droppedTitle)).toBeNull();
    expect(screen.getByText('from 9 rated jobs')).toBeTruthy();
  });

  it('a trend with empty weeks names its first and last real weeks; none at all draws no chart', async () => {
    await show(learning({ agreement: { ...learning().agreement, trend: [null, 0.5, null, 0.6, 0.7, null, null] } }));
    expect(screen.getByRole('img', { name: 'Agreement by week, from 50% to 70%' })).toBeTruthy();
  });

  it('no counted jobs: no agreement stat and no chart', async () => {
    await show(learning({ agreement: { counted: 0, last: { within: 0, of: 0 }, all: { within: 0, of: 0 }, trend: [null, null, null, null, null, null, null], dropped: null } }));
    expect(screen.queryByText(L.agreementLabel)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('agreement dropped: the warning with real counts; Review focuses the preferences, Learn again learns fresh', async () => {
    await show(learning({ rated: 31, agreement: { ...learning().agreement, dropped: { within: 5, of: 10, wasWithin: 6, wasOf: 6 } } }));
    expect(screen.getByText(L.droppedTitle).closest('[role="status"]')?.textContent).toContain('The scorer is matching you less well lately: within 1 point on 5 of your last 10 ratings, down from 6 of 6.');
    fireEvent.click(screen.getByRole('button', { name: L.review }));
    expect(document.activeElement).toBe(screen.getByRole('list', { name: L.learnedTitle }));
    fireEvent.click(screen.getByRole('button', { name: 'Learn again from all 31 ratings' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: 'learning/run', body: { fresh: true } }]));
  });

  it('Edit then Save sends the text and the row reads written by you', async () => {
    await show(learning(), { 'PATCH learning/prefs/:id': (b) => { data = { ...data, prefs: data.prefs.map((p) => (p.id === 1 ? { ...p, text: (b as { text: string }).text, origin: 'user' } /* an edit keeps the support, as the API does */ : p)) }; } });
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
    const input = screen.getByRole('textbox', { name: L.editLabel });
    expect((input as HTMLInputElement).value).toBe(PREFS[0].text);
    fireEvent.change(input, { target: { value: 'Base pay first.' } });
    fireEvent.click(screen.getByRole('button', { name: L.save }));
    await waitFor(() => expect(within(row('Base pay first.')).getByText(L.writtenByYou)).toBeTruthy());
    expect(sent).toEqual([{ method: 'PATCH', path: 'learning/prefs/1', body: { text: 'Base pay first.' } }]);
    expect(screen.queryByRole('textbox', { name: L.editLabel })).toBeNull();
  });

  it('Save with the text unchanged (or only padded) closes the editor and sends nothing', async () => {
    await show(learning());
    for (const value of [PREFS[0].text, `  ${PREFS[0].text} `]) {
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: L.save }));
      expect(screen.queryByRole('textbox', { name: L.editLabel })).toBeNull();
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toEqual([]);
    expect(within(row(PREFS[0].text)).getByText(L.fromRated(9))).toBeTruthy();
  });

  it('Cancel leaves the row as it was and sends nothing', async () => {
    await show(learning());
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
    fireEvent.click(screen.getByRole('button', { name: L.cancel }));
    expect(row(PREFS[0].text)).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('Delete strikes the row with Undo; Undo restores it', async () => {
    await show(learning(), {
      'PATCH learning/prefs/:id': (b) => {
        const st = (b as { state: string }).state;
        data = { ...data, prefs: st === 'deleted' ? data.prefs.filter((p) => p.id !== 2) : PREFS };
      },
    });
    fireEvent.click(within(row(PREFS[1].text)).getByRole('button', { name: L.del }));
    await screen.findByText(L.deleted);
    const gone = row(PREFS[1].text);
    expect(gone.querySelector('s')?.textContent).toBe(PREFS[1].text);
    expect(within(gone).queryByRole('button', { name: L.edit })).toBeNull();
    fireEvent.click(within(gone).getByRole('button', { name: L.undo }));
    await waitFor(() => expect(screen.queryByText(L.deleted)).toBeNull());
    expect(within(row(PREFS[1].text)).getByText('from 6 rated jobs')).toBeTruthy();
    expect(sent.map((s) => s.body)).toEqual([{ state: 'deleted' }, { state: 'active' }]);
    data = { ...data, prefs: [PREFS[0]] }; // a learn run replaced it after the Undo: not something you deleted
    refetch();
    await waitFor(() => expect(screen.queryByText(PREFS[1].text)).toBeNull());
    expect(screen.queryByText(L.deleted)).toBeNull();
  });

  it('Add a preference posts the text', async () => {
    await show(learning(), { 'POST learning/prefs': (b) => { data = { ...data, prefs: [{ id: 3, text: (b as { text: string }).text, criterion: null, origin: 'user', support: null }, ...data.prefs] }; } });
    fireEvent.click(screen.getByRole('button', { name: L.addPref }));
    fireEvent.change(screen.getByPlaceholderText(L.addPlaceholder), { target: { value: 'Startups are fine.' } });
    fireEvent.click(screen.getByRole('button', { name: L.add }));
    await waitFor(() => expect(within(row('Startups are fine.')).getByText(L.writtenByYou)).toBeTruthy());
    expect(sent).toEqual([{ method: 'POST', path: 'learning/prefs', body: { text: 'Startups are fine.' } }]);
    expect(screen.queryByPlaceholderText(L.addPlaceholder)).toBeNull();
  });

  it('the switch: its hint follows it, and a flip saves useLearned', async () => {
    const g = gate(() => { data = { ...data, use: false }; });
    await show(learning(), { 'PUT profile': g.fn });
    expect(screen.getByText(L.useOn)).toBeTruthy();
    const sw = screen.getByRole('switch', { name: L.use });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    press(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false')); // at once, while it saves
    expect(screen.getByText(L.useOff)).toBeTruthy();
    expect(document.activeElement).toBe(sw); // not disabled while it saves, so it keeps focus
    fireEvent.click(sw); // a second press while saving is ignored
    g.open();
    await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBe('false'));
    expect(document.activeElement).toBe(sw);
    expect(sent).toEqual([{ method: 'PUT', path: 'profile', body: { useLearned: false } }]);
    expect(sw.getAttribute('aria-checked')).toBe('false');
  });

  it('running: says it is learning, cannot learn again meanwhile, and polls until the run ends', async () => {
    await show(learning({ rated: 31, run: { state: 'running', at: '2026-11-26T10:00:00.000Z' }, agreement: { ...learning().agreement, dropped: { within: 5, of: 10, wasWithin: 8, wasOf: 10 } } }));
    expect(screen.getByText(L.learning)).toBeTruthy();
    expect(screen.queryByRole('button', { name: L.learnNow })).toBeNull();
    expect(screen.getByRole('button', { name: 'Learn again from all 31 ratings' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Learn again from all 31 ratings' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toEqual([]); // ignored while a run runs
    data = { ...data, run: { state: 'failed', at: '2026-11-26T10:05:00.000Z', error: 'boom' } };
    expect(await screen.findByText("Couldn't learn from your ratings: boom.", undefined, { timeout: 6000 })).toBeTruthy();
  }, 10_000); // the poll is every 2 s

  it('failed: says why, and Try again learns', async () => {
    await show(learning({ run: { state: 'failed', at: '2026-11-26T10:00:00.000Z', error: 'Claude timed out after 10 minutes.' } }));
    expect(screen.getByText("Couldn't learn from your ratings: Claude timed out after 10 minutes.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: L.tryAgain }));
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: 'learning/run', body: {} }]));
  });

  it('5+ rated with no run yet: ready, and Learn now learns', async () => {
    await show(learning({ run: null }));
    expect(screen.getByText(L.ready)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: 'learning/run', body: {} }]));
  });

  it('a done run: no ready line, and Learn now still learns (on demand)', async () => {
    await show(learning());
    expect(screen.queryByText(L.ready)).toBeNull();
    expect(screen.queryByText(L.learning)).toBeNull();
    expect(screen.queryByRole('button', { name: L.tryAgain })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: 'learning/run', body: {} }]));
  });

  it('a run this page started that finishes says so until you leave; one it did not start, or one that failed, does not', async () => {
    const T0 = '2026-11-26T10:00:00.000Z';
    const { unmount } = await (async () => {
      serve(learning({ run: { state: 'done', at: T0 } }), { 'POST learning/run': () => { data = { ...data, run: { state: 'running', at: '2026-11-26T10:01:00.000Z' } }; } });
      const r = renderWithClient(<Learning />);
      await screen.findByText(L.signalsTitle);
      return r;
    })();
    expect(screen.queryByText(L.justLearned)).toBeNull(); // a done run from before this page
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    await screen.findByText(L.learning);
    expect(screen.queryByText(L.justLearned)).toBeNull();
    data = { ...data, run: { state: 'done', at: '2026-11-26T10:02:00.000Z' } };
    const line = await screen.findByText(L.justLearned, undefined, { timeout: 6000 });
    expect(line.closest('[role="status"]')).toBeTruthy();
    // Still there after a refetch the section did not start: the switch's save refetches, and its data (26 rated) lands.
    data = { ...data, rated: 26 };
    refetch();
    await screen.findByText('26');
    await waitFor(() => expect(screen.getByRole('switch', { name: L.use }).getAttribute('aria-disabled')).toBe('false'));
    expect(screen.getByText(L.justLearned)).toBeTruthy();
    unmount();
    renderWithClient(<Learning />); // the page left and opened again
    await screen.findByText(L.signalsTitle);
    expect(screen.queryByText(L.justLearned)).toBeNull();
  }, 10_000); // the poll is every 2 s

  it('one status region stays mounted from running to done: its text changes in place', async () => {
    await show(learning({ run: { state: 'done', at: '2026-11-26T10:00:00.000Z' } }), { 'POST learning/run': () => { data = { ...data, run: { state: 'running', at: '2026-11-26T10:01:00.000Z' } }; } });
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    const region = (await screen.findByText(L.learning)).closest('[role="status"]') as HTMLElement;
    expect(region).toBeTruthy();
    data = { ...data, run: { state: 'done', at: '2026-11-26T10:02:00.000Z' } };
    await waitFor(() => expect(region.textContent).toBe(L.justLearned), { timeout: 6000 });
    expect(region.isConnected).toBe(true);
  }, 10_000); // the poll is every 2 s

  it('a new press clears the just-now line, and a refused one does not bring it back', async () => {
    let refuse = false;
    await show(learning({ run: { state: 'done', at: '2026-11-26T10:00:00.000Z' } }), {
      'POST learning/run': () => {
        if (refuse) return fail(409, L.already);
        data = { ...data, run: { state: 'done', at: '2026-11-26T10:01:00.000Z' } };
      },
    });
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    await screen.findByText(L.justLearned);
    refuse = true;
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    expect(screen.queryByText(L.justLearned)).toBeNull();
    expect((await screen.findByRole('alert')).textContent).toBe(L.already);
    expect(screen.queryByText(L.justLearned)).toBeNull();
  });

  it('a press whose run the page has not seen yet does not call the older done run just now; a failed one never does', async () => {
    // The server still lists the older done run when the press settles.
    await show(learning({ run: { state: 'done', at: '2026-11-26T10:00:00.000Z' } }));
    fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
    await waitFor(() => expect(sent).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(L.justLearned)).toBeNull();
    data = { ...data, run: { state: 'failed', at: '2026-11-26T10:01:00.000Z', error: 'boom' } };
    refetch();
    await screen.findByText("Couldn't learn from your ratings: boom.");
    expect(screen.queryByText(L.justLearned)).toBeNull();
  });

  it('where you differ lists the biggest gap first, as v2', async () => {
    await show(learning({ differ: [{ criterion: 'skills', delta: 0.2 }, { criterion: 'pay', delta: -1.5 }, { criterion: 'level', delta: 0.8 }, { criterion: 'culture', delta: -0.3 }] }));
    const list = screen.getByText(L.differTitle).nextElementSibling as HTMLElement;
    expect(within(list).getAllByRole('listitem').map((li) => li.firstChild?.textContent)).toEqual(['Pay', 'Level', 'Culture', 'Skills']);
  });

  it('the edit and add fields are required and stop at 200 characters', async () => {
    await show(learning());
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
    fireEvent.click(screen.getByRole('button', { name: L.addPref }));
    for (const f of [screen.getByRole('textbox', { name: L.editLabel }), screen.getByRole('textbox', { name: L.addPref })]) {
      expect((f as HTMLInputElement).required).toBe(true);
      expect((f as HTMLInputElement).maxLength).toBe(200);
    }
  });

  it('a second press while a save, delete, undo or add is on its way sends nothing more', async () => {
    const g = gate(() => undefined);
    await show(learning(), { 'PATCH learning/prefs/:id': g.fn, 'POST learning/prefs': g.fn });
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
    fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: 'Edited.' } });
    fireEvent.click(screen.getByRole('button', { name: L.save }));
    await waitFor(() => expect(sent.length).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: L.save }));
    const del = within(row(PREFS[1].text)).getByRole('button', { name: L.del });
    fireEvent.click(del);
    await waitFor(() => expect(sent.length).toBe(2));
    fireEvent.click(del);
    fireEvent.click(screen.getByRole('button', { name: L.addPref }));
    fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: L.add }));
    await waitFor(() => expect(sent.length).toBe(3));
    fireEvent.click(screen.getByRole('button', { name: L.add }));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.map((x) => x.body)).toEqual([{ text: 'Edited.' }, { state: 'deleted' }, { text: 'x' }]);
    g.open();
  });

  it('a second Undo while one is on its way sends nothing more', async () => {
    const g = gate(() => { data = { ...data, prefs: PREFS }; });
    await show(learning(), { 'PATCH learning/prefs/:id': (b) => ((b as { state: string }).state === 'active' ? g.fn() : void (data = { ...data, prefs: [PREFS[0]] })) });
    fireEvent.click(within(row(PREFS[1].text)).getByRole('button', { name: L.del }));
    fireEvent.click(await screen.findByRole('button', { name: L.undo }));
    await waitFor(() => expect(sent.length).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: L.undo }));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.length).toBe(2);
    g.open();
  });

  describe('focus never drops to the page', () => {
    it('Edit focuses the field; Save returns focus to the row Edit', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': (b) => { data = { ...data, prefs: data.prefs.map((p) => (p.id === 1 ? { ...p, text: (b as { text: string }).text, origin: 'user' } : p)) }; } });
      press(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      const input = screen.getByRole('textbox', { name: L.editLabel });
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: 'Pay first.' } });
      fireEvent.submit(input.closest('form') as HTMLFormElement); // Enter in the field submits the form
      await waitFor(() => expect(document.activeElement).toBe(within(row('Pay first.')).getByRole('button', { name: L.edit })));
      expect(sent).toEqual([{ method: 'PATCH', path: 'learning/prefs/1', body: { text: 'Pay first.' } }]);
    });

    it('Cancel and Escape return focus to the row Edit and send nothing', async () => {
      await show(learning());
      press(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      press(screen.getByRole('button', { name: L.cancel }));
      expect(document.activeElement).toBe(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      press(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      fireEvent.keyDown(screen.getByRole('textbox', { name: L.editLabel }), { key: 'Escape' });
      expect(screen.queryByRole('textbox', { name: L.editLabel })).toBeNull();
      expect(document.activeElement).toBe(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      expect(sent).toEqual([]);
    });

    it('Delete focuses Undo; Undo focuses the restored row Delete', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': (b) => { data = { ...data, prefs: (b as { state: string }).state === 'deleted' ? [PREFS[0]] : PREFS }; } });
      press(within(row(PREFS[1].text)).getByRole('button', { name: L.del }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: L.undo })));
      press(screen.getByRole('button', { name: L.undo }));
      await waitFor(() => expect(document.activeElement).toBe(within(row(PREFS[1].text)).getByRole('button', { name: L.del })));
    });

    it('a failed Undo keeps focus on Undo', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': (b) => ((b as { state: string }).state === 'active' ? fail(409, L.full) : void (data = { ...data, prefs: [PREFS[0]] })) });
      press(within(row(PREFS[1].text)).getByRole('button', { name: L.del }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: L.undo })));
      press(screen.getByRole('button', { name: L.undo }));
      await screen.findByRole('alert');
      expect(document.activeElement).toBe(screen.getByRole('button', { name: L.undo }));
    });

    it('Add a preference focuses the field; Add and Escape return focus to Add a preference', async () => {
      await show(learning(), { 'POST learning/prefs': (b) => { data = { ...data, prefs: [{ id: 3, text: (b as { text: string }).text, criterion: null, origin: 'user', support: null }, ...data.prefs] }; } });
      press(screen.getByRole('button', { name: L.addPref }));
      const input = screen.getByRole('textbox', { name: L.addPref });
      expect(document.activeElement).toBe(input);
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: L.addPref }));
      press(screen.getByRole('button', { name: L.addPref }));
      fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: 'Mine.' } });
      fireEvent.submit(screen.getByRole('textbox', { name: L.addPref }).closest('form') as HTMLFormElement);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: L.addPref })));
      expect(sent).toEqual([{ method: 'POST', path: 'learning/prefs', body: { text: 'Mine.' } }]);
    });

    it('Learn now hands focus to the running line', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => { data = { ...data, run: { state: 'running', at: '2026-11-26T10:00:00.000Z' } }; } });
      press(screen.getByRole('button', { name: L.learnNow }));
      await waitFor(() => expect(document.activeElement?.textContent).toBe(L.learning));
    });

    it('Learn again stays where it is, so it keeps focus', async () => {
      await show(learning({ rated: 31, agreement: { ...learning().agreement, dropped: { within: 5, of: 10, wasWithin: 8, wasOf: 10 } } }),
        { 'POST learning/run': () => { data = { ...data, run: { state: 'running', at: '2026-11-26T10:00:00.000Z' } }; } });
      const again = screen.getByRole('button', { name: 'Learn again from all 31 ratings' });
      press(again);
      await screen.findByText(L.learning);
      await new Promise((r) => setTimeout(r, 30));
      expect(document.activeElement).toBe(again);
    });

    it('Learn again whose quick run clears the drop (the button goes, no run runs) hands focus to the preferences, not the empty status', async () => {
      await show(learning({ rated: 31, agreement: { ...learning().agreement, dropped: { within: 5, of: 10, wasWithin: 8, wasOf: 10 } } }),
        { 'POST learning/run': () => { data = { ...data, agreement: { ...data.agreement, dropped: null }, run: { state: 'done', at: '2026-11-26T10:05:00.000Z' } }; } });
      press(screen.getByRole('button', { name: 'Learn again from all 31 ratings' }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('list', { name: L.learnedTitle })));
    });

    it('a run that is done before the page looks again leaves focus on Learn now, which stays', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => { data = { ...data, run: { state: 'done', at: '2026-11-26T10:00:00.000Z' } }; } });
      const now = screen.getByRole('button', { name: L.learnNow });
      press(now);
      await waitFor(() => expect(screen.queryByText(L.ready)).toBeNull());
      expect(document.activeElement).toBe(now);
    });

    it('Try again on a run that is done before the page looks again: focus stays on the button, now Learn now', async () => {
      await show(learning({ run: { state: 'failed', at: '2026-11-26T10:00:00.000Z', error: 'boom' } }),
        { 'POST learning/run': () => { data = { ...data, run: { state: 'done', at: '2026-11-26T10:01:00.000Z' } }; } });
      press(screen.getByRole('button', { name: L.tryAgain }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: L.learnNow })));
    });
  });

  describe('failures show inline (design section 9)', () => {
    it('a learn that fails for another reason says so in plain words, not the raw error', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => fail(500, 'Internal server error') });
      fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
      expect((await screen.findByRole('alert')).textContent).toBe(L.learnError);
    });

    it('a refused edit gives the reason without the field name', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': () => fail(400, `text: ${L.textLength}`) });
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: '  ' } });
      fireEvent.click(screen.getByRole('button', { name: L.save }));
      expect((await screen.findByRole('alert')).textContent).toBe(`${L.saveError} ${L.textLength}`);
    });

    it('a failed load says so, and Try again loads it', async () => {
      let ok = false;
      server.use(http.get('*/api/learning', () => (ok ? HttpResponse.json(learning()) : fail(500, 'boom'))));
      renderWithClient(<Learning />);
      expect((await screen.findByRole('alert')).textContent).toBe(L.loadError);
      ok = true;
      fireEvent.click(screen.getByRole('button', { name: L.tryAgain }));
      expect(await screen.findByText(L.signalsTitle)).toBeTruthy();
    });

    it('a refused learn hands nothing off: later data never pulls focus to the preferences', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => fail(409, 'Claude is paused: usage limit.') });
      press(screen.getByRole('button', { name: L.learnNow }));
      await screen.findByRole('alert');
      act(() => (document.activeElement as HTMLElement).blur());
      data = { ...data, rated: 26 };
      refetch();
      await screen.findByText('26');
      expect(document.activeElement).not.toBe(screen.getByRole('list', { name: L.learnedTitle }));
    });

    it('a learn refused shows its reason', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => fail(409, 'Claude is paused: usage limit.') });
      fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
      expect((await screen.findByRole('alert')).textContent).toBe('Claude is paused: usage limit.');
    });

    it('a failed edit keeps the typed text and says so; the other rows are untouched', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': () => fail(500, 'boom') });
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.edit }));
      fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: 'Mine now.' } });
      fireEvent.click(screen.getByRole('button', { name: L.save }));
      expect((await screen.findByRole('alert')).textContent).toBe(L.saveError);
      expect((screen.getByRole('textbox', { name: L.editLabel }) as HTMLInputElement).value).toBe('Mine now.');
      expect(row(PREFS[1].text)).toBeTruthy();
    });

    it('a refused add keeps the text and gives the reason', async () => {
      await show(learning(), { 'POST learning/prefs': () => fail(400, L.full) });
      fireEvent.click(screen.getByRole('button', { name: L.addPref }));
      fireEvent.change(screen.getByPlaceholderText(L.addPlaceholder), { target: { value: 'One more.' } });
      fireEvent.click(screen.getByRole('button', { name: L.add }));
      expect((await screen.findByRole('alert')).textContent).toBe(`${L.saveError} ${L.full}`);
      expect((screen.getByPlaceholderText(L.addPlaceholder) as HTMLInputElement).value).toBe('One more.');
    });

    it('a failed delete leaves the row as it was, never struck while it waits, nor later if it goes for another reason', async () => {
      const g = gate(() => fail(500, 'boom'));
      await show(learning(), { 'PATCH learning/prefs/:id': g.fn });
      fireEvent.click(within(row(PREFS[1].text)).getByRole('button', { name: L.del }));
      await waitFor(() => expect(sent.length).toBe(1));
      expect(screen.queryByText(L.deleted)).toBeNull();
      expect(screen.getAllByText(PREFS[1].text)).toHaveLength(1);
      g.open();
      expect((await screen.findByRole('alert')).textContent).toBe(L.deleteError);
      expect(screen.queryByText(L.deleted)).toBeNull();
      expect(within(row(PREFS[1].text)).getByRole('button', { name: L.edit })).toBeTruthy();
      data = { ...data, prefs: [PREFS[0]] }; // a learn run replaced it: you did not delete it
      refetch();
      await waitFor(() => expect(screen.queryByText(PREFS[1].text)).toBeNull());
      expect(screen.queryByText(L.deleted)).toBeNull();
    });

    it('a failed undo leaves the row deleted and says why', async () => {
      await show(learning(), {
        'PATCH learning/prefs/:id': (b) => {
          if ((b as { state: string }).state === 'active') return fail(409, L.full);
          data = { ...data, prefs: data.prefs.filter((p) => p.id !== 2) };
        },
      });
      fireEvent.click(within(row(PREFS[1].text)).getByRole('button', { name: L.del }));
      await screen.findByText(L.deleted);
      fireEvent.click(screen.getByRole('button', { name: L.undo }));
      expect((await screen.findByRole('alert')).textContent).toBe(`${L.undoError} ${L.full}`);
      expect(screen.getByText(L.deleted)).toBeTruthy();
    });

    it('a failed switch save reverts and says so', async () => {
      await show(learning(), { 'PUT profile': () => fail(500, 'boom') });
      const sw = screen.getByRole('switch', { name: L.use });
      fireEvent.click(sw);
      expect((await screen.findByRole('alert')).textContent).toBe('Could not save. Your change was undone.');
      expect(sw.getAttribute('aria-checked')).toBe('true');
      expect(screen.getByText(L.useOn)).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('a switch save that fails after you left tells by toast', async () => {
      const g = gate(() => fail(500, 'boom'));
      serve(learning(), { 'PUT profile': g.fn });
      const { unmount } = renderWithClient(<Learning />);
      fireEvent.click(await screen.findByRole('switch', { name: L.use }));
      await waitFor(() => expect(sent.length).toBe(1));
      unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(L.switchLost, { id: 'use-learned-save' }));
    });
  });
});
