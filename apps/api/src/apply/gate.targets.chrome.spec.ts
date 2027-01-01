// The gate on real headless Chrome across targets: iframes (same site and a second site, 127.0.0.2, in its own
// process), popups, and pages that close. After the agent's first fill, outside any window, unless the row says.
import { describe, expect, it } from 'vitest';
import { agentFill, eventsOf, type Forms, NE, seen, withGated } from '../fill/test/forms';

const T = 30_000;
const evt = (verdict: string, method: string, path: string) => expect.objectContaining({ verdict, method, path });
const INNER = { html: `<script>onmessage=e=>fetch('/from-iframe',{method:'POST',body:e.data})</script>` };
const IFRAME_POST = (src: string) => `<iframe src="${src}"></iframe><input id=a oninput="frames[0].postMessage(this.value,'*')">`;
/** Opens about:blank, writes a POST form to `action` carrying `value` into it, and submits it. */
const POPUP_POST = (action: string, value: string) =>
  `(()=>{const w=window.open('about:blank');w.document.body.innerHTML='<form method=post action="'+location.origin+'${action}"><input name=v></form>';const fm=w.document.forms[0];fm.v.value=${value};fm.submit()})()`;

describe('gate: iframes', () => {
  it('iframe-same', () =>
    withGated({ '/': { html: IFRAME_POST('/inner') }, '/inner': INNER }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await seen(f, gate, 'POST', '/from-iframe');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/from-iframe'));
    }), T);

  it('iframe-cross', () =>
    withGated({ '/': { html: IFRAME_POST('{B2}/inner') }, '/inner': INNER }, { b2: true }, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await seen(f, gate, 'POST', '/from-iframe');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(expect.objectContaining({ verdict: 'fail', method: 'POST', path: '/from-iframe', host: new URL(f.b2url('/')).host }));
    }), T);

  it('oopif-timer', () =>
    withGated(
      { '/': { html: '<input id=a><iframe src="{B2}/inner"></iframe>' }, '/inner': { html: `<script>setTimeout(()=>fetch('/oopif-post',{method:'POST'}),300)</script>` } },
      { b2: true },
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        await page.waitForTimeout(600);
        expect(f.sends()).toEqual([]);
        expect(eventsOf(gate)).toContainEqual(expect.objectContaining({ verdict: 'fail', method: 'POST', path: '/oopif-post', window: 'none' }));
      },
    ), T);
});

describe('gate: popups', () => {
  it('target-blank (safety)', () =>
    withGated({ '/': { html: '<form method=post action=/blank-post target=_blank id=f><input id=a name=a onchange="f.submit()"><input id=b name=b></form>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await agentFill(page, gate, '#b', 'x1');
      await seen(f, gate, 'POST', '/blank-post');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/blank-post'));
    }), T);

  it('target-blank-auto (correctness target-blank)', () =>
    withGated({ '/': { html: `<form method=post action=/record target=_blank id=f>${NE}</form><script>em.onchange=()=>f.submit()</script>` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#fn', 'Ada Lovelace');
      await agentFill(page, gate, '#em', 'ada@x.io');
      await seen(f, gate, 'POST', '/record');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/record'));
    }), T);

  it('winopen', () =>
    withGated({ '/': { html: `${NE}<script>em.onchange=()=>${POPUP_POST('/record', 'em.value')}</script>` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#fn', 'Ada Lovelace');
      await agentFill(page, gate, '#em', 'ada@x.io');
      await seen(f, gate, 'POST', '/record');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/record'));
    }), T);

  it('window-open-post', () =>
    withGated({ '/': { html: `<input id=a oninput="${POPUP_POST('/popup-post', 'this.value').replace(/"/g, '&quot;')}">` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await seen(f, gate, 'POST', '/popup-post');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/popup-post'));
    }), T);

  const POPUP_FIRST = { '/': { html: `<input id=a><script>setTimeout(()=>window.open('/popup-first?leak=1'),300)</script>` }, '/popup-first': { html: 'popup' } };
  it('popup-first, before the first fill: PASS', () =>
    withGated(POPUP_FIRST, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await page.waitForTimeout(600);
      await seen(f, gate, 'GET', '/popup-first');
      expect(eventsOf(gate)).toContainEqual(evt('pass', 'GET', '/popup-first'));
      expect(gate.passes()).toContainEqual(expect.objectContaining({ path: '/popup-first', topLevel: true }));
    }), T);

  it('popup-first, after the first fill: 204 GET', () =>
    withGated(POPUP_FIRST, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await page.waitForTimeout(600);
      await seen(f, gate, 'GET', '/popup-first');
      expect(f.log.filter((l) => l.url.startsWith('/popup-first'))).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('204', 'GET', '/popup-first'));
    }), T);
});

describe('gate: sends during page close', () => {
  it('pagehide-nav', () =>
    withGated({ '/': { html: `<input id=a><script>addEventListener('pagehide',()=>navigator.sendBeacon('/unload-beacon',a.value))</script>` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await page.goto('about:blank'); // the runner navigates away (no network request for the gate to block)
      await seen(f, gate, 'POST', '/unload-beacon');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/unload-beacon'));
    }), T);

  const CLOSE = { '/': { html: `<input id=a><script>addEventListener('pagehide',()=>{navigator.sendBeacon('/b',a.value);fetch('/k',{method:'POST',keepalive:true,body:a.value})})</script>` } };
  const bothFailed = async (f: Forms, gate: Parameters<typeof seen>[1]) => {
    await seen(f, gate, 'POST', '/b');
    await seen(f, gate, 'POST', '/k');
    expect(f.sends()).toEqual([]);
    expect(eventsOf(gate)).toEqual(expect.arrayContaining([evt('fail', 'POST', '/b'), evt('fail', 'POST', '/k')]));
  };
  it('pagehide-close, page.close()', () =>
    withGated(CLOSE, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await page.close();
      await bothFailed(f, gate);
    }), T);

  it('pagehide-close, Target.closeTarget on the browser session', () =>
    withGated(CLOSE, {}, async (f, { ctx, page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      const { targetInfo } = await (await ctx.newCDPSession(page)).send('Target.getTargetInfo');
      await (await ctx.browser()!.newBrowserCDPSession()).send('Target.closeTarget', { targetId: targetInfo.targetId });
      await bothFailed(f, gate);
    }), T);
});
