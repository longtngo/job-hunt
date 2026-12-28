import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { spoken } from '../../test/toasts';
import { DesktopPairing } from './DesktopPairing';
import { CopyCode } from './extension-parts';
import { ExtensionSettings } from './ExtensionSettings';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const p = copy.extension.pairing;
const CODE = 'jh1-27481-AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const CODE2 = 'jh1-27481-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const pairing = (lastUsedAt: string | null, code = CODE) => server.use(http.get('*/api/extension-pairing', () => HttpResponse.json({ code, lastUsedAt })));
const open = () => renderWithClient(<DesktopPairing />);
beforeEach(() => { vi.stubGlobal('__EXT_HASH__', 'abc'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('DesktopPairing', () => {
  it('loading: the loading line in the one status region', async () => {
    server.use(http.get('*/api/extension-pairing', async () => { await new Promise(() => undefined); }));
    open();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(await screen.findByText(p.loading)).toBeTruthy();
  });
  it('never used: lead, the full code, copy button, not-used line, setup open, no ways', async () => {
    pairing(null); open();
    expect(await screen.findByText(CODE, { selector: 'code' })).toBeTruthy();
    expect(screen.getByText(p.lead)).toBeTruthy();
    expect(screen.getByText(p.notUsed)).toBeTruthy();
    expect(screen.getByRole('button', { name: p.copyLabel })).toBeTruthy();
    expect(screen.getByText(p.whereOptions)).toBeTruthy();
    expect((screen.getByText(p.setup).closest('details') as HTMLDetailsElement).open).toBe(true);
    expect(screen.queryByText(p.waysTitle)).toBeNull();
    expect(screen.getByText(CODE, { selector: 'code' }).hasAttribute('aria-label')).toBe(false);
  });
  it('used: last used <ago>, setup closed, the three ways', async () => {
    pairing(new Date(Date.now() - 120_000).toISOString()); open();
    expect(await screen.findByText(p.lastUsed('2 minutes ago'))).toBeTruthy();
    expect((screen.getByText(p.setup).closest('details') as HTMLDetailsElement).open).toBe(false);
    expect(screen.getByText(p.waysTitle)).toBeTruthy();
    for (const w of copy.extension.ways) expect(screen.getByText(w)).toBeTruthy();
  });
  it('coming back to the window reads the status again, so a use since then shows', async () => {
    pairing(null); open();
    expect(await screen.findByText(p.notUsed)).toBeTruthy();
    pairing(new Date().toISOString());
    try {
      act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
      expect(await screen.findByText(/^Last used/)).toBeTruthy();
    } finally {
      focusManager.setFocused(undefined);
    }
  });
  it('copy writes the code and shows a check for 2 s', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    pairing(null); open();
    const btn = await screen.findByRole('button', { name: p.copyLabel });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(btn); });
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(btn.querySelector('[data-copied]')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1999); });
    expect(btn.querySelector('[data-copied]')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(btn.querySelector('[data-copied]')).toBeNull();
  });
  it('New code: armed label, then a new code, the notice, not used yet, focus on Copy, setup open', async () => {
    pairing(new Date().toISOString());
    let posts = 0;
    server.use(http.post('*/api/extension-pairing', () => { posts += 1; return HttpResponse.json({ code: CODE2, lastUsedAt: null }); }));
    open();
    const btn = await screen.findByRole('button', { name: p.newCode });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fireEvent.click(btn);
    expect(btn.textContent).toContain(p.newArmed);
    act(() => { vi.advanceTimersByTime(900); });
    fireEvent.click(btn);
    vi.useRealTimers();
    expect(await screen.findByText(CODE2, { selector: 'code' })).toBeTruthy();
    expect(posts).toBe(1);
    expect(screen.getByText(p.newDone[0])).toBeTruthy();
    expect(screen.getByText(p.notUsedShort)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: p.copyLabel })));
    expect((screen.getByText(p.setup).closest('details') as HTMLDetailsElement).open).toBe(true);
  });
  it('New code that fails: the alert, the old code kept, no toast', async () => {
    const said = spoken.getHistory().length; // the history is shared by the file's tests
    pairing(null);
    server.use(http.post('*/api/extension-pairing', () => HttpResponse.json({ message: 'x' }, { status: 500 })));
    open();
    const btn = await screen.findByRole('button', { name: p.newCode });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fireEvent.click(btn); act(() => { vi.advanceTimersByTime(900); }); fireEvent.click(btn);
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(p.newFailed));
    expect(screen.getByText(CODE, { selector: 'code' })).toBeTruthy();
    expect(spoken.getHistory().slice(said).map((s) => s.title)).toEqual([]); // the alert only: no MutationCache toast (meta.silent)
  });
  it('load error: the alert with Try again; step 3 says to load first; Try again loads and focuses Copy', async () => {
    let fail = true;
    server.use(http.get('*/api/extension-pairing', () => (fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({ code: CODE, lastUsedAt: null }))));
    open();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(p.loadError[0]));
    expect(screen.getByText(p.loadFirst)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: p.tryAgain }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: p.copyLabel })));
  });
  it('the setup steps: download link, folder, keep, extensions address with Copy, picture, update line, Copy code again', async () => {
    pairing(null); open();
    const link = await screen.findByRole('link', { name: copy.extension.download });
    expect([link.getAttribute('href'), link.hasAttribute('download')]).toEqual(['/job-hunt-extension.zip', true]);
    for (const t of [p.unzip, p.keep, p.openAddress, copy.extension.devMode, p.pick, p.opensItself, copy.extension.devNotice, p.already, ...p.howOptions]) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText(p.folder, { selector: 'code' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /Load unpacked/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: p.copyAgain })).toBeTruthy();
  });
  it('zip missing: the build note with its command and a disabled download', async () => {
    vi.stubGlobal('__EXT_HASH__', null);
    pairing(null); open();
    expect(await screen.findByText(copy.extension.noZip)).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.extension.download }).getAttribute('aria-disabled')).toBe('true');
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const btn = screen.getAllByRole('button', { name: copy.extension.copyButton })[0];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(btn); });
    act(() => { vi.advanceTimersByTime(1999); });
    expect(btn.textContent).toBe(copy.extension.copied);
  });
  it('Try again that fails too: back on Try again', async () => {
    let gets = 0; let release = () => undefined as void;
    server.use(http.get('*/api/extension-pairing', async () => {
      if ((gets += 1) > 1) await new Promise<void>((r) => { release = r; });
      return HttpResponse.json({}, { status: 500 });
    }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: p.tryAgain }));
    await waitFor(() => expect(screen.queryByRole('button', { name: p.tryAgain })).toBeNull());
    expect(screen.getByRole('alert').textContent).toBe(''); // cleared, so the same failure is said again
    release();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: p.tryAgain })));
  });
  it('a later read that fails keeps the card', async () => {
    let fail = false;
    server.use(http.get('*/api/extension-pairing', () => (fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({ code: CODE, lastUsedAt: null }))));
    const client = testQueryClient();
    render(<QueryClientProvider client={client}><DesktopPairing /></QueryClientProvider>);
    await screen.findByText(CODE, { selector: 'code' });
    const elsewhere = screen.getByRole('button', { name: p.newCode });
    elsewhere.focus();
    fail = true;
    await act(() => client.refetchQueries({ queryKey: ['extension-pairing'] }));
    await waitFor(() => expect(client.getQueryState(['extension-pairing'])?.status).toBe('error'));
    expect(screen.getByText(CODE, { selector: 'code' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: p.tryAgain })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(document.activeElement).toBe(elsewhere); // a read the person did not ask for moves no focus
  });
  const arm = () => {
    const btn = screen.getByRole('button', { name: p.newCode });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    fireEvent.click(btn); act(() => { vi.advanceTimersByTime(900); }); fireEvent.click(btn);
    act(() => { vi.advanceTimersByTime(1); }); // React Query tells its watchers on a timer: run it before the fake one is dropped
    vi.useRealTimers();
  };
  const setupOpen = () => (screen.getByText(p.setup).closest('details') as HTMLDetailsElement).open;
  const client = async (get: () => Response) => {
    server.use(http.get('*/api/extension-pairing', get));
    const c = testQueryClient();
    render(<QueryClientProvider client={c}><DesktopPairing /></QueryClientProvider>);
    await screen.findByText(CODE, { selector: 'code' });
    return c;
  };
  it('New code pressed again while the first is out: one request', async () => {
    let posts = 0; let release = () => undefined as void;
    server.use(http.post('*/api/extension-pairing', async () => { posts += 1; await new Promise<void>((r) => { release = r; }); return HttpResponse.json({ code: CODE2, lastUsedAt: null }); }));
    pairing(null); open();
    await screen.findByRole('button', { name: p.newCode });
    arm();
    await waitFor(() => expect(posts).toBe(1));
    arm();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(posts).toBe(1);
    release();
    expect(await screen.findByText(CODE2, { selector: 'code' })).toBeTruthy();
  });
  it('a read still out from before New code does not bring the old code back', async () => {
    let gets = 0; let release = () => undefined as void;
    server.use(http.post('*/api/extension-pairing', () => HttpResponse.json({ code: CODE2, lastUsedAt: null })));
    server.use(http.get('*/api/extension-pairing', async () => {
      if ((gets += 1) > 1) await new Promise<void>((r) => { release = r; });
      return HttpResponse.json({ code: CODE, lastUsedAt: null });
    }));
    const c = testQueryClient();
    render(<QueryClientProvider client={c}><DesktopPairing /></QueryClientProvider>);
    await screen.findByText(CODE, { selector: 'code' });
    void c.refetchQueries({ queryKey: ['extension-pairing'] });
    await waitFor(() => expect(gets).toBe(2));
    arm();
    await screen.findByText(CODE2, { selector: 'code' });
    release();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.getByText(CODE2, { selector: 'code' })).toBeTruthy();
  });
  it('setup: closes by itself once used; a press is kept; New code opens it again; the notice goes once the new code is used', async () => {
    let now: { code: string; lastUsedAt: string | null } = { code: CODE, lastUsedAt: null };
    server.use(http.post('*/api/extension-pairing', () => { now = { code: CODE2, lastUsedAt: null }; return HttpResponse.json(now); }));
    const c = await client(() => HttpResponse.json(now));
    const read = () => act(() => c.refetchQueries({ queryKey: ['extension-pairing'] }));
    expect(setupOpen()).toBe(true);
    await act(() => new Promise((r) => setTimeout(r, 20))); // jsdom's own toggle event
    now = { code: CODE, lastUsedAt: new Date().toISOString() };
    await read();
    await waitFor(() => expect(setupOpen()).toBe(false));
    fireEvent.click(screen.getByText(p.setup));
    expect(setupOpen()).toBe(true);
    fireEvent.click(screen.getByText(p.setup));
    expect(setupOpen()).toBe(false);
    await read();
    expect(setupOpen()).toBe(false);
    arm();
    await screen.findByText(p.newDone[0]);
    expect(setupOpen()).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(p.newDone.join(' '));
    now = { code: CODE2, lastUsedAt: new Date().toISOString() };
    await read();
    await waitFor(() => expect(screen.queryByText(p.newDone[0])).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('');
  });
  it('setup closed by a press while never used: New code opens it again', async () => {
    server.use(http.post('*/api/extension-pairing', () => HttpResponse.json({ code: CODE2, lastUsedAt: null })));
    pairing(null); open();
    await screen.findByText(CODE, { selector: 'code' });
    fireEvent.click(screen.getByText(p.setup));
    expect(setupOpen()).toBe(false);
    arm();
    await screen.findByText(p.newDone[0]);
    expect(setupOpen()).toBe(true);
  });
  it('a failed New code is also said under the button, and clears on the next try', async () => {
    let fail = true;
    server.use(http.post('*/api/extension-pairing', () => (fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({ code: CODE2, lastUsedAt: null }))));
    pairing(null); open();
    await screen.findByRole('button', { name: p.newCode });
    arm();
    await waitFor(() => expect(screen.getAllByText(p.newFailed)).toHaveLength(2));
    fail = false;
    arm();
    await screen.findByText(CODE2, { selector: 'code' });
    expect(screen.queryByText(p.newFailed)).toBeNull();
  });
  it('Copy code again and the address Copy: what they write, what is said, 2 s', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    pairing(null); open();
    const again = await screen.findByRole('button', { name: p.copyAgain });
    const url = screen.getByRole('button', { name: copy.extension.copyButton });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(again); fireEvent.click(url); });
    expect(writeText.mock.calls).toEqual([[CODE], [copy.extension.extensionsUrl]]);
    expect(screen.getByRole('status').textContent).toBe(copy.extension.copied);
    expect([again.textContent, url.textContent]).toEqual([copy.extension.copied, copy.extension.copied]);
    act(() => { vi.advanceTimersByTime(1999); });
    expect([again.textContent, url.textContent]).toEqual([copy.extension.copied, copy.extension.copied]);
    act(() => { vi.advanceTimersByTime(1); });
    expect([again.textContent, url.textContent]).toEqual([p.copyAgain, copy.extension.copyButton]);
    expect(screen.getByRole('status').textContent).toBe('');
  });
  it('the icon button alone is said too; a refused clipboard shows no check', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    pairing(null); open();
    const btn = await screen.findByRole('button', { name: p.copyLabel });
    await act(async () => { fireEvent.click(btn); });
    expect(btn.querySelector('[data-copied]')).toBeNull();
    await act(async () => { fireEvent.click(btn); });
    expect(screen.getByRole('status').textContent).toBe(copy.extension.copied);
  });
  it('the shared CopyCode reverts at 1.5 s unless told', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    render(<CopyCode text="x" />);
    const btn = screen.getByRole('button');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(btn); });
    act(() => { vi.advanceTimersByTime(1499); });
    expect(btn.textContent).toBe(copy.extension.copied);
    act(() => { vi.advanceTimersByTime(1); });
    expect(btn.textContent).toBe(copy.extension.copyButton);
  });
  it('the Chrome picture carries no numbers here; the web guide keeps its 2 and 3', async () => {
    pairing(null);
    const here = open();
    expect((await screen.findByRole('img', { name: /Load unpacked/ })).textContent).not.toMatch(/\d/);
    here.unmount();
    Object.defineProperty(navigator, 'userAgentData', { value: { mobile: false, brands: [{ brand: 'Chromium', version: '130' }] }, configurable: true });
    vi.stubGlobal('__EXT_VERSION__', '2.0.0');
    vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    renderWithClient(<ExtensionSettings />);
    act(() => { vi.advanceTimersByTime(2000); });
    fireEvent.click(screen.getByRole('button', { name: 'Go to step 2' }));
    expect(screen.getByRole('img', { name: /Load unpacked/ }).textContent?.match(/\d/g)).toEqual(['2', '3']);
    // @ts-expect-error remove the stub
    delete navigator.userAgentData;
  });
  const clip = () => Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  const after = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const tap = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
  it('a second copy restarts the window', async () => {
    clip();
    render(<CopyCode text="x" ms={2000} />);
    const btn = screen.getByRole('button');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await tap(btn); after(1500); await tap(btn); after(1999);
    expect(btn.textContent).toBe(copy.extension.copied);
    after(1);
    expect(btn.textContent).toBe(copy.extension.copyButton);
  });
  it('two writes landing together leave one timer, and unmounting leaves none', async () => {
    clip();
    const view = render(<CopyCode text="x" />);
    const btn = screen.getByRole('button');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(btn); fireEvent.click(btn); });
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('a repeat copy, by either button, empties the status before it says Copied again', async () => {
    let land = () => undefined as void;
    const writeText = vi.fn(() => new Promise<void>((r) => { land = r; }));
    Object.assign(navigator, { clipboard: { writeText } });
    server.use(http.post('*/api/extension-pairing', () => HttpResponse.json({ code: CODE2, lastUsedAt: null })));
    pairing(null); open();
    await screen.findByRole('button', { name: p.newCode });
    arm();
    await screen.findByText(p.newDone[0]);
    const icon = screen.getByRole('button', { name: p.copyLabel });
    const again = screen.getByRole('button', { name: p.copyAgain });
    const status = () => screen.getByRole('status').textContent;
    const finish = () => act(async () => { land(); });
    for (const btn of [icon, icon, again, icon]) {
      await tap(btn);
      expect(status()).toBe(''); // neither the last Copied nor the new-code notice
      await finish();
      expect(status()).toBe(copy.extension.copied);
    }
    expect([again.textContent, icon.querySelector('[data-copied]') !== null]).toEqual([p.copyAgain, true]);
  });
  it('after a copy, the next new code is announced again', async () => {
    let n = 0;
    server.use(http.post('*/api/extension-pairing', () => HttpResponse.json({ code: (n += 1) === 1 ? CODE2 : CODE, lastUsedAt: null })));
    clip(); pairing(null); open();
    const icon = await screen.findByRole('button', { name: p.copyLabel });
    await tap(icon);
    await tap(screen.getByRole('button', { name: p.copyAgain }));
    await tap(icon);
    arm();
    await screen.findByText(CODE2, { selector: 'code' });
    // The check was for the dead code: it goes, and the new code is what is said.
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(p.newDone.join(' ')));
    expect(icon.querySelector('[data-copied]')).toBeNull();
    await tap(screen.getByRole('button', { name: p.copyAgain }));
    arm();
    await screen.findByText(CODE, { selector: 'code' });
    expect(screen.queryByRole('button', { name: copy.extension.copied })).toBeNull();
  });
});
