// Fill the form where a dropdown's list lies over the fields after it (design I4, I14).
import { describe, expect, it } from 'vitest';
import { typeahead } from './fixtures/forms/api-fixtures';
import { app, CV, EMAIL, entry, NAME, page, PHONE, setup, start, SUBMITS, values, when } from './fill-run';

const html = SUBMITS + typeahead({ options: ['Australia', 'United States'], label: 'Citizenship', floats: true })
  .replace('<form onsubmit="return false">', `<form id="f">${NAME}`)
  .replace('</form>', `${EMAIL}${PHONE}${CV}<button>Submit application</button></form>`);
const REST = { Email: 'ada@example.com', Phone: '4155552671' };

describe('Fill the form past a list that has no such option (real Chrome)', () => {
  setup();

  it.each([
    ['their answers come while the list is open', true],
    ['their answers come after the box was given up', false],
  ])('the box is left for the person, empty and closed, and the fields under its list are filled: %s', async (_case, atOnce) => {
    app.state.answers = { 'Full name': 'Ada', Citizenship: 'Canada', Email: 'wait', Phone: 'wait', ...(atOnce && REST) };
    const run = await start(html);
    await when(run, (s) => entry(s, 'Citizenship').state === 'left', 30_000);
    Object.assign(app.state.answers, REST);
    const s = await when(run, (s) => s.name === 'done', 30_000);
    expect(['Citizenship', 'Full name', 'Email', 'Phone'].map((l) => [entry(s, l).state, entry(s, l).why])).toEqual([['left', 'refused'], ['yours', undefined], ['yours', undefined], ['yours', undefined]]);
    expect(await values()).toEqual({ '': '', name: 'Ada', email: REST.Email, phone: REST.Phone });
    expect(await page.locator('[role=listbox]').count()).toBe(0);
  }, 60_000);
});
