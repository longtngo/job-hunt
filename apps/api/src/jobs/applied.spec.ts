import { describe, expect, it } from 'vitest';
import { applyRuns, jobs, statusEvents } from '../db/schema';
import { appliedAt, appliedOf } from './applied';
import { makeFixture } from './test-helpers';

const D = (n: number) => new Date(Date.UTC(2026, 11, n));
const row = (o: Partial<{ status: string; outcome: string | null; statusChangedAt: Date }> = {}) => ({ status: 'ingested', outcome: null, statusChangedAt: D(1), ...o });
const ev = (toStatus: string, n: number) => ({ toStatus, at: D(n) });
const run = (state: string, n: number) => ({ state, startedAt: D(n), endedAt: D(n), createdAt: D(n) });

describe('appliedAt', () => {
  it.each([
    ['an applied event', row(), [ev('applied', 4)], [], D(4)],
    ['Rejected with no applied event', row({ status: 'done', outcome: 'Rejected', statusChangedAt: D(6) }), [ev('done', 6)], [], D(6)],
    ['an Interviewing event', row({ status: 'interviewing' }), [ev('interviewing', 5)], [], D(5)],
    ['Undo of a submitted run (no event, the run stays)', row(), [], [run('submitted', 3)], D(3)],
    ['a submitting run (may have sent)', row(), [], [run('submitting', 3)], D(3)],
    ['the earliest of several', row({ status: 'done', outcome: 'Rejected', statusChangedAt: D(9) }), [ev('applied', 4)], [run('submitted', 2)], D(2)],
  ] as const)('%s: applied, not pending', (_l, j, events, runs, at) => {
    expect(appliedAt(j, [...events], [...runs])).toEqual({ at, pending: false });
  });
  it('a run at confirm alone is pending; with any sure signal it is not', () => {
    expect(appliedAt(row(), [], [run('confirm', 3)])).toEqual({ at: D(3), pending: true });
    expect(appliedAt(row(), [ev('applied', 5)], [run('confirm', 3)])).toEqual({ at: D(3), pending: false });
  });
  it.each([
    ['Abandoned with no run', row({ status: 'done', outcome: 'Abandoned' }), [ev('done', 6)], []],
    ['a not-sent run (closed, maybeSent kept)', row(), [], [run('closed', 3)]],
    ['done with no outcome', row({ status: 'done', outcome: null }), [ev('done', 6)], []],
    ['a run still queued', row(), [], [run('queued', 3)]],
  ] as const)('%s: null', (_l, j, events, runs) => {
    expect(appliedAt(j, [...events], [...runs])).toBeNull();
  });
});

describe('appliedOf', () => {
  it('reads events, the job row and apply runs for the given ids only', async () => {
    const f = await makeFixture();
    try {
      const [a, b, c] = f.svc.create(['https://a.com/1', 'https://b.com/2', 'https://c.com/3'], false).created.map((x) => x.id);
      f.handle.db.insert(statusEvents).values({ jobId: a, fromStatus: 'ingested', toStatus: 'applied', at: D(4) }).run();
      f.handle.db.insert(applyRuns).values({ jobId: b, state: 'closed', reason: 'not-sent', fieldsJson: JSON.stringify({ maybeSent: true }), createdAt: D(3) }).run();
      f.handle.db.insert(applyRuns).values({ jobId: a, state: 'submitted', createdAt: D(5) }).run();
      f.handle.db.insert(applyRuns).values({ jobId: c, state: 'submitted', createdAt: D(2) }).run();
      f.handle.db.update(jobs).set({ status: 'done', outcome: 'Rejected', statusChangedAt: D(7) }).run();
      const m = appliedOf(f.handle.db, [a, b]);
      expect([...m.keys()].sort()).toEqual([a, b]); // b: Rejected on the row; c: not asked
      expect(m.get(a)?.at).toEqual(D(4));
      expect(m.get(b)?.at).toEqual(D(7)); // not a's earlier event
      expect(appliedOf(f.handle.db, [])).toEqual(new Map());
      expect(appliedOf(f.handle.db, [c]).get(c)?.at).toEqual(D(2));
    } finally {
      f.cleanup();
    }
  });
});
