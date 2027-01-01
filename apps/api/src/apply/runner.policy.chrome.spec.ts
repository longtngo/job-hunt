// The runner's review policy and what it never fills, on real headless Chrome behind the gate: the first application to an
// employer reviews every page, the policy is fixed when the run starts, someone else's details are never the user's.
import type { ApplyReviewAt, ApplyStop } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { NE, OK_PAGE, until } from '../fill/test/forms';
import { answering, posts, withRunner } from './test/host';

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit application') => `<form id=f method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;

describe('the first application to an employer reviews every page, whatever the scope', () => {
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

describe('the stop policy and review scope are fixed when the run starts', () => {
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

describe('someone else\'s details in a section are never the user\'s', () => {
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
