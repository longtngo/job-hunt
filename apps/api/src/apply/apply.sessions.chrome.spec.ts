// Final review S2 (probe p7): Chrome's session files keep form values and POST bodies. On real headless Chrome through the
// real apply browser and service: after a run ends, and after a crash and restart, no file of the apply profile holds the
// value; a sign-in cookie still reaches the next run.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { fakeModels } from '../ai/models';
import { profile } from '../db/schema';
import { type Fixture, makeFixture } from '../jobs/test-helpers';
import { ProfileService } from '../profile/profile.service';
import { applyBrowserFor } from './apply-browser';
import { ApplyService } from './apply.service';
import { Gate } from './gate';
import { ApplyRunner } from './runner';
import { SavedAnswers } from './saved-answers';
import { NE, OK_PAGE, startForms } from './test/forms';
import { TIMING } from './test/host';

const T = 120_000;
const SSN = 'SSN-123-45-6789';
const ROUTES = {
  // The form page sets a session cookie: it stands in for a login the user made.
  '/a5': { html: `<form method=post action=/done>${NE}<label for=ssn>Social Security Number</label><input id=ssn name=ssn required><button type=submit>Submit application</button></form>`, headers: { 'set-cookie': 'sess=LOGGEDIN; Path=/' } },
  '/done': { html: OK_PAGE },
  // Two pages: page 1's POST (the SSN) is in the tab's history while page 2 waits for review.
  '/m': { html: `<form method=post action=/step2>${NE}<label for=ssn>Social Security Number</label><input id=ssn name=ssn required><button type=submit>Next</button></form>` },
  '/step2': { html: '<form method=post action=/done><label for=ph>Phone</label><input id=ph name=ph type=tel><button type=submit>Submit application</button></form>' },
  // No confirmation phrase: the run ends at confirm. Its page keeps local storage.
  '/cx': { html: `<form method=post action=/cx-done>${NE}<button type=submit>Submit application</button></form><script>localStorage.x = '1'</script>` },
  '/cx-done': { html: '<p>Got it.</p>' },
  '/ls': { html: "<h1>Check</h1><script>new Image().src = '/res?ls=' + encodeURIComponent(JSON.stringify(Object.assign({}, localStorage)))</script>" },
  '/k': { html: "<h1>Check</h1><script>new Image().src = '/res?c=' + encodeURIComponent(document.cookie)</script>" },
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`${what} not reached`);
    await wait(50);
  }
}
/** Every file under `dir` holding `v` (UTF-8 or UTF-16). */
function holding(dir: string, v: string): string[] {
  const hits: string[] = [];
  const needles = [Buffer.from(v, 'utf8'), Buffer.from(v, 'utf16le')];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      let s;
      try {
        s = statSync(p);
      } catch {
        continue; // a Singleton* link to a gone process
      }
      if (s.isDirectory()) walk(p);
      else if (s.isFile() && needles.some((x) => readFileSync(p).includes(x))) hits.push(p.slice(dir.length));
    }
  };
  walk(dir);
  return hits;
}

function setup(f: Fixture) {
  const gate = new Gate();
  const browser = applyBrowserFor({ home: f.home, fakeReader: true }, gate, { userAgent: async () => 'Mozilla/5.0 Chrome/150' });
  const service = () =>
    new ApplyService(f.handle, f.svc, new ProfileService(f.handle, {} as never, f.home), new SavedAnswers(f.handle), browser, gate, fakeModels(), Date.now, {
      cfg: { home: f.home, port: 3430, fakeReader: true },
      runner: (o) => new ApplyRunner({ ...o, timing: TIMING }),
    });
  f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Ada Lovelace', email: 'ada@x.io' }), applyStop: 'never' }).where(eq(profile.id, 1)).run();
  return { browser, service };
}
const jobAt = (f: Fixture, url: string) => {
  const id = f.svc.create([url], false).created[0].id;
  f.svc.markIngested(id);
  return id;
};
/** Answers the SSN question; resolves at review. */
async function toReview(svc: ApplyService, run: number): Promise<void> {
  await until(() => svc.detail(run).questions.length > 0, 'the SSN question');
  const q = svc.detail(run).questions[0];
  svc.answer(run, { fieldId: q.fieldId, value: SSN });
  await until(() => svc.detail(run).state === 'review', 'review');
}

describe('S2: the apply profile keeps no form value on disk', () => {
  it('after a run ends (submitted, a next run, then Chrome shut down): no file holds the SSN; the sign-in cookie reaches the next run', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, service } = setup(f);
    const svc = service();
    const idle = () => until(() => (svc as unknown as { chores: number }).chores === 0 && !svc.summary().now, 'a free slot');
    try {
      svc.onModuleInit();
      const one = svc.enqueue([jobAt(f, forms.url('/a5'))]).queued[0].runId;
      await toReview(svc, one);
      svc.approve(one);
      await until(() => svc.detail(one).state === 'submitted', 'submitted');
      expect(forms.log.find((l) => l.method === 'POST')?.body).toContain(SSN); // it went
      await idle();
      const two = svc.enqueue([jobAt(f, forms.url('/k'))]).queued[0].runId;
      await until(() => forms.log.some((l) => l.url.startsWith('/res')), 'the next run\'s cookie report');
      expect(forms.log.find((l) => l.url.startsWith('/res'))?.url).toBe(`/res?c=${encodeURIComponent('sess=LOGGEDIN')}`);
      await until(() => svc.detail(two).state === 'stopped', 'stopped no-apply');
      await svc.stop(two);
      await idle();
      await browser.close(); // the app shuts down: Chrome writes what it still holds
      expect(holding(join(f.home, 'apply-profile'), SSN)).toEqual([]);
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('R1: right after submitted, with no later run, no file of the profile holds the SSN and Chrome is gone', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, service } = setup(f);
    const svc = service();
    const dir = join(f.home, 'apply-profile');
    try {
      svc.onModuleInit();
      const one = svc.enqueue([jobAt(f, forms.url('/a5'))]).queued[0].runId;
      await toReview(svc, one);
      svc.approve(one);
      await until(() => svc.detail(one).state === 'submitted', 'submitted');
      expect(forms.log.find((l) => l.method === 'POST')?.body).toContain(SSN); // it went
      await until(() => (svc as unknown as { chores: number }).chores === 0, 'the end chores');
      for (let i = 0; i < 40; i++) {
        expect(holding(dir, SSN)).toEqual([]); // Chrome writes its session file seconds after the send: watch for it
        await wait(100);
      }
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('after a crash mid-run (page 1 sent, page 2 at review) and a restart: no file holds the SSN', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, service } = setup(f);
    const svc = service();
    try {
      svc.onModuleInit();
      const run = svc.enqueue([jobAt(f, forms.url('/m'))]).queued[0].runId;
      await toReview(svc, run);
      svc.approve(run); // the first application to the employer is reviewed on every page
      await until(() => svc.detail(run).review?.page === 2, 'page 2 at review');
      svc.onModuleDestroy(); // the API dies; Chrome exits with the tab open
      await browser.close();
      const dir = join(f.home, 'apply-profile');
      expect(holding(dir, SSN).some((p) => p.includes('Sessions'))).toBe(true); // the probe finds it where it was left
      const after = service();
      after.boot();
      expect(after.detail(run)).toMatchObject({ state: 'closed', reason: 'restart' });
      expect(holding(dir, SSN)).toEqual([]);
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);

  it('guard: a No at confirm still clears site storage once Chrome was closed at confirm (the clear runs on a new context)', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, service } = setup(f);
    const svc = service();
    const idle = () => until(() => (svc as unknown as { chores: number }).chores === 0 && !svc.summary().now, 'a free slot');
    try {
      svc.onModuleInit();
      const one = svc.enqueue([jobAt(f, forms.url('/cx'))]).queued[0].runId;
      await until(() => svc.detail(one).state === 'review', 'review');
      svc.approve(one);
      await until(() => svc.detail(one).state === 'confirm', 'confirm');
      await idle();
      svc.confirm(one, false);
      await idle();
      svc.enqueue([jobAt(f, forms.url('/ls'))]);
      await until(() => forms.log.some((l) => l.url.startsWith('/res?ls')), 'the storage report');
      expect(forms.log.find((l) => l.url.startsWith('/res?ls'))?.url).toBe(`/res?ls=${encodeURIComponent('{}')}`);
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);
});
