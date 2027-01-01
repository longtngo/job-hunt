// readPage: how a field gets its label, its required mark and its attrs (labels, nearby text, marker-only text, counters,
// text stripped off the page). Real headless Chrome behind port 0; the pages are the reviewers' ATS shapes.
import { describe, expect, it } from 'vitest';
import { isSecret, readPage } from './extract';
import { cold, form, on } from './test/forms';

const T = 30_000;

describe('labels: a field is named by its own text, never the previous field\'s', () => {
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

describe('label order', () => {
  it('nearby text beats a placeholder: Social Security Number is secret, Phone is Phone', () =>
    on(form('<div>Social Security Number <input name=x placeholder="XXX-XX-XXXX"></div><div>Phone <input name=p placeholder="Enter here"></div>'), async (page) => {
      const r = await readPage(page, cold);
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

describe('a label past 300 characters', () => {
  it('is cut there and ends with "…"; one of exactly 300 is left whole', () =>
    on(form(`<label for=a>${'a'.repeat(301)}</label><input id=a name=a><label for=b>${'b'.repeat(300)}</label><input id=b name=b>`), async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => f.label)).toEqual([`${'a'.repeat(299)}…`, 'b'.repeat(300)]);
    }), T);
});

describe('nearby text', () => {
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
  it('a group named by its own legend has main\'s attrs: no question text appended', () =>
    on(form('<fieldset><legend>Preferred shift</legend><label><input type=radio id=sd name=s value=d>Day</label><label><input type=radio id=sn name=s value=n>Night</label></fieldset>'), async (page) => {
      const [f] = (await readPage(page, cold)).fields;
      expect([f.label, f.attrs.includes('Preferred shift')]).toEqual(['Preferred shift', false]);
    }), T);
  it('a lone consent box under Ashby\'s title with a long option text keeps its secret id, a long one too; attrs stay within 300 characters plus the whole option text', () => {
    const box = (id: string, name: string) => `<div data-field-path=${name}q><label for=${name}q>Consent</label><label><input type=checkbox id=${id} name=${name}>${'Please read this notice. '.repeat(13)}</label></div>`;
    return on(form(box('ssn-ok', 'q1') + box(`${'a'.repeat(100)}-ssn`, 'q2')), async (page) => {
      expect((await readPage(page, cold)).fields.map((f) => [f.attrs.length <= 301 + 'Please read this notice. '.length * 13, isSecret(f)])).toEqual([[true, true], [true, true]]);
    });
  }, T);
});

describe('marker-only text and required marks', () => {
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

describe('text off the page', () => {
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

describe('a counter that ends a label is no part of the question', () => {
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
