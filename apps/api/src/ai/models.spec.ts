import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CareerReadCall, MatchVerdict, PostsCall, prompts, type ParseOutput } from '@jh/shared';
import { aiModels, fakeModels, mcpAttached, settingsFor, TOOLS, type Task } from './models';
import { runTask } from './tasks';

const server = { id: 1, name: 'Reports', include: [] as string[], key: 'reports', argv: ['reports-mcp', '--root=/r'], env: { A: 'b' }, tools: ['search', 'my_tool'], calls: 8 };

describe('settingsFor', () => {
  it('with no servers is today\'s object exactly', () => {
    expect(settingsFor('applyEssay', [], '/c')).toStrictEqual({ tools: TOOLS.applyEssay, cwd: '/c', permissionMode: 'bypassPermissions', maxTurns: 12, strictMcpConfig: true, persistSession: false, settingSources: [], env: { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' } });
  });
  it('with servers adds the servers, dontAsk, the allowed tools and the turn cap', () => {
    const s = settingsFor('applyEssay', [server], '/c');
    expect(s).toMatchObject({ permissionMode: 'dontAsk', maxTurns: 16, strictMcpConfig: true, allowedTools: ['mcp__reports__search', 'mcp__reports__my_tool'],
      mcpServers: { reports: { type: 'stdio', command: 'reports-mcp', args: ['--root=/r'], env: { A: 'b' } } } });
  });
});

describe('settingsFor turn cap follows the tool call limit', () => {
  it.each([[1, 16], [8, 16], [9, 17], [50, 58]])('calls=%i gives maxTurns %i', (calls, turns) => {
    expect(settingsFor('applyEssay', [{ ...server, calls }], '/c').maxTurns).toBe(turns);
    expect(settingsFor('chat', [{ ...server, calls }], '/c').maxTurns).toBe(turns);
  });
  it('with no servers the base turns stand', () => {
    expect([settingsFor('applyEssay', [], '/c').maxTurns, settingsFor('client', [], '/c').maxTurns, settingsFor('research', [], '/c').maxTurns, settingsFor('pay', [], '/c').maxTurns]).toEqual([12, 25, 25, 29]);
  });
});

describe('aiModels', () => {
  const settings = (m: unknown) => (m as { settings: Record<string, unknown> }).settings;
  it('asks for servers only for the essay task (not parse), on every model built', () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-models-'));
    try {
      let include = 'a';
      const asked: string[] = [];
      const models = aiModels(home, (f) => { asked.push(f); return [{ ...server, argv: ['reports-mcp', `--include=${include}`] }]; });
      expect(settings(models.applyEssay()).mcpServers).toMatchObject({ reports: { args: ['--include=a'] } });
      include = 'b';
      expect(settings(models.applyEssay()).mcpServers).toMatchObject({ reports: { args: ['--include=b'] } });
      expect(settings(models.parse())).not.toHaveProperty('mcpServers');
      // The side chat never asks: its servers come only through opts.
      expect(settings(models.chat())).not.toHaveProperty('mcpServers');
      expect(settings(models.chat())).toMatchObject({ tools: ['WebSearch'], permissionMode: 'bypassPermissions', maxTurns: 12 });
      expect(asked).toEqual(['essay', 'essay']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the chat and essay MCP arms', () => {
  const home = mkdtempSync(join(tmpdir(), 'jh-models-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const settings = (m: unknown) => (m as { settings: Record<string, any> }).settings;
  it('settingsFor chat with no servers is today\'s object exactly', () => {
    const s = settingsFor('chat', [], '/c');
    expect(s).toEqual({ tools: ['WebSearch'], cwd: '/c', permissionMode: 'bypassPermissions', maxTurns: 12, strictMcpConfig: true, persistSession: false, settingSources: [], env: { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' } });
    expect(s).not.toHaveProperty('hooks');
    expect(s).not.toHaveProperty('mcpServers');
  });
  it('settingsFor has no CLI path outside shell mode', () => {
    expect(settingsFor('chat', [], '/c')).not.toHaveProperty('pathToClaudeCodeExecutable');
  });
  it('settingsFor chat with a server', () => {
    const s = settingsFor('chat', [server], '/c') as Record<string, any>;
    expect(s.permissionMode).toBe('dontAsk');
    expect(s.allowedTools).toEqual(['WebSearch', 'mcp__reports__search', 'mcp__reports__my_tool']);
    expect(s.allowedTools).not.toContain('WebFetch');
    expect(s.env).toEqual({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', MCP_TOOL_TIMEOUT: '30000', MCP_TIMEOUT: '10000' });
    expect(s.hooks.PreToolUse[0].matcher).toBe('^mcp__');
  });
  it('the essay MCP arm has the same env and hooks', () => {
    const s = settingsFor('applyEssay', [server], '/c') as Record<string, any>;
    expect(s.env).toEqual({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', MCP_TOOL_TIMEOUT: '30000', MCP_TIMEOUT: '10000' });
    expect(s.hooks.PreToolUse[0].matcher).toBe('^mcp__');
  });
  it('aiModels asks for chat servers only through opts', () => {
    const asked: string[] = [];
    const models = aiModels(home, (f) => { asked.push(f); return []; });
    expect(settings(models.chat({ servers: [server] })).mcpServers).toHaveProperty('reports');
    expect(asked).not.toContain('chat');
  });
  it('onMcpStatusChange forwards servers', () => {
    const onMcpStatus = vi.fn();
    const m = aiModels(home).chat({ servers: [server], onMcpStatus });
    const servers = [{ name: 'reports', status: 'failed' }];
    settings(m).onMcpStatusChange({ servers });
    expect(onMcpStatus).toHaveBeenCalledWith(servers);
  });
  it('the search guard joins the chat hooks, with servers (breaker kept) and without; no other task has it', () => {
    const models = aiModels(home);
    const guard = { matcher: '^WebSearch$', hooks: [async () => ({})] };
    expect(settings(models.chat({ servers: [], guard })).hooks).toEqual({ PreToolUse: [guard] });
    const s = settings(models.chat({ servers: [server], guard }));
    expect(s.hooks.PreToolUse.map((h: { matcher: string }) => h.matcher)).toEqual(['^mcp__', '^WebSearch$']);
    expect(s.hooks.PostToolUseFailure).toHaveLength(1);
    for (const task of ['client', 'research', 'pay', 'round', 'search'] as const) expect(settings(models[task]())).not.toHaveProperty('hooks');
  });
  it('the breaker is new per model', () => {
    const models = aiModels(home);
    expect(settings(models.chat({ servers: [server] })).hooks).not.toBe(settings(models.chat({ servers: [server] })).hooks);
  });
});

describe('mcpAttached', () => {
  it('is true only for a model whose settings carry servers', () => {
    expect(mcpAttached({ settings: { mcpServers: { s7: {} } } })).toBe(true);
    expect(mcpAttached({ settings: { mcpServers: {} } })).toBe(false);
    expect(mcpAttached({ settings: {} })).toBe(false);
    expect(mcpAttached('haiku')).toBe(false);
    expect(mcpAttached(null)).toBe(false);
  });
  it('is what aiModels builds: attached for the essay with a server, not otherwise', () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-models-'));
    try {
      const on = aiModels(home, () => [{ ...server, argv: ['x'], env: {}, tools: ['t'] }]);
      expect([mcpAttached(on.applyEssay()), mcpAttached(on.parse())]).toEqual([true, false]);
      expect(mcpAttached(aiModels(home).applyEssay())).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it('an essay draft asked with no MCP server has none, and never asks for the list', () => {
    const home = mkdtempSync(join(tmpdir(), 'jh-models-'));
    try {
      const mcpFor = vi.fn(() => [{ ...server, argv: ['x'], env: {}, tools: ['t'] }]);
      const models = aiModels(home, mcpFor);
      const none = models.applyEssay({ mcp: false });
      expect(mcpAttached(none)).toBe(false);
      // A value the type does not allow gets no server either.
      expect(mcpAttached(models.applyEssay({ mcp: null as never }))).toBe(false);
      expect(mcpFor).not.toHaveBeenCalled();
      expect((none as unknown as { settings: unknown }).settings).toStrictEqual(settingsFor('applyEssay', [], join(home, 'ai-cwd')));
      // Nothing sticks: the next callers, with no option or an empty one, get the ticked server as before.
      expect([mcpAttached(models.applyEssay()), mcpAttached(models.applyEssay({}))]).toEqual([true, true]);
      expect(mcpFor.mock.calls).toEqual([['essay'], ['essay']]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});


const TASKS = Object.keys(TOOLS) as Task[];

// The CLI turns `@<path>` in a prompt into a file attachment, with or without tools; the env flag turns that off (probe: test/cli-attach.probe.spec.ts).
describe('every CLI call has file attachments off', () => {
  const home = mkdtempSync(join(tmpdir(), 'jh-models-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('covers every task, chat included', () => {
    expect(TASKS).toEqual(expect.arrayContaining(['chat', 'applyEssay', 'applyMap', 'parse']));
    expect(TASKS).toHaveLength(22);
  });
  it.each(TASKS)('%s: the settings set CLAUDE_CODE_DISABLE_ATTACHMENTS=1', (task) => {
    expect(settingsFor(task, [], join(home, 'ai-cwd')).env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });
  });
  it.each(TASKS)('%s: the model the app builds carries it', (task) => {
    const model = aiModels(home)[task]() as unknown as { settings: { env?: Record<string, string> } };
    expect(model.settings.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });
  });
  it('the copy judge runs on Haiku, with no tools', () => {
    expect((aiModels(home).match() as unknown as { modelId: string }).modelId).toBe('haiku');
    expect(TOOLS.match).toEqual([]);
  });
  it('the skill list, skill match, report, career reading and resume wording run on Sonnet, with no tools', () => {
    for (const task of ['skillList', 'skillMatch', 'reportSkills', 'careerRead', 'careerCompare', 'resumeWording', 'jobResume', 'resumeAsk'] as const) {
      expect((aiModels(home)[task]() as unknown as { modelId: string }).modelId).toBe('claude-sonnet-5-6');
      expect(TOOLS[task]).toEqual([]);
    }
  });
  it('the MCP arm keeps it: an essay model with a server attached', () => {
    expect(settingsFor('applyEssay', [server], '/c').env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });
    const model = aiModels(home, () => [server])['applyEssay']() as unknown as { settings: { env?: Record<string, string>; mcpServers?: object } };
    expect(model.settings.mcpServers).toBeDefined();
    expect(model.settings.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' });
  });
});

describe('the fake learn and score models and learned dealbreakers', () => {
  const run = async (task: 'learn' | 'score', text: string) => {
    const r = await (fakeModels()[task]() as unknown as { doGenerate: (o: unknown) => Promise<{ content: { text: string }[] }> }).doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text }] }] });
    return JSON.parse(r.content[0].text);
  };
  const comment = (job: number, comment: string) => JSON.stringify({ job, title: 't', comment });
  const learnText = (comments: string[], current = '[]') => `Current learned dealbreakers: ${current}\n<comments>\n${comments.join('\n')}\n</comments>`;
  it('fake learn turns FAKE-RULE comments into one rule citing those jobs', async () => {
    const out = await run('learn', learnText([comment(4, 'FAKE-RULE too far'), comment(5, 'not about it'), comment(6, 'FAKE-RULE again')]));
    expect(out).toEqual({ preferences: [], dealbreakers: [{ text: 'Post title says rule-hit', jobs: [4, 6], from: null, replaces: null, conflict: null }] });
    expect((await run('learn', learnText([comment(4, 'FAKE-RULE x')], '[{"id":"d7","text":"a"},{"id":"d9"}]'))).dealbreakers[0].from).toBe('d7');
    expect(await run('learn', learnText([comment(4, 'no marker')]))).toEqual({ preferences: [], dealbreakers: [] });
    // A FAKE-RULE word outside the comments fence (the lessons) is not a comment.
    expect(await run('learn', `<lessons>\n${comment(1, 'FAKE-RULE')}\n</lessons>\n${learnText([])}`)).toEqual({ preferences: [], dealbreakers: [] });
    // `from` is read from the Current learned dealbreakers line only.
    expect((await run('learn', `Dropped: [{"id":"d2"}]\n${learnText([comment(4, 'FAKE-RULE x')])}`)).dealbreakers[0].from).toBeNull();
  });
  it('fake score hits the first sent rule only for a rule-hit/ post', async () => {
    const fence = '<learned-dealbreakers>\n[{"id":"d3","text":"a"},{"id":"d5","text":"b"}]\n</learned-dealbreakers>';
    const hit = await run('score', `${fence}\nJob: {"positionTitle":"Engineer, example.com/rule-hit/1"}`);
    expect(hit).toMatchObject({ score: 7, learnedHit: ['d3'], dealbreakerWhy: { d3: 'title' } });
    const miss = await run('score', `${fence}\nJob: {"positionTitle":"Engineer, example.com/rules/1"}`);
    expect(miss).not.toHaveProperty('learnedHit');
    // No fence, no hit.
    expect(await run('score', 'Job: {"positionTitle":"Engineer, example.com/rule-hit/1"}')).not.toHaveProperty('learnedHit');
    // The marker only counts on the Job line, not inside the rule fence.
    expect(await run('score', '<learned-dealbreakers>\n[{"id":"d3","text":"rule-hit/"}]\n</learned-dealbreakers>\nJob: {"positionTitle":"Engineer"}')).not.toHaveProperty('learnedHit');
  });
  it('reads the prompts the app really builds', async () => {
    const prefs = { minSalary: '', workMode: 'remote-or-hybrid', locations: [], titles: '', companySize: '', preferredTech: [], dealbreakers: [], note: '' } as never;
    const c = { job: 4, title: 't', company: 'c', workMode: null, salary: null, technologies: [], ai: 7, line: 6, comment: 'FAKE-RULE <b> "q"', correction: true };
    const learn = prompts.learn({ lessons: [], own: [], current: [], deleted: [], preferences: prefs, comments: [c], rules: [{ id: 7, text: 'r', movedBack: [] }], dropped: [], ruleMin: 2 });
    expect(await run('learn', learn)).toMatchObject({ dealbreakers: [{ jobs: [4], from: 'd7' }] });
    const parse = { positionTitle: 'Engineer, example.com/rule-hit/1' } as never;
    const score = prompts.score({ resumeText: null, linkedinText: null, preferences: prefs }, parse, { none: 'unknown' }, [], null, {}, [{ id: 3, text: 'r' }, { id: 5, text: 's' }]);
    expect(await run('score', score)).toMatchObject({ learnedHit: ['d3'] });
    expect(await run('score', prompts.score({ resumeText: null, linkedinText: null, preferences: prefs }, parse, { none: 'unknown' }))).not.toHaveProperty('learnedHit');
  });
});

describe('fake career read', () => {
  it('reads a title line over `<Employer> • <dates>` as one job, and keeps its lines', async () => {
    const lines = ['Experience', 'Engineer', 'Acme • Jan 2020 - Present', '- Built the billing service'];
    const r = await runTask(fakeModels(), 'careerRead', prompts.careerRead('resume', lines), CareerReadCall, new AbortController().signal);
    expect(r.output.jobs).toEqual([{ title: 'Engineer', employer: 'Acme', place: null, start: 'Jan 2020', end: 'Present', head: [2, 3], lines: [[4]], skillLines: [], skills: [] }]);
  });
});

describe('posts', () => {
  const live = () => new AbortController().signal;
  const post = { company: 'Acme', title: 'Engineer', location: null, host: null };
  const parse: ParseOutput = { companyName: 'Acme', positionTitle: 'Engineer', location: null, workMode: null, salary: null, technologies: [], description: 'Build things.', benefits: [], companyClaims: [] };
  const match = (a: ParseOutput, b: ParseOutput) => runTask(fakeModels(), 'match', prompts.match(a, b), MatchVerdict, live());

  it('web search and fetch, 20 turns', () => {
    const s = settingsFor('posts', [], '/tmp/x');
    expect(s.tools).toEqual(['WebSearch', 'WebFetch']);
    expect(s.maxTurns).toBe(20);
  });
  it('fake: none by default; the Posts: line of the post lists candidates the fake judge calls the same', async () => {
    const m = fakeModels();
    expect((await runTask(m, 'posts', prompts.posts({ ...post, description: 'Build things.' }), PostsCall, live())).output.posts).toEqual([]);
    const r = await runTask(m, 'posts', prompts.posts({ ...post, description: 'Build things.\nPosts: https://jobs.ashbyhq.com/acme/1  https://board.example/acme-1\nMore.' }), PostsCall, live());
    expect(r.output.posts.map((p) => p.url)).toEqual(['https://jobs.ashbyhq.com/acme/1', 'https://board.example/acme-1']);
    const b = { ...parse, description: r.output.posts[0].description! };
    expect((await match(parse, b)).output).toMatchObject({ verdict: 'same', confidence: 90 });
    // The marker counts in POST B only.
    expect((await match(b, parse)).output).toMatchObject({ verdict: 'different' });
  });
  it('fake parse keeps a Posts: line in the description', async () => {
    const r = await runTask(fakeModels(), 'parse', 'Title: Eng\nPosts: https://board.example/acme-1', z.object({ description: z.string() }), live());
    expect(r.output.description).toBe('Build things.\nPosts: https://board.example/acme-1');
  });
});
