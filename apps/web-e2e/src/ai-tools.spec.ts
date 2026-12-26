import { expect, test, type Locator } from '@playwright/test';
import { barReady, noOverflow, openSettings, settingsPage, patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

test.describe.configure({ mode: 'serial' });

/** The WCAG contrast of a control's text (or icon) on the paint behind it, translucent layers included: each is drawn over the last. */
const ratio = (control: Locator) => control.evaluate((el) => {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const paint = (colour: string) => { c.fillStyle = colour; c.fillRect(0, 0, 1, 1); };
  const read = () => [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
  const layers: string[] = [];
  for (let e: Element | null = el; e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor);
  paint('white');
  layers.forEach(paint);
  const bg = read();
  paint(getComputedStyle(el).color);
  const fg = read();
  const lum = (v: number[]) => { const [r, g, b] = v.map((x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [x, y] = [lum(fg), lum(bg)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
});

test('AI tools: add Reports, tick it for essays, turn it off, remove it', async ({ page }) => {
  // Essay drafts show only while Apply for me is on; the fresh e2e home has it off and the switch is shared, so only this page's read is on.
  await page.route((u) => u.pathname === '/api/apply', (route) => route.request().method() === 'GET' ? route.fulfill({ json: { enabled: true, now: null, queue: [], finished: [], paused: false, needsYou: 0 } }) : route.fallback());
  await page.goto('/');
  await openSettings(page);
  await settingsPage(page, 'Chat and AI tools').click();
  await expect(page.getByText(/^No tools yet/)).toBeVisible();

  await page.getByRole('button', { name: 'Add a tool' }).click();
  await expect(page.getByRole('button', { name: /^Another tool/ })).toBeEnabled();
  await page.getByRole('button', { name: /^Your reports/ }).click();
  await expect(page.getByLabel('atlas')).toBeChecked();
  await expect(page.getByLabel('job-hunt')).toBeChecked();
  await expect(page.getByText('atlas').locator('..').getByText('1 file')).toBeVisible();
  await expect(page.getByText('job-hunt').locator('..').getByText('1 file')).toBeVisible();
  await page.getByRole('button', { name: 'Test and add' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Connected · 3 tools' })).toBeVisible();
  const essay = page.getByLabel('Essay drafts may use Reports');
  await expect(essay).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Chat may use Reports' })).toBeChecked(); // a new tool is on for the chat

  // 390 px: nothing scrolls sideways. Measured in the browser, the document and the active panel.
  await page.setViewportSize({ width: 390, height: 844 });
  // Polled: crossing 840 px swaps the bar for the phone's in React, a frame after the resize itself.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(await noOverflow(page)).toBe(true);
  // The folder list itself: a long name (a work folder, so it shows its label) wraps; the list does not scroll sideways and the label and count stay inside it.
  await page.getByRole('button', { name: 'Change folders' }).click();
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

  await page.getByRole('switch', { name: 'Use Reports', exact: true }).click();
  await expect(page.getByText('Off: not offered to any feature, nothing is started.')).toBeVisible();
  await expect(essay).toHaveAttribute('aria-disabled', 'true');

  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.waitForTimeout(850); // a double tap is not an answer
  await page.getByRole('button', { name: 'Confirm?', exact: true }).click();
  await expect(page.getByText(/^No tools yet/)).toBeVisible();
});

test('AI tools: add a second report folder through the UI, tick it, remove it with a confirm', async ({ page, request }) => {
  const { reportsRoot } = (await (await request.get('/api/ai-tools', { headers: { 'x-job-hunt': '1' } })).json()) as { reportsRoot: string };
  const cents = reportsRoot.replace(/reports$/, 'cents-reports');
  await page.goto('/');
  await openSettings(page);
  await settingsPage(page, 'Chat and AI tools').click();
  await page.getByRole('button', { name: 'Add a tool' }).click();
  await page.getByRole('button', { name: /^Your reports/ }).click();
  await page.getByRole('button', { name: 'Test and add' }).click();
  await page.getByRole('button', { name: 'Change folders' }).click();
  await page.getByRole('button', { name: '+ Add report folder' }).click();
  await page.getByLabel('Report folder').fill(cents);
  await page.getByRole('button', { name: 'Find folders' }).click();
  await expect(page.getByLabel('essays')).toBeChecked();
  await page.getByRole('button', { name: 'Add folder' }).click();
  await expect(page.getByText('Your engineering reports in 2 folders, read-only.')).toBeVisible();
  await expect(page.getByText(cents, { exact: true })).toBeVisible();
  await page.getByText('Command', { exact: true }).click();
  await expect(page.getByText(new RegExp(`--dir=${reportsRoot} --dir=${cents} --include=reports/atlas,reports/job-hunt,cents-reports/essays --max-calls=`))).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Connected · 3 tools' })).toBeVisible();
  const trash = page.getByRole('button', { name: 'Remove root cents-reports' });
  await trash.click();
  await expect(trash).toHaveText('Confirm?');
  await page.waitForTimeout(850);
  await trash.click();
  await expect(page.getByText(cents, { exact: true })).toHaveCount(0);
  await expect(page.getByText(`Your engineering reports in ${reportsRoot}, read-only.`)).toBeVisible(); // back to the single-root description
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.waitForTimeout(850); // a double tap is not an answer
  await page.getByRole('button', { name: 'Confirm?', exact: true }).click();
  await expect(page.getByText(/^No tools yet/)).toBeVisible();
});

test.describe('phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('by touch: add an MCP server that fails, keep what was typed, switch a tool off and on, focus stays', async ({ page }) => {
    const onBody = () => page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(!document.activeElement || document.activeElement === document.body)))));
    await page.goto('/?tab=settings&section=ai-tools');
    await page.getByRole('button', { name: 'Add a tool' }).tap();
    expect(await onBody()).toBe(false);
    await page.getByRole('button', { name: /^Another tool/ }).tap();
    await page.getByLabel('Name').fill('Notes');
    await page.getByLabel('Command that starts it').fill('node /nope/missing.js');
    await page.getByRole('button', { name: 'Test and add' }).tap();
    await expect(page.getByRole('alert')).toContainText('The tool did not start.');
    await page.getByRole('button', { name: 'Back', exact: true }).tap();
    await page.getByRole('button', { name: /^Another tool/ }).tap();
    await expect(page.getByLabel('Command that starts it')).toHaveValue('node /nope/missing.js');
    await page.getByRole('button', { name: 'Cancel', exact: true }).tap();
    await expect.poll(onBody).toBe(false);
    await page.getByRole('button', { name: 'Add a tool' }).tap();
    await page.getByRole('button', { name: /^Your reports/ }).tap();
    await page.getByRole('button', { name: 'Test and add' }).tap();
    const use = page.getByRole('switch', { name: 'Use Reports', exact: true });
    await expect(use).toBeChecked();
    await expect.poll(onBody).toBe(false);
    await use.tap();
    await expect(use).not.toBeChecked();
    await barReady(page); // the message bar ignores a pointer for its first 350 ms
    await page.getByRole('button', { name: 'Undo' }).tap();
    await expect(use).toBeChecked();
    await expect.poll(onBody).toBe(false);
    expect(await noOverflow(page)).toBe(true);
    // At 200% text the knob of an on switch still ends as far from the edge as it starts from it.
    await page.addStyleTag({ content: 'html { font-size: 32px; }' });
    // Polled: the knob slides to its new place.
    await expect.poll(() => use.evaluate((e) => {
      const knob = getComputedStyle(e, '::after');
      return Math.abs(e.clientWidth - parseFloat(knob.left) - parseFloat(knob.width) - parseFloat(knob.top));
    }), { message: 'the knob ends as far from the edge as it is from the top' }).toBeLessThanOrEqual(3);
    await page.addStyleTag({ content: 'html { font-size: 16px; }' });
    await page.waitForTimeout(2000); // a finger reaches nothing that acts for 2 s after it pressed the message's Undo
    await page.getByRole('button', { name: 'Change folders' }).tap();
    // Remove reads in the dark: its text against what is painted behind it.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => { localStorage.setItem('theme', 'dark'); document.documentElement.classList.add('dark'); });
    // Polled: the colours fade to their new values after the switch.
    for (const name of ['Remove', 'Remove root reports']) await expect.poll(() => ratio(page.getByRole('button', { name, exact: true })), { message: name }).toBeGreaterThanOrEqual(4.5);
    await page.getByRole('button', { name: 'Remove', exact: true }).tap();
    await page.waitForTimeout(850); // a double tap is not an answer
    await page.getByRole('button', { name: 'Confirm?', exact: true }).tap();
    await expect(page.getByText(/^No tools yet/)).toBeVisible();
    await expect.poll(onBody).toBe(false);
  });
});
