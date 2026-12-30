import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { reportsEnv } from '../ai-tools/probe';

/** Report texts as reports-mcp shows them (redacted): the only way a report's text may reach the AI. */

/** reports-mcp did not start: no report of the batch is at fault. */
export class ReportsNotStarted extends Error {
  /** The cause's code or name, safe to log: its message may hold a path. */
  readonly kind: string;
  constructor(cause: unknown) {
    super('reports-mcp did not start');
    const { code, name } = (cause ?? {}) as { code?: unknown; name?: unknown };
    this.kind = typeof code === 'string' ? code : String(name);
  }
}

const MAX_PAGES = 40;
const MAX_LETTERS = 400_000;

/**
 * One reports-mcp process for the whole batch, closed before this returns. `null`: reports-mcp answers "not found" for the path.
 * Anything else that goes wrong throws; an abort throws the signal's reason. `ms` bounds the batch, start included.
 */
export async function readTexts(argv: string[], paths: string[], signal: AbortSignal, ms = 120_000): Promise<Map<string, string | null>> {
  signal.throwIfAborted();
  const bound = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  const opts = { signal: bound, timeout: ms };
  const transport = new StdioClientTransport({ command: argv[0], args: argv.slice(1), env: reportsEnv(), stderr: 'ignore' });
  const client = new Client({ name: 'job-hunt-reports', version: '1.0.0' });
  try {
    // Not given the signal or a shorter timeout: connect would then close the process itself without waiting, and the close below would not wait either.
    const aborted = new Promise<never>((_, rej) => bound.addEventListener('abort', () => rej(bound.reason), { once: true }));
    await Promise.race([client.connect(transport, { timeout: ms * 2 }), aborted]).catch((e: unknown) => { throw new ReportsNotStarted(e); });
    const texts = new Map<string, string | null>();
    for (const path of paths) {
      let text: string | null = '';
      let offset: number | null = 1;
      for (let page = 0; offset !== null && page < MAX_PAGES && text.length < MAX_LETTERS; page++) {
        const res = await client.callTool({ name: 'read', arguments: { path, offset, limit: 400 } }, undefined, opts);
        const body = (res.content as { text?: string }[])[0]?.text ?? '';
        if (res.isError) {
          if (body !== 'not found') throw new Error('reports-mcp: read failed'); // its own words may hold a path
          text = null;
          break;
        }
        const read = JSON.parse(body) as { text: string; next: number | null };
        text += (page ? '\n' : '') + read.text;
        // A line too long for a page comes back as an empty page whose `next` does not move: the text ends before that line.
        offset = read.next !== null && read.next > offset ? read.next : null;
      }
      texts.set(path, text?.slice(0, MAX_LETTERS) ?? null);
    }
    return texts;
  } catch (e) {
    signal.throwIfAborted();
    if (bound.aborted && !(e instanceof ReportsNotStarted)) throw new Error('reports-mcp: timed out');
    throw e;
  } finally {
    await client.close();
  }
}
