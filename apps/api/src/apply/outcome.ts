// The outcome check after a release (design §4 runner step 7, I12) and after the user hands back control. Statuses
// come only from the gate's own record of passes, never from Network events (the gate's 204s show there).
import { setTimeout as sleep } from 'node:timers/promises';
import type { ApplyRecord } from '@jh/shared';
import type { Page } from 'playwright';
import { untilAborted } from '../reader/linkedin-browser';
import { within } from '../reader/linkedin-lane';
import { CONFIRMATION, readPage, type PageRead } from '../fill/extract';
import type { Gate, Pass } from './gate';

export type Before = { read: PageRead; formSeen: boolean; at: number /* forward click time */ };
export type Outcome =
  | { kind: 'submitted'; confirmation: string }
  | { kind: 'review-step'; read: PageRead }
  | { kind: 'moved-on'; read: PageRead }
  | { kind: 'no-move' }
  | { kind: 'confirm' }
  | { kind: 'stuck' };
export type Evidence = {
  windowPasses: Pass[] /* non-GET passes at >= before.at */;
  runCarrying: boolean;
  before: Before;
  read: PageRead;
  elapsedMs: number;
  quietMs: number /* since the last non-draft request activity */;
  inFlight: number;
};

/**
 * The final read's own bound. readPage measured 2.6 ms p50, 11 ms max over 187 reads of the outcome fixtures; a page whose
 * main thread is busy never answers, so the final read gets this long and earlier reads only the time left to pollMs.
 */
const FINAL_READ_MS = 2000;

const ok = (p: Pass) => p.status !== null && p.status >= 200 && p.status <= 399;

/** Rule 1 (I12): a 2xx/3xx non-GET, a carrying send, the form seen before and gone now, and the phrase count grown. */
function submitted(passes: Pass[], carrying: boolean, formSeen: boolean, before: PageRead, read: PageRead): Outcome | null {
  if (!(passes.some(ok) && carrying && formSeen && read.fields.length === 0 && read.phrases > before.phrases)) return null;
  return { kind: 'submitted', confirmation: confirmationOf(read) };
}

/** The read's first line with a confirmation phrase, capped at 500 chars. `search` ignores the g flag's lastIndex; the text is the first 4000 chars, so a phrase past it gives ''. */
export const confirmationOf = (read: PageRead): string => read.text.split('\n').find((l) => l.search(CONFIRMATION) >= 0)?.trim().slice(0, 500) ?? '';

/** null = not settled yet. In order: submitted, review step, fieldless after a send, moved on, then (final) the rest. */
export function decideOutcome(e: Evidence, final: boolean, quietSettleMs = 5000): Outcome | null {
  const { read, before } = e;
  const s = submitted(e.windowPasses, e.runCarrying, before.formSeen, before.read, read);
  if (s) return s;
  const gone = read.fields.length === 0;
  if (gone && read.forward && (read.doc !== before.read.doc || before.read.fields.length > 0)) return { kind: 'review-step', read };
  if (gone && !read.forward && e.windowPasses.length > 0 && (final || (e.quietMs >= quietSettleMs && e.inFlight === 0))) return { kind: 'confirm' };
  if (read.fields.some((f) => !f.stamped)) return { kind: 'moved-on', read };
  if (!final) return null;
  const ids = (r: PageRead) => r.fields.map((f) => f.id).sort().join('\n');
  if (ids(read) === ids(before.read) && !e.windowPasses.some(ok)) return { kind: 'no-move' };
  return e.windowPasses.length > 0 ? { kind: 'confirm' } : { kind: 'stuck' };
}

/**
 * Reads the page every tickMs until decideOutcome settles, or until pollMs after the forward click, where the last read
 * is final. A read that throws (mid-navigation) is not settled; a final read that throws settles on the safe side.
 */
export async function awaitOutcome(
  page: Page,
  gate: Pick<Gate, 'passes' | 'inFlight' | 'hasCarryingPass'>,
  before: Before,
  o: {
    signal: AbortSignal;
    formKnown: true;
    written: Record<string, string>;
    nextId: number;
    pollMs?: number;
    tickMs?: number;
    quietSettleMs?: number;
    now?: () => number;
  },
): Promise<Outcome & { nextId: number }> {
  const now = o.now ?? Date.now;
  const deadline = before.at + (o.pollMs ?? 15000);
  let nextId = o.nextId;
  for (;;) {
    o.signal.throwIfAborted();
    const final = now() >= deadline;
    // A read that throws (mid-navigation) or does not answer in time (busy page) is a failed read; Stop ends the wait.
    const read = readPage(page, { formKnown: o.formKnown, written: o.written, nextId }).catch(() => null);
    const r = (await untilAborted(within(read, final ? FINAL_READ_MS : deadline - now()), o.signal)) ? await read : null;
    const passes = gate.passes().filter((p) => p.at >= before.at);
    const windowPasses = sendsOf(passes);
    if (r) {
      nextId = r.nextId;
      const t = now();
      // A draft (autosave, upload or lookup) is not request activity of the send: it never holds the settle.
      const last = Math.max(before.at, ...passes.filter((p) => !p.draft).map((p) => Math.max(p.at, p.respondedAt ?? 0)));
      const e = { windowPasses, runCarrying: gate.hasCarryingPass(), before, read: r, elapsedMs: t - before.at, quietMs: t - last, inFlight: gate.inFlight() };
      const out = decideOutcome(e, final, o.quietSettleMs);
      if (out) return { ...out, nextId };
    } else if (final) {
      // No page to read at the end: anything passed may have been a send, so ask; with nothing passed, nothing was sent.
      return { kind: windowPasses.length > 0 ? 'confirm' : 'stuck', nextId };
    }
    await sleep(o.tickMs ?? 250, undefined, { signal: o.signal });
  }
}

/**
 * After hand-back (Control). Submitted per rule 1 on the user's non-GET passes, with a carrying send anywhere in the run
 * (`runCarrying`, as ms-session); confirm when the form was seen and a carrying non-GET passed during the control.
 */
export function decideHandBack(e: { userPasses: Pass[]; runCarrying: boolean; formSeenBefore: boolean; before: PageRead; read: PageRead }): 'submitted' | 'confirm' | 'continue' {
  const sends = sendsOf(e.userPasses);
  const carrying = sends.some((p) => p.carries);
  if (submitted(sends, e.runCarrying || carrying, e.formSeenBefore, e.before, e.read)) return 'submitted';
  return e.formSeenBefore && carrying ? 'confirm' : 'continue';
}

/** The passes that may have sent the application: non-GET and not an Ashby draft (a draft is autosave, upload or location lookup, never a send). */
export function sendsOf(passes: Pass[]): Pass[] {
  return passes.filter((p) => p.method !== 'GET' && !p.draft);
}

/** The record's `sent` list: every release or user pass, plus every draft in any window, drafts marked; a location lookup is a read and is left out. */
export function sentRecord(passes: Pass[]): ApplyRecord['sent'] {
  return passes
    .filter((p) => !p.lookup && (p.draft || p.window === 'release' || p.window === 'user'))
    .map((p) => ({ method: p.method, path: `${p.host}${p.path}`, status: p.status, ...(p.draft && { draft: true as const }) }));
}
