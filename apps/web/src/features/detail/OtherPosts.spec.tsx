import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy, type JobDetail, type OtherPost, type OtherPosts as View } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, openTab, renderWithClient, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import { resetRemoved } from './other-posts';
import { toast } from '@/lib/messages';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const post = (urlKey: string, site: string, title: string | null = null, employer = false, url = `https://${urlKey.replace(/\W/g, '')}.example/1`): OtherPost => ({ urlKey, site, title, employer, url });
// A hostile key and title: the key is only ever a React key and a request field, the title only text.
const HOSTILE = '-x [*] $a|b\nc';
const ITEMS = [post('a', 'Ashby', null, true), post('f', 'freehire.dev', 'Staff Engineer'), post(HOSTILE, 'Indeed', HOSTILE)];
const done = (items: OtherPost[] = ITEMS): View => ({ state: 'done', searchedAt: new Date(2026, 11, 20, 12).toISOString(), items });
const job = (otherPosts: View | undefined, id = 1) => detail(id, { otherPosts });

type Sent = { urlKey: string; removed: boolean };
const patches: Sent[] = [];
const runs: unknown[] = [];
let held: ((status: number) => void)[] = [];
let answer: 'ok' | 'hold' | 'fail' = 'ok';
let served: JobDetail;
const reply = (status: number) => (status === 200 ? HttpResponse.json({}) : HttpResponse.json({ error: 'no' }, { status }));

const open = async (d: JobDetail) => {
  served = d;
  const r = renderWithClient(<DetailSheet id={d.id} onClose={vi.fn()} />);
  await openTab(/^(Job p|P)ost$/);
  return r;
};
const heading = () => screen.getByRole('heading', { name: /Other posts of this job/ });
const fold = () => within(heading()).getByRole('button');
const openRows = () => fireEvent.click(fold(), { detail: 1 });
const rows = () => screen.getAllByRole('listitem').filter((li) => li.closest('[data-other-posts]'));
const x = (site: string) => screen.getByRole('button', { name: `Not this job: ${site}` });
const undo = (site: string) => screen.getByRole('button', { name: `Undo removing ${site}` });
const rowRemoved = (site: string) => screen.queryByRole('button', { name: `Undo removing ${site}` }) !== null;
const wait = (ms = 350) => act(() => { vi.advanceTimersByTime(ms); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 27, 12));
  patches.length = 0;
  runs.length = 0;
  held = [];
  answer = 'ok';
  server.use(
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json({ ...served, id: Number(params.id) })),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.post('*/api/jobs/:id/run', async ({ request }) => { runs.push(await request.json()); return HttpResponse.json({}, { status: 202 }); }),
    http.patch('*/api/jobs/:id/posts', async ({ request }) => {
      patches.push(await request.json() as Sent);
      if (answer === 'hold') return reply(await new Promise<number>((r) => held.push(r)));
      return reply(answer === 'ok' ? 200 : 500);
    }),
  );
});
afterEach(() => { vi.useRealTimers(); resetRemoved(); localStorage.removeItem('jh-detail-folds'); });

it.each([['not searched', { state: 'not-searched', items: [] } as View], ['an older API', undefined]])('%s: nothing', async (_, view) => {
  await open(job(view));
  expect(screen.queryByText('Other posts of this job')).toBeNull();
});

it('loading: heading with three skeleton rows, a status line, no fold button', async () => {
  await open(job({ state: 'loading', items: [] }));
  expect(within(heading()).queryByRole('button')).toBeNull();
  expect(screen.getByText('Looking for other posts…').getAttribute('role')).toBe('status');
  expect(document.querySelectorAll('[data-other-posts] [aria-hidden] [data-slot="skeleton"]')).toHaveLength(3);
});

it('error: Try again asks for a posts run, once for a double press, and focus goes to the heading', async () => {
  await open(job({ state: 'error', items: [] }));
  expect(screen.getByText("Couldn't look for other posts.")).toBeTruthy();
  const again = screen.getByRole('button', { name: 'Try again' });
  fireEvent.click(again, { detail: 1 });
  fireEvent.click(again, { detail: 0 });
  await settle();
  expect(runs).toEqual([{ kind: 'posts' }]);
  expect(document.activeElement).toBe(heading());
  wait();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }), { detail: 0 });
  await waitFor(() => expect(runs).toHaveLength(2));
});

const LINES = { loading: 'Looking for other posts…', error: "Couldn't look for other posts." };
const line = (state: keyof typeof LINES) => screen.queryByText(LINES[state], { exact: false });

it.each(['loading', 'error'] as const)('%s with posts found before: count, fold, the line above the rows, × and Undo', async (state) => {
  await open(job({ state, items: ITEMS }));
  expect(fold().textContent).toBe('Other posts of this job3');
  expect(fold().getAttribute('aria-expanded')).toBe('false');
  expect(line(state)).toBeNull();
  openRows();
  expect(rows()).toHaveLength(3);
  expect(line(state)!.compareDocumentPosition(rows()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.querySelector('[data-other-posts] [data-slot="skeleton"]')).toBeNull();
  fireEvent.click(x('Ashby'), { detail: 1 });
  expect(document.activeElement).toBe(undo('Ashby'));
  expect(fold().textContent).toBe('Other posts of this job2');
  await settle();
  wait();
  fireEvent.click(undo('Ashby'), { detail: 1 });
  expect(document.activeElement).toBe(x('Ashby'));
  await waitFor(() => expect(patches).toEqual([{ urlKey: 'a', removed: true }, { urlKey: 'a', removed: false }]));
  wait();
  openRows();
  expect(screen.queryByRole('listitem')).toBeNull();
  expect(line(state)).toBeNull();
});

it('Try again above the rows: a posts run, focus to the heading, and the rows stay under the loading line', async () => {
  await open(job({ state: 'error', items: ITEMS }));
  openRows();
  const first = rows()[0];
  served = job({ state: 'loading', items: ITEMS });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }), { detail: 1 });
  expect(document.activeElement).toBe(heading());
  await waitFor(() => expect(line('loading')!.getAttribute('role')).toBe('status'));
  expect(runs).toEqual([{ kind: 'posts' }]);
  expect(line('error')).toBeNull();
  expect(rows()[0]).toBe(first);
  expect(document.activeElement).toBe(heading());
});

it('none found: the date it was searched', async () => {
  await open(job(done([])));
  expect(screen.getByText('Searched Dec 20: no other posts found')).toBeTruthy();
  expect(within(heading()).queryByRole('button')).toBeNull();
});

it('folded by default with the count; one press opens; the choice is remembered for the next job', async () => {
  const first = await open(job(done()));
  expect(fold().getAttribute('aria-expanded')).toBe('false');
  expect(fold().textContent).toBe('Other posts of this job3');
  expect(screen.queryByRole('button', { name: /^Not this job/ })).toBeNull();
  openRows();
  expect(rows()).toHaveLength(3);
  first.unmount();
  const second = await open(job(done(), 2));
  expect(fold().getAttribute('aria-expanded')).toBe('true');
  wait();
  openRows();
  second.unmount();
  await open(job(done()));
  expect(fold().getAttribute('aria-expanded')).toBe('false');
});

it('a double click on the fold toggles once; keys are never held', async () => {
  await open(job(done()));
  fireEvent.click(fold(), { detail: 1 });
  fireEvent.click(fold(), { detail: 2 });
  expect(fold().getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(fold(), { detail: 0 });
  fireEvent.click(fold(), { detail: 0 });
  expect(fold().getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(fold(), { detail: 0 });
  expect(fold().getAttribute('aria-expanded')).toBe('false');
  wait();
  fireEvent.click(fold(), { detail: 0 });
  fireEvent.click(fold(), { detail: 1 }); // the key press armed nothing
  fireEvent.click(fold(), { detail: 0 });
  expect(fold().getAttribute('aria-expanded')).toBe('true');
});

it("rows: the employer's post with its tag; a title when there is one; links open in a new tab; a non-web URL is not a link", async () => {
  await open(job(done([...ITEMS, post('j', 'Bad', null, false, ['java', 'script:alert(1)'].join(''))])));
  openRows();
  const [ashby, freehire, indeed, bad] = rows() as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  expect(within(ashby).getByText("Employer's site").className).toContain('bg-muted');
  expect(within(freehire).queryByText("Employer's site")).toBeNull();
  expect(within(freehire).getByText('Staff Engineer').className).toContain('text-muted-foreground');
  expect(indeed.textContent).toContain(HOSTILE);
  const link = within(ashby).getByRole('link', { name: 'Ashby' });
  expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['https://a.example/1', '_blank', 'noopener noreferrer']);
  expect(within(bad).queryByRole('link')).toBeNull();
  expect(bad.textContent).toBe('Bad');
  expect(x('Ashby').getAttribute('title')).toBe('Not this job');
});

it('×: the row says removed with Undo focused, the count drops, the height holds, PATCH; Undo brings it back with focus on ×', async () => {
  await open(job(done()));
  openRows();
  const li = rows()[1]!;
  li.getBoundingClientRect = () => ({ height: 57 }) as DOMRect;
  fireEvent.click(x('freehire.dev'), { detail: 1 });
  expect(within(li).getByRole('status').textContent).toBe('freehire.dev removed.');
  expect(document.activeElement).toBe(undo('freehire.dev'));
  expect(li.style.minHeight).toBe('57px');
  expect(fold().textContent).toBe('Other posts of this job2');
  await waitFor(() => expect(patches).toEqual([{ urlKey: 'f', removed: true }]));
  wait();
  fireEvent.click(undo('freehire.dev'), { detail: 1 });
  expect(document.activeElement).toBe(x('freehire.dev'));
  expect(li.style.minHeight).toBe('');
  expect(fold().textContent).toBe('Other posts of this job3');
  await waitFor(() => expect(patches.at(-1)).toEqual({ urlKey: 'f', removed: false }));
});

it('a removed post the server no longer sends keeps its place; all removed still lists them, through a later search too', async () => {
  const first = await open(job(done([ITEMS[0]!, ITEMS[1]!])));
  openRows();
  wait();
  fireEvent.click(x('freehire.dev'), { detail: 1 });
  await settle();
  first.unmount();
  const second = await open(job(done([ITEMS[0]!])));
  expect(rows().map((li) => li.textContent)).toEqual([expect.stringContaining('Ashby'), 'freehire.dev removed.Undo']);
  wait();
  fireEvent.click(x('Ashby'), { detail: 1 });
  await settle();
  second.unmount();
  const third = await open(job(done([])));
  expect(rows()).toHaveLength(2);
  expect(fold().textContent).toBe('Other posts of this job0');
  third.unmount();
  await open(job({ state: 'loading', items: [] }));
  expect(fold().textContent).toBe('Other posts of this job0');
  expect(rows()).toHaveLength(2);
  expect(undo('Ashby')).toBeTruthy();
});

it('the last post taken off: the read says not searched, and the removed row keeps its place and its Undo', async () => {
  let reads = 0;
  server.use(http.get('*/api/jobs/:id', ({ params }) => { reads++; return HttpResponse.json({ ...served, id: Number(params.id) }); }));
  await open(job(done([ITEMS[0]!])));
  const opened = reads;
  openRows();
  served = job({ state: 'not-searched', items: [] } as View); // the × took the only post off, so the next read has nothing to show
  wait();
  fireEvent.click(x('Ashby'), { detail: 1 });
  await waitFor(() => expect(reads).toBeGreaterThan(opened)); // the row is here before the read lands: wait for the read itself
  expect(screen.queryByText('Other posts of this job')).toBeTruthy(); // the section is still here, with its row
  expect(rows().map((li) => li.textContent)).toEqual(['Ashby removed.Undo']);
  expect(fold().textContent).toBe('Other posts of this job0');
});

it('a press on Undo or × within 350 ms of the one before does nothing, by pointer or key; after 350 ms it works', async () => {
  await open(job(done()));
  openRows();
  fireEvent.click(x('Ashby'), { detail: 1 });
  fireEvent.click(undo('Ashby'), { detail: 1 });
  fireEvent.click(undo('Ashby'), { detail: 0 });
  wait(349);
  fireEvent.click(undo('Ashby'), { detail: 0 });
  expect(rowRemoved('Ashby')).toBe(true);
  wait(1);
  fireEvent.click(undo('Ashby'), { detail: 0 });
  expect(rowRemoved('Ashby')).toBe(false);
  fireEvent.click(x('Ashby'), { detail: 1 });
  fireEvent.click(x('Ashby'), { detail: 0 });
  expect(rowRemoved('Ashby')).toBe(false);
  fireEvent.click(x('freehire.dev'), { detail: 1 }); // another row is its own
  expect(rowRemoved('freehire.dev')).toBe(true);
  wait();
  fireEvent.click(x('Ashby'), { detail: 0 });
  expect(rowRemoved('Ashby')).toBe(true);
  await settle();
});

it("Different job names the link's own title and company, not the open job's", async () => {
  const link: OtherPost = { ...post('l', 'LinkedIn', 'Staff Engineer'), folded: { jobId: 9, at: '2026-12-20T12:00:00.000Z' } };
  server.use(http.post('*/api/jobs/9/unfold', () => HttpResponse.json({ eventId: 1 })));
  served = job(done([link]));
  const client = testQueryClient();
  render(<QueryClientProvider client={client}><DetailSheet id={served.id} onClose={vi.fn()} /></QueryClientProvider>);
  await openTab(/^(Job p|P)ost$/);
  client.setQueryData(['jobs'], { jobs: [], folded: [{ jobId: 9, company: 'Agency', title: 'Role 101', url: link.url }] });
  openRows();
  fireEvent.click(screen.getByRole('button', { name: 'Different job: LinkedIn' }), { detail: 1 });
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(copy.folded.own('Role 101, Agency'), expect.anything()));
});

it('when a folded row leaves, the row that moves up takes no press for 350 ms', async () => {
  const link: OtherPost = { ...post('l', 'LinkedIn'), folded: { jobId: 9, at: '2026-12-20T12:00:00.000Z' } };
  server.use(http.post('*/api/jobs/9/unfold', () => { served = job(done()); return HttpResponse.json({ eventId: 1 }); }));
  await open(job(done([link, ...ITEMS])));
  openRows();
  fireEvent.click(screen.getByRole('button', { name: 'Different job: LinkedIn' }), { detail: 1 });
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Different job: LinkedIn' })).toBeNull());
  fireEvent.click(x('Ashby'), { detail: 1 });
  expect(rowRemoved('Ashby')).toBe(false);
  press(() => x('Ashby'));
  expect(rowRemoved('Ashby')).toBe(true);
  await settle();
});

it('the first press on a fresh load works, and a refetch that redraws the rows arms nothing', async () => {
  await open(job(done()));
  openRows(); // no time has passed since the load
  fireEvent.click(x('Ashby'), { detail: 1 });
  await settle(); // the PATCH's refetch
  fireEvent.click(x('Indeed'), { detail: 1 });
  expect(rowRemoved('Indeed')).toBe(true);
  await settle();
});

it("a failed × puts its row back and leaves the others; focus stays in the row", async () => {
  await open(job(done()));
  openRows();
  answer = 'hold';
  fireEvent.click(x('Ashby'), { detail: 1 });
  fireEvent.click(x('freehire.dev'), { detail: 1 });
  undo('Ashby').focus();
  await waitFor(() => expect(held).toHaveLength(1));
  answer = 'ok';
  await act(async () => held[0]!(500));
  await waitFor(() => expect(rowRemoved('Ashby')).toBe(false));
  expect(document.activeElement).toBe(x('Ashby'));
  expect(rowRemoved('freehire.dev')).toBe(true);
  await waitFor(() => expect(patches).toHaveLength(2));
});

it('a failed × whose row does not have focus does not take it', async () => {
  await open(job(done()));
  openRows();
  answer = 'fail';
  fireEvent.click(x('Ashby'), { detail: 1 });
  fold().focus();
  await waitFor(() => expect(rowRemoved('Ashby')).toBe(false));
  expect(document.activeElement).toBe(fold());
});

it('a refused Undo reads the job again, and a row the server no longer lists does not come back', async () => {
  const first = await open(job(done()));
  openRows();
  fireEvent.click(x('Ashby'), { detail: 1 });
  await settle();
  answer = 'hold';
  wait();
  fireEvent.click(undo('Ashby'), { detail: 1 });
  await waitFor(() => expect(held).toHaveLength(1));
  served = job(done(ITEMS.slice(1))); // the server's answer took it off
  await act(async () => held[0]!(409));
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(screen.queryByRole('button', { name: /Ashby/ })).toBeNull();
  first.unmount();
  await open(job(done(ITEMS.slice(1))));
  expect(rows()).toHaveLength(2);
});

it('a refused × reads the job again: its row goes when the server no longer lists it, and the others stay', async () => {
  await open(job(done()));
  openRows();
  answer = 'hold';
  fireEvent.click(x('Ashby'), { detail: 1 });
  await waitFor(() => expect(held).toHaveLength(1));
  served = job(done(ITEMS.slice(1)));
  await act(async () => held[0]!(404));
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(screen.queryByRole('button', { name: /Ashby/ })).toBeNull();
  expect(x('freehire.dev')).toBeTruthy();
});

it.each([['a 500', () => reply(500)], ['no answer', () => HttpResponse.error()]])('an Undo that gets %s keeps the row removed, with Undo, and the others stay', async (_, failed) => {
  await open(job(done()));
  openRows();
  fireEvent.click(x('Ashby'), { detail: 1 });
  fireEvent.click(x('freehire.dev'), { detail: 1 });
  await settle();
  served = job(done([ITEMS[2]!, post('n', 'Lever')])); // the next read: both off, one new
  server.use(http.patch('*/api/jobs/:id/posts', failed));
  wait();
  fireEvent.click(undo('Ashby'), { detail: 1 });
  expect(rowRemoved('Ashby')).toBe(false);
  await waitFor(() => expect(rowRemoved('Ashby')).toBe(true));
  await settle();
  expect(document.activeElement).toBe(undo('Ashby'));
  expect(rows()).toHaveLength(4); // read again
  expect(rowRemoved('freehire.dev')).toBe(true);
});

it('after a refused Undo, a × that fails puts the row back as shown', async () => {
  await open(job(done()));
  openRows();
  fireEvent.click(x('Ashby'), { detail: 1 });
  await settle();
  answer = 'hold';
  wait();
  fireEvent.click(undo('Ashby'), { detail: 1 });
  await waitFor(() => expect(held).toHaveLength(1));
  await act(async () => held[0]!(409));
  await settle();
  answer = 'fail';
  wait();
  fireEvent.click(x('Ashby'), { detail: 1 });
  await settle();
  expect(rowRemoved('Ashby')).toBe(false);
});

it('Undo waits for its × to be answered, and both failing leaves the row as the server has it', async () => {
  await open(job(done()));
  openRows();
  answer = 'hold';
  fireEvent.click(x('Ashby'), { detail: 1 });
  wait();
  fireEvent.click(undo('Ashby'), { detail: 1 });
  await settle();
  expect(patches).toEqual([{ urlKey: 'a', removed: true }]);
  await act(async () => held[0]!(500));
  await waitFor(() => expect(held).toHaveLength(2));
  await act(async () => held[1]!(500));
  await settle();
  expect(rowRemoved('Ashby')).toBe(false);
});

/** Presses the row's button, 350 ms after the press before. */
const press = (button: () => HTMLElement) => { wait(); fireEvent.click(button(), { detail: 1 }); };
/** Answers the held write `i` once it is out. */
const release = async (i: number, status: number) => {
  await waitFor(() => expect(held.length).toBeGreaterThan(i));
  await act(async () => held[i]!(status));
  await settle();
};
/** The sheet on job 1 under one client, so another job can be opened and this one again. */
const openSwitching = async () => {
  served = job(done());
  const client = testQueryClient(true);
  const ui = (id: number) => <QueryClientProvider client={client}><DetailSheet id={id} onClose={vi.fn()} /></QueryClientProvider>;
  const r = render(ui(1));
  await openTab(/^(Job p|P)ost$/);
  openRows();
  return async (id: number) => {
    r.rerender(ui(id));
    await openTab(/^(Job p|P)ost$/);
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
  };
};

it.each([[200, 200, true], [500, 200, true], [200, 500, false], [500, 500, false]])(
  'a failed × leaves its row to the Undo and × queued behind it (answered %s, %s)', async (second, third, shown) => {
    await open(job(done()));
    openRows();
    answer = 'hold';
    press(() => x('Ashby'));
    press(() => undo('Ashby'));
    press(() => x('Ashby'));
    await release(0, 500);
    expect(rowRemoved('Ashby')).toBe(true);
    await release(1, second);
    expect(rowRemoved('Ashby')).toBe(true);
    await release(2, third);
    // A failed last × goes back to what the server last took: nothing here ever took a removal.
    expect(rowRemoved('Ashby')).toBe(third === 200 ? true : shown);
  });

it('a refused Undo leaves its row to the × queued behind it', async () => {
  await open(job(done()));
  openRows();
  press(() => x('Ashby'));
  await settle();
  answer = 'hold';
  press(() => undo('Ashby'));
  press(() => x('Ashby'));
  served = job(done(ITEMS.slice(1)));
  await release(0, 409);
  await release(1, 200);
  expect(rowRemoved('Ashby')).toBe(true);
  expect(rows()).toHaveLength(3);
});

it('a × pressed while a refused Undo re-reads the job keeps its row and Undo', async () => {
  await open(job(done()));
  openRows();
  press(() => x('Ashby'));
  await settle();
  let read: () => void = () => undefined;
  let reading = false;
  server.use(http.get('*/api/jobs/:id', async () => {
    reading = true;
    await new Promise<void>((r) => { read = r; });
    return HttpResponse.json(job(done(ITEMS.slice(1))));
  }));
  answer = 'hold';
  press(() => undo('Ashby'));
  await release(0, 409);
  await waitFor(() => expect(reading).toBe(true));
  answer = 'ok';
  press(() => x('Ashby'));
  await settle();
  expect(patches).toHaveLength(3);
  await act(async () => read());
  await settle();
  expect(rowRemoved('Ashby')).toBe(true);
});

it("another row's queued write does not hold back a failed row", async () => {
  await open(job(done()));
  openRows();
  answer = 'hold';
  press(() => x('Ashby'));
  press(() => x('freehire.dev'));
  await release(0, 500);
  expect(rowRemoved('Ashby')).toBe(false);
  expect(rowRemoved('freehire.dev')).toBe(true);
});

it.each([[500, false], [200, true]])('a job opened again sees the writes still out from before (the last answered %s)', async (last, removed) => {
  const show = await openSwitching();
  answer = 'hold';
  press(() => x('Ashby'));
  await show(2);
  await show(1);
  press(() => undo('Ashby'));
  press(() => x('Ashby'));
  await release(0, 500);
  expect(rowRemoved('Ashby')).toBe(true);
  await release(1, 500);
  await release(2, last);
  expect(rowRemoved('Ashby')).toBe(removed);
});

it("the same link's write on another job does not hold back this job's failed row", async () => {
  const show = await openSwitching();
  answer = 'hold';
  press(() => x('Ashby'));
  await show(2);
  press(() => x('Ashby'));
  await release(0, 500);
  await release(1, 200);
  await show(1);
  expect(rowRemoved('Ashby')).toBe(false);
});

/** A scroller 500 px tall over 800 px of page, the open rows 200 px more, the heading 600 px down; the browser never scrolls past the end. */
function layout() {
  const scroller = document.querySelector<HTMLElement>('[data-job-scroll]')!;
  const section = document.querySelector<HTMLElement>('[data-other-posts]')!;
  const height = () => (fold().getAttribute('aria-expanded') === 'true' ? 300 : 100);
  Object.defineProperty(section, 'offsetHeight', { get: () => Math.max(height(), parseFloat(section.style.minHeight) || 0) });
  let top = 0;
  const clamp = (v: number) => Math.min(v, Math.max(0, 600 + section.offsetHeight - 500));
  Object.defineProperty(scroller, 'scrollTop', { get: () => (top = clamp(top)), set: (v: number) => { top = clamp(v); } });
  heading().getBoundingClientRect = () => ({ top: 600 - scroller.scrollTop }) as DOMRect;
  return { scroller, section };
}

it('folding at the end of the page keeps the heading where it was, holding the height until the next fold', async () => {
  await open(job(done()));
  openRows();
  const { scroller, section } = layout();
  scroller.scrollTop = 400;
  wait();
  openRows(); // fold
  expect(heading().getBoundingClientRect().top).toBe(200);
  expect(section.style.minHeight).toBe('300px');
  wait();
  openRows(); // open again
  expect(section.style.minHeight).toBe('');
  expect(heading().getBoundingClientRect().top).toBe(200);
});

it('folding where the page can still scroll holds no height', async () => {
  await open(job(done()));
  openRows();
  const { scroller, section } = layout();
  scroller.scrollTop = 100;
  wait();
  openRows();
  expect(heading().getBoundingClientRect().top).toBe(500);
  expect(section.style.minHeight).toBe('');
});

it('a heading that moved while the page can still scroll is scrolled back, with no height held', async () => {
  await open(job(done()));
  openRows();
  const { scroller, section } = layout();
  scroller.scrollTop = 100;
  heading().getBoundingClientRect = () => ({ top: 600 - scroller.scrollTop + (fold().getAttribute('aria-expanded') === 'true' ? 0 : 40) }) as DOMRect;
  wait();
  openRows();
  expect(scroller.scrollTop).toBe(140);
  expect(section.style.minHeight).toBe('');
});
