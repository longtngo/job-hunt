// readPage on Ashby's Yes/No pairs (two aria-pressed buttons beside an input the page hides), on real headless Chrome.
import { describe, expect, it } from 'vitest';
import { type Field, type PageRead, pairPressed, readPage } from './extract';
import { cold, on } from './test/forms';
import type { Page } from 'playwright';
import { YESNO } from './test/reader-shapes';
import { ASHBY_CSS, ASHBY_LIVE } from './test/ashby-live';
import { isVoluntary } from './resolve';

/** The fields stamped inside the row, in read order. */
const rowFields = async (
  page: Page,
  r: PageRead,
  row: string,
): Promise<Field[]> => {
  const ids = await page
    .locator(`[data-row=${row}] [data-jh-f]`)
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-jh-f')));
  return r.fields.filter((f) => ids.includes(f.id));
};
const YES_NO_MAYBE = ASHBY_LIVE.yesno.replace(
  '<input type="checkbox"',
  '<button type=button aria-pressed=false data-option=maybe>Maybe</button><input type="checkbox"',
);
const TITLE = 'Do you have at least 8 years of operating software?';
const pressed = (page: Page) =>
  page
    .locator('[data-row] button')
    .evaluateAll((bs) =>
      bs.map((b) => [
        b.textContent,
        b.getAttribute('aria-pressed'),
        b.getAttribute('data-clicks'),
      ]),
    );

describe('readPage: Ashby Yes/No pairs', () => {
  it(
    'reads each pair as one choice, and nothing else as one',
    () =>
      on(YESNO, async (page) => {
        const served = await pressed(page);
        const r = await readPage(page, cold);
        const [yn1] = await rowFields(page, r, 'yn1');
        expect.soft(yn1, 'yn1').toMatchObject({
          kind: 'buttons',
          label: TITLE,
          required: true,
          options: ['Yes', 'No'],
          value: '',
          formValue: '',
          name: 'yn1',
        });
        const [yn2] = await rowFields(page, r, 'yn2');
        expect.soft(yn2, 'yn2').toMatchObject({
          kind: 'buttons',
          value: 'No',
          formValue: 'No',
          userValue: true,
        });
        // Outside Ashby's question container nothing is read, as on main.
        expect.soft(await rowFields(page, r, 'yn3'), 'yn3').toEqual([]);
        expect
          .soft(
            await page.locator('[data-row=yn3] [data-jh-f]').count(),
            'yn3 stamps',
          )
          .toBe(0);
        expect.soft(r.unread, 'yn3 unread').not.toContain('Third question?');
        for (const row of ['yn5', 'yn6']) {
          const [f] = await rowFields(page, r, row);
          expect.soft(f, row).toMatchObject({
            kind: 'buttons',
            required: false,
            options: ['Yes', 'No'],
          });
          expect
            .soft(
              [row, f && isVoluntary(`${f.label}\n${f.attrs}`)],
              `${row} voluntary`,
            )
            .toEqual([row, true]);
        }
        expect
          .soft((await rowFields(page, r, 'yn5'))[0]?.label, 'yn5 label')
          .toBe('Self-identification');
        expect
          .soft((await rowFields(page, r, 'yn6'))[0]?.label, 'yn6 label')
          .toBe('Are you a protected veteran?');
        // A toolbar is no pair: with no input, or beside a text field (which reads as text).
        expect
          .soft(
            r.fields.filter((f) => f.options.join() === 'Bold,Italic'),
            'tb1',
          )
          .toEqual([]);
        const tb2 = await rowFields(page, r, 'tb2');
        expect
          .soft(
            tb2.map((f) => [f.kind, f.name]),
            'tb2',
          )
          .toEqual([['text', 't2']]);
        const [yn7] = await rowFields(page, r, 'yn7');
        expect.soft(yn7, 'yn7').toMatchObject({
          kind: 'buttons',
          label: 'Seventh?',
          required: true,
          value: 'No',
          name: 'yn7',
        });
        expect
          .soft((await rowFields(page, r, 'yn8'))[0]?.label, 'yn8')
          .toBe('Legend question');
        for (const row of ['np1', 'np2', 'np3', 'np4', 'np5', 'np6', 'np8'])
          expect
            .soft(
              (await rowFields(page, r, row)).map((f) => f.kind),
              row,
            )
            .toEqual([]);
        expect
          .soft(
            (await rowFields(page, r, 'np7')).map((f) => f.kind),
            'np7',
          )
          .toEqual(['checkbox']);
        // A read presses nothing, twice over.
        await readPage(page, { ...cold, nextId: r.nextId });
        expect(served.length).toBeGreaterThan(0);
        expect
          .soft(
            served.every(([, , clicks]) => clicks === null),
            'served unclicked',
          )
          .toBe(true);
        expect.soft(await pressed(page), 'R3').toEqual(served);
      }),
    60_000,
  );

  it(
    'lists a pair the reader misses by its question, not for Ashby-less ones',
    () =>
      on(YESNO, async (page) => {
        const r = await readPage(page, cold);
        expect.soft(await rowFields(page, r, 'yn4'), 'yn4 field').toEqual([]);
        expect.soft(r.unread, 'yn4 unread').toEqual([TITLE, 'Tenth question?']);
        expect.soft(await rowFields(page, r, 'yn9'), 'yn9 field').toEqual([]);
        // yn1 is read; its buttons then lose aria-pressed (and its title is its own): no field, and now unread.
        await page.evaluate(() => {
          document
            .querySelectorAll('[data-row=yn1] button')
            .forEach((b) => b.removeAttribute('aria-pressed'));
          (
            document.querySelector('[data-row=yn1] label') as Element
          ).textContent = 'First question?';
        });
        const r2 = await readPage(page, { ...cold, nextId: r.nextId });
        expect
          .soft(
            await page.locator('[data-row=yn1] [data-jh-f]').count(),
            'yn1 stamps',
          )
          .toBe(0);
        expect.soft(r2.unread, 'yn1 unread').toContain('First question?');
      }),
    60_000,
  );

  it(
    'unstamps a button that left its pair',
    () =>
      on(
        `${ASHBY_CSS}<form method=post><div id=row>${YES_NO_MAYBE}</div><button type=submit>Submit</button></form>`,
        async (page) => {
          const r = await readPage(page, cold);
          expect(r.fields.map((f) => f.options)).toEqual([
            ['Yes', 'No', 'Maybe'],
          ]);
          await page.evaluate(() =>
            document
              .getElementById('row')
              ?.append(document.querySelector('[data-option=maybe]') as Node),
          );
          const r2 = await readPage(page, { ...cold, nextId: r.nextId });
          expect(r2.fields.map((f) => [f.id, f.options])).toEqual([
            [r.fields[0].id, ['Yes', 'No']],
          ]);
          expect(
            await page.locator('[data-option=maybe]').getAttribute('data-jh-f'),
          ).toBeNull();
        },
      ),
    60_000,
  );
  it(
    'aria-pressed="mixed" and two pressed buttons read as no answer; one pressed reads as that option',
    () =>
      on(
        `${ASHBY_CSS}<form method=post>${ASHBY_LIVE.yesno}<button type=submit>Submit</button></form>`,
        async (page) => {
          const read = async (...states: string[]) => {
            await page.evaluate(
              (st) =>
                document
                  .querySelectorAll('[aria-pressed]')
                  .forEach((b, i) =>
                    b.setAttribute('aria-pressed', st[i] ?? 'false'),
                  ),
              states,
            );
            return (await readPage(page, cold)).fields[0].value;
          };
          expect(await read('mixed', 'false'), 'mixed').toBe('');
          expect(await read('true', 'true'), 'two pressed').toBe('');
          expect(await read('false', 'true'), 'one pressed').toBe('No');
        },
      ),
    60_000,
  );
  // A missed pair whose button box and whose container both hold its buttons, under different names: the box before the
  // input is listed once, by its own name, and the container (tried second) adds nothing.
  it(
    'lists a missed pair once, by the box before its input and not by its container',
    () =>
      on(
        `<form method=post><div data-field-path=t1 aria-label="Container name"><div aria-label="Box name"><button type=button>Yes</button><button type=button>No</button></div><input type=checkbox tabindex=-1 name=t1 style=display:none></div><button type=submit>Submit</button></form>`,
        async (page) => {
          expect((await readPage(page, cold)).unread).toEqual(['Box name']);
        },
      ),
    60_000,
  );
  // Another control in the pair's box makes it no pair; each veto of the rule is pinned on its own.
  it.each([
    ['a link', '<a href="#x">Help</a>'],
    ['a role=button', '<span role="button">Help</span>'],
    ['a role=combobox', '<span role="combobox">Help</span>'],
    ['a contenteditable', '<span contenteditable="true">Help</span>'],
  ])(
    'a pair box that also holds %s is no pair',
    (_n, extra) =>
      on(
        `${ASHBY_CSS}<form method=post><div id=ok>${ASHBY_LIVE.yesno}</div><div id=no>${ASHBY_LIVE.yesno.replace('<input type="checkbox"', `${extra}<input type="checkbox"`)}</div><button type=submit>Submit</button></form>`,
        async (page) => {
          const r = await readPage(page, cold);
          expect(r.fields.filter((f) => f.kind === 'buttons')).toHaveLength(1);
          expect(await page.locator('#no [data-jh-f]').count()).toBe(0);
        },
      ),
    60_000,
  );
  // A pair under Ashby's title is an email field by its own text, as main read it: a title that says email makes no form.
  it(
    "judges the form by the pair's own text, not its title",
    () =>
      on(
        `<form method=post><label for=fn>Full name</label><input id=fn name=fn><div data-field-path=em><label for=em>Email me job news?</label><p>Do you want updates?</p><div><button type=button aria-pressed=false>Yes</button><button type=button aria-pressed=false>No</button><input type=hidden name=em></div></div><button type=submit>Send</button></form>`,
        async (page) => {
          expect(
            (await readPage(page, { ...cold, formKnown: false })).formSeen,
          ).toBe(false);
        },
      ),
    60_000,
  );

  // The review watch checks a pair every action step while the user reads review: the check must never move the page,
  // even when the page hides the pair's input some way other than display:none (here opacity 0 at 1px).
  it(
    'pairPressed leaves the page where the user scrolled it',
    () =>
      on(
        `<form><div style="height:3000px"></div>${ASHBY_LIVE.yesno.replace('<input type="checkbox"', '<input style="opacity:0;width:1px;height:1px" type="checkbox"')}<div style="height:3000px"></div></form>`,
        async (page) => {
          const name = /name="([^"]+)"/.exec(ASHBY_LIVE.yesno)?.[1] ?? '';
          await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
          const y = await page.evaluate(() => scrollY);
          expect(y).toBeGreaterThan(3000);
          expect(await pairPressed(page, { name, id: '' })).toEqual([
            false,
            false,
          ]);
          expect(await page.evaluate(() => scrollY)).toBe(y);
        },
      ),
    30_000,
  );

  it(
    'pairPressed leaves an inner scroll box where the user scrolled it',
    () =>
      on(
        `<form><div id=box style="height:400px;overflow:auto"><div style="height:3000px"></div>${ASHBY_LIVE.yesno.replace('<input type="checkbox"', '<input style="opacity:0;width:1px;height:1px" type="checkbox"')}<div style="height:3000px"></div></div></form>`,
        async (page) => {
          const name = /name="([^"]+)"/.exec(ASHBY_LIVE.yesno)?.[1] ?? '';
          const top = () =>
            page.evaluate(
              () => document.getElementById('box')?.scrollTop ?? -1,
            );
          await page.evaluate(() =>
            document.getElementById('box')?.scrollTo(0, 1e6),
          );
          const y = await top();
          expect(y).toBeGreaterThan(3000);
          expect(await pairPressed(page, { name, id: '' })).toEqual([
            false,
            false,
          ]);
          expect(await top()).toBe(y);
        },
      ),
    30_000,
  );

  it(
    'pairPressed leaves a smooth-scrolling page where the user scrolled it',
    () =>
      on(
        `<style>html { scroll-behavior: smooth }</style><form><div style="height:3000px"></div>${ASHBY_LIVE.yesno.replace('<input type="checkbox"', '<input style="opacity:0;width:1px;height:1px" type="checkbox"')}<div style="height:3000px"></div></form>`,
        async (page) => {
          const name = /name="([^"]+)"/.exec(ASHBY_LIVE.yesno)?.[1] ?? '';
          await page.evaluate(() =>
            scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }),
          );
          const y = await page.evaluate(() => scrollY);
          expect(y).toBeGreaterThan(3000);
          expect(await pairPressed(page, { name, id: '' })).toEqual([
            false,
            false,
          ]);
          await page.waitForTimeout(1500);
          expect(await page.evaluate(() => scrollY)).toBe(y);
        },
      ),
    30_000,
  );
});
