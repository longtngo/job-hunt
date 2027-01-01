// The runner's agent path (design §4 The runner): open the post, find the application form (clicking Apply), resolve
// and fill it, ask what it cannot answer, stop for review per the policy, release (click forward) and check the outcome.
import { setTimeout as sleep } from 'node:timers/promises';
import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import {
  type AnswerInput,
  ApplyEssayOutput,
  applyCopy,
  type ApplyDetails,
  type ApplyReason,
  type ApplyReviewAt,
  type ApplyStop,
  type ApplyTurn,
  type FieldSource,
  type FileAsk,
  localDay,
  MARKED,
  placeOption,
  prompts,
  type Question,
  type ReviewInfo,
  type RunState,
  type RunStep,
  type SavedAnswer,
  type SentField,
  type ViewInput,
} from '@jh/shared';
import type { BrowserContext, CDPSession, Cookie, FileChooser, Frame, Locator, Page } from 'playwright';
import type { z } from 'zod';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import { foldersOf } from '../ai/tool-calls';
import type { RunJson } from '../db/schema';
import { untilAborted } from '../reader/linkedin-browser';
import { within } from '../reader/linkedin-lane';
import { dispatchInput } from '../reader/live-view';
import { clearUnsent } from './cleanup';
import { atSignInWall, pressesSend, CONFIRMATION, control, field, GREENHOUSE_HOSTS, type Control, type Field, isSecret, type PageRead, pairPressed, readPage, rsShows } from '../fill/extract';
import type { Gate, UserRequest } from './gate';
import { awaitOutcome, confirmationOf, decideHandBack, sendsOf, sentRecord } from './outcome';
import { UPLOAD_MS, UploadTracker, type UploadMs } from './uploads';
import type { ResumeFile, Source } from '../resumes/current';
import { mapLeftover } from '../fill/ai-map';
import { heldCount } from '../fill/held';
import { type Aim, aimOf, aimText, ask, type FillPlan, matchOption, resolveRules, resumeSlot, type ResolveCtx, sends, theirs, unmarked } from '../fill/resolve';

export interface RunHost {
  job(): { company: string; title: string; url: string; description: string; ingested: boolean }; // re-read from the DB on every call (I18)
  profile(): { details: ApplyDetails; resume: ResumeFile | null; resumeName: string | null; resumeSource: Source; resumeText: string | null; stop: ApplyStop; reviewAt: ApplyReviewAt; toolCalls: number };
  resumeName(): string | null; // `profile().resumeName` alone, without loading the file
  saved(): SavedAnswer[];
  include(): string[]; // the Reports row's include list; a draft's folders are filtered to it
  firstForEmployer(host: string): boolean; // no submitted run to this job's company on this host (Q-C)
  setState(s: RunState, o?: { reason?: ApplyReason; turn?: ApplyTurn }): void;
  commitSubmitting(): void; // synchronous, committed write of 'submitting' (I16)
  step(s: Omit<RunStep, 'at'>): void;
  record(patch: Partial<RunJson>): void;
  /** The job already applied to whose posting `url` is (its link, or a submitted run's landed page), unless this job
   * is overridden; with `full`, also the copy block (release). A definite one first; `pending` when that job's only signal is a
   * "Did it go through?". Null when nothing blocks. A read: never guarded by generation. */
  blocked(url: string, full?: boolean): { other: number; pending: boolean } | null;
  submitted(screenshotJpeg: Buffer | null, confirmation: string): void; // null: no screenshot (a page too busy to take one)
  closed(reason: ApplyReason): void;
  changed(): void; // bump for pollers (frames, cards)
}
type Timing = { settleMs: number; pollMs: number; actionMs: number; quietSettleMs: number; pendingCapMs: number; gotoMs: number; settleCapMs: number; upload: UploadMs };
export type RunnerOpts = {
  context: (stale?: () => boolean) => Promise<BrowserContext>;
  gate: Gate;
  models: Models;
  host: RunHost;
  now?: () => number;
  beforeRelease?: () => void | Promise<void>;
  timing?: Partial<Timing>;
  /** The signed-in check Greenhouse's form makes on load (default MyGreenhouse's /users/self); a spec points it at its fixture. */
  selfUrl?: RegExp;
  /** Pages that are always a sign-in (default the big identity providers); a spec points it at its fixture. */
  signInUrl?: RegExp;
  /** Hosts whose upload chip is a file's value (default Greenhouse's two); a spec points it at its fixture. */
  chipHosts?: string[];
};

/** Design §9 timers: settle 2 s of no main-frame navigation, release poll 15 s, field action 1 s, fieldless settle 5 s.
 * A navigation or reload is bounded by Playwright's own default, made explicit (Stop aborts it sooner); a settle by 15 s. */
const TIMING: Timing = { settleMs: 2000, pollMs: 15_000, actionMs: 1000, quietSettleMs: 5000, pendingCapMs: 15_000, gotoMs: 30_000, settleCapMs: 15_000, upload: UPLOAD_MS };
/** MyGreenhouse's signed-in check: a 200 means the form fills itself from the account (on the first focus of a profile field). */
const SELF_URL = /^https:\/\/my\.greenhouse\.io\/users\/self/;
/** Single sign-on pages: nothing sent there can be an application, with or without a password field. */
export const SIGN_IN_URL = /^https:\/\/(?:(?:accounts\.google|appleid\.apple|login\.microsoftonline|login\.live)\.com\/|www\.linkedin\.com\/(?:oauth\/|uas\/|login|checkpoint\/))/;
/** E0: the form is stable once two reads this far apart are equal, within the cap. */
const SELF_STABLE_MS = 300;
const SELF_CAP_MS = 5000;
/** After a fill that picked or selected an option: the page must be unchanged for this many reads (QUIET_READS x SELF_STABLE_MS), within QUIET_CAP_MS, before the read that finds what the fill revealed. */
const QUIET_READS = 3;
/** The cap, for a page that never goes quiet (a ticker, a poll): it is read as it stands after this long. A quiet page costs only QUIET_READS x SELF_STABLE_MS (0.9 s), and a reveal later than that is not waited for. */
const QUIET_CAP_MS = 4000;
/** The page's fields as the runner reads them, to tell whether two reads match. */
const look = (x: PageRead) => JSON.stringify(x.fields.map((f) => [f.id, f.value]));
/** How long the signed-in check may take to answer after the focus that triggers it. */
const SELF_WAIT_MS = 5000;
/** How long the form may take to fill itself after a 200 and the focus (the site fills from its cached profile, with no new request). */
const SELF_FILL_MS = 3000;
/** A page read that has not answered by now is a failed read (a busy page); Stop ends it sooner. */
const READ_MS = 10_000;
/** A screenshot that has not come by now is none (a busy page). */
const SHOT_MS = 10_000;
/** The page as a jpeg, or null when it does not come within `ms`. */
export const shoot = (page: Page, ms = SHOT_MS): Promise<Buffer | null> => page.screenshot({ type: 'jpeg', timeout: ms }).catch(() => null);
/**
 * Once the document is parsed, by `deadline`. Asked of the page, not Playwright's 'domcontentloaded': that event never
 * comes when the page's own script starts a navigation that is answered 204 (the gate, a form sent to itself) as it parses.
 */
const parsed = (page: Page, deadline: number) =>
  page.waitForFunction(() => document.readyState !== 'loading', null, { timeout: Math.max(1, deadline - Date.now()), polling: 100 });
const RELOADING = 'Reloading…';
const NOT_RELOADED = 'The page did not reload.';
const OPENING = 'Opening the page…';
/** Apply clicks per run: an Apply that only reloads its own post must not loop (each click loads a new document). */
const APPLY_CAP = 3;
/** Rounds on one page before it releases: a fill revealing fields, the page changing while asked, or after an OK. */
const ROUND_CAP = 5;
/** A field's options as the AI cache compares them. */
const optsOf = (f: Field) => JSON.stringify(f.options);
/** After an Apply click: how long a new document, URL, popup or form has to appear. */
const APPLY_WAIT_MS = 5000;
/** A page close that has not settled by now is stuck (final review R4). */
const PAGE_CLOSE_MS = 2000;
/** Releases of one (URL path, form labels) without the user before "The form didn't move on" (design §4.7). */
const RELEASE_CAP = 2;
const WALL_TURN: Record<NonNullable<PageRead['wall']>, { turn: ApplyTurn; text: string }> = {
  password: { turn: 'sign-in', text: 'Sign-in page' },
  captcha: { turn: 'captcha', text: 'CAPTCHA' },
  code: { turn: 'code', text: 'The site asked for a code' },
};

/** The job as the host reads it. */
type RunJob = ReturnType<RunHost['job']>;
/** The job as an AI prompt names it: company and title only. */
const jobRef = (j: Pick<RunJob, 'company' | 'title'>) => ({ company: j.company, title: j.title });

/** The post did not load: Chrome's error page, or the new tab's blank page. */
const unloaded = (page: Page): boolean => page.url().startsWith('chrome-error://') || page.url() === 'about:blank';

export const looksFinal = (text: string): boolean => /submit|send|apply|finish|complete/i.test(text);
/**
 * `end` scope, positively: a control that only moves on (a next word and no final word). Anything else, blank or
 * in any other language included, is final (the safe side: reviewed when a reason holds).
 */
const notFinal = (text: string): boolean =>
  /\b(next|continue|proceed)\b/i.test(text) && !/\b(submit|send|apply|finish|complete|review|done|confirm)\b/i.test(text);
/** A control just moves on only when every name it has does (an input "Submit application" labelled "Continue" is final). */
const movesOn = (names: string[]): boolean => names.length > 0 && names.every(notFinal);
/** A job board's search page: its way forward says search or find, or every field of it is a search box. */
const isSearchPage = (forward: Control, fields: Field[]): boolean =>
  /\b(search|find)\b/i.test(`${forward.text} ${forward.names.join(' ')}`) || fields.every((f) => /\bsearch\b/i.test(f.label));

/**
 * Whether this release stops for the user's OK, and the reason `end` carries to the page that looks final.
 * Per page: `always` (and any value it does not know, the safe side) always does; a blank question, the first
 * application to an employer and a field left for its AI text (`aimed`) stop under `unsure` and `never`; under `unsure`, a value the user answered or typed, or
 * the agent guessed (MARKED), stops too. Under `end` (any other scope is `page`), a release whose control is notFinal
 * (every name of it) goes without review and carries the first such reason; any other is reviewed for its own reason, else the carried one.
 * The first application to an employer is reviewed on every page under any scope. A page with a required control the
 * agent could not read (`unread`) is reviewed whatever the policy and scope. `forced` is a review's reason before all of
 * these: every release stops with it.
 */
export function needsReview(p: { stop: ApplyStop; reviewAt: ApplyReviewAt; forward: string[]; carried: ReviewInfo['reason'] | null; sources: FieldSource[]; skipped: boolean; firstForEmployer: boolean; aimed: boolean; unread: string[]; forced?: ReviewInfo['reason'] | null }): { review: ReviewInfo['reason'] | null; carried: ReviewInfo['reason'] | null } {
  if (p.forced) return { review: p.forced, carried: null };
  if (p.unread.length) return { review: p.stop !== 'unsure' && p.stop !== 'never' ? 'always' : 'unread', carried: null };
  const own = ((): ReviewInfo['reason'] | null => {
    if (p.stop !== 'unsure' && p.stop !== 'never') return 'always';
    if (p.skipped) return 'skipped';
    if (p.firstForEmployer) return 'first';
    if (p.aimed) return 'aimed';
    // A value picked by overlap (a typed react-select lookup) is the agent's guess at your answer: stopped for under any policy.
    if (p.sources.includes('loose')) return 'answered';
    return p.stop === 'unsure' && p.sources.some((s) => MARKED[s] === 'you answered' || MARKED[s] === 'check') ? 'answered' : null;
  })();
  if (p.reviewAt !== 'end') return { review: own, carried: null };
  if (!movesOn(p.forward)) return { review: own ?? p.carried, carried: null };
  // The first application to an employer stops on every page, whatever the scope: a "Next" may be the submit (p14).
  if (p.firstForEmployer) return { review: own === 'always' ? 'first' : own, carried: null };
  return { review: null, carried: p.carried ?? (own === 'always' ? null : own) };
}

type Answers = ResolveCtx['answers'];
/** Field kinds a user-submitted record may add (never file). */
/** One input of a fieldset checkbox group: its form name, option text, value attribute, and whether the page showed it ticked. */
type Choice = { name: string; text: string; value: string; was: boolean };
const choicesOf = (f: Field): Choice[] => (f.optionNames ?? []).map((name, i) => ({ name, text: f.options[i], value: f.optionValues?.[i] ?? 'on', was: f.optionTicked?.[i] ?? false }));
/** What the page shows a field holds: an option field's text, defaults included. */
const shows = (f: Field): string => f.chosen?.join(', ') ?? f.value;
/** The sources of a field left for its AI text. */
const isLeftAimed = (s: FieldSource): boolean => s === 'aimed' || s === 'left-blank';
/** Kinds whose named field a form always sends, empty or not. */
const TEXT_KINDS = new Set<Field['kind']>(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea']);
const PLAIN = new Set<Field['kind']>(['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'radio', 'checkbox']);
/** A plan that puts a value into the page (the rest keep, skip or ask). */
const ACTS = new Set<FillPlan['action']>(['fill', 'select', 'check', 'upload']);
/** A Yes/No pair with its planned value and its key. */
type Pair = { f: Field; value: string; key: string };
/**
 * The one key of a field's own records (what the agent wrote, its not-ready count, a Yes/No click sent): its stamp, except
 * a Yes/No pair's, which is its hidden input's name, since a page that re-renders the pair stamps it anew but keeps the name.
 * ponytail: a name two pairs share is treated as no name (the stamp), so such pairs lose re-render tolerance.
 * Upgrade path: name plus the pair's position among same-named pairs, if a live form ever shares one.
 */
const keyOf = (f: Field, fields: Field[]): string =>
  f.kind === 'buttons' && f.name && fields.filter((x) => x.kind === 'buttons' && x.name === f.name).length === 1 ? `name:${f.name}` : f.id;
/**
 * A file field's identity across a remount of its input (a page that re-renders it stamps it anew): its name and label, when no
 * other file field has both. '' when it has none to go by (its stamp is all it has, so a remount of it reads as another field).
 */
const fileIdent = (f: Field, fields: Field[]): string => {
  const ident = (x: Field) => `${x.name ?? ''}|${unmarked(x.label)}`;
  return f.kind === 'file' && ident(f) !== '|' && fields.filter((x) => x.kind === 'file' && ident(x) === ident(f)).length === 1 ? ident(f) : '';
};
/** What a record or review shows for a secret field's value. */
const HIDDEN = '(hidden)';
/** A held question's context: the page's value follows. */
const HELD_TEXT = 'The page shows: ';
/** The start of the note on a draft over its field's maxlength. */
const OVER_MAX = 'The form takes at most';
/** Close reasons that end a run unsent (design "Run ends without a send"). */
const UNSENT = new Set<ApplyReason>(['closed-by-you', 'timed-out', 'job-moved', 'removed', 'not-sent', 'copy-applied', 'copy-pending']);

/** Why a pick did not set the box: no list, no matching option, a list that never settled, or a click the page did not take. */
export type PickMiss = 'no-list' | 'no-match' | 'unsettled' | 'not-taken';

const clean = (s: string) => s.trim().replace(/\s+/g, ' ');
type Opts = { timeout: number; signal: AbortSignal };

/** The option pick() clicks for `value`: a matching one, else the one naming that place. */
const optionFor = (seen: string[], value: string) => matchOption(seen, value)?.option ?? placeOption(seen, value);

/**
 * The box's option list once it settled: aria-controls names a listbox (portalled anywhere on the page). The first list
 * gets its own timeout; it then counts as shown once its visible texts are the same on `reads` reads in a row, `gap` ms
 * apart (by default 3 and 200: a typed lookup's list may be replaced), within a second timeout. `settled` false: no
 * list, or one that kept changing.
 */
async function listOf(input: Locator, o: Opts, { reads, gap } = { reads: 3, gap: 200 }): Promise<{ list: Locator | null; seen: string[]; settled: boolean }> {
  let list: Locator | null = null;
  let seen: string[] = [];
  let same = 0;
  let prev = '';
  let until = Date.now() + o.timeout;
  let appeared = false;
  while (same < reads - 1 && Date.now() < until) {
    const id = await input.getAttribute('aria-controls', o);
    list = id ? input.page().locator(`[id=${JSON.stringify(id)}]`) : null;
    seen = list ? (await list.locator('[role=option]').filter({ visible: true }).allInnerTexts()).map(clean) : [];
    if (seen.length && !appeared) {
      appeared = true;
      until = Date.now() + o.timeout;
    }
    const key = JSON.stringify(seen);
    same = seen.length && key === prev ? same + 1 : 0;
    prev = key;
    if (same < reads - 1) await sleep(appeared ? gap : 50, undefined, { signal: o.signal });
  }
  return { list, seen, settled: same >= reads - 1 };
}

/**
 * Sets an Ashby typeahead only by clicking one of its listed options, and counts it set only when the box reads that
 * option back AND the page acted on the click (the box collapsed or its list went). Anything else (no list, an
 * unsettled list, no winner, a click that did nothing, a different read-back, a timeout) leaves the box empty and
 * returns `got: null`; `seen` is the options it listed. An abort clears the box, then rejects.
 * Bounded at up to about 3.5 x timeout (measured 2.7-3.3 x when the list arrives late and the click is ignored); about 1 x on a page that answers at once. Each wait (typing, the list, the settle, the click, the read-back, the clearing) has its own budget.
 */
export async function pick(input: Locator, value: string, o: Opts): Promise<{ got: string | null; seen: string[]; why: PickMiss | null }> {
  let seen: string[] = [];
  let got: string | null = null;
  let why: PickMiss | null = 'no-list';
  try {
    await input.fill('', o);
    await input.pressSequentially(value, o);
    // aria-controls appears only once typing expands the box; the first list's timeout runs from the end of typing.
    const l = await listOf(input, o);
    seen = l.seen;
    const { list } = l;
    const m = l.settled && list && optionFor(seen, value);
    why = !seen.length ? 'no-list' : !l.settled ? 'unsettled' : m ? 'not-taken' : 'no-match';
    if (list && m) {
      await list.getByRole('option', { name: m, exact: true }).first().click(o);
      // The page may act a moment after the click: wait out the same timeout for the box to read the option and the
      // box or its list to close (a click that did nothing leaves a typed value that already equals the option).
      const until = Date.now() + o.timeout;
      for (;;) {
        const closed = (await input.getAttribute('aria-expanded', o)) !== 'true' || !(await list.isVisible());
        if (closed && clean(await input.inputValue(o)) === m) {
          got = m;
          why = null;
          break;
        }
        if (Date.now() >= until) break;
        await sleep(50, undefined, { signal: o.signal });
      }
    }
  } catch {
    // An abort leaves nothing typed behind: clear without the signal, briefly, then reject.
    if (o.signal.aborted) await input.fill('', { timeout: 500 }).catch(() => undefined);
  }
  if (got === null) {
    await input.fill('', o).catch(async () => {
      // An abort landing during this clear must not leave the typed text: clear once more without the signal, then reject.
      if (o.signal.aborted) await input.fill('', { timeout: 500 }).catch(() => undefined);
      o.signal.throwIfAborted();
    });
  }
  return { got, seen, why };
}

/**
 * Leaves a react-select box as the agent found it, but for a pick: typed text cleared (only when there is some: on an
 * empty input a clear is a Backspace that removes a multi's last value), then an open menu closed (Escape only then: a
 * closed clearable box may clear on Escape). An abort clears without the signal, briefly, then rejects.
 */
async function clearTyped(input: Locator, o: Opts, cleanup = true): Promise<boolean> {
  const once = async (x: Partial<Opts>) => {
    const typed = !!(await input.inputValue(x));
    if (typed) await input.fill('', x);
    if ((await input.getAttribute('aria-expanded', x)) === 'true') await input.press('Escape', x);
    return typed;
  };
  return once(o).catch(async () => {
    // The agent's own typing is cleared on abort; `cleanup` false (untype: the text is the user's, who may be typing now) leaves it.
    if (o.signal.aborted && cleanup) await once({ timeout: 500 }).catch(() => undefined);
    o.signal.throwIfAborted();
    return false;
  });
}

/** Opens the react-select box (ArrowDown, nothing typed) and reads its settled list; `rsList` closes it again. */
const opened = async (input: Locator, o: Opts, settle?: { reads: number; gap: number }) => {
  await input.press('ArrowDown', o);
  return listOf(input, o, settle);
};

/** react-select's own "No options" notice (its classNamePrefix's, else its emotion label): the menu is open and lists nothing. */
const NO_OPTIONS = '[class*="menu-notice--no-options"], [class*="NoOptionsMessage"]';

/**
 * A react-select box's options, read by opening it with nothing typed: it picks, types and clears nothing. An async box
 * lists [] (react-select shows its "No options" notice until text is typed). Null when the list was not read to its end
 * (it kept changing, or it is still loading): never kept. An error (the box went) closes the box, then rejects, as an abort does.
 */
export async function rsList(input: Locator, o: Opts): Promise<string[] | null> {
  let out: string[] | null = null;
  let err: unknown = null;
  try {
    // ponytail: the list is taken once it reads the same 3 times 100 ms apart (a 200 ms window), not pick's 3 at 200 ms:
    // the menu renders its options on open. A menu that adds options in steps more than 200 ms apart is read part-way: it
    // is then asked from those options only, and a missing one is never offered (an answer is still one of the box's own).
    // Upgrade path: pick's 400 ms window, or wait for react-select's loading notice to go.
    const l = await opened(input, o, { reads: 3, gap: 100 });
    // Positively: an empty menu is an async box only when react-select says "No options"; any other empty read (still
    // loading, slower than actionMs) is not kept, so the box is listed again next round and never typed into by overlap.
    out = l.settled ? l.seen : !l.seen.length && l.list && (await l.list.locator(NO_OPTIONS).count()) > 0 ? [] : null;
  } catch (e) {
    err = e;
  }
  await clearTyped(input, o);
  if (err) throw err;
  return out;
}

/**
 * Sets a react-select box (stamped `id`) to one option by clicking it in its open menu, and counts it set only when the box
 * shows it (the reader's own rule, rsShows): a single box showing exactly one value it did not show before (its text may
 * differ from the option's: "+1" for "Canada +1"), a multi showing the option among its values. A box whose list is
 * empty (an async one) has the value typed and is listed again. `exact` (the box's options were listed, so the value is
 * one of them): only an option equal to it; else the best overlap. A value the box already shows is not clicked (a click
 * on a multi's value removes it); what someone else set stays. `got` is what the box shows, as the next read reads it.
 * Every exit clears what was typed and closes the menu (clearTyped); an abort then rejects.
 */
export async function rsPick(input: Locator, id: string, value: string, o: Opts, exact: boolean, rec: { mine?: string; wrote?: (shown: string) => void } = {}): Promise<{ got: string | null; seen: string[]; why: PickMiss | null }> {
  const shows = () => rsShows(input.page(), id);
  const fits = (opts: string[]) => {
    const m = matchOption(opts, value);
    return m && (!exact || !m.loose) ? m.option : null;
  };
  let seen: string[] = [];
  let got: string | null = null;
  let why: PickMiss | null = 'no-list';
  try {
    const before = await shows();
    if (fits(before) !== null) {
      got = before.join(', ');
      why = null;
    } else {
      let l = await opened(input, o);
      // A list read only after typing holds just the options matching the text: an option the page swaps in is missing from
      // it, so the shown-text exception below never applies then.
      const typed = !l.seen.length;
      if (typed) {
        await input.pressSequentially(value, o);
        l = await listOf(input, o);
      }
      seen = l.seen;
      const opt = l.settled ? fits(seen) : null;
      why = !seen.length ? 'no-list' : !l.settled ? 'unsettled' : opt !== null ? 'not-taken' : 'no-match';
      const multi = l.list !== null && (await l.list.getAttribute('aria-multiselectable', o)) === 'true';
      // A multi whose values are no longer what the agent wrote was moved by the page: picking into it would fold the page's
      // value into the answer. Not clicked: not ready, and the box is asked about as it shows (held).
      const moved = multi && rec.mine !== undefined && before.join(', ') !== rec.mine;
      if (l.list && opt !== null && !moved) {
        // Recorded before the click: an abort landing on it leaves a value the agent set, never one read as yours.
        rec.wrote?.(opt);
        await l.list.getByRole('option', { name: opt, exact: true }).first().click(o);
        const until = Date.now() + o.timeout;
        let now = before;
        for (;;) {
          now = await shows();
          // Set only when the box shows the chosen option: a single box shows it, or one value that is no listed option and
          // was not there before (its shown text: "+1" for "Canada +1"); a multi shows exactly its previous values plus it.
          const ok = multi
            ? now.length === before.length + 1 && now.includes(opt) && before.every((b) => now.includes(b))
            : now.length === 1 && (now[0] === opt || (!typed && !seen.includes(now[0]) && now[0] !== before[0]));
          if (ok) {
            got = now.join(', ');
            why = null;
            break;
          }
          if (Date.now() >= until) break;
          await sleep(50, undefined, { signal: o.signal });
        }
        // Not set: what the box shows now is recorded, so a value the click left (another option) is the agent's, asked about.
        if (got === null) rec.wrote?.(now.join(', '));
      }
    }
  } catch {
    // below: cleared, and an abort rejects
  }
  await clearTyped(input, o);
  return { got, seen, why };
}

/** A plan without the saved answer it came from: its value is no longer that answer's. */
const withoutSaved = (p: FillPlan): FillPlan => {
  const { savedId: _, ...rest } = p;
  return rest;
};
/** A sent field whose value the user changed: typed, and no use of the saved answer it was planned from. */
const typedOf = (sent: SentField, value: string): SentField => {
  const { savedId: _, ...rest } = sent;
  return { ...rest, value, source: 'typed' };
};

/** Why an attach was refused: nothing asked for (`no-ask`), another attach or a hand-back going (`busy`), or the page moved since the ask. */
export class AttachError extends Error {
  constructor(readonly code: 'no-ask' | 'busy' | 'page-changed') {
    super(code);
  }
}
/** The file field an ask is about: its key and stamp, the page's origin when it was asked, and its `fileIdent` and document (to find it again after a remount, never in another document). */
type Asked = FileAsk & { id: string; origin: string; ident: string; doc: string; raw: string };

export class ApplyRunner {
  private readonly t: Timing;
  private readonly now: () => number;
  /** The agent's current step (a run, or the loop after a hand-back); Take control, Stop and close abort it. */
  private ac = new AbortController();
  /** That step's promise, settled once it has ended (an abort ends it at its next await). */
  private stepRun: Promise<void> = Promise.resolve();
  private url = '';
  private ctx?: BrowserContext;
  private runPage?: Page;
  /** Whether the run page took the files set into it (one tracker per run page). */
  private uploads?: UploadTracker;
  /** The chooser the user opened under control (latest only), and the field a needs-file stop names. */
  private chosen: Asked | null = null;
  private stopAsk: Asked | null = null;
  private askSeq = 0;
  /** An attach is in flight: the gate allowance and this flag live exactly as long as the call. */
  private attached = false;
  /** Ends the attach's gate allowance: Stop, confirm and close call it too (design: cleared on Stop/Close). */
  private clearAttach?: () => void;
  /** The file the user attached, by field key: a page that empties its input after its own upload still reads as holding it (I4). Keys are this run's stamps, so a new form never matches; a refusal needs no delete here (`refusedOf` stops the field first, until a taken set). */
  private mine = new Map<string, string>();
  /** The `mine` keys the user has forwarded input to since their attach (a wheel scroll is not such input): an empty input then may be their own Remove, so the run stops on it (`fileStop`) until they attach again. */
  private touched = new Set<string>();
  /** How many forwarded inputs that can change a field (not a wheel scroll) the run has had: an attach compares it across its upload. */
  private inputs = 0;
  /** Each file field's latest stamp and document by `fileIdent`: a remounted input (a new stamp, the same document) takes over the marks of the one it replaced. */
  private fileAt: Record<string, { id: string; doc: string }> = {};
  /** Each file field a file was set into (by its own `fileIdent`): its label, document and step. One the page later stops showing (a progress bar with no input) is listed unread. */
  private setInto: Record<string, { label: string; doc: string; stepOf: PageRead['stepOf']; resume: boolean }> = {};
  /** Each `mine` stamp's field by name and label alone (unique or not) and document: an input of that field the page shows once its marked input is gone is `touched`. */
  private mineOf: Record<string, { raw: string; doc: string }> = {};
  /** The latest status of the signed-in check on the run page (null: none yet), and whether this page's autofill has been given its chance (E0). */
  private selfStatus: number | null = null;
  private autofilled = false;
  /** Whether the last fill took an option (a pick, a select, a check): the read after it waits for the page to go quiet. */
  private moved = false;
  private readonly pages: Page[] = [];
  private onPage?: (p: Page) => void;
  private state: RunState | 'submitted' = 'running';
  private closing = false;
  /** A reload is in flight: nothing else acts on the page (input, take control, hand back, attach, reload). */
  reloading = false;
  /** A reopen's page is loading: it is not yet the person's, so they cannot take it. */
  opening = false;
  /** Ends the wait of the reload in flight for its new document to be parsed. */
  private cut?: AbortController;
  /** The close in flight (set with `closing`): a repeat close returns it. */
  private closeRun?: Promise<void>;
  /** Whether the service chore waiting on the close timed out: a later run may hold the browser. */
  private stale = () => false;
  private questions: Question[] = [];
  private readonly drafting = new Set<string>();
  private readonly log = new Logger('apply');
  /** Essay drafts by question label, kept from each Take control for the run (snapshot().drafts). */
  private readonly drafts = new Map<string, string>();
  private review: ReviewInfo | null = null;
  private stepOf: { n: number; m: number } | null = null;
  private pageNo = 1;
  private formHost: string | null = null;
  /** Stamps this run issued and the values the agent wrote, by field id (I14). */
  private nextId = 1;
  private written: Record<string, string> = {};
  /** The plan value that produced each typeahead pick (by key): a changed one is picked again. */
  private pickedFor: Record<string, string> = {};
  /** A react-select box's options by stamp, once listed by opening (listOptions) to the end: every read carries them, so it is answered from them. */
  private listed: Record<string, string[]> = {};
  /** The page value each held option field was last asked about ("The page shows: ..."), by stamp: a skip of that question keeps it. */
  private heldShown: Record<string, string> = {};
  /** The source of each value the agent wrote (by the key of `written`): a held value kept is reviewed as what it was. */
  private wroteWith: Record<string, FieldSource> = {};
  /** The saved answer each written field came from, beside `wroteWith`. */
  private wroteSaved: Record<string, number> = {};
  /** Once a release reached a page, every page is the application form when it has a field (design §4.2). */
  private reachedByRelease = false;
  /** A reopen of a run that had read the application's form: the page it closed on may be a later one. */
  private formBefore = false;
  /** The document (per-document token) this run identified the application form on: a re-read of it is still the form. */
  private formDoc: string | null = null;
  private answers: Answers = {};
  /** `aimText` of each field the model flagged as aimed at an AI. */
  private readonly flagged = new Set<string>();
  /** `end` scope: the first reason a released page would have stopped for, until the page that looks final. */
  // ponytail: one reason carried (the first), as ReviewInfo names one. Upgrade path: a list, if the card names each page's.
  private carried: ReviewInfo['reason'] | null = null;
  private notReady: Record<string, number> = {};
  /** Releases per (URL path, form labels) since the last user control. */
  releases: Record<string, number> = {};
  /** A non-GET passed in this run whose body carried a filled value (Task 14's hand-back reads it). */
  runCarrying = false;
  /**
   * The user may have sent under control: every end of the run is `confirm` (S1). After the form was seen, a carrying
   * non-GET counts; in an assumed period (control taken before it was seen), any send the gate's onUserPost names too.
   * That period begins at your first click, key or text on a page that is not a sign-in wall (input()), so a sign-in
   * is not counted. After the form was seen, your click or Enter on a control that sends it makes any send the gate's
   * onUserPost names count for the rest of the period (input(), `pressed`), whatever its body carries.
   */
  private maybeSent = false;
  /** The stop policy and review scope, fixed when the run starts (a Settings change applies to the next run). */
  private policy: { stop: ApplyStop; reviewAt: ApplyReviewAt } = { stop: 'always', reviewAt: 'page' };
  /** Set by forceReview(): every release from then on stops for review with this reason. */
  private forcedReason: ReviewInfo['reason'] | null = null;
  private sent: SentField[] = [];
  /** The run's record as last written: Stop then close writes it once. */
  private recorded = '';
  /** What the current page sends as the agent prepared it: in `sent` once released, or once the user's hand-back submitted it.
   * `secret`: its value is never shown or recorded; `text`: a form always sends its name. */
  private pageFields: { sent: SentField; label: string; name: string | null; secret: boolean; aim?: Aim | null; text?: boolean; opts?: Choice[] }[] = [];
  /** The read `pageFields` was made on, and where that page's entries start in `sent`: a later write of the same page replaces them. */
  private listedOn: PageRead | null = null;
  private sentFrom = 0;
  /** The AI's plan per field id: a step tried again does not ask the AI again (ids are this run's stamps). */
  private aiPlans: Record<string, FillPlan> = {};
  /** The options each `aiPlans` entry was made for (JSON): an entry read against other options is dropped, the AI asked again (a dependent list). */
  private aiOpts: Record<string, string> = {};
  /** The boxes of a checkbox group the agent ticked or found ticked at its fill (a field id's set): a later read with another box ticked is the page's doing, never approved. */
  private ticked: Record<string, string[]> = {};
  /** A Yes/No pair by its key (its input name), where the read last saw it: its stamp, document and question. A rebuilt pair's answer and AI plan follow it, but never to another question. */
  private pairs: Record<string, { id: string; doc: string; label: string }> = {};
  /** The key and question of each Yes/No pair stamp the read has seen, so a plan made for an earlier stamp of a pair still matches it. */
  private pairKey: Record<string, { key: string; label: string }> = {};
  private resume?: () => void;
  private ctl: 'agent' | 'user' = 'agent';
  /** From host.commitSubmitting() until the release's outcome is handled: Stop or Take control here is `confirm`. */
  private releasing = false;
  private landed = false;
  /** The hand-back being decided (a token: Take control drops it, so a later hand-back is not refused). */
  private handing: object | null = null;
  /** The confirm write, once begun: a step ending after it waits for it. */
  private confirming: Promise<void> | null = null;
  /** The move to confirm has begun and its write has not landed. */
  private confirmPending = false;
  /** The control period not yet decided at a hand-back: the gate's pass count and the latest read when it began; `pressed`: you pressed a control that sends the form in it, or may have sent before. */
  private period: { mark: number; before: PageRead | null; formSeen: boolean; assumed: boolean; pressed: boolean } | null = null;
  private latest: PageRead | null = null;
  private tookControl = 0;
  private cdp?: { page: Page; s: Promise<CDPSession> };
  /** Cookies when a wall turn began; with those at the next hand-back, one entry of `walls` (Task 15 keeps logins). */
  private wallStart: Cookie[] | null = null;
  readonly walls: { start: Cookie[]; end: Cookie[] }[] = [];
  /** Cookies just before this run's first fill (null: no fill yet). */
  private atFirstFill: Cookie[] | null = null;
  /** When the run's pages first closed: the origins it loaded and the cookies then (a later run may share the gate). */
  private ended?: { origins: string[]; cookies: Promise<Cookie[]> };
  /** Set by the service: every forwarded input (keep-open). */
  onInput?: () => void;

  constructor(private readonly o: RunnerOpts) {
    this.t = { ...TIMING, ...o.timing };
    this.now = o.now ?? Date.now;
  }

  get page(): Page | undefined {
    return this.runPage;
  }

  get control(): 'agent' | 'user' {
    return this.ctl;
  }

  get attaching(): boolean {
    return this.attached;
  }

  /** The ask the user can answer now: a chooser they opened (under control), else the field of a needs-file stop. */
  private get asked(): Asked | null {
    return this.chosen ?? this.stopAsk;
  }

  snapshot(): { questions: Question[]; drafts: { label: string; text: string }[]; review: ReviewInfo | null; stepOf: { n: number; m: number } | null; page: number; host: string | null; filled: boolean; ask: FileAsk | null; url: string | null } {
    const drafts = [...this.drafts].map(([label, text]) => ({ label, text }));
    return { questions: this.questions, drafts, review: this.review, stepOf: this.stepOf, page: this.pageNo, host: this.formHost, filled: this.o.gate.firstFill, ask: this.ask(), url: this.webUrl() };
  }

  /** The run page's URL when it is a web page; Chrome's error page, a blank tab and any other scheme are none. */
  private webUrl(): string | null {
    const url = this.runPage?.url();
    return url && /^https?:/.test(url) ? url : null;
  }

  private ask(): FileAsk | null {
    const a = this.asked;
    return a && { key: a.key, label: a.label, resume: a.resume, from: a.from, seq: a.seq };
  }

  /**
   * Puts the file into the field the ask names (the chooser the user opened, or the stopped field), under a gate allowance
   * that lives exactly as long as this call, and waits for the page's answer: 'taken', or why it refused. The agent does not act
   * meanwhile (Take control and hand-back are no-ops). `signal` is the caller's, never `this.ac`, which is aborted under user control.
   */
  async attach(file: { name: string; mimeType: string; buffer: Buffer; saved: boolean }, signal: AbortSignal): Promise<'taken' | { refused: string }> {
    let a = this.asked;
    const page = this.page;
    if (this.reloading) throw new ConflictException(RELOADING);
    if (this.attached || this.handing) throw new AttachError('busy');
    if (!a || !page || this.closing) throw new AttachError('no-ask');
    this.attached = true;
    // Reserved now, so any end (a forwarded click/key/text, Stop, confirm, close, reset) clears it; it passes nothing until it names the page below.
    const allow = (this.clearAttach = this.o.gate.allowAttach());
    try {
      this.onInput?.();
      let loc = page.locator(field(a.id));
      // Before the allowance opens: a page that moved on must not get one for the seconds the set would wait.
      // How many the page shows; -1 when it does not answer within actionMs (a hung page), and a caller that leaves ends the wait at once.
      const count = async (l: Locator) => {
        const n = l.count().catch(() => 0);
        return (await untilAborted(within(n, this.t.actionMs), signal)) ? await n : -1;
      };
      if (new URL(page.url()).origin !== a.origin) throw new AttachError('page-changed');
      const shown = await count(loc);
      if (shown < 0) throw new AttachError('page-changed');
      if (shown === 0) {
        // The stamp is gone: a page that re-renders the input stamps it anew. A fresh read finds the ask's field again by its identity.
        const ident = a.ident;
        const now = ident ? await this.read(true).then(() => this.fileAt[ident], () => undefined) : undefined;
        if (!now || now.doc !== a.doc) throw new AttachError('page-changed');
        a = { ...a, id: now.id, key: now.id };
        loc = page.locator(field(a.id));
        if ((await count(loc)) <= 0) throw new AttachError('page-changed');
      }
      const s = await (this.ctx as BrowserContext).newCDPSession(page);
      const target = await s.send('Target.getTargetInfo').finally(() => s.detach().catch(() => undefined));
      allow.to(target.targetInfo.targetId);
      const up = this.uploads as UploadTracker;
      const inputs = this.inputs;
      up.open(a.key);
      const { id, raw, label, doc } = a;
      if (raw) this.setInto[raw] = { label: this.latest?.fields.find((x) => x.id === id)?.label ?? label, doc, stepOf: this.latest?.stepOf ?? null, resume: a.resume };
      // The field's own input for a page ask too (the chooser the user opened stays pending, harmless in headless Chrome): one path to test.
      // A stamp the page no longer has fails the set within actionMs.
      await loc.setInputFiles(file, { timeout: this.t.actionMs }).catch(() => {
        throw new AttachError('page-changed'); // the field is gone from the page
      });
      // A chip host uploads at once: no request within the quiet time means the page did not take the file (a blocked preflight raises none).
      const taken = await up.settle(a.key, signal, (this.o.chipHosts ?? GREENHOUSE_HOSTS).includes(new URL(page.url()).hostname));
      if (taken !== 'taken') {
        this.o.host.step({ kind: 'bad', text: `${a.label}: the page did not take ${file.name} (${taken.refused})` });
        return taken;
      }
      // The field's stamp now: a read during the upload (the user's click on the page's file control) may have re-keyed it after a remount.
      const k = a.ident && this.fileAt[a.ident]?.doc === a.doc ? this.fileAt[a.ident].id : a.key;
      // Not in `written`: the file reads as the user's (userValue), so the plan keeps it and the file check passes (I4).
      delete this.written[k];
      this.mine.set(k, file.name);
      this.mineOf[k] = { raw: a.raw, doc: a.doc };
      // Input the user gave since the set (the page's Remove, say) may have emptied the field again: it stays touched (the safe side).
      if (this.inputs === inputs) this.touched.delete(k);
      else this.touched.add(k);
      this.chosen = this.stopAsk = null;
      this.o.host.step({ kind: 'ok', text: `Attached ${file.name} · ${file.saved ? 'your saved resume' : 'you chose it'}` });
      return taken;
    } finally {
      this.clearAttach?.();
      this.clearAttach = undefined;
      this.attached = false;
      this.onInput?.();
      this.o.host.changed();
    }
  }

  /** The chooser the page raised under the user's control, when the last read knew its field. */
  private async onChooser(p: Page, c: FileChooser): Promise<void> {
    let id = await c.element().getAttribute('data-jh-f');
    let fields = this.latest?.fields ?? [];
    // An input the last read did not stamp (the page made it since: a remount, a field revealed under control): one read stamps it.
    if (!fields.some((x) => x.id === id) && p === this.runPage && this.ctl === 'user') {
      fields = await this.read(true).then((r) => r.fields, () => fields);
      id = await c.element().getAttribute('data-jh-f').catch(() => null);
    }
    const f = fields.find((x) => x.id === id);
    if (!f || p !== this.runPage || this.ctl !== 'user') return; // the agent's own clicks raise none that count (I6); checked after the await, when control may have moved
    this.chosen = { key: keyOf(f, fields), label: unmarked(f.label), resume: f.id === resumeSlot(fields, this.o.host.resumeName()), from: 'page', seq: ++this.askSeq, id: f.id, origin: new URL(p.url()).origin, ident: fileIdent(f, fields), doc: this.latest?.doc ?? '', raw: fileIdent(f, [f]) };
    this.o.host.changed();
  }

  /** Resolves when the run reaches submitted, confirm, closed, stopped or a waiting turn the user has to take.
   * With `reopen`, the page is only loaded, then handed to the person: the agent does not act until a hand-back. */
  run(url: string, o: { reopen?: boolean; formBefore?: boolean } = {}): Promise<void> {
    this.url = url;
    this.formBefore = !!o.formBefore;
    this.opening = !!o.reopen;
    return this.go(async () => {
      if (o.reopen) this.o.host.step({ kind: 'youstep', text: 'You reopened the page' });
      const opened = await this.open(!o.reopen).finally(() => (this.opening = false));
      if (!opened) return;
      if (!o.reopen) return this.loop();
      this.set('stopped', { reason: 'by-you' });
      this.takeControl();
    });
  }

  /** Runs `f` as the agent's step; an error after its abort resolves quietly once Stop, Take control or close wrote the state. */
  private go(f: () => Promise<void>): Promise<void> {
    const signal = this.ac.signal;
    const p = f()
      .catch((e: unknown) => {
        if (!signal.aborted) throw e;
      })
      .then(() => this.confirming ?? undefined);
    this.stepRun = p.catch(() => undefined);
    return p;
  }

  answer(a: z.infer<typeof AnswerInput>, remember: (label: string, value: string, essay: boolean) => void): void {
    const q = this.questions.find((x) => x.fieldId === a.fieldId);
    if (this.state !== 'waiting' || !q) throw new ConflictException('That field is not asked.');
    if (a.skip) this.answers[q.fieldId] = { skip: true };
    else if (a.value === undefined) throw new BadRequestException('value: Write an answer or skip the question.');
    else {
      this.answers[q.fieldId] = { value: a.value, source: q.reason !== 'essay' || q.aim ? 'asked' : a.value === q.draft ? 'essay' : 'essay-edited' };
      if (a.remember && q.rememberable) remember(q.label, a.value, q.reason === 'essay'); // a secret or voluntary answer is never saved
    }
    this.questions = this.questions.filter((x) => x !== q);
    this.o.host.changed();
    if (this.questions.length === 0) this.resume?.();
  }

  /**
   * A new draft; `mine` (your edit in the box, when it differs from the draft) is rewritten instead of starting over.
   * Whether the question's card changed: not when the draft failed or came back empty, or the question was answered meanwhile; the earlier
   * draft is kept. A draft the model flags turns the question into a trap: no draft, never remembered.
   */
  async draftAgain(fieldId: string, mine?: string): Promise<boolean> {
    const q = this.questions.find((x) => x.fieldId === fieldId && x.reason === 'essay' && !x.aim);
    if (this.state !== 'waiting' || !q) throw new ConflictException('That field is not an essay question.');
    if (this.drafting.has(fieldId)) throw new ConflictException('A new draft is already being written.');
    const edit = mine?.trim() && mine !== q.draft ? mine : null;
    const signal = this.ac.signal; // Stop or Take control meanwhile is this signal, whatever this.ac is by then
    this.drafting.add(fieldId);
    try {
      const d = await this.draft(q.label, this.o.host.profile().resumeText, this.o.host.job(), edit).catch((e: unknown) => {
        if (signal.aborted) throw new ConflictException('The run stopped.');
        throw e;
      });
      if (signal.aborted) throw new ConflictException('The run stopped.');
      if (!this.questions.includes(q)) return false;
      if (d.aimed) {
        this.flagged.add(aimText(q));
        this.drafts.delete(q.label);
        Object.assign(q, { aim: 'trap', rememberable: false, draft: null, lookups: 0, folders: [], context: q.context?.startsWith(OVER_MAX) ? null : q.context });
        this.o.host.changed();
        return true;
      }
      if (!d.text?.trim()) return false;
      // A redraft from your edit adds to the lookups already made; a fresh one starts over.
      const more = edit !== null;
      Object.assign(q, { draft: d.text, lookups: (more ? q.lookups : 0) + d.lookups, folders: more ? [...new Set([...q.folders, ...d.folders])] : d.folders });
      this.o.host.changed();
      return true;
    } finally {
      this.drafting.delete(fieldId);
    }
  }

  approve(): void {
    if (this.state !== 'review' || this.ctl !== 'agent') throw new ConflictException('The run is not waiting for your OK.');
    this.state = 'running';
    this.resume?.();
  }

  /**
   * During a release (from the submitting write to its outcome) or a hand-back's check of the user's sends: `confirm`,
   * the click may have sent. Otherwise `stopped` by-you with the page open; control stays (the service runs keep-open).
   */
  async stop(): Promise<void> {
    this.cut?.abort(); // a reload waiting for its new document to be parsed; a close ends it by shutting the page
    if (this.state === 'confirm') return this.confirming ?? undefined; // a confirm write still pending: wait for it
    if (this.closing || this.state === 'submitted') return;
    if (this.releasing || this.maybeSent || (this.handing && this.periodSends())) return this.toConfirm();
    this.ac.abort(new Error('stopped'));
    this.handing = null; // a hand-back still waiting for the aborted step does not go on (I2)
    this.set('stopped', { reason: 'by-you' });
    this.recordDrafts();
  }

  /**
   * The person's press of Take control. A stopped page that did not load is tried again first: a load that fails refuses
   * the press. Not during a hand-back or an open: the press there takes the run back, or is refused, as before.
   */
  async takeOver(): Promise<void> {
    if (this.state === 'stopped' && !this.handing && !this.opening && this.page && unloaded(this.page)) await this.reload();
    this.takeControl();
  }

  /** Aborts the agent's step (AI call, waits, the in-flight action); the user drives until handBack(). */
  takeControl(): void {
    if (this.attached) return void this.log.log({ event: 'take-control refused', why: 'attaching' });
    if (this.reloading) throw new ConflictException(RELOADING);
    if (this.opening) throw new ConflictException(OPENING);
    if (this.closing || this.state === 'confirm' || this.state === 'submitted' || !this.page) throw new ConflictException('The run has no page to control.');
    if (this.releasing) return void this.toConfirm(); // the forward click may have sent: never back to a form
    this.ac.abort(new Error('took control'));
    this.handing = null;
    // A period whose hand-back was not decided (a hand-back interrupted) keeps its start: its sends still count.
    // Assumed from the start only when the form was read before a reopen (any page of it may be this one) or you may have
    // sent already; else from your first input past a sign-in wall (input()).
    this.period ??= { mark: this.o.gate.passes().length, before: this.latest, formSeen: this.formDoc !== null, assumed: this.formDoc === null && (this.formBefore || this.maybeSent), pressed: this.maybeSent };
    this.ctl = 'user';
    // The essay drafts asked so far stay readable while you type (the questions go: nothing is asked under your control).
    for (const q of this.questions) if (q.reason === 'essay' && q.draft) this.drafts.set(q.label, q.draft);
    this.questions = [];
    this.review = null;
    if (this.state === 'waiting' || this.state === 'review') this.set('running'); // nothing is asked or waits for an OK now
    this.o.gate.armUser();
    this.o.host.record({ tookControl: ++this.tookControl });
    this.o.host.step({ kind: 'youstep', text: 'You took control' });
    this.o.host.changed();
  }

  /**
   * The person's reload, under their control or on a stopped page. A loaded page reloads in a navigation window, where
   * the gate answers a non-GET document 204, so a sent form is never sent again; an unloaded one loads in a fresh tab.
   */
  async reload(): Promise<void> {
    if (this.reloading) throw new ConflictException(RELOADING);
    const page = this.page;
    if (!page || this.closing || this.handing || this.attached || this.state === 'confirm' || this.state === 'submitted' || (this.state !== 'stopped' && this.ctl !== 'user')) throw new ConflictException(NOT_RELOADED);
    this.reloading = true;
    try {
      this.onInput?.();
      if (unloaded(page)) {
        // The step Take control or Stop aborted has ended before freshTab replaces its controller, or it would act on.
        // Not inside freshTab: in a hand-back, stepRun is the step that calls it.
        await this.stepRun;
        if (this.closing || (this.state as RunState) === 'confirm') throw new Error('the run ended meanwhile');
        if (!(await this.freshTab(false))) throw new Error('the post did not load');
        if (this.state === 'stopped') this.set('stopped', { reason: 'by-you' }); // it loaded: the couldn't-open card goes
      } else {
        const cut = (this.cut = new AbortController());
        const deadline = Date.now() + this.t.gotoMs;
        const close = this.o.gate.openNav();
        try {
          await page.reload({ waitUntil: 'commit', timeout: this.t.gotoMs });
        } finally {
          close(); // the document is the one request the window is for: what the new page fetches is not let through by it
        }
        // The answer ends the person's "Reloading…", and the picture is the old page's until the new one first paints.
        // Parsed, not `load`: a tracker or image that never answers would hold typing and both buttons until the bound.
        // One gotoMs for commit and parse together. A page that never gets there has reloaded all the same.
        await untilAborted(parsed(page, deadline), cut.signal).catch(() => undefined);
      }
    } catch (e) {
      this.log.log({ event: 'reload failed', why: String(e) });
      throw new ConflictException(NOT_RELOADED);
    } finally {
      this.reloading = false;
    }
  }

  /**
   * The post again on a new tab, for a page that did not load: Chrome interrupts every navigation away from its own error
   * page (measured: goto of the post and of about:blank, 6/6), unless its error-page auto-reload got there first.
   * `settle` as on load().
   */
  private async freshTab(settle: boolean): Promise<boolean> {
    if (this.ac.signal.aborted) this.ac = new AbortController(); // a takeover aborted it
    const signal = this.ac.signal;
    const old = this.page as Page;
    const page = await (this.ctx as BrowserContext).newPage();
    if (signal.aborted) {
      await page.close().catch(() => undefined);
      signal.throwIfAborted();
    }
    this.adopt(page);
    await old.close().catch(() => undefined);
    return this.load(page, settle);
  }

  /** One forwarded input (I3): only under user control, re-checked before each CDP send. */
  async input(e: ViewInput): Promise<void> {
    const page = this.inputPage();
    const period = this.period;
    if (period && !period.formSeen && !period.assumed && (e.type === 'click' || e.type === 'key' || e.type === 'text')) {
      // Looked at before the input goes to the page: a send it makes is judged in an assumed period.
      if (!(await this.signInPage(page))) period.assumed = true;
      this.inputPage(); // a hand-back, a reload or a close may have begun during the look
    }
    if (period?.formSeen && !period.pressed && (e.type === 'click' || (e.type === 'key' && e.key === 'Enter'))) {
      if (await this.sendPress(page, e)) period.pressed = true;
      this.inputPage();
    }
    this.o.gate.noteUserAction(e.type);
    if (e.type !== 'wheel') {
      this.inputs++;
      for (const k of this.mine.keys()) this.touched.add(k); // a scroll changes no field; any other input may have removed the file
    }
    if (e.type === 'text') this.o.gate.addFilled(e.text);
    this.onInput?.();
    if (this.cdp?.page !== page) {
      this.dropCdp();
      this.cdp = { page, s: (this.ctx as BrowserContext).newCDPSession(page) };
    }
    await dispatchInput(await this.cdp.s, page, e, () => this.ctl === 'user' && !this.reloading);
  }

  /** The run page, for an input of yours; refused while it is not yours to use. */
  private inputPage(): Page {
    if (this.closing || this.ctl !== 'user' || !this.page) throw new ConflictException('Take control first.');
    if (this.reloading) throw new ConflictException(RELOADING);
    return this.page;
  }

  /** Whether `page` is a sign-in. One that does not answer is not: then your send counts (the safe side). */
  private async signInPage(page: Page): Promise<boolean> {
    if ((this.o.signInUrl ?? SIGN_IN_URL).test(page.url())) return true;
    return this.look(() => atSignInWall(page), false);
  }

  /** Whether your click or Enter sends the form. A page that does not answer: it does (the safe side). Never on a sign-in. */
  private async sendPress(page: Page, e: Extract<ViewInput, { type: 'click' | 'key' }>): Promise<boolean> {
    if ((this.o.signInUrl ?? SIGN_IN_URL).test(page.url())) return false;
    const press = e.type === 'click' ? { x: e.x, y: e.y } : 'enter';
    return this.look(async () => (await pressesSend(page, press)) && !(await atSignInWall(page)), true); // one bound for both
  }

  /** A look at the page, within READ_MS: `none` when it does not answer. A navigation cuts a look off (a double click on Sign in): taken once more, within the same bound. */
  private async look(ask: () => Promise<boolean>, none: boolean): Promise<boolean> {
    const answer = ask().catch(ask).catch(() => none);
    return (await within(answer, READ_MS)) ? answer : none;
  }

  /**
   * Ends user control (or resumes a stopped run with its page open: Try again): closes the user window, waits for its
   * pending sends, then submitted, confirm, or the step loop again (the user's values kept, release counts reset).
   */
  async handBack(): Promise<void> {
    if (this.attached) return void this.log.log({ event: 'hand-back refused', why: 'attaching' });
    if (this.reloading) throw new ConflictException(RELOADING);
    const resumable = this.state === 'stopped' && !!this.page;
    if (this.closing || this.handing || (this.ctl !== 'user' && !resumable)) throw new ConflictException('Nothing to hand back.');
    const { gate, host } = this.o;
    const me = {};
    this.handing = me;
    const stopAsk = this.stopAsk;
    this.chosen = this.stopAsk = null; // the stop asks again if it stops again
    this.ctl = 'agent'; // an input still being forwarded drops its remaining CDP sends
    gate.closeUser();
    await this.stepRun; // the step Take control aborted has ended before the agent acts again
    if (this.handing !== me) { // taken back (Take control) or closed meanwhile
      if (this.state === 'stopped' && (this.ctl as 'agent' | 'user') === 'user') this.stopAsk ??= stopAsk; // still the stopped run's file ask
      return;
    }
    this.ac = new AbortController();
    const done = () => this.handing === me && (this.handing = null);
    return this.go(async () => {
      try {
        const signal = this.ac.signal;
        await this.abortable(gate.waitPending(this.t.pendingCapMs));
        if (this.wallStart && this.ctx) {
          this.walls.push({ start: this.wallStart, end: await this.ctx.cookies() });
          this.wallStart = null;
        }
        // Try again on an unreachable post loads it again.
        if (unloaded(this.page as Page)) {
          signal.throwIfAborted(); // Stop meanwhile: freshTab must not start over it
          if (!(await this.freshTab(true))) return;
        }
        const read = await this.read();
        signal.throwIfAborted();
        // A later page of the form need not look like a form on its own. With no Apply entry, one with fields and a way
        // forward is read as the form, and nothing on it is sent without an OK.
        if (this.formBefore && !read.formSeen && !read.apply.length) {
          const known = await this.bounded(true, false);
          signal.throwIfAborted();
          this.nextId = known.nextId;
          if (known.fields.length && known.forward && !isSearchPage(known.forward, known.fields)) {
            this.reachedByRelease = true;
            this.policy = { stop: 'always', reviewAt: 'page' };
          }
        }
        const p = this.period;
        const userPasses = p ? gate.passes().slice(p.mark).filter((x) => x.window === 'user') : [];
        this.runCarrying ||= gate.hasCarryingPass();
        // Sent in an assumed period: only a confirmation page with no fields left is the end; any other goes on, reviewed.
        const assumedSend = !!p?.assumed && this.maybeSent;
        // Sent by your press with nothing of yours in it: the same, but the confirmation must be new since you took control.
        const bareSend = !!p?.pressed && !p.assumed && this.maybeSent && !sendsOf(userPasses).some((x) => x.carries);
        const thanked = !read.fields.length && (bareSend ? read.phrases > (p?.before?.phrases ?? 0) : read.text.search(CONFIRMATION) >= 0);
        const out = assumedSend || bareSend
          ? thanked ? 'submitted' : 'continue'
          : decideHandBack({ userPasses, runCarrying: this.runCarrying, formSeenBefore: !!p?.formSeen, before: p?.before ?? read, read });
        if ((assumedSend || bareSend) && out === 'continue') {
          // Neither a form nor an Apply entry: the page the person's send reached is read as the form's next page.
          if (!read.formSeen && !read.apply.length) this.reachedByRelease = true;
          this.forceReview();
        }
        this.period = null;
        if (out === 'submitted') {
          const page = this.page as Page;
          this.put(await this.wentFields(p, read));
          this.pageFields = [];
          this.recordSent();
          await this.finishSubmitted(page, confirmationOf(read));
          return;
        }
        if (out === 'confirm') return this.toConfirm(p, read);
        // A Yes/No pair you left unpressed is the agent's to press again, as a text field you cleared is its to fill.
        for (const f of read.fields)
          if (f.kind === 'buttons' && f.value === '') {
            const k = keyOf(f, read.fields);
            delete this.written[k];
            delete this.notReady[k]; // its re-press gets its own two tries
          }
        this.ticked = {}; // what you left ticked is the starting point again
        // An option field you changed under control is yours from now on; one still holding what the agent wrote stays the agent's.
        for (const f of read.fields) if (f.chosen !== undefined && this.written[f.id] !== undefined && f.value !== this.written[f.id]) delete this.written[f.id];
        this.releases = {};
        this.set('running');
        done();
        await this.loop();
      } finally {
        done();
      }
    });
  }

  /** The person may already have applied: the rest of the run releases nothing without their OK. */
  private forceReview(): void {
    this.policy = { stop: 'always', reviewAt: 'page' };
    this.forcedReason = 'after-your-send';
  }

  /** The send went through: the step, the screenshot and the host's record, then this run is submitted. */
  private async finishSubmitted(page: Page, confirmation: string): Promise<void> {
    const { host } = this.o;
    host.step({ kind: 'ok', text: 'Submitted', sub: confirmation || undefined });
    host.submitted(await shoot(page), confirmation);
    this.set('submitted');
  }

  /** The send may have happened: the pages close, then the user is asked whether it went through. */
  private toConfirm(period = this.period, read = this.latest): Promise<void> {
    // A user send of the open control period is what went to confirm: its fields join the record the way a submitted hand-back's do.
    // An agent release's fields are the release path's (released()), never folded twice.
    const fold = !this.releasing && period && read && sendsOf(this.o.gate.passes().slice(period.mark)).some((x) => x.window === 'user') ? { period, read } : null;
    const yours = !this.releasing; // outside a release, only the person's send leads here
    this.ac.abort(new Error('confirm'));
    this.state = 'confirm'; // Stop, Take control and hand-back refuse from here; the write waits for the pages to close
    this.handing = null;
    this.confirmPending ||= !this.confirming;
    // The question says who sent. Written here, ahead of every await, so a failure below does not lose it; and before
    // recordSent, so the fields patch is the last one.
    if (yours && !this.confirming) this.o.host.record({ youSent: true });
    return (this.confirming ??= this.closePages(true).then(async () => {
      if (fold) {
        this.put(await this.wentFields(fold.period, fold.read)); // before recordSent drops the kept bodies
        this.pageFields = [];
      }
      this.recordSent(); // what went before the pages closed (a Stop mid-send included)
      this.set('confirm');
    }).finally(() => (this.confirmPending = false)));
  }

  /** Whether a non-GET, non-draft pass went in the user window of the open control period. */
  private periodSends(): boolean {
    return !!this.period && sendsOf(this.o.gate.passes().slice(this.period.mark)).some((p) => p.window === 'user');
  }

  /**
   * Closes the pages; a run ending unsent (UNSENT, or No at confirm) then clears what the sites kept (clearUnsent), before
   * host.closed frees the slot. Cookies changed during an open wall turn (up to before the pages close: a pagehide write
   * is not the login), or since the pages closed (confirm: a later run may be live), count as a wall's: kept.
   * `stale` comes from a service chore and also covers a close in flight that the chore joins.
   */
  async close(reason: ApplyReason, stale?: () => boolean): Promise<void> {
    if (stale) this.stale = stale;
    if (this.confirmPending && reason !== 'not-sent') return this.confirming!; // the move to confirm is pending: a repeat never turns it into a close (the question must survive); only a No may close
    if (this.closing) return this.closeRun; // a repeat joins the close in flight: whoever frees the slot waits for the same end
    // The forward click was committed, or the user sent the form, and may have sent: confirm, never unsent; only a later No clears.
    if (this.releasing || (this.maybeSent && this.state !== 'confirm' && this.state !== 'submitted')) return this.toConfirm();
    this.closing = true;
    return (this.closeRun = this.closeNow(reason));
  }

  private async closeNow(reason: ApplyReason): Promise<void> {
    this.handing = null;
    try {
      const lastUrl = this.webUrl();
      if (lastUrl) this.o.host.record({ lastUrl }); // before any await: a chore that times out must not drop it
      if (this.state !== 'confirm' && this.state !== 'submitted') this.recordDrafts(); // before forget(): a run declined at review still records its drafts
    } catch (e) {
      this.log.warn({ event: 'close-record-failed', why: String(e) }); // a failed write never keeps the pages open or the slot held
    }
    this.o.gate.forget(); // clears an attach allowance too
    this.ac.abort(new Error('closed'));
    const unsent = this.state === 'confirm' ? reason === 'not-sent' : this.state !== 'submitted' && UNSENT.has(reason);
    try {
      // A run at confirm had its browser closed (its session files deleted): the clear runs on the context now open.
      const ctx = unsent && this.ctx ? (this.state === 'confirm' ? await this.o.context(() => this.stale()) : this.ctx) : undefined;
      const open = this.wallStart && ctx ? { start: this.wallStart, end: await ctx.cookies() } : null;
      await this.closePages(unsent); // first: a page's pagehide may still write storage or a cookie
      // A No at confirm reaches here only once no run holds the slot (ApplyService.confirm defers it): a later run's own
      // storage on the same site is never cleared under it. The origins are on the run row until cleared (a restart clears them on boot).
      if (unsent && ctx && this.ended?.origins.length) {
        const [start, end] = await Promise.all([this.ended.cookies, ctx.cookies()]);
        const later = { start, end };
        await clearUnsent(ctx, { origins: this.ended.origins, atFirstFill: this.atFirstFill, walls: [...this.walls, later, ...(open ? [open] : [])] }, () => this.stale());
        this.o.host.record({ cleanup: [] }); // done: a restart has nothing left to clear (after a stale clear the service refuses this write: hostFor)
      }
    } finally {
      this.o.host.closed(reason);
    }
  }

  // --- the step loop ---

  /** Opens the post on a new run page; false when it did not load (stopped unreachable, the page stays open). `settle` as on load(). */
  private async open(settle: boolean): Promise<boolean> {
    const { stop, reviewAt } = this.o.host.profile();
    this.policy = { stop, reviewAt };
    this.o.gate.reset();
    const counted = (r?: UserRequest) => {
      if (this.maybeSent) return;
      this.maybeSent = true;
      this.o.host.record({ maybeSent: true }); // committed now: a restart reads it (I8)
      const p = this.period;
      if (p?.assumed || p?.pressed) this.log.log({ event: p.assumed ? 'user-post' : 'pressed-post', ...r });
    };
    this.o.gate.onUserPost = (r) => {
      const p = this.period;
      if (!p?.assumed && !p?.pressed) return false;
      counted(r);
      return !p.assumed; // counted by your press: the record needs the body to say what went
    };
    this.o.gate.onUserSend = (r) => {
      if (this.period?.formSeen || this.period?.assumed) counted(r); // not before your first input past a wall: the sign-in carries your email
    };
    const blocked = new Set<string>(); // once per run per op
    this.o.gate.onDraftBlocked = (op) => {
      if (blocked.has(op)) return;
      blocked.add(op);
      this.o.host.step({ kind: 'bad', text: `Ashby did not save an answer as you typed (blocked: ${op})` });
    };
    this.ctx = await this.o.context();
    this.ac.signal.throwIfAborted(); // Stop or close during a cold launch: no page, no running state
    const page = await this.ctx.newPage();
    if (this.ac.signal.aborted) {
      await page.close().catch(() => undefined);
      this.ac.signal.throwIfAborted();
    }
    this.adopt(page);
    // A popup the run page opens (target=_blank Apply) becomes the run page (P3).
    this.onPage = (p) => void p.opener().then((op) => op && op === this.runPage && this.adopt(p), () => undefined);
    this.ctx.on('page', this.onPage);
    this.set('running');
    return this.load(page, settle);
  }

  /**
   * The post in a navigation window; false when it did not load (stopped unreachable, the page stays open). `settle` for the
   * agent, which reads the page next: it waits for `load`, then settles. A person waits only for the document to be parsed,
   * not for its images; the window then stays open until `load` (the same bound), so a redirect the page makes meanwhile
   * still passes, and ends sooner at the person's first click or key, a hand-back or a reload.
   */
  private async load(page: Page, settle: boolean): Promise<boolean> {
    const deadline = Date.now() + this.t.gotoMs;
    const close = this.o.gate.openNav();
    try {
      await this.abortable(page.goto(this.url, { timeout: this.t.gotoMs, waitUntil: settle ? 'load' : 'commit' }));
      // A tracker or image that never answers holds `load`, and the person's "Opening…", until the bound.
      if (!settle) await this.abortable(parsed(page, deadline));
    } catch (e) {
      if (this.ac.signal.aborted) throw e;
      // a network error: below
    } finally {
      if (settle || this.ac.signal.aborted) close();
      else {
        this.o.gate.linger(); // taking control does not end it
        void page.waitForLoadState('load', { timeout: Math.max(1, deadline - Date.now()) }).catch(() => undefined).then(close);
      }
    }
    if (unloaded(page)) {
      this.o.host.step({ kind: 'bad', text: "Couldn't open the post" });
      this.set('stopped', { reason: 'unreachable' });
      return false;
    }
    this.o.host.step({ kind: 'ok', text: `Opened ${new URL(page.url()).host}` });
    if (settle) await this.settle();
    return true;
  }

  private adopt(p: Page): void {
    if (p !== this.runPage) {
      this.uploads?.dispose();
      this.uploads = new UploadTracker(p, this.now, this.t.upload);
      p.on('filechooser', (c) => void this.onChooser(p, c).catch(() => undefined));
      this.selfStatus = null;
      this.autofilled = false;
      const self = this.o.selfUrl ?? SELF_URL;
      p.on('response', (r) => {
        if (p === this.runPage && self.test(r.url())) this.selfStatus = r.status();
      });
    }
    this.runPage = p;
    if (!this.pages.includes(p)) this.pages.push(p);
    this.o.host.changed();
  }

  private async loop(): Promise<void> {
    const { gate, host } = this.o;
    let applyMisses = 0;
    let applyClicks = 0;
    let resettled = false;
    let rounds = 0;
    /** Another round on this page (back to the read), or false past ROUND_CAP. */
    const again = () => ++rounds <= ROUND_CAP;
    /** The plan for a field: by stamp, and for a Yes/No pair also by key (a rebuilt pair is the same question). */
    const planOf = (read: PageRead, plans: FillPlan[], f: Field) => {
      const k = keyOf(f, read.fields);
      return plans.find((x) => x.fieldId === f.id || (this.pairKey[x.fieldId]?.key === k && this.pairKey[x.fieldId]?.label === f.label));
    };
    const unplanned = (read: PageRead, plans: FillPlan[]) => read.fields.some((f) => !planOf(read, plans, f));
    /**
     * An option field (a select, a radio group, a checkbox group or box) whose page state does not hold the option planned
     * for it (a handler reset it): what the page would send is not what was planned or approved, so it goes round again.
     * Not text fills (a page reformats a phone number) or typeaheads (they read back what they picked); a Yes/No pair is
     * checked by `unshown`.
     */
    const offPlan = (read: PageRead, plans: FillPlan[]) =>
      read.fields.some((f) => {
        const p = f.chosen === undefined ? undefined : planOf(read, plans, f);
        // A checkbox group with a box ticked outside the set the run first saw, and no tick of the agent's to account for it, is the page's doing (a handler, a late load): a value on the page is never left out of review, so the round goes back to the read and, past the cap, stops. (You change the page only under Take control, which starts the sets again.)
        if (f.kind === 'checkbox' && p && p.action !== 'check') {
          const seed = this.ticked[f.id];
          return seed !== undefined && !!f.chosen?.some((c) => !seed.includes(c));
        }
        // A react-select box (the reader gives a combobox `chosen` only then) the agent picked: what it shows is what the pick read back, else the page moved it.
        // A kept one (a held value you left) too: a page that moved it while it was asked goes round again, asked as it shows now.
        if (f.kind === 'combobox' && (p?.action === 'fill' || p?.action === 'keep')) return f.value !== p.value;
        if ((p?.action !== 'select' && p?.action !== 'check') || p.value === undefined) return false;
        // A group with a box ticked that neither it nor the agent had at the fill is the page's doing: fewer boxes (an exclusive "None") is not drift.
        const had = p.action === 'check' ? this.ticked[f.id] : undefined;
        return !f.chosen?.includes(p.value) || (had !== undefined && !!f.chosen?.some((x) => !had.includes(x)));
      });
    /**
     * What a read shows of every field, by question: its options, what is chosen or ticked (the raw read, defaults
     * included) and a Yes/No pair's pressed option. The page the user approved (or the agent filled) is this snapshot; any
     * difference in one taken later, a field gone or new included, means what is sent is not what was approved.
     */
    const snap = (read: PageRead) => JSON.stringify(read.fields.map((f) => [keyOf(f, read.fields), f.options, f.chosen ?? (aimOf(f, this.flagged) ? f.formValue : null), f.kind === 'buttons' ? f.value : null]));
    /** A field planned from an AI answer whose options are no longer the ones that answer was made for (a parent select swapped the list): answered again, never sent. */
    const staleAi = (read: PageRead, plans: FillPlan[]) => read.fields.some((f) => plans.some((p) => p === this.aiPlans[f.id]) && this.aiOpts[f.id] !== optsOf(f));
    /**
     * What review shows for a Yes/No pair is what the page shows: a pair whose pressed option is not its planned value is
     * not answered but not ready (tried again; twice is the user's turn), never shown or released as filled.
     */
    const shownPairs = (read: PageRead, plans: FillPlan[]): Pair[] =>
      read.fields.flatMap((f) => {
        const p = planOf(read, plans, f);
        if (!p || !(ACTS.has(p.action) || p.action === 'keep') || p.value === undefined) return [];
        return f.kind === 'buttons' ? [{ f, value: p.value, key: keyOf(f, read.fields) }] : [];
      });
    const notReadyOf = async ({ f, key }: Pair): Promise<'stop' | 'retry'> => {
      this.notReady[key] = (this.notReady[key] ?? 0) + 1;
      host.step({ kind: 'bad', text: `${f.label} was not ready` });
      if (this.notReady[key] >= 2) return 'stop';
      await sleep(this.t.actionMs, undefined, { signal: this.ac.signal });
      return 'retry';
    };
    const unshown = async (read: PageRead, plans: FillPlan[]): Promise<'stop' | 'retry' | null> => {
      const off = shownPairs(read, plans).find((x) => x.value !== x.f.value);
      return off ? notReadyOf(off) : null;
    };
    const stuck = () => {
      host.step({ kind: 'you', text: 'The form keeps changing' });
      this.set('waiting', { turn: 'stuck' });
    };
    for (;;) {
      this.ac.signal.throwIfAborted();
      let r = await this.read();
      // Text left typed in a react-select box (under Take control) hides a single box's value and is never sent: cleared, then read again.
      if (await this.untype(r.fields)) r = await this.read();
      const page = this.page as Page;
      this.formHost = new URL(r.url).host;
      // every page read before the first fill is checked; an aggregator's employer page appears only after the Apply click.
      if (!gate.firstFill) {
        const b = host.blocked(r.url);
        if (b !== null) {
          host.record({ appliedBefore: b.other });
          host.step({ kind: 'bad', text: 'Checked it against your applications' });
          // Only a "Did it go through?" says that job was applied to: the run closes unsent and the host queues it again, held until the answer.
          if (b.pending) return this.close('copy-pending');
          return this.set('stopped', { reason: 'applied-before' });
        }
      }
      if (r.formSeen && !this.landed) {
        this.landed = true;
        host.record({ landedUrl: r.url }); // the employer page a later run compares (appliedPosting)
      }
      this.stepOf = r.stepOf;
      if (r.wall) {
        this.wallStart ??= await (this.ctx as BrowserContext).cookies();
        host.step({ kind: 'you', text: WALL_TURN[r.wall].text });
        return this.set('waiting', { turn: WALL_TURN[r.wall].turn });
      }
      if (!r.formSeen && !gate.firstFill) {
        const apply = r.apply[0];
        if (apply && applyMisses < 2 && applyClicks < APPLY_CAP) {
          applyClicks++;
          if (!(await this.clickApply(r, apply))) applyMisses++;
          await this.settle();
          continue;
        }
        if (r.embedded) {
          host.step({ kind: 'you', text: 'The form is inside a frame the agent cannot read' });
          return this.set('waiting', { turn: 'stuck' });
        }
        if (!apply && !resettled) {
          resettled = true; // settle again once (a late redirect), then decide
          await this.settle();
          continue;
        }
        host.step({ kind: 'bad', text: 'Looked for an Apply button' });
        return this.set('stopped', { reason: 'no-apply' });
      }

      // E0: Greenhouse fills the form from the account on the first focus of a profile field: trigger it, and plan once the form is stable.
      if (!this.autofilled && (this.o.chipHosts ?? GREENHOUSE_HOSTS).includes(new URL(r.url).hostname)) {
        r = await this.autofill(page, r);
      }

      // A required file the agent cannot attach (not the resume, or no resume on file): the headless page has no file chooser, so the run stops.
      const prof = host.profile(); // one read per page: the file check, the rules, the AI and an essay draft all see it
      const job = host.job();
      if (await this.fileStopped(r.fields, prof)) return;
      await this.listOptions(r.fields);
      const plans = await this.resolve(r.fields, prof, job);
      if (!plans) return; // aborted while asking
      // I14: the AI call and a question wait take time; what the user typed meanwhile is theirs, kept and never filled.
      // A field that appeared meanwhile has no plan yet: the read after the fill sends it back for one.
      const fresh = await this.read();
      // Every planned field must still be there: one hidden meanwhile, a new document or URL (the user clicked a link)
      // or a new run page goes back to the read.
      if (this.page !== page || fresh.doc !== r.doc || fresh.url !== r.url || plans.some((p) => !fresh.fields.some((f) => f.id === p.fieldId))) {
        host.step({ kind: 'now', text: 'The page changed while the agent waited' });
        if (again()) continue;
        return stuck();
      }
      for (const f of fresh.fields) {
        const i = plans.findIndex((p) => p.fieldId === f.id);
        if (i >= 0 && theirs(f, this.flagged)) plans[i] = { fieldId: f.id, action: 'keep', value: f.value, source: 'typed' };
      }
      const filled = await this.fill(page, fresh.fields, plans, prof);
      if (filled === 'stop') return this.notReadyStop(fresh, plans);
      if (filled === 'retry') {
        await sleep(this.t.actionMs, undefined, { signal: this.ac.signal });
        continue;
      }
      // An upload still unanswered, or inside its quiet time, is waited for; the window beyond that is waited out only before the send (below).
      if (await this.fileStopped(fresh.fields, prof)) return;
      // A list the fill makes the page swap may land a moment later: wait it out before the read that checks the AI's answers against it.
      if (plans.some((p) => p === this.aiPlans[p.fieldId] && (p.action === 'select' || p.action === 'check'))) await this.settle();
      // A pick or a select the fill made can reveal a field (a conditional question) a moment later, whoever planned it: read only once the page is quiet.
      let after = await this.read();
      if (this.moved) after = await this.stable(after, QUIET_CAP_MS, QUIET_READS);
      if (unplanned(after, plans) || staleAi(after, plans) || offPlan(after, plans)) {
        if (again()) continue; // a fill revealed fields (a conditional question) or swapped a list: resolve or ask them before any release
        return stuck();
      }
      const before = await unshown(after, plans);
      if (before === 'stop') return this.notReadyStop(fresh, plans);
      if (before) {
        if (again()) continue;
        return stuck();
      }
      if (!after.forward) {
        host.step({ kind: 'you', text: "The agent can't find the button that goes on" });
        return this.set('waiting', { turn: 'stuck' });
      }
      this.list(fresh, plans, after.chips, after.fields);
      const fields = this.pageFields.map((x) => x.sent);
      const { stop, reviewAt } = this.policy;
      const { review: reason, carried } = needsReview({
        stop,
        reviewAt,
        forward: after.forward.names,
        carried: this.carried,
        sources: fields.map((f) => f.source),
        skipped: fresh.fields.some((f) => 'skip' in (this.answers[f.id] ?? {})),
        firstForEmployer: host.firstForEmployer(new URL(after.url).host),
        aimed: fields.some((f) => f.source === 'aimed'),
        unread: after.unread,
        forced: this.forcedReason,
      });
      if (reason) {
        // Names that disagree: the one that reads final is what the user is shown.
        const shown = after.forward.names.find((n) => !notFinal(n)) ?? after.forward.text;
        this.review = {
          page: this.pageNo,
          final: looksFinal(shown),
          reason,
          unread: after.unread,
          answered: fields.filter((f) => MARKED[f.source] === 'you answered').length,
          guessed: fields.filter((f) => MARKED[f.source] === 'check').length,
          fields,
          sentBefore: reviewAt === 'end' ? this.sent.slice(0, this.sentFrom) : [],
          ...(plans.some((p) => p.aimed && after.fields.some((f) => f.id === p.fieldId && f.required && !sends(f))) && { requiredBlank: true as const }),
        };
        host.step({ kind: 'you', text: `Waiting for your OK before ${shown}` });
        // The invariant holds for as long as review is shown: a pair that stops showing its planned option ends the review
        // (never released: the run goes back to the read).
        const rv = this.review;
        let off: Pair | null = null;
        void this.watchPairs(page, shownPairs(after, plans), () => this.review === rv).then((f) => {
          if (!f || this.review !== rv) return;
          off = f;
          this.resume?.();
        });
        await this.until('review');
        this.review = null;
        this.set('running');
        // A refusal that arrived while review was shown stops the run: the OK was for a file the page took.
        if (await this.fileStopped(after.fields, prof)) return;
        if (off) {
          host.step({ kind: 'now', text: 'The page changed while it waited for your OK' });
          if ((await notReadyOf(off)) === 'stop') return this.notReadyStop(fresh, plans);
          if (again()) continue; // the round cap bounds this loop too, whatever the page does
          return stuck();
        }
        // What was OK'd is this page as it was: a forward control or fields that changed meanwhile go back to the read.
        const now = await this.read();
        if (!now.forward || now.forward.id !== after.forward.id || snap(now) !== snap(after)) {
          host.step({ kind: 'now', text: 'The page changed while it waited for your OK' });
          if (again()) continue;
          return stuck();
        }
        const ok = await unshown(now, plans);
        if (ok === 'stop') return this.notReadyStop(fresh, plans);
        if (ok) {
          if (again()) continue;
          return stuck();
        }
        after = now;
      }
      // An upload is taken only provisionally until its window ends: the page may refuse it late (a failure after the quiet time).
      // Waited out here, just before the send (a review's OK has usually outlasted it, so it costs nothing then), never before review.
      if (await this.fileStopped(after.fields, prof, true)) return;
      const approved = snap(after);
      const out = await this.release(after, fields, async () => snap(await this.read()) !== approved || this.fileStop(after.fields, prof) !== undefined);
      if (out === 'again') {
        host.step({ kind: 'now', text: 'The page changed just before the send' });
        if (again()) continue;
        return stuck();
      }
      this.carried = carried; // only once this page releases: a review or a pass that went back to the read keeps the carried reason
      if (out !== 'go on') return;
      rounds = 0;
    }
  }

  /**
   * A page released on: a Yes/No question's records are keyed by its input name, which the next page may reuse, so they
   * are this page's only. Stamp-keyed records never collide (stamps are never reissued). A new document reached without a
   * release is the user's (the gate answers any other navigation after the first fill with a 204): read() clears a pair's
   * records there when its document or question changed, and hand-back clears an unpressed pair's records.
   */
  private newPage(): void {
    for (const r of [this.written, this.notReady, this.pairs]) for (const k of Object.keys(r)) if (k.startsWith('name:')) delete r[k];
  }

  /** readPage on the run page; a read that throws mid-navigation is tried again once after a settle. */
  private async read(live = false): Promise<PageRead> {
    const once = (formKnown = this.reachedByRelease) =>
      this.bounded(formKnown, live).catch(async (e: unknown) => {
        if (live) throw e;
        this.ac.signal.throwIfAborted();
        await this.settle();
        return this.bounded(formKnown, live);
      });
    let r = await once();
    this.nextId = r.nextId;
    // The same document the form was identified on stays the form (design §4 step 2), whatever a cold read says now.
    if (!r.formSeen && r.doc === this.formDoc) {
      r = await once(true);
      this.nextId = r.nextId;
    }
    if (r.formSeen) this.formDoc = r.doc;
    // A page that relabels a node stamps it anew (`was`: the id it had): what the agent wrote there is still the agent's, never the user's.
    for (const f of r.fields)
      if (f.was)
        for (const rec of [this.written, this.wroteWith, this.wroteSaved, this.ticked, this.listed] as Record<string, unknown>[]) if (rec[f.id] === undefined && rec[f.was] !== undefined) rec[f.id] = rec[f.was];
    for (const f of r.fields) if (this.listed[f.id] !== undefined) f.options = this.listed[f.id];
    // A Yes/No pair's writer is read by its key, not its stamp: a re-rendered pair the agent pressed is still the agent's.
    for (const f of r.fields) {
      if (f.kind !== 'buttons') continue;
      const k = keyOf(f, r.fields);
      // A name two pairs share has no name key: what was recorded under it is neither pair's (it would outlive them, and
      // come back to whichever pair is alone with the name next).
      if (f.name && !k.startsWith('name:')) for (const rec of [this.written, this.notReady, this.pairs]) delete rec[`name:${f.name}`];
      const was = this.pairs[k];
      // Another question (or document) under the name: what was recorded for the old one is not this one's.
      const same = was?.doc === r.doc && was.label === f.label;
      if (was && !same) {
        delete this.written[k];
        delete this.notReady[k];
      }
      f.userValue = f.value !== '' && f.value !== this.written[k] && f.value !== this.written[f.id];
      if (!k.startsWith('name:')) continue;
      // A page that rebuilds a pair stamps it anew: the answer and the AI's plan for its earlier stamp are the new one's.
      if (was && same) {
        const a = this.answers[was.id];
        if (a) this.answers[f.id] = a;
        const ai = this.aiPlans[was.id];
        if (ai) this.aiOpts[f.id] = this.aiOpts[was.id];
        if (ai) this.aiPlans[f.id] = { ...ai, fieldId: f.id, ...(ai.ask && { ask: { ...ai.ask, fieldId: f.id } }) };
      }
      this.pairs[k] = { id: f.id, doc: r.doc, label: f.label };
      this.pairKey[f.id] = { key: k, label: f.label };
    }
    // A page that re-renders a file input stamps it anew: what the user attached (and their input since) goes with the field, by its name and label in the same document.
    for (const f of r.fields) {
      const ident = fileIdent(f, r.fields);
      if (!ident) {
        delete this.fileAt[fileIdent(f, [f])]; // shown twice (or no name and label): the stamp kept for it may be either input's, so none carries over later
        continue;
      }
      const was = this.fileAt[ident];
      this.fileAt[ident] = { id: f.id, doc: r.doc };
      // A new input of a field whose input that held the user's file is gone (and was not re-keyed here): never claimed, never the agent's upload; `fileStop` stops on it if empty.
      const gone = (id: string) => this.mineOf[id]?.raw === ident && this.mineOf[id].doc === r.doc; // not `f` (below), and the identity reads once: the marked input is not here
      if (!was && !this.mine.has(f.id) && [...this.mine.keys()].some(gone)) this.touched.add(f.id);
      if (!was || was.id === f.id || was.doc !== r.doc) continue;
      // The site's answer to the file goes with the mark: a refused file never reads as held. An input with a window of its own keeps its own marks.
      if (this.uploads?.rekey(was.id, f.id) === false) continue;
      const name = this.mine.get(was.id);
      if (name !== undefined) this.mine.set(f.id, name);
      if (this.mineOf[was.id]) this.mineOf[f.id] = this.mineOf[was.id];
      delete this.mineOf[was.id];
      if (this.touched.has(was.id)) this.touched.add(f.id);
      this.mine.delete(was.id);
      this.touched.delete(was.id);
    }
    // A file the user attached stays theirs when the page emptied its input after its own upload, unless they gave input
    // since: then the empty input may be their Remove, it stays empty here and `fileStop` stops on it (no upload over it, no claim).
    // ponytail: any input but a scroll counts, so a click elsewhere also asks again (the safe side); upgrade path: read the page's own file chip.
    for (const f of r.fields) {
      if (f.kind !== 'file' || f.value !== '') continue;
      const k = keyOf(f, r.fields);
      const name = this.mine.get(k);
      if (name !== undefined && !this.touched.has(k)) Object.assign(f, { value: name, userValue: true });
    }
    // The form moved to another step (none of the earlier step's other fields remain, by name or by label, whoever moved it: the run's click, the user's Next, the page itself): a file set on the step before is not expected here.
    const others = (x: PageRead | null) => new Set((x?.fields ?? []).filter((f) => f.kind !== 'file').flatMap((f) => [f.name ? `n:${f.name}` : '', unmarked(f.label) ? `l:${unmarked(f.label)}` : ''].filter(Boolean)));
    const [was, now] = [others(this.latest), others(r)];
    if (r.formSeen && this.latest?.doc === r.doc && was.size > 0 && now.size > 0 && ![...now].some((k) => was.has(k))) this.setInto = {};
    // A file field a file was set into, shown in this document and this step before, and not shown now (its input became a progress bar, no chip): never silently absent from the review.
    const shown = new Set(r.fields.map((f) => fileIdent(f, [f])));
    const chipped = new Set(r.chips.map((c) => unmarked(c.label)));
    const lost = Object.entries(this.setInto).filter(([ident, w]) => w.doc === r.doc && r.formSeen && JSON.stringify(w.stepOf) === JSON.stringify(r.stepOf) && !shown.has(ident) && !chipped.has(unmarked(w.label)) && !r.unread.includes(w.label));
    if (lost.length) r = { ...r, unread: [...r.unread, ...lost.map(([, w]) => w.label)] };
    this.latest = r;
    return r;
  }

  /**
   * Focuses the first-name field (Greenhouse fills the form on the first focus of a profile field), waits up to 5 s for the signed-in check's answer
   * (one may already be recorded: the site asks at load too, and then fills with no new request), and after a 200 waits up to 3 s for the form to
   * change (a fill), then until two reads 300 ms apart match (5 s cap). Returns the last read; 401, or no answer: the read it was given.
   */
  private async autofill(page: Page, r: PageRead): Promise<PageRead> {
    const first = r.fields.find((f) => f.kind === 'text' && /^first name/i.test(f.label));
    if (!first) return r;
    this.autofilled = true;
    const t0 = Date.now();
    // One line per page, whichever way the wait ends: whether the site said signed in, whether the form changed, how long it waited.
    const done = (out: PageRead, changed: boolean): PageRead => {
      const signedIn = this.selfStatus === 200 ? true : this.selfStatus === 401 ? false : 'unknown';
      this.log.log({ event: 'greenhouse-autofill', signedIn, changed, waitedMs: Date.now() - t0 });
      return out;
    };
    const was = look(r);
    await page.locator(`[data-jh-f="${first.id}"]`).focus({ timeout: this.t.actionMs }).catch(() => undefined);
    for (const end = Date.now() + SELF_WAIT_MS; this.selfStatus === null && Date.now() < end; ) await sleep(100, undefined, { signal: this.ac.signal });
    if (this.selfStatus !== 200) return done(r, false);
    let now = was;
    for (const end = Date.now() + SELF_FILL_MS; now === was && Date.now() < end; ) {
      await sleep(SELF_STABLE_MS, undefined, { signal: this.ac.signal });
      r = await this.read();
      now = look(r);
    }
    if (now !== was) r = await this.stable(r, SELF_CAP_MS, 1);
    return done(r, look(r) !== was);
  }

  /** `r`, or the first read after it that matches the read before it `same` times in a row (reads SELF_STABLE_MS apart), within `capMs`: the cap's last read is returned either way. */
  private async stable(r: PageRead, capMs: number, same: number): Promise<PageRead> {
    let before = look(r);
    for (let n = 0, end = Date.now() + capMs; n < same && Date.now() < end; ) {
      await sleep(SELF_STABLE_MS, undefined, { signal: this.ac.signal });
      r = await this.read();
      const now = look(r);
      n = now === before ? n + 1 : 0;
      before = now;
    }
    return r;
  }

  /** One readPage on the run page: a busy page does not answer, so the read fails after READ_MS, and Stop ends the wait at once. */
  private async bounded(formKnown: boolean, live = false): Promise<Awaited<ReturnType<typeof readPage>>> {
    const p = readPage(this.page as Page, { formKnown, written: this.written, nextId: this.nextId, chipHosts: this.o.chipHosts });
    p.catch(() => undefined);
    // `live`: a read the user's control does not abort (it stamps a field the page made since the agent's last read).
    if (!(await (live ? within(p, READ_MS) : this.abortable(within(p, READ_MS))))) throw new Error('The page did not answer');
    return p;
  }

  /** Load, then until settleMs pass with no main-frame navigation, all within settleCapMs; Stop ends it. */
  private async settle(): Promise<void> {
    const page = this.page as Page;
    const deadline = Date.now() + this.t.settleCapMs;
    const left = () => Math.max(1, deadline - Date.now()); // never 0: Playwright reads 0 as no timeout
    const load = (p: Page) => this.abortable(p.waitForLoadState('load', { timeout: left() })).catch((e) => {
      if (this.ac.signal.aborted) throw e;
    });
    await load(page);
    let last = Date.now();
    const onNav = (f: Frame) => f === page.mainFrame() && (last = Date.now());
    page.on('framenavigated', onNav);
    try {
      while (Date.now() - last < this.t.settleMs && Date.now() < deadline && this.page === page) await sleep(100, undefined, { signal: this.ac.signal });
    } finally {
      page.off('framenavigated', onNav);
    }
    if (this.page && Date.now() < deadline) await load(this.page);
  }

  /** `p`, or the run's abort reason as soon as Stop or close aborts the run (`p` keeps running). */
  private abortable<T>(p: Promise<T>): Promise<T> {
    return untilAborted(p, this.ac.signal);
  }

  /** Clicks Apply in a navigation window; true when a new document, URL, popup or form appeared within APPLY_WAIT_MS. */
  private async clickApply(r: PageRead, apply: { id: string; text: string }): Promise<boolean> {
    const page = this.page as Page;
    const close = this.o.gate.openNav();
    try {
      await page.click(control(apply.id), { timeout: this.t.actionMs, signal: this.ac.signal });
      this.o.host.step({ kind: 'ok', text: `Clicked ${apply.text}` });
      const deadline = this.now() + APPLY_WAIT_MS;
      while (this.now() < deadline) {
        if (this.page !== page || page.url() !== r.url) return true;
        const n = await this.bounded(false).catch(() => null);
        this.ac.signal.throwIfAborted();
        if (n) this.nextId = n.nextId;
        if (n && (n.doc !== r.doc || n.formSeen)) return true;
        await sleep(250, undefined, { signal: this.ac.signal });
      }
      return false;
    } catch (e) {
      if (this.ac.signal.aborted) throw e;
      return false; // the click did not land in 1 s: a miss
    } finally {
      close();
    }
  }

  /**
   * Opens each empty react-select box whose read gave no options (a type-to-search box, or a page the helper cannot read)
   * and not yet listed, once per stamp, and puts them on its field: it is then asked as a choice and answered with one of
   * them. A list not read to its end is not kept (read again next round); an abort ends the step.
   */
  private async listOptions(fields: Field[]): Promise<void> {
    const page = this.page as Page;
    for (const f of fields) {
      if (f.kind !== 'combobox' || f.chosen === undefined || f.value !== '' || f.options.length > 0 || this.listed[f.id] !== undefined) continue;
      this.o.host.step({ kind: 'now', text: 'drop-down options not readable from the page; opening it', sub: unmarked(f.label) });
      const opts = await rsList(page.locator(field(f.id)).first(), { timeout: this.t.actionMs, signal: this.ac.signal }).catch((e: unknown) => {
        this.ac.signal.throwIfAborted();
        this.o.host.step({ kind: 'bad', text: `${unmarked(f.label)}: its options could not be read`, sub: e instanceof Error ? e.message.split('\n')[0] : undefined });
        return null;
      });
      if (opts) f.options = this.listed[f.id] = opts;
    }
  }

  /** Clears the text typed in each react-select box (clearTyped); whether there was any. */
  private async untype(fields: Field[]): Promise<boolean> {
    let any = false;
    for (const f of fields)
      if (f.kind === 'combobox' && f.chosen !== undefined) any = (await clearTyped((this.page as Page).locator(field(f.id)).first(), { timeout: this.t.actionMs, signal: this.ac.signal }, false)) || any;
    return any;
  }

  /** Rules, then the AI for what is left; every question asked and answered. Null when aborted. */
  private async resolve(fields: Field[], prof: ReturnType<RunHost['profile']>, job: RunJob): Promise<FillPlan[] | null> {
    const { host } = this.o;
    const ctx = (): ResolveCtx => ({ details: prof.details, resumeName: prof.resumeName, saved: host.saved(), answers: this.answers, controlled: this.tookControl > 0, flagged: this.flagged, today: localDay(new Date(this.now())) });
    // What each field's note says the page shows, recorded where the note is made (the context string is never parsed back).
    const noted: Record<string, string> = {};
    // An option field that holds what the agent wrote (carried over a relabel, or written before the page moved it) is never
    // skipped, by the AI or by you: the page would send that value unreviewed. The page's value is asked about until answered.
    const heldAsk = (f: Field | undefined, p: FillPlan): FillPlan => {
      // What the page holds is read raw (`chosen`): `value` reads a default option as empty. A select's placeholder is no answer.
      const held = (f?.chosen ?? []).filter((c) => c !== '' && c !== f?.placeholder);
      if (!f || !held.length || this.written[f.id] === undefined) return p;
      const shows = held.join(', ');
      // Any question about it (the AI's, or one asked again after an answer that is no option) says what the page shows.
      // An ask already showing another person's section (its context is the section) keeps it under the note.
      const note = (q: FillPlan): FillPlan => (q.ask ? (noted[f.id] = shows, { ...q, ask: { ...q.ask, context: `${HELD_TEXT}${shows}${q.ask.context ? `\n${q.ask.context}` : ''}` } }) : q);
      if (p.action === 'ask' && p.ask && (p.ask.context === null || (f.section && p.ask.context === f.section)) && p.ask.kind !== 'essay') return note(p);
      if (p.action !== 'skip') return p;
      // Skipped while asked with this very value ("leave it blank"): the page's value is kept, reviewed with the source the
      // agent wrote it with. `heldShown` is set only from the questions shown, at the wait (an aborted wait clears it), so a
      // skip given to any other question never keeps it.
      const a = this.answers[f.id];
      // A field since turned aimed at an AI is listed as that, whatever filled it.
      if (a && 'skip' in a && this.heldShown[f.id] === shows) return { fieldId: f.id, action: 'keep', value: shows, source: p.aimed ? 'aimed' : (this.wroteWith[f.id] ?? 'guess'), ...(!p.aimed && this.wroteSaved[f.id] !== undefined && this.written[f.id] === shows && { savedId: this.wroteSaved[f.id] }) };
      return note(ask(f, 'required', null, p.aimed ? (p.source === 'aimed' ? 'trap' : 'ai-use') : undefined));
    };
    const ruled = resolveRules(fields, ctx());
    const { leftover } = ruled;
    const plans = ruled.plans.map((p) => heldAsk(fields.find((f) => f.id === p.fieldId), p));
    // The boxes a group has ticked when the run first sees it, before any fill: the page's own, never the agent's to absorb later.
    for (const f of fields) if (f.kind === 'checkbox' && f.chosen && this.ticked[f.id] === undefined) this.ticked[f.id] = f.chosen;
    // An error or timeout in an AI call leaves that call's fields asked.
    // aiOpts is set exactly when aiPlans is: an entry made for other options (or none) is made again.
    const unmapped = leftover.filter((f) => this.aiOpts[f.id] !== optsOf(f));
    if (unmapped.length) {
      const mapped = await mapLeftover(unmapped, ctx(), { models: this.o.models, job: jobRef(job), resume: prof.resumeText, signal: this.ac.signal, log: (event) => this.log.log(event), held: heldCount(fields) });
      for (const p of mapped) this.aiPlans[p.fieldId] = p;
      for (const f of unmapped) if (mapped.some((p) => p.fieldId === f.id && (p.aimed || p.ask?.aim))) this.flagged.add(aimText(f));
      for (const f of unmapped) this.aiOpts[f.id] = optsOf(f);
    }
    plans.push(...leftover.map((f) => heldAsk(f, this.aiPlans[f.id])));
    const aims = fields.map((f) => aimOf(f));
    if (aims.some(Boolean)) this.log.log({ event: 'aimed', traps: aims.filter((a) => a === 'trap').length, aiUse: aims.filter((a) => a === 'ai-use').length });
    const byId = new Map(fields.map((f, i) => [f.id, i]));
    plans.sort((a, b) => (byId.get(a.fieldId) ?? 0) - (byId.get(b.fieldId) ?? 0));
    const reresolve = () => {
      for (const [i, p] of plans.entries()) {
        const f = fields[byId.get(p.fieldId) ?? 0];
        if (p.action === 'ask') plans[i] = heldAsk(f, resolveRules([f], ctx()).plans[0] ?? p);
      }
    };
    // Essays are answered inline: each draft (one AI call of several seconds, run together under one step) made with no
    // MCP server attached that fits is written into the form as `drafted`, reviewed as a check. A draft made with any
    // server attached is never filled by the agent (Ashby would autosave it, and `never` would submit it): it is asked,
    // with the draft in its box, and typed into the form only once you use it. An essay whose draft failed is asked, empty.
    const essays = plans.filter((p) => p.action === 'ask' && p.ask?.reason === 'essay' && !p.ask.aim).map((p) => p.ask as Question);
    const maxOf = (q: Question) => fields[byId.get(q.fieldId) ?? -1]?.maxLength;
    /** An essay not filled: past its field's maxlength (asked with its draft and the limit, never cut by the page), or drafted with an MCP server attached. */
    const over = new Map<string, { draft?: string; context?: string; lookups: number; folders: string[] }>();
    if (essays.length) {
      host.step({ kind: 'now', text: `Drafting ${essays.length === 1 ? '1 answer' : `${essays.length} answers`}`, sub: essays.map((q) => q.label).join(', ') });
      await Promise.all(
        essays.map(async (q) => {
          const max = maxOf(q);
          const { text: d, lookups, folders, serversAttached, aimed } = await this.draft(q.label, prof.resumeText, job, null, max);
          // The model says the question itself speaks to an AI: its draft is gone, and the rules give the field the trap outcome.
          if (aimed) return void this.flagged.add(aimText(fields[byId.get(q.fieldId) ?? 0]));
          // A draft over the field's maxlength would be cut by the page; one made with any MCP server attached (Reports or a custom one, unredacted) must be checked first:
          // both are asked with the draft in its box (and its report lookups) instead of filled.
          const fits = !max || Array.from(d ?? '').length <= max;
          if (d?.trim() && fits && lookups === 0 && !serversAttached) this.answers[q.fieldId] = { value: d, source: 'drafted' };
          else if (d?.trim() && fits) over.set(q.fieldId, { draft: d, lookups, folders });
          else if (d?.trim()) over.set(q.fieldId, { draft: d, context: `${OVER_MAX} ${max} characters; this draft has ${Array.from(d).length}. Shorten it.`, lookups, folders });
          else if (lookups > 0) over.set(q.fieldId, { lookups, folders }); // blank or failed after lookups: asked with an empty box, the lookups still shown
        }),
      );
      reresolve();
      for (const p of plans) {
        const o = p.action === 'ask' && p.ask ? over.get(p.fieldId) : undefined;
        if (o && p.ask) Object.assign(p.ask, o);
      }
    }
    for (;;) {
      const asks = plans.filter((p) => p.action === 'ask').map((p) => p.ask as Question);
      if (!asks.length) return plans;
      this.questions = asks;
      // What each held question shows, as shown now (never at plan time: an essay's re-resolve runs before the wait).
      for (const q of asks) {
        if (q.context?.startsWith(HELD_TEXT) && noted[q.fieldId] !== undefined) this.heldShown[q.fieldId] = noted[q.fieldId];
        else delete this.heldShown[q.fieldId];
      }
      host.step({ kind: 'ask', text: `Asked ${asks.length === 1 ? '1 question' : `${asks.length} questions`}`, sub: asks.map((q) => q.label).join(', ') });
      // A wait ended by Take control, Stop or close drops the held questions unanswered: a later skip is of another question, never of them.
      await this.until('waiting', { turn: 'question' }).catch((e: unknown) => {
        this.heldShown = {};
        throw e;
      });
      this.set('running');
      // Each answered field is resolved again; an answer that is no option of it is asked again.
      reresolve();
    }
  }

  /** One essay draft (`mine`: your edit, rewritten; `max`: the field's maxlength, told to the model): the text (null on an error or timeout), the report lookups it made, the folders it read, and whether any MCP server was attached to the call (the ask-or-fill gate: a server's instructions reach the model with no tool call). Logs counts only. */
  private async draft(question: string, resume: string | null, job: RunJob, mine: string | null = null, max?: number): Promise<{ text: string | null; lookups: number; folders: string[]; serversAttached: boolean; aimed: boolean }> {
    const prompt = prompts.applyEssay({ question, job: { ...jobRef(job), description: job.description }, resume, mine, max, calls: this.o.host.profile().toolCalls });
    const t0 = Date.now();
    let error: string | null = null;
    const out = await runTask(this.o.models, 'applyEssay', prompt, ApplyEssayOutput, this.ac.signal).catch((e: unknown) => {
      error = e instanceof Error ? e.name : 'unknown';
      return null;
    });
    const mcp = (out?.toolCalls ?? []).filter((c) => c.name.startsWith('mcp__reports__'));
    const folders = foldersOf(mcp.flatMap((c) => [...(c.path ? [c.path] : []), ...(c.resultPaths ?? [])]), this.o.host.include());
    const aimed = out?.output.aimedAtAi === true;
    this.log.log({ event: 'draft', lookups: mcp.length, ms: Date.now() - t0, costUsd: out?.costUsd ?? null, error, flagged: aimed ? 1 : 0 });
    this.ac.signal.throwIfAborted();
    return { text: aimed ? null : (out?.output.text ?? null), lookups: mcp.length, folders, serversAttached: out?.mcpAttached ?? false, aimed };
  }

  /** A file field the run cannot go past: one whose upload the page refused, one the user attached that reads empty after their input (`touched`), a required one the agent has no file for, or the resume's when the saved file cannot be read. */
  private fileStop(fields: Field[], prof: ReturnType<RunHost['profile']>): Field | undefined {
    const slot = resumeSlot(fields, prof.resumeName);
    return fields.find((f) => f.kind === 'file' && (this.uploads?.refusedOf(keyOf(f, fields)) !== undefined || (f.value === '' && this.touched.has(keyOf(f, fields))) || (f.required && !f.userValue && f.id !== slot) || (f.id === slot && !prof.resume)));
  }

  /** Stops the run on the field `fileStop` names (after any upload still unanswered is); true when it stopped. */
  private async fileStopped(fields: Field[], prof: ReturnType<RunHost['profile']>, windowEnd = false): Promise<boolean> {
    const { gate, host } = this.o;
    if (windowEnd) await this.uploads?.windowEnd(this.ac.signal);
    for (const f of fields) {
      const k = keyOf(f, fields);
      if (f.kind === 'file' && this.uploads?.inFlight(k)) await this.uploads.settle(k, this.ac.signal);
    }
    const file = this.fileStop(fields, prof);
    if (!file) return false;
    const reason = this.uploads?.refusedOf(keyOf(file, fields));
    const resume = file.id === resumeSlot(fields, prof.resumeName);
    host.step({
      kind: 'bad',
      text:
        reason === undefined && file.value === '' && this.touched.has(keyOf(file, fields))
          ? `${unmarked(file.label)} no longer shows your file. Attach it again${resume ? ', or use your saved resume' : ''}. ${applyCopy.notSent(gate.firstFill)}`
          : reason === undefined && resume && !prof.resume
          ? `Your saved resume is missing. ${applyCopy.notSent(gate.firstFill)}`
          : reason === undefined
          ? `This form asks for a file the agent can't attach: ${unmarked(file.label)}. ${applyCopy.notSent(gate.firstFill)} Open the post in your browser to finish.`
          : `${unmarked(file.label)} needs a file. The page did not take it (${reason}). ${applyCopy.notSent(gate.firstFill)}`,
    });
    this.set('stopped', { reason: 'needs-file' });
    // A stop on the user's file keeps its mark (`mine`, `touched`): Try again, or Take control and hand back, stops on it again until they attach.
    this.stopAsk = { key: keyOf(file, fields), label: unmarked(file.label), resume, from: 'stop', seq: ++this.askSeq, id: file.id, origin: new URL((this.page as Page).url()).origin, ident: fileIdent(file, fields), doc: this.latest?.doc ?? '', raw: fileIdent(file, [file]) };
    return true;
  }

  /**
   * Fills each plan in DOM order: an instant visible/enabled check, then one action bounded by actionMs. A field not
   * ready is tried again next step ('retry'); not ready twice is the user's turn ('stop').
   */
  private async fill(page: Page, fields: Field[], plans: FillPlan[], prof: ReturnType<RunHost['profile']>): Promise<'ok' | 'retry' | 'stop'> {
    const { gate, host } = this.o;
    let missed = false;
    let n = 0;
    this.moved = false;
    for (const [i, p] of plans.entries()) {
      // A value the user typed is a filled value too: a send carrying it counts for I12.
      if (p.action === 'keep' && p.value) gate.addFilled(p.value);
      const f = fields.find((x) => x.id === p.fieldId);
      if (!ACTS.has(p.action) || p.value === undefined || !f) continue;
      const jar = gate.firstFill ? null : await (this.ctx as BrowserContext).cookies();
      this.ac.signal.throwIfAborted(); // after the await: Take control meanwhile means no fill
      if (jar) {
        gate.markFirstFill();
        this.atFirstFill = jar;
        host.record({ filled: true }); // "not submitted" from here, whenever the run ends
      }
      // A typeahead counts what it picked, never what it typed: the read-back is the value, once it is set.
      const picks = f.kind === 'combobox' && p.action === 'fill';
      if (p.action !== 'upload' && !picks) gate.addFilled(p.value);
      const k = keyOf(f, fields);
      if (p.action === 'upload' && this.touched.has(k)) continue; // the user's file the page may no longer show: never the agent's upload over it (`fileStop` stops on it first)
      // A typeahead the agent already picked for this same plan value is set: picking again could miss and wipe it.
      // (A box someone else changed reads as the user's and is planned as keep before this; an emptied box is picked
      // again; a changed answer is picked again.)
      const asked = p.value;
      // A react-select box reads as the agent's whatever it shows: it is set only while it shows what the pick read back.
      // A react-select box picked without its listed options (async: an overlap of the typed text) that does not read back
      // exactly as planned is a guess: reviewed under every policy (needsReview), on this round and every later one.
      const loose = (got: string) => f.chosen !== undefined && this.listed[f.id]?.length === 0 && matchOption([got], asked)?.loose !== false;
      if (picks && f.value !== '' && asked === this.pickedFor[k] && (f.chosen === undefined || f.value === this.written[k])) {
        gate.addFilled(f.value);
        plans[i] = loose(f.value) ? { ...withoutSaved(p), value: f.value, source: 'loose' } : { ...p, value: f.value }; // a different option than the saved answer's: not a use of it
        continue;
      }
      // A select that already reads what the agent wrote for this plan is not selected again (its change event would run the page's handlers again: a dependent list swapped, an autosave).
      if (p.action === 'select' && f.chosen?.length === 1 && f.chosen[0] === p.value && this.written[k] === p.value) continue;
      const got = await this.act(page, f, p, k, prof);
      if (got !== null) {
        if (picks) {
          gate.addFilled(got);
          plans[i] = loose(got) ? { ...withoutSaved(p), value: got, source: 'loose' } : { ...p, value: got }; // replaced, never mutated: the plan object is cached in aiPlans
          this.pickedFor[k] = asked;
        }
        this.written[k] = got;
        if (plans[i].source) this.wroteWith[k] = plans[i].source; // the plan as filled: a pick by overlap stays `loose`
        if (plans[i].savedId !== undefined) this.wroteSaved[k] = plans[i].savedId!;
        else delete this.wroteSaved[k];
        if (p.action === 'check' && f.kind === 'checkbox') this.ticked[f.id] = [...new Set([...(this.ticked[f.id] ?? f.chosen ?? []), p.value])];
        n++;
        if (picks || p.action === 'select' || p.action === 'check') this.moved = true; // an option was taken: the page may now show more
        continue;
      }
      if (p.action === 'upload' && this.uploads?.refusedOf(k) !== undefined) continue; // the page refused it (act said so): not a field that was not ready
      this.notReady[k] = (this.notReady[k] ?? 0) + 1;
      host.step({ kind: 'bad', text: `${f.label} was not ready` });
      if (this.notReady[k] >= 2) return 'stop';
      missed = true;
    }
    if (n) host.step({ kind: 'ok', text: `Filled ${n === 1 ? '1 field' : `${n} fields`}` });
    return missed ? 'retry' : 'ok';
  }

  /** Puts the plan's value into the page: the value set (a typeahead's is the option it picked), or null when not ready. */
  private async act(page: Page, f: Field, p: FillPlan, key: string, prof: ReturnType<RunHost['profile']>): Promise<string | null> {
    const value = p.value as string;
    let loc = page.locator(field(f.id));
    if (p.action === 'check') {
      // The group's input whose option is the value: the read's options are in the stamped elements' order.
      const i = f.options.indexOf(value);
      if (i < 0) return null;
      loc = loc.nth(i);
    } else loc = loc.first();
    try {
      const shown = p.action === 'upload' || p.action === 'check' || (await loc.isVisible());
      if (!shown || !(await loc.isEnabled())) return null;
      // The run's signal cancels the in-flight action (I2): Take control or Stop never lets it land later.
      const o = { timeout: this.t.actionMs, signal: this.ac.signal };
      if (f.kind === 'combobox' && p.action === 'fill') {
        // A react-select box (the reader gives a combobox `chosen` only then): exact when its options were listed.
        const rs = f.chosen !== undefined;
        // Exact unless the box is known async (listed []): an unlisted box (still loading) takes only an exact option too.
        // The source is recorded with the read-back (fill): a pick cut short keeps the fallback, `guess`.
        const wrote = (x: string) => (this.written[key] = x);
        const { got, seen, why } = rs ? await rsPick(loc, f.id, value, o, this.listed[f.id]?.length !== 0, { mine: this.written[key], wrote }) : await pick(loc, value, o);
        if (got === null) {
          const label = unmarked(f.label);
          // A secret is never written into a step either.
          const said = (v: string | undefined) => (isSecret(f) ? HIDDEN : v);
          const text =
            why === 'unsettled'
              ? `${label}: the options kept changing for "${said(value)}"`
              : why === 'not-taken'
                ? `${label}: picked "${said(optionFor(seen, value) ?? undefined)}" but the page did not take it`
                : `${label}: no option for "${said(value)}" (options: ${seen.join(', ') || 'none'})`;
          this.o.host.step({ kind: 'bad', text });
          return null;
        }
        // The box's own value, not the option's cleaned text: the next read compares it with what the agent wrote.
        return rs ? got : await loc.inputValue(o);
      }
      if (p.action === 'fill') await loc.fill(value, o);
      else if (p.action === 'select') await loc.selectOption({ label: value }, o);
      else if (p.action === 'check') await (f.kind === 'buttons' ? this.press(loc, key, value, o) : loc.check(o));
      else {
        const up = this.uploads as UploadTracker;
        up.open(key);
        if (fileIdent(f, [f])) this.setInto[fileIdent(f, [f])] = { label: f.label, doc: this.latest?.doc ?? '', stepOf: this.latest?.stepOf ?? null, resume: true };
        await loc.setInputFiles(prof.resume as ResumeFile, o); // `value` is its name; `fileStopped` stops before an upload `prof` has no file for
        const taken = await up.settle(key, this.ac.signal);
        if (taken !== 'taken') {
          this.o.host.step({ kind: 'bad', text: `${unmarked(f.label)}: the page did not take the file (${taken.refused})` });
          return null;
        }
        this.log.log({ event: 'resume-source', source: prof.resumeSource });
      }
      return value;
    } catch {
      this.ac.signal.throwIfAborted();
      return null;
    }
  }

  /**
   * While `on()`, checks every actionMs that each pair shows exactly its planned option pressed; resolves with the first
   * that does not (a check that fails counts as not shown), or null once `on()` ends. A Stop or Take control ends it.
   */
  private async watchPairs(page: Page, pairs: Pair[], on: () => boolean): Promise<Pair | null> {
    // ponytail: a poll at actionMs, not a page-side observer; a flip shows in review for up to actionMs.
    // Upgrade path: a MutationObserver on aria-pressed exposed to the runner, if that window ever matters.
    const signal = this.ac.signal;
    while (pairs.length && on()) {
      if (!(await sleep(this.t.actionMs, true, { signal }).catch(() => false))) return null;
      for (const x of pairs) {
        const i = x.f.options.indexOf(x.value);
        // The pair is found by its key on each check (a re-render replaces the stamped buttons): its input's name, else its stamp.
        const name = x.key === x.f.id ? null : x.f.name;
        const ok = await pairPressed(page, { name, id: x.f.id })
          .then((on) => on.length > i && on.every((p, j) => p === (j === i)))
          .catch(() => false);
        if (!ok) return x;
      }
    }
    return null;
  }

  /**
   * Presses a Yes/No button and waits (within actionMs) for the page to show it pressed; a timeout throws into act's
   * catch. A pair already pressed is not clicked (this only matters when the page presses the button itself between the
   * read and the click). A click that reached the button (its marker says so) is recorded as
   * written, so a press the page shows late is read back as the agent's (planned again, not kept as typed), and the retry
   * only waits for it. A click that never reached the button is not recorded, so the retry clicks again.
   */
  private async press(loc: Locator, key: string, value: string, o: { timeout: number; signal: AbortSignal }): Promise<true> {
    if ((await loc.getAttribute('aria-pressed', o)) === 'true') return true;
    if (this.written[key] !== value) {
      type Marked = HTMLElement & { jhClicked?: boolean; jhOff?: () => void };
      // A marker says whether the click reached the button, whether click() returned or threw. It listens on window in
      // the capture phase, which runs before any page listener on document or below could stop the event.
      await loc.evaluate((b: Marked) => {
        const on = (e: Event) => e.composedPath().includes(b) && (b.jhClicked = true);
        b.jhClicked = false;
        b.jhOff = () => window.removeEventListener('click', on, true);
        window.addEventListener('click', on, true);
      }, undefined, o);
      const failed = await loc.click(o).then(() => null, (e: unknown) => e);
      // Only a marker read as false is a click that never landed (tried again). True, or unknown (the read failed, or a
      // button we never armed), counts as landed: on a toggling page a second click would un-press it.
      const landed = await loc.evaluate((b: Marked) => (b.jhOff?.(), b.jhClicked !== false), undefined, { timeout: o.timeout }).catch(() => true);
      if (landed) this.written[key] = value;
      if (failed) throw failed;
    }
    await loc.and(loc.page().locator('[aria-pressed=true]')).waitFor({ state: 'attached', ...o });
    return true;
  }

  /** The source of an input-less chip: the resume slot's is the resume file, any other file the run set or the user attached is theirs ('asked'). A chip the run set nothing into is the site's own ('profile'), the resume only when its label says so. */
  private chipSource(label: string): FieldSource {
    const w = Object.values(this.setInto).find((x) => unmarked(x.label) === unmarked(label));
    if (w) return w.resume ? 'resume-file' : 'asked';
    return /resume|\bcv\b/i.test(label) ? 'resume-file' : 'profile'; // a chip the run set nothing into is the site's own
  }

  /**
   * The user's turn at a field that was not ready twice: the page's list keeps what the agent filled or kept, never the
   * not-ready field's plan or a plan fill never reached, so a send the user then makes records those fields (backlog 36).
   * A filled field is listed as it was written, whatever the plan now says, and not at all once the page emptied it.
   */
  private async notReadyStop(read: PageRead, plans: FillPlan[]): Promise<void> {
    const { fields } = read;
    // The page as it is at the stop; one that does not answer leaves the read the fill worked from.
    const now = await this.read().catch(() => read);
    this.ac.signal.throwIfAborted();
    const emptied = (id: string) => {
      const f = now.fields.find((x) => x.id === id || x.was === id);
      // An option field is read raw (`chosen`): `value` reads a default option as empty. A page may empty a file input whose file it took.
      if (!f || f.kind === 'file') return false;
      return f.chosen ? !f.chosen.some((c) => c !== '' && c !== f.placeholder) : f.value === '';
    };
    const listed = plans.flatMap((p): FillPlan[] => {
      const f = fields.find((x) => x.id === p.fieldId);
      const k = f && keyOf(f, fields);
      if (!k || (this.notReady[k] ?? 0) >= 2) return [];
      if (p.action === 'keep') return [p];
      if (p.aimed) return [p]; // listed with what the page holds now (`now.fields` below)
      const wrote = this.written[k];
      if (wrote === undefined || !ACTS.has(p.action) || emptied(f.id)) return [];
      if (wrote === p.value) return [p];
      return [{ ...withoutSaved(p), value: wrote, source: this.wroteWith[k] ?? 'guess', ...(this.wroteSaved[k] !== undefined && { savedId: this.wroteSaved[k] }) }];
    });
    this.list(read, listed, now.chips, now.fields);
    this.set('waiting', { turn: 'not-ready' });
  }

  /**
   * Whether `read` still shows the page `pageFields` was made on: the same URL path, and every field (or chip) label of that
   * page still there. One shared field is not enough: steps at one URL may all show it, and replacing would lose the rest.
   * ponytail: a page that drops or relabels one field after a release that did not move on is listed twice (the safe side:
   * never a field lost). Upgrade path: replace field by field.
   */
  private samePage(read: PageRead): boolean {
    const on = this.listedOn;
    if (!on || new URL(on.url).pathname !== new URL(read.url).pathname) return false;
    const labels = (r: PageRead) => [...r.fields, ...r.chips].map((x) => unmarked(x.label));
    const now = labels(read);
    return labels(on).every((l) => now.includes(l));
  }

  /** Makes `pageFields` from the plans, and from each input-less chip: a group the page turned into one has no field to read, and the chip's file is what it will send (unless the agent's own upload is listed already). */
  private list(read: PageRead, plans: FillPlan[], chips: PageRead['chips'], latest = read.fields): void {
    if (!this.samePage(read)) this.sentFrom = this.sent.length;
    this.listedOn = read;
    const pairs = this.sentPairs(read.fields, plans, latest);
    const mine = (c: { name: string }) => pairs.some((x) => x.sent.source === 'resume-file' && x.sent.value === c.name);
    this.pageFields = [...pairs, ...chips.filter((c) => !mine(c)).map((c) => ({ sent: { page: this.pageNo, label: unmarked(c.label), value: c.name, source: this.chipSource(c.label) }, label: unmarked(c.label), name: null, secret: false }))];
  }

  /**
   * The listed page loaded again (`read`: its new document at control), before it was listed there: listed from what the agent
   * wrote since, and from each earlier entry the page still shows or a body carries, with its own source.
   * ponytail: a value counts as carried whichever field it went for, so a common one ("Yes") may be another field's (a form
   * body then corrects it by name). Upgrade path: match JSON bodies by key.
   */
  private relist(read: PageRead, carried: (value: string) => boolean): void {
    const was = [...this.pageFields];
    const plans = read.fields.flatMap((f): FillPlan[] => {
      const i = was.findIndex((x) => x.label === unmarked(f.label)); // same-labelled fields pair up in page order
      const old = i < 0 ? undefined : was.splice(i, 1)[0].sent;
      const k = keyOf(f, read.fields);
      const wrote = this.written[k];
      const action = (source?: FieldSource) => (source === 'resume-file' ? 'upload' : 'keep');
      if (wrote !== undefined && !f.userValue) return [{ fieldId: f.id, action: action(this.wroteWith[k]), value: wrote, source: this.wroteWith[k] ?? 'guess', ...(this.wroteSaved[k] !== undefined && { savedId: this.wroteSaved[k] }) }];
      if (old && (shows(f) === old.value || carried(old.value))) return [{ fieldId: f.id, action: action(old.source), value: old.value, source: old.source, ...(old.savedId !== undefined && { savedId: old.savedId }) }];
      if (!f.userValue) return [];
      // Read at Take control: what an aimed field holds there is the page's, never the user's.
      if (!theirs(f, this.flagged)) return [{ fieldId: f.id, action: 'skip', aimed: true, source: 'aimed' }];
      return [{ fieldId: f.id, action: 'keep', value: f.value, source: 'typed' }];
    });
    this.list(read, plans, read.chips);
  }

  /** Writes the current page's fields to `sent`, in place of what it listed before. */
  private put(fields: SentField[]): void {
    this.sent = [...this.sent.slice(0, this.sentFrom), ...fields];
  }

  /** The current page is left: what `sent` lists of it stays, and the next page is another one even when it looks the same. */
  private leave(): void {
    this.pageFields = [];
    this.listedOn = null;
    this.sentFrom = this.sent.length;
  }

  /** What this page sends: every field the agent set or kept, and each left for its AI text with what `latest` holds there, with its source (and its form name). */
  private sentPairs(fields: Field[], plans: FillPlan[], latest: Field[]): ApplyRunner['pageFields'] {
    return plans.flatMap((p) => {
      const f = fields.find((x) => x.id === p.fieldId);
      if (!f || !p.source) return [];
      const planned = p.aimed ? undefined : ACTS.has(p.action) || p.action === 'keep' ? p.value : undefined;
      if (!p.aimed && planned === undefined) return [];
      const aim = f.kind === 'file' ? null : aimOf(f, this.flagged);
      const now = sends(latest.find((x) => x.id === f.id || x.was === f.id) ?? f);
      // The page may have changed our answer on a field aimed at an AI: what it would send is listed, never what we meant to.
      const changed = !!aim && !p.aimed && now !== planned;
      const goes = p.aimed || changed ? now : (planned as string);
      const secret = isSecret(f);
      const value = goes && secret ? HIDDEN : goes; // a secret is filled, never shown or recorded
      const label = unmarked(f.label);
      // An AI-use question left alone whose page default goes out anyway is not blank.
      const source = changed || (p.aimed && value) ? 'aimed' : p.source;
      const answer = this.answers[f.id];
      const you = !value && aim && answer && 'skip' in answer;
      return [{ sent: { page: this.pageNo, label: p.action === 'upload' ? 'Resume' : label, value, source, ...(!changed && p.savedId !== undefined && { savedId: p.savedId }), ...(you && { you: true as const }) }, label, name: f.name, secret, aim, text: TEXT_KINDS.has(f.kind), ...(f.optionNames ? { opts: choicesOf(f) } : {}) }];
    });
  }

  /**
   * The page's fields as the user's submit took them: the period's last carrying non-GET that is this page's, and no
   * other body; none of the listed fields when the user sent from another page; the list made again (relist) when the same
   * page was loaded again. A body value replaces a planned field's
   * (by name; `typed` when it differs); a body field not in the plan is added as `typed` only when it is a plain visible
   * field of the read at control, not secret-looking, and changed from what that read saw. Anything else is left out; a field the body lacks stays as prepared,
   * unless you sent with nothing carried and no body is this page's form: then only what a body holds is claimed.
   */
  private async wentFields(p: ApplyRunner['period'], read: PageRead): Promise<SentField[]> {
    // A kept body is a carrying non-GET's or a pressed send's (gate.ts), and a period's passes are the user window's.
    const passes = p ? this.o.gate.passes().slice(p.mark) : [];
    const posted = sendsOf(passes);
    // Beside a send that carries, a body kept only for the record is another request's (analytics).
    const carrying = posted.some((x) => x.carries);
    const bodies = passes.flatMap((x) => (x.body && (x.carries || !carrying) ? [x.body] : []));
    // Ashby's answers go as drafts and its submit carries nothing: with a carrying draft to that host, the answers did go.
    const drafted = this.o.gate.passes().some((d) => d.draft && !d.lookup && d.carries && posted.some((x) => x.host === d.host));
    // With no body at all there is nothing to judge by: the record stays as prepared.
    const bare = !!p?.pressed && !p.assumed && bodies.length > 0 && !carrying && !drafted;
    const forms = await Promise.all(
      bodies.map(async ({ text, contentType: ct = '' }) => {
        const type = ct.toLowerCase(); // the type only: a multipart boundary is case-sensitive
        // Positively: a urlencoded or multipart form body; any other body (JSON, text) leaves the fields as prepared.
        // ponytail: postData decodes a binary multipart part as text; only string entries are read. Upgrade path: JSON bodies.
        if (!type.startsWith('application/x-www-form-urlencoded') && !type.startsWith('multipart/form-data')) return null;
        // A form sends a line break as CRLF; the page and the plan hold LF.
        return new Response(text, { headers: { 'content-type': ct } }).formData().then((fd) => [...fd.entries()].map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\r\n/g, '\n') : v] as const), () => null);
      }),
    );
    // The user sent from another document than the list was made on: the list is not what went.
    const other = p?.before && this.listedOn && p.before.doc !== this.listedOn.doc ? p.before : null;
    const reloaded = !!other && this.samePage(other);
    // Whole values only: "Ada" is not carried by "Ada Lovelace". A ticked option goes as its input's name (Ashby's is the option).
    const texts = forms.flatMap((e, i) => [bodies[i].text, ...(e ?? []).flatMap(([k, v]) => (typeof v === 'string' ? [k, v] : []))]);
    const carried = (v: string) => texts.some((t) => t === v || t.includes(JSON.stringify(v)));
    if (other && reloaded) this.relist(other, carried);
    else if (other) this.leave();
    const names = new Set(this.pageFields.flatMap((x) => [x.name, ...(x.opts?.map((c) => c.name) ?? [])]).filter((n) => n !== null));
    const values = new Set(this.pageFields.map((x) => x.sent.value).filter((v) => v && v !== HIDDEN));
    // The period may have sent more than one page: this page's is the last body with a planned name or value (loaded again, any
    // name the page has: what was listed again may be only a chip, which has none).
    const shown = new Set(reloaded ? other?.fields.flatMap((f) => [f.name, ...(f.optionNames ?? [])]) : []);
    // Also what a blank is claimed from below: a body holding every named text field listed. When nothing carries, only such a
    // body is this page's: any other may be another request that shares a name.
    const texted = this.pageFields.flatMap((x) => (x.text && x.name !== null ? [x.name] : []));
    const full = (e: (typeof forms)[number]) => texted.every((n) => e?.some(([k]) => k === n));
    // Nothing is listed when the run waited on a question: then a body holding every named text field of the page as read at
    // control is this page's form.
    const wanted = (p?.before?.fields ?? []).flatMap((x) => (TEXT_KINDS.has(x.kind) && x.name ? [x.name] : []));
    const unlisted = (e: (typeof forms)[number]) => bare && wanted.length > 0 && wanted.every((n) => e?.some(([k]) => k === n));
    const listedIn = (e: (typeof forms)[number]) => (!bare || full(e)) && e?.some(([k, v]) => names.has(k) || shown.has(k) || (typeof v === 'string' && values.has(v)));
    const own = forms.filter(this.pageFields.length ? listedIn : unlisted).at(-1);
    // Every body was read and none is this page's, nor holds one of its values inside a JSON part: the user left it unsent (a
    // link to the next page).
    if (!own && forms.length && names.size + values.size && forms.every((e) => e !== null) && ![...values].some(carried)) this.leave();
    const body = own ?? (bare ? null : forms.at(-1)) ?? null;
    const all = new Map<string, string[]>();
    for (const [k, v] of body ?? []) if (typeof v === 'string') all.set(k, [...(all.get(k) ?? []), v]);
    // A tick group shares its name, so every value counts; under any other name the last wins (a hidden "0" before its box).
    const last = (vs: string[], f: Field | undefined): string => (f?.formValues ? vs.filter(Boolean).join(', ') : (vs.at(-1) as string));
    const asRead = (v: string, f: Field): boolean => v === (f.formValues ? f.formValues.join(', ') : f.formValue);
    // A blank is claimed only from a body holding them all.
    const whole = !!own && texted.length > 0 && full(own);
    // A checkbox group's inputs are named by their option: the record holds the options its own inputs sent, and nothing
    // when a form body went with none of them. Only a urlencoded or multipart body is read: Ashby's own JSON submit records the plan.
    // An option name another group also uses ("Other") counts only when this group's own value has that option; a box the
    // page ticked by default counts only when it is the group's own pick.
    const uses = new Map<string, number>();
    for (const g of (p?.before ?? read).fields) for (const n of g.optionNames ?? []) uses.set(n, (uses.get(n) ?? 0) + 1);
    const has = (own: string, t: string) => `, ${own}, `.includes(`, ${t}, `);
    const ticked = (opts: Choice[], own: string) =>
      opts
        .filter((c) => (all.get(c.name) ?? []).some((v) => v === 'on' || v === c.value) && (has(own, c.text) || ((uses.get(c.name) ?? 0) < 2 && !c.was)))
        .map((c) => c.text)
        .join(', ');
    const listed = this.pageFields.flatMap(({ sent, name, opts, secret, aim }) => {
      /** Whatever route set it, a secret's value is never recorded. */
      const shown = (value: string) => (secret && value ? HIDDEN : value);
      /** What went in place of what was listed: the user's, except on a field aimed at an AI, never `typed`. */
      const changed = (value: string): SentField => {
        const t = typedOf(sent, shown(value));
        return aim ? { ...t, source: value || aim === 'trap' ? 'aimed' : 'left-blank' } : t;
      };
      const as = ((): SentField[] => {
        if (opts) {
          if (!own || sent.value === HIDDEN) return [sent];
          const value = ticked(opts, sent.value);
          if (reloaded && !value && !opts.some((c) => c.was) && !isLeftAimed(sent.source)) return []; // empty on the new load, and sent empty
          return [value === sent.value ? sent : changed(value)];
        }
        const f = p?.before?.fields.find((x) => x.name === name);
        const vs = name === null ? undefined : all.get(name);
        // A field left for its AI text that the body lacks went empty (a box the user unticked).
        if (!vs) return [name !== null && isLeftAimed(sent.source) ? { ...sent, value: '' } : sent];
        const v = last(vs, f);
        if (sent.value === HIDDEN || v === sent.value) return [sent];
        // An aimed field sent as it stood at control was not changed by the user: the page's own, with what went.
        if (f && isLeftAimed(sent.source) && asRead(v, f)) return [{ ...sent, value: shown(sends(f)), source: sends(f) ? 'aimed' : sent.source }];
        if (v === '' && f?.formValue === '') return []; // empty at control and sent empty: not emptied by the user
        return [f && asRead(v, f) && shows(f) === sent.value ? sent : changed(v)]; // an option goes as its value attribute
      })();
      return isLeftAimed(sent.source) && !whole ? as.filter((x) => x.value !== '') : as;
    });
    const out = bare && !own ? listed.filter((x) => x.value && carried(x.value)) : listed;
    const seen = new Set<string>();
    for (const [k, vs] of all) {
      if (names.has(k)) continue;
      // A read field is shown and enabled (extract); `kind` excludes password, hidden and file inputs.
      const f = (p?.before ?? read).fields.find((x) => x.name === k || x.optionNames?.includes(k));
      if (f?.optionNames) {
        if (seen.has(f.id)) continue;
        seen.add(f.id);
        const value = ticked(choicesOf(f), f.value);
        if (value && PLAIN.has(f.kind) && !isSecret(f)) out.push({ page: this.pageNo, label: unmarked(f.label), value, source: aimOf(f, this.flagged) ? 'aimed' : 'typed' });
        continue;
      }
      if (!f || !PLAIN.has(f.kind) || isSecret(f)) continue;
      const value = last(vs, f);
      const aim = aimOf(f, this.flagged);
      // A field aimed at an AI is listed with whatever went, changed or not.
      if (aim ? value : !asRead(value, f)) out.push({ page: this.pageNo, label: unmarked(f.label), value, source: aim ? 'aimed' : 'typed' });
    }
    // No body read as this page's form: what a field left for its AI text went with is unknown, so it is never claimed.
    return own ? out : out.filter((x) => !isLeftAimed(x.source));
  }

  /** The release (design §4.6-4.7): I18 re-check, release cap, I16 commit, the forward click in a release window, then the outcome. */
  private async release(before: PageRead, fields: SentField[], drifted: () => Promise<boolean>): Promise<'go on' | 'end' | 'again'> {
    const { host } = this.o;
    await this.abortable(this.o.gate.waitDrafts(5000)); // a pending autosave or upload lands before the click is committed: Stop meanwhile is a plain stop
    if (!host.job().ingested) {
      await this.close('job-moved');
      return 'end';
    }
    const b = host.blocked(before.url, true);
    if (b !== null) {
      host.record({ appliedBefore: b.other });
      await this.close(b.pending ? 'copy-pending' : 'copy-applied'); // Undo of Apply anyway, or a copy flagged mid-run: nothing is sent
      return 'end';
    }
    const key = `${new URL(before.url).pathname}\n${before.fields.map((f) => f.label).sort().join('\n')}`;
    if ((this.releases[key] ?? 0) >= RELEASE_CAP) {
      host.step({ kind: 'you', text: "The form didn't move on" });
      this.set('waiting', { turn: 'no-move' });
      return 'end';
    }
    this.releases[key] = (this.releases[key] ?? 0) + 1;
    this.releasing = true;
    try {
      host.commitSubmitting();
      const out = await this.released(before, fields, drifted);
      if (out === 'again') this.releases[key]--; // no click was made: the pass does not count against the cap
      return out;
    } finally {
      this.releasing = false;
    }
  }

  private async released(before: PageRead, fields: SentField[], drifted: () => Promise<boolean>): Promise<'go on' | 'end' | 'again'> {
    const { gate, host } = this.o;
    await this.o.beforeRelease?.();
    this.ac.signal.throwIfAborted(); // Stop meanwhile is already `confirm`: no click after it
    // The last look before the click: the drafts wait, the write and the hook took time. A page that no longer holds what was approved is not clicked.
    if (await drifted()) {
      this.set('running');
      return 'again';
    }
    this.ac.signal.throwIfAborted(); // Stop during the look is still before the click
    const page = this.page as Page;
    const forward = before.forward as NonNullable<PageRead['forward']>;
    const at = this.now();
    // The click is made from here: the approved fields join the record now, so a Stop while the outcome is awaited (which
    // throws) still has them when toConfirm records.
    this.put(fields);
    const w = gate.openRelease();
    let out: Awaited<ReturnType<typeof awaitOutcome>>;
    try {
      await page.click(control(forward.id), { timeout: this.t.actionMs }).catch(() => undefined); // a partial click may still send: the outcome decides
      host.step({ kind: 'now', text: `Clicked ${forward.text}` });
      out = await awaitOutcome(page, gate, { read: before, formSeen: true, at }, {
        signal: this.ac.signal,
        formKnown: true,
        written: this.written,
        nextId: this.nextId,
        pollMs: this.t.pollMs,
        quietSettleMs: this.t.quietSettleMs,
        now: this.now,
      });
    } finally {
      w.close();
    }
    this.nextId = out.nextId;
    this.runCarrying = gate.hasCarryingPass();
    const passes = gate.passes().filter((p) => p.window === 'release' && p.at >= at && !p.draft);
    for (const p of passes) host.step({ kind: 'sent', text: `Sent ${p.method} ${p.host}${p.path} (${p.status ?? 'no answer'})` });
    this.recordSent();
    switch (out.kind) {
      case 'submitted':
        await this.finishSubmitted(page, out.confirmation);
        return 'end';
      case 'review-step':
      case 'moved-on':
        this.reachedByRelease = true;
        this.pageNo++;
        this.leave(); // any other outcome keeps the list: a send the user then makes from this page corrects it
        this.newPage();
        this.set('running');
        host.step({ kind: 'ok', text: out.kind === 'moved-on' ? 'Next page' : 'Review page: released under the policy' });
        return 'go on';
      case 'confirm':
        await this.closePages(true);
        this.set('confirm');
        return 'end';
      case 'no-move':
      case 'stuck':
        host.step({ kind: 'you', text: out.kind === 'no-move' ? "The form didn't move on" : "The agent can't go on from here" });
        this.set('waiting', { turn: out.kind });
        return 'end';
    }
  }

  /** A run that ends without a send (Stop, or closed at review) still records the Ashby drafts that reached Ashby. */
  private recordDrafts(): void {
    if (this.o.gate.passes().some((p) => p.draft && !p.lookup)) this.recordSent();
  }

  /** The fields sent so far and every request passed in a send window (release or user), plus every Ashby draft in any window (the exception, marked as a draft). */
  private recordSent(): void {
    const { gate, host } = this.o;
    const record = {
      host: this.formHost,
      pages: this.pageNo,
      fields: this.sent,
      answered: this.sent.filter((f) => MARKED[f.source] === 'you answered').length,
      sent: sentRecord(gate.passes()),
      filled: gate.firstFill,
    };
    gate.dropBodies(); // read by wentFields already: nothing keeps a sent body past the record
    const text = JSON.stringify(record);
    if (text === this.recorded) return; // already written with this content
    this.recorded = text;
    host.record(record);
  }

  // --- state ---

  private set(s: RunState | 'submitted', o?: { reason?: ApplyReason; turn?: ApplyTurn }): void {
    if (s === 'submitted') {
      this.state = s; // the host marked it (host.submitted): nothing to tell it
      return;
    }
    // An end: no kept body outlives it; confirm (an end of the run) keeps no filled value either. A stopped page may resume.
    if (s === 'confirm') this.o.gate.forget();
    else if (s === 'stopped') this.o.gate.dropBodies();
    this.state = s;
    this.stopAsk = this.chosen = null;
    this.clearAttach?.(); // an attach in flight ends with Stop or confirm

    this.o.host.setState(s, o);
    this.o.host.changed();
  }

  /** Enters `s` and waits for answer() or approve() to resume; Stop or close rejects. */
  private until(s: 'waiting' | 'review', o?: { turn?: ApplyTurn }): Promise<void> {
    const signal = this.ac.signal;
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      this.resume = () => {
        this.resume = undefined;
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      this.set(s, o);
    });
  }

  /** Detaches the input session (the run page changed, or the run's pages close). */
  private dropCdp(): void {
    void this.cdp?.s.then((x) => x.detach()).catch(() => undefined);
    this.cdp = undefined;
  }

  /** Closes the pages; `cookies`: the end may be cleared later (unsent, or at confirm), so the jar as the pages leave it is kept. */
  private async closePages(cookies: boolean): Promise<void> {
    this.dropCdp();
    if (this.onPage) this.ctx?.off('page', this.onPage);
    // Each close is bounded: one held by a just-committed navigation took 28 s. A stuck one closes the whole context
    // (not waited for: the service's reset closes the browser at every run end) and the run goes on.
    const stuck = await Promise.all(this.pages.map(async (p) => !(await within(p.close(), PAGE_CLOSE_MS))));
    if (stuck.some(Boolean)) void this.ctx?.close().catch(() => undefined);
    if (this.ended || !this.ctx) return;
    const jar = cookies ? this.ctx.cookies() : Promise.resolve([]);
    jar.catch(() => undefined); // awaited (and its failure seen) only by an unsent close
    this.ended = { origins: [...this.o.gate.origins()], cookies: jar };
  }
}
