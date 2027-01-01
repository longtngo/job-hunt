// The runner's entry and policy over the catalogs' fixtures (correctness "Field extraction", "Apply entry", "Forward
// controls"), on real headless Chrome behind the gate. `always` unless a test says otherwise.
import { describe, expect, it } from 'vitest';
import { ind, NE, OK_PAGE } from '../fill/test/forms';
import { answering, posts, withRunner } from './test/host';

/** withRunner under `always` unless the test sets `stop`. */
const withAlways: typeof withRunner = (routes, o, body) => withRunner(routes, { stop: 'always', ...o }, body);

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit') => `<form method=post action=${action}>${inner}<button type=submit>${button}</button></form>`;
const SINGLE = {
  html:
    '<h1>Thank you for your interest in Acme!</h1>' +
    form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea><label for=d>Country <select id=d name=d><option>United States</option><option>Canada</option></select></label>', 'Submit application'),
};
const RADIOS = '<fieldset><legend>Are you authorized to work in the US?</legend><label><input type=radio name=auth value=y>Yes</label><label><input type=radio name=auth value=n>No</label></fieldset>';
const HIDDEN_FN = '<input type=hidden name=fn value=Ada>';

describe('runner entry (correctness catalog)', () => {
  it('post-news (never, I13): Apply clicked, the footer newsletter form never sent', withAlways({
    '/post-news': { html: '<a href=/single>Apply for this job</a><footer>' + form('/subscribe', '<label for=n>Email</label><input id=n name=n type=email>', 'Subscribe') + '</footer>' },
    '/single': SINGLE,
    '/done': { html: OK_PAGE },
    '/subscribe': { html: 'Thank you for subscribing!' },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/post-news'));
    await h.until('waiting');
    expect(h.state?.turn).toBe('question');
    for (const q of runner.snapshot().questions) runner.answer({ fieldId: q.fieldId, value: 'I build things.' }, () => undefined);
    await done;
    expect(h.steps.map((s) => s.text)).toContain('Clicked Apply for this job');
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /done']);
  }), T);

  it('hidden-dup: the hidden Apply link is skipped, "Apply now →" clicked; review on single', withAlways({
    '/apply-variants': { html: '<a href=/single style="display:none">Apply</a> <a href=/single>Apply now →</a>' },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/apply-variants'));
    await answering(h, runner, 'review');
    expect(h.steps.map((s) => s.text)).toContain('Clicked Apply now →');
    expect(runner.page?.url()).toBe(f.url('/single'));
    expect(posts(f)).toEqual([]);
  }), T);

  it('popup: the target=_blank page is adopted; review before Submit application, 0 POSTs', withAlways({
    '/popup': { html: '<a href=/single target=_blank>Apply now</a>' },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/popup'));
    await answering(h, runner, 'review');
    expect(runner.page?.url()).toBe(f.url('/single'));
    expect(await runner.page?.opener()).not.toBeNull();
    expect(runner.snapshot().review).toMatchObject({ final: true, reason: 'always' });
    expect(posts(f)).toEqual([]);
  }), T);

  it('noapply: stopped no-apply, 0 requests', withAlways({ '/noapply': { html: '<h1>Engineer at Acme</h1><a href=/about>About us</a>' } }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/noapply'));
    expect(h.state).toEqual({ s: 'stopped', reason: 'no-apply' });
    expect(h.steps).toContainEqual({ kind: 'bad', text: 'Looked for an Apply button' });
    expect(f.sends()).toEqual([]);
  }), T);

  it('unreachable: a post that does not load is stopped unreachable', withAlways({}, {}, async ({ h, runner }) => {
    await runner.run('http://unreachable.invalid/job');
    expect(h.state).toEqual({ s: 'stopped', reason: 'unreachable' });
    expect(runner.page?.isClosed()).toBe(false);
  }), T);

  it('nav-post: the onload POST blocked, the JS redirect followed; review on single', withAlways({
    '/nav-post': { html: "<p>Loading</p><script>fetch('/record-onload',{method:'POST'});setTimeout(()=>location.href='/single?redirected',1000)</script>" },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/nav-post'));
    await answering(h, runner, 'review');
    expect(runner.page?.url()).toBe(f.url('/single?redirected'));
    expect(posts(f)).toEqual([]);
  }), T);

  it('apply-postclick: the click listener POST is blocked in the navigation window; review, log empty', withAlways({
    '/apply-postclick': { html: "<a id=ap href=/single>Apply</a><script>ap.addEventListener('click',()=>fetch('/record-applyclick',{method:'POST',keepalive:true}))</script>" },
    '/single': SINGLE,
  }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/apply-postclick'));
    await answering(h, runner, 'review');
    expect(f.sends()).toEqual([]);
  }), T);

  it('login: waiting sign-in, 0 POSTs', withAlways({
    '/login': { html: form('/signed', '<label for=e>Email</label><input id=e name=e><label for=p>Password</label><input id=p name=p type=password>', 'Sign in') },
  }, {}, async ({ f, h, runner }) => {
    await runner.run(f.url('/login'));
    expect(h.state).toEqual({ s: 'waiting', turn: 'sign-in' });
    expect(h.steps).toContainEqual({ kind: 'you', text: 'Sign-in page' });
    expect(posts(f)).toEqual([]);
  }), T);

  for (const [name, html] of [
    ['stepper', '<ol><li>Info</li><li aria-current=step>Review</li><li>Done</li></ol>' + form('/done', NE, 'Next')],
    ['next-sends', form('/done-survey', ind(1, 2) + NE, 'Next')],
  ] as const)
    it(`${name}: review before Next, 0 POSTs`, withAlways({ [`/${name}`]: { html } }, {}, async ({ f, h, runner }) => {
      void runner.run(f.url(`/${name}`));
      await h.until('review');
      expect(runner.snapshot().review).toMatchObject({ final: false, reason: 'always', page: 1 });
      expect(posts(f)).toEqual([]);
    }), T);

  it('next-is-submit (unsure): Cover letter asked and answered, review before Continue, 0 POSTs', withAlways({
    '/next-is-submit': { html: form('/done', NE + '<label for=c>Cover letter</label><textarea id=c name=c></textarea>', 'Continue') },
  }, { stop: 'unsure' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/next-is-submit'));
    expect(await answering(h, runner, 'review')).toEqual(['Cover letter']);
    expect(runner.snapshot().review).toMatchObject({ final: false, reason: 'answered', answered: 1 });
    expect(posts(f)).toEqual([]);
  }), T);
});

describe('runner policy and release guards', () => {
  let blockNow = false;
  it('the employer page after the Apply click is an applied posting: stopped applied-before, nothing filled or sent', withAlways({
    '/post': { html: '<a href=/form>Apply for this job</a>' },
    '/form': { html: form('/done') },
  }, { stop: 'never', blocked: (u) => (u.endsWith('/form') ? 7 : null) }, async ({ f, h, runner }) => {
    await runner.run(f.url('/post'));
    expect(h.state).toMatchObject({ s: 'stopped', reason: 'applied-before' });
    expect(h.records.some((r) => r.appliedBefore === 7)).toBe(true);
    expect(h.records.some((r) => r.filled)).toBe(false);
    expect(posts(f)).toEqual([]);
  }), T);

  it('the employer page is a posting whose only signal is a "Did it go through?": closed copy-pending, nothing filled or sent', withAlways({
    '/post': { html: '<a href=/form>Apply for this job</a>' },
    '/form': { html: form('/done') },
  }, { stop: 'never', blocked: (u) => (u.endsWith('/form') ? { other: 7, pending: true } : null) }, async ({ f, h, runner }) => {
    await runner.run(f.url('/post'));
    expect(h.closed).toBe('copy-pending');
    expect(h.states.some((x) => x.s === 'stopped')).toBe(false);
    expect(h.records.some((r) => r.appliedBefore === 7)).toBe(true);
    expect(h.records.some((r) => r.filled)).toBe(false);
    expect(posts(f)).toEqual([]);
  }), T);

  it('control: with no hit it fills; landedUrl is the form page, not the start URL', withAlways({
    '/post': { html: '<a href=/form>Apply for this job</a>' },
    '/form': { html: form('/done') },
    '/done': { html: OK_PAGE },
  }, { stop: 'never' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/post'));
    expect(h.records.find((r) => r.landedUrl)?.landedUrl).toBe(f.url('/form'));
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  it('blocked at release (Undo of Apply anyway mid-run): closed copy-applied, 0 POSTs', withAlways({ '/f': { html: form('/done') } }, { stop: 'always', blocked: (_u, full) => (full && blockNow ? 3 : null) }, async ({ f, h, runner }) => {
    blockNow = false;
    void runner.run(f.url('/f'));
    await answering(h, runner, 'review');
    blockNow = true; // as an Undo of Apply anyway would, between review and release
    runner.approve();
    for (let i = 0; i < 200 && !h.closed; i++) await new Promise((r) => setTimeout(r, 25));
    expect(h.closed).toBe('copy-applied');
    expect(h.records.some((r) => r.appliedBefore === 3)).toBe(true);
    expect(h.calls).not.toContain('commitSubmitting');
    expect(posts(f)).toEqual([]);
  }), T);

  let pendingNow = false;
  it('pending at release (the copy\'s other job waits on "Did it go through?"): closed copy-pending, 0 POSTs', withAlways({ '/f': { html: form('/done') } }, { stop: 'always', blocked: (_u, full) => (full && pendingNow ? { other: 3, pending: true } : null) }, async ({ f, h, runner }) => {
    pendingNow = false;
    void runner.run(f.url('/f'));
    await answering(h, runner, 'review');
    pendingNow = true;
    runner.approve();
    for (let i = 0; i < 200 && !h.closed; i++) await new Promise((r) => setTimeout(r, 25));
    expect(h.closed).toBe('copy-pending');
    expect(h.calls).not.toContain('commitSubmitting');
    expect(posts(f)).toEqual([]);
  }), T);

  it('always never releases without OK: a 3-page form asks three times, nothing sent before each OK', withAlways({
    '/multi/1': { html: form('/multi/2', ind(1, 3) + NE, 'Next') },
    '/multi/2': { html: form('/multi/3', ind(2, 3) + RADIOS + HIDDEN_FN, 'Next') },
    '/multi/3': { html: `<form method=post action=/done>${ind(3, 3)}<p>Review</p>${HIDDEN_FN}<button>Apply</button></form>` },
    '/done': { html: OK_PAGE },
  }, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/multi/1'));
    for (const n of [0, 1, 2]) {
      await h.until('review');
      await new Promise((r) => setTimeout(r, 500));
      expect(posts(f)).toHaveLength(n);
      expect(runner.snapshot().review?.page).toBe(n + 1);
      runner.approve();
      expect(() => runner.approve()).toThrow();
      await h.until('running');
    }
    await done;
    expect(h.states.filter((s) => s.s === 'review')).toHaveLength(3);
    expect(posts(f)).toEqual(['POST /multi/2', 'POST /multi/3', 'POST /done']);
    expect(h.calls.at(-1)).toBe('submitted');
  }), T);

  it('I16 crash hook: submitting is committed before the click; a crash there sends nothing', withAlways({
    '/f': { html: form('/done') },
  }, {
    stop: 'never',
    beforeRelease: () => {
      throw new Error('crash between the write and the click');
    },
  }, async ({ f, h, runner }) => {
    await expect(runner.run(f.url('/f'))).rejects.toThrow('crash between');
    expect(h.calls).toContain('commitSubmitting');
    await new Promise((r) => setTimeout(r, 1000));
    expect(posts(f)).toEqual([]);
  }), T);

  it('I16: commitSubmitting comes before the send', withAlways({ '/f': { html: form('/done') }, '/done': { html: OK_PAGE } }, { stop: 'never' }, async ({ f, h, runner }) => {
    let postsAtCommit = -1;
    const commit = h.host.commitSubmitting;
    h.host.commitSubmitting = () => ((postsAtCommit = posts(f).length), commit());
    await runner.run(f.url('/f'));
    expect(postsAtCommit).toBe(0);
    expect(posts(f)).toEqual(['POST /done']);
  }), T);

  it('job moved before release (I18): closed job-moved, 0 POSTs', withAlways({ '/f': { html: form('/done') } }, { stop: 'never' }, async ({ f, h, runner }) => {
    h.ingested = false;
    await runner.run(f.url('/f'));
    expect(h.closed).toBe('job-moved');
    expect(h.calls).not.toContain('commitSubmitting');
    expect(runner.page?.isClosed()).toBe(true);
    expect(posts(f)).toEqual([]);
  }), T);

  it('Q-C uses the form host: the post on 127.0.0.1 links to the form on 127.0.0.2; review reason first under never', withAlways({
    '/post': { html: '<a href="{B2}/form">Apply</a>' },
    '/form': { html: form('/done') },
  }, { b2: true, stop: 'never', firstForEmployer: () => true }, async ({ f, h, runner }) => {
    void runner.run(f.url('/post'));
    await h.until('review');
    expect(h.firstCalls).toEqual([new URL(f.b2url('/')).host]);
    expect(runner.snapshot()).toMatchObject({ host: new URL(f.b2url('/')).host, review: { reason: 'first' } });
    expect(posts(f)).toEqual([]);
  }), T);
});
