import { Logger } from '@nestjs/common';
import { chromium } from 'playwright';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFixtureServer, type Route } from '../test/fixture-server';
import { LinkedinBrowser, type PersistentLauncher } from './linkedin-browser';
import { LinkedinLane } from './linkedin-lane';
import { anchorLinks, collectLinks, errCode, linkedinJobCards, FakeReader, navFailure, PlainReadError, PlaywrightReader, ReaderError } from './page-reader';

const live = () => new AbortController().signal;
const DESC = 'We build tools for people who build things. '.repeat(46).slice(0, 2000);
const page = (body: string) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
};
/** Drives a promise under fake timers until it settles (the settle rule polls on timers). */
async function drive<T>(p: Promise<T>): Promise<T> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return p;
}
/** Routes through like the lane but never paces (pacing is lane-tested with a fake clock); counts navigations. */
const passLane = () => {
  const l = {
    navs: 0,
    marks: 0,
    withNavigation: <T>(fn: (markStart: () => void) => Promise<T>, signal: AbortSignal) => (signal.throwIfAborted(), l.navs++, fn(() => void l.marks++)),
  };
  return l as typeof l & LinkedinLane;
};

// Real Chrome: a launch takes seconds under load, and the default 5 s test timeout expired on a plain read. The "promptly" bounds below stay the guards.
describe('PlaywrightReader headless (real system Chrome, local fixture server)', { timeout: 30_000 }, () => {
  let srv: Awaited<ReturnType<typeof startFixtureServer>>;
  let reader: PlaywrightReader;
  let launches = 0;
  beforeAll(async () => {
    srv = await startFixtureServer({
      '/job': { html: page(`<h1>Engineer</h1><p id="d">${DESC}</p>`) },
      '/-a%20b$%7C%5B*%0A?q=1': { html: page(`<p>${DESC}</p>`) },
      '/gone': { status: 404, html: page(`<p>${DESC}</p>`) },
      '/gone410': { status: 410, html: page('gone') },
      '/login-form': { html: page(`<p>${DESC}</p><form><input type="text"><input type=password></form>`) },
      '/to-login': { location: '/accounts/login?next=/job' },
      '/accounts/login?next=/job': { html: page(`<p>${DESC}</p>`) },
      '/tiny': { html: page('x'.repeat(120)) },
      '/server-error': { status: 500, html: page(`<p>${DESC}</p>`) },
      '/forbidden': { status: 403, html: page(`<p>${DESC}</p>`) },
      '/unauthorized': { status: 401, html: page(`<p>${DESC}</p>`) },
      '/slow-down': { status: 429, html: page(`<p>${DESC}</p>`) },
      '/forbidden-login': { status: 403, html: page(`<p>${DESC}</p><form><input type=password></form>`) },
      '/to-login-403': { location: '/signin/403' },
      '/signin/403': { status: 403, html: page(`<p>${DESC}</p>`) },
      '/hang': { hang: true },
      '/busy': { html: page(`<p>${DESC}</p><script>setInterval(() => fetch('/poll').catch(() => {}), 100)</script>`) },
      '/poll': { hang: true },
    });
    reader = new PlaywrightReader({
      linkedin: new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch: () => Promise.reject(new Error('LinkedIn must not launch')) }),
      idleCapMs: 1500,
      launchHeadless: (o) => (launches++, chromium.launch(o)),
    });
  });
  afterAll(async () => {
    await reader.close();
    await srv.close();
  });

  it('200 page with a 2,000-char description -> its text', async () => {
    const { text } = await reader.read(srv.url('/job'), live());
    expect(text).toContain('Engineer');
    expect(text).toContain(DESC.trim());
  });

  it('sends a normal Chrome user agent, not "HeadlessChrome"', async () => {
    srv.agents.length = 0;
    await reader.read(srv.url('/job'), live());
    expect(srv.agents[0]).toMatch(/ Chrome\/\d+\./);
    expect(srv.agents[0]).not.toContain('HeadlessChrome');
  });

  it('hostile path characters survive the round trip', async () => {
    const { text } = await reader.read(srv.url('/-a%20b$%7C%5B*%0A?q=1'), live());
    expect(text.trim()).toBe(DESC.trim());
  });

  it.each([['/gone', 404], ['/gone410', 410]])('%s -> removed with its status', async (path, status) => {
    const e = (await fails(reader.read(srv.url(path), live()))) as ReaderError;
    expect(e).toBeInstanceOf(ReaderError);
    expect(e).toMatchObject({ kind: 'removed', ctx: { status } });
    expect(e.message).toBe(`This posting looks removed (HTTP ${status}).`);
  });

  it('page with <input type=password> -> needs_login naming the host', async () => {
    const e = (await fails(reader.read(srv.url('/login-form'), live()))) as ReaderError;
    expect(e).toMatchObject({ kind: 'needs_login', ctx: { host: '127.0.0.1' }, message: 'The page needs a login (127.0.0.1).' });
  });

  it('redirect to a sign-in URL -> needs_login', async () => {
    expect(await fails(reader.read(srv.url('/to-login'), live()))).toMatchObject({ kind: 'needs_login' });
  });

  it('120-char page -> too_little_text with chars: 120', async () => {
    const e = (await fails(reader.read(srv.url('/tiny'), live()))) as ReaderError;
    expect(e).toMatchObject({ kind: 'too_little_text', ctx: { chars: 120 }, message: 'Page showed only 120 characters.' });
  });

  it.each([['/forbidden', 403], ['/unauthorized', 401]])('%s (HTTP %i, no login) -> site_blocked', async (path) => {
    const e = (await fails(reader.read(srv.url(path), live()))) as ReaderError;
    expect(e).toBeInstanceOf(ReaderError);
    expect(e).toMatchObject({ kind: 'site_blocked', message: 'This site blocks automated reading.' });
  });

  it.each(['/forbidden-login', '/to-login-403'])('%s: a 403 with a password field or sign-in redirect stays needs_login', async (path) => {
    expect(await fails(reader.read(srv.url(path), live()))).toMatchObject({ kind: 'needs_login' });
  });

  it.each([['/server-error', 500], ['/slow-down', 429]])('%s: other HTTP errors, a rate limit included, are not reader kinds (plain error, normal retry)', async (path, code) => {
    const e = await fails(reader.read(srv.url(path), live()));
    expect(e).not.toBeInstanceOf(ReaderError);
    expect(String(e)).toContain(`HTTP ${code}`);
    expect(e).toMatchObject({ status: code });
  });

  it('a page whose network never goes idle still reads after the idle cap', async () => {
    const t = Date.now();
    const { text } = await reader.read(srv.url('/busy'), live());
    expect(text).toContain(DESC.trim());
    expect(Date.now() - t).toBeGreaterThanOrEqual(1400);
  });

  it('a host that does not exist -> plain wording, never the raw Playwright text or the URL', async () => {
    const e = await fails(reader.read('http://no-such-host.invalid/job?token=SECRET', live()));
    expect(e).toBeInstanceOf(PlainReadError);
    expect((e as Error).message).toBe("Couldn't open that link: the site's address was not found.");
  });

  it('a port nothing listens on -> the site refused the connection', async () => {
    const free = createServer();
    await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
    const { port } = free.address() as AddressInfo;
    await new Promise((r) => free.close(r));
    const dead = srv.url('/job').replace(/:\d+/, `:${port}`);
    expect(((await fails(reader.read(dead, live()))) as Error).message).toBe("Couldn't open that link: the site refused the connection.");
  });

  it('abort while the page hangs -> rejects with the abort reason, promptly', async () => {
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const t = Date.now();
    setTimeout(() => ctl.abort(reason), 300);
    expect(await fails(reader.read(srv.url('/hang'), ctl.signal))).toBe(reason);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it('abort while Chrome is still launching -> rejects with the abort reason, promptly', async () => {
    await reader.close(); // the next read must launch, so the abort lands before the page exists
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const t = Date.now();
    const p = reader.read(srv.url('/hang'), ctl.signal);
    setTimeout(() => ctl.abort(reason), 0);
    expect(await fails(p)).toBe(reason);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it('keeps one browser for every read; close() closes it and the next read relaunches', async () => {
    await reader.close(); // own baseline: no browser, count from zero, whatever ran before
    launches = 0;
    await reader.read(srv.url('/job'), live());
    await reader.read(srv.url('/job'), live());
    expect(launches).toBe(1);
    await reader.close();
    await reader.read(srv.url('/job'), live());
    expect(launches).toBe(2);
    // A read that starts while close() is still running gets a fresh browser, never the closing one.
    const closing = reader.close();
    await reader.read(srv.url('/job'), live());
    await closing;
    expect(launches).toBe(3);
  });
});

// The fake-lane arms pin the wiring - runner.spec's laneRead arm forwards opts.withLinks, and linkedin-browser.spec's
// `read withLinks` arms answer the query by function identity (`fn === anchorLinks`) with a canned array - plus the
// flag-off byte-identical contract, the wall and settle precedence, the secret-leak guard, the 140 s deadline, the two
// pagesClosed arms closing the page and the deadline arm reporting no outcome. Nothing else runs the in-page function
// against a real DOM; these arms do, because when the lane adapters land they will be the source of per-card job
// URLs and every hit's urlKey must derive from the href they return. That pins the derivation, not its validity or
// distinctness: href="" / "   " resolve to the page URL, "#frag" resolves to the page URL plus a fragment that
// url-key.ts:39-44 never reads into the key; all three yield one valid urlKey on a non-LinkedIn host; on a
// LinkedIn host all three are invalid unless the page URL itself carries a job id. LinkedIn's
// adapter is built (it reads cards, withCards); simplify is not, so the anchor mechanism still ships dark.
describe('collectLinks / anchorLinks (real body, real Chrome)', { timeout: 30_000 }, () => {
  it('relative hrefs come back absolute, href-less anchors are dropped, whitespace runs collapse, padded text trims, nested text concatenates, DOM order holds', async () => {
    const srv = await startFixtureServer({
      '/links': {
        html: page(
          '<a href="/jobs/view/123">Senior   Engineer</a>' +
            '<a href="https://other.test/j/456">Junior</a>' +
            '<a>no href</a>' +
            '<a href="/j/789"><span>Inner </span><b>text</b></a>' +
            '<a href="/pad">   padded   </a>' + // the only fixture row that kills a dropped .trim(): the others have no edge whitespace
            '<a href="/j/0"></a>',
        ),
      },
    });
    try {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const p = await browser.newPage();
        await p.goto(srv.url('/links'));
        const expected = [
          { href: srv.url('/jobs/view/123'), text: 'Senior Engineer' }, // a.href resolves the relative href; the inner runs of whitespace collapse to one
          { href: 'https://other.test/j/456', text: 'Junior' }, // an absolute href survives untouched
          { href: srv.url('/j/789'), text: 'Inner text' }, // nested elements concatenate into textContent; this row pins the concatenation, NOT the collapse - its text already holds exactly one space, so dropping `.replace(/\s+/g, ' ')` leaves it unchanged
          { href: srv.url('/pad'), text: 'padded' }, // edge whitespace survives parsing and is trimmed away
          { href: srv.url('/j/0'), text: '' }, // empty visible text is '', never null or undefined
        ]; // the href-less anchor is absent: the selector is a[href], and the order above is document order
        expect(await p.evaluate(anchorLinks)).toEqual(expected); // the in-page function itself
        expect(await collectLinks(p)).toEqual(expected); // and the production caller evaluates that same function
      } finally {
        await browser.close();
      }
    } finally {
      await srv.close(); // nested so a browser.close() failure cannot leak the fixture server's port
    }
  });
});

// linkedinJobCards runs the real in-page function against synthetic card markup (the fixture, never a capture) in real Chrome.
describe('linkedinJobCards (real body, real Chrome)', { timeout: 30_000 }, () => {
  const fx = (name: string) => readFileSync(join(__dirname, '../search/adapters/fixtures', name), 'utf8');
  it('returns exactly the numeric-id outer cards in document order, with clean title, company, raw location, posted and salary', async () => {
    const srv = await startFixtureServer({ '/cards': { html: fx('linkedin-cards.html') } });
    try {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const p = await browser.newPage();
        await p.goto(srv.url('/cards'));
        expect(await p.evaluate(linkedinJobCards)).toEqual([
          { id: '4000000001', title: 'Staff Engineer', company: 'Acme Widgets', location: 'Springfield, ST (Remote)', posted: '23 hours ago', salary: '$220K/yr' },
          { id: '4000000002', title: 'Platform Engineer', company: 'Globex Corp', location: 'Springfield, ST (On-site)', posted: '6 hours ago', salary: '$140K/yr - $190K/yr' },
          { id: '4000000003', title: 'Data Engineer', company: 'Initech', location: 'United States (Hybrid)', posted: '2 days ago', salary: null },
          { id: '4000000004', title: 'Backend Developer', company: 'Umbrella Labs', location: 'Springfield, ST', posted: null, salary: null },
          { id: '4000000005', title: 'Site Reliability Engineer', company: 'Hooli', location: 'Shelbyville, ST (Remote)', posted: '1 week ago', salary: '$45/hr' },
        ]);
      } finally {
        await browser.close();
      }
    } finally {
      await srv.close();
    }
  });

  it('a fallback-notice page first: every card is returned, all marked similar', async () => {
    const srv = await startFixtureServer({ '/fb': { html: fx('linkedin-cards-fallback.html') } });
    try {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const p = await browser.newPage();
        await p.goto(srv.url('/fb'));
        const cs = await p.evaluate(linkedinJobCards);
        expect(cs.map((c) => [c.id, c.similar])).toEqual(['4000000001', '4000000002', '4000000003', '4000000004', '4000000005'].map((id) => [id, true]));
      } finally {
        await browser.close();
      }
    } finally {
      await srv.close();
    }
  });

  // Inline synthetic markup (no capture content): each arm is one page evaluated in real Chrome.
  const ck = (id: string, inner: string) => `<div role="button" tabindex="0" componentkey="job-card-component-ref-${id}"><div componentkey="job-card-component-ref-${id}">${inner}</div></div>`;
  const ttl = (t: string) => `<div data-display-contents="true"><p><span>Selected, ${t} (Verified job)</span><span aria-hidden="true">${t}</span></p></div>`;
  const posted = (t: string) => `<div><p><span>Posted ${t}</span><span aria-hidden="true">${t}</span></p><p> &middot; </p><p>Easy Apply</p></div>`;
  const co = (c: string) => `<div><p>${c}</p></div>`;
  const NOTICE = '<p>We had trouble finding exact matches, but here are results that share similar criteria with your search.</p>';
  async function cardsOf(html: string) {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const p = await browser.newPage();
      await p.setContent(`<!doctype html><html><body><main>${html}</main></body></html>`);
      return await p.evaluate(linkedinJobCards);
    } finally {
      await browser.close();
    }
  }
  const field = (cs: Awaited<ReturnType<typeof cardsOf>>[number] | undefined) => cs && { title: cs.title, company: cs.company, location: cs.location, posted: cs.posted, salary: cs.salary };

  it('a mixed page returns every card, those after the notice marked similar', async () => {
    const cs = await cardsOf(ck('1', ttl('A') + co('Co') + '<p>X</p>') + ck('2', ttl('B') + co('Co') + '<p>X</p>') + NOTICE + ck('3', ttl('C') + co('Co') + '<p>X</p>'));
    expect(cs.map((c) => [c.id, c.similar === true])).toEqual([['1', false], ['2', false], ['3', true]]);
  });

  it('the notice phrase inside a <script>/<code> before the cards is not a notice: every card is kept', async () => {
    const data = 'We had trouble finding exact matches, but here are results';
    const cs = await cardsOf(`<script type="application/json">{"t":"${data}"}</script><code style="display:none">${data}</code>` + ck('1', ttl('A') + co('Co') + '<p>X</p>') + ck('2', ttl('B') + co('Co') + '<p>X</p>'));
    expect(cs.map((c) => [c.id, c.similar === true])).toEqual([['1', false], ['2', false]]);
  });

  it('a notice the user cannot see never cuts the cards; a visible one after an unseen one does', async () => {
    const cards = (n: string) => ck(n + '1', ttl('A') + co('Co') + '<p>X</p>') + ck(n + '2', ttl('B') + co('Co') + '<p>X</p>');
    const T = 'We had trouble finding exact matches, but here are results';
    const hide = (a: string) => `<p ${a}>${T}</p>`;
    const srOnly = `<p aria-live="polite" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">${T}</p>`;
    const strip = (css: string) => `<p style="overflow:hidden;${css}">${T}</p>`;
    const [none, hidden, srTop, srThenVisible, style, noscript, textarea, svg, invisible, thin, narrow] = await Promise.all([
      cardsOf(cards('1') + hide('style="display:none"') + cards('2')),
      cardsOf(hide('hidden') + cards('1')),
      cardsOf(srOnly + cards('1')),
      cardsOf(srOnly + cards('1') + NOTICE + cards('2')),
      cardsOf(`<style>/* ${T} */</style>` + cards('1')),
      cardsOf(`<noscript>${T}</noscript>` + cards('1')),
      cardsOf(`<textarea>${T}</textarea>` + cards('1')),
      cardsOf(`<svg><title>${T}</title></svg>` + cards('1')),
      cardsOf(strip('visibility:hidden') + cards('1')),
      cardsOf(strip('width:200px;height:1px') + cards('1')),
      cardsOf(strip('width:1px;height:20px') + cards('1')),
    ]);
    expect(none.map((c) => [c.id, c.similar === true])).toEqual([['11', false], ['12', false], ['21', false], ['22', false]]);
    for (const r of [hidden, srTop, style, noscript, textarea, svg, invisible, thin, narrow]) expect(r.map((c) => [c.id, c.similar === true])).toEqual([['11', false], ['12', false]]);
    expect(srThenVisible.map((c) => [c.id, c.similar === true])).toEqual([['11', false], ['12', false], ['21', true], ['22', true]]);
  });

  it('company and location come only from a block inside the card, and only via the title\'s marked block', async () => {
    const [unmarked, nonPSibling, outside] = await Promise.all([
      cardsOf(ck('1', '<div><p><span>Selected, Eng</span><span aria-hidden="true">Eng</span></p></div><div><p>Acme</p></div><p>X</p>')),
      cardsOf(ck('2', ttl('Eng') + co('Acme') + '<span>junk</span><p>X</p>') + ck('3', ttl('Eng') + co('Acme') + '<ul><li>junk</li></ul><p>X</p>')),
      cardsOf(`<section><div data-display-contents="true">${ck('4', '<p><span>Selected, Eng</span><span aria-hidden="true">Eng</span></p>')}</div><div><p>OUTSIDE-A</p></div><p>OUTSIDE-B</p></section>`),
    ]);
    expect(field(unmarked[0])).toMatchObject({ title: 'Eng', company: null, location: null });
    expect(field(nonPSibling[0])).toMatchObject({ company: null, location: 'X' });
    expect(field(nonPSibling[1])).toMatchObject({ company: null, location: 'X' });
    expect(field(outside[0])).toMatchObject({ company: null, location: null });
  });

  it('no notice keeps every card (the notice text is only what is looked for)', async () => {
    const cs = await cardsOf(ck('1', ttl('A') + co('Co') + '<p>X</p>') + ck('2', ttl('B') + co('Co') + '<p>X</p>'));
    expect(cs.map((c) => c.id)).toEqual(['1', '2']);
  });

  it('fields come from the title\'s own block, not from position among all <p>', async () => {
    const [noCompany, alumni, postedFirst, noLocation, unknownShape] = await Promise.all([
      cardsOf(ck('1', ttl('Eng') + '<p>Springfield, ST (Remote)</p>' + '<div><p><span>$200K/yr</span></p></div>' + posted('2 hours ago'))),
      cardsOf(ck('2', ttl('Eng') + co('3 school alumni work here') + co('Acme') + '<p>X (Remote)</p>' + posted('1 hour ago'))),
      cardsOf(ck('3', posted('5 hours ago') + ttl('Eng') + co('Acme') + '<p>X (Remote)</p>')),
      cardsOf(ck('4', ttl('Eng') + co('Acme') + posted('3 hours ago'))),
      cardsOf(ck('5', '<p><span>Selected, Eng</span><span aria-hidden="true">Eng</span></p><p>Acme</p><p>X</p>')),
    ]);
    expect(field(noCompany[0])).toEqual({ title: 'Eng', company: null, location: 'Springfield, ST (Remote)', posted: '2 hours ago', salary: '$200K/yr' });
    expect(field(alumni[0])).toMatchObject({ company: 'Acme', location: 'X (Remote)' });
    expect(field(postedFirst[0])).toEqual({ title: 'Eng', company: 'Acme', location: 'X (Remote)', posted: '5 hours ago', salary: null });
    expect(field(noLocation[0])).toMatchObject({ company: null, location: null, posted: '3 hours ago' });
    expect(field(unknownShape[0])).toMatchObject({ title: 'Eng', company: null, location: null }); // block not recognised: null, not a guess
  });

  it('a Posted/Reposted line without an aria-hidden span falls back to its plain span; Reposted counts as a label', async () => {
    const [plain, repost] = await Promise.all([
      cardsOf(ck('1', ttl('Eng') + co('Acme') + '<p>X</p><div><p><span>Posted 3 hours ago</span></p></div>')),
      cardsOf(ck('2', ttl('Eng') + co('Acme') + '<p>X</p><div><p><span>Reposted 4 hours ago</span><span aria-hidden="true">4 hours ago</span></p></div>')),
    ]);
    expect(plain[0].posted).toBe('Posted 3 hours ago');
    expect(repost[0].posted).toBe('4 hours ago');
  });

  it('a card whose only aria-hidden span is empty is dropped, and a non-$-leading amount is not a salary', async () => {
    const cs = await cardsOf(ck('1', '<p><span aria-hidden="true">   </span></p><p>Acme</p>') + ck('2', ttl('Eng') + co('Acme') + '<p>X</p><div><p><span>Up to 5$ bonus</span></p></div>'));
    expect(cs.map((c) => c.id)).toEqual(['2']);
    expect(cs[0].salary).toBeNull();
  });

  it('a title that starts with $ is not the salary; a real $ span in the card still is', async () => {
    const [t] = await Promise.all([cardsOf(ck('1', ttl('$95K Remote Staff Engineer') + co('Acme') + '<p>X</p>' + '<div><p><span>$250K/yr - $300K/yr</span></p></div>') + ck('2', ttl('$95K Remote Staff Engineer') + co('Acme') + '<p>X</p>'))]);
    expect(t.map((c) => [c.title, c.salary])).toEqual([['$95K Remote Staff Engineer', '$250K/yr - $300K/yr'], ['$95K Remote Staff Engineer', null]]);
  });

  it('a page with no cards yields []', async () => {
    const srv = await startFixtureServer({ '/none': { html: page('<p>nothing</p>') } });
    try {
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        const p = await browser.newPage();
        await p.goto(srv.url('/none'));
        expect(await p.evaluate(linkedinJobCards)).toEqual([]);
      } finally {
        await browser.close();
      }
    } finally {
      await srv.close();
    }
  });
});

// A search's link (publicOnly): jobs.example.com is "public" (the injected lookup answers a public address; Chrome maps it to the fixture),
// intranet.example.com resolves to 10.0.0.5, slow.example.com never resolves, and the fixture itself on 127.0.0.1 is the private target.
describe('PlaywrightReader publicOnly (real system Chrome): no request reaches a private address', { timeout: 30_000 }, () => {
  let srv: Awaited<ReturnType<typeof startFixtureServer>>;
  let reader: PlaywrightReader;
  const SECRET = 'PRIVATE PAGE TEXT. '.repeat(40);
  const pub = (path: string) => `http://jobs.example.com:${srv.port}${path}`;
  beforeAll(async () => {
    const routes: Record<string, Route> = {
      '/job': { html: page(`<p>${DESC}</p>`) },
      '/302': { location: '/secret' }, // relative: resolves to jobs.example.com, public; only the absolute ones below leave it
      '/302-ip': { location: 'http://127.0.0.1:PORT/secret' },
      '/302-name': { location: 'http://intranet.example.com:PORT/secret' },
      '/302-slow': { location: 'http://slow.example.com:PORT/secret' },
      // Adds a frame 100 ms after load, so the read reaches its idle cap while that frame's check is still out (a held main-frame
      // navigation needs no wait: measured, page.$ blocks on it and then throws).
      '/frame-late': { html: page(`<p>${DESC}</p><script>onload = () => setTimeout(() => document.body.append(Object.assign(document.createElement('iframe'), { src: 'http://late.example.com:PORT/secret' })), 100)</script>`) },
      '/meta': { html: page(`<meta http-equiv="refresh" content="0;url=http://127.0.0.1:PORT/secret"><p>${DESC}</p>`) },
      '/js': { html: page(`<p>${DESC}</p><script>location.href = 'http://127.0.0.1:PORT/secret'</script>`) },
      '/frame': { html: page(`<p>${DESC}</p><iframe src="http://127.0.0.1:PORT/secret"></iframe>`) },
      '/secret': { html: page(`<p>${SECRET}</p>`) },
    };
    srv = await startFixtureServer(routes);
    // The routes name the port, known only once listening (the server reads the same object per request).
    for (const r of Object.values(routes)) {
      r.location &&= r.location.replace('PORT', String(srv.port));
      r.html &&= r.html.replace('PORT', String(srv.port));
    }
    reader = new PlaywrightReader({
      linkedin: new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch: () => Promise.reject(new Error('LinkedIn must not launch')) }),
      idleCapMs: 1500,
      launchHeadless: (o) => chromium.launch({ ...o, args: ['--host-resolver-rules=MAP jobs.example.com 127.0.0.1, MAP intranet.example.com 127.0.0.1, MAP slow.example.com 127.0.0.1, MAP late.example.com 127.0.0.1'] }),
      lookup: (h) =>
        h === 'jobs.example.com' ? Promise.resolve([{ address: '93.184.216.34' }])
          : h === 'intranet.example.com' ? Promise.resolve([{ address: '10.0.0.5' }])
            : h === 'late.example.com' ? new Promise((r) => setTimeout(r, 3000, [{ address: '10.0.0.6' }])) // answers after the 1.5 s idle cap
              : new Promise(() => undefined),
    });
  });
  afterAll(async () => {
    await reader.close();
    await srv.close();
  });
  const secretHits = () => srv.hits.filter((h) => h === '/secret').length;

  it('a public page reads as usual, and a redirect that stays public is followed', async () => {
    expect((await reader.read(pub('/job'), live(), { publicOnly: true })).text).toContain(DESC.trim());
    expect((await reader.read(pub('/302'), live(), { publicOnly: true })).text).toContain(SECRET.trim()); // same host: public
  });

  it.each(['/302-ip', '/302-name', '/meta', '/js', '/frame'])('%s to a private address fails as removed, and the private page is never requested', async (path) => {
    const before = secretHits();
    const e = (await fails(reader.read(pub(path), live(), { publicOnly: true }))) as ReaderError;
    expect(e).toBeInstanceOf(ReaderError);
    expect(e).toMatchObject({ kind: 'removed', message: 'This link leads to a private address.' });
    expect(secretHits()).toBe(before);
  });

  it('a private first URL fails the same way without a request', async () => {
    const before = srv.hits.length;
    expect(await fails(reader.read(srv.url('/job'), live(), { publicOnly: true }))).toMatchObject({ kind: 'removed', message: 'This link leads to a private address.' });
    expect(srv.hits.length).toBe(before);
  });

  it('a hop whose lookup outlasts its 5 s bound is refused (the safe side)', async () => {
    const before = secretHits();
    expect(await fails(reader.read(pub('/302-slow'), live(), { publicOnly: true }))).toMatchObject({ message: 'This link leads to a private address.' });
    expect(secretHits()).toBe(before);
  });

  it('a frame whose check answers private only after the idle cap still fails the read (it waits for every check)', async () => {
    const before = secretHits();
    expect(await fails(reader.read(pub('/frame-late'), live(), { publicOnly: true }))).toMatchObject({ message: 'This link leads to a private address.' });
    expect(secretHits()).toBe(before);
  });

  it('several reads at once: each page keeps its own guard (a guarded one refuses, a pasted one and a public one read)', async () => {
    const [guarded, pasted, ok] = await Promise.allSettled([
      reader.read(pub('/302-ip'), live(), { publicOnly: true }), reader.read(pub('/302-ip'), live()), reader.read(pub('/job'), live(), { publicOnly: true }),
    ]);
    expect(guarded).toMatchObject({ status: 'rejected', reason: { message: 'This link leads to a private address.' } });
    expect(pasted).toMatchObject({ status: 'fulfilled', value: { text: expect.stringContaining(SECRET.trim()) } });
    expect(ok).toMatchObject({ status: 'fulfilled', value: { text: expect.stringContaining(DESC.trim()) } });
  });

  it('abort while a hop\'s check is held -> rejects with the abort reason, promptly', async () => {
    const ctl = new AbortController();
    const reason = new Error('superseded');
    const t = Date.now();
    setTimeout(() => ctl.abort(reason), 300);
    expect(await fails(reader.read(pub('/302-slow'), ctl.signal, { publicOnly: true }))).toBe(reason);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('a pasted link (publicOnly off) still reads a redirect to a private address, as before', async () => {
    const before = secretHits();
    expect((await reader.read(pub('/302-ip'), live())).text).toContain(SECRET.trim());
    expect(secretHits()).toBe(before + 1);
  });
});

// ---- LinkedIn lane: never a real profile; a fake persistent context ------------------------------
function fakeChrome(opts: { password?: boolean; finalUrl?: (url: string) => string; status?: number; body?: string; fail?: string[]; slowMs?: number; measure?: { length: number; descChars: number } } = {}) {
  const s = {
    launches: [] as { dir: string; o: Record<string, unknown> }[],
    gotos: [] as { url: string; timeout?: number; at: number }[],
    closeHandlers: [] as (() => void)[],
    fail: opts.fail ?? [],
    opened: 0,
    closed: 0,
    userTabTouched: 0,
    launchMs: 0,
  };
  const newFakePage = () => {
    let current = '';
    s.opened++;
    return {
      goto: async (url: string, o: { timeout?: number }) => {
        s.gotos.push({ url, timeout: o.timeout, at: Date.now() });
        current = opts.finalUrl?.(url) ?? url;
        return { status: () => opts.status ?? 200 };
      },
      url: () => current,
      evaluate: async () => opts.measure ?? { length: (opts.body ?? DESC).length, descChars: (opts.body ?? DESC).length },
      innerText: async () => opts.body ?? DESC,
      $: async () => (opts.password ? {} : null),
      close: async () => void s.closed++,
    };
  };
  // The tab the user may be logging in with: the reader must never navigate, read or close it.
  const touch = () => {
    s.userTabTouched++;
    throw new Error('the user tab was used');
  };
  const userTab = { goto: touch, url: touch, evaluate: touch, innerText: touch, $: touch, close: touch };
  const launch: PersistentLauncher = async (dir, o) => {
    s.launches.push({ dir, o: o as Record<string, unknown> });
    const t = Date.now();
    if (opts.slowMs) await new Promise((r) => setTimeout(r, opts.slowMs));
    s.launchMs = Date.now() - t;
    const msg = s.fail.shift();
    if (msg) throw new Error(msg);
    return {
      pages: () => [userTab],
      newPage: async () => newFakePage(),
      cookies: async () => [],
      on: (_ev: 'close', fn: () => void) => void s.closeHandlers.push(fn),
      close: async () => undefined,
    } as never;
  };
  return Object.assign(s, { launch });
}

describe('PlaywrightReader LinkedIn pages through LinkedinBrowser (fake persistent context, fake clock)', () => {
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'jh-rd $|[*-x\n'));
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const JOB = 'https://www.linkedin.com/jobs/view/123/';
  const UA = 'Mozilla/5.0 HeadlessChrome/150.0.0.0';
  const mk = (c: ReturnType<typeof fakeChrome>, lane: LinkedinLane = passLane()) => {
    const linkedin = new LinkedinBrowser({ home, lane, launch: c.launch, userAgent: async () => UA });
    const r = new PlaywrightReader({ linkedin, launchHeadless: () => Promise.reject(new Error('headless must not launch')) });
    return { read: (url: string, signal: AbortSignal) => drive(r.read(url, signal)) };
  };

  it('launches lazily, headless, system Chrome, at <home>/chrome-profile; reuses it', async () => {
    const c = fakeChrome();
    const r = mk(c);
    expect(c.launches).toHaveLength(0);
    expect((await r.read(JOB, live())).text).toBe(DESC);
    await r.read(JOB, live());
    expect(c.launches).toHaveLength(1);
    expect(c.launches[0].dir).toBe(join(home, 'chrome-profile'));
    expect(c.launches[0].o).toMatchObject({ headless: true, channel: 'chrome' });
    expect(c.gotos.map((g) => g.url)).toEqual([JOB, JOB]);
  });

  it('a job page whose description never loads -> too_little_text at the 15 s settle cap', async () => {
    const c = fakeChrome({ measure: { length: 3000, descChars: 0 } });
    const t = Date.now();
    expect(await fails(mk(c).read(JOB, live()))).toMatchObject({ kind: 'too_little_text', ctx: { chars: 0 } });
    expect(Date.now() - t).toBeGreaterThanOrEqual(15_000);
  });

  it('opens a new page per navigation and closes it after, success or failure; never the tab the user may log in with', async () => {
    const c = fakeChrome();
    const r = mk(c);
    await r.read(JOB, live());
    await r.read(JOB, live());
    expect(await fails(mk(fakeChrome({ status: 404 })).read(JOB, live()))).toMatchObject({ kind: 'removed' });
    expect(c.opened).toBe(2);
    expect(c.closed).toBe(2);
    expect(c.userTabTouched).toBe(0);
    const bad = fakeChrome({ status: 404 });
    await fails(mk(bad).read(JOB, live()));
    expect([bad.opened, bad.closed, bad.userTabTouched]).toEqual([1, 1, 0]);
  });

  it('relaunches after the window is closed', async () => {
    const c = fakeChrome();
    const r = mk(c);
    await r.read(JOB, live());
    for (const fn of c.closeHandlers) fn();
    await r.read(JOB, live());
    expect(c.launches).toHaveLength(2);
  });

  it('every LinkedIn navigation goes through the lane; headless pages never do', async () => {
    const c = fakeChrome();
    const lane = passLane();
    await mk(c, lane).read(JOB, live());
    await mk(c, lane).read('https://linkedin.com/in/ann', live());
    expect(lane.navs).toBe(2);
  });

  it.each([
    'https://www.linkedin.com/authwall?trk=x',
    'https://www.linkedin.com/login?session_redirect=y',
    'https://www.linkedin.com/checkpoint/lg/login-submit',
    'https://www.linkedin.com/uas/login',
  ])('landing on %s after load -> linkedin_login', async (landed) => {
    const c = fakeChrome({ finalUrl: () => landed });
    expect(await fails(mk(c).read(JOB, live()))).toMatchObject({ kind: 'linkedin_login' });
  });

  it('a job page whose path merely contains "login" text is not an auth page', async () => {
    const c = fakeChrome({ finalUrl: () => 'https://www.linkedin.com/jobs/view/loginext-engineer-123/' });
    expect((await mk(c).read(JOB, live())).text).toBe(DESC);
  });

  it.each(['ProcessSingleton: profile in use', 'The profile is already in use by another Chrome'])(
    'launch failure "%s" -> chrome_locked, and the next read retries the launch',
    async (msg) => {
      const c = fakeChrome({ fail: [msg] });
      const r = mk(c);
      expect(await fails(r.read(JOB, live()))).toMatchObject({ kind: 'chrome_locked', message: "The app's LinkedIn browser is busy. Try again in a moment." });
      expect((await r.read(JOB, live())).text).toBe(DESC);
      expect(c.launches).toHaveLength(2);
    },
  );

  it('any other launch failure is not chrome_locked', async () => {
    const c = fakeChrome({ fail: ['Executable does not exist'] });
    const e = await fails(mk(c).read(JOB, live()));
    expect(e).not.toBeInstanceOf(ReaderError);
  });

  it('launch + navigation share one 2-minute bound (slow launch leaves less for goto); the launch alone is bounded at 60 s', async () => {
    const c = fakeChrome({ slowMs: 30_000 });
    await mk(c).read(JOB, live());
    expect(c.launches[0].o.timeout).toBe(60_000);
    expect(c.launchMs).toBeGreaterThanOrEqual(30_000);
    expect(c.gotos[0].timeout).toBeLessThanOrEqual(120_000 - c.launchMs);
    expect(c.gotos[0].timeout).toBeGreaterThan(80_000);
  });

  it('a slow Chrome launch never shortens the next gap; it counts from the previous goto, not the lane slot', async () => {
    const c = fakeChrome({ slowMs: 10_000 });
    const r = mk(c, new LinkedinLane(() => Date.now(), () => 0)); // booted now, every gap 30 s
    await Promise.all([r.read(JOB, live()), r.read(JOB, live())]);
    expect(c.launches).toHaveLength(1);
    expect(c.gotos).toHaveLength(2);
    expect(c.gotos[1].at - c.gotos[0].at).toBeGreaterThanOrEqual(30_000);
  });

  it('LinkedIn pages get the same removed / tiny checks', async () => {
    expect(await fails(mk(fakeChrome({ status: 404 })).read(JOB, live()))).toMatchObject({ kind: 'removed' });
    expect(await fails(mk(fakeChrome({ body: 'y'.repeat(50) })).read(JOB, live()))).toMatchObject({ kind: 'too_little_text', ctx: { chars: 50 } });
  });
});

describe('navFailure', () => {
  const msg = (raw: string) => navFailure(new Error(raw))?.message;
  it.each([
    ['page.goto: net::ERR_NAME_NOT_RESOLVED at https://x.example/?q=1', "Couldn't open that link: the site's address was not found."],
    ['page.goto: net::ERR_CONNECTION_REFUSED at https://x.example/', "Couldn't open that link: the site refused the connection."],
    ['page.goto: Timeout 30000ms exceeded.', "Couldn't open that link: the site took too long to answer."],
    ['page.goto: net::ERR_CONNECTION_TIMED_OUT at https://x.example/', "Couldn't open that link: the site took too long to answer."],
    ['page.goto: net::ERR_CONNECTION_RESET at https://x.example/', "Couldn't open that link: the connection to the site was cut."],
    ['page.goto: net::ERR_INTERNET_DISCONNECTED at https://x.example/', "Couldn't open that link: this computer could not reach the internet or the site."],
    ['page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://x.example/', "Couldn't open that link: the site's security certificate is not valid."],
    ['page.goto: net::ERR_TOO_MANY_REDIRECTS at https://x.example/', "Couldn't open that link: the site redirects in a loop."],
    ['page.goto: Cannot navigate to invalid URL', "Couldn't open that link: the link is not a web address this app can open."],
    ['page.goto: Target page, context or browser has been closed', "Couldn't open that link: the browser closed before the page loaded."],
    ['page.goto: net::ERR_SOMETHING_NEW at https://x.example/?q=1', "Couldn't open that link."],
    ['page.goto: net::ERR_NAME_RESOLUTION_FAILED at https://x.example/', "Couldn't open that link: the site's address was not found."],
    ['page.goto: net::ERR_TIMED_OUT at https://x.example/', "Couldn't open that link: the site took too long to answer."],
    ['page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://x.example/', "Couldn't open that link: the connection to the site was cut."],
    ['page.goto: net::ERR_ADDRESS_UNREACHABLE at https://x.example/', "Couldn't open that link: this computer could not reach the internet or the site."],
    ['page.goto: net::ERR_SSL_PROTOCOL_ERROR at https://x.example/', "Couldn't open that link: the site's security certificate is not valid."],
    ['page.goto: net::ERR_INVALID_URL at https://x.example/', "Couldn't open that link: the link is not a web address this app can open."],
    ['page.goto: net::ERR_UNSAFE_PORT at https://x.example/', "Couldn't open that link: the link is not a web address this app can open."],
    ['page.goto: net::ERR_BLOCKED_BY_CLIENT at https://x.example/', "Couldn't open that link: the site blocked the request."],
    ['page.goto: net::ERR_ACCESS_DENIED at https://x.example/', "Couldn't open that link: the site blocked the request."],
  ])('%s', (raw, shown) => {
    expect(msg(raw)).toBe(shown);
    expect(msg(raw)).not.toMatch(/x\.example|net::|page\.goto/);
  });
  it('is null for an error that is no navigation failure', () => expect(navFailure(new Error('boom'))).toBeNull());
  it('reads the reason from the error, never from the link: a code or a word inside the URL picks nothing', () => {
    expect(msg('page.goto: net::ERR_NAME_NOT_RESOLVED at https://x.example/?next=ERR_CERT_INVALID&t=Timeout 5ms exceeded\nCall log:\n  - navigating to "https://x.example/ERR_CONNECTION_REFUSED"'))
      .toBe("Couldn't open that link: the site's address was not found.");
  });
  it('the link and the call log never pick a reason: only the error line is read', () => {
    expect(msg('page.goto: net::ERR_FAILED at https://x.example/Timeout 5ms exceeded')).toBe("Couldn't open that link: the page could not be loaded.");
    expect(msg('page.goto: net::ERR_FAILED at https://x.example/\nCall log:\n  - navigating to "https://x.example/", waiting until "load"\n  - net::ERR_CONNECTION_REFUSED')).toBe("Couldn't open that link: the page could not be loaded.");
  });
  it('an interrupted load and a generic Chrome failure say what is known, not a wrong cause', () => {
    expect(msg('page.goto: net::ERR_ABORTED at https://x.example/')).toBe("Couldn't open that link: the page load was interrupted.");
    expect(msg('page.goto: net::ERR_FAILED at https://x.example/')).toBe("Couldn't open that link: the page could not be loaded.");
  });
});

describe('PlaywrightReader: whatever fails, the stored and shown text is plain', () => {
  const LINK = 'https://job.example/post?token=SECRET';
  const page = (over: Record<string, unknown>) => ({
    goto: async () => ({ status: () => 200 }), waitForLoadState: async () => undefined, url: () => LINK, close: async () => undefined,
    $: async () => null, innerText: async () => 'x'.repeat(500), ...over,
  });
  const readWith = (p: unknown, launch?: () => Promise<unknown>) => {
    const reader = new PlaywrightReader({
      linkedin: new LinkedinBrowser({ home: '/nonexistent-never-used', lane: passLane(), launch: () => Promise.reject(new Error('LinkedIn must not launch')) }),
      launchHeadless: (async () => (launch ? launch() : { newPage: async () => ({ evaluate: async () => 'HeadlessChrome/1', close: async () => undefined }), newContext: async () => ({ newPage: async () => p, close: async () => undefined }), on: () => undefined, close: async () => undefined })) as never,
    });
    return fails(reader.read(LINK, live()));
  };
  it.each([
    ['an error no table row names', { goto: async () => { throw new Error(`weird failure at ${LINK}`); } }],
    ['a TypeError from reading the page', { innerText: async () => { throw new TypeError(`Cannot read properties of null (reading ${LINK})`); } }],
    ['a plain string', { goto: async () => { throw `boom ${LINK}`; } }],
    ['an error with the link in its stack only', { goto: async () => { const e = new Error('boom'); e.stack = `Error: boom\n    at ${LINK}`; throw e; } }],
  ])('%s -> PlainReadError, no link in message or stack', async (_n, over) => {
    const e = (await readWith(page(over))) as Error;
    expect(e).toBeInstanceOf(PlainReadError);
    expect(e.message).toBe("Couldn't open that link.");
    expect(`${e.message}\n${e.stack}`).not.toMatch(/SECRET|job\.example/);
  });
  it('a Chrome launch failure -> plain wording too, without Chrome log or paths', async () => {
    const e = (await readWith(null, () => Promise.reject(new Error('Executable does not exist at /home/u/.cache/chrome\n<launch log>')))) as Error;
    expect(e).toBeInstanceOf(PlainReadError);
    expect(e.message).toBe("Couldn't start Chrome to read that link.");
    expect(`${e.message}\n${e.stack}`).not.toMatch(/\.cache\/chrome|launch log|Executable/);
  });
  it('a launch failure whose text reads like a network error is still the launch, never the link', async () => {
    const e = (await readWith(null, () => Promise.reject(new Error('browserType.launch: Timeout 180000ms exceeded.\nnet::ERR_INTERNET_DISCONNECTED')))) as Error;
    expect(e.message).toBe("Couldn't start Chrome to read that link.");
  });
  it('a failure whose class name carries the link logs and stores nothing of it', async () => {
    const odd = Object.assign(new Error('boom'), { name: `Weird ${LINK}` });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await readWith(page({ goto: async () => { throw odd; } }));
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET|job\.example\/post/);
    } finally { warn.mockRestore(); }
  });
  it('our own kinds pass through unchanged', async () => {
    const e = (await readWith(page({ goto: async () => ({ status: () => 404 }) }))) as ReaderError;
    expect(e).toBeInstanceOf(ReaderError);
    expect(e.kind).toBe('removed');
  });
  it('the log names the error and the host, never the link', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await readWith(page({ goto: async () => { throw new Error(`weird failure at ${LINK}`); } }));
    const logged = JSON.stringify(warn.mock.calls);
    warn.mockRestore();
    expect(logged).toContain('job.example');
    expect(logged).not.toMatch(/SECRET|weird failure/);
  });
});

describe('FakeReader', () => {
  const r = new FakeReader({ 'https://a.com/x': 'custom text' });
  it('returns fixture text by URL, else a default post long enough to parse', async () => {
    expect(await r.read('https://a.com/x', live())).toEqual({ text: 'custom text' });
    expect((await r.read('https://b.com/y', live())).text.length).toBeGreaterThanOrEqual(400);
  });
  it.each([
    ['https://b.com/y?login', { kind: 'needs_login', ctx: { host: 'b.com' } }],
    ['https://b.com/y?removed', { kind: 'removed', ctx: { status: 404 } }],
    ['https://b.com/y?tiny', { kind: 'too_little_text', ctx: { chars: 120 } }],
    ['https://b.com/y?blocked', { kind: 'site_blocked' }],
  ])('%s throws its kind', async (url, want) => {
    expect(await fails(r.read(url, live()))).toMatchObject(want);
  });
  it('?closes reads once, then is removed on every later read, each link by itself', async () => {
    expect((await r.read('https://b.com/y?closes', live())).text).toContain('Engineer');
    expect(await fails(r.read('https://b.com/y?closes', live()))).toMatchObject({ kind: 'removed', ctx: { status: 404 } });
    expect(await fails(r.read('https://b.com/y?closes', live()))).toMatchObject({ kind: 'removed' });
    expect((await r.read('https://b.com/z?closes', live())).text).toContain('Engineer');
    await r.read('https://b.com/y', live()); // without the flag, always fine
    expect((await r.read('https://b.com/y', live())).text).toContain('Engineer');
  });
  it('an aborted signal rejects with its reason', async () => {
    const ctl = new AbortController();
    const reason = new Error('x');
    ctl.abort(reason);
    expect(await fails(r.read('https://b.com/y', ctl.signal))).toBe(reason);
  });
});

describe('errCode: a coarse, loggable cause (never the message)', () => {
  const named = (name: string, message: string) => Object.assign(new Error(message), { name });
  it.each([
    [named('Error', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://x/?q=SECRET'), 'dns'],
    [new Error('apiRequestContext.get: getaddrinfo ENOTFOUND my.greenhouse.io'), 'dns'],
    [named('TimeoutError', 'page.goto: Timeout 30000ms exceeded.'), 'timeout'],
    [new Error('page.goto: net::ERR_TIMED_OUT at https://x/'), 'timeout'],
    [new Error('page.goto: net::ERR_CONNECTION_REFUSED at https://x/'), 'network'],
    [new Error('apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:1'), 'network'],
    [new Error('page.evaluate: Target page, context or browser has been closed'), 'closed'],
    [new Error('Protocol error (Input.insertText): Target closed'), 'closed'],
    [new TypeError('SECRET-TYPED went wrong'), 'TypeError'],
    [named('bad name!', 'x'), 'Error'],
    ['a string', 'error'],
  ])('%#: maps to its code', (e, code) => {
    expect(errCode(e)).toBe(code);
  });
});
