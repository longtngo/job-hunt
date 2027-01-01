import { describe, expect, it } from 'vitest';
import { forAi, MAX_OUTLINE } from './outline';

const details = { fullName: 'Ada Byron', email: 'ada@byron.test', phone: '+1 512 555 0100', city: 'Austin', linkedin: 'https://www.linkedin.com/in/ada-byron/' };
const ESSAY = 'I built the ledger that settles nine million payments a day.\n\nBefore that I ran the night shift of a hospital lab.';
const run = (outline: string, o: { saved?: string[]; wrote?: string[] } = {}) => forAi(outline, { details, saved: o.saved ?? [], wrote: o.wrote ?? [] });

describe('forAi', () => {
  it.each([
    ['the name', 'Signed in as Ada Byron'], ['the name turned round', 'Applicant: Byron, Ada'], ['a greeting', 'Hi Ada, good to see you'], ['the name alone on its line', '<label>\n  Byron\n'],
    ['the email', 'We write to ADA@byron.test.'], ['the phone', 'Call (512) 555-0100'], ['the phone with its country', '+1-512-555-0100'],
    ['the link', 'linkedin.com/in/ada-byron'], ['the link in full', 'https://www.linkedin.com/in/ada-byron/'],
  ])('takes out %s', (_, line) => {
    const out = run(line)!;
    expect(out).toContain('[removed]');
    expect(out).not.toMatch(/ada|byron|555/i);
  });

  it('leaves what is no one: a name inside a word, a label that holds a word like it, other numbers', () => {
    const page = '<#3 input type="text">\nCanada\nAda compliance officer: how many years?\n512 employees\nAustin';
    expect(run(page)).toBe(page);
  });

  it('takes out a long saved answer and what this run wrote, however the page breaks it', () => {
    const out = run(`Preview\n  ${ESSAY.split('\n\n')[0]}\n  ${ESSAY.split('\n\n')[1]}\nYour answer:  Notice of   three months\nPay: 150,000\n`, { saved: [ESSAY, 'Notice of three months'], wrote: ['150,000'] })!;
    expect(out).not.toMatch(/ledger|hospital|three months|150/);
    expect(out).toContain('Preview');
  });

  it('takes out a part of a long answer that a page prints on its own', () => {
    expect(run(`<label>\n Cover letter\n  ${ESSAY.split('\n\n')[1]}\n`, { saved: [ESSAY] })).toBe('<label>\n Cover letter\n[removed]\n');
  });

  it('keeps short answers: they are labels and choices too', () => {
    const page = 'choices: Yes | No | Austin';
    expect(run(page, { saved: ['Yes', 'Austin'], wrote: ['No'] })).toBe(page);
  });

  it('cuts a long text only after the removal, never a list of choices', () => {
    const list = `choices: ${Array.from({ length: 30 }, (_, i) => `A choice with many words, number ${i}`).join(' | ')}`;
    const out = run(`${'x'.repeat(390)} ${ESSAY.replace('\n\n', ' ')}\n${list}`, { saved: [ESSAY] })!;
    expect(out).not.toContain('I built');
    expect(out).toContain(list);
    expect(run('y'.repeat(900))!.length).toBe(401);
  });

  it('gives nothing when the form is too long to be read whole', () => {
    expect(run('a line\n'.repeat(MAX_OUTLINE / 7))).not.toBeNull();
    expect(run('a line\n'.repeat(MAX_OUTLINE / 7 + 1))).toBeNull();
  });
});

const base = { fullName: 'Ada Byron', email: 'ada@byron.test', phone: '', city: 'Austin', linkedin: '', website: '' };
const shown = (o: string, d = {}, w: string[] = [], saved: string[] = []) => forAi(o, { details: { ...base, ...d }, saved, wrote: w })!;
describe('what a page knows the person by', () => {
  it.each([
    ['France', '+33 612345678', '06 12 34 56 78'], ['Spain', '+34 612345678', '612 345 678'], ['Vietnam', '+84 912345678', '0912 345 678'], ['Norway', '+47 41234567', '412 34 567'],
    ['Germany', '+49 1512 3456789', '01512 3456789'], ['UK', '+44 7911 123456', '07911 123456'], ['CA', '+1 416 555 0100', '(416) 555-0100'],
  ])('phone %s', (_, phone, theirs) => expect(shown(`You gave ${theirs}`, { phone })).toContain('[removed]'));
  it.each(['Not Ada? Sign out', "Ada's profile", 'Good morning, Ada!', 'Ada, finish your application', 'Logged in: Ada B.'])('name %s', (t) => expect(shown(t)).not.toMatch(/Ada/));
  it('a name that is a word stays one', () => expect(shown('How long? Long-term plans, as long as it takes', { fullName: 'Tran Long' })).toBe('How long? Long-term plans, as long as it takes'));
  it('middle name', () => expect(shown('Signed in as Ada K. Byron')).not.toMatch(/Ada|Byron/));
  it('link short forms', () => expect(shown('in/ada-byron', { linkedin: 'https://www.linkedin.com/in/ada-byron/' })).not.toMatch(/ada-byron/));
});

describe('words of the form that only look like the person stay', () => {
  it.each([
    ['Long Tran', 'Are you based in Long Beach?'], ['May Chen', 'Can you start in May?'], ['Grant Hill', "Grant's purpose"], ['Will Young', 'Not Young professionals'], ['Long Tran', 'As long as you can'], ['Mark Hope', 'Thanks! Mark all that apply'],
  ])('name %s: %s', (fullName, t) => expect(shown(t, { fullName })).toBe(t));
  it.each([['https://ada.dev/portfolio', 'Portfolio link *'], ['https://ada.dev/resume', 'Upload your resume'], ['https://ada.dev/about', 'Tell us about yourself'], ['https://github.com/ada-b', 'Ada compliance']])('link %s: %s', (website, t) => expect(shown(t, { website })).toBe(t));
  it.each([['+1 416 555 0100', 'Salary 90000 - 120000'], ['+1 416 555 0100', 'Job 555-0100']])('phone %s: %s', (phone, t) => expect(shown(t, { phone })).toBe(t));
});
