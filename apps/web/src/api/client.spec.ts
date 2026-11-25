import { http, HttpResponse } from 'msw';
import { server } from '../test/setup';
import { api, ApiError } from './client';

const fail = (status: number, body: unknown, json = true) =>
  server.use(http.get('*/api/x', () => (json ? HttpResponse.json(body as object, { status }) : new HttpResponse(body as string, { status }))));
const err = async () => api('GET', 'x').then(() => null, (e: ApiError) => e);

describe('api errors', () => {
  it('uses the message of a JSON error body (Nest shape)', async () => {
    fail(400, { statusCode: 400, message: 'url must be http(s)', error: 'Bad Request' });
    const e = await err();
    expect(e?.message).toBe('url must be http(s)');
    expect(e?.status).toBe(400);
  });
  it('joins an array message (class-validator shape)', async () => {
    fail(400, { message: ['a is required', 'b is bad'] });
    expect((await err())?.message).toBe('a is required; b is bad');
  });
  it('falls back to the raw text for non-JSON, JSON without message, and empty bodies', async () => {
    fail(502, 'upstream down', false);
    expect((await err())?.message).toBe('upstream down');
    fail(500, { error: 'x' });
    expect((await err())?.message).toBe('{"error":"x"}');
    fail(500, '', false);
    expect((await err())?.message).toBe('HTTP 500');
  });
  it('a non-string message is not used', async () => {
    fail(500, { message: { a: 1 } });
    expect((await err())?.message).toBe('{"message":{"a":1}}');
  });
});

describe('api request header', () => {
  it('sends x-job-hunt: 1 on every method, multipart included', async () => {
    const seen: string[] = [];
    server.use(http.all('*/api/h', ({ request }) => { seen.push(`${request.method}:${request.headers.get('x-job-hunt')}`); return HttpResponse.json({}); }));
    await api('GET', 'h');
    await api('POST', 'h', { a: 1 });
    await api('PUT', 'h', { a: 1 });
    await api('DELETE', 'h');
    await api('POST', 'h', new FormData());
    expect(seen).toEqual(['GET:1', 'POST:1', 'PUT:1', 'DELETE:1', 'POST:1']);
  });
});
