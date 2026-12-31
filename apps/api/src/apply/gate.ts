import { BlockList, isIP } from 'node:net';
import type { BrowserContext, CDPSession, Page } from 'playwright';
import { within } from '../reader/linkedin-lane';
import { privateAddress } from '../search/liveness';
import { ASHBY_DRAFT_OPS, ASHBY_LOOKUP_OP } from './ashby-ops';

export type GateWindow = 'none' | 'nav' | 'release' | 'user';
type Verdict = 'pass' | 'fail' | '204';
export type Pass = {
  requestId: string;
  method: string;
  host: string;
  path: string;
  resourceType: string;
  topLevel: boolean;
  window: GateWindow;
  carries: boolean;
  /** An Ashby autosave, upload or location lookup (design §4): continued in any window, never a send, and it keeps no body. */
  draft?: true;
  /** The draft is Ashby's location lookup (a read): not waited on, not in the record, not a carrying save. */
  lookup?: true;
  /** A carrying non-GET's body, or one onUserPost asked for, kept for the run's record of what went (a few per run). */
  body?: { text: string; contentType?: string };
  status: number | null;
  at: number;
  respondedAt: number | null;
};
export type GateEvent = { verdict: Verdict; method: string; host: string; path: string; resourceType: string; window: GateWindow; at: number };
/** What the run is told about a request the person may have sent it: `path` is the pathname alone. Nothing else of the request is carried (no query, body or header value: they can hold personal data), so this is all a log line may name. */
export type UserRequest = { method: string; host: string; path: string; resourceType: string };

/**
 * The gate's rule (design §4, I1). Fails closed: an unknown method or resource type is treated as a non-GET, and only a
 * GET is ever let through outside a send window, except a subresource POST that is a read-only GraphQL query while the
 * run is `untouched` (no fill, no filled value and no send window yet): Ashby loads its form that way.
 */
export function decide(
  r: { method: string; resourceType: string; topLevel: boolean; graphqlQuery?: boolean },
  s: { window: GateWindow; firstFill: boolean; untouched?: boolean },
): Verdict {
  if (s.window === 'release' || s.window === 'user') return 'pass';
  const doc = r.resourceType === 'Document' && r.topLevel;
  if (r.method !== 'GET') return doc ? '204' : r.method === 'POST' && r.graphqlQuery === true && s.untouched === true && !s.firstFill ? 'pass' : 'fail';
  if (doc && s.firstFill && s.window !== 'nav') return '204';
  return 'pass';
}

/** A request header's value, its name matched case-insensitively (`name` lower-case). */
const header = (headers: Record<string, string>, name: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];

/** A real `\u` escape in a JSON body (an odd run of backslashes before `u`): it can spell a keyword or key the raw-text guards look for. An escaped backslash then `u` (a path like C:\\users) is not one. */
const hasEscape = (body: string) => /(?<!\\)(?:\\\\)*\\u/.test(body);

/** The body parsed when it is a JSON object (not an array, scalar or bad JSON), else null. */
function jsonObject(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The top-level keys of a body already parsed as a JSON object (jsonObject), as written: escapes not decoded, duplicates kept. */
function rawKeys(body: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  // Valid JSON (checked above): a string token, then `:` when it is a key; brackets track the depth.
  for (const m of body.matchAll(/"(?:[^"\\]|\\.)*"(?=\s*(:)?)|[{[]|[}\]]/g)) {
    if (m[0] === '{' || m[0] === '[') depth++;
    else if (m[0] === '}' || m[0] === ']') depth--;
    else if (depth === 1 && m[1]) keys.push(m[0].slice(1, -1));
  }
  return keys;
}

/**
 * Whether a body already parsed as a JSON object has only the standard top-level keys as written (operationName, variables,
 * query), none twice: a `documentId` or persisted-query hash may run in place of `query`, and a hidden second `query` could
 * be the one the server runs. Only top-level keys are checked: a nested `operationName` (inside variables) is deliberately ignored.
 */
function standardKeys(body: string): boolean {
  const keys = rawKeys(body);
  return new Set(keys).size === keys.length && keys.every((k) => k === 'operationName' || k === 'variables' || k === 'query');
}

const ASHBY_ORIGIN = 'https://jobs.ashbyhq.com';

/** The resume-upload buckets that pass as a draft: each is paired with the one page origin that posts to it. */
const UPLOAD_BUCKETS: readonly { origin: string; host: string }[] = [
  { origin: ASHBY_ORIGIN, host: 'ashbyhq-infra-prd-main-app-uploaded-files-us-east-1.s3.us-east-1.amazonaws.com' },
  { origin: 'https://job-boards.greenhouse.io', host: 'grnhse-prod-jben-us-east-1.s3.amazonaws.com' },
];

/**
 * Whether a request is a draft (never a send): one of Ashby's (design §4: an autosave, upload handle or file link GraphQL
 * mutation, or the location lookup query, whose query is exactly the pinned text), or a resume's multipart POST to an upload bucket (UPLOAD_BUCKETS: Ashby's or Greenhouse's), from that bucket's page.
 * Positive match only; anything else is not a draft.
 */
export function draftOf(r: { url: string; method: string; resourceType: string; headers: Record<string, string>; postData?: string }): boolean {
  if (r.method !== 'POST' || (r.resourceType !== 'XHR' && r.resourceType !== 'Fetch')) return false;
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.port !== '') return false;
  const origin = header(r.headers, 'origin');
  const contentType = header(r.headers, 'content-type') ?? '';
  if (UPLOAD_BUCKETS.some((b) => b.origin === origin && b.host === u.hostname)) return u.pathname === '/' && u.search === '' && /^multipart\/form-data\s*(;|$)/i.test(contentType);
  if (origin !== ASHBY_ORIGIN || u.hostname !== 'jobs.ashbyhq.com' || u.pathname !== '/api/non-user-graphql' || !/^application\/json\s*(;|$)/i.test(contentType)) return false;
  const body = r.postData ?? '';
  // Keys spelled with an escape are not standard as written. Values are not searched: an answer may hold any text.
  const parsed = jsonObject(body);
  if (!parsed || !standardKeys(body)) return false;
  const op = parsed['operationName'];
  // The URL names the operation too (or nothing): a `?query=` or a second parameter is something the server may read instead.
  if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(ASHBY_DRAFT_OPS, op)) return false;
  if (u.search !== '' && u.search !== `?op=${encodeURIComponent(op)}`) return false;
  return parsed['query'] === ASHBY_DRAFT_OPS[op];
}

/**
 * Whether a request is a CORS preflight for a resume upload (never a send: an OPTIONS has no body and carries no form data): an
 * OPTIONS with no body that asks for POST (`Access-Control-Request-Method`), to a bucket's root from the page origin paired
 * with it (UPLOAD_BUCKETS), the same match draftOf makes on the POST that follows. The content type is not in a preflight
 * (only in the POST), so this cannot tell a resume from other form data; the POST is judged by draftOf on its own.
 * A preflight from the page whose attach is allowed passes in the handler instead.
 */
export function preflightOf(r: { url: string; method: string; resourceType: string; headers: Record<string, string>; postData?: string }): boolean {
  if (!isPreflight(r)) return false;
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    return false;
  }
  const origin = header(r.headers, 'origin');
  return u.protocol === 'https:' && u.port === '' && u.pathname === '/' && u.search === '' && UPLOAD_BUCKETS.some((b) => b.origin === origin && b.host === u.hostname);
}

/** A CORS preflight asking for POST: an OPTIONS from a script (XHR or Fetch) with no body. */
const isPreflight = (r: { method: string; resourceType: string; headers: Record<string, string>; postData?: string }) =>
  r.method === 'OPTIONS' && ['XHR', 'Fetch'].includes(r.resourceType) && !r.postData && header(r.headers, 'access-control-request-method') === 'POST';

/** Ashby's own mutations that are neither a draft save nor the final submit: a cookie-consent record and file edits. */
const ASHBY_NON_SEND_OPS: ReadonlySet<string> = new Set([
  'ApiRecordCookieConsent',
  'ApiRemoveFileFromFormValue',
  'ApiAddManyFilesToFormValue',
  'ApiAutofillApplicationFormWithUploadedResume',
]);

/**
 * Whether a POST body is one of the non-send ops: a JSON object whose top-level keys are only operationName, variables and
 * query, none twice, with no `\u` escape, whose
 * `operationName` is a listed op and whose query is that one mutation, `mutation <op>`, naming no other mutation or
 * subscription anywhere (a comment included).
 * ponytail: the query's shape is checked, not its exact text: the four ops' texts were never captured (only the draft ops'
 * were), so `mutation ApiRecordCookieConsent { <a submit field> }` still reads as consent.
 * Upgrade path: capture the four texts from Ashby's page and pin them like ASHBY_DRAFT_OPS (`query === pinned`).
 */
function isNonSendOp(body: string | undefined): boolean {
  if (!body) return false;
  const parsed = jsonObject(body);
  // Any \u escape, even in a value, is refused: a refused body counts as a send (the run asks), the safe side.
  if (!parsed || hasEscape(body) || !standardKeys(body)) return false;
  const { operationName: op, query: q } = parsed;
  if (typeof op !== 'string' || !ASHBY_NON_SEND_OPS.has(op) || typeof q !== 'string') return false;
  return /^\s*mutation\s+(\w+)\s*[({]/.exec(q)?.[1] === op && q.match(/\b(mutation|subscription)\b/gi)?.length === 1;
}

/** A URL parameter name some server reads as the operation: decoded, trimmed, cut at a `[` or `.` (PHP, qs and Rack nest those); a malformed escape counts. */
const opParam = (raw: string) => {
  let k: string;
  try {
    k = decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return true;
  }
  const name = /^(query|id|documentid|doc_id|queryid|extensions)$/i;
  // PHP also rewrites a space, `.` or `[` in a name to `_` (`doc.id` reaches it as `doc_id`).
  return name.test(k.trim().split(/[[.]/)[0]!) || name.test(k.trim().replace(/[ .[]/g, '_'));
};

/**
 * Whether a POST body is one read-only GraphQL request: a JSON object with a `query` string that starts with `query` or
 * `{` and names no mutation or subscription anywhere, in the parsed string or the raw body, which has no \u escape (a
 * field so named fails it: the safe side).
 */
export function isGraphqlQuery(body: string | undefined, contentType: string | undefined, url?: string): boolean {
  if (!body || !/^application\/json\s*(;|$)/i.test(contentType ?? '')) return false;
  // Some servers read the operation from the URL before the body: a URL parameter that can name one fails.
  if (url !== undefined && new URL(url).search.slice(1).split(/[&;]/).some((pair) => opParam(pair.split('=')[0]!))) return false;
  // The raw body too: a duplicate `query` key (JSON.parse keeps the last; a server may keep the first) or a \u escape could
  // hide a mutation from the parsed string.
  // An escape pair (`\n`, `\t`) is read as a space, so a keyword right after one still has a word boundary.
  if (hasEscape(body) || /\b(mutation|subscription)\b/i.test(body.replace(/\\./g, ' '))) return false;
  // A persisted-query hash in any copy of `extensions` (a duplicate key hides the first from the parse).
  if (/"persistedQuery"/i.test(body)) return false;
  const parsed = jsonObject(body);
  if (!parsed) return false;
  // Only the standard keys: any other (`id`, `documentId`, `doc_id`) may name a stored operation a server runs in place of `query`.
  if (!Object.keys(parsed).every((k) => k === 'query' || k === 'operationName' || k === 'variables' || k === 'extensions')) return false;
  const q = parsed['query'];
  if (typeof q !== 'string') return false;
  // Leading comment lines skipped for the start; the forbidden words are searched in the raw text (a `#` inside a string
  // literal would otherwise hide what follows it).
  const head = q.replace(/^(?:\s*#[^\n\r]*)*/, '').trimStart();
  return /^(query\b|\{)/.test(head) && !/\b(mutation|subscription)\b/i.test(q);
}

/**
 * Whether a request body carries a filled value (I12): the raw body, the urlencoded-decoded body (not for multipart,
 * where `+` and `%` are literal) and every string of a JSON body are searched. Values under 2 characters never count.
 */
export function carries(body: string, contentType: string | undefined, values: string[]): boolean {
  const texts = [body, ...jsonStrings(body)];
  if (!contentType?.toLowerCase().startsWith('multipart/')) texts.push(body.split('&').map((pair) => pair.split('=').map(formDecode).join('=')).join('&'));
  return values.some((v) => v.length >= 2 && texts.some((t) => t.includes(v)));
}

function formDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s; // a stray `%`: the raw text is still searched
  }
}

function jsonStrings(body: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (typeof x === 'string') out.push(x);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(parsed);
  return out;
}

/** Loopback and the unspecified address (which reaches loopback on Linux), in every spelling Chrome normalises a URL to. */
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('0.0.0.0', 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');
LOOPBACK.addAddress('::', 'ipv6'); // ::ffff:127.x and ::ffff:0:0 match the ipv4 rules

/** An address as Network.responseReceived reports it (an IPv6 one may be bracketed): non-public is the search's private-address rule, a non-IP is not an address. */
export const nonPublic = (address: string): boolean => {
  const a = address.replace(/^\[|\]$/g, '');
  return isIP(a) !== 0 && privateAddress(a);
};

function isLoopback(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  const v = isIP(h);
  return v !== 0 && LOOPBACK.check(h, v === 4 ? 'ipv4' : 'ipv6');
}

/** Page.getFrameTree answers in a few ms; it can stall while that page swaps process, so it is bounded (then fail closed). */
const FRAME_TREE_MS = 2000;
/** The redirect statuses Chrome follows (with a location header), per the Fetch domain's requestPaused docs. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * The apply browser's one network gate: a browser-level CDP Fetch handler that sees every target's requests (pages,
 * popups' first request, cross-site iframes, workers, sends during page close). Outside a send window it aborts every
 * non-GET (the exception: an Ashby draft, an autosave, upload or location lookup, passes in any window and is recorded as a draft, never a send) and, after the run's first fill, every top-level document; a blocked document gets a 204 so the page and its
 * values stay. Statuses come only from its own record of passes, never from Network events (its 204s show there).
 */
export class Gate {
  private ff = false;
  /** A release or user window has opened this run: from then on only send windows pass a subresource non-GET. */
  private sent = false;
  private win: GateWindow = 'none';
  private values: string[] = [];
  private passList: Pass[] = [];
  /** The passes by request id: the response stage finds its pass here. */
  private passById = new Map<string, Pass>();
  private originList: string[] = [];
  private armed = false;
  /** The one page whose multipart uploads pass as drafts while the user attaches a file (no id: reserved, passes nothing); a token so a replaced clear() is inert. */
  private attach?: { id?: string };
  /** Bumped on every window change, so a stale close() leaves a later window alone. */
  private gen = 0;
  /** The `gen` of the nav window that armUser leaves open (linger()). */
  private lingers = -1;
  /** The open release window: its carrying non-GET passes, and what to run when one of them responds or it ends. */
  private rel?: { ids: Set<string>; responded(): void; end(): void };
  /** Request ids passed in the latest release or user window: what inFlight() and waitPending() wait for. */
  private sendIds = new Set<string>();
  /** Set by the run: a non-GET whose body carries a filled value passed in the user window (it may be the application). */
  onUserSend?: (r: UserRequest) => void;
  /**
   * Set by the run: any non-GET passed in the user window that could be a send, flagged at request time (a pass keeps no
   * body when nothing is carried). Not beacons, CSP reports, preflights, GraphQL reads, non-send ops or drafts. Fired
   * before onUserSend for the same request. Returning `true` keeps the request's body for the record, carried or not.
   */
  onUserPost?: (r: UserRequest) => unknown;
  /** Set by the run: a POST to Ashby's GraphQL URL from an Ashby page, naming one of Ashby's answer-saving draft ops (not the lookup), was blocked: an answer did not save. `op` is that op. */
  onDraftBlocked?: (op: string) => void;
  /** Every decision (pass, fail, 204), in any window. Nothing is kept here: a spec collects them. */
  onEvent?: (e: GateEvent) => void;

  /**
   * `appPorts`: the app's own ports (API, web), never needed by a run (a job URL may redirect to them).
   * `blockPrivate` (real mode; fake mode serves loopback fixtures): a response from a non-public address is aborted.
   */
  constructor(private readonly o: { now?: () => number; windowMinMs?: number; windowCapMs?: number; appPorts?: number[]; blockPrivate?: boolean } = {}) {}

  /**
   * The app itself: a loopback host on one of `appPorts`, or any loopback /api/ path (a web dev server's proxy on a port
   * not listed). Blocked in every window. An unparsable URL is blocked too. A gate given no `appPorts` blocks nothing here.
   */
  blocks(url: string): boolean {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return true;
    }
    const ports = this.o.appPorts;
    if (!ports || !isLoopback(u.hostname)) return false;
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    return ports.includes(port) || u.pathname.startsWith('/api'); // the web proxy's own prefix match
  }

  async install(ctx: BrowserContext): Promise<void> {
    const browser = ctx.browser();
    if (!browser) throw new Error('the gate needs a browser-level CDP session');
    const bc = await browser.newBrowserCDPSession();
    const pageIds = new Set<string>();
    const subframes = new Set<string>();
    const sessions = new WeakMap<Page, Promise<CDPSession>>();
    const learn = (t: { targetId: string; type: string }) => {
      if (t.type === 'page') pageIds.add(t.targetId);
      else if (t.type === 'iframe') subframes.add(t.targetId); // an out-of-process iframe's target id is its frame id
    };
    /** Learns child frames of every open page; a page that does not answer within the bound is skipped. */
    const frameTrees = () =>
      Promise.all(
        ctx.pages().map(async (p) => {
          const session = sessions.get(p) ?? ctx.newCDPSession(p);
          sessions.set(p, session);
          session.catch(() => sessions.get(p) === session && sessions.delete(p)); // a failed attach is tried again next time
          const tree = session.then((s) => s.send('Page.getFrameTree'));
          if (!(await within(tree, FRAME_TREE_MS))) return;
          const r = await tree.catch(() => undefined);
          type Node = { childFrames?: (Node & { frame: { id: string } })[] };
          const walk = (n: Node): void => n.childFrames?.forEach((c) => (subframes.add(c.frame.id), walk(c)));
          if (r) walk(r.frameTree);
        }),
      );
    /** Top-level when the frame is a page target's; a subframe only when known as one. Unknown stays top-level (fail closed). */
    const topLevel = async (frameId: string, resourceType: string): Promise<boolean> => {
      if (pageIds.has(frameId)) return true;
      if (subframes.has(frameId) || resourceType !== 'Document') return false;
      for (const t of (await bc.send('Target.getTargets')).targetInfos) learn(t);
      if (pageIds.has(frameId)) return true;
      await frameTrees();
      return !subframes.has(frameId);
    };

    // The Fetch domain's response stage has no remote address (measured), so each page's own session reports it: a
    // response from a non-public address is aborted (a document: its frame is left on about:blank; anything else: the
    // page's loads stop). The request itself has already left.
    // ponytail: pages only, attached after their first request; a worker or popup's first load is not covered.
    // Upgrade path: auto-attach each target with waitForDebuggerOnStart and enable Network before it runs.
    const watch = (p: Page) => {
      const session = sessions.get(p) ?? ctx.newCDPSession(p);
      sessions.set(p, session);
      session.catch(() => sessions.get(p) === session && sessions.delete(p));
      void session.then(async (s) => {
        s.on('Network.responseReceived', ({ type, frameId, response }) => {
          if (!response.remoteIPAddress || !nonPublic(response.remoteIPAddress)) return;
          const u = new URL(response.url);
          this.onEvent?.({ verdict: 'fail', method: 'GET', host: u.host, path: u.pathname, resourceType: type, window: this.win, at: this.now() });
          void (type === 'Document' ? s.send('Page.navigate', { url: 'about:blank', ...(frameId && { frameId }) }) : s.send('Page.stopLoading')).catch(() => undefined);
        });
        await s.send('Network.enable');
      }).catch(() => undefined);
    };
    if (this.o.blockPrivate) {
      ctx.pages().forEach(watch);
      ctx.on('page', watch);
    }

    bc.on('Target.targetCreated', ({ targetInfo }) => learn(targetInfo));
    bc.on('Target.targetDestroyed', ({ targetId }) => (pageIds.delete(targetId), subframes.delete(targetId)));
    bc.on('Fetch.requestPaused', (e) => {
      void (async () => {
        const { requestId, request } = e;
        if (e.responseStatusCode !== undefined || e.responseErrorReason !== undefined) {
          const p = this.passById.get(requestId);
          if (p) Object.assign(p, { status: e.responseStatusCode ?? null, respondedAt: this.now() });
          // A redirect hop is not the answer: its follow-up request (redirectedRequestId) is tracked instead, below.
          const redirect = REDIRECTS.has(e.responseStatusCode ?? 0) && (e.responseHeaders ?? []).some((h) => h.name.toLowerCase() === 'location');
          if (e.responseStatusCode !== undefined && !redirect && this.rel?.ids.has(requestId)) this.rel.responded();
          return bc.send('Fetch.continueRequest', { requestId });
        }
        // Before anything else: every hop and type, in every window (the API takes the agent's own goto as Sec-Fetch-Site: none).
        if (this.blocks(request.url)) return bc.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        const url = new URL(request.url);
        const contentType = header(request.headers, 'content-type');
        // A draft is never a send: it skips sendIds, rel and onUserSend, and keeps no body.
        const attach = this.attach !== undefined && this.attach.id === e.frameId && request.method !== 'GET' && (e.resourceType === 'XHR' || e.resourceType === 'Fetch') && /^multipart\/form-data\s*(;|$)/i.test(contentType ?? '');
        // A preflight is continued and not recorded: no body, so nothing carried and nothing for a record or a wait.
        if ((this.attach !== undefined && this.attach.id === e.frameId && isPreflight({ ...request, resourceType: e.resourceType })) || preflightOf({ ...request, resourceType: e.resourceType })) {
          this.onEvent?.({ verdict: 'pass', method: request.method, host: url.host, path: url.pathname, resourceType: e.resourceType, window: this.win, at: this.now() });
          return bc.send('Fetch.continueRequest', { requestId });
        }
        if (attach || draftOf({ ...request, resourceType: e.resourceType })) {
          const at = this.now();
          this.onEvent?.({ verdict: 'pass', method: request.method, host: url.host, path: url.pathname, resourceType: e.resourceType, window: this.win, at });
          const draft: Pass = {
            requestId, method: request.method, host: url.host, path: url.pathname, resourceType: e.resourceType, topLevel: false, window: this.win,
            carries: carries(request.postData ?? '', contentType, this.values), draft: true, status: null, at, respondedAt: null,
            // Only the GraphQL branch of draftOf can accept the lookup; the bucket branch accepts any multipart body.
            ...(url.hostname === 'jobs.ashbyhq.com' && jsonObject(request.postData ?? '')?.['operationName'] === ASHBY_LOOKUP_OP && { lookup: true as const }),
          };
          this.passList.push(draft);
          this.passById.set(requestId, draft);
          return bc.send('Fetch.continueRequest', { requestId });
        }
        // The window when the request was paused decides it, not the one open after the (up to 2 s) frame lookup.
        const [window, rel, sendIds, untouched] = [this.win, this.rel, this.sendIds, !this.ff && !this.sent && this.values.length === 0];
        const top = await topLevel(e.frameId, e.resourceType);
        const graphqlQuery = untouched && request.method === 'POST' && isGraphqlQuery(request.postData, contentType, request.url);
        const verdict = decide({ method: request.method, resourceType: e.resourceType, topLevel: top, graphqlQuery }, { window, firstFill: this.ff, untouched });
        const at = this.now();
        const event: GateEvent = { verdict, method: request.method, host: url.host, path: url.pathname, resourceType: e.resourceType, window, at };
        this.onEvent?.(event);
        if (verdict === 'fail') {
          if (request.method === 'POST' && url.origin === ASHBY_ORIGIN && url.pathname === '/api/non-user-graphql' && header(request.headers, 'origin') === ASHBY_ORIGIN) {
            const op = jsonObject(request.postData ?? '')?.['operationName'];
            if (typeof op === 'string' && Object.prototype.hasOwnProperty.call(ASHBY_DRAFT_OPS, op) && op !== ASHBY_LOOKUP_OP) this.onDraftBlocked?.(op);
          }
          return bc.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        }
        if (verdict === '204') return bc.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [] });
        // ponytail: postData is the only body source. Measured inline at 200 KB, for Blob and multipart File bodies, and
        // Fetch.getRequestPostData does not exist on a browser session; a body without it carries nothing (the safe side).
        // Upgrade path: decode request.postDataEntries (base64) if a body ever arrives without postData.
        const carrying = carries(request.postData ?? '', contentType, this.values);
        // rel is set only while the window is 'release'; a redirect hop of a tracked request is tracked too.
        if ((carrying && request.method !== 'GET') || (e.redirectedRequestId && rel?.ids.has(e.redirectedRequestId))) rel?.ids.add(requestId);
        // Only a send window's passes are waited for: an untouched GraphQL query that never answers holds no hand-back.
        if (window === 'release' || window === 'user') sendIds.add(requestId);
        const pass: Pass = {
          requestId,
          method: request.method,
          host: url.host,
          path: url.pathname,
          resourceType: e.resourceType,
          topLevel: top,
          window,
          carries: carrying,
          ...(carrying && request.method !== 'GET' ? { body: { text: request.postData ?? '', contentType } } : {}),
          status: null,
          at,
          respondedAt: null,
        };
        this.passList.push(pass);
        this.passById.set(requestId, pass);
        if (e.resourceType === 'Document' && url.origin !== 'null' && !this.originList.includes(url.origin)) this.originList.push(url.origin);
        // Ashby's own submit carries no value (the values went earlier as drafts): it counts when a carrying draft went to the
        // same host earlier and this is not a read-only GraphQL query (beacons and typeahead queries are not a send) or one of
        // Ashby's non-send mutations, checked by its query text. So an ApiSubmit* mutation, any other mutation, and anything
        // not recognised count (the run asks).
        const afterDraft = () =>
          this.passList.some((p) => p.draft && !p.lookup && p.carries && p.host === url.host) && !isGraphqlQuery(request.postData, contentType, request.url) && !isNonSendOp(request.postData);
        const notASend = () =>
          e.resourceType === 'Ping' || e.resourceType === 'CSPViolationReport' ||
          (request.method === 'OPTIONS' && !request.postData && header(request.headers, 'access-control-request-method') !== undefined) ||
          (request.method === 'POST' && isGraphqlQuery(request.postData, contentType, request.url)) || isNonSendOp(request.postData);
        if (window === 'user' && request.method !== 'GET') {
          const r: UserRequest = { method: request.method, host: url.host, path: url.pathname, resourceType: e.resourceType };
          if (!notASend() && this.onUserPost?.(r) === true && request.postData) pass.body = { text: request.postData, contentType };
          if (carrying || afterDraft()) this.onUserSend?.(r);
        }
        return bc.send('Fetch.continueRequest', { requestId });
      })().catch(() => bc.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => undefined));
    });
    await bc.send('Target.setDiscoverTargets', { discover: true });
    await bc.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await bc.send('Fetch.enable', {
      patterns: [
        { urlPattern: '*', requestStage: 'Request' },
        { urlPattern: '*', requestStage: 'Response' },
      ],
    });
  }

  /** A new run: no first fill, no values, passes, events or origins, no window, not armed. */
  reset(): void {
    this.open('none');
    this.armed = false;
    this.attach = undefined;
    this.ff = false;
    this.sent = false;
    this.values = [];
    this.passList = [];
    this.passById.clear();
    this.originList = [];
  }

  markFirstFill(): void {
    this.ff = true;
  }

  addFilled(value: string): void {
    this.values.push(value);
  }

  get firstFill(): boolean {
    return this.ff;
  }

  get window(): GateWindow {
    return this.win;
  }

  passes(): Pass[] {
    return this.passList;
  }

  origins(): string[] {
    return this.originList;
  }

  /** Forgets every kept body (the run's record is built, or the run ended). */
  dropBodies(): void {
    for (const p of this.passList) delete p.body;
  }

  /** The run ended: no kept body and no filled value stays in memory. */
  forget(): void {
    this.attach = undefined;
    this.dropBodies();
    this.values = [];
  }

  hasCarryingPass(): boolean {
    return this.passList.some((p) => p.carries && !p.lookup);
  }

  /** The runner's own navigation (goto, Apply click): window 'nav' until the returned close(). */
  openNav(): () => void {
    const gen = this.open('nav');
    return () => {
      if (this.gen === gen) this.open('none');
    };
  }

  /** The open nav window outlives armUser: a person's page is still loading. Any later window, a user action's included, ends it. */
  linger(): void {
    this.lingers = this.gen;
  }

  /**
   * An agent release: window 'release' until the later of windowMinMs and the first response of a non-GET passed in
   * it whose body carries a filled value, and never past windowCapMs. Never closed on network quiet. Ashby's submit carries
   * no value (the values went as drafts), so on Ashby the window runs to windowCapMs or close().
   */
  openRelease(): { close(): void; closed: Promise<void> } {
    const gen = this.open('release');
    let resolve!: () => void;
    const closed = new Promise<void>((r) => (resolve = r));
    let minDone = false;
    let responded = false;
    const end = () => {
      clearTimeout(min);
      clearTimeout(cap);
      if (this.gen === gen) {
        this.rel = undefined;
        this.win = 'none';
        this.gen++;
      }
      resolve();
    };
    const min = setTimeout(() => ((minDone = true), responded && end()), this.o.windowMinMs ?? 2000);
    const cap = setTimeout(end, this.o.windowCapMs ?? 15000);
    this.rel = { ids: new Set(), responded: () => ((responded = true), minDone && end()), end };
    return { close: end, closed };
  }

  /**
   * While the user attaches a file: that page's multipart XHR/Fetch non-GET passes as a draft, from its main frame and from
   * its dedicated worker (Chrome reports both with the main frame's id); a subframe or another page gets none. Returns the
   * clear function; a second call replaces the first. With no id it is a reservation that passes nothing until `.to(id)` names
   * the page; any end before that (clear, a click/key/text, reset, forget) detaches it, so a later `.to()` opens nothing.
   */
  allowAttach(pageTargetId?: string): (() => void) & { to(pageTargetId: string): void } {
    const mine: { id?: string } = { id: pageTargetId };
    this.attach = mine;
    const clear = () => {
      if (this.attach === mine) this.attach = undefined;
    };
    return Object.assign(clear, {
      to: (id: string) => {
        mine.id = id;
      },
    });
  }

  /** After Take control: armed, and no window until the user's first click or key; a lingering nav window (linger()) stays until then, or until its page loads or the load's bound. */
  armUser(): void {
    if (this.lingers !== this.gen) this.open('none');
    this.armed = true;
  }

  /** A forwarded user action: once armed, a click, key or text opens window 'user'; wheel, back and reload never do. */
  noteUserAction(kind: 'click' | 'key' | 'text' | 'wheel' | 'back' | 'reload'): void {
    if (kind === 'click' || kind === 'key' || kind === 'text') this.attach = undefined;
    if (this.armed && this.win !== 'user' && (kind === 'click' || kind === 'key' || kind === 'text')) this.open('user');
  }

  /** Hand-back: window 'none', disarmed, before the agent acts again. */
  closeUser(): void {
    this.open('none');
    this.armed = false;
  }

  /**
   * Non-GET passes of the latest release or user window still waiting for their response. Scoped to that window, so a
   * pass that never gets an answer (cancelled by a navigation) holds only its own window's wait, not every later one.
   */
  inFlight(): number {
    return this.passList.filter((p) => this.sendIds.has(p.requestId) && p.method !== 'GET' && p.respondedAt === null).length;
  }

  /** Until no non-GET pass is waiting for its response, or capMs. */
  async waitPending(capMs: number): Promise<void> {
    await this.pollWhile(() => this.inFlight() > 0, capMs);
  }

  /** Until no draft younger than capMs is waiting for its response, or capMs. An older one never answers (a navigation cancelled it). */
  async waitDrafts(capMs: number): Promise<void> {
    await this.pollWhile(() => this.passList.some((p) => p.draft && !p.lookup && p.respondedAt === null && p.at > this.now() - capMs), capMs);
  }

  /** While `pending()` holds, or capMs. */
  private async pollWhile(pending: () => boolean, capMs: number): Promise<void> {
    const deadline = Date.now() + capMs;
    // ponytail: a 25 ms poll, so the wait ends up to 25 ms late. Upgrade path: resolve waiters from the response stage.
    while (pending() && Date.now() < deadline) await new Promise((r) => setTimeout(r, Math.min(25, deadline - Date.now())));
  }

  /** One window at a time: ends the current one (a release resolves its closed), then opens `w`. */
  private open(w: GateWindow): number {
    this.rel?.end();
    if (w === 'release' || w === 'user') {
      this.sendIds = new Set();
      this.sent = true;
    }
    this.win = w;
    return ++this.gen;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
}
