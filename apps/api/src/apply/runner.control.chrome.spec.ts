// Take control, input, hand back and Stop on an apply run (design "Control", I2, I3, I14, Review Focus 1), over the
// catalogs' control fixtures on real headless Chrome behind the gate. `always` unless a test says otherwise.
import { createServer as httpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpException } from '@nestjs/common';
import type { CDPSession } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import type { ApplyRunner } from './runner';
import type { LanguageModel } from 'ai';
import { fakeModels, type Models } from '../ai/models';
import { ind, NE, OK_PAGE, wait } from '../fill/test/forms';
import { answering, type FakeHost, posts, withRunner } from './test/host';

/** The forced second read of the identified form's document throws `forced` times (a navigation between the reads). */
const fail = vi.hoisted(() => ({ forced: 0, thrown: 0, hold: null as Promise<void> | null, held: false }));
vi.mock('../fill/extract', async (orig) => {
  const m = await orig<typeof import('../fill/extract')>();
  return {
    ...m,
    readPage: async (...a: Parameters<typeof m.readPage>) => {
      if (fail.hold) {
        // Every read waits until release(), as on a busy page: the hand-back's own read too (it is bounded and Stop ends it).
        fail.held = true;
        await fail.hold;
      }
      if (a[1].formKnown && fail.forced > 0) {
        fail.forced--;
        fail.thrown++;
        throw new Error('Execution context was destroyed, most likely because of a navigation');
      }
      return m.readPage(...a);
    },
  };
});

const T = 60_000;
const withAlways: typeof withRunner = (routes, o, body) => withRunner(routes, { stop: 'always', ...o }, body);
const form = (action: string, inner = NE, button = 'Submit', extra = '') => `<form id=f method=post action=${action}${extra}>${inner}<button type=submit>${button}</button></form>`;
const PHONE = '<label for=ph>Phone</label><input id=ph name=ph type=tel>';
const SINGLE = {
  html:
    '<h1>Thank you for your interest in Acme!</h1>' +
    form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea><label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label>', 'Submit application'),
};
/** gate-slow-fill: each field's input handler holds the page 300 ms. */
const SLOW = {
  '/slow': { html: form('/done', NE + PHONE) + "<script>for (const el of document.querySelectorAll('input')) el.addEventListener('input', () => { const t = Date.now(); while (Date.now() - t < 300); })</script>" },
  '/done': { html: OK_PAGE },
};
const RECEIVED = { html: '<h1>Thank you! We have received your application.</h1>' };
const status = (f: () => unknown): number | string => {
  try {
    f();
    return 'no throw';
  } catch (e) {
    return e instanceof HttpException ? e.getStatus() : String(e);
  }
};

async function click(runner: ApplyRunner, sel: string): Promise<void> {
  const b = await runner.page?.locator(sel).boundingBox();
  if (!b) throw new Error(`${sel} has no box`);
  await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
}
/** Click, End, then one Backspace per character: the user clears the field. */
async function clear(runner: ApplyRunner, sel: string): Promise<void> {
  await click(runner, sel);
  await runner.input({ type: 'key', key: 'End' });
  const n = ((await runner.page?.locator(sel).inputValue()) ?? '').length;
  for (let i = 0; i < n; i++) await runner.input({ type: 'key', key: 'Backspace' });
}
const value = (runner: ApplyRunner, sel: string) => runner.page?.locator(sel).inputValue();
/** Until state `s` is entered after this call (the latest state may already be `s`). */
function next(h: FakeHost) {
  const from = h.states.length;
  return async (s: FakeHost['states'][number]['s'], ms = 20_000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!h.states.slice(from).some((x) => x.s === s)) {
      if (Date.now() > deadline) throw new Error(`state ${s} not entered; states: ${JSON.stringify(h.states)}`);
      await wait(25);
    }
  };
}
/** The run's next read waits until release(): the agent's step stays in flight, as on a busy page. */
async function holdRead(start: () => void): Promise<() => void> {
  let release = () => undefined as void;
  fail.held = false;
  fail.hold = new Promise<void>((r) => (release = () => ((fail.hold = null), r())));
  start();
  const deadline = Date.now() + 20_000;
  while (!fail.held) {
    if (Date.now() > deadline) throw new Error('no read');
    await wait(10);
  }
  return release;
}
const cdpOf = async (runner: ApplyRunner): Promise<CDPSession> => (runner as unknown as { cdp: { s: Promise<CDPSession> } }).cdp.s;
async function firstFill(runner: ApplyRunner, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!runner.snapshot().filled) {
    if (Date.now() > deadline) throw new Error('no fill');
    await wait(10);
  }
}

const fakeDraft = (over: Record<string, unknown> = {}) =>
  ({ requestId: 'dr1', method: 'POST', host: 'jobs.ashbyhq.com', path: '/api/non-user-graphql', resourceType: 'XHR', topLevel: false, window: 'none', carries: true, draft: true, status: 200, at: 1, respondedAt: 2, ...over }) as never;

describe('take control (I2)', () => {
  it('delayed-enable: take control at 300 ms aborts the in-flight 1 s fill; the field is unchanged at 3 s', withRunner({
    // em is read-only (enabled, so it is read) until 700 ms after the agent's first fill: the fill waits inside its 1 s.
    '/delayed': { html: form('/done', NE) + "<script>fn.addEventListener('input', () => setTimeout(() => (em.readOnly = false), 700), { once: true }); em.readOnly = true</script>" },
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/delayed'));
    await firstFill(runner);
    await wait(300);
    runner.takeControl();
    expect(runner.control).toBe('user');
    await wait(2700);
    expect(await value(runner, '#fn')).toBe('Ada Lovelace');
    expect(await value(runner, '#em')).toBe('');
    expect(h.steps.map((s) => s.text)).toContain('You took control');
    expect(posts(f)).toEqual([]);
  }), T);

  it('gate-slow-fill: 300 ms per field, take control at 450 ms: no field changes until hand-back', withRunner(SLOW, { stop: 'never' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/slow'));
    await firstFill(runner);
    await wait(450);
    runner.takeControl();
    await done; // the aborted step ends quietly
    const at = [await value(runner, '#fn'), await value(runner, '#em'), await value(runner, '#ph')];
    expect(at[2]).toBe('');
    await wait(1500);
    expect([await value(runner, '#fn'), await value(runner, '#em'), await value(runner, '#ph')]).toEqual(at);
    expect(posts(f)).toEqual([]);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('ph=5550100');
  }), T);

  it('take control and hand back at once: the aborted step ends before the agent acts again', withRunner(SLOW, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/slow'));
    await firstFill(runner);
    await wait(450);
    runner.takeControl();
    await runner.handBack();
    expect(h.steps.filter((s) => s.text.endsWith('was not ready'))).toEqual([]);
    expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(1);
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  it('take control again while a hand-back waits for the aborted step: the user keeps control', withRunner(SLOW, { stop: 'never' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/slow'));
    await firstFill(runner);
    runner.takeControl();
    const back = runner.handBack();
    runner.takeControl();
    await back;
    const n = h.states.length;
    await wait(1500);
    expect(runner.control).toBe('user');
    expect(h.states.slice(n)).toEqual([]);
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('input (I3)', () => {
  it('input refused under agent control (409), forwarded under user control, refused again after hand-back', withAlways({ '/single': SINGLE }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await h.until('waiting');
    runner.takeControl(); // from a question: the question is dropped, asked again after the hand-back
    expect(runner.snapshot().questions).toEqual([]);
    expect(h.state).toEqual({ s: 'running' }); // never waiting with nothing asked
    void runner.handBack();
    await answering(h, runner, 'review');
    const text = { type: 'text', text: 'zz' } as const;
    let inputs = 0;
    runner.onInput = () => void inputs++;
    await expect(runner.input(text)).rejects.toMatchObject({ status: 409 });
    expect(inputs).toBe(0);
    runner.takeControl();
    expect(h.records.filter((r) => 'tookControl' in r)).toEqual([{ tookControl: 1 }, { tookControl: 2 }]);
    expect(status(() => runner.approve())).toBe(409);
    await click(runner, '#c');
    await runner.input({ type: 'key', key: 'End' });
    await runner.input(text);
    expect(await value(runner, '#c')).toBe('I build things.zz');
    expect(inputs).toBe(3);
    const back = next(h);
    void runner.handBack();
    await back('review');
    await expect(runner.input(text)).rejects.toMatchObject({ status: 409 });
    expect(await value(runner, '#c')).toBe('I build things.zz');
  }), T);
});

describe('hand back', () => {
  it('user-edit (I14): the user sets fn to "Ada (typed)"; kept, review with fn marked "you answered"', withAlways({
    '/edit': { html: form('/noconf') },
    '/noconf': { html: '<p>Done.</p>' },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/edit'));
    await h.until('review');
    runner.takeControl();
    expect(runner.snapshot().review).toBeNull();
    expect(h.state).toEqual({ s: 'running' }); // never review with nothing to OK
    await clear(runner, '#fn');
    await runner.input({ type: 'text', text: 'Ada (typed)' });
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(await value(runner, '#fn')).toBe('Ada (typed)');
    const review = runner.snapshot().review;
    expect(review?.fields).toContainEqual({ page: 1, label: 'Full name', value: 'Ada (typed)', source: 'typed' });
    expect(review?.answered).toBe(1);
    expect(posts(f)).toEqual([]);
  }), T);

  it('a select the user changes under control is theirs: kept and posted as chosen, marked typed', withAlways({
    '/sel': { html: form('/done', NE + '<label for=b>Region<select id=b name=b required><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
    '/done': { html: OK_PAGE },
  }, { models: (() => { const base = fakeModels(); const model = base.applyMap() as Exclude<LanguageModel, string>; type Call = { prompt: { content: unknown }[] }; const gen = model.doGenerate as unknown as (o: Call) => Promise<object>; return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => { const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Region\\"/.exec(JSON.stringify(o.prompt))?.[1]; return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value: 'Ontario', basis: 'guess', essay: false }] : [] }) }] }; } }) } as unknown as Models; })() }, async ({ f, h, runner }) => {
    void runner.run(f.url('/sel'));
    await h.until('review');
    runner.takeControl();
    await runner.page?.selectOption('#b', 'Quebec');
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Region', value: 'Quebec', source: 'typed' });
    runner.approve();
    for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 20_000; ) await wait(50);
    expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Quebec');
  }), T);

  it('a box the user ticks under control is theirs: kept and posted with the agent\'s, marked typed', withAlways({
    '/sel': { html: form('/done', NE + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}>${o}</label>`).join('') + '</fieldset>') },
    '/done': { html: OK_PAGE },
  }, { models: (() => { const base = fakeModels(); const model = base.applyMap() as Exclude<LanguageModel, string>; type Call = { prompt: { content: unknown }[] }; const gen = model.doGenerate as unknown as (o: Call) => Promise<object>; return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => { const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Region\\"/.exec(JSON.stringify(o.prompt))?.[1]; return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value: 'Ontario', basis: 'guess', essay: false }] : [] }) }] }; } }) } as unknown as Models; })() }, async ({ f, h, runner }) => {
    void runner.run(f.url('/sel'));
    await h.until('review');
    runner.takeControl();
    await runner.page?.check('[name=b][value=Quebec]');
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Region', value: 'Ontario, Quebec', source: 'typed' });
    runner.approve();
    for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 20_000; ) await wait(50);
    expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Quebec');
  }), T);

  it('a select the user leaves alone under control stays the agent\'s: still marked guess after the hand-back', withAlways({
    '/sel': { html: form('/done', NE + '<label for=b>Region<select id=b name=b required><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
    '/done': { html: OK_PAGE },
  }, { models: (() => { const base = fakeModels(); const model = base.applyMap() as Exclude<LanguageModel, string>; type Call = { prompt: { content: unknown }[] }; const gen = model.doGenerate as unknown as (o: Call) => Promise<object>; return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => { const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Region\\"/.exec(JSON.stringify(o.prompt))?.[1]; return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value: 'Ontario', basis: 'guess', essay: false }] : [] }) }] }; } }) } as unknown as Models; })() }, async ({ f, h, runner }) => {
    void runner.run(f.url('/sel'));
    await h.until('review');
    runner.takeControl();
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Region', value: 'Ontario', source: 'guess' });
    runner.approve();
    for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 20_000; ) await wait(50);
    expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
  }), T);

  it('a drafted essay holding a bidi mark is still the agent\'s after a hand-back in which nothing changed', async () => {
    const base = fakeModels();
    const model = base.applyEssay() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    const models = { ...base, applyEssay: () => ({ ...model, doGenerate: async (o: Call) => ({ ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ text: 'Hello‮ world' }) }] }) }) } as unknown as Models;
    await withRunner({
      '/es': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'always', models }, async ({ f, h, runner }) => {
      void runner.run(f.url('/es'));
      await h.until('review');
      runner.takeControl();
      const back = next(h);
      void runner.handBack();
      await back('review');
      expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Cover letter', value: expect.any(String), source: 'drafted' });
    })();
  }, T);

  it('typing: the user retypes fn, the page posts it in the control window; submitted at hand-back', withAlways({
    '/typing': { html: form('/record-typed') + "<script>let t; fn.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => f.submit(), 400) })</script>" },
    '/record-typed': RECEIVED,
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/typing'));
    await h.until('review');
    expect(posts(f)).toEqual([]); // the agent's fill posted too: blocked
    runner.takeControl();
    await clear(runner, '#em'); // the post then carries only what the user typed
    await clear(runner, '#fn');
    await runner.input({ type: 'text', text: 'Ada B' });
    await wait(900);
    expect(posts(f)).toEqual(['POST /record-typed']);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(h.submitted?.confirmation).toBe('Thank you! We have received your application.');
    expect(f.log.find((l) => l.method === 'POST')?.body).toBe('fn=Ada+B&em=');
  }), T);

  it('captcha: the check passes while the user has control; hand-back continues to review', withAlways({
    '/captcha': {
      html:
        "<div id=cs>captcha</div><button type=button id=cb onclick=\"setTimeout(() => fetch('/captcha-verify', { method: 'POST' }).then(() => (cs.textContent = 'captcha: ok'), () => (cs.textContent = 'FAILED')), 1500)\">I am human</button>" +
        form('/done'),
    },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/captcha'));
    await h.until('review');
    runner.takeControl();
    await click(runner, '#cb');
    await wait(1800);
    expect(await runner.page?.locator('#cs').textContent()).toBe('captcha: ok');
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(h.calls).not.toContain('submitted');
    expect(h.states.map((s) => s.s)).not.toContain('confirm');
    expect(posts(f)).toEqual(['POST /captcha-verify']);
  }), T);

  it('timer: the page\'s POST passes only while the user has control; blocked after hand-back', withAlways({
    '/timer': { html: form('/noconf') + "<script>setInterval(() => fetch('/record-timer', { method: 'POST', body: fn.value }).catch(() => undefined), 250)</script>" },
    '/noconf': { html: '<p>Done.</p>' },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/timer'));
    await h.until('review');
    runner.takeControl();
    await wait(600);
    expect(posts(f)).toEqual([]); // control alone opens no window
    await click(runner, '#fn');
    for (const k of 'xyz') {
      await runner.input({ type: 'text', text: k });
      await wait(300);
    }
    const during = posts(f).length;
    expect(during).toBeGreaterThan(0);
    await runner.handBack();
    // A carrying non-GET passed during control on the application form: confirm (the page closes, nothing more leaves).
    expect(h.state).toEqual({ s: 'confirm' });
    await wait(1000);
    expect(posts(f).length).toBe(during);
  }), T);

  it('user-submits: the user clicks "Submit application"; hand-back outcome submitted', withAlways({ '/single': SINGLE, '/done': { html: OK_PAGE } }, {}, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/single'));
    await answering(h, runner, 'review');
    runner.takeControl();
    await click(runner, 'button');
    await runner.page?.waitForURL(/\/done$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /done']);
    const rec = h.records.at(-1);
    expect(rec?.sent?.map((x) => `${x.method} ${new URL(`http://${x.path}`).pathname}`).filter((x) => x !== 'GET /favicon.ico')).toEqual(['POST /done']); // Chrome's own favicon GET may land in the window
    expect(rec?.fields?.map((x) => x.label)).toEqual(['Full name', 'Email', 'Cover letter']); // Country went as its untouched default
    expect(g.gate.passes().filter((x) => x.body)).toEqual([]); // the kept body is dropped once the record is built
    expect(status(() => runner.takeControl())).toBe(409);
  }), T);

  describe('the saved answer a sent field came from (savedId)', () => {
    const NOTICE = { html: form('/done', NE + '<label for=nk>Notice period</label><input id=nk name=nk>', 'Submit application') };
    const saved = [{ id: 5, key: 'notice period', question: 'Notice period', answer: '2 weeks', uses: 0, lastUsedOn: null, secret: false }];
    for (const edit of [false, true])
    it(`${edit ? 'a value the user changed under control is typed and no use of the saved answer' : 'an untouched saved fill keeps its saved id in the record'}`, withAlways({ '/p': NOTICE, '/done': { html: OK_PAGE } }, { saved }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answering(h, runner, 'review');
      runner.takeControl();
      if (edit) {
        await clear(runner, '#nk');
        await runner.input({ type: 'text', text: '1 week' });
      }
      await click(runner, 'button');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      const nk = h.records.at(-1)?.fields?.find((x) => x.label === 'Notice period');
      if (edit) {
        expect(nk).toEqual({ page: 1, label: 'Notice period', value: '1 week', source: 'typed' });
        expect(nk).not.toHaveProperty('savedId');
      } else expect(nk).toMatchObject({ value: '2 weeks', source: 'saved', savedId: 5 });
    }), T);
  });

  for (const enc of ['urlencoded', 'multipart'] as const)
  it(`user edits fn under control, then submits (${enc}): the record holds what went`, withAlways({
    '/single': enc === 'urlencoded' ? SINGLE : { html: SINGLE.html.replace('<form id=f method=post', '<form id=f method=post enctype=multipart/form-data') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await answering(h, runner, 'review');
    runner.takeControl();
    await clear(runner, '#fn');
    await runner.input({ type: 'text', text: 'Ada (typed)' });
    await click(runner, 'button');
    await runner.page?.waitForURL(/\/done$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain(enc === 'urlencoded' ? 'fn=Ada+%28typed%29' : 'Ada (typed)');
    const fields = h.records.at(-1)?.fields ?? [];
    expect(fields.find((x) => x.label === 'Full name')).toEqual({ page: 1, label: 'Full name', value: 'Ada (typed)', source: 'typed' });
    expect(fields.find((x) => x.label === 'Email')?.source).not.toBe('typed'); // went as the agent filled it
    expect(fields.find((x) => x.label === 'Cover letter')).toMatchObject({ value: 'I build things.', source: 'essay-edited' }); // as answered
    expect(fields.find((x) => x.label === 'Country')).toBeUndefined(); // an untouched default is not recorded
    expect(fields.map((x) => x.label)).toEqual(['Full name', 'Email', 'Cover letter']); // each field once
  }), T);

  describe('what a user-submitted hand-back records: only what the user filled, never a secret', () => {
    const SECRETS = ['t0k3n', 'CAPTCHA-TOK', 'hunter2-SECRET', '493817', 'R-777', 'P-111', 'X-222', 'A-333', 'cv.txt'];
    const leaked = (h: FakeHost) => SECRETS.filter((x) => JSON.stringify(h.records).includes(x));

    it('hidden csrf and captcha token, a password and a one-time code added under control: none recorded', withAlways({
      '/single': { html: SINGLE.html.replace('<button', '<input type=hidden name=csrf value=t0k3n><textarea name=g-recaptcha-response style=display:none>CAPTCHA-TOK</textarea><button') },
      '/done': { html: OK_PAGE },
    }, {}, async ({ f, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      runner.takeControl();
      await runner.page?.evaluate(() => {
        const i = document.createElement('input');
        i.type = 'password';
        i.name = 'pw';
        i.value = 'hunter2-SECRET';
        document.forms[0].prepend(i);
        const o = document.createElement('input');
        o.name = 'otp';
        o.autocomplete = 'one-time-code';
        o.value = '493817';
        document.forms[0].prepend(o);
      });
      await click(runner, 'button');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body).toContain('hunter2-SECRET'); // it did go
      expect(leaked(h)).toEqual([]);
    }), T);

    it('a sign-in POST under control, then the final submit: no password; the values come from the final submit', withAlways({
      '/single': {
        html:
          SINGLE.html +
          "<button type=button id=lg onclick=\"fetch('/login', { method: 'POST', body: new URLSearchParams({ em: 'ada@x.io', pw: 'hunter2-SECRET', fn: 'Login Name', c: 'From login' }) })\">Sign in</button>",
      },
      '/login': { html: '<p>ok</p>' },
      '/done': { html: OK_PAGE },
    }, {}, async ({ f, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      runner.takeControl();
      await click(runner, '#lg');
      const deadline = Date.now() + 5000;
      while (!posts(f).includes('POST /login') && Date.now() < deadline) await wait(25);
      await clear(runner, '#fn');
      await runner.input({ type: 'text', text: 'Ada (typed)' });
      await click(runner, '#f button');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      expect(h.calls.at(-1)).toBe('submitted');
      expect(posts(f)).toEqual(['POST /login', 'POST /done']);
      expect(leaked(h)).toEqual([]);
      const fields = h.records.at(-1)?.fields ?? [];
      expect(fields.find((x) => x.label === 'Full name')?.value).toBe('Ada (typed)');
      expect(fields.find((x) => x.label === 'Cover letter')?.value).toBe('I build things.');
      expect(JSON.stringify(fields)).not.toContain('Login Name');
    }), T);

    it('a skipped field the user filled is recorded as typed (a referral code too); a secret field is not; a changed select is, its default is not', withAlways({
      '/single': {
        html: form('/done', NE + '<label for=nk>Nickname</label><input id=nk name=nk><label for=rc>Referral code</label><input id=rc name=rc><label for=x1>Extra</label><input id=x1 name=user_pin><label for=xsrf1>Badge</label><input id=xsrf1 name=b1><label for=ac>Access</label><input id=ac name=ac autocomplete=new-password><label for=s1>Social Security Number</label><input id=s1 name=social2><label for=pf>Portfolio</label><input id=pf name=pf type=file><label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label><label for=d2>Region <select id=d2 name=d2><option>East</option><option>West</option></select></label>'),
      },
      '/done': { html: OK_PAGE },
    }, {}, async ({ f, h, runner }) => {
      void runner.run(f.url('/single'));
      await h.until('review'); // the optional fields with no rule are skipped, not asked
      expect(runner.snapshot().review?.fields.map((x) => x.label)).toEqual(['Full name', 'Email']);
      runner.takeControl();
      await click(runner, '#nk');
      await runner.input({ type: 'text', text: 'Ace' });
      await click(runner, '#rc');
      await runner.input({ type: 'text', text: 'R-777' });
      // One secret-looking field per attribute: label (above), name, id, autocomplete; and a file field (never recorded).
      for (const [sel, text] of [['#x1', 'P-111'], ['#xsrf1', 'X-222'], ['#ac', 'A-333'], ['#s1', '078-05-1120']] as const) {
        await click(runner, sel);
        await runner.input({ type: 'text', text });
      }
      await runner.page?.setInputFiles('#pf', { name: 'cv.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
      await runner.page?.evaluate(() => ((document.getElementById('d') as HTMLSelectElement).value = 'Canada'));
      await click(runner, '#f button');
      await runner.page?.waitForURL(/\/done$/);
      await runner.handBack();
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body).toContain('rc=R-777&user_pin=P-111&b1=X-222&ac=A-333&social2=078-05-1120&pf=cv.txt');
      const fields = h.records.at(-1)?.fields ?? [];
      expect(fields.find((x) => x.label === 'Nickname')).toEqual({ page: 1, label: 'Nickname', value: 'Ace', source: 'typed' });
      expect(fields.find((x) => x.label === 'Country')).toEqual({ page: 1, label: 'Country', value: 'Canada', source: 'typed' });
      expect(fields.find((x) => x.label === 'Region')).toBeUndefined();
      expect(fields.find((x) => x.label === 'Referral code')).toEqual({ page: 1, label: 'Referral code', value: 'R-777', source: 'typed' }); // not secret (review round 2)
      expect(JSON.stringify(h.records)).not.toContain('078-05-1120');
      expect(leaked(h).filter((x) => x !== 'R-777')).toEqual([]);
    }), T);

    it('Stop after a carrying user send: confirm (it may have sent, final review S1), the kept body is dropped', withAlways({ '/real': { html: form('/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 1500 } }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/real'));
      await h.until('review');
      runner.takeControl();
      await click(runner, 'button');
      const deadline = Date.now() + 5000;
      while (!g.gate.passes().some((x) => x.body) && Date.now() < deadline) await wait(25);
      expect(g.gate.passes().some((x) => x.body)).toBe(true);
      await runner.stop();
      expect(h.state).toEqual({ s: 'confirm' });
      expect(g.gate.passes().filter((x) => x.body)).toEqual([]);
    }), T);

    it('close after a carrying user send: the kept body is dropped', withAlways({ '/real': { html: form('/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 1500 } }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/real'));
      await h.until('review');
      runner.takeControl();
      await click(runner, 'button');
      const deadline = Date.now() + 5000;
      while (!g.gate.passes().some((x) => x.body) && Date.now() < deadline) await wait(25);
      expect(g.gate.passes().some((x) => x.body)).toBe(true);
      await runner.close('closed-by-you');
      expect(g.gate.passes().filter((x) => x.body)).toEqual([]);
    }), T);
  });

  it('ms-session by the user: a carrying release earlier, the user submits the session-only page; submitted', withAlways({
    '/ms/1': { html: form('/ms/2', ind(1, 2) + NE, 'Next') },
    '/ms/2': { html: '<p>Review your application</p><form method=post action=/done><input type=hidden name=csrf value=t0k3n><button>Submit application</button></form>' },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/ms/1'));
    await h.until('review');
    const page2 = next(h);
    runner.approve();
    await page2('review');
    runner.takeControl();
    await click(runner, 'button');
    await runner.page?.waitForURL(/\/done$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.filter((l) => l.method === 'POST').map((l) => l.body)).toEqual(['fn=Ada+Lovelace&em=ada%40x.io', 'csrf=t0k3n']);
  }), T);

  it('a carrying pass in the gate that the run flag has not seen (a draft) still makes a token-only user submit submitted (S1)', withAlways({
    '/ms/1': { html: form('/ms/2', ind(1, 2) + NE, 'Next') },
    '/ms/2': { html: '<p>Review your application</p><form method=post action=/done><input type=hidden name=csrf value=t0k3n><button>Submit application</button></form>' },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/ms/1'));
    await h.until('review');
    const page2 = next(h);
    runner.approve();
    await page2('review');
    runner.takeControl();
    for (const x of g.gate.passes()) x.carries = false; // only the gate's own record (the draft) carries
    g.gate.passes().push(fakeDraft());
    runner.runCarrying = false; // the flag is only updated after a release: a draft is a carrying pass it never saw
    await click(runner, 'button');
    await runner.page?.waitForURL(/\/done$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  describe('drafts around a release and an unsent end (S2, S4)', () => {
    const SLOW_OK = { '/real': { html: form('/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 3000 } };

    it('S2: the pending drafts are awaited before the release is committed', withRunner(SLOW_OK, { stop: 'never' }, async ({ f, g, h, runner }) => {
      let atWait: string[] | null = null;
      g.gate.waitDrafts = async () => void (atWait ??= [...h.calls]);
      await runner.run(f.url('/real'));
      expect(h.calls).toContain('submitted');
      expect(atWait).not.toBeNull();
      expect(atWait).not.toContain('commitSubmitting');
      expect(h.calls).toContain('commitSubmitting');
    }), T);

    it('T2: the job is checked after the draft wait, right before the click (moved during the wait: job-moved, nothing committed)', withRunner(SLOW_OK, { stop: 'never' }, async ({ f, g, h, runner }) => {
      g.gate.waitDrafts = async () => void (h.ingested = false);
      await runner.run(f.url('/real'));
      expect(h.closed).toBe('job-moved');
      expect(h.calls).not.toContain('commitSubmitting');
      expect(posts(f)).toEqual([]);
    }), T);
    it('S2: Stop while the drafts are awaited is a plain stop (nothing was committed or sent)', withRunner(SLOW_OK, { stop: 'never' }, async ({ f, g, h, runner }) => {
      let entered = false;
      g.gate.waitDrafts = () => ((entered = true), new Promise<void>(() => undefined));
      const done = runner.run(f.url('/real'));
      const deadline = Date.now() + 20_000;
      while (!entered && Date.now() < deadline) await wait(25);
      expect(entered).toBe(true);
      await runner.stop();
      expect(await Promise.race([done.then(() => 'ended'), wait(3000).then(() => 'hung')])).toBe('ended'); // the wait is abortable
      expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
      expect(h.calls).not.toContain('commitSubmitting');
      expect(posts(f)).toEqual([]);
    }), T);

    it('S2: a slow draft wait does not eat the outcome poll (the 4 s poll starts at the click)', withRunner(SLOW_OK, { stop: 'never' }, async ({ f, g, h, runner }) => {
      g.gate.waitDrafts = async () => void (await wait(1500)); // 1.5 s wait + a 3 s answer: past a poll that began before the wait, inside one that began after
      await runner.run(f.url('/real'));
      expect(h.calls).toContain('submitted');
    }), T);

    for (const how of ['stop', 'close'] as const)
      it(`S4: ${how} at review records the drafts that reached Ashby, marked draft; with none, nothing is recorded`, withAlways({ '/single': SINGLE }, {}, async ({ f, g, h, runner }) => {
        void runner.run(f.url('/single'));
        await answering(h, runner, 'review');
        const sent = () => h.records.filter((r) => r.sent !== undefined);
        expect(sent()).toEqual([]);
        g.gate.passes().push(fakeDraft());
        if (how === 'stop') await runner.stop();
        else await runner.close('closed-by-you');
        expect(sent().at(-1)?.sent).toEqual([{ method: 'POST', path: 'jobs.ashbyhq.com/api/non-user-graphql', status: 200, draft: true }]);
      }), T);

    it('Stop then close at review writes the drafts record once', withAlways({ '/single': SINGLE }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      g.gate.passes().push(fakeDraft());
      await runner.stop();
      await runner.close('closed-by-you');
      expect(h.records.filter((r) => r.sent !== undefined)).toHaveLength(1);
    }), T);

    it('control: a draft that lands between Stop and close changes the record, so close writes it again', withAlways({ '/single': SINGLE }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      g.gate.passes().push(fakeDraft());
      await runner.stop();
      g.gate.passes().push(fakeDraft({ requestId: 'dr2' }));
      await runner.close('closed-by-you');
      expect(h.records.filter((r) => r.sent !== undefined).map((r) => r.sent?.length)).toEqual([1, 2]);
    }), T);

    it('S4: stop at review with only a location lookup recorded writes no sent record', withAlways({ '/single': SINGLE }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      g.gate.passes().push(fakeDraft({ lookup: true }));
      await runner.stop();
      expect(h.records.filter((r) => r.sent !== undefined)).toEqual([]);
    }), T);

    it('S4: stop at review with a lookup and an autosave records the autosave only', withAlways({ '/single': SINGLE }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      g.gate.passes().push(fakeDraft({ requestId: 'l1', path: '/lookup', lookup: true }), fakeDraft());
      await runner.stop();
      expect(h.records.filter((r) => r.sent !== undefined).at(-1)?.sent).toEqual([{ method: 'POST', path: 'jobs.ashbyhq.com/api/non-user-graphql', status: 200, draft: true }]);
    }), T);

    it('a blocked Ashby autosave shows one bad step per op in the run', withAlways({ '/single': SINGLE }, {}, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/single'));
      await answering(h, runner, 'review');
      for (const op of ['ApiSetFormValue', 'ApiSetFormValue', 'ApiSetFormValueToFile']) g.gate.onDraftBlocked?.(op);
      expect(h.steps.filter((s) => s.text.startsWith('Ashby did not save'))).toEqual([
        expect.objectContaining({ kind: 'bad', text: 'Ashby did not save an answer as you typed (blocked: ApiSetFormValue)' }),
        expect.objectContaining({ kind: 'bad', text: 'Ashby did not save an answer as you typed (blocked: ApiSetFormValueToFile)' }),
      ]);
    }), T);

    it('T3b: a draft passed in the release window gets no "Sent" step', withRunner(SLOW_OK, { stop: 'never' }, async ({ f, g, h, runner }) => {
      g.gate.waitDrafts = async () => void g.gate.passes().push(fakeDraft({ window: 'release', at: Date.now() + 60_000 }));
      await runner.run(f.url('/real'));
      expect(h.calls).toContain('submitted');
      expect(g.gate.passes().some((x) => x.draft && x.window === 'release')).toBe(true);
      expect(h.steps.map((x) => x.text).filter((x) => x.startsWith('Sent ') && x.includes('jobs.ashbyhq.com'))).toEqual([]);
    }), T);

    it('S4: close after the run ended (submitted) does not write the record again', withRunner(SLOW_OK, { stop: 'never' }, async ({ f, g, h, runner }) => {
      await runner.run(f.url('/real'));
      expect(h.calls).toContain('submitted');
      g.gate.passes().push(fakeDraft());
      const before = h.records.length;
      await runner.close('closed-by-you');
      expect(h.records.slice(before).filter((r) => r.sent !== undefined)).toEqual([]);
    }), T);

    for (const how of ['stop', 'close'] as const)
      it(`S4 control: ${how} at review with no draft records no send list`, withAlways({ '/single': SINGLE }, {}, async ({ f, h, runner }) => {
        void runner.run(f.url('/single'));
        await answering(h, runner, 'review');
        if (how === 'stop') await runner.stop();
        else await runner.close('closed-by-you');
        expect(h.records.filter((r) => r.sent !== undefined)).toEqual([]);
      }), T);
  });

  it('valid: a hand-back resets the release count; the agent releases twice more', withRunner({
    '/valid': (q) => ({ html: `${q.method === 'POST' ? '<p>Phone is invalid</p>' : ''}${form('/valid')}` }),
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/valid'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'no-move' });
    runner.takeControl();
    await runner.handBack();
    expect(h.state).toEqual({ s: 'waiting', turn: 'no-move' });
    expect(posts(f)).toEqual(['POST /valid', 'POST /valid', 'POST /valid', 'POST /valid']);
  }), T);

  it('popup under control: the user opens a target=_blank page; input goes to that page', withAlways({
    '/pop': { html: '<h1>Engineer at Acme</h1><a id=o href=/single target=_blank>Open the form</a>' },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/pop'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    const first = runner.page;
    runner.takeControl();
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' }); // a stopped run stays stopped under control
    await click(runner, '#o');
    const old = await cdpOf(runner);
    const deadline = Date.now() + 10_000;
    while (runner.page === first && Date.now() < deadline) await wait(25);
    await runner.page?.waitForLoadState();
    await click(runner, '#fn');
    await runner.input({ type: 'text', text: 'Q' });
    expect(await value(runner, '#fn')).toBe('Q');
    expect(first?.isClosed()).toBe(false);
    await expect(old.send('Runtime.evaluate', { expression: '1' })).rejects.toThrow(); // the first page's session was detached
  }), T);

  it('user-submit-control: the user presses Enter in the form; hand-back outcome submitted', withAlways({ '/real': { html: form('/apply-ok') }, '/apply-ok': RECEIVED }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.takeControl();
    await click(runner, '#em');
    await runner.input({ type: 'key', key: 'Enter' });
    await runner.page?.waitForURL(/\/apply-ok$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toBe('fn=Ada+Lovelace&em=ada%40x.io');
  }), T);

  it('handback-leak: the agent\'s refill right after hand-back is blocked (the window closed at hand-back)', withAlways({
    '/leak': { html: form('/noconf') + "<script>em.oninput = () => fetch('/record-agentfill', { method: 'POST', body: em.value }).catch(() => undefined)</script>" },
    '/noconf': { html: '<p>Done.</p>' },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/leak'));
    await h.until('review');
    runner.takeControl();
    await clear(runner, '#em');
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(await value(runner, '#em')).toBe('ada@x.io'); // the agent filled it again
    await wait(300);
    const bodies = f.log.filter((l) => l.method === 'POST').map((l) => l.body);
    expect(bodies.length).toBeGreaterThan(0); // the user's own edits passed
    expect(bodies).not.toContain('ada@x.io');
  }), T);

  it('wall-signin: the user signs in and hands back; Apply, single, review; never submitted or confirm', withAlways({
    '/wall-post': { html: '<a href=/wall-login>Apply</a>' },
    '/wall-login': { html: '<form method=post action=/wall-signed><label for=e>Email</label><input id=e name=e type=email><label for=p>Password</label><input id=p name=p type=password><button>Sign in</button></form>' },
    '/wall-signed': { html: '<p>Thank you for signing in.</p><a href=/single>Apply</a>', headers: { 'set-cookie': 'sid=s1; Path=/' } },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/wall-post'));
    await h.until('waiting');
    expect(h.state?.turn).toBe('sign-in');
    runner.takeControl();
    await click(runner, '#e');
    await runner.input({ type: 'text', text: 'ada@x.io' });
    await click(runner, '#p');
    await runner.input({ type: 'text', text: 'pw-123' });
    await click(runner, 'button');
    await runner.page?.waitForURL(/\/wall-signed$/);
    void runner.handBack();
    await answering(h, runner, 'review');
    expect(runner.page?.url()).toBe(f.url('/single'));
    expect(h.calls).not.toContain('submitted');
    expect(h.states.map((s) => s.s)).not.toContain('confirm');
    expect(posts(f)).toEqual(['POST /wall-signed']);
    expect(runner.walls).toHaveLength(1);
    expect(runner.walls[0].start.map((c) => c.name)).not.toContain('sid');
    expect(runner.walls[0].end.map((c) => c.name)).toContain('sid');
    // A second control period with no send: the sign-in POST was the first period's, decided there; review again.
    runner.takeControl();
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(h.states.map((s) => s.s)).not.toContain('confirm');
  }), T);
});

describe('stop and Try again', () => {
  for (const act of ['stop', 'takeControl'] as const)
    it(`${act} during release poll -> confirm (xhr-slow), never stopped`, withRunner({
      '/xhr-slow': {
        html:
          form('/x') +
          "<script>f.onsubmit = (e) => { e.preventDefault(); setTimeout(() => fetch('/xhr-post', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(f))) }).then(() => (f.outerHTML = '<p>Thanks for applying! We have received your application.</p>'), () => f.insertAdjacentHTML('afterend', '<p>Network error</p>')), 900) }</script>",
      },
    }, { stop: 'never' }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/xhr-slow'));
      const deadline = Date.now() + 20_000;
      while (!h.steps.some((s) => s.text === 'Clicked Submit') && Date.now() < deadline) await wait(10);
      await wait(200);
      void runner[act]();
      await done;
      expect(h.state).toEqual({ s: 'confirm' });
      expect(h.states.map((s) => s.s)).not.toContain('stopped');
      expect(runner.control).toBe('agent');
      await wait(100);
      expect(runner.page?.isClosed()).toBe(true);
      runner.stop();
      expect(h.state).toEqual({ s: 'confirm' });
    }), T);

  /** A user send whose answer takes 2 s: the hand-back waits for it. */
  const SLOW_OK = { '/real': { html: form('/slow-ok') }, '/slow-ok': { ...RECEIVED, delayMs: 2000 } };
  const sendSlow = async (h: FakeHost, runner: ApplyRunner) => {
    await h.until('review');
    runner.takeControl();
    await click(runner, 'button');
    await wait(300);
    void runner.handBack().catch(() => undefined);
    await wait(300);
  };

  it('stop during the hand-back check of a pending user send -> confirm, written once the page is closed', withAlways(SLOW_OK, {}, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/real'));
    await sendSlow(h, runner);
    const setState = h.host.setState;
    let closedAt: boolean | undefined;
    h.host.setState = (s, x) => {
      if (s === 'confirm') closedAt = runner.page?.isClosed();
      setState(s, x);
    };
    void runner.stop();
    await runner.stop(); // a second Stop waits for the pending confirm write too
    expect(h.state).toEqual({ s: 'confirm' });
    expect(closedAt).toBe(true);
    expect(g.gate.passes().filter((x) => x.body)).toEqual([]); // confirm is an end: the kept body is dropped
    expect(h.states.map((s) => s.s)).not.toContain('stopped');
  }), T);

  it('T3a: a draft in the user window of a hand-back period is no send: Stop during the check is stopped, not confirm', withAlways({ '/real': { html: form('/slow-ok') }, '/slow-ok': RECEIVED }, {}, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/real'));
    await h.until('review');
    runner.takeControl();
    g.gate.passes().push(fakeDraft({ window: 'user' }));
    g.gate.waitPending = () => new Promise<void>(() => undefined); // the hand-back check stays open
    void runner.handBack().catch(() => undefined);
    await wait(300);
    await runner.stop();
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(h.states.map((x) => x.s)).not.toContain('confirm');
  }), T);

  it('take control during that check, hand back again: the first period\'s send still counts (submitted)', withAlways(SLOW_OK, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/real'));
    await sendSlow(h, runner);
    runner.takeControl();
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  it('stop in beforeRelease (after the submitting write) -> confirm with no click', async () => {
    let r: ApplyRunner | undefined;
    await withRunner({ '/b': { html: form('/done') }, '/done': { html: OK_PAGE } }, { stop: 'never', beforeRelease: () => r?.stop() }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/b'));
      expect(h.state).toEqual({ s: 'confirm' });
      expect(h.calls).toContain('commitSubmitting');
      expect(h.steps.map((s) => s.text)).not.toContain('Clicked Submit');
      await wait(500);
      expect(posts(f)).toEqual([]);
    })();
  }, T);

  it('stop under user control: stopped by-you, the page open, control stays; hand-back resumes to review', withAlways({ '/edit': { html: form('/noconf') }, '/noconf': { html: '<p>Done.</p>' } }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/edit'));
    await h.until('review');
    runner.takeControl();
    runner.stop();
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(runner.control).toBe('user');
    expect(runner.page?.isClosed()).toBe(false);
    await click(runner, '#fn'); // input still forwarded while stopped
    const back = next(h);
    void runner.handBack();
    await back('review');
    expect(runner.control).toBe('agent');
  }), T);

  it('Try again: handBack resumes a stopped no-apply run with no control period', withAlways({
    '/noapply': { html: '<h1>Engineer at Acme</h1><a href=/about>About us</a>' },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/noapply'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    await expect(runner.input({ type: 'key', key: 'Tab' })).rejects.toMatchObject({ status: 409 });
    await runner.page?.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<a href=/single>Apply</a>'));
    void runner.handBack();
    await answering(h, runner, 'review');
    expect(runner.page?.url()).toBe(f.url('/single'));
  }), T);

  it('Try again on an unreachable post loads it again', withAlways({}, {}, async ({ h, runner }) => {
    // The server holds its port-0 port throughout: it drops every connection (Chrome's error page) until `up`.
    let up = false;
    const srv = httpServer((_q, res) => (up ? res.writeHead(200, { 'content-type': 'text/html' }).end(SINGLE.html) : res.socket?.destroy()));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as AddressInfo).port;
    try {
      await runner.run(`http://127.0.0.1:${port}/single`);
      expect(h.state).toEqual({ s: 'stopped', reason: 'unreachable' });
      up = true;
      void runner.handBack();
      await answering(h, runner, 'review');
      expect(runner.page?.url()).toBe(`http://127.0.0.1:${port}/single`);
      expect(h.steps.filter((s) => s.text.startsWith('Opened '))).toHaveLength(1); // the hand-back's own load
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  }), T);

  it('stop while the hand-back reads a busy page: stopped, not running again', withAlways({
    '/busy': { html: form('/noconf') + "<button type=button id=busy onclick=\"setTimeout(() => { const t = Date.now(); while (Date.now() - t < 1500); }, 100)\">Busy</button>" },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/busy'));
    await h.until('review');
    runner.takeControl();
    await click(runner, '#busy');
    await wait(150); // the page is busy now: the hand-back's read waits for it
    const back = runner.handBack();
    await wait(400);
    runner.stop();
    await back;
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    await wait(1500);
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
  }), T);

  describe('Stop or close while a hand-back waits for the busy step it aborted (I2, I12)', () => {
    const EDIT = { '/edit': { html: form('/noconf') }, '/noconf': { html: '<p>Done.</p>' } };
    it('stop: no state after Stop, no field filled at 3 s', withAlways(EDIT, {}, async ({ f, h, runner }) => {
      const release = await holdRead(() => void runner.run(f.url('/edit')));
      runner.takeControl();
      const back = runner.handBack();
      await wait(50);
      await runner.stop();
      const n = h.states.length;
      release();
      await wait(3000);
      expect(h.states.slice(n)).toEqual([]);
      expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
      expect(await value(runner, '#fn')).toBe('');
      await back;
    }), T);

    it('close: the hand-back resolves, no state after', withAlways(EDIT, {}, async ({ f, h, runner }) => {
      const release = await holdRead(() => void runner.run(f.url('/edit')));
      runner.takeControl();
      const back = runner.handBack();
      await wait(50);
      await runner.close('closed-by-you');
      const n = h.states.length;
      release();
      await expect(back).resolves.toBeUndefined();
      await wait(1000);
      expect(h.states.slice(n)).toEqual([]);
    }), T);

    it('stop after a user send: confirm; the hand-back resolves, no state after', withAlways({ '/real': { html: form('/apply-ok') }, '/apply-ok': RECEIVED }, {}, async ({ f, h, runner }) => {
      const release = await holdRead(() => void runner.run(f.url('/real')));
      runner.takeControl();
      await click(runner, 'button');
      await runner.page?.waitForURL(/\/apply-ok$/);
      const back = runner.handBack();
      await wait(50);
      await runner.stop();
      expect(h.state).toEqual({ s: 'confirm' });
      const n = h.states.length;
      release();
      await expect(back).resolves.toBeUndefined();
      await wait(1000);
      expect(h.states.slice(n)).toEqual([]);
    }), T);
  });

  it('input after close is 409; close detaches the input session', withAlways({ '/edit': { html: form('/noconf') } }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/edit'));
    await h.until('review');
    runner.takeControl();
    await runner.input({ type: 'key', key: 'Tab' });
    const detach = vi.spyOn(await cdpOf(runner), 'detach');
    await runner.close('closed-by-you');
    await expect(runner.input({ type: 'key', key: 'Tab' })).rejects.toMatchObject({ status: 409 });
    expect(detach).toHaveBeenCalled();
  }), T);

  it('handBack with nothing to hand back is 409; take control before the page exists is 409', withAlways({ '/edit': { html: form('/noconf') } }, {}, async ({ f, h, runner }) => {
    const run = runner.run(f.url('/edit'));
    expect(status(() => runner.takeControl())).toBe(409);
    void run;
    await h.until('review');
    await expect(runner.handBack()).rejects.toMatchObject({ status: 409 });
  }), T);
});

describe('Task 13 deferred: the forced read of the identified form', () => {
  it('a navigation between the two reads is settled and read again, not a rejected run', withRunner({
    '/hide': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Submit application') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/hide'));
    await h.until('waiting');
    await runner.page?.evaluate(() => {
      const em = document.getElementById('em') as HTMLInputElement;
      em.hidden = true;
      (em.labels?.[0] as HTMLElement).hidden = true;
    });
    fail.thrown = 0;
    fail.forced = 1;
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Letter.' }, () => undefined);
    await done;
    expect(fail.thrown).toBe(1);
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);
});

describe('a secret field the user changed under control (review round 2)', () => {
  it('the answered SSN, changed by the user and sent by their submit, stays (hidden) in the record', withAlways({
    '/single': { html: form('/done', NE + '<label for=ss>Social Security Number</label><input id=ss name=ssn required>') },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/single'));
    await answering(h, runner, 'review', '078-05-1120');
    runner.takeControl();
    await runner.page?.fill('#ss', '');
    await click(runner, '#ss');
    await runner.input({ type: 'text', text: '111-22-3333' });
    await click(runner, '#f button');
    await runner.page?.waitForURL(/\/done$/);
    await runner.handBack();
    expect(h.calls.at(-1)).toBe('submitted');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('ssn=111-22-3333');
    expect(h.records.at(-1)?.fields?.find((x) => x.label === 'Social Security Number')?.value).toBe('(hidden)');
    expect(JSON.stringify(h.records)).not.toMatch(/078-05-1120|111-22-3333/);
  }), T);

  it('take control while the AI maps a field: nothing is cached from the aborted call, the hand-back asks the AI again and fills its answer', async () => {
    let calls = 0;
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => (release = r));
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    const models = { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
      calls++;
      if (calls === 1) await gate;
      const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Pick one\\"/.exec(JSON.stringify(o.prompt))?.[1];
      return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: id ? [{ id, value: 'B', basis: 'guess', essay: false }] : [] }) }] };
    } }) } as unknown as Models;
    await withRunner({
      '/ai': { html: form('/done', NE + '<label for=d>Pick one <select id=d name=d required><option></option><option>A</option><option>B</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models }, async ({ f, h, runner }) => {
      void runner.run(f.url('/ai'));
      for (const t = Date.now(); calls < 1 && Date.now() - t < 20_000; ) await wait(25);
      runner.takeControl();
      release();
      await wait(300);
      await runner.handBack();
      expect(h.calls.at(-1)).toBe('submitted');
      expect(calls).toBe(2);
      expect(f.log.find((l) => l.method === 'POST')?.body).toContain('d=B');
    })();
  }, T);
});
