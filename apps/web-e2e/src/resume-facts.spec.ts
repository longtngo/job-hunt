import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { patientMenus } from './support';

// A fact from a context folder in one job's review (backlog 300), on the real API: the fake AI takes the `Fake-fact:` line from the real file.
// It writes the shared profile and leaves it as it found it, as job-resume.spec does.
test.beforeEach(({ page }) => patientMenus(page));
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
const RESUME = ['Summary', 'I build web services.', 'Experience', 'Engineer', 'Acme • Jan 2020 - Present',
  '- Ran Postgres in production', '- Built the ledger export', '- Wrote the nightly reports', '- Reviewed the team code'].join('\n');
const FACT = 'Wrote the Terraform modules for the ledger service';
let id: number;
let serverId: number;
let file: string;
let before: { linkedinText: string | null; added: boolean };

const on = async (request: APIRequestContext, value: boolean) => expect((await request.post('/api/career/on', { headers: H, data: { on: value } })).ok()).toBe(true);
const career = async (request: APIRequestContext) => (await (await request.get('/api/career')).json()) as { state: string };
const texts = async (request: APIRequestContext, resumeText: string, linkedinText: string | null) =>
  expect((await request.put('/api/profile', { headers: H, data: { resumeText, linkedinText } })).ok()).toBe(true);

test.beforeAll(async ({ request }) => {
  const { text } = (await (await request.get('/api/profile/linkedin-text')).json()) as { text: string | null };
  const { linkedin } = (await (await request.get('/api/integrations')).json()) as { linkedin: { added: boolean } };
  before = { linkedinText: text, added: linkedin.added };
  await on(request, false);
  await texts(request, RESUME, null);
  const made = await request.post('/api/jobs/manual', { headers: H, data: { company: 'Basalt Works', title: 'Platform Engineer', description: 'Build the platform.\nNeeds: PostgreSQL=Postgres, Terraform' } });
  expect(made.ok()).toBe(true);
  id = ((await made.json()) as { created: { id: number } }).created.id;
  // The API's HOME is the temp dir the config made: ask it for its reports folder.
  const { reportsRoot } = (await (await request.get('/api/ai-tools', { headers: H })).json()) as { reportsRoot: string };
  file = join(reportsRoot, 'atlas', 'ledger-facts.md');
  writeFileSync(file, `# Ledger service\n\nFake-fact: Terraform | ${FACT}\n`);
  const added = await request.post('/api/ai-tools/servers', { headers: H, data: { kind: 'reports', name: 'Ledger folders', root: reportsRoot, include: ['atlas'] } });
  expect(added.ok()).toBe(true);
  serverId = ((await added.json()) as { id: number }).id;
});
// Runs after a failed test too.
test.afterAll(async ({ request }) => {
  rmSync(file, { force: true });
  await request.delete(`/api/ai-tools/servers/${serverId}`, { headers: H });
  await on(request, true);
  await request.delete(`/api/resumes/jobs/${id}`, { headers: H });
  await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  await on(request, false);
  await texts(request, '', before.linkedinText);
  if (!before.added) expect((await request.delete('/api/integrations/linkedin', { headers: H })).ok()).toBe(true);
});

test('a fact from a folder file waits in the review; Yes puts it on the resume and in My career, Undo takes it back', async ({ page, request }) => {
  await on(request, true);
  await expect.poll(async () => (await career(request)).state, WAIT).toBe('done');
  await expect.poll(async () => (await request.post(`/api/resumes/jobs/${id}/make`, { headers: H })).ok(), WAIT).toBe(true);
  await expect.poll(async () => ((await (await request.get(`/api/resumes/jobs/${id}`)).json()) as { state: string }).state, WAIT).toBe('draft');

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/?job=${id}`);
  await page.getByRole('tab', { name: 'Resume', exact: true }).click(WAIT);
  await page.locator(`[data-resume-of="${id}"]`).getByRole('button', { name: 'Review resume' }).click();
  const review = page.getByRole('region', { name: 'Resume for Basalt Works' });
  const fact = review.getByRole('listitem').filter({ hasText: 'From: Ledger service' });
  await expect(fact).toContainText(FACT, WAIT);
  await expect(fact).toContainText('The post asks for Terraform');
  await expect(review.getByText('1 fact not answered')).toBeVisible();
  const record = async () => JSON.stringify(await career(request));
  expect(await record()).not.toContain(FACT);

  // A press just after the box was drawn is taken for one meant for what stood there.
  await page.waitForTimeout(900);
  await fact.getByRole('button', { name: 'Yes, I did this' }).click();
  await expect(fact).toContainText('In My career and on this resume', WAIT);
  const cards = review.getByRole('list', { name: 'Changes' });
  await expect(cards).toContainText(FACT);
  expect(await record()).toContain(FACT);

  await page.waitForTimeout(900);
  await fact.getByRole('button', { name: `Undo: ${FACT}` }).click();
  await expect(fact.getByRole('button', { name: 'Yes, I did this' })).toBeVisible(WAIT);
  await expect(cards).not.toContainText(FACT);
  expect(await record()).not.toContain(FACT);
});
