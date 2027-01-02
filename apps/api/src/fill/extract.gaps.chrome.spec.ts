// What the form asks and the reader could not read (backlog 5), on real headless Chrome. The markup is cut from the real
// pages named in each row, with made-up words.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Field, readPage } from './extract';
import { cold, launchOffline, on } from './test/forms';
import { rsBox } from './test/react-select';

const BASE = '<label for=n>Full name</label><input id=n required><label for=e>Email</label><input id=e type=email required>';
const CV = '<label>CV<input type=file></label>';
const form = (inner: string) => `<!doctype html><title>Apply</title><form>${BASE}${inner}${CV}<button>Submit application</button></form>`;
// One Chrome for the file and a page per read: a Chrome's start is most of a read, and a test here reads up to four pages.
let chrome: Awaited<ReturnType<typeof launchOffline>>;
beforeAll(async () => void (chrome = await launchOffline()), 60_000);
afterAll(() => chrome?.close());
const gapsOf = async (html: string): Promise<{ gaps: object[]; fields: Field[] }> => {
  const page = await chrome.ctx.newPage();
  await page.setContent(html);
  const { gaps, fields } = await readPage(page, cold);
  await page.close();
  return { gaps: gaps.map(({ label, required, kind }) => ({ label, required, kind })), fields };
};

/** bunq: the page's own box over a native list it hides. */
const drawn = (id: string, label: string, options: string[], box = 'div') =>
  `<div><label id=l-${id} for=s-${id}>${label}<span aria-hidden=true>*</span></label><div><${box} tabindex=0 role=combobox aria-expanded=false aria-haspopup=listbox aria-labelledby=l-${id} style="width:200px;height:30px"><div>Select</div></${box}>
  <select id=s-${id} name=${id} required tabindex=-1 aria-hidden=true style="position:absolute;opacity:0;width:0;height:0"><option value="" disabled hidden selected>Select</option>${options.map((o) => `<option>${o}</option>`).join('')}</select></div></div>`;

describe('readPage: gaps', () => {
  it.each<[string, string, object[]]>([
    ['BambooHR: a button that opens a list, over a hidden list with nothing in it yet',
      '<div><label for=st>State<span aria-hidden=true> *</span></label><div><button type=button aria-haspopup=listbox aria-label="State –Select–">–Select–</button><select id=st aria-hidden=true required tabindex=-1 style="display:none"><option value=""></option></select></div></div><label for=z>ZIP</label><input id=z>',
      [{ label: 'State *', required: true, kind: 'list' }]],
    ['BambooHR: a file button under its own title',
      '<div><p>Resume<span>*</span></p></div><div><button type=button>Choose File<span>*</span></button><p>No file selected</p></div><input type=file required tabindex=-1 style="display:none">',
      [{ label: 'Resume *', required: true, kind: 'buttons' }]],
    ['Breezy: links that add a part', '<h3><span>Work History</span><span>*</span></h3><a href="#">Add Position</a><h3>Education</h3><a href="#">Add Education</a><h3>Summary</h3><textarea></textarea>',
      [{ label: 'Work History *', required: true, kind: 'buttons' }, { label: 'Education', required: false, kind: 'buttons' }]],
    ['Workable: two "+ Add" buttons after a field, each told by its own name', '<h2>Profile</h2><textarea aria-label=Summary></textarea><p>Education</p><button type=button aria-label="Add Education">+ Add</button><p>Experience</p><button type=button aria-label="Add Experience">+ Add</button>',
      [{ label: 'Add Education', required: false, kind: 'buttons' }, { label: 'Add Experience', required: false, kind: 'buttons' }]],
    ['Bootstrap: a see-through file input over its button', '<div><label for="">Resume: <span>*</span></label><div style="position:relative"><input type=file style="opacity:0;width:300px;height:38px"><label>Choose file</label></div></div>',
      [{ label: 'Resume: *', required: true, kind: 'file' }]],
    ['stars and numbers as buttons', '<p>Rate your Python *</p><button type=button>★</button><button type=button>★</button><p>And your Go *</p><button type=button>1</button><button type=button>2</button>',
      [{ label: 'Rate your Python *', required: true, kind: 'buttons' }, { label: 'And your Go *', required: true, kind: 'buttons' }]],
    ['a required label over something that says nothing of itself', '<div><label>Rate us *</label><div tabindex=0 style="width:90px;height:20px"></div></div><div><label>Optional rating</label><div tabindex=0 style="width:90px;height:20px"></div></div>',
      [{ label: 'Rate us *', required: true, kind: 'buttons' }]],
    ['words like a note about the marks that ask all the same', '<p>Do you have the required experience in this field? *</p><button type=button>Yes</button><button type=button>No</button>',
      [{ label: 'Do you have the required experience in this field? *', required: true, kind: 'buttons' }]],
    ['two switches, each by its own name', '<p>Willing to relocate?</p><div><button type=button role=switch aria-checked=false aria-label="In the country">x</button><button type=button role=switch aria-checked=false aria-label="Abroad">x</button></div>',
      [{ label: 'In the country', required: false, kind: 'choice' }, { label: 'Abroad', required: false, kind: 'choice' }]],
    ['plain Yes and No buttons, with no type', '<p>Can you work in Vancouver?</p><button>Yes</button><button>No</button>', [{ label: 'Can you work in Vancouver?', required: false, kind: 'buttons' }]],
    ['drawn radios: one question, by the group\'s name', '<div id=g>Can you travel? *</div><div role=radiogroup aria-labelledby=g aria-required=true><div role=radio aria-checked=false tabindex=0>Yes</div><div role=radio aria-checked=false tabindex=0>No</div></div>',
      [{ label: 'Can you travel? *', required: true, kind: 'choice' }]],
    ['a text box that is no input', '<label id=w>Why us?</label><div contenteditable=true role=textbox aria-labelledby=w style="width:200px;height:40px"></div>', [{ label: 'Why us?', required: false, kind: 'text' }]],
    ['a control with no words at all is still told', '<hr><div role=switch aria-checked=false tabindex=0 style="width:40px;height:20px"></div><span>Open to relocation</span>', [{ label: 'Open to relocation', required: false, kind: 'choice' }]],
    ['two drawn lists side by side are two', '<label id=m>Month</label><button type=button aria-haspopup=listbox aria-labelledby=m>Pick</button><label id=y>Year</label><button type=button aria-haspopup=listbox aria-labelledby=y>Pick</button>',
      [{ label: 'Month', required: false, kind: 'list' }, { label: 'Year', required: false, kind: 'list' }]],
  ])('%s', async (_name, inner, want) => expect((await gapsOf(form(inner))).gaps).toEqual(want));

  it.each([
    ['nothing missed', ''],
    ['a question with a field and a link', '<h3>Cover letter *</h3><textarea></textarea><a href="#">Add a file instead</a>'],
    ['the country list of a listed phone box', '<label for=p>Phone *</label><div><button type=button aria-haspopup=listbox aria-label="Country code: +31">+31</button><div><input id=p type=tel></div></div>'],
    ['a section heading, its help link, and a "?" with a link that is no answer', '<h2>Your details</h2><p><a href="/privacy">Privacy</a></p><p>Not ready to apply yet?</p><a href="/later">Send me a link</a>'],
    ['a trap, hidden from people', '<div aria-hidden=true style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)"><label>Website *</label><div role=textbox contenteditable=true></div></div>'],
    ['a question read, with a link in its words', '<p>Have you read our <a href="/p">privacy policy</a>? *</p><label><input type=radio name=pp>Yes</label><label><input type=radio name=pp>No</label>'],
    ['a note about the marks, then a link', '<p>Required fields *</p><a href="/in">Apply with LinkedIn</a><p>* Required</p><button type=button>Apply with Indeed</button>'],
    ['a label in a column of its own beside its field', '<div><div><label>Work permit? *</label></div><div><label><input type=radio name=wp>Yes</label><label><input type=radio name=wp>No</label></div></div><div><div><label>Name *</label></div><div><label>First<input></label></div></div><div><div><label>Salary *</label></div><p>What do you want to earn?</p><div>EUR <input></div></div>'],
    ['the label of a field that is not shown', '<div><label for=hid>Company *</label><input id=hid style="display:none"></div>'],
    ['a control switched off, one in a closed-off dialog, one in a footer', '<label>State *<input type=month disabled></label><div role=dialog><p>Pick a colour *</p><button type=button>Red</button></div><footer><p>Language *</p><button type=button>English</button></footer>'],
    ['a box of the page that only hides a question by being 1 px', '<div style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)"><input type=month aria-label="Month *"></div>'],
    ['a search box', '<input type=text placeholder="Search jobs" disabled><div role=search><div role=textbox contenteditable=true>x</div></div>'],
    ['a list that is not shown', '<div style="display:none"><label>State *</label><button type=button aria-haspopup=listbox>Pick</button></div>'],
  ])('no gap: %s', async (_name, inner) => expect((await gapsOf(form(inner))).gaps).toEqual([]));

  it('only the form: a newsletter and a cookie box beside it are not asked about', async () => {
    const aside = '<div role=switch aria-checked=false tabindex=0 style="width:40px;height:20px"></div><h3>Cookies *</h3><button>Choose</button>';
    expect((await gapsOf(form('') + aside)).gaps).toEqual([]);
  });

  it('with no form, nothing; outside every form, only around the fields', async () => {
    expect((await gapsOf('<h3>State *</h3><button>Add</button>')).gaps).toEqual([]);
    const loose = `<div>${BASE}${CV}<label id=s>State *</label><div role=combobox tabindex=0 aria-labelledby=s>Pick</div></div><section><label id=c>Cookie choice *</label><div role=combobox tabindex=0 aria-labelledby=c>Pick</div></section>`;
    expect((await gapsOf(loose)).gaps).toEqual([{ label: 'State *', required: true, kind: 'list' }]);
  });

  it('a gap keeps its number from read to read, and loses its mark once it is a field', () =>
    on(form('<label for=t>City *</label><div id=slot><div role=textbox contenteditable=true style="width:90px;height:20px"></div></div>'), async (page) => {
      const a = await readPage(page, cold);
      const b = await readPage(page, { ...cold, nextId: a.nextId });
      expect(b.gaps).toEqual(a.gaps);
      expect(a.gaps).toHaveLength(1);
      await page.evaluate(() => (document.getElementById('slot')!.firstElementChild!.outerHTML = '<input id=t>'));
      const c = await readPage(page, { ...cold, nextId: b.nextId });
      expect([c.gaps, c.fields.map((f) => f.label)]).toEqual([[], ['Full name', 'Email', 'City *', 'CV']]);
      expect(await page.locator('[data-jh-g]').count()).toBe(0);
    }));
});

describe('readPage: what real forms had read wrong (backlog 5)', () => {
  it('bunq: a drawn list is read from the native list behind it', async () => {
    const { fields, gaps } = await gapsOf(form(drawn('q1', 'Where?', ['Oslo', 'Rome']) + drawn('q2', 'Level?', ['Good', 'Fluent'])));
    expect(gaps).toEqual([]);
    expect(fields.filter((f) => f.drawn).map((f) => [f.label, f.kind, f.required, f.options, f.placeholder, f.value])).toEqual([
      ['Where? *', 'select', true, ['Select', 'Oslo', 'Rome'], 'Select', ''],
      ['Level? *', 'select', true, ['Select', 'Good', 'Fluent'], 'Select', ''],
    ]);
  });

  it('a box that is a button with no type would send the form: it is never one to press', async () => {
    const { fields, gaps } = await gapsOf(form(drawn('q1', 'Where?', ['Oslo'], 'button')));
    expect(fields.some((f) => f.drawn)).toBe(false);
    expect(gaps).toEqual([{ label: 'Where? *', required: true, kind: 'list' }]);
  });

  it.each([
    ['a link', '<a href="/x" role=combobox aria-label="Where *">Select</a>'],
    ['two boxes', '<div role=combobox aria-label=A tabindex=0>A</div><div role=combobox aria-label=B tabindex=0>B</div>'],
    ['a box with an input of its own', '<div role=combobox aria-label=A tabindex=0>A</div><input name=other>'],
  ])('a hidden native list beside %s is not read as its list', async (_name, box) => {
    const { fields } = await gapsOf(form(`<div>${box}<select aria-hidden=true tabindex=-1 style="position:absolute;opacity:0;width:0;height:0"><option>Oslo</option></select></div>`));
    expect(fields.some((f) => f.drawn)).toBe(false);
  });

  it('nor is a hidden list the page does not keep out of the way of Tab: it is something else', async () => {
    const { fields } = await gapsOf(form('<div><select name=locale style="display:none"><option>en</option></select><div role=combobox aria-label=Team tabindex=0>Pick</div></div>'));
    expect(fields.some((f) => f.name === 'locale')).toBe(false);
  });

  it('the words of a radio are never the next one\'s, nor the next field\'s', async () => {
    const { fields } = await gapsOf(form('<fieldset><legend>Travel?</legend><span>Yes</span><input type=radio name=a value=Yes><span>No</span><input type=radio name=a value=No></fieldset><label for=ph>Phone</label><input id=ph><span>Remote</span><input type=checkbox name=r value=Remote><label for=x>Town</label><input id=x>'));
    expect(fields.find((f) => f.name === 'a')?.options).toEqual(['Yes', 'No']);
    expect(fields.find((f) => f.name === 'r')?.options).toEqual(['Remote']);
    const next = await gapsOf(form('<input type=checkbox name=r value=Remote><label>Mobile<input></label>'));
    expect(next.fields.find((f) => f.name === 'r')?.options).toEqual(['Remote']);
    const named = await gapsOf(form('<p id=q>Can you travel?</p><input type=radio name=a value=Yes aria-labelledby=q><input type=radio name=a value=No aria-labelledby=q>'));
    expect(named.fields.find((f) => f.name === 'a')?.options).toEqual(['Yes', 'No']);
    // bunq: each see-through radio named by its own words, over a label that reaches only the first.
    const own = await gapsOf(form('<fieldset><legend>Worked here?</legend><div><input type=radio name=b value=true aria-labelledby=y style="opacity:0"><span id=y>Yes</span></div><div><input type=radio name=b value=false aria-labelledby=z style="opacity:0"><span id=z>No</span></div></fieldset>'));
    expect(own.fields.find((f) => f.name === 'b')?.options).toEqual(['Yes', 'No']);
  });

  it('Recruitee: a consent box of 1 px is a question, named by its section and what is agreed to', async () => {
    const { fields } = await gapsOf(form('<fieldset><legend>Legal</legend><div><input type=checkbox required value=false aria-labelledby=t name=c style="position:absolute;width:1px;height:1px;opacity:0"><div id=t><p>I agree to the privacy policy.</p></div></div></fieldset>'));
    expect(fields.find((f) => f.name === 'c')).toMatchObject({ kind: 'checkbox', required: true, label: 'Legal: I agree to the privacy policy.', options: ['I agree to the privacy policy.'] });
    const long = 'I agree that you keep this. '.repeat(20).trim();
    const two = await gapsOf(form(`<fieldset><legend>Legal</legend><div><input type=checkbox required value=false aria-labelledby=t name=c style="position:absolute;width:1px;height:1px;opacity:0"><div id=t><p>${long}</p></div></div></fieldset>`));
    expect(two.fields.find((f) => f.name === 'c')).toMatchObject({ label: 'Legal', options: [long] });
  });

  it('a mark in an element of its own: "* Required" in the label, or a star between the words and the field', async () => {
    const { fields } = await gapsOf(form('<label for=a>City<span>*</span><span>Required</span></label><input id=a><div><span>Street</span><b>*</b><input name=s></div><label for=r>Skills required</label><input id=r>'));
    expect(fields.map((f) => [f.label, f.required])).toEqual([['Full name', true], ['Email', true], ['City * Required', true], ['Street', true], ['Skills required', false], ['CV', false]]);
  });

  it('Manatal: a label that names no field is the question of the one field beside it', async () => {
    const { fields } = await gapsOf(form('<div><label for="">City: <span>*</span></label> <div><input name=a placeholder=City></div></div><div><label for="">Street:</label> <div><input name=b placeholder="Your street"></div></div>'));
    expect(fields.slice(2, 4).map((f) => [f.label, f.required])).toEqual([['City: *', true], ['Street:', false]]);
  });

  it('Personio: a mark on the group makes each of its fields required', async () => {
    const { fields } = await gapsOf(form('<div role=group aria-labelledby=g><p id=g>Address*</p><label>Street<input></label><label>Town<input></label></div>'));
    expect(fields.slice(2, 4).map((f) => [f.label, f.required])).toEqual([['Street', true], ['Town', true]]);
    const two = await gapsOf(form('<div role=group aria-label="Address*"><label>Street<input></label><label>Flat (optional)<input></label></div><div role=group aria-label="Required fields are marked with *"><label>Nickname<input></label></div>'));
    expect(two.fields.slice(2, 5).map((f) => [f.label, f.required])).toEqual([['Street', true], ['Flat (optional)', false], ['Nickname', false]]);
  });

  it('Breezy: a lone box with no label is named by the text after it, not "on"', async () => {
    const { fields } = await gapsOf(form('<ul><li><input type=checkbox name=sms><span>Send me texts.</span></li></ul>'));
    expect(fields.find((f) => f.name === 'sms')?.label).toBe('Send me texts.');
    const two = await gapsOf(form('<div><input type=checkbox name=t value=checked> <span>I agree to the <a href="/t">terms</a></span></div>'));
    expect(two.fields.find((f) => f.name === 't')?.label).toBe('I agree to the terms');
  });
});

// Backlog 306: Rippling draws its required star with CSS on an empty element after the question, so no text says it.
describe('readPage: a CSS star on a drawn radiogroup (backlog 306)', () => {
  const STAR = '<style>.st::after{content:"*"}</style>';
  const group = (id: string, words = ['Yes', 'No']) =>
    `<div role=radiogroup aria-labelledby=${id}>${words.map((w) => `<div role=radio tabindex=0 aria-checked=false aria-label="${w}" style="height:24px">${w}</div>`).join('')}</div>`;

  it('an empty element after the question that draws a star makes the gap required', async () => {
    const { gaps } = await gapsOf(form(`${STAR}<p id=q>Do you have 10 years of experience? <span class=st></span></p>${group('q')}`));
    expect(gaps).toEqual([{ label: 'Do you have 10 years of experience?', required: true, kind: 'choice' }]);
  });

  it('a star drawn with ::before counts too', async () => {
    const { gaps } = await gapsOf(form('<style>.st::before{content:"✱"}</style><p id=q>Have you worked with leadership? <span class=st></span></p>' + group('q')));
    expect(gaps).toEqual([{ label: 'Have you worked with leadership?', required: true, kind: 'choice' }]);
  });

  it('the question without a star is not required', async () => {
    const { gaps } = await gapsOf(form(`<p id=q>Have you worked with leadership? </p>${group('q')}`));
    expect(gaps).toEqual([{ label: 'Have you worked with leadership?', required: false, kind: 'choice' }]);
  });

  it('a star that belongs to the next question is not this one\'s', async () => {
    const { gaps } = await gapsOf(form(
      `${STAR}<p id=q1>Do you have experience? </p>${group('q1')}<p id=q2>Have you worked with leadership? <span class=st></span></p>${group('q2')}`,
    ));
    expect(gaps).toEqual([
      { label: 'Do you have experience?', required: false, kind: 'choice' },
      { label: 'Have you worked with leadership?', required: true, kind: 'choice' },
    ]);
  });

  it('a star on a question that is no radiogroup is not read by this rule', async () => {
    // A Yes/No button pair with a CSS star: not a radiogroup, so the star rule does not mark it required.
    const { gaps } = await gapsOf(form(`${STAR}<p>Can you travel? <span class=st></span></p><button type=button>Yes</button><button type=button>No</button>`));
    expect(gaps).toEqual([{ label: 'Can you travel?', required: false, kind: 'buttons' }]);
  });
});

describe('readPage: a read-only list box is a question to press, not words (backlog 301)', () => {
  /** Workable's "Notice period / availability": the real attributes, its site ids removed. */
  const BOX =
    '<span id="nl">Notice period / availability</span>' +
    '<input id="nb" role=combobox aria-haspopup=listbox aria-expanded=false aria-owns=nl-list aria-controls=nl-list aria-autocomplete=list aria-labelledby=nl placeholder="Select an option…" type=text readonly>';
  const readOf = async (inner: string, label: string) => {
    const out = { gaps: [] as object[], kind: null as string | null };
    await on(form(inner), async (page) => {
      const r = await readPage(page, cold);
      out.gaps = r.gaps.map(({ label, required, kind }) => ({ label, required, kind }));
      out.kind = r.fields.find((f) => f.label === label)?.kind ?? null;
    });
    return out;
  };

  it('the full shape is no field and one list gap, named and not required', async () => {
    const { gaps, fields } = await gapsOf(form(BOX));
    expect(gaps).toEqual([{ label: 'Notice period / availability', required: false, kind: 'list' }]);
    expect(fields.some((f) => f.label === 'Notice period / availability')).toBe(false);
  });

  it('a required mark on it makes the gap required', async () => {
    const { gaps } = await gapsOf(form(BOX.replace('type=text', 'type=text aria-required=true')));
    expect(gaps).toEqual([{ label: 'Notice period / availability', required: true, kind: 'list' }]);
  });

  it.each([
    ['its name beside it', BOX],
    ['a label with a required mark', '<label for=nb>Notice period *</label>' + BOX.replace(' aria-labelledby=nl', '').replace(/<span.*?<\/span>/, '')],
    ['a question, and a link after it', BOX.replace('availability<', 'availability?<') + '<a href="#x">Choose another</a>'],
  ])('a value already chosen is read with it, and asks nothing: %s', async (_name, box) => {
    await on(form(box.replace('type=text', 'type=text value="1 week"')), async (page) => {
      const r = await readPage(page, cold);
      expect(r.gaps).toEqual([]);
      expect(r.fields.filter((f) => f.label.startsWith('Notice period')).map((f) => [f.kind, f.value])).toEqual([['text', '1 week']]);
    });
  });

  it.each<[string, string, string, string | null]>([
    ['the same without readonly', BOX.replace(' readonly', ''), 'Notice period / availability', 'text'],
    ['the same without aria-haspopup', BOX.replace(' aria-haspopup=listbox', ''), 'Notice period / availability', 'text'],
    ['the same without role', BOX.replace('role=combobox ', ''), 'Notice period / availability', 'text'],
    ['aria-haspopup=dialog', BOX.replace('aria-haspopup=listbox', 'aria-haspopup=dialog'), 'Notice period / availability', 'text'],
    ['a read-only date box with no role', '<label for="d">Start date</label><input id="d" type=date readonly>', 'Start date', 'date'],
    ["Ashby's typeahead", '<div data-field-path=q-ta><label for="ta">Select your country</label><div><input id="ta" role=combobox aria-autocomplete=list aria-expanded=false placeholder="Start typing..."></div></div>', 'Select your country', 'combobox'],
    ["react-select's box", rsBox({ id: 'country', label: 'Country', options: ['Canada', 'Chile'] }), 'Country', 'combobox'],
  ])('reads as today: %s', async (_name, inner, label, kind) => {
    const { gaps, kind: read } = await readOf(inner, label);
    expect(gaps).toEqual([]);
    expect(read).toBe(kind);
  });
});
