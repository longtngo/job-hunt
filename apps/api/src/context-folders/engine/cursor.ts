/* eslint-disable @typescript-eslint/no-explicit-any -- guards over parsed JSON, and a replacer's groups */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Opaque paging cursors: the position object as JSON, sealed with AES-256-GCM and base64url(iv|tag|ciphertext), so a
// hidden name never travels in one. The key is random per start of the app, so a cursor
// from another start fails to open: 'bad cursor'. `guard` accepts only the exact shape a caller issues.
const KEY = randomBytes(32);
const IV = 12, TAG = 16;

export const encodeCursor = (pos: object): string => {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(JSON.stringify(pos), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
};

export function decodeCursor<T>(cursor: string, guard: (o: any) => T | undefined): T {
  try {
    const raw = Buffer.from(cursor, 'base64url');
    if (raw.length > IV + TAG) {
      const d = createDecipheriv('aes-256-gcm', KEY, raw.subarray(0, IV));
      d.setAuthTag(raw.subarray(IV, IV + TAG));
      const v = guard(JSON.parse(Buffer.concat([d.update(raw.subarray(IV + TAG)), d.final()]).toString('utf8')));
      if (v !== undefined) return v;
    }
  } catch { /* falls through */ }
  throw new Error('bad cursor');
}
