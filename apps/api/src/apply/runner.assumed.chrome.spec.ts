// The assumed control period (design A6, I10): control taken before the agent saw the form. What the person sends then is
// never lost (a close, Stop or restart asks), and Hand back reads the page instead of asking. Real headless Chrome behind
// the gate; each run starts stopped (no-apply, or a page with no Apply at all) with its page open.
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pass } from './gate';
import { type ApplyRunner, SIGN_IN_URL } from './runner';
import { NE, OK_PAGE, until, wait } from '../fill/test/forms';
import { answering, type FakeHost, posts, withQuickRunner as withRunner } from './test/host';

const T = 90_000;

async function click(runner: ApplyRunner, sel: string): Promise<void> {
  await runner.page!.locator(sel).waitFor();
  const b = await runner.page!.locator(sel).boundingBox();
  if (!b) throw new Error(`${sel} has no box`);
  await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
}
async function type(runner: ApplyRunner, sel: string, text: string): Promise<void> {
  await click(runner, sel);
  await runner.input({ type: 'text', text });
}
const sent = (h: FakeHost) => h.records.some((r) => r.maybeSent);
const review = (runner: ApplyRunner) => runner.snapshot().review?.reason;
/** The run at its stopped page, no form seen, then under your control. */
async function takeOver(runner: ApplyRunner, h: FakeHost, url: string): Promise<void> {
  await runner.run(url);
  expect(h.state).toMatchObject({ s: 'stopped', reason: 'no-apply' });
  runner.takeControl();
}
/** Your click that sends, waited for until the server has it. */
async function send(runner: ApplyRunner, f: { log: { method: string; url: string }[] }, sel = '#s'): Promise<void> {
  const before = posts(f as never).length;
  await click(runner, sel);
  await until(() => posts(f as never).length > before, 'the send');
}

const START = { html: '<h1>Engineer at Acme</h1><a id=go href=/x>Open the page</a>' };
const form = (action: string, inner = NE, button = 'Submit application') => `<h1>Engineer at Acme</h1><form method=post action=${action}>${inner}<button id=s type=submit>${button}</button></form>`;
const PREFILLED = '<label for=fn>Full name</label><input id=fn name=fn value="Ada Lovelace"><label for=em>Email</label><input id=em name=em type=email value="ada@x.io">';
const FETCHFORM = `<h1>Engineer at Acme</h1><form id=f onsubmit="event.preventDefault();fetch('/api/apply',{method:'POST',body:new FormData(this)})">${NE}<button id=s type=submit>Submit application</button></form>`;
const PAGE1 = '<h1>Engineer at Acme</h1><p>Step 1 of 2</p><form method=post action=/p2><label for=e>Email address</label><input id=e name=e><label for=n>Full name</label><input id=n name=n><button id=s type=submit>Next</button></form>';
const PAGE2 = (button: string) => '<p>Step 2 of 2</p>' + form('/p3', '<label for=c>City</label><input id=c name=c>', button);
const PAGE3 = form('/done', '<label for=ln>LinkedIn profile</label><input id=ln name=ln>');
const SIGNIN = '<h1>Sign in to apply</h1><form method=post action=/login><label for=u>Email</label><input id=u name=u><label for=pw>Password</label><input id=pw name=pw type=password><button id=s type=submit>Sign in</button></form>';
const APPLY_POST = '<h1>Engineer at Acme</h1><label for=q>Search jobs</label><input id=q name=q><p><a href=/single>Apply</a></p>';

/** `body` on a run whose stopped page links (#go) to `/x`, the person's page. */
const onPage = (x: string, extra: Parameters<typeof withRunner>[0], o: Parameters<typeof withRunner>[1], body: Parameters<typeof withRunner>[2]) =>
  withRunner({ '/start': START, '/x': { html: x }, '/done': { html: OK_PAGE }, ...extra }, o, async (t) => {
    await takeOver(t.runner, t.h, t.f.url('/start'));
    await click(t.runner, '#go');
    await t.runner.page!.waitForURL('**/x');
    await body(t);
  });

afterEach(() => vi.restoreAllMocks());

describe('the assumed period: a send you make yourself is never lost', () => {
  const closes = async (runner: ApplyRunner, h: FakeHost) => {
    expect(sent(h)).toBe(true);
    await runner.close('timed-out');
    expect(h.state?.s).toBe('confirm');
    expect(h.closed).toBeNull();
    expect(h.records.some((r) => 'cleanup' in r)).toBe(false);
  };

  it('(a) type and submit a form, then a timed-out close asks', onPage(form('/done'), {}, {}, async ({ f, h, runner }) => {
    await type(runner, '#fn', 'Ada Lovelace');
    await send(runner, f);
    await closes(runner, h);
  }), T);

  it('(b) a prefilled form, Submit only', onPage(form('/done', PREFILLED), {}, {}, async ({ f, h, runner }) => {
    await send(runner, f);
    await closes(runner, h);
  }), T);

  it('(c) a typed form sent by fetch', onPage(FETCHFORM, {}, {}, async ({ f, h, runner }) => {
    await type(runner, '#fn', 'Ada Lovelace');
    await send(runner, f);
    await closes(runner, h);
  }), T);

  it('(c2) a send, then Stop', onPage(form('/done'), {}, {}, async ({ f, h, runner }) => {
    await send(runner, f);
    await runner.stop();
    expect(h.state?.s).toBe('confirm');
  }), T);

  it('(c3) a beacon that carries what you typed counts, as a carrying send does', onPage(`<label for=n>Name</label><input id=n><button id=s onclick="navigator.sendBeacon('/b',document.getElementById('n').value)">Go</button>`, {}, {}, async ({ f, h, runner }) => {
    const logged = vi.spyOn(Logger.prototype, 'log');
    await type(runner, '#n', 'Ada Lovelace');
    await send(runner, f);
    // A beacon is not an onUserPost request, so this line is the only one onUserSend can name.
    expect(logged.mock.calls.map(([m]) => m).filter((m) => (m as { event?: string }).event === 'user-post'))
      .toEqual([{ event: 'user-post', method: 'POST', host: new URL(f.url('/')).host, path: '/b', resourceType: 'Ping' }]);
    await closes(runner, h);
  }), T);

  it('(t1) a beacon alone is not a send: a timed-out close ends the run', onPage(`<button id=s onclick="navigator.sendBeacon('/b','x')">Details</button>`, {}, {}, async ({ f, h, runner }) => {
    await send(runner, f);
    expect(sent(h)).toBe(false);
    await runner.close('timed-out');
    expect(h.closed).toBe('timed-out');
  }), T);

  it('(t2) an analytics POST to another host counts (the known cost)', onPage(`<button id=s onclick="fetch('{B2}/g/collect',{method:'POST',body:'en=click',mode:'no-cors'})">Details</button>`, {}, { b2: true }, async ({ f, h, runner }) => {
    const logged = vi.spyOn(Logger.prototype, 'log');
    await send(runner, f);
    await send(runner, f);
    expect(logged.mock.calls.filter(([m]) => (m as { event?: string }).event === 'user-post')).toHaveLength(1); // the first counted send only
    await closes(runner, h);
  }), T);

  /** Hand back, up to the review (the call itself resolves only after your OK). */
  const toReview = async (runner: ApplyRunner, h: FakeHost) => {
    void runner.handBack();
    await h.until('review', 30_000);
  };

  it('(d) an email sign-in does not stop the agent: Hand back goes on to a review', onPage(
    '<h1>Sign in to apply</h1><form method=post action=/login><label for=u>Email</label><input id=u name=u><label for=pw>Password</label><input id=pw name=pw type=password><button id=s type=submit>Sign in</button></form>',
    { '/login': { html: APPLY_POST }, '/single': { html: form('/done') } },
    {},
    async ({ f, h, runner }) => {
      const logged = vi.spyOn(Logger.prototype, 'log');
      await type(runner, '#u', 'ada@x.io');
      await type(runner, '#pw', 'hunter2');
      await send(runner, f);
      expect(logged).toHaveBeenCalledWith({ event: 'user-post', method: 'POST', host: new URL(f.url('/')).host, path: '/login', resourceType: 'Document' });
      await toReview(runner, h);
      expect(review(runner)).toBe('after-your-send');
      expect(posts(f)).toEqual(['POST /login']);
    },
  ), T);

  it('(e) page 1 of 2 sent by you: the agent reads page 2, and every later release stops for review', onPage(PAGE1, { '/p2': { html: PAGE2('Submit application') }, '/p3': { html: PAGE3 } }, { stop: 'never' }, async ({ f, h, runner }) => {
    await type(runner, '#e', 'ada@x.io');
    await type(runner, '#n', 'Ada Lovelace');
    await send(runner, f);
    void runner.handBack();
    await answering(h, runner, 'review');
    expect(review(runner)).toBe('after-your-send');
    expect((runner as unknown as { policy: unknown }).policy).toEqual({ stop: 'always', reviewAt: 'page' });
    expect(posts(f)).toEqual(['POST /p2']);
    runner.approve();
    await until(() => posts(f).includes('POST /p3'), 'page 2 sent', 30_000);
    await answering(h, runner, 'review');
    expect(review(runner)).toBe('after-your-send');
    expect(posts(f)).toEqual(['POST /p2', 'POST /p3']);
    expect(sent(h)).toBe(true);
  }), T);

  it('(e-end) review at the end: a final button named Continue is still reviewed', onPage(PAGE1, { '/p2': { html: PAGE2('Continue') } }, { stop: 'never', reviewAt: 'end' }, async ({ f, h, runner }) => {
    await send(runner, f);
    void runner.handBack();
    await answering(h, runner, 'review');
    expect(review(runner)).toBe('after-your-send');
    expect(posts(f)).toEqual(['POST /p2']);
  }), T);

  it('(f) a thank-you page with no fields is submitted', onPage(form('/done'), {}, {}, async ({ f, h, runner }) => {
    await send(runner, f);
    await runner.handBack();
    expect(h.submitted?.confirmation).toBe('Thank you! Your application has been received.');
  }), T);

  it('(f2) a thank-you text on a page that still has fields is not the end', onPage(form('/thanks'), { '/thanks': { html: OK_PAGE + form('/done') } }, {}, async ({ f, h, runner }) => {
    await send(runner, f);
    await toReview(runner, h);
    expect(review(runner)).toBe('after-your-send');
    expect(h.submitted).toBeNull();
  }), T);

  it('(g) a bot check you passed: Hand back goes to the post and on to the form', withRunner(
    {
      '/post': { html: '<h1>Checking your browser</h1><form method=post action=/verify><label><input id=cb type=checkbox name=human> I am human</label><button id=s type=submit>Verify</button></form>' },
      '/verify': { html: APPLY_POST },
      '/single': { html: form('/done') },
    },
    {},
    async ({ f, h, runner }) => {
      await takeOver(runner, h, f.url('/post'));
      await click(runner, '#cb');
      await send(runner, f);
      await toReview(runner, h);
      expect(review(runner)).toBe('after-your-send');
      expect(new URL(runner.page!.url()).pathname).toBe('/single'); // the post's search box was never read as the form
    },
  ), T);

  it('(h) a send that lands on the form does not make a later post page the form', onPage(
    form('/land'),
    {
      '/land': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c required></textarea>') + '<a id=back href=/post2>Back to the post</a>' },
      '/post2': { html: APPLY_POST },
      '/single': { html: form('/done') },
    },
    {},
    async ({ f, h, runner }) => {
      await send(runner, f);
      void runner.handBack();
      await h.until('waiting', 30_000);
      runner.takeControl();
      await click(runner, '#back');
      await runner.page!.waitForURL('**/post2');
      void runner.handBack();
      await until(() => new URL(runner.page!.url()).pathname === '/single', 'Apply clicked', 30_000);
    },
  ), T);

  it('(n) nothing sent: Hand back is as before, with no forced review', onPage(OK_PAGE + '<a id=on href=/single>Next</a>', { '/single': { html: form('/done') } }, {}, async ({ f, h, runner }) => {
    await runner.handBack(); // a confirmation with nothing sent is not "submitted"
    expect(h.submitted).toBeNull();
    expect(h.state).toMatchObject({ s: 'stopped', reason: 'no-apply' });
    runner.takeControl();
    await click(runner, '#on');
    await runner.page!.waitForURL('**/single');
    await runner.handBack();
    expect(h.submitted).not.toBeNull();
    expect(sent(h)).toBe(false);
    expect(posts(f)).toEqual(['POST /done']);
  }), T);

  it('(n2) after the form was seen, a request no press of the form\'s own Submit led to counts only when it carries', withRunner(
    {
      '/x': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>').replace('<form', '<form novalidate') + `<button id=a onclick="fetch('/g/collect',{method:'POST',body:'en=click'})">Details</button>` },
    },
    {},
    async ({ f, h, runner }) => {
      void runner.run(f.url('/x'));
      await h.until('waiting');
      runner.takeControl();
      await send(runner, f, '#a');
      expect(sent(h)).toBe(false);
      const logged = vi.spyOn(Logger.prototype, 'log');
      await type(runner, '#fn', 'Ada Lovelace');
      await send(runner, f); // carries the name you typed
      expect(sent(h)).toBe(true);
      expect(logged).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'user-post' }));
    },
  ), T);

  it('(n4) after the form was seen, a send that comes back to the form still asks at Hand back', withRunner(
    { '/x': { html: form('/err', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>') }, '/err': { html: form('/err') } },
    {},
    async ({ f, h, runner }) => {
      void runner.run(f.url('/x'));
      await h.until('waiting');
      runner.takeControl();
      await type(runner, '#fn', 'Ada Lovelace');
      await send(runner, f);
      await runner.page!.waitForURL('**/err');
      await runner.handBack();
      expect(h.state?.s).toBe('confirm');
    },
  ), T);

  /** A run waiting at the sign-in wall of /x, whose sign-in leads to `next`. */
  const atSignIn = (next: string, body: Parameters<typeof withRunner>[2]) =>
    withRunner({ '/x': { html: SIGNIN }, '/login': { html: next }, '/done': { html: OK_PAGE } }, {}, async (t) => {
      void t.runner.run(t.f.url('/x'));
      await t.h.until('waiting');
      expect(t.h.state?.turn).toBe('sign-in');
      await body(t);
    });
  const signIn = async (runner: ApplyRunner, f: Parameters<typeof send>[1]) => {
    await type(runner, '#u', 'ada@x.io');
    await type(runner, '#pw', 'hunter2');
    await send(runner, f);
    await runner.page!.waitForURL('**/login');
  };

  it('(222) a form you send after signing in at a wall is counted', atSignIn(form('/done'), async ({ f, h, runner }) => {
    runner.takeControl();
    await signIn(runner, f);
    expect(sent(h)).toBe(false); // the sign-in is not the application
    await type(runner, '#fn', 'Ada Lovelace');
    await send(runner, f);
    await closes(runner, h);
  }), T);

  it('(221) a sign-in after Stop is not counted', atSignIn(APPLY_POST, async ({ f, h, runner }) => {
    await runner.stop();
    runner.takeControl();
    await signIn(runner, f);
    expect(sent(h)).toBe(false);
    await runner.close('timed-out');
    expect(h.closed).toBe('timed-out');
  }), T);

  it('(s1) a sign-in that removes the wall by script, then Enter as the first input after it: counted', withRunner(
    {
      '/x': { html: `<div id=w><label for=pw>Password</label><input id=pw type=password><button id=in onclick="w.remove();f.hidden=false;fn.focus()">Sign in</button></div><form id=f hidden method=post action=/done>${PREFILLED}<button type=submit>Submit application</button></form>` },
      '/done': { html: OK_PAGE },
    },
    {},
    async ({ f, h, runner }) => {
      void runner.run(f.url('/x'));
      await h.until('waiting');
      runner.takeControl();
      await click(runner, '#in');
      await runner.page!.locator('#fn:focus').waitFor();
      await runner.input({ type: 'key', key: 'Enter' });
      await until(() => posts(f).length > 0, 'the send');
      await closes(runner, h);
    },
  ), T);

  it.each([false, true])('(s2) a reopened sign-in page is counted only when the form had been read (%s)', (formBefore) => withRunner(
    { '/x': { html: SIGNIN }, '/login': { html: APPLY_POST } },
    {},
    async ({ f, h, runner }) => {
      await runner.run(f.url('/x'), { reopen: true, formBefore });
      await signIn(runner, f);
      expect(sent(h)).toBe(formBefore);
    },
  )(), T);

  it('(s2b) once a reopened run has read the form, a request no press of the form\'s own Submit led to does not count', withRunner(
    { '/x': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c required></textarea>') + `<button id=a onclick="fetch('/g/collect',{method:'POST',body:'en=click'})">Details</button>` } },
    {},
    async ({ f, h, runner }) => {
      await runner.run(f.url('/x'), { reopen: true, formBefore: true });
      void runner.handBack();
      await h.until('waiting', 30_000);
      runner.takeControl();
      await send(runner, f, '#a');
      expect(sent(h)).toBe(false);
    },
  ), T);

  it('(s3) after a send of yours, a later control period counts from the start', onPage(
    form('/processing'),
    // The Apply link keeps the hand-back from reading this page as the form: the run still has read none.
    { '/processing': { html: '<p>Processing</p><a href=/processing>Apply</a>' } },
    {},
    async ({ f, h, runner }) => {
      await send(runner, f);
      await runner.page!.waitForURL('**/processing');
      await runner.handBack(); // ends with the run yours to take: no confirmation yet
      expect(h.submitted).toBeNull();
      runner.takeControl();
      await runner.page!.evaluate((html) => (document.body.innerHTML = html), OK_PAGE);
      await runner.handBack();
      expect(h.submitted).not.toBeNull();
    },
  ), T);

  it.each([
    ['throws', () => Promise.reject(new Error('gone'))],
    ['never answers', () => new Promise(() => undefined)],
  ])('(s4) a page that %s at the look is no wall: your send counts', (_n, look) => atSignIn(APPLY_POST, async ({ f, h, runner }) => {
    runner.takeControl();
    const spy = vi.spyOn(runner.page!, 'evaluate').mockImplementation(look);
    await click(runner, '#s'); // the only input: one look
    spy.mockRestore();
    await until(() => posts(f).length > 0, 'the send', 20_000);
    expect(sent(h)).toBe(true);
  })(), T);

  it('(s4b) a look cut off once is taken again: the sign-in is not counted', atSignIn(APPLY_POST, async ({ f, h, runner }) => {
    runner.takeControl();
    vi.spyOn(runner.page!, 'evaluate').mockRejectedValueOnce(new Error('navigated'));
    await signIn(runner, f);
    expect(sent(h)).toBe(false);
  }), T);

  it('(s5) a reload begun during the look refuses the input, which opens no user window; a scroll looks at nothing', atSignIn(APPLY_POST, async ({ g, runner }) => {
    runner.takeControl();
    let answer!: () => void;
    const held = new Promise<{ signIn: boolean }>((r) => (answer = () => r({ signIn: false })));
    const look = vi.spyOn(runner.page!, 'evaluate').mockImplementationOnce(() => held);
    const noted = vi.spyOn(g.gate, 'noteUserAction');
    await runner.input({ type: 'wheel', x: 10, y: 10, dx: 0, dy: 10 });
    expect(look).not.toHaveBeenCalled();
    noted.mockClear();
    const input = runner.input({ type: 'key', key: 'Enter' });
    const reload = runner.reload();
    answer();
    await expect(input).rejects.toThrow('Reloading…');
    expect(noted).not.toHaveBeenCalled();
    await reload;
  }), T);

  it('(s6) a send on an identity provider page is not counted, with no password on it', withRunner(
    { '/idp': { html: '<form method=post action=/next><label for=u>Email</label><input id=u name=u><button id=s type=submit>Next</button></form>' } },
    { b2: true, signInUrl: /^http:\/\/127\.0\.0\.2:/ },
    async ({ f, h, runner }) => {
      await takeOver(runner, h, f.b2url('/idp'));
      await type(runner, '#u', 'ada@x.io');
      await send(runner, f);
      expect(sent(h)).toBe(false);
    },
  ), T);

  it('(s7) the default identity providers: https, from the start of the URL, and only LinkedIn\'s sign-in paths', () => {
    expect(SIGN_IN_URL.test('https://accounts.google.com/signin/oauth/consent')).toBe(true);
    for (const url of ['https://www.linkedin.com/jobs/view/1', 'https://accounts.google.com.evil.test/', 'https://evil.test/?u=https://accounts.google.com/'])
      expect(SIGN_IN_URL.test(url), url).toBe(false);
  });

  it('(w) a sign-in at a wall turn is not counted: the agent goes on under the normal policy', withRunner(
    {
      '/x': { html: '<h1>Sign in to apply</h1><form method=post action=/login><label for=u>Email</label><input id=u name=u><label for=pw>Password</label><input id=pw name=pw type=password><button id=s type=submit>Sign in</button></form>' },
      '/login': { html: APPLY_POST },
      '/single': { html: form('/done') },
      '/done': { html: OK_PAGE },
    },
    { stop: 'never' },
    async ({ f, h, runner }) => {
      void runner.run(f.url('/x'));
      await h.until('waiting');
      expect(h.state?.turn).toBe('sign-in');
      runner.takeControl();
      await type(runner, '#u', 'ada@x.io'); // what you type is a filled value: the sign-in POST carries it
      await type(runner, '#pw', 'hunter2');
      await send(runner, f);
      expect(sent(h)).toBe(false);
      await runner.handBack();
      expect(h.states.map((x) => x.s)).not.toContain('review');
      expect(h.submitted).not.toBeNull();
      expect(posts(f)).toEqual(['POST /login', 'POST /done']);
    },
  ), T);

  it('(w2) a waiting turn that is not a wall still counts', withRunner(
    { '/x': { html: `<h1>Engineer at Acme</h1><iframe src=/frame width=600 height=400></iframe><button id=s onclick="fetch('/api/apply',{method:'POST',body:'a=1'})">Send</button>` }, '/frame': { html: '<p>A form</p>' } },
    {},
    async ({ f, h, runner }) => {
      void runner.run(f.url('/x'));
      await h.until('waiting');
      expect(h.state?.turn).toBe('stuck');
      runner.takeControl();
      await send(runner, f);
      expect(sent(h)).toBe(true);
    },
  ), T);

  it('(n3) a send reported with no control period open counts for nothing', withRunner({ '/start': START }, {}, async ({ f, g, h, runner }) => {
    await runner.run(f.url('/start'));
    g.gate.onUserSend?.({ method: 'POST', host: 'x', path: '/', resourceType: 'XHR' }); // a request paused under your control, judged after Hand back closed the period
    g.gate.onUserPost?.({ method: 'POST', host: 'x', path: '/', resourceType: 'XHR' });
    await wait(50);
    expect(sent(h)).toBe(false);
  }), T);
});

describe('(255) a form you send with only the site\'s own values', () => {
  const SITE = '<label for=fn>Full name</label><input id=fn name=fn value="Grace Hopper"><label for=em>Email</label><input id=em name=em type=email value="grace@x.io">';
  /** The site's values and one empty question, which the run waits on. */
  const ASK = SITE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>';
  const DETAILS = `<button type=button id=a onclick="fetch('/g/collect',{method:'POST',body:'en=click'})">Details</button>`;
  const site = (action: string, inner = ASK) => form(action, inner).replace('<form', '<form novalidate');
  /** The run at `/x` waiting (or at `at`), then under your control. */
  const atForm = (x: string, extra: Parameters<typeof withRunner>[0], o: Parameters<typeof withRunner>[1], body: Parameters<typeof withRunner>[2], at: 'waiting' | 'review' = 'waiting') =>
    withRunner({ '/x': { html: x }, '/done': { html: OK_PAGE }, ...extra }, o, async (t) => {
      void t.runner.run(t.f.url('/x'));
      await t.h.until(at);
      t.runner.takeControl();
      await body(t);
    });
  const fields = (h: FakeHost) => h.records.filter((r) => r.fields).at(-1)?.fields?.map((f) => f.value);
  const asks = async (runner: ApplyRunner, h: FakeHost, end: 'timed-out' | 'stop') => {
    expect(sent(h)).toBe(true);
    await (end === 'stop' ? runner.stop() : runner.close(end));
    await until(() => h.state?.s === 'confirm', 'the question');
    expect(h.states.filter((x) => x.s === 'confirm')).toHaveLength(1);
    expect(h.closed).toBeNull();
  };

  it.each(['timed-out', 'stop'] as const)('(p1) a native send, then %s: asked once', (end) => atForm(site('/done'), {}, {}, async ({ f, h, runner }) => {
    const logged = vi.spyOn(Logger.prototype, 'log');
    if (end === 'stop') {
      await click(runner, '#em'); // Enter in a field presses the form's Submit
      await runner.input({ type: 'key', key: 'Enter' });
      await until(() => posts(f).length > 0, 'the send');
    } else await send(runner, f);
    await asks(runner, h, end);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'pressed-post', path: '/done' }));
  })(), T);

  const JSON_SEND = `<h1>Engineer at Acme</h1><form onsubmit="event.preventDefault();fetch('/api/apply',{method:'POST',headers:{'content-type':'application/json'},body:'{&quot;id&quot;:1}'})">${SITE}<button id=s type=submit>Submit application</button></form>`;

  it.each<[string, Partial<Pass>, string[]]>([
    ['that carried', {}, ['Grace Hopper', 'grace@x.io']],
    ['that carried nothing', { carries: false }, []],
    ['that was a lookup', { lookup: true }, []],
    ['to another host', { host: 'elsewhere.test' }, []],
  ])('(p2b) a submit that carries nothing, after a draft %s (Ashby)', (_n, over, kept) => withRunner({ '/x': { html: JSON_SEND } }, { stop: 'always' }, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/x'));
    await h.until('review');
    g.gate.passes().push({ requestId: 'dr1', method: 'POST', host: new URL(f.url('/')).host, path: '/api/non-user-graphql', resourceType: 'XHR', topLevel: false, window: 'none', carries: true, draft: true, status: 200, at: 1, respondedAt: 2, ...over });
    runner.takeControl();
    await send(runner, f);
    await asks(runner, h, 'timed-out');
    expect(fields(h)).toEqual(kept);
  })(), T);

  it('(p2c) a send that carries what you typed, in a body that holds only that: the record stays as prepared', atForm(
    JSON_SEND.replace("'{&quot;id&quot;:1}'", 'JSON.stringify({fn:fn.value})'),
    {},
    { stop: 'always' },
    async ({ f, h, runner }) => {
      await runner.page!.locator('#fn').fill('');
      await type(runner, '#fn', 'Ada Byron');
      await send(runner, f);
      await asks(runner, h, 'timed-out');
      expect(fields(h)).toContain('grace@x.io');
    }, 'review'), T);

  /** A form sent by fetch with `fill` applied first, then the page's analytics, which shares the name `name`. */
  const tracked = (fill: string, inner: string, body = 'new FormData(this)') => `<h1>Engineer at Acme</h1><form onsubmit="event.preventDefault();${fill}fetch('/api/apply',{method:'POST',body:${body}}).then(()=>fetch('/g/collect',{method:'POST',body:new URLSearchParams({name:'submit_click'})}))">${inner}<button id=s type=submit>Submit application</button></form>`;
  const NAMED = '<label for=n>Full name</label><input id=n name=name><label for=e>Email</label><input id=e name=email>';
  const RELOCATE = '<fieldset><legend>Relocate?</legend><label><input type=radio name=r value=Yes id=yes>Yes</label><label><input type=radio name=r value=No>No</label></fieldset>';
  const GENDER = '<label for=g>Gender</label><select id=g name=g><option value="">Select</option><option>Female</option></select>';
  const COVER = '<label for=c>Cover letter</label><textarea id=c name=c></textarea>';
  it.each<[string, string, (r: ApplyRunner) => Promise<unknown>, string[][]]>([
    ['a radio, sent natively', site('/done', SITE + RELOCATE + COVER), (r) => click(r, '#yes'), [['Relocate?', 'Yes', 'typed']]],
    ['a select option, sent natively', site('/done', SITE + GENDER + COVER), (r) => r.page!.locator('#g').selectOption('Female'), [['Gender', 'Female', 'typed']]],
    ['a radio, then analytics that shares a field name', tracked('', NAMED.replace('name=name', 'name=name value=Grace') + RELOCATE + COVER), (r) => click(r, '#yes'), [['Relocate?', 'Yes', 'typed']]],
    // No text field has a name, so no body can be told to be this page's: none is read.
    ['nothing picked, analytics that shares the name of its radio', tracked('', NAMED.replace(/ name=\w+/g, ' value=Grace') + RELOCATE.replace(/name=r/g, 'name=name') + COVER.replace(' name=c', '')), () => Promise.resolve(), []],
  ])('(p3c) what you picked while the run waited on a question is in the record: %s', (_n, page, pick, went) => atForm(page, {}, {}, async ({ f, h, runner }) => {
    await pick(runner);
    await send(runner, f);
    if (page.includes('/g/collect')) await until(() => posts(f).length === 2, 'both posts');
    await asks(runner, h, 'timed-out');
    expect(h.records.filter((r) => r.fields).at(-1)?.fields?.map((x) => [x.label, x.value, x.source])).toEqual(went);
  })(), T);

  it('(p4b) a confirmation phrase that was on the form before your send is no submission', atForm(
    OK_PAGE + site('/done'),
    {},
    {},
    async ({ f, h, runner }) => {
      await send(runner, f);
      await runner.handBack();
      expect(h.submitted).toBeNull();
    }), T);

  it('(p2) a fetch whose body carries no field value: asked, and the record claims no answer', atForm(
    JSON_SEND,
    {},
    { stop: 'always' },
    async ({ f, h, runner }) => {
      await send(runner, f);
      await asks(runner, h, 'timed-out');
      expect(fields(h)).toEqual([]);
    }, 'review'), T);

  it.each<[string, string, string, string[], string?]>([
    ['the send carries the answers', '', NAMED, ['Ada Lovelace', 'ada@x.io']],
    ['the page blanks the answers and nothing carries', "this.elements.name.value='';this.elements.email.value='';", NAMED.replace('name=name', 'name=name value=Grace').replace('name=email', 'name=email value=grace@x.io'), ['', '']],
    ['the send is JSON with nothing of the form', '', NAMED.replace('name=name', 'name=name value=Grace').replace('name=email', 'name=email value=grace@x.io'), [], '1'],
  ])('(p3b) analytics that shares a field name is not what went: %s', (_n, fill, inner, went, body) => atForm(tracked(fill, inner, body), {}, { stop: 'always' }, async ({ f, h, runner }) => {
    await click(runner, '#s');
    await until(() => posts(f).length === 2, 'both posts');
    await asks(runner, h, 'timed-out');
    expect(fields(h)).toEqual(went);
  }, 'review')(), T);

  it('(p3) the record holds what the page sent, not what was prepared', atForm(
    form('/done', SITE).replace('<form', `<form onsubmit="fn.value='Changed';em.value=''"`).replace('type=email', 'type=text'),
    {},
    { stop: 'always' },
    async ({ f, h, runner }) => {
      await send(runner, f);
      await asks(runner, h, 'timed-out');
      expect(fields(h)).toEqual(['Changed', '']);
    }, 'review'), T);

  it('(p4) Hand back on the thank-you page: submitted, never a question', atForm(site('/done'), {}, {}, async ({ f, h, runner }) => {
    await send(runner, f);
    await runner.handBack();
    expect(h.submitted?.confirmation).toBe('Thank you! Your application has been received.');
    expect(h.states.map((x) => x.s)).not.toContain('confirm');
  }), T);

  it('(p5) Hand back on a later page of the form: no question, and the next release stops for review', atForm(
    site('/p2'),
    { '/p2': { html: PAGE2('Submit application') }, '/p3': { html: PAGE3 } },
    {},
    async ({ f, h, runner }) => {
      await send(runner, f);
      void runner.handBack();
      await answering(h, runner, 'review');
      expect(review(runner)).toBe('after-your-send');
      expect(h.states.map((x) => x.s)).not.toContain('confirm');
      expect(posts(f)).toEqual(['POST /p2']);
    }), T);

  it('(p6) Details, then a timed-out close: no question', atForm(site('/done') + DETAILS, {}, {}, async ({ f, h, runner }) => {
    await send(runner, f, '#a');
    await runner.close('timed-out');
    expect(h.closed).toBe('timed-out');
    expect(h.states.map((x) => x.s)).not.toContain('confirm');
  }), T);

  it('(p7) a sign-in reached after the form was read, its fields prefilled: not counted', atForm(
    site('/done') + '<a id=go href=/login>Sign in</a>',
    { '/login': { html: SIGNIN.replace('<input id=u name=u>', '<input id=u name=u value=grace@x.io>').replace('>Email</label>', '>Username</label>').replace('type=password', 'type=password value=hunter2').replace('/login', '/session') }, '/session': { html: APPLY_POST } },
    {},
    async ({ f, h, runner }) => {
      await click(runner, '#go');
      await runner.page!.waitForURL('**/login');
      await send(runner, f);
      expect(sent(h)).toBe(false);
    }), T);

  it('(p8) a page that never answers the look: the send counts', atForm(site('/done'), {}, {}, async ({ f, h, runner }) => {
    const b = (await runner.page!.locator('#s').boundingBox())!;
    vi.spyOn(runner.page!, 'evaluate').mockImplementationOnce(() => new Promise(() => undefined));
    await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
    await until(() => posts(f).length > 0, 'the send', 20_000);
    expect(sent(h)).toBe(true);
  }), T);

  it('(p9) a send that goes on to a processing page: a later control period still counts it, and the thank-you is submitted', atForm(
    site('/processing'),
    { '/processing': { html: '<p>Processing</p><a href=/processing>Apply</a>' } },
    {},
    async ({ f, h, runner }) => {
      await send(runner, f);
      await runner.page!.waitForURL('**/processing');
      await runner.handBack(); // ends with the run yours to take: no confirmation yet
      expect(h.submitted).toBeNull();
      runner.takeControl();
      await runner.page!.evaluate((html) => (document.body.innerHTML = html), OK_PAGE);
      await runner.handBack();
      expect(h.submitted).not.toBeNull();
    }), T);

  it('(p7b) an identity provider page with no password, reached after the form was read: not counted', withRunner(
    {
      '/x': { html: site('/done') + '<a id=go href={B2}/idp>Sign in with them</a>' },
      '/idp': { html: '<form method=post action=/next><label for=u>Email</label><input id=u name=u value=grace@x.io><label for=n>Full name</label><input id=n name=n value=Grace><button id=s type=submit>Submit</button></form>' },
      '/next': { html: APPLY_POST },
    },
    { b2: true, signInUrl: /^http:\/\/127\.0\.0\.2:/ },
    async ({ f, h, runner }) => {
      void runner.run(f.url('/x'));
      await h.until('waiting');
      runner.takeControl();
      await click(runner, '#go');
      await runner.page!.waitForURL('**/idp');
      await send(runner, f);
      expect(sent(h)).toBe(false);
    }), T);

  it('(p10) a press the page itself refused sent nothing: a thank-you text later is no submission', atForm(
    form('/done', ASK.replace('<textarea', '<textarea required')),
    {},
    {},
    async ({ f, h, runner }) => {
      await click(runner, '#s');
      await runner.page!.evaluate((html) => (document.body.innerHTML = html), OK_PAGE);
      await runner.handBack();
      expect(posts(f)).toEqual([]);
      expect(h.submitted).toBeNull();
    }), T);

  it('(p11) a reload begun during the look at a press refuses the click', atForm(site('/done'), {}, {}, async ({ g, runner }) => {
    const b = (await runner.page!.locator('#s').boundingBox())!;
    let answer!: () => void;
    const held = new Promise<{ sends: boolean }>((r) => (answer = () => r({ sends: false })));
    vi.spyOn(runner.page!, 'evaluate').mockImplementationOnce(() => held);
    const noted = vi.spyOn(g.gate, 'noteUserAction');
    const input = runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
    const reload = runner.reload();
    answer();
    await expect(input).rejects.toThrow('Reloading…');
    expect(noted).not.toHaveBeenCalled();
    await reload;
  }), T);
});
