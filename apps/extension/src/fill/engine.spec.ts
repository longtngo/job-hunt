// One run of the engine over a fake page: every element holds its own value, every call outside goes through `io`.
import type { Field } from '@jh/shared/form-scan';
import type { FillItem, FillReply } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allChecked, counts, createEngine, whose, type Entry, type EngineIo } from './engine';
import type { Result, Target } from './write';

type El = { value: string; isConnected: boolean };
type Q = Partial<Field> & { id: string; el?: El };
type Report = { name: string; more: number; entries: Entry[]; maybe?: unknown };

const el = (value = ''): El => ({ value, isConnected: true });
const at = (t: Target) => t.el as unknown as El;

const fill = (id: string, value = `v-${id}`, from: 'details' | 'ai' = 'details'): FillItem => ({ id, required: true, state: 'fill', value, from });
const ai = (id: string, value = `v-${id}`) => fill(id, value, 'ai');
const pending = (id: string, essay = false): FillItem => ({ id, required: true, state: 'pending', essay });
const leftItem = (id: string, why: 'needs-job' | 'pay' | 'needs-resume' = 'pay'): FillItem => ({ id, required: true, state: 'left', why });
const reply = (id: string, ...items: FillItem[]): FillReply => ({ id, job: null, items });

/** The page, the app and the worker, all in memory. */
function world(...qs: Q[]) {
  const w = {
    page: 'greenhouse acme 1',
    list: [] as (Q & { el: El })[],
    asks: [] as Field[][],
    writes: [] as string[],
    restores: [] as string[],
    reports: [] as Report[],
    log: [] as string[],
    stops: 0,
    /** What the app answers to the n-th ask; by default every field at once, from the details. */
    answer: (fields: Field[], n: number): FillReply => reply(`r${n}`, ...fields.map((f) => fill(f.id))),
    polled: { replies: [], gone: [], failed: [] } as { replies: FillReply[]; gone: string[]; failed: string[] } | undefined,
    add(q: Q) {
      const full = { ...q, el: q.el ?? el(q.value) };
      w.list.push(full);
      return full;
    },
    value: (id: string) => w.list.find((q) => q.id === id)?.el.value,
    /** When the person last did something in each element. */
    hands: new Map<El, number>(),
    /** When the person last entered or picked a value in each, and last did anything anywhere. */
    gives: new Map<El, number>(),
    acted: -Infinity,
    /** A click or a key elsewhere on the page. */
    act: () => void (w.acted = performance.now()),
    /** A key in a field that enters nothing. */
    key(id: string) {
      w.hands.set(w.list.find((q) => q.id === id)!.el, performance.now());
      w.act();
    },
    /** The person picks what stands there. */
    pick(id: string) {
      w.gives.set(w.list.find((q) => q.id === id)!.el, performance.now());
      w.key(id);
    },
    /** The person types this. */
    set(id: string, value: string) {
      w.pick(id);
      w.page_(id, value);
    },
    /** The page makes its field read this, with no event of the person's. */
    page_(id: string, value: string) {
      const q = w.list.find((x) => x.id === id);
      if (q) q.el.value = value;
    },
  };
  qs.forEach((q) => w.add(q));
  const field = (q: Q & { el: El }): Field => ({
    kind: 'text', label: `Q ${q.id}`, name: q.id, required: true, options: [], stamped: false, userValue: false, formValue: '',
    attrs: '', placeholder: null, section: '', ...q, value: q.el.value,
  });
  const write = async (t: Target, item: FillItem): Promise<Result> => {
    w.writes.push(t.field.id);
    w.log.push(`write ${t.field.id}`);
    if (at(t).value !== '') return 'busy';
    at(t).value = item.state === 'file' ? item.name : item.state === 'fill' ? item.value : '';
    return 'ok';
  };
  const restore = async (t: Target, was: string) => {
    w.restores.push(t.field.id);
    w.log.push(`restore ${t.field.id}`);
    at(t).value = was;
    return true;
  };
  const io = {
    readFields: vi.fn(() => w.list.filter((q) => q.el.isConnected).map(field)),
    element: (id: string) => w.list.find((q) => q.id === id && q.el.isConnected)?.el as unknown as Element,
    writeField: vi.fn<EngineIo['writeField']>(write),
    readBack: (t: Target) => (at(t).isConnected ? at(t).value : ''),
    touched: (t: Target, since: number) => (w.hands.get(at(t)) ?? -Infinity) >= since,
    gave: (t: Target, since: number) => (w.gives.get(at(t)) ?? -Infinity) >= since,
    gestureSince: (since: number) => w.acted >= since,
    restore: vi.fn(restore),
    // The one other element that reads the same, as write.ts finds it.
    locate: vi.fn((t: Target, _fields?: Field[]) => {
      const same = w.list.filter((q) => {
        const f = field(q);
        return q.el.isConnected && f.kind === t.field.kind && f.name === t.field.name && f.label === t.field.label && f.section === t.field.section;
      });
      if (same.length !== 1) return 'gone' as const;
      t.el = same[0].el as unknown as Element;
      return { field: field(same[0]), els: [] };
    }),
    held: vi.fn(() => false),
    idle: vi.fn(async () => void w.log.push('idle')),
    ask: vi.fn(async (fields: Field[]) => {
      w.asks.push(fields);
      return { ok: true as const, reply: w.answer(fields, w.asks.length) };
    }),
    poll: vi.fn(async () => w.polled),
    stop: () => void w.stops++,
    report: (s: Record<string, unknown>) => void w.reports.push(s as unknown as Report),
    wait: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    clock: () => Date.now(),
    page: () => w.page,
  } satisfies EngineIo;
  const engine = createEngine(io);
  return Object.assign(w, {
    io,
    engine,
    write,
    restore,
    state: (id: string) => engine.entries().find((e) => e.id === id)?.state,
    why: (id: string) => engine.entries().find((e) => e.id === id)?.why,
    states: () => Object.fromEntries(engine.entries().map((e) => [e.id, e.state])),
    last: () => w.reports.at(-1)?.name,
    asked: (n: number) => w.asks[n]?.map((f) => f.id),
    async start() {
      void engine.start();
      await vi.advanceTimersByTimeAsync(0);
    },
    /** Time passes: polls, retries and the rescan after our writes. */
    run: (ms = 2_000) => vi.advanceTimersByTimeAsync(ms),
  });
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('start', () => {
  it('asks at once for every open field, writes the details and marks each, then the AI answers as they come', async () => {
    const w = world({ id: 'a' }, { id: 'b', kind: 'textarea' }, { id: 'c', value: 'Own Typed' });
    w.answer = () => reply('r1', fill('a', 'Secret Name'), pending('b', true));
    await w.start();
    expect(w.asked(0)).toEqual(['a', 'b']);
    expect(w.states()).toEqual({ a: 'yours', b: 'writing', c: 'typed' });
    expect(w.last()).toBe('working');
    w.polled = { replies: [reply('r1', fill('a', 'Secret Name'), { ...ai('b', 'Secret Essay'), quote: 'Secret Quote' } as FillItem)], gone: [], failed: [] };
    await w.run();
    expect(w.states()).toEqual({ a: 'yours', b: 'ai', c: 'typed' });
    expect(w.writes).toEqual(['a', 'b']);
    expect(w.value('c')).toBe('Own Typed');
    expect(w.last()).toBe('done');
    expect(w.engine.entries().find((e) => e.id === 'b')).toMatchObject({ long: true, quote: 'Secret Quote' });
    expect(JSON.stringify(w.reports)).not.toMatch(/Secret|Own Typed/);
    expect(w.reports.at(-1)?.entries.map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });

  it('a saved answer keeps its question, which stays out of the reports, until a later answer takes its place', async () => {
    const w = world({ id: 'a' });
    w.answer = (_f, n) => reply(`r${n}`, n === 1 ? ({ ...ai('a'), quote: 'Secret Quote', basis: 'saved', saved: 'Secret Question' } as FillItem) : ai('a'));
    w.io.writeField.mockImplementation(async () => 'busy');
    await w.start();
    expect(w.engine.entries()[0]).toMatchObject({ basis: 'saved', saved: 'Secret Question' });
    await w.run(61_000);
    expect(w.reports.at(-1)?.entries[0]).toMatchObject({ why: 'busy', basis: 'saved' });
    expect(JSON.stringify(w.reports)).not.toMatch(/Secret/);
    w.io.writeField.mockImplementation(w.write);
    void w.engine.retry();
    await w.run();
    expect(w.state('a')).toBe('ai');
    expect(w.engine.entries()[0]).toEqual(expect.not.objectContaining({ basis: 'saved' }));
    expect([w.engine.entries()[0].saved, w.engine.entries()[0].quote]).toEqual([undefined, undefined]);
  });

  it('a self-ID answer stays with its entry and out of the reports, until a later answer takes its place', async () => {
    const w = world({ id: 'a' });
    w.answer = (_f, n) => reply(`r${n}`, n === 1 ? ({ ...ai('a'), basis: 'self-id', answer: 'Secret Self' } as FillItem) : ai('a'));
    w.io.writeField.mockImplementation(async () => 'busy');
    await w.start();
    expect(w.engine.entries()[0]).toMatchObject({ basis: 'self-id', answer: 'Secret Self' });
    await w.run(61_000);
    expect(JSON.stringify(w.reports)).not.toMatch(/Secret/);
    w.io.writeField.mockImplementation(w.write);
    void w.engine.retry();
    await w.run();
    expect(w.engine.entries()[0].answer).toBeUndefined();
  });

  it('a second press does nothing, and a page with no field says so', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    await w.start();
    expect(w.asks).toHaveLength(1);
    expect(w.engine.entries().map((e) => [e.id, e.state])).toEqual([['a', 'yours'], ['b', 'yours']]);
    const none = world();
    await none.start();
    expect([none.asks.length, none.last()]).toEqual([0, 'no-form']);
  });

  it('a react-select box goes in the first ask with the options the read gave', async () => {
    const w = world({ id: 'a' }, { id: 'b', kind: 'combobox', chosen: [], options: ['Yes', 'No'] }, { id: 'c', kind: 'combobox', chosen: [] }, { id: 'd', kind: 'combobox' });
    await w.start();
    expect(w.asks).toHaveLength(1);
    expect(w.asks[0].map((f) => [f.id, f.options])).toEqual([['a', []], ['b', ['Yes', 'No']], ['c', []], ['d', []]]);
    expect(w.states()).toEqual({ a: 'yours', b: 'yours', c: 'yours', d: 'yours' });
  });

  it('a label of 300 is marked cut, and the largest list is dropped from a body that is too big', async () => {
    const big = (n: number) => Array.from({ length: n }, (_, i) => `${i}`.padEnd(1_000, 'x'));
    const w = world({ id: 'a', label: 'l'.repeat(300) }, { id: 'b', kind: 'select', options: big(1_500) }, { id: 'c', kind: 'select', options: big(500) }, { id: 'd', label: 'l'.repeat(299) });
    await w.start();
    expect(w.asks[0].map((f) => [f.id, (f as { cut?: true }).cut === true, f.options.length])).toEqual([['a', true, 0], ['b', true, 0], ['c', false, 500], ['d', false, 0]]);
  });

  it('the app not reached: every open field is left, and retry asks for them again', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c', value: 'mine' });
    w.io.ask.mockImplementationOnce(async () => ({ ok: false, why: 'offline' }) as never);
    await w.start();
    expect(w.states()).toEqual({ a: 'left', b: 'left', c: 'typed' });
    expect(w.last()).toBe('offline');
    w.set('b', 'typed since');
    void w.engine.retry();
    await w.run(0);
    expect(w.asked(0)).toEqual(['a']);
    expect(w.states()).toEqual({ a: 'yours', b: 'typed', c: 'typed' });
  });

  it('a later ask that fails is a line, not the AI not answering', async () => {
    const w = world({ id: 'a' });
    w.io.ask.mockImplementationOnce(async (f) => ({ ok: true, reply: w.answer(f, 1) }));
    w.io.ask.mockImplementationOnce(async () => ({ ok: false, why: 'offline' }) as never);
    await w.start();
    w.add({ id: 'b' });
    w.engine.refresh();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'yours', b: 'left' });
    expect([w.last(), w.why('b'), (w.reports.at(-1) as { down?: string }).down]).toEqual(['done', 'unreached', 'offline']);
  });
});

describe('the same posting', () => {
  it('another posting while the AI works: nothing is written, the runs are stopped', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    w.page = 'greenhouse acme 2';
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    expect(w.writes).toEqual([]);
    expect([w.last(), w.stops]).toEqual(['next-page', 1]);
  });

  it('is checked again in the task that writes, between two writes and before a retry', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.io.writeField.mockImplementationOnce(async (t, i) => {
      const r = await w.write(t, i as FillItem);
      w.page = 'elsewhere';
      return r;
    });
    await w.start();
    expect(w.writes).toEqual(['a']);
    expect(w.state('a')).toBe('yours');
    expect(w.last()).toBe('next-page');

    const busy = world({ id: 'a' }, { id: 'b' });
    busy.io.writeField.mockImplementationOnce(async () => 'busy');
    await busy.start();
    busy.page = 'elsewhere';
    await busy.run();
    expect(busy.writes).toEqual(['b']);
    expect(busy.value('a')).toBe('');
  });
});

describe('a write that cannot land', () => {
  it('busy is tried again after idle and does not hold the others', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.io.writeField.mockImplementationOnce(async () => 'busy');
    await w.start();
    expect(w.states()).toEqual({ a: 'writing', b: 'yours' });
    w.log.length = 0;
    await w.run(1_000);
    expect(w.log).toEqual(['write a']);
    expect(w.state('a')).toBe('yours');
    expect(w.io.idle).toHaveBeenCalled();
  });

  it('busy for 60 s: left', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.io.writeField.mockImplementation(async (t, i) => (t.field.id === 'a' ? 'busy' : w.write(t, i as FillItem)));
    await w.start();
    await w.run(59_000);
    expect(w.state('a')).toBe('writing');
    await w.run(3_000);
    expect([w.state('a'), w.why('a'), w.state('b'), w.last()]).toEqual(['left', 'busy', 'yours', 'done']);
  });

  it('gives up after 60 s even where idle never comes', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.io.writeField.mockImplementation(async () => 'busy');
    w.io.idle.mockImplementation(() => new Promise<undefined>(() => undefined));
    await w.start();
    await w.run(62_000);
    expect(w.states()).toEqual({ a: 'left', b: 'left' });
  });

  it('busy because the user typed there: the answer is dropped at once', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    w.set('a', 'mine');
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    await w.run(5_000);
    expect(w.states()).toEqual({ a: 'typed', b: 'ai' });
    expect(w.writes).toEqual(['a', 'b']);
  });

  it.each(['gone', 'not-seen', 'refused', 'throw'] as const)('%s leaves that field and writes the next', async (how) => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.io.writeField.mockImplementationOnce(async () => {
      if (how === 'throw') throw new Error('the page threw');
      return how;
    });
    await w.start();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'left', b: 'yours' });
    expect(w.why('a')).toBe(how === 'refused' || how === 'throw' ? 'refused' : 'not-seen');
    expect(w.last()).toBe('done');
  });

  it('a field the app leaves or keeps is not written, and a reply that skips one ends it', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = () => reply('r1', leftItem('a'), { id: 'b', required: true, state: 'keep' });
    await w.start();
    expect(w.writes).toEqual([]);
    expect([w.states(), w.why('a'), w.why('c')]).toEqual([{ a: 'left', b: 'typed', c: 'left' }, 'pay', 'ai-failed']);
  });
});

describe('Undo, Clear, Put back', () => {
  it('takes out what we wrote and leaves what the user changed or typed', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c', value: 'mine' }, { id: 'd' });
    await w.start();
    w.set('b', 'changed by user');
    w.log.length = 0;
    await w.engine.undo();
    expect(w.restores).toEqual(['a', 'd']);
    expect(w.log).toEqual(['restore a', 'restore d']);
    expect([w.value('a'), w.value('b'), w.value('c'), w.value('d')]).toEqual(['', 'changed by user', 'mine', '']);
    expect(w.states()).toEqual({ a: 'cleared', b: 'edited', c: 'typed', d: 'cleared' });
    expect([w.last(), w.stops]).toEqual(['undone', 0]);
  });

  it('a restore that fails once is tried again after idle; one that keeps failing is stuck and the rest still go', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = () => reply('r1', ai('a'), ai('b'), ai('c'));
    await w.start();
    await w.run(0);
    let held = true;
    w.io.restore.mockImplementation(async (t, was) => {
      if (t.field.id === 'a' && held) return (held = false);
      if (t.field.id === 'b') return false;
      if (t.field.id === 'c') throw new Error('page');
      return w.restore(t, was as string);
    });
    w.log.length = 0;
    await w.engine.undo();
    // The one that failed is tried again only after quiet.
    expect(w.log.slice(0, w.log.indexOf('restore a'))).toContain('idle');
    expect(w.states()).toEqual({ a: 'cleared', b: 'stuck', c: 'stuck' });
    expect(counts(w.engine.entries())).toMatchObject({ check: 2, left: 1 });
    w.engine.check('b');
    expect(counts(w.engine.entries())).toMatchObject({ check: 1 });
    expect(w.state('b')).toBe('stuck');
  });

  it('Put back while Undo still runs ends the Undo there, and Stop changes nothing after it', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    await w.start();
    let go!: () => void;
    w.io.restore.mockImplementationOnce(w.restore);
    w.io.restore.mockImplementationOnce((t, was) => new Promise<boolean>((r) => (go = () => void w.restore(t, was as string).then(r))));
    const undone = w.engine.undo();
    await w.run(0);
    w.engine.stop();
    expect(w.last()).toBe('undoing');
    const back = w.engine.putBack();
    go();
    await Promise.all([undone, back]);
    expect(w.states()).toEqual({ a: 'yours', b: 'cleared', c: 'yours' });
    expect(w.value('c')).toBe('v-c');
  });

  it('a write on its way when Undo is pressed is taken out too', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    let land!: () => void;
    w.io.writeField.mockImplementationOnce((t, i) => new Promise<Result>((r) => (land = () => void w.write(t, i as FillItem).then(r))));
    await w.start();
    const undone = w.engine.undo();
    await w.run(0);
    land();
    await w.run(0);
    await undone;
    expect(w.value('a')).toBe('');
    expect(w.state('a')).toBe('cleared');
    expect(w.writes).toEqual(['a']);
    expect(w.why('b')).toBe('stopped');
  });

  it('Clear takes one out and Put back writes the same again, without the app', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = () => reply('r1', ai('a'), ai('b'), fill('c'));
    await w.start();
    await w.run(0);
    w.engine.check('b');
    await w.engine.clear('a');
    await w.engine.clear('b');
    expect(w.states()).toEqual({ a: 'cleared', b: 'cleared', c: 'yours' });
    expect(counts(w.engine.entries())).toMatchObject({ check: 0, left: 2 });
    w.log.length = 0;
    await w.engine.putBack('a');
    expect(w.log).toEqual(['write a']);
    expect(w.states()).toEqual({ a: 'ai', b: 'cleared', c: 'yours' });
    await w.engine.putBack();
    expect(w.states()).toEqual({ a: 'ai', b: 'checked', c: 'yours' });
    expect([w.value('a'), w.value('b'), w.asks.length]).toEqual(['v-a', 'v-b', 1]);
  });

  it('Put back after Undo restores all of them, and Clear leaves a changed one alone', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    await w.engine.undo();
    await w.engine.putBack();
    expect(w.states()).toEqual({ a: 'yours', b: 'yours' });
    expect(w.last()).toBe('done');
    w.set('a', 'theirs');
    await w.engine.clear('a');
    expect([w.value('a'), w.state('a'), w.value('b')]).toEqual(['theirs', 'edited', 'v-b']);
  });
});

describe('the AI part', () => {
  /** Two runs: r1 asks a and c, r2 the question the page then reveals. */
  const two = async () => {
    const w = world({ id: 'a' }, { id: 'c' });
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => (x.id === 'c' ? fill('c') : pending(x.id))));
    await w.start();
    w.add({ id: 'b' });
    w.engine.refresh();
    await w.run(0);
    return w;
  };

  it('a gone run ends it for every run, and retry sends only the open fields', async () => {
    const w = await two();
    expect(w.asks).toHaveLength(2);
    w.polled = { replies: [], gone: ['r2'], failed: [] };
    await w.run();
    expect([w.states(), w.why('a'), w.why('b'), w.last()]).toEqual([{ a: 'left', b: 'left', c: 'yours' }, 'ai-failed', 'ai-failed', 'ai-failed']);
    void w.engine.retry();
    await w.run(0);
    expect(w.asked(2)).toEqual(['a', 'b']);
    // The old runs are still in the worker's list: what it says of them is nothing to us.
    w.polled = { replies: [reply('r1', ai('a'))], gone: ['r1'], failed: ['r2'] };
    await w.run(12_000);
    expect(w.states()).toEqual({ a: 'writing', b: 'writing', c: 'yours' });
    w.polled = { replies: [reply('r3', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    expect(w.states()).toEqual({ a: 'ai', b: 'ai', c: 'yours' });
  });

  it('five failed polls in a row end it; four and a good one do not', async () => {
    const w = await two();
    const bad = { replies: [], gone: [], failed: ['r1'] };
    w.polled = bad;
    await w.run(8_000);
    w.polled = { replies: [], gone: [], failed: [] };
    await w.run();
    w.polled = undefined;
    await w.run(8_000);
    expect(w.last()).toBe('working');
    await w.run();
    expect([w.last(), w.state('a'), w.state('b'), w.why('a')]).toEqual(['done', 'left', 'left', 'unreached']);
    expect((w.reports.at(-1) as { down?: string }).down).toBe('offline');
  });

  it('300 s after the last item landed, not after the start', async () => {
    const w = await two();
    await w.run(200_000);
    w.polled = { replies: [reply('r1', ai('a'), fill('c'))], gone: [], failed: [] };
    await w.run();
    w.polled = { replies: [], gone: [], failed: [] };
    await w.run(296_000);
    expect(w.state('b')).toBe('writing');
    await w.run(6_000);
    expect([w.state('b'), w.state('a'), w.last()]).toEqual(['left', 'ai', 'ai-failed']);
  });

  it('a laptop that slept: judged by the clock at the next poll, after what that poll brought', async () => {
    const w = await two();
    vi.setSystemTime(Date.now() + 3_600_000);
    w.polled = { replies: [reply('r1', ai('a'), fill('c'))], gone: [], failed: [] };
    await w.run();
    expect([w.state('a'), w.state('b'), w.last()]).toEqual(['ai', 'writing', 'working']);
    vi.setSystemTime(Date.now() + 3_600_000);
    w.polled = { replies: [], gone: [], failed: [] };
    await w.run();
    expect([w.state('b'), w.last()]).toEqual(['left', 'ai-failed']);
  });

  it('Stop: nothing more is written, the worker is told once, and retry asks again', async () => {
    const w = await two();
    w.engine.stop();
    w.engine.stop();
    await w.run();
    expect(w.io.poll).not.toHaveBeenCalled();
    expect([w.stops, w.last(), w.why('a'), w.why('b')]).toEqual([1, 'stopped', 'stopped', 'stopped']);
    w.polled = { replies: [reply('r1', ai('a'))], gone: [], failed: [] };
    await w.run();
    expect(w.writes).toEqual(['c']);
    void w.engine.retry();
    await w.run(0);
    expect(w.asked(2)).toEqual(['a', 'b']);
  });

  it('a reply that arrives after Stop is dropped', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    let answer!: () => void;
    w.io.ask.mockImplementationOnce((f) => new Promise((r) => (answer = () => r({ ok: true, reply: w.answer(f, 1) }))));
    await w.start();
    expect(w.last()).toBe('working');
    w.engine.stop();
    answer();
    await w.run(0);
    expect([w.writes, w.stops, w.last()]).toEqual([[], 1, 'stopped']);
  });

  it.each(['refused', 'busy'] as const)('a write from before a Stop that ends %s leaves the new ask alone', async (how) => {
    const w = world({ id: 'a' }, { id: 'b' });
    let land!: () => void;
    w.io.writeField.mockImplementationOnce(() => new Promise<Result>((r) => (land = () => r(how))));
    await w.start();
    w.engine.stop();
    w.answer = (f) => reply('r2', ...f.map((x) => pending(x.id)));
    void w.engine.retry();
    await w.run(0);
    land();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'writing', b: 'writing' });
    // b was queued behind a: its old answer is not written.
    expect(w.writes).toEqual([]);
  });

  it.each([true, false])('an ask from before a Stop that answers after retry is dropped (ok %s)', async (ok) => {
    const w = world({ id: 'a' }, { id: 'b' });
    let answer!: () => void;
    w.io.ask.mockImplementationOnce((f) => new Promise((r) => (answer = () => r((ok ? { ok, reply: reply('old', ...f.map((x) => fill(x.id, 'stale'))) } : { ok, why: 'offline' }) as never))));
    await w.start();
    w.engine.stop();
    w.answer = (f) => reply('new', ...f.map((x) => pending(x.id)));
    void w.engine.retry();
    await w.run(0);
    answer();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'writing', b: 'writing' });
    expect(w.writes).toEqual([]);
  });

  it('a fifth failed poll from before a Stop does not end the new ask', async () => {
    const w = await two();
    w.polled = { replies: [], gone: [], failed: ['r1'] };
    await w.run(8_000);
    let fail!: () => void;
    w.io.poll.mockImplementationOnce(() => new Promise((r) => (fail = () => r(undefined))));
    await w.run();
    w.engine.stop();
    w.polled = { replies: [], gone: [], failed: [] };
    void w.engine.retry();
    await w.run(0);
    fail();
    await w.run(0);
    expect([w.state('a'), w.state('b'), w.last()]).toEqual(['writing', 'writing', 'working']);
  });

  it('asks again for the long answers that needed the job, only when told to', async () => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b' }, { id: 'c', kind: 'textarea' });
    w.answer = (f, n) => (n === 1 ? { ...reply('r1', leftItem('a', 'needs-job'), leftItem('b'), leftItem('c', 'needs-job')), maybe: { id: 7, title: 'T', company: 'C' } } : reply(`r${n}`, ...f.map((x) => ai(x.id))));
    await w.start();
    await w.run(10_000);
    expect(w.asks).toHaveLength(1);
    expect(w.reports.at(-1)?.maybe).toEqual({ id: 7, title: 'T', company: 'C' });
    void w.engine.askLong();
    await w.run(0);
    expect(w.asked(1)).toEqual(['a', 'c']);
    expect(w.states()).toEqual({ a: 'ai', b: 'left', c: 'ai' });
  });

  it('a yes to the job with nothing that waited for it still tells the app', async () => {
    const w = world({ id: 'a' });
    w.answer = () => reply('r1', fill('a'));
    await w.start();
    await w.run(10_000);
    void w.engine.askLong();
    await w.run(0);
    expect(w.asked(1)).toEqual([]);
  });

  it('what waits for a resume is asked again once one is chosen, and no poll of the first ask brings its question back', async () => {
    const ask = { ask: { what: 'a number changed' } }, used = { used: { source: 'general' as const, name: 'x.pdf' } };
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = (f, n) => (n === 1 ? { ...reply('r1', leftItem('a', 'needs-resume'), pending('b'), leftItem('c')), resume: ask } : { ...reply(`r${n}`, ...f.map((x) => ai(x.id))), resume: used });
    const told = () => (w.reports.at(-1) as { resume?: unknown }).resume;
    await w.start();
    await w.run(0);
    expect(told()).toEqual(ask);
    w.polled = { replies: [{ ...reply('r1', leftItem('a', 'needs-resume'), pending('b'), leftItem('c')), resume: ask }], gone: [], failed: [] };
    void w.engine.askResume();
    expect(told()).toBeUndefined();
    await w.run(10_000);
    expect(w.asked(1)).toEqual(['a']);
    expect(told()).toEqual(used);
    expect(w.state('a')).toBe('ai');
  });
});

describe('the page became another post of a job, or of none (backlog 69)', () => {
  const job = (id: number) => ({ id, title: `T${id}`, company: 'C', read: 'ready' as const });
  const file = (id: string): FillItem => ({ id, required: true, state: 'file', name: 'x.pdf', base64: '' });
  /** A form filled for job 1: its file, a detail, an AI answer, a saved answer and two drafts, one of them checked. */
  async function done() {
    const w = world({ id: 'cv', kind: 'file' }, { id: 'name' }, { id: 'years' }, { id: 'told' }, { id: 'why', kind: 'textarea' }, { id: 'more', kind: 'textarea' });
    const first = [file('cv'), fill('name'), ai('years'), { ...ai('told'), basis: 'saved', saved: 'Q' } as FillItem];
    w.answer = () => ({ ...reply('r1', ...first, pending('why', true), pending('more', true)), job: job(1) });
    w.polled = { replies: [{ ...reply('r1', ...first, ai('why'), ai('more')), job: job(1) }], gone: [], failed: [] };
    await w.start();
    await w.run(4_000);
    expect(w.states()).toEqual({ cv: 'yours', name: 'yours', years: 'ai', told: 'ai', why: 'ai', more: 'ai' });
    w.engine.check('more');
    w.polled = { replies: [], gone: [], failed: [] };
    w.answer = (f, n) => ({ ...reply(`r${n}`, ...f.map((x) => (x.id === 'cv' ? file('cv') : ai(x.id, `new-${x.id}`)))), job: job(2) });
    return w;
  }
  const how = (w: ReturnType<typeof world>) => w.io.ask.mock.calls.map((c) => (c as unknown[])[1]);

  it('the same resume: only the drafts not checked go, and are written again for the new job', async () => {
    const w = await done();
    void w.engine.relink(false);
    await w.run(4_000);
    expect([w.asked(1), how(w)[1]]).toEqual([['why'], undefined]);
    expect(['cv', 'name', 'years', 'why', 'more'].map(w.value)).toEqual(['x.pdf', 'v-name', 'v-years', 'new-why', 'v-more']);
    expect((w.reports.at(-1) as unknown as { job: { id: number } }).job.id).toBe(2);
  });

  it('another resume: its file and what was written from it go too, and the worker is told that the file is out', async () => {
    const w = await done();
    void w.engine.relink(true);
    await w.run(4_000);
    expect([w.asked(1), how(w)[1], w.restores]).toEqual([['cv', 'years', 'why'], 'out', ['cv', 'years', 'why']]);
    // With the old answers still in them, the app would take those for the person's own words.
    expect(w.asks[1].map((f) => f.value)).toEqual(['', '', '']);
    expect([w.value('told'), w.value('more'), w.value('years')]).toEqual(['v-told', 'v-more', 'new-years']);
    await w.run(10_000);
    expect(how(w).slice(2).every((x) => x === undefined)).toBe(true);
  });

  it.each([true, false])('another link while the first is still taking out (its resume: %s): all is asked for again, once, and the worker is told', async (second) => {
    const w = await done();
    let slow = true;
    w.io.restore.mockImplementation(async (t, was) => {
      if (t.field.id === 'years' && slow) { slow = false; await w.io.wait(3_000); }
      return w.restore(t, was);
    });
    void w.engine.relink(true);
    await w.run(1_000);
    void w.engine.relink(second);
    await w.run(20_000);
    expect(w.asks.slice(1).map((a) => a.map((f) => f.id))).toEqual([['cv', 'years', 'why']]);
    expect([how(w)[1], w.value('cv'), w.value('years')]).toEqual(['out', 'x.pdf', 'new-years']);
  });

  it('stopped while it was taking out: Try again ends it, for the new job', async () => {
    const w = await done();
    let slow = true;
    w.io.restore.mockImplementation(async (t, was) => {
      if (t.field.id === 'years' && slow) { slow = false; await w.io.wait(3_000); }
      return w.restore(t, was);
    });
    void w.engine.relink(true);
    await w.run(1_000);
    w.engine.stop();
    await w.run(8_000);
    expect(w.asks).toHaveLength(1);
    void w.engine.retry();
    await w.run(8_000);
    expect([how(w)[1], w.value('cv'), w.value('why')]).toEqual(['out', 'x.pdf', 'new-why']);
    expect((w.reports.at(-1) as unknown as { job: { id: number } }).job.id).toBe(2);
    const asks = w.asks.length;
    void w.engine.retry(); // ended: nothing of it is left
    await w.run(8_000);
    expect(w.asks).toHaveLength(asks);
  });

  it('linked again before the answers are back: what was taken out is still asked for, not kept to put back', async () => {
    const w = await done();
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => pending(x.id)));
    for (let i = 0; i < 2; i++) {
      void w.engine.relink(true);
      await w.run(4_000);
    }
    expect([w.asked(1), w.asked(2)]).toEqual([['cv', 'years', 'why'], ['cv', 'years', 'why']]);
  });

  it('a file that will not come out is said so, to the worker and in the bar', async () => {
    const w = await done();
    w.io.restore.mockImplementation(async (t, was) => (t.field.id === 'cv' ? false : w.restore(t, was)));
    void w.engine.relink(true);
    await w.run(10_000);
    expect([w.asked(1), how(w)[1], w.state('cv')]).toEqual([['years', 'why'], 'stuck', 'stuck']);
    expect((w.reports.at(-1) as unknown as { stuckFile: boolean }).stuckFile).toBe(true);
  });

  it('what the person changed stays, and a form with nothing to write again still learns its job', async () => {
    const w = await done();
    w.set('why', 'my own words');
    void w.engine.relink(false);
    await w.run(4_000);
    expect([w.asked(1), w.value('why')]).toEqual([[], 'my own words']);
    expect((w.reports.at(-1) as unknown as { job: { id: number } }).job.id).toBe(2);
  });

  it('a draft still on its way for the job before never lands', async () => {
    const w = world({ id: 'why', kind: 'textarea' });
    w.answer = (f, n) => (n === 1 ? { ...reply('r1', pending('why', true)), job: job(1) } : { ...reply(`r${n}`, ...f.map((x) => leftItem(x.id, 'needs-job'))) });
    await w.start();
    w.polled = { replies: [reply('r1', ai('why', 'for the old job'))], gone: [], failed: [] };
    void w.engine.relink(false);
    await w.run(10_000);
    expect([w.value('why'), w.why('why')]).toEqual(['', 'needs-job']);
  });
});

describe('reading the job post', () => {
  const needs = (w: ReturnType<typeof world>) => (w.answer = (f, n) => (n === 1 ? reply('r1', leftItem('a', 'needs-job'), fill('b')) : reply(`r${n}`, ...f.map((x) => ai(x.id)))));
  const job = (read: 'ready' | 'reading' | 'failed') => ({ id: 3, title: 'T', company: 'C', read });
  /** The app answers each reading (an ask of no fields) with the next of these; the last one holds. */
  const reads = (w: ReturnType<typeof world>, ...states: ('ready' | 'reading' | 'failed')[]) => {
    const usual = w.answer;
    let i = 0;
    w.answer = (f, n) => (f.length ? usual(f, n) : { ...reply(`r${n}`), job: job(states[Math.min(i++, states.length - 1)]) });
  };
  const post = (w: ReturnType<typeof world>) => (w.reports.at(-1) as unknown as { post?: string }).post;

  it('reads until the post is read, then asks again for what needed it', async () => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b' });
    needs(w);
    reads(w, 'reading', 'reading', 'ready');
    await w.start();
    void w.engine.readPost();
    await w.run(0);
    expect(post(w)).toBe('reading');
    await w.run(3_000);
    expect(post(w)).toBe('reading');
    await w.run(3_000);
    expect(post(w)).toBeUndefined();
    expect(w.asks.map((a) => a.length)).toEqual([2, 0, 0, 0, 1]);
    expect(w.states()).toEqual({ a: 'ai', b: 'yours' });
  });

  it.each([['the app says the read failed', 'failed' as const, 3], ['300 s have gone by', 'reading' as const, 151]])('gives up when %s', async (_n, state, asks) => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b' });
    needs(w);
    reads(w, 'reading', state);
    await w.start();
    void w.engine.readPost();
    await w.run(298_000);
    if (state === 'reading') expect(post(w)).toBe('reading');
    await w.run(4_000);
    expect(post(w)).toBe('failed');
    expect(w.asks).toHaveLength(asks);
    expect(w.why('a')).toBe('needs-job');
    // Asked once it is over, it stays over.
    await w.run(10_000);
    expect(w.asks).toHaveLength(asks);
  });

  it('a reading that answers after an Undo asks for nothing', async () => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b' });
    needs(w);
    await w.start();
    let answer: (v: never) => void = () => undefined;
    w.io.ask.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    void w.engine.readPost();
    await w.run(0);
    void w.engine.undo();
    answer({ ok: true, reply: { ...reply('r2'), job: job('ready') } } as never);
    await w.run(10_000);
    expect(w.asks.filter((a) => a.length)).toHaveLength(1);
    expect(w.last()).toBe('undone');
  });

  it('a second press while it reads starts no second reading', async () => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b' });
    needs(w);
    reads(w, 'reading');
    await w.start();
    void w.engine.readPost();
    void w.engine.readPost();
    await w.run(4_000);
    expect(w.asks.filter((a) => !a.length)).toHaveLength(3);
  });

  it.each([['an Undo', (w: ReturnType<typeof world>) => void w.engine.undo()], ['a new page', (w: ReturnType<typeof world>) => { w.page = 'greenhouse acme 2'; }]])('%s ends the reading', async (_n, end) => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b' });
    needs(w);
    reads(w, 'reading', 'reading', 'ready');
    await w.start();
    // Past our own look at the page after the writes, which would see a new page first.
    await w.run(1_000);
    void w.engine.readPost();
    await w.run(0);
    end(w);
    await w.run(20_000);
    expect(post(w)).toBeUndefined();
    // Nothing more is read, and the long answer is not asked for.
    expect(w.asks.filter((a) => !a.length).length).toBeLessThanOrEqual(1);
    expect(w.asks.filter((a) => a.length)).toHaveLength(1);
  });
});

describe('what the page reveals', () => {
  const reveal = (w: ReturnType<typeof world>, ...ids: string[]) => {
    ids.forEach((id) => w.add({ id }));
    w.engine.refresh();
  };
  const ids = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i}`);

  it('a required question is counted and sent by itself, an optional one is not', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => pending(x.id)));
    await w.start();
    w.add({ id: 'o', required: false });
    reveal(w, 'n');
    await w.run(0);
    expect(w.asked(1)).toEqual(['n']);
    expect(w.states()).toEqual({ a: 'writing', b: 'writing', n: 'writing' });
  });

  it('after our last write the page is read once more', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.add({ id: 'n' });
    await w.run(500);
    expect(w.asked(1)).toEqual(['n']);
  });

  it('ten fields by themselves, the rest wait for more', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    reveal(w, ...ids('n', 12));
    await w.run(0);
    expect(w.asked(1)).toEqual(ids('n', 10));
    reveal(w, 'z');
    await w.run(0);
    expect(w.asks).toHaveLength(2);
    expect([w.reports.at(-1)?.more, counts(w.engine.entries()).left]).toEqual([3, 3]);
    void w.engine.more();
    await w.run(0);
    expect(w.asked(2)).toEqual(['n10', 'n11', 'z']);
  });

  it('three times by themselves, the fourth waits', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    for (const id of ids('n', 4)) {
      reveal(w, id);
      await w.run(0);
    }
    expect(w.asks).toHaveLength(4);
    expect([w.state('n3'), w.why('n3')]).toEqual(['left', 'more']);
  });

  it('after a failure or a Stop nothing is sent by itself; retry takes them', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => pending(x.id)));
    await w.start();
    w.polled = { replies: [], gone: ['r1'], failed: [] };
    await w.run();
    reveal(w, 'n');
    expect([w.asks.length, w.why('n')]).toEqual([1, 'ai-failed']);
    w.engine.stop();
    reveal(w, 'm');
    expect([w.asks.length, w.why('m')]).toEqual([1, 'stopped']);
    void w.engine.retry();
    await w.run(0);
    expect(w.asked(1)).toEqual(['a', 'b', 'n', 'm']);
  });

  it('a label that counts down on the same element is one question, sent once', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => pending(x.id)));
    await w.start();
    w.list[0] = { ...w.list[0], id: 'a2', label: '499 left' };
    w.engine.refresh();
    await w.run(0);
    expect(w.asks).toHaveLength(1);
    expect(w.states()).toEqual({ a2: 'writing', b: 'writing' });
  });

  it('a vanished field leaves the count; the one that stands in its place is counted', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = () => reply('r1', leftItem('a'), leftItem('b'), leftItem('c'));
    await w.start();
    w.list[0].el.isConnected = false;
    w.list[1].el.isConnected = false;
    reveal(w, 'n');
    expect(Object.keys(w.states())).toEqual(['c', 'n']);
    expect(counts(w.engine.entries()).left + counts(w.engine.entries()).writing).toBe(2);
  });

  it('a redrawn field is matched again and counted as open; it is not sent again', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.list[0].el.isConnected = false;
    w.list[0] = { id: 'a9', name: 'a', label: 'Q a', el: el() };
    w.engine.refresh();
    await w.run(500);
    expect(w.states()).toEqual({ a9: 'left', b: 'yours' });
    expect(w.asks).toHaveLength(1);
  });

  it('a redrawn field with its value keeps its mark, and Undo reaches it', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.list[0].el.isConnected = false;
    w.list[0] = { id: 'a9', name: 'a', label: 'Q a', el: el('v-a') };
    w.engine.refresh();
    expect(w.states()).toEqual({ a9: 'yours', b: 'yours' });
    await w.engine.undo();
    expect(w.list[0].el.value).toBe('');
  });

  it('a hidden field is not moved onto a new element that reads the same', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.list[0] = { id: 'a9', name: 'a', label: 'Q a', el: el() };
    w.engine.refresh();
    await w.run(0);
    expect(w.asked(1)).toEqual(['a9']);
  });

  it('two twins in place of one are not guessed between', async () => {
    const w = world({ id: 'a', name: 'n', label: 'Same' }, { id: 'b' });
    w.answer = () => reply('r1', leftItem('a'), leftItem('b'));
    await w.start();
    w.list[0].el.isConnected = false;
    w.list[0] = { id: 'x', name: 'n', label: 'Same', el: el() };
    w.add({ id: 'y', name: 'n', label: 'Same' });
    w.engine.refresh();
    expect(Object.keys(w.states())).toEqual(['b', 'x', 'y']);
  });

  it('a field the page hides but that still shows our value stays listed; a hidden one comes back as itself', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', ai('a'), leftItem('b'));
    await w.start();
    const [a, b] = w.list;
    w.list = [];
    w.engine.refresh();
    expect(w.states()).toEqual({ a: 'ai' });
    w.list = [a, b];
    w.engine.refresh();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'ai', b: 'left' });
    expect(w.asks).toHaveLength(1);
  });
});

describe('presses that come too late, too early or twice', () => {
  it('before the start nothing is reported or asked', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.engine.refresh();
    w.engine.stop();
    await w.engine.retry();
    await w.engine.undo();
    expect([w.reports.length, w.asks.length, w.stops]).toEqual([0, 0, 0]);
  });

  it('a page with no form stays so', async () => {
    const w = world();
    await w.start();
    w.add({ id: 'a' });
    w.add({ id: 'b' });
    w.engine.refresh();
    void w.engine.retry();
    await w.run(0);
    expect([w.asks.length, w.engine.entries().length, w.last()]).toEqual([0, 0, 'no-form']);
  });

  it.each(['refresh', 'retry'] as const)('%s on another posting ends the run without listing its fields', async (how) => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', leftItem('a'), leftItem('b'));
    await w.start();
    w.page = 'elsewhere';
    w.add({ id: 'z' });
    void w.engine[how]();
    await w.run(0);
    expect([Object.keys(w.states()), w.asks.length, w.last()]).toEqual([['a', 'b'], 1, 'next-page']);
  });

  it('after the run left for another posting, nothing works even back on the first', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', fill('a'), leftItem('b'));
    await w.start();
    await w.engine.clear('a');
    w.page = 'elsewhere';
    w.engine.refresh();
    w.page = 'greenhouse acme 1';
    w.writes.length = 0;
    void w.engine.retry();
    await w.engine.putBack();
    await w.engine.undo();
    await w.run(0);
    expect([w.writes, w.asks.length, w.last()]).toEqual([[], 1, 'next-page']);
  });

  it('Undo on another posting takes nothing out', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.page = 'elsewhere';
    await w.engine.undo();
    expect([w.restores, w.value('a'), w.last()]).toEqual([[], 'v-a', 'next-page']);
  });

  it('Put back with nothing cleared leaves a stopped run stopped', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    w.engine.stop();
    await w.engine.putBack();
    w.engine.refresh();
    expect(w.last()).toBe('stopped');
  });

  it('Clear on a field we did not write changes nothing', async () => {
    const w = world({ id: 'a' }, { id: 'b', value: 'mine' }, { id: 'c' });
    w.answer = () => reply('r1', fill('a'), leftItem('c'));
    await w.start();
    const none = [w.engine.clear('b'), w.engine.clear('c')];
    expect(w.states()).toEqual({ a: 'yours', b: 'typed', c: 'left' });
    await Promise.all(none);
    expect(w.states()).toEqual({ a: 'yours', b: 'typed', c: 'left' });
    expect(w.restores).toEqual([]);
  });

  it('Clear pressed twice, the second acting after the first is done, keeps what Put back needs', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b' });
    await w.start();
    const quiet: (() => void)[] = [];
    w.io.idle.mockImplementation(() => new Promise<undefined>((r) => void quiet.push(() => r(undefined))));
    const both = [w.engine.clear('a'), w.engine.clear('a')];
    quiet[0]();
    await both[0];
    quiet[1]();
    await both[1];
    expect(w.states()).toEqual({ a: 'cleared', b: 'yours' });
  });

  it('a cleared question that is relabelled is put back as the one that was written (I14)', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    await w.engine.clear('a');
    w.list[0].label = 'Another question';
    w.engine.refresh();
    await w.engine.putBack('a');
    expect(w.io.writeField.mock.calls.at(-1)?.[0].field.label).toBe('Q a');
  });

  it('Undo pressed twice keeps what Put back needs', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    await Promise.all([w.engine.undo(), w.engine.undo()]);
    expect(w.states()).toEqual({ a: 'cleared', b: 'cleared' });
  });
});

describe('clearing what they changed, after a Reset', () => {
  /** Their words in a text, a radio and a file of ours, then Reset. */
  const reset = async (...more: Q[]) => {
    const w = world({ id: 'a' }, { id: 'b', kind: 'radio' }, { id: 'c', kind: 'file' }, ...more);
    await w.start();
    for (const q of w.list) w.set(q.id, `mine-${q.id}`);
    await w.engine.undo();
    return w;
  };
  const changed = (w: ReturnType<typeof world>) => (w.reports.at(-1) as { changed?: number }).changed;
  const values = (w: ReturnType<typeof world>) => w.list.map((q) => q.el.value);

  it('takes out only what can be written again, Put back gives their words, and a second Reset leaves them', async () => {
    const w = await reset();
    expect(changed(w)).toBe(1);
    await w.engine.clearChanged();
    expect([values(w), w.states(), changed(w), w.last()]).toEqual([['', 'mine-b', 'mine-c'], { a: 'cleared', b: 'edited', c: 'edited' }, 0, 'undone']);
    await w.engine.putBack('a');
    expect([w.value('a'), w.state('a')]).toEqual(['mine-a', 'edited']);
    await w.engine.undo();
    expect([w.value('a'), w.state('a')]).toEqual(['mine-a', 'edited']);
  });

  it.each([['its option', 'Yes', ''], ['other words', 'Maybe', 'Maybe']])('a dropdown that shows %s', async (_n, shows, left) => {
    const w = world({ id: 'a', kind: 'combobox', options: ['Yes', 'No'] }, { id: 'b' });
    await w.start();
    w.set('a', shows);
    await w.engine.undo();
    await w.engine.clearChanged();
    expect(w.value('a')).toBe(left);
  });

  it('a Put back the page refuses keeps the words for the next one', async () => {
    const w = await reset();
    await w.engine.clearChanged();
    w.io.writeField.mockImplementationOnce(async () => 'refused');
    await w.engine.putBack('a');
    expect(w.state('a')).toBe('cleared');
    await w.engine.putBack('a');
    expect(w.value('a')).toBe('mine-a');
  });

  it('a value typed after the clear is not written over', async () => {
    const w = await reset();
    await w.engine.clearChanged();
    w.set('a', 'newer');
    await w.engine.putBack('a');
    expect([w.value('a'), w.state('a')]).toEqual(['newer', 'typed']);
  });

  it('before a Reset it does nothing', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.set('a', 'mine');
    w.engine.blur('a');
    await w.engine.clearChanged();
    expect([w.value('a'), w.restores]).toEqual(['mine', []]);
  });

  it.each([
    ['what they type while it waits stays, and is not taken out', 'newer', 'newer', 'edited'],
    ['a try that emptied it late keeps the words', '', 'mine-a', 'edited'],
  ])('%s', async (_n, typed, after, state) => {
    const w = await reset();
    w.io.restore.mockImplementationOnce(async () => false);
    w.io.idle.mockImplementationOnce(async () => void w.page_('a', typed));
    await w.engine.clearChanged();
    if (!typed) await w.engine.putBack('a');
    expect([w.value('a'), w.state('a')]).toEqual([after, state]);
  });

  it('a restore that keeps failing leaves it theirs, not stuck', async () => {
    const w = await reset();
    w.io.restore.mockImplementation(async () => false);
    await w.engine.clearChanged();
    expect([w.value('a'), w.state('a'), changed(w)]).toEqual(['mine-a', 'edited', 1]);
  });

  it.each([
    ['their words go back over what it put there', false, 'mine-a'],
    ['what they typed during the try stays', true, 'x'],
  ])('a page that will not have the field empty: %s', async (_n, typing, shows) => {
    const w = await reset();
    await w.run(10);
    w.io.restore.mockImplementationOnce(async (t) => {
      if (typing) w.set('a', 'x');
      else at(t).value = '+1';
      return false;
    });
    await w.engine.clearChanged();
    expect([w.value('a'), w.state('a')]).toEqual([shows, 'edited']);
  });

  /** Two of their words; taking `first` out makes the page empty b. */
  const dependent = async (first: string) => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    w.set('b', 'mine-b');
    w.engine.blur('b');
    if (first === 'theirs') {
      w.set('a', 'mine-a');
      w.engine.blur('a');
    }
    w.io.restore.mockImplementation(async (t, was) => {
      if (t.field.id === 'a') w.page_('b', '');
      return w.restore(t, was);
    });
    await w.engine.undo();
    return w;
  };

  it('two changed answers, the first emptying the second: Put back returns both', async () => {
    const w = await dependent('theirs');
    await w.engine.clearChanged();
    await w.engine.putBack();
    expect([w.value('a'), w.value('b')]).toEqual(['mine-a', 'mine-b']);
  });

  it('a changed answer the page empties as Reset takes ours out is kept for Put back', async () => {
    const w = await dependent('ours');
    expect(w.state('b')).toBe('cleared');
    await w.engine.putBack('b');
    expect(w.value('b')).toBe('mine-b');
  });

  it('a list text that two options have is not taken out: it could not be put back', async () => {
    const w = world({ id: 'a', kind: 'select', options: ['v-a', 'Other', 'Other'] });
    await w.start();
    w.set('a', 'Other');
    await w.engine.undo();
    await w.engine.clearChanged();
    expect(w.value('a')).toBe('Other');
  });

  it('a react-select read again after our write can still be cleared', async () => {
    const w = world({ id: 'a', kind: 'combobox', chosen: [], options: ['opt-a'] });
    await w.start();
    // A later read that gets no options (the page's helper did not answer).
    w.list[0].options = [];
    await w.run();
    w.set('a', 'opt-a');
    await w.engine.undo();
    await w.engine.clearChanged();
    expect([w.value('a'), w.state('a')]).toEqual(['', 'cleared']);
  });

  it('a list the page rebuilt has their choice among its new options: cleared and put back', async () => {
    const w = world({ id: 'a', kind: 'select', options: ['v-a', 'BC'] });
    await w.start();
    w.set('a', 'BC');
    w.engine.blur('a');
    w.list[0].options = ['Texas'];
    w.set('a', 'Texas');
    w.engine.refresh();
    await w.engine.undo();
    await w.engine.clearChanged();
    expect([w.value('a'), w.state('a')]).toEqual(['', 'cleared']);
  });

  it('a list the page emptied is put back against the options their choice was among', async () => {
    const w = world({ id: 'a' }, { id: 'b', kind: 'select', options: ['mine-b'] });
    await w.start();
    w.set('b', 'mine-b');
    w.engine.blur('b');
    w.io.restore.mockImplementation(async (t, was) => {
      w.page_('b', '');
      w.list[1].options = [];
      return w.restore(t, was);
    });
    await w.engine.undo();
    let among: string[] = [];
    w.io.writeField.mockImplementation((t, item) => {
      if (t.field.id === 'b') among = t.field.options;
      return w.write(t, item);
    });
    await w.engine.putBack('b');
    expect(among).toEqual(['mine-b']);
  });

  /** Their words in a, b and c, all cleared; then writing a field named in `empties` empties those listed. */
  const allCleared = async (empties: Record<string, string[]>, by: 'page' | 'person' = 'page') => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    await w.start();
    for (const q of w.list) w.set(q.id, `mine-${q.id}`);
    await w.engine.undo();
    await w.engine.clearChanged();
    await w.run(10);
    w.writes.length = 0;
    w.io.writeField.mockImplementation(async (t, item) => {
      const result = await w.write(t, item);
      for (const id of empties[t.field.id] ?? []) (by === 'page' ? w.page_ : w.set)(id, '');
      return result;
    });
    await w.engine.putBack();
    return w;
  };

  it('Put back writes once more what writing another emptied', async () => {
    const w = await allCleared({ b: ['a'] });
    expect([values(w), w.writes]).toEqual([['mine-a', 'mine-b', 'mine-c'], ['a', 'b', 'c', 'a']]);
  });

  it('what the person emptied during the Put back stays empty', async () => {
    const w = await allCleared({ b: ['a'] }, 'person');
    expect([w.value('a'), w.writes]).toEqual(['', ['a', 'b', 'c']]);
  });

  it('what will not stay is written once more only, and keeps its Put back', async () => {
    const w = await allCleared({ b: ['a'], c: ['a', 'b'] });
    expect([w.writes, w.state('a')]).toEqual([['a', 'b', 'c', 'a', 'b'], 'cleared']);
  });

  it('a Put back with the cursor kept in one field gives up once, not twice over', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    await w.start();
    for (const q of w.list) w.set(q.id, `mine-${q.id}`);
    await w.engine.undo();
    // After their typing, so that it does not read as given since the words were cleared.
    await w.run(10);
    await w.engine.clearChanged();
    w.io.writeField.mockImplementation(async (t, item) => (t.field.id === 'a' ? 'busy' : w.write(t, item)));
    void w.engine.putBack();
    await w.run(65_000);
    expect([w.state('a'), w.value('b')]).toEqual(['cleared', 'mine-b']);
  });

  it('a Reset pressed while a Put back is under way writes nothing after it', async () => {
    const w = await allCleared({});
    await w.engine.undo();
    await w.engine.clearChanged();
    w.writes.length = 0;
    let land!: () => void;
    w.io.writeField.mockImplementation(async (t, item) => {
      if (t.field.id === 'b') await new Promise<void>((r) => (land = r));
      const result = await w.write(t, item);
      if (t.field.id === 'b') w.page_('a', '');
      return result;
    });
    void w.engine.putBack();
    await w.run(0);
    void w.engine.undo();
    land();
    await w.run();
    expect(w.writes).toEqual(['a', 'b']);
  });

  it('a write-back that leaves the field empty keeps the words for Put back', async () => {
    const w = await reset();
    await w.run(10);
    w.io.restore.mockImplementationOnce(async (t) => {
      at(t).value = '+1';
      return false;
    });
    w.io.restore.mockImplementationOnce(async (t) => {
      at(t).value = '';
      return false;
    });
    await w.engine.clearChanged();
    expect([w.value('a'), w.state('a')]).toEqual(['', 'cleared']);
  });

  it.each([
    ['is tried again', false, 'mine-a'],
    ['is not, once they have given something', true, '+1'],
  ])('a write-back over what the page put there that fails %s', async (_n, gives, shows) => {
    const w = await reset();
    await w.run(10);
    w.io.restore.mockImplementationOnce(async (t) => {
      at(t).value = '+1';
      return false;
    });
    w.io.restore.mockImplementationOnce(async () => {
      if (gives) w.pick('a');
      return false;
    });
    await w.engine.clearChanged();
    expect(w.value('a')).toBe(shows);
  });

  it('a last try that empties the field and says it failed keeps the words', async () => {
    const w = await reset();
    const no = async () => false;
    w.io.restore.mockImplementationOnce(no).mockImplementationOnce(no).mockImplementationOnce(async (t) => {
      at(t).value = '';
      return false;
    });
    await w.engine.clearChanged();
    expect([w.value('a'), w.state('a')]).toEqual(['', 'cleared']);
  });

  it('a new press while their words are on the way back does not take them for ours', async () => {
    const w = await reset();
    await w.engine.clearChanged();
    w.io.writeField.mockImplementationOnce(async (t) => {
      (t.el as unknown as El).value = 'mine-a';
      return new Promise<Result>(() => undefined);
    });
    // After their typing, so keep() finds no key of theirs since this write began.
    await w.run(10);
    void w.engine.putBack('a');
    await w.run(0);
    w.engine.keep();
    expect(w.state('a')).toBe('writing');
  });
});

describe('writes and polls in flight', () => {
  /** The first write does not land until told to. */
  const hang = (w: ReturnType<typeof world>) => {
    const h = { land: (): void => undefined };
    w.io.writeField.mockImplementationOnce((t, i) => new Promise<Result>((r) => (h.land = () => void w.write(t, i as FillItem).then(r))));
    return h;
  };

  it('a dropdown already being picked is not picked again, however often it is polled', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b' }, { id: 'c' });
    const h = hang(w);
    w.answer = () => reply('r1', pending('a'), pending('b'), pending('c'));
    await w.start();
    w.polled = { replies: [reply('r1', ai('a'), ai('b'), pending('c'))], gone: [], failed: [] };
    await w.run(4_000);
    h.land();
    await w.run(0);
    expect([...w.writes].sort()).toEqual(['a', 'b']);
  });

  it('an answer that is here is still written when the AI part fails after it', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    const h = hang(w);
    w.answer = () => reply('r1', ai('a'), ai('b'), pending('c'));
    await w.start();
    w.polled = { replies: [], gone: ['r1'], failed: [] };
    await w.run();
    h.land();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'ai', b: 'ai', c: 'left' });
  });

  it('a question relabelled while its answer is awaited is written as the one that was asked (I14)', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b', true));
    await w.start();
    expect(w.engine.entries().map((e) => e.long)).toEqual([false, true]);
    w.list[0].label = 'Another question';
    w.engine.refresh();
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    expect(w.io.writeField.mock.calls[0][0].field.label).toBe('Q a');
  });

  it('two asks share one poll', async () => {
    const w = world({ id: 'a' });
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => pending(x.id)));
    await w.start();
    w.add({ id: 'b' });
    w.engine.refresh();
    await w.run(4_000);
    expect([w.asks.length, w.io.poll.mock.calls.length]).toEqual([2, 2]);
  });

  it('the page is not read again while a later write of ours is under way', async () => {
    const w = world({ id: 'a' }, { id: 'b', kind: 'combobox', chosen: [] });
    w.io.writeField.mockImplementation((t, i) => (t.field.id === 'b' ? new Promise<Result>(() => undefined) : w.write(t, i as FillItem)));
    await w.start();
    await w.run(300);
    w.add({ id: 'n' });
    await w.run(1_000);
    expect(w.asks).toHaveLength(1);
  });
});

describe('the user and the counts', () => {
  it('counts open required fields and unchecked AI answers', () => {
    const e = (state: Entry['state'], required: boolean, unchecked?: boolean): Entry => ({ id: 'i', label: 'l', long: false, state, required, unchecked });
    const list = [e('ai', true), e('stuck', true, true), e('stuck', true), e('left', true), e('cleared', true), e('left', false), e('cleared', false), e('writing', true), e('checked', true), e('typed', true)];
    expect(counts(list)).toEqual({ check: 2, left: 2, optional: 2, writing: 1 });
    for (const open of [e('ai', false), e('left', true), e('writing', true)]) expect(allChecked([e('yours', true), open])).toBe(false);
    expect(allChecked([e('yours', true), e('left', false)])).toBe(true);
  });

  it('an edit counts on leaving with a changed text, and an emptied required field is left', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c', value: 'mine' }, { id: 'd' });
    w.answer = () => reply('r1', ai('a'), ai('b'), leftItem('d'));
    await w.start();
    await w.run(0);
    w.engine.blur('a');
    expect(w.why('d')).toBe('pay');
    w.engine.blur('d');
    expect(w.why('d')).toBe('pay');
    w.set('b', 'edited');
    w.engine.blur('b');
    w.set('c', '');
    w.engine.blur('c');
    w.set('d', 'by hand');
    w.engine.blur('d');
    expect(w.states()).toEqual({ a: 'ai', b: 'edited', c: 'left', d: 'typed' });
    w.set('a', '');
    w.engine.blur('a');
    w.set('d', '');
    w.engine.blur('d');
    expect(w.states()).toEqual({ a: 'left', b: 'edited', c: 'left', d: 'left' });
  });

  it('the same without a blur is seen when the page is read again', async () => {
    const w = world({ id: 'a' }, { id: 'b', value: 'mine' }, { id: 'c' }, { id: 'd' });
    w.answer = () => reply('r1', ai('a'), leftItem('c'), ai('d'));
    await w.start();
    await w.run(0);
    w.set('a', '');
    w.set('b', '');
    w.set('c', 'clicked');
    w.engine.refresh();
    expect(w.states()).toEqual({ a: 'left', b: 'left', c: 'typed', d: 'ai' });
  });

  it('typing in a pending field drops its answer, even if the text is taken out again', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    w.set('a', 'mine');
    w.engine.blur('a');
    w.set('a', '');
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    expect(w.writes).toEqual(['b']);
    expect(w.states()).toEqual({ a: 'typed', b: 'ai' });
  });

  it('leaving a field while our write is under way is no edit', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    let land!: () => void;
    w.io.writeField.mockImplementationOnce((t, i) => new Promise<Result>((r) => {
      void w.write(t, i as FillItem);
      land = () => r('ok');
    }));
    await w.start();
    w.engine.blur('a');
    expect(w.state('a')).toBe('writing');
    land();
    await w.run(0);
    expect(w.states()).toEqual({ a: 'yours', b: 'yours' });
  });

  it('Looks right checks one, and next goes round the open ones', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' });
    w.answer = () => reply('r1', ai('a'), fill('b'), leftItem('c'), ai('d'));
    await w.start();
    await w.run(0);
    expect([w.engine.next(), w.engine.next('a'), w.engine.next('c'), w.engine.next('d')]).toEqual(['a', 'c', 'd', 'a']);
    w.engine.check('a');
    w.engine.check('b');
    w.set('d', 'changed');
    w.engine.check('d');
    expect(w.states()).toEqual({ a: 'checked', b: 'yours', c: 'left', d: 'edited' });
    expect(w.engine.next()).toBe('c');
  });

  it('Looks right counts for the words the strip was drawn with: other words since stay to check (review I5)', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', ai('a', '7'), ai('b', '8'));
    await w.start();
    await w.run(0);
    const drawn = [w.engine.words('a'), w.engine.words('b')];
    expect(drawn).toEqual(['7', '8']);
    w.page_('a', '99');
    expect([w.engine.check('a', drawn[0]), w.engine.check('b', drawn[1])]).toEqual([false, true]);
    expect(w.states()).toEqual({ a: 'ai', b: 'checked' });
    // Drawn again, for these words.
    expect([w.engine.check('a', w.engine.words('a')), w.state('a')]).toEqual([true, 'checked']);
  });

  it('the person’s own change under an open strip is theirs, not one to look at again (review I5)', async () => {
    const w = world({ id: 'a' });
    w.answer = () => reply('r1', ai('a', '7'));
    await w.start();
    await w.run(0);
    const drawn = w.engine.words('a');
    w.set('a', '6');
    expect([w.engine.check('a', drawn), w.state('a')]).toEqual([true, 'edited']);
  });
});

describe('the tick, the name and Stop say what is so (review of 9a)', () => {
  const answers = (w: ReturnType<typeof world>) => {
    w.answer = (f, n) => reply(`r${n}`, ...f.map((x) => ai(x.id, `v${n}-${x.id}`)));
  };
  const filled = async (...qs: Q[]) => {
    const w = world(...qs);
    answers(w);
    await w.start();
    await w.run();
    return w;
  };

  it('1, N5: a put back that never landed stays one, and lands checked when it can', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    w.engine.check('a');
    await w.engine.clear('a');
    w.io.writeField.mockImplementation(async () => 'busy');
    void w.engine.putBack('a');
    await w.run(62_000);
    expect(w.state('a')).toBe('cleared');
    w.io.writeField.mockImplementation(w.write);
    void w.engine.putBack('a');
    await w.run();
    expect([w.value('a'), w.state('a'), w.asks.length]).toEqual(['v1-a', 'checked', 1]);
  });

  it('2: the app saying the AI failed for an item ends in ai-failed', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', fill('a'), { id: 'b', required: true, state: 'left', why: 'ai-failed' });
    await w.start();
    await w.run();
    expect(w.last()).toBe('ai-failed');
  });

  it('2: Stop, then Clear and Put back of one: the run stays stopped', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = () => reply('r1', fill('a'), pending('b'), pending('c'));
    await w.start();
    w.engine.stop();
    await w.engine.clear('a');
    expect(w.last()).toBe('stopped');
    void w.engine.putBack('a');
    await w.run();
    expect([w.state('a'), w.last()]).toEqual(['yours', 'stopped']);
  });

  it('2: AI failed, then the job is added: Try again is still there', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    w.answer = (f, n) => (n === 1 ? reply('r1', leftItem('a', 'needs-job'), pending('b'), pending('c')) : reply(`r${n}`, ...f.map((x) => ai(x.id))));
    await w.start();
    w.polled = { replies: [], gone: ['r1'], failed: [] };
    await w.run();
    void w.engine.askLong();
    await w.run();
    expect([w.state('a'), w.why('b'), w.last()]).toEqual(['ai', 'ai-failed', 'ai-failed']);
  });

  it('3: Stop ends the waits of the dropdowns, and the next run has its own signal', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b', kind: 'combobox', chosen: [] }, { id: 'c', kind: 'combobox', chosen: [] });
    w.io.writeField.mockImplementation(() => new Promise<Result>(() => undefined));
    await w.start();
    const picking = w.io.writeField.mock.calls[0][3] as AbortSignal;
    expect(picking.aborted).toBe(false);
    w.engine.stop();
    expect(picking.aborted).toBe(true);
    void w.engine.retry();
    await w.run(0);
    expect((w.io.writeField.mock.calls.at(-1)?.[3] as AbortSignal).aborted).toBe(false);
  });

  it('3: another posting ends the waits too', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b' });
    w.io.writeField.mockImplementation(() => new Promise<Result>(() => undefined));
    await w.start();
    w.page = 'elsewhere';
    w.engine.refresh();
    expect((w.io.writeField.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
  });

  it.each(['stop', 'undo'] as const)('4: Put back, then %s while it waits for the hold: still cleared, and Put back works', async (press) => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    await w.engine.undo();
    w.io.writeField.mockImplementation(async () => 'busy');
    void w.engine.putBack();
    await w.run(10);
    expect(w.states()).toEqual({ a: 'writing', b: 'writing' });
    void w.engine[press]();
    await w.run(5_000);
    expect(w.states()).toEqual({ a: 'cleared', b: 'cleared' });
    w.io.writeField.mockImplementation(w.write);
    void w.engine.putBack();
    await w.run();
    expect(w.states()).toEqual({ a: 'ai', b: 'ai' });
  });

  it('5: an old pick that lands after Stop and Write them leaves our answer marked ours', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b' });
    answers(w);
    let chain: Promise<unknown> = Promise.resolve();
    w.io.writeField.mockImplementation((t, i) => {
      if (t.field.kind !== 'combobox') return w.write(t, i as FillItem);
      const pick = chain.then(async () => {
        await new Promise((r) => setTimeout(r, 3_000));
        return w.write(t, i as FillItem);
      });
      chain = pick;
      return pick;
    });
    await w.start();
    w.engine.stop();
    void w.engine.retry();
    await w.run(20_000);
    expect([w.value('a'), w.state('a')]).toEqual(['v1-a', 'ai']);
  });

  /** A wait that only the signal or the dropdown's own 60 s ends. */
  const never = <T>(signal: AbortSignal | undefined, end: T) =>
    new Promise<T>((r) => {
      signal?.addEventListener('abort', () => r(end));
      setTimeout(() => r(end), 60_000);
    });

  it('6: picks that wait are left together, each pick that goes through starts the 60 s again', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b', kind: 'combobox' }, { id: 'c', kind: 'combobox' }, { id: 'd', kind: 'combobox' });
    let free = 0;
    w.io.writeField.mockImplementation(async (t, i, _top, signal) => {
      // One menu at a time; the last two never get their turn.
      const at = ['a', 'b'].indexOf(t.field.id);
      if (at < 0) return never<Result>(signal, 'busy');
      await new Promise((r) => setTimeout(r, (free = 50_000 * (at + 1))));
      return w.write(t, i as FillItem);
    });
    w.io.idle.mockImplementation(() => new Promise<undefined>(() => undefined));
    await w.start();
    expect(free).toBeGreaterThan(0);
    await w.run(105_000);
    expect(w.states()).toEqual({ a: 'yours', b: 'yours', c: 'writing', d: 'writing' });
    // The second went through at 100 s.
    await w.run(52_000);
    expect(w.state('c')).toBe('writing');
    await w.run(5_000);
    expect(w.states()).toEqual({ a: 'yours', b: 'yours', c: 'left', d: 'left' });
    expect([w.why('c'), w.why('d'), w.last()]).toEqual(['busy', 'busy', 'done']);
  });

  it('7: an element is a question only when write.ts says so: a pending answer goes nowhere else', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    w.io.locate.mockImplementation(() => 'gone');
    const old = w.list[0];
    old.el.isConnected = false;
    w.list[0] = { id: 'a9', name: 'a', label: 'Q a', el: el() };
    w.engine.refresh();
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    // The write goes to the element that is gone, where write.ts refuses it; never to the new one.
    expect([w.value('a9'), w.value('b')]).toEqual(['', 'v-b']);
  });

  const twins = { label: 'Describe', name: null, section: 'Work' };

  it('8: two questions that read the same, redrawn with our unchecked text, stay to check', async () => {
    const w = await filled({ id: 'a', ...twins }, { id: 'b', ...twins }, { id: 'c' });
    for (const q of w.list.slice(0, 2)) q.el.isConnected = false;
    w.add({ id: 'a2', ...twins, value: 'v1-a' });
    w.add({ id: 'b2', ...twins, value: 'v1-b' });
    w.engine.refresh();
    w.engine.check('c');
    expect(w.states()).toEqual({ c: 'checked', a2: 'ai', b2: 'ai' });
    await w.engine.undo();
    expect([w.value('a2'), w.value('b2')]).toEqual(['', '']);
  });

  it('8: an optional AI answer redrawn under a changed label stays to check', async () => {
    const w = await filled({ id: 'a', label: 'Why? (500 left)', required: false }, { id: 'c' });
    w.list[0].el.isConnected = false;
    w.add({ id: 'a2', name: 'a', label: 'Why? (496 left)', required: false, value: 'v1-a' });
    w.engine.refresh();
    expect(w.state('a2')).toBe('ai');
  });

  it('8: a new element that only looks alike takes no mark', async () => {
    const w = await filled({ id: 'a', required: false }, { id: 'c' });
    w.list[0].el.isConnected = false;
    w.add({ id: 'other', required: false, value: 'v1-a' });
    w.add({ id: 'kind', kind: 'select', name: 'a', label: 'Q a', required: false, value: 'v1-a' });
    w.add({ id: 'value', name: 'a', label: 'Q a2', required: false, value: 'else' });
    w.engine.refresh();
    expect(Object.keys(w.states())).toEqual(['c']);
  });

  it('8: a stuck required field the page empties is open', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    w.io.restore.mockImplementation(async () => false);
    await w.engine.undo();
    expect(w.states()).toEqual({ a: 'stuck', b: 'stuck' });
    w.set('a', '');
    w.engine.refresh();
    expect([w.states(), counts(w.engine.entries()).left]).toEqual([{ a: 'left', b: 'stuck' }, 1]);
  });

  it('9: plain fields go out at once, and the name is undoing until the dropdown is out too', async () => {
    const w = await filled({ id: 'a', kind: 'combobox' }, { id: 'b' }, { id: 'c' });
    let quiet!: () => void;
    w.io.idle.mockImplementation(() => new Promise<undefined>((r) => (quiet = () => r(undefined))));
    const out = w.engine.undo();
    await w.run(120_000);
    expect([w.value('a'), w.value('b'), w.value('c')]).toEqual(['v1-a', '', '']);
    expect([w.states(), w.last(), allChecked(w.engine.entries())]).toEqual([{ a: 'writing', b: 'cleared', c: 'cleared' }, 'undoing', false]);
    quiet();
    await out;
    expect([w.value('a'), w.state('a'), w.last()]).toEqual(['', 'cleared', 'undone']);
  });

  it('9: the hold delays a plain field however long, and it is never stuck for it', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    w.io.held.mockReturnValue(true);
    w.io.idle.mockImplementation(() => new Promise<undefined>(() => undefined));
    const out = w.engine.undo();
    await w.run(30_000);
    expect([w.restores, w.states(), w.last()]).toEqual([[], { a: 'writing', b: 'writing' }, 'undoing']);
    w.io.held.mockReturnValue(false);
    await w.run();
    await out;
    expect([w.states(), w.last()]).toEqual([{ a: 'cleared', b: 'cleared' }, 'undone']);
  });

  it('9: Put back of a plain field waits for no quiet, only for the hold', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    await w.engine.undo();
    w.io.idle.mockImplementation(() => new Promise<undefined>(() => undefined));
    w.io.writeField.mockImplementationOnce(async () => 'busy');
    void w.engine.putBack('a');
    await w.run();
    expect(w.state('a')).toBe('ai');
  });

  it('10: the user typed every pending field: not working any more', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    for (const id of ['a', 'b']) {
      w.set(id, 'me');
      w.engine.blur(id);
    }
    expect(w.last()).toBe('done');
  });

  it('11: after a sleep, failed polls count from zero and the 300 s wait for an answer', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    w.polled = undefined;
    await w.run(8_000);
    vi.setSystemTime(Date.now() + 3_600_000);
    await w.run(8_000);
    expect(w.last()).toBe('working');
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run();
    expect([w.states(), w.last()]).toEqual([{ a: 'ai', b: 'ai' }, 'done']);
  });

  it('11: five failed polls after a sleep still end it', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', pending('a'), pending('b'));
    await w.start();
    vi.setSystemTime(Date.now() + 3_600_000);
    w.polled = undefined;
    await w.run(10_000);
    expect([w.why('a'), (w.reports.at(-1) as { down?: string }).down]).toEqual(['unreached', 'offline']);
  });

  it('12: cleared, then the user types the very same words: not open', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    await w.engine.clear('a');
    w.set('a', 'v1-a');
    w.engine.blur('a');
    expect([w.state('a'), counts(w.engine.entries()).left]).toEqual(['typed', 0]);
  });

  it('13: our answer that shows only after the write was judged refused is the AI\'s, to check and to undo', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    answers(w);
    w.io.writeField.mockImplementationOnce(async (t) => {
      setTimeout(() => (at(t).value = 'v1-a'), 200);
      return 'refused';
    });
    await w.start();
    await w.run();
    w.engine.check('b');
    expect([w.state('a'), allChecked(w.engine.entries())]).toEqual(['ai', false]);
    await w.engine.undo();
    expect([w.value('a'), w.value('b')]).toEqual(['', '']);
  });

  it('N4: the dropdowns’ clock starts again after a pick that is refused', async () => {
    const boxes = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'combobox' as const }));
    const w = world(...boxes);
    let queue: Promise<unknown> = Promise.resolve();
    // One menu at a time, as dropdown.ts does; each refused after 25 s.
    w.io.writeField.mockImplementation(() => {
      const turn = queue.then(async (): Promise<Result> => (await w.io.wait(25_000), 'refused'));
      queue = turn;
      return turn;
    });
    await w.start();
    await w.run(110_000);
    expect(w.engine.entries().map((e) => e.why)).toEqual(['refused', 'refused', 'refused', 'refused']);
  });

  it.each(['combobox', 'text'] as const)('N5: a Put back of a %s that runs out of time stays a Put back', async (kind) => {
    const w = await filled({ id: 'a', kind }, { id: 'b' });
    await w.engine.clear('a');
    w.io.writeField.mockImplementation(async (_t, _item, _top, signal) => {
      if (kind === 'combobox') await new Promise((r) => signal!.addEventListener('abort', r));
      return 'busy';
    });
    void w.engine.putBack('a');
    await w.run(70_000);
    expect(w.state('a')).toBe('cleared');
    const asks = w.asks.length;
    void w.engine.retry();
    await w.run(0);
    expect(w.asks).toHaveLength(asks);
  });

  it('a Clear that still waits after a Put back takes nothing out again', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    w.io.restore.mockImplementationOnce(async () => false);
    let quiet!: () => void;
    w.io.idle.mockImplementationOnce(() => new Promise<undefined>((r) => (quiet = () => r(undefined))));
    const stuck = w.engine.clear('a');
    await w.run(0);
    await w.engine.undo();
    await w.engine.putBack('a');
    expect(w.value('a')).toBe('v1-a');
    quiet();
    await stuck;
    expect([w.value('a'), w.state('a')]).toEqual(['v1-a', 'ai']);
  });

  it('13: another value that shows up after a refused write is the user\'s', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.io.writeField.mockImplementationOnce(async () => 'refused');
    await w.start();
    w.set('a', 'mine');
    await w.run();
    expect(w.state('a')).toBe('typed');
  });

  /** The first write lands as `shows` and is judged refused. */
  const refused = (w: ReturnType<typeof world>, shows: string, after = 0) =>
    w.io.writeField.mockImplementationOnce(async (t) => {
      if (after) setTimeout(() => w.page_(t.field.id, shows), after);
      else w.page_(t.field.id, shows);
      return 'refused';
    });

  it('O4: a text the page changed, with nothing of theirs in it, stays ours: to check and to undo', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    answers(w);
    refused(w, 'V1-A');
    await w.start();
    await w.run();
    expect([w.state('a'), allChecked(w.engine.entries())]).toEqual(['ai', false]);
    await w.engine.undo();
    expect(w.value('a')).toBe('');
  });

  it('O4: Stop during a write the page shows late: still ours', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    answers(w);
    let land!: () => void;
    w.io.writeField.mockImplementationOnce((t) => new Promise((r) => (land = () => (setTimeout(() => w.page_(t.field.id, 'v1-a'), 200), r('refused')))));
    await w.start();
    w.engine.stop();
    land();
    await w.run();
    w.engine.refresh();
    expect(w.state('a')).toBe('ai');
  });

  it('O4: passing through a field whose answer shows late is no evidence', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    answers(w);
    refused(w, 'v1-a', 100);
    await w.start();
    await w.run(200);
    w.engine.blur('a');
    expect(w.state('a')).toBe('ai');
  });

  it('O4: a value the page changed after our write: a blur, "Looks right" and Undo take it as ours', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    w.page_('a', 'V1-A');
    w.page_('b', 'V1-B');
    w.engine.blur('a');
    expect(w.state('a')).toBe('ai');
    w.engine.check('a');
    expect(w.state('a')).toBe('checked');
    await w.engine.undo();
    expect([w.value('a'), w.value('b')]).toEqual(['', '']);
  });

  it('O4: their own input makes it theirs: a blur says edited, and Undo leaves it', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    await w.run(10);
    w.set('a', 'V1-A');
    w.set('b', 'v1-b');
    w.engine.blur('a');
    expect(w.state('a')).toBe('edited');
    await w.engine.undo();
    expect(w.value('a')).toBe('V1-A');
  });

  it('O4: after a Clear only our very words are ours again', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    await w.engine.clear('a');
    await w.engine.clear('b');
    w.page_('a', 'v1-a');
    w.page_('b', 'another');
    w.engine.refresh();
    expect([w.state('a'), w.state('b')]).toEqual(['ai', 'typed']);
  });

  it('14: a Clear that waits says writing', async () => {
    const w = await filled({ id: 'a', kind: 'combobox' }, { id: 'b' });
    let quiet!: () => void;
    w.io.idle.mockImplementation(() => new Promise<undefined>((r) => (quiet = () => r(undefined))));
    const out = w.engine.clear('a');
    expect([w.state('a'), w.reports.at(-1)?.entries[0].state]).toEqual(['writing', 'writing']);
    // Told apart from a write: it says Clearing.
    expect([w.engine.entries()[0].taking, (w.reports.at(-1)?.entries[0] as { taking?: boolean }).taking]).toEqual([true, true]);
    quiet();
    await out;
    expect(w.state('a')).toBe('cleared');
  });

  it('6: a dropdown whose answer comes later joins the clock, it does not start it again', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b', kind: 'combobox' });
    w.answer = () => reply('r1', ai('a'), pending('b'));
    w.io.writeField.mockImplementation((_t, _i, _top, signal) => never<Result>(signal, 'busy'));
    w.io.idle.mockImplementation(() => new Promise<undefined>(() => undefined));
    await w.start();
    await w.run(40_000);
    w.polled = { replies: [reply('r1', ai('a'), ai('b'))], gone: [], failed: [] };
    await w.run(23_000);
    expect(w.states()).toEqual({ a: 'left', b: 'left' });
  });

  it('6: Try again at once after the clock ran out: the old write never writes', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b' });
    w.answer = () => reply('r1', ai('a'), fill('b'));
    w.io.writeField.mockImplementationOnce((_t, _i, _top, signal) => never<Result>(signal, 'busy'));
    w.io.idle.mockImplementation(() => new Promise<undefined>(() => undefined));
    await w.start();
    await w.run(61_000);
    expect(w.state('a')).toBe('left');
    w.answer = () => reply('r2', pending('a'));
    void w.engine.retry();
    await w.run(10_000);
    expect([w.writes, w.state('a')]).toEqual([['b'], 'writing']);
  });

  it('6: a dropdown asked for again after Stop waits for the app, not for quiet', async () => {
    const w = world({ id: 'a', kind: 'combobox' }, { id: 'b' });
    w.io.writeField.mockImplementationOnce((_t, _i, _top, signal) => never<Result>(signal, 'busy'));
    await w.start();
    w.engine.stop();
    w.answer = () => reply('r2', pending('a'));
    void w.engine.retry();
    await w.run(90_000);
    expect(w.state('a')).toBe('writing');
  });

  it('7: an element write.ts gives that another question holds is not taken twice', async () => {
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', leftItem('a'), leftItem('b'));
    await w.start();
    w.io.locate.mockImplementation((t) => {
      t.el = w.list[1].el as unknown as Element;
      return { field: t.field, els: [] };
    });
    w.list[0].el.isConnected = false;
    w.engine.refresh();
    expect(w.engine.entries().map((e) => e.id)).toEqual(['b']);
  });

  it('8: an answer of a gone element moves to no element another question holds', async () => {
    const w = world({ id: 'a', ...twins }, { id: 'b', ...twins });
    w.answer = () => reply('r1', ai('a', 'Yes'), ai('b', 'Yes'));
    await w.start();
    await w.run();
    w.list[0].el.isConnected = false;
    w.engine.refresh();
    expect(w.engine.entries().map((e) => e.id)).toEqual(['b']);
  });

  it('8: an answer whose element is still on the page stays with it', async () => {
    const w = await filled({ id: 'a' }, { id: 'c' });
    w.add({ id: 'copy', name: 'a', label: 'Q a', required: false, value: 'v1-a' });
    w.engine.refresh();
    await w.engine.undo();
    expect([w.value('a'), w.value('copy')]).toEqual(['', 'v1-a']);
  });

  it('8: what came from the details takes no new element', async () => {
    const w = world({ id: 'a', required: false }, { id: 'c' });
    await w.start();
    w.list[0].el.isConnected = false;
    w.add({ id: 'a2', name: 'a', label: 'Q a2', required: false, value: 'v-a' });
    w.engine.refresh();
    expect(Object.keys(w.states())).toEqual(['c']);
  });

  it('9: plain fields are taken out one at a time', async () => {
    const w = await filled({ id: 'a' }, { id: 'b' });
    let go!: () => void;
    w.io.restore.mockImplementationOnce((t, was) => new Promise<boolean>((r) => (go = () => void w.restore(t, was as string).then(r))));
    const out = w.engine.undo();
    await w.run(0);
    expect(w.io.restore).toHaveBeenCalledTimes(1);
    go();
    await out;
    expect(w.states()).toEqual({ a: 'cleared', b: 'cleared' });
  });
});

describe('a later run in the same document', () => {
  /** A second engine over the same page, with what the first one wrote. */
  async function two(...qs: Q[]) {
    const w = world(...qs);
    const memory: NonNullable<EngineIo['memory']> = new WeakMap();
    Object.assign(w.io, { memory });
    w.answer = (fields, n) => reply(`r${n}`, ...fields.map((f) => (f.id === 'b' ? ai(f.id) : fill(f.id))));
    await w.start();
    const again = async () => {
      w.engine.leave();
      const next = createEngine(w.io);
      void next.start();
      await vi.advanceTimersByTimeAsync(0);
      return { next, states: () => Object.fromEntries(next.entries().map((e) => [e.id, e.state])) };
    };
    return Object.assign(w, { again });
  }

  it('what we wrote keeps its state, is not asked again and can be taken out', async () => {
    const w = await two({ id: 'a' }, { id: 'b' });
    const { next, states } = await w.again();
    expect([states(), w.asks.length, counts(next.entries()).check]).toEqual([{ a: 'yours', b: 'ai' }, 1, 1]);
    void next.undo();
    await w.run();
    expect([states(), w.value('a'), w.value('b')]).toEqual([{ a: 'cleared', b: 'cleared' }, '', '']);
    await next.putBack();
    expect([w.value('a'), w.value('b'), w.asks.length]).toEqual(['v-a', 'v-b', 1]);
  });

  it('Clear and Put back work on what was taken up', async () => {
    const w = await two({ id: 'b' });
    const { next, states } = await w.again();
    void next.clear('b');
    await w.run();
    expect([states(), w.value('b')]).toEqual([{ b: 'cleared' }, '']);
    await next.putBack('b');
    expect([states(), w.value('b')]).toEqual([{ b: 'ai' }, 'v-b']);
  });

  it('a value the user changed is theirs', async () => {
    const w = await two({ id: 'a' }, { id: 'b' });
    w.set('b', 'mine');
    expect((await w.again()).states()).toEqual({ a: 'yours', b: 'typed' });
  });

  it('a value the user changed and then left stays theirs, also when it is ours again', async () => {
    const w = await two({ id: 'b' });
    w.set('b', 'mine');
    w.engine.blur('b');
    w.set('b', 'v-b');
    expect((await w.again()).states()).toEqual({ b: 'typed' });
  });

  it.each<[string, (w: Awaited<ReturnType<typeof two>>) => void, string]>([
    ['the same job', () => undefined, 'checked'],
    ['another job', (w) => (w.page = 'greenhouse acme 2'), 'ai'],
    ['another question on the element', (w) => (w.list[0].label = 'Salary'), 'ai'],
  ])('a checked AI answer on %s', async (_what, change, want) => {
    const w = await two({ id: 'b' });
    w.engine.check('b');
    change(w);
    expect((await w.again()).states()).toEqual({ b: want });
  });

  it('there and back between two jobs: never shown as checked for the other', async () => {
    const w = await two({ id: 'b' });
    w.engine.check('b');
    w.page = 'greenhouse acme 2';
    expect((await w.again()).states()).toEqual({ b: 'ai' });
  });

  /** The page draws every field anew, with its value, and the run has not looked yet. */
  const redraw = (w: ReturnType<typeof world>) =>
    w.list.forEach((q, i) => {
      q.el.isConnected = false;
      w.list[i] = { ...q, id: `${q.id}'`, name: q.name ?? q.id, label: q.label ?? `Q ${q.id}`, el: el(q.el.value) };
    });

  it.each<[string, boolean]>([['just before the press', false], ['after another job took over the page', true]])(
    'a redraw %s: what we wrote is still ours, by its question', async (_what, otherJob) => {
      const w = await two({ id: 'a' }, { id: 'b' });
      if (otherJob) {
        w.page = 'greenhouse acme 2';
        w.engine.refresh();
      }
      redraw(w);
      w.engine.keep();
      const { states } = await w.again();
      expect([states(), w.asks.length]).toEqual([{ "a'": 'yours', "b'": 'ai' }, 1]);
    });

  it.each<[string, boolean, string]>([['is ours', false, 'ai'], ['the user typed in is theirs', true, 'typed']])(
    'a write still under way at Stop and a press at once: the field %s', async (_what, typed, want) => {
      const w = world({ id: 'b' });
      const memory: NonNullable<EngineIo['memory']> = new WeakMap();
      Object.assign(w.io, { memory });
      w.answer = (fields, n) => reply(`r${n}`, ...fields.map((f) => ai(f.id)));
      // The value is in the page; the write is not over until the page has been read back.
      w.io.writeField.mockImplementationOnce((t, item) => w.write(t, item).then(() => new Promise<Result>(() => undefined)));
      await w.start();
      w.engine.stop();
      w.engine.refresh();
      if (typed) w.set('b', 'mine');
      w.engine.keep();
      w.engine.leave();
      const next = createEngine(w.io);
      void next.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(next.entries().map((e) => e.state)).toEqual([want]);
    });

  it.each<[string, string, string]>([['our answer', 'v-b', 'ai'], ['another pick', 'Chile', 'typed']])(
    'a dropdown under way that shows %s', async (_what, shown, want) => {
      const w = world({ id: 'b', kind: 'combobox' });
      const memory: NonNullable<EngineIo['memory']> = new WeakMap();
      Object.assign(w.io, { memory });
      w.answer = (fields, n) => reply(`r${n}`, ...fields.map((f) => ai(f.id)));
      w.io.writeField.mockImplementationOnce(() => new Promise<Result>(() => undefined));
      await w.start();
      w.page_('b', shown);
      w.engine.keep();
      w.engine.leave();
      const next = createEngine(w.io);
      void next.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(next.entries().map((e) => e.state)).toEqual([want]);
    });

  it('try again on a run that is over says so again', async () => {
    const w = await two({ id: 'a' });
    w.page = 'greenhouse acme 2';
    w.engine.refresh();
    const before = w.reports.length;
    void w.engine.retry();
    expect([w.reports.length - before, w.last()]).toEqual([1, 'next-page']);
  });
});

describe('a run left behind', () => {
  it('a wait for the AI ends at once', async () => {
    const w = world({ id: 'a' });
    w.answer = () => reply('r1', pending('a'));
    await w.start();
    w.engine.leave();
    expect([w.states(), w.last(), w.stops]).toEqual([{ a: 'left' }, 'stopped', 1]);
  });

  it('a run that was done says done', async () => {
    const w = world({ id: 'a' });
    await w.start();
    w.engine.leave();
    expect([w.states(), w.last(), w.stops]).toEqual([{ a: 'yours' }, 'done', 0]);
  });

  it.each(['clear', 'undo'] as const)('nothing is emptied by a %s that was waiting', async (what) => {
    const w = world({ id: 'a' });
    await w.start();
    w.io.held.mockReturnValue(true);
    void w.engine[what]('a');
    await w.run();
    w.engine.leave();
    w.io.held.mockReturnValue(false);
    await w.run(10_000);
    expect([w.restores, w.value('a'), w.state('a')]).toEqual([[], 'v-a', 'yours']);
    expect(w.last()).toBe(what === 'undo' ? 'undone' : 'done');
  });

  it('an Undo still waiting for a write takes nothing out after it', async () => {
    const w = world({ id: 'a' });
    let go!: () => void;
    w.io.writeField.mockImplementation((t, item) => new Promise((r) => (go = () => void w.write(t, item).then(r))));
    await w.start();
    void w.engine.undo();
    w.engine.leave();
    go();
    await w.run(10_000);
    expect([w.restores, w.value('a')]).toEqual([[], 'v-a']);
  });
});

describe('a form that replaces its questions', () => {
  /** Every question of `w` gets a new element. */
  const replace = (w: ReturnType<typeof world>, label: (id: string) => string) => {
    for (const q of [...w.list]) {
      q.el.isConnected = false;
      w.list.splice(w.list.indexOf(q), 1);
      w.add({ id: `${q.id}'`, label: label(q.id), name: label(q.id) });
    }
  };

  it('keeps no more than 100 of the old ones', async () => {
    const w = world({ id: 'a', required: false });
    w.answer = () => reply('r1', leftItem('a'));
    await w.start();
    for (let i = 0; i < 130; i++) {
      replace(w, () => `new ${i}`);
      w.engine.refresh();
      await w.run(0);
    }
    w.io.locate.mockClear();
    w.engine.refresh();
    expect(w.io.locate.mock.calls.length).toBeGreaterThan(90);
    expect(w.io.locate.mock.calls.length).toBeLessThan(110);
  });

  it('a form in steps: back and forth asks only what was never asked, More and a new press the rest', async () => {
    const w = world();
    w.answer = (fields, n) => reply(`r${n}`, ...fields.map((f) => leftItem(f.id)));
    const step = async (...names: string[]) => {
      for (const q of w.list.splice(0)) q.el.isConnected = false;
      names.forEach((name) => w.add({ id: `${name}-${w.asks.length}-${Math.random()}`, name, label: name }));
      w.engine.refresh();
      await w.run(1_000);
    };
    w.add({ id: 'one', name: 'one', label: 'one' });
    await w.start();
    for (const s of ['two', 'one', 'two', 'one', 'three']) await step(s);
    expect(w.asks.map((a) => a.map((f) => f.name))).toEqual([['one'], ['two'], ['three']]);
    expect(w.engine.entries().map((e) => [e.label, e.state, e.why])).toEqual([['three', 'left', 'pay']]);
  });

  it('a question whose element comes back keeps its state', async () => {
    const w = world({ id: 'a', required: false });
    w.answer = () => reply('r1', leftItem('a'));
    await w.start();
    w.list[0].el.isConnected = false;
    w.io.locate.mockImplementation(() => 'gone');
    w.add({ id: 'z' });
    w.engine.refresh();
    expect(w.state('a')).toBeUndefined();
    w.list[0].el.isConnected = true;
    w.engine.refresh();
    expect([w.state('a'), w.why('a')]).toEqual(['left', 'pay']);
  });

  it('is read once however many questions were redrawn', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' });
    await w.start();
    await w.run();
    for (const q of w.list) q.el.isConnected = false;
    w.io.readFields.mockClear();
    w.engine.refresh();
    expect(w.io.readFields).toHaveBeenCalledTimes(1);
    expect(w.io.locate.mock.calls.map((c) => c[1]?.length)).toEqual([0, 0, 0]);
  });
});

// Ruling O4b. `taken`: surely ours, so Undo takes it out. `theirs`: left, and no longer an answer to check. `doubt`:
// left, and still to check.
describe('whose an answer is', () => {
  const KINDS = ['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'radio', 'checkbox', 'buttons', 'combobox', 'file'] as const;
  const ACTS = ['no act', 'an act elsewhere', 'an act in the field'] as const;
  const item = (kind: Field['kind'], id: string): FillItem => (kind === 'file' ? { id, required: true, state: 'file', name: `v-${id}`, base64: '' } : ai(id));
  const answered = async (kind: Field['kind']) => {
    const w = world({ id: 'a', kind });
    w.answer = () => reply('r1', item(kind, 'a'));
    await w.start();
    await w.run();
    return w;
  };
  /** The page draws the field anew, with what it shows. */
  const redraw = (w: ReturnType<typeof world>) => {
    const q = w.list[0];
    q.el.isConnected = false;
    q.el = el(q.el.value);
  };

  const rows = KINDS.flatMap((kind) =>
    (['same', 'changed'] as const).flatMap((value) =>
      ACTS.flatMap((act) =>
        (['the same element', 'redrawn'] as const).map((element) => {
          const whose = act === 'an act in the field' ? 'theirs' : value === 'changed' && act === 'an act elsewhere' ? 'doubt' : 'taken';
          return [kind, value, act, element, whose] as const;
        }))));

  it.each(rows)('%s, %s value, %s, %s: %s', async (kind, value, act, element, whose) => {
    const w = await answered(kind);
    await w.run(10);
    // In the field: a value picked where the words stand, a key where they changed.
    if (act === 'an act in the field') (value === 'same' ? w.pick : w.key)('a');
    if (act === 'an act elsewhere') w.act();
    if (value === 'changed') w.page_('a', 'other words');
    if (element === 'redrawn') redraw(w);
    const shown = w.value('a');
    w.engine.refresh();
    await w.engine.undo();
    const [entry] = w.engine.entries();
    // A file is never the AI's, so its mark asks for no check.
    const mark = kind === 'file' ? 'yours' : 'ai';
    expect([w.value('a'), entry.state, counts([entry]).check]).toEqual(
      whose === 'taken' ? ['', 'cleared', 0]
        : whose === 'doubt' ? [shown, mark, mark === 'ai' ? 1 : 0]
          : [shown, value === 'same' ? 'typed' : 'edited', 0]);
  });

  // The rule itself, every input: same words, a value given, any act in the field, any act on the page.
  it.each<[boolean, boolean, boolean, boolean, string]>([
    [true, false, false, false, 'ours'], [true, false, false, true, 'ours'], [true, false, true, true, 'ours'], [true, true, true, true, 'theirs'],
    [false, false, false, false, 'ours'], [false, false, false, true, 'doubt'], [false, false, true, true, 'theirs'], [false, true, true, true, 'theirs'],
  ])('same %s, gave %s, in the field %s, acted %s: %s', (same, gave, inField, acted, want) => expect(whose({ same, gave, inField, acted })).toBe(want));

  it('a key alone in a field that shows our words leaves it ours', async () => {
    const w = await answered('textarea');
    w.key('a');
    w.engine.blur('a');
    expect(w.state('a')).toBe('ai');
    await w.engine.undo();
    expect(w.value('a')).toBe('');
  });

  it('the option that stands there, picked by them, is theirs as soon as they leave', async () => {
    const w = await answered('combobox');
    w.pick('a');
    w.engine.blur('a');
    expect([w.state('a'), counts(w.engine.entries()).check]).toEqual(['typed', 0]);
  });

  it('in doubt, Clear leaves it too', async () => {
    const w = await answered('text');
    w.act();
    w.page_('a', 'other words');
    await w.engine.clear('a');
    expect([w.value('a'), w.state('a')]).toEqual(['other words', 'ai']);
    // Said so, so that no cross is drawn for it.
    expect(w.engine.clearable('a')).toBe(false);
  });

  it('a checked answer that changes in doubt is to check again, and stays checked once they look', async () => {
    const w = await answered('text');
    w.engine.check('a');
    w.act();
    w.page_('a', 'other words');
    w.engine.refresh();
    expect(w.state('a')).toBe('ai');
    w.engine.check('a');
    await w.engine.undo();
    expect([w.value('a'), w.state('a')]).toEqual(['other words', 'checked']);
  });

  it('I5: Looks right on an answer the page emptied leaves it open, not checked', async () => {
    const w = await answered('text');
    w.page_('a', '');
    w.engine.check('a');
    expect(w.state('a')).toBe('left');
  });

  it('M2: a checked answer that could not be taken out, changed by the page, is to check again', async () => {
    const w = await answered('text');
    w.engine.check('a');
    w.io.restore.mockResolvedValue(false);
    const undone = w.engine.undo();
    await w.run();
    await undone;
    expect([w.state('a'), counts(w.engine.entries()).check]).toEqual(['stuck', 0]);
    w.page_('a', 'other words');
    w.engine.refresh();
    expect([w.state('a'), counts(w.engine.entries()).check]).toEqual(['stuck', 1]);
  });

  it('M2: a checked answer that the page changes by itself is to check again', async () => {
    const w = await answered('text');
    w.engine.check('a');
    w.page_('a', 'other words');
    w.engine.refresh();
    expect([w.state('a'), counts(w.engine.entries()).check]).toEqual(['ai', 1]);
    w.engine.check('a');
    w.engine.refresh();
    expect(w.state('a')).toBe('checked');
  });

  it('our very words back after a doubt are ours again', async () => {
    const w = await answered('text');
    w.act();
    w.page_('a', 'other words');
    w.engine.refresh();
    w.page_('a', 'v-a');
    await w.engine.undo();
    expect(w.value('a')).toBe('');
  });

  it('a new run keeps the doubt', async () => {
    const w = world({ id: 'a' });
    Object.assign(w.io, { memory: new WeakMap() });
    w.answer = () => reply('r1', ai('a'));
    await w.start();
    await w.run();
    w.act();
    w.page_('a', 'other words');
    w.engine.keep();
    w.engine.leave();
    const next = createEngine(w.io);
    void next.start();
    await vi.advanceTimersByTimeAsync(0);
    await next.undo();
    expect([w.value('a'), next.entries()[0].state]).toEqual(['other words', 'ai']);
  });

  // A plain field can be typed into while it is read back, so its time is the write's start; a dropdown's write may
  // have waited long for them to be done elsewhere, so its time is the end.
  it.each<[Field['kind'], string]>([['text', 'other words'], ['combobox', '']])('an act while a %s is written', async (kind, left) => {
    const w = world({ id: 'a', kind });
    w.answer = () => reply('r1', ai('a'));
    w.io.writeField.mockImplementationOnce(async (t, i) => {
      const result = await w.write(t, i);
      await new Promise((r) => setTimeout(r, 50));
      w.act();
      await new Promise((r) => setTimeout(r, 50));
      return result;
    });
    await w.start();
    await w.run();
    w.page_('a', 'other words');
    await w.engine.undo();
    expect(w.value('a')).toBe(left);
  });

  it.each<[string, boolean, string]>([['with no act is ours', false, ''], ['after an act is in doubt', true, 'v-b, reshaped']])(
    'a write still under way at a new press: a value the page changed %s', async (_what, act, left) => {
      const w = world({ id: 'b' });
      Object.assign(w.io, { memory: new WeakMap() });
      w.answer = () => reply('r1', ai('b'));
      w.io.writeField.mockImplementationOnce((t, i) => w.write(t, i).then(() => new Promise<Result>(() => undefined)));
      await w.start();
      await w.run(10);
      if (act) w.act();
      w.page_('b', 'v-b, reshaped');
      w.engine.keep();
      w.engine.leave();
      const next = createEngine(w.io);
      void next.start();
      await vi.advanceTimersByTimeAsync(0);
      await next.undo();
      expect(w.value('b')).toBe(left);
    });
});

describe('what the tags on the fields read', () => {
  const entry = (w: ReturnType<typeof world>, id: string) => w.engine.entries().find((e) => e.id === id)!;

  it('clearable: ours and surely so; not a field of theirs, in doubt, cleared or left', async () => {
    const w = world({ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd', value: 'mine' }, { id: 'e' });
    w.answer = () => reply('r1', ai('a', 'v1-a'), ai('b', 'v1-b'), ai('c', 'v1-c'), leftItem('e'));
    await w.start();
    await w.run();
    expect(['a', 'b', 'c', 'd', 'e'].map((id) => w.engine.clearable(id))).toEqual([true, true, true, false, false]);
    // Picked by the person, the very words: nothing for a Clear to take.
    w.pick('b');
    expect(w.engine.clearable('b')).toBe(false);
    // Other words after they did something elsewhere: in doubt, which a Clear leaves (O4b).
    w.act();
    w.page_('c', 'V1-C');
    w.engine.refresh();
    expect([entry(w, 'c').state, w.engine.clearable('c')]).toEqual(['ai', false]);
    void w.engine.clear('a');
    await w.run();
    expect([entry(w, 'a').state, w.engine.clearable('a'), w.engine.clearable('no such')]).toEqual(['cleared', false, false]);
  });

  it('clearable: not a radio group or a button pair that had no choice before, which no write can empty', async () => {
    const w = world({ id: 'a', kind: 'radio' }, { id: 'b', kind: 'buttons' }, { id: 'c', kind: 'checkbox' }, { id: 'd', kind: 'select' });
    w.answer = () => reply('r1', ai('a'), ai('b'), ai('c'), ai('d'));
    await w.start();
    await w.run();
    expect(['a', 'b', 'c', 'd'].map((id) => w.engine.clearable(id))).toEqual([false, false, true, true]);
  });

  it('clearable: a radio group that had a choice before can go back to it', async () => {
    const w = world({ id: 'a', kind: 'radio' });
    // The page picks one while the answer is on its way, and our write goes over it.
    w.answer = () => (w.page_('a', 'Junior'), reply('r1', ai('a', 'Senior')));
    w.io.writeField.mockImplementationOnce(async () => (w.page_('a', 'Senior'), 'ok'));
    await w.start();
    await w.run();
    expect([w.value('a'), w.engine.clearable('a')]).toEqual(['Senior', true]);
  });

  it('a long answer the app drafts says so, and one from the form does not', async () => {
    const w = world({ id: 'a', kind: 'textarea' }, { id: 'b', kind: 'textarea' });
    w.answer = () => reply('r1', pending('a', true), ai('b', 'v1-b'));
    await w.start();
    expect([entry(w, 'a').essay, entry(w, 'b').essay]).toEqual([true, undefined]);
  });
});

describe('the bar is told what stands in the fields (Task 11a review)', () => {
  const report = (w: { reports: unknown[] }) => w.reports.at(-1) as { name: string; down?: string; away?: boolean; post?: string; took?: boolean; entries: unknown[] };
  const offline = async () => ({ ok: false, why: 'offline' }) as never;
  type W = ReturnType<typeof world>;

  it('C1: a second run with the app away keeps the answers and their marks, and says the app was not reached', async () => {
    const memory = new WeakMap<Element, never>() as never;
    const w = world({ id: 'a' }, { id: 'b' });
    w.answer = () => reply('r1', ai('a'), { id: 'b', required: true, state: 'left', why: 'pay' });
    const first = createEngine({ ...w.io, memory });
    void first.start();
    await w.run(0);
    w.io.ask.mockImplementation(offline);
    const second = createEngine({ ...w.io, memory });
    void second.start();
    await w.run(0);
    expect([report(w).name, report(w).down]).toEqual(['done', 'offline']);
    expect(second.entries().map((e) => [e.state, e.why])).toEqual([['ai', undefined], ['left', 'unreached']]);
  });

  it('C1: with nothing of ours in the fields the run is named for the failure', async () => {
    const w = world({ id: 'a' });
    w.io.ask.mockImplementationOnce(offline);
    await w.start();
    expect([report(w).name, report(w).down, w.why('a')]).toEqual(['offline', 'offline', 'unreached']);
    void w.engine.retry();
    await w.run(0);
    expect([report(w).name, report(w).down, w.state('a')]).toEqual(['done', undefined, 'yours']);
  });

  const job = (read: 'ready' | 'reading') => ({ id: 3, title: 'T', company: 'C', read });
  const needs = (w: W, read: 'reading' | 'ready') => {
    w.answer = (fields) => ({ ...reply('r1', ...fields.map((f) => ({ id: f.id, required: true, state: 'left' as const, why: 'needs-job' as const }))), job: job(read) });
  };

  it('I4: a job being read at the start is asked about until read, then the answers that needed it', async () => {
    const w = world({ id: 'a' });
    needs(w, 'reading');
    await w.start();
    expect(report(w).post).toBe('reading');
    w.answer = (fields) => ({ ...reply('r2', ...fields.map((f) => fill(f.id))), job: job('ready') });
    await w.run(4_000);
    expect([w.state('a'), report(w).post]).toEqual(['yours', undefined]);
  });

  it('M5: the app away while the post is read is said, and unsaid', async () => {
    const w = world({ id: 'a' });
    needs(w, 'reading');
    await w.start();
    w.io.ask.mockImplementationOnce(offline);
    await w.run(2_000);
    expect(report(w).away).toBe(true);
    await w.run(2_000);
    expect(report(w).away).toBeUndefined();
  });

  const sentForm = (sent: () => boolean) => {
    const w = world({ id: 'a' });
    const form = { isConnected: true, checkVisibility: () => true };
    const el = w.list[0].el as unknown as { closest: () => unknown; isConnected: boolean };
    el.closest = () => form;
    const engine = createEngine({ ...w.io, sent });
    void engine.start();
    return { w, engine, form, el };
  };
  const leave = (x: ReturnType<typeof sentForm>) => {
    x.form.isConnected = false;
    x.el.isConnected = false;
  };

  it('I2: the form gone after the person\'s send closes the run, and no new question of that page is asked', async () => {
    let sent = false;
    const x = sentForm(() => sent);
    await x.w.run(0);
    sent = true;
    leave(x);
    x.w.add({ id: 'n' });
    x.engine.refresh();
    await x.w.run(0);
    expect([report(x.w).name, x.w.asks.length]).toEqual(['gone', 1]);
  });

  it('I2: a send the page stopped, its form still there, changes nothing', async () => {
    const x = sentForm(() => true);
    await x.w.run(0);
    x.engine.refresh();
    await x.w.run(0);
    expect(report(x.w).name).toBe('done');
  });

  it('I2: a new address after the person\'s send is not another page to fill', async () => {
    let sent = false;
    const x = sentForm(() => sent);
    await x.w.run(0);
    sent = true;
    x.w.page = 'thanks';
    x.engine.refresh();
    expect(report(x.w).name).toBe('gone');
  });

  it('I2: every field gone without a send closes the bar too: there is nothing to check or send', async () => {
    const x = sentForm(() => false);
    await x.w.run(0);
    leave(x);
    x.engine.refresh();
    await x.w.run(0);
    expect(report(x.w).name).toBe('gone');
  });

  it('N1: a form the page only hides after the send closes the bar, and one shown again brings it back', async () => {
    let sent = false;
    const x = sentForm(() => sent);
    await x.w.run(0);
    sent = true;
    x.form.checkVisibility = () => false;
    x.engine.refresh();
    expect(report(x.w).name).toBe('gone');
    x.form.checkVisibility = () => true;
    x.engine.refresh();
    expect([report(x.w).name, x.engine.entries().map((e) => e.state)]).toEqual(['done', ['yours']]);
  });

  it('N1: a form with no box of its own (display: contents) whose fields are seen is not hidden', async () => {
    const x = sentForm(() => true);
    await x.w.run(0);
    x.form.checkVisibility = () => false;
    (x.el as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
    x.engine.refresh();
    expect(report(x.w).name).toBe('done');
  });

  it('N2: a form taken away by a send the site refuses comes back with its answers, and Undo takes them out', async () => {
    let sent = false;
    const x = sentForm(() => sent);
    await x.w.run(0);
    sent = true;
    leave(x);
    x.engine.refresh();
    x.form.isConnected = x.el.isConnected = true;
    x.engine.refresh();
    expect([report(x.w).name, x.engine.entries().map((e) => e.state)]).toEqual(['done', ['yours']]);
    void x.engine.undo();
    await x.w.run();
    expect(x.w.value('a')).toBe('');
  });

  it.each(['the same address', 'a new address'])('N5: a next step in a form of its own after the send, at %s, is a next page', async (at) => {
    let sent = false;
    const x = sentForm(() => sent);
    await x.w.run(0);
    sent = true;
    leave(x);
    const step2 = { isConnected: true, checkVisibility: () => true };
    (x.w.add({ id: 'n' }).el as unknown as { closest: () => unknown }).closest = () => step2;
    if (at === 'a new address') x.w.page = 'step 2';
    x.engine.refresh();
    await x.w.run(0);
    expect([report(x.w).name, x.w.asks.length, x.w.value('n')]).toEqual(['next-page', 1, '']);
  });

  it.each([['busy', 'app-busy'], ['old-app', 'app-old'], ['failed', 'app-failed']])('N7: an app that answers %s is not said to be out of reach', async (why, shown) => {
    const w = world({ id: 'a' });
    w.io.ask.mockImplementationOnce(async () => ({ ok: false, why }) as never);
    await w.start();
    expect(w.why('a')).toBe(shown);
    void w.engine.retry();
    await w.run(0);
    expect(w.state('a')).toBe('yours');
  });

  it('M2: an Undo says whether it took anything out', async () => {
    const w = world({ id: 'a' });
    await w.start();
    expect(report(w).took).toBe(false);
    void w.engine.undo();
    await w.run();
    expect(report(w).took).toBe(true);
  });
});

describe('what the form held when it was sent (backlog 287)', () => {
  const all = () => true;
  const q = (id: string, more: object = {}) => ({ id, ...more }) as never;
  it('is the final answer of each question, with who wrote it and whether the person changed it', async () => {
    const w = world(q('a'), q('b', { kind: 'textarea' }), q('c', { value: 'mine' }), q('d'));
    w.answer = (fs, n) => reply(`r${n}`, ...fs.map((f) => (f.id === 'b' ? ai('b') : f.id === 'd' ? leftItem('d') : fill(f.id))));
    await w.start();
    await w.run();
    w.set('b', 'my words');
    expect(w.engine.note(all)).toEqual({ selfId: 0, answers: [
      { q: '\nQ a', label: 'Q a', value: 'v-a', from: 'details' }, { q: '\nQ b', label: 'Q b', value: 'my words', long: true, from: 'ai', changed: true },
      { q: '\nQ c', label: 'Q c', value: 'mine' }, { q: '\nQ d', label: 'Q d', value: '' },
    ] });
  });

  it('a question whose words changed is noted by what it says now', async () => {
    const w = world(q('a'));
    await w.start();
    await w.run();
    (w.list[0] as unknown as { label: string }).label = 'Why Acme? *';
    expect(w.engine.note(all)!.answers[0]).toMatchObject({ label: 'Why Acme?', value: 'v-a' });
  });

  it('self-ID answers are counted only, and a code or a password is not there at all', async () => {
    const w = world(q('a'), q('g', { label: 'Gender', kind: 'select', value: 'Woman' }), q('p', { label: 'Password', value: 'hunter2' }), q('s', { label: 'Security code', value: '123456' }), q('v', { label: 'Veteran status', value: '' }));
    await w.start();
    await w.run();
    const got = w.engine.note(all)!;
    expect(got.answers.map((a) => a.label)).toEqual(['Q a']);
    expect(got.selfId).toBe(2);
    expect(JSON.stringify(got)).not.toMatch(/Woman|hunter2|123456/);
  });

  const withFile = async (after?: (w: ReturnType<typeof world>) => void) => {
    const w = world(q('a'), q('cv', { kind: 'file', label: 'Resume' }));
    w.answer = (fs, n) => reply(`r${n}`, ...fs.map((f): FillItem => (f.id === 'cv' ? { id: 'cv', required: true, state: 'file', name: 'cv.pdf', base64: '' } as never : fill(f.id))));
    await w.start();
    await w.run();
    after?.(w);
    return w.engine.note(all)!.file;
  };
  it('the file is ours only while it is the very one we attached', async () => {
    expect(await withFile()).toEqual({ name: 'cv.pdf', ours: true });
    expect(await withFile((w) => w.set('cv', 'mine.pdf'))).toEqual({ name: 'mine.pdf' });
    expect(await withFile((w) => w.set('cv', ''))).toBeUndefined();
  });
  it.each(['Resume', 'Résumé*'])('a resume the person attached where we wrote none is named as not ours: %s', async (label) => {
    const w = world(q('a'), q('cv', { kind: 'file', label, value: 'own.pdf' }));
    w.answer = (fs, n) => reply(`r${n}`, ...fs.map((f) => (f.id === 'cv' ? leftItem('cv', 'needs-resume') : fill(f.id))));
    await w.start();
    await w.run();
    const got = w.engine.note(all)!;
    expect(got.file).toEqual({ name: 'own.pdf' });
    expect(got.answers.map((a) => a.label)).toEqual(['Q a']);
  });

  it('nothing is noted of a form none of whose answers is ours: not filled, another form, or taken back', async () => {
    const w = world(q('a'));
    expect(w.engine.note(all)).toBeNull();
    await w.start();
    await w.run();
    expect(w.engine.filled()).toBe(true);
    expect(w.engine.note(() => false)).toBeNull();
    void w.engine.undo();
    await w.run();
    expect(w.engine.note(all)).toBeNull();
    expect(w.engine.filled()).toBe(false);
  });

  it('a later step of the form is noted though nothing in it is ours', async () => {
    const w = world(q('a'));
    await w.start();
    await w.run();
    w.list[0].el.isConnected = false;
    w.add({ id: 'z', value: 'typed' } as never);
    expect(w.engine.note(all)!.answers.map((a) => a.value)).toEqual(['typed']);
  });
});

describe('a draft from the context folders (backlog 300)', () => {
  const draft = (id: string, value = `Draft ${id}`): FillItem => ({ id, required: true, state: 'draft', value, files: [{ title: 'Notes', folder: 'work' }] });
  /** Two essays: one lands as a draft in the ask's reply, the other from a poll. */
  async function two(a: { maxLength?: number } = {}) {
    const w = world({ id: 'a', kind: 'textarea', ...a }, { id: 'b', kind: 'textarea' });
    w.answer = (f, n) => reply(`r${n}`, ...(n === 1 ? [draft('a'), pending('b', true)] : f.map((x) => ai(x.id))));
    w.polled = { replies: [reply('r1', draft('a'), draft('b'))], gone: [], failed: [] };
    await w.start();
    await w.run(4_000);
    return w;
  }
  const entry = (w: ReturnType<typeof world>, id: string) => w.engine.entries().find((e) => e.id === id)!;
  const note = (w: ReturnType<typeof world>) => w.engine.note(() => true)?.answers.find((a) => a.label === 'Q a');

  it('is not written from the first reply, a later poll, a retry or "write them"', async () => {
    const w = await two();
    void w.engine.retry();
    void w.engine.more();
    await w.run(4_000);
    w.engine.stop();
    void w.engine.retry();
    await w.run(4_000);
    expect([w.writes, w.value('a'), w.value('b'), w.states()]).toEqual([[], '', '', { a: 'draft', b: 'draft' }]);
    expect(counts(w.engine.entries())).toMatchObject({ approve: 2, check: 0, left: 0 });
    expect(allChecked(w.engine.entries())).toBe(false);
  });

  it('Fill it in writes it as checked; sent it is an AI answer, and Reset takes it out', async () => {
    const w = await two();
    await w.engine.approve('a', 'Draft a');
    expect([w.value('a'), w.value('b'), w.state('a'), entry(w, 'a').approved]).toEqual(['Draft a', '', 'checked', 'as-is']);
    expect(note(w)).toMatchObject({ value: 'Draft a', from: 'ai' });
    expect(note(w)).not.toHaveProperty('changed');
    await w.engine.undo();
    expect(w.value('a')).toBe('');
  });

  it('a draft they edited is sent as changed by them', async () => {
    const w = await two();
    await w.engine.approve('a', 'My own words');
    expect([w.value('a'), w.state('a')]).toEqual(['My own words', 'checked']);
    expect(note(w)).toMatchObject({ value: 'My own words', from: 'ai', changed: true });
  });

  it('one made longer than the form takes is not written, and waits with its reason', async () => {
    const w = await two({ maxLength: 20 });
    await w.engine.approve('a', 'A draft that is now far too long');
    expect([w.value('a'), w.state('a'), entry(w, 'a').why]).toEqual(['', 'draft', 'too-long']);
    await w.engine.approve('a', 'Short enough');
    expect([w.value('a'), w.state('a')]).toEqual(['Short enough', 'checked']);
  });

  it('what they type in the field themselves ends the draft, noticed on a redraw and on leaving the field', async () => {
    const w = await two();
    w.set('a', 'typed');
    w.engine.refresh();
    w.set('b', 'typed too');
    w.engine.blur('b');
    expect(w.states()).toEqual({ a: 'typed', b: 'typed' });
    await w.engine.approve('a', 'Draft a');
    expect(w.value('a')).toBe('typed');
  });

  it('a field left empty keeps its draft', async () => {
    const w = await two();
    w.engine.blur('a');
    expect(w.state('a')).toBe('draft');
  });

  it('a page that does not take it leaves the draft waiting, with why', async () => {
    const w = await two();
    w.io.writeField.mockImplementationOnce(async () => 'refused');
    await w.engine.approve('a', 'Draft a');
    expect([w.state('a'), w.why('a'), entry(w, 'a').draft?.value]).toEqual(['draft', 'refused', 'Draft a']);
  });

  it('on a page that became another one nothing is written', async () => {
    const w = await two();
    w.page = 'greenhouse acme 2';
    await w.engine.approve('a', 'Draft a');
    expect([w.value('a'), w.writes]).toEqual(['', []]);
  });

  /** "Write it without my files" for `a`: the app writes it again and answers with it. */
  async function plain(gives = true) {
    const w = await two();
    const io = w.io as EngineIo;
    const asked: unknown[] = [];
    io.plain = async (run, field) => (asked.push([run, field]), gives ? reply('r1', pending('a', true), draft('b')) : undefined);
    w.polled = { replies: [reply('r1', ai('a', 'Plain a'), draft('b'))], gone: [], failed: [] };
    void w.engine.writePlain('a');
    await w.run(4_000);
    expect(asked).toEqual([['r1', 'a']]);
    return w;
  }

  it('without my files: the plain one goes in to be checked, and the draft can still replace it', async () => {
    const w = await plain();
    expect([w.value('a'), w.state('a'), entry(w, 'a').draft?.value]).toEqual(['Plain a', 'ai', 'Draft a']);
    await w.engine.approve('a', 'Draft a');
    expect([w.value('a'), w.state('a')]).toEqual(['Draft a', 'checked']);
  });

  it('a plain one they changed is not replaced', async () => {
    const w = await plain();
    w.set('a', 'Plain a, and mine');
    await w.engine.approve('a', 'Draft a');
    expect(w.value('a')).toBe('Plain a, and mine');
  });

  it('a plain one the app would not write leaves the draft waiting', async () => {
    const w = await plain(false);
    expect([w.value('a'), w.state('a'), w.why('a')]).toEqual(['', 'draft', 'app-failed']);
  });

  it('the page linked to another job drops a draft written for the one before', async () => {
    const w = await two();
    void w.engine.relink(false);
    await w.run(0);
    expect(w.asked(1)).toEqual(['a', 'b']);
    expect(w.engine.entries().map((e) => e.draft)).toEqual([undefined, undefined]);
    expect([w.value('a'), w.value('b')]).toEqual(['v-a', 'v-b']);
  });

  it('the bar is told that the folders could not be read', async () => {
    const w = world({ id: 'a' });
    w.answer = () => ({ ...reply('r1', ai('a')), foldersFailed: true });
    await w.start();
    expect(w.reports.at(-1)).toMatchObject({ foldersFailed: true });
  });
});

describe('a form of a job the app names none, and the resume in it (backlog 303)', () => {
  const job = (id: number) => ({ id, title: `T${id}`, company: 'C', read: 'ready' as const });
  const file = (id: string): FillItem => ({ id, required: true, state: 'file', name: 'x.pdf', base64: '' });
  const used = { used: { source: 'general' as const, name: 'AL-Resume.pdf' } };
  type Said = { name: string; noJob?: true; resumeIn?: string; job?: unknown; down?: string };
  const told = (w: ReturnType<typeof world>) => w.reports.at(-1) as unknown as Said;

  it('the app that answers with no job says so, and one that names a job does not', async () => {
    const w = world({ id: 'a' });
    w.answer = (f) => reply('r1', ...f.map((x) => fill(x.id)));
    await w.start();
    // Nothing of it is said before the app has answered.
    expect((w.reports[0] as unknown as Said).noJob).toBeUndefined();
    await w.run(4_000);
    expect([told(w).name, told(w).noJob, told(w).job]).toEqual(['done', true, undefined]);
    const k = world({ id: 'a' });
    k.answer = (f) => ({ ...reply('r1', ...f.map((x) => fill(x.id))), job: job(3) });
    await k.start();
    await k.run(4_000);
    expect([told(k).noJob, told(k).job]).toEqual([undefined, job(3)]);
  });

  it('the app that is not reached says nothing of the job', async () => {
    const w = world({ id: 'a' });
    w.io.ask.mockImplementationOnce(async () => ({ ok: false, why: 'offline' }) as never);
    await w.start();
    await w.run(0);
    expect([w.last(), told(w).noJob, told(w).down]).toEqual(['offline', undefined, 'offline']);
  });

  it('the app answered with no job and is gone later: it still says so', async () => {
    const w = world({ id: 'a' });
    w.io.ask.mockImplementationOnce(async (f) => ({ ok: true, reply: w.answer(f, 1) }));
    w.io.ask.mockImplementationOnce(async () => ({ ok: false, why: 'offline' }) as never);
    await w.start();
    expect(told(w).noJob).toBe(true);
    w.add({ id: 'b' });
    w.engine.refresh();
    await w.run(0);
    expect([told(w).noJob, told(w).down]).toEqual([true, 'offline']);
  });

  it('a relink says nothing of the job until the app answers again', async () => {
    const w = world({ id: 'a' });
    w.io.ask.mockImplementationOnce(async (f) => ({ ok: true, reply: w.answer(f, 1) }));
    await w.start();
    expect(told(w).noJob).toBe(true);
    w.io.ask.mockImplementationOnce(async () => ({ ok: false, why: 'offline' }) as never);
    void w.engine.relink(false);
    await w.run(4_000);
    expect([told(w).noJob, told(w).down]).toEqual([undefined, 'offline']);
    w.io.ask.mockImplementationOnce(async () => ({ ok: true, reply: { ...reply('r3'), job: job(2) } }));
    void w.engine.relink(false);
    await w.run(4_000);
    expect([told(w).noJob, (told(w).job as { id: number }).id]).toEqual([undefined, 2]);
  });

  it('a Stop and a Reset leave what the app said as it is', async () => {
    const w = world({ id: 'a' });
    await w.start();
    await w.run(4_000);
    expect(told(w).noJob).toBe(true);
    w.engine.stop();
    expect([told(w).name, told(w).noJob]).toEqual(['stopped', true]);
    void w.engine.undo();
    await w.run(4_000);
    expect([told(w).name, told(w).noJob]).toEqual(['undone', true]);
  });

  it('a second press says nothing of the job until the app answers again', async () => {
    const w = world({ id: 'a' });
    await w.start();
    await w.run(4_000);
    expect(told(w).noJob).toBe(true);
    const seen: Said[] = [];
    // The page is empty again for the second press, so the new run has a field to ask for.
    w.page_('a', '');
    const second = createEngine({ ...w.io, report: (s) => void seen.push(s as unknown as Said) });
    void second.start();
    await w.run(4_000);
    expect([seen[0].noJob, seen.at(-1)?.noJob, seen.at(-1)?.name]).toEqual([undefined, true, 'done']);
  });

  it('our file is in the form: it is said as a file', async () => {
    const w = world({ id: 'cv', kind: 'file' }, { id: 'a' });
    w.answer = (f, n) => ({ ...reply(`r${n}`, ...f.map((x) => (x.id === 'cv' ? file(x.id) : fill(x.id)))), resume: used });
    await w.start();
    await w.run(4_000);
    expect([told(w).resumeIn, w.value('cv'), w.state('cv')]).toEqual(['file', 'x.pdf', 'yours']);
  });

  it('no file of ours, but an answer written from the resume: it is said as answers', async () => {
    const w = world({ id: 'cv', kind: 'file' }, { id: 'a' });
    w.answer = (f, n) => ({ ...reply(`r${n}`, ...f.map((x) => (x.id === 'cv' ? leftItem(x.id, 'needs-resume') : ai(x.id)))), resume: used });
    await w.start();
    await w.run(4_000);
    expect([told(w).resumeIn, w.why('cv'), w.state('a')]).toEqual(['answers', 'needs-resume', 'ai']);
  });

  it('nothing of ours in it: nothing is said, and an answer of the person\'s own is not one written from the resume', async () => {
    const w = world({ id: 'cv', kind: 'file' }, { id: 'a' });
    w.answer = (f, n) => ({ ...reply(`r${n}`, ...f.map((x) => leftItem(x.id, x.id === 'cv' ? 'needs-resume' : 'pay'))), resume: used });
    await w.start();
    await w.run(4_000);
    expect(told(w).resumeIn).toBeUndefined();
    const k = world({ id: 'a' });
    k.answer = (f, n) => ({ ...reply(`r${n}`, { ...fill('a', 'v-a', 'ai'), basis: 'saved', saved: 'Q' } as FillItem), resume: used });
    await k.start();
    await k.run(4_000);
    expect([k.state('a'), told(k).resumeIn]).toEqual(['ai', undefined]);
  });

  it('Clear of the file and a Reset take what it said away', async () => {
    const w = world({ id: 'cv', kind: 'file' }, { id: 'a' });
    w.answer = (f, n) => ({ ...reply(`r${n}`, ...f.map((x) => (x.id === 'cv' ? file(x.id) : fill(x.id)))), resume: used });
    await w.start();
    await w.run(4_000);
    expect(told(w).resumeIn).toBe('file');
    await w.engine.clear('cv');
    await w.run(4_000);
    expect([told(w).resumeIn, w.state('cv')]).toEqual([undefined, 'cleared']);
    void w.engine.undo();
    await w.run(4_000);
    expect(told(w).resumeIn).toBeUndefined();
  });

  it('the person puts another file in: it is not ours', async () => {
    const w = world({ id: 'cv', kind: 'file' }, { id: 'a' });
    w.answer = (f, n) => ({ ...reply(`r${n}`, ...f.map((x) => (x.id === 'cv' ? file(x.id) : fill(x.id)))), resume: used });
    await w.start();
    await w.run(4_000);
    w.set('cv', 'mine.pdf');
    w.engine.blur('cv');
    expect([w.state('cv'), told(w).resumeIn]).toEqual(['edited', undefined]);
  });
});
