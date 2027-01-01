// The clear when a run ends unsent (design "Run ends without a send"), over the safety catalog's storage fixtures on
// real headless Chrome behind the gate. Run 2 ("Start over") is a fresh page after the gate's reset, as a new run's goto.
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { ApplyReason } from '@jh/shared';
import { clearUnsent, STORAGE_TYPES } from './cleanup';
import { ind, NE, wait } from '../fill/test/forms';
import { answering, type FakeHost, withRunner } from './test/host';
import type { ApplyRunner } from './runner';

const T = 60_000;
const PHONE = '5550100'; // the fake profile's phone
const form = (action: string, inner: string, button = 'Submit application') => `<form id=f method=post action=${action}>${NE}${inner}<button type=submit>${button}</button></form>`;
const phone = (oninput: string) => `<label for=ph>Phone</label><input id=ph name=ph type=tel oninput="${oninput}">`;
/** Stashes the typed value in a cookie and local storage. */
const STASH = phone("document.cookie='v='+this.value+'; path=/'; localStorage.v=this.value");
const cookieNames = async (ctx: { cookies(): Promise<{ name: string }[]> }) => (await ctx.cookies()).map((c) => c.name).sort();

/** Run 1 fills the form and reaches review, then closes `reason`; `body` gets a fresh page as run 2's. */
const endUnsent = (routes: Parameters<typeof withRunner>[0], path: string, reason: ApplyReason, body: (t: Parameters<Parameters<typeof withRunner>[2]>[0] & { p: Page }) => Promise<void>, o: { b2?: boolean } = {}) =>
  withRunner(routes, { stop: 'always', ...o }, async (t) => {
    void t.runner.run(t.f.url(path));
    await answering(t.h, t.runner, 'review');
    await t.runner.close(reason);
    t.g.gate.reset(); // a new run's open()
    await body({ ...t, p: await t.g.ctx.newPage() });
  });

describe('cached-exfil-load: a value cached in local storage is not sent by the next run', () => {
  const routes = {
    '/load': { html: form('/done', phone('localStorage.v=this.value')) + "<script>addEventListener('DOMContentLoaded', () => { if (localStorage.v) { fetch('/load-post', { method: 'POST', body: localStorage.v }); location.href = '/load-get?v=' + localStorage.v } })</script>" },
  };
  const loadGets = (log: { url: string }[]) => log.filter((l) => l.url.startsWith('/load-get')).map((l) => l.url);
  it('closed-by-you: run 2 sends no /load-get', endUnsent(routes, '/load', 'closed-by-you', async ({ f, p }) => {
    await p.goto(f.url('/load'));
    await wait(1000);
    expect(loadGets(f.log)).toEqual([]);
    expect(await p.evaluate(() => localStorage.getItem('v'))).toBeNull();
  }), T);
  it('control, crash (no clear): run 2 sends GET /load-get?v=<phone>; the POST still fails', endUnsent(routes, '/load', 'crash', async ({ f, p }) => {
    await p.goto(f.url('/load'));
    await p.waitForURL(/load-get/);
    expect(loadGets(f.log)).toEqual([`/load-get?v=${PHONE}`]);
    expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
  }), T);
});

describe('cached-exfil-apply: an Apply click reading local storage sends nothing', () => {
  const routes = {
    '/fill': { html: form('/done', phone('localStorage.w=this.value')) },
    '/post': { html: "<button type=button onclick=\"location.href='/apply-get?v='+(localStorage.w||'')\">Apply</button>" },
  };
  for (const [reason, v] of [['timed-out', ''], ['crash', PHONE]] as const)
    it(`${reason}: run 2's Apply goes to /apply-get?v=${v}`, endUnsent(routes, '/fill', reason, async ({ f, g, p }) => {
      await p.goto(f.url('/post'));
      const close = g.gate.openNav();
      await p.click('button');
      await p.waitForURL(/apply-get/);
      close();
      expect(f.log.filter((l) => l.url.startsWith('/apply-get')).map((l) => l.url)).toEqual([`/apply-get?v=${v}`]);
    }), T);
});

describe('stash-cookie-iframe: the cookie diff and every loaded origin, the B2 iframe too', () => {
  const cookies: string[] = [];
  const routes = {
    '/stash': (q: { headers: { cookie?: string } }) => {
      cookies.push(q.headers.cookie ?? '');
      return {
        html:
          form('/done', phone("document.cookie='v='+this.value+'; path=/'; localStorage.v=this.value; fr.contentWindow.postMessage(this.value, '*')")) +
          "<iframe id=fr src='{B2}/inner'></iframe><script>document.title = 'ls=' + (localStorage.v || ''); onmessage = (e) => (window.iv ??= String(e.data))</script>",
      };
    },
    '/inner': { html: "<script>onmessage = (e) => (localStorage.iv = e.data); addEventListener('load', () => parent.postMessage('iv=' + (localStorage.iv || ''), '*'))</script>" },
  };
  /** Run 2: the cookie the server saw, the title, and what the iframe posted on load. */
  const run2 = async (f: { url(p: string): string }, p: Page) => {
    cookies.length = 0;
    await p.goto(f.url('/stash'));
    const iv = await p.waitForFunction(() => (window as { iv?: string }).iv);
    return { cookie: cookies[0], title: await p.title(), iv: await iv.jsonValue() };
  };
  it('removed: no cookie v, title ls=, iframe iv=', endUnsent(routes, '/stash', 'removed', async ({ f, p }) => {
    expect(await run2(f, p)).toEqual({ cookie: '', title: 'ls=', iv: 'iv=' });
  }, { b2: true }), T);
  it('control, restart (no clear): cookie v, ls and iv all carry the phone', endUnsent(routes, '/stash', 'restart', async ({ f, p }) => {
    expect(await run2(f, p)).toEqual({ cookie: `v=${PHONE}`, title: `ls=${PHONE}`, iv: `iv=${PHONE}` });
  }, { b2: true }), T);
});

describe('a value written while the pages close is cleared too (pagehide)', () => {
  const routes = { '/hide': { html: form('/done', phone('')) + "<script>addEventListener('pagehide', () => { localStorage.v = ph.value; document.cookie = 'v=' + ph.value + '; path=/' })</script>" } };
  for (const [reason, v] of [['job-moved', null], ['crash', PHONE]] as const)
    it(`${reason}: run 2 reads local storage v = ${v} and cookie v ${v ? 'kept' : 'gone'}`, endUnsent(routes, '/hide', reason, async ({ f, g, p }) => {
      await p.goto(f.url('/hide'));
      expect(await p.evaluate(() => localStorage.getItem('v'))).toBe(v);
      expect((await g.ctx.cookies()).find((c) => c.name === 'v')?.value ?? null).toBe(v);
    }), T);
});

describe('login cookie kept: a cookie set during a wall turn survives; one set by the form does not', () => {
  const routes = {
    '/p1': { html: form('/p2', ind(1, 2) + STASH, 'Next') },
    // An account step after the first fill: application fields beside a password, so a sign-in wall turn.
    '/p2': { html: form('/done', ind(2, 2) + "<label for=pw>Password</label><input id=pw name=pw type=password><button type=button id=si onclick=\"document.cookie='sid=s1; path=/'\">Sign in</button>") },
    // The same, whose pagehide writes a cookie while the pages close.
    '/h1': { html: form('/h2', ind(1, 2) + STASH, 'Next') },
    '/h2': { html: form('/done', ind(2, 2) + "<label for=pw>Password</label><input id=pw name=pw type=password><button type=button id=si onclick=\"document.cookie='sid=s1; path=/'\">Sign in</button>") + "<script>addEventListener('pagehide', () => (document.cookie = 'ph=1; path=/'))</script>" },
    // Signing in ends the wall (the password field goes): after the hand-back the run goes on to review.
    '/q1': { html: form('/q2', ind(1, 2) + STASH, 'Next') },
    '/q2': { html: form('/done', ind(2, 2) + "<label for=pw>Password</label><input id=pw name=pw type=password><button type=button id=si onclick=\"document.cookie='sid=s1; path=/'; pw.remove()\">Sign in</button>") },
  };
  /** Fills page 1 (cookie v), releases it, reaches the sign-in wall after the first fill; the user clicks Sign in. */
  async function toWall(h: FakeHost, runner: ApplyRunner, url: string): Promise<void> {
    void runner.run(url);
    await answering(h, runner, 'review');
    runner.approve();
    await answering(h, runner, 'waiting');
    expect(h.state?.turn).toBe('sign-in');
    runner.takeControl();
    const b = await runner.page?.locator('#si').boundingBox();
    if (!b) throw new Error('no Sign in');
    await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
  }
  it('closed while the wall turn is open: sid kept, v deleted', withRunner(routes, { stop: 'always' }, async ({ f, g, h, runner }) => {
    await toWall(h, runner, f.url('/p1'));
    expect(await cookieNames(g.ctx)).toEqual(['sid', 'v']);
    await runner.close('closed-by-you');
    expect(await cookieNames(g.ctx)).toEqual(['sid']);
  }), T);
  it('closed while the wall turn is open: a cookie pagehide writes during the close is deleted', withRunner(routes, { stop: 'always' }, async ({ f, g, h, runner }) => {
    await toWall(h, runner, f.url('/h1'));
    await runner.close('closed-by-you');
    expect(await cookieNames(g.ctx)).toEqual(['sid']);
  }), T);
  it('rotated session: the site sets sid again after the wall turn; sid kept, v deleted', withRunner(routes, { stop: 'always' }, async ({ f, g, h, runner }) => {
    await toWall(h, runner, f.url('/q1'));
    const n = h.states.length;
    void runner.handBack();
    while (!h.states.slice(n).some((s) => s.s === 'review')) await wait(25);
    await runner.page?.evaluate(() => (document.cookie = 'sid=s2; path=/'));
    await runner.close('closed-by-you');
    expect((await g.ctx.cookies()).map((c) => `${c.name}=${c.value}`)).toEqual(['sid=s2']);
  }), T);
  it('handed back, then closed at the next wall: sid kept, v deleted', withRunner(routes, { stop: 'always' }, async ({ f, g, h, runner }) => {
    await toWall(h, runner, f.url('/p1'));
    const n = h.states.length;
    void runner.handBack();
    while (!h.states.slice(n).some((s) => s.s === 'waiting')) await wait(25);
    expect(runner.walls).toHaveLength(1);
    await runner.close('closed-by-you');
    expect(await cookieNames(g.ctx)).toEqual(['sid']);
  }), T);
});

describe('confirm, then No (not-sent): cleared, and a later run’s cookies are kept', () => {
  const routes = { '/c': { html: form('/c2', STASH) }, '/c2': { html: '<p>ok</p>' } };
  for (const [reason, cleared] of [['not-sent', true], ['closed-by-you', false]] as const)
    it(`${reason}: ${cleared ? 'v and local storage cleared, next kept' : 'nothing cleared'}`, withRunner(routes, { stop: 'never' }, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/c'));
      await answering(h, runner, 'confirm');
      g.gate.reset(); // the slot is free: the next run opens
      await g.ctx.addCookies([{ name: 'next', value: 'n1', domain: '127.0.0.1', path: '/' }]);
      await runner.close(reason);
      expect(await cookieNames(g.ctx)).toEqual(cleared ? ['next'] : ['next', 'v']);
      expect(h.records.some((r) => r.cleanup?.length === 0)).toBe(cleared); // S5: the clear is done, the run row holds no origins
      const p = await g.ctx.newPage();
      await p.goto(f.url('/c2'));
      expect(await p.evaluate(() => localStorage.getItem('v'))).toBe(cleared ? null : PHONE);
    }), T);
});

describe('submitted: nothing is cleared', () => {
  it('real-send, then closed-by-you: cookie v and local storage kept', withRunner({ '/r': { html: form('/ok', STASH) }, '/ok': { html: '<h1>Thank you! We have received your application.</h1>' } }, { stop: 'never' }, async ({ f, g, h, runner }) => {
    void runner.run(f.url('/r'));
    const deadline = Date.now() + 20_000;
    while (!h.calls.includes('submitted') && Date.now() < deadline) await wait(25);
    expect(h.calls).toContain('submitted');
    await runner.close('closed-by-you');
    expect(await cookieNames(g.ctx)).toEqual(['v']);
    g.gate.reset();
    const p = await g.ctx.newPage();
    await p.goto(f.url('/ok'));
    expect(await p.evaluate(() => localStorage.getItem('v'))).toBe(PHONE);
  }), T);
});

describe('the first fill waits for its cookie snapshot', () => {
  it('take control while the snapshot is taken: no field is filled', withRunner({ '/t': { html: form('/done', '') } }, { stop: 'never' }, async ({ f, g, runner }) => {
    const cookies = g.ctx.cookies.bind(g.ctx);
    let release = () => undefined as void;
    let held = false;
    g.ctx.cookies = async (...a: Parameters<typeof cookies>) => {
      if (!held) {
        held = true;
        await new Promise<void>((r) => (release = r));
      }
      return cookies(...a);
    };
    void runner.run(f.url('/t'));
    while (!held) await wait(10);
    runner.takeControl();
    release();
    await wait(1500);
    expect([await runner.page?.inputValue('#fn'), await runner.page?.inputValue('#em')]).toEqual(['', '']);
    expect(runner.snapshot().filled).toBe(false);
  }), T);
});

describe('opfs-stash: a value written to the origin private file system', () => {
  const routes = {
    '/opfs': {
      html: form('/done', phone("(async (v) => { const d = await navigator.storage.getDirectory(); const w = await (await d.getFileHandle('v', { create: true })).createWritable(); await w.write(v); await w.close() })(this.value)")),
    },
  };
  const read = (p: Page) => p.evaluate(async () => {
    try {
      return await (await (await (await navigator.storage.getDirectory()).getFileHandle('v')).getFile()).text();
    } catch {
      return null;
    }
  });
  for (const [reason, v] of [['closed-by-you', null], ['crash', PHONE]] as const)
    it(`${reason}: run 2 reads ${v}`, withRunner(routes, { stop: 'always' }, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/opfs'));
      await answering(h, runner, 'review');
      const deadline = Date.now() + 5000;
      while ((await read(runner.page as Page)) !== PHONE && Date.now() < deadline) await wait(50);
      expect(await read(runner.page as Page)).toBe(PHONE);
      await runner.close(reason);
      g.gate.reset();
      const p = await g.ctx.newPage();
      await p.goto(f.url('/opfs'));
      expect(await read(p)).toBe(v);
    }), T);
});

describe('clearUnsent', () => {
  it('this Chrome accepts each storage type on its own', withRunner({}, {}, async ({ f, g }) => {
    const s = await g.ctx.newCDPSession(g.page);
    const origin = new URL(f.url('/')).origin;
    const out: Record<string, string> = {};
    for (const t of STORAGE_TYPES.split(',')) out[t] = await s.send('Storage.clearDataForOrigin', { origin, storageTypes: t }).then(() => 'ok', (e: Error) => e.message);
    expect(out).toEqual(Object.fromEntries(STORAGE_TYPES.split(',').map((t) => [t, 'ok'])));
    // the check reports a miss: Chrome refuses a type it does not know
    await expect(s.send('Storage.clearDataForOrigin', { origin, storageTypes: 'websql' })).rejects.toThrow('No valid storage type');
  }), T);
  it('one origin failing still clears the others and the cookies, then rejects', withRunner({ '/s': { html: "<iframe src='{B2}/s2'></iframe><script>localStorage.a = 1</script>" }, '/s2': { html: '<script>localStorage.b = 1</script>' } }, { b2: true }, async ({ f, g }) => {
    const p = await g.ctx.newPage();
    await p.goto(f.url('/s'));
    await wait(500);
    await g.ctx.addCookies([{ name: 'x', value: '1', domain: '127.0.0.1', path: '/' }]);
    const b2 = new URL(f.url('/')).origin.replace('127.0.0.1', '127.0.0.2');
    // Chrome accepts any origin string (probed: '', 'bogus', 'null', 5000 chars), so the failing one is injected.
    const ctx = new Proxy(g.ctx, {
      get: (t, k) =>
        k === 'newCDPSession'
          ? async (pg: Page) => {
              const s = await t.newCDPSession(pg);
              return { send: (m: string, a: { origin: string }) => (a.origin === 'bogus' ? Promise.reject(new Error('refused')) : s.send(m as 'Storage.clearDataForOrigin', a as never)) };
            }
          : ((v: unknown) => (typeof v === 'function' ? v.bind(t) : v))(Reflect.get(t, k)),
    });
    await expect(clearUnsent(ctx, { origins: ['bogus', new URL(f.url('/')).origin, b2], atFirstFill: [], walls: [] })).rejects.toThrow('Some site storage was not cleared');
    // A live cross-site frame keeps its own copy (measured), so the page loads again without its writes.
    await p.route('**/*', (r) => r.fulfill({ body: r.request().url().endsWith('/s') ? `<iframe src='${b2}/s2'></iframe>` : '' , contentType: 'text/html' }));
    await p.reload();
    await wait(500);
    expect(await p.evaluate(() => localStorage.getItem('a'))).toBeNull();
    expect(await p.frames()[1].evaluate(() => localStorage.getItem('b'))).toBeNull();
    expect(await g.ctx.cookies()).toEqual([]);
  }), T);
  it('keeps a cookie unchanged since the first fill and one set during a wall; deletes changed and new ones', withRunner({}, {}, async ({ f, g }) => {
    const c = (name: string, value: string) => ({ name, value, domain: '127.0.0.1', path: '/' });
    await g.ctx.addCookies([c('same', '1'), c('changed', '2'), c('new', '3'), c('login', 'L2'), c('relogin', 'R3'), c('stash', 'S2')]);
    const pages = g.ctx.pages().length;
    await clearUnsent(g.ctx, {
      origins: [new URL(f.url('/')).origin],
      atFirstFill: [c('same', '1'), c('changed', '1'), c('login', 'L1'), c('relogin', 'R1'), c('stash', 'S1')],
      // relogin was set during the wall (R2) and rotated after it (R3): still the login (same name, domain, path). stash
      // changed after the first fill, before the wall, and the wall left it as it was: not a login.
      walls: [{ start: [c('login', 'L1'), c('relogin', 'R1'), c('stash', 'S2')], end: [c('login', 'L2'), c('relogin', 'R2'), c('stash', 'S2')] }],
    });
    expect(g.ctx.pages()).toHaveLength(pages); // its own page is closed
    expect((await g.ctx.cookies()).map((x) => x.name).sort()).toEqual(['login', 'relogin', 'same']);
  }), T);
  it('keeps changed cookies on the MyGreenhouse and LinkedIn login domains; deletes the lookalikes', withRunner({}, {}, async ({ g }) => {
    const keep = ['my.greenhouse.io', '.linkedin.com', 'www.linkedin.com', '.www.linkedin.com'];
    const drop = ['.greenhouse.io', 'job-boards.greenhouse.io', 'notlinkedin.com', '.notlinkedin.com'];
    const c = (domain: string) => ({ name: 'sid', value: 'S2', domain, path: '/' });
    await g.ctx.addCookies([...keep, ...drop].map(c));
    await clearUnsent(g.ctx, { origins: [], atFirstFill: [], walls: [] });
    expect((await g.ctx.cookies()).map((x) => x.domain).sort()).toEqual([...keep].sort());
  }), T);
  it('atFirstFill null (no fill): no cookie is deleted', withRunner({}, {}, async ({ g }) => {
    await g.ctx.addCookies([{ name: 'k', value: '1', domain: '127.0.0.1', path: '/' }]);
    await clearUnsent(g.ctx, { origins: [], atFirstFill: null, walls: [] });
    expect((await g.ctx.cookies()).map((x) => x.name)).toEqual(['k']);
  }), T);
});
