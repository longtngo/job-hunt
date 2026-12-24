import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, DEFAULT_WEIGHTS, effectiveScore, type BreakdownKey, type JobDetail, type ScoreOutput, type YourScores } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, renderWithClient, testQueryClient } from '../../test/fixtures';
import { jobInSentence } from '../../lib/format';
import { DetailSheet } from './DetailSheet';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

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
const list = () => screen.getByRole('list', { name: 'Score breakdown' });
const rows = () => within(list()).getAllByRole('listitem');
const row = (label: string) => rows().find((r) => r.firstElementChild?.textContent === label) as HTMLElement;
/** The row's locked bar, a picture. */
const picture = (label: string) => within(row(label)).getByTestId('bar');
/** The row's bar in Edit: the control that sets the rating, an accessible slider named for the criterion, both scores and what a drag does. */
const slider = (label: string) => within(row(label)).getByRole('slider') as HTMLInputElement;
const overall = () => screen.getByTestId('overall');
const saving = () => screen.queryAllByRole('status');
const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
const check = () => fireEvent.click(screen.getByRole('button', { name: 'Save scores' }));
const locked = () => screen.queryByRole('button', { name: 'Edit scores' }) != null && within(list()).queryAllByRole('slider').length === 0;
const openEditing = async (d: JobDetail) => { await open(d); edit(); };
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
/** Drags the row's bar to `value`, as a pointer does: the browser focuses the control as it is pressed. */
const drag = (label: string, value: number | string) => {
  const bar = slider(label);
  bar.focus();
  fireEvent.change(bar, { target: { value: String(value) } });
  return bar;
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

describe('locked (the default)', () => {
  it('partly yours: rows, the average caption and the struck AI overall', async () => {
    await open(partly());
    expect(rows().map((r) => r.textContent)).toEqual(['Skills7.0', 'Level6.0', 'Location10.0', 'PayAI 3.0Yours 2.0', 'Bonus and equitynot scored yetScored before this row existed. Re-score', 'CultureAI 6.0Yours 8.0']);
    // The AI's rate sits in its own column, struck once the criterion is rated; the bar carries the fill, banded by the shown value.
    expect(row('Pay').querySelector('s')?.textContent).toBe('AI 3.0');
    expect(row('Skills').querySelector('s')).toBeNull();
    expect(picture('Pay').style.backgroundImage).toContain('var(--lo) 20%');
    expect(picture('Skills').style.backgroundImage).toContain('var(--hi) 70%');
    // The five criteria with a value: AI's 7, 6, 10 and yours pay 2, culture 8 = 33 / 5 = 6.6.
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    // Invariant 5: the struck AI value is the AI's weighted average of its own criteria (32 / 5 = 6.4), never the model's separate 5.0.
    expect(within(overall()).getByText('AI 6.4').tagName).toBe('S');
    expect(within(overall()).getByText("The average of the scores below. Yours replace the AI's for the ones you rated.")).toBeTruthy();
  });

  it('the bars are pictures, not inputs: nothing to drag or focus, no ↺, no hint, no Back, no overall button', async () => {
    await open(partly());
    expect(within(list()).queryAllByRole('slider')).toEqual([]);
    expect(list().querySelectorAll('input, [tabindex]')).toHaveLength(0);
    expect(rows().map((r) => within(r).getByTestId('bar').getAttribute('aria-hidden'))).toEqual(Array(6).fill('true'));
    expect(within(list()).queryByRole('button', { name: /^Reset / })).toBeNull();
    expect(screen.queryByText(copy.yours.hint, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: copy.yours.back })).toBeNull();
    expect(within(overall()).queryByRole('button')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Score breakdown' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit scores' }).textContent).toBe('Edit scores');
    expect(screen.queryByRole('button', { name: 'Save scores' })).toBeNull();
  });

  it('only the AI: no struck overall, the AI caption, and empty bars the AI never stated', async () => {
    // No breakdown: no criterion has a value, so the box reads the AI's own score (kind 'ai').
    await openEditing(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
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
    it("shows the AI's own value struck beside the adjusted one, and the bar names both", async () => {
      await openEditing(moved([adj('pay', -1)]));
      const pay = row('Pay');
      expect(pay.textContent).toBe('PayBefore your ratings 4.03.0');
      expect(pay.querySelector('s')?.textContent).toBe('Before your ratings 4.0');
      expect(slider('Pay').getAttribute('aria-label')).toBe('Pay: AI 3.0, adjusted from 4.0 by your ratings. Set your own Pay score');
      // The bar shows the adjusted value: the AI's tick moved out of the bar into the AI column.
      expect(slider('Pay').style.backgroundImage).toContain('var(--lo) 30%');
      expect(row('Skills').querySelector('s')).toBeNull();
    });
    it('a net of 0 strikes nothing', async () => {
      await openEditing(moved([adj('pay', -1), adj('pay', 1, 2)]));
      expect(row('Pay').querySelector('s')).toBeNull();
      expect(slider('Pay').getAttribute('aria-label')).toBe('Pay: AI 3.0. Set your own Pay score');
    });
    it('two criteria moved: each struck with its own value', async () => {
      await open(moved([adj('pay', -1), adj('level', 0.5, 2)]));
      expect([row('Pay'), row('Level')].map((r) => r.querySelector('s')?.textContent)).toEqual(['Before your ratings 4.0', 'Before your ratings 5.5']);
    });
    it('your own score on it shows as yours, struck against the AI value shown', async () => {
      await open(moved([adj('pay', -1)], { score: 7, yourScores: { pay: 6 }, ratedByYou: 1 })); // your pay 6 for the AI's 3: 35 / 5 = 7
      expect(row('Pay').textContent).toBe('PayAI 3.0Yours 6.0');
    });
  });

  it('a rating equal to the AI value still strikes the AI value in its own column', async () => {
    await open(noTick()); // pay 3 is the AI's 3, saved: a rating, so the AI's value is struck beside it
    expect(row('Pay').textContent).toBe('PayAI 3.0Yours 3.0');
  });

  it('no AI score, a hand job: the hand line, Score it with AI, rows and the no-AI caption', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: 6, ratedByYou: 3, yourScores: { skills: 7, level: 6, pay: 5 } }));
    expect(screen.getByText(copy.yours.handNoAi, { exact: false })).toBeTruthy();
    expect(rows().map((r) => r.textContent)).toEqual(['Skills–Yours 7.0', 'Level–Yours 6.0', 'Location–', 'Pay–Yours 5.0', 'Bonus and equity–', 'Culture–']);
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
    expect(row('Skills').textContent).toBe('Skills–Yours 6.0');
  });

  it('no breakdown: every row reads –, and a rating there is set like any other', async () => {
    await openEditing(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(rows().map((r) => r.textContent)).toEqual(['Skills–', 'Level–', 'Location–', 'Pay–', 'Bonus and equity–', 'Culture–']);
    drag('Pay', '4');
    check();
    await waitFor(() => expect(puts).toEqual([{ pay: 4 }]));
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay–Yours 4.0'));
  });

  it('a job with no read shows no rows', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true, parse: null }));
    expect(screen.queryByRole('list', { name: 'Score breakdown' })).toBeNull();
    expect(screen.queryByTestId('overall')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit scores' })).toBeNull();
  });

  it('the dealbreaker line reads the same rated or not: the capped number is the score', async () => {
    await open(dealbreaker());
    expect(screen.getByText('Dealbreaker hit: on-call, crypto. The score is capped at 2.')).toBeTruthy();
    // The struck value is the AI's average under the same cap, so it reads 2.0 as well: the box shows 2.0 and strikes nothing.
    expect(within(overall()).getByText('2.0')).toBeTruthy();
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
    cleanup();
    await open(detail(1, { score: 2, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['on-call'] } }));
    expect(screen.getByText('Dealbreaker hit: on-call. The score is capped at 2.')).toBeTruthy();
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
});

describe('Edit mode', () => {
  it('every row is an accessible slider with a knob, stepping whole numbers 0-10, holding the shown value; the first takes focus', async () => {
    await openEditing(partly());
    const bars = rows().map((r) => within(r).getByRole('slider') as HTMLInputElement);
    expect(bars.map((b) => [b.min, b.max, b.step])).toEqual(Array(6).fill(['0', '10', '1']));
    // Yours where rated, the AI's otherwise, and empty where the AI stated nothing.
    expect(bars.map((b) => b.value)).toEqual(['7', '6', '10', '2', '0', '8']);
    expect(bars.every((b) => b.classList.contains('score-knob'))).toBe(true);
    expect(document.activeElement).toBe(bars[0]);
    expect(screen.queryByRole('button', { name: 'Edit scores' })).toBeNull();
    for (const name of ['Save scores', 'Cancel']) expect(screen.getByRole('button', { name }).textContent).toBe(name);
    expect(within(list()).getAllByRole('button', { name: /^Reset / }).map((b) => b.getAttribute('aria-label'))).toEqual(['Reset Pay', 'Reset Culture']);
    expect(screen.getByText(copy.yours.hint, { exact: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.yours.back })).toBeTruthy();
  });

  it('a drag past either end clamps to 10 and 0', async () => {
    await openEditing(detail(1, { score: 6.4, scoreDetail: AI }));
    drag('Skills', '12');
    expect(slider('Skills').value).toBe('10');
    drag('Level', '-3');
    check();
    await waitFor(() => expect(puts).toEqual([{ skills: 10, level: 0 }]));
  });

  // The fill follows the pointer on every `input` event; only the release (`change`) writes the draft, and neither sends.
  it('a drag paints the fill under the pointer and sends no request, released or not', async () => {
    await openEditing(detail(1, { score: 6.4, scoreDetail: AI }));
    const bar = slider('Skills');
    expect(bar.style.backgroundImage).toBe('linear-gradient(to right, var(--hi) 70%, transparent 70%)');
    fireEvent.input(bar, { target: { value: '4' } });
    expect(bar.style.backgroundImage).toBe('linear-gradient(to right, var(--mid) 40%, transparent 40%)');
    fireEvent.change(bar, { target: { value: '4' } });
    drag('Pay', '7');
    await settle(30);
    expect(puts).toEqual([]);
    expect(row('Skills').textContent).toBe('SkillsAI 7.0Yours 4.0');
  });

  it('the overall and its caption follow the draft', async () => {
    await openEditing(partly());
    drag('Skills', '9'); // 9, 6, 10, pay 2, culture 8 = 35 / 5
    expect(within(overall()).getByText('7.0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy.yours.back }));
    expect(within(overall()).getByText('6.4')).toBeTruthy();
    expect(within(overall()).getByText("The average of the AI's scores below.")).toBeTruthy();
  });

  it('check sends every changed criterion in ONE PUT and leaves Edit, focus back on the pencil', async () => {
    await openEditing(partly());
    drag('Skills', '9');
    drag('Level', '8');
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    expect(document.activeElement).toBe(slider('Pay')); // the ↺ went away under focus
    expect(puts).toEqual([]);
    check();
    await waitFor(() => expect(puts).toEqual([{ skills: 9, level: 8, pay: null }]));
    await waitFor(() => expect(locked()).toBe(true));
    expect(puts).toHaveLength(1);
    expect(row('Skills').textContent).toBe('SkillsAI 7.0Yours 9.0');
    expect(row('Pay').textContent).toBe('Pay3.0');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit scores' }));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('check with no changes just leaves Edit, sending nothing', async () => {
    await openEditing(partly());
    drag('Skills', '9');
    drag('Skills', '7'); // back to the AI's: no rating, as it was
    drag('Pay', '6');
    drag('Pay', '2'); // back to the saved one
    check();
    expect(locked()).toBe(true);
    await settle(30);
    expect(puts).toEqual([]);
  });

  it("a value equal to the AI's is no rating: it adds nothing, and clears yours when you have one", async () => {
    await openEditing(clearsYours());
    drag('Level', '6'); // the AI's, none of yours
    expect(row('Level').textContent).toBe('Level6.0');
    drag('Skills', '7'); // the AI's, over your 9
    check();
    await waitFor(() => expect(puts).toEqual([{ skills: null }]));
  });

  // A double click's second click (detail 2) lands on what the first put there.
  describe('a double click\'s second click does nothing', () => {
    it.each([[2, 'Yours 3.0'], [1, ''], [0, '']])('a ↺ click with detail %i', async (clicks, left) => {
      await openEditing(noTick());
      fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }), { detail: clicks });
      expect(row('Pay').textContent!.includes('Yours 3.0')).toBe(left !== '');
    });
    it('on the pencil: the Cancel that appears under it stays unpressed', async () => {
      await openEditing(noTick());
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }), { detail: 2 });
      expect(locked()).toBe(false);
    });
  });

  it("Back to the AI's scores only resets the draft; check saves it", async () => {
    await openEditing(partly());
    const link = screen.getByRole('button', { name: copy.yours.back });
    link.focus();
    fireEvent.click(link);
    expect(rows().map((r) => r.querySelector('b'))).toEqual(Array(6).fill(null));
    expect(screen.queryByRole('button', { name: copy.yours.back })).toBeNull();
    expect(document.activeElement).toBe(slider('Skills')); // not lost with the link
    await settle(30);
    expect(puts).toEqual([]);
    check();
    await waitFor(() => expect(puts).toEqual([{ pay: null, culture: null }]));
  });

  it.each([
    ['X', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])('%s discards the draft, sends nothing, keeps the panel and focuses the pencil', async (_, leave) => {
    await openEditing(partly());
    drag('Skills', '9');
    leave();
    expect(locked()).toBe(true);
    expect(row('Skills').textContent).toBe('Skills7.0');
    expect(within(overall()).getByText('6.6')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit scores' }));
    edit();
    expect(slider('Skills').value).toBe('7'); // the draft is gone, not hidden
    await settle(30);
    expect(puts).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Escape once locked closes the panel again', async () => {
    await openEditing(partly());
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape inside an open note box closes only the note', async () => {
    await openEditing(partly());
    drag('Skills', '9');
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Add a note on Pay' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note on Pay' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Note on Pay' })).toBeNull();
    expect(locked()).toBe(false);
    expect(slider('Skills').value).toBe('9');
    expect(onClose).not.toHaveBeenCalled();
  });

  const twoJobs = () => {
    serve(partly());
    server.use(http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json({ ...job, id: Number(params.id) })));
    const qc = testQueryClient();
    const sheet = (id: number | null) => <QueryClientProvider client={qc}><DetailSheet id={id} onClose={onClose} /></QueryClientProvider>;
    const { rerender } = render(sheet(1));
    return async (id: number | null) => {
      rerender(sheet(id));
      if (id == null) await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      else await screen.findByRole('list', { name: 'Score breakdown' });
    };
  };

  it.each([
    ['closing the sheet', [null, 1]],
    ['opening another job', [2, 1]],
  ])('an unsaved edit stays with its job: %s and back', async (_, ids) => {
    const go = twoJobs();
    await screen.findByRole('button', { name: 'Edit scores' });
    edit();
    drag('Skills', '9');
    for (const id of ids) await go(id);
    expect(slider('Skills').value).toBe('9');
    expect(document.activeElement).not.toBe(slider('Skills')); // a draft found waiting takes no focus
    await settle(30);
    expect(puts).toEqual([]);
    check();
    await waitFor(() => expect(puts).toEqual([{ skills: 9 }]));
  });

  it('an edit is its job\'s own: another job opens locked', async () => {
    const go = twoJobs();
    await screen.findByRole('button', { name: 'Edit scores' });
    edit();
    drag('Skills', '9');
    await go(2);
    expect(screen.getByRole('button', { name: 'Edit scores' })).toBeTruthy();
    expect(row('Skills').textContent).toBe('Skills7.0');
  });

  it.each([
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['Escape', () => fireEvent.keyDown(slider('Skills'), { key: 'Escape' })],
    ['Save', () => check()],
  ])('%s ends the edit: back on the job it is locked', async (_, end) => {
    const go = twoJobs();
    await screen.findByRole('button', { name: 'Edit scores' });
    edit();
    drag('Skills', '9');
    end();
    await screen.findByRole('button', { name: 'Edit scores' });
    await go(2);
    await go(1);
    expect(locked()).toBe(true);
  });

  it('while the save is out: check, X, the bars and ↺ take nothing, and a second press sends no second PUT', async () => {
    await openEditing(partly());
    const h = hold();
    replies = [{ gate: h.gate }];
    drag('Skills', '9');
    check();
    check();
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(['Save scores', 'Cancel'].map((name) => screen.getByRole('button', { name }).getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect([...list().querySelectorAll('input')].map((b) => b.hasAttribute('inert'))).toEqual(Array(6).fill(true));
    expect(within(list()).queryByRole('button', { name: /^Reset / })).toBeNull();
    expect(within(overall()).getByText('7.0')).toBeTruthy(); // the value being sent
    h.open();
    await waitFor(() => expect(locked()).toBe(true));
    expect(puts).toEqual([{ skills: 9 }]);
  });

  it('a failed save stays in Edit with the draft and an error; check sends it again', async () => {
    await openEditing(partly());
    replies = [{ status: 500 }];
    drag('Skills', '9');
    check();
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.saveError);
    expect(locked()).toBe(false);
    expect(slider('Skills').value).toBe('9');
    expect(within(overall()).getByText('7.0')).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
    check();
    await waitFor(() => expect(locked()).toBe(true));
    expect(puts).toEqual([{ skills: 9 }, { skills: 9 }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('X after a failed save takes the error with it', async () => {
    await openEditing(partly());
    replies = [{ status: 500 }];
    drag('Skills', '9');
    check();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();
    edit();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // The box unmounts with the panel (closed): a save failing after that says so in a toast.
  it.each([
    ['the panel closed', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])('a save failing after %s toasts that nothing changed, on which job', async (name, away) => {
    serve(partly());
    const qc = testQueryClient();
    const sheet = (id: number | null) => <QueryClientProvider client={qc}><DetailSheet id={id} onClose={onClose} /></QueryClientProvider>;
    const { rerender } = render(sheet(1));
    await screen.findByRole('button', { name: 'Edit scores' });
    edit();
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    drag('Skills', '9');
    check();
    await waitFor(() => expect(puts).toHaveLength(1));
    away();
    if (name === 'the panel closed') { expect(onClose).toHaveBeenCalled(); rerender(sheet(null)); }
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(`Couldn't save your scores on ${jobInSentence(detail(1))}: it did not go through. Nothing was changed.`, { id: 'scores-1' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('focus the user moved elsewhere while the save was out stays there', async () => {
    await openEditing(partly());
    const h = hold();
    replies = [{ gate: h.gate }];
    drag('Skills', '9');
    check();
    await waitFor(() => expect(puts).toHaveLength(1));
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    h.open();
    await waitFor(() => expect(locked()).toBe(true));
    expect(document.activeElement).toBe(close);
  });

  // A scroll that starts on a bar: input (the finger lands), pointercancel, then `change` on release. Where the bar cannot hold the
  // real value (an unstated score shows 0), putting it back is not enough: that `change` must be dropped.
  it('a cancelled touch on an unstated bar rates nothing, and the next adjustment counts', async () => {
    await openEditing(detail(1, { score: 6.4, scoreDetail: { ...AI, breakdown: { ...AI.breakdown!, bonus_equity: null } } }));
    const bar = slider('Bonus and equity');
    fireEvent.pointerDown(bar);
    fireEvent.input(bar, { target: { value: '3' } });
    fireEvent.pointerCancel(bar);
    expect(bar.value).toBe('0');
    fireEvent(bar, new Event('change', { bubbles: true }));
    expect(row('Bonus and equity').querySelector('b')).toBeNull();
    fireEvent.input(bar, { target: { value: '5' } });
    fireEvent(bar, new Event('change', { bubbles: true }));
    expect(row('Bonus and equity').querySelector('b')?.textContent).toBe('5.0');
  });

  // Where the panel cannot scroll there is no pointercancel: a finger that went mostly up or down is still no rating.
  const finger = (bar: HTMLElement, type: string, clientX: number, clientY: number, pointerType = 'touch') => fireEvent(bar, Object.assign(new Event(type, { bubbles: true }), { pointerType, clientX, clientY }));
  it.each([
    ['a finger going down', 'touch', 5, 60, null],
    ['a finger going up', 'touch', 5, -60, null],
    ['a finger going sideways', 'touch', 60, 20, '9.0'],
    ['a tap that wobbles', 'touch', 0, 8, '9.0'],
    ['a mouse ending far below', 'mouse', 5, 60, '9.0'],
  ])('%s, another row re-rendering mid-gesture', async (_, type, dx, dy, rated) => {
    await openEditing(detail(1, { score: 6.4, scoreDetail: AI }));
    const bar = slider('Skills');
    finger(bar, 'pointerdown', 100, 100, type);
    fireEvent.input(bar, { target: { value: '9' } });
    drag('Level', '2'); // the draft moves, so every row renders again while the finger is down
    finger(bar, 'pointerup', 100 + dx, 100 + dy, type);
    fireEvent(bar, new Event('change', { bubbles: true }));
    expect(row('Skills').querySelector('b')?.textContent ?? null).toBe(rated);
    expect(bar.value).toBe(rated == null ? '7' : '9');
  });

  // The bar steps in whole numbers, so chromium rounds the AI's 6.9 to 7 and would say 7 beside a cell reading 6.9; the bar's
  // aria-valuetext says the cell's number instead. jsdom does not round to the step, so only the text is asserted here.
  const at69 = () => detail(1, { score: 6.4, scoreDetail: { ...AI, breakdown: { skills: 6.9, level: 6, location: 10, pay: 3, culture: 6 } } }); // 31.9 / 5
  const says = (bar: HTMLElement, text: string) => expect(bar.getAttribute('aria-valuetext'), 'aria-valuetext').toBe(text);
  const reset = () => fireEvent.click(within(row('Skills')).getByRole('button', { name: 'Reset Skills' }));

  it("the bar says the cell's number, live through a gesture, and the PUT stays whole", async () => {
    await openEditing(at69());
    const bar = slider('Skills');
    says(bar, '6.9');
    fireEvent.input(bar, { target: { value: '8' } });
    says(bar, '8.0');
    expect(row('Skills').querySelector('b')).toBeNull(); // the draft has not moved yet
    fireEvent(bar, new Event('change', { bubbles: true }));
    says(bar, '8.0');
    expect(row('Skills').querySelector('b')?.textContent).toBe('8.0');
    check();
    await waitFor(() => expect(puts).toEqual([{ skills: 8 }]));
  });

  it('a touch that turns out to be a scroll puts the text back, cancelled or ending far down', async () => {
    await openEditing(at69());
    const bar = slider('Skills');
    for (const end of ['pointercancel', 'pointerup']) {
      finger(bar, 'pointerdown', 100, 100);
      fireEvent.input(bar, { target: { value: '3' } });
      says(bar, '3.0');
      finger(bar, end, 105, 160);
      says(bar, '6.9');
    }
  });

  it('a drag out and back ends with no change and leaves the cell\'s number; a real rating still lands', async () => {
    await openEditing(at69());
    const bar = slider('Skills');
    finger(bar, 'pointerdown', 100, 100, 'mouse');
    fireEvent.input(bar, { target: { value: '9' } });
    fireEvent.input(bar, { target: { value: '7' } });
    finger(bar, 'pointerup', 100, 100, 'mouse');
    says(bar, '6.9');
    expect(bar.style.backgroundImage).toContain(' 69%');
    finger(bar, 'pointerdown', 100, 100, 'mouse');
    fireEvent.input(bar, { target: { value: '8' } });
    finger(bar, 'pointerup', 130, 100, 'mouse');
    fireEvent(bar, new Event('change', { bubbles: true }));
    says(bar, '8.0');
    expect(row('Skills').querySelector('b')?.textContent).toBe('8.0');
    finger(bar, 'pointerdown', 100, 100, 'mouse');
    finger(bar, 'pointerup', 100, 100, 'mouse');
    says(bar, '8.0');
    expect(bar.style.backgroundImage).toContain(' 80%');
  });

  it.each([
    ['no breakdown', () => detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }), 'Skills', 'no score yet'],
    ['not stated', () => detail(1, { score: 6.4, scoreDetail: { ...AI, breakdown: { skills: 7, level: 6, location: 10, pay: 3, culture: 6, bonus_equity: null } } }), 'Bonus and equity', 'not stated'],
  ])('%s: a bar with no score says the words its row does, again after a cancelled drag', async (_, fixture, label, word) => {
    await openEditing(fixture());
    const bar = slider(label);
    says(bar, word);
    fireEvent.input(bar, { target: { value: '3' } });
    says(bar, '3.0');
    fireEvent.pointerCancel(bar);
    says(bar, word);
  });

  it('the text follows the cell through Reset, a failed save and Cancel', async () => {
    await openEditing(at69());
    drag('Skills', '8');
    says(slider('Skills'), '8.0');
    reset();
    says(slider('Skills'), '6.9');
    replies = [{ status: 500 }];
    drag('Skills', '9');
    check();
    await screen.findByRole('alert');
    says(slider('Skills'), '9.0'); // the draft stays on screen, so the text equals its cell
    expect(row('Skills').querySelector('b')?.textContent).toBe('9.0');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    edit();
    says(slider('Skills'), '6.9');
  });

  // A refetch can move the AI's score onto what you drafted: a value equal to the AI's is no rating at send time either.
  it.each([
    ['none of yours: nothing is sent', 'Skills', 'skills', '9', []],
    ['one of yours: it is cleared', 'Pay', 'pay', '5', [{ pay: null }]],
  ] as const)("the AI's score moving onto the draft, %s", async (_, label, k, v, sent) => {
    serve(partly());
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={onClose} /></QueryClientProvider>);
    await screen.findByRole('button', { name: 'Edit scores' });
    edit();
    drag(label, v);
    job = { ...job, scoreDetail: { ...AI, breakdown: { ...AI.breakdown!, [k]: Number(v) } } };
    await act(() => qc.invalidateQueries({ queryKey: ['job'] }));
    await settle(30);
    check();
    await waitFor(() => expect(locked()).toBe(true));
    expect(puts).toEqual(sent);
  });

  it('a note saves on its own while editing: its own PUT, the draft untouched', async () => {
    await openEditing(partly());
    drag('Skills', '9');
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Add a note on Pay' }));
    const box = screen.getByRole('textbox', { name: 'Note on Pay' });
    fireEvent.change(box, { target: { value: 'paid well' } });
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'paid well' } }]));
    expect(locked()).toBe(false);
    expect(slider('Skills').value).toBe('9');
  });
});

describe('review round 1', () => {
  // The visible number alone does not say which criterion, whose score or what a drag does: the bar carries the name.
  it('each bar is named by its criterion and both its scores; the struck value says it is the AI\'s', async () => {
    await openEditing(partly());
    expect(rows().map((r) => within(r).getByRole('slider').getAttribute('aria-label'))).toEqual([
      'Skills: AI 7.0. Set your own Skills score',
      'Level: AI 6.0. Set your own Level score',
      'Location: AI 10.0. Set your own Location score',
      'Pay: yours 2.0, AI 3.0. Change your Pay score',
      'Bonus and equity: not scored yet. Rate Bonus and equity yourself',
      'Culture: yours 8.0, AI 6.0. Change your Culture score',
    ]);
    expect(row('Pay').querySelector('s')?.textContent).toBe('AI 3.0');
    expect(row('Skills').querySelector('s')).toBeNull();
  });

  it('a hand job names its rated row without an AI value and its unrated one as unscored', async () => {
    await openEditing(handRated());
    expect(within(row('Skills')).getByRole('slider', { name: 'Skills: yours 7.0. Change your Skills score' })).toBeTruthy();
    expect(within(row('Pay')).getByRole('slider', { name: 'Pay: no score yet. Rate Pay yourself' })).toBeTruthy();
  });
});

// The sixth row (Bonus and equity): what the breakdown holds says which of three states it is in.
describe('the Bonus and equity row', () => {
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
    await openEditing(be(8.4, HOSTILE));
    const r = row('Bonus and equity');
    expect(r.textContent).toBe(`Bonus and equity8.4AI read: ${HOSTILE}`);
    expect(r.querySelector('script')).toBeNull();
    expect(slider('Bonus and equity').value).toBe('8.4'); // the bar starts where the AI's value is
    expect(within(r).queryByRole('button', { name: 'Re-score' })).toBeNull();
  });

  it('scored with no source: the value and no hint', async () => {
    await open(be(8.4, null));
    expect(row('Bonus and equity').textContent).toBe('Bonus and equity8.4');
  });

  it('not stated (null): an italic "not stated" where the AI\'s rate goes, an empty bar to drag, and no number', async () => {
    await openEditing(be(null));
    const r = row('Bonus and equity');
    expect(r.textContent).toBe('Bonus and equitynot stated'); // unrated: just the word, no note line
    expect(r.querySelector('.italic')?.textContent).toBe('not stated');
    expect(slider('Bonus and equity').value).toBe('0'); // an empty, draggable bar: the post says nothing
    expect(slider('Bonus and equity').style.backgroundImage).toBe(''); // no fill, so no band colour
    expect(within(r).queryByRole('button', { name: 'Re-score' })).toBeNull();
  });

  it('absent (scored before the row existed): "not scored yet", a note, and Re-score runs the single-job score run', async () => {
    await open(be('absent'));
    const r = row('Bonus and equity');
    expect(r.textContent).toBe('Bonus and equitynot scored yetScored before this row existed. Re-score');
    fireEvent.click(within(r).getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(runs).toEqual([{ kind: 'score' }]));
  });

  it('Re-score reads "Re-scoring…" and is disabled while the run is out, then "Re-score" again', async () => {
    await open(be('absent'));
    const h = hold();
    server.use(http.post('*/api/jobs/:id/run', async () => { await h.gate; return HttpResponse.json({}); }));
    fireEvent.click(within(row('Bonus and equity')).getByRole('button', { name: 'Re-score' }));
    const b = await within(row('Bonus and equity')).findByRole('button', { name: 'Re-scoring…' });
    expect(b.getAttribute('aria-disabled') ?? String((b as HTMLButtonElement).disabled)).toBe('true');
    h.open();
    await within(row('Bonus and equity')).findByRole('button', { name: 'Re-score' });
  });

  it('not stated: the bar names the visible word, not "no score yet"', async () => {
    await openEditing(be(null));
    expect(slider('Bonus and equity').getAttribute('aria-label')).toBe('Bonus and equity: not stated. Rate Bonus and equity yourself');
  });

  it('Re-score is hidden while a score run is in progress, and the rest of the note stays', async () => {
    const { culture, ...rest } = AI.breakdown!;
    await open(detail(1, { score: 6.4, progress: { step: 4, label: 'x' }, scoreDetail: { ...AI, breakdown: { ...rest, culture } } }));
    expect(within(row('Bonus and equity')).queryByRole('button', { name: /Re-scor/ })).toBeNull();
    expect(row('Bonus and equity').textContent).toContain('Scored before this row existed.');
  });

  it('rated with no AI value, the note adds that your rating counts against the AI overall', async () => {
    await openEditing(be('absent'));
    drag('Bonus and equity', '6');
    await waitFor(() => expect(row('Bonus and equity').textContent).toBe('Bonus and equitynot scored yetYours 6.0Scored before this row existed. Re-score Your rating counts against the AI overall until then.'));
    cleanup();
    await openEditing(be(null));
    drag('Bonus and equity', '6');
    await waitFor(() => expect(row('Bonus and equity').textContent).toBe('Bonus and equitynot statedYours 6.0Not stated in the post, so the AI left it out. Your rating counts against the AI overall.'));
  });

  it('a scored row rated by you gets no counts-against sentence', async () => {
    await openEditing(be(8.4, 'post: bonus'));
    drag('Bonus and equity', '6');
    await waitFor(() => expect(row('Bonus and equity').textContent).toBe('Bonus and equityAI 8.4Yours 6.0AI read: post: bonus'));
    expect(row('Bonus and equity').textContent).not.toContain('counts against');
  });

  it.each([['scored', 8.4, 'AI 8.4'], ['not stated', null, ''], ['not scored yet', 'absent', '']] as const)('%s: rating it works, the bar holds it, and only the AI value is struck', async (_n, v, struck) => {
    await openEditing(be(v, 'post: bonus'));
    drag('Bonus and equity', '6');
    // One wait for the whole picture, not a wait on the control alone: fireEvent.change writes the DOM value before React
    // re-renders, and between the save landing and the job refetching the row shows neither the rating nor the AI's, so every
    // assertion has to hold on the same render. A row the AI gave nothing for has no value to strike, in any render.
    await waitFor(() => {
      expect(row('Bonus and equity').querySelector('b')?.textContent).toBe('6.0');
      expect(slider('Bonus and equity').value).toBe('6');
      expect(row('Bonus and equity').querySelector('s')?.textContent ?? '').toBe(struck);
    });
    check();
    await waitFor(() => expect(puts).toEqual([{ bonus_equity: 6 }]));
  });

  it('the label is one element with no truncation, in an 8rem label column', async () => {
    await open(be(8.4));
    const label = row('Bonus and equity').firstElementChild as HTMLElement;
    expect(label.textContent).toBe('Bonus and equity');
    expect(label.className).not.toMatch(/truncate|line-clamp|overflow/);
    expect(screen.getByRole('list', { name: 'Score breakdown' }).className).toContain('grid-cols-[minmax(0,8rem)_');
  });

  it('no breakdown at all: the row reads – like the others, with no note and no Re-score', async () => {
    await open(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(row('Bonus and equity').textContent).toBe('Bonus and equity–');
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
    await openEditing(weighted());
    drag('Skills', '9'); // 9, 6, 10 and yours pay 2, culture 8: 45 / 7 = 6.4
    expect(within(overall()).getByText('6.4')).toBeTruthy(); // the draft, weighted
    expect(tile()).toBe('6.1');
    check();
    await waitFor(() => expect(tile()).toBe('6.4'));
    expect(within(overall()).getByText('6.4')).toBeTruthy();
  });
});

// Invariant 10 across the whole file, not one fixture: every shape whose stored score the formula change moved, rendered and read.
// The tile is the score the API returns and the box computes its own in the browser, so a literal that is not that number shows
// here whichever fixture it belongs to. The rows are the named consts above, not copies of them.
describe('the tile and the box read the same number in every fixture the formula change moved', () => {
  const tileNumber = () => (screen.getByTestId('score').textContent ?? '').replace(/(fit|yours)$/, '');
  it.each([
    ['a rating equal to the AI\'s', noTick],
    ['one criterion rated', clearsYours],
    ['criteria rated', partly],
    ['a dealbreaker hit', dealbreaker],
    ['nothing left to clear', nothingToClear],
    ['a hand job with one rating', handRated],
  ])('%s: the tile reads the number the box computes', async (_, fixture) => {
    await open(fixture());
    expect(within(overall()).getByText(tileNumber())).toBeTruthy();
  });
});

// ui-spec :9: the box shows the "yours" badge when all six are rated.
describe('the box\'s "yours" badge', () => {
  // All six rated: yours 6, 5, 6, 7, 4, 6 make 34 / 6 = 5.7, the all-rated caption's count.
  const allSix = () => detail(1, { score: 5.7, ratedByYou: 6, scoreYours: true, yourScores: { skills: 6, level: 5, location: 6, pay: 7, bonus_equity: 4, culture: 6 }, scoreDetail: AI });
  it('all six rated: the badge shows beside the all-rated caption', async () => {
    await open(allSix());
    expect(within(overall()).getByText(copy.yours.badge)).toBeTruthy();
    expect(within(overall()).getByText('The average of your six scores.')).toBeTruthy();
  });
  it('an overall left in history: neither the number nor the badge is its', async () => {
    await open(detail(1, { score: 6.4, yourScores: { overall: 8 }, scoreDetail: AI }));
    expect(within(overall()).getByText('6.4')).toBeTruthy();
    expect(within(overall()).queryByText(copy.yours.badge)).toBeNull();
  });
  it('two of six rated: no badge', async () => {
    await open(partly());
    expect(within(overall()).queryByText(copy.yours.badge)).toBeNull();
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
    // Skills, Level, Location, Pay, Bonus and equity, Culture.
    expect(fills()).toEqual(['none', 'none', 'none', 'currentColor', 'none', 'none']);
    expect(noteBtn('Pay').getAttribute('aria-label')).toBe('Edit your note on Pay');
    expect(noteBtn('Skills').getAttribute('aria-label')).toBe('Add a note on Skills');
  });

  it('a job with no yourNotes field at all: every indicator is the outline, every name "Add"', async () => {
    await open(partly()); // `detail()` carries no yourNotes, so the optional field reads as none rather than throwing
    expect(fills()).toEqual(Array(6).fill('none'));
    expect(noteBtns().map((b) => b.getAttribute('aria-label'))).toEqual(['Add a note on Skills', 'Add a note on Level', 'Add a note on Location', 'Add a note on Pay', 'Add a note on Bonus and equity', 'Add a note on Culture']);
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

  it('a note saving shows the note copy', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    const box = typeNote('Pay', 'paid well');
    enter(box);
    await waitFor(() => expect(saving().map((e) => e.textContent)).toEqual([copy.yours.noteSaving('Pay')]));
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

  // Browser Back takes the job away with the line still open, and no blur reaches React.
  it('the job going away with a note being typed saves it', async () => {
    await open(partly());
    typeNote('Pay', 'senior scope');
    cleanup();
    await waitFor(() => expect(puts).toEqual([{ note: { pay: 'senior scope' } }]));
  });

  it('a note already sent, cancelled or unchanged is not sent again when the job goes away', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(noted());
    typeNote('Pay', 'senior scope').blur();
    typeNote('Level', 'x');
    fireEvent.keyDown(noteBox('Level'), { key: 'Escape' });
    openNote('Skills'); // opened, nothing typed
    cleanup();
    await settle(50);
    h.open();
    await settle(30);
    expect(puts).toEqual([{ note: { pay: 'senior scope' } }]);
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

  // The row unmounts when the job's view closes, so a save failing after that has nowhere to show its line.
  it('a note save failing after the panel closed toasts what failed, on which job, and that nothing changed', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    await open(partly());
    const box = typeNote('Pay', 'paid well');
    enter(box);
    await waitFor(() => expect(puts).toHaveLength(1));
    cleanup(); // the panel closed: the rows are gone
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
    expect(await refetched(() => { edit(); drag('Pay', '4'); check(); })).toEqual(['jobs', 'job', 'activity']);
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
    const labels = ['Skills', 'Level', 'Location', 'Pay', 'Bonus and equity', 'Culture'];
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

    // A second row, failing after the panel closed: the toast names THAT row, once, and Pay's mounted failure toasted nothing.
    const h2 = hold();
    replies = [{ gate: h2.gate, status: 500 }];
    const box2 = typeNote('Skills', 'never mind');
    enter(box2);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ note: { skills: 'never mind' } }); // the second save is the second row's, not a resend of the first's
    cleanup(); // the panel closed: the rows are gone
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
