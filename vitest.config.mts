import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      '**/vite.config.{mjs,js,ts,mts}',
      '**/vitest.config.{mjs,js,ts,mts}',
      '!vitest.config.{mjs,js,ts,mts}',
      '!vite.config.{mjs,js,ts,mts}',
      // The extension's build-only config (service worker + options page); vitest names its project "extension" just like apps/extension/vitest.config.mts, so the root run dies at startup.
      '!apps/extension/vite.config.mts',
    ],
  },
});
