// Sanitize round 1, batch A: label sources (A3), Apply controls (A4), cloned stamps (A6), text read off the page (A9).
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { isSecret, readPage } from './extract';
import { withGated } from './test/forms';

const T = 30_000;
const cold = { formKnown: true, written: {}, nextId: 1 }; // the form is known: only its fields are under test
const on = (html: string, body: (page: Page) => Promise<void>) =>
  withGated({ '/p': { html } }, {}, async (f, { page }) => {
    await page.goto(f.url('/p'));
    await body(page);
  });

describe('labels (A3)', () => {
  it('an unlabeled field never takes the previous field text; aria-label names it and it reads as secret', () =>
    on('<form method=post><label for=em>Email</label><input id=em name=em type=email><input name=ssn aria-label="Social Security Number"><button>Submit</button></form>', async (page) => {
      const r = await readPage(page, cold);
      expect(r.fields.map((f) => f.label)).toEqual(['Email', 'Social Security Number']);
      expect(isSecret(r.fields[1])).toBe(true);
    }), T);
  it('placeholder and title name a field; aria-labelledby beats them', () =>
    on('<form method=post><input name=a placeholder="Pronouns"><input name=b title="Nickname"><span id=l>Pet name</span><input name=c aria-labelledby=l placeholder=ignored><button>Submit</button></form>', async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => f.label)).toEqual(['Pronouns', 'Nickname', 'Pet name']);
    }), T);
  it('sibling text is the label of the first field only: a second unlabeled field gets none', () =>
    on('<form method=post><div>Nickname <input name=n><input name=o></div><button>Submit</button></form>', async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => f.label)).toEqual(['Nickname', '']);
    }), T);
});

describe('Apply controls (A4)', () => {
  it('Apply with LinkedIn and Apply filters are no Apply control; Apply now is, and an exact Apply ranks before Easy Apply', () =>
    on('<a href=#a>Apply with LinkedIn</a> <button>Apply filters</button> <button>Apply coupon</button> <a href=#b>Easy Apply</a> <a href=#c>Apply now</a>', async (page) => {
      expect((await readPage(page, cold)).apply.map((c) => c.text)).toEqual(['Apply now', 'Easy Apply']);
    }), T);
  it('a page with only Apply with LinkedIn has none', () =>
    on('<a href=#a>Apply with LinkedIn</a><a href=#b>Apply using Google</a>', async (page) => {
      expect((await readPage(page, cold)).apply).toEqual([]);
    }), T);
});

describe('stamps (A6)', () => {
  it('a cloned stamped row gets its own id', () =>
    on('<form method=post><div id=row><label for=a>Phone</label><input id=a name=a type=tel></div><button>Submit</button></form>', async (page) => {
      const first = await readPage(page, cold);
      expect(first.fields).toHaveLength(1);
      await page.evaluate(() => {
        const orig = document.getElementById('row') as HTMLElement;
        const row = orig.cloneNode(true) as HTMLElement;
        row.id = 'row2';
        (row.querySelector('input') as HTMLInputElement).id = 'b';
        (row.querySelector('label') as HTMLLabelElement).htmlFor = 'b';
        orig.after(row);
      });
      const second = await readPage(page, { ...cold, nextId: first.nextId });
      const ids = second.fields.map((f) => f.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(2);
    }), T);
});

describe('control stamps (A6)', () => {
  it('one button that is both the forward and an Apply control keeps one id, the one on the element', () =>
    on('<form method=post><label for=n>Phone</label><input id=n name=n type=tel><button id=b>Apply</button></form>', async (page) => {
      const r = await readPage(page, cold);
      expect(r.forward?.id).toBe(r.apply[0].id);
      expect(await page.locator('#b').getAttribute('data-jh-c')).toBe(r.forward?.id);
    }), T);
});

describe('text off the page (A9)', () => {
  it('a label is capped at 300 chars; control and bidi characters are stripped from labels, options and text', () =>
    on(
      `<form method=post><label for=a>${'x'.repeat(400)}</label><input id=a name=a><label for=b>Na\u0001m‮e⁦</label><input id=b name=b>` +
        '<label for=s>Pick</label><select id=s name=s><option>Ye\u0007s</option><option>N‮o</option></select><button>Submit</button></form>',
      async (page) => {
        const r = await readPage(page, cold);
        expect(r.fields[0].label).toHaveLength(300);
        expect(r.fields[1].label).toBe('Name');
        expect(r.fields[2].options).toEqual(['Yes', 'No']);
        expect([...r.text].filter((c) => (/\p{Cc}/u.test(c) && c !== '\n' && c !== '\t') || (c >= '\u202a' && c <= '\u202e') || (c >= '\u2066' && c <= '\u2069'))).toEqual([]);
      },
    ), T);
});
