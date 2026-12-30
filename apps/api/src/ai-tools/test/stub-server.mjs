// Stub MCP stdio server for the ai-tools specs. Mode by argv[2]: ok | pages | commas | hiddenname | exit1 | silent | badname | env | inflight (holds each `list` until every root's is in flight; names the max as `inflight-N`) | root (lists the folders under each --dir= and reads their files, for the e2e; a `read` makes a file `<root name>-reading` beside its root and waits while `<root name>-hold` stands there; every mode answers `list` per root `path`) | slow <gate> (does not start until the file <gate> exists) | hangread (read never answers; search fails with text that imitates a timeout) | die2 (the second call exits without answering) | budget | refuse (search: `query must be`, read: `not found`), the last four for the chat MCP probe.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const mode = process.argv[2] ?? 'ok';
let inflight = 0; let maxInflight = 0; // mode inflight: `list` calls being served now, and the most at once
if (mode === 'env') process.stderr.write(JSON.stringify(Object.keys(process.env))); // then serves like ok
const dirArgs = process.argv.filter((a) => a.startsWith('--dir=')).map((a) => a.slice(6));
// reports-mcp's overlap rule: two dirs where one equals, is inside or contains the other are a usage error (exit 2).
if (dirArgs.some((a, i) => dirArgs.some((b, j) => i !== j && (a === b || a.startsWith(b + '/'))))) {
  process.stderr.write('usage: --dir must not equal, contain or sit inside another --dir');
  process.exit(2);
}
// ...and its dir rule: every --dir must exist and be its own real path (exit 2 with a reason, as reports-mcp 0.2.0 does).
for (const d of dirArgs) {
  let real;
  try { real = realpathSync(d); } catch { real = undefined; }
  if (real !== d) {
    process.stderr.write(`usage: --dir ${d} is not an existing real directory`);
    process.exit(2);
  }
}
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
    if (mode === 'answers') return text(n === 'search' ? { matches: [{ path: 'reports/atlas/a.md', line: 1, text: 'x' }, { path: 'reports/job-hunt/b.md', line: 2, text: 'y' }], next: null, timedOut: false } : { path: 'reports/atlas/a.md', text: 'x', from: 1, to: 1, totalLines: 412, next: null });
    return text({});
  };
  for (const n of names) if (mode !== 'root' || n !== 'read') s.registerTool(n, { description: n }, () => serve(n));
  if (mode === 'root')
    s.registerTool('read', { description: 'read', inputSchema: { path: z.string(), offset: z.number(), limit: z.number() } }, async ({ path }) => {
      const [name, ...rest] = path.split('/');
      const root = dirArgs.find((d) => basename(d) === name);
      writeFileSync(join(dirname(root), `${name}-reading`), '');
      while (existsSync(join(dirname(root), `${name}-hold`))) await new Promise((r) => setTimeout(r, 10));
      return text({ text: readFileSync(join(root, ...rest), 'utf8'), next: null });
    });
  if (mode !== 'badname')
    s.registerTool('list', { description: 'list', inputSchema: { path: z.string().optional(), cursor: z.string().optional() } }, async ({ path, cursor }) => {
      const f = (name, files) => ({ kind: 'folder', name, files });
      const dirs = new Map(dirArgs.map((d) => [basename(d), d]));
      if (!dirs.has(path)) return bad('not found');
      if (mode === 'inflight') {
        // Holds each list until every root's list is in flight (2 s cap so a sequential caller still ends), then names the most that were at once.
        inflight++; maxInflight = Math.max(maxInflight, inflight);
        await new Promise((r) => { const t = setTimeout(r, 2000); const w = setInterval(() => { if (maxInflight >= dirs.size) { clearTimeout(t); clearInterval(w); r(); } }, 5); });
        inflight--;
        return text({ entries: [f(`inflight-${maxInflight}`, 1)], next: null });
      }
      if (mode === 'pages')
        return cursor
          ? text({ entries: [f('job-hunt', 3), { kind: 'file', name: 'x.md', size: 1 }], next: null })
          : text({ entries: [f('atlas', 5)], next: 'c2' });
      if (mode === 'hiddenname') return text({ entries: [f('client-[hidden]-notes', 2), f('atlas', 5)], next: null });
      if (mode === 'commas') return text({ entries: [f('a,b', 1), f('atlas', 5)], next: null });
      if (mode === 'root') {
        const root = dirs.get(path);
        const subs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
        return text({ entries: subs.map((d) => f(d.name, readdirSync(join(root, d.name), { recursive: true }).length)), next: null });
      }
      return text({ entries: [f('atlas', 5), f('job-hunt', 3)], next: null });
    });
  await s.connect(new StdioServerTransport());
}
