import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ListSkill, SkillsPatch } from '@jh/shared';
import { jobs, profile, skillMatches } from '../db/schema';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { SkillsView } from './skills-view';
import { SkillsService } from './skills.service';
import { putList } from './state';
import { fakes, PARSE, skill } from './test-helpers';

// A skill turned off stays off in later matches, however the post spells it.
let f: Fixture;
let ai: ReturnType<typeof fakes>;
let svc: SkillsService;
let view: SkillsView;
const pipe = { state: () => ({ inFlightAi: 0 }), onRunEnded: () => undefined, onAiResumed: () => undefined, authEpoch: 0 } as unknown as PipelineService;

beforeEach(async () => {
  f = await makeFixture();
  ai = fakes();
  f.handle.db.update(profile).set({ resumeText: 'Ran PostgreSQL in production.' }).run();
  putList(f.handle, { mode: 'off' });
  svc = new SkillsService(f.handle, pipe, ai.models, () => f.clock.t, new ProfileService(f.handle, {} as never, f.home), f.svc);
  svc.onModuleInit();
  view = new SkillsView(f.handle, f.svc, svc, pipe, () => f.clock.t);
});
afterEach(() => {
  svc.onModuleDestroy();
  f.cleanup();
});

/** Answers as the prompt says: by meaning; listSkill only when `through` is in SKILL LIST, else null ("only the resume's text shows it"). */
function plan(list: ListSkill[], post: string, through: string) {
  ai.plan = (task, prompt) => {
    if (task === 'skillList') return { skills: list };
    const names = prompt.slice(prompt.lastIndexOf('SKILL LIST'));
    const listSkill = names.includes(`"${through}"`) ? through : null;
    return { items: [{ name: post, need: 'required', importance: 'core', similarOk: false, quote: post,
      options: [{ skill: post, match: 'yes', evidence: 'PostgreSQL', listSkill }] }], mainLanguage: null, kindOfWork: null };
  };
}
const now = (name: string, o: Partial<ListSkill> = {}) => skill(name, { lastYear: new Date(f.clock.t).getFullYear(), ...o });
let n = 0;
const job = () => {
  const at = new Date(f.clock.t);
  const url = `https://a.com/o/${++n}`;
  const { id } = f.handle.db.insert(jobs).values({ url, urlKey: url, status: 'ingested', statusChangedAt: at, createdAt: at }).returning({ id: jobs.id }).get();
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: PARSE });
  return id;
};
const matched = async (id: number) => {
  svc.queue(id);
  await vi.waitFor(() => expect(f.handle.db.select().from(skillMatches).where(eq(skillMatches.jobId, id)).get()?.state).toBe('done'));
  return view.job(id).result!;
};
const off = (name: string): NonNullable<SkillsPatch['edits']> => [[name, { counts: 'never' }]];
/** A job matched before the skill is turned off, and one matched after. */
async function beforeAndAfter(edits: NonNullable<SkillsPatch['edits']>) {
  svc.setMode('on');
  const a = job();
  expect((await matched(a)).score).toBe(10);
  view.put({ edits });
  return [view.job(a).result!.score, (await matched(job())).score];
}

it.each(['PostgreSQL', 'Postgres'])('a skill turned off, post says %s', async (post) => {
  plan([now('PostgreSQL'), now('Beta')], post, 'PostgreSQL');
  expect(await beforeAndAfter(off('PostgreSQL'))).toEqual([0, 0]);
});

it('a platform turned off behind another skill', async () => {
  plan([skill('AWS'), skill('Lambda', { platform: 'AWS' })], 'AWS Lambda functions', 'Lambda');
  expect(await beforeAndAfter(off('AWS'))).toEqual([0, 0]);
});

it('a skill added by the user and then turned off', async () => {
  plan([now('Beta')], 'Postgres', 'PostgreSQL');
  view.put({ edits: [['PostgreSQL', { kind: 'tool' }]] });
  expect(await beforeAndAfter([['PostgreSQL', { kind: 'tool', counts: 'never' }]])).toEqual([0, 0]);
});
