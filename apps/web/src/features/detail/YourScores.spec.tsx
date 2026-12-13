import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, effectiveScore, type JobDetail, type ScoreOutput, type YourScores } from '@jh/shared';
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
const serve = (d: JobDetail) => {
  job = d;
  server.use(
    http.get('*/api/jobs/:id', () => HttpResponse.json(job)),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.post('*/api/jobs/:id/run', async ({ request }) => { runs.push(await request.json()); return HttpResponse.json({}); }),
    http.put('*/api/jobs/:id/scores', async ({ request }) => {
      const body = (await request.json()) as Record<string, number | null>;
      puts.push(body);
      const r = replies.shift() ?? {};
      await r.gate;
      if (r.status && r.status >= 400) return HttpResponse.json({ message: 'boom' }, { status: r.status });
      const mine: YourScores = { ...job.yourScores };
      for (const [k, v] of Object.entries(body)) if (k === 'source') continue; else if (v == null) delete mine[k as keyof YourScores]; else mine[k as keyof YourScores] = v;
      const e = effectiveScore(job.scoreDetail, mine);
      job = { ...job, yourScores: mine, score: e.score, scoreYours: e.yours, ratedByYou: e.rated };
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
/** The row's button showing `text`: a value button is named for screen readers, not by its number. */
const shows = (r: HTMLElement, text: string) => within(r).getAllByRole('button').find((b) => b.textContent === text) as HTMLElement;
const overall = () => screen.getByTestId('overall');
/** The status lines but the Undo line, which is always there (empty until Back). */
const saving = () => screen.queryAllByRole('status').filter((e) => e.dataset.testid !== 'undo-line');
const partly = () => detail(1, { score: 5.2, ratedByYou: 2, yourScores: { pay: 2, culture: 8 }, scoreDetail: AI });
const typeIn = (name: string, value: string) => {
  const box = screen.getByRole('textbox', { name });
  fireEvent.change(box, { target: { value } });
  return box;
};
const edit = (label: string, value: string, opener?: string) => {
  const r = row(label);
  fireEvent.click(opener ? shows(r, opener) : within(r).getAllByRole('button')[0]);
  return typeIn(`Your ${label} score`, value);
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

  it('partly yours: rows, the recomputed caption and the struck AI overall', async () => {
    await open(partly());
    expect(rows().map((r) => r.textContent)).toEqual(['Skills7.0', 'Level6.0', 'Location10.0', 'PayAI 3.02yours', 'Bonus & equitynot scored yetScored before this row existed. Re-score', 'CultureAI 6.08yours']);
    expect(within(row('Skills')).getByRole('button', { name: 'Skills: AI 7.0. Set your own Skills score' }).title).toBe('Set your own Skills score');
    expect(within(row('Pay')).getByRole('button', { name: 'Reset Pay' })).toBeTruthy();
    // The tick marks the AI's value only on a row whose rating differs from it.
    expect((row('Pay').querySelector('[data-testid="aimark"]') as HTMLElement).style.left).toBe('30%');
    expect(row('Skills').querySelector('[data-testid="aimark"]')).toBeNull();
    expect((row('Pay').querySelector('[data-testid="bar"]') as HTMLElement).style.width).toBe('20%');
    expect((row('Pay').querySelector('[data-testid="bar"]') as HTMLElement).className).toMatch(/\bbg-lo\b/);
    expect(within(overall()).getByText('5.2')).toBeTruthy();
    expect(within(overall()).getByText('AI 5.0').tagName).toBe('S');
    expect(within(overall()).getByText('Recomputed: AI overall 5.0 + your changes (pay −1, culture +2) averaged over 6 criteria = 5.0 + 0.2 = 5.2.')).toBeTruthy();
    expect(screen.getByText(copy.yours.hint)).toBeTruthy();
  });

  describe("an overall equal to the AI's is no rating", () => {
    it('with none of yours: nothing is sent', async () => {
      await open(detail(1, { score: 5, scoreDetail: AI }));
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
      await open(detail(1, { score: 5, scoreDetail: AI }));
      enter(editOverall(copy.yours.setOverall, '6'));
      await waitFor(() => expect(puts).toEqual([{ overall: 6 }]));
    });
  });

  it('only the AI: no struck overall, the AI caption, no tick', async () => {
    await open(detail(1, { score: 5, scoreDetail: AI }));
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
    expect(within(overall()).getByText(copy.yours.captionAi)).toBeTruthy();
    expect(screen.queryByTestId('aimark')).toBeNull();
  });

  it('no struck AI overall when the shown overall reads the same as the AI one', async () => {
    // 5.04 + (pay 3 - 3) / 6 rounds to 5.0, which is the AI's 5.04 as shown.
    await open(detail(1, { score: 5, yourScores: { pay: 3 }, scoreDetail: { ...AI, score: 5.04 } }));
    expect(within(overall()).getByText('5.0')).toBeTruthy();
    expect(within(overall()).queryByText(/^AI /)).toBeNull();
  });

  describe('a criterion the learned preferences moved', () => {
    const adj = (criterion: 'pay' | 'level', delta: number, preferenceId = 1) => ({ criterion, delta, preferenceId, because: 'base over equity' });
    const moved = (adjustments: ReturnType<typeof adj>[], o: Partial<JobDetail> = {}) =>
      detail(1, { score: 5, scoreDetail: { ...AI, learned: { sent: [1, 2], runId: null, adjustments } }, ...o });
    it("shows the AI's own value struck beside the adjusted one, and names both", async () => {
      await open(moved([adj('pay', -1)]));
      const pay = row('Pay');
      expect(pay.textContent).toBe('PayBefore your ratings 4.03.0');
      expect(pay.querySelector('s')?.textContent).toBe('Before your ratings 4.0');
      expect(shows(pay, '3.0').getAttribute('aria-label')).toBe('Pay: AI 3.0, adjusted from 4.0 by your ratings. Set your own Pay score');
      // The bar shows the adjusted value, with no tick: the tick marks the AI's value under your own score.
      expect((pay.querySelector('[data-testid="bar"]') as HTMLElement).style.width).toBe('30%');
      expect(pay.querySelector('[data-testid="aimark"]')).toBeNull();
      expect(row('Skills').querySelector('s')).toBeNull();
    });
    it('a net of 0 strikes nothing', async () => {
      await open(moved([adj('pay', -1), adj('pay', 1, 2)]));
      expect(row('Pay').querySelector('s')).toBeNull();
      expect(shows(row('Pay'), '3.0').getAttribute('aria-label')).toBe('Pay: AI 3.0. Set your own Pay score');
    });
    it('two criteria moved: each struck with its own value', async () => {
      await open(moved([adj('pay', -1), adj('level', 0.5, 2)]));
      expect([row('Pay'), row('Level')].map((r) => r.querySelector('s')?.textContent)).toEqual(['Before your ratings 4.0', 'Before your ratings 5.5']);
    });
    it('your own score on it shows as yours, struck against the AI value shown', async () => {
      await open(moved([adj('pay', -1)], { yourScores: { pay: 6 }, ratedByYou: 1 }));
      expect(row('Pay').textContent).toBe('PayAI 3.06yours');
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

  // partly: AI 5.0, pay 2 (AI 3) and culture 8 (AI 6) make 5.2; skills 9 (AI 7) adds +2 / 6.
  it.each([
    ['one row', [['Skills', '9']], '5.5'],
    ['two rows, the second queued behind the first', [['Skills', '9'], ['Level', '8']], '5.8'],
    ['a reset', [['Pay', '↺']], '5.3'],
  ] as const)('while %s saves, the overall shows the score the pending ratings make', async (_n, sets, want) => {
    await open(partly());
    const h = hold();
    replies = sets.map(() => ({ gate: h.gate }));
    for (const [label, v] of sets) {
      if (v === '↺') fireEvent.click(within(row(label)).getByRole('button', { name: `Reset ${label}` }));
      else enter(edit(label, v));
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
    enter(edit('Skills', '9'));
    await screen.findByText(copy.yours.notSaved);
    expect(within(overall()).getByText('5.2')).toBeTruthy();
    // A held save for job 2, in its own scope, on the same client.
    const h = hold();
    void qc.getMutationCache().build(qc, { mutationFn: () => h.gate, scope: { id: 'scores-2' } }).execute({ skills: 0 });
    await settle(20);
    expect(within(overall()).getByText('5.2')).toBeTruthy();
    h.open();
  });

  // No waiting: what the render Enter makes paints, the row's value and the overall together, beside the saving mark.
  it('the render a row Set is entered in shows the new value and the overall it makes', async () => {
    await open(partly());
    const h = hold();
    replies = [{ gate: h.gate }];
    enter(edit('Skills', '9'));
    const now = [row('Skills').textContent, within(overall()).queryByText('5.5') != null];
    h.open();
    await settle(30);
    expect(now).toEqual(['SkillsAI 7.09saving…', true]);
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

  it('a saving Clear of your overall shows the recomputed overall it goes back to', async () => {
    await open(detail(1, { score: 7, ratedByYou: 2, yourScores: { pay: 2, culture: 8, overall: 7 }, scoreDetail: AI }));
    const h = hold();
    replies = [{ gate: h.gate }];
    fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall }));
    await waitFor(() => expect(within(overall()).getByText(copy.yours.savingBadge)).toBeTruthy());
    expect(within(overall()).getByText('5.2')).toBeTruthy();
    expect(within(overall()).queryByRole('button', { name: copy.yours.clearOverall })).toBeNull();
    h.open();
  });

  it('a rating equal to the AI value draws no tick', async () => {
    await open(detail(1, { score: 5, yourScores: { pay: 3 }, scoreDetail: AI }));
    expect(row('Pay').querySelector('[data-testid="aimark"]')).toBeNull();
  });

  it('Set rounds the typed value, shows it saving, then the refetched detail', async () => {
    const h = hold();
    replies = [{ gate: h.gate }];
    await open(partly());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Pay: yours 2, AI 3.0. Change your Pay score' }));
    const box = screen.getByRole('textbox', { name: 'Your Pay score' }) as HTMLInputElement;
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('2'); // prefilled with the value shown
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 1]); // selected, so typing replaces it
    expect(screen.queryByText(copy.yours.invalid)).toBeNull();
    fireEvent.change(box, { target: { value: '6.6' } });
    enter(box);
    await waitFor(() => expect(puts).toEqual([{ pay: 7 }]));
    expect(row('Pay').textContent).toBe('PayAI 3.07saving…');
    expect(within(row('Pay')).queryByRole('button', { name: 'Reset Pay' })).toBeNull();
    expect(saving().map((e) => e.textContent)).toEqual(['Saving your Pay score…']);
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.07yours'));
    expect(saving()).toEqual([]);
    expect(within(overall()).getByText('6.0')).toBeTruthy(); // 5.0 + (pay +4, culture +2) / 6
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a failed Set shows Not saved, Retry <n> and the alert; Retry sends the same value (I7)', async () => {
    replies = [{ status: 500 }];
    await open(detail(1, { score: 5, scoreDetail: AI }));
    enter(edit('Culture', '8'));
    await screen.findByText(copy.yours.notSaved);
    expect(row('Culture').textContent).toBe('CultureNot savedRetry 8');
    // The AI's value shows in the bar until it saves.
    expect((row('Culture').querySelector('[data-testid="bar"]') as HTMLElement).style.width).toBe('60%');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save your 8 for Culture: it did not go through. The AI's score shows until it saves.");
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(within(row('Culture')).getByRole('button', { name: 'Retry 8' }));
    await waitFor(() => expect(row('Culture').textContent).toBe('CultureAI 6.08yours'));
    expect(puts).toEqual([{ culture: 8 }, { culture: 8 }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("each row keeps its own save state: one fails while another saves (I12)", async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }, {}];
    await open(detail(1, { score: 5, scoreDetail: AI }));
    enter(edit('Skills', '9'));
    enter(edit('Pay', '4'));
    await waitFor(() => expect(puts).toEqual([{ skills: 9 }]));
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.04yours'));
    expect(row('Skills').textContent).toBe('SkillsNot savedRetry 9');
    expect(screen.getByRole('alert').textContent).toMatch(/^Couldn't save your 9 for Skills/);
    expect(puts).toEqual([{ skills: 9 }, { pay: 4 }]);
  });

  it('two quick Sets of one row reach the server in the order made (I9)', async () => {
    const h = hold();
    replies = [{ gate: h.gate }, {}];
    await open(detail(1, { score: 5, scoreDetail: AI }));
    enter(edit('Pay', '4'));
    await waitFor(() => expect(puts).toEqual([{ pay: 4 }]));
    enter(edit('Pay', '5', '4'));
    await settle(30);
    expect(puts).toEqual([{ pay: 4 }]); // the second waits for the first
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.05yours'));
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
    expect(within(overall()).getByText('5.0')).toBeTruthy();
  });

  it('↺ sends the criterion as null and the row goes back to the AI value', async () => {
    await open(partly());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
    expect(puts).toEqual([{ pay: null }]);
  });

  it('a failed Set of a criterion you had rated says your earlier rating shows', async () => {
    replies = [{ status: 500 }];
    await open(partly());
    enter(edit('Pay', '6', '2'));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save your 6 for Pay: it did not go through. Your earlier 2 shows until it saves.");
    expect(row('Pay').textContent).toBe('PayNot savedRetry 6');
  });

  it('a failed ↺ keeps your value and ↺, and says it could not reset', async () => {
    replies = [{ status: 500 }];
    await open(partly());
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe("Couldn't reset your Pay score: it did not go through.");
    expect(row('Pay').textContent).toBe('PayAI 3.02yours');
    expect(within(row('Pay')).getByRole('button', { name: 'Reset Pay' })).toBeTruthy();
  });

  it('F9: the score box is described by the invalid line while it shows, and by nothing once typing takes it away', async () => {
    await open(partly());
    const box = edit('Skills', '11');
    expect(box.hasAttribute('aria-describedby')).toBe(false);
    enter(box);
    expect(screen.getByRole('textbox', { name: 'Your Skills score', description: copy.yours.invalid })).toBe(box);
    fireEvent.change(box, { target: { value: '5' } });
    expect(box.hasAttribute('aria-describedby')).toBe(false);
  });

  it.each(['11', '-1', 'abc', '10.5', 'Infinity', '0x5', '1e1', '5.', '-0.4'])('%s shows the invalid line and sends nothing', async (v) => {
    await open(partly());
    const box = edit('Skills', v);
    expect(screen.queryByText(copy.yours.invalid)).toBeNull(); // in the panel, only once Set is pressed
    enter(box);
    // Its own row of the grid, under the label, bar and box: not inside the value cell, where it would squeeze the bar.
    expect(screen.getByText(copy.yours.invalid).parentElement).toBe(row('Skills'));
    expect(screen.getByRole('alert').textContent).toBe(copy.yours.invalid);
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Your Skills score' })).toBe(box);
    fireEvent.change(box, { target: { value: '5' } }); // typing again takes the line away
    expect(screen.queryByText(copy.yours.invalid)).toBeNull();
    expect(box.getAttribute('aria-invalid')).toBe('false');
    await settle(30);
    expect(puts).toEqual([]);
  });

  it('10.4 and 0.4 round into range and are sent, spaces around them ignored', async () => {
    await open(partly());
    enter(edit('Skills', '10.4'));
    await waitFor(() => expect(puts).toEqual([{ skills: 10 }]));
    await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.010yours'));
    enter(edit('Level', ' 0.4 '));
    await waitFor(() => expect(puts).toEqual([{ skills: 10 }, { level: 0 }]));
  });

  it("a value equal to the AI's is no rating: nothing is sent when you have none", async () => {
    await open(partly()); // Skills: AI 7.0, none of yours
    enter(edit('Skills', '7'));
    await settle(30);
    expect(puts).toEqual([]);
    expect(row('Skills').textContent).not.toMatch(/yours/);
  });

  it("a value equal to the AI's clears yours when you have one", async () => {
    await open(detail(1, { score: 5.2, ratedByYou: 1, yourScores: { skills: 9 }, scoreDetail: AI }));
    enter(edit('Skills', '7'));
    await waitFor(() => expect(puts).toEqual([{ skills: null }]));
  });

  it('an empty Set, ×, or Escape closes the editor, sends nothing, and gives focus back', async () => {
    await open(partly());
    enter(edit('Skills', ' '));
    expect(screen.queryByRole('textbox', { name: /^Your / })).toBeNull();
    expect(document.activeElement).toBe(within(row('Skills')).getByRole('button', { name: 'Skills: AI 7.0. Set your own Skills score' }));
    edit('Skills', '9');
    fireEvent.click(within(row('Skills')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: /^Your / })).toBeNull();
    fireEvent.keyDown(edit('Skills', '9'), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: /^Your / })).toBeNull();
    expect(onClose).not.toHaveBeenCalled(); // Escape closed the editor, not the panel
    await settle(30);
    expect(puts).toEqual([]);
  });

  it('no AI score, a hand job: the hand line, Score it with AI, rate rows and the mean caption', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: 6, ratedByYou: 3, yourScores: { skills: 7, level: 6, pay: 5 } }));
    expect(screen.getByText(copy.yours.handNoAi, { exact: false })).toBeTruthy();
    expect(rows().map((r) => r.textContent)).toEqual(['Skills7yours', 'Level6yours', 'Locationrate', 'Pay5yours', 'Bonus & equityrate', 'Culturerate']);
    expect(screen.queryByTestId('aimark')).toBeNull();
    expect(within(overall()).getByText('No AI score: the mean of your 3 criteria (skills 7, level 6, pay 5) = 6.0.')).toBeTruthy();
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
    expect(row('Skills').textContent).toBe('Skills6yours');
  });

  it('no breakdown: every row reads rate, and a rating there is set like any other', async () => {
    await open(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(rows().map((r) => r.textContent)).toEqual(['Skillsrate', 'Levelrate', 'Locationrate', 'Payrate', 'Bonus & equityrate', 'Culturerate']);
    enter(edit('Pay', '4'));
    await waitFor(() => expect(row('Pay').textContent).toBe('Pay4yours'));
  });

  it('a job with no read shows no rows', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true, parse: null }));
    expect(screen.queryByRole('list', { name: 'Fit breakdown' })).toBeNull();
    expect(screen.queryByTestId('overall')).toBeNull();
  });

  it('the overall: Set your overall sends it; with one set it reads Change and Clear clears it', async () => {
    await open(detail(1, { score: 5, scoreDetail: AI }));
    expect(within(overall()).queryByRole('button', { name: copy.yours.clearOverall })).toBeNull(); // nothing of yours to clear
    const box = editOverall(copy.yours.setOverall, '9');
    expect(document.activeElement).toBe(box);
    enter(box);
    // Change shows while the Set is out (the value being sent); wait for the saved one.
    await waitFor(() => expect(within(overall()).queryByText(copy.yours.savingBadge)).toBeNull());
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.changeOverall })).toBeTruthy());
    expect(within(overall()).getByText('9.0')).toBeTruthy();
    expect(within(overall()).getByText('AI 5.0')).toBeTruthy();
    expect(within(overall()).getByText(copy.yours.captionOverall)).toBeTruthy();
    fireEvent.click(within(overall()).getByRole('button', { name: copy.yours.clearOverall }));
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.setOverall })).toBeTruthy());
    expect(puts).toEqual([{ overall: 9 }, { overall: null }]);
  });

  it('a failed overall Set shows Not saved and Retry, and the alert names Overall', async () => {
    replies = [{ status: 500 }];
    await open(detail(1, { score: 5, scoreDetail: AI }));
    const box = editOverall(copy.yours.setOverall, '9');
    enter(box);
    await within(overall()).findByText(copy.yours.notSaved);
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save your 9 for Overall: it did not go through. The AI's score shows until it saves.");
    fireEvent.click(within(overall()).getByRole('button', { name: 'Retry 9' }));
    await waitFor(() => expect(within(overall()).getByRole('button', { name: copy.yours.changeOverall })).toBeTruthy());
    expect(puts).toEqual([{ overall: 9 }, { overall: 9 }]);
  });

  // The row and its alert unmount with Why (collapsed) or the panel (closed): a save failing after that says so in a toast.
  it.each([
    ['a Set', () => enter(edit('Culture', '9')), `Couldn't save your 9 for Culture on ${jobInSentence(detail(1))}: it did not go through. Nothing was changed.`, 'scores-1-culture'],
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
    serve(detail(1, { score: 5, scoreDetail: AI }));
    const { unmount } = renderWithClient(<DetailSheet id={1} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Close' });
    enter(edit('Culture', '8'));
    enter(edit('Culture', '9', '8'));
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

  it('a Set failing after the panel closed toasts', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }];
    serve(detail(1, { score: 5, scoreDetail: AI }));
    const { unmount } = renderWithClient(<DetailSheet id={1} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Close' });
    enter(edit('Culture', '8'));
    await waitFor(() => expect(puts).toHaveLength(1));
    unmount();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.yours.lostError(8, 'Culture', jobInSentence(detail(1))), { id: 'scores-1-culture' }));
  });

  describe('focus goes to the row when the control under it goes away', () => {
    const valueBtn = (label: string, text: string) => shows(row(label), text);
    it('after ↺, even with an earlier Set in a row above', async () => {
      await open(partly());
      // Skills' Set leaves focus in its row; focus moved out of it, so Skills must not take focus back when Pay's ↺ goes away.
      enter(edit('Skills', '9'));
      await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.09yours'));
      const reset = within(row('Pay')).getByRole('button', { name: 'Reset Pay' });
      reset.focus();
      fireEvent.click(reset);
      await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
      await waitFor(() => expect(document.activeElement).toBe(valueBtn('Pay', '3.0')));
    });
    it('after Clear your overall', async () => {
      await open(detail(1, { score: 6, yourScores: { overall: 6 }, scoreDetail: AI }));
      const clear = within(overall()).getByRole('button', { name: copy.yours.clearOverall });
      clear.focus();
      fireEvent.click(clear);
      await waitFor(() => expect(document.activeElement).toBe(within(overall()).getByRole('button', { name: copy.yours.setOverall })));
    });
    it('after a failed Set, to Retry; after Retry saves, to the value', async () => {
      replies = [{ status: 500 }];
      await open(detail(1, { score: 5, scoreDetail: AI }));
      enter(edit('Culture', '8'));
      await waitFor(() => expect(document.activeElement).toBe(valueBtn('Culture', 'Retry 8')));
      fireEvent.click(valueBtn('Culture', 'Retry 8'));
      await waitFor(() => expect(row('Culture').textContent).toBe('CultureAI 6.08yours'));
      await waitFor(() => expect(document.activeElement).toBe(valueBtn('Culture', '8')));
    });
    // Pay's ↺ goes away under focus by a refetch another row's save starts (the rating was cleared elsewhere), not by a Pay save.
    it.each([
      ['focus moved to ↺ inside the row', () => within(row('Pay')).getByRole('button', { name: 'Reset Pay' }).focus()],
      ['a blur to nothing (a browser that blurs a removed control)', () => fireEvent.blur(valueBtn('Pay', '6'), { relatedTarget: null })],
    ])('after a Set, %s keeps the row taking focus back', async (_, move) => {
      await open(partly());
      enter(edit('Pay', '6', '2'));
      await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.06yours'));
      expect(document.activeElement).toBe(valueBtn('Pay', '6'));
      move();
      const { pay: _p, ...rest } = job.yourScores;
      job = { ...job, yourScores: rest };
      fireEvent.click(within(row('Culture')).getByRole('button', { name: 'Reset Culture' })); // a click that leaves focus where it is
      await waitFor(() => expect(row('Pay').textContent).toBe('Pay3.0'));
      await waitFor(() => expect(document.activeElement).toBe(valueBtn('Pay', '3.0')));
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

  // What the alert says shows is what the box shows: the AI's overall only when nothing of yours changes it.
  it.each([
    ['criteria rated (recomputed)', detail(1, { score: 5.2, ratedByYou: 2, yourScores: { pay: 2, culture: 8 }, scoreDetail: AI }), 'The score above'],
    ['no AI score (the mean)', detail(1, { scoreDetail: null, byHand: true, score: 6, ratedByYou: 1, yourScores: { skills: 6 } }), 'The score above'],
    ['an overall set before', detail(1, { score: 6, yourScores: { overall: 6, pay: 2 }, scoreDetail: AI }), 'Your earlier 6'],
    ["only the AI's", detail(1, { score: 5, scoreDetail: AI }), "The AI's score"],
  ])('a failed overall Set with %s says what shows until it saves', async (_, d, shows) => {
    replies = [{ status: 500 }];
    await open(d);
    fireEvent.click(within(overall()).getAllByRole('button')[0]);
    const box = screen.getByRole('textbox', { name: 'Your overall' });
    fireEvent.change(box, { target: { value: '9' } });
    enter(box);
    expect((await screen.findByRole('alert')).textContent).toBe(`Couldn't save your 9 for Overall: it did not go through. ${shows} shows until it saves.`);
  });

  it("a failed Set of an unrated criterion on a job with other ratings still says the AI's score shows", async () => {
    replies = [{ status: 500 }];
    await open(partly());
    enter(edit('Skills', '9'));
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save your 9 for Skills: it did not go through. The AI's score shows until it saves.");
  });

  it('the dealbreaker line reads the new copy once any rating exists', async () => {
    const hit = { ...AI, score: 2, dealbreakersHit: ['on-call', 'crypto'] };
    await open(detail(1, { score: 3, yourScores: { pay: 8 }, scoreDetail: hit }));
    expect(screen.getByText("Dealbreaker hit: on-call, crypto. The AI's score is capped at 2.")).toBeTruthy();
  });

  it('an overall of your own counts as a rating for the dealbreaker line', async () => {
    await open(detail(1, { score: 6, yourScores: { overall: 6 }, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['on-call'] } }));
    expect(screen.getByText(copy.yours.dealbreakerCapped('on-call'))).toBeTruthy();
  });

  it('the dealbreaker line keeps its copy with no rating', async () => {
    await open(detail(1, { score: 2, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['on-call'] } }));
    expect(screen.getByText('Dealbreaker hit: on-call. Score capped at 2.')).toBeTruthy();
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
    expect(document.activeElement).toBe(within(row('Skills')).getByRole('button', { name: 'Skills: AI 7.0. Set your own Skills score' })); // not lost with Undo
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.02yours'));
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
    await open(detail(1, { score: 5, scoreDetail: AI }));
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
    expect(document.activeElement).toBe(within(row('Skills')).getByRole('button', { name: 'Skills: AI 7.0. Set your own Skills score' }));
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
    enter(edit('Pay', '4'));
    expect(confirm()).toBeNull();
    expect(screen.queryByRole('button', { name: copy.yours.undo })).toBeNull();
    h.open();
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.04yours'));
    expect(puts).toEqual([ALL_NULL, { pay: 4 }]);
  });

  // Back has no optimistic view: while it is out the rows still show your values, and a change made then must win over Undo too.
  it.each([
    ['Set', () => enter(edit('Pay', '4', '2'))],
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
    enter(edit('Pay', '4', '2'));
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
    enter(edit('Skills', '9'));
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
    expect([row('Pay').textContent, within(overall()).getByText('5.2').textContent]).toEqual(['PayAI 3.02yours', '5.2']);
    h.open();
    const u = await undo();
    held = true;
    fireEvent.click(u);
    await waitFor(() => expect(puts).toHaveLength(2));
    await settle(30); // the Undo PUT is answered; its refetch is held
    expect([row('Pay').textContent, row('Culture').textContent]).toEqual(['PayAI 3.02yours', 'CultureAI 6.08yours']);
    expect(within(overall()).getByText('5.2')).toBeTruthy();
    held = false;
    g.open();
  });

  it('a Set made while Back is out does not hide Back failing', async () => {
    const h = hold();
    replies = [{ gate: h.gate, status: 500 }, {}];
    await open(partly());
    back();
    await waitFor(() => expect(puts).toEqual([ALL_NULL]));
    enter(edit('Pay', '4', '2'));
    h.open();
    expect((await screen.findByRole('alert')).textContent).toBe(copy.yours.backError);
    await waitFor(() => expect(puts).toEqual([ALL_NULL, { pay: 4 }]));
  });

  it('after a Set, focus on the Back link still goes to Undo, not back to the row', async () => {
    await open(partly());
    enter(edit('Skills', '9'));
    await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.09yours'));
    const link = screen.getByRole('button', { name: copy.yours.back });
    link.focus();
    fireEvent.click(link);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: copy.yours.undo })));
  });

  it('a Set made while Back is out that then fails keeps its Not saved and Retry', async () => {
    const h = hold();
    replies = [{}, { gate: h.gate }, { status: 500 }];
    await open(partly());
    enter(edit('Skills', '9')); // a change before Back, so Back's success is a new count the rows see
    await waitFor(() => expect(row('Skills').textContent).toBe('SkillsAI 7.09yours'));
    back();
    await waitFor(() => expect(puts).toHaveLength(2));
    enter(edit('Pay', '4', '2'));
    h.open();
    await waitFor(() => expect(puts).toEqual([{ skills: 9 }, ALL_NULL, { pay: 4 }]));
    await waitFor(() => expect(row('Pay').textContent).toBe('PayNot savedRetry 4'));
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
    await open(detail(1, { score: 5, yourScores: { pay: 2 }, scoreDetail: AI }));
    fireEvent.click(within(row('Pay')).getByRole('button', { name: 'Reset Pay' }));
    enter(edit('Skills', '3'));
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
    enter(edit('Skills', '9'));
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
    expect(row('Pay').textContent).toBe('PayAI 3.02yours');
    enter(edit('Pay', '4', '2'));
    await waitFor(() => expect(row('Pay').textContent).toBe('PayAI 3.04yours'));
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
    expect((screen.getByRole('textbox', { name: 'Your overall' }) as HTMLInputElement).value).toBe('5.2');
  });

  // The visible number alone does not say which criterion, whose score or what a click does.
  it('each value button is named by its criterion, both scores and its action; the struck value says it is the AI\'s', async () => {
    await open(partly());
    const names = rows().map((r) => within(r).getAllByRole('button')[0].getAttribute('aria-label'));
    expect(names).toEqual([
      'Skills: AI 7.0. Set your own Skills score',
      'Level: AI 6.0. Set your own Level score',
      'Location: AI 10.0. Set your own Location score',
      'Pay: yours 2, AI 3.0. Change your Pay score',
      'Bonus & equity: not scored yet. Rate Bonus & equity yourself',
      'Culture: yours 8, AI 6.0. Change your Culture score',
    ]);
    expect(within(row('Pay')).getByRole('button', { name: 'Pay: yours 2, AI 3.0. Change your Pay score' })).toBeTruthy();
    // The tooltip names the same action, so its description never contradicts the name.
    expect(rows().map((r) => within(r).getAllByRole('button')[0].title)).toEqual(['Set your own Skills score', 'Set your own Level score', 'Set your own Location score', 'Change your Pay score', 'Rate Bonus & equity yourself', 'Change your Culture score']);
    expect(row('Pay').querySelector('s')?.textContent).toBe('AI 3.0');
    expect(row('Skills').querySelector('s')).toBeNull();
  });

  it('a hand job names its rated rows without an AI value and its unrated ones as unscored', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: 6, ratedByYou: 1, yourScores: { skills: 7 } }));
    expect(within(row('Skills')).getByRole('button', { name: 'Skills: yours 7. Change your Skills score' })).toBeTruthy();
    expect(within(row('Pay')).getByRole('button', { name: 'Pay: no score yet. Rate Pay yourself' })).toBeTruthy();
  });
});

// The sixth row (Bonus & equity): what the breakdown holds says which of three states it is in.
describe('the Bonus & equity row', () => {
  const be = (bonus: number | null | 'absent', from?: string | null) => {
    const { culture, ...rest } = AI.breakdown!;
    const breakdown = bonus === 'absent' ? { ...rest, culture } : { ...rest, bonus_equity: bonus, culture };
    return detail(1, { score: 5, scoreDetail: { ...AI, breakdown, ...(from !== undefined && { bonusEquityFrom: from }) } });
  };
  const bar = () => row('Bonus & equity').querySelector('[data-testid="bar"]');
  const track = () => row('Bonus & equity').querySelector('.h-1\\.5'); // the grey track every other row draws
  const HOSTILE = '<script>alert(1)</script> $5 | a\nb';

  it('scored: the AI value with a bar, and what it was read from as plain text', async () => {
    await open(be(8.4, HOSTILE));
    const r = row('Bonus & equity');
    expect(r.textContent).toBe(`Bonus & equity8.4AI read: ${HOSTILE}`);
    expect(r.querySelector('script')).toBeNull();
    expect(bar()).not.toBeNull();
    expect(track()).not.toBeNull();
    expect(within(r).queryByRole('button', { name: 'Re-score' })).toBeNull();
  });

  it('scored with no source: the value and no hint', async () => {
    await open(be(8.4, null));
    expect(row('Bonus & equity').textContent).toBe('Bonus & equity8.4');
  });

  it('not stated (null): italic "not stated", no bar, no number, and why', async () => {
    await open(be(null));
    const r = row('Bonus & equity');
    expect(r.textContent).toBe('Bonus & equitynot stated'); // unrated: just the word, no note line
    expect(r.querySelector('.italic')?.textContent).toBe('not stated');
    expect(bar()).toBeNull();
    expect(track()).toBeNull();
    expect(within(r).queryByRole('button', { name: 'Re-score' })).toBeNull();
  });

  it('absent (scored before the row existed): "not scored yet", a note, and Re-score runs the single-job score run', async () => {
    await open(be('absent'));
    const r = row('Bonus & equity');
    expect(r.textContent).toBe('Bonus & equitynot scored yetScored before this row existed. Re-score');
    expect(track()).toBeNull();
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

  it('not stated: the value button names the visible word, not "no score yet"', async () => {
    await open(be(null));
    expect(within(row('Bonus & equity')).getByRole('button', { name: 'Bonus & equity: not stated. Rate Bonus & equity yourself' })).toBeTruthy();
  });

  it('Re-score is hidden while a score run is in progress, and the rest of the note stays', async () => {
    const { culture, ...rest } = AI.breakdown!;
    await open(detail(1, { score: 5, progress: { step: 4, label: 'x' }, scoreDetail: { ...AI, breakdown: { ...rest, culture } } }));
    expect(within(row('Bonus & equity')).queryByRole('button', { name: /Re-scor/ })).toBeNull();
    expect(row('Bonus & equity').textContent).toContain('Scored before this row existed.');
  });

  it('rated with no AI value, the note adds that your rating counts against the AI overall', async () => {
    await open(be('absent'));
    enter(edit('Bonus & equity', '6'));
    await waitFor(() => expect(row('Bonus & equity').textContent).toBe('Bonus & equity6yoursScored before this row existed. Re-score Your rating counts against the AI overall until then.'));
    cleanup();
    await open(be(null));
    enter(edit('Bonus & equity', '6'));
    await waitFor(() => expect(row('Bonus & equity').textContent).toBe('Bonus & equity6yoursNot stated in the post, so the AI left it out. Your rating counts against the AI overall.'));
  });

  it('a scored row rated by you gets no counts-against sentence', async () => {
    await open(be(8.4, 'post: bonus'));
    enter(edit('Bonus & equity', '6'));
    await waitFor(() => expect(row('Bonus & equity').textContent).toContain('6yours'));
    expect(row('Bonus & equity').textContent).not.toContain('counts against');
  });

  it.each([['scored', 8.4, 'AI 8.4'], ['not stated', null, ''], ['not scored yet', 'absent', '']] as const)('%s: rating it works, the yours pill shows, a bar shows, and only the AI value is struck', async (_n, v, struck) => {
    await open(be(v, 'post: bonus'));
    enter(edit('Bonus & equity', '6'));
    await waitFor(() => expect(row('Bonus & equity').textContent).toContain('6yours'));
    expect(puts).toEqual([{ bonus_equity: 6 }]);
    expect(bar()).not.toBeNull();
    expect(row('Bonus & equity').querySelector('s')?.textContent ?? '').toBe(struck);
  });

  it('the label is one element with no truncation, in a 98px label column', async () => {
    await open(be(8.4));
    const label = row('Bonus & equity').firstElementChild as HTMLElement;
    expect(label.textContent).toBe('Bonus & equity');
    expect(label.className).not.toMatch(/truncate|line-clamp|overflow/);
    expect(screen.getByRole('list', { name: 'Fit breakdown' }).className).toContain('grid-cols-[98px_');
  });

  it('no breakdown at all: the row reads rate like the others, with no note and no Re-score', async () => {
    await open(detail(1, { score: 5, scoreDetail: { ...AI, breakdown: undefined } }));
    expect(row('Bonus & equity').textContent).toBe('Bonus & equityrate');
  });
});
