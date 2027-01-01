import { Logger, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTimeout } from '../ai/tasks';
import { putCareer, readCareer } from '../career/state';
import { jobs, profile, resumeDrafts, skillList, skillMatches } from '../db/schema';
import { failure } from '../skills/skills.service';
import { skill } from '../skills/test-helpers';
import { hashOf } from '../skills/state';
import { addMatches, ai, called, found, h, hold, LIST_LINE, line, MATCH, over, record, REPLY_247, resumesSvc, row, setCheck, setPaused, setRecord, start, stop, stored, svc, TEXT, tick } from './wording.test-helpers';

describe('wording suggestions', () => {
  beforeEach(start);
  afterEach(stop);

  it('off: get, find, stop, put, approve, undo and pdf are 404 (I7)', async () => {
    addMatches();
    putCareer(h, { enabled: false });
    for (const call of [() => svc.get(), () => svc.find(), () => svc.stop(), () => svc.put({ updatedAt: 1, changes: [], missing: [] }), () => svc.approve({ updatedAt: 1, hash: 'h' }), () => svc.undo(), () => svc.pdf()])
      await expect(call()).rejects.toThrow(NotFoundException);
    expect(row()).toBeUndefined();
  });

  it('no skill matches: the view says so and find is 409', async () => {
    expect(await svc.get()).toMatchObject({ state: 'none', needsMatches: true, draft: null, doc: null, hash: null, updatedAt: null, error: null });
    await expect(svc.find()).rejects.toThrow('Needs skill checks on jobs first.');
    expect(row()).toBeUndefined();
  });

  it('find is 409 while an Approve runs', async () => {
    addMatches();
    svc.approving = true;
    await expect(svc.find()).rejects.toThrow('Your resume is being approved.');
    expect(row()).toBeUndefined();
  });

  it('find lands a draft: state ready, 1 change for PostgreSQL, the record untouched', async () => {
    addMatches();
    // A stored reply that no longer reads is skipped, not the end of the run.
    h.db.insert(jobs).values({ id: 4, url: 'https://jobs.example/4', urlKey: 'k4', status: 'new', statusChangedAt: new Date(1), createdAt: new Date(1) }).run();
    h.db.insert(skillMatches).values({ jobId: 4, replyJson: '{"items":7}' }).run();
    const before = readCareer(h).careerJson;
    hold();
    expect(await svc.find()).toMatchObject({ state: 'finding', draft: null });
    await called();
    ai.of('resumeWording')[0].reply(REPLY_247);
    await over();
    const v = await svc.get();
    expect(v).toMatchObject({
      state: 'ready', under: null, error: null, needsMatches: false, updatedAt: 7,
      lists: [{ id: 'l1', label: 'Databases' }], jobs: [],
    });
    expect(v.draft!.changes).toMatchObject([{ lineId: 'l1', text: 'Databases: PostgreSQL, Redis', terms: ['PostgreSQL'] }]);
    expect(v.ids).toEqual({ [v.draft!.changes[0].id]: 'l1' });
    expect(JSON.stringify(v.doc)).toContain('Databases: PostgreSQL, Redis');
    expect(v.contact).toEqual({ name: 'Alex Doe', city: 'Springfield', reach: '555-0100 • alex@example.com' });
    // The hash is the draft's print, not the stored record's.
    expect(v.hash).toEqual(expect.any(String));
    expect(v.hash).not.toBe((await resumesSvc.draftOf()).rendered!.hash);
    expect([readCareer(h).careerJson, row()!.recordVersion, row()!.madeAt]).toEqual([before, readCareer(h).version, new Date(7)]);
  });

  it.each([
    ['the city', 'I build web services in Springfield.', 'Springfield'],
    ['your name', 'I build web services with Alex.', 'Alex'],
  ])('a line with %s is not sent', async (_, summary, hidden) => {
    addMatches();
    setRecord(record(LIST_LINE, summary));
    await found();
    expect(ai.of('resumeWording')[0].prompt).toContain(LIST_LINE);
    expect(ai.of('resumeWording')[0].prompt).not.toContain(hidden);
  });

  it.each([
    ['the one switched off', JSON.stringify({ docker: { name: 'Docker', counts: 'never' } }), ['Docker']],
    ['all of My skills, when the switches cannot be read', 'nope', ['Kafka', 'Docker']],
  ])('asks about a new word My skills does not give: %s', async (_, editsJson, words) => {
    addMatches();
    h.db.insert(skillList).values({ id: 1, mode: 'on', listJson: JSON.stringify([skill('Kafka'), skill('Docker')]), editsJson }).run();
    ai.plan = () => ({ ...REPLY_247, changes: [{ ...REPLY_247.changes[0], text: 'Databases: PostgreSQL, Redis, Kafka, Docker' }] });
    expect((await found()).draft!.changes[0].ask).toEqual({ words, ok: false });
  });

  it('a skills list with no label is named as your skills list, not by its whole line', async () => {
    const resumeText = TEXT.replace(LIST_LINE, 'Postgres, Redis');
    h.db.update(profile).set({ resumeText }).run();
    putCareer(h, { resumeHash: hashOf(resumeText) });
    setRecord({ ...record(), lists: [line('l1', 'Postgres, Redis')] });
    addMatches();
    expect((await found()).lists).toEqual([{ id: 'l1', label: 'your skills list' }]);
  });

  it('a term kept off is not proposed again, and shows as earlier (I10)', async () => {
    addMatches();
    h.db.insert(resumeDrafts).values({ dismissedJson: '["postgresql"]', updatedAt: new Date(1) }).run();
    const v = await found();
    expect(v.draft).toMatchObject({ terms: [], changes: [], missing: [{ term: 'PostgreSQL', answer: { used: false } }] });
    // It is still sent, for a line to go on.
    expect(ai.of('resumeWording')[0].prompt).toContain('PostgreSQL');
  });

  it('Undo of "kept off" forgets the group\'s other names too, and no other term (I10)', async () => {
    // Kept off when "PostgreSQL 16" was the main spelling.
    const [item] = MATCH.items;
    addMatches({ ...MATCH, items: [item, { ...item, name: 'PostgreSQL 16' }] });
    h.db.insert(resumeDrafts).values({ dismissedJson: '["postgresql 16","kafka"]', updatedAt: new Date(1) }).run();
    const v = await found();
    expect(v.draft!.missing).toMatchObject([{ term: 'PostgreSQL', answer: { used: false } }]);
    // A save that takes nothing back keeps the old name too.
    const kept = await svc.put({ updatedAt: v.updatedAt!, changes: [], missing: [] });
    expect(JSON.parse(row()!.dismissedJson!)).toContain('postgresql 16');
    await svc.put({ updatedAt: kept.updatedAt!, changes: [], missing: [{ term: 'PostgreSQL', answer: null }] });
    expect(JSON.parse(row()!.dismissedJson!)).toEqual(['kafka']);
  });

  it('a save forgets no term a job\'s window kept off after the Find (J11)', async () => {
    const [item] = MATCH.items;
    addMatches({ ...MATCH, items: [{ ...item, name: 'Kafka', options: [{ skill: 'Kafka', match: 'yes', evidence: 'queues', listSkill: null, proven: false }] }] });
    const v = await found();
    expect(v.draft!.missing).toMatchObject([{ term: 'Kafka', answer: null }]);
    h.db.update(resumeDrafts).set({ dismissedJson: '["kafka"]' }).run();
    await svc.put({ updatedAt: v.updatedAt!, changes: [], missing: [] });
    expect(JSON.parse(row()!.dismissedJson!)).toEqual(['kafka']);
  });

  it('nothing to propose: an empty draft with no term, and no AI call', async () => {
    addMatches({ ...MATCH, items: [] });
    expect(await found()).toMatchObject({ state: 'ready', draft: { terms: [], changes: [], missing: [] } });
    expect(ai.calls).toEqual([]);
  });

  it('zero passing proposals: ready with 0 changes, the terms kept', async () => {
    addMatches();
    ai.plan = () => ({ ...REPLY_247, changes: [{ ...REPLY_247.changes[0], text: 'Databases: PostgreSQL, Redis, 40 more' }] });
    expect(await found()).toMatchObject({ state: 'ready', draft: { changes: [], terms: [{ term: 'PostgreSQL' }] } });
  });

  it('stop: 409 when nothing is found; with no draft it is stopped, with one the draft stays', async () => {
    addMatches();
    await expect(svc.stop()).rejects.toThrow('Nothing is being found.');
    hold();
    await svc.find();
    await called();
    expect(await svc.stop()).toMatchObject({ state: 'stopped', error: null, draft: null });
    expect(ai.calls[0].signal.aborted).toBe(true);
    ai.plan = () => REPLY_247;
    const draft = (await found()).draft;
    hold();
    await svc.find();
    await called(3);
    expect(await svc.stop()).toMatchObject({ state: 'ready', error: 'Stopped.', draft });
  });

  it('a stopped Find’s late reply is not written over the next one’s (I9)', async () => {
    addMatches();
    hold();
    await svc.find();
    await called();
    await svc.stop();
    await svc.find();
    await called(2);
    ai.of('resumeWording')[1].reply(REPLY_247);
    await over();
    const second = row()!.draftJson;
    ai.of('resumeWording')[0].reply({ changes: [], homes: [] });
    await tick();
    expect(row()!.draftJson).toBe(second);
    expect(stored().changes).toHaveLength(1);
  });

  it('a stopped Find’s late failure leaves the next one running (I9)', async () => {
    addMatches();
    hold();
    await svc.find();
    await called();
    await svc.stop();
    await svc.find();
    await called(2);
    ai.calls[0].fail(new Error('late'));
    await tick();
    expect(row()).toMatchObject({ findingAt: new Date(7), error: null });
  });

  it('a Find stopped before its call makes none', async () => {
    addMatches();
    const going = svc.find();
    const stopping = svc.stop();
    await Promise.all([going, stopping]);
    await tick();
    expect(ai.calls).toEqual([]);
  });

  it('shutdown aborts: a late reply writes nothing', async () => {
    addMatches();
    hold();
    await svc.find();
    await called();
    svc.onModuleDestroy();
    ai.calls[0].reply(REPLY_247);
    await tick();
    expect(row()).toMatchObject({ draftJson: null, state: 'none', error: null });
  });

  it.each([
    ['the switch went off', () => putCareer(h, { enabled: false }), 'Could not make suggestions: Optimized resumes is off.'],
    ['the upload changed', () => h.db.update(profile).set({ resumeText: `${TEXT} x` }).where(eq(profile.id, 1)).run(), 'Could not make suggestions: Your resume changed.'],
    ['the resume was replaced and read again', () => {
      h.db.update(profile).set({ resumeText: `${TEXT} x` }).where(eq(profile.id, 1)).run();
      putCareer(h, { resumeHash: hashOf(`${TEXT} x`) });
    }, 'Could not make suggestions: Your resume changed.'],
  ])('a reply after %s is discarded (I16)', async (_, change, error) => {
    addMatches();
    hold();
    await svc.find();
    await called();
    change();
    ai.calls[0].reply(REPLY_247);
    await over();
    expect(row()).toMatchObject({ draftJson: null, state: 'failed', error });
  });

  it('AI timeout: failed with the reason; a draft keeps its state', async () => {
    addMatches();
    svc.timeoutMs = 5;
    hold();
    await svc.find();
    await over();
    expect(row()).toMatchObject({ state: 'failed', draftJson: null });
    expect(row()!.error).toMatch(/^Could not make suggestions: Timed out .*[^.]\.$/);
    svc.timeoutMs = 60_000;
    ai.plan = () => REPLY_247;
    // The next Find clears the reason.
    const draft = (await found()).draft;
    expect(row()!.error).toBeNull();
    hold();
    // Find itself clears the reason, before any reply.
    h.db.update(resumeDrafts).set({ error: 'Stopped.' }).run();
    expect((await svc.find()).error).toBeNull();
    await svc.stop();
    ai.plan = () => new Error('boom.');
    expect(await found()).toMatchObject({ state: 'ready', error: 'Could not make suggestions: boom.', draft });
  });

  const BAD = { changes: 'secret words' };
  const logged = () => vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

  it('a reply of the wrong shape is asked for once more', async () => {
    addMatches();
    const warn = logged();
    ai.plan = () => (ai.calls.length === 1 ? BAD : REPLY_247);
    expect(await found()).toMatchObject({ state: 'ready', error: null, draft: { changes: [{ lineId: 'l1' }] } });
    expect(ai.calls).toHaveLength(2);
    expect(warn.mock.calls).toEqual([[{ event: 'resume-wording-reply-refused' }]]);
    warn.mockRestore();
  });

  it('two replies of the wrong shape fail in plain words, logged as such without the reply', async () => {
    addMatches();
    const warn = logged();
    ai.plan = () => BAD;
    expect(await found()).toMatchObject({ state: 'failed', error: 'Could not make suggestions: the AI reply could not be read.' });
    expect(ai.calls).toHaveLength(2);
    expect(warn.mock.calls.at(-1)).toEqual([{ event: 'resume-wording-failed', kind: 'bad_reply', ms: expect.any(Number) }]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret words');
    warn.mockRestore();
  });

  it('Stop as a bad reply lands asks no second time; Stop during the second try stops it', async () => {
    addMatches();
    const warn = logged();
    hold();
    await svc.find();
    await called();
    ai.calls[0].reply(BAD);
    await svc.stop();
    await tick();
    expect(ai.calls).toHaveLength(1);
    await svc.find();
    await called(2);
    ai.calls[1].reply(BAD);
    await called(3);
    expect(await svc.stop()).toMatchObject({ state: 'stopped', error: null });
    expect(ai.calls[2].signal.aborted).toBe(true);
    warn.mockRestore();
  });

  it('the time limit holds for both tries together', async () => {
    addMatches();
    const warn = logged();
    svc.timeoutMs = 1000;
    hold();
    const from = Date.now();
    await svc.find();
    await called();
    await new Promise((done) => setTimeout(done, 700));
    ai.calls[0].reply(BAD);
    await vi.waitFor(() => expect(row()!.findingAt).toBeNull(), { timeout: 3000 });
    // A second try with its own second would end after 1700 ms.
    expect(Date.now() - from).toBeLessThan(1500);
    expect(ai.calls).toHaveLength(2);
    // The whole limit is named, not what was left of it.
    expect(row()!.error).toBe(`Could not make suggestions: ${failure(new AiTimeout(1000)).error.replace(/\.+$/, '')}.`);
    warn.mockRestore();
  });

  it('a paused AI account makes no call and says why', async () => {
    addMatches();
    setPaused({ kind: 'ai_auth', message: '' });
    const v = await found();
    expect(v.error).toMatch(/^Could not make suggestions: Claude is logged out\./);
    expect(ai.calls).toEqual([]);
  });

  it.each([
    ['has no place for a line', () => setRecord({ ...record(), lists: [line('l1', 'Never in the file')] }), 'This line of your file has no place: “Databases: Postgres, Redis”.'],
    ['printed wrong', async () => {
      setCheck({ ok: false, pages: 1, why: 'order' });
      await resumesSvc.draftOf();
      await tick();
    }, 'The PDF did not come out right.'],
  ])('a general resume that %s fails the run with its reason', async (_, spoil, reason) => {
    addMatches();
    await spoil();
    await svc.find();
    await over();
    expect(row()).toMatchObject({ state: 'failed', error: `Could not make suggestions: ${reason}` });
    expect(ai.calls).toEqual([]);
  });

  it('a print that fails after the page took the failure still fails the run', async () => {
    addMatches();
    setCheck({ ok: false, pages: 1, why: 'order' });
    await resumesSvc.printed();
    // The page's read takes the failure: the next one prints again.
    await resumesSvc.general();
    await svc.find();
    await over();
    expect(row()).toMatchObject({ state: 'failed', error: 'Could not make suggestions: The PDF did not come out right.' });
    expect(ai.calls).toEqual([]);
  });

  it('get drops a change whose line changed since Find and says removed: 1 (I5)', async () => {
    addMatches();
    await found();
    // Another line changes: nothing is dropped, and the draft takes the new version.
    setRecord(record(LIST_LINE, 'I run web services.'));
    expect(await svc.get()).toMatchObject({ draft: { removed: 0, changes: [{ lineId: 'l1' }] } });
    expect(row()!.recordVersion).toBe(readCareer(h).version);
    setRecord(record('Databases: Postgres, Valkey'));
    expect(await svc.get()).toMatchObject({ draft: { removed: 1, changes: [] }, ids: {} });
    expect([stored().changes, row()!.recordVersion, row()!.updatedAt]).toEqual([[], readCareer(h).version, new Date(7)]);
    // Still told on the next read.
    expect((await svc.get()).draft!.removed).toBe(1);
    // A line gone with the version unchanged is saved too.
    await found();
    putCareer(h, { careerJson: JSON.stringify(record('Databases: Postgres, Memcached')) });
    await svc.get();
    expect([stored().changes, stored().removed]).toEqual([[], 1]);
  });

  it('get writes no draft while a Find runs', async () => {
    addMatches();
    await found();
    const before = row()!.draftJson;
    hold();
    await svc.find();
    setRecord(record('Databases: Postgres, Valkey'));
    expect(await svc.get()).toMatchObject({ state: 'finding', under: 'ready', draft: { removed: 1 } });
    expect(row()!.draftJson).toBe(before);
  });

  it('an approved draft keeps its changes', async () => {
    addMatches();
    await found();
    const before = row()!.draftJson;
    setRecord(record('Databases: PostgreSQL, Redis'));
    h.db.update(resumeDrafts).set({ state: 'approved', undoJson: JSON.stringify({ version: readCareer(h).version }) }).run();
    expect(await svc.get()).toMatchObject({ state: 'approved', doc: null, draft: { changes: [{ lineId: 'l1' }] } });
    expect(row()!.draftJson).toBe(before);
    h.db.update(resumeDrafts).set({ findingAt: new Date(1) }).run();
    expect(await svc.get()).toMatchObject({ state: 'finding', under: 'approved' });
  });

  it.each([
    ['a draft', '{}', 'ready', 'ready'],
    ['no draft', null, 'none', 'failed'],
  ] as const)('a restart while finding, with %s', (_, draftJson, state, after) => {
    h.db.insert(resumeDrafts).values({ draftJson, state, findingAt: new Date(1), updatedAt: new Date(1) }).run();
    svc.onModuleInit();
    expect(row()).toMatchObject({ findingAt: null, state: after, error: 'Stopped by a restart.' });
  });

  it('a restart leaves a row that was not finding', () => {
    h.db.insert(resumeDrafts).values({ state: 'ready', draftJson: '{}', error: null, updatedAt: new Date(1) }).run();
    svc.onModuleInit();
    expect(row()).toMatchObject({ state: 'ready', error: null });
  });
});

describe('wording suggestions: what the unit specs cannot see', () => {
  beforeEach(start);
  afterEach(stop);

  it('I8: a line with your LinkedIn name is not sent', async () => {
    addMatches();
    h.db.update(profile).set({ linkedinName: 'Jordan Reyes' }).where(eq(profile.id, 1)).run();
    setRecord(record(LIST_LINE, 'I build web services, says Jordan.'));
    await found();
    expect(ai.of('resumeWording')[0].prompt).toContain(LIST_LINE);
    expect(ai.of('resumeWording')[0].prompt).not.toContain('Jordan');
  });

  it('I9: a save clears the reason the last search ended with', async () => {
    addMatches();
    await found();
    h.db.update(resumeDrafts).set({ error: 'Stopped.' }).run();
    const v = await svc.get();
    await svc.put({ updatedAt: v.updatedAt!, changes: v.draft!.changes.map((c) => ({ id: c.id, text: c.text, checked: c.checked, status: c.status, ok: false })), missing: [] });
    expect(row()!.error).toBeNull();
  });

  it('I9: nothing runs between the abort check and the write, so a Stop queued with the reply finds nothing to stop', async () => {
    addMatches();
    hold();
    await svc.find();
    await called();
    const stopped = new Promise((done) => setImmediate(() => done(svc.stop().then(() => 'stopped', () => 'refused'))));
    ai.of('resumeWording')[0].reply(REPLY_247);
    expect(await stopped).toBe('refused');
  });
});
