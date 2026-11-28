import { expect, test } from '@playwright/test';

const H = { 'x-job-hunt': '1' };

// The Home city "Saved" line, and its error, take the hint's line, so they never move what is below and no empty line is kept for them.
// It writes the profile's Home city and clears it after.
for (const width of [1280, 360])
  for (const outcome of ['saves', 'fails'] as const)
    test(`Home city ${outcome} at ${width}: nothing below moves, and no empty line is kept`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 900 });
      if (outcome === 'fails') await page.route('**/api/profile', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, json: { message: 'boom' } }) : r.continue()));
      try {
        await page.goto('/');
        await page.getByRole('button', { name: 'Profile & settings' }).click();
        const city = page.getByLabel('Home city');
        const field = city.locator('xpath=..');
        const top = () => page.locator('label[for="new-dealbreaker"]').evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
        // Every line of the field shows something: an empty box kept for later would be a gap.
        const empty = () => field.evaluate((f) => [...f.children].filter((c) => c.getBoundingClientRect().height > 0 && !c.textContent?.trim()).length);
        const before = await top();
        expect(await empty()).toBe(0);
        await city.selectOption('Austin, TX');
        const line = outcome === 'saves' ? page.getByRole('status').filter({ hasText: /^Saved$/ }) : page.getByRole('alert').filter({ hasText: "Couldn't save. Your choice was undone." });
        await expect(line).toBeVisible();
        expect(await top()).toBe(before);
        expect(await empty()).toBe(0);
        if (outcome === 'saves') {
          await expect(line).toHaveCount(0, { timeout: 5000 }); // it clears after 2.5 s
          expect(await top()).toBe(before);
        }
      } finally {
        await request.put('/api/profile', { headers: H, data: { homeCity: null } });
      }
    });
