import { expect, test } from '@playwright/test';
import { noOverflow } from './support';

// 390 px: the Settings tab strip scrolls sideways by design. noOverflow skips what sits in it and nothing else.
test('Settings tab strip: the Extension tab scrolls into view and is not an overflow; a plain wide element still is', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?tab=settings&section=extension');
  const trigger = page.getByRole('tab', { name: 'Extension' });
  await expect(trigger).toHaveAttribute('aria-selected', 'true');
  // Scrolled into view on mount: its right edge is inside the strip's.
  await expect.poll(async () => {
    const [t, l] = await Promise.all([trigger.boundingBox(), page.getByRole('tablist').last().boundingBox()]);
    return t!.x + t!.width <= l!.x + l!.width + 1;
  }).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  // Each case is injected into the active panel inside a plain block (#inj); noOverflow must flag it, and pass again once removed.
  const flagged = async (what: string, html: string) => {
    await page.evaluate((h) => {
      const w = document.createElement('div');
      w.id = 'inj';
      w.innerHTML = h;
      document.querySelector('[role="tabpanel"][data-state="active"] [data-slot="tabs-content"][data-state="active"]')!.appendChild(w);
    }, html);
    expect(await noOverflow(page), what).toBe(false);
    await page.evaluate(() => document.getElementById('inj')!.remove());
    expect(await noOverflow(page), `${what} removed`).toBe(true);
  };
  // A too-wide table inside its own overflow-x-auto wrapper (as FeatureGrid has) is still an overflow.
  await flagged('table in wrapper', '<div class="overflow-x-auto"><table><thead><tr><th style="white-space:nowrap;min-width:700px">A very long feature column header</th></tr></thead></table></div>');
  await flagged('plain wide div', '<div style="width:600px;height:10px"></div>');
  // A tab list that does not scroll sideways is not exempt: a too-wide tab in it is still an overflow.
  await flagged('non-scrolling tablist', '<div role="tablist" style="overflow-x:visible"><button role="tab" style="display:block;width:700px;height:10px"></button></div>');
  // overflow-x: auto alone is not enough: this list has nothing to scroll (its wide tab is absolutely placed, outside its scroll area).
  // The wrapper clips the wide tab so the page itself does not widen; only the per-element check can see it.
  await flagged('idle scroller', '<div style="position:relative;overflow:hidden"><div role="tablist" style="overflow-x:auto"><button role="tab" style="position:absolute;width:700px;height:10px"></button></div></div>');
});
