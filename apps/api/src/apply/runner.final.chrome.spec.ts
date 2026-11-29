// Final whole-branch review, round A, on real headless Chrome behind the gate: each arm is a reviewer's probe shape
// (~/reports/job-hunt/2026-11/2026-11-29/final-review-safety and final-review-correctness).
import type { ApplyReviewAt, ApplyStop } from '@jh/shared';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { Gate } from './gate';
import type { ApplyRunner } from './runner';
import { NE, OK_PAGE } from './test/forms';
import { answering, type FakeHost, posts, withRunner } from './test/host';

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit application') => `<form id=f method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`${what} not reached`);
    await wait(25);
  }
}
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

describe('S1: a user send during control is maybe sent', () => {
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

describe('S4: the first application to an employer reviews every page, whatever the scope', () => {
  const A1 = { '/a1': { html: form('/next', NE, 'Next') }, '/next': { html: OK_PAGE } };
  it('p14: always + end, first for employer: page 1 ("Next" that submits) is reviewed', withRunner(A1, { stop: 'always', reviewAt: 'end', firstForEmployer: () => true }, async ({ f, h, runner }) => {
    void runner.run(f.url('/a1'));
    await h.until('review');
    expect(runner.snapshot().review).toMatchObject({ page: 1, reason: 'first' });
    expect(posts(f)).toEqual([]);
  }), T);
  it('control: always + end, a second application to the employer: no page-1 review', withRunner(A1, { stop: 'always', reviewAt: 'end', firstForEmployer: () => false }, async ({ f, h, runner }) => {
    await runner.run(f.url('/a1'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(h.states.map((s) => s.s)).not.toContain('review');
  }), T);
});

describe('C5: the stop policy and review scope are fixed when the run starts', () => {
  const M = { '/m': { html: form('/step2', NE, 'Next') }, '/step2': { html: form('/done', '<label for=ph>Phone</label><input id=ph name=ph type=tel>') }, '/done': { html: OK_PAGE } };
  it('always -> never while page 1 waits: page 2 is still reviewed', () => {
    const o: { stop: ApplyStop; reviewAt: ApplyReviewAt } = { stop: 'always', reviewAt: 'page' };
    return withRunner(M, o, async ({ f, h, runner }) => {
      void runner.run(f.url('/m'));
      await h.until('review');
      o.stop = 'never';
      o.reviewAt = 'end';
      runner.approve();
      await until(() => runner.snapshot().review?.page === 2 || h.calls.includes('submitted'), 'page 2');
      expect(runner.snapshot().review).toMatchObject({ page: 2, reason: 'always' });
      expect(posts(f)).toEqual(['POST /step2']);
    })();
  }, T);
});

describe('S6: filled is recorded at the first fill', () => {
  it('a run that ends before its first release records filled', withRunner(SINGLE, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/s1'));
    await h.until('review');
    expect(h.records.some((r) => r.filled === true)).toBe(true);
    await runner.close('closed-by-you');
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('S7: confirm records the sends that went', () => {
  for (const act of ['stop', 'takeControl'] as const)
    it(`${act} during a held send -> confirm, the record lists the POST`, withRunner({ '/s1': { html: form('/done') }, '/done': { ...{ html: OK_PAGE }, delayMs: 3000 } }, { stop: 'never' }, async ({ f, g, h, runner }) => {
      const done = runner.run(f.url('/s1'));
      await until(() => g.gate.passes().some((p) => p.method === 'POST'), 'the release POST');
      void runner[act]();
      await done;
      expect(h.state).toEqual({ s: 'confirm' });
      expect(h.records.at(-1)?.sent?.map((x) => `${x.method} ${new URL(`http://${x.path}`).pathname}`)).toEqual(['POST /done']);
    }), T);
});

describe('S8: the filled values leave memory at every run end', () => {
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

describe('C1: someone else\'s details in a section are never the user\'s (s7-ref)', () => {
  const ref = '<fieldset><legend>Professional reference</legend><label for=rn>Name</label><input id=rn name=ref_name required><label for=re>Email</label><input id=re name=ref_email type=email><label for=rp>Phone</label><input id=rp name=ref_phone type=tel></fieldset>';
  it('the reference Name is asked, Email and Phone skipped; nothing of the user\'s in their places', withRunner({ '/ref': { html: form('/done', NE + ref) }, '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/ref'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => [q.label, q.context])).toEqual([['Name', 'Professional reference']]);
    await answering(h, runner, 'running', 'Grace Hopper');
    await until(() => h.calls.includes('submitted'), 'submitted');
    const body = new URLSearchParams(f.log.find((l) => l.method === 'POST')?.body);
    expect([body.get('fn'), body.get('ref_name'), body.get('ref_email'), body.get('ref_phone')]).toEqual(['Ada Lovelace', 'Grace Hopper', '', '']);
  }), T);
  it('control: a "Contact information" section fills from the profile', withRunner({ '/ci': { html: form('/done', `<h3>Contact information</h3>${NE}`) }, '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/ci'));
    expect(h.calls.at(-1)).toBe('submitted');
    const body = new URLSearchParams(f.log.find((l) => l.method === 'POST')?.body);
    expect([body.get('fn'), body.get('em')]).toEqual(['Ada Lovelace', 'ada@x.io']);
  }), T);
});
