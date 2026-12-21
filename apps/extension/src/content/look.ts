// The plus badge's and the corner's light or dark look. `page` (the default) follows the page's own background, not
// the OS: each registered sheet carries ONE `@media (prefers-color-scheme:dark)` rule (styles.ts, corner.ts), and its
// `media.mediaText` is flipped to `all` (dark) or `not all` (light) rather than the colours being duplicated.
// The page's stylesheets are page-controlled, so this only reads computed styles and never runs anything the page gave.
export type Look = 'page' | 'light' | 'dark';

/** Storage is untrusted at this boundary: anything that is not exactly a look reads as the default. */
export function parseLook(v: unknown): Look {
  return v === 'light' || v === 'dark' ? v : 'page';
}

/** WCAG relative luminance of an sRGB colour, channels 0-255. */
export function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const DARK_BELOW = 0.179;

// Each sheet's scheme rules, found once at registration: flipping mediaText rewrites conditionText, so it cannot find them again.
const sheets = new Map<CSSStyleSheet, CSSMediaRule[]>();
let current: Look = 'page';
let applied: 'light' | 'dark' | null = null;
let stopped = false;
let watching = false;
let observer: MutationObserver | null = null;
let scheme: MediaQueryList | null = null;

function applyTo(rules: CSSMediaRule[], resolved: 'light' | 'dark'): void {
  for (const rule of rules) rule.media.mediaText = resolved === 'dark' ? 'all' : 'not all';
}

function apply(resolved: 'light' | 'dark'): void {
  // Unchanged: no write, so a page that toggles attributes often does not restyle every plus root each time.
  if (resolved === applied) return;
  applied = resolved;
  for (const rules of sheets.values()) applyTo(rules, resolved);
}

/** A sheet made after the look is known (the corner is built on a state reply) gets it at once. */
export function registerSheet(sheet: CSSStyleSheet): void {
  const rules = Array.from(sheet.cssRules).filter(
    (r): r is CSSMediaRule => r instanceof CSSMediaRule && r.conditionText.includes('prefers-color-scheme'),
  );
  sheets.set(sheet, rules);
  if (applied !== null) applyTo(rules, applied);
}

// ponytail: one 1x1 canvas, painted per read. The ceiling is a read per html/body attribute mutation, each forcing a
// style recalc (class/style flips on a busy page). Upgrade path: coalesce reads to one per frame.
let canvas: OffscreenCanvasRenderingContext2D | null = null;

/** The computed background as RGBA, via canvas so oklch(), color() and alpha all arrive as sRGB. */
function paint(el: Element): [number, number, number, number] {
  canvas ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (canvas === null) return [0, 0, 0, 0];
  canvas.clearRect(0, 0, 1, 1);
  // An unparseable colour is ignored by fillStyle and would leave the previous one; transparent makes it read as unpainted.
  canvas.fillStyle = 'transparent';
  canvas.fillStyle = getComputedStyle(el).backgroundColor;
  canvas.fillRect(0, 0, 1, 1);
  const d = canvas.getImageData(0, 0, 1, 1).data;
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, d[3] ?? 0];
}

/** html then body composited over white; with no painted layer, the page's own declared scheme under a dark OS. */
function resolve(): 'light' | 'dark' {
  let rgb = [255, 255, 255];
  let painted = false;
  for (const el of [document.documentElement, document.body]) {
    if (!el) continue;
    const [r, g, b, a] = paint(el);
    if (a === 0) continue;
    painted = true;
    rgb = [r, g, b].map((c, i) => c * (a / 255) + (rgb[i] ?? 255) * (1 - a / 255));
  }
  if (painted) return relativeLuminance(rgb[0] ?? 255, rgb[1] ?? 255, rgb[2] ?? 255) < DARK_BELOW ? 'dark' : 'light';
  const declared = getComputedStyle(document.documentElement).colorScheme.split(/\s+/).includes('dark');
  return declared && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function refresh(): void {
  if (stopped || current !== 'page') return;
  watchBody();
  apply(resolve());
}

// The body appears after document_start; its attributes are watched from the first refresh that finds it.
function watchBody(): void {
  if (document.body) observer?.observe(document.body, { attributes: true });
}

// A transition on the html/body background reads its START colour at the mutation, so its end re-resolves.
function onTransition(e: Event): void {
  if (e.target === document.documentElement || e.target === document.body) refresh();
}

function watch(): void {
  if (watching) return;
  watching = true;
  observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributes: true });
  document.addEventListener('DOMContentLoaded', refresh);
  window.addEventListener('load', refresh);
  document.addEventListener('transitionend', onTransition, true);
  document.addEventListener('transitioncancel', onTransition, true);
  scheme = matchMedia('(prefers-color-scheme: dark)');
  scheme.addEventListener('change', refresh);
}

function unwatch(): void {
  if (!watching) return;
  watching = false;
  observer?.disconnect();
  observer = null;
  document.removeEventListener('DOMContentLoaded', refresh);
  window.removeEventListener('load', refresh);
  document.removeEventListener('transitionend', onTransition, true);
  document.removeEventListener('transitioncancel', onTransition, true);
  scheme?.removeEventListener('change', refresh);
  scheme = null;
}

/** TEST-ONLY (exposed by content.ts like jhMatchedCount): whether any look observer is running. */
/** How many sheets are registered. TEST-ONLY, like `isWatching`: a restart that made a sheet each time grows it. */
export function sheetCount(): number {
  return sheets.size;
}

export function isWatching(): boolean {
  return watching;
}

/** Resolves the look and applies it to every registered sheet; observers run only while the look is `page`. */
export function setLook(look: Look): void {
  if (stopped) return;
  current = look;
  if (look === 'page') {
    watch();
    refresh();
    return;
  }
  unwatch();
  apply(look);
}

/** Hide on this site: nothing watches the page any more. A reload is the only way back, as for stopPlus. */
export function stopLook(): void {
  stopped = true;
  unwatch();
  sheets.clear();
}
