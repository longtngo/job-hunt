// Fill the form on a real react-select box, with the built extension (design I6, I11).
import { describe, expect, it } from 'vitest';
import {
  RS_ROOT,
  rsReal,
  rsRealScript,
  type RealBox,
} from './fixtures/forms/api-fixtures';
import {
  setup,
  start,
  form,
  NAME,
  app,
  when,
  named,
  entry,
  tell,
  page,
} from './fill-run';

const COUNTRY: RealBox = {
  id: 'country',
  label: 'Country',
  options: ['Canada', 'Chile'],
}; // Greenhouse-shaped, not clearable
const rs = () =>
  page.evaluate(() => {
    const g = window as unknown as {
      rsLog: string[];
      rsValues: Record<string, string[]>;
    };
    return { log: g.rsLog, values: g.rsValues };
  });
const open = async () =>
  start(form(NAME + RS_ROOT, rsReal(await rsRealScript(), [COUNTRY])));

describe('Fill the form on a real react-select box (real Chrome)', () => {
  setup();

  it('I6: a box that opens only on trusted input is read from its props, sent in the one ask, and picked; it never opens', async () => {
    app.state.answers = { 'Full name': 'Ada', Country: 'Canada' };
    const run = await open();
    await when(
      run,
      (s) => s.name === 'done' && entry(s, 'Country').state === 'yours',
      30_000,
    );
    expect(app.state.posts).toHaveLength(1);
    expect(
      app.state.posts[0].find((f) => f.label === 'Country')?.options,
    ).toEqual(['Canada', 'Chile']);
    expect(await rs()).toEqual({
      log: ['pick:country:Canada'],
      values: { country: ['Canada'] },
    });
  }, 60_000);

  it('I11: Undo empties the non-clearable box the helper filled; a box the person changed stays theirs', async () => {
    app.state.answers = { Country: 'Canada' };
    let run = await open();
    await when(
      run,
      (s) => s.name === 'done' && entry(s, 'Country').state === 'yours',
      30_000,
    );
    await tell(run, 'undo');
    expect(entry(await named(run, 'undone', 30_000), 'Country').state).toBe(
      'cleared',
    );
    expect((await rs()).values.country).toEqual([]);

    run = await open();
    await when(
      run,
      (s) => s.name === 'done' && entry(s, 'Country').state === 'yours',
      30_000,
    );
    await page.click('#country'); // trusted: the Greenhouse-shaped box opens for the person
    await page.keyboard.type('Chi');
    await page.keyboard.press('Enter');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await tell(run, 'undo');
    await named(run, 'undone', 30_000);
    expect((await rs()).values.country).toEqual(['Chile']);
  }, 90_000);
});
