// Whole application forms against the real API of this checkout (`pnpm nx build api`), with its fake AI and fake page
// reader, its own HOME and JOB_HUNT_HOME and a free port. The vendors' hosts are routed to local pages and every press is
// the person's. Nothing is sent but by the test's own press on Submit.
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Frame, Page, Route } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { rsRealScript } from './fixtures/forms/api-fixtures';
import { iife } from './fixtures/forms/iife';
import { ashbyPage, greenhousePage, leverPage } from './fixtures/forms/pages';
import { launchWithExtension, type Harness } from './harness';

export const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** A free port of the system's, taken at the first start and kept across restarts. */
export let port = 0;
export let API = '';
export const PDF = readFileSync(join(ROOT, 'apps/api/src/test/fixtures/job.pdf'));
export const id = (n: number) => `0b6c9a1e-1111-4222-8333-9444555566${String(n).padStart(2, '0')}`;
export const ASHBY = `https://jobs.ashbyhq.com/acme/${id(1)}/application`;
export const LEVER = `https://jobs.lever.co/acme/${id(2)}/apply`;
export const GH = 'https://job-boards.greenhouse.io/acme/jobs/4001';
export const GH_EMBED = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=4001';
export const GH_NEW = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=4002';
/** A frame's left edge past our bar, which stands bottom left. */
export const CLEAR_OF_BAR = 400;
export const SITES = ['https://jobs.ashbyhq.com acme', 'https://jobs.lever.co acme', 'https://job-boards.greenhouse.io acme'];

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(read: () => Promise<T> | T, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  for (const started = Date.now(); ; await wait(100)) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - started > ms) throw new Error(`still ${JSON.stringify(v)} after ${ms} ms`);
  }
}

/** The built API, stopped and started again on the same folder by its own pid. */
export function realApi() {
  const home = mkdtempSync(join(tmpdir(), 'jh-api-'));
  let child: ChildProcess | undefined;
  const call = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const json = typeof init.body === 'string';
    const res = await fetch(`${API}/api/${path}`, { ...init, headers: { 'x-job-hunt': '1', ...(json && { 'content-type': 'application/json' }) } });
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
    return res.json().catch(() => null);
  };
  async function start(): Promise<void> {
    // Another server on the port would answer for ours.
    port = await new Promise<number>((resolve, reject) => {
      const probe = createServer().once('error', reject).listen(port, '127.0.0.1', () => {
        const got = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(got));
      });
    });
    API = `http://127.0.0.1:${port}`;
    const log = openSync(join(home, 'api.log'), 'a');
    child = spawn(process.execPath, [join(ROOT, 'dist/apps/api/main.js')], {
      cwd: ROOT,
      env: { PATH: process.env['PATH'], HOME: home, JOB_HUNT_HOME: home, JOB_HUNT_AI: 'fake', JOB_HUNT_READER: 'fake', PORT: String(port) },
      stdio: ['ignore', log, log],
    });
    closeSync(log);
    for (const started = Date.now(); ; await wait(100)) {
      if (child.exitCode !== null || Date.now() - started > 30_000) throw new Error(`the API did not start: ${readFileSync(join(home, 'api.log'), 'utf8').slice(-2000)}`);
      if (await fetch(`${API}/api/health`).then((r) => r.ok, () => false)) return;
    }
  }
  async function stop(): Promise<void> {
    const c = child;
    if (!c || c.exitCode !== null) return;
    const gone = new Promise((r) => c.once('exit', r));
    c.kill('SIGTERM');
    const hard = setTimeout(() => c.kill('SIGKILL'), 5_000);
    await gone;
    clearTimeout(hard);
  }
  return { home, call, start, stop, close: async () => { await stop(); rmSync(home, { recursive: true, force: true }); } };
}

/** The made-up person: a profile, a resume, two saved answers, and the three jobs, read. */
export async function seed(api: ReturnType<typeof realApi>): Promise<void> {
  const file = new FormData();
  file.append('file', new Blob([PDF]), 'cv.pdf');
  await api.call('profile/resume', { method: 'POST', body: file });
  await api.call('profile', {
    method: 'PATCH',
    body: JSON.stringify({ apply: { fullName: 'Nadia Okafor', email: 'nadia@example.test', phone: '+1 415 555 2671', city: 'Austin, TX', linkedin: 'https://www.linkedin.com/in/nadia-example', authorizedUs: 'Yes', sponsorship: 'No, now or later', gender: 'Female', basicsConfirmed: true } }),
  });
  await api.call('apply/answers', { method: 'POST', body: JSON.stringify({ question: 'What is your current notice period (if applicable)?', answer: '2 weeks' }) });
  await api.call('apply/answers', { method: 'POST', body: JSON.stringify({ question: 'Do you have at least 8 years of operating software?', answer: 'Yes' }) });
  const sponsor = 'Will you now or in the future require sponsorship for employment visa status?';
  await api.call('apply/answers', { method: 'POST', body: JSON.stringify({ question: sponsor, answer: 'No' }) });
  await api.call('jobs', { method: 'POST', body: JSON.stringify({ urls: [ASHBY, LEVER, GH] }) });
  await until(() => api.call('jobs') as Promise<unknown>, (l) => (JSON.stringify(l).match(/"status":"ingested"/g)?.length ?? 0) === 3, 30_000);
}

export type Entry = { id: string; label: string; required: boolean; state: string; why?: string };
export type State = { name: string; counts: { check: number; left: number; optional: number; writing: number }; entries: Entry[] };
export type Doc = { frameId: number; documentId: string; url: string };
export type Open = { page: Page; tabId: number; frame: Frame; frameId: number; documentId: string };

export let h: Harness;
export let api: ReturnType<typeof realApi>;
export const pages: Record<string, string> = {};
/** Anything but a GET to a vendor's host: a form that was sent for real. */
export const posted: string[] = [];
export const open: Page[] = [];

/** A tab at `url`; for a vendor's address inside a company's page, that page with the form in a frame. */
export async function load(url: string, framed = false, left = CLEAR_OF_BAR): Promise<Open> {
  const page = await h.context.newPage();
  open.push(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const top = framed
    ? `${await h.serveFixture(`<!doctype html><title>Careers</title><h1>Acme careers</h1><iframe src="${url}" style="width:760px;height:700px;border:0;margin-left:${left}px"></iframe>`)}/careers`
    : url;
  await page.goto(top, { waitUntil: 'load' });
  const tabId = await h.worker.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).at(-1)!.id!, page.url());
  const docs = () => h.worker.evaluate(async (t) => {
    const r = await chrome.scripting.executeScript({ target: { tabId: t, allFrames: true }, func: () => location.href });
    return r.map((x) => ({ frameId: x.frameId, documentId: x.documentId, url: x.result as string }));
  }, tabId) as Promise<Doc[]>;
  const doc = (await until(docs, (d) => d.some((x) => x.url === url))).find((x) => x.url === url)!;
  await h.worker.evaluate(async (t) => {
    await chrome.scripting.executeScript({ target: { tabId: t, frameIds: [0] }, func: () => {
      const g = globalThis as { jhSaid?: unknown[] };
      if (g.jhSaid) return;
      g.jhSaid = [];
      chrome.runtime.onMessage.addListener((m: { type?: string; state?: unknown }) => { if (m.type === 'fill-ui') g.jhSaid!.push(m.state); });
    } });
  }, tabId);
  return { page, tabId, frame: page.frames().find((f) => f.url() === url)!, frameId: doc.frameId, documentId: doc.documentId };
}
export const press = (o: Open) =>
  h.worker.evaluate((t) => (globalThis as never as { jhOnCommand: (c: string, tab: { id: number }) => Promise<void> }).jhOnCommand('fill-form', { id: t }), o.tabId);
export const said = (o: Open): Promise<State[]> => h.worker.evaluate(async (t) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: t, frameIds: [0] }, func: () => (globalThis as { jhSaid?: unknown[] }).jhSaid });
  return (r.result ?? []) as never;
}, o.tabId);
export const when = async (o: Open, ok: (s: State) => boolean, ms = 40_000) => (await until(async () => (await said(o)).at(-1)!, (s) => !!s?.entries && ok(s), ms));
export const named = (o: Open, name: string, ms?: number) => when(o, (s) => s.name === name, ms);
export const entry = (s: State, label: string) => s.entries.find((e) => e.label.startsWith(label))!;

/** Our own drawn things in one document: the bar in the top one, the tags in the filled one. */
export const ours = (o: Open, frameId: number) => h.worker.evaluate(async ({ t, frameId }) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: t, frameIds: [frameId] }, func: () => {
    const dom = (chrome as unknown as { dom: { openOrClosedShadowRoot: (el: Element) => ShadowRoot } }).dom;
    return [...document.querySelectorAll<HTMLElement>('[data-jh-corner], [data-jh-tags]')].flatMap((host) =>
      [...dom.openOrClosedShadowRoot(host).querySelectorAll<HTMLElement>('button, [data-k]')].filter((el) => el.checkVisibility()).map((el) => {
        const b = el.getBoundingClientRect();
        return { k: el.dataset['k'] ?? '', label: el.getAttribute('aria-label') ?? '', data: el.dataset['t'] ?? '', x: b.x + b.width / 2, y: b.y + b.height / 2 };
      }));
  } });
  return r.result!;
}, { t: o.tabId, frameId });
let lastPress: unknown;
/** Once in about 130 runs on GitHub "Looks right" never showed, and nothing said why: what is drawn then, and what was pressed before. */
async function missing(o: Open, err: Error): Promise<never> {
  const drawn = async (frameId: number) => (await ours(o, frameId)).map((d) => [d.k, d.label.slice(0, 30), Math.round(d.x), Math.round(d.y)]);
  const page = await o.frame.evaluate(() => [document.activeElement?.tagName, document.hasFocus(), innerWidth, innerHeight, scrollY]);
  throw new Error(`${err.message}: ${JSON.stringify({ lastPress, bar: await drawn(0), tags: o.frameId ? await drawn(o.frameId) : undefined, page, state: (await said(o)).at(-1) })}`, { cause: err });
}
/** A real press, after the 700 ms a control has to have stood there. `inFrame`: a tag, in the filled document. */
export async function click(o: Open, is: { k: string } | { label: RegExp }, inFrame = false): Promise<void> {
  await o.page.bringToFront();
  const find = async () => (await ours(o, inFrame ? o.frameId : 0)).find((d) => ('k' in is ? d.k === is.k : is.label.test(d.label)));
  await until(find, (d) => !!d).catch((err: Error) => missing(o, err));
  await wait(900);
  const d = (await until(find, (x) => !!x))!;
  const at = inFrame && o.frameId !== 0 ? (await o.page.locator('iframe').boundingBox())! : { x: 0, y: 0 };
  await o.page.mouse.click(at.x + d.x, at.y + d.y);
  lastPress = [d.k, Math.round(d.x), Math.round(d.y)];
}

/** What the page's framework holds, after it has drawn itself once more. */
export const held = (o: Open) => o.frame.evaluate(async () => {
  const w = window as unknown as { redraw?: () => void; held: () => Record<string, unknown> };
  w.redraw?.();
  await new Promise((r) => setTimeout(r, 50));
  return w.held();
});
export const sent = (o: Open) => o.frame.evaluate(() => (window as unknown as { __sent: Record<string, unknown>[] }).__sent);
/** The bytes the page's file input holds. */
export const fileIn = (o: Open) => o.frame.evaluate(async () => {
  const f = document.querySelector<HTMLInputElement>('input[type=file]')!.files?.[0];
  return f ? { name: f.name, bytes: Array.from(new Uint8Array(await f.arrayBuffer())) } : null;
});

export const ESSAY = 'Fake essay draft.';
export const NAME = 'Nadia Okafor';
export const EMAIL = 'nadia@example.test';
export const PHONE = '+1 415 555 2671';
export const YES_NO = 'ffa8fd47-46f4-4545-a9e6-efcc6fec85d7';
export const CARD = 'cards[ce1d180e-c50b-4e54-9495-864936482662]';
export type Held = Record<string, unknown>;
/** A vendor's form: what its framework holds after our fill, what Undo cannot take back, and what the person adds. */
export type Vendor = {
  url: string; framed: string; filled: Held; stuck: Held; why: string;
  /** The required fields that are left, filled by the person before their Submit, and what that adds. */
  theirs: (o: Open) => Promise<void>; added: Held;
};
export const ASHBY_FORM: Vendor = {
  url: ASHBY, framed: ASHBY, why: 'why',
  filled: { _systemfield_name: NAME, _systemfield_email: EMAIL, _systemfield_resume: 'cv.pdf', phone: PHONE, why: ESSAY, proud: ESSAY, [YES_NO]: true },
  stuck: { [YES_NO]: true },
  theirs: async (o) => { await o.frame.getByLabel('I agree').check(); },
  added: { '84aa6865-875f-46f1-b621-1da6afc051d3_b8b84bc4-a847-41c7-b1b0-8b4b7df06d19': expect.any(String) },
};
export const LEVER_FORM: Vendor = {
  url: LEVER, framed: LEVER, why: 'why',
  filled: { resume: 'cv.pdf', name: NAME, email: EMAIL, phone: PHONE, [`${CARD}[field3]`]: ESSAY, [`${CARD}[field4]`]: 'No', why: ESSAY, proud: ESSAY },
  stuck: { [`${CARD}[field4]`]: 'No' },
  theirs: async (o) => {
    await o.frame.locator(`[name="${CARD}[field8]"]`).selectOption('Yes');
    await o.frame.getByLabel('Submit Application').check();
  },
  added: { [`${CARD}[field8]`]: 'Yes', 'cards[96aa0785-5450-4c7d-ad23-b954289c8404][field8]': 'Submit Application' },
};
export const GH_FORM: Vendor = {
  url: GH, framed: GH_EMBED, why: 'why',
  filled: { first_name: 'Nadia', last_name: 'Okafor', email: EMAIL, phone: PHONE, resume: 'cv.pdf', why: ESSAY, proud: ESSAY, sponsorBox: 'No' },
  stuck: {},
  theirs: async (o) => { await o.frame.locator('#consent').check(); },
  added: { consent: true },
};
/** Without what is empty: React keeps '' and false where nothing was ever put. */
export const some = (v: Held) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x !== false));
export const holds = async (o: Open) => some(await held(o));
export const essays = (s: State) => s.entries.filter((e) => e.label.startsWith('Why do you') || e.label.startsWith('Tell us about'));

/** Holds the extension's polls, so the long answers are still being written when the test acts. */
export async function holdPolls(): Promise<() => Promise<void>> {
  const held: Route[] = [];
  const match = `${API}/api/fill/**`;
  await h.context.route(match, (r) => (r.request().method() === 'GET' ? void held.push(r) : r.continue()));
  return async () => {
    await h.context.unroute(match);
    for (const r of held.splice(0)) await r.continue().catch(() => undefined);
  };
}
export const withoutEssays = Object.fromEntries(Object.entries(ASHBY_FORM.filled).filter(([k]) => k !== 'why' && k !== 'proud'));


/** The hooks of each file's own `describe`. */
export function setup(): void {
  beforeAll(async () => {
    const react = await iife('fixtures/forms/captured.ts', 'Cap');
    const gh = greenhousePage(react, await rsRealScript());
    Object.assign(pages, { [ASHBY]: ashbyPage(react), [LEVER]: leverPage(), [GH]: gh, [GH_EMBED]: gh, [GH_NEW]: gh });
    api = realApi();
    await api.start();
    await seed(api);
    h = await launchWithExtension({ address: API });
    const vendor = (r: Route) => {
      const request = r.request();
      if (request.method() !== 'GET') posted.push(request.url());
      return r.fulfill({ contentType: 'text/html; charset=utf-8', body: pages[request.url()] ?? '' });
    };
    for (const host of ['jobs.ashbyhq.com', 'jobs.lever.co', 'job-boards.greenhouse.io']) await h.context.route(`https://${host}/**`, vendor);
  }, 120_000);
  afterAll(async () => {
    await h?.close();
    await api?.close();
  });
  beforeEach(async () => {
    posted.length = 0;
    await h.worker.evaluate(async (sites) => {
      await chrome.storage.session.clear();
      await chrome.storage.local.set({ fillSites: sites });
    }, SITES);
  });
  afterEach(async () => {
    for (const p of open.splice(0)) await p.close();
  });
}

/** A whole application: filled, checked, changed, undone, put back, and sent once by the person's own Submit. */
export async function wholeForm(v: Vendor, framed: boolean): Promise<void> {
  const o = await load(framed ? v.framed : v.url, framed);
  await press(o);
  const done = await named(o, 'done');
  expect(await holds(o)).toEqual(v.filled);
  const file = await fileIn(o);
  expect([file?.name, Buffer.from(file?.bytes ?? []).equals(PDF)]).toEqual(['cv.pdf', true]);

  for (let left = done.counts.check; left > 0; left--) {
    await click(o, { k: 'next' });
    await click(o, { label: /^Looks right: / }, true);
    await when(o, (s) => s.counts.check === left - 1);
  }
  expect(done.counts.check).toBeGreaterThan(1);

  const why = o.frame.locator(`[name=${v.why}]`);
  await why.click();
  await o.page.keyboard.press('Control+End');
  await o.page.keyboard.type(' Truly.');
  await why.blur();
  await when(o, (s) => entry(s, 'Why do you').state === 'edited');
  const changed = { ...v.filled, [v.why]: `${ESSAY} Truly.` };
  expect(await holds(o)).toEqual(changed);

  await click(o, { k: 'undo' });
  await named(o, 'undone');
  expect(await holds(o)).toEqual({ ...v.stuck, [v.why]: `${ESSAY} Truly.` });

  await click(o, { k: 'back' });
  await named(o, 'done');
  await until(() => holds(o), (x) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(changed).sort()));

  expect([await sent(o), posted]).toEqual([[], []]);
  await v.theirs(o);
  await o.frame.locator('#send').click();
  const all = await until(() => sent(o), (x) => x.length > 0);
  await wait(1_000);
  expect((await sent(o)).map(some)).toEqual([{ ...changed, ...v.added }]);
  expect([all.length, posted]).toEqual([1, []]);
}
