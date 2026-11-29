import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { startFixtureServer } from './fixture-server';

describe('startFixtureServer', () => {
  it('matches the raw path, then the pathname; answers raw bodies with their type, headers and delay', async () => {
    const s = await startFixtureServer({
      '/a?x=1': { html: 'exact' },
      '/a': { body: 'k=v', contentType: 'text/plain', headers: { 'x-t': '1' }, delayMs: 300 },
    });
    try {
      expect(await (await fetch(s.url('/a?x=1'))).text()).toBe('exact');
      const t0 = Date.now();
      const r = await fetch(s.url('/a?y=2'));
      expect([await r.text(), r.headers.get('content-type'), r.headers.get('x-t')]).toEqual(['k=v', 'text/plain', '1']);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
      expect((await fetch(s.url('/none'))).status).toBe(500);
    } finally {
      await s.close();
    }
  });

  it('onRequest sees the body and its route wins; undefined falls back to the routes', async () => {
    const seen: string[] = [];
    const s = await startFixtureServer({ '/r': { html: 'route' } }, { onRequest: (q) => (seen.push(`${q.method} ${q.url} ${q.body}`), q.method === 'POST' ? { html: 'hook' } : undefined) });
    try {
      expect(await (await fetch(s.url('/r'), { method: 'POST', body: 'b=1' })).text()).toBe('hook');
      expect(await (await fetch(s.url('/r'))).text()).toBe('route');
      expect(seen).toEqual(['POST /r b=1', 'GET /r ']);
    } finally {
      await s.close();
    }
  });

  it('serves 127.0.0.2 when asked', async () => {
    const s = await startFixtureServer({ '/': { html: 'b2' } }, { host: '127.0.0.2' });
    try {
      expect(s.origin).toMatch(/^http:\/\/127\.0\.0\.2:\d+$/);
      expect(await (await fetch(s.url('/'))).text()).toBe('b2');
    } finally {
      await s.close();
    }
  });

  it('accepts a WebSocket and counts data frames, split across packets or packed in one; not control frames', async () => {
    const s = await startFixtureServer({});
    const sock = connect(Number(new URL(s.origin).port), '127.0.0.1');
    try {
      const reply = new Promise<string>((ok) => sock.once('data', (d) => ok(d.toString())));
      sock.write(`GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      expect(await reply).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo='); // RFC 6455's own example
      const frame = (opcode: number, payload: Buffer) => Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | payload.length]), Buffer.alloc(4), payload]);
      const big = Buffer.concat([Buffer.from([0x81, 0x80 | 126, 0x01, 0x00]), Buffer.alloc(4), Buffer.alloc(256, 'x')]);
      sock.write(frame(1, Buffer.from('555')).subarray(0, 3));
      await new Promise((r) => setTimeout(r, 50));
      sock.write(Buffer.concat([frame(1, Buffer.from('555')).subarray(3), frame(9, Buffer.from('p')), frame(2, Buffer.from([1])), big, frame(1, Buffer.from('after'))]));
      for (let i = 0; i < 40 && s.wsFrames() < 4; i++) await new Promise((r) => setTimeout(r, 25));
      expect(s.wsFrames()).toBe(4); // the frame after the 16-bit-length one parses: framing kept in step
    } finally {
      sock.destroy();
      await s.close();
    }
  });
});
