// Final review R2: browser chores (deferred cleanups, resets) run one at a time and the queue always moves on, on real
// headless Chrome through the real apply browser and service (probe p10b).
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

const T = 180_000;
const form = (n: string) => ({ html: `<form method=post action=/${n}-done>${NE}<button type=submit>Submit application</button></form><script>localStorage.${n} = '1'</script>` });
const ROUTES = {
  '/x': form('x'), '/x-done': { html: '<p>Got it.</p>' },
  '/y': form('y'), '/y-done': { html: '<p>Got it.</p>' },
  '/z': form('z'), '/z-done': { html: '<p>Got it.</p>' },
  '/w': form('w'), '/w-done': { html: '<p>Got it.</p>' },
  '/ok': { html: OK_PAGE },
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, what: string, ms = 40_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`${what} not reached`);
    await wait(50);
  }
}
const jobAt = (f: Fixture, url: string) => {
  const id = f.svc.create([url], false).created[0].id;
  f.svc.markIngested(id);
  return id;
};
function setup(f: Fixture) {
  const gate = new Gate();
  const browser = applyBrowserFor({ home: f.home, fakeReader: true }, gate, { userAgent: async () => 'Mozilla/5.0 Chrome/150' });
  f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Ada Lovelace', email: 'ada@x.io' }), applyStop: 'never' }).where(eq(profile.id, 1)).run();
  const svc = new ApplyService(f.handle, f.svc, new ProfileService(f.handle, {} as never, f.home), new SavedAnswers(f.handle), browser, gate, fakeModels(), Date.now, {
    cfg: { home: f.home, port: 3430, fakeReader: true },
    runner: (o) => new ApplyRunner({ ...o, timing: TIMING }),
  });
  return { browser, svc };
}

describe('R2: the queue always moves on', () => {
  it('a No on x while y is live, then Yes on y: the next queued run starts (p10b)', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, svc } = setup(f);
    try {
      svc.onModuleInit();
      const [x, y, z] = svc.enqueue(['/x', '/y', '/z'].map((p) => jobAt(f, forms.url(p)))).queued.map((q) => q.runId);
      await until(() => svc.detail(x).state === 'review', 'x review');
      svc.approve(x);
      await until(() => svc.detail(x).state === 'confirm', 'x confirm');
      await until(() => svc.detail(y).state === 'review', 'y review');
      svc.confirm(x, false); // its cleanup waits for the slot
      svc.approve(y);
      await until(() => svc.detail(y).state === 'confirm', 'y confirm');
      svc.confirm(y, true);
      await until(() => ['review', 'stopped', 'submitted', 'confirm'].includes(svc.detail(z).state), 'z started');
      expect(svc.detail(x)).toMatchObject({ state: 'closed', reason: 'not-sent' });
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, T);
});
