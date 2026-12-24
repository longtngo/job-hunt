import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { MessageBar } from '@/features/shell/MessageBar';
import { useJobs, useProfile } from '@/api/hooks';
import { copy } from '@jh/shared';
import { job, renderWithClient } from '../../test/fixtures';
import { StaleBadge, WokeBadge } from './MetaLine';

describe('WokeBadge', () => {
  it('the Woke badge is a clock and the word Woke', () => {
    renderWithClient(<WokeBadge id={1} />);
    expect(screen.getByText('Woke')).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.wokeDismiss.aria })).toBeTruthy();
    expect(document.querySelector('svg.lucide-clock[aria-hidden="true"]')).toBeTruthy();
  });
});

const Live = () => <>{useJobs().data?.jobs.map((j) => j.stale && <StaleBadge key={j.id} id={j.id} />)}<MessageBar /></>;
const Count = () => <i data-testid="n">{useProfile().data?.staleCount}</i>;
describe('StaleBadge: dismissing an old score', () => {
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
    await waitFor(() => expect(screen.queryByText('Old score')).toBeNull()); // request still held: optimistic
    release();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(copy.staleOk.done)).toBeTruthy();
    await waitFor(() => expect(posts[1]).toEqual({ url: 'undo', body: { ids: [1] } }));
    expect(posts[0]).toEqual({ url: 'stale-ok', body: { ids: [1] } });
    expect(await screen.findByText('Old score')).toBeTruthy();
  });

  it('a failed request puts the badge back and shows exactly one toast', async () => {
    fail = true;
    renderWithClient(<Live />);
    const first = await x();
    server.use(http.get('*/api/jobs', () => new Promise<never>(() => undefined))); // the refetch never answers: the badge must come back by rollback alone
    fireEvent.click(first);
    expect(await screen.findByText(copy.staleOk.failed)).toBeTruthy();
    expect(await screen.findByText('Old score')).toBeTruthy();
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
        await waitFor(() => expect(screen.queryByText('Old score')).toBeNull()); // onMutate has run (the badge goes in the same step), so a 0 here is a clamp, not the start value
        expect(screen.getByTestId('n').textContent).toBe(to);
        unmount();
        stale = true;
      }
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
    // One message, ours first, and the MutationCache adds none of its own.
    expect(await screen.findByText(`${copy.staleOk.undoFailed} kaput`)).toBeTruthy();
    expect(screen.getAllByText(/kaput/)).toHaveLength(1);
  });

  // The x stops its click so it does not open the card. Pointer and keyboard presses need no stop: the Board's drag sensors ignore
  // presses landing on a button, and the card's Enter check ignores presses from its children.
  it('the x keeps its click from reaching its ancestors', () => {
    server.use(http.post('*/api/jobs/stale-ok', () => HttpResponse.json({ ids: [1] })));
    const seen = vi.fn();
    renderWithClient(<div onClick={() => seen('click')}><StaleBadge id={1} /></div>);
    const x = screen.getByRole('button', { name: copy.staleOk.aria });
    fireEvent.click(x);
    expect(seen).not.toHaveBeenCalled();
  });

  // An Inbox row sets `max-sm:[&_button]:min-h-10`, and that descendant rule outranks a plain class on the x: it stretched the badge
  // to 44 px on a phone (measured in Chrome at 360 and 390). The `!` is what beats it, as the apply-again Undo already does.
  it('the x keeps the badge its own height on a phone', () => {
    renderWithClient(<StaleBadge id={1} />);
    expect(screen.getByRole('button', { name: copy.staleOk.aria }).className).toContain('compact:min-h-0!');
  });

  // Each badge's x taps a 44 px ::after centred on it on a phone (both share the classes in MetaLine.tsx), absolutely positioned so
  // it is out of flow and cannot grow the badge. content-[''] is needed: Tailwind does not emit a content for after: on its own.
  it("each badge's x has a 44 px hit area on a phone", () => {
    renderWithClient(<><StaleBadge id={1} /><WokeBadge id={1} /></>);
    const hit = ['relative', "compact:after:content-['']", 'compact:after:absolute', 'compact:after:left-1/2', 'compact:after:top-1/2', 'compact:after:size-11', 'compact:after:-translate-x-1/2', 'compact:after:-translate-y-1/2'];
    for (const label of [copy.staleOk.aria, copy.wokeDismiss.aria]) { // 'relative' anchors the ::after on the x, not the card
      const cls = screen.getByRole('button', { name: label }).className;
      for (const c of hit) expect(cls, `${label} is missing ${c}`).toContain(c);
    }
  });
});
