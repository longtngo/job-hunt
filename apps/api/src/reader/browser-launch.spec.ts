import { describe, expect, it, vi } from 'vitest';
import type { ShellMode } from '../shell/shell-mode';
import { launchOptions } from './browser-launch';
import { LinkedinBrowser, type PersistentLauncher } from './linkedin-browser';
import { PlaywrightReader } from './page-reader';

const mocks = vi.hoisted(() => ({ launch: vi.fn(() => Promise.reject(new Error('stop here'))) }));
vi.mock('playwright', () => ({
  chromium: { executablePath: () => '/cache/ms-playwright/chromium-1255/chrome-linux64/chrome', launch: mocks.launch },
}));
// Shell mode on for the whole file, so the three launch sites read the real launchOptions() default.
vi.mock('../shell/shell-mode', () => ({ SHELL: { token: 't', browsersPath: '/b $|[*-x\n', restart: false, chromeSandbox: false } }));

const shell = (o: Partial<ShellMode> = {}): ShellMode => ({ token: 't', restart: false, chromeSandbox: true, ...o });
const EXE = '/cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const lane = { withNavigation: <T>(fn: (m: () => void) => Promise<T>) => fn(() => undefined) } as never;

describe('launchOptions', () => {
  it('no shell -> the installed Chrome channel', () => {
    expect(launchOptions(null)).toEqual({ channel: 'chrome' });
  });

  it('shell -> the full Chrome for Testing executable Playwright resolves, with the shell sandbox flag', () => {
    expect(launchOptions(shell())).toEqual({ executablePath: EXE, chromiumSandbox: true });
    expect(launchOptions(shell({ chromeSandbox: false }))).toEqual({ executablePath: EXE, chromiumSandbox: false });
  });
});

describe('the three launch sites use launchOptions()', () => {
  const want = { executablePath: EXE, chromiumSandbox: false, headless: true };

  it('page-reader headless browser', async () => {
    const launchHeadless = vi.fn(() => Promise.reject(new Error('stop here')));
    const r = new PlaywrightReader({ linkedin: {} as never, launchHeadless, lookup: async () => [{ address: '93.184.216.34' }] });
    await r.read('https://example.com/job', new AbortController().signal).catch(() => undefined);
    expect(launchHeadless).toHaveBeenCalledWith(want);
  });

  it('linkedin user-agent probe', async () => {
    mocks.launch.mockClear();
    await new LinkedinBrowser({ home: '/h', lane }).page().catch(() => undefined);
    expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining(want));
    expect(mocks.launch.mock.calls[0]).not.toContainEqual(expect.objectContaining({ channel: expect.anything() }));
  });

  it('linkedin persistent context', async () => {
    const launch = vi.fn(() => Promise.reject(new Error('stop here'))) as unknown as PersistentLauncher;
    await new LinkedinBrowser({ home: '/h', lane, launch, userAgent: async () => 'UA' }).page().catch(() => undefined);
    const o = (launch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(o).toMatchObject({ ...want, viewport: { width: 1366, height: 900 }, userAgent: 'UA' });
    expect(o).not.toHaveProperty('channel');
  });
});
