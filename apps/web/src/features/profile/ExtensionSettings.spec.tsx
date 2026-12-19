import { act, fireEvent, screen, within } from '@testing-library/react';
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

beforeEach(() => {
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
    expect(screen.queryByText(c.stepDownload)).toBeNull();
  });

  it('not installed: download link, chrome://extensions with Copy, the already-have line', async () => {
    notInstalled();
    const link = screen.getByRole('link', { name: c.download });
    expect(link.getAttribute('href')).toBe('/job-hunt-extension.zip');
    expect(link.hasAttribute('download')).toBe(true);
    expect(code(c.extensionsUrl)).toBeTruthy();
    expect(screen.getByRole('button', { name: c.copyButton })).toBeTruthy();
    expect(screen.getByText(c.alreadyHave(window.location.origin))).toBeTruthy();
    expect(screen.getByText(c.devNotice)).toBeTruthy();
  });

  it('Copy writes the text and reads Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    notInstalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: c.copyButton })); await Promise.resolve(); });
    expect(writeText).toHaveBeenCalledWith(c.extensionsUrl);
    expect(screen.getByRole('button', { name: c.copied })).toBeTruthy();
  });

  it('Check again reloads the page', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload, origin: window.location.origin });
    notInstalled();
    fireEvent.click(screen.getByRole('button', { name: c.checkAgain }));
    expect(reload).toHaveBeenCalled();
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

  it('connected: the version and the three ways, no badge', () => {
    open();
    reply();
    expect(screen.getByText(c.ready('1.0.0'))).toBeTruthy();
    c.ways.forEach((w) => expect(screen.getByText(w)).toBeTruthy());
    expect(screen.queryByText(c.updateBadge)).toBeNull();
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

  it('update steps: unzip, the chrome://extensions line with its no-link hint, reload icon, then the shared reload line once', () => {
    open();
    reply({ hash: 'old' });
    const list = screen.getByText(c.updateSteps[0]).closest('ol') as HTMLElement;
    const items = Array.from(list.children) as HTMLElement[];
    expect(items.map((li) => li.tagName)).toEqual(['LI', 'LI', 'LI', 'LI']);
    expect(items[0]!.textContent).toBe(c.updateSteps[0]);
    expect(items[1]!.textContent).toContain(c.openExtensions);
    expect(within(items[1]!).getByText(c.extensionsUrl, { selector: 'code' })).toBeTruthy();
    expect(within(items[1]!).getByText(c.noLink)).toBeTruthy();
    expect(items[2]!.textContent).toBe(c.updateSteps[1]);
    expect(items[3]!.textContent).toBe(c.reloadStep);
  });

  it('update, same version: says a newer build, not two equal versions', () => {
    vi.stubGlobal('__EXT_VERSION__', '1.0.0');
    open();
    reply({ hash: 'old' });
    expect(screen.getByText(c.updateSameVersion('1.0.0'))).toBeTruthy();
    expect(screen.queryByText(c.updateLine('1.0.0', '1.0.0'))).toBeNull();
  });

  it('desktop: its block and no checklist', async () => {
    server.use(http.get('*/api/health', () => HttpResponse.json({ shell: {} })));
    open();
    expect(await screen.findByText(c.desktop)).toBeTruthy();
    expect(screen.queryByText(c.stepDownload)).toBeNull();
    expect(screen.queryByRole('link', { name: c.download })).toBeNull();
  });

  it('no-zip: the build note, the command with Copy and a disabled download', () => {
    vi.stubGlobal('__EXT_HASH__', null);
    open();
    expect(c.noZip).toBe('The download exists only in the built app. Build it, then open the app from the build (for example with vite preview):');
    expect(screen.getByText(c.noZip)).toBeTruthy();
    expect(code(c.noZipCommand)).toBeTruthy();
    expect(screen.getByRole('button', { name: c.download }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByText(c.stepDownload)).toBeNull();
  });

  it('unsupported: this address to open in Chrome, no steps', () => {
    setUa(undefined);
    open();
    const p = screen.getByText(c.unsupported);
    expect(within(p.parentElement as HTMLElement).getByText(window.location.origin, { selector: 'code' })).toBeTruthy();
    expect(screen.queryByText(c.stepDownload)).toBeNull();
  });
});
