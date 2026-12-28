import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  PAIRING_CHALLENGE_HEADER,
  PAIRING_HEADER,
  PAIRING_KEY_RE,
  PAIRING_NONCE_RE,
  proofMessage,
} from '@jh/shared';

type Data = {
  key: string;
  lastUsedAt: string | null;
  [field: string]: unknown;
};

const newKey = () => randomBytes(32).toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest();

/** The per-install key the Chrome extension pairs with, kept in `<home>/extension-pairing.json`. */
export class PairingStore {
  private readonly file: string;
  private data: Data | null = null;
  private touchWarned = false;

  constructor(
    private readonly home: string,
    private readonly log: Pick<Logger, 'warn' | 'log'> = new Logger('Pairing'),
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(home, 'extension-pairing.json');
    try {
      this.reload();
    } catch (e) {
      this.log.warn(
        `pairing: key file unreadable, pairing unavailable: ${String(e)}`,
      );
    }
  }

  /** null = unavailable (unreadable file). */
  get key(): string | null {
    return this.data?.key ?? null;
  }

  get lastUsedAt(): string | null {
    return this.data?.lastUsedAt ?? null;
  }

  reload(): void {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.data = null; // never replace a file we could not read
        throw e;
      }
      return this.fresh('missing');
    }
    let p: Partial<Data> | null;
    try {
      p = JSON.parse(text);
    } catch {
      return this.fresh('malformed');
    }
    if (typeof p?.key !== 'string' || !PAIRING_KEY_RE.test(p.key))
      return this.fresh('malformed');
    const at =
      typeof p.lastUsedAt === 'string' &&
      Number.isFinite(Date.parse(p.lastUsedAt))
        ? p.lastUsedAt
        : null;
    this.data = { ...p, key: p.key, lastUsedAt: at };
  }

  rotate(): void {
    const next: Data = { ...this.data, key: newKey(), lastUsedAt: null };
    this.write(next);
    this.data = next;
    this.log.log('pairing: new code');
  }

  touch(): void {
    if (!this.data) return;
    const now = this.now();
    const stored = this.data.lastUsedAt;
    // abs: a clock moved back must not freeze the value until it catches up.
    if (stored !== null && Math.abs(now - Date.parse(stored)) <= 60_000) return;
    const next = { ...this.data, lastUsedAt: new Date(now).toISOString() };
    try {
      this.write(next);
      this.data = next;
    } catch (e) {
      if (!this.touchWarned)
        this.log.warn(
          `pairing: could not save the last-used time: ${String(e)}`,
        );
      this.touchWarned = true;
    }
  }

  matches(header: string): boolean {
    return (
      this.data !== null && timingSafeEqual(sha(header), sha(this.data.key))
    );
  }

  private fresh(why: 'missing' | 'malformed'): void {
    this.data = { key: newKey(), lastUsedAt: null };
    if (why === 'malformed')
      this.log.warn('pairing: key file malformed, made a new code');
    try {
      this.write(this.data);
    } catch (e) {
      this.log.warn(
        `pairing: could not save the key, it lasts until restart: ${String(e)}`,
      );
    }
  }

  private write(next: Data): void {
    const tmp = join(
      this.home,
      `.extension-pairing.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
    );
    try {
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }
}

/** Each entry is a reviewed security change with its own test. Nothing proxies in front of the desktop API: the Host check depends on it (compare item 195). */
export const PAIRED_ROUTES: readonly { method: string; path: string }[] = [
  { method: 'GET', path: '/api/job-link-rules' },
  { method: 'POST', path: '/api/jobs' },
];

export const paired = new WeakSet<IncomingMessage>();

/** Exact method and exact raw url: no decoding, no normalising. */
export function isPairedRoute(
  method: string | undefined,
  url: string | undefined,
): boolean {
  return PAIRED_ROUTES.some((r) => r.method === method && r.path === url);
}

export function proofFor(key: string, port: number, nonce: string): string {
  return createHmac('sha256', key)
    .update(proofMessage(port, nonce))
    .digest('base64url');
}

type PairingReason =
  | 'host'
  | 'site'
  | 'origin'
  | 'route'
  | 'key'
  | 'challenge'
  | 'both'
  | 'unavailable';
type PairingVerdict =
  | null
  | { refuse: PairingReason }
  | { proof: string }
  | { pass: true };

/** null = not a pairing request, so the shell-token rule decides. */
export function checkPairing(
  req: IncomingMessage,
  port: number,
  store: Pick<PairingStore, 'key' | 'matches'>,
): PairingVerdict {
  const one = (name: string) => {
    const value = req.headers[name];
    return typeof value === 'string' ? value : undefined;
  };
  const key = one(PAIRING_HEADER);
  const nonce = one(PAIRING_CHALLENGE_HEADER);
  if (key === undefined && nonce === undefined) return null;
  if (key !== undefined && nonce !== undefined) return { refuse: 'both' };
  if (req.headers.host !== `127.0.0.1:${port}`) return { refuse: 'host' };
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'none') return { refuse: 'site' };
  const origin = req.headers.origin;
  if (origin !== undefined && !origin.startsWith('chrome-extension://'))
    return { refuse: 'origin' };

  if (nonce !== undefined) {
    if (req.method !== 'GET' || req.url !== '/api/job-link-rules')
      return { refuse: 'route' };
    if (!PAIRING_NONCE_RE.test(nonce)) return { refuse: 'challenge' };
    if (store.key === null) return { refuse: 'unavailable' };
    return { proof: proofFor(store.key, port, nonce) };
  }
  if (!isPairedRoute(req.method, req.url)) return { refuse: 'route' };
  if (store.key === null) return { refuse: 'unavailable' };
  if (!store.matches(key as string)) return { refuse: 'key' };
  return { pass: true };
}
