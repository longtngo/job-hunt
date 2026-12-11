// The Greenhouse sign-in on the real apply browser, the real apply service and gate, and a local fixture login page
// (I9, I12, I20; the apply browser is offline under vitest, so the start page and the self URL are injected).
import type { Cookie } from 'playwright';
import { describe, expect, it } from 'vitest';
import { applyBrowserFor } from '../apply/apply-browser';
import { ApplyService } from '../apply/apply.service';
import { Gate } from '../apply/gate';
import { SavedAnswers } from '../apply/saved-answers';
import { fakeModels } from '../ai/models';
import { type Fixture, makeFixture } from '../jobs/test-helpers';
import { ProfileService } from '../profile/profile.service';
import { LinkedinLane } from '../reader/linkedin-lane';
import { startForms, wait } from '../apply/test/forms';
import { GreenhouseViewer, selfCheck } from './greenhouse-viewer';
import { IntegrationsService } from './integrations.service';

const T = 120_000;
const json = (status: number, body: string) => ({ status, body, contentType: 'application/json' });
/** A login page whose form POSTs; the answer sets the session cookie the self endpoint then accepts. */
const LOGIN = `<!doctype html><style>input,button{position:absolute;left:10px;width:300px;height:30px}</style>
<form method=post action=/sign_in_post><input name=user style="top:10px"><button type=submit style="top:60px">Sign in</button></form>`;
const ROUTES = {
  '/users/sign_in': { html: LOGIN },
  '/sign_in_post': () => ({ html: '<p>signed in</p>', headers: { 'set-cookie': 'sid=1; Path=/' } }),
  '/self/session': (q: { headers: { cookie?: string } }) => (q.headers.cookie?.includes('sid=1') ? json(200, '{"id":1}') : json(401, '{}')),
  '/self/401': json(401, '{}'),
  '/self/406': json(406, ''),
  '/self/500': json(500, '{"id":1}'),
  '/self/302': { status: 302, location: '/self/session', html: '' },
  '/self/html': { html: '<p>please sign in</p>' },
  '/self/null': json(200, 'null'),
  '/self/slow': { hang: true },
};

function setup(f: Fixture, forms: Awaited<ReturnType<typeof startForms>>) {
  const gate = new Gate();
  const browser = applyBrowserFor({ home: f.home, fakeReader: true }, gate, { userAgent: async () => 'Mozilla/5.0 Chrome/150' });
  const profile = new ProfileService(f.handle, {} as never, f.home);
  const apply = new ApplyService(f.handle, f.svc, profile, new SavedAnswers(f.handle), browser, gate, fakeModels(), Date.now, { cfg: { home: f.home, port: 3430, fakeReader: true } });
  const host = new URL(forms.url('/')).hostname;
  const viewer = new GreenhouseViewer(apply, gate, profile, { start: forms.url('/users/sign_in'), selfUrl: forms.url('/self/session'), hosts: [host] });
  return { gate, browser, profile, apply, viewer };
}
async function until(ok: () => boolean | Promise<boolean>, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error(`${what} not reached`);
    await wait(50);
  }
}
const drained = (apply: ApplyService) => until(() => !apply.loginGuard().busy, 'chores drained');

describe('the Greenhouse sign-in on the apply browser', () => {
  it('I12/I20: the form POST reaches the server in the user window, the login is stored, and the window closes when the view ends', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { gate, browser, profile, apply, viewer } = setup(f, forms);
    try {
      profile.addGreenhouse();
      viewer.start();
      await until(() => viewer.state === 'open', 'view open');
      expect(gate.window).toBe('none'); // armed, not yet open: the user's first click opens it
      await viewer.input({ type: 'click', x: 50, y: 25, clickCount: 1 });
      expect(gate.window).toBe('user');
      await viewer.input({ type: 'text', text: 'ada' });
      await viewer.input({ type: 'click', x: 50, y: 75, clickCount: 1 });
      await until(() => viewer.state === 'none', 'view ended');
      expect(forms.log.filter((l) => l.method === 'POST').map((l) => `${l.url} ${l.body}`)).toEqual(['/sign_in_post user=ada']);
      expect(await viewer.frame(0)).toMatchObject({ state: 'logged-in' });
      expect(profile.greenhouse().login.state).toBe('ok');
      // The view reads as ended before its page is closed; onEnd (the window) and the lane release follow, in that order.
      await drained(apply);
      expect(gate.window).toBe('none');
      // After the view: a page's POST is failed again, and never reaches the server.
      const page = await (await apply.context()).newPage();
      await page.goto(forms.url('/users/sign_in'));
      const posts = forms.log.filter((l) => l.method === 'POST').length;
      const outcome = await page.evaluate(() => fetch('/sign_in_post', { method: 'POST', body: 'late=1' }).then(() => 'sent', () => 'failed'));
      expect(outcome).toBe('failed');
      expect(forms.log.filter((l) => l.method === 'POST')).toHaveLength(posts);
    } finally {
      await viewer.close('shutdown');
      apply.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('a self check that does not answer is never joined by another: one request in flight across several 2 s polls', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { gate, browser, profile, apply } = setup(f, forms);
    const viewer = new GreenhouseViewer(apply, gate, profile, { start: forms.url('/users/sign_in'), selfUrl: forms.url('/self/slow'), hosts: [new URL(forms.url('/')).hostname] });
    try {
      profile.addGreenhouse();
      viewer.start();
      await until(() => viewer.state === 'open', 'view open');
      await until(() => forms.log.some((l) => l.url === '/self/slow'), 'the first check');
      await wait(6500); // three more polls, all inside the 10 s the first check may take
      expect(forms.log.filter((l) => l.url === '/self/slow')).toHaveLength(1);
      expect(viewer.state).toBe('open');
    } finally {
      await viewer.close('shutdown');
      apply.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('the view page cannot leave the allowed hosts: a hop to another host is blocked by the guard', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, profile, apply, viewer } = setup(f, forms);
    try {
      profile.addGreenhouse();
      viewer.start();
      await until(() => viewer.state === 'open', 'view open');
      const view = (await apply.context()).pages().find((p) => p.url().includes('/users/sign_in'));
      if (!view) throw new Error('no view page');
      // The offline Chrome resolves only 127.0.0.1, so an unguarded hop ends ERR_NAME_NOT_RESOLVED; the guard blocks it first.
      const other = new URL(forms.url('/leak'));
      other.hostname = '127.0.0.2';
      await expect(view.goto(other.href)).rejects.toThrow('ERR_BLOCKED_BY_CLIENT');
      // The same hop to an allowed name does arrive: the arm can see a leak.
      await view.goto(forms.url('/leak')).catch(() => undefined);
      expect(forms.log.filter((l) => l.url === '/leak')).toHaveLength(1);
    } finally {
      await viewer.close('shutdown');
      apply.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('the signed-in check classifies positively: 200 JSON ok (with the context cookies), 401 none, everything else an error', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, apply } = setup(f, forms);
    try {
      const ctx = await apply.context();
      const at = (p: string) => selfCheck(ctx, forms.url(p));
      // Two arms on one URL: the cookie is what separates ok from none.
      expect(await at('/self/session')).toBe('none');
      await ctx.addCookies([{ name: 'sid', value: '1', url: forms.url('/') }]);
      expect(await at('/self/session')).toBe('ok');
      expect(await at('/self/401')).toBe('none');
      for (const p of ['/self/302', '/self/406', '/self/500', '/self/html', '/self/null']) expect([p, await at(p)]).toEqual([p, 'error']);
      // Nothing listens: a network error.
      const closed = new URL(forms.url('/self/session'));
      await forms.close();
      expect(await selfCheck(ctx, `${closed.origin}/self/session`)).toBe('error');
    } finally {
      apply.onModuleDestroy();
      await browser.close();
      f.cleanup();
    }
  }, T);

  it('a self request that never answers is an error at its 10 s bound, not a hang', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, apply } = setup(f, forms);
    try {
      const ctx = await apply.context();
      const t0 = Date.now();
      expect(await selfCheck(ctx, forms.url('/self/slow'))).toBe('error');
      const took = Date.now() - t0;
      expect(took).toBeGreaterThanOrEqual(9_500);
      expect(took).toBeLessThan(13_000);
    } finally {
      apply.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('I9: Log out deletes only the my.greenhouse.io cookies (a same-named cookie elsewhere, a suffix or subdomain, LinkedIn and the fixture site stay), even after a reset carried them', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, profile, apply, viewer } = setup(f, forms);
    const svc = new IntegrationsService(profile, new LinkedinLane(), {} as never, { read: async () => ({ text: '' }) }, { state: 'none' } as never, apply, viewer);
    try {
      profile.addGreenhouse();
      profile.setGreenhouse('ok');
      const cookie = (name: string, domain: string): Cookie => ({ name, value: 'v', domain, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' });
      const mine = [cookie('_gh', 'my.greenhouse.io'), cookie('_gh_2', 'my.greenhouse.io')];
      const others = [cookie('li_at', '.linkedin.com'), cookie('_gh', '.greenhouse.io'), cookie('_gh', 'job-boards.greenhouse.io'), cookie('_gh', 'xmy.greenhouse.io'), cookie('_gh', 'sub.my.greenhouse.io'), cookie('_gh', 'my.greenhouse.io.example'), cookie('sid', '127.0.0.1')];
      const ctx = await apply.context();
      await ctx.addCookies([...mine, ...others]);
      // A hold and release resets the browser: the session cookies ride in the service's carry and come back on the next context.
      (await apply.loginGuard().acquire('prime', new AbortController().signal))();
      await drained(apply);
      await svc.greenhouseLogout();
      await drained(apply);
      const left = (await (await apply.context()).cookies()).map((c) => `${c.name}@${c.domain}`).sort();
      expect(left).toEqual(others.map((c) => `${c.name}@${c.domain}`).sort());
      expect(profile.greenhouse().login.state).toBe('none');
    } finally {
      svc.onModuleDestroy();
      apply.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);
});
