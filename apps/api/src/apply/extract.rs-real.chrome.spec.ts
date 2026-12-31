// readPage on real react-select boxes (test/rs-real-page.ts): the helper it puts in the page reads each box's options
// from React's props, opening nothing.
import { type Field, scan, scanArgs } from '@jh/shared/form-scan';
import { describe, expect, it } from 'vitest';
import { readPage } from './extract';
import { cold, form, NE, on } from './test/forms';
import { RS_ROOT, rsReal, rsRealScript } from './test/rs-real';
import type { RealBox } from './test/rs-real-page';

const BOXES: RealBox[] = [
  { id: 'country', label: 'Country', options: ['Canada', 'Chile'] },
  {
    id: 'fruit',
    label: 'Fruit',
    options: [{ group: 'G1', options: ['Apple', 'Banana'] }, 'Carrot'],
  },
  {
    id: 'door',
    label: 'Door',
    options: ['Open', 'Closed'],
    disabled: ['Closed'],
  },
  { id: 'dup', label: 'Dup', options: ['Same', 'Same ', 'Other'] },
  { id: 'perks', label: 'Perks', options: ['Gym', 'Meals'], multi: true },
];
const html = async () =>
  form(NE + RS_ROOT) + rsReal(await rsRealScript(), BOXES);
const boxes = (fields: Field[]) =>
  Object.fromEntries(
    fields
      .filter((f) => f.kind === 'combobox')
      .map((f) => [f.label, f.options]),
  );

describe('readPage: real react-select boxes (backlog 263)', () => {
  it('the control: the Greenhouse-shaped box ignores a script ArrowDown and opens on a real one', async () =>
    on(await html(), async (page) => {
      await page.evaluate(() =>
        document
          .getElementById('country')
          ?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
          ),
      );
      expect(await page.getAttribute('#country', 'aria-expanded')).toBe(
        'false',
      );
      await page.focus('#country');
      await page.keyboard.press('ArrowDown');
      expect(await page.getAttribute('#country', 'aria-expanded')).toBe('true');
    }));
  it('I4: the reader with no helper in the page reads each box with no options', async () =>
    on(await html(), async (page) => {
      expect(
        Object.values(
          boxes((await page.evaluate(scan, scanArgs(cold))).fields),
        ),
      ).toEqual([[], [], [], [], []]);
    }));
  it('I2: readPage puts the helper in, and the self-contained reader gets every box’s options', async () =>
    on(await html(), async (page) => {
      expect(boxes((await readPage(page, cold)).fields)).toEqual({
        Country: ['Canada', 'Chile'],
        Fruit: ['Apple', 'Banana', 'Carrot'],
        Door: ['Open'],
        Dup: ['Same', 'Same', 'Other'],
        Perks: ['Gym', 'Meals'],
      });
      expect(
        await page.evaluate(
          () => (window as unknown as { rsLog: string[] }).rsLog,
        ),
      ).toEqual([]);
    }));
});
