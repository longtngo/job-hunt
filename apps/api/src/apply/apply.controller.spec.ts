import type { EnabledResult } from '@jh/shared';
import { ConflictException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { savedAnswers } from '../db/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApp } from '../app/configure';
import { openDb, type DbHandle } from '../db/db';
import { DB } from '../db/tokens';
import { ApplyController } from './apply.controller';
import { ApplyService } from './apply.service';
import { SavedAnswers } from '../fill/saved-answers';

/** Run 9 has ended: every run action on it is refused as the service refuses it (409). */
const STALE = 9;
const refusal = () => new ConflictException('That run is not the current one.');
/** A sync service method: on the stale run it throws, as the service's does. */
const throws = <R>(f: (id: number, ...a: never[]) => R) => vi.fn((id: number, ...a: unknown[]) => {
  if (id === STALE) throw refusal();
  return f(id, ...(a as never[]));
});
/** An async service method: on the stale run it rejects, as the service's does. */
const rejects = <R>(f: (id: number, ...a: never[]) => Promise<R>) => vi.fn((id: number, ...a: unknown[]) => (id === STALE ? Promise.reject(refusal()) : f(id, ...(a as never[]))));
const fakeService = () => {
  return {
    summary: vi.fn(() => ({ now: null, queue: [], finished: [], paused: false, needsYou: 0 })),
    enqueue: vi.fn((ids: number[]) => ({ queued: ids.map((jobId, i) => ({ jobId, runId: 100 + i })), skipped: [] })),
    basics: vi.fn(() => ({ fullName: 'Ada', email: 'ada@x.io', phone: null, city: null })),
    frame: vi.fn<(after: number) => Promise<unknown>>(async () => null),
    setPaused: vi.fn(),
    setEnabled: vi.fn(async (_on: boolean, _stop?: number[]): Promise<EnabledResult> => ({ removed: 0, liveEnd: null })),
    detail: throws((id: number) => ({ id, state: 'running', record: id === 2 ? { host: 'acme.example', pages: 1, fields: [{ label: 'SSN', value: '(hidden)' }], answered: 0, tookControl: 0, confirmation: null, sent: [] } : null })),
    remove: throws(() => undefined),
    stop: rejects(async () => undefined),
    close: rejects(async () => undefined),
    next: throws(() => undefined),
    answer: throws(() => undefined),
    draftAgain: rejects(async () => true),
    control: rejects(async () => undefined),
    input: rejects(async () => undefined),
    approve: throws(() => undefined),
    confirm: throws(() => undefined),
    keepOpen: throws(() => undefined),
    startOver: throws(() => 42),
    reopen: throws(() => 43),
    attach: vi.fn(async (id: number, _f: unknown, _s: AbortSignal): Promise<'taken' | { refused: string }> => { if (id === STALE) throw refusal(); return 'taken'; }),
    screenshot: throws(() => Buffer.from([0xff, 0xd8, 0xff, 0xd9])),
  };
};

let home: string;
let handle: DbHandle;
let app: NestExpressApplication;
let base: string;
let svc: ReturnType<typeof fakeService>;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-applyc-'));
  handle = await openDb(home);
  svc = fakeService();
  const mod = await Test.createTestingModule({
    controllers: [ApplyController],
    providers: [SavedAnswers, { provide: DB, useValue: handle }, { provide: ApplyService, useValue: svc }],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
});
afterEach(async () => {
  await app.close();
  handle.close();
  rmSync(home, { recursive: true, force: true });
});
const send = async (method: string, path: string, body?: unknown, header = true) => {
  const headers: Record<string, string> = header ? { 'x-job-hunt': '1' } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, body: type.includes('json') && buf.length ? JSON.parse(buf.toString()) : buf.length ? buf : undefined, headers: r.headers };
};
const json = send;

/** Every write route with a valid body, the service method it reaches and that method's arguments. */
const WRITES: [string, string, unknown, keyof ReturnType<typeof fakeService>, unknown[]][] = [
  ['POST', '/apply', { ids: [3] }, 'enqueue', [[3]]],
  ['POST', '/apply/pause', { paused: true }, 'setPaused', [true]],
  ['POST', '/apply/enabled', { enabled: false, stopRuns: [4, 5] }, 'setEnabled', [false, [4, 5]]],
  ['DELETE', '/apply/runs/1?action=remove', undefined, 'remove', [1]],
  ['DELETE', '/apply/runs/1?action=stop', undefined, 'stop', [1]],
  ['DELETE', '/apply/runs/1?action=close', undefined, 'close', [1]],
  ['POST', '/apply/runs/1/next', undefined, 'next', [1]],
  ['POST', '/apply/runs/1/answer', { fieldId: 'f1', value: 'x' }, 'answer', [1, { fieldId: 'f1', value: 'x' }]],
  ['POST', '/apply/runs/1/draft', { fieldId: 'f1' }, 'draftAgain', [1, 'f1', undefined]],
  ['POST', '/apply/runs/1/draft', { fieldId: 'f1', mine: 'My edit' }, 'draftAgain', [1, 'f1', 'My edit']],
  ['POST', '/apply/runs/1/control', { take: true }, 'control', [1, true]],
  ['POST', '/apply/runs/1/input', { type: 'back' }, 'input', [1, { type: 'back' }]],
  ['POST', '/apply/runs/1/submit', undefined, 'approve', [1, undefined]],
  ['POST', '/apply/runs/1/submit', { page: 'abc123' }, 'approve', [1, 'abc123']],
  ['POST', '/apply/runs/1/confirm', { sent: false }, 'confirm', [1, false]],
  ['POST', '/apply/runs/1/keep-open', undefined, 'keepOpen', [1]],
  ['POST', '/apply/runs/1/reopen', undefined, 'reopen', [1]],
  ['POST', '/apply/runs/1/start-over', undefined, 'startOver', [1]],
];

describe('/apply routes', () => {
  it('reads: summary, basics, a run, its screenshot and its record', async () => {
    expect(await json('GET', '/apply')).toMatchObject({ status: 200, body: { now: null, queue: [], finished: [], paused: false, needsYou: 0 } });
    expect(await json('GET', '/apply/basics')).toMatchObject({ status: 200, body: { fullName: 'Ada', email: 'ada@x.io', phone: null, city: null } });
    expect(await json('GET', '/apply/runs/1')).toMatchObject({ status: 200, body: { id: 1, state: 'running' } });
    expect(svc.detail).toHaveBeenCalledWith(1);
    const shot = await send('GET', '/apply/runs/1/screenshot');
    expect(shot.status).toBe(200);
    expect(shot.headers.get('content-type')).toBe('image/jpeg');
    expect(shot.body).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const rec = await send('GET', '/apply/runs/2/record');
    expect(rec.status).toBe(200);
    expect(rec.headers.get('content-type')).toMatch(/^application\/json/);
    expect(rec.headers.get('content-disposition')).toBe('attachment; filename="application-2.json"');
    expect(rec.body).toMatchObject({ host: 'acme.example', fields: [{ label: 'SSN', value: '(hidden)' }] });
    // A run with no record (not sent): 404, not an empty download.
    expect((await send('GET', '/apply/runs/1/record')).status).toBe(404);
  });

  it('POST /apply/enabled: parsed values reach setEnabled and its result is the body', async () => {
    svc.setEnabled.mockResolvedValueOnce({ removed: 2, liveEnd: 'confirm' });
    expect(await json('POST', '/apply/enabled', { enabled: false, stopRuns: [4, 5] })).toMatchObject({ status: 200, body: { removed: 2, liveEnd: 'confirm' } });
    expect(svc.setEnabled).toHaveBeenLastCalledWith(false, [4, 5]);
    await json('POST', '/apply/enabled', { enabled: true });
    expect(svc.setEnabled).toHaveBeenLastCalledWith(true, undefined);
  });

  it('POST /apply/enabled: more than 1000 open runs can still be turned off (the queue is uncapped)', async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => i + 1);
    svc.setEnabled.mockResolvedValueOnce({ removed: 1001, liveEnd: null });
    expect((await json('POST', '/apply/enabled', { enabled: false, stopRuns: ids })).status).toBe(200);
    expect(svc.setEnabled).toHaveBeenLastCalledWith(false, ids);
  });

  it('POST /apply/enabled: the stale-list refusal is 409 with { message, queued, live, ids } as parsed JSON', async () => {
    const body = { message: 'The runs changed. Check the list and try again.', queued: 2, live: 1, ids: [4, 5, 9] };
    svc.setEnabled.mockRejectedValueOnce(new ConflictException(body));
    const r = await json('POST', '/apply/enabled', { enabled: false, stopRuns: [4] });
    expect(r.status).toBe(409);
    expect(r.body).toEqual(body);
  });

  it('writes: each reaches its service method with the parsed values; answers 201 with a body or 204', async () => {
    expect(await json('POST', '/apply', { ids: [3, 4] })).toMatchObject({ status: 201, body: { queued: [{ jobId: 3, runId: 100 }, { jobId: 4, runId: 101 }], skipped: [] } });
    expect(svc.enqueue).toHaveBeenCalledWith([3, 4]);
    expect(await json('POST', '/apply/runs/1/start-over')).toMatchObject({ status: 201, body: { id: 42 } });
    expect(svc.startOver).toHaveBeenCalledWith(1);
    expect(await json('POST', '/apply/runs/1/reopen')).toMatchObject({ status: 201, body: { id: 43 } });
    expect(svc.reopen).toHaveBeenCalledWith(1);
    for (const [method, path, body, fn, args] of WRITES.slice(1, -1).filter((w) => w[3] !== 'draftAgain' && w[3] !== 'setEnabled' && w[3] !== 'reopen')) {
      vi.clearAllMocks();
      expect([path, (await json(method, path, body)).status]).toEqual([path, 204]);
      // Exactly its own method, once, with the parsed values.
      expect([path, Object.entries(svc).filter(([, m]) => m.mock.calls.length).map(([k, m]) => `${k}x${m.mock.calls.length}`)]).toEqual([path, [`${fn}x1`]]);
      expect([path, svc[fn].mock.calls[0]]).toEqual([path, args]);
    }
  });

  it('draft: 200 with { drafted }', async () => {
    expect(await json('POST', '/apply/runs/1/draft', { fieldId: 'f1' })).toMatchObject({ status: 200, body: { drafted: true } });
    expect(svc.draftAgain).toHaveBeenCalledWith(1, 'f1', undefined);
    svc.draftAgain.mockResolvedValueOnce(false);
    expect(await json('POST', '/apply/runs/1/draft', { fieldId: 'f1' })).toMatchObject({ status: 200, body: { drafted: false } });
    // Redraft from my edit: your text reaches the runner, and the answer is the same 200 { drafted }.
    svc.draftAgain.mockResolvedValueOnce(false);
    expect(await json('POST', '/apply/runs/1/draft', { fieldId: 'f1', mine: 'My own words' })).toMatchObject({ status: 200, body: { drafted: false } });
    expect(svc.draftAgain).toHaveBeenLastCalledWith(1, 'f1', 'My own words');
  });

  it('stale run id -> 409 (input, submit, control, answer on an ended run)', async () => {
    for (const [path, body] of [['input', { type: 'key', key: 'Enter' }], ['submit', undefined], ['control', { take: false }], ['answer', { fieldId: 'f1', skip: true }]] as const) {
      const r = await json('POST', `/apply/runs/${STALE}/${path}`, body);
      expect([path, r.status, r.body?.message]).toEqual([path, 409, 'That run is not the current one.']);
    }
  });

  it('write without x-job-hunt -> 403, and the service is never reached', async () => {
    for (const [method, path, body] of WRITES) expect([method, path, (await send(method, path, body, false)).status]).toEqual([method, path, 403]);
    for (const [, , , fn] of WRITES) expect([fn, svc[fn].mock.calls.length]).toEqual([fn, 0]);
  });

  it('bad bodies and queries -> 400, and the service is never reached', async () => {
    const bad: [string, string, unknown][] = [
      ['POST', '/apply', { ids: [] }],
      ['POST', '/apply', { ids: [1.5] }],
      ['POST', '/apply', { ids: [1], extra: 1 }],
      ['POST', '/apply/pause', { paused: 'yes' }],
      ['POST', '/apply/enabled', { enabled: 'yes' }],
      ['POST', '/apply/enabled', { enabled: false, stopRuns: [0] }],
      ['POST', '/apply/enabled', { enabled: false, stopRuns: [1.5] }],
      ['POST', '/apply/enabled', { enabled: false, extra: 1 }],
      ['DELETE', '/apply/runs/1', undefined],
      ['DELETE', '/apply/runs/1?action=delete', undefined],
      ['POST', '/apply/runs/1/answer', { fieldId: 'f1', value: 'x', extra: 1 }],
      ['POST', '/apply/runs/1/draft', { fieldId: 'f1', extra: 1 }],
      ['POST', '/apply/runs/1/draft', { fieldId: 'x'.repeat(21) }],
      ['POST', '/apply/runs/1/control', {}],
      ['POST', '/apply/runs/1/control', { take: 'yes' }],
      ['POST', '/apply/runs/1/input', { type: 'click', x: 1, y: 1, clickCount: 1, button: 'middle' }],
      ['POST', '/apply/runs/1/confirm', { sent: 1 }],
      ['POST', '/apply/runs/abc/submit', undefined],
      ['GET', '/apply/live?after=-1', undefined],
    ];
    for (const [method, path, body] of bad) expect([method, path, (await send(method, path, body)).status]).toEqual([method, path, 400]);
    for (const [, , , fn] of WRITES) expect([fn, svc[fn].mock.calls.length]).toEqual([fn, 0]);
    expect(svc.frame).not.toHaveBeenCalled();
  });

  it('GET /live: the frame, or 204 when nothing changed; never cached', async () => {
    const none = await send('GET', '/apply/live?after=5');
    expect([none.status, none.body, none.headers.get('cache-control')]).toEqual([204, undefined, 'no-store']);
    expect(svc.frame).toHaveBeenCalledWith(5);
    svc.frame.mockResolvedValueOnce({ seq: 6, runId: 1, jpeg: 'abc', path: '/apply', host: 'acme.example' });
    const one = await send('GET', '/apply/live');
    expect([one.status, one.body, one.headers.get('cache-control')]).toEqual([200, { seq: 6, runId: 1, jpeg: 'abc', path: '/apply', host: 'acme.example' }, 'no-store']);
    expect(svc.frame).toHaveBeenLastCalledWith(0);
  });
});

describe('a deleted saved answer can be brought back', () => {
  it('the same row returns with its id, count, last use and place; once, and not over a newer answer', async () => {
    const a = (await json('POST', '/apply/answers', { question: 'Restore one', answer: 'yes' })).body;
    const b = (await json('POST', '/apply/answers', { question: 'Restore two', answer: 'no' })).body;
    handle.db.update(savedAnswers).set({ uses: 3, lastUsedOn: 'Acme' }).where(eq(savedAnswers.id, a.id)).run();
    const before = (await json('GET', '/apply/answers')).body;
    expect((await json('DELETE', `/apply/answers/${a.id}`)).status).toBe(204);
    expect((await json('POST', `/apply/answers/${a.id}/restore`)).body).toMatchObject({ id: a.id, uses: 3, lastUsedOn: 'Acme' });
    expect((await json('GET', '/apply/answers')).body).toEqual(before);
    expect((await json('POST', `/apply/answers/${a.id}/restore`)).status).toBe(404);
    expect((await json('POST', `/apply/answers/${b.id}/restore`)).status).toBe(404); // never deleted
    await json('DELETE', `/apply/answers/${b.id}`);
    await json('POST', '/apply/answers', { question: 'restore TWO?', answer: 'newer' });
    expect((await json('POST', `/apply/answers/${b.id}/restore`)).status).toBe(409);
  });

  it('not after the Undo window', async () => {
    const a = (await json('POST', '/apply/answers', { question: 'Restore late', answer: 'yes' })).body;
    await json('DELETE', `/apply/answers/${a.id}`);
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    expect((await json('POST', `/apply/answers/${a.id}/restore`)).status).toBe(404);
    later.mockRestore();
  });
});

describe('/apply/answers', () => {
  it('add, list, edit, delete; 404 on an unknown or non-numeric id, 409 on a duplicate, 400 on a bad body', async () => {
    const a = (await json('POST', '/apply/answers', { question: 'Pronouns', answer: 'she/her' })).body;
    expect(a).toMatchObject({ key: 'pronouns', uses: 0 });
    const b = (await json('POST', '/apply/answers', { question: 'Hobby', answer: 'chess' })).body;
    expect((await json('POST', '/apply/answers', { question: 'pronouns?', answer: 'x' })).status).toBe(409);
    expect((await json('POST', '/apply/answers', { question: '', answer: 'x' })).status).toBe(400);
    expect((await json('POST', '/apply/answers', { question: 'Q', answer: 'x', extra: 1 })).status).toBe(400);
    expect((await json('PATCH', `/apply/answers/${b.id}`, { question: 'Pronouns', answer: 'x' })).status).toBe(409);
    expect((await json('PATCH', `/apply/answers/${b.id}`, { question: 'Hobby', answer: 'go' })).body.answer).toBe('go');
    expect((await json('PATCH', '/apply/answers/999', { question: 'Z', answer: 'x' })).status).toBe(404);
    expect((await json('PATCH', '/apply/answers/abc', { question: 'Z', answer: 'x' })).status).toBe(400);
    expect((await json('DELETE', '/apply/answers/999')).status).toBe(404);
    expect((await json('DELETE', `/apply/answers/${a.id}`)).status).toBe(204);
    expect((await json('GET', '/apply/answers')).body.map((r: { key: string }) => r.key)).toEqual(['hobby']);
  });
});

describe('POST /apply/runs/:id/file', () => {
  const MAX = 10 * 1024 * 1024;
  const upload = async (name: string, bytes: Buffer, id = 1, header = true, field = 'file') => {
    const form = new FormData();
    form.append(field, new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), name);
    const r = await fetch(`${base}/apply/runs/${id}/file`, { method: 'POST', headers: header ? { 'x-job-hunt': '1' } : {}, body: form });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : undefined };
  };
  const got = () => svc.attach.mock.calls.at(-1) as unknown as [number, { originalname: string; mimetype: string; buffer: Buffer } | { saved: true }, AbortSignal];

  it('403 without x-job-hunt, and the service is never reached', async () => {
    expect((await upload('a.pdf', Buffer.from('x'), 1, false)).status).toBe(403);
    expect((await send('POST', '/apply/runs/1/file', { saved: true }, false)).status).toBe(403);
    expect(svc.attach).not.toHaveBeenCalled();
  });

  it('exactly 10 MiB is accepted; one byte more is 413 with the card\'s words and never reaches the service', async () => {
    expect(await upload('a.pdf', Buffer.alloc(MAX))).toEqual({ status: 200, body: { result: 'taken' } });
    expect((got()[1] as { buffer: Buffer }).buffer.length).toBe(MAX);
    svc.attach.mockClear();
    const big = await upload('big.pdf', Buffer.alloc(MAX + 1));
    expect(big.status).toBe(413);
    expect(big.body.message).toBe('File is over 10 MB.');
    expect(svc.attach).not.toHaveBeenCalled();
  });

  it('a non-ASCII name arrives intact, and a path in the name reaches the service as sent (the service takes the base name)', async () => {
    await upload('Résumé Nguyễn.pdf', Buffer.from('x'));
    expect(got()[1]).toMatchObject({ originalname: 'Résumé Nguyễn.pdf', mimetype: 'application/pdf' });
  });

  it('{ saved: true } as JSON; refused answers 200 with the reason; a stale run is 409', async () => {
    expect((await send('POST', '/apply/runs/1/file', { saved: true })).body).toEqual({ result: 'taken' });
    expect(got()[1]).toEqual({ saved: true });
    svc.attach.mockResolvedValueOnce({ refused: 'The page said no' });
    expect((await send('POST', '/apply/runs/1/file', { saved: true })).body).toEqual({ result: 'refused', reason: 'The page said no' });
    expect((await upload('a.pdf', Buffer.from('x'), STALE)).status).toBe(409);
  });

  it('neither a file nor { saved: true } -> 400 and the service is never reached', async () => {
    svc.attach.mockClear();
    for (const body of [{}, { saved: false }, { saved: true, extra: 1 }, { saved: 'true' }]) expect((await send('POST', '/apply/runs/1/file', body)).status).toBe(400);
    expect((await upload('a.pdf', Buffer.from('x'), 1, true, 'other')).status).toBe(400); // the wrong field name is no file
    expect(svc.attach).not.toHaveBeenCalled();
  });

  it('the caller going away aborts the signal the service waits on', async () => {
    let seen!: AbortSignal;
    let release!: () => void;
    svc.attach.mockImplementationOnce(async (_i, _f, s) => {
      seen = s;
      await new Promise<void>((r) => (release = r));
      return 'taken';
    });
    const ac = new AbortController();
    const p = fetch(`${base}/apply/runs/1/file`, { method: 'POST', headers: { 'x-job-hunt': '1', 'content-type': 'application/json' }, body: '{"saved":true}', signal: ac.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen.aborted).toBe(false);
    ac.abort();
    await vi.waitFor(() => expect(seen.aborted).toBe(true));
    release();
    await p;
  });
});
