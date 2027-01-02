import { type Career, type Job, type JobResumeCall, type JobResumePut, type ReviewDraft, type StoredMatch, type WordingDraft } from '@jh/shared';
import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putCareer, readCareer } from '../career/state';
import { jobs, profile, resumeDrafts, runs, skillMatches } from '../db/schema';
import { JobsService } from '../jobs/jobs.service';
import type { PipelineService } from '../pipeline/pipeline.service';
import { SkillsView } from '../skills/skills-view';
import { hashOf, putList, readSettings } from '../skills/state';
import { JobResumeService } from './job-resume.service';
import { ai, h, line, record, resumesSvc, start, stop, TEXT } from './wording.test-helpers';

const JOB: Job = { id: 'j1', source: 'resume', status: 'in', onResume: 'yes', heads: { resume: { title: 'Engineer', employer: 'Initech', place: '', dates: 'Feb 2021 - May 2024' } }, picks: {}, skills: [], lines: [line('b1', 'Ran 5 servers.'), line('b2', 'Wrote the deploy scripts.')] };
const SUMMARY = 'I look after 5 servers.';
const CAREER: Career = { ...record(undefined, SUMMARY), next: 20, jobs: [JOB] };
const JOB_TEXT = TEXT.replace('SKILLS', 'EXPERIENCE\nEngineer\nInitech • Feb 2021 - May 2024\n• Ran 5 servers.\n• Wrote the deploy scripts.\nSKILLS');
const option = (skill: string, match: 'yes' | 'no', evidence = '') => ({ skill, match, evidence, listSkill: null, proven: false });
const item = (name: string, ...options: ReturnType<typeof option>[]) => ({ name, need: 'required' as const, importance: 'core' as const, options, similarOk: false, quote: name });
const MATCH: StoredMatch = { items: [item('Kafka', option('Kafka', 'no')), item('A cloud', option('AWS', 'no'), option('GCP', 'no'))], mainLanguage: null, kindOfWork: null };
const AI_LINE = 'Wrote the deploy scripts for 5 servers.';
const REPLY: JobResumeCall = { rewords: [], adds: [], moves: [], outs: [], homes: [{ term: 'Kafka', lineId: 'l1' }] };

let svc: JobResumeService;
let clock: number;
const now = () => (clock += 1);

beforeEach(async () => {
  await start();
  clock = 1000;
  h.db.update(profile).set({ resumeText: JOB_TEXT }).where(eq(profile.id, 1)).run();
  putCareer(h, { resumeHash: hashOf(JOB_TEXT), careerJson: JSON.stringify(CAREER) });
  for (const id of [10, 11, 12]) {
    const at = new Date(1);
    h.db.insert(jobs).values({ id, url: `https://jobs.example/${id}`, urlKey: `k${id}`, status: 'new', statusChangedAt: at, createdAt: at }).run();
    h.db.insert(runs).values({ jobId: id, kind: 'read', state: 'done', createdAt: at, outputJson: JSON.stringify({ companyName: 'Quietloom', positionTitle: 'Engineer', technologies: ['Kafka'], description: 'Build services.', location: null, workMode: null, salary: null, benefits: [], companyClaims: [] }) }).run();
    h.db.insert(skillMatches).values({ jobId: id, replyJson: JSON.stringify(MATCH) }).run();
  }
  ai.plan = () => REPLY;
  const pipeline = { state: () => ({ aiPaused: undefined, inFlightAi: 0 }) } as unknown as PipelineService;
  const jobsSvc = new JobsService(h, { state: () => ({}) } as never, now);
  const skills = new SkillsView(h, jobsSvc, { held: () => false } as never, pipeline, now);
  svc = new JobResumeService(h, resumesSvc, jobsSvc, pipeline, ai.models, now, skills, () => ({ servers: [], refused: false }));
});
afterEach(() => {
  svc.onModuleDestroy();
  stop();
});

const made = async (jobId = 10) => {
  await svc.make(jobId);
  await vi.waitFor(() => expect(h.db.select().from(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).get()!.findingAt).toBeNull());
  return svc.get(jobId);
};
const draftOf = async (jobId = 10) => (await svc.get(jobId)).review!.draft!;
const stored = (jobId = 10) => JSON.parse(h.db.select().from(resumeDrafts).where(eq(resumeDrafts.jobId, jobId)).get()!.draftJson!) as WordingDraft;
const career = () => JSON.parse(readCareer(h).careerJson!) as Career;
const edits = () => readSettings(h).edits;
const keptOff = () => JSON.parse(h.db.select().from(resumeDrafts).where(isNull(resumeDrafts.jobId)).get()?.dismissedJson ?? '[]') as string[];
const carry = (d: ReviewDraft, over: Record<string, Partial<JobResumePut['changes'][number]>> = {}) =>
  d.changes.map((c) => ({ id: c.id, text: c.text, checked: c.checked, status: c.status, ok: false, ...over[c.id] }));
const put = async (more: Partial<JobResumePut> & { over?: Record<string, Partial<JobResumePut['changes'][number]>> } = {}, jobId = 10) => {
  const { review } = await svc.get(jobId);
  const { over, changes = [], ...rest } = more;
  return svc.put(jobId, { updatedAt: review!.updatedAt!, changes: [...carry(review!.draft!, over), ...changes], answer: null, yes: null, ...rest });
};
const typeOn = (lineId: string, text: string) => ({ lineId, text, checked: null, status: 'new' as const, ok: false });
const used = (job = 'j1', note = 'Ran Kafka for the billing team.') => ({ used: true as const, job, note });
const answer = (term: string, was: NonNullable<JobResumePut['answer']>['was'], now: NonNullable<JobResumePut['answer']>['now'], jobId = 10) => put({ answer: { term, was, now } }, jobId);
const snapshot = () => [career(), edits(), stored()];

describe('a job resume\'s save: + and x (design 6.3)', () => {
  it('+ writes My skills, the note off the general resume, the home line and an added line; Undo takes each back', async () => {
    await made();
    const before = snapshot();
    const v = await answer('Kafka', null, used());
    expect(edits()).toEqual({ kafka: { name: 'Kafka', kind: 'tool', counts: 'always' } });
    expect(career().jobs[0].lines.at(-1)).toMatchObject({ id: 'c20', text: 'Ran Kafka for the billing team.', off: true, status: 'in' });
    expect(v.review!.draft!.changes.map((c) => [c.kind, c.lineId, c.plus, c.text, c.facts, c.ask])).toEqual([
      ['added', 'l1', ['Kafka'], 'Databases: Postgres, Redis', undefined, undefined],
      ['added', null, [], 'Ran Kafka for the billing team.', [{ id: 'c20', text: 'Ran Kafka for the billing team.' }], undefined],
    ]);
    expect(JSON.stringify(v.review!.doc)).toContain('Databases: Postgres, Redis, Kafka');
    await answer('Kafka', used(), null);
    expect([edits(), career().jobs[0].lines.at(-1)!.status, stored().changes, stored().missing]).toEqual([{}, 'removed', [], (before[2] as WordingDraft).missing]);
  });

  it('Undo of + asks about a line a request wrote with the skill meanwhile, and keeps that line\'s own question (backlog 250)', async () => {
    await made();
    await answer('Kafka', null, used());
    ai.plan = () => ({ rewords: [{ lineId: 'b2', text: 'Led the Kafka deploy scripts.' }], adds: [], moves: [], outs: [], backs: [], no: 'none' }) as never;
    await svc.ask(10, { updatedAt: (await svc.get(10)).review!.updatedAt!, text: 'Name Kafka' });
    const words = async () => (await draftOf()).changes.find((c) => c.lineId === 'b2')!.ask?.words;
    expect(await words()).toEqual(['Led']);
    await answer('Kafka', used(), null);
    expect(await words()).toEqual(['Led', 'Kafka']);
  });
  it('Undo of + asks also when other words were typed over that line, and the new version is taken again (backlog 250)', async () => {
    await made();
    await answer('Kafka', null, used());
    ai.plan = () => ({ rewords: [{ lineId: 'b2', text: 'Wrote the Kafka deploy scripts.' }], adds: [], moves: [], outs: [], backs: [], no: 'none' }) as never;
    await svc.ask(10, { updatedAt: (await svc.get(10)).review!.updatedAt!, text: 'Name Kafka' });
    const b2 = async () => (await draftOf()).changes.find((c) => c.lineId === 'b2')!;
    const { id, ai: words } = await b2();
    await put({ over: { [id]: { text: 'Wrote scripts.', typed: true } } });
    await answer('Kafka', used(), null);
    await put({ over: { [id]: { text: words } } });
    expect((await b2()).ask).toEqual({ words: ['Kafka'], ok: false });
  });
  it('words a Yes confirmed are not a request\'s to change, also after a later edit is put back (backlog 250)', async () => {
    ai.plan = () => ({ ...REPLY, adds: [{ under: 'summary', after: null, facts: ['b1'], text: 'Ran 5 servers well', reason: '' }] });
    await made();
    const line = async () => (await draftOf()).changes.find((c) => c.lineId === null)!;
    const { id } = await line();
    await put({ over: { [id]: { text: 'Ran 7 servers well', typed: true } } });
    await put({ yes: { id, also: [] } });
    await put({ over: { [id]: { text: 'Ran 8 servers well', typed: true } } });
    const { before } = await line();
    await put({ over: { [id]: { text: before!.text, status: before!.status } } });
    expect((await line()).text).toBe('Ran 7 servers well');
    ai.plan = () => ({ rewords: [{ lineId: id, text: 'Ran 7 servers' }], adds: [], moves: [], outs: [], backs: [], no: 'none' }) as never;
    expect((await svc.ask(10, { updatedAt: (await svc.get(10)).review!.updatedAt!, text: 'Shorten it' })).said).toBe('That line has your words. Undo them first.');
  });

  it.each([
    ['a waiting draft', false],
    ['a reopened approved copy', true],
  ])('a + note a new resume now holds prints once on %s, and its term stays answered', async (_, approved) => {
    const note = 'Ran Kafka for the billing team.';
    await made();
    await answer('Kafka', null, used());
    if (approved) {
      const r = (await svc.get(10)).review!;
      await svc.approve(10, { updatedAt: r.updatedAt!, hash: r.hash! });
    }
    // The new file holds the line, so the read puts it back on the general resume.
    const text = JOB_TEXT.replace('• Wrote the deploy scripts.', `• Wrote the deploy scripts.\n• ${note}`);
    h.db.update(profile).set({ resumeText: text }).where(eq(profile.id, 1)).run();
    const read = career();
    delete read.jobs[0].lines.at(-1)!.off;
    putCareer(h, { resumeHash: hashOf(text), careerJson: JSON.stringify(read), version: readCareer(h).version + 1 });
    if (approved) await svc.reopen(10);
    const { doc, draft } = (await svc.get(10)).review!;
    expect(doc!.sections.flatMap((s) => s.blocks).filter((b) => 'text' in b && b.text === note)).toHaveLength(1);
    expect(draft!.changes.map((c) => c.lineId)).toEqual(['l1']);
    expect(draft!.missing.find((m) => m.term === 'Kafka')!.answer).toMatchObject({ used: true });
  });

  it.each([
    ['only by a full stop', 'Ran Kafka for the billing team', ['l1']],
    ['in words', 'Ran Kafka for two billing teams.', ['l1', 'c20']],
  ])('a + note the person changed %s, its line now printed by a new resume, prints once and as theirs', async (_, typed, lines) => {
    const note = 'Ran Kafka for the billing team.';
    await made();
    const added = (await answer('Kafka', null, used())).review!.draft!.changes.at(-1)!.id;
    await put({ over: { [added]: { text: typed } } });
    const text = JOB_TEXT.replace('• Wrote the deploy scripts.', `• Wrote the deploy scripts.\n• ${note}`);
    h.db.update(profile).set({ resumeText: text }).where(eq(profile.id, 1)).run();
    const read = career();
    delete read.jobs[0].lines.at(-1)!.off;
    putCareer(h, { resumeHash: hashOf(text), careerJson: JSON.stringify(read), version: readCareer(h).version + 1 });
    const { doc, draft } = (await svc.get(10)).review!;
    const printed = doc!.sections.flatMap((s) => s.blocks).flatMap((b) => ('text' in b && b.text.includes('billing') ? [b.text] : []));
    expect(printed).toEqual([lines.length > 1 ? typed : note]);
    expect(draft!.changes.map((c) => c.lineId)).toEqual(lines);
  });

  it('a failed last write leaves the record, My skills and the draft as they were (J10)', async () => {
    await made();
    const before = snapshot();
    h.sqlite.exec("CREATE TRIGGER no_draft BEFORE INSERT ON resume_drafts BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await expect(answer('Kafka', null, used())).rejects.toThrow('disk full');
    expect(snapshot()).toEqual(before);
  });

  it('+ counts a skill My skills had switched off, and Undo switches it off again', async () => {
    const off = { kafka: { name: 'Kafka', kind: 'tool' as const, counts: 'never' as const } };
    putList(h, { editsJson: JSON.stringify(off) });
    await made();
    await answer('Kafka', null, used());
    expect(edits()!['kafka'].counts).toBe('always');
    await answer('Kafka', used(), null);
    expect(edits()).toEqual(off);
  });

  it('an x taken back on a reopened copy is an edit, so leaving does not drop it', async () => {
    await made(11);
    await answer('Kafka', null, { used: false }, 11);
    await made(10);
    const r = (await svc.get(10)).review!;
    await svc.approve(10, { updatedAt: r.updatedAt!, hash: r.hash! });
    expect((await svc.reopen(10)).edited).toBe(false);
    expect((await answer('Kafka', { used: false }, null)).edited).toBe(true);
  });

  it('Undo leaves a skill and a record line changed since', async () => {
    await made();
    await answer('Kafka', null, used());
    putList(h, { editsJson: JSON.stringify({ kafka: { name: 'Kafka', kind: 'tool', counts: 'half' } }) });
    const c = career();
    c.jobs[0].lines.at(-1)!.text = 'Ran Kafka for two teams.';
    putCareer(h, { careerJson: JSON.stringify(c), version: readCareer(h).version + 1 });
    await answer('Kafka', used(), null);
    expect([edits()!['kafka'].counts, career().jobs[0].lines.at(-1)!.status]).toEqual(['half', 'in']);
  });

  it('a second job\'s + of a counted skill writes none; its own Undo still works after the first job\'s (two jobs)', async () => {
    await made(10);
    await made(11);
    await answer('Kafka', null, used(), 10);
    await answer('Kafka', null, used('j1', ''), 11);
    expect([Object.keys(edits()!), stored(11).missing[0].wrote]).toEqual([['kafka'], {}]);
    await answer('Kafka', used(), null, 10);
    // The second job keeps its words; the skill went with the Undo of who wrote it.
    expect([edits(), stored(11).changes.map((c) => c.plus)]).toEqual([{}, [['Kafka']]]);
  });

  it('with options only the one picked is written, and Undo asks under the item\'s name again', async () => {
    await made();
    await expect(answer('A cloud', null, used('j1', 'Ran A cloud.'))).rejects.toThrow('Pick which one');
    await expect(answer('A cloud', null, { ...used(), skill: 'Azure' })).rejects.toThrow('Pick which one');
    await answer('A cloud', null, { ...used('j1', 'Ran AWS for billing.'), skill: 'AWS' });
    expect([Object.keys(edits()!), stored().missing[1].term, stored().changes[0].terms]).toEqual([['aws'], 'AWS', ['AWS']]);
    await answer('AWS', used('j1', 'Ran AWS for billing.'), null);
    expect(stored().missing[1]).toMatchObject({ term: 'A cloud', answer: null });
  });

  it('a + is refused where its name has a card of its own, or is too long for My skills', async () => {
    const long = `Kafka ${'and more '.repeat(10)}`.trim();
    h.db.update(skillMatches).set({ replyJson: JSON.stringify({ ...MATCH, items: [item('AWS', option('AWS', 'no')), item(long, option(long, 'no')), MATCH.items[1]] }) }).run();
    await made();
    await expect(answer('A cloud', null, { ...used(), skill: 'AWS' })).rejects.toThrow('AWS is asked on its own card.');
    await expect(answer(long, null, used())).rejects.toThrow('too long for My skills');
    expect([edits() ?? {}, career(), stored().changes]).toEqual([{}, CAREER, []]);
  });

  it('a term of My skills put on by code, a number in its name, is not asked about on a save', async () => {
    putList(h, { editsJson: JSON.stringify({ 'iso 27001': { name: 'ISO 27001', kind: 'practice', counts: 'always' } }) });
    h.db.update(skillMatches).set({ replyJson: JSON.stringify({ ...MATCH, items: [item('ISO 27001', option('ISO 27001', 'yes'))] }) }).run();
    ai.plan = () => ({ ...REPLY, homes: [{ term: 'ISO 27001', lineId: 'l1' }] });
    await made();
    expect(stored().changes).toMatchObject([{ ai: 'Databases: Postgres, Redis, ISO 27001' }]);
    await put();
    expect(stored().changes[0].ask).toBeUndefined();
  });

  it('x is asked by no other job, an earlier x is shown with Undo, and only that Undo forgets it (J11)', async () => {
    await made(10);
    await made(11);
    const rows = async (jobId: number) => (await draftOf(jobId)).missing.map((m) => [m.term, m.answer]);
    await answer('A cloud', null, { used: false }, 10);
    expect(keptOff().sort()).toEqual(['a cloud', 'aws', 'gcp']);
    expect([await rows(10), await rows(11), stored(10).missing[1].answer]).toEqual([expect.arrayContaining([['A cloud', { used: false }]]), expect.arrayContaining([['A cloud', { used: false }]]), null]);
    // Made after the x: the post's term is not in the draft, and is still shown.
    await made(12);
    expect([stored(12).missing.map((m) => m.term), await rows(12)]).toEqual([['Kafka'], [['Kafka', null], ['A cloud', { used: false }]]]);
    // Another job's + and its Undo forget nothing.
    await answer('Kafka', null, used(), 11);
    expect(keptOff()).toHaveLength(3);
    await answer('A cloud', { used: false }, null, 12);
    expect([keptOff(), await rows(12)]).toEqual([[], [['Kafka', null], ['A cloud', null]]]);
  });

  it('a window that is behind cannot take back what another did (409)', async () => {
    await made();
    await answer('Kafka', null, { used: false });
    await expect(answer('Kafka', null, used())).rejects.toThrow('Changed in another window.');
    await expect(svc.put(10, { updatedAt: 1, changes: [], answer: null, yes: null })).rejects.toThrow('Changed in another window.');
    expect(edits() ?? {}).toEqual({});
  });
});

describe('a job resume\'s save: lines', () => {
  it('a line with no change takes one: typed words are asked about, never dropped; left as it was, it is none', async () => {
    await made();
    await put({ changes: [typeOn('b2', 'Wrote the deploy scripts.')] });
    expect(stored().changes).toEqual([]);
    await put({ changes: [typeOn('b1', 'Ran over 5 servers.')] });
    expect(stored().changes[0].ask!.words).toEqual(['over 5']);
    await put({ over: { [stored().changes[0].id]: { text: 'Ran 5 servers.' } } });
    await put({ changes: [typeOn('b2', 'Led the deploy scripts.')] });
    expect(stored().changes).toMatchObject([{ lineId: 'b2', old: 'Wrote the deploy scripts.', text: 'Led the deploy scripts.', ask: { words: ['Led'], ok: false }, before: { text: 'Wrote the deploy scripts.', status: 'new' } }]);
    const id = stored().changes[0].id;
    await put({ over: { [id]: { ok: true } } });
    expect(stored().changes[0]).toMatchObject({ ask: { words: ['Led'], ok: true } });
    expect(stored().changes[0].before).toBeUndefined();
  });

  it('cleared, a line is left out, and a cleared added line is taken out with its words kept', async () => {
    await made();
    await answer('Kafka', null, used());
    const [list, note] = stored().changes;
    await put({ over: { [list.id]: { text: '' }, [note.id]: { text: '' } }, changes: [typeOn('b2', '')] });
    const v = await svc.get(10);
    expect(v.review!.draft!.changes.map((c) => [c.lineId, c.status, c.text, c.plus])).toEqual([['l1', 'new', '', []], [null, 'old', 'Ran Kafka for the billing team.', []], ['b2', 'new', '', []]]);
    const doc = JSON.stringify(v.review!.doc);
    expect([doc.includes('Kafka'), doc.includes('deploy'), v.review!.gaps.length]).toEqual([false, false, 2]);
  });

  it('the AI\'s words keep the questions they were made with after other words were typed over them', async () => {
    ai.plan = () => ({ ...REPLY, rewords: [{ lineId: 'b2', text: 'Led the deploy scripts.', terms: [], reason: '' }] });
    await made();
    const [{ id }] = stored().changes;
    await put({ over: { [id]: { text: 'Kept the deploy scripts.' } } });
    expect(stored().changes[0].ask).toBeUndefined();
    await put({ over: { [id]: { text: 'Led the deploy scripts.' } } });
    expect(stored().changes[0].ask).toEqual({ words: ['Led'], ok: false });
  });
});

describe('a job resume\'s save: "Yes, add it to my record" (J17)', () => {
  const asked = async (text = 'Ran 8 servers.') => {
    await made();
    await put({ changes: [typeOn('b1', text)] });
    return (await draftOf()).changes.at(-1)!;
  };
  const yes = (id: string, more: { record?: string; also?: string[] } = {}) => put({ yes: { id, also: [], ...more } });

  it('swaps the figure in the fact, the ticked line and this draft, and the AI\'s words do not bring the old one back', async () => {
    ai.plan = () => ({ ...REPLY, rewords: [{ lineId: 'b1', text: 'Ran 5 servers as well.', terms: [], reason: '' }] });
    await made();
    const [{ id }] = stored().changes;
    await put({ over: { [id]: { text: 'Ran 8 servers as well.' } } });
    const c = (await draftOf()).changes[0];
    expect(c.ask!.figure).toEqual({ fact: 'Ran 5 servers.', now: 'Ran 8 servers.', edit: false, also: [{ lineId: 's1', text: SUMMARY, now: 'I look after 8 servers.', same: true }] });
    await expect(svc.approve(10, { updatedAt: 1, hash: '' })).rejects.toThrow();
    await expect(yes(c.id, { also: ['b2'] })).rejects.toThrow('It changed.');
    await yes(c.id, { also: ['s1'] });
    expect([career().jobs[0].lines[0].text, career().summary[0].text]).toEqual(['Ran 8 servers.', 'I look after 8 servers.']);
    expect(stored().changes[0]).toMatchObject({ old: 'Ran 8 servers.', ai: 'Ran 8 servers as well.', text: 'Ran 8 servers as well.' });
    expect(stored().changes[0].ask).toBeUndefined();
    await put({ over: { [id]: { text: stored().changes[0].ai } } });
    expect((await svc.get(10)).review!.draft!.changes[0]).toMatchObject({ text: 'Ran 8 servers as well.' });
  });

  it('where it is not one for one, takes the line the person corrected, and only if it holds the new figure', async () => {
    const c = await asked('Ran 8 servers in 2 hours.');
    expect(c.ask!.figure).toMatchObject({ edit: true });
    await expect(yes(c.id)).rejects.toThrow('Correct the line');
    await expect(yes(c.id, { record: 'Ran 9 servers in 2 hours.' })).rejects.toThrow('must hold');
    expect(career()).toEqual(CAREER);
    await yes(c.id, { record: 'Ran 8 servers in 2 hours.' });
    expect([career().jobs[0].lines[0].text, stored().changes[0].old, stored().changes[0].ask]).toEqual(['Ran 8 servers in 2 hours.', 'Ran 8 servers in 2 hours.', undefined]);
  });

  it('a figure only added goes on a new line off the general resume, named in the change\'s facts', async () => {
    const c = await asked('Ran 5 servers in 3 sites.');
    expect(c.ask!.figure).toEqual({ added: true });
    await yes(c.id);
    expect(career().jobs[0].lines).toMatchObject([{ text: 'Ran 5 servers.' }, {}, { id: 'c20', text: 'Ran 5 servers in 3 sites.', off: true }]);
    expect(stored().changes[0].facts).toEqual([{ id: 'b1', text: 'Ran 5 servers.' }, { id: 'c20', text: 'Ran 5 servers in 3 sites.' }]);
    expect((await draftOf()).changes[0].ask).toBeUndefined();
  });

  it('"Put the old line back" returns to the words typed before the question opened', async () => {
    await made();
    await put({ changes: [typeOn('b1', 'Ran the 5 servers.')] });
    const [{ id }] = stored().changes;
    await put({ over: { [id]: { text: 'Ran the 8 servers.' } } });
    await put({ over: { [id]: { text: 'Ran the 9 servers.' } } });
    expect(stored().changes[0].before).toEqual({ text: 'Ran the 5 servers.', status: 'new' });
    await put({ over: { [id]: stored().changes[0].before! } });
    expect(stored().changes[0]).toMatchObject({ text: 'Ran the 5 servers.' });
    expect(stored().changes[0].before).toBeUndefined();
  });

  it('a figure of a fact the change already has is replaced there, not written a second time', async () => {
    await made();
    await answer('Kafka', null, used('j1', 'Ran Kafka for 3 teams.'));
    const note = stored().changes[1].id;
    await put({ over: { [note]: { text: 'Ran Kafka for 5 teams.' } } });
    expect((await draftOf()).changes[1].ask!.figure).toMatchObject({ fact: 'Ran Kafka for 3 teams.', now: 'Ran Kafka for 5 teams.', edit: false });
    await yes(note);
    const c = await asked2('Ran 5 servers in 3 sites.');
    await yes(c.id);
    await put({ over: { [c.id]: { text: 'Ran 5 servers in 4 sites.' } } });
    await yes(c.id);
    expect(career().jobs[0].lines.map((l) => l.text)).toEqual(['Ran 5 servers.', 'Wrote the deploy scripts.', 'Ran Kafka for 5 teams.', 'Ran 5 servers in 4 sites.']);
  });
  const asked2 = async (text: string) => {
    await put({ changes: [typeOn('b1', text)] });
    return (await draftOf()).changes.at(-1)!;
  };

  it('a figure confirmed on a new line is asked again once another job\'s "Yes" changes that line (two jobs)', async () => {
    putCareer(h, { careerJson: JSON.stringify({ ...CAREER, summary: [{ ...CAREER.summary[0], text: 'I look after 5 servers in 3 sites.' }] }), version: readCareer(h).version + 1 });
    await made(11);
    const c = await asked('Ran 5 servers in 3 sites.');
    await yes(c.id);
    const before = (await svc.get(10)).review!;
    await svc.approve(10, { updatedAt: before.updatedAt!, hash: before.hash! });
    await svc.reopen(10);
    // The other job turns 3 sites into 4, and ticks the line this job's "Yes" wrote.
    await put({ changes: [typeOn('s1', 'I look after 5 servers in 4 sites.')] }, 11);
    const other = (await draftOf(11)).changes[0];
    await put({ yes: { id: other.id, also: ['c20'] } }, 11);
    const v = await svc.get(10);
    expect(v.approved!.outdated).toEqual({ serious: true, what: 'a number changed' });
    expect(v.review!.draft!.changes[0]).toMatchObject({ lineId: 'b1', text: 'Ran 5 servers in 3 sites.', ask: { words: ['3'], ok: false } });
  });

  it('a figure confirmed on a new line is asked again when that line is edited or goes, and approving what was shown is refused', async () => {
    const c = await asked('Ran 5 servers in 3 sites.');
    await yes(c.id);
    const shown = (await svc.get(10)).review!;
    const gone = career();
    gone.jobs[0].lines = gone.jobs[0].lines.filter((l) => l.id !== 'c20');
    putCareer(h, { careerJson: JSON.stringify(gone), version: readCareer(h).version + 1 });
    await expect(svc.approve(10, { updatedAt: shown.updatedAt!, hash: shown.hash! })).rejects.toThrow('Answer the question about 3 first.');
    expect((await draftOf()).changes[0]).toMatchObject({ text: 'Ran 5 servers in 3 sites.', facts: [{ id: 'b1' }], ask: { words: ['3'], ok: false, figure: { added: true } } });
  });

  it('+ on a list, then a figure typed on it: editing the line that confirmed it asks again, and the list line stays', async () => {
    await made();
    await answer('Kafka', null, used());
    const [{ id }] = stored().changes;
    await put({ over: { [id]: { text: 'Databases: Postgres, Redis, 12 clusters' } } });
    await yes(id);
    const edited = career();
    edited.lists.at(-1)!.text = 'Databases: a few clusters';
    putCareer(h, { careerJson: JSON.stringify(edited), version: readCareer(h).version + 1 });
    expect((await draftOf()).changes[0]).toMatchObject({ id, lineId: 'l1', text: 'Databases: Postgres, Redis, 12 clusters', ask: { words: ['12'], ok: false } });
  });

  it('an approved copy is out of date when the line that confirmed a figure on it is gone', async () => {
    const c = await asked('Ran 5 servers in 3 sites.');
    await yes(c.id);
    const { review } = await svc.get(10);
    await svc.approve(10, { updatedAt: review!.updatedAt!, hash: review!.hash! });
    expect((await svc.get(10)).approved!.outdated).toBeNull();
    const gone = career();
    gone.jobs[0].lines = gone.jobs[0].lines.filter((l) => l.id !== 'c20');
    putCareer(h, { careerJson: JSON.stringify(gone), version: readCareer(h).version + 1 });
    expect((await svc.get(10)).approved!.outdated).toEqual({ serious: true, what: 'a line on it is no longer in your record' });
  });

  it('"It\'s right" closes no question about a new figure; a word asked beside it closes with the Yes', async () => {
    const c = await asked('Led 8 servers.');
    expect(c.ask!.words).toEqual(['8', 'Led']);
    await put({ over: { [c.id]: { ok: true } } });
    expect(stored().changes[0].ask!.ok).toBe(false);
    await yes(c.id);
    expect((await draftOf()).changes[0].ask?.ok ?? true).toBe(true);
    expect(stored().changes[0].before).toBeUndefined();
    expect(stored().wrote).toBe(true);
    const { review } = await svc.get(10);
    await svc.approve(10, { updatedAt: review!.updatedAt!, hash: review!.hash! });
    expect((await svc.reopen(10)).review!.draft!.wrote).toBeUndefined();
  });

  it('"Change it there too" keeps the words typed on another line, and asks there', async () => {
    await made();
    await put({ changes: [typeOn('s1', 'I look after 5 of the 5 servers.')] });
    const c = await asked2('Ran 8 servers.');
    await yes(c.id, { also: ['s1'] });
    expect(career().summary[0].text).toBe('I look after 8 servers.');
    expect(stored().changes[0]).toMatchObject({ old: 'I look after 8 servers.', text: 'I look after 5 of the 5 servers.', ask: { ok: false } });
  });

  it('a line of the AI that cannot take the new figure is taken out and counted, not replaced', async () => {
    ai.plan = () => ({ ...REPLY, adds: [{ under: 'summary', after: 's1', facts: ['s1'], text: 'Looks after 5 servers, all 5 servers.', reason: '' }] });
    await made();
    const c = await asked2('Ran 8 servers.');
    await yes(c.id, { also: ['s1'] });
    expect([stored().changes.map((x) => x.lineId), stored().removed]).toEqual([['b1'], 1]);
  });

  it('a save checks typed words against the post\'s skills and My skills, as Make does', async () => {
    await made();
    await put({ changes: [typeOn('b2', 'Wrote the gcp deploy scripts.')] });
    expect((await draftOf()).changes[0].ask).toMatchObject({ words: ['GCP'] });
  });

  it('"Yes" is refused after the record changed under the window', async () => {
    const c = await asked('Ran 8 servers.');
    const { review } = await svc.get(10);
    const moved = career();
    moved.summary[0].text = 'I look after 5 big servers.';
    putCareer(h, { careerJson: JSON.stringify(moved), version: readCareer(h).version + 1 });
    await expect(svc.put(10, { updatedAt: review!.updatedAt!, changes: carry(review!.draft!), answer: null, yes: { id: c.id, also: ['s1'] } })).rejects.toThrow('It changed.');
    expect(career()).toEqual(moved);
  });

  it('+ with a picked option takes it off the shared "not used" list', async () => {
    await made();
    h.db.insert(resumeDrafts).values({ jobId: null, dismissedJson: '["aws","kafka"]', updatedAt: new Date(1) }).onConflictDoUpdate({ target: resumeDrafts.jobId, set: { dismissedJson: '["aws","kafka"]' } }).run();
    // One option is still open, so the card asks.
    await answer('A cloud', null, { ...used(), skill: 'AWS' });
    expect(keptOff()).toEqual(['kafka']);
  });

  it('a + on a line cleared by hand starts again from its old words', async () => {
    await made();
    await put({ changes: [typeOn('l1', '')] });
    await answer('Kafka', null, used('j1', ''));
    expect(stored().changes[0]).toMatchObject({ text: 'Databases: Postgres, Redis', plus: ['Kafka'] });
  });

  const setCareer = (edit: (c: Career) => void) => {
    const c = career();
    edit(c);
    putCareer(h, { careerJson: JSON.stringify(c), version: readCareer(h).version + 1 });
  };

  it('an old window\'s "Yes" is refused also after another tab read the job since the record changed', async () => {
    const c = await asked('Ran 8 servers.');
    const { review } = await svc.get(10);
    setCareer((x) => { x.summary[0].text = 'I look after 5 big servers.'; });
    expect((await svc.get(10)).review!.updatedAt).toBeGreaterThan(review!.updatedAt!);
    await expect(svc.put(10, { updatedAt: review!.updatedAt!, changes: carry(review!.draft!), answer: null, yes: { id: c.id, also: ['s1'] } })).rejects.toThrow('Changed in another window.');
    expect(career().summary[0].text).toBe('I look after 5 big servers.');
  });

  const addedLine = async () => {
    ai.plan = () => ({ ...REPLY, adds: [{ under: 'summary', after: 's1', facts: ['s1'], text: 'Looks after 5 servers, all 5 servers.', reason: '' }] });
    await made();
    return stored().changes[0].id;
  };

  it('"Use the new version" of an added line that could not take the new figure is asked about', async () => {
    ai.plan = () => ({ ...REPLY, adds: [{ under: 'summary', after: 's1', facts: ['s1'], text: 'Looks after 5 servers.', reason: '' }] });
    await made();
    const [{ id, ask }] = stored().changes;
    expect(ask).toBeUndefined();
    await put({ over: { [id]: { text: 'Looks after my servers.' } } });
    // Two figures where there was one: no swap can put them into the AI's words.
    await put({ changes: [typeOn('s1', 'I look after 9 servers in 2 rooms.')] });
    await yes(stored().changes[1].id, { record: 'I look after 9 servers in 2 rooms.' });
    await put({ over: { [id]: { text: stored().changes[0].ai } } });
    expect(stored().changes[0]).toMatchObject({ text: 'Looks after 5 servers.', ask: { words: ['5'], ok: false } });
  });

  it('"Yes" on typed words of an added line that could not take the figure makes them its new version', async () => {
    const id = await addedLine();
    await put({ over: { [id]: { text: 'Looks after 8 servers.' } } });
    await yes(id, { record: 'I look after 8 servers.' });
    expect(stored().changes[0]).toMatchObject({ ai: 'Looks after 8 servers.', text: 'Looks after 8 servers.' });
    expect(stored().changes[0].ask).toBeUndefined();
  });

  it('a removed line that confirmed nothing printed leaves the approved copy in date', async () => {
    const c = await asked('Ran 5 servers in 3 sites.');
    await yes(c.id);
    await put({ over: { [c.id]: { text: 'Ran the 5 servers.' } } });
    const { review } = await svc.get(10);
    await svc.approve(10, { updatedAt: review!.updatedAt!, hash: review!.hash! });
    setCareer((x) => { x.jobs[0].lines = x.jobs[0].lines.filter((l) => l.id !== 'c20'); });
    expect((await svc.get(10)).approved!.outdated).toBeNull();
  });

  it('a question a removed line reopens can be put back to the old line, and a word already confirmed is not asked again', async () => {
    const c = await asked('Ran 5 servers in 3 sites.');
    await yes(c.id);
    setCareer((x) => { x.jobs[0].lines = x.jobs[0].lines.filter((l) => l.id !== 'c20'); });
    await svc.get(10);
    expect(stored().changes[0].before).toEqual({ text: 'Ran 5 servers.', status: 'old' });
    await put({ over: { [c.id]: stored().changes[0].before! } });
    await put({ changes: [typeOn('b1', 'Led the 5 servers.')] });
    await put({ over: { [stored().changes[0].id]: { ok: true } } });
    const kept = stored();
    kept.changes[0].facts!.push({ id: 'gone', text: 'x' });
    h.db.update(resumeDrafts).set({ draftJson: JSON.stringify(kept) }).where(eq(resumeDrafts.jobId, 10)).run();
    setCareer((x) => { x.summary[0].text = 'I look after many servers.'; });
    await svc.get(10);
    expect(stored().changes[0].ask).toEqual({ words: ['Led'], ok: true });
  });

  it('the Undo of the last + that leaves nothing written drops the mark; a "Yes", or words left behind, keep it', async () => {
    await made();
    await answer('Kafka', null, used());
    await answer('A cloud', null, { ...used('j1', 'Ran AWS for billing.'), skill: 'AWS' });
    await answer('Kafka', used(), null);
    expect(stored().wrote).toBe(true);
    await answer('AWS', used('j1', 'Ran AWS for billing.'), null);
    expect(stored().wrote).toBeUndefined();
    // Changed since: Undo leaves it in the record.
    await answer('Kafka', null, used());
    setCareer((x) => { x.jobs[0].lines.at(-1)!.text = 'Ran Kafka for two teams.'; });
    await answer('Kafka', used(), null);
    expect(stored().wrote).toBe(true);
  });

  it('the mark stays after a "Yes" whatever is undone', async () => {
    const c = await asked('Ran 8 servers.');
    await yes(c.id);
    await answer('Kafka', null, used());
    await answer('Kafka', used(), null);
    expect(stored().wrote).toBe(true);
  });

  it('a line the copy leaves out, edited or gone, leaves the copy in date; Edit still drops and counts the change', async () => {
    await made();
    await put({ changes: [typeOn('b2', '')] });
    const { review } = await svc.get(10);
    await svc.approve(10, { updatedAt: review!.updatedAt!, hash: review!.hash! });
    setCareer((x) => { x.jobs[0].lines[1].text = 'Wrote the release scripts.'; });
    expect((await svc.get(10)).approved!.outdated).toBeNull();
    setCareer((x) => { x.jobs[0].lines[1].status = 'removed'; });
    expect((await svc.get(10)).approved!.outdated).toBeNull();
    expect((await svc.reopen(10)).review!.draft).toMatchObject({ changes: [], removed: 1 });
  });
});
