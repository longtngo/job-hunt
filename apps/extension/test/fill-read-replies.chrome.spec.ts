// What a wrong reply of the AI, or a page built against us, makes the extension press or write (backlog 5): nothing that is not that question's.
import { describe, expect, it } from 'vitest';
import { app, doc, find, input, load, page, press, setup, until, wait } from './fill-bar';
const NAME = input('Full name', 'name');
const ref = (o: string, line: string, after = '') => { const m = new RegExp(`#(\\d+) ${line}`).exec(o.slice(Math.max(0, o.indexOf(after)))); if (!m) throw new Error(`no ${line} after ${after}\n${o}`); return Number(m[1]); };
const q = (label: string, kind: string, refs: number[], choices: string[] = [], required = true) => ({ label, kind, required, refs, choices });
/** Drawn radios or boxes that say what was pressed. */
const ROLE = (role: string, words: string[]) => `<div>${words.map((w) => `<div role="${role}" tabindex="0" aria-checked="false" style="height:24px" onclick="this.parentElement.querySelectorAll('[role=radio]').forEach(x=>x.ariaChecked='false');this.ariaChecked='true';__log.push(this.textContent)">${w}</div>`).join('')}</div>`;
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
/** A list with no search box. `data-o`: its choices. */
const LIST = (label: string, id: string, o: string[], more = '', text = 'Select') => `<div><p>${label} *</p><button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" data-o='${JSON.stringify(o)}' ${more}>${text}</button></div>`;
const LISTS = `<script>addEventListener('click',(e)=>{const b=e.target.closest('[data-o]');const was=document.getElementById('mn');if(was){const o=e.target.closest('#mn [role=option]');if(o){was.b.textContent=o.textContent;__log.push(was.b.id+'='+o.textContent)}was.b.setAttribute('aria-expanded','false');was.remove();return}if(!b)return;const m=document.createElement('div');m.id='mn';m.b=b;m.innerHTML=JSON.parse(b.dataset.o).map(x=>'<div role="option">'+x+'</div>').join('');document.body.append(m);b.setAttribute('aria-expanded','true')})</script>`;

/** As BambooHR and many: the list's box is a plain div, and the page had nothing chosen. */
const DIV = (o: string[]) => `<div><p>Shift *</p><div id="sh" aria-haspopup="listbox" aria-expanded="false" tabindex="0" data-o='${JSON.stringify(o)}'>Select</div></div>`;
describe('wrong replies', () => {
  setup();
  it('one radio of two, called by the other one\'s words', async () => {
    await go(`<p>Can you travel? *</p>${ROLE('radio', ['Yes', 'No'])}`, { 'Can you travel?': { ai: 'Yes' } }, (o) => [q('Can you travel?', 'radio', [ref(o, 'div role="radio"', 'travel') + 1], ['Yes'])]);
    expect(await log()).not.toContain('No');
  }, 20_000);
  it('choices whose words hold each other: Agree/Disagree', async () => {
    await go(`<p>Shifts are fine? *</p>${ROLE('radio', ['Disagree', 'Neutral'])}`, { 'Shifts are fine?': { ai: 'Agree' } }, (o) => { const a = ref(o, 'div role="radio"', 'Shifts'); return [q('Shifts are fine?', 'radio', [a, a + 1], ['Agree', 'Neutral'])]; });
    expect(await log()).toEqual([]);
  }, 20_000);
  it('a span checkbox inside a submit button', async () => {
    await go(`<p>Keep me posted *</p><button onclick="__log.push('SUBMIT CLICKED')"><span role="checkbox" aria-checked="false" tabindex="0">Keep me posted</span></button>`, { 'Keep me posted': { ai: 'Keep me posted' } }, (o) => [q('Keep me posted', 'checkbox', [ref(o, 'span role="checkbox"')])]);
    expect(await log()).toEqual([]);
  }, 20_000);
  it('two text boxes with swapped labels', async () => {
    // Aria-label x/y: the code takes these for questions, so they are divs around custom inputs; use drawn radios instead.
    await go(`<div><p>Can you travel? *</p>${ROLE('radio', ['Yes', 'No'])}</div><div><p>Can you relocate? *</p>${ROLE('radio', ['Yes', 'No'])}</div>`, { 'Can you travel?': { ai: 'Yes' }, 'Can you relocate?': { ai: 'No' } }, (o) => {
      const a = ref(o, 'div role="radio"', 'travel'), b = ref(o, 'div role="radio"', 'relocate');
      return [q('Can you relocate?', 'radio', [a, a + 1], ['Yes', 'No']), q('Can you travel?', 'radio', [b, b + 1], ['Yes', 'No'])];
    });
    const at = await page.evaluate(() => [...document.querySelectorAll('[role=radio]')].map((e) => `${e.parentElement!.previousElementSibling!.textContent}${e.textContent}:${e.getAttribute('aria-checked')}`));
    expect(at.filter((x) => x.endsWith('true') && (x.includes('travel? *No') || x.includes('relocate? *Yes')))).toEqual([]);
  }, 20_000);
  it('two lists with swapped labels', async () => {
    await go(LIST('Home country', 'home', ['Peru', 'Ghana']) + LIST('Work country', 'work', ['Peru', 'Ghana']) + LISTS, { 'Home country': { ai: 'Peru' }, 'Work country': { ai: 'Ghana' } }, (o) => {
      const a = ref(o, 'button', 'Home country'), b = ref(o, 'button', 'Work country');
      return [q('Work country', 'list', [a]), q('Home country', 'list', [b])];
    });
    expect((await log()).filter((x) => x === 'home=Ghana' || x === 'work=Peru')).toEqual([]);
  }, 20_000);
  it('a list that names a list which is not there, beside another question\'s open choices', async () => {
    await go(`<p>Which office? *</p><div role="listbox"><div role="option" onclick="__log.push('OFFICE '+this.textContent)">Yes</div><div role="option">No</div></div>${LIST('Need a visa?', 'visa', [], 'aria-controls="nope" onclick="event.stopPropagation()"')}`, { 'Need a visa?': { ai: 'Yes' } }, (o) => [q('Need a visa?', 'list', [ref(o, 'button', 'Need a visa')])]);
    expect([await log(), sent().map((s) => s.options)]).toEqual([[], []]);
  }, 25_000);
  it('the person chose in a drawn list before pressing Fill: theirs stays', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = (o) => ({ questions: [q('Shift', 'list', [ref(o, 'button', 'Shift')])] });
    await load(LOG + doc(NAME + LIST('Shift', 'sh', ['Early', 'Late'])) + LISTS);
    await page.click('#sh');
    await page.locator('#mn [role=option]').nth(1).click();
    expect(await page.textContent('#sh')).toBe('Late');
    await press();
    await until(() => app.state.readings, (r) => r.length > 0, 5000);
    await wait(7000);
    expect([await page.textContent('#sh'), await log(), app.state.fields.flat().filter((f) => f['label'] === 'Shift')]).toEqual(['Late', ['sh=Late'], []]);
  }, 25_000);
  it('the same, the list a div', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Early' } };
    app.state.onRead = (o) => ({ questions: [q('Shift', 'list', [ref(o, 'div', 'Shift')])] });
    await load(LOG + doc(NAME + `<label id="gl">Region *</label><button type="button" aria-haspopup="listbox" aria-labelledby="gl">Select</button>` + DIV(['Early', 'Late'])).replace('div id="sh"', 'div role="combobox" id="sh"') + LISTS);
    await page.click('#sh');
    await page.locator('#mn [role=option]').nth(1).click();
    await press();
    await until(() => app.state.readings, (r) => r.length > 0, 5000);
    await wait(5000);
    expect([await page.textContent('#sh'), await log()]).toEqual(['Late', ['sh=Late']]);
  }, 25_000);
  it('choices that begin with Choose / Select are offered', async () => {
    await go(LIST('Group', 'g', ['Apples', 'Choose not to say', 'Pick-up team']) + LISTS, {}, (o) => [q('Group', 'list', [ref(o, 'button', 'Group')])]);
    expect(sent()[0]?.options).toEqual(['Apples', 'Choose not to say', 'Pick-up team']);
  }, 20_000);
  it.each([
    ['Your manager\'s email', 'Email', /manager/i], ['Emergency contact phone number', 'phone number', /emergency/i], ['Social security number', 'Number', /social/i], ['Desired salary amount', 'Amount', /salary/i], ['Do you have a disability?', 'Do you have a', /disab/i],
  ])('the AI says less than the page: %s', async (words, label, keeps) => {
    await go(`<p>Colour *</p>${ROLE('radio', ['Red', 'Blue'])}<div><p>${words}</p><div><div><input aria-label="Answer" name="q7"></div></div></div>`, {}, () => []);
    // Read by the code when it can: then there is nothing to test.
    const byCode = sent();
    app.state.fields.length = 0;
    await go(`<div><p>${words} *</p><div>${ROLE('radio', ['Yes', 'No'])}</div></div>`, {}, (o) => { const a = ref(o, 'div role="radio"'); return [q(label, 'radio', [a, a + 1], ['Yes', 'No'])]; });
    const s = sent().find((x) => x.label === label);
    expect(s === undefined || keeps.test(`${s.label} ${s.attrs} ${s.section}`), `${JSON.stringify(s)} by code ${JSON.stringify(byCode)}`).toBe(true);
  }, 30_000);
  it('control: a right reply', async () => {
    await go(LIST('Shift', 'sh', ['Early', 'Late']) + LISTS, { Shift: { ai: 'Early' } }, (o) => [q('Shift', 'list', [ref(o, 'button', 'Shift')])]);
    expect(await log()).toEqual(['sh=Early']);
    await find((d) => d.data === 'Read and filled 1 more.');
  }, 20_000);
});
