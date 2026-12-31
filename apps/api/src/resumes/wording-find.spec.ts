import { describe, expect, it } from 'vitest';
import { WORDING_MAX_TERM, type StoredMatch } from '@jh/shared';
import { option } from '../skills/test-helpers';
import { findTerms } from './wording-find';

type Opt = { skill?: string; evidence?: string; listSkill?: string | null; match?: 'yes' | 'close' };
const item = (name: string, o: Opt = {}, need: 'required' | 'nice' = 'required') => ({
  name,
  need,
  importance: 'normal' as const,
  options: [{ ...option(o.skill ?? name, o.evidence), listSkill: o.listSkill ?? null, match: o.match ?? ('yes' as const), proven: false }],
  similarOk: false,
  quote: '',
});
const match = (items: StoredMatch['items']): StoredMatch => ({ items, mainLanguage: null, kindOfWork: null });
/** `n` jobs, numbered from `from`, each asking for the same items. */
const ask = (n: number, items: StoredMatch['items'], from = 1) =>
  Array.from({ length: n }, (_, i) => ({ jobId: from + i, match: match(items) }));
const find = (matches: ReturnType<typeof ask>, text = 'Sam Rivera built widgets', dismissed: string[] = []) =>
  findTerms({ text, matches, dismissed });
const all = (r: ReturnType<typeof find>) => [...r.worded, ...r.missing];
const terms = (r: ReturnType<typeof find>) => all(r).map((t) => [t.term, t.jobs]);

describe('findTerms', () => {
  it('a term asked by 3 jobs that the text lacks is found; 2 jobs is not', () => {
    // Job 1 asking twice is still one job.
    const r = find([...ask(3, [item(' Kafka '), item('Kafka')]), ...ask(2, [item('Redis')], 10), ...ask(1, [item('Redis')], 10)]);
    expect(terms(r)).toEqual([['Kafka', 3]]);
    expect(r.missing[0]).toMatchObject({ key: 'kafka', spellings: ['Kafka'], jobIds: [1, 2, 3], group: 'missing' });
  });

  it('a name too long to be answered in a save is no term, and one that just fits is', () => {
    const fits = 'k'.repeat(WORDING_MAX_TERM);
    expect(terms(find(ask(3, [item(fits), item('z'.repeat(WORDING_MAX_TERM + 1))])))).toEqual([[fits, 3]]);
  });

  it('only a required item with a yes option and a name counts', () => {
    const r = find(ask(3, [item('Kafka', {}, 'nice'), item('Redis', { match: 'close' }), item(' ')]));
    expect(all(r)).toEqual([]);
  });

  it('an item whose yes skill stands in the text is no miss (raw or skillKey: NodeJS vs Node.js)', () => {
    const items = [item('Node', { skill: 'NodeJS' })];
    expect(all(find(ask(3, items), 'APIs in Node.js'))).toEqual([]); // by skillKey
    expect(all(find(ask(3, items), 'APIs in NodeJS'))).toEqual([]); // raw
    expect(terms(find(ask(3, items), 'APIs in Nodestream'))).toEqual([['Node', 3]]);
    // The same letter typed two ways (one code point, or a letter and an accent).
    expect(all(find(ask(3, [item('Caf\u00e9')]), 'Cafe\u0301 tills'))).toEqual([]);
  });

  it('an item whose own name stands in the text is no miss (raw or skillKey)', () => {
    const named = (name: string, text: string) => all(find(ask(3, [item(name, { skill: 'streams' })]), text));
    expect(named('Golang', 'Wrote Golang tools')).toEqual([]); // raw: the key is "go"
    expect(named('Vue.js', 'Wrote Vue tools')).toEqual([]); // skillKey
  });

  it('an accented name typed two ways is one term', () => {
    const [one, two] = ['Caf\u00e9', 'Cafe\u0301'];
    const r = find([...ask(2, [item(one, { skill: 'tills' })]), ...ask(1, [item(two, { skill: 'tills' })], 10)]);
    expect(r.missing).toMatchObject([{ term: one, spellings: [one], jobs: 3 }]);
    // The list skill that joins two spellings, and a term kept off, are read the same way.
    const joined = [...ask(3, [item('Till', { listSkill: one })]), ...ask(3, [item('Till systems', { listSkill: two })], 10)];
    expect(terms(find(joined))).toEqual([['Till', 6]]);
    expect(find(ask(3, [item(one, { skill: 'tills' })]), undefined, [two]).kept).toHaveLength(1);
  });

  it('spellings merge without chains: agile / agile scrum / scrum', () => {
    const asks = (name: string, n: number, from: number) => ask(n, [item(name, { listSkill: 'Agile', skill: 'sprints' })], from);
    const r = find([...asks('agile', 5, 1), ...asks('agile scrum', 4, 10), ...asks('scrum', 3, 20)]);
    expect(terms(r)).toEqual([['agile', 9], ['scrum', 3]]);
    expect(all(r)[0]).toMatchObject({ key: 'agile', spellings: ['agile', 'agile scrum'] });
  });

  it('spellings merge only on a shared list skill', () => {
    const r = find([...ask(3, [item('cloud', { listSkill: 'AWS' })]), ...ask(3, [item('cloud security', { listSkill: 'IAM' })], 10)]);
    expect(terms(r)).toEqual([['cloud', 3], ['cloud security', 3]]);
  });

  it('HTML5 joins HTML: a trailing version is ignored', () => {
    // "v8" is all version: it is compared as it is, not as an empty word that stands in everything.
    const web = (name: string, n: number, from: number) => ask(n, [item(name, { listSkill: 'Web' })], from);
    const r = find([...web('HTML', 2, 1), ...web('HTML5', 2, 2), ...web('v8', 3, 10)]);
    expect(all(r).map((t) => [t.term, t.jobIds])).toEqual([['HTML', [1, 2, 3]], ['v8', [10, 11, 12]]]);
  });

  it('ties go by key and spelling, whatever order the jobs come in', () => {
    const jobs = [...ask(2, [item('NodeJS')]), ...ask(2, [item('Node.js')], 10), ...ask(4, [item('Kafka')], 20)];
    for (const order of [jobs, [...jobs].reverse()]) {
      const r = find(order);
      expect(terms(r)).toEqual([['Kafka', 4], ['Node.js', 4]]);
      expect(r.missing[0].jobIds).toEqual([20, 21, 22, 23]);
      expect(r.missing[1].spellings).toEqual(['Node.js', 'NodeJS']);
    }
    // Equally asked: the earlier key is the root.
    const pair = [...ask(3, [item('React Native', { listSkill: 'React' })]), ...ask(3, [item('React', { listSkill: 'React' })], 10)];
    for (const order of [pair, [...pair].reverse()]) expect(terms(find(order))).toEqual([['React', 6]]);
  });

  it('a job shows the term when any of its items does, under one spelling or two', () => {
    const items = [
      item('CI', { evidence: 'widgets', listSkill: 'Pipelines' }),
      item('CI', { listSkill: 'Pipelines' }),
      item('CI checks', { listSkill: 'Pipelines' }),
    ];
    expect(find(ask(3, items.slice(0, 2))).worded).toMatchObject([{ jobs: 3 }]);
    expect(find(ask(3, [items[0], items[2]])).worded).toMatchObject([{ spellings: ['CI', 'CI checks'] }]);
  });

  it('worded by majority; a tie is missing', () => {
    const shown = [item('CI', { evidence: 'Built  Widgets' })];
    const listed = [item('CI', { listSkill: 'widgets' })];
    const not = [item('CI', { evidence: 'ran gadgets' })];
    const worded = find([...ask(2, shown), ...ask(1, listed, 3), ...ask(2, not, 4)]);
    expect(worded.worded).toMatchObject([{ term: 'CI', jobs: 5, group: 'worded', hints: ['built widgets', 'ran gadgets', 'widgets'] }]);
    expect(worded.missing).toEqual([]);
    // Two of four: a tie.
    expect(find([...ask(2, shown), ...ask(2, not, 3)]).missing).toMatchObject([{ jobs: 4, group: 'missing' }]);
    // No evidence is not evidence in the text.
    expect(find(ask(3, [item('CI')])).missing).toMatchObject([{ hints: [] }]);
  });

  it('top 15 worded and top 8 missing, by jobs', () => {
    const many = (prefix: string, count: number, o: Opt, base: number) =>
      Array.from({ length: count }, (_, i) => ask(3 + i, [item(`${prefix}${String.fromCharCode(97 + i)}`, o)], base + i * 100)).flat();
    const r = find([...many('w', 17, { evidence: 'widgets' }, 0), ...many('m', 10, {}, 5000)]);
    expect(r.worded.map((t) => t.jobs)).toEqual(Array.from({ length: 15 }, (_, i) => 19 - i));
    expect(r.missing.map((t) => t.jobs)).toEqual(Array.from({ length: 8 }, (_, i) => 12 - i));
  });

  it('a dismissed term is skipped from both lists but returned in kept (I10)', () => {
    // "Amazon S3" is only a spelling of the merged term; "Redis" is asked by too few jobs to be kept.
    const r = find(
      [
        ...ask(3, [item('S3', { listSkill: 'AWS' })]),
        ...ask(1, [item('Amazon S3', { listSkill: 'AWS' })], 10),
        ...ask(3, [item('Kafka', { evidence: 'widgets' })], 20),
        ...ask(2, [item('Redis')], 30),
      ],
      undefined,
      ['amazon s3', 'KAFKA', 'Redis'],
    );
    expect(all(r)).toEqual([]);
    expect(r.kept.map((t) => [t.term, t.jobs, t.group])).toEqual([['S3', 4, 'missing'], ['Kafka', 3, 'worded']]);
  });
});
