import { Outcome, ParseOutput, RunKind, ScoreCall, ScreenOutput, ScoreOutput, SYSTEM_STATUSES, Status, ViewInput } from './schemas';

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
  it('ViewInput takes the six input kinds and rejects button/modifier fields, unknown keys and out-of-range values', () => {
    const ok = [
      { type: 'click', x: 0, y: 900, clickCount: 2 },
      { type: 'wheel', x: 1366, y: 0, dx: 0, dy: -120 },
      { type: 'key', key: 'Enter' },
      { type: 'text', text: 'a'.repeat(2000) },
      { type: 'back' },
      { type: 'reload' },
    ];
    for (const e of ok) expect(ViewInput.safeParse(e).success, JSON.stringify(e)).toBe(true);
    const bad = [
      { type: 'click', x: 1, y: 1, clickCount: 1, button: 'middle' },
      { type: 'click', x: 1, y: 1, clickCount: 1, modifiers: 2 },
      { type: 'key', key: 'Enter', modifiers: 4 },
      { type: 'wheel', x: 1, y: 1, dx: 0, dy: 120, modifiers: 2 },
      { type: 'key', key: 'a' },
      { type: 'key', key: 'F5' },
      { type: 'click', x: 1, y: 1, clickCount: 3 },
      { type: 'click', x: -1, y: 1, clickCount: 1 },
      { type: 'click', x: 1, y: 901, clickCount: 1 },
      { type: 'click', x: Number.NaN, y: 1, clickCount: 1 },
      { type: 'wheel', x: 1, y: 1, dx: 0, dy: Infinity },
      { type: 'text', text: '' },
      { type: 'text', text: 'a'.repeat(2001) },
      { type: 'back', url: 'https://evil.example' },
      { type: 'move', x: 1, y: 1 },
    ];
    for (const e of bad) expect(ViewInput.safeParse(e).success, JSON.stringify(e)).toBe(false);
  });
});
