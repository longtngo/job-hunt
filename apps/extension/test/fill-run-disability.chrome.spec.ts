// Fill the form into the standard disability question (backlog 290): a radio group whose choices are real inputs at
// opacity 0 and readonly, under a label that names nothing. The markup is the site's own, copied from b290/page.html.
import { describe, expect, it } from 'vitest';
import { app, entry, form, NAME, page, setup, start, when } from './fill-run';

const CSS = `<style>
.sel{position:relative}.sel input{opacity:0;position:absolute;width:0;height:0;margin:0}
.required-3upJY span::after{content:" *";color:red}
.rb{display:inline-block;width:16px;height:16px;border:1px solid #555;border-radius:50%}
</style>`;

const ID = 'Application_questions_Self_Identification_of_Disability_Status_ID';
/** One choice as the page draws it: the input hidden and readonly, its label aria-hidden with the drawn box inside. */
const choice = (value: string, text: string) =>
  `<div class="sel"><input aria-disabled="false" aria-label="${text}, Please check one of the boxes below:" id="${ID}-${value}" name="${ID}" type="radio" readonly="" aria-required="true" value="${value}">` +
  `<label for="${ID}-${value}" aria-hidden="true"><span id="${ID}-${value}-custom-radio" class="rb"></span><span id="${ID}-${value}-label">${text}</span></label></div>`;

const YES = 'Yes, I have a disability, or have had one in the past';
const NO = 'No, I do not have a disability and have not had one in the past';
const DECLINE = 'I do not want to answer';
const QUESTION =
  `<div class="field"><div><label id="${ID}_label" for="${ID}" class="label-385LH required-3upJY"><span>Please check one of the boxes below:</span></label></div>` +
  `<div role="radiogroup" id="${ID}" aria-invalid="false" aria-labelledby="${ID}_legend">` +
  choice('YES_REV_2026', YES) +
  choice('NO_REV_2026', NO) +
  choice('DECLINE_REV_2026', DECLINE) +
  `</div></div>`;

const LABEL = 'Please check one of the boxes below:';

describe('Fill the form into the standard disability question (real Chrome)', () => {
  setup();

  it('the "No, ..." choice is clicked, exactly one radio is checked, and the entry reads as filled', async () => {
    app.state.answers = { 'Full name': 'Ada', [LABEL]: NO };
    const run = await start(form(NAME + CSS + QUESTION));
    const done = await when(run, (s) => s.name === 'done', 30_000);

    // The question reaches the app as a required radio with the page's own three choices.
    expect(app.state.posts[0].find((f) => f.label === LABEL)).toMatchObject({ kind: 'radio', required: true, options: [YES, NO, DECLINE] });
    expect([entry(done, LABEL).state, entry(done, LABEL).why]).toEqual(['yours', undefined]);
    // One radio is checked, and it is the one the answer named.
    expect(await page.evaluate((name: string) => [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].filter((e) => e.checked).map((e) => e.value), ID)).toEqual(['NO_REV_2026']);
    // The click took on an input the page made readonly, and the page's own markup is as it was.
    expect(await page.evaluate((id: string) => { const e = document.querySelector<HTMLInputElement>(`#${id}`)!; return { readOnly: e.readOnly, ariaRequired: e.getAttribute('aria-required'), checked: e.checked }; }, `${ID}-NO_REV_2026`))
      .toEqual({ readOnly: true, ariaRequired: 'true', checked: true });
  }, 60_000);
});