// One fill: a form that changes, Stop and retry, and Undo.
import { describe, expect, it } from 'vitest';
import { ghPage, ghUpload, ghUploaded, rsBox, type RsBox } from './fixtures/forms/api-fixtures';
import { DOC, form, NAME, EMAIL, PHONE, WHY, wait, until, h, app, page, react, inDoc, tell, last, when, named, entry, labels, start, values, ADD, reactState, setup } from './fill-run';

describe('one fill from start to undo (real Chrome)', () => {
  setup();

  it.each([['matched again', 'Why us', 'ai'], ['counted as open', 'Why them', 'left']])('a form drawn anew: the question is %s', async (_how, label, state) => {
    app.state.answers = { 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await until(() => app.state.gets, (n) => n >= 1);
    await page.evaluate((words) => {
      const f = document.getElementById('f')!;
      f.innerHTML = f.innerHTML.replace('Why us', words);
    }, label);
    app.state.answers['Why us'] = { ai: 'Because.' };
    const done = await when(run, (s) => s.name === 'done' && s.entries.some((e) => e.label === label && e.state === state));
    expect((await values())['why']).toBe(state === 'ai' ? 'Because.' : '');
    expect(done.counts.left).toBe(state === 'ai' ? 1 : 2); // Full name has no answer
  });

  it('an answer that reveals a required question: counted, and sent by itself', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Which city?': 'wait' };
    const run = await start(form(NAME + WHY, `${ADD}<script>document.querySelector('[name=name]').onchange = () => add('Which city?')</script>`));
    await when(run, (s) => !!entry(s, 'Which city?'));
    await until(() => app.state.posts.length, (n) => n === 2);
    expect(labels(app.state.posts[1])).toEqual(['Which city?']);
    expect((await last(run)).counts.left).toBe(1);
    app.state.answers['Which city?'] = 'Paris';
    await named(run, 'done');
  });

  it('the 11th revealed question waits behind more, and more sends it', async () => {
    app.state.answers = { 'Full name': 'Ada' };
    const run = await start(form(NAME + EMAIL, ADD));
    await named(run, 'done');
    // Past the run's own reread after its last write: only the page's change can bring the next one.
    await wait(1_500);
    await page.evaluate(() => {
      for (let i = 1; i <= 11; i++) (window as unknown as { add: (l: string) => void }).add(`Extra ${i}`);
    });
    const held = await when(run, (s) => s.name === 'done' && s.more === 1);
    expect(app.state.posts[1]).toHaveLength(10);
    expect(held.counts.left).toBe(12);
    await tell(run, 'more');
    await until(() => app.state.posts.length, (n) => n === 3);
    expect(app.state.posts[2]).toHaveLength(1);
    await when(run, (s) => s.name === 'done' && s.more === 0);
  });

  it('the fourth round of revealed questions waits behind more', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Step 1': 'a', 'Step 2': 'b', 'Step 3': 'c', 'Step 4': 'd' };
    const chain = `<script>let n = 0; const next = () => { if (n < 4) add('Step ' + ++n).onchange = next }; document.querySelector('[name=name]').onchange = next</script>`;
    const run = await start(form(NAME + EMAIL, ADD + chain));
    const held = await when(run, (s) => s.more === 1, 30_000);
    expect(app.state.posts.slice(1).map(labels)).toEqual([['Step 1'], ['Step 2'], ['Step 3']]);
    expect(entry(held, 'Step 4')).toMatchObject({ state: 'left', why: 'more' });
  });

  it('a question whose label counts down is sent once', async () => {
    app.state.answers = { 'Full name': 'Ada' };
    const tick = `<script>let left = 90; setInterval(() => { document.querySelector('#count').textContent = 'Answer (' + --left + ' s left)' }, 300)</script>`;
    const run = await start(form(`${NAME}<label><span id="count">Answer (90 s left)</span><input name="a" required></label>`, tick));
    await named(run, 'done');
    await wait(5_000);
    expect(app.state.posts).toHaveLength(1);
  });

  it('after a check, a required question still open is still counted', async () => {
    app.state.answers = { 'Why us': { ai: 'Because.' } };
    const run = await start(form(PHONE + WHY));
    const done = await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    expect(done.counts).toMatchObject({ check: 1, left: 1 });
    await inDoc(run, run.filled, 'check', entry(done, 'Why us').id);
    expect((await when(run, (s) => entry(s, 'Why us').state === 'checked')).counts).toMatchObject({ check: 0, left: 1 });
  });

  it('go puts the cursor in the field it names', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': { ai: 'Because.' } };
    const run = await start(form(`${NAME}<div style="height:2000px"></div>${PHONE}${WHY}`));
    const done = await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    const active = () => page.evaluate(() => (document.activeElement?.matches('[data-jh-tags]') ? 'ours' : (document.activeElement as HTMLInputElement).name));
    await tell(run, 'go', entry(done, 'Phone').id);
    await until(active, (n) => n === 'phone');
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(1_000);
    await tell(run, 'go', entry(done, 'Why us').id);
    // A text area: the cursor waits on its strip.
    await until(active, (n) => n === 'ours');
    await tell(run, 'go', entry(done, 'Full name').id);
    await until(active, (n) => n === 'name');
  });

  it('Stop, then retry sends only the fields still open', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await when(run, (s) => entry(s, 'Full name').state === 'yours');
    await inDoc(run, run.top, 'send', { type: 'fill-stop' });
    await named(run, 'stopped');
    await until(() => app.state.deletes, (d) => d.includes('run-1'));
    app.state.answers['Why us'] = { ai: 'Because.' };
    await wait(2_500);
    expect((await values())['why']).toBe('');
    await tell(run, 'retry');
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    expect(app.state.posts.map(labels)).toEqual([['Full name', 'Why us'], ['Why us']]);
  });

  // 'broken' answers no read: that is the app not reached. 'gone' answers that it holds the run no more.
  it.each([['gone', 'ai-failed', 'ai-failed'], ['broken', 'done', 'unreached']] as const)('the app is %s: said, and retry sends the open field', async (how, name, why) => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await when(run, (s) => entry(s, 'Full name').state === 'yours');
    app.state[how] = true;
    const before = app.state.gets;
    await when(run, (s) => entry(s, 'Why us').state === 'left', 30_000);
    const failed = await named(run, name);
    expect(entry(failed, 'Why us')).toMatchObject({ state: 'left', why });
    if (how === 'broken') expect(app.state.gets - before).toBeGreaterThanOrEqual(5);
    Object.assign(app.state, { gone: false, broken: false });
    app.state.answers['Why us'] = { ai: 'Because.' };
    await tell(run, 'retry');
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    expect(labels(app.state.posts.at(-1)!)).toEqual(['Why us']);
  }, 60_000);

  it('the clock: 300 s after the last item the AI part ends', async () => {
    app.state.answers = { 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await until(() => app.state.gets, (n) => n >= 1);
    await inDoc(run, run.filled, 'later', 280_000);
    await wait(4_500);
    expect((await last(run)).name).toBe('working');
    await inDoc(run, run.filled, 'later', 30_000);
    await named(run, 'ai-failed');
  });

  it('Undo gives back each kind as the framework holds it, says which it cannot; put back asks nothing', async () => {
    const filled = { name: 'Ada', email: 'ada@example.com', phone: '(415) 555-2671', why: 'Because.', country: 'ca', level: 'Senior', perks: ['Meals'], remote: 'No', city: 'Boston, MA', resume: 'cv.pdf' };
    app.state.answers = {
      'Full name': 'Ada', Email: 'ada@example.com', Phone: '4155552671', 'Why us': { ai: 'Because.' }, Country: 'Canada',
      Level: 'Senior', Perks: 'Meals', 'Remote ok?': 'No', City: 'Boston, MA', Resume: { file: 'cv.pdf' },
    };
    const run = await start(`${DOC}<div id="root"></div><script>${react.replace(/<\/script/g, '<\\/script')}</script><script>App.mount(document.getElementById('root'), (s) => (window.__state = s))</script>`);
    await named(run, 'done', 40_000);
    expect(await reactState()).toEqual(filled);

    await tell(run, 'undo');
    const undone = await named(run, 'undone', 40_000);
    // A radio group and a Yes/No pair with no choice before cannot be taken back.
    expect(await reactState()).toEqual({ name: '', email: '', phone: '', why: '', country: '', level: 'Senior', perks: [], remote: 'No', city: '', resume: '' });
    expect(undone.entries.filter((e) => e.state === 'stuck').map((e) => e.label).sort()).toEqual(['Level', 'Remote ok?']);
    expect(undone.entries.filter((e) => e.state === 'cleared')).toHaveLength(8);
    await until(() => h.worker.evaluate(async (id) => (await chrome.storage.session.get(`run:${id}`))[`run:${id}`], run.tabId), (r) => (r as { ended?: boolean }).ended === true);

    await tell(run, 'put-back');
    await when(run, (s) => s.name === 'done' && s.entries.every((e) => e.state !== 'cleared'), 40_000);
    expect(await reactState()).toEqual(filled);
    expect(app.state.posts).toHaveLength(1);
  }, 120_000);

  it('Undo leaves what the user changed', async () => {
    app.state.answers = { 'Full name': 'Ada', Email: 'ada@example.com' };
    const run = await start(form(NAME + EMAIL));
    await named(run, 'done');
    await page.fill('[name=name]', 'Augusta');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await tell(run, 'undo');
    await named(run, 'undone');
    expect(await values()).toEqual({ name: 'Augusta', email: '' });
  });

  it('after Undo, changed answers are cleared on request from a framework form, and put back as theirs', async () => {
    app.state.answers = { 'Full name': 'Ada', Country: 'Canada' };
    const run = await start(`${DOC}<div id="root"></div><script>${react.replace(/<\/script/g, '<\\/script')}</script><script>App.mount(document.getElementById('root'), (s) => (window.__state = s))</script>`);
    await named(run, 'done', 40_000);
    await page.fill('[name=name]', 'Augusta');
    // Keys, so the choice is the person's own: selectOption raises untrusted events.
    await page.focus('[name=country]');
    await page.keyboard.type('United');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const theirs = { name: 'Augusta', country: 'us' };
    expect(await reactState()).toMatchObject(theirs);

    await tell(run, 'undo');
    await named(run, 'undone', 40_000);
    expect(await reactState()).toMatchObject(theirs);
    await tell(run, 'clear-changed');
    await when(run, (s) => s.name === 'undone' && ['Full name', 'Country'].every((l) => entry(s, l).state === 'cleared'), 40_000);
    expect(await reactState()).toMatchObject({ name: '', country: '' });
    await tell(run, 'put-back');
    await when(run, (s) => s.name === 'done' && ['Full name', 'Country'].every((l) => entry(s, l).state === 'edited'), 40_000);
    expect(await reactState()).toMatchObject(theirs);
  }, 120_000);

  it('clearing changed answers: a box that will not be empty keeps their words, and a list the page rebuilds gets both back', async () => {
    app.state.answers = { 'Full name': 'Ada', Phone: '+1 604 555 0100', State: 'BC', Country: 'Canada' };
    const list = (label: string, name: string, options: string[]) =>
      `<label>${label}<select name="${name}" required><option value="">-</option>${options.map((o) => `<option>${o}</option>`).join('')}</select></label>`;
    const run = await start(form(NAME + PHONE + list('State', 'state', ['BC', 'Ontario']) + list('Country', 'country', ['Canada', 'USA']), `<script>
      const q = (n) => document.querySelector('[name=' + n + ']');
      q('phone').addEventListener('input', () => { if (q('phone').value === '') q('phone').value = '+1' });
      const states = { Canada: ['BC', 'Ontario'], USA: ['Texas', 'Ohio'] };
      let was = 'Canada';
      q('country').addEventListener('change', () => {
        const now = q('country').value;
        if (now === was) return;
        was = now;
        q('state').innerHTML = '<option value="">-</option>' + (states[now] || []).map((x) => '<option>' + x + '</option>').join('');
      });</script>`));
    await named(run, 'done', 40_000);
    await page.fill('[name=phone]', '+1 778 111 2222');
    await page.focus('[name=country]');
    await page.keyboard.type('USA');
    await page.focus('[name=state]');
    await page.keyboard.type('Texas');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const theirs = { phone: '+1 778 111 2222', country: 'USA', state: 'Texas' };
    expect(await values()).toMatchObject(theirs);

    await tell(run, 'undo');
    await named(run, 'undone', 40_000);
    await tell(run, 'clear-changed');
    await when(run, (s) => s.name === 'undone' && ['Country', 'State'].every((l) => entry(s, l).state === 'cleared'), 40_000);
    expect(await values()).toMatchObject({ phone: theirs.phone, country: '', state: '' });
    await tell(run, 'put-back');
    await when(run, (s) => s.name === 'done', 40_000);
    expect(await values()).toMatchObject(theirs);
  }, 120_000);

  it('a dropdown choice they changed is cleared on request and put back', async () => {
    app.state.answers = { Country: 'Canada' };
    const boxes: RsBox[] = [{ id: 'country', label: 'Country', options: ['Canada', 'Chile', 'China'], clearable: true }];
    // The mimic has no React for the helper to read, so the page answers its `list`, and only while the box is empty.
    const listed = `<script>document.addEventListener('jh-rs-ask', (e) => {
      if (document.querySelector('.rs-single') || JSON.parse(e.detail).op !== 'list') return;
      e.target.dispatchEvent(new CustomEvent('jh-rs-said', { detail: JSON.stringify({ options: ${JSON.stringify(boxes[0].options)} }) }));
    }, true)</script>`;
    const run = await start(DOC + ghPage(boxes.map((b) => rsBox(b)).join(''), { form: (i) => `<form id="f">${NAME}${EMAIL}${i}</form>` }) + listed);
    await when(run, (s) => s.name === 'done' && entry(s, 'Country').state === 'yours', 30_000);
    const shows = () => page.locator('.rs-single').allTextContents();
    // Past the run's own reread after its write, which brings no options.
    await wait(1_500);
    await page.click('#country');
    await page.keyboard.type('Chi');
    await wait(300);
    await page.keyboard.press('Enter');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const theirs = await shows();
    expect(theirs).not.toEqual(['Canada']);
    await tell(run, 'undo');
    await named(run, 'undone', 30_000);
    await tell(run, 'clear-changed');
    await when(run, (s) => s.name === 'undone' && entry(s, 'Country').state === 'cleared', 30_000);
    expect(await shows()).toEqual([]);
    await tell(run, 'put-back');
    await when(run, (s) => s.name === 'done' && entry(s, 'Country').state === 'edited', 30_000);
    expect(await shows()).toEqual(theirs);
  }, 90_000);

  it('Undo of dropdowns: the clearable one is emptied, the other stays and says so', async () => {
    const boxes: RsBox[] = [
      { id: 'country', label: 'Country', options: ['Canada', 'Chile'], clearable: true },
      { id: 'office', label: 'Office', options: ['Canada', 'Chile'] },
    ];
    app.state.answers = { Country: 'Canada', Office: 'Chile' };
    const run = await start(DOC + ghPage(boxes.map((b) => rsBox(b)).join(''), { form: (i) => `<form id="f">${NAME}${EMAIL}${i}</form>` }));
    await when(run, (s) => s.name === 'done' && entry(s, 'Office').state === 'yours', 30_000);
    await tell(run, 'undo');
    const undone = await named(run, 'undone', 30_000);
    expect([entry(undone, 'Country').state, entry(undone, 'Office').state]).toEqual(['cleared', 'stuck']);
    expect(await page.locator('.rs-single').allTextContents()).toEqual(['Chile']);
  }, 60_000);

  it('Undo of a resume whose input the page took away says so', async () => {
    app.state.answers = { 'Resume/CV *': { file: 'cv.pdf' } };
    const swap = `<script>document.getElementById('resume').addEventListener('change', () => setTimeout(() => { document.querySelector('.field-wrapper').outerHTML = ${JSON.stringify(ghUploaded('resume', 'Resume/CV', 'cv.pdf'))} }, 100))</script>`;
    const run = await start(DOC + ghPage(`${NAME}${EMAIL}${ghUpload('resume', 'Resume/CV', true)}`) + swap);
    await when(run, (s) => s.name === 'done' && entry(s, 'Resume/CV *').state === 'yours', 30_000);
    await tell(run, 'undo');
    const undone = await named(run, 'undone', 30_000);
    expect(entry(undone, 'Resume/CV *').state).toBe('stuck');
    expect(await page.locator('.file-upload__filename').textContent()).toContain('cv.pdf');
  }, 60_000);
});
