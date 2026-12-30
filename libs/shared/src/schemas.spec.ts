import { asSchema } from 'ai';
import { toJSONSchema } from 'zod';
import type { BreakdownKey, CompanyView, JobDetail } from './schemas';
import { DAY } from './dates';
import { BREAKDOWN_KEYS, isOldResearch, Outcome, RESEARCH_TTL_DAYS, researchExpiresAt, ParseCall, ParseOutput, ResearchCall, ResearchOutput, RoundInput, RoundPatch, TOPICS, INSIGHTS, OVERVIEW, PayFigure, PayList, PayCall, StoredInsights, RunKind, ScoreCall, ScoreLearnedCall, Distilled, ScreenOutput, MatchOutput, MatchVerdict, DupAuto, PostsCall, ScoreOutput, scoreWeights, SYSTEM_STATUSES, Status, ViewInput, LOOK_CAP } from './schemas';

const JOB1 = {"companyName":"Ladders (posting for a client company)","positionTitle":"Forward Deployed Engineer","location":"United States","workMode":"Remote","salary":"$180K/yr - $240K/yr","technologies":["AI/ML","LLM-based methods","APIs","Distributed systems","Backend","Frontend","Infrastructure"],"description":"A Forward Deployed Engineer role at the intersection of software engineering, customer delivery, and applied AI, for a client in the Enterprise Technology space. Responsibilities include engaging directly with customers to identify workflows and pain points, developing core platform features and customer-specific integrations, building and deploying AI-enabled applications and workflow automation, translating customer needs into technical requirements, overseeing delivery from prototype to production, integrating with customer systems and data sources, collaborating with cross-functional teams, and debugging deployed environments. Requires 8+ years of software engineering experience, proficiency in applying AI/ML techniques (especially LLM-based methods), scalable system design experience, strong backend/distributed systems/API background, full-stack comfort, ability to navigate ambiguous customer environments, and strong communication and debugging skills.","benefits":["Career advancement opportunities with strong performance","100% employer-paid comprehensive health care for employees and families","14 weeks of paid maternity and paternity leave at normal pay","Unlimited PTO with management approval","Professional development and continued learning opportunities","Optional 401K, FSA, and equity incentives available","Mental health benefits through Tara Mind"],"companyClaims":["Equal opportunity employer","Encourages applicants even if they don't meet every qualification"]};

describe('schemas', () => {
  it('a round date is an instant in 2000-2100, with a day of slack for time zones', () => {
    const ok = (s: string) => RoundInput.safeParse({ kind: 'Phone', scheduledAt: s, people: [] }).success;
    expect(['2026-11-24T21:00:00.000Z', '1999-12-31T10:00:00.000Z', '2101-01-01T07:59:00.000Z'].map(ok)).toEqual([true, true, true]);
    expect(['0002-11-24T21:00:00.000Z', '1999-12-30T23:59:00.000Z', '2101-01-02T00:00:00.000Z', '9999-12-31T23:59:00.000Z'].map(ok)).toEqual([false, false, false, false]);
    expect(RoundInput.safeParse({ kind: 'Phone', scheduledAt: '0002-01-01T00:00:00.000Z', people: [] }).error?.issues[0].message).toBe('must be a date in 2000-2100');
    expect(RoundPatch.safeParse({ scheduledAt: '0002-01-01T00:00:00.000Z' }).success).toBe(false);
    expect(RoundPatch.safeParse({ scheduledAt: null }).success).toBe(true);
  });

  it('research expires RESEARCH_TTL_DAYS after it finished', () => {
    expect(DAY).toBe(86_400_000);
    expect(researchExpiresAt(1_000)).toBe(1_000 + RESEARCH_TTL_DAYS * 86_400_000);
  });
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
  it('Distilled: dealbreakers absent, null, a bad item and a bad array', () => {
    expect(Distilled.parse({ preferences: [] }).dealbreakers).toBeUndefined();
    expect(Distilled.parse({ preferences: [], dealbreakers: 'x' }).dealbreakers).toBeNull();
    expect(Distilled.parse({ preferences: [], dealbreakers: null }).dealbreakers).toBeNull();
    expect(Distilled.parse({ preferences: [], dealbreakers: [{ text: 'a', jobs: [1] }, { text: 'b', jobs: '1,2' }] }).dealbreakers).toEqual([
      { text: 'a', jobs: [1], from: null, replaces: null, conflict: null },
      null,
    ]);
  });
  it('ScoreCall: learnedHit absent is [], a non-array is null', () => {
    const base = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
    expect(ScoreCall.parse(base).learnedHit).toEqual([]);
    expect(ScoreCall.parse({ ...base, learnedHit: 'd7' }).learnedHit).toBeNull();
    expect(ScoreCall.parse({ ...base, learnedHit: ['d7'] }).learnedHit).toEqual(['d7']);
    expect(ScoreCall.parse({ ...base, dealbreakerWhy: 5 }).dealbreakerWhy).toBeUndefined();
    expect(ScoreCall.parse({ ...base, dealbreakerWhy: { d7: 'why' } }).dealbreakerWhy).toEqual({ d7: 'why' });
    expect(ScoreLearnedCall.parse({ ...base, learnedHit: ['d7'] }).learnedHit).toEqual(['d7']);
  });
  it('ScoreOutput breakdown: bonus_equity is optional, null stays null, a number stays, a wrong type reads as absent', () => {
    const old = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
    const five = { skills: 8, level: 7, location: 10, pay: 5, culture: 6 };
    const read = (b: unknown) => ScoreOutput.parse({ ...old, breakdown: b }).breakdown;
    expect(read(five)).toEqual(five);
    expect(read(five)).not.toHaveProperty('bonus_equity');
    expect(read({ ...five, bonus_equity: null })).toEqual({ ...five, bonus_equity: null });
    expect(read({ ...five, bonus_equity: 4 })).toEqual({ ...five, bonus_equity: 4 });
    expect(read({ ...five, bonus_equity: 'x' })).toEqual(five);
    expect(read({ ...five, bonus_equity: 'x' })).not.toHaveProperty('bonus_equity');
    expect(BREAKDOWN_KEYS).toEqual(['skills', 'level', 'location', 'pay', 'bonus_equity', 'culture']);
  });
  it('ScoreCall reads a wrong-typed bonusEquityFrom as null, keeps a string, and still tells the model string|null', () => {
    const old = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
    for (const bad of [5, { a: 1 }, ['x'], true]) {
      const r = ScoreCall.safeParse({ ...old, bonusEquityFrom: bad });
      expect(r.success).toBe(true);
      expect(r.data?.bonusEquityFrom).toBeNull();
      expect(ScoreLearnedCall.parse({ ...old, bonusEquityFrom: bad }).bonusEquityFrom).toBeNull();
    }
    expect(ScoreCall.parse({ ...old, bonusEquityFrom: 'post: RSUs' }).bonusEquityFrom).toBe('post: RSUs');
    expect(ScoreCall.parse({ ...old, bonusEquityFrom: null }).bonusEquityFrom).toBeNull();
    const props = (asSchema(ScoreCall).jsonSchema as { properties: Record<string, unknown> }).properties;
    expect(JSON.stringify(props['bonusEquityFrom'])).toMatch(/"string"/);
    expect(JSON.stringify(props['bonusEquityFrom'])).toMatch(/"null"/);
    expect(JSON.stringify(toJSONSchema(ScoreCall, { target: 'draft-7', io: 'input' }).properties?.['bonusEquityFrom'])).toMatch(/"string".*"null"|"null".*"string"/);
  });
  it('ScoreLearnedCall reads a reply without adjustments (or with a non-array) as [], and a bad item as null, never failing the score', async () => {
    const old = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
    expect(ScoreLearnedCall.parse(old).adjustments).toEqual([]);
    const adj = { criterion: 'pay', delta: -1, preferenceId: 'p7', because: 'b' };
    expect(ScoreLearnedCall.parse({ ...old, adjustments: [adj] }).adjustments).toEqual([adj]);
    expect(ScoreLearnedCall.parse({ ...old, adjustments: [{ ...adj, criterion: 'vibe' }, adj, 'pay'] }).adjustments).toEqual([null, adj, null]);
    expect(ScoreLearnedCall.parse({ ...old, adjustments: 'none' }).adjustments).toEqual([]);
    // The model is still told each item's shape.
    const json = (await asSchema(ScoreLearnedCall).jsonSchema) as { required?: string[] };
    expect(JSON.stringify(json)).toContain('"preferenceId":{"type":"string"}');
    // Optional to the model: a reply may leave it out.
    expect(json.required ?? []).not.toContain('adjustments');
    expect(json.required ?? []).toContain('score');
    // Only the handler writes learned: a model's own is stripped from either call.
    const forged = { ...old, learned: { sent: [1], runId: 1, adjustments: [] } };
    expect(ScoreCall.parse(forged)).not.toHaveProperty('learned');
    expect(ScoreLearnedCall.parse(forged)).not.toHaveProperty('learned');
  });
  it('match and screen are run kinds between read and research, with a misfit verdict and a reason', () => {
    expect(RunKind.options).toEqual(['read', 'match', 'screen', 'research', 'score', 'round', 'posts']);
    expect(MatchOutput.safeParse({ copyOf: null, checked: [3], failed: false }).success).toBe(true);
    expect(MatchOutput.safeParse({ copyOf: 4, checked: [4], failed: false, confidence: 92 }).success).toBe(true);
    expect(MatchOutput.safeParse({ copyOf: 4, checked: [4], failed: false, confidence: '92' }).success).toBe(false);
    expect(MatchOutput.safeParse({ copyOf: 'x', checked: [], failed: false }).success).toBe(false);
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
  it('ParseCall requires postedBy and employer (in the JSON schema too); the stored ParseOutput does not', async () => {
    const old = { companyName: 'A', positionTitle: 'B', location: null, workMode: null, salary: null, technologies: [], description: '', benefits: [], companyClaims: [] };
    const call = { ...old, isJobPosting: true };
    expect(ParseCall.safeParse(call).success).toBe(false);
    expect(ParseCall.safeParse({ ...call, postedBy: [] }).success).toBe(false);
    expect(ParseCall.safeParse({ ...call, employer: null }).success).toBe(false);
    expect(ParseCall.safeParse({ ...call, postedBy: [], employer: null }).success).toBe(true);
    expect(ParseOutput.safeParse(old).success).toBe(true);
    const json = (await asSchema(ParseCall).jsonSchema) as { required: string[] };
    expect(json.required).toEqual(expect.arrayContaining(['postedBy', 'employer']));
  });
  it("ParseOutput accepts job 1's stored parse", () => {
    expect(ParseOutput.safeParse(JOB1).success).toBe(true);
  });
  it('ResearchOutput is lenient: old shape, no client, a client, and the full new shape; isOldResearch is true only for the old one', () => {
    const old = { facts: [{ key: 'size', value: 'x', sources: [], vsPost: 'not_in_post' }] };
    const none = { client: null, why: 'w' };
    const named = { client: { name: 'T', how: 'search' }, companyKey: 't' };
    const full = { client: { name: 'T', how: 'search', sure: 'high', why: 'w', evidence: ['u'] }, companyKey: 't', facts: [{ key: 'funding', value: null, sources: [], asOf: '2026-01', vsPost: 'confirmed' }] };
    for (const o of [old, none, named, full]) expect(ResearchOutput.safeParse(o).success, JSON.stringify(o)).toBe(true);
    expect(isOldResearch(old)).toBe(true);
    for (const o of [none, named, full, null, undefined, 'x', { facts: 'no' }, {}]) expect(isOldResearch(o), JSON.stringify(o)).toBe(false);
    expect(ResearchOutput.safeParse({ facts: [{ ...old.facts[0], key: 'salary' }] }).success).toBe(false);
  });
  it('ResearchCall wants every fact dated', () => {
    const f = { key: 'news', value: null, sources: [], vsPost: 'not_in_post' };
    expect(ResearchCall.safeParse({ facts: [f] }).success).toBe(false);
    expect(ResearchCall.safeParse({ facts: [{ ...f, asOf: null }] }).success).toBe(true);
  });
  it('INSIGHTS and OVERVIEW partition TOPICS', () => {
    expect(TOPICS).toHaveLength(20);
    expect([...INSIGHTS.flatMap((g) => g.topics), ...OVERVIEW.topics].sort()).toEqual([...TOPICS].sort());
  });
  it('PayFigure repairs fields', () => {
    const p = (o: object) => PayFigure.parse({ figure: '$1', ...o });
    expect(p({ low: '100000', high: -1 })).toMatchObject({ low: null, high: null });
    expect(p({ low: 200, high: 100 })).toMatchObject({ low: null, high: null });
    expect(p({ low: 0, high: 5 })).toMatchObject({ low: null, high: null });
    expect(p({ low: 100_000, high: 100_000, shape: 'median' })).toMatchObject({ low: 100_000, high: 100_000, shape: null });
    expect(['2025-13', '2025-02-30', 'Dec 2025', 5, '2025-1', '0000-00', '2025-04-31', '2025-04-00', '0000', '1989-05'].map((asOf) => p({ asOf }).asOf)).toEqual(Array(10).fill(null));
    expect(['2025', '2025-12', '2026-02-28', '2024-02-29', '1990-01'].map((asOf) => p({ asOf }).asOf)).toEqual(['2025', '2025-12', '2026-02-28', '2024-02-29', '1990-01']);
    expect(PayFigure.safeParse({ figure: '' }).success).toBe(false);
  });
  it('PayFigure plots only a plausible annual USD range; the figure text stays', () => {
    const p = (low: number, high: number) => PayFigure.parse({ figure: '$1', low, high });
    for (const [low, high] of [[1e13, 1e13], [1e300, 1e300], [50, 80], [9_999, 20_000], [20_000, 10_000_001]]) expect(p(low, high)).toMatchObject({ figure: '$1', low: null, high: null });
    expect(p(10_000, 10_000_000)).toMatchObject({ low: 10_000, high: 10_000_000 });
    expect(p(150_000, 150_000)).toMatchObject({ low: 150_000, high: 150_000 });
  });
  it('PayFigure drops an in-range low above high but keeps the figure', () => {
    expect(PayFigure.parse({ figure: '$1', low: 200_000, high: 100_000 })).toMatchObject({ figure: '$1', low: null, high: null });
  });
  it('PayList drops figure-less and junk items', () => {
    expect(PayList.parse([{ low: 1 }, 'x', null, { figure: '' }, { figure: '$1' }])).toHaveLength(1);
    expect(PayList.parse('x')).toEqual([]);
    expect(PayCall.parse({ pay: 'x', summary: 3 })).toEqual({ pay: [], summary: null });
  });
  it('ResearchCall tolerates summaries', () => {
    for (const summaries of [[], undefined]) expect(ResearchCall.parse({ facts: [], summaries }).summaries).toBeNull();
    const r = ResearchCall.parse({ facts: [], summaries: { overview: 'o', bogus: 1 } });
    expect(r.summaries).toEqual({ overview: 'o', about: null, culture: null, career: null, worklife: null, leadership: null, outlook: null, other: null });
  });
  it('call schemas emit no pattern', () => {
    for (const s of [ResearchCall, PayCall]) {
      const j = JSON.stringify(toJSONSchema(s, { target: 'draft-7', io: 'input' }));
      expect(j).not.toContain('"pattern"');
      expect(j).not.toContain('"maxLength"');
    }
    type Obj = { required: string[]; properties: Record<string, { items?: { anyOf: { properties?: object }[] } }> };
    const pay = asSchema(PayCall).jsonSchema as Obj;
    expect(pay.required).toContain('pay');
    expect(Object.keys(pay.properties['pay'].items!.anyOf[0].properties!)).toEqual(expect.arrayContaining(['shape', 'asOf']));
    expect((asSchema(ResearchCall).jsonSchema as Obj).required).toContain('summaries');
  });
  it('ResearchOutput strips insight keys', () => {
    const r = ResearchOutput.parse({ facts: [], summaries: 7, pay: 'x' });
    expect(r).not.toHaveProperty('summaries');
    expect(r).not.toHaveProperty('pay');
  });
  it('StoredInsights reads a non-array stored pay as null (not run); the call schema repairs it to []', () => {
    expect(StoredInsights.parse({ pay: 'x' }).pay).toBeNull();
    expect(StoredInsights.parse({ pay: {} }).pay).toBeNull();
    expect(StoredInsights.parse({ pay: null }).pay).toBeNull();
    expect(StoredInsights.parse({}).pay ?? null).toBeNull();
    expect(StoredInsights.parse({ pay: [] }).pay).toEqual([]);
    expect(StoredInsights.parse({ pay: [{ figure: '$1' }, 'junk'] }).pay).toHaveLength(1);
    expect(PayCall.parse({ pay: 'x' }).pay).toEqual([]);
  });
  it('JobDetail carries companyResearch (a CompanyView or null)', () => {
    expectTypeOf<JobDetail['companyResearch']>().toEqualTypeOf<CompanyView | null>();
    expectTypeOf<JobDetail['company']>().toEqualTypeOf<string | null>();
  });
  // Optional, as scoreWeights is: JobDetail is fetched with no zod parse, so a body that omits the field is `undefined`
  // at runtime. Making it required fails this assertion and the typed fixture in apps/web/src/test/fixtures.tsx; the
  // untyped mocks (web-e2e's, Company.spec.tsx's casts) never see it, which is why every read is `d.yourNotes?.[k]`.
  it('JobDetail.yourNotes is optional, so an absent field reads as none rather than throwing', () => {
    expectTypeOf<JobDetail['yourNotes']>().toEqualTypeOf<Partial<Record<BreakdownKey, string>> | undefined>();
  });
});

describe('scoreWeights', () => {
  const six = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: 1, culture: 1 };
  // The two values no JSON body can carry, and the one JSON.parse turns into Infinity: the schema refuses all three,
  // which is why Weight carries no .finite(). Pinned here because neither HTTP nor jsdom's number input can send them.
  it.each([NaN, Infinity, -Infinity])('refuses %s', (v) => expect(scoreWeights.safeParse({ ...six, skills: v }).success).toBe(false));
  it('accepts the bounds and the half steps, and refuses everything outside them', () => {
    expect(scoreWeights.safeParse({ ...six, skills: 0, culture: 5 }).success).toBe(true);
    expect(scoreWeights.safeParse({ ...six, pay: 2.5 }).success).toBe(true);
    for (const v of [0.3, 5.5, -0.5, '2', null, undefined]) expect(scoreWeights.safeParse({ ...six, skills: v }).success).toBe(false);
  });
  it('needs all six keys and refuses a seventh', () => {
    expect(scoreWeights.safeParse({ ...six, growth: 1 }).success).toBe(false);
    for (const k of BREAKDOWN_KEYS) expect(scoreWeights.safeParse(Object.fromEntries(Object.entries(six).filter(([x]) => x !== k))).success).toBe(false);
  });
});

describe('MatchVerdict and DupAuto', () => {
  it("MatchVerdict takes any number as confidence (the range is the handler's job), or none", () => {
    expect(MatchVerdict.parse({ verdict: 'same', reason: 'r', confidence: 120 }).confidence).toBe(120);
    expect(MatchVerdict.safeParse({ verdict: 'same', reason: 'r' }).success).toBe(true);
    expect(MatchVerdict.parse({ verdict: 'same', reason: 'r', confidence: 'high' }).confidence).toBeUndefined(); // a wrong type is dropped, not refused
  });
  it('DupAuto is a switch and a whole-number minimum of 50-100, nothing else', () => {
    expect(DupAuto.safeParse({ enabled: true, min: 85 }).success).toBe(true);
    for (const min of [49, 101, 85.5, '85']) expect(DupAuto.safeParse({ enabled: true, min }).success).toBe(false);
    expect(DupAuto.safeParse({ enabled: true, min: 50 }).success && DupAuto.safeParse({ enabled: false, min: 100 }).success).toBe(true);
    expect(DupAuto.safeParse({ enabled: true, min: 85, extra: 1 }).success).toBe(false);
    expect(DupAuto.safeParse({ min: 85 }).success).toBe(false);
  });
});

describe('other posts of a job', () => {
  it('MatchOutput keeps knownPost and reads an old output without it', () => {
    expect(MatchOutput.parse({ copyOf: 7, checked: [7], failed: false, confidence: 82, knownPost: { foundAt: '2026-12-20T00:00:00.000Z' } }).knownPost).toEqual({ foundAt: '2026-12-20T00:00:00.000Z' });
    expect(MatchOutput.parse({ copyOf: null, checked: [], failed: false }).knownPost).toBeUndefined();
  });
  it('PostsCall takes a candidate with nulls, and refuses one with no url', () => {
    const c = { url: 'https://a.example/1', site: null, title: null, location: null, workMode: null, salary: null, technologies: null, description: null };
    expect(PostsCall.parse({ posts: [c] }).posts).toHaveLength(1);
    const { url: _, ...noUrl } = c;
    expect(PostsCall.safeParse({ posts: [noUrl] }).success).toBe(false);
  });
});

describe('every look-alike of a job', () => {
  const looks = [{ id: 807, exact: true, via: 'title', verdict: 'different', confidence: 87, reason: 'r' }, { id: 500, exact: false, via: 'post', verdict: 'same', foundAt: '2026-12-20T00:00:00.000Z' }];
  const row = { copyOf: null, checked: [807], failed: false, verdict: 'different', confidence: 87, looks, capped: true };
  it('MatchOutput keeps looks and capped', () => {
    expect(MatchOutput.parse(row)).toEqual(row);
  });
  it('a look takes only the three routes and three verdicts, or no verdict yet', () => {
    const ok = (over: object) => MatchOutput.safeParse({ ...row, looks: [{ ...looks[0], ...over }] }).success;
    expect([ok({ via: 'ai', verdict: null }), ok({ verdict: 'unsure' })]).toEqual([true, true]);
    expect([ok({ via: 'guess' }), ok({ verdict: 'maybe' }), ok({ verdict: undefined }), ok({ exact: undefined })]).toEqual([false, false, false, false]);
  });
  it("a top-level verdict 'same' is still refused (P10)", () => {
    expect(MatchOutput.safeParse({ copyOf: null, checked: [], failed: false, verdict: 'same' }).success).toBe(false);
  });
  it('LOOK_CAP is 12', () => {
    expect(LOOK_CAP).toBe(12);
  });
});
