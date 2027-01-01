// The engine and the AI's reading of what the code missed (backlog 5): when one starts by itself, and what a Stop, a failure and a new press do to it.
import type { Field, Gap } from '@jh/shared/form-scan';
import { describe, expect, it } from 'vitest';
import { createEngine, type AiView, type EngineIo } from './engine';
import type { Read, ReadWhat } from './read-form';

const field = (id: string, o: Partial<Field> = {}): Field => ({ id, kind: 'text', label: `Q${id}`, name: null, required: true, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '', ...o });
const GAP = (id: string): Gap => ({ id, label: `G${id}`, required: true, kind: 'list' });
const tick = () => new Promise((r) => setTimeout(r, 15));

/** Fields and gaps by id; each reading waits for `answer`, and what it finds stands on the page from then on. */
function run(fields: Field[], gaps: Gap[]) {
  const els = new Map<string, Element>();
  const el = (id: string) => els.get(id) ?? (els.set(id, { id, isConnected: true, checkVisibility: () => true, contains: (o: unknown) => o === els.get(id) } as unknown as Element), els.get(id)!);
  const s = {
    fields, gaps, shows: {} as Record<string, string>, asked: [] as string[][], reads: [] as ReadWhat[], stops: 0, tried: new Set<string>(),
    last: {} as { name: string; ai: AiView; counts: Record<string, number>; entries: { id: string; state: string; why?: string; reading?: boolean }[] },
    answer: undefined as ((r: Read) => void) | undefined,
    found(...ids: string[]) {
      s.fields = [...s.fields, ...ids.map((id) => field(id, { found: true }))];
      s.gaps = s.gaps.filter((g) => !ids.includes(g.id));
      s.gaps.forEach((g) => s.tried.add(g.id));
      s.answer!({ ok: true, ids, opening: [], late: Promise.resolve([]) });
    },
  };
  const io = {
    readFields: () => s.fields.map((f) => ({ ...f, value: s.shows[f.id] ?? '' })), gaps: () => s.gaps, element: el,
    worth: () => s.gaps.filter((g) => !s.tried.has(g.id)).map((g) => g.id), cantRead: (id: string) => s.tried.has(id),
    read: (what: ReadWhat, signal: AbortSignal) => new Promise<Read>((r) => { s.reads.push(what); s.answer = r; signal.addEventListener('abort', () => r({ ok: false, why: 'stopped' })); }),
    locate: () => 'gone', held: () => false, touched: () => false, gave: () => false, gestureSince: () => false,
    readBack: (t: { field: Field }) => s.shows[t.field.id] ?? '', writeField: async (t: { field: Field }) => ((s.shows[t.field.id] = 'x'), 'ok'), restore: async () => true, idle: async () => undefined,
    ask: async (fs: Field[]) => (s.asked.push(fs.map((f) => f.id)), { ok: true, reply: { id: `r${s.asked.length}`, job: null, items: fs.map((f) => ({ id: f.id, required: true, state: 'fill', value: 'x', from: 'details' })) } }),
    poll: async () => undefined, stop: () => void s.stops++, report: (r: never) => void (s.last = r), wait: async () => undefined, clock: () => 0, page: () => 'p',
  } as unknown as EngineIo;
  return { engine: createEngine(io), s };
}

describe('the reading of what was missed', () => {
  it('starts by itself for a gap, never without one, and its questions are asked for with no other', async () => {
    const none = run([field('1')], []);
    await none.engine.start();
    await tick();
    expect([none.s.reads.length, none.s.last.ai]).toEqual([0, { link: 'missing' }]);

    const { engine, s } = run([field('1')], [GAP('2'), GAP('3')]);
    await engine.start();
    await tick();
    expect([s.reads, s.last.ai, s.last.counts['unread'], s.last.entries.filter((e) => e.reading).length]).toEqual([[{}], { busy: 'auto' }, 2, 2]);
    s.found('2');
    await tick();
    expect(s.asked).toEqual([['1'], ['2']]);
    // The one it did not find is left for the person, and is not read for again by itself.
    expect(s.last.ai).toEqual({ note: 'read', n: 1, link: 'missing' });
    expect(s.last.entries.find((e) => e.id === '3')).toMatchObject({ state: 'left', why: 'cant-read' });
    engine.refresh();
    await tick();
    expect(s.reads).toHaveLength(1);
    // A question that comes up later is.
    s.gaps = [...s.gaps, GAP('4')];
    engine.refresh();
    await tick();
    expect(s.reads).toHaveLength(2);
  });

  it('a Stop ends it alone when the rest is done; what it finds after that is not used, and nothing starts by itself', async () => {
    const { engine, s } = run([field('1')], [GAP('2')]);
    await engine.start();
    await tick();
    engine.stop();
    await tick();
    expect([s.stops, s.last.name, s.last.ai]).toEqual([0, 'done', { note: 'stopped' }]);
    s.answer!({ ok: true, ids: ['2'], opening: [], late: Promise.resolve([]) });
    s.gaps = [GAP('5')];
    engine.refresh();
    await tick();
    expect([s.asked, s.reads.length]).toEqual([[['1']], 1]);
    void engine.readAgain();
    await tick();
    expect(s.last.ai).toEqual({ busy: 'auto' });
  });

  it.each([['failed', { note: 'failed' }], ['page', { link: 'missing' }], ['form', {}]] as const)('%s, by itself', async (why, ai) => {
    const { engine, s } = run([field('1')], [GAP('2')]);
    await engine.start();
    await tick();
    s.answer!({ ok: false, why });
    await tick();
    expect([s.last.ai, s.last.counts['unread']]).toEqual([ai, 1]);
    engine.refresh();
    await tick();
    expect(s.reads).toHaveLength(1);
  });

  it('a Reset and a new page end it', async () => {
    const { engine, s } = run([field('1')], [GAP('2')]);
    await engine.start();
    await tick();
    await engine.undo();
    s.found('2');
    await tick();
    expect([s.last.name, s.asked.length, s.last.ai.busy]).toEqual(['undone', 1, undefined]);
  });

  it('the question pointed at: in already, left, or read on its own; the first press of the link reads the whole form', async () => {
    const { engine, s } = run([field('1'), field('7')], []);
    await engine.start();
    await tick();
    void engine.missing();
    await tick();
    expect(s.reads).toEqual([{ more: true }]);
    s.found();
    await tick();
    expect(s.last.ai).toEqual({ note: 'none', link: 'point' });
    engine.point();
    expect(s.last.ai).toEqual({ busy: 'point' });
    await engine.pointed();
    expect(s.last.ai).toEqual({ link: 'point' });
    engine.point();
    await engine.pointed({ contains: (o: { id?: string }) => o.id === '1' } as unknown as Element);
    expect(s.last.ai).toEqual({ note: 'already', link: 'point' });
    engine.point();
    const block = { contains: () => false } as unknown as Element;
    void engine.pointed(block);
    await tick();
    expect(s.reads.at(-1)).toEqual({ one: true, at: block });
    s.found('9');
    await tick();
    expect(s.last.ai).toEqual({ note: 'one', link: 'point' });
  });
});
