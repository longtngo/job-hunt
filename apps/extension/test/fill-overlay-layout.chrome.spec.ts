// The tags as the page changes, at each size, and what axe says.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { wait, until, doc, input, FORM, app, page, load, press, content, drawn, entries, stateOf, kinds, find, button, stripOpen, click, shot, filled, setup } from './fill-overlay';

describe('the tags on the fields (real Chrome)', () => {
  setup();

  it('O1: a form taken out and put back gets its marks again', async () => {
    await filled();
    const marks = async () => (await drawn()).filter((d) => d.cls.startsWith('box')).length;
    const before = await marks();
    await page.evaluate(() => {
      const f = document.querySelector('form')!;
      (window as unknown as { form: Element }).form = f;
      f.replaceWith(document.createElement('h2'));
    });
    await until(marks, (n) => n === 0);
    await page.evaluate(() => document.querySelector('h2')!.replaceWith((window as unknown as { form: Element }).form));
    await until(marks, (n) => n === before, 8_000);
  });

  it('an edit and a value that was there get their word', async () => {
    await load(doc(`${FORM}<script>document.querySelector('[name=nick]').value = 'Ada'</script>`));
    await press();
    await until(entries, (e) => e.length > 0 && e.every((x) => x.state !== 'writing'));
    await until(kinds, (k) => k.includes('You typed this') && k.includes('Written by AI'));
    await page.focus('[name=why]');
    await page.keyboard.press('End');
    await page.keyboard.type(' Truly.');
    await page.mouse.click(5, 300);
    await until(kinds, (k) => k.includes('Edited by you'));
    await shot('edited-typed');
  });

  it('the bar’s "next" opens the field’s strip and puts the cursor on it, not in the field', async () => {
    await filled();
    await content('next');
    await until(stripOpen, (v) => v);
    await find((d) => d.cls === 'strip' && d.focused);
  });

  it('a press while something covers our button says so and does nothing', async () => {
    await filled();
    await click('Written by AI', 'Years of TypeScript');
    await button('Looks right', 'Years of TypeScript');
    await page.evaluate(() => {
      const cover = document.body.appendChild(document.createElement('div'));
      cover.popover = 'manual';
      cover.style.cssText = 'inset:0;width:100%;height:100%;margin:0;border:0;background:rgba(0,0,0,.2);pointer-events:none';
      cover.showPopover();
    });
    await wait(900);
    await click('Looks right', 'Years of TypeScript');
    const said = await find((d) => d.cls === 'why' && d.data === 'Something covers this button.');
    // In the strip, on neither the source nor a button.
    for (const b of (await drawn()).filter((d) => d.cls === 'src' || (d.tag === 'button' && !d.k.startsWith('tag-') && /^(Looks right|Clear): /.test(d.label)))) {
      expect(said.y >= b.y + b.h || said.y + said.h <= b.y, `${said.y}+${said.h} on ${b.label} ${b.y}+${b.h}`).toBe(true);
    }
    expect(await stateOf('Years')).toBe('ai');
    await shot('covered');
  });

  it('a field beside it keeps the tag under its own, and a strip low in the window is wholly inside it', async () => {
    const pair = `<div style="display:flex;gap:16px">${input('Years of TypeScript', 'years')}${input('Nickname', 'nick', '')}</div>`;
    await filled(doc(`<div style="height:640px"></div>${pair}`));
    await page.setViewportSize({ width: 1440, height: 800 });
    await wait(400);
    const field = (await page.locator('[name=years]').boundingBox())!;
    const tag = await button('Written by AI', 'Years of TypeScript');
    expect(tag.y).toBeGreaterThanOrEqual(field.y + field.height);
    await page.setViewportSize({ width: 1440, height: Math.round(tag.y + tag.h + 20) });
    await click('Written by AI', 'Years of TypeScript');
    const strip = await find((d) => d.cls === 'strip');
    expect(strip.y + strip.h).toBeLessThanOrEqual(page.viewportSize()!.height);
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
  });

  it('writing, and a long draft says where it came from', async () => {
    app.state.answers['Why us'] = 'essay';
    await load(doc(FORM));
    await press();
    await until(kinds, (k) => k.includes('Writing...'));
    await shot('writing');
    app.state.answers['Why us'] = { ai: 'Because of the engines.' };
    await until(() => stateOf('Why us'), (s) => s === 'ai', 30_000);
    await click('Written by AI', 'Why us');
    expect((await find((d) => d.cls === 'src')).data).toBe('Written from your resume and the job post');
  });

  it('an essay’s strip holds the whole draft, which scrolls in it with Looks right still in view', async () => {
    const draft = 'Because of the engines, and the people who run them at night. '.repeat(120);
    app.state.answers['Why us'] = 'essay';
    await page.setViewportSize({ width: 1024, height: 600 });
    await load(doc(FORM));
    await press();
    await until(kinds, (k) => k.includes('Writing...'));
    app.state.answers['Why us'] = { ai: draft };
    await until(() => stateOf('Why us'), (s) => s === 'ai', 30_000);
    await click('Written by AI', 'Why us');
    const shown = await find((d) => d.cls === 'src draft');
    expect(shown.data.trim()).toBe(draft.trim());
    const [strip, ok] = [await find((d) => d.cls === 'strip'), await button('Looks right', 'Why us')];
    expect(strip.y + strip.h).toBeLessThanOrEqual(600);
    for (const d of [shown, ok]) expect(d.y >= strip.y && d.y + d.h <= strip.y + strip.h, `${d.cls} ${d.y}+${d.h} in ${strip.y}+${strip.h}`).toBe(true);
    await shot('essay-draft');
  });

  it('a draft keeps its blank lines in the strip', async () => {
    app.state.answers['Why us'] = 'essay';
    await load(doc(FORM));
    await press();
    await until(kinds, (k) => k.includes('Writing...'));
    app.state.answers['Why us'] = { ai: 'One.\n\nTwo.\n\nThree.' };
    await until(() => stateOf('Why us'), (s) => s === 'ai', 30_000);
    await click('Written by AI', 'Why us');
    // Five lines of 12px words; run together they would be one, in a box of three at least.
    expect((await find((d) => d.cls === 'src draft')).h).toBeGreaterThan(65);
  });

  it.each([
    ['1440', 1440, 900],
    ['1024', 1024, 800],
    ['800', 800, 700],
    ['zoom200', 720, 450],
  // No dark rows: the dark rules only paint, and axe below reads the dark colours.
  ] as const)('%s: tags and the strip are inside the window, pressable, and on no other field', async (name, width, height) => {
    await page.setViewportSize({ width, height });
    await filled();
    // The bar is taller for a form of an unknown job: at 200% the page is scrolled so the tag stands clear of it, and
    // the press below is what says it is clear (a tag under the bar is refused).
    if (name === 'zoom200') await page.evaluate(() => window.scrollBy(0, 40));
    await wait(300);
    await shot(`filled-${name}`);
    await click('Written by AI', 'Years of TypeScript');
    await find((d) => d.cls === 'src');
    await wait(300);
    await shot(`open-${name}`);
    const all = (await drawn()).filter((d) => d.cls.startsWith('kind') || d.cls === 'strip');
    for (const d of all) expect(d.x >= 0 && d.x + d.w <= width + 0.5, `${d.cls} ${d.text} ${d.x}+${d.w}`).toBe(true);
    const fields = await page.evaluate(() => [...document.querySelectorAll('input:not([type=file]), select, textarea')].map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    for (const d of all.filter((x) => x.cls.startsWith('kind'))) {
      const over = fields.filter((f) => f.left < d.x + d.w - 1 && f.right > d.x + 1 && f.top < d.y + d.h - 1 && f.bottom > d.y + 1);
      expect(over, `${d.text} at ${d.x},${d.y}`).toEqual([]);
    }
    // Pressable: a real click on it is taken.
    await click('Looks right', 'Years of TypeScript');
    await until(() => stateOf('Years'), (s) => s === 'checked');
    await wait(300);
    await shot(`checked-${name}`);
  });

  it.each(['light', 'dark'] as const)('axe finds nothing in our root (%s)', async (scheme) => {
    await page.emulateMedia({ colorScheme: scheme });
    await load(doc(FORM));
    // Our root opened, in the content scripts' world only, so that axe can walk it.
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
    await run(`const real = Element.prototype.attachShadow; Element.prototype.attachShadow = function (i) { return real.call(this, { ...i, mode: 'open' }); }; 0`);
    await press();
    await until(kinds, (k) => k.length === 5);
    await click('Written by AI', 'Years of TypeScript');
    await find((d) => d.cls === 'src');
    await run(`${readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')}; 0`);
    const found = await run<{ passes: number; violations: string[] }>(
      `axe.run(document.querySelector('[data-jh-tags]'), { rules: { region: { enabled: false } } })
        .then((r) => ({ passes: r.passes.length, violations: r.violations.map((v) => v.id + ' ' + v.nodes.map((n) => n.html).join(' ')) }))`,
    );
    expect(found.passes).toBeGreaterThan(3);
    expect(found.violations).toEqual([]);
    await cdp.detach();
  });
});
