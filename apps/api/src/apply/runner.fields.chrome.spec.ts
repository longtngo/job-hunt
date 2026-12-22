// The sent-field list of a run the user took control of and that ends at confirm (backlog 36): one describe per cause.
import type { SavedAnswer, SentField } from '@jh/shared';
import type { LanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import type { ApplyRunner } from './runner';
import { savedKey } from './saved-answers';
import { ASHBY_CSS, ASHBY_LIVE } from './test/ashby-live';
import { NE, until, wait } from './test/forms';
import { answering, type FakeHost, withRunner } from './test/host';
import { ghPage, ghUploaded, rsBox } from './test/react-select';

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

describe('the user sends from another page than the list was made on (backlog 116)', () => {
  type C = Parameters<Parameters<typeof withRunner>[2]>[0];
  const rows = (h: FakeHost) => h.records.at(-1)?.fields?.map((x) => [x.label, x.value, x.source]);
  const LINK = '<a id=go href=/two>Next</a>';
  const NICK = '<label for=n>Your nick*</label><input id=n name=n required readonly>';
  // Page 2 is reached by a link; what the user types there goes through the runner's input, so its send counts as carrying.
  // Its Name and Email make it read as the form (left empty by the user, so never recorded).
  const two = (o: { action?: string; button?: string; name?: string } = {}) => ({ html: `<form id=f method=post action=${o.action ?? '/apply-ok'}><label for=nm>Name</label><input id=nm name=nm><label for=ml>Email</label><input id=ml name=ml type=email><label for=cl>Cover letter</label><textarea id=cl name=cl></textarea>${o.button ?? '<button id=s type=submit>Submit</button>'}</form>` });
  const one = (extra = '') => ({ html: `<form id=f method=post action=/two>${NE}<label for=ph>Phone</label><input id=ph type=tel>${extra}<button id=s type=submit>Submit</button></form>${LINK}` });
  const routes = (extra = '', o = {}) => ({ '/real': one(extra), '/two': two(o), '/apply-ok': RECEIVED, '/slow-ok': { ...RECEIVED, delayMs: 1500 } });
  const COVER = [['Cover letter', 'Hello from me', 'typed']];

  const review = async ({ f, h, runner }: C) => {
    void runner.run(f.url('/real'));
    await h.until('review');
  };
  const notReady = async ({ f, h, runner }: C) => {
    void runner.run(f.url('/real'));
    await h.until('waiting');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
    await until(() => (h.state as { turn?: string } | undefined)?.turn === 'not-ready', 'not-ready');
  };
  const cover = async (runner: ApplyRunner) => {
    await click(runner, '#cl');
    await runner.input({ type: 'text', text: 'Hello from me' });
  };
  const goTwo = async ({ runner }: C) => {
    runner.takeControl();
    await click(runner, '#go');
    await runner.page?.waitForURL(/\/two$/);
  };
  /** Page 2 by a link, handed back, then taken again, typed into and sent. */
  const sendTwo = async (c: C) => {
    await goTwo(c);
    const n = c.h.states.length;
    void c.runner.handBack();
    await until(() => c.h.states.length > n + 1 && c.h.state?.s === 'waiting', 'the agent waits on page 2');
    c.runner.takeControl();
    await cover(c.runner);
    await click(c.runner, '#s');
  };
  const landed = async (c: C) => {
    await c.runner.page?.waitForURL(/\/apply-ok$/);
    await c.runner.handBack();
    expect(c.h.calls.at(-1)).toBe('submitted');
  };
  const stop = async (c: C) => {
    await until(() => c.g.gate.passes().some((x) => x.body), 'the send');
    await c.runner.stop();
    expect(c.h.state).toEqual({ s: 'confirm' });
  };

  it('Q2a: page 1 ended not ready, page 2 sent, then Stop: only the cover letter, typed', withRunner(routes(NICK, { action: '/slow-ok' }), {}, async (c) => {
    await notReady(c);
    await sendTwo(c);
    await stop(c);
    expect(rows(c.h)).toEqual(COVER);
  }), T);

  it('Q2b: page 1 left at review, page 2 sent, then Stop: only the cover letter, typed', withAlways(routes('', { action: '/slow-ok' }), {}, async (c) => {
    await review(c);
    await sendTwo(c);
    await stop(c);
    expect(rows(c.h)).toEqual(COVER);
  }), T);

  it('Q2c: the same with a submitted hand-back', withAlways(routes(), {}, async (c) => {
    await review(c);
    await sendTwo(c);
    await landed(c);
    expect(rows(c.h)).toEqual(COVER);
  }), T);

  const JSON_SEND = `<button id=s type=button onclick="fetch('/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({a:document.querySelector('#cl,#em').value})}).then(()=>location.href='/apply-ok')">Submit</button>`;
  it('page 2 sends JSON: page 1 is not recorded either', withAlways(routes('', { button: JSON_SEND }), {}, async (c) => {
    await review(c);
    await sendTwo(c);
    await landed(c);
    expect(rows(c.h)).toEqual([]);
  }), T);

  it('page 1 released without moving on, then loaded again by a link and sent: only what the user typed, not the first try too', withAlways({ '/real': { html: `<form id=f method=post action=/apply-ok onsubmit="return !!document.getElementById('cl').value.startsWith('Hello')">${NE}<label for=cl>Your nick*</label><input id=cl name=cl required><button id=s type=submit>Submit</button></form><a id=go href=/real>Start again</a>` }, '/apply-ok': RECEIVED }, {}, async (c) => {
    const asked = async () => {
      const n = c.h.states.length;
      await until(() => c.h.states.length > n && (c.h.state as { turn?: string }).turn === 'question', 'the question');
    };
    void c.runner.run(c.f.url('/real'));
    await asked();
    c.runner.answer({ fieldId: c.runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
    await c.h.until('review');
    c.runner.approve();
    await until(() => (c.h.state as { turn?: string } | undefined)?.turn === 'no-move', 'no-move');
    c.runner.takeControl();
    await click(c.runner, '#go');
    await until(() => c.f.log.filter((x) => x.url === '/real').length === 2, 'the second load');
    await c.runner.page?.waitForLoadState();
    void c.runner.handBack();
    await asked();
    c.runner.takeControl();
    await cover(c.runner);
    await click(c.runner, '#s');
    await landed(c);
    expect(rows(c.h)).toEqual([['Your nick', 'Hello from me', 'typed']]);
  }), T);

  it('one control period, page 1 left by a link and page 2 sent: page 1 is not recorded', withAlways(routes(), {}, async (c) => {
    await review(c);
    await goTwo(c);
    await cover(c.runner);
    await click(c.runner, '#s');
    await landed(c);
    expect(rows(c.h)).toEqual([]);
  }), T);

  for (const json of ['{&quot;utm&quot;:&quot;x&quot;}', '[Remote] ok'])
    it(`the same when page 2 also sends ${json[0] === '{' ? 'a JSON object' : 'a text that starts like JSON'}: page 1 is not recorded`, withAlways(routes('', { button: `<input type=hidden name=meta value="${json}"><button id=s type=submit>Submit</button>` }), {}, async (c) => {
      await review(c);
      await goTwo(c);
      await cover(c.runner);
      await click(c.runner, '#s');
      await landed(c);
      expect(rows(c.h)).toEqual([]);
    }), T);

  it('one control period, page 1 posted and then page 2: page 1 is recorded as its own body sent it', withAlways(routes(), {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await c.runner.page?.locator('#em').evaluate((e) => void ((e as HTMLInputElement).value = 'new@x.io'));
    await click(c.runner, '#s');
    await c.runner.page?.waitForURL(/\/two$/);
    await cover(c.runner);
    await click(c.runner, '#s');
    await landed(c);
    expect(c.g.gate.passes().filter((x) => x.carries && x.method === 'POST')).toHaveLength(2);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'new@x.io', 'typed'], ['Phone', '5550100', 'profile']]);
  }), T);

  it('the user replaces every value: the body\'s names say it is this page\'s, each field typed', withAlways({ ...routes(), '/real': { html: form('/apply-ok') } }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    for (const [sel, text] of [['#fn', 'Bob Byron'], ['#em', 'bob@x.io']]) {
      await c.runner.page?.locator(sel).evaluate((e) => void ((e as HTMLInputElement).value = ''));
      await click(c.runner, sel);
      await c.runner.input({ type: 'text', text });
    }
    await click(c.runner, 'button');
    await landed(c);
    expect(rows(c.h)).toEqual([['Full name', 'Bob Byron', 'typed'], ['Email', 'bob@x.io', 'typed']]);
  }), T);

  it('a form body with other names but a planned value is this page\'s: recorded as prepared', withAlways({ ...routes(), '/real': { html: `<form id=f method=post action=/apply-ok onsubmit="event.preventDefault();fetch('/api',{method:'POST',body:new URLSearchParams({x1:document.getElementById('em').value})}).then(()=>location.href='/apply-ok')">${NE}<button id=s type=submit>Submit</button></form>` } }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await click(c.runner, '#s');
    await landed(c);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile']]);
  }), T);

  const PLAN = [['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile']];
  for (const [name, make, part] of [
    ['multipart', 'new FormData()', 'j'],
    ['urlencoded', 'new URLSearchParams()', 'j'],
    ['multipart, as a JSON blob', 'new FormData()', "new Blob([j],{type:'application/json'})"],
  ])
    it(`a form body with the values as JSON inside one part is recorded as prepared (${name})`, withAlways({ ...routes(), '/real': { html: `<form id=f>${NE}<button id=s type=submit>Submit</button></form><script>f.onsubmit=(e)=>{e.preventDefault();const b=${make},j=JSON.stringify({name:fn.value,email:em.value});b.append('candidate',${part});fetch('/api',{method:'POST',body:b}).then(()=>location.href='/apply-ok')}</script>` } }, {}, async (c) => {
      await review(c);
      c.runner.takeControl();
      await click(c.runner, '#s');
      await landed(c);
      expect(rows(c.h)).toEqual(PLAN);
    }), T);

  it('the same form posted twice in one period: the last body counts', withAlways({ '/real': { html: form('/again') }, '/again': (q) => (q.body.includes('last') ? RECEIVED : { html: form('/again') }) }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await click(c.runner, 'button');
    await c.runner.page?.waitForURL(/\/again$/);
    await c.runner.page?.evaluate(() => { (document.getElementById('fn') as HTMLInputElement).value = 'Ada Lovelace'; (document.getElementById('em') as HTMLInputElement).value = 'last@x.io'; });
    await click(c.runner, 'button');
    await until(() => c.f.log.filter((x) => x.method === 'POST').length === 2, 'the second post');
    await c.runner.page?.waitForFunction(() => document.body.innerText.includes('received'));
    await c.runner.handBack();
    expect(rows(c.h)).toEqual([PLAN[0], ['Email', 'last@x.io', 'typed']]);
  }), T);

  const city = (id: number, over: Partial<SavedAnswer> = {}): SavedAnswer => ({ id, key: savedKey('Your favourite city'), question: 'Your favourite city', answer: 'Paris', uses: 0, lastUsedOn: null, secret: false, ...over });
  const CITY = '<label for=c>Your favourite city</label><input id=c name=c>';
  // Its options go as their value attributes; "Yes" (the answer) is the page's default.
  const AUTH = '<label for=au>Are you authorized to work in the United States?</label><select id=au name=au><option value=1>Yes</option><option value=0>No</option></select>';
  const AUTH_ROW = ['Are you authorized to work in the United States?', 'Yes', 'profile'];

  it('a select left as the agent set it keeps its source, though the body has its value attribute', withAlways({ '/real': { html: form('/apply-ok').replace('<button', `${AUTH}<button`) }, '/apply-ok': RECEIVED }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await click(c.runner, 'button');
    await landed(c);
    expect(rows(c.h)).toEqual([...PLAN, AUTH_ROW]);
  }), T);

  for (const enc of ['', ' enctype=multipart/form-data'])
    it(`a multi-line saved answer sent as prepared keeps its source and saved answer (${enc || 'urlencoded'})`, withAlways({ '/real': { html: `<form id=f method=post action=/apply-ok${enc}>${NE}<label for=c>Your favourite city</label><textarea id=c name=c></textarea><button id=s type=submit>Submit</button></form>` }, '/apply-ok': RECEIVED }, { saved: [city(7, { answer: 'Paris\nLyon' })] }, async (c) => {
      await review(c);
      c.runner.takeControl();
      await click(c.runner, '#s');
      await landed(c);
      expect(c.h.records.at(-1)?.fields?.at(-1)).toEqual({ page: 1, label: 'Your favourite city', value: 'Paris\nLyon', source: 'saved', savedId: 7 });
    }), T);

  it('a value the page writes its own way is recorded as it went', withAlways({ '/real': { html: `<form id=f method=post action=/apply-ok>${NE}<label for=ph>Phone</label><input id=ph name=ph type=tel oninput="this.value=this.value.replace(/^(\\d{3})(\\d{4})$/,'$1-$2')"><button id=s type=submit>Submit</button></form>` }, '/apply-ok': RECEIVED }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await click(c.runner, '#s');
    await landed(c);
    expect(rows(c.h)).toEqual([...PLAN, ['Phone', '555-0100', 'typed']]);
  }), T);

  it('a field the page empties as the agent fills it, sent empty, is left out: the user did not empty it', withAlways({ '/real': { html: `<form id=f method=post action=/apply-ok>${NE}<button id=s type=submit>Submit</button></form><script>em.oninput=()=>{em.value=''}</script>` }, '/apply-ok': RECEIVED }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await click(c.runner, '#s');
    await landed(c);
    expect(rows(c.h)).toEqual([PLAN[0]]);
  }), T);

  /** Page 1 is released (its post carries), page 2 is listed at review and the user sends it. */
  const second = async (c: C) => {
    void c.runner.run(c.f.url('/real'));
    for (const n of [1, 2]) {
      await until(() => c.runner.snapshot().page === n && c.h.state?.s === 'review', `the review of page ${n}`, 20_000);
      if (n === 1) c.runner.approve();
    }
    c.runner.takeControl();
    await click(c.runner, '#s');
    await landed(c);
  };
  const by = (init: string) => `<button id=s type=button onclick="fetch('/api',{method:'POST'${init}}).then(()=>location.href='/apply-ok')">Submit</button>`;
  it('a send whose body carries nothing (kept on no pass) leaves the page as prepared', withAlways({ ...routes(), '/real': { html: form('/two') }, '/two': { html: `<form id=f>${CITY}${by('')}</form>` } }, { saved: [city(7)] }, async (c) => {
    await second(c);
    expect(rows(c.h)).toEqual([...PLAN, ['Your favourite city', 'Paris', 'saved']]);
  }), T);

  it('a page whose only listed field is a secret with no name: nothing to compare, recorded as prepared', withAlways({ ...routes(), '/real': { html: form('/two') }, '/two': { html: `<form id=f><label for=ssn>Social Security Number</label><input id=ssn>${by(',body:new URLSearchParams({x1:ssn.value})')}</form>` } }, { saved: [city(1, { key: savedKey('Social Security Number'), question: 'Social Security Number', answer: '078-05-1120', secret: true })] }, async (c) => {
    await second(c);
    expect(rows(c.h)).toEqual([...PLAN, ['Social Security Number', '(hidden)', 'saved']]);
  }), T);

  describe('the listed page loaded again by a link', () => {
    const HEAR = 'How did you hear about this job?';
    // Filling the city reveals a nick, so on the new load the run stops at that question before it lists the page.
    const page = (inner: string, script = '') => ({
      '/real': { html: `${ASHBY_CSS}<form id=f method=post action=/apply-ok>${inner}<button id=s type=submit>Submit</button></form><a id=go href=/real>Again</a><script>${script}</script>` },
      '/apply-ok': RECEIVED,
    });
    const REVEAL = "c.oninput=()=>{if(!x.innerHTML)x.innerHTML='<label for=n>Your nick*</label><input id=n name=n required>'};";
    const HOLD = 'f.addEventListener("submit",(e)=>{if(!window.ok)e.preventDefault()});';
    const JSON_BODY = "f.addEventListener('submit',(e)=>{if(e.defaultPrevented)return;e.preventDefault();fetch('/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f)))}).then(()=>location.href='/apply-ok')});";
    const turn = (h: FakeHost) => (h.state as { turn?: string } | undefined)?.turn;
    /** Answers what is asked until the run waits for `label` (left open) or is at review. */
    let refs = 0;
    const upTo = (c: C, label: string | null) =>
      until(() => {
        if (c.h.state?.s === 'review') return label === null;
        if (turn(c.h) !== 'question') return false;
        const q = c.runner.snapshot().questions[0];
        if (q && label && q.label.startsWith(label)) return true;
        if (q) c.runner.answer({ fieldId: q.fieldId, value: q.label.startsWith(HEAR) ? 'Recruiter' : q.label.startsWith('Referee') ? `Ref ${++refs}` : 'Ada' }, () => undefined);
        return false;
      }, label ?? 'review', 30_000);
    const again = async (c: C, released: boolean, label: string) => {
      void c.runner.run(c.f.url('/real'));
      await upTo(c, null);
      if (released) {
        c.runner.approve();
        await until(() => turn(c.h) === 'no-move', 'no-move');
      }
      c.runner.takeControl();
      await click(c.runner, '#go');
      await until(() => c.f.log.filter((x) => x.url === '/real').length === 2, 'the second load');
      await c.runner.page?.waitForLoadState();
      void c.runner.handBack();
      await upTo(c, label);
      c.runner.takeControl();
    };
    const send = async (c: C) => {
      await c.runner.page?.evaluate(() => void Object.assign(window, { ok: 1 }));
      await click(c.runner, '#s');
      await landed(c);
    };
    const full = `${NE}${AUTH}${ASHBY_LIVE.checkboxHear}${CITY}<div id=x></div>`;
    const ALL = [...PLAN, AUTH_ROW, [HEAR, 'Recruiter', 'asked'], ['Your favourite city', 'Paris', 'saved']];
    const typeNick = (c: C) => c.runner.page?.locator('#n').evaluate((e) => void ((e as HTMLInputElement).value = 'Bob'));

    for (const released of [true, false])
      for (const [body, inner, script] of [['form', full, ''], ['JSON', full, JSON_BODY], ['form, no names on Full name and Email', full.replace('name=fn', '').replace('name=em', ''), '']])
        it(`refilled by the agent and sent${released ? ', after a release that did not move on' : ''}: each field once with its own source (${body})`, withAlways(page(inner, REVEAL + (released ? HOLD : '') + script), { saved: [city(7)] }, async (c) => {
          await again(c, released, 'Your nick');
          await typeNick(c);
          await send(c);
          // JSON: the nick the user typed is not read, and the first load's "Ada" (never on this one) is not listed, though "Ada Lovelace" went.
          expect(rows(c.h)).toEqual([...ALL, ...(script ? [] : [['Your nick', 'Bob', 'typed']])]);
          expect(c.h.records.at(-1)?.fields?.find((x) => x.value === 'Paris')?.savedId).toBe(7);
        }), T);

    it('refilled with an answer changed meanwhile: the new value, with its own saved answer', async () => {
      const saved = [city(7)];
      await withAlways(page(full, REVEAL), { saved }, async (c) => {
        void c.h.until('review', 40_000).then(() => (saved[0] = city(8, { answer: 'Lyon' })), () => undefined);
        await again(c, false, 'Your nick');
        await typeNick(c);
        await send(c);
        expect(c.h.records.at(-1)?.fields?.filter((x) => x.label === 'Your favourite city')).toEqual([{ page: 1, label: 'Your favourite city', value: 'Lyon', source: 'saved', savedId: 8 }]);
      })();
    }, T);

    it('refilled, with a resume input and an Email the site filled in on the new load: the resume once, the Email as it went', async () => {
      const r = page(`${NE}<label for=cv>Resume/CV</label><input type=file id=cv name=cv>${CITY}<div id=x></div>`, REVEAL);
      let n = 0;
      await withAlways({ ...r, '/real': () => ({ html: r['/real'].html.replace('id=em', n++ ? 'id=em value=site@x.io' : 'id=em') }) }, { saved: [city(7)] }, async (c) => {
        await again(c, false, 'Your nick');
        await typeNick(c);
        await send(c);
        expect(rows(c.h)).toEqual([PLAN[0], ['Email', 'site@x.io', 'typed'], ['Resume', 'resume.pdf', 'resume-file'], ['Your favourite city', 'Paris', 'saved'], ['Your nick', 'Bob', 'typed']]);
      })();
    }, T);

    const put = (c: C, v: Record<string, string>) => c.runner.page?.evaluate((x) => { for (const [id, value] of Object.entries(x)) (document.getElementById(id) as HTMLInputElement).value = value; }, v);
    it('refilled, then the user types over a value and hands back: theirs, not the one written (JSON)', withAlways(page(full, REVEAL + JSON_BODY), { saved: [city(7)] }, async (c) => {
      await again(c, false, 'Your nick');
      await put(c, { c: 'Rome' });
      const n = c.h.states.length;
      void c.runner.handBack();
      await until(() => c.h.states.length > n && turn(c.h) === 'question', 'the nick asked again', 20_000);
      c.runner.takeControl();
      await typeNick(c);
      await send(c);
      expect(rows(c.h)).toEqual([...ALL.slice(0, -1), ['Your favourite city', 'Rome', 'typed']]);
    }), T);

    it('refilled, then the user unticks the option: recorded as emptied by them', withAlways(page(full, REVEAL), { saved: [city(7)] }, async (c) => {
      await again(c, false, 'Your nick');
      await typeNick(c);
      await c.runner.page?.locator('input[name=Recruiter]').evaluate((e) => (e as HTMLInputElement).click());
      await send(c);
      expect(rows(c.h)?.find((x) => x[0] === HEAR)).toEqual([HEAR, '', 'typed']);
    }), T);

    it('not refilled, the user gives the same answers again: each keeps its source, two with one label and a multi-line one too', withAlways(page(`<label for=n>Your nick*</label><input id=n name=n required>${NE}<label for=r1>Referee*</label><input id=r1 name=r1 required><label for=r2>Referee*</label><input id=r2 name=r2 required><label for=c>Your favourite city</label><textarea id=c name=c></textarea>`), { saved: [city(7, { answer: 'Paris\nLyon' })] }, async (c) => {
      refs = 0;
      await again(c, false, 'Your nick');
      await put(c, { n: 'Ada', r1: 'Ref 1', r2: 'Ref 2', c: 'Paris\nLyon' });
      await send(c);
      expect(rows(c.h)).toEqual([['Your nick', 'Ada', 'asked'], ['Referee', 'Ref 1', 'asked'], ['Referee', 'Ref 2', 'asked'], ['Your favourite city', 'Paris\nLyon', 'saved']]);
    }), T);

    it('not refilled, only the resume chip is still there: the chip and what the user typed, not the first load too', withAlways(page(`<label for=n>Your nick*</label><input id=n name=n required>${NE}${ghUploaded('resume', 'Resume/CV', 'site.pdf')}`, HOLD), { chipHosts: ['127.0.0.1'] }, async (c) => {
      await again(c, true, 'Your nick');
      await click(c.runner, '#n');
      await c.runner.input({ type: 'text', text: 'Zed' });
      await send(c);
      expect(rows(c.h)).toEqual([['Resume/CV', 'site.pdf', 'resume-file'], ['Your nick', 'Zed', 'typed']]);
    }), T);

    it('not refilled, the user ticks the same option again: it keeps its source (form body)', withAlways(page(`<label for=n>Your nick*</label><input id=n name=n required>${full}`, HOLD), { saved: [city(7)] }, async (c) => {
      await again(c, true, 'Your nick');
      await typeNick(c);
      await c.runner.page?.locator('input[name=Recruiter]').evaluate((e) => (e as HTMLInputElement).click());
      await click(c.runner, '#c');
      await c.runner.input({ type: 'text', text: 'Paris' });
      await send(c);
      expect(rows(c.h)).toEqual([AUTH_ROW, [HEAR, 'Recruiter', 'asked'], ['Your favourite city', 'Paris', 'saved'], ['Your nick', 'Bob', 'typed']]);
    }), T);

    it('not refilled, an earlier value went for another field: the field left empty is not listed (form body)', withAlways(page(`<label for=n>Your nick*</label><input id=n name=n required>${full}`, HOLD), { saved: [city(7)] }, async (c) => {
      await again(c, true, 'Your nick');
      await c.runner.page?.locator('#n').evaluate((e) => void ((e as HTMLInputElement).value = 'Recruiter'));
      await click(c.runner, '#c');
      await c.runner.input({ type: 'text', text: 'Ada Lovelace' });
      await send(c);
      expect(rows(c.h)).toEqual([AUTH_ROW, ['Your nick', 'Recruiter', 'typed'], ['Your favourite city', 'Ada Lovelace', 'typed']]);
    }), T);

    for (const [body, script] of [['form', ''], ['JSON', JSON_BODY]])
      it(`not refilled, the user types one field again: that field and the page's default keep their source, the empty ones are left out (${body})`, withAlways(page(`${NE}${AUTH}${CITY}<label for=n>Your nick*</label><input id=n name=n required>`, HOLD + script), { saved: [city(7)] }, async (c) => {
        await again(c, true, 'Your nick');
        await click(c.runner, '#c');
        await c.runner.input({ type: 'text', text: 'Paris' });
        await typeNick(c);
        await send(c);
        expect(rows(c.h)).toEqual([AUTH_ROW, ['Your favourite city', 'Paris', 'saved'], ...(script ? [] : [['Your nick', 'Bob', 'typed']])]);
        expect(c.h.records.at(-1)?.fields?.[1].savedId).toBe(7);
      }), T);
  });

  it('a JSON body from the listed page is recorded as prepared', withAlways({ ...routes(), '/real': { html: `<form id=f>${NE}${JSON_SEND}</form>` } }, {}, async (c) => {
    await review(c);
    c.runner.takeControl();
    await click(c.runner, '#s');
    await landed(c);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile']]);
  }), T);

  it('page 1 released without moving on, then page 2 by a link, sent: page 1 stays as released, then the cover letter', withAlways({ ...routes(), '/real': { html: `<form id=f method=post action=/two onsubmit="return false">${NE}<label for=ph>Phone</label><input id=ph type=tel><button id=s type=submit>Submit</button></form>${LINK}` } }, {}, async (c) => {
    await review(c);
    c.runner.approve();
    await until(() => (c.h.state as { turn?: string } | undefined)?.turn === 'no-move', 'no-move');
    await sendTwo(c);
    await landed(c);
    expect(rows(c.h)).toEqual([['Full name', 'Ada Lovelace', 'profile'], ['Email', 'ada@x.io', 'profile'], ['Phone', '5550100', 'profile'], ...COVER]);
  }), T);
});

describe('a not-ready stop lists what the agent wrote and the page still holds (backlog 117)', () => {
  const rows = (h: FakeHost) => h.records.at(-1)?.fields?.map((x) => [x.label, x.value, x.source]);
  // "Your nick" comes first and never takes its fill, so the second round stops before it reaches the fields after it.
  const page = (rest: string, script = '') => ({
    '/real': { html: `<form id=f method=post action=/apply-ok><label for=n>Your nick*</label><input id=n name=n required readonly>${NE}${rest}<button type=submit>Submit</button></form><script>${script}</script>` },
    '/apply-ok': RECEIVED,
  });
  const JSON_BODY = "f.onsubmit=(e)=>{e.preventDefault();fetch('/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f)))}).then(()=>location.href='/apply-ok')};";
  /** The run stops not ready, the user types their nick and sends; the hand-back is submitted. */
  const sent = async ({ f, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0]) => {
    void runner.run(f.url('/real'));
    await h.until('waiting');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
    await until(() => (h.state as { turn?: string } | undefined)?.turn === 'not-ready', 'not-ready');
    runner.takeControl();
    await runner.page?.locator('#n').evaluate((e) => void Object.assign(e, { readOnly: false, value: 'Bob' }));
    await click(runner, 'button[type=submit]');
    await runner.page?.waitForURL(/\/apply-ok$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
  };
  const NAME = ['Full name', 'Ada Lovelace', 'profile'];
  const EMAIL = ['Email', 'ada@x.io', 'profile'];

  // The AI answers Region from its options: "Other" (the page's default), then "California" once the list has grown.
  const region = (asked: string[]): Models => {
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
      const text = JSON.stringify(o.prompt);
      const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Region\\"/.exec(text)?.[1];
      const value = text.includes('California') ? 'California' : 'Other';
      asked.push(value);
      return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value, basis: 'guess', essay: false }] : [] }) }] };
    } }) } as unknown as Models;
  };
  for (const [body, script] of [['form', ''], ['JSON', JSON_BODY]]) {
    it(`a select answered again after its list grew, not reached before the stop: the option on the page, never the new one (${body} body)`, async () => {
      const asked: string[] = [];
      await withRunner(page('<label for=r>Region</label><select id=r name=r><option>Other</option><option>Ontario</option></select>', `r.onchange=()=>{if(r.options.length<3)r.add(new Option('California'))};${script}`), { models: region(asked) }, async (c) => {
        await sent(c);
        expect(asked).toEqual(['Other', 'California']);
        expect(rows(c.h)).toEqual([NAME, EMAIL, ['Region', 'Other', 'guess'], ...(script ? [] : [['Your nick', 'Bob', 'typed']])]);
      })();
    }, T);

    it(`a field the page cleared after its fill, not reached before the stop, is left out (${body} body)`, withRunner(page('', `em.oninput=()=>setTimeout(()=>{em.value=''},200);${script}`), {}, async (c) => {
      await sent(c);
      expect(rows(c.h)).toEqual([NAME, ...(script ? [] : [['Your nick', 'Bob', 'typed']])]);
    }), T);
  }

  // The second try at "Your nick" runs from about 1 s to 2 s after Email's fill: the read it works from still shows Email.
  it('a field the page clears during the second try, after its read, is left out', withRunner(page('', `em.oninput=()=>setTimeout(()=>{em.value=''},1600);${JSON_BODY}`), {}, async (c) => {
    await sent(c);
    expect(rows(c.h)).toEqual([NAME]);
  }), T);

  it('a saved answer changed in Settings after its fill: the value written, with its own saved answer', async () => {
    const saved = [{ id: 7, key: savedKey('Your favourite city'), question: 'Your favourite city', answer: 'Paris', uses: 0, lastUsedOn: null, secret: false }] satisfies SavedAnswer[];
    await withRunner(page('<label for=c>Your favourite city</label><input id=c name=c>', JSON_BODY), { saved }, async (c) => {
      const run = sent(c);
      await until(() => c.h.steps.some((x) => x.text.startsWith('Filled')), 'the first fill');
      saved[0] = { ...saved[0], id: 8, answer: 'Lyon' };
      await run;
      expect(c.h.records.at(-1)?.fields?.at(-1)).toEqual({ page: 1, label: 'Your favourite city', value: 'Paris', source: 'saved', savedId: 7 });
    })();
  }, T);

  it('a field the page relabels and clears during the second try is left out', withRunner(page('', `em.oninput=()=>setTimeout(()=>{document.querySelector('label[for=em]').textContent='Work email';em.value=''},1600);${JSON_BODY}`), {}, async (c) => {
    await sent(c);
    expect(rows(c.h)).toEqual([NAME]);
  }), T);

  it('a select the page puts back to its placeholder is left out', withRunner(page('<label for=au>Are you authorized to work in the United States?</label><select id=au name=au><option value="">Select...</option><option>Yes</option><option>No</option></select>', `au.onchange=()=>setTimeout(()=>{au.selectedIndex=0},300);${JSON_BODY}`), {}, async (c) => {
    await sent(c);
    expect(rows(c.h)).toEqual([NAME, EMAIL]);
  }), T);

  type Inner = { read: () => Promise<unknown>; notReadyStop: (...a: unknown[]) => Promise<void>; pageFields: { sent: SentField }[] };
  const inner = (runner: ApplyRunner) => runner as unknown as Inner;
  /** `read` stands in for the page read a not-ready stop makes. */
  const atStop = async ({ f, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0], read: () => Promise<unknown>) => {
    const r = inner(runner);
    const stop = r.notReadyStop.bind(runner);
    r.notReadyStop = (...a) => {
      r.read = read;
      return stop(...a);
    };
    void runner.run(f.url('/real'));
    await h.until('waiting');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
  };
  it('Stop while the not-ready stop reads the page: stays stopped', withRunner(page(''), {}, async (c) => {
    let answer: ((e: Error) => void) | undefined;
    await atStop(c, () => new Promise((_, reject) => (answer = reject)));
    await until(() => !!answer, 'the read');
    await c.runner.stop();
    answer?.(new Error('stopped'));
    await wait(200);
    expect(c.h.state).toEqual({ s: 'stopped', reason: 'by-you' });
  }), T);

  it('a page that does not answer the read at the stop: the user\'s turn, with what was filled', withRunner(page(''), {}, async (c) => {
    await atStop(c, () => Promise.reject(new Error('The page did not answer')));
    await until(() => (c.h.state as { turn?: string } | undefined)?.turn === 'not-ready', 'not-ready');
    expect(inner(c.runner).pageFields.map((x) => x.sent.label)).toEqual(['Full name', 'Email']);
  }), T);

  const LQ = 'Do you hold a licence?';
  const loosePick = { '/real': { html: ghPage(`<form id=f method=post action=/apply-ok><label for=n>Your nick*</label><input id=n name=n required readonly>${NE}${rsBox({ id: 'question_7', label: LQ, required: true, options: [], incremental: ['Yes, I am', 'No'], step: 1200 })}<button type=submit>Submit</button></form>`, { form: (x) => x }) } };
  for (const kept of [false, true])
    it(`a saved answer picked by overlap is a guess at a not-ready stop, no use of the saved answer${kept ? ' (answer deleted meanwhile, the question about it left as it shows)' : ''}`, async () => {
      const saved: SavedAnswer[] = [{ id: 9, key: savedKey(LQ), question: LQ, answer: 'Yes', uses: 0, lastUsedOn: null, secret: false }];
      await withRunner(loosePick, { saved }, async (c) => {
        const turn = () => (c.h.state as { turn?: string } | undefined)?.turn;
        void c.runner.run(c.f.url('/real'));
        await c.h.until('waiting');
        c.runner.answer({ fieldId: c.runner.snapshot().questions[0].fieldId, value: 'Ada' }, () => undefined);
        if (kept) {
          await until(() => c.h.steps.some((x) => x.text.startsWith('Filled')), 'the first fill', 20_000);
          saved.length = 0;
          await until(() => c.runner.snapshot().questions[0]?.label.startsWith(LQ), 'the question about it');
          c.runner.answer({ fieldId: c.runner.snapshot().questions[0].fieldId, skip: true }, () => undefined);
        }
        await until(() => turn() === 'not-ready', 'not-ready', 20_000);
        expect(inner(c.runner).pageFields.map((x) => x.sent).at(-1)).toEqual({ page: 1, label: LQ, value: 'Yes, I am', source: 'loose' });
      })();
    }, T);

  // A page that sends by script keeps the file itself, so an emptied input says nothing about it.
  it('a file input the page empties once it has the file: the resume stays listed', withRunner(page('<label for=cv>Resume</label><input type=file id=cv name=cv>', "cv.onchange=()=>setTimeout(()=>{cv.value=''},200);" + JSON_BODY), {}, async (c) => {
    await sent(c);
    expect(rows(c.h)).toEqual([NAME, EMAIL, ['Resume', 'resume.pdf', 'resume-file']]);
  }), T);
});
