import { Profiler, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, DEFAULT_WEIGHTS, effectiveScore, type JobDetail, type JobsData, type YourScores } from '@jh/shared';
import { Toaster } from '@/components/ui/sonner';
import { useJobs } from '@/api/hooks';
import { server } from '../../test/setup';
import { detail, job, testQueryClient } from '../../test/fixtures';
import { RejectedSection } from './Rejected';
import { Why } from '@/features/detail/Sections';

// The user's real Datadog: AI 3.0 (skills 3, level 6, location 1, pay 4, culture 7), dismissed below a line of 5.
const AI = { score: 3, rationale: 'Weak.', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 3, level: 6, location: 1, pay: 4, culture: 7 } };
const NOV20 = new Date(2026, 10, 20, 12).toISOString();
let data: JobsData;
let d: JobDetail;
const calls: { method: string; url: string; body: unknown }[] = [];
let fail: { status: number; message: string } | null = null;
let failGet = false;
let hold: Promise<void> | null = null;
let gets = 0;
const record = async (request: Request) => {
  const text = await request.text();
  const body = text ? JSON.parse(text) : null;
  calls.push({ method: request.method, url: new URL(request.url).pathname, body });
  await hold;
  return body;
};
const rescore = (patch: YourScores) => {
  const mine = { ...d.yourScores, ...patch };
  // The API recomputes with the job's weights, so the fake stores the number the real one would.
  const e = effectiveScore(d.scoreDetail, mine, d.scoreWeights ?? DEFAULT_WEIGHTS);
  d = { ...d, yourScores: mine, score: e.score, scoreYours: e.yours };
  data = { ...data, jobs: data.jobs.map((j) => (j.id === 1 ? { ...j, score: e.score, scoreYours: e.yours } : j)) };
};
beforeEach(() => {
  calls.length = 0; fail = null; failGet = false; hold = null; gets = 0;
  toast.dismiss();
  const j = job(1, { company: 'Datadog', status: 'done', outcome: 'Abandoned', score: 3 });
  data = { jobs: [j, job(2, { status: 'done', outcome: 'Abandoned', score: 2 })], rejected: [1, 2].map((jobId) => ({ jobId, eventId: jobId * 10, score: jobId === 1 ? 3 : 2, below: 5, refresh: false, at: NOV20 })), noProfile: false, line: 5 };
  d = detail(1, { ...j, scoreDetail: AI, yourScores: {} });
  server.use(
    http.get('*/api/jobs', () => { gets++; return HttpResponse.json(data); }),
    http.get('*/api/jobs/:id', () => (failGet ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json(d))),
    http.put('*/api/jobs/:id/scores', async ({ request }) => {
      const b = (await record(request)) as YourScores;
      if (fail?.status === 0) return HttpResponse.error();
      if (fail) return HttpResponse.json({ message: fail.message }, { status: fail.status });
      rescore(b);
      return HttpResponse.json(d);
    }),
    http.post('*/api/jobs/:id/move-back', async ({ request }) => {
      const b = (await record(request)) as { scores: YourScores };
      if (fail) return HttpResponse.json({ message: fail.message }, { status: fail.status });
      rescore(b.scores ?? {});
      data = { ...data, rejected: data.rejected.filter((r) => r.jobId !== 1) };
      return HttpResponse.json(d);
    }),
    http.post('*/api/jobs/:id/move-back/undo', async ({ request }) => {
      await record(request);
      data = { ...data, rejected: [{ jobId: 1, eventId: 10, score: 3, below: 5, refresh: false, at: NOV20 }, ...data.rejected] };
      return HttpResponse.json({});
    }),
    http.post('*/api/jobs/rejected/ok', async ({ request }) => { await record(request); return HttpResponse.json({}); }),
  );
});

const onOpen = vi.fn();
const Live = () => {
  const q = useJobs();
  return q.data ? <RejectedSection entries={q.data.rejected} jobs={q.data.jobs} line={q.data.line} onOpen={onOpen} /> : null;
};
const card = () => screen.getByText('Datadog').closest('article') as HTMLElement;
const inCard = () => within(card());
const changeBtn = () => inCard().getByRole('button', { name: copy.rejected.change });
const start = async () => {
  render(<QueryClientProvider client={testQueryClient()}><div role="tabpanel" data-state="active"><Live /></div><Toaster /></QueryClientProvider>);
  await screen.findByText('Datadog');
  fireEvent.click(changeBtn());
  await inCard().findByRole('list', { name: 'Fit breakdown' });
};
const row = (label: string) => inCard().getAllByRole('listitem').find((r) => r.firstElementChild?.textContent === label) as HTMLElement;
/** The row's bar: the control that writes the draft's rating, an accessible slider named for the criterion. */
const slider = (label: string) => within(row(label)).getByRole('slider') as HTMLInputElement;
/** Drags the row's bar to `value`, as a pointer does: the browser focuses the control as it is pressed, so the draft's renders keep focus in the row. */
const drag = (label: string, value: number | string) => {
  const bar = slider(label);
  bar.focus();
  fireEvent.change(bar, { target: { value: String(value) } });
  return bar;
};
const tile = () => inCard().getByTestId('score').textContent;
const callout = () => inCard().getByTestId('callout').textContent;
const saveBtn = (name: string) => inCard().getByRole('button', { name });
const disabled = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true';

describe('Change scores in a rejected card', () => {
  // A refetch can move the AI's score onto what you drafted: what equals the AI's by then is no rating, on either save path.
  const refetchAi = async (drags: [string, string][], breakdown: object, saved: YourScores = {}) => {
    d = { ...d, yourScores: saved };
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><div role="tabpanel" data-state="active"><Live /></div></QueryClientProvider>);
    await screen.findByText('Datadog');
    fireEvent.click(changeBtn());
    await inCard().findByRole('list', { name: 'Fit breakdown' });
    for (const [label, v] of drags) drag(label, v);
    d = { ...d, scoreDetail: { ...AI, breakdown: { ...AI.breakdown, ...breakdown } } };
    await act(() => qc.invalidateQueries({ queryKey: ['job'] }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  };

  it('a draft the AI moved onto is no change: Save stays disabled below the line', async () => {
    await refetchAi([['Skills', '9']], { skills: 9, level: 1 });
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
  });

  it('the move back sends only what still differs from the AI', async () => {
    await refetchAi([['Skills', '9'], ['Location', '9']], { skills: 9 });
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/move-back', body: { eventId: 10, scores: { location: 9 } } }]));
  });

  it('a save clears your rating the AI moved onto', async () => {
    await refetchAi([['Pay', '5']], { pay: 5 }, { pay: 2 });
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { pay: null } }]));
  });

  it('skills 8 and location 9 give 6.8, which clears the line: Save and move sends both with the event, toasts, and Undo moves it back (I11)', async () => {
    await start();
    expect(inCard().getByText(copy.rejected.editTitle('Datadog'))).toBeTruthy();
    expect(callout()).toContain(copy.rejected.stays('4.2', 5)); // the AI's own breakdown: 3+6+1+4+7 = 21 / 5
    drag('Location', '9');
    drag('Skills', '8');
    expect(tile()).toBe('6.8'); // the tile reads the live overall: 8+6+9+4+7 = 34 / 5
    expect(callout()).toContain(copy.rejected.clears('6.8', 5));
    expect(callout()).toContain('The average of the scores below');
    expect(row('Location').textContent).toBe(`LocationAI 1.09.0${copy.yours.badge}`);
    expect(row('Location').querySelector('s')?.textContent).toBe('AI 1.0'); // the AI's rate struck in its own place
    expect(inCard().getByTestId('callout').className).toMatch(/bg-hi-soft/);
    saveBtn(copy.rejected.saveMove).focus();
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    const t = await screen.findByText(copy.rejected.saveToast('Datadog'));
    expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/move-back', body: { eventId: 10, scores: { location: 9, skills: 8 } } }]);
    await waitFor(() => expect(screen.queryByText('Datadog')).toBeNull());
    // The card left: focus goes to the next card's OK, as after Not right.
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByText('Co2').closest('article') as HTMLElement).getByRole('button', { name: copy.rejected.ok })));
    fireEvent.click(within(t.closest('li') as HTMLElement).getByRole('button', { name: 'Undo' }));
    await screen.findByText('Datadog');
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/jobs/1/move-back/undo' });
  });

  it('the reason line follows the live score while editing, and goes back to why it moved once the editor is shut', async () => {
    await start();
    const reason = () => card().querySelector('div[data-reason]') as HTMLElement;
    // Opening the editor already follows the live score: the AI's own breakdown averages 4.2, not the entry's 3.0.
    expect(reason().textContent).toBe(copy.rejected.liveReason(4.2, 5));
    drag('Location', '9');
    drag('Skills', '8');
    expect(reason().textContent).toBe(copy.rejected.liveReason(6.8, 5));
    expect(reason().textContent).not.toMatch(/below/);
    expect(reason().className).toContain('bg-hi-soft'); // clearing the line reads green, not as a failure
    drag('Skills', '4'); // 4+6+9+4+7 = 30 / 5 = 6.0, still above
    drag('Location', '0'); // 4+6+0+4+7 = 21 / 5 = 4.2, below
    expect(reason().textContent).toMatch(/^Score \d\.\d is below your line of 5\.$/);
    expect(reason().className).toContain('bg-lo-soft');
    fireEvent.click(changeBtn());
    expect(reason().textContent).toBe(copy.rejected.reason(3, 5, false));
  });

  it('the reason is green at exactly the line (5.0 clears it), not only above it', async () => {
    await start();
    drag('Skills', '7'); // 7+6+1+4+7 = 25 / 5 = 5.0, exactly the line
    const reason = card().querySelector('div[data-reason]') as HTMLElement;
    expect(reason.textContent).toBe(copy.rejected.liveReason(5, 5));
    expect(reason.className).toContain('bg-hi-soft');
  });

  it('a value equal to the AI is no rating: no yours badge, no change, nothing to save', async () => {
    await start();
    drag('Level', '6'); // the AI gave level 6
    expect(row('Level').textContent).toBe('Level6.0');
    expect(tile()).toBe('4.2'); // the AI's own breakdown: 21 / 5
    expect(saveBtn(copy.rejected.saveStay).getAttribute('aria-disabled')).toBe('true');
    drag('Level', '8');
    drag('Level', '6');
    expect(row('Level').textContent).toBe('Level6.0'); // a rating typed earlier in the draft is dropped
  });

  it('location 4 alone gives 4.8, still below: Save my scores PUTs it, the job stays with its new tile, focus on Change scores', async () => {
    await start();
    drag('Location', '4');
    expect(tile()).toBe('4.8');
    expect(callout()).toContain(copy.rejected.stays('4.8', 5));
    expect(inCard().getByTestId('callout').className).not.toMatch(/bg-hi-soft/);
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull());
    expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { location: 4 } }]);
    expect(document.activeElement).toBe(changeBtn());
    expect(tile()).toBe('4.8'); // the refetched list
    expect(screen.queryByText(copy.rejected.saveToast('Datadog'))).toBeNull();
  });

  // The card's rows are bars, so there is no typed text to leave half-set, no invalid line and no box to switch between: a drag writes
  // the draft at once (the first test), and the bar's ends and step are pinned in the detail panel's suite.
  it('Cancel closes the editor, the draft goes, and focus is back on Change scores', async () => {
    await start();
    drag('Location', '9');
    expect(tile()).toBe('5.8'); // the draft: 3+6+9+4+7 = 29 / 5
    expect(row('Location').textContent).toContain('9');
    fireEvent.click(inCard().getByRole('button', { name: copy.rejected.cancel }));
    expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull();
    expect(document.activeElement).toBe(changeBtn());
    expect(tile()).toBe('3.0'); // back to the job's own score
    expect(calls).toEqual([]);
  });

  it('↺ drops a drafted score and focuses the bar it goes away from', async () => {
    await start();
    drag('Location', '9');
    const reset = within(row('Location')).getByRole('button', { name: 'Reset Location' });
    expect(reset.title).toBe("Back to the AI's Location"); // nothing of yours saved: the draft goes back to the AI's
    reset.focus(); // as a click does: the button it removes had focus
    fireEvent.click(reset);
    expect(row('Location').textContent).toBe('Location1.0');
    expect(document.activeElement).toBe(slider('Location'));
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
  });

  it('↺ on a draft over a score you saved says it goes back to yours, and does', async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    drag('Culture', '2');
    const reset = within(row('Culture')).getByRole('button', { name: 'Reset Culture' });
    expect(reset.title).toBe('Back to your saved Culture');
    fireEvent.click(reset);
    expect(row('Culture').textContent).toBe(`CultureAI 7.08.0${copy.yours.badge}`);
  });

  it("setting a saved rating to the AI's value clears it: no yours badge, and Save sends null", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    drag('Culture', '7'); // the AI gave culture 7
    expect(row('Culture').textContent).toBe('Culture7.0');
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { culture: null } }]));
  });

  it("a saved rating set to the AI's value shows a ↺ like the panel's: it puts the saved rating back and the draft is empty again", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    drag('Culture', '7');
    const undo = within(row('Culture')).getByRole('button', { name: 'Reset Culture' });
    expect(undo.getAttribute('title')).toBe('Back to your saved Culture');
    fireEvent.click(undo);
    expect(row('Culture').textContent).toBe(`CultureAI 7.08.0${copy.yours.badge}`);
    expect(within(row('Culture')).queryByRole('button', { name: 'Reset Culture' })).toBeNull();
    expect(saveBtn(copy.rejected.saveStay).getAttribute('aria-disabled')).toBe('true'); // nothing changed
    expect(document.activeElement).toBe(slider('Culture'));
  });
  it("a criterion you never rated, set to the AI's value, has nothing to undo: no ↺", async () => {
    await start();
    drag('Level', '6');
    expect(within(row('Level')).queryByRole('button', { name: 'Reset Level' })).toBeNull();
  });

  it('a score you saved earlier reads yours with no ↺ (↺ drops only a draft), and counts in the overall', async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    expect(row('Culture').textContent).toBe(`CultureAI 7.08.0${copy.yours.badge}`);
    expect(within(row('Culture')).queryByRole('button', { name: 'Reset Culture' })).toBeNull();
    expect(callout()).toContain(copy.rejected.stays('4.4', 5)); // culture 8 saved: 3+6+1+4+8 = 22 / 5
  });

  // Two `it`s, not one: a rating's name is built once for every rated row, so one `it` shows only the first row to break and the
  // others stay unproven. Each `it` reaches its own name on its own setup.
  it("a row's bar says what a drag does, as the panel's: Set your own on the AI's value, Change your on yours you saved", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    expect(slider('Skills').getAttribute('aria-label')).toBe('Skills: AI 3.0. Set your own Skills score');
    expect(slider('Culture').getAttribute('aria-label')).toBe('Culture: yours 8.0, AI 7.0. Change your Culture score');
    expect(row('Culture').querySelector('s')?.textContent).toBe('AI 7.0'); // the AI's rate struck in its own place
  });

  it("a row's bar says what a drag does, as the panel's: Change your on yours you drafted", async () => {
    await start();
    drag('Location', '9');
    expect(slider('Location').getAttribute('aria-label')).toBe('Location: yours 9.0, AI 1.0. Change your Location score');
    expect(row('Location').querySelector('s')?.textContent).toBe('AI 1.0');
  });

  it("a row's bar says the cell's number, the AI's decimal or yours, not the whole step it sits on", async () => {
    d = { ...d, scoreDetail: { ...AI, breakdown: { ...AI.breakdown, skills: 6.9 } } };
    await start();
    expect(slider('Skills').getAttribute('aria-valuetext'), 'aria-valuetext').toBe('6.9');
    drag('Skills', '8');
    expect(slider('Skills').getAttribute('aria-valuetext'), 'aria-valuetext').toBe('8.0');
  });

  it('a job your saved scores already lift above the line: Save and move is enabled with no change and sends only the event', async () => {
    d = { ...d, yourScores: { location: 9, skills: 9 } }; // 9+6+9+4+7 = 35 / 5 = 7.0, still listed (moved back, then Undo)
    await start();
    expect(callout()).toContain(copy.rejected.clears('7.0', 5));
    expect(disabled(saveBtn(copy.rejected.saveMove))).toBe(false);
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    await screen.findByText(copy.rejected.saveToast('Datadog'));
    expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/move-back', body: { eventId: 10 } }]);
    await waitFor(() => expect(screen.queryByText('Datadog')).toBeNull());
  });

  it("the callout's first sentence is a status, announced as it changes; the caption is not in it", async () => {
    await start();
    const status = inCard().getByRole('status');
    expect(status.textContent).toBe(copy.rejected.stays('4.2', 5));
    drag('Location', '9');
    drag('Skills', '8');
    expect(inCard().getByRole('status').textContent).toBe(copy.rejected.clears('6.8', 5));
    // The same element: a screen reader announces a live region's changes, not a new region put in its place.
    expect(inCard().getByRole('status')).toBe(status);
  });

  it('the tile and the callout show the same overall in every commit, not one render apart', async () => {
    const seen: string[] = [];
    // After each commit (the DOM is written): the tile's number and the callout's, while the callout is drawn.
    const check = () => {
      const a = screen.queryByText('Datadog')?.closest('article');
      const status = a?.querySelector('[role="status"]')?.textContent;
      if (status) seen.push(`${a?.querySelector('[data-testid="score"]')?.textContent?.match(/^[\d.]+/)?.[0]} ${status.match(/^[\d.]+/)?.[0]}`);
    };
    render(<QueryClientProvider client={testQueryClient()}><Profiler id="card" onRender={check}><div role="tabpanel" data-state="active"><Live /></div></Profiler><Toaster /></QueryClientProvider>);
    await screen.findByText('Datadog');
    fireEvent.click(changeBtn());
    await inCard().findByRole('list', { name: 'Fit breakdown' });
    drag('Location', '9');
    drag('Skills', '8');
    expect(seen.at(-1)).toBe('6.8 6.8');
    expect(seen.filter((x) => x.split(' ')[0] !== x.split(' ')[1])).toEqual([]);
  });

  // Invariant 10 on the card: the callout judges the line and the tile shows the same number, so both read the job's weights.
  it('the live overall is computed with the weights the job carries, and the tile shows the same number', async () => {
    d = { ...d, scoreWeights: { ...DEFAULT_WEIGHTS, pay: 2, culture: 2 } };
    await start();
    // AI's 3, 6, 1, 4 and 7 with pay and culture doubled: 32 / 7 = 4.6, where the plain mean is 21 / 5 = 4.2.
    expect(callout()).toContain(copy.rejected.stays('4.6', 5));
    expect(tile()).toBe('4.6');
  });

  // rescore must read the job's weights or the fake stores a number the API would never store: pay 2 with pay and culture doubled
  // is 28 / 7 = 4.0, where the plain mean is 19 / 5 = 3.8, so the refetched tile tells the two apart.
  it('a save with weights stores the weighted score, and the refetched tile reads it back', async () => {
    d = { ...d, scoreWeights: { ...DEFAULT_WEIGHTS, pay: 2, culture: 2 } };
    await start();
    drag('Pay', '2');
    expect(tile()).toBe('4.0');
    expect(callout()).toContain(copy.rejected.stays('4.0', 5));
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull());
    expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { pay: 2 } }]);
    expect(tile()).toBe('4.0'); // the refetched list: the score the fake stored with the weights
  });

  it('a draft is dropped when the editor shuts: Cancel, or Change scores again, then reopening starts from the saved scores', async () => {
    await start();
    for (const shut of [() => fireEvent.click(inCard().getByRole('button', { name: copy.rejected.cancel })), () => fireEvent.click(changeBtn())]) {
      drag('Location', '9');
      expect(tile()).toBe('5.8'); // the draft: 3+6+9+4+7 = 29 / 5
      shut();
      expect(tile()).toBe('3.0'); // the editor shut: the tile reads the job's own score
      fireEvent.click(changeBtn());
      await inCard().findByRole('list', { name: 'Fit breakdown' });
      expect(tile()).toBe('4.2'); // reopened with an empty draft: the AI's own breakdown
      expect(callout()).toContain(copy.rejected.stays('4.2', 5));
    }
  });

  // The card's row keeps the three columns it has today (name, bar, the packed value); the panel's row carries one column per
  // element type, so the two are no longer the same markup. What both share is the name and the bar.
  it('a card row has three columns and the panel row five, with the same name and bar', async () => {
    d = { ...d, scoreDetail: { ...AI, breakdown: { ...AI.breakdown, culture: null as never } } };
    await start();
    drag('Location', '9');
    const shape = (li: Element) => [li.children.length, li.className.match(/col-span-\d/)?.[0], li.parentElement?.className.match(/grid-cols-\[[^\]]+\]/)?.[0]];
    expect(['Location', 'Skills', 'Culture'].map((l) => shape(row(l)))).toEqual([
      [3, 'col-span-3', 'grid-cols-[98px_minmax(0,1fr)_auto]'],
      [3, 'col-span-3', 'grid-cols-[98px_minmax(0,1fr)_auto]'],
      [3, 'col-span-3', 'grid-cols-[98px_minmax(0,1fr)_auto]'],
    ]);
    const panel = render(<QueryClientProvider client={testQueryClient()}><Why d={{ ...d, yourScores: { location: 9 } }} onLearned={() => undefined} /></QueryClientProvider>);
    fireEvent.click(within(panel.container).getByRole('button', { name: 'Edit scores' }));
    const inPanel = (label: string) => within(panel.container).getAllByRole('listitem').find((r) => r.firstElementChild?.textContent === label) as HTMLElement;
    const panelBar = (label: string) => within(inPanel(label)).getByRole('slider') as HTMLInputElement;
    expect(['Location', 'Skills', 'Culture'].map((l) => shape(inPanel(l)))).toEqual([
      [5, 'col-span-5', 'grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto_auto_auto]'],
      [5, 'col-span-5', 'grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto_auto_auto]'],
      [5, 'col-span-5', 'grid-cols-[minmax(0,8rem)_minmax(0,1fr)_auto_auto_auto]'],
    ]);
    // The name and the bar are the same in both: the same criterion, the same score the control holds.
    expect(['Location', 'Skills', 'Culture'].map((l) => [row(l).firstElementChild?.textContent, slider(l).value])).toEqual(
      ['Location', 'Skills', 'Culture'].map((l) => [inPanel(l).firstElementChild?.textContent, panelBar(l).value]));
  });

  it('an overall left in history: no Overall row, and the criteria make the number', async () => {
    d = { ...d, yourScores: { overall: 9 } };
    await start();
    expect(inCard().queryByTestId('card-overall')).toBeNull();
    expect(callout()).toContain(copy.rejected.stays('4.2', 5)); // 3+6+1+4+7 = 21 / 5
  });

  it('an empty draft below the line keeps Save disabled even with saved scores', async () => {
    d = { ...d, yourScores: { location: 4 } }; // 4.8
    await start();
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
  });

  it('a click inside the card, on the hint or on a bar, does not open the job', async () => {
    onOpen.mockClear();
    await start();
    fireEvent.click(inCard().getByText(copy.rejected.editHint));
    drag('Location', '9');
    fireEvent.click(slider('Location'));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a 409 shows the server reason, keeps the draft, and refetches the list', async () => {
    await start();
    drag('Location', '9');
    drag('Skills', '8');
    fail = { status: 409, message: 'Your scores keep it below your line of 6.' };
    const before = gets;
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    expect((await inCard().findByRole('alert')).textContent).toBe('Your scores keep it below your line of 6.');
    expect(row('Location').textContent).toContain('9');
    expect(tile()).toBe('6.8');
    await waitFor(() => expect(gets).toBeGreaterThan(before));
    expect(screen.queryByText(copy.rejected.saveToast('Datadog'))).toBeNull();
    expect(screen.getAllByText('Your scores keep it below your line of 6.')).toHaveLength(1); // silent: no error toast
  });

  it.each([500, 400, 0])('any other failure (%s; 0 is no answer) shows the save error and keeps the draft; Save again sends it', async (status) => {
    await start();
    drag('Location', '4');
    fail = { status, message: 'boom' };
    const before = gets;
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    expect((await inCard().findByRole('alert')).textContent).toBe(copy.rejected.saveError);
    expect(screen.queryByText('boom')).toBeNull(); // silent: no toast
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(copy.rejected.saveLost('Datadog'))).toBeNull(); // shown inline, so not toasted too
    expect(gets).toBe(before); // no refetch for a non-409
    fail = null;
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull());
    expect(calls.map((c) => c.body)).toEqual([{ location: 4 }, { location: 4 }]);
  });

  describe('a save that fails once its editor is gone says so by toast', () => {
    const holdSave = () => { let release = () => undefined as void; hold = new Promise((r) => { release = r; }); return release; };
    it('Save my scores, then Cancel before it answers', async () => {
      await start();
      drag('Location', '4');
      fail = { status: 500, message: 'boom' };
      const release = holdSave();
      fireEvent.click(saveBtn(copy.rejected.saveStay));
      await waitFor(() => expect(calls).toHaveLength(1));
      fireEvent.click(inCard().getByRole('button', { name: copy.rejected.cancel }));
      release();
      expect(await screen.findByText(copy.rejected.saveLost('Datadog'))).toBeTruthy();
      expect(screen.queryByText(copy.rejected.saveError)).toBeNull();
    });

    it('Save my scores, Cancel, then it succeeds: no toast, and focus is left where the user put it', async () => {
      await start();
      drag('Location', '4');
      const release = holdSave();
      fireEvent.click(saveBtn(copy.rejected.saveStay));
      await waitFor(() => expect(calls).toHaveLength(1));
      fireEvent.click(inCard().getByRole('button', { name: copy.rejected.cancel }));
      const elsewhere = inCard().getByRole('button', { name: copy.rejected.ok });
      elsewhere.focus();
      release();
      await waitFor(() => expect(tile()).toBe('4.8')); // saved, and the list has the new score
      await new Promise((r) => setTimeout(r, 50));
      expect(document.activeElement).toBe(elsewhere);
      expect(screen.queryByText(copy.rejected.saveLost('Datadog'))).toBeNull();
    });

    it('Save and move, then the Inbox goes (another tab) before it answers; a 409 too', async () => {
      for (const f of [{ status: 500, message: 'boom' }, { status: 409, message: 'Your scores keep it below your line of 6.' }]) {
        calls.length = 0; toast.dismiss();
        let hide = () => undefined as void;
        const Host = () => { const [on, setOn] = useState(true); hide = () => setOn(false); return on ? <div role="tabpanel" data-state="active"><Live /></div> : null; };
        const r = render(<QueryClientProvider client={testQueryClient()}><Host /><Toaster /></QueryClientProvider>);
        await screen.findByText('Datadog');
        fireEvent.click(changeBtn());
        await inCard().findByRole('list', { name: 'Fit breakdown' });
        drag('Location', '9');
        drag('Skills', '8');
        fail = f;
        const release = holdSave();
        fireEvent.click(saveBtn(copy.rejected.saveMove));
        await waitFor(() => expect(calls).toHaveLength(1));
        act(() => hide());
        release();
        expect(await screen.findByText(copy.rejected.saveLost('Datadog'))).toBeTruthy();
        r.unmount();
      }
    });
  });

  it('a retried Save hides the previous error while it is out', async () => {
    await start();
    drag('Location', '4');
    fail = { status: 500, message: 'boom' };
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await inCard().findByRole('alert');
    fail = null;
    let release = () => undefined as void;
    hold = new Promise((r) => { release = r; });
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(inCard().queryByRole('alert')).toBeNull();
    release();
    await waitFor(() => expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull());
  });

  it('the callout and Save judge the line now, not the line the job fell below (I11)', async () => {
    data = { ...data, line: 6 }; // dismissed below 5; the line was raised to 6 since
    await start();
    drag('Skills', '8'); // 8+6+1+4+7 = 26 / 5 = 5.2: clears 5, not 6
    expect(callout()).toContain(copy.rejected.stays('5.2', 6));
    expect(saveBtn(copy.rejected.saveStay)).toBeTruthy();
  });

  it('a save is one card request: OK, Not right, a second Save and OK all are held while it is out', async () => {
    await start();
    drag('Location', '4');
    let release = () => undefined as void;
    hold = new Promise((r) => { release = r; });
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    expect(disabled(inCard().getByRole('button', { name: copy.rejected.ok }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: copy.rejected.okAll(2) }))).toBe(true);
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    fireEvent.click(inCard().getByRole('button', { name: copy.rejected.ok }));
    fireEvent.click(inCard().getByRole('button', { name: copy.rejected.notRight }));
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    release();
    await waitFor(() => expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(1);
  });

  it('Save is refused while OK all is out, and the error it showed stays', async () => {
    await start();
    drag('Location', '4');
    fail = { status: 500, message: 'boom' };
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await inCard().findByRole('alert');
    fail = null;
    calls.length = 0;
    let release = () => undefined as void;
    hold = new Promise((r) => { release = r; });
    fireEvent.click(screen.getByRole('button', { name: copy.rejected.okAll(2) }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    expect(inCard().getByRole('alert').textContent).toBe(copy.rejected.saveError);
    release();
    await screen.findByText(copy.rejected.okAllToast(2));
    await waitFor(() => expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(false));
    expect(calls.map((c) => c.url)).toEqual(['/api/jobs/rejected/ok']);
  });

  it('shows a skeleton while loading, and a load error with Retry that loads it', async () => {
    failGet = true;
    render(<QueryClientProvider client={testQueryClient()}><div role="tabpanel" data-state="active"><Live /></div></QueryClientProvider>);
    await screen.findByText('Datadog');
    fireEvent.click(changeBtn());
    expect(inCard().getByTestId('scores-loading')).toBeTruthy();
    expect((await inCard().findByRole('alert')).textContent).toContain(copy.rejected.loadError);
    failGet = false;
    fireEvent.click(inCard().getByRole('button', { name: 'Retry' }));
    expect(await inCard().findByRole('list', { name: 'Fit breakdown' })).toBeTruthy();
  });
});

describe('Change scores: the Bonus & equity row', () => {
  const withBe = (be: number | null | 'absent') => { d = { ...d, scoreDetail: { ...AI, breakdown: { ...AI.breakdown, ...(be === 'absent' ? {} : { bonus_equity: be }) }, bonusEquityFrom: be === 8.4 ? '<b>post</b> $5 | x' : null } as never }; };

  it('is the sixth row, 98px label column, and shows the AI value with what it read', async () => {
    withBe(8.4);
    await start();
    expect(inCard().getAllByRole('listitem').map((r) => r.firstElementChild?.textContent)).toEqual(['Skills', 'Level', 'Location', 'Pay', 'Bonus & equity', 'Culture']);
    expect(row('Bonus & equity').textContent).toBe('Bonus & equity8.4AI read: <b>post</b> $5 | x');
    expect(inCard().getByRole('list', { name: 'Fit breakdown' }).className).toContain('grid-cols-[98px_');
  });

  it('not stated: an empty bar, and rating it makes it yours and goes in the draft', async () => {
    withBe(null);
    await start();
    expect(row('Bonus & equity').textContent).toBe('Bonus & equitynot stated');
    expect(slider('Bonus & equity').value).toBe('0'); // an empty, draggable bar: the post says nothing
    drag('Bonus & equity', '7');
    expect(row('Bonus & equity').textContent).toBe(`Bonus & equitynot stated7.0${copy.yours.badge}Not stated in the post, so the AI left it out. Your rating counts against the AI overall.`);
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { bonus_equity: 7 } }]));
  });

  it('scored before the row existed: not scored yet, and Re-score runs the single-job score run', async () => {
    withBe('absent');
    server.use(http.post('*/api/jobs/:id/run', async ({ request }) => { await record(request); return HttpResponse.json({}); }));
    await start();
    expect(row('Bonus & equity').textContent).toBe('Bonus & equitynot scored yetScored before this row existed. Re-score');
    fireEvent.click(within(row('Bonus & equity')).getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('Re-score is disabled while the card has a request out', async () => {
    withBe('absent');
    await start();
    expect(disabled(within(row('Bonus & equity')).getByRole('button', { name: 'Re-score' }))).toBe(false);
    drag('Location', '4');
    let release = () => undefined as void;
    hold = new Promise((r) => { release = r; });
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toHaveLength(1));
    const b = within(row('Bonus & equity')).getByRole('button', { name: 'Re-score' });
    expect(disabled(b)).toBe(true);
    fireEvent.click(b);
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.url.endsWith('/run'))).toEqual([]);
  });

  it('Re-score is hidden while a score run is in progress', async () => {
    withBe('absent');
    d = { ...d, progress: { step: 4, label: 'x' } };
    await start();
    expect(within(row('Bonus & equity')).queryByRole('button', { name: /Re-scor/ })).toBeNull();
  });

  it('scored before the row existed and rated in the draft: the note adds that your rating counts against the AI overall', async () => {
    withBe('absent');
    await start();
    drag('Bonus & equity', '7');
    expect(row('Bonus & equity').textContent).toBe(`Bonus & equitynot scored yet7.0${copy.yours.badge}Scored before this row existed. Re-score Your rating counts against the AI overall until then.`);
  });
});
