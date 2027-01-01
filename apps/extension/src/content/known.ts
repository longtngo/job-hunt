// Asks the app which of the page's job links it already has, so their pluses can say so before a click.
//
// The page decides which links are asked about, and it can time how long a mark takes to draw: measured, a page that
// swaps 50 links between a job and a made-up one knows in a second whether Job hunt has the job. So only job sites ask.
import type { CompiledRule } from '@jh/shared';
import { KNOWN_MAX } from '../messages';

/**
 * Whether a document may ask, by its own origin: "null" for an about:blank or srcdoc frame, whoever made it. The hosts are
 * those of the job-link rules. A `*.` one is no origin's host: there each company has a subdomain, and may run its own scripts.
 */
export function onJobSite(rules: CompiledRule[], origin: string): boolean {
  return rules.some(({ host }) => origin === `https://${host.hostname}`);
}

/**
 * A question goes out once no link has come for QUIET_MS, or MAX_WAIT_MS after the first one waiting. Each answer costs
 * the page a screen update: measured, asking every 200 ms took a page that never stops adding links over its CPU bound
 * (plus-perf, the feed).
 */
export const QUIET_MS = 200;
export const MAX_WAIT_MS = 2_000;
/**
 * A page that never stops adding links: after this many, one question per SLOW_WAIT_MS. Measured on the live data: 50
 * links take the app 8 ms (p99 13), and 300 links, more than most boards show, 45 ms.
 */
export const FAST_LINKS = 1_000;
export const SLOW_WAIT_MS = 10_000;

type Answer = (asked: string[], known: readonly unknown[]) => void;

const waiting = new Set<string>();
/** Every link asked about, or waiting to be: a re-rendered link does not ask again. */
const seen = new Set<string>();
let answer: Answer | null = null;
/** Links sent since the page opened or its tab was last shown; stopping does not reset it. */
let sent = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let out = false;
/** When the oldest link now waiting began to wait. */
let since = 0;
/** A stop, or the tab shown again, begins a new round: a reply to a question from an older one is dropped. */
let round = 0;

export function startKnown(onAnswer: Answer): void {
  answer = onAnswer;
}

function drop(): void {
  round += 1;
  out = false;
  seen.clear();
}

export function stopKnown(): void {
  answer = null;
  drop();
  if (timer !== null) clearTimeout(timer);
  timer = null;
  since = 0;
  waiting.clear();
}

export function askKnown(href: string): void {
  if (seen.has(href)) return;
  seen.add(href);
  waiting.add(href);
  plan();
}

/**
 * The tab is shown again: the app may have got or lost some of these since, and links that are off the page now, which
 * ask when they come back. A question still out is given up: after the browser's page cache its reply never comes (measured).
 * The person did this, not the page, so the count starts over: a board of 315 jobs was slowed from the third return on.
 */
export function askAgain(hrefs: Iterable<string>): void {
  drop();
  sent = 0;
  for (const href of hrefs) {
    seen.add(href);
    waiting.add(href);
  }
  plan();
}

function plan(): void {
  if (answer === null || out || waiting.size === 0 || document.visibilityState !== 'visible') return;
  if (since === 0) since = Date.now();
  const left = (sent < FAST_LINKS ? MAX_WAIT_MS : SLOW_WAIT_MS) - (Date.now() - since);
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(ask, sent < FAST_LINKS ? Math.min(QUIET_MS, left) : left);
}

function ask(): void {
  timer = null;
  since = 0;
  // A hidden tab asks when it is shown (plus.ts). An orphaned one has no worker, and sendMessage would throw.
  if (document.visibilityState !== 'visible' || !chrome.runtime?.id) return;
  const urls: string[] = [];
  for (const href of waiting) {
    if (urls.length === KNOWN_MAX) break;
    urls.push(href);
    waiting.delete(href);
  }
  sent += urls.length;
  out = true;
  const asked = round;
  chrome.runtime.sendMessage({ type: 'known', urls }, (reply) => {
    // Read, or Chrome logs it. No answer is not an error here: the pluses stay as they are.
    void chrome.runtime.lastError;
    if (asked !== round) return;
    out = false;
    const known = (reply as { known?: unknown } | undefined)?.known;
    if (Array.isArray(known)) answer?.(urls, known);
    plan();
  });
}
