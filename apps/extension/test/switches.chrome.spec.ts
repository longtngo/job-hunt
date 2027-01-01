// The switches (showPlus, showFill, showMenu) and the hidden sites: absent reads as on; an already-open tab follows the
// switch and a site shown again; the right-click item follows its switch, including across an extension update. Real Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page, Worker } from 'playwright';
import { boxOf, FORM } from './fill-press';
import { evaluateInContentWorld, launchWithExtension, seedRules, type Harness } from './harness';
import { TEXTS } from '../src/texts';

const JOB = 'https://boards.greenhouse.io/acme/jobs/1234567890';
const html = `<!doctype html><html><body><ul><li><a href="${JOB}">Engineer</a></li></ul></body></html>`;

const pluses = (p: Page): Promise<number> => p.locator('span[data-jh-plus]').count();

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

  const hook = (p: Page, name: string): Promise<unknown> =>
    evaluateInContentWorld(p, (n) => ((globalThis as Record<string, unknown>)[n as string] as () => number)(), name);

  it('plus signs follow the switch in the same open tab, the corner stays', async () => {
    await unset('showPlus');
    const p = await open();
    await expect.poll(() => pluses(p)).toBe(1);
    const sheets = await hook(p, 'jhLookSheets');
    await set({ showPlus: false });
    await expect.poll(() => pluses(p)).toBe(0);
    expect(await corner(p)).toBe(1);
    await set({ showPlus: true });
    await expect.poll(() => pluses(p)).toBe(1);
    // Restarts reuse the plus sheet: look.ts keeps every sheet it is handed.
    await set({ showPlus: false });
    await expect.poll(() => pluses(p)).toBe(0);
    await set({ showPlus: true });
    await expect.poll(() => pluses(p)).toBe(1);
    expect(await hook(p, 'jhPlusStarts')).toBe(3);
    expect(await hook(p, 'jhLookSheets')).toBe(sheets);
    await p.close();
  });

  it('a `plus` message while the plus is already running starts nothing twice', async () => {
    await unset('showPlus');
    const p = await open();
    await expect.poll(() => pluses(p)).toBe(1);
    expect(await hook(p, 'jhPlusStarts')).toBe(1);
    // onChanged cannot fire without a change, so send the message the worker would: the tab asks `state` again.
    await h.worker.evaluate(async () => {
      for (const t of await chrome.tabs.query({})) if (t.id !== undefined) await chrome.tabs.sendMessage(t.id, { type: 'plus' }).catch(() => undefined);
    });
    await p.waitForTimeout(500);
    expect(await hook(p, 'jhPlusStarts')).toBe(1);
    expect(await pluses(p)).toBe(1);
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

  it('the Fill button follows showFill in the same open tab', async () => {
    const p = await h.context.newPage();
    await p.goto(await h.serveFixture(FORM), { waitUntil: 'load' });
    const pill = () => boxOf(p, 'pill');
    await expect.poll(pill).not.toBeNull();
    await set({ showFill: false });
    await expect.poll(pill).toBeNull();
    expect(await corner(p)).toBe(1);
    await set({ showFill: true });
    await expect.poll(pill).not.toBeNull();
    await p.close();
  });

  it('a hidden site shown again gets the pill, the plus and the corner without a reload', async () => {
    const p = await h.context.newPage();
    await p.goto(await h.serveFixture(`${FORM}<ul><li><a href="${JOB}">Engineer</a></li></ul>`), { waitUntil: 'load' });
    const pill = () => boxOf(p, 'pill');
    await expect.poll(pill).not.toBeNull();
    await expect.poll(() => pluses(p)).toBe(1);
    await p.fill('[name=name]', 'Ada');
    await set({ hidden: ['127.0.0.1', 'localhost'] });
    await expect.poll(() => corner(p)).toBe(0);
    await expect.poll(() => pluses(p)).toBe(0);
    await set({ hidden: [] });
    await expect.poll(() => corner(p)).toBe(1);
    await expect.poll(() => pluses(p)).toBe(1);
    await expect.poll(pill).not.toBeNull();
    expect(await p.inputValue('[name=name]'), 'the page was reloaded').toBe('Ada');
    await p.close();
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

describe('plus off, rules unavailable at load (real Chrome)', () => {
  it('the corner warning dot still clears once the rules arrive', async () => {
    const h = await launchWithExtension();
    try {
      await h.worker.evaluate(() => chrome.storage.local.set({ showPlus: false }));
      await h.worker.evaluate(async () => {
        // The install's own fetch may still be on its way with good rules: let it land before they are dropped.
        await (globalThis as unknown as { jhRefreshRules: () => Promise<unknown> }).jhRefreshRules();
        await chrome.storage.local.remove(['rules']);
      });
      const p = await h.context.newPage();
      await p.goto(await h.serveFixture(html), { waitUntil: 'load' });
      await p.waitForSelector('span[data-jh-corner]', { state: 'attached' });
      const dot = async (): Promise<boolean> => {
        const cdp = await p.context().newCDPSession(p);
        try {
          const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
          return nodes.some((n: { name?: { value?: string } }) => n.name?.value === TEXTS.rulesUnavailable);
        } finally {
          await cdp.detach();
        }
      };
      await expect.poll(dot).toBe(true); // the shape is real: no rules, so the warning dot shows
      await seedRules(h.worker); // the rules become available; the tab's retry loop must pick them up
      await expect.poll(dot, { timeout: 6_000 }).toBe(false);
      expect(await pluses(p)).toBe(0); // and plus is still off
    } finally {
      await h.close();
    }
  });
});
