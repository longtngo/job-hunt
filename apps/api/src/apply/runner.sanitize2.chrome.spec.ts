// Sanitize round 2, batch A, on real headless Chrome behind the gate: a busy page during the Apply loop and a bounded
// screenshot (A3), the resume and files (A7), a Lever radio (A8), a starred label (A9), a control the agent cannot read
// (A12), a voluntary answer never remembered (A13). The pages are the reviewer's ATS shapes.
import { describe, expect, it, vi } from 'vitest';
import { OK_PAGE, NE, withGated } from './test/forms';
import { posts, withRunner } from './test/host';
import { shoot } from './runner';

const T = 60_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = (inner: string, button = 'Submit') => ({ html: `<form method=post action=/done>${inner}<button type=submit>${button}</button></form>` });

describe('a busy page (A3)', () => {
  it('Stop during the Apply loop settles at once, not when the page is idle again', withRunner({
    '/p': { html: '<button id=ap onclick="setTimeout(() => { const t = Date.now(); while (Date.now() - t < 5000); }, 500)">Apply</button>' },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/p'));
    for (let i = 0; i < 100 && !h.steps.some((s) => s.text === 'Clicked Apply'); i++) await wait(50);
    await wait(1200); // clicked, and busy since 0.5 s: the loop's read is stuck
    expect(h.steps.map((s) => s.text)).toContain('Clicked Apply');
    const t0 = Date.now();
    await runner.stop();
    await done;
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    await wait(4500); // the page goes idle before Chrome closes
  }), T);

  it('a screenshot of a busy page is none after its bound, a free page gives a jpeg', () =>
    withGated({ '/busy': { html: '<p>Done</p><script>setTimeout(() => { const t = Date.now(); while (Date.now() - t < 4000); }, 100)</script>' }, '/free': { html: '<p>Hi</p>' } }, {}, async (f, { page: p }) => {
      await p.goto(f.url('/free'));
      expect((await shoot(p))?.subarray(0, 2).toString('hex')).toBe('ffd8');
      await p.goto(f.url('/busy'));
      await wait(300);
      const t0 = Date.now();
      expect(await shoot(p, 500)).toBeNull();
      expect(Date.now() - t0).toBeLessThan(2000);
      await wait(3500);
    }), T);
});

describe('files (A7)', () => {
  const gh = '<fieldset><legend>Resume/CV <span>*</span></legend><button type=button>Attach</button><input type=file name=resume id=resume_file required></fieldset>';
  const wd = '<h3>Resume</h3><label for=cv>Select files</label><input id=cv type=file name=cv>';
  for (const [name, inner] of [['Greenhouse', gh], ['Workday', wd]] as const)
    it(`${name}: the resume is attached`, withRunner({ '/p': page(NE + inner), '/done': { html: OK_PAGE } }, { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await h.until('review');
      expect(await runner.page?.evaluate(() => document.querySelector<HTMLInputElement>('input[type=file]')?.files?.length)).toBe(1);
      expect(runner.snapshot().review?.fields.map((x) => x.value)).toContain('resume.pdf');
    }), T);

  it('a required Portfolio file is the user\'s turn, and nothing is sent', withRunner({
    '/p': page(NE + gh + '<label for=pf>Portfolio *</label><input id=pf type=file name=pf required>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'file' });
    expect(h.steps.map((s) => s.text)).toContain("The form needs a file the agent can't attach: Portfolio *");
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('ATS shapes (A8, A9, A12)', () => {
  it('Lever: the radio group is labelled by its question and the profile answers it', withRunner({
    '/p': page(NE + '<div class=custom><div class=application-label>Are you currently authorized to work in the US?<span class=required>✱</span></div><ul><li><label><input type=radio name=a value=Yes required><span>Yes</span></label></li><li><label><input type=radio name=a value=No><span>No</span></label></li></ul></div>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Are you currently authorized to work in the US?', value: 'Yes', source: 'profile' });
  }), T);

  it('"Years of experience *" with no required attribute is asked, not skipped', withRunner({
    '/p': { html: `<form method=post action=/done novalidate>${NE}<label for=y>Years of experience *</label><input id=y name=y><button type=submit>Submit</button></form>` },
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => [q.label, q.required])).toEqual([['Years of experience *', true]]);
  }), T);

  it('Ashby: a Yes/No button pair is a review with a note, whatever the policy', withRunner({
    '/p': page(NE + '<div><label for=q9>Are you authorized to work in the United States?</label><div id=q9 class=yesno><button type=button>Yes</button><button type=button>No</button></div><input type=hidden name=q9 required></div>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'never', reviewAt: 'end' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(runner.snapshot().review).toMatchObject({ reason: 'unread', unread: ['Are you authorized to work in the United States?'] });
    expect(posts(f)).toEqual([]);
  }), T);

  it('a page the agent reads whole has no note and goes on under never', withRunner({
    '/p': page(NE),
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.calls).toContain('submitted');
  }), T);
});

describe('voluntary answers are not remembered (A13)', () => {
  it('answer with remember on a voluntary question is not offered to remember()', withRunner({
    '/p': page(NE + '<label for=g>Gender</label><select id=g name=g><option value="">Select</option><option>Male</option><option>Female</option></select>'),
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    expect(q).toMatchObject({ reason: 'voluntary', rememberable: false });
    const remember = vi.fn();
    runner.answer({ fieldId: q.fieldId, value: 'Male', remember: true }, remember);
    expect(remember).not.toHaveBeenCalled();
  }), T);
});
