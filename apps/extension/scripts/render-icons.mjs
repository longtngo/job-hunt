// Renders the extension icons from apps/web/public/icon-small.svg with Chromium.
// Run from the repo root after editing either SVG:  node apps/extension/scripts/render-icons.mjs
// icon-small.svg is copied, not duplicated: this script is the only thing that writes into public/icons.
import { chromium } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const src = new URL('../../../apps/web/public/icon-small.svg', import.meta.url);
const out = new URL('../public/icons/', import.meta.url);
mkdirSync(out, { recursive: true });
copyFileSync(src, new URL('icon.svg', out));

const svg = readFileSync(src, 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const render = async (size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    return page.screenshot({ omitBackground: true });
  };
  // Every render first; files are written only if all succeed.
  const pngs = {};
  for (const size of [16, 32, 48, 128]) pngs[`icon-${size}.png`] = await render(size);
  for (const [name, buf] of Object.entries(pngs)) writeFileSync(new URL(name, out), buf);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}