import { defineConfig, devices } from '@playwright/test';
import { nxE2EPreset } from '@nx/playwright/preset';
import { workspaceRoot } from '@nx/devkit';

// e2e ports (dev uses 3333/4200).
// Override both when another worktree on the machine already uses the defaults.
const API_PORT = Number(process.env.E2E_API_PORT ?? 3390);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 4290);
// Specs that write the profile through the real API, or read it as empty.
const SHARED_PROFILE = /(tracker|integrations|learning|learn-rules|profile|apply|labs|chat-mcp|post-check|skills|run-panel-chat|career|resumes|job-resume|wording)\.spec\.ts$/;
// These files add real, unscored jobs (searches adds two, activity and insights one each): tracker.spec.ts counts unscored jobs, so run after other file.
const LAST = /(searches|activity|insights)\.spec\.ts$/;

const preset = nxE2EPreset(import.meta.dirname, { testDir: './src' });

export default defineConfig({
  ...preset,
  // Append after the preset's reporters so they stay first and the html report keeps its place.
  // The entry must be an array: Playwright destructures each entry as [name, arg], so a bare
  // string would be read as its first character.
  reporter: [...preset.reporter, ['./reporters/did-not-run.ts']],
  // Per-test limit. A loaded machine stretched a 1.2 s test past the 30 s default while the page loaded. Expect matchers
  // and expect.poll keep their own waits (5 s by default); clicks, page loads, waitFor and toPass have no limit of their
  // own, so they now get up to 90 s.
  timeout: 90_000,
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'on-first-retry',
  },
  webServer: [
    {
      // Fresh home so tests never touch ~/.job-hunt (I17). Created when the
      // server starts (not at config load, which Nx graph inference also does)
      // and removed when the shell is terminated.
      // HOME is that dir too, holding the two report files the AI tools spec lists; the stub reports-mcp is first on PATH.
      command:
        `h=$(mktemp -d -t jh-e2e-XXXXXX); trap 'rm -rf "$h"' EXIT TERM INT; mkdir -p "$h/reports/atlas" "$h/reports/job-hunt" "$h/reports/uniuni_api_business_application" "$h/cents-reports/essays"; ` +
        `echo a > "$h/reports/atlas/a.md"; echo b > "$h/reports/job-hunt/b.md"; echo c > "$h/reports/uniuni_api_business_application/c.md"; echo e > "$h/cents-reports/essays/e.md"; ` +
        `HOME="$h" PATH="${workspaceRoot}/apps/web-e2e/fixtures/mcp:$PATH" JOB_HUNT_HOME="$h" pnpm nx serve api`,
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env: {
        JOB_HUNT_AI: 'fake',
        JOB_HUNT_READER: 'fake',
        // A second report folder can only be added when custom MCP servers are allowed.
        JOB_HUNT_ALLOW_CUSTOM_MCP: '1',
        PORT: String(API_PORT),
        // The temp HOME above moves this nested nx's task database away from the one the shared daemon keeps, so a task with a new hash fails (FOREIGN KEY constraint failed).
        NX_DAEMON: 'false',
      },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
      timeout: 120_000,
      cwd: workspaceRoot,
    },
    {
      command: `pnpm nx serve web --port ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}`,
      env: { API_PORT: String(API_PORT) },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
      cwd: workspaceRoot,
    },
  ],
  projects: [
    {
      name: 'chromium',
      // System Chrome; bundled browsers are not installed.
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
      testIgnore: [SHARED_PROFILE, LAST],
    },
    {
      // Files run in parallel on one API and one database, and the profile is one row. These files change it or need it
      // empty (a LinkedIn text pasted while the tracker adds its jobs gets them scored), so they run one at a time.
      name: 'shared-profile',
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
      testMatch: SHARED_PROFILE,
      // After the other files: a profile writer never runs beside a spec that needs the profile empty.
      dependencies: ['chromium'],
      workers: 1,
    },
    {
      name: 'last',
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
      testMatch: LAST,
      dependencies: ['shared-profile'],
    },
  ],
});
