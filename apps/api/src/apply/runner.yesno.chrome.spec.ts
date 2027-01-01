// The runner presses an Ashby Yes/No pair on real headless Chrome behind the gate: the answer counts only once the page
// shows the button pressed, and a button already pressed is never clicked again (a click toggles it off).
import type { LanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import type { ApplyRunner } from './runner';
import { ASHBY_CSS, ASHBY_LIVE } from '../fill/test/ashby-live';
import { eventsOf, ind, NE, OK_PAGE } from '../fill/test/forms';
import { posts, withRunner } from './test/host';

const T = 60_000;
const TITLE = 'Are you authorized to work in the United States?';
/** Ashby's live pair under TITLE; the buttons get type=button so a click inside this fixture's form never submits it. */
const pair = ASHBY_LIVE.yesno
  .replace('Do you have at least 8 years of operating software?', TITLE)
  .split('<button ')
  .join('<button type=button ');
/** Each click counts in data-clicks (its time in data-at) and flips aria-pressed after `ms` (a slow page); Yes runs `onYes` (by default, shows a Nickname field). The body counts the form's submits. */
const toggles = (
  ms: number,
  onYes = "document.getElementById('more').hidden = false",
) => `<script>
document.forms[0].addEventListener('submit', () => (document.body.dataset.submits = String(Number(document.body.dataset.submits ?? 0) + 1)));
document.querySelectorAll('[aria-pressed]').forEach((b) => b.addEventListener('click', () => {
  b.dataset.clicks = String(Number(b.dataset.clicks ?? 0) + 1);
  b.dataset.at = (b.dataset.at ?? '') + ' ' + Math.round(performance.now());
  if (b.dataset.option === 'yes') ${onYes};
  setTimeout(() => b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')), ${ms});
}));
</script>`;
/** Yes shows no press for the first click; the second shows the first one's, as a slow page does; `lateFlip()` then shows the second's, which un-presses it. By count and call, not by a clock: a busy machine keeps the order. */
const HELD = `<script>
const yes = document.querySelector('[data-option=yes]');
let clicks = 0;
var lateFlip = () => yes.setAttribute('aria-pressed', String(yes.getAttribute('aria-pressed') !== 'true'));
yes.addEventListener('click', () => {
  document.getElementById('more').hidden = false;
  if (++clicks === 2) setTimeout(lateFlip, 100);
});
</script>`;
const page = (script = '', yn = pair) => ({
  html: `${ASHBY_CSS}<form method=post action=/done>${NE}${yn}<div id=more hidden><label for=nk>Nickname</label><input id=nk name=nk></div><button type=submit>Submit</button></form>${script}`,
});
const button = (r: ApplyRunner, option: string) =>
  r.page?.locator(`[data-option=${option}]`).evaluate((b) => ({
    pressed: b.getAttribute('aria-pressed'),
    clicks: b.getAttribute('data-clicks'),
  }));

describe('act(): a Yes/No pair', () => {
  it(
    'a pair whose press never shows is not ready, twice, and the run waits',
    withRunner(
      { '/p': page(), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting');
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(
          h.steps
            .map((s) => s.text)
            .filter((t) => t === `${TITLE} was not ready`),
        ).toHaveLength(2);
        expect(await button(runner, 'yes')).toMatchObject({ pressed: 'false' });
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'a press the page shows late counts; on the next round the pressed Yes is not clicked again, and No never is',
    withRunner(
      { '/p': page(toggles(500)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(await button(runner, 'no')).toEqual({
          pressed: 'false',
          clicks: null,
        });
        expect(
          await runner.page?.evaluate(() => document.body.dataset.submits),
        ).toBeUndefined(); // type=button: no submit
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'a press the page shows only after actionMs is not ready once; the retry finds it pressed, does not click it, and it stays the profile answer',
    withRunner(
      { '/p': page(toggles(1500)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(
          h.steps
            .map((s) => s.text)
            .filter((t) => t === `${TITLE} was not ready`),
        ).toHaveLength(1);
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    "Ashby's typeless buttons inside a form: the click's native submit is blocked by the gate, and nothing is sent",
    withRunner(
      {
        '/p': page(
          toggles(0),
          ASHBY_LIVE.yesno.replace(
            'Do you have at least 8 years of operating software?',
            TITLE,
          ),
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, g, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(
          await runner.page?.evaluate(() => document.body.dataset.submits),
        ).toBe('1'); // the Yes click did submit the form
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.page?.url()).toBe(f.url('/p'));
        expect(eventsOf(g.gate).filter((e) => e.path === '/done')).toEqual([
          expect.objectContaining({
            verdict: '204',
            method: 'POST',
            resourceType: 'Document',
          }),
        ]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Measured 2026-12-01 (3 runs): the retry's press starts about 2.1 s after the first click (actionMs wait, actionMs
  // sleep, the re-read). A press shown 2.6 s after its click lands inside the retry's wait; a second click there would be
  // satisfied by the first click's flip and then toggle the pair off after review.
  it(
    'a press shown after the retry has begun: the retry only waits, never clicks again, and the pair stays pressed',
    withRunner(
      { '/p': page(toggles(2600)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        await new Promise((r) => setTimeout(r, 3000)); // past any second click's flip (2.6 s after it)
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Yes takes no pointer until 1.3 s after the first fill's input, so the first click times out inside actionMs before it
  // reaches the page (as a re-rendered, covered or briefly disabled button would).
  const late = `<script>const y = document.querySelector('[data-option=yes]'); y.style.pointerEvents = 'none'; let t = 0; document.addEventListener('input', () => t || (t = setTimeout(() => (y.style.pointerEvents = ''), 1300)));</script>`;
  it(
    'a click that never reached the page is tried again on the retry, and the answer is the profile one',
    withRunner(
      { '/p': page(toggles(0) + late), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(
          h.steps
            .map((s) => s.text)
            .filter((t) => t === `${TITLE} was not ready`),
        ).toHaveLength(1);
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'a Yes you un-press under Take control is pressed again after you hand back; one you leave pressed stays the agent answer',
    withRunner(
      { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        runner.takeControl();
        await runner.page
          ?.locator('[data-option=yes]')
          .evaluate((b) => b.setAttribute('aria-pressed', 'false'));
        const n = h.steps.length;
        void runner.handBack();
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '2',
        });
        expect(h.steps.slice(n).map((s) => s.text)).not.toContain(
          `${TITLE} was not ready`,
        );
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        // A hand-back that leaves the pair pressed keeps it the agent's answer, not one you typed.
        runner.takeControl();
        void runner.handBack();
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '2',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Yes's handler blocks the page for 1.3 s, so its click lands and then times out inside actionMs; the press shows at 2.6 s.
  const blocks = `<script>document.querySelector('[data-option=yes]').addEventListener('click', () => { const t = performance.now(); while (performance.now() - t < 1300); });</script>`;
  it(
    'a click that landed but timed out is not clicked again: one click, pressed, the profile answer',
    withRunner(
      { '/p': page(toggles(2600) + blocks), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        await new Promise((r) => setTimeout(r, 3000)); // past any second click's flip
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'on a slow page, a Yes you un-press is pressed again after hand-back with its own two tries',
    withRunner(
      { '/p': page(toggles(1500)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        runner.takeControl();
        await runner.page
          ?.locator('[data-option=yes]')
          .evaluate((b) => b.setAttribute('aria-pressed', 'false'));
        const n = h.steps.length;
        void runner.handBack();
        await h.until('review');
        expect(
          h.steps
            .slice(n)
            .map((s) => s.text)
            .filter((t) => t === `${TITLE} was not ready`),
        ).toHaveLength(1);
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '2',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Yes's handler blocks the page 2.5 s: the click times out at actionMs and the marker read after it times out too.
  it(
    'a click whose marker cannot be read counts as landed: one click, the profile answer',
    withRunner(
      {
        '/p': page(toggles(0) + blocks.replace('< 1300', '< 2500')),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // The reviewer's three shapes (2026-12-02): a slow toggling page (the press shows 2.6 s after its click) where a second
  // click would un-press the pair after review. Clicks are handled by a delegated listener on document, on whichever
  // button is current.
  const deleg = (
    ms: number,
    o: { stop?: boolean; rerender?: number; fresh?: boolean } = {},
  ) => `<script>
document.addEventListener('click', (e) => {
  const b = e.target.closest('[aria-pressed]'); if (!b) return;
  ${o.stop ? 'e.stopPropagation();' : ''}
  b.dataset.clicks = String(Number(b.dataset.clicks ?? 0) + 1);
  const opt = b.dataset.option;
  setTimeout(() => { const c = document.querySelector('[data-option=' + opt + ']'); c.setAttribute('aria-pressed', String(c.getAttribute('aria-pressed') !== 'true')); }, ${ms});
}, true);
${o.rerender ? `setInterval(() => document.querySelectorAll('[aria-pressed]').forEach((b) => { const n = b.cloneNode(true); ${o.fresh ? "n.removeAttribute('data-jh-f');" : ''} b.replaceWith(n); }), ${o.rerender});` : ''}
</script>`;
  /** Where the run ends, 3 s after it settles: the state, the pair, and what review shows for the question. */
  const end = async (
    h: Parameters<Parameters<typeof withRunner>[2]>[0]['h'],
    runner: ApplyRunner,
  ) => {
    await Promise.race([h.until('review'), h.until('waiting')]);
    await new Promise((r) => setTimeout(r, 3000));
    return {
      s: h.state?.s,
      turn: h.state?.turn,
      yes: await button(runner, 'yes'),
      shown: runner.snapshot().review?.fields.find((x) => x.label === TITLE)
        ?.value,
      source: runner.snapshot().review?.fields.find((x) => x.label === TITLE)
        ?.source,
    };
  };
  it(
    'a page listener that stops the click on document still lets the marker see it: one click, pressed',
    withRunner(
      { '/p': page(deleg(2600, { stop: true })), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        expect(await end(h, runner)).toMatchObject({
          s: 'review',
          yes: { pressed: 'true', clicks: '1' },
          shown: 'Yes',
        });
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  it(
    'a pair re-rendered between reads (stamped anew) is not clicked twice: one click, pressed, the agent answer',
    withRunner(
      {
        '/p': page(deleg(2600, { rerender: 300 })),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        expect(await end(h, runner)).toMatchObject({
          s: 'review',
          yes: { pressed: 'true', clicks: '1' },
          shown: 'Yes',
          source: 'profile',
        });
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'Take control while a slow press is pending, hand back before it shows: the review a late flip un-presses is left, and the question ends not answered',
    withRunner(
      { '/p': page(HELD), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const r = runner as unknown as {
          press: (...a: unknown[]) => Promise<true>;
        };
        const orig = r.press.bind(r);
        let calls = 0;
        r.press = (...a) => {
          if (++calls === 2) setTimeout(() => runner.takeControl(), 300); // Take control while the retry waits for the slow press
          return orig(...a);
        };
        void runner.run(f.url('/p'));
        const deadline = Date.now() + 30_000;
        while (
          Date.now() < deadline &&
          !h.steps.some((s) => s.text === 'You took control')
        )
          await new Promise((r) => setTimeout(r, 50));
        expect(h.steps.map((s) => s.text)).toContain('You took control');
        const n = h.steps.length;
        const back = runner.handBack();
        await h.until('review', 30_000); // the re-press reached review
        await runner.page?.evaluate('lateFlip()');
        await back;
        await h.until('waiting', 30_000);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(h.steps.slice(n).map((s) => s.text)).toContain(
          'The page changed while it waited for your OK',
        );
        expect(await button(runner, 'yes')).toMatchObject({ pressed: 'false' });
        expect(runner.snapshot().review).toBeNull();
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'a pair un-pressed after review opens and approved before the watch sees it: nothing is released, and the question is not ready',
    withRunner(
      { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        await runner.page
          ?.locator('[data-option=yes]')
          .evaluate((b) => b.setAttribute('aria-pressed', 'false'));
        runner.approve(); // inside the watch's actionMs interval: only the check before release stands between this and Submit
        await h.until('waiting', 30_000);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(h.steps.map((s) => s.text)).toContain(`${TITLE} was not ready`);
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'false',
          clicks: '1',
        });
        expect(f.log.filter((l) => l.url.startsWith('/done'))).toEqual([]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Yes reveals a Phone field; the agent's fill of Phone un-presses Yes, so the pair is already wrong at the read that
  // would open review.
  const phoneRow =
    '<div id=ph-row hidden><label for=ph>Phone</label><input id=ph name=ph type=tel></div>';
  const phone = `<script>document.getElementById('ph').addEventListener('input', () => document.querySelector('[data-option=yes]').setAttribute('aria-pressed', 'false'));</script>`;
  it(
    'a pair already un-pressed at the read that would open review: review never opens with Yes',
    withRunner(
      {
        '/p': page(
          toggles(0, "document.getElementById('ph-row').hidden = false") +
            phone,
          pair + phoneRow,
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting', 30_000);
        expect(h.states.map((x) => x.s)).not.toContain('review');
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(await runner.page?.inputValue('#ph')).toBe('5550100'); // the agent filled Phone, which is what un-pressed Yes
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'false',
          clicks: '1',
        });
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'a pair the page re-renders (stamp dropped) every 1.5 s while review is open: review stays open, the agent answer, one click',
    withRunner(
      {
        '/p': page(deleg(0, { rerender: 1500, fresh: true })),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        await new Promise((r) => setTimeout(r, 6000)); // four re-renders, six watch checks
        expect(h.state?.s).toBe('review');
        expect(h.states.filter((x) => x.s === 'review')).toHaveLength(1);
        expect(h.steps.map((s) => s.text)).not.toContain(
          'The page changed while it waited for your OK',
        );
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // The page re-renders the pair every `ms`, dropping the stamp; toggles' listeners stay on the first buttons, so no click
  // after the first re-render (before the agent's first fill) is ever handled.
  const freshEvery = (ms: number) =>
    `<script>setInterval(() => document.querySelectorAll('[aria-pressed]').forEach((b) => { const n = b.cloneNode(true); n.removeAttribute('data-jh-f'); b.replaceWith(n); }), ${ms});</script>`;
  it(
    'a pair that keeps re-rendering and never takes a press: not ready twice, then handed over',
    withRunner(
      { '/p': page(toggles(0) + freshEvery(1500)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting', 40_000);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(
          h.steps
            .map((s) => s.text)
            .filter((t) => t === `${TITLE} was not ready`),
        ).toHaveLength(2);
        expect(h.states.map((x) => x.s)).not.toContain('review');
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'both buttons pressed is no answer: the check before release fails, nothing is sent (no-review path)',
    withRunner(
      {
        '/p': page(
          '',
          pair.split('aria-pressed="false"').join('aria-pressed="true"'),
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'never' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting', 30_000);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(h.steps.map((s) => s.text)).toContain(`${TITLE} was not ready`);
        expect(f.log.filter((l) => l.url.startsWith('/done'))).toEqual([]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // The watch while review is open (its checks run every actionMs).
  const leaves = async (
    { f, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0],
    poke: (r: ApplyRunner) => Promise<unknown>,
  ) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    await poke(runner);
    const deadline = Date.now() + 15_000;
    while (
      Date.now() < deadline &&
      !h.steps.some(
        (s) => s.text === 'The page changed while it waited for your OK',
      )
    )
      await new Promise((r) => setTimeout(r, 50));
    expect(h.steps.map((s) => s.text)).toContain(
      'The page changed while it waited for your OK',
    );
    expect(posts(f)).toEqual([]);
  };
  it(
    'a pair removed from the page while review is open reads as not shown: review is left',
    withRunner(
      { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      (c) =>
        leaves(
          c,
          (r) =>
            r.page?.evaluate(() =>
              document
                .querySelector('[data-field-path]:has([data-option=yes])')
                ?.remove(),
            ) as Promise<unknown>,
        ),
    ),
    T,
  );
  it(
    'a check that throws during the watch counts as not shown: review is left',
    withRunner(
      { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      (c) =>
        leaves(
          c,
          (r) =>
            r.page?.evaluate(() => {
              // Only the watch's own query throws, once; the runner's reads use other selectors.
              const q = Document.prototype.querySelectorAll;
              Document.prototype.querySelectorAll = function (
                this: Document,
                sel: string,
              ) {
                if (sel === '[data-field-path] input') {
                  Document.prototype.querySelectorAll = q;
                  throw new Error('watch probe');
                }
                return q.call(this, sel);
              } as typeof q;
            }) as Promise<unknown>,
        ),
    ),
    T,
  );
  it(
    'a pair the user pressed before the agent acted stays the user answer through review and release',
    withRunner(
      {
        '/p': page(
          toggles(0),
          pair.replace(
            'aria-pressed="false" data-option="no"',
            'aria-pressed="true" data-option="no"',
          ),
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const done = runner.run(f.url('/p'));
        await h.until('review');
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'No',
            source: 'typed',
          }),
        );
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'false',
          clicks: null,
        });
        expect(await button(runner, 'no')).toEqual({
          pressed: 'true',
          clicks: null,
        });
        runner.approve(); // a local fixture: /done is the fixture's own page
        await done;
        expect(h.calls.at(-1)).toBe('submitted');
        expect(posts(f)).toEqual(['POST /done']);
      },
    ),
    T,
  );

  // Two pairs share one input name (a shared name counts as none: each is keyed by its stamp).
  const TITLE2 = 'Will you require sponsorship?';
  const pair2 = pair
    .replace(TITLE, TITLE2)
    .replace(/data-field-path="[^"]+"/, 'data-field-path="p2"')
    .replace(/for="[^"]+"/, 'for="p2"')
    .split('data-option="')
    .join('data-option="p2');
  it(
    'two pairs sharing one input name: each is pressed once, by its own answer',
    withRunner(
      { '/p': page(toggles(0), pair + pair2), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting');
        const q = runner.snapshot().questions.find((x) => x.label === TITLE2);
        runner.answer(
          { fieldId: q?.fieldId as string, value: 'No' },
          () => undefined,
        );
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(await button(runner, 'p2no')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(await button(runner, 'p2yes')).toEqual({
          pressed: 'false',
          clicks: null,
        });
        expect(runner.snapshot().review?.fields).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              label: TITLE,
              value: 'Yes',
              source: 'profile',
            }),
            expect.objectContaining({ label: TITLE2, value: 'No' }),
          ]),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // The page read skips a hidden step; the watch must too, or a hidden pair under the same input name hides the visible one.
  it(
    'a hidden step holds a pair with the same input name as the visible one: review stays open and approve releases',
    withRunner(
      {
        '/p': page(
          toggles(0),
          `${pair}<div hidden>${pair2.replace(TITLE2, TITLE)}</div>`,
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const done = runner.run(f.url('/p'));
        await h.until('review');
        await new Promise((r) => setTimeout(r, 3500));
        expect(h.state?.s).toBe('review');
        expect(h.states.filter((x) => x.s === 'review')).toHaveLength(1);
        runner.approve();
        await Promise.race([done, new Promise((r) => setTimeout(r, 15_000))]);
        expect(h.calls.at(-1)).toBe('submitted');
        expect(posts(f)).toEqual(['POST /done']);
      },
    ),
    T,
  );

  // An input that shares the pair's name but has no buttons beside it is no pair: the watch must not count it either.
  const lone = () =>
    `<div data-field-path="lone" style="display:none"><input name="${/name="([^"]+)"/.exec(pair)?.[1]}"></div>`;
  it(
    'an input with the same name and no buttons beside it: review stays open and approve releases',
    withRunner(
      {
        '/p': page(toggles(0), `${pair}${lone()}`),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const done = runner.run(f.url('/p'));
        await h.until('review');
        await new Promise((r) => setTimeout(r, 3500));
        expect(h.state?.s).toBe('review');
        expect(h.states.filter((x) => x.s === 'review')).toHaveLength(1);
        runner.approve();
        await Promise.race([done, new Promise((r) => setTimeout(r, 15_000))]);
        expect(h.calls.at(-1)).toBe('submitted');
        expect(posts(f)).toEqual(['POST /done']);
      },
    ),
    T,
  );

  // Once the runner reaches review, the test calls jhDrop: the page un-presses Yes and re-renders the pair (stamp dropped, its listeners gone),
  // so the watch leaves review over a pair with a new stamp, and the retry's press never takes.
  const dropsLater = `<script>window.jhDrop = () => document.querySelectorAll('[aria-pressed]').forEach((b) => { const n = b.cloneNode(true); n.removeAttribute('data-jh-f'); n.setAttribute('aria-pressed', 'false'); b.replaceWith(n); });</script>`;
  it(
    'a pair the watch sees drop after a re-render counts its own two tries, by question, then hands over',
    withRunner(
      { '/p': page(toggles(0) + dropsLater), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review', 40_000);
        await runner.page?.evaluate(() =>
          (window as unknown as { jhDrop: () => void }).jhDrop(),
        );
        await h.until('waiting', 40_000);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(h.states.filter((x) => x.s === 'review')).toHaveLength(1);
        expect(
          h.steps
            .map((s) => s.text)
            .filter((t) => t === `${TITLE} was not ready`),
        ).toHaveLength(2);
        expect(h.steps.map((s) => s.text)).toContain(
          'The page changed while it waited for your OK',
        );
        expect(await button(runner, 'yes')).toMatchObject({ pressed: 'false' });
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Ashby asks the same question (one input name) on two pages: what the agent pressed on page 1 is that page's.
  const pg = (action: string, inner: string, btn: string) => ({
    html: `${ASHBY_CSS}<form method=post action=${action}>${inner}<button type=submit>${btn}</button></form>${toggles(0, 'void 0')}`,
  });
  it(
    'a pair with the same input name on page 2 is pressed again there: once per page, each the agent answer',
    withRunner(
      {
        '/m/1': pg('/m/2', ind(1, 2) + NE + pair, 'Next'),
        '/m/2': pg('/done', ind(2, 2) + pair, 'Submit'),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always', reviewAt: 'page' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/m/1'));
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        const n = h.states.length;
        runner.approve(); // a local fixture: page 1 goes on to page 2, never to /done
        const deadline = Date.now() + 30_000;
        while (
          Date.now() < deadline &&
          !h.states.slice(n).some((x) => x.s === 'review' || x.s === 'waiting')
        )
          await new Promise((r) => setTimeout(r, 50));
        expect(h.state).toMatchObject({ s: 'review' });
        expect(runner.snapshot().review?.page).toBe(2);
        expect(await runner.page?.evaluate(() => location.pathname)).toBe(
          '/m/2',
        );
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            page: 2,
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(h.steps.map((s) => s.text)).not.toContain(
          `${TITLE} was not ready`,
        );
        expect(posts(f)).toEqual(['POST /m/2']);
      },
    ),
    T,
  );

  // One document, two steps: Next swaps in step 2 (the same question, the same input name) without a navigation.
  const step2 = `${ind(2, 2)}${pair.replace('Yes</button>', 'Yes</button>').split('aria-pressed="true"').join('aria-pressed="false"')}<button type=submit>Submit</button>`;
  const spa = `${ASHBY_CSS}<form id=f method=post action=/done>${ind(1, 2)}${NE}${pair}<button type=submit>Next</button></form><script>
const wire = () => document.querySelectorAll('[aria-pressed]').forEach((b) => b.addEventListener('click', () => { b.dataset.clicks = String(Number(b.dataset.clicks ?? 0) + 1); b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); }));
wire();
let step = 1;
document.getElementById('f').addEventListener('submit', (e) => { if (step !== 1) return; e.preventDefault(); step = 2; document.getElementById('f').innerHTML = ${JSON.stringify(step2)}; wire(); });
</script>`;
  it(
    'one document, two steps asking the same question: step 2 is pressed again, the agent answer',
    withRunner(
      { '/p': { html: spa }, '/done': { html: OK_PAGE } },
      { stop: 'always', reviewAt: 'page' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        const n = h.states.length;
        runner.approve(); // a local fixture: Next swaps the form in place, nothing is sent
        const deadline = Date.now() + 30_000;
        while (
          Date.now() < deadline &&
          !h.states.slice(n).some((x) => x.s === 'review' || x.s === 'waiting')
        )
          await new Promise((r) => setTimeout(r, 50));
        expect(h.state).toMatchObject({ s: 'review' });
        expect(runner.snapshot().review?.page).toBe(2);
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: '1',
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            page: 2,
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Ashby replaces a pair's buttons (a new stamp, the same input name): the user's answer and the OK follow the pair.
  const VOL = 'Are you a protected veteran?';
  const replacedAfterPress = (ms: number) => `<script>
document.addEventListener('click', (e) => {
  const b = e.target.closest('[aria-pressed]'); if (!b) return;
  b.dataset.clicks = String(Number(b.dataset.clicks ?? 0) + 1);
  setTimeout(() => b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')), 0);
  if (window.rebuilt) return;
  window.rebuilt = true;
  setTimeout(() => document.querySelectorAll('[aria-pressed]').forEach((x) => { const n = x.cloneNode(true); n.removeAttribute('data-jh-f'); x.replaceWith(n); }), ${ms});
}, true);
</script>`;
  const asked = (h: { steps: { text: string }[] }) =>
    h.steps.filter((s) => s.text.startsWith('Asked ')).length;
  it(
    'a voluntary pair you answered, its buttons replaced after the press: kept through a wait and the OK, asked once, released',
    withRunner(
      {
        '/p': page(replacedAfterPress(300), pair.replace(TITLE, VOL)),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const done = runner.run(f.url('/p'));
        await h.until('waiting');
        const q = runner.snapshot().questions.find((x) => x.label === VOL);
        runner.answer(
          { fieldId: q?.fieldId as string, value: 'No' },
          () => undefined,
        );
        await h.until('review');
        await new Promise((r) => setTimeout(r, 3500));
        expect(h.state?.s).toBe('review');
        runner.approve(); // a local fixture: /done is the fixture's own page
        await Promise.race([done, new Promise((r) => setTimeout(r, 15_000))]);
        expect(h.calls.at(-1)).toBe('submitted');
        expect(asked(h)).toBe(1);
        expect(posts(f)).toEqual(['POST /done']);
      },
    ),
    T,
  );
  it(
    'the same rows with no rebuild: asked once, released',
    withRunner(
      {
        '/p': page(toggles(0), pair.replace(TITLE, VOL)),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const done = runner.run(f.url('/p'));
        await h.until('waiting');
        const q = runner.snapshot().questions.find((x) => x.label === VOL);
        runner.answer(
          { fieldId: q?.fieldId as string, value: 'No' },
          () => undefined,
        );
        await h.until('review');
        await new Promise((r) => setTimeout(r, 3500));
        runner.approve();
        await Promise.race([done, new Promise((r) => setTimeout(r, 15_000))]);
        expect(h.calls.at(-1)).toBe('submitted');
        expect(asked(h)).toBe(1);
        expect(posts(f)).toEqual(['POST /done']);
      },
    ),
    T,
  );
  it(
    'a profile pair whose buttons are replaced every 1.5 s: the OK releases, with no second review',
    withRunner(
      {
        '/p': page(deleg(0, { rerender: 1500, fresh: true })),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const done = runner.run(f.url('/p'));
        await h.until('review');
        await new Promise((r) => setTimeout(r, 2000));
        runner.approve();
        await Promise.race([done, new Promise((r) => setTimeout(r, 15_000))]);
        expect(h.calls.at(-1)).toBe('submitted');
        expect(h.states.filter((x) => x.s === 'review')).toHaveLength(1);
        expect(posts(f)).toEqual(['POST /done']);
      },
    ),
    T,
  );

  // The watch's own query counts itself in the page: a row acts at a known point after a check, never after a fixed sleep.
  const marks = `<script>(() => { const q = Document.prototype.querySelectorAll; window.__checks = 0; Document.prototype.querySelectorAll = function (sel) { if (sel === '[data-field-path] input') window.__checks++; return q.call(this, sel); }; })();</script>`;
  const afterCheck = async (runner: ApplyRunner, ms: number) => {
    const n = await runner.page?.evaluate(
      () => (window as unknown as { __checks: number }).__checks,
    );
    const deadline = Date.now() + 10_000;
    while (
      Date.now() < deadline &&
      (await runner.page?.evaluate(
        () => (window as unknown as { __checks: number }).__checks,
      )) === n
    )
      await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, ms));
  };
  const bare = `${ind(2, 2)}${NE}<button type=submit>Submit</button>`;
  const spaBare =
    spa.replace(JSON.stringify(step2), JSON.stringify(bare)) + marks;
  it(
    'a watch check that ends after the OK: step 2 with no pair keeps its own review, and nothing is sent',
    withRunner(
      { '/p': { html: spaBare }, '/done': { html: OK_PAGE } },
      { stop: 'always', reviewAt: 'page' },
      async ({ f, h, runner }) => {
        expect(spaBare).not.toBe(spa + marks);
        void runner.run(f.url('/p'));
        await h.until('review');
        const n = h.states.length;
        await afterCheck(runner, 0);
        runner.approve(); // a local fixture: Next swaps the form in place, nothing is sent
        const deadline = Date.now() + 30_000;
        while (
          Date.now() < deadline &&
          !h.states.slice(n).some((x) => x.s === 'review' || x.s === 'waiting')
        )
          await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 3000)); // past the old watch's next check
        expect(h.state).toMatchObject({ s: 'review' });
        expect(runner.snapshot().review?.page).toBe(2);
        expect(f.log.filter((l) => l.url.startsWith('/done'))).toEqual([]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Page 1's pair is the profile's, page 2's is voluntary and asked: a check of page 1's pair that ends after the OK must
  // not end the wait for page 2's answer.
  it.each([0, 300, 600, 850])(
    'a watch check that ends after the OK (%i ms): the next page asks its question once',
    (ms) =>
      withRunner(
        {
          '/m/1': {
            html: pg('/m/2', ind(1, 2) + NE + pair, 'Next').html + marks,
          },
          '/m/2': pg('/done', ind(2, 2) + pair.replace(TITLE, VOL), 'Submit'),
          '/done': { html: OK_PAGE },
        },
        { stop: 'always', reviewAt: 'page' },
        async ({ f, h, runner }) => {
          void runner.run(f.url('/m/1'));
          await h.until('review');
          await afterCheck(runner, ms);
          runner.approve(); // a local fixture: page 1 goes on to page 2, never to /done
          await h.until('waiting', 30_000);
          await new Promise((r) => setTimeout(r, 3000)); // past the old watch's next check
          expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
          expect(asked(h)).toBe(1);
          expect(posts(f)).toEqual(['POST /m/2']);
        },
      )(),
    T,
  );

  it(
    'the OTHER button of a pair pressed too, during review, reads as not shown: review is left',
    withRunner(
      { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      (c) =>
        leaves(
          c,
          (r) =>
            r.page?.evaluate(() => {
              document
                .querySelector('[data-option=no]')
                ?.setAttribute('aria-pressed', 'true');
            }) as Promise<unknown>,
        ),
    ),
    T,
  );

  // Full name's input event presses Yes itself (as the page's own script would), between the read and the agent's click.
  const selfPress = `<script>document.getElementById('fn').addEventListener('input', () => document.querySelector('[data-option=yes]').setAttribute('aria-pressed', 'true'));</script>`;
  it(
    'a pair the page presses itself between the read and the click is not clicked and stays the agent answer after a hand-back',
    withRunner(
      { '/p': page(toggles(0) + selfPress), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: null,
        }); // the agent's click would have un-pressed it
        runner.takeControl();
        void runner.handBack();
        await h.until('review');
        expect(await button(runner, 'yes')).toEqual({
          pressed: 'true',
          clicks: null,
        });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  // A pair's records follow its question, not only its input name: another question reusing the name is asked afresh.
  const DIS = 'Do you have a disability?';
  const spaOf = (t1: string, t2: string) => {
    const s2 = `${ind(2, 2)}${pair.replace(TITLE, t2).split('aria-pressed="true"').join('aria-pressed="false"')}<button type=submit>Submit</button>`;
    return spa
      .replace(JSON.stringify(step2), JSON.stringify(s2))
      .replace(`${NE}${pair}`, `${NE}${pair.replace(TITLE, t1)}`);
  };
  type Ctx = Parameters<Parameters<typeof withRunner>[2]>[0];
  const settledAfter = async (h: Ctx['h'], n: number) => {
    const deadline = Date.now() + 30_000;
    while (
      Date.now() < deadline &&
      !h.states.slice(n).some((x) => x.s === 'review' || x.s === 'waiting')
    )
      await new Promise((r) => setTimeout(r, 50));
  };
  const answerFirst = async (
    { h, runner }: Ctx,
    label: string,
    value: string,
  ) => {
    await h.until('waiting');
    runner.answer(
      {
        fieldId: runner.snapshot().questions.find((x) => x.label === label)
          ?.fieldId as string,
        value,
      },
      () => undefined,
    );
    await h.until('review');
  };
  const askedDis = ({ h, runner }: Ctx) => {
    expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
    expect(runner.snapshot().questions.map((x) => x.label)).toEqual([DIS]);
    expect(
      runner.snapshot().review?.fields.some((x) => x.label === DIS) ?? false,
    ).toBe(false);
  };
  it(
    'step 1 answered, you press Next under Take control: step 2 asks another question with the same input name, and it is asked',
    withRunner(
      { '/p': { html: spaOf(VOL, DIS) }, '/done': { html: OK_PAGE } },
      { stop: 'always', reviewAt: 'page' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await answerFirst(c, VOL, 'No');
        runner.takeControl();
        await runner.page?.evaluate(() =>
          (document.getElementById('f') as HTMLFormElement).requestSubmit(),
        );
        const n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        askedDis(c);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  it(
    'a second pair with the same input name appears, then the answered one goes: the second is asked, not given the first answer',
    withRunner(
      {
        '/p': page(toggles(0), pair.replace(TITLE, VOL)),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await answerFirst(c, VOL, 'No');
        runner.takeControl();
        await runner.page?.evaluate(
          (html) =>
            document
              .getElementById('more')
              ?.insertAdjacentHTML('beforebegin', html),
          pair
            .replace(TITLE, DIS)
            .replace(/data-field-path="[^"]+"/, 'data-field-path="p2"')
            .replace(/for="[^"]+"/, 'for="p2"')
            .split('data-option="')
            .join('data-option="p2'),
        );
        let n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
        runner.takeControl();
        await runner.page?.evaluate(() =>
          document
            .querySelector('[data-field-path]:has([data-option=yes])')
            ?.remove(),
        );
        n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        askedDis(c);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  // Round 2's carry of a rebuilt pair (a new stamp, the same input name and question): each part is pinned apart.
  const UNK = 'Do you like dogs?';
  const rb = `<script>window.rb = (unpress) => document.querySelectorAll('[aria-pressed]').forEach((x) => { const n = x.cloneNode(true); n.removeAttribute('data-jh-f'); if (unpress) n.setAttribute('aria-pressed', 'false'); x.replaceWith(n); });</script>`;
  const rebuilt = (inner = deleg(0), yn = pair.replace(TITLE, UNK)) =>
    page(rb + inner, yn);
  /** An applyMap model that waits `ms`, counts its calls, and answers Yes to every field it is given (or nothing, so each is asked). */
  const mapper = (
    calls: { n: number },
    ms: number,
    yes: boolean,
    during?: () => Promise<unknown>,
  ): Models => {
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    return {
      ...base,
      applyMap: () => ({
        ...model,
        doGenerate: async (o: Call) => {
          calls.n++;
          await new Promise((r) => setTimeout(r, ms));
          await during?.();
          const text = o.prompt
            .flatMap((m) =>
              Array.isArray(m.content)
                ? (m.content as { text?: string }[])
                : [],
            )
            .map((c) => c.text ?? '')
            .join('\n');
          const fields = yes
            ? [...text.matchAll(/"id":"([^"]+)"/g)].map(([, id]) => ({
                id,
                value: 'Yes',
                basis: 'guess',
                essay: false,
              }))
            : [];
          return {
            ...(await gen(o)),
            content: [{ type: 'text', text: JSON.stringify({ fields }) }],
          };
        },
      }),
    } as unknown as Models;
  };
  const rebuild = (r: ApplyRunner, unpress = false) =>
    r.page?.evaluate(
      (u) => (window as unknown as { rb: (u: boolean) => void }).rb(u),
      unpress,
    ) as Promise<unknown>;

  it(
    'a profile pair rebuilt unpressed right after a watch check, the OK at once: nothing is sent, the pair is not ready',
    withRunner(
      { '/p': page(rb + deleg(0) + marks), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('review');
        await afterCheck(runner, 0);
        await rebuild(runner, true);
        runner.approve(); // inside the watch's actionMs interval: only the check after the OK stands between this and Submit
        const deadline = Date.now() + 15_000;
        while (
          Date.now() < deadline &&
          !h.steps.some((s) => s.text === `${TITLE} was not ready`) &&
          !posts(f).length
        )
          await new Promise((r) => setTimeout(r, 50));
        expect(h.steps.map((s) => s.text)).toContain(`${TITLE} was not ready`);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    'a pair rebuilt while the AI maps it: the AI runs once, and its answer is pressed (the rebuild happens inside the AI call)',
    async () => {
      const calls = { n: 0 };
      const hold: { r?: ApplyRunner } = {};
      return withRunner(
        { '/p': rebuilt(), '/done': { html: OK_PAGE } },
        {
          stop: 'always',
          models: mapper(calls, 100, true, () =>
            rebuild(hold.r as ApplyRunner),
          ),
        },
        async ({ f, h, runner }) => {
          hold.r = runner;
          void runner.run(f.url('/p'));
          await h.until('review', 40_000);
          expect(calls.n).toBe(1);
          expect(runner.snapshot().review?.fields).toContainEqual(
            expect.objectContaining({ label: UNK, value: 'Yes' }),
          );
          expect(posts(f)).toEqual([]);
        },
      )();
    },
    T,
  );

  it(
    'a required pair rebuilt during its question, then answered: asked once, the answer is pressed',
    withRunner(
      { '/p': rebuilt(), '/done': { html: OK_PAGE } },
      { stop: 'always', models: mapper({ n: 0 }, 0, false) },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await h.until('waiting');
        await rebuild(runner);
        runner.answer(
          {
            fieldId: runner.snapshot().questions.find((x) => x.label === UNK)
              ?.fieldId as string,
            value: 'No',
          },
          () => undefined,
        );
        await h.until('review', 15_000);
        expect(asked(h)).toBe(1);
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({ label: UNK, value: 'No', source: 'asked' }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  it(
    "Take control during a pair's question, the pair rebuilt, hand back: the question is asked once more, by the new pair, and its answer opens review",
    withRunner(
      { '/p': rebuilt(), '/done': { html: OK_PAGE } },
      { stop: 'always', models: mapper({ n: 0 }, 0, false) },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting');
        runner.takeControl();
        await rebuild(runner);
        const n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
        runner.answer(
          {
            fieldId: runner.snapshot().questions.find((x) => x.label === UNK)
              ?.fieldId as string,
            value: 'No',
          },
          () => undefined,
        );
        await h.until('review', 8000);
        expect(asked(h)).toBe(2);
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({ label: UNK, value: 'No', source: 'asked' }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Two steps in one document asking one question under one input name: step 1's answer is step 1's.
  it(
    "one document, step 2 asks the same question as step 1: asked again, not given step 1's answer",
    withRunner(
      { '/p': { html: spaOf(VOL, VOL) }, '/done': { html: OK_PAGE } },
      { stop: 'always', reviewAt: 'page' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await answerFirst(c, VOL, 'No');
        const n = h.states.length;
        runner.approve(); // a local fixture: Next swaps the form in place, nothing is sent
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
        expect(runner.snapshot().questions.map((x) => x.label)).toEqual([VOL]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Reached by the user without a release, so newPage never ran: only the document check keeps page 1's answer from page 2.
  it(
    'the same question on another document, reached under Take control: asked, not given the first answer',
    withRunner(
      {
        '/m/1': pg(
          '/m/2',
          ind(1, 2) +
            NE +
            pair.replace(TITLE, VOL) +
            '<a id=lk href=/m/2>Elsewhere</a>',
          'Next',
        ),
        '/m/2': pg(
          '/done',
          ind(2, 2) + NE + pair.replace(TITLE, VOL),
          'Submit',
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always', reviewAt: 'page' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/m/1'));
        await answerFirst(c, VOL, 'No');
        runner.takeControl();
        const b = await runner.page?.locator('#lk').boundingBox();
        await runner.input({
          type: 'click',
          x: (b?.x ?? 0) + (b?.width ?? 0) / 2,
          y: (b?.y ?? 0) + (b?.height ?? 0) / 2,
          clickCount: 1,
        });
        await runner.page?.waitForURL('**/m/2');
        const n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
        expect(runner.snapshot().questions.map((x) => x.label)).toEqual([VOL]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  // The agent's Yes shows, and the next field's fill makes the page swap the pair for another question under the same input name (a new stamp): the
  // plan made for the first question is not the second's.
  const swaps = `<script>document.getElementById('ph').addEventListener('input', () => {
  if (window.swapped) return;
  window.swapped = true;
  const t = document.createElement('div'); t.innerHTML = ${JSON.stringify(pair.replace(TITLE, VOL))}; document.querySelector('[data-field-path]').replaceWith(t.firstElementChild);
});</script>`;
  it(
    'a pair replaced by another question under the same input name after the agent pressed it: the new question is asked, with no not-ready on the way',
    withRunner(
      {
        '/p': page(deleg(0) + swaps, pair + phoneRow.replace(' hidden', '')),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await h.until('waiting');
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
        expect(runner.snapshot().questions.map((x) => x.label)).toEqual([VOL]);
        expect(
          h.steps.map((s) => s.text).filter((t) => t.endsWith('was not ready')),
        ).toEqual([]);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  const swapPage = (extra = '') => ({
    '/p': page(
      extra + deleg(0) + swaps,
      pair + phoneRow.replace(' hidden', ''),
    ),
    '/done': { html: OK_PAGE },
  });
  it(
    'a pair replaced by another question under the same input name, then answered Yes: pressed, and review opens with it',
    withRunner(swapPage(), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await h.until('waiting');
      runner.answer(
        {
          fieldId: runner.snapshot().questions.find((x) => x.label === VOL)
            ?.fieldId as string,
          value: 'Yes',
        },
        () => undefined,
      );
      await h.until('review', 15_000);
      expect(await button(runner, 'yes')).toMatchObject({ pressed: 'true' });
      expect(runner.snapshot().review?.fields).toContainEqual(
        expect.objectContaining({ label: VOL, value: 'Yes', source: 'asked' }),
      );
      expect(posts(f)).toEqual([]);
    }),
    T,
  );
  it(
    'a swapped-in pair rebuilt again keeps its own answer',
    withRunner(swapPage(rb), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await h.until('waiting');
      runner.answer(
        {
          fieldId: runner.snapshot().questions.find((x) => x.label === VOL)
            ?.fieldId as string,
          value: 'Yes',
        },
        () => undefined,
      );
      await h.until('review', 15_000);
      runner.takeControl();
      await rebuild(runner);
      const n = h.states.length;
      void runner.handBack();
      await settledAfter(h, n);
      expect(h.state).toMatchObject({ s: 'review' });
      expect(runner.snapshot().review?.fields).toContainEqual(
        expect.objectContaining({ label: VOL, value: 'Yes', source: 'asked' }),
      );
      expect(posts(f)).toEqual([]);
    }),
    T,
  );
  it(
    'a pair rebuilt once before its answer and once after keeps the answer',
    withRunner(
      { '/p': rebuilt(), '/done': { html: OK_PAGE } },
      { stop: 'always', models: mapper({ n: 0 }, 0, false) },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await h.until('waiting');
        runner.takeControl();
        await rebuild(runner);
        let n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        runner.answer(
          {
            fieldId: runner.snapshot().questions.find((x) => x.label === UNK)
              ?.fieldId as string,
            value: 'No',
          },
          () => undefined,
        );
        await h.until('review', 15_000);
        runner.takeControl();
        await rebuild(runner);
        n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'review' });
        expect(asked(h)).toBe(2);
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({ label: UNK, value: 'No', source: 'asked' }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  // Two pairs under one input name: neither's answer outlives the other's removal (the name's records are no pair's).
  it(
    'a second pair with the same name and question appears and is answered Yes, the first goes: the newer answer stands',
    withRunner(
      {
        '/p': page(deleg(0), pair.replace(TITLE, VOL)),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await answerFirst(c, VOL, 'No');
        runner.takeControl();
        await runner.page?.evaluate(
          (html) =>
            document
              .getElementById('more')
              ?.insertAdjacentHTML('beforebegin', html),
          pair
            .replace(TITLE, VOL)
            .replace(/data-field-path="[^"]+"/, 'data-field-path="p2"')
            .split('aria-pressed="true"')
            .join('aria-pressed="false"')
            .split('data-option="')
            .join('data-option="p2'),
        );
        let n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        runner.answer(
          { fieldId: runner.snapshot().questions[0].fieldId, value: 'Yes' },
          () => undefined,
        );
        await h.until('review', 15_000);
        runner.takeControl();
        await runner.page?.evaluate(() => {
          document
            .querySelector('[data-field-path]:has([data-option=yes])')
            ?.remove();
          document
            .querySelector('[data-option=p2yes]')
            ?.setAttribute('aria-pressed', 'false');
        });
        n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({ label: VOL, value: 'Yes' }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  // Two pairs with one question title under different names are two questions: the answer to one is not the other's plan.
  it(
    'a second pair with the same title and another input name is answered on its own: each keeps its answer',
    withRunner(
      {
        '/p': page(deleg(0), pair.replace(TITLE, VOL)),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await answerFirst(c, VOL, 'No');
        runner.takeControl();
        await runner.page?.evaluate(
          (html) =>
            document
              .getElementById('more')
              ?.insertAdjacentHTML('beforebegin', html),
          pair
            .replace(TITLE, VOL)
            .split('ffa8fd47-46f4-4545-a9e6-efcc6fec85d7')
            .join('p2id')
            .split('data-option="')
            .join('data-option="p2'),
        );
        const n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        runner.answer(
          { fieldId: runner.snapshot().questions[0].fieldId, value: 'Yes' },
          () => undefined,
        );
        await h.until('review', 15_000);
        expect(
          await runner.page
            ?.locator('[data-option=p2yes]')
            .getAttribute('aria-pressed'),
        ).toBe('true');
        expect(
          runner
            .snapshot()
            .review?.fields.filter((x) => x.label === VOL)
            .map((x) => x.value),
        ).toEqual(['No', 'Yes']);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Rows for the records a shared name or a swapped question must drop (each kills one mutant of read()'s pair loop).
  /** A second pair under the first's input name, its buttons renamed p2*, unpressed. */
  const second = (title: string) =>
    pair
      .replace(TITLE, title)
      .replace(/data-field-path="[^"]+"/, 'data-field-path="p2"')
      .split('aria-pressed="true"')
      .join('aria-pressed="false"')
      .split('data-option="')
      .join('data-option="p2');
  const insertSecond = (r: ApplyRunner, html: string) =>
    r.page?.evaluate(
      (x) =>
        document.getElementById('more')?.insertAdjacentHTML('beforebegin', x),
      html,
    );
  const dropFirst = () =>
    document
      .querySelector('[data-field-path]:has([data-option=yes])')
      ?.remove();
  it(
    'a pair answered Yes, a same-named one added unpressed, the first removed and the second pressed by you: review shows Yes as typed',
    withRunner(
      {
        '/p': page(deleg(0), pair.replace(TITLE, VOL)),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await answerFirst(c, VOL, 'Yes');
        runner.takeControl();
        await insertSecond(runner, second(VOL));
        let n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'question' });
        runner.takeControl();
        await runner.page?.evaluate(() => {
          document
            .querySelector('[data-field-path]:has([data-option=yes])')
            ?.remove();
          document
            .querySelector('[data-option=p2yes]')
            ?.setAttribute('aria-pressed', 'true');
        });
        n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'review' });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: VOL,
            value: 'Yes',
            source: 'typed',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // The press shows 1.5 s after its click (not ready once, then found pressed); later presses never show.
  const slow = `<script>window.ms = 1500; document.addEventListener('click', (e) => { const b = e.target.closest('[aria-pressed]'); if (!b) return; setTimeout(() => b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')), window.ms); }, true);</script>`;
  const afterNotReady = async (h: Ctx['h'], label: string) => {
    const deadline = Date.now() + 15_000;
    while (
      Date.now() < deadline &&
      !h.steps.some((x) => x.text === `${label} was not ready`)
    )
      await new Promise((r) => setTimeout(r, 20));
  };
  const notReadyOf = (h: Ctx['h'], label: string) =>
    h.steps.filter((x) => x.text === `${label} was not ready`).length;
  it(
    'a question not ready once, then a same-named pair added and the first removed: the one left gets its own two tries',
    withRunner(
      { '/p': page(slow, pair), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await afterNotReady(h, TITLE);
        await insertSecond(runner, second(VOL));
        await h.until('waiting');
        expect(runner.snapshot().questions.map((x) => x.label)).toEqual([VOL]);
        await runner.page?.evaluate(
          () => ((window as unknown as { ms: number }).ms = 1e9),
        );
        await runner.page?.evaluate(dropFirst);
        runner.answer(
          { fieldId: runner.snapshot().questions[0].fieldId, value: 'Yes' },
          () => undefined,
        );
        await h.until('waiting', 30_000);
        await new Promise((r) => setTimeout(r, 4000));
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(notReadyOf(h, TITLE)).toBe(1);
        expect(notReadyOf(h, VOL)).toBe(2);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );
  it(
    'a question not ready once, then another question under the same input name: it gets its own two tries',
    withRunner(
      { '/p': page(slow, pair), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await afterNotReady(h, TITLE);
        await runner.page?.evaluate(
          (html) => {
            (window as unknown as { ms: number }).ms = 1e9;
            const t = document.createElement('div');
            t.innerHTML = html;
            document
              .querySelector('[data-field-path]')
              ?.replaceWith(t.firstElementChild as Element);
          },
          pair.replace(TITLE, VOL),
        );
        await h.until('waiting');
        expect(runner.snapshot().questions.map((x) => x.label)).toEqual([VOL]);
        runner.answer(
          { fieldId: runner.snapshot().questions[0].fieldId, value: 'Yes' },
          () => undefined,
        );
        await h.until('waiting', 30_000);
        await new Promise((r) => setTimeout(r, 4000));
        expect(h.state).toMatchObject({ s: 'waiting', turn: 'not-ready' });
        expect(notReadyOf(h, TITLE)).toBe(1);
        expect(notReadyOf(h, VOL)).toBe(2);
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Reached by the user without a release: what the agent wrote on document 1 under this name is not document 2's.
  it(
    'the same input name and question on another document, reached under Take control and pressed there: review shows it as typed',
    withRunner(
      {
        '/m/1': pg(
          '/m/2',
          ind(1, 2) +
            NE +
            pair.replace(TITLE, VOL) +
            '<a id=lk href=/m/2>Elsewhere</a>',
          'Next',
        ),
        '/m/2': pg(
          '/done',
          ind(2, 2) +
            NE +
            pair
              .replace(TITLE, VOL)
              .split('aria-pressed="true"')
              .join('aria-pressed="false"'),
          'Submit',
        ),
        '/done': { html: OK_PAGE },
      },
      { stop: 'always', reviewAt: 'page' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/m/1'));
        await answerFirst(c, VOL, 'No');
        runner.takeControl();
        const b = await runner.page?.locator('#lk').boundingBox();
        await runner.input({
          type: 'click',
          x: (b?.x ?? 0) + (b?.width ?? 0) / 2,
          y: (b?.y ?? 0) + (b?.height ?? 0) / 2,
          clickCount: 1,
        });
        await runner.page?.waitForURL('**/m/2');
        await runner.page?.evaluate(() =>
          document
            .querySelector('[data-option=no]')
            ?.setAttribute('aria-pressed', 'true'),
        );
        const n = h.states.length;
        void runner.handBack();
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'review' });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({ label: VOL, value: 'No', source: 'typed' }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // Review reads a pair's writer by its key: while two pairs share a name the agent's presses are recorded by stamp, and the
  // pair left when the other goes is still the agent's.
  it(
    'two same-named pairs the agent answered, one removed during review: the one left is still the agent answer',
    withRunner(
      { '/p': page(toggles(0), pair + pair2), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      async (c) => {
        const { f, h, runner } = c;
        void runner.run(f.url('/p'));
        await h.until('waiting');
        runner.answer(
          {
            fieldId: runner.snapshot().questions.find((x) => x.label === TITLE2)
              ?.fieldId as string,
            value: 'No',
          },
          () => undefined,
        );
        await h.until('review');
        const n = h.states.length;
        await runner.page?.evaluate(() =>
          document.querySelector('[data-field-path=p2]')?.remove(),
        );
        await settledAfter(h, n);
        expect(h.state).toMatchObject({ s: 'review' });
        expect(runner.snapshot().review?.fields).toContainEqual(
          expect.objectContaining({
            label: TITLE,
            value: 'Yes',
            source: 'profile',
          }),
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  // The input sits after its button box (not inside it) and the container holds one more, hidden button: the watch finds
  // the box by the reader's rule, so review stays open, approve releases, and a hand-back still releases.
  const apart = pair
    .replace(/<input type="checkbox"[^>]*name="([^"]+)">/, '')
    .replace(
      /<\/div><\/div>$/,
      () =>
        `</div><input type="hidden" name="${/name="([^"]+)"/.exec(pair)?.[1]}"><button type=button hidden>More</button></div>`,
    );
  const stays = async ({ f, h, runner }: Ctx, handBack: boolean) => {
    void runner.run(f.url('/p'));
    await h.until('review');
    if (handBack) {
      runner.takeControl();
      void runner.handBack();
      await h.until('review');
    }
    await new Promise((r) => setTimeout(r, 3500));
    expect(h.state?.s).toBe('review');
    expect(h.steps.map((x) => x.text)).not.toContain(
      'The page changed while it waited for your OK',
    );
    runner.approve();
    const deadline = Date.now() + 15_000; // a hand-back continues the run, so its first promise (`done`) ended at Take control
    while (Date.now() < deadline && h.calls.at(-1) !== 'submitted')
      await new Promise((r) => setTimeout(r, 50));
    expect(h.calls.at(-1)).toBe('submitted');
    expect(posts(f)).toEqual(['POST /done']);
  };
  it(
    'a pair whose input follows its button box, with a hidden extra button in the container: review stays open and approve releases',
    withRunner(
      { '/p': page(toggles(0), apart), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      (c) => stays(c, false),
    ),
    T,
  );
  it(
    'the same pair after Take control and a hand-back: review stays open and approve releases',
    withRunner(
      { '/p': page(toggles(0), apart), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      (c) => stays(c, true),
    ),
    T,
  );

  it(
    "one of a pair's two buttons hidden during review reads as not shown: review is left",
    withRunner(
      { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
      { stop: 'always' },
      (c) =>
        leaves(
          c,
          (r) =>
            r.page?.evaluate(() => {
              (
                document.querySelector('[data-option=no]') as HTMLElement
              ).hidden = true;
            }) as Promise<unknown>,
        ),
    ),
    T,
  );

  it(
    'a pair the page flips from Yes to No between the last check and the click goes round again: what is sent is recorded as the page showed it',
    async () => {
      let r: ApplyRunner | undefined;
      let flips = 0;
      const beforeRelease = async () => {
        if (flips++ === 0)
          await r?.page?.evaluate(() => {
            document.querySelector('[data-option=yes]')?.setAttribute('aria-pressed', 'false');
            document.querySelector('[data-option=no]')?.setAttribute('aria-pressed', 'true');
          });
      };
      await withRunner(
        { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
        { stop: 'never', beforeRelease },
        async ({ f, h, runner }) => {
          r = runner;
          const done = runner.run(f.url('/p'));
          for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
            await new Promise((res) => setTimeout(res, 100));
          }
          await done;
          // Yes was flipped to No once, before the first click would have gone: the run went round again, so the hook ran twice.
          expect(flips).toBeGreaterThanOrEqual(2);
          // What was sent is what the page showed: the record says No (the page's own, marked typed), never the stale Yes.
          expect(h.records.at(-1)?.fields?.find((x) => x.label === TITLE)).toMatchObject({ value: 'No', source: 'typed' });
          expect(h.calls.at(-1)).toBe('submitted');
        },
      )();
    },
    T,
  );

  it(
    'a pair the page re-renders under a new stamp between the last check and the click is the same question: one round, one POST',
    async () => {
      let r: ApplyRunner | undefined;
      let flips = 0;
      const beforeRelease = async () => {
        if (flips++ === 0)
          await r?.page?.evaluate(() => {
            document.querySelectorAll('[aria-pressed]').forEach((b) => {
              const n = b.cloneNode(true) as HTMLElement;
              n.removeAttribute('data-jh-f');
              b.replaceWith(n);
            });
          });
      };
      await withRunner(
        { '/p': page(toggles(0)), '/done': { html: OK_PAGE } },
        { stop: 'never', beforeRelease },
        async ({ f, h, runner }) => {
          r = runner;
          await runner.run(f.url('/p'));
          expect(h.calls.at(-1)).toBe('submitted');
          expect(flips).toBe(1);
          expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(1);
          expect(posts(f)).toEqual(['POST /done']);
        },
      )();
    },
    T,
  );
});
