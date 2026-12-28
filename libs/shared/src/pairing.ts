// How the Chrome extension pairs with the desktop app's local API.

export const PAIRING_HEADER = 'x-job-hunt-pairing';
export const PAIRING_CHALLENGE_HEADER = 'x-job-hunt-pairing-challenge';

export const PAIRING_KEY_RE = /^[A-Za-z0-9_-]{43}$/;
export const PAIRING_NONCE_RE = /^[A-Za-z0-9_-]{22,64}$/;
/** Shape only: the caller still checks the port is 1-65535. */
export const PAIRING_CODE_RE = /^jh1-(\d{1,5})-([A-Za-z0-9_-]{43})$/;

export const PAIRING_PORTS: readonly number[] = [
  27481, 21863, 24719, 29137, 22591, 26347, 23029, 28603, 20771, 25913,
];

export const proofMessage = (port: number, nonce: string): string =>
  `jh1-proof\n${port}\n${nonce}`;
export const pairingCode = (port: number, key: string): string =>
  `jh1-${port}-${key}`;

export interface ExtensionPairing {
  code: string;
  lastUsedAt: string | null;
}
