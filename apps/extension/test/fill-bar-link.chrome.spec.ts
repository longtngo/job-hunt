// The page is another post of a job the person has (backlog 69): the picker at every size, and what the page learns of it.
import { describe, expect, it } from 'vitest';
import { until, app, page, find, by, drawn, sum, click, notOnBody, load, press, doc, FORM, everywhere, setup, SIZES, shot, wait, words, onFields } from './fill-bar';

const LONG = 'Staff Software Engineer, Data Services Platform and Shared Systems - Full Stack, Platform and Tooling (R1234)';
const pick = (id: number, title: string, company = 'Harbor AI', standing = 'To decide', site = 'LinkedIn') => ({ id, title, company, standing, site });
const PICKS = {
  company: 'Harbor AI', near: [pick(3, 'Staff Engineer, DSP'), pick(4, LONG, undefined, 'Applied Dec 22', 'Ashby')],
  rest: Array.from({ length: 1100 }, (_, i) => pick(100 + i, `Zebra keeper ${i}`, 'Acme', 'Passed Dec 1', 'Indeed')),
};

/** Notes every event the page could hear a key or a word by, at the window and the document, in both phases; from before our script stands. */
const EARS = `<script>window.__heard = [];
for (const t of ['keydown','keypress','keyup','beforeinput','input','change','compositionstart','compositionend','paste','copy','cut','select','selectionchange'])
  for (const on of [window, document, document.documentElement]) for (const c of [true, false])
    on.addEventListener(t, (e) => window.__heard.push(t + ':' + (e.key || e.data || '')), c)</script>`;
const heard = () => page.evaluate(() => (window as unknown as { __heard: string[] }).__heard);

/** The jobs of the list with a 7 in their name. */
const N7 = PICKS.rest.filter((j) => j.title.includes('7')).length;

describe('linking the page to a job you have (real Chrome)', () => {
  setup();

  const open = async (html = doc(FORM)) => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    app.state.picks = PICKS;
    await load(html);
    await press();
    await find((d) => d.k === 'sum' && d.data.includes('to check'));
    await click('have');
    await find((d) => d.k === 'find' && d.focused);
  };

  it('picks by typing: the page hears no key and finds no title, and the link drafts the essay', async () => {
    await open(EARS + doc(FORM));
    await page.evaluate(() => void ((window as unknown as { __heard: string[] }).__heard = []));
    await page.keyboard.type('zebra keeper 7');
    await until(drawn, (all) => all.filter((d) => d.tag === 'button' && d.k.startsWith('pick')).length === N7);
    await page.keyboard.press('ArrowDown');
    await find((d) => d.k === 'pick107' && d.focused);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    // A lone find box over the whole page: neither what was typed nor a title is there for it.
    for (const s of ['zebra', 'Zebra keeper', 'Harbor AI']) {
      expect(await page.evaluate((t) => (window as unknown as { find: (s: string) => boolean }).find(t), s), s).toBe(false);
    }
    expect((await heard()).filter((x) => !x.startsWith('select'))).toEqual([]);
    // The ears work: the same keys in the page's own field are heard.
    await page.focus('[name=nick]');
    await page.keyboard.type('a');
    expect(await heard()).toContain('keydown:a');
    await page.fill('[name=nick]', '');

    await by('find').then((d) => page.mouse.click(d.x + 20, d.y + d.h / 2));
    await page.keyboard.press('Control+a');
    await page.keyboard.type('staff dsp');
    await until(drawn, (all) => all.filter((d) => d.tag === 'button' && d.k.startsWith('pick')).length === 1);
    app.state.answers['Why us'] = { ai: 'Because of the post.', draft: true };
    await wait(400);
    await page.keyboard.press('Enter');
    await until(() => page.inputValue('[name=why]'), (v) => v === 'Because of the post.');
    await find((d) => d.k === 'linked' && d.data === 'Linked to your job.');
    await find((d) => d.k === 'for' && d.data === 'For: Staff Engineer, DSP, Harbor AI (to decide)');
    expect(app.state.linked.map((l) => [l.path, l.body['jobId'], l.body['pageUrl']])).toEqual([['jobs', undefined, page.url()], ['link', 3, page.url()]]);
    await notOnBody();
    await everywhere('linked');

    // Undo takes the draft out again and offers both buttons.
    app.state.answers['Why us'] = { left: 'needs-job' };
    await click('undolink');
    await until(async () => [await page.inputValue('[name=why]'), (await words()).join('/'), (await onFields()).join('/')], (v) => v[0] === '', 5000);
    await by('have');
    expect(app.state.linked.at(-1)).toMatchObject({ path: 'link/undo', body: { change: 2 } });
    await everywhere('unlinked');
  });

  it('the picker fits every window, its rows are whole and its list scrolls in itself', async () => {
    await open();
    await everywhere('picker');
    for (const [w, ht] of SIZES) {
      await page.setViewportSize({ width: w, height: ht });
      await wait(250);
      const all = await drawn();
      const bar = all.find((d) => d.k === 'bar')!, rows = all.find((d) => d.k === 'rows')!, row = all.find((d) => d.k === 'pick4')!, title = all.filter((d) => d.k === 't')[1];
      expect([rows.y + rows.h <= bar.y + bar.h + 1, rows.x + rows.w <= bar.x + bar.w, row.w <= rows.w, title.x + title.w <= row.x + row.w + 1, row.h >= 44, title.h > 30], `${w}x${ht}`).toEqual(Array(6).fill(true));
    }
    await page.setViewportSize({ width: 375, height: 700 });
    await page.keyboard.type('nothing like it');
    await find((d) => d.k === 'none');
    await everywhere('picker-none');
    await page.keyboard.press('Escape');
    await find((d) => d.k === 'have' && d.focused);
  });

  it('a later visit: Change marks the job linked now, and Unlink takes the page off it', async () => {
    app.state.job = { id: 4, title: LONG, company: 'Harbor AI', read: 'ready', standing: 'Applied Dec 22', other: true, line: 'You applied to this job Dec 22.' };
    app.state.picks = PICKS;
    await load(doc(FORM));
    await press();
    await find((d) => d.k === 'warn' && d.data === 'You applied to this job Dec 22.');
    await everywhere('later-applied');
    await click('change');
    await find((d) => d.k === 'now4');
    await everywhere('change');
    await click('unlink');
    await find((d) => d.k === 'linked' && d.data.startsWith('Link removed.'));
    expect(app.state.linked.map((l) => l.path)).toEqual(['jobs', 'unlink']);
    await notOnBody();
  });

  it('one close job is asked about, and the app off is said with a way back', async () => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    app.state.picks = PICKS;
    app.state.maybe = { id: 3, title: 'Staff Engineer, DSP', company: 'Harbor AI', link: 'To decide, from LinkedIn' };
    await load(doc(FORM));
    await press();
    await find((d) => d.k === 'ask-from' && d.data === 'To decide, from LinkedIn');
    await everywhere('likely');
    await click('no');
    app.state.status = 0;
    await click('have');
    await find((d) => d.k === 'off');
    await everywhere('app-off');
    app.state.status = undefined;
    await click('reopen');
    await by('pick3');
    await shot('reopened');
    await click('back');
    await sum((await by('sum')).data);
  });
});
