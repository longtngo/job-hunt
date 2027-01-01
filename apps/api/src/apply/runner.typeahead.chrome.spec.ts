// pick() on an Ashby-shaped typeahead (no aria-controls until typed, listbox portalled to body), on real headless Chrome,
// and the runner filling one: it records and sends the option the page reads back, never the text it typed.
import type { LanguageModel } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import type { FillPlan } from '../fill/resolve';
import { ASHBY_CSS } from '../fill/test/ashby-live';
import { NE, OK_PAGE, on, until } from '../fill/test/forms';
import { type ApplyRunner, pick } from './runner';
import { savedKey } from '../fill/saved-answers';
import { type FakeHost, posts, withRunner } from './test/host';
import { typeahead } from '../fill/test/typeahead';

const T = 60_000;
const UK = ['United Arab Emirates', 'United Kingdom', 'United States'];
const run = (
  html: string,
  value: string,
  signal = new AbortController().signal,
) =>
  on(html, async (page) => {
    const input = page.locator('input[role=combobox]');
    const t0 = Date.now();
    const r = await pick(input, value, { timeout: 1000, signal });
    out = {
      ms: Date.now() - t0,
      r,
      value: await input.inputValue(),
      revealed: await page
        .locator('#reveal')
        .isVisible()
        .catch(() => false),
    };
  });
let out: {
  ms: number;
  r: Awaited<ReturnType<typeof pick>>;
  value: string;
  revealed: boolean;
};

describe('pick()', () => {
  it(
    'clicks the matching option and returns the read-back',
    async () => {
      await run(
        typeahead({ options: UK, reveal: 'more' }),
        'United States of America',
      );
      expect(out.r).toEqual({ got: 'United States', seen: UK, why: null });
      expect(out.value).toBe('United States');
      expect(out.revealed).toBe(true);
    },
    T,
  );

  it(
    "picks the user's place from a list that writes it its own way",
    async () => {
      const list = [
        'Houston, Texas, United States',
        'Houston, Mississippi, United States',
        'Houston, Missouri, United States',
        'Houston, British Columbia, Canada',
        'Houston, Alaska, United States',
      ];
      await run(typeahead({ options: list }), 'Houston, TX');
      expect(out.r).toEqual({ got: list[0], seen: list, why: null });
      expect(out.value).toBe(list[0]);
    },
    T,
  );

  it(
    'an option list without a match leaves the box empty',
    async () => {
      await run(typeahead({ options: ['Canada'] }), 'United States of America');
      expect(out.r).toEqual({ got: null, seen: ['Canada'], why: 'no-match' });
      expect(out.value).toBe('');
    },
    T,
  );

  it(
    'a list that never appears gives up within actionMs and leaves the box empty',
    async () => {
      const t = Date.now();
      await run(typeahead({ options: null }), 'Canada');
      expect(Date.now() - t).toBeLessThan(3000);
      expect(out.r).toEqual({ got: null, seen: [], why: 'no-list' });
      expect(out.value).toBe('');
    },
    T,
  );

  it(
    'a box that reads back empty after the click is not set',
    async () => {
      await run(
        typeahead({ options: UK, readBack: 'empty' }),
        'United States of America',
      );
      expect(out.r.got).toBeNull();
      expect(out.value).toBe('');
    },
    T,
  );

  it(
    'an option the page hides is not listed or picked',
    async () => {
      await run(typeahead({ options: UK, hidden: 'United Nowhere' }), 'United');
      expect(out.r.seen).toEqual(UK);
    },
    T,
  );

  it(
    'a box that reads the option back 300 ms after the click is set',
    async () => {
      await run(
        typeahead({ options: UK, lateReadBack: 300 }),
        'United States of America',
      );
      expect(out.r).toEqual({ got: 'United States', seen: UK, why: null });
      expect(out.value).toBe('United States');
    },
    T,
  );

  it(
    'a read-back that never comes fails and clears within timeout + stability wait + 500 ms',
    async () => {
      await run(
        typeahead({ options: UK, readBack: 'empty' }),
        'United States of America',
      );
      expect(out.r.got).toBeNull();
      expect(out.value).toBe('');
      expect(out.ms).toBeLessThan(3 * 1000);
    },
    T,
  );

  it(
    'a click that does nothing is not a pick, even when the box already reads the option',
    async () => {
      await run(
        typeahead({ options: ['United States'], inertClick: true }),
        'United States',
      );
      expect(out.r).toEqual({ got: null, seen: ['United States'], why: 'not-taken' });
      expect(out.value).toBe('');
    },
    T,
  );

  it(
    'a list rendered again in another order after it first shows still picks the option by its text',
    async () => {
      await run(typeahead({ options: UK, resort: true }), 'United States');
      expect(out.r.got).toBe('United States');
      expect(out.value).toBe('United States');
    },
    T,
  );

  it(
    'a stale list that is replaced 300 ms later: the real one is picked',
    async () => {
      await run(
        typeahead({ options: UK, staleList: 300 }),
        'United States of America',
      );
      expect(out.r).toEqual({ got: 'United States', seen: UK, why: null });
    },
    T,
  );

  it(
    'an abort during the option wait clears the typed text, then rejects',
    async () => {
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 300);
      let value = 'unset';
      await expect(
        on(typeahead({ options: null }), async (page) => {
          const input = page.locator('input[role=combobox]');
          await pick(input, 'United States', {
            timeout: 5000,
            signal: ac.signal,
          }).catch(async (e) => {
            value = await input.inputValue();
            throw e;
          });
        }),
      ).rejects.toThrow(/abort/i);
      expect(value).toBe('');
    },
    T,
  );

  it(
    'an abort once the option click has started clears the box, then rejects',
    async () => {
      const ac = new AbortController();
      let value = 'unset';
      let clicked = false;
      await expect(
        on(typeahead({ options: UK, spin: 400 }), async (page) => {
          // The abort is sent by the page's own click-handler signal, never a timer: the click is in flight.
          page.on('console', (m) => {
            if (m.text() !== 'jh-click') return;
            clicked = true;
            ac.abort();
          });
          const input = page.locator('input[role=combobox]');
          await pick(input, 'United States', {
            timeout: 5000,
            signal: ac.signal,
          }).catch(async (e) => {
            value = await input.inputValue();
            throw e;
          });
        }),
      ).rejects.toThrow(/abort/i);
      expect(clicked).toBe(true);
      expect(value).toBe('');
    },
    T,
  );

  it.each([
    ['only collapses the box (the list stays)', 'collapse'],
    ['only removes the list (the box stays expanded)', 'remove'],
  ] as const)(
    'a click that %s is still a pick',
    async (_n, act) => {
      await run(typeahead({ options: UK, act }), 'United States');
      expect(out.r.got).toBe('United States');
      expect(out.value).toBe('United States');
    },
    T,
  );

  it(
    'the option is clicked by its exact text, not by a longer one that contains it',
    async () => {
      await run(
        typeahead({
          options: ['United States Minor Outlying Islands', 'United States'],
        }),
        'United States',
      );
      expect(out.r.got).toBe('United States');
      expect(out.value).toBe('United States');
    },
    T,
  );

  it(
    'a box that starts with text has it replaced by the typed value, not appended to',
    async () => {
      await run(
        typeahead({ options: ['United States', 'Canada'], initial: 'zzz' }),
        'United',
      );
      // Appended, the typed text is 'zzzUnited': no option matches it and the page lists them all.
      expect(out.r).toEqual({ got: 'United States', seen: ['United States'], why: null });
    },
    T,
  );

  it.each([500, 800])(
    'a list that appears %i ms after typing is still picked',
    async (ms) => {
      await run(
        typeahead({ options: UK, listDelay: ms }),
        'United States of America',
      );
      expect(out.r).toEqual({ got: 'United States', seen: UK, why: null });
    },
    T,
  );

  it(
    'a list that keeps changing never settles: not clicked, box empty',
    async () => {
      await run(typeahead({ options: UK, churn: true }), 'United States');
      expect(out.r.got).toBeNull();
      expect(out.r.why).toBe('unsettled');
      expect(out.value).toBe('');
    },
    T,
  );

  it(
    'two visible options with the same text: the first is clicked',
    async () => {
      await run(typeahead({ options: ['Springfield, Illinois, United States', 'Springfield, Illinois, United States'] }), 'Springfield, Illinois, United States');
      expect(out.r.got).toBe('Springfield, Illinois, United States');
      expect(out.value).toBe('Springfield, Illinois, United States');
    },
    T,
  );

  it(
    'an abort that lands as the final clear is dispatched still leaves the box empty',
    async () => {
      const ac = new AbortController();
      let value = 'unset';
      await expect(
        on(typeahead({ options: ['Canada'] }), async (page) => {
          const real = page.locator('input[role=combobox]');
          // The abort is sent by the final clear itself (the first fill after typing), never a timer.
          let typed = false;
          let cleared = false;
          const input = new Proxy(real, {
            get: (t, k) => {
              const v = Reflect.get(t, k) as unknown;
              if (typeof v !== 'function') return v;
              return (...a: unknown[]) => {
                if (k === 'pressSequentially') typed = true;
                if (k === 'fill' && typed && !cleared) {
                  cleared = true;
                  ac.abort();
                }
                return (v as (...x: unknown[]) => unknown).apply(t, a);
              };
            },
          });
          await pick(input, 'United States of America', { timeout: 1000, signal: ac.signal }).catch(async (e) => {
            value = await real.inputValue();
            throw e;
          });
        }),
      ).rejects.toThrow(/abort/i);
      expect(value).toBe('');
    },
    T,
  );

  it(
    'an aborted signal rejects',
    async () => {
      const ac = new AbortController();
      ac.abort();
      await expect(
        run(typeahead({ options: UK }), 'United States', ac.signal),
      ).rejects.toThrow(/abort/i);
    },
    T,
  );
});

/** Answers every question with `text` until `done()` (throws after `ms`). */
async function answerThen(
  h: FakeHost,
  runner: ApplyRunner,
  text: string,
  done: () => boolean,
  ms = 30_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline)
      throw new Error(`not reached; states: ${JSON.stringify(h.states)}`);
    if (h.state?.s === 'waiting' && h.state.turn === 'question')
      for (const q of runner.snapshot().questions)
        runner.answer({ fieldId: q.fieldId, value: text }, () => undefined);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A Country typeahead, NE and a Workday-shaped resume input in one form with a Submit button. */
const country = (o: Parameters<typeof typeahead>[0]) => ({
  html: typeahead({ label: 'Country', ...o }).replace(
    '</form>',
    `${NE}<h3>Resume</h3><label for=cv>Select files</label><input id=cv type=file name=cv><button type=submit>Submit</button></form>`,
  ),
});
const USA = 'United States of America';
const texts = (h: FakeHost) => h.steps.map((s) => s.text);
/** fakeModels whose applyMap answers USA for the field labelled Country, and nothing else. */
const mapsCountry = (): Models => {
  const base = fakeModels();
  const model = base.applyMap() as Exclude<LanguageModel, string>;
  type Call = { prompt: { content: unknown }[] };
  const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
  return {
    ...base,
    applyMap: () => ({
      ...model,
      doGenerate: async (o: Call) => {
        const text = JSON.stringify(o.prompt);
        const id = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Country\\"/.exec(
          text,
        )?.[1];
        const fields = id
          ? [{ id, value: USA, basis: 'guess', essay: false }]
          : [];
        return {
          ...(await gen(o)),
          content: [{ type: 'text', text: JSON.stringify({ fields }) }],
        };
      },
    }),
  } as unknown as Models;
};

describe('the runner fills a typeahead', () => {
  it('a secret value that is no option is never written into a step', withRunner(
    { '/p': country({ options: ['Canada'], label: 'Social Security Number', ownLabel: true }), '/done': { html: OK_PAGE } },
    { stop: 'always', saved: [{ id: 1, key: savedKey('Social Security Number'), question: 'Social Security Number', answer: '078-05-1120', uses: 0, lastUsedOn: null, secret: true }] },
    async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await until(() => h.state?.turn === 'not-ready', 'not-ready');
      expect(texts(h)).toContain('Social Security Number: no option for "(hidden)" (options: Canada)');
      expect(JSON.stringify(h.steps)).not.toContain('078-05-1120');
    },
  ), T);

  it.each([
    [['Canada'], 'Canada', 'Country', false],
    [null, 'none', 'Country', false],
    // A label that keeps its literal star: the miss step shows the question without it.
    [['Canada'], 'Canada', 'Country *', true],
  ] as const)(
    'options %j (label $2): no option is picked, the box is left empty, not ready twice and no review',
    (options, listed, label, ownLabel) =>
      withRunner(
        {
          '/p': country({ options: options && [...options], label, ownLabel }),
          '/done': { html: OK_PAGE },
        },
        { stop: 'always' },
        async ({ f, h, runner }) => {
          void runner.run(f.url('/p'));
          await answerThen(h, runner, USA, () => h.state?.turn === 'not-ready');
          const miss = `Country: no option for "${USA}" (options: ${listed})`;
          expect(texts(h)).toContain(miss);
          expect(h.steps.find((s) => s.text === miss)?.kind).toBe('bad');
          expect(
            texts(h).filter((t) => t === `${label} was not ready`),
          ).toHaveLength(2);
          expect(
            await runner.page?.locator('input[role=combobox]').inputValue(),
          ).toBe('');
          expect(h.states.map((s) => s.s)).not.toContain('review');
          // The miss is one unit's: the fields after it in the form are still filled.
          expect(await runner.page?.locator('#fn').inputValue()).toBe(
            'Ada Lovelace',
          );
          expect(posts(f)).toEqual([]);
        },
      )(),
    T,
  );

  it.each([
    ['a list that never settles', { options: UK, churn: true }, `Country: the options kept changing for "${USA}"`, USA],
    ['a click the page ignores', { options: UK, inertClick: true }, 'Country: picked "United States" but the page did not take it', USA],
    ['an ignored click on a place', { options: ['Houston, Texas, United States'], inertClick: true }, 'Country: picked "Houston, Texas, United States" but the page did not take it', 'Houston, TX'],
  ] as const)(
    '%s: the step says why, not that no option was listed',
    (_n, opts, step, answer) =>
      withRunner(
        { '/p': country({ ...opts, options: [...opts.options] }), '/done': { html: OK_PAGE } },
        { stop: 'always' },
        async ({ f, h, runner }) => {
          void runner.run(f.url('/p'));
          await answerThen(h, runner, answer, () => h.state?.turn === 'not-ready');
          expect(texts(h)).toContain(step);
          expect(h.steps.find((x) => x.text === step)?.kind).toBe('bad');
          expect(texts(h).filter((t) => t.includes('no option'))).toEqual([]);
          expect(texts(h).filter((t) => t === 'Country was not ready')).toHaveLength(2);
          expect(await runner.page?.locator('input[role=combobox]').inputValue()).toBe('');
        },
      )(),
    T,
  );

  it.each([
    [
      'asked, read back as the option',
      'option',
      false,
      'United States',
      'asked',
    ],
    [
      'asked, read back with a trailing space',
      'spaced',
      false,
      'United States ',
      'asked',
    ],
    ['mapped by the AI', 'option', true, 'United States', 'guess'],
  ] as const)(
    '%s: a pick is recorded, shown in review and counted as filled as the box reads it, never as typed',
    (_n, readBack, ai, value, source) =>
      withRunner(
        {
          '/p': country({
            options: UK,
            readBack,
            reveal: '<label for=ph>Phone</label><input id=ph name=ph type=tel>',
          }),
          '/done': { html: OK_PAGE },
        },
        { stop: 'always', ...(ai && { models: mapsCountry() }) },
        async ({ f, g, h, runner }) => {
          // The Phone field the pick reveals is filled from the profile (no question answered with the typed text), so
          // the page is read and resolved again after the fill: a value recorded as other than the box reads would
          // turn that field into the user's (`typed`) on the second read.
          const filled = vi.spyOn(g.gate, 'addFilled');
          void runner.run(f.url('/p'));
          await answerThen(h, runner, USA, () => h.state?.s === 'review');
          const review = runner.snapshot().review?.fields;
          expect(review).toContainEqual(
            expect.objectContaining({ label: 'Country', value, source }),
          );
          expect(review).toContainEqual(
            expect.objectContaining({ label: 'Phone', source: 'profile' }),
          );
          expect(review).toContainEqual(
            expect.objectContaining({
              label: 'Resume',
              value: 'resume.pdf',
              source: 'resume-file',
            }),
          );
          expect(texts(h).filter((t) => t.includes('no option'))).toEqual([]);
          const values = filled.mock.calls.map((c) => c[0]);
          expect(values).toContain(value);
          expect(values).not.toContain(USA);
          expect(
            await runner.page?.locator('input[role=combobox]').inputValue(),
          ).toBe(value);
          if (ai) {
            // The AI's plan stays as mapped (replaced in the page's plans, never mutated): a later round types it again.
            const plans = Object.values(
              (runner as unknown as { aiPlans: Record<string, FillPlan> })
                .aiPlans,
            );
            expect(plans.map((p) => p.value)).toContain(USA);
            expect(plans.map((p) => p.value)).not.toContain('United States');
          }
          expect(posts(f)).toEqual([]);
        },
      )(),
    T,
  );
});

describe('a retry round', () => {
  type Mode = 'ok' | 'second' | 'once';
  /** A typeahead that lists on every try (ok), only from its second try (second) or only on its first (once); counts its picks. */
  const box = (n: number, label: string, options: string[], mode: Mode) => `
<div data-field-path=q-${n}><label class=_required_x for=q-${n}>${label}</label><div><input role=combobox aria-autocomplete=list aria-expanded=false id=ta${n}></div></div>
<script>(() => {
const input = document.getElementById('ta${n}'); const options = ${JSON.stringify(options)}; const mode = '${mode}';
let tries = 0; input.addEventListener('focus', () => { tries++; });
input.addEventListener('input', () => {
  if ((mode === 'second' && tries < 2) || (mode === 'once' && tries >= 2)) return;
  const f = input.value.trim().toLowerCase().split(/\\s+/)[0];
  const hits = options.filter((x) => f && x.toLowerCase().startsWith(f));
  document.getElementById(':r${n}:')?.remove();
  const ul = document.createElement('ul'); ul.setAttribute('role', 'listbox'); ul.id = ':r${n}:';
  for (const t of hits.length ? hits : options) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = t;
    li.onclick = () => { input.dataset.picks = String(Number(input.dataset.picks ?? 0) + 1); input.value = t; ul.replaceChildren(); input.setAttribute('aria-expanded', 'false'); }; ul.append(li); }
  document.body.append(ul); input.setAttribute('aria-controls', ':r${n}:'); input.setAttribute('aria-expanded', 'true');
});})();</script>`;
  const ANS: Record<string, string> = {
    Country: USA,
    City: 'Paris',
  };

  it(
    'keeps a typeahead it already set, picks the one it missed, and picks nothing twice',
    withRunner(
      {
        '/p': {
          html: `${ASHBY_CSS}<form onsubmit="return false">${NE}${box(1, 'Country', UK, 'once')}${box(2, 'City', ['Paris, France', 'Lyon, France'], 'second')}<button type=submit>Submit</button></form>`,
        },
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        const deadline = Date.now() + 60_000;
        while (h.state?.s !== 'review') {
          if (Date.now() > deadline)
            throw new Error(`not reached; ${JSON.stringify(h.states)}`);
          if (h.state?.s === 'waiting' && h.state.turn === 'question')
            for (const q of runner.snapshot().questions)
              runner.answer(
                {
                  fieldId: q.fieldId,
                  value: ANS[q.label.replace(/\s*\*$/, '')] ?? 'x',
                },
                () => undefined,
              );
          await new Promise((r) => setTimeout(r, 25));
        }
        const page = runner.page;
        const boxes = await Promise.all(
          [1, 2].map((n) => page?.locator(`#ta${n}`).inputValue()),
        );
        expect(boxes).toEqual(['United States', 'Paris, France']);
        // The first was picked once, on its own first try: the retry round did not pick it again.
        expect(
          await page?.locator('#ta1').evaluate((e) => e.dataset.picks),
        ).toBe('1');
        const review = runner.snapshot().review?.fields ?? [];
        expect(review.find((x) => x.label === 'Country')?.value).toBe(
          'United States',
        );
        expect(review.find((x) => x.label === 'City')?.value).toBe(
          'Paris, France',
        );
        expect(posts(f)).toEqual([]);
      },
    ),
    T,
  );

  const withPage = (html: string, fn: Parameters<typeof withRunner>[2]) =>
    withRunner({ '/p': { html: `${ASHBY_CSS}<form onsubmit="return false">${NE}${html}<button type=submit>Submit</button></form>` }, '/done': { html: OK_PAGE } }, { stop: 'always' }, fn);
  /** Empties the Country box when City is first typed into (the page clears it after the pick). */
  const EMPTIER = "<script>document.getElementById('ta2').addEventListener('input', () => { document.getElementById('ta1').value = ''; }, { once: true });</script>";

  it(
    'a picked box the page empties, retried with the same plan value, is picked again',
    withPage(`${box(1, 'Country', UK, 'ok')}${box(2, 'City', ['Paris, France', 'Lyon, France'], 'second')}${EMPTIER}`, async ({ f, g, h, runner }) => {
      const filled = vi.spyOn(g.gate, 'addFilled');
      void runner.run(f.url('/p'));
      await drive(h, runner, ANS);
      expect(await runner.page!.locator('#ta1').inputValue()).toBe('United States');
      expect(await runner.page!.locator('#ta1').evaluate((e: HTMLElement) => e.dataset.picks)).toBe('2');
      // The read-back is a filled value of its own (the pick), not only the skipped retry's.
      expect(filled.mock.calls.map((c) => c[0])).toContain('United States');
      expect(posts(f)).toEqual([]);
    }),
    T,
  );

  const page = (...boxes: string[]) => ({
    html: `${ASHBY_CSS}<form onsubmit="return false">${NE}${boxes.join('')}<button type=submit>Submit</button></form>`,
  });

  it(
    'a saved answer that changes after the pick is picked again',
    () => {
      let flipped = false;
      const saved = [
        {
          id: 1,
          key: 'office location',
          question: 'Office location',
          get answer() {
            return flipped ? 'Lisbon' : 'London';
          },
          uses: 0,
          lastUsedOn: null,
          secret: false,
        },
      ];
      return withRunner(
        {
          '/p': page(
            box(1, 'Office location', ['London', 'Lisbon'], 'ok'),
            box(2, 'City', ['Paris, France', 'Lyon, France'], 'second'),
          ),
          '/done': { html: OK_PAGE },
        },
        { stop: 'always', saved },
        async ({ f, h, runner }) => {
          void runner.run(f.url('/p'));
          // The answer changes the moment the first pick lands (polled), long before the retry round reads it.
          while (!runner.page) await new Promise((r) => setTimeout(r, 10));
          const deadline = Date.now() + 60_000;
          while (h.state?.s !== 'review') {
            if (Date.now() > deadline)
              throw new Error(`not reached; ${JSON.stringify(h.states)}`);
            if (
              !flipped &&
              (await runner.page.locator('#ta1').inputValue()) === 'London'
            )
              flipped = true;
            if (h.state?.s === 'waiting' && h.state.turn === 'question')
              for (const q of runner.snapshot().questions)
                runner.answer(
                  { fieldId: q.fieldId, value: 'Paris' },
                  () => undefined,
                );
            await new Promise((r) => setTimeout(r, 10));
          }
          expect(await runner.page.locator('#ta1').inputValue()).toBe('Lisbon');
          const review = runner.snapshot().review?.fields ?? [];
          expect(review.find((x) => x.label === 'Office location')).toEqual(
            expect.objectContaining({ value: 'Lisbon', source: 'saved' }),
          );
          expect(posts(f)).toEqual([]);
        },
      )();
    },
    T,
  );

  const drive = async (h: any, runner: any, ans: Record<string, string>, tick?: () => Promise<void>) => {
    while (!runner.page) await new Promise((r) => setTimeout(r, 10));
    const deadline = Date.now() + 30_000;
    while (h.state?.s !== 'review') {
      if (Date.now() > deadline) throw new Error(`not reached; ${JSON.stringify(h.states)} ${JSON.stringify(h)}`.slice(0, 4000));
      if (tick) await tick();
      if (h.state?.s === 'waiting' && h.state.turn === 'question')
        for (const q of runner.snapshot().questions)
          runner.answer({ fieldId: q.fieldId, value: ans[q.label.replace(/\s*\*$/, '')] ?? 'x' }, () => undefined);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it('an option with direction marks, set in round 1, is kept (not picked again) on a retry round', withRunner(
    { '/p': page(box(1, 'Country', UK.map((x) => `⁦${x}⁩`), 'once'), box(2, 'City', ['Paris, France', 'Lyon, France'], 'second')), '/done': { html: OK_PAGE } },
    { stop: 'always' },
    async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await drive(h, runner, ANS);
      expect(await runner.page?.locator('#ta1').evaluate((e: HTMLElement) => e.dataset.picks)).toBe('1');
      expect(await runner.page?.locator('#ta1').inputValue()).toContain('United States');
      expect(posts(f)).toEqual([]);
    }), T);
});
