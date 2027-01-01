// A page that changes its own fields while the runner fills, waits or sends: what is posted is what was planned or approved.
// Split from runner.flows.chrome.spec.ts so that the two run side by side. On real headless Chrome behind the gate.
import { describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import { fakeModels, type Models } from '../ai/models';
import { ApplyRunner as ApplyRunnerClass, type ApplyRunner } from './runner';

const ApplyRunnerProto = ApplyRunnerClass.prototype as unknown as { settle: () => Promise<void> };
import { NE, OK_PAGE } from '../fill/test/forms';
import { withRunner } from './test/host';

const T = 60_000;
const form = (action: string, inner = NE, button = 'Submit', extra = '') => `<form method=post action=${action}${extra}>${inner}<button type=submit>${button}</button></form>`;

describe('runner: the page changes its own fields', () => {
  /** A fake applyMap: `answer(label, options)` for the fields named Country and Region in the prompt; the calls it saw are recorded. */
  const countryModels = (answer: (label: string, opts: string[]) => string | null, calls: string[][], onCall?: () => Promise<void>): Models => {
    const base = fakeModels();
    const model = base.applyMap() as Exclude<LanguageModel, string>;
    type Call = { prompt: { content: unknown }[] };
    const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
    return { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
      const text = JSON.stringify(o.prompt);
      const out = [...text.matchAll(/\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"((?:Country|Region)[^\\"]*)\\"[^}]*?\\"options\\":\[([^\]]*)\]/g)].map((m) => ({ id: m[1], label: m[2], opts: [...m[3].matchAll(/\\"([^\\"]*)\\"/g)].map((x) => x[1]) }));
      calls.push(out.map((x) => `${x.label}:${x.opts.join('|')}`));
      await onCall?.();
      return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: out.map((x) => ({ id: x.id, value: answer(x.label, x.opts), basis: 'guess', essay: false })) }) }] };
    } }) } as unknown as Models;
  };
  const SEL = (id: string, label: string, opts: string[]) => `<label for=${id}>${label}<select id=${id} name=${id} required><option></option>${opts.map((o) => `<option>${o}</option>`).join('')}</select></label>`;

  /** Country swaps Region's list `delay` ms after it changes; `ch` counts Country's change events (posted as ch=N). */
  const DEP = (delay: number) => ({
    '/dep2': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + SEL('b', 'Region', ['Other', 'Ontario']) + '<input type=hidden id=ch name=ch>') +
        `<script>let n=0;a.onchange=()=>{ch.value=++n;setTimeout(()=>{b.innerHTML='<option></option><option>California</option><option>Other</option>'},${delay})}</script>`,
    },
    '/done': { html: OK_PAGE },
  });
  const pickRegion = (calls: string[][]) => countryModels((label, opts) => (label === 'Country' ? 'US' : opts.includes('California') ? 'California' : 'Other'), calls);

  for (const delay of [0, 300]) {
    it(`a parent select that swaps a dependent list (after ${delay} ms): the AI answer for the old list is not sent, the field is answered again, the parent is not filled twice`, async () => {
      const calls: string[][] = [];
      await withRunner(DEP(delay), { models: pickRegion(calls) }, async ({ f, h, runner }) => {
        await runner.run(f.url('/dep2'));
        expect(h.calls.at(-1)).toBe('submitted');
        expect(calls).toEqual([['Country:US|CA', 'Region:Other|Ontario'], ['Region:California|Other']]);
        const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
        expect(body).toContain('a=US');
        expect(body).toContain('b=California');
        expect(body).toContain('ch=1'); // the extra round did not select Country again
      })();
    }, T);
  }

  /** Country has no blank option (US, its first, is the page's default), and each change of it resets Region to its first option after `delay` ms. */
  const DEP_NOBLANK = (delay: number) => ({
    '/dep3': {
      html: form('/done', NE + '<label for=a>Country<select id=a name=a required><option>US</option><option>CA</option></select></label><label for=b>Region<select id=b name=b required><option>Other</option><option>Ontario</option></select></label><input type=hidden id=ch name=ch>') +
        `<script>let n=0;a.onchange=()=>{ch.value=++n;setTimeout(()=>{b.innerHTML='<option>Other</option><option>California</option>'},${delay})}</script>`,
    },
    '/done': { html: OK_PAGE },
  });

  it('a parent whose answer is the page default is not selected again: Region ends on the AI-picked option (no review)', async () => {
    const calls: string[][] = [];
    await withRunner(DEP_NOBLANK(300), { models: pickRegion(calls) }, async ({ f, h, runner }) => {
      await runner.run(f.url('/dep3'));
      expect(h.calls.at(-1)).toBe('submitted');
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('a=US');
      expect(body).toContain('b=California');
      expect(body).toContain('ch=1');
    })();
  }, T);

  it('the same under unsure: the option shown for approval is the option posted', async () => {
    const calls: string[][] = [];
    await withRunner(DEP_NOBLANK(300), { stop: 'unsure', models: pickRegion(calls) }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/dep3'));
      await h.until('review');
      const shown = runner.snapshot().review?.fields.find((x) => x.label === 'Region')?.value;
      runner.approve();
      await done;
      expect(h.calls.at(-1)).toBe('submitted');
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(shown).toBe('California');
      expect(body).toContain(`b=${shown}`);
    })();
  }, T);

  /** Changing Country resets Region to its first option `delay` ms later, the options unchanged. */
  const RESET = (delay: number) => ({
    '/reset': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + SEL('b', 'Region', ['Other', 'Ontario'])) +
        `<script>a.onchange=()=>setTimeout(()=>{b.selectedIndex=0},${delay})</script>`,
    },
    '/done': { html: OK_PAGE },
  });
  const ontario = () => countryModels((label) => (label === 'Country' ? 'US' : 'Ontario'), []);

  it('a select the page reset after it was filled is filled again before the release', async () => {
    await withRunner(RESET(300), { models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/reset'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
    })();
  }, T);

  it('a select reset while the review is shown: what is posted is what was approved', async () => {
    await withRunner(RESET(4000), { stop: 'unsure', models: ontario() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/reset'));
      await h.until('review');
      const shown = runner.snapshot().review?.fields.find((x) => x.label === 'Region')?.value;
      await runner.page?.waitForFunction(() => (document.querySelector('#b') as HTMLSelectElement).selectedIndex === 0);
      for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
        if (runner.snapshot().review) runner.approve();
        await new Promise((r) => setTimeout(r, 50));
      }
      await done;
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(shown).toBe('Ontario');
      expect(body).toContain('b=Ontario');
    })();
  }, T);

  /** Changing Country (no blank option) puts Region's radios back on Other after `delay` ms. */
  const RADIOS_RESET = (delay: number) => ({
    '/rad': {
      html: form('/done', NE + '<label for=a>Country<select id=a name=a required><option>US</option><option>CA</option></select></label><fieldset><legend>Region</legend><label><input type=radio name=b value=Other required checked>Other</label><label><input type=radio name=b value=Ontario>Ontario</label></fieldset>') +
        `<script>a.onchange=()=>setTimeout(()=>{document.querySelector('[name=b][value=Other]').checked=true},${delay})</script>`,
    },
    '/done': { html: OK_PAGE },
  });

  it('a radio group the page reset after it was filled is filled again: Ontario is posted', async () => {
    await withRunner(RADIOS_RESET(300), { models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/rad'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
    })();
  }, T);

  it('the same under unsure: the radio shown for approval is the radio posted', async () => {
    await withRunner(RADIOS_RESET(300), { stop: 'unsure', models: ontario() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/rad'));
      await h.until('review');
      const shown = runner.snapshot().review?.fields.find((x) => x.label === 'Region')?.value;
      runner.approve();
      await done;
      expect(shown).toBe('Ontario');
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain(`b=${shown}`);
    })();
  }, T);

  it('a page that resets a select between the last check and the click is not sent as it is: the field is filled again and the approved option is posted', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('#b') as HTMLSelectElement).selectedIndex = 0; });
    };
    await withRunner({
      '/late': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b required><option>Other</option><option>Ontario</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/late'));
      expect(h.calls.at(-1)).toBe('submitted');
      const posted = f.log.filter((l) => l.method === 'POST');
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toContain('b=Ontario');
    })();
  }, T);

  /** A Region field (blank first option, Other/Ontario/Quebec; or radios with no default) the AI answers Ontario; the page moves it to Quebec: in beforeRelease, or 300 ms after Country changes. */
  const QUEBEC = (kind: 'select' | 'radio', handler: boolean) => ({
    '/qc': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + (kind === 'select'
        ? '<label for=b>Region<select id=b name=b required><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>'
        : '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=radio name=b value=${o} required>${o}</label>`).join('') + '</fieldset>')) +
        (handler ? `<script>a.onchange=()=>setTimeout(()=>{${kind === 'select' ? "b.value='Quebec'" : "document.querySelector('[name=b][value=Quebec]').checked=true"}},300)</script>` : ''),
    },
    '/done': { html: OK_PAGE },
  });
  for (const kind of ['select', 'radio'] as const)
    for (const when of ['beforeRelease', 'handler'] as const)
      for (const stop of ['never', 'unsure'] as const) {
        it(`a ${kind} the page moves to another non-default option (${when}) is answered again, not read as typed: ${stop}`, async () => {
          let r: ApplyRunner | undefined;
          let flips = 0;
          const beforeRelease = async () => {
            if (when === 'beforeRelease' && flips++ === 0) await r?.page?.evaluate((k) => { if (k === 'select') (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; else (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; }, kind);
          };
          await withRunner(QUEBEC(kind, when === 'handler'), { stop, models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
            r = runner;
            const done = runner.run(f.url('/qc'));
            const seen: { value: string; source: string }[] = [];
            for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
              const rv = runner.snapshot().review;
              if (rv) {
                const x = rv.fields.find((y) => y.label === 'Region');
                if (x) seen.push({ value: x.value, source: x.source });
                runner.approve();
              }
              await new Promise((res) => setTimeout(res, 50));
            }
            await done;
            expect(h.calls.at(-1)).toBe('submitted');
            expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
            if (stop === 'unsure') {
              expect(seen.length).toBeGreaterThan(0);
              for (const x of seen) expect(x).toEqual({ value: 'Ontario', source: 'guess' });
            }
          })();
        }, T);
      }

  it('two resets before the click do not use up the release cap: the third pass posts', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ < 2) await r?.page?.evaluate(() => { (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; });
    };
    await withRunner(QUEBEC('select', false), { stop: 'never', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/qc'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.filter((l) => l.method === 'POST')).toHaveLength(1);
      expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(3); // two passes stopped before the click, one sent
      expect(h.states.some((x) => x.turn === 'no-move')).toBe(false);
      // each stopped pass puts the run back to running before the next one commits (the state is not left as submitting)
      const cs = h.calls.map((c, i) => (c === 'commitSubmitting' ? i : -1)).filter((i) => i >= 0);
      for (const [i, at] of cs.slice(0, 2).entries()) expect(h.calls.slice(at, cs[i + 1])).toContain('state running');
    })();
  }, T);

  /** Region as checkboxes (Other, Ontario, Quebec; `def` ticked from the start). The page ticks Quebec itself: 300 ms after Country changes, or in beforeRelease. */
  const BOXES = (handler: boolean, def = '') => ({
    '/box': {
      html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}${o === def ? ' checked' : ''}>${o}</label>`).join('') + '</fieldset>') +
        (handler ? "<script>a.onchange=()=>setTimeout(()=>{document.querySelector('[name=b][value=Quebec]').checked=true},300)</script>" : ''),
    },
    '/done': { html: OK_PAGE },
  });
  for (const when of ['handler', 'beforeRelease'] as const)
    for (const stop of ['never', 'unsure'] as const) {
      it(`a checkbox the page ticks by itself (${when}) is never posted without approval: ${stop}`, async () => {
        let r: ApplyRunner | undefined;
        let flips = 0;
        const beforeRelease = async () => {
          if (when === 'beforeRelease' && flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; });
        };
        await withRunner(BOXES(when === 'handler'), { stop, models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
          r = runner;
          const done = runner.run(f.url('/box'));
          for (const t = Date.now(); !h.calls.includes('submitted') && h.state?.turn !== 'stuck' && Date.now() - t < 60_000; ) {
            if (runner.snapshot().review) runner.approve();
            await new Promise((res) => setTimeout(res, 50));
          }
          await done;
          // The page's own tick is never absorbed: the run stops for the user and nothing is posted.
          expect(h.state).toMatchObject({ s: 'waiting', turn: 'stuck' });
          expect(h.steps.map((x) => x.text)).toContain('The form keeps changing');
          expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
        })();
      }, T);
    }

  it('a box ticked by default before the fill is not drift: posted with the AI\'s box, in one pass', async () => {
    await withRunner(BOXES(false, 'Other'), { stop: 'never', models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/box'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(1);
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('b=Other');
      expect(body).toContain('b=Ontario');
    })();
  }, T);

  it('a box the page ticks while the agent\'s own box is not ready is not absorbed on the retry', async () => {
    await withRunner({
      '/p2': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}>${o}</label>`).join('') + "</fieldset><script>a.onchange=()=>{const on=document.querySelector('[name=b][value=Ontario]');on.disabled=true;document.querySelector('[name=b][value=Quebec]').checked=true;setTimeout(()=>{on.disabled=false},1500)}</script>") },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: ontario() }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/p2'));
      for (const t = Date.now(); !h.calls.includes('submitted') && h.state?.s !== 'waiting' && Date.now() - t < 60_000; ) await new Promise((res) => setTimeout(res, 50));
      await done;
      expect(h.calls).not.toContain('submitted');
      expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
    })();
  }, T);

  it('a checkbox group the page relabels and ticks another box in is not absorbed: the copied set keeps it drift', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { document.querySelector('legend')!.textContent = 'Region or state'; (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; });
    };
    await withRunner(BOXES(false), { stop: 'never', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/box'));
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').not.toContain('b=Quebec');
    })();
  }, T);

  for (const stop of ['never', 'unsure'] as const)
    it(`an optional select the page relabels and moves is asked, never skipped, when the AI does not answer the new label: ${stop}`, async () => {
      let r: ApplyRunner | undefined;
      let flips = 0;
      const beforeRelease = async () => {
        if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; });
      };
      const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
      await withRunner({
        '/qc': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
        '/done': { html: OK_PAGE },
      }, { stop, models, beforeRelease }, async ({ f, h, runner }) => {
        r = runner;
        const done = runner.run(f.url('/qc'));
        for (const t = Date.now(); !h.calls.includes('submitted') && !runner.snapshot().questions.length && Date.now() - t < 60_000; ) {
          if (runner.snapshot().review) runner.approve();
          await new Promise((res) => setTimeout(res, 50));
        }
        const q = runner.snapshot().questions[0];
        // The relabelled field is never sent unasked: it is asked (with the page's value), or what was approved is what is posted.
        if (q) {
          expect(q.label).toContain('Region');
          expect(q.context).toBe('The page shows: Quebec');
          expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
          runner.answer({ fieldId: q.fieldId, value: 'Ontario' }, () => undefined);
        }
        for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
          if (runner.snapshot().review) runner.approve();
          await new Promise((res) => setTimeout(res, 50));
        }
        await done;
        expect(q).toBeDefined();
        expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
      })();
    }, T);

  it('an optional select the page relabels and resets to blank is skipped, not asked: nothing to send', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).value = ''; });
    };
    const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
    await withRunner({
      '/qc': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models, beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/qc'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(runner.snapshot().questions).toEqual([]);
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=');
    })();
  }, T);

  it('a box the page ticks during the AI call, in a group the AI leaves unanswered, is never posted unshown (always)', async () => {
    let r: ApplyRunner | undefined;
    let ticked = false;
    const models = countryModels((label) => (label === 'Country' ? 'US' : null), [], async () => {
      if (!ticked) { ticked = true; await r?.page?.evaluate(() => { (document.querySelector('[name=b][value=Quebec]') as HTMLInputElement).checked = true; }); }
    });
    await withRunner(BOXES(false), { stop: 'always', models }, async ({ f, h, runner }) => {
      r = runner;
      const done = runner.run(f.url('/box'));
      const shown: string[] = [];
      for (const t = Date.now(); !h.calls.includes('submitted') && h.state?.turn !== 'stuck' && Date.now() - t < 60_000; ) {
        const rv = runner.snapshot().review;
        if (rv) { shown.push(...rv.fields.filter((x) => x.label === 'Region').map((x) => x.value)); runner.approve(); }
        await new Promise((res) => setTimeout(res, 50));
      }
      await done;
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      // Quebec is posted only if a review showed it; here it is never posted and the run stops for the user.
      if (body.includes('b=Quebec')) expect(shown.join()).toContain('Quebec');
      expect(h.state).toMatchObject({ s: 'waiting', turn: 'stuck' });
      expect(body).toBe('');
    })();
  }, T);

  it('an optional select the page relabels and resets to its default option is asked, not skipped: the default is never posted unshown', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).selectedIndex = 0; });
    };
    const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
    await withRunner({
      '/dflt': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models, beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      const done = runner.run(f.url('/dflt'));
      for (const t = Date.now(); !h.calls.includes('submitted') && !runner.snapshot().questions.length && Date.now() - t < 60_000; ) await new Promise((res) => setTimeout(res, 50));
      const q = runner.snapshot().questions[0];
      expect(q?.context).toBe('The page shows: Other');
      expect(f.log.filter((l) => l.method === 'POST')).toEqual([]);
      runner.answer({ fieldId: q.fieldId, value: 'Ontario' }, () => undefined);
      await done;
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
    })();
  }, T);

  it('an optional select the page relabels and resets to its placeholder text is skipped, not asked: nothing to send', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).selectedIndex = 0; });
    };
    const models = countryModels((label) => (label === 'Country' ? 'US' : label === 'Region' ? 'Ontario' : null), []);
    await withRunner({
      '/qc': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b><option value="">Choose one</option><option>Other</option><option>Ontario</option><option>Quebec</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models, beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/qc'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(runner.snapshot().questions).toEqual([]);
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=');
    })();
  }, T);

  it('the settle after a fill is spent on an AI-planned select or box, not on an AI text fill', async () => {
    const count = async (inner: string, answer: (label: string) => string | null) => {
      const spy = vi.spyOn(ApplyRunnerProto, 'settle');
      const base = fakeModels();
      const model = base.applyMap() as Exclude<LanguageModel, string>;
      type Call = { prompt: { content: unknown }[] };
      const gen = model.doGenerate as unknown as (o: Call) => Promise<object>;
      const models = { ...base, applyMap: () => ({ ...model, doGenerate: async (o: Call) => {
        const out = [...JSON.stringify(o.prompt).matchAll(/\\"id\\":\\"([^\\"]+)\\",\\"label\\":\\"(Nickname|Region)\\"/g)].map((m) => ({ id: m[1], label: m[2] }));
        return { ...(await gen(o)), content: [{ type: 'text', text: JSON.stringify({ fields: out.map((x) => ({ id: x.id, value: answer(x.label), basis: 'guess', essay: false })) }) }] };
      } }) } as unknown as Models;
      let n = 0;
      await withRunner({ '/s': { html: form('/done', NE + inner) }, '/done': { html: OK_PAGE } }, { stop: 'never', models }, async ({ f, h, runner }) => {
        await runner.run(f.url('/s'));
        expect(h.calls.at(-1)).toBe('submitted');
        n = spy.mock.calls.length;
      })();
      spy.mockRestore();
      return n;
    };
    const nick = '<label for=n>Nickname</label><input id=n name=n>';
    const region = '<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>Ontario</option></select></label>';
    const textUnanswered = await count(nick, () => null);
    const textAnswered = await count(nick, () => 'Ada');
    const selectAnswered = await count(region, () => 'Ontario');
    const selectUnanswered = await count(region, () => null);
    expect(textAnswered).toBe(textUnanswered);
    expect(selectAnswered).toBe(selectUnanswered + 1);
  }, T);

  it('a page that unticks a default box when another is ticked (an exclusive "None") is not drift', async () => {
    await withRunner({
      '/excl': {
        html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<fieldset><legend>Region</legend>' + ['Other', 'Ontario', 'Quebec'].map((o) => `<label><input type=checkbox name=b value=${o}${o === 'Other' ? ' checked' : ''}>${o}</label>`).join('') + "</fieldset><script>document.querySelectorAll('[name=b]').forEach((e)=>e.onchange=()=>{if(e.value!=='Other')document.querySelector('[name=b][value=Other]').checked=false})</script>"),
      },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: ontario() }, async ({ f, h, runner }) => {
      await runner.run(f.url('/excl'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(h.calls.filter((c) => c === 'commitSubmitting')).toHaveLength(1);
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('b=Ontario');
      expect(body).not.toContain('b=Other');
    })();
  }, T);

  it('a field the page relabels and moves to another option between the last check and the click is answered again, never read as typed', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('label[for=b]')!.firstChild as Text).textContent = 'Region or state'; (document.querySelector('#b') as HTMLSelectElement).value = 'Quebec'; });
    };
    await withRunner(QUEBEC('select', false), { stop: 'unsure', models: ontario(), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      const done = runner.run(f.url('/qc'));
      const seen: { value: string; source: string }[] = [];
      for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
        const x = runner.snapshot().review?.fields.find((y) => y.label.startsWith('Region'));
        if (x) { seen.push({ value: x.value, source: x.source }); runner.approve(); }
        await new Promise((res) => setTimeout(res, 50));
      }
      await done;
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=Ontario');
      for (const x of seen) expect(x.source).not.toBe('typed');
    })();
  }, T);

  it('a field that appears between the last check and the click is planned before the send', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('#nick') as HTMLElement).hidden = false; });
    };
    await withRunner({
      '/appear': { html: form('/done', NE + '<label for=nick id=nl hidden>Nickname</label><input id=nick name=nick hidden>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/appear'));
      expect(h.steps.map((x) => x.text)).toContain('The page changed just before the send');
      expect(h.calls.at(-1)).toBe('submitted');
    })();
  }, T);

  it('a list swapped between the last check and the click: the answer made for the old list is not sent', async () => {
    let r: ApplyRunner | undefined;
    let flips = 0;
    const beforeRelease = async () => {
      if (flips++ === 0) await r?.page?.evaluate(() => { (document.querySelector('#b') as HTMLSelectElement).innerHTML = '<option>Other</option><option>California</option>'; });
    };
    const calls: string[][] = [];
    await withRunner({
      '/late2': { html: form('/done', NE + SEL('a', 'Country', ['US', 'CA']) + '<label for=b>Region<select id=b name=b required><option>Other</option><option>Ontario</option></select></label>') },
      '/done': { html: OK_PAGE },
    }, { stop: 'never', models: pickRegion(calls), beforeRelease }, async ({ f, h, runner }) => {
      r = runner;
      await runner.run(f.url('/late2'));
      expect(h.calls.at(-1)).toBe('submitted');
      expect(f.log.filter((l) => l.method === 'POST')).toHaveLength(1);
      expect(f.log.find((l) => l.method === 'POST')?.body ?? '').toContain('b=California');
    })();
  }, T);

  it('a list swapped while the review is shown: approving makes the AI pick again, and the new option is posted', async () => {
    const calls: string[][] = [];
    await withRunner(DEP(4000), { stop: 'unsure', models: pickRegion(calls) }, async ({ f, h, runner }) => {
      const done = runner.run(f.url('/dep2'));
      await h.until('review');
      await runner.page?.waitForFunction(() => [...document.querySelectorAll('#b option')].some((o) => o.textContent === 'California'));
      for (const t = Date.now(); !h.calls.includes('submitted') && Date.now() - t < 40_000; ) {
        if (runner.snapshot().review) runner.approve();
        await new Promise((r) => setTimeout(r, 50));
      }
      await done;
      expect(h.calls.at(-1)).toBe('submitted');
      expect(calls.length).toBe(2);
      const body = f.log.find((l) => l.method === 'POST')?.body ?? '';
      expect(body).toContain('b=California');
      expect(body).toContain('ch=1');
    })();
  }, T);

  it('a list that changes on every read stops the run at the round cap, never loops', async () => {
    const calls: string[][] = [];
    const models = countryModels(() => 'Other', calls);
    await withRunner({
      '/churn': {
        html: form('/done', NE + `<label for=b>Region<select id=b name=b><option></option><option>Other</option><option>x0</option></select></label>`) +
          "<script>let n=0;setInterval(()=>{b.innerHTML='<option></option><option>Other</option><option>x'+(++n)+'</option>'},50)</script>",
      },
      '/done': { html: OK_PAGE },
    }, { models }, async ({ f, h, runner }) => {
      await runner.run(f.url('/churn'));
      expect(calls.length).toBe(6);
      expect(h.state).toMatchObject({ s: 'waiting', turn: 'stuck' });
      expect(h.calls).not.toContain('submitted');
    })();
  }, T);
});
