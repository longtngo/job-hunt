import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ListSkill,
  SKILL_LIMIT,
  SkillEdits,
  SkillItem,
  SkillListCall,
  SkillMatchCall,
  SkillsMode,
  SkillsPatch,
  StoredMatch,
  effectiveSkills,
  indexSkills,
  overall,
  prove,
  shares,
  skillKey,
  skillScore,
  type ScoreRules,
} from './skill-match';
import { DEFAULT_WEIGHTS, effectiveScore } from './your-scores';

const AT = { window: 5, year: 2026 };
const fixture = JSON.parse(
  readFileSync(join(__dirname, 'skill-match.fixture.json'), 'utf8'),
) as {
  skills: ListSkill[];
  rows: (StoredMatch & { job: number; rep: number })[];
};

const sk = (
  name: string,
  lastYear: number | null = 2026,
  more: Partial<ListSkill> = {},
): ListSkill => ({
  name,
  lastYear,
  kind: 'tool',
  platform: null,
  from: 'list',
  evidence: '',
  ...more,
});
type Option = StoredMatch['items'][number]['options'][number];
const opt = (
  skill: string,
  match: Option['match'] = 'yes',
  listSkill: string | null = skill,
  proven = true,
): Option => ({ skill, match, listSkill, proven, evidence: 'e' });
const item = (
  options: Option[],
  more: Partial<StoredMatch['items'][number]> = {},
): StoredMatch['items'][number] => ({
  name: 'i',
  need: 'required',
  importance: 'normal',
  similarOk: false,
  quote: 'q',
  options,
  ...more,
});
const gate = (options: Option[], similarOk = false) => ({
  name: 'g',
  quote: 'gq',
  similarOk,
  options,
});
const stored = (
  items: StoredMatch['items'],
  more: Partial<StoredMatch> = {},
): StoredMatch => ({ items, mainLanguage: null, kindOfWork: null, ...more });
const run = (m: StoredMatch, list: ListSkill[], edits: SkillEdits = {}) =>
  skillScore(m, indexSkills(effectiveSkills(list, edits, AT)));
/** The one option of a one-item match, as scored. */
const one = (o: Option, list: ListSkill[], edits: SkillEdits = {}) =>
  run(stored([item([o])]), list, edits).items[0].options[0];
const find = (list: ListSkill[], name: string, edits: SkillEdits = {}) => {
  const found = effectiveSkills(list, edits, AT).find((s) => s.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
};
const added = (
  name: string,
  more: Partial<SkillEdits[string]> = {},
): SkillEdits => ({ [skillKey(name)]: { name, kind: 'language', ...more } });

describe('replay of the tested replies', () => {
  const EXPECTED: [number, number, number][] = [
    [32, 4, 4],
    [40, 4, 8.5],
    [55, 5.8, 4.9],
    [63, 8.3, 7.0],
    [83, 7.1, 6.1],
    [85, 4, 4],
    [86, 5.7, 5.2],
    [93, 4, 4],
    [165, 9.0, 9.0],
    [251, 10, 10],
  ];
  // 63 run 1 is exactly 8.25: round1 gives 8.3 (the Python harness, rounding half to even, printed 8.2)
  const skills = indexSkills(effectiveSkills(fixture.skills, {}, AT));
  it.each(EXPECTED)('job %i scores %d then %d', (job, first, second) => {
    const rows = fixture.rows
      .filter((r) => r.job === job)
      .sort((a, b) => a.rep - b.rep);
    expect(rows.map((r) => skillScore(r, skills).score)).toEqual([
      first,
      second,
    ]);
  });
  it('the fixture rows are stored matches and the list is a skill list', () => {
    for (const r of fixture.rows) StoredMatch.parse(r);
    SkillListCall.parse({ skills: fixture.skills });
  });
  it('always on its list skill lifts job 32 over the limit', () => {
    const row = fixture.rows.find((r) => r.job === 32 && r.rep === 1);
    const main = row?.mainLanguage;
    const name = main?.options[0].listSkill;
    if (!row || !main || !name)
      throw new Error('job 32 has no main language skill');
    expect(skillScore(row, skills).limit).toEqual({
      by: 'language',
      name: main.name,
      quote: '',
      options: main.options.map((o) =>
        expect.objectContaining({ skill: o.skill }),
      ),
    });
    const edits: SkillEdits = { [skillKey(name)]: { name, counts: 'always' } };
    const always = skillScore(row, indexSkills(effectiveSkills(fixture.skills, edits, AT)));
    expect(always.limit).toBeNull();
    expect(always.score).toBeGreaterThan(SKILL_LIMIT);
  });
});

describe('skillKey', () => {
  it.each([
    ['Node.js', 'node'],
    ['NodeJS', 'node'],
    ['  Node ', 'node'],
    ['Vue JS', 'vue'],
    ['js', 'js'],
    ['JSP', 'jsp'],
    ['Next.js Router', 'next.js router'],
    ['Golang', 'go'],
    ['Go', 'go'],
    ['C#', 'c#'],
    ['C++', 'c++'],
    ['.NET', '.net'],
    ['CI/CD', 'ci/cd'],
    ['', ''],
    ['-$ | [*\n x', '-$ | [* x'],
    ['A'.repeat(500), 'a'.repeat(500)],
  ])('%j -> %j', (name, key) => expect(skillKey(name)).toBe(key));
});

describe('effectiveSkills', () => {
  const aws = sk('AWS', 2026, { kind: 'cloud' });
  const s3 = sk('S3', 2020, { kind: 'cloud', platform: 'AWS' });
  const look = (list: ListSkill[], name: string, edits: SkillEdits = {}) => {
    const { state, why, ownNow } = find(list, name, edits);
    return [state, why, ownNow];
  };
  it.each<[string, ListSkill[], string, SkillEdits, unknown[]]>([
    [
      'undated language',
      [sk('C#', null, { kind: 'language' })],
      'C#',
      {},
      ['old', 'undated', false],
    ],
    ['undated tool', [sk('Jest', null)], 'Jest', {}, ['now', 'undated', false]],
    ['platform in use', [s3, aws], 'S3', {}, ['now', 'platform', false]],
    [
      'platform never',
      [s3, aws],
      'S3',
      { aws: { name: 'AWS', counts: 'never' } },
      ['no', 'never', false],
    ],
    [
      'own recent year under a never platform',
      [sk('S3', 2025, { platform: 'AWS' }), aws],
      'S3',
      { aws: { name: 'AWS', counts: 'never' } },
      ['now', 'recent', true],
    ],
    [
      'your year beats the platform',
      [s3, aws],
      'S3',
      { s3: { name: 'S3', lastYear: 2012 } },
      ['old', 'old', false],
    ],
    [
      'your recent year',
      [s3],
      'S3',
      { s3: { name: 'S3', lastYear: 2024 } },
      ['now', 'recent', true],
    ],
    ['platform old', [s3, sk('AWS', 2010)], 'S3', {}, ['old', 'old', false]],
    ['platform not listed', [s3], 'S3', {}, ['old', 'old', false]],
    [
      'platform is itself (no loop)',
      [sk('AWS', 2010, { platform: 'AWS' })],
      'AWS',
      {},
      ['old', 'old', false],
    ],
    ['2021 is inside', [sk('X', 2021)], 'X', {}, ['now', 'recent', true]],
    ['2020 is out', [sk('X', 2020)], 'X', {}, ['old', 'old', false]],
    [
      'always',
      [sk('X', 2000)],
      'X',
      { x: { name: 'X', counts: 'always' } },
      ['now', 'always', true],
    ],
    [
      'never',
      [sk('X', 2026)],
      'X',
      { x: { name: 'X', counts: 'never' } },
      ['no', 'never', false],
    ],
    ['added without a year', [], 'Go', added('Go'), ['now', 'added', true]],
    // What + and "Add new skill" store.
    [
      'added, counting in full',
      [],
      'Go',
      added('Go', { counts: 'always' }),
      ['now', 'added', true],
    ],
    [
      'chosen full, then dropped by a newer list',
      [],
      'Go',
      { go: { name: 'Go', listKind: 'language', counts: 'always' } },
      ['now', 'always', true],
    ],
    [
      'added with an old year',
      [],
      'Go',
      added('Go', { lastYear: 2010 }),
      ['old', 'old', false],
    ],
    [
      'added with a recent year',
      [],
      'Go',
      added('Go', { lastYear: 2025 }),
      ['now', 'recent', true],
    ],
    [
      'added as never',
      [],
      'Go',
      added('Go', { counts: 'never' }),
      ['no', 'never', false],
    ],
    [
      'your kind decides the undated rule',
      [sk('X', null)],
      'X',
      { x: { name: 'X', kind: 'language' } },
      ['old', 'undated', false],
    ],
  ])('%s', (_, list, name, edits, expected) =>
    expect(look(list, name, edits)).toEqual(expected),
  );

  it('finds a platform, an edit and a listed skill by key, not by spelling', () => {
    const list = [sk('S3', 2020, { platform: 'aws' }), sk('AWS'), sk('NodeJS')];
    const skills = effectiveSkills(
      list,
      added('Node.js', { counts: 'never' }),
      AT,
    );
    expect(skills.map((s) => [s.name, s.why])).toEqual([
      ['S3', 'platform'],
      ['AWS', 'recent'],
      ['NodeJS', 'never'],
    ]);
  });
  it('the platform rule comes before the undated rule', () => {
    const lang = sk('L', null, { kind: 'language', platform: 'AWS' });
    expect(look([lang, aws], 'L')).toEqual(['now', 'platform', false]);
    expect(
      look([sk('T', null, { platform: 'AWS' }), aws], 'T', {
        aws: { name: 'AWS', counts: 'never' },
      }),
    ).toEqual(['no', 'never', false]);
  });
  it('keeps the list skill and marks what is yours', () => {
    const edit = { name: 'S3', lastYear: 2024 };
    expect(find([s3], 'S3', { s3: edit })).toEqual({
      ...s3,
      lastYear: 2024,
      state: 'now',
      why: 'recent',
      ownNow: true,
      added: false,
      edit,
    });
    expect(find([s3], 'S3').edit).toBeNull();
    expect(find([], 'Go', added('Go'))).toMatchObject({
      kind: 'language',
      lastYear: null,
      platform: null,
      added: true,
    });
  });
  it('a leftover edit with no kind for a skill no longer listed does nothing', () => {
    expect(
      effectiveSkills([], { go: { name: 'Go', counts: 'always' } }, AT),
    ).toEqual([]);
  });
  it('an edit that kept a listed skill\'s kind keeps the skill once the list drops it', () => {
    const edit = { go: { name: 'Go', listKind: 'language' as const, lastYear: 2012 } };
    expect(find([], 'Go', edit)).toMatchObject({ added: true, kind: 'language', lastYear: 2012 });
    expect(find([], 'Go', { go: { ...edit.go, kind: 'tool' as const } }).kind).toBe('tool');
    // Still listed: the list's kind, not the kept one.
    expect(find([sk('Go', 2026, { kind: 'database' })], 'Go', edit)).toMatchObject({ added: false, kind: 'database' });
  });
  it('a kind kept from the list with no year and no counts adds nothing once the list drops the skill', () => {
    expect(effectiveSkills([], { go: { name: 'Go', listKind: 'language', kind: 'language' } }, AT)).toEqual([]);
    for (const own of [{ counts: 'never' as const }, { counts: 'always' as const }, { lastYear: 2012 }])
      expect(effectiveSkills([], { go: { name: 'Go', listKind: 'language', ...own } }, AT)).toHaveLength(1);
  });
  it('an edit with a kind for a listed skill adds no second skill', () => {
    expect(effectiveSkills([sk('Go')], added('Go'), AT)).toHaveLength(1);
  });
  it('a skill named like an object property has no edit', () => {
    expect(find([sk('constructor')], 'constructor').edit).toBeNull();
  });
});

describe('options', () => {
  const old = sk('X', 2010);
  it.each<[Option['match'], ListSkill, Option['match']]>([
    ['yes', sk('X'), 'yes'],
    ['yes', old, 'close'],
    ['close', sk('X'), 'close'],
    ['close', old, 'no'],
    ['no', sk('X'), 'no'],
  ])('%s through %o is %s', (said, skill, expected) =>
    expect(one(opt('Y', said, 'X'), [skill]).match).toBe(expected),
  );
  it('never gives no', () =>
    expect(
      one(opt('X'), [sk('X')], { x: { name: 'X', counts: 'never' } }).match,
    ).toBe('no'));
  it('names the skill behind it, with its year', () => {
    expect(one(opt('Y', 'yes', 'X'), [old])).toEqual({
      skill: 'Y',
      match: 'close',
      by: 'X',
      year: 2010,
      evidence: 'e',
    });
  });
  it('an unknown list skill counts only when proven', () => {
    expect(one(opt('Y', 'yes', 'Nope'), [])).toMatchObject({
      match: 'yes',
      by: null,
      year: null,
    });
    expect(one(opt('Y', 'close', null), []).match).toBe('close');
    expect(one(opt('Y', 'yes', 'Nope', false), []).match).toBe('no');
    expect(one(opt('Y', 'close', null, false), []).match).toBe('no');
  });
  it('no list skill is not a blank-named one', () =>
    expect(one(opt('Y', 'yes', null, false), [sk('')]).match).toBe('no'));
  it('your edit reaches an option the reply linked to nothing', () => {
    const never = { x: { name: 'X', counts: 'never' as const } };
    expect(one(opt('X', 'yes', null), [sk('X')], never).match).toBe('no');
    expect(one(opt('X', 'yes', 'Nope'), [sk('X')], never).match).toBe('no');
    expect(
      one(opt('X', 'yes', null), [sk('X')], {
        x: { name: 'X', lastYear: 2010 },
      }).match,
    ).toBe('close');
  });
  it('an unedited skill with the option name is not picked up', () =>
    expect(one(opt('X', 'yes', null, false), [sk('X')]).match).toBe('no'));
  it('an option keeps its list skill over a year or kind edit of its own name', () => {
    for (const edit of [{ lastYear: 2010 }, { kind: 'tool' as const }])
      expect(one(opt('X', 'yes', 'Z'), [sk('X'), sk('Z')], { x: { name: 'X', ...edit } })).toMatchObject({ match: 'yes', by: 'Z' });
  });
  it('never on the option name wins over the list skill the reply linked, and limits', () => {
    const result = run(
      stored([item([opt('C#', 'yes', '.NET')])], { mainLanguage: gate([opt('C#', 'yes', '.NET')]) }),
      [sk('C#'), sk('.NET')],
      { 'c#': { name: 'C#', counts: 'never' } },
    );
    expect(result.items[0].options[0]).toMatchObject({ match: 'no', by: 'C#' });
    expect(result.limit?.by).toBe('language');
  });
  it('always on the option name wins over the list skill, and reads as yes', () => {
    expect(
      one(opt('X', 'no', 'Z'), [sk('X', 2010), sk('Z')], {
        x: { name: 'X', counts: 'always' },
      }),
    ).toMatchObject({ match: 'yes', by: 'X' });
  });
  it('added Go with year 2010 gives close', () =>
    expect(
      one(opt('Go', 'no', null), [], added('Go', { lastYear: 2010 })),
    ).toMatchObject({ match: 'close', by: 'Go' }));
  it('an added skill with the option name wins over the list skill the reply linked', () => {
    for (const said of ['no', 'yes'] as const)
      expect(one(opt('Go', said, 'C#'), [sk('C#')], added('Go'))).toMatchObject(
        { match: 'yes', by: 'Go' },
      );
  });
  it('never beats an added name', () =>
    expect(
      one(opt('Go', 'no', null), [], added('Go', { counts: 'never' })).match,
    ).toBe('no'));
  it('of two list skills with one key the better counts, in either order', () => {
    const two = [sk('NodeJS', 2010), sk('Node.js', 2026)];
    for (const list of [two, [...two].reverse()])
      expect(one(opt('Node'), list)).toMatchObject({
        match: 'yes',
        by: 'Node.js',
      });
  });
  it.each([
    ['NodeJS', 'Node.js'],
    ['Golang', 'Go'],
  ])('%s equals %s', (asked, have) =>
    expect(one(opt(asked), [sk(have)])).toMatchObject({
      match: 'yes',
      by: have,
    }),
  );
  it('C# and C++ differ', () =>
    expect(one(opt('C#', 'yes', 'C#', false), [sk('C++')]).match).toBe('no'));
});

describe('items and gates', () => {
  const go = added('Go');
  const no = opt('Go', 'no', null);
  it('added Go matches a "no" Go option: in an item, inside a group and in the language gate', () => {
    const m = stored([item([no]), item([opt('Rust', 'no', null), no])], {
      mainLanguage: gate([no]),
    });
    const before = run(m, []);
    expect([
      before.score,
      before.limit?.by,
      before.items.map((i) => i.result),
    ]).toEqual([0, 'language', ['missing', 'missing']]);
    const after = run(m, [], go);
    expect([
      after.score,
      after.limit,
      after.items.map((i) => i.result),
    ]).toEqual([10, null, ['match', 'match']]);
  });
  it('a result is the best option; close stays close, also where the post accepts something similar', () => {
    const close = opt('Y', 'close', 'X');
    const r = run(
      stored([
        item([no, close]),
        item([close], { similarOk: true, importance: 'core' }),
        item([no]),
      ]),
      [sk('X')],
    );
    expect(r.items.map((i) => i.result)).toEqual(['close', 'close', 'missing']);
    expect(r.required).toEqual({ matched: 0, total: 3 });
  });
  it('close counts half, and nothing when core, unless the post accepts something similar', () => {
    const close = opt('Y', 'close', 'X');
    expect(run(stored([item([close])]), [sk('X')]).score).toBe(5);
    expect(
      run(stored([item([close], { importance: 'core' })]), [sk('X')]).score,
    ).toBe(0);
    expect(
      run(stored([item([close], { importance: 'core', similarOk: true })]), [
        sk('X'),
      ]).score,
    ).toBe(5);
  });
  it('weighs importance 3/2/1 and required 0.8 against nice 0.2', () => {
    const yes = [opt('X')];
    const items = [
      item(yes, { importance: 'core' }),
      item([no], { importance: 'minor' }),
      item(yes, { need: 'nice' }),
      item([no], { need: 'nice' }),
    ];
    const r = run(stored(items), [sk('X')]);
    expect(r.score).toBe(7);
    expect(r.required).toEqual({ matched: 1, total: 2 });
  });
  it('only nice items score alone, and no items give no number', () => {
    expect(
      run(stored([item([opt('X')], { need: 'nice' })]), [sk('X')]),
    ).toMatchObject({ score: 10, required: { matched: 0, total: 0 } });
    expect(run(stored([]), [sk('X')]).score).toBeNull();
  });
  const full = [item([opt('X')])];
  const list = [sk('X'), sk('Old', 2010), sk('S3', 2010, { platform: 'X' })];
  const kind = (o: Option, product: string | null, similarOk = false) =>
    run(
      stored(full, { kindOfWork: { ...gate([o], similarOk), product } }),
      list,
    );
  it('kind of work limits on no, not on close', () => {
    expect(kind(no, null)).toMatchObject({
      score: 4,
      limit: { by: 'kind', name: 'g', quote: 'gq' },
    });
    expect(kind(opt('Y', 'close', 'X'), null)).toMatchObject({
      score: 10,
      limit: null,
    });
    expect(kind(opt('Y', 'close', 'X'), '')).toMatchObject({ limit: null });
  });
  it('a product limits on close too, unless similar is fine', () => {
    expect(kind(opt('Y', 'close', 'X'), 'P')).toMatchObject({
      score: 4,
      limit: {
        by: 'product',
        name: 'P',
        options: [{ skill: 'Y', match: 'close', by: 'X' }],
      },
    });
    expect(kind(opt('Y', 'close', 'X'), 'P', true).limit).toBeNull();
    expect(kind(opt('X'), 'P').limit).toBeNull();
  });
  it('a limit carries its gate\'s options, judged like an item\'s', () => {
    const gateOptions = [opt('Old'), opt('Nope', 'no', null)];
    const r = run(
      stored(full, { mainLanguage: gate(gateOptions) }),
      list,
    );
    expect(r.limit?.options).toEqual([
      { skill: 'Old', match: 'close', by: 'Old', year: 2010, evidence: 'e' },
      { skill: 'Nope', match: 'no', by: null, year: null, evidence: 'e' },
    ]);
  });
  it('a score under 4 stays under 4', () =>
    expect(
      run(stored([item([no])], { mainLanguage: gate([no]) }), []).score,
    ).toBe(0));
  const lang = (o: Option, similarOk = false) =>
    run(stored(full, { mainLanguage: gate([o], similarOk) }), list).limit?.by ??
    null;
  it('an added skill with an old year is not a main language, also with similarOk', () => {
    const m = stored(full, {
      mainLanguage: gate([opt('Go', 'no', null)], true),
    });
    expect(run(m, list, added('Go', { lastYear: 2010 })).limit?.by).toBe(
      'language',
    );
    expect(run(m, list, added('Go', { lastYear: 2025 })).limit).toBeNull();
  });
  it('names the language limit first, then kind or product', () => {
    for (const [product, by] of [
      [null, 'kind'],
      ['P', 'product'],
    ] as const) {
      const kindOfWork = { ...gate([no]), product };
      expect(run(stored(full, { kindOfWork }), list).limit?.by).toBe(by);
      expect(
        run(stored(full, { kindOfWork, mainLanguage: gate([no]) }), list).limit
          ?.by,
      ).toBe('language');
    }
  });
  it('the language gate wants a match through a skill that is now by itself', () => {
    expect(lang(opt('X'))).toBeNull();
    expect(lang(opt('Y', 'close', 'X'))).toBe('language');
    expect(lang(opt('Y', 'close', 'X'), true)).toBeNull();
    // old is close: similarOk makes it a match, but it is not now
    expect(lang(opt('Old', 'yes'), true)).toBe('language');
    expect(lang(opt('Old', 'yes'))).toBe('language');
    // S3 is "now" only by its platform
    expect(lang(opt('S3'))).toBe('language');
    // proven, but through no list skill
    expect(lang(opt('Y', 'yes', null))).toBe('language');
  });
});

const BREAKDOWN = { skills: 3, level: 5, location: 5, pay: 5, bonus_equity: 5, culture: 5 };
type Breakdown = Partial<Record<keyof typeof BREAKDOWN, number | null>>;
const scored = (b: Breakdown = {}, dealbreakersHit: string[] = []) => ({
  score: 1,
  breakdown: { ...BREAKDOWN, ...b } as typeof BREAKDOWN,
  dealbreakersHit,
});
const rules = (more: Partial<ScoreRules> = {}): ScoreRules => ({ weights: DEFAULT_WEIGHTS, share: 80, line: 7, ...more });
const ONLY_SKILLS = { skills: 1, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };

describe('overall', () => {
  const at = (
    { match = 8, ...more }: Partial<ScoreRules> & { match?: number | null } = {},
    b: Breakdown = {},
    mine = {},
    hits: string[] = [],
  ) => overall(scored(b, hits), mine, rules(more), match);

  it('mixes the match and the rest by their shares', () => {
    expect(at()).toMatchObject({ score: 7.4, by: 'match', base: 4.7, held: null, capped: false });
    expect(at({ share: 0 }).score).toBe(5);
    expect(at({ share: 100 }).score).toBe(8);
    expect(at({ weights: { ...DEFAULT_WEIGHTS, level: 5, skills: 0 } }).score).toBe(7.4);
    expect(at({ share: 0, weights: { ...DEFAULT_WEIGHTS, level: 4 } }, { level: 10 }).score).toBe(7.5);
    expect(at({ share: 0 }, { bonus_equity: null, level: 9 }).score).toBe(6);
  });
  it('your Skills rating beats the match, and counts without one', () => {
    expect(at({}, {}, { skills: 6 })).toMatchObject({ score: 5.8, by: 'match' });
    expect(at({ match: null }, {}, { skills: 2 })).toMatchObject({ score: 2.6, by: 'match' });
    expect(at({ match: 0 }).score).toBe(1);
    expect(at({ match: 8 }, {}, { skills: 0 }).score).toBe(1);
  });
  it.each(['share', 'line', 'match'] as const)('keeps the AI score, never NaN, when a page newer than its server has no %s', (gone) => {
    const got = overall(scored(), {}, rules(gone === 'match' ? {} : { [gone]: undefined }), gone === 'match' ? (undefined as never) : 8);
    expect(got).toMatchObject({ ...effectiveScore(scored(), {}, DEFAULT_WEIGHTS), by: 'ai', held: null, capped: false });
    expect(Number.isFinite(got.score)).toBe(true);
  });
  it('a job never scored gets no score from its match, only from your ratings', () => {
    expect(overall(null, {}, rules(), 9)).toMatchObject({ score: null, by: 'ai', base: null, held: null, capped: false });
    const mine = { skills: 9, pay: 3 };
    expect(overall(null, mine, rules(), 8)).toEqual({ ...effectiveScore(null, mine), by: 'ai', base: 6, held: null, capped: false });
  });
  it('with no match and no own Skills, or the match off, it is effectiveScore', () => {
    let seed = 90;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const keys = Object.keys(BREAKDOWN) as (keyof typeof BREAKDOWN)[];
    for (let i = 0; i < 200; i++) {
      const weights = Object.fromEntries(keys.map((k) => [k, rnd(6)])) as ScoreRules['weights'];
      const ai = scored(Object.fromEntries(keys.map((k) => [k, rnd(5) ? rnd(11) : null])), rnd(4) ? [] : ['x']);
      const mine = Object.fromEntries(keys.filter((k) => k !== 'skills' && !rnd(3)).map((k) => [k, rnd(11)]));
      const r = rules({ weights, share: rnd(101), line: 1 + rnd(10) });
      const today = (m: object) => {
        const e = effectiveScore(ai, m, weights);
        return { ...e, by: 'ai', base: e.score, held: null, capped: false };
      };
      expect(overall(ai, mine, r, null)).toEqual(today(mine));
      const rated = { ...mine, skills: 9 };
      expect(overall(ai, rated, { ...r, share: null }, 9)).toEqual(today(rated));
    }
  });
  it('the match counts alone when the rest weighs nothing or has no value', () => {
    expect(at({ weights: ONLY_SKILLS }).score).toBe(8);
    expect(overall({ score: 4, dealbreakersHit: [] }, {}, rules(), 8).score).toBe(8);
  });
  it('holds a low pay or location under the line the base did not reach', () => {
    const high = (more: Partial<ScoreRules> = {}, b: Breakdown = {}, mine = {}) => at({ match: 10, ...more }, b, mine);
    expect(high({}, { pay: 3 })).toMatchObject({ score: 6.9, held: 'pay', capped: false });
    expect(high({}, { location: 3 })).toMatchObject({ score: 6.9, held: 'location' });
    expect(high({}, { pay: 3, location: 2 }).held).toBe('location');
    expect(high({}, { pay: 2, location: 3 }).held).toBe('pay');
    expect(high({}, { pay: 4 })).toMatchObject({ score: 9, held: null });
    expect(high({ line: 8.9 }, { pay: 3 })).toMatchObject({ score: 8.8, held: 'pay' }); // reaching the line is enough
    expect(high({ line: 9 }, { pay: 3 })).toMatchObject({ score: 8.9, held: null }); // under the line by itself
    const over = { skills: 10, level: 10, location: 5, pay: 3, bonus_equity: 10, culture: 10 };
    expect(high({}, over)).toMatchObject({ score: 9.5, base: 8, held: null });
    expect(high({ line: 8 }, over)).toMatchObject({ score: 9.5, held: null }); // the base at the line has reached it
    expect(high({}, { pay: null }).score).toBe(9);
    expect(high({}, { pay: 3 }, { pay: 8 })).toMatchObject({ score: 9.1, held: null }); // your rating is the value
    expect(high({}, { pay: 8 }, { pay: 3 })).toMatchObject({ score: 6.9, held: 'pay' });
    const zero = { skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };
    expect(high({ line: 1 }, zero).score).toBe(0.9);
  });
  it('caps a broken rule at 2, and says so only when that lowered it', () => {
    expect(at({}, {}, {}, ['x'])).toMatchObject({ score: 2, capped: true });
    expect(at({ match: 1.5, share: 100 }, {}, {}, ['x'])).toMatchObject({ score: 1.5, capped: false });
    expect(at({ match: 2, share: 100 }, {}, {}, ['x'])).toMatchObject({ score: 2, capped: false });
  });
});

describe('shares', () => {
  const sum = (s: object) => Object.values(s as Record<string, number>).reduce((a, b) => a + b, 0);
  const others = (n: number) => ({ level: n, location: n, pay: n, bonus_equity: n, culture: n });
  it('skills take the share, the rest split what is left by their weights', () => {
    const of = (ai: Parameters<typeof shares>[0], mine = {}, weights = DEFAULT_WEIGHTS, share = 80) => shares(ai, mine, weights, share);
    expect(of(scored())).toEqual({ skills: 80, ...others(4) });
    expect(of(scored({ bonus_equity: null }))).toEqual({ skills: 80, level: 5, location: 5, pay: 5, culture: 5 });
    expect(of(scored(), {}, { ...DEFAULT_WEIGHTS, pay: 0 })).toEqual({ skills: 80, ...others(5), pay: 0 });
    expect(of(scored(), {}, ONLY_SKILLS)).toEqual({ skills: 100, ...others(0) });
    expect(of({ score: 4, dealbreakersHit: [] })).toEqual({ skills: 100 });
    expect(of(scored({ skills: null }), { pay: 2 }).skills).toBe(80); // the match is its value
    expect(sum(of(scored(), {}, { ...DEFAULT_WEIGHTS, pay: 3 }, 33))).toBeCloseTo(100, 10);
  });
});

describe('counts: half', () => {
  const half = (name: string): SkillEdits => ({ [skillKey(name)]: { name, counts: 'half' } });
  it('is an old skill, whatever its year', () => {
    expect(find([sk('Go', 2026)], 'Go', half('Go'))).toMatchObject({ state: 'old', why: 'half', ownNow: false });
    expect(find([], 'Go', added('Go', { counts: 'half' }))).toMatchObject({ state: 'old', why: 'half', ownNow: false });
  });
  it('a yes is close, and it never satisfies a main language', () => {
    expect(one(opt('Go'), [sk('Go')], half('Go')).match).toBe('close');
    expect(one(opt('Go', 'close'), [sk('Go')], half('Go')).match).toBe('close'); // your edit is the claim, as with always
    const m = stored([item([opt('Go')])], { mainLanguage: gate([opt('Go')], true) });
    expect(run(m, [sk('Go')]).limit).toBeNull();
    expect(run(m, [sk('Go')], half('Go')).limit?.by).toBe('language');
  });
});

describe('a skill you turned off', () => {
  const never = (name: string): SkillEdits => ({ [skillKey(name)]: { name, counts: 'never' } });

  it('is named on the option it would meet in full', () => {
    expect(one(opt('RAG', 'yes', 'LangChain'), [sk('LangChain')], never('LangChain'))).toMatchObject({ match: 'no', off: 'LangChain' });
    // Your own entry is the skill itself, whatever the reply said of it.
    expect(one(opt('Go', 'close'), [sk('Go')], never('Go'))).toMatchObject({ off: 'Go' });
  });

  it('is not named where it was only close, or the skill is off for its platform or still on', () => {
    expect(one(opt('RAG', 'close', 'LangChain'), [sk('LangChain')], never('LangChain'))).not.toHaveProperty('off');
    expect(one(opt('RAG', 'yes', 'LangChain'), [sk('LangChain')])).not.toHaveProperty('off');
    expect(one(opt('RAG', 'yes', 'Lambda'), [sk('AWS'), sk('Lambda', null, { platform: 'AWS' })], never('AWS'))).not.toHaveProperty('off');
  });

  it('is named on a main language too', () => {
    const got = run(stored([], { mainLanguage: gate([opt('Ruby')]) }), [sk('Ruby')], never('Ruby'));
    expect(got.limit?.options[0].off).toBe('Ruby');
  });
});

describe('prove', () => {
  const o = (evidence: string) => ({
    skill: 's',
    match: 'yes' as const,
    listSkill: null,
    evidence,
  });
  const g = (evidence: string) => ({
    name: 'g',
    similarOk: false,
    quote: 'q',
    options: [o(evidence)],
  });
  it('folds whitespace and case; a made-up quote and "" are not proven', () => {
    const reply: SkillMatchCall = {
      items: [
        { ...g('built  the\nAPI'), need: 'nice', importance: 'minor' },
        { ...g('flew to Mars'), need: 'nice', importance: 'minor' },
      ],
      mainLanguage: g(''),
      kindOfWork: { ...g(' '), product: null },
    };
    const m = prove(reply, 'I Built the API.');
    expect(
      [...m.items, m.mainLanguage, m.kindOfWork].map(
        (x) => x?.options[0].proven,
      ),
    ).toEqual([true, false, false, false]);
    expect(StoredMatch.parse(m)).toEqual(m);
    expect(
      prove({ items: [], mainLanguage: null, kindOfWork: null }, ''),
    ).toEqual({ items: [], mainLanguage: null, kindOfWork: null });
    expect(
      prove(
        {
          items: [],
          mainLanguage: g('API'),
          kindOfWork: { ...g('the api'), product: 'P' },
        },
        'the API',
      ).kindOfWork,
    ).toMatchObject({ product: 'P', options: [{ proven: true }] });
  });
});

describe('prove: the evidence stands in the resume as whole words', () => {
  const proven = (evidence: string, resume: string, skill = 's') =>
    prove({ items: [], mainLanguage: { name: 'g', similarOk: false, quote: 'q', options: [{ skill, match: 'yes', listSkill: null, evidence }] }, kindOfWork: null }, resume)
      .mainLanguage!.options[0].proven;

  it('under 3 characters counts only when it is the name of the skill', () => {
    expect(proven('i', 'I built it.', 'Rust')).toBe(false);
    expect(proven('UI', 'The UI in React.', 'React')).toBe(false);
    expect(proven('Go', 'Services in Go.', 'Go')).toBe(true);
    expect(proven('Go', 'Services in Go.', 'Golang')).toBe(true); // one skill by skillKey
    for (const name of ['C#', 'R', '.NET', 'C++']) expect([name, proven(name, `I use ${name}, daily.`, name)]).toEqual([name, true]);
    expect(proven('SQL', 'Wrote SQL.', 'Databases')).toBe(true); // 3 characters need no name
  });

  it('is not proven by a piece of a word', () => {
    expect(proven('Go', 'At Google.', 'Go')).toBe(false);
    expect(proven('SQL', 'On PostgreSQL.')).toBe(false);
    expect(proven('Java', 'In JavaScript.')).toBe(false);
    expect(proven('C', 'In C# and C++.', 'C')).toBe(false);
    expect(proven('Java', 'Java8 only')).toBe(false);
    expect(proven('cole', 'At école.')).toBe(false); // a letter with an accent is a letter
    expect(proven('Java', 'JavaScript, then Java.')).toBe(true); // a later place counts
    expect([proven('abc', '𠀀abc'), proven('abc', 'abc𠀀')]).toEqual([false, false]); // a letter of two code units
    expect(proven('ab𠀀', 'ab𠀀c')).toBe(false);
  });

  it('takes evidence ending in "+" or "#" as a whole word unless another of the two follows', () => {
    expect([proven('C++', 'In C++17.', 'C++'), proven('C#', 'On C#10.', 'C#'), proven('C++', 'C++abc', 'C++')]).toEqual([true, true, true]);
    expect([proven('C+', 'In C++.', 'C+'), proven('C#', 'On C##.', 'C#'), proven('C++', 'In C++#.', 'C++'), proven('C#', 'On C#+.', 'C#')]).toEqual([false, false, false, false]);
    expect(proven('C', 'In C++.', 'C')).toBe(false);
  });

  it('reads one letter written two ways as the same', () => {
    const [one, two] = ['\u00e9', 'e\u0301'];
    expect([proven(`${one}cole`, `At ${two}cole.`), proven(`${two}cole`, `At ${one}cole.`)]).toEqual([true, true]);
    expect([proven(`R${one}`, `In R${one}.`, `R${two}`), proven(`R${two}`, `In R${two}.`, `R${one}`)]).toEqual([true, true]);
  });

  it('keeps evidence with punctuation or line breaks as the resume has them', () => {
    expect(proven('Node.js, React and AWS.', 'Stack: Node.js, React\nand  AWS.')).toBe(true);
    expect(proven('(CI/CD)', 'Pipelines (CI/CD) daily')).toBe(true);
    expect(proven('.NET', 'On ASP.NET.')).toBe(true); // the dot is where the word starts
    expect(proven('built the API.', 'I built the API.Then more.')).toBe(true); // it ends in a dot
  });
});

describe('schemas', () => {
  const base = {
    name: 'n',
    similarOk: false,
    quote: '',
    options: [{ skill: 's', match: 'yes', evidence: '', listSkill: null }],
    need: 'nice',
    importance: 'core',
  };
  it('an item needs an option and a known match', () => {
    expect(SkillItem.safeParse(base).success).toBe(true);
    expect(SkillItem.safeParse({ ...base, options: [] }).success).toBe(false);
    expect(
      SkillItem.safeParse({
        ...base,
        options: [{ ...base.options[0], match: 'maybe' }],
      }).success,
    ).toBe(false);
    expect(
      StoredMatch.safeParse({
        items: [base],
        mainLanguage: null,
        kindOfWork: null,
      }).success,
    ).toBe(false);
  });
  it('refuses a fractional year and an unknown kind, source or choice', () => {
    const good = sk('X');
    expect(ListSkill.safeParse(good).success).toBe(true);
    for (const bad of [
      { lastYear: 2020.5 },
      { kind: 'hobby' },
      { from: 'web' },
    ])
      expect(ListSkill.safeParse({ ...good, ...bad }).success).toBe(false);
    for (const bad of [
      { lastYear: 2020.5 },
      { kind: 'hobby' },
      { listKind: 'hobby', counts: 'never' },
      { counts: 'maybe' },
    ])
      expect(edits({ name: 'Go', ...bad })).toBe(false);
    expect(SkillItem.safeParse({ ...base, need: 'maybe' }).success).toBe(false);
    expect(SkillItem.safeParse({ ...base, importance: 'huge' }).success).toBe(
      false,
    );
  });
  const edits = (go: object) => SkillEdits.safeParse({ go }).success;
  it('an edit is strict and changes something', () => {
    expect(edits({ name: 'Go', counts: 'never' })).toBe(true);
    expect(edits({ name: 'Go', counts: 'half' })).toBe(true);
    expect(SkillsPatch.parse({ autoResume: false, autoLinkedin: true })).toEqual({ autoResume: false, autoLinkedin: true });
    expect(SkillsPatch.safeParse({ autoResume: 'no' }).success).toBe(false);
    expect(SkillsPatch.safeParse({ autoLinkedin: 0 }).success).toBe(false);
    expect(edits({ name: 'Go', lastYear: 2020 })).toBe(true);
    expect(edits({ name: 'Go', kind: 'language' })).toBe(true);
    expect(edits({ name: 'Go' })).toBe(false);
    expect(edits({ name: 'Go', listKind: 'language' })).toBe(false);
    expect(edits({ name: 'Go', listKind: 'tool', counts: 'never' })).toBe(true);
    expect(edits({ kind: 'language' })).toBe(false);
    expect(edits({ name: 'Go', counts: 'never', x: 1 })).toBe(false);
    expect(SkillsMode.options).toEqual(['off', 'on']);
  });
});
