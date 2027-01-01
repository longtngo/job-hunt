// A No at confirm clears what the sites kept only once the slot is free (Task 15 review, item 4), on real headless
// Chrome behind the gate: two real runners on one context, the first at confirm while the second is live on the same site.
import { eq } from 'drizzle-orm';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { fakeModels } from '../ai/models';
import { profile } from '../db/schema';
import { makeFixture } from '../jobs/test-helpers';
import { ProfileService } from '../profile/profile.service';
import { ApplyService } from './apply.service';
import { ApplyRunner } from './runner';
import { SavedAnswers } from '../fill/saved-answers';
import { NE, withGated } from '../fill/test/forms';
import { TIMING } from './test/host';

const T = 120_000;
/** A form whose page keeps `name` in local storage and as an IndexedDB database; its send ends in confirm. */
const page = (name: string) => ({
  html: `<form method=post action=/${name}-done>${NE}<button type=submit>Submit</button></form><script>localStorage.${name} = '1'; indexedDB.open('${name}')</script>`,
});
const kept = (p: Page) => p.evaluate(async () => ({ ls: Object.keys(localStorage).sort(), idb: (await indexedDB.databases()).map((d) => d.name).sort() }));

describe('No at confirm while a later run is live on the same site', () => {
  it('leaves the live run its local storage and IndexedDB; the stale run is cleared once the slot frees', () =>
    withGated({ '/one': page('one'), '/two': page('two'), '/one-done': { html: '<p>Done.</p>' }, '/two-done': { html: '<p>Done.</p>' } }, {}, async (forms, g) => {
      const f = await makeFixture();
      const runners: ApplyRunner[] = [];
      f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Ada Lovelace', email: 'ada@x.io', basicsConfirmed: true }), applyStop: 'never', applyEnabled: true }).where(eq(profile.id, 1)).run();
      const svc = new ApplyService(f.handle, f.svc, new ProfileService(f.handle, {} as never, f.home), new SavedAnswers(f.handle), { context: async () => g.ctx, close: async () => undefined }, g.gate, fakeModels(), Date.now, {
        cfg: { home: f.home, port: 3430, fakeReader: true },
        runner: (o) => {
          const r = new ApplyRunner({ ...o, timing: TIMING });
          runners.push(r);
          return r;
        },
      });
      const state = async (id: number, s: string) => {
        for (let i = 0; i < 400 && svc.detail(id).state !== s; i++) await new Promise((r) => setTimeout(r, 50));
        expect(svc.detail(id).state).toBe(s);
      };
      try {
        svc.onModuleInit();
        const ids = ['/one', '/two'].map((p) => {
          const id = f.svc.create([forms.url(p)], false).created[0].id;
          f.svc.markIngested(id);
          return id;
        });
        const [one, two] = svc.enqueue(ids).queued.map((q) => q.runId);
        await state(one, 'review'); // the first application to this employer stops for review
        svc.approve(one);
        await state(one, 'confirm');
        await state(two, 'review');
        const live = runners[1].page as Page;
        expect(await kept(live)).toEqual({ ls: ['one', 'two'], idb: ['one', 'two'] });
        svc.confirm(one, false);
        expect(svc.detail(one)).toMatchObject({ state: 'closed', reason: 'not-sent' });
        await new Promise((r) => setTimeout(r, 1000));
        expect(await kept(live)).toEqual({ ls: ['one', 'two'], idb: ['one', 'two'] }); // the live run's storage is intact
        // The live run ends without a clear of its own (confirm): the slot frees and the stale run's clear runs.
        svc.approve(two);
        await state(two, 'confirm');
        const p = await g.ctx.newPage();
        const nav = g.gate.openNav(); // run 2 filled: outside a window the gate answers a document 204
        await p.goto(forms.url('/one-done'));
        nav();
        for (let i = 0; i < 100 && (await kept(p)).ls.length; i++) await new Promise((r) => setTimeout(r, 50));
        expect(await kept(p)).toEqual({ ls: [], idb: [] });
      } finally {
        svc.onModuleDestroy();
        f.cleanup();
      }
    }), T);
});

describe('the job moves while a release waits on its send (fix round 1, item 2)', () => {
  it('ends confirm with the storage intact; No then clears it', () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    return withGated({ '/held': page('held'), '/held-done': async () => (await held, { html: '<p>Done.</p>' }) }, {}, async (forms, g) => {
      const f = await makeFixture();
      f.handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Ada Lovelace', email: 'ada@x.io', basicsConfirmed: true }), applyStop: 'never', applyEnabled: true }).where(eq(profile.id, 1)).run();
      const svc = new ApplyService(f.handle, f.svc, new ProfileService(f.handle, {} as never, f.home), new SavedAnswers(f.handle), { context: async () => g.ctx, close: async () => undefined }, g.gate, fakeModels(), Date.now, {
        cfg: { home: f.home, port: 3430, fakeReader: true },
        runner: (o) => new ApplyRunner({ ...o, timing: TIMING }),
      });
      const state = async (id: number, s: string) => {
        for (let i = 0; i < 400 && svc.detail(id).state !== s; i++) await new Promise((r) => setTimeout(r, 50));
        expect(svc.detail(id).state).toBe(s);
      };
      const look = async () => {
        const p = await g.ctx.newPage();
        const nav = g.gate.openNav();
        await p.goto(forms.url('/blank'));
        nav();
        const k = await kept(p);
        await p.close();
        return k;
      };
      try {
        svc.onModuleInit();
        const job = f.svc.create([forms.url('/held')], false).created[0].id;
        f.svc.markIngested(job);
        const run = svc.enqueue([job]).queued[0].runId;
        await state(run, 'review');
        svc.approve(run);
        await state(run, 'submitting');
        for (let i = 0; i < 100 && !forms.log.some((l) => l.method === 'POST'); i++) await new Promise((r) => setTimeout(r, 50));
        expect(forms.log.filter((l) => l.method === 'POST').map((l) => l.url)).toEqual(['/held-done']); // sent, its answer held
        f.svc.setStatus(job, 'done', 'user', { outcome: 'Abandoned' });
        await state(run, 'confirm');
        expect(await look()).toEqual({ ls: ['held'], idb: ['held'] }); // may have sent: nothing cleared
        svc.confirm(run, false);
        let k = await look();
        for (let i = 0; i < 100 && k.ls.length; i++) k = (await new Promise((r) => setTimeout(r, 50)), await look());
        expect(k).toEqual({ ls: [], idb: [] });
      } finally {
        release();
        svc.onModuleDestroy();
        f.cleanup();
      }
    });
  }, T);
});
