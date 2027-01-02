// The bar's Undo, the job of the page, new questions and the next page.
import { describe, expect, it } from 'vitest';
import { until, app, page, find, by, words, sum, click, notOnBody, filled, everywhere, setup } from './fill-bar';

describe('the fill bar (real Chrome)', () => {
  setup();

  it('undo: taking out, then taken out, and Put back', async () => {
    await filled();
    await click('undo');
    await sum('Cleared. What you typed stays.');
    expect(await page.inputValue('[name=name]')).toBe('');
    await notOnBody();
    await everywhere('undone');
    await click('back');
    await until(() => page.inputValue('[name=name]'), (v) => v === 'Ada Lovelace');
  });

  it('a job not in the app: Add to Job hunt, reading, then the long answer is asked again', async () => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    await filled();
    await by('job');
    await everywhere('not-in-app');
    app.state.reads = ['reading', 'reading', 'ready'];
    app.state.answers['Why us'] = { ai: 'Because of the post.' };
    await click('job');
    await find((d) => d.k === 'reading');
    await everywhere('reading');
    await until(() => page.inputValue('[name=why]'), (v) => v === 'Because of the post.');
    expect(app.state.added).toEqual([[page.url()]]);
    expect((await words()).join('|')).toContain('For: Engineer, Acme');
    await notOnBody();
  });

  it('a post that could not be read says to paste it', async () => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    await filled();
    app.state.reads = ['reading', 'failed'];
    await click('job');
    await find((d) => d.k === 'unread', 30_000);
    await everywhere('unread');
  });

  it('a job the app is nearly sure of is asked about first', async () => {
    app.state.answers['Why us'] = { left: 'needs-job' };
    app.state.maybe = { id: 7, title: 'Engineer', company: 'Acme' };
    await filled();
    await find((d) => d.k === 'ask' && d.data === 'Is this Engineer at Acme?');
    await everywhere('maybe');
    const before = app.state.asked.length;
    app.state.answers['Why us'] = { ai: 'Yes, that one.' };
    await click('yes');
    await until(() => page.inputValue('[name=why]'), (v) => v === 'Yes, that one.');
    expect(app.state.asked.length).toBeGreaterThan(before);
  });

  it("the job's resume is out of date: nothing that reads one is written before the choice, and the choice goes with every later ask", async () => {
    app.state.job = { id: 7, title: 'Engineer', company: 'Acme', read: 'ready' };
    app.state.answers['Why us'] = { left: 'needs-resume' };
    app.state.resume = (sent) => (sent === 'general' ? { used: { source: 'general', name: 'AL-Resume.pdf' } } : { ask: { what: 'a number changed' } });
    await filled();
    await find((d) => d.k === 'old' && d.data === 'Your resume for this job is out of date: a number changed.');
    await everywhere('resume-old');
    app.state.answers['Why us'] = { ai: 'From the general one.' };
    await click('general');
    await until(() => page.inputValue('[name=why]'), (v) => v === 'From the general one.');
    // No file of ours is in it: the answer the AI wrote from that resume is what stands there (backlog 303).
    await find((d) => d.k === 'resume' && d.data === 'Answers written from AL-Resume.pdf, your general resume');
    await everywhere('resume-used');
    expect(app.state.sentResume).toEqual([undefined, 'general']);
    await notOnBody();
  });

  it('many new questions wait behind Fill N new questions', async () => {
    await filled();
    await page.evaluate(() => {
      const form = document.querySelector('form')!;
      for (let i = 0; i < 13; i++) form.insertAdjacentHTML('afterbegin', `<label>More ${i}<input name="m${i}" required></label>`);
    });
    await find((d) => d.k === 'fresh' && d.text === 'Fill 3 new questions');
    await everywhere('more');
  });

  it('another posting in the same page: Fill this page', async () => {
    await filled();
    await page.evaluate(() => history.pushState({}, '', '/apply-next'));
    await by('start');
    expect(await words()).not.toContain("Couldn't fill the form. Try again.");
    await everywhere('next-page');
  });
});
