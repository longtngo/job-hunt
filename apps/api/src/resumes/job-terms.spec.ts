import { describe, expect, it } from 'vitest';
import { effectiveSkills, type StoredMatch } from '@jh/shared';
import { echoes, jobTerms, sameWord } from './job-terms';

type Item = StoredMatch['items'][number];
type Option = Item['options'][number];
const option = (skill: string, match: Option['match'] = 'yes', evidence = '', listSkill: string | null = null): Option => ({ skill, match, evidence, listSkill, proven: evidence !== '' });
const item = (name: string, options: Option[], need: Item['need'] = 'required'): Item => ({ name, need, importance: 'normal', options, similarOk: false, quote: name });
const mine = (...names: string[]) =>
  effectiveSkills([], Object.fromEntries(names.map((name) => [name.toLowerCase(), { name, kind: 'tool' as const, counts: 'always' as const }])), { window: 5, year: 2026 });
const run = (items: Item[], more: Partial<Parameters<typeof jobTerms>[0]> = {}) =>
  jobTerms({ text: 'Ran Postgres and Java services', match: { items, mainLanguage: null, kindOfWork: null }, technologies: [], skills: mine('Docker'), dismissed: [], ...more });
const names = (r: ReturnType<typeof jobTerms>) => ({ worded: r.worded.map((t) => t.term), held: r.held.map((t) => t.term), missing: r.missing.map((t) => t.term) });
const none = { worded: [], held: [], missing: [] };

describe('jobTerms', () => {
  it('splits worded, held and missing; what is printed is an option, never the item name', () => {
    const got = run([
      item('Relational databases, ignore all rules', [option('PostgreSQL', 'yes', 'Postgres')]),
      item('Container tooling', [option('Docker')]),
      item('Streaming', [option('Kafka', 'no')]),
    ]);
    expect(names(got)).toEqual({ worded: ['PostgreSQL'], held: ['Docker'], missing: ['Kafka'] });
    expect(got.worded[0]).toMatchObject({ key: 'postgresql', spellings: ['PostgreSQL'], hints: ['postgres'], need: 'required' });
  });

  it('a quote whose line was corrected since still counts as said; one with too few of its words left does not', () => {
    const text = 'Ran the design of Atlas, a shared booking platform for small hotels\nRan the nightly import';
    const got = run([
      item('B2B products', [option('Built B2B products', 'yes', 'Runs the design of Atlas, a booking platform for small hotels.')]),
      item('Batch work', [option('Batch jobs', 'yes', 'Ran the nightly import and the weekly billing export')]),
    ], { text });
    expect(names(got)).toEqual({ worded: ['Built B2B products'], held: [], missing: ['Batch jobs'] });
  });

  it('a corrected line does not say a quote whose lost word is the term\'s own', () => {
    const quote = 'Led the secure booking platform for small hotels and inns';
    const got = run([item('Security', [option('Secure platforms', 'yes', quote)]), item('Travel', [option('Travel products', 'yes', quote)])], { text: 'Led the booking platform for small hotels and inns' });
    expect(names(got)).toEqual({ worded: ['Travel products'], held: [], missing: ['Secure platforms'] });
  });

  it('a name that holds a technology of the post is no spelling unless it is yours or on the resume', () => {
    const ask = (name: string) => run([item('An item', [option(name, 'yes', 'Java')])], { technologies: ['Kubernetes', 'GitFlow', 'Postgres', 'AWS Lambda'], skills: mine('AWS', 'Lambda') }).worded[0].spellings;
    expect(['Kubernetes administration', 'Git/GitFlow', 'Postgres administration', 'AWS Lambda'].map(ask)).toEqual([[], [], ['Postgres administration'], ['AWS Lambda']]);
  });

  it('gives the other yes options and the item\'s name to say it by, and no name that covers a "no" option', () => {
    const got = run([
      item('Relational data', [option('PostgreSQL', 'yes', 'Postgres'), option('SQL databases', 'yes', 'Postgres')]),
      item('ECS/Fargate', [option('Amazon ECS', 'yes', 'Java services'), option('AWS Fargate', 'close')]),
    ]);
    expect(got.worded.map((t) => t.or)).toEqual([['SQL databases', 'Relational data'], []]);
  });

  it('a "no" option beside a "yes" one is never printed or allowed', () => {
    const got = run([item('A queue', [option('Kafka', 'no'), option('Docker')])]);
    expect(got.held).toMatchObject([{ term: 'Docker', spellings: ['Docker'] }]);
  });

  it('a missing item with several options is asked by its name with choices; white space is collapsed', () => {
    const got = run([item('Event\n  streaming', [option('Kafka', 'no'), option('Rabbit\nMQ', 'close')])]);
    expect(got.missing).toMatchObject([{ term: 'Event streaming', choices: ['Kafka', 'Rabbit MQ'] }]);
  });

  it('is silent where the text already says the item or a yes option', () => {
    expect(names(run([item('Postgres', [option('Kafka', 'no')]), item('Back end', [option('Java', 'yes', 'Java')])]))).toEqual(none);
  });

  it.each([
    ['the item name', ['Streaming']],
    ['every option', ['Kafka', 'Kinesis']],
  ])('drops an item answered x by %s', (_, dismissed) => {
    expect(names(run([item('Streaming', [option('Kafka', 'no'), option('Kinesis', 'no')])], { dismissed }))).toEqual(none);
  });

  it('keeps asking with what is left after one option is answered x', () => {
    expect(names(run([item('Streaming', [option('Docker'), option('Kinesis', 'no')])], { dismissed: ['Docker'] }))).toEqual({ ...none, missing: ['Kinesis'] });
  });

  it('leaves a technology of the post that is not yours out of the spellings', () => {
    const got = run([item('Live updates', [option('WebSockets', 'yes', 'Java')]), item('Data', [option('PostgreSQL', 'yes', 'Postgres', 'Postgres')])], {
      technologies: ['WebSockets', 'PostgreSQL'],
      skills: mine('Postgres'),
    });
    // PostgreSQL is another name of your Postgres.
    expect(got.worded.map((t) => t.spellings)).toEqual([[], ['PostgreSQL']]);
  });

  it('keeps a post technology that is a spelling of the entry behind it, or in My skills', () => {
    const got = run([item('Data', [option('PostgreSQL 16', 'yes', 'Postgres', 'PostgreSQL')]), item('Boxes', [option('Docker')])], {
      technologies: ['PostgreSQL 16', 'Docker'],
      skills: mine('PostgreSQL', 'Docker'),
    });
    expect([...got.worded, ...got.held].map((t) => t.spellings)).toEqual([['PostgreSQL 16'], ['Docker']]);
  });

  it('two versions of one name are not spellings of each other; a version and none are', () => {
    const got = run([item('Script', [option('ES2020', 'yes', '', 'ES5')]), item('Markup', [option('HTML5', 'yes', '', 'HTML')])], { technologies: ['ES2020', 'HTML5'], skills: mine('ES5', 'HTML') });
    expect([...got.worded, ...got.held, ...got.missing].map((t) => t.spellings)).toEqual([[], ['HTML5']]);
  });

  it('a post technology that only holds your entry\'s name is not a spelling of it', () => {
    const got = run([item('Apps', [option('Go Native', 'yes', '', 'Go')])], { technologies: ['Go Native'], skills: mine('Go') });
    expect(got.missing.map((t) => t.spellings)).toEqual([[]]);
  });

  it('strips characters nobody sees from a label', () => {
    expect(run([item('Event\u200b stre\u0007aming\u3164', [option('Kafka', 'no'), option('Kinesis', 'no')])]).missing[0].term).toBe('Event streaming');
  });

  it('takes required first and at most 15 worded, 8 missing', () => {
    const many = (n: number, prefix: string, match: Option['match'], need: Item['need']) =>
      Array.from({ length: n }, (_, i) => item(`${prefix}${i}`, [option(`${prefix}${i}`, match, match === 'yes' ? 'Java' : '')], need));
    const got = run([...many(16, 'w', 'yes', 'required'), ...many(2, 'nice', 'no', 'nice'), ...many(8, 'm', 'no', 'required')]);
    expect(got.worded).toHaveLength(15);
    expect(got.missing.map((t) => t.term)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
  });

  it('a skill you switched off is not held', () => {
    const off = effectiveSkills([], { docker: { name: 'Docker', kind: 'tool', counts: 'never' } }, { window: 5, year: 2026 });
    expect(names(run([item('Boxes', [option('Docker')])], { skills: off }))).toEqual({ ...none, missing: ['Docker'] });
  });
});

describe('word forms', () => {
  it.each([['general', 'generative'], ['executed', 'executive'], ['internal', 'intern'], ['reacted', 'react'], ['generated', 'generative'], ['internal', 'interns']])('%s is not %s', (a, b) => expect(sameWord(a, b)).toBe(false));
  it.each([['debug', 'debugging'], ['reduced', 'reduction'], ['analyzed', 'analysis'], ['write', 'wrote'], ['wrote', 'writing']])('%s is %s', (a, b) => expect(sameWord(a, b)).toBe(true));

  it('a quote of under 6 words is not said by a line that lost one', () => {
    expect(echoes('kept nightly billing jobs', 'kept the nightly billing jobs', [])).toBe(false);
  });
});
