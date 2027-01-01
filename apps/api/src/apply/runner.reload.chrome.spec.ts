// The person's reload (design A7, I5): a page that came from a sent form is never sent again, nothing else acts while it
// runs, and a page that did not load is loaded in a fresh tab. Real headless Chrome behind the gate.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import type { ApplyRunner } from './runner';
import { eventsOf, NE, OK_PAGE, until, wait } from '../fill/test/forms';
import { type FakeHost, posts, withQuickRunner as withRunner } from './test/host';

const T = 90_000;
const NOT = 'The page did not reload.';

const START = '<h1>Engineer at Acme</h1><a id=go href=/x>Open the page</a>';
const SEND = '<h1>Engineer at Acme</h1><form method=post action=/done><button id=s type=submit>Send</button></form>';
const ASKS = `<h1>Engineer at Acme</h1><form method=post action=/done>${NE}<label for=q>Favourite colour</label><input id=q name=q required><button type=submit>Submit application</button></form>`;
const FILLS = `<h1>Engineer at Acme</h1><form method=post action=/done>${NE}<button type=submit>Submit application</button></form>`;
const POST_PAGE = '<h1>Engineer at Acme</h1><form method=post action=/done><label for=n>Full name</label><input id=n name=n><button type=submit>Submit application</button></form>';

async function click(runner: ApplyRunner, sel: string): Promise<{ type: 'click'; x: number; y: number; clickCount: 1 }> {
  await runner.page!.locator(sel).waitFor();
  const b = (await runner.page!.locator(sel).boundingBox())!;
  const e = { type: 'click' as const, x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 as const };
  await runner.input(e);
  return e;
}
const gets = (f: { log: { method: string; url: string }[] }, path: string) => f.log.filter((l) => l.method === 'GET' && l.url === path).length;
/** A stopped run (no form seen), then under your control. */
async function takeOver(runner: ApplyRunner, h: FakeHost, url: string): Promise<void> {
  await runner.run(url);
  expect(h.state).toMatchObject({ s: 'stopped', reason: 'no-apply' });
  runner.takeControl();
}
/** Under your control on the page a sent form (POST /done) answered. */
async function onPosted(runner: ApplyRunner, h: FakeHost, f: { url(p: string): string; log: any }): Promise<void> {
  await takeOver(runner, h, f.url('/start'));
  await click(runner, '#go');
  await runner.page!.waitForURL('**/x');
  await click(runner, '#s');
  await runner.page!.waitForURL('**/done');
}
const posted = { '/start': { html: START }, '/x': { html: SEND }, '/done': { html: OK_PAGE } };

describe('reload of a loaded page', () => {
  it('a page a form POST answered is not sent again, and a click during the reload is refused', withRunner(posted, {}, async ({ f, g, h, runner }) => {
    await onPosted(runner, h, f);
    const inputs = (runner as any).inputs;
    const used = vi.fn();
    runner.onInput = used;
    const from = Date.now();
    const reload = runner.reload();
    const during = runner.input({ type: 'click', x: 10, y: 10, clickCount: 1 });
    await expect(during).rejects.toThrow('Reloading…');
    await expect(reload).rejects.toThrow(NOT);
    // The 204 aborts the navigation at once: a reload left waiting would take gotoMs (30 s).
    const took = Date.now() - from;
    console.log(`reload of the posted page: 409 after ${took} ms`);
    expect(took).toBeLessThan(5000);
    expect(eventsOf(g.gate).filter((e) => e.verdict === '204').map((e) => `${e.method} ${e.path}`)).toEqual(['POST /done']);
    expect(posts(f)).toEqual(['POST /done']);
    expect((runner as any).inputs).toBe(inputs);
    expect(used).toHaveBeenCalledTimes(1);
    // The lock is gone after a failure.
    await runner.input({ type: 'wheel', x: 10, y: 10, dx: 0, dy: 10 });
  }), T);

  it('a filled page on a stopped run without control: the GET goes again and the fill is gone', withRunner({ '/x': { html: FILLS } }, { stop: 'always' }, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/x')).catch(() => undefined);
    await h.until('review');
    expect(g.gate.firstFill).toBe(true);
    expect(await runner.page!.inputValue('#fn')).toBe('Ada Lovelace');
    await runner.stop();
    expect(runner.control).toBe('agent');
    await runner.reload();
    await runner.page!.waitForLoadState();
    expect(gets(f, '/x')).toBe(2);
    expect(await runner.page!.inputValue('#fn')).toBe('');
    expect(h.state).toMatchObject({ s: 'stopped', reason: 'by-you' });
    await expect(runner.input({ type: 'click', x: 10, y: 10, clickCount: 1 })).rejects.toThrow('Take control first.');
  }), T);

  it('a slow reload holds the lock until it ends; an input already on its way is dropped', () => {
    let slow = false;
    return withRunner({ '/start': { html: START }, '/x': async () => (slow && (await wait(1500)), { html: '<button id=b onclick="fetch(\'/clicked\',{method:\'POST\'})">Go</button>' }) }, {}, async ({ f, g, h, runner }) => {
      await takeOver(runner, h, f.url('/start'));
      await click(runner, '#go');
      await runner.page!.waitForURL('**/x');
      const e = await click(runner, '#b');
      await until(() => posts(f).length === 1, 'the first click');
      slow = true;
      const early = runner.input(e); // sent to the runner before the reload, not yet to Chrome
      const reload = runner.reload();
      await early;
      expect(() => runner.takeControl()).toThrow('Reloading…');
      await expect(runner.handBack()).rejects.toThrow('Reloading…');
      await expect(runner.attach({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('a'), saved: false }, new AbortController().signal)).rejects.toThrow('Reloading…');
      await expect(runner.reload()).rejects.toThrow('Reloading…');
      await wait(700);
      await expect(runner.input(e)).rejects.toThrow('Reloading…');
      await reload;
      expect(gets(f, '/x')).toBe(2);
      // The dropped click never reached the page: not even a send the gate refused.
      expect(eventsOf(g.gate).filter((x) => x.path === '/clicked').map((x) => x.verdict)).toEqual(['pass']);
      runner.takeControl();
    })();
  }, T);

  /**
   * A page with one subresource that answers at once the first time, then as `later` does; the document answers again after
   * `doc` ms. A script holds the parser (no DOMContentLoaded); an image only holds `load`.
   */
  const holding = (tag: 'script' | 'img', later: () => Promise<unknown>, doc = 0) => {
    let [n, m] = [0, 0];
    return {
      '/x': async () => (m++ && (await wait(doc)), { html: `<h1>Engineer at Acme</h1><${tag} src=/sub></${tag}><p id=end>end</p>` }),
      '/sub': async () => (n++ && (await later()), { html: '' }),
    };
  };
  /** Under your control on that page, loaded. */
  const onHeld = async (runner: ApplyRunner, h: FakeHost, url: string) => {
    await takeOver(runner, h, url);
    await runner.page!.waitForLoadState('load');
  };
  const never = () => new Promise<never>(() => undefined);

  it('answers only once the reloaded document is parsed, not at its commit', withRunner(holding('script', () => wait(2000)), {}, async ({ f, h, runner }) => {
    await onHeld(runner, h, f.url('/x'));
    const from = Date.now();
    await runner.reload();
    expect(Date.now() - from).toBeGreaterThanOrEqual(2000);
    expect(await runner.page!.locator('#end').count()).toBe(1);
  }), T);

  it('an image that never finishes does not hold the answer, or the person, for it', withRunner(holding('img', never), {}, async ({ f, h, runner }) => {
    await onHeld(runner, h, f.url('/x'));
    const from = Date.now();
    await runner.reload();
    const took = Date.now() - from;
    console.log(`reload with a hanging image: answered after ${took} ms`);
    expect(took).toBeLessThan(5000); // the bound is 30 s
    await until(() => gets(f, '/sub') === 2, 'the image asked for again'); // the answer does not wait for its request
    expect(await runner.page!.evaluate(() => document.readyState)).toBe('interactive'); // still loading, and answered
    runner.takeControl();
  }), T);

  it('on a document that is never parsed it answers OK at the bound, counted from the press', withRunner(holding('script', never, 1200), { timing: { gotoMs: 2000 } }, async ({ f, h, runner }) => {
    await onHeld(runner, h, f.url('/x'));
    const from = Date.now();
    await runner.reload();
    const took = Date.now() - from;
    expect(took).toBeGreaterThanOrEqual(1500);
    expect(took).toBeLessThan(2800); // counted from the commit it would be 1200 + 2000
    runner.takeControl(); // the lock went with it
  }), T);

  for (const [end, how] of [
    ['a Stop', (runner: ApplyRunner) => runner.stop()],
    ['a close', (runner: ApplyRunner) => runner.close('closed-by-you')],
  ] as const)
    it(`${end} ends the wait for a document that is never parsed`, withRunner(holding('script', never), {}, async ({ f, h, runner }) => {
      await onHeld(runner, h, f.url('/x'));
      const reload = runner.reload();
      await until(() => gets(f, '/sub') === 2, 'the reloaded page');
      await wait(300); // committed: it waits for the document now
      const from = Date.now();
      await how(runner);
      await reload;
      expect(Date.now() - from).toBeLessThan(5000);
    }), T);

  it('a Stop before the reload has committed leaves no wait either', withRunner(holding('script', never, 1500), {}, async ({ f, h, runner }) => {
    await onHeld(runner, h, f.url('/x'));
    const from = Date.now();
    const reload = runner.reload();
    await until(() => gets(f, '/x') === 2, 'the reload');
    await runner.stop();
    await reload;
    expect(Date.now() - from).toBeLessThan(5000);
  }), T);

  it('the navigation window ends at the commit: a filled page\'s reload cannot send the page on by itself while it loads', () => {
    let n = 0;
    const page = () => `<link rel=stylesheet href=/s.css>${FILLS}${n++ ? '<script>location.href="/on"</script>' : ''}`;
    return withRunner({ '/x': async () => ({ html: page() }), '/s.css': async () => (n > 1 && (await wait(1500)), { html: '' }), '/on': { html: OK_PAGE } }, { stop: 'always' }, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/x')).catch(() => undefined);
      await h.until('review');
      expect(g.gate.firstFill).toBe(true);
      await runner.stop();
      const from = Date.now();
      await runner.reload();
      // The page's own navigation, answered 204, must not leave the reload waiting out its 30 s.
      expect(Date.now() - from).toBeLessThan(5000);
      await wait(500);
      expect(gets(f, '/x')).toBe(2);
      expect(gets(f, '/on')).toBe(0);
    })();
  }, T);

  it('is refused while handing back, attaching, closing, at confirm or submitted, running without control, and with no page', withRunner({ '/x': { html: START } }, {}, async ({ f, h, runner }) => {
    const r = runner as any;
    const used = vi.fn();
    runner.onInput = used;
    r.state = 'stopped'; // a Stop during a cold launch: stopped, no page
    await expect(runner.reload()).rejects.toThrow(NOT);
    expect(used).not.toHaveBeenCalled(); // refused, not tried: it does not count as use
    r.state = 'running';
    await runner.run(f.url('/x'));
    for (const [field, value] of [['handing', {}], ['attached', true], ['closing', true], ['state', 'confirm'], ['state', 'submitted'], ['state', 'running']] as const) {
      const was = r[field];
      // Under your control too: only the field named refuses (running alone is refused without control).
      r.ctl = value === 'running' ? 'agent' : 'user';
      r[field] = value;
      await expect(runner.reload(), `${field}=${String(value)}`).rejects.toThrow(NOT);
      r[field] = was;
    }
    r.ctl = 'agent';
    expect(gets(f, '/x')).toBe(1);
    await runner.reload();
    expect(gets(f, '/x')).toBe(2);
    expect(h.state).toMatchObject({ s: 'stopped' });
  }), T);
});

/** A free port with no server; `up` puts the post there, with `more` after it. `/never` is never answered. */
async function down(more = '') {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
  const { port } = probe.address() as AddressInfo;
  await new Promise((r) => probe.close(r));
  const hits: string[] = [];
  const srv = createServer((q, s) => {
    hits.push(`${q.method} ${q.url}`);
    s.setHeader('content-type', 'text/html');
    if (q.url !== '/never') s.end(POST_PAGE + more);
  });
  return { url: `http://127.0.0.1:${port}/post`, hits, up: () => new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r())), close: () => (srv.closeAllConnections(), void srv.close()) };
}
const live = (runner: ApplyRunner) => runner.page!.context().pages().length;

describe('reload of a page that did not load', () => {
  for (const take of [false, true])
    it(`one reload loads it in place of the old tab (${take ? 'after Take control' : 'without control'})`, withRunner({}, {}, async ({ h, runner }) => {
      const s = await down();
      try {
        await runner.run(s.url);
        expect(h.state).toMatchObject({ s: 'stopped', reason: 'unreachable' });
        if (take) runner.takeControl();
        // Still down: a 409, and the next reload is not locked out.
        await expect(runner.reload()).rejects.toThrow(NOT);
        expect(h.state).toMatchObject({ s: 'stopped', reason: 'unreachable' });
        await s.up();
        const tabs = live(runner);
        await runner.reload();
        expect(s.hits).toContain('GET /post');
        expect(runner.page!.url()).toBe(s.url);
        expect(live(runner)).toBe(tabs);
        expect(h.state).toMatchObject({ s: 'stopped', reason: 'by-you' });
        expect(runner.control).toBe(take ? 'user' : 'agent');
      } finally {
        s.close();
      }
    }), T);

  // The settle is the agent's: a person's reload that ran it would wait for `load`, which this page never reaches.
  it('it is given back without waiting for an image that never finishes, or for the agent\'s settle', withRunner({}, { timing: { settleMs: 4000 } }, async ({ h, runner }) => {
    const s = await down('<img src=/never>');
    try {
      await runner.run(s.url);
      expect(h.state).toMatchObject({ s: 'stopped', reason: 'unreachable' });
      runner.takeControl();
      await s.up();
      const from = Date.now();
      await runner.reload();
      const took = Date.now() - from;
      console.log(`reload of a page that did not load, with a hanging image: answered after ${took} ms`);
      expect(took).toBeLessThan(2000); // the settle alone is 4000
      await until(() => s.hits.includes('GET /never'), 'the image asked for');
      expect(runner.page!.url()).toBe(s.url);
    } finally {
      s.close();
    }
  }), T);

  it('a run under your control that is not stopped stays running', withRunner({ '/x': { html: ASKS } }, {}, async ({ f, h, runner }) => {
    void runner.run(f.url('/x')).catch(() => undefined);
    await h.until('waiting');
    runner.takeControl();
    await runner.page!.goto('http://127.0.0.1:1/', { timeout: 5000 }).catch(() => undefined);
    await until(() => runner.page!.url().startsWith('chrome-error:'), 'the error page');
    await runner.reload();
    expect(runner.page!.url()).toBe(f.url('/x'));
    expect(h.state?.s).toBe('running');
  }), T);

  it('a Stop meanwhile: Hand back opens no tab over it, and a tab already opening is shut again', withRunner({}, {}, async ({ g, h, runner }) => {
    const s = await down();
    try {
      await runner.run(s.url);
      await s.up();
      const r = runner as any;
      const ctx = g.ctx as any;
      const [cookies, newPage] = [ctx.cookies.bind(ctx), ctx.newPage.bind(ctx)];
      // Stop lands during Hand back's last wait before the load.
      r.wallStart = [];
      ctx.cookies = async () => (await runner.stop(), cookies());
      await runner.handBack();
      expect(s.hits).toEqual([]);
      ctx.cookies = cookies;
      // Stop lands while the new tab opens: it is shut again and the old one stays.
      const before = runner.page!;
      const tabs = live(runner);
      ctx.newPage = async () => {
        const p = await newPage();
        await runner.stop();
        return p;
      };
      await expect(runner.reload()).rejects.toThrow(NOT);
      expect(runner.page).toBe(before);
      expect(live(runner)).toBe(tabs);
      expect(s.hits).toEqual([]);
      ctx.newPage = newPage;
    } finally {
      s.close();
    }
  }), T);

  /** Under your control on a dead tab, with the agent's step still held in its first read (an await no abort ends). */
  async function held(runner: ApplyRunner, url: string): Promise<() => void> {
    const r = runner as any;
    const read = r.read.bind(runner);
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    let reading = false;
    r.read = async (...a: unknown[]) => {
      const out = await read(...a);
      if (!reading) {
        reading = true;
        await gate;
      }
      return out;
    };
    void runner.run(url).catch(() => undefined);
    await until(() => reading, 'the step in its read');
    runner.takeControl();
    await runner.page!.goto('http://127.0.0.1:1/', { timeout: 5000 }).catch(() => undefined);
    await until(() => runner.page!.url().startsWith('chrome-error:'), 'the error page');
    return release;
  }

  it('the step Take control aborted has ended before the tab is loaded again: it does not act on it', withRunner({ '/x': { html: FILLS }, '/done': { html: OK_PAGE } }, {}, async ({ f, runner }) => {
    const release = await held(runner, f.url('/x'));
    const reload = runner.reload();
    await wait(500);
    expect(gets(f, '/x')).toBe(1);
    release();
    await reload;
    await wait(3000);
    expect(await runner.page!.inputValue('#fn')).toBe('');
    expect(posts(f)).toEqual([]);
    expect(runner.control).toBe('user');
  }), T);

  for (const [end, how] of [
    ['a close', (runner: ApplyRunner) => runner.close('closed-by-you')],
    ['a Stop that asks Did it go through', (runner: ApplyRunner) => (((runner as any).maybeSent = true), runner.stop())],
  ] as const)
    it(`${end} while the reload waits for that step: no new tab`, withRunner({ '/x': { html: FILLS } }, {}, async ({ f, runner }) => {
      const release = await held(runner, f.url('/x'));
      const fresh = vi.spyOn(runner as any, 'freshTab'); // not ctx.newPage: a close's own clean-up opens one
      const reload = runner.reload();
      const ended = how(runner);
      release();
      await expect(reload).rejects.toThrow(NOT);
      await ended;
      expect(fresh).not.toHaveBeenCalled();
      expect(gets(f, '/x')).toBe(1);
    }), T);
});
