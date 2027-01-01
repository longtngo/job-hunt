import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyCareer, type Career, type Line } from '@jh/shared';
import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putCareer } from '../career/state';
import { openDb, type DbHandle } from '../db/db';
import { profile, resumes } from '../db/schema';
import type { PipelineService } from '../pipeline/pipeline.service';
import { ProfileService } from '../profile/profile.service';
import { hashOf } from '../skills/state';
import type { Check } from './check';
import { readEmphasis } from './emphasis';
import { PrintFailed, type Rendered } from './print';
import { ResumesService, type Printer } from './resumes.service';

vi.mock('./emphasis', () => ({ readEmphasis: vi.fn() }));

const line = (id: string, src: string, text = src): Line => ({ id, source: 'resume', status: 'in', onResume: 'yes', src, text });
const record = (text = 'I build web services.', more: Line[] = []): Career => ({ ...emptyCareer(), summary: [line('s1', 'I build web services.', text), ...more] });
const TEXT = ['Alex Doe', '555-0100 • alex@example.com', 'SUMMARY', 'I build web services.'].join('\n');

const passed: Check = { ok: true, pages: 2 };
const answer = (check: Check = passed) => ({ pdf: Buffer.from('%PDF-draft'), check });

describe('the general resume', () => {
  let home: string;
  let h: DbHandle;
  let profiles: ProfileService;
  let printed: Rendered[];
  /** What the next prints do; each waits until it is let go. */
  let outcome: () => ReturnType<Printer>;
  let release: () => void;
  let svc: ResumesService;
  const printer = vi.fn<Printer>((r) => {
    printed.push(r);
    const held = new Promise<void>((done) => (release = done));
    const then = outcome;
    return held.then(then);
  });
  const setProfile = (set: Partial<typeof profile.$inferInsert>) => h.db.update(profile).set(set).where(eq(profile.id, 1)).run();
  const setRecord = (c: Career) => putCareer(h, { careerJson: JSON.stringify(c) });
  /** Lets the running print finish and reads the page again. */
  const settle = async () => {
    release();
    await new Promise((done) => setImmediate(done));
    return svc.general();
  };
  /** What approve stores of a print: one line per printed line. */
  const lined = (r: Rendered) => r.lines.map((l) => l.text).join('\n');
  const ready = async () => {
    await svc.general();
    return settle();
  };
  const copy = (approvedText: string) => h.db.insert(resumes).values({ jobId: null, approvedJson: '{}', approvedText, approvedPdf: Buffer.from('%PDF-old'), approvedHash: 'old-template', approvedAt: new Date(5), updatedAt: new Date(5) }).run();

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-resumes-'));
    h = await openDb(home);
    mkdirSync(join(home, 'resume'));
    printed = [];
    outcome = async () => answer();
    printer.mockClear();
    vi.mocked(readEmphasis).mockReset();
    setProfile({ resumeText: TEXT, resumeFile: null, applyJson: JSON.stringify({ fullName: 'Alex Doe', phone: '555-0100', email: 'alex@example.com', city: 'Springfield' }) });
    putCareer(h, { enabled: true, state: 'done', resumeHash: hashOf(TEXT), careerJson: JSON.stringify(record()) });
    profiles = new ProfileService(h, {} as PipelineService, home);
    svc = new ResumesService(h, profiles, printer, home, () => 7);
  });
  afterEach(() => {
    h.close();
    rmSync(home, { recursive: true, force: true });
  });

  it('404 while off, the page and the view', async () => {
    putCareer(h, { enabled: false });
    await expect(svc.general()).rejects.toThrow(NotFoundException);
    await expect(svc.view('x')).rejects.toThrow(NotFoundException);
    expect(printer).not.toHaveBeenCalled();
  });

  it('printing, then ready; two GETs print once', async () => {
    const [first, second] = await Promise.all([svc.general(), svc.general()]);
    expect(first).toEqual({ state: 'printing', reason: null, action: null, check: null, hash: null, approvedAt: null, changed: false, looks: false, uploadedName: null, generalName: 'AD-Resume.pdf', career: 'done' });
    expect(second.state).toBe('printing');
    expect((await svc.general()).state).toBe('printing');
    await expect(svc.view(printed[0].hash)).rejects.toThrow(NotFoundException);
    const v = await settle();
    expect(v).toMatchObject({ state: 'ready', hash: printed[0].hash, check: { pages: 2 }, reason: null, action: null });
    expect(printer).toHaveBeenCalledTimes(1);
    expect(printed[0].lines.map((l) => l.text)).toEqual(['Alex Doe', 'Springfield', '555-0100 • alex@example.com', 'SUMMARY', 'I build web services.']);
    expect(await svc.view(v.hash!)).toEqual({ html: printed[0].html });
    await expect(svc.view('other')).rejects.toThrow(NotFoundException);
    // A changed record is another print, and the old hash is gone.
    setRecord(record('I run web services.'));
    expect((await svc.general()).state).toBe('printing');
    await expect(svc.view(v.hash!)).rejects.toThrow(NotFoundException);
    expect(printer).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['running', 'reading', null, null],
    ['failed', 'not-read', 'My career has not read your resume yet.', 'career'],
  ] as const)('a text My career has not read, while it is %s', async (state, shown, reason, action) => {
    putCareer(h, { state, resumeHash: 'of another text' });
    expect(await svc.general()).toMatchObject({ state: shown, reason, action, career: state, hash: null });
    expect(printer).not.toHaveBeenCalled();
  });

  it('no resume text, and a record that cannot be read, are both not read', async () => {
    setProfile({ resumeText: null });
    putCareer(h, { resumeHash: null });
    expect((await svc.general()).state).toBe('not-read');
    setProfile({ resumeText: TEXT });
    putCareer(h, { resumeHash: hashOf(TEXT), careerJson: '{"v":1}' });
    expect((await svc.general()).state).toBe('not-read');
    expect(printer).not.toHaveBeenCalled();
  });

  it('words a line with no place by where it came from', async () => {
    const text = `${TEXT}\nVolunteer mentor at Code Club`;
    setProfile({ resumeText: text });
    putCareer(h, { resumeHash: hashOf(text) });
    expect(await svc.general()).toMatchObject({ state: 'unmatched', action: 'career', reason: 'This line of your file has no place: “Volunteer mentor at Code Club”' });
    setProfile({ resumeText: TEXT });
    setRecord({ ...record(), lists: [line('l1', 'Never in the file', 'Speaks French')] });
    putCareer(h, { resumeHash: hashOf(TEXT) });
    expect(await svc.general()).toMatchObject({ state: 'unmatched', action: 'career', reason: 'This line from My career has no place in your file: “Speaks French”' });
    expect(printer).not.toHaveBeenCalled();
  });

  it('is changed when the words differ from the approved copy, not when only the print does (I5)', async () => {
    const v = await ready();
    expect(v).toMatchObject({ approvedAt: null, changed: false, looks: false });
    copy(lined(printed[0])); // approved under another template: same words, another hash
    expect(await svc.general()).toMatchObject({ approvedAt: new Date(5).toISOString(), changed: false, looks: true });
    setRecord(record('I run web services.'));
    expect(await svc.general()).toMatchObject({ state: 'printing', changed: true, looks: false });
    expect(await settle()).toMatchObject({ state: 'ready', changed: true, looks: false });
    // With no draft the words are unknown.
    putCareer(h, { resumeHash: 'of another text' });
    expect(await svc.general()).toMatchObject({ state: 'not-read', changed: true, approvedAt: new Date(5).toISOString() });
  });

  it.each([
    ['Chrome that does not start', () => Promise.reject(new PrintFailed('launch')), 'chrome-failed', "Can't make the PDF: Chrome did not start.", 'again'],
    ['a print that fails later', () => Promise.reject(new PrintFailed('pdf')), 'check-failed', 'The PDF did not come out right.', 'again'],
    ['a character the font lacks', async () => answer({ ok: false, pages: 1, why: 'char', char: '\uE123', line: 4, where: 's1' }), 'check-failed', 'The resume font has no “\uE123”. Change this line in My career: “I build web services.”', 'career'],
    ['another font', async () => answer({ ok: false, pages: 1, why: 'font', char: 'f', line: 3, where: 'heading' }), 'check-failed', 'The resume font has no “f”. Change this line in My career: “SUMMARY”', 'career'],
    ['a character the font lacks in a contact field', async () => answer({ ok: false, pages: 1, why: 'char', char: '\uE123', line: 1, where: 'contact' }), 'check-failed', 'The resume font has no “\uE123”. Change it in Application answers: “Springfield”', 'profile'],
    ['another font with no character to name', async () => answer({ ok: false, pages: 1, why: 'font', line: 3 }), 'check-failed', 'The PDF did not come out right.', 'again'],
    ['text out of order', async () => answer({ ok: false, pages: 1, why: 'order' }), 'check-failed', 'The PDF did not come out right.', 'again'],
  ] as const)('%s is shown once, then printed again', async (_, fail, state, reason, action) => {
    outcome = fail;
    await svc.general();
    const v = await settle();
    expect(v).toMatchObject({ state, reason, action, hash: null, check: null });
    await expect(svc.view(printed[0].hash)).rejects.toThrow(NotFoundException);
    outcome = async () => answer();
    expect((await svc.general()).state).toBe('printing');
    expect((await settle()).state).toBe('ready');
    expect(printer).toHaveBeenCalledTimes(2);
  });

  it('reads emphasis from an uploaded PDF once per text, and from nothing else (Review Focus 3)', async () => {
    vi.mocked(readEmphasis).mockImplementation(async (_, own) => own.map((l) => (l === 'I build web services.' ? [{ s: 'web', b: true as const }] : [])));
    writeFileSync(join(home, 'resume/cv.docx'), 'DOCX');
    writeFileSync(join(home, 'resume/cv.PDF'), '%PDF-up');
    for (const resumeFile of [null, 'cv.docx']) {
      setProfile({ resumeFile });
      expect((await ready()).state).toBe('ready');
    }
    expect(readEmphasis).not.toHaveBeenCalled();
    setProfile({ resumeFile: 'cv.PDF' });
    await ready();
    await svc.general();
    expect(printed.at(-1)!.html).toContain('I build <b>web</b> services.');
    expect(readEmphasis).toHaveBeenCalledTimes(1);
    expect(vi.mocked(readEmphasis).mock.calls[0]).toEqual([Buffer.from('%PDF-up'), TEXT.split('\n')]);
    expect((await svc.general()).uploadedName).toBe('cv.PDF');
    // Pasted over it, the same words have no bold.
    setProfile({ resumeFile: null });
    await ready();
    expect(printed.at(-1)!.html).not.toContain('<b>');
    // Another text is read anew.
    const text = `${TEXT}\nNotes:`;
    setProfile({ resumeFile: 'cv.PDF', resumeText: text });
    putCareer(h, { resumeHash: hashOf(text) });
    await ready();
    expect(readEmphasis).toHaveBeenCalledTimes(2);
  });

  it('two reads of the page at once read the upload once, and nothing is printed before it is read', async () => {
    let found!: () => void;
    vi.mocked(readEmphasis).mockImplementation((_, own) => new Promise((done) => (found = () => done(own.map((l) => (l === 'I build web services.' ? [{ s: 'web', b: true as const }] : []))))));
    writeFileSync(join(home, 'resume/cv.pdf'), '%PDF-up');
    setProfile({ resumeFile: 'cv.pdf' });
    const both = [svc.general(), svc.general()];
    await new Promise((done) => setImmediate(done));
    expect(printer).not.toHaveBeenCalled();
    found();
    expect((await Promise.all(both)).map((v) => v.state)).toEqual(['printing', 'printing']);
    expect(readEmphasis).toHaveBeenCalledTimes(1);
    expect(printed.map((r) => r.html.includes('<b>web</b>'))).toEqual([true]);
  });

  it('a PDF that cannot be read for emphasis still builds', async () => {
    setProfile({ resumeFile: 'gone.pdf' });
    expect((await ready()).state).toBe('ready');
    expect(printed[0].html).not.toContain('<b>');
  });

  it('a failed emphasis read is not cached: the next GET reads again, and a success is kept', async () => {
    vi.mocked(readEmphasis).mockRejectedValueOnce(new Error('transient')).mockImplementation(async (_, own) => own.map((l) => (l === 'I build web services.' ? [{ s: 'web', b: true as const }] : [])));
    writeFileSync(join(home, 'resume/cv.pdf'), '%PDF-up');
    setProfile({ resumeFile: 'cv.pdf' });
    await svc.general();
    await svc.general();
    await svc.general();
    expect(printed.map((r) => r.html.includes('<b>web</b>'))).toEqual([false, true]);
    expect(readEmphasis).toHaveBeenCalledTimes(2);
  });

  it('a copy approved while the emphasis read failed can be replaced by what the page shows', async () => {
    vi.mocked(readEmphasis).mockRejectedValueOnce(new Error('transient')).mockImplementation(async (_, own) => own.map((l) => (l === 'I build web services.' ? [{ s: 'web', b: true as const }] : [])));
    writeFileSync(join(home, 'resume/cv.pdf'), '%PDF-up');
    setProfile({ resumeFile: 'cv.pdf' });
    outcome = async () => ({ pdf: Buffer.from('%PDF-plain'), check: passed });
    await svc.general();
    release();
    await new Promise((done) => setImmediate(done));
    await svc.approve(printed[0].hash);
    // After a restart the read works.
    svc = new ResumesService(h, profiles, printer, home, () => 7);
    vi.mocked(readEmphasis).mockResolvedValue(TEXT.split('\n').map((l) => (l === 'I build web services.' ? [{ s: 'web', b: true as const }] : [])));
    outcome = async () => ({ pdf: Buffer.from('%PDF-bold'), check: passed });
    const v = await ready();
    expect(printed.at(-1)!.html).toContain('<b>web</b>');
    expect((await svc.pdf()).bytes.toString()).toBe('%PDF-bold');
    expect(!v.approvedAt || v.changed || v.looks).toBe(true);
  });

  it('reads no file outside the resume folder', async () => {
    writeFileSync(join(home, 'outside.pdf'), 'not a resume');
    setProfile({ resumeFile: '../outside.pdf' });
    const v = await ready();
    expect([v.state, v.uploadedName]).toEqual(['ready', 'outside.pdf']);
    expect(readEmphasis).not.toHaveBeenCalled();
  });

  const rows = () => h.db.select().from(resumes).all();
  /** A copy made for one job: the general resume's reads and writes pass it by. */
  const jobCopy = () => h.db.insert(resumes).values({ jobId: 3, approvedJson: '{}', approvedText: 'FOR JOB 3', approvedPdf: Buffer.from('%PDF-3'), approvedHash: '3', approvedAt: new Date(3), updatedAt: new Date(3) }).run();
  const version = () => h.db.select().from(profile).get()!.version;

  it('approve stores exactly what was shown (I3)', async () => {
    const v = await ready();
    const r = await svc.approve(v.hash!);
    expect(rows()).toEqual([{ id: 1, jobId: null, approvedJson: expect.any(String), approvedText: 'Alex Doe\nSpringfield\n555-0100 • alex@example.com\nSUMMARY\nI build web services.', approvedPdf: Buffer.from('%PDF-draft'), approvedHash: v.hash, approvedAt: new Date(7), updatedAt: new Date(7), draftJson: null, fileCleanedAt: null }]);
    expect(JSON.parse(rows()[0].approvedJson).sections[0].title).toBe('SUMMARY');
    expect(r).toMatchObject({ state: 'ready', hash: v.hash, approvedAt: new Date(7).toISOString(), changed: false });
    expect(printer).toHaveBeenCalledTimes(1);
  });

  it.each(['phone', 'record'])('a %s change between GET and POST is refused, nothing stored (I3)', async (what) => {
    const v = await ready();
    if (what === 'phone') setProfile({ applyJson: JSON.stringify({ fullName: 'Alex Doe', phone: '555-0199' }) });
    else setRecord(record('I run web services.'));
    expect((await ready()).state).toBe('ready'); // of what is there now, not what the person saw
    await expect(svc.approve(v.hash!)).rejects.toThrow(new ConflictException('It changed, look again.'));
    expect(rows()).toEqual([]);
  });

  it('a failed check cannot be approved or downloaded (I4)', async () => {
    outcome = async () => answer({ ok: false, pages: 1, why: 'order' });
    await svc.general();
    release();
    await new Promise((done) => setImmediate(done));
    await expect(svc.pdf()).rejects.toThrow(new ConflictException('There is no PDF to download.'));
    await expect(svc.approve(printed[0].hash)).rejects.toThrow(ConflictException);
    expect(rows()).toEqual([]);
    expect((await svc.general()).state).toBe('check-failed'); // neither took the failure from the page
    expect(printer).toHaveBeenCalledTimes(1);
  });

  it('a check that breaks is logged by its name only', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    outcome = async () => Promise.reject(new TypeError('Alex Doe said'));
    await svc.general();
    expect((await settle()).state).toBe('check-failed');
    expect(warn.mock.calls).toEqual([[{ event: 'resume-print', stage: 'check', error: 'TypeError' }]]);
    warn.mockRestore();
  });

  it('approve while printing waits, and looks again after (Review Focus 5)', async () => {
    await svc.general();
    const changed = expect(svc.approve(printed[0].hash)).rejects.toThrow(ConflictException);
    setRecord(record('I run web services.'));
    release();
    await new Promise((done) => setImmediate(done));
    release();
    await changed;
    expect(rows()).toEqual([]);
    setRecord(record());
    await svc.general();
    const waits = svc.approve(printed.at(-1)!.hash);
    await new Promise((done) => setImmediate(done));
    expect(rows()).toEqual([]);
    release();
    expect((await waits).approvedAt).not.toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it('approve while My career reads is refused (Review Focus 5)', async () => {
    const v = await ready();
    putCareer(h, { state: 'running', resumeHash: 'of another text' });
    await expect(svc.approve(v.hash!)).rejects.toThrow(ConflictException);
    expect(rows()).toEqual([]);
  });

  it('approve bumps once and wakes skills; the same words do not; new words do, on the one general row (I10)', async () => {
    const woken = vi.fn();
    profiles.onEffectiveChanged(woken);
    jobCopy();
    const from = version();
    await svc.approve((await ready()).hash!);
    expect([version() - from, woken.mock.calls.length]).toEqual([1, 1]);
    await svc.approve((await svc.general()).hash!);
    expect([version() - from, woken.mock.calls.length]).toEqual([1, 1]);
    setRecord(record('I run web services.'));
    await svc.approve((await ready()).hash!);
    expect([version() - from, woken.mock.calls.length]).toEqual([2, 2]);
    expect(rows().map((r) => r.approvedText.includes('I run') || r.approvedText)).toEqual(['FOR JOB 3', true]);
  });

  it('download gives the approved copy while it is the same print, the draft once changed', async () => {
    jobCopy();
    await expect(svc.pdf()).rejects.toThrow(ConflictException); // still printing
    expect((await settle()).state).toBe('ready');
    expect(await svc.pdf()).toEqual({ name: 'AD-Resume.pdf', bytes: Buffer.from('%PDF-draft') });
    copy(lined(printed[0]));
    h.db.update(resumes).set({ approvedHash: printed[0].hash }).run();
    expect(await svc.pdf()).toEqual({ name: 'AD-Resume.pdf', bytes: Buffer.from('%PDF-old') });
    setRecord(record('I run web services.'));
    await ready();
    expect(await svc.pdf()).toEqual({ name: 'AD-Resume.pdf', bytes: Buffer.from('%PDF-draft') });
  });

  it('a template-only change is not changed, but looks different: download gives the draft and it can be approved', async () => {
    const v = await ready();
    copy(lined(printed[0])); // approved under another template
    expect(await svc.general()).toMatchObject({ changed: false, looks: true });
    expect((await svc.pdf()).bytes.toString()).toBe('%PDF-draft');
    expect(await svc.approve(v.hash!)).toMatchObject({ changed: false, looks: false });
    expect(rows()[0]).toMatchObject({ approvedPdf: Buffer.from('%PDF-draft'), approvedHash: v.hash });
    // While a print is under way there is nothing to compare: the approved copy is served.
    h.db.update(resumes).set({ approvedHash: 'old-template' }).run();
    svc = new ResumesService(h, profiles, printer, home, () => 7);
    expect(await svc.general()).toMatchObject({ state: 'printing', changed: false, looks: false });
    expect((await svc.pdf()).bytes.toString()).toBe('%PDF-draft');
    h.db.update(resumes).set({ approvedPdf: Buffer.from('%PDF-old') }).run();
    expect((await svc.pdf()).bytes.toString()).toBe('%PDF-old');
  });

  const edited = () => record('I run web services.');
  const tick = () => new Promise((done) => setImmediate(done));

  it('current(record) with the switch off throws 404', () => {
    putCareer(h, { enabled: false });
    expect(() => svc.current(edited())).toThrow(NotFoundException);
    expect(printer).not.toHaveBeenCalled();
  });

  it('the stored print and a draft record print side by side, and neither is made again', async () => {
    await svc.general();
    const stored = release;
    expect((await svc.draftOf(edited())).view.state).toBe('printing');
    const draft = release;
    await svc.general();
    await svc.draftOf(edited());
    expect(printed.map((r) => r.lines.at(-1)!.text)).toEqual(['I build web services.', 'I run web services.']);
    stored();
    draft();
    await tick();
    expect(await svc.general()).toMatchObject({ state: 'ready', hash: printed[0].hash });
    expect((await svc.draftOf(edited())).view).toMatchObject({ state: 'ready', hash: printed[1].hash });
    expect(printer).toHaveBeenCalledTimes(2);
  });

  it('printed waits for the print, and two records waiting at once are each printed once', async () => {
    let done = 0;
    const first = svc.printed(edited()).finally(() => done++);
    const releaseFirst = release;
    const second = svc.printed(record('I test web services.'));
    await tick();
    expect(done).toBe(0);
    releaseFirst(); // its print has lost the slot to the second record's by now
    await tick();
    expect(printer).toHaveBeenCalledTimes(2);
    release();
    expect((await Promise.all([first, second])).map((d) => d.view.hash)).toEqual(printed.map((r) => r.hash));
  });

  it('a failed draft print is told to everyone waiting, once, then printed again', async () => {
    outcome = async () => answer({ ok: false, pages: 1, why: 'order' });
    const both = [svc.printed(edited()), svc.printed(edited())];
    await tick();
    release();
    expect((await Promise.all(both)).map((d) => d.view.state)).toEqual(['check-failed', 'check-failed']);
    expect(printer).toHaveBeenCalledTimes(1);
    outcome = async () => answer();
    expect((await svc.draftOf(edited())).view.state).toBe('printing');
    expect(printer).toHaveBeenCalledTimes(2);
  });

  it('a failed draft print is not printed again by a poll, only after printed() took the failure', async () => {
    outcome = async () => answer({ ok: false, pages: 1, why: 'order' });
    await svc.draftOf(edited());
    release();
    await tick();
    for (const n of [1, 2]) expect([n, (await svc.draftOf(edited())).view.state]).toEqual([n, 'check-failed']);
    expect(printer).toHaveBeenCalledTimes(1);
    expect((await svc.printed(edited())).view.state).toBe('check-failed');
    expect((await svc.draftOf(edited())).view.state).toBe('printing');
    expect(printer).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['only the draft holds', '\uE123', 'I build web\uE123 services.', 'Change this suggestion'],
    ['the record holds too', 'w', 'I test web services.', 'Change this line in My career'],
    ['neither record holds (a heading)', '\uE999', 'I test web services.', 'Change this line in My career'],
  ])('a draft print missing a character %s says what to change', async (_, char, words, what) => {
    outcome = async () => answer({ ok: false, pages: 1, why: 'char', char, line: 4, where: 's1' });
    const waits = svc.printed(record(words));
    await tick();
    release();
    expect((await waits).view.reason).toBe(`The resume font has no “${char}”. ${what}: “${words}”`);
  });

  it('a failed print that lost the draft slot leaves the newer print in it', async () => {
    outcome = async () => answer({ ok: false, pages: 1, why: 'order' });
    const old = svc.printed(edited());
    await tick();
    const first = release;
    outcome = async () => answer();
    await svc.draftOf(record('I test web services.'));
    first();
    expect((await old).view.state).toBe('check-failed');
    await svc.draftOf(record('I test web services.'));
    expect(printer).toHaveBeenCalledTimes(2);
  });

  it('after adoptDraftPrint the saved draft is not printed again', async () => {
    const waits = svc.printed(edited());
    await tick();
    release();
    const d = await waits;
    svc.adoptDraftPrint(d.print);
    setRecord(edited());
    expect(await svc.general()).toMatchObject({ state: 'ready', hash: d.view.hash });
    expect(printer).toHaveBeenCalledTimes(1);
  });

  it('approveRow writes the given draft as the general row, new or over the old one, and bumps nothing', async () => {
    jobCopy();
    const from = version();
    for (const [text, pdf] of [['I run web services.', '%PDF-one'], ['I test web services.', '%PDF-two']]) {
      outcome = async () => ({ pdf: Buffer.from(pdf), check: passed });
      const waits = svc.printed(record(text));
      await tick();
      release();
      const d = await waits;
      svc.approveRow(d);
      expect(rows().slice(1)).toEqual([{ id: 2, jobId: null, approvedJson: JSON.stringify(d.doc), approvedText: `Alex Doe\nSpringfield\n555-0100 • alex@example.com\nSUMMARY\n${text}`, approvedPdf: Buffer.from(pdf), approvedHash: d.view.hash, approvedAt: new Date(7), updatedAt: new Date(7), draftJson: null, fileCleanedAt: null }]);
      expect(d.view.hash).toBe(printed.at(-1)!.hash);
    }
    expect(rows()[0].approvedText).toBe('FOR JOB 3');
    expect(version()).toBe(from);
  });
});
