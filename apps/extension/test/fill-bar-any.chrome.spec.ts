// A form with no essay question can still be linked to its job (backlog 303): every form offers it, and the resume line follows what stands in the form.
import { describe, expect, it } from 'vitest';
import { until, wait, app, page, find, by, drawn, words, vals, click, notOnBody, filled, everywhere, setup } from './fill-bar';

const B64 = 'SGVsbG8=';
/** What the bar says of the site, with the app's own host. */
const site = () => `Site: ${new URL(app.state.origin).hostname}`;
const pick = (id: number, title: string, company = 'Harbor AI') => ({ id, title, company, standing: 'To decide', site: 'LinkedIn' });
const PICKS = { company: 'Harbor AI', near: [pick(12, 'Engineer')], rest: [] };

describe('a form with no essay question (real Chrome)', () => {
  setup();

  /** The two buttons that stand, in the order they stand. */
  const buttons = async () => (await drawn()).filter((d) => !d.hidden && ['job', 'have'].includes(d.k)).map((d) => d.k);
  /** The words of one line of the bar, or nothing when that line is not there. */
  const line = async (k: string) => (await drawn()).find((d) => d.k === k && !d.hidden)?.data;
  /** What stands in the page's CV box. */
  const cv = () => page.evaluate(() => [...((document.querySelector('[name=cv]') as HTMLInputElement).files ?? [])].map((f) => f.name));
  /** Had the picker, and picked the one job of its list. The 400 ms is the row's own guard against a press of what was there. */
  const pickOne = async () => {
    await page.keyboard.type('Engineer');
    await until(drawn, (all) => all.filter((d) => d.k.startsWith('pick')).length === 1);
    await wait(400);
    await page.keyboard.press('Enter');
  };

  it('every form offers it: the two buttons, the site says the job is not in Job hunt, and no essay line', async () => {
    await filled();
    expect(await buttons()).toEqual(['job', 'have']);
    expect(await words()).toContain(`${await site()}. Not in Job hunt yet.`);
    // No essay was left for it, so there is no line above the buttons.
    expect(await line('draft')).toBeUndefined();
    await everywhere('any-form');
  });

  it('Add to Job hunt reads the post, the panel names the job and the buttons go, and it is taken once', async () => {
    await filled();
    expect(await buttons()).toEqual(['job', 'have']);
    app.state.reads = ['reading', 'ready'];
    // Twice, and taken once: the second press lands while the first is still adding.
    await by('job');
    await wait(900);
    const where = await by('job');
    await page.mouse.click(where.x + where.w / 2, where.y + where.h / 2);
    await page.mouse.click(where.x + where.w / 2, where.y + where.h / 2);
    await find((d) => d.k === 'for' && d.data === 'For: Engineer, Acme');
    expect(app.state.added).toHaveLength(1);
    expect(await buttons()).toEqual([]);
    expect(await words()).not.toContain(`${await site()}. Not in Job hunt yet.`);
    await notOnBody();
  });

  it('I already have this job: picked, named, and Undo of that brings the buttons back', async () => {
    app.state.picks = PICKS;
    await filled();
    expect(await buttons()).toEqual(['job', 'have']);
    // Twice: had, gone back from, and had again.
    await click('have');
    await find((d) => d.k === 'find' && d.focused);
    await click('back');
    await click('have');
    await find((d) => d.k === 'find' && d.focused);
    expect(app.state.linked.filter((l) => l.path === 'jobs')).toHaveLength(2);
    await pickOne();
    await find((d) => d.k === 'linked' && d.data === 'Linked to your job.');
    expect(await line('for')).toBe('For: Engineer, Harbor AI (to decide)');
    expect(await buttons()).toEqual([]);
    await click('undolink');
    await until(buttons, (b) => b.length === 2, 20_000);
    expect(app.state.linked.map((l) => l.path)).toEqual(['jobs', 'jobs', 'link', 'link/undo']);
    await notOnBody();
  });

  it('linking changes no answer the person typed', async () => {
    app.state.picks = PICKS;
    await filled();
    await page.fill('[name=nick]', 'Ada L');
    await click('have');
    await find((d) => d.k === 'find' && d.focused);
    await pickOne();
    await find((d) => d.k === 'linked' && d.data === 'Linked to your job.');
    expect(await vals(['name', 'years', 'nick', 'why'])).toEqual(['Ada Lovelace', '7', 'Ada L', 'Because of the engines.']);
  });

  it('a job with its own resume: the general file goes out and the job\'s goes in', async () => {
    app.state.answers['CV'] = { file: 'General.pdf', base64: B64 };
    app.state.resume = () => (app.state.job ? { used: { source: 'job', name: 'Job.pdf' } } : { used: { source: 'general', name: 'General.pdf' } });
    app.state.picks = PICKS;
    await filled();
    expect(await cv()).toEqual(['General.pdf']);
    expect(await line('resume')).toBe('Resume: General.pdf, your general resume');
    // The job the person picks has its own resume, so the app says so on the link.
    app.state.own = { name: 'Job.pdf', base64: B64 };
    await click('have');
    await find((d) => d.k === 'find' && d.focused);
    await pickOne();
    await find((d) => d.k === 'linked' && d.data === 'Linked to your job.');
    await until(cv, (f) => f.join() === 'Job.pdf', 20_000);
    // Until the write is confirmed, the field is still "Writing...", and what stands in it is not yet ours.
    await until(() => line('resume'), (t) => t === 'Resume: Job.pdf, made for this job', 20_000);
    await notOnBody();
  });
});