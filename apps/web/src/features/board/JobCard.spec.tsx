import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { copy, localDay } from '@jh/shared';
import { job, POSTED_BY, posterStates, renderWithClient } from '../../test/fixtures';
import { JobCard } from './JobCard';

const view = (j: ReturnType<typeof job>, onOpen = vi.fn(), draggable = true) => {
  renderWithClient(<JobCard job={j} today={localDay()} onOpen={onOpen} draggable={draggable} />);
  return onOpen;
};

describe('JobCard', () => {
  // The tile's word (ui-spec): "yours" only when all six criteria are rated, nothing otherwise; no "fit" word at all. The last arm
  // is the control: an overall-only rating makes the score all yours (scoreYours), yet with nothing rated the tile carries no word.
  it('your scores: some criteria rated carries no word with "<n> of 6 rated by you"; all six rated reads "yours" with no badge; none rated and an overall-only job carry no word', () => {
    view(job(1, { score: 5.2, ratedByYou: 2 }));
    expect(screen.getByTestId('score').textContent).toBe('5.2');
    expect(screen.getByText('2 of 6 rated by you')).toBeTruthy();
    cleanup();
    view(job(2, { score: 4.8, ratedByYou: 6, scoreYours: true }));
    expect(screen.getByTestId('score').textContent).toBe('4.8yours');
    expect(screen.queryByText(/rated by you/)).toBeNull();
    cleanup();
    view(job(3, { score: 6 }));
    expect(screen.getByTestId('score').textContent).toBe('6.0'); // nothing rated: no word, and specifically not "fit"
    expect(screen.queryByText(/rated by you/)).toBeNull();
    cleanup();
    view(job(4, { score: 5.5, ratedByYou: 0, scoreYours: true })); // the score is all yours; nothing is rated
    expect(screen.getByTestId('score').textContent).toBe('5.5');
  });

  it('the x on a Woke badge posts that job\'s id and does not open the card', async () => {
    const seen: unknown[] = [];
    server.use(http.post('*/api/jobs/wake-seen', async ({ request }) => { seen.push(await request.json()); return HttpResponse.json({ marked: 1 }, { status: 201 }); }));
    const onOpen = view(job(5, { wokeAt: new Date().toISOString() }));
    fireEvent.click(screen.getByRole('button', { name: copy.wokeDismiss.aria }));
    await waitFor(() => expect(seen).toEqual([{ ids: [5] }]));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a new job carries a New chip beside the company, outside its text; a viewed one has none', () => {
    view(job(1, { isNew: true }));
    expect(screen.getByText('New')).toBeTruthy();
    expect(screen.getByText('Co1').textContent).toBe('Co1');
    cleanup();
    view(job(2, { isNew: false }));
    expect(screen.queryByText('New')).toBeNull();
  });

  it('a woken job carries a Woke badge with a clock; a job that has not woken has none', () => {
    view(job(1, { wokeAt: new Date().toISOString() }));
    expect(screen.getByText('Woke')).toBeTruthy();
    expect(document.querySelector('svg.lucide-clock')).toBeTruthy();
    cleanup();
    view(job(2));
    expect(screen.queryByText(/Woke/)).toBeNull();
  });

  it('a job with no company yet shows its link (host and path) in place of the name', () => {
    view(job(1, { company: null, title: null, score: null, url: 'https://boards.example.com/acme/jobs/9' }));
    expect(screen.getByText('boards.example.com/acme/jobs/9')).toBeTruthy();
  });

  it('only a client not named by research adds the posters: a post whose own company reads "Client not named" shows just that', () => {
    view(job(1, { company: copy.clientNotNamed, companySource: 'post', via: ['Ladders'] }));
    expect(screen.getByText(copy.clientNotNamed)).toBeTruthy();
    expect(screen.queryByText(/· via/)).toBeNull();
  });

  it('a no-client job via a poster shows its full label on one hover-titled line', () => {
    view(job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'] }));
    const el = screen.getByText(`${copy.clientNotNamed} · posted by Ladders`);
    expect(el.getAttribute('title')).toBe(`${copy.clientNotNamed} · posted by Ladders`);
    expect(el.classList.contains('truncate')).toBe(true);
  });

  it.each(posterStates)('F2: a Ladders post with no client %s reads "posted by" its chain, never "Ladders"', (_l, o) => {
    view(job(1, o));
    const el = screen.getByText(POSTED_BY);
    expect(el.getAttribute('title')).toBe(POSTED_BY);
    expect(screen.queryByText('Ladders')).toBeNull();
  });

  it('F2 control: a found client via a poster reads its plain name', () => {
    view(job(1, { company: 'Turing', companySource: 'client', via: ['Ladders'] }));
    expect(screen.getByText('Turing')).toBeTruthy();
    expect(screen.queryByText(/posted by/)).toBeNull();
  });

  it('a named job shows its company, not its link', () => {
    view(job(1, { url: 'https://boards.example.com/acme/jobs/9' }));
    expect(screen.getByText('Co1')).toBeTruthy();
    expect(screen.queryByText(/boards\.example\.com/)).toBeNull();
  });

  it('says which of place and pay is missing', () => {
    view(job(1, { location: null, workMode: null, salary: null, salaryShort: null }));
    expect(screen.getByText('Location not listed')).toBeTruthy();
    expect(screen.getByText('Pay not listed')).toBeTruthy();
  });

  it('shows pay, which never splits, and place, the marks it has, and no button where it was given no way to chat', () => {
    view(job(1, { salaryShort: '$180K', workMode: 'Remote', location: 'Remote', dealbreakerHit: true }));
    expect(screen.getByText('$180K').className).toContain('truncate'); // one line
    expect(screen.getByText('Remote')).toBeTruthy();
    expect(screen.getByText('Dealbreaker')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a pay longer than the card ends in an ellipsis, with all of it in the tooltip', () => {
    const long = 'Senior (L4); $200-260k + equity; a long note on the offer';
    view(job(1, { salaryShort: long }));
    expect(screen.getByText(long).className).toContain('truncate');
    expect(screen.getByText(long).title).toBe(long);
  });

  it('the "No profile yet" tooltip follows the noProfile flag, not the score state', () => {
    renderWithClient(<JobCard job={job(1, { score: null })} today={localDay()} onOpen={vi.fn()} draggable noProfile />);
    expect(screen.getByTestId('score').getAttribute('title')).toBe('No profile yet');
  });

  it('a scored job keeps its score tooltip while the profile is empty', () => {
    renderWithClient(<JobCard job={job(1, { score: 7 })} today={localDay()} onOpen={vi.fn()} draggable noProfile />);
    expect(screen.getByTestId('score').getAttribute('title')).not.toBe('No profile yet');
  });

  it('a no-score job with a profile (failed score run) does not say "No profile yet"', () => {
    view(job(1, { score: null }));
    expect(screen.getByTestId('score').getAttribute('title')).not.toBe('No profile yet');
  });

  it('a scored job past Ingested with a failed re-run keeps its score on the tile', () => {
    renderWithClient(<JobCard job={job(1, { status: 'applied', score: 7, error: { run: 'research', kind: 'ai_quota', message: 'x' } })} today={localDay()} onOpen={vi.fn()} draggable />);
    expect(screen.getByTestId('score').textContent).toContain('7.0');
    expect(screen.getByTestId('score').getAttribute('title')).not.toBe("Couldn't read this post");
  });

  it('click opens; the grab cursor follows the draggable prop', () => {
    const onOpen = view(job(9), undefined, false);
    const card = screen.getByRole('article');
    expect(card.className).not.toContain('cursor-grab');
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith(9);
  });

  it('draggable true shows the grab cursor', () => {
    view(job(9));
    expect(screen.getByRole('article').className).toContain('cursor-grab');
  });

  it('Enter on the focused card opens it', () => {
    const onOpen = view(job(9));
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith(9);
  });

  it('other keys, and Enter bubbling from an inner button, do not open it', () => {
    const onOpen = view(job(9, { stale: true }));
    fireEvent.keyDown(screen.getByRole('article'), { key: ' ' });
    fireEvent.keyDown(screen.getByRole('button', { name: copy.staleOk.aria }), { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a card mid re-run keeps its score and says the step; a failed one says which run failed, in amber, the why on hover', () => {
    view(job(1, { status: 'applied', score: 8, progress: { step: 4, label: 'Scoring fit' } }));
    expect(screen.getByTestId('score').textContent).toContain('8.0');
    expect(screen.getByText('Scoring fit, step 4 of 4')).toBeTruthy();
    cleanup();
    view(job(1, { status: 'applied', error: { run: 'research', kind: 'unknown', message: 'boom' } }));
    expect(screen.getByTestId('score').textContent).not.toBe('!');
    const said = screen.getByText('Research failed');
    expect([said.className.includes('text-mid'), said.getAttribute('title')]).toEqual([true, 'Research failed. boom']);
  });
});

describe('JobCard follow-up and clients', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 12));
  });
  afterEach(() => vi.useRealTimers());

  it('says how late a follow-up is, in amber, and nothing of one without a date', () => {
    view(job(1, { status: 'applied', followUpOn: '2026-11-20' }));
    expect(screen.getByText('2 days overdue').className).toMatch(/text-mid/);
    cleanup();
    view(job(1, { status: 'applied' }));
    expect(screen.queryByText(/overdue|^Follow up /)).toBeNull();
  });

  it('a client not named reads "Client not named · posted by <poster>"; a search-found client reads its plain name', () => {
    const { unmount } = renderWithClient(<JobCard job={job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'] })} today={localDay()} onOpen={() => undefined} draggable />);
    expect(screen.getByText('Client not named · posted by Ladders')).toBeTruthy();
    unmount();
    renderWithClient(<JobCard job={job(1, { company: 'Turing', companySource: 'client', via: ['Ladders'] })} today={localDay()} onOpen={() => undefined} draggable />);
    expect(screen.getByText('Turing')).toBeTruthy();
    expect(screen.queryByText(/via/)).toBeNull();
  });

  // I7: the stale mark's x is inside the card, which opens on click and Enter and starts a drag on pointerdown.
  it('the stale x does not open the card, by click, pointerdown or Enter', () => {
    server.use(http.post('*/api/jobs/stale-ok', () => HttpResponse.json({ ids: [1] })));
    const onOpen = view(job(1, { stale: true }));
    const x = screen.getByRole('button', { name: copy.staleOk.aria });
    fireEvent.pointerDown(x);
    fireEvent.click(x);
    fireEvent.keyDown(x, { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
  });
});
