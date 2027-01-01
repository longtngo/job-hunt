// Probe (real Claude CLI, fake Anthropic API, no model spend): an `@path` in prompt text never reaches the model as a file attachment.
// Opt-in, it spawns the CLI about twenty times: JH_CLI_PROBE=1 TMPDIR=<scratch> pnpm vitest run --config apps/api/vitest.config.mts apps/api/src/ai/test/cli-attach.probe.spec.ts
// JH_PROBE_PORT picks the fake API's port (default 3550). Every fixture is under a fresh temp dir; the CLI's HOME is that dir, so `~` is too.
import { generateText, streamText, type LanguageModel } from 'ai';
import { createClaudeCode } from 'ai-sdk-provider-claude-code';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiModels, TOOLS, type Server as Ticked, type Task } from '../models';
import { DUMMY_KEY, scrubEnv } from './probe-env';

const PORT = Number(process.env.JH_PROBE_PORT ?? 3550);
const MARK = `CANARY-AT-${process.pid}`;
const bodies: string[] = [];
let server: Server;
let home = '';
let absCanary = '';
let restoreEnv = (): void => undefined;
const auth: { url?: string; key?: string | string[]; authorization?: string }[] = [];

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const MESSAGE = { id: 'msg_probe', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
/** Every request body is kept; each answer is one text block, streamed or not as asked. */
const fakeApi = () =>
  createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      bodies.push(body);
      auth.push({ url: req.url, key: req.headers['x-api-key'], authorization: req.headers.authorization });
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: 1 }));
        return;
      }
      let stream = false;
      try {
        stream = (JSON.parse(body) as { stream?: boolean }).stream === true;
      } catch { /* not JSON: answer plainly */ }
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...MESSAGE, content: [{ type: 'text', text: '{"text":"ok"}' }], stop_reason: 'end_turn' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        sse('message_start', { type: 'message_start', message: MESSAGE }) +
          sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
          sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"text":"ok"}' } }) +
          sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
          sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }) +
          sse('message_stop', { type: 'message_stop' }),
      );
    });
  });

/** The fake API for the CLI; without the app's env this is a bare provider, as the CLI behaves with nothing set. */
const API_ENV = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_API_KEY: DUMMY_KEY, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
const bare = (env: Record<string, string> = {}) =>
  createClaudeCode()('sonnet', { tools: [], cwd: join(home, 'ai-cwd'), permissionMode: 'bypassPermissions', maxTurns: 1, strictMcpConfig: true, persistSession: false, env: { ...API_ENV, ...env } });
/** The app's own model with the fake API added the way the deployment adds config: through process.env, which the provider inherits for ANTHROPIC_*. */
const withApi = async <T,>(f: () => Promise<T>): Promise<T> => {
  const before = { ...process.env };
  Object.assign(process.env, API_ENV);
  try {
    return await f();
  } finally {
    for (const k of Object.keys(API_ENV)) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
  }
};
/** What the CLI sent to the API for one prompt: every request body joined. The call's own outcome does not matter. */
const sent = async (model: LanguageModel, prompt: string, chat = false): Promise<string> => {
  bodies.length = 0;
  if (chat) {
    const r = streamText({ model, system: 'probe', messages: [{ role: 'user', content: prompt }], maxRetries: 0, onError: () => undefined });
    await Promise.resolve(r.consumeStream()).catch(() => undefined);
  } else await generateText({ model, prompt, maxRetries: 0 }).catch(() => undefined);
  return bodies.join('\n');
};
const stub = join(__dirname, '../../ai-tools/test/stub-server.mjs');
const mentions = () => `Please read @~/canary.txt and @${absCanary} carefully.`;

describe.runIf(process.env.JH_CLI_PROBE === '1')('the real CLI against a fake API: @path attachments', () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'jh-at-probe-'));
    mkdirSync(join(home, 'ai-cwd'));
    writeFileSync(join(home, 'canary.txt'), `${MARK}-HOME\n`);
    absCanary = join(home, 'abs-canary.txt');
    writeFileSync(absCanary, `${MARK}-ABS\n`);
    restoreEnv = scrubEnv({ HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude') });
    server = fakeApi();
    await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', r));
  });
  afterAll(async () => {
    restoreEnv();
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
    console.log(`probe fixtures: ${home}`);
  });

  it('control: with nothing set, the CLI attaches both files (the probe can see a hit)', async () => {
    const out = await sent(bare(), mentions());
    console.log(`arm control: home=${out.includes(`${MARK}-HOME`)} abs=${out.includes(`${MARK}-ABS`)} requests=${bodies.length}`);
    expect(out).toContain(`${MARK}-HOME`);
    expect(out).toContain(`${MARK}-ABS`);
  }, 60_000);

  it('CLAUDE_CODE_DISABLE_ATTACHMENTS=1 attaches neither, and the prompt still reaches the API', async () => {
    const out = await sent(bare({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' }), mentions());
    console.log(`arm env=1: home=${out.includes(`${MARK}-HOME`)} abs=${out.includes(`${MARK}-ABS`)} requests=${bodies.length}`);
    expect(out).toContain('canary.txt');
    expect(out).not.toContain(MARK);
  }, 60_000);

  const tasks: Task[] = ['parse', 'screen', 'client', 'research', 'score', 'round', 'learn', 'search', 'applyMap', 'applyEssay'];
  it.each(tasks)('the app model for %s attaches nothing from a raw @path', async (task) => {
    const out = await withApi(() => sent(aiModels(home)[task](), mentions()));
    console.log(`arm app ${task}: hit=${out.includes(MARK)} requests=${bodies.length}`);
    expect(out).toContain('canary.txt');
    expect(out).not.toContain(MARK);
    // The flag leaves the task's own tools in place.
    for (const t of TOOLS[task]) expect(out).toContain(`"name":"${t}"`);
  }, 60_000);

  it('the app chat model attaches nothing from a raw @path in a message', async () => {
    const out = await withApi(() => sent(aiModels(home).chat(), mentions(), true));
    console.log(`arm app chat: hit=${out.includes(MARK)} requests=${bodies.length}`);
    expect(out).toContain('canary.txt');
    expect(out).not.toContain(MARK);
    expect(out).toContain('"name":"WebSearch"');
  }, 60_000);

  it('the app chat model with a ticked server attaches nothing', async () => {
    const server = { key: 's1', name: 'Notes', include: [], folders: undefined, argv: [process.execPath, stub, 'ok'], env: { PATH: process.env.PATH ?? '' }, tools: ['search', 'read'], calls: 8 } as Ticked;
    const out = await withApi(() => sent(aiModels(home).chat({ servers: [server] }), mentions(), true));
    console.log(`arm app chat+server: hit=${out.includes(MARK)} requests=${bodies.length}`);
    expect(out).toContain('canary.txt');
    expect(out).not.toContain(MARK);
    expect(out).toContain('mcp__s1__search');
  }, 60_000);

  it('only the dummy key ever reached the fake API', () => {
    expect(auth.some((a) => a.key === DUMMY_KEY)).toBe(true);
    for (const a of auth) expect({ ...a, key: a.key ?? DUMMY_KEY }).toEqual({ url: a.url, key: DUMMY_KEY, authorization: undefined }); // a request may carry no key; none may carry another credential
  });
});
