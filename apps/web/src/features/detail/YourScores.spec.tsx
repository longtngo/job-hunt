import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, DEFAULT_WEIGHTS, effectiveScore, type BreakdownKey, type JobDetail, type ScoreOutput, type YourScores } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, renderWithClient, testQueryClient } from '../../test/fixtures';
import { jobInSentence } from '../../lib/format';
import { DetailSheet } from './DetailSheet';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const AI: ScoreOutput = { score: 5, rationale: 'Fits well.', strengths: ['TS'], gaps: ['Go'], dealbreakersHit: [], breakdown: { skills: 7, level: 6, location: 10, pay: 3, culture: 6 } };

// A small server: GET serves the job, PUT applies the patch (null clears) and recomputes the score as the API does.
let job: JobDetail;
const puts: unknown[] = [];
const runs: unknown[] = [];
type Reply = { status?: number; gate?: Promise<void> };
let replies: Reply[] = [];
// Every fixture this file puts on screen is collected here: `serve` is the one place a JobDetail is handed to MSW, and both
// `open` and the direct `serve(...)` calls go through it, so nothing rendered is uncollected. The arm at the end reads them all.
const built: JobDetail[] = [];
const serve = (d: JobDetail) => {
  built.push(d);
  job = d;
  server.use(
    http.get('*/api/jobs/:id', () => HttpResponse.json(job)),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.post('*/api/jobs/:id/run', async ({ request }) => { runs.push(await request.json()); return HttpResponse.json({}); }),
    http.put('*/api/jobs/:id/scores', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      puts.push(body);
      const r = replies.shift() ?? {};
      await r.gate;
      if (r.status && r.status >= 400) return HttpResponse.json({ message: 'boom' }, { status: r.status });
      const mine: YourScores = { ...job.yourScores };
      const notes: NonNullable<JobDetail['yourNotes']> = { ...job.yourNotes };
      for (const [k, v] of Object.entries(body)) {
        if (k === 'source') continue;
        // A note body: one entry per criterion, folded as `foldNotes` folds them - null or blank leaves no entry, and the ratings are untouched.
        if (k === 'note') { for (const [c, text] of Object.entries(v as Record<string, string | null>)) { if (text == null || text.trim() === '') delete notes[c as BreakdownKey]; else notes[c as BreakdownKey] = text; } continue; }
        const n = v as number | null;
        if (n == null) delete mine[k as keyof YourScores]; else mine[k as keyof YourScores] = n;
      }
      const e = effectiveScore(job.scoreDetail, mine, job.scoreWeights ?? DEFAULT_WEIGHTS); // the API recomputes with the job's weights
      job = { ...job, yourScores: mine, yourNotes: notes, score: e.score, scoreYours: e.yours, ratedByYou: e.rated };
      return HttpResponse.json(job);
    }),
  );
};
const onClose = vi.fn();
const hold = () => { let open!: () => void; const gate = new Promise<void>((r) => { open = r; }); return { gate, open }; };
const open = async (d: JobDetail) => {
  serve(d);
  renderWithClient(<DetailSheet id={d.id} onClose={onClose} />);
  await screen.findByRole('button', { name: 'Close' });
};
const rows = () => within(screen.getByRole('list', { name: 'Fit breakdown' })).getAllByRole('listitem');
const row = (label: string) => rows().find((r) => r.firstElementChild?.textContent === label) as HTMLElement;
/** The row's bar: the control that sets the rating, an accessible slider named for the criterion, both scores and what a drag does. */
const slider = (label: string) => within(row(label)).getByRole('slider') as HTMLInputElement;
const overall = () => screen.getByTestId('overall');
/** The status lines but the Undo line, which is always there (empty until Back). */
const saving = () => screen.queryAllByRole('status').filter((e) => e.dataset.testid !== 'undo-line');
// The tile's literal is the score the server would have stored for these ratings: AI's 7, 6, 10 and yours pay 2, culture 8 = 33 / 5 = 6.6.
const partly = () => detail(1, { score: 6.6, ratedByYou: 2, yourScores: { pay: 2, culture: 8 }, scoreDetail: AI });

// The six fixtures whose stored score the formula change moved, named so the arm at the end of the file renders these very
// objects and not copies of them. Each `score` is what the API returns for those ratings: JobSummary.score is
// effectiveScore(scoreDetail, yourScores, weights).score computed on the fly, so the tile agrees with
// the box only when the literal is that number. `partly` is the sixth, already correct.
const HIT: ScoreOutput = { ...AI, score: 2, dealbreakersHit: ['on-call', 'crypto'] };
const noTick = () => detail(1, { score: 6.4, yourScores: { pay: 3 }, scoreDetail: AI }); // pay 3 is the AI's 3: 32 / 5 = 6.4
const clearsYours = () => detail(1, { score: 6.8, ratedByYou: 1, yourScores: { skills: 9 }, scoreDetail: AI }); // 9 for the AI's 7: 34 / 5 = 6.8
const dealbreaker = () => detail(1, { score: 2, yourScores: { pay: 8 }, scoreDetail: HIT }); // 37 / 5 = 7.4, capped at 2
const nothingToClear = () => detail(1, { score: 6.2, yourScores: { pay: 2 }, scoreDetail: AI }); // 31 / 5 = 6.2
const handRated = () => detail(1, { scoreDetail: null, byHand: true, score: 7, ratedByYou: 1, yourScores: { skills: 7 } }); // no AI score: 7 / 1 = 7
const typeIn = (name: string, value: string) => {
  const box = screen.getByRole('textbox', { name });
  fireEvent.change(box, { target: { value } });
  return box;
};
/** Drags the row's bar to `value`, as a pointer does: the browser focuses the control as it is pressed, so the save's renders keep focus in the row. */
const drag = (label: string, value: number | string) => {
  const bar = slider(label);
  bar.focus();
  fireEvent.change(bar, { target: { value: String(value) } });
  return bar;
};
const editOverall = (opener: string, value: string) => {
  fireEvent.click(within(overall()).getByRole('button', { name: opener }));
  return typeIn('Your overall', value);
};
const enter = (box: HTMLElement) => fireEvent.submit(box.closest('form') as HTMLFormElement);
const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  puts.length = 0;
  runs.length = 0;
  replies = [];
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  onClose.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('your scores in the fit breakdown', () => {

  it('partly yours: rows, the average caption and the struck AI overall', async () => {
    await open(partly());
    expect(rows().map((r) => r.textContent)).toEqual(['Skills7.0', 'Level6.0', 'Location10.0', 'PayAI 3.02.0', 'Bonus & equitynot scored yetScored before this row existed. Re-score', 'CultureAI 6.08.0']);
    expect(slider('Skills').getAttribute('aria-label')).toBe('Skills: AI 7.0. Set your own Skills score');
    expect(within(row('Pay')).getByRole('button', { name: 'Reset Pay' })).toBeTruthy();
    // The AI's rate sits in its own column, struck once the criterion is rated; the bar carries the fill, banded by the shown value.
    expect(row('Pay').querySelector('s')?.textContent).toBe('AI 3.0');
    expect(row('Skills').querySelector('s')).toBeNull();
    expect(slider('Pay').style.backgroundImage).toContain('var(--lo) 20%');
    expect(slider('Skills').style.backgroundImage).toContain('var(--hi) 70%');
    // The five criteria with a value: AI's 7, 6, 10 and yours pay 2, culture 8 = 33 / 5 = 6.6.
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    // Invariant 5: the struck AI value is the AI's weighted average of its own criteria (32 / 5 = 6.4), never the model's separate 5.0.
    expect(within(overall()).getByText('AI 6.4').tagName).toBe('S');
    expect(within(overall()).getByText("The average of the scores below. Yours replace the AI's for the ones you rated.")).toBeTruthy();
    expect(screen.getByText(copy.yours.hint)).toBeTruthy();
  });

  // Invariant 7: the bar IS the control. Asserted by its accessible role (a native range input is a slider), its whole-number
  // step and its clamped ends. jsdom sanitises a value past an end the way a browser's drag past it does, so the clamp arms are
  // real; jsdom does not run the control's default click and arrow-key actions, which chromium measured (ui-spec :46).
  describe('the bar is the control', () => {
    it('every row is an accessible slider, stepping whole numbers 0-10, holding the shown value', async () => {
      await open(partly());
      const bars = rows().map((r) => within(r).getByRole('slider') as HTMLInputElement);
      expect(bars.map((b) => b.getAttribute('min'))).toEqual(Array(6).fill('0'));
      expect(bars.map((b) => b.getAttribute('max'))).toEqual(Array(6).fill('10'));
      expect(bars.map((b) => b.getAttribute('step'))).toEqual(Array(6).fill('1'));
      // Yours where rated, the AI's otherwise, and empty where the AI stated nothing.
      expect(bars.map((b) => b.value)).toEqual(['7', '6', '10', '2', '0', '8']);
    });
    it('a drag past either end clamps to 10 and 0, and saves what the control holds', async () => {
      await open(detail(1, { score: 6.4, scoreDetail: AI }));
      drag('Skills', '12'); // past the end: the control holds 10
      await waitFor(() => expect(puts).toEqual([{ skills: 10 }]));
      drag('Skills', '-3'); // past the other end: 0
      await waitFor(() => expect(puts).toEqual([{ skills: 10 }, { skills: 0 }]));
      await waitFor(() => expect(slider('Skills').value).toBe('0'));
    });
    // The fill is the only position feedback a drag has (the thumb is zeroed), so React's onChange paints it on
    // every `input` event and sends nothing; the native `change` - the release - is the only thing that saves. jsdom fires one event
    // per fireEvent, so the two halves are driven separately here; chromium measures the real pointer (your-scores.spec.ts:160).
    it('a drag paints the fill under the pointer and sends nothing until the release', async () => {
      await open(detail(1, { score: 6.4, scoreDetail: AI }));
      const bar = slider('Skills');
      expect(bar.style.backgroundImage).toBe('linear-gradient(to right, var(--hi) 70%, transparent 70%)'); // the AI's 7, before the gesture
      fireEvent.input(bar, { target: { value: '4' } }); // one step of the drag: the value moved, the gesture is not over
      expect(bar.style.backgroundImage).toBe('linear-gradient(to right, var(--mid) 40%, transparent 40%)'); // the fill is under the pointer
      expect(puts).toEqual([]); // and the step sends nothing
      fireEvent.change(bar, { target: { value: '4' } }); // the release
      await waitFor(() => expect(puts).toEqual([{ skills: 4 }]));
      expect(bar.style.backgroundImage).toBe('linear-gradient(to right, var(--mid) 40%, transparent 40%)');
    });
  });

  describe("an overall equal to the AI's is no rating", () => {
    it('with none of yours: nothing is sent', async () => {
      await open(detail(1, { score: 6.4, scoreDetail: AI }));
      enter(editOverall(copy.yours.setOverall, '5'));
      await settle(30);
      expect(puts).toEqual([]);
    });
    it('with an overall of yours: it clears it', async () => {
      await open(detail(1, { score: 8, ratedByYou: 1, yourScores: { overall: 8 }, scoreDetail: AI }));
      enter(editOverall(copy.yours.changeOverall, '5'));
      await waitFor(() => expect(puts).toEqual([{ overall: null }]));
    });
    it('with a criterion of yours: the overall is yours, even at the AI value (it wins over the criteria)', async () => {
      await open(partly());
      enter(editOverall(copy.yours.setOverall, '5'));
      await waitFor(() => expect(puts).toEqual([{ overall: 5 }]));
    });
    it('another value is saved', async () => {
      await open(detail(1, { score: 6.4, scoreDetail: AI }));
      enter(editOverall(copy.yours.setOverall, '6'));
      await waitFor(() => expect(puts).toEqual([{ overall: 6 }]));
    });
  });

  it('only the AI: no struck overall, the AI caption, and empty bars the AI never stated', async () => {
    // No breakdown: no criterion has a value, so the box reads the AI's own score (kind 'ai').
    await open(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
    expect(within(overall()).getByText(copy.yours.captionAi)).toBeTruthy();
    expect(row('Skills').querySelector('s')).toBeNull(); // nothing rated: no struck AI value on the rows either
    expect(slider('Skills').value).toBe('0'); // an empty, draggable bar: the AI stated nothing
  });

  it('no struck AI overall when the shown overall reads the same as the AI one', async () => {
    // The uniform average reads 5.0, which is the AI's 5.04 as shown.
    await open(detail(1, { score: 5.04, scoreDetail: { ...AI, score: 5.04, breakdown: { skills: 5, level: 5, location: 5, pay: 5, culture: 5 } } }));
    expect(within(overall()).getByText('5.0')).toBeTruthy();
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
  });

  it('no struck AI overall with a criterion of yours when the shown average IS the AI\'s', async () => {
    // The arm above has nothing rated, so the "rated" gate alone hides the strike. Here pay 3 is the AI's 3: the box shows 6.4,
    // which is the AI's own average, so the compared-as-shown gate is what hides it.
    await open(noTick());
    expect(within(overall()).getByText('6.4')).toBeTruthy();
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
  });

  describe('a criterion the learned preferences moved', () => {
    const adj = (criterion: 'pay' | 'level', delta: number, preferenceId = 1) => ({ criterion, delta, preferenceId, because: 'base over equity' });
    const moved = (adjustments: ReturnType<typeof adj>[], o: Partial<JobDetail> = {}) =>
      detail(1, { score: 6.4, scoreDetail: { ...AI, learned: { sent: [1, 2], runId: null, adjustments } }, ...o });
    it("shows the AI's own value struck beside the adjusted one, and names both", async () => {
      await open(moved([adj('pay', -1)]));
      const pay = row('Pay');
      expect(pay.textContent).toBe('PayBefore your ratings 4.03.0');
      expect(pay.querySelector('s')?.textContent).toBe('Before your ratings 4.0');
      expect(slider('Pay').getAttribute('aria-label')).toBe('Pay: AI 3.0, adjusted from 4.0 by your ratings. Set your own Pay score');
      // The bar shows the adjusted value: the AI's tick moved out of the bar into the AI column.
      expect(slider('Pay').style.backgroundImage).toContain('var(--lo) 30%');
      expect(row('Skills').querySelector('s')).toBeNull();
    });
    it('a net of 0 strikes nothing', async () => {
      await open(moved([adj('pay', -1), adj('pay', 1, 2)]));
      expect(row('Pay').querySelector('s')).toBeNull();
      expect(slider('Pay').getAttribute('aria-label')).toBe('Pay: AI 3.0. Set your own Pay score');
    });
    it('two criteria moved: each struck with its own value', async () => {
      await open(moved([adj('pay', -1), adj('level', 0.5, 2)]));
      expect([row('Pay'), row('Level')].map((r) => r.querySelector('s')?.textContent)).toEqual(['Before your ratings 4.0', 'Before your ratings 5.5']);
    });
    it('your own score on it shows as yours, struck against the AI value shown', async () => {
      await open(moved([adj('pay', -1)], { score: 7, yourScores: { pay: 6 }, ratedByYou: 1 })); // your pay 6 for the AI's 3: 35 / 5 = 7
      expect(row('Pay').textContent).toBe('PayAI 3.06.0');
    });
  });

  it('a saving overall shows its saving mark in the box, as a row does', async () => {
    await open(partly());
    const h = hold();
    replies = [{ gate: h.gate }];
    enter(editOverall(copy.yours.setOverall, '7'));
    await waitFor(() => expect(within(overall()).getByText(copy.yours.savingBadge)).toBeTruthy());
    expect(within(overall()).getByText('7.0')).toBeTruthy(); // the value being sent, as a row shows it
    h.open();
    await waitFor(() => expect(within(overall()).queryByText(copy.yours.savingBadge)).toBeNull());
  });

  // partly: AI's 7, 6, 10 and yours pay 2, culture 8 make 33 / 5 = 6.6; skills 9 makes 35 / 5 = 7.0.
  it.each([
    ['one row', [['Skills', '9']], '7.0'],
    ['two rows, the second queued behind the first', [['Skills', '9'], ['Level', '8']], '7.4'],
    ['a reset', [['Pay', '↺']], '6.8'],
  ] as const)('while %s saves, the overall shows the score the pending ratings make', async (_n, sets, want) => {
    await open(partly());
    const h = hold();
    replies = sets.map(() => ({ gate: h.gate }));
    for (const [label, v] of sets) {
      if (v === '↺') fireEvent.click(within(row(label)).getByRole('button', { name: `Reset ${label}` }));
      else drag(label, v);
    }
    await waitFor(() => expect(within(overall()).getByText(want)).toBeTruthy());
    h.open();
  });

  it('a failed save leaves the overall at what the server has; another job\'s save out does not move it', async () => {
    serve(partly());
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={onClose} /></QueryClientProvider>);
    await screen.findByRole('button', { name: 'Close' });
    replies = [{ status: 500 }];
    drag('Skills', '9');
    await screen.findByText(copy.yours.notSaved);
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    // A held save for job 2, in its own scope, on the same client.
    const h = hold();
    void qc.getMutationCache().build(qc, { mutationFn: () => h.gate, scope: { id: 'scores-2' } }).execute({ skills: 0 });
    await settle(20);
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    h.open();
  });

  // No waiting: what the render a drag lands in paints, the row's value and the overall together, beside the saving mark.
  it('the render a row drag lands in shows the new value and the overall it makes', async () => {
    await open(partly());
    const h = hold();
    replies = [{ gate: h.gate }];
    drag('Skills', '9');
    const now = [row('Skills').textContent, within(overall()).queryByText('7.0') != null];
    h.open();
    await settle(30);
    expect(now).toEqual(['SkillsAI 7.09.0saving…', true]);
  });
  it('the render an overall Set is entered in shows the new overall', async () => {
    await open(partly());
    const h = hold();
    replies = [{ gate: h.gate }];
    enter(editOverall(copy.yours.setOverall, '3'));
    const now = overall().textContent;
    h.open();
    await settle(30);
    expect(now).toMatch(/^Overall3\.0/);
  });

  it('a saving Clear of your overall shows the average it goes back to', async () => {
    await open(detail(1, { score: 7, ratedByYou: 2, yourScores: { pay: 2, culture: 8, overall: 7 }, scoreDetail: AI }));
    const h = hold();
    replies = [{ gate: h.gate }];
    fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall }));
    await waitFor(() => expect(within(overall()).getByText(copy.yours.savingBadge)).toBeTruthy());
    expect(within(overall()).getByText('6.6')).toBeTruthy(); // the Clear leaves pay 2 and culture 8: 33 / 5
    expect(within(overall()).queryByRole('button', { name: copy.yours.clearOverall })).toBeNull();
    h.open();
  });

  it('a rating equal to the AI value still strikes the AI value in its own column', async () => {
    await open(noTick()); // pay 3 is the AI's 3, saved: a rating, so the AI's value is struck beside it
    expect(row('Pay').textContent).toBe('PayAI 3.03.0');
    expect(slider('Pay').value).toBe('3');
  });

  it('a drag sends the whole number the bar holds, shows it saving, then the refetched detail', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    drag('Pay', '7');
    await waitFor(() => expect(puts).toEqual([{ pay: 7 }]));
    expect(row('Pay').textContent).toBe('PayAI 3.07.0saving…');
    expect(within(row('Pay')).queryByRole('button', { name: 'Reset Pay' })).toBeNull(); // ↺ hidden while saving
    expect(saving().map((e) => e.textContent)).toEqual(['Saving your Pay score…']);
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.07.0'));
    expect(saving()).toEqual([]);
    expect(within(overall()).getByText('7.6')).toBeTruthy(); // 7+6+10+7+8 = 38 / 5
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a failed drag shows Not saved, Retry <n> and the alert; Retry sends the same value (I7)', async () => {
    replies = [{ status: 500 }];
    await open(detail(1, { score: 6.4, scoreDetail: AI }));
    drag('Culture', '8');
    await screen.findByText(copy.yours.notSaved);
    expect(row('Culture').textContent).toBe('Culture6.0Not savedRetry 8'); // the AI's value sits in its column until it saves
    expect(slider('Culture').style.backgroundImage).toContain('var(--mid) 60%');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save your 8 for Culture: it did not go through. The AI's score shows until it saves.");
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(within(row('Culture')).getByRole('button', { name: 'Retry 8' }));
    await waitFor(() => expect(row('Culture').textContent).toBe('CultureAI 6.08.0'));
    expect(puts).toEqual([{ culture: 8 }, { culture: 8 }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("each row keeps its own save state: one fails while another saves (I12)", async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }, {}];
    await open(detail(1, { score: 6.4, scoreDetail: AI }));
    drag('Skills', '9');
    drag('Pay', '4');
    await waitFor(() => expect(puts).toEqual([{ skills: 9 }]));
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.04.0'));
    expect(row('Skills').textContent).toBe('Skills7.0Not savedRetry 9');
    expect(screen.getByRole('alert').textContent).toMatch(/^Couldn't save your 9 for Skills/);
    expect(puts).toEqual([{ skills: 9 }, { pay: 4 }]);
  });

  it('two quick Sets of one row reach the server in the order made (I9)', async () => {
    const h = hold();
    replies = [{ gate: h.gate }, {}];
    await open(detail(1, { score: 6.4, scoreDetail: AI }));
    drag('Pay', '4');
    await waitFor(() => expect(puts).toEqual([{ pay: 4 }]));
    drag('Pay', '5');
    await settle(30);
    expect(puts).toEqual([{ pay: 4 }]); // the second waits for the first
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.05.0'));
    expect(puts).toEqual([{ pay: 4 }, { pay: 5 }]);
  });

  it('a Set then Clear of the overall reach the server in the order made, so the clear wins (I9)', async () => {
    const h = hold();
    replies = [{ gate: h.gate }, {}];
    await open(detail(1, { score: 6, yourScores: { overall: 6 }, scoreDetail: AI }));
    const box = editOverall(copy.yours.changeOverall, '9');
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ overall: 9 }]));
    expect(saving().map((e) => e.textContent)).toEqual(['Saving your Overall score…']);
    fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall }));
    h.open();
    await waitFor(() => expect(puts).toEqual([{ overall: 9 }, { overall: null }]));
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.setOverall })).toBeTruthy());
    expect(within(overall()).getByText('6.4')).toBeTruthy(); // the clear leaves the AI's own breakdown: 32 / 5
  });

  it('↺ sends the criterion as null and the row goes back to the AI value', async () => {
    await open(partly());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
    expect(puts).toEqual([{ pay: null }]);
    await waitFor(() => expect(slider('Pay').value).toBe('3')); // the uncontrolled bar takes the reset through the sync, not a re-render
  });

  // A double tap's second click (detail 2) lands on what the first put there: the row's own ↺ once the save clears the rating, or the
  // next row's ↺ once the caption re-wraps and the rows move. Keyboard Enter/Space is detail 0, a single tap detail 1: both reset.
  describe("a rated row's ↺ ignores a double click's second click", () => {
    it.each([[2, 0], [1, 1], [0, 1]])('a click with detail %i sends %i PUT', async (clicks, sent) => {
      await open(noTick());
      fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }), { detail: clicks });
      await settle(50);
      expect(puts).toHaveLength(sent);
    });
  });

  it('a failed drag of a criterion you had rated says your earlier rating shows', async () => {
    replies = [{ status: 500 }];
    await open(partly());
    drag('Pay', '6');
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save your 6 for Pay: it did not go through. Your earlier 2 shows until it saves.");
    expect(row('Pay').textContent).toBe('PayAI 3.0Not savedRetry 6');
    await waitFor(() => expect(slider('Pay').value).toBe('2')); // the failed save rolls the bar back to the earlier rating
  });

  it('a failed ↺ keeps your value and ↺, and says it could not reset', async () => {
    replies = [{ status: 500 }];
    await open(partly());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't reset your Pay score: it did not go through.");
    expect(row('Pay').textContent).toBe('PayAI 3.02.0');
    expect(within(row('Pay')).getByRole('button', { name: 'Reset Pay' })).toBeTruthy();
  });

  // The criterion rows are bars now, so the typed control's parse rules are pinned through the overall box, their last use.
  it('F9: the score box is described by the invalid line while it shows, and by nothing once typing takes it away', async () => {
    await open(partly());
    const box = editOverall(copy.yours.setOverall, '11');
    expect(box.hasAttribute('aria-describedby')).toBe(false);
    enter(box);
    expect(screen.getByRole('textbox', { name: 'Your overall', description: copy.yours.invalid })).toBe(box);
    fireEvent.change(box, { target: { value: '5' } });
    expect(box.hasAttribute('aria-describedby')).toBe(false);
  });

  it.each(['11', '-1', 'abc', '10.5', 'Infinity', '0x5', '1e1', '5.', '-0.4'])('%s shows the invalid line and sends nothing', async (v) => {
    await open(partly());
    const box = editOverall(copy.yours.setOverall, v);
    expect(screen.queryByText(copy.yours.invalid)).toBeNull(); // in the panel, only once Set is pressed
    enter(box);
    // The line sits in the box under the editor: the box is not a grid, so there is no value cell for it to squeeze.
    expect(screen.getByText(copy.yours.invalid).parentElement).toBe(overall());
    expect(screen.getByRole('alert').textContent).toBe(copy.yours.invalid);
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Your overall' })).toBe(box);
    fireEvent.change(box, { target: { value: '5' } }); // typing again takes the line away
    expect(screen.queryByText(copy.yours.invalid)).toBeNull();
    expect(box.getAttribute('aria-invalid')).toBe('false');
    await settle(30);
    expect(puts).toEqual([]);
  });

  it('10.4 and 0.4 round into range and are sent, spaces around them ignored', async () => {
    await open(partly());
    enter(editOverall(copy.yours.setOverall, '10.4'));
    await waitFor(() => expect(puts).toEqual([{ overall: 10 }]));
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.changeOverall })).toBeTruthy());
    enter(editOverall(copy.yours.changeOverall, ' 0.4 '));
    await waitFor(() => expect(puts).toEqual([{ overall: 10 }, { overall: 0 }]));
  });

  it("a value equal to the AI's is no rating: dragging there sends nothing", async () => {
    await open(partly()); // Skills: AI 7.0, none of yours
    drag('Skills', '7');
    await settle(30);
    expect(puts).toEqual([]);
    expect(row('Skills').textContent).toBe('Skills7.0'); // no rating: the AI's value only
    expect(slider('Skills').value).toBe('7');
  });

  it("a value equal to the AI's clears yours when you have one", async () => {
    await open(clearsYours());
    drag('Skills', '7');
    await waitFor(() => expect(puts).toEqual([{ skills: null }]));
  });

  it('an empty Set, ×, or Escape closes the overall box, sends nothing, and gives focus back', async () => {
    await open(partly());
    enter(editOverall(copy.yours.setOverall, ' '));
    expect(screen.queryByRole('textbox', { name: /^Your / })).toBeNull();
    expect(document.activeElement).toBe(within(overall()).getByRole('button', { name: copy.yours.setOverall }));
    editOverall(copy.yours.setOverall, '9');
    fireEvent.click(within(overall()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: /^Your / })).toBeNull();
    fireEvent.keyDown(editOverall(copy.yours.setOverall, '9'), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: /^Your / })).toBeNull();
    expect(onClose).not.toHaveBeenCalled(); // Escape closed the box, not the panel
    await settle(30);
    expect(puts).toEqual([]);
  });

  it('no AI score, a hand job: the hand line, Score it with AI, rate rows and the no-AI caption', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: 6, ratedByYou: 3, yourScores: { skills: 7, level: 6, pay: 5 } }));
    expect(screen.getByText(copy.yours.handNoAi, { exact: false })).toBeTruthy();
    expect(rows().map((r) => r.textContent)).toEqual(['Skills–7.0', 'Level–6.0', 'Location–', 'Pay–5.0', 'Bonus & equity–', 'Culture–']);
    expect(within(overall()).getByText('No AI score: the average of the criteria you rated.')).toBeTruthy();
    expect(within(overall()).getByText('6.0')).toBeTruthy(); // 7+6+5 = 18 / 3
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: copy.yours.scoreIt }));
    await waitFor(() => expect(runs).toEqual([{ kind: 'score' }]));
  });

  it('Score it with AI posts once however often it is clicked while the post is out', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: 6, yourScores: { skills: 6 } }));
    const h = hold();
    server.use(http.post('*/api/jobs/:id/run', async ({ request }) => { runs.push(await request.json()); await h.gate; return HttpResponse.json({}); }));
    const btn = screen.getByRole('button', { name: copy.yours.scoreIt }) as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect(runs).toHaveLength(1)); // on the post, not the button: a mutant must fail on the count
    fireEvent.click(btn);
    h.open();
    await settle(50);
    expect(runs).toEqual([{ kind: 'score' }]);
  });

  it('a hand job you rated has no Score it with AI while a run is queued', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: 6, yourScores: { skills: 6 }, progress: { step: 4, label: 'x' } }));
    expect(screen.getByText(copy.yours.handNoAi, { exact: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: copy.yours.scoreIt })).toBeNull();
  });

  it('a read job you rated whose AI score failed: no hand line, no profile line, still its rows', async () => {
    await open(detail(1, { scoreDetail: null, score: 6, yourScores: { skills: 6 }, error: { run: 'score', kind: 'ai_quota', message: 'x' } }));
    expect(screen.queryByText(copy.yours.handNoAi, { exact: false })).toBeNull();
    expect(screen.queryByText(/Add your resume/)).toBeNull();
    expect(row('Skills').textContent).toBe('Skills–6.0');
  });

  it('no breakdown: every row reads –, and a rating there is set like any other', async () => {
    await open(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(rows().map((r) => r.textContent)).toEqual(['Skills–', 'Level–', 'Location–', 'Pay–', 'Bonus & equity–', 'Culture–']);
    drag('Pay', '4');
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay–4.0'));
  });

  it('a job with no read shows no rows', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true, parse: null }));
    expect(screen.queryByRole('list', { name: 'Fit breakdown' })).toBeNull();
    expect(screen.queryByTestId('overall')).toBeNull();
  });

  it('the overall: Set your overall sends it; with one set it reads Change and Clear clears it', async () => {
    await open(detail(1, { score: 6.4, scoreDetail: AI }));
    expect(within(overall()).queryByRole('button', { name: copy.yours.clearOverall })).toBeNull(); // nothing of yours to clear
    const box = editOverall(copy.yours.setOverall, '9');
    expect(document.activeElement).toBe(box);
    enter(box);
    // Change shows while the Set is out (the value being sent); wait for the saved one.
    await waitFor(() => expect(within(overall()).queryByText(copy.yours.savingBadge)).toBeNull());
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.changeOverall })).toBeTruthy());
    expect(within(overall()).getByText('9.0')).toBeTruthy();
    // Your own overall wins and no criterion is rated, so the box is no longer averaging the criteria below: nothing of the AI's is
    // struck beside it (the struck value is the AI's average of them, which this box is not showing).
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
    expect(within(overall()).getByText(copy.yours.captionOverall)).toBeTruthy();
    fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall }));
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.setOverall })).toBeTruthy());
    expect(puts).toEqual([{ overall: 9 }, { overall: null }]);
  });

  it('a failed overall Set shows Not saved and Retry, and the alert names Overall', async () => {
    replies = [{ status: 500 }];
    await open(detail(1, { score: 6.4, scoreDetail: AI }));
    const box = editOverall(copy.yours.setOverall, '9');
    enter(box);
    await within(overall()).findByText(copy.yours.notSaved);
    // The box shows the average of the AI's breakdown (32 / 5 = 6.4) and nothing of yours changed it, so the alert names the AI's.
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save your 9 for Overall: it did not go through. The AI's score shows until it saves.");
    fireEvent.click(within(overall()).getByRole('button', { name: 'Retry 9' }));
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.changeOverall })).toBeTruthy());
    expect(puts).toEqual([{ overall: 9 }, { overall: 9 }]);
  });

  // The row and its alert unmount with Why (collapsed) or the panel (closed): a save failing after that says so in a toast.
  it.each([
    ['a drag', () => drag('Culture', '9'), `Couldn't save your 9 for Culture on ${jobInSentence(detail(1))}: it did not go through. Nothing was changed.`, 'scores-1-culture'],
    ['a ↺', () => fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' })), `Couldn't reset your Pay score on ${jobInSentence(detail(1))}: it did not go through. Nothing was changed.`, 'scores-1-pay'],
  ])('%s failing after Why collapsed toasts what failed, on which job, and that nothing changed', async (_, act1, text, id) => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    await open(partly());
    act1();
    await waitFor(() => expect(puts).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /^Why / }));
    expect(screen.queryByRole('list', { name: 'Fit breakdown' })).toBeNull();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("an older Set failing after the panel closed, with the row's newer Set saved: no toast", async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }, {}];
    serve(detail(1, { score: 6.4, scoreDetail: AI }));
    const { unmount } = renderWithClient(<DetailSheet id={1} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Close' });
    drag('Culture', '8');
    drag('Culture', '9');
    await waitFor(() => expect(puts).toHaveLength(1));
    unmount();
    h.open();
    await waitFor(() => expect(puts).toHaveLength(2));
    await settle(50);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('Back failing after the panel closed toasts; failing while it shows, the panel alone says so', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    serve(partly());
    const { unmount } = renderWithClient(<DetailSheet id={1} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Close' });
    fireEvent.click(screen.getByRole('button', { name: copy.yours.back }));
    await waitFor(() => expect(puts).toHaveLength(1));
    unmount();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.yours.lostBackError(jobInSentence(detail(1))), { id: 'scores-1-back' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('a drag failing after the panel closed toasts', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    serve(detail(1, { score: 6.4, scoreDetail: AI }));
    const { unmount } = renderWithClient(<DetailSheet id={1} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Close' });
    drag('Culture', '8');
    await waitFor(() => expect(puts).toHaveLength(1));
    unmount();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.yours.lostError(8, 'Culture', jobInSentence(detail(1))), { id: 'scores-1-culture' }));
  });

  describe('focus goes to the row when the control under it goes away', () => {
    it('after ↺, even with an earlier drag in a row above', async () => {
      await open(partly());
      // Skills' drag leaves focus in its row; focus moved out of it, so Skills must not take focus back when Pay's ↺ goes away.
      drag('Skills', '9');
      await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.09.0'));
      const reset = within(row('Pay')).getByRole('button', { name: 'Reset Pay' });
      reset.focus();
      fireEvent.click(reset);
      await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
      // The row's control is now its bar: no button is left in it, so focus lands on the slider.
      await waitFor(() => expect(document.activeElement).toBe(slider('Pay')));
    });
    it('after Clear your overall', async () => {
      await open(detail(1, { score: 6, yourScores: { overall: 6 }, scoreDetail: AI }));
      const clear = within(overall()).getByRole('button', { name: copy.yours.clearOverall });
      clear.focus();
      fireEvent.click(clear);
      await waitFor(() => expect(document.activeElement).toBe(within(overall()).getByRole('button', { name: copy.yours.setOverall })));
    });
    it('after a failed drag, focus stays on the bar; Retry sends the same value (I7)', async () => {
      replies = [{ status: 500 }];
      await open(detail(1, { score: 6.4, scoreDetail: AI }));
      drag('Culture', '8');
      await screen.findByText(copy.yours.notSaved);
      // The bar never went away, so focus stays on the control the user is holding; Retry is a Tab away.
      expect(document.activeElement).toBe(slider('Culture'));
      fireEvent.click(within(row('Culture')).getByRole('button', { name: 'Retry 8' }));
      await waitFor(() => expect(row('Culture').textContent).toBe('CultureAI 6.08.0'));
      await waitFor(() => expect(document.activeElement).toBe(slider('Culture')));
    });
    // Pay's ↺ goes away under focus by a refetch another row's save starts (the rating was cleared elsewhere), not by a Pay save.
    it.each([
      ['focus moved to ↺ inside the row', () => within(row('Pay')).getByRole('button', { name: 'Reset Pay' }).focus()],
      ['focus left on nothing (the body)', () => slider('Pay').blur()],
    ])('after a drag, %s keeps the row taking focus back', async (_, move) => {
      await open(partly());
      drag('Pay', '6');
      await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.06.0'));
      expect(document.activeElement).toBe(slider('Pay')); // the drag left focus on the bar, as a press does
      move();
      const { pay: _p, ...rest } = job.yourScores;
      job = { ...job, yourScores: rest };
      fireEvent.click(within(row('Culture')).getByRole('button', { name: 'Reset Culture' })); // a click that leaves focus where it is
      await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
      await waitFor(() => expect(document.activeElement).toBe(slider('Pay')));
    });
    it('focus the user moved elsewhere stays there', async () => {
      const h = hold();
      replies = [{ gate: h.gate }];
      await open(partly());
      fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
      const close = screen.getByRole('button', { name: 'Close' });
      close.focus();
      h.open();
      await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
      await settle(30);
      expect(document.activeElement).toBe(close);
    });
  });

  // What the alert says shows is what the box shows: the AI's weighted average only when nothing of yours changes it.
  it.each([
    ['criteria rated', partly(), 'The score above'],
    // The struck number is the AI's weighted average, never the model's separate score: the AI's own score is 4.0 while the
    // average the box shows under these weights is 5.0, so the alert names what the box shows.
    ["the AI's own score differs from the average it shows", detail(1, { score: 5, scoreDetail: { ...AI, score: 4, breakdown: { skills: 4, level: 4, location: 4, pay: 5, culture: 4 } }, scoreWeights: { ...DEFAULT_WEIGHTS, pay: 3, skills: 0, level: 0, location: 0, bonus_equity: 0, culture: 0 } }), "The AI's score"],
    ['no AI score (the mean)', detail(1, { scoreDetail: null, byHand: true, score: 6, ratedByYou: 1, yourScores: { skills: 6 } }), 'The score above'],
    // No AI score and nothing rated: the box holds no number at all, and `aiAvg == null` is the only clause that still names "the
    // score above" here, so this row is what pins it.
    ['no AI score and nothing rated', detail(1, { scoreDetail: null, byHand: true, score: null }), 'The score above'],
    ['an overall set before', detail(1, { score: 6, yourScores: { overall: 6, pay: 2 }, scoreDetail: AI }), 'Your earlier 6'],
    ["only the AI's", detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }), "The AI's score"],
  ])('a failed overall Set with %s says what shows until it saves', async (_, d, shows) => {
    replies = [{ status: 500 }];
    await open(d);
    fireEvent.click(within(overall()).getAllByRole('button')[0]);
    const box = screen.getByRole('textbox', { name: 'Your overall' });
    fireEvent.change(box, { target: { value: '9' } });
    enter(box);
    expect((await screen.findByRole('alert')).textContent).toBe(`Couldn't save your 9 for Overall: it did not go through. ${shows} shows until it saves.`);
  });

  it("a failed drag of an unrated criterion on a job with other ratings still says the AI's score shows", async () => {
    replies = [{ status: 500 }];
    await open(partly());
    drag('Skills', '9');
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save your 9 for Skills: it did not go through. The AI's score shows until it saves.");
  });

  it('the dealbreaker line reads the new copy once any rating exists', async () => {
    await open(dealbreaker());
    expect(screen.getByText("Dealbreaker hit: on-call, crypto. The score is capped at 2.")).toBeTruthy();
    // The struck value is the AI's average under the same cap, so it reads 2.0 as well: the box shows 2.0 and strikes nothing.
    expect(within(overall()).getByText('2.0')).toBeTruthy();
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
  });

  it('learned hits read Learned rule hit, user chips Dealbreaker hit', async () => {
    await open(detail(1, { score: 2, scoreDetail: { ...HIT, learnedHits: [{ id: 4, text: 'crypto' }] } }));
    expect(screen.getByText('Dealbreaker hit: on-call. The score is capped at 2.')).toBeTruthy();
    expect(screen.getByText('Learned rule hit: crypto. The score is capped at 2.')).toBeTruthy();
  });

  it('only learned hits: no Dealbreaker hit line', async () => {
    await open(detail(1, { score: 2, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['crypto'], learnedHits: [{ id: 4, text: 'crypto' }] } }));
    expect(screen.queryByText(/^Dealbreaker hit/)).toBeNull();
    expect(screen.getByText('Learned rule hit: crypto. The score is capped at 2.')).toBeTruthy();
  });

  it('learned hits show no line when the overall is your own', async () => {
    await open(detail(1, { score: 6, yourScores: { overall: 6 }, scoreDetail: { ...HIT, learnedHits: [{ id: 4, text: 'crypto' }] } }));
    expect(screen.queryByText(/Learned rule hit/)).toBeNull();
  });

  it('the dealbreaker cap line is absent when the overall is your own: the cap does not apply to it', async () => {
    await open(detail(1, { score: 6, yourScores: { overall: 6 }, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['on-call'] } }));
    expect(screen.queryByText(copy.yours.dealbreakerCapped('on-call'))).toBeNull();
  });

  it('the dealbreaker line reads the same with no rating: the capped number is the score, not the AI\'s', async () => {
    await open(detail(1, { score: 2, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['on-call'] } }));
    expect(screen.getByText('Dealbreaker hit: on-call. The score is capped at 2.')).toBeTruthy();
  });

  it('the dealbreaker cap line drops while an overall is being set: the box shows the pending overall and the line reads the same source', async () => {
    await open(dealbreaker()); // dealbreaker hit, yourScores { pay: 8 }, no overall: the cap line shows and the box is capped at 2.0
    expect(screen.getByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeTruthy();
    expect(within(overall()).getByText('2.0')).toBeTruthy();
    const h = hold();
    replies.push({ gate: h.gate }); // hold the PUT so the save stays in flight
    enter(editOverall(copy.yours.setOverall, '8'));
    await waitFor(() => expect(puts).toEqual([{ overall: 8 }])); // the save went out, held
    // The cap does not apply to the user's overall, so the box shows the pending 8.0; the line reads the same pending
    // scores, so it drops instead of claiming a cap the box is not applying.
    await waitFor(() => expect(within(overall()).getByText('8.0')).toBeTruthy());
    expect(screen.queryByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeNull();
    h.open(); // let the save land: the line stays absent once the overall is saved
    await waitFor(() => expect(within(overall()).getByText('8.0')).toBeTruthy());
    expect(screen.queryByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeNull();
  });

  it('the dealbreaker cap line returns while an overall is being cleared: the box re-caps and the line reads the same source', async () => {
    await open(detail(1, { score: 8, yourScores: { overall: 8 }, scoreDetail: HIT })); // an overall is set: no cap line, the box shows 8.0
    expect(screen.queryByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeNull();
    expect(within(overall()).getByText('8.0')).toBeTruthy();
    const h = hold();
    replies.push({ gate: h.gate });
    fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall })); // clear, held in flight
    await waitFor(() => expect(puts).toEqual([{ overall: null }]));
    // The overall is gone, so the dealbreaker cap applies again: the box re-caps at 2.0 and the line returns with it.
    await waitFor(() => expect(within(overall()).getByText('2.0')).toBeTruthy());
    expect(screen.getByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeTruthy();
    h.open();
  });
});

describe("Back to the AI's scores", () => {
  const ALL_NULL = { skills: null, level: null, location: null, pay: null, bonus_equity: null, culture: null, overall: null, source: 'back' };
  const back = () => fireEvent.click(screen.getByRole('button', { name: copy.yours.back }));
  const undo = () => screen.findByRole('button', { name: copy.yours.undo });
  const confirm = () => screen.queryByText(copy.yours.backToast, { exact: false });

  it('clears all six with one PUT, confirms in the panel with Undo focused, and Undo puts the map back', async () => {
    await open(partly());
    back();
    const u = await undo();
    expect(puts).toEqual([ALL_NULL]);
    // Inside the dialog (a modal hides everything else), announced, and where focus went once the Back link was gone.
    const status = within(screen.getByRole('dialog')).getByRole('status');
    expect(status.textContent).toBe(`${copy.yours.backToast}${copy.yours.undo}`);
    expect(status.contains(u)).toBe(true);
    expect(document.activeElement).toBe(u);
    expect(row('Pay').textContent).toBe('Pay3.0');
    expect(screen.queryByRole('button', { name: copy.yours.back })).toBeNull(); // nothing of yours left to clear
    expect(toast).not.toHaveBeenCalled(); // no sonner toast: the modal would keep it out of reach
    fireEvent.click(u);
    expect(confirm()).toBeNull();
    expect(document.activeElement).toBe(slider('Skills')); // not lost with Undo: the first bar
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.02.0'));
    expect(puts).toEqual([ALL_NULL, { pay: 2, culture: 8, source: 'undo' }]);
  });

  it('Undo never outlives the panel: close the sheet and reopen, and no Undo shows (I9)', async () => {
    serve(partly());
    const qc = testQueryClient();
    const { rerender } = render(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={onClose} /></QueryClientProvider>);
    await screen.findByRole('button', { name: 'Close' });
    back();
    await undo();
    rerender(<QueryClientProvider client={qc}><DetailSheet id={null} onClose={onClose} /></QueryClientProvider>);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    rerender(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={onClose} /></QueryClientProvider>);
    await screen.findByRole('button', { name: 'Close' });
    expect(screen.queryByRole('button', { name: copy.yours.undo })).toBeNull();
    expect(confirm()).toBeNull();
  });

  it('shows only when a rating exists', async () => {
    await open(detail(1, { score: 6.4, scoreDetail: AI }));
    expect(screen.getByText(copy.yours.hint)).toBeTruthy();
    expect(screen.queryByRole('button', { name: copy.yours.back })).toBeNull();
  });

  it('Undo goes after 6 s, and focus left on it goes to the first score', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open(partly());
    back();
    await undo();
    act(() => { vi.advanceTimersByTime(5990); });
    expect(confirm()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(20); });
    expect(confirm()).toBeNull();
    expect(document.activeElement).toBe(slider('Skills')); // the first bar, after Undo went away under focus
  });

  it('focus still on the Back link when Undo shows goes to Undo', async () => {
    await open(partly());
    const stale = job; // a refetch that still has your ratings keeps the link mounted under focus
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(stale)));
    const link = screen.getByRole('button', { name: copy.yours.back });
    link.focus();
    fireEvent.click(link);
    expect(document.activeElement).toBe(link);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: copy.yours.undo })));
  });

  it('focus the user moved elsewhere stays there when Undo shows', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    back();
    await waitFor(() => expect(puts).toEqual([ALL_NULL]));
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    h.open();
    await undo();
    expect(document.activeElement).toBe(close);
  });

  it('a Set after Back takes Undo away, so Undo cannot overwrite it (I11)', async () => {
    await open(partly());
    back();
    await undo();
    const h = hold();
    replies = [{ gate: h.gate }];
    drag('Pay', '4');
    expect(confirm()).toBeNull();
    expect(screen.queryByRole('button', { name: copy.yours.undo })).toBeNull();
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.04.0'));
    expect(puts).toEqual([ALL_NULL, { pay: 4 }]);
  });

  // Back has no optimistic view: while it is out the rows still show your values, and a change made then must win over Undo too.
  it.each([
    ['a drag', () => drag('Pay', '4')],
    ['↺', () => fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }))],
    ['Clear your overall', () => fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall }))],
  ])('a %s made while Back is out means no Undo (I11)', async (_, change) => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(detail(1, { score: 6, ratedByYou: 2, yourScores: { pay: 2, overall: 6 }, scoreDetail: AI }));
    back();
    await waitFor(() => expect(puts).toEqual([ALL_NULL]));
    change();
    h.open();
    await waitFor(() => expect(puts).toHaveLength(2));
    await settle(50);
    expect(confirm()).toBeNull();
    expect(screen.queryByRole('button', { name: copy.yours.undo })).toBeNull();
  });

  it('pressed twice sends one PUT: the second finds nothing of yours and shows no second Undo', async () => {
    await open(partly());
    back();
    back();
    await undo();
    await settle(50);
    expect(puts).toEqual([ALL_NULL]);
    expect(screen.getAllByRole('button', { name: copy.yours.undo })).toHaveLength(1);
  });

  it('pressed while a Set is saving runs after it, and Undo restores the value that Set saved', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    drag('Pay', '4');
    await waitFor(() => expect(puts).toEqual([{ pay: 4 }]));
    back();
    await settle(30);
    expect(puts).toEqual([{ pay: 4 }]); // waits for the Set, in the job's scope
    h.open();
    fireEvent.click(await undo());
    await waitFor(() => expect(puts).toEqual([{ pay: 4 }, ALL_NULL, { pay: 4, culture: 8, source: 'undo' }]));
  });

  it('a failed Undo toasts the server error (not silent)', async () => {
    replies = [{}, { status: 500 }];
    await open(partly());
    back();
    fireEvent.click(await undo());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('boom'));
  });

  it('the Undo line is a status region there, empty, before Back fills it, so a screen reader announces it', async () => {
    await open(partly());
    const region = screen.getByTestId('undo-line');
    expect([region.getAttribute('role'), region.textContent]).toEqual(['status', '']);
    back();
    await undo();
    expect(screen.getByTestId('undo-line')).toBe(region); // the same node, filled
    expect(region.textContent).toBe(`${copy.yours.backToast}${copy.yours.undo}`);
  });

  // A Set resets a failed Back and Back resets the rows' failures, so the lines that can show together are a row's failure and Back's.
  it('lines in the prototype order: save errors, then the Back error, then Undo', async () => {
    replies = [{ status: 500 }, { status: 500 }];
    await open(partly());
    drag('Skills', '9');
    const rowError = await screen.findByText(/^Couldn't save your 9 for Skills/);
    back();
    const backError = await screen.findByText(copy.yours.backError);
    const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect([rowError.isConnected, backError.isConnected]).toEqual([true, true]);
    expect([after(rowError, backError), after(backError, screen.getByTestId('undo-line'))]).toEqual([true, true]);
  });

  // One source for the rows and the overall: while Back or its Undo is out (its refetch held), they agree on what shows.
  it('while Back and then Undo are out, the rows and the overall show the same scores', async () => {
    await open(partly());
    const g = hold();
    let held = false;
    server.use(http.get('*/api/jobs/:id', async () => { if (held) await g.gate; return HttpResponse.json(job); }));
    const h = hold();
    replies = [{ gate: h.gate }];
    back();
    await waitFor(() => expect(puts).toEqual([ALL_NULL]));
    // Back out: both still show your ratings, which a row can change under it.
    expect([row('Pay').textContent, within(overall()).getByText('6.6').textContent]).toEqual(['PayAI 3.02.0', '6.6']);
    h.open();
    const u = await undo();
    held = true;
    fireEvent.click(u);
    await waitFor(() => expect(puts).toHaveLength(2));
    await settle(30); // the Undo PUT is answered; its refetch is held
    expect([row('Pay').textContent, row('Culture').textContent]).toEqual(['PayAI 3.02.0', 'CultureAI 6.08.0']);
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    held = false;
    g.open();
  });

  it('a Set made while Back is out does not hide Back failing', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }, {}];
    await open(partly());
    back();
    await waitFor(() => expect(puts).toEqual([ALL_NULL]));
    drag('Pay', '4');
    h.open();
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.backError);
    await waitFor(() => expect(puts).toEqual([ALL_NULL, { pay: 4 }]));
  });

  it('after a Set, focus on the Back link still goes to Undo, not back to the row', async () => {
    await open(partly());
    drag('Skills', '9');
    await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.09.0'));
    const link = screen.getByRole('button', { name: copy.yours.back });
    link.focus();
    fireEvent.click(link);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: copy.yours.undo })));
  });

  it('a Set made while Back is out that then fails keeps its Not saved and Retry', async () => {
    const h = hold();
    replies = [{}, { gate: h.gate }, { status: 500 }];
    await open(partly());
    drag('Skills', '9'); // a change before Back, so Back's success is a new count the rows see
    await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.09.0'));
    back();
    await waitFor(() => expect(puts).toHaveLength(2));
    drag('Pay', '4');
    h.open();
    await waitFor(() => expect(puts).toEqual([{ skills: 9 }, ALL_NULL, { pay: 4 }]));
    // Back cleared pay on the server, so the failed Set leaves the row unrated: the AI's 3.0 is not struck.
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0Not savedRetry 4'));
  });

  it('failing after Why collapsed toasts the back error', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    await open(partly());
    back();
    await waitFor(() => expect(puts).toEqual([ALL_NULL]));
    fireEvent.click(screen.getByRole('button', { name: /^Why / }));
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(`Couldn't go back to the AI's scores on ${jobInSentence(detail(1))}: it did not go through. Nothing was changed.`, { id: 'scores-1-back' }));
  });

  it("one that finds nothing to clear still clears a failed Set made before it", async () => {
    const h = hold();
    replies = [{ gate: h.gate }, { status: 500 }];
    await open(nothingToClear());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    drag('Skills', '3');
    back(); // queued behind ↺ and the Set: by then nothing of yours is left, so it sends nothing
    h.open();
    await waitFor(() => expect(puts).toEqual([{ pay: null }, { skills: 3 }]));
    await waitFor(() => expect(row('Skills').textContent).toBe('Skills7.0'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(puts).toHaveLength(2);
  });

  it("clears a row's failed Set, so its Retry cannot put back a rating Back cleared", async () => {
    replies = [{ status: 500 }];
    await open(partly());
    drag('Skills', '9');
    await screen.findByText(copy.yours.notSaved);
    back();
    await undo();
    expect(row('Skills').textContent).toBe('Skills7.0');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed Back shows the back error and no Undo; a later change takes the error away', async () => {
    replies = [{ status: 500 }];
    await open(partly());
    back();
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.backError);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: copy.yours.undo })).toBeNull();
    expect(row('Pay').textContent).toBe('PayAI 3.02.0');
    drag('Pay', '4');
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.04.0'));
    expect(screen.queryByText(copy.yours.backError)).toBeNull();
  });
});

describe('review round 1', () => {
  it('a reset of a rated row shows the AI value with "saving…" while it saves', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    await waitFor(() => expect(puts).toEqual([{ pay: null }]));
    expect(row('Pay').textContent).toBe('Pay3.0saving…');
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
  });

  it('Set your overall opens prefilled with the overall shown', async () => {
    await open(partly());
    fireEvent.click(within(overall()).getByRole('button', { name: 'Set your overall' }));
    expect((screen.getByRole('textbox', { name: 'Your overall' }) as HTMLInputElement).value).toBe('6.6');
  });

  // The visible number alone does not say which criterion, whose score or what a drag does: the bar carries the name.
  it('each bar is named by its criterion and both its scores; the struck value says it is the AI\'s', async () => {
    await open(partly());
    expect(rows().map((r) => within(r).getByRole('slider').getAttribute('aria-label'))).toEqual([
      'Skills: AI 7.0. Set your own Skills score',
      'Level: AI 6.0. Set your own Level score',
      'Location: AI 10.0. Set your own Location score',
      'Pay: yours 2, AI 3.0. Change your Pay score',
      'Bonus & equity: not scored yet. Rate Bonus & equity yourself',
      'Culture: yours 8, AI 6.0. Change your Culture score',
    ]);
    expect(within(row('Pay')).getByRole('slider', { name: 'Pay: yours 2, AI 3.0. Change your Pay score' })).toBeTruthy();
    expect(row('Pay').querySelector('s')?.textContent).toBe('AI 3.0');
    expect(row('Skills').querySelector('s')).toBeNull();
  });

  it('a hand job names its rated row without an AI value and its unrated one as unscored', async () => {
    await open(handRated());
    expect(within(row('Skills')).getByRole('slider', { name: 'Skills: yours 7. Change your Skills score' })).toBeTruthy();
    expect(within(row('Pay')).getByRole('slider', { name: 'Pay: no score yet. Rate Pay yourself' })).toBeTruthy();
  });
});

// The sixth row (Bonus & equity): what the breakdown holds says which of three states it is in.
describe('the Bonus & equity row', () => {
  const be = (bonus: number | null | 'absent', from?: string | null) => {
    const { culture, ...rest } = AI.breakdown!;
    const breakdown = bonus === 'absent' ? { ...rest, culture } : { ...rest, bonus_equity: bonus, culture };
    const scoreDetail = { ...AI, breakdown, ...(from !== undefined && { bonusEquityFrom: from }) };
    // The tile is what the API stores for this breakdown: the AI's 7, 6, 10, 3 and 6 average 32 / 5 = 6.4 when the row has no
    // value, and a stated 8.4 makes six criteria average 40.4 / 6 = 6.7. Every call site below passes 8.4 or nothing, and the
    // sweep at the end of the file reddens on any other number.
    return detail(1, { score: typeof bonus === 'number' ? 6.7 : 6.4, scoreDetail });
  };
  const HOSTILE = '<script>alert(1)</script> $5 | a\nb';

  it('scored: the AI value on the bar, and what it was read from as plain text', async () => {
    await open(be(8.4, HOSTILE));
    const r = row('Bonus & equity');
    expect(r.textContent).toBe(`Bonus & equity8.4AI read: ${HOSTILE}`);
    expect(r.querySelector('script')).toBeNull();
    expect(slider('Bonus & equity').value).toBe('8.4'); // the bar starts where the AI's value is
    expect(within(r).queryByRole('button', { name: 'Re-score' })).toBeNull();
  });

  it('scored with no source: the value and no hint', async () => {
    await open(be(8.4, null));
    expect(row('Bonus & equity').textContent).toBe('Bonus & equity8.4');
  });

  it('not stated (null): an italic "not stated" where the AI\'s rate goes, an empty bar to drag, and no number', async () => {
    await open(be(null));
    const r = row('Bonus & equity');
    expect(r.textContent).toBe('Bonus & equitynot stated'); // unrated: just the word, no note line
    expect(r.querySelector('.italic')?.textContent).toBe('not stated');
    expect(slider('Bonus & equity').value).toBe('0'); // an empty, draggable bar: the post says nothing
    expect(slider('Bonus & equity').style.backgroundImage).toBe(''); // no fill, so no band colour
    expect(within(r).queryByRole('button', { name: 'Re-score' })).toBeNull();
  });

  it('absent (scored before the row existed): "not scored yet", a note, and Re-score runs the single-job score run', async () => {
    await open(be('absent'));
    const r = row('Bonus & equity');
    expect(r.textContent).toBe('Bonus & equitynot scored yetScored before this row existed. Re-score');
    fireEvent.click(within(r).getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(runs).toEqual([{ kind: 'score' }]));
  });

  it('Re-score reads "Re-scoring…" and is disabled while the run is out, then "Re-score" again', async () => {
    await open(be('absent'));
    const h = hold();
    server.use(http.post('*/api/jobs/:id/run', async () => { await h.gate; return HttpResponse.json({}); }));
    fireEvent.click(within(row('Bonus & equity')).getByRole('button', { name: 'Re-score' }));
    const b = await within(row('Bonus & equity')).findByRole('button', { name: 'Re-scoring…' });
    expect(b.getAttribute('aria-disabled') ?? String((b as HTMLButtonElement).disabled)).toBe('true');
    h.open();
    await within(row('Bonus & equity')).findByRole('button', { name: 'Re-score' });
  });

  it('not stated: the bar names the visible word, not "no score yet"', async () => {
    await open(be(null));
    expect(slider('Bonus & equity').getAttribute('aria-label')).toBe('Bonus & equity: not stated. Rate Bonus & equity yourself');
  });

  it('Re-score is hidden while a score run is in progress, and the rest of the note stays', async () => {
    const { culture, ...rest } = AI.breakdown!;
    await open(detail(1, { score: 6.4, progress: { step: 4, label: 'x' }, scoreDetail: { ...AI, breakdown: { ...rest, culture } } }));
    expect(within(row('Bonus & equity')).queryByRole('button', { name: /Re-scor/ })).toBeNull();
    expect(row('Bonus & equity').textContent).toContain('Scored before this row existed.');
  });

  it('rated with no AI value, the note adds that your rating counts against the AI overall', async () => {
    await open(be('absent'));
    drag('Bonus & equity', '6');
    await waitFor(() => expect(row('Bonus & equity').textContent).toBe('Bonus & equitynot scored yet6.0Scored before this row existed. Re-score Your rating counts against the AI overall until then.'));
    cleanup();
    await open(be(null));
    drag('Bonus & equity', '6');
    await waitFor(() => expect(row('Bonus & equity').textContent).toBe('Bonus & equitynot stated6.0Not stated in the post, so the AI left it out. Your rating counts against the AI overall.'));
  });

  it('a scored row rated by you gets no counts-against sentence', async () => {
    await open(be(8.4, 'post: bonus'));
    drag('Bonus & equity', '6');
    await waitFor(() => expect(row('Bonus & equity').textContent).toBe('Bonus & equityAI 8.46.0AI read: post: bonus'));
    expect(row('Bonus & equity').textContent).not.toContain('counts against');
  });

  it.each([['scored', 8.4, 'AI 8.4'], ['not stated', null, ''], ['not scored yet', 'absent', '']] as const)('%s: rating it works, the bar holds it, and only the AI value is struck', async (_n, v, struck) => {
    await open(be(v, 'post: bonus'));
    drag('Bonus & equity', '6');
    // One wait for the whole picture, not a wait on the control alone: fireEvent.change writes the DOM value before React
    // re-renders, and between the save landing and the job refetching the row shows neither the rating nor the AI's, so every
    // assertion has to hold on the same render. A row the AI gave nothing for has no value to strike, in any render.
    await waitFor(() => {
      expect(puts).toEqual([{ bonus_equity: 6 }]);
      expect(row('Bonus & equity').querySelector('b')?.textContent).toBe('6.0');
      expect(slider('Bonus & equity').value).toBe('6');
      expect(row('Bonus & equity').querySelector('s')?.textContent ?? '').toBe(struck);
    });
  });

  it('the label is one element with no truncation, in a 98px label column', async () => {
    await open(be(8.4));
    const label = row('Bonus & equity').firstElementChild as HTMLElement;
    expect(label.textContent).toBe('Bonus & equity');
    expect(label.className).not.toMatch(/truncate|line-clamp|overflow/);
    expect(screen.getByRole('list', { name: 'Fit breakdown' }).className).toContain('grid-cols-[98px_');
  });

  it('no breakdown at all: the row reads – like the others, with no note and no Re-score', async () => {
    await open(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(row('Bonus & equity').textContent).toBe('Bonus & equity–');
  });
});

// Invariant 10: the tile reads the score the server computed and the box computes its own from the same breakdown, so the two must
// average with the weights the detail response carries. At the default all-1 weights they already agree and nothing below would be
// observable, so every arm carries weights the plain mean cannot reach.
describe('the weights the overall box computes with', () => {
  // pay and culture each count double: AI's 7, 6, 10 and yours pay 2, culture 8 make 43 / 7 = 6.1, where the plain mean is 33 / 5 = 6.6.
  const W = { ...DEFAULT_WEIGHTS, pay: 2, culture: 2 };
  const weighted = (o: Partial<JobDetail> = {}) => detail(1, { score: 6.1, ratedByYou: 2, yourScores: { pay: 2, culture: 8 }, scoreDetail: AI, scoreWeights: W, ...o });
  const tile = () => screen.getByTestId('score').textContent;

  it('the tile and the box show the same number, the AI value struck and the caption naming the weights', async () => {
    await open(weighted());
    expect(tile()).toBe('6.1'); // some rated: the tile carries no word
    expect(within(overall()).getByText('6.1')).toBeTruthy();
    // The struck value is the AI's weighted average under these weights: 7+6+10+3×2+6×2 = 41 / 7 = 5.9, not the plain mean's 6.4.
    expect(within(overall()).getByText('AI 5.9').tagName).toBe('S');
    expect(within(overall()).getByText("The weighted average of the scores below. Yours replace the AI's for the ones you rated.")).toBeTruthy();
  });

  it('an absent scoreWeights is all 1, not "no weights": the plain mean, and no "weighted" in the caption', async () => {
    const { scoreWeights: _w, ...plain } = weighted({ score: 6.6 }); // the same job with the field deleted
    await open(plain);
    expect(tile()).toBe('6.6');
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    expect(within(overall()).getByText("The average of the scores below. Yours replace the AI's for the ones you rated.")).toBeTruthy();
  });

  it('a save recomputes the tile the API would store with the same weights, and the box agrees', async () => {
    await open(weighted());
    drag('Skills', '9'); // 9, 6, 10 and yours pay 2, culture 8: 45 / 7 = 6.4
    await waitFor(() => expect(tile()).toBe('6.4'));
    expect(within(overall()).getByText('6.4')).toBeTruthy();
  });

  it('a failed overall Set names what the box shows under the weights: the AI\'s own when the weighted mean is it', async () => {
    // pay counted three times and nothing else counted: the box shows 5.0, which is the AI's 5.0, so the alert points at the AI's.
    // Without the weights the box would read 21 / 5 = 4.2 and the alert would point above a box that strikes nothing.
    replies = [{ status: 500 }];
    await open(detail(1, { score: 5, scoreDetail: { ...AI, score: 5, breakdown: { skills: 4, level: 4, location: 4, pay: 5, culture: 4 } }, scoreWeights: { ...DEFAULT_WEIGHTS, pay: 3, skills: 0, level: 0, location: 0, bonus_equity: 0, culture: 0 } }));
    enter(editOverall(copy.yours.setOverall, '9'));
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save your 9 for Overall: it did not go through. The AI's score shows until it saves.");
  });
});

// Invariant 10 across the whole file, not one fixture: every shape whose stored score the formula change moved, rendered and read.
// The tile is the score the API returns and the box computes its own in the browser, so a literal that is not that number shows
// here whichever fixture it belongs to. The rows are the named consts above, not copies of them.
describe('the tile and the box read the same number in every fixture the formula change moved', () => {
  const tileNumber = () => (screen.getByTestId('score').textContent ?? '').replace(/(fit|yours)$/, '');
  it.each([
    ['a rating equal to the AI\'s', noTick],
    ['a value equal to the AI\'s clears yours', clearsYours],
    ['criteria rated', partly],
    ['a dealbreaker hit', dealbreaker],
    ['nothing left to clear', nothingToClear],
    ['a hand job with one rating', handRated],
  ])('%s: the tile reads the number the box computes', async (_, fixture) => {
    await open(fixture());
    expect(within(overall()).getByText(tileNumber())).toBeTruthy();
  });
});

// ui-spec :9: the box shows the "yours" badge when all six are rated. The gate is the rated count (eff.rated), not eff.yours:
// the user-set-overall path returns yours: true with nothing rated (your-scores.ts:103), so an overall-only rating would show it.
describe('the box\'s "yours" badge', () => {
  // All six rated: yours 6, 5, 6, 7, 4, 6 make 34 / 6 = 5.7, the all-rated caption's count.
  const allSix = () => detail(1, { score: 5.7, ratedByYou: 6, scoreYours: true, yourScores: { skills: 6, level: 5, location: 6, pay: 7, bonus_equity: 4, culture: 6 }, scoreDetail: AI });
  it('all six rated: the badge shows beside the all-rated caption', async () => {
    await open(allSix());
    expect(within(overall()).getByText(copy.yours.badge)).toBeTruthy();
    expect(within(overall()).getByText('The average of your six scores.')).toBeTruthy();
  });
  it('an overall of yours with nothing rated: no badge, though the box shows your number', async () => {
    // eff.yours is true here (your-scores.ts:103) and the rated count is 0: the badge gate is the count, not eff.yours.
    await open(detail(1, { score: 8, ratedByYou: 1, yourScores: { overall: 8 }, scoreDetail: AI }));
    expect(within(overall()).getByText('8.0')).toBeTruthy();
    expect(within(overall()).queryByText(copy.yours.badge)).toBeNull();
  });
  it('two of six rated: no badge', async () => {
    await open(partly());
    expect(within(overall()).queryByText(copy.yours.badge)).toBeNull();
  });
  it('saving the overall while all six are rated: "saving…" stands in for the badge while the save is out, and the badge shows once it lands', async () => {
    // The box's own save: its pending state is what stands in (a row's save pends that row's mutation, not this one).
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(allSix());
    enter(editOverall(copy.yours.setOverall, '9'));
    await waitFor(() => expect(within(overall()).getByText(copy.yours.savingBadge)).toBeTruthy());
    expect(within(overall()).queryByText(copy.yours.badge)).toBeNull(); // all six rated, but "saving…" stands in
    h.open();
    await waitFor(() => expect(within(overall()).getByText(copy.yours.badge)).toBeTruthy());
    expect(within(overall()).queryByText(copy.yours.savingBadge)).toBeNull();
  });
});

// Task 10: the row's fifth column. The toggle and its own save — its own mutation, its own copy, and the note the row stores.
describe('the note toggle', () => {
  // Pay carries a stored note: the indicator is filled and the editor opens with the text.
  const noted = () => detail(1, { score: 6.6, ratedByYou: 2, yourScores: { pay: 2, culture: 8 }, scoreDetail: AI, yourNotes: { pay: 'paid well' } });
  /** The row's toggle: the fifth column's icon button, named for what pressing it does. */
  const noteBtn = (label: string) => within(row(label)).getByRole('button', { name: new RegExp(`note on ${label}$`) }) as HTMLButtonElement;
  const noteBtns = () => rows().map((r) => within(r).getByRole('button', { name: /note on/ }) as HTMLButtonElement);
  /** The icon's fill: `currentColor` (filled) once a note is stored, `none` (the outline) otherwise. */
  const fills = () => noteBtns().map((b) => b.querySelector('svg')?.getAttribute('fill'));
  const noteBox = (label: string) => screen.getByRole('textbox', { name: `Note on ${label}` }) as HTMLTextAreaElement;
  const openNote = (label: string) => { fireEvent.click(noteBtn(label)); return noteBox(label); };
  const typeNote = (label: string, text: string) => { const b = openNote(label); fireEvent.change(b, { target: { value: text } }); return b; };

  it('the toggle opens a note line under the row: an optional textarea, empty when there is no note', async () => {
    await open(partly());
    expect(noteBtn('Pay').getAttribute('aria-expanded')).toBe('false');
    const box = openNote('Pay');
    expect([box.tagName, box.value, box.getAttribute('placeholder')]).toEqual(['TEXTAREA', '', 'Optional note: why this score']);
    expect(box.closest('li')).toBe(row('Pay')); // the line is under its own row
    expect(noteBtn('Pay').getAttribute('aria-expanded')).toBe('true');
    await settle(30);
    expect(puts).toEqual([]); // opening writes nothing
  });

  it('the indicator is filled on the row whose note is stored, and the outline on every other', async () => {
    await open(noted());
    // Skills, Level, Location, Pay, Bonus & equity, Culture.
    expect(fills()).toEqual(['none', 'none', 'none', 'currentColor', 'none', 'none']);
    expect(noteBtn('Pay').getAttribute('aria-label')).toBe('Edit your note on Pay');
    expect(noteBtn('Skills').getAttribute('aria-label')).toBe('Add a note on Skills');
  });

  it('a job with no yourNotes field at all: every indicator is the outline, every name "Add"', async () => {
    await open(partly()); // `detail()` carries no yourNotes, so the optional field reads as none rather than throwing
    expect(fills()).toEqual(Array(6).fill('none'));
    expect(noteBtns().map((b) => b.getAttribute('aria-label'))).toEqual(['Add a note on Skills', 'Add a note on Level', 'Add a note on Location', 'Add a note on Pay', 'Add a note on Bonus & equity', 'Add a note on Culture']);
  });

  it('saving a note sends the note map and no rating key, fills the indicator, and leaves the score alone', async () => {
    await open(partly());
    const box = typeNote('Pay', 'paid well, senior scope');
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'paid well, senior scope' } }]));
    expect(Object.keys(puts[0] as object)).toEqual(['note']); // no rating key beside it
    expect(within(overall()).getByText('6.6')).toBeTruthy(); // the note row is invisible to the average
    await waitFor(() => expect(fills()[3]).toBe('currentColor'));
  });

  it('a failed note save shows the note error under the row, keeps what was typed, and toasts nothing', async () => {
    replies = [{ status: 500 }];
    await open(partly());
    const box = typeNote('Pay', 'paid well');
    enter(box);
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.noteError('Pay'));
    // The line keeps its text, so "Enter again" retries it (§9's overriding intent); the toast is the unmounted row's signal, not this one.
    expect(screen.getByRole('textbox', { name: 'Note on Pay' })).toBe(box);
    expect(box.value).toBe('paid well');
    expect(toast.error).not.toHaveBeenCalled();
  });

  // A3: main's per-field convention (93c118456) — the note field is described by its error and marked invalid only when the
  // server refused the note itself. The 500 arm is the control that says the probe reports a miss (a 5xx is not a refusal).
  it('a failed note save describes the field by its error but marks it invalid only when the note was refused', async () => {
    replies = [{ status: 500 }]; // the server failed; it did not refuse the note's content
    await open(partly());
    enter(typeNote('Pay', 'paid well'));
    const alert = await screen.findByRole('alert');
    expect(alert.id).toBeTruthy(); // the error is named, so the field can point at it
    expect(noteBox('Pay').getAttribute('aria-describedby')).toBe(alert.id); // described by it
    expect(noteBox('Pay').hasAttribute('aria-invalid')).toBe(false); // a 5xx is not a refusal of the note
  });

  it('a note the server refused is marked invalid and described by the error', async () => {
    replies = [{ status: 400 }]; // the server refused the note
    await open(partly());
    enter(typeNote('Pay', 'paid well'));
    const alert = await screen.findByRole('alert');
    expect(noteBox('Pay').getAttribute('aria-invalid')).toBe('true'); // the field that was refused
    expect(noteBox('Pay').getAttribute('aria-describedby')).toBe(alert.id); // described by it
  });

  it('a note saving shows the note copy, not the score copy and not the rating badge', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    const box = typeNote('Pay', 'paid well');
    enter(box);
    await waitFor(() => expect(saving().map((e) => e.textContent)).toEqual([copy.yours.noteSaving('Pay')]));
    expect(screen.queryByText(copy.yours.saving('Pay'))).toBeNull(); // not "Saving your Pay score…"
    expect(screen.queryByText(copy.yours.savingBadge)).toBeNull(); // and no "saving…" badge: a note is not a rating
    h.open();
    await waitFor(() => expect(saving()).toEqual([]));
  });

  it('clearing a stored note empties the indicator', async () => {
    await open(noted());
    const box = openNote('Pay');
    expect(box.value).toBe('paid well'); // the editor opens with the stored note
    fireEvent.change(box, { target: { value: '' } });
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ note: { pay: '' } }]));
    await waitFor(() => expect(fills()[3]).toBe('none'));
    expect(noteBtn('Pay').getAttribute('aria-label')).toBe('Add a note on Pay');
  });

  // Only a changed text is sent: opening the line and closing it again writes nothing, and cannot clear a stored note.
  it('closing the line without changing the text sends nothing; Escape cancels it the same way', async () => {
    await open(noted());
    fireEvent.click(noteBtn('Pay'));
    fireEvent.click(noteBtn('Pay')); // closed again, nothing typed
    await settle(30);
    expect(puts).toEqual([]);
    expect(fills()[3]).toBe('currentColor'); // the stored note is untouched
    fireEvent.click(noteBtn('Pay'));
    fireEvent.keyDown(noteBox('Pay'), { key: 'Escape' });
    await settle(30);
    expect(puts).toEqual([]);
    expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull();
    expect(document.activeElement).toBe(noteBtn('Pay')); // the button that opened the box takes focus back
    expect(onClose).not.toHaveBeenCalled(); // the box owns the Escape; the panel stayed open
  });

  it('leaving the row saves the note and closes the line', async () => {
    await open(partly());
    const box = typeNote('Pay', 'senior scope');
    box.blur(); // focus left the row: the note is saved and the line closes
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'senior scope' } }]));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull());
  });

  // The ui-spec: "Enter or leaving saves it". A textarea never submits the form on Enter (the browser inserts a newline), so the
  // line's keydown carries the save. jsdom does not implement the newline, so these arms assert on whether the save fired, not the text.
  it('Enter on the note line saves it, closes the line, and gives focus back to the toggle', async () => {
    await open(partly());
    const box = typeNote('Pay', 'senior scope');
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'senior scope' } }]));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull());
    expect(document.activeElement).toBe(noteBtn('Pay')); // the toggle that opened the line takes focus back, so Enter again retries it
  });

  it('Shift+Enter keeps the line open with its text, unsent', async () => {
    await open(partly());
    const box = typeNote('Pay', 'senior scope');
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    await settle(30);
    expect(puts).toEqual([]); // Shift+Enter is the newline, not the save
    expect(screen.getByRole('textbox', { name: 'Note on Pay' })).toBe(box); // the line is still open
  });

  // The guard the chat input carries (chat/SideChat.tsx): Enter that confirms an IME candidate is not a save, so a Japanese or
  // Chinese user confirming a candidate does not send the pre-composition text. Escape stays unguarded - it cancels the line.
  it('Enter that is still composing does not save; the plain Enter after it does', async () => {
    await open(partly());
    const box = typeNote('Pay', 'senior scope');
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    await settle(30);
    expect(puts).toEqual([]); // the candidate was confirmed, not the note sent
    expect(screen.getByRole('textbox', { name: 'Note on Pay' })).toBe(box); // the line is still open
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'senior scope' } }]));
  });

  it('focus moving to the toggle inside the row saves nothing and closes nothing; pressing it does', async () => {
    await open(partly());
    const box = typeNote('Pay', 'senior scope');
    noteBtn('Pay').focus(); // inside the row: the line stays and nothing is sent yet
    expect(screen.getByRole('textbox', { name: 'Note on Pay' })).toBe(box);
    expect(puts).toEqual([]);
    fireEvent.click(noteBtn('Pay'));
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'senior scope' } }])); // one send, not two
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull());
  });

  // The row unmounts when Why collapses or the sheet closes, so a save failing after that has nowhere to show its line.
  it('a note save failing after Why collapsed toasts what failed, on which job, and that nothing changed', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    await open(partly());
    const box = typeNote('Pay', 'paid well');
    enter(box);
    await waitFor(() => expect(puts).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /^Why / }));
    expect(screen.queryByRole('list', { name: 'Fit breakdown' })).toBeNull();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.yours.lostNoteError('Pay', jobInSentence(detail(1))), { id: 'note-1-pay' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  // A1: a note lives only on the job's detail, so a note-only save invalidates just that job — not the list, not the feed. The
  // rating arm is the control that says this probe can report the 'jobs' and 'activity' refetches at all, so the note arm's missing
  // 'jobs' is a real result and not a probe that cannot see them.
  it('a note save refetches only the open job, not the list or the feed; a rating save refetches all three', async () => {
    const refetched = async (save: () => void) => {
      serve(partly());
      const qc = testQueryClient();
      const inv = vi.spyOn(qc, 'invalidateQueries');
      const { unmount } = render(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={onClose} /></QueryClientProvider>);
      await screen.findByRole('button', { name: 'Close' });
      inv.mockClear();
      save();
      await waitFor(() => expect(puts.length).toBeGreaterThan(0));
      await settle(30);
      // Read before mockRestore, which resets the calls it has recorded.
      const keys = [...new Set(inv.mock.calls.map((c) => (c[0] as { queryKey: string[] }).queryKey[0]))];
      unmount();
      inv.mockRestore();
      return keys;
    };
    const note = () => { const b = typeNote('Pay', 'paid well'); enter(b); };
    expect(await refetched(note)).toEqual(['job']); // the list payload is byte-identical after a note, so it is not refetched
    expect(await refetched(() => drag('Pay', '4'))).toEqual(['jobs', 'job', 'activity']);
  });

  // Fix round 1: a failed note keeps its text (ui-spec: the note's text kept). Escape closes the line, so reopening has to bring the
  // text that failed back, not the stored one - otherwise the retry resends what the server already has and the user's words are gone.
  it('a failed note reopens with the text that failed, and Enter resends it', async () => {
    replies = [{ status: 500 }];
    await open(noted()); // Pay already carries 'paid well', so the failed text is distinguishable from the stored one
    const box = typeNote('Pay', 'paid better, senior scope');
    enter(box);
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.noteError('Pay'));
    fireEvent.keyDown(box, { key: 'Escape' }); // cancelled: the line closes, the alert stays
    await settle(30);
    expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull();
    expect(puts).toHaveLength(1); // cancelling sent nothing more
    const again = openNote('Pay');
    expect(again.value).toBe('paid better, senior scope'); // what failed, not the stored 'paid well'
    enter(again);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ note: { pay: 'paid better, senior scope' } }); // Enter again resends it, and this time it lands
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  // Determination 9 (rule 7): hostile note text - a space, a newline, `$`, `|`, `[`, `*` and a leading `-`, the API's own fixture
  // in jobs.service.spec.ts. The API proves the round trip over the wire; nothing on the web side proved it before this arm.
  it('hostile note text goes out as typed and comes back as stored', async () => {
    const HOSTILE = 'a $b | c [d] * e -f\nsecond line';
    await open(partly());
    const box = typeNote('Pay', HOSTILE);
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ note: { pay: HOSTILE } }])); // byte for byte on the wire: nothing trimmed, normalised or escaped
    await waitFor(() => expect(fills()[3]).toBe('currentColor'));
    const again = openNote('Pay');
    expect([again.tagName, again.value]).toEqual(['TEXTAREA', HOSTILE]); // and what came back is what went out, newline intact
    expect(noteBtn('Pay').getAttribute('aria-label')).toBe('Edit your note on Pay'); // the text did not leak into the name
  });

  // Determination 8 (rule 6): six rows each carrying a note, so a failure on one row is seen not to touch the other five, and the
  // lost-sibling toast is seen to name the row that was unmounted rather than one that survived.
  it('a note failing on one row leaves the other five alone, and the toast names the row that was unmounted', async () => {
    const labels = ['Skills', 'Level', 'Location', 'Pay', 'Bonus & equity', 'Culture'];
    const six = () => detail(1, { score: 6.6, ratedByYou: 2, yourScores: { pay: 2, culture: 8 }, scoreDetail: AI, yourNotes: { skills: 'the team', level: 'senior scope', location: 'remote', pay: 'paid well', bonus_equity: 'a bonus', culture: 'the team looks fine' } });
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    await open(six());
    expect(fills()).toEqual(Array(6).fill('currentColor')); // the fixture really is six noted rows
    const box = typeNote('Pay', 'paid better');
    enter(box);
    await waitFor(() => expect(puts).toHaveLength(1));
    h.open();
    // One row failed: its own alert under its own row, and nothing on the other five - no alert, no editor, no moved indicator.
    expect((await within(row('Pay')).findByRole('alert')).textContent).toBe(copy.yours.noteError('Pay'));
    expect(rows().filter((r) => r !== row('Pay')).some((r) => within(r).queryByRole('alert') || within(r).queryByRole('textbox'))).toBe(false);
    expect(fills()).toEqual(Array(6).fill('currentColor')); // Pay's stored note is still stored: the save did not land
    expect(noteBtns().map((b) => b.getAttribute('aria-label'))).toEqual(labels.map((l) => `Edit your note on ${l}`));
    expect(toast.error).not.toHaveBeenCalled(); // the row is mounted, so its own line says it and nothing is toasted
    // Pay's line is still open (a failure keeps it), and leaving the row saves - so Escape cancels it before another row is touched,
    // or clicking Skills' toggle would blur Pay's editor and resend what already failed.
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note on Pay' }), { key: 'Escape' });
    await settle(30);
    expect(puts).toHaveLength(1); // the cancel sent nothing

    // A second row, failing after the section collapsed: the toast names THAT row, once, and Pay's mounted failure toasted nothing.
    const h2 = hold();
    replies = [{ gate: h2.gate, status: 500 }];
    const box2 = typeNote('Skills', 'never mind');
    enter(box2);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ note: { skills: 'never mind' } }); // the second save is the second row's, not a resend of the first's
    fireEvent.click(screen.getByRole('button', { name: /^Why / }));
    expect(screen.queryByRole('list', { name: 'Fit breakdown' })).toBeNull(); // both rows are gone
    h2.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.yours.lostNoteError('Skills', jobInSentence(detail(1))), { id: 'note-1-skills' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  // Fix round 2, the re-review's P-K: a cleared note carries `''`, so a truthiness test on the reopen falls through to the stored
  // note - the editor comes back with the text the user just cleared, Enter sends nothing, and the retry is dead.
  it('a failed clear reopens with an empty editor, and Enter resends the clear', async () => {
    replies = [{ status: 500 }];
    await open(noted()); // Pay carries 'paid well', so the clear is distinguishable from what is stored
    const box = openNote('Pay');
    expect(box.value).toBe('paid well');
    fireEvent.change(box, { target: { value: '' } });
    enter(box);
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.noteError('Pay'));
    fireEvent.keyDown(box, { key: 'Escape' }); // cancelled: the line closes, the alert stays, the editor is gone
    await settle(30);
    expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull();
    expect(puts).toHaveLength(1); // the cancel sent nothing
    const again = openNote('Pay');
    expect(again.value).toBe(''); // the empty editor: what the user cleared, not the stored note
    enter(again);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ note: { pay: '' } }); // the clear, resent, and this time it lands
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull()); // the retry's success clears the alert
    await waitFor(() => expect(fills()[3]).toBe('none')); // and the indicator empties
  });

  // A whitespace-only note is stored as NULL, so a successful whitespace clear leaves `stored` "" and the last
  // send "   ". Showing `stored` is right there, and the `m.isError` conjunct is what keeps it right.
  it('a whitespace note that cleared successfully reopens empty, not with the whitespace', async () => {
    await open(noted());
    const box = openNote('Pay');
    fireEvent.change(box, { target: { value: '   ' } });
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ note: { pay: '   ' } }]));
    await waitFor(() => expect(fills()[3]).toBe('none')); // the server stored NULL, so no note is stored
    const again = openNote('Pay');
    expect(again.value).toBe(''); // not "   ": the whitespace never came back
  });
});

// Invariant 10 over every fixture this file puts on screen whose breakdown makes the box average criteria: the tile shows
// `d.score` to one decimal (ScoreTile.tsx:13,19) and the box shows effectiveScore(scoreDetail, yourScores, scoreWeights ??
// DEFAULT_WEIGHTS).score to one decimal, so a literal the box would not show is a fixture no arm can
// read both sides of. Without a breakdown the box reads the AI's own score, which backlog 24 did not move. Last in the file, so
// `built` is whole. ponytail: compared as shown, the rule the box itself uses to strike the AI's number, so a
// 5.04 tile beside a breakdown of 5s is not stale. Upgrade path: compare raw scores once no fixture rounds deliberately.
describe('the tile literal is the number the box computes, in every fixture with a breakdown', () => {
  const shown = (s: number | null) => (s == null ? null : Number(s.toFixed(1)));
  it('no fixture carries a tile the box would not show', () => {
    const stale = built
      .filter((d) => d.scoreDetail?.breakdown != null)
      .flatMap((d) => {
        const box = effectiveScore(d.scoreDetail, d.yourScores, d.scoreWeights ?? DEFAULT_WEIGHTS).score;
        return shown(d.score) === shown(box) ? [] : [JSON.stringify({ score: d.score, box, yourScores: d.yourScores, weights: d.scoreWeights ?? null, breakdown: d.scoreDetail?.breakdown })];
      });
    expect(stale).toEqual([]);
  });
});
