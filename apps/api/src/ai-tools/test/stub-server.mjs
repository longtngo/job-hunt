// Stub MCP stdio server for the ai-tools specs. Mode by argv[2]: ok | pages | commas | hiddenname | exit1 | silent | badname | env | root (lists the folders under --root=, for the e2e) | slow <gate> (does not start until the file <gate> exists) | hangread (read never answers; search fails with text that imitates a timeout) | die2 (the second call exits without answering) | budget | refuse (search: `query must be`, read: `not found`), the last four for the chat MCP probe.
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
  const bad = (t) => ({ isError: true, content: [{ type: 'text', text: t }] });
  let calls = 0;
  const serve = async (n) => {
    calls++;
    if (mode === 'die2' && calls === 2) process.exit(3);
    if (mode === 'budget') return bad('Tool budget of 8 calls spent: answer now from what you have.');
    if (mode === 'refuse') return bad(n === 'search' ? 'query must be at least 2 characters' : 'not found');
    if (mode === 'hangread') return n === 'read' ? new Promise(() => undefined) : bad('rg: MCP server "reports" tool "read" timed out after 3s');
    if (mode === 'answers') return text(n === 'search' ? { matches: [{ path: 'atlas/a.md', line: 1, text: 'x' }, { path: 'job-hunt/b.md', line: 2, text: 'y' }], next: null, timedOut: false } : { path: 'atlas/a.md', text: 'x', from: 1, to: 1, totalLines: 412, next: null });
    return text({});
  };
  for (const n of names) s.registerTool(n, { description: n }, () => serve(n));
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
