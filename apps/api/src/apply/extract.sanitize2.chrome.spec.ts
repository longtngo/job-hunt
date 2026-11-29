// Sanitize round 2, batch A, reading the page: stale stamps (A1), label order (A2), written values (A4), cloned rows (A5),
// marker-only text (A8), required marks (A9), custom controls that are not read (A12). Shapes are the reviewer's ATS fixtures.
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { field, isSecret, readPage } from './extract';
import { withGated } from './test/forms';

const T = 30_000;
const cold = { formKnown: true, written: {}, nextId: 1 };
const on = (html: string, body: (page: Page) => Promise<void>) =>
  withGated({ '/p': { html } }, {}, async (f, { page }) => {
    await page.goto(f.url('/p'));
    await body(page);
  });
const form = (inner: string) => `<form method=post>${inner}<button type=submit>Submit</button></form>`;

describe('stale stamps (A1)', () => {
  it('a radio disabled after the first read loses its stamp: the locator equals the options', () =>
    on(form('<fieldset><legend>Pick one</legend><label><input type=radio name=p value=a>Alpha</label><label><input type=radio name=p value=b>Beta</label><label><input type=radio name=p value=g>Gamma</label></fieldset>'), async (page) => {
      const first = await readPage(page, cold);
      expect(first.fields[0].options).toEqual(['Alpha', 'Beta', 'Gamma']);
      await page.evaluate(() => ((document.querySelector('input[value=a]') as HTMLInputElement).disabled = true));
      const r = await readPage(page, { ...cold, nextId: first.nextId });
      const [f] = r.fields;
      expect(f.options).toEqual(['Beta', 'Gamma']);
      expect(await page.locator(field(f.id)).count()).toBe(2);
      expect(await page.locator(field(f.id)).nth(f.options.indexOf('Gamma')).getAttribute('value')).toBe('g');
    }), T);
});

describe('label order (A2)', () => {
  it('nearby text beats a placeholder: Social Security Number is secret, Phone is Phone', () =>
    on(form('<div>Social Security Number <input name=x placeholder="XXX-XX-XXXX"></div><div>Phone <input name=p placeholder="Enter here"></div>'), async (page) => {
      const r = await readPage(page, cold);
      expect(r.fields.map((f) => f.label)).toEqual(['Social Security Number', 'Phone']);
      expect(r.fields.map(isSecret)).toEqual([true, false]);
    }), T);
  it('DOB with an MM/DD/YYYY placeholder is secret; a secret word only in the placeholder or title still is', () =>
    on(form('<div>DOB <input name=d placeholder="MM/DD/YYYY"></div><div>Applicant <input name=a placeholder="Social Security Number"></div><div>Other <input name=o title="Passport number"></div><div>Name <input name=n placeholder="Ada"></div>'), async (page) => {
      expect((await readPage(page, cold)).fields.map(isSecret)).toEqual([true, true, true, false]);
    }), T);
  it('the label is the first of label, aria-label, nearby text, title, placeholder', () =>
    on(form('<label for=a>Own label</label><input id=a name=a aria-label=Aria placeholder=Ph><div>Near <input name=b aria-label="Aria b" title=T placeholder=Ph></div><div>Near c <input name=c title=Tc placeholder=Ph></div><input name=d title=Td placeholder=Ph><input name=e placeholder=Pe>'), async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => f.label)).toEqual(['Own label', 'Aria b', 'Near c', 'Td', 'Pe']);
    }), T);
});

describe('written values (A4)', () => {
  it('a filled value with a control character is not read back as the user\'s', () =>
    on(form('<label for=a>Name</label><input id=a name=a>'), async (page) => {
      const first = await readPage(page, cold);
      await page.fill('#a', 'ab\u0001c');
      const r = await readPage(page, { ...cold, written: { [first.fields[0].id]: 'ab\u0001c' }, nextId: first.nextId });
      expect(r.fields[0].value).toBe('abc');
      expect(r.fields[0].userValue).toBe(false);
    }), T);
});

describe('cloned rows (A5)', () => {
  it('a clone earlier in the DOM does not take the original\'s stamp', () =>
    on(form('<div id=row><label for=a>Phone</label><input id=a name=a type=tel></div>'), async (page) => {
      const first = await readPage(page, cold);
      await page.evaluate(() => {
        const orig = document.getElementById('row') as HTMLElement;
        const row = orig.cloneNode(true) as HTMLElement;
        row.id = 'row2';
        (row.querySelector('input') as HTMLInputElement).id = 'b';
        (row.querySelector('label') as HTMLLabelElement).htmlFor = 'b';
        orig.before(row);
      });
      const r = await readPage(page, { ...cold, nextId: first.nextId });
      expect(r.fields).toHaveLength(2);
      expect(r.fields[1].id).toBe(first.fields[0].id);
      expect(r.fields[0].id).not.toBe(first.fields[0].id);
      expect(await page.locator('#a').getAttribute('data-jh-f')).toBe(first.fields[0].id);
    }), T);
});

describe('marker-only text and required marks (A8, A9)', () => {
  // Lever: a required star after the question, then the options.
  const lever = '<div class=custom><div class=application-label>Are you currently authorized to work in the US?<span class=required>✱</span></div><ul><li><label><input type=radio name=cards[a] value=Yes required><span>Yes</span></label></li><li><label><input type=radio name=cards[a] value=No><span>No</span></label></li></ul></div>';
  it('a radio group after a "✱" takes the question as its label and is required', () =>
    on(form(lever), async (page) => {
      const [f] = (await readPage(page, cold)).fields;
      expect(f.label).toBe('Are you currently authorized to work in the US?');
      expect(f.required).toBe(true);
    }), T);
  it('"*", "required" and "(required)" alone are skipped as nearby text', () =>
    on(form('<div>Years in role<span>(required)</span><span>*</span><span>required</span><input name=y></div>'), async (page) => {
      expect((await readPage(page, cold)).fields[0].label).toBe('Years in role');
    }), T);
  it('a trailing *, ✱ or (required) in the label, or aria-required, marks a field required', () =>
    on(form('<label for=a>Years of experience *</label><input id=a name=a><label for=b>Notice ✱</label><input id=b name=b><label for=c>Visa (required)</label><input id=c name=c><label for=d>Notes</label><input id=d name=d><label for=e>Rate * per hour</label><input id=e name=e>'), async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => f.required)).toEqual([true, true, true, false, false]);
    }), T);
});

describe('custom controls that are not read (A12)', () => {
  // Ashby: a Yes/No button pair beside a hidden input.
  const ashby = '<div><label for=q9>Are you authorized to work in the United States?</label><div id=q9 class=yesno><button type=button>Yes</button><button type=button>No</button></div><input type=hidden name=q9 required></div>';
  it('an Ashby Yes/No button pair is listed as unread, by its label', () =>
    on(form('<label for=n>Name</label><input id=n name=n>' + ashby), async (page) => {
      const r = await readPage(page, cold);
      expect(r.fields.map((f) => f.label)).toEqual(['Name']);
      expect(r.unread).toEqual(['Are you authorized to work in the United States?']);
    }), T);
  it('a required radiogroup with no readable input is unread; a page with only fields has none', () =>
    on(form('<label for=n>Name</label><input id=n name=n><div role=radiogroup aria-required=true aria-label="Remote only?"><div role=radio aria-checked=false>Yes</div><div role=radio aria-checked=false>No</div></div>'), async (page) => {
      expect((await readPage(page, cold)).unread).toEqual(['Remote only?']);
    }), T);
  it('a page the agent reads whole has no unread control', () =>
    on(form('<label for=n>Name</label><input id=n name=n required><fieldset><legend>Pick</legend><label><input type=radio name=p value=a required>A</label><label><input type=radio name=p value=b>B</label></fieldset>'), async (page) => {
      expect((await readPage(page, cold)).unread).toEqual([]);
    }), T);
});
