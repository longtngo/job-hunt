import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { AiToolsService, enabledFor, reportsLink, tickedFor, type AiToolsOpts } from './ai-tools.service';
import { reportsConfig } from './reports-config';

const stub = join(__dirname, 'test/stub-server.mjs');
let home: string;
let bin: string;
let handle: DbHandle;
let opts: AiToolsOpts;
let svc: AiToolsService;

/** A `reports-mcp` on a PATH of our own that runs the stub in `mode`. */
const install = (mode: string) => {
  const p = join(bin, 'reports-mcp');
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${stub}" ${mode} "$@"\n`);
  chmodSync(p, 0o755);
};
const custom = (mode = 'ok') => `${process.execPath} ${stub} ${mode}`;
const rejects = async (p: Promise<unknown>, cls: new (...a: never[]) => Error, msg?: string | RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(cls);
  if (msg) expect((e as Error).message).toMatch(msg);
  return e as Error;
};
const OFF = 'Custom MCP servers are turned off on this server.';
const rows = () => handle.sqlite.prepare('select * from mcp_servers').all() as { kind: string; config_json: string; features_json: string; test_json: string | null }[];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'jh-aitools-'));
  mkdirSync(join(home, 'reports'));
  bin = join(home, 'bin');
  mkdirSync(bin);
  install('ok');
  handle = await openDb(home);
  opts = { cfg: { allowCustomMcp: false }, home, path: `relative/dir::${bin}` };
  svc = new AiToolsService(handle, opts);
});
afterEach(() => {
  handle.close();
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});
/** The roots list a tab renders: the stored one, as the view shows it. */
const baseOf = () => reportsConfig(rows()[0].config_json).roots.map(({ root, include }) => ({ root, include }));
const patchRoot = (id: number, include: string[], dir = 'reports') => svc.patch(id, { roots: [{ root: join(home, dir), include }], base: baseOf() });
const addReports = (root = join(home, 'reports'), include: string[] = ['atlas']) => svc.add({ kind: 'reports', name: 'Reports', root, include });

describe('list', () => {
  it('reports the flag and the reports root', () => {
    expect(svc.list()).toEqual({ servers: [], customAllowed: false, reportsRoot: join(home, 'reports') });
    opts.cfg.allowCustomMcp = true;
    expect(svc.list().customAllowed).toBe(true);
  });
});

describe('Reports', () => {
  it('adds after a passing probe, on for the chat, with a derived argv', async () => {
    const v = await addReports();
    expect(v).toMatchObject({ kind: 'reports', features: ['chat'], enabled: true, test: { ok: true, tools: ['search', 'read', 'list'] } });
    expect(JSON.parse(rows()[0].config_json).bin).toBe(join(bin, 'reports-mcp'));
    expect(Object.keys(JSON.parse(rows()[0].config_json)).sort()).toEqual(['bin', 'roots']);
    expect(v.roots).toEqual([{ name: 'reports', root: join(home, 'reports'), include: ['atlas'], folders: [{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }] }]);
    expect(v.argv).toEqual([join(bin, 'reports-mcp'), `--dir=${join(home, 'reports')}`, '--include=reports/atlas', '--max-calls=8']); // the row shows the command it runs
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([
      { key: 'reports', name: 'Reports', include: ['reports/atlas'], calls: 8, argv: [join(bin, 'reports-mcp'), `--dir=${join(home, 'reports')}`, '--include=reports/atlas', '--max-calls=8'], env: expect.objectContaining({ PATH: process.env.PATH }), tools: ['search', 'read', 'list'] },
    ]);
    expect(enabledFor(handle, opts.cfg, 'chat', home).map((s) => s.name)).toEqual(['Reports']); // a new tool is on for the chat
  });
  it('stores nothing when the probe fails and returns the tail', async () => {
    install('exit1');
    const e = (await rejects(addReports(), BadRequestException)) as BadRequestException;
    expect(e.getResponse()).toMatchObject({ message: 'The server did not start.', tail: expect.stringContaining('boom') });
    expect(rows()).toEqual([]);
  });
  it('refuses a second Reports row with 409 and keeps one', async () => {
    await addReports();
    await rejects(addReports(), ConflictException, 'Reports is already added.');
    expect(rows()).toHaveLength(1);
  });
  it('refuses a root other than ~/reports while custom is off, including a symlink to it elsewhere', async () => {
    mkdirSync(join(home, 'other'));
    await rejects(addReports(join(home, 'other')), BadRequestException, /must be/);
    await rejects(addReports(tmpdir()), BadRequestException, /must be/);
    await rejects(addReports(join(home, 'nope')), BadRequestException, /does not exist/);
    symlinkSync(join(home, 'reports'), join(home, 'link'));
    expect((await addReports(join(home, 'link'))).roots![0].root).toBe(join(home, 'reports')); // same realpath: fine
    expect(rows()).toHaveLength(1);
  });
  it('with custom on, any directory under home is allowed but not outside or a file', async () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'other'));
    writeFileSync(join(home, 'file'), '');
    await rejects(addReports(tmpdir()), BadRequestException, /inside your home/);
    await rejects(addReports(join(home, 'file')), BadRequestException, /not a folder/);
    mkdirSync(home + '-evil'); // shares home's prefix, is not inside it
    try { await rejects(addReports(home + '-evil'), BadRequestException, /inside your home/); } finally { rmSync(home + '-evil', { recursive: true }); }
    expect((await addReports(join(home, 'other'))).roots![0].root).toBe(join(home, 'other'));
  });
  it('I12: home itself, and any dot or node_modules segment in the realpath, are refused at dry run, add and test', async () => {
    opts.cfg.allowCustomMcp = true;
    for (const d of ['.cfg/r', 'a/.b/c', 'node_modules/r']) mkdirSync(join(home, d), { recursive: true });
    symlinkSync(join(home, '.cfg/r'), join(home, 'plain'));
    await rejects(addReports(home), BadRequestException, `${home}: The folder must be inside your home folder, not your home folder itself.`);
    await rejects(svc.dryRun({ kind: 'reports', root: home }), BadRequestException, /not your home folder itself/);
    for (const d of ['.cfg/r', 'a/.b/c', 'node_modules/r', 'plain']) {
      await rejects(addReports(join(home, d)), BadRequestException, `${join(home, d)}: A hidden folder or node_modules cannot be a report folder.`);
      await rejects(svc.dryRun({ kind: 'reports', root: join(home, d) }), BadRequestException, /hidden folder/);
    }
    expect(rows()).toEqual([]);
    // test() and patch() run the same check on a stored root
    const { id } = await addReports(join(home, 'reports'));
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: JSON.parse(rows()[0].config_json).bin, roots: [{ root: join(home, '.cfg/r'), include: [], folders: [] }] }));
    expect((await svc.test(id)).test).toMatchObject({ ok: false, tail: expect.stringMatching(/hidden folder/) });
    await rejects(svc.patch(id, { roots: [{ root: join(home, '.cfg/r'), include: [] }, { root: join(home, 'a/.b/c'), include: [] }], base: baseOf() }), BadRequestException, /hidden folder/); // a NEW hidden root; the stored one stays as it is (F2)
  });
  it('refuses an include entry that is not a probed folder, or holds a comma', async () => {
    await rejects(addReports(undefined, ['nope']), ConflictException, /nope/);
    await rejects(addReports(undefined, ['atlas', '']), ConflictException);
    await rejects(addReports(undefined, ['atlas,job-hunt']), ConflictException);
    install('commas');
    await rejects(addReports(undefined, ['a,b']), ConflictException);
    await rejects(addReports(undefined, ['b']), ConflictException);
    expect(rows()).toEqual([]);
  });
  it('drops a folder whose name was redacted: never stored, returned, or tickable', async () => {
    install('hiddenname');
    expect((await svc.dryRun({ kind: 'reports', root: join(home, 'reports') })).folders).toEqual([{ name: 'atlas', files: 5 }]);
    await rejects(addReports(undefined, ['client-[hidden]-notes']), ConflictException);
    const v = await addReports();
    expect(v.roots![0].folders).toEqual([{ name: 'atlas', files: 5 }]);
    expect(rows()[0].config_json).not.toContain('[hidden]');
  });
  it('refuses when reports-mcp is not on an absolute PATH entry', async () => {
    opts.path = `relative/dir::`;
    await rejects(addReports(), ServiceUnavailableException, /not installed/);
    opts.path = relative(process.cwd(), bin); // a real executable, but a relative entry
    await rejects(addReports(), ServiceUnavailableException, /not installed/);
    opts.path = bin;
    chmodSync(join(bin, 'reports-mcp'), 0o644);
    await rejects(addReports(), ServiceUnavailableException, /not installed/);
  });
  it('PATCH roots re-probes and validates; a command is refused', async () => {
    const { id } = await addReports();
    const patched = await patchRoot(id, ['atlas', 'job-hunt']);
    expect(patched.roots![0].include).toEqual(['atlas', 'job-hunt']);
    expect(patched.roots![0].folders).toEqual([{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]);
    await rejects(patchRoot(id, ['nope']), ConflictException);
    await rejects(svc.patch(id, { command: custom() }), BadRequestException, /cannot be set/);
    opts.cfg.allowCustomMcp = true;
    await rejects(svc.patch(id, { command: custom() }), BadRequestException, /cannot be set/);
    expect(JSON.parse(rows()[0].config_json).roots[0].include).toEqual(['atlas', 'job-hunt']);
    // a changed include is re-probed: a server that now fails stores nothing
    install('exit1');
    await rejects(patchRoot(id, ['atlas']), BadRequestException, 'The server did not start.');
    expect(JSON.parse(rows()[0].config_json).roots[0].include).toEqual(['atlas', 'job-hunt']);
  });
  it('an empty root gives 0 folders', async () => {
    install('root');
    expect((await svc.dryRun({ kind: 'reports', root: join(home, 'reports') })).folders).toEqual([]);
  });
  it('a vanished stored folder no longer blocks an edit: it is dropped, a new unknown name is still refused', async () => {
    install('root');
    const reportsDir = join(home, 'reports');
    for (const d of ['alpha', 'beta']) mkdirSync(join(reportsDir, d));
    const { id } = await addReports(undefined, ['alpha', 'beta']);
    rmSync(join(reportsDir, 'beta'), { recursive: true });
    mkdirSync(join(reportsDir, 'gamma'));
    const stored = () => JSON.parse(rows()[0].config_json).roots[0] as { include: string[]; folders: { name: string }[] };
    // ticking gamma: the picker sends the stored list plus gamma, vanished beta still in it
    expect((await patchRoot(id, ['alpha', 'beta', 'gamma'])).roots![0].include).toEqual(['alpha', 'gamma']);
    expect(stored().include).toEqual(['alpha', 'gamma']);
    // unticking alpha, with a stored list that again holds a vanished name
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: JSON.parse(rows()[0].config_json).bin, roots: [{ ...stored(), include: ['alpha', 'beta', 'gamma'] }] }));
    expect((await patchRoot(id, ['beta', 'gamma'])).roots![0].include).toEqual(['gamma']);
    expect(stored().include).toEqual(['gamma']);
    // a name that was never stored and is not listed is a 409, and the row is untouched
    const before = rows()[0].config_json;
    await rejects(patchRoot(id, ['gamma', 'never']), ConflictException, /never/);
    expect(rows()[0].config_json).toBe(before);
    expect(stored().include).toEqual(['gamma']);
    expect(stored().folders.map((f) => f.name)).toEqual(['alpha', 'gamma']);
    // the add path stays strict
    await rejects(svc.add({ kind: 'reports', name: 'R', root: reportsDir, include: ['beta'] }), ConflictException, /beta/);
  });
  it('a rejected include PATCH leaves the row\'s include and folders as they were', async () => {
    const { id } = await addReports(undefined, ['atlas']);
    const before = rows()[0].config_json;
    await rejects(patchRoot(id, ['atlas', 'nope']), ConflictException, /nope/);
    expect(rows()[0].config_json).toBe(before);
    const c = JSON.parse(rows()[0].config_json).roots[0];
    expect(c.include).toEqual(['atlas']);
    expect(c.folders).toEqual([{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]);
  });
  it('PATCH name, enabled and features do not re-probe', async () => {
    const { id } = await addReports();
    install('exit1');
    const v = await svc.patch(id, { name: 'R2', enabled: false, features: ['chat'] });
    expect(v).toMatchObject({ name: 'R2', enabled: false, features: ['chat'], test: { ok: true } });
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]); // disabled
  });
  it('test refreshes the stored result, ok or not', async () => {
    const { id } = await addReports();
    install('exit1');
    expect((await svc.test(id)).test).toMatchObject({ ok: false, tools: [], tail: expect.stringContaining('boom') });
    install('ok');
    expect((await svc.test(id)).test).toMatchObject({ ok: true });
  });
  it('a server whose last test failed is not offered to a feature (the Not starting chip), and returns when a test passes', async () => {
    const { id } = await addReports();
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1);
    install('exit1');
    await svc.test(id);
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]);
    install('ok');
    await svc.test(id);
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1);
  });
  it('dryRun probes without storing, returning folders', async () => {
    const r = await svc.dryRun({ kind: 'reports', root: join(home, 'reports') });
    expect(r).toMatchObject({ ok: true, folders: [{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }] });
    expect(r).not.toHaveProperty('argv');
    expect(rows()).toEqual([]);
    await rejects(svc.dryRun({ kind: 'reports', root: tmpdir() }), BadRequestException);
  });
  it('dryRun names the root by the basename of its real path, whatever path was typed', async () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'real notes'));
    symlinkSync(join(home, 'real notes'), join(home, 'alias'));
    expect((await svc.dryRun({ kind: 'reports', root: join(home, 'alias') })).name).toBe('real notes');
    expect((await svc.dryRun({ kind: 'reports', root: join(home, 'real notes') + '//' })).name).toBe('real notes');
    expect((await svc.dryRun({ kind: 'reports', root: join(home, 'reports') })).name).toBe('reports');
  });
  it('remove deletes only that row; a missing id is 404', async () => {
    const { id } = await addReports();
    opts.cfg.allowCustomMcp = true;
    await svc.add({ kind: 'custom', name: 'C', command: custom() });
    svc.remove(id, {});
    expect(rows().map((r) => r.kind)).toEqual(['custom']);
    expect(() => svc.remove(id, {})).toThrow(NotFoundException);
  });
});

describe('custom servers and the flag (B5): every site, off then on', () => {
  const c = { kind: 'custom' as const, name: 'C', command: '' };
  it('add', async () => {
    await rejects(svc.add({ ...c, command: custom() }), ForbiddenException, OFF);
    expect(rows()).toEqual([]);
    opts.cfg.allowCustomMcp = true;
    expect(await svc.add({ ...c, command: custom() })).toMatchObject({ kind: 'custom', features: [], argv: [process.execPath, stub, 'ok'], test: { ok: true } });
  });
  it('patch and test, then enabledFor and list', async () => {
    opts.cfg.allowCustomMcp = true;
    const { id } = await svc.add({ ...c, command: custom() });
    await svc.patch(id, { features: ['chat'] });
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([{ key: `s${id}`, name: expect.any(String), include: [], calls: 8, argv: [process.execPath, stub, 'ok'], env: expect.objectContaining({ PATH: process.env.PATH }), tools: ['search', 'read', 'list'] }]);
    opts.cfg.allowCustomMcp = false;
    await rejects(svc.patch(id, { name: 'x' }), ForbiddenException, OFF);
    await rejects(svc.patch(id, { command: custom() }), ForbiddenException, OFF);
    await rejects(svc.test(id), ForbiddenException, OFF);
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]);
    expect(svc.list()).toMatchObject({ customAllowed: false });
    expect(svc.list()).not.toHaveProperty('features');
    expect(svc.list().servers).toHaveLength(1); // still listed, so the page can show and remove it
    opts.cfg.allowCustomMcp = true;
    expect((await svc.test(id)).test?.ok).toBe(true);
    expect((await svc.patch(id, { name: 'x' })).name).toBe('x');
  });
  it('a Test that finishes after the command was changed does not overwrite the newer result', async () => {
    opts.cfg.allowCustomMcp = true;
    const gate = join(home, 'gate');
    writeFileSync(gate, '');
    const { id } = await svc.add({ ...c, command: custom(`slow ${gate}`) });
    rmSync(gate);
    const stale = svc.test(id); // reads the row now, then waits on the stub's gate
    const patched = await svc.patch(id, { command: custom('pages') });
    const after = rows()[0];
    writeFileSync(gate, ''); // the old probe finishes only now
    const v = await stale;
    expect(rows()[0].test_json).toBe(after.test_json);
    expect(rows()[0].config_json).toBe(after.config_json);
    expect(v.argv).toEqual(patched.argv);
    expect(v.test).toEqual(patched.test);
    // an unchanged row still takes its Test
    expect((await svc.test(id)).test!.at).toBeGreaterThanOrEqual(patched.test!.at);
  });
  it('patch command re-probes: a failing command stores nothing, a good one replaces argv and result', async () => {
    opts.cfg.allowCustomMcp = true;
    const { id } = await svc.add({ ...c, command: custom() });
    await rejects(svc.patch(id, { command: custom('exit1') }), BadRequestException, 'The server did not start.');
    expect(JSON.parse(rows()[0].config_json).argv).toEqual([process.execPath, stub, 'ok']);
    expect((await svc.patch(id, { command: custom('pages') })).argv).toEqual([process.execPath, stub, 'pages']);
    await rejects(svc.patch(id, { roots: [{ root: home, include: [] }], base: baseOf() }), BadRequestException, /Only Reports/);
  });
  it.each([['a; b', /Shell syntax/], ['$HOME', /Shell syntax/], ['`x`', /Shell syntax/], ['~x', /not expanded/], ["'unbalanced", /Unbalanced quote/], ["a'b'", /quote must cover/], ['a\\', /Shell syntax/], ['a\u0000b', /Control and hidden/], ['a‮b', /Control and hidden/], ['a | b', /Shell syntax/], ['-x*', /Shell syntax/], ['', /Enter a command/]])('refuses %j with 400 on add and patch', async (command, reason) => {
    opts.cfg.allowCustomMcp = true;
    const { id } = await svc.add({ ...c, command: custom() });
    await rejects(svc.add({ ...c, command }), BadRequestException, reason); // the parse reason, not a probe failure
    await rejects(svc.patch(id, { command }), BadRequestException, reason);
    expect(rows()).toHaveLength(1);
  });
  it('a failed custom probe stores nothing; one bad row does not hide the good ones', async () => {
    opts.cfg.allowCustomMcp = true;
    await rejects(svc.add({ ...c, command: custom('exit1') }), BadRequestException, 'The server did not start.');
    const a = await svc.add({ ...c, command: custom() });
    const b = await svc.add({ ...c, name: 'D', command: custom('pages') });
    await svc.patch(a.id, { features: ['chat'] });
    await svc.patch(b.id, { features: ['chat'] });
    expect(enabledFor(handle, opts.cfg, 'chat', home).map((s) => s.key)).toEqual([`s${a.id}`, `s${b.id}`]);
    handle.sqlite.prepare("update mcp_servers set test_json = ? where id = ?").run(JSON.stringify({ at: 1, ok: true, ms: 1, tools: ['a b', 'x,y', 'ok'], tail: '' }), a.id);
    expect(enabledFor(handle, opts.cfg, 'chat', home)[0].tools).toEqual(['ok']); // unsafe names dropped
  });
});

/** The stored row with its one root swapped. */
const setRoot = (root: string, json = rows()[0].config_json) => { const c = JSON.parse(json); return JSON.stringify({ bin: c.bin, roots: [{ ...c.roots[0], root }] }); };

describe('Reports row with a foreign root after the flag goes off', () => {
  const foreign = async () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'other'));
    return (await addReports(join(home, 'other'))).id;
  };
  it('enabledFor omits it; ~/reports and flag-on still work', async () => {
    await foreign();
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1); // on
    opts.cfg.allowCustomMcp = false;
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]);
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(setRoot(join(home, 'reports')));
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1); // ~/reports, off
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(setRoot(join(home, 'gone')));
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]); // unreadable root is refused
  });
  it('tickedFor: a Reports row whose root is refused says refused, not that a test failed or custom servers are off', async () => {
    await foreign();
    opts.cfg.allowCustomMcp = false;
    handle.sqlite.prepare('update mcp_servers set features_json = ?').run(JSON.stringify(['chat']));
    expect(tickedFor(handle, opts.cfg, 'chat', home).map((x) => x.why)).toEqual(['refused']);
  });
  it('tickedFor: a refused root outranks a stored failed test', async () => {
    await foreign();
    opts.cfg.allowCustomMcp = false;
    handle.sqlite.prepare('update mcp_servers set features_json = ?, test_json = ?').run(JSON.stringify(['chat']), JSON.stringify({ at: 1, ok: false, ms: 1, tools: [], tail: '' }));
    const setRoot = (root: string) => JSON.stringify({ ...JSON.parse(rows()[0].config_json), roots: [{ root, include: ['atlas'] }] });
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(setRoot(home));
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].why).toBe('refused');
  });
  it('test of a refused root returns the refusal (refused: true) with no probe and stores nothing; ~/reports and flag-on still work', async () => {
    const id = await foreign();
    expect((await svc.test(id)).test?.ok).toBe(true); // on
    const before = rows()[0].test_json;
    opts.cfg.allowCustomMcp = false;
    install('exit1'); // a probe would say so: the refusal must come first
    const v = await svc.test(id);
    expect(v.test).toMatchObject({ ok: false, refused: true, tools: [], tail: expect.stringContaining(`${join(home, 'other')}: The folder must be`) });
    expect(rows()[0].test_json).toBe(before); // T1: the refusal is not stored, so it cannot outlive the flag
    opts.cfg.allowCustomMcp = true;
    expect(svc.list().servers[0].test).toMatchObject({ ok: true }); // flag back on: the last real test, the row is in use
    expect(svc.list().servers[0].test?.refused).toBeUndefined();
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1);
    opts.cfg.allowCustomMcp = false;
    install('ok');
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(setRoot(join(home, 'reports')));
    expect((await svc.test(id)).test?.ok).toBe(true); // ~/reports, off
  });
  it('K2b: the view of a row with a refused root says it is not starting, naming the root; a normal row keeps its stored test', async () => {
    const id = await foreign();
    expect(svc.list().servers[0].test).toMatchObject({ ok: true });
    opts.cfg.allowCustomMcp = false;
    const t = svc.list().servers[0].test!;
    expect(t).toMatchObject({ ok: false, ms: 0, tools: [], refused: true });
    expect(t.tail).toBe(`${join(home, 'other')}: The folder must be ${join(home, 'reports')}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.`);
    expect(JSON.parse(rows()[0].test_json!).ok).toBe(true); // computed, not stored
    expect((await svc.patch(id, { enabled: false })).test).toMatchObject({ ok: false }); // every view says it
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(setRoot(join(home, 'reports')));
    expect(svc.list().servers[0].test).toMatchObject({ ok: true });
  });
  it('F1: a stored root that was moved and replaced by a symlink is refused: view, tickedFor, enabledFor, test (no probe)', async () => {
    opts.cfg.allowCustomMcp = true;
    const id = await foreign();
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1);
    renameSync(join(home, 'other'), join(home, 'other-moved'));
    symlinkSync(join(home, 'other-moved'), join(home, 'other'));
    const tail = `${join(home, 'other')}: That folder has moved. Remove it and add it again.`;
    expect(svc.list().servers[0].test).toMatchObject({ ok: false, refused: true, tail });
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].why).toBe('refused');
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]);
    install('exit1'); // a probe would say so: the refusal comes first
    expect((await svc.test(id)).test).toMatchObject({ ok: false, refused: true, tail });
  });
  it('K2b: one refused root among two names that root; the other root is untouched', async () => {
    await foreign();
    mkdirSync(join(home, 'cents'));
    const c = JSON.parse(rows()[0].config_json);
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: c.bin, roots: [{ root: join(home, 'cents'), include: [] }, { root: join(home, '.hid'), include: [] }, { root: join(home, 'other'), include: [] }] }));
    expect(svc.list().servers[0].test?.tail).toBe(`${join(home, '.hid')}: That folder does not exist.`);
    expect(svc.list().servers[0].roots!.map((r) => r.name)).toEqual(['cents', '.hid', 'other']);
  });
  it('C3: custom servers off, a folder outside home is told it is outside home, not to turn the flag on', async () => {
    const out = mkdtempSync(join(tmpdir(), 'jh-out-'));
    try {
      opts.cfg.allowCustomMcp = false;
      await rejects(addReports(out), BadRequestException, `${realpathSync(out)}: The folder must be inside your home folder.`);
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
  it('a ~/reports that links outside home is refused, flag off or on', async () => {
    const out = mkdtempSync(join(tmpdir(), 'jh-out-'));
    try {
      rmSync(join(home, 'reports'), { recursive: true });
      symlinkSync(out, join(home, 'reports'));
      for (const on of [false, true]) {
        opts.cfg.allowCustomMcp = on;
        await rejects(addReports(join(home, 'reports')), BadRequestException, `${join(home, 'reports')}: The folder must be inside your home folder.`);
      }
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
  it('C2: a dot folder is refused with custom servers on', async () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, '.store'));
    await rejects(addReports(join(home, '.store')), BadRequestException, /hidden folder/);
  });
  it('patch roots is refused with the checkRoot 400 and stores nothing; ~/reports and flag-on still work', async () => {
    const id = await foreign();
    expect((await patchRoot(id, ['atlas'], 'other')).roots![0].include).toEqual(['atlas']); // on
    opts.cfg.allowCustomMcp = false;
    const stored = rows()[0].config_json;
    mkdirSync(join(home, 'x'));
    await rejects(svc.patch(id, { roots: [{ root: join(home, 'other'), include: [] }, { root: join(home, 'x'), include: [] }], base: baseOf() }), BadRequestException, `${join(home, 'x')}: The folder must be ${join(home, 'reports')}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.`); // a new foreign root
    expect(rows()[0].config_json).toBe(stored);
    expect((await patchRoot(id, [], 'other')).test).toMatchObject({ refused: true }); // the stored one stays stored, still refused (F2)
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(setRoot(join(home, 'reports'), stored));
    expect((await patchRoot(id, ['atlas'])).roots![0].include).toEqual(['atlas']); // ~/reports, off
  });
});

describe('old-shape rows and several roots', () => {
  const insert = (cfg: object) => handle.sqlite.prepare("insert into mcp_servers (name, kind, config_json, enabled, features_json, created_at) values ('Reports', 'reports', ?, 1, '[\"essay\",\"chat\"]', 1)").run(JSON.stringify(cfg));
  it('I6: patching roots on an old-shape row writes exactly { bin, roots } with bare include', async () => {
    insert({ bin: join(bin, 'reports-mcp'), root: join(home, 'reports'), include: ['atlas'], folders: [] });
    const id = (handle.sqlite.prepare('select id from mcp_servers').get() as { id: number }).id;
    await patchRoot(id, ['job-hunt']);
    const c = JSON.parse(rows()[0].config_json);
    expect(Object.keys(c).sort()).toEqual(['bin', 'roots']);
    expect(c.roots).toEqual([{ root: join(home, 'reports'), include: ['job-hunt'], folders: [{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }] }]);
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].scope).toEqual(['reports/job-hunt']);
  });
  it('F5: tickedFor hands the web every root name, ticked or not, in stored order; a custom row has none', async () => {
    mkdirSync(join(home, 'cents'));
    insert({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: ['atlas'] }, { root: join(home, 'cents'), include: [] }] });
    opts.cfg.allowCustomMcp = true;
    const [r] = tickedFor(handle, opts.cfg, 'chat', home);
    expect([r.scope, r.roots]).toEqual([['reports/atlas'], ['reports', 'cents']]);
    await svc.add({ kind: 'custom', name: 'C', command: custom() });
    handle.sqlite.prepare("update mcp_servers set features_json = '[\"essay\",\"chat\"]' where kind = 'custom'").run();
    expect(tickedFor(handle, opts.cfg, 'chat', home)[1].roots).toBeUndefined();
  });
  it('L-B12: svc.list() shows an old-shape row as one root, with its argv', () => {
    insert({ bin: join(bin, 'reports-mcp'), root: join(home, 'reports'), include: ['atlas'], folders: [{ name: 'atlas', files: 5 }] });
    expect(svc.list().servers[0]).toMatchObject({
      kind: 'reports',
      roots: [{ name: 'reports', root: join(home, 'reports'), include: ['atlas'], folders: [{ name: 'atlas', files: 5 }] }],
      argv: [join(bin, 'reports-mcp'), `--dir=${join(home, 'reports')}`, '--include=reports/atlas', '--max-calls=8'],
    });
  });
  it('test() checks every root: a second foreign root is refused with the flag off', async () => {
    mkdirSync(join(home, 'cents'));
    insert({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: [] }, { root: join(home, 'cents'), include: [] }] });
    const id = (handle.sqlite.prepare('select id from mcp_servers').get() as { id: number }).id;
    expect((await svc.test(id)).test).toMatchObject({ ok: false, tail: `${join(home, 'cents')}: The folder must be ${join(home, 'reports')}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.` });
    opts.cfg.allowCustomMcp = true;
    expect((await svc.test(id)).test?.ok).toBe(true);
  });
  it('the launch rule applies to every root: with custom off, a second root that is not ~/reports takes the row out of use', () => {
    mkdirSync(join(home, 'cents'));
    insert({ bin: '/b', roots: [{ root: join(home, 'reports'), include: ['atlas'] }, { root: join(home, 'cents'), include: [] }] });
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].why).toBe('refused');
    opts.cfg.allowCustomMcp = true;
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].why).toBeUndefined();
  });
});

describe('child environment', () => {
  it('a Reports server gets only PATH, HOME, LANG (plus the SDK defaults); a custom one gets the full environment', async () => {
    process.env.JH_TEST_SECRET = 'x';
    const kept = { rg: process.env.RIPGREP_CONFIG_PATH, node: process.env.NODE_OPTIONS };
    process.env.RIPGREP_CONFIG_PATH = '/nonexistent/rg.conf'; // a name a looser allow-list might add
    process.env.NODE_OPTIONS = '--no-warnings';
    try {
      opts.cfg.allowCustomMcp = true;
      install('env');
      const tail = async (id: number) => (await svc.test(id)).test?.tail ?? ''; // the stub prints its env names to stderr
      const r = await tail((await addReports()).id);
      const c = await tail((await svc.add({ kind: 'custom', name: 'C', command: custom('env') })).id);
      expect(r).toContain('"PATH"');
      expect(r).not.toContain('JH_TEST_SECRET');
      expect(r).not.toContain('RIPGREP_CONFIG_PATH');
      expect(r).not.toContain('NODE_OPTIONS');
      expect(c).toContain('JH_TEST_SECRET'); // last in process.env, so inside the 2 KB tail
      handle.sqlite.prepare("update mcp_servers set features_json = '[\"essay\",\"chat\"]'").run();
      const e = enabledFor(handle, opts.cfg, 'chat', home); // the models factory reads env here
      expect(e.find((x) => x.key === 'reports')?.env).not.toHaveProperty('JH_TEST_SECRET');
      expect(e.find((x) => x.key === 'reports')?.env).not.toHaveProperty('RIPGREP_CONFIG_PATH');
      expect(e.find((x) => x.key === 'reports')?.env).not.toHaveProperty('NODE_OPTIONS');
      expect(e.find((x) => x.key !== 'reports')?.env).toHaveProperty('JH_TEST_SECRET');
    } finally {
      delete process.env.JH_TEST_SECRET;
      for (const [k, v] of [['RIPGREP_CONFIG_PATH', kept.rg], ['NODE_OPTIONS', kept.node]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
});

describe('logging (B9)', () => {
  it('logs only added|patched|tested|refused|removed with id (and ok, ms where there is a probe): no argv, tail or tool name, on success and failure', async () => {
    const spies = (['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const).map((m) => vi.spyOn(Logger.prototype, m));
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'other'));
    const { id } = await svc.add({ kind: 'custom', name: 'C', command: custom() });
    const rid = (await addReports(join(home, 'other'))).id;
    await svc.patch(rid, { roots: [{ root: join(home, 'other'), include: ['atlas', 'job-hunt'] }], base: [{ root: join(home, 'other'), include: ['atlas'] }] }); // a roots change
    install('exit1');
    await svc.test(rid); // a failing test whose tail says boom
    await svc.test(id);
    await rejects(svc.add({ kind: 'custom', name: 'C', command: custom('exit1') }), BadRequestException);
    opts.cfg.allowCustomMcp = false;
    await svc.test(rid); // a refused root: nothing is probed
    opts.cfg.allowCustomMcp = true;
    svc.remove(id, {});
    const lines = spies.flatMap((s) => s.mock.calls.map((c) => String(c[0])));
    expect(lines.filter((l) => l.startsWith('patched'))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith('refused'))).toHaveLength(1);
    for (const l of lines) expect(l).toMatch(/^(added|patched|tested) id=\d+ ok=(true|false) ms=\d+$|^(removed|refused) id=\d+$/);
    expect(lines.join('\n')).not.toMatch(/boom|stub|search|reports-mcp/);
  });
});

describe('tickedFor', () => {
  it('tickedFor lists ticked servers why', async () => {
    const r = (await addReports()).id;
    expect(tickedFor(handle, opts.cfg, 'chat', home)).toEqual([{ key: 'reports', name: 'Reports', scope: ['reports/atlas'], roots: ['reports'] }]);
    await svc.patch(r, { features: [] });
    expect(tickedFor(handle, opts.cfg, 'chat', home)).toEqual([]); // unticked row absent
    await svc.patch(r, { features: ['chat'] });
    await svc.patch(r, { enabled: false });
    expect(tickedFor(handle, opts.cfg, 'chat', home)).toEqual([{ key: 'reports', name: 'Reports', scope: ['reports/atlas'], roots: ['reports'], why: 'off' }]);
    await svc.patch(r, { enabled: true });
    install('exit1');
    await svc.test(r);
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].why).toBe('test-failed');
    install('ok');
    await svc.test(r);
    opts.cfg.allowCustomMcp = true;
    const c = (await svc.add({ kind: 'custom', name: 'Mine', command: custom() })).id;
    await svc.patch(c, { features: ['chat'] });
    expect(tickedFor(handle, opts.cfg, 'chat', home).map((s) => [s.key, s.why])).toEqual([['reports', undefined], [`s${c}`, undefined]]);
    expect(tickedFor(handle, opts.cfg, 'chat', home)[1].scope).toEqual(['search', 'read', 'list']);
    opts.cfg.allowCustomMcp = false;
    expect(tickedFor(handle, opts.cfg, 'chat', home).map((s) => [s.key, s.why])).toEqual([['reports', undefined], [`s${c}`, 'custom-off']]);
    handle.sqlite.prepare('update mcp_servers set test_json = ? where id = ?').run(JSON.stringify({ at: Date.now(), ok: false, ms: 1, tools: [], tail: '' }), c);
    expect(tickedFor(handle, opts.cfg, 'chat', home).find((s) => s.key === `s${c}`)?.why).toBe('custom-off'); // flag off outranks a failed test
  });
});

describe('K2: a stored root that fails the add-time rules is not launched', () => {
  const insert = (cfg: object) => handle.sqlite.prepare("insert into mcp_servers (name, kind, config_json, enabled, features_json, created_at) values ('Reports', 'reports', ?, 1, '[\"essay\",\"chat\"]', 1)").run(JSON.stringify(cfg));
  const why = () => tickedFor(handle, opts.cfg, 'chat', home).map((x) => x.why);
  it('an old-shape row rooted at $HOME, or under a dot or node_modules folder, is refused with the flag on, and not launched', () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, '.cfg/r'), { recursive: true });
    mkdirSync(join(home, 'node_modules/r'), { recursive: true });
    mkdirSync(join(home, 'cents'));
    writeFileSync(join(home, 'afile'), 'x');
    for (const root of [home, join(home, '.cfg/r'), join(home, 'node_modules/r'), join(home, 'gone'), join(home, 'afile'), tmpdir()]) {
      handle.sqlite.prepare('delete from mcp_servers').run();
      insert({ bin: join(bin, 'reports-mcp'), root, include: ['atlas'], folders: [] });
      expect(why(), root).toEqual(['refused']);
      expect(enabledFor(handle, opts.cfg, 'chat', home), root).toEqual([]);
    }
    handle.sqlite.prepare('delete from mcp_servers').run();
    insert({ bin: join(bin, 'reports-mcp'), root: join(home, 'cents'), include: ['atlas'], folders: [] }); // a normal root is unaffected
    expect(why()).toEqual([undefined]);
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toHaveLength(1);
  });
  it('a home that is itself under a dot folder: every root there, ~/reports included, is refused (any segment of the real path)', () => {
    const base = mkdtempSync(join(tmpdir(), 'jh-dothome-'));
    const h = join(base, '.h', 'home');
    try {
      mkdirSync(join(h, 'reports'), { recursive: true });
      mkdirSync(join(h, 'cents'));
      const whyAt = () => tickedFor(handle, opts.cfg, 'chat', h).map((x) => x.why);
      opts.cfg.allowCustomMcp = true;
      insert({ bin: join(bin, 'reports-mcp'), root: join(h, 'cents'), include: ['atlas'], folders: [] });
      expect(whyAt()).toEqual(['refused']);
      handle.sqlite.prepare('delete from mcp_servers').run();
      for (const flag of [true, false]) {
        opts.cfg.allowCustomMcp = flag;
        insert({ bin: join(bin, 'reports-mcp'), root: join(h, 'reports'), include: ['atlas'], folders: [] });
        expect(whyAt(), `flag=${flag}`).toEqual(['refused']);
        handle.sqlite.prepare('delete from mcp_servers').run();
      }
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
  it('one bad root among several takes the row out of use; the same row on ~/reports with the flag off is unaffected', () => {
    insert({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: [] }, { root: home, include: [] }] });
    opts.cfg.allowCustomMcp = true;
    expect(why()).toEqual(['refused']);
    handle.sqlite.prepare('delete from mcp_servers').run();
    insert({ bin: join(bin, 'reports-mcp'), root: join(home, 'reports'), include: ['atlas'], folders: [] });
    opts.cfg.allowCustomMcp = false;
    expect(why()).toEqual([undefined]);
  });
});

describe('PATCH roots', () => {
  const R = (root: string, include: string[] = ['atlas']) => ({ root: join(home, root), include });
  const stored = () => rows()[0].config_json;
  beforeEach(() => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'cents'));
    mkdirSync(join(home, 'x/reports'), { recursive: true });
  });
  it('stores the full list in order, one probe for all, include per root', async () => {
    const { id } = await addReports();
    const v = await svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: baseOf() });
    expect(v.roots!.map((r) => [r.name, r.include])).toEqual([['reports', ['atlas']], ['cents', ['job-hunt']]]);
    expect(v.argv).toEqual([join(bin, 'reports-mcp'), `--dir=${join(home, 'reports')}`, `--dir=${join(home, 'cents')}`, '--include=reports/atlas,cents/job-hunt', '--max-calls=8']);
    expect(Object.keys(JSON.parse(stored())).sort()).toEqual(['bin', 'roots']);
  });
  it('a folder named with a space and $ round-trips through PATCH, argv and view', async () => {
    const { id } = await addReports();
    mkdirSync(join(home, 'my $reports'));
    const v = await svc.patch(id, { roots: [R('reports'), R('my $reports')], base: baseOf() });
    expect(v.roots![1].name).toBe('my $reports');
    expect(v.argv).toContain(`--dir=${join(home, 'my $reports')}`);
    expect(v.argv).toContain('--include=reports/atlas,my $reports/atlas');
    expect(svc.list().servers[0].roots![1].root).toBe(join(home, 'my $reports'));
  });
  it('duplicate names are judged on realpaths, 400 with the name', async () => {
    const { id } = await addReports();
    symlinkSync(join(home, 'cents'), join(home, 'link'));
    const before = stored();
    await rejects(svc.patch(id, { roots: [R('reports'), R('x/reports')], base: baseOf() }), BadRequestException, 'Another report folder is already named reports.');
    await rejects(svc.patch(id, { roots: [R('cents'), R('link')], base: baseOf() }), BadRequestException, 'Another report folder is already named cents.');
    expect(stored()).toBe(before);
  });
  it('a stale name in one root is dropped; an unknown name in another root is still refused', async () => {
    const { id } = await addReports();
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: ['gone'] }, { root: join(home, 'cents'), include: [] }] }));
    const before = stored();
    await rejects(svc.patch(id, { roots: [R('reports'), R('cents', ['gone'])], base: baseOf() }), ConflictException, /gone/);
    expect(stored()).toBe(before);
    expect((await svc.patch(id, { roots: [R('reports', ['gone', 'atlas']), R('cents', [])], base: baseOf() })).roots![0].include).toEqual(['atlas']);
  });
  it('one failing root leaves the stored row unchanged: missing, hidden, probe failure', async () => {
    const { id } = await addReports();
    mkdirSync(join(home, '.hid'));
    const before = stored();
    await rejects(svc.patch(id, { roots: [R('reports'), R('nope')], base: baseOf() }), BadRequestException, /does not exist/);
    await rejects(svc.patch(id, { roots: [R('cents'), R('.hid')], base: baseOf() }), BadRequestException, `${join(home, '.hid')}: A hidden folder or node_modules cannot be a report folder.`);
    install('exit1');
    await rejects(svc.patch(id, { roots: [R('reports'), R('cents')], base: baseOf() }), BadRequestException, 'The server did not start.');
    expect(stored()).toBe(before);
  });
  it('F2: with one stored root deleted on disk, ticking under the healthy root succeeds and the dead root stays stored and refused', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', [])], base: baseOf() });
    rmSync(join(home, 'cents'), { recursive: true });
    const deadStored = JSON.parse(stored()).roots[1];
    const v = await svc.patch(id, { roots: [R('reports', ['atlas', 'job-hunt']), R('cents', [])], base: baseOf() });
    expect(v.roots!.map((r) => [r.name, r.include])).toEqual([['reports', ['atlas', 'job-hunt']], ['cents', []]]);
    expect(JSON.parse(stored()).roots[1]).toEqual(deadStored);
    expect(v.test).toMatchObject({ ok: false, refused: true, tail: `${join(home, 'cents')}: That folder does not exist.` });
    expect(tickedFor(handle, opts.cfg, 'chat', home)[0].why).toBe('refused');
    expect(v.roots!.map((r) => r.refused)).toEqual([undefined, `${join(home, 'cents')}: That folder does not exist.`]); // R2-2: the view says which root
  });
  it('F2: with custom servers off, a stored foreign root does not block a tick under ~/reports', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', [])], base: baseOf() });
    opts.cfg.allowCustomMcp = false;
    const v = await svc.patch(id, { roots: [R('reports', ['job-hunt']), R('cents', [])], base: baseOf() });
    expect(v.roots![0].include).toEqual(['job-hunt']);
    expect(v.test).toMatchObject({ refused: true, tail: `${join(home, 'cents')}: The folder must be ${join(home, 'reports')}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.` });
    await rejects(svc.patch(id, { roots: [R('reports'), R('cents', []), R('x/reports')], base: baseOf() }), BadRequestException, `${join(home, 'x/reports')}: The folder must be ${join(home, 'reports')}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.`);
  });
  it('F2: a new bad root is refused with its own named message; the stored dead root is not blamed', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', [])], base: baseOf() });
    rmSync(join(home, 'cents'), { recursive: true });
    const before = stored();
    await rejects(svc.patch(id, { roots: [R('reports'), R('cents', []), R('nope')], base: baseOf() }), BadRequestException, `${join(home, 'nope')}: That folder does not exist.`);
    expect(stored()).toBe(before);
  });
  it('R2-9: ticking a folder that vanished names the report folder it was asked of', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', [])], base: baseOf() });
    await rejects(svc.patch(id, { roots: [R('reports'), R('cents', ['gone'])], base: baseOf() }), ConflictException, `${join(home, 'cents')}: Not a folder in your reports: "gone"`);
    await rejects(addReports(join(home, 'cents'), ['gone']), ConflictException, `${join(home, 'cents')}: Not a folder in your reports: "gone"`);
  });
  it('F2: every root error names the root: dry run and add too', async () => {
    await rejects(svc.dryRun({ kind: 'reports', root: join(home, 'nope') }), BadRequestException, `${join(home, 'nope')}: That folder does not exist.`);
    await rejects(addReports(join(home, 'nope')), BadRequestException, `${join(home, 'nope')}: That folder does not exist.`);
  });
  it('C1b: a request stale before it was sent is 409; both roots stay as the other write left them', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: baseOf() });
    const seen = baseOf(); // what this tab rendered
    await svc.patch(id, { roots: [R('reports', []), R('cents', ['atlas'])], base: seen }); // another tab's write completes first
    const after = stored();
    await rejects(svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: seen }), ConflictException, 'This server changed elsewhere. Reload and try again.');
    expect(stored()).toBe(after);
    expect(baseOf()).toEqual([R('reports', []), R('cents', ['atlas'])]);
  });
  it('C1b: base is compared on root, include and order; an equal base is accepted', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: baseOf() });
    const ok = baseOf();
    const next = [R('reports'), R('cents', ['job-hunt'])];
    for (const [why, base] of [
      ['include differs', [ok[0], { ...ok[1], include: [] }]],
      ['order differs', [ok[1], ok[0]]],
      ['a root is missing', [ok[0]]],
      ['a root is extra', [...ok, R('x/reports')]],
      ['root differs', [ok[0], { ...ok[1], root: join(home, 'other') }]],
    ] as [string, { root: string; include: string[] }[]][]) {
      const before = stored();
      await rejects(svc.patch(id, { roots: next, base }), ConflictException, 'This server changed elsewhere');
      expect(stored(), why).toBe(before);
    }
    expect((await svc.patch(id, { roots: next, base: ok })).roots).toHaveLength(2);
  });
  it('C1b: a roots PATCH without base is a 400 and stores nothing', async () => {
    const { id } = await addReports();
    const before = stored();
    await rejects(svc.patch(id, { roots: [R('reports')] }), BadRequestException, /base/);
    expect(stored()).toBe(before);
  });
  it('C1: a roots PATCH read before another write landed is refused with 409 and the stored row stays the other write', async () => {
    const { id } = await addReports();
    await svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: baseOf() });
    const gate = join(home, 'gate');
    install(`slow ${gate}`); // this tab's probe waits, so its read of the row is old when its write comes
    const stale = svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: baseOf() }); // the full list as this tab last saw it
    await new Promise((r) => setTimeout(r, 300));
    const other = JSON.stringify({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: ['atlas'], folders: [] }] }); // another tab removed cents
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(other);
    writeFileSync(gate, '');
    await rejects(stale, ConflictException, 'This server changed elsewhere. Reload and try again.');
    expect(stored()).toBe(other);
  });
  describe('D1: the last-root remove carries the list it rendered', () => {
    const two = async () => {
      const { id } = await addReports();
      await svc.patch(id, { roots: [R('reports'), R('cents', ['job-hunt'])], base: baseOf() });
      return id;
    };
    it('a stale one-root base is a 409 and the two-root row stays whole', async () => {
      const id = await two();
      const before = stored();
      await rejects(Promise.resolve().then(() => svc.remove(id, { base: [R('reports')] })), ConflictException, 'This server changed elsewhere. Reload and try again.');
      expect(stored()).toBe(before);
      expect(rows()).toHaveLength(1);
    });
    it('an include that differs is stale too; a matching base deletes only that row', async () => {
      const id = await two();
      await svc.add({ kind: 'custom', name: 'C', command: custom() });
      expect(() => svc.remove(id, { base: [R('reports'), R('cents', [])] })).toThrow(ConflictException);
      expect(rows()).toHaveLength(2);
      svc.remove(id, { base: baseOf() });
      expect(rows().map((r) => r.kind)).toEqual(['custom']);
    });
    it('no base deletes by id (the server Remove), a missing id is 404 with or without base, a base on a custom row is 400', async () => {
      const id = await two();
      const c = await svc.add({ kind: 'custom', name: 'C', command: custom() });
      expect(() => svc.remove(c.id, { base: [] })).toThrow(BadRequestException);
      svc.remove(id, {});
      expect(rows().map((r) => r.kind)).toEqual(['custom']);
      expect(() => svc.remove(id, {})).toThrow(NotFoundException);
      expect(() => svc.remove(id, { base: [R('reports')] })).toThrow(NotFoundException);
    });
    it('a write landing after the read of the row but before the delete leaves the row (the delete is conditioned on the config read)', async () => {
      const id = await two();
      const other = JSON.stringify({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: ['atlas'], folders: [] }, { root: join(home, 'cents'), include: [], folders: [] }] });
      const real = handle.db.delete.bind(handle.db);
      const spy = vi.spyOn(handle.db, 'delete').mockImplementation(((t: never) => { handle.sqlite.prepare('update mcp_servers set config_json = ?').run(other); return real(t); }) as never);
      expect(() => svc.remove(id, { base: baseOf() })).toThrow(ConflictException);
      spy.mockRestore();
      expect(stored()).toBe(other);
    });
  });
  it('C1: a roots PATCH for a row deleted meanwhile is a 404, not a 409', async () => {
    const { id } = await addReports();
    const gate = join(home, 'gate');
    install(`slow ${gate}`);
    const p = svc.patch(id, { roots: [R('reports')], base: baseOf() });
    await new Promise((r) => setTimeout(r, 300));
    handle.sqlite.prepare('delete from mcp_servers').run();
    writeFileSync(gate, '');
    await rejects(p, NotFoundException);
  });
  it('nested roots are refused before any probe, naming the inner root', async () => {
    const { id } = await addReports();
    mkdirSync(join(home, 'reports/sub'));
    const before = stored();
    await rejects(svc.patch(id, { roots: [R('reports'), R('reports/sub')], base: baseOf() }), BadRequestException, `${join(home, 'reports/sub')}: That folder sits inside ${join(home, 'reports')}.`);
    await rejects(svc.patch(id, { roots: [R('reports/sub'), R('reports')], base: baseOf() }), BadRequestException, /sits inside/);
    expect(stored()).toBe(before);
  });
  describe('R2-5 and R2-10: a save whose every root is refused, and its neighbours', () => {
    /** Reports stored with cents and y (both foreign), then custom servers turned off: every root is refused. */
    const allRefused = async () => {
      mkdirSync(join(home, 'y'));
      const { id } = await addReports(join(home, 'cents'));
      await svc.patch(id, { roots: [R('cents', []), R('y', [])], base: baseOf() });
      opts.cfg.allowCustomMcp = false;
      return id;
    };
    const logged = () => (Logger.prototype.log as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    it('R2-5: saves, logs patched ok=false ms=0, keeps the stored result and the stored include of each refused root', async () => {
      const id = await allRefused();
      const before = rows()[0];
      vi.spyOn(Logger.prototype, 'log');
      const v = await svc.patch(id, { roots: [R('cents', ['atlas']), R('y', ['atlas'])], base: baseOf() });
      expect(logged()).toContain(`patched id=${id} ok=false ms=0`);
      expect(rows()[0].test_json).toBe(before.test_json);
      expect(v.roots!.map((r) => r.include)).toEqual([[], []]); // a refused root takes nothing from the body
      expect(JSON.parse(rows()[0].config_json).roots).toEqual(JSON.parse(before.config_json).roots);
    });
    it('R2-10: the refusal names the first stored refused root, not the last', async () => {
      await allRefused();
      expect(svc.list().servers[0].test).toMatchObject({ refused: true, tail: `${join(home, 'cents')}: The folder must be ${join(home, 'reports')}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.` });
    });
    it('R2-10: nothing is logged as patched when the write lost to another write (409)', async () => {
      const { id } = await addReports();
      vi.spyOn(Logger.prototype, 'log');
      const other = JSON.stringify({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: ['atlas'], folders: [] }] });
      const real = handle.db.update.bind(handle.db);
      const spy = vi.spyOn(handle.db, 'update').mockImplementation(((t: never) => { handle.sqlite.prepare('update mcp_servers set config_json = ?').run(other); return real(t); }) as never);
      await rejects(svc.patch(id, { roots: [R('reports', ['atlas', 'job-hunt'])], base: baseOf() }), ConflictException);
      spy.mockRestore();
      expect(logged().filter((l) => l.startsWith('patched'))).toEqual([]);
    });
    it('R2-10: two real callers from one rendered list: exactly one wins, the other is 409, the row is the winner', async () => {
      const { id } = await addReports();
      const seen = baseOf();
      const gate = join(home, 'gate');
      install(`slow ${gate}`);
      const a = svc.patch(id, { roots: [R('reports', ['atlas', 'job-hunt'])], base: seen });
      const b = svc.patch(id, { roots: [R('reports'), R('cents', [])], base: seen });
      await new Promise((r) => setTimeout(r, 300)); // both have read the row and started their probe
      writeFileSync(gate, '');
      const res = await Promise.allSettled([a, b]);
      const lost = res.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0].reason).toBeInstanceOf(ConflictException);
      const won = res.find((r): r is PromiseFulfilledResult<Awaited<typeof a>> => r.status === 'fulfilled')!.value;
      expect(baseOf()).toEqual(won.roots!.map(({ root, include }) => ({ root, include })));
    });
  });
  describe('R2-1: the list-wide checks cover stored dead roots too', () => {
    const setup = async () => {
      const { id } = await addReports();
      mkdirSync(join(home, 'cents/specs'), { recursive: true });
      await svc.patch(id, { roots: [R('reports'), R('cents/specs', [])], base: baseOf() });
      rmSync(join(home, 'cents/specs'), { recursive: true }); // the stored root is dead on disk
      return id;
    };
    it('a new root containing a dead stored root is refused with a named 400; nothing is stored', async () => {
      const id = await setup();
      const before = stored();
      await rejects(svc.patch(id, { roots: [R('reports'), R('cents/specs', []), R('cents', [])], base: baseOf() }), BadRequestException, `${join(home, 'cents/specs')}: That folder sits inside ${join(home, 'cents')}.`);
      expect(stored()).toBe(before);
    });
    // A moved root: its stored path is now a symlink. It is compared on the stored string only, never through the link.
    const moved = async () => {
      const { id } = await addReports();
      mkdirSync(join(home, 'real/deep'), { recursive: true });
      symlinkSync(join(home, 'real'), join(home, 'link'));
      symlinkSync(join(home, 'real'), join(home, 'link2'));
      handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: join(bin, 'reports-mcp'), roots: [{ root: join(home, 'reports'), include: ['atlas'] }, { root: join(home, 'link'), include: [] }, { root: join(home, 'link2'), include: [] }, { root: join(home, 'real/deep'), include: [] }] }));
      return id;
    };
    it('R3-1: trashing a moved root succeeds while another root sits inside its target', async () => {
      const id = await moved();
      expect((await svc.patch(id, { roots: [R('reports', ['atlas']), R('link2', []), R('real/deep', [])], base: baseOf() })).roots!.map((r) => r.name)).toEqual(['reports', 'link2', 'deep']);
    });
    it('R3-1: unticking a folder in another root succeeds while a moved root holds another root inside its target', async () => {
      const id = await moved();
      const r = await svc.patch(id, { roots: [R('reports', []), R('link', []), R('link2', []), R('real/deep', [])], base: baseOf() });
      expect(r.roots!.map((x) => x.include)).toEqual([[], [], [], []]);
    });
    it('R3-1: with a moved root stored, a new root containing or inside a missing stored root is still refused', async () => {
      const id = await moved();
      mkdirSync(join(home, 'cents/specs'), { recursive: true });
      const sel = (specs: boolean) => [R('reports', ['atlas']), R('link', []), R('link2', []), R('real/deep', []), ...(specs ? [R('cents/specs', [])] : [])];
      await svc.patch(id, { roots: sel(true), base: baseOf() });
      rmSync(join(home, 'cents/specs'), { recursive: true }); // now missing on disk
      const before = stored();
      await rejects(svc.patch(id, { roots: [...sel(true), R('cents', [])], base: baseOf() }), BadRequestException, `${join(home, 'cents/specs')}: That folder sits inside ${join(home, 'cents')}.`);
      expect(stored()).toBe(before);
    });
    it('two roots with the same name are refused even when one is dead', async () => {
      const id = await setup();
      mkdirSync(join(home, 'y/specs'), { recursive: true });
      const before = stored();
      await rejects(svc.patch(id, { roots: [R('reports'), R('cents/specs', []), R('y/specs', [])], base: baseOf() }), BadRequestException, 'Another report folder is already named specs.');
      expect(stored()).toBe(before);
    });
    it('K-A6: two roots whose paths share a prefix but not a folder both save', async () => {
      const { id } = await addReports();
      mkdirSync(join(home, 'cents-x'));
      expect((await svc.patch(id, { roots: [R('reports'), R('cents', []), R('cents-x', [])], base: baseOf() })).roots!.map((r) => r.name)).toEqual(['reports', 'cents', 'cents-x']);
    });
    it('K-C3 / R3-5: a vanished tick on add names the folder as typed', async () => {
      await rejects(addReports(join(home, 'cents') + '/', ['gone']), ConflictException, `${join(home, 'cents') + '/'}: Not a folder in your reports: "gone"`);
    });
    it('an unrelated new root next to a dead one still saves', async () => {
      const id = await setup();
      mkdirSync(join(home, 'z'));
      expect((await svc.patch(id, { roots: [R('reports'), R('cents/specs', []), R('z', [])], base: baseOf() })).roots!.map((r) => r.name)).toEqual(['reports', 'specs', 'z']);
    });
  });
  it('a custom row refuses roots; an empty list is refused', async () => {
    const c = await svc.add({ kind: 'custom', name: 'C', command: custom() });
    await rejects(svc.patch(c.id, { roots: [R('reports')], base: baseOf() }), BadRequestException, 'Only Reports has folders.');
    const { id } = await addReports();
    await rejects(svc.patch(id, { roots: [], base: [] }), BadRequestException, 'Reports needs at least one folder.');
  });
  it('a stored roots: [] does not throw in list or view', async () => {
    const { id } = await addReports();
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ bin: join(bin, 'reports-mcp'), roots: [] }));
    expect(svc.list().servers[0]).toMatchObject({ roots: [] });
    expect((await svc.patch(id, { roots: [R('reports')], base: baseOf() })).roots).toHaveLength(1); // the roots PATCH repairs it
  });
});

describe('F3: ~/reports itself must pass the home, hidden and node_modules rules', () => {
  const R = () => join(home, 'reports');
  const HOME_MSG = 'The folder must be inside your home folder, not your home folder itself.';
  const OUT_MSG = 'The folder must be inside your home folder.';
  const HIDDEN_MSG = 'A hidden folder or node_modules cannot be a report folder.';
  /** Make `<home>/reports` a symlink to `target` (the plain folder the beforeEach made goes away). */
  const relink = (target: string) => { rmSync(R(), { recursive: true }); symlinkSync(target, R()); };
  let outside: string;
  const bads: [string, () => string, string][] = [
    ['home itself', () => home, HOME_MSG],
    ['a folder outside home', () => outside, OUT_MSG],
    ['a dot folder inside home', () => { mkdirSync(join(home, '.cfg/r'), { recursive: true }); return join(home, '.cfg/r'); }, HIDDEN_MSG],
    ['a node_modules folder inside home', () => { mkdirSync(join(home, 'node_modules/r'), { recursive: true }); return join(home, 'node_modules/r'); }, HIDDEN_MSG],
  ];
  beforeEach(() => { outside = mkdtempSync(join(tmpdir(), 'jh-outside-')); });
  afterEach(() => { rmSync(outside, { recursive: true, force: true }); });

  for (const allow of [false, true]) {
    describe(`custom servers ${allow ? 'on' : 'off'}`, () => {
      for (const [label, target, msg] of bads) {
        it(`add and dry run refuse a ~/reports that points to ${label}`, async () => {
          opts.cfg.allowCustomMcp = allow;
          relink(target());
          await rejects(addReports(R()), BadRequestException, `${R()}: ${msg}`);
          await rejects(svc.dryRun({ kind: 'reports', root: R() }), BadRequestException, `${R()}: ${msg}`);
          expect(rows()).toEqual([]);
        });
        it(`a stored row is refused at start when ~/reports now points to ${label}`, async () => {
          opts.cfg.allowCustomMcp = allow;
          const { id } = await addReports(R());
          relink(target());
          const v = (await svc.test(id)).test;
          expect(v).toMatchObject({ ok: false, refused: true, tools: [] });
          expect((v as { tail: string }).tail).toBe(`${R()}: ${msg}`);
        });
        it(`patch roots refuses a new ~/reports root that points to ${label}`, async () => {
          opts.cfg.allowCustomMcp = true;
          mkdirSync(join(home, 'other'));
          const { id } = await addReports(join(home, 'other'));
          opts.cfg.allowCustomMcp = allow;
          relink(target());
          await rejects(svc.patch(id, { roots: [{ root: join(home, 'other'), include: [] }, { root: R(), include: [] }], base: baseOf() }), BadRequestException, `${R()}: ${msg}`);
          expect(reportsConfig(rows()[0].config_json).roots.map((x) => x.root)).toEqual([join(home, 'other')]);
        });
      }
      it('a symlink to a normal folder inside home still passes: add, start, patch', async () => {
        opts.cfg.allowCustomMcp = allow;
        mkdirSync(join(home, 'data/atlas'), { recursive: true });
        relink(join(home, 'data'));
        const real = join(home, 'data');
        const v = await addReports(R());
        expect(v.roots![0].root).toBe(real);
        expect(svc.list().reportsRoot).toBe(real);
        expect((await svc.test(v.id)).test).toMatchObject({ ok: true });
        await svc.patch(v.id, { roots: [{ root: R(), include: ['atlas'] }], base: baseOf() }); // the symlink path is accepted, stored as its real path
        expect(reportsConfig(rows()[0].config_json).roots[0].root).toBe(real);
      });
      it('the production layout (~/reports a plain folder inside home) passes', async () => {
        opts.cfg.allowCustomMcp = allow;
        mkdirSync(join(R(), 'atlas'));
        const v = await addReports(R());
        expect(v.roots![0].root).toBe(R());
        expect((await svc.test(v.id)).test).toMatchObject({ ok: true });
      });
    });
  }
  it('with custom servers off and a bad ~/reports, a normal folder in home is still refused', async () => {
    mkdirSync(join(home, 'other'));
    relink(home);
    await rejects(addReports(join(home, 'other')), BadRequestException, new RegExp(`^${join(home, 'other')}: `));
  });
});

describe('reportsLink', () => {
  it('serves only the asked folders that are ticked, from the roots that still pass, while the row is enabled', async () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'notes'));
    await svc.add({ kind: 'custom', name: 'Mine', command: custom() }); // an enabled row that is not Reports
    expect(reportsLink(handle, opts.cfg, home)).toBeNull();
    const v = await addReports();
    await svc.patch(v.id, { roots: [{ root: join(home, 'reports'), include: ['atlas'] }, { root: join(home, 'notes'), include: ['atlas', 'job-hunt'] }], base: [{ root: join(home, 'reports'), include: ['atlas'] }] });
    await svc.patch(v.id, { features: [] });
    const link = () => reportsLink(handle, opts.cfg, home);
    expect(link()!.roots).toEqual([{ root: join(home, 'reports'), include: ['atlas'] }, { root: join(home, 'notes'), include: ['atlas', 'job-hunt'] }]);
    expect(link()!.argv(['notes/job-hunt', 'reports/job-hunt', 'reports/atlas'])).toEqual([join(bin, 'reports-mcp'), `--dir=${join(home, 'reports')}`, `--dir=${join(home, 'notes')}`, '--include=reports/atlas,notes/job-hunt', '--max-calls=10000']);
    opts.cfg.allowCustomMcp = false; // notes is now refused; reports still passes
    expect(link()!.roots).toEqual([{ root: join(home, 'reports'), include: ['atlas'] }]);
    rmSync(join(home, 'reports'), { recursive: true });
    expect(link()).toBeNull();
    mkdirSync(join(home, 'reports'));
    await svc.patch(v.id, { enabled: false });
    expect(link()).toBeNull();
  });
});

describe('tool call limit', () => {
  const setCalls = (n: number) => handle.sqlite.prepare('update profile set tool_calls = ?').run(n);
  it.each([1, 8, 50])('toolCalls=%i: the launch argv and the row view both carry it', async (n) => {
    await addReports();
    setCalls(n);
    const want = `--max-calls=${n}`;
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toMatchObject([{ calls: n }]);
    expect(enabledFor(handle, opts.cfg, 'chat', home)[0].argv.at(-1)).toBe(want);
    expect(svc.list().servers[0]).toMatchObject({ argv: expect.arrayContaining([want]) });
    expect((svc.list().servers[0] as { argv: string[] }).argv.at(-1)).toBe(want);
  });
  it('test() launches the probe with the limit too', async () => {
    const v = await addReports();
    setCalls(50);
    expect(((await svc.test(v.id)) as { argv: string[] }).argv.at(-1)).toBe('--max-calls=50');
  });
});
