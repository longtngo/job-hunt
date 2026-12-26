import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, type LearnedRule, type LearningData } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { QueryClientProvider } from '@tanstack/react-query';
import { Learning } from './Learning';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const L = copy.learning;
const PREFS: LearningData['prefs'] = [
  { id: 1, text: 'Base pay matters more than equity.', criterion: 'pay', origin: 'learned', support: 9 },
  { id: 2, text: 'Remote only.', criterion: 'location', origin: 'learned', support: 6 },
];
const rule = (o: Partial<LearnedRule> = {}): LearnedRule => ({
  id: 10, text: 'No ruby roles.', state: 'rejecting', on: true, support: 3, moveBacks: 0, block: null, blockWhy: null, conflictWith: null,
  sources: [
    { jobId: 1, title: 'Backend Dev', company: 'Acme', comment: 'no ruby experience', rating: null },
    { jobId: 2, title: 'Engineer', company: 'Globex', comment: null, rating: 2 },
  ],
  ...o,
});
const learning = (o: Partial<LearningData> = {}): LearningData => ({
  rated: 25, ratedNames: [], dealbreakers: [], lessons: 25, comments: 0, ruleMin: 2,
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
    http.patch('*/api/profile', write('PATCH')),
  );
}
/** The list of preferences, under its own heading. */
const LIKES = 'What it thinks you like';
/** The rows under a "where you differ" heading. */
const rows = (heading: string) => [...(screen.getByText(heading).nextElementSibling as HTMLElement).children].map((r) => r.textContent);
const saveTyped = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const show = async (d: LearningData, writes?: Parameters<typeof serve>[1]) => {
  serve(d, writes);
  renderWithClient(<Learning />);
  await screen.findByText(L.signalsTitle);
};
/** A click as a user makes it: the button takes focus first (fireEvent alone does not). */
const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const row = (text: string) => screen.getByText(text).closest('li') as HTMLElement;
/** Delete as a user makes it: the first press arms, the second within 5 s confirms. */
const del = (r: HTMLElement) => { const b = within(r).queryByRole('button', { name: L.deletePref }) ?? within(r).getByRole('button', { name: L.deleteRule }); press(b); press(b); };
/** A write held until `open()`, then answered by `then`. */
const gate = (then: () => Response | void) => { let open!: () => void; const held = new Promise<void>((r) => (open = r)); return { open, fn: () => held.then(then) }; };
// A refetch the section did not start: the switch's save invalidates ['learning'] too.
const refetch = () => fireEvent.click(screen.getByRole('switch', { name: L.use }));

beforeEach(() => vi.mocked(toast.error).mockClear());

describe('Learning', () => {
  it('0 ratings: a call to rate, an empty meter, and the signals that count once 5 are rated', async () => {
    await show(learning({ rated: 0, lessons: 0, signals: { rated: 0, movedBack: 0, applied: 2, pass: 3, ok: 1, weight: 0 }, prefs: [] }));
    expect(screen.getByText(L.zeroTitle)).toBeTruthy();
    expect(screen.getByText(L.zeroBody)).toBeTruthy();
    expect(screen.getByText(L.ratingsOf5(0))).toBeTruthy();
    expect(screen.getByText(/These count once you have rated or commented on 5 jobs yourself\./)).toBeTruthy();
    expect(screen.queryByText(L.jobsRated)).toBeNull();
  });

  it('an older API that sends no rule fields: lessons read as the rated count, no rules, and the comments setting reads 2', async () => {
    const { dealbreakers: _d, lessons: _l, comments: _c, ruleMin: _r, ...old } = learning();
    await show(old as LearningData);
    const rated = screen.getByText(L.jobsRated).parentElement as HTMLElement;
    expect(within(rated).getByText('25')).toBeTruthy();
    expect((screen.getByLabelText(L.ruleMinLabel) as HTMLInputElement).value).toBe('2');
    expect(screen.getByText(L.nothingYet)).toBeTruthy();
  });

  it('3 ratings: not enough yet, how many more, and the 3 rated companies', async () => {
    await show(learning({ rated: 3, lessons: 3, ratedNames: ['Trase Systems', 'Datadog', 'Stripe'] }));
    expect(screen.getByText(L.few(3))).toBeTruthy();
    expect(screen.getByText('2 more and the scorer starts using them.')).toBeTruthy();
    expect(screen.getByText(`${L.ratingsOf5(3)} · Trase Systems, Datadog, Stripe`)).toBeTruthy();
    expect(screen.queryByText(LIKES)).toBeNull();
  });

  it('25 ratings: the stats, the trend, where you differ and the signal weights', async () => {
    await show(learning());
    const rated = screen.getByText(L.jobsRated).parentElement as HTMLElement;
    expect(within(rated).getByText('25')).toBeTruthy();
    expect(within(rated).getByText('20 since it started learning')).toBeTruthy();
    expect(screen.getByText('8 of 10')).toBeTruthy();
    expect(screen.getByText("On 8 of your last 10 rated jobs, the AI's scores for what you rated were within 1 point of yours on average (19 of all 25).")).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Agreement by week, from 45% to 80%' })).toBeTruthy();
    expect(rows(L.differHigher)).toEqual(['Level0.8 points']);
    expect(rows(L.differLower)).toEqual(['Pay1.5 points']); // skills, 0.2 apart, is about the same and is not listed
    const weights = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent);
    expect(weights).toEqual(['1', '1', '0.5', '0.5', '0.25']);
    const soFar = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[2].textContent);
    expect(soFar).toEqual(['25', '1', '12', '9', '6']);
    expect(screen.getByText(/Weighted, that is 37 lessons\./)).toBeTruthy();
    expect(screen.queryByText(/These count once/)).toBeNull();
    expect(screen.queryByText(L.droppedTitle)).toBeNull();
    expect(screen.getByText('from 9 rated jobs')).toBeTruthy();
  });

  it.each([L.deletePref, L.deleteRule])('%s: the word lies over the row, whose own room stays the icon\'s', async (name) => {
    await show(learning({ dealbreakers: [rule()] }));
    const b = screen.getAllByRole('button', { name })[0];
    // The slot keeps the icon button's size, and the button is out of the flow: growing moves no text.
    expect(b.parentElement!.className).toContain('relative size-9 max-[839px]:size-11');
    expect(b.className.split(' ')).toContain('absolute');
    expect(b.className.split(' ')).not.toContain('relative');
    press(b);
    expect(b.textContent).toContain('Confirm?');
  });

  // 8
  it('each of the three figures has its title above it', async () => {
    await show(learning());
    const card = screen.getByRole('img', { name: /^Agreement by week/ }).parentElement as HTMLElement;
    expect(card.firstElementChild?.textContent).toBe(L.trendTitle);
    expect(card.firstElementChild?.className).toContain('text-muted-foreground');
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
    expect(screen.getByText(L.droppedTitle).closest('[role="status"]')?.textContent).toContain('The scorer is matching you less well lately: within 1 point of your ratings on average on 5 of your last 10 rated jobs, down from 6 of 6.');
    fireEvent.click(screen.getByRole('button', { name: L.review }));
    expect(document.activeElement).toBe(screen.getByRole('list', { name: LIKES }));
    fireEvent.click(screen.getByRole('button', { name: 'Learn again from all 31 ratings' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: 'learning/run', body: { fresh: true } }]));
  });

  it('the agreement warning comes into a region already on the page, so a screen reader hears it', async () => {
    await show(learning({ rated: 31 }));
    const before = screen.queryAllByRole('status');
    data = { ...data, agreement: { ...data.agreement, dropped: { within: 5, of: 10, wasWithin: 8, wasOf: 10 } } };
    refetch();
    expect(before).toContain((await screen.findByText(L.droppedTitle)).closest('[role="status"]'));
  });

  it('Edit then Save sends the text and the row reads written by you', async () => {
    await show(learning(), { 'PATCH learning/prefs/:id': (b) => { data = { ...data, prefs: data.prefs.map((p) => (p.id === 1 ? { ...p, text: (b as { text: string }).text, origin: 'user' } /* an edit keeps the support, as the API does */ : p)) }; } });
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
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
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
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
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
    fireEvent.click(screen.getByRole('button', { name: L.cancel }));
    expect(row(PREFS[0].text)).toBeTruthy();
    expect(sent).toEqual([]);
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
    await show(learning(), { 'PATCH profile': g.fn });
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
    expect(sent).toEqual([{ method: 'PATCH', path: 'profile', body: { useLearned: false } }]);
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

  it.each([undefined, '', '  ', '...'])('failed with no reason to give (%j): the plain line, and Try again', async (error) => {
    await show(learning({ run: { state: 'failed', at: '2026-11-26T10:00:00.000Z', error } }));
    expect(screen.getByText("Couldn't learn from your ratings.")).toBeTruthy();
    expect(screen.getByRole('button', { name: L.tryAgain })).toBeTruthy();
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
    data = { ...data, rated: 26, lessons: 26 };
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

  it('where you differ lists the biggest gap first, under its heading, and leaves out what is about the same', async () => {
    await show(learning({ differ: [{ criterion: 'skills', delta: 0.2 }, { criterion: 'pay', delta: -1.5 }, { criterion: 'level', delta: 0.8 }, { criterion: 'bonus_equity', delta: 1.2 }] }));
    expect(rows(L.differHigher)).toEqual(['Bonus & equity1.2 points', 'Level0.8 points']);
    expect(rows(L.differLower)).toEqual(['Pay1.5 points']);
  });

  it('the edit and add fields are required and stop at 200 characters', async () => {
    await show(learning());
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
    fireEvent.click(screen.getByRole('button', { name: L.addPref }));
    for (const f of [screen.getByRole('textbox', { name: L.editLabel }), screen.getByRole('textbox', { name: L.addPref })]) {
      expect((f as HTMLInputElement).required).toBe(true);
      expect((f as HTMLInputElement).maxLength).toBe(200);
    }
  });

  it('a second press while a save, delete or add is on its way sends nothing more', async () => {
    const g = gate(() => undefined);
    await show(learning(), { 'PATCH learning/prefs/:id': g.fn, 'POST learning/prefs': g.fn });
    fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
    fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: 'Edited.' } });
    fireEvent.click(screen.getByRole('button', { name: L.save }));
    await waitFor(() => expect(sent.length).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: L.save }));
    del(row(PREFS[1].text));
    await waitFor(() => expect(sent.length).toBe(2));
    del(row(PREFS[1].text));
    fireEvent.click(screen.getByRole('button', { name: L.addPref }));
    fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: L.add }));
    await waitFor(() => expect(sent.length).toBe(3));
    fireEvent.click(screen.getByRole('button', { name: L.add }));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.map((x) => x.body)).toEqual([{ text: 'Edited.' }, { state: 'deleted' }, { text: 'x' }]);
    g.open();
  });

  describe('learned rules', () => {
    const sw = (text: string) => within(row(text)).getByRole('switch', { name: L.ruleSwitch });
    it('rules list first, each state shows its chip, switch state and warning', async () => {
      await show(learning({ dealbreakers: [
        rule({ id: 10, text: 'Rule rejecting.' }),
        rule({ id: 11, text: 'Rule waiting.', state: 'waiting', on: false, support: 1 }),
        rule({ id: 12, text: 'Rule paused.', state: 'paused', moveBacks: 2 }),
        rule({ id: 13, text: 'Rule ignored.', state: 'off', on: false, block: 'conflict', conflictWith: 'note', blockWhy: 'no remote' }),
        rule({ id: 14, text: 'Rule newer.', state: 'off', on: false, block: 'newer', blockWhy: 'remote is fine' }),
        rule({ id: 15, text: 'Rule off.', state: 'off', on: false }),
        rule({ id: 16, text: 'Rule despite.', block: 'conflict', conflictWith: 'note', blockWhy: 'no remote' }),
        rule({ id: 17, text: 'Rule despite newer.', block: 'newer', blockWhy: 'remote is fine' }),
        rule({ id: 18, text: 'Rule unverified.', state: 'off', on: false, block: 'conflict', conflictWith: null, blockWhy: 'The learn run says it conflicts' }),
      ] }));
      const lis = [...document.querySelectorAll('ul[aria-labelledby="rules-title"] > li, ul[aria-labelledby="learned-title"] > li')];
      expect(lis[0].id).toBe('rule-10');
      expect(lis[0].className).toMatch(/\bfocus:ring-2\b/); // a focus cue that needs no flash, so reduced motion keeps it
      expect(lis.at(-2)?.textContent).toContain(PREFS[0].text); // prefs follow the rules, each in its own list
      const r = (t: string) => within(row(t));
      expect(r('Rule rejecting.').getByText(L.chip.rejecting)).toBeTruthy();
      expect(sw('Rule rejecting.').getAttribute('aria-checked')).toBe('true');
      expect(sw('Rule rejecting.').getAttribute('title')).toBe(L.ruleTitle.on);
      expect(r('Rule waiting.').getByText(L.chip.waiting(1, 2))).toBeTruthy();
      expect(sw('Rule waiting.').getAttribute('aria-disabled')).toBe('true');
      expect(sw('Rule waiting.').getAttribute('title')).toBe(L.ruleTitle.waiting(1, 2));
      expect(r('Rule paused.').getByText(L.chip.paused(2))).toBeTruthy();
      expect(r('Rule paused.').getByText(L.warn.paused(2))).toBeTruthy();
      expect(sw('Rule paused.').getAttribute('aria-disabled')).toBe('true');
      expect(sw('Rule paused.').getAttribute('title')).toBe(L.ruleTitle.paused);
      expect(r('Rule ignored.').getByText(L.chip.ignored('note'))).toBeTruthy();
      expect(r('Rule ignored.').getByText(L.warn.ignored('note', 'no remote'))).toBeTruthy();
      expect(sw('Rule ignored.').getAttribute('aria-checked')).toBe('false');
      expect(sw('Rule ignored.').getAttribute('title')).toBe(L.ruleTitle.off);
      expect(r('Rule newer.').getByText(L.chip.newer)).toBeTruthy();
      expect(r('Rule newer.').getByText(L.warn.newer('remote is fine'))).toBeTruthy();
      expect(r('Rule off.').getByText(L.chip.offByYou)).toBeTruthy();
      expect(r('Rule despite.').getByText(L.warn.onDespiteConflict('note'))).toBeTruthy();
      expect(r('Rule despite newer.').getByText(L.warn.onDespiteNewer)).toBeTruthy();
      expect(r('Rule unverified.').getByText(L.warn.ignoredUnverified('The learn run says it conflicts'))).toBeTruthy();
      expect(r('Rule unverified.').queryByText(L.warn.ignored('note', 'The learn run says it conflicts'))).toBeNull();
    });

    it('each rule\'s switch and delete button are described by that rule\'s own text (sanitize r6 C)', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' }), rule({ id: 11, text: 'Waiting rule.', state: 'waiting', on: false, support: 1 })] }));
      for (const t of ['On rule.', 'Waiting rule.']) {
        expect(within(row(t)).getByRole('switch', { description: t })).toBeTruthy();
        expect(within(row(t)).getByRole('button', { name: L.deleteRule, description: t })).toBeTruthy();
      }
    });

    it('each preference\'s delete button is described by that preference\'s own text (sanitize r7 B)', async () => {
      await show(learning());
      for (const t of [PREFS[0].text, PREFS[1].text]) expect(within(row(t)).getByRole('button', { name: L.deletePref, description: t })).toBeTruthy();
    });

    it('a failed rule switch is described by the rule text and its error, the delete button by the text alone', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' })] }), { 'PATCH learning/prefs/:id': () => fail(500, 'boom') });
      press(sw('On rule.'));
      await screen.findByRole('alert');
      expect(within(row('On rule.')).getByRole('switch', { description: `On rule. ${L.ruleSwitchLost('On rule.')}` })).toBeTruthy();
      expect(within(row('On rule.')).getByRole('button', { name: L.deleteRule, description: 'On rule.' })).toBeTruthy();
    });

    it('flipping a rule switch sends PATCH { on: false }; a disabled switch sends nothing', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' }), rule({ id: 11, text: 'Waiting rule.', state: 'waiting', on: false, support: 1 })] }));
      press(sw('Waiting rule.'));
      await new Promise((r) => setTimeout(r, 30));
      expect(sent).toEqual([]);
      press(sw('On rule.'));
      await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: 'learning/prefs/10', body: { on: false } }]));
    });

    it('a failed rule switch says nothing was changed, by toast once the section is gone', async () => {
      const g = gate(() => fail(500, 'boom'));
      serve(learning({ dealbreakers: [rule({ text: 'On rule.' })] }), { 'PATCH learning/prefs/:id': g.fn });
      const { unmount } = renderWithClient(<Learning />);
      await screen.findByText(L.signalsTitle);
      press(sw('On rule.'));
      await waitFor(() => expect(sent.length).toBe(1));
      unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(L.ruleSwitchLost('On rule.'), { id: 'pref-10' }));
    });

    it('a failed rule switch shows its error inline while the section is there', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' })] }), { 'PATCH learning/prefs/:id': () => fail(500, 'boom') });
      press(sw('On rule.'));
      expect((await screen.findByRole('alert')).textContent).toBe(L.ruleSwitchLost('On rule.'));
      expect(sw('On rule.').getAttribute('aria-checked')).toBe('true');
    });

    it('Delete on a rule: one press sends nothing; a second press within 5 s sends one PATCH { state: deleted }', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' })] }));
      const b = within(row('On rule.')).getByRole('button', { name: L.deleteRule });
      press(b);
      await new Promise((r) => setTimeout(r, 30));
      expect(sent).toEqual([]);
      press(b);
      await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: 'learning/prefs/10', body: { state: 'deleted' } }]));
    });

    it('a second Delete confirmed while the first is on its way sends nothing more', async () => {
      const g = gate(() => undefined);
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' })] }), { 'PATCH learning/prefs/:id': g.fn });
      del(row('On rule.'));
      await waitFor(() => expect(sent.length).toBe(1));
      del(row('On rule.'));
      await new Promise((r) => setTimeout(r, 30));
      expect(sent.length).toBe(1);
      g.open();
    });

    it('the source list opens under the row, outside the first line', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' })] }));
      const li = row('On rule.');
      press(within(li).getByRole('button', { name: L.fromComments(3) }));
      const list = screen.getByText(L.sourceRated('Engineer', 'Globex', 2)).closest('ul') as HTMLElement;
      const first = li.firstElementChild as HTMLElement;
      expect(first.contains(within(li).getByRole('switch'))).toBe(true);
      expect(first.contains(list)).toBe(false);
      expect(list.parentElement).toBe(li);
    });

    it('the first line is two columns: the text column holds chip and expander, the actions are the only flex-none', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' })] }));
      const first = row('On rule.').firstElementChild as HTMLElement;
      expect(first.children).toHaveLength(2);
      const [left, right] = [...first.children] as HTMLElement[];
      expect(left.className).toContain('min-w-0');
      expect(left.className).toContain('flex-1');
      expect(left.contains(screen.getByText(L.chip.rejecting))).toBe(true);
      expect(left.contains(screen.getByRole('button', { name: L.fromComments(3) }))).toBe(true);
      expect(right.className).toContain('flex-none');
      expect(right.contains(within(row('On rule.')).getByRole('switch'))).toBe(true);
      expect(left.className).not.toContain('flex-none');
      expect(left.querySelectorAll('.flex-none')).toHaveLength(0);
    });

    it('the paused warning is red, the others amber', async () => {
      await show(learning({ dealbreakers: [
        rule({ id: 12, text: 'Rule paused.', state: 'paused', moveBacks: 2 }),
        rule({ id: 13, text: 'Rule ignored.', state: 'off', on: false, block: 'conflict', conflictWith: 'note', blockWhy: 'no remote' }),
      ] }));
      expect(within(row('Rule paused.')).getByText(L.warn.paused(2)).className).toContain('text-lo');
      expect(within(row('Rule ignored.')).getByText(L.warn.ignored('note', 'no remote')).className).toContain('text-mid');
    });

    it('a failed rule delete shows its error inline and keeps the row', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.' }), rule({ id: 11, text: 'Other rule.' })] }), { 'PATCH learning/prefs/:id': () => fail(500, 'boom') });
      del(row('On rule.'));
      expect((await screen.findByRole('alert')).textContent).toBe(L.deleteLost('On rule.'));
      expect(within(row('Other rule.')).queryByRole('alert')).toBeNull();
    });

    it('the setting error is linked to the input while invalid and when the save failed', async () => {
      await show(learning(), { 'PATCH profile': () => fail(500, 'boom') });
      const box = screen.getByLabelText(L.ruleMinLabel);
      expect(box.getAttribute('aria-describedby')?.split(' ')).toHaveLength(1);
      fireEvent.change(box, { target: { value: '0' } });
      fireEvent.blur(box);
      expect(screen.getByRole('spinbutton', { name: L.ruleMinLabel, description: new RegExp(L.ruleMinInvalid) })).toBe(box);
      fireEvent.change(box, { target: { value: '4' } });
      saveTyped();
      await screen.findByText(L.ruleMinLost);
      expect(screen.getByRole('spinbutton', { name: L.ruleMinLabel, description: new RegExp(L.ruleMinLost.slice(0, 20)) })).toBe(box);
    });

    it('Delete on a preference: one press sends nothing; a second press within 5 s sends one PATCH { state: deleted }', async () => {
      await show(learning());
      const b = within(row(PREFS[1].text)).getByRole('button', { name: L.deletePref });
      press(b);
      await new Promise((r) => setTimeout(r, 30));
      expect(sent).toEqual([]);
      press(b);
      await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: 'learning/prefs/2', body: { state: 'deleted' } }]));
    });

    it('From 2 comments opens the source comments: Role @ Co - "no ruby experience"', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.', support: 2 })] }));
      const btn = within(row('On rule.')).getByRole('button', { name: L.fromComments(2) });
      expect(btn.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText(L.source('Backend Dev', 'Acme', 'no ruby experience'))).toBeNull();
      press(btn);
      expect(btn.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByText(L.source('Backend Dev', 'Acme', 'no ruby experience'))).toBeTruthy();
      expect(screen.getByText(L.sourceRated('Engineer', 'Globex', 2))).toBeTruthy();
      press(btn);
      expect(screen.queryByText(L.sourceRated('Engineer', 'Globex', 2))).toBeNull();
    });

    it('the setting waits for Save; 0 and 11 show the error and send nothing', async () => {
      await show(learning());
      const box = screen.getByLabelText(L.ruleMinLabel) as HTMLInputElement;
      expect(box.value).toBe('2');
      expect(box.min).toBe('1');
      expect(box.max).toBe('10');
      expect(screen.getByText(L.ruleMinHelp)).toBeTruthy();
      for (const v of ['0', '11', '', '2.5']) {
        fireEvent.change(box, { target: { value: v } });
        fireEvent.blur(box);
        expect(screen.getByText(L.ruleMinInvalid)).toBeTruthy();
      }
      await new Promise((r) => setTimeout(r, 30));
      expect(sent).toEqual([]);
      fireEvent.change(box, { target: { value: '3' } });
      fireEvent.blur(box);
      expect(sent).toEqual([]); // leaving the field sends nothing
      saveTyped();
      await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: 'profile', body: { learnRuleMin: 3 } }]));
      expect(screen.queryByText(L.ruleMinInvalid)).toBeNull();
    });

    it('the setting unchanged sends nothing; Enter saves', async () => {
      await show(learning());
      const box = screen.getByLabelText(L.ruleMinLabel);
      fireEvent.change(box, { target: { value: '4' } });
      fireEvent.change(box, { target: { value: '2' } }); // back to what is saved: nothing to save
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      fireEvent.change(box, { target: { value: '4' } });
      fireEvent.submit(box.closest('form')!); // Enter
      await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: 'profile', body: { learnRuleMin: 4 } }]));
    });

    it('a lost save of the setting says so, by toast once the section is gone', async () => {
      const g = gate(() => fail(500, 'boom'));
      serve(learning(), { 'PATCH profile': g.fn });
      const { unmount } = renderWithClient(<Learning />);
      await screen.findByText(L.signalsTitle);
      const box = screen.getByLabelText(L.ruleMinLabel);
      fireEvent.change(box, { target: { value: '4' } });
      saveTyped();
      await waitFor(() => expect(sent.length).toBe(1));
      unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(L.ruleMinLost, { id: 'rule-min-save' }));
    });

    it('setting raised: refetched data shows rules waiting', async () => {
      await show(learning({ dealbreakers: [rule({ text: 'On rule.', support: 2 })] }), {
        'PATCH profile': () => { data = { ...data, ruleMin: 3, dealbreakers: [rule({ text: 'On rule.', support: 2, state: 'waiting', on: false })] }; },
      });
      expect(within(row('On rule.')).getByText(L.chip.rejecting)).toBeTruthy();
      const box = screen.getByLabelText(L.ruleMinLabel);
      fireEvent.change(box, { target: { value: '3' } });
      saveTyped();
      expect(await within(row('On rule.')).findByText(L.chip.waiting(2, 3))).toBeTruthy();
      expect((screen.getByLabelText(L.ruleMinLabel) as HTMLInputElement).value).toBe('3');
    });

    it('no rules and no comments: Nothing learned yet; comments but no rules: No learned dealbreaker has enough comments yet', async () => {
      await show(learning());
      expect(screen.getByText(L.nothingYet)).toBeTruthy();
      expect(screen.queryByText(L.noRulesYet)).toBeNull();
      cleanup();
      await show(learning({ comments: 3 }));
      expect(screen.getByText(L.noRulesYet)).toBeTruthy();
      expect(screen.queryByText(L.nothingYet)).toBeNull();
      cleanup();
      await show(learning({ comments: 3, dealbreakers: [rule()] }));
      expect(screen.queryByText(L.noRulesYet)).toBeNull();
      expect(screen.queryByText(L.nothingYet)).toBeNull();
    });
  });

  it('Edit is a pencil button named Edit preference', async () => {
    await show(learning());
    const b = within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel });
    expect(b.querySelector('svg')).toBeTruthy();
    expect(b.textContent).toBe('');
  });

  it('5 comment jobs and 0 ratings show the learned view', async () => {
    await show(learning({ lessons: 5, rated: 0, signals: { rated: 0, movedBack: 0, applied: 0, pass: 0, ok: 0, weight: 5 } }));
    expect(screen.getByText(L.jobsRated)).toBeTruthy();
    expect(screen.queryByText(L.zeroTitle)).toBeNull();
    expect(screen.getByText(L.sinceLearning(0))).toBeTruthy(); // never negative
    expect(screen.getByText(/Weighted, that is/)).toBeTruthy(); // the lessons count gates it, not the ratings
    expect(screen.queryByText(/These count once/)).toBeNull();
  });

  it('4 lessons show the not-enough view, counted in lessons whatever the rated count', async () => {
    await show(learning({ lessons: 4, rated: 0, ratedNames: [], signals: { rated: 0, movedBack: 0, applied: 0, pass: 0, ok: 0, weight: 4 } }));
    expect(screen.queryByText(L.jobsRated)).toBeNull();
    expect(screen.getByText(L.ratingsOf5(4))).toBeTruthy();
    expect(screen.getByText(L.few(4))).toBeTruthy();
    expect(screen.getByText(/These count once/)).toBeTruthy();
  });

  it('above the gate the stat counts lessons: 7 lessons, 2 ratings', async () => {
    await show(learning({ lessons: 7, rated: 2 }));
    const stat = screen.getByText(L.jobsRated).parentElement as HTMLElement;
    expect(within(stat).getByText('7')).toBeTruthy();
    expect(within(stat).getByText(L.sinceLearning(2))).toBeTruthy();
  });

  describe('focus never drops to the page', () => {
    it('Edit focuses the field; Save returns focus to the row Edit', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': (b) => { data = { ...data, prefs: data.prefs.map((p) => (p.id === 1 ? { ...p, text: (b as { text: string }).text, origin: 'user' } : p)) }; } });
      press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      const input = screen.getByRole('textbox', { name: L.editLabel });
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: 'Pay first.' } });
      fireEvent.submit(input.closest('form') as HTMLFormElement); // Enter in the field submits the form
      await waitFor(() => expect(document.activeElement).toBe(within(row('Pay first.')).getByRole('button', { name: L.editLabel })));
      expect(sent).toEqual([{ method: 'PATCH', path: 'learning/prefs/1', body: { text: 'Pay first.' } }]);
    });

    it('Cancel and Escape return focus to the row Edit and send nothing', async () => {
      await show(learning());
      press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      press(screen.getByRole('button', { name: L.cancel }));
      expect(document.activeElement).toBe(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      fireEvent.keyDown(screen.getByRole('textbox', { name: L.editLabel }), { key: 'Escape' });
      expect(screen.queryByRole('textbox', { name: L.editLabel })).toBeNull();
      expect(document.activeElement).toBe(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      expect(sent).toEqual([]);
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
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('list', { name: LIKES })));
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

  it('new data never takes focus the user moved away themselves: the control that had it is still there', async () => {
    serve(learning());
    renderWithClient(<section><h2 tabIndex={-1}>How the scorer learns from you</h2><Learning /></section>);
    await screen.findByText(L.signalsTitle);
    screen.getByRole('button', { name: L.learnNow }).focus();
    (document.activeElement as HTMLElement).blur(); // a click on the page, say
    data = { ...data, prefs: PREFS.slice(1) };
    refetch();
    await waitFor(() => expect(screen.queryByText(PREFS[0].text)).toBeNull());
    expect(document.activeElement).toBe(document.body);
  });

  it('a control the user left (focus moved off it) that new data then removes does not pull focus back', async () => {
    serve(learning());
    renderWithClient(<section><h2 tabIndex={-1}>How the scorer learns from you</h2><Learning /></section>);
    await screen.findByText(L.signalsTitle);
    within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }).focus();
    (document.activeElement as HTMLElement).blur(); // a click on blank page space
    await new Promise((r) => setTimeout(r, 0));
    data = { ...data, prefs: PREFS.slice(1) };
    refetch();
    await waitFor(() => expect(screen.queryByText(PREFS[0].text)).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(document.body);
  });

  it('data landing in the same moment the user moved focus off a control that stays does not pull focus back', async () => {
    serve(learning());
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><section><h2 tabIndex={-1}>How the scorer learns from you</h2><Learning /></section></QueryClientProvider>);
    await screen.findByText(L.signalsTitle);
    const sw = screen.getByRole('switch', { name: L.use });
    sw.focus();
    // The data's render is queued (TanStack batches on a timer) just before the blur, so it runs before the blur's own tick.
    await act(async () => { qc.setQueryData(['learning'], { ...data, prefs: PREFS.slice(1) }); sw.blur(); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText(PREFS[0].text)).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  describe('failures show inline (design section 9)', () => {
    it('a learn that fails for another reason says so in plain words, not the raw error', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => fail(500, 'Internal server error') });
      fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
      expect((await screen.findByRole('alert')).textContent).toBe(L.learnError);
    });

    it('a refused edit gives the reason without the field name', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': () => fail(400, `text: ${L.textLength}`) });
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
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

    it('Try again on a failed load stays, focused, while the reload runs, and sends one reload however often it is pressed', async () => {
      let gets = 0;
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      server.use(http.get('*/api/learning', async () => (++gets <= 1 ? fail(500, 'boom') : (await held, HttpResponse.json(learning())))));
      renderWithClient(<Learning />);
      await screen.findByRole('alert');
      const again = screen.getByRole('button', { name: L.tryAgain });
      press(again);
      await waitFor(() => expect(again.getAttribute('aria-disabled')).toBe('true'));
      expect(document.activeElement).toBe(again);
      press(again);
      press(again);
      release();
      expect(await screen.findByText(L.signalsTitle)).toBeTruthy();
      expect(gets).toBe(2);
    });

    it('Try again whose reload fails again keeps the button and its focus', async () => {
      let gets = 0;
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      server.use(http.get('*/api/learning', async () => { if (++gets > 1) await held; return fail(500, 'boom'); }));
      renderWithClient(<Learning />);
      await screen.findByRole('alert');
      const again = screen.getByRole('button', { name: L.tryAgain });
      press(again);
      await waitFor(() => expect(gets).toBe(2)); // the reload is out, held
      await waitFor(() => expect(again.getAttribute('aria-disabled')).toBe('true'));
      expect(document.activeElement).toBe(again);
      release();
      await waitFor(() => expect(again.getAttribute('aria-disabled')).not.toBe('true'));
      expect(again.isConnected).toBe(true);
      expect(document.activeElement).toBe(again);
    });

    it('an add that lands after you moved focus elsewhere leaves it there, not on Add a preference', async () => {
      const g = gate(() => undefined);
      await show(learning(), { 'POST learning/prefs': g.fn });
      press(screen.getByRole('button', { name: L.addPref }));
      fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: 'Small teams' } });
      press(screen.getByRole('button', { name: L.add }));
      const sw = screen.getByRole('switch', { name: L.use });
      sw.focus();
      g.open();
      await waitFor(() => expect(screen.queryByRole('textbox', { name: L.addPref })).toBeNull());
      expect(document.activeElement).toBe(sw);
    });

    it('a refused learn hands nothing off: later data never pulls focus to the preferences', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => fail(409, 'Claude is paused: usage limit.') });
      press(screen.getByRole('button', { name: L.learnNow }));
      await screen.findByRole('alert');
      act(() => (document.activeElement as HTMLElement).blur());
      data = { ...data, rated: 26, lessons: 26 };
      refetch();
      await screen.findByText('26');
      expect(document.activeElement).not.toBe(screen.getByRole('list', { name: LIKES }));
    });

    it('a learn refused shows its reason', async () => {
      await show(learning({ run: null }), { 'POST learning/run': () => fail(409, 'Claude is paused: usage limit.') });
      fireEvent.click(screen.getByRole('button', { name: L.learnNow }));
      expect((await screen.findByRole('alert')).textContent).toBe('Claude is paused: usage limit.');
    });

    it.each([[400, `text: ${L.textLength}`, `${L.saveError} ${L.textLength}`, 'true'], [500, 'boom', L.saveError, null]])('F9: the edit box is described by its save error while it shows; invalid only when the text was refused (%s)', async (status, msg, shown, invalid) => {
      await show(learning(), { 'PATCH learning/prefs/:id': () => fail(status, msg) });
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      const box = screen.getByRole('textbox', { name: L.editLabel });
      expect(box.hasAttribute('aria-describedby')).toBe(false);
      fireEvent.change(box, { target: { value: 'Mine now.' } });
      fireEvent.click(screen.getByRole('button', { name: L.save }));
      await screen.findByRole('alert');
      expect(screen.getByRole('textbox', { name: L.editLabel, description: shown })).toBe(box);
      expect(box.getAttribute('aria-invalid')).toBe(invalid);
    });

    it.each([[400, `text: ${L.textLength}`, `${L.saveError} ${L.textLength}`, 'true'], [500, 'boom', L.saveError, null]])('F9: the add box is described by its save error while it shows; invalid only when the text was refused (%s)', async (status, msg, shown, invalid) => {
      await show(learning(), { 'POST learning/prefs': () => fail(status, msg) });
      fireEvent.click(screen.getByRole('button', { name: L.addPref }));
      const box = screen.getByRole('textbox', { name: L.addPref });
      fireEvent.change(box, { target: { value: 'Prefer remote.' } });
      fireEvent.click(screen.getByRole('button', { name: L.add }));
      await screen.findByRole('alert');
      expect(screen.getByRole('textbox', { name: L.addPref, description: shown })).toBe(box);
      expect(box.getAttribute('aria-invalid')).toBe(invalid);
    });

    it('F9: the switch is described by its save error while it shows', async () => {
      await show(learning(), { 'PATCH profile': () => fail(500, 'boom') });
      const sw = screen.getByRole('switch', { name: L.use });
      expect(screen.getByRole('switch', { name: L.use, description: L.useOn })).toBe(sw); // the hint alone
      fireEvent.click(sw);
      await screen.findByRole('alert');
      expect(screen.getByRole('switch', { name: L.use, description: `${L.useOn} Couldn't save. Your change was undone.` })).toBe(sw);
    });

    it('a failed edit keeps the typed text and says so; the other rows are untouched', async () => {
      await show(learning(), { 'PATCH learning/prefs/:id': () => fail(500, 'boom') });
      fireEvent.click(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
      fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: 'Mine now.' } });
      fireEvent.click(screen.getByRole('button', { name: L.save }));
      expect((await screen.findByRole('alert')).textContent).toBe(L.saveError);
      expect((screen.getByRole('textbox', { name: L.editLabel }) as HTMLInputElement).value).toBe('Mine now.');
      expect(row(PREFS[1].text)).toBeTruthy();
    });

    it('a refused add keeps the text and gives the reason', async () => {
      await show(learning(), { 'POST learning/prefs': () => fail(409, L.full) });
      fireEvent.click(screen.getByRole('button', { name: L.addPref }));
      fireEvent.change(screen.getByPlaceholderText(L.addPlaceholder), { target: { value: 'One more.' } });
      fireEvent.click(screen.getByRole('button', { name: L.add }));
      expect((await screen.findByRole('alert')).textContent).toBe(`${L.saveError} ${L.full}`);
      expect((screen.getByPlaceholderText(L.addPlaceholder) as HTMLInputElement).value).toBe('One more.');
    });

    it('a failed delete leaves the row as it was', async () => {
      const g = gate(() => fail(500, 'boom'));
      await show(learning(), { 'PATCH learning/prefs/:id': g.fn });
      del(row(PREFS[1].text));
      await waitFor(() => expect(sent.length).toBe(1));
      expect(screen.getAllByText(PREFS[1].text)).toHaveLength(1);
      g.open();
      expect((await screen.findByRole('alert')).textContent).toBe(L.deleteError);
      expect(within(row(PREFS[1].text)).getByRole('button', { name: L.editLabel })).toBeTruthy();
      data = { ...data, prefs: [PREFS[0]] }; // a learn run replaced it: you did not delete it
      refetch();
      await waitFor(() => expect(screen.queryByText(PREFS[1].text)).toBeNull());
    });

    it('a failed switch save reverts and says so', async () => {
      await show(learning(), { 'PATCH profile': () => fail(500, 'boom') });
      const sw = screen.getByRole('switch', { name: L.use });
      fireEvent.click(sw);
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save. Your change was undone.");
      expect(sw.getAttribute('aria-checked')).toBe('true');
      expect(screen.getByText(L.useOn)).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('a switch save that fails after you left tells by toast', async () => {
      const g = gate(() => fail(500, 'boom'));
      serve(learning(), { 'PATCH profile': g.fn });
      const { unmount } = renderWithClient(<Learning />);
      fireEvent.click(await screen.findByRole('switch', { name: L.use }));
      await waitFor(() => expect(sent.length).toBe(1));
      unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(L.switchLost, { id: 'use-learned-save' }));
    });

    // Every other write here shows its error inline too, so one that fails once the section is gone toasts instead.
    const HOSTILE = '-a $b | [c] *d\ne';
    it.each([
      ['Learn now', 'POST learning/run', async () => { press(await screen.findByRole('button', { name: L.learnNow })); }, L.learnLost, 'learn-run'],
      ['Add', 'POST learning/prefs', async () => {
        press(await screen.findByRole('button', { name: L.addPref }));
        fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: HOSTILE } });
        press(screen.getByRole('button', { name: L.add }));
      }, L.addLost(HOSTILE.replace('\n', '')), `learning-add-${HOSTILE.replace('\n', '')}`], // a one-line field drops the newline
      ['an edit', 'PATCH learning/prefs/:id', async () => {
        press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel }));
        fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: HOSTILE } });
        press(screen.getByRole('button', { name: L.save }));
      }, L.saveLost(PREFS[0].text), 'pref-1'],
      ['a delete', 'PATCH learning/prefs/:id', async () => { del(row(PREFS[0].text)); }, L.deleteLost(PREFS[0].text), 'pref-1'],
    ] as const)('%s that fails after you left tells by toast, once, under its own id', async (_n, key, act_, text, id) => {
      const g = gate(() => fail(500, 'boom'));
      serve(learning({ run: null }), { [key]: g.fn });
      const { unmount } = renderWithClient(<Learning />);
      await screen.findByText(L.signalsTitle);
      await act_();
      await waitFor(() => expect(sent.length).toBe(1));
      unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    it('adds are not one save: an add held when you left still toasts after a different one is added', async () => {
      let n = 0;
      const g = gate(() => fail(500, 'boom'));
      serve(learning(), { 'POST learning/prefs': () => (++n === 1 ? g.fn() : undefined) });
      const add = async (text: string) => {
        press(await screen.findByRole('button', { name: L.addPref }));
        fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: text } });
        press(screen.getByRole('button', { name: L.add }));
      };
      const first = renderWithClient(<Learning />);
      await add('X wants slow');
      await waitFor(() => expect(sent.length).toBe(1));
      first.unmount();
      const second = renderWithClient(<Learning />);
      await add('Y is fine');
      await waitFor(() => expect(sent.length).toBe(2));
      second.unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(L.addLost('X wants slow'), { id: 'learning-add-X wants slow' }));
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    // Escape closes the form while its write is out: the inline error has nowhere to show, so a failure toasts though Profile is open.
    it.each([
      ['an add', 'POST learning/prefs', () => { press(screen.getByRole('button', { name: L.addPref })); fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: 'Small teams' } }); press(screen.getByRole('button', { name: L.add })); },
        () => screen.getByRole('textbox', { name: L.addPref }), L.addLost('Small teams'), 'learning-add-Small teams'],
      ['an edit', 'PATCH learning/prefs/:id', () => { press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel })); fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: 'Pay first' } }); press(screen.getByRole('button', { name: L.save })); },
        () => screen.getByRole('textbox', { name: L.editLabel }), L.saveLost(PREFS[0].text), 'pref-1'],
    ] as const)('%s closed with Escape while it is out, then failing, toasts', async (_n, key, act_, field, text, id) => {
      const g = gate(() => fail(500, 'boom'));
      await show(learning(), { [key]: g.fn });
      act_();
      await waitFor(() => expect(sent.length).toBe(1));
      fireEvent.keyDown(field(), { key: 'Escape' });
      expect(screen.queryByRole('textbox')).toBeNull();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
      ['an add', 'POST learning/prefs', () => { press(screen.getByRole('button', { name: L.addPref })); fireEvent.change(screen.getByRole('textbox', { name: L.addPref }), { target: { value: 'Small teams' } }); press(screen.getByRole('button', { name: L.add })); }],
      ['an edit', 'PATCH learning/prefs/:id', () => { press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel })); fireEvent.change(screen.getByRole('textbox', { name: L.editLabel }), { target: { value: 'Pay first' } }); press(screen.getByRole('button', { name: L.save })); }],
    ] as const)('%s failing with its form still open shows only the inline error', async (_n, key, act_) => {
      const g = gate(() => fail(500, 'boom'));
      await show(learning(), { [key]: g.fn });
      act_();
      await waitFor(() => expect(sent.length).toBe(1));
      g.open();
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });

    // A form closed with Escape while its write is out, then opened again: the write belongs to the closed form, not to the open one.
    const reopen = {
      add: { key: 'POST learning/prefs', open: () => press(screen.getByRole('button', { name: L.addPref })), field: () => screen.getByRole('textbox', { name: L.addPref }),
        submit: () => press(screen.getByRole('button', { name: L.add })), text: 'Small teams', lost: L.addLost('Small teams'), id: 'learning-add-Small teams' },
      edit: { key: 'PATCH learning/prefs/:id', open: () => press(within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel })), field: () => screen.getByRole('textbox', { name: L.editLabel }),
        submit: () => press(screen.getByRole('button', { name: L.save })), text: 'Pay first', lost: L.saveLost(PREFS[0].text), id: 'pref-1' },
    };
    const heldThenReopened = async (f: (typeof reopen)['add'], answer: () => Response | void) => {
      const g = gate(answer);
      await show(learning(), { [f.key]: g.fn });
      f.open();
      fireEvent.change(f.field(), { target: { value: f.text } });
      f.submit();
      await waitFor(() => expect(sent.length).toBe(1));
      fireEvent.keyDown(f.field(), { key: 'Escape' });
      f.open();
      fireEvent.change(f.field(), { target: { value: 'Typed after reopening' } });
      return g;
    };
    it.each(['add', 'edit'] as const)('%s: Escape, reopen, then the write fails: a toast, and the open form shows no error of the old one', async (k) => {
      const g = await heldThenReopened(reopen[k], () => fail(500, 'boom'));
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reopen[k].lost, { id: reopen[k].id }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect((reopen[k].field() as HTMLInputElement).value).toBe('Typed after reopening');
    });
    it.each(['add', 'edit'] as const)('%s: Escape, reopen, then the write succeeds: the reopened form stays, with what was typed', async (k) => {
      const g = await heldThenReopened(reopen[k], () => undefined);
      g.open();
      await new Promise((r) => setTimeout(r, 100));
      expect((reopen[k].field() as HTMLInputElement).value).toBe('Typed after reopening');
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('Edit is ignored while that row\'s delete is out, so a failed delete still shows its error', async () => {
      const g = gate(() => fail(500, 'boom'));
      await show(learning(), { 'PATCH learning/prefs/:id': g.fn });
      del(row(PREFS[0].text));
      await waitFor(() => expect(sent.length).toBe(1));
      const edit = within(row(PREFS[0].text)).getByRole('button', { name: L.editLabel });
      expect(edit.getAttribute('aria-disabled')).toBe('true');
      press(edit);
      expect(screen.queryByRole('textbox', { name: L.editLabel })).toBeNull();
      g.open();
      expect((await screen.findByRole('alert')).textContent).toBe(L.deleteError);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('two rows failing at once after you left both toast, each under its own id', async () => {
      const g = gate(() => fail(500, 'boom'));
      serve(learning(), { 'PATCH learning/prefs/:id': g.fn });
      const { unmount } = renderWithClient(<Learning />);
      await screen.findByText(L.signalsTitle);
      del(row(PREFS[0].text));
      del(row(PREFS[1].text));
      await waitFor(() => expect(sent.length).toBe(2));
      unmount();
      g.open();
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
      expect(vi.mocked(toast.error).mock.calls).toEqual(expect.arrayContaining([[L.deleteLost(PREFS[0].text), { id: 'pref-1' }], [L.deleteLost(PREFS[1].text), { id: 'pref-2' }]]));
    });
  });
});
