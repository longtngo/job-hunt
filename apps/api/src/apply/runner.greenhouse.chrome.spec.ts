// The runner on Greenhouse's react-select dropdowns (react-select's behaviour mimicked in test/react-select.ts), on real
// headless Chrome: each box's options are listed before it is resolved, an answer lands on one of them, the pick is
// what the box shows afterwards (never typed text), and what is posted is what was approved.
import type { LanguageModel } from 'ai';
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { readPage } from '../fill/extract';
import { type ApplyRunner, rsList, rsPick } from './runner';
import { cold, form, type Forms, type Gated, NE, on, OK_PAGE, until } from '../fill/test/forms';
import { typeahead } from '../fill/test/typeahead';
import { savedKey } from '../fill/saved-answers';
import { essaysAsked, type FakeHost, posts, withRunner } from './test/host';
import { GH_FIRST_NAME, ghChip, ghPage, ghPhone, ghUpload, rsBox, type RsBox } from '../fill/test/react-select';
import { RS_ROOT, rsReal, rsRealScript } from '../fill/test/rs-real';
import type { RealBox } from '../fill/test/rs-real-page';

const T = 60_000;
const COUNTRY: RsBox = { id: 'country', label: 'Country', required: true, options: ['United States', 'Canada', 'Canada +1', 'Mexico'] };
const LOCATION: RsBox = { id: 'candidate-location', label: 'Location (City)', required: true, async: true, options: ['Austin, Texas, United States', 'Boston, Massachusetts, United States'] };
const AUTH_Q = 'Are you legally authorized to work in the United States?';
const AUTH: RsBox = { id: 'question_1', label: AUTH_Q, required: true, options: ['Yes', 'No'] };
const IDENTITY_Q = 'How would you describe your gender identity? (mark all that apply)';
const IDENTITY: RsBox = { id: '4023134002', label: IDENTITY_Q, multi: true, options: ['Man', 'Non-binary', 'Woman', 'I prefer not to answer'] };
const GENDER: RsBox = { id: 'gender', label: 'Gender', clearable: true, value: ['Decline To Self Identify'], options: ['Male', 'Female', 'Decline To Self Identify'] };
const RESUME = ghUpload('resume', 'Resume/CV', true);
const COVER = ghUpload('cover_letter', 'Cover Letter', false);

/** Greenhouse's form posting what each box shows (its script would send it as JSON; a hidden input per box here). */
const postForm = (inner: string) =>
  `<form method="post" action="/done" id="application-form" onsubmit="for (const c of this.querySelectorAll('.select__container')) { const h = document.createElement('input'); h.type = 'hidden'; h.name = c.querySelector('input[role=combobox]').id; h.value = [...c.querySelectorAll('.select__single-value, .select__multi-value__label')].map((e) => e.textContent).join('|'); this.append(h); }"><div class="application--questions">${inner}</div><button type="submit" class="btn btn--pill">Submit application</button></form>`;
const page = (inner: string) => ({ html: ghPage(inner, { form: postForm }) });
const ROUTES = (inner: string) => ({ '/p': page(inner), '/done': { html: OK_PAGE } });

const texts = (h: FakeHost) => h.steps.map((s) => s.text);
const box = (p: Page | undefined, id: string) => p?.locator(`[id="${id}"]`);
const data = async (p: Page | undefined, id: string, k: 'opens' | 'picks') => (await box(p, id)?.evaluate((e, k) => (e as HTMLElement).dataset[k] ?? '0', k)) ?? '?';
const shows = async (p: Page | undefined, id: string) =>
  (await box(p, id)?.evaluate((e) => [...(e.parentElement?.parentElement?.querySelectorAll('.select__single-value, .select__multi-value__label') ?? [])].map((x) => x.textContent))) ?? [];
const bodyOf = (f: { log: { method: string; body: string }[] }) => Object.fromEntries(new URLSearchParams(f.log.find((l) => l.method === 'POST')?.body ?? ''));

/** Answers each question by its label (the required mark dropped) until `done()`; returns the questions as asked. */
async function answer(h: FakeHost, runner: ApplyRunner, by: Record<string, string>, done: () => boolean, ms = 40_000) {
  const asked: { label: string; kind: string; options: string[] }[] = [];
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`not reached; states: ${JSON.stringify(h.states)}; steps: ${JSON.stringify(texts(h))}`);
    if (h.state?.s === 'waiting' && h.state.turn === 'question')
      for (const q of runner.snapshot().questions) {
        const label = q.label.replace(/\s*\*$/, '');
        asked.push({ label, kind: q.kind, options: q.options });
        if (by[label] === undefined) runner.answer({ fieldId: q.fieldId, skip: true }, () => undefined);
        else runner.answer({ fieldId: q.fieldId, value: by[label] }, () => undefined);
      }
    await new Promise((r) => setTimeout(r, 25));
  }
  return asked;
}
/** fakeModels whose applyMap answers each field by `answer(label, options, call)` (null: no answer); `calls` gets each call's [label, options] pairs. */
const mapModels = (answer: (label: string, opts: string[], call: number) => string | null, calls: [string, string[]][][] = []): Models => {
  const base = essaysAsked(); // an essay's draft fails, so it is asked
  const model = base.applyMap() as Exclude<LanguageModel, string>;
  type Call = { prompt: { content: unknown }[] };
  const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
  return {
    ...base,
    applyMap: () => ({
      ...model,
      doGenerate: async (o: Call) => {
        const text = JSON.stringify(o.prompt);
        const fs = [...text.matchAll(/\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"((?:[^\\"]|\\\\\\")*)\\"(?:[^}]*?\\"options\\":\[([^\]]*)\])?/g)].map((m) => ({ id: m[1], label: m[2], opts: m[3] ? [...m[3].matchAll(/\\"([^\\"]*)\\"/g)].map((x) => x[1]) : [] }));
        calls.push(fs.map((x) => [x.label, x.opts]));
        const fields = fs.map((x) => ({ id: x.id, value: answer(x.label, x.opts, calls.length), basis: 'guess', essay: false }));
        return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields }) }] };
      },
    }),
  } as unknown as Models;
};
const TRAVEL: RsBox = { id: 'dl', label: 'Are you willing to travel?', required: true, options: ['Yes', 'No'], relabel: 'Are you willing to travel for work?' };
const travels = (call: number) => (label: string, opts: string[], n: number) => (label.startsWith('Are you willing to travel') && opts.includes('Yes') && n <= call ? 'Yes' : null);

const HELD = 'The page shows: Yes';
const BOSTON = 'Boston, Massachusetts, United States';
/** A page handler moving the box with input id `id` to `option` (opens its menu, clicks the option). */
const pageMoves = async (p: Page, id: string, option: string) => {
  await p.locator(`[id="${id}"]`).press('ArrowDown');
  await p.getByRole('option', { name: option, exact: true }).click();
  await p.locator(`[id="${id}"]`).evaluate((e) => (e as HTMLElement).blur());
};
const LICENCE_Q = 'Do you hold a driving licence?';
const TRAVEL_W = 'Are you willing to travel for work?';
type Asked = { label: string; context: string | null };
/** Until `done()`, hands each open question to `on` (which answers it, or not); returns every question as asked, in order. */
async function drive(h: FakeHost, runner: ApplyRunner, on: (q: { fieldId: string; label: string; context: string | null }, n: number) => Promise<void> | void, done: () => boolean, cap = 8) {
  const asked: Asked[] = [];
  const seen = new Set<object>();
  const deadline = Date.now() + 40_000;
  while (!done()) {
    if (Date.now() > deadline || asked.length > cap) throw new Error(`not reached; asked ${JSON.stringify(asked)} ${JSON.stringify(h.states.slice(-3))} ${JSON.stringify(texts(h).slice(-4))}`);
    if (h.state?.s === 'waiting' && h.state.turn === 'question')
      for (const q of runner.snapshot().questions) {
        if (seen.has(q)) continue;
        seen.add(q);
        asked.push({ label: q.label.replace(/\s*\*$/, ''), context: q.context });
        await on(q, asked.length);
      }
    await new Promise((r) => setTimeout(r, 25));
  }
  return asked;
}
const skip = (runner: ApplyRunner) => (q: { fieldId: string }) => runner.answer({ fieldId: q.fieldId, skip: true }, () => undefined);
const say = (runner: ApplyRunner, v: string) => (q: { fieldId: string }) => runner.answer({ fieldId: q.fieldId, value: v }, () => undefined);
/** Take control, then hand back once the run shows the user in control (an observable state, no timer). */
async function takeAndHandBack(h: FakeHost, runner: ApplyRunner) {
  runner.takeControl();
  // takeControl() hands over at once (control is the user's when it returns): no wait, so no timer to race.
  expect(runner.control).toBe('user');
  const at = h.states.length;
  void runner.handBack().catch(() => undefined);
  await until(() => h.states.slice(at).some((x) => x.s === 'running') || runner.control === 'agent', 'handed back', 10_000);
}
const reviewOf = (runner: ApplyRunner, label: string) => runner.snapshot().review?.fields.find((x) => x.label === label);
const posted = async (h: FakeHost, runner: ApplyRunner) => {
  runner.approve();
  await until(() => h.submitted !== null, 'submitted', 30_000);
};

const ANSWERS = { Country: 'Canada', 'Location (City)': 'Austin', [IDENTITY_Q]: 'Man' };
const inReview = (h: FakeHost) => () => h.state?.s === 'review';

describe('the runner on Greenhouse react-select boxes', () => {
  it(
    'lists each box, asks with its options, lands each answer on an option, shows each pick in review, and posts what was approved once',
    withRunner(ROUTES(GH_FIRST_NAME + ghPhone(COUNTRY) + rsBox(LOCATION) + RESUME + COVER + rsBox(AUTH) + rsBox(IDENTITY) + rsBox(GENDER)), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const asked = await answer(h, runner, ANSWERS, inReview(h));
      expect(asked).toEqual([
        { label: 'Country', kind: 'choice', options: COUNTRY.options },
        // An async box lists nothing until typed: asked as text.
        { label: 'Location (City)', kind: 'text', options: [] },
        { label: IDENTITY_Q, kind: 'choice', options: IDENTITY.options },
      ]);
      const review = runner.snapshot().review?.fields.map((x) => [x.label, x.value, x.source]);
      expect(review).toEqual([
        ['First Name', 'Ada', 'profile'],
        ['Country', 'Canada', 'asked'],
        ['Phone', '5550100', 'profile'],
        // Picked by overlap through a box that lists only once typed: reviewed as a guess, never as your exact answer.
        ['Location (City)', 'Austin, Texas, United States', 'loose'],
        ['Resume', 'resume.pdf', 'resume-file'],
        [AUTH_Q, 'Yes', 'profile'],
        [IDENTITY_Q, 'Man', 'asked'],
        // A value the page set is kept as the user's, its box never opened.
        ['Gender', 'Decline To Self Identify', 'typed'],
      ]);
      const p = runner.page;
      expect(await p?.locator('#resume').evaluate((e) => (e as HTMLInputElement).files?.[0]?.name)).toBe('resume.pdf');
      // Listed once, picked once: an empty input is never cleared, so no typed text and no menu are left open.
      expect(await Promise.all([COUNTRY, LOCATION, AUTH, IDENTITY, GENDER].map((b) => data(p, b.id, 'opens')))).toEqual(['2', '2', '2', '2', '0']);
      expect(await Promise.all([COUNTRY, LOCATION, AUTH, IDENTITY].map((b) => box(p, b.id)?.getAttribute('aria-expanded')))).toEqual(['false', 'false', 'false', 'false']);
      expect(posts(f)).toEqual([]);
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(posts(f)).toEqual(['POST /done']);
      expect(bodyOf(f)).toEqual({ country: 'Canada', 'candidate-location': 'Austin, Texas, United States', question_1: 'Yes', '4023134002': 'Man', gender: 'Decline To Self Identify' });
      expect(h.submitted).not.toBeNull();
    }),
    T,
  );

  it(
    'E1: a box showing other text than the option it picked ("+1" for "Canada +1") records the shown text, in one round',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...COUNTRY, shown: { 'Canada +1': '+1' } }) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, { Country: 'Canada +1' }, inReview(h));
      expect(runner.snapshot().review?.fields.find((x) => x.label === 'Country')).toMatchObject({ value: '+1', source: 'asked' });
      expect(texts(h).filter((t) => /not ready|keeps changing|page changed/.test(t))).toEqual([]);
      expect(await data(runner.page, 'country', 'picks')).toBe('1');
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(bodyOf(f)).toMatchObject({ country: '+1' });
    }),
    T,
  );

  it(
    'E2: a box whose lookup is a POST (blocked before approval) lists nothing: not ready twice, nothing sent',
    withRunner(
      { ...ROUTES(GH_FIRST_NAME + rsBox({ ...LOCATION, lookup: '/lookup' }) + RESUME), '/lookup': { html: JSON.stringify(LOCATION.options) } },
      { stop: 'always' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, ANSWERS, () => h.state?.turn === 'not-ready');
        expect(texts(h)).toContain('Location (City): no option for "Austin" (options: none)');
        expect(texts(h).filter((t) => t === 'Location (City) * was not ready')).toHaveLength(2);
        expect(posts(f)).toEqual([]);
        expect(await shows(runner.page, LOCATION.id)).toEqual([]);
        expect(await box(runner.page, LOCATION.id)?.inputValue()).toBe('');
        // One box's miss is its own: the field beside it is still filled.
        expect(await runner.page?.locator('#first_name').inputValue()).toBe('Ada');
      },
    ),
    T,
  );

  it(
    'E3: a list interrupted by Take control is not kept: listed again after hand-back and asked as a choice; a list that settled is not opened again',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(COUNTRY) + rsBox(AUTH) + rsBox(IDENTITY) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      let took = false;
      void runner.run(f.url('/p'));
      // Take control the moment the identity box opens to be listed (Country and the authorization box are listed by then).
      await new Promise<void>((ok) => {
        const t = setInterval(() => {
          const p = runner.page;
          if (!p) return;
          clearInterval(t);
          p.on('console', (m) => {
            if (took || m.text() !== `rs-open ${IDENTITY.id}`) return;
            took = true;
            runner.takeControl();
            setTimeout(() => void runner.handBack().catch(() => undefined), 300);
          });
          ok();
        }, 10);
      });
      // handBack() runs the loop again, so it settles only once the run does: not awaited.
      const asked = await answer(h, runner, ANSWERS, inReview(h));
      expect(took).toBe(true);
      expect(asked.find((q) => q.label === IDENTITY_Q)).toEqual({ label: IDENTITY_Q, kind: 'choice', options: IDENTITY.options });
      // Country's list, read before Take control, is carried onto every later read: still asked as a choice.
      expect(asked.find((q) => q.label === 'Country')).toEqual({ label: 'Country', kind: 'choice', options: COUNTRY.options });
      const p = runner.page;
      // Country: listed once (kept across the hand-back), then picked; identity: the interrupted list, the list again, the pick.
      expect(await data(p, 'country', 'opens')).toBe('2');
      expect(await data(p, IDENTITY.id, 'opens')).toBe('3');
      expect(runner.snapshot().review?.fields.find((x) => x.label === IDENTITY_Q)?.value).toBe('Man');
    }),
    T,
  );

  it(
    'E4: a required Cover Letter upload stops the run before any fill, with no box opened',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(AUTH) + RESUME + ghUpload('cover_letter', 'Cover Letter', true)), { stop: 'always' }, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/p'));
      await h.until('stopped', 30_000);
      expect(h.state?.reason).toBe('needs-file');
      expect(texts(h).some((t) => t.includes("a file the agent can't attach: Cover Letter"))).toBe(true);
      expect(g.gate.firstFill).toBe(false);
      expect(await data(runner.page, AUTH.id, 'opens')).toBe('0');
      expect(posts(f)).toEqual([]);
    }),
    T,
  );

  it(
    'a box the page changes after the pick is picked again before review: review and the post show the planned option',
    withRunner(ROUTES(rsBox({ ...AUTH, drift: 'No' }) + GH_FIRST_NAME + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      expect(runner.snapshot().review?.fields.find((x) => x.label === AUTH_Q)).toMatchObject({ value: 'Yes', source: 'profile' });
      expect(await shows(runner.page, AUTH.id)).toEqual(['Yes']);
      expect(await data(runner.page, AUTH.id, 'picks')).toBe('2');
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(bodyOf(f)).toMatchObject({ question_1: 'Yes' });
    }),
    T,
  );

  it(
    'a box changed while review is shown is not posted as it is: back to the read, picked again, approved again',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(COUNTRY) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, ANSWERS, inReview(h));
      const p = runner.page as Page;
      await p.locator('#country').press('ArrowDown');
      await p.getByRole('option', { name: 'Mexico', exact: true }).click();
      expect(await shows(p, 'country')).toEqual(['Mexico']);
      runner.approve();
      await answer(h, runner, ANSWERS, () => texts(h).includes('The page changed while it waited for your OK'));
      await answer(h, runner, ANSWERS, inReview(h));
      expect(posts(f)).toEqual([]);
      expect(runner.snapshot().review?.fields.find((x) => x.label === 'Country')?.value).toBe('Canada');
      expect(await shows(p, 'country')).toEqual(['Canada']);
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(posts(f)).toEqual(['POST /done']);
      expect(bodyOf(f)).toMatchObject({ country: 'Canada' });
    }),
    T,
  );

  it(
    'a list that never settles is not kept: the box is listed again each round, asked as text, and not ready twice',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ id: 'pick', label: 'Pick one', required: true, options: ['Yes', 'No'], churn: true }) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const asked = await answer(h, runner, { 'Pick one': 'Yes' }, () => h.state?.turn === 'not-ready');
      expect(asked[0]).toEqual({ label: 'Pick one', kind: 'text', options: [] });
      expect(texts(h)).toContain('Pick one: the options kept changing for "Yes"');
      // Round 1: list, pick; round 2: list again (nothing kept), pick.
      expect(await data(runner.page, 'pick', 'opens')).toBe('4');
      expect(posts(f)).toEqual([]);
    }),
    T,
  );

  it(
    'an Ashby typeahead (no react-select) is never opened to be listed: asked as text, even when ArrowDown would list it',
    withRunner(
      {
        '/p': { html: typeahead({ options: ['Canada', 'Mexico'], label: 'Country' }).replace('</form>', `${NE}<button type=submit>Submit</button></form><script>ta.addEventListener('keydown', (e) => e.key === 'ArrowDown' && ta.dispatchEvent(new Event('input')))</script>`) },
        '/done': { html: OK_PAGE },
      },
      { stop: 'always' },
      async ({ h, runner, f }) => {
        void runner.run(f.url('/p'));
        const asked = await answer(h, runner, { Country: 'Canada' }, inReview(h));
        expect(asked).toEqual([{ label: 'Country', kind: 'text', options: [] }]);
      },
    ),
    T,
  );

  it(
    'a box the page relabels after the AI\'s pick keeps its listed options: the AI answers it again from them, and review shows what is posted',
    () => {
      const calls: [string, string[]][][] = [];
      return withRunner(ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME), { stop: 'always', models: mapModels(travels(99), calls) }, async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, inReview(h));
        expect(calls.flat().filter(([l]) => l.startsWith('Are you'))).toEqual([
          ['Are you willing to travel? *', ['Yes', 'No']],
          ['Are you willing to travel for work? *', ['Yes', 'No']],
        ]);
        expect(runner.snapshot().review?.fields.map((x) => [x.label, x.value, x.source])).toContainEqual(['Are you willing to travel for work?', 'Yes', 'guess']);
        expect(await data(runner.page, 'dl', 'picks')).toBe('1');
        runner.approve();
        await until(() => h.submitted !== null, 'submitted', 30_000);
        expect(bodyOf(f)).toMatchObject({ dl: 'Yes' });
      })();
    },
    T,
  );

  it(
    'a box still showing the agent\'s pick is asked with the page\'s value from its first ask; an answer replaces it',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME), { stop: 'always', models: mapModels(travels(1)) }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const asked = await drive(h, runner, say(runner, 'Yes'), inReview(h));
      expect(asked).toEqual([{ label: TRAVEL_W, context: HELD }]);
      expect(reviewOf(runner, TRAVEL_W)).toMatchObject({ value: 'Yes', source: 'asked' });
      await posted(h, runner);
      expect(bodyOf(f)).toMatchObject({ dl: 'Yes' });
    }),
    T,
  );

  it(
    'a held question you skip is not asked again: kept with the page\'s value, reviewed as the agent\'s pick, posted as shown',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME), { stop: 'always', models: mapModels(travels(1)) }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      expect(await drive(h, runner, skip(runner), inReview(h))).toEqual([{ label: TRAVEL_W, context: HELD }]);
      const shown = reviewOf(runner, TRAVEL_W);
      // The value is the agent's (the AI's pick), never yours: reviewed as a guess.
      expect(shown).toMatchObject({ value: 'Yes', source: 'guess' });
      await posted(h, runner);
      expect(bodyOf(f).dl).toBe(shown?.value);
    }),
    T,
  );

  it(
    'a held question answered with no option of the box is asked again with the page\'s value; a skip then keeps it',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME), { stop: 'always', models: mapModels(travels(1)) }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const asked = await drive(h, runner, (q, n) => (n === 1 ? say(runner, 'Maybe')(q) : skip(runner)(q)), inReview(h));
      expect(asked).toEqual([{ label: TRAVEL_W, context: HELD }, { label: TRAVEL_W, context: HELD }]);
      expect(reviewOf(runner, TRAVEL_W)).toMatchObject({ value: 'Yes', source: 'guess' });
      await posted(h, runner);
      expect(bodyOf(f).dl).toBe('Yes');
    }),
    T,
  );

  it.each(['Take control', 'Stop'] as const)(
    'a held question cut short by %s is asked again: a skip given before never keeps the value',
    (how) =>
      withRunner(ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME), { stop: 'always', models: mapModels(travels(1)) }, async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        const asked = await drive(
          h,
          runner,
          async (q, n) => {
            if (n > 1) return skip(runner)(q);
            if (how === 'Take control') return takeAndHandBack(h, runner);
            await runner.stop();
            const at = h.states.length;
            void runner.handBack().catch(() => undefined); // Try again
            await until(() => h.states.slice(at).some((x) => x.s === 'running'), 'running', 10_000);
          },
          inReview(h),
        );
        expect(asked).toEqual([{ label: TRAVEL_W, context: HELD }, { label: TRAVEL_W, context: HELD }]);
        const shown = reviewOf(runner, TRAVEL_W);
        expect(shown).toMatchObject({ value: 'Yes', source: 'guess' });
        await posted(h, runner);
        expect(bodyOf(f).dl).toBe(shown?.value);
      })(),
    T,
  );

  it(
    'with an essay asked too: a held skip given before Take control is never kept; the held question is asked again (review F1)',
    withRunner(
      ROUTES(
        GH_FIRST_NAME +
          rsBox(TRAVEL) +
          // The essay appears with the relabel, so it is asked in the same round as the held question.
          "<div id=ess hidden><label for=why>Why do you want to work here?</label><textarea id=why name=why></textarea></div><script>setInterval(() => { if (document.getElementById('dl-label').textContent.includes('for work')) ess.hidden = false; }, 20)</script>" +
          RESUME,
      ),
      { stop: 'always', models: mapModels(travels(1)) },
      async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      let took = false;
      const asked = await drive(
        h,
        runner,
        async (q) => {
          if (q.label.startsWith('Why')) {
            if (took) return say(runner, 'I build things.')(q);
            took = true;
            return takeAndHandBack(h, runner);
          }
          if (!took) return skip(runner)(q); // the skip before Take control, in a round that never completes
          return say(runner, 'No')(q);
        },
        inReview(h),
      );
      // Asked together, the skip given, then Take control on the essay: after the hand-back (an essay round again, whose
      // re-resolve runs before the wait) the held question is asked again, never kept from that skip.
      expect(asked.slice(0, 2)).toEqual([
        { label: TRAVEL_W, context: HELD },
        { label: 'Why do you want to work here?', context: null },
      ]);
      expect(asked.slice(2)).toContainEqual({ label: TRAVEL_W, context: HELD });
      expect(reviewOf(runner, TRAVEL_W)).toMatchObject({ value: 'No', source: 'asked' });
      await posted(h, runner);
      expect(bodyOf(f).dl).toBe('No');
    },
    ),
    T,
  );

  it(
    'two held boxes, Take control while both are asked: both are asked again, each skip keeps its own page value',
    withRunner(
      ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + rsBox({ ...TRAVEL, id: 'dl2', label: 'Are you willing to travel abroad?', relabel: 'Are you willing to travel abroad for work?' }) + RESUME),
      { stop: 'always', models: mapModels(travels(1)) },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        let took = false;
        const asked = await drive(
          h,
          runner,
          async (q, n) => {
            if (n === 2 && !took) {
              took = true; // both questions are open: the first left unanswered, the second the moment of Take control
              return takeAndHandBack(h, runner);
            }
            if (n > 2) skip(runner)(q);
          },
          inReview(h),
        );
        // Both are asked with their page value before Take control, and both again after it (the first questions dropped unanswered).
        const ABROAD = 'Are you willing to travel abroad for work?';
        expect(asked.map((a) => [a.label, a.context])).toEqual([
          [TRAVEL_W, HELD],
          [ABROAD, HELD],
          [TRAVEL_W, HELD],
          [ABROAD, HELD],
        ]);
        expect([reviewOf(runner, TRAVEL_W), reviewOf(runner, 'Are you willing to travel abroad for work?')].map((x) => [x?.value, x?.source])).toEqual([
          ['Yes', 'guess'],
          ['Yes', 'guess'],
        ]);
        await posted(h, runner);
        expect(bodyOf(f)).toMatchObject({ dl: 'Yes', dl2: 'Yes' });
      },
    ),
    T,
  );

  it(
    'an optional box whose AI answer becomes a skip after a relabel is asked with the page\'s value (AI plan path)',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...TRAVEL, required: false }) + RESUME), { stop: 'always', models: mapModels(travels(1)) }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      expect(await drive(h, runner, say(runner, 'No'), inReview(h))).toEqual([{ label: TRAVEL_W, context: HELD }]);
      await posted(h, runner);
      expect(bodyOf(f).dl).toBe('No');
    }),
    T,
  );

  it(
    'a select the page relabels and resets to its placeholder holds nothing: skipped, never asked about "Select..."',
    withRunner(
      ROUTES(
        GH_FIRST_NAME +
          '<div><label id=sl for=s>Are you willing to travel?</label><select id=s name=s><option value="">Select...</option><option>Yes</option><option>No</option></select></div>' +
          "<script>s.addEventListener('change', () => setTimeout(() => { sl.textContent = 'Are you willing to travel for work?'; s.value = ''; }, 50), { once: true })</script>" +
          RESUME,
      ),
      { stop: 'always', models: mapModels(travels(1)) },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        expect(await drive(h, runner, skip(runner), inReview(h))).toEqual([]);
        expect(reviewOf(runner, TRAVEL_W)).toBeUndefined();
        runner.approve();
        await until(() => posts(f).length > 0, 'posted', 15_000);
        expect(bodyOf(f).s).toBe('');
      },
    ),
    T,
  );

  it(
    'a box the page moves to another listed option on the click is not set: never posted unreviewed under never (review F2)',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...AUTH, wrong: { Yes: 'No' } }) + RESUME), { stop: 'never' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await drive(h, runner, skip(runner), () => h.state?.turn === 'not-ready' || h.submitted !== null || h.state?.s === 'review');
      expect(h.submitted).toBeNull();
      expect(posts(f)).toEqual([]);
      expect(texts(h)).toContain(`${AUTH_Q}: picked "Yes" but the page did not take it`);
    }),
    T,
  );

  it(
    'a static box whose options load after 1 s is never typed into by overlap: "Yes, I am" is never posted unreviewed under unsure (review F3)',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...AUTH, options: ['Yes, I am', 'No'], slow: 1100 }) + RESUME), { stop: 'unsure' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const asked = await drive(h, runner, say(runner, 'Yes, I am'), () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
      // Answered from its own options once they load: asked, never filled from the profile's "Yes" by overlap.
      expect(h.submitted).toBeNull();
      expect(asked.map((a) => a.label)).toContain(AUTH_Q);
      expect(reviewOf(runner, AUTH_Q)).toMatchObject({ value: 'Yes, I am', source: 'asked' });
      expect(posts(f)).toEqual([]);
    }),
    T,
  );

  it(
    'a multi box the page moved after the agent\'s pick is not folded into the answer: never posted unreviewed under never (review F4)',
    withRunner(ROUTES(rsBox({ ...IDENTITY, id: 'langs', label: 'Which languages do you write?', required: true, options: ['Go', 'Rust', 'Python'], drift: 'Rust' }) + GH_FIRST_NAME + RESUME), { stop: 'never' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await drive(h, runner, say(runner, 'Go'), () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
      if (h.submitted !== null) throw new Error(`posted unreviewed: ${JSON.stringify(bodyOf(f))}`);
      expect(posts(f)).toEqual([]);
    }),
    T,
  );

  it(
    'an abort that lands on the option click leaves the pick the agent\'s, never yours: two boxes, both filled (review F6)',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...AUTH, lateShow: 400 }) + rsBox({ ...COUNTRY, required: true }) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      let took = false;
      void runner.run(f.url('/p'));
      await until(() => !!runner.page, 'page', 20_000);
      (runner.page as Page).on('console', (m) => {
        if (took || m.text() !== `rs-pick ${AUTH.id}`) return;
        took = true;
        void takeAndHandBack(h, runner);
      });
      await drive(h, runner, say(runner, 'Canada'), inReview(h));
      expect(took).toBe(true);
      expect(reviewOf(runner, AUTH_Q)).toMatchObject({ value: 'Yes', source: 'profile' });
      expect(reviewOf(runner, 'Country')).toMatchObject({ value: 'Canada', source: 'asked' });
      await posted(h, runner);
      expect(bodyOf(f)).toMatchObject({ question_1: 'Yes', country: 'Canada' });
    }),
    T,
  );

  it.each(['never', 'always'] as const)(
    'an async box the page moves to another option on the click is not set: never posted or reviewed as your answer (%s)',
    (stop) =>
      withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...LOCATION, wrong: { 'Austin, Texas, United States': BOSTON } }) + RESUME), { stop }, async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, { 'Location (City)': 'Austin' }, () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
        expect(h.submitted).toBeNull();
        expect(posts(f)).toEqual([]);
        expect(reviewOf(runner, 'Location (City)')?.source).not.toBe('asked');
      })(),
    T,
  );

  it.each(['unsure', 'never'] as const)(
    'a static box showing "No options" while its options load: a pick by overlap always stops for review (%s)',
    (stop) =>
      withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...AUTH, options: [], incremental: ['Yes, I am', 'No'], step: 1200 }) + RESUME), { stop }, async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
        expect(h.submitted).toBeNull();
        expect(posts(f)).toEqual([]);
        const r = reviewOf(runner, AUTH_Q);
        if (r) expect(r).toMatchObject({ value: 'Yes, I am', source: 'loose' });
        expect(h.state?.s === 'review' || h.state?.turn === 'not-ready').toBe(true);
      })(),
    T,
  );

  it(
    'an async box answered with its option\'s exact text is your answer, not a guess: reviewed as asked',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(LOCATION) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, { 'Location (City)': 'Austin, Texas, United States' }, inReview(h));
      expect(reviewOf(runner, 'Location (City)')).toMatchObject({ value: 'Austin, Texas, United States', source: 'asked' });
    }),
    T,
  );

  it(
    'a loose pick stays a guess on the next round (a field its pick reveals): still reviewed under never',
    withRunner(
      ROUTES(
        GH_FIRST_NAME +
          rsBox({ ...AUTH, options: [], incremental: ['Yes, I am', 'No'], step: 1200 }) +
          "<div id=rev hidden><label for=ph>Phone</label><input id=ph name=ph type=tel></div><script>setInterval(() => { if (document.querySelector('.select__single-value')) rev.hidden = false; }, 20)</script>" +
          RESUME,
      ),
      { stop: 'never' },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
        expect(h.submitted).toBeNull();
        expect(reviewOf(runner, 'Phone')).toMatchObject({ source: 'profile' });
        expect(reviewOf(runner, AUTH_Q)).toMatchObject({ value: 'Yes, I am', source: 'loose' });
      },
    ),
    T,
  );

  // Reveal delays: real Greenhouse reveals take 28-97 ms; the cases use 250 ms, which the wait covers (misses start near 1 s) and which fails without it.
  // A react-select pick planned from the profile gets no AI-plan settle: the read after the round's fills must itself wait out a field the pick reveals.
  const reveals = (ms: number) =>
    `<div id=rev hidden><label for=ph>Phone</label><input id=ph name=ph type=tel></div><script>let seen = false; setInterval(() => { if (!seen && document.querySelector('.select__single-value')) { seen = true; setTimeout(() => { rev.hidden = false; }, ${ms}); } }, 20)</script>`;
  /** Runs to review with Resume placed BEFORE the box (no upload quiet time after the pick); returns the wait from the pick to review. */
  const afterPick = async (h: FakeHost, runner: ApplyRunner, f: Forms) => {
    let picked = 0;
    void runner.run(f.url('/p'));
    while (!runner.page) await new Promise((r) => setTimeout(r, 5));
    runner.page.on('console', (m) => m.text() === 'rs-pick question_1' && (picked ||= Date.now()));
    await until(() => h.state?.s === 'review' || (h.state?.s === 'waiting' && h.state.turn === 'question'), 'review or a question', 30_000);
    return Date.now() - picked;
  };

  it(
    'a profile pick that reveals a field 250 ms later: the field is asked in the same round, not missing from review',
    withRunner(ROUTES(GH_FIRST_NAME + RESUME + rsBox(AUTH) + reveals(250)), { stop: 'always' }, async ({ f, h, runner }) => {
      const stable = vi.spyOn(runner as unknown as { stable: (r: unknown, capMs: number, same: number) => Promise<unknown> }, 'stable');
      await afterPick(h, runner, f);
      // Only the post-fill wait (several matching reads); autofill's own single-read waits are not counted.
      const postFill = stable.mock.calls.filter(([, , same]) => same > 1);
      expect(postFill).toHaveLength(1); // the pick's round waits; the round that only types Phone into the revealed field does not
      expect(reviewOf(runner, 'Phone')).toMatchObject({ value: '5550100', source: 'profile' });
      expect(reviewOf(runner, AUTH_Q)).toMatchObject({ value: 'Yes', source: 'profile' });
      expect(texts(h).filter((t) => t.startsWith('Filled'))).toHaveLength(2); // the pick's round, then the field it revealed
    }),
    T,
  );

  it(
    'a profile pick that reveals nothing: one round, and the wait after the pick stays inside the cap',
    withRunner(ROUTES(GH_FIRST_NAME + RESUME + rsBox(AUTH)), { stop: 'always' }, async ({ f, h, runner }) => {
      const waited = await afterPick(h, runner, f);
      expect(reviewOf(runner, 'Phone')).toBeUndefined();
      expect(texts(h).filter((t) => t.startsWith('Filled'))).toHaveLength(1);
      expect(waited).toBeLessThan(2000);
    }),
    T,
  );

  // The same wait after the other option fills: a native select and a radio group planned from the profile (no AI plan, so no settle before this fix). The timer starts only on the field's own event: the Resume upload fires `change` first.
  const revealsOn = (event: string, ms: number) =>
    `<div id=rev hidden><label for=ph>Phone</label><input id=ph name=ph type=tel></div><script>document.addEventListener('${event}', (e) => e.target.name === 'q' && setTimeout(() => { rev.hidden = false; }, ${ms}))</script>`;
  const SELECT = `<label for=q>${AUTH_Q}</label><select id=q name=q><option value="">Select</option><option>Yes</option><option>No</option></select>`;
  const RADIO = `<fieldset><legend>${AUTH_Q}</legend><label><input type=radio name=q value=Yes> Yes</label><label><input type=radio name=q value=No> No</label></fieldset>`;
  for (const [what, inner, event, ms] of [['a native select', SELECT, 'change', 250], ['a radio group', RADIO, 'click', 250]] as const)
    it(
      `${what} planned from the profile that reveals a field ${ms} ms later: the field is asked in the same round`,
      withRunner(ROUTES(GH_FIRST_NAME + RESUME + inner + revealsOn(event, ms)), { stop: 'always' }, async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await until(() => h.state?.s === 'review' || (h.state?.s === 'waiting' && h.state.turn === 'question'), 'review or a question', 30_000);
        expect(reviewOf(runner, 'Phone')).toMatchObject({ source: 'profile' });
        expect(reviewOf(runner, AUTH_Q)).toMatchObject({ value: 'Yes', source: 'profile' });
      }),
      T,
    );

  it(
    'a page that never goes quiet after a pick is read at the cap, not waited on',
    withRunner(
      ROUTES(GH_FIRST_NAME + RESUME + rsBox(AUTH) + "<input id=tick name=tick aria-label=Ticker><script>let seen = false; setInterval(() => { if (document.querySelector('.select__single-value')) tick.value = String(Date.now()); }, 100)</script>"),
      { stop: 'always' },
      async ({ f, h, runner }) => {
        const waited = await afterPick(h, runner, f);
        expect(waited).toBeGreaterThan(3500); // it did wait (the cap is 4 s) ...
        expect(waited).toBeLessThan(8000); // ... and stopped waiting
      },
    ),
    T,
  );

  it(
    'two held boxes; the page moves one while its question is open: the skip never keeps the old value, review shows what is posted',
    withRunner(
      ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + rsBox({ ...TRAVEL, id: 'dl2', label: 'Are you willing to travel abroad?', relabel: 'Are you willing to travel abroad for work?' }) + RESUME),
      { stop: 'always', models: mapModels(travels(1)) },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        let moved = false;
        const asked = await drive(
          h,
          runner,
          async (q) => {
            if (!moved) {
              moved = true;
              await pageMoves(runner.page as Page, 'dl', 'No'); // a page handler, while the question is open
            }
            skip(runner)(q);
          },
          inReview(h),
        );
        expect(asked).toContainEqual({ label: TRAVEL_W, context: 'The page shows: No' });
        const shown = [reviewOf(runner, TRAVEL_W), reviewOf(runner, 'Are you willing to travel abroad for work?')].map((x) => x?.value);
        expect(shown).toEqual(['No', 'Yes']);
        await posted(h, runner);
        expect([bodyOf(f).dl, bodyOf(f).dl2]).toEqual(shown);
      },
    ),
    T,
  );

  it(
    'a box whose options cannot be read says so in a step (review F9)',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...AUTH, vanish: true }) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await until(() => texts(h).some((t) => t.startsWith(`${AUTH_Q}: its options could not be read`)), 'step', 30_000);
      expect(h.steps.find((x) => x.text.startsWith(`${AUTH_Q}: its options`))?.kind).toBe('bad');
    }),
    T,
  );

  it(
    'a saved answer taken by a loose pick (a different, overlapping option) is a guess and no use of the saved answer',
    withRunner(
      ROUTES(GH_FIRST_NAME + rsBox({ id: 'question_7', label: LICENCE_Q, required: true, options: [], incremental: ['Yes, I am', 'No'], step: 1200 }) + RESUME),
      { stop: 'always', saved: [{ id: 9, key: savedKey(LICENCE_Q), question: LICENCE_Q, answer: 'Yes', uses: 0, lastUsedOn: null, secret: false }] },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
        const r = reviewOf(runner, LICENCE_Q);
        expect(r).toMatchObject({ value: 'Yes, I am', source: 'loose' });
        expect(r).not.toHaveProperty('savedId');
      },
    ),
    T,
  );

  it(
    'a loose pick of a saved answer stays no use of it on the next round (a field its pick reveals)',
    withRunner(
      ROUTES(
        GH_FIRST_NAME +
          rsBox({ id: 'question_7', label: LICENCE_Q, required: true, options: [], incremental: ['Yes, I am', 'No'], step: 1200 }) +
          "<div id=rev hidden><label for=ph>Phone</label><input id=ph name=ph type=tel></div><script>setInterval(() => { if (document.querySelector('.select__single-value')) rev.hidden = false; }, 20)</script>" +
          RESUME,
      ),
      { stop: 'always', saved: [{ id: 9, key: savedKey(LICENCE_Q), question: LICENCE_Q, answer: 'Yes', uses: 0, lastUsedOn: null, secret: false }] },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, () => h.submitted !== null || h.state?.s === 'review' || h.state?.turn === 'not-ready');
        expect(reviewOf(runner, 'Phone')).toMatchObject({ source: 'profile' });
        const r = reviewOf(runner, LICENCE_Q);
        expect(r).toMatchObject({ value: 'Yes, I am', source: 'loose' });
        expect(r).not.toHaveProperty('savedId');
      },
    ),
    T,
  );

  it(
    'a saved answer the page moves to another option while its question is open: the skip keeps what the page shows, and that is no use of the saved answer',
    withRunner(
      ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME),
      { stop: 'always', saved: [{ id: 1, key: savedKey(TRAVEL.label), question: TRAVEL.label, answer: 'Yes', uses: 1, lastUsedOn: null, secret: false }] },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        let moved = false;
        await drive(
          h,
          runner,
          async (q) => {
            if (!moved) {
              moved = true;
              await pageMoves(runner.page as Page, 'dl', 'No'); // a page handler, while the question is open
            }
            skip(runner)(q);
          },
          inReview(h),
        );
        expect(moved).toBe(true);
        const r = reviewOf(runner, TRAVEL_W);
        expect(r).toMatchObject({ value: 'No', source: 'saved' });
        expect(r).not.toHaveProperty('savedId');
      },
    ),
    T,
  );

  it(
    'a held value the agent wrote from a saved answer is kept as saved, through the relabel',
    withRunner(
      ROUTES(GH_FIRST_NAME + rsBox(TRAVEL) + RESUME),
      { stop: 'always', saved: [{ id: 1, key: savedKey(TRAVEL.label), question: TRAVEL.label, answer: 'Yes', uses: 1, lastUsedOn: null, secret: false }] },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, inReview(h));
        expect(runner.snapshot().review?.fields.find((x) => x.label === 'Are you willing to travel for work?')).toMatchObject({ value: 'Yes', source: 'saved', savedId: 1 }); // the kept field still names its saved answer
        expect(bodyOf(f)).toEqual({});
      },
    ),
    T,
  );

  it(
    'a required box that moves into another person\'s section and still shows the agent\'s pick is asked with the section and what the page shows; skipping that keeps the value',
    withRunner(
      ROUTES(GH_FIRST_NAME + '<fieldset><legend>Travel</legend>' + rsBox({ ...TRAVEL, resection: 'Emergency contact' }) + '</fieldset>' + RESUME),
      { stop: 'always', models: mapModels(travels(1)) },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        const asked: (string | null)[] = [];
        await drive(
          h,
          runner,
          (q) => {
            asked.push(q.context);
            skip(runner)(q);
          },
          inReview(h),
        );
        expect(asked).toEqual(['The page shows: Yes\nEmergency contact']);
        expect(runner.snapshot().review?.fields.find((x) => x.label === TRAVEL_W)).toMatchObject({ value: 'Yes' });
      },
    ),
    T,
  );

  it(
    'a box in a section that names no other person, held value ending in the section name (the page reads values whitespace-normalized): asked with the whole value; skipping that keeps it',
    withRunner(
      ROUTES(GH_FIRST_NAME + '<fieldset><legend>Travel</legend>' + rsBox({ ...TRAVEL, options: ['Yes Contact', 'No'], resection: 'Contact' }) + '</fieldset>' + RESUME),
      { stop: 'always', models: mapModels((label, opts, n) => (label.startsWith('Are you willing to travel') && n <= 1 ? opts[0] : null)) },
      async ({ f, h, runner }) => {
        void runner.run(f.url('/p'));
        const asked: (string | null)[] = [];
        await drive(
          h,
          runner,
          (q) => {
            asked.push(q.context);
            skip(runner)(q);
          },
          inReview(h),
        );
        expect(asked).toEqual(['The page shows: Yes Contact']);
        expect(runner.snapshot().review?.fields.find((x) => x.label === TRAVEL_W)).toMatchObject({ value: 'Yes Contact' });
      },
    ),
    T,
  );

  it(
    'an optional box relabelled to someone else\'s question (never filled by rules) that still shows the agent\'s pick is asked with that value, not skipped',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...TRAVEL, required: false, relabel: 'Is your reference willing to travel?' }) + RESUME), { stop: 'always', models: mapModels(travels(1)) }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      const asked: { label: string; context: string | null }[] = [];
      const deadline = Date.now() + 40_000;
      while (h.state?.s !== 'review') {
        if (Date.now() > deadline) throw new Error(`not reached; ${JSON.stringify(h.states)} ${JSON.stringify(texts(h))}`);
        if (h.state?.s === 'waiting' && h.state.turn === 'question')
          for (const q of runner.snapshot().questions) {
            asked.push({ label: q.label, context: q.context });
            runner.answer({ fieldId: q.fieldId, value: 'No' }, () => undefined);
          }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(asked).toEqual([{ label: 'Is your reference willing to travel?', context: 'The page shows: Yes' }]);
      expect(runner.snapshot().review?.fields.map((x) => [x.label, x.value, x.source])).toContainEqual(['Is your reference willing to travel?', 'No', 'asked']);
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(bodyOf(f)).toMatchObject({ dl: 'No' });
    }),
    T,
  );

  it(
    'a box whose options the page swaps after they were listed takes only an exact option: no overlap pick, not ready twice',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox({ ...AUTH, swap: ['Yes, I am', 'No'] }) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, () => h.state?.turn === 'not-ready');
      expect(texts(h)).toContain(`${AUTH_Q}: no option for "Yes" (options: Yes, I am, No)`);
      expect(await shows(runner.page, AUTH.id)).toEqual([]);
      expect(posts(f)).toEqual([]);
    }),
    T,
  );

  it.each([
    ['multi', { id: 'q_id', label: 'Which languages do you write?', required: true, options: ['Go', 'Rust', 'Python'], multi: true } as RsBox, 'Go', 'Ru'],
    ['single', { id: 'q_one', label: 'Preferred office', required: true, options: ['Austin', 'Boston', 'Remote'] } as RsBox, 'Austin', 'Bos'],
  ])('%s box: text left typed under Take control is never what review shows: review shows the pick, and the pick is posted', (_n, B, pickIt, typed) =>
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(B) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      runner.takeControl();
      const pg = runner.page as Page;
      await pg.locator(`#${B.id}`).click();
      await pg.getByRole('option', { name: pickIt, exact: true }).click();
      await pg.locator(`#${B.id}`).click();
      await pg.locator(`#${B.id}`).pressSequentially(typed);
      void runner.handBack().catch(() => undefined);
      await until(() => h.state?.s === 'running', 'running', 10_000);
      const before = h.states.length;
      // Read as the pick it shows (the typed text cleared, then read again): kept as yours, never asked as if empty.
      expect(await answer(h, runner, {}, () => h.states.length > before && h.state?.s === 'review')).toEqual([]);
      expect(runner.snapshot().review?.fields.find((x) => x.label === B.label)).toMatchObject({ value: pickIt, source: 'typed' });
      expect(await box(pg, B.id)?.inputValue()).toBe('');
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(bodyOf(f)[B.id]).toBe(pickIt);
    })(),
  T);

  it(
    'a box you pick under Take control before it was ever asked, text left typed, is read as your pick: never asked, kept and posted',
    withRunner(ROUTES(GH_FIRST_NAME + rsBox(AUTH) + rsBox({ id: 'q_one', label: 'Preferred office', required: true, options: ['Austin', 'Boston', 'Remote'] }) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
      let done = false;
      void runner.run(f.url('/p'));
      await until(() => !!runner.page, 'page', 20_000);
      const pg = runner.page as Page;
      pg.on('console', (m) => {
        if (done || m.text() !== `rs-open ${AUTH.id}`) return;
        done = true;
        runner.takeControl();
        void (async () => {
          await new Promise((r) => setTimeout(r, 300));
          await pg.locator('#q_one').click();
          await pg.getByRole('option', { name: 'Austin', exact: true }).click();
          await pg.locator('#q_one').click();
          await pg.locator('#q_one').pressSequentially('Bos');
          void runner.handBack().catch(() => undefined);
        })();
      });
      await until(() => done, 'took control', 20_000);
      const asked = await answer(h, runner, {}, inReview(h));
      expect(asked.map((q) => q.label)).not.toContain('Preferred office');
      expect(runner.snapshot().review?.fields.find((x) => x.label === 'Preferred office')).toMatchObject({ value: 'Austin', source: 'typed' });
      runner.approve();
      await until(() => h.submitted !== null, 'submitted', 30_000);
      expect(bodyOf(f)).toMatchObject({ q_one: 'Austin', question_1: 'Yes' });
    }),
    T,
  );

  it(
    'a worded saved answer goes to the AI with the box\'s options, and the AI\'s option is what is picked',
    () => {
      const seen: string[][] = [];
      const base = fakeModels();
      const model = base.applyMap() as Exclude<LanguageModel, string>;
      type Call = { prompt: { content: unknown }[] };
      const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
      const models = {
        ...base,
        applyMap: () => ({
          ...model,
          doGenerate: async (o: Call) => {
            const text = JSON.stringify(o.prompt);
            const m = /\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"Are you willing to travel[^}]*?\\"options\\":\[([^\]]*)\]/.exec(text);
            const opts = m ? [...m[2].matchAll(/\\"([^\\"]*)\\"/g)].map((x) => x[1]) : [];
            seen.push(opts);
            return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: m ? [{ id: m[1], value: 'Yes', basis: 'saved', essay: false }] : [] }) }] };
          },
        }),
      } as unknown as Models;
      const DL = 'Are you willing to travel?';
      return withRunner(
        ROUTES(GH_FIRST_NAME + rsBox({ id: 'dl', label: DL, required: true, options: ['Yes', 'No'] }) + RESUME),
        { stop: 'always', models, saved: [{ id: 1, key: savedKey(DL), question: DL, answer: 'Yes, up to 25%', uses: 1, lastUsedOn: null, secret: false }] },
        async ({ f, h, runner }) => {
          void runner.run(f.url('/p'));
          await answer(h, runner, {}, inReview(h));
          expect(seen).toEqual([['Yes', 'No']]);
          expect(runner.snapshot().review?.fields.find((x) => x.label === DL)).toMatchObject({ value: 'Yes', source: 'guess' });
        },
      )();
    },
    T,
  );
});

/** rsPick on one box of a page, the reader's stamp on it; `before` runs first (a page handler). */
const pickOn = (b: RsBox, value: string, exact: boolean, before?: (p: Page) => Promise<void>, signal = new AbortController().signal, mine?: string) =>
  new Promise<{ r: Awaited<ReturnType<typeof rsPick>>; shows: string[]; input: string; expanded: string | null; picks: string; wrote: string[] }>((ok, ko) => {
    on(ghPage(GH_FIRST_NAME + rsBox(b), { form }), async (p) => {
      const id = (await readPage(p, cold)).fields.find((x) => x.kind === 'combobox')?.id ?? '-';
      await before?.(p);
      const loc = p.locator(`[data-jh-f="${id}"]`);
      const wrote: string[] = [];
      const r = await rsPick(loc, id, value, { timeout: 1000, signal }, exact, { mine, wrote: (x) => wrote.push(x) });
      ok({ r, shows: await shows(p, b.id), input: await loc.inputValue(), expanded: await loc.getAttribute('aria-expanded'), picks: await data(p, b.id, 'picks'), wrote });
    }).catch(ko);
  });

describe('rsPick()', () => {
  it('a single box: the option is clicked and read back as the box shows it', async () => {
    const o = await pickOn(AUTH, 'Yes', true);
    expect(o).toEqual({ r: { got: 'Yes', seen: ['Yes', 'No'], why: null }, shows: ['Yes'], input: '', expanded: 'false', picks: '1', wrote: ['Yes'] });
  }, T);

  it('E1: a single box showing other text for the option reads back that text', async () => {
    const o = await pickOn({ ...COUNTRY, shown: { 'Canada +1': '+1' } }, 'Canada +1', true);
    expect([o.r.got, o.r.why, o.shows]).toEqual(['+1', null, ['+1']]);
  }, T);

  it('a multi box holding a value adds the answer and keeps the value (its empty input is never cleared)', async () => {
    const o = await pickOn({ ...IDENTITY, value: ['Woman'] }, 'Man', true);
    expect([o.r.got, o.shows, o.expanded]).toEqual(['Woman, Man', ['Woman', 'Man'], 'false']);
  }, T);

  it.each([true, false])('a multi box already holding the answer is not clicked (held options hidden: %s)', async (hideSelected) => {
    const o = await pickOn({ ...IDENTITY, value: ['Man'], hideSelected }, 'Man', true);
    expect([o.r.got, o.r.why, o.shows, o.picks, o.expanded]).toEqual(['Man', null, ['Man'], '0', 'false']);
  }, T);

  it('no matching option: nothing clicked, the box closed and empty', async () => {
    const o = await pickOn(AUTH, 'Maybe', true);
    expect(o).toEqual({ r: { got: null, seen: ['Yes', 'No'], why: 'no-match' }, shows: [], input: '', expanded: 'false', picks: '0', wrote: [] });
  }, T);

  it('a miss on a multi box keeps the value it holds', async () => {
    const o = await pickOn({ ...IDENTITY, value: ['Woman'] }, 'Robot', true);
    expect([o.r.why, o.shows, o.expanded]).toEqual(['no-match', ['Woman'], 'false']);
  }, T);

  it('a listed box takes an exact option only; an unlisted one takes the best overlap', async () => {
    expect((await pickOn(AUTH, 'Yes please', true)).r.why).toBe('no-match');
    expect((await pickOn(AUTH, 'Yes please', false)).r.got).toBe('Yes');
  }, T);

  it('an async box lists nothing until typed: the value is typed, the option it lists picked, the typed text gone', async () => {
    const o = await pickOn(LOCATION, 'Austin', false);
    expect([o.r.got, o.shows, o.input, o.expanded]).toEqual(['Austin, Texas, United States', ['Austin, Texas, United States'], '', 'false']);
  }, T);

  it('an async box with no match: the typed text is cleared and the box closed', async () => {
    const o = await pickOn(LOCATION, 'Zzyzx', false);
    expect([o.r.got, o.r.why, o.shows, o.input, o.expanded]).toEqual([null, 'no-list', [], '', 'false']);
  }, T);

  it('an async box whose list comes 800 ms after typing (within the timeout) is still picked', async () => {
    expect((await pickOn({ ...LOCATION, delay: 800 }, 'Austin', false)).r.got).toBe('Austin, Texas, United States');
  }, T);

  it('a clearable box that clears on Escape when closed keeps its pick (Escape only on an open menu)', async () => {
    const o = await pickOn({ ...AUTH, clearable: true, escapeClears: true }, 'Yes', true);
    expect([o.r.got, o.shows]).toEqual(['Yes', ['Yes']]);
  }, T);

  it('an option named with a space, $, |, [, * and a leading - is picked by its exact text', async () => {
    const odd = '-a $|[* b';
    const o = await pickOn({ ...AUTH, options: ['-a', odd, 'a b'] }, odd, true);
    expect([o.r.got, o.shows]).toEqual([odd, [odd]]);
  }, T);

  it('a box showing another value whose click the page ignores is not a pick: not-taken, the value kept', async () => {
    const inert = (p: Page) => p.evaluate(() => document.addEventListener('click', (e) => (e.target as Element).closest('[role=option]') && e.stopPropagation(), true));
    const o = await pickOn({ ...AUTH, value: ['No'] }, 'Yes', true, inert);
    expect([o.r.got, o.r.why, o.shows, o.expanded]).toEqual([null, 'not-taken', ['No'], 'false']);
  }, T);

  it('a click the page turns into another listed option is not a pick, and what the box shows is reported to be recorded', async () => {
    const o = await pickOn({ ...AUTH, wrong: { Yes: 'No' } }, 'Yes', true);
    expect([o.r.got, o.r.why, o.shows, o.wrote]).toEqual([null, 'not-taken', ['No'], ['Yes', 'No']]);
  }, T);

  it.each([
    ['swaps the option for another', { wrong: { Man: 'Woman' } }],
    ['adds a value of its own beside it', { alsoAdds: 'Woman' }],
  ])('a multi box whose click the page %s is not a pick: only its previous values plus the option count', async (_n, x) => {
    const o = await pickOn({ ...IDENTITY, ...x }, 'Man', true);
    expect([o.r.got, o.r.why]).toEqual([null, 'not-taken']);
  }, T);

  it('a multi box showing a value other than the one the agent wrote is not picked into (it is drift)', async () => {
    const o = await pickOn({ ...IDENTITY, value: ['Woman'] }, 'Man', true, undefined, undefined, 'Non-binary');
    expect([o.r.got, o.r.why, o.shows, o.picks]).toEqual([null, 'not-taken', ['Woman'], '0']);
  }, T);

  it('a box showing other text (+1) whose click on another option the page ignores is not a pick: its old shown text is no new value', async () => {
    const inert = (p: Page) => p.evaluate(() => document.addEventListener('click', (e) => (e.target as Element).closest('[role=option]') && e.stopPropagation(), true));
    const o = await pickOn({ ...COUNTRY, value: ['Canada +1'], shown: { 'Canada +1': '+1' } }, 'Mexico', true, inert);
    expect([o.r.got, o.r.why, o.shows]).toEqual([null, 'not-taken', ['+1']]);
  }, T);

  it('an async box whose click the page turns into another option is not a pick (its list was read after typing)', async () => {
    const o = await pickOn({ ...LOCATION, wrong: { 'Austin, Texas, United States': BOSTON } }, 'Austin', false);
    expect([o.r.got, o.r.why]).toEqual([null, 'not-taken']);
  }, T);

  it('a static box still loading (read after typing) whose click the page turns into No is not a pick', async () => {
    const o = await pickOn({ ...AUTH, slow: 1500, wrong: { Yes: 'No' } }, 'Yes', true);
    expect([o.r.got, o.r.why]).toEqual([null, 'not-taken']);
  }, T);

  it('a click the page ignores is not a pick: not-taken, the menu closed', async () => {
    const inert = (p: Page) => p.evaluate(() => document.addEventListener('click', (e) => (e.target as Element).closest('[role=option]') && e.stopPropagation(), true));
    const o = await pickOn(AUTH, 'Yes', true, inert);
    expect([o.r.got, o.r.why, o.shows, o.expanded]).toEqual([null, 'not-taken', [], 'false']);
  }, T);

  it('an abort while the list is read closes the box, then rejects', async () => {
    const ac = new AbortController();
    let after: { input: string; expanded: string | null } | null = null;
    await expect(
      on(ghPage(GH_FIRST_NAME + rsBox(LOCATION), { form }), async (p) => {
        const id = (await readPage(p, cold)).fields.find((x) => x.kind === 'combobox')?.id ?? '-';
        const loc = p.locator(`[data-jh-f="${id}"]`);
        await loc.evaluate((e) => e.addEventListener('input', () => console.log('typed')));
        p.on('console', (m) => m.text() === 'typed' && ac.abort());
        await rsPick(loc, id, 'Austin', { timeout: 1000, signal: ac.signal }, false).catch(async (e) => {
          after = { input: await loc.inputValue(), expanded: await loc.getAttribute('aria-expanded') };
          throw e;
        });
      }),
    ).rejects.toThrow(/abort/i);
    expect(after).toEqual({ input: '', expanded: 'false' });
  }, T);
});

describe('rsList()', () => {
  const listOn = (b: RsBox) =>
    new Promise<{ opts: string[] | null; shows: string[]; input: string; expanded: string | null; picks: string }>((ok, ko) => {
      on(ghPage(GH_FIRST_NAME + rsBox(b), { form }), async (p) => {
        const id = (await readPage(p, cold)).fields.find((x) => x.kind === 'combobox')?.id ?? '-';
        const loc = p.locator(`[data-jh-f="${id}"]`);
        const opts = await rsList(loc, { timeout: 1000, signal: new AbortController().signal });
        ok({ opts, shows: await shows(p, b.id), input: await loc.inputValue(), expanded: await loc.getAttribute('aria-expanded'), picks: await data(p, b.id, 'picks') });
      }).catch(ko);
    });
  it('lists the options and leaves the box closed, nothing picked, typed or cleared', async () => {
    expect(await listOn(AUTH)).toEqual({ opts: ['Yes', 'No'], shows: [], input: '', expanded: 'false', picks: '0' });
    expect((await listOn({ ...GENDER, escapeClears: true })).shows).toEqual(['Decline To Self Identify']);
  }, T);
  it('a menu whose options arrive in steps 150 ms apart is listed whole', async () => {
    expect((await listOn({ ...AUTH, options: ['Yes', 'No'], incremental: ['Maybe', 'Later'] })).opts).toEqual(['Yes', 'No', 'Maybe', 'Later']);
  }, T);
  it('an async box lists []; a list that never settles is null (not kept)', async () => {
    expect((await listOn(LOCATION)).opts).toEqual([]);
    const churn = await listOn({ ...AUTH, churn: true });
    expect([churn.opts, churn.expanded]).toEqual([null, 'false']);
  }, T);
});

describe('E0/E: signed in to MyGreenhouse, the resume the site attached is kept', () => {
  const CHIP_NAME = '-my $HOME |resume [1] *.pdf';
  const SELF = /\/self(\?|$)/;
  const chipJs = JSON.stringify(ghChip(CHIP_NAME));
  /** Greenhouse's shape: /self is asked only on the first focus of First Name; on a 200 the form fills the name and swaps the Attach buttons and input for the chip (the input is unmounted). */
  const onFocus = (after = `document.querySelector('#first_name').value = 'Site Ada'; document.querySelector('.button-container').replaceWith(...new DOMParser().parseFromString(${chipJs}, 'text/html').body.children);`) =>
    `<script>let asked = false; document.querySelector('#first_name').addEventListener('focus', () => { if (asked) return; asked = true; fetch('/self').then((r) => { if (r.ok) { ${after} } }); });</script>`;
  const FILL = `document.querySelector('#first_name').value = 'Site Ada'; document.querySelector('.button-container').replaceWith(...new DOMParser().parseFromString(${chipJs}, 'text/html').body.children);`;
  /** A profile cached at load: the page asks /self when it loads, and on the first focus of First Name fills from the cache `delay` ms later with no new request (`delay` null: never). */
  const primed = (delay: number | null) =>
    `<script>fetch('/self'); let did = false; document.querySelector('#first_name').addEventListener('focus', () => { fetch('/focused'); if (did || ${delay} === null) return; did = true; setTimeout(() => { ${FILL} }, ${delay}); });</script>`;
  /** Whether the first fill had begun when each /self request arrived (false: asked before the agent's first plan, by the focus the runner made). */
  let live: Gated | undefined;
  let asked: boolean[] = [];
  const self = (r: { status: number; delayMs?: number; hang?: boolean }, seen: number[] = []) => () => {
    seen.push(Date.now());
    asked.push(live?.gate.firstFill ?? false);
    return { ...r, html: '{}', contentType: 'application/json' };
  };
  const routes = (inner: string, route: ReturnType<typeof self>, base = GH_FIRST_NAME + RESUME) => ({ ...ROUTES(base + inner), '/self': route });
  const o = { stop: 'always' as const, selfUrl: SELF, chipHosts: ['127.0.0.1'] };
  /** Ms from `t` until the agent's first fill began (its plan was made). */
  const planAfter = async (g: Gated, t: number) => {
    while (!g.gate.firstFill) await new Promise((r) => setTimeout(r, 20));
    return Date.now() - t;
  };
  const autofilled = (runner: ApplyRunner) => (runner as unknown as { autofilled: boolean }).autofilled;
  const asks = (f: { log: { method: string; url: string }[] }) => f.log.filter((l) => l.url === '/self').length;
  const resume = (h: FakeHost, runner: ApplyRunner) => runner.snapshot().review?.fields.find((x) => /resume/i.test(x.label));
  const uploaded = (p: Page | undefined) => p?.locator('input[type=file]').evaluateAll((es) => es.filter((e) => (e as HTMLInputElement).files?.length).length);

  it(
    'signed in: focusing First Name makes the site fill itself, its resume chip replaces the input, and the agent uploads nothing and reaches review',
    withRunner(routes(onFocus(), self({ status: 200 })), o, async ({ f, g, h, runner }) => {
      [live, asked] = [g, []];
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      expect(asks(f)).toBe(1);
      expect(asked).toEqual([false]);
      expect(autofilled(runner)).toBe(true);
      expect(runner.snapshot().review?.fields.find((x) => x.label === 'First Name')).toMatchObject({ value: 'Site Ada', source: 'typed' });
      expect(await runner.page?.locator('#resume').count()).toBe(0);
      expect(await uploaded(runner.page)).toBe(0);
      expect(h.state?.reason).toBeUndefined();
      expect(texts(h).filter((t) => /can't attach|needs a file/.test(t))).toEqual([]);
    }),
    T,
  );

  it(
    'a /self answered after 1.5 s is waited for: still no upload',
    withRunner(routes(onFocus(), self({ status: 200, delayMs: 1500 })), o, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      expect(await runner.page?.locator('#resume').count()).toBe(0);
      expect(await uploaded(runner.page)).toBe(0);
    }),
    T,
  );

  it(
    'each Greenhouse page logs one greenhouse-autofill line: signedIn, changed, waitedMs (a fill, a 200 that never fills, a 401, no answer)',
    async () => {
      const { Logger } = await import('@nestjs/common');
      const out: Record<string, unknown[]> = {};
      const arms: [string, string, { status: number; hang?: boolean }][] = [
        ['fills', onFocus(), { status: 200 }],
        ['200-never-fills', onFocus(''), { status: 200 }],
        ['401', onFocus(), { status: 401 }],
        ['no-answer', onFocus(), { status: 200, hang: true }],
      ];
      for (const [arm, inner, r] of arms)
        await withRunner(routes(inner, self(r)), o, async ({ f, h, runner }) => {
          const lines: unknown[] = [];
          vi.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => void lines.push(m));
          void runner.run(f.url('/p'));
          await answer(h, runner, {}, inReview(h));
          out[arm] = lines.filter((m) => (m as { event?: string })?.event === 'greenhouse-autofill');
          vi.restoreAllMocks();
        })();
      const shape = (k: string) => out[k].map((m) => ({ ...(m as object), waitedMs: typeof (m as { waitedMs: unknown }).waitedMs }));
      expect(shape('fills')).toEqual([{ event: 'greenhouse-autofill', signedIn: true, changed: true, waitedMs: 'number' }]);
      expect(shape('200-never-fills')).toEqual([{ event: 'greenhouse-autofill', signedIn: true, changed: false, waitedMs: 'number' }]);
      expect(shape('401')).toEqual([{ event: 'greenhouse-autofill', signedIn: false, changed: false, waitedMs: 'number' }]);
      expect(shape('no-answer')).toEqual([{ event: 'greenhouse-autofill', signedIn: 'unknown', changed: false, waitedMs: 'number' }]);
      expect((out['no-answer'][0] as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(5000);
      expect((out['401'][0] as { waitedMs: number }).waitedMs).toBeLessThan(5000);
    },
    120_000,
  );

  it(
    'a 401 (signed out): the agent uploads the resume as before',
    (() => {
      const seen: number[] = [];
      return withRunner(routes(onFocus(), self({ status: 401 }, seen)), o, async ({ f, g, h, runner }) => {
        void runner.run(f.url('/p'));
        await until(() => seen.length > 0, 'asked', 10_000);
        expect(await planAfter(g, seen[0])).toBeLessThan(3000); // a 401 waits for nothing (no fill wait)
        await answer(h, runner, {}, inReview(h));
        expect(asks(f)).toBe(1);
        expect(resume(h, runner)).toMatchObject({ value: 'resume.pdf', source: 'resume-file' });
      expect(await uploaded(runner.page)).toBe(1);
      });
    })(),
    T,
  );

  it(
    'a /self that never answers is waited for 5 s from the focus, then the agent plans as today',
    (() => {
      const seen: number[] = [];
      return withRunner(routes(onFocus(), self({ status: 200, hang: true }, seen)), o, async ({ f, g, h, runner }) => {
      void runner.run(f.url('/p'));
      await until(() => seen.length > 0, 'asked', 10_000);
      const took = await planAfter(g, seen[0]);
      expect(took).toBeGreaterThanOrEqual(5000);
      expect(took).toBeLessThan(9000);
      await answer(h, runner, {}, inReview(h));
      expect(resume(h, runner)).toMatchObject({ value: 'resume.pdf', source: 'resume-file' });
      });
    })(),
    T,
  );

  const primedRun = (delay: number | null, check: (t: { f: Forms; g: Gated; h: FakeHost; runner: ApplyRunner; focus: number[] }) => Promise<void>) => {
    const focus: number[] = [];
    return withRunner({ ...routes(primed(delay), self({ status: 200 })), '/focused': () => (focus.push(Date.now()), { html: 'ok' }) }, o, async (t) => {
      void t.runner.run(t.f.url('/p'));
      await until(() => focus.length > 0, 'focused', 20_000);
      await check({ ...t, focus });
    });
  };
  const siteKept = async ({ h, runner }: { h: FakeHost; runner: ApplyRunner }) => {
    await answer(h, runner, {}, inReview(h));
    expect(runner.snapshot().review?.fields.find((x) => x.label === 'First Name')).toMatchObject({ value: 'Site Ada', source: 'typed' });
    expect(await runner.page?.locator('#resume').count()).toBe(0);
    expect(await uploaded(runner.page)).toBe(0);
  };
  it('a load-time 200, the site filling 600 ms after the focus from its cached profile: its values are kept, nothing uploaded', primedRun(600, siteKept), T);
  it('a load-time 200, the site filling at once: its values are kept, nothing uploaded', primedRun(0, siteKept), T);
  it(
    'a load-time 200 and a site that never fills: the plan is made about 3 s after the focus, and the agent uploads',
    primedRun(null, async ({ g, h, runner, focus }) => {
      const took = await planAfter(g, focus[0]);
      expect(took).toBeGreaterThanOrEqual(3000);
      expect(took).toBeLessThan(5000);
      await answer(h, runner, {}, inReview(h));
      expect(resume(h, runner)).toMatchObject({ value: 'resume.pdf', source: 'resume-file' });
    }),
    T,
  );

  it(
    'not a Greenhouse host: no focus, no /self, no wait',
    withRunner(routes(onFocus(), self({ status: 401 })), { ...o, chipHosts: undefined }, async ({ f, g, h, runner }) => {
      [live, asked] = [g, []];
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      // the agent's own fill focuses First Name and the page asks then, after the first fill began; nothing is asked before the plan
      expect(asked).toEqual([true]);
    }),
    T,
  );

  it(
    'a Greenhouse page with no First Name field: no focus, no wait, and the page is not marked autofilled (a later form in the tab still is)',
    withRunner(routes(onFocus(), self({ status: 200 }), RESUME + rsBox(AUTH)), o, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      expect(asks(f)).toBe(0);
      expect(autofilled(runner)).toBe(false);
    }),
    T,
  );

  it(
    'the autofill step runs once per page: a second round on the page does not run it again',
    withRunner(
      // a last-name box appears once the name is filled (a second round)
      routes(`<script>document.querySelector('#first_name').addEventListener('input', () => { if (!document.querySelector('#last_name')) document.querySelector('.application--questions').insertAdjacentHTML('beforeend', ${JSON.stringify(GH_FIRST_NAME.replace(/first_name/g, 'last_name').replace('First Name', 'Last Name'))}); });</script>`, self({ status: 401 })),
      o,
      async ({ f, g, h, runner }) => {
        [live, asked] = [g, []];
        const autofill = vi.spyOn(runner as unknown as { autofill: () => unknown }, 'autofill');
        void runner.run(f.url('/p'));
        await answer(h, runner, {}, inReview(h));
        expect(texts(h).filter((t) => t.startsWith('Filled'))).toHaveLength(2); // two rounds on the page
        expect(autofill).toHaveBeenCalledTimes(1);
      },
    ),
    T,
  );

  it(
    "a /self answered to the page the run left is not the run page's: after a popup takes over, the new page still waits its own 5 s",
    (() => {
      const seen: number[] = [];
      // the popup form's own /self hangs; the landing page (the first run page) is answered 200 once the popup is the run page
      const route = (q: { url: string }) => (q.url.includes('old') ? { status: 200, html: '{}', contentType: 'application/json' } : (seen.push(Date.now()), { status: 200, hang: true, html: '{}', contentType: 'application/json' }));
      return withRunner({ '/a': { html: '<a href="/p" target="_blank">Apply</a>' }, ...ROUTES(GH_FIRST_NAME + RESUME + onFocus()), '/self': route }, o, async ({ f, g, h, runner }) => {
        void runner.run(f.url('/a'));
        await until(() => g.ctx.pages().some((p) => p.url().endsWith('/a')), 'the landing page', 20_000);
        const first = g.ctx.pages().find((p) => p.url().endsWith('/a')) as Page;
        await until(() => seen.length === 1, 'the popup form asked', 30_000);
        expect(runner.page).not.toBe(first);
        await first.evaluate(() => fetch('/self?old')); // 200, to the page the run left
        expect(await planAfter(g, seen[0])).toBeGreaterThanOrEqual(5000);
        await answer(h, runner, {}, inReview(h));
      });
    })(),
    T,
  );

  it(
    'a page that never stops changing is planned on 5 s after the answer, not waited on',
    (() => {
      const seen: number[] = [];
      return withRunner(
        routes(onFocus(`setInterval(() => { document.querySelector('#first_name').value = 'Ada' + Math.random(); }, 100);`), self({ status: 200 }, seen)),
        o,
        async ({ f, g, h, runner }) => {
          void runner.run(f.url('/p'));
          await until(() => seen.length > 0, 'asked', 10_000);
          const took = await planAfter(g, seen[0]);
          expect(took).toBeGreaterThanOrEqual(5000);
          expect(took).toBeLessThan(25_000);
          await answer(h, runner, {}, inReview(h));
        },
      );
    })(),
    T,
  );

  it(
    'E: a chip beside an empty input (the design shape) on a Greenhouse host is kept, not uploaded over',
    withRunner(ROUTES(GH_FIRST_NAME + RESUME.replace('<div class="file-upload__wrapper">', `<div class="file-upload__wrapper">${ghChip(CHIP_NAME)}`)), o, async ({ f, h, runner }) => {
      void runner.run(f.url('/p'));
      await answer(h, runner, {}, inReview(h));
      expect(resume(h, runner)).toMatchObject({ label: 'Resume/CV', value: CHIP_NAME, source: 'typed' });
      expect(await uploaded(runner.page)).toBe(0);
    }),
    T,
  );
});

const FALLBACK = 'drop-down options not readable from the page; opening it';
describe('the runner on real react-select boxes (backlog 263)', () => {
  const AUTH_REAL: RealBox = { id: 'question_1', label: AUTH_Q, options: ['Yes', 'No'] };
  const real = (boxes: RealBox[]) => ({ '/p': async () => page(GH_FIRST_NAME + RS_ROOT + RESUME + rsReal(await rsRealScript(), boxes)), '/done': { html: OK_PAGE } });

  it('I5: a box whose props give its options is never listed by opening; only its own pick opens it', withRunner(real([AUTH_REAL]), { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await answer(h, runner, {}, inReview(h));
    expect(reviewOf(runner, AUTH_Q)).toMatchObject({ value: 'Yes', source: 'profile' });
    expect((runner as unknown as { listed: Record<string, string[]> }).listed).toEqual({});
    const log = (await runner.page?.evaluate(() => (window as unknown as { rsLog: string[] }).rsLog)) ?? [];
    expect(log).toContain('pick:question_1:Yes');
    expect(log.slice(0, log.indexOf('pick:question_1:Yes')).filter((x) => x === 'open:question_1')).toHaveLength(1);
    expect(texts(h)).not.toContain(FALLBACK);
  }), T);

  it('a box with no options in its props is opened to list it, and the run log says so', withRunner(ROUTES(GH_FIRST_NAME + rsBox(AUTH) + RESUME), { stop: 'always' }, async ({ f, h, runner }) => {
    void runner.run(f.url('/p'));
    await answer(h, runner, {}, inReview(h));
    expect(h.steps.filter((s) => s.text === FALLBACK).map((s) => [s.kind, s.sub])).toEqual([['now', AUTH_Q]]);
  }), T);
});
