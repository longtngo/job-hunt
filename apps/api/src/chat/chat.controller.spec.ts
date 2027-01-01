import { ServerResponse } from 'node:http';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { companyKey, prompts, type FieldSource } from '@jh/shared';
import { streamText } from 'ai';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeChatCalls, fakeModels, type Server } from '../ai/models';
import { configureApp } from '../app/configure';
import { applyRuns, chatMessages, jobs, mcpServers, profile, sentForms } from '../db/schema';
import { DB } from '../db/tokens';
import { ENQUEUER } from '../jobs/enqueuer';
import { CLOCK, JobsService } from '../jobs/jobs.service';
import { makeFixture, seedRun, type Fixture } from '../jobs/test-helpers';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { PROFILE_HOME, ProfileService } from '../profile/profile.service';
import { ChatController } from './chat.controller';
import { CHAT_SERVERS, CHAT_TIMEOUT_MS, ChatService, chatJobOf } from './chat.service';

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
const noServers = { enabled: () => [], ticked: () => [] };
const boot = async (timeoutMs: number, models = fakeModels(), servers: object = noServers) => {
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
      { provide: CHAT_SERVERS, useValue: servers },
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

const req = (method: string, path: string, body?: unknown, header = true, accept?: string) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(header && { 'x-job-hunt': '1' }), ...(accept !== undefined && { accept }) }, body: body === undefined ? undefined : JSON.stringify(body) });
const rows = (id = a) => f.handle.db.select().from(chatMessages).where(eq(chatMessages.jobId, id)).orderBy(chatMessages.id).all();
const shape = (id = a) => rows(id).map((r) => [r.role, r.outcome, r.text]);
const send = async (text: string, id = a, accept?: string) => {
  const r = await req('POST', `/jobs/${id}/chat`, { text }, true, accept);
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

const NDJSON = 'application/x-ndjson';
const events = (body: string) => body.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; text: string });
const joined = (body: string) => events(body).filter((e) => e.type === 'text').map((e) => e.text).join('');

describe('the web search guard', () => {
  const ask = async (guard: { hooks: ((...a: never[]) => Promise<unknown>)[] }, query: string) =>
    JSON.stringify(await guard.hooks[0](...([{ tool_name: 'WebSearch', tool_input: { query } }, 'id', {}] as never[])));

  it('is built from this profile\'s contact details, resume, LinkedIn text and note, and this job\'s notes; the job\'s own words stay searchable', async () => {
    f.handle.db.update(profile).set({
      resumeText: 'one two three four five six seven eight', linkedinText: 'nine ten eleven twelve thirteen fourteen fifteen sixteen', prefsJson: JSON.stringify({ note: 'red orange yellow green blue indigo violet pink', dealbreakers: ['no on call weeks for me at all'] }),
      applyJson: JSON.stringify({ email: 'jane@mail.example', phone: '415 555 0142' }),
    }).where(eq(profile.id, 1)).run();
    const company = 'Gamma Delta Epsilon Zeta Eta Theta Iota Kappa';
    const title = 'principal payments platform software engineer for card settlement';
    const description = 'you will own the nightly ledger reconciliation pipeline';
    const id = post(company);
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: company, positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description, benefits: [], companyClaims: [] } });
    f.handle.db.update(jobs).set({ notes: `alpha bravo charlie delta echo foxtrot golf hotel and ${company}, ${title}, or ${title}, ${company}, ${description}` }).where(eq(jobs.id, id)).run();
    await app.close();
    const models = fakeModels();
    const chat = vi.spyOn(models, 'chat');
    await boot(60_000, models);
    await send('hi', id);
    const guard = chat.mock.calls[0][0]!.guard!;
    for (const q of ['jane@mail.example', '4155550142', 'one two three four five six seven eight', 'nine ten eleven twelve thirteen fourteen fifteen sixteen', 'red orange yellow green blue indigo violet pink', 'alpha bravo charlie delta echo foxtrot golf hotel', 'no on call weeks for me at all'])
      expect(await ask(guard as never, q), q).toContain('deny');
    // Eight words or more each, all in the notes too: only the job's own words let them through.
    for (const q of [`${company} reviews`, `${title} pay`, 'Eta Theta Iota Kappa principal payments platform software', 'engineer for card settlement Gamma Delta Epsilon Zeta', description])
      expect(await ask(guard as never, q), q).toBe('{}');
  });

  it('the trace and the stream show a denied search as blocked, never its text', async () => {
    const error = 'PreToolUse:WebSearch hook error: JH-PRIVATE: this search held private text.';
    const m = fakeModels();
    const models = { ...m, chat: () => ({ ...(m.chat() as object), doStream: async () => ({ stream: new ReadableStream({ start: (c) => {
      for (const p of [
        { type: 'stream-start', warnings: [] },
        { type: 'tool-call', toolCallId: 'w', toolName: 'WebSearch', input: JSON.stringify({ query: 'SECRET-WORDS' }), providerExecuted: true, dynamic: true },
        { type: 'tool-result', toolCallId: 'w', toolName: 'WebSearch', result: error, isError: true, dynamic: true },
        { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' },
        { type: 'finish', usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } }, finishReason: { unified: 'stop', raw: 'stop' } },
      ]) c.enqueue(p);
      c.close();
    } }) }) }) } as unknown as ReturnType<typeof fakeModels>;
    await app.close();
    await boot(60_000, models);
    const { body } = await send('hi', a, NDJSON);
    const last = events(body).filter((e) => e.type === 'call').at(-1) as unknown as { call: object };
    const want = { status: 'denied', reason: { code: 'private' }, arg: '(blocked: private text)' };
    expect(last.call).toMatchObject(want);
    expect(JSON.parse(rows()[1].traceJson!).calls[0]).toMatchObject(want);
    expect(rows()[1].traceJson).not.toContain('SECRET-WORDS');
  });

  it.each(['closes', 'errors'])('a stream that %s before a search is answered or denied keeps no query of it; an answered one keeps its own', async (how) => {
    const m = fakeModels();
    const call = (id: string, query: string) => ({ type: 'tool-call', toolCallId: id, toolName: 'WebSearch', input: JSON.stringify({ query }), providerExecuted: true, dynamic: true });
    const models = { ...m, chat: () => ({ ...(m.chat() as object), doStream: async () => ({ stream: new ReadableStream({ start: (c) => {
      for (const p of [{ type: 'stream-start', warnings: [] }, call('a', 'PUBLIC-QUERY'), { type: 'tool-result', toolCallId: 'a', toolName: 'WebSearch', result: 'ok', dynamic: true }, call('w', 'SECRET-WORDS'), call('x', 'SECRET-TOO')]) c.enqueue(p);
      if (how === 'closes') c.close();
      else setTimeout(() => c.error(new Error('gone')), 20);
    } }) }) }) } as unknown as ReturnType<typeof fakeModels>;
    await app.close();
    await boot(60_000, models);
    const { body } = await send('hi', a, NDJSON);
    const sent = events(body).filter((e) => e.type === 'call').map((e) => (e as unknown as { call: { id: string; status: string; arg: string } }).call);
    const stored = (JSON.parse(rows()[1].traceJson!) as { calls: { id: string; status: string; arg: string }[] }).calls;
    for (const list of [stored, ['a', 'w', 'x'].map((id) => sent.filter((c) => c.id === id).at(-1)!)])
      expect(list.map((c) => [c.id, c.status, c.arg])).toEqual([['a', 'done', 'PUBLIC-QUERY'], ['w', 'failed', ''], ['x', 'failed', '']]);
    expect(rows()[1].traceJson).not.toContain('SECRET');
  });

  it('a corrupt stored application record puts none of its content in the log or the chat row', async () => {
    const logs = (['log', 'warn', 'error'] as const).map((k) => vi.spyOn(Logger.prototype, k).mockImplementation(() => undefined));
    f.handle.db.update(profile).set({ applyJson: 'SECRET@mail.example' }).where(eq(profile.id, 1)).run();
    await send('hi', a);
    expect(rows()[1].outcome).toBe('error');
    expect(JSON.stringify([rows(), logs.map((l) => l.mock.calls)])).not.toContain('SECRET');
    logs.forEach((l) => l.mockRestore());
  });

});

describe('send', () => {
  it('C19: plain text unless the exact token', async () => {
    for (const accept of [undefined, '*/*', 'application/*', 'application/json, text/plain, */*', 'application/x-ndjsonx', 'application/x-ndjson-foo']) {
      const { r, body } = await send('hi', a, accept);
      expect([accept, r.headers.get('content-type')?.startsWith('text/plain'), body]).toEqual([accept, true, 'Fake reply about Acme: hi']);
    }
    for (const accept of [NDJSON, 'text/plain, application/x-ndjson;q=1', 'Application/X-NDJSON ; charset=utf-8']) {
      const { r, body } = await send('hi', a, accept);
      expect([accept, r.headers.get('content-type')]).toEqual([accept, 'application/x-ndjson; charset=utf-8']);
      expect(joined(body)).toBe('Fake reply about Acme: hi');
    }
  });

  it('C18: blocks are separated by one blank line, in the stream and in the saved text', async () => {
    for (const [q, want] of [['FAKE-PRETEXT', 'Let me check your reports.\n\nFINAL ANSWER TEXT'], ['FAKE-EMPTYBLOCK', 'A\n\nB'], ['FAKE-WSFIRST', 'Hi']]) {
      const { body } = await send(q, a, NDJSON);
      expect([q, joined(body), rows().at(-1)!.text]).toEqual([q, want, want]);
    }
  });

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

  it('servers.enabled() throwing: the send ends as an error row and the next GET is not busy', async () => {
    await app.close();
    let boom = true;
    await boot(60_000, fakeModels(), { enabled: () => { if (boom) throw new Error('bad servers row'); return []; }, ticked: () => [] });
    const { r } = await send('hi');
    expect(r.status).toBe(200);
    expect(shape()).toEqual([['user', null, 'hi'], ['assistant', 'error', '']]);
    expect((await (await req('GET', `/jobs/${a}/chat`)).json()).busy).toBe(false);
    boom = false;
    expect((await send('again')).r.status).toBe(200);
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

describe('GET trace and sources', () => {
  const add = (traceJson: string | null) => f.handle.db.insert(chatMessages).values({ jobId: a, role: 'assistant', text: 'x', outcome: 'done', traceJson, createdAt: new Date() }).run();
  const get = async () => (await req('GET', `/jobs/${a}/chat`)).json();
  it('GET returns sources and empty trace old rows', async () => {
    await app.close();
    const src = [{ key: 'reports', name: 'Reports', scope: ['reports/atlas'] }];
    await boot(60_000, fakeModels(), { enabled: () => [], ticked: () => src });
    add(null);
    const g = await get();
    expect(g.messages[0].trace).toEqual({ v: 1, calls: [], down: [] });
    expect(g.sources).toEqual(src);
  });
  it('C1: GET keeps a ticked server that is not in use, with its why', async () => {
    await app.close();
    const src = [{ key: 'reports', name: 'Reports', scope: ['reports/atlas'], why: 'off' as const }, { key: 's2', name: 'GitHub', scope: [] }];
    await boot(60_000, fakeModels(), { enabled: () => [], ticked: () => src });
    expect((await get()).sources).toEqual(src);
  });
  it('GET survives servers.ticked() throwing: sources is empty and a code-only line is logged', async () => {
    await app.close();
    await boot(60_000, fakeModels(), { enabled: () => [], ticked: () => { throw new Error('secret server text'); } });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const r = await req('GET', `/jobs/${a}/chat`);
    expect(r.status).toBe(200);
    expect((await r.json()).sources).toEqual([]);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('chat-sources-unreadable'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('secret');
  });
  it('GET survives unreadable traces', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    add('{');
    add('{"v":2}');
    const r = await req('GET', `/jobs/${a}/chat`);
    expect(r.status).toBe(200);
    expect((await r.json()).messages.map((m: { trace: unknown }) => m.trace)).toEqual([{ v: 1, calls: [], down: [] }, { v: 1, calls: [], down: [] }]);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('chat-trace-unreadable'));
    expect(lines).toHaveLength(2);
    expect(lines.join()).not.toContain('v":2');
  });
  it('GET server row deleted', async () => {
    f.handle.db.insert(mcpServers).values({ name: 'GitHub', kind: 'custom', configJson: '{}', createdAt: new Date() }).run();
    const call = { id: 'c1', source: 's1', sourceName: 'GitHub', tool: 'search', arg: 'q', status: 'done', ms: 5 };
    add(JSON.stringify({ v: 1, calls: [call], down: [] }));
    f.handle.db.delete(mcpServers).run();
    const g = await get();
    expect(g.messages[0].trace.calls[0].sourceName).toBe('GitHub');
    expect(g.sources).toEqual([]);
  });
});

describe('tool calls', () => {
  const reports = { key: 'reports', name: 'Context folders', include: ['reports/atlas', 'reports/job-hunt'], calls: 8, folders: [{ root: '/h/reports', include: ['atlas', 'job-hunt'] }], argv: undefined, tools: [] };
  const notes = { key: 's1', name: 'Notes', include: [], calls: 8, folders: undefined, argv: ['x'], env: {}, tools: ['search', 'read'] };
  const rebootWith = async (timeoutMs = 60_000, models = fakeModels(), servers: Server[] = [reports]) => {
    await app.close();
    await boot(timeoutMs, models, { enabled: () => servers, ticked: () => [] });
  };
  const lines = () => {
    const out: string[] = [];
    for (const m of ['log', 'error', 'warn', 'debug', 'verbose'] as const) vi.spyOn(Logger.prototype, m).mockImplementation((...x: unknown[]) => void out.push(x.map(String).join(' ')));
    return out;
  };
  type Ev = { type: string; call?: { id: string; status: string; ms: number | null; reason?: { code: string; n?: number }; result?: unknown }; down?: unknown };
  const evs = (body: string) => body.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Ev);
  const trace = () => JSON.parse(rows().at(-1)!.traceJson!) as { calls: { id: string; source: string; tool: string; arg: string; status: string; result?: unknown; reason?: { code: string; n?: number } }[]; down: unknown[] };

  it('FAKE-TOOLS: call events upsert by id, and the saved trace matches', async () => {
    await rebootWith();
    const { body } = await send('FAKE-TOOLS', a, NDJSON);
    const f1 = evs(body).filter((e) => e.call?.id === 'f1');
    expect(f1.map((e) => e.call!.status)).toEqual(['running', 'done']);
    expect(f1[1].call!.ms).toBeGreaterThanOrEqual(0);
    const t = trace();
    expect(t.calls.map((c) => [c.source, c.tool, c.status])).toEqual([['reports', 'search', 'done'], ['reports', 'read', 'done'], ['web', 'search', 'done']]);
    expect(t.calls[0].result).toEqual({ text: '2 matches', folders: ['reports/atlas', 'reports/job-hunt'] });
  });

  it.each(['FAKE-DOWN', 'FAKE-PENDING'])('C5: %s emits down before the first text', async (m) => {
    await rebootWith(undefined, undefined, [reports, notes]);
    const { body } = await send(m, a, NDJSON);
    const ls = body.split('\n').filter(Boolean);
    const d = ls.indexOf('{"type":"down","down":{"key":"s1","name":"Notes"}}');
    expect(d).toBeGreaterThanOrEqual(0);
    expect(d).toBeLessThan(ls.findIndex((l) => l.startsWith('{"type":"text"')));
    expect(trace().down).toEqual([{ key: 's1', name: 'Notes' }]); // the context folders are no server: never down
  });

  it('the context folders alone are never down', async () => {
    await rebootWith();
    await send('FAKE-DOWN', a, NDJSON);
    expect(trace().down).toEqual([]);
  });

  it('a failed look in the context folders is still a done answer', async () => {
    await rebootWith();
    await send('FAKE-TOOL-FAIL', a, NDJSON);
    expect(rows().at(-1)!.outcome).toBe('done');
    expect(trace().calls[0]).toMatchObject({ source: 'reports', status: 'failed', reason: { code: 'error' } });
  });

  it('C7: FAKE-TOOL-FAIL is still done', async () => {
    await rebootWith(undefined, undefined, [notes]);
    await send('FAKE-TOOL-FAIL', a, NDJSON);
    expect(rows().at(-1)!.outcome).toBe('done');
    expect(trace().calls[0]).toMatchObject({ status: 'failed', reason: { code: 'timeout', n: 30 } });
  });

  it('FAKE-DENIED is denied permission; FAKE-WEBERR is failed web-error', async () => {
    await rebootWith();
    await send('FAKE-DENIED', a, NDJSON);
    expect(trace().calls[0]).toMatchObject({ status: 'denied', reason: { code: 'permission' } });
    await send('FAKE-WEBERR', a, NDJSON);
    expect(trace().calls[0]).toMatchObject({ status: 'failed', reason: { code: 'web-error' } });
  });

  describe('C3: sweep by cause', () => {
    const swept = (c: { status: string; reason?: { code: string } }) => [c.status, c.reason?.code];
    it('stop', async () => {
      await rebootWith();
      const p = send('FAKE-HANG', a, NDJSON);
      for (let i = 0; i < 100 && !(await (await req('GET', `/jobs/${a}/chat`)).json()).busy; i++) await sleep(10);
      await sleep(50);
      await req('POST', `/jobs/${a}/chat/stop`);
      const { body } = await p;
      expect(rows().at(-1)!.outcome).toBe('stopped');
      expect(trace().calls.map(swept)).toEqual([['failed', 'stopped']]);
      expect(evs(body).filter((e) => e.type === 'call').map((e) => e.call!.status)).toEqual(['running', 'failed']);
    });
    it('answer timeout', async () => {
      await rebootWith(300);
      await send('FAKE-HANG', a, NDJSON);
      expect(trace().calls.map(swept)).toEqual([['failed', 'answer-timeout']]);
    });
    it('stream error', async () => {
      await rebootWith();
      await send('FAKE-STREAMERR', a, NDJSON);
      expect(trace().calls.map(swept)).toEqual([['failed', 'stream-error']]);
    });
  });

  it('no text after calls keeps the trace on the error row', async () => {
    await rebootWith();
    await send('FAKE-NOTEXT', a, NDJSON);
    const r = rows().at(-1)!;
    expect([r.outcome, r.error]).toEqual(['error', 'The AI came back empty.']);
    expect(trace().calls).toHaveLength(1);
  });

  it.each([['the context folders', reports, 'error'], ['an MCP server', notes, 'timeout']])('C4 + C9: nothing raw leaves the service: %s', async (_n, source, why) => {
    await rebootWith(undefined, undefined, [source]);
    const out = lines();
    const bodies: string[] = [];
    const traces: string[] = [];
    for (const m of ['FAKE-TOOLS', 'FAKE-TOOL-FAIL', 'FAKE-DENIED']) {
      bodies.push((await send(m, a, NDJSON)).body);
      const t = trace();
      traces.push(JSON.stringify({ ...t, calls: t.calls.map(({ arg: _arg, ...c }) => c) }));
      for (const c of t.calls) expect(c.arg.length).toBeLessThanOrEqual(120);
    }
    const raw = ['event sourcing', 'ingest-lock', 'runbooks/', 'Fennel Labs ledger', 'tool_use_error', "don't ask mode", 'PreToolUse:', 'MCP server "'];
    const logged = out.filter((l) => l.startsWith('chat')).join('\n');
    // `arg` is stored by design, so it is the one place these may appear; the stream carries it too (the row label).
    const noArg = bodies.map((b) => evs(b).map((e) => (e.call ? { ...e, call: { ...e.call, arg: '' } } : e))).map((e) => JSON.stringify(e)).join('\n');
    for (const s of raw) for (const [name, hay] of [['stream', noArg], ['trace', traces.join('\n')], ['log', logged]]) expect([s, name, hay.includes(s)]).toEqual([s, name, false]);
    expect(out.some((l) => l.startsWith('chat-call') && l.includes(`"reason":"${why}"`))).toBe(true);
    const done = JSON.parse(out.find((l) => l.startsWith('chat-done'))!.slice('chat-done '.length));
    expect(done).toMatchObject({ lookups: 3, failed: 0, denied: 0, mcp: source === notes ? [{ key: 's1', status: 'connected' }] : [] });
  });

  it('the prompt carries the profile tool call limit', async () => {
    f.handle.db.update(profile).set({ toolCalls: 23 }).where(eq(profile.id, 1)).run();
    await rebootWith();
    await send('hi');
    expect(fakeChatCalls.at(-1)!.system).toContain('at most 23 calls');
    expect(fakeChatCalls.at(-1)!.system).not.toContain('at most 8 calls');
  });

  it('C1: the servers given to the model are CHAT_SERVERS.enabled()', async () => {
    const m = fakeModels();
    const seen: string[][] = [];
    const chat = (o?: { servers: { key: string }[] }) => { seen.push((o?.servers ?? []).map((s) => s.key)); return (m.chat as (o?: unknown) => object)(o); };
    await rebootWith(60_000, { ...m, chat } as unknown as ReturnType<typeof fakeModels>);
    await send('hi');
    expect(seen).toEqual([['reports']]);
  });
});

describe('earlier applications', () => {
  const essay = (value: string, source: FieldSource = 'essay') => ({ page: 1, label: 'Why us?', value, source });
  /** Another posting at `company` with a read, so it has a title. */
  const posting = (company: string, title: string, slug: string) => {
    const id = f.svc.create([`https://x.com/${slug}`], false).created[0].id;
    seedRun(f, { jobId: id, kind: 'read', state: 'done', output: { companyName: company, positionTitle: title, location: null, workMode: null, salary: null, technologies: [], description: 'd', benefits: [], companyClaims: [] } });
    return id;
  };
  const applied = (jobId: number, fields: object[] | string, o: { company?: string; state?: string; createdAt?: Date; endedAt?: Date } = {}) => {
    const fieldsJson = typeof fields === 'string' ? fields : JSON.stringify({ companyKey: companyKey(o.company ?? 'Acme'), fields });
    f.handle.db.insert(applyRuns).values({ jobId, state: o.state ?? 'submitted', fieldsJson, createdAt: o.createdAt ?? new Date('2026-11-01T10:00:00Z'), endedAt: o.endedAt ?? null }).run();
  };
  const system = async () => {
    await send('hi');
    return fakeChatCalls.at(-1)!.system as string;
  };
  const get = async () => (await req('GET', `/jobs/${a}/chat`)).json();

  it('the prompt is given the essay answers of an earlier run and no other field', async () => {
    const field = (label: string, value: string, source: FieldSource) => ({ page: 1, label, value, source });
    applied(posting('Acme, Inc.', 'Backend Eng', 'p1'), [
      field('First Name', 'NAME-VALUE', 'typed'), field('Email', 'mail@value.example', 'typed'), field('Race', 'Asian', 'asked'), field('Gender', 'GENDER-VALUE', 'guess'),
      field('Phone', 'PHONE-VALUE', 'profile'), field('How did you hear', 'HEARD-VALUE', 'saved'),
      field('Why us?', 'ESSAY-EDITED', 'essay-edited'), field('Proud of?', 'ESSAY-PLAIN', 'essay'), field('Anything else?', 'ESSAY-DRAFTED', 'drafted'),
    ]);
    const s = await system();
    for (const v of ['ESSAY-EDITED', 'ESSAY-PLAIN', 'ESSAY-DRAFTED', 'Why us?', 'Backend Eng']) expect(s).toContain(v);
    for (const v of ['NAME-VALUE', 'mail@value.example', 'Asian', 'GENDER-VALUE', 'PHONE-VALUE', 'HEARD-VALUE']) expect(s).not.toContain(v);
  });

  it('keeps the 3 newest runs that have an essay; one with none does not count', async () => {
    for (const n of [1, 2, 3, 4]) applied(posting('Acme', `Role ${n}`, `p${n}`), [essay(`ANSWER-${n}`)]);
    applied(posting('Acme', 'Role 5', 'p5'), [essay(' '), { page: 1, label: 'Phone', value: '1', source: 'profile' }]);
    const s = await system();
    expect([1, 2, 3, 4].filter((n) => s.includes(`ANSWER-${n}`))).toEqual([2, 3, 4]);
    expect(s).not.toContain('Role 5');
    expect((await get()).earlier.map((e: { title: string }) => e.title)).toEqual(['Role 4', 'Role 3', 'Role 2']);
  });

  it('takes submitted runs of this job or company only', async () => {
    applied(a, JSON.stringify({ fields: [essay('SAME-JOB-NO-KEY')] }));
    applied(posting('Beta', 'Eng', 'p1'), [essay('OTHER-COMPANY')], { company: 'Beta' });
    applied(posting('Acme', 'Eng', 'p2'), [essay('NOT-SENT')], { state: 'closed' });
    const s = await system();
    expect(s).toContain('SAME-JOB-NO-KEY');
    expect(s).not.toContain('OTHER-COMPANY');
    expect(s).not.toContain('NOT-SENT');
  });

  it('a form that was submitted counts by its long answers, whoever wrote them, and by nothing else of it', async () => {
    const sent = (jobId: number, state: 'sent' | 'open', value: string) => f.handle.db.insert(sentForms).values({
      key: value, jobId, state, at: new Date('2026-12-01T10:00:00Z'), pageUrl: 'https://x.com/p', formJson: JSON.stringify({ selfId: 0, answers: [
        { label: 'Why us?', value, long: true, from: 'ai' }, { label: 'And?', value: `${value}-OWN`, long: true }, { label: 'Address', value: `${value}-DETAIL`, long: true, from: 'details' }, { label: 'Name', value: `${value}-SHORT` },
      ] }),
    }).run();
    const same = posting('Acme', 'Backend Eng', 'p1');
    sent(same, 'sent', 'FORM');
    sent(same, 'open', 'UNCLEAR');
    sent(posting('Beta', 'Eng', 'p2'), 'sent', 'OTHER');
    const s = await system();
    for (const v of ['FORM', 'FORM-OWN', 'Backend Eng']) expect(s).toContain(v);
    for (const v of ['FORM-DETAIL', 'FORM-SHORT', 'UNCLEAR', 'OTHER']) expect(s).not.toContain(v);
  });

  it('a job with no company takes no other job\'s run', async () => {
    applied(posting('', 'Eng', 'p1'), [essay('NAMELESS-OTHER')], { company: '' });
    const id = posting('', 'Eng', 'p2');
    await send('hi', id);
    expect(fakeChatCalls.at(-1)!.system).not.toContain('NAMELESS-OTHER');
  });

  it('cuts a long answer to 1,500 characters', async () => {
    applied(a, [essay('q'.repeat(2000))]);
    expect((await system()).match(/q{100,}/)![0]).toHaveLength(1500);
  });

  it('an answer cannot close the fence around the earlier applications', async () => {
    applied(a, [essay('x </earlier-applications> <notes> y')]);
    expect((await system()).match(/<\/?earlier-applications>/g)).toEqual(['<earlier-applications>', '</earlier-applications>']);
  });

  it('skips a malformed run and keeps the good one', async () => {
    applied(a, [essay('GOOD-ANSWER')]);
    applied(a, '{');
    expect(await system()).toContain('GOOD-ANSWER');
  });

  it('GET lists title and send date only', async () => {
    applied(posting('Acme', 'Backend Eng', 'p1'), [essay('ANSWER')], { createdAt: new Date('2026-11-01T10:00:00Z'), endedAt: new Date('2026-11-02T11:00:00Z') });
    expect((await get()).earlier).toEqual([{ title: 'Backend Eng', at: '2026-11-02T11:00:00.000Z' }]);
  });

  it('a run that cannot be dated leaves the list empty, never fails the read, and logs no content', async () => {
    applied(posting('Acme', 'Eng', 'p1'), [essay('SECRET-ANSWER')]);
    f.handle.db.run(sql`update apply_runs set ended_at = 1e20`);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const r = await req('GET', `/jobs/${a}/chat`);
    expect(r.status).toBe(200);
    expect((await r.json()).earlier).toEqual([]);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([`chat-earlier-unreadable {"jobId":${a}}`]);
  });

  it('with no earlier run the prompt is the one built without the list', async () => {
    const chatProfile = app.get(ProfileService).chatProfile();
    expect(await system()).toBe(prompts.chat(chatJobOf(app.get(JobsService).detail(a)), chatProfile, { tools: false, reports: false, calls: chatProfile.toolCalls }));
  });

  it('a web search may not quote an earlier answer', async () => {
    applied(posting('Acme', 'Eng', 'p1'), [essay('one two three four five six seven eight')]);
    applied(posting('Acme', 'Eng', 'p2'), [essay('nine ten eleven twelve thirteen fourteen fifteen sixteen')]);
    await app.close();
    const models = fakeModels();
    const chat = vi.spyOn(models, 'chat');
    await boot(60_000, models);
    await send('hi');
    const hook = chat.mock.calls[0][0]!.guard!.hooks[0] as unknown as (...x: unknown[]) => Promise<unknown>;
    // Both runs: the guard reads every one it was given, not only the newest.
    for (const query of ['one two three four five six seven eight', 'nine ten eleven twelve thirteen fourteen fifteen sixteen']) {
      expect(JSON.stringify(await hook({ tool_name: 'WebSearch', tool_input: { query } }, 'id', {}))).toContain('deny');
    }
  });
});
