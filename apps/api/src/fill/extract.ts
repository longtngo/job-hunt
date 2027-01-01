// Reading the application form (design §4.2, I10, I13, I14) in Playwright: one page.evaluate of the shared reader
// (libs/shared/src/form-scan.ts), and the probes that go through it.
import type { Page } from 'playwright';
import { rsHelper } from '@jh/shared';
import { type Known, type PageRead, type Probe, scan, scanArgs } from '@jh/shared/form-scan';

export { CONFIRMATION, GREENHOUSE_HOSTS, isSecret, REQUIRED_MARK, SHOWN } from '@jh/shared/form-scan';
export type { Control, Field, PageRead } from '@jh/shared/form-scan';

export const field = (id: string) => `[data-jh-f="${id}"]`;
export const control = (id: string) => `[data-jh-c="${id}"]`;

export async function readPage(
  page: Page,
  known: Known,
): Promise<PageRead & { nextId: number }> {
  // The react-select helper (idempotent) answers the reader's ask in the page's world; probe reads need none.
  await page.evaluate(rsHelper);
  const r = await page.evaluate(scan, scanArgs(known));
  return { url: page.url(), ...r };
}

/**
 * Whether each button of a pair is pressed, in order: [] when the pair is not shown. The pair is found by the page read's
 * own rule (it runs the reader's `pairOf` in the page, so the two cannot differ). A name two pairs share finds none.
 */
export async function pairPressed(page: Page, probe: Probe): Promise<boolean[]> {
  const r = await page.evaluate(scan, scanArgs({ formKnown: false, written: {}, nextId: 0 }, probe));
  return (r as unknown as { pressed: boolean[] }).pressed;
}

/**
 * Whether the page is a sign-in wall, by the reader's own rules. It changes nothing in the page: no stamp, no scroll.
 */
export async function atSignInWall(page: Page): Promise<boolean> {
  const args = scanArgs({ formKnown: false, written: {}, nextId: 0 }, { name: null, id: '', wall: true });
  return ((await page.evaluate(scan, args)) as unknown as { signIn: boolean }).signIn;
}

/** Whether that click or Enter would press a control that sends the form, by the reader's own rules. It changes nothing. */
export async function pressesSend(page: Page, press: NonNullable<Probe['press']>): Promise<boolean> {
  const args = scanArgs({ formKnown: true, written: {}, nextId: 0 }, { name: null, id: '', wall: true, press });
  return ((await page.evaluate(scan, args)) as unknown as { sends: boolean }).sends;
}

/** What the react-select box stamped `id` shows, by the page read's own rule (so a pick's read-back is what the next read returns); [] when it is none. */
export async function rsShows(page: Page, id: string): Promise<string[]> {
  const r = await page.evaluate(scan, scanArgs({ formKnown: false, written: {}, nextId: 0 }, { name: null, id, rs: true }));
  return (r as unknown as { shows: string[] }).shows;
}
