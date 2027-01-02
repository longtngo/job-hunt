import { foldersOnly, AddServer, DeleteServer, MCP_FEATURES, PatchServer, ProbeBody, parseCommand } from './mcp';

describe('parseCommand', () => {
  it('splits plain words', () => {
    expect(parseCommand('npx -y @acme/notes-mcp --dir /home/alex/notes')).toEqual({ ok: true, argv: ['npx', '-y', '@acme/notes-mcp', '--dir', '/home/alex/notes'] });
  });
  it('honours quotes, with spaces as data', () => {
    expect(parseCommand(`node "/a b/s.js" 'x y'`)).toEqual({ ok: true, argv: ['node', '/a b/s.js', 'x y'] });
  });
  it.each([
    ['a; b', 'Shell syntax is not allowed: ";"'],
    ['a $HOME', '"$"'], ['a `id`', '"`"'], ['a | b', '"|"'], ['a > f', '">"'], ['a *', '"*"'], ['a \\', '"\\"'],
    ['a "b;c"', '";"'], ["a 'x\ny'", 'Control'],
    ['~/x', '~'], ['a ~/x', '~'], ['a "~/x"', '~'],
    ['a "b', 'Unbalanced'], ["a 'b", 'Unbalanced'], ['a"b"', 'quote'], ['a "b"c', 'quote'],
    ['a\0b', 'Control'], ['a‮b', 'Control'], ['a⁦b', 'Control'], ['a\u0085b', 'Control'], ['a\tb', 'Control'],
    ['', 'Enter'], ['   ', 'Enter'], ["a ''", 'Empty'],
    ['a​b', 'not allowed'], ['a b', 'not allowed'], ['a "b c"', 'not allowed'],
  ])('refuses %j', (text, reason) => {
    const r = parseCommand(text);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.reason).toContain(reason);
  });
  it('accepts a leading dash, brackets and = as plain data', () => {
    expect(parseCommand('-rf [x] a=b')).toEqual({ ok: true, argv: ['-rf', '[x]', 'a=b'] });
  });
});

describe('schemas', () => {
  it('lists the parts of the app; all but the chat use the context folders only', () => {
    expect(MCP_FEATURES.map((f) => [f.id, foldersOnly(f.id)])).toEqual([['chat', false], ['essay', true], ['resume', true]]);
  });
  it('AddServer is strict and discriminated', () => {
    expect(AddServer.safeParse({ kind: 'custom', name: 'n', command: 'a' }).success).toBe(true);
    expect(AddServer.safeParse({ kind: 'custom', name: 'n', command: 'a', root: '/x' }).success).toBe(false);
    expect(AddServer.safeParse({ kind: 'reports', name: 'n', root: '/x' }).success).toBe(false);
    expect(AddServer.safeParse({ kind: 'reports', name: 'n', root: '/x', include: [] }).success).toBe(true);
  });
  it('PatchServer rejects unknown keys and features', () => {
    expect(PatchServer.safeParse({ enabled: true, features: ['chat'] }).success).toBe(true);
    expect(PatchServer.safeParse({ features: ['nope'] }).success).toBe(false);
    expect(PatchServer.safeParse({ id: 3 }).success).toBe(false);
    expect(PatchServer.safeParse({ include: ['a'] }).success).toBe(false); // roots carry include now
    expect(PatchServer.safeParse({ roots: [{ root: '/x', include: [] }], include: ['a'] }).success).toBe(false);
  });
  it('I8: PatchServer.roots is 1-10 strict { root, include }', () => {
    const r = { root: '/x', include: ['a'] };
    const base = [r];
    expect(PatchServer.safeParse({ roots: [r], base }).success).toBe(true);
    expect(PatchServer.safeParse({ roots: Array(10).fill(r), base }).success).toBe(true);
    expect(PatchServer.safeParse({ roots: [], base }).success).toBe(false);
    expect(PatchServer.safeParse({ roots: Array(11).fill(r), base }).success).toBe(false);
    expect(PatchServer.safeParse({ roots: [{ ...r, name: 'x' }], base }).success).toBe(false);
    expect(PatchServer.safeParse({ roots: [{ root: '', include: [] }], base }).success).toBe(false);
    expect(PatchServer.safeParse({ roots: [r], base: [{ ...r, name: 'x' }] }).success).toBe(false);
    expect(PatchServer.safeParse({ roots: [r], base: Array(11).fill(r) }).success).toBe(false);
  });
  it('DeleteServer.base is at most 10 entries', () => {
    const r = { root: '/x', include: ['a'] };
    expect(DeleteServer.safeParse({}).success).toBe(true);
    expect(DeleteServer.safeParse({ base: Array(10).fill(r) }).success).toBe(true);
    expect(DeleteServer.safeParse({ base: Array(11).fill(r) }).success).toBe(false);
  });
  it('C1b: roots and base travel together; neither alone', () => {
    const r = { root: '/x', include: ['a'] };
    expect(PatchServer.safeParse({ roots: [r] }).success).toBe(false);
    expect(PatchServer.safeParse({ base: [r] }).success).toBe(false);
    expect(PatchServer.safeParse({ enabled: true }).success).toBe(true);
  });
  it('ProbeBody on Reports takes only a root', () => {
    expect(ProbeBody.safeParse({ kind: 'reports', root: '/x' }).success).toBe(true);
    expect(ProbeBody.safeParse({ kind: 'reports', root: '/x', name: 'n' }).success).toBe(false);
    expect(ProbeBody.safeParse({ kind: 'reports', root: '/x', include: [] }).success).toBe(false);
  });
});
