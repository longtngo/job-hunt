// One fill run per tab (design §4 "Extension", I3, I10, I13): which document gets the values, the one question per
// site and board, and the relay between that document, the top frame and the app. The worker can be stopped at any
// time, so the run lives in storage.session: ids, documents, origin and consent key (the address where there is no key),
// never an answer or the resume.
import { isVendorHost, postingOf, rsHelper, stripTracking, type FillLinked, type FillReply, type JobPicks, type FillResume, type Posting } from '@jh/shared';
import type { FillMsg } from '../messages';
import { TEXTS } from '../texts';
import { asPairing, isDesktop, sendLink, type Target } from '../send';
import { deleteFill, getFill, getRead, postFill, postPage, postPlain, postRead, stopRead } from './api';
import { frameShown } from './frame-shown';
import { askUser, closeQuestion, questionOpen, showAgain, unsetPopup, type Answer } from './question';
import { notify } from '../notify';
import { nextStep, onSentMessage, sentDocument, startOver, tabGone } from './sent';
import { pageOf, serial, stored, targetOf } from './tab';

export type Frame = { frameId: number; documentId: string; url: string; origin: string };
export type Run = {
  /** The top frame's document, where the question and the bar are. */
  top: string;
  /** The document the values go to, its frame and origin: every message and injection is checked against these. */
  documentId: string;
  frameId: number;
  origin: string;
  /** null: asked every time. */
  key: string | null;
  /** With a null key, the address itself: two unnamed boards are never the same one. */
  at?: string;
  asking: boolean;
  /** Names the question a yes answers. Changes on Stop, so a reply that was on the wire then is dropped. */
  token: string;
  ids: string[];
  /** fill.js went in. Without it (the worker was stopped just after the yes) a press starts over. */
  injected?: true;
  /** Done, failed, stopped or undone: a press starts over. */
  ended?: boolean;
  stopped?: boolean;
  /** The document's last report was that an Undo waits: a press is ignored, and the run and its "yes" stay. */
  undoing?: boolean;
  /** The document's last report was "done", and when the press that made the run came. */
  done?: boolean;
  pressed: number;
  /** The job the app asked about ("Is this <title> at <company>?"), and the one the user said yes to. */
  maybe?: number;
  jobId?: number;
  /** Which resume the form has, or is to get by the person's word: sent with each ask, so that a form never gets two (backlog 249). */
  resume?: FillResume;
  /** The job whose own resume the app said is out of date. */
  old?: number;
  /** A file of that resume went in. */
  attached?: true;
  /** The job it went in for, as the app keeps it. */
  fileOf?: number;
  /** The links this run's bar made and may undo; and the resume to ask for once the last job's is out of the form. */
  changes?: number[];
  then?: FillResume;
  /** The job the address at the press shows, and that a Reset took our answers out: the next press in this document starts from nothing. */
  from: string;
  undone?: boolean;
  /** The form's address at the press. */
  formUrl: string;
  /** Our answers stand in the form: a page that says it was sent is asked about even with no press on record. */
  filled?: boolean;
  /** The job's name, as the bar shows it. */
  named?: { id: number; title: string; company: string };
};
export type PollReply = { replies: FillReply[]; gone: string[]; failed: string[] };

/** https, or http on the loopback names for tests, and the document's own origin is its URL's (not sandboxed, not about:blank). */
export function allowed(origin: string | undefined, url: string | undefined): boolean {
  try {
    const u = new URL(url ?? '');
    return origin === u.origin && (u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')));
  } catch {
    return false;
  }
}

/** For an `allowed` origin, which is https on any host a vendor has. */
function isVendor(origin: string): boolean {
  const u = new URL(origin);
  return u.port === '' && isVendorHost(u.hostname);
}

/** A host of a vendor's, listed or not (EU Greenhouse, a trailing dot): it serves many companies. */
const VENDOR_DOMAIN = /\.(greenhouse\.io|ashbyhq\.com|lever\.co)\.?$/;

/** What one "yes" covers: the origin, and on a vendor host one company's board. null: no board to name, ask every time. */
export function consentKey(origin: string, posting: Posting | null): string | null {
  const host = new URL(origin).hostname;
  if (isVendorHost(host)) return posting ? `${origin} ${posting.board}` : null;
  return VENDOR_DOMAIN.test(host) ? null : origin;
}
/** The posting an address names, when it names one board only: a board page that also says `for=` another is not read. */
const namedIn = (url: string): Posting | null => {
  const posting = postingOf(url);
  return posting && new URL(url).searchParams.getAll('for').every((f) => f.toLowerCase() === posting.board) ? posting : null;
};
const keyOf = (f: { origin: string; url: string }) => consentKey(f.origin, namedIn(f.url));
/** A second press this soon is the same one: a run that was done at once would ask its open fields twice. */
const DOUBLE_MS = 500;
const bare = (url: string) => url.split('#')[0];
/** Whether the run's "yes" still covers what is in its document now. */
const sameForm = (run: Run, f: { origin: string; url: string }) => (run.key === null ? bare(f.url) === run.at : keyOf(f) === run.key);

/** The names of fill.js's reports after which the run does no more by itself. */
const ENDED = new Set(['done', 'ai-failed', 'offline', 'old-app', 'busy', 'no-address', 'desktop', 'failed', 'no-form', 'stopped', 'undone', 'next-page', 'gone']);

export type Pick = { frame: Frame } | { none: 'no-form' | 'not-allowed' };

/**
 * The frame the values go to. A right-click in a frame names it; else the top frame's form, else the vendor frame with
 * the most fields. A child frame counts only on a vendor host and only when `shown` says the person can see it.
 * `clicked`: the browser's own menu or hotkey. The cheap count may have missed the form, so then a document is taken
 * with none counted, and fill.js's scan is what says "no form".
 */
export async function pickFrame(
  frames: Frame[], count: (f: Frame) => number, shown: (f: Frame) => Promise<boolean>, clicked?: { frameId?: number },
): Promise<Pick> {
  const top = frames.find((f) => f.frameId === 0);
  if (!top || !allowed(top.origin, top.url)) return { none: 'not-allowed' };
  const vendor = (f: Frame) => allowed(f.origin, f.url) && isVendor(f.origin);
  const child = async (f: Frame) => vendor(f) && (await shown(f));
  if (clicked?.frameId) {
    const f = frames.find((x) => x.frameId === clicked.frameId);
    if (!f) return { none: 'no-form' };
    return (await child(f)) ? { frame: f } : { none: 'not-allowed' };
  }
  if (count(top) > 0) return { frame: top };
  const children = frames.filter((f) => f.frameId !== 0).sort((a, b) => count(b) - count(a));
  const forms = children.filter((f) => count(f) > 0);
  for (const f of forms) if (await child(f)) return { frame: f };
  if (!clicked) return { none: forms.length ? 'not-allowed' : 'no-form' };
  // A vendor's form that may not be filled: the page around it is not filled in its place.
  if (forms.some(vendor)) return { none: 'not-allowed' };
  for (const f of children) if (await child(f)) return { frame: f };
  return { frame: top };
}

/** An injection into a healthy page takes milliseconds. A page with an open dialog or a stuck script never answers. */
export const FRAME_LIMIT_MS = 1_000;
/** For the visibility check, which itself waits up to about 1 s, and for fill.js. */
export const INJECT_LIMIT_MS = 5_000;
class Stuck extends Error {}
/** The address is a paired desktop app's, which takes no fill: nothing goes into a page. */
class Desktop extends Error {}

async function limited<T>(injection: Promise<T>, ms = INJECT_LIMIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([injection, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Stuck()), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The one way a script goes into a page: `limited`, `injectImmediately` (else it waits for a page that may never finish
 * loading), and never with a paired desktop app, also one paired while it went in.
 */
async function script<A extends unknown[], R>(injection: chrome.scripting.ScriptInjection<A, R>, ms: number) {
  const refuseDesktop = async () => {
    if (isDesktop(await targetOf())) throw new Desktop();
  };
  await refuseDesktop();
  const results = await limited(chrome.scripting.executeScript({ ...injection, injectImmediately: true }), ms);
  await refuseDesktop();
  return results;
}

/** Rejects for a document that is gone or may not be run in, and with `Stuck` for one that does not answer. */
async function ask(target: chrome.scripting.InjectionTarget): Promise<Frame[]> {
  const results = await script({ target, func: () => ({ url: location.href, origin: self.origin }) }, FRAME_LIMIT_MS);
  return results.flatMap((r) => (r.result ? [{ frameId: r.frameId, documentId: r.documentId, ...r.result }] : []));
}

/** The tab's live documents, as the browser names them. Empty where the extension may not run. */
async function framesOf(tabId: number): Promise<Frame[]> {
  try {
    return await ask({ tabId, allFrames: true });
  } catch (e) {
    if (e instanceof Desktop) throw e;
    if (!(e instanceof Stuck)) return [];
  }
  // One silent frame holds up that call for all of them. The top frame and each one that has reported are asked alone,
  // and a silent one among those is left out.
  const forms = (await stored<Forms>(formsKey(tabId))) ?? {};
  const [top, ...children] = await Promise.all([
    // A top frame that cannot be asked ends the press the way a silent one does, with a message.
    ask({ tabId, frameIds: [0] }).catch((e) => Promise.reject(e instanceof Desktop ? e : new Stuck())),
    ...Object.entries(forms).filter(([frameId]) => frameId !== '0').map(([, f]) => ask({ tabId, documentIds: [f.documentId] }).catch(() => [])),
  ]);
  return [...top, ...children.flat()];
}

/** The document as it is now, undefined once it is gone. A silent one throws `Stuck`. */
async function liveDoc(tabId: number, documentId: string): Promise<Frame | undefined> {
  try {
    return (await ask({ tabId, documentIds: [documentId] }))[0];
  } catch (e) {
    if (e instanceof Stuck || e instanceof Desktop) throw e;
    return undefined;
  }
}

/**
 * The frame posts a one-time value to the top frame, which looks for the iframe it came from. Only a direct child of the
 * top frame posts: a page in between would get the value and could pass it on as its own.
 */
async function shownIn(tabId: number, top: string, frame: Frame): Promise<boolean> {
  try {
    const nonce = crypto.randomUUID();
    await script({
      target: { tabId, documentIds: [frame.documentId] },
      func: (n: string) => void (parent === window.top && parent.postMessage({ jhFrame: n }, '*')),
      args: [nonce],
    }, FRAME_LIMIT_MS);
    const [r] = await script({ target: { tabId, documentIds: [top] }, func: frameShown, args: [nonce] }, INJECT_LIMIT_MS);
    return r?.result === true;
  } catch (e) {
    if (e instanceof Desktop) throw e;
    return false;
  }
}

/** Per frame: its document's count of form questions. `vendor`: a child frame that may be filled. `on` (top only): the pill shows. */
type Forms = Record<number, { documentId: string; n: number; vendor?: true; on?: true }>;
const runKey = (tabId: number) => `run:${tabId}`;
const formsKey = (tabId: number) => `forms:${tabId}`;

export async function chooseDocument(tabId: number, clicked?: { frameId?: number }, frames?: Frame[]) {
  frames ??= await framesOf(tabId);
  const forms = (await stored<Forms>(formsKey(tabId))) ?? {};
  const top = frames.find((f) => f.frameId === 0)?.documentId;
  const picked = await pickFrame(
    frames,
    (f) => (forms[f.frameId]?.documentId === f.documentId ? forms[f.frameId].n : 0),
    (f) => shownIn(tabId, top!, f),
    clicked,
  );
  if ('none' in picked) return { ...picked, top };
  const { documentId, frameId, origin, url } = picked.frame;
  return { documentId, frameId, origin, url, posting: namedIn(url), top: top! };
}

// By tab: a tab that hangs holds only its own.
const writing = serial();
const starting = serial();
/** The pill's frame lookups take their own turns, so nothing that writes a run waits for one. */
const pilling = serial();
/** fillSites is one list for all tabs. */
const allowing = serial();

/** Applies `change` only while the run is the one `token` was read from: false says it was stopped or replaced. */
const update = (tabId: number, token: string, change: (r: Run) => Run): Promise<boolean> =>
  writing(tabId, async () => {
    const run = await stored<Run>(runKey(tabId));
    if (run?.token !== token) return false;
    await chrome.storage.session.set({ [runKey(tabId)]: change(run) });
    return true;
  });

/** Not awaited: a page that hangs would hold the sender. One with no listener, or gone, rejects. */
function tell(tabId: number, documentId: string | undefined, message: Record<string, unknown>): void {
  if (documentId === undefined) return;
  void chrome.tabs.sendMessage(tabId, message, { documentId }).catch(() => undefined);
}
const say = (tabId: number, documentId: string | undefined, state: Record<string, unknown>) => tell(tabId, documentId, { type: 'fill-ui', state });

/**
 * The run is over: its fill.js stops, it is forgotten here, then deleted in the app: at `at`, where it was made, when the
 * address has changed since.
 */
async function end(tabId: number, at?: Target | null): Promise<Run | undefined> {
  const run = await writing(tabId, async () => {
    const r = await stored<Run>(runKey(tabId));
    await chrome.storage.session.remove(runKey(tabId));
    return r;
  });
  closeQuestion(tabId);
  if (run && !run.asking) tell(tabId, run.documentId, { type: 'fill-stop' });
  const target = at === undefined ? await targetOf() : at;
  if (target) await Promise.all((run?.ids ?? []).map((id) => deleteFill(target, id)));
  return run;
}

const WORDS = {
  'no-form': TEXTS.noForm, 'not-allowed': TEXTS.notAllowed, desktop: TEXTS.fillDesktop, failed: TEXTS.fillFailed, 'no-ask': TEXTS.couldNotAsk,
};

/**
 * Why a press came to nothing: in the page's corner, else by notification (chrome:// pages, the web store, a page that
 * hangs). Without a document it goes to the top frame: asking which one is there would be an injection.
 */
async function tellUser(tabId: number, documentId: string | undefined, name: keyof typeof WORDS): Promise<void> {
  const sent = chrome.tabs.sendMessage(tabId, { type: 'fill-ui', state: { name } }, documentId ? { documentId } : { frameId: 0 });
  const reply = (await limited(sent, FRAME_LIMIT_MS).catch(() => undefined)) as { shown?: boolean } | undefined;
  if (reply?.shown !== true) await notify(WORDS[name]);
}

/** The stored address or pairing changed: every run and open question ends, and is deleted at the old address. */
export async function targetChanged(changes: { address?: chrome.storage.StorageChange; pairing?: chrome.storage.StorageChange }): Promise<void> {
  const now = await targetOf();
  const old: Target = {
    address: changes.address ? String(changes.address.oldValue ?? '') : now.address,
    pairing: changes.pairing ? asPairing(changes.pairing.oldValue) : now.pairing,
  };
  // The old address may be the one now paired: nothing goes there.
  const at = isDesktop({ address: old.address, pairing: now.pairing }) ? null : old;
  const keys = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('run:'));
  await Promise.all(keys.map(async (k) => {
    const tabId = Number(k.slice('run:'.length));
    const run = await end(tabId, at);
    // Only where something was still going: a finished run has nothing on screen to take down.
    if (run && (run.asking || !run.ended)) say(tabId, run.top, { name: isDesktop(now) ? 'desktop' : 'stopped' });
  }));
}

/** A press or an answer to it, in the tab's turn. One that cannot reach the page ends, and says so. */
const inTurn = <T>(tabId: number, job: () => Promise<T>): Promise<T | { ok: true }> =>
  starting(tabId, async () => {
    try {
      return await job();
    } catch (e) {
      // The run, if there is one, is ended by the change of address itself.
      if (e instanceof Desktop) {
        await tellUser(tabId, undefined, 'desktop');
        return { ok: true as const };
      }
      if (!(e instanceof Stuck)) throw e;
      const run = await end(tabId);
      await tellUser(tabId, run?.top ?? (await stored<Forms>(formsKey(tabId)))?.[0]?.documentId, 'failed');
      return { ok: true as const };
    }
  });

/** In the presses' queue, so a press that was under way does not leave a run behind. */
export function forgetTab(tabId: number): Promise<void> {
  return starting(tabId, async () => {
    await end(tabId);
    await tabGone(tabId);
    await writing(tabId, () => chrome.storage.session.remove(formsKey(tabId)));
  });
}

/** False: it did not go in, or the run was stopped meanwhile. */
async function inject(tabId: number, run: Run): Promise<boolean> {
  // The page's react-select helper first, in the page's own world, as its own call: a failure costs only the boxes'
  // options, never the run. A silent page or a paired desktop app is not the helper's failure: those end the press here,
  // without a second wait. What it returns is the page's and is not read.
  await script({ target: { tabId, documentIds: [run.documentId] }, world: 'MAIN', func: rsHelper }, INJECT_LIMIT_MS).catch((e: unknown) => {
    if (e instanceof Stuck || e instanceof Desktop) throw e;
    // eslint-disable-next-line no-restricted-properties -- an extension has no log file: the worker's console is where this is read
    console.warn('[jh] the react-select helper did not go in:', e);
  });
  try {
    await script({ target: { tabId, documentIds: [run.documentId] }, files: ['fill.js'] }, INJECT_LIMIT_MS);
  } catch (e) {
    // Paired while it went in: it is told to stop.
    if (e instanceof Desktop) tell(tabId, run.documentId, { type: 'fill-stop' });
    if (e instanceof Stuck || e instanceof Desktop) throw e;
    // The document went away between the choice and here.
    await end(tabId);
    say(tabId, run.top, { name: 'no-form' });
    return false;
  }
  // Stop while it was going in: the script was not there to hear it.
  const going = await update(tabId, run.token, (r) => ({ ...r, injected: true }));
  if (!going) tell(tabId, run.documentId, { type: 'fill-stop' });
  return going;
}

/** Tells the top frame whether there is something to fill: its own form, or a vendor frame's in a live document. */
function pill(tabId: number): Promise<void> {
  const inFrames = (forms: Forms) => Object.values(forms).filter((f) => f.vendor && f.n > 0);
  return pilling(tabId, async () => {
    // No pill where a press could only say that it cannot fill.
    const desktop = isDesktop(await targetOf());
    const seen = (await stored<Forms>(formsKey(tabId))) ?? {};
    // A frame of an earlier page is still in the list.
    const live = new Set(seen[0]?.n === 0 && inFrames(seen).length ? (await framesOf(tabId).catch(() => [])).map((f) => f.documentId) : []);
    await writing(tabId, async () => {
      const forms = (await stored<Forms>(formsKey(tabId))) ?? {};
      const top = forms[0];
      if (!top) return;
      const on = !desktop && (top.n > 0 || inFrames(forms).some((f) => live.has(f.documentId)));
      if (on === !!top.on) return;
      if (on) top.on = true;
      else delete top.on;
      await chrome.storage.session.set({ [formsKey(tabId)]: forms });
      tell(tabId, top.documentId, { type: 'fill-pill', on });
    });
  });
}

/**
 * A press of the button (no `clicked`), the hotkey or the menu item. While a run is live in the tab it does nothing.
 */
export async function startFill(tabId: number, clicked?: { frameId?: number }): Promise<void> {
  // Read here: the press may wait its turn.
  const pressed = Date.now();
  await inTurn(tabId, async () => {
    const old = await stored<Run>(runKey(tabId));
    const since = pressed - (old?.pressed ?? 0);
    const twice = old?.done && !old.stopped && since >= 0 && since < DOUBLE_MS;
    const asked = !!old?.asking && questionOpen(tabId);
    if (old && (asked || (old.injected && (!old.ended || old.undoing || twice)))) {
      // A live run ends only on what its own document says: that it is gone, or holds another form. A silent one stays.
      try {
        const [live] = await ask({ tabId, documentIds: [old.documentId] });
        if (!live || sameForm(old, live)) return asked ? showAgain(tabId) : undefined;
      } catch (e) {
        if (e instanceof Stuck) return;
      }
    }
    const frames = await framesOf(tabId);
    if (old) await end(tabId);
    await startOver(tabId);
    const picked = await chooseDocument(tabId, clicked, frames);
    if ('none' in picked) return tellUser(tabId, picked.top, picked.none);
    const { documentId, frameId, origin, url, posting, top } = picked;
    const key = consentKey(origin, posting);
    const { fillSites } = await chrome.storage.local.get('fillSites');
    const asking = !(Array.isArray(fillSites) && fillSites.includes(key)); // a null key is never stored
    // The same form again: the file is in it, so what is asked now is written from the same resume.
    const kept = old?.resume && old.documentId === documentId && old.from === pageOf(url) && !old.undone
      ? { resume: old.resume, ...(old.attached && { attached: true as const }), ...(old.resume === 'job' && old.jobId !== undefined && { jobId: old.jobId }) } : {};
    const run: Run = { top, documentId, frameId, origin, key, ...(key === null && { at: bare(url) }), asking, token: crypto.randomUUID(), ids: [], pressed, from: pageOf(url), formUrl: url, ...kept };
    await writing(tabId, () => chrome.storage.session.set({ [runKey(tabId)]: run }));
    if (!asking) return void (await inject(tabId, run));
    // A bar of the run before would stand beside the question.
    if (old) say(tabId, top, { name: 'gone' });
    // The board as the address writes it: never text the page wrote.
    const board = posting ? new URL(posting.url).pathname.split('/')[1] : undefined;
    askUser(tabId, { token: run.token, site: new URL(origin).hostname, ...(board && { board }) }, (answer) => void consent(tabId, run.token, answer));
  });
}

/** The end of the question `token` names, from question.ts: only our own ask page says yes. */
async function consent(tabId: number, token: string, answer: Answer): Promise<void> {
  await inTurn(tabId, async () => {
    const run = await stored<Run>(runKey(tabId));
    // Another question may stand by now: this answer was not to it.
    if (!run?.asking || token !== run.token) return;
    if (answer !== 'yes') {
      await end(tabId);
      if (answer === 'refused') await tellUser(tabId, run.top, 'no-ask');
      return;
    }
    // The page had the time it took to answer: the same document, the same board, still in sight.
    const live = await liveDoc(tabId, run.documentId);
    const gone = !live || !sameForm(run, live) || (run.frameId !== 0 && !(await shownIn(tabId, run.top, live)));
    const key = run.key;
    if (key !== null) {
      await allowing(0, async () => {
        const { fillSites } = await chrome.storage.local.get('fillSites');
        const sites = Array.isArray(fillSites) ? fillSites : [];
        if (!sites.includes(key)) await chrome.storage.local.set({ fillSites: [...sites, key] });
      });
    }
    if (gone) {
      await end(tabId);
      await tellUser(tabId, run.top, 'no-form');
      return;
    }
    const going = { ...run, asking: false };
    if (!(await update(tabId, run.token, () => going))) return;
    say(tabId, run.top, { name: 'working' });
    await inject(tabId, going);
  });
}

/** At the worker's start: a question of the worker before went with it, and leaves no run behind. */
export async function dropQuestions(): Promise<void> {
  const all = await chrome.storage.session.get(null);
  await Promise.all(Object.keys(all).filter((k) => k.startsWith('run:')).map((k) => {
    const tabId = Number(k.slice('run:'.length));
    return starting(tabId, async () => {
      if (!(await stored<Run>(k))?.asking || questionOpen(tabId)) return;
      await end(tabId);
      unsetPopup(tabId);
    });
  }));
}

/** Whether the run's own document sent this. */
function fromRun(run: Run, sender: chrome.runtime.MessageSender): boolean {
  return !run.asking && sender.documentId === run.documentId && sender.frameId === run.frameId &&
    sender.origin === run.origin && sameForm(run, { origin: run.origin, url: sender.url! });
}

/** Stop: nothing more is answered to the run's document, and its API runs are deleted. The run itself stays. */
async function stopRun(tabId: number): Promise<void> {
  const ids = await writing(tabId, async () => {
    const r = await stored<Run>(runKey(tabId));
    if (!r) return [];
    await chrome.storage.session.set({ [runKey(tabId)]: { ...r, token: crypto.randomUUID(), ids: [], ended: true, stopped: true } });
    return r.ids;
  });
  const target = await targetOf();
  await Promise.all(ids.map((id) => deleteFill(target, id)));
}

type LinkMsg = Extract<FillMsg, { type: 'fill-jobs' | 'fill-link' | 'fill-unlink' | 'fill-link-undo' }>;
/** From the bar: which job the page is another post of. The address is the browser's word; a change is undone only by the run that made it. */
async function linkPage(tabId: number, msg: LinkMsg, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const run = await stored<Run>(runKey(tabId));
  if (!run) return { ok: false, reason: TEXTS.runOver };
  if (run.asking || sender.documentId !== run.top) return undefined;
  if (msg.type === 'fill-link-undo' && !run.changes?.includes(msg.change)) return undefined;
  let out: unknown;
  await inTurn(tabId, async () => {
    const r = await stored<Run>(runKey(tabId));
    const live = await liveDoc(tabId, run.documentId).catch((e) => {
      if (e instanceof Desktop) throw e;
      return undefined;
    });
    if (r?.token !== run.token || !live || !sameForm(r, live)) return void (out = { ok: false, reason: TEXTS.runOver });
    const page = { pageUrl: sender.tab!.url, title: sender.tab!.title, ...(r.frameId !== 0 && { frameUrl: live.url }) };
    const target = await targetOf();
    if (msg.type === 'fill-jobs') {
      const got = await postPage<JobPicks>(target, '/jobs', page);
      return void (out = got.ok ? { ok: true, picks: got.reply } : { ok: false });
    }
    // `on`: the job the file in the form is for. The page alone may not say: a yes, or a change made in the app since.
    const body = { ...page, ...(r.attached && { attached: true }), ...(r.fileOf !== undefined && { on: r.fileOf }) };
    const got = msg.type === 'fill-link' ? await postPage<FillLinked>(target, '/link', { ...body, jobId: msg.id })
      : msg.type === 'fill-unlink' ? await postPage<FillLinked>(target, '/unlink', body)
      : await postPage<FillLinked>(target, '/link/undo', { ...body, change: msg.change });
    if (!got.ok || 'refused' in got.reply) return void (out = { ok: false, ...(got.ok ? { reason: (got.reply as { refused: string }).refused } : got.text && { reason: got.text }) });
    const { change, own, off, from } = got.reply;
    // What was asked for the job before is not waited for, and a yes to another is none to this.
    const going = await update(tabId, r.token, ({ jobId: _job, maybe: _maybe, old: _old, then: _then, ...x }) => ({
      ...x, ids: [], ended: false, stopped: false,
      changes: msg.type === 'fill-link-undo' ? (x.changes ?? []).filter((c) => c !== change) : [...(x.changes ?? []), ...(change === undefined ? [] : [change])],
      // Off every job: the general one, without asking about the same job again.
      ...(off && { then: 'general' as const }),
    }));
    await Promise.all(r.ids.map((id) => deleteFill(target, id)));
    if (going) tell(tabId, run.documentId, { type: 'fill-do', what: 'linked', own: own === true || (r.resume === 'job' && !!r.attached) });
    out = { ok: true, ...(msg.type !== 'fill-link-undo' && change !== undefined && { change }), ...(from !== undefined && { from }) };
  });
  return out ?? { ok: false };
}

/** A name for the tab, for the app's count of readings: the browser uses a tab's number again after a restart. */
async function tabName(tabId: number): Promise<string> {
  const { tabsNamed } = await chrome.storage.session.get('tabsNamed');
  const name = typeof tabsNamed === 'string' ? tabsNamed : crypto.randomUUID();
  if (name !== tabsNamed) await chrome.storage.session.set({ tabsNamed: name });
  return `${name} ${tabId}`;
}

/** undefined is no reply: the sender is not who may send that. */
const namedJob = (v: unknown): Run['named'] => {
  const { id, title, company } = (v ?? {}) as Record<string, unknown>;
  return typeof id === 'number' && typeof title === 'string' && typeof company === 'string' ? { id, title, company } : undefined;
};
export async function onFillMessage(msg: FillMsg, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return undefined;
  if (msg.type === 'fill-form') {
    // A new document where the run's was: the page was left or reloaded, also for one we do not serve. Queued with the
    // presses, so it cannot end the run that one is making for this very document.
    await starting(tabId, async () => {
      const run = await stored<Run>(runKey(tabId));
      await sentDocument(tabId, sender, run);
      if (run && ((sender.frameId === 0 && sender.documentId !== run.top) || (sender.frameId === run.frameId && sender.documentId !== run.documentId))) {
        await end(tabId);
        // The form's frame went to another page under a page that stays: its bar goes.
        if (sender.frameId !== 0) say(tabId, run.top, { name: 'gone' });
      }
    });
  }
  if (!allowed(sender.origin, sender.url)) return undefined;
  // What was submitted (backlog 287), and the bar's answers about it: the run may be over by then.
  if (msg.type.startsWith('fill-sent')) return onSentMessage(tabId, msg as never, sender, await stored<Run>(runKey(tabId)));

  if (msg.type === 'fill-form') {
    await writing(tabId, async () => {
      const forms = (await stored<Forms>(formsKey(tabId))) ?? {};
      const old = forms[sender.frameId!];
      const entry: Forms[number] = { documentId: sender.documentId!, n: msg.n };
      if (sender.frameId !== 0 && isVendor(sender.origin!)) entry.vendor = true;
      // The same document still has the pill it was told of.
      if (old?.on && old.documentId === entry.documentId) entry.on = true;
      await chrome.storage.session.set({ [formsKey(tabId)]: { ...forms, [sender.frameId!]: entry } });
    });
    await pill(tabId);
    return { ok: true };
  }

  // Stop also comes from the document being filled, whatever its frame: at a new posting it ends its own run. It does
  // not ask `sameForm`, which is what such a document no longer is.
  if (msg.type === 'fill-stop' && sender.frameId !== 0) {
    const run = await stored<Run>(runKey(tabId));
    if (!run || run.asking || sender.frameId !== run.frameId || sender.documentId !== run.documentId) return undefined;
    await stopRun(tabId);
    return { ok: true };
  }

  if (msg.type === 'fill-jobs' || msg.type === 'fill-link' || msg.type === 'fill-unlink' || msg.type === 'fill-link-undo') {
    return sender.frameId === 0 ? linkPage(tabId, msg, sender) : undefined;
  }

  if (msg.type === 'fill-start' || msg.type === 'fill-stop' || msg.type === 'fill-do') {
    if (sender.frameId !== 0) return undefined;
    if (msg.type === 'fill-start') {
      await startFill(tabId);
      return { ok: true };
    }
    const run = await stored<Run>(runKey(tabId));
    // Every press gets an answer: the bar of a run that is no more says so.
    if (!run) return { ok: false, reason: TEXTS.runOver };
    if (run.asking || sender.documentId !== run.top) return undefined;
    if (msg.type === 'fill-do') {
      // The bar saw the form's iframe leave the page: nothing in it can say so itself.
      if (msg.what === 'check') {
        await inTurn(tabId, async () => {
          const r = await stored<Run>(runKey(tabId));
          if (r?.token !== run.token || (await liveDoc(tabId, r.documentId).catch(() => null)) !== undefined) return;
          await end(tabId);
          say(tabId, r.top, { name: 'gone' });
        });
        return { ok: true };
      }
      // The app's own page for it, by the id the app gave.
      if (msg.what === 'update-resume') {
        const { address } = await targetOf();
        if (run.old === undefined || address === '') return { ok: false };
        await chrome.tabs.create({ url: `${address}/?job=${run.old}&show=resume` });
        return { ok: true };
      }
      // Yes to the job question: only to the one the app asked about in this run.
      if (msg.what === 'job' && (run.maybe === undefined || msg.id !== String(run.maybe))) return undefined;
      // These ask the app again.
      const again = msg.what === 'job' || msg.what === 'retry' || msg.what === 'more' || msg.what === 'add-job' || msg.what === 'general' || msg.what === 'own' || msg.what === 'missing' || msg.what === 'read' || msg.what === 'point';
      /** Why the press was not taken: said by the bar that made it. */
      let refused: string | undefined;
      await inTurn(tabId, async () => {
        const r = await stored<Run>(runKey(tabId));
        // Stopped or replaced since this arrived: it was for a run that is no more.
        if (r?.token !== run.token) {
          refused = TEXTS.runOver;
          return;
        }
        if (again) {
          // The "yes" was for the form that was there then. A silent document (all liveDoc throws) says nothing of it:
          // the run stays as it is.
          const live = await liveDoc(tabId, r.documentId).catch((e) => {
            if (e instanceof Desktop) throw e;
            return null;
          });
          if (live === null) {
            refused = TEXTS.unconfirmed;
            return;
          }
          if (!live || !sameForm(r, live)) {
            await end(tabId);
            say(tabId, r.top, { name: live ? 'failed' : 'no-form' });
            return;
          }
          if (msg.what === 'add-job') {
            // The posting's own link where the frame has one, else the page the person is on.
            // ponytail: known limit (review M4): a page that changes its own address during the press is posted as it
            // then is. Its own site only.
            const posting = postingOf(live.url);
            const sent = await sendLink(await targetOf(), posting?.id ? posting.url : stripTracking(sender.tab!.url!));
            if (!sent.ok) {
              refused = sent.reason;
              return;
            }
          }
        }
        // fill.js is still there, also when its run had ended.
        const going = await update(tabId, r.token, (x) => ({
          ...x,
          ...(msg.what === 'job' && { jobId: x.maybe }),
          ...(msg.what === 'general' && { resume: 'general' as const }),
          ...(again && { ended: false }),
          // Put back asks nothing, but a question it reveals will.
          ...((again || msg.what === 'put-back') && { stopped: false }),
          ...((msg.what === 'undo' || msg.what === 'clear-changed') && { ended: true, undone: true }),
          ...((msg.what === 'put-back' || msg.what === 'draft') && { undone: false }),
        }));
        if (going) tell(tabId, run.documentId, msg); // not: Stop came during the check
      });
      return refused === undefined ? { ok: true } : { ok: false, reason: refused };
    }
    tell(tabId, run.documentId, msg);
    await stopRun(tabId);
    return { ok: true };
  }

  let run = await stored<Run>(runKey(tabId));
  if (!run || !fromRun(run, sender)) return undefined;
  // Also of a stopped run: what it asked the app to read is given up on.
  if (msg.type === 'fill-read-stop') return void (await stopRead(await targetOf(), msg.id));
  if (msg.type === 'fill-state') {
    const name = String(msg.state['name']);
    // A stopped run stays ended whatever was still on the way. A name not listed changes nothing.
    await update(tabId, run.token, (r) => ({
      ...r,
      // Also of a stopped run: Undo works there too.
      undoing: name === 'undoing',
      done: name === 'done',
      filled: msg.state['filled'] === true,
      named: namedJob(msg.state['job']),
      ...(!r.stopped && { ended: name === 'working' ? false : ENDED.has(name) || r.ended }),
    }));
    if (name === 'next-page') await nextStep(tabId, run.documentId);
    // The site the values are on, which for a vendor's frame is not the page's: the browser's word, not the document's.
    say(tabId, run.top, { ...msg.state, site: new URL(run.origin).hostname, ...(run.frameId !== 0 && { framed: true }) });
    return { ok: true };
  }
  if (msg.type === 'fill-quiet') {
    if (run.frameId === 0) return undefined; // the top document sees itself
    const answer = (await chrome.tabs.sendMessage(tabId, { type: 'fill-quiet' }, { documentId: run.top }).catch(() => undefined)) as
      | { quiet?: unknown }
      | undefined;
    return { quiet: answer?.quiet === true };
  }
  // Also of a stopped run, whose bar is still up.
  if (msg.type === 'fill-rects') {
    if (run.frameId !== 0) tell(tabId, run.top, { type: 'fill-rects', field: msg.field, submits: msg.submits });
    return { ok: true };
  }
  if (run.stopped) return undefined;
  const target = await targetOf();
  if (msg.type === 'fill-read-poll') return getRead(target, msg.id);
  // Only an ask of this run's own.
  if (msg.type === 'fill-plain') return run.ids.includes(msg.id) ? postPlain(target, msg.id, msg.field) : undefined;
  if (msg.type === 'fill-read') {
    const framed = run.frameId !== 0;
    // The browser's own word for both addresses, as for an ask. The app counts by the tab, the job and the page.
    return postRead(target, {
      pageUrl: sender.tab!.url, ...(framed && { frameUrl: sender.url }), tab: await tabName(tabId), page: `${run.documentId} ${msg.page}`.slice(0, 200),
      outline: msg.outline, wrote: msg.wrote, ...(msg.one && { one: true }),
    });
  }
  if (msg.type === 'fill-ask') {
    // The page's job changed: its resume is asked for as for a new form once the last file is out. One that stays is never said to be a job's own.
    if (msg.resume) {
      const { resume, attached, fileOf, then, ...rest } = run;
      const next: Run = msg.resume === 'out' ? { ...rest, ...(then && { resume: then }) } : resume === 'job' ? { ...rest, resume: 'general' } : { ...rest, resume, attached, ...(fileOf !== undefined && { fileOf }) };
      if (!(await update(tabId, run.token, () => next))) return undefined;
      run = next;
    }
    const result = await postFill(target, {
      pageUrl: sender.tab!.url, title: sender.tab!.title, ...(run.frameId !== 0 && { frameUrl: sender.url }), ...(run.jobId !== undefined && { jobId: run.jobId }), ...(run.resume && { resume: run.resume }), ...(run.attached && { attached: true }), drafts: true, fields: msg.fields, ...(msg.gaps?.length && { gaps: msg.gaps }),
    });
    if (result.ok) {
      const { id, maybe, resume, job, items } = result.reply;
      const used = resume && 'used' in resume && items.some((i) => i.state === 'file') ? { resume: resume.used.source === 'job' ? 'job' as const : 'general' as const, attached: true as const } : {};
      // A reading of the job: a run of nothing, not one to keep and poll.
      const fileOf = (r: Run) => (job && (used.attached || r.attached) ? { fileOf: job.id } : {});
      if (!msg.fields.length) {
        void deleteFill(target, id);
        if (run.attached) await update(tabId, run.token, (r) => ({ ...r, ...fileOf(r) }));
        return result;
      }
      if (await update(tabId, run.token, (r) => ({ ...r, ids: [...r.ids, id], ...(maybe && { maybe: maybe.id }), ...used, ...fileOf(r), ...(resume && 'ask' in resume && job && { old: job.id }) }))) return result;
      await deleteFill(target, id); // stopped while it was on the wire
      return undefined;
    }
    return result;
  }
  const got = await Promise.all(run.ids.map(async (id) => [id, await getFill(target, id)] as const));
  const reply: PollReply = {
    replies: got.flatMap(([, r]) => (typeof r === 'string' ? [] : [r])),
    gone: got.flatMap(([id, r]) => (r === 'gone' ? [id] : [])),
    failed: got.flatMap(([id, r]) => (r === 'failed' ? [id] : [])),
  };
  // Also the check that Stop did not come while the reads were on the wire.
  return (await update(tabId, run.token, (r) => ({ ...r, ids: r.ids.filter((id) => !reply.gone.includes(id)) }))) ? reply : undefined;
}
