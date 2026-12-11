import { Profiler, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, effectiveScore, type JobDetail, type JobsData, type YourScores } from '@jh/shared';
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
  const e = effectiveScore(d.scoreDetail, mine);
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
const value = (label: string) => within(row(label)).getAllByRole('button')[0];
const box = (label: string) => inCard().getByRole('textbox', { name: `Your ${label} score` });
const type = (label: string, text: string) => fireEvent.change(box(label), { target: { value: text } });
/** Opens the row's box, types, and presses Set. */
const set = (label: string, text: string) => {
  fireEvent.click(value(label));
  type(label, text);
  fireEvent.submit(box(label).closest('form') as HTMLFormElement);
};
const tile = () => inCard().getByTestId('score').textContent;
const callout = () => inCard().getByTestId('callout').textContent;
const saveBtn = (name: string) => inCard().getByRole('button', { name });
const disabled = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true';

describe('Change scores in a rejected card', () => {
  it('skills 8 and location 9 give 5.2, which clears the line: Save and move sends both with the event, toasts, and Undo moves it back (I11)', async () => {
    await start();
    expect(inCard().getByText(copy.rejected.editTitle('Datadog'))).toBeTruthy();
    expect(callout()).toContain(copy.rejected.stays('3.0', 5));
    set('Location', '9');
    set('Skills', '8');
    expect(tile()).toBe('5.2fit'); // the tile reads the live overall
    expect(callout()).toContain(copy.rejected.clears('5.2', 5));
    expect(callout()).toContain('Recomputed');
    expect(row('Location').textContent).toBe(`LocationAI 1.09${copy.yours.badge}`);
    expect((row('Location').querySelector('[data-testid="aimark"]') as HTMLElement).style.left).toBe('10%');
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
    expect(reason().textContent).toBe(copy.rejected.reason(3, 5, false));
    set('Location', '9');
    set('Skills', '8');
    expect(reason().textContent).toBe(copy.rejected.liveReason(5.2, 5));
    expect(reason().textContent).not.toMatch(/below/);
    expect(reason().className).toContain('bg-hi-soft'); // clearing the line reads green, not as a failure
    set('Skills', '4');
    expect(reason().textContent).toMatch(/^Score \d\.\d is below your line of 5\.$/);
    expect(reason().className).toContain('bg-lo-soft');
    fireEvent.click(changeBtn());
    expect(reason().textContent).toBe(copy.rejected.reason(3, 5, false));
  });

  it('the reason is green at exactly the line (5.0 clears it), not only above it', async () => {
    await start();
    set('Skills', '10'); // the AI's 3: +7
    set('Location', '6'); // the AI's 1: +5  -> 3 + 12/6 = 5.0
    const reason = card().querySelector('div[data-reason]') as HTMLElement;
    expect(reason.textContent).toBe(copy.rejected.liveReason(5, 5));
    expect(reason.className).toContain('bg-hi-soft');
  });

  it('a value equal to the AI is no rating: no yours badge, no change, nothing to save', async () => {
    await start();
    set('Level', '6'); // the AI gave level 6
    expect(row('Level').textContent).toBe('Level6.0');
    expect(tile()).toBe('3.0fit');
    expect(saveBtn(copy.rejected.saveStay).getAttribute('aria-disabled')).toBe('true');
    set('Level', '8');
    set('Level', '6');
    expect(row('Level').textContent).toBe('Level6.0'); // a rating typed earlier in the draft is dropped
  });

  it('location 9 alone gives 4.3, still below: Save my scores PUTs it, the job stays with its new tile, focus on Change scores', async () => {
    await start();
    set('Location', '9');
    expect(tile()).toBe('4.3fit');
    expect(callout()).toContain(copy.rejected.stays('4.3', 5));
    expect(inCard().getByTestId('callout').className).not.toMatch(/bg-hi-soft/);
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull());
    expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { location: 9 } }]);
    expect(document.activeElement).toBe(changeBtn());
    expect(tile()).toBe('4.3fit'); // the refetched list
    expect(screen.queryByText(copy.rejected.saveToast('Datadog'))).toBeNull();
  });

  it('typed but not Set: the label, overall and request include it (I14)', async () => {
    await start();
    set('Location', '9');
    fireEvent.click(value('Skills'));
    type('Skills', '8');
    expect(tile()).toBe('5.2fit');
    expect((row('Skills').querySelector('[data-testid="bar"]') as HTMLElement).style.width).toBe('80%');
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ eventId: 10, scores: { location: 9, skills: 8 } });
  });

  it('a box opened and left adds nothing: Save stays disabled on an empty draft (I14)', async () => {
    await start();
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    fireEvent.click(value('Pay'));
    expect((box('Pay') as HTMLInputElement).value).toBe('4');
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    fireEvent.click(saveBtn(copy.rejected.saveStay)); // a keyboard press reaches onClick: it sends nothing
    type('Pay', ''); // emptied: still nothing
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it('"x" disables Save and shows the invalid line as you type; fixing it enables Save (I14)', async () => {
    await start();
    set('Location', '9');
    fireEvent.click(value('Skills'));
    type('Skills', 'x');
    expect(inCard().getByRole('alert').textContent).toBe(copy.yours.invalid);
    expect(box('Skills').getAttribute('aria-invalid')).toBe('true');
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    expect(tile()).toBe('4.3fit'); // the bad text adds nothing
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    type('Skills', '11');
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
    type('Skills', '8');
    expect(inCard().queryByRole('alert')).toBeNull();
    expect(disabled(saveBtn(copy.rejected.saveMove))).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it('switching boxes drops the unset text: label, overall and request read pay unchanged (I14)', async () => {
    await start();
    set('Location', '9');
    fireEvent.click(value('Skills'));
    type('Skills', '8');
    expect(saveBtn(copy.rejected.saveMove)).toBeTruthy();
    fireEvent.click(value('Pay'));
    expect((box('Pay') as HTMLInputElement).value).toBe('4');
    expect(tile()).toBe('4.3fit');
    expect(callout()).toContain(copy.rejected.stays('4.3', 5));
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'PUT', url: '/api/jobs/1/scores', body: { location: 9 } });
  });

  it('Escape and the box × close only the box, focus on the row value; the card keeps Cancel, which closes the editor', async () => {
    await start();
    set('Location', '9');
    fireEvent.click(value('Skills'));
    fireEvent.keyDown(box('Skills'), { key: 'Escape' });
    expect(inCard().queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(value('Skills'));
    expect(row('Location').textContent).toContain('9'); // the draft survives
    fireEvent.click(value('Skills'));
    expect(inCard().getAllByRole('button', { name: 'Cancel' })).toHaveLength(1); // the box's × is not a second "Cancel"
    fireEvent.click(inCard().getByRole('button', { name: 'Close box' }));
    expect(document.activeElement).toBe(value('Skills'));
    expect(inCard().getByRole('list', { name: 'Fit breakdown' })).toBeTruthy();
    fireEvent.click(inCard().getByRole('button', { name: 'Cancel' }));
    expect(inCard().queryByRole('list', { name: 'Fit breakdown' })).toBeNull();
    expect(document.activeElement).toBe(changeBtn());
    expect(tile()).toBe('3.0fit'); // back to the job's own score
    expect(calls).toEqual([]);
  });

  it('↺ drops a drafted score and focuses its value', async () => {
    await start();
    set('Location', '9');
    const reset = within(row('Location')).getByRole('button', { name: 'Reset Location' });
    expect(reset.title).toBe("Back to the AI's Location"); // nothing of yours saved: the draft goes back to the AI's
    reset.focus(); // as a click does: the button it removes had focus
    fireEvent.click(reset);
    expect(row('Location').textContent).toBe('Location1.0');
    expect(document.activeElement).toBe(value('Location'));
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
  });

  it('↺ on a draft over a score you saved says it goes back to yours, and does', async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    set('Culture', '2');
    const reset = within(row('Culture')).getByRole('button', { name: 'Reset Culture' });
    expect(reset.title).toBe('Back to your saved Culture');
    fireEvent.click(reset);
    expect(row('Culture').textContent).toBe(`CultureAI 7.08${copy.yours.badge}`);
  });

  it("setting a saved rating to the AI's value clears it: no yours badge, and Save sends null", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    set('Culture', '7'); // the AI gave culture 7
    expect(row('Culture').textContent).toBe('Culture7.0');
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { culture: null } }]));
  });

  it("a saved rating set to the AI's value shows a ↺ like the panel's: it puts the saved rating back and the draft is empty again", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    set('Culture', '7');
    const undo = within(row('Culture')).getByRole('button', { name: 'Reset Culture' });
    expect(undo.getAttribute('title')).toBe('Back to your saved Culture');
    fireEvent.click(undo);
    expect(row('Culture').textContent).toBe(`CultureAI 7.08${copy.yours.badge}`);
    expect(within(row('Culture')).queryByRole('button', { name: 'Reset Culture' })).toBeNull();
    expect(saveBtn(copy.rejected.saveStay).getAttribute('aria-disabled')).toBe('true'); // nothing changed
    expect(document.activeElement).toBe(value('Culture'));
  });
  it("a criterion you never rated, set to the AI's value, has nothing to undo: no ↺", async () => {
    await start();
    set('Level', '6');
    expect(within(row('Level')).queryByRole('button', { name: 'Reset Level' })).toBeNull();
  });

  it("an open box whose text equals the AI's value, saved without Set, is no rating either: it clears a saved one, or sends nothing", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    fireEvent.click(value('Culture'));
    type('Culture', '7'); // the AI gave culture 7; Save pressed with the box still open
    fireEvent.click(saveBtn(copy.rejected.saveStay));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/api/jobs/1/scores', body: { culture: null } }]));
  });
  it("an open box typed to the AI's value on a criterion you never rated leaves Save inert", async () => {
    await start();
    fireEvent.click(value('Level'));
    type('Level', '6');
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
  });

  it('a score you saved earlier reads yours with no ↺ (↺ drops only a draft), and counts in the overall', async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    expect(row('Culture').textContent).toBe(`CultureAI 7.08${copy.yours.badge}`);
    expect(within(row('Culture')).queryByRole('button', { name: 'Reset Culture' })).toBeNull();
    expect(callout()).toContain(copy.rejected.stays('3.2', 5));
  });

  it("a row's name says what a click does, as the panel's: Set your own on the AI's value, Change your on yours (saved or drafted); the AI tick keeps its title", async () => {
    d = { ...d, yourScores: { culture: 8 } };
    await start();
    expect(value('Skills').getAttribute('aria-label')).toBe('Skills: AI 3.0. Set your own Skills score');
    expect(value('Skills').title).toBe('Set your own Skills score');
    expect(value('Culture').getAttribute('aria-label')).toBe('Culture: yours 8, AI 7.0. Change your Culture score');
    expect(value('Culture').title).toBe('Change your Culture score');
    expect((row('Culture').querySelector('[data-testid="aimark"]') as HTMLElement).title).toBe("AI's 7.0");
    set('Location', '9');
    expect(value('Location').getAttribute('aria-label')).toBe('Location: yours 9, AI 1.0. Change your Location score');
    expect((row('Location').querySelector('[data-testid="aimark"]') as HTMLElement).title).toBe("AI's 1.0");
  });

  it('a job your saved scores already lift above the line: Save and move is enabled with no change and sends only the event', async () => {
    d = { ...d, yourScores: { location: 9, skills: 9 } }; // 3.0 + (8 + 6) / 6 = 5.3, still listed (moved back, then Undo)
    await start();
    expect(callout()).toContain(copy.rejected.clears('5.3', 5));
    expect(disabled(saveBtn(copy.rejected.saveMove))).toBe(false);
    fireEvent.click(value('Pay')); // an untouched box adds nothing and keeps Save on
    expect(disabled(saveBtn(copy.rejected.saveMove))).toBe(false);
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    await screen.findByText(copy.rejected.saveToast('Datadog'));
    expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/move-back', body: { eventId: 10 } }]);
    await waitFor(() => expect(screen.queryByText('Datadog')).toBeNull());
  });

  it('an overall of yours wins over the criteria until Clear your overall: then the criteria clear the line and the move sends overall null', async () => {
    d = { ...d, yourScores: { overall: 3 } };
    await start();
    const overallRow = () => inCard().getByTestId('card-overall');
    expect(overallRow().textContent).toBe(`Overall3${copy.yours.badge}${copy.yours.clearOverall}`);
    set('Location', '9');
    set('Skills', '8');
    expect(callout()).toContain(copy.rejected.stays('3.0', 5)); // yours wins: still below
    fireEvent.click(within(overallRow()).getByRole('button', { name: copy.yours.clearOverall }));
    expect(within(overallRow()).queryByRole('button', { name: copy.yours.clearOverall })).toBeNull();
    expect(document.activeElement).toBe(within(overallRow()).getByRole('button', { name: 'Reset Overall' }));
    expect(callout()).toContain(copy.rejected.clears('5.2', 5));
    expect(tile()).toBe('5.2fit');
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ method: 'POST', url: '/api/jobs/1/move-back', body: { eventId: 10, scores: { location: 9, skills: 8, overall: null } } });
  });

  it('↺ on a cleared overall puts yours back: still below, focus on Clear your overall', async () => {
    d = { ...d, yourScores: { overall: 3 } };
    await start();
    set('Location', '9');
    set('Skills', '8');
    const overallRow = () => inCard().getByTestId('card-overall');
    fireEvent.click(within(overallRow()).getByRole('button', { name: copy.yours.clearOverall }));
    fireEvent.click(within(overallRow()).getByRole('button', { name: 'Reset Overall' }));
    expect(document.activeElement).toBe(within(overallRow()).getByRole('button', { name: copy.yours.clearOverall }));
    expect(callout()).toContain(copy.rejected.stays('3.0', 5));
  });

  it("the callout's first sentence is a status, announced as it changes; the caption is not in it", async () => {
    await start();
    const status = inCard().getByRole('status');
    expect(status.textContent).toBe(copy.rejected.stays('3.0', 5));
    set('Location', '9');
    set('Skills', '8');
    expect(inCard().getByRole('status').textContent).toBe(copy.rejected.clears('5.2', 5));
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
    set('Location', '9');
    set('Skills', '8');
    expect(seen.at(-1)).toBe('5.2 5.2');
    expect(seen.filter((x) => x.split(' ')[0] !== x.split(' ')[1])).toEqual([]);
  });

  it('a draft is dropped when the editor shuts: Cancel, or Change scores again, then reopening starts from the saved scores', async () => {
    await start();
    for (const shut of [() => fireEvent.click(inCard().getByRole('button', { name: copy.rejected.cancel })), () => fireEvent.click(changeBtn())]) {
      set('Location', '9');
      expect(tile()).toBe('4.3fit');
      shut();
      expect(tile()).toBe('3.0fit');
      fireEvent.click(changeBtn());
      await inCard().findByRole('list', { name: 'Fit breakdown' });
      expect(tile()).toBe('3.0fit');
      expect(callout()).toContain(copy.rejected.stays('3.0', 5));
    }
  });

  it("a card row is the detail panel's row: the same markup for the same scores (yours with ↺, the AI's, none)", async () => {
    d = { ...d, scoreDetail: { ...AI, breakdown: { ...AI.breakdown, culture: null as never } } };
    await start();
    set('Location', '9');
    // The panel's Why, for the same job with Location 9 saved (the card's is a draft, so it offers ↺ too).
    const mark = (li: Element) => {
      const c = li.cloneNode(true) as Element;
      for (const e of [c, ...c.querySelectorAll('*')]) e.removeAttribute('data-k');
      return c.outerHTML;
    };
    const card = ['Location', 'Skills', 'Culture'].map((l) => mark(row(l)));
    const panel = render(<QueryClientProvider client={testQueryClient()}><Why d={{ ...d, yourScores: { location: 9 } }} onLearned={() => undefined} /></QueryClientProvider>);
    const inPanel = (label: string) => within(panel.container).getAllByRole('listitem').find((r) => r.firstElementChild?.textContent === label) as HTMLElement;
    expect(['Location', 'Skills', 'Culture'].map((l) => mark(inPanel(l)))).toEqual(card);
  });

  it('no overall of yours: the card shows no Overall row', async () => {
    await start();
    expect(inCard().queryByTestId('card-overall')).toBeNull();
  });

  it('an empty draft below the line keeps Save disabled even with saved scores', async () => {
    d = { ...d, yourScores: { location: 9 } }; // 4.3
    await start();
    expect(disabled(saveBtn(copy.rejected.saveStay))).toBe(true);
  });

  it('a click inside the editor does not open the job', async () => {
    onOpen.mockClear();
    await start();
    fireEvent.click(inCard().getByText(copy.rejected.editHint));
    set('Location', '9');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a 409 shows the server reason, keeps the draft, and refetches the list', async () => {
    await start();
    set('Location', '9');
    set('Skills', '8');
    fail = { status: 409, message: 'Your scores keep it below your line of 6.' };
    const before = gets;
    fireEvent.click(saveBtn(copy.rejected.saveMove));
    expect((await inCard().findByRole('alert')).textContent).toBe('Your scores keep it below your line of 6.');
    expect(row('Location').textContent).toContain('9');
    expect(tile()).toBe('5.2fit');
    await waitFor(() => expect(gets).toBeGreaterThan(before));
    expect(screen.queryByText(copy.rejected.saveToast('Datadog'))).toBeNull();
    expect(screen.getAllByText('Your scores keep it below your line of 6.')).toHaveLength(1); // silent: no error toast
  });

  it.each([500, 400, 0])('any other failure (%s; 0 is no answer) shows the save error and keeps the draft; Save again sends it', async (status) => {
    await start();
    set('Location', '9');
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
    expect(calls.map((c) => c.body)).toEqual([{ location: 9 }, { location: 9 }]);
  });

  describe('a save that fails once its editor is gone says so by toast', () => {
    const holdSave = () => { let release = () => undefined as void; hold = new Promise((r) => { release = r; }); return release; };
    it('Save my scores, then Cancel before it answers', async () => {
      await start();
      set('Location', '9');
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
      set('Location', '9');
      const release = holdSave();
      fireEvent.click(saveBtn(copy.rejected.saveStay));
      await waitFor(() => expect(calls).toHaveLength(1));
      fireEvent.click(inCard().getByRole('button', { name: copy.rejected.cancel }));
      const elsewhere = inCard().getByRole('button', { name: copy.rejected.ok });
      elsewhere.focus();
      release();
      await waitFor(() => expect(tile()).toBe('4.3fit')); // saved, and the list has the new score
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
        set('Location', '9');
        set('Skills', '8');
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
    set('Location', '9');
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
    set('Skills', '8');
    set('Location', '9'); // 5.2: clears 5, not 6
    expect(callout()).toContain(copy.rejected.stays('5.2', 6));
    expect(saveBtn(copy.rejected.saveStay)).toBeTruthy();
  });

  it('a save is one card request: OK, Not right, a second Save and OK all are held while it is out', async () => {
    await start();
    set('Location', '9');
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
    set('Location', '9');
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

  it('not stated: no number, no bar; rating it makes it yours and goes in the draft', async () => {
    withBe(null);
    await start();
    expect(row('Bonus & equity').textContent).toBe('Bonus & equitynot stated');
    expect(row('Bonus & equity').querySelector('[data-testid="bar"]')).toBeNull();
    set('Bonus & equity', '7');
    expect(row('Bonus & equity').textContent).toBe('Bonus & equity7yoursNot stated in the post, so the AI left it out. Your rating counts against the AI overall.');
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
    set('Location', '9');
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
    set('Bonus & equity', '7');
    expect(row('Bonus & equity').textContent).toBe('Bonus & equity7yoursScored before this row existed. Re-score Your rating counts against the AI overall until then.');
  });
});
