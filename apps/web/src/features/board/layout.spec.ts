import type { ClientRect, CollisionDetection } from '@dnd-kit/core';
import { collapses, collision, foldedColumn, phoneColumn, saveFolded, savePhoneColumn } from './layout';

const base = { count: 0, footer: false };

describe('collapses', () => {
  it('an empty column on a wide screen collapses', () => expect(collapses(base)).toBe(true));
  it('a column with cards keeps its width', () => expect(collapses({ ...base, count: 1 })).toBe(false));
  it('a footer (Done with only old jobs hidden) keeps the column open so Show stays reachable', () => expect(collapses({ ...base, footer: true })).toBe(false));
});

describe('phone column memory', () => {
  afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });
  it('defaults to the Inbox', () => expect(phoneColumn()).toBe('ingested'));
  it('remembers the picked column in sessionStorage', () => {
    savePhoneColumn('applied');
    expect(sessionStorage.getItem('jh.boardColumn')).toBe('applied');
    expect(phoneColumn()).toBe('applied');
  });
  it('an unknown stored value falls back to the Inbox', () => {
    sessionStorage.setItem('jh.boardColumn', 'nope');
    expect(phoneColumn()).toBe('ingested');
  });
  it('storage that throws falls back to the Inbox and saving does not throw', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(phoneColumn()).toBe('ingested');
    expect(() => savePhoneColumn('applied')).not.toThrow();
  });
});

describe('collision', () => {
  const rect = (left: number, width: number, top = 0, height = 600): ClientRect => ({ left, width, top, height, right: left + width, bottom: top + height });
  // A wide column at 0-256, a collapsed strip at 264-304, a wide column at 312-568 (a gap at 304-312).
  const rects = new Map<string, ClientRect>([['wide', rect(0, 256)], ['strip', rect(264, 40)], ['next', rect(312, 256)]]);
  const hit = (collisionRect: ClientRect, pointerCoordinates: { x: number; y: number } | null) =>
    collision({ active: {} as never, collisionRect, droppableRects: rects, droppableContainers: [...rects.keys()].map((id) => ({ id })) as never, pointerCoordinates } as Parameters<CollisionDetection>[0]).map((c) => c.id);
  // The dragged card overlaps the wide neighbour far more than the strip.
  const card = rect(200, 240, 100, 100);

  it('a pointer over the strip drops on the strip, though the card mostly covers the next column', () => expect(hit(card, { x: 284, y: 150 })).toEqual(['strip']));
  it('a pointer in a gap drops nowhere', () => expect(hit(card, { x: 308, y: 150 })).toEqual([]));
  it('the keyboard uses the card centre', () => expect(hit(rect(220, 240, 100, 100), null)).toEqual(['next']));
  it('the keyboard with the centre on no column (here the gap) falls back to the nearest column centre', () => expect(hit(rect(188, 240, 100, 100), null)[0]).toBe('strip'));
  it('22 keyboard steps of 25 px across 40 px strips with 8 px gaps only ever move the target right', () => {
    // Applied open at 0-256, four strips, then Done: the 1280 layout with one card.
    const ids = ['applied', 's1', 's2', 's3', 's4', 'done'];
    const lay = new Map<string, ClientRect>([['applied', rect(0, 256)], ...[0, 1, 2, 3].map((i): [string, ClientRect] => [`s${i + 1}`, rect(264 + i * 48, 40)]), ['done', rect(456, 256)]]);
    const seen: string[] = [];
    for (let i = 0; i <= 22; i++) {
      const c = rect(8 + i * 25, 240, 100, 100);
      seen.push(String(collision({ active: {} as never, collisionRect: c, droppableRects: lay, droppableContainers: ids.map((id) => ({ id })) as never, pointerCoordinates: null } as Parameters<CollisionDetection>[0])[0]?.id));
    }
    const idx = seen.map((s) => ids.indexOf(s));
    expect(idx.every((v, i) => v >= 0 && (i === 0 || v >= idx[i - 1]))).toBe(true);
    expect(new Set(seen)).toEqual(new Set(ids));
  });
});

describe('folded columns', () => {
  beforeEach(() => localStorage.removeItem('jh.boardFolded'));
  afterEach(() => vi.restoreAllMocks());
  it('remembers a fold per column; an untouched one is undefined', () => {
    saveFolded('applied', true);
    expect(foldedColumn('applied')).toBe(true);
    expect(foldedColumn('screening')).toBeUndefined();
  });
  it('keeps every column\'s own choice, open and folded', () => {
    saveFolded('applied', true);
    saveFolded('screening', false);
    expect(JSON.parse(localStorage.getItem('jh.boardFolded') ?? '')).toEqual({ applied: true, screening: false });
  });
  it.each(['{bad', '[1]', 'null', '{"applied":"yes"}', '{"applied":1}'])('ignores %s', (raw) => {
    localStorage.setItem('jh.boardFolded', raw);
    expect(foldedColumn('applied')).toBeUndefined();
  });
  it('a save over unreadable storage starts afresh', () => {
    localStorage.setItem('jh.boardFolded', '[1]');
    saveFolded('applied', true);
    expect(JSON.parse(localStorage.getItem('jh.boardFolded') ?? '')).toEqual({ applied: true });
  });
  it('a save over stored non-JSON still saves', () => {
    localStorage.setItem('jh.boardFolded', '{bad');
    saveFolded('applied', true);
    expect(foldedColumn('applied')).toBe(true);
  });
  it('blocked storage reads undefined and a save does not throw', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(foldedColumn('applied')).toBeUndefined();
    expect(() => saveFolded('applied', true)).not.toThrow();
  });
});
