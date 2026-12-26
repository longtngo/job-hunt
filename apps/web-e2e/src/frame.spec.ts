import { expect, test } from '@playwright/test';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// Any site could frame the app and use a click inside the frame to lend user activation to the top page.
test('the app refuses to be framed', async ({ request }) => {
  for (const path of ['/', '/settings?section=extension', '/x/y']) {
    const res = await request.get(path);
    expect(res.headers()['content-security-policy'], path).toContain("frame-ancestors 'none'");
    expect(res.headers()['x-frame-options'], path).toBe('DENY');
  }
});
