// The runner's run lifecycle on real headless Chrome behind the gate: Stop and close during a cold launch, a hand-back and
// a screenshot on a busy page, a user send during control (maybe sent), what a run end records and keeps. Each arm is a
// reviewer's probe shape.
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { fakeModels } from '../ai/models';
import type { Gate } from './gate';
import { ApplyRunner, shoot } from './runner';
import { NE, OK_PAGE, until, wait, withGated } from '../fill/test/forms';
import { fakeHost, type FakeHost, posts, TIMING, withRunner } from './test/host';

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit application') => `<form id=f method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
async function click(runner: ApplyRunner, sel: string): Promise<void> {
  const b = await runner.page?.locator(sel).boundingBox();
  if (!b) throw new Error(`${sel} has no box`);
  await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
}
const values = (g: Gate) => (g as unknown as { values: string[] }).values;
const SINGLE = { '/s1': { html: form('/done') }, '/done': { html: OK_PAGE } };
/** p13: at review the user takes control and clicks Submit; the POST goes. */
async function userSubmits(f: { log: { method: string }[] }, h: FakeHost, runner: ApplyRunner): Promise<void> {
  runner.takeControl();
  await click(runner, '#f button');
  await until(() => posts(f as never).includes('POST /done'), 'the user send');
  await until(() => h.records.some((r) => r.maybeSent), 'the maybe-sent write'); // written at once, before any Stop (p16)
}
/** A page that freezes its own thread for `ms`, `after` ms after the script runs. */
const spin = (after: number, ms: number) => `setTimeout(() => { const t = Date.now(); while (Date.now() - t < ${ms}); }, ${after})`;
const plain = (action: string, inner = NE, button = 'Submit') => `<form method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
const plainSingle = { html: plain('/done') };

describe('Stop and close during a cold Chrome launch', () => {
  /** A runner whose context() takes 1.5 s, as a cold Chrome launch does. */
  const cold = (body: (t: { f: { url: (p: string) => string }; h: ReturnType<typeof fakeHost>; runner: ApplyRunner; pages: () => number }) => Promise<void>) =>
    withGated({ '/p': plainSingle }, {}, async (f, g) => {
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

describe('a hand-back on a busy page', () => {
  it('Stop settles the hand-back at once, not when the page is idle again', withRunner({
    '/busy': { html: plain('/noconf') + '<button type=button id=busy onclick="setTimeout(() => { const t = Date.now(); while (Date.now() - t < 6000); }, 100)">Busy</button>' },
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

describe('a busy page', () => {
  it('Stop during the Apply loop settles at once, not when the page is idle again', withRunner({
    '/p': { html: `<button id=ap onclick="${spin(500, 5000)}">Apply</button>` },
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
    withGated({ '/busy': { html: `<p>Done</p><script>${spin(100, 4000)}</script>` }, '/free': { html: '<p>Hi</p>' } }, {}, async (f, { page: p }) => {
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

describe('a user send during control is maybe sent', () => {
  it('p13: Stop after the user submitted -> confirm, never stopped; job not back', withRunner(SINGLE, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    await userSubmits(f, h, runner);
    await runner.stop();
    expect(h.state).toEqual({ s: 'confirm' });
    expect(h.states.map((s) => s.s)).not.toContain('stopped');
    expect(h.calls.filter((c) => c.startsWith('closed'))).toEqual([]);
  }), T);

  it('R4: a page whose close is held cannot hold Stop: confirm within 3 s', withRunner(SINGLE, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    await userSubmits(f, h, runner);
    const page = runner.page as Page;
    page.close = () => new Promise<void>(() => undefined); // a close that never settles (a just-committed navigation)
    const t0 = Date.now();
    await runner.stop();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(h.state).toEqual({ s: 'confirm' });
  }), T);

  it('Close of a stopped page the user then submitted from -> confirm, never closed', withRunner(SINGLE, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    await runner.stop();
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    await userSubmits(f, h, runner);
    await runner.close('closed-by-you');
    expect(h.state).toEqual({ s: 'confirm' });
    expect(h.calls.filter((c) => c.startsWith('closed'))).toEqual([]);
  }), T);

  it('a sign-in POST carrying the email under control counts too (safe side)', withRunner({
    '/s1': { html: form('/done') + "<button type=button id=lg onclick=\"fetch('/login', { method: 'POST', body: new URLSearchParams({ u: 'ada@x.io' }) })\">Sign in</button>" },
    '/login': { html: 'ok' },
  }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    runner.takeControl();
    await click(runner, '#lg');
    await until(() => posts(f).includes('POST /login'), 'the sign-in POST');
    await until(() => h.records.some((r) => r.maybeSent), 'the maybe-sent write');
    await runner.stop();
    expect(h.state).toEqual({ s: 'confirm' });
  }), T);

  it('control: take control with no send, Stop then Close -> stopped, then closed closed-by-you', withRunner(SINGLE, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    runner.takeControl();
    await click(runner, '#fn');
    await runner.stop();
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    await runner.close('closed-by-you');
    expect(h.calls.at(-1)).toBe('closed closed-by-you');
    expect(h.records.some((r) => r.maybeSent)).toBe(false);
  }), T);
});

describe('filled is recorded at the first fill', () => {
  it('a run that ends before its first release records filled', withRunner(SINGLE, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    expect(h.records.some((r) => r.filled === true)).toBe(true);
    await runner.close('closed-by-you');
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('confirm records the sends that went', () => {
  for (const act of ['stop', 'takeControl'] as const)
    it(`${act} during a held send -> confirm, the record lists the POST`, withRunner({ '/s1': { html: form('/done') }, '/done': { ...{ html: OK_PAGE }, delayMs: 3000 } }, { stop: 'never' }, async ({ f, g, h, runner }) => {
      const done = runner.run(f.url('/s1'));
      await until(() => g.gate.passes().some((p) => p.method === 'POST'), 'the release POST');
      void runner[act]();
      await done;
      expect(h.state).toEqual({ s: 'confirm' });
      expect(h.records.at(-1)?.sent?.map((x) => `${x.method} ${new URL(`http://${x.path}`).pathname}`).filter((x) => x !== 'GET /favicon.ico')).toEqual(['POST /done']); // Chrome's own favicon GET may land in the window
    }), T);
});

describe('the filled values leave memory at every run end', () => {
  it('close: none kept', withRunner(SINGLE, { stop: 'always' }, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    expect(values(g.gate)).toContain('ada@x.io'); // the probe sees them while the run is live
    await runner.close('closed-by-you');
    expect(values(g.gate)).toEqual([]);
  }), T);
  it('confirm: none kept', withRunner({ '/s1': { html: form('/done') }, '/done': { html: '<p>Got it.</p>' } }, { stop: 'never' }, async ({ f, g, h, runner }) => {
    await runner.run(f.url('/s1'));
    expect(h.state).toEqual({ s: 'confirm' });
    expect(values(g.gate)).toEqual([]);
  }), T);
});
