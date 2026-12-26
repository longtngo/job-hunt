import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspaceRoot } from '@nx/devkit';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// I17: fake AI/reader against the default home is refused. Needs `nx build api` (e2e's webServer builds it first).
test('fake AI without JOB_HUNT_HOME refuses to start', async () => {
  // PORT is only a valid value: the guard exits before listening, so 3391 is never bound.
  // HOME is a throwaway dir: if the guard ever fails, the "default home" the API creates is this one, never the real ~/.job-hunt.
  const fakeHome = mkdtempSync(join(tmpdir(), 'jh-iso-'));
  const env: NodeJS.ProcessEnv = { ...process.env, JOB_HUNT_AI: 'fake', PORT: '3391', HOME: fakeHome, USERPROFILE: fakeHome };
  delete env.JOB_HUNT_HOME;
  const child = spawn('node', ['dist/apps/api/main.js'], { cwd: workspaceRoot, env });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const code = await new Promise<number | null>((resolve) => {
    const t = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, 10_000);
    child.on('exit', (c) => { clearTimeout(t); resolve(c); });
  }).finally(() => rmSync(fakeHome, { recursive: true, force: true }));
  expect(code).toBe(1);
  expect(err).toContain('Refusing to use fake AI/reader against the default home; set JOB_HUNT_HOME');
});
