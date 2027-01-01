// What the worker makes of a submitted form (backlog 287), over a fake chrome and a fake Job hunt: when a job may move, and that no answer is lost.
import type { FillSend } from '@jh/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotedAnswer, SentDo, SentMsg } from '../messages';
import type { Run } from './runs';
import type { Send, SentView } from './sent';

const APP = 'http://127.0.0.1:9';
const GH = 'https://job-boards.greenhouse.io/acme/jobs/1';
const TAB = 7;
type Body = FillSend & { added?: number; jobId?: number };

function fakes() {
  const area = () => {
    const data = new Map<string, unknown>();
    return {
      data,
      get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((k) => data.has(k)).map((k) => [k, structuredClone(data.get(k))])),
      set: async (o: Record<string, unknown>) => { await Promise.resolve(); for (const [k, v] of Object.entries(o)) data.set(k, structuredClone(v)); },
      remove: async (k: string) => void data.delete(k),
    };
  };
  const w = {
    local: area(), session: area(),
    /** Where each document is now, which is not what its messages say. */
    at: new Map<string, string>(),
    tabs: [{ id: TAB }] as { id: number }[],
    shown: [] as SentView[],
    opened: [] as string[],
    asked: [] as { path: string; body: Body }[],
    /** What Job hunt answers, by path; null: it is not reached. */
    app: {} as Record<string, unknown>,
    hold: undefined as undefined | Promise<void>,
  };
  w.app = { '/fill/sent': saved(), '/fill/sent/undo': { stage: 'Interested' }, '/fill/link': { change: 5, job: { id: 3 } }, '/fill/link/undo': {}, '/jobs': { created: [{ id: 44 }], existing: [], invalid: [] } };
  vi.stubGlobal('chrome', {
    storage: { local: w.local, session: w.session },
    runtime: { id: 'me' },
    scripting: { executeScript: async ({ target }: { target: { documentIds: string[] } }) => [{ result: w.at.get(target.documentIds[0]) }] },
    tabs: {
      query: async () => w.tabs,
      create: async ({ url }: { url: string }) => void w.opened.push(url),
      sendMessage: async (_tab: number, m: { state: SentView }) => void w.shown.push(m.state),
    },
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.slice(`${APP}/api`.length);
    w.asked.push({ path, body: JSON.parse(init.body as string) });
    await w.hold;
    const reply = w.app[path];
    if (reply === null) throw new TypeError('down');
    return new Response(JSON.stringify(reply), { status: 200 });
  });
  w.local.data.set('address', APP);
  return w;
}
const saved = (more: object = {}) => ({ id: 12, state: 'moved', job: { id: 3, title: 'Engineer', company: 'Acme' }, answers: 1, stage: 'Applied', ...more });
const answer = (q: string, value = `v ${q}`): NotedAnswer => ({ q, label: q, value });

let w: ReturnType<typeof fakes>;
let m: typeof import('./sent');
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2027-01-01T10:00:00Z') });
  w = fakes();
  vi.resetModules();
  m = await import('./sent');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const run = (more: Partial<Run> = {}): Run => ({ top: 'top', documentId: 'doc', frameId: 0, origin: new URL(GH).origin, url: GH, key: null, asking: false, token: 't', ids: [], pressed: 0, from: '', formUrl: GH, filled: true, resume: 'general', ...more }) as Run;
const sender = (documentId = 'doc', url = GH, frameId = 0, top = url) => ({ tab: { id: TAB, url: top, title: 'Engineer at Acme' }, documentId, url, origin: new URL(url).origin, frameId }) as chrome.runtime.MessageSender;
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const say = async (msg: SentMsg, from = sender(), r: Run | undefined = run()) => {
  const got = await m.onSentMessage(TAB, msg, from, r);
  await settle();
  return got;
};
const press = (o: { kind?: 'send' | 'step'; answers?: NotedAnswer[]; file?: { name: string; ours?: true }; form?: number } = {}, from = sender(), r = run()) =>
  say({ type: 'fill-sent', kind: o.kind ?? 'send', form: o.form ?? 1, answers: o.answers ?? [answer('Name')], selfId: 2, ...(o.file && { file: o.file }) }, from, r);
const sign = (what: 'accepted' | 'refused' | 'moved', from = sender()) => say({ type: 'fill-sent-sign', what }, from);
const does = (what: SentDo) => say({ type: 'fill-sent-do', what }, sender('top'));
const page = async (documentId: string, url: string, r?: Run, frameId = 0, top = url) => {
  await m.sentDocument(TAB, sender(documentId, url, frameId, top), r);
  await settle();
};
const sends = () => (w.local.data.get('sends') ?? []) as Send[];
const states = () => sends().map((s) => s.state);
const told = () => w.asked.filter((a) => a.path === '/fill/sent').map((a) => a.body);
/** As a worker that Chrome stopped and started again: nothing but storage is left. */
const restart = async () => {
  vi.clearAllTimers();
  vi.resetModules();
  m = await import('./sent');
};

describe('the site confirms', () => {
  it('only then is Job hunt told that it was sent, with what was in the form at the press', async () => {
    w.app['/fill/sent'] = saved();
    await press({ file: { name: 'cv.pdf', ours: true } }, sender(), run({ resume: 'job', fileOf: 9, jobId: 3 } as never));
    expect(states()).toEqual(['sending']);
    expect(w.asked).toEqual([]);
    await page('next', `${GH}/confirmation`);
    expect(told()).toEqual([{
      key: sends()[0].key, pageUrl: GH, title: 'Engineer at Acme', at: '2027-01-01T10:00:00.000Z', confirmed: 'site', selfId: 2, jobId: 3,
      answers: [{ label: 'Name', value: 'v Name' }], file: { name: 'cv.pdf', ours: true, source: 'job', of: 9 },
    }]);
    expect(states()).toEqual(['done']);
    expect(w.shown.at(-1)).toMatchObject({ state: 'done', n: 1, job: { title: 'Engineer', company: 'Acme' } });
  });

  it("a file that is not ours says so: no resume of the job's is claimed", async () => {
    await press({ file: { name: 'other.pdf' } });
    await page('next', `${GH}/confirmation`);
    expect(told()[0].file).toEqual({ name: 'other.pdf' });
  });

  it("the panel is never told an answer", async () => {
    await press({ answers: [answer('Why us?', 'SECRET-ESSAY')] });
    await page('next', `${GH}/confirmation`);
    expect(JSON.stringify(w.shown)).not.toContain('SECRET-ESSAY');
  });

  it('a page that changed its address in place is believed by the document itself, not by its message', async () => {
    await press();
    await sign('moved');
    expect(states()).toEqual(['sending']);
    w.at.set('doc', `${GH}/confirmation`);
    await sign('moved');
    expect(states()).toEqual(['done']);
  });

  it("Ashby's box counts on Ashby's own page only", async () => {
    await press();
    await sign('accepted');
    expect(states()).toEqual(['sending']);
    await settle(10);
    const ashby = 'https://jobs.ashbyhq.com/acme/0b6c9a1e-1111-4222-8333-944455556666/application';
    const there = sender('ash', ashby);
    await press({}, there, run({ documentId: 'ash', origin: new URL(ashby).origin }));
    await sign('accepted', there);
    expect(told()).toHaveLength(1);
    expect(told()[0].pageUrl).toBe(ashby);
  });

  it('a form in a frame: the page is the job page, the sign is the frame\'s', async () => {
    const top = 'https://acme.test/careers/1';
    const r = run({ frameId: 3 });
    await press({}, sender('doc', GH, 3, top), r);
    await page('next', `${GH}/confirmation`, undefined, 3, top);
    expect(told()[0]).toMatchObject({ pageUrl: top, frameUrl: GH, confirmed: 'site' });
  });
});

it("the job the bar named stands in the panel until the app says which; with none, the site's does", async () => {
  await press({}, sender(), run({ named: { id: 1, title: 'T', company: 'C' } }));
  expect(w.shown.at(-1)).toMatchObject({ state: 'sending', job: { title: 'T', company: 'C' } });
  expect(w.shown.at(-1)!.free).toBeUndefined();
  w.app['/fill/sent'] = {};
  await page('next', `${GH}/confirmation`);
  expect(w.shown.at(-1)).toMatchObject({ state: 'nojob', free: true });
  expect(w.shown.at(-1)!.job).toBeUndefined();
});

describe('the job is not moved', () => {
  it('by a confirmation page that no send led to', async () => {
    await page('next', `${GH}/confirmation`);
    await settle(60_000);
    expect(sends()).toEqual([]);
    expect(w.asked).toEqual([]);
  });

  it('by a confirmation page after a fill with no press heard: it is asked', async () => {
    await page('next', `${GH}/confirmation`, run());
    expect(states()).toEqual(['unclear']);
    expect(told()).toMatchObject([{ confirmed: null, answers: [] }]);
  });

  it.each([
    ['of another post', 'https://job-boards.greenhouse.io/acme/jobs/2/confirmation'],
    ['of another company', 'https://job-boards.greenhouse.io/other/jobs/1/confirmation'],
    ['of a look-alike site', 'https://job-boards.greenhouse.io.evil.test/acme/jobs/1/confirmation'],
  ])('by the confirmation page %s', async (_n, url) => {
    await press();
    await page('next', url);
    expect(states()).toEqual(['sending']);
    await settle(2_000);
    expect(states()).toEqual(['unclear']);
    expect(told().map((t) => t.confirmed)).toEqual([null]);
  });

  it('by a press the site refused, and it says so', async () => {
    await press();
    await sign('refused');
    await settle(60_000);
    expect(states()).toEqual(['refused']);
    expect(w.shown.at(-1)).toMatchObject({ state: 'refused' });
    expect(w.asked).toEqual([]);
  });

  it('by a site that says nothing: it is asked after 15 s, not before', async () => {
    await press();
    await settle(14_900);
    expect(states()).toEqual(['sending']);
    await settle(200);
    expect(states()).toEqual(['unclear']);
    expect(told()).toMatchObject([{ confirmed: null }]);
  });

  it.each([
    ['another document of the tab', () => press({}, sender('ads'))],
    ['another frame', () => press({}, sender('doc', GH, 4))],
    ['another site in the same document', () => press({}, sender('doc', 'https://evil.test/'))],
  ])('by a send told from %s', async (_n, send) => {
    expect(await send()).toBeUndefined();
    expect(sends()).toEqual([]);
  });

  it('by a sign from another document, or one 10 minutes late', async () => {
    await press();
    w.at.set('doc', `${GH}/confirmation`);
    expect(await sign('moved', sender('ads'))).toBeUndefined();
    await settle(11 * 60_000);
    await sign('moved');
    expect(states()).toEqual(['unclear']);
  });

  it("by the panel's answers from a frame", async () => {
    await press();
    await settle(15_000);
    expect(await say({ type: 'fill-sent-do', what: 'yes' }, sender('doc', GH, 2))).toBeUndefined();
    expect(states()).toEqual(['unclear']);
  });

  it('a page after a refusal: asked when it came at once, forgotten when it came late', async () => {
    await press();
    await sign('refused');
    await page('next', `${GH}/confirmation`);
    expect(states()).toEqual(['unclear']);
    await press();
    await sign('refused');
    await settle(20_000);
    await page('later', 'https://news.test/');
    expect(sends().filter((s) => s.state === 'refused')).toEqual([]);
  });
});

describe('the person answers', () => {
  const unclear = async () => {
    w.app['/fill/sent'] = saved({ state: 'open' });
    await press();
    await settle(15_000);
  };
  it('yes moves it, no takes the record out, and Undo of no asks again', async () => {
    await unclear();
    expect(w.shown.at(-1)).toMatchObject({ state: 'unclear', later: true });
    await does('no');
    expect(w.asked.at(-1)).toMatchObject({ path: '/fill/sent/undo', body: { key: sends()[0].key } });
    expect(states()).toEqual(['no']);
    await does('back');
    expect(states()).toEqual(['unclear']);
    w.app['/fill/sent'] = saved();
    await does('yes');
    expect(told().at(-1)).toMatchObject({ confirmed: 'user' });
    expect(states()).toEqual(['done']);
  });

  it('a yes with Job hunt away is not lost when the tab is closed: what it has is only the question', async () => {
    await unclear();
    w.app['/fill/sent'] = null;
    await does('yes');
    await m.tabGone(TAB);
    expect(states()).toEqual(['offline']);
    w.app['/fill/sent'] = saved();
    await settle(31_000);
    await m.flush();
    await settle();
    expect(told().at(-1)).toMatchObject({ confirmed: 'user' });
  });

  it('a no while the question is on its way is told after it, and so is one whose reply was lost', async () => {
    let go = () => undefined as void;
    w.hold = new Promise((r) => (go = r));
    await unclear();
    const no = does('no');
    await settle(10);
    expect(w.asked.map((a) => a.path)).toEqual(['/fill/sent']);
    go();
    await no;
    await settle();
    expect(w.asked.map((a) => a.path)).toEqual(['/fill/sent', '/fill/sent/undo']);
    expect(states()).toEqual(['no']);
  });

  it('the site confirms while a no is on its way: what it said stands, in both', async () => {
    await unclear();
    w.app['/fill/sent'] = saved();
    let go = () => undefined as void;
    w.hold = new Promise((r) => (go = r));
    const no = does('no');
    await settle(10);
    await page('next', `${GH}/confirmation`);
    go();
    await no;
    await settle(10);
    expect(w.asked.slice(1).map((a) => [a.path, a.body.confirmed])).toEqual([['/fill/sent/undo', undefined], ['/fill/sent', 'site']]);
    expect(states()).toEqual(['done']);
  });

  it('a question the worker was stopped on is told at the next page', async () => {
    w.hold = new Promise(() => undefined);
    await unclear();
    await restart();
    w.hold = undefined;
    await settle(60_000);
    await page('other', 'https://news.test/');
    expect(told()).toHaveLength(2);
    expect(sends()[0].told).toBe(true);
  });

  it('no, with Job hunt away: nothing is claimed, and the question stays', async () => {
    await unclear();
    w.app['/fill/sent/undo'] = null;
    await does('no');
    expect(states()).toEqual(['unclear']);
    expect(w.shown.at(-1)!.err).toBeTruthy();
  });

  it('Undo takes the move and the record back, Put back makes both again with the same key', async () => {
    await press();
    await page('next', `${GH}/confirmation`);
    await does('undo');
    expect(w.shown.at(-1)).toMatchObject({ state: 'undone', stage: 'Interested', job: { title: 'Engineer' } });
    await does('back');
    expect(states()).toEqual(['done']);
    expect(new Set(told().map((t) => t.key)).size).toBe(1);
  });

  it('See what was sent opens the record of this send', async () => {
    await press();
    await page('next', `${GH}/confirmation`);
    await does('see');
    expect(w.opened).toEqual([`${APP}/?job=3&show=sent&sent=12`]);
  });
});

describe('the page is on no job', () => {
  const nojob = async (reply: object = {}) => {
    w.app['/fill/sent'] = reply;
    await press();
    await page('next', `${GH}/confirmation`);
  };
  it('a job it may be is asked about, and never moved by itself', async () => {
    await nojob({ maybe: { id: 8, title: 'Engineer', company: 'Acme' } });
    expect(w.shown.at(-1)).toMatchObject({ state: 'nojob', free: true, maybe: { title: 'Engineer', company: 'Acme' } });
    w.app['/fill/sent'] = saved();
    await does('is');
    expect(told().at(-1)).toMatchObject({ jobId: 8 });
    expect(states()).toEqual(['done']);
  });
  it('no to that job leaves Add and the list', async () => {
    await nojob({ maybe: { id: 8, title: 'Engineer', company: 'Acme' } });
    await does('is-not');
    expect(w.shown.at(-1)!.maybe).toBeUndefined();
    expect(states()).toEqual(['nojob']);
  });
  it('Add makes the job and moves it; its Undo takes out both, and the answers stay', async () => {
    await nojob();
    w.app['/fill/sent'] = saved();
    await does('add');
    expect(w.shown.at(-1)).toMatchObject({ state: 'done', via: 'added' });
    w.app['/fill/sent/undo'] = { removed: true };
    await does('undo');
    expect(w.asked.at(-1)!.body).toMatchObject({ added: 44 });
    expect(states()).toEqual(['nojob']);
    expect(sends()[0].answers).toHaveLength(1);
  });
  it('a job the app had already is not taken out by Undo', async () => {
    await nojob();
    w.app['/jobs'] = { created: [], existing: [{ id: 3 }], invalid: [] };
    w.app['/fill/sent'] = saved();
    await does('add');
    await does('undo');
    expect(w.asked.at(-1)!.body.added).toBeUndefined();
    expect(states()).toEqual(['undone']);
  });
  it('I already have this job links the page, and Undo removes the link', async () => {
    await nojob();
    w.app['/fill/sent'] = saved();
    await say({ type: 'fill-sent-link', id: 3, title: 'Engineer' }, sender('top'));
    expect(w.asked.find((a) => a.path === '/fill/link')!.body).toMatchObject({ jobId: 3, pageUrl: GH });
    expect(w.shown.at(-1)).toMatchObject({ state: 'done', via: 'link' });
    await does('undo');
    expect(w.asked.at(-1)).toMatchObject({ path: '/fill/link/undo', body: { change: 5 } });
    expect(states()).toEqual(['nojob']);
  });
  it('a link that fails keeps the answers and can be tried again', async () => {
    await nojob();
    w.app['/fill/link'] = null;
    await say({ type: 'fill-sent-link', id: 3, title: 'Engineer' }, sender('top'));
    expect(w.shown.at(-1)).toMatchObject({ state: 'nojob', err: expect.stringContaining('Engineer') });
    w.app['/fill/link'] = {};
    w.app['/fill/sent'] = saved();
    await does('again');
    expect(states()).toEqual(['done']);
  });
  it("Don't keep drops them, and its Undo brings them back", async () => {
    await nojob();
    await does('drop');
    expect(states()).toEqual(['dropped']);
    await does('back');
    expect(sends()[0]).toMatchObject({ state: 'nojob', answers: [{ q: 'Name' }] });
  });
  it('closed: asked again when the page is opened again, in any tab', async () => {
    await nojob();
    await does('close');
    expect(w.shown.at(-1)).toMatchObject({ name: 'sent-none' });
    const n = w.shown.length;
    await page('elsewhere', 'https://news.test/');
    expect(w.shown).toHaveLength(n);
    await page('again', GH);
    expect(w.shown.at(-1)).toMatchObject({ state: 'nojob' });
  });
});

describe('nothing is lost', () => {
  it('Job hunt away: kept, and sent at the next page once it is back', async () => {
    w.app['/fill/sent'] = null;
    await press();
    await page('next', `${GH}/confirmation`);
    expect(w.shown.at(-1)).toMatchObject({ state: 'offline' });
    await does('retry');
    expect(w.shown.at(-1)).toMatchObject({ state: 'offline', tried: true });
    w.app['/fill/sent'] = saved();
    await settle(31_000);
    await page('other', 'https://news.test/');
    expect(states()).toEqual(['done']);
  });

  it('the worker is stopped after the press: the confirmation is still taken', async () => {
    await press();
    await restart();
    await page('next', `${GH}/confirmation`);
    expect(told()).toMatchObject([{ confirmed: 'site', answers: [{ label: 'Name' }] }]);
  });

  it('the worker is stopped and the site says nothing: asked at the next page', async () => {
    await press();
    await restart();
    await settle(21_000);
    await page('other', 'https://news.test/');
    expect(states()).toEqual(['unclear']);
  });

  it('the tab is closed before the site could say: it waits on the job page', async () => {
    w.app['/fill/sent'] = saved({ state: 'open' });
    await press();
    await m.tabGone(TAB);
    expect(told()).toMatchObject([{ confirmed: null, answers: [{ label: 'Name' }] }]);
    // Job hunt has it: no copy is left here.
    expect(sends()).toEqual([]);
  });

  it('the tab is closed with Job hunt away: kept until it answers', async () => {
    w.app['/fill/sent'] = null;
    await press();
    await m.tabGone(TAB);
    expect(states()).toEqual(['unclear']);
    w.app['/fill/sent'] = saved({ state: 'open' });
    await settle(31_000);
    await m.flush();
    await settle();
    await m.flush();
    expect(told()).toHaveLength(2);
    expect(sends()).toEqual([]);
  });

  it("the browser was closed: a tab's number may be another's now", async () => {
    w.app['/fill/sent'] = null;
    await press();
    await page('next', `${GH}/confirmation`);
    w.session.data.clear();
    await restart();
    await m.sentAtStart();
    expect(sends()).toMatchObject([{ tab: -1, state: 'offline' }]);
  });

  it('the address was changed to another Job hunt: answers are not sent to it', async () => {
    w.app['/fill/sent'] = null;
    await press();
    await page('next', `${GH}/confirmation`);
    const n = w.asked.length;
    w.local.data.set('address', 'http://127.0.0.1:10');
    await settle(31_000);
    await page('other', 'https://news.test/');
    expect(w.asked).toHaveLength(n);
    expect(states()).toEqual(['offline']);
  });

  it('a yes while the question is on its way to Job hunt is told after it', async () => {
    let go = () => undefined as void;
    w.hold = new Promise((r) => (go = r));
    w.app['/fill/sent'] = saved();
    await press();
    await settle(15_000);
    await does('yes');
    w.hold = new Promise(() => undefined);
    go();
    await settle();
    expect(told().map((t) => t.confirmed)).toEqual([null, 'user']);
    // What it has by now is the question only.
    expect(sends()[0].told).toBeUndefined();
  });

  it('a week with no job: the answers go', async () => {
    w.app['/fill/sent'] = {};
    await press();
    await page('next', `${GH}/confirmation`);
    await settle(8 * 86_400_000);
    await m.flush();
    expect(sends()).toEqual([]);
  });
});

describe('more than one', () => {
  it('a refusal that comes before the press is written down counts, and so does the next page', async () => {
    void press();
    await sign('refused');
    expect(states()).toEqual(['refused']);
    void press();
    await page('next', `${GH}/confirmation`);
    expect(states()).toEqual(['done']);
  });

  it('a box that stays through all steps does not take the steps before with it', async () => {
    await press({ kind: 'step', answers: [answer('Name'), answer('Phone'), answer('CV')] });
    await press({ answers: [answer('Why'), answer('CV', 'new')] });
    expect(sends()[0].answers.map((a) => a.value)).toEqual(['v Name', 'v Phone', 'v Why', 'new']);
  });

  it('a double press is one send', async () => {
    await press();
    await settle(500);
    await press({ answers: [answer('Name', 'second')] });
    expect(sends()).toMatchObject([{ answers: [{ value: 'v Name' }] }]);
  });

  it('a try after a refusal is the same send, with what it holds now', async () => {
    await press();
    const { key } = sends()[0];
    await sign('refused');
    await press({ answers: [answer('Name', 'fixed')] });
    expect(sends()).toMatchObject([{ key, state: 'sending', answers: [{ value: 'fixed' }] }]);
  });

  it('two forms of a page, and two tabs, are two sends', async () => {
    await press({ form: 1 });
    await settle(10);
    await press({ form: 2 });
    await m.onSentMessage(8, { type: 'fill-sent', kind: 'send', form: 1, answers: [answer('Name')], selfId: 0 }, { ...sender(), tab: { id: 8, url: GH } } as never, run());
    expect(new Set(sends().map((s) => s.key)).size).toBe(3);
    await page('next', `${GH}/confirmation`);
    // The newest press of the tab is what the site speaks of.
    expect(sends().map((s) => [s.tab, s.form, s.state])).toEqual([[TAB, 1, 'sending'], [TAB, 2, 'done'], [8, 1, 'sending']]);
  });

  it('the steps before it go with it; a step taken again counts once, with the newer answers', async () => {
    await press({ kind: 'step', answers: [answer('Name'), answer('Phone')] });
    await settle(60_000);
    await press({ kind: 'step', answers: [answer('Name', 'fixed')] });
    expect(sends()).toEqual([]);
    await press({ answers: [answer('Why')] });
    expect(sends()[0].answers.map((a) => a.value)).toEqual(['fixed', 'v Why']);
    expect(sends()[0].selfId).toBe(4);
  });

  it('a press on Submit that led to the next step is a step: no question, and its answers go with the send', async () => {
    await press({ answers: [answer('Name')] });
    await m.nextStep(TAB, 'doc');
    expect([sends(), w.shown.at(-1)]).toEqual([[], { name: 'sent-none' }]);
    await settle(20_000);
    expect(w.asked).toEqual([]);
    await press({ answers: [answer('Why')] });
    expect(sends()[0].answers.map((a) => a.q)).toEqual(['Name', 'Why']);
    await settle(15_000);
    await m.nextStep(TAB, 'doc');
    expect(states()).toEqual(['unclear']);
  });

  it('the steps of a form that was sent do not go with the next one', async () => {
    await press({ kind: 'step', answers: [answer('Name'), answer('Phone')] });
    await press({ answers: [answer('Why')] });
    await settle(15_000);
    await does('yes');
    await press({ answers: [answer('Why')] });
    expect(sends().at(-1)!.answers.map((a) => a.q)).toEqual(['Why']);
  });

  describe('on a site whose addresses name no post', () => {
    const at = (path: string) => `https://jobs.acme.test/${path}`;
    const go = (kind: 'send' | 'step', path: string, q: string, more: Partial<Run>) => {
      const url = at(path);
      return press({ kind, answers: [answer(q)] }, sender(more.documentId, url), run({ origin: 'https://jobs.acme.test', formUrl: url, ...more }));
    };
    const job = (id: number) => ({ named: { id, title: `T${id}`, company: 'C' } });
    const last = () => ({ page: sends().at(-1)!.page.pageUrl, q: sends().at(-1)!.answers.map((a) => a.q) });
    it("a step of another job's form is not told with this one, whether that one was left or sent", async () => {
      await go('step', 'a/apply', 'A1', { documentId: 'a', token: 'ta', ...job(1) });
      await go('send', 'b/apply', 'B1', { documentId: 'b', token: 'tb', ...job(2) });
      expect(last()).toEqual({ page: at('b/apply'), q: ['B1'] });
      await settle(15_000);
      await does('yes');
      await settle(3_000);
      await go('send', 'c/apply', 'C1', { documentId: 'c', token: 'tc' });
      expect(last()).toEqual({ page: at('c/apply'), q: ['C1'] });
    });
    it('the steps of one job, and of one page filled twice, are one form, known by its first page', async () => {
      await go('step', 'a/1', 'A1', { documentId: 'a', token: 't1', ...job(1) });
      await go('send', 'a/2', 'A2', { documentId: 'b', token: 't2', ...job(1) });
      expect(last()).toEqual({ page: at('a/1'), q: ['A1', 'A2'] });
      await settle(10);
      await go('step', 'd', 'D1', { documentId: 'd', token: 't3' });
      await go('send', 'd', 'D2', { documentId: 'd', token: 't4' });
      expect(last().q).toEqual(['D1', 'D2']);
    });
    it('another job in the same page is another send, and the first stays open', async () => {
      await go('send', 'a', 'A1', { documentId: 'x', token: 't1' });
      await settle(3_000);
      await go('send', 'b', 'B1', { documentId: 'x', token: 't2' });
      expect(new Set(sends().map((s) => s.key)).size).toBe(2);
    });
  });

  it("another post's steps do not go with it", async () => {
    await press({ kind: 'step', answers: [answer('Name')] });
    w.at.set('doc', 'https://job-boards.greenhouse.io/acme/jobs/2');
    await press({ answers: [answer('Why')] });
    expect(sends()[0].answers.map((a) => a.q)).toEqual(['Why']);
  });

  it('Fill the form again clears the panel; what still waits goes on waiting', async () => {
    w.app['/fill/sent'] = {};
    await press();
    await page('next', `${GH}/confirmation`);
    await m.startOver(TAB);
    expect(w.shown.at(-1)).toEqual({ name: 'sent-none' });
    expect(sends()).toMatchObject([{ state: 'nojob', shut: true }]);
  });
});
