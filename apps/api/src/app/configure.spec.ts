import { Controller, Get, Logger, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { request } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { configureApp } from './configure';

@Controller('t')
class TController {
  @Get() get() { return { ok: true }; }
  @Post() post() { return { ok: true }; }
}

let app: NestExpressApplication;
let port: number;
beforeAll(async () => {
  const mod = await Test.createTestingModule({ controllers: [TController] }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  port = Number(new URL(await app.getUrl()).port);
});
afterAll(() => app.close());

// node:http, because fetch forbids setting Host and Sec-Fetch-*.
const send = (method: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<number>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/api/t', method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.end(body);
  });

describe('requestGuard', () => {
  it('foreign Host is 403', async () => expect(await send('GET', { host: 'evil.example:' + port })).toBe(403));
  it('right host, wrong port is 403', async () => expect(await send('GET', { host: '127.0.0.1:1' })).toBe(403));
  it('Host 127.0.0.1:<port> and localhost:<port> are 200', async () => {
    expect(await send('GET')).toBe(200);
    expect(await send('GET', { host: `localhost:${port}` })).toBe(200);
  });
  it('urlencoded, multipart and text/plain POST without the header are 403', async () => {
    expect(await send('POST', { 'content-type': 'application/x-www-form-urlencoded' }, 'a=1')).toBe(403);
    expect(await send('POST', { 'content-type': 'multipart/form-data; boundary=x' }, '--x--')).toBe(403);
    expect(await send('POST', { 'content-type': 'text/plain' }, 'hi')).toBe(403);
  });
  it('POST with x-job-hunt: 1 is 201; a different value is 403', async () => {
    expect(await send('POST', { 'x-job-hunt': '1' })).toBe(201);
    expect(await send('POST', { 'x-job-hunt': '0' })).toBe(403);
  });
  it('Sec-Fetch-Site: cross-site and same-site are 403; same-origin and none are 200', async () => {
    expect(await send('GET', { 'sec-fetch-site': 'cross-site' })).toBe(403);
    expect(await send('GET', { 'sec-fetch-site': 'same-site' })).toBe(403);
    expect(await send('GET', { 'sec-fetch-site': 'same-origin' })).toBe(200);
    expect(await send('GET', { 'sec-fetch-site': 'none' })).toBe(200);
  });
  it('web mode: a pairing header changes nothing', async () => {
    expect(await send('GET', { 'x-job-hunt-pairing': 'anything' })).toBe(200);
    expect(await send('GET', { 'x-job-hunt-pairing-challenge': '8PHy8_T19vf4-fr7_P3-_w' })).toBe(200);
    expect(await send('POST', { 'x-job-hunt-pairing': 'anything' })).toBe(403); // still needs x-job-hunt
  });
});

describe('requestGuard refusal logging', () => {
  // The user reads the API log to see an extension send and why one was refused, so each refusal names itself.
  it('logs one warn per refusal with the reason, method, path and origin; an allowed request logs nothing', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await send('GET', { host: `evil.example:${port}` });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatchObject({ event: 'request-refused', reason: 'Foreign host', method: 'GET', path: '/api/t' });
      warn.mockClear();

      await send('GET', { 'sec-fetch-site': 'cross-site' });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatchObject({ event: 'request-refused', reason: 'Cross-site request', method: 'GET' });
      warn.mockClear();

      await send('POST', { 'content-type': 'text/plain' }, 'hi');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatchObject({ event: 'request-refused', reason: 'Missing x-job-hunt header', method: 'POST' });
      warn.mockClear();

      await send('GET');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
