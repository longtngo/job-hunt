import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DbHandle } from '../db/db';
import { AiToolsService, enabledFor, tickedFor, type AiToolsOpts } from './ai-tools.service';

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
const addReports = (root = join(home, 'reports'), include: string[] = ['atlas']) => svc.add({ kind: 'reports', name: 'Reports', root, include });

describe('list', () => {
  it('reports the flag and the reports root', () => {
    expect(svc.list()).toEqual({ servers: [], customAllowed: false, reportsRoot: join(home, 'reports') });
    opts.cfg.allowCustomMcp = true;
    expect(svc.list().customAllowed).toBe(true);
  });
});

describe('Reports', () => {
  it('adds after a passing probe, with the essay feature and a derived argv', async () => {
    const v = await addReports();
    expect(v).toMatchObject({ kind: 'reports', root: join(home, 'reports'), include: ['atlas'], features: ['essay'], enabled: true, test: { ok: true, tools: ['search', 'read', 'list'] } });
    expect(JSON.parse(rows()[0].config_json).bin).toBe(join(bin, 'reports-mcp'));
    expect(v.argv).toEqual([join(bin, 'reports-mcp'), `--root=${join(home, 'reports')}`, '--include=atlas', '--max-calls=8']); // the row shows the command it runs
    expect(v.folders).toEqual([{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]); // the probed list is kept, so the list view needs no probe
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toEqual([
      { key: 'reports', name: 'Reports', include: ['atlas'], argv: [join(bin, 'reports-mcp'), `--root=${join(home, 'reports')}`, '--include=atlas', '--max-calls=8'], env: expect.objectContaining({ PATH: process.env.PATH }), tools: ['search', 'read', 'list'] },
    ]);
    expect(enabledFor(handle, opts.cfg, 'chat', home)).toEqual([]);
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
    expect((await addReports(join(home, 'link'))).root).toBe(join(home, 'reports')); // same realpath: fine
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
    expect((await addReports(join(home, 'other'))).root).toBe(join(home, 'other'));
  });
  it('refuses an include entry that is not a probed folder, or holds a comma', async () => {
    await rejects(addReports(undefined, ['nope']), BadRequestException, /nope/);
    await rejects(addReports(undefined, ['atlas', '']), BadRequestException);
    await rejects(addReports(undefined, ['atlas,job-hunt']), BadRequestException);
    install('commas');
    await rejects(addReports(undefined, ['a,b']), BadRequestException);
    await rejects(addReports(undefined, ['b']), BadRequestException);
    expect(rows()).toEqual([]);
  });
  it('drops a folder whose name was redacted: never stored, returned, or tickable', async () => {
    install('hiddenname');
    expect((await svc.dryRun({ kind: 'reports', root: join(home, 'reports') })).folders).toEqual([{ name: 'atlas', files: 5 }]);
    await rejects(addReports(undefined, ['client-[hidden]-notes']), BadRequestException);
    const v = await addReports();
    expect(v.folders).toEqual([{ name: 'atlas', files: 5 }]);
    expect(rows()[0].config_json).not.toContain('[hidden]');
  });
  it('refuses when reports-mcp is not on an absolute PATH entry', async () => {
    opts.path = `relative/dir::`;
    await rejects(addReports(), BadRequestException, /not installed/);
    opts.path = relative(process.cwd(), bin); // a real executable, but a relative entry
    await rejects(addReports(), BadRequestException, /not installed/);
    opts.path = bin;
    chmodSync(join(bin, 'reports-mcp'), 0o644);
    await rejects(addReports(), BadRequestException, /not installed/);
  });
  it('PATCH include re-probes and validates; a command is refused', async () => {
    const { id } = await addReports();
    const patched = await svc.patch(id, { include: ['atlas', 'job-hunt'] });
    expect(patched.include).toEqual(['atlas', 'job-hunt']);
    expect(patched.folders).toEqual([{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]);
    await rejects(svc.patch(id, { include: ['nope'] }), BadRequestException);
    await rejects(svc.patch(id, { command: custom() }), BadRequestException, /cannot be set/);
    opts.cfg.allowCustomMcp = true;
    await rejects(svc.patch(id, { command: custom() }), BadRequestException, /cannot be set/);
    expect(JSON.parse(rows()[0].config_json).include).toEqual(['atlas', 'job-hunt']);
    // a changed include is re-probed: a server that now fails stores nothing
    install('exit1');
    await rejects(svc.patch(id, { include: ['atlas'] }), BadRequestException, 'The server did not start.');
    expect(JSON.parse(rows()[0].config_json).include).toEqual(['atlas', 'job-hunt']);
  });
  it('a vanished stored folder no longer blocks an edit: it is dropped, a new unknown name is still refused', async () => {
    install('root');
    const reportsDir = join(home, 'reports');
    for (const d of ['alpha', 'beta']) mkdirSync(join(reportsDir, d));
    const { id } = await addReports(undefined, ['alpha', 'beta']);
    rmSync(join(reportsDir, 'beta'), { recursive: true });
    mkdirSync(join(reportsDir, 'gamma'));
    const stored = () => JSON.parse(rows()[0].config_json) as { include: string[]; folders: { name: string }[] };
    // ticking gamma: the picker sends the stored list plus gamma, vanished beta still in it
    expect((await svc.patch(id, { include: ['alpha', 'beta', 'gamma'] })).include).toEqual(['alpha', 'gamma']);
    expect(stored().include).toEqual(['alpha', 'gamma']);
    // unticking alpha, with a stored list that again holds a vanished name
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ ...stored(), include: ['alpha', 'beta', 'gamma'] }));
    expect((await svc.patch(id, { include: ['beta', 'gamma'] })).include).toEqual(['gamma']);
    expect(stored().include).toEqual(['gamma']);
    // a name that was never stored and is not listed is still a 400, and the row is untouched
    const before = rows()[0].config_json;
    await rejects(svc.patch(id, { include: ['gamma', 'never'] }), BadRequestException, /never/);
    expect(rows()[0].config_json).toBe(before);
    expect(stored().include).toEqual(['gamma']);
    expect(stored().folders.map((f) => f.name)).toEqual(['alpha', 'gamma']);
    // the add path stays strict
    await rejects(svc.add({ kind: 'reports', name: 'R', root: reportsDir, include: ['beta'] }), BadRequestException, /beta/);
  });
  it('a rejected include PATCH leaves the row\'s include and folders as they were', async () => {
    const { id } = await addReports(undefined, ['atlas']);
    const before = rows()[0].config_json;
    await rejects(svc.patch(id, { include: ['atlas', 'nope'] }), BadRequestException, /nope/);
    expect(rows()[0].config_json).toBe(before);
    const c = JSON.parse(rows()[0].config_json);
    expect(c.include).toEqual(['atlas']);
    expect(c.folders).toEqual([{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }]);
  });
  it('PATCH name, enabled and features do not re-probe', async () => {
    const { id } = await addReports();
    install('exit1');
    const v = await svc.patch(id, { name: 'R2', enabled: false, features: ['chat', 'chat'] });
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
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toHaveLength(1);
    install('exit1');
    await svc.test(id);
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toEqual([]);
    install('ok');
    await svc.test(id);
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toHaveLength(1);
  });
  it('dryRun probes without storing, returning folders', async () => {
    const r = await svc.dryRun({ kind: 'reports', root: join(home, 'reports') });
    expect(r).toMatchObject({ ok: true, folders: [{ name: 'atlas', files: 5 }, { name: 'job-hunt', files: 3 }] });
    expect(r).not.toHaveProperty('argv');
    expect(rows()).toEqual([]);
    await rejects(svc.dryRun({ kind: 'reports', root: tmpdir() }), BadRequestException);
  });
  it('remove deletes only that row; a missing id is 404', async () => {
    const { id } = await addReports();
    opts.cfg.allowCustomMcp = true;
    await svc.add({ kind: 'custom', name: 'C', command: custom() });
    svc.remove(id);
    expect(rows().map((r) => r.kind)).toEqual(['custom']);
    expect(() => svc.remove(id)).toThrow(NotFoundException);
  });
});

describe('custom servers and the flag (B5): every site, off then on', () => {
  const c = { kind: 'custom' as const, name: 'C', command: '' };
  it('add', async () => {
    await rejects(svc.add({ ...c, command: custom() }), BadRequestException, OFF);
    expect(rows()).toEqual([]);
    opts.cfg.allowCustomMcp = true;
    expect(await svc.add({ ...c, command: custom() })).toMatchObject({ kind: 'custom', features: [], argv: [process.execPath, stub, 'ok'], test: { ok: true } });
  });
  it('patch and test, then enabledFor and list', async () => {
    opts.cfg.allowCustomMcp = true;
    const { id } = await svc.add({ ...c, command: custom() });
    await svc.patch(id, { features: ['essay'] });
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toEqual([{ key: `s${id}`, name: expect.any(String), include: [], argv: [process.execPath, stub, 'ok'], env: expect.objectContaining({ PATH: process.env.PATH }), tools: ['search', 'read', 'list'] }]);
    opts.cfg.allowCustomMcp = false;
    await rejects(svc.patch(id, { name: 'x' }), BadRequestException, OFF);
    await rejects(svc.patch(id, { command: custom() }), BadRequestException, OFF);
    await rejects(svc.test(id), BadRequestException, OFF);
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toEqual([]);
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
    await rejects(svc.patch(id, { include: ['x'] }), BadRequestException, /Only Reports/);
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
    await svc.patch(a.id, { features: ['essay'] });
    await svc.patch(b.id, { features: ['essay'] });
    expect(enabledFor(handle, opts.cfg, 'essay', home).map((s) => s.key)).toEqual([`s${a.id}`, `s${b.id}`]);
    handle.sqlite.prepare("update mcp_servers set test_json = ? where id = ?").run(JSON.stringify({ at: 1, ok: true, ms: 1, tools: ['a b', 'x,y', 'ok'], tail: '' }), a.id);
    expect(enabledFor(handle, opts.cfg, 'essay', home)[0].tools).toEqual(['ok']); // unsafe names dropped
  });
});

describe('Reports row with a foreign root after the flag goes off', () => {
  const foreign = async () => {
    opts.cfg.allowCustomMcp = true;
    mkdirSync(join(home, 'other'));
    return (await addReports(join(home, 'other'))).id;
  };
  it('enabledFor omits it; ~/reports and flag-on still work', async () => {
    await foreign();
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toHaveLength(1); // on
    opts.cfg.allowCustomMcp = false;
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toEqual([]);
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ ...JSON.parse(rows()[0].config_json), root: join(home, 'reports') }));
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toHaveLength(1); // ~/reports, off
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ ...JSON.parse(rows()[0].config_json), root: join(home, 'gone') }));
    expect(enabledFor(handle, opts.cfg, 'essay', home)).toEqual([]); // unreadable root is refused
  });
  it('tickedFor: a Reports row whose root is refused says its test failed, not that custom servers are off', async () => {
    await foreign();
    opts.cfg.allowCustomMcp = false;
    handle.sqlite.prepare('update mcp_servers set features_json = ?').run(JSON.stringify(['chat']));
    expect(tickedFor(handle, opts.cfg, 'chat', home).map((x) => x.why)).toEqual(['test-failed']);
  });
  it('test is refused with the checkRoot 400; ~/reports and flag-on still work', async () => {
    const id = await foreign();
    expect((await svc.test(id)).test?.ok).toBe(true); // on
    opts.cfg.allowCustomMcp = false;
    await rejects(svc.test(id), BadRequestException, /must be/);
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ ...JSON.parse(rows()[0].config_json), root: join(home, 'reports') }));
    expect((await svc.test(id)).test?.ok).toBe(true); // ~/reports, off
  });
  it('patch include is refused with the checkRoot 400 and stores nothing; ~/reports and flag-on still work', async () => {
    const id = await foreign();
    expect((await svc.patch(id, { include: ['atlas'] })).include).toEqual(['atlas']); // on
    opts.cfg.allowCustomMcp = false;
    const stored = rows()[0].config_json;
    await rejects(svc.patch(id, { include: [] }), BadRequestException, /must be/);
    expect(rows()[0].config_json).toBe(stored);
    handle.sqlite.prepare('update mcp_servers set config_json = ?').run(JSON.stringify({ ...JSON.parse(stored), root: join(home, 'reports') }));
    expect((await svc.patch(id, { include: ['atlas'] })).include).toEqual(['atlas']); // ~/reports, off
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
      handle.sqlite.prepare("update mcp_servers set features_json = '[\"essay\"]'").run();
      const e = enabledFor(handle, opts.cfg, 'essay', home); // the models factory reads env here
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
  it('logs only added|removed|tested with id (and ok, ms where there is a probe): no argv, tail or tool name, on success and failure', async () => {
    const spies = (['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const).map((m) => vi.spyOn(Logger.prototype, m));
    opts.cfg.allowCustomMcp = true;
    const { id } = await svc.add({ kind: 'custom', name: 'C', command: custom() });
    const rid = (await addReports()).id;
    install('exit1');
    await svc.test(rid); // a failing test whose tail says boom
    await svc.test(id);
    await rejects(svc.add({ kind: 'custom', name: 'C', command: custom('exit1') }), BadRequestException);
    svc.remove(id);
    const lines = spies.flatMap((s) => s.mock.calls.map((c) => String(c[0])));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/^(added|tested) id=\d+ ok=(true|false) ms=\d+$|^removed id=\d+$/);
    expect(lines.join('\n')).not.toMatch(/boom|stub|search|reports-mcp/);
  });
});

describe('tickedFor', () => {
  it('tickedFor lists ticked servers why', async () => {
    const r = (await addReports()).id;
    await svc.patch(r, { features: ['chat'] });
    expect(tickedFor(handle, opts.cfg, 'chat', home)).toEqual([{ key: 'reports', name: 'Reports', scope: ['atlas'] }]);
    expect(tickedFor(handle, opts.cfg, 'essay', home)).toEqual([]); // unticked row absent
    await svc.patch(r, { enabled: false });
    expect(tickedFor(handle, opts.cfg, 'chat', home)).toEqual([{ key: 'reports', name: 'Reports', scope: ['atlas'], why: 'off' }]);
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
