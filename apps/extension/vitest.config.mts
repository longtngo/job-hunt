import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

const here = import.meta.dirname;

// Vitest lets this override every project's count, the alone one too: the gate sets it for the other small suites.
// To use fewer, pass --maxWorkers=2.
delete process.env['VITEST_MAX_WORKERS'];

/** Specs that judge a time, a long task or a CPU ratio, which another Chrome on the machine can break. */
const ALONE = ['test/plus-perf.chrome.spec.ts', 'test/*-cost.chrome.spec.ts'];

/** One Chrome per core: 12 of them on 4 cores ran tests past their waits (measured on GitHub's machines). */
const WORKERS = Math.min(12, availableParallelism());

export default defineConfig({
  root: here,
  cacheDir: '../../node_modules/.vite/apps/extension',
  // The longer alias first: '@jh/shared' also matches every path under it.
  resolve: {
    alias: {
      '@jh/shared/form-scan': join(here, '../../libs/shared/src/form-scan.ts'),
      '@jh/shared/private-answers': join(here, '../../libs/shared/src/private-answers.ts'),
      '@jh/shared': join(here, '../../libs/shared/src/index.ts'),
    },
  },
  test: {
    name: 'extension',
    watch: false,
    globals: true,
    // node, not jsdom: every spec here drives a real Chrome (test/*.chrome.spec.ts) or pure modules.
    environment: 'node',
    // Spec files run side by side, each with its own Chrome, ports and folders. Then, and only then, the ALONE ones
    // run one after the other: measured, a scan's longest task is 231 ms alone and 307 ms beside other browsers.
    projects: [
      { extends: true, test: { name: 'extension', include: ['{src,test}/**/*.spec.ts'], exclude: ALONE, maxWorkers: WORKERS, sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'alone', include: ALONE, fileParallelism: false, sequence: { groupOrder: 1 } } },
    ],
    // The generous timeouts are for Chrome: launchPersistentContext, a service worker and CDP calls each take
    // seconds, and a unit spec that passes in milliseconds is unaffected by a ceiling it never reaches.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    passWithNoTests: true,
    reporters: ['default'],
    coverage: { reportsDirectory: '../../coverage/apps/extension', provider: 'v8' },
  },
});