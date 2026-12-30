// Stub of reports-mcp's `read` for the report-text spec: argv[2] is the mode, argv[3] a file that gets one line per process started.
// ok (two pages; a path with `secret` is `not found`; `env` answers with the env's key names) | broken (read fails) | hang (read never answers) | endless (every page has a next) | big (150,000 letters a page) | stuck (next does not advance) | mute (never answers initialize, and outlives its stdin).
import { appendFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const [mode, log] = process.argv.slice(2);
appendFileSync(log, `${process.pid}\n`);
const s = new McpServer({ name: 'stub-reports', version: '0.0.1' });
const ok = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o) }] });
const bad = (t) => ({ isError: true, content: [{ type: 'text', text: t }] });
s.registerTool('read', { description: 'read', inputSchema: { path: z.string(), offset: z.number(), limit: z.number() } }, ({ path, offset, limit }) => {
  if (mode === 'hang') return new Promise(() => undefined);
  if (mode === 'broken') return bad('rg failed');
  if (mode === 'endless') return ok({ text: `p${offset}`, next: offset + 1 });
  if (mode === 'big') return offset > 3 ? bad('a page past the letter limit was asked for') : ok({ text: 'x'.repeat(150_000), next: offset + 1 });
  if (mode === 'stuck') return ok({ text: 's', next: offset });
  if (path.includes('secret')) return bad('not found');
  if (path === 'env') return ok({ text: Object.keys(process.env).join(' '), next: null });
  return ok({ text: `${path} at ${offset} of ${limit}`, next: offset === 1 ? 401 : null });
});
if (mode === 'mute') setInterval(() => undefined, 1 << 30);
else await s.connect(new StdioServerTransport());
