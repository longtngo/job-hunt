import type { ClientRect, CollisionDetection, KeyboardCoordinateGetter } from '@dnd-kit/core';
import { collision, foldedColumn, saveFolded, toTarget } from './layout';

const rect = (left: number, width: number, top = 0, height = 100): ClientRect => ({ left, width, top, height, right: left + width, bottom: top + height });

describe('collision', () => {
  const rects = new Map([['a', rect(0, 100)], ['b', rect(110, 40)]]);
  const run = (collisionRect: ClientRect, pointer: { x: number; y: number } | null) =>
    collision({ collisionRect, pointerCoordinates: pointer, droppableRects: rects, droppableContainers: [...rects.keys()].map((id) => ({ id })), active: {} } as unknown as Parameters<CollisionDetection>[0])[0]?.id;

  it('the pointer decides: a narrow strip takes a drop under it', () => expect(run(rect(20, 100), { x: 120, y: 50 })).toBe('b'));
  it('the keyboard has no pointer: the column under the card\'s centre', () => expect(run(rect(70, 100), null)).toBe('b'));
  it('in a gap, the column whose centre is nearest', () => expect(run(rect(55, 100), null)).toBe('b'));
});

describe('the keyboard goes from target to target', () => {
  // Two targets above (Snooze, Finished) and three columns below them.
  const boxes: [string, ClientRect][] = [['snoozed', rect(500, 90, 0, 36)], ['done', rect(600, 100, 0, 36)], ['applied', rect(0, 400, 50, 600)], ['screening', rect(410, 200, 50, 600)], ['offered', rect(620, 100, 50, 600)]];
  const step = (code: string, over: string, card: ClientRect) => {
    const e = { code, preventDefault: vi.fn() };
    return toTarget(e as unknown as KeyboardEvent, { context: { over: { id: over }, collisionRect: card, droppableRects: new Map(boxes), droppableContainers: { getEnabled: () => boxes.map(([id]) => ({ id })) } } } as unknown as Parameters<KeyboardCoordinateGetter>[1]);
  };
  const card = rect(100, 200, 100, 100); // its centre is over Applied

  it('right and left move one column along', () => {
    expect(step('ArrowRight', 'applied', card)).toEqual({ x: 410, y: 90 });
    expect(step('ArrowLeft', 'screening', rect(410, 200, 90, 100))).toEqual({ x: 100, y: 90 });
  });
  it('at the end it stays', () => expect(step('ArrowLeft', 'applied', card)).toBeUndefined());
  it('goes from the column the card is on, though the card lies at one end of it', () => expect(step('ArrowRight', 'applied', rect(0, 100, 90, 100))).toEqual({ x: 460, y: 90 }));
  it('up reaches the nearest of Snooze and Finished, then moves between them, and down comes back', () => {
    expect(step('ArrowUp', 'applied', card)).toEqual({ x: 445, y: -32 });
    expect(step('ArrowRight', 'snoozed', rect(445, 200, -32, 100))).toEqual({ x: 550, y: -32 });
    expect(step('ArrowDown', 'done', rect(550, 200, -32, 100))).toEqual({ x: 570, y: 90 });
  });
  it('other keys are left to the sensor', () => expect(step('KeyA', 'applied', card)).toBeUndefined());
});

describe('column folds', () => {
  afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
  it('are remembered per column; a never-touched one has none', () => {
    saveFolded('applied', true);
    expect([foldedColumn('applied'), foldedColumn('screening')]).toEqual([true, undefined]);
  });
  it('storage that throws reads as never touched and saving does not throw', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(foldedColumn('applied')).toBeUndefined();
    expect(() => saveFolded('applied', true)).not.toThrow();
  });
});
