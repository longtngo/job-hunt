// Shared real-Chrome harness for apps/extension/test/*.chrome.spec.ts.
//
// Two rules this file exists to enforce:
//  - It drives dist/apps/extension, so `pnpm nx build extension` must have run first (the Nx `test` target
//    dependsOn `build`). DIST is resolved from this file, not the cwd: vitest runs with its own root.
//  - No test can reach prod (invariant 7). The seeded address is the fake API's own origin, and any request to
//    a prod host - a page navigation OR a service-worker fetch, both measured to be intercepted by
//    context.route - is aborted, recorded, and makes close() throw.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { JOB_LINK_RULES, PAIRING_CHALLENGE_HEADER, PAIRING_HEADER, PAIRING_PORTS } from '@jh/shared';
import { nodeProof } from './proof';

// Three levels up from test/harness.ts: test/ -> extension/ -> apps/ -> the workspace root.
export const DIST = fileURLToPath(new URL('../../../dist/apps/extension', import.meta.url));

if (!existsSync(join(DIST, 'manifest.json'))) {
  // Without this the failure surfaces 20 s later as a service-worker timeout, which points nowhere near the cause.
  throw new Error(`extension build missing at ${DIST}; run: pnpm nx build extension`);
}

/** Never touched by a test: any `*.ts.net` host, loopback prod ports, and (outside Tailscale) `JH_PROD_HOSTS`. */
const PROD_PORTS = ['4200', '3340'];

const bareHost = (host: string): string => host.trim().toLowerCase().replace(/\.$/, '');

function isProdUrl(url: URL): boolean {
  const host = bareHost(url.hostname);
  if (host.endsWith('.ts.net')) return true;
  const listed = (process.env.JH_PROD_HOSTS ?? '').split(',').map(bareHost).filter(Boolean);
  if (listed.includes(host)) return true;
  return (host === '127.0.0.1' || host === 'localhost') && PROD_PORTS.includes(url.port);
}

export type ConsoleLine = { text: string; location: string };

export type ApiRequest = { method: string; path: string; headers: NodeJS.Dict<string | string[]>; body: string };

export type FakeApi = {
  origin: string;
  requests: ApiRequest[];
  /** Answers POST /api/jobs with this status instead of 201. */
  postStatus: number | null;
  /** When true, POST /api/jobs never answers, so the caller sees a network error. */
  hangPost: boolean;
  /** Answers POST /api/jobs only after this many milliseconds. A round trip long enough for the page's own
   *  reconcile batch to run while the request is in flight (measured: the plus's recorded href moves underneath it). */
  postDelayMs: number;
  /** The links the app has: a plus lookup (a dry run with links) is answered from it and kept in `lookups`, not `requests`. */
  known: Set<string>;
  lookups: string[][];
  /** Holds each lookup until it resolves. */
  lookupGate: Promise<void> | null;
  /** Answers GET /api/job-link-rules with this status instead of 200. */
  rulesStatus: number;
  /** Answers GET /api/job-link-rules only after this many milliseconds, so concurrent callers overlap on the wire. */
  rulesDelayMs: number;
  /** Answers GET /api/job-link-rules with this body instead of the repo's list. `null` = the repo list. */
  rulesBody: unknown;
  /** The desktop app's pairing key: proves challenges with it and refuses any other. `null` = no pairing. */
  pairingKey: string | null;
  /** Stops listening: later connections are refused. */
  stopListening: () => void;
  close: () => Promise<void>;
};

/** Binds a loopback port that is not a prod port, so the harness never aborts its own server. */
async function listenOnLoopback(server: Server, own: Set<string>): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (!isProdUrl(new URL(origin))) {
      own.add(origin);
      return origin;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  throw new Error('could not bind a loopback port that is not a prod port');
}

/** The two routes the extension calls, recording every request. */
export async function startFakeApi(own = new Set<string>()): Promise<FakeApi> {
  const requests: ApiRequest[] = [];
  const api: FakeApi = {
    origin: '',
    requests,
    postStatus: null,
    hangPost: false,
    postDelayMs: 0,
    known: new Set(),
    lookups: [],
    lookupGate: null,
    rulesStatus: 200,
    rulesDelayMs: 0,
    rulesBody: null,
    pairingKey: null,
    stopListening: () => undefined,
    close: async () => undefined,
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const asked = path === '/api/jobs' ? (JSON.parse(body || '{}') as { urls?: string[]; dryRun?: boolean }) : {};
      // A paired app is never to be asked: such a lookup is counted below, with every other request.
      if (asked.dryRun && asked.urls?.length && !api.pairingKey) {
        const urls = asked.urls;
        api.lookups.push(urls);
        const has = (url: string): boolean => api.known.has(url);
        void Promise.resolve(api.lookupGate).then(() => {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ created: [], new: urls.filter((u) => !has(u)), duplicates: urls.filter(has).map((url) => ({ url, id: 1, status: 'done' })), archived: [], invalid: [], repeatedInBatch: [] }));
        });
        return;
      }
      requests.push({ method: req.method ?? '', path, headers: req.headers, body });
      const reply = (status: number, value: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const nonce = req.headers[PAIRING_CHALLENGE_HEADER];
      if (typeof nonce === 'string') {
        if (api.pairingKey && req.method === 'GET' && path === '/api/job-link-rules') {
          return reply(200, { proof: nodeProof(api.pairingKey, (server.address() as AddressInfo).port, nonce) });
        }
        return reply(403, { statusCode: 403, message: 'Missing shell token' });
      }
      const key = req.headers[PAIRING_HEADER];
      if (key !== undefined && key !== api.pairingKey) return reply(403, { statusCode: 403, message: 'pairing: key' });
      if (req.method === 'GET' && path === '/api/job-link-rules') {
        const answer = (): void => {
          res.writeHead(api.rulesStatus, { 'content-type': 'application/json' });
          res.end(JSON.stringify(api.rulesBody ?? JOB_LINK_RULES.map(({ id, pattern }) => ({ id, pattern }))));
        };
        if (api.rulesDelayMs > 0) setTimeout(answer, api.rulesDelayMs);
        else answer();
        return;
      }
      if (req.method === 'POST' && path === '/api/jobs') {
        if (api.hangPost) return; // never answer: the send sees a network error
        const status = api.postStatus ?? 201;
        let sent = '';
        if (status === 201) {
          let url = '';
          try {
            url = String((JSON.parse(body) as { urls?: string[] }).urls?.[0] ?? '');
          } catch {
            url = '';
          }
          sent = JSON.stringify({ created: url ? [url] : [] });
        } else {
          sent = JSON.stringify({ error: 'refused' });
        }
        const answer = (): void => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(sent);
        };
        // The status and body are read when the request arrives, so a spec can change them between two sends.
        if (api.postDelayMs > 0) setTimeout(answer, api.postDelayMs);
        else answer();
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  api.origin = await listenOnLoopback(server, own);
  api.stopListening = () => server.close();
  api.close = async () => {
    server.closeAllConnections();
    // stopListening() may already have closed it; close() on a non-listening server never calls back.
    await new Promise<void>((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
  };
  return api;
}

export type Harness = {
  context: BrowserContext;
  worker: Worker;
  api: FakeApi;
  /** Every console message the browser reported, from the worker and from content scripts alike. */
  consoleLines: ConsoleLine[];
  /** Requests aborted because they aimed at a prod host. Non-empty makes close() throw. */
  prodHits: string[];
  /** Requests aborted because they aimed at a fixed desktop port, where a real app may be listening. */
  fixedHits: string[];
  /** Serves `html` on its own loopback port and returns that origin. */
  serveFixture: (html: string) => Promise<string>;
  /** Resolves with the first console line matching, or throws after `timeoutMs`. */
  waitForConsole: (match: (line: ConsoleLine) => boolean, timeoutMs?: number) => Promise<ConsoleLine>;
  /** True when the install-time Options tab was seen and closed during launch (so every spec starts with none). */
  optionsOpenedAtLaunch: boolean;
  close: () => Promise<void>;
};

export async function launchWithExtension(opts: { address?: string; bfcache?: boolean } = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'jh-ext-'));
  const own = new Set<string>();
  const api = await startFakeApi(own);

  const context = await chromium.launchPersistentContext(dir, {
    // headless:false plus --headless=new: Playwright's old headless mode stops an MV3 extension from loading
    // at all (measured). No `channel` is set, and the executable is Playwright's bundled Chromium.
    headless: false,
    // Playwright turns the back and forward cache off; a person's Chrome has it on.
    ...(opts.bfcache && { ignoreDefaultArgs: ['--disable-back-forward-cache'] }),
    args: ['--headless=new', `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });

  const consoleLines: ConsoleLine[] = [];
  // One listener only. context.on('console') already reports the worker's AND the content scripts' messages
  // (measured); adding page.on('console') as well double-counts every line.
  context.on('console', (m) => consoleLines.push({ text: m.text(), location: m.location()?.url ?? '' }));

  const prodHits: string[] = [];
  await context.route(
    (url: URL) => !own.has(url.origin) && isProdUrl(url),
    async (route) => {
      prodHits.push(route.request().url());
      await route.abort('blockedbyclient');
    },
  );

  // Discovery asks every fixed port: none of that may reach a real app on this machine.
  const fixedHits: string[] = [];
  await context.route(
    (url: URL) => !own.has(url.origin) && url.hostname === '127.0.0.1' && (PAIRING_PORTS as readonly number[]).includes(Number(url.port)),
    async (route) => {
      fixedHits.push(route.request().url());
      await route.abort('blockedbyclient');
    },
  );

  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
  await worker.evaluate((address: string) => chrome.storage.local.set({ address }), opts.address ?? api.origin);

  // Every --load-extension launch fires onInstalled 'install', which opens Options in Playwright's initial
  // about:blank tab (no `page` event fires), so poll. Closing it keeps every spec's tab counts its own.
  let optionsOpenedAtLaunch = false;
  for (const started = Date.now(); !optionsOpenedAtLaunch; ) {
    const tab = context.pages().find((p) => p.url().endsWith('/options.html'));
    if (tab) {
      await tab.close();
      optionsOpenedAtLaunch = true;
    } else if (Date.now() - started > 10_000) {
      throw new Error('the install-time Options tab never opened');
    } else {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const fixtureServers: Server[] = [];
  const serveFixture = async (html: string): Promise<string> => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    const origin = await listenOnLoopback(server, own);
    fixtureServers.push(server);
    return origin;
  };

  const waitForConsole = async (match: (line: ConsoleLine) => boolean, timeoutMs = 10_000): Promise<ConsoleLine> => {
    const started = Date.now();
    for (;;) {
      const hit = consoleLines.find(match);
      if (hit) return hit;
      if (Date.now() - started > timeoutMs) {
        throw new Error(`no console line matched within ${timeoutMs}ms; saw: ${consoleLines.map((l) => l.text).join(' | ')}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  let closed = false;
  const close = async (): Promise<void> => {
    if (!closed) {
      closed = true;
      try {
        await api.close();
        await Promise.all(fixtureServers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
        await context.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    if (prodHits.length > 0) {
      throw new Error(`invariant 7: this test reached a prod host: ${prodHits.join(', ')}`);
    }
  };

  return { context, worker, api, consoleLines, prodHits, fixedHits, serveFixture, waitForConsole, optionsOpenedAtLaunch, close };
}

/**
 * Seeds the rule list the way a real install does, for a spec whose pages need plus signs.
 *
 * The worker's install-time fetch runs before a test can seed an address, so `rules` is still absent when the
 * first page loads and its content script gets `state.rules === null` - which correctly means no plus signs. The
 * worker exposes `jhRefreshRules` for exactly this gap (see the comment at the bottom of background.ts).
 */
export async function seedRules(worker: Harness['worker']): Promise<void> {
  await worker.evaluate(async () => {
    const g = globalThis as Record<string, unknown>;
    const fn = g.jhRefreshRules as (() => Promise<unknown>) | undefined;
    if (!fn) throw new Error('jhRefreshRules is not exposed on the worker');
    await fn();
  });
  // Loud rather than mysterious: a spec that saw no plus signs would otherwise look like a content-script defect.
  const stored = (await worker.evaluate(() => chrome.storage.local.get('rules'))) as { rules?: unknown[] };
  if (!Array.isArray(stored.rules) || stored.rules.length === 0) {
    throw new Error(`seedRules: the worker stored no rules: ${JSON.stringify(stored)}`);
  }
}

/**
 * Makes the worker refuse to answer `state` requests, so a content script takes its `chrome.runtime.lastError`
 * branch. Test-only hook; see `setRefuseState` in background.ts. No real worker state produces that branch.
 */
export async function refuseState(worker: Harness['worker'], on = true): Promise<void> {
  await worker.evaluate((value: boolean) => {
    const g = globalThis as Record<string, unknown>;
    const fn = g.jhRefuseState as ((v: boolean) => void) | undefined;
    if (!fn) throw new Error('jhRefuseState is not exposed on the worker');
    fn(value);
  }, on);
}

/**
 * Makes the worker refuse to answer `send` requests, so a content script takes its `chrome.runtime.lastError` branch
 * mid-send. Test-only hook; see `setRefuseSend` in background.ts. It stands in for Chrome's real worker stop, which a
 * Playwright test cannot call; no real worker state produces that branch.
 */
export async function refuseSend(worker: Harness['worker'], on = true): Promise<void> {
  await worker.evaluate((value: boolean) => {
    const g = globalThis as Record<string, unknown>;
    const fn = g.jhRefuseSend as ((v: boolean) => void) | undefined;
    if (!fn) throw new Error('jhRefuseSend is not exposed on the worker');
    fn(value);
  }, on);
}

/** The content script's own `matched` count, read in its isolated world. Test-only hook; see content.ts. */
export async function matchedCount(page: Page): Promise<number> {
  const v = await evaluateInContentWorld(page, () => {
    const g = globalThis as Record<string, unknown>;
    const fn = g.jhMatchedCount as (() => number) | undefined;
    return typeof fn === 'function' ? fn() : -1;
  });
  return typeof v === 'number' ? v : -1;
}

/**
 * Evaluates in a page's content-script isolated world, which is the only context of a normal page where
 * `chrome.runtime` exists (measured: the main world has `chrome.runtime` undefined, and so does Playwright's own
 * utility world). This is how a spec drives the worker exactly as the extension's content script does.
 *
 * The world is found by origin: the extension's is `chrome-extension://<id>`, Playwright's is the page's.
 */
export async function evaluateInContentWorld(
  page: Page,
  fn: (...args: unknown[]) => unknown,
  ...args: unknown[]
): Promise<unknown> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const contexts: Array<{ id: number; auxData?: { isDefault?: boolean }; origin?: string }> = [];
    cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
    await cdp.send('Runtime.enable');
    const find = () => contexts.find((c) => c.auxData?.isDefault === false && c.origin?.startsWith('chrome-extension://'));
    let world = find();
    for (let i = 0; i < 100 && !world; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      world = find();
    }
    if (!world) throw new Error('no content-script world on this page: is the extension loaded?');
    // fn.toString() is the transformed JS source, so type annotations are already gone.
    const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a) ?? 'undefined').join(', ')})`;
    const r = await cdp.send('Runtime.evaluate', {
      expression,
      contextId: world.id,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(`content-world evaluate threw: ${r.exceptionDetails.text ?? 'unknown'}`);
    return r.result?.value;
  } finally {
    await cdp.detach();
  }
}

/**
 * Holds back the content script's next frame, in which it re-reads the links a page changed, until `release` runs it. What happens in
 * between, such as a click, is certain to come before that re-read; otherwise the two race, and on a busy machine the frame wins every time.
 * `release` answers how many re-reads waited: 0 means the page changed nothing it watches.
 */
export async function holdFrames(page: Page): Promise<() => Promise<number>> {
  await evaluateInContentWorld(page, () => {
    const g = globalThis as unknown as { held: { frames: FrameRequestCallback[]; own: typeof requestAnimationFrame }; requestAnimationFrame: unknown };
    g.held = { frames: [], own: requestAnimationFrame };
    g.requestAnimationFrame = (f: FrameRequestCallback) => g.held.frames.push(f);
  });
  return async () =>
    (await evaluateInContentWorld(page, () => {
      const g = globalThis as unknown as { held: { frames: FrameRequestCallback[]; own: typeof requestAnimationFrame }; requestAnimationFrame: unknown };
      g.requestAnimationFrame = g.held.own;
      for (const f of g.held.frames) requestAnimationFrame(f);
      return g.held.frames.length;
    })) as number;
}
