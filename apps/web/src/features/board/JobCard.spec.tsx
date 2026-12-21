import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { copy } from '@jh/shared';
import { job, POSTED_BY, posterStates, renderWithClient } from '../../test/fixtures';
import { JobCard } from './JobCard';

const view = (j: ReturnType<typeof job>, onOpen = vi.fn(), draggable = true) => {
  renderWithClient(<JobCard job={j} onOpen={onOpen} draggable={draggable} />);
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

  // As the meta line: an Initialized card being read or failed shows neither; once on the board, a working card keeps both.
  it.each([
    ['being read', { status: 'initialized', progress: { step: 1, label: 'Reading' } }, false],
    ['whose read failed', { status: 'initialized', error: { run: 'read', kind: 'unknown', message: 'x' } }, false],
    ['re-scoring in the Inbox', { status: 'ingested', progress: { step: 4, label: 'Scoring fit' } }, true],
  ] as const)('a card %s: the rated badge shows as the meta line does', (_n, o, shown) => {
    view(job(1, { score: 5.2, ratedByYou: 2, salaryShort: '$1/yr', ...o } as never));
    expect([!!screen.queryByText('$1/yr'), !!screen.queryByText('2 of 6 rated by you')]).toEqual([shown, shown]);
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

  it('a woken job carries a Woke badge with a clock and its meta line says when it Woke; a job that has not woken has neither', () => {
    view(job(1, { wokeAt: new Date().toISOString() }));
    expect(screen.getByText('Woke')).toBeTruthy();
    expect(document.querySelector('svg.lucide-clock')).toBeTruthy();
    expect(screen.getByText('Woke today')).toBeTruthy();
    cleanup();
    view(job(2));
    expect(screen.queryByText(/Woke/)).toBeNull();
    expect(document.querySelector('svg.lucide-clock')).toBeNull();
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

  it('a no-client job via a poster shows its full label in a wrapping, hover-titled element', () => {
    view(job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'] }));
    const el = screen.getByText(`${copy.clientNotNamed} · posted by Ladders`);
    expect(el.getAttribute('title')).toBe(`${copy.clientNotNamed} · posted by Ladders`);
    expect(el.classList.contains('truncate')).toBe(false);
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

  it('says which of location and salary is missing', () => {
    view(job(1, { location: null, salary: null, salaryShort: null }));
    expect(screen.getByText('Location not listed')).toBeTruthy();
    expect(screen.getByText('Salary not listed')).toBeTruthy();
  });

  it('shows days in status, next round, outcome, stale and dealbreaker badges', () => {
    view(job(1, { status: 'done', statusChangedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), outcome: 'Rejected', stale: true, dealbreakerHit: true, nextRound: { n: 2, kind: 'Technical', scheduledAt: '2026-11-24T13:00:00.000Z' } }));
    expect(screen.getByText('3 days in Done')).toBeTruthy();
    expect(screen.getByText('Rejected')).toBeTruthy();
    expect(screen.getByText('score stale')).toBeTruthy();
    expect(screen.getByText('Dealbreaker')).toBeTruthy();
    expect(screen.getByText(/Technical/)).toBeTruthy();
  });

  it('the "No profile yet" tooltip follows the noProfile flag, not the score state', () => {
    renderWithClient(<JobCard job={job(1, { score: null })} onOpen={vi.fn()} draggable noProfile />);
    expect(screen.getByTestId('score').getAttribute('title')).toBe('No profile yet');
  });

  it('a scored job keeps its score tooltip while the profile is empty', () => {
    renderWithClient(<JobCard job={job(1, { score: 7 })} onOpen={vi.fn()} draggable noProfile />);
    expect(screen.getByTestId('score').getAttribute('title')).not.toBe('No profile yet');
  });

  it('a no-score job with a profile (failed score run) does not say "No profile yet"', () => {
    view(job(1, { score: null }));
    expect(screen.getByTestId('score').getAttribute('title')).not.toBe('No profile yet');
  });

  it('a scored job past Ingested with a failed re-run keeps its score on the tile', () => {
    renderWithClient(<JobCard job={job(1, { status: 'applied', score: 7, error: { run: 'research', kind: 'ai_quota', message: 'x' } })} onOpen={vi.fn()} draggable />);
    expect(screen.getByTestId('score').textContent).toContain('7.0');
    expect(screen.getByTestId('score').getAttribute('title')).not.toBe("Couldn't read this post");
  });

  it('an Initialized job whose read failed shows the failed tile', () => {
    renderWithClient(<JobCard job={job(1, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'x' } })} onOpen={vi.fn()} draggable={false} />);
    expect(screen.getByTestId('score').getAttribute('title')).toBe("Couldn't read this post");
  });

  it('omits optional badges when absent', () => {
    view(job(1));
    for (const t of ['score stale', 'Dealbreaker', 'Rejected']) expect(screen.queryByText(t)).toBeNull();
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
    const onOpen = view(job(9, { status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } }));
    fireEvent.keyDown(screen.getByRole('article'), { key: ' ' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Retry' }), { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a past-Ingested card mid re-run keeps its score and meta and adds the step', () => {
    view(job(1, { status: 'applied', score: 8, progress: { step: 4, label: 'Scoring fit' } }));
    expect(screen.getByTestId('score').textContent).toContain('8.0');
    expect(screen.getByText('Step 4 of 4: Scoring fit')).toBeTruthy();
    expect(screen.getByText(/ in Applied$/)).toBeTruthy();
  });

  it('a past-Ingested card with a failed re-run keeps its tile and shows the run-specific copy and Retry only', () => {
    view(job(1, { status: 'applied', error: { run: 'research', kind: 'unknown', message: 'boom' } }));
    expect(screen.getByTestId('score').textContent).not.toBe('!');
    expect(screen.getByText('Research failed: boom')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Give PDF or text' })).toBeNull();
  });

  it('a site_blocked card offers Give PDF or text but no Retry, which would fail the same way', () => {
    view(job(1, { status: 'initialized', score: null, error: { run: 'read', kind: 'site_blocked', message: 'x' } }));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Give PDF or text' })).toBeTruthy();
  });

  it('a linkedin_login card shows its message with Retry and Give PDF or text', () => {
    view(job(1, { status: 'initialized', score: null, error: { run: 'read', kind: 'linkedin_login', message: copy.errorMessage('linkedin_login') } }));
    expect(screen.getByText(/Integrations, then Retry/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Give PDF or text' })).toBeTruthy();
  });

  it('the Retry row wraps, so Give PDF or text drops below Retry in a narrow column instead of being clipped', () => {
    // jsdom cannot lay out: at a 184 px column the two buttons need 196 px on one line (measured in Chrome, walk-3 re-review).
    view(job(1, { status: 'initialized', score: null, error: { run: 'read', kind: 'unknown', message: 'boom' } }));
    expect(screen.getByRole('button', { name: 'Retry' }).parentElement!.className.split(' ')).toContain('flex-wrap');
  });

  it('ingesting card shows progress and no meta', () => {
    view(job(1, { status: 'initialized', score: null, progress: { step: 3, label: 'Researching company' } }));
    expect(screen.getByText('Step 3 of 4: Researching company')).toBeTruthy();
    expect(screen.queryByText(/not listed/i)).toBeNull();
  });
});

describe('JobCard follow-up badge', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 22, 12));
  });
  afterEach(() => vi.useRealTimers());

  it('shows the follow-up day, red when overdue, and nothing without one', () => {
    const { unmount } = renderWithClient(<JobCard job={job(1, { status: 'applied', followUpOn: '2026-11-20' })} onOpen={() => undefined} draggable />);
    expect(screen.getByText('Follow up Nov 20').className).toMatch(/text-lo/);
    unmount();
    renderWithClient(<JobCard job={job(1, { status: 'applied' })} onOpen={() => undefined} draggable />);
    expect(screen.queryByText(/^Follow up /)).toBeNull();
  });

  it('a client not named reads "Client not named · posted by <poster>"; a search-found client reads its plain name', () => {
    const { unmount } = renderWithClient(<JobCard job={job(1, { company: copy.clientNotNamed, companySource: 'notNamed', via: ['Ladders'] })} onOpen={() => undefined} draggable />);
    expect(screen.getByText('Client not named · posted by Ladders')).toBeTruthy();
    unmount();
    renderWithClient(<JobCard job={job(1, { company: 'Turing', companySource: 'client', via: ['Ladders'] })} onOpen={() => undefined} draggable />);
    expect(screen.getByText('Turing')).toBeTruthy();
    expect(screen.queryByText(/via/)).toBeNull();
  });

  describe('a job added by hand', () => {
    const hand = (o: Partial<ReturnType<typeof job>> = {}) => job(1, { byHand: true, score: null, ...o });
    it('says so, offers Score it, and the tile reads "no score"', () => {
      view(hand());
      expect(screen.getByText('Added by hand')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Score it' }).className).toMatch(/(^|\s)underline(\s|$)/); // the link variant underlines only on hover
      expect(screen.getByText(/No score yet\./)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Score it' })).toBeTruthy();
      expect(screen.getByTestId('score').textContent).toBe('-no score');
    });
    it('Score it posts a score run and does not open the card', async () => {
      const posts: unknown[] = [];
      server.use(http.post('*/api/jobs/1/run', async ({ request }) => { posts.push(await request.json()); return HttpResponse.json({}); }));
      const onOpen = view(hand());
      fireEvent.click(screen.getByRole('button', { name: 'Score it' }));
      await waitFor(() => expect(posts).toEqual([{ kind: 'score' }]));
      expect(onOpen).not.toHaveBeenCalled();
    });
    it('Score it pressed twice while the run is held posts once', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      let posts = 0;
      server.use(http.post('*/api/jobs/1/run', async () => { posts++; await held; return HttpResponse.json({}); }));
      view(hand());
      fireEvent.click(screen.getByRole('button', { name: 'Score it' }));
      // Waits on the post, not on the button: with the guard gone the second press must still happen, and fail on the count.
      await waitFor(() => expect(posts).toBe(1));
      fireEvent.click(screen.getByRole('button', { name: 'Score it' }));
      release();
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(posts).toBe(1);
    });
    it.each([
      ['scored', { score: 7 }],
      ['working', { progress: { step: 1, label: 'Reading' } }],
      ['failed', { error: { run: 'score', kind: 'unknown', message: 'x' } }],
    ] as const)('a %s hand job has no hand line', (_l, o) => {
      view(hand(o as never));
      expect(screen.queryByText('Added by hand')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Score it' })).toBeNull();
    });
    it('with no profile it points to the profile and has no Score it', () => {
      renderWithClient(<JobCard job={hand()} onOpen={() => undefined} draggable noProfile />);
      expect(screen.getByText('No score yet: set up your profile.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Score it' })).toBeNull();
    });
    it('a job read from a link has no hand line', () => {
      view(job(1, { byHand: false, score: null }));
      expect(screen.queryByText('Added by hand')).toBeNull();
    });
  });

  describe('a copy waiting for the user, on the Board', () => {
    const ref = { id: 9, company: 'Zillow', companySource: 'post' as const, via: [], url: 'https://x.test/9', status: 'done' as const, archived: false, title: 'SDE', history: [] };
    const waiting = (o = {}) => job(1, { status: 'initialized', stopped: true, score: null, duplicateOf: ref, matchedBy: 'ai', matchConfidence: 61, ...o });
    it('Same, Different and Check again do not open the job; clicking the note itself does not either', () => {
      server.use(http.post('*/api/jobs/:id/not-duplicate', () => new HttpResponse(null, { status: 202 })), http.post('*/api/jobs/:id/same', () => HttpResponse.json({ eventId: 1 })), http.post('*/api/jobs/:id/run', () => HttpResponse.json({})));
      const onOpen = view(waiting());
      fireEvent.click(screen.getByRole('button', { name: 'Different' }));
      fireEvent.click(screen.getByRole('button', { name: 'Same' }));
      fireEvent.click(screen.getByText(/^Looks like the same job as/));
      expect(onOpen).not.toHaveBeenCalled();
      cleanup();
      const open2 = view(waiting({ matchFailed: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      expect(open2).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Engineer')); // control: the card itself still opens
      expect(open2).toHaveBeenCalledWith(1);
    });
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
