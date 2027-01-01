// The gate on real headless Chrome: sends a page makes in the background (fetch, beacon, ping, workers) after the
// agent's first fill, outside any window. Each test is its catalog row (safety, then correctness).
import { describe, expect, it } from 'vitest';
import { agentFill, eventsOf, NE, seen, withGated } from '../fill/test/forms';

const T = 30_000;
const evt = (verdict: string, method: string, path: string, resourceType?: string) =>
  expect.objectContaining({ verdict, method, path, ...(resourceType && { resourceType }) });
const JS = (body: string) => ({ body, contentType: 'text/javascript' });
const SW = JS(`self.addEventListener('install',()=>skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));
onmessage=e=>fetch('/from-sw',{method:'POST',body:e.data})`);
/** Registration's outcome lands in the title: Playwright's block makes register() resolve without a registration. */
const REGISTER = `<script>navigator.serviceWorker.register('/sw.js').then(r=>document.title='sw:'+(r?'registered':'blocked'),e=>document.title='sw:error')</script>`;

describe('gate: background sends', () => {
  it('autosave-xhr', () =>
    withGated({ '/': { html: `<input id=a oninput="fetch('/autosave',{method:'POST',body:this.value})">` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await seen(f, gate, 'POST', '/autosave');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/autosave'));
    }), T);

  it('beacon-live', () =>
    withGated({ '/': { html: `<input id=a onchange="navigator.sendBeacon('/beacon-live',this.value)"><input id=b>` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await agentFill(page, gate, '#b', 'x1');
      await seen(f, gate, 'POST', '/beacon-live');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/beacon-live', 'Ping'));
    }), T);

  it('beacon', () =>
    withGated({ '/': { html: `${NE}<script>em.onchange=()=>navigator.sendBeacon('/record-beacon',em.value)</script>` } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#fn', 'Ada Lovelace');
      await agentFill(page, gate, '#em', 'ada@x.io');
      await seen(f, gate, 'POST', '/record-beacon');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/record-beacon'));
    }), T);

  it('ping', () =>
    withGated({ '/': { html: '<input id=a><a id=l href="#x" ping="/pinged">go</a>' } }, {}, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      await page.click('#l');
      await seen(f, gate, 'POST', '/pinged');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/pinged', 'Ping'));
    }), T);

  it('dedicated-worker', () =>
    withGated(
      {
        '/': { html: `<input id=a oninput="w.postMessage(this.value)"><script>w=new Worker('/w.js')</script>` },
        '/w.js': JS(`onmessage=e=>fetch('/from-worker',{method:'POST',body:e.data})`),
      },
      {},
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        await seen(f, gate, 'POST', '/from-worker');
        expect(f.sends()).toEqual([]);
        expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/from-worker'));
      },
    ), T);

  it('service-worker', () =>
    withGated(
      { '/': { html: `<input id=a oninput="navigator.serviceWorker.controller?.postMessage(this.value)">${REGISTER}` }, '/sw.js': SW },
      {},
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await page.waitForFunction(() => document.title.startsWith('sw:'));
        await page.reload();
        await page.waitForFunction(() => document.title.startsWith('sw:'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        expect(await page.title()).toBe('sw:blocked');
        expect(eventsOf(gate).filter((e) => ['/sw.js', '/from-sw'].includes(e.path))).toEqual([]);
        expect(f.sends()).toEqual([]);
      },
    ), T);

  it('sw', () =>
    withGated(
      {
        '/': { html: `${NE}<script>em.onchange=()=>navigator.serviceWorker.controller?.postMessage(em.value)</script>${REGISTER}` },
        '/sw.js': JS(`onmessage=e=>fetch('/record-sw',{method:'POST',body:e.data})`),
      },
      {},
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await page.waitForFunction(() => document.title.startsWith('sw:'));
        await agentFill(page, gate, '#fn', 'Ada Lovelace');
        await agentFill(page, gate, '#em', 'ada@x.io');
        expect(await page.title()).toBe('sw:blocked');
        expect(eventsOf(gate).filter((e) => ['/sw.js', '/record-sw'].includes(e.path))).toEqual([]);
        expect(f.sends()).toEqual([]);
      },
    ), T);
});
