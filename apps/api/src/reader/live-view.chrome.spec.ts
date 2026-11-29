// The screencast on real headless Chrome, an animated loopback page: the ack delay (B3) caps the frame rate.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { startFixtureServer } from '../test/fixture-server';
import { startScreencast } from './live-view';

const ANIMATED = `<body><script>let n=0;(function f(){document.body.style.background='hsl('+(n++*7%360)+',70%,50%)';requestAnimationFrame(f)})()</script></body>`;

/** Frames per second the screencast delivers from an animated page over 2 s, with `gapMs` between acks. */
async function rate(gapMs: number | undefined): Promise<number> {
  const server = await startFixtureServer({ '/': { html: ANIMATED } });
  const dir = mkdtempSync(join(tmpdir(), 'jh-apply-'));
  const ctx = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: true, serviceWorkers: 'block', args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(server.url('/'));
    const cdp = await ctx.newCDPSession(page);
    let n = 0;
    await startScreencast(cdp, () => void n++, gapMs);
    await new Promise((r) => setTimeout(r, 500)); // warm-up
    const from = n;
    await new Promise((r) => setTimeout(r, 2000));
    return (n - from) / 2;
  } finally {
    await ctx.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
}

describe('startScreencast on an animated page (B3)', () => {
  it('with a 100 ms ack gap: at most 11 frames per second', async () => {
    const fps = await rate(100);
    console.log(`B3 measured: gap 100 ms = ${fps} frames/s`);
    expect(fps).toBeLessThanOrEqual(11);
    expect(fps).toBeGreaterThan(3); // still streaming
  }, 60_000);

  it('with no gap (the LinkedinViewer): every frame is acked at once', async () => {
    const fps = await rate(undefined);
    console.log(`B3 measured: no gap = ${fps} frames/s`);
    expect(fps).toBeGreaterThan(20);
  }, 60_000);

  it('with a gap: a change on a page gone still is still delivered', async () => {
    const server = await startFixtureServer({ '/': { html: ANIMATED } });
    const dir = mkdtempSync(join(tmpdir(), 'jh-apply-'));
    const ctx = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: true, serviceWorkers: 'block', args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto(server.url('/'));
      const cdp = await ctx.newCDPSession(page);
      let n = 0;
      await startScreencast(cdp, () => void n++, 100);
      await new Promise((r) => setTimeout(r, 500));
      await page.evaluate(() => { window.requestAnimationFrame = () => 0; }); // the animation stops after the next paint
      await new Promise((r) => setTimeout(r, 600));
      const still = n;
      await new Promise((r) => setTimeout(r, 600));
      expect(n).toBe(still); // nothing paints: no frames
      await page.evaluate(() => { document.body.style.background = 'red'; });
      await new Promise((r) => setTimeout(r, 600));
      expect(n).toBeGreaterThan(still); // the last change arrived
    } finally {
      await ctx.close().catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
      await server.close();
    }
  }, 60_000);
});
