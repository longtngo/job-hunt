// A read-only list box (Workable's "Notice period / availability"): found as a question and filled by pressing, an
// answer outside the options left for the person, and the person's own choice kept (backlog 301). Real Chrome.
import { describe, expect, it } from 'vitest';
import { app, doc, drawn, input, load, onFields, page, press, setup, until, wait } from './fill-bar';

const NAME = input('Full name', 'name');
const OPTIONS = ['Available immediately', '1 week', '2 weeks', '3 weeks', '1 month', '2 months', '3 months or more'];
/** Workable's box, its site ids and names removed: the same attributes, the same behaviour on a press. */
const NOTICE = (extra = '') =>
  `<span id="nl"><strong>Notice period / availability</strong></span>` +
  `<input id="nb" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-owns="nl-list" aria-controls="nl-list" aria-autocomplete="list" aria-labelledby="nl" placeholder="Select an option…" type="text" value=""${extra} readonly>` +
  `<input name="notice_hidden" tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0" value="">` +
  `<script>
window.__log = [];
addEventListener('click', (e) => {
  const box = e.target.closest('input[role=combobox][aria-haspopup=listbox]');
  if (box) {
    if (box.getAttribute('aria-expanded') === 'true') { box.setAttribute('aria-expanded', 'false'); document.getElementById('nl-list')?.remove(); return; }
    const ul = document.createElement('ul');
    ul.id = 'nl-list'; ul.setAttribute('role', 'listbox');
    ul.innerHTML = ${JSON.stringify(OPTIONS)}.map((t, i) => '<li value="' + i + '" role="option"><span>' + t + '</span></li>').join('');
    document.body.append(ul);
    box.setAttribute('aria-expanded', 'true');
    return;
  }
  const li = e.target.closest('#nl-list [role=option]');
  if (!li) return;
  const held = document.getElementById('nb');
  window.__log.push('pressed=' + li.textContent);
  held.value = li.textContent;
  held.setAttribute('aria-expanded', 'false');
  document.getElementById('nl-list')?.remove();
  document.querySelector('input[name=notice_hidden]').value = li.getAttribute('value');
});
</script>`;
const q = (label: string, kind: string, refs: number[], choices: string[], required = false) => ({ label, kind, required, refs, choices });
/** The box's number in the outline: the one line with role="combobox". */
const boxRef = (o: string) => {
  const m = /#(\d+) input[^>]*role="combobox"/.exec(o);
  if (!m) throw new Error('no read-only box in the outline');
  return Number(m[1]);
};
const reply = (o: string) => ({ questions: [q('Notice period / availability', 'list', [boxRef(o)], OPTIONS)] });
const log = () => page.evaluate(() => (window as never as { __log: string[] }).__log);
const closed = () => page.locator('#nl-list').count();
const byAi = async () => (await onFields()).filter((w) => w.startsWith('Written by AI'));
const tags = async () => (await onFields()).filter((w) => w.startsWith('Not read'));

describe('a read-only list box is pressed, not typed in (backlog 301)', () => {
  setup();

  it('the box is found, the saved answer\'s option is pressed, and the input shows it', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Notice period / availability': { ai: '1 week' } };
    app.state.onRead = reply;
    await load(doc(NAME + NOTICE()));
    await press();
    await until(() => page.inputValue('#nb'), (v) => v === '1 week');
    expect(await log()).toEqual(['pressed=1 week']);
    expect(await closed()).toBe(0);
    expect(app.state.readings).toHaveLength(1);
    expect(await until(byAi, (t) => t.length === 1)).toEqual(['Written by AI: Notice period / availability']);
  }, 40_000);

  it('an answer that is not among the options: nothing is pressed, and it is left for the person', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Notice period / availability': { ai: 'Mars' } };
    app.state.onRead = reply;
    await load(doc(NAME + NOTICE()));
    await press();
    await until(() => app.state.readings, (r) => r.length > 0);
    await wait(5000);
    expect(await page.inputValue('#nb')).toBe('');
    expect(await log()).toEqual([]);
    expect(await closed()).toBe(0);
  }, 40_000);

  it.each([
    ['off', () => undefined],
    ['failed', () => () => 'fail' as const],
  ])('AI reading %s: the question is still named to the person, not required and required', async (_name, set) => {
    app.state.onRead = set() as never;
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    await load(doc(NAME + NOTICE()));
    await press();
    await wait(4000);
    // Named to the person: the bar says the question is not read (the sum row when reading is off, the error row when it failed).
    expect((await drawn()).some((d) => d.data.includes('1 question not read'))).toBe(true);
    expect(await until(tags, (t) => t.length === 1)).toHaveLength(1);
    await load(doc(NAME + NOTICE(' aria-required="true"')));
    await press();
    await wait(4000);
    // Named to the person: the bar says the question is not read (the sum row when reading is off, the error row when it failed).
    expect((await drawn()).some((d) => d.data.includes('1 question not read'))).toBe(true);
    expect(await until(tags, (t) => t.length === 1)).toHaveLength(1);
  }, 60_000);

  it('Fill a second time on the same page: the choice stays', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Notice period / availability': { ai: '1 week' } };
    app.state.onRead = reply;
    await load(doc(NAME + NOTICE()));
    await press();
    await until(() => page.inputValue('#nb'), (v) => v === '1 week');
    await until(byAi, (w) => w.length === 1);
    await press();
    await wait(4000);
    expect(await page.inputValue('#nb')).toBe('1 week');
    expect(await log()).toEqual(['pressed=1 week']);
    expect(app.state.readings).toHaveLength(1);
    expect(await until(byAi, (t) => t.length === 1)).toEqual(['Written by AI: Notice period / availability']);
  }, 60_000);

  it('after the person picked another option: a second Fill leaves their choice', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', 'Notice period / availability': { ai: '1 week' } };
    app.state.onRead = reply;
    await load(doc(NAME + NOTICE()));
    await press();
    await until(() => page.inputValue('#nb'), (v) => v === '1 week');
    await page.click('#nb');
    await page.locator('#nl-list [role=option]', { hasText: '2 weeks' }).click();
    expect(await page.inputValue('#nb')).toBe('2 weeks');
    await press();
    await wait(4000);
    expect(await page.inputValue('#nb')).toBe('2 weeks');
    expect(await log()).toEqual(['pressed=1 week', 'pressed=2 weeks']);
    expect(app.state.readings).toHaveLength(1);
  }, 60_000);
});
