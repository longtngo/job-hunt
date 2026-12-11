import { effectiveScore, scoreCaption, YourScoresPatch } from './your-scores';

const AI = {
  score: 5,
  breakdown: { skills: 7, level: 6, location: 10, pay: 3, culture: 6 },
};
const cap = (
  ai: Parameters<typeof effectiveScore>[0],
  mine: Parameters<typeof effectiveScore>[1],
) => scoreCaption(effectiveScore(ai, mine));

describe('effectiveScore', () => {
  it('recomputes from the changed criteria', () => {
    const r = effectiveScore(AI, { pay: 2, culture: 8 });
    expect(r).toMatchObject({ score: 5.2, yours: false, rated: 2 });
    expect(scoreCaption(r)).toBe(
      'Recomputed: AI overall 5.0 + your changes (pay −1, culture +2) averaged over 6 criteria = 5.0 + 0.2 = 5.2.',
    );
  });
  it('keeps the AI score when nothing is rated', () => {
    expect(effectiveScore(AI, {})).toEqual({
      score: 5,
      yours: false,
      rated: 0,
      working: { kind: 'ai' },
    });
    expect(cap(AI, {})).toBe(
      "The AI's overall. Set any criterion and the overall is recomputed.",
    );
  });
  it('treats a cleared (null) bonus_equity rating as unrated', () => {
    const r = effectiveScore(AI, { bonus_equity: null } as unknown as Parameters<typeof effectiveScore>[1]);
    expect(r.rated).toBe(0);
    expect(r.yours).toBe(false);
    expect(r.score).toBe(AI.score);
  });
  it('prints a negative mean with a minus', () => {
    const r = effectiveScore(AI, { pay: 2 });
    expect(r.score).toBe(4.8);
    expect(scoreCaption(r)).toMatch(/= 5\.0 − 0\.2 = 4\.8\.$/);
  });
  it('your overall wins over the criteria', () => {
    expect(effectiveScore(AI, { pay: 10, overall: 3 })).toMatchObject({
      score: 3,
      yours: true,
    });
    expect(cap(AI, { pay: 10, overall: 3 })).toBe(
      'You set the overall yourself; it wins over the criteria.',
    );
  });
  it('all six rated is yours', () => {
    expect(
      effectiveScore(AI, {
        skills: 6,
        level: 5,
        location: 10,
        pay: 2,
        bonus_equity: 5,
        culture: 8,
      }),
    ).toMatchObject({ score: 4.8, yours: true, rated: 6 });
  });
  it('rating bonus_equity on a score with no bonus_equity value moves it from the AI overall (I4)', () => {
    const bd = { skills: 7, level: 6, location: 10, pay: 3, culture: 6 };
    for (const breakdown of [bd, { ...bd, bonus_equity: null }, undefined]) {
      const r = effectiveScore({ score: 7.4, breakdown }, { bonus_equity: 6 });
      expect(r).toMatchObject({ score: 7.2, yours: false, rated: 1 });
      expect(scoreCaption(r)).toContain('bonus_equity −1.4');
      expect(scoreCaption(r)).toContain('averaged over 6 criteria');
    }
  });
  it('with no AI score: the mean, or nothing', () => {
    expect(effectiveScore(null, { skills: 7, level: 6, pay: 5 })).toMatchObject(
      { score: 6, rated: 3, yours: false },
    );
    expect(cap(null, { skills: 7, level: 6, pay: 5 })).toBe(
      'No AI score: the mean of your 3 criteria (skills 7, level 6, pay 5) = 6.0.',
    );
    expect(cap(null, { pay: 5 })).toMatch(
      /your 1 criterion \(pay 5\) = 5\.0\.$/,
    );
    expect(effectiveScore(null, {})).toMatchObject({
      score: null,
      working: { kind: 'none' },
    });
    expect(cap(null, {})).toBe('No score yet.');
    expect(effectiveScore(null, { overall: 4 })).toMatchObject({
      score: 4,
      yours: true,
    });
    expect(
      effectiveScore(null, {
        skills: 1,
        level: 2,
        location: 3,
        pay: 4,
        bonus_equity: 6,
        culture: 5,
      }),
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
  it('a score with no breakdown uses the AI overall as every base (R6)', () => {
    expect(effectiveScore({ score: 6 }, { pay: 4 }).score).toBe(5.7);
  });
  it('clamps to 0-10 and the caption keeps its arithmetic true', () => {
    const zero = { skills: 0, level: 0, location: 0, pay: 0, bonus_equity: 0, culture: 0 };
    const hi = effectiveScore(
      { score: 9, breakdown: zero },
      { skills: 10, level: 10, location: 10, pay: 10, bonus_equity: 10, culture: 10 },
    );
    expect(hi.score).toBe(10);
    expect(scoreCaption(hi)).toMatch(
      /= 9\.0 \+ 10\.0 = 19\.0, capped at 10\.0\.$/,
    );
    const ten = { skills: 10, level: 10, location: 10, pay: 10, bonus_equity: 10, culture: 10 };
    const lo = effectiveScore({ score: 1, breakdown: ten }, zero);
    expect(lo.score).toBe(0);
    expect(scoreCaption(lo)).toMatch(
      /= 1\.0 − 10\.0 = −9\.0, capped at 0\.0\.$/,
    );
  });
  it('fractional bases give one-decimal scores and deltas', () => {
    const r = effectiveScore(
      {
        score: 5.1,
        breakdown: { skills: 6.5, level: 5.3, location: 5, pay: 5, culture: 5 },
      },
      { skills: 7, level: 6 },
    );
    expect(r.score).toBe(5.3);
    expect(scoreCaption(r)).toContain('(skills +0.5, level +0.7)');
  });
  it('every score has one decimal', () => {
    for (const mine of [
      { pay: 1 },
      { pay: 7, skills: 2 },
      { culture: 9, level: 1, pay: 4 },
    ]) {
      const s = effectiveScore(
        {
          score: 5.3,
          breakdown: {
            skills: 6.7,
            level: 5.1,
            location: 4.4,
            pay: 3.9,
            culture: 6.2,
          },
        },
        mine,
      ).score as number;
      expect(Number(s.toFixed(1))).toBe(s);
    }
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
