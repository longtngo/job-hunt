import { effectiveScore, DEFAULT_WEIGHTS } from './your-scores';
import { copy } from './copy';
import {
  agreement,
  capLearned,
  differ,
  chipHits,
  normText,
  foldNotes,
  foldRatings,
  learnedLine,
  lessons,
  newLessons,
  lessonStats,
  nets,
  normalizeAdjustments,
  pairs,
  scoreBefore,
  type Agreement,
  type Pair,
  type RatingRow,
} from './learning';

type LineInput = Parameters<typeof learnedLine>[0];
const DAY = 86_400_000;
let nextId = 1;
/** One rating_events row; ids rise in call order unless given. */
const row = (jobId: number, kind: string, o: Partial<RatingRow> = {}): RatingRow => {
  const id = o.id ?? nextId++;
  return { id, jobId, kind, criterion: null, value: null, note: null, aiValue: null, aiScore: null, scoreRunId: null, source: null, at: id * 1000, ...o };
};
const score = (jobId: number, criterion: string, value: number | null, o: Partial<RatingRow> = {}) =>
  row(jobId, 'score', { criterion, value, aiValue: 5, aiScore: 5, ...o });
const note = (jobId: number, criterion: string, text: string | null, o: Partial<RatingRow> = {}) =>
  row(jobId, 'note', { criterion, note: text, ...o });
beforeEach(() => {
  nextId = 1;
});

describe('foldRatings', () => {
  it('Back then Undo ends where it began', () => {
    expect(foldRatings([score(1, 'pay', 6), score(1, 'pay', null, { source: 'back' }), score(1, 'pay', 6, { source: 'undo' })])).toEqual({ pay: 6 });
  });
  it('a null value clears the key', () => {
    expect(foldRatings([score(1, 'pay', 6), score(1, 'pay', null, { source: 'back' })])).toEqual({});
  });
  it('folds in id order, whatever order the rows come in, and only score rows', () => {
    const a = score(1, 'pay', 6, { id: 1 });
    const b = score(1, 'pay', 7, { id: 2 });
    expect(foldRatings([b, a, row(1, 'rescore', { id: 3, criterion: 'pay', value: 1 })])).toEqual({ pay: 7 });
  });
  it('a score row whose criterion is not a score key (unknown, or null) is skipped, never folded in', () => {
    expect(foldRatings([score(1, 'pay', 6), score(1, 'vibes', 9), score(1, 'toString', 3), row(1, 'score', { value: 4 })])).toEqual({ pay: 6 });
  });
});

describe('foldNotes', () => {
  it('the newest note per criterion wins, whatever order the rows come in', () => {
    const a = note(1, 'pay', 'first', { id: 1 });
    const b = note(1, 'pay', 'second', { id: 2 });
    expect(foldNotes([b, a])).toEqual({ pay: 'second' });
    expect(foldNotes([a, b])).toEqual({ pay: 'second' }); // both arms: the sort, not the input order, decides
  });
  it('a null note clears the criterion, and no rows fold to nothing', () => {
    expect(foldNotes([note(1, 'pay', 'x'), note(1, 'pay', null)])).toEqual({});
    expect(foldNotes([note(1, 'pay', 'x'), note(1, 'culture', null)])).toEqual({ pay: 'x' });
    expect(foldNotes([])).toEqual({});
  });
  it('only a note row on a breakdown key is folded: a score row carrying a note, an unknown key, a null key and another kind are skipped', () => {
    expect(
      foldNotes([
        note(1, 'pay', 'x'),
        row(1, 'score', { criterion: 'pay', value: 3, note: 'not a note' }),
        row(1, 'rescore', { criterion: 'pay', note: 'another kind' }),
        note(1, 'vibes', 'unknown key'),
        note(1, 'overall', 'not a criterion'),
        row(1, 'note'),
      ]),
    ).toEqual({ pay: 'x' });
  });
  it('note text comes back as stored, spaces and newlines included', () => {
    const text = 'a $b | c [d] * e -f\nsecond line';
    expect(foldNotes([note(1, 'pay', text)])).toEqual({ pay: text });
  });
  it('a prototype-shaped criterion is skipped, never folded in (the arm foldRatings has)', () => {
    // Object.keys, not toEqual: an own key named after an Object.prototype member is what the guard must refuse.
    expect(Object.keys(foldNotes([note(1, 'pay', 'x'), note(1, 'toString', 'proto'), note(1, 'constructor', 'proto')]))).toEqual(['pay']);
  });
});

describe('lessons', () => {
  it('lessonStats: lessons is rated jobs plus comment-only jobs, a job counted once', () => {
    const rows = [1, 2, 3].map((j) => score(j, 'overall', 6));
    const st = lessonStats(rows, [3, 4, 5]);
    expect(st.lessons).toBe(5);
    expect(st.rated.length).toBe(3);
    expect(lessonStats(rows).lessons).toBe(3);
  });
  it('weighs a rating 1, applied 0.5, ok 0.25, and a signal-only job is not rated', () => {
    const m = lessons([score(1, 'pay', 6), row(1, 'applied'), row(1, 'ok'), row(2, 'pass')]);
    expect(m.get(1)).toEqual({ jobId: 1, ratings: { pay: 6 }, signals: { ok: 1, moved_back: 0, applied: 1, pass: 0 }, weight: 1.75, rated: true });
    expect(m.get(2)).toMatchObject({ weight: 0.5, rated: false, ratings: {} });
  });
  it('a moved back counts 1, and an unknown kind counts nothing', () => {
    const m = lessons([row(1, 'moved_back'), row(1, 'rescore'), row(1, 'later_kind')]);
    expect(m.get(1)).toMatchObject({ weight: 1, signals: { moved_back: 1, ok: 0, applied: 0, pass: 0 } });
  });
  it('a job whose ratings were all cleared is not rated', () => {
    expect(lessons([score(1, 'pay', 6), score(1, 'pay', null)]).get(1)).toMatchObject({ rated: false, weight: 0 });
  });
});

describe('newLessons', () => {
  it('newLessons: +1 per comment past the comment cursor; its own pass row is not counted again', () => {
    const rows = [row(9, 'pass', { id: 10, statusEventId: 40 })];
    expect(newLessons(rows, 0, [{ jobId: 9, eventId: 40 }], 0)).toBe(1);
    expect(newLessons(rows, 0, [{ jobId: 9, eventId: 40 }], 40)).toBe(0.5);
    expect(newLessons(rows, 0)).toBe(0.5);
  });
  it('newLessons: a pass row already behind the cursor is not subtracted; only the matching comment is', () => {
    const rows = [row(9, 'pass', { id: 10, statusEventId: 40 }), row(8, 'pass', { id: 11, statusEventId: 41 })];
    expect(newLessons(rows, 10, [{ jobId: 9, eventId: 40 }, { jobId: 8, eventId: 41 }], 0)).toBe(2);
    expect(newLessons(rows, 0, [{ jobId: 9, eventId: 40 }, { jobId: 7, eventId: 99 }], 0)).toBe(2.5);
  });
  it("a data migration's cleared overall is no new lesson, past the cursor or not", () => {
    const rows = [score(1, 'overall', 6), score(2, 'overall', 4), score(2, 'pay', 6)];
    const cleared = [...rows, score(1, 'overall', null, { source: 'migration' }), score(2, 'overall', null, { source: 'migration' })];
    expect(newLessons(cleared, rows.at(-1)!.id)).toBe(0);
    expect(newLessons([...cleared, score(1, 'pay', 3)], rows.at(-1)!.id)).toBe(1); // a rating made after it still counts
  });
  it('five jobs rated after the cursor are 5', () => {
    expect(newLessons([1, 2, 3, 4, 5].map((j) => score(j, 'pay', 6)), 0)).toBe(5);
  });
  it("one job's five criteria are 1", () => {
    expect(newLessons(['skills', 'level', 'location', 'pay', 'culture'].map((k) => score(1, k, 6)), 0)).toBe(1);
  });
  it('Back and Undo after the cursor are 0', () => {
    const rows = [score(1, 'pay', 6), score(1, 'pay', null, { source: 'back' }), score(1, 'pay', 6, { source: 'undo' })];
    expect(newLessons(rows, 1)).toBe(0);
  });
  it('a flip-flop 6 → 7 → 6 is 0; a re-rating is 1', () => {
    expect(newLessons([score(1, 'pay', 6), score(1, 'pay', 7), score(1, 'pay', 6)], 1)).toBe(0);
    nextId = 1;
    expect(newLessons([score(1, 'pay', 6), score(1, 'pay', 7)], 1)).toBe(1);
  });
  it('20 OKs are 5; signals at or before the cursor do not count', () => {
    const oks = Array.from({ length: 20 }, (_, i) => row(i + 1, 'ok'));
    expect(newLessons(oks, 0)).toBe(5);
    expect(newLessons(oks, 4)).toBe(4);
  });
  it('a job cleared after the cursor is not a lesson', () => {
    expect(newLessons([score(1, 'pay', 6), score(1, 'pay', null)], 1)).toBe(0);
  });
});

describe('pairs (I6, I11)', () => {
  const none = () => null;
  const nobody = () => new Set<number>();
  it('Back + Undo keeps the original pair and its rated-at', () => {
    const p = pairs([score(1, 'pay', 6, { aiValue: 8, at: 111 }), score(1, 'pay', null, { source: 'back' }), score(1, 'pay', 6, { source: 'undo' })], none, nobody);
    expect(p).toEqual([{ jobId: 1, key: 'pay', value: 6, ai: 8, rowId: 1, scoreRunId: null, at: 111 }]);
  });
  it('Back then a new rating pairs the new row', () => {
    const p = pairs([score(1, 'pay', 6), score(1, 'pay', null, { source: 'back' }), score(1, 'pay', 7, { aiValue: 4 })], none, nobody);
    expect(p).toMatchObject([{ key: 'pay', value: 7, ai: 4, rowId: 3 }]);
  });
  it('pairs the newest no-source row holding the value', () => {
    const p = pairs([score(1, 'pay', 6, { aiValue: 1 }), score(1, 'pay', 7), score(1, 'pay', 6, { aiValue: 2 })], none, nobody);
    expect(p).toMatchObject([{ value: 6, ai: 2, rowId: 3 }]);
  });
  it('a key with only source rows is no cell and does not crash', () => {
    expect(pairs([score(1, 'pay', 6, { source: 'undo' }), score(1, 'level', 4, { source: 'back' }), score(1, 'level', 5, { source: 'undo' })], none, nobody)).toEqual([]);
  });
  it('a value only an Undo set is no cell', () => {
    expect(pairs([score(1, 'pay', 6), score(1, 'pay', 7, { source: 'undo' })], none, nobody)).toEqual([]);
  });
  it('a null ai_value falls back to ai_score; both null is no pair; overall pairs with ai_score', () => {
    const p = pairs(
      [
        score(1, 'pay', 6, { aiValue: null, aiScore: 4 }),
        score(2, 'pay', 6, { aiValue: null, aiScore: null }),
        score(3, 'overall', 6, { aiValue: 9, aiScore: 3 }),
      ],
      none,
      nobody,
    );
    expect(p.map((x) => [x.jobId, x.key, x.ai])).toEqual([
      [1, 'pay', 4],
      [3, 'overall', 3],
    ]);
  });
  it('drops a cell whose score run learned from this job; keeps a null run id and an unlearned run', () => {
    // Every run but 60 learned in run 3, so a null run id kept proves it is never looked up.
    const learned = (run: number) => (run === 60 ? null : 3);
    const sent = (id: number) => new Set(id >= 3 ? [1] : []);
    const p = pairs(
      [score(1, 'pay', 6, { scoreRunId: 50 }), score(2, 'pay', 6, { scoreRunId: 50 }), score(1, 'skills', 6, { scoreRunId: null }), score(1, 'level', 6, { scoreRunId: 60 })],
      learned,
      sent,
    );
    expect(p.map((x) => [x.jobId, x.key])).toEqual([
      [1, 'skills'],
      [1, 'level'],
      [2, 'pay'],
    ]);
  });
});

/** One counted job per entry: `within` sets a pair 0 off, else 5 off; rated `daysAgo` before NOW. */
const NOW = 1_000 * DAY;
const jobsOf = (spec: { within: boolean; daysAgo: number }[]): Pair[] =>
  spec.map((s, i) => ({ jobId: i + 1, key: 'pay', value: 5, ai: s.within ? 5 : 0, rowId: i + 1, scoreRunId: null, at: NOW - s.daysAgo * DAY }));
/** n jobs, oldest first, the first `w` of them within. */
const block = (n: number, w: number, startDays: number) => Array.from({ length: n }, (_, i) => ({ within: i < w, daysAgo: startDays - i * 0.01 }));

describe('agreement', () => {
  it('a criterion-only rating pairs its criterion, not the overall', () => {
    const rows = Array.from({ length: 12 }, (_, j) => score(j + 1, 'pay', 3, { aiValue: 8, aiScore: 3 }));
    const a = agreement(pairs(rows, () => null, () => new Set()), NOW);
    expect([a.counted, a.last, a.all]).toEqual([12, { within: 0, of: 10 }, { within: 0, of: 12 }]);
  });
  it('compares in integer tenths: 0 and 3 against 0.1 and 4.9 is within', () => {
    const p: Pair[] = [
      { jobId: 1, key: 'pay', value: 0, ai: 0.1, rowId: 1, scoreRunId: null, at: NOW - DAY },
      { jobId: 1, key: 'skills', value: 3, ai: 4.9, rowId: 2, scoreRunId: null, at: NOW - DAY },
    ];
    expect(agreement(p, NOW).all).toEqual({ within: 1, of: 1 });
    expect(agreement([{ ...p[0], ai: 1.1 }], NOW).all).toEqual({ within: 0, of: 1 });
    // The AI value is rounded to tenths first: 3 against 4.04 is 10 tenths off, within.
    expect(agreement([{ ...p[1], ai: 4.04 }], NOW).all).toEqual({ within: 1, of: 1 });
  });
  it('last is the 10 newest by rated-at; a re-rating moves a job to the front', () => {
    const p = jobsOf(block(11, 0, 20));
    p[0] = { ...p[0], ai: 5 };
    expect(agreement(p, NOW).last).toEqual({ within: 0, of: 10 });
    p.push({ ...p[0], key: 'skills', rowId: 99, at: NOW - 1 });
    expect(agreement(p, NOW).last).toEqual({ within: 1, of: 10 });
  });
  it('the trend has 7 weekly shares, oldest first, null for an empty week', () => {
    const t = agreement(
      jobsOf([
        { within: true, daysAgo: 48 },
        { within: true, daysAgo: 1 },
        { within: false, daysAgo: 2 },
        { within: true, daysAgo: 7 },
        { within: false, daysAgo: 3 },
        { within: true, daysAgo: 50 },
      ]),
      NOW,
    ).trend;
    expect(agreement(jobsOf([{ within: true, daysAgo: 0 }]), NOW).trend).toEqual([null, null, null, null, null, null, 1]);
    // Week 0 is [now - 49d, now - 42d); week 6 is [now - 7d, now): 50 days ago is out, 7 days ago is in the last week.
    expect(t).toEqual([1, null, null, null, null, null, 0.5]);
  });
  it('drop from 7 of 10 to 5 of 10 with 20 counted is set', () => {
    const a = agreement(jobsOf([...block(10, 7, 40), ...block(10, 5, 10)]), NOW);
    expect(a.dropped).toEqual({ within: 5, of: 10, wasWithin: 7, wasOf: 10 });
  });
  it('8 of 10 to 7 of 10 is not a drop', () => {
    expect(agreement(jobsOf([...block(10, 8, 40), ...block(10, 7, 10)]), NOW).dropped).toBeNull();
  });
  it('under 15 counted is never a drop', () => {
    expect(agreement(jobsOf([...block(4, 4, 40), ...block(10, 0, 10)]), NOW).dropped).toBeNull();
  });
  it('15 counted is enough', () => {
    expect(agreement(jobsOf([...block(5, 5, 40), ...block(10, 0, 10)]), NOW).dropped).toEqual({ within: 0, of: 10, wasWithin: 5, wasOf: 5 });
  });
  it('the previous window is the 10 before the last 10, not every older job', () => {
    expect(agreement(jobsOf([...block(5, 0, 60), ...block(10, 10, 40), ...block(10, 5, 10)]), NOW).dropped).toEqual({ within: 5, of: 10, wasWithin: 10, wasOf: 10 });
  });
  it('a previous window of 6 prints its real size', () => {
    expect(agreement(jobsOf([...block(6, 6, 40), ...block(10, 5, 10)]), NOW).dropped).toEqual({ within: 5, of: 10, wasWithin: 6, wasOf: 6 });
  });
});

describe('differ', () => {
  it('means value − ai per criterion, rounded to 0.1, all six, 0 when none', () => {
    const p = (key: Pair['key'], value: number, ai: number): Pair => ({ jobId: 1, key, value, ai, rowId: 1, scoreRunId: null, at: 0 });
    expect(differ([p('pay', 3, 5), p('pay', 4, 5.2), p('level', 8, 7.2), p('culture', 5, 5.04), p('overall', 0, 10)])).toEqual([
      { criterion: 'skills', delta: 0 },
      { criterion: 'level', delta: 0.8 },
      { criterion: 'location', delta: 0 },
      { criterion: 'pay', delta: -1.6 },
      { criterion: 'bonus_equity', delta: 0 },
      { criterion: 'culture', delta: 0 },
    ]);
  });
});

const BD = { skills: 5, level: 5, location: 5, pay: 2, culture: 5 };
describe('normalizeAdjustments (I15)', () => {
  const adj = (o: object) => ({ criterion: 'pay', delta: -1, preferenceId: 'p7', because: 'base over equity', ...o });
  it('keeps a known id and criterion, drops unknown ids, criteria and shapes, keeps the first per (preference, criterion)', () => {
    // Each malformed item comes before the valid (p7, pay) one, so letting any through changes the first kept item.
    const out = normalizeAdjustments(
      [
        adj({ preferenceId: 'p8' }),
        adj({ preferenceId: '7', because: 'bad id' }),
        adj({ preferenceId: 'p7x', because: 'bad id' }),
        adj({ preferenceId: 'xp7', because: 'bad id' }),
        adj({ preferenceId: 'p07', because: 'bad id' }),
        adj({ criterion: 'overall' }),
        adj({ delta: 'big' }),
        adj({ delta: Infinity }),
        adj({ because: 5 }),
        null,
        'p7',
        adj({}),
        adj({ delta: 3 }),
        adj({ criterion: 'skills', preferenceId: 'p9', delta: 2 }),
      ],
      [7, 9],
      BD,
    );
    expect(out).toEqual([
      { criterion: 'pay', delta: -1, preferenceId: 7, because: 'base over equity' },
      { criterion: 'skills', delta: 2, preferenceId: 9, because: 'base over equity' },
    ]);
  });
  it('I2: an adjustment on a criterion with no AI value (null or absent) is dropped, the others kept; a number keeps it', () => {
    const raw = [adj({}), adj({ criterion: 'bonus_equity', delta: -2 })];
    const crit = (bd: never) => normalizeAdjustments(raw, [7], bd).map((a) => a.criterion);
    expect(crit({ ...BD, bonus_equity: null } as never)).toEqual(['pay']);
    expect(crit(BD as never)).toEqual(['pay']);
    expect(crit({ ...BD, bonus_equity: 6 } as never)).toEqual(['pay', 'bonus_equity']);
  });
  it('an output with no breakdown keeps none', () => {
    expect(normalizeAdjustments([adj({})], [7], undefined)).toEqual([]);
  });
  it('cuts because to 60 characters, without splitting a character', () => {
    const [a] = normalizeAdjustments([adj({ because: '😀'.repeat(70) })], [7], BD);
    expect(Array.from(a.because)).toHaveLength(60);
    expect(a.because).toBe(`${'😀'.repeat(59)}…`);
  });
  it('cuts a long reason at a word boundary with an ellipsis, within 60 characters', () => {
    const long = 'a growth-stage startup that warrants bigger pen than the base shows';
    const [a] = normalizeAdjustments([adj({ because: long })], [7], BD);
    expect(a.because).toBe('a growth-stage startup that warrants bigger pen than the…');
    expect(Array.from(a.because).length).toBeLessThanOrEqual(60);
    // exactly 60, and 61 with the limit falling on a space, are handled at the edges
    const sixty = 'x'.repeat(59) + 'y';
    expect(normalizeAdjustments([adj({ because: sixty })], [7], BD)[0].because).toBe(sixty);
    const edge = `${'word '.repeat(11)}tail`; // 59 chars then " tail"
    expect(normalizeAdjustments([adj({ because: `${edge} more` })], [7], BD)[0].because).toBe(`${'word '.repeat(11)}tail…`);
  });
});

describe('capLearned (R2)', () => {
  const sc = (o: object = {}) => ({ score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 7, level: 7, location: 7, pay: 4, culture: 7 }, ...o }) as never;
  const a = (criterion: string, delta: number, preferenceId = 1) => ({ criterion, delta, preferenceId, because: 'b' }) as never;
  const all = () => true;
  it('capLearned keeps a learned-hit cap after a cut adjustment', () => {
    const r = capLearned(sc({ score: 2, dealbreakersHit: ['Post requires C#/.NET as the primary language'], learnedHits: [{ id: 7, text: 'Post requires C#/.NET as the primary language' }] }), [a('pay', -3)], { pay: { lower: -2 } }, all);
    expect(r.scored.score).toBeLessThanOrEqual(2);
  });
  it('cuts to the bias and puts the rest back into the breakdown and a fifth into the score', () => {
    const r = capLearned(sc(), [a('pay', -3)], { pay: { lower: -2 } }, all);
    expect(r.adjustments).toEqual([a('pay', -2)]);
    expect(r.scored.breakdown?.pay).toBe(5);
    expect(r.scored.score).toBe(7.2);
  });
  it('the sum per criterion stays within the bias; a second preference gets what is left', () => {
    const r = capLearned(sc(), [a('pay', -1.5, 1), a('pay', -1.5, 2), a('pay', -1, 3)], { pay: { lower: -2 } }, all);
    expect(r.adjustments.map((x) => x.delta)).toEqual([-1.5, -0.5]);
  });
  it('against the bias, on a criterion with none, or zero: dropped', () => {
    expect(capLearned(sc(), [a('pay', 1), a('culture', -1), a('skills', 0)], { pay: { lower: -2 } }, all).adjustments).toEqual([]);
  });
  it('within the bias nothing changes, and the same objects come back', () => {
    const s = sc();
    const adj = a('pay', -1);
    const r = capLearned(s, [adj], { pay: { lower: -2 } }, all);
    expect(r.adjustments[0]).toBe(adj);
    expect(r.scored).toEqual(s);
  });
  it('a preference not taught by the ratings is not cut', () => {
    expect(capLearned(sc(), [a('pay', -3, 9)], {}, (id) => id !== 9).adjustments).toEqual([a('pay', -3, 9)]);
  });
  it('a dealbreaker keeps the score at 2 or less', () => {
    expect(capLearned(sc({ score: 2, dealbreakersHit: ['x'] }), [a('pay', -3)], { pay: { lower: -2 } }, all).scored.score).toBe(2);
  });
  it('a dealbreaker score is not moved by cutting a boost: the clamp already sits on it (it read 1.4, not 2)', () => {
    const r = capLearned(sc({ score: 2, dealbreakersHit: ['x'], breakdown: { skills: 7, level: 7, location: 7, pay: 8, culture: 7 } }), [a('pay', 4)], { pay: { higher: 1 } }, all);
    expect(r.adjustments.map((x) => x.delta)).toEqual([1]);
    expect(r.scored.score).toBe(2);
  });
  it('a dealbreaker score under the cap moves with a cut (penalty cut: 0.9 -> 1.3), still never over 2', () => {
    const r = capLearned(sc({ score: 0.9, dealbreakersHit: ['x'], breakdown: { skills: 7, level: 7, location: 7, pay: 3, culture: 7 } }), [a('pay', -3)], { pay: { lower: -1 } }, all);
    expect(r.scored.score).toBe(1.3);
    expect(capLearned(sc({ score: 1.9, dealbreakersHit: ['x'], breakdown: { skills: 7, level: 7, location: 7, pay: 3, culture: 7 } }), [a('pay', -5)], { pay: { lower: -1 } }, all).scored.score).toBe(2);
  });
  it('a taught cut beside a written adjustment keeps stored = before + kept net', () => {
    const r = capLearned(sc({ breakdown: { skills: 7, level: 7, location: 7, pay: 8.5, culture: 7 } }), [a('pay', -1.8, 3), a('pay', 2.4, 1)], {}, (id) => id === 1);
    expect(r.adjustments.map((x) => x.delta)).toEqual([-1.8]);
    expect(r.scored.breakdown?.pay).toBe(6.1);
  });
  it('no breakdown: the adjustments are cut, nothing else moves', () => {
    const r = capLearned(sc({ breakdown: undefined }), [a('pay', -3)], { pay: { lower: -2 } }, all);
    expect(r.adjustments).toEqual([a('pay', -2)]);
    expect(r.scored.score).toBe(7);
  });
});

describe('capLearned with no AI bonus_equity (I2)', () => {
  const bd = { skills: 7, level: 7, location: 7, pay: 4, culture: 7 };
  const sc = (breakdown: object) => ({ score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown }) as never;
  const a = (criterion: string, delta: number, preferenceId = 1) => ({ criterion, delta, preferenceId, because: 'b' }) as never;
  const bias = { pay: { lower: -2 }, bonus_equity: { lower: -1 } };
  const adjs = [a('pay', -3), a('bonus_equity', -3, 2)];
  const withNumber = capLearned(sc({ ...bd, bonus_equity: 6 }), adjs, bias, () => true);
  it('a number applies both', () => {
    expect(withNumber.adjustments).toHaveLength(2);
    expect(withNumber.scored.breakdown?.bonus_equity).toBe(8);
  });
  for (const [name, breakdown] of [['null', { ...bd, bonus_equity: null }], ['absent', bd]] as const) {
    it(`${name}: bonus_equity stays as it was, pay matches the number case, the score is finite`, () => {
      const r = capLearned(sc(breakdown), adjs, bias, () => true);
      expect(r.scored.breakdown?.bonus_equity).toBe((breakdown as { bonus_equity?: null }).bonus_equity);
      expect(r.scored.breakdown).toHaveProperty('pay', withNumber.scored.breakdown?.pay);
      expect(Number.isFinite(r.scored.score)).toBe(true);
    });
  }
  it('absent stays absent (no key invented)', () => {
    expect(capLearned(sc(bd), adjs, bias, () => true).scored.breakdown).not.toHaveProperty('bonus_equity');
  });
});

describe('scoreBefore (I5)', () => {
  it('takes a fifth of the nets back, not a sixth', () => {
    expect(scoreBefore(7, { pay: -1 })).toBe(7.2);
  });
});

describe('nets', () => {
  const a = (criterion: 'pay' | 'skills', delta: number, preferenceId = 1) => ({ criterion, delta, preferenceId, because: '' });
  it('is order-free: the net is clamped, not each delta', () => {
    expect(nets([a('pay', -3), a('pay', 4)], BD)).toEqual({ pay: 1 });
    expect(nets([a('pay', 4), a('pay', -3)], BD)).toEqual({ pay: 1 });
  });
  it('clamps so stored − net stays in 0-10, both ways', () => {
    expect(nets(Array.from({ length: 8 }, () => a('pay', 10)), { ...BD, pay: 10 })).toEqual({ pay: 10 });
    expect(nets([a('pay', -20)], BD)).toEqual({ pay: -8 });
  });
  it('float residue nets to 0 in either order', () => {
    const d = [a('pay', 0.1), a('pay', 0.2), a('pay', -0.3)];
    expect(nets(d, BD)).toEqual({ pay: 0 });
    expect(nets([...d].reverse(), BD)).toEqual({ pay: 0 });
  });
  it('I2: never lists a criterion whose value is not a number', () => {
    const b = (v: unknown) => nets([a('pay', -1), { criterion: 'bonus_equity', delta: -2, preferenceId: 1, because: '' }], { ...BD, ...(v === undefined ? {} : { bonus_equity: v }) } as never);
    expect(b(null)).toEqual({ pay: -1 });
    expect(b(undefined)).toEqual({ pay: -1 });
    expect(b(6)).toEqual({ pay: -1, bonus_equity: -2 });
  });
  it('lists only criteria with adjustments', () => {
    expect(nets([a('skills', 1), a('skills', -1)], BD)).toEqual({ skills: 0 });
  });
});

describe('learnedLine', () => {
  const NEWEST: NonNullable<LineInput['newest']> = { score: 4, breakdown: BD, dealbreakersHit: [], learned: { sent: [7, 8], runId: 3, adjustments: [] } };
  const base: LineInput = {
    noAdjust: false,
    scoreLive: false,
    newest: NEWEST,
    previous: null,
    deleted: new Set(),
    rated: 6,
    use: true,
    active: 2,
    dropped: null,
    mine: {},
    weights: DEFAULT_WEIGHTS,
  };
  const adj = (criterion: 'pay' | 'level' | 'skills', delta: number, preferenceId: number, because: string) => ({ criterion, delta, preferenceId, because });
  const withAdj = (adjustments: ReturnType<typeof adj>[], o: Partial<NonNullable<LineInput['newest']>> = {}): LineInput => ({
    ...base,
    newest: { ...NEWEST, learned: { sent: [7, 8], runId: 3, adjustments }, ...o },
  });
  const DROP: Agreement['dropped'] = { within: 5, of: 10, wasWithin: 8, wasOf: 10 };

  it('(1) not adjusted at your request: done, live, rescore', () => {
    expect(learnedLine({ ...base, noAdjust: true, newest: { ...NEWEST, learned: undefined } })).toEqual({ kind: 'noAdjust', state: 'done' });
    expect(learnedLine({ ...base, noAdjust: true, newest: { ...NEWEST, learned: { sent: [], runId: null, adjustments: [] } } })).toEqual({ kind: 'noAdjust', state: 'done' });
    expect(learnedLine({ ...base, noAdjust: true, scoreLive: true })).toEqual({ kind: 'noAdjust', state: 'live' });
    expect(learnedLine({ ...base, noAdjust: true })).toEqual({ kind: 'noAdjust', state: 'rescore' });
    expect(learnedLine({ ...base, noAdjust: true, newest: null })).toEqual({ kind: 'noAdjust', state: 'rescore' });
  });
  it('(2) adjusted: one item per criterion with its clamped net and becauses, and the arrow', () => {
    const l = learnedLine({ ...withAdj([adj('pay', -1, 7, 'base over equity'), adj('level', 2, 8, 'Staff scope'), adj('pay', -2, 8, 'cash')]), dropped: DROP });
    expect(l).toEqual({
      kind: 'adjusted',
      items: [
        { criterion: 'level', net: 2, because: 'Staff scope' },
        { criterion: 'pay', net: -3, because: 'base over equity; cash' },
      ],
      before: 4.6, // level 3, pay 5 with nothing learned: (5+3+5+5+5)/5
      after: 4.4, // the breakdown's mean, as the tile shows it; not the AI's own 4
      deletedShaped: false,
      dropped: DROP,
    });
  });
  it('(2) with the match used: no numbers, Skills not named, nothing left is no line', () => {
    const run = (adjustments: ReturnType<typeof adj>[], o: Partial<LineInput> = {}) => learnedLine({ ...withAdj(adjustments), byMatch: true, ...o });
    const skills = adj('skills', 1, 8, 'Go');
    const pay = adj('pay', -2, 7, 'base');
    expect(run([skills, pay])).toMatchObject({ kind: 'adjusted', before: null, items: [{ criterion: 'pay', net: -2, because: 'base' }], deletedShaped: false });
    expect((run([skills, pay]) as { items: unknown[] }).items).toHaveLength(1);
    expect(run([skills])).toBeNull();
    // A deleted preference that only moved Skills: not named, and it did not shape the number shown.
    expect(run([skills, pay], { deleted: new Set([8]) })).toMatchObject({ kind: 'adjusted', deletedShaped: false });
    expect(run([skills], { deleted: new Set([8]) })).toBeNull();
    expect(run([skills, pay], { deleted: new Set([7]) })).toEqual({ kind: 'deletedOnly' });
    const previous = (a: ReturnType<typeof adj>[]) => ({ breakdown: BD, learned: { sent: [7, 8], runId: 3, adjustments: a } });
    const deleted = new Set([7, 8]);
    expect(run([], { previous: previous([skills]), deleted })).toEqual({ kind: 'nothing', deletedGone: null });
    expect(run([], { previous: previous([skills, pay]), deleted })).toEqual({ kind: 'nothing', deletedGone: 'pay' });
    // Without the match Skills is named as ever.
    expect(learnedLine(withAdj([skills]))).toMatchObject({ kind: 'adjusted', items: [{ criterion: 'skills' }] });
    expect(learnedLine({ ...base, previous: previous([skills]), deleted })).toEqual({ kind: 'nothing', deletedGone: 'skills' });
  });
  it('(2) the numbers are the tile\'s: with weights, your own scores and the dealbreaker cap', () => {
    const adjustments = [adj('pay', -2, 7, 'x')];
    const tile = (o: Partial<NonNullable<LineInput['newest']>>, mine: LineInput['mine'], weights: LineInput['weights']) =>
      effectiveScore({ ...NEWEST, ...o }, mine, weights).score;
    const weights = { ...DEFAULT_WEIGHTS, pay: 5 };
    expect(learnedLine({ ...withAdj(adjustments), weights })).toMatchObject({ before: 4.4, after: tile({}, {}, weights) });
    expect(tile({}, {}, weights)).toBe(3.3);
    const mine = { skills: 10 };
    expect(learnedLine({ ...withAdj(adjustments), mine })).toMatchObject({ before: 5.8, after: tile({}, mine, DEFAULT_WEIGHTS) });
    // Both capped at 2, your own rating over the only criterion moved, a weight of 0 on it: the tile would not have moved, so no totals.
    for (const i of [
      withAdj(adjustments, { dealbreakersHit: ['on-site'] }),
      { ...withAdj(adjustments), mine: { pay: 8 } },
      { ...withAdj(adjustments), weights: { ...DEFAULT_WEIGHTS, pay: 0 } },
    ]) expect(learnedLine(i)).toMatchObject({ kind: 'adjusted', before: null, items: [{ criterion: 'pay' }] });
    // A cap that only the earlier score reached still reads off the tile: 2 before, 1.5 now.
    expect(learnedLine(withAdj([adj('pay', -2, 7, 'x')], { dealbreakersHit: ['on-site'], breakdown: { skills: 2, level: 2, location: 2, pay: 0, culture: 2 } }))).toMatchObject({ before: 2, after: 1.6 });
  });
  it('(2) a deleted preference is left out of the list but keeps its share of the arrow', () => {
    const l = learnedLine({ ...withAdj([adj('pay', -1, 7, 'base'), adj('level', 2, 8, 'scope')]), deleted: new Set([8]) });
    expect(l).toEqual({ kind: 'adjusted', items: [{ criterion: 'pay', net: -1, because: 'base' }], before: 4.2, after: 4.4, deletedShaped: true, dropped: null });
  });
  it('(2) a deleted preference that nets to 0 on this job did not shape it; one that moves a listed net did', () => {
    const own = learnedLine({ ...withAdj([adj('pay', -1, 7, 'base'), adj('level', 1, 8, 'a'), adj('level', -1, 8, 'b')]), deleted: new Set([8]) });
    expect(own).toMatchObject({ kind: 'adjusted', items: [{ criterion: 'pay', net: -1, because: 'base' }], deletedShaped: false });
    const clamped = learnedLine({ ...withAdj([adj('level', -1, 7, 'base'), adj('pay', 5, 8, 'x')], { breakdown: { ...BD, pay: 0 } }), deleted: new Set([8]) });
    expect(clamped).toMatchObject({ kind: 'adjusted', deletedShaped: false });
    const same = learnedLine({ ...withAdj([adj('pay', -1, 7, 'base'), adj('pay', -1, 8, 'cash')]), deleted: new Set([8]) });
    expect(same).toMatchObject({ kind: 'adjusted', items: [{ criterion: 'pay', net: -1, because: 'base' }], deletedShaped: true });
  });
  it('(2) every adjustment from a deleted preference: that line alone', () => {
    expect(learnedLine({ ...withAdj([adj('pay', -1, 7, 'base')]), deleted: new Set([7]) })).toEqual({ kind: 'deletedOnly' });
  });
  it('(3) sent preferences that changed nothing, including nets clamped to 0 and a run with no breakdown', () => {
    expect(learnedLine(base)).toEqual({ kind: 'nothing', deletedGone: null });
    expect(learnedLine(withAdj([adj('pay', 1, 7, 'x'), adj('pay', -1, 8, 'y')]))).toEqual({ kind: 'nothing', deletedGone: null });
    const residue = [adj('pay', 0.1, 7, 'x'), adj('pay', 0.2, 8, 'y'), adj('pay', -0.3, 7, 'z')];
    expect(learnedLine(withAdj(residue))).toEqual({ kind: 'nothing', deletedGone: null });
    expect(learnedLine(withAdj([...residue].reverse()))).toEqual({ kind: 'nothing', deletedGone: null });
    expect(learnedLine(withAdj([adj('pay', 5, 7, 'x')], { breakdown: { ...BD, pay: 0 } }))).toEqual({ kind: 'nothing', deletedGone: null });
    expect(learnedLine(withAdj([adj('pay', -1, 7, 'x')], { breakdown: undefined }))).toEqual({ kind: 'nothing', deletedGone: null });
  });
  it('(3) names the criterion of a now-deleted preference from the previous score run', () => {
    const prev = { breakdown: BD, learned: { sent: [7, 8], runId: 3, adjustments: [adj('pay', -1, 7, 'x'), adj('level', 1, 8, 'y')] } };
    expect(learnedLine({ ...base, previous: prev, deleted: new Set([8]) })).toEqual({ kind: 'nothing', deletedGone: 'level' });
    expect(learnedLine({ ...base, previous: prev })).toEqual({ kind: 'nothing', deletedGone: null });
  });
  it('a previous score run with no adjustments (the note showed on it already) names nothing', () => {
    expect(learnedLine({ ...base, previous: { breakdown: BD, learned: { sent: [7], runId: 3, adjustments: [] } }, deleted: new Set([7]) })).toEqual({ kind: 'nothing', deletedGone: null });
    expect(learnedLine({ ...base, previous: { breakdown: BD, learned: undefined }, deleted: new Set([7]) })).toEqual({ kind: 'nothing', deletedGone: null });
    // P1: with no adjustment to check, the deleted set is never asked for.
    const unasked = { ...base, previous: { breakdown: BD, learned: { sent: [7], runId: 3, adjustments: [] } }, get deleted(): Set<number> { throw new Error('read'); } };
    expect(learnedLine(unasked)).toEqual({ kind: 'nothing', deletedGone: null });
  });
  it('a deleted preference whose adjustment netted 0 (or clamped to nothing) in the previous run is not named; one that moved a net is', () => {
    const run = (adjustments: ReturnType<typeof adj>[], breakdown = BD) => ({ breakdown, learned: { sent: [7, 8], runId: 3, adjustments } });
    const even = run([adj('pay', 1, 8, 'a'), adj('pay', -1, 8, 'b'), adj('level', -1, 7, 'c')]);
    expect(learnedLine({ ...base, previous: even, deleted: new Set([8]) })).toEqual({ kind: 'nothing', deletedGone: null });
    const clamped = run([adj('pay', 5, 8, 'x')], { ...BD, pay: 0 });
    expect(learnedLine({ ...base, previous: clamped, deleted: new Set([8]) })).toEqual({ kind: 'nothing', deletedGone: null });
    const later = run([adj('pay', 1, 8, 'a'), adj('pay', -1, 8, 'b'), adj('level', 1, 8, 'c')]);
    expect(learnedLine({ ...base, previous: later, deleted: new Set([8]) })).toEqual({ kind: 'nothing', deletedGone: 'level' });
    expect(learnedLine({ ...base, previous: { learned: run([adj('pay', -1, 8, 'x')]).learned }, deleted: new Set([8]) })).toEqual({ kind: 'nothing', deletedGone: null });
  });
  it('(4) sent none: below 5, switch off, nothing learned, scored before', () => {
    const none = { ...base, newest: { ...NEWEST, learned: undefined } };
    const prev = { breakdown: BD, learned: { sent: [7], runId: 3, adjustments: [adj('pay', -1, 7, 'x')] } };
    expect(learnedLine({ ...none, rated: 0 })).toEqual({ kind: 'below', rated: 0, deletedGone: null });
    expect(learnedLine({ ...none, rated: 4, previous: prev, deleted: new Set([7]) })).toEqual({ kind: 'below', rated: 4, deletedGone: 'pay' });
    expect(learnedLine({ ...none, use: false })).toEqual({ kind: 'off', deletedGone: null });
    expect(learnedLine({ ...none, active: 0 })).toEqual({ kind: 'noPrefs', deletedGone: null });
    expect(learnedLine(none)).toEqual({ kind: 'scoredBefore', deletedGone: null });
    expect(learnedLine({ ...base, newest: null })).toEqual({ kind: 'scoredBefore', deletedGone: null });
    expect(learnedLine({ ...base, newest: { ...NEWEST, learned: { sent: [], runId: null, adjustments: [] } } })).toEqual({ kind: 'scoredBefore', deletedGone: null });
  });
});

describe('copy.learning, word for word from the design and the agreed UI', () => {
  const l = copy.learning;
  it('detail line', () => {
    expect(l.noAdjust.done).toBe("Not adjusted for this job, at your request. The AI's own score shows.");
    expect(l.noAdjust.live).toBe('Not adjusted for this job, at your request. Re-scoring without your preferences…');
    expect(l.noAdjust.rescore).toBe("Not adjusted for this job, at your request. Re-score to show the AI's own score.");
    expect(l.deletedShaped).toBe('A preference you deleted shaped this score. Re-score to drop it.');
    expect(l.matchedOnly(5)).toBe("On only 5 of your last 10 rated jobs were the AI's scores within 1 point of yours on average.");
    expect(l.nothing).toBe('Not adjusted: nothing the scorer learned changes this job.');
    expect(l.below(0)).toBe('Not adjusted. Rate this job yourself to start teaching the scorer.');
    expect(l.below(3)).toBe('Not adjusted yet: the scorer has learned from 3 of 5 jobs. Rate or comment on 2 more jobs before they change scores.');
    expect(l.below(4)).toBe('Not adjusted yet: the scorer has learned from 4 of 5 jobs. Rate or comment on 1 more job before they change scores.');
    expect(l.off).toBe('Not adjusted: Use these when scoring is off.');
    expect(l.noPrefs).toBe('Not adjusted: the scorer has nothing learned to use yet.');
    expect(l.scoredBefore).toBe('Scored before the scorer learned from your ratings. Re-score to adjust it.');
    expect(l.deletedGone('level')).toBe('The level preference you deleted no longer applies here.');
    expect([l.rescore, l.adjustAgain, l.seeLearned, l.dontAdjust]).toEqual(['Re-score', 'Adjust it again', 'See what the scorer learned', "Don't adjust this job"]);
  });
  it('profile', () => {
    expect(l.title).toBe('How the scorer learns from you');
    expect(l.few(3)).toBe('3 jobs rated or commented on. Not enough to learn from yet.');
    expect(l.fewMore(3)).toBe('2 more and the scorer starts using them.');
    expect(l.agreement(8, 10, 19, 25)).toBe("On 8 of your last 10 rated jobs, the AI's scores for what you rated were within 1 point of yours on average (19 of all 25).");
    expect(l.dropped(5, 10, 8, 10)).toBe('within 1 point of your ratings on average on 5 of your last 10 rated jobs, down from 8 of 10.');
    expect(l.learnAgain(31)).toBe('Learn again from all 31 ratings');
    expect([l.differHigher, l.differLower]).toEqual(['You rate higher than the AI by', 'You rate lower than the AI by']);
    expect(l.chip.waiting(1, 2)).toBe('Waiting for more comments (1 of 2)');
    expect(l.chip.paused(1)).toBe('Paused: you moved back 1 job it filtered');
    expect(l.warn.ignored('note', 'no remote')).toBe('Ignored because it conflicts with your note: "no remote". Your words win. Switch it on if you want it anyway.');
    expect(l.fromComments(1)).toBe('From 1 comment');
    expect(l.source('Dev', 'Acme', 'no ruby experience')).toBe('Dev @ Acme - "no ruby experience"');
    expect(l.failed('Claude timed out.')).toBe("Couldn't learn from your ratings: Claude timed out.");
    expect(l.weighted(1.75)).toBe('Weighted, that is 1.75 lessons.');
  });
  it('holds no em-dash, undefined or NaN', () => {
    const all = JSON.stringify(l) + [l.few(1), l.fewMore(4), l.agreement(1, 2, 3, 4), l.dropped(1, 2, 3, 4), l.differBy(2), l.failed('x'), l.ratingsOf5(2), l.sinceLearning(2), l.fromRated(2)].join();
    expect(all).not.toMatch(/—|undefined|NaN/);
  });
});

describe('normText', () => {
  it('trims, collapses every run of whitespace (newline, tab, no-break space) to one space, and lower-cases', () => {
    expect(normText('  Post \t requires\n C#  ')).toBe('post requires c#');
    expect(normText('-x  *Y|[z] $')).toBe('-x *y|[z] $'); // other characters are left alone
    expect(normText('   ')).toBe('');
  });
});

describe('chipHits', () => {
  it('keeps the chip hits and drops the ones a learned rule owns (exact text)', () => {
    expect(chipHits(['No agencies', 'Rule A', 'rule a'], [{ text: 'Rule A' }])).toEqual(['No agencies', 'rule a']);
    expect(chipHits(['Rule A'], [{ text: 'Rule A' }])).toEqual([]);
    expect(chipHits(['Chip'], [])).toEqual(['Chip']);
    expect(chipHits(['Chip'], undefined)).toEqual(['Chip']);
    expect(chipHits(undefined, [{ text: 'x' }])).toEqual([]);
  });
});
