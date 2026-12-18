// The window capture listeners the content script installs at document_start, before any state is known: the one
// that owns the plus, and the one that records the link a drag started on for the corner button.
//
// Measured (design, rounds 1-2): stopping propagation alone also stops the plus's own handler inside the closed
// shadow root, so the action has to run HERE. The eight types are what a plus must swallow: without
// pointerdown/mousedown/mouseup/auxclick a middle-click still opens a tab, and without keydown/keypress/keyup the
// page's own handler takes Enter and navigates (LinkedIn). Enter/Space need keydown because preventDefault on
// keydown suppresses the button's native click.
//
// Deviation from the design's wording, measured: swallowing EVERY key type traps the keyboard. A Tab keydown while
// a plus is focused has the plus host as its target, so it is swallowed and focus never leaves - measured 4/4 tab
// presses landed back on the same plus, and the spec's "Tab on to a second plus, press Space" arm could never
// reach one. The key types are therefore swallowed only for the two keys the plus acts on (Enter, Space), which is
// exactly what the design measured for; every other key behaves as it would on any other element.
export type PlusHandle = { activate(): void; focusable: boolean };

const TYPES = ['pointerdown', 'mousedown', 'mouseup', 'click', 'auxclick', 'keydown', 'keypress', 'keyup'];
const ACTIVATING_KEYS = new Set(['Enter', ' ']);

export function installCapture(isPlusHost: (target: EventTarget | null) => PlusHandle | null): void {
  for (const type of TYPES) {
    window.addEventListener(
      type,
      (event: Event) => {
        const handle = isPlusHost(event.target);
        // Invariant 1: only a trusted user action sends. Everything past this line is gated on isTrusted, so a
        // page script cannot trigger, and cannot even suppress the page's own handling of its forged events.
        if (!handle || !event.isTrusted) return;
        if (type === 'keydown' || type === 'keypress' || type === 'keyup') {
          // Let every key that is not the plus's own activation through, so Tab can move focus off it.
          if (!ACTIVATING_KEYS.has((event as KeyboardEvent).key)) return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === 'click') {
          handle.activate();
          return;
        }
        // Enter/Space on a focused plus. preventDefault on keydown suppresses the button's native click, so the
        // action has to run here too (measured).
        if (handle.focusable && type === 'keydown') handle.activate();
      },
      true,
    );
  }
}

/**
 * The drag capture the corner button reads: the link whose `dragstart` was seen, handed over as it happens and
 * cleared on `dragend`.
 *
 * Why this beats reading the drag data alone: a page's own document-level dragstart handler runs AFTER a window
 * capture listener (measured), so the link recorded HERE survives a page that rewrites `text/uri-list` into a
 * tracker URL - which is exactly what the spec's tracker arm does. Clearing on dragend is what stops a later drop
 * with no dragstart of its own from reusing it (the spec's stale-value arm).
 *
 * A window dragend is not enough on its own. A page that cancels dragstart (`ondragstart="return false"`) gets no drag
 * and no dragend, and a link removed mid-drag gets its dragend on a detached node that never reaches this window (both
 * measured: the next outside drop sent the stale link - ~/reports/job-hunt/2026-12/2026-12-17/b45-final-review/
 * fr-probe-3.log and ~/reports/job-hunt/2026-12/2026-12-17/b45-ff-review/ffA-probe-head.vitest.log, D7). So the link is
 * also cleared when the drag turns out cancelled - read after every page handler has run, which a capture listener
 * cannot do in its own call - by a dragend heard on the dragged node itself, which still fires once it is detached,
 * and by the drop that uses it (corner.ts).
 *
 * Installed in every frame, like the plus listener. A drag that starts inside an iframe cannot reach the top frame's
 * button - drag events do not cross frames - so a frame's copy records a link the top frame never reads.
 */
export function installDragCapture(set: (href: string | null) => void): void {
  // Invariant 1 on the way out too: a page's synthetic dragend would clear the recorded link, and the drop would then
  // send the URL the page wrote into the drag data (measured: ffA2-probe-head.log, synthEndWindow / synthEndTarget).
  const clearOnTrusted = (event: Event): void => {
    if (event.isTrusted) set(null);
  };
  window.addEventListener(
    'dragstart',
    (event: Event) => {
      // Invariant 1: only a trusted user action is recorded. A page can dispatch a synthetic dragstart at itself, and
      // the recorded link is what the drop sends, so the gate is on the way in.
      if (!event.isTrusted) return;
      const target = event.target;
      // closest(), not a direct match: a drag usually starts on a child of the link, an image inside an anchor.
      const link = target instanceof Element ? target.closest('a') : null;
      set(link?.href ?? null);
      // On the node the drag started on, not `target`: inside an open shadow root `target` is retargeted to the host,
      // and a removed inner node's dragend reaches neither (measured: ffA2-probe-head.log, a5). A closed root hides that
      // node from composedPath too - the ceiling. Trusted only, like the window listener below.
      // Not `once`: a page's synthetic dragend at that node would use it up before the real one arrived.
      const node = event.composedPath()[0];
      const onEnd = (end: Event): void => {
        if (!end.isTrusted) return;
        set(null);
        node?.removeEventListener('dragend', onEnd);
      };
      node?.addEventListener('dragend', onEnd);
      // A task, not a microtask: a microtask runs between listeners, before the page's own dragstart handlers.
      // ponytail: a timer, not a window bubble listener, because a page's stopPropagation would silence that one.
      setTimeout(() => {
        if (event.defaultPrevented) set(null);
      });
    },
    true,
  );
  window.addEventListener(
    'dragend',
    clearOnTrusted,
    true,
  );
}