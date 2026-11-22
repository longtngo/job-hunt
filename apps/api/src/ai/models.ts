import { createClaudeCode } from 'ai-sdk-provider-claude-code';
import type { LanguageModel } from 'ai';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type Task = 'parse' | 'screen' | 'research' | 'score' | 'round';
export type Models = Record<Task, () => LanguageModel>;

export const TOOLS: Record<Task, string[]> = {
  parse: [],
  screen: [],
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
  return { parse: make('parse'), screen: make('screen'), research: make('research'), score: make('score'), round: make('round') };
}

const FIXED: Record<Task, unknown> = {
  parse: {
    companyName: 'Acme', positionTitle: 'Engineer', location: 'Remote', workMode: 'Remote', salary: null,
    technologies: ['TypeScript'], description: 'Build things.', benefits: [], companyClaims: [], isJobPosting: true,
  },
  screen: { obviousMisfit: false, reason: '' },
  research: { facts: [] },
  score: {
    score: 7, rationale: 'Fake rationale.', strengths: ['Fit'], gaps: [], dealbreakersHit: [],
    breakdown: { skills: 8, level: 7, location: 9, pay: 5, culture: 6 },
  },
  round: { people: [], likelyTopics: ['Systems'], tips: ['Be concise'] },
};

const promptText = (prompt: { content: unknown }[]): string =>
  prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n');
/** The fake parse model's inputs: a `Company: <name>` line in the post text overrides companyName (e2e overflow fixture), a
 * `Title: <title>` line positionTitle (FakeReader gives each link its own, so two links are not the same role), and a `Misfit: <reason>` line is kept in the description, where the fake screen model finds it in the parsed post. */
const COMPANY_LINE = /^Company: (.+)$/m;
const TITLE_LINE = /^Title: (.+)$/m;
const MISFIT_LINE = /^Misfit: (.+)$/m;
/** In the screen prompt the post is JSON, so its description's line break is `\n`: the reason ends at a backslash or quote. */
const MISFIT_IN_POST = /Misfit: ([^"\\\n]+)/;
const fakeParse = (text: string) => {
  const misfit = MISFIT_LINE.exec(text)?.[1].trim();
  return { ...(FIXED.parse as object), companyName: COMPANY_LINE.exec(text)?.[1].trim() ?? 'Acme', positionTitle: TITLE_LINE.exec(text)?.[1].trim() ?? 'Engineer', ...(misfit && { description: `Build things.\nMisfit: ${misfit}` }) };
};
const fakeScreen = (text: string) => {
  const reason = MISFIT_IN_POST.exec(text)?.[1].trim();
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
      content: [{ type: 'text', text: JSON.stringify(task === 'parse' ? fakeParse(promptText(options.prompt)) : task === 'screen' ? fakeScreen(promptText(options.prompt)) : FIXED[task]) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  return { parse: make('parse'), screen: make('screen'), research: make('research'), score: make('score'), round: make('round') };
}
