import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, release, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, Menu, net, Notification, powerSaveBlocker, session, shell, Tray, nativeImage, utilityProcess } from 'electron';
import { ApiProcess, type ApiFatalKind } from './api-process';
import { pinAppName } from './app-name';
import { appPaths } from './app-paths';
import { makeBundleVersionChanged, makeRestart } from './bundle-version';
import { guardedSet, makeLoginItem } from './autostart';
import { apiEnv } from './child-env';
import { buildDiagnostics } from './diagnostics';
import { RotatingLog } from './logs';
import { listenOnce, loadOrPickPort, pickPort } from './port-store';
import { createApi, makePowerGate } from './power';
import { onApiListening } from './listening';
import { RestartPolicy } from './restart-policy';
import { checkLatest, claimUpdateNotice, readJsonCapped, scheduleUpdateChecks, UPDATE_FETCH_TIMEOUT_MS, updateDialog } from './updates';
import { claimFirstRun, ITEM, latestOnly, makeNotifier, makeStatusLogger, parseHealth, SEP, trayModel, type HealthShell } from './tray';
import { createMainWindow, denyPermissions, harden, installShellHeader, shellRequestInit, trustedHandle } from './window';

const SCREENS = ['restarting', 'crash', 'db-newer', 'migration-failed', 'update-installed'] as const;
pinAppName(app); // before anything reads a path
const SMOKE = process.argv.includes('--smoke');
const SMOKE_LIMIT_MS = 60_000;

const HEALTH_POLL_MS = 30_000;
const HEALTH_TIMEOUT_MS = 5_000; // a local answer takes milliseconds; a hung API must not stall the next poll

function readLog(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '(no log)';
  }
}

async function run(): Promise<void> {
  const userData = app.getPath('userData');
  const logs = join(userData, 'logs');
  const shellLog = new RotatingLog(join(logs, 'shell.log'));
  const apiLog = new RotatingLog(join(logs, 'api.log'));
  const log = (l: string) => shellLog.write(`${new Date().toISOString()} ${l}`);
  log(`start version=${app.getVersion()} smoke=${SMOKE}`);

  const repoRoot = join(__dirname, '..', '..', '..');
  const paths = appPaths({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, repoRoot, env: process.env });
  const { port, changed } = await loadOrPickPort(join(userData, 'port'), async (p) => (await listenOnce(p)) !== null, () => pickPort());
  log(`port=${port} changed=${changed}`);
  const origin = `http://127.0.0.1:${port}`;
  const onOrigin = (u: string) => new URL(u).origin === origin;

  const apiTmp = join(tmpdir(), 'job-hunt');
  mkdirSync(apiTmp, { recursive: true });
  const env = apiEnv({ parent: process.env, userData, port, apiTmp, claudeBin: paths.claudeBin, webDir: paths.webDir, packaged: app.isPackaged });

  const win: BrowserWindow = createMainWindow();
  const screenUrl = (name: string) => pathToFileURL(join(__dirname, 'screens', `${name}.html`)).href;
  const localScreens = SCREENS.map(screenUrl);
  let token: string | null = null;
  let fatal: ApiFatalKind | null = null;
  let quitting = false;
  installShellHeader(win.webContents.session, port, () => token);
  denyPermissions(win.webContents.session);
  harden(win, origin, localScreens, SMOKE ? (u) => log(`openExternal ${u}`) : undefined);

  const showScreen = (name: (typeof SCREENS)[number]) => {
    log(`screen ${name}`);
    win.loadURL(screenUrl(name)).catch(() => undefined); // a newer load supersedes this one
  };

  const setFatal = (kind: ApiFatalKind) => {
    fatal = kind;
    showScreen(kind === 'crash-loop' ? 'crash' : kind);
    void refresh();
  };

  const bundleChanged = makeBundleVersionChanged(app.isPackaged, process.execPath, app.getVersion(), log);
  // A newer version was installed over this one: tell the friend on focus too, not only when the API next dies.
  const checkBundle = () => {
    if (fatal || !bundleChanged()) return;
    setFatal('update-installed');
  };
  win.on('focus', checkBundle);

  let api: ApiProcess;
  const startApi = () => {
    api = createApi({
      entry: paths.apiEntry,
      env,
      fork: utilityProcess.fork,
      bundleVersionChanged: bundleChanged,
      policy: new RestartPolicy(),
      log,
      childLog: (l) => apiLog.write(l),
    }, power);
    api.on(
      'listening',
      onApiListening({
        fatal: () => fatal,
        setToken: (t) => (token = t),
        log,
        loadApp: () => void win.loadURL(`${origin}/`).catch(() => undefined),
        refresh: () => void refresh(),
      }),
    );
    // The token goes first: nothing may carry it to whatever binds the port while the child is down.
    api.on('exit', () => {
      token = null;
      if (!quitting) showScreen('restarting');
      void refresh();
    });
    api.on('fatal', ({ kind }: { kind: ApiFatalKind }) => {
      setFatal(kind);
    });
    api.start();
  };

  const restart = makeRestart({
    fatal: () => fatal,
    clearFatal: () => {
      fatal = null;
    },
    changed: bundleChanged,
    // A newer install is on disk: never start its API under this old shell. Through the normal quit, so before-quit stops the API
    // first (an `app.exit` would skip it and strand its children).
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
    showRestarting: () => showScreen('restarting'),
    startApi,
  });
  let lastHealth: unknown = null; // the last full /api/health answer, for diagnostics when the API cannot answer now
  const fetchHealth = async (): Promise<unknown> => (lastHealth = await (await shellFetch('/api/health')).json());
  const copyDiagnostics = async () => {
    let live = true;
    let health: unknown;
    try {
      health = await fetchHealth();
    } catch {
      live = false;
      health = lastHealth === null ? null : { stale: true, last: lastHealth };
    }
    const text = buildDiagnostics({
      version: app.getVersion(),
      os: `${process.platform} ${process.arch} ${release()}`,
      health,
      shellLog: readLog(join(logs, 'shell.log')),
      apiLog: readLog(join(logs, 'api.log')),
      home: homedir(),
    });
    if (SMOKE) log(`diagnostics ${text.length} chars, health ${live ? 'live' : 'stale'} (smoke: clipboard untouched)`); // a test run must not overwrite the real clipboard
    else await clipboard.writeText(text);
  };
  const openDataFolder = () => {
    mkdirSync(userData, { recursive: true });
    return shell.openPath(userData);
  };
  const handlers: Record<string, () => unknown> = {
    restart,
    copyDiagnostics,
    openDataFolder,
    quit: () => app.quit(),
  };
  for (const [name, fn] of Object.entries(handlers)) trustedHandle(win, origin, localScreens, `jobHunt:${name}`, fn);

  // Menu bar: status from /api/health every 30 s, the pause/resume actions, a hidden window that keeps the app running.
  const showWindow = () => {
    win.show();
    win.focus();
  };
  // A session of its own: the window's session cancels any request that is not from its page (installShellHeader), and this one carries the header by hand.
  const requests = session.fromPartition('job-hunt-shell-requests');
  const shellFetch = (path: string, init: { method?: string; body?: string } = {}) => {
    if (!token) return Promise.reject(new Error('the API is not running'));
    return requests.fetch(`${origin}${path}`, shellRequestInit(token, init, HEALTH_TIMEOUT_MS)).then((res) => {
      if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status}`);
      return res;
    });
  };
  // Held only while work runs (a macOS NoIdleSleep assertion would keep the Mac from ever idling to sleep); decided by each health poll.
  const power = makePowerGate(powerSaveBlocker);
  let update: { version: string; url: string } | undefined;
  let check: 'idle' | 'checking' | undefined; // the manual check: absent = not offered (unpackaged, smoke)
  let manualCheck: (() => Promise<void>) | undefined;
  const notify = makeNotifier();
  let tray: Tray | null = null;
  const loginItem = makeLoginItem({
    platform: process.platform,
    appData: app.getPath('appData'),
    execPath: process.execPath,
    electron: { get: () => app.getLoginItemSettings().openAtLogin, set: (on) => app.setLoginItemSettings({ openAtLogin: on }) },
  });
  const setLogin = (on: boolean) => guardedSet(loginItem, on, log);
  const begin = latestOnly();
  const logStatus = makeStatusLogger(log);
  const actions: Record<string, () => unknown> = {
    [ITEM.open]: showWindow,
    [ITEM.signIn]: showWindow, // the sign-in banner and Settings are in the app
    [ITEM.resumeAi]: () => shellFetch('/api/ai/resume', { method: 'POST' }).then(refresh),
    [ITEM.pause]: () => shellFetch('/api/apply/pause', { method: 'POST', body: '{"paused":true}' }).then(refresh),
    [ITEM.resumeApply]: () => shellFetch('/api/apply/pause', { method: 'POST', body: '{"paused":false}' }).then(refresh),
    [ITEM.download]: () => update && shell.openExternal(update.url),
    [ITEM.check]: () => manualCheck?.(),
    [ITEM.restart]: () => {
      restart();
      return refresh();
    },
    [ITEM.diagnostics]: copyDiagnostics,
    [ITEM.dataFolder]: openDataFolder,
    [ITEM.quit]: () => app.quit(),
  };
  const refresh = async (): Promise<void> => {
    const current = begin();
    let health: HealthShell | null = null;
    try {
      health = parseHealth(await fetchHealth());
    } catch (e) {
      if (token) log(`health poll failed: ${e instanceof Error ? e.message : e}`); // no token: the API is down, nothing to report
    }
    if (!current()) return; // a newer poll started while this one waited: its answer wins
    power.poll(health);
    const model = trayModel(health, { ...(fatal && { fatal }), ...(update && { updateAvailable: update.version }), ...(check && { check }) });
    const msg = notify(model);
    if (msg && !SMOKE) new Notification({ title: 'job-hunt', body: msg }).show();
    if (!tray) return;
    tray.setImage(trayIcon(model.warning));
    tray.setToolTip(model.status);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: model.status, enabled: false },
        ...model.items.map((label): Electron.MenuItemConstructorOptions => {
          if (label === SEP) return { type: 'separator' };
          if (label === ITEM.login) {
            return { label, type: 'checkbox', checked: loginItem.get(), click: (i) => setLogin(i.checked) };
          }
          return { label, enabled: label !== ITEM.checking, click: () => void Promise.resolve(actions[label]?.()).catch((e) => log(`menu "${label}" failed: ${e}`)) };
        }),
      ]),
    );
    logStatus(model.status);
  };
  const trayIcon = (warning: boolean) => nativeImage.createFromPath(join(__dirname, 'assets', warning ? 'trayWarningTemplate.png' : 'trayTemplate.png'));
  try {
    if (process.env.JOB_HUNT_TEST_NO_TRAY && !app.isPackaged) throw new Error('no tray requested by the test');
    tray = new Tray(trayIcon(false));
  } catch (e) {
    log(`tray unavailable: ${e instanceof Error ? e.message : e}`); // some Linux desktops have no tray: closing the window then quits, there is no way back
  }
  // The login item is the app's own choice, made once; a test run must not register itself.
  // Linux autostart is a file, so an unpackaged run (its execPath is Electron's) must not write one; mac keeps registering unpackaged.
  if (!SMOKE && (process.platform !== 'linux' || app.isPackaged) && claimFirstRun(join(userData, 'login-item-set'))) {
    if (setLogin(true)) log('login item registered');
  }
  // GitHub is asked without the shell token (it is only for 127.0.0.1); offline and rate limits are logged, never shown. Not in smoke, not unpackaged (the version is Electron's).
  if (!SMOKE && app.isPackaged) {
    const fetchJson = (url: string) =>
      net
        .fetch(url, { headers: { accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(UPDATE_FETCH_TIMEOUT_MS) })
        .then((res) => {
          if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
          return readJsonCapped(res);
        })
        .catch((e) => {
          log(`update check failed: ${e instanceof Error ? e.message : e}`);
          throw e;
        });
    const found = (u: { version: string; url: string }) => {
      update = u;
      log(`update available ${u.version}`);
      if (claimUpdateNotice(join(userData, 'update-notified'), u.version)) new Notification({ title: 'job-hunt', body: `Update available: ${u.version}` }).show();
      void refresh();
    };
    const schedule = scheduleUpdateChecks(() => checkLatest(fetchJson, app.getVersion(), log), found);
    check = 'idle';
    manualCheck = async () => {
      if (check === 'checking') return;
      check = 'checking';
      void refresh();
      let r;
      try {
        r = await checkLatest(fetchJson, app.getVersion(), log);
        schedule.restart();
        if (r.kind === 'newer') {
          update = r;
          log(`update available ${r.version}`);
          claimUpdateNotice(join(userData, 'update-notified'), r.version); // the dialog is the notice
        }
      } finally {
        check = 'idle'; // before the dialog: the item is usable while it is open
        void refresh();
      }
      const { message, buttons } = updateDialog(r, app.getVersion());
      app.focus({ steal: true }); // the window is usually hidden: a parentless dialog could open behind other apps
      const { response } = await dialog.showMessageBox({ type: 'info', message, buttons, defaultId: 0, cancelId: buttons.length - 1 });
      if (r.kind === 'newer' && response === 0) await shell.openExternal(r.url);
    };
  }
  const poll = setInterval(() => void refresh(), HEALTH_POLL_MS);
  poll.unref();
  win.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    win.hide();
    if (!SMOKE && claimFirstRun(join(userData, 'close-notice-shown'))) {
      new Notification({ title: 'job-hunt', body: 'job-hunt keeps running in the menu bar. Quit from there.' }).show();
    }
  });
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {
    if (!tray) app.quit();
  });

  // Screenshots for the review report: only unpackaged runs that ask for them.
  const shots = app.isPackaged ? undefined : process.env.JOB_HUNT_SHOTS_DIR;
  const shoot = async (): Promise<void> => {
    if (!shots) return;
    const url = win.webContents.getURL();
    const name = onOrigin(url) ? 'app' : basename(new URL(url).pathname, '.html');
    // capturePage has no display surface headless; the DevTools protocol renders the page itself, at a size we set.
    const dbg = win.webContents.debugger;
    if (dbg.isAttached()) dbg.detach(); // a session kept across a navigation stops answering
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 300)); // the screenshot of a page that has not painted yet never answers
    const r = (await Promise.race([
      dbg.sendCommand('Page.captureScreenshot', { format: 'png' }),
      new Promise((_, no) => setTimeout(no, 5000, new Error('screenshot timed out'))),
    ])) as { data: string };
    writeFileSync(join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  win.webContents.on('did-finish-load', () => {
    log(`loaded ${win.webContents.getURL()}`);
    if (!SMOKE) void shoot().catch((e) => log(`screenshot failed: ${e}`)); // smoke takes its own, between loads
  });

  let stopped = false;
  app.on('before-quit', (e) => {
    quitting = true;
    power.quit();
    if (stopped) return;
    e.preventDefault();
    stopped = true;
    void api.stop().finally(() => app.quit());
  });
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore();
    showWindow();
  });
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => app.quit());

  startApi();
  if (SMOKE) void smoke(win, origin, screenUrl, log, () => api.stop(), shoot, () => tray !== null, () => [false, true].every((warning) => !trayIcon(warning).isEmpty()));
}

/** --smoke: the page loads, window.open opens no window, every local screen loads with the bridge; exit 0, else 1. */
async function smoke(win: BrowserWindow, origin: string, screenUrl: (n: string) => string, log: (l: string) => void, stop: () => Promise<void>, shoot: () => Promise<void>, hasTray: () => boolean, trayIconsLoad: () => boolean): Promise<void> {
  const finish = (code: number, why: string) => {
    log(`smoke ${code === 0 ? 'ok' : 'FAILED'}: ${why}`);
    void stop().finally(() => app.exit(code));
  };
  const timer = setTimeout(() => finish(1, `no load of ${origin} within ${SMOKE_LIMIT_MS} ms`), SMOKE_LIMIT_MS);
  const loaded = () => new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()));
  try {
    await new Promise<void>((r) => {
      const onLoad = () => {
        if (new URL(win.webContents.getURL()).origin === origin) {
          win.webContents.off('did-finish-load', onLoad);
          r();
        }
      };
      win.webContents.on('did-finish-load', onLoad);
    });
    // The page is the app, not the API's refusal: its own request carries the shell header, and the window session denies every permission but the clipboard write.
    const own = (await win.webContents.executeJavaScript(`fetch('/api/health').then((r) => r.status)`)) as number;
    if (own !== 200) throw new Error(`the page's own /api/health answered ${own}`);
    const geo = (await win.webContents.executeJavaScript(`navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state)`)) as string;
    if (geo !== 'denied') throw new Error(`geolocation is ${geo}, not denied`);
    if (!trayIconsLoad()) throw new Error('a tray icon image is empty (assets missing from the build)'); // a packaged app that lost its assets folder
    await shoot();
    await win.webContents.executeJavaScript(`window.open('https://example.com'), 0`);
    await new Promise((r) => setTimeout(r, 300));
    if (BrowserWindow.getAllWindows().length !== 1) throw new Error('window.open created a window');
    for (const name of SCREENS) {
      const done = loaded();
      await win.loadURL(screenUrl(name));
      await done;
      const keys = (await win.webContents.executeJavaScript('Object.keys(window.jobHunt || {}).sort().join()')) as string;
      if (keys !== 'copyDiagnostics,openDataFolder,quit,restart') throw new Error(`bridge on ${name}: ${keys}`);
      // The calls that are harmless here (no fatal state, no file manager): a refused sender or a broken handler rejects.
      for (const call of ['restart', 'copyDiagnostics']) {
        const r = await win.webContents.executeJavaScript(`window.jobHunt.${call}().then(() => 'ok', (e) => String(e))`);
        if (r !== 'ok') throw new Error(`${call}() on ${name}: ${r}`);
      }
      await shoot();
    }
    if (!hasTray()) log('smoke: no tray, so closing the window must end the app');
    win.close(); // with a tray, closing hides the window and keeps the app running; without one it closes
    await new Promise((r) => setTimeout(r, 300)); // a close that went through destroys the window a moment later
    if (hasTray() ? win.isDestroyed() || win.isVisible() : !win.isDestroyed()) throw new Error(`close ${hasTray() ? 'did not hide' : 'did not close'} the window`);
    clearTimeout(timer);
    finish(0, 'loaded');
  } catch (e) {
    clearTimeout(timer);
    finish(1, e instanceof Error ? e.message : String(e));
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(run).catch((e) => {
    // eslint-disable-next-line no-restricted-properties -- the start failed before any log may be usable: stderr is what is left
    console.error(e);
    app.exit(1);
  });
}
