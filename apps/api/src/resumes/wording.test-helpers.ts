import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Career, emptyCareer, type Line, type ResumeWordingCall, type StoredMatch, type WordingDraft } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import { putCareer, readCareer } from '../career/state';
import { openDb, type DbHandle } from '../db/db';
import { jobs, profile, resumeDrafts, skillMatches } from '../db/schema';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { fakes, HOLD } from '../skills/test-helpers';
import { hashOf } from '../skills/state';
import type { Check } from './check';
import type { Rendered } from './print';
import { ResumesService } from './resumes.service';
import { draftRecord } from './wording-draft';
import { WordingService } from './wording.service';

/** The setup the wording specs share: `start` before each test, `stop` after it. */
export const line = (id: string, src: string): Line => ({ id, source: 'resume', status: 'in', onResume: 'yes', src, text: src });
export const LIST_LINE = 'Databases: Postgres, Redis';
export const record = (list = LIST_LINE, summary = 'I build web services.'): Career => ({ ...emptyCareer(), summary: [{ ...line('s1', 'I build web services.'), text: summary }], lists: [{ ...line('l1', LIST_LINE), text: list }] });
export const TEXT = ['Alex Doe', '555-0100 • alex@example.com', 'SUMMARY', 'I build web services.', 'SKILLS', LIST_LINE].join('\n');

export const REPLY_247: ResumeWordingCall = { changes: [{ lineId: 'l1', text: 'Databases: PostgreSQL, Redis', terms: ['PostgreSQL'], reason: 'Your resume says Postgres.' }], homes: [] };
export const MATCH: StoredMatch = {
  items: [{ name: 'PostgreSQL', need: 'required', importance: 'core', options: [{ skill: 'PostgreSQL', match: 'yes', evidence: 'Postgres', listSkill: 'Postgres', proven: true }], similarOk: false, quote: 'PostgreSQL' }],
  mainLanguage: null,
  kindOfWork: null,
};

export let home: string;
export let h: DbHandle;
export let profiles: ProfileService;
export let resumesSvc: ResumesService;
export let svc: WordingService;
export let ai: ReturnType<typeof fakes>;
let check: Check;
let paused: { kind: 'ai_auth'; message: string } | undefined;
let clock: number;
let step: number;
const now = () => (clock += step);
/** Each read of the clock is later than the one before, as a real one can be. */
export const runClock = () => void (step = 1);
export const setCheck = (c: Check) => void (check = c);
export const setPaused = (p: typeof paused) => void (paused = p);
export const setClock = (ms: number) => void (clock = ms);
const print = async (r: Rendered) => ({ pdf: Buffer.from(`%PDF-${r.hash}`), check });
/** Each print's bytes are its own. */
export let printer = vi.fn(print);
/** Prints started from now wait until the returned function is called. */
export const holdPrints = () => {
  let open!: () => void;
  const gate = new Promise<void>((done) => (open = done));
  printer.mockImplementation(async (r) => {
    await gate;
    return print(r);
  });
  return open;
};
export const make = () => new WordingService(h, resumesSvc, { state: () => ({ aiPaused: paused, inFlightAi: 0 }) } as unknown as PipelineService, ai.models, now, profiles);
export const row = () => h.db.select().from(resumeDrafts).get();
export const stored = () => JSON.parse(row()!.draftJson!) as WordingDraft;
export const setRecord = (c: Career) => putCareer(h, { careerJson: JSON.stringify(c), version: readCareer(h).version + 1 });
export const addMatches = (match = MATCH) => {
  for (const n of [1, 2, 3]) {
    const at = new Date(1);
    h.db.insert(jobs).values({ id: n, url: `https://jobs.example/${n}`, urlKey: `k${n}`, status: 'new', statusChangedAt: at, createdAt: at }).run();
    h.db.insert(skillMatches).values({ jobId: n, replyJson: JSON.stringify(match) }).run();
  }
};
/** The run is over when the row stops saying it is finding. */
export const over = () => vi.waitFor(() => expect(row()!.findingAt).toBeNull());
export const called = (n = 1) => vi.waitFor(() => expect(ai.of('resumeWording')).toHaveLength(n));
export const tick = () => new Promise((done) => setTimeout(done, 20));
export const found = async () => {
  await svc.find();
  await over();
  return svc.get();
};
export const hold = () => (ai.plan = () => HOLD);
/** The view, once the draft's print is over: `get` has its hash before that. */
export const ready = async () => {
  const v = await svc.get();
  await resumesSvc.printed(draftRecord(Career.parse(JSON.parse(readCareer(h).careerJson!)), v.draft!).career);
  return v;
};

export async function start(): Promise<void> {
  clock = 7;
  step = 0;
  printer = vi.fn(print);
  home = mkdtempSync(join(tmpdir(), 'jh-wording-'));
  h = await openDb(home);
  h.db.update(profile).set({ resumeText: TEXT, resumeFile: null, applyJson: JSON.stringify({ fullName: 'Alex Doe', phone: '555-0100', email: 'alex@example.com', city: 'Springfield' }) }).where(eq(profile.id, 1)).run();
  putCareer(h, { enabled: true, state: 'done', resumeHash: hashOf(TEXT), careerJson: JSON.stringify(record()) });
  profiles = new ProfileService(h, {} as PipelineService, home);
  resumesSvc = new ResumesService(h, profiles, (r) => printer(r), home, now);
  ai = fakes();
  ai.plan = (task) => (task === 'resumeWording' ? REPLY_247 : HOLD);
  paused = undefined;
  check = { ok: true, pages: 1 };
  svc = make();
}

export function stop(): void {
  svc.onModuleDestroy();
  h.close();
  rmSync(home, { recursive: true, force: true });
}
