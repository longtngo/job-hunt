// The bar beside the page's own dialogs, cookie bars and find, and what axe says.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { wait, until, doc, input, FORM, app, page, load, press, drawn, find, by, words, sum, click, focused, shot, notOnBody, filled, overlaps, gone, setup } from './fill-bar';

describe('the fill bar (real Chrome)', () => {
  setup();

  it('I8: a card that replaces the bar takes the cursor with it', async () => {
    await filled();
    await click('undo');
    await sum('Taken out. What you typed stays.');
    app.state.status = 0;
    await click('start');
    await find((d) => d.tag === 'button' && d.text === 'Try again' && d.focused);
    await notOnBody();
  });

  it('I9: an error card is not drawn over a dialog of the page’s own, and M10: Escape closes it from the page', async () => {
    app.state.status = 0;
    await load(doc(FORM));
    await press();
    await find((d) => d.text === 'Close');
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<dialog><p>Terms</p></dialog>');
      document.querySelector('dialog')!.showModal();
    });
    await until(drawn, (all) => all[0]?.hidden === true);
    await shot(`i9-dialog`);
    await page.evaluate(() => document.querySelector('dialog')!.close());
    await find((d) => d.text === 'Close' && !d.hidden);
    await page.focus('[name=nick]');
    await page.keyboard.press('Escape');
    await gone();
    expect(await focused()).toBe('nick');
    // I5: and it stays closed while the person types on.
    for (const n of ['name', 'years']) {
      await page.fill(`[name=${n}]`, '5');
      await page.focus('[name=nick]');
      await wait(900);
      expect(await drawn()).toEqual([]);
    }
  });

  it('M3: Add to Job hunt says it is adding, once', async () => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    app.state.slow = 3_000;
    await filled();
    await click('job');
    await find((d) => d.k === 'job' && d.text === 'Adding...');
    await shot(`m3-adding`);
    await click('job');
    await wait(3_500);
    expect(app.state.added).toEqual([[page.url()]]);
  });

  it.each([[1440, 900], [800, 700]] as const)('M6: at %i the bar moves off a cookie bar and a chat button that stay', async (w, ht) => {
    await page.setViewportSize({ width: w, height: ht });
    await filled(doc(FORM) + '<div style="position:fixed;left:0;bottom:0;width:100%;height:70px;background:#333"><button type="button" id="cookie" style="width:auto;margin:14px 40px">Accept cookies</button></div>');
    await wait(500);
    expect(overlaps((await page.locator('#cookie').boundingBox())!, await by('bar'))).toBe(false);
    await shot(`m6-cookie-${w}`);
  });

  it('M7: Minimise stays in sight over a long list, and a 300-letter title takes one line', async () => {
    app.state.job = { id: 3, title: 'Very senior engineer '.repeat(15), company: 'Acme', read: 'ready' };
    const many = Array.from({ length: 30 }, (_, i) => input(`Question number ${i}`, `m${i}`)).join('');
    await page.setViewportSize({ width: 1024, height: 640 });
    await filled(doc(FORM + many));
    expect((await by('for')).h).toBeLessThan(22);
    expect((await by('for')).label).toContain('Very senior engineer '.repeat(14));
    await click('list');
    await by('rows');
    await shot(`m7-list`);
    const bar = await by('bar');
    await page.mouse.move(bar.x + bar.w / 2, bar.y + bar.h / 2);
    await page.mouse.wheel(0, 3_000);
    await wait(500);
    const [min, now] = [await by('min'), await by('bar')];
    expect(min.y >= now.y && min.y + min.h <= now.y + now.h, JSON.stringify([min.y, now.y])).toBe(true);
    await shot(`m7-scrolled`);
  });

  it('M9: a new press brings back a bar the page took away', async () => {
    await filled();
    await page.evaluate(() => document.querySelector('[data-jh-corner]')!.remove());
    await wait(600);
    await press();
    await by('sum');
    await click('list');
    await by('rows');
  });

  // Our own words and counts are in the live region as text; what the app and the page said is not.
  it('I9: the page’s find reads neither the job nor an answer in our bar', async () => {
    app.state.job = { id: 3, title: 'Zebrafish Keeper', company: 'Quillwort', read: 'ready' };
    await filled();
    await click('list');
    await by('rows');
    expect((await words()).join('|')).toContain('For: Zebrafish Keeper, Quillwort');
    const found = await page.evaluate(() => {
      getSelection()!.removeAllRanges();
      return ['Zebrafish', 'Quillwort', 'seven years of'].filter((word) => (window as never as { find: (s: string) => boolean }).find(word));
    });
    expect(found).toEqual([]);
  });

  it.each(['light', 'dark'] as const)('axe finds nothing in the bar with its list (%s)', async (scheme) => {
    await page.emulateMedia({ colorScheme: scheme });
    await filled();
    await click('list');
    await by('rows');
    const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    // The closed root was there before any script of ours: axe walks a copy of the bar with the same sheets, open.
    const cdp = await page.context().newCDPSession(page);
    const contexts: { id: number; origin?: string; auxData?: { isDefault?: boolean } }[] = [];
    cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
    await cdp.send('Runtime.enable');
    const isolated = await until(() => contexts.find((c) => c.auxData?.isDefault === false && c.origin?.startsWith('chrome-extension://')), (c) => !!c);
    const run = async <T>(expression: string): Promise<T> => {
      const r = await cdp.send('Runtime.evaluate', { expression, contextId: isolated!.id, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value as T;
    };
    await run(`${axe}; 0`);
    const found = await run<{ passes: number; violations: string[] }>(`(() => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector('[data-jh-corner]'));
      const copy = document.createElement('div');
      copy.id = 'jh-axe';
      const open = copy.attachShadow({ mode: 'open' });
      open.adoptedStyleSheets = [...root.adoptedStyleSheets];
      const bar = root.querySelector('.jh-bar').cloneNode(true);
      bar.removeAttribute('popover');
      open.append(bar);
      document.body.append(copy);
      return axe.run(copy, { rules: { region: { enabled: false } } })
        .then((r) => ({ passes: r.passes.length, violations: r.violations.map((v) => v.id + ' ' + v.nodes.map((n) => n.html).join(' ')) }));
    })()`);
    expect(found.passes).toBeGreaterThan(3);
    expect(found.violations).toEqual([]);
    await cdp.detach();
  });
});
