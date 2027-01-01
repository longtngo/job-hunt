import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/** Two frames: Chromium moves focus off a removed or disabled element at its next rendering update, not when the DOM changes. */
export const frames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Nothing reaches past the active tab panel's right edge. Every element, not the document alone: the panel scrolls on its own
 * (overflow-auto) and a card clips (overflow-hidden), so what overflows inside them never widens the document.
 * An element inside a tab list, or the Inbox's section row (not the list or row itself), that really scrolls sideways (overflow-x auto or scroll, and wider inside than
 * out) is skipped, as both do by design; nothing else is: a table wrapper that scrolls, or a tab list that does not scroll, is still measured.
 * It waits as an expect does: after a resize the page picks its layout in script, a moment later. */
export const noOverflow = (page: Page) => page.waitForFunction(() => {
  const p = document.querySelector('[role="tabpanel"][data-state="active"]');
  if (!p) return false;
  const right = p.getBoundingClientRect().right;
  const scrollsSideways = (e: Element) => {
    const list = e.parentElement?.closest('[role="tablist"], [role="group"][aria-label="Show"]');
    return !!list && ['auto', 'scroll'].includes(getComputedStyle(list).overflowX) && list.scrollWidth > list.clientWidth;
  };
  return document.documentElement.scrollWidth <= window.innerWidth && [...p.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= right + 1 || scrollsSideways(e));
}, undefined, { timeout: 5000 }).then(() => true, (e: Error) => { if (e.name === 'TimeoutError') return false; throw e; });

/** The lowest WCAG contrast among `loc`'s elements, from the colours the browser computed: each text colour faded by its own and its
 * ancestors' opacity over the nearest opaque background. A translucent background is refused, not guessed at. */
export const contrast = async (loc: Locator) => {
  await loc.first().waitFor(); // evaluateAll does not wait: measured before the list renders, it would find nothing
  return measure(loc);
};
const measure = (loc: Locator) => loc.evaluateAll((els) => {
  const rgba = (c: string) => {
    const m = c.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
    if (!m) throw new Error(`not an rgb colour: ${c}`);
    return { v: [m[1], m[2], m[3]].map(Number), a: m[4] == null ? 1 : Number(m[4]) };
  };
  const lum = (v: number[]) => {
    const [r, g, b] = v.map((x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  if (!els.length) throw new Error('no element to measure');
  return Math.min(...els.map((el) => {
    let bg: number[] | null = null;
    let fade = 1;
    for (let e: Element | null = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      fade *= Number(cs.opacity);
      const c = rgba(cs.backgroundColor);
      if (!bg && c.a === 1) bg = c.v;
      else if (!bg && c.a > 0) throw new Error(`translucent background: ${cs.backgroundColor}`);
    }
    bg ??= [255, 255, 255];
    const f = rgba(getComputedStyle(el).color);
    const a = f.a * fade;
    const fg = f.v.map((x, i) => x * a + (bg as number[])[i] * (1 - a));
    const [x, y] = [lum(fg), lum(bg)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }));
});

/** A job as GET /api/jobs lists it, for specs that answer the API themselves. */
export const job = (id: number, company: string, o: object = {}) => ({
  id, url: `https://example.com/focus/${id}`, status: 'ingested', outcome: null, company, companySource: 'post', via: [], title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: null, salaryShort: null, techs: ['Go'], score: 9 - id / 10, stale: false, unscored: false, dealbreakerHit: false,
  statusChangedAt: '2026-11-01T10:00:00.000Z', roundCount: 0, why: 'Fits.', archived: false, isNew: false, byHand: false, ratedByYou: 0, scoreYours: false, researchSkipped: null, duplicateOf: null,
  followUpOn: null, followUpReason: null, hasChat: false, ...o,
});
/** The same job as GET /api/jobs/:id returns it. */
export const detail = (j: ReturnType<typeof job>) => ({
  ...j, notes: '', timeline: [], noProfile: false, rounds: [], profileVersion: null, scoredAt: null, pasted: false, parse: null, postRange: null, companyResearch: null,
  skillScore: null, skillCounts: null, scoreShare: null, scoreLine: 6,
  scoreDetail: { score: j.score, rationale: 'Fits.', strengths: [], gaps: [], dealbreakersHit: [] }, yourScores: {},
});

/** Open Settings from the profile menu: the avatar button, then one of its two items. */
export const openSettings = async (page: Page, item: 'Profile & settings' | 'Accounts' = 'Profile & settings') => {
  await page.getByRole('button', { name: /^Profile menu/ }).click();
  await page.getByRole('menuitem', { name: item }).click();
};

/** A page in the list of Settings pages, by the start of its name. */
export const settingsPage = (page: Page, name: string) => page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: new RegExp(`^${name}`) });

/** A finger, as real touch events (Chromium only): down at `at` (0-1 along `on`), 12 moves by dx/dy, up. A tap with dx = dy = 0. */
export async function touch(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return async (on: Locator, at: number, dx: number, dy: number) => {
    const b = (await on.boundingBox())!;
    const [x, y] = [b.x + b.width * at, b.y + b.height / 2];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    if (dx || dy) for (let i = 1; i <= 12; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 12, y: y + (dy * i) / 12 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
}

/** The box around the open job: the pane beside the Inbox's list, the phone's page, or the Board's side sheet. */
export const jobBox = (page: Page) => page.locator('[data-job-host]:visible, [data-slot="sheet-content"]');

/** "After you decide on a job: Stay", for a spec about what happens to the job itself (the default opens the next one). Before goto. */
export const stay = (page: Page) => page.addInitScript(() => localStorage.setItem('jh.afterMove', '"stay"'));

/** The message bar ignores a pointer for its first 350 ms, so a second click aimed at what stood there does nothing. */
export const barReady = (page: Page) => page.waitForTimeout(400);

/** Takes back a finished job's reason or note: learning.spec counts every job commented on. */
export async function dropNote(request: APIRequestContext, id: number) {
  const { doneMove } = (await (await request.get(`/api/jobs/${id}`)).json()) as { doneMove?: { eventId: number; note: string | null } };
  if (doneMove?.note) expect((await request.patch(`/api/jobs/${id}/status/note`, { headers: { 'x-job-hunt': '1' }, data: { eventId: doneMove.eventId, note: '' } })).ok()).toBe(true);
}

const patched = new WeakSet<object>();
/**
 * A person reads a menu before picking: a locator's click and tap wait until what has just been opened takes presses (`data-just-opened`,
 * lib/too-soon). Raw mouse and touchscreen presses are a double press and never wait. Call once per spec file, in `beforeEach`.
 */
export function patientMenus(page: Page) {
  const proto = Object.getPrototypeOf(page.locator('html')) as Record<'click' | 'tap', (this: Locator, o?: object) => Promise<void>>;
  if (patched.has(proto)) return;
  patched.add(proto);
  for (const k of ['click', 'tap'] as const) {
    const real = proto[k];
    proto[k] = async function (o) {
      // A locator that does not resolve is left to the press itself, which says so.
      await this.evaluate((e) => new Promise<void>((done) => { const t = () => (e.closest('[data-just-opened]') ? setTimeout(t, 50) : done()); t(); }), undefined, { timeout: 5000 }).catch(() => undefined);
      return real.call(this, o);
    };
  }
}
