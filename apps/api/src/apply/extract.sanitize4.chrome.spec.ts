// Sanitize round 4, reading the page: a form with no email or file input is the form only when it asks for personal
// details and goes forward (R1); a stamp does not follow a node that is relabelled (R3).
import { describe, expect, it } from 'vitest';
import { readPage } from './extract';
import { resolveRules } from './resolve';
import { cold, on } from './test/forms';

const T = 30_000;
const unknown = { formKnown: false, written: {}, nextId: 1 };
const post = (inner: string, button = 'Submit') => `<form method=post>${inner}<button type=submit>${button}</button></form>`;

describe('R1: three fields and a button are not enough', () => {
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

describe('R3: a relabelled node is a new field', () => {
  it('"Expected salary" becomes "Social security number": a new id, the salary answer not carried, the SSN asked', () =>
    on(post('<label for=a id=l>Expected salary *</label><input id=a name=a required>'), async (page) => {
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
