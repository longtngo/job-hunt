import { StrictMode, useEffect } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render as rtlRender, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ViewFrame } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { LiveLogin } from './LiveLogin';

const V = 'integrations/linkedin/view';
const open = (seq: number, o: Partial<ViewFrame> = {}): ViewFrame => ({ seq, viewId: 'v1', state: 'open', jpeg: 'AAAA', path: '/login', ...o });
type Answer = ViewFrame | 204 | 404 | 'error';

/** Serves the frame GETs from `answers` in order (the last repeats) and records each `after` and every POST/DELETE. */
function serve(answers: Answer[], start: { status?: number; message?: string } = {}, V = 'integrations/linkedin/view') {
  const log = { after: [] as string[], starts: 0, deletes: 0, inputs: [] as unknown[] };
  let i = 0;
  server.use(
    http.get(`*/api/${V}/frame`, ({ request }) => {
      log.after.push(new URL(request.url).searchParams.get('after') ?? '');
      const a = answers[Math.min(i++, answers.length - 1)];
      if (a === 'error') return HttpResponse.error();
      if (a === 204) return new HttpResponse(null, { status: 204 });
      if (a === 404) return HttpResponse.json({ message: 'No LinkedIn browser view.' }, { status: 404 });
      return HttpResponse.json(a);
    }),
    http.post(`*/api/${V}`, ({ request }) => {
      if (request.headers.get('x-job-hunt') === '1') log.starts++;
      return start.status ? HttpResponse.json({ message: start.message }, { status: start.status }) : HttpResponse.json({});
    }),
    http.delete(`*/api/${V}`, () => { log.deletes++; return HttpResponse.json({}); }),
    http.post(`*/api/${V}/input`, async ({ request }) => { log.inputs.push(await request.json()); return new HttpResponse(null, { status: 204 }); }),
  );
  return log;
}
const surface = () => screen.getByLabelText('LinkedIn page: click and type here') as HTMLTextAreaElement;
/** Waits on real I/O turns (setImmediate is not faked), so fake timers never advance while waiting. */
const until = async (ok: () => boolean) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setImmediate(r)); expect(ok()).toBe(true); };
const render = (onLoggedIn = vi.fn(), site?: 'greenhouse') => ({ onLoggedIn, ...renderWithClient(<LiveLogin onLoggedIn={onLoggedIn} site={site} />) });

// Unmount while this test's handlers still answer: the deferred DELETE must not land in the next test.
afterEach(async () => { vi.useRealTimers(); cleanup(); await new Promise((r) => setTimeout(r, 10)); });

describe('LiveLogin', () => {
  it('under StrictMode starts once and keeps the view (no DELETE from the dev double mount)', async () => {
    const log = serve([open(1), 204]);
    // StrictMode at the root, as in main.tsx (nested under the provider, React 19.3 did not double the effects here);
    // the probe proves the effects ran twice.
    let runs = 0;
    const Probe = () => { useEffect(() => { runs++; }, []); return null; };
    rtlRender(<StrictMode><QueryClientProvider client={testQueryClient()}><Probe /><LiveLogin onLoggedIn={vi.fn()} /></QueryClientProvider></StrictMode>);
    expect(runs).toBe(2);
    await screen.findByRole('img');
    await new Promise((r) => setTimeout(r, 50));
    expect([log.starts, log.deletes]).toEqual([1, 0]);
  });

  it('starts the view, then polls frame?after= with at least 100 ms between polls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const log = serve([open(1), open(2), open(3)]);
    render();
    await until(() => log.after.length === 1);
    expect(log.starts).toBe(1);
    for (const n of [2, 3]) {
      await until(() => !!screen.queryByRole('img'));
      await act(() => vi.advanceTimersByTimeAsync(99));
      await new Promise((r) => setImmediate(r));
      expect(log.after).toHaveLength(n - 1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      await until(() => log.after.length === n);
    }
    expect(log.after).toEqual(['0', '1', '2']);
  });

  it('a 204 keeps the same after', async () => {
    const log = serve([open(5), 204, open(6)]);
    render();
    await waitFor(() => expect(log.after.slice(0, 3)).toEqual(['0', '5', '5']));
  });

  it('starting state shows "Starting the app\'s LinkedIn browser…"', async () => {
    serve([{ seq: 1, viewId: 'v1', state: 'starting' }]);
    render();
    expect(await screen.findByText("Starting the app's LinkedIn browser…")).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('waiting on the lane shows "Waiting for a LinkedIn read to finish…", then starting, then the frame', async () => {
    const waiting: ViewFrame = { seq: 1, viewId: 'v1', state: 'starting', waiting: true };
    const starting: ViewFrame = { seq: 2, viewId: 'v1', state: 'starting' };
    serve([waiting, 204, 204, starting, 204, 204, open(3)]);
    render();
    expect(await screen.findByText('Waiting for a LinkedIn read to finish…')).toBeTruthy();
    expect(screen.queryByText("Starting the app's LinkedIn browser…")).toBeNull();
    expect(await screen.findByText("Starting the app's LinkedIn browser…")).toBeTruthy();
    expect(screen.queryByText('Waiting for a LinkedIn read to finish…')).toBeNull();
    expect(await screen.findByRole('img')).toBeTruthy();
  });

  it('renders the frame image and the path (hostile characters printed as text)', async () => {
    serve([open(1, { jpeg: 'QUJD', path: '/a b/$x|[y]*/-z' })]);
    render();
    const img = (await screen.findByRole('img')) as HTMLImageElement;
    expect(img.src).toBe('data:image/jpeg;base64,QUJD');
    expect(screen.getByText('linkedin.com/a b/$x|[y]*/-z')).toBeTruthy();
  });

  it('click maps rendered coordinates to page pixels (rendered 683x450 → page 1366x900 doubles), clamped to the page', async () => {
    const log = serve([open(1)]);
    render();
    await screen.findByRole('img');
    vi.spyOn(surface(), 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 683, height: 450 } as DOMRect);
    fireEvent.click(surface(), { clientX: 110, clientY: 70, detail: 1 });
    fireEvent.click(surface(), { clientX: 110, clientY: 70, detail: 2 });
    fireEvent.click(surface(), { clientX: 9999, clientY: -5, detail: 3 });
    fireEvent.wheel(surface(), { clientX: 10, clientY: 20, deltaX: 0, deltaY: 120 });
    await waitFor(() => expect(log.inputs).toHaveLength(4));
    expect(log.inputs).toEqual([
      { type: 'click', x: 200, y: 100, clickCount: 1 },
      { type: 'click', x: 200, y: 100, clickCount: 2 },
      { type: 'click', x: 1366, y: 0, clickCount: 2 },
      { type: 'wheel', x: 0, y: 0, dx: 0, dy: 120 },
    ]);
  });

  it('typing in the overlay textarea sends text events; Enter/Backspace/Tab send key events; paste sends text', async () => {
    const log = serve([open(1)]);
    render();
    await screen.findByRole('img');
    const ta = surface();
    fireEvent.change(ta, { target: { value: 'me@x.io' } });
    expect(ta.value).toBe('');
    for (const key of ['Enter', 'Backspace', 'Tab', 'Escape', 'a']) fireEvent.keyDown(ta, { key });
    fireEvent.keyDown(ta, { key: 'Tab', shiftKey: true }); // Shift+Tab leaves the surface: not sent
    fireEvent.keyDown(ta, { key: 'Enter', ctrlKey: true });
    fireEvent.paste(ta, { clipboardData: { getData: () => 'pa ss$|' } });
    await waitFor(() => expect(log.inputs).toHaveLength(6));
    expect(log.inputs).toEqual([
      { type: 'text', text: 'me@x.io' },
      { type: 'key', key: 'Enter' },
      { type: 'key', key: 'Backspace' },
      { type: 'key', key: 'Tab' },
      { type: 'key', key: 'Escape' },
      { type: 'text', text: 'pa ss$|' },
    ]);
  });

  it('text being composed (IME, phone keyboards) is sent once composition ends', async () => {
    const log = serve([open(1)]);
    render();
    await screen.findByRole('img');
    fireEvent.input(surface(), { target: { value: 'ka' }, isComposing: true });
    expect(surface().value).toBe('ka');
    fireEvent.compositionEnd(surface());
    expect(surface().value).toBe('');
    await waitFor(() => expect(log.inputs).toEqual([{ type: 'text', text: 'ka' }]));
  });

  it('a long paste goes in chunks the API accepts', async () => {
    const log = serve([open(1)]);
    render();
    await screen.findByRole('img');
    fireEvent.paste(surface(), { clipboardData: { getData: () => '😀'.repeat(1500) } });
    await waitFor(() => expect(log.inputs).toHaveLength(2));
    const texts = log.inputs.map((e) => (e as { text: string }).text);
    expect(texts.join('')).toBe('😀'.repeat(1500));
    expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(2000);
  });

  it('inputs are sent one at a time, in order', async () => {
    serve([open(1)]);
    const got: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    server.use(http.post(`*/api/${V}/input`, async ({ request }) => {
      const { text } = (await request.json()) as { text: string };
      got.push(text);
      if (text === 'a') await held;
      return new HttpResponse(null, { status: 204 });
    }));
    render();
    await screen.findByRole('img');
    fireEvent.change(surface(), { target: { value: 'a' } });
    fireEvent.change(surface(), { target: { value: 'b' } });
    await waitFor(() => expect(got).toEqual(['a']));
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toEqual(['a']);
    release();
    await waitFor(() => expect(got).toEqual(['a', 'b']));
  });

  it('Back and Reload send back/reload', async () => {
    const log = serve([open(1)]);
    render();
    await screen.findByRole('img');
    fireEvent.click(screen.getByRole('button', { name: 'Previous LinkedIn page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reload LinkedIn page' }));
    await waitFor(() => expect(log.inputs).toEqual([{ type: 'back' }, { type: 'reload' }]));
  });

  it('logged-in calls onLoggedIn with the name and stops polling', async () => {
    const log = serve([open(1), { seq: 2, viewId: 'v1', state: 'logged-in', name: 'Long Ngo' }]);
    const { onLoggedIn } = render();
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalledWith('Long Ngo'));
    const n = log.after.length;
    await new Promise((r) => setTimeout(r, 250));
    expect(log.after.length).toBe(n);
  });

  it('logged-in refreshes the profile, whose name the login just saved', async () => {
    serve([open(1), { seq: 2, viewId: 'v1', state: 'logged-in', name: 'Long Ngo' }]);
    const qc = testQueryClient();
    const inv = vi.spyOn(qc, 'invalidateQueries');
    rtlRender(<QueryClientProvider client={qc}><LiveLogin onLoggedIn={vi.fn()} /></QueryClientProvider>);
    await waitFor(() => expect(inv).toHaveBeenCalledWith({ queryKey: ['profile'] }));
  });

  it.each([['a failed poll', 'error'], ['a 404 (API restarted)', 404]] as const)('%s shows lost connection + Reconnect', async (_, a) => {
    serve([open(1), a]);
    render();
    expect(await screen.findByText('Connection to the browser was lost.')).toBeTruthy();
    expect(screen.getByText('What you typed so far is kept in the browser.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('Reconnect resumes polling and does not start a view when one is open', async () => {
    const log = serve([open(1), 'error', open(3), open(4)]);
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByRole('img')).toBeTruthy();
    await waitFor(() => expect(log.after.length).toBeGreaterThanOrEqual(5));
    expect(log.starts).toBe(1);
  });

  it('lost before the first frame: Reconnect resumes the live view it just started (no second start)', async () => {
    const log = serve(['error', open(1), open(2)]);
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByRole('img')).toBeTruthy();
    expect(log.starts).toBe(1);
  });

  it.each([['404', 404], ['closed', { seq: 9, viewId: 'v1', state: 'closed', reason: 'idle' } as ViewFrame]] as const)('Reconnect starts a view when GET says none (%s)', async (_, none) => {
    const log = serve([open(1), 'error', none, open(10)]);
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(log.starts).toBe(2));
    expect(await screen.findByRole('img')).toBeTruthy();
  });

  // The view has closed, so nothing typed into it is kept: the plain closed copy, never "connection lost".
  it.each(['idle', 'no-poll', 'delete', 'shutdown', 'error'] as const)('closed (%s) shows the closed copy and Start again, which starts a view', async (reason) => {
    const log = serve([open(1), { seq: 2, viewId: 'v1', state: 'closed', reason }]);
    render();
    expect(await screen.findByText('The LinkedIn browser closed.')).toBeTruthy();
    expect(screen.queryByText('Connection to the browser was lost.')).toBeNull();
    expect(screen.queryByText('What you typed so far is kept in the browser.')).toBeNull();
    serve([open(3)]);
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(await screen.findByRole('img')).toBeTruthy();
    expect(log.starts).toBe(1);
  });

  it('a frame of another view (ours ended, another window started one) shows the closed copy, and unmount sends no DELETE', async () => {
    const log = serve([open(1), open(2, { viewId: 'v2', path: '/other' })]);
    const { unmount } = render();
    expect(await screen.findByText('The LinkedIn browser closed.')).toBeTruthy();
    expect(screen.queryByText('Connection to the browser was lost.')).toBeNull();
    expect(screen.queryByText('linkedin.com/other')).toBeNull();
    unmount();
    await new Promise((r) => setTimeout(r, 50));
    expect(log.deletes).toBe(0);
  });

  it('Reconnect does not resume another window\'s live view: it starts, and shows the 409', async () => {
    const log = serve([open(1), 'error', open(5, { viewId: 'v2' })], { status: 409, message: 'The LinkedIn browser is already open in another window.' });
    server.use(http.post(`*/api/${V}`, () => { log.starts++; return log.starts === 1 ? HttpResponse.json({}) : HttpResponse.json({ message: 'The LinkedIn browser is already open in another window.' }, { status: 409 }); }));
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('The LinkedIn browser is already open in another window.')).toBeTruthy();
    expect([log.starts, log.after.length]).toEqual([2, 3]);
  });

  it('a Reconnect whose start is refused (another window took over) stops owning the view: no DELETE on unmount', async () => {
    const log = serve([open(1), 'error', 404]);
    const { unmount } = render();
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    server.use(http.post(`*/api/${V}`, () => HttpResponse.json({ message: 'The LinkedIn browser is already open in another window.' }, { status: 409 })));
    expect(await screen.findByText(/already open in another window/)).toBeTruthy();
    unmount();
    await new Promise((r) => setTimeout(r, 50));
    expect(log.deletes).toBe(0);
  });

  it('start 409 shows "The LinkedIn browser is already open in another window." and does not poll', async () => {
    const log = serve([open(1)], { status: 409, message: 'The LinkedIn browser is already open in another window.' });
    render();
    expect(await screen.findByText('The LinkedIn browser is already open in another window.')).toBeTruthy();
    expect(screen.getByText("Couldn't start the LinkedIn browser on the server.")).toBeTruthy();
    expect(log.after).toEqual([]);
  });

  it('launch-failed shows the start error + Try again, which starts again', async () => {
    serve([{ seq: 1, viewId: 'v1', state: 'closed', reason: 'launch-failed' }]);
    render();
    expect(await screen.findByText("Couldn't start the LinkedIn browser on the server.")).toBeTruthy();
    expect(screen.getByText('Chrome is not installed there, or the profile is in use by another window.')).toBeTruthy();
    serve([open(2)]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('img')).toBeTruthy();
  });

  it('unmount closes the view it started (DELETE) and aborts the poll', async () => {
    const log = serve([open(1), 204]);
    const real = globalThis.fetch;
    const signals: AbortSignal[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((u, init) => {
      if (String(u).includes('/frame?after=1')) { signals.push(init?.signal as AbortSignal); return new Promise(() => undefined); } // the long poll
      return real(u, init);
    });
    const { unmount } = render();
    await waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0].aborted).toBe(false);
    unmount();
    expect(signals[0].aborted).toBe(true);
    await waitFor(() => expect(log.deletes).toBe(1));
    vi.restoreAllMocks();
  });

  it('pagehide (reload, closed tab) sends a keepalive DELETE while it owns the view; none after a 409', async () => {
    const log = serve([open(1), 204]);
    const real = globalThis.fetch;
    const deletes: RequestInit[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((u, init) => { if (init?.method === 'DELETE') deletes.push(init); return real(u, init); });
    render();
    await screen.findByRole('img');
    window.dispatchEvent(new Event('pagehide'));
    await waitFor(() => expect(log.deletes).toBe(1));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatchObject({ keepalive: true, headers: { 'x-job-hunt': '1' } });
    cleanup();
    await new Promise((r) => setTimeout(r, 20));
    const refused = serve([open(1)], { status: 409, message: 'The LinkedIn browser is already open in another window.' });
    render();
    await screen.findByText(/already open in another window/);
    window.dispatchEvent(new Event('pagehide'));
    await new Promise((r) => setTimeout(r, 50));
    expect(refused.deletes).toBe(0);
    vi.restoreAllMocks();
  });

  // Cancel, Back or Skip while "Starting…": the server reserved the view when the POST arrived, so once the start
  // answers OK the view is this window's to close; before that, a DELETE could close another window's view.
  describe('unmount while the start request is in flight', () => {
    const pending = (status = 200) => {
      const log = serve([open(1), 204]);
      let answer!: () => void;
      const sent = new Promise<void>((r) => server.use(http.post(`*/api/${V}`, async () => {
        log.starts++;
        r();
        await new Promise<void>((a) => (answer = a));
        return status === 200 ? HttpResponse.json({}) : HttpResponse.json({ message: 'The LinkedIn browser is already open in another window.' }, { status });
      })));
      return { log, sent, answer: () => answer() };
    };

    it('a start that then succeeds is closed with exactly one DELETE, sent only after it answers', async () => {
      const { log, sent, answer } = pending();
      const { unmount } = render();
      await screen.findByText("Starting the app's LinkedIn browser…");
      await sent;
      unmount();
      await new Promise((r) => setTimeout(r, 50));
      expect(log.deletes).toBe(0);
      answer();
      await waitFor(() => expect(log.deletes).toBe(1));
      await new Promise((r) => setTimeout(r, 100));
      expect([log.starts, log.deletes, log.after]).toEqual([1, 1, []]);
    });

    it('a start that answers OK in the same moment as the unmount is still closed, once', async () => {
      const { log, sent, answer } = pending();
      const { unmount } = render();
      await sent;
      unmount();
      answer(); // the answer races the unmount's deferred close
      await waitFor(() => expect(log.deletes).toBe(1));
      await new Promise((r) => setTimeout(r, 100));
      expect(log.deletes).toBe(1);
    });

    it('a start that is refused (409) sends no DELETE', async () => {
      const { log, sent, answer } = pending(409);
      const { unmount } = render();
      await sent;
      unmount();
      await new Promise((r) => setTimeout(r, 50)); // the unmount has settled before the refusal lands
      answer();
      await new Promise((r) => setTimeout(r, 100));
      expect(log.deletes).toBe(0);
    });

    it('under StrictMode, a start still in flight across the dev remount keeps the view (no DELETE)', async () => {
      const { log, sent, answer } = pending();
      rtlRender(<StrictMode><QueryClientProvider client={testQueryClient()}><LiveLogin onLoggedIn={vi.fn()} /></QueryClientProvider></StrictMode>);
      await sent;
      answer();
      await screen.findByRole('img');
      await new Promise((r) => setTimeout(r, 50));
      expect([log.starts, log.deletes]).toEqual([1, 0]);
    });

    it('unmount while a Reconnect is resuming this window\'s view sends exactly one DELETE (not a second when it resumes)', async () => {
      const log = serve([open(1), 'error']);
      const { unmount } = render();
      const button = await screen.findByRole('button', { name: 'Reconnect' });
      let answer!: () => void;
      const asked = new Promise<void>((r) => server.use(http.get(`*/api/${V}/frame`, async () => {
        r();
        await new Promise<void>((a) => (answer = a));
        return HttpResponse.json(open(2));
      })));
      fireEvent.click(button);
      await asked;
      unmount();
      await waitFor(() => expect(log.deletes).toBe(1));
      answer();
      await new Promise((r) => setTimeout(r, 100));
      expect([log.starts, log.deletes]).toEqual([1, 1]);
    });

    // N4: Cancel during Reconnect. The unmount closes the old view; the probe then finds it gone and starts a new one,
    // which is this window's too and must be closed once it answers.
    it.each([
      ['404 (API restarted)', () => HttpResponse.json({ message: 'No LinkedIn browser view.' }, { status: 404 })],
      ['closed (our view ended)', () => HttpResponse.json({ seq: 9, viewId: 'v1', state: 'closed', reason: 'delete' })],
    ] as const)('unmount while a Reconnect probe is in flight, the probe answers %s: the view it starts is closed too', async (_n, reply) => {
      const log = serve([open(1), 'error']);
      const { unmount } = render();
      const button = await screen.findByRole('button', { name: 'Reconnect' });
      let answer!: () => void;
      const asked = new Promise<void>((r) => server.use(http.get(`*/api/${V}/frame`, async () => {
        r();
        await new Promise<void>((a) => (answer = a));
        return reply();
      })));
      fireEvent.click(button);
      await asked;
      unmount();
      await waitFor(() => expect(log.deletes).toBe(1)); // the old view
      answer();
      await waitFor(() => expect(log.starts).toBe(2));
      await waitFor(() => expect(log.deletes).toBe(2)); // the new one, once its start answered
      await new Promise((r) => setTimeout(r, 100));
      expect([log.starts, log.deletes]).toEqual([2, 2]);
    });

    it('unmount after the start answered sends exactly one DELETE', async () => {
      const log = serve([open(1), 204]);
      const { unmount } = render();
      await screen.findByRole('img');
      unmount();
      await waitFor(() => expect(log.deletes).toBe(1));
      await new Promise((r) => setTimeout(r, 100));
      expect(log.deletes).toBe(1);
    });
  });

  it('unmount after a 409 or after logged-in sends no DELETE', async () => {
    const a = serve([open(1)], { status: 409, message: 'The LinkedIn browser is already open in another window.' });
    const first = render();
    await screen.findByText(/already open in another window/);
    first.unmount();
    await new Promise((r) => setTimeout(r, 50));
    expect(a.deletes).toBe(0);
    const b = serve([{ seq: 1, viewId: 'v1', state: 'logged-in' }]);
    const second = render();
    await waitFor(() => expect(second.onLoggedIn).toHaveBeenCalledWith(undefined));
    second.unmount();
    await new Promise((r) => setTimeout(r, 50));
    expect(b.deletes).toBe(0);
  });

  describe('site="greenhouse"', () => {
    const G = 'integrations/greenhouse/view';
    const gh = (answers: Answer[], start = {}) => serve(answers, start, G);
    // A linkedin view that records any request: the greenhouse login must never touch it.
    const linkedinHits = () => { const hits: string[] = []; server.use(http.all('*/api/integrations/linkedin/*', ({ request }) => { hits.push(request.url); return HttpResponse.json({}); })); return hits; };

    it('starts, polls, shows and drives the greenhouse view, never the linkedin one', async () => {
      const li = linkedinHits();
      const log = gh([open(1, { path: '/a b/$x|[y]*/-z' }), 204]);
      render(vi.fn(), 'greenhouse');
      expect(await screen.findByRole('img', { name: "Greenhouse page in the app's browser" })).toBeTruthy();
      expect(screen.getByText('my.greenhouse.io/a b/$x|[y]*/-z')).toBeTruthy();
      expect(log.starts).toBe(1);
      fireEvent.click(screen.getByRole('button', { name: 'Reload Greenhouse page' }));
      fireEvent.click(screen.getByRole('button', { name: 'Previous Greenhouse page' }));
      fireEvent.keyDown(screen.getByLabelText('Greenhouse page: click and type here'), { key: 'Enter' });
      await waitFor(() => expect(log.inputs).toEqual([{ type: 'reload' }, { type: 'back' }, { type: 'key', key: 'Enter' }]));
      expect(li).toEqual([]);
    });

    it('waiting on the lane shows "Waiting for Apply for me to finish…", then starting', async () => {
      gh([open(1, { state: 'starting', jpeg: undefined, waiting: true }), open(2, { state: 'starting', jpeg: undefined }), open(3)]);
      render(vi.fn(), 'greenhouse');
      expect(await screen.findByText('Waiting for Apply for me to finish…')).toBeTruthy();
      expect(await screen.findByText("Starting the app's Greenhouse browser…")).toBeTruthy();
      expect(screen.queryByText(/LinkedIn/)).toBeNull();
    });

    it('while Apply for me is off the wait does not name it', async () => {
      server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0 })));
      gh([open(1, { state: 'starting', jpeg: undefined, waiting: true }), open(2, { state: 'starting', jpeg: undefined }), open(3)]);
      renderWithClient(<LiveLogin onLoggedIn={vi.fn()} site="greenhouse" />, false); // no seeded read: off from the start
      expect(await screen.findByText("Waiting for the app's browser to be free…")).toBeTruthy();
      expect(screen.queryByText(/Apply for me/)).toBeNull();
    });

    it('closed, error and Reconnect name Greenhouse; the Reconnect probe polls the greenhouse frame, not a second start', async () => {
      const li = linkedinHits();
      const log = gh([open(1), 'error', open(3), { seq: 4, viewId: 'v1', state: 'closed', reason: 'idle' }]);
      render(vi.fn(), 'greenhouse');
      fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
      expect(await screen.findByText('The Greenhouse browser closed.')).toBeTruthy();
      expect(log.starts).toBe(1);
      cleanup();
      gh([204], { status: 409, message: 'Add Greenhouse first.' });
      render(vi.fn(), 'greenhouse');
      expect(await screen.findByText("Couldn't start the Greenhouse browser on the server.")).toBeTruthy();
      expect(screen.getByText('Add Greenhouse first.')).toBeTruthy();
      expect(li).toEqual([]);
    });

    it('logged-in calls onLoggedIn; unmount closes the greenhouse view only', async () => {
      const li = linkedinHits();
      const log = gh([open(1), 204]);
      const { unmount } = render(vi.fn(), 'greenhouse');
      await screen.findByRole('img');
      unmount();
      await waitFor(() => expect(log.deletes).toBe(1));
      expect(li).toEqual([]);
      const done = gh([{ seq: 1, viewId: 'v1', state: 'logged-in' } as ViewFrame]);
      const { onLoggedIn } = render(vi.fn(), 'greenhouse');
      await waitFor(() => expect(onLoggedIn).toHaveBeenCalledOnce());
      expect(done.deletes).toBe(0);
    });
  });
});
