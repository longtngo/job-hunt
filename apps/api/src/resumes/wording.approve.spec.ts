import { type Career, type Job, type ResumeWordingCall, type WordingChange, type WordingPut, type WordingView } from '@jh/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putCareer, readCareer } from '../career/state';
import { profile, resumeDrafts, resumes } from '../db/schema';
import { hashOf } from '../skills/state';
import { addMatches, ai, called, found, h, hold, holdPrints, line, printer, ready, record, REPLY_247, resumesSvc, row, runClock, setCheck, setClock, setRecord, start, stop, stored, svc, TEXT, tick } from './wording.test-helpers';

const NEW_LINE = 'Databases: PostgreSQL, Redis';
/** A second term the resume shows no trace of, so it is asked: its home is the skills list. */
const MATCH = (() => {
  const item = (name: string, evidence: string) => ({ name, need: 'required' as const, importance: 'core' as const, options: [{ skill: name, match: 'yes' as const, evidence, listSkill: evidence, proven: true }], similarOk: false, quote: name });
  return { items: [item('PostgreSQL', 'Postgres'), item('Kafka', 'queues')], mainLanguage: null, kindOfWork: null };
})();
const REPLY: ResumeWordingCall = { ...REPLY_247, homes: [{ term: 'Kafka', lineId: 'l1' }] };
const APPLY = { fullName: 'Alex Doe', phone: '555-0100', email: 'alex@example.com' };
/** A job, so a + has one to name. */
const JOB: Job = { id: 'j1', source: 'resume', status: 'in', onResume: 'yes', heads: { resume: { title: 'Engineer', employer: 'Acme', place: '', dates: 'Feb 2021 - May 2024' } }, picks: {}, lines: [line('b1', 'Ran the servers.')], skills: [] };
const withJob = (list?: string): Career => ({ ...record(list), jobs: [JOB] });
const JOB_TEXT = TEXT.replace('SKILLS', 'EXPERIENCE\nEngineer\nAcme • Feb 2021 - May 2024\n• Ran the servers.\nSKILLS');
const answer = (note = ''): WordingPut['missing'] => [{ term: 'Kafka', answer: { used: true, job: 'j1', note } }];

describe('wording: put, approve, undo, pdf', () => {
  beforeEach(async () => {
    await start();
    h.db.update(profile).set({ resumeText: JOB_TEXT }).where(eq(profile.id, 1)).run();
    putCareer(h, { resumeHash: hashOf(JOB_TEXT), careerJson: JSON.stringify(withJob()) });
    addMatches(MATCH);
    ai.plan = () => REPLY;
  });
  afterEach(stop);

  const general = () => h.db.select().from(resumes).get();
  /** The record, the approved row and the profile version: what only Approve and Undo may move. */
  const kept = () => [readCareer(h).careerJson, readCareer(h).version, general(), h.db.select().from(profile).get()!.version];
  const put = (v: WordingView, change: Partial<WordingPut['changes'][number]> = {}, missing: WordingPut['missing'] = []) =>
    svc.put({
      updatedAt: v.updatedAt!,
      changes: v.draft!.changes.map(({ id, text, checked, status, ask }: WordingChange) => ({ id, text, checked, status, ok: !!ask?.ok, ...change })),
      missing,
    });
  const look = async () => {
    await found();
    return ready();
  };
  const approve = (v: WordingView) => svc.approve({ updatedAt: v.updatedAt!, hash: v.hash! });
  /** An approved copy of the record as it is, as 246's Approve writes it. */
  const approve246 = async () => resumesSvc.approve((await resumesSvc.printed()).view.hash!);

  it('find, put, a + answer and get leave the record JSON and the resumes row byte-equal (I3)', async () => {
    await approve246();
    const before = kept();
    let v = await look();
    v = await put(v, { text: 'Databases: PostgreSQL, Redis, Valkey' });
    v = await put(v, {}, [{ term: 'Kafka', answer: { used: false } }]);
    await svc.get();
    await svc.pdf().catch(() => undefined);
    expect(kept()).toEqual(before);
  });

  it('put stores the answers and keeps the x terms, older ones too, until taken back', async () => {
    h.db.insert(resumeDrafts).values({ dismissedJson: '["cobol"]', updatedAt: new Date(1) }).run();
    let v = await look();
    setClock(9);
    v = await put(v, {}, [{ term: 'Kafka', answer: { used: false } }]);
    expect([v.updatedAt, v.draft!.missing[0].answer, row()!.dismissedJson]).toEqual([9, { used: false }, '["cobol","kafka"]']);
    await put(v, {}, [{ term: 'Kafka', answer: null }]);
    expect(row()!.dismissedJson).toBe('["cobol"]');
  });

  it('put with an old updatedAt is 409 Changed in another window, and a refused answer is 400: nothing written', async () => {
    const v = await look();
    const before = row()!.draftJson;
    await expect(put({ ...v, updatedAt: 1 }, { status: 'old' })).rejects.toMatchObject({ status: 409, message: 'Changed in another window.' });
    await expect(put(v, { text: '' })).rejects.toMatchObject({ status: 400, message: 'Type the text.' });
    await expect(put(v, {}, [{ term: 'Nothing', answer: null }])).rejects.toMatchObject({ status: 409 });
    expect(row()!.draftJson).toBe(before);
  });

  it('put, approve and undo are 409 while a Find runs, and pdf still gives the draft', async () => {
    const v = await look();
    hold();
    await svc.find();
    await called(2);
    const before = [kept(), row()!.draftJson];
    for (const call of [() => put(v, { status: 'old' }), () => approve(v), () => svc.undo()])
      await expect(call()).rejects.toThrow('New suggestions are being found. Stop to keep working on these.');
    expect((await svc.pdf()).bytes.toString()).toContain('%PDF-');
    expect([kept(), row()!.draftJson]).toEqual(before);
  });

  it('put and approve without a ready draft are 409', async () => {
    const none = { updatedAt: 1, hash: 'h' };
    await expect(svc.put({ updatedAt: 1, changes: [], missing: [] })).rejects.toThrow('It changed. Look again.');
    await expect(svc.approve(none)).rejects.toThrow('It changed. Look again.');
    await expect(svc.pdf()).rejects.toThrow('There is no PDF to download.');
    const v = await look();
    await approve(v);
    const after = await svc.get();
    // It is in the record already: applied again, its notes would print twice.
    await expect(svc.pdf()).rejects.toThrow('There is no PDF to download.');
    // An approved draft keeps what Undo gives back.
    await expect(put(after, { status: 'old' })).rejects.toThrow('It changed. Look again.');
    await expect(svc.approve({ updatedAt: after.updatedAt!, hash: v.hash! })).rejects.toThrow('It changed. Look again.');
  });

  it('approve applies the draft, stores the approved print, bumps the profile version, and no second print starts', async () => {
    await approve246();
    const v = await look();
    const [, version, , profileVersion] = kept();
    const prints = printer.mock.calls.length;
    const after = await approve(v);
    expect(after).toMatchObject({ state: 'approved', error: null });
    expect(readCareer(h).careerJson).toContain(NEW_LINE);
    expect(general()).toMatchObject({ approvedHash: v.hash, approvedPdf: Buffer.from(`%PDF-${v.hash}`) });
    expect(kept().filter((_, i) => i % 2)).toEqual([(version as number) + 1, (profileVersion as number) + 1]);
    expect(await resumesSvc.general()).toMatchObject({ state: 'ready', looks: false, changed: false, hash: v.hash });
    expect(printer).toHaveBeenCalledTimes(prints);
  });

  it('approve whose print lost the draft slot while it ran is stored, with no second print', async () => {
    let v = await found();
    const open = holdPrints();
    // A new draft print that stays in flight while another record takes the slot.
    v = await put(v, {}, answer());
    const going = svc.approve({ updatedAt: v.updatedAt!, hash: (await resumesSvc.draftOf(withJob(`${NEW_LINE}, Kafka`))).rendered!.hash });
    await tick();
    await resumesSvc.draftOf(withJob('Databases: Valkey'));
    open();
    await going;
    const prints = printer.mock.calls.length;
    expect(await resumesSvc.general()).toMatchObject({ state: 'ready', looks: false });
    expect(printer).toHaveBeenCalledTimes(prints);
  });

  it.each([
    ['a put in another window', async (v: WordingView) => {
      setClock(9);
      await put(v, { checked: NEW_LINE });
    }],
    ['a record edit that changes nothing printed', () => putCareer(h, { version: readCareer(h).version + 1 })],
    ['a line changed under the same version', () => putCareer(h, { careerJson: JSON.stringify(withJob('Databases: Postgres, Valkey')) })],
    ['a line that is gone', () => setRecord({ ...withJob(), lists: [] })],
    ['an upload text change, by trailing spaces only', () => h.db.update(profile).set({ resumeText: `${JOB_TEXT}  ` }).where(eq(profile.id, 1)).run()],
    ['other contact details', () => h.db.update(profile).set({ applyJson: JSON.stringify({ ...APPLY, city: 'Shelbyville' }) }).where(eq(profile.id, 1)).run()],
  ])('approve after %s is 409 and writes nothing (I4, I5)', async (_, change) => {
    const v = await look();
    await change(v);
    const before = [kept(), row()!.state, row()!.undoJson];
    await expect(approve(v)).rejects.toMatchObject({ status: 409, message: 'It changed. Look again.' });
    expect([kept(), row()!.state, row()!.undoJson]).toEqual(before);
  });

  it('approve with a hash the client did not see is 409', async () => {
    const v = await look();
    const before = kept();
    await expect(approve({ ...v, hash: 'other' })).rejects.toThrow('It changed. Look again.');
    expect(kept()).toEqual(before);
  });

  it('a print check failure writes nothing and says why; the next Approve prints again', async () => {
    let v = await found();
    setCheck({ ok: false, pages: 1, why: 'order' });
    // A new draft, so a new print.
    v = await put(v, {}, answer());
    await expect(approve({ ...v, hash: 'h' })).rejects.toThrow('The printed resume did not pass its check: The PDF did not come out right.');
    expect([general(), row()!.state]).toEqual([undefined, 'ready']);
    setCheck({ ok: true, pages: 1 });
    v = await ready();
    expect((await approve(v)).state).toBe('approved');
  });

  it('two Approves at once: one is refused, and Find may run afterwards', async () => {
    const v = await look();
    const [first, second] = await Promise.allSettled([approve(v), approve(v)]);
    expect([first.status, second]).toMatchObject(['fulfilled', { status: 'rejected', reason: { message: 'Your resume is being approved.' } }]);
    expect((await svc.find()).state).toBe('finding');
  });

  it('a refused Approve does not leave Find blocked', async () => {
    const v = await look();
    await expect(approve({ ...v, hash: 'other' })).rejects.toThrow();
    expect((await svc.find()).state).toBe('finding');
  });

  it('switch off while the print runs: nothing written (I16)', async () => {
    const v = await found();
    const open = holdPrints();
    await put(v, {}, answer());
    const at = (await svc.get()).updatedAt!;
    const before = kept();
    const going = svc.approve({ updatedAt: at, hash: 'h' });
    await tick();
    putCareer(h, { enabled: false });
    open();
    await expect(going).rejects.toMatchObject({ status: 409 });
    expect(kept()).toEqual(before);
  });

  it('switch off between the print and the transaction: nothing written (I16)', async () => {
    const v = await look();
    const before = kept();
    const printed = resumesSvc.printed.bind(resumesSvc);
    vi.spyOn(resumesSvc, 'printed').mockImplementationOnce(async (r) => {
      const d = await printed(r);
      putCareer(h, { enabled: false });
      return d;
    });
    await expect(approve(v)).rejects.toMatchObject({ status: 409 });
    expect(kept()).toEqual(before);
  });

  it('an open ask blocks approve and pdf with 409 naming the word (I11)', async () => {
    let v = await look();
    v = await put(v, { text: 'Databases: PostgreSQL, Redis, Valkey' });
    const before = kept();
    for (const call of [() => approve({ ...v, hash: 'h' }), () => svc.pdf()])
      await expect(call()).rejects.toMatchObject({ status: 409, message: 'Answer the question about Valkey first.' });
    expect(kept()).toEqual(before);
    v = await put(v, { ok: true });
    await ready();
    expect((await svc.pdf()).name).toBe('AD-Resume.pdf');
  });

  it('pdf is the draft as shown, not the stored record', async () => {
    const v = await look();
    expect(await svc.pdf()).toEqual({ name: 'AD-Resume.pdf', bytes: Buffer.from(`%PDF-${v.hash}`) });
  });

  it('undo restores career_json and the approved row byte-equal, with a + term and a note, and the draft as it was (I14)', async () => {
    await approve246();
    let v = await look();
    v = await put(v, { checked: `${NEW_LINE}, Kafka` }, answer('Built the queue.'));
    expect(v.draft!.changes.map((c) => [c.kind, c.job, c.plus, c.checked])).toEqual([['reworded', null, ['Kafka'], `${NEW_LINE}, Kafka`], ['added', 'j1', [], null]]);
    v = await ready();
    const [careerJson, , approved, profileVersion] = kept();
    const draft = stored();
    runClock();
    await approve(v);
    const undone = await svc.undo();
    expect([readCareer(h).careerJson, general()]).toEqual([careerJson, approved]);
    // Up twice: at Approve and at Undo.
    expect(h.db.select().from(profile).get()!.version).toBe((profileVersion as number) + 2);
    // Parsed: the rebase after Undo writes the keys in the schema's order.
    expect(stored()).toEqual(draft);
    expect(row()).toMatchObject({ state: 'ready', undoJson: null, undoPdf: null });
    expect(undone).toMatchObject({ state: 'ready', draft: { removed: 0 } });
    // And it can be approved again.
    expect((await approve(await ready())).state).toBe('approved');
  });

  it('undo when there was no approved row before deletes it, also after an approve with no change', async () => {
    let v = await look();
    v = await put(v, { status: 'old' });
    v = await ready();
    const version = readCareer(h).version;
    const careerJson = readCareer(h).careerJson;
    await approve(v);
    expect(readCareer(h).version).toBe(version);
    // Nothing moved but the state: a second Approve would write the Undo slot over.
    await expect(approve(v)).rejects.toThrow('It changed. Look again.');
    await svc.undo();
    expect([general(), readCareer(h).careerJson]).toEqual([undefined, careerJson]);
  });

  it.each([
    ['a record edit', () => setRecord(withJob('Databases: Valkey'))],
    ['246 approved another copy', async () => {
      setClock(30);
      h.db.update(profile).set({ applyJson: JSON.stringify({ ...APPLY, city: 'Shelbyville' }) }).where(eq(profile.id, 1)).run();
      await approve246();
    }],
    ['an upload text change', () => h.db.update(profile).set({ resumeText: `${JOB_TEXT}  ` }).where(eq(profile.id, 1)).run()],
  ])('undo after %s is 409 and writes nothing', async (_, change) => {
    await approve(await look());
    await change();
    const before = [kept(), row()!.state, row()!.undoJson];
    await expect(svc.undo()).rejects.toMatchObject({ status: 409, message: 'Your record changed since; Undo is not possible.' });
    expect([kept(), row()!.state, row()!.undoJson]).toEqual(before);
  });

  it('246 approve leaves a waiting draft alone', async () => {
    await look();
    const before = row();
    await approve246();
    expect(row()).toEqual(before);
  });
});
