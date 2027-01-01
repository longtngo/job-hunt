// A list the page draws over a native one it hides (backlog 5), on the real Radix Select and on a box built as bunq's is.
import { beforeAll, describe, expect, it } from 'vitest';
import type { DrawnList } from './fixtures/forms/drawn';
import { iife } from './fixtures/forms/iife';
import { NAME_EMAIL, open, page, q, setup, type World } from './fill-write';

const LISTS: DrawnList[] = [
  { name: 'where', label: 'Where', options: ['Oslo', 'Rome'], radix: true }, { name: 'visa', label: 'Visa', options: ['Yes', 'No', 'Not sure'], radix: true },
  { name: 'level', label: 'Level', options: ['Good', 'Fluent'] }, { name: 'heard', label: 'Heard', options: ['Friend', 'Web'], stays: true },
];
let code = '';
const held = () => page.evaluate(() => (window as unknown as { __held: Record<string, string> }).__held);
const show = async (after = ''): Promise<World> => {
  const w = await open(`<form action="/sent"><div style="height:900px"></div>${NAME_EMAIL}<div id="root"></div></form><script>${code.replace(/<\/script/g, '<\\/script')}</script>
    <script>window.__submits = 0; addEventListener('submit', (e) => { e.preventDefault(); __submits++ }); window.__held = {}; Drawn.mount(document.getElementById('root'), ${JSON.stringify(LISTS)});${after}</script>`);
  await page.locator('select').nth(3).waitFor({ state: 'attached' });
  return w;
};
const quiet = () => page.evaluate(() => [document.querySelectorAll('[role=option]').length, (window as unknown as { __submits: number }).__submits, scrollY, document.activeElement?.localName]);

describe('a drawn list (real Chrome)', () => {
  setup();
  beforeAll(async () => {
    code = await iife('fixtures/forms/drawn.ts', 'Drawn');
  });

  it('four on one page each take their own answer, and the page is left as it was', async () => {
    const w = await show();
    for (const l of LISTS) expect(await w.run(`put(${q(`${l.label} *`)}, ${q(l.options.at(-1)!)})`), l.name).toBe('ok');
    expect(await held()).toEqual({ where: 'Rome', visa: 'Not sure', level: 'Fluent', heard: 'Web' });
    expect(await quiet()).toEqual([2, 0, 0, 'body']);
  });

  it('an answer it does not offer is refused, and the list is closed again', async () => {
    const w = await show();
    for (const l of ['Where *', 'Level *']) expect(await w.run(`put(${q(l)}, 'Mars')`), l).toBe('refused');
    expect(await held()).toEqual({});
    expect(await quiet()).toEqual([2, 0, 0, 'body']);
  });

  it('a choice goes back to the one before it, never to none', async () => {
    const w = await show();
    for (const [label, first, next] of [['Where *', 'Oslo', 'Rome'], ['Level *', 'Good', 'Fluent']]) {
      await w.run(`put(${q(label)}, ${q(next)})`);
      expect(await w.run(`jhW.restore(at(${q(label)}), ${q(first)}, undefined, ${q(next)})`)).toBe(true);
      expect(await w.run(`jhW.restore(at(${q(label)}), '')`)).toBe(false);
      expect(await w.run(`jhW.readBack(at(${q(label)}))`)).toBe(first);
    }
  });

  it('one the person chose in stays theirs', async () => {
    const w = await show();
    await page.locator('#where').click();
    await page.getByRole('option', { name: 'Oslo' }).click();
    await w.run('document.activeElement.blur()');
    expect(await w.run("put('Where *', 'Rome')")).toBe('busy');
    expect(await held()).toEqual({ where: 'Oslo' });
  });

  it('covered by the page, it is not pressed', async () => {
    const w = await show("document.body.insertAdjacentHTML('beforeend', '<div style=\"position:fixed;inset:0;background:#fff\"></div>')");
    expect(await w.run("put('Level *', 'Good')")).toBe('not-seen');
    expect(await held()).toEqual({});
  });

  it('the person types elsewhere while it is open: nothing is picked, and the list is closed', async () => {
    const w = await show("document.querySelector('[name=name]').style.cssText = 'position:fixed;top:0;left:0'; document.addEventListener('click', (e) => e.target.closest('[role=combobox]') && setTimeout(() => document.querySelector('[name=name]').focus(), 20))");
    expect(await w.run("put('Level *', 'Mars')")).toBe('busy');
    expect(await held()).toEqual({});
    expect((await quiet()).slice(0, 2)).toEqual([2, 0]);
  });

  it('two options that read the same: neither', async () => {
    const w = await show("setTimeout(() => new MutationObserver(() => { const l = document.getElementById('o-level'); if (l && l.children.length === 2) l.append(l.children[0].cloneNode(true)); }).observe(document.body, { subtree: true, childList: true }), 0)");
    expect(await w.run("put('Level *', 'Good')")).toBe('refused');
    expect(await held()).toEqual({});
  });

  it('an option of a list that stood open beside it is another question\'s', async () => {
    const w = await show();
    await page.evaluate(() => document.querySelectorAll('[role=combobox]')[3].parentElement!.insertAdjacentHTML('afterbegin', '<div role="listbox" aria-label="Relocate?"><div role="option" onclick="window.__wrong = 1">Mars</div></div>'));
    expect(await w.run("put('Heard *', 'Mars')")).toBe('refused');
    expect(await page.evaluate(() => (window as unknown as { __wrong?: number }).__wrong)).toBeUndefined();
  });

  it('a link or a sending button inside the box is never pressed', async () => {
    const w = await show();
    for (const inner of ['<a href="/away" style="display:block;height:40px">Select</a>', '<button style="display:block;width:260px;height:40px">Select</button>', '<button style="display:block;width:260px;height:40px"><span style="display:block;height:100%">Select</span></button>']) {
      await page.evaluate((html) => {
        const box = document.querySelectorAll('[role=combobox]')[2];
        box.querySelector('[data-in]')?.remove();
        box.insertAdjacentHTML('afterbegin', `<div data-in style="position:absolute;inset:0;z-index:1">${html}</div>`);
        box.querySelector('[data-in] button')?.addEventListener('click', () => (window as unknown as { __submits: number }).__submits++);
      }, inner);
      expect(await w.run("put('Level *', 'Good')")).toBe('refused');
    }
    expect(page.url()).not.toContain('/away');
    expect((await quiet()).slice(0, 2)).toEqual([2, 0]);
  });
});
