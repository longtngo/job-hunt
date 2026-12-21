import { writeFileSync } from 'node:fs';

export interface HealthShell {
  aiPaused?: { kind: string };
  /** Health's `shell.busy`: the agent is actually working (search, pipeline, learning run, apply); waiting on the user is idle, except a stopped run whose keep-open timer will start the next queued run, which counts as working. Only ever true when present. */
  busy?: true;
  apply: { queued: number; running: boolean; paused: boolean; /** Labs switch; absent reads as on (older API, dev only). */ enabled?: boolean };
}
interface TrayModel {
  status: string;
  warning: boolean;
  items: string[];
}

export const STARTING = 'job-hunt is starting';
export const SEP = '-';
export const ITEM = {
  open: 'Open job-hunt',
  signIn: 'Sign in...',
  resumeAi: 'Resume',
  pause: 'Pause Apply for me',
  resumeApply: 'Resume Apply for me',
  download: 'Download',
  check: 'Check for updates...',
  checking: 'Checking for updates...',
  restart: 'Restart',
  diagnostics: 'Copy diagnostics',
  dataFolder: 'Open data folder',
  login: 'Start when I log in',
  quit: 'Quit job-hunt',
};

/** The `shell` part of GET /api/health, or null unless every field has the expected type (the API is a separate process: check, don't cast). */
export function parseHealth(body: unknown): HealthShell | null {
  const shell = (body as { shell?: unknown } | null)?.shell as { aiPaused?: unknown; apply?: unknown; busy?: unknown } | undefined;
  const a = shell?.apply as { queued?: unknown; running?: unknown; paused?: unknown; enabled?: unknown } | undefined;
  if (!a || !Number.isInteger(a.queued) || typeof a.running !== 'boolean' || typeof a.paused !== 'boolean') return null;
  const kind = (shell?.aiPaused as { kind?: unknown } | undefined)?.kind;
  return {
    ...(typeof kind === 'string' && { aiPaused: { kind } }),
    ...(shell?.busy === true && { busy: true as const }),
    // enabled: absent = on; true = on; anything else (present, not a boolean) = off, so the tray never offers Apply actions it cannot justify.
    apply: { queued: a.queued as number, running: a.running, paused: a.paused, ...(a.enabled !== undefined && { enabled: a.enabled === true }) },
  };
}

const TAIL = [ITEM.diagnostics, ITEM.dataFolder, SEP, ITEM.login, SEP, ITEM.quit];

/** The menu under the header: the state's own actions (no separator before the first), a separator, Open job-hunt, Pause when `pause`, the common tail. */
const menu = (actions: string[], pause = false, check: string[] = []): string[] => [...actions, SEP, ITEM.open, ...(pause ? [ITEM.pause] : []), SEP, ...check, ...TAIL];

/** Menu header text, warning flag and item labels per ui-spec "Menu bar". SEP is a separator. `fatal` is the API's fatal kind. */
export function trayModel(health: HealthShell | null, state: { fatal?: string; updateAvailable?: string; check?: 'idle' | 'checking' }): TrayModel {
  const fatalTail = [SEP, ITEM.diagnostics, ITEM.dataFolder, SEP, ITEM.quit];
  switch (state.fatal) {
    case undefined:
      break;
    case 'update-installed': // not a failure: the new version is on disk and waits for a restart
      return { status: 'A newer version was installed', warning: false, items: [ITEM.restart, SEP, ITEM.open, ...fatalTail] };
    case 'crash-loop':
      return { status: 'job-hunt stopped working', warning: true, items: [ITEM.restart, SEP, ITEM.open, ...fatalTail] };
    default: // db-newer, migration-failed, and any kind not known yet: a restart cannot fix it, the screen explains
      return { status: 'job-hunt stopped working', warning: true, items: [ITEM.open, ...fatalTail] };
  }
  const check = state.check ? [state.check === 'checking' ? ITEM.checking : ITEM.check] : [];
  const m = (actions: string[], pause = false) => menu(actions, pause, check);
  if (!health) return { status: STARTING, warning: false, items: m([]) };
  const update = state.updateAvailable ? [ITEM.download] : [];
  const kind = health.aiPaused?.kind;
  if (kind === 'ai_auth') return { status: 'Paused: sign in to Claude', warning: true, items: m([ITEM.signIn, ...update]) };
  if (kind) {
    const status = kind === 'ai_quota' ? 'Paused: Claude usage limit reached' : 'Paused: Claude needs attention'; // ponytail: billing/config/missing CLI share one line; the Inbox banner has the detail
    return { status, warning: true, items: m([ITEM.resumeAi, ...update]) };
  }
  const { queued, running, paused, enabled } = health.apply;
  const on = enabled !== false; // off wins over paused and running: no Apply status, no Apply actions
  if (on && paused) return { status: 'Apply for me is paused', warning: false, items: m([ITEM.resumeApply, ...update]) };
  if (on && (running || queued > 0)) return { status: `Applying: ${running ? 1 : 0} running, ${queued} queued`, warning: false, items: m(update, true) };
  if (state.updateAvailable) return { status: `Update available: ${state.updateAvailable}`, warning: false, items: m(update) }; // v2: no Pause here
  return { status: 'job-hunt is running', warning: false, items: m([], on) };
}

/** The notification text when `next` is a warning that differs from `prev` (null: first sight); null otherwise. */
export function notifyChanges(prev: TrayModel | null, next: TrayModel): string | null {
  if (!next.warning) return null;
  return prev?.status === next.status ? null : next.status; // a status always carries the same warning flag, so an equal status was a warning too
}

/** One notifier per app run. The API restarting (no health: the "starting" model) is not a change: the same pause seen again after it stays quiet. */
export function makeNotifier(): (next: TrayModel) => string | null {
  let prev: TrayModel | null = null;
  return (next) => {
    const msg = notifyChanges(prev, next);
    if (next.status !== STARTING) prev = next;
    return msg;
  };
}

/** Logs `tray <status>` only when the status differs from the last one logged (the 30 s poll repeats the same status for hours). */
export function makeStatusLogger(log: (l: string) => void): (status: string) => void {
  let last: string | null = null;
  return (status) => {
    if (status === last) return;
    last = status;
    log(`tray ${status}`);
  };
}

/** True exactly once per marker file: the first caller creates it ('wx' fails when it exists). */
export function claimFirstRun(marker: string): boolean {
  try {
    writeFileSync(marker, '', { flag: 'wx' });
    return true;
  } catch {
    return false; // exists, or cannot be written: either way do not repeat the one-time action
  }
}

/** Drops stale async results: `begin()` marks a start, and the returned check is true only while no later start has happened. */
export function latestOnly(): () => () => boolean {
  let seq = 0;
  return () => {
    const mine = ++seq;
    return () => mine === seq;
  };
}
