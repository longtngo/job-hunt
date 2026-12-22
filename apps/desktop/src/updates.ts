import { readFileSync, writeFileSync } from 'node:fs';

const REPO = 'longtngo/job-hunt';
const TAG_RE = /^v(\d{4})\.([1-9]|1[0-2])\.(0|[1-9]\d*)$/;

export function isReleaseTag(tag: string): boolean {
  return TAG_RE.test(tag);
}

function parts(version: string): number[] | null {
  const m = TAG_RE.exec(`v${version}`);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `a` is a strictly newer YYYY.M.N than `b`; false if either is malformed. */
export function isNewer(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export type CheckResult = { kind: 'newer'; version: string; url: string } | { kind: 'current' } | { kind: 'failed'; reason: string };

/** What the latest release is next to `current`: newer, current, or failed with a plain reason (never the raw error: main.ts logs that). Best-effort: never throws. */
export async function checkLatest(
  fetchJson: (url: string) => Promise<unknown>,
  current: string,
  log: (l: string) => void = () => undefined,
): Promise<CheckResult> {
  try {
    const body = (await fetchJson(`https://api.github.com/repos/${REPO}/releases/latest`)) as { tag_name?: unknown } | null;
    const tag = body?.tag_name;
    if (typeof tag !== 'string' || !isReleaseTag(tag)) {
      // The tag comes from the internet: printed quoted and cut, never raw.
      log(`update check: ignored tag ${typeof tag === 'string' ? JSON.stringify(tag.slice(0, 40)) : `(${tag === null ? 'null' : typeof tag})`}`);
      return { kind: 'failed', reason: 'unexpected answer from GitHub' };
    }
    const version = tag.slice(1);
    if (!isNewer(version, current)) {
      log(`update check: up to date (v${current})`);
      return { kind: 'current' };
    }
    return { kind: 'newer', version, url: `https://github.com/${REPO}/releases/tag/${tag}` };
  } catch (e) {
    // Recognised cases only; anything else says just that GitHub was not reached.
    const { name, message } = e instanceof Error ? e : { name: '', message: '' };
    let reason = "couldn't reach GitHub";
    if (e instanceof SyntaxError || message === 'no body' || /^release answer over \d+ bytes$/.test(message)) reason = 'unexpected answer from GitHub';
    else if (/^GitHub answered \d+$/.test(message)) reason = message;
    else if (name === 'TimeoutError' || message.includes('aborted due to timeout') || /^net::ERR_(CONNECTION_)?TIMED_OUT$/.test(message)) reason = 'GitHub took too long to answer';
    else if (/^net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|NETWORK_IO_SUSPENDED)$/.test(message)) reason = "couldn't reach GitHub, check your internet connection";
    return { kind: 'failed', reason };
  }
}

/** Copy and buttons of the dialog a manual check answers with. A newer result's first button (Download) opens its url. */
export function updateDialog(r: CheckResult, current: string): { message: string; buttons: string[] } {
  if (r.kind === 'newer') return { message: `Version ${r.version} is available`, buttons: ['Download', 'Later'] };
  if (r.kind === 'current') return { message: `Up to date (version ${current})`, buttons: ['OK'] };
  return { message: `Couldn't check for updates: ${r.reason}`, buttons: ['OK'] };
}

export const FIRST_CHECK_MS = 60_000;
export const CHECK_EVERY_MS = 24 * 60 * 60_000;

/**
 * First check after `FIRST_CHECK_MS`, then every `CHECK_EVERY_MS`. `onUpdate` fires for every check that finds a newer
 * version (once per version is `claimUpdateNotice`'s job, across launches; current or failed reports nothing). Returns a stop function;
 * its `restart()` is for a check run by hand: it cancels a pending first check and makes the next one a full `CHECK_EVERY_MS` away. Timers are unref'd.
 */
export function scheduleUpdateChecks(
  check: () => Promise<CheckResult>,
  onUpdate: (u: { version: string; url: string }) => void,
): (() => void) & { restart: () => void } {
  const run = () =>
    void check()
      .then((r) => {
        if (r.kind === 'newer') onUpdate(r);
      })
      .catch(() => undefined); // best-effort: a failed check is tomorrow's retry
  let every: ReturnType<typeof setInterval> | undefined;
  const startEvery = () => {
    clearInterval(every);
    every = setInterval(run, CHECK_EVERY_MS);
    every.unref();
  };
  const first = setTimeout(() => {
    run();
    startEvery();
  }, FIRST_CHECK_MS);
  first.unref();
  const stop = () => {
    clearTimeout(first);
    clearInterval(every);
  };
  return Object.assign(stop, {
    restart: () => {
      clearTimeout(first);
      startEvery();
    },
  });
}

export const UPDATE_FETCH_TIMEOUT_MS = 20_000;
const MAX_RELEASE_BYTES = 256 * 1024;

/** JSON body of `res`, refusing (throws) once it passes `max` bytes: the answer comes from the internet. */
export async function readJsonCapped(res: Response, max = MAX_RELEASE_BYTES): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`release answer over ${max} bytes`);
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * True once per version: the notification for `version` was not yet shown (the file holds the last one shown).
 * A file that cannot be written says no: a repeated notice on every launch is worse than a missed one (the tray still shows the update).
 */
export function claimUpdateNotice(file: string, version: string): boolean {
  try {
    if (readFileSync(file, 'utf8').trim() === version) return false;
  } catch {
    // no file yet
  }
  try {
    writeFileSync(file, `${version}\n`);
    return true;
  } catch {
    return false;
  }
}
