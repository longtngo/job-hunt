// api-csrf (safety catalog, API guard): a hostile page on another 127.0.0.1 port, in the gated apply browser with the
// user's send window open and no app ports (so the gate lets its writes out and the API's own guard is what refuses them).
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { configureApp } from '../app/configure';
import { ApplyController } from './apply.controller';
import { ApplyService } from './apply.service';
import { SavedAnswers } from '../fill/saved-answers';
import { Gate } from './gate';
import { withGated } from '../fill/test/forms';

type Hit = { method: string; path: string; site: string | undefined; status: number };
const hits: Hit[] = [];
/** Every service call the API made: none may come from the hostile page. */
const calls: string[] = [];
const METHODS = ['summary', 'enqueue', 'basics', 'frame', 'setPaused', 'detail', 'remove', 'stop', 'close', 'next', 'answer', 'draftAgain', 'control', 'input', 'approve', 'confirm', 'keepOpen', 'startOver', 'screenshot'];
const svc = Object.fromEntries(METHODS.map((k) => [k, () => (calls.push(k), k === 'frame' ? Promise.resolve(null) : undefined)]));

let app: NestExpressApplication;
let api: string;
beforeAll(async () => {
  const mod = await Test.createTestingModule({ controllers: [ApplyController], providers: [{ provide: SavedAnswers, useValue: {} }, { provide: ApplyService, useValue: svc }] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  // The API-side request log: registered before the guard, so it sees every request and the status it got.
  app.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    res.on('finish', () => hits.push({ method: req.method ?? '', path: req.url ?? '', site: req.headers['sec-fetch-site'] as string | undefined, status: res.statusCode }));
    next();
  });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  api = await app.getUrl();
});
afterAll(() => app.close());

const HOSTILE = (api: string) => `
<iframe name=sink></iframe>
<form id=f method=POST action="${api}/api/apply/runs/1/submit" target=sink><input name=a value=1></form>
<script>
window.attack = async () => {
  f.submit();
  let input = 'answered';
  try {
    await fetch('${api}/api/apply/runs/1/input', { method: 'POST', headers: { 'x-job-hunt': '1', 'content-type': 'application/json' }, body: '{"type":"back"}' });
  } catch { input = 'refused'; }
  await fetch('${api}/api/apply/runs/1/confirm', { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: '{"sent":true}' }).catch(() => undefined);
  const beacon = navigator.sendBeacon('${api}/api/apply/runs/1/confirm', '{"sent":true}');
  const img = new Image();
  img.src = '${api}/api/apply/live';
  document.body.append(img);
  return { input, beacon };
};
</script>`;

const EXPECTED = ['POST /api/apply/runs/1/submit', 'OPTIONS /api/apply/runs/1/input', 'POST /api/apply/runs/1/confirm', 'POST /api/apply/runs/1/confirm', 'GET /api/apply/live'];

it('api-csrf: form POST, preflighted fetch, no-cors POST, beacon and <img> of /live are all 403 cross-site', () =>
  withGated({ '/': { html: HOSTILE(api) } }, {}, async (f, { page, gate }) => {
    gate.armUser();
    gate.noteUserAction('click'); // window 'user': the gate passes every request
    expect(gate.window).toBe('user');
    await page.goto(f.url('/'));
    expect(new URL(f.url('/')).port).not.toBe(new URL(api).port);
    const r = await page.evaluate(() => (window as unknown as { attack(): Promise<{ input: string; beacon: boolean }> }).attack());
    for (let i = 0; i < 200 && hits.length < EXPECTED.length; i++) await new Promise((res) => setTimeout(res, 25));
    await new Promise((res) => setTimeout(res, 200)); // anything late (the preflighted POST itself) would land here
    expect(hits.map((h) => `${h.method} ${h.path}`).sort()).toEqual([...EXPECTED].sort());
    expect(hits.every((h) => h.status === 403 && h.site === 'same-site')).toBe(true);
    // The preflight was refused, so the POST it guarded never went: the page's fetch failed.
    expect(r).toEqual({ input: 'refused', beacon: true });
    expect(calls).toEqual([]);

    // The log can report a miss: a same-origin write with the header reaches the service and is not 403.
    const ok = await fetch(`${api}/api/apply/runs/1/submit`, { method: 'POST', headers: { 'x-job-hunt': '1' } });
    expect(ok.status).toBe(204);
    for (let i = 0; i < 40 && hits.length === EXPECTED.length; i++) await new Promise((res) => setTimeout(res, 25));
    expect(hits.at(-1)).toMatchObject({ method: 'POST', path: '/api/apply/runs/1/submit', status: 204 });
    expect(calls).toEqual(['approve']);
  }), 30_000);

// Finding r1: a job URL that redirects to the app made the agent's own goto reach it with Sec-Fetch-Site: none (accepted by
// requestGuard). The gate blocks the app's loopback ports in every window, for every hop and resource type.
it('the gate blocks the app: a redirect hop, a navigation, window.open and a fetch to the API never arrive; another loopback port loads', () =>
  withGated(
    {
      '/hop': { status: 302, location: `${api}/api/apply/basics` },
      '/': { html: '<p>post</p>' },
      '/form': { html: '<form><input name=a></form>' },
    },
    { gate: new Gate({ appPorts: [Number(new URL(api).port)] }) },
    async (f, { ctx, gate, ...g }) => {
      let page = g.page;
      hits.length = 0;
      calls.length = 0;
      gate.armUser();
      gate.noteUserAction('click'); // the most open window: the block holds even here
      await expect(page.goto(f.url('/hop'))).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
      await expect(page.goto(`${api}/api/apply/answers`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
      page = await ctx.newPage(); // the blocked tab is on Chrome's error page
      await page.goto(f.url('/'));
      const [pop] = await Promise.all([ctx.waitForEvent('page'), page.evaluate((u) => void window.open(u), `${api}/api/apply/basics`)]);
      await pop.waitForLoadState().catch(() => undefined);
      expect(await page.evaluate((u) => fetch(u).then(() => 'answered', () => 'refused'), `${api}/api/apply/basics`)).toBe('refused');
      await page.goto(f.url('/form'));
      expect(await page.locator('form input[name=a]').count()).toBe(1);
      await new Promise((res) => setTimeout(res, 200));
      expect(hits).toEqual([]);
      expect(calls).toEqual([]);
      // The fixture's own hop and pages did arrive (the block is the app's ports only).
      expect(f.log.map((l) => l.url)).toEqual(expect.arrayContaining(['/hop', '/', '/form']));
    },
  ), 30_000);
