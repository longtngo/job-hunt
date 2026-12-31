import { expect, test, type APIRequestContext } from '@playwright/test';

// Wording suggestions for the general resume, the whole path on the real API with the fake AI and real Chrome printing. It writes the shared
// profile and leaves it as it found it: this file is in the shared-profile project (one worker).
const H = { 'x-job-hunt': '1' };
const WAIT = { timeout: 30_000 };
// The fake reader takes the job's lines. Postgres is what jobs call PostgreSQL; Terraform is nowhere.
const RESUME = ['Summary', 'I build web services.', 'Experience', 'Engineer', 'Quillwork • Jan 2020 - Present', '- Ran Postgres in production', '- Built the ledger export'].join('\n');
const COMPANIES = ['Wording One', 'Wording Two', 'Wording Three'];
const ids: number[] = [];
let before: { linkedinText: string | null; added: boolean };

const on = async (request: APIRequestContext, value: boolean) => expect((await request.post('/api/career/on', { headers: H, data: { on: value } })).ok()).toBe(true);
const state = async (request: APIRequestContext) => ((await (await request.get('/api/career')).json()) as { state: string }).state;
const texts = async (request: APIRequestContext, resumeText: string, linkedinText: string | null) =>
  expect((await request.put('/api/profile', { headers: H, data: { resumeText, linkedinText } })).ok()).toBe(true);
const found = async (request: APIRequestContext) => ((await (await request.get('/api/resumes/general/wording')).json()) as { needsMatches: boolean }).needsMatches;

test.beforeAll(async ({ request }) => {
  const { text } = (await (await request.get('/api/profile/linkedin-text')).json()) as { text: string | null };
  const { linkedin } = (await (await request.get('/api/integrations')).json()) as { linkedin: { added: boolean } };
  before = { linkedinText: text, added: linkedin.added };
  await on(request, false);
  await texts(request, RESUME, null);
  await on(request, true);
  await expect.poll(() => state(request), WAIT).toBe('done');
  await expect.poll(async () => ((await (await request.get('/api/skills')).json()) as { list: { state: string } }).list.state, WAIT).toBe('done');
  // Three jobs make a term one that "many jobs" ask for.
  for (const company of COMPANIES) {
    const made = await request.post('/api/jobs/manual', { headers: H, data: { company, title: 'Ledger Engineer', description: 'Build the ledger.\nNeeds: PostgreSQL=Postgres, Terraform' } });
    expect(made.ok()).toBe(true);
    const { id } = ((await made.json()) as { created: { id: number } }).created;
    ids.push(id);
    expect((await request.post(`/api/jobs/${id}/skills`, { headers: H })).ok()).toBe(true);
  }
});
// Runs after a failed test too.
test.afterAll(async ({ request }) => {
  for (const id of ids) await request.patch(`/api/jobs/${id}`, { headers: H, data: { archived: true } });
  await on(request, false);
  await texts(request, '', before.linkedinText);
  if (!before.added) expect((await request.delete('/api/integrations/linkedin', { headers: H })).ok()).toBe(true);
});

test('Improve wording, Review, check one, + a skill, Approve, Undo', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  // Their matches are in.
  for (const id of ids) await expect.poll(async () => ((await (await request.get(`/api/jobs/${id}/skills`)).json()) as { result: { items: { name: string }[] } | null }).result?.items.map((i) => i.name), WAIT).toEqual(['PostgreSQL', 'Terraform']);
  expect(await found(request)).toBe(false);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Resumes' }).click();
  const general = page.getByRole('region', { name: 'General resume' });
  await general.getByRole('button', { name: 'Improve wording' }).click();
  await general.getByRole('button', { name: /^Review/ }).click(WAIT);

  const review = page.getByRole('region', { name: 'Wording for your resume' });
  const change = review.getByRole('list', { name: 'Changes' }).getByRole('listitem').filter({ hasText: 'PostgreSQL' }).first();
  await change.getByRole('button', { name: /^Checked: / }).click();
  await expect(change.getByRole('button', { name: /^Checked: / })).toHaveAttribute('aria-pressed', 'true');

  // A phone, at the usual text size and with it doubled: the window never scrolls sideways, and no word or button is cut.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const size of ['200%', '100%']) {
      await page.evaluate((v) => { document.documentElement.style.fontSize = v; }, size);
      await expect(review.getByRole('group', { name: 'View' })).toBeVisible();
      await expect.poll(() => review.evaluate((el) => {
        const bad: string[] = [];
        for (const e of el.querySelectorAll<HTMLElement>('*')) {
          if (!e.checkVisibility() || e.closest('.sr-only') || e.matches('select, input')) continue;
          if (e.getBoundingClientRect().right > innerWidth + 1) bad.push(`past the edge: ${e.textContent?.slice(0, 40)}`);
          if (/auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1) bad.push('scrolls sideways');
        }
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          if (n.parentElement!.closest('.sr-only, select')) continue;
          for (const m of n.textContent!.matchAll(/[A-Za-z]+/g)) {
            const r = document.createRange();
            r.setStart(n, m.index);
            r.setEnd(n, m.index + m[0].length);
            if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) bad.push(`broken word: ${m[0]}`);
          }
        }
        return bad;
      }), `${width} at ${size}`).toEqual([]);
    }
    for (const name of ['I have used Terraform', 'I have not used Terraform']) {
      // Polled: a button eases to its size after the text size changes.
      await expect.poll(async () => { const box = (await review.getByRole('button', { name }).boundingBox())!; return Math.min(box.width, box.height); }, name).toBeGreaterThanOrEqual(44);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await review.getByRole('button', { name: 'I have used Terraform' }).click();
  const form = review.getByRole('form', { name: 'Where you used Terraform' });
  await form.getByRole('combobox').selectOption({ label: 'Quillwork, Engineer' });
  await form.getByRole('textbox').fill('Wrote the Terraform for the ledger service');
  const add = form.getByRole('button', { name: 'Add to my record' });
  // A press just after the form opened is taken for the second of a double press.
  await expect(add).not.toHaveAttribute('data-just-opened');
  await add.click();
  await expect(review.getByText('Terraform added', { exact: true })).toBeVisible(WAIT);

  await review.getByRole('button', { name: 'Approve' }).click();
  const bar = page.locator('[data-message-bar]');
  await expect(bar).toContainText('Approved.', WAIT);
  await expect(general.getByText(/^Approved .*Applications get /)).toBeVisible(WAIT);
  await bar.getByRole('button', { name: 'Undo' }).click();
  // Undo opens the review again, with the draft as it was.
  await expect(review.getByRole('button', { name: 'Approve' })).toBeVisible(WAIT);
  await expect(review.getByText('Terraform added', { exact: true })).toBeVisible();
});
