import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { localDay, overall, shares, type ApplyRunDetail, type ApplyRunView, type JobDetail, type JobsData, type ScoreOutput, type YourScores } from '@jh/shared';
import { useFollowJobs, useJob, useJobs } from '@/api/hooks';
import { server } from '../../test/setup';
import { detail, job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { inboxLists } from '../../lib/lists';
import { ApplyingPage } from '../applying/ApplyingPage';
import { ApplyPanel, RunScore } from '../applying/ApplyPanel';
import { JobCard } from '../board/JobCard';
import { JobRow, type RowActs } from '../inbox/JobRow';
import { SearchResults } from '../shell/SearchResults';
import { DetailSheet } from './DetailSheet';

const AI: ScoreOutput = { score: 5, rationale: 'Fits well.', strengths: ['TS'], gaps: ['Cobol'], dealbreakersHit: [], breakdown: { skills: 7, level: 6, location: 10, pay: 5, culture: 6 } };
const RULES = { weights: { skills: 5, level: 1, location: 1, pay: 1, culture: 1, bonus_equity: 1 }, share: 80, line: 7 };

/** A job whose numbers are the API's: by the shared rule, with a match of 8.1. */
const matched = (o: Partial<JobDetail> = {}, mine: YourScores = {}) => {
  const e = overall(AI, mine, RULES, 8.1);
  return detail(1, { scoreDetail: AI, scoreWeights: RULES.weights, scoreShare: 80, scoreLine: 7, skillScore: 8.1, score: e.score, yourScores: mine, ...o });
};
const pending = () => matched({ matching: true, score: null, skillScore: null, learning: { kind: 'nothing', deletedGone: null } });

const serve = (d: () => JobDetail) => server.use(
  http.get('*/api/jobs/:id', () => HttpResponse.json(d())),
  http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
);
const open = async (d: JobDetail) => {
  serve(() => d);
  renderWithClient(<DetailSheet id={1} onClose={vi.fn()} />);
  await screen.findByRole('button', { name: 'Close' });
};
const tile = () => screen.getByTestId('score');
const why = () => screen.getByTestId('why');
const row = (label: string) => within(screen.getByRole('list', { name: 'Score breakdown' })).getAllByRole('listitem').find((r) => r.firstElementChild?.textContent === label)!;
const share = (label: string) => within(row(label)).queryByTestId('share')?.textContent;
const box = () => screen.getByTestId('overall').textContent!.replace(/\s+/g, ' ');
/** What stands first of each pair comes first on the page. */
const inOrder = (...nodes: Element[]) => nodes.slice(1).every((n, i) => !!(nodes[i].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING));

describe('Why with a skill match', () => {
  it('is in order: breakdown, the AI text, strengths and gaps, what it learned', async () => {
    await open(matched({ learning: { kind: 'nothing', deletedGone: null } }));
    expect(inOrder(screen.getByRole('list', { name: 'Score breakdown' }), screen.getByText('Fits well.'), screen.getByText('Strengths'), screen.getByTestId('learned-line'))).toBe(true);
  });

  it('keeps the line that says why there is no score above the rows', async () => {
    await open(detail(1, { scoreDetail: null, byHand: true, score: null }));
    expect(inOrder(screen.getByRole('button', { name: 'Score it with AI' }), screen.getByRole('list', { name: 'Score breakdown' }))).toBe(true);
  });

  it('puts each share beside its criterion, the match in the Skills row, and says what skills count for', async () => {
    await open(matched({ scoreDetail: { ...AI, learned: { adjustments: [{ criterion: 'skills', delta: 1, because: 'x' }] } } as never }));
    expect([share('Skills'), share('Level'), share('Culture'), share('Bonus and equity')]).toEqual(['80%', '5%', '5%', undefined]);
    expect(row('Skills').textContent).toContain('8.1');
    expect(row('Skills').textContent).not.toMatch(/7\.0|6\.0/); // neither the AI's Skills nor its number before what was learned
    expect(box()).toBe(`${matched().score!.toFixed(1)} overall. Skills count for 80%.`);
  });

  it('strikes no overall beside yours: the AI average is not what your rating replaced', async () => {
    await open(matched({}, { level: 10 }));
    expect(screen.getByTestId('overall').querySelector('s')).toBeNull();
  });

  it('shows while editing the number the API returns for the same ratings', async () => {
    await open(matched());
    fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
    const slide = (label: string, v: number) => fireEvent.change(within(row(label)).getByRole('slider'), { target: { value: String(v) } });
    slide('Skills', 3);
    const want = overall(AI, { skills: 3 }, RULES, 8.1);
    expect(box()).toContain(`${want.score!.toFixed(1)} overall`);
    // A match and ratings that would carry a low-paid job over the line are held just under it, as on the server.
    slide('Skills', 10);
    slide('Level', 0);
    slide('Location', 4);
    slide('Pay', 2);
    const mine = { skills: 10, level: 0, location: 4, pay: 2 };
    const held = overall(AI, mine, RULES, 8.1);
    expect([held.held, held.score]).toEqual(['pay', 6.9]);
    expect(box()).toContain('6.9 overall');
    expect(share('Skills')).toBe(`${shares(AI, mine, RULES.weights, RULES.share!).skills}%`);
  });

  it('takes a drag back to the match as no rating, and strikes the match, not the AI Skills, beside yours', async () => {
    await open(matched({ skillScore: 8 }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
    const slide = (v: number) => fireEvent.change(within(row('Skills')).getByRole('slider'), { target: { value: String(v) } });
    slide(3);
    expect(row('Skills').querySelector('s')!.textContent).toContain('8.0');
    slide(8);
    expect(row('Skills').querySelector('s')).toBeNull();
  });

  /** What the Skills row calls the number your rating stands against: the struck title and hidden word, the slider's name, the reset. */
  const words = (label: string) => {
    const r = within(row(label));
    const struck = row(label).querySelector('s')!;
    return [struck.title, struck.querySelector('.sr-only')!.textContent, r.getByRole('slider').getAttribute('aria-label'), r.getByRole('button', { name: `Reset ${label}` }).title];
  };
  const rate = (label: string, v: number) => fireEvent.change(within(row(label)).getByRole('slider'), { target: { value: String(v) } });

  it('names the match, not the AI, on a Skills row with a match behind it', async () => {
    await open(matched());
    fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
    expect(within(row('Skills')).getByRole('slider').getAttribute('aria-label')).toBe('Skills: skill match 8.1. Set your own Skills score');
    rate('Skills', 3);
    rate('Level', 3);
    expect(words('Skills')).toEqual(['Skill match', 'Skill match ', 'Skills: yours 3.0, skill match 8.1. Change your Skills score', 'Back to the skill match']);
    expect(words('Level')).toEqual(['AI\'s score', 'AI ', 'Level: yours 3.0, AI 6.0. Change your Level score', 'Back to the AI\'s Level']);
  });

  it('keeps the AI words on the Skills row with no match', async () => {
    await open(matched({ skillScore: null, score: 7 }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
    rate('Skills', 3);
    expect(words('Skills')).toEqual(['AI\'s score', 'AI ', 'Skills: yours 3.0, AI 7.0. Change your Skills score', 'Back to the AI\'s Skills']);
  });

  it('counts your own Skills by the match share when the job has no match', async () => {
    await open(matched({ skillScore: null, score: 7 }));
    expect(box()).toContain('AI\'s');
    fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
    expect(share('Skills')).toBeUndefined();
    fireEvent.change(within(row('Skills')).getByRole('slider'), { target: { value: '9' } });
    expect(box()).toBe(`${overall(AI, { skills: 9 }, RULES, null).score!.toFixed(1)} overall. Skills count for 80%.`);
    expect(share('Skills')).toBe('80%');
  });

  it('looks as before with the match off: no shares, the old caption, the AI Skills', async () => {
    await open(matched({ scoreShare: null, skillScore: null, score: 6.8 }));
    expect([share('Skills'), share('Level')]).toEqual([undefined, undefined]);
    expect(box()).toContain('average of the AI\'s scores below');
    expect(box()).not.toContain('Skills count');
    expect(row('Skills').textContent).toContain('7.0');
  });
});

describe('a job whose skills are being matched', () => {
  it('spins in the tile and says so, keeps the AI text, and draws no rows, score or learned line', async () => {
    await open(pending());
    expect(within(tile()).getByLabelText('Working')).toBeTruthy();
    expect(within(why()).getByRole('status').textContent).toBe('Matching your skills. About half a minute.');
    expect(within(why()).getByText('Fits well.')).toBeTruthy();
    expect(within(why()).getByText('Strengths')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Score breakdown' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit scores' })).toBeNull();
    expect(screen.queryByTestId('learned-line')).toBeNull();
    expect(screen.queryByText('No score yet.')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Why' })).toBeTruthy();
  });

  it('keeps its Why when it has nothing else that would give one', async () => {
    await open({ ...pending(), byHand: false, unscored: false, noProfile: false });
    expect(screen.getByTestId('why')).toBeTruthy();
  });

  it('spins in the tile of a possible copy too, not the copy check', async () => {
    await open({ ...pending(), moved: { eventId: 1, confidence: 90 }, duplicateOf: { id: 2, company: 'B', title: 'T', status: 'ingested', history: [], url: '' } as never, matchConfidence: 90 });
    expect(within(tile()).getByLabelText('Working')).toBeTruthy();
  });

  const list = (j: Parameters<typeof job>[1]) => ({ jobs: [job(1, j)] } as unknown as JobsData);
  const Probe = () => <><p>{useJob(1).data?.score ?? 'none'}</p><p>{useJobs().data?.jobs[0].score ?? 'none'}</p></>;
  it('is polled every 2 s, list and detail, until the match is in', async () => {
    let done = false, reads = 0, lists = 0;
    serve(() => { reads++; return done ? matched() : pending(); });
    server.use(http.get('*/api/jobs', () => { lists++; return HttpResponse.json(list(done ? { score: 8 } : { score: null, matching: true })); }));
    vi.useFakeTimers();
    try {
      renderWithClient(<Probe />);
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await pass(10);
      expect([reads, lists]).toEqual([1, 1]);
      await pass(2100);
      expect([reads, lists]).toEqual([2, 2]); // still matching: asked again
      await pass(2000);
      expect([reads, lists]).toEqual([3, 3]);
      done = true;
      await pass(2000);
      expect([reads, lists]).toEqual([4, 4]);
      await pass(10_000);
      expect([reads, lists]).toEqual([4, 4]);
    } finally { cleanup(); vi.useRealTimers(); }
  });

  // A held match leaves the job waiting with its AI score and no poll of the detail, so the list is what says it settled.
  it.each([
    ['its score moves', { score: 6.9 }, { score: 7.8 }],
    ['it starts to be matched', { score: 6.9 }, { score: 6.9, matching: true as const }],
  ])('has its open detail read again once when in the list %s and its status stays', async (_, before, after) => {
    let reads = 0;
    let now = before;
    serve(() => { reads++; return detail(1, now); });
    const qc = testQueryClient();
    server.use(http.get('*/api/jobs', () => HttpResponse.json(list(now))));
    const Follow = () => { useFollowJobs(useJobs().data?.jobs); return <p>{useJob(1).data?.score ?? 'none'}</p>; };
    render(<QueryClientProvider client={qc}><Follow /></QueryClientProvider>);
    await waitFor(() => expect([reads, qc.getQueryData<JobsData>(['jobs'])?.jobs[0].score]).toEqual([1, 6.9]));
    now = after;
    await act(() => qc.invalidateQueries({ queryKey: ['jobs'] }));
    await waitFor(() => expect(reads).toBe(2));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(reads).toBe(2);
  });

  it('is a spinner with no "Not scored" in its Inbox row, and spins on its Board card', () => {
    const j = job(1, { score: null, matching: true });
    renderWithClient(<ul><JobRow job={j} list="decide" today={localDay()} line={7} acts={{} as RowActs} selected={false} notSaved={false} noProfile={false} applyOn={false} /></ul>);
    expect(within(tile()).getByLabelText('Working')).toBeTruthy();
    expect(screen.queryByText(/Not scored/)).toBeNull();
    cleanup();
    renderWithClient(<JobCard job={j} today={localDay()} onOpen={vi.fn()} draggable={false} />);
    expect(within(tile()).getByLabelText('Working')).toBeTruthy();
  });

  it('spins on an apply run, which says nothing of a match itself; a finished one takes the list score', async () => {
    const r = { id: 9, jobId: 1, score: null } as ApplyRunView;
    server.use(http.get('*/api/jobs', () => HttpResponse.json(list({ score: null, matching: true }))));
    renderWithClient(<RunScore r={r} className="" />);
    await waitFor(() => expect(within(tile()).getByLabelText('Working')).toBeTruthy());
    cleanup();
    server.use(http.get('*/api/jobs', () => HttpResponse.json(list({ score: 8.2 }))));
    renderWithClient(<RunScore r={{ ...r, score: 6 }} className="" />);
    await waitFor(() => expect(tile().textContent).toBe('8.2'));
  });

  it('spins on an apply run with an old score of its own, while the list has none', async () => {
    server.use(http.get('*/api/jobs', () => HttpResponse.json(list({ score: null, matching: true }))));
    renderWithClient(<RunScore r={{ id: 9, jobId: 1, score: 6 } as ApplyRunView} className="" />);
    await waitFor(() => expect(within(tile()).getByLabelText('Working')).toBeTruthy());
    expect(tile().textContent).not.toContain('6');
    cleanup();
    // Not being matched either: the list's "no number" still beats the run's old one.
    server.use(http.get('*/api/jobs', () => HttpResponse.json(list({ score: null }))));
    renderWithClient(<RunScore r={{ id: 9, jobId: 1, score: 6 } as ApplyRunView} className="" />);
    await waitFor(() => expect(tile().textContent).not.toContain('6'));
  });

  const run = { id: 9, jobId: 1, company: 'Co', title: 'Engineer', score: 6, state: 'queued', reason: null, turn: null, pos: 1, filled: false, line: '', startedAt: null, endedAt: null, jobBack: false } as ApplyRunView;
  const detailRun: ApplyRunDetail = {
    ...run, state: 'running', pos: null, control: 'agent', steps: [], questions: [], drafts: [], review: null, closeAt: null, keepOpenMin: 10,
    record: null, host: 'x.com', stepOf: null, page: 1, appliedBefore: null, savedResume: null, pageUrl: null, reopenOf: null, opening: false, startBlock: null,
  };
  it.each([
    ['the Applying list', () => <ApplyingPage onOpenRun={vi.fn()} onOpenJob={vi.fn()} onInbox={vi.fn()} />],
    ['the run panel', () => <ApplyPanel runId={9} mode="side" onMode={vi.fn()} onClose={vi.fn()} onOpenJob={vi.fn()} onSettings={vi.fn()} />],
  ])('spins on %s, not the run\'s old score', async (_, ui) => {
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json(list({ score: null, matching: true }))),
      http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [run], finished: [], paused: false, enabled: true, needsYou: 0 })),
      http.get('*/api/apply/runs/:id', () => HttpResponse.json(detailRun)),
      http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    );
    renderWithClient(ui(), false);
    await waitFor(() => expect(within(tile()).getByLabelText('Working')).toBeTruthy());
    expect(tile().textContent).not.toContain('6');
  });

  it('spins in the search results', () => {
    renderWithClient(<SearchResults jobs={[job(1, { score: null, matching: true })]} query="x" ctx={{ today: localDay(), rejected: [] }} onOpen={vi.fn()} onClear={vi.fn()} />);
    expect(within(tile()).getByLabelText('Working')).toBeTruthy();
  });

  it('sorts as not scored', () => {
    const jobs = [job(1, { score: null, matching: true }), job(2, { score: 0.5 })];
    expect(inboxLists(jobs, { today: localDay(), rejected: [] }).decide.map((j) => j.id)).toEqual([2, 1]);
  });
});
