// Backlog 306: Rippling draws its radio buttons itself (divs with role=radio, no native input) and its required star
// with CSS on an empty element after the question, so no text says it. The reader takes them with the AI reading off.
// Real Chrome, the built extension, a fake app. The page's own script sets aria-checked, never the test.
import { describe, expect, it } from 'vitest';
import { app, click, doc, input, load, onFields, page, press, setup, sum, until, wait, h } from './fill-bar';

const NAME = input('Full name', 'name');
const Q1 = 'Do you have 10 years of experience?';
const Q2 = 'Have you worked with leadership?';
const Q1WORDS = ['Strong No', 'No', 'Yes', 'Strong Yes'];
const Q2WORDS = ['No', 'Yes'];

/** One question as Rippling draws it (the user's copy of the page, 2027-01-01): its words in a box of their own, a group that is named by
 *  nothing, and a word in each button beside an icon. A star is an empty box inside the words' `<p>`, which only a script can put there. */
const question = (id: string, text: string, words: string[], star = false) =>
  `<div><div><div><p${star ? ' data-star' : ''}>${text} </p></div></div><div data-testid="field"><div><div><div><div id="${id}" role="radiogroup" data-labels='${JSON.stringify(words)}'>` +
  words.map((w, i) => `<div data-value="${i + 1}" role="radio" tabindex="${i ? -1 : 0}" aria-label="${w}" aria-checked="false" style="height:24px"><span aria-hidden="true"></span><p>${w}</p></div>`).join('') +
  '</div></div></div><div data-testid="screen-reader-only"></div></div></div></div>';

/** The page's own script: a press checks the button and unchecks its peers, as Rippling does; redraw rebuilds them equal. */
const SCRIPT = `<style>.st::after{content:"*"}</style><script>
for (const p of document.querySelectorAll('[data-star]')) p.append(Object.assign(document.createElement('div'), { className: 'st' }));
window.__on = {}; window.__clicks = 0;
addEventListener('click', (e) => {
  const r = e.target.closest('[role=radio]'); if (!r) return;
  const g = r.closest('[role=radiogroup]'); if (!g) return;
  window.__clicks++; window.__on[g.id] = r.getAttribute('aria-label');
  for (const x of g.querySelectorAll('[role=radio]')) x.setAttribute('aria-checked', String(x === r));
});
window.redraw = (id) => {
  const g = document.getElementById(id); if (!g) return;
  const on = g.querySelector('[aria-checked=true]')?.getAttribute('aria-label') ?? null;
  g.innerHTML = JSON.parse(g.dataset.labels).map((w, i) =>
    '<div role="radio" tabindex="' + (i ? -1 : 0) + '" aria-label="' + w + '" aria-checked="' + (w === on) + '" style="height:24px"><span aria-hidden="true"></span><p>' + w + '</p></div>').join('');
};
</script>`;

const FORM = doc(`${NAME}${question('a', Q1, Q1WORDS, true)}${question('b', Q2, Q2WORDS)}${SCRIPT}`);
const ANSWERS = { 'Full name': 'Ada Lovelace', [Q1]: { ai: 'Yes' }, [Q2]: { ai: 'No' } };

const tags = (word: string) => until(onFields, (all) => all.some((w) => w.startsWith(word)));
const marks = () =>
  page.evaluate(() => {
    const w = window as unknown as { __on?: Record<string, string>; __clicks?: number };
    return { on: w.__on ?? {}, clicks: w.__clicks ?? -1 };
  });
const checked = (id: string) =>
  page.evaluate((gid) => document.getElementById(gid)?.querySelector('[aria-checked=true]')?.getAttribute('aria-label') ?? '', id);

describe('the reader takes radio buttons a page draws itself (backlog 306, real Chrome)', () => {
  setup();

  it('filled with the AI reading off, each button pressed once', async () => {
    app.state.answers = ANSWERS;
    await load(FORM);
    await press();
    await sum('2 to check, 0 left for you');
    expect([await checked('a'), await checked('b')]).toEqual(['Yes', 'No']);
    expect((await marks()).clicks).toBe(2);
    expect(app.state.readings).toEqual([]);
  }, 40_000);

  it('not asked of the AI: no reading of the page is started', async () => {
    app.state.answers = ANSWERS;
    let asked = false;
    app.state.onRead = () => { asked = true; return {}; };
    await load(FORM);
    await press();
    await sum('2 to check, 0 left for you');
    await wait(1_500);
    expect([asked, app.state.readings]).toEqual([false, []]);
  }, 40_000);

  it('drawn anew while the answers are fetched, still filled once', async () => {
    app.state.answers = ANSWERS;
    await h.context.route(/\/api\/fill$/, async (r) => { await wait(600); await r.continue(); });
    try {
      await load(FORM);
      await press();
      await wait(250);
      await page.evaluate(() => (window as never as { redraw: (id: string) => void }).redraw('a'));
      await sum('2 to check, 0 left for you');
      expect([await checked('a'), await checked('b')]).toEqual(['Yes', 'No']);
      expect((await marks()).clicks).toBe(2);
    } finally {
      await h.context.unroute(/\/api\/fill$/);
    }
  }, 40_000);

  it("the person's own choice is kept, and not sent", async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', [Q2]: { ai: 'No' } };
    await load(FORM);
    await page.click('#a [aria-label=Yes]');
    await press();
    await sum('1 to check, 0 left for you');
    expect([await checked('a'), await checked('b')]).toEqual(['Yes', 'No']);
    expect(app.state.fields.flat().map((f) => f['label'])).not.toContain(Q1);
  }, 40_000);

  it('undo: a drawn radio cannot be taken back, and says so', async () => {
    app.state.answers = ANSWERS;
    await load(FORM);
    await press();
    await sum('2 to check, 0 left for you');
    await click('undo');
    await tags("Couldn't clear");
    expect([await checked('a'), await checked('b')]).toEqual(['Yes', 'No']);
  }, 40_000);

  it('a second press of Fill does not re-fill or re-ask the drawn radios', async () => {
    app.state.answers = ANSWERS;
    await load(FORM);
    await press();
    await sum('2 to check, 0 left for you');
    await press();
    await wait(800);
    // Each drawn radio is pressed once and keeps its answer; the drawn questions go out once, not again.
    expect([(await marks()).clicks, await checked('a'), await checked('b')]).toEqual([2, 'Yes', 'No']);
    const asked = (label: string) => app.state.fields.filter((post) => post.some((f) => f['label'] === label)).length;
    expect([asked(Q1), asked(Q2)]).toEqual([1, 1]);
  }, 40_000);

  it('required and unanswered is marked left for the person', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', [Q2]: { ai: 'No' } };
    await load(FORM);
    await press();
    await sum('1 to check, 1 left for you');
    await tags('Left for you');
    expect(app.state.fields.flat().find((f) => f['label'] === Q1)?.['required']).toBe(true);
  }, 40_000);

  it('the one without a star is not called required', async () => {
    app.state.answers = ANSWERS;
    await load(FORM);
    await press();
    await until(() => app.state.fields.flat(), (f) => f.some((x) => x['label'] === Q2));
    const sent = app.state.fields.flat();
    expect(sent.find((f) => f['label'] === Q1)?.['required']).toBe(true);
    expect(sent.find((f) => f['label'] === Q2)?.['required']).toBe(false);
  }, 40_000);
});