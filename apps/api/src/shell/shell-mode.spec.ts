import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureShellMode } from './shell-mode';

describe('captureShellMode', () => {
  it('is null without a token', () => {
    expect(captureShellMode({})).toBeNull();
  });

  it('is null for an empty token', () => {
    expect(captureShellMode({ JOB_HUNT_SHELL_TOKEN: '' })).toBeNull();
  });

  it('defaults restart off and chrome sandbox on', () => {
    expect(captureShellMode({ JOB_HUNT_SHELL_TOKEN: 't' })).toEqual({
      token: 't',
      webDir: undefined,
      claudeBin: undefined,
      claudeConfigDir: undefined,
      browsersPath: undefined,
      restart: false,
      chromeSandbox: true,
    });
  });

  it('reads the optional paths', () => {
    expect(
      captureShellMode({
        JOB_HUNT_SHELL_TOKEN: 't',
        JOB_HUNT_WEB_DIR: '/w',
        CLAUDE_BIN: '/c',
        CLAUDE_CONFIG_DIR: '/cfg',
        PLAYWRIGHT_BROWSERS_PATH: '/b',
      }),
    ).toMatchObject({
      webDir: '/w',
      claudeBin: '/c',
      claudeConfigDir: '/cfg',
      browsersPath: '/b',
    });
  });

  it('restart is on only for "1"', () => {
    expect(
      captureShellMode({ JOB_HUNT_SHELL_TOKEN: 't', JOB_HUNT_RESTART: '1' })
        ?.restart,
    ).toBe(true);
    expect(
      captureShellMode({ JOB_HUNT_SHELL_TOKEN: 't', JOB_HUNT_RESTART: 'true' })
        ?.restart,
    ).toBe(false);
  });

  it('chrome sandbox is off only for "0"', () => {
    expect(
      captureShellMode({
        JOB_HUNT_SHELL_TOKEN: 't',
        JOB_HUNT_CHROME_SANDBOX: '0',
      })?.chromeSandbox,
    ).toBe(false);
    expect(
      captureShellMode({
        JOB_HUNT_SHELL_TOKEN: 't',
        JOB_HUNT_CHROME_SANDBOX: '1',
      })?.chromeSandbox,
    ).toBe(true);
  });
});

describe('SHELL at module load', () => {
  afterEach(() => {
    delete process.env.JOB_HUNT_SHELL_TOKEN;
    vi.resetModules();
  });

  it('captures the token and removes it from process.env', async () => {
    vi.resetModules();
    process.env.JOB_HUNT_SHELL_TOKEN = 'abc';
    const { SHELL } = await import('./shell-mode');
    expect(SHELL?.token).toBe('abc');
    expect(process.env.JOB_HUNT_SHELL_TOKEN).toBeUndefined();
  });

  it('is null and leaves env clean without a token', async () => {
    vi.resetModules();
    delete process.env.JOB_HUNT_SHELL_TOKEN;
    const { SHELL } = await import('./shell-mode');
    expect(SHELL).toBeNull();
  });
});
