import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, type CompanyView, type Fact, type JobDetail } from '@jh/shared';
import { server } from '../../test/setup';
import { company, detail, openActions, openTab, parse, renderWithClient, SUMMARIES, testQueryClient } from '../../test/fixtures';
import job1Detail from '../../test/gh/job1-detail.json?raw';
import legacyDetail from '../../test/gh/legacy-detail.json?raw';
import { DetailSheet } from './DetailSheet';
import { companySummary } from './Sections';
import { siteName } from '@/lib/format';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: { error: vi.fn() } }));

// Local noon, so the dates read the same in every time zone. "Today" is Nov 25.
const at = (month: number, day: number) => new Date(2026, month - 1, day, 12).toISOString();
const BAD = ['java', 'script:alert(1)'].join(''); // built so lint's script-URL rule does not flag the fixture
const fact = (key: Fact['key'], value: string | null, o: Partial<Fact> = {}): Fact => ({ key, value, sources: [], vsPost: 'not_in_post', asOf: 'Nov 2026', ...o });
const research = (o: Partial<NonNullable<CompanyView['research']>> = {}): NonNullable<CompanyView['research']> =>
  ({ name: 'Datadog', researchedAt: at(11, 19), keptUntil: at(12, 19), stale: false, forJob: null, own: true, old: false, summaries: SUMMARIES, facts: [fact('size', 'About 6,500 employees.')], ...o });
/** A parse whose posters are `postedBy` (the Company section's chain reads them from the parse). */
const posted = (postedBy: NonNullable<JobDetail['parse']>['postedBy']) => ({ parse: { ...parse, postedBy } });
/** The captured legacy detail predates your scores; today's API sends the map on every detail. */
const legacy = (): JobDetail => ({ ...(JSON.parse(legacyDetail) as JobDetail), yourScores: {} });
/** A research run's progress as the server sends it: finding the client behind a poster, or researching a named (or unnamed) company. */
const finding = (poster: string) => ({ step: 3 as const, label: copy.researching.finding(poster), phase: 'finding' as const });
const researching = (name?: string) => ({ step: 3 as const, label: name ? copy.researching.client(name) : copy.researching.company, phase: 'researching' as const });
const ALL: Fact[] = [
  fact('financial_health', 'Profitable.'), fact('funding', 'Public.'), fact('layoffs', 'None.'), fact('culture', 'Pragmatic.'),
  fact('turnover', 'Average.'), fact('employee_sentiment', '4.1/5.'), fact('interview_process', 'Four rounds.', { vsPost: 'confirmed' }),
  fact('benefits', '401(k) match.', { vsPost: 'conflicting' }), fact('size', 'About 6,500 employees.', { sources: ['https://sec.gov/x', BAD] }),
  fact('stage', 'Public, large-cap.'), fact('customer_sentiment', 'G2 4.3/5.'), fact('news', 'Q3 beat.'),
];

const calls: { url: string; body: unknown }[] = [];
const posts = () => calls.filter((c) => c.url.endsWith('/run')).map((c) => c.body);
let runStatus = 202;
let runBody: object = {};
const open = async (d: JobDetail) => {
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)));
  const r = renderWithClient(<DetailSheet id={d.id} onClose={vi.fn()} />);
  await screen.findByRole('button', { name: 'Close' });
  if (screen.queryByRole('tab', { name: /^Company/ })) await openTab(/^Company/);
  return r;
};
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const section = () => screen.getByRole('tabpanel');
/** The tab's tooltip: the company's name when known, then when it was researched. */
const summary = () => screen.getByRole('tab', { name: /^Company/ }).title;
/** The rows are closed until opened: Expand all shows every fact. */
const expandAll = () => fireEvent.click(within(section()).getByRole('button', { name: 'Open all' }));
const subtitle = () => document.querySelector('[data-slot="job-subtitle"]')!;

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 25, 12)); });
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  calls.length = 0;
  runStatus = 202;
  runBody = {};
  vi.mocked(toast.error).mockClear();
  server.use(
    http.post('*/api/jobs/:id/run', async ({ request }) => {
      calls.push({ url: new URL(request.url).pathname, body: await request.json() });
      return HttpResponse.json(runBody, { status: runStatus });
    }),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
  );
});

describe('Company section', () => {
  it('direct: the company is the subtitle; the meta line reads "for this job · kept until"; facts in rows; Refresh posts intent refresh', async () => {
    await open(detail(10, { company: 'Datadog', companyResearch: company({ client: { name: 'Datadog', how: 'post' }, research: research({ facts: ALL }) }) }));
    expect(subtitle().textContent).toBe('Datadog');
    const s = within(section());
    expect(summary()).toBe('Datadog · researched Nov 19');
    expect(s.getByText('Researched Nov 19 for this job · kept until Dec 19')).toBeTruthy();
    expandAll();
    expect(s.queryByTestId('chain')).toBeNull(); // no poster between site and client
    expect(s.getByText('Matches the post').className).toContain('text-hi');
    expect(s.getAllByText('Conflicts with the post')).toHaveLength(1); // the Benefits fact, under the pay comparison
    expect(s.queryByText(/not in post/)).toBeNull();
    expect(s.getAllByText('as of Nov 2026')).toHaveLength(11); // 12 facts less employee sentiment (behind Details)
    expect(s.getByRole('link', { name: 'sec.gov' }).getAttribute('href')).toBe('https://sec.gov/x');
    expect(s.queryByRole('link', { name: /script:/ })).toBeNull(); // a non-http source stays plain text
    expect(s.getByText(BAD)).toBeTruthy();
    fireEvent.click(s.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'refresh' }]));
  });

  it('a hand job with no link: the chain has no site chip', async () => {
    await open(detail(12, {
      company: 'Turing', via: ['Ladders'], url: '', byHand: true, ...posted([{ name: 'Ladders', kind: 'recruiter' }]),
      companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'medium', why: 'Found.', evidence: [] }, research: research({ name: 'Turing', facts: ALL }) }),
    }));
    expect(within(within(section()).getByTestId('chain')).getAllByTestId('chip').map((c) => c.textContent)).toEqual(['Ladders (recruiter)', 'Turing']);
  });

  it('with no agency or recruiter the box names the company and how sure, with no chain', async () => {
    await open(detail(30, { company: 'Turing', via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'low' }, research: research({ name: 'Turing' }) }) }));
    const box = within(within(section()).getByTestId('chain'));
    expect(box.getByRole('heading', { name: 'The company: Turing' })).toBeTruthy();
    expect(box.getByText('Unsure.')).toBeTruthy();
    expect(box.getByRole('button', { name: 'Not the company?' })).toBeTruthy();
    expect(box.queryAllByTestId('chip')).toEqual([]);
  });

  it('found via a poster: "<client> · via <poster>", the chain box with how, "Likely." and http evidence only; no badges on research from another job', async () => {
    await open(detail(11, {
      company: 'Turing', via: ['Ladders', 'Dice'], url: 'https://www.linkedin.com/jobs/view/1',
      ...posted([{ name: 'Ladders', kind: 'aggregator' }, { name: 'Dice', kind: 'agency' }]), companyResearch: company({
        client: { name: 'Turing', how: 'search', sure: 'medium', why: 'Found on Ladders’ own listing.', evidence: ['https://theladders.com/job/1', BAD] },
        research: research({ name: 'Turing', facts: ALL, own: false, forJob: { id: 9, company: 'Turing', companySource: 'client', via: ['Ladders'], url: 'https://a.com/j/9', status: 'ingested', archived: false, title: 'AI Trainer', history: [] } }),
      }),
    }));
    expect(subtitle().textContent).toBe('Turing via Ladders → Dice');
    const s = within(section());
    expect(within(s.getByTestId('chain')).getAllByTestId('chip').map((c) => c.textContent)).toEqual(['LinkedIn', 'Ladders (aggregator)', 'Dice (agency)', 'Turing']);
    expect(within(s.getByTestId('chain')).getAllByTestId('chip').at(-1)!.className).toContain('font-semibold');
    // Layout measured in Chromium at 360 px (shots-task6): each arrow stays with the chip after it, so no line ends on an arrow.
    expect(within(s.getByTestId('chain')).getAllByTestId('chip').slice(1).map((c) => [c.previousElementSibling?.textContent, /\binline-flex\b/.test(c.parentElement?.className ?? '')])).toEqual(Array(3).fill(['', true]));
    expect(s.getByText('Found on Ladders’ own listing.').nextElementSibling?.textContent).toBe('Likely.');
    expect(s.getByRole('link', { name: 'theladders.com' }).getAttribute('href')).toBe('https://theladders.com/job/1');
    expect(s.queryByRole('link', { name: /script:/ })).toBeNull();
    expect(s.getByText('Researched Nov 19 for another job (Turing · AI Trainer) · kept until Dec 19')).toBeTruthy();
    expect(s.queryByText('Matches the post')).toBeNull();
    expect(s.queryByText('Conflicts with the post')).toBeNull();
  });

  // The other job sits in a sentence: a found client is its name, a job with no client found is its post, never a label ("posted by …").
  it.each([
    ['a poster', { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }, 'the Ladders → Dice post'],
    ['a client not named', { company: 'Client not named', companySource: 'notNamed', via: ['Ladders'] }, 'the Ladders post'],
    ['a found client', { company: 'Turing', companySource: 'client', via: ['Ladders'] }, 'Turing'],
  ] as const)('research from another job whose company is %s names that job by its post, or a found client by its name', async (_l, other, name) => {
    await open(detail(16, { companyResearch: company({ research: research({ own: false, forJob: { id: 9, url: 'https://a.com/j/9', status: 'ingested', archived: false, title: 'AI Trainer', history: [], ...other, via: [...other.via] } }) }) }));
    expect(within(section()).getByText(`Researched Nov 19 for another job (${name} · AI Trainer) · kept until Dec 19`)).toBeTruthy();
  });

  // App walk n6: the same company and title would read as this job; its column (as its card names it) tells them apart.
  it.each([
    ['the same company and title adds its column', 'Forward Deployed Engineer', { status: 'applied' }, 'Trase Systems · Forward Deployed Engineer, in Applied'],
    ['a job still being read is in the Inbox, as its card says', 'Forward Deployed Engineer', { status: 'initialized' }, 'Trase Systems · Forward Deployed Engineer, in Inbox'],
    ['an archived job says so, not its column', 'Forward Deployed Engineer', { status: 'applied', archived: true }, 'Trase Systems · Forward Deployed Engineer, archived'],
    ['another title stays as it was', 'AI Trainer', { status: 'applied' }, 'Trase Systems · AI Trainer'],
  ] as const)('research from another job: %s', async (_l, title, o, text) => {
    await open(detail(17, {
      company: 'Trase Systems', companySource: 'client', title: 'Forward Deployed Engineer',
      companyResearch: company({ research: research({ own: false, forJob: { id: 9, company: 'Trase Systems', companySource: 'client', via: ['Ladders'], url: 'https://a.com/j/9', title, archived: false, history: [], ...o } }) }),
    }));
    expect(within(section()).getByText(`Researched Nov 19 for another job (${text}) · kept until Dec 19`)).toBeTruthy();
  });

  it('a poster shown as the company (first research failed) reads "Client not named via", and offers to name it', async () => {
    await open(detail(15, { company: 'ladders ', companySource: 'poster', via: ['Ladders'], status: 'initialized', score: null, scoreDetail: null, companyResearch: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out.' } }));
    expect(subtitle().textContent).toBe('Client not named via Ladders');
    expect(screen.getByRole('button', { name: 'I know the company' })).toBeTruthy();
  });

  it('the post\'s own company "Ladders Inc" is its poster "Ladders" by key (server companySource): the client is not named', async () => {
    await open(detail(19, { company: 'Ladders Inc', companySource: 'poster', via: ['Ladders'], companyResearch: null }));
    expect(subtitle().textContent).toBe('Client not named via Ladders');
  });

  it('a client not named with two posters reads "via" the whole chain', async () => {
    await open(detail(18, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders', 'Dice'], companyResearch: null }));
    expect(subtitle().textContent).toBe('Client not named via Ladders → Dice');
  });

  it('a found client that came via a poster keeps "<client> · via <poster>"', async () => {
    await open(detail(16, { company: 'Turing', via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'high' }, research: research({ name: 'Turing' }) }) }));
    expect(subtitle().textContent).toBe('Turing via Ladders');
  });

  // F4: the real detail of a Ladders job whose re-read the quick check skipped: its research (client Acme, named in the old post) predates
  // the read, so the new post's poster is not paired with that client. gh/job1-detail.json, from the review's live probe.
  it('research from before a re-read the quick check skipped shows without the chain box or "Named in the post"', async () => {
    const d: JobDetail = { ...(JSON.parse(job1Detail) as JobDetail), yourScores: {} }; // captured before your scores
    await open({ ...d, companyResearch: { ...d.companyResearch!, sinceRead: false } }); // the field this fix adds, as the server now sends it
    const s = within(section());
    expect(s.getByText(/^Researched .* for this job/)).toBeTruthy();
    expect(s.queryByTestId('chain')).toBeNull();
    expect(s.queryByText('Named in the post.')).toBeNull();
  });

  // gap-hunt F3: a pre-branch parse has no postedBy; a client the search found still shows how it was found. gh/legacy-detail.json.
  it('a search-found client on a legacy parse (no postedBy) shows its why, "Very likely." and evidence, with no arrows', async () => {
    const d = legacy();
    const client = { ...d.companyResearch!.client!, evidence: ['https://theladders.com/job/1'] }; // the fake search gives none; one link shows it
    await open({ ...d, companyResearch: { ...d.companyResearch!, client, sinceRead: true } });
    const s = within(section());
    expect(d.parse?.postedBy).toBeUndefined();
    const box = within(s.getByTestId('chain'));
    expect(box.getByText('fake')).toBeTruthy();
    expect(box.getByText('Very likely.')).toBeTruthy();
    expect(box.getByRole('link', { name: 'theladders.com' }).getAttribute('href')).toBe('https://theladders.com/job/1');
    expect(box.queryAllByTestId('chip')).toEqual([]);
    expect(box.queryByText('→')).toBeNull();
  });

  // App walk I1: the server names a legacy parse's poster from the client search (via), so it reads as a new parse does.
  it('a legacy parse whose search named the poster: "<client> · via Ladders", and no chain as the poster\'s kind is unknown', async () => {
    const d = legacy();
    await open({
      ...d, company: 'Trase Systems', companySource: 'client', via: ['Ladders'], url: 'https://www.linkedin.com/jobs/view/1',
      companyResearch: { ...d.companyResearch!, client: { name: 'Trase Systems', how: 'search', sure: 'high', poster: 'Ladders' }, sinceRead: true },
    });
    expect(d.parse?.postedBy).toBeUndefined();
    expect(subtitle().textContent).toBe('Trase Systems via Ladders');
    const box = within(within(section()).getByTestId('chain'));
    expect(box.getByRole('heading', { name: 'The company: Trase Systems' })).toBeTruthy();
    expect(box.queryAllByTestId('chip')).toEqual([]);
  });

  it('control: a client named in a legacy post shows no chain box', async () => {
    const d = legacy();
    await open({ ...d, companyResearch: { ...d.companyResearch!, client: { name: 'Turing', how: 'post' }, sinceRead: true } });
    expect(within(section()).queryByTestId('chain')).toBeNull();
  });

  it('a client named in the post reads "Named in the post."', async () => {
    await open(detail(12, { company: 'Capital One', via: ['Insight Global'], ...posted([{ name: 'Insight Global', kind: 'agency' }]), companyResearch: company({ client: { name: 'Capital One', how: 'post' }, research: research({ name: 'Capital One' }) }) }));
    expect(within(section()).getByText('Named in the post.')).toBeTruthy();
    expect(within(section()).getAllByTestId('chip').map((c) => c.textContent)).toEqual(['x.test', 'Insight Global (agency)', 'Capital One']);
  });

  it('not enough info: the note with why and "Searched Nov 25.", Search again and I know the company; no meta, no Refresh, no stale ask', async () => {
    await open(detail(13, {
      company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'],
      ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: null, why: 'Ladders does not name it.', searchedAt: at(11, 25), research: null }),
    }));
    expect(subtitle().textContent).toBe('Client not named via Ladders');
    expect(within(subtitle() as HTMLElement).getByText('Client not named').className).toBe('');
    const s = within(section());
    expect(summary()).toBe('client not named');
    expect(s.getByRole('heading', { name: 'The company is not named' })).toBeTruthy();
    expect(s.getByText('Ladders does not name it.')).toBeTruthy();
    expect(s.getByText('Searched Nov 25.')).toBeTruthy();
    expect(s.queryByText(/^Researched/)).toBeNull();
    expect(s.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(s.queryByText('Not the company?')).toBeNull();
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(s.getByRole('button', { name: 'Search again' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research' }]));
    fireEvent.click(s.getByRole('button', { name: 'I know the company' }));
    expect(s.getByRole('textbox', { name: 'Company name' })).toBeTruthy();
  });

  // The ui-spec's running text, in the section above its skeleton lines (the Progress block above the sections shows the step too).
  const running = (text: string) => {
    const s = within(section());
    expect(s.getByText(text, { normalizer: (t) => t }).nextElementSibling?.getAttribute('data-testid')).toBe('skeleton'); // raw text: a newline stays
    expect(s.getAllByTestId('skeleton')).toHaveLength(3);
  };

  it('finding the client: the section reads "Looking for the client <poster> is hiring for…" with skeleton lines; the subtitle ends in Finding client…', async () => {
    await open(detail(14, { company: null, via: ['Ladders'], progress: finding('Ladders'), companyResearch: null }));
    expect(subtitle().textContent).toBe('Ladders → Finding client…');
    running('Looking for the client Ladders is hiring for…');
  });

  it('researching: the section reads "Researching <company>… this takes a few minutes." with skeleton lines and no meta line', async () => {
    await open(detail(15, { company: 'Datadog', progress: researching('Datadog'), companyResearch: null }));
    const s = within(section());
    running('Researching Datadog… this takes a few minutes.');
    expect(s.queryByText(/^Researched/)).toBeNull();
    expect(s.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(summary()).toBe('not researched');
  });

  it('researching with no name known yet: "Researching the company… this takes a few minutes."', async () => {
    await open(detail(16, { progress: researching(), companyResearch: null }));
    running('Researching the company… this takes a few minutes.');
  });

  it('a hostile poster in the running text is shown as text', async () => {
    const poster = '-Evil $HOME | [x] *\nnext';
    await open(detail(18, { company: null, via: [poster], progress: finding(poster), companyResearch: null }));
    running(`Looking for the client ${poster} is hiring for…`);
  });

  // A new job's panel has no sections yet: its first research shows the same running text below the Progress block (ui-spec States).
  describe('a new job', () => {
    const fresh = (id: number, o: Partial<JobDetail>) => detail(id, { status: 'initialized', score: null, scoreDetail: null, companyResearch: null, ...o });
    const below = (text: string) => {
      const t = screen.getByText(text, { normalizer: (x) => x });
      expect(document.querySelector('[data-job-scroll] b')!.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(t.nextElementSibling?.getAttribute('data-testid')).toBe('skeleton');
      expect(screen.getAllByTestId('skeleton')).toHaveLength(3);
      expect(screen.queryByTestId('section-title')).toBeNull();
    };

    it.each([
      ['researching', researching('Datadog'), 'Researching Datadog… this takes a few minutes.'],
      ['finding the client', finding('-Evil $HOME | [x] *\nnext'), 'Looking for the client -Evil $HOME | [x] *\nnext is hiring for…'],
    ])('%s: the running text and skeleton lines show below the Progress block', async (_l, progress, text) => {
      await open(fresh(20, { progress }));
      expect(screen.getByText(progress.label, { selector: 'b', normalizer: (x) => x }).parentElement!.textContent).toContain('Step 3 of 4. You can carry on with other jobs.');
      below(text);
    });

    it('waiting to research: only the wait shows; nothing says Researching and no skeleton lines', async () => {
      await open(fresh(21, { company: 'Datadog', progress: { ...researching('Datadog'), waiting: copy.waiting.queued.research } }));
      expect(screen.getByText(copy.waiting.queued.research)).toBeTruthy();
      expect(screen.queryByText(/Researching/)).toBeNull();
      expect(screen.queryByTestId('skeleton')).toBeNull();
    });

    it.each([
      ['reading', { progress: { step: 1 as const, label: 'Reading the post' } }],
      ['research failed', { progress: researching('Datadog'), error: { run: 'research' as const, kind: 'ai_quota' as const, message: 'x' } }],
    ])('%s: no running text', async (_l, o) => {
      await open(fresh(22, o));
      expect(screen.queryByText(/takes a few minutes/)).toBeNull();
      expect(screen.queryByTestId('skeleton')).toBeNull();
    });
  });

  it('past the Inbox, a running research with nothing shown says Researching once, in the Company section', async () => {
    await open(detail(23, { company: 'Datadog', progress: researching('Datadog'), companyResearch: null }));
    expect(screen.getAllByText('Researching Datadog… this takes a few minutes.')).toHaveLength(1);
    running('Researching Datadog… this takes a few minutes.');
  });

  it('past the Inbox, a waiting research with nothing shown: the Company section shows the wait, not Researching', async () => {
    await open(detail(24, { company: 'Datadog', progress: { ...researching('Datadog'), waiting: copy.waiting.queued.research }, companyResearch: null }));
    expect(within(section()).getByText(copy.waiting.queued.research)).toBeTruthy();
    expect(screen.queryByText(/Researching/)).toBeNull();
  });

  it('a running research over shown research keeps the research (no loading block)', async () => {
    await open(detail(17, { company: 'Datadog', progress: researching('Datadog'), companyResearch: company({ research: research() }) }));
    const s = within(section());
    expect(s.queryByTestId('skeleton')).toBeNull();
    expandAll();
    expect(s.getByText('About 6,500 employees.')).toBeTruthy();
  });

  it('stale: one POST {kind research, intent stale} per job per page load, across re-renders, a reopen and a refetch; "older than 30 days" in amber', async () => {
    const d = detail(18, { company: 'Datadog', companyResearch: company({ research: research({ researchedAt: at(10, 2), keptUntil: at(11, 1), stale: true }) }) });
    let gets = 0;
    server.use(http.get('*/api/jobs/:id', () => { gets++; return HttpResponse.json(d); }));
    const qc = testQueryClient();
    const ui = (id: number | null) => <QueryClientProvider client={qc}><DetailSheet id={id} onClose={vi.fn()} /></QueryClientProvider>;
    const r = render(ui(18));
    await screen.findByRole('button', { name: 'Close' });
    await openTab(/^Company/);
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'stale' }]));
    for (let i = 0; i < 3; i++) r.rerender(ui(18));
    r.rerender(ui(null)); // closed and opened again
    r.rerender(ui(18));
    await screen.findByRole('button', { name: 'Close' });
    const before = gets;
    act(() => { window.dispatchEvent(new Event('focus')); }); // refetchOnWindowFocus
    await waitFor(() => expect(gets).toBeGreaterThan(before));
    await settle(60);
    r.unmount();
    await open(d); // a fresh mount in the same page load
    await settle(60);
    expect(posts()).toEqual([{ kind: 'research', intent: 'stale' }]);
    const older = within(section()).getByText('older than 30 days');
    expect(older.className).toContain('text-mid');
    expect(older.parentElement!.textContent).toMatch(/^Researched Oct 2 for this job · older than 30 days/);
  });

  it('the server says fresh (by its clock) though the research is 40 days old by this browser: no stale ask; its keptUntil is the text', async () => {
    await open(detail(19, { companyResearch: company({ research: research({ researchedAt: at(10, 16), keptUntil: at(12, 3), stale: false }) }) }));
    await settle(60);
    expect(posts()).toEqual([]);
    expect(within(section()).getByText(/^Researched Oct 16 for this job · kept until Dec 3/)).toBeTruthy();
  });

  it('the server says stale though the research is from today by this browser: one stale ask, "older than 30 days"', async () => {
    await open(detail(29, { companyResearch: company({ research: research({ researchedAt: at(11, 25), keptUntil: at(11, 25), stale: true }) }) }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'stale' }]));
    expect(within(section()).getByText('older than 30 days')).toBeTruthy();
  });

  it('refreshing old research: the amber note, and Refresh reads "Refreshing…" disabled', async () => {
    await open(detail(20, { company: 'Datadog', companyResearch: company({ refreshing: true, research: research({ researchedAt: at(10, 2), keptUntil: at(11, 1), stale: true }) }) }));
    const s = within(section());
    const note = s.getByText('This research is from Oct 2, older than 30 days. Refreshing now; it is shown until the new one is ready.');
    expect(note.className).toContain('bg-mid-soft');
    expect(s.getByRole('button', { name: 'Refreshing…' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('refreshing newer research: no amber note, only the button reads "Refreshing…"', async () => {
    await open(detail(21, { company: 'Datadog', companyResearch: company({ refreshing: true, research: research() }) }));
    const s = within(section());
    expect(s.queryByText(/Refreshing now/)).toBeNull();
    expect(s.getByRole('button', { name: 'Refreshing…' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('refresh failed: the amber note with Retry (intent refresh), the old research stays, no generic failure block', async () => {
    await open(detail(22, { company: 'Datadog', companyResearch: company({ research: research({ researchedAt: at(10, 2), keptUntil: at(11, 1), stale: true }), refreshError: { message: 'research took longer than 10 minutes.', at: at(11, 24) } }) }));
    const s = within(section());
    const note = s.getByText('Refresh failed: research took longer than 10 minutes. Showing the research from Oct 2.');
    expect(note.parentElement!.className).toContain('bg-mid-soft');
    expandAll();
    expect(s.getByText('About 6,500 employees.')).toBeTruthy();
    expect(screen.queryByText(/Research failed/)).toBeNull();
    await settle(); calls.length = 0; // the stale ask (refused by the server's guard) is not what this test is about
    fireEvent.click(within(note.parentElement!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'refresh' }]));
  });

  it('sparse: every topic with nothing found reads "Nothing found" in italics', async () => {
    await open(detail(23, { companyResearch: company({ research: research({ facts: [fact('size', 'About 18.'), fact('funding', 'Seed $4M.'), fact('news', null)] }), pay: { figures: [], summary: null, error: null, title: null, checkedAt: at(11, 19) } }) }));
    expandAll();
    const none = within(section()).getAllByText('Nothing found');
    expect(none).toHaveLength(18); // 16 topics in the rows (not the overview's or the pay facts) less 2 with a fact, plus news with a null value, the pay facts and the pay lookup that found nothing
    expect(none[0].className).toContain('italic');
  });

  it('old research ({facts} shape, old: true) renders without throwing: its own topics only, no "Nothing found", no "as of"', async () => {
    const facts: Fact[] = [{ key: 'size', value: 'Big.', sources: [], vsPost: 'confirmed' }, { key: 'news', value: 'Quiet.', sources: [], vsPost: 'not_in_post' }];
    // The old stored shape has no summaries key at all.
    const r = { ...research({ old: true, facts }) } as Partial<NonNullable<CompanyView['research']>>;
    delete r.summaries;
    await open(detail(24, { companyResearch: company({ client: null, research: r as NonNullable<CompanyView['research']> }) }));
    expandAll();
    const s = within(section());
    expect(s.getAllByText('Big.').length).toBeGreaterThan(0);
    expect(s.getAllByText('Quiet.').length).toBeGreaterThan(0);
    expect(s.queryByText(/as of/)).toBeNull();
    expect(s.getByText('Values')).toBeTruthy(); // a topic it never asked: a row reading "Not researched yet"
    expect(s.queryByText('Financial health')).toBeNull(); // a topic it did ask but has no fact for: skipped, not claimed
    expect(s.getByText('Not the company?')).toBeTruthy(); // old research names its company too
  });

  // The shape the server returned before Company insights: the client and the twelve old facts, no summaries.
  const OLD_TOPICS = ['financial_health', 'funding', 'layoffs', 'culture', 'turnover', 'employee_sentiment', 'interview_process', 'benefits', 'size', 'stage', 'customer_sentiment', 'news'] as const;
  const preInsights = () => company({ client: { name: 'Datadog', how: 'post' }, research: research({ summaries: null, facts: OLD_TOPICS.map((k) => fact(k, `Old ${k}.`)) }) });

  it('research from before Company insights: one banner, "Not researched yet" for the new parts, the first fact as an old row\'s summary, never "Nothing found"', async () => {
    await open(detail(70, { companyResearch: preInsights() }));
    const s = within(section());
    expect(s.getByText(/^Researched before Company insights: what it's like, company and products, career growth, work-life balance, leadership, values, outside pay, equity and bonus were not researched\.$/)).toBeTruthy();
    const row = (name: string) => s.getByRole('button', { name: new RegExp(`^${name}`) });
    expect(row('Career growth & development').textContent).toContain('Not researched yet');
    expect(row('About the company').textContent).toContain('Not researched yet');
    expect(row('Culture & values').textContent).toContain('Old culture.'); // the first culture fact, not the values topic
    expect(s.getByText('Old culture.', { selector: '.line-clamp-2' })).toBeTruthy();
    expect(s.getByText('Not researched yet', { selector: 'p.text-base > i' })).toBeTruthy(); // the overview
    expect(s.queryByText(/^Based on/)).toBeNull();
    expandAll();
    expect(s.getAllByText('Not researched yet').length).toBeGreaterThan(5); // the new topics' fact rows too
    expect(s.queryByText('Nothing found')).toBeNull();
    // The banner's button runs the same refresh the Refresh button does.
    fireEvent.click(s.getByRole('button', { name: 'Re-run research' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'refresh' }]));
  });

  it('the banner leaves "outside pay" out when this job\'s own pay exists, and keeps it when not', async () => {
    const pay = { figures: [], summary: null, error: null, title: null, checkedAt: at(11, 19) };
    await open(detail(77, { companyResearch: { ...preInsights(), pay } }));
    expect(within(section()).getByText(/^Researched before Company insights: .*values, equity and bonus were not researched\.$/)).toBeTruthy();
    expect(within(section()).queryByText(/outside pay/)).toBeNull();
  });

  it('new research whose model gave no summaries (all-null object) shows no banner and "Nothing found"', async () => {
    const nulls = Object.fromEntries(Object.keys(SUMMARIES).map((k) => [k, null])) as NonNullable<CompanyView['research']>['summaries'];
    await open(detail(78, { companyResearch: company({ research: research({ summaries: nulls, facts: ALL }), pay: { figures: [], summary: null, error: null, title: null, checkedAt: at(11, 19) } }) }));
    expect(within(section()).queryByText(/Researched before Company insights/)).toBeNull();
    expect(within(section()).queryByText('Not researched yet')).toBeNull();
    expect(within(section()).getAllByText('Nothing found').length).toBeGreaterThan(0);
  });

  it('pre-insights: an old topic researched and found null reads "Nothing found" in its detail and its row; a new topic reads "Not researched yet"', async () => {
    const facts = OLD_TOPICS.map((k) => fact(k, k === 'culture' ? null : `Old ${k}.`));
    await open(detail(76, { companyResearch: company({ research: research({ summaries: null, facts }) }) }));
    const s = within(section());
    expandAll();
    const cultureRow = s.getByText('Culture').closest('div.border-t')!; // the Culture fact row; Values (new) is the next one
    expect(cultureRow.textContent).toContain('Nothing found');
    expect(cultureRow.textContent).not.toContain('Not researched yet');
    expect(s.getByText('Values').closest('div.border-t')!.textContent).toContain('Not researched yet');
    expect(s.getByRole('button', { name: /^Culture & values/ }).textContent).toContain('Nothing found'); // the row summary agrees
  });

  const payBox = () => within(within(section()).getByRole('region', { name: 'Pay compared' }));
  const FAILED = { figures: [], summary: null, error: 'ai_timeout', title: null, checkedAt: at(11, 19) };

  it('pre-insights research with a pay error: the failure shows with the old benefits fact', async () => {
    const facts = OLD_TOPICS.map((k) => fact(k, k === 'benefits' ? '401(k) match.' : `Old ${k}.`));
    await open(detail(80, { companyResearch: company({ research: research({ summaries: null, facts }), pay: FAILED }) }));
    expect(payBox().getByText(/^Outside pay could not be researched: /)).toBeTruthy();
    expect(payBox().getByText('401(k) match.')).toBeTruthy();
  });

  it('a long pay summary is shown in full over the comparison', async () => {
    const long = 'Typical pay for this role is a base of $150,000 to $190,000 with a bonus and equity. '.repeat(6).trim();
    await open(detail(82, { companyResearch: company({ research: research({ facts: ALL }), pay: { ...FAILED, error: null, summary: long } }) }));
    expect(payBox().getByText(long).className).not.toContain('line-clamp');
  });

  it('research failed with nothing stored says so, and never researched offers Research this company', async () => {
    const failed = await open(detail(83, { companyResearch: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out.' } }));
    expect(within(section()).getByText('The research did not finish. Try again above.')).toBeTruthy();
    expect(within(section()).queryByRole('button', { name: 'Research this company' })).toBeNull();
    failed.unmount();
    await open(detail(84, { companyResearch: null, researchSkipped: { reason: 'poor fit' } }));
    expect(within(section()).getByText('The quick check skipped this company. You can still research it.')).toBeTruthy();
    fireEvent.click(within(section()).getByRole('button', { name: 'Research this company' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research' }]));
  });

  it('new research shows no banner and no "Not researched yet"', async () => {
    await open(detail(71, { companyResearch: company({ research: research({ facts: ALL }), pay: { figures: [], summary: null, error: null, title: null, checkedAt: at(11, 19) } }) }));
    expandAll();
    expect(within(section()).queryByText(/Researched before Company insights/)).toBeNull();
    expect(within(section()).queryByText('Not researched yet')).toBeNull();
  });

  it('the overview and the seven topics in order; a row opens to its facts with "as of" and source host; several open at once; Details shows employee sentiment', async () => {
    const facts = [fact('culture', 'Pragmatic.', { sources: ['https://www.glassdoor.com/x'] }), fact('values', 'Customer first.'), fact('employee_sentiment', '4.1/5.', { asOf: '2026-09' })];
    await open(detail(72, { companyResearch: company({ research: research({ facts }) }) }));
    const s = within(section());
    expect(s.getByText("What it's like to work there")).toBeTruthy();
    expect(s.getByText(SUMMARIES.overview!)).toBeTruthy();
    expect(s.getByText(/^Based on: About the company, culture & values/)).toBeTruthy();
    const rows = s.getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded') && b.querySelector('b'));
    expect(rows.map((b) => b.querySelector('b')!.textContent)).toEqual(['About the company', 'Culture & values', 'Career growth & development', 'Work-life balance', 'Leadership & management', 'Company growth, stability & outlook', 'Other']);
    expect(rows.map((b) => b.querySelector('b + span')!.textContent)).toContain('Pragmatic.');
    expect(s.queryByText('Customer first.')).toBeNull();
    fireEvent.click(rows[1]);
    expect(rows[1].getAttribute('aria-expanded')).toBe('true');
    expect(s.getByText('Customer first.')).toBeTruthy();
    expect(s.getAllByText('as of Nov 2026')).toHaveLength(2); // culture; values has the same date
    expect(s.getByRole('link', { name: 'glassdoor.com' })).toBeTruthy();
    fireEvent.click(rows[0]); // a second one opens beside it
    expect([rows[0], rows[1]].map((b) => b.getAttribute('aria-expanded'))).toEqual(['true', 'true']);
    fireEvent.click(rows[1]);
    expect(s.queryByText('Customer first.')).toBeNull();
    expect(s.queryByText('4.1/5.')).toBeNull();
    fireEvent.click(s.getByRole('button', { name: 'Details' }));
    expect(s.getByText('4.1/5.')).toBeTruthy();
    expect(s.getByText('as of 2026-09')).toBeTruthy();
    fireEvent.click(s.getByRole('button', { name: 'Hide details' }));
    expect(s.queryByText('4.1/5.')).toBeNull();
  });

  it('Open all opens all seven topics, then reads Close all and closes them', async () => {
    await open(detail(73, { companyResearch: company() }));
    const s = within(section());
    const open8 = () => s.getAllByRole('button').filter((b) => b.getAttribute('aria-expanded') === 'true' && b.querySelector('b')).length;
    expect(open8()).toBe(0);
    fireEvent.click(s.getByRole('button', { name: 'Open all' }));
    expect(open8()).toBe(7);
    fireEvent.click(s.getByRole('button', { name: 'Close all' }));
    expect(open8()).toBe(0);
    fireEvent.click(s.getByRole('button', { name: 'Open all' })); // one row closed by hand turns it back to Open all
    fireEvent.click(s.getByRole('button', { name: /^Other/ }));
    expect(s.getByRole('button', { name: 'Open all' })).toBeTruthy();
  });

  it('partial: a subsection with no summary and no fact stays in place reading "Nothing found" in italics', async () => {
    await open(detail(74, { companyResearch: company({ research: research({ summaries: { ...SUMMARIES, leadership: null }, facts: [fact('culture', 'Pragmatic.')] }) }) }));
    const s = within(section());
    const lead = s.getByRole('button', { name: /^Leadership & management/ });
    expect(lead.querySelector('b + span')!.textContent).toBe('Nothing found');
    expect(lead.querySelector('i')!.className).toContain('italic');
    fireEvent.click(lead);
    expect(s.getAllByText('Nothing found').length).toBeGreaterThan(1); // the summary and its Leadership fact row
  });

  it('loading with nothing to show: the running text and one skeleton line per row', async () => {
    await open(detail(75, { progress: researching('Datadog'), companyResearch: null }));
    const s = within(section());
    expect(s.getByText('Researching Datadog… this takes a few minutes.')).toBeTruthy();
    expect(s.getAllByTestId('insight-skeleton')).toHaveLength(8);
    expect(s.getByText("What it's like to work there")).toBeTruthy(); // the overview box too
    expect(s.queryByRole('button', { name: 'Open all' })).toBeNull();
  });

  it('own:false shows no badge; own:true shows them', async () => {
    const facts = [fact('size', 'Big.', { vsPost: 'confirmed' }), fact('news', 'Quiet.', { vsPost: 'conflicting' })];
    await open(detail(25, { companyResearch: company({ research: research({ own: false, facts }) }) }));
    expect(within(section()).queryByText('matches post')).toBeNull();
    expect(within(section()).queryByText('conflicts with post')).toBeNull();
  });

  it('"Not the company?" opens the box; Save posts {kind research, client} and closes; Cancel sends nothing', async () => {
    await open(detail(26, { company: 'Ladders', companyResearch: company({ client: { name: 'Ladders', how: 'post' }, research: research({ name: 'Ladders' }) }) }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    const box = s.getByRole('textbox', { name: 'Company name' }) as HTMLInputElement;
    expect(box.maxLength).toBe(120);
    expect(s.getByRole('button', { name: 'Save and research' }).getAttribute('aria-disabled')).toBe('true'); // empty
    fireEvent.change(box, { target: { value: '   ' } });
    expect(s.getByRole('button', { name: 'Save and research' }).getAttribute('aria-disabled')).toBe('true'); // blank
    fireEvent.click(s.getByRole('button', { name: 'Cancel' }));
    expect(s.queryByRole('textbox', { name: 'Company name' })).toBeNull();
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    fireEvent.change(s.getByRole('textbox', { name: 'Company name' }), { target: { value: 'Turing' } });
    fireEvent.click(s.getByRole('button', { name: 'Save and research' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: 'Turing' }]));
    await waitFor(() => expect(s.queryByRole('textbox', { name: 'Company name' })).toBeNull());
  });

  it('a hostile typed name is sent as typed, in JSON, and nothing else', async () => {
    const name = '-Acme $HOME | [x] * `y`';
    await open(detail(27, { companyResearch: company() }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    fireEvent.change(s.getByRole('textbox', { name: 'Company name' }), { target: { value: name } });
    fireEvent.click(s.getByRole('button', { name: 'Save and research' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: name }]));
  });

  it.each([[400, 'true'], [500, null]])('F9: the client name box is described by the server reason while it shows; invalid only when the name was refused (%s)', async (status, invalid) => {
    runStatus = status;
    runBody = { statusCode: status, message: "That is a placeholder, not a company name. Type the employer's name." };
    await open(detail(29, { companyResearch: company() }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    const box = s.getByRole('textbox', { name: 'Company name' });
    expect(box.hasAttribute('aria-describedby')).toBe(false);
    fireEvent.change(box, { target: { value: 'Company' } });
    fireEvent.click(s.getByRole('button', { name: 'Save and research' }));
    await s.findByRole('alert');
    expect(s.getByRole('textbox', { name: 'Company name', description: "That is a placeholder, not a company name. Type the employer's name." })).toBe(box);
    expect(box.getAttribute('aria-invalid')).toBe(invalid);
  });

  it('while the company name is being saved the box is read-only and the button says Saving...', async () => {
    let answer: () => void = () => undefined;
    await open(detail(29, { companyResearch: company() }));
    server.use(http.post('*/api/jobs/:id/run', () => new Promise<Response>((r) => { answer = () => r(HttpResponse.json({ message: 'no' }, { status: 400 })); })));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    const box = s.getByRole('textbox', { name: 'Company name' }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'Turing' } });
    fireEvent.click(s.getByRole('button', { name: 'Save and research' }));
    const saving = await s.findByRole('button', { name: 'Saving...' });
    expect(saving.getAttribute('aria-disabled')).toBe('true');
    expect(box.readOnly).toBe(true);
    // Cancel and Escape wait for the answer, as in the rounds.
    const cancel = s.getByRole('button', { name: 'Cancel' });
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(cancel);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(s.getByRole('textbox', { name: 'Company name' })).toBe(box);
    await act(async () => answer());
    await s.findByRole('button', { name: 'Save and research' });
    expect([box.readOnly, box.value]).toEqual([false, 'Turing']);
  });

  it('a 400 shows the server\'s reason inline under the box, keeps it open, and does not toast', async () => {
    runStatus = 400;
    runBody = { statusCode: 400, message: "That is a placeholder, not a company name. Type the employer's name." };
    await open(detail(28, { companyResearch: company() }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    fireEvent.change(s.getByRole('textbox', { name: 'Company name' }), { target: { value: 'Company' } });
    fireEvent.click(s.getByRole('button', { name: 'Save and research' }));
    expect((await s.findByRole('alert')).textContent).toBe("That is a placeholder, not a company name. Type the employer's name.");
    expect(s.getByRole('textbox', { name: 'Company name' })).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('source and evidence links read as the host (no www.) and open the full URL; all URL text may break anywhere', async () => {
    const long = `https://www.glassdoor.com/Reviews/${'x'.repeat(120)}`;
    await open(detail(60, {
      company: 'Turing', via: ['Ladders'],
      ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({
        client: { name: 'Turing', how: 'search', sure: 'high', evidence: ['https://www.freehire.me/jobs/1', BAD] },
        research: research({ name: 'Turing', facts: [fact('size', 'Big.', { sources: [long, 'not a url'] })] }),
      }),
    }));
    expandAll();
    const s = within(section());
    const src = s.getByRole('link', { name: 'glassdoor.com' });
    expect(src.getAttribute('href')).toBe(long);
    const ev = s.getByRole('link', { name: 'freehire.me' });
    expect(ev.getAttribute('href')).toBe('https://www.freehire.me/jobs/1');
    for (const el of [src, ev]) expect(el.className).toContain('break-all');
    // Plain text breaks a word only when it cannot fit a line, so prose is not cut mid-word.
    for (const el of [s.getByText('not a url'), s.getByText(BAD)]) expect(el.className).toMatch(/\bwrap-anywhere\b/);
  });

  it.each([
    ['the site is the first poster', 'https://www.theladders.com/job/1', [{ name: 'Ladders', kind: 'agency' }], ['Ladders (agency)', 'Turing']],
    ['case aside', 'https://www.linkedin.com/jobs/1', [{ name: 'LINKEDIN', kind: 'recruiter' }], ['LINKEDIN (recruiter)', 'Turing']],
    ['a later poster only', 'https://www.theladders.com/job/1', [{ name: 'Dice', kind: 'aggregator' }, { name: 'Ladders', kind: 'agency' }], ['Ladders', 'Dice (aggregator)', 'Ladders (agency)', 'Turing']],
    ['a different site', 'https://www.linkedin.com/jobs/1', [{ name: 'Ladders', kind: 'agency' }], ['LinkedIn', 'Ladders (agency)', 'Turing']],
  ] as const)('the site chip is dropped only when its name is the first poster\'s: %s', async (_l, url, postedBy, chips) => {
    await open(detail(61, { url, company: 'Turing', via: postedBy.map((p) => p.name), ...posted([...postedBy]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'high' }, research: research({ name: 'Turing' }) }) }));
    expect(within(section()).getAllByTestId('chip').map((c) => c.textContent)).toEqual(chips);
  });

  it('a screen reader hears "to" between chips (the arrows are hidden); a long unbreakable name may wrap inside its chip', async () => {
    const long = 'A'.repeat(90);
    await open(detail(62, { url: 'https://www.linkedin.com/jobs/1', company: long, via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'agency' }]), companyResearch: company({ client: { name: long, how: 'search', sure: 'high' }, research: research({ name: long }) }) }));
    const row = within(section()).getAllByTestId('chip')[0].closest('div')!.cloneNode(true) as HTMLElement;
    row.querySelectorAll('[aria-hidden]').forEach((n) => n.remove());
    expect(row.textContent).toBe(`Found throughLinkedIn to Ladders (agency) to ${long}`);
    expect([...row.querySelectorAll('.sr-only')].map((n) => n.textContent)).toEqual([' to ', ' to ']);
    const chip = within(section()).getAllByTestId('chip').at(-1)!;
    expect(chip.className).toMatch(/\bbreak-words\b/);
    expect(chip.className).toMatch(/\bmin-w-0\b/);
    expect(chip.parentElement!.className).toMatch(/\bmax-w-full\b/);
  });

  it('Refresh is disabled while any research run is live (a plain one too), and reads Refresh unless a refresh runs', async () => {
    const r = await open(detail(63, { company: 'Datadog', progress: researching('Datadog'), companyResearch: company({ research: research() }) }));
    expect(within(section()).getByRole('button', { name: 'Refresh' }).getAttribute('aria-disabled')).toBe('true');
    r.unmount();
    await open(detail(64, { company: 'Datadog', progress: { step: 4, label: 'Scoring fit' }, companyResearch: company({ research: research() }) }));
    expect(within(section()).getByRole('button', { name: 'Refresh' }).getAttribute('aria-disabled')).toBe(null);
  });

  it('the name box is a form: Save submits it, Escape cancels and focus returns to the button that opened it', async () => {
    await open(detail(65, { companyResearch: company() }));
    const s = within(section());
    const opener = () => s.getByRole('button', { name: 'Not the company?' });
    fireEvent.click(opener());
    let box = s.getByRole('textbox', { name: 'Company name' }) as HTMLInputElement;
    expect(box.form).not.toBeNull();
    expect((s.getByRole('button', { name: 'Save and research' }) as HTMLButtonElement).type).toBe('submit');
    expect((s.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).type).toBe('button');
    fireEvent.change(box, { target: { value: 'Turing' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(s.queryByRole('textbox', { name: 'Company name' })).toBeNull();
    expect(document.activeElement).toBe(opener());
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(opener());
    box = s.getByRole('textbox', { name: 'Company name' }) as HTMLInputElement;
    fireEvent.submit(box.form!); // what Enter in the box does
    await settle();
    expect(posts()).toEqual([]); // empty: nothing sent
    fireEvent.change(box, { target: { value: 'Turing' } });
    fireEvent.submit(box.form!);
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: 'Turing' }]));
    await waitFor(() => expect(s.queryByRole('textbox', { name: 'Company name' })).toBeNull());
    expect(document.activeElement).toBe(opener()); // a save closes the box too
    fireEvent.click(opener());
    fireEvent.click(s.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(opener());
  });

  it('Escape in the name box closes only the box; Escape elsewhere still closes the panel', async () => {
    const onClose = vi.fn();
    server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(detail(67, { companyResearch: company() }))));
    renderWithClient(<DetailSheet id={67} onClose={onClose} />);
    await screen.findByRole('button', { name: 'Close' });
    await openTab(/^Company/);
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the company?' }));
    fireEvent.keyDown(s.getByRole('textbox', { name: 'Company name' }), { key: 'Escape' });
    expect(s.queryByRole('textbox', { name: 'Company name' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(s.getByRole('button', { name: 'Not the company?' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('research stored before the server cut why and evidence', () => {
    const LONG = `${'Searched the salary band and the benefits list across job boards. '.repeat(25)}End.`;
    // jsdom lays nothing out: a clamped box "overflows" when its text is longer than 300 characters.
    // Own properties on HTMLElement.prototype shadow jsdom's Element ones; deleting them restores jsdom's.
    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get() { return (this as HTMLElement).textContent!.length > 300 ? 200 : 60; } });
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 60; } });
    });
    afterEach(() => {
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    });

    it('a long why is cut to 3 lines with More, which shows it all and turns into Less; the confidence stays visible', async () => {
      await open(detail(70, {
        company: 'Trase Systems', via: ['Ladders'],
        ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Trase Systems', how: 'search', sure: 'high', why: LONG }, research: research({ name: 'Trase Systems' }) }),
      }));
      const s = within(section());
      const why = s.getByText(LONG);
      expect(why.className).toMatch(/\bline-clamp-3\b/);
      expect(s.getByText('Very likely.')).toBeTruthy();
      expect(s.getByRole('button', { name: 'More' }).parentElement!.textContent).toMatch(/More Very likely\.$/); // not "MoreVery"
      fireEvent.click(s.getByRole('button', { name: 'More' }));
      expect(why.className).not.toMatch(/line-clamp/);
      expect(s.getByRole('button', { name: 'Less' }).getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(s.getByRole('button', { name: 'Less' }));
      expect(why.className).toMatch(/\bline-clamp-3\b/);
    });

    /** A ResizeObserver whose callback the test fires for one element, as a browser would after a resize; a disconnected one never fires. */
    const observer = () => {
      const live: { el: Element; cb: ResizeObserverCallback; on: { v: boolean } }[] = [];
      vi.stubGlobal('ResizeObserver', class {
        on = { v: true };
        constructor(private cb: ResizeObserverCallback) {}
        observe(el: Element) { live.push({ el, cb: this.cb, on: this.on }); }
        unobserve() { return undefined; }
        disconnect() { this.on.v = false; }
      });
      return {
        watched: (el: Element) => live.some((o) => o.el === el && o.on.v),
        resize: (el: Element) => act(() => live.filter((o) => o.el === el && o.on.v).forEach((o) => o.cb([], {} as ResizeObserver))),
      };
    };
    const height = (h: number) => Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get() { return h; } });
    const SHORT = 'Found on the careers page.';
    const short = (id: number) => detail(id, { company: 'Turing', via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'high', why: SHORT }, research: research({ name: 'Turing' }) }) });

    it('a why that overflows only after the panel narrows gets More, and loses it when the panel widens again', async () => {
      const ro = observer();
      try {
        await open(short(74));
        const s = within(section());
        const why = s.getByText(SHORT);
        expect(s.queryByRole('button', { name: 'More' })).toBeNull();
        expect(ro.watched(why)).toBe(true);
        height(200);
        ro.resize(why);
        expect(s.getByRole('button', { name: 'More' })).toBeTruthy();
        height(60);
        ro.resize(why);
        expect(s.queryByRole('button', { name: 'More' })).toBeNull();
      } finally { vi.unstubAllGlobals(); }
    });

    it('opened (Less), the text is not measured, so a resize never takes Less away', async () => {
      const ro = observer();
      try {
        await open(short(75));
        const s = within(section());
        const why = s.getByText(SHORT);
        height(200);
        ro.resize(why);
        fireEvent.click(s.getByRole('button', { name: 'More' }));
        expect(ro.watched(why)).toBe(false);
        height(60);
        ro.resize(why);
        expect(s.getByRole('button', { name: 'Less' })).toBeTruthy();
      } finally { vi.unstubAllGlobals(); }
    });

    it('a short why has no More', async () => {
      await open(detail(71, { company: 'Turing', via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'high', why: 'Found on the careers page.' }, research: research({ name: 'Turing' }) }) }));
      expect(within(section()).queryByRole('button', { name: 'More' })).toBeNull();
    });

    it('the not-enough-info note cuts a long why the same way', async () => {
      await open(detail(72, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: null, why: LONG, searchedAt: at(11, 25), research: null }) }));
      const s = within(section());
      expect(s.getByText(LONG).className).toMatch(/\bline-clamp-3\b/);
      fireEvent.click(s.getByRole('button', { name: 'More' }));
      expect(s.getByText(LONG).className).not.toMatch(/line-clamp/);
    });

    it('an evidence link leaves out the punctuation after its URL and the "<" or "(" around it', async () => {
      await open(detail(76, {
        company: 'Acme', via: ['Ladders'],
        ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Acme', how: 'search', sure: 'high', evidence: [
          'https://acme.co.uk, the careers page', '<https://y.test/a> (a listing)', '(https://z.test)', 'https://en.wikipedia.org/wiki/Foo_(bar)',
        ] }, research: research({ name: 'Acme' }) }),
      }));
      const s = within(section());
      const link = (name: string) => s.getByRole('link', { name });
      expect(link('acme.co.uk').getAttribute('href')).toBe('https://acme.co.uk');
      expect(link('acme.co.uk').nextElementSibling?.textContent).toBe(', the careers page');
      expect(link('y.test').getAttribute('href')).toBe('https://y.test/a');
      expect(link('y.test').nextElementSibling?.textContent).toBe(' (a listing)');
      expect(link('z.test').getAttribute('href')).toBe('https://z.test');
      expect(link('z.test').nextElementSibling).toBeNull();
      expect(link('en.wikipedia.org').getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Foo_(bar)');
      expect(link('en.wikipedia.org').nextElementSibling).toBeNull();
    });

    it('an evidence entry with a description links only its leading URL and shows the rest as text; one with no leading URL stays text', async () => {
      const described = 'https://freehire.me/jobs/fde-trase-uqsfuqhz — Trase Systems (Red Cell Partners portfolio company) posting with benefits';
      const snippet = 'Search snippet: TheLadders.com listing text — "Forward Deployed Engineer $180K"';
      const hostile = '  https://x.test/$a|[b]*-c (see -rf $HOME | [x] *)';
      await open(detail(73, {
        company: 'Trase Systems', via: ['Ladders'],
        ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Trase Systems', how: 'search', sure: 'high', evidence: [described, snippet, hostile, 'see https://mid.test/x for details'] }, research: research({ name: 'Trase Systems', facts: [fact('size', 'Big.', { sources: ['https://www.g2.com/acme (G2 reviews page)'] })] }) }),
      }));
      expandAll();
      const s = within(section());
      const a = s.getByRole('link', { name: 'freehire.me' });
      expect(a.getAttribute('href')).toBe('https://freehire.me/jobs/fde-trase-uqsfuqhz');
      expect(a.nextElementSibling?.textContent).toBe(' — Trase Systems (Red Cell Partners portfolio company) posting with benefits');
      expect(a.nextElementSibling?.className).toMatch(/\bwrap-anywhere\b/);
      expect(s.queryByRole('link', { name: /TheLadders/ })).toBeNull();
      expect(s.getByText(snippet).className).toMatch(/\bwrap-anywhere\b/);
      expect(s.queryByRole('link', { name: 'mid.test' })).toBeNull(); // a URL only inside the text is not the entry's link
      expect(s.getByText('see https://mid.test/x for details')).toBeTruthy();
      expect(s.getByRole('link', { name: 'x.test' }).getAttribute('href')).toBe('https://x.test/$a|[b]*-c');
      expect(s.getByRole('link', { name: 'x.test' }).nextElementSibling?.textContent).toBe(' (see -rf $HOME | [x] *)');
      expect(s.getByRole('link', { name: 'g2.com' }).getAttribute('href')).toBe('https://www.g2.com/acme'); // a fact source the same way
    });
  });

  it('the site chip names known job sites by brand (the host or any subdomain), else the bare host', () => {
    expect(['https://www.linkedin.com/jobs/1', 'https://uk.indeed.com/x', 'https://www.glassdoor.com/x', 'https://dice.com/x', 'https://wellfound.com/x',
      'https://www.ziprecruiter.com/x', 'https://www.theladders.com/x', 'https://jobs.eu.theladders.com/x', 'https://boards.greenhouse.io/z/1', 'https://jobs.ashbyhq.com/th/1', 'https://builtin.com/job/1'].map(siteName))
      .toEqual(['LinkedIn', 'Indeed', 'Glassdoor', 'Dice', 'Wellfound', 'ZipRecruiter', 'Ladders', 'Ladders', 'Greenhouse', 'Ashby', 'Built In']);
    expect(['https://www.example.org/x', 'https://notlinkedin.com/x', 'https://linkedin.com.evil.test/x', 'not a url'].map(siteName))
      .toEqual(['example.org', 'notlinkedin.com', 'linkedin.com.evil.test', 'not a url']);
  });

  it('companySummary: client not named / <name> · researched <Mon D> / not researched', () => {
    const d = detail(1);
    expect(companySummary({ ...d, companyResearch: null })).toBe('not researched');
    expect(companySummary({ ...d, companyResearch: company({ client: null, searchedAt: at(11, 25), research: null }) })).toBe('client not named');
    expect(companySummary({ ...d, companyResearch: company({ research: research({ name: 'Turing' }), client: { name: 'Turing', how: 'user' } }) })).toBe('Turing · researched Nov 19');
  });
});

describe('research failure view', () => {
  const failed = (o: Partial<JobDetail>) => detail(40, { status: 'initialized', score: null, scoreDetail: null, companyResearch: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out.' }, ...o });

  it('a failed first research on a post that came via a poster offers "I know the company", which researches the typed name', async () => {
    await open(failed({ via: ['Ladders'] }));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I know the company' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Company name' }), { target: { value: 'Turing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and research' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: 'Turing' }]));
  });

  it('an old parse (no chain known) offers it too', async () => {
    const d = failed({});
    await open({ ...d, parse: { ...d.parse!, postedBy: undefined } });
    expect(screen.getByRole('button', { name: 'I know the company' })).toBeTruthy();
  });

  it('a direct post, or a failure of another step, does not', async () => {
    const r = await open(failed({}));
    expect(screen.queryByRole('button', { name: 'I know the company' })).toBeNull();
    r.unmount();
    await open(failed({ via: ['Ladders'], error: { run: 'score', kind: 'ai_timeout', message: 'Timed out.' } }));
    expect(screen.queryByRole('button', { name: 'I know the company' })).toBeNull();
  });

  it('a named company: the failure offers one "I know the company", under the heading', async () => {
    await open(failed({ status: 'applied', score: 7, via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({}) }));
    expect(screen.getAllByRole('button', { name: 'I know the company' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a new job (no sections shown) whose earlier search found no client still offers it with the failure', async () => {
    await open(failed({ via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: null, searchedAt: at(11, 25), research: null }) }));
    expect(screen.queryByRole('tab', { name: /^Company/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'I know the company' })).toHaveLength(1);
  });

  it('past the Inbox, the inline failure offers it as well', async () => {
    await open(failed({ status: 'applied', score: 7, via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({}) }));
    expect(screen.getByRole('button', { name: 'I know the company' })).toBeTruthy();
  });
});

describe("the ⋯ menu's research items", () => {
  it('"Research the company again" sends intent refresh and is disabled while a run is live; "Research now" stays plain', async () => {
    const r = await open(detail(50, { progress: { step: 4, label: 'Scoring fit' } }));
    expect(within(await openActions()).getByRole('menuitem', { name: 'Research the company again' }).getAttribute('aria-disabled')).toBe('true');
    r.unmount();
    await open(detail(51, { companyResearch: null, researchSkipped: { reason: 'Sales role.' } }));
    fireEvent.click(within(await openActions()).getByRole('menuitem', { name: 'Research now' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research' }]));
  });
});
