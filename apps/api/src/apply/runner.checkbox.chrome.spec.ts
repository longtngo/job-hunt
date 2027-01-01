// The runner on Ashby's checkbox-group questions, on real headless Chrome: an answer ticks the chosen option's own input
// and no other, in its group or any other (two groups both have an "Other"), and a retry round leaves it as it was.
import { describe, expect, it } from 'vitest';
import { ASHBY_CSS, ASHBY_LIVE } from '../fill/test/ashby-live';
import { NE, OK_PAGE } from '../fill/test/forms';
import { answering, posts, withRunner } from './test/host';
import type { ApplyRunner } from './runner';

const A = ASHBY_LIVE;
const T = 90_000;
const GROUPS = `${A.checkboxHear}${A.checkboxOrientation}${A.checkboxEthnicity}${A.checkboxCommunities}`;
// Ticking anything reveals one required field the plan never saw, so a second round runs after the first fill.
const REVEAL = `<div id=slot></div><script>document.addEventListener('change', () => { if (!document.getElementById('late')) document.getElementById('slot').innerHTML = '<label for=late>Current employer *</label><input id=late name=late required>'; }, { once: true });</script>`;
const routes = { '/p': { html: `${ASHBY_CSS}<form onsubmit="return false">${NE}${GROUPS}${REVEAL}<button type=submit>Submit</button></form>` }, '/done': { html: OK_PAGE } };
const HEAR = 'How did you hear about this job?';
const ORIENTATION = 'How do you identify your sexual orientation?';
/** Each group's ticked inputs, as `group index: option name` (the fieldset order is hear, orientation, ethnicity, communities). */
const ticked = (p: import('playwright').Page) =>
  p.evaluate(() => [...document.querySelectorAll('fieldset')].flatMap((fs, i) => [...fs.querySelectorAll<HTMLInputElement>('input:checked')].map((x) => `${i}:${x.name}`)));

describe('an Ashby checkbox answer ticks the chosen option only', () => {
  it('the hear-about question is asked as required with its options, the orientation one as voluntary', withRunner(routes, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('waiting');
    const hear = runner.snapshot().questions.find((q) => q.label.startsWith(HEAR));
    expect(hear).toMatchObject({ required: true });
    expect(hear?.options).toContain('Recruiter');
    expect(runner.snapshot().questions.find((q) => q.label.startsWith(ORIENTATION))).toMatchObject({ reason: 'voluntary' });
  }), T);

  it('Each answer ticks exactly its own input (Recruiter, the orientation Other, not the ethnicity Other), and a retry round keeps them', withRunner(routes, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    const answers: Record<string, string> = { [HEAR]: 'Recruiter', [ORIENTATION]: 'Other', 'Which ethnicity': 'White', 'Which of the following': 'Veteran' };
    const deadline = Date.now() + 60_000;
    let seenLate = false;
    while (h.state?.s !== 'review') {
      if (Date.now() > deadline) throw new Error(`not reached; ${JSON.stringify(h.states)}`);
      if (h.state?.s === 'waiting' && h.state.turn === 'question')
        for (const q of runner.snapshot().questions) {
          if (q.label.startsWith('Current employer')) seenLate = true;
          const key = Object.keys(answers).find((k) => q.label.startsWith(k));
          runner.answer({ fieldId: q.fieldId, value: key ? answers[key] : (q.options[0] ?? 'x') }, () => undefined);
        }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(seenLate).toBe(true);
    const got = await ticked(runner.page!);
    // Exactly one input per group, and each group's own: orientation's Other, never ethnicity's.
    expect(got).toEqual(['0:Recruiter', '1:Other', '2:White', '3:Veteran']);
    expect(runner.snapshot().review?.fields).toContainEqual(expect.objectContaining({ label: HEAR, value: 'Recruiter' }));
    expect(posts(f)).toEqual([]);
  }), T);

  describe('under Take control, the record names the options that went', () => {
    const sent = (attrs = '') => ({ '/p': { html: `${ASHBY_CSS}<form method=post action=/done${attrs}>${NE}${A.checkboxHear}<button type=submit>Submit</button></form>` }, '/done': { html: OK_PAGE } });
    /** The user clicks each option's label (Recruiter, ticked by the agent, first), then submits; the record of the question. */
    const control = (clicks: string[], want: string, attrs = '', source?: string) =>
      withRunner(sent(attrs), { stop: 'always' }, async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        const asked = new Promise<void>((done) => {
          const t = setInterval(() => {
            if (h.state?.s === 'waiting' && h.state.turn === 'question') {
              for (const q of runner.snapshot().questions) runner.answer({ fieldId: q.fieldId, value: q.label.startsWith(HEAR) ? 'Recruiter' : (q.options[0] ?? 'x') }, () => undefined);
            }
            if (h.state?.s === 'review') {
              clearInterval(t);
              done();
            }
          }, 25);
        });
        await asked;
        runner.takeControl();
        for (const c of clicks) await tap(runner, c);
        await tap(runner, 'Submit');
        await runner.page?.waitForURL(/\/done$/);
        await runner.handBack();
        const fields = h.records.at(-1)?.fields ?? [];
        expect(fields.find((x) => x.label === HEAR)).toMatchObject({ value: want, ...(source ? { source } : {}) });
        expect(fields.filter((x) => x.label === HEAR)).toHaveLength(1);
      });
    const tap = async (runner: ApplyRunner, text: string) => {
      const b = await runner.page?.locator('label, button', { hasText: new RegExp(`^${text}$`) }).first().boundingBox();
      if (!b) throw new Error(`${text} has no box`);
      await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
    };
    it('the user ticks Techqueria instead: the record says Techqueria', control(['Recruiter', 'Techqueria'], 'Techqueria', '', 'typed'), T);
    it('the user changes nothing: the record keeps the agent\'s pick and its source', control([], 'Recruiter', '', 'asked'), T);
    it('the user ticks Word of Mouth instead: the record says Word of Mouth', control(['Recruiter', 'Word of Mouth'], 'Word of Mouth'), T);
    it('the user unticks it and sends none: the record is empty, never an option that did not go', control(['Recruiter'], ''), T);
    it('a group the agent skipped, ticked by the user: the record names its options once, never "on"', withRunner({
      '/p': { html: `${ASHBY_CSS}<form method=post action=/done>${NE}<div data-field-path=r><fieldset><label for=zz>Which references may we contact?</label><label><input type=checkbox name=ref_a>Alice</label><label><input type=checkbox name=ref_b>Bob</label></fieldset></div><button type=submit>Submit</button></form>` },
      '/done': { html: OK_PAGE },
    }, { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answering(h, runner, 'review');
      runner.takeControl();
      await tap(runner, 'Alice');
      await tap(runner, 'Bob');
      await tap(runner, 'Submit');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      const refs = (h.records.at(-1)?.fields ?? []).filter((x) => x.label.startsWith('Which references'));
      expect(refs).toEqual([expect.objectContaining({ value: 'Alice, Bob', source: 'typed' })]);
    }), T);
    it('two questions sharing an option name ("Other"): the record credits only the question that ticked it', withRunner({
      '/p': { html: `${ASHBY_CSS}<form method=post action=/done>${NE}${A.checkboxOrientation}${A.checkboxEthnicity}<button type=submit>Submit</button></form>` },
      '/done': { html: OK_PAGE },
    }, { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const answers: Record<string, string> = { [ORIENTATION]: 'Other', 'Which ethnicity': 'White' };
      const deadline = Date.now() + 30_000;
      while (h.state?.s !== 'review') {
        if (Date.now() > deadline) throw new Error('review not reached');
        if (h.state?.s === 'waiting' && h.state.turn === 'question')
          for (const q of runner.snapshot().questions) runner.answer({ fieldId: q.fieldId, value: answers[Object.keys(answers).find((k) => q.label.startsWith(k)) ?? ''] ?? (q.options[0] ?? 'x') }, () => undefined);
        await new Promise((r) => setTimeout(r, 25));
      }
      runner.takeControl();
      await tap(runner, 'Submit');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      const fields = h.records.at(-1)?.fields ?? [];
      expect(fields.find((x) => x.label.startsWith('Which ethnicity'))).toMatchObject({ value: 'White' });
      expect(fields.find((x) => x.label.startsWith(ORIENTATION))).toMatchObject({ value: 'Other' });
    }), T);
    const SKIPPED = (inner: string, extra = '') => ({
      '/p': { html: `${ASHBY_CSS}<form method=post action=/done>${NE}<div data-field-path=r><fieldset><label for=zz>Which references may we contact?</label>${inner}</fieldset></div>${extra}<button type=submit>Submit</button></form>` },
      '/done': { html: OK_PAGE },
    });
    const refs = async (f: Parameters<Parameters<typeof withRunner>[2]>[0]['f'], h: Parameters<Parameters<typeof withRunner>[2]>[0]['h'], runner: ApplyRunner, clicks: string[]) => {
      void runner.run(f.url('/p'));
      await answering(h, runner, 'review');
      runner.takeControl();
      for (const c of clicks) await tap(runner, c);
      await tap(runner, 'Submit');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      return (h.records.at(-1)?.fields ?? []).filter((x) => x.label.startsWith('Which references'));
    };
    it('a box the page ticked by default and the user left alone is not recorded', withRunner(
      SKIPPED('<label><input type=checkbox name=ref_a checked>Alice</label><label><input type=checkbox name=ref_b>Bob</label>'), { stop: 'always' },
      async ({ f, h, runner }) => expect(await refs(f, h, runner, [])).toEqual([]),
    ), T);
    it('another input named like an option (a hidden Other) does not credit that option', withRunner(
      SKIPPED('<label><input type=checkbox name=Alice>Alice</label><label><input type=checkbox name=Other>Other</label>', '<input type=hidden name=Other value=x>'), { stop: 'always' },
      async ({ f, h, runner }) => expect(await refs(f, h, runner, ['Alice'])).toEqual([expect.objectContaining({ value: 'Alice', source: 'typed' })]),
    ), T);
    it('an option whose text is inside another option of the group value ("Asian" in "East Asian") is not credited', withRunner({
      '/p': { html: `${ASHBY_CSS}<form method=post action=/done>${NE}<div data-field-path=ra><fieldset><label for=zz>Which ethnicity are you?</label><label><input type=checkbox name="East Asian">East Asian</label><label><input type=checkbox name=Asian>Asian</label></fieldset></div><div data-field-path=rb><fieldset><label for=zz>Which ethnicity do you prefer?</label><label><input type=checkbox name=Asian>Asian</label><label><input type=checkbox name=Other>Other</label></fieldset></div><button type=submit>Submit</button></form>` },
      '/done': { html: OK_PAGE },
    }, { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const deadline = Date.now() + 30_000;
      while (h.state?.s !== 'review') {
        if (Date.now() > deadline) throw new Error('review not reached');
        if (h.state?.s === 'waiting' && h.state.turn === 'question')
          for (const q of runner.snapshot().questions) runner.answer({ fieldId: q.fieldId, value: q.label.startsWith('Which ethnicity are') ? 'East Asian' : 'Other' }, () => undefined);
        await new Promise((r) => setTimeout(r, 25));
      }
      runner.takeControl();
      await tap(runner, 'Asian'); // the name both groups' "Asian" shares goes in the body
      await tap(runner, 'Submit');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      const got = (h.records.at(-1)?.fields ?? []).filter((x) => x.label.startsWith('Which ethnicity')).map((x) => x.value);
      expect(got).toEqual(['East Asian', 'Other']);
    }), T);
    it('a body that is no form body (text/plain) leaves the record as the agent filled it', control(['Recruiter', 'Techqueria'], 'Recruiter', ' enctype=text/plain'), T);
  });
});
