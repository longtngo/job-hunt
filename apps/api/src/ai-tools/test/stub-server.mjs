// Stub MCP stdio server for the ai-tools specs. Mode by argv[2]: ok | pages | commas | hiddenname | exit1 | silent | badname | env | root (lists the folders under --root=, for the e2e) | slow <gate> (does not start until the file <gate> exists).
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const mode = process.argv[2] ?? 'ok';
if (mode === 'env') process.stderr.write(JSON.stringify(Object.keys(process.env))); // then serves like ok
if (mode === 'exit1') {
  process.stderr.write('boom');
  process.exit(1);
}
if (mode === 'slow') while (!existsSync(process.argv[3])) await new Promise((r) => setTimeout(r, 20)); // then serves like ok
if (mode === 'silent') {
  writeFileSync(process.env.STUB_PIDFILE, String(process.pid));
  setInterval(() => undefined, 1 << 30); // never answers; SIGTERM still ends it
} else {
  const text = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o) }] });
  const s = new McpServer({ name: 'stub', version: '0.0.1' });
  const names = mode === 'badname' ? ['ok,Read'] : ['search', 'read'];
  for (const n of names) s.registerTool(n, { description: n }, async () => text({}));
  if (mode !== 'badname')
    s.registerTool('list', { description: 'list', inputSchema: { cursor: z.string().optional() } }, async ({ cursor }) => {
      const f = (name, files) => ({ kind: 'folder', name, files });
      if (mode === 'pages')
        return cursor
          ? text({ entries: [f('job-hunt', 3), { kind: 'file', name: 'x.md', size: 1 }], next: null })
          : text({ entries: [f('atlas', 5)], next: 'c2' });
      if (mode === 'hiddenname') return text({ entries: [f('client-[hidden]-notes', 2), f('atlas', 5)], next: null });
      if (mode === 'commas') return text({ entries: [f('a,b', 1), f('atlas', 5)], next: null });
      if (mode === 'root') {
        const root = process.argv.find((a) => a.startsWith('--root=')).slice(7);
        const dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
        return text({ entries: dirs.map((d) => f(d.name, readdirSync(join(root, d.name), { recursive: true }).length)), next: null });
      }
      return text({ entries: [f('atlas', 5), f('job-hunt', 3)], next: null });
    });
  await s.connect(new StdioServerTransport());
}
