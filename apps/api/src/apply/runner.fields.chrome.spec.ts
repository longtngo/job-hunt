// The sent-field list of a run the user took control of and that ends at confirm (backlog 36): one describe per cause.
import { describe, expect, it } from 'vitest';
import type { ApplyRunner } from './runner';
import { ASHBY_CSS, ASHBY_LIVE } from './test/ashby-live';
import { NE, until, wait } from './test/forms';
import { answering, type FakeHost, withRunner } from './test/host';
import { ghUploaded } from './test/react-select';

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

  // A readonly Phone comes after the not-ready field: the agent never reaches its fill, so the record must not list the planned
  // profile phone as sent (with no name the body cannot replace it; with a name the body only says ''). Stop after the user's send.
  for (const ph of ['', ' name=ph']) {
    const page = `<form id=f method=post action=/slow-ok>${NE}<label for=n>Your nick*</label><input id=n name=n required readonly><label for=p>Phone</label><input id=p${ph} type=tel readonly><button type=submit>Submit</button></form>`;
    it(`a field fill never reached (readonly Phone${ph || ', no name'}) is not recorded as sent`, withRunner({ '/real': { html: page }, '/slow-ok': { ...RECEIVED, delayMs: 1500 } }, {}, async (c) => {
      await stopped(c);
      const deadline = Date.now() + 5000;
      while (!c.g.gate.passes().some((x) => x.body) && Date.now() < deadline) await wait(25);
      await c.runner.stop();
      expect(c.h.state).toEqual({ s: 'confirm' });
      expect(labels(c.h)).toEqual(['Full name', 'Email', 'Your nick']);
    }), T);
  }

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

describe('an agent release whose send is in flight, then Stop (backlog 36, same symptom)', () => {
  const approved = async ({ f, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0]) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.approve();
    const deadline = Date.now() + 10_000;
    while (!h.steps.some((x) => x.text.startsWith('Clicked')) && Date.now() < deadline) await wait(25);
    expect(h.steps.some((x) => x.text.startsWith('Clicked'))).toBe(true);
  };
  it('Stop while the outcome is awaited: confirm, the approved fields recorded once each', withRunner(SLOW, { stop: 'always' }, async (c) => {
    await approved(c);
    await c.runner.stop();
    expect(c.h.state).toEqual({ s: 'confirm' });
    expect(labels(c.h)).toEqual(['Full name', 'Email']);
    expect(c.h.records.at(-1)?.sent?.length).toBeGreaterThan(0);
  }), T);

  it('release that goes through records each field once', withRunner({ '/real': { html: form('/apply-ok') }, '/apply-ok': RECEIVED }, { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.approve();
    for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 20_000; ) await wait(50);
    expect(h.calls).toContain('submitted');
    expect(labels(h)).toEqual(['Full name', 'Email']);
  }), T);

  it('Stop before the click (in beforeRelease): confirm, no fields', async () => {
    let r: ApplyRunner | undefined;
    await withRunner(SLOW, { stop: 'always', beforeRelease: () => r?.stop() }, async (c) => {
      r = c.runner;
      void c.runner.run(c.f.url('/real'));
      await c.h.until('review');
      c.runner.approve();
      await c.h.until('confirm');
      expect(c.h.steps.map((s) => s.text).some((t) => t.startsWith('Clicked'))).toBe(false);
      expect(labels(c.h) ?? []).toEqual([]);
    })();
  }, T);
});

describe('a page whose release did not move on is listed once (backlog 119)', () => {
  type C = Parameters<Parameters<typeof withRunner>[2]>[0];
  /** The page swallows its first submit (no request, the same fields): the release is a no-move. */
  const once = (inner: string, tail = '') => `<form id=f method=post action=/apply-ok onsubmit="if(!window.k){window.k=1;return false}">${inner}<button type=submit>Submit</button></form>${tail}`;
  const routes = (html: string) => ({ '/real': { html }, '/apply-ok': RECEIVED });
  const rows = (h: FakeHost) => h.records.at(-1)?.fields?.map((x) => [x.label, x.value, x.source]);
  /** Released once from review, the page stays, and the user has control. */
  const noMove = async ({ f, h, runner }: C) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.approve();
    await until(() => (h.state as { turn?: string } | undefined)?.turn === 'no-move', 'no-move');
    runner.takeControl();
  };
  const type = (runner: ApplyRunner, sel: string, v: string) => runner.page?.locator(sel).evaluate((e, x) => void ((e as HTMLInputElement).value = x), v);
  const submitted = (h: FakeHost) => until(() => h.calls.includes('submitted'), 'submitted', 20_000);

  it('(a) released again and submitted: each field once, with the second release\'s values; the second review shows none as sent before', withRunner(routes(once(NE)), { stop: 'always', reviewAt: 'end' }, async (c) => {
    await noMove(c);
    await type(c.runner, '#em', 'new@x.io');
    void c.runner.handBack();
    await c.h.until('review');
    expect(c.runner.snapshot().review?.sentBefore).toEqual([]);
    c.runner.approve();
    await submitted(c.h);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'new@x.io', 'typed']]);
  }), T);

  const userSends = async (c: C) => {
    await noMove(c);
    await type(c.runner, '#em', 'new@x.io');
    await click(c.runner, 'button[type=submit]');
    await c.runner.page?.waitForURL(/\/apply-ok$/);
    await c.runner.handBack();
    expect(c.h.calls.at(-1)).toBe('submitted');
  };
  it('(b) the user fixes a field and submits: each field once, the corrected value as typed', withAlways(routes(once(NE)), {}, async (c) => {
    await userSends(c);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'new@x.io', 'typed']]);
  }), T);

  it('(b) the same, then Stop while the send is in flight: the same list', withAlways({ '/real': { html: once(NE).replace('/apply-ok', '/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 1500 } }, {}, async (c) => {
    await noMove(c);
    await type(c.runner, '#em', 'new@x.io');
    await click(c.runner, 'button[type=submit]');
    await until(() => c.g.gate.passes().some((x) => x.body), 'the send');
    await c.runner.stop();
    expect(c.h.state).toEqual({ s: 'confirm' });
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'new@x.io', 'typed']]);
  }), T);

  it('(a) with inputs the page rebuilt meanwhile (new stamps, the same labels)', withAlways(routes(once(`<div id=s1>${NE}</div>`)), {}, async (c) => {
    await noMove(c);
    await c.runner.page?.evaluate((x) => void (document.querySelector('#s1')!.innerHTML = x), NE);
    void c.runner.handBack();
    await c.h.until('review');
    c.runner.approve();
    await submitted(c.h);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile']]);
  }), T);

  it('(e) (b) with a resume chip that has no input: the chip stays listed, once', withAlways(routes(once(NE + ghUploaded('resume', 'Resume/CV', 'site.pdf'))), { chipHosts: ['127.0.0.1'] }, async (c) => {
    await userSends(c);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'new@x.io', 'typed'], ['Resume/CV', 'site.pdf', 'resume-file']]);
  }), T);

  // The user goes on to step 2 in the same document and URL. `stays` is a field both steps show.
  for (const stays of ['', '<label for=ph>Phone</label><input id=ph name=ph type=tel>']) {
    const page = once(`${stays}<div id=s1>${NE}</div><button type=button id=go onclick="document.querySelector('#s1').innerHTML='<label for=n>Your nick*</label><input id=n name=n required>'">Go</button>`);
    it(`(c) the user moves to a step 2 at the same URL${stays && ', one field on both steps'}: page 1 stays listed, once, then step 2`, withAlways(routes(page), {}, async (c) => {
      await noMove(c);
      await click(c.runner, '#go');
      void c.runner.handBack();
      await answering(c.h, c.runner, 'review', 'Ada');
      c.runner.approve();
      await submitted(c.h);
      const phone = stays ? [['Phone', '5550100', 'profile']] : [];
      expect(rows(c.h)).toEqual([...phone, ['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile'], ...phone, ['Your nick', 'Ada', 'asked']]);
    }), T);
  }

  it('a not-ready stop lists the resume chip too', withRunner(routes(`<form id=f method=post action=/apply-ok>${NE}${ghUploaded('resume', 'Resume/CV', 'site.pdf')}<label for=n>Your nick*</label><input id=n name=n required readonly><button type=submit>Submit</button></form>`), { chipHosts: ['127.0.0.1'] }, async (c) => {
    void c.runner.run(c.f.url('/real'));
    await c.h.until('waiting');
    c.runner.answer({ fieldId: c.runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
    await until(() => (c.h.state as { turn?: string } | undefined)?.turn === 'not-ready', 'not-ready');
    c.runner.takeControl();
    await c.runner.page?.locator('#n').evaluate((e) => void Object.assign(e, { readOnly: false, value: 'Bob' }));
    await click(c.runner, 'button[type=submit]');
    await c.runner.page?.waitForURL(/\/apply-ok$/);
    await c.runner.handBack();
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile'], ['Resume/CV', 'site.pdf', 'resume-file'], ['Your nick', 'Bob', 'typed']]);
  }), T);

  it('the user sends page 2 before the agent listed it: page 1 stays listed', withRunner({ '/real': { html: form('/two') }, '/two': { html: '<form method=post action=/apply-ok><label for=n>Your nick*</label><input id=n name=n required><input type=hidden name=e value=ada@x.io><button type=submit>Submit</button></form>' }, '/apply-ok': RECEIVED }, {}, async (c) => {
    void c.runner.run(c.f.url('/real'));
    await c.h.until('waiting');
    c.runner.takeControl();
    await type(c.runner, '#n', 'Bob');
    await click(c.runner, 'button[type=submit]');
    await c.runner.page?.waitForURL(/\/apply-ok$/);
    await c.runner.handBack();
    expect(c.h.calls.at(-1)).toBe('submitted');
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile'], ['Your nick', 'Bob', 'typed']]);
  }), T);

  it('(a) with a required mark the page adds to a label: still the same page', withAlways(routes(once(NE).replace('window.k=1;', "window.k=1;document.querySelector('label[for=em]').textContent='Email *';")), {}, async (c) => {
    await noMove(c);
    void c.runner.handBack();
    await c.h.until('review');
    c.runner.approve();
    await submitted(c.h);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile']]);
  }), T);

  it('a page at another path with the same labels, after a release that did not move on: both listed', withAlways({ '/real': { html: `<form id=f method=post action=/apply-ok onsubmit="return false">${NE}<button type=submit>Submit</button></form><a id=go href=/two>Next</a>` }, '/two': { html: form('/apply-ok') }, '/apply-ok': RECEIVED }, {}, async (c) => {
    await noMove(c);
    await click(c.runner, '#go');
    await c.runner.page?.waitForURL(/\/two$/);
    void c.runner.handBack();
    await c.h.until('review');
    c.runner.approve();
    await submitted(c.h);
    expect(rows(c.h)?.map((x) => x[0])).toEqual(['Full name', 'Email', 'Full name', 'Email']);
  }), T);

  it('(d) two pages with the same path and labels, both released: both listed', withRunner({ '/real': (q) => ({ html: form(q.method === 'POST' ? '/apply-ok' : '/real') }), '/apply-ok': RECEIVED }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/real'));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(h.records.at(-1)?.fields?.map((x) => [x.page, x.label, x.value])).toEqual([[1, 'Full name', 'Ada Lovelace'], [1, 'Email', 'ada@x.io'], [2, 'Full name', 'Ada Lovelace'], [2, 'Email', 'ada@x.io']]);
  }), T);
});
