// The Job hunt page asks, by window message, whether the extension is here and connected to its origin, and may ask
// it to open Options on a real click. The page never supplies an address: the worker compares the browser's own
// sender origin with the stored address (invariants I1-I4, I7, I13, I19). Top frame only, so no iframe can ask.
const TOP_FRAME = window === window.top;

type Hello = { show: boolean; connected: boolean };

function hello(): Promise<Hello | null> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'hello' }, (reply) => {
      void chrome.runtime.lastError; // read it: an unanswered hello is a refusal, not an error
      const r = reply as Partial<Hello> | undefined;
      resolve(r?.show === true ? { show: true, connected: r.connected === true } : null);
    });
  });
}

export function startHandshake(): void {
  if (!TOP_FRAME) return;
  // A trusted pointerdown or keydown is one gesture; a page cannot forge isTrusted. An open needs a gesture newer than
  // the last open, so one click opens Options once however often the page re-posts (I19).
  let gestures = 0;
  let gesturesAtLastOpen = 0;
  const count = (e: Event): void => {
    if (e.isTrusted) gestures += 1;
  };
  window.addEventListener('pointerdown', count, true);
  window.addEventListener('keydown', count, true);

  // eslint-disable-next-line no-restricted-properties -- an extension has no log file: says why the app page was not paired
  const refuse = (reason: string): void => console.info(`[jh] handshake: ${reason}`);

  window.addEventListener('message', (event) => {
    // Source first, and before event.data is read: reading a large frame post costs ~5 ms (600 KB measured).
    if (event.source !== window) return;
    const type = (event.data as { type?: unknown } | null)?.type;
    if (typeof type !== 'string' || !type.startsWith('jh-ext-')) return;
    if (event.origin !== location.origin) return refuse('wrong origin');
    if (!chrome.runtime?.id) return; // orphaned tab: stay silent
    if (type === 'jh-ext-hello') {
      void hello().then((h) => {
        if (h === null) return refuse('not this app');
        const manifest = chrome.runtime.getManifest();
        window.postMessage(
          { type: 'jh-ext-here', version: manifest.version, hash: manifest.version_name ?? '', connected: h.connected },
          location.origin,
        );
      });
    } else if (type === 'jh-ext-open') {
      if (!navigator.userActivation.isActive) return refuse('no activation');
      if (gestures <= gesturesAtLastOpen) return refuse('no new gesture');
      // Spent before the async hello, so two posts of one gesture cannot both pass while the first is in flight.
      gesturesAtLastOpen = gestures;
      void hello().then((h) => {
        if (h === null) return refuse('not this app');
        chrome.runtime.sendMessage({ type: 'open', page: 'options' }, () => void chrome.runtime.lastError);
      });
    }
  });
}
