import { http, HttpResponse } from 'msw';
import { server } from '../test/setup';
import { api, apiBlob, ApiError } from './client';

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
  it('says what happened in plain words when the body has no message: never a bare status, never raw text', async () => {
    fail(502, '', false);
    expect((await err())?.message).toBe("The app's server isn't answering. Try again in a moment.");
    fail(504, '', false);
    expect((await err())?.message).toBe("The app's server isn't answering. Try again in a moment.");
    fail(503, 'upstream down', false);
    expect((await err())?.message).toBe("The app's server isn't answering. Try again in a moment.");
    fail(500, { error: 'x' });
    expect((await err())?.message).toBe('Something went wrong on the server. Try again.');
    fail(500, '<html>oops</html>', false);
    expect((await err())?.message).toBe('Something went wrong on the server. Try again.');
    fail(404, '', false);
    expect((await err())?.message).toBe("The request didn't go through.");
    fail(500, { message: { a: 1 } });
    expect((await err())?.message).toBe('Something went wrong on the server. Try again.');
  });
  it('a refused connection reads the same as a 503, and an abort stays an abort', async () => {
    server.use(http.get('*/api/x', () => HttpResponse.error()));
    const e = await err();
    expect([e?.status, e?.message]).toEqual([503, "The app's server isn't answering. Try again in a moment."]);
    const ctl = new AbortController(); ctl.abort();
    const a = await api('GET', 'x', undefined, ctl.signal).then(() => null, (x: Error) => x);
    expect(a).not.toBeInstanceOf(ApiError);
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

describe('apiBlob', () => {
  const pdf = (disposition?: string) => server.use(http.get('*/api/pdf', ({ request }) =>
    new HttpResponse(`%PDF ${request.headers.get('x-job-hunt')}`, { headers: { 'content-type': 'application/pdf', ...(disposition && { 'content-disposition': disposition }) } })));
  it('returns the bytes and the file name from Content-Disposition, or no name', async () => {
    pdf('attachment; filename="-AD Resume $|[*].pdf"');
    const got = await apiBlob('pdf');
    expect([got.name, got.blob.size]).toEqual(['-AD Resume $|[*].pdf', '%PDF 1'.length]); // jsdom's Blob has no text(); the length says the body, x-job-hunt included, came through
    pdf();
    expect((await apiBlob('pdf')).name).toBeNull();
  });
  it('throws ApiError with the server message on a 409', async () => {
    server.use(http.get('*/api/pdf', () => HttpResponse.json({ message: 'There is no PDF to download.' }, { status: 409 })));
    const e = await apiBlob('pdf').then(() => null, (x: ApiError) => x);
    expect([e instanceof ApiError, e?.status, e?.message]).toEqual([true, 409, 'There is no PDF to download.']);
  });
});
