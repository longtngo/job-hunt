import { createClaudeCode, type ClaudeCodeSettings } from 'ai-sdk-provider-claude-code';
import type { LanguageModel } from 'ai';
import { Summaries, TOPICS, type CareerCompareCall, type CareerReadCall, type JobResumeCall, type PostsCall, type ReportSkillsCall, type ResumeAskCall, type ResumeFactsCall, type ResumeWordingCall, type SearchCall, type SkillListCall, type SkillMatchCall } from '@jh/shared';
import type { z } from 'zod';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { enabledFor } from '../ai-tools/ai-tools.service';
import { FolderSession, type ContextFolders, type FolderUse } from '../context-folders/context-folders';
import { FOLDER_TOOLS, folderHooks } from '../context-folders/folder-tools';
import { breaker } from './breaker';
import type { searchGuard } from './search-guard';
import { SHELL } from '../shell/shell-mode';

export type Task = 'parse' | 'screen' | 'client' | 'research' | 'pay' | 'score' | 'round' | 'learn' | 'search' | 'formRead' | 'applyMap' | 'applyEssay' | 'chat' | 'match' | 'skillList' | 'skillMatch' | 'reportSkills' | 'careerRead' | 'careerCompare' | 'posts' | 'resumeWording' | 'jobResume' | 'resumeAsk' | 'resumeFacts';
export type Server = ReturnType<typeof enabledFor>[number];
/** The side chat's per-answer inputs: its ticked servers, its web search guard, and a callback for the CLI's MCP connection status. */
type ChatModelOpts = { servers: Server[]; guard?: ReturnType<typeof searchGuard>; onMcpStatus?: (servers: { name: string; status: string }[]) => void };
/** The context folders for one call, and where what it used of them is noted. */
export type FolderOpts = { servers: Server[]; use: FolderUse };
/** The tasks that may be given the context folders. What they write is never used unseen once a file reached them. */
type FolderTask = 'applyEssay' | 'resumeFacts';
export type Models = Record<Exclude<Task, 'chat' | FolderTask>, () => LanguageModel> & Record<FolderTask, (o?: FolderOpts) => LanguageModel> & { chat: (o?: ChatModelOpts) => LanguageModel };
/** The same models, one task of them with the context folders. */
export const withFolders = (models: Models, task: FolderTask, o: FolderOpts): Models => ({ ...models, [task]: () => models[task](o) });

export const TOOLS: Record<Task, string[]> = {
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
  // No WebFetch (I11): a fetched page is attacker-controlled text the side chat would read next to the resume.
  chat: ['WebSearch'],
};

/** Base turn budget for the tool-heavy tasks (measured: research needs 25, pay 29, the posts probe ran at 20); every other task gets 12. The employer search (client) does web search and fetch like research, so it gets research's 25 (turns not measured for client; its calls take about 15 s a turn). */
const BASE_TURNS: Partial<Record<Task, number>> = { client: 25, research: 25, pay: 29, posts: 20 };

/** The CLI settings for one task (every call the app makes goes through here). Ticked servers add their stdio config, `dontAsk` (only the allowed tools run) and an allow-list of their tool names.
 * The context folders among them are no server: they add Claude's own Read and Grep, which the app answers (`folderHooks`). Those two stay off the allow-list. */
export function settingsFor(task: Task, servers: Server[], cwd: string, use?: FolderUse): ClaudeCodeSettings {
  const base = { tools: TOOLS[task], cwd, permissionMode: 'bypassPermissions' as const, maxTurns: BASE_TURNS[task] ?? 12,
    // Only the app's own tools: no user/project MCP servers, and no prompts (resume, LinkedIn text) kept in ~/.claude/projects.
    strictMcpConfig: true, persistSession: false,
    // Never read the friend's own ~/.claude or a project's settings; the app signs in to its own config folder. The shell's bundled CLI, when set.
    settingSources: [] as ('user' | 'project' | 'local')[], ...(SHELL?.claudeBin && { pathToClaudeCodeExecutable: SHELL.claudeBin }),
    // Prompts carry employer text (job posts, form questions, pages) as written. The CLI attaches any file a prompt names as `@<path>`
    // after whitespace (`~`, absolute, relative, quoted, `#L1-5`, a directory), with no tool needed and whatever `tools` says: a post saying
    // "@~/.ssh/id_ed25519" would put that key in the model's context, and a draft could send it to the employer. This switch turns off the
    // CLI's attachment step, which also resolves MCP resource mentions (`@server:uri`). Merged over the inherited environment. In `base`,
    // so the MCP arm below keeps it.
    env: { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' },
  };
  if (!servers.length) return base;
  const mcp = servers.flatMap((s) => (s.argv ? [{ ...s, argv: s.argv }] : []));
  const folders: ContextFolders = servers.flatMap((s) => s.folders ?? []);
  const allowedTools = [...TOOLS[task], ...mcp.flatMap((s) => s.tools.map((t) => `mcp__${s.key}__${t}`))];
  const calls = Math.max(...servers.map((s) => s.calls));
  const broken = breaker(mcp.map((s) => s.key), allowedTools);
  const answered = folders.length ? folderHooks(folders, calls, cwd, use) : null;
  return { ...base, ...(answered && { tools: [...TOOLS[task], ...FOLDER_TOOLS] }), permissionMode: 'dontAsk', // 16 floor, or the limit plus 8 turns for the model's own steps beside its tool calls (every server carries the same limit)
    maxTurns: Math.max(16, calls + 8),
    env: { ...base.env, MCP_TOOL_TIMEOUT: '30000', MCP_TIMEOUT: '10000' },
    hooks: answered ? { ...broken, PreToolUse: [...(broken.PreToolUse ?? []), ...answered.PreToolUse], PostToolUse: answered.PostToolUse } : broken, allowedTools,
    mcpServers: Object.fromEntries(mcp.map((s) => [s.key, { type: 'stdio' as const, command: s.argv[0], args: s.argv.slice(1), env: s.env }])),
  };
}

/** Pinned: the bundled Agent SDK resolves the `sonnet` alias to claude-sonnet-5. */
const SONNET = 'claude-sonnet-5-6';

/** One model per task (haiku for search, which only lists what web search returns, and for the copy judge; Sonnet 5.6 for the rest), run in `<home>/ai-cwd` so the CLI never sees a project.*/
export function aiModels(home: string): Models {
  const cwd = join(home, 'ai-cwd');
  mkdirSync(cwd, { recursive: true });
  const provider = createClaudeCode();
  // No MCP server but in the chat: what these write goes into an employer's page or the app's own record. Two may get the context folders.
  const make = (task: Exclude<Task, 'chat'>) => () => provider(task === 'search' || task === 'match' ? 'haiku' : SONNET, settingsFor(task, [], cwd));
  const withOwn = (task: FolderTask) => (o?: FolderOpts) => provider(SONNET, settingsFor(task, o?.servers ?? [], cwd, o?.use));
  const chat = (o?: ChatModelOpts) => {
    const s = settingsFor('chat', o?.servers ?? [], cwd);
    // The guard sits beside the servers' breaker, which stays.
    const hooks = o?.guard ? { ...s.hooks, PreToolUse: [...(s.hooks?.PreToolUse ?? []), o.guard] } : s.hooks;
    return provider(SONNET, { ...s, ...(hooks && { hooks }), onMcpStatusChange: (e) => o?.onMcpStatus?.(e.servers) });
  };
  return { parse: make('parse'), screen: make('screen'), client: make('client'), research: make('research'), pay: make('pay'), score: make('score'), round: make('round'), learn: make('learn'), search: make('search'), match: make('match'), posts: make('posts'), skillList: make('skillList'), skillMatch: make('skillMatch'), reportSkills: make('reportSkills'), careerRead: make('careerRead'), careerCompare: make('careerCompare'), resumeWording: make('resumeWording'), jobResume: make('jobResume'), resumeAsk: make('resumeAsk'), formRead: make('formRead'), applyMap: make('applyMap'), applyEssay: withOwn('applyEssay'), resumeFacts: withOwn('resumeFacts'), chat };
}

/** Whether this model can draw on material beside its prompt: MCP servers (their instructions and tool descriptions reach it with no tool call at all), or the context folders. */
export const mcpAttached = (m: unknown): boolean => {
  const s = (m as { settings?: { mcpServers?: object; tools?: unknown } } | null)?.settings;
  return Object.keys(s?.mcpServers ?? {}).length > 0 || (Array.isArray(s?.tools) && s.tools.some((t) => FOLDER_TOOLS.includes(t as string)));
};

export const FIXED: Record<Task, unknown> = {
  parse: {
    companyName: 'Acme', positionTitle: 'Engineer', location: 'Remote', workMode: 'Remote', salary: null,
    technologies: ['TypeScript'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [], employer: null, isJobPosting: true,
  },
  screen: { obviousMisfit: false, reason: '' },
  client: { client: null, poster: null, direct: false, confidence: 'low', how: 'fake: no client line', evidence: [] },
  research: {
    facts: TOPICS.map((key) => ({ key, value: `Fake ${key}.`, sources: [], asOf: '2026-01', vsPost: 'not_in_post' })),
    summaries: Object.fromEntries(Object.keys(Summaries.shape).map((k) => [k, `Fake ${k}.`])),
  },
  pay: {
    pay: [
      { source: 'Levels.fyi', title: 'Engineer', figure: '$150K - $200K', shape: 'range', low: 150000, high: 200000, basis: 'base', asOf: '2026-01', url: 'https://www.levels.fyi/' },
      { source: 'Glassdoor', title: 'Engineer', figure: '$180K median', shape: 'point', low: 180000, high: 180000, basis: 'total', asOf: null, url: 'https://www.glassdoor.com/' },
    ],
    summary: 'Fake pay summary.',
  },
  score: {
    score: 7, rationale: 'Fake rationale.', strengths: ['Fit'], gaps: [], dealbreakersHit: [],
    breakdown: { skills: 8, level: 7, location: 9, pay: 5, bonus_equity: 7, culture: 6 },
    bonusEquityFrom: 'post: annual bonus and RSUs',
  },
  round: { people: [], likelyTopics: ['Systems'], tips: ['Be concise'] },
  learn: { preferences: [], dealbreakers: [] },
  search: {
    hits: [
      { url: 'https://boards.greenhouse.io/acme/jobs/1', title: 'Senior Engineer', company: 'Acme', location: 'Remote', workMode: 'Remote', salary: null, snippet: 'Fake hit.', postedAt: null },
      { url: 'https://jobs.lever.co/beta/2', title: 'Staff Engineer', company: 'Beta', location: 'Remote', workMode: 'Remote', salary: null, snippet: 'Fake hit.', postedAt: null },
    ],
  } satisfies z.infer<typeof SearchCall>,
  match: { verdict: 'different', reason: 'fake' },
  posts: { posts: [] } satisfies PostsCall,
  skillList: {
    skills: [{ name: 'TypeScript', kind: 'language', lastYear: 2026, platform: null, from: 'role', evidence: 'Fake evidence.' }],
  } satisfies SkillListCall,
  skillMatch: {
    items: [
      { name: 'TypeScript', need: 'required', importance: 'core', options: [{ skill: 'TypeScript', match: 'yes', evidence: '', listSkill: 'TypeScript' }], similarOk: false, quote: 'TypeScript' },
      { name: 'Kubernetes', need: 'nice', importance: 'normal', options: [{ skill: 'Kubernetes', match: 'no', evidence: '', listSkill: null }], similarOk: false, quote: 'Kubernetes' },
    ],
    mainLanguage: { name: 'TypeScript', options: [{ skill: 'TypeScript', match: 'yes', evidence: '', listSkill: 'TypeScript' }], similarOk: false, quote: 'TypeScript' },
    kindOfWork: null,
  } satisfies SkillMatchCall,
  reportSkills: { skills: [] } satisfies ReportSkillsCall,
  careerRead: { jobs: [], education: [], certifications: [], summary: [], skillLists: [], ignore: [] } satisfies CareerReadCall,
  careerCompare: { pairs: [], lines: [] } satisfies CareerCompareCall,
  resumeWording: { changes: [], homes: [] } satisfies ResumeWordingCall,
  jobResume: { rewords: [], adds: [], moves: [], outs: [], homes: [] } satisfies JobResumeCall,
  resumeAsk: { rewords: [], adds: [], moves: [], outs: [], backs: [], no: 'unclear' } satisfies ResumeAskCall,
  resumeFacts: { facts: [] } satisfies ResumeFactsCall,
  formRead: { questions: [], aimedAtAi: [] },
  applyMap: { fields: [] },
  applyEssay: { text: 'Fake essay draft.' },
  chat: { text: 'Fake reply.' },
};

const promptText = (prompt: { content: unknown }[]): string =>
  prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n');
/** The fake parse model's inputs: a `Company: <name>` line in the post text overrides companyName (e2e overflow fixture), a
 * `Title: <title>` line positionTitle (FakeReader gives each link its own, so two links are not the same role), and a `Misfit: <reason>` line is kept in the description, where the fake screen model finds it in the parsed post. */
const COMPANY_LINE = /^Company: (.+)$/m;
const TITLE_LINE = /^Title: (.+)$/m;
const MISFIT_LINE = /^Misfit: (.+)$/m;
const VIA_LINE = /^Via: (.+)$/m;
const EMPLOYER_LINE = /^Employer: (.+)$/m;
const CLIENT_LINE = /^Client: (.+)$/m;
const POSTS_LINE = /^Posts: (.+)$/m;
/** In the prompts the post is escaped JSON (`\n`, `\u003c`): each pattern takes the rest of a JSON string, and `decoded` reads it back. */
const STR = '((?:[^"\\\\\\n]|\\\\.)+)';
const MISFIT_IN_POST = new RegExp(`Misfit: ${STR}`);
const CLIENT_IN_POST = new RegExp(`Client: ${STR}`);
const POSTS_IN_POST = new RegExp(`Posts: ${STR}`);
const POSTER_IN_POST = new RegExp(`"postedBy":\\[\\{"name":"${STR}"`);
/** A legacy parse has no chain: a `Poster: <name>` line in its description stands in for it. */
const POSTER_LINE_IN_POST = new RegExp(`Poster: ${STR}`);
/** The first line of a matched JSON string, decoded; an invalid escape (raw text, not JSON) is kept as matched rather than thrown. */
const decoded = (re: RegExp, text: string): string | undefined => {
  const m = re.exec(text)?.[1];
  if (m === undefined) return undefined;
  try {
    return (JSON.parse(`"${m}"`) as string).split('\n')[0].trim();
  } catch {
    return m.trim();
  }
};
const fakeParse = (text: string) => {
  const line = (re: RegExp) => re.exec(text)?.[1].trim();
  const misfit = line(MISFIT_LINE);
  const via = line(VIA_LINE);
  const client = line(CLIENT_LINE);
  const posts = line(POSTS_LINE);
  return {
    ...(FIXED.parse as object), companyName: line(COMPANY_LINE) ?? 'Acme', positionTitle: line(TITLE_LINE) ?? 'Engineer',
    postedBy: via ? [{ name: via, kind: 'aggregator' }] : [], employer: line(EMPLOYER_LINE) ?? null,
    ...((misfit || client || posts) && { description: `Build things.${misfit ? `\nMisfit: ${misfit}` : ''}${client ? `\nClient: ${client}` : ''}${posts ? `\nPosts: ${posts}` : ''}` }),
  };
};
/** The fake client search finds the employer only when the post carries a `Client: <name>` line (kept in the parsed description), and
 * names the poster from the chain or a `Poster: <name>` line. */
const fakeClient = (text: string) => {
  const client = decoded(CLIENT_IN_POST, text);
  return client ? { ...(FIXED.client as object), client, poster: decoded(POSTER_IN_POST, text) ?? decoded(POSTER_LINE_IN_POST, text) ?? null, confidence: 'high', how: 'fake' } : FIXED.client;
};
/** The fake posts search lists the URLs of a `Posts: <url> <url>` line in the post (none without one). Each carries `FAKE-SAME`,
 * which the fake copy judge reads as the same opening when it is POST B. */
const fakePosts = (text: string) => ({
  posts: (decoded(POSTS_IN_POST, text)?.split(/\s+/) ?? []).map((url) => ({
    url, site: null, title: 'Engineer', location: 'Remote', workMode: 'Remote', salary: null, technologies: [], description: 'FAKE-SAME post of this job.',
  })),
});
const fakeMatch = (text: string) => (/\nPOST B:\n[\s\S]*FAKE-SAME/.test(text) ? { verdict: 'same', reason: 'fake', confidence: 90 } : FIXED.match);
/** The fake score gives one adjustment (pay -1) from the first learned preference sent (`"id":"p<n>"` in the prompt), so the learned line and its opt-out run end to end.
 * A learned dealbreaker fence plus a `rule-hit/` post (on the `Job:` line, which the fake reader's title carries) hits the first rule sent. */
const fakeScore = (text: string) => {
  const id = /"id":"(p\d+)"/.exec(text)?.[1];
  const base = id ? { ...(FIXED.score as object), adjustments: [{ criterion: 'pay', delta: -1, preferenceId: id, because: 'fake' }] } : FIXED.score;
  const rule = /<learned-dealbreakers>\n[\s\S]*?<\/learned-dealbreakers>/.exec(text)?.[0].match(/"id":"(d\d+)"/)?.[1];
  return rule && /^Job: .*rule-hit\//m.test(text) ? { ...(base as object), learnedHit: [rule], dealbreakerWhy: { [rule]: 'title' } } : base;
};
/** The fake learn call: one rule, "Post title says rule-hit", citing the jobs whose comment (in the comments fence only) holds `FAKE-RULE`;
 * it restates the first current learned dealbreaker (`from`) when the prompt lists one. */
const fakeLearn = (text: string) => {
  const lines = /<comments>\n([\s\S]*?)\n?<\/comments>/.exec(text)?.[1].split('\n') ?? [];
  const jobs = lines.flatMap((l) => { try { const c = JSON.parse(l) as { job: number; comment: string }; return c.comment.includes('FAKE-RULE') ? [c.job] : []; } catch { return []; } });
  const from = /^Current learned dealbreakers: .*?"id":"(d\d+)"/m.exec(text)?.[1] ?? null;
  return { preferences: [], dealbreakers: jobs.length ? [{ text: 'Post title says rule-hit', jobs, from, replaces: null, conflict: null }] : [] };
};
const fakeScreen = (text: string) => {
  const reason = decoded(MISFIT_IN_POST, text);
  return reason ? { obviousMisfit: true, reason } : FIXED.screen;
};

/** The fake report reading finds a skill for each `Fake-skill: <name>` line of a report (each report is one JSON string in the prompt). */
const fakeReportSkills = (text: string): ReportSkillsCall => ({
  skills: [...text.matchAll(/^<report id="([^"]+)">\n(.*)\n<\/report>$/gm)].flatMap(([, report, body]) =>
    [...(JSON.parse(body) as string).matchAll(/^Fake-skill: (.+)$/gm)].map(([, name]) => ({ report, name, kind: 'tool' as const, use: 'worked' as const, evidence: '' }))),
});

const JOB_HEAD = /^(.+) at (.+?), ((?:[A-Z][a-z]{2} )?\d{4}) - ((?:[A-Z][a-z]{2} )?\d{4}|Present)$/;
const UNDER_HEAD = /^(.+) • ([A-Z][a-z]{2} \d{4}) - ([A-Z][a-z]{2} \d{4}|Present)$/;
/** The fake career reading knows these lines: `<Title> at <Employer>, Jan 2020 - Present` starts a job, as does a title line over
 * `<Employer> • Jan 2020 - Present`; the `- ` lines and the `Skills: a, b` line under it are its own; `Certification: <name>, <issuer>, <year>` and `Education: <degree>, <school>, <year>`;
 * a line that starts with `I ` is a summary. Nothing else is cited. */
const fakeCareerRead = (text: string): CareerReadCall => {
  const out: CareerReadCall = { jobs: [], education: [], certifications: [], summary: [], skillLists: [], ignore: [] };
  let job: CareerReadCall['jobs'][number] | undefined;
  const sent = [...text.matchAll(/^(\d+)\| (.*)$/gm)].map(([, number, raw]) => ({ n: Number(number), line: JSON.parse(`"${raw}"`) as string }));
  for (let i = 0; i < sent.length; i++) {
    const { n, line } = sent[i];
    const head = JOB_HEAD.exec(line);
    const skills = /^Skills: (.+)$/.exec(line)?.[1];
    const under = UNDER_HEAD.exec(sent[i + 1]?.line ?? '');
    if (head) out.jobs.push((job = { title: head[1], employer: head[2], place: null, start: head[3], end: head[4], head: [n], lines: [], skillLines: [], skills: [] }));
    else if (under) out.jobs.push((job = { title: line, employer: under[1], place: null, start: under[2], end: under[3], head: [n, sent[++i].n], lines: [], skillLines: [], skills: [] }));
    else if (job && /^[-•] /.test(line)) job.lines.push([n]);
    else if (job && skills) {
      job.skillLines.push(n);
      job.skills.push(...skills.split(', '));
    } else {
      job = undefined;
      const [, kind, a, b, year] = /^(Certification|Education): ([^,]+), ([^,]+), (\d{4})$/.exec(line) ?? [];
      if (kind === 'Certification') out.certifications.push({ name: a, issuer: b, year, at: [n] });
      else if (kind === 'Education') out.education.push({ degree: a, school: b, year, at: [n] });
      else if (line.startsWith('I ')) out.summary.push([n]);
    }
  }
  return out;
};
/** The fake comparison pairs the jobs at one employer; every line it was asked about counts as new. */
const fakeCareerCompare = (text: string): CareerCompareCall => {
  const jobs = (tag: string) => (JSON.parse(new RegExp(`<${tag}>\n(.*)\n</${tag}>`).exec(text)?.[1] ?? '{"jobs":[]}') as { jobs: { id: string; employer: string }[] }).jobs;
  const old = jobs('old');
  return { pairs: jobs('new').flatMap((n) => old.filter((o) => o.employer === n.employer).slice(0, 1).map((o) => ({ new: n.id, old: o.id }))), lines: [] };
};

/** The fake skill match asks for each name of a `Needs: <name>[=<resume words>], …` line in the post, required and shown: with the resume's
 * words for it, the resume uses other words; without, it lacks the term. */
const NEEDS_IN_POST = new RegExp(`Needs: ${STR}`);
const fakeSkillMatch = (text: string) => {
  const needs = decoded(NEEDS_IN_POST, text);
  if (!needs) return FIXED.skillMatch;
  const items = needs.split(',').map((need) => {
    const [name, shown = ''] = need.split('=').map((s) => s.trim());
    return { name, need: 'required', importance: 'core', options: [{ skill: name, match: 'yes', evidence: shown, listSkill: name }], similarOk: false, quote: name };
  });
  return { ...(FIXED.skillMatch as SkillMatchCall), items, mainLanguage: null };
};
/** The fake rewording adds each group's terms after its line. */
const fakeWording = (text: string): ResumeWordingCall => {
  const part = <T>(tag: string) => JSON.parse(new RegExp(`<${tag}>\n(.*)\n</${tag}>`).exec(text)?.[1] ?? '[]') as T[];
  const lines = part<{ id: string; text: string }>('lines');
  return {
    changes: part<{ lineId: string; terms: { term: string }[] }>('groups').map(({ lineId, terms }) => {
      const names = terms.map((t) => t.term).join(' and ');
      return { lineId, text: `${lines.find((l) => l.id === lineId)!.text.replace(/\.$/, '')} with ${names}`, terms: terms.map((t) => t.term), reason: 'fake' };
    }),
    homes: [],
  };
};

/** The fake change to a job's resume: "old words => new words" rewords the first line that says the old ones. Any other request fits no line. */
const fakeResumeAsk = (text: string): ResumeAskCall => {
  const part = (tag: string) => JSON.parse(new RegExp(`<${tag}>\n(.*)\n</${tag}>`).exec(text)?.[1] ?? '[]') as unknown;
  const [old, now] = String(part('request')).split(' => ');
  const line = now && (part('lines') as { id: string; off?: true; text: string; now?: string }[]).find((l) => !l.off && (l.now ?? l.text).includes(old));
  return { rewords: line && now ? [{ lineId: line.id, text: (line.now ?? line.text).replace(old, now) }] : [], adds: [], moves: [], outs: [], backs: [], no: line ? 'none' : 'unclear' };
};

/** The fake job resume, from the prompt's own lines: it adds the first offered term after its line (else rewords the first), adds a summary line
 * from a job line, moves a job line up, leaves one out of a job that can spare it, and sends every missing term to the first list. */
const fakeJobResume = (text: string): JobResumeCall => {
  const part = <T>(tag: string) => JSON.parse(new RegExp(`<${tag}>\n(.*)\n</${tag}>`).exec(text)?.[1] ?? '[]') as T[];
  const lines = part<{ id: string; kind: string; job: string | null; group: number | null; off?: true; text: string }>('lines').filter((l) => !l.off);
  const [offered] = part<{ term: string; lines: string[] }>('terms');
  const work = lines.filter((l) => l.kind === 'job');
  const first = lines.find((l) => l.id === offered?.lines[0]) ?? work[0] ?? lines[0];
  const bare = (s: string) => s.replace(/\.$/, '');
  // A job's third line or later goes under its first: the first one stays.
  const moved = work.find((l, i) => l.id !== first?.id && work.slice(0, i).filter((a) => a.group === l.group).length >= 2);
  const gone = [...work].reverse().find((l) => l.id !== first?.id && l.id !== moved?.id && !/\d/.test(l.text) && work.filter((o) => o.job === l.job).length > 2);
  const list = lines.find((l) => l.kind === 'list');
  return {
    rewords: first ? [{ lineId: first.id, text: `${bare(first.text)}${offered ? `${first.kind === 'list' ? ',' : ' with'} ${offered.term}` : ' as well'}`, terms: offered ? [offered.term] : [], reason: 'fake' }] : [],
    adds: work[0] ? [{ under: 'summary', after: null, facts: [work[0].id], text: `${bare(work[0].text)} too`, reason: 'fake' }] : [],
    moves: moved ? [{ lineId: moved.id, after: work.find((a) => a.group === moved.group)!.id, reason: 'fake' }] : [],
    outs: gone ? [{ lineId: gone.id, reason: 'fake' }] : [],
    homes: list ? part<string>('missing').map((term) => ({ term, lineId: list.id })) : [],
  };
};

/** Every chat call the fake model received, for tests: the system text and the messages. */
export const fakeChatCalls: { system: string; messages: unknown[] }[] = [];
const textOf = (m: { content: unknown }): string =>
  typeof m.content === 'string' ? m.content : (m.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text).join('');
type StreamPart = Awaited<ReturnType<Extract<LanguageModel, { specificationVersion: 'v4' }>['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;
const USAGE = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};
/** A marker word on its own: `FAKE-FAIL` is not found inside `FAKE-FAIL-START`, nor either inside a longer word. */
const token = (t: string) => new RegExp(`(?<![\\w-])${t}(?![\\w-])`);
/** The fake chat stream: `Fake reply about <company>: <last user text>` in three deltas. The company is read from the system prompt's job JSON;
 * `FAKE-FAIL-START` rejects the call, `FAKE-FAIL` errors after one chunk, `FAKE-SLOW` waits 30 s between chunks and ends when the call is aborted. */
const PERMISSION_DENIED = (tool: string) => `Permission to use ${tool} has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways, e.g. do not use your ability to run tests to execute non-test actions. You should only try to work around this restriction in reasonable ways that do not attempt to bypass the intent behind this denial. If you believe this capability is essential to complete the user's request, STOP and explain to the user what you were trying to do and why you need this permission. Let the user decide how to proceed.`;
const WEB_LINKS = 'Web search results for query: "Fennel Labs ledger"\n\nLinks: [{"title":"Our ledger on Kafka","url":"https://fennellabs.example/blog/ledger"},{"title":"Fennel talk","url":"https://www.infoq.example/fennel"}]\n\nFennel runs a double-entry ledger on Kafka.\n\n\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.';
const WEB_ERROR = 'Web search results for query: "Fennel Labs"\n\nWeb search error: unavailable\n\n\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.';
const fakeChatStream = (opts?: ChatModelOpts) => async (options: { prompt: { role: string; content: unknown }[]; abortSignal?: AbortSignal }) => {
  const system = options.prompt.filter((m) => m.role === 'system').map(textOf).join('\n');
  fakeChatCalls.push({ system, messages: options.prompt.filter((m) => m.role !== 'system') });
  const last = textOf(options.prompt.filter((m) => m.role === 'user').at(-1) ?? { content: '' });
  if (token('FAKE-FAIL-START').test(last)) throw new Error('fake start failure');
  const has = (m: string) => token(m).test(last);
  const servers = opts?.servers ?? [];
  const K = servers[0]?.key ?? 'reports';
  const state = has('FAKE-DOWN') ? 'failed' : has('FAKE-PENDING') ? 'pending' : 'connected';
  const names = state === 'connected' || servers.length ? servers.filter((s) => s.argv).map((s) => s.key) : [K];
  opts?.onMcpStatus?.(names.map((name) => ({ name, status: state })));
  const company = decoded(new RegExp(`"company":"${STR}"`), system) ?? '';
  const words = `Fake reply about ${company}: ${last}`.split(/(?<= )/);
  const [a, b, c] = [words.slice(0, 1).join(''), words.slice(1, 4).join(''), words.slice(4).join('')];
  const fail = has('FAKE-FAIL');
  let n = 0;
  /** A text block: `text-start`, one delta per string, `text-end`. */
  const block = (...deltas: string[]): StreamPart[] => { const id = `t${++n}`; return [{ type: 'text-start', id }, ...deltas.map((delta) => ({ type: 'text-delta' as const, id, delta })), { type: 'text-end', id }]; };
  /** A provider-run tool call and its answer: the result as the provider delivers it (an MCP JSON text arrives parsed, an object; WebSearch text stays a string), or a `tool-error` when `error` is true. No `result` leaves the call unanswered. */
  let f = 0;
  const tool = (toolName: string, input: object, result?: unknown, error = false): StreamPart[] => {
    const toolCallId = `f${++f}`;
    const call: StreamPart = { type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input), providerExecuted: true, dynamic: true };
    return result === undefined ? [call] : [call,
      { type: 'tool-result', toolCallId, toolName, result: result as never, isError: error || undefined, dynamic: true }];
  };
  // The context folders answer Claude's own tools; any other source is an MCP server.
  const own = K === 'reports';
  const named = (t: 'search' | 'read' | 'list') => (own ? (t === 'search' ? 'Grep' : 'Read') : `mcp__${K}__${t}`);
  const read = (path: string) => (own ? { file_path: path } : { path });
  const search = () => tool(named('search'), own ? { pattern: 'event sourcing' } : { query: 'event sourcing' }, { matches: [{ path: 'reports/atlas/2026-10/ingest-lock.md', line: 12, text: 'x' }, { path: 'reports/job-hunt/notes.md', line: 3, text: 'y' }], next: null, timedOut: false });
  const READ = read('reports/runbooks/long-running-processes.md');
  const reply = () => block(a, b, c);
  const finish: StreamPart = { type: 'finish', usage: USAGE, finishReason: { unified: 'stop', raw: 'stop' } };
  const body: StreamPart[] =
    fail ? [{ type: 'text-start', id: 't1' }, { type: 'text-delta', id: 't1', delta: 'Fake ' }, { type: 'error', error: new Error('fake mid failure') }]
    : has('FAKE-TOOLS') ? [...search(), ...tool(named('read'), read('reports/atlas/2026-10/ingest-lock.md'), { path: 'reports/atlas/2026-10/ingest-lock.md', text: 'x', from: 1, to: 1, totalLines: 412, next: null }), ...tool('WebSearch', { query: 'Fennel Labs ledger' }, WEB_LINKS), ...reply(), finish]
    : has('FAKE-LONGARG') ? [...tool('WebSearch', { query: last.replace('FAKE-LONGARG', '').trim() }, WEB_LINKS), ...reply(), finish]
    : has('FAKE-LONGHANG') ? [...tool('WebSearch', { query: last.replace('FAKE-LONGHANG', '').trim() }), ...reply(), finish]
    : has('FAKE-LONGERR') ? [{ type: 'error', error: new Error('E'.repeat(400)) }]
    : has('FAKE-HANG') ? [...tool(named('read'), READ), ...reply(), finish]
    : has('FAKE-TOOL-FAIL') ? [...tool(named('read'), READ, own ? 'PreToolUse:Read hook error: JH-FOLDERS The context folders gave an error.' : `MCP server "${K}" tool "read" sent no response or progress for 30s; aborting.`, true), ...reply(), finish]
    : has('FAKE-DENIED') ? [...tool(named('list'), read(''), PERMISSION_DENIED(named('list')), true), ...reply(), finish]
    : has('FAKE-PRETEXT') ? [...block('Let me check your reports.'), ...search(), ...block('FINAL ANSWER TEXT'), finish]
    : has('FAKE-EMPTYBLOCK') ? [...block('A'), ...block(' '), ...block('B'), ...block(''), finish]
    : has('FAKE-WSFIRST') ? [...block(' \n'), ...block('Hi'), finish]
    : has('FAKE-WEBERR') ? [...tool('WebSearch', { query: 'Fennel Labs' }, WEB_ERROR), ...reply(), finish]
    : has('FAKE-STREAMERR') ? [...tool(named('read'), read('reports/atlas/a.md')), { type: 'error', error: new Error('fake mid failure') }]
    : has('FAKE-NOTEXT') ? [...search(), finish]
    : [...reply(), finish];
  const chunks: StreamPart[] = [{ type: 'stream-start', warnings: [] }, ...body];
  // FAKE-HANG waits after its tool call (chunk 1), FAKE-SLOW after the first chunk; abort ends either wait.
  const holdFrom = has('FAKE-HANG') || has('FAKE-LONGHANG') ? 2 : last.includes('FAKE-SLOW') ? 1 : Infinity;
  // One abortable timer before each chunk after the first; abort and cancel() clear it, so nothing outlives the call.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const settle = () => {
    clearTimeout(timer);
    if (onAbort) options.abortSignal?.removeEventListener('abort', onAbort);
  };
  let i = 0;
  const stream = new ReadableStream<StreamPart>({
    pull: (controller) =>
      new Promise<void>((resolve) => {
        const emit = () => {
          settle();
          controller.enqueue(chunks[i++]);
          if (i === chunks.length) controller.close();
          resolve();
        };
        const signal = options.abortSignal;
        if (signal?.aborted) { controller.error(signal.reason); return resolve(); }
        onAbort = () => { settle(); controller.error(signal?.reason); resolve(); };
        signal?.addEventListener('abort', onAbort);
        if (i < holdFrom) emit();
        else timer = setTimeout(emit, 30_000);
      }),
    cancel: settle,
  });
  return { stream };
};

/** The fake's use of the context folders, through the real ones: it looks for lines `Fake-fact: <word of the post> | <text>` and reads the files
 * that hold one. An essay uses them when its question says FAKE-FOLDERS. Null: it looked at nothing, and answers as without folders. */
async function fakeFolders(task: Task, prompt: string, { servers, use }: FolderOpts) {
  const folders = servers.flatMap((s) => s.folders ?? []);
  if (!folders.length || (task === 'applyEssay' && !prompt.includes('FAKE-FOLDERS'))) return null;
  const session = new FolderSession(folders, 8, use);
  const found = await session.search('Fake-fact:').catch(() => null);
  const facts: ResumeFactsCall['facts'] = [];
  const job = (JSON.parse(/<jobs>\n(.*)\n<\/jobs>/.exec(prompt)?.[1] ?? '[]') as { id: string }[])[0]?.id ?? '';
  for (const path of new Set(found?.matches.map((m) => m.path))) {
    const { text } = await session.read(path);
    for (const [line, asks, said] of text.matchAll(/^Fake-fact: (.+?) \| (.+)$/gm)) facts.push({ job, text: said, asks, path, quote: line });
  }
  return task === 'applyEssay' ? { text: `Fake essay from your files: ${facts.map((f) => f.text).join(' ')}`.trim(), aimedAtAi: false } : { facts };
}

/** Deterministic models for JOB_HUNT_AI=fake and tests. A plain model object: production code must not import `ai/test`. */
export function fakeModels(): Models {
  const make = (task: Task) => (o?: ChatModelOpts | FolderOpts): LanguageModel => ({
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doStream: task === 'chat' ? fakeChatStream(o as ChatModelOpts) : () => Promise.reject(new Error('fake model does not stream')),
    doGenerate: async (options) => {
      // `FAKE-SLOW-MATCH` in the post holds its skill match, so an e2e test can see a job wait for it.
      if (task === 'skillMatch' && promptText(options.prompt).includes('FAKE-SLOW-MATCH')) await delay(15_000, undefined, { signal: options.abortSignal });
      // A report's `Fake-hold: <file>` line holds its reading for as long as that file stands.
      const hold = task === 'reportSkills' ? /Fake-hold: ([^"\\]+)/.exec(promptText(options.prompt))?.[1] : undefined;
      while (hold && existsSync(hold)) await delay(20, undefined, { signal: options.abortSignal });
      const own = o && 'use' in o ? await fakeFolders(task, promptText(options.prompt), o) : null;
      return {
        content: [{ type: 'text', text: JSON.stringify(own ? own : task === 'parse' ? fakeParse(promptText(options.prompt)) : task === 'screen' ? fakeScreen(promptText(options.prompt)) : task === 'client' ? fakeClient(promptText(options.prompt)) : task === 'score' ? fakeScore(promptText(options.prompt)) : task === 'learn' ? fakeLearn(promptText(options.prompt)) : task === 'posts' ? fakePosts(promptText(options.prompt)) : task === 'match' ? fakeMatch(promptText(options.prompt)) : task === 'reportSkills' ? fakeReportSkills(promptText(options.prompt)) : task === 'careerRead' ? fakeCareerRead(promptText(options.prompt)) : task === 'careerCompare' ? fakeCareerCompare(promptText(options.prompt)) : task === 'skillMatch' ? fakeSkillMatch(promptText(options.prompt)) : task === 'resumeWording' ? fakeWording(promptText(options.prompt)) : task === 'jobResume' ? fakeJobResume(promptText(options.prompt)) : task === 'resumeAsk' ? fakeResumeAsk(promptText(options.prompt)) : FIXED[task]) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 0, text: 0, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  return { parse: make('parse'), screen: make('screen'), client: make('client'), research: make('research'), pay: make('pay'), score: make('score'), round: make('round'), learn: make('learn'), search: make('search'), match: make('match'), posts: make('posts'), skillList: make('skillList'), skillMatch: make('skillMatch'), reportSkills: make('reportSkills'), careerRead: make('careerRead'), careerCompare: make('careerCompare'), resumeWording: make('resumeWording'), jobResume: make('jobResume'), resumeAsk: make('resumeAsk'), resumeFacts: make('resumeFacts'), formRead: make('formRead'), applyMap: make('applyMap'), applyEssay: () => make('applyEssay')(), chat: make('chat') };
}
