// reports-mcp for the report-reader spec: `read` answers the file's text marked, so a text that did not come through here is told apart.
// A path with `hide` in it is `not found`, unless a file `unhide` stands beside the root; a file `no-start` there makes the server not start.
// Each start makes a file `started` there; a `read` makes `reading` and then waits for as long as a file `hold` stands.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const root = process.argv.slice(2).find((a) => a.startsWith('--dir=')).slice(6);
if (existsSync(join(dirname(root), 'no-start'))) process.exit(1);
const beside = (name) => join(dirname(root), name);
writeFileSync(beside('started'), '');
const s = new McpServer({ name: 'stub-reports', version: '0.0.1' });
s.registerTool('read', { description: 'read', inputSchema: { path: z.string(), offset: z.number(), limit: z.number() } }, async ({ path }) => {
  writeFileSync(beside('reading'), '');
  while (existsSync(beside('hold'))) await new Promise((r) => setTimeout(r, 10));
  if (path.includes('hide') && !existsSync(join(dirname(root), 'unhide'))) return { isError: true, content: [{ type: 'text', text: 'not found' }] };
  const text = `MARKED ${readFileSync(join(root, path.slice(path.indexOf('/') + 1)), 'utf8')}`;
  return { content: [{ type: 'text', text: JSON.stringify({ text, next: null }) }] };
});
await s.connect(new StdioServerTransport());
