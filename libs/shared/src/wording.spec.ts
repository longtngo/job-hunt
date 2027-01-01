import { describe, expect, it } from 'vitest';
import {
  Answer,
  kindOf,
  lineOf,
  numberTokens,
  openAsk,
  QUANTITY,
  usedBadge,
  wordDiff,
  type WordingChange,
  WordingDraft,
  WordingPut,
  isOut,
} from './wording';

const change = {
  old: 'Data: Postgres',
  ai: 'Data: PostgreSQL',
  text: 'Data: PostgreSQL',
  plus: ['Agile'],
  kind: 'reworded',
  status: 'new',
} as WordingChange;

describe('numberTokens', () => {
  it.each([
    ['Cut builds from 40 to 12 minutes', ['40→12 minutes']],
    ['Cut p99 2,480 → 910 ms', ['2,480→910 ms']],
    ['Cut p99 2,480 -> 910 ms', ['2,480→910 ms']],
    [
      'Served 250+ unit tests and $2.5K, 15-25x faster, 45% less',
      ['250+ unit', '$2.5K', '15', '25x faster', '45% less'],
    ],
    ['From $1,200.5 to 2 M (about 40) Users', ['$1,200.5→2 M', '40 users']],
    ['Fixed 10 Bugs on 4xlarge hosts', ['10 bugs', '4 xlarge']],
  ])('%s', (s, want) =>
    expect(numberTokens(s).map((t) => `${t.token} ${t.after}`.trim())).toEqual(
      want,
    ),
  );
});

it.each([
  ['from 40 ms to 12 ms', 'from 12 ms to 40 ms'],
  ['2,480ms → 910ms', '910ms → 2,480ms'],
])('a swap with units differs: %s', (s, swapped) => {
  const tokens = (t: string) =>
    numberTokens(t)
      .map((n) => n.token)
      .sort();
  expect(tokens(swapped)).not.toEqual(tokens(s));
});

it('QUANTITY knows each quantity word, as a whole word only', () => {
  const words =
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen ' +
    'eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands ' +
    'million millions billion dozen dozens several tens Half twice thrice double doubled doubling triple tripled ' +
    'quadruple quadrupled tenfold threefold n-fold percent';
  expect(words.split(' ').filter((w) => !QUANTITY.test(w))).toEqual([]);
  expect(
    ['someone', 'tenant', 'manifold', 'halfway', 'percentile'].filter((w) =>
      QUANTITY.test(w),
    ),
  ).toEqual([]);
});

it('wordDiff marks only the changed words', () => {
  expect(
    wordDiff(
      'Built REST services on Postgres',
      'Built REST APIs on PostgreSQL',
    ),
  ).toEqual({
    removed: [false, false, true, false, true],
    added: [false, false, true, false, true],
  });
  // Words that moved along are not changed ones.
  expect(wordDiff('Built the services daily', 'Built REST the daily')).toEqual({
    removed: [false, false, true, false],
    added: [false, true, false, false],
  });
  // A note has no old words.
  expect(wordDiff('', ' Led it ')).toEqual({
    removed: [],
    added: [true, true],
  });
});

it('wordDiff does not mark a word whose only change is the punctuation at its end', () => {
  expect(wordDiff('Vite, Storybook', 'Vite, Storybook, JavaScript')).toEqual({ removed: [false, false], added: [false, false, true] });
  expect(wordDiff('Led it. Ran: these; all', 'Led it, Ran these all.')).toEqual({ removed: Array(5).fill(false), added: Array(5).fill(false) });
  // Signs that belong to a word still count, and a bracket is a change.
  for (const [a, b] of [['C', 'C#'], ['C', 'C++'], ['NET', '.NET'], ['30K', '30K+'], ['Jest', '(Jest']])
    expect(wordDiff(a, b)).toEqual({ removed: [true], added: [true] });
});

it('lineOf: old words when status old, else text plus each plus term', () => {
  expect(lineOf(change)).toBe('Data: PostgreSQL, Agile');
  expect(lineOf({ ...change, status: 'old' })).toBe('Data: Postgres');
  // A + does not follow the line's last mark; with no + the line is as written.
  for (const end of ['.', ',', ';', '. ']) expect(lineOf({ ...change, text: `Data: PostgreSQL${end}` })).toBe('Data: PostgreSQL, Agile');
  expect(lineOf({ ...change, text: 'Data: PostgreSQL.', plus: [] })).toBe('Data: PostgreSQL.');
});

it('kindOf is derived: typed words win over the stored kind', () => {
  expect(kindOf(change)).toBe('Reworded');
  expect(kindOf({ ...change, kind: 'added' })).toBe('Added');
  expect(kindOf({ ...change, kind: 'added', text: 'Mine' })).toBe('Your words');
});

it('openAsk: words while not ok, null once ok or with no ask', () => {
  const ask = { words: ['40%'], ok: false };
  expect(openAsk({ ...change, ask })).toEqual(['40%']);
  expect(openAsk({ ...change, ask: { ...ask, ok: true } })).toBeNull();
  expect(openAsk(change)).toBeNull();
});

const used = { used: true, job: 'j1', note: 'n' };
const row = {
  id: 'c1',
  text: 't',
  checked: null,
  status: 'new',
  ok: false,
};
const kept = { term: 'Agile', answer: used };
const put = { updatedAt: 1, changes: [row], missing: [kept] };

// The body the browser sends: each row breaks one bound of an otherwise good one.
it.each([
  ['an extra key', { ...put, extra: 1 }],
  ['an extra change key', { ...put, changes: [{ ...row, ai: 'x' }] }],
  ['an extra missing key', { ...put, missing: [{ ...kept, jobs: 1 }] }],
  ['long text', { ...put, changes: [{ ...row, text: 'a'.repeat(2001) }] }],
  [
    'long checked',
    { ...put, changes: [{ ...row, checked: 'a'.repeat(2201) }] },
  ],
  ['an unknown status', { ...put, changes: [{ ...row, status: 'x' }] }],
  ['201 changes', { ...put, changes: Array(201).fill(row) }],
  ['a long term', { ...put, missing: [{ ...kept, term: 'a'.repeat(201) }] }],
  ['201 missing', { ...put, missing: Array(201).fill(kept) }],
])('WordingPut refuses %s', (_, body) => {
  expect(WordingPut.safeParse(put).success).toBe(true);
  expect(WordingPut.safeParse(body).success).toBe(false);
});

it.each([
  ['an extra key on kept off', { used: false, job: 'j1' }],
  ['an extra key on used', { ...used, more: 1 }],
  ['a long job id', { ...used, job: 'a'.repeat(41) }],
  ['a long note', { ...used, note: 'a'.repeat(2001) }],
])('Answer refuses %s', (_, answer) => {
  expect(Answer.safeParse(used).success).toBe(true);
  expect(Answer.safeParse(answer).success).toBe(false);
});

it('WordingPut trims typed text and notes before the bound', () => {
  const pad = (s: string) => `  ${s}  `;
  const got = WordingPut.parse({
    ...put,
    changes: [{ ...row, text: pad('a'.repeat(2000)) }],
    missing: [{ ...kept, answer: { ...used, note: pad('n') } }],
  });
  expect(got.changes[0].text).toBe('a'.repeat(2000));
  expect(got.missing[0].answer).toEqual(used);
});

describe('usedBadge', () => {
  const change = (over: Partial<WordingChange>): WordingChange => ({
    id: 'w', lineId: 'a', job: null, kind: 'added', terms: [], plus: [], old: 'Tools: Git', ai: 'Tools: Git', text: 'Tools: Git',
    reason: '', checked: null, status: 'new', ...over,
  });
  const badge = (...changes: Partial<WordingChange>[]) => usedBadge({ changes: changes.map(change) }, 'Agile');

  it('added when a line or a note prints the term, in any case', () => {
    expect(badge({ plus: ['Agile'] })).toBe('added');
    expect(badge({}, { lineId: null, job: 'j', old: '', ai: '', text: 'Ran agile teams' })).toBe('added');
  });
  it('taken out when only a card at its old words holds it', () => expect(badge({ plus: ['Agile'], status: 'old' })).toBe('taken out'));
  it('taken out when it stands only inside a longer word', () => expect(badge({ text: 'Tools: Agiler' })).toBe('taken out'));
});

describe('job draft changes (backlog 248)', () => {
  const c = { ...change, old: 'Ran builds', ai: '', text: '', plus: [], kind: 'out' } as WordingChange;

  it('is left out only at new words that print nothing', () => {
    expect(isOut(c)).toBe(true);
    expect(isOut({ ...c, status: 'old' })).toBe(false);
    expect(isOut({ ...c, old: '', status: 'old', kind: 'added' })).toBe(false);
  });

  it('names a change left out first, then your words, then its kind', () => {
    expect(kindOf({ ...c, ai: 'Ran builds', kind: 'moved' })).toBe('Left out');
    expect(kindOf({ ...c, ai: 'Ran builds', text: 'Ran them', kind: 'moved' })).toBe('Your words');
    expect(kindOf({ ...c, ai: 'Ran builds', text: 'Ran builds', kind: 'moved' })).toBe('Moved');
    expect(kindOf({ ...c, status: 'old' })).toBe('Left out');
  });

  it('a stored draft keeps the new fields', () => {
    const draft = {
      terms: [], jobs: 0, removed: 0,
      changes: [{ id: 'a', lineId: null, job: 'summary', kind: 'added', terms: [], plus: [], old: '', ai: 'x', text: 'x', reason: '', checked: null, status: 'new', after: null, facts: [{ id: 'l', text: 't' }], before: { text: 'y', status: 'old' } }],
      missing: [{ term: 'T', key: 't', spellings: ['T'], jobs: 1, home: null, answer: null, choices: ['A', 'B'], wrote: { fact: 'l', skill: { name: 'T', was: { name: 'T', counts: 'always' } } } }],
    };
    expect(WordingDraft.parse(draft)).toEqual(draft);
  });
});
