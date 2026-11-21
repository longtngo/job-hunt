import { createClaudeCode } from 'ai-sdk-provider-claude-code';
import type { LanguageModel } from 'ai';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Task = 'parse' | 'research' | 'score' | 'round';
export type Models = Record<Task, () => LanguageModel>;

export const TOOLS: Record<Task, string[]> = {
  parse: [],
  research: ['WebSearch', 'WebFetch'],
  score: [],
  round: ['WebSearch'],
};

/** One sonnet model per task, run in `<home>/ai-cwd` so the CLI never sees a project. */
export function aiModels(home: string): Models {
  const cwd = join(home, 'ai-cwd');
  mkdirSync(cwd, { recursive: true });
  const provider = createClaudeCode();
  const make = (task: Task) => () =>
    provider('sonnet', { tools: TOOLS[task], cwd, permissionMode: 'bypassPermissions', maxTurns: 12,
      // Only the app's own tools: no user/project MCP servers, and no prompts (resume, LinkedIn text) kept in ~/.claude/projects.
      strictMcpConfig: true, persistSession: false,
    });
  return { parse: make('parse'), research: make('research'), score: make('score'), round: make('round') };
}

const FIXED: Record<Task, unknown> = {
  parse: {
    companyName: 'Acme', positionTitle: 'Engineer', location: 'Remote', workMode: 'Remote', salary: null,
    technologies: ['TypeScript'], description: 'Build things.', benefits: [], companyClaims: [], isOpenPosting: true,
  },
  research: { facts: [] },
  score: { score: 7, rationale: 'Fake rationale.', strengths: ['Fit'], gaps: [], dealbreakersHit: [] },
  round: { people: [], likelyTopics: ['Systems'], tips: ['Be concise'] },
};

/** The fake parse model's one input: a `Company: <name>` line in the post text overrides companyName (e2e overflow fixture). */
const COMPANY_LINE = /^Company: (.+)$/m;
const companyOverride = (prompt: { content: unknown }[]): string | undefined =>
  COMPANY_LINE.exec(prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n'))?.[1].trim();

/** Deterministic models for JOB_HUNT_AI=fake and tests. A plain model object: production code must not import `ai/test`. */
export function fakeModels(): Models {
  const make = (task: Task) => (): LanguageModel => ({
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doStream: () => Promise.reject(new Error('fake model does not stream')),
    doGenerate: async (options) => ({
      content: [{ type: 'text', text: JSON.stringify(task === 'parse' ? { ...(FIXED.parse as object), companyName: companyOverride(options.prompt) ?? 'Acme' } : FIXED[task]) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  return { parse: make('parse'), research: make('research'), score: make('score'), round: make('round') };
}
