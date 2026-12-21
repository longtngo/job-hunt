// The sent-field list of a run the user took control of and that ends at confirm (backlog 36): one describe per cause.
import { describe, expect, it } from 'vitest';
import type { ApplyRunner } from './runner';
import { NE, wait } from './test/forms';
import { type FakeHost, withRunner } from './test/host';

const T = 60_000;
const withAlways: typeof withRunner = (routes, o, body) => withRunner(routes, { stop: 'always', ...o }, body);
const form = (action: string) => `<form id=f method=post action=${action}>${NE}<button type=submit>Submit</button></form>`;
const RECEIVED = { html: '<h1>Thank you! We have received your application.</h1>' };
const SLOW = { '/real': { html: form('/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 1500 } };

async function click(runner: ApplyRunner, sel: string): Promise<void> {
  const b = await runner.page?.locator(sel).boundingBox();
  if (!b) throw new Error(`${sel} has no box`);
  await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
}
const labels = (h: FakeHost) => h.records.at(-1)?.fields?.map((x) => x.label);

describe('cause C1: a user send under control, then the run ends', () => {
  const sent = async ({ f, g, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0]) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.takeControl();
    await click(runner, 'button');
    const deadline = Date.now() + 5000;
    while (!g.gate.passes().some((x) => x.body) && Date.now() < deadline) await wait(25);
    expect(g.gate.passes().some((x) => x.body)).toBe(true);
    return runner;
  };
  // The list a submitted hand-back records for the same form: the arms below must equal it.
  const planned = ['Full name', 'Email'];

  it('Stop: confirm, and the record holds the fields the form sent', withAlways(SLOW, {}, async (c) => {
    await (await sent(c)).stop();
    expect(c.h.state).toEqual({ s: 'confirm' });
    expect(labels(c.h)).toEqual(planned);
  }), T);

  it('close: confirm, and the record holds the fields the form sent', withAlways(SLOW, {}, async (c) => {
    await (await sent(c)).close('closed-by-you');
    expect(c.h.state).toEqual({ s: 'confirm' });
    expect(labels(c.h)).toEqual(planned);
  }), T);

  it('hand-back that is submitted records the same list, one field each', withAlways({ '/real': { html: form('/apply-ok') }, '/apply-ok': RECEIVED }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.takeControl();
    await click(runner, 'button');
    await runner.page?.waitForURL(/\/apply-ok$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(labels(h)).toEqual(planned);
  }), T);
});
