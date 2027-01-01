import { streamText, type LanguageModel } from 'ai';

type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: 'v4' }>;
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classify, resultOf } from '../chat/chat-trace';
import { fakeChatCalls, fakeModels, TOOLS } from './models';

const SYSTEM = 'Job: {"company":"Acme","title":"Dev"}\nResearch: []';
const run = (text: string, abortSignal?: AbortSignal, system = SYSTEM) =>
  streamText({ model: fakeModels().chat(), system, messages: [{ role: 'user', content: text }], onError: () => undefined, abortSignal });
const parts = async (r: ReturnType<typeof run>) => {
  const out: { type: string; text?: string }[] = [];
  for await (const p of r.fullStream) out.push({ type: p.type, text: p.type === 'text-delta' ? p.text : undefined });
  return out;
};

describe('chat model task', () => {
  it('has WebSearch only, never WebFetch (I11)', () => {
    expect(TOOLS.chat).toEqual(['WebSearch']);
    expect(TOOLS.chat).not.toContain('WebFetch');
  });

  it('streams the company from the system prompt and the last user text, and records the call', async () => {
    const before = fakeChatCalls.length;
    const p = await parts(run('hi'));
    expect(p.filter((x) => x.type === 'text-delta').map((x) => x.text).join('')).toBe('Fake reply about Acme: hi');
    expect(p.filter((x) => x.type === 'text-delta').length).toBe(3);
    expect(fakeChatCalls).toHaveLength(before + 1);
    expect(fakeChatCalls.at(-1)?.system).toBe(SYSTEM);
  });

  it('reads an escaped company back as the company', async () => {
    const p = await parts(run('q', undefined, 'Job: {"company":"A \\"B\\" \\u0026 Co"}'));
    expect(p.map((x) => x.text ?? '').join('')).toBe('Fake reply about A "B" & Co: q');
  });

  it('FAKE-FAIL: an error part after the first text', async () => {
    const p = await parts(run('FAKE-FAIL'));
    expect(p.filter((x) => x.type === 'text-delta').map((x) => x.text).join('')).toBe('Fake ');
    expect(p.some((x) => x.type === 'error')).toBe(true);
  });

  it('FAKE-FAIL-START: an error part and no text', async () => {
    const p = await parts(run('FAKE-FAIL-START'));
    expect(p.some((x) => x.type === 'error')).toBe(true);
    expect(p.some((x) => x.type === 'text-delta')).toBe(false);
  });

  it('FAKE-SLOW ends promptly when the call is aborted', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const t = Date.now();
    const p = await parts(run('FAKE-SLOW', ac.signal));
    expect(Date.now() - t).toBeLessThan(1000);
    expect(p.some((x) => x.type === 'text-delta')).toBe(false); // it was still waiting, not finished
    expect(p.some((x) => x.type === 'abort')).toBe(true);
  });

  it('FAKE-FAIL-START never yields text, and FAKE-FAIL needs its own token', async () => {
    expect((await parts(run('please FAKE-FAIL-START now'))).some((x) => x.type === 'text-delta')).toBe(false);
    for (const q of ['xFAKE-FAIL-START', 'FAKE-FAIL-STARTED', 'FAKE-FAILED']) expect((await parts(run(q))).some((x) => x.type === 'text-delta')).toBe(true);
  });

  describe('abort leaves no timer behind', () => {
    afterEach(() => vi.useRealTimers());
    const slow = async (abortWhen: 'waiting' | 'before') => {
      vi.useFakeTimers();
      const ac = new AbortController();
      if (abortWhen === 'before') ac.abort();
      const { stream } = await (fakeModels().chat() as LanguageModelV4).doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'FAKE-SLOW' }] }], abortSignal: ac.signal });
      const reader = stream.getReader();
      const read = (async () => { for (;;) if ((await reader.read()).done) return 'done'; })().catch(() => 'errored');
      await vi.advanceTimersByTimeAsync(10);
      if (abortWhen === 'waiting') expect(vi.getTimerCount()).toBe(1); // it is waiting on a chunk
      ac.abort();
      expect(await read).toMatch(/done|errored/);
      expect(vi.getTimerCount()).toBe(0);
    };
    it('while waiting for the next chunk', () => slow('waiting'));
    it('when the reader cancels while waiting', async () => {
      vi.useFakeTimers();
      const { stream } = await (fakeModels().chat() as LanguageModelV4).doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'FAKE-SLOW' }] }] });
      const reader = stream.getReader();
      await reader.read();
      void reader.read();
      await vi.advanceTimersByTimeAsync(10);
      expect(vi.getTimerCount()).toBe(1);
      await reader.cancel();
      expect(vi.getTimerCount()).toBe(0);
    });
    it('when aborted before the call', () => slow('before'));
  });
});

describe('chat model tool markers', () => {
  const call = (text: string, onMcpStatus?: (s: { name: string; status: string }[]) => void, key = 'reports', signal?: AbortSignal) =>
    streamText({ model: fakeModels().chat({ servers: [{ key } as never], onMcpStatus }), system: SYSTEM, messages: [{ role: 'user', content: text }], onError: () => undefined, abortSignal: signal });
  const all = async (r: ReturnType<typeof call>) => { const out: Record<string, unknown>[] = []; for await (const p of r.fullStream) out.push(p as never); return out; };
  const kinds = (p: Record<string, unknown>[]) => p.map((x) => x.type as string).filter((t) => !/^(start|start-step|finish-step|tool-input-.*)$/.test(t));
  const types = async (text: string) => kinds(await all(call(text)));
  const BLOCK1 = ['text-start', 'text-delta', 'text-end'];
  const BLOCK3 = ['text-start', 'text-delta', 'text-delta', 'text-delta', 'text-end'];
  const SEARCH = ['tool-call', 'tool-result'];

  it('FAKE-TOOLS: search, read, WebSearch, then the usual three deltas', async () => {
    const p = await all(call('FAKE-TOOLS'));
    expect(kinds(p)).toEqual([...SEARCH, ...SEARCH, ...SEARCH, ...BLOCK3, 'finish']);
    const res = p.filter((x) => x.type === 'tool-result');
    expect(res.map((x) => x.toolName)).toEqual(['Grep', 'Read', 'WebSearch']);
    expect(res.map((x) => x.toolCallId)).toEqual(['f1', 'f2', 'f3']);
    expect(res.every((x) => x.providerExecuted === true && x.dynamic === true)).toBe(true);
    expect(res.map((x) => typeof x.output)).toEqual(['object', 'object', 'string']); // as the provider delivers them
    expect(res[0].output).toEqual({ matches: [{ path: 'reports/atlas/2026-10/ingest-lock.md', line: 12, text: 'x' }, { path: 'reports/job-hunt/notes.md', line: 3, text: 'y' }], next: null, timedOut: false });
    expect(res[1].output).toEqual({ path: 'reports/atlas/2026-10/ingest-lock.md', text: 'x', from: 1, to: 1, totalLines: 412, next: null });
    expect(res[2].output).toMatch(/^Web search results for query: "Fennel Labs ledger"\n\nLinks: \[\{"title":"[^"]+","url":"https:[^"]+"\},\{"title":"[^"]+","url":"https:[^"]+"\}\]\n\n/);
    expect(p.filter((x) => x.type === 'tool-call').map((x) => x.input)).toEqual([{ pattern: 'event sourcing' }, { file_path: 'reports/atlas/2026-10/ingest-lock.md' }, { query: 'Fennel Labs ledger' }]);
  });
  it('uses the first server key, or reports', async () => {
    expect((await all(call('FAKE-TOOLS', undefined, 's7'))).find((x) => x.type === 'tool-call')?.toolName).toBe('mcp__s7__search');
    const none = streamText({ model: fakeModels().chat(), system: SYSTEM, messages: [{ role: 'user', content: 'FAKE-TOOLS' }], onError: () => undefined });
    expect((await all(none as never)).find((x) => x.type === 'tool-call')?.toolName).toBe('Grep');
  });
  it('FAKE-TOOL-FAIL, FAKE-DENIED: a tool-error, then text', async () => {
    for (const [m, name, msg] of [['FAKE-TOOL-FAIL', 'Read', 'PreToolUse:Read hook error: JH-FOLDERS The context folders gave an error.'], ['FAKE-DENIED', 'Read', "Permission to use Read has been denied because Claude Code is running in don't ask mode."]] as const) {
      const p = await all(call(m));
      expect(kinds(p)).toEqual(['tool-call', 'tool-error', ...BLOCK3, 'finish']);
      const e = p.find((x) => x.type === 'tool-error')!;
      expect(e.toolName).toBe(name);
      expect(String(e.error)).toContain(msg);
    }
  });
  it('FAKE-WEBERR: a WebSearch result carrying the upstream error text', async () => {
    const r = (await all(call('FAKE-WEBERR'))).find((x) => x.type === 'tool-result')!;
    expect(r.output).toBe('Web search results for query: "Fennel Labs"\n\nWeb search error: unavailable\n\n\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.');
  });
  it('FAKE-STREAMERR: a tool call, then an error', async () => {
    const p = await all(call('FAKE-STREAMERR'));
    expect(p.map((x) => x.type)).toContain('tool-call');
    expect(p.some((x) => x.type === 'error')).toBe(true);
    expect(p.some((x) => x.type === 'text-delta')).toBe(false);
    expect(p.some((x) => x.type === 'tool-result' || x.type === 'tool-error')).toBe(false); // its call stays unanswered
  });
  it('FAKE-HANG: a tool call, then waits until aborted', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const t = Date.now();
    const p = await all(call('FAKE-HANG', undefined, 'reports', ac.signal));
    expect(Date.now() - t).toBeLessThan(1000);
    expect(p.find((x) => x.type === 'tool-call')?.input).toEqual({ file_path: 'reports/runbooks/long-running-processes.md' });
    expect(p.some((x) => x.type === 'tool-result' || x.type === 'tool-error' || x.type === 'text-delta')).toBe(false);
  });

  describe('parts read back through the trace helpers', () => {
    const servers = [{ key: 'reports', name: 'Context folders', folders: [], include: ['reports/atlas', 'reports/job-hunt'] } as never];
    const ctx = { keys: ['reports', 's1'], down: [], earlier: [] };
    it('FAKE-TOOL-FAIL is an error of the folders, and a 30 s timeout of a server', async () => {
      const own = (await all(call('FAKE-TOOL-FAIL'))).find((x) => x.type === 'tool-error')!;
      expect(classify(own.toolName as string, own.error as string, ctx)).toEqual({ status: 'failed', reason: { code: 'error' } });
      const e = (await all(call('FAKE-TOOL-FAIL', undefined, 's1'))).find((x) => x.type === 'tool-error')!;
      expect(classify(e.toolName as string, e.error as string, ctx)).toEqual({ status: 'failed', reason: { code: 'timeout', n: 30 } });
    });
    it('FAKE-DENIED is a permission denial', async () => {
      const e = (await all(call('FAKE-DENIED'))).find((x) => x.type === 'tool-error')!;
      expect(classify(e.toolName as string, e.error as string, ctx)).toEqual({ status: 'denied', reason: { code: 'permission' } });
    });
    it('FAKE-WEBERR is a web-error', async () => {
      const r = (await all(call('FAKE-WEBERR'))).find((x) => x.type === 'tool-result')!;
      expect(resultOf(r.toolName as string, r.output, servers)).toEqual({ status: 'failed', reason: { code: 'web-error' } });
    });
    it('FAKE-TOOLS summaries', async () => {
      const r = (await all(call('FAKE-TOOLS'))).filter((x) => x.type === 'tool-result').map((x) => resultOf(x.toolName as string, x.output, servers));
      expect(r[0]).toEqual({ status: 'done', result: { text: '2 matches', folders: ['reports/atlas', 'reports/job-hunt'] } });
      expect(r[1]).toMatchObject({ status: 'done', result: { text: '412 lines' } });
      expect(r[2]).toMatchObject({ status: 'done', result: { text: '2 results' } });
    });
  });

  describe('onMcpStatus, before any part', () => {
    const status = async (text: string) => {
      const seen: unknown[] = [];
      const { stream } = await (fakeModels().chat({ servers: [{ key: 'reports', folders: [] } as never, { key: 's1', argv: [] } as never, { key: 's2', argv: [] } as never], onMcpStatus: (s) => seen.push(s) }) as LanguageModelV4).doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text }] }] });
      expect(seen).toHaveLength(1); // already called when the stream is handed back, before the first read
      void stream.cancel();
      return seen[0];
    };
    it('connected for every server by default; the context folders are none', async () => expect(await status('hi')).toEqual([{ name: 's1', status: 'connected' }, { name: 's2', status: 'connected' }]));
    it('FAKE-DOWN: failed', async () => expect(await status('FAKE-DOWN')).toEqual([{ name: 's1', status: 'failed' }, { name: 's2', status: 'failed' }]));
    it('FAKE-PENDING: pending', async () => expect(await status('FAKE-PENDING')).toEqual([{ name: 's1', status: 'pending' }, { name: 's2', status: 'pending' }]));
    it('FAKE-DOWN and FAKE-PENDING stream text only', async () => {
      for (const m of ['FAKE-DOWN', 'FAKE-PENDING']) expect(await types(m)).toEqual([...BLOCK3, 'finish']);
    });
  });
});
