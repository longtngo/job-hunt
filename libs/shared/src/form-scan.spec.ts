import { quietScan, REQUIRED_MARK, scanArgs } from './form-scan';

type At = [number, number];
/** Every `behavior` a scroll was asked with: a CSS `scroll-behavior: smooth` page animates anything but 'instant'. */
const how = new Set<ScrollBehavior | undefined>();
/** A scroller that moves as asked, and an element whose box follows its scrollers. No DOM: only what quietScan touches. */
const box = (left: number, top: number, parentElement: unknown = null) => ({
  scrollLeft: left,
  scrollTop: top,
  parentElement,
  assignedSlot: null,
  getRootNode: () => ({}),
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  scrollBy(o: ScrollToOptions) {
    how.add(o.behavior);
    this.scrollLeft += o.left ?? 0;
    this.scrollTop += o.top ?? 0;
  },
  scrollTo(o: ScrollToOptions) {
    how.add(o.behavior);
    this.scrollLeft = o.left ?? 0;
    this.scrollTop = o.top ?? 0;
  },
});
const at = (b: { scrollLeft: number; scrollTop: number }): At => [b.scrollLeft, b.scrollTop];

describe('REQUIRED_MARK', () => {
  it('takes the marks at the end only, and reads 100k of them that are not at the end in under 200 ms', () => {
    expect('Name * ✱ (required)'.replace(REQUIRED_MARK, '')).toBe('Name');
    const at = performance.now();
    for (const mark of ['*', '(required)']) `${mark.repeat(100_000 / mark.length)}x`.replace(REQUIRED_MARK, '');
    expect(performance.now() - at).toBeLessThan(200);
  });
});

describe('quietScan', () => {
  const real = () => undefined;
  class FakeElement {
    assignedSlot: unknown = null;
    constructor(
      public parentElement: unknown,
      private x: number,
      private y: number,
    ) {}
    getRootNode = () => ({});
    getBoundingClientRect = () => ({ left: this.x, top: this.y, width: 10, height: 10 });
  }
  const proto = FakeElement.prototype as unknown as { scrollIntoView: (this: unknown, o?: unknown) => void };
  const win = box(3, 40);
  const outer = box(5, 7, win);
  // `inner` is the top of a shadow tree in `host`; `slot` is where `slotted` (a child of `light`) is shown.
  const host = box(2, 4, outer);
  const inner = box(11, 13);
  inner.getRootNode = () => ({ host });
  const slot = box(17, 19, outer);
  const light = box(23, 29, outer);

  beforeEach(() => {
    proto.scrollIntoView = real;
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 600);
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Runs quietScan with a document whose field query (the react-select probe) calls `inside`. */
  const run = (inside: () => void, scrollingElement: unknown = win) => {
    vi.stubGlobal('document', {
      scrollingElement,
      querySelectorAll: () => {
        inside();
        return [];
      },
    });
    return quietScan(scanArgs({ formKnown: false, written: {}, nextId: 0 }, { name: null, id: '1', rs: true }));
  };
  const scrolled: At[][] = [];
  const scrollBoth = () => {
    const slotted = new FakeElement(light, 700, 1000);
    slotted.assignedSlot = slot;
    for (const el of [new FakeElement(inner, 500, 900), slotted]) {
      proto.scrollIntoView.call(el, { block: 'center' });
      scrolled.push(all());
    }
  };
  const all = () => [inner, host, slot, light, outer, win].map(at);
  const start: At[] = [[11, 13], [2, 4], [17, 19], [23, 29], [5, 7], [3, 40]];

  it('scrolls every scroller of this document while scan runs, then puts each back', () => {
    scrolled.length = 0;
    how.clear();
    expect(run(scrollBoth)).toEqual({ shows: [] });
    // Centre of the element minus centre of the box (50,50), or of the viewport (400,300) for the window.
    // The first element moves its own scrollers, across the shadow root; `slot` and `light` are not its.
    expect(scrolled[0]).toEqual([[466, 868], [457, 859], [17, 19], [23, 29], [460, 862], [108, 645]]);
    // The second goes through its slot, not its DOM parent, and moves `outer` and the window a second time.
    expect(scrolled[1]).toEqual([[466, 868], [457, 859], [672, 974], [23, 29], [1115, 1817], [413, 1350]]);
    expect(all()).toEqual(start);
    expect([...how]).toEqual(['instant']);
    expect(proto.scrollIntoView).toBe(real);
  });

  it('restores the prototype method and the positions when scan throws', () => {
    expect(() =>
      run(() => {
        scrollBoth();
        throw new Error('scan failed');
      }),
    ).toThrow('scan failed');
    expect(all()).toEqual(start);
    expect(proto.scrollIntoView).toBe(real);
  });

  it('still moves the ancestors of a document with no scrolling element', () => {
    run(() => {
      proto.scrollIntoView.call(new FakeElement(outer, 500, 900), {});
      expect(at(outer)).not.toEqual([5, 7]);
      expect(at(win)).not.toEqual([3, 40]);
    }, null);
    expect(all()).toEqual(start);
  });
});
