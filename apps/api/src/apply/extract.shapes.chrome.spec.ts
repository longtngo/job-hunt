// readPage on question shapes the plain-text label rules miss, on real headless Chrome (one page, one read).
import { describe, expect, it } from 'vitest';
import { isSecret, type PageRead, readPage } from './extract';
import { cold, on } from './test/forms';
import type { Page } from 'playwright';
import { SHAPES } from './test/reader-shapes';
import { ASHBY_LIVE } from './test/ashby-live';
import { isVoluntary } from './resolve';

/** The (label, required) of the field stamped on the row's first field. */
const rowOf = (page: Page, r: PageRead, row: string) =>
  page
    .locator(`[data-row=${row}] [data-jh-f]`)
    .first()
    .getAttribute('data-jh-f')
    .then((id): [string, boolean] => {
      const f = r.fields.find((x) => x.id === id);
      return [f?.label ?? '', f?.required ?? false];
    });

/** The text of an Ashby container's question title label. */
const titleOf = (html: string) =>
  /ashby-application-form-question-title"[^>]*>([^<]*)</.exec(html)?.[1] ?? '';

describe('readPage: question shapes', () => {
  it(
    'reads each row',
    () =>
      on(SHAPES, async (page) => {
        const r = await readPage(page, cold);
        for (const [row, want] of [
          ['o3b', ['City', true]],
          ['o3c', ['Shift', true]],
          ['o3o', ['Nickname', false]],
          ['o3n', ['Pronouns', false]],
          ['o1', ['As you would like to be called', false]],
          ['o2', ['Nickname', false]],
          ['o3', ['Country', true]],
          ['o4', ['Notes', false]],
          ['o5', ['Aria question', false]],
          ['o5l', ['Legend q', false]],
          ['x1v', ['Are you a protected veteran?', false]],
          ['x1a', ['Do you need a visa?', false]],
          ['x1c', ['Which languages do you speak?', false]],
          ['y1v', ['Are you a protected veteran?', false]],
          ['y1d', ['Do you have a disability?', false]],
          ['y3', ['P3', false]],
          ['y3a', ['P3a', false]],
          ['y3c', ['I agree', false]],
          ['x3d', ['Hidden star', false]],
          ['x3v', ['Invisible star', false]],
          ['ar1', ['Ph', false]],
          ['c10', ['I agree', false]],
          ['c11', ['I agree', false]],
          ['o8', ['Code', false]],
          ['o9', ['Second', false]],
          ['c6a', ['Privacy notice: I agree', false]],
          ['c6ba', ['Do you consent? I do', false]],
          ['c10a', ['Privacy notice: I agree', true]],
          ['p2', ['Phone', false]],
          ['p3', ['', false]],
          ['p4', ['Nickname', false]],
          ['p5', ['Size', false]],
          ['p6', ['I accept', false]],
          ['p7', ['Shift', false]],
          ['p8', ['Ph', false]],
          ['sd', ['Name d', false]],
          ['sv', ['Name v', false]],
          ['so', ['Name o', false]],
          ['sc', ['Name c', false]],
          ['sf', ['Name f', false]],
          ['sx', ['Name x', false]],
          ['sp', ['Name p', false]],
          ['sk', ['Name k', false]],
          ['sa', ['Name a', true]],
          ['p9', ['City', false]],
          ['sg', ['Size', false]],
          ['a1', ['Ph', false]],
          ['tb', ['Pick', false]],
          ['q1', ['Visible', false]],
          ['q2', ['Nickname', false]],
          ['c6', ['I agree', false]],
          ['c6b', ['I do', false]],
          ['c7', ['Interests', false]],
          ['c7a', ['Interests', false]],
          ['t1', ['About you', false]],
          ['t1b', ['P3', false]],
          ['t1c', ['About you', false]],
          ['t2', ['Own', false]],
          ['k1', ['Name', false]],
          ['k2', ['Name', false]],
          ['k3', ['Name', true]],
          ['c8', ['I accept', false]],
          ['c9', ['Send me updates', false]],
          ['o10', ['Hidden-gap question', false]],
          ['g1', ['Pick one', false]],
          ['g2', ['Pick a size', false]],
          ['g3', ['Gender?', false]],
          ['ta3', ['Pick', false]],
          ['ta1', ['Select your country of employment', true]],
          ['ta2', [titleOf(ASHBY_LIVE.typeaheadOptional), false]],
          [
            'rd1',
            ['What is your current notice period (if applicable)?', true],
          ],
          ['rd2', [titleOf(ASHBY_LIVE.consentRadio).slice(0, 300), true]],
        ] as const)
          expect.soft(await rowOf(page, r, row), row).toEqual(want);
        // A voluntary question whose title (or, outside Ashby, own text) lacks the word is still voluntary, as the resolver reads it.
        for (const row of [
          'z1v1',
          'z1v3',
          'z1v13',
          'z1vl',
          'z1vm',
          'z1vn',
          'z1vo',
          'p1',
          'z1vr',
        ]) {
          const id = await page
            .locator(`[data-row=${row}] [data-jh-f]`)
            .first()
            .getAttribute('data-jh-f');
          const f = r.fields.find((x) => x.id === id);
          expect
            .soft([row, f && isVoluntary(`${f.label}\n${f.attrs}`)], row)
            .toEqual([row, true]);
        }
        // An autocomplete box is a typeahead (no options); a role=combobox input without aria-autocomplete, of another type, or outside Ashby's [data-field-path] question keeps its kind.
        for (const [row, kind] of [
          ['ta1', 'combobox'],
          ['ta2', 'combobox'],
          ['ta3', 'text'],
          ['tb', 'text'],
          ['ta4', 'email'],
          ['ta5', 'text'],
          ['ta6', 'text'],
          ['ta7', 'combobox'],
        ] as const) {
          const id = await page.locator(`[data-row=${row}] [data-jh-f]`).first().getAttribute('data-jh-f');
          const f = r.fields.find((x) => x.id === id);
          expect.soft([row, f?.kind, f?.options], row).toEqual([row, kind, []]);
        }
        // The passport typeahead's title makes it secret: optional it is skipped, required it is asked.
        const ta2Id = await page
          .locator('[data-row=ta2] [data-jh-f]')
          .first()
          .getAttribute('data-jh-f');
        const ta2 = r.fields.find((x) => x.id === ta2Id);
        expect.soft(ta2 && isSecret(ta2), 'ta2 secret').toBe(true);
        // Fields read by name: the stop set's controls, Ashby's signature checks.
        for (const [name, want] of [
          ['z2sx', 'Ph'],
          ['z2tx', 'Ph'],
          ['z2cx', 'Ph'],
          ['z4e', ''],
          ['z4i', ''],
        ] as const)
          expect
            .soft(r.fields.find((f) => f.name === name)?.label, name)
            .toBe(want);
        // Two fields under one label: the first takes it, the second has no label of its own.
        const o7 = r.fields
          .filter((f) => f.name === 'o7a' || f.name === 'o7b')
          .map((f) => [f.label, f.required]);
        expect.soft(o7, 'o7').toEqual([
          ['Address line', false],
          ['', false],
        ]);
        // A button pair with its label and a hidden required input stays unread.
        expect.soft(r.unread, 'o4 unread').toContain('Authorized?');
      }),
    60_000,
  );
});
