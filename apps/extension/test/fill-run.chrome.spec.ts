// One fill from start to undo (real Chrome): answers in, edits, and another job in the same tab.
import { describe, expect, it } from 'vitest';
import { ghPage, rsBox, type RsBox } from './fixtures/forms/api-fixtures';
import { LEVER, DOC, form, input, NAME, EMAIL, WHY, wait, until, Run, app, page, vendor, tabOf, tell, said, last, when, named, entry, labels, command, press, load, start, values, setup } from './fill-run';

describe('one fill from start to undo (real Chrome)', () => {
  setup();

  it('the control: the page’s own counter counts a submit', async () => {
    await load(form(NAME));
    await page.fill('[name=name]', 'x');
    await page.click('text=Submit application');
    expect(await page.evaluate(() => (window as unknown as { __submits: number }).__submits)).toBe(1);
    await page.evaluate(() => ((window as unknown as { __submits: number }).__submits = 0));
  });

  it('details are in at once and the AI answer later; no report holds a value', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace', Email: 'ada@example.com', 'Why us': 'wait' };
    const run = await start(form(NAME + EMAIL + WHY));
    const first = await when(run, (s) => entry(s, 'Email').state === 'yours');
    expect(first.name).toBe('working');
    expect(await values()).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com', why: '' });
    app.state.answers['Why us'] = { ai: 'Because of the engines.' };
    const done = await named(run, 'done');
    expect(entry(done, 'Why us').state).toBe('ai');
    expect(done.counts).toEqual({ check: 1, left: 0, optional: 1, writing: 0 }); // the CV
    expect((await values())['why']).toBe('Because of the engines.');
    const all = JSON.stringify(await said(run.tabId));
    for (const value of ['Ada Lovelace', 'ada@example.com', 'engines']) expect(all).not.toContain(value);
    expect(app.state.posts).toHaveLength(1);
  });

  it.each([['left', true], ['still in', false]])('typing in a pending field keeps the user’s text (the field %s)', async (_how, leave) => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await when(run, (s) => entry(s, 'Full name').state === 'yours');
    await page.click('[name=why]');
    await page.keyboard.type('mine', { delay: 50 });
    if (leave) {
      await page.click('[name=name]');
      await when(run, (s) => entry(s, 'Why us').state === 'typed');
    }
    app.state.answers['Why us'] = { ai: 'theirs' };
    const done = await named(run, 'done');
    expect(entry(done, 'Why us').state).toBe('typed');
    expect((await values())['why']).toBe('mine');
  });

  it('an edit counts when the field is left, and only with a changed text', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': { ai: 'Because.' } };
    const run = await start(form(NAME + WHY));
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    await page.click('[name=why]');
    await page.click('[name=name]');
    await wait(800);
    expect(entry(await last(run), 'Why us').state).toBe('ai');
    await page.click('[name=why]');
    await page.keyboard.press('End');
    await page.keyboard.type(' Truly.');
    await wait(800);
    expect(entry(await last(run), 'Why us').state).toBe('ai');
    await page.click('[name=name]');
    expect((await when(run, (s) => entry(s, 'Why us').state === 'edited')).counts.check).toBe(0);
  });

  it.each([
    ['a press on our own button', true],
    ['a press on the page itself', false],
  ])('the page trims our answer, then %s and Undo', async (_what, ours) => {
    app.state.answers = { 'Why us': { ai: 'Because.  ' } };
    const trims = `<script>const why = document.querySelector('[name=why]'); why.addEventListener('input', () => why.value && setTimeout(() => { why.value = why.value.trim() }, 2500))</script>`;
    const run = await start(form(WHY, trims));
    await named(run, 'done');
    await until(async () => (await values())['why'], (v) => v === 'Because.');
    const button = (await page.locator('[data-jh-corner]').boundingBox())!;
    if (ours) await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    else await page.mouse.click(5, 790);
    await tell(run, 'undo');
    await named(run, 'undone');
    // A press of theirs on the page leaves it in doubt, and doubt takes nothing out.
    expect((await values())['why']).toBe(ours ? '' : 'Because.');
  });

  it('a value that was there is left alone and not sent', async () => {
    app.state.answers = { 'Full name': 'Ada', Email: 'ada@example.com' };
    const run = await start(form(NAME + EMAIL, `<script>document.querySelector('[name=name]').value = 'Autofilled'</script>`));
    const done = await named(run, 'done');
    expect(entry(done, 'Full name').state).toBe('typed');
    expect(app.state.posts.map(labels)).toEqual([['Email']]);
    expect(await values()).toEqual({ name: 'Autofilled', email: 'ada@example.com' });
  });

  it('with the cursor in a field the details are in at once, and a dropdown follows after it is left', async () => {
    const COUNTRY: RsBox = { id: 'country', label: 'Country', options: ['Canada', 'Chile'] };
    app.state.answers = { 'Full name': 'Ada', Email: 'ada@example.com', Country: 'Canada' };
    await load(DOC + ghPage(rsBox(COUNTRY), { form: (i) => `<form id="f">${NAME}${EMAIL}${input('Nickname', 'nick', '')}${i}</form>` }));
    await page.focus('[name=nick]');
    const run = await press(await tabOf());
    await when(run, (s) => entry(s, 'Email').state === 'yours');
    await wait(2_500);
    expect(entry(await last(run), 'Country').state).toBe('writing');
    expect(await page.locator('#country').getAttribute('data-opens')).toBeNull();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await when(run, (s) => entry(s, 'Country').state === 'yours');
    expect(await page.locator('.rs-single').textContent()).toBe('Canada');
  });

  it('a label the reader cut and a list too large to send are marked cut', async () => {
    const long = `Question ${'x'.repeat(400)}`;
    const select = `<label>Many<select name="many"><option value="">-</option></select></label>`;
    const fill = `<script>document.querySelector('select').append(...Array.from({ length: 40000 }, (_, i) => new Option('option number ' + i + ' ' + 'y'.repeat(30), i)))</script>`;
    const run = await start(form(NAME + input(long, 'long', '') + select, fill));
    await named(run, 'done', 60_000);
    const sent = Object.fromEntries(app.state.posts[0].map((f) => [f.label.slice(0, 4), f]));
    expect(sent['Ques'].cut).toBe(true);
    expect(sent['Many']).toMatchObject({ cut: true, options: [] });
    expect(sent['Full'].cut).toBeUndefined();
  }, 120_000);

  describe('another job in the same document: nothing is written', () => {
    const pages: Array<[string, () => Promise<Run>, string]> = [
      ['a plain company page', () => start(form(NAME + WHY), '/jobs/1'), '/jobs/2'],
      [
        'a vendor page',
        async () => {
          vendor['jobs.lever.co'] = form(NAME + WHY);
          await page.goto(LEVER(1));
          return press(await tabOf());
        },
        LEVER(2),
      ],
    ];

    it.each(pages)('%s: the run ends, its API run is deleted, and the next press starts clean', async (_name, open, next) => {
      app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
      const run = await open();
      await when(run, (s) => entry(s, 'Full name').state === 'yours');
      await page.evaluate((url) => history.pushState(null, '', url), next);
      app.state.answers['Why us'] = { ai: 'for the first job' };
      await named(run, 'next-page');
      await until(() => app.state.deletes, (d) => d.includes('run-1'));
      await wait(2_500);
      expect((await values())['why']).toBe('');
      app.state.answers = { 'Why us': { ai: 'for the second job' } };
      await command(run.tabId);
      await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
      expect(labels(app.state.posts.at(-1)!)).toEqual(['Why us']);
      expect((await values())['why']).toBe('for the second job');
    });

    it('a run that had ended: the next press starts clean on the new posting', async () => {
      app.state.answers = { 'Full name': 'Ada' };
      const run = await start(form(NAME + WHY), '/jobs/3');
      await named(run, 'done');
      // Past the run's own reread of the page after its last write.
      await wait(1_500);
      await page.evaluate(() => {
        history.pushState(null, '', '/jobs/4');
        document.querySelector('form')!.reset();
      });
      await named(run, 'next-page');
      await command(run.tabId);
      await until(() => app.state.posts.length, (n) => n === 2);
      await named(run, 'done');
      expect((await values())['name']).toBe('Ada');
    });

    it('the same posting’s /apply address is not another job', async () => {
      app.state.answers = { 'Why us': 'wait' };
      const run = await start(form(NAME + WHY), '/jobs/5');
      await until(() => app.state.gets, (n) => n >= 1);
      await page.evaluate(() => history.pushState(null, '', '/jobs/5/apply'));
      app.state.answers['Why us'] = { ai: 'same job' };
      await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    });
  });

  it('a tracking parameter added to a vendor posting’s address is not another job', async () => {
    vendor['jobs.lever.co'] = form(NAME + EMAIL + WHY);
    app.state.answers = { 'Why us': 'wait' };
    await page.goto(LEVER(1));
    const run = await press(await tabOf());
    await until(() => app.state.gets, (n) => n >= 1);
    await page.evaluate(() => history.pushState(null, '', '?lever-source=feed'));
    app.state.answers['Why us'] = { ai: 'same job' };
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
  });

  it.each([
    ['the id moved to another element', `const a = document.querySelector('[name=why]'), b = document.querySelector('[name=other]'); b.setAttribute('data-jh-f', a.getAttribute('data-jh-f')); a.removeAttribute('data-jh-f')`],
    ['the label changed', `document.querySelector('[name=why]').labels[0].firstChild.textContent = 'Your salary wish'`],
  ])('%s: the answer goes into no other question', async (what, change) => {
    app.state.answers = { 'Why us': 'wait' };
    const run = await start(form(NAME + WHY + input('Other', 'other', '')));
    await until(() => app.state.gets, (n) => n >= 1);
    await page.evaluate(change);
    app.state.answers['Why us'] = { ai: 'Because.' };
    await until(() => last(run), (s) => s.name === 'done');
    expect((await values())['other']).toBe('');
    if (what === 'the label changed') expect((await values())['why']).toBe('');
  });
});
