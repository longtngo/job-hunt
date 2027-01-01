// The engine and a question the reader saw and could not read (backlog 5): told, never asked about, never "all checked".
import type { Field, Gap } from '@jh/shared/form-scan';
import { describe, expect, it } from 'vitest';
import { allChecked, counts, createEngine, type EngineIo } from './engine';

const field = { id: '1', kind: 'text', label: 'Name', name: 'n', required: true, options: [], value: '', stamped: false, userValue: false, formValue: '', attrs: '', placeholder: null, section: '' } as Field;
const GAP: Gap = { id: '2', label: 'State', required: true, kind: 'list' };

function run(gaps: Gap[]) {
  const el = { isConnected: true, checkVisibility: () => true } as unknown as Element;
  const state = { gaps, shows: '', asked: [] as Field[][], reports: [] as Record<string, unknown>[] };
  const io = {
    readFields: () => [{ ...field, value: state.shows }], gaps: () => state.gaps, element: (id: string) => (id === '1' ? el : undefined),
    locate: () => 'gone', held: () => false, touched: () => false, gave: () => false, gestureSince: () => false,
    readBack: () => state.shows, writeField: async () => ((state.shows = 'Ada'), 'ok'), restore: async () => true, idle: async () => undefined,
    ask: async (fields: Field[]) => (state.asked.push(fields), { ok: true, reply: { id: 'r', job: null, items: [{ id: '1', required: true, state: 'fill', value: 'Ada', from: 'details' }] } }),
    poll: async () => undefined, stop: () => undefined, report: (s: Record<string, unknown>) => state.reports.push(s), wait: async () => undefined, clock: () => 0, page: () => 'p',
  } as unknown as EngineIo;
  return { engine: createEngine(io), state };
}
const settled = () => new Promise((r) => setTimeout(r, 20));

describe('questions that were not read', () => {
  it('are in the report and the list, and not in the ask', async () => {
    const { engine, state } = run([GAP]);
    await engine.start();
    await settled();
    expect(state.asked.map((a) => a.map((f) => f.id))).toEqual([['1']]);
    expect(state.reports.at(-1)).toMatchObject({ name: 'done', counts: { check: 0, left: 0, unread: 1 }, entries: [{ id: '1', state: 'yours' }, { id: '2', label: 'State', required: true, state: 'unread' }] });
  });

  it('a form with one is never all checked, and the way round leads to it', async () => {
    const { engine, state } = run([GAP]);
    await engine.start();
    await settled();
    expect(counts(engine.entries()).unread).toBe(1);
    expect(allChecked(engine.entries())).toBe(false);
    expect(engine.next()).toBe('2');
    // The person answered it: the page's read says so.
    state.gaps = [];
    engine.refresh();
    expect(allChecked(engine.entries())).toBe(true);
    expect(engine.next()).toBeUndefined();
  });

  it('nothing but them on the page: still no form', async () => {
    const { engine, state } = run([GAP]);
    (state as { shows: string }).shows = '';
    const none = createEngine({ readFields: () => [], gaps: () => [GAP], element: () => undefined, page: () => 'p', report: (s: Record<string, unknown>) => state.reports.push(s), stop: () => undefined } as unknown as EngineIo);
    await none.start();
    expect(state.reports.at(-1)?.['name']).toBe('no-form');
    expect(engine.entries()).toEqual([]);
  });
});
