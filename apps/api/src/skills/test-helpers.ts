import { type ListSkill, type ParseOutput, type SkillMatchCall } from '@jh/shared';
import { MockLanguageModelV4 } from 'ai/test';
import { fakeModels, type Models } from '../ai/models';

export const skill = (name: string, o: Partial<ListSkill> = {}): ListSkill => ({ name, kind: 'tool', lastYear: null, platform: null, from: 'list', evidence: '', ...o });
export const LIST = { skills: [skill('Alpha'), skill('Beta')] };
export const option = (name: string, evidence = '') => ({ skill: name, match: 'yes' as const, evidence, listSkill: null });
export const REPLY: SkillMatchCall = {
  items: [{ name: 'Alpha', need: 'required', importance: 'core', options: [option('Alpha', 'built widgets')], similarOk: false, quote: 'Alpha' }],
  mainLanguage: null,
  kindOfWork: null,
};
export const PARSE: ParseOutput = {
  companyName: 'Initech', positionTitle: 'Widget Engineer', location: null, workMode: 'Remote', salary: null, technologies: ['Alpha'],
  description: 'summary words', benefits: [], companyClaims: [], postedBy: [], employer: null,
};

export type Task = 'skillList' | 'skillMatch' | 'reportSkills' | 'careerRead' | 'careerCompare' | 'resumeWording' | 'jobResume' | 'resumeAsk' | 'resumeFacts';
export interface Call { task: Task; prompt: string; signal: AbortSignal; reply(o: unknown): void; fail(e: unknown): void }
/** Every call is recorded; `plan` answers it at once (an Error throws), or returns HOLD to leave it for the test. */
export const HOLD = Symbol('hold');
export function fakes() {
  const calls: Call[] = [];
  const ai = {
    calls,
    plan: (task: Task, _prompt: string): unknown => (task === 'skillList' ? LIST : REPLY),
    of: (task: Task) => calls.filter((c) => c.task === task),
    models: null as unknown as Models,
  };
  const model = (task: Task) => () =>
    new MockLanguageModelV4({
      modelId: 'scripted',
      doGenerate: async (opts) => {
        const prompt = opts.prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as { text?: string }[]) : [])).map((c) => c.text ?? '').join('\n');
        const o = await new Promise<unknown>((reply, reject) => {
          calls.push({ task, prompt, signal: opts.abortSignal!, reply, fail: reject });
          const now = ai.plan(task, prompt);
          if (now instanceof Error) reject(now);
          else if (now !== HOLD) reply(now);
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(o) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
          warnings: [],
        };
      },
    });
  ai.models = { ...fakeModels(), skillList: model('skillList'), resumeFacts: model('resumeFacts'), skillMatch: model('skillMatch'), reportSkills: model('reportSkills'), careerRead: model('careerRead'), careerCompare: model('careerCompare'), resumeWording: model('resumeWording'), jobResume: model('jobResume'), resumeAsk: model('resumeAsk') };
  return ai;
}
