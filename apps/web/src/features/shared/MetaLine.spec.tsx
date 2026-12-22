import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { server } from '../../test/setup';
import { Toaster } from '@/components/ui/sonner';
import { useJobs, useProfile } from '@/api/hooks';
import { copy } from '@jh/shared';
import { job, renderWithClient } from '../../test/fixtures';
import { MetaLine, WokeBadge } from './MetaLine';

describe('MetaLine', () => {
  // The API sends "Not listed" for a read post with no location or salary (jobs.service); an unread job sends null.
  it.each([
    ['as the API sends a hand job with neither', { location: copy.notListed, salary: copy.notListed, salaryShort: copy.notListed }],
    ['as null', { location: null, salary: null, salaryShort: null }],
  ] as const)('a missing location and salary each say which is missing, %s', (_, o) => {
    render(<MetaLine job={job(1, o)} />);
    expect(screen.getByText(copy.locationNotListed)).toBeTruthy();
    expect(screen.getByText(copy.salaryNotListed)).toBeTruthy();
    expect(screen.queryByText(copy.notListed)).toBeNull();
  });

  it('a known location and salary show as they are', () => {
    render(<MetaLine job={job(1, { location: 'Berlin', salaryShort: '$100k' })} />);
    expect(screen.getByText('Berlin')).toBeTruthy();
    expect(screen.getByText('$100k')).toBeTruthy();
    expect(screen.queryByText(/not listed/i)).toBeNull();
  });

  it('shows Onsite in purple and Remote/Hybrid unchanged', () => {
    for (const [mode, cls] of [['Onsite', 'bg-onsite-soft text-onsite'], ['Remote', 'bg-accent text-primary'], ['Hybrid', 'bg-accent text-primary']] as const) {
      const { unmount } = render(<MetaLine job={job(1, { workMode: mode })} />);
      const badge = screen.getByText(mode);
      expect(badge.className).toContain(cls);
      expect(badge.className.includes('onsite')).toBe(mode === 'Onsite');
      unmount();
    }
  });

  const TZ = process.env['TZ'];
  afterEach(() => {
    vi.useRealTimers();
    if (TZ === undefined) delete process.env['TZ'];
    else process.env['TZ'] = TZ;
  });
  const moved = '2026-11-26T03:01:00Z'; // 22:01 on Nov 25 in New York
  it.each([
    [{ status: 'ingested' }, '2026-11-26T04:59:00Z', 'Today in Inbox'],
    [{ status: 'initialized' }, '2026-11-26T05:01:00Z', '1 day in Inbox'], // a job still being read (or failed reading) is in the Inbox
    [{ status: 'applied' }, '2026-11-29T20:00:00Z', '4 days in Applied'],
    [{ status: 'done' }, '2026-11-26T04:59:00Z', 'Today in Done'],
    [{ status: 'done' }, '2026-11-26T05:01:00Z', '1 day in Done'], // past local midnight, though under 3 hours later
    [{ status: 'applied' }, '2026-11-25T04:00:00Z', 'Today in Applied'], // a browser clock behind the server's never reads "-1 days"
  ] as const)('days in status count local calendar days: %o at %s', (o, now, text) => {
    process.env['TZ'] = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    render(<MetaLine job={job(1, { ...o, statusChangedAt: moved })} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  // The Inbox's To decide rows, the Board card and the detail all render this line: one wording for a job moved back.
  it.each([
    ['2026-11-26T04:59:00Z', 'Moved back by you today'],
    ['2026-11-29T20:00:00Z', 'Moved back by you Nov 25'],
  ] as const)('a job moved back out of Rejected reads when you moved it back, not its days in the Inbox: now %s', (now, text) => {
    process.env['TZ'] = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    render(<MetaLine job={job(1, { status: 'ingested', movedBack: true, statusChangedAt: moved })} />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/in Inbox/)).toBeNull();
  });
  it.each([
    ['2026-11-26T04:59:00Z', 'Woke today'],
    ['2026-11-29T20:00:00Z', 'Woke Nov 25'],
  ] as const)('a woken job reads when it came back, not "Moved back by you" nor its days: now %s', (now, text) => {
    process.env['TZ'] = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    // movedBack is also set for a job woken into To decide (the server widens it); wokeAt wins.
    render(<MetaLine job={job(1, { status: 'ingested', movedBack: true, wokeAt: moved, statusChangedAt: moved })} />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/Moved back/)).toBeNull();
    expect(screen.queryByText(/in Inbox/)).toBeNull();
    expect(screen.queryByText(/Back from snooze/)).toBeNull();
  });
  it('the Woke badge is a clock and the word Woke', () => {
    renderWithClient(<WokeBadge id={1} />);
    expect(screen.getByText('Woke')).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.wokeDismiss.aria })).toBeTruthy();
    expect(document.querySelector('svg.lucide-clock[aria-hidden="true"]')).toBeTruthy();
  });
  it('a line given its own days keeps them over the woken wording', () => {
    render(<MetaLine job={job(1, { wokeAt: moved })} days="Moved to Done Nov 1" />);
    expect(screen.getByText('Moved to Done Nov 1')).toBeTruthy();
    expect(screen.queryByText(/Woke/)).toBeNull();
  });
  it('a line given its own days (a rejected card) keeps them over the moved-back wording', () => {
    render(<MetaLine job={job(1, { status: 'ingested', movedBack: true })} days="Moved to Done Nov 1" />);
    expect(screen.getByText('Moved to Done Nov 1')).toBeTruthy();
    expect(screen.queryByText(/Moved back/)).toBeNull();
  });

  it.each([['Remote', 'Remote'], ['remote ', 'Remote'], [' HYBRID', 'Hybrid']] as const)('a location %j that only repeats the work mode %j shows once', (location, workMode) => {
    render(<MetaLine job={job(1, { location, workMode })} />);
    expect(screen.getAllByText((t) => t.trim().toLowerCase() === workMode.toLowerCase())).toHaveLength(1);
  });
  it('a location that only contains the work mode still shows', () => {
    render(<MetaLine job={job(1, { location: 'Remote (US)', workMode: 'Remote' })} />);
    expect(screen.getByText('Remote (US)')).toBeTruthy();
  });
  it('a real place shows beside the work mode', () => {
    render(<MetaLine job={job(1, { location: 'Berlin', workMode: 'Remote' })} />);
    expect(screen.getByText('Remote')).toBeTruthy();
    expect(screen.getByText('Berlin')).toBeTruthy();
  });

  it('shows the short salary, not the posted one', () => {
    render(<MetaLine job={job(1, { salary: '$177,000.00 - $284,000.00', salaryShort: '$177K/yr - $284K/yr' })} />);
    expect(screen.getByText('$177K/yr - $284K/yr')).toBeTruthy();
    expect(screen.queryByText(/\$177,000\.00/)).toBeNull();
  });
});

// The stale mark's x: the badge reads the live list, so the optimistic write and the rollback show.
const Live = () => <>{useJobs().data?.jobs.map((j) => <MetaLine key={j.id} job={j} />)}<Toaster /></>;
const Count = () => <i data-testid="n">{useProfile().data?.staleCount}</i>;
describe('MetaLine: dismissing score stale', () => {
  let stale: boolean, posts: { url: string; body: unknown }[], hold: Promise<void> | null, fail: boolean;
  beforeEach(() => {
    toast.dismiss(); stale = true; posts = []; hold = null; fail = false;
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { stale })], noProfile: false })),
      http.post('*/api/jobs/stale-ok', async ({ request }) => { posts.push({ url: 'stale-ok', body: await request.json() }); await hold; if (fail) return HttpResponse.json({ message: 'boom' }, { status: 500 }); stale = false; return HttpResponse.json({ ids: [1] }); }),
      http.post('*/api/jobs/stale-ok/undo', async ({ request }) => { posts.push({ url: 'undo', body: await request.json() }); stale = true; return HttpResponse.json({ ids: [1] }); }),
    );
  });
  const x = () => screen.findByRole('button', { name: copy.staleOk.aria });

  it('the badge goes before the request answers; the toast offers Undo, which posts the ids and brings the badge back', async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    renderWithClient(<Live />);
    fireEvent.click(await x());
    await waitFor(() => expect(screen.queryByText('score stale')).toBeNull()); // request still held: optimistic
    release();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(copy.staleOk.done)).toBeTruthy();
    await waitFor(() => expect(posts[1]).toEqual({ url: 'undo', body: { ids: [1] } }));
    expect(posts[0]).toEqual({ url: 'stale-ok', body: { ids: [1] } });
    expect(await screen.findByText('score stale')).toBeTruthy();
  });

  it('a failed request puts the badge back and shows exactly one toast', async () => {
    fail = true;
    renderWithClient(<Live />);
    const first = await x();
    server.use(http.get('*/api/jobs', () => new Promise<never>(() => undefined))); // the refetch never answers: the badge must come back by rollback alone
    fireEvent.click(first);
    expect(await screen.findByText(copy.staleOk.failed)).toBeTruthy();
    expect(await screen.findByText('score stale')).toBeTruthy();
    expect(screen.getAllByText(/Could not dismiss/)).toHaveLength(1);
    expect(screen.queryByText('boom')).toBeNull(); // not the MutationCache's second toast
  });

  // The Profile banner's "N scores stale" loses this job's share at once, never goes below 0, and comes back on a failed request.
  describe('the profile stale count', () => {
    const serveCount = (n: number) => server.use(http.get('*/api/profile', () => HttpResponse.json({ staleCount: n })));
    it('drops by one before the response; never below 0', async () => {
      for (const [from, to] of [[3, '2'], [0, '0']] as const) {
        hold = new Promise<void>(() => undefined); // never answers
        serveCount(from);
        const { unmount } = renderWithClient(<><Live /><Count /></>);
        await waitFor(() => expect(screen.getByTestId('n').textContent).toBe(String(from)));
        fireEvent.click(await x());
        await waitFor(() => expect(screen.queryByText('score stale')).toBeNull()); // onMutate has run (the badge goes in the same step), so a 0 here is a clamp, not the start value
        expect(screen.getByTestId('n').textContent).toBe(to);
        unmount();
        stale = true;
      }
    });
    it('a snoozed job is not in the count (the server leaves it out): dismissing it leaves the count, a non-snoozed one drops it', async () => {
      hold = new Promise<void>(() => undefined);
      serveCount(3);
      server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [job(1, { stale: true, status: 'snoozed' }), job(2, { stale: true })], noProfile: false })));
      renderWithClient(<><Live /><Count /></>);
      await waitFor(() => expect(screen.getByTestId('n').textContent).toBe('3'));
      const [snoozed, live] = await screen.findAllByRole('button', { name: copy.staleOk.aria });
      fireEvent.click(snoozed!);
      await waitFor(() => expect(screen.getAllByText('score stale')).toHaveLength(1)); // onMutate has run
      expect(screen.getByTestId('n').textContent).toBe('3');
      fireEvent.click(live!);
      await waitFor(() => expect(screen.queryByText('score stale')).toBeNull());
      expect(screen.getByTestId('n').textContent).toBe('2');
    });
    it('comes back on a failed request', async () => {
      fail = true;
      serveCount(3);
      renderWithClient(<><Live /><Count /></>);
      await waitFor(() => expect(screen.getByTestId('n').textContent).toBe('3'));
      const first = await x();
      server.use(http.get('*/api/jobs', () => new Promise<never>(() => undefined)), http.get('*/api/profile', () => new Promise<never>(() => undefined))); // refetches never answer: rollback alone restores it
      fireEvent.click(first);
      expect(await screen.findByText(copy.staleOk.failed)).toBeTruthy();
      expect(screen.getByTestId('n').textContent).toBe('3');
    });
  });

  it('a failed Undo shows exactly one toast, with our words and not the server\'s', async () => {
    server.use(http.post('*/api/jobs/stale-ok/undo', () => HttpResponse.json({ message: 'kaput' }, { status: 500 })));
    renderWithClient(<Live />);
    fireEvent.click(await x());
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(copy.staleOk.undoFailed)).toBeTruthy();
    expect(screen.getAllByText(/Could not undo/)).toHaveLength(1);
    expect(screen.queryByText('kaput')).toBeNull();
  });

  // A drag sensor (pointer or keyboard) listens on the card, so the x must not let these reach it.
  it('the x keeps pointerdown, keydown and click from reaching its ancestors', () => {
    server.use(http.post('*/api/jobs/stale-ok', () => HttpResponse.json({ ids: [1] })));
    const seen = vi.fn();
    renderWithClient(<div onPointerDown={() => seen('pointerdown')} onKeyDown={() => seen('keydown')} onClick={() => seen('click')}><MetaLine job={job(1, { stale: true })} /></div>);
    const x = screen.getByRole('button', { name: copy.staleOk.aria });
    fireEvent.pointerDown(x); fireEvent.keyDown(x, { key: 'Enter' }); fireEvent.click(x);
    expect(seen).not.toHaveBeenCalled();
  });

  // An Inbox row sets `max-sm:[&_button]:min-h-10`, and that descendant rule outranks a plain class on the x: it stretched the badge
  // to 44 px on a phone (measured in Chrome at 360 and 390). The `!` is what beats it, as the apply-again Undo already does.
  it('the x keeps the badge its own height on a phone', () => {
    renderWithClient(<MetaLine job={job(1, { stale: true })} />);
    expect(screen.getByRole('button', { name: copy.staleOk.aria }).className).toContain('max-sm:min-h-0!');
  });

  // Each badge's x taps a 40 px ::after centred on it on a phone (both share the classes in MetaLine.tsx), absolutely positioned so
  // it is out of flow and cannot grow the badge. content-[''] is needed: Tailwind does not emit a content for after: on its own.
  it("each badge's x has a 40 px hit area on a phone", () => {
    renderWithClient(<><MetaLine job={job(1, { stale: true })} /><WokeBadge id={1} /></>);
    const hit = ['relative', "max-sm:after:content-['']", 'max-sm:after:absolute', 'max-sm:after:left-1/2', 'max-sm:after:top-1/2', 'max-sm:after:size-10', 'max-sm:after:-translate-x-1/2', 'max-sm:after:-translate-y-1/2'];
    for (const label of [copy.staleOk.aria, copy.wokeDismiss.aria]) { // 'relative' anchors the ::after on the x, not the card
      const cls = screen.getByRole('button', { name: label }).className;
      for (const c of hit) expect(cls, `${label} is missing ${c}`).toContain(c);
    }
  });
});
