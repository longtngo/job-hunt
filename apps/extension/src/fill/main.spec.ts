// @vitest-environment jsdom
// What fill.js adds around the engine: one per document, who hears what, and when the page is read again. The engine
// is a fake here; test/fill-run*.chrome.spec.ts runs the real one in the page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineIo } from './engine';

type Fake = { io: EngineIo; calls: string[] };
const made = vi.hoisted(() => [] as unknown[]) as Fake[];
const startFails = vi.hoisted(() => ({ on: false }));
vi.mock('./engine', () => ({
  createEngine: (io: EngineIo) => {
    const calls: string[] = [];
    made.push({ io, calls });
    const rec = (name: string) => (...args: unknown[]) => void calls.push([name, ...args].join(' '));
    return {
      start: async () => {
        calls.push('start');
        if (startFails.on) throw new Error('scan');
      },
      keep: (...args: unknown[]) => void calls.push(['keep', ...args].join(' ')),
      // As the engine: a Stop that finds a run tells the app.
      stop: () => {
        calls.push('stop');
        io.stop();
      },
      next: (after?: string) => (calls.push(`next ${after}`), 'none'),
      refresh: rec('refresh'), blur: rec('blur'), undo: rec('undo'), clearChanged: rec('clearChanged'), putBack: rec('putBack'), retry: rec('retry'), more: rec('more'), askLong: rec('askLong'), readPost: rec('readPost'), leave: rec('leave'),
    };
  },
}));

/** The tags on the fields, a fake too: what each run's were told. */
const drawn = vi.hoisted(() => [] as string[][]);
vi.mock('./overlay', () => ({
  createOverlay: () => {
    const calls: string[] = [];
    drawn.push(calls);
    return { draw: (name: string) => calls.push(`draw ${name}`), open: (id: string) => calls.push(`open ${id}`), destroy: () => calls.push('destroy') };
  },
}));

let sent: Array<{ type: string; state?: { name?: string } }>;
const listening = new Set<(m: unknown) => void>();
const toPage = (m: unknown) => [...listening].forEach((l) => l(m));
let observers: MutationObserver[] = [];

beforeEach(() => {
  delete (globalThis as { jhFill?: unknown }).jhFill;
  made.length = 0;
  drawn.length = 0;
  startFails.on = false;
  sent = [];
  listening.clear();
  document.body.innerHTML = '';
  const Real = MutationObserver;
  vi.stubGlobal('MutationObserver', class extends Real {
    constructor(cb: MutationCallback) {
      super(cb);
      observers.push(this);
    }
  });
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'x',
      onMessage: { addListener: (l: (m: unknown) => void) => listening.add(l) },
      sendMessage: async (m: (typeof sent)[number]) => void sent.push(m),
    },
  });
});
afterEach(() => {
  observers.forEach((o) => o.disconnect());
  observers = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const inject = async () => {
  vi.resetModules();
  await import('./main');
};
const run = (i = 0) => made[i];
const report = (name: string, i = 0) => run(i).io.report({ name });
const of = (type: string) => sent.filter((m) => m.type === type);
const names = () => of('fill-state').map((m) => m.state!.name);

describe('one engine per document', () => {
  it('a second injection while the run is at work starts nothing', async () => {
    await inject();
    await inject();
    report('undoing');
    await inject();
    expect([made.length, run().calls]).toEqual([1, ['start']]);
  });

  it('a press while an Undo waits starts nothing, also once the worker has said stop', async () => {
    await inject();
    toPage({ type: 'fill-stop' });
    report('undoing');
    await inject();
    expect(made).toHaveLength(1);
    report('undone');
    await inject();
    expect(made.map((m) => m.calls)).toEqual([['start', 'stop', 'keep', 'leave'], ['start']]);
  });

  it('a pageshow the page made up leaves the run alone', async () => {
    await inject();
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(run().calls).toEqual(['start']);
  });

  it.each(['done', 'ai-failed', 'stopped', 'undone', 'next-page', 'no-form', 'failed', 'offline'])('a press after %s starts a new one', async (name) => {
    await inject();
    report(name);
    await inject();
    expect(made.map((m) => m.calls)).toEqual([['start', 'keep', 'leave'], ['start']]);
  });

  it("a press after the worker's stop starts a new one, whatever the run still reports", async () => {
    await inject();
    toPage({ type: 'fill-stop' });
    report('working');
    await inject();
    expect(made).toHaveLength(2);
  });

  it('a replaced run reports nothing and stops nothing', async () => {
    await inject();
    report('done');
    await inject();
    report('working', 0);
    run(0).io.stop();
    expect([names(), of('fill-stop')]).toEqual([['done'], []]);
    report('working', 1);
    run(1).io.stop();
    expect([names(), of('fill-stop').length]).toEqual([['done', 'working'], 1]);
  });

  it('each run draws its own tags, under the name it reports; the old ones go', async () => {
    await inject();
    report('working');
    report('done');
    await inject();
    report('undone', 0);
    report('working', 1);
    expect(drawn).toEqual([['draw working', 'draw done', 'destroy'], ['draw working']]);
  });

  it('what one run wrote is there for the next, and a replaced one changes it no more', async () => {
    await inject();
    const el = document.body;
    const kept = (n: string) => ({ wrote: n }) as never;
    run(0).io.memory!.set(el, kept('first'));
    report('done');
    await inject();
    run(0).io.memory!.set(el, kept('late'));
    run(0).io.memory!.delete(el);
    expect(run(1).io.memory!.get(el)).toEqual({ wrote: 'first' });
    run(1).io.memory!.delete(el);
    expect(run(1).io.memory!.get(el)).toBeUndefined();
  });

  it('a start that throws says failed, and can be pressed again', async () => {
    startFails.on = true;
    await inject();
    await new Promise((r) => setTimeout(r));
    expect(names()).toEqual(['failed']);
    await inject();
    expect(made).toHaveLength(2);
  });
});

describe('a form in a frame', () => {
  it('the wall clock set back holds no question to the page around', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { top: {} });
    await inject();
    const ask = () => void run().io.topIdle!();
    ask();
    await vi.advanceTimersByTimeAsync(2_000);
    vi.setSystemTime(Date.now() - 3_600_000);
    ask();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(of('fill-quiet')).toHaveLength(2);
  });
});

describe('what reaches the engine', () => {
  it("the worker's stop is not sent back to it; a later stop of the engine's is", async () => {
    await inject();
    toPage({ type: 'fill-stop' });
    expect(of('fill-stop')).toEqual([]);
    run().io.stop();
    expect(of('fill-stop')).toHaveLength(1);
  });

  it('each fill-do, and nothing for another message', async () => {
    await inject();
    for (const what of ['undo', 'clear-changed', 'put-back', 'go', 'retry', 'more', 'job', 'add-job', 'submit']) toPage({ type: 'fill-do', what, id: 'jh-2' });
    toPage({ type: 'fill-ui' });
    toPage(null);
    expect(run().calls).toEqual(['start', 'undo', 'clearChanged', 'putBack jh-2', 'retry', 'more', 'askLong', 'readPost']);
    // `go` goes where the list says.
    expect(drawn).toEqual([['open jh-2']]);
  });

  it('a report says which press it is of, for what the bar keeps of one run', async () => {
    await inject();
    report('done');
    toPage({ type: 'fill-stop' });
    await inject();
    report('done', 1);
    // From the clock, so that a frame's new document does not count from where its last one did.
    const [a, b] = of('fill-state').map((m) => (m.state as { run: number }).run);
    expect([b - a, a > 1e12]).toEqual([1, true]);
  });

  it('a focusout the page made up counts for nothing', async () => {
    document.body.innerHTML = '<input data-jh-f="1">';
    await inject();
    document.querySelector('input')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(run().calls).toEqual(['start']);
  });
});

describe('the page is read again', () => {
  const settle = async (change: () => void) => {
    change();
    await vi.advanceTimersByTimeAsync(3_000);
    return run().calls.filter((c) => c.startsWith('refresh')).length;
  };
  beforeEach(async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="a" class="x"></div><div data-jh-corner id="ours"></div>';
    await inject();
  });
  const a = () => document.getElementById('a')!;

  it.each<[string, () => void, number]>([
    ['an element added', () => a().append(document.createElement('input')), 1],
    ['a class changed', () => (a().className = 'y'), 1],
    ['the same class written again', () => (a().className = 'x'), 0],
    ['the reader’s own mark', () => a().setAttribute('data-jh-f', '3'), 0],
    ['our corner changed', () => (document.getElementById('ours')!.className = 'y'), 0],
  ])('%s: %#', async (_name, change, want) => {
    expect(await settle(change)).toBe(want);
  });

  it('our own element coming and going is no change', async () => {
    const plus = document.createElement('span');
    plus.setAttribute('data-jh-plus', '');
    expect(await settle(() => a().append(plus))).toBe(0);
    expect(await settle(() => plus.remove())).toBe(0);
  });

  it('a page whose extension was reloaded is read no more', async () => {
    (chrome.runtime as { id?: string }).id = undefined;
    expect(await settle(() => a().append(document.createElement('input')))).toBe(0);
  });

  it('500 ms after the last change, and 2 s at the latest', async () => {
    const count = () => run().calls.filter((c) => c === 'refresh').length;
    a().append('x', document.createElement('i'));
    await vi.advanceTimersByTimeAsync(499);
    expect(count()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(count()).toBe(1);
    for (let i = 0; i < 9; i++) {
      a().append(document.createElement('i'));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(count()).toBe(2);
  });
});
