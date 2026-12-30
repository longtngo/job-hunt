// The browser's own note, for what no page can show.
import { TEXTS } from './texts';

export async function notify(message: string): Promise<void> {
  try {
    await chrome.notifications.create(`jh-${Date.now()}`, { type: 'basic', iconUrl: 'icons/icon-128.png', title: TEXTS.appName, message });
  } catch (e) {
    // eslint-disable-next-line no-restricted-properties -- an extension has no log file: the worker's console is where this is read
    console.log('[jh] notification failed', String(e));
  }
}
