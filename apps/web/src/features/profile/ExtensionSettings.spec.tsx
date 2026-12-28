import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { copy } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { ExtensionSettings } from './ExtensionSettings';

const c = copy.extension;
const chrome = { mobile: false, brands: [{ brand: 'Chromium', version: '130' }] };
const setUa = (v: unknown) => Object.defineProperty(navigator, 'userAgentData', { value: v, configurable: true });
const reply = (over: Record<string, unknown> = {}) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'jh-ext-here', version: '1.0.0', hash: 'abc', connected: true, ...over }, origin: window.location.origin, source: window }));
});
// The address text appears twice (the visible pieces and a screen-reader copy): `code` is the visible one.
const code = (t: string) => screen.getByText(t, { selector: 'code' });
const open = () => renderWithClient(<ExtensionSettings />);
const notInstalled = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); open(); act(() => { vi.advanceTimersByTime(2000); }); };
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const step2 = () => { notInstalled(); press('Go to step 2'); };
const openStep = () => document.querySelector('[aria-current="step"] h3')?.textContent;

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('__EXT_HASH__', 'abc');
  vi.stubGlobal('__EXT_VERSION__', '2.0.0');
  setUa(chrome);
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // @ts-expect-error remove the per-test stub
  delete navigator.userAgentData;
});

describe('ExtensionSettings', () => {
  it('checking shows the looking line and no steps', () => {
    open();
    expect(screen.getByRole('status').textContent).toBe(c.checking);
    expect(screen.queryByText(/of 4$/)).toBeNull();
  });

  it('not installed: step 1 of 4 is open, with the download', () => {
    notInstalled();
    expect(screen.getByText('Step 1 of 4')).toBeTruthy();
    expect(openStep()).toBe(c.stepDownload);
    const link = screen.getByRole('link', { name: c.download });
    expect(link.getAttribute('href')).toBe('/job-hunt-extension.zip');
    expect(link.hasAttribute('download')).toBe(true);
    expect(screen.queryByText(c.extensionsUrl, { selector: 'code' })).toBeNull();
  });

  it('pressing Download moves to step 2, on the next tick so the link is still there to follow', () => {
    notInstalled();
    fireEvent.click(screen.getByRole('link', { name: c.download }));
    expect(openStep()).toBe(c.stepDownload);
    act(() => { vi.advanceTimersByTime(1); });
    expect(openStep()).toBe(c.stepLoad);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: c.stepLoad }));
  });

  it('step 2: the address with Copy, the pictures, the other address and Chrome notice; step 1 can be shown again', () => {
    step2();
    expect(screen.getByText('Step 2 of 4')).toBeTruthy();
    expect(code(c.extensionsUrl)).toBeTruthy();
    expect(screen.getByRole('img', { name: /Load unpacked is the first button/ })).toBeTruthy();
    expect(screen.getByText(c.alreadyHave(window.location.origin))).toBeTruthy();
    expect(screen.getByText(c.devNotice)).toBeTruthy();
    expect(screen.queryByText('Not found yet.')).toBeNull();
    expect(screen.getByText('Check that App address there reads this:')).toBeTruthy();
    expect(screen.getAllByText(window.location.origin, { selector: 'code' }).length).toBeGreaterThan(1);
    expect(document.querySelector('details')!.open).toBe(false);
    press('Show again');
    expect(openStep()).toBe(c.stepDownload);
    expect(screen.getByRole('link', { name: c.download })).toBeTruthy();
  });

  it('Copy writes the text and reads Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    step2();
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: c.copyButton })[0]!); await Promise.resolve(); });
    expect(writeText).toHaveBeenCalledWith(c.extensionsUrl);
    expect(screen.getByRole('button', { name: c.copied })).toBeTruthy();
  });

  it('Check again reloads the page, and coming back without the extension says it was not found', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload, origin: window.location.origin });
    step2();
    press(c.checkAgain);
    expect(reload).toHaveBeenCalled();
    cleanup();
    vi.useRealTimers();
    notInstalled();
    expect(openStep()).toBe(c.stepLoad);
    expect(screen.getByRole('alert').textContent).toContain('Not found yet.');
    expect(screen.getByRole('alert').textContent).toContain('A different App address looks the same as not installed');
    expect(document.querySelector('details')!.open).toBe(true);
  });

  it('a finished step shown again at step 3 leaves Connect and the address there, and a connection that comes then is shown', () => {
    open();
    reply({ connected: false });
    fireEvent.click(screen.getAllByRole('button', { name: 'Show again' })[0]!);
    expect(screen.getByRole('link', { name: c.download })).toBeTruthy();
    expect(screen.getByRole('button', { name: c.connectButton })).toBeTruthy();
    expect(screen.getByText(c.connectIntro)).toBeTruthy();
    expect(openStep()).toBe(c.stepConnect);
    reply();
    expect(screen.getByText(c.ready('1.0.0'))).toBeTruthy();
  });

  it('after the update is downloaded the filled button is Check again', () => {
    open();
    reply({ hash: 'old' });
    const variant = (name: string, role = 'button') => screen.getByRole(role, { name }).getAttribute('data-variant');
    expect([variant(c.downloadNew, 'link'), variant(c.checkAgain)]).toEqual(['default', 'outline']);
    fireEvent.click(screen.getByRole('link', { name: c.downloadNew }));
    expect([variant(c.downloadNew, 'link'), variant(c.checkAgain)]).toEqual(['outline', 'default']);
  });

  it('once it is found, the kept step and the check are forgotten', () => {
    sessionStorage.setItem('jh-ext-step', '2');
    sessionStorage.setItem('jh-ext-checked', '1');
    open();
    reply({ connected: false });
    expect(openStep()).toBe(c.stepConnect);
    expect(sessionStorage.length).toBe(0);
  });

  it('connect: this address with Copy, and Connect opens the settings', () => {
    open();
    reply({ connected: false });
    expect(screen.getByText(c.connectIntro)).toBeTruthy();
    expect(code(window.location.origin)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: c.connectButton }));
    expect(window.postMessage).toHaveBeenCalledWith({ type: 'jh-ext-open' }, window.location.origin);
    expect(screen.queryByRole('link', { name: c.download })).toBeNull();
  });

  it('the address box wraps its Copy button below and breaks long words only where needed (class pin: jsdom has no layout)', () => {
    open();
    reply({ connected: false });
    const box = code(window.location.origin);
    expect(box.className).toContain('[overflow-wrap:anywhere]');
    expect(box.className).not.toContain('break-all');
    expect(box.parentElement?.className).toContain('flex-wrap');
    expect(box.querySelectorAll('wbr').length).toBeGreaterThan(0); // break chances before . : / -, so a port is not split
  });

  it('the address is one string to assistive tech: pieces hidden, the whole address in a screen-reader span, Copy writes it plain', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    open();
    reply({ connected: false });
    const box = code(window.location.origin);
    expect(box.getAttribute('aria-hidden')).toBe('true');
    const reader = box.parentElement!.querySelector('.sr-only');
    expect(reader?.textContent).toBe(window.location.origin);
    expect(reader?.querySelector('wbr')).toBeNull();
    expect(reader?.closest('[aria-hidden="true"]')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: c.copyButton })); await Promise.resolve(); });
    expect(writeText).toHaveBeenCalledWith(window.location.origin);
  });

  it('connected: the version and the three ways, no badge; the install steps can be opened and hidden again', () => {
    open();
    reply();
    expect(screen.getByText(c.ready('1.0.0'))).toBeTruthy();
    c.ways.forEach((w) => expect(screen.getByText(w)).toBeTruthy());
    // Chrome's own menu words (apps/extension/src/texts.ts contextMenu).
    expect(screen.getByText('Right-click a link and choose Send link to Job hunt.')).toBeTruthy();
    expect(screen.queryByText(c.updateBadge)).toBeNull();
    press('Show the install steps');
    expect(openStep()).toBe(c.stepDownload);
    expect(screen.queryByText(c.ready('1.0.0'))).toBeNull();
    press('Hide the install steps');
    expect(screen.getByText(c.ready('1.0.0'))).toBeTruthy();
  });

  it('update: the badge, both versions, Download new zip', () => {
    open();
    reply({ hash: 'old' });
    expect(screen.getByText(c.updateBadge)).toBeTruthy();
    expect(screen.getByText(c.updateLine('1.0.0', '2.0.0'))).toBeTruthy();
    expect(screen.getByRole('link', { name: c.downloadNew }).getAttribute('href')).toBe('/job-hunt-extension.zip');
    expect(screen.getByRole('button', { name: c.checkAgain })).toBeTruthy();
    expect(screen.queryByText(c.ready('1.0.0'))).toBeNull();
  });

  it('update steps: unzip, the chrome://extensions line with its no-link hint, reload icon with its picture, then Check again', () => {
    open();
    reply({ hash: 'old' });
    const list = screen.getByText(c.updateSteps[0]).closest('ol') as HTMLElement;
    const items = Array.from(list.children) as HTMLElement[];
    expect(items.map((li) => li.tagName)).toEqual(['LI', 'LI', 'LI', 'LI']);
    expect(items[1]!.textContent).toContain(c.openExtensions);
    expect(within(items[1]!).getByText(c.extensionsUrl, { selector: 'code' })).toBeTruthy();
    expect(within(items[1]!).getByText(c.noLink)).toBeTruthy();
    expect(items[2]!.textContent).toContain(c.updateSteps[1]);
    expect(within(items[2]!).getByRole('img', { name: /reload button/ }).textContent).not.toMatch(/\d+\.\d+/); // a drawing, with no version of anyone's
    expect(items[3]!.textContent).toContain(c.reloadStep);
  });

  it('update, same version: says a newer build, not two equal versions', () => {
    vi.stubGlobal('__EXT_VERSION__', '1.0.0');
    open();
    reply({ hash: 'old' });
    expect(screen.getByText(c.updateSameVersion('1.0.0'))).toBeTruthy();
    expect(screen.queryByText(c.updateLine('1.0.0', '1.0.0'))).toBeNull();
  });

  it('desktop: the pairing screen, no install checklist', async () => {
    server.use(
      http.get('*/api/health', () => HttpResponse.json({ shell: {} })),
      http.get('*/api/extension-pairing', () => HttpResponse.json({ code: 'jh1-27481-AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', lastUsedAt: null })),
    );
    open();
    expect(await screen.findByText(c.pairing.title)).toBeTruthy();
    expect(screen.queryByText(/of 4$/)).toBeNull();
  });

  it('web mode makes no pairing request and renders as today (I19)', async () => {
    let asked = 0;
    let health = 0;
    server.use(
      http.get('*/api/health', () => { health += 1; return HttpResponse.json({ ok: true, version: 'test', commit: 'test' }); }),
      http.get('*/api/extension-pairing', () => { asked += 1; return HttpResponse.json({}); }),
    );
    notInstalled();
    expect(screen.getByText('Step 1 of 4')).toBeTruthy();
    vi.useRealTimers();
    await waitFor(() => expect(health).toBeGreaterThan(0)); // health answered "no shell": the moment a pairing request would start
    await act(async () => { await Promise.resolve(); }); // let the render that follows the answer run
    expect(asked).toBe(0);
    expect(screen.queryByText(c.pairing.title)).toBeNull();
  });

  it('no-zip: the build note, the command with Copy and a disabled download', () => {
    vi.stubGlobal('__EXT_HASH__', null);
    open();
    expect(c.noZip).toBe('The download exists only in the built app. Build it, then open the app from the build (for example with vite preview):');
    expect(screen.getByText(c.noZip)).toBeTruthy();
    expect(code(c.noZipCommand)).toBeTruthy();
    expect(screen.getByRole('button', { name: c.download }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByText(/of 4$/)).toBeNull();
  });

  it('unsupported: this address to open in Chrome, no steps', () => {
    setUa(undefined);
    open();
    const p = screen.getByText(c.unsupported);
    expect(within(p.parentElement as HTMLElement).getByText(window.location.origin, { selector: 'code' })).toBeTruthy();
    expect(screen.queryByText(/of 4$/)).toBeNull();
  });
});
