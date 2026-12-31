import { expect, test, type Page } from '@playwright/test';
import { patientMenus } from './support';

test.beforeEach(({ page }) => patientMenus(page));

// The career page made long, so an element placed against the page instead of its pane shows.
const AT = Date.parse('2026-05-01T09:00:00.000Z');
const line = (id: string, text: string) => ({ id, text, source: 'resume' as const });
const CAREER = {
  on: true, state: 'done', error: null, reading: [],
  resume: { at: AT }, linkedin: { at: AT, older: false },
  questions: [],
  career: {
    jobs: Array.from({ length: 8 }, (_, i) => ({
      id: `j${i}`, source: 'resume', title: 'Engineer', employer: `Company ${i}`, place: 'Berlin', dates: `Jan 20${10 + (i % 9)} - Present`,
      lines: [line(`l${i}a`, 'Built the billing service'), line(`l${i}b`, 'Ran the nightly reports')],
      skills: [],
    })),
    education: [{ id: 'e1', source: 'resume', status: 'in', degree: 'BSc', school: 'State University', year: '2016' }],
    certifications: [{ id: 'k1', source: 'resume', status: 'in', name: 'Cloud Basics', issuer: 'Acme Cloud', year: '2024' }],
    summary: [line('s1', 'I build web services.')],
    lists: [],
  },
  unplaced: [], news: null, added: 0, gone: 0,
};

const PAGES = ['profile', 'career', 'skills', 'scoring', 'learned', 'apply', 'integrations', 'ai-tools', 'app', 'extension', 'labs'] as const;

/**
 * The document must not scroll, and on a desktop only the pane may scroll. A text area, the skills report grid
 * (`max-h-75`) and the settings list scroll on purpose and are skipped. An element counts as sticking out only when
 * nothing clips it: an in-flow element is clipped by any scroll or hidden box; an absolutely placed one only by boxes
 * at or below its containing block, so one placed against the page escapes the pane. Returns the faults, empty when fine.
 */
async function scrollFaults(page: Page, section: string, phone: boolean): Promise<string[]> {
  return page.evaluate(({ section, phone }) => {
    const inner = window.innerHeight;
    const doc = document.scrollingElement!;
    const faults: string[] = [];
    const overflowing = (e: Element) => { const s = getComputedStyle(e as HTMLElement); return s.overflowY !== 'visible' || s.overflowX !== 'visible'; };
    const block = (e: Element) => {
      const s = getComputedStyle(e as HTMLElement);
      if (s.position === 'static' || s.position === 'relative' || s.position === 'sticky') return { inFlow: true, cb: null as Element | null };
      let a: Element | null = e.parentElement;
      while (a) {
        const s2 = getComputedStyle(a as HTMLElement);
        if (s2.position !== 'static' || s2.transform !== 'none' || s2.filter !== 'none' || s2.perspective !== 'none' || (s2.willChange && s2.willChange !== 'auto') || (s2.contain && s2.contain !== 'none')) return { inFlow: false, cb: a };
        a = a.parentElement;
      }
      return { inFlow: false, cb: null };
    };
    const clipped = (e: Element) => {
      const { inFlow, cb } = block(e);
      for (let a: Element | null = e.parentElement; a; a = a.parentElement) {
        if (!overflowing(a)) continue;
        if (inFlow) return true;
        if (cb && (cb === a || !cb.contains(a))) return true;
      }
      return false;
    };
    if (doc.scrollHeight > inner) {
      let worst: { bottom: number; what: string } | null = null;
      for (const e of document.querySelectorAll<HTMLElement>('body *')) {
        const r = e.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > inner + 1 && !clipped(e)) {
          const what = `${e.tagName}.${(e.getAttribute('class') ?? '').slice(0, 90)}`;
          if (!worst || r.bottom > worst.bottom) worst = { bottom: r.bottom, what };
        }
      }
      faults.push(`${section}: the document scrolls (${doc.scrollHeight} > ${inner}), lowest sticking out: ${worst ? `${worst.what} at ${Math.round(worst.bottom)}` : 'nothing found'}`);
    }
    if (!phone) {
      const panel = document.querySelector('[role="tabpanel"][data-state="active"]');
      const list = document.querySelector('[aria-label="Settings pages"]')?.parentElement;
      const pane = list?.parentElement?.lastElementChild ?? null;
      const boxes = panel ? [panel, ...panel.querySelectorAll<HTMLElement>('*')] : [];
      const scrolls = boxes.filter((e) => {
        const s = getComputedStyle(e);
        if (s.overflowY !== 'auto' && s.overflowY !== 'scroll') return false;
        if (e.scrollHeight <= e.clientHeight + 1) return false;
        if (e.tagName === 'TEXTAREA') return false;
        if (e.classList.contains('max-h-75')) return false;
        return true;
      }).filter((e) => e !== list);
      if (scrolls.length > 1 || (scrolls.length === 1 && scrolls[0] !== pane)) {
        faults.push(`${section}: ${scrolls.length} boxes scroll: ${scrolls.map((e) => `${e.tagName}.${(e.getAttribute('class') ?? '').slice(0, 60)}`).join(', ')}`);
      }
    }
    return faults;
  }, { section, phone });
}

for (const [w, h] of [[1440, 900], [1280, 800], [840, 800], [390, 844]] as const) {
  test(`every settings page keeps one scrollbar at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.route('**/api/career', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: CAREER }) : route.continue()));
    const faults: string[] = [];
    for (const section of PAGES) {
      await page.goto(`/?tab=settings&section=${section}`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
      if (section === 'career') await expect(page.locator('[data-f="career-jobs"]')).toBeVisible();
      faults.push(...(await scrollFaults(page, section, w < 840 || h < 480)));
    }
    expect(faults).toEqual([]);
  });
}