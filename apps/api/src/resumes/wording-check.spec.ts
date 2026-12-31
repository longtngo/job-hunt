import { describe, expect, it } from 'vitest';
import { emptyCareer, type Block, type Career, type Job, type Line, type ResumeDoc, type StoredMatch } from '@jh/shared';
import { option } from '../skills/test-helpers';
import { buildContext, checkChange } from './wording-check';

const rec = (id: string, text: string, status: Line['status'] = 'in'): Line => ({ id, source: 'resume', status, src: text, text });
const head = (title: string, employer: string, dates: string) => ({ title, employer, place: 'Testville', dates });
const job = (id: string, lines: Line[], more: Partial<Job> = {}): Job => ({
  id, source: 'resume', status: 'in', onResume: 'yes', heads: {}, picks: {}, skills: [], lines, ...more,
});
const unit = 'Ran 250+ unit tests on every merge';
const career: Career = {
  ...emptyCareer(),
  summary: [rec('sum', 'Builds back ends in Python')],
  lists: [rec('tool', 'Tooling: Docker, Git')],
  jobs: [
    job(
      'j1',
      [
        rec('unit', unit),
        rec('data', 'Data: Postgres, Redis'),
        rec('p99', 'Cut p99 2,480 → 910 ms'),
        rec('fast', 'Made builds 15-25x faster'),
        rec('mins', 'Cut builds from 40 to 12 minutes'),
        rec('fee', 'Sold plans at $45K+/month and €45K once'),
        rec('globex', 'Ran tools for Globex'),
        rec('gone', 'Ran Terraform', 'removed'),
      ],
      {
        heads: { resume: head('Developer', 'Northwind Labs', '2019 - 2021'), linkedin: head('Engineer', 'Globex', '2019 - 2021') },
        picks: { employer: { by: 'you', value: 'Initech', at: 1, saw: {} } },
      },
    ),
    job('j2', [rec('other', 'Wrote Ansible plays'), rec('users', 'Served 30K users'), rec('peak', 'Peaked at 30K+ users')]),
  ],
};
const block = (l: Line): Block => ({ kind: 'bullet', text: l.text, runs: [], ids: [l.id] });
const printed = [...career.summary, ...career.lists, ...career.jobs.flatMap((j) => j.lines)].filter((l) => l.status === 'in');
const doc: ResumeDoc = { v: 1, sections: [{ title: 'ALL', blocks: printed.map(block) }] };
const asks = (skill: string, listSkill: string | null = null) => ({ name: skill, options: [{ ...option(skill), listSkill, proven: false }], similarOk: false, quote: '' });
const matches: StoredMatch[] = [
  { items: [{ ...asks('Kubernetes', 'Helm'), need: 'required', importance: 'normal' }], mainLanguage: asks('Rust'), kindOfWork: { ...asks('Payments'), product: null } },
];
const ctx = buildContext(doc, career, matches, ['Kafka']);

type Change = Partial<Parameters<typeof checkChange>[1]>;
/** An AI rewrite of a line; its own term is the word "automated" unless the row says otherwise. */
const ai = (lineId: string, text: string, more: Change = {}) =>
  checkChange(ctx, { lineId, job: null, old: ctx.lines.get(lineId)?.text ?? '', text, spellings: ['automated'], typed: false, others: new Set(), ...more });
const typed = (lineId: string, text: string, more: Change = {}) => ai(lineId, text, { typed: true, spellings: [], ...more });
/** A rewrite that adds its term, then these words. */
const add = (words: string, more: Change = {}) => ai('unit', `${unit} automated ${words}`, more);
const ask = (...words: string[]) => ({ ask: words.length ? words : null });
const drop = (why: string) => ({ drop: why });

describe('checkChange', () => {
  it('a line id that does not print is dropped (a)', () => {
    expect(ai('gone', 'automated', { old: 'Ran Terraform' })).toEqual(drop('not a printed line'));
    expect(ai('unit', 'automated', { lineId: null })).toEqual(drop('not a printed line'));
  });
  it('a second change on a line is dropped (b)', () => expect(add('', { others: new Set(['unit']) })).toEqual(drop('second change to the line')));
  it('old not the current text is dropped (c)', () => expect(add('', { old: 'Ran tests' })).toEqual(drop('the line changed')));
  it('text === old: only (a)-(c) run', () => {
    expect(ai('unit', unit)).toEqual(ask());
    expect(ai('unit', unit, { others: new Set(['unit']) })).toEqual(drop('second change to the line'));
  });

  it('250+ -> 280+ is dropped', () => expect(ai('unit', 'Ran 280+ automated tests on every merge')).toEqual(drop('numbers changed')));
  it('$45K -> $45M is dropped', () => expect(ai('fee', 'Sold automated plans at $45M+/month and €45K once')).toEqual(drop('numbers changed')));
  it("30K -> 30K+ is dropped, though another line of the job says 30K+", () =>
    expect(ai('users', 'Served 30K+ automated users')).toEqual(drop('numbers changed')));
  it('typed 5M -> 5K names 5K', () => expect(typed('unit', 'Served 5K users', { old: 'Served 5M users' })).toEqual(ask('5K')));
  it("a typed merged name's figure is not asked, though a shorter spelling of it has none", () =>
    expect(typed('unit', `${unit}, OAuth 2.0`, { spellings: ['OAuth', 'OAuth 2.0'] })).toEqual(ask()));
  it('a letter that grows in lower case leaves the typed text whole, so its figure is asked', () =>
    expect(typed('unit', 'Ran İİ tools, Python 3', { old: 'Ran İİ tools', spellings: ['Python 3'] })).toEqual(ask('3')));
  it('15-25x -> 15-35x is dropped', () => expect(ai('fast', 'Made automated builds 15-35x faster')).toEqual(drop('numbers changed')));
  it('2,480 → 910 swapped is dropped', () => expect(ai('p99', 'Cut automated p99 910 → 2,480 ms')).toEqual(drop('numbers changed')));
  it('from 40 to 12 -> from 12 to 40 is dropped', () => expect(ai('mins', 'Cut automated builds from 12 to 40 minutes')).toEqual(drop('numbers changed')));
  it('a number taken away is dropped', () => expect(ai('unit', 'Ran automated unit tests on every merge')).toEqual(drop('numbers changed')));
  it('250+ unit -> 250+ automated unit asks', () => expect(ai('unit', 'Ran 250+ automated unit tests on every merge')).toEqual(ask('250+')));

  it.each(['Northwind Labs', 'Globex', 'Initech', 'developer', 'engineer'])('an added record head (%s) is dropped (e)', (value) =>
    expect(add(`at ${value}`)).toEqual(drop('adds a date, title or employer')));
  it('a head already in the old line is kept', () => expect(ai('globex', 'Ran automated tools for Globex')).toEqual(ask()));
  it('no term in the new text is dropped (f)', () => expect(ai('unit', 'Ran 250+ unit tests on each merge')).toEqual(drop('no term')));

  it.each([
    ['Kubernetes mid-line asks', 'on Kubernetes', 'Kubernetes'],
    ['a capital inside a word asks', 'for iOS', 'iOS'],
    ['a sign asks', 'in c#', 'c#'],
    ['a digit asks', 'on k8s', 'k8s'],
    ['twelve asks (quantity word)', 'twelve ways', 'twelve'],
    ['kubernetes lower case asks (known name)', 'on kubernetes', 'Kubernetes'],
    ['a list skill is a known name', 'with helm', 'Helm'],
    ['the main language is a known name', 'in rust', 'Rust'],
    ['the kind of work is a known name', 'for payments', 'Payments'],
    ["another job's words ask", 'with Ansible', 'Ansible'],
    ['a removed line allows nothing', 'with Terraform', 'Terraform'],
    ['punctuation around a word is not part of it', 'daily (Jenkins).', 'Jenkins'],
    ['a slash pair asks for its new part only', 'with Redis/Terraform', 'Terraform'],
  ])('%s', (_, words, asked) => expect(add(words)).toEqual(ask(asked)));

  it.each([
    ['Docker from the skills list passes', 'with Docker'],
    ['the summary allows its words', 'in Python'],
    ['My skills allow their words', 'on Kafka'],
    ["the job's own lines allow their words", 'into Postgres'],
    ['a hyphenated word is a plain word', 'end-to-end'],
    ['a slash pair of allowed names passes', 'with Postgres/Redis'],
    ['a sign on its own says nothing', '&'],
  ])('%s', (_, words) => expect(add(words)).toEqual(ask()));

  it('the first word is exempt, unless it is all capitals', () => {
    expect(ai('unit', `Nightly: ${unit} automated`)).toEqual(ask());
    expect(ai('unit', `QA: ${unit} automated`)).toEqual(ask('QA'));
  });
  it('the term itself is not asked', () => expect(ai('unit', `${unit} CI/CD`, { spellings: ['CI/CD'] })).toEqual(ask()));

  it.each([
    ['$45K+/year', 'Sold plans at $45K+/year and €45K once'],
    ['£45K', 'Sold plans at $45K+/month and £45K once'],
  ])('a changed unit or currency asks: %s', (word, text) => expect(ai('fee', text, { spellings: ['plans'] })).toEqual(ask(word)));

  it('a note reads the lines of its own job', () => {
    const note = (job: string) => typed('', 'wrote Ansible', { lineId: null, job });
    expect(note('j2')).toEqual(ask());
    expect(note('j1')).toEqual(ask('Ansible'));
  });

  it('typed "automated tests" (plural, no term) is kept with no drop', () =>
    expect(typed('unit', 'Ran 250+ automated unit tests on every merge', { spellings: ['automated testing'], others: new Set(['unit']) })).toEqual(ask('250+')));
  it.each(['ISO 27001', 'OAuth 2.0', 'Python 3'])("a typed term's own figure is not asked: %s", (term) =>
    expect(typed('unit', `${unit}, ${term}`, { spellings: [term] })).toEqual(ask()));
  it.each([
    ['beside the term', `${unit}, Python 3 on 40 hosts`, '40'],
    ['in a longer word', `${unit}, Python 30`, '30'],
  ])('a new figure %s is still asked', (_, text, figure) => expect(typed('unit', text, { spellings: ['Python 3'] })).toEqual(ask(figure)));
  it("the old line's term does not answer for the same figure typed elsewhere", () =>
    expect(typed('unit', 'Ran Python 3 on 3 hosts', { old: 'Ran Python 3', spellings: ['Python 3'] })).toEqual(ask('3')));
  it('a figure before a term with a figure in its name keeps its own word', () =>
    expect(typed('unit', 'Ran 40 Python 3 hosts', { old: 'Ran 40 hosts', spellings: ['Python 3'] })).toEqual(ask('40')));
  it("AI text that adds a term's figure is still dropped", () => expect(add('Python 3', { spellings: ['automated', 'Python 3'] })).toEqual(drop('numbers changed')));
  it('typed 40% asks Check 40%', () => expect(typed('unit', `${unit} 40% sooner`)).toEqual(ask('40%')));
  it('typed Contoso asks, never drops', () => expect(typed('unit', `${unit} at Contoso`)).toEqual(ask('Contoso')));
  it('a typed record head asks in any case', () => expect(typed('unit', `${unit} at globex`)).toEqual(ask('Globex')));
  it('a typed line that only takes a number away asks nothing', () => expect(typed('unit', 'Ran unit tests on every merge')).toEqual(ask()));
  it.each([
    ['Wrote 250+ services', ['250+']],
    ['Wrote 20 unit tests', ['20']],
    ['Wrote 250+ services and 5 tools for 20 clients', ['250+', '5', '20']],
  ])('a figure typed onto other words asks: %s', (text, asked) =>
    expect(typed('unit', text, { old: 'Wrote 250+ unit tests for 20 services' })).toEqual(ask(...asked)));
  it('a figure cut out of a range asks', () => expect(typed('fast', 'Made builds 25x faster')).toEqual(ask('25x')));
  it.each([
    ['15ms-25ms', '25ms', '25'],
    ['5 to 10 engineers', '10 engineers', '10'],
  ])('what is left of %s asks', (old, text, asked) => expect(typed('unit', text, { old })).toEqual(ask(asked)));
  it.each(['%', '$', '€'])('a sign set apart from its figure asks: %s', (sign) =>
    expect(ai('other', `Cut automated cost by 40 ${sign}.`, { old: 'Cut cost by 40.', typed: true })).toEqual(ask(sign)));
  it('a range left whole is not asked', () =>
    expect(typed('fast', 'Cut steps, 15-25x faster', { old: 'Cut 5 steps, 15-25x faster' })).toEqual(ask()));
  it('a repeated figure that kept its word is not asked', () =>
    expect(typed('unit', 'Ran 5 servers', { old: 'Ran 5 apps and 5 servers' })).toEqual(ask()));

  const named = (name: string, text: string, old = 'Data: Postgres, Redis') =>
    checkChange({ ...ctx, known: [name] }, { lineId: 'data', job: null, old, text, spellings: [], typed: true, others: new Set() });
  it.each(['Redis and Postgres', 'Redis & Postgres', 'Redis or Postgres', 'Redis/Postgres', 'Redis, Postgres'])(
    'a known name whose parts the old line holds is not asked: %s',
    (name) => expect(named(name, `Data: ${name}`)).toEqual(ask()),
  );
  it("a known name with a part only the job's other lines hold asks", () =>
    expect(named('Redis and unit tests', 'Data: Redis and unit tests')).toEqual(ask('Redis and unit tests')));
  it('a part of several words passes as a whole phrase', () =>
    expect(named('Code review and mentoring', 'Did code review and mentoring', 'Did mentoring, then code review')).toEqual(ask()));
  it.each([
    ['React Native', 'Built automated React Native screens and modules', 'Built React screens on top of native modules'],
    ['SQL Server', 'Moved SQL reports to a new SQL Server', 'Moved SQL reports to a new server'],
    ['machine learning', 'machine learning labs', 'machine for learning labs'],
  ])('old words put together into a new name ask: %s', (name, text, old) => expect(named(name, text, old)).toEqual(ask(name)));
  it("a known name with a word only the job's other lines hold asks", () => expect(named('Unit Redis', 'Data: Unit Redis')).toEqual(ask('Unit Redis')));
  it('a known name with one new word asks', () => expect(named('Postgres queues', 'Data: Postgres queues')).toEqual(ask('Postgres queues')));
  it("the old line's words are not asked, even when the record no longer holds them", () =>
    expect(typed('unit', 'Ran Terraform daily', { old: 'Ran Terraform' })).toEqual(ask()));
  it('a phrase is asked once, not also word by word', () => {
    expect(typed('unit', `${unit} at Northwind Labs`)).toEqual(ask('Northwind Labs'));
    expect(typed('unit', `${unit} 2019 - 2021`)).toEqual(ask('2019 - 2021'));
  });
});
