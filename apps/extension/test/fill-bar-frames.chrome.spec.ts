// The bar's error cards, and a form in a vendor's frame or one that is sent away.
import { describe, expect, it } from 'vitest';
import { wait, until, SUBMITS, doc, input, FORM, h, app, page, load, press, tell, drawn, onFields, find, by, words, sum, click, focused, shot, filled, everywhere, GH, framedForm, gone, vals, sends, answers, send, sentOnce, setup, waits } from './fill-bar';

describe('the fill bar (real Chrome)', () => {
  setup();

  it.each([
    ['offline', 0, "Couldn't reach Job hunt. Nothing was filled. Check that it is running, then try again.", true],
    ['old-app', 404, 'Update Job hunt to fill forms.', false],
    ['busy', 409, 'Job hunt is filling other forms. Try again in a minute.', true],
  ] as const)('%s', async (name, status, line, retry) => {
    app.state.status = status;
    await load(doc(FORM));
    await press();
    await find((d) => d.data === line);
    const all = await drawn();
    expect(all.some((d) => d.text === 'Try again')).toBe(retry);
    // Nothing was asked and answered: no field says the AI did not.
    await wait(500);
    expect(await onFields()).toEqual([]);
    await everywhere(name);
    if (!retry) return;
    app.state.status = undefined;
    const again = await find((d) => d.text === 'Try again');
    await wait(900);
    await page.mouse.click(again.x + again.w / 2, again.y + again.h / 2);
    await until(() => page.inputValue('[name=name]'), (v) => v === 'Ada Lovelace');
  });

  it('no form', async () => {
    // No CV box and nothing to type in.
    await load(`<!doctype html><title>Apply</title>${SUBMITS}<p>Nothing to fill</p>`);
    await press();
    await find((d) => d.data === 'No form to fill on this page.');
    await everywhere('no-form');
  });

  // Said by the worker alone, so they are told as it tells them.
  it.each([
    ['desktop', 'Filling forms works with the web app only for now.'],
    ['no-address', 'Set the app address in Options'],
    ['stopped', 'Stopped.'],
    ['failed', "Couldn't fill the form. Try again."],
  ])('the worker’s %s', async (name, line) => {
    await load(doc(FORM));
    await tell({ name });
    await find((d) => d.data === line);
    await everywhere(`card-${name}`);
  });

  it('a list row goes to its field in a vendor’s frame too', async () => {
    const GH = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1';
    await h.context.route('https://job-boards.greenhouse.io/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: doc(FORM) }));
    await h.worker.evaluate(async () => chrome.storage.local.set({ fillSites: ['https://job-boards.greenhouse.io acme'] }));
    await load(`<!doctype html><title>Careers</title><h1>Acme careers</h1><iframe src="${GH}" style="width:100%;height:600px;border:0"></iframe>`);
    const inner = page.frameLocator('iframe');
    await inner.locator('[name=name]').waitFor();
    await wait(1_500);
    await press();
    await find((d) => d.k === 'sum' && d.data.includes('to check'));
    // The app named no job for this page, so the site says so (backlog 303).
    expect(await words()).toContain('Site: job-boards.greenhouse.io. Not in Job hunt yet.');
    await click('list');
    const row = await find((d) => d.k.startsWith('go:') && d.label.startsWith('Why us'));
    await click(row.k);
    // A text area: the cursor waits on its strip, one of ours, inside the frame.
    await until(() => inner.locator('[name=why]').evaluate(() => !!document.activeElement?.matches('[data-jh-tags]') && document.hasFocus()), (v) => v);
    await shot(`frame`);
  });

  it('Enter held on Next, onto a left text box in a vendor’s frame: Submit is not pressed', async () => {
    app.state.answers = { 'Full name': 'Ada' };
    await h.context.route('https://job-boards.greenhouse.io/**', (r) =>
      r.fulfill({ contentType: 'text/html; charset=utf-8', body: doc(input('Full name', 'name') + input('Notes', 'notes', '') + input('City', 'city')) }));
    await h.worker.evaluate(async () => chrome.storage.local.set({ fillSites: ['https://job-boards.greenhouse.io acme'] }));
    await load(`<!doctype html><title>Careers</title><style>body{margin:0}</style><iframe src="${GH}" style="display:block;width:100%;height:100vh;border:0"></iframe>`);
    const inner = page.frameLocator('iframe');
    await inner.locator('[name=name]').waitFor();
    await wait(1_500);
    await press();
    await until(() => inner.locator('[name=name]').inputValue(), (v) => v === 'Ada');
    // Every Enter on the form presses its button, whether or not the browser then sends it.
    await inner.locator('#send').evaluate((b) => b.addEventListener('click', () => b.setAttribute('data-clicked', '')));
    await wait(2_500);
    await click('list');
    for (let i = 0; i < 8 && !(await drawn()).some((d) => d.focused && d.k === 'next'); i++) await page.keyboard.press('Tab');
    await wait(900);
    for (let i = 0; i < 40; i++) {
      await page.keyboard.down('Enter');
      await wait(33);
    }
    await page.keyboard.up('Enter');
    await wait(300);
    expect(await inner.locator('[name=city]').evaluate((el) => document.activeElement === el)).toBe(true);
    expect(await inner.locator('#send[data-clicked]').count()).toBe(0);
  });

  it('C1: a second press with the app away keeps the counts, the marks and Undo', async () => {
    await filled();
    app.state.status = 0;
    await wait(600);
    await press();
    await find((d) => d.k === 'bad' && d.data === "Couldn't reach Job hunt.");
    expect(await vals(['years', 'why'])).toEqual(['7', 'Because of the engines.']);
    await sum('2 to check, 2 left for you');
    await by('undo');
    await by('retry');
    expect((await words()).join()).not.toContain('Nothing was filled');
    expect((await onFields()).filter((x) => x.startsWith('Written by AI'))).toHaveLength(2);
    await shot(`c1-app-away`);
    await click('undo');
    await sum('Cleared. What you typed stays.');
    expect(await vals(['name', 'years'])).toEqual(['', '']);
  });

  it.each([100, 450])('I1: a click back into the field %i ms after Tab to our tag stays there', async (t) => {
    await filled();
    await wait(600);
    await page.focus('[name=years]');
    const box = (await page.locator('[name=years]').boundingBox())!;
    await page.keyboard.press('Tab');
    await wait(t);
    await page.mouse.click(box.x + box.width - 20, box.y + 10);
    await wait(200);
    await page.keyboard.press('End');
    await page.keyboard.type('5');
    expect([await focused(), await vals(['years', 'why'])]).toEqual(['years', ['75', 'Because of the engines.']]);
  });

  it.each(['thanks', 'removed'])('I2: a vendor frame that is %s takes its bar with it', async (how) => {
    await framedForm(doc(FORM));
    await page.evaluate(([how, url]) => {
      const f = document.querySelector('iframe')!;
      if (how === 'removed') f.remove();
      else f.src = url.replace('job_app', 'thanks');
    }, [how, GH] as const);
    await gone();
  });

  it('I2: the form replaced by a thank-you after the person’s own send: the bar asks if it went through, and never says "Submit it yourself"', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    // As a page that sends by script: it stops the browser's send, then swaps the form away.
    await load(doc(input('Full name', 'name')).replace('<input type="file" name="cv">', '<input type="file" name="cv"><!---->') +
      `<script>document.querySelector('form').addEventListener('submit', () => { if (window.sends) document.querySelector('form').outerHTML = '<h1>Thank you</h1>' })</script>`);
    await press();
    await sum('All checked. Submit it yourself when ready.');
    // Stopped by the page's own check, which marks nothing.
    await page.click('#send');
    await waits();
    await wait(2_100);
    await page.evaluate(() => {
      (window as unknown as { sends: boolean }).sends = true;
      history.pushState({}, '', '/thanks');
    });
    await page.click('#send');
    await sum('Did it go through?');
    expect(await words()).not.toContain('All checked. Submit it yourself when ready.');
    await click('x');
    await gone();
    await page.evaluate(() => ((window as unknown as { __submits: number }).__submits = 0));
  });

  it.each([
    ['style', "form.style.display = 'none'"],
    ['hidden', 'form.hidden = true'],
    ['visibility', "form.style.visibility = 'hidden'"],
  ])('N1: a form hidden by %s after the send takes the fill with it, not the question', async (_n, hide) => {
    await filled(doc(FORM) + sends(`${hide}; form.insertAdjacentHTML('afterend', '<h1>Thank you</h1>')`));
    await send();
    await sum('Did it go through?');
    await click('x');
    await gone();
    await sentOnce();
  });

  it.each(['form', 'form.cloneNode(true)'])('N2: a send the site refuses, then puts back %s, brings the bar back with its marks and counts', async (back) => {
    await filled(doc(FORM) + sends(`const s = document.createElement('p'); s.textContent = 'Sending'; form.replaceWith(s); setTimeout(() => s.replaceWith(${back}), 1500)`));
    await send();
    await waits();
    await sum('Did it go through?');
    await click('no');
    await sum('Not marked as applied. Saved answers removed.');
    await click('x');
    await sum('2 to check, 0 left for you');
    await by('undo');
    expect(await answers()).toBe(2);
    await sentOnce();
  });

  it('N5: the next step of a form in steps is offered, not filled', async () => {
    const step2 = '<form id="f2"><label>Notice period<input name="notice" required></label><label>CV<input type="file" name="cv2"></label><button type="submit">Submit application</button></form>';
    app.state.answers['Notice period'] = 'none';
    await filled(doc(FORM) + sends(`form.outerHTML = ${JSON.stringify(step2)}`));
    await send();
    await find((d) => d.tag === 'button' && d.text === 'Fill this page');
    await wait(1_500);
    expect(await page.inputValue('[name=notice]')).toBe('');
    await sentOnce();
  });

  it('I3: after the app’s address changes, Undo says why it does nothing', async () => {
    await filled();
    await h.worker.evaluate(async (a) => chrome.storage.local.set({ address: a }), app.state.origin.replace('127.0.0.1', 'localhost'));
    try {
      await wait(1_500);
      await click('undo');
      await find((d) => d.k === 'said' && d.data.startsWith('This fill has ended.'));
      expect(await vals(['years'])).toEqual(['7']);
    } finally {
      await h.worker.evaluate(async (a) => chrome.storage.local.set({ address: a }), app.state.origin);
    }
  });

  it('I4: a job being read at the start is waited for, then the drafts come', async () => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    app.state.job = { id: 3, title: 'Engineer', company: 'Acme', read: 'reading' };
    app.state.reads = ['reading', 'reading', 'ready'];
    await load(doc(FORM));
    await press();
    await find((d) => d.k === 'reading');
    app.state.answers['Why us'] = { ai: 'Because of the post.' };
    await until(() => page.inputValue('[name=why]'), (v) => v === 'Because of the post.');
  });
});
