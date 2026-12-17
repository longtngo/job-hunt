// Renders the app-icon rasters in apps/web/public from icon.svg / icon-small.svg with Chromium.
// Run from the repo root after editing either SVG:  node apps/web/scripts/render-icons.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { packIco, stripTileClip } from './icon-lib.mjs';

const pub = new URL('../public/', import.meta.url);
const read = (name) => readFileSync(new URL(name, pub), 'utf8');
const full = read('icon.svg');
const small = read('icon-small.svg');
const bleed = stripTileClip(full); // opaque full-bleed art for apple-touch / maskable

// The desktop app icon: macOS app icons are the rounded tile at 824/1024 centred on a transparent canvas (Apple's
// template); icon.svg's tile alone runs to the edges and looks oversized in the Dock. Linux uses the same file.
const desktopAssets = new URL('../../desktop/assets/', import.meta.url);
const DESKTOP = 1024;
const TILE = 824;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const render = async (svg, size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    );
    return page.screenshot({ omitBackground: true });
  };
  const desktopIcon = async () => {
    await page.setViewportSize({ width: DESKTOP, height: DESKTOP });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{position:absolute;left:${(DESKTOP - TILE) / 2}px;top:${(DESKTOP - TILE) / 2}px;width:${TILE}px;height:${TILE}px}</style>${full}`,
    );
    return page.screenshot({ omitBackground: true });
  };
  const desktopPng = await desktopIcon();
  // Every render first; files are written only if all succeed.
  const out = {
    'icon-192.png': await render(full, 192),
    'icon-512.png': await render(full, 512),
    'apple-touch-icon.png': await render(bleed, 180),
    'icon-maskable-512.png': await render(bleed, 512),
    'favicon.ico': packIco([
      { size: 16, png: await render(small, 16) },
      { size: 32, png: await render(small, 32) },
      { size: 48, png: await render(full, 48) },
    ]),
  };
  for (const [name, buf] of Object.entries(out)) writeFileSync(new URL(name, pub), buf);
  mkdirSync(desktopAssets, { recursive: true });
  writeFileSync(new URL('icon.png', desktopAssets), desktopPng);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
