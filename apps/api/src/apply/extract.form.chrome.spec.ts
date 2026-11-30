// readPage: which page is the application form (formSeen), its Apply controls, and the required custom controls it cannot
// read (unread). Real headless Chrome behind port 0; the pages are the reviewers' ATS shapes and fixtures.
import { describe, expect, it } from 'vitest';
import { readPage } from './extract';
import { ATS_PAGES } from './test/ats-pages';
import { cold, form, on, withGated } from './test/forms';

const T = 30_000;
const unknown = { formKnown: false, written: {}, nextId: 1 };
const post = (inner: string, button = 'Submit') => `<form method=post>${inner}<button type=submit>${button}</button></form>`;
const SEEN = new Set([
  '/gh/apply', '/lever/apply', '/wd/apply', '/wd/s2', '/js/apply', '/ashby/application', '/co2/apply', '/x/radio/apply',
  '/x/file/apply', '/x/sec/apply', '/x/clone/apply', '/sr/frame', '/co/apply',
]);

describe('Apply controls', () => {
  it('Apply with LinkedIn and Apply filters are no Apply control; Apply now is, and an exact Apply ranks before Easy Apply', () =>
    on('<a href=#a>Apply with LinkedIn</a> <button>Apply filters</button> <button>Apply coupon</button> <a href=#b>Easy Apply</a> <a href=#c>Apply now</a>', async (page) => {
      expect((await readPage(page, cold)).apply.map((c) => c.text)).toEqual(['Apply now', 'Easy Apply']);
    }), T);
  it('a page with only Apply with LinkedIn has none', () =>
    on('<a href=#a>Apply with LinkedIn</a><a href=#b>Apply using Google</a>', async (page) => {
      expect((await readPage(page, cold)).apply).toEqual([]);
    }), T);
});

describe('a form with no email or file input', () => {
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

describe('three fields and a button are not enough', () => {
  const NOT_FORMS: [string, string][] = [
    ['a job search', post('<label for=k>Keywords</label><input id=k name=k><label for=l>Location</label><input id=l name=l><label for=r>Remote</label><input id=r name=r>', 'Find jobs')],
    ['a job alert', post('<label for=t>Job title</label><input id=t name=t><label for=l>Location</label><input id=l name=l><label for=f>Frequency</label><input id=f name=f>', 'Continue')],
    ['a footer signup', post('<label for=c>Company</label><input id=c name=c><label for=r>Role</label><input id=r name=r><label for=y>Country</label><input id=y name=y>', 'Next')],
    ['loose inputs and Continue', '<label for=k>Keywords</label><input id=k name=k><label for=l>Where</label><input id=l name=l><label for=r>Radius</label><input id=r name=r><button type=button>Continue</button>'],
    ['a name, phone and SSN form beside an Apply button', '<button type=button>Apply now</button>' + post('<label for=n>Full name</label><input id=n name=n><label for=p>Phone</label><input id=p name=p><label for=s>SSN</label><input id=s name=s>')],
    ['name, phone and SSN with a button that is no forward word', post('<label for=n>Full name</label><input id=n name=n><label for=p>Phone</label><input id=p name=p><label for=s>SSN</label><input id=s name=s>', 'Sign up')],
  ];
  for (const [what, html] of NOT_FORMS)
    it(`${what}: not the application form`, () => on(html, async (page) => expect((await readPage(page, unknown)).formSeen).toBe(false)), T);
  it('an Apply control is still found on the search page', () =>
    on('<button type=button>Apply</button>' + NOT_FORMS[0][1], async (page) => {
      const r = await readPage(page, unknown);
      expect([r.formSeen, r.apply.length]).toEqual([false, 1]);
    }), T);
});

describe('formSeen of every ATS-shaped page, read cold', () => {
  it('matches the table', () =>
    withGated(
      Object.fromEntries(Object.entries(ATS_PAGES).map(([p, html]) => [p, { html }])),
      {},
      async (f, { page }) => {
        const got: Record<string, boolean> = {};
        for (const p of Object.keys(ATS_PAGES)) {
          await page.goto(f.url(p));
          got[p] = (await readPage(page, unknown)).formSeen;
        }
        expect(got).toEqual(Object.fromEntries(Object.keys(ATS_PAGES).map((p) => [p, SEEN.has(p)])));
      },
    ), 60_000);
});

describe('a newsletter or sign-up is never the form', () => {
  const A = '<button type=button>Apply now</button><h1>Engineer</h1><p>Description</p>';
  const NE_FORM = (button: string, wrap = (s: string) => s) =>
    wrap(`<form method=post action=/n><label for=n>First name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email><button type=submit>${button}</button></form>`);
  const NOT_FORMS: [string, string][] = [
    ['a footer newsletter beside Apply', A + NE_FORM('Subscribe', (s) => `<footer>${s}</footer>`)],
    ['a newsletter outside any footer, Subscribe', A + NE_FORM('Subscribe')],
    ['a talent network, Join', A + NE_FORM('Join')],
    ['a sign-up, no Apply control on the page', NE_FORM('Sign up')],
    ['a notify form', NE_FORM('Notify me')],
    ['updates', NE_FORM('Get updates')],
    ['a job alert', NE_FORM('Create alert')],
    ['a name and email form in a nav', NE_FORM('Send', (s) => `<nav>${s}</nav>`)],
    ['a name and email form in a header', NE_FORM('Send', (s) => `<header>${s}</header>`)],
    ['a name and email form in role=contentinfo', NE_FORM('Send', (s) => `<div role=contentinfo>${s}</div>`)],
    ['a name and email form in role=navigation', NE_FORM('Send', (s) => `<div role=navigation>${s}</div>`)],
    ['a name and email contact form beside Apply', A + NE_FORM('Send')],
  ];
  for (const [what, html] of NOT_FORMS)
    it(`${what}: not the form`, () => on(html, async (page) => expect((await readPage(page, unknown)).formSeen).toBe(false)), T);

  it('the Apply control is still found beside the footer newsletter', () =>
    on(NOT_FORMS[0][1], async (page) => expect((await readPage(page, unknown)).apply).toHaveLength(1)), T);

  const FORMS: [string, string][] = [
    ['name, email and a file beside Apply', A + '<form method=post><label for=n>Full name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email><label for=r>Resume</label><input id=r type=file name=r><button type=submit>Continue</button></form>'],
    ['first name, last name, phone and email, no Apply on the page', '<form method=post><label for=f>First name</label><input id=f><label for=l>Last name</label><input id=l><label for=p>Phone</label><input id=p><label for=e>Email</label><input id=e type=email><button>Continue</button></form>'],
    ['a name and email form with no Apply control', NE_FORM('Continue')],
    ['name, email and phone beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f><label for=e>Email</label><input id=e type=email><label for=p>Phone</label><input id=p><button>Continue</button></form>'],
  ];
  for (const [what, html] of FORMS)
    it(`${what}: the form`, () => on(html, async (page) => expect((await readPage(page, unknown)).formSeen).toBe(true)), T);
});

describe('only a newsletter is skipped: a real form is read wherever it sits', () => {
  const FILE = '<label for=r>Resume</label><input id=r type=file name=r>';
  const NE2 = '<label for=n>Full name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email>';
  const pg = (inner: string, button = 'Submit application') => `<form method=post>${NE2}${FILE}${inner}<button type=submit>${button}</button></form>`;
  const READ: [string, string][] = [
    ['a form inside <header>', `<header>${pg('')}</header>`],
    ['a form inside <nav>', `<nav>${pg('')}</nav>`],
    ['a form inside role=navigation', `<div role=navigation>${pg('')}</div>`],
    ['Submit "Join our team"', pg('', 'Join our team')],
    ['Submit "Sign up and apply"', pg('', 'Sign up and apply')],
    ['a "Create alert" link inside the form', pg('<a href=/alerts>Create alert</a>')],
    ['no form, loose fields, a footer Subscribe button', `<footer><button type=button>Subscribe</button></footer>${NE2}${FILE}<button type=button>Submit application</button>`],
  ];
  for (const [what, html] of READ)
    it(`${what}: the form is read`, () => on(html, async (page) => expect((await readPage(page, unknown)).formSeen).toBe(true)), T);
});

describe('custom controls that are not read', () => {
  // Ashby: a Yes/No button pair beside a hidden input.
  const ashby = '<div><label for=q9>Are you authorized to work in the United States?</label><div id=q9 class=yesno><button type=button>Yes</button><button type=button>No</button></div><input type=hidden name=q9 required></div>';
  it('an Ashby Yes/No button pair is listed as unread, by its label', () =>
    on(form('<label for=n>Name</label><input id=n name=n>' + ashby), async (page) => {
      const r = await readPage(page, cold);
      expect(r.fields.map((f) => f.label)).toEqual(['Name']);
      expect(r.unread).toEqual(['Are you authorized to work in the United States?']);
    }), T);
  it('a required radiogroup with no readable input is unread', () =>
    on(form('<label for=n>Name</label><input id=n name=n><div role=radiogroup aria-required=true aria-label="Remote only?"><div role=radio aria-checked=false>Yes</div><div role=radio aria-checked=false>No</div></div>'), async (page) => {
      expect((await readPage(page, cold)).unread).toEqual(['Remote only?']);
    }), T);
  it('a page the agent reads whole has no unread control', () =>
    on(form('<label for=n>Name</label><input id=n name=n required><fieldset><legend>Pick</legend><label><input type=radio name=p value=a required>A</label><label><input type=radio name=p value=b>B</label></fieldset>'), async (page) => {
      expect((await readPage(page, cold)).unread).toEqual([]);
    }), T);
});

describe('required custom controls that are not read', () => {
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
});
