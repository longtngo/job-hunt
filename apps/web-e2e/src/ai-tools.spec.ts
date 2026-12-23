import { expect, test } from '@playwright/test';
import { noOverflow, openSettings } from './support';

test.describe.configure({ mode: 'serial' });

test('AI tools: add Reports, tick it for essays, turn it off, remove it', async ({ page }) => {
  // Essay drafts show only while Apply for me is on; the fresh e2e home has it off and the switch is shared, so only this page's read is on.
  await page.route((u) => u.pathname === '/api/apply', (route) => route.request().method() === 'GET' ? route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } }) : route.fallback());
  await page.goto('/');
  await openSettings(page);
  await page.getByRole('tab', { name: 'AI tools' }).click();
  await expect(page.getByText('No MCP servers yet', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Add server' }).click();
  await expect(page.getByLabel(/^Custom MCP server/)).toBeEnabled();
  await page.getByLabel(/^Reports/).check();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByLabel('atlas')).toBeChecked();
  await expect(page.getByLabel('job-hunt')).toBeChecked();
  await expect(page.getByText('atlas').locator('..').getByText('1 file')).toBeVisible();
  await expect(page.getByText('job-hunt').locator('..').getByText('1 file')).toBeVisible();
  await page.getByRole('button', { name: 'Test and add' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Connected · 3 tools' })).toBeVisible();
  const essay = page.getByLabel('Essay drafts may use Reports');
  await expect(essay).toBeChecked();

  // 390 px: nothing scrolls sideways. Measured in the browser, the document and the active panel.
  await page.setViewportSize({ width: 390, height: 844 });
  // Polled: crossing 840 px swaps the bar for the phone's in React, a frame after the resize itself.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  // The Settings tab row is one line that scrolls sideways at phone width: at 390 and 360 px the seven tabs share a row, none overlaps another, and the page itself does not widen.
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    const boxes = await page.getByRole('tab', { name: /^(Profile|Apply for me|Integrations|AI tools|Chat|Labs|Extension)$/ }).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { n: e.textContent, l: r.left, r: r.right, t: r.top, b: r.bottom, fs: getComputedStyle(e).fontSize }; }));
    expect(boxes.map((b) => b.n)).toEqual(['Profile', 'Apply for me', 'Integrations', 'AI tools', 'Chat', 'Labs', 'Extension']);
    for (const b of boxes) { expect(b.fs).toBe('14px'); }
    expect(boxes.every((b) => Math.abs(b.t - boxes[0].t) < 1)).toBe(true); // one row, no wrap
    expect(await page.getByRole('tablist').last().evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // so it scrolls sideways
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(a.r <= b.l + 0.5 || b.r <= a.l + 0.5 || a.b <= b.t + 0.5 || b.b <= a.t + 0.5).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole('tab', { name: 'Labs' }).click(); // Labs may start off-screen: it scrolls into view and is clickable
    await expect(page.getByRole('heading', { name: 'Labs' })).toBeVisible();
    await page.getByRole('tab', { name: 'AI tools' }).focus();
    await page.keyboard.press('ArrowRight'); // roving focus follows the DOM order
    await expect(page.getByRole('tab', { name: 'Chat' })).toBeFocused();
    await page.getByRole('tab', { name: 'AI tools' }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // The folder list itself: a long name (a work folder, so it shows its label) wraps; the list does not scroll sideways and the label and count stay inside it.
  await page.getByText(/^Folders it may read/).click();
  const list = page.getByTestId('folder-list');
  await expect(list.getByText('uniuni_api_business_application')).toBeVisible();
  expect(await list.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const row = list.locator('label', { hasText: 'uniuni_api_business_application' });
  for (const part of [row.getByText('· work'), row.getByText('1 file')]) {
    const [p, l] = await Promise.all([part.boundingBox(), list.boundingBox()]);
    expect(p!.x + p!.width).toBeLessThanOrEqual(l!.x + l!.width);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole('switch', { name: 'Reports' }).click();
  await expect(page.getByText('Off: not offered to any feature, nothing is started.')).toBeVisible();
  await expect(essay).toBeDisabled();

  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm?', exact: true }).click();
  await expect(page.getByText('No MCP servers yet', { exact: true })).toBeVisible();
});

test('AI tools: add a second report folder through the UI, tick it, remove it with a confirm', async ({ page, request }) => {
  const { reportsRoot } = (await (await request.get('/api/ai-tools', { headers: { 'x-job-hunt': '1' } })).json()) as { reportsRoot: string };
  const cents = reportsRoot.replace(/reports$/, 'cents-reports');
  await page.goto('/');
  await openSettings(page);
  await page.getByRole('tab', { name: 'AI tools' }).click();
  await page.getByRole('button', { name: 'Add server' }).click();
  await page.getByLabel(/^Reports/).check();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Test and add' }).click();
  await page.getByRole('button', { name: '+ Add report folder' }).click();
  await page.getByLabel('Report folder').fill(cents);
  await page.getByRole('button', { name: 'Find folders' }).click();
  await expect(page.getByLabel('essays')).toBeChecked();
  await page.getByRole('button', { name: 'Add folder' }).click();
  await expect(page.getByText('Your engineering reports in 2 folders, read-only.')).toBeVisible();
  await expect(page.getByText(cents, { exact: true })).toBeVisible();
  await page.getByText('Command').click();
  await expect(page.getByText(new RegExp(`--dir=${reportsRoot} --dir=${cents} --include=reports/atlas,reports/job-hunt,cents-reports/essays --max-calls=`))).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Connected · 3 tools' })).toBeVisible();
  const trash = page.getByRole('button', { name: 'Remove root cents-reports' });
  await trash.click();
  await expect(trash).toHaveText('Confirm?');
  await trash.click();
  await expect(page.getByText(cents, { exact: true })).toHaveCount(0);
  await expect(page.getByText(`Your engineering reports in ${reportsRoot}, read-only.`)).toBeVisible(); // back to the single-root description
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm?', exact: true }).click();
  await expect(page.getByText('No MCP servers yet', { exact: true })).toBeVisible();
});
