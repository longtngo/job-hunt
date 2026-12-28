// Only send.ts may talk to the app: its apiFetch is what proves the app before the pairing key goes out and what
// reaches a desktop app that moved ports. A fetch or an /api/ address anywhere else skips both, and nothing else fails.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';

/** The non-spec .ts files under `root`, relative to it. */
const sources = (root: string): string[] =>
  readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((e) => e.endsWith('.ts') && !e.endsWith('.spec.ts'));

/** `file:line what` for every direct `fetch(` call and `/api/` string in the sources under `root`, bar send.ts. */
function bypasses(root: string): string[] {
  const found: string[] = [];
  for (const entry of sources(root)) {
    if (entry === 'send.ts') continue;
    const path = join(root, entry);
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const report = (node: ts.Node, what: string) =>
      found.push(`${relative(root, path)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
        if (ts.isIdentifier(name) && name.text === 'fetch') report(node, 'fetch call');
      }
      // Template heads, middles and tails are literal-like nodes too.
      if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && node.text.includes('/api/')) report(node, '/api/ string');
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'jh-guard-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

const SEND = "export const send = (o: string) => fetch(`${o}/api/jobs`);\n";

describe('only send.ts calls the app', () => {
  // No exception today: rules.ts hands `fetch` to send.ts without calling it, and comments are not read.
  it('the extension source', () => {
    // A moved spec would scan some other folder and pass on nothing.
    expect(sources(import.meta.dirname)).toEqual(expect.arrayContaining(['send.ts', 'rules.ts']));
    expect(bypasses(import.meta.dirname)).toEqual([]);
  });

  it('a tree where only send.ts fetches passes; comments, specs and passing fetch on are not calls', () => {
    const root = tree({
      'send.ts': SEND,
      'rules.ts': '// fetch(`${o}/api/x`)\nimport { send } from "./send";\nexport const r = (f = fetch) => send("/apiary");\n',
      'rules.spec.ts': SEND,
    });
    expect(bypasses(root)).toEqual([]);
  });

  it.each([
    ['a direct call', 'void fetch(url);', 'fetch call'],
    ['a call on the global', 'void globalThis.fetch(url);', 'fetch call'],
    ['an /api/ template', 'export const u = `${o}/api/fill/${id}`;', '/api/ string'],
    ['an /api/ tail after a value', 'export const u = `${o}/api/fill`;', '/api/ string'],
    ['an /api/ literal through an aliased fetch', "export const p = (f = fetch) => f(origin + '/api/fill');", '/api/ string'],
  ])('%s outside send.ts is named with its file and line', (_, line, what) => {
    const root = tree({ 'send.ts': SEND, 'fill/api.ts': `// header\n${line}\n` });
    expect(bypasses(root)).toEqual([`fill/api.ts:2 ${what}`]);
  });

  it('only the send.ts at the root is let through', () => {
    expect(bypasses(tree({ 'fill/send.ts': 'void fetch(url);' }))).toEqual(['fill/send.ts:1 fetch call']);
  });
});
