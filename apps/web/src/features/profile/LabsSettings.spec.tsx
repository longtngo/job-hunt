import { onTestFinished } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ApplyData, ApplyRunView } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient as render0, testQueryClient } from '../../test/fixtures';
import { LabsSettings } from './LabsSettings';

const run = (id: number, o: Partial<ApplyRunView> = {}): ApplyRunView => ({ id, jobId: id, company: 'Rula', title: 'Eng', score: 5, state: 'running', reason: null, turn: null, pos: null, filled: false, line: '', startedAt: null, endedAt: null, jobBack: true, ...o });
const data = (o: Partial<ApplyData> = {}): ApplyData => ({ now: null, queue: [], finished: [], paused: false, enabled: true, needsYou: 0, ...o });
const busy = () => data({ now: run(9), queue: [run(4, { state: 'waiting' }), run(5, { state: 'waiting' })] });

/** Serves GET /api/apply from `get()` and records every POST /api/apply/enabled body; `post` answers it. */
function serve(get: () => ApplyData, post: () => Response = () => HttpResponse.json({ removed: 0, liveEnd: null })) {
  const posts: unknown[] = [];
  let reads = 0;
  server.use(
    http.get('*/api/apply', () => { reads++; return HttpResponse.json(get()); }),
    http.post('*/api/apply/enabled', async ({ request }) => { posts.push(await request.json()); return post(); }),
  );
  return { posts, reads: () => reads };
}
// Labs reads the switch from the server: no seeded read here, so the loading state is the real one.
const renderWithClient = (ui: React.ReactElement) => render0(ui, false);
/** The status regions that say something: the empty always-mounted Saving ones are not a notice. */
const spoken = () => screen.queryAllByRole('status').map((n) => n.textContent).filter(Boolean);
const sw = () => screen.findByRole('switch', { name: /Apply for me/ });
/** The On or Off beside the Apply for me switch: the other row has its own. */
const word = (w: string) => within(screen.getByRole('switch', { name: /Apply for me/ }).closest('label')!).getByText(w);
const applyRow = () => screen.getByRole('heading', { name: /Apply for me/ }).closest<HTMLElement>('.grid')!;
const refuse = () => HttpResponse.json({ message: 'Runs are open.', queued: 2, live: 1, ids: [9, 4, 5] }, { status: 409 });

let gone = false;
describe('LabsSettings', () => {
  it('saves Optimized resumes on change', async () => {
    serve(() => data());
    const posts: unknown[] = [];
    const view = (on: boolean) => HttpResponse.json({ on, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 });
    server.use(http.post('*/api/career/on', async ({ request }) => { const b = (await request.json()) as { on: boolean }; posts.push(b); return view(b.on); }));
    renderWithClient(<LabsSettings />);
    const career = await screen.findByRole('switch', { name: /Optimized resumes/ });
    fireEvent.click(career);
    await waitFor(() => expect(career.getAttribute('aria-checked')).toBe('true'));
    expect(posts).toEqual([{ on: true }]);
  });

  it('shows the Labs copy, the Beta badge and the switch', async () => {
    serve(() => data({ enabled: false }));
    renderWithClient(<LabsSettings />);
    expect(await screen.findByText('Features still being tried out. They are off until you turn them on.')).toBeTruthy(); // the page's title is SettingsPage's
    expect(screen.getByRole('heading', { name: /Apply for me/ }).textContent).toContain('Beta');
    expect(screen.getByText('Turning it off hides Apply for me everywhere. Your saved answers and past runs are kept.')).toBeTruthy();
    expect((await sw()).getAttribute('aria-checked')).toBe('false');
    expect(word('Off')).toBeTruthy();
    expect(screen.queryByText('Clean up files')).toBeNull(); // Optimized resumes is off
  });

  it('says what Optimized resumes does on, and what off means', async () => {
    serve(() => data({ enabled: false }));
    server.use(http.get('*/api/career', () => HttpResponse.json({ on: true, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })));
    renderWithClient(<LabsSettings />);
    expect(await screen.findByText('Reads your resume and LinkedIn into one career record and prints your resume from it. Makes a resume for one job, from your facts.')).toBeTruthy();
    expect(screen.getByText('Off hides it everywhere: applications get the file you uploaded. Resumes you made are kept.')).toBeTruthy();
    expect(await screen.findByText('Nothing to purge.')).toBeTruthy();
  });

  it.each([
    ['always', /and stops for you to review before submitting\.$/],
    ['unsure', /and stops for you to review when it is unsure, you answered something, or the employer is new to you\.$/],
    ['never', /and can submit without your review\. It still stops on the first application to an employer and for questions it cannot answer\.$/],
  ])('says what it does before submitting under the stop setting %s', async (applyStop, says) => {
    serve(() => data());
    server.use(http.get('*/api/profile', () => HttpResponse.json({ applyStop })));
    renderWithClient(<LabsSettings />);
    expect(await screen.findByText(says)).toBeTruthy();
  });

  it('promises no stop before the setting is known', async () => {
    serve(() => data());
    server.use(http.get('*/api/profile', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    renderWithClient(<LabsSettings />);
    await sw();
    expect(screen.getByText(/fills the form from your profile and saved answers\.$/)).toBeTruthy();
    expect(screen.queryByText(/review/)).toBeNull();
  });

  it('shows a skeleton while loading, and says so when the read fails', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    renderWithClient(<LabsSettings />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(await screen.findByText('Could not load your settings.', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('off to on posts {enabled:true}', async () => {
    const s = serve(() => data({ enabled: false }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    await waitFor(() => expect(s.posts).toEqual([{ enabled: true }]));
  });

  it('on to off with no runs posts {enabled:false} and opens no dialog', async () => {
    const s = serve(() => data());
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    await waitFor(() => expect(s.posts).toEqual([{ enabled: false }]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('on to off with runs names them in a dialog and posts nothing until Stop', async () => {
    const s = serve(busy);
    renderWithClient(<LabsSettings />);
    expect(await screen.findByText('Right now: 2 queued, 1 filling a form at Rula.')).toBeTruthy();
    fireEvent.click(await sw());
    const dlg = await screen.findByRole('dialog', { name: 'Turn off Apply for me?' });
    expect(dlg.textContent).toContain('2 queued, 1 filling a form at Rula will stop. Queued runs are removed; the form at Rula closes without submitting.');
    expect(dlg.textContent).toContain('Your saved answers and past runs are kept.');
    expect(s.posts).toEqual([]);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(s.posts).toEqual([{ enabled: false, stopRuns: [9, 4, 5] }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a stopped run in its keep-open window is in the ids and reads as a form open; queued-only drops the form clause', async () => {
    const s = serve(() => data({ now: run(9, { state: 'stopped' }) }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const dlg = await screen.findByRole('dialog');
    expect(dlg.textContent).toContain('1 form open at Rula will stop.');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(s.posts).toEqual([{ enabled: false, stopRuns: [9] }]));
  });

  it('queued runs only: no form clause', async () => {
    serve(() => data({ queue: [run(4, { state: 'waiting' })] }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const t = (await screen.findByRole('dialog')).textContent;
    expect(t).toContain('1 queued will stop. Queued runs are removed. Your saved');
    expect(t).not.toContain('closes without submitting');
  });

  it('a live run only: no "Queued runs are removed" clause', async () => {
    serve(() => data({ now: run(9) }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const t = (await screen.findByRole('dialog')).textContent;
    expect(t).toContain('1 filling a form at Rula will stop. The form at Rula closes without submitting. Your saved');
    expect(t).not.toContain('Queued runs');
  });

  it('Cancel posts nothing and keeps the switch on', async () => {
    const s = serve(busy);
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(s.posts).toEqual([]);
    expect((await sw()).getAttribute('aria-checked')).toBe('true');
  });

  it('a 409 re-reads /api/apply and re-renders the dialog with the fresh list; Stop then posts the fresh ids', async () => {
    let list = busy();
    let first = true;
    const s = serve(() => list, () => { if (!first) return HttpResponse.json({ removed: 3, liveEnd: null }); first = false; list = data({ now: run(9), queue: [run(4), run(5), run(6)] }); return refuse(); });
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const dlg = await screen.findByRole('dialog');
    const reads = s.reads();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('3 queued, 1 filling a form at Rula will stop.'));
    expect(s.reads()).toBeGreaterThan(reads);
    expect(document.body.textContent).not.toContain('Could not save'); // the refusal is the dialog's re-render, not an error behind it
    expect(s.posts).toEqual([{ enabled: false, stopRuns: [9, 4, 5] }]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(s.posts[1]).toEqual({ enabled: false, stopRuns: [9, 4, 5, 6] }));
  });

  it('a plain turn-off refused with 409 (a run was queued elsewhere) re-reads and opens the dialog with the real runs; Stop posts them', async () => {
    let list = data();
    let first = true;
    const s = serve(() => list, () => { if (!first) return HttpResponse.json({ removed: 1, liveEnd: null }); first = false; return refuse(); });
    renderWithClient(<LabsSettings />);
    const toggle = await sw();
    list = data({ queue: [run(4, { state: 'waiting' })] }); // another window queued a run after this card read the list
    fireEvent.click(toggle);
    const dlg = await screen.findByRole('dialog');
    expect(dlg.textContent).toContain('1 queued will stop.');
    expect(document.body.textContent).not.toContain('Could not save');
    expect(s.posts).toEqual([{ enabled: false }]);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(s.posts[1]).toEqual({ enabled: false, stopRuns: [4] }));
  });

  it('a plain turn-off refused with 409 whose re-read finds no runs opens no dialog and shows the error with Retry', async () => {
    const s = serve(() => data(), refuse);
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    expect((await screen.findByRole('alert')).textContent).toContain('Your choice was undone.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(s.posts).toEqual([{ enabled: false }]);
  });

  it('Cancel after a refused Stop leaves no stale error on the card', async () => {
    serve(busy, refuse);
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('aria-disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['Escape', () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })], ['an outside click', () => { const o = document.querySelector('[data-slot="dialog-overlay"]')!; fireEvent.pointerDown(o); fireEvent.pointerUp(o); fireEvent.click(o); }]])('closing a refused Stop with %s leaves no stale error', async (_n, close) => {
    serve(busy, refuse);
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('aria-disabled')).toBe(false));
    close();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.textContent).not.toContain('Could not save');
  });

  it('Escape while Stop is saving does not close the dialog', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json(busy())),
      http.post('*/api/apply/enabled', async () => { await gate; return HttpResponse.json({ removed: 2, liveEnd: null }); }),
    );
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('true'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a run with no company reads "an unnamed company" in the card, the dialog and the notice', async () => {
    serve(() => data({ now: run(9, { company: null }) }), () => HttpResponse.json({ removed: 0, liveEnd: 'confirm' }));
    renderWithClient(<LabsSettings />);
    expect(await screen.findByText('Right now: 1 filling a form at an unnamed company.')).toBeTruthy();
    fireEvent.click(await sw());
    const dlg = await screen.findByRole('dialog');
    expect(dlg.textContent).toContain('The form at an unnamed company closes without submitting');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(spoken()).toHaveLength(1));
    expect(spoken()[0]).toContain('The form at an unnamed company may have been sent');
  });

  it('off with a stopped run in its keep-open window shows no Right now line', async () => {
    serve(() => data({ enabled: false, now: run(9, { state: 'stopped' }) }));
    renderWithClient(<LabsSettings />);
    await sw();
    expect(screen.queryByText(/Right now/)).toBeNull();
  });

  it('the dialog goes away when the runs end by themselves', async () => {
    let list = busy();
    serve(() => list);
    const qc = testQueryClient(false);
    render(<QueryClientProvider client={qc}><LabsSettings /></QueryClientProvider>);
    fireEvent.click(await sw());
    await screen.findByRole('dialog');
    list = data();
    await qc.invalidateQueries({ queryKey: ['apply'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  /** Runs `act` and returns, per DOM insertion that first made the notice region non-empty, whether an aria-hidden ancestor hid it at that very moment. */
  const hiddenWhenNoticeLands = async (act: () => Promise<void>, find = () => [...document.querySelectorAll('[role="status"]')].find((n) => !n.classList.contains('sr-only'))) => {
    const seen: boolean[] = [];
    const ap = Node.prototype.appendChild, ib = Node.prototype.insertBefore;
    const look = () => {
      const r = find();
      if (r?.textContent && !seen.length) seen.push(!!r.closest('[aria-hidden="true"]'));
    };
    Node.prototype.appendChild = function <T extends Node>(this: Node, n: T) { const x = ap.call(this, n); look(); return x as T; };
    Node.prototype.insertBefore = function <T extends Node>(this: Node, n: T, c: Node | null) { const x = ib.call(this, n, c); look(); return x as T; };
    try { await act(); } finally { Node.prototype.appendChild = ap; Node.prototype.insertBefore = ib; }
    return seen;
  };

  it('after Stop the notice is written only once the card is no longer aria-hidden by the modal', async () => {
    serve(busy, () => HttpResponse.json({ removed: 2, liveEnd: 'confirm' }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const stop = await screen.findByRole('button', { name: 'Stop them and turn off' });
    const seen = await hiddenWhenNoticeLands(async () => { fireEvent.click(stop); await waitFor(() => expect(spoken()).toHaveLength(1)); });
    expect(seen).toEqual([false]); // landed once, and not into a hidden subtree
  });

  /** Stop is saving; the runs end by themselves, so the dialog closes before the save lands. Returns what the notice's insertion saw, and the way to change the list. */
  const endedMidSave = async (slowClose = false) => {
    const held: Array<() => void> = [];
    const real = window.setTimeout;
    if (slowClose) window.setTimeout = ((f: () => void, ...a: number[]) => (String(f).includes('AUTOFOCUS_ON_UNMOUNT') ? (held.push(f), 0) : real(f, ...a))) as typeof window.setTimeout;
    onTestFinished(() => { window.setTimeout = real; });
    let list = busy();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json(list)),
      http.post('*/api/apply/enabled', async () => { await gate; return HttpResponse.json({ removed: 0, liveEnd: 'confirm' }); }),
    );
    const qc = testQueryClient(false);
    render(<QueryClientProvider client={qc}><LabsSettings /></QueryClientProvider>);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(spoken()).toEqual(['Saving']));
    list = data();
    await qc.invalidateQueries({ queryKey: ['apply'] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); // closed by the effect, before the save lands
    const seen = await hiddenWhenNoticeLands(async () => {
      release();
      // slowClose: the save lands between the dialog starting to close and its close finishing (the exit animation), which Radix reports with a timeout.
      if (slowClose) { await new Promise((r) => setTimeout(r, 100)); expect(spoken()).toEqual([]); held.splice(0).forEach((f) => f()); }
      await waitFor(() => expect(spoken().join()).toContain('may have been sent'));
    });
    return { seen, again: async () => { list = busy(); await qc.invalidateQueries({ queryKey: ['apply'] }); } };
  };

  it('the runs end while Stop is saving: the dialog closes by itself, and the notice still shows, not into a hidden card', async () => {
    const { seen } = await endedMidSave();
    expect(spoken()).toHaveLength(1);
    expect(seen).toEqual([false]);
  });

  it('the save lands while the dialog is still closing: the notice waits for the close, and is not wiped by it', async () => {
    const { seen } = await endedMidSave(true);
    expect(spoken()).toHaveLength(1);
    expect(seen).toEqual([false]);
  });

  it('that notice does not come back at a later dialog close', async () => {
    const { again } = await endedMidSave();
    await again();
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(spoken()).toEqual([]); // the Cancel close clears it; it must not be written again
  });

  it('after a normal Stop, a later dialog open and Cancel does not bring the old notice back', async () => {
    let list = busy();
    serve(() => list, () => HttpResponse.json({ removed: 0, liveEnd: 'confirm' }));
    const qc = testQueryClient(false);
    render(<QueryClientProvider client={qc}><LabsSettings /></QueryClientProvider>);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(spoken().join()).toContain('may have been sent'));
    list = busy();
    await qc.invalidateQueries({ queryKey: ['apply'] });
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(spoken()).toEqual([]);
  });

  it.each([
    ['a 500', () => HttpResponse.json({ message: 'Disk full.' }, { status: 500 }), 'Disk full'],
    ['a 409 whose re-read finds the runs gone', () => { gone = true; return refuse(); }, 'Runs are open'],
  ])('after a failed Stop (%s) the error is inserted once the dialog has closed, not into the hidden card', async (_n, post, text) => {
    gone = false;
    serve(() => (gone ? data() : busy()), post);
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const stop = await screen.findByRole('button', { name: 'Stop them and turn off' });
    const seen = await hiddenWhenNoticeLands(async () => { fireEvent.click(stop); await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(text)); }, () => document.querySelector('[role="alert"]') ?? undefined);
    expect(seen).toEqual([false]);
  });

  it('a failed turn-off with no dialog still shows its error at once', async () => {
    serve(() => data(), () => HttpResponse.json({ message: 'Disk full.' }, { status: 500 }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    expect((await screen.findByRole('alert')).textContent).toContain('Disk full');
  });

  it('a turn-off with no dialog posts, flips the switch and says nothing more', async () => {
    const sv = serve(() => data({ enabled: true }), () => HttpResponse.json({ removed: 0, liveEnd: null }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    await waitFor(() => expect(sv.posts).toEqual([{ enabled: false }]));
    await waitFor(() => expect(screen.getByRole('switch', { name: /Apply for me/ }).getAttribute('aria-disabled')).toBeNull());
    expect(spoken()).toEqual([]);
  });

  it('liveEnd confirm shows the turned-off notice with the live run company', async () => {
    serve(busy, () => HttpResponse.json({ removed: 2, liveEnd: 'confirm' }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(spoken()).toHaveLength(1));
    expect(spoken()[0]).toBe('Turned off. The form at Rula may have been sent: answer Did it go through? in Applying.');
  });

  it('a live run still closing (liveEnd running) says so; a stopped one needs no notice', async () => {
    serve(busy, () => HttpResponse.json({ removed: 2, liveEnd: 'running' }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(spoken()).toHaveLength(1));
    expect(spoken()[0]).toBe('Turned off. The form at Rula is still closing.');
  });

  it.each(['stopped', 'submitted'])('liveEnd %s shows no notice', async (liveEnd) => {
    serve(busy, () => HttpResponse.json({ removed: 2, liveEnd }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(spoken()).toEqual([]);
  });

  it('liveEnd closed shows no notice', async () => {
    const s = serve(busy, () => HttpResponse.json({ removed: 2, liveEnd: 'closed' }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(s.posts.length).toBe(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(spoken()).toEqual([]);
  });

  it('a failed save keeps the switch where it was, says why, and Retry posts again', async () => {
    let fail = true;
    const s = serve(() => data({ enabled: false }), () => (fail ? HttpResponse.json({ message: 'Disk full.' }, { status: 500 }) : HttpResponse.json({ removed: 0, liveEnd: null })));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save: Disk full');
    expect((await sw()).getAttribute('aria-checked')).toBe('false');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(s.posts).toEqual([{ enabled: true }, { enabled: true }]));
  });

  it('a failure after the off was saved (500, reply lost) re-reads, shows the saved Off and never says the choice was undone', async () => {
    let saved = false;
    const s = serve(() => (saved ? data({ enabled: false }) : busy()), () => { saved = true; return HttpResponse.json({ message: 'Gateway down.' }, { status: 502 }); });
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not save: Gateway down');
    expect(alert.textContent).not.toContain('Your choice was undone');
    expect(alert.textContent).toContain('Your choice may or may not have been saved.');
    await waitFor(() => expect(s.reads()).toBe(2));
    await waitFor(() => expect(word('Off')).toBeTruthy());
    expect((await sw()).getAttribute('aria-checked')).toBe('false');
  });

  it('a 400 refusal says the choice was undone', async () => {
    serve(() => data(), () => HttpResponse.json({ message: 'Bad request.' }, { status: 400 }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    expect((await screen.findByRole('alert')).textContent).toContain('Your choice was undone.');
  });

  it('a non-409 failure of Stop closes the dialog, shows the error, and Retry reopens it', async () => {
    serve(busy, () => HttpResponse.json({ message: 'Disk full.' }, { status: 500 }));
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    fireEvent.click(await screen.findByRole('button', { name: 'Stop them and turn off' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Disk full');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('while saving the switch ignores presses, keeps focus and shows the choice being saved', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json(data({ enabled: false }))),
      http.post('*/api/apply/enabled', async () => { await gate; return HttpResponse.json({ removed: 0, liveEnd: null }); }),
    );
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const control = screen.getByRole('switch', { name: /Apply for me/ }) as HTMLButtonElement;
    await waitFor(() => expect(control.getAttribute('aria-disabled')).toBe('true'));
    expect(control.disabled).toBe(false); // it keeps focus
    fireEvent.click(control); // ignored: the choice shown stays
    expect(screen.getByRole('switch', { name: /Apply for me/ }).getAttribute('aria-checked')).toBe('true');
    expect(word('On')).toBeTruthy();
    expect(spoken()).toEqual(['Saving']);
    release();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Apply for me/ }).getAttribute('aria-disabled')).toBeNull());
    expect(spoken()).toEqual([]);
    expect(within(applyRow()).getAllByRole('status')).toHaveLength(2); // Saving and the notice stay mounted, so a screen reader hears the change
  });

  it('the card has its two status regions mounted and empty before anything is said', async () => {
    serve(() => data());
    renderWithClient(<LabsSettings />);
    await sw();
    expect(within(applyRow()).getAllByRole('status').map((n) => n.textContent)).toEqual(['', '']); // Saving, then the turned-off notice
  });

  it('while Stop saves the dialog says Saving, the card behind it does not', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(
      http.get('*/api/apply', () => HttpResponse.json(busy())),
      http.post('*/api/apply/enabled', async () => { await gate; return HttpResponse.json({ removed: 2, liveEnd: null }); }),
    );
    renderWithClient(<LabsSettings />);
    fireEvent.click(await sw());
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getAllByRole('status').map((n) => n.textContent)).toEqual(['']); // mounted and empty before Stop, so the change is announced
    fireEvent.click(within(dlg).getByRole('button', { name: 'Stop them and turn off' }));
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toBe('Saving'));
    expect(spoken()).toEqual(['Saving']); // one voice: the card's own is hidden by the modal
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(spoken()).toEqual([]);
  });
});
