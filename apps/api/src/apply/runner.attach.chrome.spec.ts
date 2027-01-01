// The user puts a file into the form from the panel: the chooser they open under control, or the field of a needs-file stop.
// The page is Greenhouse-shaped (uploads by XHR on change). The fixture host has no upload rule in the gate, so the agent's
// own upload there is blocked and the run stops needs-file; an attach passes under the gate's allowance, as a draft.
import { describe, expect, it } from 'vitest';
import { AttachError, type ApplyRunner } from './runner';
import { GH_FIRST_NAME, ghPage, ghUploaded, ghUpload } from '../fill/test/react-select';
import { until } from '../fill/test/forms';
import { posts, type FakeHost, withRunner } from './test/host';
import type { Forms, Gated } from '../fill/test/forms';

const T = 90_000;
/** Greenhouse's on-change upload, `delay` ms after the change; the Attach button opens the hidden input's chooser. */
const script = (delay: number, reset = false) => `<script>document.addEventListener('change', (e) => { const el = e.target; if (!(el instanceof HTMLInputElement) || el.type !== 'file') return;
  setTimeout(() => { const fd = new FormData(); fd.append('key', 'k'); fd.append('file', el.files[0]); const x = new XMLHttpRequest(); x.open('POST', '/s3');
  x.onloadend = () => { document.body.dataset.upload = String(x.status); ${reset ? 'el.value = "";' : ''} }; x.send(fd); }, ${delay}); }, true);
  document.addEventListener('click', (e) => { const b = e.target instanceof Element && e.target.closest('button'); if (b && b.textContent === 'Attach') b.parentElement.querySelector('input[type=file]').click(); });</script>`;
const form = (i: string) => `<form method="post" action="/done" id="application-form"><div class="application--questions">${i}</div><button type="submit" class="btn btn--pill">Submit application</button></form>`;
// `rm`: the page's own Remove file, which empties the resume input
const page = (delay: number, reset = false, rm = false, extra = '', tail = '') => ({ html: ghPage(GH_FIRST_NAME + ghUpload('resume', 'Resume/CV', true) + extra, { form }) + script(delay, reset) + (rm ? '<button type="button" id="rm" onclick="document.getElementById(\'resume\').value = \'\'">Remove file</button>' : '') + tail });
// `tail`: a button that remounts an input as a React re-render does: a fresh element of the same field, with no stamp
const remount = (id: string) => `<button type="button" id="rm-${id}" onclick="const o = document.getElementById('${id}'); const n = document.createElement('input'); n.type = 'file'; n.id = '${id}'; n.className = o.className; n.accept = o.accept; o.replaceWith(n);">Remount ${id}</button>`;
const routes = (o: { delay?: number; reset?: boolean; rm?: boolean; extra?: string; tail?: string; s3?: () => { html: string; status?: number; delayMs?: number } } = {}) => ({
  '/p': page(o.delay ?? 0, o.reset, o.rm, o.extra, o.tail),
  // a new document of the same site that raises a multipart upload of its own 400 ms after it loads
  '/q': { html: "<p>q</p><script>setTimeout(() => { const fd = new FormData(); fd.append('file', new Blob(['x']), 'a.txt'); fetch('/s3', { method: 'POST', body: fd }).then(() => (document.body.dataset.r = 'ok'), () => (document.body.dataset.r = 'fail')); }, 400);</script>" },
  '/s3': o.s3 ?? (() => ({ html: 'ok' })),
  '/done': { html: 'thanks' },
});
const file = (name = 'r.pdf', saved = false) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 attach'), saved });
const signal = () => new AbortController().signal;
const s3 = (f: Forms) => f.log.filter((l) => l.method === 'POST' && l.url === '/s3').length;
const texts = (h: FakeHost) => h.steps.map((s) => s.text);
const held = (runner: ApplyRunner, id = 'resume') => runner.page?.locator(`#${id}`).evaluate((e) => [...(e as HTMLInputElement).files ?? []].map((x) => x.name));
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const rejects = async (p: Promise<unknown>) => (await p.then(() => 'resolved', (e: unknown) => (e instanceof AttachError ? e.code : String(e))));
const click = async (runner: ApplyRunner, sel: string) => {
  const b = await runner.page?.locator(sel).boundingBox();
  if (!b) throw new Error(`${sel} has no box`);
  await runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
};
type T = { f: Forms; g: Gated; h: FakeHost; runner: ApplyRunner };
/** Runs to the needs-file stop on Resume/CV (the agent's upload is blocked). */
const stopped = async ({ f, h, runner }: T) => {
  await runner.run(f.url('/p'));
  expect(h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
};
/** Stopped, then Take control and the user's click on Attach: the page's chooser is asked. */
const asking = async (t: T) => {
  await stopped(t);
  t.runner.takeControl();
  await click(t.runner, 'button:text-is("Attach")');
  await until(() => t.runner.snapshot().ask?.from === 'page', 'the chooser ask');
};
const slow = (delayMs: number) => ({ s3: () => ({ html: 'ok', delayMs }) });
/** The design's upload bounds (3 s quiet) where a spec raises an upload late; the harness's 1 s quiet time otherwise. */
const design = { upload: { window: 10_000, quiet: 3000, pending: 60_000 } };
const run = (r: Parameters<typeof withRunner>[0], body: (t: T) => Promise<void>, o: { b2?: boolean; timing?: typeof design } = {}) => withRunner(r, { stop: 'always', ...o }, body);
const s3Passes = (g: Gated) => g.gate.passes().filter((p) => p.path === '/s3');

const ungated = <A>(body: () => Promise<A>) => async () => {
  process.env['UNGATED'] = '1';
  try {
    return await body();
  } finally {
    delete process.env['UNGATED'];
  }
};

describe("the agent's own fill raises no ask (I6)", () => {
  it('(a) the agent fills to review: no ask, no chooser event, and attach has nothing to answer (no-ask)', ungated(() => run(routes(), async (t) => {
    let n = 0;
    const watch = (p: import('playwright').Page) => p.on('filechooser', () => n++);
    t.g.ctx.pages().forEach(watch);
    t.g.ctx.on('page', watch);
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review' || t.h.state?.s === 'stopped', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(n).toBe(0);
    expect(t.runner.snapshot().ask).toBeNull();
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('no-ask');
  })()), T);

  it('a chooser opened while the agent drives is no ask, not even once control is taken (the needs-file stop is the ask)', run(routes(), async (t) => {
    await stopped(t);
    let n = 0;
    t.runner.page?.on('filechooser', () => n++);
    await t.runner.page?.locator('button:text-is("Attach")').click(); // a real click, but not under control
    await until(() => n === 1, 'the chooser event');
    await pause(200);
    t.runner.takeControl();
    expect(t.runner.snapshot().ask).toMatchObject({ from: 'stop' }); // the stop's, never the chooser's
  }), T);
});

describe('a chooser the user opens under control', () => {
  it('a second click on Attach raises a higher seq (the card tells a new ask from one it was dismissed on)', run(routes(), async (t) => {
    await asking(t);
    const first = t.runner.snapshot().ask!.seq;
    await click(t.runner, 'button:text-is("Attach")');
    await until(() => (t.runner.snapshot().ask?.seq ?? 0) > first, 'a higher seq');
    expect(t.runner.snapshot().ask).toMatchObject({ from: 'page' });
  }), T);

  it('(b) the click on Attach is asked: label, resume slot, from page', run(routes(), async (t) => {
    await asking(t);
    expect(t.runner.snapshot().ask).toMatchObject({ label: 'Resume/CV', resume: true, from: 'page' });
  }), T);

  it('(c) attach: the input holds the file, taken, a draft pass, ask gone, still the user\'s, no agent step', run(routes(), async (t) => {
    await asking(t);
    const before = texts(t.h).length;
    const name = '-a b$[x]*|\nc.pdf';
    expect(await t.runner.attach(file(name), signal())).toBe('taken');
    expect(await held(t.runner)).toEqual([name]);
    expect(t.runner.snapshot().ask).toBeNull();
    expect(texts(t.h).slice(before)).toEqual([`Attached ${name} · you chose it`]);
    expect(t.runner.control).toBe('user');
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(s3(t.f)).toBe(1);
    expect(s3Passes(t.g).at(-1)).toMatchObject({ draft: true });
    expect(t.runner.attaching).toBe(false);
  }), T);

  it('the step says who chose the file: you for yours, your saved resume for the profile\'s', run(routes(), async (t) => {
    await asking(t);
    expect(await t.runner.attach(file('Ada.pdf', true), signal())).toBe('taken');
    expect(texts(t.h).at(-1)).toBe('Attached Ada.pdf · your saved resume');
    await click(t.runner, 'button:text-is("Attach")');
    await until(() => t.runner.snapshot().ask?.from === 'page', 'the chooser ask');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    expect(texts(t.h).at(-1)).toBe('Attached mine.pdf · you chose it');
  }), T);

  it('a page that refuses (403) returns the reason and keeps the ask; the next file is taken (two attaches)', run(routes({ s3: (n => () => (++n.v === 1 ? { html: 'no', status: 403 } : { html: 'ok' }))({ v: 0 }) }), async (t) => {
    await asking(t);
    expect(await t.runner.attach(file('a.pdf'), signal())).toEqual({ refused: 'status 403' });
    expect(t.runner.snapshot().ask).toMatchObject({ from: 'page' });
    expect(texts(t.h)).toContain('Resume/CV: the page did not take a.pdf (status 403)');
    expect(t.runner.attaching).toBe(false);
    expect(await t.runner.attach(file('b.pdf'), signal())).toBe('taken');
    expect(await held(t.runner)).toEqual(['b.pdf']);
    expect(t.runner.snapshot().ask).toBeNull();
  }), T);

  it('(g) a click forwarded during the attach ends the allowance: the late upload is the user\'s, not a draft', run(routes({ delay: 1300 }), async (t) => {
    await asking(t);
    const done = t.runner.attach(file(), signal());
    await until(() => t.runner.attaching, 'attaching');
    await click(t.runner, 'input[type=text]');
    expect(await done).toBe('taken');
    expect(s3Passes(t.g).at(-1)?.draft).toBeFalsy();
    expect(s3Passes(t.g).at(-1)?.window).toBe('user');
  }, { timing: design }), T);

  it('(zd) a click forwarded before the allowance opens (same tick as the attach) ends it: no draft', run(routes({ delay: 1300 }), async (t) => {
    await asking(t);
    const b = (await t.runner.page?.locator('input[type=text]').boundingBox())!;
    const done = t.runner.attach(file(), signal());
    const clicked = t.runner.input({ type: 'click', x: b.x + b.width / 2, y: b.y + b.height / 2, clickCount: 1 });
    await clicked;
    expect(await done).toBe('taken');
    expect(s3Passes(t.g).at(-1)?.draft).toBeFalsy();
    expect(s3Passes(t.g).at(-1)?.window).toBe('user');
  }, { timing: design }), T);

  it('(zs) Stop during the attach ends the allowance: the late upload is no draft', run(routes({ delay: 1300 }), async (t) => {
    await asking(t);
    const done = t.runner.attach(file(), signal());
    await until(() => t.runner.attaching, 'attaching');
    await t.runner.stop();
    await done;
    await until(() => s3Passes(t.g).length === 1, 'the late upload reached the gate');
    expect(s3Passes(t.g).at(-1)?.draft).toBeFalsy();
    expect(s3Passes(t.g).at(-1)?.window).toBe('user');
  }, { timing: design }), T);

  it('(zk) a key forwarded during the attach ends the allowance', run(routes({ delay: 1300 }), async (t) => {
    await asking(t);
    const done = t.runner.attach(file(), signal());
    await until(() => t.runner.attaching, 'attaching');
    await t.runner.input({ type: 'key', key: 'a', code: 'KeyA', text: 'a' } as never);
    expect(await done).toBe('taken');
    expect(s3Passes(t.g).at(-1)?.draft).toBeFalsy();
    expect(s3Passes(t.g).at(-1)?.window).toBe('user');
  }, { timing: design }), T);

  it('(z2) a second attach after a click-cancelled one still gets its allowance', run(routes({ delay: 1300 }), async (t) => {
    await asking(t);
    const done = t.runner.attach(file(), signal());
    await until(() => t.runner.attaching, 'attaching');
    await click(t.runner, 'input[type=text]');
    expect(await done).toBe('taken');
    expect(s3Passes(t.g).at(-1)?.draft).toBeFalsy();
    await click(t.runner, 'button:text-is("Attach")');
    await until(() => t.runner.snapshot().ask?.from === 'page', 'the chooser ask again');
    expect(await t.runner.attach(file('b.pdf'), signal())).toBe('taken');
    expect(s3Passes(t.g).at(-1)).toMatchObject({ draft: true });
  }, { timing: design }), T);

  it('(g0) the same attach with no click: the late upload (1.3 s) is a draft', run(routes({ delay: 1300 }), async (t) => {
    await asking(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    expect(s3Passes(t.g).at(-1)).toMatchObject({ draft: true });
  }, { timing: design }), T);

  it('(f) Take control and hand back during an attach do nothing: the run stays the user\'s, no agent step', run(routes(slow(1500)), async (t) => {
    await asking(t);
    const done = t.runner.attach(file(), signal());
    await until(() => t.runner.attaching, 'attaching');
    const steps = texts(t.h).length;
    const states = t.h.states.length;
    t.runner.takeControl();
    await t.runner.handBack();
    expect(t.runner.control).toBe('user');
    expect(t.runner.attaching).toBe(true);
    expect(await done).toBe('taken');
    expect(texts(t.h).slice(steps)).toEqual(['Attached r.pdf · you chose it']);
    expect(t.h.states.length).toBe(states);
  }), T);

  it('(e) a second attach while one is in flight is busy; the first still lands', run(routes(slow(1500)), async (t) => {
    await asking(t);
    const first = t.runner.attach(file('one.pdf'), signal());
    await until(() => t.runner.attaching, 'attaching');
    expect(await rejects(t.runner.attach(file('two.pdf'), signal()))).toBe('busy');
    expect(await first).toBe('taken');
    expect(await held(t.runner)).toEqual(['one.pdf']);
  }), T);

  it('(h) the page moved on (same origin, a new document): page-changed, nothing set', run(routes(), async (t) => {
    await asking(t);
    await t.runner.page?.goto(t.f.url('/p'));
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('page-changed');
    expect(s3(t.f)).toBe(0);
    expect(t.runner.attaching).toBe(false);
  }), T);

  it('(h2) another origin that carries the same stamp: page-changed', run({ ...routes(), '/other': { html: '<input type=file id=resume>' } }, async (t) => {
    await asking(t);
    const id = await t.runner.page?.locator('#resume').getAttribute('data-jh-f');
    await t.runner.page?.goto(t.f.b2url('/other'));
    await t.runner.page?.locator('#resume').evaluate((e, id) => e.setAttribute('data-jh-f', id), id as string);
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('page-changed');
  }, { b2: true }), T);

  it('a caller\'s abort ends the wait but not the run\'s control (the attach uses its own signal)', run(routes(slow(5000)), async (t) => {
    await asking(t);
    const ac = new AbortController();
    const done = t.runner.attach(file(), ac.signal);
    await until(() => t.runner.attaching, 'attaching');
    ac.abort(new Error('caller left'));
    await expect(done).rejects.toThrow('caller left');
    expect(t.runner.attaching).toBe(false);
    expect(t.runner.control).toBe('user');
  }), T);
});

describe('a stop or a hand-back ends the ask', () => {
  it('Stop (by you) is not a needs-file stop: no ask', run(routes(), async (t) => {
    await stopped(t);
    expect(t.runner.snapshot().ask).not.toBeNull();
    await t.runner.stop();
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(t.runner.snapshot().ask).toBeNull();
  }), T);

  it('the chooser the user opened is gone after the hand back (the stop asks again, from the stop)', run(routes(), async (t) => {
    await asking(t);
    expect(t.runner.snapshot().ask?.from).toBe('page');
    const n = t.h.states.length;
    await t.runner.handBack(); // the agent's own upload is blocked again: needs-file
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'stopped again', 30_000);
    expect(t.runner.snapshot().ask?.from).toBe('stop');
  }), T);

  it('the needs-file ask does not outlive a hand-back that moves on: take control, hand back, no ask (review is not asking)', run(routes(), async (t) => {
    await stopped(t);
    expect(t.runner.snapshot().ask?.from).toBe('stop');
    t.runner.takeControl();
    expect(t.runner.snapshot().ask?.from).toBe('stop'); // still asked while the user drives
    const n = t.h.states.length;
    const back = t.runner.handBack();
    expect(t.runner.snapshot().ask).toBeNull(); // from the start of the hand-back, not only once it ends
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('busy'); // a hand-back is deciding; the service answers "no file" for that
    await back.catch(() => undefined);
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'the hand-back decides', 30_000);
  }), T);

  it('Try again interrupted by Take control while the run is still stopped keeps the stop\'s file ask', run(routes(), async (t) => {
    await stopped(t);
    t.runner.takeControl();
    const back = t.runner.handBack();
    t.runner.takeControl(); // before the hand-back got anywhere
    await back;
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(t.runner.snapshot().ask).toMatchObject({ label: 'Resume/CV', from: 'stop' });
  }), T);

  it('a user-attached file named like the agent\'s own is still the user\'s: the hand back does not upload over it', ungated(() => run(routes(), async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review', 'review', 30_000);
    expect(s3(t.f)).toBe(1); // the agent's resume.pdf
    t.runner.takeControl();
    await click(t.runner, 'button:text-is("Attach")');
    await until(() => t.runner.snapshot().ask?.from === 'page', 'the chooser ask');
    expect(await t.runner.attach(file('resume.pdf'), signal())).toBe('taken');
    expect(s3(t.f)).toBe(2);
    const n = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > n && t.h.state?.s === 'review', 'review again', 30_000);
    expect(s3(t.f)).toBe(2); // not uploaded a third time
  })()), T);
});

describe('fix round 1', () => {
  it('(1) a chooser asked under control is gone after Stop: no ask, attach is no-ask', run(routes(), async (t) => {
    await asking(t);
    await t.runner.stop();
    expect(t.runner.snapshot().ask).toBeNull();
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('no-ask');
  }), T);

  it('(1b) and after the run reaches confirm', run(routes(), async (t) => {
    await asking(t);
    t.g.gate.onUserSend?.({ method: 'POST', host: 'x', path: '/', resourceType: 'XHR' }); // the user's own send the gate saw (the fixture form has no named field to carry a value)
    await t.runner.stop();
    expect(t.h.state?.s).toBe('confirm');
    expect(t.runner.snapshot().ask).toBeNull();
  }), T);

  it('(2) Stop during an attach ends the allowance: a page upload after it is blocked, not a draft', run(routes(slow(2500)), async (t) => {
    await stopped(t);
    const done = t.runner.attach(file(), signal());
    await until(() => t.runner.attaching, 'attaching');
    await until(() => s3Passes(t.g).length === 1, 'the upload passed as the attach draft');
    await t.runner.stop();
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'by-you' });
    expect(await t.runner.page?.evaluate(() => { const fd = new FormData(); fd.append('file', new Blob(['x']), 'a.txt'); return fetch('/s3', { method: 'POST', body: fd }).then(() => 'ok', () => 'fail'); })).toBe('fail');
    await done.catch(() => undefined);
  }), T);

  it('(3) a page that empties its input after its own upload: hand back keeps the user\'s file, no agent upload, review lists it', run(routes({ reset: true }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    while ((await held(t.runner))?.length !== 0) await pause(20); // the page emptied its input after its upload
    const n = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(1);
    expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('mine.pdf');
  }), T);

  // A user-attached file in field `id` (Resume/CV, a required Cover Letter, an optional Other file); the run is ungated, so
  // an agent upload would reach the page. `under`: the input given after the attach; `reset`: the page empties its input.
  const after = (id: 'resume' | 'cover' | 'other', under: 'none' | 'wheel' | 'click' | 'remove', body: (t: T, n: number) => Promise<void>) => {
    const extra = id === 'cover' ? ghUpload('cover', 'Cover Letter', true) : id === 'other' ? ghUpload('other', 'Other file', false) : '';
    return ungated(() => run(routes({ reset: under !== 'remove', rm: under === 'remove', extra }), async (t) => {
      void t.runner.run(t.f.url('/p'));
      await until(() => t.h.state?.s === 'review' || t.h.state?.s === 'stopped', 'review or stop', 30_000);
      if (id === 'cover') expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' }); // the agent has no cover letter
      else expect(t.h.state?.s).toBe('review'); // the agent's resume.pdf went up
      t.runner.takeControl();
      if (id !== 'cover') {
        await click(t.runner, `#upload-label-${id} ~ * button:text-is("Attach")`);
        await until(() => t.runner.snapshot().ask?.from === 'page', 'the chooser ask');
      }
      expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
      const n = s3(t.f);
      if (under === 'remove') await click(t.runner, '#rm');
      while ((await held(t.runner, id))?.length !== 0) await pause(20); // emptied: by the page after its upload, or by Remove
      if (under === 'wheel') await t.runner.input({ type: 'wheel', x: 600, y: 400, dx: 0, dy: 300 });
      if (under === 'click') await t.runner.input({ type: 'click', x: 5, y: 5, clickCount: 1 });
      const m = t.h.states.length;
      void t.runner.handBack();
      await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
      await body(t, n);
    })());
  };
  const keeps = async (t: T, n: number) => {
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(n); // no agent upload over it
    expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('mine.pdf');
  };
  const asks = (label: string) => async (t: T, n: number) => {
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(s3(t.f)).toBe(n); // no agent upload over it
    expect(t.runner.snapshot().review).toBeNull(); // nothing listed as attached
    expect(t.runner.snapshot().ask).toMatchObject({ label, from: 'stop' });
    expect(texts(t.h).at(-1)).toContain(`${label} no longer shows your file. Attach it again${label === 'Resume/CV' ? ', or use your saved resume' : ''}. `);
  };
  /** Try again (`take`: Take control first, then Hand back): the run stops on the same field again, nothing uploaded. */
  const again = (label: string, take: boolean) => async (t: T, n: number) => {
    await asks(label)(t, n);
    if (take) t.runner.takeControl();
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
    await asks(label)(t, n);
  };
  it('(i) the page empties its input after its upload, no input since: review lists mine.pdf, no agent upload', after('resume', 'none', keeps), T);
  it('(ii) the same with one wheel scroll since: still mine.pdf', after('resume', 'wheel', keeps), T);
  it('(iii) the same with a click elsewhere since: needs-file on Resume/CV; Try again stops on it again', after('resume', 'click', again('Resume/CV', false)), T);
  it('(iii-b) from that stop, Take control and Hand back: stops on it again, no agent upload over the user\'s file', after('resume', 'click', again('Resume/CV', true)), T);
  it('(iii-c) from that stop, a file attached from the card: the hand back goes on with it, no agent upload', after('resume', 'click', async (t, n) => {
    await asks('Resume/CV')(t, n);
    expect(await t.runner.attach(file('again.pdf'), signal())).toBe('taken');
    while ((await held(t.runner))?.length !== 0) await pause(20); // the page empties its input after its upload again
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(n + 1); // the attach's own upload only
    expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('again.pdf');
  }), T);
  it('(iv) the page\'s own Remove file empties the input: needs-file, no agent upload', after('resume', 'remove', asks('Resume/CV')), T);
  it('(v) a click elsewhere after attaching to a required Cover Letter: needs-file on it, again after Try again', after('cover', 'click', again('Cover Letter', false)), T);
  it('(v) a click elsewhere after attaching to an optional file field: needs-file on it, not dropped from review, again after Try again', after('other', 'click', again('Other file', false)), T);

  // The fill loop's own guard: `fileStopped` normally stops on the user's emptied file before any plan is filled, so it is stubbed out
  // here to stand for input that lands between that check and the fill. The agent must still not upload over the user's file.
  it('(3c) the fill itself never uploads over a user file the page no longer shows (the check before it did not stop)', after('resume', 'click', async (t, n) => {
    await asks('Resume/CV')(t, n);
    (t.runner as unknown as { fileStopped: () => Promise<boolean> }).fileStopped = async () => false;
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(s3(t.f)).toBe(n); // no agent upload over it
  }), T);

  it('(3b) a later attach the page refuses clears the mark: hand back stops on the field again', run(routes({ reset: true, s3: (n => () => (++n.v === 1 ? { html: 'ok' } : { html: 'no', status: 403 }))({ v: 0 }) }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    t.runner.takeControl();
    await click(t.runner, 'button:text-is("Attach")');
    await until(() => t.runner.snapshot().ask?.from === 'page', 'the chooser ask');
    expect(await t.runner.attach(file('bad.pdf'), signal())).toEqual({ refused: 'status 403' });
    const n = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'stop', 30_000);
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
  }), T);

  it('(4) a page that moved on: the allowance is never opened, so its own upload is blocked', run(routes(), async (t) => {
    await stopped(t);
    const close = t.g.gate.openNav();
    await t.runner.page?.goto(t.f.url('/q'));
    close();
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('page-changed');
    await pause(1200);
    expect(await t.runner.page?.evaluate(() => document.body.dataset['r'])).toBe('fail');
    expect(s3(t.f)).toBe(0);
  }), T);
});

describe('a needs-file stop', () => {
  it('(d) ask from stop; attach passes the gate as a draft; handed back, the review lists the Resume and nothing was sent', run(routes(), async (t) => {
    await stopped(t);
    expect(t.runner.snapshot().ask).toMatchObject({ label: 'Resume/CV', resume: true, from: 'stop' });
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    expect(s3(t.f)).toBe(1);
    expect(s3Passes(t.g).at(-1)).toMatchObject({ draft: true });
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(t.runner.snapshot().ask).toBeNull();
    const n = t.h.states.length;
    void t.runner.handBack(); // resolves at the run's next wait: the review
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('r.pdf');
    expect(s3(t.f)).toBe(1); // the agent did not upload its own resume over it
    expect(posts(t.f).filter((x) => x !== 'POST /s3')).toEqual([]);
    await t.runner.close('closed-by-you');
    expect(t.h.states.map((s) => s.s)).not.toContain('confirm'); // never marked may-have-been-sent (I4)
    expect(t.h.closed).toBe('closed-by-you');
  }), T);

  it('(d2) the allowance ended with the call: a later multipart upload from the page is blocked again', run(routes(), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    // the allowance ended with the call: a later multipart upload from the page is blocked again (no user window here)
    expect(await t.runner.page?.evaluate(() => fetch('/s3', { method: 'POST', body: new FormData() }).then(() => 'ok', () => 'fail'))).toBe('fail');
  }), T);

  it('(e2) attach while the run is handing back is busy', run(routes(), async (t) => {
    await stopped(t);
    const hb = t.runner.handBack();
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('busy');
    await hb;
  }), T);

  it('(h3) after the stop the page navigated: page-changed', run(routes(), async (t) => {
    await stopped(t);
    t.runner.takeControl();
    await click(t.runner, 'input[type=text]'); // the user's own window: its navigation passes
    await t.runner.page?.goto(t.f.url('/p'));
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('page-changed');
  }), T);
});

describe('a field the page remounts (its new input has no stamp)', () => {
  const mounted = routes({ tail: remount('resume') });
  const chooserAsk = async (t: T, label: string) => {
    await until(() => t.runner.snapshot().ask?.from === 'page' && t.runner.snapshot().ask?.label === label, `the chooser ask on ${label}`);
  };

  it('a chooser the user opens on the remounted input is asked, and the attach lands in it', run(mounted, async (t) => {
    await stopped(t);
    t.runner.takeControl();
    const seq0 = t.runner.snapshot().ask!.seq;
    await click(t.runner, '#rm-resume');
    expect(await t.runner.page?.locator('#resume').getAttribute('data-jh-f')).toBeNull(); // the agent has not read since
    await click(t.runner, 'button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(t.runner.snapshot().ask).toMatchObject({ resume: true, from: 'page' });
    expect(t.runner.snapshot().ask!.seq).toBeGreaterThan(seq0);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    expect(await held(t.runner)).toEqual(['r.pdf']);
  }), T);

  it('the stop\'s ask is matched again to the remounted input: the card\'s attach lands, no page-changed', run(mounted, async (t) => {
    await stopped(t);
    t.runner.takeControl();
    await click(t.runner, '#rm-resume');
    expect(await t.runner.page?.locator('#resume').getAttribute('data-jh-f')).toBeNull();
    expect(await t.runner.attach(file('again.pdf'), signal())).toBe('taken');
    expect(await held(t.runner)).toEqual(['again.pdf']);
    expect(t.runner.snapshot().ask).toBeNull();
  }), T);

  it('an ask whose field the page really removed is still page-changed (the re-match finds nothing)', run(routes({ tail: '<button type="button" id="gone" onclick="document.getElementById(\'resume\').closest(\'.field-wrapper\').remove()">Gone</button>' }), async (t) => {
    await stopped(t);
    t.runner.takeControl();
    await click(t.runner, '#gone');
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('page-changed');
    expect(s3(t.f)).toBe(0);
  }), T);

  // A page whose main thread is busy answers no count: the attach must not wait for it past actionMs (1 s here), nor past its caller.
  const frozen = async (t: T, ms: number) => {
    await stopped(t);
    t.runner.takeControl();
    void t.runner.page?.evaluate((n) => { const end = Date.now() + n; while (Date.now() < end); }, ms).catch(() => undefined);
    await pause(150);
  };
  it('a page that does not answer the field check is page-changed within actionMs, not after the page wakes', run(routes(), async (t) => {
    await frozen(t, 6000);
    const at = Date.now();
    expect(await rejects(t.runner.attach(file(), signal()))).toBe('page-changed');
    expect(Date.now() - at).toBeLessThan(3500);
    expect(t.runner.attaching).toBe(false);
    expect(s3(t.f)).toBe(0);
  }), T);

  it('the caller leaving ends the field check at once', run(routes(), async (t) => {
    await frozen(t, 6000);
    const ac = new AbortController();
    const at = Date.now();
    const done = t.runner.attach(file(), ac.signal);
    await pause(100);
    ac.abort(new Error('caller left'));
    await expect(done).rejects.toThrow('caller left');
    expect(Date.now() - at).toBeLessThan(900);
    expect(t.runner.attaching).toBe(false);
  }), T);

  it('the user\'s own click that remounts the input (their Remove) still ends the mark: the run stops on the field, no agent upload', ungated(() => run(routes({ tail: remount('resume') }), async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review', 'review', 30_000);
    t.runner.takeControl();
    await click(t.runner, 'button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    const n = s3(t.f);
    await click(t.runner, '#rm-resume');
    expect(await held(t.runner)).toEqual([]);
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(s3(t.f)).toBe(n);
    expect(t.runner.snapshot().ask).toMatchObject({ label: 'Resume/CV', from: 'stop' });
  })()), T);

  // A second upload of mine.pdf, 300 ms after the change, that the site refuses late (after the first 200 said taken).
  const late = `<script>document.addEventListener('change', (e) => { const el = e.target; if (!(el instanceof HTMLInputElement) || el.type !== 'file' || el.files[0]?.name !== 'mine.pdf') return;
    setTimeout(() => { const fd = new FormData(); fd.append('file', el.files[0]); const x = new XMLHttpRequest(); x.open('POST', '/s3late'); x.send(fd); }, 300); }, true);</script>`;
  // The page re-renders the input (no user input) after attaching; `refuse`: the site refuses the file late first.
  for (const [arm, remountIt, refuse] of [['still', false, true], ['remount', true, true], ['remount, accepted', true, false]] as const)
    it(`a late refusal of the user's file (${arm}): ${refuse ? 'the run stops needs-file on the field and sends nothing' : 'the file stays the user\'s, review lists it'}`, ungated(() => run({ ...routes({ tail: remount('resume') + late }), '/s3late': () => (refuse ? { html: 'no', status: 403, delayMs: 1200 } : { html: 'ok' }) } as never, async (t) => {
      void t.runner.run(t.f.url('/p'));
      await until(() => t.h.state?.s === 'review', 'review', 30_000);
      t.runner.takeControl();
      await click(t.runner, 'button:text-is("Attach")');
      await chooserAsk(t, 'Resume/CV');
      expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
      await pause(2500); // the late answer is in
      if (remountIt) await t.runner.page?.evaluate(() => document.getElementById('rm-resume')?.click());
      const m = t.h.states.length;
      void t.runner.handBack();
      await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
      if (refuse) {
        expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
        expect(t.runner.snapshot().review).toBeNull();
        expect(t.f.log.filter((l) => l.url === '/done')).toHaveLength(0);
        expect(texts(t.h).at(-1)).toContain('The page did not take it (status 403)');
      } else {
        expect(t.h.state?.s).toBe('review');
        expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('mine.pdf'); // a page that drops the file on its own re-render reads as before: the user's
      }
    })()), T);

  // A stop on a late 403 of mine.pdf, then the panel attaches ok.pdf (answered after 1.5 s); the page re-renders the input during that
  // upload (`remountIt`) and/or the user clicks the page's file control (`chooser`, which reads the page and re-keys the field).
  for (const [arm, remountIt, chooser] of [['remount and chooser', true, true], ['chooser only', false, true], ['remount only', true, false]] as const)
    it(`an attach whose upload the page took clears the earlier refusal even when the input is remounted meanwhile (${arm})${remountIt && chooser ? ': the click during the upload stops on the emptied input' : ''}`, ungated(() => run({ ...routes({ tail: remount('resume') + late, s3: () => ({ html: 'ok', delayMs: 1500 }) }), '/s3late': () => ({ html: 'no', status: 403, delayMs: 2000 }) } as never, async (t) => {
      const back = async () => {
        const m = t.h.states.length;
        void t.runner.handBack();
        await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 40_000);
      };
      void t.runner.run(t.f.url('/p'));
      await until(() => t.h.state?.s === 'review', 'review', 40_000);
      t.runner.takeControl();
      await click(t.runner, 'button:text-is("Attach")');
      await chooserAsk(t, 'Resume/CV');
      expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
      await pause(2500); // the late 403 is in
      await back();
      expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
      t.runner.takeControl();
      await click(t.runner, 'button:text-is("Attach")');
      await until(() => t.runner.snapshot().ask?.from === 'page', 'page ask');
      const key0 = t.runner.snapshot().ask?.key;
      const done = t.runner.attach(file('ok.pdf'), signal());
      await pause(500);
      if (remountIt) await t.runner.page?.evaluate(() => document.getElementById('rm-resume')?.click());
      if (chooser) {
        await click(t.runner, 'button:text-is("Attach")');
        await until(() => t.runner.snapshot().ask?.key !== key0, 'the chooser re-read', 5000).catch(() => undefined);
      }
      expect(await done).toBe('taken');
      await back();
      if (remountIt && chooser) {
        // The user's click during the upload keeps the field touched and the remounted input reads empty: it may be their Remove (the safe side).
        expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
        expect(texts(t.h).at(-1)).toContain('Resume/CV no longer shows your file');
        return;
      }
      expect(t.h.state?.s).toBe('review');
      expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('ok.pdf');
    })()), T);

  it('a new document of the same URL is not a remount: the user\'s file does not follow it, the agent fills the empty input', ungated(() => run(routes(), async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review', 'review', 30_000);
    t.runner.takeControl();
    await click(t.runner, 'button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    const n = s3(t.f);
    await t.runner.page?.goto(t.f.url('/p')); // a new document: its input is another field's, whatever its name
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(n + 1); // the agent's own resume.pdf went up
    expect(t.runner.snapshot().review?.fields.find((x) => x.label.startsWith('Resume'))?.value).toBe('resume.pdf');
  })()), T);

  it('two file fields, one remounted: the user\'s file stays theirs there, the other field is untouched, no agent upload over either', ungated(() => run(routes({ extra: ghUpload('cover', 'Cover Letter', false), tail: remount('resume') }), async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review', 'review', 30_000);
    t.runner.takeControl();
    await click(t.runner, '#upload-label-cover ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Cover Letter');
    expect(await t.runner.attach(file('cover.pdf'), signal())).toBe('taken');
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    const n = s3(t.f);
    await t.runner.page?.evaluate(() => document.getElementById('rm-resume')?.click()); // the page's own re-render, no input from the user
    expect(await held(t.runner)).toEqual([]);
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(n); // the agent did not upload its resume.pdf into the new input
    const values = Object.fromEntries((t.runner.snapshot().review?.fields ?? []).map((x) => [x.label.replace(/\W.*$/, ''), x.value]));
    expect(values).toMatchObject({ Resume: 'mine.pdf', Cover: 'cover.pdf' });
  })()), T);
});

describe('user input and a second input of a field during an attach (two file fields)', () => {
  const cover = ghUpload('cover', 'Cover Letter', false);
  const lateOf = (name: string) => `<script>document.addEventListener('change', (e) => { const el = e.target; if (!(el instanceof HTMLInputElement) || el.type !== 'file' || el.files[0]?.name !== '${name}') return;
    setTimeout(() => { const fd = new FormData(); fd.append('file', el.files[0]); const x = new XMLHttpRequest(); x.open('POST', '/s3late'); x.send(fd); }, 300); }, true);</script>`;
  // dup: the page shows a second input of Resume/CV (same group, same label) before the old one; drop: the old one goes
  const dupDrop = `<button type="button" id="dup" onclick="const w = document.getElementById('upload-label-resume').closest('.field-wrapper'); const c = w.cloneNode(true); for (const e of c.querySelectorAll('[data-jh-f]')) e.removeAttribute('data-jh-f'); c.querySelector('input[type=file]').id = 'resume2'; c.querySelector('#upload-label-resume').id = 'upload-label-resume2'; c.querySelector('[role=group]').setAttribute('aria-labelledby', 'upload-label-resume2'); w.before(c);">dup</button><button type="button" id="drop" onclick="document.getElementById('upload-label-resume').closest('.field-wrapper').remove()">drop</button>`;
  const chooserAsk = (t: T, label: string) => until(() => t.runner.snapshot().ask?.from === 'page' && t.runner.snapshot().ask?.label === label, `the chooser ask on ${label}`);
  const atReview = async (t: T) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review', 'review', 40_000);
    t.runner.takeControl();
    await click(t.runner, '#upload-label-cover ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Cover Letter');
    expect(await t.runner.attach(file('cover.pdf'), signal())).toBe('taken');
  };
  const back = async (t: T) => {
    const m = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > m && t.h.state?.s !== 'running', 'review or stop', 40_000);
  };
  const review = (t: T) => Object.fromEntries((t.runner.snapshot().review?.fields ?? []).filter((x) => /^(Resume|Cover)/.test(x.label)).map((x) => [x.label.replace(/\W.*$/, ''), x.value]));
  /** The OK on a review (none on a stop): the state after it, and how many sends reached /done. */
  const ok = async (t: T) => {
    if (t.h.state?.s === 'review') {
      t.runner.approve();
      await until(() => ['stopped', 'submitted', 'confirm', 'closed', 'waiting'].includes(String(t.h.state?.s)) || done(t) > 0, 'after the OK', 30_000);
      await pause(1000);
    }
    return { state: t.h.state, done: done(t) };
  };
  const done = (t: T) => t.f.log.filter((l) => l.url === '/done').length;

  // The page's Remove on Resume/CV during the attach upload (answered after 1.5 s), after it, or none.
  for (const arm of ['during', 'after', 'none'] as const)
    it(`the user's Remove on the page ${arm === 'none' ? 'not given' : arm + ' the attach upload'}: ${arm === 'none' ? 'review lists the file and the OK sends' : 'the run stops on the field and sends nothing'}`, ungated(() => run(routes({ rm: true, extra: cover, s3: () => ({ html: 'ok', delayMs: 1500 }) }) as never, async (t) => {
      await atReview(t);
      await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
      await chooserAsk(t, 'Resume/CV');
      const a = t.runner.attach(file('ok.pdf'), signal());
      await pause(400);
      if (arm === 'during') await click(t.runner, '#rm');
      expect(await a).toBe('taken');
      if (arm === 'after') await click(t.runner, '#rm');
      expect(await held(t.runner)).toEqual(arm === 'none' ? ['ok.pdf'] : []);
      await back(t);
      if (arm === 'none') {
        expect(t.h.state?.s).toBe('review');
        expect(review(t)).toEqual({ Resume: 'ok.pdf', Cover: 'cover.pdf' });
        expect((await ok(t)).done).toBe(1);
        return;
      }
      expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
      expect(texts(t.h).at(-1)).toContain('Resume/CV no longer shows your file');
      expect(await ok(t)).toEqual({ state: { s: 'stopped', reason: 'needs-file' }, done: 0 });
    })()), T);

  // `dup`: the chooser is opened on the second input while both show (the field's identity is ambiguous at that read), the old one
  // goes, the user's file goes into the new one, and the site refuses it late: the stop must hold whatever stamp the field had before.
  for (const arm of ['dup', 'nodup'] as const)
    it(`a late refusal of the user's file ${arm === 'dup' ? 'in the second input of a field the page showed twice' : 'in the field\'s only input'}: no send`, ungated(() => run({ ...routes({ extra: cover, tail: dupDrop + lateOf('mine.pdf') }), '/s3late': () => ({ html: 'no', status: 403, delayMs: 1200 }) } as never, async (t) => {
      await atReview(t);
      if (arm === 'dup') await t.runner.page?.evaluate(() => document.getElementById('dup')?.click());
      await click(t.runner, `#upload-label-${arm === 'dup' ? 'resume2' : 'resume'} ~ * button:text-is("Attach")`);
      await until(() => t.runner.snapshot().ask?.from === 'page' && t.runner.snapshot().ask?.label !== 'Cover Letter', 'the resume ask');
      if (arm === 'dup') await t.runner.page?.evaluate(() => document.getElementById('drop')?.click());
      expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
      await back(t);
      expect(await ok(t)).toEqual({ state: { s: 'stopped', reason: 'needs-file' }, done: 0 });
      expect(texts(t.h).at(-1)).toContain('The page did not take it (status 403)');
      expect(t.f.log.filter((l) => l.url === '/s3late')).toHaveLength(1);
    })()), T);

  it('a read that finds the field twice forgets its stamp: the input that remains is neither claimed for the user\'s file nor filled by the agent, the run stops on it', ungated(() => run(routes({ extra: cover, tail: dupDrop }), async (t) => {
    await atReview(t);
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    // The page's own re-render, no input from the user; the new input starts empty (Chrome's clone would copy the file list).
    await t.runner.page?.evaluate(() => (document.getElementById('dup')?.click(), ((document.getElementById('resume2') as HTMLInputElement).value = '')));
    await (t.runner as unknown as { read(cold: boolean): Promise<unknown> }).read(true); // stands for any read while both show (a run step, a chooser's)
    await t.runner.page?.evaluate(() => document.getElementById('drop')?.click());
    const n = s3(t.f);
    await back(t);
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(s3(t.f)).toBe(n); // never the agent's resume over the user's file
    expect(texts(t.h).at(-1)).toContain('Resume/CV no longer shows your file');
    expect(await ok(t)).toEqual({ state: { s: 'stopped', reason: 'needs-file' }, done: 0 });
  })()), T);

  // The page re-renders both file inputs at once after the user's file is refused late: the refusal must move with the mark, or review would claim the refused file.
  const remountBoth = `<button type="button" id="rm-both" onclick="for (const id of ['resume', 'cover']) { const o = document.getElementById(id); const n = document.createElement('input'); n.type = 'file'; n.id = id; n.className = o.className; n.accept = o.accept; o.replaceWith(n); }">Remount both</button>`;
  it('a refused file\'s mark and refusal move together when the page re-renders both inputs: stop, then the card\'s attach goes on', ungated(() => run({ ...routes({ extra: cover, tail: remountBoth + lateOf('mine.pdf') }), '/s3late': () => ({ html: 'no', status: 403, delayMs: 1200 }) } as never, async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review', 'review', 40_000);
    t.runner.takeControl();
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    await pause(2500); // the late 403 is in, on the old stamp
    await t.runner.page?.evaluate(() => document.getElementById('rm-both')?.click()); // the page's own re-render, no input from the user
    await back(t);
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(texts(t.h).at(-1)).toContain('The page did not take it (status 403)');
    expect(t.runner.snapshot().ask).toMatchObject({ label: 'Resume/CV', from: 'stop' });
    expect(await t.runner.attach(file('ok.pdf'), signal())).toBe('taken');
    await back(t);
    expect(t.h.state?.s).toBe('review');
    expect(review(t)).toMatchObject({ Resume: 'ok.pdf' });
    expect((await ok(t)).done).toBe(1);
  })()), T);

  // The page shows both inputs at a read BEFORE (B1) or DURING (B2) the user's attach into the old one; then the old one goes (or, B0, the clone goes).
  const dupRead = async (t: T) => {
    await t.runner.page?.evaluate(() => (document.getElementById('dup')?.click(), ((document.getElementById('resume2') as HTMLInputElement).value = '')));
    await (t.runner as unknown as { read(cold: boolean): Promise<unknown> }).read(true);
  };
  const oldGoes = (t: T) => t.runner.page?.evaluate(() => document.getElementById('drop')?.click());
  const cloneGoes = (t: T) => t.runner.page?.evaluate(() => document.getElementById('upload-label-resume2')?.closest('.field-wrapper')?.remove());
  const stopsNoUpload = async (t: T, n: number) => {
    expect(t.h.state).toEqual({ s: 'stopped', reason: 'needs-file' });
    expect(s3(t.f)).toBe(n); // never the agent's resume over the user's file
    expect(texts(t.h).at(-1)).toContain('Resume/CV no longer shows your file');
    expect(await ok(t)).toEqual({ state: { s: 'stopped', reason: 'needs-file' }, done: 0 });
  };
  for (const arm of ['B1', 'B0'] as const)
    it(`a read sees the field twice, then the user attaches into the old input and ${arm === 'B1' ? 'the old input goes: the run stops on the one left, no agent upload' : 'the second input goes: the user\'s file stays theirs'}`, ungated(() => run(routes({ extra: cover, tail: dupDrop }), async (t) => {
      await atReview(t);
      await dupRead(t);
      await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
      await chooserAsk(t, 'Resume/CV');
      expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
      const n = s3(t.f);
      await (arm === 'B1' ? oldGoes(t) : cloneGoes(t));
      await back(t);
      if (arm === 'B1') return stopsNoUpload(t, n);
      expect(t.h.state?.s).toBe('review');
      expect(s3(t.f)).toBe(n);
      expect(review(t)).toEqual({ Resume: 'mine.pdf', Cover: 'cover.pdf' });
    })()), T);

  it('the user\'s file is re-keyed by a remount first, then the page shows the field twice and the old input goes: the run stops, no agent upload', ungated(() => run(routes({ extra: cover, tail: dupDrop + remount('resume') }), async (t) => {
    await atReview(t);
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    await t.runner.page?.evaluate(() => document.getElementById('rm-resume')?.click());
    await (t.runner as unknown as { read(cold: boolean): Promise<unknown> }).read(true); // the remount's read moves the mark
    await dupRead(t);
    const n = s3(t.f);
    await oldGoes(t);
    await back(t);
    await stopsNoUpload(t, n);
  })()), T);

  it('a new document after the page showed the field twice: the user\'s file stays with the old document, the agent fills the new one', ungated(() => run(routes({ extra: cover, tail: dupDrop }), async (t) => {
    await atReview(t);
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('mine.pdf'), signal())).toBe('taken');
    await dupRead(t);
    const n = s3(t.f);
    await t.runner.page?.goto(t.f.url('/p'));
    await back(t);
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(n + 1); // the agent's own resume into the new document's field
    expect(review(t)).toMatchObject({ Resume: 'resume.pdf' });
  })()), T);

  it('the page shows the field twice during the attach upload (a read meanwhile), then the old input goes: the run stops on the one left, no agent upload', ungated(() => run(routes({ extra: cover, tail: dupDrop, s3: () => ({ html: 'ok', delayMs: 1500 }) }), async (t) => {
    await atReview(t);
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    const a = t.runner.attach(file('mine.pdf'), signal());
    await pause(400);
    await t.runner.page?.evaluate(() => (document.getElementById('dup')?.click(), ((document.getElementById('resume2') as HTMLInputElement).value = '')));
    await click(t.runner, '#upload-label-resume2 ~ * button:text-is("Attach")'); // the chooser's read sees both
    expect(await a).toBe('taken');
    const n = s3(t.f);
    await oldGoes(t);
    await back(t);
    await stopsNoUpload(t, n);
  })()), T);

  it('the user\'s earlier file in the old input never rides over the file they put into the new one', ungated(() => run(routes({ extra: cover, tail: dupDrop }), async (t) => {
    await atReview(t);
    await click(t.runner, '#upload-label-resume ~ * button:text-is("Attach")');
    await chooserAsk(t, 'Resume/CV');
    expect(await t.runner.attach(file('old.pdf'), signal())).toBe('taken');
    await t.runner.page?.evaluate(() => (document.getElementById('dup')?.click(), ((document.getElementById('resume2') as HTMLInputElement).value = '')));
    await click(t.runner, '#upload-label-resume2 ~ * button:text-is("Attach")'); // the chooser's read finds the field twice
    await until(() => t.runner.snapshot().ask?.from === 'page' && t.runner.snapshot().ask?.key !== undefined && t.runner.snapshot().ask?.label === 'Resume/CV', 'the second input\'s ask');
    await t.runner.page?.evaluate(() => document.getElementById('drop')?.click());
    expect(await t.runner.attach(file('new.pdf'), signal())).toBe('taken');
    await t.runner.page?.evaluate(() => ((document.getElementById('resume2') as HTMLInputElement).value = '')); // the page empties its input after its own upload (I4)
    const n = s3(t.f);
    await back(t);
    expect(t.h.state?.s).toBe('review');
    expect(s3(t.f)).toBe(n);
    expect(review(t)).toEqual({ Resume: 'new.pdf', Cover: 'cover.pdf' });
  })()), T);
});

describe('a required file field that stops showing (D2)', () => {
  // Greenhouse's widget after a choice: the whole control becomes a progress bar, with no input, no chip and no aria-required group.
  // It happens once the upload was answered 2xx: the agent's own (blocked) try leaves the field as it was.
  const bar = `<script>new MutationObserver(() => { const w = document.getElementById('resume')?.closest('.field-wrapper'); if (w && document.body.dataset.upload === '200') w.outerHTML = '<div class="field-wrapper"><div class="label">Resume/CV *</div><div role="progressbar" aria-valuenow="40" style="width:40%;height:8px;background:#999"></div></div>'; }).observe(document.body, { attributes: true });</script>`;
  const unreadOf = (t: T) => t.runner.snapshot().review?.unread ?? [];
  const reachReview = async (t: T) => {
    const n = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'review or stop', 30_000);
  };

  it('the field turned into a progress bar after the attach: the review lists Resume/CV as unread, never silent', run(routes({ tail: bar }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    expect(await t.runner.page?.locator('input[type=file]').count()).toBe(0);
    await reachReview(t);
    expect(t.h.state?.s).toBe('review');
    expect(t.runner.snapshot().review?.fields.some((x) => x.label.startsWith('Resume'))).toBe(false);
    expect(unreadOf(t)).toEqual(['Resume/CV *']);
  }), T);

  it('control: a field that stays shown with its file is not listed as unread', run(routes(), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    await reachReview(t);
    expect(t.h.state?.s).toBe('review');
    expect(unreadOf(t)).toEqual([]);
  }), T);

  it('a field the page removes while it moves to its next step is not listed (a multi-step form)', run(routes({ extra: '<div id="st">Step 1 of 2</div>', tail: '<button type="button" id="next" onclick="document.getElementById(\'st\').textContent = \'Step 2 of 2\'; document.getElementById(\'resume\').closest(\'.field-wrapper\').remove()">Next step</button>' }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    await t.runner.page?.locator('#next').click();
    await reachReview(t);
    expect(t.h.state?.s).toBe('review');
    expect(unreadOf(t)).toEqual([]);
  }), T);

  it('a new document of the site (a form without the field) does not list it: the field is judged in its own document', run({ ...routes({ tail: '<a id="lnk" href="/p2">Next page</a>' }), '/p2': { html: ghPage(GH_FIRST_NAME + '<div class="field-wrapper"><label for="em">Email *</label><input id="em" name="em" type="email" required></div>', { form }) } }, async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    t.runner.takeControl();
    await click(t.runner, '#lnk');
    await until(() => t.runner.page?.url().endsWith('/p2') === true, 'the new document');
    await reachReview(t);
    // The new document asks its own questions (no review yet): its read is what is judged.
    const latest = (t.runner as unknown as { latest: { doc: string; fields: { label: string }[]; unread: string[] } }).latest;
    expect(latest.fields.some((x) => x.label.startsWith('First Name'))).toBe(true);
    expect(latest.unread).toEqual([]);
  }), T);

  it('a file field the run never set a file into is not listed when the page removes it (a page that moves on)', run(routes({ extra: ghUpload('other', 'Other file', false), tail: '<button type="button" id="gone" onclick="document.getElementById(\'other\').closest(\'.field-wrapper\').remove()">Gone</button>' }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    await t.runner.page?.locator('#gone').click();
    await reachReview(t);
    expect(t.h.state?.s).toBe('review');
    expect(unreadOf(t)).toEqual([]);
  }), T);
});

describe('an attach on a chip host that raised no upload (D2)', () => {
  // The page takes the file into its input and raises no request: a real Greenhouse attach always uploads at once.
  // Only the first change (the agent's own, blocked try) raises an upload; the user's attach raises none.
  const quiet = { ...routes(), '/p': { html: ghPage(GH_FIRST_NAME + ghUpload('resume', 'Resume/CV', true), { form }) + script(0).replace('setTimeout(() => {', 'setTimeout(() => { if (window.__n = (window.__n ?? 0) + 1, window.__n > 1) return;') } };
  it('refused (no upload started), the step says so, the field is a refused one', withRunner(quiet, { stop: 'always', chipHosts: ['127.0.0.1'] }, async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toEqual({ refused: 'no upload started' });
    expect(texts(t.h).at(-1)).toContain('the page did not take r.pdf (no upload started)');
  }), T);

  it('control: the same page on a host that is not a chip host keeps the file until submit (taken)', withRunner(quiet, { stop: 'always' }, async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
  }), T);
});

describe('a resume group that becomes a chip with no input (the live Greenhouse widget)', () => {
  // After a 2xx upload the whole group is replaced by the chip: no input, still aria-required.
  const chipOnly = `<script>document.addEventListener('change', (e) => { if (e.target instanceof HTMLInputElement && e.target.type === 'file' && e.target.files?.length) window.__nm = e.target.files[0].name; }, true);
    new MutationObserver(() => { const w = document.getElementById('resume')?.closest('.field-wrapper'); if (w && document.body.dataset.upload === '200') w.outerHTML = ${JSON.stringify(ghUploaded('resume', 'Resume/CV', '__NAME__'))}.replace('__NAME__', window.__nm); }).observe(document.body, { attributes: true });</script>`;
  const chipHost = (r: Parameters<typeof withRunner>[0], body: (t: T) => Promise<void>) => withRunner(r, { stop: 'always', chipHosts: ['127.0.0.1'] }, body);
  const resumeRow = (t: T) => t.runner.snapshot().review?.fields.filter((x) => /resume/i.test(x.label));

  it('user attach: the review lists the chip\'s file under Resume/CV, and nothing is unread', chipHost(routes({ tail: chipOnly }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    const n = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'review or stop', 30_000);
    expect(t.h.state?.s).toBe('review');
    expect(resumeRow(t)).toEqual([expect.objectContaining({ label: 'Resume/CV', value: 'r.pdf', source: 'resume-file' })]);
    expect(t.runner.snapshot().review?.unread).toEqual([]);
  }), T);

  it('agent fill (the page takes the upload): the review lists the chip\'s file, once, and nothing is unread', ungated(() => chipHost(routes({ tail: chipOnly }), async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review' || t.h.state?.s === 'stopped', 'review or stop', 60_000);
    expect(t.h.state?.s).toBe('review');
    expect(resumeRow(t)).toHaveLength(1);
    expect(resumeRow(t)?.[0]).toMatchObject({ label: expect.stringMatching(/^Resume/), source: 'resume-file' });
    expect(resumeRow(t)?.[0]?.value).not.toBe('');
    expect(t.runner.snapshot().review?.unread).toEqual([]);
  })()), T);
});

describe('PR round 3 fixes', () => {
  const reachReview = async (t: T) => {
    const n = t.h.states.length;
    void t.runner.handBack();
    await until(() => t.h.states.length > n && t.h.state?.s !== 'running', 'review or stop', 30_000);
  };
  // After a 2xx upload any group becomes Greenhouse's input-less chip.
  const chipAll = (ids: string[], labels: string[]) => `<script>const nm = {}; document.addEventListener('change', (e) => { if (e.target instanceof HTMLInputElement && e.target.type === 'file' && e.target.files?.length) nm[e.target.id] = e.target.files[0].name; }, true);
    new MutationObserver(() => { if (document.body.dataset.upload !== '200') return; ${JSON.stringify(ids)}.forEach((id, i) => { const w = document.getElementById(id)?.closest('.field-wrapper'); if (w && nm[id]) w.outerHTML = ${JSON.stringify(ghUploaded('__ID__', '__LABEL__', '__NAME__'))}.replaceAll('__ID__', id).replace('__LABEL__', ${JSON.stringify(labels)}[i]).replace('__NAME__', nm[id]); }); }).observe(document.body, { attributes: true });</script>`;
  const cover = ghUpload('cover', 'Cover Letter', false);

  it('R3-2: a Cover Letter chip the user attached is not listed as the resume; the resume chip still is', withRunner(routes({ extra: cover, tail: chipAll(['resume', 'cover'], ['Resume/CV', 'Cover Letter']) }), { stop: 'always', chipHosts: ['127.0.0.1'] }, async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    t.runner.takeControl();
    await click(t.runner, '#upload-label-cover ~ * button:text-is("Attach")');
    await until(() => t.runner.snapshot().ask?.from === 'page' && t.runner.snapshot().ask?.label === 'Cover Letter', 'cover ask');
    expect(await t.runner.attach(file('cover.pdf'), signal())).toBe('taken');
    await reachReview(t);
    const rows = (t.runner.snapshot().review?.fields ?? []).filter((x) => /resume|cover/i.test(x.label));
    expect(rows.map((x) => [x.label, x.value, x.source])).toEqual([['Resume/CV', 'r.pdf', 'resume-file'], ['Cover Letter', 'cover.pdf', 'asked']]);
  }), T);

  const setIntoOf = (t: T) => Object.keys((t.runner as unknown as { setInto: object }).setInto);
  const onSubmit = (js: string) => `<script>document.getElementById("application-form").addEventListener("submit", (e) => { e.preventDefault(); ${js} }, true);</script>`;
  const STEP2 = `document.querySelector('.application--questions').innerHTML = '<div class="field-wrapper"><label for="city">City</label><input id="city" name="city" type="text"></div>';`;
  const BAR = `document.getElementById('resume').closest('.field-wrapper').outerHTML = '<div class=field-wrapper><div class=progress>Uploading r.pdf 40%</div></div>'`;
  const barBtn = `<button type="button" id="bar" onclick="${BAR}">bar</button>`;
  const attached = async (t: T) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    await reachReview(t);
    expect(t.h.state?.s).toBe('review');
  };

  it('R3-1: the form really moves on (step 2 replaces step 1, no step text): the earlier resume is forgotten and not listed unread', run(routes({ tail: onSubmit(STEP2) }), async (t) => {
    await attached(t);
    expect(setIntoOf(t)).toHaveLength(1);
    t.runner.approve();
    await until(() => t.runner.snapshot().page === 2, 'page 2', 90_000);
    await until(() => setIntoOf(t).length === 0, 'forgotten', 10_000);
    expect(t.runner.snapshot().review?.unread ?? []).toEqual([]);
  }), 150_000);

  it('R4-1 no-move: a release that moves nothing keeps the set resume; it turns into a progress bar and is listed unread', run(routes({ tail: onSubmit('') + barBtn }), async (t) => {
    await attached(t);
    t.runner.approve();
    await until(() => t.h.state?.s === 'waiting', 'no-move', 90_000);
    expect(setIntoOf(t)).toHaveLength(1);
    await t.runner.page?.locator('#bar').click();
    t.runner.takeControl();
    await reachReview(t);
    expect(t.runner.snapshot().review?.unread).toEqual(['Resume/CV *']);
  }), 150_000);

  it('R4-1 stuck: the submit removes the resume group and nothing else moves: the set resume is kept and listed unread', run(routes({ tail: onSubmit(`document.getElementById("resume").closest(".field-wrapper").remove();`) }), async (t) => {
    await attached(t);
    t.runner.approve();
    await until(() => t.h.state?.s === 'waiting', 'stuck', 90_000);
    expect(setIntoOf(t)).toHaveLength(1);
    t.runner.takeControl();
    await reachReview(t);
    expect(t.runner.snapshot().review?.unread).toEqual(['Resume/CV *']);
  }), 150_000);

  it('R5-1 (U3): a same-step re-render renames every other input and the resume group becomes a progress bar: still listed unread', run(routes({ extra: '<div class="field-wrapper"><label for="ln">Last Name *</label><input id="ln" name="ln" required></div>', tail: '<button type="button" id="mut" onclick="' + (`document.querySelectorAll('.application--questions input:not([type=file])').forEach((el) => { el.setAttribute('name', 'f_' + el.id + '_r2'); }); ` + BAR).replace(/"/g, '&quot;') + '">mut</button>' }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    t.runner.takeControl();
    await t.runner.page?.locator('#mut').click();
    await reachReview(t);
    expect(t.runner.snapshot().review?.unread).toEqual(['Resume/CV *']);
  }), T);

  it('R4-2: the user presses Next under Take control and the form moves to step 2: no false unread', run(routes({ tail: '<button type="button" id="nx" onclick="' + STEP2.replace(/"/g, '&quot;') + '">Next step</button>' }), async (t) => {
    await stopped(t);
    expect(await t.runner.attach(file(), signal())).toBe('taken');
    await t.runner.page?.locator('#nx').click();
    await reachReview(t);
    expect(setIntoOf(t)).toHaveLength(0);
    expect(t.runner.snapshot().review?.unread ?? []).toEqual([]);
  }), T);

  it('a chip the site itself showed (nothing set by the run) is the resume only when its label says so, else the site\'s own (profile)', withRunner({ ...routes(), '/p': { html: ghPage(GH_FIRST_NAME + '<div class="field-wrapper"><label for="ln">Last Name *</label><input id="ln" name="ln" required></div><div class="field-wrapper"><label for="em">Email *</label><input id="em" name="em" type="email" required></div>' + ghUploaded('resume', 'Resume/CV', 'site.pdf') + ghUploaded('cover', 'Cover Letter', 'site-cover.pdf'), { form }) } }, { stop: 'always', chipHosts: ['127.0.0.1'] }, async (t) => {
    void t.runner.run(t.f.url('/p'));
    await until(() => t.h.state?.s === 'review' || t.h.state?.s === 'stopped', 'review or stop', 60_000);
    expect(t.h.state?.s).toBe('review');
    const rows = (t.runner.snapshot().review?.fields ?? []).filter((x) => /resume|cover/i.test(x.label));
    expect(rows.map((x) => [x.label, x.source])).toEqual([['Resume/CV', 'resume-file'], ['Cover Letter', 'profile']]);
    expect(t.runner.snapshot().review?.answered).toBe(0);
  }), T);
});
