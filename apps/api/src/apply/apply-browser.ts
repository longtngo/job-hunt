import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright';
import type { Config } from '../config';
import { LinkedinBrowser, type LinkedinBrowserOptions } from '../reader/linkedin-browser';

export const APPLY_BROWSER = Symbol('APPLY_BROWSER');
export const APPLY_GATE = Symbol('APPLY_GATE');
/** The apply browser's profile directory under home. */
export const APPLY_PROFILE = 'apply-profile';
/** Chrome's session files: the tabs' history with form values and POST bodies (an SSN in plain text, final review S2). */
const SESSION_FILES = ['Sessions', 'Current Session', 'Current Tabs', 'Last Session', 'Last Tabs'];

/** Deletes the profile's session files (Chrome closed). Logins (Login Data, Cookies) stay. */
export function dropSessions(dir: string): void {
  for (const f of SESSION_FILES) rmSync(join(dir, 'Default', f), { recursive: true, force: true });
}

/**
 * Turns Chrome's autofill off in the profile before each launch (P12: the --disable-features=Autofill* flag does
 * nothing, the prefs do). Other keys stay; a Preferences file that is not JSON is replaced.
 */
export function autofillOff(dir: string): void {
  const file = join(dir, 'Default', 'Preferences');
  let prefs: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    // Classified positively: only a JSON object is kept; null, an array or a scalar is replaced.
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) prefs = parsed as Record<string, unknown>;
  } catch {
    // Missing or invalid: start from an empty file.
  }
  const autofill = typeof prefs['autofill'] === 'object' && prefs['autofill'] !== null && !Array.isArray(prefs['autofill']) ? prefs['autofill'] : {};
  mkdirSync(join(dir, 'Default'), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...prefs, autofill: { ...autofill, profile_enabled: false, credit_card_enabled: false } }));
}

/**
 * The app's own ports, which the apply browser never needs: the API's, API_PORT (the API a web dev server proxies to) and
 * the web's dev and preview ports.
 * ponytail: the web ports are vite.config.mts's defaults; a `--port` override (e2e 4290) is covered only by the gate's
 * loopback /api/ rule. Upgrade path: pass the web's port in the API's env.
 */
export function appPortsOf(cfg: Pick<Config, 'port'>, env: NodeJS.ProcessEnv = process.env): number[] {
  const api = Number(env['API_PORT']);
  return [cfg.port, ...(Number.isInteger(api) && api > 0 && api !== cfg.port ? [api] : []), 4200, 4300];
}

/** The second Chrome: its own profile, no LinkedIn lane; offline (loopback still resolves) in fake mode and under vitest. */
export const applyBrowserFor = (
  cfg: Pick<Config, 'home' | 'fakeReader'>,
  gate: { install(ctx: BrowserContext): Promise<void> },
  test: Pick<LinkedinBrowserOptions, 'launch' | 'userAgent'> = {},
) =>
  new LinkedinBrowser({
    home: cfg.home,
    profileDir: APPLY_PROFILE,
    name: 'apply-browser',
    offline: cfg.fakeReader || !!process.env['VITEST'],
    allowLoopback: true,
    reapOrphan: true,
    serviceWorkers: 'block',
    prepare: (dir) => {
      autofillOff(dir);
      dropSessions(dir);
    },
    onContext: (c) => gate.install(c),
    ...test,
  });
