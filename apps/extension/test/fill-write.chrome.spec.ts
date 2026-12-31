// Writing into a page in real Chrome (design I1, I4, I14, I16, I17). What jsdom can decide is in src/fill/write*.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASHBY_CSS, ASHBY_LIVE, LEVER_CSS, LEVER_LIVE, ghPage, ghUpload, ghUploaded, typeahead, RS_ROOT, rsReal, rsRealScript } from './fixtures/forms/api-fixtures';
import { iife } from './fixtures/forms/iife';
import { rsHelper } from '@jh/shared';
import { launchWithExtension, type Harness } from './harness';
import { wait, NAME_EMAIL, DOC, world, q, h, page, writer, open, REACT, state, boxes, shows, setup } from './fill-write';

describe('writing into a page (real Chrome)', () => {
  setup();

  it.each<[string, string, string, unknown]>([
    ['Full name', 'Ada', 'name', 'Ada'],
    ['Email', 'ada@example.com', 'email', 'ada@example.com'],
    ['Phone', '4155552671', 'phone', '(415) 555-2671'],
    ['Why us', 'Because.', 'why', 'Because.'],
    ['Country', 'Canada', 'country', 'ca'],
    ['Level', 'Senior', 'level', 'Senior'],
    ['Perks', 'Meals', 'perks', ['Meals']],
    ['Remote ok?', 'No', 'remote', 'No'],
    ['City', 'Boston, MA', 'city', 'Boston, MA'],
  ])('React keeps %s after a re-render', async (label, value, key, held) => {
    const w = await open(REACT());
    expect(await w.run(`put(${q(label)}, ${q(value)})`)).toBe('ok');
    expect(await state(key)).toEqual(held);
  });

  it('React keeps the file; control: a value set with no event is not kept', async () => {
    const w = await open(REACT());
    expect(await w.run('file("Resume")')).toBe('ok');
    expect(await state('resume')).toBe('cv.pdf');
    await w.run('at("Full name").el.value = "Ada"; 0');
    expect(await state('name')).toBe('');
  });

  describe('nothing is sent (I1)', () => {
    const PAIR = `<form action="/sent">${NAME_EMAIL}<div data-field-path="r"><label for="r">Remote ok?</label><div>
      <button aria-pressed="false">Yes</button><button aria-pressed="false">No</button><input type="checkbox" name="r" tabindex="-1" style="display:none"></div></div></form>
      <script>for (const b of document.querySelectorAll('button')) b.onclick = () => b.setAttribute('aria-pressed', 'true');
      window.__submits = 0; addEventListener('submit', () => window.__submits++, true);</script>`;

    it('a typeless pair button: the state changes, no submit, no navigation', async () => {
      const w = await open(PAIR);
      const url = page.url();
      expect(await w.run('put("Remote ok?", "Yes")')).toBe('ok');
      await wait(300);
      expect(await page.evaluate(() => (window as unknown as { __submits: number }).__submits)).toBe(0);
      expect(page.url()).toBe(url);
    });

    it('control: with the guard off the same press counts one', async () => {
      await open(PAIR.replace("addEventListener('submit', () => window.__submits++, true)", "addEventListener('submit', (e) => { e.preventDefault(); window.__submits++; }, true)"));
      await page.click('button >> nth=0');
      expect(await page.evaluate(() => (window as unknown as { __submits: number }).__submits)).toBe(1);
    });
  });

  describe('only into a field the person can see (I4)', () => {
    const put = async (css: string, extra = '', before = '', late = '') => {
      // `late` styles arrive after the field was read: a field hidden from the start is never listed at all.
      const w = await open(
        `<style>body{margin:0;background:#fff} input{display:block;height:30px;width:300px} ${css}</style>` +
          `<form>${before}<div style="height:900px"></div><div id="wrap"><label for="t">Target</label><input id="t" name="t">${extra}</div>${NAME_EMAIL}<div style="height:900px"></div></form>`,
      );
      await w.run('globalThis.t = at("Target"); 0');
      if (late) await page.addStyleTag({ content: late });
      const result = await w.run<string>('jhW.writeField(t, { id: "x", required: false, state: "fill", value: "Ada", from: "details" })');
      const value = await page.inputValue('#t');
      expect(await page.evaluate(() => scrollY)).toBe(0);
      return { result, value };
    };

    it.each<[string, string, string?]>([
      ['opacity 0.05', '#t{opacity:.05}'],
      ['display none', '#t{display:none}'],
      ['off screen', '#t{position:absolute;left:-9999px}'],
      ['masked', '#t{mask-image:linear-gradient(transparent, transparent)}'],
      ['clipped away', '#t{clip-path:inset(100%)}'],
      ['covered', '#over{position:fixed;inset:0;background:#000}', '<div id="over"></div>'],
      ['a fading scroller', '#wrap{overflow:auto;mask-image:linear-gradient(#000, transparent)}'],
      ['transparent text', '#t{color:transparent}'],
      ['text in the background’s colour', '#t{color:#fefefe;background:#fff}'],
      ['5 px high', '#t{height:5px;padding:0;border:0;font-size:2px}'],
    ])('not written: %s', async (_case, css, extra) => {
      const { result, value } = await put('', extra, '', css);
      expect(result).toBe('not-seen');
      expect(value).toBe('');
    });

    it.each<[string, string, string?, string?]>([
      ['a floating label', '#wrap{position:relative} label{position:absolute;left:8px;top:8px}'],
      ['an icon in the field', '#wrap{position:relative} i{position:absolute;left:270px;bottom:5px;width:20px;height:20px;background:#000}', '<i></i>'],
      ['opacity .99', '#t{opacity:.99}'],
      ['rounded', '#t{border-radius:16px} #wrap{overflow:hidden;border-radius:16px}'],
      ['a filter', '#wrap{filter:drop-shadow(0 0 2px #999)}'],
      ['a sticky header', 'header{position:sticky;top:0;height:80px;background:#000}', '', '<header></header>'],
      ['inside a scrolling dialog', '#wrap{height:60px;overflow:auto;padding-top:200px}'],
    ])('written: %s', async (_case, css, extra, before) => {
      expect(await put(css, extra, before)).toEqual({ result: 'ok', value: 'Ada' });
    });

    // Our bar lies where the page's form is: it is not the page's cover. The mark alone is anybody's to write.
    it.each([
      ['our own host', true, 'ok'],
      ['a page’s element that only carries our mark', false, 'not-seen'],
    ])('the field is under %s: %s', async (_case, mine, want) => {
      const w = await open(`<style>#over{position:fixed;inset:0;background:#000}</style><form>${NAME_EMAIL}</form><div id="over" data-jh-corner></div>`);
      if (mine) await w.run('(globalThis.jhNodes ??= new WeakSet()).add(document.getElementById("over")); 0');
      expect(await w.run('put("Full name", "Ada")')).toBe(want);
    });

    it('written: a styled radio', async () => {
      const w = await open(
        `<style>input[type=radio]{position:absolute;opacity:0;width:1px;height:1px} label{display:block;padding:8px}</style>` +
          `<form>${NAME_EMAIL}<fieldset><legend>Level</legend><input type="radio" id="a" name="l"><label for="a">Junior</label><input type="radio" id="b" name="l"><label for="b">Senior</label></fieldset></form>`,
      );
      expect(await w.run('put("Level", "Senior")')).toBe('ok');
      expect(await page.isChecked('#b')).toBe(true);
    });

    // What hides the box is above the form: a form's own `parentElement` or a slot must not lead the walk past it.
    const slot = (mode: string, style: string) =>
      `<div id="host"><form>${NAME_EMAIL}</form></div><script>host.attachShadow({mode:'${mode}'}).innerHTML = '<div style="${style}"><slot></slot></div>'</script>`;
    it.each([
      ['a form with a field named parentElement, in a faded box', `<div style="opacity:.05"><form id="f">${NAME_EMAIL}</form></div><input type="hidden" form="f" name="parentElement">`],
      ['slotted under a faded box', slot('open', 'opacity:.05')],
      ['slotted into a closed tree', slot('closed', '')],
    ])('%s: not-seen', async (_case, html) => {
      const w = await open(html);
      expect(await w.run('put("Full name", "Ada")')).toBe('not-seen');
      expect(await page.inputValue('input[name=name]')).toBe('');
    });

    it('a field in a closed shadow root is not-seen', async () => {
      const w = await open(`<form>${NAME_EMAIL}<div id="host"></div></form><script>host.attachShadow({mode:'closed'}).innerHTML='<input>'</script>`);
      expect(await w.run('jhW.writeField({ el: document.getElementById("host"), field: at("Full name").field }, { state: "fill", value: "Ada" })')).not.toBe('ok');
    });
  });

  it('Lever: the captured card, what the form sends', async () => {
    const L = LEVER_LIVE;
    const w = await open(
      `${LEVER_CSS}<form id="application-form" method="post"><ul>${L.fullName}${L.location}${L.sponsorRadio}${L.essay}${L.resume}</ul></form>` +
        `<script>document.querySelector('[type=file]').onchange = (e) => (document.querySelector('.filename').textContent = e.target.files[0]?.name ?? '')</script>`,
    );
    const labels = await w.run<string[]>('jhW.readFields().map((f) => f.label)');
    const [name, location, sponsor, essay, resume] = labels;
    expect(await w.run(`put(${q(name)}, "Ada L")`)).toBe('ok');
    expect(await w.run(`put(${q(location)}, "Ontario")`)).toBe('ok');
    expect(await w.run(`put(${q(sponsor)}, "Yes")`)).toBe('ok');
    expect(await w.run(`put(${q(essay)}, "Because.")`)).toBe('ok');
    expect(await w.run(`file(${q(resume)})`)).toBe('ok');
    const sent = await page.evaluate(() => [...new FormData(document.querySelector('form')!)].map(([, v]) => (v instanceof File ? v.name : v)).filter(Boolean));
    expect(sent).toEqual(expect.arrayContaining(['Ada L', '73b4b9f7-5205-4212-8064-3136c9fde7de', 'Yes', 'Because.', 'cv.pdf']));
  });

  it('Ashby: the captured radio group and Yes/No pair', async () => {
    const w = await open(
      `${ASHBY_CSS}<form>${NAME_EMAIL}${ASHBY_LIVE.radio}${ASHBY_LIVE.yesno}</form>` +
        `<script>for (const b of document.querySelectorAll('button')) { b.setAttribute('aria-pressed', 'false'); b.onclick = () => b.setAttribute('aria-pressed', 'true'); }</script>`,
    );
    const [radio, pair] = await w.run<{ label: string; options: string[] }[]>('jhW.readFields().filter((f) => f.kind === "radio" || f.kind === "buttons")');
    expect(await w.run(`put(${q(radio.label)}, ${q(radio.options[1])})`)).toBe('ok');
    expect(await w.run(`put(${q(pair.label)}, ${q(pair.options[0])})`)).toBe('ok');
  });

  it('Greenhouse: the upload group takes the input away and shows the name', async () => {
    const chip = JSON.stringify(ghUploaded('resume', 'Resume/CV', 'cv.pdf')).replace(/</g, '\\u003c');
    const w = await open(
      `${ghPage(`${NAME_EMAIL}${ghUpload('resume', 'Resume/CV', true)}`)}<style>.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style>` +
        `<script>document.getElementById('resume').onchange = (e) => (e.target.closest('.field-wrapper').outerHTML = ${chip})</script>`,
    );
    expect(await w.run('file("Resume/CV *")')).toBe('ok');
  });

  describe('dropdowns', () => {
    it('reads 421 options from a real react-select box, opening nothing and moving no focus (I1)', async () => {
      const labels = Array.from({ length: 421 }, (_, i) => `Option ${i}`);
      const w = await open(`<form>${NAME_EMAIL}${RS_ROOT}</form>${rsReal(await rsRealScript(), [{ id: 'many', label: 'Many', options: labels, plain: true }])}`);
      await page.evaluate(rsHelper);
      expect(await w.run('jhW.readFields().find((f) => f.label === "Many").options')).toEqual(labels);
      expect(await page.evaluate(() => [(window as unknown as { rsLog: string[] }).rsLog, document.activeElement === document.body])).toEqual([[], true]);
    });

    it('async options that are not exact are left', async () => {
      const w = await open(boxes({ id: 'city', label: 'City', options: ['Paris, TX'], async: true }));
      expect(await w.run('put("City", "Paris")')).toBe('refused');
      expect(await shows('city')).toEqual([]);
      expect(await page.inputValue('#city')).toBe('');
    });

    it('no menu opens within a second of a key, wherever the cursor is', async () => {
      const w = await open(boxes({ id: 'many', label: 'Many', options: ['Yes'] }));
      await page.keyboard.press('a');
      const took = await w.run<number>('(async () => { const t = performance.now(); await put("Many", "Yes"); return performance.now() - t; })()');
      expect(took).toBeGreaterThan(800);
    });

    it('32 characters typed during a slow dropdown write are all there (I16)', async () => {
      const w = await open(boxes({ id: 'city', label: 'City', options: ['Paris'], async: true, delay: 1_500 }));
      await w.run('globalThis.writing = put("City", "Paris"); 0');
      await wait(300);
      await page.focus('[name=name]');
      await page.keyboard.type('abcdefghijklmnopqrstuvwxyz012345', { delay: 40 });
      expect(await w.run('writing')).toBe('busy');
      expect(await page.inputValue('[name=name]')).toBe('abcdefghijklmnopqrstuvwxyz012345');
      expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).name)).toBe('name');
    });

    it('Ashby’s typeahead: the exact option, and the box is given back', async () => {
      const w = await open(typeahead({ options: ['Canada', 'Chile'], listDelay: 400 }).replace('<form onsubmit="return false">', `<form onsubmit="return false">${NAME_EMAIL}`));
      expect(await w.run('put("Select your country", "Canada")')).toBe('ok');
      expect(await page.inputValue('#ta')).toBe('Canada');
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });

    it('a field under a list of ours waits while it is open and until it is drawn away; under any other it is not-seen', async () => {
      const w = await open(typeahead({ options: ['Canada', 'Chile'], floats: true }).replace('</form>', `${NAME_EMAIL}</form>`));
      await w.run('globalThis.x = put("Select your country", "US"); 0');
      await page.waitForSelector('[role=listbox]');
      expect(await w.run('put("Email", "ada@example.com")')).toBe('busy');
      expect(await w.run('x.then(async (r) => [r, await put("Email", "ada@example.com")])')).toEqual(['refused', 'busy']);
      expect(await page.inputValue('#ta')).toBe('');
      await wait(400);
      expect(await page.locator('[role=listbox]').count()).toBe(0);
      expect(await w.run('put("Email", "ada@example.com")')).toBe('ok');
      await page.evaluate(() => document.getElementById('ta')!.dispatchEvent(new Event('input')));
      expect(await w.run('put("Full name", "Ada")')).toBe('not-seen');
    });

    it('a dropdown under the list of the one before it is picked, and the page hears one leaving of each box', async () => {
      const first = typeahead({ label: 'Citizenship', options: ['Canada', 'Chile'], floats: true });
      const second = typeahead({ label: 'Residence', options: ['Canada', 'Chile'], floats: true })
        .replace(/\bta\b/g, 'tb').replaceAll(':r0:', ':r1:').replace('<script>', '<script>{').replace('</script>', '}</script>');
      const [, fields, script] = /<form[^>]*>(.*)<\/form>(.*)/s.exec(second)!;
      const w = await open(`${first.replace('</form>', `${fields}${NAME_EMAIL}</form>`)}${script}<script>window.__left = []; for (const type of ['blur', 'focusout']) document.addEventListener(type, (e) => e.target.id && __left.push(e.target.id + ' ' + type), true)</script>`);
      expect(await w.run('Promise.all([put("Citizenship", "US"), put("Residence", "Canada")])')).toEqual(['refused', 'ok']);
      expect(await page.evaluate(() => (window as unknown as { __left: string[] }).__left)).toEqual(['ta blur', 'ta focusout', 'tb blur', 'tb focusout']);
    });
  });

  describe('no other scroll position is painted (I17)', () => {
    const SPY = `<script>window.__at = new Set(); const look = () => { const s = document.getElementById('scroller'); __at.add(scrollY + (s ? ':' + s.scrollTop : '')); requestAnimationFrame(look); }; look();</script>`;
    const painted = () => page.evaluate(() => [...(window as unknown as { __at: Set<string> }).__at]);
    const FORM = `<form>${NAME_EMAIL}<div style="height:1500px"></div><label>Target<input name="t"></label><fieldset><legend>Level</legend><label><input type="radio" name="l">a</label></fieldset></form><div style="height:1500px"></div>`;

    it('the page and a scroller in it', async () => {
      const w = await open(`<div id="scroller" style="height:400px;overflow:auto">${FORM}</div><div style="height:2000px"></div>${SPY}`);
      expect(await w.run('put("Target", "Ada")')).toBe('ok');
      expect(await w.run('put("Level", "a")')).toBe('ok');
      expect(await painted()).toEqual(['0:0']);
    });

    it('the page around a frame from another origin', async () => {
      const child = await h.serveFixture(DOC + FORM);
      await page.goto(await h.serveFixture(`${DOC}<div style="height:1200px"></div><iframe src="${child}" style="width:600px;height:300px"></iframe><div style="height:2000px"></div>${SPY}`), { waitUntil: 'load' });
      const frame = page.frames()[1];
      const w = await world(page, writer, true);
      expect(await w.run('put("Target", "Ada")')).toBe('ok');
      expect(await painted()).toEqual(['0']);
      expect(await frame.evaluate(() => scrollY)).toBe(0);
    });
  });
});

describe('a pick in a frame inside the page (I4, real Chrome)', () => {
  let h: Harness, writer: string;
  beforeAll(async () => {
    writer = await iife('fixtures/forms/writer.ts', 'jhW');
    h = await launchWithExtension();
  });
  afterAll(() => h.close());

  it('counts as an act of theirs, also once the page has moved the cursor back', async () => {
    const page = await h.context.newPage();
    await page.goto(await h.serveFixture(`<!doctype html><input id="p"><iframe srcdoc="<button onclick=&quot;parent.postMessage(1,'*')&quot;>May 9</button>"></iframe><script>addEventListener('message',()=>p.focus())</script>`), { waitUntil: 'load' });
    const w = await world(page, writer);
    await w.run('globalThis.from = performance.now(); 0');
    expect(await w.run('jhW.gestureSince(from)')).toBe(false);
    await page.frameLocator('iframe').locator('button').click();
    await wait(300);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('p');
    expect(await w.run('jhW.gestureSince(from)')).toBe(true);
    await w.close();
    await page.close();
  });
});
