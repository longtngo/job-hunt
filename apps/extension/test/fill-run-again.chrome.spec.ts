// One fill: pressed again, Back, a redraw, and a form in a vendor's frame.
import { describe, expect, it } from 'vitest';
import { ghPage, rsBox, type RsBox } from './fixtures/forms/api-fixtures';
import { noQuestion, question } from './ask-popup';
import { GH, DOC, form, input, NAME, EMAIL, WHY, wait, until, h, app, page, vendor, tabOf, inDoc, tell, last, when, named, entry, labels, command, press, load, start, values, AI_RUN, marks, reports, pressAgain, awayAndBack, redraw, setup } from './fill-run';

describe('one fill from start to undo (real Chrome)', () => {
  setup();

  it('a second press: what we wrote stays marked, is not asked again, and Undo takes it out', async () => {
    app.state.answers = AI_RUN;
    const run = await start(form(NAME + WHY), '/jobs/21');
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    await wait(1_500);
    expect(marks(await pressAgain(run))).toEqual(['yours', 'ai', 1]);
    // Another job in the same document, and back.
    for (const path of ['/jobs/22', '/jobs/21']) {
      await page.evaluate((url) => history.pushState(null, '', url), path);
      await named(run, 'next-page');
      expect(marks(await pressAgain(run))).toEqual(['yours', 'ai', 1]);
    }
    // Only the CV, which is still open, is asked again.
    expect(app.state.posts.slice(1).flatMap(labels)).toEqual([]);
    await tell(run, 'undo');
    await named(run, 'undone');
    expect(await values()).toEqual({ name: '', why: '' });
  }, 60_000);

  it('try again after the page moved to another job leaves the button working', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
    const run = await start(form(NAME + WHY), '/jobs/31');
    await when(run, (s) => entry(s, 'Full name').state === 'yours');
    await page.evaluate(() => history.pushState(null, '', '/jobs/32'));
    await named(run, 'next-page');
    const before = await reports(run);
    await tell(run, 'retry');
    await until(() => reports(run), (n) => n > before);
    await command(run.tabId);
    await until(() => app.state.posts.length, (n) => n === 2);
  });

  it('a press while an Undo waits starts nothing, and nothing is emptied after it', async () => {
    app.state.answers = { 'Full name': 'Ada', Country: 'Canada' };
    const COUNTRY: RsBox = { id: 'country', label: 'Country', options: ['Canada', 'Chile'], clearable: true };
    const run = await start(DOC + ghPage(rsBox(COUNTRY), { form: (i) => `<form id="f">${NAME}${EMAIL}${input('Nickname', 'nick', '')}${i}</form>` }));
    await when(run, (s) => s.name === 'done' && entry(s, 'Country').state === 'yours', 30_000);
    await page.focus('[name=nick]');
    await tell(run, 'undo');
    await named(run, 'undoing');
    await command(run.tabId);
    await wait(2_000);
    expect(app.state.posts.flatMap(labels).filter((l) => l === 'Full name')).toHaveLength(1);
    expect((await values())['name']).toBe('');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await named(run, 'undone', 30_000);
    expect(await page.locator('.rs-single').allTextContents()).toEqual([]);
  }, 60_000);

  it('Back to a page that was waiting for the AI: nothing hangs, the next press starts, and Undo works', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await when(run, (s) => entry(s, 'Full name').state === 'yours');
    await awayAndBack();
    app.state.answers['Why us'] = { ai: 'Because.' };
    await command(run.tabId);
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    expect(entry(await last(run), 'Full name').state).toBe('yours');
    await tell(run, 'undo');
    await named(run, 'undone');
    expect(await values()).toEqual({ name: '', why: '' });
  });

  it('Back to a page that was done: a press, then Undo takes our values out', async () => {
    app.state.answers = AI_RUN;
    const run = await start(form(NAME + WHY));
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    await wait(1_500);
    await awayAndBack();
    expect(marks(await pressAgain(run))).toEqual(['yours', 'ai', 1]);
    await tell(run, 'undo');
    await named(run, 'undone');
    expect(await values()).toEqual({ name: '', why: '' });
  });

  it('the page leaving takes the question of its run down', async () => {
    await h.worker.evaluate(() => chrome.storage.local.set({ fillSites: [] }));
    await load(form(NAME));
    await command(await tabOf());
    await question(h);
    await awayAndBack();
    await noQuestion(h);
  });

  it('a redraw while another job is on the page, then a press: the AI answer is still to check', async () => {
    app.state.answers = AI_RUN;
    const run = await start(form(NAME + WHY), '/jobs/41');
    await when(run, (s) => s.name === 'done' && entry(s, 'Why us').state === 'ai');
    await wait(1_500);
    await page.evaluate(() => history.pushState(null, '', '/jobs/42'));
    await named(run, 'next-page');
    await redraw();
    await wait(1_000);
    expect(marks(await pressAgain(run))).toEqual(['yours', 'ai', 1]);
    await tell(run, 'undo');
    await named(run, 'undone');
    expect(await values()).toEqual({ name: '', why: '' });
  });

  it('Stop while the AI answer is being written, then a press at once: it is still to check', async () => {
    app.state.answers = { 'Full name': 'Ada', 'Why us': 'wait' };
    const run = await start(form(NAME + WHY));
    await when(run, (s) => entry(s, 'Full name').state === 'yours');
    await until(() => app.state.gets, (n) => n >= 1);
    app.state.answers['Why us'] = { ai: 'Because.' };
    await page.waitForFunction(() => document.querySelector('textarea')!.value !== '', null, { polling: 5 });
    await inDoc(run, run.top, 'send', { type: 'fill-stop' });
    await command(run.tabId);
    await when(run, (s) => s.name === 'done' && s.entries.length > 1);
    expect(entry(await last(run), 'Why us').state).toBe('ai');
  });

  // Counted, not timed: how long it takes is the machine's. One search for each question was some 20,000 here.
  it('one redraw of a form of 150 fields searches the page once for each read, not once for each question', async () => {
    const many = Array.from({ length: 150 }, (_, i) => input(`Question ${i}`, `q${i}`)).join('');
    // Three are answered: each written field takes its own 300 ms.
    app.state.answers = { 'Question 0': 'a', 'Question 1': 'b', 'Question 2': 'c' };
    const run = await start(form(many));
    await named(run, 'done', 60_000);
    await wait(3_000);
    await inDoc(run, run.filled, 'count');
    await redraw();
    await wait(6_000);
    const searches = await inDoc<number>(run, run.filled, 'counted');
    expect(searches).toBeGreaterThan(0);
    expect(searches).toBeLessThan(10);
  }, 120_000);

  describe('a form in a vendor frame', () => {
    const COUNTRY: RsBox = { id: 'country', label: 'Country', options: ['Canada', 'Chile'], clearable: true };
    const company = () => `${DOC}<title>Careers</title><input id="search" placeholder="Search"><iframe src="${GH(1)}" style="width:800px;height:600px"></iframe>`;
    const frame = () => page.frames().find((f) => f.url().includes('greenhouse'))!;
    const open = async () => {
      vendor['job-boards.greenhouse.io'] = DOC + ghPage(rsBox(COUNTRY), { form: (i) => `<form id="f">${NAME}${EMAIL}${WHY}${i}</form>` });
      await load(company());
      await until(() => page.frames().length, (n) => n === 2);
    };

    it('a dropdown waits while the page around it is typed in, and follows', async () => {
      app.state.answers = { 'Full name': 'Ada', Country: 'Canada' };
      await open();
      await page.focus('#search');
      const run = await press(await tabOf(), 2);
      await when(run, (s) => entry(s, 'Full name').state === 'yours');
      await wait(2_500);
      expect(await frame().locator('#country').getAttribute('data-opens')).toBeNull();
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await when(run, (s) => entry(s, 'Country').state === 'yours', 30_000);
      expect(await frame().locator('.rs-single').textContent()).toBe('Canada');
      // Clear one, from the frame's own engine; it waits for the same quiet.
      await inDoc(run, run.filled, 'clear', entry(await last(run), 'Country').id);
      await when(run, (s) => entry(s, 'Country').state === 'cleared', 30_000);
    }, 60_000);

    it('the page around is asked at most twice a second while a dropdown waits', async () => {
      app.state.answers = { 'Full name': 'Ada', Country: 'Canada' };
      await open();
      await page.focus('#search');
      const run = await press(await tabOf(), 2);
      await when(run, (s) => entry(s, 'Full name').state === 'yours');
      await h.worker.evaluate(async (id) => {
        await chrome.scripting.executeScript({
          target: { tabId: id, frameIds: [0] },
          func: () => {
            const g = globalThis as { jhAsked?: number };
            g.jhAsked = 0;
            chrome.runtime.onMessage.addListener((m: { type?: string }) => void (m.type === 'fill-quiet' && g.jhAsked!++));
          },
        });
      }, run.tabId);
      await wait(5_000);
      const asked = await h.worker.evaluate(async (id) => {
        const [r] = await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [0] }, func: () => (globalThis as { jhAsked?: number }).jhAsked });
        return r.result as number;
      }, run.tabId);
      expect(asked).toBeGreaterThan(3);
      expect(asked).toBeLessThanOrEqual(11);
    });

    it('another posting in the frame: the frame’s own stop deletes the run, and nothing is written', async () => {
      app.state.answers = { 'Why us': 'wait' };
      await open();
      const run = await press(await tabOf(), 2);
      await until(() => app.state.gets, (n) => n >= 1);
      await frame().evaluate((url) => history.pushState(null, '', url), GH(2));
      app.state.answers['Why us'] = { ai: 'for the first job' };
      await named(run, 'next-page');
      await until(() => app.state.deletes, (d) => d.includes('run-1'));
      expect((await values(frame()))['why']).toBe('');
    });
  });
});
