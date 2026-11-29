// Sanitize round 1, batch A, on real headless Chrome behind the gate: Stop and close during a cold launch (A1), a hand-back
// on a busy page (A2), the Apply control (A4), a radio under text-transform (A5).
import { describe, expect, it } from 'vitest';
import { fakeModels } from '../ai/models';
import { ApplyRunner } from './runner';
import { NE, OK_PAGE, withGated } from './test/forms';
import { fakeHost, TIMING, withRunner } from './test/host';

const T = 60_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const form = (action: string, inner = NE, button = 'Submit') => `<form method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
const single = { html: form('/done') };

describe('Stop and close during a cold Chrome launch (A1)', () => {
  /** A runner whose context() takes 1.5 s, as a cold Chrome launch does. */
  const cold = (body: (t: { f: { url: (p: string) => string }; h: ReturnType<typeof fakeHost>; runner: ApplyRunner; pages: () => number }) => Promise<void>) =>
    withGated({ '/p': single }, {}, async (f, g) => {
      const h = fakeHost({ stop: 'always' });
      const runner = new ApplyRunner({ context: async () => (await wait(1500), g.ctx), gate: g.gate, models: fakeModels(), host: h.host, timing: TIMING });
      try {
        await body({ f, h, runner, pages: () => g.ctx.pages().length });
      } finally {
        await runner.close('closed-by-you').catch(() => undefined);
      }
    });

  it('Stop at 300 ms: the run ends stopped, never running again, no page opened', () =>
    cold(async ({ f, h, runner, pages }) => {
      const before = pages();
      const done = runner.run(f.url('/p'));
      await wait(300);
      await runner.stop();
      await done;
      await wait(2500);
      expect(h.states).toEqual([{ s: 'stopped', reason: 'by-you' }]);
      expect(pages()).toBe(before);
    }), T);

  it('close at 300 ms: no page is left open', () =>
    cold(async ({ f, h, runner, pages }) => {
      const before = pages();
      const done = runner.run(f.url('/p'));
      await wait(300);
      await runner.close('closed-by-you');
      await done;
      await wait(2500);
      expect(h.calls.at(-1)).toBe('closed closed-by-you');
      expect(h.states.filter((s) => s.s === 'running')).toEqual([]);
      expect(pages()).toBe(before);
    }), T);
});

describe('hand-back on a busy page (A2)', () => {
  it('Stop settles the hand-back at once, not when the page is idle again', withRunner({
    '/busy': { html: form('/noconf') + '<button type=button id=busy onclick="setTimeout(() => { const t = Date.now(); while (Date.now() - t < 6000); }, 100)">Busy</button>' },
    '/noconf': { html: '<p>Done.</p>' },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/busy'));
    await h.until('review');
    runner.takeControl();
    const b = await runner.page?.locator('#busy').boundingBox();
    if (!b) throw new Error('no box');
    await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
    await wait(300); // busy now
    const back = runner.handBack();
    await wait(400);
    const t0 = Date.now();
    await runner.stop();
    await back;
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    await wait(6000); // let the page go idle before it is closed
  }), T);
});

describe('Apply controls (A4)', () => {
  it('Apply with LinkedIn is never clicked while Apply now is there', withRunner({
    '/p': { html: '<a href=/li>Apply with LinkedIn</a> <a href=/single>Apply now</a>' },
    '/single': single,
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(h.steps.map((s) => s.text)).toContain('Clicked Apply now');
    expect(f.log.map((l) => l.url)).not.toContain('/li');
  }), T);

  it('a page with only Apply with LinkedIn stops no-apply without a click', withRunner({
    '/p': { html: '<a href=/li>Apply with LinkedIn</a>' },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    expect(h.steps.map((s) => s.text).filter((t) => t.startsWith('Clicked'))).toEqual([]);
    expect(f.log.map((l) => l.url)).not.toContain('/li');
  }), T);
});

describe('a radio under text-transform (A5)', () => {
  it('the option is picked whatever the label looks like', withRunner({
    '/p': { html: form('/done', NE + '<fieldset><legend>Are you authorized to work in the US?</legend><label style="text-transform:uppercase"><input type=radio name=auth value=y>Yes</label><label style="text-transform:uppercase"><input type=radio name=auth value=n>No</label></fieldset>') },
    '/done': { html: OK_PAGE },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    expect(await runner.page?.locator('input[value=y]').isChecked()).toBe(true);
    expect(h.steps.map((s) => s.text).filter((t) => t.endsWith('was not ready'))).toEqual([]);
  }), T);
});
