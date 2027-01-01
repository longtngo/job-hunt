// A plus whose job is already in Job hunt, in a real Chrome: marked without a click, silent when the app is off, and
// nothing about it reaches the page.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Frame, Page } from 'playwright';
import { launchWithExtension, seedRules, type Harness } from './harness';
import { TEXTS } from '../src/texts';
import { axNames, badgeClasses, settle, tabToPlus, waitForPluses } from './plus';

const job = (n: number | string): string => `https://jobs.lever.co/acme/${n}`;
const list = (urls: string[]): string => `<!doctype html><html><body><ul>${urls.map((u) => `<li><a href="${u}">Engineer</a></li>`).join('')}</ul></body></html>`;

describe('a plus for a job already in Job hunt (real Chrome)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await launchWithExtension();
    await seedRules(h.worker);
  });
  beforeEach(() => {
    h.api.known.clear();
    h.api.lookups.length = 0;
    h.api.lookupGate = null;
  });
  afterAll(async () => {
    await h.close();
  });

  const posts = (): number => h.api.requests.filter((r) => r.method === 'POST' && r.path === '/api/jobs').length;
  /** A page on a job site, with these links; its address is made up and nothing leaves this computer. */
  const open = async (urls: string[], at = 'https://jobs.lever.co/acme', html = list(urls)): Promise<Page> => {
    const page = await h.context.newPage();
    await page.route(at, (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(at, { waitUntil: 'load' });
    await waitForPluses(page, urls.length);
    return page;
  };

  it('is marked on load, every other link to the same job too, and adding one still works', async () => {
    h.api.known.add(job(1));
    const page = await open([job(1), job(2), `${job(1)}?ref=home`, job(1)]);
    await expect.poll(() => badgeClasses(page)).toEqual(['badge known', 'badge', 'badge known', 'badge known']);
    expect((await axNames(page)).filter((n) => n === TEXTS.known)).toHaveLength(3);
    expect(h.api.lookups).toEqual([[job(1), job(2)]]);
    const before = posts();
    const plus = page.locator('span[data-jh-plus]');
    await plus.nth(0).click();
    await plus.nth(1).click();
    await expect.poll(() => badgeClasses(page)).toEqual(['badge known', 'badge ok', 'badge known', 'badge known']);
    expect(posts(), 'the known one was posted, or the new one was not').toBe(before + 1);
    await page.close();
  });

  it('a page that is no job site asks nothing, nor does a frame it makes, and its pluses still send', async () => {
    h.api.known.add(job(5));
    const doc = list([job(5)]);
    const page = await open([job(5)], 'https://careers.acme.test/jobs', doc.replace('</body>', `<iframe srcdoc='${doc}'></iframe><iframe id="blank"></iframe></body>`));
    await page.evaluate((d) => ((document.getElementById('blank') as HTMLIFrameElement).contentDocument as Document).body.insertAdjacentHTML('beforeend', d), doc);
    // Longer than a page would wait before it asks, and every link swapped for a new one meanwhile.
    for (let n = 0; n < 10; n += 1) {
      await page.evaluate((u) => document.querySelectorAll('a').forEach((a) => (a.href = u)), job(n % 2 ? 5 : 6));
      await page.waitForTimeout(100);
    }
    expect(h.api.lookups).toEqual([]);
    expect(await badgeClasses(page)).toEqual(['badge']);
    const before = posts();
    await page.locator('span[data-jh-plus]').nth(0).click();
    await expect.poll(() => badgeClasses(page)).toEqual(['badge ok']);
    expect(posts()).toBe(before + 1);
    await page.close();
  });

  it('a job site inside a frame of another page asks for itself', async () => {
    h.api.known.add(job(7));
    const page = await h.context.newPage();
    await page.route('https://jobs.lever.co/acme', (route) => route.fulfill({ contentType: 'text/html', body: list([job(7), job(8)]) }));
    await page.goto(await h.serveFixture(`${list([job(9)])}<iframe src="https://jobs.lever.co/acme"></iframe>`), { waitUntil: 'load' });
    await expect.poll(() => h.api.lookups).toEqual([[job(7), job(8)]]);
    // Another site's frame is a process of its own: it has its own tree.
    const cdp = await h.context.newCDPSession(page.frame({ url: 'https://jobs.lever.co/acme' }) as Frame);
    const known = async () => (await cdp.send('Accessibility.getFullAXTree', {})).nodes.filter((n) => n.role?.value === 'button' && n.name?.value === TEXTS.known).length;
    await expect.poll(known).toBe(1);
    expect(await badgeClasses(page)).toEqual(['badge']);
    await page.close();
  });

  it('links added later are asked about, and only those', async () => {
    const page = await open([job(10)]);
    await expect.poll(() => h.api.lookups.length).toBe(1);
    h.api.known.add(job(11));
    await page.evaluate((u) => document.querySelector('ul')?.insertAdjacentHTML('beforeend', `<li><a href="${u}">Later</a></li>`), job(11));
    await expect.poll(() => badgeClasses(page)).toEqual(['badge', 'badge known']);
    expect(h.api.lookups).toEqual([[job(10)], [job(11)]]);
    await page.close();
  });

  it('an answer that comes after a click does not touch what the click did', async () => {
    let let_go = (): void => undefined;
    h.api.lookupGate = new Promise((r) => (let_go = r));
    h.api.known.add(job(20)).add(job(21));
    const page = await open([job(20), job(21)]);
    await expect.poll(() => h.api.lookups.length).toBe(1);
    await page.locator('span[data-jh-plus]').nth(0).click();
    await expect.poll(() => badgeClasses(page)).toEqual(['badge ok', 'badge']);
    let_go();
    await expect.poll(() => badgeClasses(page)).toEqual(['badge ok', 'badge known']);
    await page.close();
  });

  it('with the app off the pluses stay, and no message, error or X shows', async () => {
    const errors: string[] = [];
    h.context.on('weberror', (e) => errors.push(String(e.error())));
    const lines = h.consoleLines.length;
    await h.worker.evaluate(() => chrome.storage.local.set({ address: 'http://127.0.0.1:9' }));
    try {
      const page = await open([job(30)]);
      await page.waitForTimeout(800);
      expect(await badgeClasses(page)).toEqual(['badge']);
      expect(await axNames(page)).toContain(TEXTS.plusLabel);
      expect(errors).toEqual([]);
      expect(h.consoleLines.slice(lines).filter((l) => l.text.startsWith('[jh]'))).toEqual([]);
      await page.close();
    } finally {
      await h.worker.evaluate((address) => chrome.storage.local.set({ address }), h.api.origin);
    }
  });

  it('a known and an unknown link read the same to the page: no event, box, style or focus differs', async () => {
    let let_go = (): void => undefined;
    h.api.lookupGate = new Promise((r) => (let_go = r));
    h.api.known.add(job(40));
    const page = await open([job(40), job(41)]);
    await page.evaluate(() => {
      const w = window as unknown as { __saw: string[]; __look: () => unknown[] };
      w.__saw = [];
      const hosts = Array.from(document.querySelectorAll<HTMLElement>('span[data-jh-plus]'));
      for (const t of ['transitionrun', 'transitionend', 'animationstart', 'focusin', 'slotchange', 'load'])
        for (const target of [window, ...hosts]) target.addEventListener(t, (e) => w.__saw.push(e.type), true);
      new MutationObserver((r) => w.__saw.push(...r.map((x) => x.type))).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      new ResizeObserver(() => w.__saw.push('resize')).observe(hosts[0] as Element);
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__saw.push(e.entryType))).observe({ type: 'layout-shift' });
      w.__look = () =>
        hosts.map((el) => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return [
            el.outerHTML, el.shadowRoot, el.innerText, el.title, el.tabIndex, el.scrollWidth, el.scrollHeight, r.width, r.height,
            r.left - (el.previousElementSibling?.getBoundingClientRect().right ?? 0),
            document.elementFromPoint(r.left + 9, r.top + 9) === el,
            document.getAnimations().length, el.getAnimations({ subtree: true }).length,
            Array.from(s).map((k) => s.getPropertyValue(k)).join(),
          ];
        });
    });
    await settle(page);
    const look = () => page.evaluate(() => (window as unknown as { __look: () => unknown[] }).__look());
    const before = await look();
    await page.evaluate(() => ((window as unknown as { __saw: string[] }).__saw = []));
    let_go();
    await expect.poll(() => badgeClasses(page)).toEqual(['badge known', 'badge']);
    await settle(page);
    const [known, unknown] = await look();
    expect(known).toEqual(unknown);
    expect([known, unknown], 'the answer changed something the page can read').toEqual(before);
    expect(await page.evaluate(() => (window as unknown as { __saw: string[] }).__saw)).toEqual([]);
    // Both stay tab stops: focus is something a page can watch.
    for (const i of [0, 1]) {
      expect(await tabToPlus(page)).toBe(true);
      expect(await page.evaluate(() => Array.from(document.querySelectorAll('span[data-jh-plus]')).indexOf(document.activeElement as Element))).toBe(i);
    }
    await page.close();
  });

  it('is not in what a person copies: a page reads the pasted HTML', async () => {
    h.api.known.add(job(50));
    const page = await open([job(50), job(51)]);
    await expect.poll(() => badgeClasses(page)).toEqual(['badge known', 'badge']);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<textarea></textarea>');
      document.addEventListener('paste', (e) => (document.title = e.clipboardData?.getData('text/html') ?? ''));
    });
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+C');
    await page.locator('textarea').click();
    await page.keyboard.press('Control+V');
    const html = await page.title();
    expect(html).toContain(job(50));
    expect(html).not.toMatch(/badge|Job hunt/);
    await page.close();
  });
});
