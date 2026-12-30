// A press that is the person's (design I2): a trusted event on a control they could see and had time to see. Each part
// is drawn in the browser's top layer (`raise`), where no style on <html> cuts, masks, fades or turns it. The browser
// says whether it is covered or not drawn (IntersectionObserver v2), sampling says whether it moved, and a gauge says
// whether the page zooms what it paints: zoom is the one style of <html> that reaches the top layer.
export const SETTLE_MS = 700;
const SAMPLE_MS = 100;
/** Wide enough that any zoom changes how much of it is in the window, which is what makes the observer report. */
const GAUGE_PX = 10_000;
const STEPS = Array.from({ length: 1_001 }, (_, i) => i / 1_000);

/** `visible` is unset while the part takes no room. `since`: the last time it appeared or moved. */
type Seen = { at: string; since: number; visible?: boolean };
type Entry = IntersectionObserverEntry & { isVisible?: boolean };
const seen = new Map<Element, Seen>();
let observer: IntersectionObserver | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
/** `painted`: the gauge's width as last drawn. Unset until the browser has drawn it once. */
let gauge: { el: HTMLElement; observer: IntersectionObserver; painted?: number } | undefined;
let moves: MutationObserver | undefined;

/** Opens one of our elements in the top layer. It is in a closed root, so the page has no handle to close it. */
export function raise(el: HTMLElement): void {
  el.popover = 'manual';
  el.showPopover();
}

const OWN = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'touchstart', 'touchend', 'keydown', 'keypress', 'keyup', 'focusin', 'focusout'];

/** The hosts we made, in either bundle. A page can write our attribute on its own cover, never an entry here. */
export const OUR_NODES = ((globalThis as { jhNodes?: WeakSet<Element> }).jhNodes ??= new WeakSet());

/**
 * What is done on our parts is not told to the page: no press outside its dialog, no key for its shortcuts. Stopped at
 * our host, so our own listeners, on the parts or at the window in capture, still hear it.
 * ponytail: a capture listener of the page hears it first. A focus trap that pulls the cursor back is met in overlay.ts.
 */
export function keepFromPage(host: Element): void {
  // Known as ours to what writes into the page (fill/write.ts): our own bar or tag is no cover.
  OUR_NODES.add(host);
  for (const type of OWN) host.addEventListener(type, (e) => e.stopPropagation());
}

const restart = () => seen.forEach((s) => { s.since = performance.now(); });

/**
 * What the last painted frame held, not what a script reads at the press: a page can put a zoom on for each paint and
 * take it off again. The observer reports after every script of the frame has run.
 */
function measure(root: Node): void {
  if (gauge?.el.getRootNode() === root) return;
  gauge?.observer.disconnect();
  gauge?.el.remove();
  const el = document.createElement('div');
  el.className = 'jh-gauge';
  el.style.cssText = `position:fixed;inset:0 auto auto 0;width:${GAUGE_PX}px;height:1px;margin:0;border:0;padding:0;visibility:hidden;pointer-events:none`;
  (root as ShadowRoot).append(el);
  raise(el);
  const made: NonNullable<typeof gauge> = {
    el,
    observer: new IntersectionObserver((entries) => {
      const width = entries[entries.length - 1].boundingClientRect.width;
      if (width === made.painted) return;
      made.painted = width;
      restart();
    }, { threshold: STEPS }),
  };
  gauge = made;
  made.observer.observe(el);
}

/**
 * The page can take our host out or move it. Taking it out closes what we had opened, so it is opened again, and the
 * 700 ms start over.
 */
function hostMoved(records: MutationRecord[]): void {
  const touched = records.flatMap((r) => [...r.removedNodes, ...r.addedNodes]);
  for (const part of seen.keys()) {
    const root = part.getRootNode() as ShadowRoot;
    if (!touched.includes(root.host)) continue;
    restart();
    if (!root.host.isConnected) continue;
    for (const el of root.querySelectorAll<HTMLElement>('[popover]')) {
      el.togglePopover(true);
    }
  }
}

function sample(el: Element, s: Seen): void {
  const r = el.getBoundingClientRect();
  const at = `${r.left},${r.top},${r.width},${r.height}`;
  if (at === s.at) return;
  s.at = at;
  s.since = performance.now();
}

/** The clock runs only while a part is on screen: a hidden pill or a closed menu costs nothing. */
function pace(): void {
  if ([...seen.values()].some((s) => s.visible !== undefined)) {
    // ponytail: ten rect reads a second per part on screen; a move is caught at the press either way.
    timer ??= setInterval(() => seen.forEach((s, part) => s.visible !== undefined && sample(part, s)), SAMPLE_MS);
    return;
  }
  clearInterval(timer);
  timer = undefined;
}

/** The 700 ms can only be told of a part watched since it was built. */
export function watch(el: Element): void {
  if (seen.has(el)) return;
  const first: Seen = { at: '', since: 0 };
  sample(el, first);
  seen.set(el, first);
  measure(el.getRootNode());
  if (!moves) {
    moves = new MutationObserver(hostMoved);
    moves.observe(document.documentElement, { childList: true });
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries as Entry[]) {
        const s = seen.get(e.target);
        if (!s) continue;
        // Seen means all of it: a part cut away by a scroller or a paint box still counts as visible to Chrome.
        const visible = e.boundingClientRect.width > 0 ? e.isVisible === true && e.intersectionRatio === 1 : undefined;
        if (visible && !s.visible) {
          // The clock starts when Chrome says visible: the place it has now is not a move.
          sample(e.target, s);
          s.since = performance.now();
        }
        s.visible = visible;
      }
      pace();
    },
    // trackVisibility and delay are Chrome's, and not in TypeScript's DOM yet.
    { threshold: [1], trackVisibility: true, delay: 100 } as IntersectionObserverInit,
  );
  observer.observe(el);
}

export function unwatch(el: Element): void {
  if (!seen.delete(el)) return;
  observer?.unobserve(el);
  if (seen.size === 0) {
    gauge?.observer.disconnect();
    gauge?.el.remove();
    gauge = undefined;
  }
  pace();
}

/** Wholly inside the window and drawn at the size it was laid out: no transform or zoom on it or anything above. */
function whole(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
    Math.abs(r.width - el.offsetWidth) <= 1 && Math.abs(r.height - el.offsetHeight) <= 1;
}

/**
 * Drawn as we meant it: in the top layer, under a host that is where we put it, and at no zoom other than the one the
 * last frame was painted with.
 * ponytail: a page's own popover or dialog, and a full screen page, lie over our parts. The press is refused and the
 * text sends the user to the right-click, which works.
 */
function raised(part: Element): boolean {
  if ((part.getRootNode() as ShadowRoot).host?.parentNode !== document.documentElement) return false;
  if (!part.closest('[popover]')?.matches(':popover-open')) return false;
  return gauge?.painted === undefined || gauge.painted === gauge.el.getBoundingClientRect().width;
}

/** Whether the control is what is under the press: at its point, or at the control's middle for a press by key. */
function hit(e: Event, control: Element): boolean {
  const { detail, clientX, clientY } = e as MouseEvent;
  const r = control.getBoundingClientRect();
  const [x, y] = detail ? [clientX, clientY] : [r.left + r.width / 2, r.top + r.height / 2];
  const at = (control.getRootNode() as ShadowRoot).elementFromPoint(x, y);
  return !!at && control.contains(at);
}

/**
 * Whether this press may act. `parts` are the control and the question it belongs to. `covered` is called when a part
 * cannot be seen; a press that only came too soon after it appeared or moved says nothing.
 *
 * `framed`: we are in a vendor's frame. There the browser's "visible" counts our own bar and button in the page around
 * it as covering all of the frame (measured), so it is not asked: the control, the first of `parts`, is to be what is
 * under the press, inside the frame. A cover that lets presses through is then not seen (ruled).
 */
export function trusted(e: Event, parts: Element[], covered?: () => void, framed = false): boolean {
  if (!e.isTrusted || parts.length === 0) return false;
  const states: Seen[] = [];
  for (const part of parts) {
    const s = seen.get(part);
    if (!s) return false;
    sample(part, s);
    states.push(s);
  }
  const unseen = framed ? !hit(e, parts[0]) : states.some((s) => s.visible === false);
  if (unseen || parts.some((p) => !whole(p as HTMLElement) || !raised(p))) {
    covered?.();
    return false;
  }
  const now = performance.now();
  return gauge?.painted !== undefined && states.every((s) => (framed || s.visible === true) && now - s.since >= SETTLE_MS);
}
