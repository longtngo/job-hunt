import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { AdapterEntry, SearchesData, SearchHitView, SearchRunView, SearchView } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { Tabs } from '@/components/ui/tabs';
import { TopBar } from '@/features/shell/TopBar';
import { SearchesPage } from './SearchesPage';

const search = (id: number, o: Partial<SearchView> = {}): SearchView => ({
  id, name: `Search ${id}`, queries: 'a\nb\nc', sites: 'x.io', everyHours: 24, cap: 15, nextRunAt: '2099-11-29T07:00:00.000Z', running: false,
  last: { at: '2026-11-28T07:02:41.000Z', state: 'done', added: 1 }, adapters: [], ...o,
});
const hit = (id: number, o: Partial<SearchHitView> = {}): SearchHitView => ({
  id, url: `https://boards.greenhouse.io/co${id}/jobs/${id}?x=1`, title: `Title ${id}`, company: `Co${id}`, verdict: 'added', reason: null, text: 'Added', jobId: 100 + id, canAdd: false, ...o,
});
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
  hit(4, { verdict: 'over_cap', text: 'Over the cap', jobId: null, canAdd: true }),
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
    http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], rejected: [], noProfile: false, line: 5 })),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: { workMode: 'remote-only', titles: '', locations: [] } })),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { login: { state: 'none', at: null, readOkAt: null } } })),
  );
});

const show = (onOpen = vi.fn()) => { renderWithClient(<SearchesPage onOpen={onOpen} />); return onOpen; };
const runNow = () => screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement;
const row = (text: string) => screen.getByText(text).closest('li') as HTMLElement;

describe('SearchesPage', () => {
  it('empty: says what a search is and offers New search, which opens the form with the cost line', async () => {
    show();
    expect(await screen.findByText('No searches yet. A search looks for new job posts on a schedule and adds the ones that fit.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New search' }));
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByText('Each run: about $0.70 to search, plus about $0.80 for each job it adds.')).toBeTruthy();
    // a new search has nothing to delete
    expect(screen.queryByRole('button', { name: 'Delete search' })).toBeNull();
  });

  it('puts the Sites hint directly under the Sites box', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    const hint = screen.getByLabelText('Sites (optional)').nextElementSibling as HTMLElement;
    expect(hint.textContent).toBe('One per line. Empty searches the whole web.');
    expect(hint.nextElementSibling?.textContent).toContain('Why these, and all sites');
  });

  it('creates a search with the typed fields and selects it', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    expect((screen.getByLabelText('Up to this many new jobs per run') as HTMLInputElement).value).toBe('15');
    expect([...(screen.getByLabelText('How often') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Off', 'Every 12 hours', 'Daily', 'Every 3 days', 'Weekly']);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Remote $TS | [x]* ' } });
    fireEvent.change(screen.getByLabelText('Searches'), { target: { value: 'senior ts\nstaff node' } });
    fireEvent.change(screen.getByLabelText('Sites (optional)'), { target: { value: 'lever.co' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: '72' } });
    fireEvent.change(screen.getByLabelText('Up to this many new jobs per run'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches', body: { name: 'Remote $TS | [x]*', queries: 'senior ts\nstaff node', sites: 'lever.co', everyHours: 72, cap: 12 } }]));
    expect(await screen.findByRole('heading', { name: 'Remote $TS | [x]*' })).toBeTruthy();
    expect(screen.getByText('2 searches · 1 site · Every 3 days · up to 12 per run')).toBeTruthy();
  });

  it('Off sends everyHours null', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls[0]?.body).toMatchObject({ everyHours: null, queries: '', sites: '', cap: 15 }));
  });

  it.each([['0'], ['26'], ['2.5'], ['']])('refuses a cap of %j with "Pick 1 to 25." and sends nothing', async (cap) => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.change(screen.getByLabelText('Up to this many new jobs per run'), { target: { value: cap } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Pick 1 to 25.')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('refuses a blank name and sends nothing', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Give the search a name.')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('Cancel on a new search goes back to the list', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { name: 'Search 1' })).toBeTruthy();
  });

  it('a server refusal shows inline and keeps the form', async () => {
    server.use(http.post('*/api/searches', () => HttpResponse.json({ message: 'name: too long' }, { status: 400 })));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('name: too long')).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('n');
  });

  it('a search past its next time shows Due now, in the list and in its detail; a future one shows the time', async () => {
    data = { searches: [search(1, { nextRunAt: new Date(Date.now() - 60_000).toISOString() }), search(2)] };
    show();
    const items = within(await screen.findByRole('list', { name: 'Saved searches' })).getAllByRole('listitem');
    expect(within(items[0]).getByText('Daily · due now')).toBeTruthy();
    expect(within(items[1]).getByText(/^Daily · next Nov 29/)).toBeTruthy();
    expect(screen.getByText('Next run').nextElementSibling?.textContent).toBe('Due now');
    fireEvent.click(within(items[1]).getByRole('button'));
    expect(await screen.findByRole('heading', { name: 'Search 2' })).toBeTruthy();
    expect(screen.getByText('Next run').nextElementSibling?.textContent).toMatch(/^Nov 29/);
  });

  it('lists each search with schedule and last result, and the note', async () => {
    data = { searches: [search(1), search(2, { everyHours: null, last: { at: '2026-11-28T07:00:00.000Z', state: 'failed', added: 0 } }), search(3, { last: null })] };
    show();
    const list = await screen.findByRole('list', { name: 'Saved searches' });
    const items = within(list).getAllByRole('listitem');
    expect(within(items[0]).getByText(/^Daily · next /)).toBeTruthy();
    expect(within(items[0]).getByText(/: 1 added$/)).toBeTruthy();
    expect(within(items[1]).getByText('Off')).toBeTruthy();
    expect(within(items[1]).getByText('Search failed')).toBeTruthy();
    expect(within(items[2]).getByText('Never run')).toBeTruthy();
    expect(screen.getByText('Searches run only while the app is open. A run missed while it is closed runs once at start.')).toBeTruthy();
    fireEvent.click(within(items[1]).getByRole('button'));
    expect(await screen.findByRole('heading', { name: 'Search 2' })).toBeTruthy();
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
    expect(await screen.findByText('Co1 - Title 1')).toBeTruthy(); // the fixture shows search 1's run
    expect(screen.getByText('Missed while the app was closed, ran at start')).toBeTruthy(); // and its badge, so the checks below cannot pass on an absent marker
    expect(await screen.findByRole('button', { name: 'Load more (3 older runs)' })).toBeTruthy();
    const items = within(await screen.findByRole('list', { name: 'Saved searches' })).getAllByRole('listitem');
    fireEvent.click(within(items[1]).getByRole('button'));
    // Mid-load: search 2's heading is up and its own run is not yet, so what follows is read during the load, not after it.
    await screen.findByRole('heading', { name: 'Search 2' });
    expect(screen.queryByText('Co2 - Title 2')).toBeNull();
    expect(screen.queryByText('Missed while the app was closed, ran at start')).toBeNull(); // search 1's own run is gone, mid-load
    expect(screen.queryByRole('button', { name: /^Load more/ })).toBeNull();
    expect(document.querySelectorAll('[data-slot="collapsible-trigger"]')).toHaveLength(0);
    await screen.findByText('Co2 - Title 2');
    expect(screen.queryByText('Missed while the app was closed, ran at start')).toBeNull(); // and it never showed once the reply landed
    // ponytail: green under the `key={sel.id}` mutant (measured - the kept card is unmounted by here), so it only reddens if search 1's run reappears inside search 2's list; the mid-load check above carries the remount claim. Upgrade path: a handler that answers both searches' runs, if a list-swap regression ever matters.
  });

  it('populated: summary, reason chips with counts, verdicts, Open and Add anyway', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    const onOpen = show();
    await screen.findByText('Co1 - Title 1'); // the rows load under the summary; the chips and row assertions below read them
    expect(await screen.findByText('5 links found, 1 added, 3 dropped. 2 min 41 s, $0.94 to search. Research and scoring: about $0.80 per added job.')).toBeTruthy();
    const chips = screen.getByRole('list', { name: 'Reasons' });
    expect(within(chips).getAllByRole('listitem').map((c) => c.textContent)).toEqual(['Post is gone · 2', 'Already in the app · 1']);
    // rows: company - title, host+path, verdict
    expect(within(row('Co1 - Title 1')).getByText('boards.greenhouse.io/co1/jobs/1')).toBeTruthy();
    expect(within(row('Co2 - Title 2')).getByText('Post is gone (HTTP 404)')).toBeTruthy();
    expect(within(row('Co4 - Title 4')).getByText('Over the cap')).toBeTruthy();
    // Open on a job in the app; Add anyway only where canAdd
    fireEvent.click(within(row('Co1 - Title 1')).getByRole('button', { name: 'Open' }));
    expect(onOpen).toHaveBeenCalledWith(101);
    expect(within(row('Co3 - Title 3')).queryByRole('button', { name: 'Add anyway' })).toBeNull();
    expect(within(row('Co3 - Title 3')).queryByRole('button', { name: 'Open' })).toBeNull();
    expect(within(row('Co1 - Title 1')).queryByRole('button', { name: 'Add anyway' })).toBeNull();
    fireEvent.click(within(row('Co4 - Title 4')).getByRole('button', { name: 'Add anyway' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: '/api/searches/hits/4/add', body: null }]));
  });

  it('a host-check drop has its own chip; a plain not-a-post keeps the generic one', async () => {
    data = { searches: [search(1)] };
    const np = (id: number, text: string) => hit(id, { verdict: 'dropped', reason: 'not_a_post', text, jobId: null });
    runs = { 1: [run(1, { found: 3, hits: [np(1, 'Its address could not be checked in time'), np(2, 'Private address'), np(3, 'Not a single job post')] })] };
    show();
    const chips = await screen.findByRole('list', { name: 'Reasons' });
    expect(within(chips).getAllByRole('listitem').map((c) => c.textContent)).toEqual(['Its address could not be checked in time · 1', 'Private address · 1', 'Not a single job post · 1']);
  });

  it('a hit with no company reads as its title alone', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1, { company: null })] })] };
    show();
    expect(await screen.findByText('Title 1')).toBeTruthy();
    expect(screen.queryByText(/ - Title 1/)).toBeNull();
  });

  it('a run with no cost leaves the cost out', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, costUsd: null, finishedAt: '2026-11-28T07:00:09.000Z', hits: [hit(1)] })] };
    show();
    expect(await screen.findByText('1 link found, 1 added, 0 dropped. 9 s. Research and scoring: about $0.80 per added job.')).toBeTruthy();
  });

  it('a failed search list shows the error and Retry loads it again', async () => {
    server.use(http.get('*/api/searches', () => HttpResponse.json({ message: 'boom' }, { status: 500 }), { once: true }));
    data = { searches: [search(1)] };
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your searches. Retry');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Search 1' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a malformed search list shows the same error, not a blank page', async () => {
    server.use(http.get('*/api/searches', () => HttpResponse.json({})));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your searches. Retry');
  });

  it('a failed run list shows the error and Retry loads it again; the search itself still shows', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    server.use(http.get('*/api/searches/:id/runs', () => HttpResponse.json({ message: 'boom' }, { status: 500 }), { once: true }));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the runs. Retry');
    expect(screen.getByRole('heading', { name: 'Search 1' })).toBeTruthy();
    expect(screen.queryByText('No runs yet. Run now, or wait for the schedule.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Co1 - Title 1')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a malformed run list shows the same error, not a crash', async () => {
    data = { searches: [search(1)] };
    server.use(http.get('*/api/searches/:id/runs', () => HttpResponse.json({})));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the runs. Retry');
  });

  it('a run whose links fail to load says so and offers Retry; the chips keep the counts the run list carries', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    server.use(http.get('*/api/searches/:id/runs/:runId/hits', () => HttpResponse.json({ message: 'boom' }, { status: 500 }), { once: true }));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the links. Retry');
    // The chips read the run's own counts, which the runs list answered; only the rows failed, so the counts stay and the reason chips (built from the rows) go.
    const filters = screen.getByRole('group', { name: 'Show' });
    expect(within(filters).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 5', 'Added 1', 'Dropped 3', 'Over the cap 1']);
    expect(screen.queryByRole('list', { name: 'Reasons' })).toBeNull();
    expect(screen.queryByText('Co1 - Title 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Co1 - Title 1')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(filters).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 5', 'Added 1', 'Dropped 3', 'Over the cap 1']);
  });

  it('a hits poll that fails once the rows are shown keeps them: the error is for a list with nothing in it', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    let failures = 0;
    server.use(
      http.get('*/api/searches/:id/runs/:runId/hits', () => HttpResponse.json(MIXED), { once: true }),
      http.get('*/api/searches/:id/runs/:runId/hits', () => { failures++; return HttpResponse.json({ message: 'boom' }, { status: 500 }); }),
    );
    show();
    await screen.findByText('Co1 - Title 1'); // the rows load first
    // Add anyway invalidates the searches prefix, so the rows refetch - and that refetch is the one that fails
    fireEvent.click(screen.getAllByRole('button', { name: 'Add anyway' })[0]);
    await waitFor(() => expect(failures).toBeGreaterThan(0)); // gate on the failed poll itself, not a sleep
    expect(screen.getByText('Co1 - Title 1')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('pluralises links found: 1 link, 2 links', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(2, { found: 2, added: 2, hits: [hit(1), hit(2)] }), run(1, { found: 1, added: 1, hits: [hit(3)] })] };
    show();
    expect(await screen.findByText(/^2 links found, 2 added/)).toBeTruthy();
    expect(screen.getByText(/^1 link found, 1 added/)).toBeTruthy();
  });

  it('filter chips show All / Added / Dropped / Over the cap with counts and filter the rows', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    show();
    const filters = await screen.findByRole('group', { name: 'Show' });
    expect(within(filters).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 5', 'Added 1', 'Dropped 3', 'Over the cap 1']);
    await screen.findByText('Co1 - Title 1'); // the rows load under the chips; the clicks below filter them
    fireEvent.click(within(filters).getByRole('button', { name: 'Dropped 3' }));
    expect(within(filters).getByRole('button', { name: 'Dropped 3' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('Co1 - Title 1')).toBeNull();
    expect(screen.queryByText('Co4 - Title 4')).toBeNull();
    expect(screen.getByText('Co2 - Title 2')).toBeTruthy();
    fireEvent.click(within(filters).getByRole('button', { name: 'Over the cap 1' }));
    expect(screen.getByText('Co4 - Title 4')).toBeTruthy();
    expect(screen.queryByText('Co2 - Title 2')).toBeNull();
    fireEvent.click(within(filters).getByRole('button', { name: 'Added 1' }));
    expect(screen.getByText('Co1 - Title 1')).toBeTruthy();
    expect(screen.queryByText('Co4 - Title 4')).toBeNull();
  });

  it('a filter with nothing in it has no chip', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    const filters = await screen.findByRole('group', { name: 'Show' });
    expect(within(filters).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 1', 'Added 1']);
    expect(screen.queryByRole('list', { name: 'Reasons' })).toBeNull();
  });

  it('long: the first 12 rows, then Show N more shows the rest', async () => {
    data = { searches: [search(1)] };
    const hits = Array.from({ length: 15 }, (_, i) => hit(i + 1));
    runs = { 1: [run(2, { found: 15, added: 15, hits }), run(1, { found: 1, added: 1, hits: [hit(50)] })] };
    show();
    await screen.findByText('Co12 - Title 12');
    expect(screen.queryByText('Co13 - Title 13')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(screen.getByText('Co15 - Title 15')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
    // the newest run starts open, older ones closed until opened
    expect(screen.queryByText('Co50 - Title 50')).toBeNull();
    const older = screen.getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('1 link found'))!;
    fireEvent.click(older);
    expect(await screen.findByText('Co50 - Title 50')).toBeTruthy();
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
    await screen.findByText('Co1 - Title 1');
    expect(screen.queryByText('Nothing new this time.')).toBeNull();
  });

  it('missed: a catch-up run has the badge, a scheduled one does not', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(2, { trigger: 'catch_up' }), run(1, { trigger: 'schedule' })] };
    show();
    expect(await screen.findAllByText('Missed while the app was closed, ran at start')).toHaveLength(1);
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
    expect(within(screen.getByRole('list', { name: 'Saved searches' })).getByText('Running')).toBeTruthy();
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
    await screen.findByRole('heading', { name: 'Search 1' });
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
    await screen.findByRole('heading', { name: 'Search 1' });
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
    await screen.findByRole('heading', { name: 'Search 1' });
    fireEvent.click(runNow());
    expect(await screen.findByText('A search is already running.')).toBeTruthy();
  });

  it('failed: shows the error and Try again runs it now', async () => {
    data = { searches: [search(1, { last: { at: '2026-11-28T07:03:00.000Z', state: 'failed', added: 0 } })] };
    runs = { 1: [run(1, { state: 'failed', error: 'The web search did not answer in 3 minutes.' })] };
    show();
    expect(await screen.findByText('Search failed: The web search did not answer in 3 minutes.')).toBeTruthy();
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
      await screen.findByRole('heading', { name: 'Search 1' });
      await pressTwice(runNow());
    });

    it('Try again', async () => {
      hang('post', '*/api/searches/:id/run');
      data = { searches: [search(1)] };
      runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
      show();
      await screen.findByText('Search failed: boom');
      await pressTwice(screen.getByRole('button', { name: 'Try again' }));
    });

    it('Delete', async () => {
      hang('delete', '*/api/searches/:id');
      data = { searches: [search(1)] };
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
      await pressTwice(screen.getByRole('button', { name: 'Delete' }));
    });

    it('Add anyway', async () => {
      hang('post', '*/api/searches/hits/:id/add');
      data = { searches: [search(1)] };
      runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
      show();
      await screen.findByText('Co4 - Title 4');
      await pressTwice(within(row('Co4 - Title 4')).getByRole('button', { name: 'Add anyway' }));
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
      await pressTwice(screen.getByRole('button', { name: 'Save' }));
    });
  });

  it('failed while another run is going: Try again is disabled', async () => {
    data = { searches: [search(1), search(2, { running: true })] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    show();
    await screen.findByText('Search failed: boom');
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
    await waitFor(() => expect(screen.getByText('Co1 - Title 1')).toBeTruthy(), { timeout: 3500 });
    await waitFor(() => expect(runNow().getAttribute('aria-disabled')).toBeNull(), { timeout: 3500 });
  });

  it('Edit setup opens the form filled in; Save PUTs it', async () => {
    data = { searches: [search(1, { queries: '', sites: '' })] };
    show();
    expect(await screen.findByText('Built from your profile · whole web · Daily · up to 15 per run')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit setup' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Search 1');
    expect((screen.getByLabelText('How often') as HTMLSelectElement).value).toBe('24');
    fireEvent.change(screen.getByLabelText('Up to this many new jobs per run'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', path: '/api/searches/1', body: { name: 'Search 1', queries: '', sites: '', everyHours: 24, cap: 25 } }]));
    expect(await screen.findByText('Built from your profile · whole web · Daily · up to 25 per run')).toBeTruthy();
  });

  it('the delete confirm describes Keep it with its question, so the question is read with the focused button', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
    const keep = screen.getByRole('button', { name: 'Keep it' });
    const id = keep.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id as string)?.textContent).toBe('Delete this search? Its run history goes too. Jobs it added stay.');
  });

  it('Delete search asks first, then deletes and leaves the empty state', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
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
    fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
    await waitFor(() => expect(gets).toEqual(['/api/searches/1/runs']));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(gets).toContain('/api/searches/2/runs')); // the next search shows
    expect(gets.filter((g) => g === '/api/searches/1/runs')).toHaveLength(1);
  });

  it('a refused delete shows the server message', async () => {
    server.use(http.delete('*/api/searches/:id', () => HttpResponse.json({ message: 'This search is running. Wait for it to finish.' }, { status: 409 })));
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('This search is running. Wait for it to finish.')).toBeTruthy();
  });

  it('the run list follows the search list: a run the schedule started shows within 2 s', async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByText('Co1 - Title 1');
    runs = { 1: [run(2, { state: 'running', phase: 'searching', finishedAt: null }), ...runs[1]] };
    await waitFor(() => expect(screen.getByText('Searching the web')).toBeTruthy(), { timeout: 3500 });
  });

  it('a new run opens alone: every older card closes, one the user opened included', { timeout: 15_000 }, async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByText('Co1 - Title 1');
    runs = { 1: [run(2, { found: 1, added: 1, hits: [hit(2)] }), ...runs[1]] };
    await screen.findByText('Co2 - Title 2', {}, { timeout: 3500 });
    expect(screen.queryByText('Co1 - Title 1')).toBeNull();
    // The user opens the oldest card; it stays open until the next run arrives.
    fireEvent.click(screen.getAllByRole('button', { expanded: false }).filter((b) => b.textContent?.includes('found')).at(-1)!);
    expect(await screen.findByText('Co1 - Title 1')).toBeTruthy();
    runs = { 1: [run(3, { state: 'running', phase: 'searching', finishedAt: null }), ...runs[1]] };
    await screen.findByText('Searching the web', {}, { timeout: 3500 });
    expect(screen.queryByText('Co1 - Title 1')).toBeNull();
    expect(screen.queryByText('Co2 - Title 2')).toBeNull();
  });

  it('the run list polls its own running run even before the search list says so', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null })] };
    show();
    await screen.findByText('Searching the web');
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    await waitFor(() => expect(screen.getByText('Co1 - Title 1')).toBeTruthy(), { timeout: 3500 });
  });

  it('an idle run list does not poll', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(1)] })] };
    show();
    await screen.findByText('Co1 - Title 1');
    runs = { 1: [run(1, { found: 1, added: 1, hits: [hit(2)] })] };
    await new Promise((r) => setTimeout(r, 2500));
    expect(screen.queryByText('Co2 - Title 2')).toBeNull();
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
    fireEvent.change(screen.getByLabelText('Up to this many new jobs per run'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(active()).toBe(screen.getByLabelText('Up to this many new jobs per run'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(active()).toBe(screen.getByLabelText('Name'));
  });

  it('a saved new search, and the search shown after a delete, take focus on their heading', async () => {
    data = { searches: [search(1), search(2)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Fresh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(active()).toBe(screen.getByRole('heading', { name: 'Fresh' })));
    fireEvent.click(screen.getByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(active()).toBe(screen.getByRole('heading', { name: 'Search 1' })));
  });

  it('deleting the last search focuses New search in the empty state', async () => {
    data = { searches: [search(1)] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await screen.findByText(/^No searches yet/);
    await waitFor(() => expect(active()).toBe(screen.getByRole('button', { name: 'New search' })));
  });

  it('Save and Cancel in Edit setup return focus to Edit setup; Keep it returns it to Delete search', async () => {
    data = { searches: [search(1)] };
    show();
    const edit = await screen.findByRole('button', { name: 'Edit setup' });
    fireEvent.click(edit);
    fireEvent.click(screen.getByRole('button', { name: 'Delete search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(active()).toBe(screen.getByRole('button', { name: 'Delete search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(active()).toBe(screen.getByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit setup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull());
    expect(active()).toBe(screen.getByRole('button', { name: 'Edit setup' }));
  });

  it('Show N more focuses the first row it shows', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 15, added: 15, hits: Array.from({ length: 15 }, (_, i) => hit(i + 1)) })] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Show 3 more' }));
    await waitFor(() => expect(active()).toBe(row('Co13 - Title 13')));
  });

  it('Add anyway hands focus to the Open that replaces it', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED })] };
    show();
    fireEvent.click(within(await screen.findByText('Co4 - Title 4').then((e) => e.closest('li') as HTMLElement)).getByRole('button', { name: 'Add anyway' }));
    runs = { 1: [run(1, { found: 5, added: 1, hits: MIXED.map((h) => (h.id === 4 ? { ...h, jobId: 77, canAdd: false } : h)) })] };
    await waitFor(() => expect(active()).toBe(within(row('Co4 - Title 4')).getByRole('button', { name: 'Open' })));
  });

  it("Try again's refusal shows in that run's box, not above the page", async () => {
    runStatus = 409;
    data = { searches: [search(1, { last: { at: '2026-11-28T07:03:00.000Z', state: 'failed', added: 0 } })] };
    runs = { 1: [run(1, { state: 'failed', error: 'boom' })] };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    const box = screen.getByText('Search failed: boom').parentElement as HTMLElement;
    expect(await within(box).findByText('A search is already running.')).toBeTruthy();
    expect(screen.getAllByText('A search is already running.')).toHaveLength(1);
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
  const bar = (searching?: boolean) => renderWithClient(<Tabs value="inbox"><TopBar inboxCount={0} inboxNew={0} applying={0} needsYou={0} filter="" onFilter={vi.fn()} onProfile={vi.fn()} searching={searching} /></Tabs>);
  it('has a Searches tab with a dot while a run is going', () => {
    bar(true);
    expect(within(screen.getByRole('tab', { name: /^Searches/ })).getByRole('img', { name: '(a search is running)' })).toBeTruthy();
  });
  it('has no dot when nothing runs', () => {
    bar(false);
    expect(within(screen.getByRole('tab', { name: 'Searches' })).queryByRole('img')).toBeNull();
  });
  it('the filter is gone while Searches is open (it filters jobs, not searches)', () => {
    renderWithClient(<Tabs value="searches"><TopBar inboxCount={0} inboxNew={0} applying={0} needsYou={0} filter="" onFilter={vi.fn()} onProfile={vi.fn()} filterShown={false} /></Tabs>);
    expect(screen.queryByRole('searchbox', { name: 'Filter' })).toBeNull();
    bar();
    expect(screen.getByRole('searchbox', { name: 'Filter' })).toBeTruthy();
  });

  describe('site suggestions', () => {
    const panel = () => within(screen.getByRole('complementary', { name: 'Where to look' }));
    const sites = () => screen.getByLabelText('Sites (optional)') as HTMLTextAreaElement;
    const openNew = async (queries: string) => {
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'New search' }));
      fireEvent.change(screen.getByLabelText('Searches'), { target: { value: queries } });
    };

    it('Add puts the domain in Sites and Save sends it', async () => {
      await openNew('remote typescript roles');
      fireEvent.click(await panel().findByRole('button', { name: 'Add jobs.lever.co' }));
      expect(sites().value.endsWith('jobs.lever.co')).toBe(true);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'N' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect((calls[0]?.body as { sites: string }).sites).toContain('jobs.lever.co'));
    });

    it('a full Sites box shows the message and stays unchanged; editing Sites clears it', async () => {
      await openNew('remote typescript roles');
      const before = 'a'.repeat(995);
      fireEvent.change(sites(), { target: { value: before } });
      fireEvent.click(await panel().findByRole('button', { name: 'Add jobs.lever.co' }));
      expect(sites().value).toBe(before);
      const msg = await screen.findAllByText(/^Sites is full/);
      expect(msg.length).toBeGreaterThan(0);
      fireEvent.change(sites(), { target: { value: before + 'b' } });
      expect(screen.queryAllByText(/^Sites is full/)).toHaveLength(0);
    });
    it('a successful add clears the full message', async () => {
      await openNew('remote typescript roles');
      fireEvent.change(sites(), { target: { value: 'a'.repeat(990) } });
      fireEvent.click(await panel().findByRole('button', { name: 'Add jobs.lever.co' }));
      expect((await screen.findAllByText(/^Sites is full/)).length).toBeGreaterThan(0);
      fireEvent.click(await panel().findByRole('button', { name: 'Add remote.co' }));
      expect(sites().value).toBe('a'.repeat(990) + '\nremote.co');
      expect(screen.queryAllByText(/^Sites is full/)).toHaveLength(0);
    });

    it('Edit setup: Add then Save PUTs the domain', async () => {
      data = { searches: [search(1, { queries: 'remote typescript roles', sites: 'x.io' })] };
      show();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit setup' }));
      fireEvent.click(await panel().findByRole('button', { name: 'Add jobs.lever.co' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/searches/1', body: { sites: 'x.io\njobs.lever.co' } }));
    });
  });
});

describe('SearchesPage boards block, warning chip, legacy note (task 10)', () => {
  const aentry = (domain: string, o: Partial<AdapterEntry> = {}): AdapterEntry => ({ domain, outcome: 'ok', observed: 0, raw: 0, found: 0, durationMs: 0, error: null, ...o });
  const boards = () => screen.getByRole('list', { name: 'Boards' });
  /** The li of a board line: the one whose domain column is exactly `dom`. */
  const lineOf = (dom: string) => within(boards()).getAllByRole('listitem').find((l) => within(l).queryByText(dom))!;

  it('the row chip: one per failing domain, short name, with the fallback title; a below-threshold domain shows none', async () => {
    data = { searches: [
      search(1, { adapters: [{ domain: 'dice.com', warning: true }, { domain: 'greenhouse.io', warning: false }] }),
      search(2, { adapters: [{ domain: 'linkedin.com', warning: true }, { domain: 'remoteok.com', warning: true }, { domain: 'weworkremotely.com', warning: true }, { domain: 'builtin.com', warning: true }] }),
    ] };
    show();
    const items = within(await screen.findByRole('list', { name: 'Saved searches' })).getAllByRole('listitem');
    const chip = within(items[0]).getByText('dice failing');
    expect(chip.classList.contains('bg-mid-soft')).toBe(true);
    expect(chip.classList.contains('text-mid')).toBe(true);
    expect(chip.getAttribute('title')).toBe('Adapter has failed 3 runs in a row; that board falls back to AI search');
    expect(within(items[0]).queryByText('greenhouse failing')).toBeNull(); // warning false: no chip
    ['linkedin failing', 'remoteok failing', 'wwr failing', 'builtin failing'].forEach((n) => expect(within(items[1]).getByText(n)).toBeTruthy());
    expect(screen.getAllByText(/failing$/)).toHaveLength(5); // nowhere else on the page
  });

  it('the Boards block: one line per entry, every outcome verbatim; the AI line carries the remainder', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 9, added: 1, hits: [hit(1)], adapters: [
      aentry('linkedin.com', { found: 6 }),
      aentry('remoteok.com'), // ok, found 0
      aentry('dice.com', { outcome: 'error', error: 'HTTP 500' }),
      aentry('weworkremotely.com', { outcome: 'stale', error: 'stale feed: newest 2026-11-01T00:00:00.000Z, window 2026-11-26T00:00:00.000Z' }),
      aentry('builtin.com', { outcome: 'lane-busy', error: 'lane busy' }),
      aentry('boards.greenhouse.io', { outcome: 'window-overflow', error: 'window past board filter max' }),
      aentry('simplify.jobs', { outcome: 'no-session' }),
      aentry('lever.co', { outcome: 'budget-exhausted', error: 'adapter budget exhausted' }),
    ] })] };
    show();
    await screen.findByRole('list', { name: 'Boards' });
    expect(screen.getByRole('heading', { name: 'Boards' })).toBeTruthy();
    // ok and a genuine zero
    expect(within(lineOf('linkedin.com')).getByText('found 6')).toBeTruthy();
    expect(within(lineOf('remoteok.com')).getByText('found 0').classList.contains('text-muted-foreground')).toBe(true);
    // error and stale: failed: <the stored error>, then the fallback note
    const staleError = 'stale feed: newest 2026-11-01T00:00:00.000Z, window 2026-11-26T00:00:00.000Z';
    for (const [dom, err] of [['dice.com', 'HTTP 500'], ['weworkremotely.com', staleError]] as const) {
      const line = lineOf(dom);
      expect(within(line).getByText(`failed: ${err}`).classList.contains('text-lo')).toBe(true);
      expect(within(line).getByText('searched by AI instead this run').classList.contains('text-muted-foreground')).toBe(true);
    }
    // lane-busy: the token, not the stored message
    const busy = lineOf('builtin.com');
    expect(within(busy).getByText('failed: lane-busy')).toBeTruthy();
    expect(within(busy).queryByText('failed: lane busy')).toBeNull();
    expect(within(busy).getByText('searched by AI instead this run')).toBeTruthy();
    // window-overflow: muted, and the note
    const overflow = lineOf('boards.greenhouse.io');
    expect(within(overflow).getByText('not searched: window past boards.greenhouse.io filter max').classList.contains('text-muted-foreground')).toBe(true);
    expect(within(overflow).getByText('searched by AI instead this run')).toBeTruthy();
    // no-session and budget-exhausted: one muted line each, the fallback baked in
    expect(within(lineOf('simplify.jobs')).getByText('not searched: no session (searched by AI instead)').classList.contains('text-muted-foreground')).toBe(true);
    expect(within(lineOf('lever.co')).getByText('not searched: adapter budget exhausted (searched by AI instead)').classList.contains('text-muted-foreground')).toBe(true);
    // the AI line: 9 found - 6 by adapters = 3, whole line muted, after every board line
    const ai = screen.getByText('AI search').closest('li')!;
    expect(within(ai).getByText('found 3 (sites without an adapter)')).toBeTruthy();
    expect(ai.classList.contains('text-muted-foreground')).toBe(true);
    expect(within(boards()).getAllByRole('listitem')).toHaveLength(9); // 8 entries + the AI line
    // Boards sits before the hits; the run header carries no per-board badge
    const row1 = await screen.findByText('Co1 - Title 1'); // the hit rows load under the Boards block
    expect(screen.getByRole('heading', { name: 'Boards' }).compareDocumentPosition(row1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /links found/ })).queryByText(/failing/)).toBeNull();
  });

  it('aiSkipped: the AI line reads not run, with the reason', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 6, added: 1, hits: [hit(1)], aiSkipped: true, adapters: [aentry('linkedin.com', { found: 6 })] })] };
    show();
    await screen.findByRole('list', { name: 'Boards' });
    expect(screen.getByText('not run (every selected site has an adapter)')).toBeTruthy();
    expect(screen.queryByText(/sites without an adapter/)).toBeNull();
  });

  it('the AI found count clamps at 0 when the entries over-count the run total', async () => {
    data = { searches: [search(1)] };
    runs = { 1: [run(1, { found: 2, added: 0, hits: [hit(1)], adapters: [aentry('linkedin.com', { found: 5 })] })] };
    show();
    await screen.findByRole('list', { name: 'Boards' });
    expect(screen.getByText('found 0 (sites without an adapter)')).toBeTruthy();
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
    const runsSection = (await screen.findByRole('heading', { name: 'Runs' })).parentElement!;
    // the newest card is the modern run: Boards, no strip anywhere yet
    expect(await screen.findByRole('list', { name: 'Boards' })).toBeTruthy();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
    // open the newest pre-adapter run: one muted strip after its hits, and no Boards for it
    fireEvent.click(within(runsSection).getByRole('button', { name: /Nov 28,/ }));
    const strip = await screen.findByText(/^Run from Nov 28, [0-9:]+ [AP]M, before board adapters\.$/);
    expect(strip.classList.contains('text-muted-foreground')).toBe(true);
    const row2 = await screen.findByText('Co2 - Title 2'); // its hit rows load under the strip
    expect(row2.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('list', { name: 'Boards' })).toHaveLength(1); // only the modern card's
    // open the older null run: still exactly one strip on the page
    fireEvent.click(within(runsSection).getByRole('button', { name: /Nov 26,/ }));
    await screen.findByText('Co1 - Title 1');
    expect(screen.getAllByText(/before board adapters/)).toHaveLength(1);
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
    const runsSection = (await screen.findByRole('heading', { name: 'Runs' })).parentElement as HTMLElement;
    // the newest card is open by default: the failure, and no strip for a run legacyId already names
    expect(await screen.findByText('Search failed: AI search failed')).toBeTruthy();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
    // open the older done run: its own Boards, still no strip anywhere
    fireEvent.click(within(runsSection).getByRole('button', { name: /Nov 28,/ }));
    await screen.findByText('Co1 - Title 1');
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
    const runsSection = (await screen.findByRole('heading', { name: 'Runs' })).parentElement as HTMLElement;
    // the newest card is open by default: the failure, and no strip (the strip lives only in the done branch)
    expect(await screen.findByText('Search failed: AI search failed')).toBeTruthy();
    expect(screen.queryByText(/before board adapters/)).toBeNull();
    // open the older done null run: its hit renders, still no strip anywhere - legacyId names the failed run
    fireEvent.click(within(runsSection).getByRole('button', { name: /Nov 28,/ }));
    await screen.findByText('Co1 - Title 1');
    expect(screen.queryByText(/before board adapters/)).toBeNull();
  });

  it('running runs keep the Steps checklist: no Boards block, no legacy strip', async () => {
    data = { searches: [search(1, { running: true })] };
    runs = { 1: [run(1, { state: 'running', phase: 'searching', finishedAt: null, costUsd: null, adapters: [] })] };
    show();
    await screen.findByText('Searching the web');
    expect(screen.queryByRole('list', { name: 'Boards' })).toBeNull();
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
  const cards = () => document.querySelectorAll('[data-slot="collapsible-trigger"]').length;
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

  it('Load more keeps the list and every open card while the next window loads', async () => {
    show();
    await screen.findByRole('button', { name: 'Load more (3 older runs)' });
    expect(cards()).toBe(2);
    const second = document.querySelectorAll('[data-slot="collapsible-trigger"]')[1] as HTMLElement;
    fireEvent.click(second); // the user opens the older of the two cards
    expect(second.getAttribute('aria-expanded')).toBe('true');
    server.use(http.get('*/api/searches/:id/runs', async ({ request }) => {
      await new Promise((r) => setTimeout(r, 300));
      const days = Number(new URL(request.url).searchParams.get('days'));
      const kept = all.filter((r) => Date.parse(r.startedAt) >= Date.now() - days * DAY);
      return HttpResponse.json({ runs: kept, olderCount: all.length - kept.length });
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Load more (3 older runs)' }));
    await new Promise((r) => setTimeout(r, 100)); // the 14-day window is still loading
    expect(cards()).toBe(2);
    expect(document.querySelectorAll('[data-slot="collapsible-trigger"]')[1].getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(cards()).toBe(3));
    expect(document.querySelectorAll('[data-slot="collapsible-trigger"]')[1].getAttribute('aria-expanded')).toBe('true');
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
