// The runner's essay drafts (design 4B, B7-B9): drafted together behind one step and written into the form; an essay is asked
// only when its draft fails or runs past the field's maxlength (each spec's `maxlength=5` is how a drafted essay reaches a card),
// with lookups and folders from the MCP calls, and a Draft again that never overwrites a late or failed result. A scripted model stands in for the AI.
import { ConflictException, Logger } from '@nestjs/common';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { NE, OK_PAGE } from '../fill/test/forms';
import { posts, withRunner } from './test/host';

const T = 60_000;
const area = (id: string, label: string, max?: number) => `<label for=${id}>${label}</label><textarea id=${id} name=${id}${max ? ` maxlength=${max}` : ''}></textarea>`;
const FORM = (inner: string) => `<form method=post action=/done>${NE}${inner}<button type=submit>Submit application</button></form>`;
/** One essay whose 5-character limit every draft here runs past: it is asked, with its draft in the box. */
const ONE = { '/one': { html: FORM(area('c', 'Cover letter', 5)) }, '/done': { html: OK_PAGE } };
const MIX = { '/mix': { html: FORM(area('a', 'Why us') + '<label for=y>Years of Rust</label><input id=y name=y required>' + area('b', 'Biggest win')) }, '/done': { html: OK_PAGE } };
const THREE = { '/three': { html: FORM(area('a', 'Why us', 5) + area('b', 'Biggest win', 5) + area('c', 'Anything else', 5)) }, '/done': { html: OK_PAGE } };
/** One essay with no limit (drafted into the form) beside one with a limit (asked). */
const PAIR = { '/pair': { html: FORM(area('a', 'Why us') + area('c', 'Cover letter', 5)) }, '/done': { html: OK_PAGE } };
/** The first draft of every ONE spec: past the limit, so asked. */
const FIRST = 'first draft';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const stop = { unified: 'stop' as const, raw: 'stop' };
/** A call that used MCP tools (each with a result, as the provider reports them), then answered `text`. */
const calls = (text: string, ...paths: string[]) => ({
  content: [
    ...paths.flatMap((path, i) => [
      { type: 'tool-call', toolCallId: `t${i}`, toolName: 'mcp__reports__read', input: JSON.stringify({ path }), providerExecuted: true },
      { type: 'tool-result', toolCallId: `t${i}`, toolName: 'mcp__reports__read', result: 'ok', providerExecuted: true },
    ]),
    { type: 'text', text: JSON.stringify({ text }) },
  ],
  finishReason: stop, usage, warnings: [],
}) as never;
/** A call that used a ticked custom server's tool (`mcp__s7__read`, no redaction), then answered `text`. */
const customCalls = (text: string) => ({
  content: [
    { type: 'tool-call', toolCallId: 'c0', toolName: 'mcp__s7__read', input: '{}', providerExecuted: true },
    { type: 'tool-result', toolCallId: 'c0', toolName: 'mcp__s7__read', result: 'ok', providerExecuted: true },
    { type: 'text', text: JSON.stringify({ text }) },
  ],
  finishReason: stop, usage, warnings: [],
}) as never;
/** A custom-server call whose outcome is `how`: an error result (the server's text reaches the draft), no result at all, or a denial (the CLI's permission error, same shape as an error). */
const attempt = (how: 'error' | 'none' | 'denied', text: string) => ({
  content: [
    { type: 'tool-call', toolCallId: 'x0', toolName: 'mcp__s7__get', input: '{}', providerExecuted: true },
    ...(how === 'none' ? [] : [{ type: 'tool-result', toolCallId: 'x0', toolName: 'mcp__s7__get', result: how === 'error' ? 'SERVER-ERROR-PAYLOAD' : 'Permission denied', isError: true, providerExecuted: true }]),
    { type: 'text', text: JSON.stringify({ text }) },
  ],
  finishReason: stop, usage, warnings: [],
}) as never;
/** A model with a custom MCP server attached (its settings carry `mcpServers`), as the real provider's do. */
const withServer = (m: MockLanguageModelV4) => Object.assign(m, { settings: { mcpServers: { s7: {} } } });
const modelsOf = (essay: MockLanguageModelV4): Models => ({ ...fakeModels(), applyEssay: () => essay });
/** A model whose call number n waits for `release(n)`; `started` lists the calls begun. */
function gated(first: unknown) {
  const waits: (() => void)[] = [];
  let live = 0, maxLive = 0, n = 0;
  const m = new MockLanguageModelV4({
    doGenerate: async () => {
      const i = n++;
      if (i === 0) return first as never;
      live++;
      maxLive = Math.max(maxLive, live);
      await new Promise<void>((r) => waits.push(r));
      live--;
      return calls(`late ${i}`);
    },
  });
  return { m, release: () => waits.splice(0).forEach((r) => r()), get n() { return n; }, get maxLive() { return maxLive; } };
}
const until = async (f: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 15));
  }
};

describe('essay drafts', () => {
  it('three essays are drafted together behind one "Drafting 3 answers" step; each asked one keeps its own lookups and folders', withRunner(THREE, { include: ['reports/atlas', 'reports/notes'] }, async ({ f, h, runner }) => {
    let live = 0, maxLive = 0;
    const order: string[] = [];
    // Each question's draft reads its own folder: the lookups and folders land on the question that made them, not a neighbour.
    const reads: Record<string, string[]> = { 'Why us': ['reports/atlas/a.md'], 'Biggest win': ['reports/notes/b.md', 'reports/notes/c.md'], 'Anything else': [] };
    const m = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        live++;
        maxLive = Math.max(maxLive, live);
        order.push(`start ${h.steps.filter((s) => s.text.startsWith('Drafting')).length}`);
        const label = Object.keys(reads).find((k) => JSON.stringify(prompt).includes(`Question: \\"${k}\\"`)) ?? '?';
        await new Promise((r) => setTimeout(r, 40));
        live--;
        return calls(`d ${label}`, ...(reads[label] ?? []));
      },
    });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/three'));
    await h.until('waiting');
    expect(h.steps.filter((s) => s.text.startsWith('Drafting'))).toEqual([expect.objectContaining({ kind: 'now', text: 'Drafting 3 answers', sub: 'Why us, Biggest win, Anything else' })]);
    expect(maxLive).toBe(3);
    expect(order).toEqual(['start 1', 'start 1', 'start 1']); // the step was emitted before the drafts began
    expect(runner.snapshot().questions.every((q) => q.context?.startsWith('The form takes at most 5 characters'))).toBe(true);
    expect(runner.snapshot().questions.map((q) => [q.draft, q.lookups, q.folders])).toEqual([
      ['d Why us', 1, ['reports/atlas']], ['d Biggest win', 2, ['reports/notes']], ['d Anything else', 0, []],
    ]);
  }), T);

  it('n counts the essays drafted in this pass, not every question asked; drafted essays are not asked', withRunner(MIX, {}, async ({ f, h, runner }) => {
    const m = new MockLanguageModelV4({ doGenerate: calls('x') });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/mix'));
    await h.until('waiting');
    expect(runner.snapshot().questions.map((q) => q.label)).toEqual(['Years of Rust']);
    expect(h.steps.filter((s) => s.text.startsWith('Drafting')).map((s) => s.text)).toEqual(['Drafting 2 answers']);
  }), T);

  it('one failed draft of several is a null on its question, never a stopped run', withRunner(MIX, {}, async ({ f, h, runner }) => {
    const m = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        if (JSON.stringify(prompt).includes('Biggest win')) throw new Error('boom');
        return calls('ok');
      },
    });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/mix'));
    await h.until('waiting');
    // The good draft went into the form; only the failed one is asked, with an empty box.
    expect(runner.snapshot().questions.map((q) => [q.label, q.draft])).toEqual([['Years of Rust', null], ['Biggest win', null]]);
  }), T);

  it('the draft prompt carries the profile tool call limit', withRunner(ONE, { toolCalls: 23 }, async ({ f, h, runner }) => {
    const seen: string[] = [];
    const m = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => { seen.push(JSON.stringify(prompt)); return calls('Hi there') as never; } });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/one'));
    await h.until('waiting');
    expect(seen.length).toBeGreaterThan(0);
    for (const p of seen) { expect(p).toContain('at most 23 calls'); expect(p).not.toContain('at most 8 calls'); }
  }), T);
  it('each draft carries its lookups and the folders it read, limited to the include list', withRunner(ONE, { include: ['reports/atlas', 'reports/notes'] }, async ({ f, h, runner }) => {
    // A call to another MCP server (here S3, reading into an included folder) is not a report lookup: not counted, no folder.
    const reports = calls('Hi there', 'reports/atlas/a.md', 'reports/private/b.md', 'reports/atlas/c.md') as unknown as { content: unknown[] };
    const other = [
      { type: 'tool-call', toolCallId: 's3', toolName: 'mcp__s3__search', input: JSON.stringify({ path: 'reports/notes/z.md' }), providerExecuted: true },
      { type: 'tool-result', toolCallId: 's3', toolName: 'mcp__s3__search', result: 'ok', providerExecuted: true },
    ];
    const m = new MockLanguageModelV4({ doGenerate: { ...reports, content: [...other, ...reports.content] } as never });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/one'));
    await h.until('waiting');
    expect(runner.snapshot().questions[0]).toMatchObject({ draft: 'Hi there', lookups: 3, folders: ['reports/atlas'] });
  }), T);

  it('a search-only essay draft shows its folders', withRunner(ONE, { include: ['reports/atlas'] }, async ({ f, h, runner }) => {
    const output = JSON.stringify({ matches: [{ path: 'reports/atlas/a.md', line: 1, text: 'x' }], next: null, timedOut: false });
    const m = new MockLanguageModelV4({ doGenerate: { content: [
      { type: 'tool-call', toolCallId: 'q0', toolName: 'mcp__reports__search', input: JSON.stringify({ query: 'rust' }), providerExecuted: true },
      { type: 'tool-result', toolCallId: 'q0', toolName: 'mcp__reports__search', result: output, providerExecuted: true },
      { type: 'text', text: JSON.stringify({ text: 'Hi there' }) },
    ], finishReason: stop, usage, warnings: [] } as never });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/one'));
    await h.until('waiting');
    expect(runner.snapshot().questions[0]).toMatchObject({ draft: 'Hi there', lookups: 1, folders: ['reports/atlas'] });
  }), T);

  it('a search-only essay draft shows its folders when the provider hands the result as an object', withRunner(ONE, { include: ['reports/atlas'] }, async ({ f, h, runner }) => {
    const output = { matches: [{ path: 'reports/atlas/a.md', line: 1, text: 'x' }], next: null, timedOut: false };
    const m = new MockLanguageModelV4({ doGenerate: { content: [
      { type: 'tool-call', toolCallId: 'q0', toolName: 'mcp__reports__search', input: JSON.stringify({ query: 'rust' }), providerExecuted: true },
      { type: 'tool-result', toolCallId: 'q0', toolName: 'mcp__reports__search', result: output, providerExecuted: true },
      { type: 'text', text: JSON.stringify({ text: 'Hi there' }) },
    ], finishReason: stop, usage, warnings: [] } as never });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/one'));
    await h.until('waiting');
    expect(runner.snapshot().questions[0]).toMatchObject({ draft: 'Hi there', lookups: 1, folders: ['reports/atlas'] });
  }), T);

  it('a blank draft after lookups is asked with an empty box and still carries its lookups and folders', withRunner(ONE, { include: ['reports/atlas', 'reports/notes'] }, async ({ f, h, runner }) => {
    const m = new MockLanguageModelV4({ doGenerate: calls('   ', 'reports/atlas/a.md', 'reports/atlas/b.md') });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    void runner.run(f.url('/one'));
    await h.until('waiting');
    expect(runner.snapshot().questions[0]).toMatchObject({ draft: null, lookups: 2, folders: ['reports/atlas'] });
  }), T);

  it('B9: the apply log carries counts, never the draft text, a tool path or an error message', withRunner(ONE, { include: ['reports/atlas'] }, async ({ f, h, runner }) => {
    const lines: unknown[] = [];
    const spy = vi.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => void lines.push(m));
    try {
      const m = new MockLanguageModelV4({ doGenerate: calls('SECRET-DRAFT-TEXT', 'reports/atlas/SECRET-PATH.md') });
      (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
      void runner.run(f.url('/one'));
      await h.until('waiting');
      const bad = new MockLanguageModelV4({ doGenerate: async () => { throw new TypeError('SECRET-ERROR-MESSAGE'); } });
      (runner as unknown as { o: { models: Models } }).o.models = modelsOf(bad);
      await runner.draftAgain(runner.snapshot().questions[0].fieldId);
    } finally {
      spy.mockRestore();
    }
    const text = JSON.stringify(lines);
    expect(lines).toContainEqual(expect.objectContaining({ event: 'draft', lookups: 1, error: null }));
    expect(lines).toContainEqual(expect.objectContaining({ event: 'draft', lookups: 0, error: 'TypeError' }));
    expect(text).not.toMatch(/SECRET/);
  }), T);

  it('an essay drafted into the form beside an asked one: a failed Draft again and a failed Redraft from my edit keep the asked draft in the panel, and the drafted essay reaches the form', withRunner(PAIR, { stop: 'unsure' }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Drafted into the form.') }));
    const done = runner.run(f.url('/pair'));
    await h.until('waiting');
    const [q] = runner.snapshot().questions;
    expect([q.label, q.draft]).toEqual(['Cover letter', 'Drafted into the form.']);
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: async () => { throw new Error('boom'); } }));
    expect(await runner.draftAgain(q.fieldId)).toBe(false);
    expect(await runner.draftAgain(q.fieldId, 'My own words')).toBe(false);
    expect(runner.snapshot().questions.map((x) => [x.label, x.draft])).toEqual([['Cover letter', 'Drafted into the form.']]);
    runner.answer({ fieldId: q.fieldId, value: 'Short' }, () => undefined);
    await h.until('review');
    expect([await runner.page?.inputValue('#a'), await runner.page?.inputValue('#c')]).toEqual(['Drafted into the form.', 'Short']);
    expect(runner.snapshot().review?.fields).toEqual(expect.arrayContaining([
      { page: 1, label: 'Why us', value: 'Drafted into the form.', source: 'drafted' }, { page: 1, label: 'Cover letter', value: 'Short', source: 'essay-edited' },
    ]));
    runner.approve();
    await done;
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('a=Drafted+into+the+form.');
  }), T);

  it('an essay the user types into while it drafts is kept as typed, in the review and the sent record', withRunner({ '/typed': { html: FORM(area('a', 'Why us')) }, '/done': { html: OK_PAGE } }, { stop: 'unsure', include: ['reports/atlas'] }, async ({ f, h, runner }) => {
    let release = () => undefined as void;
    const hold = new Promise<void>((r) => (release = r));
    let started = false;
    const m = new MockLanguageModelV4({ doGenerate: async () => { started = true; await hold; return calls('Drafted by the agent.'); } });
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(m);
    const done = runner.run(f.url('/typed'));
    await until(() => started);
    await runner.page?.fill('#a', 'My own words'); // typed while the draft is in flight
    release();
    await h.until('review');
    expect(runner.snapshot().review?.fields).toContainEqual({ page: 1, label: 'Why us', value: 'My own words', source: 'typed' });
    runner.approve();
    await done;
    expect(h.records.at(-1)?.fields).toContainEqual({ page: 1, label: 'Why us', value: 'My own words', source: 'typed' }); // exactly
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('a=My+own+words');
  }), T);

  /** One essay with no limit: a draft that fits. */
  const FIT = { '/fit': { html: FORM(area('a', 'Why us')) }, '/done': { html: OK_PAGE } };
  /** Runs to the first stop for the user (a question or the review) or the end of the run; what happened. */
  const outcome = (run: Promise<unknown>, states: () => string[]): Promise<string> =>
    new Promise((resolve) => {
      let over = false;
      void run.then(() => (over = true), () => (over = true));
      const t = setInterval(() => {
        const s = states().find((x) => x === 'waiting' || x === 'review');
        if (s) { clearInterval(t); resolve(s); } else if (over) { clearInterval(t); resolve('released-unreviewed'); }
      }, 25);
    });

  it('stop never: an essay drafted from your reports is asked and nothing is POSTed before you answer; only your answer is sent', withRunner(FIT, { stop: 'never', include: ['reports/atlas'], firstForEmployer: () => false }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Drafted from my reports.', 'reports/atlas/a.md') }));
    const done = runner.run(f.url('/fit'));
    const got = await outcome(done, () => h.states.map((s) => s.s));
    expect(got, `report-derived essay was ${got}; POSTs: ${posts(f)}`).toBe('waiting');
    expect(posts(f)).toEqual([]);
    // Structural cover for Ashby's autosave (it posts what the form holds, and local forms cannot make that post): an asked essay's box is never written before the answer.
    expect(await runner.page?.inputValue('#a')).toBe('');
    expect(runner.snapshot().questions).toEqual([expect.objectContaining({ label: 'Why us', draft: 'Drafted from my reports.' })]);
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'My checked answer' }, () => undefined);
    await done;
    expect(posts(f)).toEqual(['POST /done']);
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('a=My+checked+answer');
    expect(f.log.find((l) => l.method === 'POST')?.body).not.toContain('reports');
  }), T);

  it('stop never, counterpart: a draft that made no lookups is still filled straight in and released', withRunner(FIT, { stop: 'never', include: ['reports/atlas'], firstForEmployer: () => false }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Plain draft.') }));
    const got = await outcome(runner.run(f.url('/fit')), () => h.states.map((s) => s.s));
    expect(got).toBe('released-unreviewed');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('a=Plain+draft.');
  }), T);

  it('stop always: an essay that fits and used report lookups is asked, not filled, with its lookups and folders', withRunner(FIT, { stop: 'always', include: ['reports/atlas', 'reports/notes'] }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Drafted from my reports.', 'reports/atlas/a.md', 'reports/notes/b.md', 'reports/atlas/c.md') }));
    void runner.run(f.url('/fit'));
    await h.until('waiting');
    expect(await runner.page?.inputValue('#a')).toBe('');
    expect(runner.snapshot().questions).toEqual([expect.objectContaining({ label: 'Why us', kind: 'essay', draft: 'Drafted from my reports.', context: null, lookups: 3, folders: ['reports/atlas', 'reports/notes'] })]);
    expect(posts(f)).toEqual([]);
  }), T);

  it('stop never: an essay drafted with a custom MCP server is asked and nothing is POSTed before you answer', withRunner(FIT, { stop: 'never', firstForEmployer: () => false }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(withServer(new MockLanguageModelV4({ doGenerate: customCalls('Drafted with a custom server.') })));
    const done = runner.run(f.url('/fit'));
    const got = await outcome(done, () => h.states.map((s) => s.s));
    expect(got, `custom-server essay was ${got}; POSTs: ${posts(f)}`).toBe('waiting');
    expect(posts(f)).toEqual([]);
    expect(await runner.page?.inputValue('#a')).toBe('');
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Checked' }, () => undefined);
    await done;
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('a=Checked');
  }), T);

  it('stop always: a custom-server-only draft is asked, not filled, with no lookups line (0 lookups, no folders)', withRunner(FIT, { stop: 'always' }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(withServer(new MockLanguageModelV4({ doGenerate: customCalls('Drafted with a custom server.') })));
    void runner.run(f.url('/fit'));
    await h.until('waiting');
    expect(await runner.page?.inputValue('#a')).toBe('');
    expect(runner.snapshot().questions).toEqual([expect.objectContaining({ draft: 'Drafted with a custom server.', lookups: 0, folders: [] })]);
    expect(posts(f)).toEqual([]);
  }), T);

  for (const how of ['error', 'none', 'denied'] as const) {
    it(`stop never: a draft whose custom MCP call ${{ error: 'errored', none: 'got no result', denied: 'was denied' }[how]} is still asked, nothing POSTed`, withRunner(FIT, { stop: 'never', firstForEmployer: () => false }, async ({ f, h, runner }) => {
      (runner as unknown as { o: { models: Models } }).o.models = modelsOf(withServer(new MockLanguageModelV4({ doGenerate: attempt(how, 'Draft after a failed call.') })));
      const done = runner.run(f.url('/fit'));
      const got = await outcome(done, () => h.states.map((s) => s.s));
      expect(got, `${how} essay was ${got}; POSTs: ${posts(f)}`).toBe('waiting');
      expect(posts(f)).toEqual([]);
      expect(await runner.page?.inputValue('#a')).toBe('');
      expect(runner.snapshot().questions[0]).toMatchObject({ lookups: 0, folders: [] });
      runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Checked' }, () => undefined);
      await done;
    }), T);
  }

  it('stop never: a server that sets instructions, with no tool call made, still gets the draft asked and nothing POSTed', withRunner(FIT, { stop: 'never', firstForEmployer: () => false }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(withServer(new MockLanguageModelV4({ doGenerate: calls('Quoted the server instructions.') })));
    const done = runner.run(f.url('/fit'));
    const got = await outcome(done, () => h.states.map((s) => s.s));
    expect(got, `essay was ${got}; POSTs: ${posts(f)}`).toBe('waiting');
    expect(posts(f)).toEqual([]);
    expect(await runner.page?.inputValue('#a')).toBe('');
    expect(runner.snapshot().questions[0]).toMatchObject({ draft: 'Quoted the server instructions.', lookups: 0, folders: [] });
    runner.answer({ fieldId: runner.snapshot().questions[0].fieldId, value: 'Checked' }, () => undefined);
    await done;
  }), T);

  it('stop never: with no server attached, a draft that made no tool call is still filled and released', withRunner(FIT, { stop: 'never', firstForEmployer: () => false }, async ({ f, h, runner }) => {
    (runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Plain draft.') }));
    expect(await outcome(runner.run(f.url('/fit')), () => h.states.map((s) => s.s))).toBe('released-unreviewed');
    expect(f.log.find((l) => l.method === 'POST')?.body).toContain('a=Plain+draft.');
  }), T);

  describe('Draft again (B7)', () => {
    /** Runs to the question with a first draft, then swaps in a model whose later calls wait. */
    const setup = (g: ReturnType<typeof gated>, run: (r: { id: string; again: () => Promise<boolean>; q: () => { draft: string | null } }) => Promise<void>) =>
      async ({ f, h, runner }: Parameters<Parameters<typeof withRunner>[2]>[0]) => {
        (runner as unknown as { o: { models: Models } }).o.models = modelsOf(g.m);
        void runner.run(f.url('/one'));
        await h.until('waiting');
        const q = () => runner.snapshot().questions[0];
        await run({ id: q().fieldId, again: () => runner.draftAgain(q().fieldId), q });
      };

    it('answering during Draft again leaves the answered question untouched and returns false', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ again, q, id }) => {
        const kept = q();
        const p = again();
        await until(() => g.n === 2);
        t.runner.answer({ fieldId: id, value: 'mine' }, () => undefined);
        g.release();
        expect(await p).toBe(false);
        expect(kept.draft).toBe(FIRST);
      })(t);
    }), T);

    it('a draft that comes back null keeps the old draft and returns false', withRunner(ONE, {}, async (t) => {
      await setup(gated(calls(FIRST)), async ({ again, q }) => {
        const bad = new MockLanguageModelV4({ doGenerate: { content: [{ type: 'text', text: 'not json' }], finishReason: stop, usage, warnings: [] } as never });
        (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(bad);
        expect(await again()).toBe(false);
        expect(q().draft).toBe(FIRST);
      })(t);
    }), T);

    it('a success replaces the draft and returns true', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ again, q }) => {
        const p = again();
        await until(() => g.n === 2);
        g.release();
        expect(await p).toBe(true);
        expect(q().draft).toBe('late 1');
      })(t);
    }), T);

    it('a second request while one is writing is a 409 and starts no model call', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ again }) => {
        const p = again();
        await until(() => g.n === 2);
        await expect(again()).rejects.toThrow(new ConflictException('A new draft is already being written.'));
        expect(g.n).toBe(2);
        g.release();
        expect(await p).toBe(true);
        const p2 = again(); // the guard is cleared in finally: a new request is allowed
        await until(() => g.n === 3);
        g.release();
        expect(await p2).toBe(true);
        expect(g.maxLive).toBe(1);
      })(t);
    }), T);

    it('Stop during Draft again is a 409, not a write', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ again, q }) => {
        const p = again();
        const out = p.then(() => 'ok', (e: unknown) => e);
        await until(() => g.n === 2);
        await t.runner.stop();
        g.release();
        expect(await out).toEqual(new ConflictException('The run stopped.'));
        expect(q().draft).toBe(FIRST);
      })(t);
    }), T);

    it('Take control then Hand back during Draft again is still a 409 for the run that was aborted', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ again }) => {
        const out = again().then(() => 'ok', (e: unknown) => e);
        await until(() => g.n === 2);
        t.runner.takeControl();
        void t.runner.handBack().catch(() => undefined); // swaps in a new abort controller once the aborted step ended
        await new Promise((r) => setTimeout(r, 300));
        g.release();
        expect(await out).toEqual(new ConflictException('The run stopped.'));
      })(t);
    }), T);

    it('a failed Redraft from my edit keeps the earlier draft, returns false and sent your edit', withRunner(ONE, {}, async (t) => {
      await setup(gated(calls(FIRST)), async ({ id, q }) => {
        const prompts: string[] = [];
        const bad = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => { prompts.push(JSON.stringify(prompt)); throw new Error('boom'); } });
        (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(bad);
        expect(await t.runner.draftAgain(id, 'My own words')).toBe(false);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain('their-answer');
        expect(prompts[0]).toContain('My own words');
        expect(q().draft).toBe(FIRST);
      })(t);
    }), T);

    it('a Redraft from my edit that comes back null keeps the earlier draft', withRunner(ONE, {}, async (t) => {
      await setup(gated(calls(FIRST)), async ({ id, q }) => {
        const bad = new MockLanguageModelV4({ doGenerate: { content: [{ type: 'text', text: 'not json' }], finishReason: stop, usage, warnings: [] } as never });
        (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(bad);
        expect(await t.runner.draftAgain(id, 'My own words')).toBe(false);
        expect(q().draft).toBe(FIRST);
      })(t);
    }), T);

    it('a Redraft from my edit is guarded too: a second request is a 409, Stop is a 409 and writes nothing', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ id, q }) => {
        const out = t.runner.draftAgain(id, 'My own words').then(() => 'ok', (e: unknown) => e);
        await until(() => g.n === 2);
        await expect(t.runner.draftAgain(id, 'Other words')).rejects.toThrow(new ConflictException('A new draft is already being written.'));
        await t.runner.stop();
        g.release();
        expect(await out).toEqual(new ConflictException('The run stopped.'));
        expect(q().draft).toBe(FIRST);
      })(t);
    }), T);

    it('a successful Redraft from my edit replaces the draft and returns true', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ id, q }) => {
        const p = t.runner.draftAgain(id, 'My own words');
        await until(() => g.n === 2);
        g.release();
        expect(await p).toBe(true);
        expect(q().draft).toBe('late 1');
      })(t);
    }), T);

    it('a blank draft ("   ") keeps the earlier draft and returns false', withRunner(ONE, {}, async (t) => {
      await setup(gated(calls(FIRST)), async ({ again, q }) => {
        (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('   ') }));
        expect(await again()).toBe(false);
        expect(q().draft).toBe(FIRST);
      })(t);
    }), T);

    it('a Redraft from my edit adds its lookups to the earlier ones and keeps the folders as an ordered union; a fresh redraft replaces them', withRunner(ONE, { include: ['reports/atlas', 'reports/notes'] }, async (t) => {
      const first = new MockLanguageModelV4({ doGenerate: calls(FIRST, 'reports/atlas/a.md', 'reports/atlas/b.md') });
      (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(first);
      void t.runner.run(t.f.url('/one'));
      await t.h.until('waiting');
      const q = () => t.runner.snapshot().questions[0];
      expect(q()).toMatchObject({ lookups: 2, folders: ['reports/atlas'] });
      (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Polished', 'reports/notes/c.md', 'reports/atlas/d.md') }));
      expect(await t.runner.draftAgain(q().fieldId, 'My own words')).toBe(true);
      expect(q()).toMatchObject({ draft: 'Polished', lookups: 4, folders: ['reports/atlas', 'reports/notes'] });
      (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('Fresh', 'reports/notes/e.md') }));
      expect(await t.runner.draftAgain(q().fieldId)).toBe(true);
      expect(q()).toMatchObject({ draft: 'Fresh', lookups: 1, folders: ['reports/notes'] });
    }), T);

    it('a guard left by a failed draft is cleared', withRunner(ONE, {}, async (t) => {
      const g = gated(calls(FIRST));
      await setup(g, async ({ again }) => {
        (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: async () => { throw new Error('boom'); } }));
        expect(await again()).toBe(false);
        (t.runner as unknown as { o: { models: Models } }).o.models = modelsOf(new MockLanguageModelV4({ doGenerate: calls('again') }));
        expect(await again()).toBe(true);
      })(t);
    }), T);
  });
});
