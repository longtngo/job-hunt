import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from '@/lib/messages';
import { spoken } from '../../test/toasts';
import { http, HttpResponse } from 'msw';
import { copy, type AdapterEntry, type SearchesData, type SearchHitView, type SearchRunView, type SearchView } from '@jh/shared';
import { MessageBar as Toaster } from '@/features/shell/MessageBar';
import { server } from '../../test/setup';
import { COMPACT } from '@/lib/use-compact';
import { job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { Tabs } from '@/components/ui/tabs';
import { TopBar } from '@/features/shell/TopBar';
import { SearchesPage } from './SearchesPage';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const search = (id: number, o: Partial<SearchView> = {}): SearchView => ({
  id, name: `Search ${id}`, queries: 'a\nb\nc', sites: 'x.io', everyHours: 24, cap: 15, nextRunAt: '2099-11-29T07:00:00.000Z', running: false,
  last: { at: '2026-11-28T07:02:41.000Z', state: 'done', added: 1 }, adapters: [], ...o,
});
const hit = (id: number, o: Partial<SearchHitView> = {}): SearchHitView => ({
  id, url: `https://boards.greenhouse.io/co${id}/jobs/${id}?x=1`, title: `Title ${id}`, company: `Co${id}`, verdict: 'added', reason: null, text: 'Added', jobId: 100 + id, canAdd: false, canPass: false, ...o,
});
/** Two links over the cap, each with its Pass: for a Pass twice in a row, and for the focus that lands on a neighbour. */
const TWO_OVER = [
  hit(4, { verdict: 'over_cap', text: 'Over the cap', jobId: null, canAdd: true, canPass: true }),
  hit(5, { verdict: 'over_cap', text: 'Over the cap', jobId: null, canAdd: true, canPass: true }),
];
/** The rows the hits endpoint answers per run id. `run()` fills it from its `hits` argument and derives the run's counts from the same rows, so a chip count and the rows it counts can never disagree. */
let hitRows: Record<number, SearchHitView[]>;
// `counts` is omitted, not merely overridden: a caller that passes it gets a compile error instead of a value silently dropped.
const run = (id: number, o: Omit<Partial<SearchRunView>, 'counts'> & { hits?: SearchHitView[] } = {}): SearchRunView => {
  const { hits, ...rest } = o;
  if (hits !== undefined) hitRows[id] = hits;
  const n = (v: SearchHitView['verdict']) => hits?.filter((h) => h.verdict === v).length ?? 0;
  return {
    id, trigger: 'schedule', state: 'done', phase: null, error: null, note: null, costUsd: 0.94, found: 0, added: 0,
    startedAt: '2026-11-28T07:00:00.000Z', finishedAt: '2026-11-28T07:02:41.000Z',
    adapters: [], aiSkipped: false, ...rest,
    counts: { added: n('added'), dropped: n('dropped'), overCap: n('over_cap') }, // spread LAST: derived from `hits`, so no caller can override it and break the invariant above
  };
};
const MIXED = [
  hit(1),
  hit(2, { verdict: 'dropped', reason: 'gone', text: 'Post is gone (HTTP 404)', jobId: null, canAdd: true }),
  hit(3, { verdict: 'dropped', reason: 'in_app', text: 'Already in the app: Co3 - Title 3', jobId: null, canAdd: false }),
  hit(4, { verdict: 'over_cap', text: 'Over the cap', jobId: null, canAdd: true, canPass: true }),
  hit(5, { verdict: 'dropped', reason: 'gone', text: 'Post is gone', jobId: null, canAdd: true }),
];

let data: SearchesData;
let runs: Record<number, SearchRunView[]>;
let runStatus: number;
const calls: { method: string; path: string; body: unknown }[] = [];
const record = async (request: Request) => {
  const text = await request.text();
  calls.push({ method: request.method, path: new URL(request.url).pathname, body: text ? JSON.parse(text) : null });
};
beforeEach(() => {
  calls.length = 0;
  runStatus = 202;
  data = { searches: [] };
  runs = {};
  hitRows = {};
  server.use(
    http.get('*/api/searches', () => HttpResponse.json(data)),
    http.get('*/api/searches/:id/runs', ({ params }) => HttpResponse.json({ runs: runs[Number(params.id)] ?? [], olderCount: 0 })),
    http.get('*/api/searches/:id/runs/:runId/hits', ({ params }) => HttpResponse.json(hitRows[Number(params.runId)] ?? [])),
    http.post('*/api/searches', async ({ request }) => {
      await record(request);
      const b = calls.at(-1)!.body as SearchView;
      const made = search(9, { ...b, last: null, nextRunAt: null });
      data = { ...data, searches: [...data.searches, made] };
      return HttpResponse.json(made);
    }),
    http.put('*/api/searches/:id', async ({ request, params }) => {
      await record(request);
      data = { ...data, searches: data.searches.map((s) => (s.id === Number(params.id) ? { ...s, ...(calls.at(-1)!.body as object) } : s)) };
      return HttpResponse.json(data.searches.find((s) => s.id === Number(params.id)));
    }),
    http.delete('*/api/searches/:id', async ({ request, params }) => {
      await record(request);
      data = { ...data, searches: data.searches.filter((s) => s.id !== Number(params.id)) };
      return new HttpResponse(null, { status: 204 });
    }),
    http.post('*/api/searches/:id/run', async ({ request }) => {
      await record(request);
      return runStatus === 202 ? HttpResponse.json({ runId: 1 }, { status: 202 }) : HttpResponse.json({ message: 'A search is already running.' }, { status: runStatus });
    }),
    http.post('*/api/searches/hits/:id/add', async ({ request }) => { await record(request); return HttpResponse.json({ jobId: 77 }); }),
    // Both answer nothing and leave the rows as they are; a test of what a Pass does to the screen overrides them.
    http.post('*/api/searches/hits/:id/pass', async ({ request }) => { await record(request); return new HttpResponse(null, { status: 204 }); }),
    http.delete('*/api/searches/hits/:id/pass', async ({ request }) => { await record(request); return new HttpResponse(null, { status: 204 }); }),
    http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], rejected: [], noProfile: false, line: 5 })),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: { workMode: 'remote-only', titles: '', locations: [] } })),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { login: { state: 'none', at: null, readOkAt: null } } })),
  );
});

const show = (onOpen = vi.fn()) => { renderWithClient(<SearchesPage onOpen={onOpen} />); return onOpen; };
/** The saved search shown selected. */
const current = () => within(screen.getByRole('list', { name: 'Saved searches' })).queryByRole('button', { current: true });
const shownIs = (name: string) => waitFor(() => expect(current()?.textContent?.startsWith(name)).toBe(true));
const groupButtons = () => within(screen.getByRole('heading', { name: 'Skipped' }).parentElement as HTMLElement).getAllByRole('button', { name: /\d$/ }).filter((b) => b.hasAttribute('aria-expanded'));
const groups = () => groupButtons().map((b) => b.textContent);
const unfold = () => groupButtons().forEach((b) => fireEvent.click(b));
const runNow = () => screen.getByRole('button', { name: /^(Run now|Searching\.\.\.)$/ }) as HTMLButtonElement;
const row = (text: string) => screen.getAllByRole('listitem').find((li) => li.textContent?.includes(text)) as HTMLElement;

describe('SearchesPage', () => {
  it('empty: says what a search is and offers New search, which opens the form with the cost line', async () => {
    show();
    expect(await screen.findByRole('heading', { name: 'No searches yet' })).toBeTruthy();
    expect(screen.getByText('A search looks on job sites for you, as often as you choose. New jobs are read, scored and put in your Inbox.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New search' }));
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByText('Each run: about $0.70 to search, plus about $0.80 for each job it adds. Searches run only while the app is open. A run missed while it is closed runs once at start.')).toBeTruthy();
    // a new search has nothing to delete
    expect(screen.queryByRole('button', { name: 'Delete search...' })).toBeNull();
  });

  it('puts the Sites hint directly under the Sites box', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    const hint = screen.getByLabelText('Sites, one on each line').nextElementSibling as HTMLElement;
    expect(hint.textContent).toBe('Leave empty to search the whole web.');
    expect(hint.nextElementSibling?.textContent).toContain('All sites, by group');
  });

  it('creates a search with the typed fields and selects it', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    expect((screen.getByLabelText('Most new jobs in one run') as HTMLInputElement).value).toBe('15');
    expect([...(screen.getByLabelText('How often') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Off', 'Every 12 hours', 'Once a day', 'Every 3 days', 'Once a week']);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Remote $TS | [x]* ' } });
    fireEvent.change(screen.getByLabelText('What to search for, one on each line'), { target: { value: 'senior ts\nstaff node' } });
    fireEvent.change(screen.getByLabelText('Sites, one on each line'), { target: { value: 'lever.co' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: '72' } });
    fireEvent.change(screen.getByLabelText('Most new jobs in one run'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches', body: { name: 'Remote $TS | [x]*', queries: 'senior ts\nstaff node', sites: 'lever.co', everyHours: 72, cap: 12 } }]));
    await shownIs('Remote $TS | [x]*');
    expect(screen.getByText('2 phrases · 1 site · Every 3 days · up to 12 per run')).toBeTruthy();
    // and the one just made is the one Edit opens and saves
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Remote $TS | [x]*');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await shownIs('Renamed');
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: '/api/searches/9', body: { name: 'Renamed', sites: 'lever.co', cap: 12 } });
  });

  it('Off sends everyHours null', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await waitFor(() => expect(calls[0]?.body).toMatchObject({ everyHours: null, queries: '', sites: '', cap: 15 }));
  });

  it.each([['0'], ['26'], ['2.5'], ['']])('refuses a cap of %j with "Pick 1 to 25." and sends nothing', async (cap) => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.change(screen.getByLabelText('Most new jobs in one run'), { target: { value: cap } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    expect(await screen.findByText('Pick 1 to 25.')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('refuses a blank name and sends nothing', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    expect(await screen.findByText('Give the search a name.')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('Cancel on a new search goes back to the list', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await shownIs('Search 1');
  });

  it('a server refusal shows inline and keeps the form', async () => {
    server.use(http.post('*/api/searches', () => HttpResponse.json({ message: 'name: too long' }, { status: 400 })));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    expect(await screen.findByText('name: too long')).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('n');
  });

  it('lists each search with schedule, last result and what is wrong', async () => {
    data = { searches: [search(1, { nextRunAt: new Date(Date.now() - 60_000).toISOString() }), search(2, { everyHours: null, last: { at: '2026-11-28T07:00:00.000Z', state: 'failed', added: 0 } }), search(3, { last: null })] };
    show();
    const items = within(await screen.findByRole('list', { name: 'Saved searches' })).getAllByRole('listitem');
    expect(within(items[0]).getByText('Once a day, due now')).toBeTruthy();
    expect(within(items[0]).getByText(/^Last run .*: 1 added$/)).toBeTruthy();
    expect(within(items[1]).getByText('Off')).toBeTruthy();
    expect(within(items[1]).getByText(/^Last run failed, Nov 28/)).toBeTruthy();
    expect(within(items[2]).getByText(/^Once a day, next Nov 29/)).toBeTruthy();
    expect(within(items[2]).getByText('Never run')).toBeTruthy();
    fireEvent.click(within(items[1]).getByRole('button'));
    await shownIs('Search 2');
  });

  // useSearchRuns keeps the previous window's data across a key change (placeholderData: keepPreviousData), so another
  // search's runs would stay under the new one; they are kept only because <Selected key={sel.id}> remounts.
  // ponytail: mid-load is proved by the handler's 300 ms delay, not an in-flight signal; upgrade path: hold the reply on a promise the test releases.
  it('switching search shows no run of the search it left, even while the new search\'s runs load', async () => {
    data = { searches: [search(1), search(2)] };
    // Search 1's run carries the catch-up badge: it renders from the runs list itself, so proving it gone needs no second fetch to land.
    runs = { 1: [run(1, { trigger: 'catch_up', found: 1, added: 1, hits: [hit(1)] })], 2: [run(2, { found: 1, added: 1, hits: [hit(2)] })] };
    server.use(http.get('*/api/searches/:id/runs', async ({ params }) => {
      if (Number(params.id) === 2) await new Promise((r) => setTimeout(r, 300)); // search 2's window is still in flight
      const list = runs[Number(params.id)] ?? [];
      return HttpResponse.json({ runs: list, olderCount: Number(params.id) === 1 ? 3 : 0 });
    }));
    show();
    expect(await screen.findByRole('button', { name: /Co1 Title 1/ })).toBeTruthy(); // the fixture shows search 1's run
    expect(screen.getAllByText('Missed while the app was closed, ran at start').length).toBeGreaterThan(0); // and its badge, so the checks below cannot pass on an absent marker
    expect(await screen.findByRole('button', { name: 'Load more (3 older runs)' })).toBeTruthy();
    const items = within(await screen.findByRole('list', { name: 'Saved searches' })).getAllByRole('listitem');
    fireEvent.click(within(items[1]).getByRole('button'));
    // Mid-load: search 2's heading is up and its own run is not yet, so what follows is read during the load, not after it.
    await shownIs('Search 2');
    expect(screen.queryByRole('button', { name: /Co2 Title 2/ })).toBeNull();
    expect(screen.queryByText('Missed while the app was closed, ran at start')).toBeNull(); // search 1's own run is gone, mid-load
    expect(screen.queryByRole('button', { name: /^Load more/ })).toBeNull();
    expect(document.querySelectorAll('[data-run]')).toHaveLength(0);
    await screen.findByRole('button', { name: /Co2 Title 2/ });
  });

  it('a run shows what it added, what it skipped grouped by reason with Add anyway and Open, and its numbers', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    const onOpen = show();
    const added = await screen.findByRole('button', { name: /Co1 Title 1/ });
    expect(screen.getByText('5 links found, 2 min 41 s, $0.94 to search')).toBeTruthy();
    expect(screen.getByText('Research and scoring: about $0.80 per added job.')).toBeTruthy();
    expect(screen.getByRole('button', { name: '4 links skipped' })).toBeTruthy();
    fireEvent.click(added);
    expect(onOpen).toHaveBeenCalledWith(101);
    expect(groups()).toEqual(['Post is gone2', 'Already in the app1', 'Over the cap1']);
    // Folded until asked for.
    expect(screen.queryByText('Post is gone (HTTP 404)')).toBeNull();
    unfold();
    expect(within(row('Co2 Title 2')).getByText('boards.greenhouse.io/co2/jobs/2')).toBeTruthy();
    expect(within(row('Co2 Title 2')).getByRole('link').getAttribute('href')).toBe('https://boards.greenhouse.io/co2/jobs/2?x=1');
    expect(within(row('Co2 Title 2')).getByText('Post is gone (HTTP 404)')).toBeTruthy();
    expect(within(row('Co3 Title 3')).getByText('Already in the app: Co3 - Title 3')).toBeTruthy();
    expect(within(row('Co3 Title 3')).queryByRole('button')).toBeNull();
    const add = within(row('Co4 Title 4')).getByRole('button', { name: 'Add anyway: Co4' });
    expect(add.getAttribute('title')).toBe('Add anyway');
    expect(add.textContent).toBe('');
    fireEvent.click(add);
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches/hits/4/add', body: null }]));
  });

  it('an in_app row with a job opens it by its name; the row keeps no Open button', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, hits: [hit(3, { verdict: 'dropped', reason: 'in_app', text: 'Already in the app: Co3 - Title 3', canAdd: false })] })] };
    const onOpen = show();
    await screen.findByRole('heading', { name: 'Skipped' });
    unfold();
    const r = within(row('Co3 Title 3'));
    fireEvent.click(r.getByRole('button', { name: 'Co3 - Title 3' }));
    expect(onOpen).toHaveBeenCalledWith(103);
    expect(r.queryByRole('button', { name: /^Open/ })).toBeNull();
    expect(row('Co3 Title 3').textContent).toContain('Already in the app: Co3 - Title 3');
  });

  it('a host-check drop has its own chip; a plain not-a-post keeps the generic one', async () => {
    data = { searches: [search(1)] };
    const np = (id: number, text: string) => hit(id, { verdict: 'dropped', reason: 'not_a_post', text, jobId: null });
    runs = { 1: [run(1, { found: 3, hits: [np(1, 'Its address could not be checked in time'), np(2, 'Private address'), np(3, 'Not a single job post')] })] };
    show();
    await screen.findByRole('heading', { name: 'Skipped' });
    expect(groups()).toEqual(['Its address could not be checked in time1', 'Private address1', 'Not a single job post1']);
  });

  it('a hit with no company reads as its title alone', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1, { company: null })] })] };
    show();
    expect((await screen.findByRole('button', { name: /Title 1/ })).textContent).not.toContain('Co1');
  });

  it('a run with no cost leaves the cost out', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, costUsd: null, finishedAt: '2026-11-28T07:00:09.000Z', hits: [hit(1)] })] };
    show();
    expect(await screen.findByText('1 link found, 9 s')).toBeTruthy();
  });

  it('a failed search list shows the error and Retry loads it again', async () => {
    server.use(http.get('*/api/searches', () => HttpResponse.json({ message: 'boom' }, { status: 500 }), { once: true }));
    data = { searches: [search(1)] };
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your searches. Retry');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await shownIs('Search 1');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a malformed search list shows the same error, not a blank page', async () => {
    server.use(http.get('*/api/searches', () => HttpResponse.json({})));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your searches. Retry');
  });

  it('a job this run added spins while its skills are matched', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(hit(1).jobId!, { score: null, matching: true })], rejected: [], noProfile: false, line: 5 })));
    show();
    expect(await screen.findByLabelText('Working')).toBeTruthy();
  });

  it('a job this run added that was folded into one you have says it is in Filtered, and once cleared what it is', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 2, added: 2, hits: [hit(1), hit(2)] })] };
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], rejected: [], noProfile: false, line: 5, folded: [{ jobId: hit(1).jobId, waiting: true }, { jobId: hit(2).jobId, waiting: false }] })));
    show();
    expect(await screen.findByRole('button', { name: /Co1 Title 1.*Now: Filtered/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Co2 Title 2.*Now: another post of a job you have/ })).toBeTruthy();
  });

  it('a failed run list shows the error and Retry loads it again; the search itself still shows', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    server.use(http.get('*/api/searches/:id/runs', () => HttpResponse.json({ message: 'boom' }, { status: 500 }), { once: true }));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the runs. Retry');
    expect(current()?.textContent?.startsWith('Search 1')).toBe(true);
    expect(screen.queryByText('No runs yet. Run now, or wait for the schedule.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: /Co1 Title 1/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a malformed run list shows the same error, not a crash', async () => {
    data = { searches: [search(1)] };
    server.use(http.get('*/api/searches/:id/runs', () => HttpResponse.json({})));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the runs. Retry');
  });

  it('a run whose links fail to load says so and offers Retry; the numbers the run list carries stay', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    server.use(http.get('*/api/searches/:id/runs/:runId/hits', () => HttpResponse.json({ message: 'boom' }, { status: 500 }), { once: true }));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the links. Retry');
    expect(screen.getByRole('button', { name: '4 links skipped' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Skipped' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: /Co1 Title 1/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a hits poll that fails once the rows are shown keeps them: the error is for a run with nothing to show', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    let failures = 0;
    server.use(
      http.get('*/api/searches/:id/runs/:runId/hits', () => HttpResponse.json(MIXED), { once: true }),
      http.get('*/api/searches/:id/runs/:runId/hits', () => { failures++; return HttpResponse.json({ message: 'boom' }, { status: 500 }); }),
    );
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    // Add anyway invalidates the searches prefix, so the rows refetch - and that refetch is the one that fails
    fireEvent.click(screen.getByRole('button', { name: 'Add anyway: Co4' }));
    await waitFor(() => expect(failures).toBeGreaterThan(0)); // gate on the failed poll itself, not a sleep
    expect(screen.getByRole('button', { name: /Co1 Title 1/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('each run in the list says what it added and found; the newest shows, another on press', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(3, { found: 2, added: 2, hits: [hit(1), hit(2)] }), run(2, { found: 1, added: 0 }), run(1, { found: 1, added: 1, hits: [hit(3)] })] };
    show();
    const rows = await within(await screen.findByRole('list', { name: 'Runs' })).findAllByRole('button');
    await waitFor(() => expect(rows.map((r) => r.textContent?.replace(/^.*(AM|PM)/, ''))).toEqual(['2 new jobs, 2 links found', 'Nothing new, 1 link found', '1 new job, 1 link found']));
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual(['true', null, null]);
    await screen.findByRole('button', { name: /Co2 Title 2/ });
    fireEvent.click(rows[2]);
    await screen.findByRole('button', { name: /Co3 Title 3/ });
    expect(screen.queryByRole('button', { name: /Co2 Title 2/ })).toBeNull();
  });

  it('long: the first 12 rows, then Show N more shows the rest', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(2, { found: 15, added: 15, hits: Array.from({ length: 15 }, (_, i) => hit(i + 1)) })] };
    show();
    await screen.findByRole('button', { name: /Co12 Title 12/ });
    expect(screen.queryByRole('button', { name: /Co13 Title 13/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(screen.getByRole('button', { name: /Co15 Title 15/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
  });

  it('zero added: says Nothing new this time', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 0, hits: [MIXED[1]] })] };
    show();
    expect(await screen.findByText('Nothing new this time.')).toBeTruthy();
  });

  it('a run that added jobs does not say Nothing new', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    expect(screen.queryByText('Nothing new this time.')).toBeNull();
  });

  it('missed: a catch-up run has the badge, a scheduled one does not', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(2, { trigger: 'catch_up' }), run(1, { trigger: 'schedule' })] };
    show();
    await screen.findByRole('list', { name: 'Runs' });
    // once in the list, once over the run shown (the newest)
    expect(await screen.findAllByText('Missed while the app was closed, ran at start')).toHaveLength(2);
  });

  it('shows the run note', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { note: 'Pay filter off: your minimum pay was not read.' })] };
    show();
    expect(await screen.findByText('Pay filter off: your minimum pay was not read.')).toBeTruthy();
  });

  it('running: Run now is disabled with the reason, the current step is marked', async () => {
    data = { searches: [search(1, { running: true, last: { at: '2026-11-28T07:00:00.000Z', state: 'running', added: 0 } })] };
    runs = { 1: [run(1, { state: 'running', phase: 'filtering', finishedAt: null, costUsd: null })] };
    show();
    await screen.findByText('Filtering links');
    expect(runNow().getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('A run is going. One at a time.')).toBeTruthy();
    expect(screen.getByText('Filtering links').closest('li')!.getAttribute('aria-current')).toBe('step');
    expect(screen.getByText('Searching the web').closest('li')!.getAttribute('aria-current')).toBeNull();
    expect(screen.getByText('Filtering is cheap: no reading or scoring yet.')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Saved searches' })).getByText('Searching now')).toBeTruthy();
  });

  it('running while searching: Searching the web is the current step, no filtering note', async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null })] };
    show();
    await screen.findByText('Searching the web');
    expect(screen.getByText('Searching the web').closest('li')!.getAttribute('aria-current')).toBe('step');
    expect(screen.queryByText('Filtering is cheap: no reading or scoring yet.')).toBeNull();
  });

  it('another search running also disables Run now', async () => {
    data = { searches: [search(1), search(2, { running: true })] };
    show();
    await shownIs('Search 1');
    await waitFor(() => expect(runNow().getAttribute('aria-disabled')).toBe('true'));
    expect(screen.getByText('A run is going. One at a time.')).toBeTruthy();
    fireEvent.click(runNow());
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual([]);
  });

  it('paused: Run now is disabled with the paused message', async () => {
    data = { searches: [search(1)], aiPaused: { kind: 'ai_quota', message: 'resets 2:00 PM' } };
    show();
    expect(await screen.findByText('Waiting: Claude is paused (Claude usage limit reached. Resume when it resets. resets 2:00 PM).')).toBeTruthy();
    expect(runNow().getAttribute('aria-disabled')).toBe('true');
  });

  it('idle: Run now runs the search and shows no reason', async () => {
    data = { searches: [search(1)] };
    show();
    await shownIs('Search 1');
    expect(runNow().getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByText('A run is going. One at a time.')).toBeNull();
    fireEvent.click(runNow());
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches/1/run', body: null }]));
  });

  it('Run now keeps focus once the run it started shows as going, and a press then sends nothing', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [] };
    show();
    await screen.findByText('No runs yet. Run now, or wait for the schedule.');
    runNow().focus();
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null })] };
    fireEvent.click(runNow());
    await screen.findByText('A run is going. One at a time.');
    await screen.findByText('Searching the web');
    expect(document.activeElement).toBe(runNow());
    expect(runNow().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(runNow());
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toHaveLength(1);
  });

  it('a refused Run now shows the server message', async () => {
    runStatus = 409;
    data = { searches: [search(1)] };
    show();
    await shownIs('Search 1');
    fireEvent.click(runNow());
    expect(await screen.findByText('A search is already running.')).toBeTruthy();
  });

  it('failed: shows the error and Try again runs it now', async () => {
    data = { searches: [search(1, { last: { at: '2026-11-28T07:03:00.000Z', state: 'failed', added: 0 } })] };
    runs = { 1: [run(1, { state: 'failed', error: 'The web search did not answer in 3 minutes.' })] };
    show();
    expect(await screen.findByText('The web search did not answer in 3 minutes.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches/1/run', body: null }]));
  });

  describe('while a request runs the button keeps focus (aria-disabled, not disabled) and a second press sends nothing', () => {
    const hang = (method: 'post' | 'delete', path: string) => server.use(http[method](path, async ({ request }) => { await record(request); return new Promise<Response>(() => undefined); }));
    const pressTwice = async (btn: HTMLElement) => {
      btn.focus();
      fireEvent.click(btn);
      await waitFor(() => expect(btn.getAttribute('aria-disabled')).toBe('true'));
      expect(document.activeElement).toBe(btn);
      fireEvent.click(btn);
      await new Promise((r) => setTimeout(r, 100)); // the handler records asynchronously
      expect(calls).toHaveLength(1);
    };

    it('Run now', async () => {
      hang('post', '*/api/searches/:id/run');
      data = { searches: [search(1)] };
      show();
      await shownIs('Search 1');
      await pressTwice(runNow());
    });

    it('Try again', async () => {
      hang('post', '*/api/searches/:id/run');
      data = { searches: [search(1)] };
      runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
      show();
      await screen.findByText('boom');
      await pressTwice(screen.getByRole('button', { name: 'Try again' }));
    });

    it('Delete', async () => {
      hang('delete', '*/api/searches/:id');
      data = { searches: [search(1)] };
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
      await pressTwice(screen.getByRole('button', { name: 'Delete' }));
    });

    it('Add anyway', async () => {
      hang('post', '*/api/searches/hits/:id/add');
      data = { searches: [search(1)] };
      runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
      show();
      await screen.findByRole('button', { name: /Co1 Title 1/ });
      unfold();
      await pressTwice(screen.getByRole('button', { name: 'Add anyway: Co4' }));
    });

    it('Save', async () => {
      hang('post', '*/api/searches');
      server.use(
        http.get('*/api/profile', () => HttpResponse.json({ preferences: { workMode: 'any', titles: 'Designer', locations: [] } })),
        http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { login: { state: 'ok', at: null, readOkAt: null } } })),
      );
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
      // The suggestions under the form load the profile and integrations: let both settle before the test acts, or they settle outside act().
      await screen.findAllByText('Your searches are empty, so these follow your profile: any work mode.');
      await screen.findAllByText('Reads through your signed-in LinkedIn');
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'S' } });
      await pressTwice(screen.getByRole('button', { name: 'Save search' }));
    });
  });

  it('failed while another run is going: Try again is disabled', async () => {
    data = { searches: [search(1), search(2, { running: true })] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    show();
    await screen.findByText('boom');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' }).getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toEqual([]);
  });

  it('polls a running run every 2 s until it is done', async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null })] };
    show();
    await screen.findByText('Searching the web');
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    await screen.findByRole('button', { name: /Co1 Title 1/ }, { timeout: 3500 });
    await waitFor(() => expect(runNow().getAttribute('aria-disabled')).toBeNull(), { timeout: 3500 });
  });

  it('Edit opens the form filled in; Save PUTs it', async () => {
    data = { searches: [search(1, { queries: '', sites: '' })] };
    show();
    expect(await screen.findByText('Built from your profile · whole web · Once a day · up to 15 per run')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Search 1');
    expect((screen.getByLabelText('How often') as HTMLSelectElement).value).toBe('24');
    fireEvent.change(screen.getByLabelText('Most new jobs in one run'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', path: '/api/searches/1', body: { name: 'Search 1', queries: '', sites: '', everyHours: 24, cap: 25 } }]));
    expect(await screen.findByText('Built from your profile · whole web · Once a day · up to 25 per run')).toBeTruthy();
  });

  it('the delete confirm describes Keep it with its question, so the question is read with the focused button', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    const keep = screen.getByRole('button', { name: 'Keep it' });
    const id = keep.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toBe('Delete this search? Its run history goes too. Jobs it added stay.');
  });

  it('a double tap on Delete search does not delete: the finger waits 800 ms', async () => {
    data = { searches: [search(1)] };
    renderWithClient(<Tabs value="searches"><SearchesPage onOpen={() => undefined} /></Tabs>);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }), { detail: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }), { detail: 2 });
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 801);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }), { detail: 1 });
    now.mockRestore();
    await waitFor(() => expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1));
  });

  it('Delete search asks first, then deletes and leaves the empty state', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    expect(calls).toEqual([]);
    expect(screen.getByText('Delete this search? Its run history goes too. Jobs it added stay.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', path: '/api/searches/1', body: null }]));
    expect(await screen.findByText(/^No searches yet/)).toBeTruthy();
  });

  it('Delete search never refetches the deleted search\'s runs (the API answers 404 for them)', async () => {
    data = { searches: [search(1), search(2)] };
    const gets: string[] = [];
    server.use(http.get('*/api/searches/:id/runs', ({ request, params }) => {
      gets.push(new URL(request.url).pathname);
      return data.searches.some((x) => x.id === Number(params.id)) ? HttpResponse.json({ runs: runs[Number(params.id)] ?? [], olderCount: 0 }) : HttpResponse.json({ message: 'Search 1 not found' }, { status: 404 });
    }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(gets).toEqual(['/api/searches/1/runs']));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(gets).toContain('/api/searches/2/runs')); // the next search shows
    expect(gets.filter((g) => g === '/api/searches/1/runs')).toHaveLength(1);
  });

  it('a refused delete shows the server message', async () => {
    server.use(http.delete('*/api/searches/:id', () => HttpResponse.json({ message: 'This search is running. Wait for it to finish.' }, { status: 409 })));
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('This search is running. Wait for it to finish.')).toBeTruthy();
  });

  it('the run list follows the search list: a run the schedule started shows within 2 s', async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    runs = { 1: [run(2, { state: 'running', phase: 'searching', finishedAt: null }), ...runs[1]] };
    await waitFor(() => expect(screen.getByText('Searching the web')).toBeTruthy(), { timeout: 3500 });
  });

  it('a new run takes the place of the newest shown, but not of one being read', { timeout: 15_000 }, async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    runs = { 1: [run(2, { found: 1, added: 1, hits: [hit(2)] }), ...runs[1]] };
    fireEvent.keyDown(await screen.findByRole('button', { name: /Co2 Title 2/ }, { timeout: 3500 }), { key: 'Shift' });
    runs = { 1: [run(3, { found: 1, added: 1, hits: [hit(3)] }), ...runs[1]] };
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Runs' })).getAllByRole('button')).toHaveLength(3), { timeout: 3500 });
    expect(screen.getByRole('button', { name: /Co2 Title 2/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Co3 Title 3/ })).toBeNull();
  });

  it('the run list polls its own running run even before the search list says so', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null })] };
    show();
    await screen.findByText('Searching the web');
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    await screen.findByRole('button', { name: /Co1 Title 1/ }, { timeout: 3500 });
  });

  it('an idle run list does not poll', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(2)] })] };
    await new Promise((r) => setTimeout(r, 2500));
    expect(screen.queryByRole('button', { name: /Co2 Title 2/ })).toBeNull();
  });
});

describe('SearchesPage focus', () => {
  const active = () => document.activeElement as HTMLElement;
  it('New search puts focus in Name; Cancel returns it to New search', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    expect(active()).toBe(screen.getByLabelText('Name'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(active()).toBe(screen.getByRole('button', { name: 'New search' })));
  });

  it('a refused Save focuses the first bad field', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.change(screen.getByLabelText('Most new jobs in one run'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    expect(active()).toBe(screen.getByLabelText('Most new jobs in one run'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    expect(active()).toBe(screen.getByLabelText('Name'));
  });

  it('a saved new search, and the search shown after a delete, take focus on their row', async () => {
    data = { searches: [search(1), search(2)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Fresh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await shownIs('Fresh');
    await waitFor(() => expect(active()).toBe(current()));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await shownIs('Search 1');
    await waitFor(() => expect(active()).toBe(current()));
  });

  it('deleting the last search focuses New search in the empty state', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await screen.findByText(/^No searches yet/);
    await waitFor(() => expect(active()).toBe(screen.getByRole('button', { name: 'New search' })));
  });

  it('Cancel in Edit returns focus to Edit and Save to the search; Keep it returns it to Delete search', async () => {
    data = { searches: [search(1)] };
    show();
    const edit = await screen.findByRole('button', { name: 'Edit' });
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(active()).toBe(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(active()).toBe(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull());
    await waitFor(() => expect(active()).toBe(current()));
  });

  it('Show N more focuses the first row it shows', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 15, added: 15, hits: Array.from({ length: 15 }, (_, i) => hit(i + 1)) })] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show 3 more' }));
    await waitFor(() => expect(active()).toBe(row('Co13 Title 13')));
  });

  it('Add anyway hands focus to the Open that replaces it', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    const add = screen.getByRole('button', { name: 'Add anyway: Co4' });
    add.focus();
    fireEvent.click(add);
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED.map((h) => (h.id === 4 ? { ...h, jobId: 77, canAdd: false, canPass: false } : h)) })] };
    await waitFor(() => expect(active()).toBe(within(row('Co4 Title 4')).getByRole('button', { name: 'Open Co4' })));
  });

  it("Try again's refusal shows in that run's box, not above the list", async () => {
    runStatus = 409;
    data = { searches: [search(1, { last: { at: '2026-11-28T07:03:00.000Z', state: 'failed', added: 0 } })] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    const box = screen.getByText('boom').parentElement as HTMLElement;
    expect(await within(box).findByText('A search is already running.')).toBeTruthy();
    expect(screen.getAllByText('A search is already running.')).toHaveLength(1);
  });
});

describe('Pass on an over-the-cap link', () => {
  // A toast left by an earlier test would offer its own Undo.
  beforeEach(() => { toast.dismiss(); });

  const PASSED: Partial<SearchHitView> = { verdict: 'dropped', reason: 'passed', text: 'Passed', canAdd: true, canPass: false };
  const BACK: Partial<SearchHitView> = { verdict: 'over_cap', reason: null, text: 'Over the cap', canAdd: true, canPass: true };
  /** The rows the hits endpoint answers once a Pass, or its Undo, has landed: the row moves as the API moves it. */
  const moved = (id: number, to: Partial<SearchHitView>) => {
    hitRows[1] = (hitRows[1] ?? []).map((h) => (h.id === id ? { ...h, ...to } : h));
  };
  /** Both of a Pass's routes move the row, as the API does. */
  const moves = () => server.use(
    http.post('*/api/searches/hits/:id/pass', async ({ request, params }) => { await record(request); moved(Number(params.id), PASSED); return new HttpResponse(null, { status: 204 }); }),
    http.delete('*/api/searches/hits/:id/pass', async ({ request, params }) => { await record(request); moved(Number(params.id), BACK); return new HttpResponse(null, { status: 204 }); }),
  );
  /** One search, one run of these rows. */
  const showRun = (hits: SearchHitView[]) => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: hits.length, added: hits.filter((h) => h.verdict === 'added').length, hits })] };
  };
  const press = async (name: RegExp | string) => {
    const b = screen.getByRole('button', { name });
    b.focus();
    fireEvent.click(b);
    return b;
  };
  /** The page with the message bar, for a test that reads what was said or presses its Undo. */
  const showBar = () => { renderWithClient(<><SearchesPage onOpen={vi.fn()} /><Toaster /></>); };
  /** The words said in this file so far, and the last one: the history is the whole file's, so a bare count here carries earlier tests' Passes. */
  const said = (text: string) => spoken.getHistory().filter((t) => 'title' in t && t.title === text).length;
  const lastSaid = () => (spoken.getHistory().at(-1) as { title?: string } | undefined)?.title;

  it('Pass sits beside Add anyway on a row that can be passed, and only there', async () => {
    moves();
    showRun(MIXED);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    const r = within(row('Co4 Title 4'));
    expect(r.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Add anyway: Co4', 'Pass: Co4']);
    // Add anyway first, then Pass: one box, so the row's wrap cannot take them apart
    expect(r.getAllByRole('button')[0].parentElement).toBe(r.getAllByRole('button')[1].parentElement);
    const pass = r.getByRole('button', { name: 'Pass: Co4' });
    expect(pass.getAttribute('title')).toBe('Pass');
    expect(pass.textContent).toBe(''); // the icon only
    // No Pass on a row that cannot be passed: dropped, or already added anyway
    expect(within(row('Co2 Title 2')).queryByRole('button', { name: /^Pass/ })).toBeNull();
    expect(within(row('Co3 Title 3')).queryByRole('button', { name: /^Pass/ })).toBeNull();
    expect(within(row('Co5 Title 5')).queryByRole('button', { name: /^Pass/ })).toBeNull();
    fireEvent.click(pass);
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches/hits/4/pass', body: null }]));
  });

  it('a link with no company is named by its title alone', async () => {
    moves();
    showRun([hit(6, { verdict: 'over_cap', company: null, text: 'Over the cap', jobId: null, canAdd: true, canPass: true })]);
    show();
    await screen.findByRole('heading', { name: 'Skipped' });
    unfold();
    expect(within(row('Title 6')).getByRole('button', { name: 'Pass: Title 6' })).toBeTruthy();
  });

  it('while a Pass is out both of its row\'s buttons are off, and a second press sends nothing', async () => {
    const answer = hold('post', '*/api/searches/hits/:id/pass');
    showRun(MIXED);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    const r = within(row('Co4 Title 4'));
    const add = r.getByRole('button', { name: 'Add anyway: Co4' });
    const pass = r.getByRole('button', { name: 'Pass: Co4' });
    pass.focus();
    fireEvent.click(pass);
    await waitFor(() => expect([add, pass].map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', 'true']));
    expect(document.activeElement).toBe(pass);
    fireEvent.click(pass); // a second press while it is out
    fireEvent.click(add); // and the other one on the same row
    await new Promise((res) => setTimeout(res, 100)); // the handler records asynchronously
    expect(calls).toHaveLength(1);
    await answer(204);
    await waitFor(() => expect([add, pass].map((b) => b.getAttribute('aria-disabled'))).toEqual([null, null]));
  });

  it('two Passes in a row: each is sent, and the second is not swallowed by the first', async () => {
    moves();
    showRun([hit(1), ...TWO_OVER]);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    const before = said('Passed.');
    await press('Pass: Co4');
    await waitFor(() => expect(said('Passed.')).toBe(before + 1));
    await press('Pass: Co5');
    await waitFor(() => expect(said('Passed.')).toBe(before + 2));
    expect(calls.map((c) => c.path)).toEqual(['/api/searches/hits/4/pass', '/api/searches/hits/5/pass']);
    expect(screen.getByRole('button', { name: /^Passed2$/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Over the cap/ })).toBeNull();
  });

  it('Pass says "Passed." with an Undo, and the Undo puts the link back under Over the cap', async () => {
    moves();
    showRun(MIXED);
    showBar();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    expect(await screen.findByText('Passed.')).toBeTruthy();
    expect(lastSaid()).toBe('Passed.');
    // The link left "Over the cap" for "Passed", closed like the others
    expect(screen.queryByRole('button', { name: /^Over the cap/ })).toBeNull();
    expect(screen.queryByText('Co4 Title 4')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Passed1$/ }));
    expect(within(row('Co4 Title 4')).getByText('Passed')).toBeTruthy();
    // No Pass on a passed link; its Add anyway is the way back once the message is gone
    expect(within(row('Co4 Title 4')).queryByRole('button', { name: /^Pass/ })).toBeNull();
    expect(within(row('Co4 Title 4')).getByRole('button', { name: 'Add anyway: Co4' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Pass undone.')).toBeTruthy();
    expect(lastSaid()).toBe('Pass undone.');
    await waitFor(() => expect(calls).toContainEqual({ method: 'DELETE', path: '/api/searches/hits/4/pass', body: null }));
    expect(within(row('Co4 Title 4')).getByRole('button', { name: 'Pass: Co4' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Over the cap1$/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Passed/ })).toBeNull();
  });

  it('a refused Pass says so and the row stays where it was', async () => {
    showRun(MIXED);
    server.use(http.post('*/api/searches/hits/:id/pass', async ({ request }) => { await record(request); return HttpResponse.json({ message: copy.search.cantPass }, { status: 400 }); }));
    showBar();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    expect(await screen.findByText(copy.search.cantPass)).toBeTruthy();
    expect(lastSaid()).toBe(copy.search.cantPass);
    expect(screen.getByRole('button', { name: /^Over the cap1$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pass: Co4' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Passed/ })).toBeNull();
    expect(calls).toEqual([{ method: 'POST', path: '/api/searches/hits/4/pass', body: null }]);
  });

  it('Pass hands focus to the next row\'s Pass button', async () => {
    moves();
    showRun([hit(1), ...TWO_OVER]);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pass: Co5' })));
  });

  it('Pass on the last row hands focus to the one before it', async () => {
    moves();
    showRun([hit(1), ...TWO_OVER]);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co5'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pass: Co4' })));
  });

  it('Pass with no other row to take it hands focus to the group\'s own button', async () => {
    moves();
    // The second link is over the cap but not passable (added anyway): it stays in the group, with no Pass of its own
    showRun([hit(1), hit(4, { verdict: 'over_cap', text: 'Over the cap', jobId: null, canAdd: true, canPass: true }), hit(6, { verdict: 'over_cap', text: 'Over the cap', jobId: null, canAdd: false, canPass: false })]);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    const group = await screen.findByRole('button', { name: /^Over the cap1$/ });
    await waitFor(() => expect(document.activeElement).toBe(group));
  });

  it('Pass on the last passable row of a group that then goes hands focus to the section\'s heading', async () => {
    moves();
    showRun(MIXED); // the only over-the-cap link is Co4
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    const head = await screen.findByRole('heading', { name: 'Skipped' });
    await waitFor(() => expect(document.activeElement).toBe(head));
    expect(screen.queryByRole('button', { name: /^Over the cap/ })).toBeNull();
  });

  it('a Pass answered after the person moved on leaves focus where it is', async () => {
    server.use(http.post('*/api/searches/hits/:id/pass', async ({ request, params }) => { await record(request); await new Promise((r) => setTimeout(r, 300)); moved(Number(params.id), PASSED); return new HttpResponse(null, { status: 204 }); }));
    showRun([hit(1), ...TWO_OVER]);
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    runNow().focus();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pass: Co5' })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole('button', { name: /^Passed1$/ })).toBeTruthy(); // the row did move
    expect(document.activeElement).toBe(runNow());
  });

  it('Undo of a Pass does not move focus into the links', async () => {
    moves();
    showRun(MIXED);
    showBar();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(await press('Pass: Co4'));
    await waitFor(() => expect(lastSaid()).toBe('Passed.'));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    undo.focus();
    fireEvent.click(undo);
    await waitFor(() => expect(lastSaid()).toBe('Pass undone.'));
    expect(document.activeElement === document.body || (document.activeElement as HTMLElement).closest('[data-message-bar]')).toBe(true);
  });

  it('on a phone both icons are the larger size, and still one box', async () => {
    const real = window.matchMedia;
    // The phone's page stands on a history entry of its own, and every later test starts from what the address says: put it back.
    const hist = window.history.state;
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      moves();
      showRun([hit(1), ...TWO_OVER]);
      renderWithClient(<SearchesPage onOpen={vi.fn()} at={{ search: 1, run: 1 }} />); // a phone opens the run as its own page
      await screen.findByRole('button', { name: /Co1 Title 1/ });
      unfold();
      const both = within(row('Co4 Title 4')).getAllByRole('button');
      expect(both.map((b) => b.getAttribute('aria-label'))).toEqual(['Add anyway: Co4', 'Pass: Co4']);
      for (const b of both) expect(b.className).toContain('size-11');
      expect(both[0].parentElement).toBe(both[1].parentElement);
    } finally { window.matchMedia = real; window.history.replaceState(hist, ''); }
  });
});

describe('what was typed, and runs that end', () => {
  it('New keeps what was typed until Cancel; Cancel puts the old values back', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Half typed' } });
    fireEvent.click(within(screen.getByRole('list', { name: 'Saved searches' })).getByRole('button'));
    expect(screen.queryByLabelText('Name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New search' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Half typed');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'New search' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
  });

  it('Edit keeps what was typed, says so on the row, and Cancel drops it', async () => {
    data = { searches: [search(1), search(2)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Changed' } });
    const rows = () => within(screen.getByRole('list', { name: 'Saved searches' })).getAllByRole('button');
    fireEvent.click(rows()[1]);
    expect(rows()[0].textContent).toContain('Changes not saved. Press Edit.');
    fireEvent.click(rows()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Changed');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(rows()[0].textContent).not.toContain('Changes not saved');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Search 1');
  });

  it.each([200, 500])('a save answered %i after the person went to another search does not take them back', async (status) => {
    let answer: (r: Response) => void = () => undefined;
    server.use(http.put('*/api/searches/:id', () => new Promise<Response>((r) => { answer = r; })));
    data = { searches: [search(1), search(2)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    const rows = () => within(screen.getByRole('list', { name: 'Saved searches' })).getAllByRole('button');
    fireEvent.click(rows()[1]);
    await new Promise((r) => setTimeout(r, 50));
    answer(HttpResponse.json(status === 200 ? search(1) : { message: 'no' }, { status }));
    await new Promise((r) => setTimeout(r, 100));
    await shownIs('Search 2');
    // refused: the text waits; saved: nothing is left unsaved
    expect(rows()[0].textContent?.includes('Changes not saved')).toBe(status === 500);
  });

  it.each([
    ['done', 'The search "Search 1" finished. 2 new jobs.'],
    ['failed', 'The search "Search 1" failed.'],
  ] as const)('a run that ends %s says so once, also after the page is left', async (state, text) => {
    data = { searches: [search(1, { running: true, last: { at: '2026-11-28T07:00:00.000Z', state: 'running', added: 0 } })] };
    const qc = testQueryClient();
    const view = render(<QueryClientProvider client={qc}><SearchesPage onOpen={vi.fn()} /></QueryClientProvider>);
    await screen.findByRole('list', { name: 'Saved searches' });
    view.unmount();
    const next = { searches: [search(1, { last: { at: '2026-11-28T07:00:00.000Z', state, added: 2 } })] };
    qc.setQueryData(['searches'], next);
    qc.setQueryData(['searches'], { searches: [...next.searches] });
    const times = () => spoken.getHistory().filter((t) => 'title' in t && t.title === text).length;
    await waitFor(() => expect(times()).toBe(1));
  });

  it('a failed run and its retry: the new run takes the place of the failed one, and focus is not lost', async () => {
    data = { searches: [search(1, { last: { at: '2026-11-28T07:03:00.000Z', state: 'failed', added: 0 } })] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    server.use(http.post('*/api/searches/:id/run', async ({ request }) => {
      await record(request);
      data = { searches: [search(1, { running: true })] };
      runs = { 1: [run(2, { state: 'running', phase: 'searching', finishedAt: null }), ...runs[1]] };
      return HttpResponse.json({ runId: 2 }, { status: 202 });
    }));
    show();
    const again = await screen.findByRole('button', { name: 'Try again' });
    again.focus();
    fireEvent.click(again);
    await screen.findByText('Searching the web', {}, { timeout: 3500 });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });
});

/** An answer held until the test gives it. */
function hold(method: 'post' | 'put' | 'delete', path: string) {
  const out: ((status?: number, body?: object) => void)[] = [];
  server.use(http[method](path, async ({ request }) => {
    await record(request);
    return new Promise<Response>((r) => out.push((status = 200, body = { message: 'no' }) => r(status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json(body, { status }))));
  }));
  return async (status?: number, body?: object, i = 0) => {
    await waitFor(() => expect(out.length).toBeGreaterThan(i));
    await act(async () => { out[i](status, body); await new Promise((r) => setTimeout(r, 100)); });
  };
}
const late = <T,>(v: () => T) => new Promise<T>((r) => setTimeout(() => r(v()), 1500));
const rows = () => within(screen.getByRole('list', { name: 'Saved searches' })).getAllByRole('button');
const toasted = (text: string) => spoken.getHistory().filter((t) => 'title' in t && t.title === text).length;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const valueOf = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

describe('fix round 1', () => {
  // A toast left by an earlier test would offer its own Undo.
  beforeEach(() => { toast.dismiss(); });
  it('a refused Run now is said after the person picked another search', async () => {
    const answer = hold('post', '*/api/searches/:id/run');
    data = { searches: [search(1, { name: 'Picked away' }), search(2)] };
    show();
    await shownIs('Picked away');
    fireEvent.click(runNow());
    fireEvent.click(rows()[1]);
    await answer(409, { message: 'A search is already running.' });
    expect(toasted('The search "Picked away" did not start. A search is already running.')).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a refused Run now does not move the run being read', async () => {
    const answer = hold('post', '*/api/searches/:id/run');
    data = { searches: [search(1)] };
    runs = { 1: [run(2, { found: 1, added: 1, hits: [hit(2)] }), run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByRole('button', { name: /Co2 Title 2/ });
    fireEvent.click(runNow());
    fireEvent.click(within(screen.getByRole('list', { name: 'Runs' })).getAllByRole('button')[1]);
    await answer(409);
    expect(within(screen.getByRole('list', { name: 'Runs' })).getAllByRole('button')[1].getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe('no');
  });

  it('a refused Run now is said after the page is left', async () => {
    const answer = hold('post', '*/api/searches/:id/run');
    data = { searches: [search(1, { name: 'Left behind' })] };
    const view = renderWithClient(<SearchesPage onOpen={vi.fn()} />);
    await shownIs('Left behind');
    fireEvent.click(runNow());
    view.unmount();
    await answer(409);
    expect(toasted('The search "Left behind" did not start. no')).toBe(1);
  });

  it('a refused save is said after the person went to another search', async () => {
    const answer = hold('put', '*/api/searches/:id');
    data = { searches: [search(1), search(2)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    type('Name', 'Refused here');
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    fireEvent.click(rows()[1]);
    await answer(500);
    expect(toasted('The search "Refused here" was not saved. no')).toBe(1);
  });

  it.each([['put', '*/api/searches/:id', 'Edit'], ['post', '*/api/searches', 'New search']] as const)('while a %s save is out the form is read-only, says Saving... and keeps focus; refused, it is editable at once with all in it', async (method, path, opener) => {
    const answer = hold(method, path);
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: opener }));
    type('Name', 'Sent');
    type('Sites, one on each line', 'sent.example');
    const save = screen.getByRole('button', { name: 'Save search' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(save.textContent).toBe('Saving...'));
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(save);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(cancel);
    expect(valueOf('Name')).toBe('Sent');
    const form = save.closest('form')!;
    const boxes = [...form.querySelectorAll<HTMLInputElement>('input, textarea')];
    expect(boxes.map((b) => b.readOnly)).toEqual([true, true, true, true]);
    const often = screen.getByLabelText('How often') as HTMLSelectElement;
    expect(often.getAttribute('aria-disabled')).toBe('true');
    fireEvent.change(often, { target: { value: 'off' } });
    expect(often.value).toBe('24');
    const chip = within(form).getAllByRole('button').find((b) => b.getAttribute('aria-label')?.startsWith('Add ') || /^Add all/.test(b.textContent!));
    if (chip) { fireEvent.click(chip); expect(valueOf('Sites, one on each line')).toBe('sent.example'); }
    await answer(500);
    expect(boxes.map((b) => b.readOnly)).toEqual([false, false, false, false]);
    expect(cancel.getAttribute('aria-disabled')).toBeNull();
    expect(often.getAttribute('aria-disabled')).toBeNull();
    expect([valueOf('Name'), valueOf('Sites, one on each line')]).toEqual(['Sent', 'sent.example']);
    expect(screen.getByRole('button', { name: 'Save search' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('a New form opened again while its save is out is read-only too, and closes on the new search when it lands', async () => {
    const answer = hold('post', '*/api/searches');
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    type('Name', 'First');
    fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
    fireEvent.click(rows()[0]); // another search; Cancel waits for the answer
    fireEvent.click(screen.getByRole('button', { name: 'New search' }));
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).readOnly).toBe(true));
    data = { searches: [search(1), search(9, { name: 'First' })] };
    await answer(200, data.searches[1]);
    await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull());
    expect(rows()[1].getAttribute('aria-current')).toBe('true');
  });

  it('Try again keeps focus while its answer is slow, then moves it to the new run', { timeout: 15_000 }, async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    server.use(http.post('*/api/searches/:id/run', async () => late(() => {
      data = { searches: [search(1, { running: true })] };
      runs = { 1: [run(2, { state: 'running', phase: 'searching', finishedAt: null }), ...runs[1]] };
      return HttpResponse.json({ runId: 2 }, { status: 202 });
    })));
    show();
    const again = await screen.findByRole('button', { name: 'Try again' });
    again.focus();
    fireEvent.click(again);
    await screen.findByText('Searching the web', {}, { timeout: 5000 });
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
    expect(document.activeElement?.closest('[aria-label="Search details"]')).toBeTruthy();
  });

  it('Load more whose answer is slow puts focus on the last run once its button goes', { timeout: 15_000 }, async () => {
    const old = [run(2, {}), run(1, { startedAt: '2026-10-01T07:00:00.000Z' })];
    server.use(http.get('*/api/searches/:id/runs', ({ request }) => (new URL(request.url).searchParams.get('days') === '7'
      ? HttpResponse.json({ runs: old.slice(0, 1), olderCount: 1 }) : late(() => HttpResponse.json({ runs: old, olderCount: 0 })))));
    data = { searches: [search(1)] };
    show();
    const more = await screen.findByRole('button', { name: /^Load more/ });
    more.focus();
    fireEvent.click(more);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Load more/ })).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(document.activeElement?.getAttribute('data-run')).toBe('1'));
  });

  it('Load more refused late puts focus on Retry', { timeout: 15_000 }, async () => {
    server.use(http.get('*/api/searches/:id/runs', ({ request }) => (new URL(request.url).searchParams.get('days') === '7'
      ? HttpResponse.json({ runs: [run(2, {})], olderCount: 1 }) : late(() => HttpResponse.json({}, { status: 500 })))));
    data = { searches: [search(1)] };
    show();
    const more = await screen.findByRole('button', { name: /^Load more/ });
    more.focus();
    fireEvent.click(more);
    await screen.findByRole('alert', {}, { timeout: 5000 });
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Retry'));
  });

  it('two Add anyway at once: each is busy until its own answer', async () => {
    const answer = hold('post', '*/api/searches/hits/:id/add');
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    const a = screen.getByRole('button', { name: 'Add anyway: Co2' });
    const b = screen.getByRole('button', { name: 'Add anyway: Co4' });
    fireEvent.click(a);
    fireEvent.click(b);
    expect([a, b].map((x) => x.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    fireEvent.click(a);
    await answer(500, undefined, 1);
    expect([a, b].map((x) => x.getAttribute('aria-disabled'))).toEqual(['true', null]);
    expect(calls).toHaveLength(2);
    await answer(500, undefined, 0);
  });

  it('Add anyway answered after the person moved on leaves focus where it is', async () => {
    const answer = hold('post', '*/api/searches/hits/:id/add');
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    show();
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    unfold();
    fireEvent.click(screen.getByRole('button', { name: 'Add anyway: Co4' }));
    runNow().focus();
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED.map((h) => (h.id === 4 ? { ...h, jobId: 77, canAdd: false, canPass: false } : h)) })] };
    await answer(200, { jobId: 77 });
    await screen.findByRole('button', { name: 'Open Co4' });
    expect(document.activeElement).toBe(runNow());
  });

  it('a delete that lands after the person left says so and does not move them', async () => {
    const answer = hold('delete', '*/api/searches/:id');
    data = { searches: [search(1, { name: 'Doomed' }), search(2)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(rows()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    data = { searches: [search(2)] };
    await answer(204);
    expect(toasted('Deleted Doomed')).toBe(1);
    expect(valueOf('Name')).toBe('Search 2');
  });

  it('names three boards as a list', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { adapters: ['a.com', 'b.com', 'c.com'].map((domain) => ({ domain, outcome: 'error' as const, observed: 0, raw: 0, found: 0, durationMs: 0, error: 'x' })) })] };
    show();
    expect(await screen.findByText(/a\.com, b\.com and c\.com could not be searched directly/)).toBeTruthy();
  });

  it('a job with no salary reads Pay not listed', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [{ id: 101, status: 'inbox', score: null, salaryShort: 'Not listed', location: 'Austin', workMode: null }], rejected: [], noProfile: false, line: 5 })));
    show();
    expect(await screen.findByText('Pay not listed, Austin')).toBeTruthy();
  });

  it('a run is said once: not again for the same answer, and once for one that came and went between two polls', async () => {
    data = { searches: [search(1, { name: 'Between polls' })] };
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><SearchesPage onOpen={vi.fn()} /></QueryClientProvider>);
    await shownIs('Between polls');
    const said = () => spoken.getHistory().filter((t) => 'title' in t && String(t.title).includes('"Between polls"')).length;
    await act(async () => { qc.setQueryData(['searches'], { searches: [search(1, { name: 'Between polls', cap: 3 })] }); });
    expect(said()).toBe(0);
    await act(async () => { qc.setQueryData(['searches'], { searches: [search(1, { name: 'Between polls', last: { at: '2026-11-28T09:00:00.000Z', state: 'done', added: 0 } })] }); });
    await waitFor(() => expect(said()).toBe(1));
  });

  it('Undo of Cancel puts the text back with focus in the form', async () => {
    data = { searches: [search(1)] };
    renderWithClient(<><SearchesPage onOpen={vi.fn()} /><Toaster /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    type('Name', 'Undo me');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Undo' }))[0]);
    expect(valueOf('Name')).toBe('Undo me');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Edit search'));
  });

  it('Undo of Cancel does not replace newer text', async () => {
    data = { searches: [search(1)] };
    renderWithClient(<><SearchesPage onOpen={vi.fn()} /><Toaster /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    type('Name', 'Older');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    type('Name', 'Newer');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Undo' }))[0]);
    expect(valueOf('Name')).toBe('Newer');
  });

  it('a new search that was typed and left shows in the list and opens again', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    type('Name', 'Half typed');
    fireEvent.click(rows()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'New search, not saved' }));
    expect(valueOf('Name')).toBe('Half typed');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'New search, not saved' })).toBeNull();
  });
});

describe('the phone page', () => {
  const real = window.matchMedia;
  let phone: boolean;
  const listeners = new Set<() => void>();
  const turn = (to: boolean) => act(async () => { phone = to; listeners.forEach((f) => f()); });
  const entry = () => (window.history.state as { jhSearch?: { view: string; search: number; run: number | null } } | null)?.jhSearch;
  beforeEach(() => {
    phone = true;
    window.history.replaceState(null, '');
    window.matchMedia = ((q: string) => ({ ...real(q), get matches() { return q.includes('840px') && phone; }, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = real; listeners.clear(); });

  it('the list, then a run as a page; Back and the browser Back both return to the list, on the row left', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    expect(await screen.findByRole('heading', { name: 'Your searches' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Added by this run' })).toBeNull();
    for (const back of [() => fireEvent.click(screen.getByRole('button', { name: 'Searches' })), () => window.history.back()]) {
      fireEvent.click(await within(screen.getByRole('list', { name: 'Runs' })).findByRole('button'));
      await screen.findByRole('heading', { name: 'Added by this run' });
      expect(screen.queryByRole('heading', { name: 'Your searches' })).toBeNull();
      back();
      await screen.findByRole('heading', { name: 'Your searches' });
      await waitFor(() => expect(document.activeElement?.getAttribute('data-run')).toBe('1'));
      expect(entry()).toBeUndefined();
    }
  });

  it('two presses of Back before the browser answers go back one entry', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    const button = screen.getByRole('button', { name: 'Searches' });
    act(() => { button.click(); button.click(); });
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
  });

  it('a page whose search is gone shows the list, never another search', async () => {
    data = { searches: [search(2)] };
    window.history.replaceState({ jhSearch: { view: 'edit', search: 1, run: null } }, '');
    show();
    expect(await screen.findByRole('heading', { name: 'Your searches' })).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('turning to the phone with Edit open gives the page its own entry', async () => {
    phone = false;
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    type('Name', 'Turned');
    expect(entry()).toBeUndefined();
    await turn(true);
    expect(entry()).toMatchObject({ view: 'edit', search: 1 });
    act(() => window.history.back());
    expect(await screen.findByRole('heading', { name: 'Your searches' })).toBeTruthy();
  });

  it('after Try again the entry names the new run', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    server.use(http.post('*/api/searches/:id/run', () => {
      runs = { 1: [run(2, { found: 1, added: 1, hits: [hit(2)] }), ...runs[1]] };
      return HttpResponse.json({ runId: 2 }, { status: 202 });
    }));
    show();
    fireEvent.click(await within(await screen.findByRole('list', { name: 'Runs' })).findByRole('button'));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(entry()).toMatchObject({ view: 'run', run: 2 }));
  });

  it('Undo of Cancel pressed on another page adds no history entry', async () => {
    data = { searches: [search(1)] };
    const qc = testQueryClient();
    const Both = ({ page }: { page: boolean }) => <QueryClientProvider client={qc}>{page && <SearchesPage onOpen={vi.fn()} />}<Toaster /></QueryClientProvider>;
    const view = render(<Both page />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    type('Name', 'Away');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); await new Promise((r) => setTimeout(r, 50)); });
    view.rerender(<Both page={false} />);
    const push = vi.spyOn(window.history, 'pushState');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Undo' }))[0]);
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
  });
});

describe('SearchesPage null bodies', () => {
  it('a null search list shows the load error, not a blank page', async () => {
    server.use(http.get('*/api/searches', () => HttpResponse.json(null)));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your searches. Retry');
  });
  it('a null run list shows the load error', async () => {
    data = { searches: [search(1)] };
    server.use(http.get('*/api/searches/:id/runs', () => HttpResponse.json(null)));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the runs. Retry');
  });
});

describe('TopBar Searches tab', () => {
  const bar = (searching?: boolean) => renderWithClient(<Tabs value="inbox"><TopBar inboxCount={0} inboxNew={0} filter="" onFilter={vi.fn()} onProfile={vi.fn()} searching={searching} /></Tabs>);
  it('has a Searches tab with a dot while a run is going', () => {
    bar(true);
    expect(within(screen.getByRole('tab', { name: /^Searches/ })).getByRole('img', { name: '(a search is running)' })).toBeTruthy();
  });
  it('has no dot when nothing runs', () => {
    bar(false);
    expect(within(screen.getByRole('tab', { name: 'Searches' })).queryByRole('img')).toBeNull();
  });
  describe('site suggestions', () => {
    const addSite = async (domain: string) => (await screen.findAllByRole('button', { name: `Add ${domain}` }))[0];
    const sites = () => screen.getByLabelText('Sites, one on each line') as HTMLTextAreaElement;
    const openNew = async (queries: string) => {
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
      fireEvent.change(screen.getByLabelText('What to search for, one on each line'), { target: { value: queries } });
    };

    it('Add puts the domain in Sites and Save sends it', async () => {
      await openNew('remote typescript roles');
      fireEvent.click(await addSite('jobs.lever.co'));
      expect(sites().value.endsWith('jobs.lever.co')).toBe(true);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'N' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
      await waitFor(() => expect((calls[0]?.body as { sites: string }).sites).toContain('jobs.lever.co'));
    });

    it('a full Sites box shows the message and stays unchanged; editing Sites clears it', async () => {
      await openNew('remote typescript roles');
      const before = 'a'.repeat(995);
      fireEvent.change(sites(), { target: { value: before } });
      fireEvent.click(await addSite('jobs.lever.co'));
      expect(sites().value).toBe(before);
      const msg = await screen.findAllByText(/^Sites is full/);
      expect(msg.length).toBeGreaterThan(0);
      fireEvent.change(sites(), { target: { value: before + 'b' } });
      expect(screen.queryAllByText(/^Sites is full/)).toHaveLength(0);
    });
    it('a successful add clears the full message', async () => {
      await openNew('remote typescript roles');
      fireEvent.change(sites(), { target: { value: 'a'.repeat(990) } });
      fireEvent.click(await addSite('jobs.lever.co'));
      expect((await screen.findAllByText(/^Sites is full/)).length).toBeGreaterThan(0);
      fireEvent.click(await addSite('remote.co'));
      expect(sites().value).toBe('a'.repeat(990) + '\nremote.co');
      expect(screen.queryAllByText(/^Sites is full/)).toHaveLength(0);
    });

    it('Edit: Add then Save PUTs the domain', async () => {
      data = { searches: [search(1, { queries: 'remote typescript roles', sites: 'x.io' })] };
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      fireEvent.click(await addSite('jobs.lever.co'));
      fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
      await waitFor(() => expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/searches/1', body: { sites: 'x.io\njobs.lever.co' } }));
    });
  });
});

describe('SearchesPage boards block, warning chip, legacy note (task 10)', () => {
  const aentry = (domain: string, o: Partial<AdapterEntry> = {}): AdapterEntry => ({ domain, outcome: 'ok', observed: 0, raw: 0, found: 0, durationMs: 0, error: null, ...o });
  const looked = () => screen.getByRole('heading', { name: 'Where it looked' }).nextElementSibling as HTMLElement;
  const lineOf = (dom: string) => within(looked()).getByText(dom).nextElementSibling?.textContent;

  it('the search row names each failing domain, with what that means; a below-threshold domain shows none', async () => {
    data = { searches: [
      search(1, { adapters: [{ domain: 'dice.com', warning: true }, { domain: 'greenhouse.io', warning: false }] }),
      search(2, { adapters: [{ domain: 'linkedin.com', warning: true }, { domain: 'builtin.com', warning: true }] }),
    ] };
    show();
    const items = within(await screen.findByRole('list', { name: 'Saved searches' })).getAllByRole('listitem');
    expect(within(items[0]).getByText('dice.com is not working').getAttribute('title')).toBe('Adapter has failed 3 runs in a row; that board falls back to AI search');
    expect(within(items[0]).queryByText('greenhouse.io is not working')).toBeNull();
    ['linkedin.com is not working', 'builtin.com is not working'].forEach((n) => expect(within(items[1]).getByText(n)).toBeTruthy());
    expect(screen.getAllByText(/is not working$/)).toHaveLength(3); // nowhere else on the page
  });

  it('Where it looked: one line per entry with why it was not searched, the AI line carries the remainder, and a warning names them', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 9, added: 1, hits: [hit(1)], adapters: [
      aentry('linkedin.com', { found: 6 }),
      aentry('remoteok.com'),
      aentry('dice.com', { outcome: 'error', error: 'HTTP 500' }),
      aentry('weworkremotely.com', { outcome: 'stale', error: 'stale feed' }),
      aentry('builtin.com', { outcome: 'lane-busy', error: 'lane busy' }),
      aentry('boards.greenhouse.io', { outcome: 'window-overflow', error: 'window past board filter max' }),
      aentry('simplify.jobs', { outcome: 'no-session' }),
      aentry('lever.co', { outcome: 'budget-exhausted', error: 'adapter budget exhausted' }),
    ] })] };
    show();
    await screen.findByRole('heading', { name: 'Where it looked' });
    expect(lineOf('linkedin.com')).toBe('6 links');
    expect(lineOf('remoteok.com')).toBe('0 links');
    const ai = '. Searched by the AI instead.';
    // The raw reason is the log's: the page says only what a person can use.
    expect(lineOf('dice.com')).toBe(`could not be searched${ai}`);
    expect(lineOf('weworkremotely.com')).toBe(`not searched: its list of jobs is out of date${ai}`);
    expect(lineOf('builtin.com')).toBe(`not searched: the app was busy${ai}`);
    expect(lineOf('boards.greenhouse.io')).toBe(`not searched: past the limit of the site${ai}`);
    expect(lineOf('simplify.jobs')).toBe(`not searched: no login${ai}`);
    expect(lineOf('lever.co')).toBe(`not searched: it took too long${ai}`);
    expect(lineOf('Other sites')).toBe('3 links, by the AI');
    expect(screen.getByText(/could not be searched directly, so the AI searched them instead\. Check the login in Settings\.$/)).toBeTruthy();
  });

  it('aiSkipped: the Other sites line says they were not searched', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 6, added: 1, hits: [hit(1)], aiSkipped: true, adapters: [aentry('linkedin.com', { found: 6 })] })] };
    show();
    await screen.findByRole('heading', { name: 'Where it looked' });
    expect(lineOf('Other sites')).toBe('not searched: every selected site was searched directly');
    expect(screen.queryByText(/could not be searched directly/)).toBeNull();
  });

  it('the AI found count clamps at 0 when the entries over-count the run total', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 2, added: 0, hits: [hit(1)], adapters: [aentry('linkedin.com', { found: 5 })] })] };
    show();
    await screen.findByRole('heading', { name: 'Where it looked' });
    expect(lineOf('Other sites')).toBe('0 links, by the AI');
  });

  it('the legacy strip: only the newest pre-adapter run gets one, under its hits; older null runs show nothing', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [
      run(3, { found: 1, added: 1, startedAt: '2026-11-29T07:00:00.000Z', finishedAt: '2026-11-29T07:02:00.000Z', hits: [hit(3)] }), // modern, newest
      run(2, { found: 1, added: 1, startedAt: '2026-11-28T07:00:00.000Z', finishedAt: '2026-11-28T07:02:00.000Z', hits: [hit(2)], adapters: null }), // newest null
      run(1, { found: 1, added: 1, startedAt: '2026-11-26T07:00:00.000Z', finishedAt: '2026-11-26T07:02:00.000Z', hits: [hit(1)], adapters: null }), // older null
    ] };
    show();
    // Trigger names pin the date only (house style: the container's timezone shifts the hour); the section scopes out the list rows.
    const runsSection = await screen.findByRole('list', { name: 'Runs' });
    // the newest card is the modern run: Boards, no strip anywhere yet
    expect(await screen.findByRole('heading', { name: 'Where it looked' })).toBeTruthy();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
    // open the newest pre-adapter run: one muted strip after its hits, and no Boards for it
    fireEvent.click(await within(runsSection).findByRole('button', { name: /Nov 28,/ }));
    const strip = await screen.findByText(/^Run from Nov 28, [0-9:]+ [AP]M, before board adapters\.$/);
    expect(strip.classList.contains('text-muted-foreground')).toBe(true);
    const row2 = await screen.findByRole('button', { name: /Co2 Title 2/ }); // its hit rows load under the strip
    expect(row2.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Where it looked' })).toBeNull(); // a run from before board adapters has none
    // the older null run has none
    fireEvent.click(await within(runsSection).findByRole('button', { name: /Nov 26,/ }));
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    expect(screen.queryByText(/before board adapters/)).toBeNull();
  });

  // m38: legacyId names the newest null-adapters run WHATEVER its state, but the strip lives only in the done
  // branch - a failed newest pre-adapter run shows the failure, never the strip, and opening the older done
  // run (which is not the legacy one) adds none either.
  it('a failed newest pre-adapter run shows no strip', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [
      run(2, { state: 'failed', error: 'AI search failed', startedAt: '2026-11-29T07:00:00.000Z', finishedAt: '2026-11-29T07:02:00.000Z', hits: [], adapters: null }), // newest: failed, null
      run(1, { found: 1, added: 1, startedAt: '2026-11-28T07:00:00.000Z', finishedAt: '2026-11-28T07:02:00.000Z', hits: [hit(1)], adapters: [aentry('dice.com')] }), // older: done, modern
    ] };
    show();
    const runsSection = await screen.findByRole('list', { name: 'Runs' });
    // the newest card is open by default: the failure, and no strip for a run legacyId already names
    expect(await screen.findByText('AI search failed')).toBeTruthy();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
    // open the older done run: its own Boards, still no strip anywhere
    fireEvent.click(await within(runsSection).findByRole('button', { name: /Nov 28,/ }));
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    expect(screen.queryByText(/before board adapters/)).toBeNull();
  });

  // m38 distinguishing arm: the older run is ALSO null-adapters, so a `state === 'done'` filter on the
  // legacyId find would re-point legacyId at THIS run and render the strip when it opens - the arm goes red.
  it('a failed newest null run leaves an older done null run strip-free', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [
      run(2, { state: 'failed', error: 'AI search failed', startedAt: '2026-11-29T07:00:00.000Z', finishedAt: '2026-11-29T07:02:00.000Z', hits: [], adapters: null }), // newest: failed, null
      run(1, { found: 1, added: 1, startedAt: '2026-11-28T07:00:00.000Z', finishedAt: '2026-11-28T07:02:00.000Z', hits: [hit(1)], adapters: null }), // older: done, null
    ] };
    show();
    const runsSection = await screen.findByRole('list', { name: 'Runs' });
    // the newest card is open by default: the failure, and no strip (the strip lives only in the done branch)
    expect(await screen.findByText('AI search failed')).toBeTruthy();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
    // open the older done null run: its hit renders, still no strip anywhere - legacyId names the failed run
    fireEvent.click(await within(runsSection).findByRole('button', { name: /Nov 28,/ }));
    await screen.findByRole('button', { name: /Co1 Title 1/ });
    expect(screen.queryByText(/before board adapters/)).toBeNull();
  });

  it('running runs keep the Steps checklist: no Boards block, no legacy strip', async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null, costUsd: null, adapters: [] })] };
    show();
    await screen.findByText('Searching the web');
    expect(screen.queryByRole('heading', { name: 'Where it looked' })).toBeNull();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
  });
});

describe('SearchesPage run window', () => {
  const DAY = 86_400_000;
  const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
  let all: SearchRunView[];
  let asked: (string | null)[];
  const serve = () => server.use(http.get('*/api/searches/:id/runs', ({ request }) => {
    const days = new URL(request.url).searchParams.get('days');
    asked.push(days);
    const kept = days === null ? all : all.filter((r) => Date.parse(r.startedAt) >= Date.now() - Number(days) * DAY);
    return HttpResponse.json({ runs: kept, olderCount: all.length - kept.length });
  }));
  beforeEach(() => {
    localStorage.clear();
    asked = [];
    // Newest first: 1 and 3 days ago (a failed one among them), then 10, 20 and 40 days ago.
    all = [run(1, { startedAt: ago(1) }), run(2, { startedAt: ago(3), state: 'failed', error: 'boom' }), run(3, { startedAt: ago(10) }), run(4, { startedAt: ago(20) }), run(5, { startedAt: ago(40) })];
    data = { searches: [search(1)] };
    serve();
  });
  const cards = () => document.querySelectorAll('[data-run]').length;
  const select = () => screen.getByLabelText('Show runs from') as HTMLSelectElement;

  it('asks for 7 days; Load more shows the rest and adds 7 days at a time until none are older', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more (3 older runs)' }));
    await screen.findByRole('button', { name: 'Load more (2 older runs)' }); // 14 days: the 10-day run joined
    fireEvent.click(screen.getByRole('button', { name: 'Load more (2 older runs)' }));
    await screen.findByRole('button', { name: 'Load more (1 older run)' }); // 21 days
    for (const n of [4, 5, 6]) { // 28, 35, 42 days: the 40-day run joins on the last
      fireEvent.click(await screen.findByRole('button', { name: 'Load more (1 older run)' }));
      await waitFor(() => expect(asked.length).toBe(n));
    }
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Load more/ })).toBeNull());
    expect(asked.slice(0, 6)).toEqual(['7', '14', '21', '28', '35', '42']);
  });

  it('a failed run and a run in progress show in the 7-day window', async () => {
    all = [run(1, { startedAt: ago(0), state: 'running' }), run(2, { startedAt: ago(5), state: 'failed', error: 'boom' }), run(3, { startedAt: ago(30) })];
    show();
    await waitFor(() => expect(cards()).toBe(2));
    expect(screen.getByRole('button', { name: 'Load more (1 older run)' })).toBeTruthy();
  });

  it('All asks for no days and has no Load more; the choice is saved and a remount reads it', async () => {
    const first = renderWithClient(<SearchesPage onOpen={vi.fn()} />);
    await screen.findByRole('button', { name: /^Load more/ });
    fireEvent.change(select(), { target: { value: 'all' } });
    await waitFor(() => expect(asked.at(-1)).toBeNull());
    await waitFor(() => expect(cards()).toBe(5));
    expect(screen.queryByRole('button', { name: /^Load more/ })).toBeNull();
    expect(localStorage.getItem('jh.searchRunDays')).toBe('"all"');
    first.unmount();
    asked = [];
    show();
    await waitFor(() => expect(cards()).toBe(5));
    expect(asked).toEqual([null]);
    expect(select().value).toBe('all');
  });

  it('a stored 3 reads back as 3 days', async () => {
    localStorage.setItem('jh.searchRunDays', '3');
    show();
    await screen.findByRole('button', { name: /^Load more/ });
    expect(asked).toEqual(['3']);
    expect(select().value).toBe('3');
  });

  it('Load more keeps the list and the run being read while the next window loads', async () => {
    show();
    await screen.findByRole('button', { name: 'Load more (3 older runs)' });
    expect(cards()).toBe(2);
    const read = () => document.querySelectorAll('[data-run]')[1].getAttribute('aria-current');
    fireEvent.click(document.querySelectorAll('[data-run]')[1]); // the user reads the older of the two runs
    expect(read()).toBe('true');
    server.use(http.get('*/api/searches/:id/runs', async ({ request }) => {
      await new Promise((r) => setTimeout(r, 300));
      const days = Number(new URL(request.url).searchParams.get('days'));
      const kept = all.filter((r) => Date.parse(r.startedAt) >= Date.now() - days * DAY);
      return HttpResponse.json({ runs: kept, olderCount: all.length - kept.length });
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Load more (3 older runs)' }));
    await new Promise((r) => setTimeout(r, 100)); // the 14-day window is still loading
    expect(cards()).toBe(2);
    expect(read()).toBe('true');
    await waitFor(() => expect(cards()).toBe(3));
    expect(read()).toBe('true');
  });

  it('a double click adds one window, and Load more works again once the reply lands', async () => {
    server.use(http.get('*/api/searches/:id/runs', async ({ request }) => {
      const days = new URL(request.url).searchParams.get('days');
      asked.push(days);
      await new Promise((r) => setTimeout(r, 300)); // the window is still in flight when the second click lands
      const kept = all.filter((r) => Date.parse(r.startedAt) >= Date.now() - Number(days) * DAY);
      return HttpResponse.json({ runs: kept, olderCount: all.length - kept.length });
    }));
    show();
    const btn = await screen.findByRole('button', { name: 'Load more (3 older runs)' });
    btn.focus();
    fireEvent.click(btn);
    fireEvent.click(btn); // two quick clicks, one tick: the second must land on an inert button
    await waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(2));
    expect(asked).toEqual(['7', '14']); // one window, not two
    expect(btn.getAttribute('aria-disabled')).toBe('true'); // inert while the next window loads
    expect(document.activeElement).toBe(btn); // and it keeps focus, so the press is not lost
    await waitFor(() => expect(cards()).toBeGreaterThanOrEqual(3)); // the 14-day window landed; the 10-day run joined
    await waitFor(() => expect(btn.getAttribute('aria-disabled')).toBeNull());
    fireEvent.click(btn);
    await screen.findByRole('button', { name: 'Load more (1 older run)' });
    expect(asked).toEqual(['7', '14', '21']);
  });

  it('a stored value that is not a choice reads as 7 days', async () => {
    localStorage.setItem('jh.searchRunDays', '"soon"');
    show();
    await screen.findByRole('button', { name: /^Load more/ });
    expect(asked).toEqual(['7']);
    expect(select().value).toBe('7');
  });

  it('changing the setting drops the days Load more added', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more (3 older runs)' }));
    await screen.findByRole('button', { name: 'Load more (2 older runs)' });
    fireEvent.change(select(), { target: { value: '30' } });
    await waitFor(() => expect(asked.at(-1)).toBe('30'));
    expect(localStorage.getItem('jh.searchRunDays')).toBe('30');
    await screen.findByRole('button', { name: 'Load more (1 older run)' });
    fireEvent.change(select(), { target: { value: '7' } });
    await waitFor(() => expect(asked.at(-1)).toBe('7'));
  });

  it('an empty window with older runs says so and still offers Load more', async () => {
    all = [run(1, { startedAt: ago(20) })];
    show();
    expect(await screen.findByText('No runs in the last 7 days.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more (1 older run)' })).toBeTruthy();
    expect(screen.queryByText(/^No runs yet/)).toBeNull();
  });

  it('a bare list is the same malformed-list error', async () => {
    server.use(http.get('*/api/searches/:id/runs', () => HttpResponse.json([])));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the runs. Retry');
  });
});

describe('a link to what the page cannot show (M2)', () => {
  const show = (at: { search: number | null; run: number | null }) => {
    const onAt = vi.fn();
    renderWithClient(<Tabs value="searches"><SearchesPage onOpen={() => undefined} at={at} onAt={onAt} /></Tabs>);
    return onAt;
  };
  beforeEach(() => { localStorage.clear(); data = { searches: [search(1)] }; runs = { 1: [run(5)] }; });

  it('an unknown search says so, shows the first and leaves the address naming nothing', async () => {
    const onAt = show({ search: 999, run: null });
    expect(await screen.findByText('That search is not here any more.')).toBeTruthy();
    await waitFor(() => expect(onAt).toHaveBeenLastCalledWith({ search: null, run: null }));
  });

  it('a run outside the chosen days says so, drops it from the address, and Show all runs brings it', async () => {
    server.use(http.get('*/api/searches/1/runs', ({ request }) => {
      const all = !new URL(request.url).searchParams.get('days');
      return HttpResponse.json({ runs: all ? [run(5), run(2, { added: 3, found: 9 })] : [run(5)], olderCount: all ? 0 : 1 });
    }));
    const onAt = show({ search: 1, run: 2 });
    expect(await screen.findByText('That run is not in the last 7 days.')).toBeTruthy();
    await waitFor(() => expect(onAt).toHaveBeenLastCalledWith({ search: 1, run: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Show all runs' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /3 new jobs, 9 links found/ }).getAttribute('aria-current')).toBe('true'));
    await waitFor(() => expect(onAt).toHaveBeenLastCalledWith({ search: 1, run: 2 }));
    expect(screen.queryByText(/^That run/)).toBeNull();
  });

  it('Show all runs takes focus to the heading of the run it brings', async () => {
    server.use(http.get('*/api/searches/1/runs', async ({ request }) => {
      const all = !new URL(request.url).searchParams.get('days');
      if (all) await new Promise((r) => setTimeout(r, 50));
      return HttpResponse.json({ runs: all ? [run(5), run(2, { startedAt: '2026-10-01T07:00:00.000Z' })] : [run(5)], olderCount: all ? 0 : 1 });
    }));
    show({ search: 1, run: 2 });
    fireEvent.click(await screen.findByRole('button', { name: 'Show all runs' }));
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Oct 1,/));
  });

  it('a run just started, not in the list yet, is not called missing', async () => {
    server.use(http.post('*/api/searches/1/run', () => HttpResponse.json({ runId: 9 }, { status: 202 })));
    show({ search: 1, run: 5 });
    await screen.findByRole('list', { name: 'Runs' });
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByText(/^That run/)).toBeNull();
  });

  it('a run that is there says nothing', async () => {
    const onAt = show({ search: 1, run: 5 });
    await screen.findByRole('list', { name: 'Runs' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/^That (run|search)/)).toBeNull();
    expect(onAt).not.toHaveBeenCalled();
  });
});
