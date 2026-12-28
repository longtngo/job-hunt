import { defineConfig } from '@playwright/test';
import base from './playwright.config.mjs';

// One shard of the browser suite, started by scripts/gate.mjs: the same tests, order and limits as playwright.config.mts, on an API,
// database, home folder and web server of its own. The API is built once, before the shards start: several `nx serve api` in one
// checkout would write the same dist folder.
const [api, web] = base.webServer as { command: string }[];
const serve = 'pnpm nx serve api';
if (!api.command.includes(serve)) throw new Error(`playwright.config.mts no longer starts the API with "${serve}": change this file with it`);

export default defineConfig({
  ...base,
  webServer: [
    { ...api, command: api.command.replace(serve, 'node dist/apps/api/main.js') },
    { ...web, command: `cd apps/web && exec node ../../node_modules/vite/bin/vite.js --port ${process.env.E2E_WEB_PORT} --strictPort` },
  ] as never,
  outputDir: `../../dist/.playwright/shard-${process.env.E2E_SHARD}`,
});
