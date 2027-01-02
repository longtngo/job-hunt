// Reading the application form (design §4.2, I10, I13, I14) in Playwright: one page.evaluate of the shared reader
// (libs/shared/src/form-scan.ts).
import type { Page } from 'playwright';
import { rsHelper } from '@jh/shared';
import { type Known, type PageRead, scan, scanArgs } from '@jh/shared/form-scan';

export { CONFIRMATION, GREENHOUSE_HOSTS, isSecret, REQUIRED_MARK, SHOWN } from '@jh/shared/form-scan';
export type { Control, Field, PageRead } from '@jh/shared/form-scan';

export const field = (id: string) => `[data-jh-f="${id}"]`;
export const control = (id: string) => `[data-jh-c="${id}"]`;

export async function readPage(
  page: Page,
  known: Known,
): Promise<PageRead & { nextId: number }> {
  // The react-select helper (idempotent) answers the reader's ask in the page's world.
  await page.evaluate(rsHelper);
  const r = await page.evaluate(scan, scanArgs(known));
  return { url: page.url(), ...r };
}
