// The sent-field list of a run the user took control of and that ends at confirm (backlog 36): one describe per cause.
import { describe, expect, it } from 'vitest';
import type { ApplyRunner } from './runner';
import { ASHBY_CSS, ASHBY_LIVE } from './test/ashby-live';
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

describe('cause C2: a not-ready stop, then the user takes control and sends', () => {
  // "Your nick" is asked, answered "Ada", and never takes the fill (readonly): not ready twice. The user then types their own.
  const nick = (action: string) => `<form id=f method=post action=${action}>${NE}<label for=n>Your nick*</label><input id=n name=n required readonly><button type=submit>Submit</button></form>`;
  const stopped = async ({ f, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0]) => {
    void runner.run(f.url('/real'));
    await h.until('waiting');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
    const deadline = Date.now() + 10_000;
    while ((h.state as { turn?: string } | undefined)?.turn !== 'not-ready' && Date.now() < deadline) await wait(25);
    expect(h.state).toEqual({ s: 'waiting', turn: 'not-ready' });
    runner.takeControl();
    await runner.page?.evaluate(() => {
      const n = document.querySelector<HTMLInputElement>('#n')!;
      n.readOnly = false;
      n.value = 'Bob';
    });
    await click(runner, 'button');
  };
  // The agent-filled fields are kept; the not-ready one is left out, or is the user's own value, never the planned "Ada".
  const only = (h: FakeHost) => {
    expect(labels(h)).toEqual(['Full name', 'Email', 'Your nick']);
    const nickField = h.records.at(-1)?.fields?.find((x) => x.label === 'Your nick');
    expect(nickField).toMatchObject({ value: 'Bob', source: 'typed' });
    expect(h.records.at(-1)?.fields?.some((x) => x.value === 'Ada')).toBe(false);
  };

  it('hand-back submitted: the agent-filled fields are recorded, the not-ready one only as typed', withRunner({ '/real': { html: nick('/apply-ok') }, '/apply-ok': RECEIVED }, {}, async (c) => {
    await stopped(c);
    await c.runner.page?.waitForURL(/\/apply-ok$/);
    await c.runner.handBack();
    expect(c.h.calls.at(-1)).toBe('submitted');
    only(c.h);
  }), T);

  it('Stop after a send to a slow page: confirm, same list', withRunner({ '/real': { html: nick('/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 1500 } }, {}, async (c) => {
    await stopped(c);
    const deadline = Date.now() + 5000;
    while (!c.g.gate.passes().some((x) => x.body) && Date.now() < deadline) await wait(25);
    await c.runner.stop();
    expect(c.h.state).toEqual({ s: 'confirm' });
    only(c.h);
  }), T);

  // The not-ready stop at the read after the fill (the other sites share the helper): the Yes press was written, then the
  // agent's Phone fill un-pressed it. The page sends no body field for a pair, so only the helper's exclusion keeps "Yes" out.
  const TITLE = 'Are you authorized to work in the United States?';
  const yes = ASHBY_LIVE.yesno.replace('Do you have at least 8 years of operating software?', TITLE).split('<button ').join('<button type=button ');
  const pairPage = `${ASHBY_CSS}<form method=post action=/apply-ok>${NE}${yes}<div id=ph-row hidden><label for=ph>Phone</label><input id=ph name=ph type=tel></div><button type=submit>Submit</button></form><script>
document.querySelector('[data-option=yes]').addEventListener('click', () => { document.getElementById('ph-row').hidden = false; document.querySelector('[data-option=yes]').setAttribute('aria-pressed', 'true'); });
document.getElementById('ph').addEventListener('input', () => document.querySelector('[data-option=yes]').setAttribute('aria-pressed', 'false'));</script>`;
  it('a written Yes/No press that is not shown any more is left out; the filled fields stay', withRunner({ '/real': { html: pairPage }, '/apply-ok': RECEIVED }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/real'));
    await h.until('waiting', 30_000);
    expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
    runner.takeControl();
    await click(runner, 'button[type=submit]');
    await runner.page?.waitForURL(/\/apply-ok$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(labels(h)).toEqual(['Full name', 'Email', 'Phone']);
  }), T);
});
