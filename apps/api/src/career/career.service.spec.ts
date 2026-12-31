import { HttpException, Logger } from '@nestjs/common';
import type { CareerQuestion } from '@jh/shared';
import { LoadAPIKeyError } from 'ai';
import { eq } from 'drizzle-orm';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeModels, type Models } from '../ai/models';
import { openDb, type DbHandle } from '../db/db';
import { profile, resumes } from '../db/schema';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { fakes, HOLD } from '../skills/test-helpers';
import { CareerService } from './career.service';
import { putCareer, readCareer } from './state';

const RESUME = 'Jordan Doe\njordan@example.com\nExperience\nEngineer at Acme, Jan 2020 - Present\n- Built the widget service';
const LINKEDIN = 'Experience\nSenior Engineer at Acme, Jan 2020 - Present\n- Ran the widget team';
const lineNo = (prompt: string, text: string) => Number(new RegExp(`^(\\d+)\\| ${text}$`, 'm').exec(prompt)?.[1]);
/** A reading of a prompt's one job, by the line numbers it was sent under. */
const reading = (prompt: string) => {
  const [, at, title, employer] = /^(\d+)\| (.+) at (.+), Jan 2020 - Present$/m.exec(prompt)!;
  const bullets = [...prompt.matchAll(/^(\d+)\| - /gm)].map((m) => [Number(m[1])]);
  return { jobs: [{ title, employer, place: null, start: 'Jan 2020', end: 'Present', head: [Number(at)], lines: bullets, skillLines: [], skills: [] }], education: [], certifications: [], summary: [], skillLists: [], ignore: [] };
};
const plan = (task: string, prompt: string): unknown => (task === 'careerRead' ? reading(prompt) : { pairs: [], lines: [] });

let home: string;
let handle: DbHandle;
let profiles: ProfileService;
let ai: ReturnType<typeof fakes>;
let pipeline: { paused: { kind: 'ai_quota'; message: string } | null; authEpoch: number };
let svc: CareerService;
let made: CareerService[];

const make = (models: Models = ai.models) => {
  const s = new CareerService(handle, { state: () => ({ aiPaused: pipeline.paused }), get authEpoch() { return pipeline.authEpoch; } } as unknown as PipelineService, models, Date.now, profiles);
  made.push(s);
  return s;
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-career $|[*-'));
  handle = await openDb(home);
  profiles = new ProfileService(handle, {} as PipelineService, home);
  ai = fakes();
  ai.plan = plan;
  pipeline = { paused: null, authEpoch: 0 };
  made = [];
  svc = make();
  svc.onModuleInit();
});
afterEach(() => {
  vi.restoreAllMocks();
  made.forEach((s) => s.onModuleDestroy());
  handle.close();
  rmSync(home, { recursive: true, force: true });
});

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
};
const state = () => readCareer(handle).state;
const calls = async (n: number) => vi.waitFor(() => expect(ai.calls).toHaveLength(n), { timeout: 5_000, interval: 5 });
const ended = async () => {
  await vi.waitFor(() => expect(state()).not.toBe('running'), { timeout: 5_000, interval: 5 });
  await settle();
};
const answer = (i: number) => ai.calls[i].reply(reading(ai.calls[i].prompt));
/** The switch on over these texts, and the run it starts at its end. */
const on = async (texts: { resumeText?: string; linkedinText?: string } = { resumeText: RESUME }) => {
  profiles.update(texts);
  await settle(); // the text's own wake finds the switch off
  svc.setOn(true);
  await ended();
};
const employers = () => svc.view().career?.jobs.map((j) => j.employer) ?? [];
const lines = () => svc.view().career?.jobs.flatMap((j) => j.lines.map((l) => l.text)) ?? [];
const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HttpException) return [e.getStatus(), e.message];
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('reading', () => {
  it('the demo models read a resume, then LinkedIn: what differs is asked, nothing of LinkedIn is in the record, and no contact value is sent', async () => {
    const models = fakeModels();
    const prompts: string[] = [];
    const spy = (task: 'careerRead' | 'careerCompare') => () => {
      const model = models[task]() as unknown as { doGenerate(o: unknown): unknown };
      return { ...model, doGenerate: (o: unknown) => (prompts.push(JSON.stringify(o)), model.doGenerate(o)) } as unknown as ReturnType<Models['careerRead']>;
    };
    svc.onModuleDestroy();
    svc = make({ ...models, careerRead: spy('careerRead'), careerCompare: spy('careerCompare') });
    handle.db.update(profile).set({ applyJson: JSON.stringify({ fullName: 'Jordan Doe' }), linkedinName: 'Jordie' }).where(eq(profile.id, 1)).run();
    await on({
      resumeText: `${RESUME}\nSkills: TypeScript\nCertification: Cloud Basics, Initech, 2024\nJordan Doe wrote this\nAsk jordan@example.com about Zeus`,
      linkedinText: `${LINKEDIN}\nJordie\nEducation: BSc, State College, 2018`,
    });
    const v = svc.view();
    expect(state()).toBe('done');
    expect(v.career?.jobs).toMatchObject([{ title: 'Engineer', employer: 'Acme', skills: ['TypeScript'] }]);
    expect(lines()).toEqual(['Built the widget service']);
    expect(v.career?.certifications).toMatchObject([{ name: 'Cloud Basics', issuer: 'Initech', year: '2024' }]);
    expect(v.career?.education).toEqual([]);
    expect(v.questions.map((q: CareerQuestion) => [q.kind, q.open])).toEqual([['field', true], ['line', true], ['education', true]]);
    expect(prompts).toHaveLength(3);
    expect(prompts.join()).not.toMatch(/Jordan Doe|Jordie|jordan@example/);
  });

  it('an approved copy is not read into the record (I12)', async () => {
    await on();
    handle.db.insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: `${RESUME}\n- Not in the record`, approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
    const before = ai.calls.length;
    svc.read();
    await ended();
    const reads = ai.calls.slice(before).filter((c) => c.task === 'careerRead');
    expect(reads).toHaveLength(1);
    expect(reads[0].prompt).not.toContain('Not in the record');
  });

  it('an edit made while a read runs is kept (I4)', async () => {
    await on();
    ai.plan = () => HOLD;
    profiles.update({ resumeText: `${RESUME}\n- Added tests` });
    await calls(2);
    svc.edit({ op: 'addLine', job: 'summary', text: 'Typed meanwhile' });
    ai.plan = plan;
    answer(1);
    await ended();
    expect(svc.view().career?.summary.map((l) => l.text)).toEqual(['Typed meanwhile']);
    expect(lines()).toContain('Added tests');
  });

  it('a result of an old text is never merged; the new text is read (I5)', async () => {
    ai.plan = () => HOLD;
    profiles.update({ resumeText: RESUME.replace('Acme', 'Initech') });
    svc.setOn(true);
    await calls(1);
    profiles.update({ resumeText: RESUME });
    ai.plan = plan;
    answer(0);
    await ended();
    expect(employers()).toEqual(['Acme']);
    expect(ai.of('careerRead')).toHaveLength(2);
  });

  it('LinkedIn fails: the resume part is kept, nothing runs again by itself, and Try again reads only LinkedIn', async () => {
    ai.plan = (t, p) => (p.includes('LinkedIn profile') ? new Error('boom') : plan(t, p));
    await on({ resumeText: RESUME, linkedinText: LINKEDIN });
    expect(svc.view()).toMatchObject({ state: 'failed', error: 'LinkedIn could not be read.', reading: ['linkedin'] });
    expect(employers()).toEqual(['Acme']);
    expect(ai.calls).toHaveLength(2);
    ai.plan = plan;
    svc.read();
    await ended();
    expect(state()).toBe('done');
    expect(ai.calls.slice(2).map((c) => c.prompt.includes('LinkedIn profile'))).toEqual([true, false]); // its read, then the comparison
  });

  it('a text that arrives while the resume is read is read once, in the same run', async () => {
    ai.plan = () => HOLD;
    profiles.update({ resumeText: RESUME });
    svc.setOn(true);
    await calls(1);
    ai.plan = (t, p) => (p.includes('LinkedIn profile') ? new Error('boom') : plan(t, p));
    profiles.setLinkedinProfile(LINKEDIN, 'linkedin');
    await settle();
    answer(0);
    await ended();
    expect([state(), ai.calls.length]).toEqual(['failed', 2]);
  });

  it('a LinkedIn removed while the resume is read is taken out by a run after it', async () => {
    await on({ resumeText: RESUME, linkedinText: LINKEDIN });
    const before = ai.calls.length;
    ai.plan = () => HOLD;
    profiles.update({ resumeText: `${RESUME}\n- Added tests` });
    await calls(before + 1);
    profiles.removeLinkedin();
    await settle();
    ai.plan = plan;
    answer(before);
    await ended();
    expect(svc.view().questions).toEqual([]);
  });

  it('with nothing left to read a failed run is done, its error gone', async () => {
    ai.plan = (t, p) => (p.includes('LinkedIn profile') ? new Error('boom') : plan(t, p));
    await on({ resumeText: RESUME, linkedinText: LINKEDIN });
    profiles.removeLinkedin();
    await settle();
    expect(svc.view()).toMatchObject({ state: 'done', error: null });
  });

  it('two triggers at once are one run: a failure is not followed by a second try of itself', async () => {
    await on({ linkedinText: LINKEDIN });
    ai.plan = () => new Error('boom');
    profiles.setLinkedinProfile(`${LINKEDIN}\n- More`, 'linkedin');
    svc.linkedinRead({ certifications: 'a page' });
    await ended();
    expect(state()).toBe('failed');
    expect(ai.calls).toHaveLength(2);
  });

  it('Read again with all read reads both sources once more', async () => {
    await on({ resumeText: RESUME, linkedinText: LINKEDIN });
    const before = ai.of('careerRead').length;
    svc.read();
    await ended();
    expect(ai.of('careerRead').length - before).toBe(2);
  });

  it('a LinkedIn removed after a stopped Read again is still taken out', async () => {
    await on({ resumeText: RESUME, linkedinText: LINKEDIN });
    ai.plan = () => HOLD;
    svc.read();
    svc.stop();
    ai.plan = plan;
    profiles.removeLinkedin();
    await settle();
    await ended();
    expect(svc.view().questions).toEqual([]);
  });

  it('the compare call gets no unplaced line, and no contact value of any other string', async () => {
    const resume = (phone: string, more = '') => `Jordan Doe\nToronto ${phone}\nExperience\nEngineer at Acme, Jan 2020 - Present\n- Built the widget service${more}`;
    await on({ resumeText: resume('416 555 1234') });
    expect(svc.view().unplaced.map((l) => l.text)).toEqual(['Toronto 416 555 1234']);
    svc.edit({ op: 'addLine', job: 'summary', text: 'Mail sam@example.org' });
    svc.edit({ op: 'cert', id: null, name: 'Cloud Basics', issuer: 'https://example.org/cert', year: '2024' });
    profiles.update({ resumeText: resume('416 555 9876', '\n- Added tests') });
    await settle();
    await ended();
    const [{ prompt }] = ai.of('careerCompare');
    expect(prompt).toContain('Cloud Basics');
    expect(prompt).toContain('Added tests');
    expect(prompt).not.toMatch(/555|sam@|example\.org/);
  });

  it('a reply that does not fit is asked for once more; twice and the run fails with the record unchanged', async () => {
    let n = 0;
    ai.plan = (t, p) => (++n === 1 ? { ...reading(p), summary: [[999]] } : plan(t, p));
    await on();
    expect([state(), ai.calls.length]).toEqual(['done', 2]);
    ai.plan = () => ({ not: 'the shape' });
    profiles.update({ resumeText: `${RESUME}\n- Added tests` });
    await ended();
    expect(svc.view()).toMatchObject({ state: 'failed', error: 'Your resume could not be read.' });
    expect(ai.calls).toHaveLength(4);
    expect(lines()).toEqual(['Built the widget service']);
  });

  it('a call over its time fails the run', async () => {
    svc.timeoutMs = 30;
    ai.plan = () => HOLD;
    await on();
    expect(svc.view()).toMatchObject({ state: 'failed', error: 'Your resume could not be read.' });
  });

  it('a paused AI account makes no call, and the app says why; an account error of a call is not asked again', async () => {
    pipeline.paused = { kind: 'ai_quota', message: 'resets at 5 pm' };
    await on();
    expect(svc.view().state).toBe('failed');
    expect(svc.view().error).toContain('resets at 5 pm');
    expect(ai.calls).toHaveLength(0);
    pipeline.paused = null;
    ai.plan = () => new LoadAPIKeyError({ message: 'no key' });
    svc.read();
    await ended();
    expect(ai.calls).toHaveLength(1);
    expect(svc.view().error).not.toBe('Your resume could not be read.');
  });

  it('a call that failed on a login a sign-in has since replaced is made again', async () => {
    let n = 0;
    ai.plan = (t, p) => {
      if (++n > 1) return plan(t, p);
      pipeline.authEpoch = 1;
      return new LoadAPIKeyError({ message: 'old login' });
    };
    await on();
    expect([state(), ai.calls.length]).toEqual(['done', 2]);
  });

  it('a removed LinkedIn takes its unanswered items out, with no call', async () => {
    await on({ resumeText: RESUME, linkedinText: LINKEDIN });
    expect(svc.view().questions).not.toEqual([]);
    const before = ai.calls.length;
    profiles.removeLinkedin();
    await settle();
    await ended();
    expect(svc.view().questions).toEqual([]);
    expect(employers()).toEqual(['Acme']);
    expect(ai.calls).toHaveLength(before);
  });
});

describe('the switch, Stop and start-up', () => {
  const version = () => handle.db.select().from(profile).get()!.version;

  it('a switch flip with a copy approved bumps and wakes skills once each way', async () => {
    profiles.update({ resumeText: RESUME });
    handle.db.insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText: 'GENERAL', approvedPdf: Buffer.from('%PDF-g'), approvedHash: 'x', approvedAt: new Date(5), updatedAt: new Date(5) }).run();
    const eff = vi.fn();
    profiles.onEffectiveChanged(eff);
    const before = version();
    svc.setOn(true);
    expect([version(), eff.mock.calls.length]).toEqual([before + 1, 1]);
    await ended();
    svc.setOn(false);
    svc.setOn(false);
    expect([version(), eff.mock.calls.length]).toEqual([before + 2, 2]);
  });

  it('a switch flip with no copy changes no version', async () => {
    profiles.update({ resumeText: RESUME });
    const eff = vi.fn();
    profiles.onEffectiveChanged(eff);
    const before = version();
    svc.setOn(true);
    await ended();
    svc.setOn(false);
    expect([version(), eff.mock.calls.length]).toEqual([before, 0]);
  });

  const held = async () => {
    ai.plan = () => HOLD;
    profiles.update({ resumeText: RESUME });
    svc.setOn(true);
    await calls(1);
    ai.plan = plan;
  };

  it('off: a new text starts nothing, and a start-up reads nothing (I8)', async () => {
    profiles.update({ resumeText: RESUME });
    await settle();
    putCareer(handle, { state: 'running' });
    make().onModuleInit();
    await settle();
    expect(ai.calls).toHaveLength(0);
  });

  it('off during a run: it is aborted and writes nothing; on again reads', async () => {
    await held();
    svc.setOn(false);
    expect(ai.calls[0].signal.aborted).toBe(true);
    answer(0);
    await settle();
    expect([state(), employers()]).toEqual(['none', []]);
    svc.setOn(true);
    await ended();
    expect(employers()).toEqual(['Acme']);
  });

  it('Stop holds these texts: nothing is written, the same texts start nothing, a new one is read', async () => {
    await held();
    svc.stop();
    answer(0);
    await settle();
    expect([state(), employers()]).toEqual(['stopped', []]);
    svc.linkedinRead({});
    await settle();
    expect(ai.calls).toHaveLength(1);
    profiles.update({ resumeText: `${RESUME}\n- Added tests` });
    await settle();
    await ended();
    expect(employers()).toEqual(['Acme']);
  });

  it('off and on again lifts a Stop', async () => {
    await held();
    svc.stop();
    svc.setOn(false);
    svc.setOn(true);
    answer(0);
    await ended();
    expect([state(), employers()]).toEqual(['done', ['Acme']]);
  });

  it('a start-up that finds nothing left to read ends a `running` row', async () => {
    await on();
    putCareer(handle, { state: 'running' });
    make().onModuleInit();
    expect(state()).toBe('done');
  });

  it('a start asked for while a stopped run is still unwinding is not lost', async () => {
    await held();
    svc.stop();
    svc.read(); // the stopped call has not returned
    expect(ai.calls).toHaveLength(1);
    answer(0);
    await calls(2);
    await ended();
    expect([state(), employers()]).toEqual(['done', ['Acme']]);
  });

  it('a shutdown leaves the run `running` and starts no other; the next start-up reads', async () => {
    await held();
    profiles.update({ resumeText: `${RESUME}\n- Added tests` });
    await settle();
    svc.onModuleDestroy();
    answer(0);
    await settle();
    expect([state(), ai.calls.length]).toEqual(['running', 1]);
    make().onModuleInit();
    await ended();
    expect(lines()).toContain('Added tests');
  });

  it('Read and Stop are refused when there is nothing for them', async () => {
    expect(status(() => svc.read())).toEqual([409, 'Optimized resumes is off.']);
    svc.setOn(true);
    expect(status(() => svc.read())).toEqual([409, 'There is no resume or LinkedIn to read.']);
    expect(status(() => svc.stop())).toEqual([409, 'Nothing is being read.']);
    ai.plan = () => HOLD;
    profiles.update({ resumeText: RESUME });
    await calls(1);
    expect(status(() => svc.read())).toEqual([409, 'Your resume is already being read.']);
  });
});

describe('the pages, the view and edits', () => {
  it('the extra pages are read with LinkedIn, also when only they changed, and a paste clears them', async () => {
    profiles.setLinkedinProfile(LINKEDIN, 'linkedin');
    svc.linkedinRead({ certifications: 'Cloud Basics page' });
    await on({});
    expect(ai.calls[0].prompt).toContain('Cloud Basics page');
    svc.linkedinRead({ certifications: 'Another page' }); // a finished read, the profile text the same
    await settle();
    await ended();
    expect(ai.of('careerRead').at(-1)!.prompt).toContain('Another page');
    profiles.update({ linkedinText: `${LINKEDIN}\n- Pasted` });
    await settle();
    await ended();
    expect(readCareer(handle).pagesJson).toBeNull();
    expect(ai.of('careerRead').at(-1)!.prompt).not.toContain('Cloud Basics page');
  });

  it('dates the resume by its file, else by the read; LinkedIn imported before that is older', async () => {
    await on({ linkedinText: LINKEDIN, resumeText: RESUME });
    const typed = svc.view();
    expect(typed.resume!.at).toBe(readCareer(handle).resumeReadAt!.getTime());
    expect(typed.linkedin!.older).toBe(true);
    mkdirSync(join(home, 'resume'), { recursive: true });
    writeFileSync(join(home, 'resume', 'cv.pdf'), 'x');
    utimesSync(join(home, 'resume', 'cv.pdf'), new Date(2020, 0, 2), new Date(2020, 0, 2));
    handle.db.update(profile).set({ resumeFile: 'cv.pdf' }).where(eq(profile.id, 1)).run();
    expect(svc.view()).toMatchObject({ resume: { at: new Date(2020, 0, 2).getTime() }, linkedin: { older: false } });
  });

  it('an edit is saved with its Undo, the version counts changes only, and a refusal is 409 when gone and 400 otherwise', async () => {
    await on();
    const version = () => readCareer(handle).version;
    const v = version();
    const added = svc.edit({ op: 'addLine', job: 'summary', text: 'Mine' });
    expect([version(), added.view.career!.summary.length]).toEqual([v + 1, 1]);
    svc.edit({ op: 'seen' });
    expect(version()).toBe(v + 1);
    expect(svc.edit({ op: 'undo', patches: added.undo })).toMatchObject({ undone: 1, view: { career: { summary: [] } } });
    expect(status(() => svc.edit({ op: 'remove', id: 'c999' }))).toEqual([409, 'This changed meanwhile.']);
    expect(status(() => svc.edit({ op: 'addLine', job: 'summary', text: '' }))).toEqual([400, 'Type the text.']);
    const now = { id: added.undo[0].kind === 'item' ? added.undo[0].id : '', source: 'you' as const, status: 'removed' as const, src: 'Mine', text: 'Mine', box: 'summary' };
    expect(status(() => svc.edit({ op: 'undo', patches: [{ kind: 'item', id: now.id, now, was: { id: now.id, source: 'you', status: 'in', box: 'summary' } }] }))).toEqual([400, 'That cannot be undone.']);
  });

  it('a record that cannot be read is said without its content, and nothing writes over it', async () => {
    const log = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    putCareer(handle, { careerJson: '{"secret words' });
    await on();
    const error = 'The stored career record cannot be read.';
    expect(svc.view()).toMatchObject({ state: 'failed', error, career: null });
    expect(status(() => svc.edit({ op: 'seen' }))).toEqual([500, error]);
    expect(readCareer(handle).careerJson).toBe('{"secret words');
    expect(ai.calls).toHaveLength(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });
});
