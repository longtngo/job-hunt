import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

const here = import.meta.dirname;

export default defineConfig({
  root: here,
  cacheDir: '../../node_modules/.vite/apps/extension',
  resolve: { alias: { '@jh/shared': join(here, '../../libs/shared/src/index.ts') } },
  test: {
    name: 'extension',
    watch: false,
    globals: true,
    // node, not jsdom: every spec here drives a real Chrome (test/*.chrome.spec.ts) or pure modules.
    environment: 'node',
    include: ['{src,test}/**/*.spec.ts'],
    // Serial, because test/plus-perf.chrome.spec.ts measures a throttled scan against a wall-clock bound and every
    // other spec here launches its own Chrome. Measured: the many-links scan's longest task is 231 ms when the spec
    // runs alone and 307 ms when the suite runs files in parallel - the same code, and the difference is other
    // browsers competing for the cores the 4x throttle is supposed to be pinning. A perf arm that only passes when
    // nothing else is running is not a measurement.
    fileParallelism: false,
    // The generous timeouts are for Chrome: launchPersistentContext, a service worker and CDP calls each take
    // seconds, and a unit spec that passes in milliseconds is unaffected by a ceiling it never reaches.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    passWithNoTests: true,
    reporters: ['default'],
    coverage: { reportsDirectory: '../../coverage/apps/extension', provider: 'v8' },
  },
});