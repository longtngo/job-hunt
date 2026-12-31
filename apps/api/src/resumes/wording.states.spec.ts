import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readCareer } from '../career/state';
import { addMatches, ai, called, found, h, hold, make, MATCH, over, ready, REPLY_247, resumesSvc, row, runClock, start, stop, stored, svc } from './wording.test-helpers';

/** The draft row's states under a Find (I17): the cells the service and approve specs do not cover. */
describe('wording: the draft row while and after finding', () => {
  beforeEach(async () => {
    await start();
    runClock();
    // Kafka is nowhere on the resume, so a Find over the approved wording still has something to ask.
    addMatches({ ...MATCH, items: [...MATCH.items, { ...MATCH.items[0], name: 'Kafka', quote: 'Kafka', options: [{ skill: 'Kafka', match: 'yes', evidence: 'queues', listSkill: 'queues', proven: true }] }] });
  });
  afterEach(stop);

  const SECOND = { ...REPLY_247, changes: [{ ...REPLY_247.changes[0], reason: 'Second run.' }] };
  /** An approved draft over an earlier approved copy; returns the record as it was before the Approve. */
  const approved = async () => {
    await resumesSvc.approve((await resumesSvc.printed()).view.hash!);
    const before = readCareer(h).careerJson;
    await found();
    const v = await ready();
    await svc.approve({ updatedAt: v.updatedAt!, hash: v.hash! });
    return before;
  };
  const finding = async () => {
    const calls = ai.of('resumeWording').length;
    hold();
    await svc.find();
    await called(calls + 1);
  };
  const reply = async (o: unknown) => {
    ai.of('resumeWording').at(-1)!.reply(o);
    await over();
  };

  it('two tabs: a second find is 409, and the first run lands over the old draft', async () => {
    await found();
    await finding();
    const running = row();
    await expect(svc.find()).rejects.toMatchObject({ status: 409, message: 'New suggestions are being found.' });
    expect(row()).toEqual(running);
    await reply(SECOND);
    expect(ai.calls).toHaveLength(2);
    expect(row()).toMatchObject({ state: 'ready', error: null });
    expect(stored().changes[0].reason).toContain('Second run.');
  });

  it.each([
    ['Stop', () => svc.stop(), 'Stopped.'],
    ['a failure', () => ai.calls.at(-1)!.fail(new Error('boom')), 'Could not make suggestions: boom.'],
    ['a restart', () => {
      svc.onModuleDestroy();
      make().onModuleInit();
    }, 'Stopped by a restart.'],
  ])('approved, then %s while finding: it stays approved and Undo still works', async (_, event, error) => {
    const before = await approved();
    const kept = row()!;
    await finding();
    await event();
    await over();
    expect(row()).toMatchObject({ state: 'approved', error, draftJson: kept.draftJson, undoJson: kept.undoJson, updatedAt: kept.updatedAt });
    await svc.undo();
    expect(readCareer(h).careerJson).toBe(before);
  });

  it('approved, then a landed Find: Undo is refused while it runs, and gone after it', async () => {
    await approved();
    const kept = row()!;
    const record = readCareer(h).careerJson;
    await finding();
    await expect(svc.undo()).rejects.toThrow('New suggestions are being found.');
    expect(row()!.undoJson).toBe(kept.undoJson);
    await reply(SECOND);
    expect(row()).toMatchObject({ state: 'ready', error: null, undoJson: null, undoPdf: null });
    expect(row()!.draftJson).not.toBe(kept.draftJson);
    await expect(svc.undo()).rejects.toThrow('Undo is not possible.');
    expect(readCareer(h).careerJson).toBe(record);
  });
});
