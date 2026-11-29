import { createClaudeCode } from 'ai-sdk-provider-claude-code';
import type { LanguageModel } from 'ai';
import { TOPICS, type SearchCall } from '@jh/shared';
import type { z } from 'zod';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Task = 'parse' | 'screen' | 'client' | 'research' | 'score' | 'round' | 'learn' | 'search' | 'applyMap' | 'applyEssay';
export type Models = Record<Task, () => LanguageModel>;

export const TOOLS: Record<Task, string[]> = {
  parse: [],
  screen: [],
  client: ['WebSearch', 'WebFetch'],
  research: ['WebSearch', 'WebFetch'],
  score: [],
  round: ['WebSearch'],
  learn: [],
  search: ['WebSearch'],
  applyMap: [],
  applyEssay: [],
};

/** One model per task (haiku for search, which only lists what web search returns; sonnet for the rest), run in `<home>/ai-cwd` so the CLI never sees a project. */
export function aiModels(home: string): Models {
  const cwd = join(home, 'ai-cwd');
  mkdirSync(cwd, { recursive: true });
  const provider = createClaudeCode();
  const make = (task: Task) => () =>
    provider(task === 'search' ? 'haiku' : 'sonnet', { tools: TOOLS[task], cwd, permissionMode: 'bypassPermissions', maxTurns: 12,
      // Only the app's own tools: no user/project MCP servers, and no prompts (resume, LinkedIn text) kept in ~/.claude/projects.
      strictMcpConfig: true, persistSession: false,
    });
  return { parse: make('parse'), screen: make('screen'), client: make('client'), research: make('research'), score: make('score'), round: make('round'), learn: make('learn'), search: make('search'), applyMap: make('applyMap'), applyEssay: make('applyEssay') };
}

const FIXED: Record<Task, unknown> = {
  parse: {
    companyName: 'Acme', positionTitle: 'Engineer', location: 'Remote', workMode: 'Remote', salary: null,
    technologies: ['TypeScript'], description: 'Build things.', benefits: [], companyClaims: [], postedBy: [], employer: null, isJobPosting: true,
  },
  screen: { obviousMisfit: false, reason: '' },
  client: { client: null, poster: null, direct: false, confidence: 'low', how: 'fake: no client line', evidence: [] },
  research: { facts: TOPICS.map((key) => ({ key, value: `Fake ${key}.`, sources: [], asOf: '2026-01', vsPost: 'not_in_post' })) },
  score: {
    score: 7, rationale: 'Fake rationale.', strengths: ['Fit'], gaps: [], dealbreakersHit: [],
    breakdown: { skills: 8, level: 7, location: 9, pay: 5, culture: 6 },
  },
  round: { people: [], likelyTopics: ['Systems'], tips: ['Be concise'] },
  learn: { preferences: [] },
  search: {
    hits: [
      { url: 'https://boards.greenhouse.io/acme/jobs/1', title: 'Senior Engineer', company: 'Acme', location: 'Remote', workMode: 'Remote', salary: null, snippet: 'Fake hit.', postedAt: null },
      { url: 'https://jobs.lever.co/beta/2', title: 'Staff Engineer', company: 'Beta', location: 'Remote', workMode: 'Remote', salary: null, snippet: 'Fake hit.', postedAt: null },
    ],
  } satisfies z.infer<typeof SearchCall>,
  applyMap: { fields: [] },
  applyEssay: { text: 'Fake essay draft.' },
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
/** In the prompts the post is escaped JSON (`\n`, `\u003c`): each pattern takes the rest of a JSON string, and `decoded` reads it back. */
const STR = '((?:[^"\\\\\\n]|\\\\.)+)';
const MISFIT_IN_POST = new RegExp(`Misfit: ${STR}`);
const CLIENT_IN_POST = new RegExp(`Client: ${STR}`);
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
  return {
    ...(FIXED.parse as object), companyName: line(COMPANY_LINE) ?? 'Acme', positionTitle: line(TITLE_LINE) ?? 'Engineer',
    postedBy: via ? [{ name: via, kind: 'aggregator' }] : [], employer: line(EMPLOYER_LINE) ?? null,
    ...((misfit || client) && { description: `Build things.${misfit ? `\nMisfit: ${misfit}` : ''}${client ? `\nClient: ${client}` : ''}` }),
  };
};
/** The fake client search finds the employer only when the post carries a `Client: <name>` line (kept in the parsed description), and
 * names the poster from the chain or a `Poster: <name>` line. */
const fakeClient = (text: string) => {
  const client = decoded(CLIENT_IN_POST, text);
  return client ? { ...(FIXED.client as object), client, poster: decoded(POSTER_IN_POST, text) ?? decoded(POSTER_LINE_IN_POST, text) ?? null, confidence: 'high', how: 'fake' } : FIXED.client;
};
/** The fake score gives one adjustment (pay -1) from the first learned preference sent (`"id":"p<n>"` in the prompt), so the learned line and its opt-out run end to end. */
const fakeScore = (text: string) => {
  const id = /"id":"(p\d+)"/.exec(text)?.[1];
  return id ? { ...(FIXED.score as object), adjustments: [{ criterion: 'pay', delta: -1, preferenceId: id, because: 'fake' }] } : FIXED.score;
};
const fakeScreen = (text: string) => {
  const reason = decoded(MISFIT_IN_POST, text);
  return reason ? { obviousMisfit: true, reason } : FIXED.screen;
};

/** Deterministic models for JOB_HUNT_AI=fake and tests. A plain model object: production code must not import `ai/test`. */
export function fakeModels(): Models {
  const make = (task: Task) => (): LanguageModel => ({
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doStream: () => Promise.reject(new Error('fake model does not stream')),
    doGenerate: async (options) => ({
      content: [{ type: 'text', text: JSON.stringify(task === 'parse' ? fakeParse(promptText(options.prompt)) : task === 'screen' ? fakeScreen(promptText(options.prompt)) : task === 'client' ? fakeClient(promptText(options.prompt)) : task === 'score' ? fakeScore(promptText(options.prompt)) : FIXED[task]) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  return { parse: make('parse'), screen: make('screen'), client: make('client'), research: make('research'), score: make('score'), round: make('round'), learn: make('learn'), search: make('search'), applyMap: make('applyMap'), applyEssay: make('applyEssay') };
}
