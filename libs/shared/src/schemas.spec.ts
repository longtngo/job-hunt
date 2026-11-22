import { Outcome, ParseOutput, RunKind, ScoreCall, ScreenOutput, ScoreOutput, SYSTEM_STATUSES, Status } from './schemas';

describe('schemas', () => {
  it('Outcome values are capitalised', () => {
    expect(Outcome.options).toEqual(['Accepted', 'Rejected', 'Abandoned']);
  });
  it('system statuses are statuses', () => {
    for (const s of SYSTEM_STATUSES) expect(Status.options).toContain(s);
  });
  it('ParseOutput rejects bad workMode and accepts nulls', () => {
    const ok = { companyName: 'A', positionTitle: 'B', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [] };
    expect(ParseOutput.safeParse(ok).success).toBe(true);
    expect(ParseOutput.safeParse({ ...ok, workMode: 'Home' }).success).toBe(false);
  });
  it('ScoreOutput reads old runs with no breakdown; the score call takes a reply without one, but a breakdown given needs all five', () => {
    const old = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
    const breakdown = { skills: 8, level: 7, location: 10, pay: 5, culture: 6 };
    expect(ScoreOutput.safeParse(old).success).toBe(true);
    expect(ScoreOutput.parse({ ...old, breakdown }).breakdown).toEqual(breakdown);
    expect(ScoreCall.safeParse(old).success).toBe(true);
    expect(ScoreCall.safeParse({ ...old, breakdown: { ...breakdown, culture: undefined } }).success).toBe(false);
    expect(ScoreCall.safeParse({ ...old, breakdown }).success).toBe(true);
  });
  it('screen is a run kind between read and research, with a misfit verdict and a reason', () => {
    expect(RunKind.options).toEqual(['read', 'screen', 'research', 'score', 'round']);
    expect(ScreenOutput.safeParse({ obviousMisfit: true, reason: 'Sales role.' }).success).toBe(true);
    expect(ScreenOutput.safeParse({ obviousMisfit: 'yes', reason: '' }).success).toBe(false);
  });
});
