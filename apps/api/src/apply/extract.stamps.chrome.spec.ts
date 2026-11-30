// readPage: the stamps (data-jh-f, data-jh-c) a read issues, keeps and withdraws, and the values it reads back as the agent's
// or the user's. Real headless Chrome behind port 0.
import { describe, expect, it } from 'vitest';
import { field, readPage } from './extract';
import { resolveRules } from './resolve';
import { cold, form, on } from './test/forms';

const T = 30_000;

describe('a cloned stamped row gets its own id', () => {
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

describe('control stamps', () => {
  it('one button that is both the forward and an Apply control keeps one id, the one on the element', () =>
    on('<form method=post><label for=n>Phone</label><input id=n name=n type=tel><button id=b>Apply</button></form>', async (page) => {
      const r = await readPage(page, cold);
      expect(r.forward?.id).toBe(r.apply[0].id);
      expect(await page.locator('#b').getAttribute('data-jh-c')).toBe(r.forward?.id);
    }), T);
});

describe('stale stamps: a radio that left the read loses its stamp', () => {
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

describe('written values', () => {
  it('a filled value with a control character is not read back as the user\'s', () =>
    on(form('<label for=a>Name</label><input id=a name=a>'), async (page) => {
      const first = await readPage(page, cold);
      await page.fill('#a', 'ab\u0001c');
      const r = await readPage(page, { ...cold, written: { [first.fields[0].id]: 'ab\u0001c' }, nextId: first.nextId });
      expect(r.fields[0].value).toBe('abc');
      expect(r.fields[0].userValue).toBe(false);
    }), T);
});

describe('a clone earlier in the DOM', () => {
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

describe('a field keeps its stamp when it is hidden or disabled for one read', () => {
  it('ids [1,2], #b disabled, then enabled: ids [1], then [1,2]; the answer is still the agent\'s', () =>
    on(form('<label for=a>First</label><input id=a name=a><label for=b>Second</label><input id=b name=b>'), async (page) => {
      const first = await readPage(page, cold);
      const [a, b] = first.fields.map((f) => f.id);
      await page.fill('#b', 'agent value');
      const known = { ...cold, written: { [b]: 'agent value' }, nextId: first.nextId };
      await page.evaluate(() => ((document.getElementById('b') as HTMLInputElement).disabled = true));
      const mid = await readPage(page, known);
      expect(mid.fields.map((f) => f.id)).toEqual([a]);
      await page.evaluate(() => ((document.getElementById('b') as HTMLInputElement).disabled = false));
      const back = await readPage(page, { ...known, nextId: mid.nextId });
      expect(back.fields.map((f) => f.id)).toEqual([a, b]);
      expect(back.fields[1]).toMatchObject({ value: 'agent value', userValue: false, stamped: true });
    }), T);
  it('hidden by CSS for a read, then shown: the same id', () =>
    on(form('<label for=a>First</label><input id=a name=a><label for=b>Second</label><input id=b name=b>'), async (page) => {
      const first = await readPage(page, cold);
      await page.evaluate(() => ((document.getElementById('b') as HTMLInputElement).style.display = 'none'));
      const mid = await readPage(page, { ...cold, nextId: first.nextId });
      await page.evaluate(() => ((document.getElementById('b') as HTMLInputElement).style.display = ''));
      const back = await readPage(page, { ...cold, nextId: mid.nextId });
      expect(back.fields.map((f) => f.id)).toEqual(first.fields.map((f) => f.id));
    }), T);
  it('a whole radio group disabled for a read keeps its stamps; one option gone from a read group loses its own', () =>
    on(form('<fieldset><legend>Pick</legend><label><input type=radio name=p value=a>Alpha</label><label><input type=radio name=p value=b>Beta</label></fieldset>'), async (page) => {
      const first = await readPage(page, cold);
      await page.evaluate(() => document.querySelectorAll('input').forEach((i) => (i.disabled = true)));
      const mid = await readPage(page, { ...cold, nextId: first.nextId });
      expect(mid.fields).toEqual([]);
      await page.evaluate(() => document.querySelectorAll('input').forEach((i) => (i.disabled = false)));
      const back = await readPage(page, { ...cold, nextId: mid.nextId });
      expect(back.fields.map((f) => f.id)).toEqual(first.fields.map((f) => f.id));
      await page.evaluate(() => ((document.querySelector('input[value=a]') as HTMLInputElement).disabled = true));
      const [one] = (await readPage(page, { ...cold, nextId: back.nextId })).fields;
      expect(await page.locator(field(one.id)).count()).toBe(1);
    }), T);
});

describe('a relabelled node is a new field', () => {
  it('"Expected salary" becomes "Social security number": a new id, the salary answer not carried, the SSN asked', () =>
    on(form('<label for=a id=l>Expected salary *</label><input id=a name=a required>'), async (page) => {
      const first = await readPage(page, cold);
      const [s] = first.fields;
      await page.fill('#a', '120000');
      const known = { ...cold, written: { [s.id]: '120000' }, nextId: first.nextId };
      expect((await readPage(page, known)).fields[0]).toMatchObject({ id: s.id, stamped: true, userValue: false });
      await page.evaluate(() => (document.getElementById('l')!.textContent = 'Social security number *'));
      const [ssn] = (await readPage(page, known)).fields;
      expect(ssn).toMatchObject({ label: 'Social security number *', stamped: false, userValue: false });
      expect(ssn.id).not.toBe(s.id);
      const ctx = { details: {}, resumePath: null, saved: [], answers: { [s.id]: { value: '120000', source: 'asked' as const } } };
      expect(resolveRules([ssn], ctx).plans).toMatchObject([{ action: 'ask', ask: { reason: 'required', rememberable: false } }]);
    }), T);
});

describe('a mark or a counter on a label is not a relabel', () => {
  const PAIRS: [string, string, string][] = [
    ['a trailing *', 'Expected salary', 'Expected salary *'],
    ['a glued *', 'Expected salary *', 'Expected salary*'],
    ['whitespace', 'Expected salary', '  Expected   salary  '],
    ['(required)', 'Expected salary', 'Expected salary (required)'],
    ['a (n/m) counter', 'Cover letter (120/500)', 'Cover letter (121/500)'],
    ['a "n/m characters" counter', 'Cover letter 12/500 characters', 'Cover letter 13/500 characters'],
  ];
  for (const [what, a, b] of PAIRS)
    it(`${what}: the id is kept`, () =>
      on(form(`<label for=a id=l>${a}</label><textarea id=a name=a></textarea>`), async (page) => {
        const first = await readPage(page, cold);
        await page.fill('#a', 'my answer');
        const known = { ...cold, written: { [first.fields[0].id]: 'my answer' }, nextId: first.nextId };
        const r1 = await readPage(page, known);
        await page.evaluate((t) => (document.getElementById('l')!.textContent = t), b);
        const [y] = (await readPage(page, { ...known, nextId: r1.nextId })).fields;
        expect(y).toMatchObject({ id: r1.fields[0].id, stamped: true, userValue: false });
      }), T);
  it('the counter is not part of the shown label, the star still makes it required', () =>
    on(form('<label for=a>Why us? (3/500) *</label><textarea id=a name=a></textarea>'), async (page) => {
      const [f] = (await readPage(page, cold)).fields;
      expect(f).toMatchObject({ label: 'Why us? *', required: true });
    }), T);
});
