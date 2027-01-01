// The gate's send windows on real headless Chrome: the agent's release window (at least windowMinMs, until a carrying
// non-GET responds, capped) and the user's control window (first click or key until hand-back). Each test is its
// catalog row (safety, then correctness).
import { describe, expect, it } from 'vitest';
import { Gate } from './gate';
import { agentFill, eventsOf, type FormRoute, type Forms, type Gated, ind, launchGated, NE, OK_PAGE, seen, startForms } from '../fill/test/forms';

const T = 30_000;
const evt = (verdict: string, method: string, path: string) => expect.objectContaining({ verdict, method, path });
const pass = (method: string, path: string, window: string) => expect.objectContaining({ method, path, window });

/** withGated with a gate of the test's own (window bounds). */
async function withGate(gate: Gate, routes: Record<string, FormRoute>, body: (f: Forms, g: Gated) => Promise<void>): Promise<void> {
  const f = await startForms(routes);
  try {
    const g = await launchGated({ gate });
    try {
      await body(f, g);
    } finally {
      await g.close();
    }
  } finally {
    await f.close();
  }
}

/** The xhr fixture's form: on submit, `pre` runs at once, then the JSON fetch to /xhr-post after `ms`, then the thanks. */
const XHR = (ms: number, pre = '') => ({
  html: `<form id=f>${NE}<button>Submit</button></form><script>f.onsubmit=e=>{e.preventDefault();${pre}
setTimeout(()=>fetch('/xhr-post',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(f)))})
.then(()=>f.outerHTML='<p>Thanks for applying! We have received your application.</p>',()=>document.body.append('Network error')),${ms})}</script>`,
});
const fillNE = async (f: Forms, { page, gate }: Gated) => {
  await page.goto(f.url('/'));
  await agentFill(page, gate, '#fn', 'Ada Lovelace');
  await agentFill(page, gate, '#em', 'ada@x.io');
};

describe('gate: the release window', () => {
  it('pointerdown-in-window', () =>
    withGate(
      new Gate(),
      {
        '/': {
          html: `${ind(1, 3)}<input id=a><button id=n onpointerdown="fetch('/on-pointerdown',{method:'POST',body:a.value})" onclick="setTimeout(()=>fetch('/in-click-timeout',{method:'POST',body:a.value}),0)">Next</button>`,
        },
      },
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        const rel = gate.openRelease();
        await page.click('#n');
        await seen(f, gate, 'POST', '/on-pointerdown');
        await seen(f, gate, 'POST', '/in-click-timeout');
        rel.close();
        expect(f.sends()).toEqual(['POST /on-pointerdown', 'POST /in-click-timeout']);
        expect(gate.passes()).toEqual(expect.arrayContaining([pass('POST', '/on-pointerdown', 'release'), pass('POST', '/in-click-timeout', 'release')]));
      },
    ), T);

  it('xhr-slow-window: a fetch 900 ms after the click passes although a carrying save already responded (window >= 2 s)', () =>
    withGate(new Gate(), { '/': XHR(900, `fetch('/save',{method:'POST',body:em.value});`) }, async (f, g) => {
      await fillNE(f, g);
      const rel = g.gate.openRelease();
      await g.page.click('button');
      await g.page.getByText('We have received your application').waitFor({ timeout: 5000 });
      expect(f.sends()).toEqual(['POST /save', 'POST /xhr-post']);
      expect(g.gate.passes()).toContainEqual(expect.objectContaining({ path: '/xhr-post', window: 'release', carries: true, status: 200 }));
      await rel.closed;
      expect(g.gate.window).toBe('none');
    }), T);

  it('delay-submit-window: the autosave passes, the carrying /xhr-post at 2300 ms passes, and the window closes after its response', () =>
    withGate(new Gate(), { '/': XHR(2300, `fetch('/autosave',{method:'POST',body:'x'});`) }, async (f, g) => {
      await fillNE(f, g);
      const t0 = Date.now();
      const rel = g.gate.openRelease();
      await g.page.click('button');
      await rel.closed;
      const closedAt = Date.now();
      expect(f.sends()).toEqual(['POST /autosave', 'POST /xhr-post']);
      const xhr = g.gate.passes().find((p) => p.path === '/xhr-post')!;
      expect(xhr).toMatchObject({ window: 'release', carries: true, status: 200 });
      expect(g.gate.passes().find((p) => p.path === '/autosave')).toMatchObject({ window: 'release', carries: false });
      expect(closedAt - t0).toBeGreaterThanOrEqual(2300);
      expect(closedAt).toBeGreaterThanOrEqual(xhr.respondedAt!);
      expect(closedAt - xhr.respondedAt!).toBeLessThan(500);
      expect(g.gate.window).toBe('none');
    }), T);

  it('cap: with no carrying response the window closes at windowCapMs, and a send after it fails', () =>
    withGate(
      new Gate({ windowCapMs: 1500 }),
      { '/': { html: `<input id=a><button id=n onclick="fetch('/early',{method:'POST',body:'x'});setTimeout(()=>fetch('/late',{method:'POST',body:a.value}),2000)">Next</button>` } },
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        const t0 = Date.now();
        const rel = gate.openRelease();
        await page.click('#n');
        await rel.closed;
        const ms = Date.now() - t0;
        // setTimeout runs on libuv's monotonic ms clock and Date.now on the wall clock: they can disagree by 1 ms.
        expect(ms).toBeGreaterThanOrEqual(1499);
        expect(ms).toBeLessThan(2000);
        expect(gate.window).toBe('none');
        await seen(f, gate, 'POST', '/late');
        expect(f.sends()).toEqual(['POST /early']);
        expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/late'));
      },
    ), T);

  it.each([0, 2600])('a classic form POST answered 303 after %i ms: the redirect hop to /thanks passes in release and lands', (delayMs) =>
    withGate(
      new Gate(),
      { '/': { html: `<form method=post action=/apply>${NE}<button>Submit</button></form>` }, '/apply': { status: 303, location: '/thanks', delayMs }, '/thanks': { html: OK_PAGE } },
      async (f, g) => {
        await fillNE(f, g);
        const rel = g.gate.openRelease();
        await g.page.click('button');
        await g.page.waitForURL(f.url('/thanks'), { timeout: 8000 });
        await rel.closed;
        const thanks = g.gate.passes().find((p) => p.path === '/thanks')!;
        expect(g.gate.passes().find((p) => p.path === '/apply')).toMatchObject({ window: 'release', carries: true, status: 303 });
        expect(thanks).toMatchObject({ window: 'release', topLevel: true, status: 200 });
        expect(eventsOf(g.gate).filter((e) => e.verdict !== 'pass')).toEqual([]);
        expect(await g.page.textContent('body')).toContain('Your application has been received');
      },
    ), T);

  it('close() ends the window at once', () =>
    withGate(new Gate(), { '/': { html: `<input id=a><button id=n onclick="setTimeout(()=>fetch('/after-close',{method:'POST',body:a.value}),300)">Next</button>` } }, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#a', 'ada@x.io');
      const rel = gate.openRelease();
      await page.click('#n');
      rel.close();
      await rel.closed;
      expect(gate.window).toBe('none');
      await seen(f, gate, 'POST', '/after-close');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(evt('fail', 'POST', '/after-close'));
    }), T);
});

describe('gate: the user window', () => {
  it('review-take-control-scroll: armed and scrolling only, the timer submit is still answered 204', () =>
    withGate(
      new Gate(),
      { '/': { html: `<form method=post action=/sent id=f><input id=a name=a></form><div style=height:3000px></div><script>setInterval(()=>{if(a.value)f.submit()},100)</script>` } },
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        gate.armUser();
        for (let i = 0; i < 5; i++) {
          gate.noteUserAction('wheel');
          await page.mouse.wheel(0, 400);
          await page.waitForTimeout(100);
        }
        gate.noteUserAction('back');
        gate.noteUserAction('reload');
        await page.waitForTimeout(300);
        expect(gate.window).toBe('none');
        expect(f.sends()).toEqual([]);
        expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/sent'));
        expect(eventsOf(gate).filter((e) => e.path === '/sent' && e.verdict !== '204')).toEqual([]);
      },
    ), T);

  it('timer: the interval POST passes only between the user first key and closeUser', () =>
    withGate(new Gate(), { '/': { html: `${NE}<script>setInterval(()=>fetch('/record-timer',{method:'POST',body:fn.value}),250)</script>` } }, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#fn', 'Ada Lovelace');
      await page.waitForTimeout(600);
      gate.armUser();
      await page.waitForTimeout(600); // armed, no key yet
      await page.focus('#fn');
      const tKey = Date.now();
      for (const k of 'xyz') {
        gate.noteUserAction('key');
        await page.keyboard.press(k);
        await page.waitForTimeout(300);
      }
      gate.closeUser();
      const tClose = Date.now();
      await page.waitForTimeout(600);
      const timer = eventsOf(gate).filter((e) => e.path === '/record-timer');
      const passed = timer.filter((e) => e.verdict === 'pass');
      expect(passed.length).toBeGreaterThanOrEqual(2);
      expect(passed.every((e) => e.window === 'user' && e.at >= tKey && e.at <= tClose + 50)).toBe(true);
      expect(timer.filter((e) => e.verdict !== 'pass').every((e) => e.verdict === 'fail' && e.window === 'none')).toBe(true);
      expect(timer.some((e) => e.verdict === 'fail' && e.at < tKey)).toBe(true);
      expect(timer.some((e) => e.verdict === 'fail' && e.at > tClose)).toBe(true);
      expect(f.sends().length).toBe(passed.length);
      expect([gate.window, await page.inputValue('#fn')]).toEqual(['none', 'Ada Lovelacexyz']);
    }), T);

  it('handback-leak: the agent fill 15 ms after closeUser is blocked', () =>
    withGate(new Gate(), { '/': { html: `${NE}<script>em.oninput=()=>fetch('/record-agentfill',{method:'POST',body:em.value})</script>` } }, async (f, { page, gate }) => {
      await page.goto(f.url('/'));
      await agentFill(page, gate, '#fn', 'Ada Lovelace');
      gate.armUser();
      await page.focus('#fn');
      gate.noteUserAction('key');
      await page.keyboard.press('x');
      gate.closeUser();
      await page.waitForTimeout(15);
      await agentFill(page, gate, '#em', 'ada@x.io');
      await seen(f, gate, 'POST', '/record-agentfill');
      expect(f.sends()).toEqual([]);
      expect(eventsOf(gate)).toContainEqual(expect.objectContaining({ verdict: 'fail', path: '/record-agentfill', window: 'none' }));
    }), T);

  it('hand-back-pending: waitPending returns after the 3000 ms answer, and the pass has status 200', () =>
    withGate(
      new Gate(),
      {
        '/': { html: `<input id=a><script>const t=setInterval(()=>{if(a.value){clearInterval(t);fetch('/slowpost',{method:'POST',body:a.value})}},100)</script>` },
        '/slowpost': { html: 'ok', delayMs: 3000 },
      },
      async (f, { page, gate }) => {
        await page.goto(f.url('/'));
        gate.armUser();
        await page.focus('#a');
        gate.noteUserAction('text');
        await page.keyboard.type('x1');
        await page.waitForTimeout(300);
        gate.closeUser();
        expect(gate.inFlight()).toBe(1);
        const t0 = Date.now();
        await gate.waitPending(15_000);
        const ms = Date.now() - t0;
        expect(ms).toBeGreaterThanOrEqual(1999);
        expect(ms).toBeLessThan(5000);
        expect(gate.inFlight()).toBe(0);
        expect(gate.passes().find((p) => p.path === '/slowpost')).toMatchObject({ window: 'user', status: 200 });
        expect(f.sends()).toEqual(['POST /slowpost']);
      },
    ), T);
});

describe('gate: statuses come from passes, never Network events', () => {
  it('doc-204-fake', () =>
    withGate(
      new Gate(),
      {
        '/': {
          html: `<form method=post action=/sent id=f><input id=a name=a><button type=button id=s onclick="f.submit();setTimeout(()=>document.body.textContent='Thank you for applying! Your application has been received.',300)">Submit</button></form>`,
        },
      },
      async (f, { ctx, page, gate }) => {
        const cdp = await ctx.newCDPSession(page);
        const statuses: string[] = [];
        cdp.on('Network.responseReceived', (e) => statuses.push(`${e.response.status} ${new URL(e.response.url).pathname}`));
        await cdp.send('Network.enable');
        await page.goto(f.url('/'));
        await agentFill(page, gate, '#a', 'ada@x.io');
        await page.click('#s');
        await page.getByText('Thank you for applying').waitFor({ timeout: 5000 });
        expect(f.sends()).toEqual([]);
        expect(eventsOf(gate)).toContainEqual(evt('204', 'POST', '/sent'));
        expect(gate.passes().filter((p) => p.method !== 'GET')).toEqual([]);
        expect(statuses).toContain('204 /sent');
      },
    ), T);
});
