import { type ScoreOutput, ApplyEssayOutput, ApplyMapOutput, FormReadOutput, ClientCall, Distilled, ParseCall, ParseOutput, PayCall, prompts, ResearchCall, RoundOutput, TOPICS, ScoreCall, ScoreLearnedCall, MatchVerdict, ScreenOutput, SearchCall, SkillListCall, SkillMatchCall, ReportSkillsCall, CareerCompareCall, CareerReadCall, ResumeAskCall, ResumeWordingCall, JobResumeCall } from '@jh/shared';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { classify } from './classify';
import { aiModels, FIXED, fakeModels, TOOLS, type Task } from './models';
import { AiTimeout, normalizeScore, runTask, TIMEOUT_MS } from './tasks';
import { errorMessage } from '@jh/shared';

const live = () => new AbortController().signal;
const schema = z.object({ a: z.string() });
const reply = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
  warnings: [],
});
const modelsOf = (m: MockLanguageModelV4) =>
  ({ parse: () => m, screen: () => m, client: () => m, research: () => m, pay: () => m, score: () => m, round: () => m, learn: () => m, search: () => m, match: () => m, posts: () => m, skillList: () => m, skillMatch: () => m, reportSkills: () => m, careerRead: () => m, careerCompare: () => m, resumeWording: () => m, jobResume: () => m, resumeAsk: () => m, resumeFacts: () => m, formRead: () => m, applyMap: () => m, applyEssay: () => m, chat: () => m });

describe('runTask', () => {
  it('returns the parsed output, the model id, and sends maxRetries 0 plus an abort signal', async () => {
    const m = new MockLanguageModelV4({ modelId: 'mock-1', doGenerate: reply('{"a":"x"}') });
    const res = await runTask(modelsOf(m), 'parse', 'p', schema, live());
    expect(res).toEqual({ output: { a: 'x' }, model: 'mock-1', costUsd: null, toolCalls: [], mcpAttached: false });
    expect(m.doGenerateCalls).toHaveLength(1);
    expect(m.doGenerateCalls[0].abortSignal).toBeInstanceOf(AbortSignal);
    expect(m.doGenerateCalls[0].abortSignal?.aborted).toBe(false);
  });

  it('reads the cost from the claude-code provider metadata, and only when it is a finite number', async () => {
    const withCost = (costUsd: unknown) =>
      modelsOf(new MockLanguageModelV4({ doGenerate: { ...reply('{"a":"x"}'), providerMetadata: { 'claude-code': { costUsd } } } as never }));
    expect((await runTask(withCost(0.4809122), 'parse', 'p', schema, live())).costUsd).toBe(0.4809122);
    for (const bad of ['0.5', Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
      expect((await runTask(withCost(bad), 'parse', 'p', schema, live())).costUsd).toBeNull();
    }
  });

  it('lists the run\'s MCP tool calls', async () => {
    const m = new MockLanguageModelV4({ doGenerate: { ...reply('{"a":"x"}'), content: [
      { type: 'tool-call', toolCallId: 't1', toolName: 'mcp__reports__read', input: '{"path":"atlas/x.md"}', providerExecuted: true },
      { type: 'tool-result', toolCallId: 't1', toolName: 'mcp__reports__read', result: 'ok', providerExecuted: true },
      { type: 'text', text: '{"a":"x"}' },
    ] } as never });
    expect((await runTask(modelsOf(m), 'parse', 'p', schema, live())).toolCalls).toEqual([{ name: 'mcp__reports__read', path: 'atlas/x.md' }]);
  });

  it('does not retry a failing call', async () => {
    const m = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({ message: 'boom', url: 'u', requestBodyValues: {}, isRetryable: true });
      },
    });
    await expect(runTask(modelsOf(m), 'parse', 'p', schema, live())).rejects.toThrow('boom');
    expect(m.doGenerateCalls).toHaveLength(1);
  });

  it('rejects output that does not match the schema', async () => {
    const m = new MockLanguageModelV4({ doGenerate: reply('{"a":3}') });
    await expect(runTask(modelsOf(m), 'parse', 'p', schema, live())).rejects.toThrow();
  });

  const slow = () =>
    new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, rej) => {
          abortSignal?.addEventListener('abort', () => rej(abortSignal.reason));
        }),
    });

  it('times out a genuinely slow model, and classify says ai_timeout', async () => {
    const t0 = Date.now();
    const err = await runTask(modelsOf(slow()), 'parse', 'p', schema, live(), 30).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(err).toBeInstanceOf(AiTimeout);
    expect(classify(err)).toBe('ai_timeout');
  });

  it.each([['parse', 300_000], ['screen', 300_000], ['client', 600_000], ['research', 600_000], ['score', 300_000], ['round', 600_000], ['learn', 600_000], ['search', 600_000], ['match', 120_000], ['skillList', 300_000], ['skillMatch', 300_000], ['reportSkills', 300_000], ['careerRead', 300_000], ['careerCompare', 300_000], ['resumeWording', 180_000], ['jobResume', 180_000], ['resumeAsk', 90_000], ['formRead', 30_000], ['applyMap', 120_000], ['applyEssay', 240_000], ['chat', 180_000]] as const)(
    '%s has a %i ms bound, and its timeout message names that bound',
    (task, ms) => {
      expect(TIMEOUT_MS[task]).toBe(ms);
      const e = new AiTimeout(ms);
      expect(e.ms).toBe(ms);
      expect(errorMessage('ai_timeout', { minutes: ms / 60_000 })).toBe(`Timed out after ${ms / 60_000} minutes.`);
    },
  );

  it('runTask arms the task bound (research 600 s) and reports it on the AiTimeout', async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => real(20));
    try {
      const err = await runTask(modelsOf(slow()), 'research', 'p', schema, live()).catch((e) => e);
      expect(spy).toHaveBeenCalledWith(600_000);
      expect(err).toBeInstanceOf(AiTimeout);
      expect(err.ms).toBe(600_000);
    } finally {
      spy.mockRestore();
    }
  });

  it('a model that throws its own error is not tagged a timeout', async () => {
    const boom = new Error('boom');
    const m = new MockLanguageModelV4({ doGenerate: () => Promise.reject(boom) });
    const err = await runTask(modelsOf(m), 'parse', 'p', schema, live(), 60_000).catch((e) => e);
    expect(err).not.toBeInstanceOf(AiTimeout);
    expect(classify(err)).toBe('unknown');
  });

  it('aborts when the caller aborts, surfacing the caller reason', async () => {
    const c = new AbortController();
    const reason = new Error('stop');
    const p = runTask(modelsOf(slow()), 'parse', 'p', schema, c.signal, 60_000);
    setTimeout(() => c.abort(reason), 10);
    await expect(p).rejects.toBe(reason);
  });

  it('when the caller aborted first, a later timeout does not replace its reason', async () => {
    const c = new AbortController();
    const reason = new Error('superseded');
    const lateReject = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) => new Promise((_, rej) => setTimeout(() => rej(abortSignal?.reason), 60)),
    });
    const p = runTask(modelsOf(lateReject), 'parse', 'p', schema, c.signal, 20);
    setTimeout(() => c.abort(reason), 5);
    await expect(p).rejects.toBe(reason);
  });

  it('uses the model of the requested task only', async () => {
    const a = new MockLanguageModelV4({ modelId: 'a', doGenerate: reply('{"a":"1"}') });
    const b = new MockLanguageModelV4({ modelId: 'b', doGenerate: reply('{"a":"2"}') });
    const models = { parse: () => a, screen: () => a, client: () => a, research: () => b, pay: () => a, score: () => a, round: () => a, learn: () => a, search: () => a, match: () => a, posts: () => a, skillList: () => a, skillMatch: () => a, reportSkills: () => a, careerRead: () => a, careerCompare: () => a, resumeWording: () => a, jobResume: () => a, resumeAsk: () => a, resumeFacts: () => a, formRead: () => a, applyMap: () => a, applyEssay: () => a, chat: () => a };
    expect((await runTask(models, 'research', 'p', schema, live())).model).toBe('b');
    expect(a.doGenerateCalls).toHaveLength(0);
  });
});

describe('models', () => {
  it('TOOLS per task', () => {
    expect(TOOLS).toEqual({
      parse: [],
      screen: [],
      client: ['WebSearch', 'WebFetch'],
      research: ['WebSearch', 'WebFetch'],
      pay: ['WebSearch', 'WebFetch'],
      score: [],
      round: ['WebSearch'],
      learn: [],
      search: ['WebSearch'],
      match: [],
      posts: ['WebSearch', 'WebFetch'],
      skillList: [],
      skillMatch: [],
      reportSkills: [],
      careerRead: [],
      careerCompare: [],
      resumeWording: [],
      jobResume: [],
      resumeAsk: [],
      resumeFacts: [],
      formRead: [],
      applyMap: [],
      applyEssay: [],
      chat: ['WebSearch'],
    });
  });

  it('aiModels builds a model per task (haiku for search and match, Sonnet 5.6 for the rest) with the task tools and ai-cwd', () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-ai-'));
    try {
      const models = aiModels(home);
      for (const t of Object.keys(TOOLS) as Task[]) {
        const m = models[t]() as unknown as { modelId: string; settings: Record<string, unknown> };
        // Search only lists what web search returns: measured 2026-11-28, haiku found as many live posts as sonnet (11 of 27 vs 11-13 of 25) for $0.79 vs $0.89-1.10.
        expect(m.modelId).toBe(t === 'search' || t === 'match' ? 'haiku' : 'claude-sonnet-5-6');
        expect(m.settings).toMatchObject({
          tools: TOOLS[t],
          cwd: join(home, 'ai-cwd'),
          permissionMode: 'bypassPermissions',
          maxTurns: t === 'client' || t === 'research' ? 25 : t === 'pay' ? 29 : t === 'posts' ? 20 : 12,
          strictMcpConfig: true,
          persistSession: false,
        });
      }
      expect(statSync(join(home, 'ai-cwd')).isDirectory()).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('fakeModels emit output valid for each task schema', async () => {
    const f = fakeModels();
    const schemas = { parse: ParseCall, screen: ScreenOutput, client: ClientCall, research: ResearchCall, pay: PayCall, score: ScoreCall, round: RoundOutput, learn: Distilled, search: SearchCall, match: MatchVerdict, skillList: SkillListCall, skillMatch: SkillMatchCall, reportSkills: ReportSkillsCall, careerRead: CareerReadCall, careerCompare: CareerCompareCall, resumeWording: ResumeWordingCall, jobResume: JobResumeCall, resumeAsk: ResumeAskCall, formRead: FormReadOutput, applyMap: ApplyMapOutput, applyEssay: ApplyEssayOutput };
    for (const t of Object.keys(schemas) as (keyof typeof schemas)[]) {
      const res = await runTask(f, t, 'p', schemas[t], live());
      expect(schemas[t].safeParse(res.output).success).toBe(true);
    }
  });

  it('FIXED.research carries a fact per topic and every summary; FIXED.pay carries two figures', () => {
    const r = ResearchCall.parse(FIXED.research);
    expect(r.facts).toHaveLength(20);
    expect(Object.values(r.summaries ?? {})).toEqual(Array(8).fill(expect.stringMatching(/^Fake \w+\.$/)));
    expect(PayCall.parse(FIXED.pay).pay).toHaveLength(2);
  });

  it('FIXED.skillMatch has a TypeScript language gate, one item the fake list backs and one it does not', () => {
    const listed = SkillListCall.parse(FIXED.skillList).skills.map((s) => s.name);
    const m = SkillMatchCall.parse(FIXED.skillMatch);
    expect(listed).toContain('TypeScript');
    expect(m.mainLanguage).toMatchObject({ name: 'TypeScript', options: [{ match: 'yes', listSkill: 'TypeScript' }] });
    expect(m.items.map((i) => i.options.map((o) => [o.match, o.listSkill !== null && listed.includes(o.listSkill)]))).toEqual([[['yes', true]], [['no', false]]]);
  });

  it('pay is bounded at 360 s and research stays at 600 s', () => {
    expect([TIMEOUT_MS.pay, TIMEOUT_MS.research]).toEqual([360_000, 600_000]);
  });

  it('fake parse takes companyName from a "Company:" line in the post text, else Acme', async () => {
    const f = fakeModels();
    const long = 'X'.repeat(120);
    const withLine = await runTask(f, 'parse', `Extract.\n\n---\nTitle\nCompany: ${long}\nmore`, ParseOutput, live());
    expect(withLine.output.companyName).toBe(long);
    const without = await runTask(f, 'parse', 'Extract.\n\n---\nCompany name is Foo', ParseOutput, live());
    expect(without.output.companyName).toBe('Acme');
  });

  it('fake screen is no misfit unless the post has a "Misfit:" line, which parse carries into the description', async () => {
    const f = fakeModels();
    const plain = await runTask(f, 'parse', 'Extract.\n\n---\nA post', ParseOutput, live());
    expect(await runTask(f, 'screen', `Check.\nJob: ${JSON.stringify(plain.output)}`, ScreenOutput, live())).toMatchObject({ output: { obviousMisfit: false, reason: '' } });
    const misfit = await runTask(f, 'parse', 'Extract.\n\n---\nA post\nMisfit: Sales role, not engineering.\nmore', ParseOutput, live());
    expect(misfit.output.description).toContain('Misfit: Sales role, not engineering.');
    expect((await runTask(f, 'screen', `Check.\nJob: ${JSON.stringify(misfit.output)}`, ScreenOutput, live())).output)
      .toEqual({ obviousMisfit: true, reason: 'Sales role, not engineering.' });
  });

  it('fake screen reads the Misfit line through the escaped screen prompt in full', async () => {
    const f = fakeModels();
    const post = await runTask(f, 'parse', 'Extract.\n\n---\nA post\nMisfit: on-site <5 days>\nmore', ParseOutput, live());
    const preferences = { minSalary: '', workMode: 'any' as const, locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '' };
    const p = prompts.screen({ resumeText: null, linkedinText: null, preferences }, post.output);
    expect(p).not.toContain('<5');
    expect((await runTask(f, 'screen', p, ScreenOutput, live())).output).toEqual({ obviousMisfit: true, reason: 'on-site <5 days>' });
  });

  it('fake score adjusts pay from the first learned preference sent, and only when one is sent', async () => {
    const f = fakeModels();
    const withPrefs = 'Score it.\n<learned-preferences>\n[{"id":"p7","text":"a"},{"id":"p9","text":"b"}]\n</learned-preferences>';
    expect((await runTask(f, 'score', withPrefs, ScoreLearnedCall, live())).output.adjustments).toEqual([{ criterion: 'pay', delta: -1, preferenceId: 'p7', because: 'fake' }]);
    expect((await runTask(f, 'score', 'Score it.', ScoreLearnedCall, live())).output.adjustments).toEqual([]);
  });

  it('fake search returns two hits', async () => {
    const { output } = await runTask(fakeModels(), 'search', 'p', SearchCall, live());
    expect(output.hits.map((h) => h.url)).toEqual(['https://boards.greenhouse.io/acme/jobs/1', 'https://jobs.lever.co/beta/2']);
  });

  it('fake applyMap leaves every field unknown and fake applyEssay drafts fixed text', async () => {
    const f = fakeModels();
    expect((await runTask(f, 'applyMap', 'x', ApplyMapOutput, live())).output).toEqual({ fields: [] });
    expect((await runTask(f, 'applyEssay', 'x', ApplyEssayOutput, live())).output.text).toBe('Fake essay draft.');
  });

  it('fake learn learns no preference and, with no FAKE-RULE comment, no rule', async () => {
    const learn = (prompt: string) => runTask(fakeModels(), 'learn', prompt, Distilled, live());
    expect((await learn('p')).output).toEqual({ preferences: [], dealbreakers: [] });
    // A FAKE-RULE comment line outside the comments fence, or a fenced line that is not JSON, makes none.
    expect((await learn('{"job":9,"comment":"FAKE-RULE"}\n<comments>\n{"job":4,"comment":"no ruby"}\nnot json FAKE-RULE\n</comments>')).output).toEqual({ preferences: [], dealbreakers: [] });
  });

  it('fake parse reads Via and Employer lines (poster first); no line: direct post, no employer', async () => {
    const f = fakeModels();
    const via = await runTask(f, 'parse', 'Extract.\n\n---\nA post\nVia: Ladders\nEmployer: Initech\nmore', ParseCall, live());
    expect(via.output).toMatchObject({ postedBy: [{ name: 'Ladders', kind: 'aggregator' }], employer: 'Initech' });
    const plain = await runTask(f, 'parse', 'Extract.\n\n---\nA post', ParseCall, live());
    expect(plain.output).toMatchObject({ postedBy: [], employer: null });
  });

  it('fake client answers the "Client:" name from the parsed post (with the Via poster), else null', async () => {
    const f = fakeModels();
    const post = await runTask(f, 'parse', 'Extract.\n\n---\nA post\nVia: Ladders\nClient: Initech\nmore', ParseCall, live());
    expect(post.output.description).toContain('Client: Initech');
    const hit = await runTask(f, 'client', `Find.\nPost: ${JSON.stringify(post.output)}`, ClientCall, live());
    expect(hit.output).toEqual({ client: 'Initech', poster: 'Ladders', direct: false, confidence: 'high', how: 'fake', evidence: [] });
    const none = await runTask(f, 'parse', 'Extract.\n\n---\nA post\nVia: Ladders', ParseCall, live());
    expect((await runTask(f, 'client', `Find.\nPost: ${JSON.stringify(none.output)}`, ClientCall, live())).output)
      .toEqual({ client: null, poster: null, direct: false, confidence: 'low', how: 'fake: no client line', evidence: [] });
  });

  it('fake client on a legacy parse (no chain) answers the poster from a "Poster:" line in its description', async () => {
    const legacy = { companyName: 'Ladders', positionTitle: 'Eng', description: 'Build things.\nClient: Initech\nPoster: Ladders' };
    const hit = await runTask(fakeModels(), 'client', `Find.\nPost: ${JSON.stringify(legacy)}`, ClientCall, live());
    expect(hit.output).toMatchObject({ client: 'Initech', poster: 'Ladders', direct: false });
  });

  it('fake client reads names with < through the escaped client prompt in full (chain and legacy Poster line)', async () => {
    const f = fakeModels();
    const post = await runTask(f, 'parse', 'Extract.\n\n---\nA post\nVia: Board <x>\nClient: Acme <EU>\nmore', ParseCall, live());
    const p = prompts.client(post.output);
    expect(p).not.toContain('<');
    expect((await runTask(f, 'client', p, ClientCall, live())).output).toMatchObject({ client: 'Acme <EU>', poster: 'Board <x>' });
    const legacy = { ...post.output, postedBy: [], description: 'Build things.\nClient: Initech\nPoster: Ladders <UK>' };
    expect((await runTask(f, 'client', prompts.client(legacy), ClientCall, live())).output).toMatchObject({ client: 'Initech', poster: 'Ladders <UK>' });
  });

  it('fake screen does not throw on an invalid escape after Misfit:', async () => {
    expect((await runTask(fakeModels(), 'screen', 'Job: {"description":"Misfit: bad \\q here"}', ScreenOutput, live())).output).toEqual({ obviousMisfit: true, reason: 'bad \\q here' });
  });

  it('fake research gives one dated fact per topic, and the client task has its own timeout and tools', async () => {
    const r = await runTask(fakeModels(), 'research', 'p', ResearchCall, live());
    expect(r.output.facts.map((x) => x.key)).toEqual([...TOPICS]);
    expect(r.output.facts.every((x) => x.asOf)).toBe(true);
    expect(TIMEOUT_MS.client).toBe(600_000);
  });
});

describe('normalizeScore bonus_equity', () => {
  const base: ScoreOutput = { score: 7, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [] };
  const five = { skills: 8, level: 7, location: 9, pay: 5, culture: 6 };
  const run = (be: unknown, from?: unknown) => normalizeScore({ ...base, breakdown: { ...five, bonus_equity: be } as never, bonusEquityFrom: from as never }, []);
  it('clamps a number to 0-10; missing, null and non-finite are null', () => {
    expect(run(12, 'p').breakdown?.bonus_equity).toBe(10);
    expect(run(-1, 'p').breakdown?.bonus_equity).toBe(0);
    expect(run(undefined).breakdown?.bonus_equity).toBeNull();
    expect(run(Number.NaN).breakdown?.bonus_equity).toBeNull();
    expect(run(null).breakdown?.bonus_equity).toBeNull();
    expect(normalizeScore({ ...base, breakdown: five }, []).breakdown).toEqual({ ...five, bonus_equity: null });
    expect(normalizeScore(base, []).breakdown).toBeUndefined();
  });
  it('bonusEquityFrom is trimmed, clipped to 80, and null when the score is null or the text empty', () => {
    expect(run(5, '  post: RSUs  ').bonusEquityFrom).toBe('post: RSUs');
    expect(run(5, 'x'.repeat(100)).bonusEquityFrom).toHaveLength(80);
    expect(run(null, 'post: RSUs').bonusEquityFrom).toBeNull();
    expect(run(5, '').bonusEquityFrom).toBeNull();
    expect(run(5, '   ').bonusEquityFrom).toBeNull();
    expect(run(5, undefined).bonusEquityFrom).toBeNull();
  });
  it('I8: the fake model score normalizes to a number and a non-empty source', () => {
    const out = normalizeScore(FIXED.score as ScoreOutput, []);
    expect(typeof out.breakdown?.bonus_equity).toBe('number');
    expect(out.bonusEquityFrom).toBeTruthy();
  });
});

describe('normalizeScore learned rules', () => {
  const rule = { id: 7, text: 'Post requires C#/.NET as the primary language' };
  const bd = { skills: 8, level: 8, location: 8, pay: 8, culture: 8, bonus_equity: null };
  const base = { score: 8, rationale: '', strengths: [], gaps: [], dealbreakersHit: [] as string[], breakdown: bd };
  const run = (o: object, chips: string[] = []) => normalizeScore({ ...base, ...o } as never, chips, [rule]);
  it('normalizeScore: learnedHit d7 caps at 2 and appends the rule text', () => {
    const s = run({ learnedHit: ['d7'] }, ['no full onsite']);
    expect(s).toMatchObject({ score: 2, dealbreakersHit: [rule.text], learnedHits: [{ id: 7, text: rule.text }] });
    expect(s).not.toHaveProperty('learnedHit');
  });
  it('a chip hit and a rule hit both land, the rule text once', () => {
    expect(run({ learnedHit: ['d7', ' d7 '], dealbreakersHit: ['No full onsite'] }, ['no full onsite']).dealbreakersHit).toEqual(['No full onsite', rule.text]);
  });
  it('a chip spelled like the rule text is not listed twice', () => {
    expect(run({ learnedHit: ['d7'], dealbreakersHit: [rule.text] }, [rule.text]).dealbreakersHit).toEqual([rule.text]);
  });
  it('the dedupe against a chip ignores case and spaces', () => {
    expect(run({ learnedHit: ['d7'], dealbreakersHit: [` ${rule.text.toUpperCase()} `] }, [rule.text]).dealbreakersHit).toEqual([rule.text.toUpperCase()]);
  });
  it('the dedupe and the chip match also ignore inner spacing', () => {
    const spaced = rule.text.replace(' requires ', '   requires ');
    expect(run({ learnedHit: ['d7'], dealbreakersHit: [spaced] }, [rule.text]).dealbreakersHit).toEqual([spaced]);
    expect(run({ dealbreakersHit: ['no  full onsite'] }, ['No full   onsite']).dealbreakersHit).toEqual(['no  full onsite']);
    const spacedRule = { id: 7, text: 'Post  requires   C#' }; // a rule text with inner spacing, the chip with none
    expect(normalizeScore({ ...base, learnedHit: ['d7'], dealbreakersHit: ['post requires c#'] } as never, ['Post requires C#'], [spacedRule]).dealbreakersHit).toEqual(['post requires c#']);
  });
  it('unsent d99, p7, D7 and a number do not cap; rule text copied into dealbreakersHit is dropped', () => {
    const s = run({ learnedHit: ['d99', 'p7', 'D7', 7, 'd0', 'd07'] });
    expect(s).toMatchObject({ score: 8, dealbreakersHit: [] });
    expect(s).not.toHaveProperty('learnedHits');
    expect(run({ learnedHit: [], dealbreakersHit: [rule.text] })).toMatchObject({ score: 8, dealbreakersHit: [] });
    expect(run({ learnedHit: null })).toMatchObject({ score: 8 });
  });
  it('a padded id still names its rule, and two sent ids both land', () => {
    expect(run({ learnedHit: [' d7 '] })).toMatchObject({ score: 2, learnedHits: [{ id: 7, text: rule.text }] });
    const ruby = { id: 8, text: 'Post requires Ruby' };
    const s = normalizeScore({ ...base, learnedHit: ['d7', 'd8'] } as never, [], [rule, ruby]);
    expect(s.learnedHits).toEqual([rule, ruby]);
    expect(s.dealbreakersHit).toEqual([rule.text, ruby.text]);
  });
  it('dealbreakerWhy keeps only sent ids, cut to 60 characters', () => {
    const s = run({ learnedHit: ['d7', 'd99'], dealbreakerWhy: { d7: 'x'.repeat(100), d99: 'no', p7: 'no' } });
    expect(Object.keys(s.dealbreakerWhy ?? {})).toEqual(['d7']);
    expect(Array.from(s.dealbreakerWhy?.d7 ?? '').length).toBeLessThanOrEqual(60);
    expect(run({ learnedHit: ['d99'], dealbreakerWhy: { d7: 'why' } })).not.toHaveProperty('dealbreakerWhy');
    expect(run({ learnedHit: [], dealbreakerWhy: { d7: 'why' } })).not.toHaveProperty('dealbreakerWhy');
  });
});

it('posts is bounded at 180 s', () => expect(TIMEOUT_MS.posts).toBe(180_000));
