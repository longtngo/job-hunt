// The AI's reading when the page redraws, and when the person stops, types, points or presses again meanwhile (backlog 5).
import { describe, expect, it } from 'vitest';
import { app, click, doc, drawn, find, framedForm, input, load, onFields, page, press, setup, until, wait, by } from './fill-bar';
const NAME = input('Full name', 'name');
const q = (label: string, kind: string, refs: number[], choices: string[] = [], required = true) => ({ label, kind, required, refs, choices });
const ref = (o: string, line: string, after = '') => { const m = new RegExp(`#(\\d+) ${line}`).exec(o.slice(Math.max(0, o.indexOf(after)))); if (!m) return 999; return Number(m[1]); };
const LIST = (label: string, id: string, o: string[]) => `<div><p>${label} *</p><button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" data-o='${JSON.stringify(o)}'>Select</button></div>`;
const LISTS = `<script>window.__log=[];addEventListener('click',(e)=>{const b=e.target.closest('[data-o]');const was=document.getElementById('mn');if(was){const o=e.target.closest('#mn [role=option]');if(o){was.b.textContent=o.textContent;__log.push(was.b.id+'='+o.textContent)}was.b.setAttribute('aria-expanded','false');was.remove();return}if(!b)return;const m=document.createElement('div');m.id='mn';m.b=b;m.innerHTML=JSON.parse(b.dataset.o).map(x=>'<div role="option">'+x+'</div>').join('');document.body.append(m);b.setAttribute('aria-expanded','true')})</script>`;
const log = () => page.evaluate(() => (window as never as { __log: string[] }).__log);
const lists = (...labels: string[]) => (o: string) => ({ questions: labels.map((l) => q(l, 'list', [ref(o, 'button', l)])) });

describe('redraw and states', () => {
  setup();
  const RADIOS = `<div id="at"></div><script>window.__on={};window.draw=()=>{at.innerHTML=['Can you travel?','Can you relocate?'].map((t,i)=>'<div><p>'+t+' *</p><div>'+['Yes','No'].map(w=>'<div role="radio" tabindex="0" style="height:24px" aria-checked="'+(__on[i]===w)+'" onclick="__on['+i+']=this.textContent;this.ariaChecked=true">'+w+'</div>').join('')+'</div></div>').join('')};draw()</script>`;
  it('two alike questions, the page draws both anew', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Can you travel?': { ai: 'Yes' }, 'Can you relocate?': { ai: 'No' } };
    app.state.onRead = (o) => { const a = ref(o, 'div role="radio"', 'travel'), b = ref(o, 'div role="radio"', 'relocate'); return { questions: [q('Can you travel?', 'radio', [a, a + 1], ['Yes', 'No']), q('Can you relocate?', 'radio', [b, b + 1], ['Yes', 'No'])] }; };
    await load(doc(NAME + RADIOS));
    await press();
    await find((d) => d.k === 'sum' && d.data.startsWith('2 to check'));
    await page.evaluate(() => (window as never as { draw: () => void }).draw());
    await wait(4000);
    expect((await onFields()).filter((w) => w.startsWith('Written by AI'))).toHaveLength(2);
    expect(app.state.readings).toHaveLength(1);
  }, 40_000);
  it('two alike lists, one drawn anew', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Home country': { ai: 'Peru' }, 'Work country': { ai: 'Ghana' } };
    app.state.onRead = lists('Home country', 'Work country');
    await load(doc(NAME + LIST('Home country', 'home', ['Peru', 'Ghana']) + LIST('Work country', 'work', ['Peru', 'Ghana'])) + LISTS);
    await press();
    await find((d) => d.k === 'sum' && d.data.startsWith('2 to check'));
    await page.evaluate(() => { const b = document.getElementById('home')!; b.parentElement!.replaceWith(b.parentElement!.cloneNode(true)); });
    await wait(4000);
    expect((await onFields()).filter((w) => w.startsWith('Written by AI'))).toHaveLength(2);
    expect(app.state.readings).toHaveLength(1);
  }, 40_000);
  it('a question is replaced by one whose words hold its own', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Country: { ai: 'Peru' } };
    app.state.onRead = (o, n) => (n === 1 ? lists('Country')(o) : {});
    await load(doc(NAME + LIST('Country', 'home', ['Peru', 'Ghana'])) + LISTS);
    await press();
    await find((d) => d.k === 'sum' && d.data.startsWith('1 to check'));
    await page.evaluate(() => { const b = document.getElementById('home')!; const d = b.parentElement!.cloneNode(true) as HTMLElement; d.querySelector('p')!.textContent = 'Country of your manager *'; b.parentElement!.replaceWith(d); });
    await wait(4000);
    expect((await onFields()).filter((w) => w.startsWith('Written by AI'))).toEqual([]);
  }, 40_000);
  it('Stop while a list waits to be opened (the person is in a text box)', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = lists('Shift');
    await load(doc(NAME + input('City', 'city', '') + LIST('Shift', 'sh', ['Early', 'Late'])) + LISTS);
    await page.click('[name=city]');
    await press();
    await until(() => app.state.readings, (r) => r.length > 0);
    await page.keyboard.type('a');
    await wait(2500);
    await click('stop');
    await wait(1500);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await wait(6000);
    const asked = app.state.fields.flat().filter((f) => f['label'] === 'Shift').length;
    const w = (await drawn()).map((d) => d.data);
    expect([asked, await log(), w.includes('Stopped. 1 question not read.')]).toEqual([0, [], true]);
  }, 40_000);
  it('a second press while a list waits to be opened', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = lists('Shift');
    await load(doc(NAME + input('City', 'city', '') + LIST('Shift', 'sh', ['Early', 'Late'])) + LISTS);
    await page.click('[name=city]');
    await press();
    await until(() => app.state.readings, (r) => r.length > 0);
    await page.keyboard.type('a');
    await wait(2500);
    await press();
    await wait(2000);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await wait(6000);
    const opts = app.state.fields.flat().filter((f) => f['label'] === 'Shift').map((f) => f['options']);
    expect(opts).toEqual([['Early', 'Late']]);
  }, 40_000);
  it('a page that moves on while the person points', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    app.state.onRead = () => ({});
    await load(doc(NAME + input('City', 'city', '')));
    await press();
    await click('missing');
    await find((d) => d.data === 'No more questions found.');
    await click('missing');
    await by('unpoint');
    await page.evaluate(() => history.pushState({}, '', '/other-step'));
    await wait(2500);
    await page.click('[name=city]', { timeout: 3000 }).catch(() => undefined);
    await page.keyboard.type('x');
    expect(await page.inputValue('[name=city]')).toBe('x');
  }, 40_000);
  it('a question comes up while the person points', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    app.state.onRead = (_o, n) => (n > 1 ? 'wait' : {});
    await load(doc(NAME + input('City', 'city', '') + '<div id="more"></div>') + LISTS);
    await press();
    await click('missing');
    await find((d) => d.data === 'No more questions found.');
    await click('missing');
    await by('unpoint');
    await page.evaluate((html) => (document.getElementById('more')!.innerHTML = html), LIST('Shift', 'sh', ['Early', 'Late']));
    await wait(3000);
    const pointing = (await drawn()).some((d) => d.data === 'Press the question we missed.');
    await page.mouse.click(...(await page.locator('[name=city]').boundingBox().then((b) => [b!.x + 20, b!.y + 10] as const)));
    await page.keyboard.type('x');
    expect(pointing || (await page.inputValue('[name=city]')) === 'x').toBe(true);
  }, 40_000);
  it('Reset in the middle of a reading', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    let out: object | 'wait' = 'wait';
    app.state.onRead = () => out;
    await load(doc(NAME + LIST('Shift', 'sh', ['Early', 'Late'])) + LISTS);
    await press();
    await find((d) => d.data === 'Reading 1 missed question...');
    await click('undo').catch(() => undefined);
    await wait(1500);
    out = lists('Shift')(app.state.readings[0].outline);
    await wait(4000);
    expect([await log(), await page.inputValue('[name=name]'), (await drawn()).some((d) => d.data.startsWith('Reading'))]).toEqual([[], '', false]);
  }, 40_000);
});
describe('frames', () => {
  setup();
  it('reading and pointing in a vendor frame, Escape in the panel', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = (o, n) => (n === 1 ? lists('Shift')(o) : {});
    await framedForm(doc(NAME + LIST('Shift', 'sh', ['Early', 'Late'])) + LISTS);
    await find((d) => d.data === 'Read and filled 1 more.');
    await click('missing');
    await find((d) => d.data === 'No more questions found.');
    await click('missing');
    await by('unpoint');
    await wait(400);
    await page.keyboard.press('Escape');
    await wait(1200);
    expect((await drawn()).some((d) => d.data === 'Press the question we missed.')).toBe(false);
  }, 50_000);
});
describe('more states', () => {
  setup();
  it('Stop while a list waits, then Read them', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = lists('Shift');
    await load(doc(NAME + input('City', 'city', '') + LIST('Shift', 'sh', ['Early', 'Late'])) + LISTS);
    await page.click('[name=city]');
    await press();
    await until(() => app.state.readings, (r) => r.length > 0);
    await wait(1500);
    await click('stop');
    await wait(500);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await click('ai-read');
    await wait(6000);
    expect(await log()).toEqual(['sh=Early']);
  }, 40_000);
  it('Stop while our press has a list open: it is closed', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = lists('Shift', 'Team');
    // The choices come late: the list stays open for 3 s.
    await load(doc(NAME + LIST('Shift', 'sh', []) + LIST('Team', 'tm', ['Red', 'Blue'])) + LISTS);
    await press();
    await page.waitForSelector('#mn', { state: 'attached', timeout: 8000 });
    await click('stop');
    await wait(2500);
    await wait(4000);
    expect([app.state.fields.flat().filter((f) => f['label'] === 'Shift').length, await page.locator('#mn').count(), (await drawn()).some((d) => d.data.startsWith('Reading'))]).toEqual([0, 0, false]);
  }, 40_000);
});
