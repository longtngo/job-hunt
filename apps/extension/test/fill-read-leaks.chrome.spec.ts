// What a control holds, however the page shows it, is not in the outline the AI gets (backlog 5).
import { describe, expect, it } from 'vitest';
import { app, doc, input, load, page, press, setup, until } from './fill-bar';
const NAME = input('Full name', 'name');
/** Starts a reading by itself: a list with a required mark. */
const GAP = `<label id="gl">Region *</label><button type="button" aria-haspopup="listbox" aria-labelledby="gl">Select</button>`;
const CASES: [string, string, ((p: typeof page) => Promise<unknown>)?][] = [
  ['control: list text in the button', `<p>Gender *</p><button type="button" aria-haspopup="listbox">SECRETX</button>`],
  ['choice in a sibling of the list button', `<p>Gender *</p><div><span class="v">SECRETX</span><button type="button" aria-haspopup="listbox" aria-label="Open">v</button></div>`],
  ['choice only in aria-label', `<p>Gender *</p><button type="button" aria-haspopup="listbox" aria-label="Gender, SECRETX"><svg width="20" height="20"></svg></button>`],
  ['choice in aria-label, text shortened', `<p>State *</p><button type="button" aria-haspopup="listbox" aria-label="State: SECRETX">SEC</button>`],
  ['choice in the placeholder of a readonly combobox', `<p>Gender *</p><input role="combobox" readonly placeholder="SECRETX">`],
  ['input type=button list', `<p>Gender *</p><input type="button" aria-haspopup="listbox" value="SECRETX">`],
  ['chip with a × button', `<p>Skills *</p><div><span class="chip">SECRETX<button type="button" aria-label="Remove SECRETX">×</button></span><input role="combobox" aria-autocomplete="list"></div>`],
  ['chip, remove nested', `<p>Skills *</p><div><span class="chip"><span>SECRETX</span><span><button type="button" aria-label="Remove SECRETX"><svg width="9" height="9"></svg></button></span></span><input role="combobox"></div>`],
  ['menu button (aria-haspopup=true)', `<p>Gender *</p><button type="button" aria-haspopup="true">SECRETX</button>`],
  ['menu button (aria-haspopup=menu)', `<p>Gender *</p><button type="button" aria-haspopup="menu">SECRETX</button>`],
  ['date button (aria-haspopup=dialog)', `<p>Birthday *</p><button type="button" aria-haspopup="dialog">SECRETX</button>`],
  ['title of a list', `<p>Gender *</p><button type="button" aria-haspopup="listbox" title="SECRETX">v</button>`],
  ['file name with spaces', `<p>Portfolio *</p><div>SECRETX cv final.pdf <button type="button">Replace</button></div>`],
  ['page prints what the person typed', `${input('City', 'city', '')}<p>You live in <b id="e"></b></p><script>document.querySelector('[name=city]').oninput=(x)=>e.textContent=x.target.value</script>`, (p) => p.fill('[name=city]', 'SECRETX Town Hall')],
  ['textarea twin (autosize mirror)', `<label>Notes<textarea name="nt"></textarea></label><div id="m" style="min-height:10px"></div><script>document.querySelector('[name=nt]').oninput=(x)=>m.textContent=x.target.value</script>`, (p) => p.fill('[name=nt]', 'SECRETX is what I typed here')],
  ['contenteditable, no role', `<p>Bio *</p><div contenteditable style="min-height:20px">SECRETX</div>`],
  ['native select chosen shown by a drawn twin', `<p>Level *</p><div><div class="twin">SECRETX</div><select name="lv" style="opacity:.01;height:20px"><option value="">-</option><option value="a" selected>SECRETY</option></select></div>`],
  ['output element', `<label>Years<input type="range" name="yr"></label><output>SECRETX</output>`],
  ['aria-label of an input with its value, other case', `<label>Town<input name="tw" aria-label="Town secretx" value="SECRETX"></label>`],
  ['tab/menuitem style picker', `<p>Gender *</p><div role="button" tabindex="0" aria-expanded="false">SECRETX</div>`],
];
describe('outline leaks', () => {
  setup();
  it.each(CASES)('%s', async (_n, html, act) => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    app.state.onRead = () => ({});
    await load(doc(NAME + GAP + html));
    await act?.(page);
    await press();
    await until(() => app.state.readings, (r) => r.length > 0, 5000);
    const lines = app.state.readings[0].outline.split('\n').filter((l) => /SECRETX/i.test(l));
    expect(lines).toEqual([]);
  }, 20_000);
});
