// Stub MCP stdio server for the ai-tools specs. Mode by argv[2]: ok | pages (the same, another name) | exit1 | silent | badname | env | slow <gate> (does not start until the file <gate> exists) | hangread (read never answers; search fails with text that imitates a timeout) | die2 (the second call exits without answering), the last two for the chat MCP probe.
import { existsSync, writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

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
  const s = new McpServer({ name: 'stub', version: '0.0.1' });
  const bad = (t) => ({ isError: true, content: [{ type: 'text', text: t }] });
  let calls = 0;
  const serve = async (n) => {
    calls++;
    if (mode === 'die2' && calls === 2) process.exit(3);
    if (mode === 'hangread') return n === 'read' ? new Promise(() => undefined) : bad('rg: MCP server "s1" tool "read" timed out after 3s');
    return { content: [{ type: 'text', text: '{}' }] };
  };
  for (const n of mode === 'badname' ? ['ok,Read'] : ['search', 'read', 'list']) s.registerTool(n, { description: n }, () => serve(n));
  await s.connect(new StdioServerTransport());
}
