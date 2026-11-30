import { streamText, type LanguageModel } from 'ai';

type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: 'v4' }>;
import { afterEach, describe, expect, it, vi } from 'vitest';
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
