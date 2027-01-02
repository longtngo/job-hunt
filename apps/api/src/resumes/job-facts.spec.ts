import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Career, type Job, type JobResumeCall, type ResumeFactsCall, type StoredMatch } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FoldersFor } from '../ai-tools/ai-tools.service';
import { putCareer, readCareer } from '../career/state';
import { FolderSession, type FolderUse } from '../context-folders/context-folders';
import { jobs, profile, resumeDrafts, runs, skillMatches } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import type { PipelineService } from '../pipeline/pipeline.service';
import { hashOf } from '../skills/state';
import { JobResumeService } from './job-resume.service';
import { ai, h, home, line, record, resumesSvc, start, stop, TEXT } from './wording.test-helpers';

const JOB: Job = { id: 'j1', source: 'resume', status: 'in', onResume: 'yes', heads: { resume: { title: 'Engineer', employer: 'Initech', place: '', dates: 'Feb 2021 - May 2024' } }, picks: {}, skills: [], lines: [line('b1', 'Ran 5 servers.'), line('b2', 'Wrote the deploy scripts.'), line('b3', 'Fixed the build.')] };
const JOB_TEXT = TEXT.replace('SKILLS', 'EXPERIENCE\nEngineer\nInitech • Feb 2021 - May 2024\n• Ran 5 servers.\n• Wrote the deploy scripts.\n• Fixed the build.\nSKILLS');
const MATCH: StoredMatch = { items: [], mainLanguage: null, kindOfWork: null };
const MADE: JobResumeCall = { rewords: [], adds: [], moves: [], outs: [], homes: [] };
const FILE = 'notes/work/2026-03-12-queue.md';
const SAID = 'The dispatch batch of 50 minutes was replaced by a queue.';
const TEXT_1 = 'Replaced a 50-minute dispatch batch with a queue.';
const fact = (o: Partial<ResumeFactsCall['facts'][number]> = {}) => ({ job: 'j1', text: TEXT_1, asks: 'event-driven', path: FILE, quote: SAID, ...o });

let svc: JobResumeService;
let clock: number;
let use: FolderUse | undefined;
/** Files the AI reads before it answers. */
let reads: string[];
let facts: ResumeFactsCall['facts'];
let answer: () => Promise<unknown>;
let folders: ReturnType<FoldersFor>;
const now = () => (clock += 1);
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(home, rel)), { recursive: true });
  writeFileSync(join(home, rel), text);
};
beforeEach(async () => {
  await start();
  clock = 1000;
  put(FILE, `# Queue rewrite\n\n${SAID}\nI had written that the dispatch batches became a queue.\nWe replaced one batch with a queue in May.\nMail ops@example.com about it.\n`);
  put('notes/work/other.md', `${SAID}\n`);
  h.db.update(profile).set({ resumeText: JOB_TEXT }).where(eq(profile.id, 1)).run();
  putCareer(h, { resumeHash: hashOf(JOB_TEXT), careerJson: JSON.stringify({ ...record(), jobs: [JOB] }) });
  const at = new Date(1);
  h.db.insert(jobs).values({ id: 10, url: 'https://jobs.example/10', urlKey: 'k10', status: 'new', statusChangedAt: at, createdAt: at }).run();
  h.db.insert(runs).values({ jobId: 10, kind: 'read', state: 'done', createdAt: at, outputJson: JSON.stringify({ companyName: 'Quietloom', positionTitle: 'Staff Engineer', technologies: [], description: 'Build event-driven services.', location: null, workMode: null, salary: null, benefits: [], companyClaims: [] }) }).run();
  h.db.insert(skillMatches).values({ jobId: 10, replyJson: JSON.stringify(MATCH) }).run();
  folders = { servers: [{ key: 'reports', name: 'Context folders', include: [], calls: 8, folders: [{ root: join(home, 'notes'), include: ['work'] }], argv: undefined, tools: [] }], refused: false };
  reads = [FILE];
  facts = [fact()];
  answer = async () => {
    const session = new FolderSession(folders.servers[0].folders!, 8, use);
    for (const r of reads) await session.read(r).catch(() => undefined);
    return { facts };
  };
  ai.plan = (task) => (task === 'resumeFacts' ? answer() : MADE);
  const models = { ...ai.models, resumeFacts: (o?: { use: FolderUse }) => { use = o?.use; return ai.models.resumeFacts(); } };
  svc = new JobResumeService(h, resumesSvc, new JobsService(h, { state: () => ({}) } as never, now), { state: () => ({ aiPaused: undefined, inFlightAi: 0 }) } as unknown as PipelineService, models as never, now, {} as never, () => folders);
});
afterEach(() => {
  svc.onModuleDestroy();
  stop();
});

const looked = async () => {
  await vi.waitFor(async () => {
    const v = await svc.get(10);
    expect([v.state, v.looking]).toEqual(['draft', undefined]);
  });
  return svc.get(10);
};
const made = async () => { await svc.make(10); return looked(); };
const box = async () => (await svc.get(10)).review!.draft!.folders;
const press = async (to: 'yes' | 'no' | null) => {
  const v = await svc.get(10);
  return svc.answerFact(10, v.review!.draft!.folders!.items[0].id, { updatedAt: v.review!.updatedAt!, answer: to });
};
const career = () => Career.parse(JSON.parse(readCareer(h).careerJson!));
const printed = async () => JSON.stringify((await svc.get(10)).review!.doc);

it('a look follows a made resume: its fact waits, and is on nothing until Yes', async () => {
  const v = await made();
  expect(v.review!.draft!.folders).toEqual({ state: 'found', items: [{ id: expect.any(String), job: 'j1', text: TEXT_1, asks: 'event-driven', file: { title: 'Queue rewrite', folder: 'notes/work', day: '2026-03-12' }, answer: null }] });
  expect(career().jobs[0].lines).toHaveLength(3);
  expect(await printed()).not.toContain('50-minute');
});

it('Yes writes one record line, off the general resume, and prints it here; Undo takes both back', async () => {
  await made();
  await press('yes');
  expect(career().jobs[0].lines.at(-1)).toMatchObject({ text: TEXT_1, off: true, source: 'you', status: 'in' });
  expect(await printed()).toContain('50-minute');
  const general = await resumesSvc.jobDoc();
  expect(JSON.stringify(general)).not.toContain('50-minute');
  await press(null);
  expect(career().jobs[0].lines.filter((l) => l.status === 'in')).toHaveLength(3);
  expect(await printed()).not.toContain('50-minute');
  expect((await box())!.items[0]).toMatchObject({ answer: null });
});

it('"Leave it out" writes nothing, and can be taken back', async () => {
  await made();
  const before = readCareer(h).careerJson;
  await press('no');
  expect((await box())!.items[0].answer).toBe('no');
  await press(null);
  expect(readCareer(h).careerJson).toBe(before);
});

it('a press made on an older window is refused, and changes nothing', async () => {
  const v = await made();
  await press('no');
  await expect(svc.answerFact(10, v.review!.draft!.folders!.items[0].id, { updatedAt: v.review!.updatedAt!, answer: 'yes' })).rejects.toThrow('Changed in another window.');
  expect(career().jobs[0].lines).toHaveLength(3);
});

it.each([
  ['a job that is not on the resume', { job: 'j9' }],
  ['a word the post does not have', { asks: 'Kubernetes' }],
  ['a file it did not read, though the quote stands there', { path: 'notes/work/other.md' }],
  ['a quote that is not in the file', { quote: 'The dispatch batch of 50 minutes was dropped for good.' }],
  ['a quote too short to prove anything', { quote: 'dispatch batch', text: 'Ran the dispatch batch.' }],
  ['a figure the quote lacks', { text: 'Replaced a 90-minute dispatch batch with a queue.' }],
  ['a figure in words the quote lacks', { text: 'Replaced the dispatch batch, twice as fast.' }],
  ['a count hidden inside another word of the quote', { text: 'Replaced ten dispatch batches with a queue.', quote: 'I had written that the dispatch batches became a queue.' }],
  ['a second count the quote lacks', { text: 'Replaced one batch and tripled the speed.', quote: 'We replaced one batch with a queue in May.' }],
  ['a line the record has', { text: 'Wrote the deploy scripts' }],
  ['the person\'s own name', { text: 'Alex Doe replaced the dispatch batch with a queue.' }],
  ['a hidden part', { quote: 'Mail [hidden] about it.', text: 'Mailed the team about the queue.' }],
])('a fact is dropped for %s, and the good one beside it stays', async (_, bad) => {
  // Its own words: accepted, it would stand beside the good one.
  facts = [fact({ text: 'Swapped a 50-minute dispatch batch for a queue.', ...bad }), fact()];
  expect((await made()).review!.draft!.folders!.items.map((f) => f.text)).toEqual([TEXT_1]);
});

it('nothing new, and folders that fail, are two different ends; the resume is there in both', async () => {
  facts = [];
  expect((await made()).review!.draft!.folders).toEqual({ state: 'none', items: [] });
  rmSync(join(home, 'notes'), { recursive: true });
  await svc.lookAgain(10);
  expect((await looked()).review!.draft!.folders).toEqual({ state: 'failed', items: [] });
  folders = { servers: [], refused: true };
  await svc.lookAgain(10);
  expect((await looked()).review!.draft!.folders!.state).toBe('failed');
});

it('with the switch off nothing is looked at, and a look is refused', async () => {
  folders = { servers: [], refused: false };
  const v = await made();
  expect([v.folders, v.review!.draft!.folders, ai.of('resumeFacts').length]).toEqual([undefined, undefined, 0]);
  await expect(svc.lookAgain(10)).rejects.toThrow('Switch them on in Settings');
});

it('a look that lands while the draft is worked on keeps that work, and the window can go on saving', async () => {
  let land!: () => void;
  const gate = new Promise<void>((go) => (land = go));
  const first = answer;
  answer = async () => { await gate; return first(); };
  await svc.make(10);
  await vi.waitFor(async () => expect(await svc.get(10)).toMatchObject({ state: 'draft', looking: true }));
  const v = await svc.get(10);
  const edit = (id: string, text: string, updatedAt: number) => svc.put(10, { updatedAt, changes: [{ lineId: id, text, checked: null, status: 'new', ok: false }], answer: null, yes: null });
  const mid = await edit('b2', 'Wrote deploy scripts.', v.review!.updatedAt!);
  land();
  const after = await looked();
  expect(after.review!.draft!.folders!.items).toHaveLength(1);
  expect(after.review!.updatedAt).toBe(mid.review!.updatedAt);
  await svc.put(10, { updatedAt: mid.review!.updatedAt!, changes: [{ lineId: 'b3', text: 'Fixed builds.', checked: null, status: 'new', ok: false }], answer: null, yes: null });
  expect(await printed()).toContain('Wrote deploy scripts.');
  expect((await box())!.items).toHaveLength(1);
});

it('Stop says so and nothing lands after it; an answered fact outlives a new look', async () => {
  await made();
  await press('yes');
  let land!: () => void;
  const gate = new Promise<void>((go) => (land = go));
  const first = answer;
  answer = async () => { await gate; return first(); };
  await svc.lookAgain(10);
  expect((await svc.stopLook(10)).review!.draft!.folders).toMatchObject({ state: 'stopped', items: [{ answer: 'yes' }] });
  land();
  await new Promise((go) => setTimeout(go, 50));
  expect(await box()).toMatchObject({ state: 'stopped', items: [{ answer: 'yes' }] });
  expect(h.db.select().from(resumeDrafts).all()).toHaveLength(1);
});

it('an Undo does not throw away the person\'s own words on the line; once they leave it out there it goes through', async () => {
  await made();
  let v = await press('yes');
  const id = v.review!.draft!.folders!.items[0].change!;
  const edit = async (text: string) => { v = await svc.put(10, { updatedAt: v.review!.updatedAt!, changes: [{ id, text, checked: null, status: 'new', ok: false }], answer: null, yes: null }); };
  await edit('Put a queue where a 50-minute batch was.');
  await expect(press(null)).rejects.toThrow('That line has your words.');
  expect(await printed()).toContain('Put a queue where a 50-minute batch was.');
  await edit('');
  await press(null);
  expect(career().jobs[0].lines.filter((l) => l.status === 'in')).toHaveLength(3);
});

it('an Undo leaves a record line that was changed since', async () => {
  await made();
  await press('yes');
  const c = career();
  const l = c.jobs[0].lines.at(-1)!;
  l.off = undefined;
  putCareer(h, { careerJson: JSON.stringify(c), version: readCareer(h).version + 1 });
  await press(null);
  expect(career().jobs[0].lines.at(-1)).toMatchObject({ text: TEXT_1, status: 'in' });
  expect((await svc.get(10)).review!.draft!.stays).toBe(true);
});
