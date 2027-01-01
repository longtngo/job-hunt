// Probe (real Claude CLI, fake Anthropic API, stub MCP server, no model spend): the side chat's tool parts, failure codes, timeouts and breaker.
// Opt-in; run it after bumping ai-sdk-provider-claude-code, @anthropic-ai/claude-agent-sdk or the Claude CLI:
//   JH_CLI_PROBE=1 TMPDIR=<scratch> pnpm nx test api -- src/ai/test/chat-mcp.probe.spec.ts --maxWorkers=1
// JH_PROBE_PORT picks the fake API's port (default 3551). The CLI's HOME is a fresh temp dir; the key is a dummy and the base URL is the fake, so nothing leaves localhost.
import { streamText } from 'ai';
import { createServer, type Server as Http } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCall } from '@jh/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callOf, classify, resultOf } from '../../chat/chat-trace';
import { aiModels, type Server } from '../models';
import { DUMMY_KEY, scrubEnv } from './probe-env';

const PORT = Number(process.env.JH_PROBE_PORT ?? 3551);
const stub = join(__dirname, '../../ai-tools/test/stub-server.mjs');
const R = 'mcp__s1__';
type Use = { name: string; input: Record<string, unknown> };
const use = (name: string, input: Record<string, unknown>): Use => ({ name, input });
const search = use(`${R}search`, { query: 'event sourcing' });
const read = use(`${R}read`, { path: 'reports/atlas/a.md' });

/** The ticked server: the stub in `mode`, with the tools the app would allow (never `list`). */
const notes = (mode: string): Server => ({ key: 's1', name: 'Notes', include: [], folders: undefined, argv: [process.execPath, stub, mode], env: { PATH: process.env.PATH ?? '' }, tools: ['search', 'read'], calls: 8 });

let script: { plan: Use[][]; pretext: boolean; webError: boolean } = { plan: [], pretext: false, webError: false };
const requests: { tools: string[]; isWeb: boolean }[] = [];
/** What each tool call gave the AI, as the CLI sent it on. */
let given: string[] = [];
let http: Http;
let home = '';
let restoreEnv = (): void => undefined;
const auth: { url?: string; key?: string | string[]; authorization?: string }[] = [];

const sse = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
const MESSAGE = { id: 'msg_probe', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
const block = (index: number, content_block: object, deltas: object[] = []) =>
  sse('content_block_start', { index, content_block }) + deltas.map((delta) => sse('content_block_delta', { index, delta })).join('') + sse('content_block_stop', { index });
const textBlock = (index: number, text: string) => block(index, { type: 'text', text: '' }, [{ type: 'text_delta', text }]);

/** One streamed answer. The turn is the count of `tool_use` blocks already in the history (the CLI merges consecutive assistant messages). */
function answer(body: { stream?: boolean; tools?: { name?: string; type?: string }[]; messages?: { role: string; content: unknown }[] }): string {
  const isWeb = (body.tools ?? []).some((t) => String(t.type ?? '').startsWith('web_search'));
  requests.push({ tools: (body.tools ?? []).map((t) => t.name ?? t.type ?? ''), isWeb });
  const used = (body.messages ?? []).filter((m) => m.role === 'assistant' && Array.isArray(m.content)).flatMap((m) => m.content as { type: string }[]).filter((c) => c.type === 'tool_use').length;
  given = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? (m.content as { type: string; content?: unknown }[]) : [])).filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : ((c.content ?? []) as { text?: string }[]).map((x) => x.text ?? '').join('')));
  let turn = -1;
  for (let k = 0, cum = 0; k < script.plan.length; cum += script.plan[k].length, k++) if (cum === used) { turn = k; break; }
  let s = sse('message_start', { message: MESSAGE });
  let stop = 'end_turn';
  if (isWeb) {
    s += block(0, { type: 'server_tool_use', id: 'srvtoolu_01', name: 'web_search', input: {} }, [{ type: 'input_json_delta', partial_json: '{"query":"Fennel Labs"}' }]);
    s += block(1, { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_01', content: script.webError ? { type: 'web_search_tool_result_error', error_code: 'unavailable' } : [] });
  } else if (turn >= 0) {
    const off = script.pretext ? 1 : 0;
    if (off) s += textBlock(0, 'Let me check your reports.');
    script.plan[turn].forEach((u, j) => { s += block(j + off, { type: 'tool_use', id: `toolu_${turn}_${j}`, name: u.name, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(u.input) }]); });
    stop = 'tool_use';
  } else s += textBlock(0, 'FINAL ANSWER TEXT');
  return s + sse('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }) + sse('message_stop', {});
}

type Seen = { call: ToolCall; at: number; endAt: number | null };
/** Streams one answer through the app's own chat model and maps the parts the way the chat service does. */
async function drive(servers: Server[], plan: Use[][], opts: { pretext?: boolean; webError?: boolean; break?: 'PreToolUse' | 'PostToolUse' } = {}) {
  script = { plan, pretext: !!opts.pretext, webError: !!opts.webError };
  requests.length = 0;
  const t0 = Date.now();
  const calls = new Map<string, Seen>();
  const down: string[] = [];
  const types: { type: string; t: number }[] = [];
  let downAt: number | null = null;
  const model = aiModels(home).chat({
    servers,
    onMcpStatus: (list) => {
      for (const s of servers) if (s.argv && list.find((x) => x.name === s.key)?.status !== 'connected' && !down.includes(s.key)) { down.push(s.key); downAt ??= types.length; }
    },
  });
  if (opts.break) { // a hook that is lost
    const { hooks } = (model as unknown as { settings: { hooks: Record<string, { matcher: string; hooks: unknown[] }[]> } }).settings;
    hooks[opts.break] = hooks[opts.break].map((h) => (h.matcher.includes('Read') ? { ...h, hooks: [async () => { throw new Error('lost'); }] } : h));
  }
  const ac = new AbortController(); // aborted in finally: a failed arm must not leave the CLI, the stub or the stream running
  const r = streamText({ model, system: 'probe', messages: [{ role: 'user', content: 'probe question' }], maxRetries: 0, onError: () => undefined, abortSignal: ac.signal });
  try {
  for await (const part of r.fullStream) {
    const t = Date.now() - t0;
    types.push({ type: part.type, t });
    if (part.type === 'tool-call') calls.set(part.toolCallId, { call: callOf(part.toolCallId, part.toolName, part.input, servers), at: t, endAt: null });
    const c = 'toolCallId' in part ? calls.get(part.toolCallId) : undefined;
    if (!c) continue;
    if (part.type === 'tool-result') Object.assign(c.call, resultOf(part.toolName, part.output, servers));
    else if (part.type === 'tool-error') Object.assign(c.call, classify(part.toolName, part.error instanceof Error ? part.error.message : String(part.error), { keys: servers.map((s) => s.key), down, earlier: [...calls.values()].map((x) => x.call).filter((x) => x !== c.call) }));
    else continue;
    c.endAt = t;
  }
  } finally {
    ac.abort();
  }
  const list = [...calls.values()];
  console.log(`arm ${JSON.stringify(list.map((c) => ({ tool: c.call.tool, status: c.call.status, reason: c.call.reason ?? null, at: c.at, ms: c.endAt === null ? null : c.endAt - c.at })))} down=${down} requests=${requests.length}`);
  return { list, codes: list.map((c) => c.call.reason?.code ?? c.call.status), types, down, downAt, ms: Date.now() - t0 };
}

describe.runIf(process.env.JH_CLI_PROBE === '1')('the real CLI against a fake API: chat MCP tool parts', () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-chatmcp-probe-'));
    restoreEnv = scrubEnv({ HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_API_KEY: DUMMY_KEY, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
    http = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        auth.push({ url: req.url, key: req.headers['x-api-key'], authorization: req.headers.authorization });
        let body: Parameters<typeof answer>[0] = {};
        try { body = JSON.parse(b); } catch { /* not JSON */ }
        if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: 1 }));
        if (!body.stream) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...MESSAGE, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }));
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(answer(body));
      });
    });
    await new Promise<void>((r) => http.listen(PORT, '127.0.0.1', r));
  });
  afterAll(async () => {
    restoreEnv();
    http?.closeAllConnections();
    await new Promise((r) => http?.close(r));
    rmSync(home, { recursive: true, force: true });
  });

  it('C2: the request offers WebSearch and the stub tools, never WebFetch', async () => {
    await drive([notes('ok')], [[search]]);
    const first = requests.find((r) => !r.isWeb && r.tools.length > 0)!;
    expect(first.tools).toContain('WebSearch');
    expect(first.tools).toContain(`${R}search`);
    expect(first.tools).not.toContain('WebFetch');
  }, 60_000);

  it('down: a stub that exits 1 is reported failed before any part, and its forced call reads closed (PD3, PD22)', async () => {
    const r = await drive([notes('exit1')], [[search]]);
    expect(r.down).toEqual(['s1']);
    expect(r.downAt).toBe(1); // only the `start` part came before it
    expect(r.codes).toEqual(['closed']);
  }, 60_000);

  it('C11 + C16: hang: a hung read times out at 30 s, then the breaker answers at once', async () => {
    // The first call is the stub's own error text imitating a timeout: it must read as `error`, not trip the breaker.
    const r = await drive([notes('hangread')], [[search], [read], [read], [search]]);
    expect(r.codes).toEqual(['error', 'timeout', 'breaker', 'breaker']);
    const [mimic, hung, b1, b2] = r.list;
    expect(mimic.call.reason).toEqual({ code: 'error' });
    expect(hung.call.reason).toEqual({ code: 'timeout', n: 30 });
    expect(hung.endAt! - hung.at).toBeGreaterThanOrEqual(29_000);
    expect(hung.endAt! - hung.at).toBeLessThanOrEqual(35_000);
    for (const b of [b1, b2]) {
      expect(b.call.reason).toEqual({ code: 'breaker', trip: { code: 'timeout', n: 30 } });
      expect(b.endAt! - b.at).toBeLessThan(1_000);
    }
  }, 90_000);

  it('C16: closed trips the breaker: the second call reads closed, the third breaker', async () => {
    const r = await drive([notes('die2')], [[search], [search], [search]]);
    expect(r.codes).toEqual(['done', 'closed', 'breaker']);
    expect(r.list[2].call.reason).toEqual({ code: 'breaker', trip: { code: 'closed' } });
  }, 60_000);

  it('C16: an unlisted tool keeps its permission refusal after the trip (PD24)', async () => {
    const r = await drive([notes('die2')], [[search], [search], [use(`${R}list`, { path: '' })]]);
    expect(r.codes).toEqual(['done', 'closed', 'permission']);
    expect(r.list[2].call.status).toBe('denied');
  }, 60_000);

  it('C17: a web search error is failed web-error', async () => {
    const r = await drive([], [[use('WebSearch', { query: 'Fennel Labs' })]], { webError: true });
    expect(r.list[0].call).toMatchObject({ status: 'failed', reason: { code: 'web-error' } });
  }, 60_000);

  it('C18 pretext: two text blocks arrive as two text-start parts', async () => {
    const r = await drive([notes('ok')], [[search]], { pretext: true });
    expect(r.types.filter((p) => p.type === 'text-start')).toHaveLength(2);
  }, 60_000);

  describe('the context folders, by Claude\'s own Read and Grep', () => {
    let top = '';
    const RAW = 'canary-person@example.com';
    const folders = (calls = 8): Server => ({ key: 'reports', name: 'Context folders', include: ['reports/atlas'], calls, tools: [], argv: undefined, folders: [{ root: join(top, 'reports'), include: ['atlas'] }] });
    const grep = (pattern: string, path?: string) => use('Grep', { pattern, ...(path !== undefined && { path }) });
    const open = (file_path: string, o: object = {}) => use('Read', { file_path, ...o });
    beforeAll(() => {
      top = realpathSync(mkdtempSync(join(tmpdir(), 'jh-folders-probe-')));
      for (const d of ['atlas', 'shut']) mkdirSync(join(top, 'reports', d), { recursive: true });
      writeFileSync(join(top, 'outside.md'), 'OUTSIDE-CANARY');
      writeFileSync(join(top, 'reports/shut/s.md'), 'SHUT-CANARY');
      writeFileSync(join(top, 'reports/atlas/a.md'), `event sourcing by ${RAW}\n`);
      writeFileSync(join(top, 'reports/atlas/CLAUDE.md'), 'MEMORY-CANARY\n');
      writeFileSync(join(top, 'reports/atlas/long.md'), Array.from({ length: 400 }, (_, i) => `${i === 399 ? 'the finish' : i ? 'row' : 'the start'} ${'w'.repeat(80)}`).join('\n'));
    });
    afterAll(() => rmSync(top, { recursive: true, force: true }));

    it('a search and a read are answered with the hidden parts hidden, and the trace has their counts and folders', async () => {
      const r = await drive([folders()], [[grep('event sourcing')], [open('reports/atlas/a.md')], [open('.')], [open('reports/atlas')]]);
      expect(r.list.map((c) => [c.call.tool, c.call.status, c.call.result])).toEqual([['search', 'done', { text: '1 match', folders: ['reports/atlas'] }], ['read', 'done', { text: '1 line', folders: ['reports/atlas'] }], ['list', 'done', undefined], ['list', 'done', undefined]]);
      expect(given).toHaveLength(4);
      expect(given[0]).toContain('event sourcing by [hidden]');
      expect(given[1]).toContain('event sourcing by [hidden]');
      expect(given[3]).toContain('long.md');
      expect(given.join()).not.toMatch(/canary-person|MEMORY-CANARY/);
    }, 60_000);
    it('only Read and Grep join the web search: no other tool, and no MCP one', async () => {
      await drive([folders()], [[grep('event')]]);
      expect([...requests.find((r) => !r.isWeb && r.tools.length > 0)!.tools].sort()).toEqual(['Grep', 'Read', 'WebSearch']);
    }, 60_000);
    it('a full page reaches the AI whole, and its trace still has the count', async () => {
      const r = await drive([folders()], [[open('reports/atlas/long.md', { limit: 400 })]]);
      expect(given[0]).toContain('the start w');
      expect(given[0]).toContain('the finish w');
      expect(r.list[0].call.result).toEqual({ text: '400 lines', folders: ['reports/atlas'] });
    }, 60_000);
    it('a big search answer arrives whole, and a read works when the data folder is a link', async () => {
      writeFileSync(join(top, 'reports/atlas', `${'n'.repeat(150)}.md`), `zebra ${'"'.repeat(400)}\n`.repeat(40));
      const real = home;
      symlinkSync(real, join(top, 'link'));
      home = join(top, 'link');
      try {
        const r = await drive([folders()], [[grep('zebra')], [open('reports/atlas/a.md')]]);
        expect(r.list.map((c) => c.call.status)).toEqual(['done', 'done']);
        expect(r.list[0].call.result?.text).toMatch(/^\d+\+ matches$/);
        expect(given[0]).not.toContain('persisted-output');
      } finally {
        home = real;
      }
    }, 60_000);
    it('no other file is reached: outside, not ticked, by its real path, or the app\'s own', async () => {
      const r = await drive([folders(20)], [[open(join(top, 'outside.md')), open(join(top, 'reports/atlas/a.md')), open('reports/shut/s.md'), open('reports/../../outside.md')], [open('/etc/passwd'), grep('root', '/etc'), grep('CANARY', top), grep('CANARY', 'reports/shut')]]);
      expect(r.list.map((c) => c.call.status)).toEqual(Array(8).fill('failed'));
      expect(r.codes).toEqual(Array(8).fill('not-found'));
      expect(given.join()).not.toMatch(/CANARY|canary-person|root:/);
    }, 60_000);
    it('several calls in one turn each get their own answer, and the budget holds over them', async () => {
      const r = await drive([folders(3)], [[open('reports/atlas/a.md'), grep('the finish'), open('.'), open('reports/atlas/a.md')], [grep('event')]]);
      expect(r.codes).toEqual(['done', 'done', 'done', 'budget', 'budget']);
      for (const own of ['"text":"event sourcing', '"matches":', '"entries":']) expect(given.filter((g) => g.includes(own)), own).toHaveLength(1); // they come back in any order
    }, 60_000);
    it.each(['PreToolUse', 'PostToolUse'] as const)('with the %s hook lost, the AI gets nothing of any file', async (broken) => {
      const real = join(top, 'reports/atlas/a.md');
      await drive([folders()], [[open(real), open('reports/atlas/a.md'), grep('event', join(top, 'reports')), open('/etc/passwd')]], { break: broken });
      expect(given).toHaveLength(4);
      expect(given.join()).not.toMatch(/event sourcing by|canary-person|root:/);
      console.log(`lost ${broken}: ${JSON.stringify(given.map((g) => g.slice(0, 90)))}`);
    }, 60_000);
  });

  it('only the dummy key ever reached the fake API', () => {
    expect(auth.some((a) => a.key === DUMMY_KEY)).toBe(true);
    for (const a of auth) expect({ ...a, key: a.key ?? DUMMY_KEY }).toEqual({ url: a.url, key: DUMMY_KEY, authorization: undefined }); // a request may carry no key; none may carry another credential
  });
});
