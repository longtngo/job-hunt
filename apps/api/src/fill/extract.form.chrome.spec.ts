// readPage: which page is the application form (formSeen), its Apply controls, and the required custom controls it cannot
// read (unread). Real headless Chrome behind port 0; the pages are the reviewers' ATS shapes and fixtures.
import { describe, expect, it } from 'vitest';
import { atSignInWall, pressesSend, readPage } from './extract';
import { ATS_PAGES } from './test/ats-pages';
import { cold, form, NE, on, withGated } from './test/forms';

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
    ['company, city and a consent box naming an address and phone, with Next', post('<label for=c>Company</label><input id=c name=c><label for=y>City</label><input id=y name=y><div><label>We may contact you at your address and phone number.</label><label><input type=checkbox name=k>I agree</label></div>', 'Next')],
    // A consent box's question naming email stands in for no email field.
    ['a full name and a consent box saying it will email you, with Next', post('<label for=n>Full name</label><input id=n name=n><div><label>We will email you about roles.</label><label><input type=checkbox name=k>I agree</label></div>', 'Next')],
    // A group with no text of its own counts by the label main gave it (here none), as on main.
    ['company, city and a radio group nested under a "Mobile phone" label, with Next', post('<label for=c>Company</label><input id=c name=c><label for=y>City</label><input id=y name=y><div><label>Mobile phone</label><div><div><div><label><input type=radio name=m value=s>SMS</label></div><div><label><input type=radio name=m value=c>Call</label></div></div></div></div>', 'Next')],
    // A text field whose text before it is already a lone box's option text takes no name from it, as on main.
    ['company, a lone box under "Contact" reading "Mobile phone", and an unnamed field after "Mobile phone", with Next', post('<label for=c>Company</label><input id=c name=c><div><label>Contact</label><label><input type=checkbox name=k>Mobile phone</label></div><div><span>Mobile phone</span><input name=z></div>', 'Next')],
    // A group with no text of its own is no email field, as on main.
    ['full name and a Yes/No group nested under an "Email updates" label, with Next', post('<label for=n>Full name</label><input id=n name=n><div><label>Email updates</label><div><div><div><label><input type=radio name=m value=s>Yes</label></div><div><label><input type=radio name=m value=c>No</label></div></div></div></div>', 'Next')],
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
    // A consent paragraph naming an email address and a phone number is no personal detail of its own.
    ['a talent community form with a consent box beside Apply', A + `<form method=post action=/n><label for=n>First name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email><div><label>We will contact you at your email address and phone number about future roles.</label><label><input type=checkbox name=c>I agree</label></div><button type=submit>Send</button></form>`],
    ['first name, last name, phone and a consent box naming email beside Apply', A + `<form method=post><label for=f>First name</label><input id=f name=f><label for=l>Last name</label><input id=l name=l><label for=p>Phone</label><input id=p name=p><div><label>We will email you about future roles.</label><label><input type=checkbox name=c>I agree</label></div><button type=submit>Continue</button></form>`],
    // A checkbox group counts by its question, as on main: contact options naming email and a phone are no details.
    // A lone box under a "Consent" legend counts by the legend, not by the "mobile phone" in its option, as on main.
    ['full name, email and a "Consent" legend over one "Text me at my mobile phone" box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><fieldset><legend>Consent</legend><label><input type=checkbox name=m>Text me at my mobile phone</label></fieldset><button type=submit>Submit</button></form>'],
    // An unlabelled lone box reads as its value ("on"), as on main: the text before it is not its label.
    ['full name, email and "Text me at my mobile phone" before an unlabelled box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><span>Text me at my mobile phone</span><input type=checkbox name=m></div><button type=submit>Submit</button></form>'],
    // A radio counts by its label as main read it: a lone "Yes" radio is no phone, whatever question sits above it.
    ['full name, email and a lone "Yes" radio under a "Mobile phone" label beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><label>Mobile phone</label><label><input type=radio name=m value=y>Yes</label></div><button type=submit>Submit</button></form>'],
    ['full name, email and a radio group under an Ashby "Mobile phone" title over "How may we reach you?" beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div data-field-path=mq><label for=mq>Mobile phone</label><p>How may we reach you?</p><div><label><input type=radio name=m value=s>SMS</label><label><input type=radio name=m value=c>Call</label></div></div><button type=submit>Submit</button></form>'],
    ['full name, email and a contact-preference checkbox group beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><p>How should we contact you?</p><label><input type=checkbox name=cp value=e>Email</label><label><input type=checkbox name=cp value=m>Mobile phone</label><label><input type=checkbox name=cp value=p>Post</label></div><button type=submit>Continue</button></form>'],
    // A group with no text of its own counts by the label main gave it (here none), as on main.
    ['full name, email and a radio group nested under a "Mobile phone" label beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><label>Mobile phone</label><div><div><div><label><input type=radio name=m value=s>SMS</label></div><div><label><input type=radio name=m value=c>Call</label></div></div></div></div><button type=submit>Submit</button></form>'],
    ['full name, email and a checkbox group nested under a "Mobile phone" label beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><label>Mobile phone</label><div><div><div><label><input type=checkbox name=m value=s>SMS</label></div><div><label><input type=checkbox name=m value=c>Call</label></div></div></div></div><button type=submit>Submit</button></form>'],
    ['full name, email and a radio group nested under an Ashby "Mobile phone" title beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div data-field-path=mq><label for=mq>Mobile phone</label><div><div><div><label><input type=radio name=m value=s>SMS</label></div><div><label><input type=radio name=m value=c>Call</label></div></div></div></div><button type=submit>Submit</button></form>'],
    ['full name, phone and a radio group nested under an "Email updates" label beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=p>Phone</label><input id=p name=p><div><label>Email updates</label><div><div><div><label><input type=radio name=m value=s>Yes</label></div><div><label><input type=radio name=m value=c>No</label></div></div></div></div><button type=submit>Submit</button></form>'],
    ['full name, phone, city and a Yes/No group nested under an "Email updates" label beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=p>Phone</label><input id=p name=p><label for=c>City</label><input id=c name=c><div><label>Email updates</label><div><div><div><label><input type=radio name=m value=s>Yes</label></div><div><label><input type=radio name=m value=c>No</label></div></div></div></div><button type=submit>Submit</button></form>'],
    // Outside Ashby's question container an orphan "Phone" label over a text field names nothing, as on main.
    ['full name, email and an orphan "Phone" label over a text field beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><label>Phone</label><div><input name=p placeholder="Start typing"></div></div><button type=submit>Submit</button></form>'],
    ['a contact form with labels naming nothing over div-wrapped fields, beside Apply', A + '<form method=post><div><label>Full name</label><div><input name=n></div></div><div><label>Email</label><div><input name=e type=email></div></div><div><label>Message</label><div><textarea name=m></textarea></div></div><button type=submit>Send</button></form>'],
    // A group's first option text another field already took names no phone, as on main.
    ['a "Mobile phone" field outside the form, then full name, email and a group whose first option reads "Mobile phone" before its input, beside Apply', A + '<div><label for=x>Mobile phone</label><input id=x name=x></div><form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><div><div><label>Mobile phone<input type=radio name=m value=s></label></div><div><label>Home line<input type=radio name=m value=c></label></div></div></div><button type=submit>Submit</button></form>'],
  ];
  for (const [what, html] of NOT_FORMS)
    it(`${what}: not the form`, () => on(html, async (page) => expect((await readPage(page, unknown)).formSeen).toBe(false)), T);

  it('the Apply control is still found beside the footer newsletter', () =>
    on(NOT_FORMS[0][1], async (page) => expect((await readPage(page, unknown)).apply).toHaveLength(1)), T);

  const FORMS: [string, string][] = [
    ['name, email and a file beside Apply', A + '<form method=post><label for=n>Full name</label><input id=n name=n><label for=e>Email</label><input id=e name=e type=email><label for=r>Resume</label><input id=r type=file name=r><button type=submit>Continue</button></form>'],
    ['first name, last name, phone and email, no Apply on the page', '<form method=post><label for=f>First name</label><input id=f><label for=l>Last name</label><input id=l><label for=p>Phone</label><input id=p><label for=e>Email</label><input id=e type=email><button>Continue</button></form>'],
    ['a name and email form with no Apply control', NE_FORM('Continue')],
    // A checkbox counts as a personal detail by its own option text.
    ['full name, email and a "text me at my mobile phone" box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f><label for=e>Email</label><input id=e type=email><label><input type=checkbox name=s>Text me at my mobile phone</label><button>Continue</button></form>'],
    ['street address, company and an "SMS to my mobile phone" box, Next, no Apply on the page', '<form method=post><label for=a>Street address</label><input id=a name=a><label for=c>Company</label><input id=c name=c><label><input type=checkbox name=s>SMS to my mobile phone</label><button>Next</button></form>'],
    // A lone checkbox under its own legend or group label counts by that question, as on main.
    ['full name, email and a "Mobile phone" legend over one "Yes, you may text me" box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><fieldset><legend>Mobile phone</legend><label><input type=checkbox name=m>Yes, you may text me</label></fieldset><button type=submit>Submit</button></form>'],
    ['full name, email and a "Cell phone updates" group over one "Yes" box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div role=group aria-labelledby=g2><span id=g2>Cell phone updates</span><label><input type=checkbox name=m>Yes</label></div><button type=submit>Submit</button></form>'],
    ['company, address and a "City alerts" legend over one box, Next, no Apply on the page', '<form method=post><label for=c>Company</label><input id=c name=c><label for=a>Address</label><input id=a name=a><fieldset><legend>City alerts</legend><label><input type=checkbox name=k>Yes</label></fieldset><button type=submit>Next</button></form>'],
    ['full name, email and a "SMS updates to my mobile phone" legend over one "Yes" box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><fieldset><legend>SMS updates to my mobile phone</legend><label><input type=checkbox name=m>Yes</label></fieldset><button type=submit>Submit</button></form>'],
    ['full name, email and a "SMS to my mobile phone" group over one "Yes" box beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div role=group aria-labelledby=g3><span id=g3>SMS to my mobile phone</span><label><input type=checkbox name=m>Yes</label></div><button type=submit>Submit</button></form>'],
    // A phone field named by its aria-label alone still counts.
    ['full name, email and a phone named by aria-label beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><input name=p aria-label="Mobile phone"><button type=submit>Submit</button></form>'],
    // A text field named only by Ashby's "Phone" title over it is a phone (main read it by its placeholder).
    ['full name, email and an Ashby "Phone" title over a text field beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div data-field-path=pq><label for=pq>Phone</label><div><input name=p placeholder="Start typing"></div></div><button type=submit>Submit</button></form>'],
    // A radio group with no text of its own counts by its title, as on main.
    ['a radio group titled "Mobile phone", then full name and email, beside Apply', A + '<form method=post><div><input type=radio name=m value=a title="Mobile phone"><input type=radio name=m value=b title="Mobile phone"></div><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><button type=submit>Submit</button></form>'],
    // A group whose only text is its first option's, before the input, counts by that text, as on main.
    ['a radio group whose first option reads "Mobile phone" before its input, then full name and email, beside Apply', A + '<form method=post><div><div><label>Mobile phone<input type=radio name=m value=s></label></div><div><label>Home line<input type=radio name=m value=c></label></div></div><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><button type=submit>Submit</button></form>'],
    // The same under an orphan "Contact" label: the option text, as main read it, not the orphan question.
    ['full name, email and a "Contact" label over a group whose first option reads "Mobile phone" before its input, beside Apply', A + '<form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><label>Contact</label><div><div><div><label>Mobile phone<input type=radio name=m value=s></label></div><div><label>Home line<input type=radio name=m value=c></label></div></div></div></div><button type=submit>Submit</button></form>'],
    // A footer form is no newsletter for a group whose only email word is the orphan question over it, as on main.
    ['full name, email and a Yes/No group nested under an "Email updates" label, in a footer', '<footer><form method=post><label for=f>Full name</label><input id=f name=f><label for=e>Email</label><input id=e name=e type=email><div><label>Email updates</label><div><div><div><label><input type=radio name=m value=s>Yes</label></div><div><label><input type=radio name=m value=c>No</label></div></div></div></div><button type=submit>Submit</button></form></footer>'],
    // A lone box that invites email is an email field, as on main (every form check reads main's text).
    ['full name and a lone "Email me about future roles" box, Next, no Apply on the page', '<form method=post><label for=f>Full name</label><input id=f name=f><label><input type=checkbox name=m>Email me about future roles</label><button type=submit>Next</button></form>'],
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

describe('a page with smooth scrolling', () => {
  const PAGE = `<style>html{scroll-behavior:smooth}</style><div style="height:3000px"></div>${post(
    '<label for=n>Name</label><input id=n name=n required><label for=e>Email</label><input id=e name=e type=email required><label for=r>Resume</label><input id=r name=r type=file>',
    'Submit application',
  )}`;
  for (const formKnown of [false, true])
    it(`reads the form below the fold (formKnown ${formKnown})`, () =>
      on(PAGE, async (page) => {
        const r = await readPage(page, { ...unknown, formKnown });
        expect([r.formSeen, r.fields.map((f) => f.label)]).toEqual([true, ['Name', 'Email', 'Resume']]);
      }), T);
});

describe('a GET form that is the application (script-submitted)', () => {
  const GET = `<form method="get" id="application-form"><label for=n>Name</label><input id=n name=n><label for=e>Email</label><input id=e name=e aria-required="true"><label for=r>Resume</label><input id=r name=r type=file required><button type=submit>Submit application</button></form>`;
  it('is read warm, with its own submit as the forward control, beside an Apply button above it', () =>
    on(`<button type=button>Apply</button>${GET}`, async (page) => {
      const r = await readPage(page, cold);
      expect([r.formSeen, r.fields.map((f) => f.label), r.forward?.text]).toEqual([true, ['Name', 'Email', 'Resume'], 'Submit application']);
    }), T);
  const POST = post('<label for=pn>Name</label><input id=pn name=pn><label for=pe>Email</label><input id=pe name=pe type=email>', 'Submit application');
  const warm = (html: string, expected: string[]) =>
    on(html, async (page) => {
      const r = await readPage(page, cold);
      expect([r.fields.map((f) => f.label), r.forward?.text]).toEqual([expected, 'Submit application']);
    });
  const get = (inner: string, button: string) => `<form method=get>${inner}<button type=submit>${button}</button></form>`;
  const PF = ['Name', 'Email'];
  it('a GET search box beside a POST application form: the POST form', () =>
    warm(get('<label for=q>Search jobs</label><input id=q name=q>', 'Search') + POST, PF), T);
  it('a GET form of selects only stays dropped', () =>
    warm(get('<label for=s>Sort</label><select id=s name=s><option>a</option><option>b</option></select>', 'Sort') + POST, PF), T);
  it('a required two-field job search before the POST form loses', () =>
    warm(get('<label for=k>Keywords</label><input id=k name=k required><label for=l>Location</label><input id=l name=l required>', 'Find jobs') + POST, PF), T);
  it('a filter with a required radio pair before the POST form loses', () =>
    warm(get('<fieldset><legend>Type</legend><label><input type=radio name=t value=a required>Full</label><label><input type=radio name=t value=b required>Part</label></fieldset>', 'Filter') + POST, PF), T);
  it('an alert form with two aria-required fields before the POST form loses', () =>
    warm(get('<label for=a>Title</label><input id=a name=a aria-required=true><label for=b>Frequency</label><input id=b name=b aria-required=true>', 'Create alert') + POST, PF), T);
  it('a role=search form with two required fields is dropped, even alone', () =>
    on(`<form method=get role=search><label for=k>Name</label><input id=k name=k required><label for=l>Resume</label><input id=l name=l type=file required><button type=submit>Submit application</button></form>`, async (page) => {
      expect((await readPage(page, cold)).fields).toEqual([]);
    }), T);
  it('two aria-required fields and no file input are not enough, alone (control)', () =>
    on(get('<label for=a>Name</label><input id=a name=a aria-required=true><label for=b>Email</label><input id=b name=b aria-required=true>', 'Submit application'), async (page) => {
      expect((await readPage(page, cold)).fields).toEqual([]);
    }), T);
  it('a file input and two aria-required fields (one the file) are an application, alone', () =>
    on(get('<label for=a>Name</label><input id=a name=a aria-required=true><label for=b>Resume</label><input id=b name=b type=file aria-required=true>', 'Submit application'), async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => f.label)).toEqual(['Name', 'Resume']);
    }), T);
  it('a file input with one required element is not enough, alone', () =>
    on(get('<label for=a>Name</label><input id=a name=a><label for=b>Resume</label><input id=b name=b type=file required>', 'Submit application'), async (page) => {
      expect((await readPage(page, cold)).fields).toEqual([]);
    }), T);
  const SEARCH = get('<label for=k>Keywords</label><input id=k name=k required><label for=l>Location</label><input id=l name=l required>', 'Find jobs');
  // Greenhouse-shaped: file input plus two required, so the shape rule spares it. It is tried right after the first non-GET form with a field.
  const APP = get('<label for=an>Name</label><input id=an name=an required><label for=ae>Email</label><input id=ae name=ae type=email required><label for=ac>CV</label><input id=ac name=ac type=file>', 'Submit application');
  const REVIEW = '<form method=post><button type=submit>Submit application</button></form>';
  const STEP = '<form method=post><label for=g>Gender</label><select id=g name=g><option>a</option><option>b</option></select><label for=v>Veteran</label><select id=v name=v><option>a</option><option>b</option></select><button type=submit>Continue</button></form>';
  const LOOSE = '<label for=ln>Loose name</label><input id=ln name=ln><label for=le>Loose email</label><input id=le name=le type=email>';
  const APPF = ['Name', 'Email', 'CV'];
  const labels = (html: string, want: string[]) => on(html, async (page) => expect((await readPage(page, cold)).fields.map((f) => f.label)).toEqual(want));
  it('a spared GET form beats a fieldless POST review step', () => labels(REVIEW + APP, APPF), T);
  it('a spared GET form beats a selects-only POST step', () => labels(STEP + APP, APPF), T);
  it('a spared GET form beats loose fields', () => labels(LOOSE + APP, APPF), T);
  it('a spared GET form beats a POST language picker with Go', () =>
    labels('<form method=post><label for=lg>Language</label><select id=lg name=lg><option>en</option><option>fr</option></select><button type=submit>Go</button></form>' + APP, APPF), T);
  it('a spared GET form beats a loose Accept cookies checkbox', () =>
    labels('<label><input type=checkbox name=ck>Accept cookies</label>' + APP, APPF), T);
  it('a spared GET application beats a POST footer newsletter after it', () =>
    labels(APP + '<footer><form method=post><label for=nf>First name</label><input id=nf name=nf><label for=ne>Email</label><input id=ne name=ne type=email><button type=submit>Subscribe</button></form></footer>', APPF), T);
  it('a plain GET job search (two required, no file) above a review step, a selects-only step or loose fields loses: it is dropped', async () => {
    await on(SEARCH + REVIEW, async (page) => expect((await readPage(page, cold)).fields).toEqual([]));
    await labels(SEARCH + STEP, ['Gender', 'Veteran']);
    await labels(SEARCH + LOOSE, ['Loose name', 'Loose email']);
  }, T);
  it('a thank-you page with a required GET job search reads no fields', () =>
    on('<p>Thank you! Your application has been received.</p>' + SEARCH, async (page) => {
      expect((await readPage(page, cold)).fields).toEqual([]);
    }), T);
  const TY = '<p>Thank you! Your application has been received.</p>';
  const FILE = '<label for=tr>Resume</label><input id=tr name=tr type=file>';
  const talent = (q: string) => on(TY + get(FILE + q, 'Join'), async (page) => expect((await readPage(page, cold)).fields).toEqual([]));
  it('a talent form with one question counted twice reads no fields: required input in an aria-required wrapper, one required radio pair, two hidden required inputs', async () => {
    await talent('<div aria-required=true><label for=tn>Name</label><input id=tn name=tn required></div>');
    await talent('<fieldset><legend>Pick</legend><label><input type=radio name=t value=a required>A</label><label><input type=radio name=t value=b required>B</label></fieldset>');
    await talent('<label for=tn>Name</label><input id=tn name=tn required><input type=hidden name=h1 required><input type=hidden name=h2 required>');
  }, T);
  it('a talent form with one Greenhouse dropdown (combobox plus its aria-hidden required helper) or one fieldset of unnamed required boxes reads no fields', async () => {
    await talent('<label for=co>Country</label><div><input id=co role=combobox aria-required=true aria-autocomplete=list></div><input required tabindex=-1 aria-hidden=true class=requiredInput style="opacity:0;height:1px">');
    await talent('<fieldset><legend>Pick</legend><label><input type=checkbox required>A</label><label><input type=checkbox required>B</label></fieldset>');
  }, T);
  it('two questions are an application whatever their markup: a text field plus a wrapper-only aria-required group; aria-required="TRUE"', async () => {
    await labels(get(FILE + '<label for=an>Name</label><input id=an name=an required><div role=group aria-required=true aria-label=Pick><button type=button>A</button><button type=button>B</button></div>', 'Apply now'), ['Resume', 'Name']);
    await labels(get(FILE + '<label for=an>Name</label><input id=an name=an aria-required="TRUE"><label for=ae>Email</label><input id=ae name=ae aria-required="True">', 'Apply now'), ['Resume', 'Name', 'Email']);
  }, T);
  it('a thank-you page with a GET talent form (file input, nothing required) reads no fields', () =>
    on('<p>Thank you! Your application has been received.</p>' + get('<label for=n>Name</label><input id=n name=n><label for=r>Resume</label><input id=r name=r type=file>', 'Join'), async (page) => {
      expect((await readPage(page, cold)).fields).toEqual([]);
    }), T);
});

describe('a GET form under the application bar', () => {
  it('one required field and no file input is dropped: no fields warm', () =>
    on(`<form method=get><label for=n>Name</label><input id=n name=n required><label for=e>Email</label><input id=e name=e><button type=submit>Submit application</button></form>`, async (page) => {
      expect((await readPage(page, cold)).fields).toEqual([]);
    }), T);
});

describe('a job-alert form above the application', () => {
  const inp = (id: string, label: string, type = 'text') => `<label for=${id}>${label}</label><input id=${id} name=${id} type=${type}>`;
  const WHO = inp('f', 'First name') + inp('l', 'Last name') + inp('m', 'Email', 'email') + inp('d', 'Department') + inp('o', 'Location');
  const ALERT = post(WHO);
  const ME = inp('n', 'Name') + inp('p', 'Phone', 'tel') + inp('e', 'Email', 'email');
  const CV = inp('r', 'Resume', 'file');
  const APP = post(ME + CV, 'Submit application');
  const APPF = ['Name', 'Phone', 'Email', 'Resume'];
  const read = async (page: Parameters<typeof readPage>[0], known = cold) => {
    const r = await readPage(page, known);
    return [r.fields.map((f) => f.label), r.forward?.text];
  };
  const picks = (html: string, labels: string[], forward = 'Submit application') =>
    on(html, async (page) => expect(await read(page)).toEqual([labels, forward]));

  const both = (html: string, labels: string[], forward = 'Submit application') =>
    on(html, async (page) => {
      expect(await read(page)).toEqual([labels, forward]);
      expect(await read(page, unknown)).toEqual([labels, forward]);
    });
  const ALERTF = ['First name', 'Last name', 'Email', 'Department', 'Location'];
  const STEPF = ['Phone', 'Address', 'City'];
  const STEP = inp('ph', 'Phone') + inp('ad', 'Address') + inp('ci', 'City');
  const TALENT = post(inp('tn', 'Talent name') + inp('te', 'Talent email', 'email') + inp('tr', 'Resume', 'file'), 'Join');

  it('the application is read, warm and cold', () => both(ALERT + APP, APPF), T);
  it('a Greenhouse chip in place of the input still marks the application', () =>
    picks(ALERT + post(ME + '<span class=file-upload__filename>cv.pdf</span>', 'Submit application'), ['Name', 'Phone', 'Email']), T);
  it('a hidden input still marks the application', () =>
    picks(ALERT + post(ME + '<input type=file name=resume hidden>', 'Submit application'), ['Name', 'Phone', 'Email']), T);
  it('a resume (candidate_cv) beats another upload above it, "cv" inside a word included', () =>
    picks(post(WHO + inp('mycvphoto', 'Photo', 'file')) + post(ME + inp('candidate_cv', 'Attach', 'file'), 'Submit application'), ['Name', 'Phone', 'Email', 'Attach']), T);
  it("Greenhouse's group label says which upload is the resume", () =>
    picks(
      post(WHO + inp('ph', 'Photo', 'file')) + post(ME + '<div role=group aria-labelledby=gl><div id=gl>Résumé</div>' + inp('u', 'Attach', 'file') + '</div>', 'Submit application'),
      ['Name', 'Phone', 'Email', 'Résumé'],
    ), T);
  it('of two resume forms the first is read', () => picks(post(ME + CV) + post(inp('n2', 'Other name') + inp('r2', 'Resume', 'file')), APPF, 'Submit'), T);
  it('an application outside every form is read, warm and cold', () => both(ALERT + ME + CV + '<button>Submit application</button>', APPF), T);
  it('a loose upload and a loose email with no name are no application', () =>
    both(ALERT + inp('au', 'Autofill from resume', 'file') + inp('ne', 'News email', 'email'), ALERTF, 'Submit'), T);
  it('a first step that says Next is kept over a talent form with a resume upload', () => both(post(STEP, 'Next') + TALENT, STEPF, 'Next'), T);
  const NOUP = ME + inp('w', 'Why us');
  const NOUPF = ['Name', 'Phone', 'Email', 'Why us'];
  it('an application stays read while it sends: its button disabled, reading "Submitting..."', () =>
    on(post(NOUP, 'Submit application') + TALENT, async (page) => {
      expect((await read(page))[0]).toEqual(NOUPF);
      await page.locator('button').first().evaluate((b: HTMLButtonElement) => ((b.disabled = true), (b.textContent = 'Submitting...')));
      expect((await read(page))[0]).toEqual(NOUPF);
    }), T);
  it('an "Apply now" button disabled until the form is valid keeps its form', () =>
    on(`<form method=post>${NOUP}<button disabled>Apply now</button></form>` + TALENT, async (page) => expect((await read(page))[0]).toEqual(NOUPF)), T);
  it('an application whose button is outside it, with form=, is kept', () =>
    on(`<form method=post id=ap>${NOUP}</form><button form=ap>Submit application</button>` + TALENT, async (page) => expect((await read(page))[0]).toEqual(NOUPF)), T);
  it('beside an Apply control, a form keeps its place in the cold read after its upload input is removed', () =>
    on('<a href=#a>Apply now</a>' + ALERT + APP, async (page) => {
      expect((await read(page, unknown))[0]).toEqual(APPF);
      await page.locator('#r').evaluate((e) => e.remove());
      expect((await read(page, unknown))[0]).toEqual(['Name', 'Phone', 'Email']);
    }), T);
  it('a password step in the form that had the upload is still a sign-in wall', () =>
    on(APP, async (page) => {
      await read(page);
      await page.evaluate((html) => (document.forms[0].innerHTML = html), '<label for=u>Email</label><input id=u><label for=pw>Password</label><input id=pw type=password><button>Sign in</button>');
      expect(await atSignInWall(page)).toBe(true);
    }), T);
  it('loose autofill and newsletter fields do not beat a form with an upload', () =>
    both(post(ME + inp('at', 'Attach', 'file')) + inp('au', 'Autofill from resume', 'file') + inp('fi', 'First name') + inp('ne', 'News email', 'email'), ['Name', 'Phone', 'Email', 'Attach'], 'Submit'), T);
  it('a GET search with a resume upload does not beat the first form, read cold', () =>
    on(post(NOUP) + '<form method=get>' + inp('k', 'Keywords') + inp('gr', 'Resume', 'file') + '<button>Search</button></form>', async (page) =>
      expect(await read(page, unknown)).toEqual([NOUPF, 'Submit'])), T);
  it('a loose name and resume upload with no loose email are no application', () => both(ALERT + inp('n', 'Name') + CV, ALERTF, 'Submit'), T);
  it('any other upload counts, in a form with a control named querySelector', () =>
    picks(ALERT + post(ME + inp('querySelector', 'Query') + inp('at', 'Attach', 'file'), 'Submit application'), ['Name', 'Phone', 'Email', 'Query', 'Attach']), T);
  it('a hidden application leaves the alert form read', () => both(ALERT + `<div style=display:none>${APP}</div>`, ALERTF, 'Submit'), T);
  it('loose name and email beside an unshown file input do not beat the form', () =>
    picks(ALERT + ME + '<input type=file name=resume hidden>', ['First name', 'Last name', 'Email', 'Department', 'Location'], 'Submit'), T);
  it.each([
    ['a form', APP],
    ['a loose application', ME + CV + '<button>Submit application</button>'],
  ])('%s keeps its place after its upload input is removed', (_n, html) =>
    on(ALERT + html, async (page) => {
      expect(await read(page)).toEqual([APPF, 'Submit application']);
      await page.locator('#r').evaluate((e) => e.remove());
      expect(await read(page)).toEqual([['Name', 'Phone', 'Email'], 'Submit application']);
    }), T);
  it('the sign-in wall look remembers nothing on the page', () =>
    on(APP, async (page) => {
      await atSignInWall(page);
      expect(await page.evaluate(() => Object.keys(document.forms[0]).filter((k) => k.startsWith('__jh')))).toEqual([]);
    }), T);
});

const CAPTCHA = '<iframe src=/recaptcha width=300 height=100></iframe>';
const PASSWORD = '<label for=pw>Password</label><input id=pw type=password>';
const CODE = '<label for=otp>Code</label><input id=otp autocomplete=one-time-code>';
const EMAIL = '<label for=u>Email</label><input id=u>';
const LOGIN = `<form method=post>${EMAIL}${PASSWORD}<button>Sign in</button></form>`;

describe('atSignInWall', () => {
  it.each([
    // No search box, select, checkbox or field of a dropped form asks anything; neither a disabled button nor a link names an application.
    ['a bot check', `${CAPTCHA}<input type=search aria-label=Jobs><select aria-label=Lang><option>en</option></select><label><input type=checkbox> I am human</label><form method=get><input aria-label=Keywords><button>Go</button></form><a href=#>Apply</a><button disabled>Submit application</button><button>Verify</button>`, true],
    ['a later step beside a bot check', `${CAPTCHA}<label for=c>City</label><input id=c>`, false],
    ['a one-click application beside a bot check', `${CAPTCHA}<button>Apply now</button>`, false],
    ['a last step beside a bot check, with a plain Submit', `${CAPTCHA}<label><input type=checkbox> I agree</label><button>Submit</button>`, false],
    ['a last step beside a bot check, with a Send button', `${CAPTCHA}<button>Send</button>`, false],
    ['a last step that asks for a code', `${CODE}<button>✓ Review and send application</button>`, false],
    ['a login box beside a question', `${LOGIN}<form><textarea aria-label=Why></textarea></form>`, false],
    ['a login box beside a yes-or-no question', `${LOGIN}<form><label><input type=radio name=visa> Yes</label></form>`, false],
    ['a login box beside an upload outside any form', `${LOGIN}<input type=file aria-label=Resume>`, false],
    ['a login box beside an iframe', `${LOGIN}<iframe width=600 height=400></iframe>`, false],
    ['a login box beside a shadow root', `${LOGIN}<div><template shadowrootmode=open><input><input></template></div>`, false],
    ['a password left of the page or above it', '<input type=password style=position:absolute;left:-9999px><input type=password style=position:absolute;top:-9999px>', false],
    ['passwords in closed fixed drawers on every side', `${['right:-400px;top:0', 'bottom:-400px', 'left:-400px;top:0', 'top:-400px'].map((at) => `<div style=position:fixed;width:300px;${at}><input type=password></div>`).join('')}<button>Submit</button>`, false],
    // The name is scrolled off above its scroller, the email off to the left of its own.
    ['a new password under fields scrolled away in inner scrollers', '<div style=height:60px;overflow:auto><input aria-label=Name><div style=height:1000px></div></div><div style=width:200px;overflow:auto;white-space:nowrap><input aria-label=Email><span style=display:inline-block;width:2000px></span></div><input type=password><script>for (const d of document.querySelectorAll("div[style*=auto]")) d.scrollTo(9999, 9999)</script>', false],
    ['a password with two fields beside it', `${EMAIL}<label for=c>City</label><input id=c>${PASSWORD}`, false],
    ['a code, whatever else is asked', `${EMAIL}<label for=ph>Phone</label><input id=ph>${CODE}<button>Apply</button><button>Sign in to submit your application</button><button>Send code</button>`, true],
    ['an application that asks for a code', form(NE + CODE), false],
  ])('%s', (_n, html, wall) => on(html, async (page) => expect(await atSignInWall(page)).toBe(wall)), T);

  it('leaves no trace: no stamp and no scroll event, with fields above and below the viewport', () =>
    on(`<div style=width:3000px;height:200px></div>${EMAIL}${PASSWORD}<div style=height:3000px></div><input type=search aria-label=Jobs><div style=height:3000px></div>`, async (page) => {
      const scrolls = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r([window.scrolls, scrollX, scrollY]))))');
      await page.evaluate("scrollTo(1000, 1000); addEventListener('scroll', () => window.scrolls++, true)");
      await scrolls(); // the set-up's own scroll event has fired
      await page.evaluate('window.scrolls = 0');
      expect(await atSignInWall(page)).toBe(true);
      expect(await scrolls()).toEqual([0, 1000, 1000]);
      expect(await page.locator('[data-jh-f], [data-jh-c], [data-jh-doc]').count()).toBe(0);
    }), T);
});

describe('pressesSend: what a click or Enter would press', () => {
  const app = (more = '', button = 'Submit application') => `<form method=post>${NE}${more}<button type=submit>${button}</button></form>`;
  const own = (inner: string) => `${app()}${inner}`;
  const NEWS = '<form method=post><label for=nn>Name</label><input id=nn><label for=ne>Email</label><input id=ne type=email><button>Subscribe</button></form>';
  const LOOSE = '<label for=ln>Full name</label><input id=ln>';
  it.each([
    ['Submit application, clicked on a span inside the button', `<form method=post>${NE}<button><span id=t>Submit</span></button></form>`, true],
    ['a button outside the form that names it', `<form id=app method=post>${NE}</form><button form=app id=t>OK</button>`, true],
    ['a fieldless review step', '<form method=post><p>Review your application</p><button id=t>Submit</button></form>', true],
    ['a button in an open shadow root', '<div><template shadowrootmode=open><button id=t>Submit application</button></template></div>', true],
    ['a submit in a language we have no word for', `<form method=post>${NE}<button id=t>Bewerbung absenden</button></form>`, true],
    ['Save draft beside Submit', app('<button id=t>Save draft</button>'), false],
    ['Next', app('<button id=t>Next</button>'), false],
    ['Continue on step 1 of 2', `<p>Step 1 of 2</p><form method=post>${NE}<button id=t>Continue</button></form>`, false],
    ['Continue with no step', `<form method=post>${NE}<button id=t>Continue</button></form>`, true],
    ['an upload button of the form', `<form method=post>${NE}<button type=button id=t>Attach</button></form>`, false],
    ['Details outside the form', own('<button id=t>Details</button>'), false],
    ['a GET search button', own('<form method=get><input aria-label=Keywords><button id=t>Submit search</button></form>'), false],
    ['a cookie box that is its own form', own('<form method=post><button id=t>Accept all</button></form>'), false],
    ['Apply with LinkedIn', app('<button type=button id=t>Apply with LinkedIn</button>'), false],
    ['a nav link that says Apply', own('<nav><a id=t href=#>Apply</a></nav>'), false],
    ['a fieldless review step that says Confirm', '<form method=post><p>Review your application</p><button id=t>Confirm</button></form>', true],
    ['a language picker that says Apply', own('<form method=post><select aria-label=Language><option>English</option></select><button id=t>Apply</button></form>'), false],
    ['Save and finish later', app('<button id=t>Save and finish later</button>'), false],
    ['a select-only last step beside another form', `${NEWS}<form method=post><label for=g>Gender</label><select id=g><option>x</option></select><button id=t>Finish application</button></form>`, true],
    ['Confirm on a review step beside a newsletter', `${NEWS}<form method=post><p>Review</p><button type=button id=t>Confirm</button></form>`, true],
    ['a div that says Submit application', own('<div id=t>Submit application</div>'), true],
    ['a heading Submit your application', own('<h2 id=t>Submit your application</h2>'), false],
    ['the background of a form under that heading', '<form method=post id=t style=height:300px><h2>Submit your application</h2><input aria-label=Name></form>', false],
    ['a sentence that starts with those words', own('<p id=t>Submit your application before Friday to be considered</p>'), false],
    ['a cookie box, Confirm My Choices, on a page with loose fields', `${LOOSE}<button id=t>Confirm My Choices</button>`, false],
    ['a cookie box, Continue without accepting, on a page with loose fields', `${LOOSE}<button id=t>Continue without accepting</button>`, false],
    ['a div role=button that says Submit, outside the form', own('<div role=button id=t>Submit</div>'), true],
    ['a long link that starts with Submit your application', own('<a id=t href=#>Submit your application for the Engineer role</a>'), true],
    ['a div that says Sign in to submit your application', own('<div id=t>Sign in to submit your application</div>'), false],
    ['Submit application later', app('<button id=t>Submit application later</button>'), false],
    ['Apply on a last step that asks one select', '<form method=post><label for=g>Gender</label><select id=g><option>x</option></select><button id=t>Apply</button></form>', true],
    ['Apply now on a review step beside a newsletter', `${NEWS}<form method=post><p>Review</p><button id=t>Apply now</button></form>`, true],
    ['Continue of another form that asks something', own('<form method=post><label for=p>Promo code</label><input id=p><button id=t>Continue</button></form>'), false],
    ['Continue beside loose fields', `${LOOSE}<button type=button id=t>Continue</button>`, true],
    ['Save draft beside Next in a box with no field, on a page with loose fields', `${LOOSE}<form method=post><button id=t>Save draft</button><button>Next</button></form>`, false],
    ['a foreign submit on a later step with one question', '<form method=post><label for=c>City</label><input id=c><button id=t>Absenden</button></form>', true],
    ['a cookie box that is its own form, Accept and continue', own('<form method=post><p>We use cookies.</p><button id=t>Accept and continue</button></form>'), false],
    ['Continue with Google in its own form', own('<form method=post><button id=t>Continue with Google</button></form>'), false],
    ['Continue on the step the read took, its text naming cookies', '<form method=post><p>See our cookie policy.</p><button id=t>Continue</button></form>', true],
    ['the text of a tick box, Send me application updates', own('<label><input type=checkbox><span id=t>Send me application updates</span></label>'), false],
  ])('a click: %s', (_n, html, sends) => on(html, async (page) => {
    const b = (await page.locator('#t').boundingBox())!;
    expect(await pressesSend(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 })).toBe(sends);
  }), T);

  it.each([
    ['in an input', app(), true],
    ['in a textarea', app('<textarea id=t></textarea>'), false],
    ['in an input with an open suggestion list', app('<input id=t role=combobox aria-expanded=true>'), false],
    ['in a form whose first submit is Save draft', app('<button>Save draft</button>'), false],
  ])('Enter %s', (_n, html, sends) => on(html, async (page) => {
    await page.locator((await page.locator('#t').count()) ? '#t' : '#fn').focus();
    expect(await pressesSend(page, 'enter')).toBe(sends);
  }), T);

  it('leaves no trace: no stamp and no scroll event, with fields above and below the viewport', () =>
    on(`<form method=post>${NE}<div style=height:3000px></div><button id=t>Bewerbung absenden</button><div style=height:3000px></div><label for=c>City</label><input id=c></form>`, async (page) => {
      const scrolls = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r([window.scrolls, scrollY]))))');
      await page.locator('#t').scrollIntoViewIfNeeded();
      const b = (await page.locator('#t').boundingBox())!;
      const at = await page.evaluate('scrollY');
      await page.evaluate("addEventListener('scroll', () => window.scrolls++, true)");
      await scrolls(); // the set-up's own scroll event has fired
      await page.evaluate('window.scrolls = 0');
      expect(await pressesSend(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 })).toBe(true);
      expect(await scrolls()).toEqual([0, at]);
      expect(await page.locator('[data-jh-f], [data-jh-c], [data-jh-doc]').count()).toBe(0);
    }), T);
});
