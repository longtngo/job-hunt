// The once-per-site question, in Chrome's own popup under our icon, never in the page: a page can then neither draw
// over it nor press it. A question lives in this worker's memory and on the port its own ask page opens: whatever
// closes that page (Escape, a press elsewhere, a tab switch, the page's alert, this worker stopping) is a "no".

export type Question = { token: string; site: string; board?: string };
/** `refused`: Chrome would not show it. */
export type Answer = 'yes' | 'no' | 'refused';
type Open = Question & {
  tabId: number;
  done: (answer: Answer) => void;
  /** The browser window the tab is in. */
  host?: number;
  port?: chrome.runtime.Port;
  /** Asked in a small window of its own (full screen), and that window once it is there. */
  inWindow?: true;
  windowId?: number;
  late?: ReturnType<typeof setTimeout>;
};

/** A popup draws in about 0.3 s (measured); one that never opens its port is not on screen. */
export const CONNECT_LIMIT_MS = 5_000;
/** While a popup taken down a moment ago is still loading, Chrome refuses the next (measured: cured within 0.3 s). */
export const REOPEN_MS = 1_000;
const WIDTH = 380;
const HEIGHT = 260;

const open = new Map<number, Open>();
const page = (token: string) => `ask.html?t=${token}`;

export const unsetPopup = (tabId: number): void => void chrome.action.setPopup({ tabId, popup: '' }).catch(() => undefined);

export const questionOpen = (tabId: number): boolean => open.has(tabId);

/** A second press: the question that is open stays the one. A window of it may be behind others. */
export function showAgain(tabId: number): void {
  const id = open.get(tabId)?.windowId;
  if (id !== undefined) void chrome.windows.update(id, { focused: true }).catch(() => undefined);
}

/** Takes the question off the screen. Nothing is answered. */
export function closeQuestion(tabId: number): void {
  const q = open.get(tabId);
  if (!q) return;
  open.delete(tabId);
  clearTimeout(q.late);
  q.port?.disconnect();
  if (q.windowId !== undefined) void chrome.windows.remove(q.windowId).catch(() => undefined);
  if (!q.inWindow) unsetPopup(tabId);
}

/** The one end of a question: only the one still open answers, and only once. */
function finish(q: Open, answer: Answer): void {
  if (open.get(q.tabId) !== q) return;
  closeQuestion(q.tabId);
  q.done(answer);
}

/** Full screen has no toolbar to hang a popup from: the same page in a small window, never two of them. */
async function inWindow(q: Open, host: number): Promise<void> {
  if (open.get(q.tabId) !== q) return;
  for (const other of [...open.values()]) if (other.inWindow) finish(other, 'no');
  q.inWindow = true;
  unsetPopup(q.tabId);
  const over = await chrome.windows.get(host);
  const made = await chrome.windows.create({
    type: 'popup', url: page(q.token), width: WIDTH, height: HEIGHT, focused: true,
    left: Math.round((over.left ?? 0) + ((over.width ?? WIDTH) - WIDTH) / 2), top: (over.top ?? 0) + 90,
  });
  // Ended while the window was on its way.
  if (open.get(q.tabId) !== q) return void chrome.windows.remove(made!.id!).catch(() => undefined);
  q.windowId = made!.id;
}

async function show(q: Open): Promise<void> {
  const tab = await chrome.tabs.get(q.tabId);
  // The popup opens on the window's active tab: only ever on the one asked about.
  if (!tab.active) throw new Error('the tab is not in front');
  q.host = tab.windowId;
  if (open.get(q.tabId) !== q) return;
  await chrome.action.setPopup({ tabId: q.tabId, popup: page(q.token) });
  if (open.get(q.tabId) !== q) return;
  const popup = () => chrome.action.openPopup({ windowId: tab.windowId });
  try {
    await popup().catch(async (e) => {
      if (!/failed to open popup/i.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, REOPEN_MS));
      if (open.get(q.tabId) === q) await popup();
    });
  } catch (e) {
    // Chrome's words in full screen: "Browser window has no toolbar".
    if (!/no toolbar/i.test(String(e))) throw e;
    await inWindow(q, tab.windowId);
  }
}

/** Not awaited: the person takes their time. `done` is called once, unless `closeQuestion` takes it down first. */
export function askUser(tabId: number, question: Question, done: (answer: Answer) => void): void {
  closeQuestion(tabId);
  const q: Open = { ...question, tabId, done };
  open.set(tabId, q);
  q.late = setTimeout(() => finish(q, 'no'), CONNECT_LIMIT_MS);
  void show(q).catch(() => finish(q, 'refused'));
}

/** Only our own ask page of a question that is open now is listened to: no content script, no other page of ours. */
export function onAskConnect(port: chrome.runtime.Port): void {
  const from = port.sender;
  const q = from?.id === chrome.runtime.id ? [...open.values()].find((x) => from.url === chrome.runtime.getURL(page(x.token))) : undefined;
  if (!q || q.port) return port.disconnect();
  q.port = port;
  clearTimeout(q.late);
  port.onDisconnect.addListener(() => finish(q, 'no'));
  port.onMessage.addListener((m: { token?: unknown; yes?: unknown } | null) => {
    if (m?.token === q.token && typeof m.yes === 'boolean') finish(q, m.yes ? 'yes' : 'no');
  });
  port.postMessage({ site: q.site, ...(q.board !== undefined && { board: q.board }), ...(q.inWindow && { window: true }) });
}

export function tabSwitched({ tabId, windowId }: { tabId: number; windowId: number }): void {
  for (const q of [...open.values()]) if (q.host === windowId && q.tabId !== tabId) finish(q, 'no');
}
