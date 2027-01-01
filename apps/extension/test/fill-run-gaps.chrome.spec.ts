// Questions the reader saw and could not read, in the panel and on the page (backlog 5, ui-spec v2), in real Chrome.
import { describe, expect, it } from 'vitest';
import { app, by, click, doc, drawn, find, input, load, onFields, page, press, setup, sum, until, everywhere } from './fill-bar';

const NAME = input('Full name', 'name');
const LIST = (label: string, id: string) =>
  `<label id="l-${id}">${label}<span>*</span></label><button type="button" id="${id}" aria-haspopup="listbox" aria-labelledby="l-${id}" style="margin:0 0 34px">Select</button>`;
const WORK = '<h3>Work History <span>*</span></h3><a href="#">Add Position</a>';
const tags = async () => (await onFields()).filter((w) => w.startsWith('Not read'));
const shown = (data: string) => find((d) => d.data === data && !d.hidden);

describe('questions that were not read (real Chrome)', () => {
  setup();

  it('are counted, marked and led to; one the person answers is gone from the count', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    await load(doc(NAME + LIST('State', 'st') + WORK));
    await press();
    // Nothing else is open, and it does not say that all is checked.
    await sum('2 questions not read. Fill them yourself.');
    expect((await drawn()).some((d) => d.data.startsWith('All checked'))).toBe(false);
    expect(await until(tags, (t) => t.length === 2)).toHaveLength(2);
    await everywhere('not-read');

    await click('list');
    await find((d) => d.label === 'State *: Not read');
    await find((d) => d.label === 'Work History *: Not read');
    await click('list');
    await click('next');
    await until(() => page.locator('#st').evaluate((e) => e.getBoundingClientRect().top > 0 && e.getBoundingClientRect().bottom < innerHeight), Boolean);

    // The page finishing its own work, after a click elsewhere, answers nothing.
    await page.mouse.click(700, 5);
    await page.locator('#st').evaluate((e) => { e.textContent = 'Select a state'; e.setAttribute('class', 'ready'); });
    await new Promise((r) => setTimeout(r, 1_500));
    await sum('2 questions not read. Fill them yourself.');
    // The person picks: the page shows it on the button.
    await page.locator('#st').evaluate((e) => e.addEventListener('click', () => { e.textContent = 'Ohio'; e.setAttribute('class', 'set'); }));
    await page.click('#st');
    await sum('1 question not read. Fill it yourself.');
    await until(tags, (t) => t.length === 1);
  }, 60_000);

  it('stand beside what is still to check', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Years: { ai: '7' } };
    await load(doc(NAME + input('Years', 'years') + LIST('State', 'st')));
    await press();
    await sum('1 to check, 0 left for you');
    await shown('1 question not read. Fill it yourself.');
    await by('next');
    // After a Reset nothing is said of them.
    await click('undo');
    await find((d) => d.k === 'sum' && d.data.startsWith('Cleared'));
    expect((await drawn()).some((d) => d.data.includes('not read'))).toBe(false);
    expect(await tags()).toEqual([]);
  }, 60_000);

  it('choices drawn with no group: the second one answers it, by the words beside it; a switch answers only itself', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    const box = (role: string, text: string) => `<div onclick="this.firstElementChild.setAttribute('aria-checked','true');this.className='on'"><span role="${role}" aria-checked="false" tabindex="0" aria-label="${text}" style="display:inline-block;width:20px;height:20px"></span> <b id="${text}">${text}</b></div>`;
    await load(doc(`${NAME}<p>Which tools? *</p><div>${box('checkbox', 'Hammer')}${box('checkbox', 'Saw')}</div><div>${box('switch', 'Nights')}${box('switch', 'Weekends')}</div>`));
    await press();
    await sum('3 questions not read. Fill them yourself.');
    await page.click('#Saw');
    await sum('2 questions not read. Fill them yourself.');
    await page.click('[aria-label=Nights]');
    await sum('1 question not read. Fill it yourself.');
  }, 60_000);

  it('a form with none says what it said before', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    await load(doc(NAME));
    await press();
    await sum('All checked. Submit it yourself when ready.');
    expect(await tags()).toEqual([]);
  });
});
