// The plus signs: one host span per job link, a closed shadow root inside it, and a reconcile that keeps every
// plus beside its own link through re-renders, reorders and recycled rows (invariant 4).
//
// Two measured decisions shape this file. Hosts are plain `span`s: a page can pre-register a custom element to
// block `attachShadow` on that tag. And the reconcile is O(pluses) cheap position checks per batch - the matcher
// runs only for a link whose href actually moved, which is why a `<base>` repoint or a `pushState` (neither of
// which mutates an href attribute) has to flag a full re-check.
import { TEXTS } from '../texts';
import { type PlusHandle } from './capture';
import { failText } from './corner';
import { askAgain, askKnown, startKnown, stopKnown } from './known';
import { placePlus, type Placement } from './placement';
import { sentState, type Sent } from './state';
import { makeStyleSheet } from './styles';

const MARKER = 'data-jh-plus';
const SVG_NS = 'http://www.w3.org/2000/svg';
// Glyph paths from the agreed prototype (ui-spec v3). One svg per plus with the path swapped in place, so a
// reconcile never rebuilds an element.
const GLYPH = { plus: 'M6 2v8M2 6h8', check: 'M2.3 6.3l2.4 2.4 5-5.4', x: 'M3 3l6 6M9 3l-6 6' };
// ui-spec: the reason bubble is shown briefly.
const BUBBLE_MS = 2_000;

type Matcher = (href: string) => boolean;

type Plus = PlusHandle & {
  host: HTMLElement;
  badge: HTMLElement;
  glyph: SVGPathElement;
  bub: HTMLElement;
  link: HTMLAnchorElement;
  scope: Element;
  spot: Element;
  mode: Placement['mode'];
  href: string;
  /** The reason bubble's hide timer, so a second failure cancels the first instead of letting it hide early. */
  bubbleTimer: ReturnType<typeof setTimeout> | null;
};

const pluses = new Map<HTMLAnchorElement, Plus>();
const handles = new WeakMap<EventTarget, Plus>();
// Dedup: at most one plus per resolved href within the link's list item (`li, article, [role=listitem]`), else its
// `div.posting`, else its parent. List items take precedence: a `div.posting` inside an `li` must not split the item.
// A Lever card holds a title link and an Apply link to the same posting. `div.posting` is Lever's card (not bare
// `.posting`: closest() matches the link itself, so an `a.posting` would become its own scope). It has no
// li/article/listitem, and the Apply link sits in `div.posting-apply` while the title link sits in `div.posting`, so
// the parent fallback gave two scopes and two pluses (measured: jobs.lever.co/palantir, 315 postings, 630 pluses).
// Accepted ceiling: a site that puts `div.posting` on a container wrapping many postings dedups by href across it,
// one plus per href there, which is the safe side. Rejected: a generic climb to the card boundary costs a subtree
// query per link per level, O(N^2) on large flat lists.
const scopes = new WeakMap<Element, Set<string>>();
// Links that have had a plus, or were refused as a link to the current page. A plus removed when the resolution
// stopped being a job has to come back when it is one again, and only a rescan knows that; `reconcile` walks
// `pluses`, so a link with no plus is invisible to it.
const matched = new Set<HTMLAnchorElement>();

let matcher: Matcher | null = null;
let observer: MutationObserver | null = null;
let sheet: CSSStyleSheet | null = null;
// How many times `startPlus` got past its guards. TEST-ONLY (content.ts exposes it): the guard against a double start.
let starts = 0;
let queued = false;
let pending: MutationRecord[] = [];
let rescanAll = false;
// Hrefs given back to a scope this batch, handed to a surviving link at the end of it by `flushReleased`.
const released = new Map<Element, Set<string>>();

/** The capture listener's lookup: a host is only ever a plus host once one exists. */
export function handleFor(target: EventTarget | null): PlusHandle | null {
  return target === null ? null : handles.get(target) ?? null;
}

/** How many times `startPlus` actually started. TEST-ONLY, see `starts`. */
export function plusStarts(): number {
  return starts;
}

/**
 * How many links the reconcile has seen a plus for. TEST-ONLY, exposed on the content script's global by
 * `content.ts`; no page can read it and no production path consumes it. `matched`'s retention is the one quantity a
 * spec about its growth has to read, and no DOM-visible channel reports it.
 */
export function matchedCount(): number {
  return matched.size;
}

/**
 * Every plus goes and nothing watches the page any more: the site was hidden, or the plus switch went off. Idempotent,
 * and `startPlus` may run again.
 */
export function stopPlus(): void {
  matcher = null;
  observer?.disconnect();
  observer = null;
  if (typeof navigation !== 'undefined') navigation.removeEventListener('currententrychange', onNavigate);
  document.removeEventListener('DOMContentLoaded', fullScan);
  document.removeEventListener('visibilitychange', onShown);
  stopKnown();
  window.removeEventListener('load', onLoad);
  for (const plus of pluses.values()) {
    plus.host.remove();
    // The dedup entry goes too, or a restart would take its own old plus for a duplicate and build none.
    scopes.get(plus.scope)?.delete(plus.href);
  }
  pluses.clear();
  matched.clear();
  pending = [];
  released.clear();
}

function onNavigate(): void {
  rescanAll = true;
  schedule();
}

/** Back on the tab: a job may have been added or deleted elsewhere. Trusted only, or the page could make us ask. */
function onShown(event: Event): void {
  if (event.isTrusted && document.visibilityState === 'visible') askAgain(Array.from(pluses.values(), (p) => p.href));
}

/** `ask`: may this document ask the app which jobs it has (known.ts, onJobSite)? */
export function startPlus(check: Matcher, ask = false): void {
  // Already running (the observer is the running marker): a second start would double every listener and plus.
  if (observer !== null) return;
  // ponytail: the ceiling is a start-up cost on EVERY page, job links or not. Measured at 4x throttle: a ~95-100 ms
  // longtask at `document_start`, present with the extension on and absent with it off, on a page with ZERO job links
  // (~24 ms unthrottled, below the observer's own 50 ms floor and below every bound the design states). The mechanism
  // is not pinned; the candidates are content-script bundle evaluation at `document_start`, this function, and the
  // `state` round trip. Recorded, not chased: neither perf arm measures it and no bound is breached unthrottled.
  // Upgrade path: time the three candidates separately in the content script's own world and move the expensive one
  // off `document_start`.
  starts += 1;
  matcher = check;
  if (ask) startKnown(showKnown);
  document.addEventListener('visibilitychange', onShown);
  // Kept across stopPlus: look.ts holds every sheet it is given, so a new one per restart would pile up.
  sheet ??= makeStyleSheet();

  // `style` and `class` are observed because a visibility change is what moves a plus: a card hidden at load has no
  // rendered title line, so it gets no plus, and revealing it is a style change the observer never saw (N3/S6:
  // measured, `all: 0` before AND after the reveal). With `href` alone the whole class of style-driven re-placing was
  // unreachable. The cost is measured in the feed arm and in a container-churn arm, both reported.
  //
  // ponytail: `role` is deliberately NOT in this filter, and that is a measured ceiling, not an oversight. `scopeOf`
  // matches `[role=listitem]`, so a `role` change on an ancestor re-keys nothing: measured on the wrapper shape, the
  // filtered observer produced ZERO records for `role=listitem` on a wrapper while an unfiltered observer saw the
  // record - so `setAttribute` does notify and the exclusion is the cause - the scope stayed stale, and a same-href
  // link added to the item the wrapper left got NO plus, where a direct-anchor-move control got one from the same
  // step. Two re-reviews disagreed on this; the measurement settles it on the CONSEQUENCE (a link that should have
  // got a plus did not), because an instrument that recomputes the scope at read time follows the DOM whether or not
  // the extension re-keyed it, and reads as a repair when nothing repaired anything.
  // The exclusion still stands, but only the CEILING above is measured - the cause and the consequence are, at HEAD.
  // The COST of adding `role` is NOT: it would widen the ancestor walk below to every role change on the page, which is
  // sound by code reading, but F10 measured `style` and `class` churn and never measured `role`, so no measurement puts
  // a number on it. Marked here so this clause is not read as resting on a measurement it does not have.
  // Upgrade path: add `role` behind a per-container link index, so an ancestor's links are walked once per batch
  // instead of once per record - and measure the volume first, since that is the part nobody has measured.
  observer = new MutationObserver((records) => {
    for (const record of records) pending.push(record);
    schedule();
  });
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'style', 'class'] });

  // A pushState changes relative hrefs with no DOM mutation (measured), so the navigation entry is watched too.
  if (typeof navigation !== 'undefined') {
    navigation.addEventListener('currententrychange', onNavigate);
  }

  // document_start means readyState is 'loading', but a frame restored from the bfcache is not, and a missed
  // initial scan would leave the page with no plus signs at all.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fullScan, { once: true });
  else fullScan();
  if (document.readyState === 'complete') fullScan();
  // `load` is the one point after which the page's layout can have changed with no mutation the observer sees - a
  // late stylesheet hiding a title line, measured. Re-place every plus there, once (finding 2).
  else window.addEventListener('load', onLoad, { once: true });
}

function onLoad(): void {
  fullScan();
  rePlaceAll();
}

function schedule(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    runBatch();
  });
}

function runBatch(): void {
  const records = pending;
  pending = [];
  let rescan = rescanAll;
  rescanAll = false;
  // The links a childList record touched: the node whose children changed, or its nearest anchor. A link that gains
  // or loses a block child is mutated ON the anchor itself, so its addedNodes carry no anchor and `scanNode` never
  // sees it - only a re-place can move its plus (finding 2). Attribute records need no re-place: an href moving
  // does not change where the plus belongs.
  const touched = new Set<HTMLAnchorElement>();
  for (const record of records) {
    if (record.type === 'attributes') {
      // A <base> repoint changes every relative resolution, so it re-checks all links, not just this element.
      if (record.target instanceof HTMLBaseElement) {
        rescan = true;
        continue;
      }
      if (!(record.target instanceof Element)) continue;
      // The link this change is about: the element itself when it is a link, otherwise the link it sits inside. An
      // href move re-resolves the link, which `consider` handles; a style or class move changes where its plus
      // belongs, which only a re-place can act on (N3).
      const inside = record.target.closest('a');
      // F8: `isJobLink` reads the href ATTRIBUTE, so it is FALSE on the one record that removes it - and that record
      // is the one that matters, because `link.href` then reads as the empty string and `refresh` drops the plus.
      // Round 1 handled an href removal; the gate added in round 2 lost it (measured: the card anchor kept its plus
      // for the life of the page, and no shipped test removed an href attribute, which is why it survived). A link
      // that ALREADY carries a plus is the only one that can lose one, so the gate widens to that; a link with no
      // plus has nothing to drop and falls through to the walk below exactly as before.
      if (inside instanceof HTMLAnchorElement && (isJobLink(inside) || pluses.has(inside))) {
        if (record.attributeName === 'href') consider(inside);
        touched.add(inside);
        continue;
      }
      // A style or class change on an ANCESTOR changes the rendering of every link under it, and no record above
      // reaches them. Those links are the only ones whose placement can have moved, so they are the only ones
      // walked. Measured against the feed arm's bound in the report.
      //
      // ponytail: the ceiling is that this walk is O(subtree) per record, so a class flip on a large container while
      // links are still arriving is the shape it costs most. Measured: 1,250 card links with a `<body>` class flip
      // every frame for 2 s at 4x throttle gave a 52 ms max frame gap and ONE 51 ms longtask during the churn,
      // against the 125 ms frame bound and the ~50 ms longtask floor - inside both, but the longtask is new and the
      // margin is thin. Upgrade path: coalesce ancestor records per batch and walk each ancestor's links once, or
      // keep a per-container link index so a flip touches only what it can change.
      for (const a of record.target.querySelectorAll('a')) {
        if (isJobLink(a)) touched.add(a);
      }
      continue;
    }
    const anchor = record.target instanceof Element ? record.target.closest('a') : null;
    if (anchor) touched.add(anchor);
    // A REMOVED <base> changes every relative resolution too, with no added node and no href attribute on any
    // anchor, so nothing above notices it (finding 4).
    for (const node of Array.from(record.removedNodes)) {
      if (node instanceof HTMLBaseElement) {
        rescan = true;
        continue;
      }
      // A re-parent moves an anchor OUT of its old parent, and the record's target is that PARENT, whose
      // `closest('a')` is null - so the anchor never reached `touched`, and on the card shape (host inside the
      // anchor) `checkPosition` passes too, so `moveScope` was never reached at all (N1: measured, one list item
      // ended holding two pluses for one href, permanently, and a rescan did not repair it).
      //
      // `closest` on the removed node names the anchor when the node IS the anchor. It is null for a subtree, and
      // that is NOT the same as "those anchors are detached": a re-parented WRAPPER keeps them connected in a new
      // scope, which is the same defect one level up (F7: measured, the item the wrapper arrived in ended holding
      // two pluses for one href, the item it left kept suppressing a fresh link, a rescan did not repair either, and
      // a <base> repoint re-keyed the STALE scope with the NEW href). The descendant walk below therefore splits on
      // `isConnected`, and a real board's client-side sort or filter moves an item's content, not the anchor.
      const moved = node instanceof Element ? node.closest('a') : null;
      if (moved !== null && isJobLink(moved)) touched.add(moved);
      // A removed subtree takes its links out of the document with it, and `reconcile` only walks `pluses` - so a
      // link that had LOST its plus and was then removed stayed in `matched` until a rescan (N4: measured, 1,000
      // detached anchors retained, and two churn rounds on connected links accumulating to 2,000). `matched` is the
      // only structure that remembers a link without a plus, so the prune has to walk it.
      //
      // Only a DISCONNECTED link leaves the set. A re-parented link is still in the document and must stay, or a
      // later rescan cannot re-make its plus; and re-attachment is covered anyway, because it produces an addedNodes
      // record that `scanNode` re-consider. A CONNECTED one is a move, so it goes to `touched` instead - which is the
      // only channel that re-keys a scope, because `consider` on an already-plused link calls `refresh` and `refresh`
      // never re-keys. Safe in the sense that matters - `moveScope` returns true at once when the scope is unchanged,
      // `rePlace` returns with no DOM write when the mode and the anchor are unchanged, and `reconcile` runs before the
      // `touched` loop so a re-key cannot race a prune - but "safe" must NOT be read as "free". Measured at 4x throttle,
      // 1,000 card links moved as one container in one batch: HEAD reads 147 and 146 ms max frame gap over two
      // alternating rounds, a control build with this clause removed reads 135 and 133, disjoint ranges, so the clause
      // costs ~12 ms. At 250 links it is +5 ms, below the instrument's resolution. At 5,000 links it is not resolvable:
      // HEAD 805 then 889, control 807 then 810, the sign flips between runs.
      //
      // The 125 ms frame bound is breached by BOTH builds at 1,000 links (control 133-135, HEAD 146-147) while the bare
      // page reads 52 ms, so the breach is the extension's and predates round 3; this clause moved it ~12 ms further
      // into the red. No shipped arm measures this shape, so no shipped assertion is violated by it.
      // ponytail: the ceiling is that the clause adds O(moved links) per batch to a shape that already breaches the
      // bound. Upgrade path: the per-container link index F10 names, which makes the walk O(changed), not O(subtree).
      // F9: the prune's gate has to be `instanceof HTMLAnchorElement`, NOT `isJobLink`. `removePlus` deliberately
      // leaves a link in `matched` (so `reMakeLost` can re-make it), and the record that removes an href attribute is
      // the one that makes `isJobLink` false - so with the narrower gate those links are unreachable here for the
      // life of the page (measured: 300 detached anchors with no href attribute stayed in `matched`, `matchedCount`
      // 302 where the answer is 2). `Set.delete` on a non-member is free, and `rePlace` on a link with no plus only
      // reaches `consider`, which refuses at the matcher before any layout read - so widening costs nothing.
      if (node instanceof Element) {
        if (!node.isConnected && node instanceof HTMLAnchorElement) matched.delete(node);
        for (const a of node.querySelectorAll('a')) {
          if (!(a instanceof HTMLAnchorElement)) continue;
          if (a.isConnected) touched.add(a);
          else matched.delete(a);
        }
      }
    }
    for (const node of Array.from(record.addedNodes)) {
      if (node instanceof HTMLBaseElement) {
        rescan = true;
        continue;
      }
      scanNode(node);
    }
  }
  reconcile(rescan);
  // ponytail: the ceiling is WHICH link carries the badge after a re-parent, not how many. A wrapper holding P1 and P2
  // with the SAME href, moved into an empty item in one batch, ends with 4 pluses and the badge on P2 - the SECOND link.
  // Mechanism: `scanNode` on the addedNodes record above considers P2 into the new scope DURING the record loop, so by
  // the time this loop runs, `moveScope(P1)` finds the new scope already covering the href and drops P1's plus.
  // Measured at HEAD and on a control build with round 3's clause removed: the control gives 5 pluses, two for one href
  // in one scope (the F7 defect), and the re-review's arm goes red on the control with `P1 kept its plus: expected 1 to
  // be +0`. So the fix is correct on the duplicate count and relocates the badge. Severity LOW: the dedup invariant
  // still holds, `matched` is consistent, and both links are the same job, so which one carries the badge is arbitrary -
  // user-visible only as the badge changing link on a Lever-shaped card after a sort. The same relocation happens when
  // P1's href is removed instead, so it is not specific to the href-less case.
  // Upgrade path: process the removedNodes `touched` set before the addedNodes `scanNode`, which reorders this batch and
  // would need its own review. Out of scope here and not attempted.
  for (const link of touched) rePlace(link);
  flushReleased();
}

function reconcile(rescan: boolean): void {
  for (const [link, p] of pluses) {
    if (!link.isConnected) {
      matched.delete(link);
      removePlus(link);
      continue;
    }
    // An href that moved is already handled by its attribute record above. Reading `link.href` for every plus
    // every batch is the cost this saves; only a <base> or a history change re-resolves links whose attribute
    // never moved.
    if (rescan) refresh(link, p);
    else checkPosition(link, p);
  }
  // A plus removed when the resolution stopped being a job comes back when it is one again (finding 3). Only a
  // rescan can know that: the anchor's own href attribute never moved.
  if (rescan) reMakeLost();
}

/**
 * Re-makes the plus for a link whose resolution changed back to a job while it had none.
 *
 * ponytail: the ceiling is that this can only re-make a plus for a link that ALREADY had one or was refused as a
 * link to the current page. `matched` is filled only where `consider` created a plus or refused that, so a link that
 * never had one - a card hidden at load, or one whose resolution was never a job - is invisible to a rescan.
 * Measured: a `<base>` repoint back to a job host re-makes 2 of 32 pluses. The design already rejected an
 * O(document) walk per rescan, so this stays out of scope. Upgrade path: a bounded `querySelectorAll('a')` pass on
 * rescan, capped at the number of links already in `matched`.
 */
function reMakeLost(): void {
  for (const link of Array.from(matched)) {
    if (!link.isConnected) {
      matched.delete(link);
      continue;
    }
    if (pluses.has(link)) continue;
    consider(link);
  }
}

function scanNode(node: Node): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  if (isJobLink(el)) consider(el);
  for (const a of el.querySelectorAll('a')) {
    if (isJobLink(a)) consider(a);
  }
}

function fullScan(): void {
  for (const a of document.querySelectorAll('a')) {
    if (isJobLink(a)) consider(a);
  }
}

/** Re-evaluates every existing plus. Once at `load`, and only there: O(pluses), not O(document) per batch. */
function rePlaceAll(): void {
  for (const link of Array.from(pluses.keys())) rePlace(link);
}

/**
 * The dedup scope: the nearest list item (`li, article, [role=listitem]`), which takes precedence over a Lever posting
 * card (`div.posting`, wrapping both the title and the Apply link; measured double pluses without it), else the link's
 * own parent. See `scopes` for the accepted ceiling.
 */
function scopeOf(link: HTMLAnchorElement): Element | null {
  return link.closest('li, article, [role=listitem]') ?? link.closest('div.posting') ?? link.parentElement;
}

/** Only an HTML anchor with a string href: an SVG `<a>` carries an SVGAnimatedString, and a bare `<a>` has none. */
function isJobLink(el: Element): el is HTMLAnchorElement {
  return el instanceof HTMLAnchorElement && typeof el.getAttribute('href') === 'string';
}

/** A link to the page you are already on (a filter chip, a help or feedback link): `#...` ignored on both sides. */
function isSelf(href: string): boolean {
  return href.split('#')[0] === location.href.split('#')[0];
}

function consider(link: HTMLAnchorElement): void {
  const existing = pluses.get(link);
  if (existing) {
    refresh(link, existing);
    return;
  }
  // The resolved href, never getAttribute('href') (design, invariant 2).
  const href = link.href;
  if (!matcher?.(href)) return;
  // Kept in `matched` though refused, so `reMakeLost` looks at it again once the page URL moves on.
  if (isSelf(href)) {
    matched.add(link);
    return;
  }
  const scope = scopeOf(link);
  if (!scope) return;
  let seen = scopes.get(scope);
  if (!seen) {
    seen = new Set();
    scopes.set(scope, seen);
  }
  if (seen.has(href)) return;
  const placement = placePlus(link);
  if (!placement) return;
  seen.add(href);
  const p = build(link, scope, placement, href);
  pluses.set(link, p);
  matched.add(link);
  handles.set(p.host, p);
  place(link, p, placement);
  // A plus built after its href was sent (a re-created link, a second list item on that href) shows that state.
  render(p);
  askKnown(href);
}

/** The href moved: keep the same host, update the record when it still matches, drop it when it does not. */
function refresh(link: HTMLAnchorElement, p: Plus): void {
  // First, before the unchanged-href return: a pushState moves the page, not the href (still in `matched`).
  const href = link.href;
  if (isSelf(href)) {
    removePlus(link);
    return;
  }
  if (href === p.href) {
    checkPosition(link, p);
    return;
  }
  if (!matcher?.(href)) {
    removePlus(link);
    return;
  }
  const seen = scopes.get(p.scope);
  if (seen) {
    release(p.scope, p.href);
    // Another link in the same item may already cover the new href.
    if (seen.has(href)) {
      removePlus(link);
      return;
    }
    seen.add(href);
  }
  p.href = href;
  checkPosition(link, p);
  render(p);
  askKnown(href);
}

/** Is the host still where it was put? That is NOT the question `placePlus` answers: a slot can still hold its host
 *  while a different descendant is now the one `placePlus` would choose (finding 2). `rePlace` asks both. */
function checkPosition(link: HTMLAnchorElement, p: Plus): void {
  if (p.host.isConnected && (p.mode === 'after' ? p.host.previousElementSibling === link : p.spot.lastChild === p.host)) return;
  reposition(link, p);
}

/** The host is no longer where it was put: re-evaluate where it belongs. */
function reposition(link: HTMLAnchorElement, p: Plus): void {
  const placement = placePlus(link);
  if (!placement) {
    removePlus(link);
    return;
  }
  if (!moveScope(link, p)) return;
  applyPlacement(link, p, placement);
}

/**
 * Re-evaluates one link's placement without assuming its slot is still the right one. Called for every link a
 * mutation record touched, and for every plus once at `load`.
 */
function rePlace(link: HTMLAnchorElement): void {
  const p = pluses.get(link);
  // No plus yet: the link may have had none because it was hidden when it was first scanned and revealed since
  // (N3/S6). `consider` is the only path that creates one, so a re-place has to be able to reach it. A detached link
  // is skipped: an inline one has no block descendant for `placePlus` to reject, so it would take a plus and hang a
  // host off a node that is no longer in the document.
  if (!p) {
    if (link.isConnected) consider(link);
    return;
  }
  const placement = placePlus(link);
  if (!placement) {
    removePlus(link);
    return;
  }
  if (!moveScope(link, p)) return;
  // Same mode, same anchor: NO DOM write. `link.after` and `appendChild` both remove and re-insert, which fires
  // childList records, so a re-place that wrote every time would feed the observer its own batch in a loop.
  if (placement.mode === p.mode && placement.anchor === p.spot) return;
  applyPlacement(link, p, placement);
}

/** Puts the plus where `placement` says. A real button and a plain span are not interchangeable: inside a link the
 *  badge must not be focusable and must carry no label (measured: otherwise "Send to Job hunt" joins the link's
 *  accessible name). A mode change therefore rebuilds. */
function applyPlacement(link: HTMLAnchorElement, p: Plus, placement: Placement): void {
  if (placement.mode !== p.mode) {
    // Rebuild for THIS link. The dedup entry is dropped without the `release` that `removePlus` does (so no
    // end-of-batch hand-off), because the link is not leaving the scope - its placement is what changed, and
    // `consider(link)` takes the href back at once.
    scopes.get(p.scope)?.delete(p.href);
    dropPlus(link, p);
    consider(link);
    // The rebuild carries the state the href already earned: `consider` renders the new plus from `sentState` (N2).
    return;
  }
  p.spot = placement.anchor;
  place(link, p, placement);
}

/**
 * The link moved to a different dedup scope, so its entry moves with it (finding 5: a re-parented link kept its old
 * scope, giving one href two pluses in one list item, and `sentState` being keyed by href made the second a dead
 * plus). Returns false when the new scope already covers this href, so this link's plus has to go.
 */
function moveScope(link: HTMLAnchorElement, p: Plus): boolean {
  const scope = scopeOf(link);
  if (!scope || scope === p.scope) return true;
  let seen = scopes.get(scope);
  if (!seen) {
    seen = new Set();
    scopes.set(scope, seen);
  }
  if (seen.has(p.href)) {
    // The new scope already covers this href, so this link's plus goes. `removePlus` releases the OLD scope exactly
    // once, because `p.scope` is still the old one. Nothing sweeps mid-batch: `flushReleased` hands the href to a
    // survivor at the end of the batch.
    removePlus(link);
    return false;
  }
  // The old scope gives the href back; `flushReleased` hands it to any link still in that scope with the same href.
  release(p.scope, p.href);
  seen.add(p.href);
  p.scope = scope;
  return true;
}

function place(link: HTMLAnchorElement, p: Plus, placement: Placement): void {
  if (placement.mode === 'after') link.after(p.host);
  else placement.anchor.appendChild(p.host);
}

function removePlus(link: HTMLAnchorElement): void {
  const p = pluses.get(link);
  if (!p) return;
  dropPlus(link, p);
  release(p.scope, p.href);
}

/** Drops the plus and its DOM, leaving the dedup entry alone. */
function dropPlus(link: HTMLAnchorElement, p: Plus): void {
  pluses.delete(link);
  handles.delete(p.host);
  // The bubble's hide timer belongs to this plus: left armed it would hide a LATER plus's bubble early (finding 11).
  if (p.bubbleTimer !== null) clearTimeout(p.bubbleTimer);
  p.host.remove();
}

/**
 * Gives this href back to its scope; `flushReleased` hands it to a link still in that scope that resolves to the same
 * href. Without the hand-off, removing the link that HOLDS a dedup-suppressed plus leaves the survivor plus-less until
 * its own href changes (finding 6 - the Lever/Greenhouse title+Apply shape). It is deferred because an immediate sweep
 * inside `reconcile`'s live-Map loop handed the href to a DETACHED survivor, whose new plus the loop then visited,
 * removed and handed back, forever (the Dice hang). `schedule` makes a release outside a batch get flushed too.
 */
function release(scope: Element, href: string): void {
  scopes.get(scope)?.delete(href);
  let hrefs = released.get(scope);
  if (!hrefs) released.set(scope, (hrefs = new Set()));
  hrefs.add(href);
  schedule();
}

/** End of a batch: one walk per released scope that is still in the document; `consider` re-checks matcher,
 *  placement and `seen`, so the dedup holds and a link that was just refused stays refused. */
function flushReleased(): void {
  for (const [scope, hrefs] of released) {
    if (!scope.isConnected) continue;
    for (const a of Array.from(scope.querySelectorAll('a'))) {
      if (!pluses.has(a) && isJobLink(a) && hrefs.has(a.href)) consider(a);
    }
  }
  released.clear();
}

function build(link: HTMLAnchorElement, scope: Element, placement: Placement, href: string): Plus {
  const host = document.createElement('span');
  host.setAttribute(MARKER, '');
  const root = host.attachShadow({ mode: 'closed' });
  // One sheet per document, adopted into every root: a <style> element per root would mean one parse per plus.
  root.adoptedStyleSheets = [sheet ?? makeStyleSheet()];

  const badge = document.createElement(placement.mode === 'after' ? 'button' : 'span');
  badge.className = 'badge';
  if (placement.mode === 'after') badge.setAttribute('aria-label', TEXTS.plusLabel);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const glyph = document.createElementNS(SVG_NS, 'path');
  glyph.setAttribute('d', GLYPH.plus);
  svg.appendChild(glyph);
  badge.appendChild(svg);

  const bub = document.createElement('div');
  bub.className = 'bub';
  root.append(badge, bub);
  if (placement.mode === 'inside') {
    host.setAttribute('aria-hidden', 'true');
    // The badge too: its title would still join the link's accessible name (measured).
    badge.setAttribute('aria-hidden', 'true');
  }

  const p: Plus = {
    host,
    badge,
    glyph,
    bub,
    link,
    scope,
    spot: placement.anchor,
    mode: placement.mode,
    href,
    bubbleTimer: null,
    focusable: placement.mode === 'after',
    activate: () => activate(p),
  };
  return p;
}

function render(p: Plus): void {
  const state = sentState.get(p.href);
  p.bub.classList.remove('show');
  const label = state === 'err' ? TEXTS.retry : state === 'ok' ? TEXTS.sent : state === 'known' ? TEXTS.known : TEXTS.plusLabel;
  p.badge.className = state === undefined ? 'badge' : `badge ${state === 'sending' ? 'busy' : state}`;
  p.glyph.setAttribute('d', state === 'ok' || state === 'known' ? GLYPH.check : state === 'err' ? GLYPH.x : GLYPH.plus);
  p.badge.title = label;
  // Only an `after` plus is labelled: inside a link the host is aria-hidden and must stay out of the name.
  if (p.mode === 'after') {
    p.badge.setAttribute('aria-label', label);
    // Still a tab stop: focus that skips a link would tell the page the app has its job.
    p.badge.setAttribute('aria-disabled', String(state === 'known'));
  }
}

function activate(p: Plus): void {
  // Invariant 2: send only the recorded href, and only while the link still has it and it still matches the rules.
  // A click in the same frame as an href change lands here, shows the X, and sends nothing.
  if (p.link.href !== p.href || !matcher?.(p.href)) {
    transientX(p);
    return;
  }
  const state = sentState.get(p.href);
  // A check, green or grey, ignores further clicks. A send already in flight is not posted twice; the app de-duplicates anyway,
  // but two posts for one click is not what the user asked for.
  if (state === 'ok' || state === 'known' || state === 'sending') return;
  setState(p.href, 'sending');
  // The href THIS click is about, captured now. The reconcile batch can move `p.href` while the reply is in flight,
  // and the reply must not mark the href it moved to (finding 1: measured - the moved-to href showed a check it never
  // earned, and a second click on it returned early and could never be sent).
  send(p, p.href);
}

/** The X for a click whose href moved: no send, so no reason from the app - only the retry tooltip. */
function transientX(p: Plus): void {
  p.bub.classList.remove('show');
  p.badge.className = 'badge err';
  p.glyph.setAttribute('d', GLYPH.x);
  if (p.mode === 'after') p.badge.setAttribute('aria-label', TEXTS.retry);
}

/** `href` is the one this click validated and sent; it is never re-read from the link, which may have moved. */
function send(p: Plus, href: string): void {
  // Dispatch resolution 4, checked here rather than in the callback: an orphaned tab - the extension was reloaded
  // under this page - has no `chrome.runtime.id`, and `sendMessage` throws SYNCHRONOUSLY, so the callback below
  // would never run and no X would ever render (measured: probe-orphan.log). Say so before the send, not after.
  if (!chrome.runtime?.id) {
    fail(p, href, TEXTS.updated);
    return;
  }
  chrome.runtime.sendMessage({ type: 'send', url: href, mark: true }, (reply) => {
    const error = chrome.runtime.lastError;
    if (error) {
      // Every channel failure - "message channel closed" included - is a send that cannot be confirmed, and the X
      // the user can retry; only one that nothing received says to reload the extension. There is no orphan branch
      // here: measured, a real reload landing mid-send still arrives with the id present, because once the id is gone
      // there is no callback to arrive in (probe-midsend.log).
      fail(p, href, failText(error));
      return;
    }
    const result = reply as { ok?: boolean; reason?: string } | undefined;
    if (result?.ok) {
      // Rendered on the pluses whose href IS the one sent: a plus that has moved to a href never sent must not show
      // a check it did not earn (finding 1).
      setState(href, 'ok');
      return;
    }
    fail(p, href, result?.reason ?? TEXTS.unreachable);
  });
}

/** Sets `href`'s state and re-renders every plus recorded for it: a sibling on the same href, or one re-created
 *  while the send was in flight, shows the same sending / check / X (design: sent state is keyed by URL). */
export function setState(href: string, state: Sent): void {
  sentState.set(href, state);
  for (const q of pluses.values()) if (q.href === href) render(q);
}

/** The app's answer. What a click did, or is doing, wins over it, whenever it lands. */
function showKnown(asked: string[], known: readonly unknown[]): void {
  const drawn = new Set<string>();
  for (const [i, href] of asked.entries()) {
    const now = sentState.get(href);
    if (now !== undefined && now !== 'known') continue;
    const has = known[i] === true;
    if (has === (now === 'known')) continue;
    if (has) sentState.set(href, 'known');
    else sentState.delete(href);
    drawn.add(href);
  }
  for (const p of pluses.values()) if (drawn.has(p.href)) render(p);
}

function fail(p: Plus, href: string, reason: string): void {
  setState(href, 'err');
  // Only the fixed texts and status codes are ever shown; nothing from a response body reaches the page.
  p.bub.textContent = reason;
  p.bub.classList.add('show');
  // Cancel the previous bubble's timer, or a second failure inside the first's window is hidden early by it
  // (finding 11).
  if (p.bubbleTimer !== null) clearTimeout(p.bubbleTimer);
  p.bubbleTimer = setTimeout(() => {
    p.bubbleTimer = null;
    p.bub.classList.remove('show');
  }, BUBBLE_MS);
}