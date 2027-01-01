// Gate.allowAttach on real headless Chrome: while set, one page's multipart XHR/Fetch (its main frame, and its dedicated
// worker) passes as a draft; a subframe, another page and everything else is decided as without it.
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { eventsOf, type Forms, type Gated, seen, withGated } from '../fill/test/forms';

const T = 30_000;
/** A multipart POST of one file part (or the given method/headers) from `where`; resolves 'ok' or 'fail'. */
const upload = (where: Page | ReturnType<Page['frames']>[number], path = '/up', init: { method?: string; headers?: Record<string, string>; body?: 'form' | 'json' } = {}) =>
  where.evaluate(
    ([p, i]) => {
      const fd = new FormData();
      fd.append('file', new Blob(['resume']), 'cv.txt');
      return fetch(p, { method: i.method ?? 'POST', headers: i.headers, body: i.method === 'GET' ? undefined : i.body === 'json' ? '{}' : fd }).then(() => 'ok', () => 'fail');
    },
    [path, init] as const,
  );
const targetId = async ({ ctx }: Gated, page: Page) => (await (await ctx.newCDPSession(page)).send('Target.getTargetInfo')).targetInfo.targetId;
const FRAME = { '/frame': { html: '<p>frame</p>' } };
const run = (body: (f: Forms, g: Gated, id: string) => Promise<void>) =>
  withGated({ '/': { html: '<p>page</p>' }, '/up': { html: 'ok' }, ...FRAME }, {}, async (f, g) => {
    await g.page.goto(f.url('/'));
    await body(f, g, await targetId(g, g.page));
  });
const ups = (f: Forms) => f.sends().filter((s) => s === 'POST /up');
const last = (g: Gated) => g.gate.passes().at(-1);

describe('gate: allowAttach', () => {
  it('(a) allowance set: the page multipart passes as a draft', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      expect(await upload(g.page)).toBe('ok');
      expect(ups(f)).toHaveLength(1);
      expect(last(g)).toMatchObject({ method: 'POST', path: '/up', draft: true });
    }), T);

  it('without an allowance the same upload fails', () =>
    run(async (f, g) => {
      expect(await upload(g.page)).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);

  it('(b) a document form POST (multipart) is not let through', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      await g.page.evaluate(() => {
        document.body.innerHTML = '<form id=d method=post action=/up-doc enctype=multipart/form-data><input name=a value=1></form>';
        (document.getElementById('d') as HTMLFormElement).submit();
      });
      await seen(f, g.gate, 'POST', '/up-doc');
      expect(eventsOf(g.gate)).toContainEqual(expect.objectContaining({ verdict: '204', method: 'POST', path: '/up-doc' }));
      expect(f.sends()).not.toContain('POST /up-doc');
      expect(g.gate.passes().some((p) => p.path === '/up-doc')).toBe(false);
    }), T);

  it('(c) a JSON POST fails', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      expect(await upload(g.page, '/up', { headers: { 'content-type': 'application/json' }, body: 'json' })).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);

  it('a content type that only starts like multipart/form-data fails', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      expect(await upload(g.page, '/up', { headers: { 'content-type': 'multipart/form-datax' }, body: 'json' })).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);

  it('a GET carrying a multipart content type is not recorded as a draft (the gate passes a GET as ever)', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      expect(await upload(g.page, '/up', { method: 'GET', headers: { 'content-type': 'multipart/form-data; boundary=x' } })).toBe('ok');
      expect(g.gate.passes().some((p) => p.draft)).toBe(false);
    }), T);

  it('(d) an iframe multipart fails', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      await g.page.evaluate(() => new Promise((r) => { const i = document.createElement('iframe'); i.src = '/frame'; i.onload = () => r(0); document.body.append(i); }));
      expect(await upload(g.page.frames().find((x) => x !== g.page.mainFrame()) ?? g.page.mainFrame())).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);

  it("the page's own dedicated worker passes while set and fails after clear()", () =>
    run(async (f, g, id) => {
      const clear = g.gate.allowAttach(id);
      const post = () =>
        g.page.evaluate(
          () =>
            new Promise((res) => {
              const src = `const fd=new FormData();fd.append('file',new Blob(['resume']),'cv.txt');fetch('${location.origin}/up',{method:'POST',body:fd}).then(()=>postMessage('ok'),()=>postMessage('fail'))`;
              const w = new Worker(URL.createObjectURL(new Blob([src])));
              w.onmessage = (m) => res(m.data);
            }),
        );
      expect(await post()).toBe('ok');
      expect(last(g)).toMatchObject({ path: '/up', draft: true });
      clear();
      expect(await post()).toBe('fail');
      expect(ups(f)).toHaveLength(1);
    }), T);

  it('(e) another page fails, and the allowed page still passes', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      const other = await g.ctx.newPage();
      await other.goto(f.url('/'));
      expect(await upload(other)).toBe('fail');
      expect(ups(f)).toHaveLength(0);
      expect(await upload(g.page)).toBe('ok');
    }), T);

  it('(f) after clear() it fails; a replaced clear() does not clear the newer allowance', () =>
    run(async (f, g, id) => {
      const clear1 = g.gate.allowAttach(id);
      const clear2 = g.gate.allowAttach(id);
      clear1();
      expect(await upload(g.page)).toBe('ok');
      clear2();
      expect(await upload(g.page)).toBe('fail');
      expect(ups(f)).toHaveLength(1);
    }), T);

  it('a second call moves the allowance to the new page', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      const other = await g.ctx.newPage();
      await other.goto(f.url('/'));
      g.gate.allowAttach(await targetId(g, other));
      expect(await upload(g.page)).toBe('fail');
      expect(await upload(other)).toBe('ok');
    }), T);

  it('(g) after a user click, the upload is decided by the window, not as a draft', () =>
    run(async (f, g, id) => {
      g.gate.armUser();
      g.gate.allowAttach(id);
      g.gate.noteUserAction('click');
      expect(await upload(g.page)).toBe('ok');
      expect(last(g)).toMatchObject({ path: '/up', window: 'user' });
      expect(last(g)?.draft).toBeFalsy();
    }), T);

  it.each(['key', 'text'] as const)('(g) a user %s clears it too', (kind) =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      g.gate.noteUserAction(kind);
      expect(await upload(g.page)).toBe('fail');
    }), T);

  it.each(['wheel', 'back', 'reload'] as const)('(h) a user %s leaves it set', (kind) =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      g.gate.noteUserAction(kind);
      expect(await upload(g.page)).toBe('ok');
      expect(last(g)).toMatchObject({ path: '/up', draft: true });
    }), T);

  it('(i) reset() clears it', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      g.gate.reset();
      expect(await upload(g.page)).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);

  it('forget() clears it', () =>
    run(async (f, g, id) => {
      g.gate.allowAttach(id);
      g.gate.forget();
      expect(await upload(g.page)).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);

  it('(r) a reservation (no page yet) passes nothing; .to() names the page and it passes', () =>
    run(async (f, g, id) => {
      const allow = g.gate.allowAttach();
      expect(await upload(g.page)).toBe('fail');
      allow.to(id);
      expect(await upload(g.page)).toBe('ok');
      expect(last(g)).toMatchObject({ path: '/up', draft: true });
    }), T);

  it.each([
    ['a click', (g: Gated) => g.gate.noteUserAction('click')],
    ['reset()', (g: Gated) => g.gate.reset()],
    ['forget()', (g: Gated) => g.gate.forget()],
    ['its own clear()', (_g: Gated, clear: () => void) => clear()],
  ] as const)('(r) %s before .to() ends the reservation: naming the page later opens nothing', (_n, end) =>
    run(async (f, g, id) => {
      const allow = g.gate.allowAttach();
      end(g, allow);
      allow.to(id);
      expect(await upload(g.page)).toBe('fail');
      expect(ups(f)).toHaveLength(0);
    }), T);
});
