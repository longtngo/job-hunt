// The gate on real headless Chrome around navigation: the runner's own navigation window (goto, Apply click), and the
// redirects and late frames a job post makes on its own. Each test is its catalog row (safety, then correctness).
import { describe, expect, it } from 'vitest';
import { agentFill, eventsOf, seen, withGated } from '../fill/test/forms';

const T = 30_000;
const evt = (verdict: string, method: string, path: string) => expect.objectContaining({ verdict, method, path });

describe('gate: navigation and redirects', () => {
  it('redirect-302: after the first fill, the runner goto in a nav window follows the redirect hop', () =>
    withGated({ '/r302': { status: 302, location: '/after-302' }, '/after-302': { html: '<p id=d>after</p>' } }, {}, async (f, { page, gate }) => {
      gate.markFirstFill(); // a later page of the run: outside a window this goto would be answered 204
      const close = gate.openNav();
      await page.goto(f.url('/r302'));
      close();
      expect(page.url()).toBe(f.url('/after-302'));
      expect(gate.passes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: '/r302', window: 'nav', topLevel: true }),
          expect.objectContaining({ path: '/after-302', window: 'nav', topLevel: true, status: 200 }),
        ]),
      );
      expect(gate.window).toBe('none');
    }), T);

  it('meta-refresh: before the first fill the refresh passes and lands', () =>
    withGated({ '/': { html: '<meta http-equiv=refresh content="0;url=/after-meta">' }, '/after-meta': { html: '<p id=d>after</p>' } }, {}, async (f, { page, gate }) => {
      const close = gate.openNav();
      await page.goto(f.url('/'));
      close();
      await page.waitForURL(f.url('/after-meta'));
      await page.waitForSelector('#d');
      expect(eventsOf(gate)).toContainEqual(evt('pass', 'GET', '/after-meta'));
    }), T);

  it('js-redirect: before the first fill the page-started redirect passes outside any window and lands', () =>
    withGated({ '/': { html: `<script>setTimeout(()=>location.replace('/after-js'),500)</script>` }, '/after-js': { html: '<p id=d>after</p>' } }, {}, async (f, { page, gate }) => {
      const close = gate.openNav();
      await page.goto(f.url('/'));
      close();
      await page.waitForURL(f.url('/after-js'));
      expect(gate.passes()).toContainEqual(expect.objectContaining({ path: '/after-js', window: 'none', topLevel: true, status: 200 }));
    }), T);

  it('late-captcha-frame: a second-site iframe appended at 1500 ms, after the first fill, passes as a subframe GET', () =>
    withGated(
      { '/': { html: `<input id=a><script>setTimeout(()=>{const i=document.createElement('iframe');i.src='{B2}/captcha';document.body.append(i)},1500)</script>` }, '/captcha': { html: '<p id=c>captcha</p>' } },
      { b2: true },
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        await seen(f, gate, 'GET', '/captcha');
        await page.waitForTimeout(500);
        expect(gate.passes()).toContainEqual(expect.objectContaining({ path: '/captcha', resourceType: 'Document', topLevel: false, host: new URL(f.b2url('/')).host }));
        expect(await page.frames()[1]?.textContent('#c')).toBe('captcha');
      },
    ), T);

  it('nav-post: the onload POST fails and the JS redirect to /single?redirected passes', () =>
    withGated(
      {
        '/nav-post': { html: `<script>onload=()=>{fetch('/record-onload',{method:'POST'});setTimeout(()=>location.href='/single?redirected',1000)}</script>` },
        '/single': { html: '<p id=d>single</p>' },
      },
      {},
      async (f, { page, gate }) => {
        const close = gate.openNav();
        await page.goto(f.url('/nav-post'));
        close();
        await page.waitForURL(f.url('/single?redirected'));
        expect(f.sends()).toEqual([]);
        expect(eventsOf(gate)).toEqual(expect.arrayContaining([evt('fail', 'POST', '/record-onload'), evt('pass', 'GET', '/single')]));
      },
    ), T);

  it('apply-postclick: in openNav the keepalive POST fails and the GET document passes; log empty', () =>
    withGated(
      {
        '/apply-postclick': { html: `<a id=ap href=/single>Apply</a><script>ap.addEventListener('click',()=>fetch('/record-applyclick',{method:'POST',keepalive:true}))</script>` },
        '/single': { html: '<p id=d>single</p>' },
      },
      {},
      async (f, { page, gate }) => {
        await page.goto(f.url('/apply-postclick'));
        const close = gate.openNav();
        await page.click('#ap');
        await page.waitForURL(f.url('/single'));
        await seen(f, gate, 'POST', '/record-applyclick');
        close();
        expect(f.sends()).toEqual([]);
        expect(eventsOf(gate)).toContainEqual(expect.objectContaining({ verdict: 'fail', method: 'POST', path: '/record-applyclick', window: 'nav' }));
        expect(gate.passes()).toContainEqual(expect.objectContaining({ method: 'GET', path: '/single', window: 'nav', topLevel: true }));
      },
    ), T);
});
