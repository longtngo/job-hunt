import { describe, expect, it } from 'vitest';
import { ApplyRunner as Runner, type RunnerOpts } from './runner';

/** The runner's close with no browser: a held page close stands for a slow Chrome. */
const make = () => {
  const closed: string[] = [];
  const o = {
    host: { closed: (r: string) => closed.push(r), record: () => undefined, step: () => undefined },
    gate: { passes: () => [], forget: () => undefined, origins: () => [] },
  } as unknown as RunnerOpts;
  const runner = new Runner(o);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  (runner as unknown as { pages: unknown[] }).pages.push({ close: () => held });
  return { runner, closed, release };
};

describe('Runner.close in flight', () => {
  it('a repeat close waits for the close in flight and closes once', async () => {
    const { runner, closed, release } = make();
    const first = runner.close('timed-out');
    let second = false;
    const again = runner.close('closed-by-you').then(() => (second = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(second).toBe(false);
    expect(closed).toEqual([]);
    release();
    await Promise.all([first, again]);
    expect(closed).toEqual(['timed-out']);
  });

  it('a repeat close after the close ended resolves at once', async () => {
    const { runner, closed, release } = make();
    release();
    await runner.close('crash');
    await runner.close('closed-by-you');
    expect(closed).toEqual(['crash']);
  });
});

describe('Runner.close during a maybe-sent move to confirm', () => {
  const pending = () => {
    const calls: string[] = [];
    const o = {
      host: { closed: (r: string) => calls.push(`closed ${r}`), record: () => undefined, step: () => undefined, setState: (st: string) => calls.push(`state ${st}`), changed: () => undefined },
      gate: { passes: () => [], forget: () => undefined, origins: () => [], dropBodies: () => undefined },
    } as unknown as RunnerOpts;
    const runner = new Runner(o);
    let release!: () => void;
    (runner as unknown as { pages: unknown[] }).pages.push({ close: () => new Promise<void>((r) => (release = r)) });
    (runner as unknown as { maybeSent: boolean }).maybeSent = true;
    return { runner, calls, release: () => release() };
  };

  it('a repeat close joins the pending confirm: the run ends at confirm, never closed', async () => {
    const { runner, calls, release } = pending();
    const a = runner.close('timed-out');
    const b = runner.close('closed-by-you');
    release();
    await Promise.all([a, b]);
    expect(calls).toEqual(['state confirm']);
  });

  it('not-sent still closes once the confirm has landed', async () => {
    const { runner, calls, release } = pending();
    const a = runner.close('timed-out');
    release();
    await a;
    await runner.close('not-sent');
    expect(calls).toEqual(['state confirm', 'closed not-sent']);
  });

  it('not-sent closes even while the move to confirm is pending', async () => {
    const { runner, calls, release } = pending();
    const a = runner.close('timed-out');
    const b = runner.close('not-sent');
    release();
    await Promise.all([a, b]);
    expect(calls).toContain('closed not-sent');
  });

  it('once the confirm has landed the pending guard is off: a repeat close takes the existing close path (unchanged)', async () => {
    const { runner, calls, release } = pending();
    const a = runner.close('timed-out');
    release();
    await a;
    await runner.close('closed-by-you');
    expect(calls).toEqual(['state confirm', 'closed closed-by-you']);
  });
});
