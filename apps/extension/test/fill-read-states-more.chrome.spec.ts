// More of fill-read-states: lists that wait through a Stop or a redraw, twins, and a label that counts what is chosen (backlog 5).
import { describe, expect, it } from 'vitest';
import { app, click, doc, drawn, find, input, load, onFields, page, press, setup, until, wait } from './fill-bar';
const NAME = input('Full name', 'name');
const q = (label: string, kind: string, refs: number[], choices: string[] = [], required = true) => ({ label, kind, required, refs, choices });
const ref = (o: string, line: string, after = '') => { const m = new RegExp(`#(\\d+) ${line}`).exec(o.slice(Math.max(0, o.indexOf(after)))); if (!m) return 999; return Number(m[1]); };
const LIST = (label: string, id: string, o: string[]) => `<div><p>${label} *</p><button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" data-o='${JSON.stringify(o)}'>Select</button></div>`;
const LISTS = `<script>window.__log=[];addEventListener('click',(e)=>{const b=e.target.closest('[data-o]');const was=document.getElementById('mn');if(was){const o=e.target.closest('#mn [role=option]');if(o){was.b.textContent=o.textContent;__log.push(was.b.id+'='+o.textContent)}was.b.setAttribute('aria-expanded','false');was.remove();return}if(!b)return;const m=document.createElement('div');m.id='mn';m.b=b;m.innerHTML=JSON.parse(b.dataset.o).map(x=>'<div role="option">'+x+'</div>').join('');document.body.append(m);b.setAttribute('aria-expanded','true')})</script>`;
const log = () => page.evaluate(() => (window as never as { __log: string[] }).__log);
const lists = (...labels: string[]) => (o: string) => ({ questions: labels.map((l) => q(l, 'list', [ref(o, 'button', l)])) });
const C = ['Peru', 'Ghana'];
const bar = async () => (await drawn()).filter((d) => !d.hidden).map((d) => d.data).filter(Boolean);
describe('a Stop, a redraw and a label that changes', () => {
  setup();
  it('twins named in the other order, drawn anew', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    let n = 0;
    Object.defineProperty(app.state.answers, 'State', { enumerable: true, get: () => ({ ai: C[n++ % 2] }) });
    app.state.onRead = (o) => { const b = [...o.matchAll(/#(\d+) button type="button"/g)].map((m) => Number(m[1])); return { questions: [q('State', 'list', [b[1]]), q('State', 'list', [b[0]])] }; };
    await load(doc(`${NAME}<div id="two">${LIST('State', 'a', C)}${LIST('State', 'b', C)}</div>`) + LISTS);
    await press();
    await find((d) => d.k === 'sum' && d.data.startsWith('2 to check'));
    const was = [await page.textContent('#a'), await page.textContent('#b')];
    await page.evaluate(() => { const t = document.getElementById('two')!; t.innerHTML = String(t.innerHTML); });
    await wait(4000);
    expect([[await page.textContent('#a'), await page.textContent('#b')], (await onFields()).filter((w) => w.startsWith('Written by AI')).length, app.state.readings.length]).toEqual([was, 2, 1]);
  }, 40_000);
  it('two lists: Stop after the first is opened, then Read them, no new AI call', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Peru' }, Team: { ai: 'Ghana' } };
    app.state.onRead = lists('Shift', 'Team');
    await load(doc(NAME + LIST('Shift', 'sh', C) + LIST('Team', 'tm', [])) + LISTS);
    await press();
    await until(() => page.evaluate(() => document.getElementById('tm')!.getAttribute('aria-expanded')), (x) => x === 'true');
    await click('stop');
    await wait(3500);
    const after = [await log(), (await bar()).includes('Stopped. 2 questions not read.'), app.state.fields.flat().some((f) => f['label'] === 'Shift')];
    await page.evaluate(() => (document.getElementById('tm')!.dataset.o = '["Peru","Ghana"]'));
    await click('ai-read');
    await wait(7000);
    expect([after, await log(), app.state.readings.length]).toEqual([[[], true, false], ['sh=Peru', 'tm=Ghana'], 1]);
  }, 40_000);
  it('the page is drawn anew while a list waits after a Stop, then Read them', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Shift: { ai: 'Peru' } };
    app.state.onRead = lists('Shift');
    await load(doc(`${NAME}${input('City', 'city', '')}<div id="two">${LIST('Shift', 'sh', C)}</div>`) + LISTS);
    await page.click('[name=city]');
    await press();
    await until(() => app.state.readings, (r) => r.length > 0);
    await wait(1500);
    await click('stop');
    await page.evaluate(() => { const t = document.getElementById('two')!; t.innerHTML = String(t.innerHTML); (document.activeElement as HTMLElement).blur(); });
    await wait(1500);
    await click('ai-read');
    await wait(6000);
    expect(await log()).toEqual(['sh=Peru']);
  }, 40_000);
  it('a label whose words change once it is answered', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Skills (0 of 1)': { ai: 'Peru' } };
    app.state.onRead = lists('Skills');
    await load(doc(`${NAME}<div><p>Skills <span id="n">(0 of 1)</span> *</p><button type="button" id="sk" aria-haspopup="listbox" aria-expanded="false" data-o='["Peru","Ghana"]'>Select</button></div>`) + LISTS + `<script>setInterval(()=>{document.getElementById('n').textContent='('+__log.length+' of 1)'},50)</script>`);
    await press();
    await until(log, (l) => l.length > 0);
    await wait(3000);
    expect([await log(), (await onFields()).filter((w) => w.startsWith('Written by AI')).length, (await bar()).some((t) => t.startsWith('All checked'))]).toEqual([['sk=Peru'], 1, false]);
  }, 40_000);
  it('the same, the question drawn anew with it', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Skills (0 of 1)': { ai: 'Peru' } };
    app.state.onRead = lists('Skills');
    await load(doc(`${NAME}<div id="at"><p>Skills <span id="n">(0 of 1)</span> *</p><button type="button" id="sk" aria-haspopup="listbox" aria-expanded="false" data-o='["Peru","Ghana"]'>Select</button></div>`) + LISTS + `<script>let done;setInterval(()=>{if(__log.length&&!done){done=1;setTimeout(()=>{const at=document.getElementById('at');at.innerHTML=at.innerHTML.replace('(0 of 1)','(1 of 1)')},1500)}},50)</script>`);
    await press();
    await until(log, (l) => l.length > 0);
    await wait(5000);
    expect([await log(), (await onFields()).filter((w) => w.startsWith('Written by AI')).length, (await bar()).some((t) => t.startsWith('All checked'))]).toEqual([['sk=Peru'], 1, false]);
  }, 40_000);
});
