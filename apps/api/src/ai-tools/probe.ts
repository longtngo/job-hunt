import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ReportsFolder } from '@jh/shared';

export type ProbeResult = { ok: boolean; ms: number; tools: string[]; folders?: ReportsFolder[][]; tail: string };

const TAIL_BYTES = 2048;

export const reportsEnv = (): Record<string, string> =>
  Object.fromEntries(['PATH', 'HOME', 'LANG'].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])));

/** A name safe to put in an allowed-tools list: never contains `,`, space or `*`, which that list reads as separators or wildcards. */
export function safeToolName(name: string): string | null {
  if (/[,\s*]/.test(name)) return null;
  const s = name.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}

/** Start the server, list its tools (and, with `roots`, the folders under each named root, index-aligned), and stop it. Never rejects. */
export async function probe(argv: string[], env: Record<string, string>, opts: { roots?: string[]; timeoutMs?: number } = {}): Promise<ProbeResult> {
  const t0 = Date.now();
  const ms = opts.timeoutMs ?? 10_000;
  // The SDK merges its getDefaultEnvironment() (HOME, LOGNAME, PATH, SHELL, TERM, USER) under `env`; nothing else of ours reaches the child.
  const transport = new StdioClientTransport({ command: argv[0], args: argv.slice(1), env, stderr: 'pipe' });
  const client = new Client({ name: 'job-hunt-probe', version: '1.0.0' });
  let err = Buffer.alloc(0);
  // Before connect, or a fast-failing child's output is lost; it keeps draining until the child is gone.
  transport.stderr?.on('data', (c: Buffer) => (err = Buffer.concat([err, c]).subarray(-TAIL_BYTES)));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`timed out after ${ms} ms`)), ms)));
  const work = (async () => {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    const bad = tools.find((n) => safeToolName(n) === null);
    if (bad !== undefined) throw new Error(`Tool name not allowed: ${bad}`);
    if (!opts.roots) return { tools };
    // All roots at once (index-aligned): the one timeout bounds the whole listing, not each root in turn.
    const folders = await Promise.all(opts.roots.map(async (path) => {
      const list: ReportsFolder[] = [];
      // ponytail: pages until `next` is null; a server that never ends the cursor is stopped by the timeout, not by a page cap.
      let cursor: string | null = null;
      do {
        const res = await client.callTool({ name: 'list', arguments: cursor ? { path, cursor } : { path } });
        const text = (res.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text;
        if (res.isError) throw new Error(`list ${path}: ${text ?? 'failed'}`); // an unknown root is a failed probe, not an empty list
        const page = JSON.parse(text ?? '') as { entries: { kind: string; name: string; files?: number }[]; next: string | null };
        // a name the Reports server redacted ("[hidden]") is not a real folder name: it cannot be ticked
        for (const e of page.entries) if (e.kind === 'folder' && !e.name.includes('[hidden]')) list.push({ name: e.name, files: e.files ?? 0 });
        cursor = page.next;
      } while (cursor);
      return list;
    }));
    return { tools, folders };
  })();
  work.catch(() => undefined); // a late failure after the timeout is already reported
  try {
    const r = await Promise.race([work, timeout]);
    return { ok: true, ms: Date.now() - t0, ...r, tail: err.toString() };
  } catch (e) {
    const tail = [err.toString(), e instanceof Error ? e.message : String(e)].filter(Boolean).join('\n');
    return { ok: false, ms: Date.now() - t0, tools: [], tail };
  } finally {
    clearTimeout(timer);
    void client.close().catch(() => undefined); // up to ~4 s (stdin, SIGTERM, SIGKILL); not awaited
  }
}
