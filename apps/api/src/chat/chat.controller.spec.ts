import { ServerResponse } from 'node:http';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { streamText } from 'ai';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeChatCalls, fakeModels } from '../ai/models';
import { configureApp } from '../app/configure';
import { chatMessages, profile } from '../db/schema';
import { DB } from '../db/tokens';
import { ENQUEUER } from '../jobs/enqueuer';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { PROFILE_HOME, ProfileService } from '../profile/profile.service';
import { ChatController } from './chat.controller';
import { CHAT_TIMEOUT_MS, ChatService } from './chat.service';

let f: Fixture;
let app: NestExpressApplication;
let base: string;
let a: number;
let b: number;
const post = (company: string) => {
  const id = f.svc.create([`https://x.com/${company}`], false).created[0].id;
  seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: company, positionTitle: 'Eng', location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } });
  return id;
};
/** A reply that says "Part " and then waits to be aborted: what FAKE-SLOW cannot do (it waits before its first text). */
const partialModels = () => {
  const m = fakeModels();
  const chat = () => ({
    ...(m.chat() as object),
    doStream: async (o: { abortSignal?: AbortSignal }) => ({
      stream: new ReadableStream({
        start: (c) => {
          c.enqueue({ type: 'stream-start', warnings: [] });
          c.enqueue({ type: 'text-start', id: 't' });
          c.enqueue({ type: 'text-delta', id: 't', delta: 'Part ' });
          o.abortSignal?.addEventListener('abort', () => c.error(o.abortSignal?.reason));
        },
      }),
    }),
  });
  return { ...m, chat } as unknown as ReturnType<typeof fakeModels>;
};
/** A reply that ends with no text at all (a run that spent its turns on tools), or only `text`. */
const emptyModels = (text = '') => {
  const m = fakeModels();
  const chat = () => ({
    ...(m.chat() as object),
    doStream: async () => ({
      stream: new ReadableStream({
        start: (c) => {
          c.enqueue({ type: 'stream-start', warnings: [] });
          if (text) for (const p of [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }]) c.enqueue(p);
          c.enqueue({ type: 'finish', usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } }, finishReason: { unified: 'length', raw: 'max_turns' } });
          c.close();
        },
      }),
    }),
  });
  return { ...m, chat } as unknown as ReturnType<typeof fakeModels>;
};
const boot = async (timeoutMs: number, models = fakeModels()) => {
  const mod = await Test.createTestingModule({
    controllers: [ChatController],
    providers: [
      ChatService, JobsService, ProfileService,
      { provide: DB, useValue: f.handle },
      { provide: ENQUEUER, useValue: f.enq },
      { provide: CLOCK, useValue: () => f.clock.t },
      { provide: PipelineService, useValue: {} },
      { provide: PROFILE_HOME, useValue: f.home },
      { provide: AI_MODELS, useValue: models },
      { provide: CHAT_TIMEOUT_MS, useValue: timeoutMs },
    ],
  }).compile();
  app = mod.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api`;
};
beforeEach(async () => {
  f = await makeFixture();
  f.handle.db.update(profile).set({ resumeText: 'RESUME-MARKER-123' }).where(eq(profile.id, 1)).run();
  [a, b] = [post('Acme'), post('Beta')];
  fakeChatCalls.length = 0;
  await boot(60_000);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  f.cleanup();
});

const req = (method: string, path: string, body?: unknown, header = true) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(header && { 'x-job-hunt': '1' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
const rows = (id = a) => f.handle.db.select().from(chatMessages).where(eq(chatMessages.jobId, id)).orderBy(chatMessages.id).all();
const shape = (id = a) => rows(id).map((r) => [r.role, r.outcome, r.text]);
const send = async (text: string, id = a) => {
  const r = await req('POST', `/jobs/${id}/chat`, { text });
  return { r, body: await r.text() };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Starts a FAKE-SLOW reply and returns once the server has it live. */
const startSlow = async (id = a) => {
  const t0 = Date.now();
  const p = req('POST', `/jobs/${id}/chat`, { text: 'FAKE-SLOW' }).then(async (r) => ({ status: r.status, body: await r.text(), ms: Date.now() - t0 }));
  for (let i = 0; i < 100 && !(await (await req('GET', `/jobs/${id}/chat`)).json()).busy; i++) await sleep(10);
  return { done: p };
};

describe('send', () => {
  it('done: headers, body, one user and one done row, busy false when the body ends (I10)', async () => {
    const { r, body } = await send('hi');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(body).toBe('Fake reply about Acme: hi');
    const g = await (await req('GET', `/jobs/${a}/chat`)).json();
    expect(g.busy).toBe(false);
    expect(g.messages.map((m: { role: string; outcome: string | null; text: string }) => [m.role, m.outcome, m.text])).toEqual([['user', null, 'hi'], ['assistant', 'done', 'Fake reply about Acme: hi']]);
  });

  it('stop before the first chunk: empty body, ends within 2 s, row stopped and empty (I3, I8)', async () => {
    const { done: p } = await startSlow();
    await sleep(50);
    await req('POST', `/jobs/${a}/chat/stop`);
    const { body, ms } = await p;
    expect([body, ms < 2000]).toEqual(['', true]);
    expect(shape()).toEqual([['user', null, 'FAKE-SLOW'], ['assistant', 'stopped', '']]);
    expect((await (await req('GET', `/jobs/${a}/chat`)).json()).busy).toBe(false);
  });

  it('stop mid-stream keeps the text so far', async () => {
    await app.close();
    await boot(60_000, partialModels());
    const { done: p } = await startSlow();
    await sleep(50);
    expect((await req('POST', `/jobs/${a}/chat/stop`)).status).toBe(204);
    const { body, ms } = await p;
    expect([body, ms < 2000]).toEqual(['Part ', true]);
    expect(shape()).toEqual([['user', null, 'FAKE-SLOW'], ['assistant', 'stopped', 'Part ']]);
    expect((await (await req('GET', `/jobs/${a}/chat`)).json()).busy).toBe(false);
  });

  it('a reply with no text is an error the user can try again, not an empty done row', async () => {
    await app.close();
    await boot(60_000, emptyModels());
    const { r, body } = await send('hi');
    expect([r.status, body]).toEqual([200, '']);
    const last = rows().at(-1)!;
    expect([last.role, last.outcome, last.text, last.error]).toEqual(['assistant', 'error', '', 'The AI came back empty.']);
    expect((await req('POST', `/jobs/${a}/chat`, { retry: true })).status).toBe(200);
  });

  it('a reply of only whitespace is the same error', async () => {
    await app.close();
    await boot(60_000, emptyModels('\n  \n'));
    await send('hi');
    const last = rows().at(-1)!;
    expect([last.outcome, last.error]).toEqual(['error', 'The AI came back empty.']);
  });

  it('I10: the assistant row is written before the response ends, on every outcome', async () => {
    const atEnd: unknown[] = [];
    const end = ServerResponse.prototype.end;
    vi.spyOn(ServerResponse.prototype, 'end').mockImplementation(function (this: ServerResponse, ...args: unknown[]) {
      if (this.req?.method === 'POST' && this.req.url === `/api/jobs/${a}/chat`) atEnd.push(shape().at(-1));
      return (end as (...x: unknown[]) => ServerResponse).apply(this, args);
    });
    await send('hi');
    await send('FAKE-FAIL');
    expect(atEnd).toEqual([['assistant', 'done', 'Fake reply about Acme: hi'], ['assistant', 'error', 'Fake ']]);
  });

  it('stop with nothing live is 204', async () => {
    expect((await req('POST', `/jobs/${a}/chat/stop`)).status).toBe(204);
    expect(rows()).toEqual([]);
  });

  it('FAKE-FAIL: partial text kept, error row with plain words (I3)', async () => {
    const { body } = await send('FAKE-FAIL');
    expect(body).toBe('Fake ');
    const last = rows().at(-1)!;
    expect(last).toMatchObject({ role: 'assistant', outcome: 'error', text: 'Fake ' });
    expect(last.error).toBe('fake mid failure');
  });

  it('FAKE-FAIL-START: [user, assistant error ""] (I2)', async () => {
    const { r } = await send('FAKE-FAIL-START');
    expect(r.status).toBe(200);
    expect(shape()).toEqual([['user', null, 'FAKE-FAIL-START'], ['assistant', 'error', '']]);
    expect(rows().at(-1)!.error).toBe('fake start failure');
  });

  it('timeout: error row says 3 minutes', async () => {
    await app.close();
    await boot(200);
    const { body } = await send('FAKE-SLOW');
    expect(body).toBe('');
    expect(rows().at(-1)).toMatchObject({ outcome: 'error', error: "The AI didn't answer within 3 minutes." });
  });

  it('I3: a failed assistant insert still ends the response and clears live', async () => {
    f.handle.sqlite.exec(`CREATE TRIGGER no_reply BEFORE INSERT ON chat_messages WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    const err = vi.spyOn(Logger.prototype, 'error');
    const { r, body } = await send('hi');
    expect(r.status).toBe(200);
    expect(body).toBe('Fake reply about Acme: hi');
    expect(err.mock.calls.some((c) => String(c[0]).startsWith('chat-row-failed'))).toBe(true);
    expect((await (await req('GET', `/jobs/${a}/chat`)).json()).busy).toBe(false);
    f.handle.sqlite.exec('DROP TRIGGER no_reply');
    const again = await send('again');
    expect(again.r.status).toBe(200);
  });
});

describe('failures before the model call (I3)', () => {
  it('chatProfile throwing: response ends, last row is an assistant error, the next send is accepted', async () => {
    const spy = vi.spyOn(ProfileService.prototype, 'chatProfile').mockImplementationOnce(() => { throw new Error('bad prefs'); });
    const { r } = await send('hi');
    expect(r.status).toBe(200);
    expect(shape()).toEqual([['user', null, 'hi'], ['assistant', 'error', '']]);
    expect(rows().at(-1)!.error).toBe('bad prefs');
    expect((await send('again')).r.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('providerMetadata rejecting after a full reply is still done, with no cost', async () => {
    // The result class's getter, found through a throwaway call that is aborted at once.
    const probe = streamText({ model: fakeModels().chat(), prompt: 'x', abortSignal: AbortSignal.abort(), onError: () => undefined });
    const spy = vi.spyOn(Object.getPrototypeOf(probe), 'providerMetadata', 'get').mockImplementation(() => Promise.reject(new Error('meta')));
    const { body } = await send('hi');
    spy.mockRestore();
    expect(body).toBe('Fake reply about Acme: hi');
    expect(rows().at(-1)).toMatchObject({ outcome: 'done', costUsd: null, error: null });
  });
});

describe('refusals write nothing and leave live clear (I1, I13)', () => {
  it('POST and DELETE during a live reply are 409 and change no row; DELETE after stop clears', async () => {
    const { done: p } = await startSlow();
    const before = shape();
    const second = await req('POST', `/jobs/${a}/chat`, { text: 'x' });
    expect([second.status, (await second.json()).message]).toEqual([409, 'A reply is still coming.']);
    expect((await req('DELETE', `/jobs/${a}/chat`)).status).toBe(409);
    expect(shape()).toEqual(before);
    await req('POST', `/jobs/${a}/chat/stop`);
    await p;
    expect((await req('DELETE', `/jobs/${a}/chat`)).status).toBe(204);
    expect((await (await req('GET', `/jobs/${a}/chat`)).json()).messages).toEqual([]);
  });

  it('two sends in the same tick: exactly one goes live (the check and the set share a tick)', async () => {
    const svc = app.get(ChatService);
    const res = () => ({ writeHead: () => undefined, write: () => true, end: () => undefined }) as unknown as ServerResponse;
    const both = Promise.allSettled([svc.send(a, { text: 'FAKE-SLOW' }, res()), svc.send(a, { text: 'FAKE-SLOW' }, res())]);
    await sleep(20);
    svc.stop(a);
    const [x, y] = await both;
    expect([x.status, y.status]).toEqual(['fulfilled', 'rejected']);
    expect(shape()).toEqual([['user', null, 'FAKE-SLOW'], ['assistant', 'stopped', '']]);
  });

  it('a live reply on job A does not block job B', async () => {
    const { done: p } = await startSlow(a);
    expect((await send('hi', b)).r.status).toBe(200);
    await req('POST', `/jobs/${a}/chat/stop`);
    await p;
  });

  it('400 on {}, "", whitespace, 8001 chars, extra keys; no row; next send works', async () => {
    for (const body of [{}, { text: '' }, { text: '   ' }, { text: 'x'.repeat(8001) }, { text: 'hi', retry: true }, { retry: false }]) {
      expect((await req('POST', `/jobs/${a}/chat`, body)).status).toBe(400);
    }
    expect(rows()).toEqual([]);
    expect((await send('x'.repeat(8000))).r.status).toBe(200);
  });

  it('404 on an unknown job for every route; 403 without the header', async () => {
    expect((await req('POST', '/jobs/999/chat', { text: 'hi' })).status).toBe(404);
    expect((await req('GET', '/jobs/999/chat')).status).toBe(404);
    expect((await req('DELETE', '/jobs/999/chat')).status).toBe(404);
    expect((await req('POST', `/jobs/${a}/chat`, { text: 'hi' }, false)).status).toBe(403);
    expect((await req('DELETE', `/jobs/${a}/chat`, undefined, false)).status).toBe(403);
    expect((await req('POST', `/jobs/${a}/chat/stop`, undefined, false)).status).toBe(403);
    expect(rows()).toEqual([]);
  });
});

describe('retry (I4, I13)', () => {
  const retry = () => req('POST', `/jobs/${a}/chat`, { retry: true });

  it('after an error: error row deleted, one user row and a new done row', async () => {
    await send('FAKE-FAIL');
    // The retried question still contains FAKE-FAIL, so it fails again: one user row, one new error row, never two.
    const r = await retry();
    await r.text();
    expect(r.status).toBe(200);
    expect(shape()).toEqual([['user', null, 'FAKE-FAIL'], ['assistant', 'error', 'Fake ']]);
    const ids = rows().map((x) => x.id);
    expect(ids[1]).toBeGreaterThan(ids[0]);
  });

  it('after an error that clears: fail then retry answers done', async () => {
    await send('FAKE-FAIL-START');
    f.handle.db.update(chatMessages).set({ text: 'fixed' }).where(eq(chatMessages.role, 'user')).run();
    const r = await retry();
    expect(await r.text()).toBe('Fake reply about Acme: fixed');
    expect(shape()).toEqual([['user', null, 'fixed'], ['assistant', 'done', 'Fake reply about Acme: fixed']]);
  });

  it('after done: 409 JSON, no row change, then a normal send is 200', async () => {
    await send('hi');
    const before = shape();
    const r = await retry();
    expect([r.status, (await r.json()).message]).toEqual([409, 'Nothing to try again.']);
    expect(shape()).toEqual(before);
    expect((await send('y')).r.status).toBe(200);
  });

  it('after stopped: 409', async () => {
    const { done: p } = await startSlow();
    await req('POST', `/jobs/${a}/chat/stop`);
    await p;
    expect((await retry()).status).toBe(409);
  });

  it('on an empty chat: 409', async () => {
    expect((await retry()).status).toBe(409);
    expect(rows()).toEqual([]);
  });

  it('a lone error row is 409, not 500, and is kept', async () => {
    f.handle.db.insert(chatMessages).values({ jobId: a, role: 'assistant', text: '', outcome: 'error', error: 'x', createdAt: new Date() }).run();
    expect((await retry()).status).toBe(409);
    expect(rows()).toHaveLength(1);
  });

  it('a trailing user row (a restart mid-reply) is answered', async () => {
    f.handle.db.insert(chatMessages).values({ jobId: a, role: 'user', text: 'left over', createdAt: new Date() }).run();
    const r = await retry();
    expect(await r.text()).toBe('Fake reply about Acme: left over');
    expect(shape()).toEqual([['user', null, 'left over'], ['assistant', 'done', 'Fake reply about Acme: left over']]);
  });

  it('retry on job A touches only job A', async () => {
    await send('FAKE-FAIL', b);
    await send('FAKE-FAIL');
    await retry();
    expect(shape(b)).toEqual([['user', null, 'FAKE-FAIL'], ['assistant', 'error', 'Fake ']]);
  });
});

describe('prompt (I5) and logs (I14)', () => {
  it('system has this job and the resume, not the other job; history keeps only answered turns of this job', async () => {
    await send('other job question', b);
    await send('first');
    await send('FAKE-FAIL');
    const { done: p } = await startSlow();
    await req('POST', `/jobs/${a}/chat/stop`);
    await p;
    fakeChatCalls.length = 0;
    await send('last');
    const call = fakeChatCalls.at(-1)!;
    expect(call.system).toContain('Acme');
    expect(call.system).toContain('RESUME-MARKER-123');
    expect(call.system).not.toContain('Beta');
    const texts = (call.messages as { content: { text: string }[] }[]).map((m) => m.content[0].text);
    // FAKE-FAIL's error turn is out; so is FAKE-SLOW's stopped turn (empty); "other job question" belongs to job B.
    expect(texts).toEqual(['first', 'Fake reply about Acme: first', 'last']);
  });

  it('a stopped turn with empty text is not in the history', async () => {
    f.handle.db.insert(chatMessages).values([{ jobId: a, role: 'user', text: 'gone', createdAt: new Date() }, { jobId: a, role: 'assistant', text: '', outcome: 'stopped', createdAt: new Date() }]).run();
    await send('now');
    const msgs = fakeChatCalls.at(-1)!.messages as { content: { text: string }[] }[];
    expect(msgs.map((m) => m.content[0].text)).toEqual(['now']);
  });

  it('I14: no log line carries the resume or the question text', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'error', 'warn', 'debug', 'verbose'] as const) vi.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    await send('a secret question');
    await send('FAKE-FAIL');
    expect(lines.filter((l) => l.startsWith('chat-start') || l.startsWith('chat-done'))).toHaveLength(4);
    expect(lines.join('\n')).not.toContain('RESUME-MARKER-123');
    expect(lines.join('\n')).not.toContain('a secret question');
    const done = JSON.parse(lines.find((l) => l.startsWith('chat-done'))!.slice('chat-done '.length));
    expect(done).toMatchObject({ jobId: a, outcome: 'done', historyRows: 0, toolCalls: 0, chars: 'Fake reply about Acme: a secret question'.length, errorKind: null });
    expect(done.promptChars).toBeGreaterThan(100);
  });
});
