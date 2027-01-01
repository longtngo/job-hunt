// Ordinary markup: the AI's right reply is taken, a wrong one is not, and the outline keeps a question's words and drops what is chosen (backlog 5).
import { describe, expect, it } from 'vitest';
import { app, doc, find, input, load, page, press, setup, until, wait } from './fill-bar';
const NAME = input('Full name', 'name');
const ref = (o: string, line: string, after = '') => { const m = new RegExp(`#(\\d+) ${line}`).exec(o.slice(Math.max(0, o.indexOf(after)))); if (!m) throw new Error(`no ${line} after ${after}\n${o}`); return Number(m[1]); };
const q = (label: string, kind: string, refs: number[], choices: string[] = [], required = true) => ({ label, kind, required, refs, choices });
const LOG = '<script>window.__log=[]</script>';
const log = () => page.evaluate(() => (window as never as { __log: string[] }).__log);
const go = async (html: string, answers: Record<string, unknown>, reply: (o: string) => unknown[]) => {
  app.state.answers = { 'Full name': 'Ada Lovelace', ...answers } as never;
  app.state.onRead = (o) => ({ questions: reply(o) });
  await load(LOG + doc(NAME + html));
  await press();
  await until(() => app.state.readings, (r) => r.length > 0, 5000);
  await wait(3500);
};
const sent = () => app.state.fields.flat().filter((f) => !['Full name', 'CV'].includes(f['label'] as string)).map((f) => ({ label: f['label'], options: f['options'], attrs: f['attrs'], section: f['section'] }));
const LISTS = `<script>addEventListener('click',(e)=>{const b=e.target.closest('[data-o]');const was=document.getElementById('mn');if(was){const o=e.target.closest('#mn [role=option]');if(o){was.b.textContent=o.textContent;__log.push(was.b.id+'='+o.textContent)}was.b.setAttribute('aria-expanded','false');was.remove();return}if(!b)return;const m=document.createElement('div');m.id='mn';m.b=b;m.innerHTML=JSON.parse(b.dataset.o).map(x=>'<div role="option">'+x+'</div>').join('');document.body.append(m);b.setAttribute('aria-expanded','true')})</script>`;

const BTN = (id: string, o: string[], more = '', text = 'Select') => `<button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" data-o='${JSON.stringify(o)}' ${more}>${text}</button>`;
const C = ['Peru', 'Ghana'];
const GAP = `<label id="gl">Region *</label><button type="button" aria-haspopup="listbox" aria-labelledby="gl">Select</button>`;
const nth = (o: string, i: number) => Number([...o.matchAll(/#(\d+) button type="button"/g)][i][1]);
describe('a right reply on ordinary markup is taken', () => {
  setup();
  const two = (o: string) => [q('Home country', 'list', [nth(o, 0)]), q('Work country', 'list', [nth(o, 1)])];
  it.each([
    ['table rows', `<table><tr><td>Home country *</td><td>${BTN('home', C)}</td></tr><tr><td>Work country *</td><td>${BTN('work', C)}</td></tr></table>`],
    ['flex rows', `<div style="display:flex"><span>Home country *</span>${BTN('home', C)}</div><div style="display:flex"><span>Work country *</span>${BTN('work', C)}</div>`],
    ['labels in one row, lists in the next', `<div style="display:grid;grid-template-columns:1fr 1fr"><span>Home country *</span><span>Work country *</span>${BTN('home', C)}${BTN('work', C)}</div>`],
    ['floating label after the box', `<div>${BTN('home', C)}<span>Home country *</span></div><div>${BTN('work', C)}<span>Work country *</span></div>`],
    ['label for, after the box', `<div>${BTN('home', C)}<label for="home">Home country *</label></div><div>${BTN('work', C)}<label for="work">Work country *</label></div>`],
    ['label and hint in one box', `<div><p>Home country * <small>Where you live now</small></p>${BTN('home', C)}</div><div><p>Work country * <small>Where you will work</small></p>${BTN('work', C)}</div>`],
    ['a hint under each', `<div><p>Home country *</p>${BTN('home', C)}<small>Where you live</small></div><div><p>Work country *</p>${BTN('work', C)}<small>Where you work</small></div>`],
  ])('%s', async (_n, html) => {
    await go(html + LISTS, { 'Home country': { ai: 'Peru' }, 'Work country': { ai: 'Ghana' }, 'Home country * Where you live now': { ai: 'Peru' }, 'Work country * Where you will work': { ai: 'Ghana' } }, two);
    await wait(2500);
    expect([await log(), sent().map((s) => s.label)]).toEqual([['home=Peru', 'work=Ghana'], expect.anything()]);
  }, 20_000);
  it('labels in one row, lists in the next: swapped', async () => {
    await go(`<div style="display:grid;grid-template-columns:1fr 1fr"><span>Home country *</span><span>Work country *</span>${BTN('home', C)}${BTN('work', C)}</div>` + LISTS, { 'Home country': { ai: 'Peru' }, 'Work country': { ai: 'Ghana' } }, (o) => [q('Work country', 'list', [nth(o, 0)])]);
    expect(await log()).toEqual([]);
  }, 20_000);
  it('floating labels after the box: the one before is not its own', async () => {
    await go(`<div>${BTN('home', C)}<span>Home country *</span></div><div>${BTN('work', C)}<span>Work country *</span></div>` + LISTS, { 'Home country': { ai: 'Peru' } }, (o) => [q('Home country', 'list', [nth(o, 1)])]);
    expect(await log()).toEqual([]);
  }, 20_000);
  it('a switch right of its words, another question after it', async () => {
    await go(`${GAP}<div style="display:flex"><span>Open to relocation</span><div role="switch" tabindex="0" aria-checked="false" style="width:40px;height:20px;background:#999" onclick="this.ariaChecked='true';__log.push('switch')"></div></div><p>Anything else you want us to know</p>`, { 'Open to relocation': { ai: 'Open to relocation' } }, (o) => [q('Open to relocation', 'checkbox', [ref(o, 'div role="switch"')])]);
    expect([sent().map((s) => s.label), await log()]).toEqual([['Open to relocation'], ['switch']]);
  }, 20_000);
  it('a label that counts what is chosen keeps its question', async () => {
    await go(`<div><p>Skills <span id="n">(0 of 1)</span> *</p>${BTN('home', C)}</div><script>addEventListener('click',()=>setTimeout(()=>{n.textContent='('+__log.length+' of 1)'}))</script>` + LISTS, { 'Skills (0 of 1)': { ai: 'Peru' } }, (o) => [q('Skills', 'list', [nth(o, 0)])]);
    await wait(2000);
    await find((d) => d.k === 'sum' && d.data.startsWith('1 to check'), 3000);
  }, 20_000);
  it('the hint of the question before is not this one\'s', async () => {
    await go(`<div>${input('Legal name', 'ln')}<small>As shown on your passport.</small></div><div><p>Home country *</p>${BTN('home', C)}</div>` + LISTS, {}, (o) => [q('Home country', 'list', [nth(o, 0)])]);
    expect(String(sent().find((s) => s.label === 'Home country')?.attrs)).not.toContain('passport');
  }, 20_000);
  it('a list the person has open', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Peru' } };
    app.state.onRead = (o) => ({ questions: [q('Shift', 'list', [nth(o, 0)])] });
    await load(LOG + doc(NAME + `<div><p>Shift *</p>${BTN('home', C)}</div>`) + LISTS);
    await page.click('#home');
    await press();
    await until(() => app.state.readings, (r) => r.length > 0, 5000);
    await wait(2000);
    await page.keyboard.press('Escape'); await page.mouse.click(5, 5);
    await wait(5000);
    expect(await log()).toEqual(['home=Peru']);
  }, 25_000);
});
describe('the outline', () => {
  setup();
  const read = async (html: string, act?: () => Promise<unknown>) => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    app.state.onRead = () => ({});
    await load(doc(NAME + GAP + html));
    await act?.();
    await press();
    await until(() => app.state.readings, (r) => r.length > 0, 5000);
    return app.state.readings[0].outline;
  };
  it.each([
    ['words in a plain box, an intro over it', `<section><p>Tell us where you live.</p><div><span>Home country</span>${BTN('h', C)}</div></section>`, 'Home country'],
    ['the same with aria-required', `<section><p>Tell us where you live.</p><div><span>Home country</span>${BTN('h', C, 'aria-required="true"')}</div></section>`, 'Home country'],
    ['a Clear button beside the words', `<div><span>Notice period</span><button type="button">Clear</button></div><div>${BTN('h', C)}</div>`, 'Notice period'],
    ['a question the code reads too', `<section><p>Where are you now</p><div><span>Home country</span><select name="hc"><option value="">-</option><option>Peru</option></select></div></section>`, 'Home country'],
    ['an accordion', `<button type="button" aria-expanded="true">Work permit</button><div>${BTN('h', C)}</div>`, 'Work permit'],
  ])('kept: %s', async (_n, html, words) => expect(await read(html)).toContain(words), 20_000);
  it('kept: a question that holds a word the person typed', async () =>
    expect(await read(`${input('City', 'city', '')}<p>Can you work from our London office *</p>${BTN('h', C)}`, () => page.fill('[name=city]', 'London'))).toContain('London office'), 20_000);
  it.each([
    ['choice beside its label in one box', `<div><label>Gender *</label><span>SECRETX</span><button type="button" aria-haspopup="listbox" aria-label="Open">v</button></div>`],
    ['the same, plain words', `<div><span>Gender *</span><span>SECRETX</span><button type="button" aria-haspopup="listbox" aria-label="Open">v</button></div>`],
    ['chip, Deselect', `<p>Skills *</p><div><span>SECRETX<button type="button" aria-label="Deselect SECRETX">×</button></span><input role="combobox"></div>`],
    ['chip, unnamed icon', `<p>Skills *</p><div><span class="c">SECRETX<button type="button"><svg width="9" height="9"></svg></button></span><input role="combobox"></div>`],
    ['chip in a list with a label over it', `<p>Skills *</p><ul><li>SECRETX <span role="button" tabindex="0" aria-label="Remove">x</span></li><li>Secretx two <span role="button" tabindex="0" aria-label="Remove">x</span></li></ul><input role="combobox">`],
    ['native select twin after it', `<p>Level *</p><div><select name="lv" style="opacity:.2"><option value="">-</option><option selected>SECRETX</option></select><div>SECRETX</div></div>`],
  ])('leak: %s', async (_n, html) => expect((await read(html)).split('\n').filter((l) => /secretx/i.test(l) && !l.includes('choices: '))).toEqual([]), 20_000);
});
