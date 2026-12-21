import {
  DEFAULT_WEIGHTS,
  effectiveScore,
  scoreCaption,
  scoreWeightsFromProfile,
  YourScoresPatch,
} from './your-scores';

/** The spec's AI fixture: score 5, a five-number breakdown (bonus_equity absent), no hits. */
const AI = {
  score: 5,
  breakdown: { skills: 7, level: 6, location: 10, pay: 3, culture: 6 },
  dealbreakersHit: [],
};
const cap = (
  ai: Parameters<typeof effectiveScore>[0],
  mine: Parameters<typeof effectiveScore>[1],
) => scoreCaption(effectiveScore(ai, mine));

describe('effectiveScore', () => {
  it('effectiveScore: a learned-hit dealbreakersHit caps; an overall rating still wins', () => {
    const L = { score: 8, breakdown: { skills: 8, level: 8, location: 8, pay: 8, culture: 8, bonus_equity: null }, dealbreakersHit: ['Post requires C#/.NET as the primary language'] };
    expect(effectiveScore(L, {}).score).toBe(2);
    expect(effectiveScore(L, { skills: 9 }).score).toBe(2);
    expect(effectiveScore(L, { overall: 9 }).score).toBe(9);
  });
  it('the plain mean of the criteria that have a value (I1, the baseline probe fixtures)', () => {
    // The probe's AI: score 3.2, breakdown with bonus_equity null.
    const P = {
      score: 3.2,
      breakdown: { skills: 5, level: 4, location: 6, pay: 5, bonus_equity: null, culture: 6 },
      dealbreakersHit: [],
    };
    // F1: nothing rated; bonus_equity has no value and is left out: mean of [5,4,6,5,6].
    expect(effectiveScore(P, {})).toMatchObject({
      score: 5.2,
      rated: 0,
      working: { kind: 'weighted', hasAi: true, nonDefault: false, taken: true },
    });
    // F2: pay rated 7 replaces the AI's 5: mean of [5,4,6,7,6].
    expect(effectiveScore(P, { pay: 7 })).toMatchObject({ score: 5.6, rated: 1, yours: false });
    // F3: every criterion rated at the AI's own value: the same mean.
    expect(effectiveScore(P, { skills: 5, level: 4, location: 6, pay: 5, culture: 6 })).toMatchObject({
      score: 5.2,
      rated: 5,
    });
    // F4: no AI at all: the plain mean of the two rated criteria.
    expect(effectiveScore(null, { skills: 5, level: 4 })).toMatchObject({
      score: 4.5,
      rated: 2,
      working: { kind: 'weighted', hasAi: false },
    });
    // F5: no breakdown and one rating: only pay has a value; the AI's overall is never a criterion base.
    expect(effectiveScore({ score: 3.2, dealbreakersHit: [] }, { pay: 7 })).toMatchObject({
      score: 7,
      rated: 1,
    });
    // F6: no breakdown and no ratings: the fallback arm, the AI's own score.
    expect(effectiveScore({ score: 3.2, dealbreakersHit: [] }, {})).toMatchObject({
      score: 3.2,
      working: { kind: 'ai' },
    });
  });

  it('a dealbreaker hit caps the computed mean at 2, and the user overall bypasses the cap', () => {
    const bd = { skills: 6, level: 5, location: 4, pay: 7, bonus_equity: null, culture: 6 };
    const hit = { score: 2, breakdown: bd, dealbreakersHit: ['onsite'] };
    const noHit = { score: 5, breakdown: bd, dealbreakersHit: [] };
    // A: hit, nothing rated: the breakdown mean 5.6, capped at 2.
    expect(effectiveScore(hit, {})).toMatchObject({
      score: 2,
      working: { kind: 'weighted', raw: 5.6 },
    });
    // B: hit, pay rated 10: the mean 6.2, still capped at 2.
    expect(effectiveScore(hit, { pay: 10 })).toMatchObject({ score: 2, rated: 1 });
    // The qualifier: a user-set overall bypasses the cap, as today.
    expect(effectiveScore(hit, { overall: 9 })).toMatchObject({
      score: 9,
      yours: true,
      working: { kind: 'overall' },
    });
    // C, D: the two non-hit controls — the cap does not fire on either.
    expect(effectiveScore(noHit, {})).toMatchObject({ score: 5.6 });
    expect(effectiveScore(noHit, { pay: 10 })).toMatchObject({ score: 6.2 });
  });

  it('the cap text appears only when the cap bites', () => {
    const bd = { skills: 6, level: 5, location: 4, pay: 7, bonus_equity: null, culture: 6 };
    const hit = { score: 2, breakdown: bd, dealbreakersHit: ['onsite'] };
    expect(scoreCaption(effectiveScore(hit, {}))).toBe(
      "The average of the AI's scores below, capped at 2.0.",
    );
    // A hit whose mean is already under 2 changes nothing: no cap text.
    const low = {
      score: 1,
      breakdown: { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: null, culture: 1 },
      dealbreakersHit: ['onsite'],
    };
    const r = effectiveScore(low, {});
    expect(r).toMatchObject({ score: 1, working: { kind: 'weighted', raw: 1 } });
    expect(scoreCaption(r)).toBe("The average of the AI's scores below.");
    expect(scoreCaption(r)).not.toContain('capped');
  });

  it('no breakdown and nothing rated: the stored score as it is (the cap is applied at run time)', () => {
    expect(effectiveScore({ score: 2, dealbreakersHit: ['onsite'] }, {})).toMatchObject({
      score: 2,
      working: { kind: 'ai' },
    });
  });

  it('weights of the present criteria summing to 0 take the plain mean, never NaN (I2)', () => {
    const zeros = { skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };
    // Arm 1: every weight 0 with a breakdown: the unweighted mean of the AI's five numbers. No weight
    // above 0 contributes, so nonDefault is false and the caption stays plain (taken is false too).
    expect(effectiveScore(AI, {}, zeros)).toMatchObject({
      score: 6.4,
      working: { taken: false, nonDefault: false },
    });
    // Arm 2: only bonus_equity weighted, and bonus_equity has no value: the unweighted mean of the
    // other five, never NaN.
    const r = effectiveScore(AI, {}, { ...zeros, bonus_equity: 3 });
    expect(r.score).toBe(6.4);
    expect(Number.isFinite(r.score as number)).toBe(true);
    // Arm 3: all-zero weights with no AI score and a rating present: that rating's mean, not null.
    expect(effectiveScore(null, { skills: 8 }, zeros)).toMatchObject({
      score: 8,
      rated: 1,
      working: { kind: 'weighted', hasAi: false },
    });
    // Arm 4: all-zero weights with a hit and a mean above 2: capped at 2, not the unweighted mean.
    const bd = { skills: 6, level: 5, location: 4, pay: 7, bonus_equity: null, culture: 6 };
    expect(
      effectiveScore({ score: 2, breakdown: bd, dealbreakersHit: ['onsite'] }, {}, zeros),
    ).toMatchObject({ score: 2, working: { taken: false, raw: 5.6 } });
  });

  it('the divisor is the sum of the weights of the criteria that have a value, never all six', () => {
    // bonus_equity carries weight 5 but has no value: the divisor is the five present weights (2+1+1+1+1 = 6).
    const w = { skills: 2, level: 1, location: 1, pay: 1, bonus_equity: 5, culture: 1 };
    // (7*2 + 6 + 10 + 3 + 6) / 6 = 39/6 = 6.5; the all-six divisor (11) would give 3.5.
    expect(effectiveScore(AI, {}, w)).toMatchObject({
      score: 6.5,
      working: { taken: true, nonDefault: true },
    });
  });

  it('a 0 weight on a criterion that has a value, and a non-default weight on one that has none, take the plain mean and do not read "weighted"', () => {
    // skills has a value but weight 0, so it drops out of the mean; bonus_equity has no value and a
    // non-default weight. The criteria that contribute (level, location, pay, culture) are all at the
    // default weight, so the mean is plain and the caption must not claim a weighted average.
    const w = { skills: 0, level: 1, location: 1, pay: 1, bonus_equity: 2, culture: 1 };
    const r = effectiveScore(AI, {}, w);
    expect(r).toMatchObject({ score: 6.3, working: { taken: true, nonDefault: false } });
    expect(scoreCaption(r)).toBe("The average of the AI's scores below.");
    expect(scoreCaption(r)).not.toContain('weighted');
  });

  // The rated bases, which every arm above reaches only at the default weights: a 0 weight beside a rating.
  // ui-spec: a non-default weight makes the caption read "weighted", and the caption must not claim a weighted
  // average when the mean is the unweighted one - so the adjective follows the weights that contribute, and the
  // 0 that drops a criterion out neither earns nor cancels it.
  it('a 0 weight beside a rated criterion reads "weighted" only when a non-default weight contributes, on both rated captions', () => {
    const zero = { skills: 0, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
    // Arm 1: skills has a value at weight 0 and drops out; pay is rated 5. The four that contribute are all
    // default, so the mean is plain - (6 + 10 + 5 + 6) / 4 = 6.75 -> 6.8 - and the caption stays plain.
    const plain = effectiveScore(AI, { pay: 5 }, zero);
    expect(plain).toMatchObject({ score: 6.8, rated: 1, working: { taken: true, nonDefault: false } });
    expect(scoreCaption(plain)).toBe("The average of the scores below. Yours replace the AI's for the ones you rated.");
    // Arm 2: the same 0 on skills, but level now carries a non-default weight that does contribute, so the mean
    // is weighted - (12 + 10 + 5 + 6) / 5 = 6.6. The 0 does not cancel the adjective on the "Yours replace" base.
    const w = { ...zero, level: 2 };
    const weighted = effectiveScore(AI, { pay: 5 }, w);
    expect(weighted).toMatchObject({ score: 6.6, rated: 1, working: { taken: true, nonDefault: true } });
    expect(scoreCaption(weighted)).toBe("The weighted average of the scores below. Yours replace the AI's for the ones you rated.");
    // Arm 3: all six rated, so the "your six scores" base carries the adjective too -
    // (0 + 12 + 10 + 5 + 4 + 6) / 6 = 6.166... -> 6.2.
    const six = effectiveScore(AI, { skills: 7, level: 6, location: 10, pay: 5, bonus_equity: 4, culture: 6 }, w);
    expect(six).toMatchObject({ score: 6.2, rated: 6, yours: true, working: { taken: true, nonDefault: true } });
    expect(scoreCaption(six)).toBe('The weighted average of your six scores.');
  });

  // The state item 2 probed and declined to pin: `rated` counts any criterion the user rated with no weight
  // check, so a rating whose weight is 0 - which adds value * 0 to the numerator and 0 to the divisor, moving
  // nothing - still picked the partial base and claimed the rating replaced the AI's.
  it('a rated criterion whose weight is 0 moves nothing: the caption reads the nothing-rated base', () => {
    const zero = { skills: 0, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
    // Nothing rated under the same weights: skills is already out at weight 0, so the mean is [6, 10, 3, 6] = 25/4 = 6.25 -> 6.3.
    const baseline = effectiveScore(AI, {}, zero);
    expect(baseline.score).toBe(6.3);
    // skills rated 9 at weight 0: the rating is counted, but the score does not move - 6.3, the same as nothing rated.
    const frozen = effectiveScore(AI, { skills: 9 }, zero);
    expect(frozen).toMatchObject({ rated: 1 });
    expect(frozen.score).toBe(baseline.score);
    expect(scoreCaption(frozen)).toBe("The average of the AI's scores below.");
    expect(scoreCaption(frozen)).not.toContain('Yours replace');
  });

  // Control for the arm above: the same rating on a criterion whose weight is above 0 does move the mean, so
  // the defect arm cannot pass for the reason "rating a criterion never changes the score".
  it('control: the same rating on a criterion whose weight is above 0 moves the score and reads the partial caption', () => {
    // skills rated 9 at its default weight 1: (9 + 6 + 10 + 3 + 6) / 5 = 34/5 = 6.8, against 6.3 on a 0 weight.
    const moved = effectiveScore(AI, { skills: 9 });
    expect(moved).toMatchObject({ score: 6.8, rated: 1, working: { kind: 'weighted' } });
    expect(scoreCaption(moved)).toBe(
      "The average of the scores below. Yours replace the AI's for the ones you rated.",
    );
  });

  // The plain-mean path behind the `wsum > 0` guard: every weight 0 makes wsum 0, so all six rated values count
  // plainly and ratedMoved is `rated` - the caption must still read "your six scores".
  it('all six rated with every weight 0: the plain mean of the user\'s six still reads "your six scores"', () => {
    const zeros = { skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };
    // The AI's five values plus bonus_equity 6 (the I4 arm's rating): (7 + 6 + 10 + 3 + 6 + 6) / 6 = 38/6 = 6.33... -> 6.3.
    const six = effectiveScore(AI, { skills: 7, level: 6, location: 10, pay: 3, bonus_equity: 6, culture: 6 }, zeros);
    expect(six).toMatchObject({ score: 6.3, rated: 6, yours: true, working: { taken: false, raw: 6.3 } });
    expect(scoreCaption(six)).toBe('The average of your six scores.');
  });

  it('no AI score and nothing rated: null', () => {
    expect(effectiveScore(null, {})).toMatchObject({ score: null, working: { kind: 'none' } });
    expect(cap(null, {})).toBe('No score yet.');
  });

  it('a criterion rating replaces the AI\'s value before averaging', () => {
    const r = effectiveScore(AI, { pay: 2, culture: 8 });
    expect(r).toMatchObject({ score: 6.6, yours: false, rated: 2, working: { kind: 'weighted' } });
    expect(scoreCaption(r)).toBe(
      'The average of the scores below. Yours replace the AI\'s for the ones you rated.',
    );
  });

  it('nothing rated with a breakdown: the AI\'s criterion mean, not its separate overall', () => {
    expect(effectiveScore(AI, {})).toEqual({
      score: 6.4,
      yours: false,
      rated: 0,
      working: { kind: 'weighted', hasAi: true, nonDefault: false, taken: true, ratedMoved: 0, raw: 6.4 },
    });
    expect(cap(AI, {})).toBe("The average of the AI's scores below.");
  });

  it('nothing rated with no breakdown: the AI\'s own score', () => {
    expect(effectiveScore({ score: 5, dealbreakersHit: [] }, {})).toEqual({
      score: 5,
      yours: false,
      rated: 0,
      working: { kind: 'ai' },
    });
    expect(cap({ score: 5, dealbreakersHit: [] }, {})).toBe(
      "The AI's overall. Set any criterion and the overall is recomputed.",
    );
  });

  it('treats a cleared (null) bonus_equity rating as unrated, and the criterion takes the AI\'s value or is left out', () => {
    const r = effectiveScore(AI, { bonus_equity: null } as unknown as Parameters<typeof effectiveScore>[1]);
    expect(r.rated).toBe(0);
    expect(r.yours).toBe(false);
    // The AI does not state bonus_equity either: the criterion is left out, the mean is the other five.
    expect(r.score).toBe(6.4);
  });

  it('your overall wins over the criteria, uncapped', () => {
    expect(effectiveScore(AI, { pay: 10, overall: 3 })).toMatchObject({ score: 3, yours: true });
    expect(cap(AI, { pay: 10, overall: 3 })).toBe(
      'You set the overall yourself; it wins over the criteria below.',
    );
  });

  it('all six rated is yours', () => {
    const mine = { skills: 6, level: 5, location: 10, pay: 2, bonus_equity: 5, culture: 8 };
    expect(effectiveScore(AI, mine)).toMatchObject({ score: 6, yours: true, rated: 6 });
    expect(cap(AI, mine)).toBe('The average of your six scores.');
  });

  it('rating bonus_equity on a score with no bonus_equity value still counts (I4)', () => {
    const bd = { skills: 7, level: 6, location: 10, pay: 3, culture: 6 };
    // The AI states five numbers: the rated bonus_equity joins them, (7+6+10+3+6+6)/6 = 6.3.
    for (const breakdown of [bd, { ...bd, bonus_equity: null }]) {
      const r = effectiveScore({ score: 7.4, breakdown, dealbreakersHit: [] }, { bonus_equity: 6 });
      expect(r).toMatchObject({ score: 6.3, yours: false, rated: 1 });
    }
    // No breakdown at all: only the rating has a value.
    expect(effectiveScore({ score: 7.4, dealbreakersHit: [] }, { bonus_equity: 6 })).toMatchObject({
      score: 6,
      rated: 1,
    });
  });

  it('with no AI score: the mean, or nothing', () => {
    expect(effectiveScore(null, { skills: 7, level: 6, pay: 5 })).toMatchObject({
      score: 6,
      rated: 3,
      yours: false,
      working: { kind: 'weighted', hasAi: false },
    });
    expect(cap(null, { skills: 7, level: 6, pay: 5 })).toBe(
      'No AI score: the average of the criteria you rated.',
    );
    expect(cap(null, { pay: 5 })).toBe('No AI score: the average of the criteria you rated.');
    expect(effectiveScore(null, {})).toMatchObject({ score: null, working: { kind: 'none' } });
    expect(cap(null, {})).toBe('No score yet.');
    expect(effectiveScore(null, { overall: 4 })).toMatchObject({ score: 4, yours: true });
    expect(
      effectiveScore(null, { skills: 1, level: 2, location: 3, pay: 4, bonus_equity: 6, culture: 5 }),
    ).toMatchObject({ score: 3.5, yours: true });
  });

  it('five of six rated is not yours', () => {
    expect(
      effectiveScore(AI, { skills: 6, level: 5, location: 10, pay: 2, culture: 8 }).yours,
    ).toBe(false);
    expect(
      effectiveScore(null, { skills: 6, level: 5, location: 10, pay: 2, culture: 8 }).yours,
    ).toBe(false);
  });

  it('a score with no breakdown never uses the AI overall as a criterion base', () => {
    expect(effectiveScore({ score: 6, dealbreakersHit: [] }, { pay: 4 }).score).toBe(4);
  });

  it('the mean of 0-10 values stays in 0-10 without a clamp', () => {
    const zero = { skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };
    const ten = { skills: 10, level: 10, location: 10, pay: 10, bonus_equity: 10, culture: 10 };
    const hi = effectiveScore({ score: 9, breakdown: zero, dealbreakersHit: [] }, ten);
    expect(hi.score).toBe(10);
    expect(scoreCaption(hi)).toBe('The average of your six scores.');
    const lo = effectiveScore({ score: 1, breakdown: ten, dealbreakersHit: [] }, zero);
    expect(lo.score).toBe(0);
    expect(scoreCaption(lo)).toBe('The average of your six scores.');
  });

  it('fractional bases give one-decimal scores', () => {
    const r = effectiveScore(
      { score: 5.1, breakdown: { skills: 6.5, level: 5.3, location: 5, pay: 5, culture: 5 }, dealbreakersHit: [] },
      { skills: 7, level: 6 },
    );
    expect(r.score).toBe(5.6);
    expect(scoreCaption(r)).toBe(
      'The average of the scores below. Yours replace the AI\'s for the ones you rated.',
    );
  });

  it('every score has one decimal', () => {
    for (const mine of [{ pay: 1 }, { pay: 7, skills: 2 }, { culture: 9, level: 1, pay: 4 }]) {
      const s = effectiveScore(
        {
          score: 5.3,
          breakdown: { skills: 6.7, level: 5.1, location: 4.4, pay: 3.9, culture: 6.2 },
          dealbreakersHit: [],
        },
        mine,
      ).score as number;
      expect(Number(s.toFixed(1))).toBe(s);
    }
  });
});

describe('scoreCaption', () => {
  it('the captions the ui-spec lists, one per state', () => {
    expect(cap(null, {})).toBe('No score yet.');
    expect(cap(AI, { overall: 3 })).toBe('You set the overall yourself; it wins over the criteria below.');
    expect(cap(AI, {})).toBe("The average of the AI's scores below.");
    expect(cap(AI, { pay: 2 })).toBe(
      'The average of the scores below. Yours replace the AI\'s for the ones you rated.',
    );
    expect(cap(AI, { skills: 7, level: 6, location: 10, pay: 3, bonus_equity: 5, culture: 6 })).toBe(
      'The average of your six scores.',
    );
    expect(cap(null, { pay: 5 })).toBe('No AI score: the average of the criteria you rated.');
    expect(cap({ score: 5, dealbreakersHit: [] }, {})).toBe(
      "The AI's overall. Set any criterion and the overall is recomputed.",
    );
  });

  it('a non-default weight that takes the weighted path reads "weighted"; weights summing to 0 do not', () => {
    const w = { skills: 1, level: 1, location: 1, pay: 3, bonus_equity: 1, culture: 1 };
    expect(scoreCaption(effectiveScore(AI, {}, w))).toBe(
      "The weighted average of the AI's scores below.",
    );
    const zeros = { skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };
    expect(scoreCaption(effectiveScore(AI, {}, zeros))).toBe("The average of the AI's scores below.");
  });
});

describe('scoreWeightsFromProfile', () => {
  const all1 = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
  it('the default is all 1, the one place it lives', () => {
    expect(DEFAULT_WEIGHTS).toEqual(all1);
  });
  it('bad JSON: all-1 and fellBack', () => {
    expect(scoreWeightsFromProfile('not json{')).toEqual({ weights: all1, fellBack: true });
  });
  it('shapes that parse but are not a plain object: all-1 and fellBack', () => {
    for (const raw of ['[1,2,3]', '3', 'null', 'true']) {
      expect(scoreWeightsFromProfile(raw)).toEqual({ weights: all1, fellBack: true });
    }
  });
  it('an empty object is a plain object with no present key: all-1 and no fellBack', () => {
    expect(scoreWeightsFromProfile('{}')).toEqual({ weights: all1, fellBack: false });
  });
  it('a present key outside 0-5 is rejected and the others are kept', () => {
    for (const raw of ['{"pay":99,"skills":2}', '{"pay":-1,"skills":2}', '{"pay":1e400,"skills":2}']) {
      expect(scoreWeightsFromProfile(raw)).toEqual({ weights: { ...all1, skills: 2 }, fellBack: true });
    }
  });
  it('a present wrong-typed or null key behaves the same', () => {
    // In-range wrong types: the range check alone would not reject them, the type check must.
    for (const raw of ['{"pay":"3","skills":2}', '{"pay":null,"skills":2}']) {
      expect(scoreWeightsFromProfile(raw)).toEqual({ weights: { ...all1, skills: 2 }, fellBack: true });
    }
  });
  it('control: a key merely missing is legitimate growth, fellBack stays false', () => {
    expect(scoreWeightsFromProfile('{"pay":3}')).toEqual({ weights: { ...all1, pay: 3 }, fellBack: false });
  });
  it('control: the NULL column is "no weights", not corruption', () => {
    expect(scoreWeightsFromProfile(null)).toEqual({ weights: all1, fellBack: false });
  });
  it('an empty string reads as corruption, not "no weights": all-1 and fellBack', () => {
    // The only writer stores JSON.stringify of the strict six-key schema, or leaves the column NULL, so
    // '' never reaches production. This pins that a hand-edited empty column is corruption, and that the
    // guard is `raw == null` (NULL is "no weights") and not `!raw`, which would read '' as absent weights.
    expect(scoreWeightsFromProfile('')).toEqual({ weights: all1, fellBack: true });
  });
  it('stored keys read under a later schema: present keys kept, unknown keys ignored', () => {
    expect(scoreWeightsFromProfile('{"skills":2,"pay":3,"growth":4}')).toEqual({
      weights: { ...all1, skills: 2, pay: 3 },
      fellBack: false,
    });
  });
  it('a full six-key object reads as stored, boundaries inclusive', () => {
    expect(
      scoreWeightsFromProfile('{"skills":2,"level":3,"location":1,"pay":4,"bonus_equity":5,"culture":0.5}'),
    ).toEqual({
      weights: { skills: 2, level: 3, location: 1, pay: 4, bonus_equity: 5, culture: 0.5 },
      fellBack: false,
    });
  });
});

describe('YourScoresPatch', () => {
  it('takes whole 0-10 values or null, and at least one key', () => {
    expect(YourScoresPatch.safeParse({ pay: 7 }).success).toBe(true);
    expect(YourScoresPatch.safeParse({ pay: null }).success).toBe(true);
    for (const bad of [
      {},
      { pay: 7.5 },
      { pay: 11 },
      { pay: -1 },
      { pay: '7' },
      { foo: 1 },
    ])
      expect(YourScoresPatch.safeParse(bad).success).toBe(false);
  });
});
