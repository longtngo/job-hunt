import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, ErrorKind, type JobDetail } from '@jh/shared';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

export const detail = (id: number, o: Partial<JobDetail> = {}): JobDetail => ({
  ...job(id), notes: '', timeline: [{ fromStatus: null, toStatus: 'initialized', outcome: null, note: null, at: '2026-11-19T10:00:00.000Z' }],
  noProfile: false, rounds: [], profileVersion: null, scoredAt: null,
  parse: { companyName: 'Acme', positionTitle: 'Engineer', location: 'Berlin', workMode: 'Remote', salary: null, technologies: ['Go'], description: 'Build things.', benefits: [], companyClaims: [] },
  research: { facts: [
    { key: 'size', value: '~1,000 employees', sources: ['https://linkedin.com/company/acme'], vsPost: 'confirmed' },
    { key: 'employee_sentiment', value: 'Mostly positive', sources: [], vsPost: 'not_in_post' },
    { key: 'benefits', value: 'Soft PTO cap', sources: ['https://reddit.com/r/x'], vsPost: 'conflicting' },
  ] },
  scoreDetail: { score: 7, rationale: 'Strong match.', strengths: ['TS'], gaps: ['Go'], dealbreakersHit: [] },
  ...o,
});

const settle = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); }); // lets in-flight query results land inside act
const BAD = ['java', 'script:alert(1)'].join(''); // built so lint's script-URL rule does not flag the fixture
const calls: { method: string; url: string; body: unknown }[] = [];
const rec = (method: string, res: () => Response = () => HttpResponse.json({})) => async ({ request }: { request: Request }) => {
  const text = await request.text();
  calls.push({ method, url: new URL(request.url).pathname + new URL(request.url).search, body: text ? JSON.parse(text) : undefined });
  return res();
};
const resRun = (id: number, state: string, o: object = {}) => ({ id, kind: 'research', state, error: null, outputJson: state === 'done' ? JSON.stringify({ facts: [{ key: 'news', value: `fact ${id}`, sources: [], vsPost: 'not_in_post' }] }) : null, createdAt: '2026-11-18T10:00:00.000Z', roundId: null, ...o });
const serveRuns = (kind: string, rows: object[]) => server.use(http.get('*/api/jobs/:id/runs', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('kind') === kind ? rows : [])));
const serve = (d: JobDetail) => server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
const open = async (d: JobDetail, onClose = vi.fn()) => {
  serve(d);
  renderWithClient(<DetailSheet id={d.id} onClose={onClose} />);
  await screen.findByRole('button', { name: 'Close' });
  return onClose;
};
beforeEach(() => {
  calls.length = 0;
  vi.mocked(toast.error).mockClear();
  server.use(
    http.patch('*/api/jobs/:id', rec('PATCH')), http.patch('*/api/jobs/:id/status', rec('PATCH')), http.post('*/api/jobs/:id/run', rec('POST')),
    http.post('*/api/jobs/:id/rounds', rec('POST')), http.patch('*/api/rounds/:id', rec('PATCH')), http.post('*/api/rounds/:id/research', rec('POST')),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
  );
});

describe('DetailSheet', () => {
  it('renders nothing when id is null', () => {
    renderWithClient(<DetailSheet id={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sections appear in order Why, Interview rounds, Job description, Company, Timeline, Notes', async () => {
    await open(detail(1));
    expect(screen.getAllByTestId('section-title').map((e) => e.textContent)).toEqual(['Why 7.0', 'Interview rounds', 'Job description', 'Company', 'Timeline', 'Notes']);
  });

  it('Collapse all hides every section body and the toggle flips; Expand all restores', async () => {
    await open(detail(1));
    expect(screen.getByText('Strong match.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByText('Strong match.')).toBeNull();
    expect(screen.queryByText('Build things.')).toBeNull();
    expect(screen.queryByLabelText('Notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('Strong match.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
  });

  it('one section collapses on its own and the toggle then offers Expand all', async () => {
    await open(detail(1));
    fireEvent.click(screen.getByText('Job description'));
    expect(screen.queryByText('Build things.')).toBeNull();
    expect(screen.getByText('Strong match.')).toBeTruthy();
  });

  it('status select names the system statuses in the user\'s words: an Inbox job reads Inbox', async () => {
    await open(detail(1, { status: 'ingested' }));
    expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toBe('Inbox');
  });

  it('status select disables Initialized and Ingested; Done opens the outcome dialog, confirm PATCHes', async () => {
    await open(detail(1, { status: 'applied' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    expect(screen.getByRole('option', { name: 'Being read' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('option', { name: 'Inbox' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    expect(await screen.findByText(/How did Co1 end/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep in Applied' })).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Move to Done' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'done', outcome: 'Rejected' } }]));
  });

  it('Done on a job still in the Inbox asks "Pass on" and sends Abandoned, with no outcome choice', async () => {
    await open(detail(1, { status: 'ingested' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    const dlg = await screen.findByRole('dialog', { name: 'Pass on Co1?' });
    expect(within(dlg).queryAllByRole('radio')).toEqual([]);
    expect(within(dlg).getByRole('button', { name: 'Keep in Inbox' })).toBeTruthy();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Pass' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'done', outcome: 'Abandoned' } }]));
  });

  it('a plain status change PATCHes at once', async () => {
    await open(detail(1, { status: 'applied' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Screening' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1/status', body: { status: 'screening' } }]));
  });

  it('actions: Re-run research and Re-score post runs; Open original post links the url; Archive patches then closes', async () => {
    const onClose = await open(detail(1));
    expect(screen.getByRole('link', { name: 'Open original post' }).getAttribute('href')).toBe('https://x.test/1');
    fireEvent.click(screen.getByRole('button', { name: 'Re-run research' }));
    fireEvent.click(screen.getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ kind: 'research' }, { kind: 'score' }]));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/jobs/1', body: { archived: true } });
  });

  it('a failed Archive keeps the sheet open', async () => {
    server.use(http.patch('*/api/jobs/:id', () => new HttpResponse('{"message":"boom"}', { status: 500 })));
    const onClose = await open(detail(1));
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy());
    await settle(50);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stale banner appears only when stale and Re-score posts a score run', async () => {
    await open(detail(1));
    expect(screen.queryByText(/older version of your profile/)).toBeNull();
  });

  it('stale banner text and its Re-score button', async () => {
    await open(detail(1, { stale: true }));
    const banner = screen.getByText(/This score used an older version of your profile/).parentElement as HTMLElement;
    fireEvent.click(within(banner).getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('a never-scored job: the Score section says so, no banner, no "Why no score yet"; the toolbar Re-score posts a score run', async () => {
    await open(detail(1, { score: null, scoreDetail: null, unscored: true }));
    expect(screen.getByText('Score', { selector: '[data-testid="section-title"]' })).toBeTruthy();
    expect(screen.getByText('No score yet. Re-score to get one.')).toBeTruthy();
    expect(screen.queryByText('Not scored yet.')).toBeNull();
    expect(screen.queryByText(/older version of your profile/)).toBeNull();
    expect(screen.queryByText(/Why no score yet/)).toBeNull();
    expect(screen.queryByText(/Add your resume and preferences/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Re-score' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/1/run', body: { kind: 'score' } }]));
  });

  it('no score and no profile keeps "Why no score yet" and its set-up text, with no banner', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true }));
    expect(screen.getByText(/Why no score yet/)).toBeTruthy();
    expect(screen.getByText(/Add your resume and preferences/)).toBeTruthy();
    expect(screen.queryByText('Not scored yet.')).toBeNull();
  });

  it('no score, a profile exists and the job is not unscored (failed score run): nothing about the profile', async () => {
    await open(detail(1, { score: null, scoreDetail: null, unscored: false, noProfile: false }));
    expect(screen.queryByText(/Add your resume and preferences/)).toBeNull();
    expect(screen.queryByText(/Why no score yet/)).toBeNull();
  });

  it('header tile: no score with an empty profile says "No profile yet"', async () => {
    await open(detail(1, { score: null, scoreDetail: null, noProfile: true }));
    expect(screen.getByTestId('score').getAttribute('title')).toBe('No profile yet');
  });

  it('header tile keeps the score when a re-run past Ingested failed', async () => {
    await open(detail(1, { status: 'applied', error: { run: 'research', kind: 'ai_quota', message: 'x' } }));
    expect(screen.getByTestId('score').textContent).toContain('7.0');
  });

  it('header tile: an Initialized job whose read failed shows the failed tile', async () => {
    await open(detail(1, { status: 'initialized', score: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'gone' } }));
    expect(screen.getByTestId('score').textContent).toBe('!');
  });

  it('a failed re-read past Ingested keeps the job view, not the PDF or text form', async () => {
    await open(detail(1, { status: 'applied', error: { run: 'read', kind: 'removed', message: 'gone' } }));
    expect(screen.queryByText("Couldn't read this job post")).toBeNull();
    expect(screen.getAllByTestId('section-title').length).toBeGreaterThan(0);
  });

  it('Why lists strengths, gaps and the capped-score line only when a dealbreaker was hit', async () => {
    await open(detail(1));
    expect(screen.getByText('TS')).toBeTruthy();
    expect(screen.getByText('Go', { selector: 'li' })).toBeTruthy();
    expect(screen.queryByText(/Dealbreaker hit/)).toBeNull();
  });

  it('Why says which profile version the score used', async () => {
    await open(detail(1, { profileVersion: 4, scoredAt: '2026-11-19T10:00:00.000Z' }));
    expect(screen.getByText('Scored Nov 19 against profile v4.')).toBeTruthy();
  });

  it('Why omits the scored line when the version is unknown', async () => {
    await open(detail(1, { profileVersion: null, scoredAt: '2026-11-19T10:00:00.000Z' }));
    expect(screen.queryByText(/Scored/)).toBeNull();
  });

  it('dealbreaker hit adds the cap line', async () => {
    await open(detail(1, { scoreDetail: { score: 2, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: ['on-call', 'crypto'] } }));
    expect(screen.getByText('Dealbreaker hit: on-call, crypto. Score capped at 2.')).toBeTruthy();
  });

  it('fact badges, labels, links and the summary', async () => {
    await open(detail(1));
    expect(screen.getByText('5 facts, 1 conflict'.replace('5', '3'))).toBeTruthy();
    expect(screen.getByText('matches post')).toBeTruthy();
    expect(screen.getByText('conflicts with post').className).toContain('bg-mid-soft');
    expect(screen.getByText('not in post')).toBeTruthy();
    expect(screen.getByText('Employee sentiment')).toBeTruthy();
    const a = screen.getByRole('link', { name: 'linkedin.com/company/acme' });
    expect(a.getAttribute('href')).toBe('https://linkedin.com/company/acme');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('research run index counts finished runs only: [done, done, failed] and [done, failed, done] are both 2 of 2', async () => {
    serveRuns('research', [resRun(1, 'done'), resRun(2, 'done'), resRun(3, 'failed')]);
    await open(detail(1));
    expect(await screen.findByText('Research run 2 of 2')).toBeTruthy();
  });

  it('research run index with a failure in the middle', async () => {
    serveRuns('research', [resRun(1, 'done'), resRun(2, 'failed'), resRun(3, 'done')]);
    await open(detail(1));
    expect(await screen.findByText('Research run 2 of 2')).toBeTruthy();
  });

  it('one finished research run (others failed) hides the index and View older', async () => {
    serveRuns('research', [resRun(1, 'failed'), resRun(2, 'done'), resRun(3, 'failed')]);
    await open(detail(1));
    await settle(50);
    expect(screen.queryByText(/Research run/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'View older' })).toBeNull();
  });

  it('a non-http source is not rendered as a link', async () => {
    await open(detail(1, { research: { facts: [{ key: 'news', value: 'v', sources: [BAD], vsPost: 'not_in_post' }] } }));
    expect(screen.queryByRole('link', { name: /script:/ })).toBeNull();
    expect(screen.getByText(BAD)).toBeTruthy();
  });

  it('View older lists earlier research runs inline', async () => {
    server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
      calls.push({ method: 'GET', url: new URL(request.url).pathname + new URL(request.url).search, body: undefined });
      return HttpResponse.json([
        { id: 5, kind: 'research', state: 'done', createdAt: '2026-11-18T10:00:00.000Z', outputJson: JSON.stringify({ facts: [{ key: 'stage', value: 'Series A', sources: [], vsPost: 'not_in_post' }] }) },
        { id: 9, kind: 'research', state: 'done', createdAt: '2026-11-19T10:00:00.000Z', outputJson: JSON.stringify({ facts: [{ key: 'news', value: 'Newest run fact', sources: [], vsPost: 'not_in_post' }] }) },
        { id: 11, kind: 'research', state: 'failed', createdAt: '2026-11-20T10:00:00.000Z', outputJson: null },
      ]);
    }));
    await open(detail(1));
    fireEvent.click(await screen.findByRole('button', { name: 'View older' }));
    expect(await screen.findByText('Series A')).toBeTruthy();
    expect(calls.at(-1)?.url).toBe('/api/jobs/1/runs?kind=research');
    expect(screen.queryByText('Newest run fact')).toBeNull(); // shown above in the Company section, not repeated as "older"
  });

  it('View older shows a short message for corrupt run JSON instead of crashing', async () => {
    serveRuns('research', [
      { id: 5, kind: 'research', state: 'done', createdAt: '2026-11-18T10:00:00.000Z', outputJson: '{not json' },
      { id: 9, kind: 'research', state: 'done', createdAt: '2026-11-19T10:00:00.000Z', outputJson: JSON.stringify({ facts: [] }) },
    ]);
    await open(detail(1));
    fireEvent.click(await screen.findByRole('button', { name: 'View older' }));
    expect(await screen.findByText("This run's output could not be read.")).toBeTruthy();
  });

  it('a single research run offers no View older', async () => {
    serveRuns('research', [resRun(1, 'done')]);
    await open(detail(1));
    await settle(50);
    expect(screen.queryByRole('button', { name: 'View older' })).toBeNull();
    expect(screen.queryByText(/Research run/)).toBeNull();
  });

  it('timeline lists status events, naming each status by its label', async () => {
    await open(detail(1, { timeline: [
      { fromStatus: null, toStatus: 'initialized', outcome: null, note: null, at: '2026-11-19T10:00:00.000Z' },
      { fromStatus: 'initialized', toStatus: 'ingested', outcome: null, note: null, at: '2026-11-19T10:01:00.000Z' },
      { fromStatus: 'ingested', toStatus: 'applied', outcome: null, note: null, at: '2026-11-19T10:02:00.000Z' },
    ] }));
    expect(screen.getByText(/Link added/)).toBeTruthy();
    expect(screen.getByText(/Moved to Inbox/)).toBeTruthy();
    expect(screen.getByText(/Moved to Applied/)).toBeTruthy();
    expect(screen.queryByText(/Moved to Ingested/)).toBeNull();
  });

  it('notes save 600 ms after the last keystroke, once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open(detail(1, { notes: 'old' }));
      const box = screen.getByLabelText('Notes') as HTMLTextAreaElement;
      expect(box.value).toBe('old');
      fireEvent.change(box, { target: { value: 'a' } });
      await act(() => vi.advanceTimersByTimeAsync(400));
      fireEvent.change(box, { target: { value: 'ab' } });
      await act(() => vi.advanceTimersByTimeAsync(599));
      expect(calls).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(2));
      await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'ab' } }]));
    } finally { vi.useRealTimers(); }
  });

  it('collapsing Notes with an unsaved edit still saves it', async () => {
    await open(detail(1));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/api/jobs/1', body: { notes: 'draft' } }]), { timeout: 300 }); // well inside the 600 ms debounce
  });

  describe('rounds', () => {
    it('Add round posts kind, ISO-Z scheduledAt and people (blank rows dropped)', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Technical' } });
      fireEvent.change(screen.getByLabelText('Date and time'), { target: { value: '2026-11-24T13:00' } });
      fireEvent.change(screen.getByLabelText('Name 1'), { target: { value: 'Priya Raman' } });
      fireEvent.change(screen.getByLabelText('Role 1'), { target: { value: 'EM' } });
      fireEvent.change(screen.getByLabelText('LinkedIn URL 1'), { target: { value: 'https://linkedin.com/in/priya' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
      fireEvent.change(screen.getByLabelText('Notes for round'), { target: { value: 'bring laptop' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls).toHaveLength(1));
      const { method, url, body } = calls[0] as { method: string; url: string; body: { scheduledAt: string } };
      expect([method, url]).toEqual(['POST', '/api/jobs/1/rounds']);
      expect(body).toEqual({ kind: 'Technical', scheduledAt: new Date('2026-11-24T13:00').toISOString(), people: [{ name: 'Priya Raman', role: 'EM', linkedinUrl: 'https://linkedin.com/in/priya' }], notes: 'bring laptop' });
      expect(body.scheduledAt).toMatch(/Z$/);
    });

    // Chrome's year segment takes up to six digits unless max caps it, so typing a date straight through ran into the year
    // and left the field empty (measured in real Chrome); a four-digit max year makes the year segment advance to the hour.
    it('the round date field caps the year at four digits so typed dates advance to the time', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      expect(screen.getByLabelText('Date and time').getAttribute('max')).toMatch(/^\d{4}-/);
    });

    it('Add person stops at the API cap of 10 people', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      const add = screen.getByRole('button', { name: 'Add person' }) as HTMLButtonElement;
      for (let i = 0; i < 9; i++) fireEvent.click(add);
      expect(screen.getAllByLabelText(/^Name \d+$/)).toHaveLength(10);
      expect(add.disabled).toBe(true);
    });

    it('without a date scheduledAt is null; without a kind it does not post', async () => {
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect(calls).toEqual([]);
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Recruiter screen' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls[0]?.body).toEqual({ kind: 'Recruiter screen', scheduledAt: null, people: [], notes: '' }));
    });

    const withRound = () => detail(1, { rounds: [{ id: 7, n: 1, kind: 'Technical', scheduledAt: '2026-11-24T13:00:00.000Z', people: [{ name: 'Priya', role: 'EM', linkedinUrl: 'https://linkedin.com/in/p' }], notes: 'n', outcome: 'Pending' }] });

    const roundOut = JSON.stringify({ people: [{ name: 'Priya', summary: 'Ran Billing at Shopify', sources: ['https://x.test/p', BAD] }], likelyTopics: ['migrations'], tips: ['ask about on-call'] });
    const rr = (id: number, state: string, o: object = {}) => ({ id, kind: 'round', state, error: null, outputJson: null, createdAt: '2026-11-12T10:00:00.000Z', roundId: 7, ...o });

    it('round card shows the newest done run for THIS round: summary, links, topics, tips', async () => {
      serveRuns('round', [rr(1, 'done', { outputJson: JSON.stringify({ people: [{ name: 'Old', summary: 'old run', sources: [] }], likelyTopics: [], tips: [] }) }), rr(2, 'done', { outputJson: roundOut }), rr(3, 'done', { roundId: 8, outputJson: JSON.stringify({ people: [{ name: 'Other', summary: 'other round', sources: [] }], likelyTopics: [], tips: [] }) })]);
      await open(withRound());
      expect(await screen.findByText(/Researched Nov 12/)).toBeTruthy();
      expect(screen.getByText('Ran Billing at Shopify')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'x.test/p' }).getAttribute('href')).toBe('https://x.test/p');
      expect(screen.queryByRole('link', { name: /script:/ })).toBeNull();
      expect(screen.getByText(BAD)).toBeTruthy();
      expect(screen.getByText('migrations')).toBeTruthy();
      expect(screen.getByText('ask about on-call')).toBeTruthy();
      expect(screen.queryByText('old run')).toBeNull();
      expect(screen.queryByText('other round')).toBeNull();
    });

    it('a run for another round leaves this round\'s Research button enabled', async () => {
      serveRuns('round', [rr(1, 'running', { roundId: 8 })]);
      await open(withRound());
      await settle(50);
      expect(screen.queryByText('Researching…')).toBeNull();
      expect((screen.getByRole('button', { name: 'Research this round' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it.each(['queued', 'running'])('round card: a %s run for this round disables the button, which reads Researching…', async (state) => {
      serveRuns('round', [rr(2, state)]);
      await open(withRound());
      const b = (await screen.findByRole('button', { name: 'Researching…' })) as HTMLButtonElement;
      expect(b.disabled).toBe(true);
      expect(screen.queryByRole('button', { name: 'Research this round' })).toBeNull();
    });

    it('round card: while the research request is in flight the button reads Researching… and is disabled', async () => {
      let release = () => undefined as void;
      server.use(http.post('*/api/rounds/:id/research', () => new Promise<Response>((r) => { release = () => r(new HttpResponse(null, { status: 200 })); })));
      await open(withRound());
      fireEvent.click(screen.getByRole('button', { name: 'Research this round' }));
      expect(((await screen.findByRole('button', { name: 'Researching…' })) as HTMLButtonElement).disabled).toBe(true);
      release();
      expect(await screen.findByRole('button', { name: 'Research this round' })).toBeTruthy();
    });

    it('round card: newest run failed shows its first error line', async () => {
      serveRuns('round', [rr(1, 'done', { outputJson: roundOut }), rr(2, 'failed', { error: 'The model refused.\nstack line' })]);
      await open(withRound());
      expect(await screen.findByText('The model refused.')).toBeTruthy();
      expect(screen.queryByText(/stack line/)).toBeNull();
    });

    it('round card: an older failure behind a newer done run shows the result, not the error', async () => {
      serveRuns('round', [rr(1, 'failed', { error: 'old failure' }), rr(2, 'done', { outputJson: roundOut })]);
      await open(withRound());
      expect(await screen.findByText('Ran Billing at Shopify')).toBeTruthy();
      expect(screen.queryByText('old failure')).toBeNull();
    });

    it('round card: Research this round posts; outcome select patches; Edit prefills and patches', async () => {
      await open(withRound());
      expect(screen.getByText('Round 1')).toBeTruthy();
      expect(screen.getByText(/Priya/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Research this round' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/rounds/7/research', body: undefined }]));
      fireEvent.click(screen.getByRole('combobox', { name: 'Outcome of round 1' }));
      fireEvent.click(screen.getByRole('option', { name: 'Passed' }));
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/rounds/7', body: { outcome: 'Passed' } }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
      expect((screen.getByLabelText('Kind') as HTMLInputElement).value).toBe('Technical');
      expect((screen.getByLabelText('Name 1') as HTMLInputElement).value).toBe('Priya');
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'System design' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/rounds/7', body: { kind: 'System design', scheduledAt: '2026-11-24T13:00:00.000Z', people: [{ name: 'Priya', role: 'EM', linkedinUrl: 'https://linkedin.com/in/p' }], notes: 'n' } }));
    });

    it('a rejected round save keeps the form open with its input', async () => {
      server.use(http.post('*/api/jobs/:id/rounds', () => new HttpResponse('{"message":"bad person"}', { status: 400 })));
      await open(detail(1));
      fireEvent.click(screen.getByRole('button', { name: 'Add round' }));
      fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'Tech' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
      expect(await screen.findByText('bad person')).toBeTruthy();
      expect((screen.getByLabelText('Kind') as HTMLInputElement).value).toBe('Tech');
    });
  });

  describe('failed and ingesting jobs', () => {
    const failed = (o: Partial<JobDetail> = {}) => detail(2, { status: 'initialized', score: null, parse: null, research: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'This posting looks removed (HTTP 404).' }, ...o });

    it('shows FailedSource, not the sections', async () => {
      await open(failed());
      expect(screen.getByText(/This posting looks removed \(HTTP 404\)\./)).toBeTruthy();
      expect(screen.getByLabelText('PDF file path')).toBeTruthy();
      expect(screen.queryByTestId('section-title')).toBeNull();
    });

    it('PDF 400 shows the server message inline and keeps the typed path; success clears it', async () => {
      server.use(http.post('*/api/jobs/:id/source', () => new HttpResponse(JSON.stringify({ message: "Couldn't read a PDF at that path: /tmp/a b.pdf" }), { status: 400 })));
      await open(failed());
      fireEvent.change(screen.getByLabelText('PDF file path'), { target: { value: '/tmp/a b.pdf' } });
      fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
      expect(await screen.findByText(/Couldn't read a PDF at that path/)).toBeTruthy();
      expect((screen.getByLabelText('PDF file path') as HTMLInputElement).value).toBe('/tmp/a b.pdf');
      expect(toast.error).not.toHaveBeenCalled(); // one notice only: the inline one
    });

    it('Read it sends the PDF path, or the pasted text when no path; Read it is disabled with neither', async () => {
      server.use(http.post('*/api/jobs/:id/source', rec('POST')));
      await open(failed());
      const read = screen.getByRole('button', { name: 'Read it' }) as HTMLButtonElement;
      expect(read.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'Senior dev at X' } });
      fireEvent.click(read);
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/source', body: { text: 'Senior dev at X' } }]));
      fireEvent.change(screen.getByLabelText('PDF file path'), { target: { value: '/x.pdf' } });
      fireEvent.click(read);
      await waitFor(() => expect(calls.at(-1)?.body).toEqual({ pdfPath: '/x.pdf' }));
    });

    it('Retry the link runs read from the link; Archive patches and closes', async () => {
      const onClose = await open(failed());
      fireEvent.click(screen.getByRole('button', { name: 'Retry the link' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/2/run', body: { kind: 'read', fromLink: true } }]));
      fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(calls.at(-1)?.body).toEqual({ archived: true });
    });

    it('an unknown failure shows its message once; the stack sits in a collapsed Details, without the message line', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        return HttpResponse.json(kind === 'read' ? [{ id: 3, kind, state: 'failed', error: 'HTTP 500 from www.x.com\nError: HTTP 500 from www.x.com\n    at extract (page-reader.ts:40)' }] : []);
      }));
      await open(failed({ error: { run: 'read', kind: 'unknown', message: 'HTTP 500 from www.x.com' } }));
      const raw = await screen.findByLabelText('Raw error');
      expect(raw.textContent).toBe('Error: HTTP 500 from www.x.com\n    at extract (page-reader.ts:40)');
      const details = raw.closest('details') as HTMLDetailsElement;
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')?.textContent).toBe('Details');
      // Outside the collapsed Details the message shows exactly once.
      const visible = screen.getAllByText(/HTTP 500 from www\.x\.com/).filter((el) => !el.closest('details'));
      expect(visible).toHaveLength(1);
    });

    it('a site that blocks automated reading offers the paste and PDF fallback with one clean message', async () => {
      const message = copy.errorMessage('site_blocked');
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(failed({ error: { run: 'read', kind: 'site_blocked', message } }));
      expect(screen.getAllByText(/blocks automated reading/)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Retry the link' })).toBeNull();
      expect(screen.getByLabelText('PDF file path')).toBeTruthy();
      expect(screen.getByLabelText('Paste the job post text')).toBeTruthy();
      await settle(30);
      expect(hit).toBe(false);
    });

    // The panel already says to give the post another way; the reason must not repeat that advice.
    it.each([
      ['site_blocked', {}],
      ['removed', { status: 410 }],
      ['removed', {}],
      ['too_little_text', { chars: 12 }],
    ] as const)('a %s read failure states the reason without repeating the paste or PDF advice', async (kind, ctx) => {
      await open(failed({ error: { run: 'read', kind, message: copy.errorMessage(kind, ctx) } }));
      const reason = screen.getByText(/Give the app the post another way/);
      expect(reason.textContent).not.toMatch(/paste|pdf/i);
    });

    // The reason and the advice are two sentences: a full stop is added only where the reason lacks one.
    it.each([
      ...ErrorKind.options.map((kind) => [kind, copy.errorMessage(kind, { host: 'x.com', status: 403, chars: 12 })]),
      ['unknown', 'HTTP 500 from unknown.example.net'],
      ['unknown', 'HTTP 500 from unknown.example.net  '],
    ])('a %s failure reading "%s" ends its sentence once before the advice', async (kind, message) => {
      await open(failed({ error: { run: 'read', kind: kind as ErrorKind, message } }));
      const text = screen.getByText(/Give the app the post another way/).textContent ?? '';
      expect(text).toBe(`${message.trimEnd().replace(/(?<![.!?])$/, '.')} Give the app the post another way and it will parse, research and score it from that.`);
      expect(text).not.toMatch(/[.!?]\./);
    });

    it('an unknown failure shows the raw error and the stderr tail from the failed run', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        return HttpResponse.json(kind === 'read' ? [{ id: 3, kind, state: 'failed', error: 'Something went wrong.\nError: spawn ENOENT\n    at stack' }] : []);
      }));
      await open(failed({ error: { run: 'read', kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/spawn ENOENT/)).toBeTruthy();
    });

    it.each(['research', 'score'] as const)('an unknown %s failure shows the raw error and tail beside the message', async (run) => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        return HttpResponse.json(kind === run ? [{ id: 8, kind, state: 'failed', error: 'Something went wrong.\nError: claude exited 1\n    at stack' }] : []);
      }));
      await open(detail(4, { status: 'applied', error: { run, kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/claude exited 1/)).toBeTruthy();
    });

    it('a newer blocked run does not hide the root unknown failure: the raw error is the root run\'s', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind');
        if (kind === 'research') return HttpResponse.json([{ id: 5, kind, state: 'failed', error: 'Something went wrong.\nError: claude exited 1\n    at stack' }]);
        if (kind === 'score') return HttpResponse.json([{ id: 9, kind, state: 'failed', error: 'Research failed earlier; re-run it first.' }]);
        return HttpResponse.json([]);
      }));
      await open(detail(4, { status: 'applied', error: { run: 'research', kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/claude exited 1/)).toBeTruthy();
      expect(screen.getByLabelText('Raw error').textContent).not.toContain('re-run it first');
    });

    it('an unknown failure on a job still ingesting shows the raw error too', async () => {
      server.use(http.get('*/api/jobs/:id/runs', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('kind') === 'research' ? [{ id: 8, kind: 'research', state: 'failed', error: 'Something went wrong.\nError: claude exited 1' }] : [])));
      await open(detail(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'unknown', message: 'Something went wrong.' } }));
      expect(await screen.findByText(/claude exited 1/)).toBeTruthy();
    });

    it('a known research failure does not fetch run history', async () => {
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(detail(4, { status: 'applied', research: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out after 5 minutes.' } }));
      await settle(30);
      expect(hit).toBe(false);
    });

    it('a known failure does not fetch run history', async () => {
      let hit = false;
      server.use(http.get('*/api/jobs/:id/runs', () => { hit = true; return HttpResponse.json([]); }));
      await open(failed());
      await settle(30);
      expect(hit).toBe(false);
    });

    it('an ingesting job shows its progress and no sections', async () => {
      await open(detail(3, { status: 'initialized', score: null, progress: { step: 2, label: 'Researching company' } }));
      expect(screen.getByText('Step 2 of 3: Researching company')).toBeTruthy();
      expect(screen.queryByTestId('section-title')).toBeNull();
    });

    it('a job still being read, with no title or company, is titled by its link, as its Inbox row is', async () => {
      await open(detail(3, { status: 'initialized', score: null, title: null, company: null, url: 'https://www.jobs.ashbyhq.com/acme/42/?ref=x', progress: { step: 1, label: 'Reading' } }));
      expect(screen.getByRole('heading', { name: 'jobs.ashbyhq.com/acme/42' })).toBeTruthy();
    });

    it('a job with a company but no title keeps the plain Job title', async () => {
      await open(detail(3, { status: 'initialized', score: null, title: null, company: 'Acme', progress: { step: 1, label: 'Reading' } }));
      expect(screen.getByRole('heading', { name: 'Job' })).toBeTruthy();
    });

    it('an Initialized job whose research failed shows the research copy and re-runs research, with no PDF fallback', async () => {
      await open(detail(4, { status: 'initialized', score: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out after 5 minutes.' } }));
      expect(screen.getByText('Research failed: Timed out after 5 minutes.')).toBeTruthy();
      expect(screen.queryByLabelText('PDF file path')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Give PDF or text' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/4/run', body: { kind: 'research' } }]));
    });
  });

  describe('a re-run on a job past Ingested', () => {
    it('a failed re-score shows the error above all sections and Retry re-scores', async () => {
      await open(detail(5, { status: 'applied', error: { run: 'score', kind: 'unknown', message: 'boom' } }));
      expect(screen.getByText('Scoring failed: boom')).toBeTruthy();
      expect(screen.getAllByTestId('section-title')).toHaveLength(6);
      expect(screen.getByRole('combobox', { name: 'Status' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/api/jobs/5/run', body: { kind: 'score' } }]));
    });

    it('a re-run in flight shows its progress and keeps the sections and the score', async () => {
      await open(detail(6, { status: 'applied', progress: { step: 3, label: 'Scoring fit' } }));
      expect(screen.getByText('Step 3 of 3: Scoring fit')).toBeTruthy();
      expect(screen.getAllByTestId('section-title')).toHaveLength(6);
      expect(screen.getByTestId('score').textContent).toContain('7.0');
    });
  });
});
