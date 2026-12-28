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

  it.each([['your own send', false, [{ youSent: true }]], ["the agent's release", true, []]] as const)('a move to confirm after %s records who sent', async (_n, releasing, want) => {
    const { runner, release } = pending();
    const records: object[] = [];
    Object.assign((runner as unknown as { o: { host: object } }).o.host, { record: (p: object) => void records.push(p) });
    Object.assign(runner as unknown as object, { releasing });
    const done = runner.close('timed-out');
    expect(records).toEqual(want); // ahead of the pages closing and the fields write
    release();
    await done;
    expect(records.filter((r) => 'youSent' in r)).toEqual(want);
  });

  it("a second call while an agent release's move to confirm is pending does not say you sent", async () => {
    const { runner, release } = pending();
    const records: object[] = [];
    Object.assign((runner as unknown as { o: { host: object } }).o.host, { record: (p: object) => void records.push(p) });
    const t = runner as unknown as { releasing: boolean; toConfirm: () => Promise<void> };
    t.releasing = true;
    const a = t.toConfirm();
    t.releasing = false;
    const b = t.toConfirm();
    release();
    await Promise.all([a, b]);
    expect(records.filter((r) => 'youSent' in r)).toEqual([]);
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

describe('the page a closed run was on', () => {
  const on = (url: string) => {
    const calls: unknown[] = [];
    const o = {
      host: { closed: (r: string) => calls.push(`closed ${r}`), record: (p: unknown) => calls.push(p), step: () => undefined },
      gate: { passes: () => [], forget: () => undefined, origins: () => [] },
    } as unknown as RunnerOpts;
    const runner = new Runner(o);
    const page = { url: () => url, close: async () => void calls.push('page closed') };
    Object.assign(runner as unknown as object, { runPage: page, pages: [page] });
    return { runner, calls };
  };

  it('close records lastUrl first, before it awaits anything', async () => {
    const { runner, calls } = on('https://ex.example/form?x=1');
    // A wall turn makes the close read the cookies before the pages close: a record after that await would be late.
    Object.assign(runner as unknown as object, { ctx: { cookies: async () => [], off: () => undefined }, wallStart: [], ended: { origins: [], cookies: [] } });
    const done = runner.close('timed-out');
    expect(calls).toEqual([{ lastUrl: 'https://ex.example/form?x=1' }]);
    await done;
    expect(calls).toEqual([{ lastUrl: 'https://ex.example/form?x=1' }, 'page closed', 'closed timed-out']);
  });

  const NOT_WEB = ['chrome-error://chromewebdata/', 'about:blank', 'data:text/html,https://ex.example/', 'blob:https://ex.example/1', 'file:///tmp/x'];

  it.each(NOT_WEB)('close records no lastUrl for %s', async (url) => {
    const { runner, calls } = on(url);
    await runner.close('timed-out');
    expect(calls).toEqual(['page closed', 'closed timed-out']);
  });

  it('close records nothing when the run never had a page', async () => {
    const { runner, calls } = on('https://ex.example/');
    Object.assign(runner as unknown as object, { runPage: undefined, pages: [] });
    await runner.close('timed-out');
    expect(calls).toEqual(['closed timed-out']);
  });

  it('a lastUrl write that throws still closes the page and frees the slot', async () => {
    const { runner, calls } = on('https://ex.example/form');
    (runner as unknown as { o: RunnerOpts }).o.host.record = () => { throw new Error('disk full'); };
    await runner.close('timed-out');
    expect(calls).toEqual(['page closed', 'closed timed-out']);
  });

  it.each(['http://ex.example/a', 'https://ex.example/form?x=1'])('the snapshot gives the live url %s', (url) => {
    expect(on(url).runner.snapshot().url).toBe(url);
  });

  it.each(NOT_WEB)('the snapshot gives no url for %s', (url) => {
    expect(on(url).runner.snapshot().url).toBeNull();
  });

  it('the snapshot gives no url before the run has a page', () => {
    const { runner } = on('https://ex.example/');
    Object.assign(runner as unknown as object, { runPage: undefined });
    expect(runner.snapshot().url).toBeNull();
  });
});
