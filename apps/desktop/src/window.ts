import { join } from 'node:path';
import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent, type Session } from 'electron';

export const SHELL_HEADER = 'x-job-hunt-shell';

export function createMainWindow(): BrowserWindow {
  return new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'job-hunt',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(__dirname, 'preload.js') },
  });
}

/** Init for a request the shell itself makes to its API: the token, the write header, no redirect followed (a 3xx must never carry the token elsewhere), and a time bound. */
export function shellRequestInit(token: string, init: { method?: string; body?: string }, timeoutMs: number) {
  return {
    ...init,
    headers: { [SHELL_HEADER]: token, 'x-job-hunt': '1', ...(init.body && { 'content-type': 'application/json' }) },
    redirect: 'error' as const,
    signal: AbortSignal.timeout(timeoutMs),
  };
}

/** Adds the shell token to requests for the API origin only; with no token (child gone) the request is cancelled, never sent bare. */
export function installShellHeader(ses: Session, port: number, getToken: () => string | null): void {
  const origin = `http://127.0.0.1:${port}`;
  ses.webRequest.onBeforeSendHeaders({ urls: [`http://127.0.0.1:${port}/*`] }, (details, callback) => {
    const token = getToken();
    // The token goes only to the main-frame navigation itself, and to requests made by the top frame while it shows the API origin:
    // an iframe (any origin) and anything whose requesting frame is unknown get nothing.
    const frame = details.frame;
    const fromApiPage = details.resourceType !== 'subFrame' && !!frame && frame === details.webContents?.mainFrame && isTrustedUrl(frame.url, origin, []);
    if (!token || !(details.resourceType === 'mainFrame' || fromApiPage)) return callback({ cancel: true });
    callback({ requestHeaders: { ...details.requestHeaders, [SHELL_HEADER]: token } });
  });
}

/** Only what the app uses is allowed: the copy buttons' navigator.clipboard.writeText. Camera, microphone, location, clipboard read and the rest stay refused. */
const ALLOWED_PERMISSIONS: readonly string[] = ['clipboard-sanitized-write'];
export function denyPermissions(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.includes(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.includes(permission));
}

/** Positive match: exactly one of the shell's own local screens, or a URL on the API origin. Anything unparsable is refused. */
function isTrustedUrl(url: string, origin: string, localScreens: readonly string[]): boolean {
  if (localScreens.includes(url)) return true;
  try {
    const u = new URL(url);
    // blob:http://127.0.0.1:<port>/... has the API's origin too but is not a page the API served
    return u.protocol === 'http:' && u.origin === origin;
  } catch {
    return false;
  }
}

export function harden(
  win: BrowserWindow,
  origin: string,
  localScreens: readonly string[],
  openExternal: (url: string) => unknown = (u) => shell.openExternal(u),
): void {
  const wc = win.webContents;
  const guard = (e: { preventDefault(): void }, url: string) => {
    if (!isTrustedUrl(url, origin, localScreens)) e.preventDefault();
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard); // a 3xx from the API origin must not leave it either
  wc.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') void openExternal(u.href);
    } catch {
      // not a URL: nothing to open
    }
    return { action: 'deny' };
  });
}

/** `ipcMain.handle` that answers only the window's top frame while it shows the API origin or one of the local screens. */
export function trustedHandle(
  win: BrowserWindow,
  origin: string,
  localScreens: readonly string[],
  channel: string,
  fn: () => unknown,
): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!frame || frame !== win.webContents.mainFrame || !isTrustedUrl(frame.url, origin, localScreens)) {
      throw new Error('refused');
    }
    return fn();
  });
}
