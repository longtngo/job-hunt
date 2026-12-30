import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { barReady, noOverflow, openSettings, patientMenus, settingsPage } from './support';

// Skills from reports on the real API, the fake AI and the stub reports-mcp: it writes the profile, My skills and the AI tools, and puts them back.
// Serial, and each test goes on from the one before: no read, a free read, a read with the AI, then the found list.
test.describe.configure({ mode: 'serial' });
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
// Made-up skills, none of them on any list. The long one has no space to wrap at.
const LONG = 'Hyperconvergedobservabilityorchestrationplatform';
const NAMES = ['Zorblang', 'Quillstack', 'Brambleq', 'Cindervault', 'Dovetailer', 'Emberline', 'Fernwork', 'Glimmerd', 'Harborkit', 'Inkwellx', 'Junipero', 'Kettlebase', 'Lanternry', 'Mossgate'];

let linkedin: string | null;
let root: string;
let toolId: number;
let problems: string[];

/** A report as the reader finds it: `<root>/<folder>/<month>/<day>/<day>-<name>.md`. */
function report(folder: string, name: string, text: string) {
  const dir = join(root, folder, '2026-12', '2026-12-01');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `2026-12-01-${name}.md`), text);
}
const beside = (name: string) => join(dirname(root), `t8-reports-${name}`);
const mine = async (request: APIRequestContext) => ((await (await request.get('/api/skills')).json()) as { skills: { name: string }[] }).skills.map((s) => s.name);
const state = async (request: APIRequestContext) => ((await (await request.get('/api/report-skills')).json()) as { state: string }).state;

const box = (page: Page) => page.locator('[data-source]').filter({ hasText: /your reports/i });
const badge = (page: Page, name: string) => page.locator(`li[data-found="${name}"]`);
const nameOf = (page: Page, name: string) => badge(page, name).locator('button[aria-haspopup]');
const bar = (page: Page) => page.locator('[data-message-bar]');
async function open(page: Page) {
  await page.goto('/');
  await openSettings(page);
  await settingsPage(page, 'My skills').click();
  await expect(box(page)).toBeVisible();
}
/** The two-press button. It does not count a second press that comes too fast, and nothing on screen says when that is over. */
async function confirm(page: Page, label: string) {
  await box(page).getByRole('button', { name: label }).click();
  const again = box(page).getByRole('button', { name: 'Confirm?' });
  await expect(async () => {
    if (await again.isVisible()) await again.click();
    await expect(box(page).getByText('Reading your reports', { exact: true })).toBeVisible({ timeout: 1000 });
  }).toPass(WAIT);
}

test.beforeAll(async ({ request }) => {
  const { reportsRoot } = (await (await request.get('/api/ai-tools', { headers: H })).json()) as { reportsRoot: string };
  root = join(dirname(reportsRoot), 't8-reports');
  report('widgets', 'first', `# Made-up widget press\n\nSkills used: ${[LONG, ...NAMES.slice(0, 7)].join(', ')}\n`);
  report('widgets', 'second', `# Made-up widget belt\n\nSkills used: ${[LONG, 'Zorblang', ...NAMES.slice(7)].join(', ')}\n`);
  report('gadgets', 'third', '# Made-up gadget mill\n\nWe rebuilt the mill.\n\nFake-skill: Fluxcapacitor\n');
  linkedin = ((await (await request.get('/api/profile/linkedin-text')).json()) as { text: string | null }).text;
  // My skills shows the reports only under a list of its own.
  expect((await request.patch('/api/profile', { headers: H, data: { linkedinText: 'Senior engineer. Builds TypeScript services.' } })).ok()).toBe(true);
  await expect.poll(async () => ((await (await request.get('/api/skills')).json()) as { list: { state: string } }).list.state, WAIT).toBe('done');
  const added = await request.post('/api/ai-tools/servers', { headers: H, data: { kind: 'reports', name: 'Reports', root, include: ['widgets', 'gadgets'] } });
  expect(added.ok()).toBe(true);
  toolId = ((await added.json()) as { id: number }).id;
});

test.afterAll(async ({ request }) => {
  rmSync(beside('hold'), { force: true });
  await request.delete(`/api/ai-tools/servers/${toolId}`, { headers: H, data: {} });
  await request.put('/api/skills', { headers: H, data: { edits: Object.fromEntries([LONG, ...NAMES, 'Fluxcapacitor'].map((n) => [n, null])) } });
  await request.patch('/api/profile', { headers: H, data: { linkedinText: linkedin } });
  rmSync(root, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await patientMenus(page);
  problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  // A request the browser drops as the page is left is not a failure.
  page.on('requestfailed', (r) => { if (r.failure()?.errorText !== 'net::ERR_ABORTED') problems.push(`${r.failure()?.errorText} ${r.url()}`); });
});
test.afterEach(() => expect(problems).toEqual([]));

test('a folder left out changes the count and the cost, and stays out', async ({ page }) => {
  await open(page);
  await expect(box(page)).toContainText('3 reports.');
  await expect(box(page)).toContainText('1 needs AI, which uses your plan: a few minutes.');
  await box(page).getByRole('button', { name: 'Choose folders' }).click();
  const gadgets = box(page).getByRole('checkbox', { name: /gadgets/ });
  await gadgets.click();
  await expect(box(page)).toContainText('2 reports. 1 folder left out.');
  await expect(box(page)).toContainText('They name their own skills: no AI needed.');
  await page.reload();
  await expect(box(page)).toContainText('2 reports. 1 folder left out.');
  await box(page).getByRole('button', { name: 'Choose folders' }).click();
  await expect(gadgets).not.toBeChecked();
  // Still counted, by its file names alone.
  await expect(box(page).locator('label', { hasText: 'gadgets' })).toContainText('1');
});

test('read with no AI, say why a skill was found, add it to My skills and Undo', async ({ page, request }) => {
  await open(page);
  await box(page).getByRole('button', { name: 'Read my reports' }).click();
  await expect(box(page)).toContainText('Your reports are read', WAIT);
  await nameOf(page, 'Zorblang').click();
  const why = page.getByRole('dialog', { name: 'Zorblang' });
  await expect(why).toContainText('Used in 2 reports');
  await expect(why).toContainText('Made-up widget belt');
  await expect(why).toContainText('widgets, Dec 1');
  await why.getByRole('button', { name: 'Close' }).click();
  // A double click opens it and leaves it open.
  await nameOf(page, 'Zorblang').dblclick();
  await expect(why).toBeVisible();
  await why.getByRole('button', { name: 'Close' }).click();

  await badge(page, 'Zorblang').getByRole('button', { name: 'I have Zorblang' }).click();
  await expect(bar(page)).toContainText('Zorblang added to My skills');
  await expect(page.locator('[data-skill="zorblang"]')).toContainText('You added it');
  expect(await mine(request)).toContain('Zorblang');
  await barReady(page);
  await bar(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('[data-skill="zorblang"]')).toHaveCount(0);
  await expect(badge(page, 'Zorblang').getByRole('button', { name: 'I have Zorblang' })).toBeVisible();
  expect(await mine(request)).not.toContain('Zorblang');
});

test('a report that needs AI: confirm, stop while it is being read, go on', async ({ page, request }) => {
  await open(page);
  await box(page).getByRole('button', { name: 'Choose folders' }).click();
  await box(page).getByRole('checkbox', { name: /gadgets/ }).click();
  await expect(box(page)).toContainText('1 new report since.');
  // reports-mcp does not answer its read while this file stands.
  writeFileSync(beside('hold'), '');
  rmSync(beside('reading'), { force: true });
  await confirm(page, 'Read new reports');
  await expect.poll(() => existsSync(beside('reading')), WAIT).toBe(true);
  await expect(box(page).getByRole('status')).toHaveText('2 of 3. You can leave this page.');
  await box(page).getByRole('button', { name: 'Stop' }).click();
  await expect(box(page)).toContainText('You stopped reading your reports');
  await expect(box(page)).toContainText('2 of 3 are read and kept.');
  expect(await state(request)).toBe('stopped');
  await expect(badge(page, 'Fluxcapacitor')).toHaveCount(0);

  // Held again: a read that is over at once never shows as one.
  await confirm(page, 'Go on');
  rmSync(beside('hold'));
  await expect(box(page)).toContainText('Your reports are read', WAIT);
  await expect(box(page)).toContainText('No new reports since.');
  await expect(badge(page, 'Fluxcapacitor')).toBeVisible();
  expect(await state(request)).toBe('done');
});

test.describe('phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('12 badges, and the box and why a skill was found stay inside the window', async ({ page }) => {
    await page.goto('/?tab=settings&section=skills');
    await expect(page.locator('li[data-found]')).toHaveCount(12);
    await expect(badge(page, LONG)).toBeVisible();
    await box(page).getByRole('button', { name: 'Choose folders' }).tap();
    const inside = async (of: ReturnType<typeof box>) => {
      const r = (await of.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(390);
    };
    await inside(box(page));
    expect(await noOverflow(page)).toBe(true);
    // A name with no space wraps inside its badge.
    expect(await nameOf(page, LONG).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await nameOf(page, LONG).tap();
    const why = page.getByRole('dialog', { name: LONG });
    await expect(why).toContainText('Used in 2 reports');
    await why.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished))); // measure at rest
    await inside(why);
    // Neither does its own text reach past it.
    expect(await why.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(await noOverflow(page)).toBe(true);
  });
});

test('by keyboard: open and close why a skill was found, and + keeps focus on the badge', async ({ page, request }) => {
  await open(page);
  const name = nameOf(page, 'Quillstack');
  await name.focus();
  await page.keyboard.press('Enter');
  const why = page.getByRole('dialog', { name: 'Quillstack' });
  await expect(why.getByRole('heading', { name: 'Quillstack' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(why).toHaveCount(0);
  await expect(name).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(badge(page, 'Quillstack').getByRole('button', { name: 'I have Quillstack' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(bar(page)).toContainText('Quillstack added to My skills');
  await expect(badge(page, 'Quillstack').getByRole('button', { name: 'Remove Quillstack' })).toBeVisible();
  await expect(name).toBeFocused();
  expect(await mine(request)).toContain('Quillstack');
});
