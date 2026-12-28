import { createHmac } from 'node:crypto';

/** The API's proof, computed the Node way, for fakes and specs (the extension computes it with SubtleCrypto). */
export const nodeProof = (key: string, port: number, nonce: string) => createHmac('sha256', key).update(`jh1-proof\n${port}\n${nonce}`).digest('base64url');
