// A reopened page (design A5, I2, I7): it loads and is the person's; the agent does not act until a hand-back.
// Real headless Chrome behind the gate.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { NE, OK_PAGE, until, wait } from '../fill/test/forms';
import type { ApplyRunner } from './runner';
import type { Gated } from '../fill/test/forms';
import { posts, withQuickRunner as withRunner } from './test/host';

const T = 90_000;
const OPENING = 'Opening the page…';
const POSTING = '<h1>Engineer at Acme</h1><a href=/form>Apply</a>';
const FORM = `<h1>Engineer at Acme</h1><form method=post action=/done>${NE}<button type=submit>Submit application</button></form>`;
const routes = { '/x': { html: POSTING }, '/form': { html: FORM }, '/done': { html: OK_PAGE } };
const gets = (f: { log: { method: string; url: string }[] }, path: string) => f.log.filter((l) => l.method === 'GET' && l.url === path).length;

describe('a reopened page', () => {
  it('is stopped under your control with nothing clicked, filled or sent; a plain run of the same page clicks Apply', () => {
    return withRunner(routes, {}, async ({ f, g, h, runner }) => {
      await runner.run(f.url('/x'), { reopen: true });
      expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
      expect(runner.control).toBe('user');
      expect(h.steps.map((s) => s.text)).toEqual(['You reopened the page', expect.stringMatching(/^Opened /), 'You took control']);
      expect(h.records).toContainEqual({ tookControl: 1 });
      await wait(500);
      expect(gets(f, '/x')).toBe(1);
      expect(gets(f, '/form')).toBe(0); // no click
      expect(g.gate.firstFill).toBe(false);
      expect(posts(f)).toEqual([]);
    })().then(withRunner(routes, { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/x')).catch(() => undefined);
      await h.until('review');
      expect(gets(f, '/form')).toBe(1); // the check above can see a click
    }));
  }, T);

  it('I7: after Hand back the agent runs its steps', withRunner(routes, { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/x'), { reopen: true });
    void runner.handBack().catch(() => undefined);
    await h.until('review');
    expect(runner.control).toBe('agent');
    expect(gets(f, '/form')).toBe(1);
    expect(await runner.page!.inputValue('#fn')).toBe('Ada Lovelace');
  }), T);

  const slow = { '/x': async () => (await wait(1500), { html: POSTING }) };

  it('Take control is refused while the page opens, before it exists and while it loads', withRunner(slow, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/x'), { reopen: true });
    expect(runner.page).toBeUndefined();
    expect(runner.opening).toBe(true);
    expect(() => runner.takeControl()).toThrow(OPENING);
    await until(() => gets(f, '/x') === 1, 'the load');
    expect(() => runner.takeControl()).toThrow(OPENING);
    expect(runner.control).toBe('agent');
    await done;
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(runner.control).toBe('user');
    expect(runner.opening).toBe(false);
    runner.takeControl(); // the lock is gone
  }), T);

  it('Stop works while it loads, and the lock goes with the load', withRunner(slow, {}, async ({ f, h, runner }) => {
    const done = runner.run(f.url('/x'), { reopen: true });
    await until(() => gets(f, '/x') === 1, 'the load');
    await runner.stop();
    await done;
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(runner.control).toBe('agent');
    runner.takeControl();
    expect(runner.control).toBe('user');
  }), T);

  /** A port nothing listens on until `up`, which answers with `answer` (the posting by default). */
  const downSite = async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((r) => probe.close(() => r()));
    const up = async (answer: RequestListener = (_q, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end(POSTING)) => {
      const s = createServer(answer);
      await new Promise<void>((r) => s.listen(port, '127.0.0.1', r));
      return () => new Promise<void>((r) => (s.closeAllConnections(), s.close(() => r())));
    };
    return { url: `http://127.0.0.1:${port}/x`, up };
  };

  it.each([['a reopened page', true], ['a run never reopened', false]])('%s that does not load: Take control tries it again, refused while it stays down, yours once it loads', (_n, reopen) =>
    withRunner(routes, {}, async ({ h, runner }) => {
      const site = await downSite();
      await runner.run(site.url, { reopen });
      expect(h.state).toEqual({ s: 'stopped', reason: 'unreachable' });
      expect(runner.control).toBe('agent');
      await expect(runner.takeOver()).rejects.toMatchObject({ status: 409, message: 'The page did not reload.' });
      expect(h.state).toEqual({ s: 'stopped', reason: 'unreachable' });
      expect(runner.control).toBe('agent');
      const down = await site.up();
      try {
        await runner.takeOver();
        expect(runner.page!.url()).toBe(site.url);
        expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
        expect(runner.control).toBe('user');
      } finally {
        await down();
      }
    })(), T);

  it('Close while Take control is loading the page again: the press is refused, the run closed, no page left', withRunner(routes, {}, async ({ g, h, runner }) => {
    const site = await downSite();
    const before = g.ctx.pages().length;
    await runner.run(site.url, { reopen: true });
    let asked = 0;
    const down = await site.up(() => void asked++); // never answers: the load stays in flight
    try {
      const press = expect(runner.takeOver()).rejects.toMatchObject({ status: 409 });
      await until(() => asked === 1, 'the reload');
      await runner.close('closed-by-you');
      await press;
      expect(h.closed).toBe('closed-by-you');
      expect(runner.control).toBe('agent');
      expect(h.records).not.toContainEqual({ tookControl: 1 });
      expect(g.ctx.pages()).toHaveLength(before);
    } finally {
      await down();
    }
  }), T);

  it('Take control during a Try again on a page that did not load takes the run back', withRunner(routes, {}, async ({ runner }) => {
    await runner.run((await downSite()).url, { reopen: true });
    const back = runner.handBack();
    await runner.takeOver();
    expect(runner.control).toBe('user');
    await back.catch(() => undefined);
  }), T);

  it('Take control while the agent first loads a page takes it at once', withRunner(slow, {}, async ({ f, runner }) => {
    const done = runner.run(f.url('/x'));
    await until(() => gets(f, '/x') === 1, 'the load');
    await runner.takeOver();
    expect(runner.control).toBe('user');
    await done;
  }), T);

  it('after a Stop before any page, Take control is refused: there is none', withRunner(slow, {}, async ({ f, runner }) => {
    const cold = runner.run(f.url('/x'), { reopen: true });
    void runner.stop();
    await cold;
    expect(runner.page).toBeUndefined();
    await expect(runner.takeOver()).rejects.toThrow('The run has no page to control.');
  }), T);

  it('just after a Stop of a page still opening, Take control is refused as before', withRunner(slow, {}, async ({ f, runner }) => {
    const loading = runner.run(f.url('/x'), { reopen: true });
    await until(() => gets(f, '/x') === 1, 'the load');
    void runner.stop();
    await expect(runner.takeOver()).rejects.toThrow(OPENING);
    await loading;
  }), T);

  // The settle is for the agent, which reads the page at once; a person only looks at it. Stretched here so either side is plain.
  const settleMs = 4000;
  const long = { timing: { settleMs } };
  const took = async (act: () => Promise<unknown>) => {
    const from = Date.now();
    await act();
    return Date.now() - from;
  };

  it('a reopen gives the person the page without the agent\'s settle', withRunner(routes, long, async ({ f, runner }) => {
    expect(await took(() => runner.run(f.url('/x'), { reopen: true }))).toBeLessThan(settleMs / 2);
    expect(runner.control).toBe('user');
  }), T);

  it('Take control on a page that did not load gives it without the settle', withRunner(routes, long, async ({ runner }) => {
    const site = await downSite();
    await runner.run(site.url, { reopen: true });
    const down = await site.up();
    try {
      expect(await took(() => runner.takeOver())).toBeLessThan(settleMs / 2);
      expect(runner.control).toBe('user');
    } finally {
      await down();
    }
  }), T);

  it.each(['the first load', 'Try again on a page that did not load'])('the agent still settles after %s before it clicks', (how) =>
    withRunner(routes, { ...long, stop: 'always' }, async ({ f, h, runner }) => {
      let from: number;
      let down: (() => Promise<void>) | undefined;
      let clicked: () => boolean;
      if (how === 'the first load') {
        from = Date.now();
        void runner.run(f.url('/x')).catch(() => undefined);
        clicked = () => gets(f, '/form') > 0;
      } else {
        const site = await downSite();
        await runner.run(site.url);
        const hits: string[] = [];
        down = await site.up((q, res) => (hits.push(q.url!), void res.writeHead(200, { 'content-type': 'text/html' }).end(POSTING)));
        from = Date.now();
        void runner.handBack().catch(() => undefined);
        clicked = () => hits.includes('/form');
      }
      try {
        await until(clicked, 'the Apply click', 30_000);
        expect(Date.now() - from).toBeGreaterThanOrEqual(settleMs);
      } finally {
        await down?.();
      }
    })(), T);

  /** The posting with an image that never finishes: `load` never fires. */
  const hanging = `${POSTING}<img src=/never>`;
  const never = () => new Promise<never>(() => undefined);

  // The bound of a load is 30 s: waiting for `load` here takes all of it.
  it('a reopen gives the person a page whose image never finishes without waiting for it', withRunner({ '/x': { html: hanging }, '/never': never }, {}, async ({ f, h, runner }) => {
    const ms = await took(() => runner.run(f.url('/x'), { reopen: true }));
    console.log(`reopen with a hanging image: yours after ${ms} ms`);
    expect(ms).toBeLessThan(10_000);
    await until(() => gets(f, '/never') === 1, 'the image asked for'); // the check above had one to wait for
    expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(runner.control).toBe('user');
    expect(h.steps.map((s) => s.text)).toContainEqual(expect.stringMatching(/^Opened /));
  }), T);

  it('Take control on a page that did not load, back with an image that never finishes, gives it without waiting for it', withRunner({}, {}, async ({ h, runner }) => {
    const site = await downSite();
    await runner.run(site.url, { reopen: true });
    let images = 0;
    const down = await site.up((q, res) => (q.url === '/never' ? void images++ : void res.writeHead(200, { 'content-type': 'text/html' }).end(hanging)));
    try {
      const ms = await took(() => runner.takeOver());
      console.log(`Take control with a hanging image: yours after ${ms} ms`);
      expect(ms).toBeLessThan(10_000);
      await until(() => images === 1, 'the image asked for');
      expect(runner.page!.url()).toBe(site.url);
      expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
      expect(runner.control).toBe('user');
    } finally {
      await down();
    }
  }), T);

  // The settle waits settleCapMs at most for `load`; a slower one is waited for by the agent's goto alone.
  const settleCapMs = 3000;
  const LATE = 5000;
  const late = {
    // Apply leads to the form only once the page has loaded.
    '/x': { html: `<h1>Engineer at Acme</h1><a id=a href=/early>Apply</a><img src=/late onerror="a.href='/form'">` },
    '/late': async () => (await wait(LATE), { html: '' }),
    '/early': { html: '<h1>Too early</h1>' },
    '/form': routes['/form'],
  };
  it('the agent waits for a slow load, past its settle, before it reads the page', withRunner(late, { stop: 'always', timing: { settleCapMs, settleMs: 500 } }, async ({ f, h, runner }) => {
    void runner.run(f.url('/x')).catch(() => undefined);
    await until(() => gets(f, '/early') + gets(f, '/form') > 0, 'the Apply click', 45_000);
    expect([gets(f, '/early'), gets(f, '/form')]).toEqual([0, 1]);
  }), T);

  // A navigation the gate or the server answers 204 while the page parses: Chrome drops it and Playwright never reports the parse.
  it.each([
    ['submits a form to itself', `<form id=f method=post action=/on></form><script>document.getElementById('f').submit()</script>`],
    ['goes to an address that answers 204', `<script>location.href='/no-content'</script>`],
  ])('a reopen of a page that %s while it parses is yours without waiting out the bound', (_n, script) =>
    withRunner({ '/x': { html: `${POSTING}${script}` }, '/no-content': { status: 204 } }, {}, async ({ f, h, runner }) => {
      expect(await took(() => runner.run(f.url('/x'), { reopen: true }))).toBeLessThan(10_000);
      expect(h.state).toEqual({ s: 'stopped', reason: 'by-you' });
      expect(runner.control).toBe('user');
    })(), T);

  /** A script that holds the parser: the text after it is there only once the document is parsed. */
  const held = (later: () => Promise<unknown>) => ({ '/x': { html: `${POSTING}<script src=/sub></script><p id=end>end</p>` }, '/sub': async () => (await later(), { html: '' }) });

  it('a reopen is yours only once the document is parsed, not at its commit', withRunner(held(() => wait(2000)), {}, async ({ runner, f }) => {
    await runner.run(f.url('/x'), { reopen: true });
    expect(await runner.page!.locator('#end').count()).toBe(1);
  }), T);

  it('a Stop while the reopened page parses ends the wait and leaves no window', withRunner(held(never), {}, async ({ f, g, runner }) => {
    const done = runner.run(f.url('/x'), { reopen: true });
    await until(() => gets(f, '/sub') === 1, 'the script asked for'); // committed: waiting for the parse
    await wait(300);
    const from = Date.now();
    await runner.stop();
    await done;
    expect(Date.now() - from).toBeLessThan(5000);
    expect(g.gate.window).toBe('none');
  }), T);

  /** When the page's own script goes to /on, and whether that passes on a page taken over in a run that had filled. */
  const redirects = [
    ['while it parses', `<script>location.href='/on'</script>`, true],
    ['after the parse, before the load', `<script>addEventListener('DOMContentLoaded',()=>setTimeout(()=>location.href='/on',300))</script>`, true],
    ['from its load event', `<script>onload=()=>location.href='/on'</script>`, false],
    ['after its load', `<script>onload=()=>setTimeout(()=>location.href='/on',1000)</script>`, false],
  ] as const;
  const redirecting = (script: string) => ({ '/x': { html: `<h1>Engineer at Acme</h1>${script}<img src=/late>` }, '/late': async () => (await wait(1500), { html: '' }), '/on': { html: OK_PAGE } });

  it.each(redirects)('a reopen (nothing filled) lets a page go on %s', (_n, script) =>
    withRunner(redirecting(script), {}, async ({ f, runner }) => {
      await runner.run(f.url('/x'), { reopen: true });
      await until(() => gets(f, '/on') === 1, 'the redirect');
    })(), T);

  /** Take control of a page that did not load, in a run that had filled: from then on only a window lets a document through. */
  const takenOverFilled = async (runner: ApplyRunner, g: Gated, answer: RequestListener, after?: (url: string) => Promise<void>) => {
    const site = await downSite();
    await runner.run(site.url, { reopen: true });
    g.gate.markFirstFill();
    const down = await site.up(answer);
    try {
      await runner.takeOver();
      await after?.(site.url);
    } finally {
      await down();
    }
  };
  const serving = (script: string, hits: string[], lateMs = 1500): RequestListener => (q, res) => {
    hits.push(q.url!);
    if (q.url === '/late') return void (lateMs && setTimeout(() => res.writeHead(200).end(), lateMs));
    res.writeHead(200, { 'content-type': 'text/html' }).end(q.url === '/x' ? `<h1>Engineer at Acme</h1>${script}<img src=/late>` : OK_PAGE);
  };

  it.each(redirects)('Take control of a filled run\'s unloaded page: it going on %s', (_n, script, passes) =>
    withRunner({}, {}, async ({ g, runner }) => {
      const hits: string[] = [];
      const refused: string[] = [];
      g.gate.onEvent = (e) => void (e.verdict === '204' && refused.push(e.path));
      await takenOverFilled(runner, g, serving(script, hits), async () => {
        expect(runner.control).toBe('user');
        await until(() => hits.includes('/on') || refused.includes('/on'), 'the redirect');
        expect([hits.includes('/on'), refused.includes('/on')]).toEqual([passes, !passes]);
      });
    })(), T);

  it('a load that never comes leaves the window open no longer than the bound', withRunner({}, { timing: { gotoMs: 2000 } }, async ({ g, runner }) => {
    const hits: string[] = [];
    await takenOverFilled(runner, g, serving('', hits, 0), async () => {
      expect(g.gate.window).toBe('nav');
      await until(() => g.gate.window === 'none', 'the bound', 4000);
    });
  }), T);

  it('a load that fails or is stopped leaves no window', withRunner(slow, {}, async ({ f, g, runner }) => {
    await runner.run((await downSite()).url, { reopen: true });
    await until(() => g.gate.window === 'none', 'the failed load\'s window closed', 2000);
    const done = runner.run(f.url('/x'), { reopen: true });
    await until(() => gets(f, '/x') === 1, 'the load');
    await runner.stop();
    await done;
    expect(g.gate.window).toBe('none');
  }), T);
});

describe('Hand back on a reopened later page', () => {
  const CITY = '<input id=c name=c aria-label=City>';
  const later = (html: string) => ({ ...routes, '/p2': { html } });
  const PAGE2 = `<form method=post action=/done>${CITY}<button type=submit>Submit application</button></form>`;
  const handBack = (html: string, o: { formBefore?: boolean }, state: 'review' | 'stopped') =>
    withRunner(later(html), { stop: 'unsure' }, async ({ f, h, runner }) => {
      await runner.run(f.url('/p2'), { reopen: true, ...o });
      // The reopen itself left the run stopped, so that answer is waited for on the call; review holds the call open.
      const back = runner.handBack().catch(() => undefined);
      // A run read as the form goes to review and holds `back` open, so review is waited for beside it: the wrong read
      // fails at once, and the wait ends with the run instead of outliving it.
      let ended = false;
      void back.finally(() => (ended = true));
      await until(() => ended || h.state?.s === 'review', 'hand back to end, or review', 20_000);
      expect(h.state).toMatchObject(state === 'review' ? { s: 'review' } : { s: 'stopped', reason: 'no-apply' });
      expect(posts(f)).toEqual([]);
    });

  it('reads the form that is there, and stops at review before sending', handBack(PAGE2, { formBefore: true }, 'review'), T);

  it.each([
    ['the run never read a form', PAGE2, {}],
    ['the page has no way forward', `<form>${CITY}</form>`, { formBefore: true }],
    ['the page has no field', '<h1>Gone</h1><button>Continue</button>', { formBefore: true }],
    ['the page is a search box with a Search button', '<div><input aria-label="Search jobs"><button>Search</button></div>', { formBefore: true }],
    ['the page is a job search whose button says Find jobs', '<div><input aria-label="Job title"><input aria-label="City"><button>Find jobs</button></div>', { formBefore: true }],
    ['the page has one search field and a Continue button', '<div><input aria-label="Search by keyword"><button>Continue</button></div>', { formBefore: true }],
  ])('looks for Apply when %s', (_n, html, o) => handBack(html, o, 'stopped')(), T);

  it.each([
    ['a City field and a Continue button', `<div>${CITY}<button>Continue</button></div>`],
    ['a search-like label beside a City field', `<div><input aria-label="Search tools you have used">${CITY}<button>Continue</button></div>`],
  ])('reads %s as the form, not as a search page', (_n, html) => handBack(html, { formBefore: true }, 'review')(), T);

  it('clicks an Apply entry first', withRunner(later(`<a href=/form>Apply</a>${PAGE2}`), { stop: 'always' }, async ({ f, h, runner }) => {
    await runner.run(f.url('/p2'), { reopen: true, formBefore: true });
    void runner.handBack().catch(() => undefined);
    await h.until('review');
    expect(gets(f, '/form')).toBe(1);
  }), T);
});
