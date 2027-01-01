// Turning Apply for me off when the live stop throws (D1) forces the run to confirm; a No there must clear its site storage before the next run (real headless Chrome).
// Ported from the round-3 probe: D1 forced confirm (live stop throws while turning off) then No: is the run's site storage cleared before the next run?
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
import { SavedAnswers } from '../fill/saved-answers';
import { startForms, wait } from '../fill/test/forms';
import { TIMING } from './test/host';

const ROUTES = {
  '/st': { html: "<h1>Hello</h1><p>No form here.</p><script>localStorage.x = '1'</script>" },
  '/ls': { html: "<h1>Check</h1><script>new Image().src = '/res?ls=' + encodeURIComponent(JSON.stringify(Object.assign({}, localStorage)))</script>" },
};
async function until(ok: () => boolean, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`${what} not reached`);
    await wait(50);
  }
}
function setup(f: Fixture) {
  const gate = new Gate();
  const browser = applyBrowserFor({ home: f.home, fakeReader: true }, gate, { userAgent: async () => 'Mozilla/5.0 Chrome/150' });
  const svc = new ApplyService(f.handle, f.svc, new ProfileService(f.handle, {} as never, f.home), new SavedAnswers(f.handle), browser, gate, fakeModels(), Date.now, {
    cfg: { home: f.home, port: 3430, fakeReader: true },
    runner: (o) => new ApplyRunner({ ...o, timing: TIMING }),
  });
  f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Ada Lovelace', email: 'ada@x.io', basicsConfirmed: true }), applyStop: 'never', applyEnabled: true }).where(eq(profile.id, 1)).run();
  return { browser, svc };
}
const jobAt = (f: Fixture, url: string) => {
  const id = f.svc.create([url], false).created[0].id;
  f.svc.markIngested(id);
  return id;
};

describe.each([['stop throws (forced confirm, then No)', true], ['control: stop works', false]])('%s', (_n, throws) => {
  it('the next run on the same site sees the earlier run storage?', async () => {
    const forms = await startForms(ROUTES);
    const f = await makeFixture();
    const { browser, svc } = setup(f);
    const idle = () => until(() => (svc as unknown as { chores: number }).chores === 0 && !svc.summary().now, 'a free slot');
    try {
      svc.onModuleInit();
      const one = svc.enqueue([jobAt(f, forms.url('/st'))]).queued[0].runId;
      await until(() => svc.detail(one).state === 'stopped', 'stopped');
      await wait(500);
      const runner = (svc as unknown as { live: { runner: { stop: () => Promise<void> } } }).live.runner;
      if (throws) {
        const orig = runner.stop.bind(runner);
        runner.stop = async () => { await orig(); throw new Error('probe: stop failed after its write'); };
      }
      const r = await svc.setEnabled(false, [one]);
      await idle();
      if (throws) {
        expect(r.liveEnd).toBe('confirm');
        svc.confirm(one, false);
        await idle();
        await wait(1500);
        await idle();
      }
      await svc.setEnabled(true);
      svc.enqueue([jobAt(f, forms.url('/ls'))]);
      await until(() => forms.log.some((l) => l.url.startsWith('/res?ls')), 'the storage report');
      const got = forms.log.find((l) => l.url.startsWith('/res?ls'))?.url;
      expect(got).toBe(`/res?ls=${encodeURIComponent('{}')}`);
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      f.cleanup();
    }
  }, 120_000);
});

// The row's `cleanup` must list every site the run touched, not only those up to the first write (the gate's live list is copied, not stored).
describe('forced confirm then No, run touched two sites', () => {
  it('both sites are cleared before the next run', async () => {
    // The second site is a second port on the same host (a distinct origin).
    const second: Record<string, { html: string }> = {};
    const other = await startForms(second);
    const b2 = new URL(other.url('/')).origin;
    Object.assign(second, {
      '/st2': { html: "<p>second site</p><script>localStorage.y = '2'</script>" },
      '/ls2': { html: "<p>second site</p><script>new Image().src = '/res2?ls=' + encodeURIComponent(JSON.stringify(Object.assign({}, localStorage)))</script>" },
    });
    const forms = await startForms({
      '/st': { html: `<h1>Hello</h1><script>localStorage.x = '1'</script><script>setTimeout(() => { location.href = '${b2}/st2' }, 300)</script>` },
      '/ls': { html: `<h1>Check</h1><script>new Image().src = '/res?ls=' + encodeURIComponent(JSON.stringify(Object.assign({}, localStorage)))</script><script>setTimeout(() => { location.href = '${b2}/ls2' }, 300)</script>` },
    });
    const f = await makeFixture();
    const { browser, svc } = setup(f);
    const idle = () => until(() => (svc as unknown as { chores: number }).chores === 0 && !svc.summary().now, 'a free slot');
    try {
      svc.onModuleInit();
      const one = svc.enqueue([jobAt(f, forms.url('/st'))]).queued[0].runId;
      await until(() => svc.detail(one).state === 'stopped', 'stopped');
      await until(() => other.log.some((l) => l.url.startsWith('/st2')), 'the second site was visited');
      await wait(500);
      const runner = (svc as unknown as { live: { runner: { stop: () => Promise<void> } } }).live.runner;
      const orig = runner.stop.bind(runner);
      runner.stop = async () => { await orig(); throw new Error('stop failed after its write'); };
      expect((await svc.setEnabled(false, [one])).liveEnd).toBe('confirm');
      await idle();
      svc.confirm(one, false);
      await idle();
      await wait(1500);
      await idle();
      await svc.setEnabled(true);
      svc.enqueue([jobAt(f, forms.url('/ls'))]);
      await until(() => forms.log.some((l) => l.url.startsWith('/res?ls')) && other.log.some((l) => l.url.startsWith('/res2?ls')), 'both storage reports');
      expect(forms.log.find((l) => l.url.startsWith('/res?ls'))?.url).toBe(`/res?ls=${encodeURIComponent('{}')}`);
      expect(other.log.find((l) => l.url.startsWith('/res2?ls'))?.url).toBe(`/res2?ls=${encodeURIComponent('{}')}`);
    } finally {
      svc.onModuleDestroy();
      await browser.close();
      await forms.close();
      await other.close();
      f.cleanup();
    }
  }, 120_000);
});
