// The two Options switches (showPlus, showMenu): absent reads as on; plus signs follow the switch in an already-open
// tab; the right-click item follows its switch, including across an extension update. Real Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page, Worker } from 'playwright';
import { launchWithExtension, seedRules, type Harness } from './harness';

const JOB = 'https://boards.greenhouse.io/acme/jobs/1234567890';
const html = `<!doctype html><html><body><ul><li><a href="${JOB}">Engineer</a></li></ul></body></html>`;

describe('Options switches (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  afterAll(async () => {
    await h.close();
  });

  const set = (v: Record<string, unknown>): Promise<unknown> => h.worker.evaluate((x) => chrome.storage.local.set(x), v);
  const unset = (k: string): Promise<unknown> => h.worker.evaluate((x) => chrome.storage.local.remove(x), k);
  const pluses = (p: Page): Promise<number> => p.locator('span[data-jh-plus]').count();
  const corner = (p: Page): Promise<number> => p.locator('span[data-jh-corner]').count();
  /** Whether the right-click item exists: update() sets lastError for an id that is not there. */
  const menuPresent = (worker: Worker = h.worker): Promise<boolean> =>
    worker.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          chrome.contextMenus.update('jh-send', {}, () => resolve(chrome.runtime.lastError === undefined));
        }),
    );
  /** The worker after a reload: the old handle is dead, so take the live one that is not it. */
  const newWorker = async (): Promise<Worker> => {
    for (let i = 0; i < 100; i++) {
      const w = h.context.serviceWorkers().find((x) => x !== h.worker && x.url().startsWith('chrome-extension://'));
      if (w) return w;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no worker after the reload');
  };
  const open = async (corner = true): Promise<Page> => {
    const p = await h.context.newPage();
    await p.goto(await h.serveFixture(html), { waitUntil: 'load' });
    if (corner) await p.waitForSelector('span[data-jh-corner]', { state: 'attached' });
    return p;
  };

  it('plus signs follow the switch in the same open tab, the corner stays', async () => {
    await unset('showPlus');
    const p = await open();
    await expect.poll(() => pluses(p)).toBe(1);
    await set({ showPlus: false });
    await expect.poll(() => pluses(p)).toBe(0);
    expect(await corner(p)).toBe(1);
    await set({ showPlus: true });
    await expect.poll(() => pluses(p)).toBe(1); // exactly one: a second start must not double them
    await p.close();
  });

  it('a page loaded with the switch off has no plus and keeps the corner', async () => {
    await set({ showPlus: false });
    const p = await open();
    await p.waitForTimeout(500);
    expect(await pluses(p)).toBe(0);
    expect(await corner(p)).toBe(1);
    await p.close();
    await unset('showPlus');
  });

  it('a hidden site stays plus-free when the switch goes off and on', async () => {
    const p = await open();
    await expect.poll(() => pluses(p)).toBe(1);
    await set({ hidden: ['127.0.0.1', 'localhost'] });
    await p.close();
    const q = await open(false); // loaded after the site was hidden: no corner, no plus
    await q.waitForTimeout(500);
    expect(await pluses(q)).toBe(0);
    await set({ showPlus: false });
    await set({ showPlus: true });
    await q.waitForTimeout(500);
    expect(await pluses(q)).toBe(0);
    await q.close();
    await set({ hidden: [] });
  });

  it('the right-click item follows showMenu', async () => {
    await unset('showMenu');
    await set({ showMenu: false });
    await expect.poll(() => menuPresent()).toBe(false);
    await set({ showMenu: true });
    await expect.poll(() => menuPresent()).toBe(true);
  });

  it('options checkboxes start checked and unchecking writes false', async () => {
    await unset('showPlus');
    await unset('showMenu');
    const w = new URL(h.worker.url());
    const url = `${w.protocol}//${w.host}/options.html`;
    const p = await h.context.newPage();
    await p.goto(url, { waitUntil: 'load' });
    await expect.poll(() => p.locator('#show-plus').isChecked()).toBe(true);
    await expect.poll(() => p.locator('#show-menu').isChecked()).toBe(true);
    await p.locator('#show-plus').uncheck();
    await p.locator('#show-menu').uncheck();
    const read = (): Promise<unknown> => h.worker.evaluate(() => chrome.storage.local.get(['showPlus', 'showMenu']));
    await expect.poll(read).toEqual({ showPlus: false, showMenu: false });
    await p.close();
  });

  // Last: the reload kills the harness's worker handle.
  it('an update keeps the item off when showMenu is false, and creates it when absent', async () => {
    const id = new URL(h.worker.url()).host;
    const reload = async (): Promise<void> => {
      const ext = await h.context.newPage();
      await ext.goto('chrome://extensions');
      const before = h.consoleLines.length;
      await ext.evaluate(async (extId) => {
        const dp = (chrome as unknown as { developerPrivate: Record<string, (...a: unknown[]) => Promise<unknown>> }).developerPrivate;
        await dp.updateProfileConfiguration({ inDeveloperMode: true });
        await dp.reload(extId);
      }, id);
      await h.waitForConsole((l) => l.text === '[jh] installed: update' && h.consoleLines.indexOf(l) >= before);
      await ext.close();
    };
    await set({ showMenu: false });
    await reload();
    const worker = await newWorker();
    await new Promise((r) => setTimeout(r, 1000)); // an item the update wrongly created has landed by now
    expect(await menuPresent(worker)).toBe(false);
    await worker.evaluate(() => chrome.storage.local.remove('showMenu'));
    await reload();
    const again = await newWorker();
    await expect.poll(() => menuPresent(again)).toBe(true); // control: the same reload creates it when the switch is not off
  });
});
