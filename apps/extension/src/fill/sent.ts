// Forms the person submitted after Fill the form (backlog 287): what each held waits in this browser until Job hunt has it, and the job moves only
// once the site says that it went, or the person does. The answers are in the worker's own storage, which no page and no content script reads; the
// panel is told counts, the job and a state. The worker can be stopped at any time: everything a send needs is in `sends`, and what is overdue is
// done at the next message.
import { postingOf, sentPage, stripTracking, type FillLinked, type FillSend, type FillSent, type FillUnsent, type JobPicks, type SentFile } from '@jh/shared';
import type { NotedAnswer, SentDo, SentMsg } from '../messages';
import { isDesktop, sendLink } from '../send';
import { TEXTS } from '../texts';
import { postPage } from './api';
import type { Run } from './runs';
import { pageOf, serial, stored, targetOf } from './tab';

/** From the press to the question, when the site has said nothing. Measured once at most 11.5 s (design, premise 3); a sign that comes later still answers it. */
export const ASK_MS = 15_000;
/** On a page that is not one we know: it may still lead on to another. */
const UNKNOWN_MS = 2_000;
const SIGN_MS = 10 * 60_000;
const SAME_MS = 2_000;
const STEPS_MS = 30 * 60_000;
const KEEP_MS = 7 * 86_400_000;
/** Not reached: tried again no more often than this by itself. */
const AGAIN_MS = 30_000;

type State =
  | 'sending' | 'refused' | 'unclear'
  /** Said to be sent, and on its way to Job hunt; `offline`: it was not reached. */
  | 'saving' | 'offline'
  /** Sent, and the page is on no job. */
  | 'nojob' | 'linking' | 'adding'
  | 'done' | 'undone' | 'no' | 'dropped';
type Page = { pageUrl: string; frameUrl?: string; title?: string };
type Via = { added: number } | { link: number };
export type Send = {
  key: string;
  /** -1: its tab is gone. */
  tab: number;
  frame: number;
  doc: string;
  /** The page the panel stands on, once the form's own was left. */
  top?: string;
  /** Which form of the page. */
  form: number;
  /** The fill it was of. */
  run: string;
  /** The form's own address at the press, and the first step's page: what the job is known by. */
  url: string;
  page: Page;
  at: number;
  state: State;
  /** The Job hunt it is for. */
  address: string;
  answers: NotedAnswer[];
  selfId: number;
  file?: SentFile;
  /** The person's yes to "Is this X at Y?". */
  jobId?: number;
  confirmed: 'site' | 'user' | null;
  /** The job the bar named at the press, until the app says which. */
  named?: Run['named'];
  /** What the app said of it, with its own number. */
  reply?: Extract<FillSent, { id: number }>;
  /** The app has what is here now. */
  told?: true;
  maybe?: { id: number; title: string; company: string; link?: string };
  /** The question about that job was answered. */
  asked?: true;
  /** What Try again tries. */
  again?: 'add' | { jobId: number; title: string };
  via?: Via;
  title?: string;
  /** What went wrong, and what was last done. */
  err?: string;
  note?: string;
  stage?: string;
  tried?: true;
  triedAt?: number;
  /** The person closed the panel: nothing is shown until the page comes again. */
  shut?: true;
};
/** `run`, `job`: the fill it was of, and the job that one was for: what tells that two pages are of one form. */
type Step = { at: number; run: string; doc: string; job?: number; url: string; page: Page; answers: NotedAnswer[]; selfId: number; file?: SentFile };

const KEY = 'sends';
const stepsKey = (tabId: number) => `steps:${tabId}`;
const all = async (): Promise<Send[]> => {
  const { [KEY]: list } = await chrome.storage.local.get(KEY);
  return Array.isArray(list) ? (list as Send[]) : [];
};
const writing = serial();
const edit = <T>(change: (list: Send[]) => { list: Send[]; out: T }): Promise<T> =>
  writing(0, async () => {
    const was = await all();
    const { list, out } = change(was);
    await chrome.storage.local.set({ [KEY]: list });
    return out;
  });
/** Changes one send and shows it; undefined once it is gone. */
async function set(key: string, change: (s: Send) => Partial<Send> | undefined): Promise<Send | undefined> {
  const now = await edit((list) => {
    const s = list.find((x) => x.key === key);
    const more = s && change(s);
    const next = s && more ? { ...s, ...more } : s;
    return { list: next ? list.map((x) => (x.key === key ? next : x)) : list, out: next };
  });
  if (now) show(now);
  return now;
}
const remove = (test: (s: Send) => boolean) => edit((list) => ({ list: list.filter((s) => !test(s)), out: undefined }));
const posting = (s: Send) => postingOf(s.url);

/* ---------- the panel ---------- */

export type SentView = {
  name: 'sent'; key: string; state: State; n: number; site: string; kept?: true; /** No job is linked. */ free?: true;
  job?: { title: string; company: string }; stage?: string; maybe?: { title: string; company: string; link?: string }; via?: 'added' | 'link';
  title?: string; err?: string; note?: string; tried?: true; /** The job page asks too. */ later?: true;
};
const NO_JOB: ReadonlySet<State> = new Set(['nojob', 'linking', 'adding', 'dropped']);
export function viewOf(s: Send): SentView {
  const job = s.reply?.job ?? (NO_JOB.has(s.state) ? undefined : s.named);
  return {
    name: 'sent', key: s.key, state: s.state, n: s.reply?.answers ?? s.answers.filter((a) => a.value).length, site: new URL(s.url).hostname,
    ...(s.reply?.state === 'kept' && { kept: true }), ...(!job && { free: true }), ...(job?.title && { job: { title: job.title, company: job.company } }),
    ...((s.stage ?? s.reply?.stage) && { stage: s.stage ?? s.reply!.stage }), ...(s.maybe && !s.asked && { maybe: s.maybe }), ...(s.via && { via: 'added' in s.via ? 'added' : 'link' }),
    ...(s.title && { title: s.title }), ...(s.err && { err: s.err }), ...(s.note && { note: s.note }), ...(s.tried && { tried: true }), ...(s.reply?.state === 'open' && s.told && { later: true }),
  };
}
function show(s: Send): void {
  if (s.tab < 0 || s.shut) return;
  void chrome.tabs.sendMessage(s.tab, { type: 'fill-ui', state: viewOf(s) }, { frameId: 0 }).catch(() => undefined);
}
const clearPanel = (tabId: number) => void chrome.tabs.sendMessage(tabId, { type: 'fill-ui', state: { name: 'sent-none' } }, { frameId: 0 }).catch(() => undefined);
const FINAL: ReadonlySet<State> = new Set(['done', 'undone', 'no', 'dropped']);
/** The one the tab's panel is about. */
const ofTab = async (tabId: number) => (await all()).filter((s) => s.tab === tabId && !s.shut).sort((a, b) => b.at - a.at)[0];

/* ---------- to Job hunt ---------- */

const telling = serial<string>();
/** Tells Job hunt of it as it stands. One at a time for one send: its key makes a second telling harmless. */
const deliver = (key: string): Promise<void> =>
  telling(key, async () => {
    const s = (await all()).find((x) => x.key === key);
    if (!s || FINAL.has(s.state) || s.state === 'sending' || s.state === 'refused') return;
    const target = await targetOf();
    // Kept for the Job hunt it was made with.
    if (target.address !== s.address || isDesktop(target)) return;
    const { confirmed } = s;
    const body: FillSend = {
      key, ...s.page, at: new Date(s.at).toISOString(), confirmed, selfId: s.selfId, answers: s.answers.map(({ q: _q, ...a }) => a),
      ...(s.file && { file: s.file }), ...(s.jobId !== undefined && { jobId: s.jobId }),
    };
    // Before it goes: a worker stopped on the way tries again, and a No knows that the app may have it.
    await edit((list) => ({ list: list.map((x) => (x.key === key ? { ...x, triedAt: Date.now() } : x)), out: undefined }));
    const got = await postPage<FillSent>(target, '/sent', body);
    await set(key, (x) => {
      // Something else was said of it while this was on the wire: that is told by who said it.
      if (x.confirmed !== confirmed || x.at !== s.at) return { told: undefined };
      if (FINAL.has(x.state) || x.state === 'sending') return undefined;
      if (!got.ok) return { ...(confirmed && { state: 'offline' as const, ...(x.state === 'offline' && { tried: true as const }) }) };
      const r = got.reply;
      if ('id' in r) return { told: true as const, reply: r, maybe: undefined, err: undefined, note: undefined, stage: undefined, ...(confirmed && { state: 'done' as const }) };
      return { told: undefined, reply: undefined, maybe: 'maybe' in r ? r.maybe : undefined, triedAt: undefined, ...(confirmed && { state: 'nojob' as const }) };
    });
  });

/** The site, or the person, said that it was sent. Not waited for, here and in `ask`: an app that is slow must hold up no page. */
async function confirm(key: string, by: 'site' | 'user'): Promise<void> {
  const s = await set(key, (s) => (FINAL.has(s.state) ? undefined : { confirmed: by, state: 'saving', told: undefined }));
  // The next form of this tab is another one.
  if (s && s.tab >= 0) await chrome.storage.session.remove(stepsKey(s.tab));
  void deliver(key);
}
/** Nobody can tell: asked in the panel, and on the job page once Job hunt knows of it. */
async function ask(key: string): Promise<void> {
  const s = await set(key, (x) => (x.state === 'sending' || x.state === 'refused' ? { state: 'unclear', triedAt: Date.now() } : undefined));
  if (s?.state === 'unclear') void deliver(key);
}
function askIn(key: string, at: number, ms: number): void {
  setTimeout(() => void all().then((list) => {
    const s = list.find((x) => x.key === key);
    // A press since then started its own wait.
    if (s?.state === 'sending' && s.at === at) void ask(key);
  }), ms);
}

/* ---------- from the form's page ---------- */

/** What a tab says of its form is taken in the order it came: a refusal, or the next page, can be here before the press is written down. */
const turn = serial();

const pageFrom = (run: Run, sender: chrome.runtime.MessageSender, url: string): Page => ({
  pageUrl: sender.tab!.url!, ...(run.frameId !== 0 && { frameUrl: url }), ...(sender.tab!.title && { title: sender.tab!.title }),
});
/** The address of a document as it is now: `sender.url` keeps the one it was made with (review of the design). */
async function addressOf(tabId: number, documentId: string): Promise<string | undefined> {
  try {
    const late = new Promise<[]>((r) => setTimeout(() => r([]), 1_000));
    const [r] = await Promise.race([chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: () => location.href, injectImmediately: true }), late]);
    return typeof r?.result === 'string' ? r.result : undefined;
  } catch {
    return undefined;
  }
}
/** A step most of whose questions come again in a newer one was answered again: the newer one counts, so a question that went away with it is not kept.
 * One that shares a few (a file's box that stays through all steps) keeps the rest. */
function join(steps: Step[]): Pick<Send, 'answers' | 'selfId' | 'file'> {
  const kept: Step[] = [];
  for (const s of [...steps].reverse()) {
    const q = new Set(kept.flatMap((k) => k.answers.map((a) => a.q)));
    const own = s.answers.filter((a) => !q.has(a.q));
    if (own.length * 2 > s.answers.length || !s.answers.length) kept.unshift({ ...s, answers: own });
  }
  const file = kept.map((k) => k.file).filter(Boolean).at(-1);
  return { answers: kept.flatMap((k) => k.answers), selfId: kept.reduce((n, k) => n + k.selfId, 0), ...(file && { file }) };
}

async function press(tabId: number, msg: Extract<SentMsg, { type: 'fill-sent' }>, sender: chrome.runtime.MessageSender, run: Run): Promise<void> {
  const now = Date.now();
  const url = (await addressOf(tabId, run.documentId)) ?? sender.url!;
  const file: SentFile | undefined = msg.file && { ...msg.file, ...(msg.file.ours && { source: run.resume ?? 'general', ...(run.fileOf !== undefined && { of: run.fileOf }) }) };
  const job = run.named?.id ?? run.jobId;
  const step: Step = { at: now, run: run.token, doc: run.documentId, ...(job !== undefined && { job }), url, page: pageFrom(run, sender, url), answers: msg.answers, selfId: msg.selfId, ...(file && { file }) };
  const sameSite = (u: string) => new URL(u).origin === new URL(url).origin;
  const named = (u: string) => !!postingOf(u)?.id;
  // The steps before this one, of the same form and not long ago: one post by its address, else one fill or one page, or two that were for one job. What cannot be
  // told is not joined: the send would be told of the other job's page.
  const sameForm = (s: Step) => now - s.at < STEPS_MS && sameSite(s.url) && (named(s.url) && named(url) ? pageOf(s.url) === pageOf(url) : s.run === run.token || (s.doc === run.documentId && pageOf(s.url) === pageOf(url)) || (job !== undefined && s.job === job));
  const before = ((await stored<Step[]>(stepsKey(tabId))) ?? []).filter(sameForm);
  const steps = [...before, step].slice(-20);
  if (msg.kind === 'step') return chrome.storage.session.set({ [stepsKey(tabId)]: steps });
  const { address } = await targetOf();
  const key = crypto.randomUUID();
  const made = await edit((list): { list: Send[]; out: Send | undefined } => {
    // The same form pressed again: a try after one that was refused, or that nobody could tell.
    const open = list.find((s) => s.tab === tabId && s.doc === run.documentId && s.form === msg.form && (pageOf(s.url) === pageOf(url) || (!named(s.url) && !named(url) && s.run === run.token)) && (s.state === 'sending' || s.state === 'refused' || s.state === 'unclear'));
    if (open?.state === 'sending' && now - open.at < SAME_MS) return { list, out: undefined };
    const s: Send = {
      ...(open?.reply && { reply: open.reply }), key: open?.key ?? key, tab: tabId, frame: run.frameId, doc: run.documentId, form: msg.form, run: run.token, url, page: steps[0].page, at: now, state: 'sending', address, confirmed: null,
      ...join(steps), ...(run.jobId !== undefined && { jobId: run.jobId }), ...(run.named && { named: run.named }),
    };
    // What the panel had to say of an earlier one is over; one that still waits goes on waiting, unseen.
    const rest = list.filter((x) => x.key !== s.key && !(x.tab === tabId && FINAL.has(x.state))).map((x) => (x.tab === tabId ? { ...x, shut: true as const } : x));
    return { list: [...rest, s], out: s };
  });
  if (!made) return;
  show(made);
  askIn(made.key, made.at, ASK_MS);
}

/** Another page of the form came where the last one stood: that press, whatever its button said, was a step. */
export const nextStep = (tabId: number, documentId: string): Promise<void> => turn(tabId, async () => {
  const s = (await all()).find((x) => x.tab === tabId && x.doc === documentId && x.state === 'sending');
  if (!s) return;
  const job = s.named?.id ?? s.jobId;
  // Its answers hold those of the steps before it already.
  const step: Step = { at: s.at, run: s.run, doc: s.doc, ...(job !== undefined && { job }), url: s.url, page: s.page, answers: s.answers, selfId: s.selfId, ...(s.file && { file: s.file }) };
  await chrome.storage.session.set({ [stepsKey(tabId)]: [step] });
  await remove((x) => x.key === s.key);
  clearPanel(tabId);
});

/** The newest send of this frame that the site may still say something about. */
const open = async (tabId: number, frameId: number) =>
  (await all()).filter((s) => s.tab === tabId && s.frame === frameId && ['sending', 'refused', 'unclear'].includes(s.state) && Date.now() - s.at < SIGN_MS).sort((a, b) => b.at - a.at)[0];

/** `url` is the vendor's own "it was sent" page for this very posting. */
const isSign = (s: Send, url: string) => {
  const p = sentPage(url), q = posting(s);
  return !!p && !!q && p.vendor === q.vendor && p.board === q.board && p.id === q.id;
};
/** The site's word: taken after a press that it did not refuse; else only asked about. */
const signed = (s: Send) => (s.state === 'refused' ? ask(s.key) : confirm(s.key, 'site'));

/** Every new document of a tab, before the run of the last one ends: the page a send led to, or a page whose answers still wait for a job. */
export const sentDocument = (tabId: number, sender: chrome.runtime.MessageSender, run: Run | undefined): Promise<void> => turn(tabId, () => opened(tabId, sender, run));
async function opened(tabId: number, sender: chrome.runtime.MessageSender, run: Run | undefined): Promise<void> {
  const url = sender.url ?? '';
  const frameId = sender.frameId ?? 0;
  const s = await open(tabId, frameId);
  if (s && s.doc !== sender.documentId) {
    if (isSign(s, url)) await signed(s);
    else if (s.state === 'sending') askIn(s.key, s.at, Math.min(UNKNOWN_MS, Math.max(0, s.at + ASK_MS - Date.now())));
    else if (s.state === 'refused') {
      if (Date.now() - s.at < ASK_MS) await ask(s.key);
      else await remove((x) => x.key === s.key);
    }
  } else if (!s && run?.filled && !run.asking && run.frameId === frameId && run.documentId !== sender.documentId && run.formUrl) {
    // The page says that it was sent, and no press of theirs was heard: asked, never believed.
    const p = sentPage(url), q = postingOf(run.formUrl);
    if (p && q && p.vendor === q.vendor && p.board === q.board && p.id === q.id) {
      const { address } = await targetOf();
      const made: Send = {
        key: crypto.randomUUID(), tab: tabId, frame: frameId, doc: run.documentId, form: 0, run: run.token, url: run.formUrl, page: { pageUrl: frameId === 0 ? run.formUrl : sender.tab!.url!, ...(frameId !== 0 && { frameUrl: run.formUrl }) },
        at: Date.now(), state: 'refused', address, answers: [], selfId: 0, confirmed: null, ...(run.jobId !== undefined && { jobId: run.jobId }), ...(run.named && { named: run.named }),
      };
      await edit((list) => ({ list: [...list, made], out: undefined }));
      await ask(made.key);
    }
  }
  if (frameId === 0) await pageOpened(tabId, sender);
  await flush();
}

/** A new page in the tab: what was over goes, what waits is shown, and answers kept for this page are asked about again. */
async function pageOpened(tabId: number, sender: chrome.runtime.MessageSender): Promise<void> {
  // What was over when the page was left goes with it; what was not yet is said on this one.
  const top = sender.documentId!;
  const list = await edit((was) => {
    const now = was.filter((s) => s.tab !== tabId || !FINAL.has(s.state) || s.top === top).map((s) => (s.tab === tabId ? { ...s, top } : s));
    return { list: now, out: now };
  });
  const shown = await ofTab(tabId);
  if (shown) return show(shown);
  const page = pageOf(sender.url ?? '');
  const waits = list.filter((s) => (s.state === 'nojob' || (s.state === 'unclear' && !s.told)) && pageOf(s.page.pageUrl) === page && (s.tab < 0 || s.shut)).sort((a, b) => b.at - a.at)[0];
  if (!waits) return;
  await set(waits.key, () => ({ tab: tabId, top, doc: top, frame: 0, shut: undefined }));
  // It may be on a job by now.
  void deliver(waits.key);
}

/** The tab is gone: what the site did not get to say is asked on the job page. */
export const tabGone = (tabId: number): Promise<void> => turn(tabId, () => gone(tabId));
async function gone(tabId: number): Promise<void> {
  await chrome.storage.session.remove(stepsKey(tabId));
  const mine = (await all()).filter((s) => s.tab === tabId);
  if (!mine.length) return;
  await edit((list) => ({
    list: list.filter((s) => s.tab !== tabId || !(FINAL.has(s.state) || s.state === 'refused')).map((s) => (s.tab === tabId ? { ...s, tab: -1, ...(s.state === 'sending' && { state: 'unclear' as const, triedAt: Date.now() }) } : s)),
    out: undefined,
  }));
  await Promise.all(mine.filter((s) => !(s.told && s.state === 'unclear')).map((s) => deliver(s.key)));
  await tidy();
}

/** Fill the form was pressed again: the panel is the run's. */
export async function startOver(tabId: number): Promise<void> {
  if (!(await all()).some((s) => s.tab === tabId)) return;
  await edit((list) => ({ list: list.filter((s) => s.tab !== tabId || !FINAL.has(s.state)).map((s) => (s.tab === tabId ? { ...s, shut: true as const } : s)), out: undefined }));
  clearPanel(tabId);
}

/** What is no longer needed here: the app has it, or nobody gave it a job for a week. */
const tidy = () => {
  const now = Date.now();
  return remove((s) => (s.told && !FINAL.has(s.state) && (s.tab < 0 || (!!s.shut && now - s.at > SIGN_MS))) || (FINAL.has(s.state) && (s.tab < 0 || now - s.at > 86_400_000))
    || ((s.state === 'nojob' || (s.state === 'unclear' && !s.told)) && now - s.at > KEEP_MS));
};

/** Takes up what a stopped worker or an app that was away left: at each page that opens, and at the worker's start. */
export async function flush(): Promise<void> {
  const now = Date.now();
  const list = await all();
  if (!list.length) return;
  for (const s of list) {
    if (s.state === 'sending' && now - s.at > ASK_MS + 5_000) await ask(s.key);
    else if ((s.state === 'saving' || s.state === 'offline' || (s.state === 'unclear' && !s.told && !s.maybe && s.triedAt !== undefined)) && now - (s.triedAt ?? s.at) > AGAIN_MS) void deliver(s.key);
    else if ((s.state === 'linking' || s.state === 'adding') && now - s.at > 60_000 && !busy.has(s.key)) await set(s.key, () => ({ state: 'nojob' }));
  }
  await tidy();
}
/** At the browser's start no tab of before is there: its numbers may be another's now. */
export async function sentAtStart(): Promise<void> {
  // The session's storage goes with the browser; a worker that only slept finds its mark, and its tabs as they were.
  const slept = await stored<true>('sentUp');
  await chrome.storage.session.set({ sentUp: true });
  const ids = new Set(slept ? (await chrome.tabs.query({})).map((t) => t.id) : []);
  for (const id of new Set((await all()).map((s) => s.tab))) if (id >= 0 && !ids.has(id)) await tabGone(id);
  await flush();
}

/* ---------- the panel's answers ---------- */

const busy = new Set<string>();
const withJob = (s: Send) => ({ ...s.page, ...(s.file?.ours && { attached: true }), ...(s.file?.of !== undefined && { on: s.file.of }) });

async function link(s: Send, jobId: number, title: string): Promise<void> {
  busy.add(s.key);
  try {
    await set(s.key, () => ({ state: 'linking', title, err: undefined, note: undefined, asked: true, jobId: undefined }));
    const got = await postPage<FillLinked>(await targetOf(), '/link', { ...withJob(s), jobId });
    if (!got.ok || 'refused' in got.reply) {
      const why = got.ok ? (got.reply as { refused: string }).refused : TEXTS.sentLinkFailed(title);
      return void (await set(s.key, () => ({ state: 'nojob', err: why, via: undefined, again: { jobId, title } })));
    }
    const { change } = got.reply;
    await set(s.key, () => ({ state: 'saving', via: change === undefined ? undefined : { link: change } }));
    await deliver(s.key);
  } finally {
    busy.delete(s.key);
  }
}

async function add(s: Send): Promise<void> {
  busy.add(s.key);
  try {
    await set(s.key, () => ({ state: 'adding', err: undefined, note: undefined, asked: true }));
    const p = [s.page.frameUrl, s.page.pageUrl].flatMap((u) => (u && postingOf(u)?.id ? [postingOf(u)!.url] : []))[0];
    const got = await sendLink(await targetOf(), p ?? stripTracking(s.page.pageUrl));
    if (!got.ok) return void (await set(s.key, () => ({ state: 'nojob', err: TEXTS.sentAddFailed, via: undefined, again: 'add' })));
    await set(s.key, () => ({ state: 'saving', via: got.created === undefined ? undefined : { added: got.created } }));
    await deliver(s.key);
  } finally {
    busy.delete(s.key);
  }
}

/** Takes the record and the move back in Job hunt; false, with why, when it would not. */
async function takeBack(s: Send): Promise<FillUnsent | undefined> {
  const target = await targetOf();
  // After what is on its way, or that would bring it back.
  const got = await telling(s.key, () => postPage<FillUnsent>(target, '/sent/undo', { key: s.key, ...(s.via && 'added' in s.via && { added: s.via.added }) }));
  if (!got.ok) return void (await set(s.key, () => ({ err: got.text ?? TEXTS.unreached })));
  return got.reply;
}

async function undo(s: Send): Promise<void> {
  const r = await takeBack(s);
  if (!r) return;
  const clean = { reply: undefined, told: undefined, err: undefined, stage: r.stage } as const;
  if (s.via && 'link' in s.via) {
    const change = s.via.link;
    const got = await postPage(await targetOf(), '/link/undo', { ...withJob(s), change });
    return void (await set(s.key, () => ({ ...clean, state: 'nojob', via: undefined, stage: undefined, note: got.ok ? TEXTS.sentUnlinked : (got.text ?? TEXTS.unreached) })));
  }
  if (r.removed) return void (await set(s.key, () => ({ ...clean, state: 'nojob', via: undefined, note: TEXTS.sentTakenOut })));
  // The reply is kept for its job's name.
  await set(s.key, (x) => ({ ...clean, reply: x.reply, state: 'undone' }));
}

async function act(s: Send, what: SentDo): Promise<void> {
  switch (what) {
    case 'yes': return s.state === 'unclear' ? confirm(s.key, 'user') : undefined;
    case 'retry': return s.state === 'offline' ? deliver(s.key) : undefined;
    case 'undo': return s.state === 'done' ? undo(s) : undefined;
    case 'no':
      if (s.state !== 'unclear') return;
      // Job hunt may be holding it as a question, or may yet: also when its reply was lost.
      if ((s.reply || s.triedAt !== undefined) && !(await takeBack(s))) return;
      // The site's word, or a yes, that came meanwhile stands.
      return void (await set(s.key, (x) => (x.state === 'unclear' ? { state: 'no', told: undefined, triedAt: undefined, err: undefined } : undefined)));
    case 'drop': return s.state === 'nojob' ? void (await set(s.key, () => ({ state: 'dropped' }))) : undefined;
    case 'back':
      if (s.state === 'undone') {
        await set(s.key, () => ({ state: 'saving', reply: undefined, stage: undefined }));
        return deliver(s.key);
      }
      if (s.state === 'dropped') return void (await set(s.key, () => ({ state: 'nojob' })));
      if (s.state !== 'no') return;
      await set(s.key, () => ({ state: 'unclear', reply: undefined, triedAt: Date.now() }));
      return deliver(s.key);
    case 'is': {
      if (!s.maybe || s.asked) return;
      if (s.maybe.link) return link(s, s.maybe.id, s.maybe.title);
      await set(s.key, () => ({ jobId: s.maybe!.id, state: 'saving' }));
      return deliver(s.key);
    }
    case 'is-not': return void (await set(s.key, () => ({ asked: true })));
    case 'add': return s.state === 'nojob' ? add(s) : undefined;
    case 'again': {
      const { again } = s;
      if (s.state !== 'nojob' || !again) return;
      return again === 'add' ? add(s) : link(s, again.jobId, again.title);
    }
    case 'see':
      if (s.reply) await chrome.tabs.create({ url: `${s.address}/?job=${s.reply.job.id}&show=sent&sent=${s.reply.id}` });
      return;
    case 'close':
      if (FINAL.has(s.state)) await remove((x) => x.key === s.key);
      else await edit((list) => ({ list: list.map((x) => (x.key === s.key ? { ...x, shut: true as const } : x)), out: undefined }));
      clearPanel(s.tab);
  }
}

/** undefined is no reply: the sender is not who may send that. */
export async function onSentMessage(tabId: number, msg: SentMsg, sender: chrome.runtime.MessageSender, run: Run | undefined): Promise<unknown> {
  if (msg.type === 'fill-sent-awake') return { ok: true };
  if (msg.type === 'fill-sent' || msg.type === 'fill-sent-sign') return turn(tabId, () => fromForm(tabId, msg, sender, run));
  return fromPanel(tabId, msg, sender);
}
async function fromForm(tabId: number, msg: Extract<SentMsg, { type: 'fill-sent' | 'fill-sent-sign' }>, sender: chrome.runtime.MessageSender, run: Run | undefined): Promise<unknown> {
  // The document that was filled, by the browser's own name for it; its address may have changed since.
  if (msg.type === 'fill-sent') {
    if (!run || run.asking || sender.documentId !== run.documentId || sender.frameId !== run.frameId || sender.origin !== run.origin) return undefined;
    await press(tabId, msg, sender, run);
    return { ok: true };
  }
  const s = await open(tabId, sender.frameId ?? 0);
  if (!s || s.doc !== sender.documentId) return undefined;
  if (msg.what === 'refused') await set(s.key, (x) => (x.state === 'sending' ? { state: 'refused' } : undefined));
  else if (msg.what === 'accepted') {
    // Ashby's box counts on Ashby's own page only.
    if (posting(s)?.vendor === 'ashby' && new URL(s.url).origin === sender.origin) await signed(s);
  } else {
    const url = await addressOf(tabId, s.doc);
    if (url && isSign(s, url)) await signed(s);
  }
  return { ok: true };
}
/** In the top document. */
async function fromPanel(tabId: number, msg: Exclude<SentMsg, { type: 'fill-sent' | 'fill-sent-sign' | 'fill-sent-awake' }>, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (sender.frameId !== 0) return undefined;
  const s = await ofTab(tabId);
  if (!s) return { ok: false, reason: TEXTS.runOver };
  if (msg.type === 'fill-sent-jobs') {
    const got = await postPage<JobPicks>(await targetOf(), '/jobs', s.page);
    return got.ok ? { ok: true, picks: got.reply } : { ok: false };
  }
  if (busy.has(s.key)) return { ok: true };
  if (msg.type === 'fill-sent-link') {
    if (s.state === 'nojob') await link(s, msg.id, msg.title);
  } else await act(s, msg.what);
  return { ok: true };
}
