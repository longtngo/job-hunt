import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { copy, type CompanyView, type Fact, type JobDetail } from '@jh/shared';
import { server } from '../../test/setup';
import { company, detail, parse, renderWithClient, testQueryClient } from '../../test/fixtures';
import job1Detail from '../../test/gh/job1-detail.json?raw';
import legacyDetail from '../../test/gh/legacy-detail.json?raw';
import { DetailSheet } from './DetailSheet';
import { companySummary, siteName } from './Sections';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

// Local noon, so the dates read the same in every time zone. "Today" is Nov 25.
const at = (month: number, day: number) => new Date(2026, month - 1, day, 12).toISOString();
const BAD = ['java', 'script:alert(1)'].join(''); // built so lint's script-URL rule does not flag the fixture
const fact = (key: Fact['key'], value: string | null, o: Partial<Fact> = {}): Fact => ({ key, value, sources: [], vsPost: 'not_in_post', asOf: 'Nov 2026', ...o });
const research = (o: Partial<NonNullable<CompanyView['research']>> = {}): NonNullable<CompanyView['research']> =>
  ({ name: 'Datadog', researchedAt: at(11, 19), keptUntil: at(12, 19), stale: false, forJob: null, own: true, old: false, facts: [fact('size', 'About 6,500 employees.')], ...o });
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
  return r;
};
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const section = () => screen.getByText('Company', { selector: '[data-testid="section-title"]' }).closest('[data-slot="collapsible"]') as HTMLElement;
const subtitle = () => document.querySelector('[data-slot="sheet-description"]')!;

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
  it('direct: the company is the subtitle; the meta line reads "for this job · kept until"; facts grouped; Refresh posts intent refresh', async () => {
    await open(detail(10, { company: 'Datadog', companyResearch: company({ client: { name: 'Datadog', how: 'post' }, research: research({ facts: ALL }) }) }));
    expect(subtitle().textContent).toBe('Datadog');
    const s = within(section());
    expect(s.getByText('Datadog · researched Nov 19')).toBeTruthy();
    expect(s.getByText('Researched Nov 19 for this job · kept until Dec 19')).toBeTruthy();
    expect(s.getAllByTestId('group').map((g) => g.textContent)).toEqual(['Money', 'People', 'Company']);
    expect(s.queryByTestId('chain')).toBeNull(); // no poster between site and client
    expect(s.queryByText('Nothing found')).toBeNull();
    expect(s.getByText('matches post').className).toContain('bg-hi-soft');
    expect(s.getByText('conflicts with post').className).toContain('bg-mid-soft');
    expect(s.queryByText(/not in post/)).toBeNull();
    expect(s.getAllByText('as of Nov 2026')).toHaveLength(12);
    expect(s.getByRole('link', { name: 'sec.gov' }).getAttribute('href')).toBe('https://sec.gov/x');
    expect(s.queryByRole('link', { name: /script:/ })).toBeNull(); // a non-http source stays plain text
    expect(s.getByText(BAD)).toBeTruthy();
    fireEvent.click(s.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'refresh' }]));
  });

  it('a hand job with no link: the chain has no site chip', async () => {
    await open(detail(12, {
      company: 'Turing', via: ['Ladders'], url: '', byHand: true, ...posted([{ name: 'Ladders', kind: 'aggregator' }]),
      companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'medium', why: 'Found.', evidence: [] }, research: research({ name: 'Turing', facts: ALL }) }),
    }));
    expect(within(within(section()).getByTestId('chain')).getAllByTestId('chip').map((c) => c.textContent)).toEqual(['Ladders (aggregator)', 'Turing']);
  });

  it('found via a poster: "<client> · via <poster>", the chain box with how, "Likely." and http evidence only; no badges on research from another job', async () => {
    await open(detail(11, {
      company: 'Turing', via: ['Ladders', 'Dice'], url: 'https://www.linkedin.com/jobs/view/1',
      ...posted([{ name: 'Ladders', kind: 'aggregator' }, { name: 'Dice', kind: 'other' }]), companyResearch: company({
        client: { name: 'Turing', how: 'search', sure: 'medium', why: 'Found on Ladders’ own listing.', evidence: ['https://theladders.com/job/1', BAD] },
        research: research({ name: 'Turing', facts: ALL, own: false, forJob: { id: 9, company: 'Turing', companySource: 'client', via: ['Ladders'], url: 'https://a.com/j/9', status: 'ingested', archived: false, title: 'AI Trainer' } }),
      }),
    }));
    expect(subtitle().textContent).toBe('Turing · via Ladders → Dice');
    const s = within(section());
    expect(within(s.getByTestId('chain')).getAllByTestId('chip').map((c) => c.textContent)).toEqual(['LinkedIn', 'Ladders (aggregator)', 'Dice', 'Turing']);
    expect(within(s.getByTestId('chain')).getAllByTestId('chip').at(-1)!.className).toContain('text-primary');
    // Layout measured in Chromium at 360 px (shots-task6): each arrow stays with the chip after it, so no line ends on an arrow.
    expect(within(s.getByTestId('chain')).getAllByTestId('chip').slice(1).map((c) => [c.previousElementSibling?.textContent, /\binline-flex\b/.test(c.parentElement?.className ?? '')])).toEqual(Array(3).fill(['→', true]));
    expect(s.getByText('Found on Ladders’ own listing.').nextElementSibling?.textContent).toBe('Likely.');
    expect(s.getByRole('link', { name: 'theladders.com' }).getAttribute('href')).toBe('https://theladders.com/job/1');
    expect(s.queryByRole('link', { name: /script:/ })).toBeNull();
    expect(s.getByText('Researched Nov 19 for another job (Turing · AI Trainer) · kept until Dec 19')).toBeTruthy();
    expect(s.queryByText('matches post')).toBeNull();
    expect(s.queryByText('conflicts with post')).toBeNull();
  });

  // The other job sits in a sentence: a found client is its name, a job with no client found is its post, never a label ("posted by …").
  it.each([
    ['a poster', { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }, 'the Ladders → Dice post'],
    ['a client not named', { company: 'Client not named', companySource: 'notNamed', via: ['Ladders'] }, 'the Ladders post'],
    ['a found client', { company: 'Turing', companySource: 'client', via: ['Ladders'] }, 'Turing'],
  ] as const)('research from another job whose company is %s names that job by its post, or a found client by its name', async (_l, other, name) => {
    await open(detail(16, { companyResearch: company({ research: research({ own: false, forJob: { id: 9, url: 'https://a.com/j/9', status: 'ingested', archived: false, title: 'AI Trainer', ...other, via: [...other.via] } }) }) }));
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
      companyResearch: company({ research: research({ own: false, forJob: { id: 9, company: 'Trase Systems', companySource: 'client', via: ['Ladders'], url: 'https://a.com/j/9', title, archived: false, ...o } }) }),
    }));
    expect(within(section()).getByText(`Researched Nov 19 for another job (${text}) · kept until Dec 19`)).toBeTruthy();
  });

  it('a poster shown as the company (first research failed) reads "posted by", not "via"', async () => {
    await open(detail(15, { company: 'ladders ', companySource: 'poster', via: ['Ladders'], status: 'initialized', score: null, scoreDetail: null, companyResearch: null, error: { run: 'research', kind: 'ai_timeout', message: 'Timed out.' } }));
    expect(subtitle().textContent).toBe('posted by Ladders');
    expect(subtitle().textContent).not.toContain('via');
  });

  it('the post\'s own company "Ladders Inc" is its poster "Ladders" by key (server companySource): "posted by Ladders"', async () => {
    await open(detail(19, { company: 'Ladders Inc', companySource: 'poster', via: ['Ladders'], companyResearch: null }));
    expect(subtitle().textContent).toBe('posted by Ladders');
  });

  it('a client not named with two posters reads "posted by" the whole chain, as its card does', async () => {
    await open(detail(18, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders', 'Dice'], companyResearch: null }));
    expect(subtitle().textContent).toBe('Client not named · posted by Ladders → Dice');
  });

  it('a found client that came via a poster keeps "<client> · via <poster>"', async () => {
    await open(detail(16, { company: 'Turing', via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'high' }, research: research({ name: 'Turing' }) }) }));
    expect(subtitle().textContent).toBe('Turing · via Ladders');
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
  it('a legacy parse whose search named the poster: "<client> · via Ladders" and the chain site → Ladders → client', async () => {
    const d = legacy();
    await open({
      ...d, company: 'Trase Systems', companySource: 'client', via: ['Ladders'], url: 'https://www.linkedin.com/jobs/view/1',
      companyResearch: { ...d.companyResearch!, client: { name: 'Trase Systems', how: 'search', sure: 'high', poster: 'Ladders' }, sinceRead: true },
    });
    expect(d.parse?.postedBy).toBeUndefined();
    expect(subtitle().textContent).toBe('Trase Systems · via Ladders');
    expect(within(within(section()).getByTestId('chain')).getAllByTestId('chip').map((c) => c.textContent)).toEqual(['LinkedIn', 'Ladders', 'Trase Systems']);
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

  it('not enough info: the note with why and "Searched Nov 25.", Search again and I know the client; no meta, no Refresh, no stale ask', async () => {
    await open(detail(13, {
      company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'],
      ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: null, why: 'Ladders does not name it.', searchedAt: at(11, 25), research: null }),
    }));
    expect(subtitle().textContent).toBe('Client not named · posted by Ladders');
    expect(within(subtitle() as HTMLElement).getByText('Client not named').className).toContain('text-mid');
    const s = within(section());
    expect(s.getByText('client not named')).toBeTruthy();
    expect(s.getByText(/we don't know who the client is, so the company was not researched\./).textContent)
      .toBe("Not enough info: we don't know who the client is, so the company was not researched.");
    expect(s.getByText('Ladders does not name it.')).toBeTruthy();
    expect(s.getByText('Searched Nov 25.')).toBeTruthy();
    expect(s.queryByText(/^Researched/)).toBeNull();
    expect(s.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(s.queryByText('Not the client? Set it')).toBeNull();
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(s.getByRole('button', { name: 'Search again' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research' }]));
    fireEvent.click(s.getByRole('button', { name: 'I know the client' }));
    expect(s.getByRole('textbox', { name: 'Client company name' })).toBeTruthy();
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

  it('researching: the section reads "Researching <company>… this takes about a minute." with skeleton lines and no meta line', async () => {
    await open(detail(15, { company: 'Datadog', progress: researching('Datadog'), companyResearch: null }));
    const s = within(section());
    running('Researching Datadog… this takes about a minute.');
    expect(s.queryByText(/^Researched/)).toBeNull();
    expect(s.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(s.getByText('not researched')).toBeTruthy();
  });

  it('researching with no name known yet: "Researching the company… this takes about a minute."', async () => {
    await open(detail(16, { progress: researching(), companyResearch: null }));
    running('Researching the company… this takes about a minute.');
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
      expect(screen.getByText('Progress').compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(t.nextElementSibling?.getAttribute('data-testid')).toBe('skeleton');
      expect(screen.getAllByTestId('skeleton')).toHaveLength(3);
      expect(screen.queryByTestId('section-title')).toBeNull();
    };

    it.each([
      ['researching', researching('Datadog'), 'Researching Datadog… this takes about a minute.'],
      ['finding the client', finding('-Evil $HOME | [x] *\nnext'), 'Looking for the client -Evil $HOME | [x] *\nnext is hiring for…'],
    ])('%s: the running text and skeleton lines show below the Progress block', async (_l, progress, text) => {
      await open(fresh(20, { progress }));
      expect(screen.getByText(`Step 3 of 4: ${progress.label}`, { normalizer: (x) => x })).toBeTruthy();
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
      expect(screen.queryByText(/takes about a minute/)).toBeNull();
      expect(screen.queryByTestId('skeleton')).toBeNull();
    });
  });

  it('past the Inbox, a running research with nothing shown says Researching once, in the Company section', async () => {
    await open(detail(23, { company: 'Datadog', progress: researching('Datadog'), companyResearch: null }));
    expect(screen.getAllByText('Researching Datadog… this takes about a minute.')).toHaveLength(1);
    running('Researching Datadog… this takes about a minute.');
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
    expect((s.getByRole('button', { name: 'Refreshing…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('refreshing newer research: no amber note, only the button reads "Refreshing…"', async () => {
    await open(detail(21, { company: 'Datadog', companyResearch: company({ refreshing: true, research: research() }) }));
    const s = within(section());
    expect(s.queryByText(/Refreshing now/)).toBeNull();
    expect((s.getByRole('button', { name: 'Refreshing…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('refresh failed: the red note with Retry (intent refresh), the old research stays, no generic failure block', async () => {
    await open(detail(22, { company: 'Datadog', companyResearch: company({ research: research({ researchedAt: at(10, 2), keptUntil: at(11, 1), stale: true }), refreshError: { message: 'research took longer than 10 minutes.', at: at(11, 24) } }) }));
    const s = within(section());
    const note = s.getByText('Refresh failed: research took longer than 10 minutes. Showing the research from Oct 2.');
    expect(note.parentElement!.className).toContain('bg-lo-soft');
    expect(s.getByText('About 6,500 employees.')).toBeTruthy();
    expect(screen.queryByText(/Research failed/)).toBeNull();
    await settle(); calls.length = 0; // the stale ask (refused by the server's guard) is not what this test is about
    fireEvent.click(within(note.parentElement!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', intent: 'refresh' }]));
  });

  it('sparse: every topic with nothing found reads "Nothing found" in italics', async () => {
    await open(detail(23, { companyResearch: company({ research: research({ facts: [fact('size', 'About 18.'), fact('funding', 'Seed $4M.'), fact('news', null)] }) }) }));
    const none = within(section()).getAllByText('Nothing found');
    expect(none).toHaveLength(10);
    expect(none[0].className).toContain('italic');
  });

  it('old research shows only its own topics: no "Nothing found" for the missing ones, no "as of"', async () => {
    const facts: Fact[] = [{ key: 'size', value: 'Big.', sources: [], vsPost: 'confirmed' }, { key: 'news', value: 'Quiet.', sources: [], vsPost: 'not_in_post' }];
    await open(detail(24, { companyResearch: company({ client: null, research: research({ old: true, facts }) }) }));
    const s = within(section());
    expect(s.queryByText('Nothing found')).toBeNull();
    expect(s.getByText('Big.')).toBeTruthy();
    expect(s.getByText('Quiet.')).toBeTruthy();
    expect(s.queryByText(/as of/)).toBeNull();
    expect(s.getAllByTestId('group').map((g) => g.textContent)).toEqual(['Company']); // a group with none of its topics is left out
    expect(s.getByText('Not the client? Set it')).toBeTruthy(); // old research names its company too
  });

  it('own:false shows no badge; own:true shows them', async () => {
    const facts = [fact('size', 'Big.', { vsPost: 'confirmed' }), fact('news', 'Quiet.', { vsPost: 'conflicting' })];
    await open(detail(25, { companyResearch: company({ research: research({ own: false, facts }) }) }));
    expect(within(section()).queryByText('matches post')).toBeNull();
    expect(within(section()).queryByText('conflicts with post')).toBeNull();
  });

  it('"Not the client? Set it" opens the box; Save posts {kind research, client} and closes; Cancel sends nothing', async () => {
    await open(detail(26, { company: 'Ladders', companyResearch: company({ client: { name: 'Ladders', how: 'post' }, research: research({ name: 'Ladders' }) }) }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the client? Set it' }));
    const box = s.getByRole('textbox', { name: 'Client company name' }) as HTMLInputElement;
    expect(box.maxLength).toBe(120);
    expect((s.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true); // empty
    fireEvent.change(box, { target: { value: '   ' } });
    expect((s.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true); // blank
    fireEvent.click(s.getByRole('button', { name: 'Cancel' }));
    expect(s.queryByRole('textbox', { name: 'Client company name' })).toBeNull();
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(s.getByRole('button', { name: 'Not the client? Set it' }));
    fireEvent.change(s.getByRole('textbox', { name: 'Client company name' }), { target: { value: 'Turing' } });
    fireEvent.click(s.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: 'Turing' }]));
    await waitFor(() => expect(s.queryByRole('textbox', { name: 'Client company name' })).toBeNull());
  });

  it('a hostile typed name is sent as typed, in JSON, and nothing else', async () => {
    const name = '-Acme $HOME | [x] * `y`';
    await open(detail(27, { companyResearch: company() }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the client? Set it' }));
    fireEvent.change(s.getByRole('textbox', { name: 'Client company name' }), { target: { value: name } });
    fireEvent.click(s.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: name }]));
  });

  it('a 400 shows the server\'s reason inline under the box, keeps it open, and does not toast', async () => {
    runStatus = 400;
    runBody = { statusCode: 400, message: "That is a placeholder, not a company name. Type the employer's name." };
    await open(detail(28, { companyResearch: company() }));
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the client? Set it' }));
    fireEvent.change(s.getByRole('textbox', { name: 'Client company name' }), { target: { value: 'Company' } });
    fireEvent.click(s.getByRole('button', { name: 'Save' }));
    expect((await s.findByRole('alert')).textContent).toBe("That is a placeholder, not a company name. Type the employer's name.");
    expect(s.getByRole('textbox', { name: 'Client company name' })).toBeTruthy();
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
    ['the site is the first poster', 'https://www.theladders.com/job/1', [{ name: 'Ladders', kind: 'aggregator' }], ['Ladders (aggregator)', 'Turing']],
    ['case aside', 'https://www.linkedin.com/jobs/1', [{ name: 'LINKEDIN', kind: 'other' }], ['LINKEDIN', 'Turing']],
    ['a later poster only', 'https://www.theladders.com/job/1', [{ name: 'Dice', kind: 'aggregator' }, { name: 'Ladders', kind: 'aggregator' }], ['Ladders', 'Dice (aggregator)', 'Ladders (aggregator)', 'Turing']],
    ['a different site', 'https://www.linkedin.com/jobs/1', [{ name: 'Ladders', kind: 'aggregator' }], ['LinkedIn', 'Ladders (aggregator)', 'Turing']],
  ] as const)('the site chip is dropped only when its name is the first poster\'s: %s', async (_l, url, postedBy, chips) => {
    await open(detail(61, { url, company: 'Turing', via: postedBy.map((p) => p.name), ...posted([...postedBy]), companyResearch: company({ client: { name: 'Turing', how: 'search', sure: 'high' }, research: research({ name: 'Turing' }) }) }));
    expect(within(section()).getAllByTestId('chip').map((c) => c.textContent)).toEqual(chips);
  });

  it('a screen reader hears "to" between chips (the arrows are hidden); a long unbreakable name may wrap inside its chip', async () => {
    const long = 'A'.repeat(90);
    await open(detail(62, { url: 'https://www.linkedin.com/jobs/1', company: long, via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: { name: long, how: 'search', sure: 'high' }, research: research({ name: long }) }) }));
    const row = within(section()).getByTestId('chain').firstElementChild!.cloneNode(true) as HTMLElement;
    row.querySelectorAll('[aria-hidden]').forEach((n) => n.remove());
    expect(row.textContent).toBe(`LinkedIn to Ladders (aggregator) to ${long}`);
    expect([...row.querySelectorAll('.sr-only')].map((n) => n.textContent)).toEqual([' to ', ' to ']);
    const chip = within(section()).getAllByTestId('chip').at(-1)!;
    expect(chip.className).toMatch(/\bbreak-words\b/);
    expect(chip.className).toMatch(/\bmin-w-0\b/);
    expect(chip.parentElement!.className).toMatch(/\bmax-w-full\b/);
  });

  it('Refresh is disabled while any research run is live (a plain one too), and reads Refresh unless a refresh runs', async () => {
    const r = await open(detail(63, { company: 'Datadog', progress: researching('Datadog'), companyResearch: company({ research: research() }) }));
    expect((within(section()).getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true);
    r.unmount();
    await open(detail(64, { company: 'Datadog', progress: { step: 4, label: 'Scoring fit' }, companyResearch: company({ research: research() }) }));
    expect((within(section()).getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('the name box is a form: Save submits it, Escape cancels and focus returns to the button that opened it', async () => {
    await open(detail(65, { companyResearch: company() }));
    const s = within(section());
    const opener = () => s.getByRole('button', { name: 'Not the client? Set it' });
    fireEvent.click(opener());
    let box = s.getByRole('textbox', { name: 'Client company name' }) as HTMLInputElement;
    expect(box.form).not.toBeNull();
    expect((s.getByRole('button', { name: 'Save' }) as HTMLButtonElement).type).toBe('submit');
    expect((s.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).type).toBe('button');
    fireEvent.change(box, { target: { value: 'Turing' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(s.queryByRole('textbox', { name: 'Client company name' })).toBeNull();
    expect(document.activeElement).toBe(opener());
    await settle();
    expect(posts()).toEqual([]);
    fireEvent.click(opener());
    box = s.getByRole('textbox', { name: 'Client company name' }) as HTMLInputElement;
    fireEvent.submit(box.form!); // what Enter in the box does
    await settle();
    expect(posts()).toEqual([]); // empty: nothing sent
    fireEvent.change(box, { target: { value: 'Turing' } });
    fireEvent.submit(box.form!);
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: 'Turing' }]));
    await waitFor(() => expect(s.queryByRole('textbox', { name: 'Client company name' })).toBeNull());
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
    const s = within(section());
    fireEvent.click(s.getByRole('button', { name: 'Not the client? Set it' }));
    fireEvent.keyDown(s.getByRole('textbox', { name: 'Client company name' }), { key: 'Escape' });
    expect(s.queryByRole('textbox', { name: 'Client company name' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(s.getByRole('button', { name: 'Not the client? Set it' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the summary carries its full text as a title (it may be cut); the section title never shrinks', async () => {
    const long = `${'Very Long Company Name '.repeat(5)}Inc`;
    await open(detail(66, { company: long, companyResearch: company({ client: { name: long, how: 'post' }, research: research({ name: long }) }) }));
    const title = within(section()).getByTestId('section-title');
    expect(title.className).toMatch(/\bshrink-0\b/);
    const summary = title.nextElementSibling as HTMLElement;
    expect(summary.className).toMatch(/\btruncate\b/);
    expect(summary.getAttribute('title')).toBe(`${long} · researched Nov 19`);
    expect(summary.textContent).toBe(`${long} · researched Nov 19`);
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
      'https://www.ziprecruiter.com/x', 'https://www.theladders.com/x', 'https://jobs.eu.theladders.com/x'].map(siteName))
      .toEqual(['LinkedIn', 'Indeed', 'Glassdoor', 'Dice', 'Wellfound', 'ZipRecruiter', 'Ladders', 'Ladders']);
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

  it('a failed first research on a post that came via a poster offers "I know the client", which researches the typed name', async () => {
    await open(failed({ via: ['Ladders'] }));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I know the client' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Client company name' }), { target: { value: 'Turing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research', client: 'Turing' }]));
  });

  it('an old parse (no chain known) offers it too', async () => {
    const d = failed({});
    await open({ ...d, parse: { ...d.parse!, postedBy: undefined } });
    expect(screen.getByRole('button', { name: 'I know the client' })).toBeTruthy();
  });

  it('a direct post, or a failure of another step, does not', async () => {
    const r = await open(failed({}));
    expect(screen.queryByRole('button', { name: 'I know the client' })).toBeNull();
    r.unmount();
    await open(failed({ via: ['Ladders'], error: { run: 'score', kind: 'ai_timeout', message: 'Timed out.' } }));
    expect(screen.queryByRole('button', { name: 'I know the client' })).toBeNull();
  });

  it('one "I know the client" only: when the section shows not enough info, the failure view adds none', async () => {
    await open(failed({ status: 'applied', score: 7, via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: null, searchedAt: at(11, 25), research: null }) }));
    expect(screen.getAllByRole('button', { name: 'I know the client' })).toHaveLength(1);
    expect(within(section()).getByRole('button', { name: 'I know the client' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('a new job (no sections shown) whose earlier search found no client still offers it with the failure', async () => {
    await open(failed({ via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({ client: null, searchedAt: at(11, 25), research: null }) }));
    expect(screen.queryByText('Company', { selector: '[data-testid="section-title"]' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'I know the client' })).toHaveLength(1);
  });

  it('past the Inbox, the inline failure offers it as well', async () => {
    await open(failed({ status: 'applied', score: 7, via: ['Ladders'], ...posted([{ name: 'Ladders', kind: 'aggregator' }]), companyResearch: company({}) }));
    expect(screen.getByRole('button', { name: 'I know the client' })).toBeTruthy();
  });
});

describe('action bar research button', () => {
  it('"Re-run research" sends intent refresh and is disabled while a run is live; "Research now" stays plain', async () => {
    const r = await open(detail(50, { progress: { step: 4, label: 'Scoring fit' } }));
    expect((screen.getByRole('button', { name: 'Re-run research' }) as HTMLButtonElement).disabled).toBe(true);
    r.unmount();
    await open(detail(51, { companyResearch: null, researchSkipped: { reason: 'Sales role.' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Research now' }));
    await waitFor(() => expect(posts()).toEqual([{ kind: 'research' }]));
  });
});
