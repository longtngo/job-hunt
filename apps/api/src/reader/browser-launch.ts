import { chromium } from 'playwright';
import { SHELL, type ShellMode } from '../shell/shell-mode';

/**
 * Which Chrome every Playwright launch uses: the user's installed Chrome normally, the app's own Chrome for Testing in
 * shell mode. Headless without a channel would want the separate "headless shell" build, which the install skips, so
 * shell mode names the full executable.
 */
export function launchOptions(shell: ShellMode | null = SHELL): { channel: 'chrome' } | { executablePath: string; chromiumSandbox: boolean } {
  if (!shell) return { channel: 'chrome' };
  // Playwright reads PLAYWRIGHT_BROWSERS_PATH once at load; the shell sets it before the API starts, so this is under it.
  return { executablePath: chromium.executablePath(), chromiumSandbox: shell.chromeSandbox };
}
