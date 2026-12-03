import { useSyncExternalStore } from 'react';

export type ChatMeta = 'hover' | 'always';

const KEY = 'jh.chatMeta';
const EVENT = 'jh-chat-meta';

// Whether copy and time sit under every message or only on hover. Anything stored but "always" reads hover.
// A choice that could not be saved lives in `unsaved` (this window, until reload) and wins over what is stored;
// a save that works clears it.
let unsaved: ChatMeta | null = null;
const read = (): ChatMeta => {
  if (unsaved) return unsaved;
  try {
    return localStorage.getItem(KEY) === 'always' ? 'always' : 'hover';
  } catch {
    return 'hover';
  }
};

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', cb); // another tab
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', cb); };
};

export const useChatMeta = (): ChatMeta => useSyncExternalStore(subscribe, read, () => 'hover');

export function setChatMeta(v: ChatMeta): void {
  try { localStorage.setItem(KEY, v); unsaved = null; } catch { unsaved = v; /* storage cannot save: `unsaved` and the event below carry it until reload */ }
  window.dispatchEvent(new Event(EVENT));
}
