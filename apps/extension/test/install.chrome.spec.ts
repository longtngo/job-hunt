// First install opens Options once; an update does not (design section 4 step 4, invariant I17). Real Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchWithExtension, type Harness } from './harness';
import { TEXTS } from '../src/texts';

describe('install (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
  });
  afterAll(async () => {
    await h.close();
  });

  const optionsTabs = (): number => h.context.pages().filter((p) => p.url().endsWith('/options.html')).length;
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  it('first install opens Options once', () => {
    // The harness throws before returning if the install tab never opened, so the flag is a guard on that contract.
    expect(h.optionsOpenedAtLaunch).toBe(true);
    expect(optionsTabs()).toBe(0); // the harness closed it
  });

  it('an update does not open Options', async () => {
    const id = new URL(h.worker.url()).host;
    const ext = await h.context.newPage();
    await ext.goto('chrome://extensions');
    const before = h.consoleLines.length;
    await ext.evaluate(async (extId) => {
      // developerPrivate exists on chrome://extensions pages only; Developer mode must be on or a reload disables an unpacked extension.
      const dp = (chrome as unknown as { developerPrivate: Record<string, (...a: unknown[]) => Promise<unknown>> }).developerPrivate;
      await dp.updateProfileConfiguration({ inDeveloperMode: true });
      await dp.reload(extId);
    }, id);
    await h.waitForConsole((l, ) => l.text === '[jh] installed: update' && h.consoleLines.indexOf(l) >= before);
    const state = await ext.evaluate(async (extId) => {
      const dp = (chrome as unknown as { developerPrivate: Record<string, (...a: unknown[]) => Promise<{ state: string }>> }).developerPrivate;
      return (await dp.getExtensionInfo(extId)).state;
    }, id);
    expect(state).toBe('ENABLED');
    // An install open appeared 200-500 ms after the worker was ready: watch 1.5 s for any Options tab.
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      expect(optionsTabs()).toBe(0);
      await sleep(100);
    }
  });

  it('Test success adds the reload line', async () => {
    const worker = h.context.serviceWorkers()[0] ?? (await h.context.waitForEvent('serviceworker'));
    const host = new URL(worker.url()).host;
    await worker.evaluate((address) => chrome.storage.local.set({ address }), h.api.origin);
    const page = await h.context.newPage();
    await page.goto(`chrome-extension://${host}/options.html`);
    await page.locator('#test').click();
    await expect.poll(() => page.locator('#result').textContent()).toContain(TEXTS.reloadAppTab);
    expect(await page.locator('#result').textContent()).toContain(TEXTS.answered);
  });
});
