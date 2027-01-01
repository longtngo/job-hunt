/* eslint-disable no-restricted-properties -- an extension has no log file: the worker's console is where these are read */
// Service worker: the extension's only network caller (design "API"). A content-script fetch preflights and
// fails, so every request goes through here; content scripts get state by message because storage is
// trusted-only. It asks only for `/api/jobs`, `/api/job-link-rules` and `/api/fill`, all sent by send.ts. In web mode
// they go to the stored address, never page input. In desktop mode no fill goes out; the other two go to 127.0.0.1 on
// the pairing port, the ten fixed ports or the `found` port, and the key goes out only after a proof on that port.
import { TEXTS } from './texts';
import { isHttpUrl, parseMessage, type Msg } from './messages';
import { refreshFrom, storeFound, type StoredRule } from './rules';
import { asFound, asPairing, isDesktop, lookUp, sendLink, type Found, type SendResult } from './send';
import { stripTracking } from '@jh/shared';
import { parseLook, type Look } from './content/look';
import { dropQuestions, forgetTab, onFillMessage, startFill, targetChanged } from './fill/runs';
import { sentAtStart } from './fill/sent';
import { onAskConnect, tabSwitched } from './fill/question';
import { notify } from './notify';

/** A `state` request with no cached rules fetches again only after this long (the manifest has no alarms). */
const RETRY_MS = 5 * 60 * 1000;

/**
 * TEST-ONLY. When true the listener refuses to answer a `state` request, which is the only way to make a content
 * script see `chrome.runtime.lastError` from a test (measured - three harness mechanisms were tried and none does).
 * A real worker that never got the message (stale registration, backlog 241) gives "Receiving end does not exist",
 * which content-script sends show as TEXTS.reloadExtension; these hooks give "message port closed". Production never
 * sets this, so the branch below is dead outside a test.
 */
let refuseState = false;

/** TEST-ONLY, exposed on the worker's global by the block at the bottom of this file. See `refuseState`. */
export function setRefuseState(on: boolean): void {
  refuseState = on;
}

/**
 * TEST-ONLY. When true the listener refuses to answer a `send` request, which is what puts `chrome.runtime.lastError`
 * on its sender - the same mechanism `refuseState` uses (A-F6), and the only one that works: the brief's
 * `ServiceWorker.stopWorker` is unreachable from a Playwright test (measured four ways, probe-idle-kill.log).
 *
 * What it proves: the content script's `lastError` branch shows TEXTS.unconfirmed and posts nothing. What it does NOT
 * prove: Chrome's real worker stop - the arm stands in for a worker that dies mid-send by closing the port instead.
 * Production never sets this, so the branch below is dead outside a test.
 */
let refuseSend = false;

/** TEST-ONLY, exposed on the worker's global by the block at the bottom of this file. See `refuseSend`. */
export function setRefuseSend(on: boolean): void {
  refuseSend = on;
}

// Called at top level on every start, so a content script can never read or rewrite the address.
// `handle` waits for it: the pairing key lives in the same storage area. A module worker forbids top-level await.
const accessLevel = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).then(
  () => true,
  (e) => {
    console.log('[jh] storage lock failed', String(e));
    return false;
  },
);

type Stored = {
  address?: string;
  rules?: StoredRule[];
  rulesAt?: number;
  rulesTriedAt?: number;
  hidden?: string[];
  pos?: { x: number; y: number } | null;
  look?: string;
  showPlus?: boolean;
  showFill?: boolean;
  showMenu?: boolean;
  pairing?: unknown;
  found?: unknown;
};

async function stored(keys: (keyof Stored)[]): Promise<Partial<Stored>> {
  return (await chrome.storage.local.get(keys)) as Partial<Stored>;
}

async function addressOf(): Promise<string> {
  const s = await stored(['address']);
  return typeof s.address === 'string' ? s.address : '';
}

function hostnameOf(url: string | undefined): string | null {
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * The refresh in flight, if any. A worker is single-instance, so concurrent callers (several tabs' `state` requests,
 * the install-time refresh) share one rules fetch instead of each making its own. Cleared when it settles, so the
 * next call after that fetches again.
 */
let rulesInFlight: Promise<StoredRule[] | null> | null = null;

/** Fetches and stores the rule list, dropping anything the shared safety gate rejects (invariant 5). */
export function refreshRules(): Promise<StoredRule[] | null> {
  if (rulesInFlight === null) {
    rulesInFlight = fetchAndStoreRules().finally(() => {
      rulesInFlight = null;
    });
  }
  return rulesInFlight;
}

async function fetchAndStoreRules(): Promise<StoredRule[] | null> {
  // Recorded before the fetch, so a failure still starts the 5-minute retry clock.
  await chrome.storage.local.set({ rulesTriedAt: Date.now() });
  return refreshFrom(fetch, logFound);
}

/** Discovery moved where requests go: said once, by the send or refresh that found it. Never the key. */
function logFound({ port }: Found): void {
  console.log(`[jh] found the app on port ${port}`);
}

// The one path every send takes (the plus, the corner drop and the right-click menu all end here), so the tracking
// parameters are dropped once, here. The content scripts keep sending the live href unstripped: the plus's
// sent-state and its href-equality check (invariant 2) compare that href, never this one.
async function doSend(url: string): Promise<SendResult> {
  const sent = stripTracking(url);
  const s = await stored(['address', 'pairing', 'found']);
  const address = typeof s.address === 'string' ? s.address : '';
  const { found, proofFailed, ...result } = await sendLink({ address, pairing: asPairing(s.pairing), found: asFound(s.found) }, sent);
  if (found) {
    logFound(found);
    await storeFound(found);
  }
  console.log('[jh] send', sent, result.ok ? 'ok' : result.reason + (proofFailed ? ` (proof: ${proofFailed})` : ''));
  return result;
}

/**
 * For the plus signs: whether Job hunt already has each of a page's links, in their order, or null. Silent: nobody asked
 * for it.
 */
async function knownOf(urls: string[]): Promise<boolean[] | null> {
  const s = await stored(['address', 'pairing']);
  const known = await lookUp({ address: typeof s.address === 'string' ? s.address : '', pairing: asPairing(s.pairing) }, urls);
  return known && urls.map((url) => known.includes(url));
}

// A content script's send. Once the app has a plus's (`mark`), every frame of the tab is told (no frameId), so the
// same link's plus in another frame shows the check too. The href goes back as it came, unstripped, because that is
// what a plus is keyed by.
async function sendFrom({ url, mark }: { url: string; mark?: true }, sender: chrome.runtime.MessageSender): Promise<SendResult> {
  const result = await doSend(url);
  if (mark && result.ok && sender.tab?.id !== undefined) {
    chrome.tabs.sendMessage(sender.tab.id, { type: 'sent', url }).catch(() => undefined);
  }
  return result;
}

/** The `jh-send` item: sends the right-clicked link and reports back to the tab. */
export async function menuClick(info: { linkUrl?: string }, tab?: { id?: number }): Promise<void> {
  const linkUrl = typeof info.linkUrl === 'string' ? info.linkUrl : '';
  if (linkUrl === '') return;
  // Invariant 3: only an http(s) URL is sent, the same check the message allowlist applies. A `javascript:`,
  // `file:` or `mailto:` link ends in the Not a link X instead (invariant 6).
  const result: SendResult = isHttpUrl(linkUrl) ? await doSend(linkUrl) : { ok: false, reason: TEXTS.notALink };
  // Feedback goes to the tab's top frame; a notification when nothing can show it (about:blank, or a tab opened
  // before an install or reload), or when the content script answers that the site is hidden.
  if (tab?.id !== undefined) {
    try {
      const reply = (await chrome.tabs.sendMessage(tab.id, { type: 'feedback', result }, { frameId: 0 })) as
        | { shown?: boolean }
        | undefined;
      if (reply?.shown === true) return;
    } catch {
      // No content script in that tab: fall through to the notification.
    }
  }
  await notify(result.ok ? TEXTS.sent : result.reason);
}

async function stateFor(sender: chrome.runtime.MessageSender): Promise<{
  configured: boolean;
  rules: StoredRule[] | null;
  hidden: boolean;
  pos: { x: number; y: number } | null;
  look: Look;
  plus: boolean;
  fill: boolean;
}> {
  const hostname = hostnameOf(sender.tab?.url);
  // `pos` rides along with the state because the content script cannot read storage itself: `case 'pos'` stores where
  // the user dragged the button, and this is the only way it gets back to the frame that has to place it.
  const s = await stored(['address', 'rules', 'rulesTriedAt', 'hidden', 'pos', 'look', 'showPlus', 'showFill']);
  let rules = Array.isArray(s.rules) ? s.rules : null;
  if (rules === null && rulesInFlight !== null) {
    // A refresh is already on the wire and has stamped `rulesTriedAt`, so waiting for it is the only way this
    // request sees the rules instead of an empty answer.
    rules = await rulesInFlight;
  } else if (rules === null) {
    const triedAt = typeof s.rulesTriedAt === 'number' ? s.rulesTriedAt : 0;
    if (Date.now() - triedAt > RETRY_MS) rules = await refreshRules();
  }
  return {
    configured: typeof s.address === 'string' && s.address !== '',
    rules,
    hidden: hostname !== null && Array.isArray(s.hidden) && s.hidden.includes(hostname),
    pos: s.pos ?? null,
    look: parseLook(s.look),
    plus: s.showPlus !== false,
    fill: s.showFill !== false,
  };
}

async function hiddenSites(): Promise<string[]> {
  const { hidden } = await stored(['hidden']);
  return Array.isArray(hidden) ? hidden.filter((h): h is string => typeof h === 'string') : [];
}

/** Stores the site as hidden and tells the tab it was done in. */
async function hide(hostname: string, tabId: number | undefined): Promise<void> {
  const hidden = await hiddenSites();
  if (!hidden.includes(hostname)) hidden.push(hostname);
  await chrome.storage.local.set({ hidden });
  // No frameId: every frame of the tab hears it and stops its plus signs. A frame with no listener yet rejects
  // ("Receiving end does not exist"); it asks `state` on load and sees `hidden` itself.
  if (tabId !== undefined) chrome.tabs.sendMessage(tabId, { type: 'hidden' }).catch(() => undefined);
}

async function hideFor(sender: chrome.runtime.MessageSender): Promise<{ ok: boolean }> {
  const hostname = hostnameOf(sender.tab?.url);
  if (hostname === null) return { ok: false };
  await hide(hostname, sender.tab?.id);
  return { ok: true };
}

/**
 * Whether the Job hunt page that asked may be answered, and whether it is the connected one. Only the top frame, and
 * only a page on the stored address (or any page while none is stored, so the first connect can be offered). The
 * origin is the browser's, never one the page wrote.
 */
async function helloFor(sender: chrome.runtime.MessageSender): Promise<{ show: boolean; connected: boolean }> {
  const address = await addressOf();
  const show = sender.frameId === 0 && (address === '' || address === sender.origin);
  return { show, connected: show && address !== '' && address === sender.origin };
}

async function openFor(page: 'options' | undefined): Promise<{ ok: boolean; reason?: string }> {
  if (page === 'options') {
    console.log('[jh] open options');
    await chrome.runtime.openOptionsPage();
    return { ok: true };
  }
  const { address, pairing } = await stored(['address', 'pairing']);
  if (typeof address !== 'string' || address === '') return { ok: false }; // only the stored origin, never page input
  // The desktop app's window is not a page at its address, so there is nothing to open in a tab.
  if (isDesktop({ address, pairing })) return { ok: false, reason: TEXTS.openDesktop };
  await chrome.tabs.create({ url: address });
  return { ok: true };
}

// The toolbar icon's right-click menu.

async function openFromToolbar(): Promise<void> {
  const result = await openFor(undefined);
  if (!result.ok) await notify(result.reason ?? TEXTS.setAddress);
}

async function flipPill(): Promise<void> {
  const { showFill } = await stored(['showFill']);
  await chrome.storage.local.set({ showFill: showFill === false });
}

async function flipSite(tab: { id?: number; url?: string }): Promise<void> {
  if (!isHttpUrl(tab.url)) return;
  const site = new URL(tab.url).hostname;
  const hidden = await hiddenSites();
  if (hidden.includes(site)) await chrome.storage.local.set({ hidden: hidden.filter((h) => h !== site) });
  else await hide(site, tab.id);
}

async function pillTitle(): Promise<void> {
  const { showFill } = await stored(['showFill']);
  await chrome.contextMenus.update('jh-pill', { title: showFill === false ? TEXTS.menuShowFill : TEXTS.menuHideFill });
}

/** One run after the other, so the last one asked for is the one that stays. */
let titled: Promise<void> = Promise.resolve();

/** The menu belongs to the icon, not to a tab: its site item follows the tab the person is looking at. */
function siteTitle(): Promise<void> {
  titled = titled.then(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const site = isHttpUrl(tab?.url) ? new URL(tab.url).hostname : null;
    const shown = site === null || !(await hiddenSites()).includes(site);
    await chrome.contextMenus.update('jh-site', { title: shown ? TEXTS.menuHide : TEXTS.menuShow, enabled: site !== null });
    // Not there before the install's create: the next run sets it.
  }).catch((e: unknown) => console.log('[jh] menu title failed', String(e)));
  return titled;
}

async function handle(msg: Msg, sender: chrome.runtime.MessageSender): Promise<unknown> {
  await accessLevel;
  switch (msg.type) {
    case 'state':
      // The tab the person is on has a new page.
      if (sender.frameId === 0 && sender.tab?.active) void siteTitle();
      return stateFor(sender);
    case 'send':
      return sendFrom(msg, sender);
    case 'known':
      return { known: await knownOf(msg.urls) };
    case 'hello':
      return helloFor(sender);
    case 'hide':
      return hideFor(sender);
    case 'show-fill':
      await chrome.storage.local.set({ showFill: msg.on });
      return { ok: true };
    case 'pos':
      await chrome.storage.local.set({ pos: { x: msg.x, y: msg.y } });
      return { ok: true };
    case 'open':
      return openFor(msg.page);
    default:
      return onFillMessage(msg, sender);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return; // not from this extension; there is no onMessageExternal
  const msg = parseMessage(message);
  if (msg === null) return; // unknown type: no request and no reply
  // TEST-ONLY (A-F6). Returning here - not `true`, and never calling `sendResponse` - closes the port with no reply,
  // which is what sets `chrome.runtime.lastError` on the sender. That is the only known way to make a content script
  // take its `lastError` branch, and no production path sets either flag.
  if (refuseState && msg.type === 'state') return;
  if (refuseSend && msg.type === 'send') return;
  void handle(msg, sender).then(sendResponse, (e) => {
    console.log('[jh] message failed', String(e));
    sendResponse({ ok: false, reason: TEXTS.unreachable });
  });
  return true; // keep the channel open for the async reply
});

// Registered at top level: Chrome only delivers a click that wakes the worker to a listener added synchronously.
function onMenu(info: { menuItemId: string | number; linkUrl?: string; frameId?: number }, tab?: { id?: number; url?: string }): Promise<void> | void {
  if (info.menuItemId === 'jh-send') return menuClick(info, tab);
  if (info.menuItemId === 'jh-open') return openFromToolbar();
  if (info.menuItemId === 'jh-pill') return flipPill();
  if (info.menuItemId === 'jh-site' && tab) return flipSite(tab);
  if (info.menuItemId === 'jh-fill' && tab?.id !== undefined) return startFill(tab.id, { frameId: info.frameId });
}
chrome.contextMenus.onClicked.addListener(onMenu);

// Alt+Shift+F. The browser's own shortcut: a page cannot make it.
function onCommand(command: string, tab?: { id?: number }): Promise<void> | void {
  if (command === 'fill-form' && tab?.id !== undefined) return startFill(tab.id, {}); // as the menu: the browser's own press
}
chrome.commands.onCommand.addListener(onCommand);

// The toolbar icon. While a question is open the tab has a popup set, and a click on the icon opens that instead.
function onAction(tab: { id?: number }): Promise<void> | void {
  if (tab.id !== undefined) return startFill(tab.id, {});
}
chrome.action.onClicked.addListener(onAction);

// The question's own page, and what takes a question away.
chrome.runtime.onConnect.addListener(onAskConnect);
chrome.tabs.onActivated.addListener(tabSwitched);
chrome.tabs.onActivated.addListener(() => void siteTitle());
// A page with no content script of ours sends no `state`.
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (change.status && tab.active) void siteTitle();
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) void siteTitle();
});
void dropQuestions();
void accessLevel.then(sentAtStart);

chrome.tabs.onRemoved.addListener((tabId) => void forgetTab(tabId));

/** Adds or removes the right-click item; lastError (a duplicate id, or one already gone) is read and dropped. */
function setMenu(on: boolean): void {
  const done = (): void => void chrome.runtime.lastError;
  if (on) chrome.contextMenus.create({ id: 'jh-send', title: TEXTS.contextMenu, contexts: ['link'] }, done);
  else chrome.contextMenus.remove('jh-send', done);
}

// The switches (all default on) and the hidden sites. For what a page shows, every frame of every tab is told to ask
// `state` again; a frame with no listener rejects, and asks `state` itself on load.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.address || changes.pairing) void targetChanged(changes);
  if (changes.showMenu) setMenu(changes.showMenu.newValue !== false);
  if (changes.showFill) void pillTitle();
  if (changes.hidden) void siteTitle();
  if (changes.showPlus || changes.showFill || changes.hidden) {
    void chrome.tabs.query({}).then((tabs) => {
      for (const tab of tabs) if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: 'plus' }).catch(() => undefined);
    });
  }
});

chrome.runtime.onInstalled.addListener((details) => {
  console.log('[jh] installed: ' + details.reason);
  // An update re-fires onInstalled, so the item is only created while its Options switch is not off.
  chrome.contextMenus.removeAll(() => {
    // Not under the Options switch, which is about sending links.
    chrome.contextMenus.create({ id: 'jh-fill', title: TEXTS.fillMenu, contexts: ['page', 'frame', 'editable'] }, () => void chrome.runtime.lastError);
    for (const [id, title] of [['jh-open', TEXTS.menuOpen], ['jh-pill', TEXTS.menuHideFill], ['jh-site', TEXTS.menuHide]]) {
      chrome.contextMenus.create({ id, title, contexts: ['action'] }, () => void chrome.runtime.lastError);
    }
    void pillTitle();
    void siteTitle();
    void chrome.storage.local.get('showMenu').then((s) => {
      if (s.showMenu !== false) setMenu(true);
    });
  });
  void refreshRules();
  if (details.reason === 'install') void chrome.runtime.openOptionsPage(); // first install only: not an update
});

chrome.runtime.onStartup.addListener(() => {
  void refreshRules();
});

// A module service worker's functions are not on globalThis, so worker.evaluate cannot reach them, and two of
// its entry points cannot be produced by a real event in a test: a context-menu click is browser chrome, and the
// install-time rules fetch runs before a test can seed an address. Two more cannot be produced by any worker state at
// all: a `state` request that gets no answer, and a `send` that gets none - which is what a content script's
// `lastError` branch needs (A-F6). The menu click is exposed twice: the registered listener, and the send it makes.
// The hotkey's and the toolbar icon's listeners are browser chrome too. These seven are exposed, and nothing else.
const g = globalThis as Record<string, unknown>;
g.jhMenuClick = menuClick;
g.jhOnMenu = onMenu;
g.jhOnCommand = onCommand;
g.jhOnAction = onAction;
g.jhRefreshRules = refreshRules;
g.jhRefuseState = setRefuseState;
g.jhRefuseSend = setRefuseSend;

console.log('jh worker up');