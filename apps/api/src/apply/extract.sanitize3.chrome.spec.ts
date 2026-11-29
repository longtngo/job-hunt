// Sanitize round 3, reading the page: stamps kept (C3), unread controls (C4), nearby text and its cap (C5), a form with
// no email or file input (L5). Shapes are the reviewer's ATS fixtures.
import { describe, expect, it } from 'vitest';
import { field, isSecret, readPage } from './extract';
import { cold, form, on } from './test/forms';

const T = 30_000;

describe('a field keeps its stamp when it is hidden or disabled for one read (C3)', () => {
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

describe('required custom controls that are not read (C4)', () => {
  it('a react-select input (aria-required, 2 px wide) is unread, by its label', () =>
    on(form('<label for=n>Name</label><input id=n name=n><div><label for=rs>Country *</label><div><div>Select...</div><div><input id=rs role=combobox aria-required=true aria-autocomplete=list style="width:2px;border:0;padding:0"></div></div></div>'), async (page) => {
      const r = await readPage(page, cold);
      expect(r.fields.map((f) => f.label)).toEqual(['Name']);
      expect(r.unread).toEqual(['Country *']);
    }), T);
  it('a read aria-required field is not unread; a pager beside a hidden required input is not either', () =>
    on(form('<label for=n>Name</label><input id=n name=n aria-required=true><div class=pager><button type=button>Previous</button><button type=button>Next</button></div><input type=hidden name=page value=1 required>'), async (page) => {
      expect((await readPage(page, cold)).unread).toEqual([]);
    }), T);
  it('Ashby: a labelled Yes/No pair beside its hidden input is still unread', () =>
    on(form('<label for=n>Name</label><input id=n name=n><div><label for=q9>Are you authorized to work in the United States?</label><div id=q9 class=yesno><button type=button>Yes</button><button type=button>No</button></div><input type=hidden name=q9 required></div>'), async (page) => {
      expect((await readPage(page, cold)).unread).toEqual(['Are you authorized to work in the United States?']);
    }), T);
});

describe('nearby text (C5)', () => {
  it('a field with its own label never takes the neighbour\'s text: a Nickname after Password is not secret', () =>
    on(form('<label for=pw>Password</label><input id=pw name=pw><input name=nick aria-label=Nickname>'), async (page) => {
      const [, nick] = (await readPage(page, cold)).fields;
      expect(nick.label).toBe('Nickname');
      expect(nick.attrs).not.toContain('Password');
      expect(isSecret(nick)).toBe(false);
    }), T);
  it('an unlabelled field still reads the text before it; attrs stay within 300 characters', () =>
    on(form(`<div>Social Security Number <input name=x></div><div>${'long '.repeat(100)}<input name=y placeholder="Enter here"></div>`), async (page) => {
      const [x, y] = (await readPage(page, cold)).fields;
      expect(isSecret(x)).toBe(true);
      expect(y.attrs.length).toBeLessThanOrEqual(300);
    }), T);
});

describe('a form with no email or file input (L5)', () => {
  const unknown = { formKnown: false, written: {}, nextId: 1 };
  it('name, phone and SSN with a Submit is the form', () =>
    on(form('<label for=n>Full name</label><input id=n name=n><label for=p>Phone</label><input id=p name=p><label for=s>SSN</label><input id=s name=s>'), async (page) => {
      const r = await readPage(page, unknown);
      expect(r.formSeen).toBe(true);
      expect(r.fields.map((f) => f.label)).toEqual(['Full name', 'Phone', 'SSN']);
    }), T);
  it('two fields, three fields with no forward control, or filters with "Apply filters" are not', async () => {
    const miss = (html: string) => on(html, async (page) => expect((await readPage(page, unknown)).formSeen).toBe(false));
    await miss(form('<label for=n>Full name</label><input id=n name=n><label for=p>Phone</label><input id=p name=p>'));
    await miss('<form method=post><input name=a placeholder=A><input name=b placeholder=B><input name=c placeholder=C></form>');
    await miss('<form method=post><select name=a><option>x</option></select><select name=b><option>y</option></select><select name=c><option>z</option></select><button>Apply filters</button></form>');
  }, T);
});
