// Sanitize round 5, reading the page: which pages are the application form (F1), a relabel that only adds or drops a
// required mark or a counter keeps its id (F2).
import { describe, expect, it } from 'vitest';
import { readPage } from './extract';
import { ATS_PAGES } from './test/ats-pages';
import { cold, on, withGated } from './test/forms';

const T = 60_000;
const unknown = { formKnown: false, written: {}, nextId: 1 };

const SEEN = new Set([
  '/gh/apply', '/lever/apply', '/wd/apply', '/wd/s2', '/js/apply', '/ashby/application', '/co2/apply', '/x/radio/apply',
  '/x/file/apply', '/x/sec/apply', '/x/clone/apply', '/sr/frame', '/co/apply',
]);

describe('F1: formSeen of every ATS-shaped page, read cold (as on HEAD before the footer fix)', () => {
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
    ), T);
});

describe('F1: a newsletter or sign-up is never the form', () => {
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

describe('F2: a mark or a counter on a label is not a relabel', () => {
  const post = (inner: string) => `<form method=post>${inner}<button type=submit>Submit</button></form>`;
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
      on(post(`<label for=a id=l>${a}</label><textarea id=a name=a></textarea>`), async (page) => {
        const first = await readPage(page, cold);
        await page.fill('#a', 'my answer');
        const known = { ...cold, written: { [first.fields[0].id]: 'my answer' }, nextId: first.nextId };
        const r1 = await readPage(page, known);
        await page.evaluate((t) => (document.getElementById('l')!.textContent = t), b);
        const [y] = (await readPage(page, { ...known, nextId: r1.nextId })).fields;
        expect(y).toMatchObject({ id: r1.fields[0].id, stamped: true, userValue: false });
      }), T);
  it('the counter is not part of the shown label, the star still makes it required', () =>
    on(post('<label for=a>Why us? (3/500) *</label><textarea id=a name=a></textarea>'), async (page) => {
      const [f] = (await readPage(page, cold)).fields;
      expect(f).toMatchObject({ label: 'Why us? *', required: true });
    }), T);
});

describe('round 6: only a newsletter is skipped, a real form is read wherever it sits', () => {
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

  const LAB: [string, string, string][] = [
    ['Notice period (1/2 weeks)', '', 'Notice period (1/2 weeks)'],
    ['Are you available 24/7?', '', 'Are you available 24/7?'],
    ['Reference 1/2 name', '', 'Reference 1/2 name'],
    ['Cover letter (0/500)', '', 'Cover letter'],
    ['Why us? 12/500 characters', '', 'Why us? 12/500 characters'.replace(' 12/500 characters', '')],
    ['Why us? (3/500)', ' maxlength=500', 'Why us?'],
    ['Why us? (3/500)', ' maxlength=200', 'Why us? (3/500)'],
  ];
  for (const [label, attr, shown] of LAB)
    it(`label "${label}"${attr}: shown "${shown}"`, () =>
      on(`<form method=post><label for=a>${label}</label><textarea id=a name=a${attr}></textarea><button type=submit>Submit</button></form>`, async (page) => {
        expect((await readPage(page, cold)).fields[0].label).toBe(shown);
      }), T);
});
