import { cleanup, act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy, type JobDetail, type LearnedLine as Line } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, renderWithClient, testQueryClient } from '../../test/fixtures';
import { QueryClientProvider } from '@tanstack/react-query';
import { toast } from '@/lib/messages';
import { render } from '@testing-library/react';
import { DetailSheet } from './DetailSheet';
import { LearnedLine } from './LearnedLine';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const L = copy.learning;
const PAY = { criterion: 'pay', net: -1, because: 'you care about base over equity' } as const;
const adjusted = (o: Partial<Extract<Line, { kind: 'adjusted' }>> = {}): Line => ({ kind: 'adjusted', items: [PAY], before: 5, after: 4, deletedShaped: false, dropped: null, ...o });
const PROGRESS = { progress: { step: 4, label: 'Scoring fit' } } satisfies Partial<JobDetail>;
const onLearned = vi.fn();
const show = (learning: Line, o: Partial<JobDetail> = {}) => renderWithClient(<LearnedLine d={detail(1, { learning, ...o })} onLearned={onLearned} />);
// Within the line: the panel's head has a Re-score of its own.
/** A moved score is one line: it opens to the reasons and what can be done about them. */
const unfold = (line = screen.getByTestId('learned-line')) => { const t = line.querySelector('button[aria-expanded="false"]'); if (t) fireEvent.click(t); };
const btn = (name: string) => screen.queryByTestId('learned-line') && within(screen.getByTestId('learned-line')).queryByRole('button', { name });

beforeEach(() => { onLearned.mockClear(); vi.mocked(toast.error).mockClear(); });

describe('LearnedLine copy', () => {
  it('adjusted is one line with the two scores; it opens to each move and its reason, what the scorer learned and Don\'t adjust', () => {
    show(adjusted());
    const head = screen.getByRole('button', { name: 'Lowered from 5.0 to 4.0 by what it learned from you' });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('adjusted')).toBeNull();
    expect(btn(L.dontAdjust)).toBeNull();
    unfold();
    expect([...screen.getByTestId('adjusted').querySelectorAll('li')].map((li) => li.textContent)).toEqual(['pay −1, you care about base over equity']);
    expect(btn(L.seeLearned)).toBeTruthy();
    expect(btn(L.dontAdjust)).toBeTruthy();
    expect(btn(L.rescore)).toBeNull();
  });

  it('a raised score says raised, each move bold and not its reason', () => {
    const items = [PAY, { criterion: 'level', net: 0.5, because: 'Staff-level scope with a Senior title' }] as const;
    show(adjusted({ items: [...items], before: 7, after: 7.6 }));
    expect(screen.getByRole('button', { name: 'Raised from 7.0 to 7.6 by what it learned from you' })).toBeTruthy();
    unfold();
    expect([...screen.getByTestId('adjusted').querySelectorAll('b')].map((b) => b.textContent)).toEqual(['pay −1', 'level +0.5']);
  });

  it.each([['no before (a dealbreaker capped it)', null], ['the same score as shown', 4.04]])('adjusted with %s names no numbers', (_l, before) => {
    show(adjusted({ before }));
    expect(screen.getByRole('button', { name: 'Adjusted pay by what it learned from you' })).toBeTruthy();
  });

  it('adjusted by a deleted preference says so with Re-score; a drop in agreement shows its count', () => {
    show(adjusted({ deletedShaped: true, dropped: { within: 5, of: 10, wasWithin: 8, wasOf: 10 } }));
    expect(screen.getByText(L.deletedShaped)).toBeTruthy();
    expect(screen.getByText(L.matchedOnly(5))).toBeTruthy();
    expect(btn(L.rescore)).toBeTruthy();
  });

  it('only deleted preferences moved it: the deleted line alone, with Re-score', () => {
    show({ kind: 'deletedOnly' });
    expect(screen.getByText(L.deletedShaped)).toBeTruthy();
    expect(screen.queryByTestId('adjusted')).toBeNull();
    expect(btn(L.dontAdjust)).toBeNull();
    expect(btn(L.rescore)).toBeTruthy();
  });

  it.each([
    ['done', L.noAdjust.done, L.adjustAgain],
    ['live', L.noAdjust.live, null],
    ['rescore', L.noAdjust.rescore, L.rescore],
  ] as const)('not adjusted at your request (%s)', (state, text, button) => {
    show({ kind: 'noAdjust', state });
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(button ? [button] : []);
  });

  it.each([
    [{ kind: 'nothing', deletedGone: null }, L.nothing, null],
    [{ kind: 'off', deletedGone: null }, L.off, null],
    [{ kind: 'noPrefs', deletedGone: null }, L.noPrefs, null],
    [{ kind: 'scoredBefore', deletedGone: null }, L.scoredBefore, L.rescore],
    [{ kind: 'below', rated: 0, deletedGone: null }, 'Not adjusted. Rate this job yourself to start teaching the scorer.', L.seeLearned],
    [{ kind: 'below', rated: 3, deletedGone: null }, 'Not adjusted yet: the scorer has learned from 3 of 5 jobs. Rate or comment on 2 more jobs before they change scores.', L.seeLearned],
  ] as [Line, string, string | null][])('%o reads its line', (line, text, button) => {
    show(line);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(button ? [button] : []);
  });

  it('a now-deleted preference that adjusted an earlier score says it no longer applies', () => {
    show({ kind: 'nothing', deletedGone: 'level' });
    expect(screen.getByText('The level preference you deleted no longer applies here.')).toBeTruthy();
  });

  it('a kind this page does not know shows no line at all', () => {
    show({ kind: 'later' } as unknown as Line);
    expect(screen.queryByTestId('learned-line')).toBeNull();
  });

  it('shows nothing for a job with no line', () => {
    const { container } = renderWithClient(<LearnedLine d={detail(1)} onLearned={onLearned} />);
    expect(container.textContent).toBe('');
  });

  it.each([
    ['noAdjust rescore', { kind: 'noAdjust', state: 'rescore' }],
    ['deleted shaped', adjusted({ deletedShaped: true })],
    ['deletedOnly', { kind: 'deletedOnly' }],
    ['scoredBefore', { kind: 'scoredBefore', deletedGone: null }],
  ] as [string, Line][])('%s hides Re-score while a pipeline step runs', (_n, line) => {
    show(line, PROGRESS);
    expect(btn(L.rescore)).toBeNull();
  });

  it('See what the scorer learned calls onLearned', () => {
    show(adjusted());
    unfold();
    fireEvent.click(btn(L.seeLearned) as HTMLElement);
    expect(onLearned).toHaveBeenCalledTimes(1);
  });
});

describe('LearnedLine actions', () => {
  let job: JobDetail;
  const sent: { url: string; body: unknown }[] = [];
  let status = 200;
  // The server: a PUT adjust or a score run answers with the job re-scoring under the line it then shows.
  let qc: ReturnType<typeof testQueryClient>;
  const serve = (d: JobDetail, next: Line) => {
    job = d;
    const record = async ({ request }: { request: Request }) => {
      sent.push({ url: new URL(request.url).pathname, body: await request.json() });
      if (status >= 400) return HttpResponse.json({ message: 'boom' }, { status });
      job = { ...job, ...PROGRESS, learning: next };
      return HttpResponse.json(job);
    };
    server.use(
      http.get('*/api/jobs/:id', () => HttpResponse.json(job)),
      http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
      http.put('*/api/jobs/:id/adjust', record),
      http.post('*/api/jobs/:id/run', record),
    );
    qc = testQueryClient();
    render(<QueryClientProvider client={qc}><DetailSheet id={d.id} onClose={() => undefined} /></QueryClientProvider>);
  };
  beforeEach(() => { sent.length = 0; status = 200; });

  it.each([
    [L.dontAdjust, adjusted(), { kind: 'noAdjust', state: 'live' }, '/api/jobs/1/adjust', { adjust: false }],
    [L.adjustAgain, { kind: 'noAdjust', state: 'done' }, { kind: 'scoredBefore', deletedGone: null }, '/api/jobs/1/adjust', { adjust: true }],
    [L.rescore, { kind: 'scoredBefore', deletedGone: null }, { kind: 'scoredBefore', deletedGone: null }, '/api/jobs/1/run', { kind: 'score' }],
    // The next line has a See what the scorer learned where the pressed button was: it is a new button, never the pressed one renamed.
    [L.adjustAgain, { kind: 'noAdjust', state: 'done' }, { kind: 'below', rated: 3, deletedGone: null }, '/api/jobs/1/adjust', { adjust: true }],
    [L.rescore, { kind: 'deletedOnly' }, { kind: 'below', rated: 3, deletedGone: null }, '/api/jobs/1/run', { kind: 'score' }],
    [L.rescore, { kind: 'noAdjust', state: 'rescore' }, { kind: 'noAdjust', state: 'done' }, '/api/jobs/1/run', { kind: 'score' }],
  ] as [string, Line, Line, string, unknown][])('%s sends its request, and focus stays on the line when the button goes', async (name, line, next, url, body) => {
    serve(detail(1, { learning: line }), next);
    unfold(await screen.findByTestId('learned-line'));
    const b = await within(await screen.findByTestId('learned-line')).findByRole('button', { name });
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(btn(name)).toBeNull());
    expect(sent).toEqual([{ url, body }]);
    expect(document.activeElement).toBe(screen.getByTestId('learned-line'));
  });

  it('once you move focus out of the line, a later loss of focus is not brought back to it', async () => {
    serve(detail(1, { learning: adjusted() }), { kind: 'noAdjust', state: 'live' });
    unfold(await screen.findByTestId('learned-line'));
    const off = await within(await screen.findByTestId('learned-line')).findByRole('button', { name: L.dontAdjust });
    off.focus(); // as a browser does on a press
    fireEvent.click(off);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('learned-line')));
    const away = document.querySelector<HTMLElement>('[data-job-title]')!;
    act(() => away.focus());
    act(() => away.blur());
    job = { ...job, learning: { kind: 'noAdjust', state: 'done' } };
    await act(() => qc.invalidateQueries());
    await within(screen.getByTestId('learned-line')).findByRole('button', { name: L.adjustAgain });
    // The pane holds focus that was lost in it; it does not go back to the line.
    expect(document.activeElement).toBe(document.querySelector('[data-job-host]'));
  });

  it('a failed Don\'t adjust says so in the panel and keeps the button', async () => {
    status = 500;
    serve(detail(1, { learning: adjusted() }), { kind: 'noAdjust', state: 'live' });
    unfold(await screen.findByTestId('learned-line'));
    fireEvent.click(await within(await screen.findByTestId('learned-line')).findByRole('button', { name: L.dontAdjust }));
    expect((await screen.findByRole('alert')).textContent).toBe(L.lineError);
    expect(btn(L.dontAdjust)).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a Don\'t adjust that fails after the panel closed says so in a toast', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    serve(detail(1, { learning: adjusted() }), { kind: 'noAdjust', state: 'live' });
    server.use(http.put('*/api/jobs/:id/adjust', async () => { await gate; return HttpResponse.json({ message: 'boom' }, { status: 500 }); }));
    vi.mocked(toast.error).mockClear();
    unfold(await screen.findByTestId('learned-line'));
    fireEvent.click(await within(await screen.findByTestId('learned-line')).findByRole('button', { name: L.dontAdjust }));
    cleanup();
    open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(L.lineError, { id: 'learned-1' }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('a refused Re-score says why', async () => {
    status = 400;
    serve(detail(1, { learning: { kind: 'scoredBefore', deletedGone: null } }), { kind: 'scoredBefore', deletedGone: null });
    fireEvent.click(await within(await screen.findByTestId('learned-line')).findByRole('button', { name: L.rescore }));
    expect((await screen.findByRole('alert')).textContent).toBe('boom');
  });

  it('a press while one is out sends nothing more', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    serve(detail(1, { learning: adjusted() }), { kind: 'noAdjust', state: 'live' });
    server.use(http.put('*/api/jobs/:id/adjust', async ({ request }) => { sent.push({ url: 'adjust', body: await request.json() }); await gate; job = { ...job, learning: { kind: 'noAdjust', state: 'live' } }; return HttpResponse.json(job); }));
    unfold(await screen.findByTestId('learned-line'));
    const b = await within(await screen.findByTestId('learned-line')).findByRole('button', { name: L.dontAdjust });
    fireEvent.click(b);
    fireEvent.click(b);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(sent).toHaveLength(1);
    open();
    await waitFor(() => expect(btn(L.dontAdjust)).toBeNull());
  });
});
