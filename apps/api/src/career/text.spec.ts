import { CareerReadCall, prompts } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { sourceText, toExtract } from './text';

const person = {
  fullName: 'Jordan Doe', email: 'jd at example', phone: '5550100 [x7|*$', website: 'https://jordan.example/', linkedin: 'www.linked.example/jordan-d',
};
const RESUME = `JORDAN  DOE
jd at example | 5550100 [x7|*$ | jordan.example | www.linked.example/jordan-d
other.person@example.com · https://blog.example.com/me · github.com/jdoe
+44 20 7946 0958 · (212) 555-0100 · 212.555.0100
77 Elm Street
Vancouver · jd at example
Tel: 555-0100
_______
Shipped 3 apps from 2019 - 2021
Over 12 awards
Work Experience
Engineer at Acme, Remote
05/2019 - Sept 2021
- Built the ledger for Jordan Doe Consulting with Node.js and micro-
services for 100 000 000 users, 2019 - 2021.
• Ran code reviews.
Senior Engineer
Oct 2021 - Present
Mentored four people.
Ran the on-call rota for the whole platform group.
Education
BSc Computing, State University, 2012
AWS Developer, Amazon, 2024
Projects
References +44 20 7946 0958, (212) 555-0100
Page 2 of 2`;

const empty: CareerReadCall = { jobs: [], education: [], certifications: [], summary: [], skillLists: [], ignore: [] };
const job = { title: 'Engineer', employer: 'Acme', place: 'Berlin', start: 'May 2019', end: 'Sep 2021', head: [12, 13], lines: [[14, 15], [16]], skillLines: [], skills: ['Node.js', 'Rust'] };
/** Two titles under the one employer line. */
const reply: CareerReadCall = {
  ...empty,
  jobs: [job, { ...job, title: 'Senior Engineer', place: null, start: 'Oct 2021', end: 'Present', head: [12, 17, 18], lines: [[19]], skills: [] }],
  education: [{ degree: 'BSc Computing', school: 'State University', year: '2012', at: [22] }],
  certifications: [{ name: 'AWS Developer', issuer: 'Initech', year: '2024', at: [23] }],
  ignore: [20, 24, 25, 26],
};
const resume = () => sourceText(RESUME, 'resume', person);

describe('what the AI is sent', () => {
  it('holds no contact value, known or matched by shape, and keeps dates and plain figures', () => {
    const prompt = prompts.careerRead('resume', resume().sent);
    for (const gone of ['Jordan', 'JORDAN', 'jd at', '[x7', 'jordan.example', 'linked.example', 'other.person', 'blog.example', 'github', '7946', '555', 'Elm', '12 awards']) {
      expect(prompt).not.toContain(gone);
    }
    for (const kept of ['2019 - 2021', '100 000 000', 'for [name] Consulting', '9| Shipped 3 apps']) expect(prompt).toContain(kept);
  });

  it('takes the first resume line as the name when none is known, and withholds nothing by digits without a heading', () => {
    const t = sourceText('Sam Roe\n42 builds shipped\nSam Roe wrote it', 'resume', {});
    expect(t.sent).toEqual(['[name]', '42 builds shipped', '[name] wrote it']);
    expect(sourceText('Built 3 things\nSam Roe', 'resume', {}).sent).toEqual(['Built 3 things', 'Sam Roe']);
  });

  it('holds no line of other people from a LinkedIn page', () => {
    const t = sourceText('About\nI build.\nPeople you may know\nSam Other\nCTO at Elsewhere\nExperience\nEngineer', 'linkedin', {});
    expect(t.sent).toEqual(['About', 'I build.', null, null, null, 'Experience', 'Engineer']);
    expect(toExtract({ ...empty, summary: [[2]] }, t)).toMatchObject({ unplaced: [], words: 'aboutibuildexperienceengineer' });
    expect(() => toExtract({ ...empty, summary: [[4]] }, t)).toThrow('not sent');
  });
});

describe('cutting', () => {
  const sent = (text: string, who: Parameters<typeof sourceText>[2] = person) => sourceText(text, 'resume', who).sent;

  it('cuts the stored phone however the line spaces it, and no longer number', () => {
    const forms = ['416 555 0100', '416/555/0100', '4165550100', '+14165550100', '14165550100', '(416)\u00a0555\u20130100'];
    const longer = ['Order 41655501009', 'Order 99994165550100'];
    const { mask } = sourceText('', 'resume', { phone: '+1 (416) 555-0100' });
    expect(forms.map((f) => mask(`Call ${f} today`))).toEqual(forms.map(() => 'Call  today'));
    expect(longer.map(mask)).toEqual(longer);
  });

  it('cuts all of a stored number that has more than 10 digits', () => {
    for (const phone of ['+86 138 1234 5678', '+49 1512 3456789', '+44 (0)20 7946 0958', '(+86) 138 1234 5678'])
      expect(sourceText('', 'resume', { phone }).mask(`Call ${phone} today`)).toBe('Call  today');
    expect(sourceText('', 'resume', { phone: '+86 138 1234 5678' }).mask('Call 8613812345678 today')).toBe('Call  today');
    // The header rule withholds a line with a digit left in it.
    const t = sourceText('Jordan Doe\nLondon +44 (0)20 7946 0958\nExperience', 'resume', { phone: '+44 (0)20 7946 0958' });
    expect([t.sent[1], t.withheld]).toEqual(['London ', []]);
  });

  it('cuts a stored international number in its national form', () => {
    for (const [phone, printed] of [['+44 20 7946 0958', '020 7946 0958'], ['+86 138 1234 5678', '138 1234 5678'], ['416-555-0100', '14165550100']])
      expect(sourceText('', 'resume', { phone }).mask(`Call ${printed} today`), printed).toBe('Call  today');
  });

  it('takes a country code only with its "+" or when it is the stored one', () => {
    expect(sourceText('', 'resume', { phone: '416-555-0100' }).mask('Call +1 416 555 0100 today')).toBe('Call  today');
    expect(sourceText('', 'resume', { phone: '416-555-0100' }).mask('Suite 200 416-555-0100')).toBe('Suite 200 ');
  });

  it('cuts only the phone before a year range', () => {
    expect(sent('+44 20 7946 0958 2019 - Present')).toEqual([' 2019 - Present']);
  });

  it('keeps a header line whose year range ends in now, current or today', () => {
    const lines = ['Built 3 apps, 2019 - now', 'Built 4 apps, 2019 - current', 'Built 5 apps, 2019 to today'];
    expect(sent([...lines, 'Experience'].join('\n'))).toEqual([...lines, 'Experience']);
  });

  it('cuts the name with a middle initial, and puts back what the line says', () => {
    const t = sourceText('Experience\nOwner, Jordan Q. Doe Consulting\n2020', 'resume', person);
    expect(t.sent[1]).toBe('Owner, [name] Consulting');
    const got = toExtract({ ...empty, jobs: [{ ...job, title: 'Owner', employer: '[name] Consulting', place: null, start: '2020', end: null, head: [2, 3], lines: [], skills: [] }] }, t);
    expect(got.jobs[0].head.employer).toBe('Jordan Q. Doe Consulting');
  });

  it('matches a name whatever way its accents are encoded', () => {
    expect(sent('Owner, Rene\u0301 Roe', { fullName: 'Ren\u00e9 Roe' })).toEqual(['Owner, [name]']);
    expect(sent('Owner, Ren\u00e9 Roe', { fullName: 'Rene\u0301 Roe' })).toEqual(['Owner, [name]']);
  });

  it('takes a name as it is written, brackets and all', () => {
    expect(sent('Owner, Jordan (JD) Doe', { fullName: 'Jordan (JD) Doe' })).toEqual(['Owner, [name]']);
  });

  it('withholds by digits no further than the 15th line', () => {
    const t = sourceText([...Array.from({ length: 17 }, () => 'Room 5'), 'Experience'].join('\n'), 'resume', person);
    expect(t.withheld).toEqual(Array.from({ length: 15 }, (_, i) => i));
  });

  it('does not cut a stored value too short to be a contact', () => {
    expect(sent('Shipped 1234 units', { phone: '1234' })).toEqual(['Shipped 1234 units']);
  });
});

describe('what is built from the reply', () => {
  it('takes every word from the text, and leaves each line it cites nowhere for the person', () => {
    const got = toExtract(reply, resume());
    expect(got.jobs).toEqual([
      {
        head: { title: 'Engineer', employer: 'Acme', place: '', dates: 'May 2019 - Sep 2021' },
        lines: ['Built the ledger for Jordan Doe Consulting with Node.js and micro-services for 100 000 000 users, 2019 - 2021.', 'Ran code reviews.'],
        skills: ['Node.js'],
        // Its own lines' words, not the next job's.
        words: expect.not.arrayContaining(['mentored']),
      },
      { head: { title: 'Senior Engineer', employer: 'Acme', place: '', dates: 'Oct 2021 - Present' }, lines: ['Mentored four people.'], skills: [], words: expect.arrayContaining(['mentored']) },
    ]);
    expect(got.education).toEqual([{ degree: 'BSc Computing', school: 'State University', year: '2012' }]);
    expect(got.certifications).toEqual([{ name: 'AWS Developer', issuer: '', year: '2024' }]);
    // Line 20 is ignored by the reply but says something; contact, address, dividers, name and headings are not.
    expect(got.unplaced).toEqual(['Shipped 3 apps from 2019 - 2021', 'Over 12 awards', 'Ran the on-call rota for the whole platform group.']);
  });

  it('puts the name back into a value', () => {
    const t = sourceText('Experience\nOwner, Jordan Doe Consulting\n2020', 'resume', person);
    const got = toExtract({ ...empty, jobs: [{ ...job, title: 'Owner', employer: '[name] Consulting', place: null, start: '2020', end: null, head: [2, 3], lines: [], skills: [] }] }, t);
    expect(got.jobs[0].head.employer).toBe('Jordan Doe Consulting');
  });

  it('lets a line it cites nowhere go only when it is contact alone, or ignored and either two words at most or all capitals', () => {
    const t = sourceText('Experience\nI build.\nFounder, Jordan Doe Consulting\nAsk jordan@example.com about Zeus\nCut cloud costs sharply\nBig wins\nSaved 40%\nToronto | jordan@example.com\nWHAT I DO BEST\nBUILT IT ALL', 'resume', { fullName: 'Jordan Doe', email: 'jordan@example.com' });
    expect(toExtract({ ...empty, summary: [[2]], ignore: [3, 5, 6, 7, 9] }, t).unplaced).toEqual(['Founder, Jordan Doe Consulting', 'Ask jordan@example.com about Zeus', 'Cut cloud costs sharply', 'Saved 40%', 'BUILT IT ALL']);
  });

  it('takes the other usual headings as headings', () => {
    const headings = ['Relevant Experience', 'Professional Summary', 'Career Summary', 'Career History', 'Projects', 'Core Competencies', 'Key Skills', 'Languages', 'Awards'];
    const t = sourceText([...headings, 'I build.'].join('\n'), 'resume', person);
    expect(toExtract({ ...empty, summary: [[10]] }, t).unplaced).toEqual([]);
  });

  it('takes an employer from the lines of an earlier title there, when the reply cites them once', () => {
    const t = sourceText('Experience\nInitech\nTech Lead\nOct 2021 - Present\nEngineer\nJun 2019 - Oct 2021', 'linkedin', person);
    const at = (title: string, employer: string, start: string, end: string, head: number[]) => ({ ...job, title, employer, place: null, start, end, head, lines: [], skillLines: [], skills: [] });
    const lead = at('Tech Lead', 'Initech', 'Oct 2021', 'Present', [2, 3, 4]);
    expect(toExtract({ ...empty, jobs: [lead, at('Engineer', 'Initech', 'Jun 2019', 'Oct 2021', [5, 6])] }, t).jobs.map((j) => j.head.employer)).toEqual(['Initech', 'Initech']);
    // Another employer's lines, or a later title's, prove nothing.
    expect(() => toExtract({ ...empty, jobs: [lead, at('Engineer', 'Lead', 'Jun 2019', 'Oct 2021', [5, 6])] }, t)).toThrow('a word that is not in its lines');
    // Nor do lines beyond another employer's entry.
    const between = at('Intern', 'Engineer', 'Jun 2019', 'Oct 2021', [5, 6]);
    expect(() => toExtract({ ...empty, jobs: [lead, { ...between, employer: 'Engineer', head: [5] , start: null, end: null, title: '' }, at('Engineer', 'Initech', 'Jun 2019', 'Oct 2021', [5, 6])] }, t)).toThrow('a word that is not in its lines');
  });

  it('keeps no dates for a job with an end and no start', () => {
    expect(toExtract(first({ start: null, end: 'Present' }), resume()).jobs[0].head.dates).toBe('');
  });

  it('keeps the space before a dash that ends a line', () => {
    const t = sourceText('Experience\n- Cut time by half -\nwithout outages.', 'resume', person);
    expect(toExtract({ ...empty, summary: [[2, 3]] }, t).summary).toEqual(['Cut time by half - without outages.']);
  });

  it('stores only the year of a certification or a degree', () => {
    const t = sourceText('Education\nBSc, State, 2008 - May 2012\nCKA, May 2024', 'resume', person);
    const got = toExtract({ ...empty, education: [{ degree: 'BSc', school: 'State', year: '2008 - May 2012', at: [2] }], certifications: [{ name: 'CKA', issuer: null, year: 'May 2024', at: [3] }] }, t);
    expect([got.education[0].year, got.certifications[0].year]).toEqual(['2012', '2024']);
  });

  const first = (more: object): CareerReadCall => ({ ...reply, jobs: [{ ...job, ...more }] });
  it.each<[string, CareerReadCall]>([
    ['a number out of range', { ...reply, ignore: [99] }],
    ['a withheld number', { ...reply, ignore: [5] }],
    ['a body line used twice', { ...reply, summary: [[16]] }],
    ['a title word', first({ title: 'Lead Engineer' })],
    ['an employer', first({ employer: 'Initech' })],
    ['a year', first({ start: 'May 2018' })],
    ['a month', first({ end: 'Dec 2021' })],
    ['an unreadable date', first({ start: 'spring 2019' })],
    ['a reversed range', first({ start: 'Sep 2021', end: 'May 2019' })],
    ['a degree', { ...reply, education: [{ ...reply.education[0], degree: 'MSc Computing' }] }],
    ['a school', { ...reply, education: [{ ...reply.education[0], school: 'City College' }] }],
    ['a certification year', { ...reply, certifications: [{ ...reply.certifications[0], year: '2023' }] }],
    ['a certification name', { ...reply, certifications: [{ ...reply.certifications[0], name: 'AWS Architect' }] }],
    ['a job with no name', first({ title: '', employer: '' })],
    ['education with no name', { ...reply, education: [{ degree: '', school: '', year: null, at: [22] }] }],
    ['a certification with no name', { ...reply, certifications: [{ name: '', issuer: null, year: null, at: [23] }] }],
    ['nothing found', empty],
  ])('refuses %s', (_why, bad) => expect(() => toExtract(bad, resume())).toThrow());
});
