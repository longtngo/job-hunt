import { describe, expect, it, vi } from 'vitest';
import { decodeCursor, encodeCursor } from './cursor';
import { list } from './list';
import { search } from './search';
import { cursorLeaks, mkTree } from './test/fixture';

const guard = (o: any) => (typeof o?.p === 'string' ? (o as { p: string }) : undefined);
const SECRET = 'a/DCR-4064-notes.md';

describe('opaque cursors', () => {
  it('round-trips a position', () => {
    expect(decodeCursor(encodeCursor({ p: SECRET }), guard)).toEqual({ p: SECRET });
  });
  it('never carries the path or any part of it, in any decoding', () => {
    const c = encodeCursor({ p: SECRET, l: 3 });
    expect(cursorLeaks(c, [SECRET, 'DCR-4064', 'a/DCR-40', 'notes.md', '{"p":"a/DCR'])).toEqual([]);
  });
  it('cursorLeaks reports a leak in each shape it claims to catch, and none on a random cursor', () => {
    const rnd = () => encodeCursor({ p: SECRET, l: 3 });
    const raw = () => Buffer.from(rnd(), 'base64url');
    for (const tok of [SECRET, 'notes.md', 'DCR-4064']) {
      const hit = (c: string, what: string, enc: string) => expect(cursorLeaks(c, [tok]).some((h) => h.startsWith(`${tok} (${enc}`)), `${what}: ${tok}`).toBe(true);
      hit(Buffer.concat([raw(), Buffer.from(tok)]).toString('base64url'), 'plain', 'utf8');
      hit(Buffer.concat([raw(), Buffer.from(Buffer.from(tok).toString('hex'))]).toString('base64url'), 'hex', 'hex');
      for (let s = 0; s < 3; s++) for (const tail of ['', '?', '??']) {
        const b64 = Buffer.from('z'.repeat(s) + tok + tail).toString('base64url');
        hit(rnd() + b64, `base64url in the string, shift ${s}, tail ${tail.length}`, 'base64url');
        hit(Buffer.concat([raw(), Buffer.from(b64)]).toString('base64url'), `base64url in the bytes, shift ${s}, tail ${tail.length}`, 'base64url');
      }
    }
    for (let i = 0; i < 200; i++) expect(cursorLeaks(rnd(), [SECRET, 'notes.md', 'DCR-4064'])).toEqual([]);
    expect(() => cursorLeaks(rnd(), ['abcd'])).toThrow('too short');
  });
  it('two cursors for one position differ (random iv)', () => {
    expect(encodeCursor({ p: SECRET })).not.toBe(encodeCursor({ p: SECRET }));
  });
  it('tampered, truncated, empty, short and foreign-key cursors are bad cursor', () => {
    const raw = Buffer.from(encodeCursor({ p: SECRET }), 'base64url');
    const flip = (i: number) => { const b = Buffer.from(raw); b[i] ^= 1; return b.toString('base64url'); };
    for (const bad of [flip(0), flip(12), flip(raw.length - 1), raw.subarray(0, raw.length - 1).toString('base64url'), raw.subarray(0, 20).toString('base64url'), '', 'zzz', '%%%', Buffer.alloc(28).toString('base64url'), Buffer.from(JSON.stringify({ p: SECRET })).toString('base64url')])
      expect(() => decodeCursor(bad, guard), bad).toThrow('bad cursor');
  });
  it('a cursor sealed with another key (an earlier start of the app) is bad cursor', async () => {
    vi.resetModules();
    const { encodeCursor: foreign } = await import('./cursor');
    expect(foreign).not.toBe(encodeCursor);
    expect(() => decodeCursor(foreign({ p: 'x' }), guard)).toThrow('bad cursor');
  });
  it('real search and list cursors hide a redacted name and still page', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 31; i++) files[`a/DCR-${4000 + i}-notes.md`] = 'needle\n';
    const t = await mkTree(files);
    try {
      const s = await search(t.root, 'all', 'needle');
      expect(s.next).not.toBeNull();
      const l = await list(t.root, 'all', 'a');
      expect(cursorLeaks(s.next!, ['notes.md', 'a/DCR-40', 'DCR-40', '-notes'])).toEqual([]);
      expect(l.next).toBeNull();
    } finally { await t.cleanup(); }
  });
});
