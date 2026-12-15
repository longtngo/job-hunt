import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { BrowserInstallService, type InstallDeps } from './browser-install.service';
import { BrowserController } from './browser.controller';
import { killTracked } from './children';

const GB = 1024 ** 3;

function fakeChild() {
  const c = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  return c;
}
function setup(over: Partial<InstallDeps> = {}) {
  const children: ReturnType<typeof fakeChild>[] = [];
  let present = false;
  const spawn = vi.fn(() => {
    const c = fakeChild();
    children.push(c);
    return c as never;
  });
  const svc = new BrowserInstallService({
    browsersPath: '/b $|[*-x\n',
    spawn,
    freeBytes: () => 5 * GB,
    executablePath: () => '/b/chromium-1255/chrome-linux64/chrome',
    exists: (p) => present && p === '/b/chromium-1255/INSTALLATION_COMPLETE',
    tmpDir: '/tmp-x',
    cliPath: () => '/x/playwright/cli.js',
    ...over,
  });
  return { svc, spawn, children, setPresent: (v: boolean) => (present = v) };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

describe('BrowserInstallService', () => {
  it('passes the percents through and ends installed', async () => {
    const { svc, spawn, children, setPresent } = setup();
    expect(svc.status()).toEqual({ installed: false, installing: false, percent: null, error: null, freeBytes: null });
    svc.install();
    const [cmd, args, opts] = spawn.mock.calls[0] as unknown as [string, string[], { env: Record<string, string> }];
    expect(cmd).toBe(process.execPath);
    expect(args.slice(1)).toEqual(['install', '--no-shell', 'chromium']);
    expect(args[0]).toBe('/x/playwright/cli.js');
    expect(opts.env.ELECTRON_RUN_AS_NODE).toBe('1'); // execPath is the Electron binary inside the shell
    expect(opts.env.PLAYWRIGHT_BROWSERS_PATH).toBe('/b $|[*-x\n');
    const seen: (number | null)[] = [];
    for (const chunk of ['|■■| 10% of 160 MiB\r', '|■■■■| 50% of 1', '60 MiB\r', '|■■■■■■| 100% of 160 MiB\n']) {
      children[0].stdout.write(chunk);
      await tick();
      seen.push(svc.status().percent);
    }
    expect(seen).toEqual([10, 10, 50, 100]); // 50 shows only once its line is complete
    expect(svc.status().installing).toBe(true);
    setPresent(true);
    children[0].emit('close', 0);
    expect(svc.status()).toEqual({ installed: true, installing: false, percent: null, error: null, freeBytes: null });
  });

  it('low disk -> error disk, no spawn; a failing statfs counts as disk too', () => {
    const MB = 1024 ** 2;
    const only = (dir: string, bytes: number) => (d: string) => (d === dir ? bytes : 5 * GB);
    for (const freeBytes of [only('/b $|[*-x\n', 900 * MB - 1), only('/tmp-x', 250 * MB - 1), () => { throw new Error('ENOENT'); }]) {
      const { svc, spawn } = setup({ freeBytes });
      svc.install();
      expect(svc.status()).toMatchObject({ installing: false, error: 'disk' });
      expect(spawn).not.toHaveBeenCalled();
    }
    const { svc, spawn } = setup({ freeBytes: (d) => (d === '/tmp-x' ? 250 * MB : 900 * MB) });
    svc.install();
    expect(spawn).toHaveBeenCalledTimes(1); // the bound is inclusive: exactly 900 MB is enough
  });

  it('a disk error reports the free bytes of the folder that was short; a retry that passes clears them', () => {
    const MB = 1024 ** 2;
    let free = 412 * MB;
    const { svc } = setup({ freeBytes: (d) => (d === '/tmp-x' ? 5 * GB : free) });
    svc.install();
    expect(svc.status()).toMatchObject({ error: 'disk', freeBytes: 412 * MB });
    const tmpShort = setup({ freeBytes: (d) => (d === '/tmp-x' ? 100 * MB : 5 * GB) });
    tmpShort.svc.install();
    expect(tmpShort.svc.status()).toMatchObject({ error: 'disk', freeBytes: 100 * MB });
    const failing = setup({ freeBytes: () => { throw new Error('ENOENT'); } });
    failing.svc.install();
    expect(failing.svc.status()).toMatchObject({ error: 'disk', freeBytes: null });
    free = 5 * GB;
    svc.install();
    expect(svc.status()).toMatchObject({ error: null, freeBytes: null });
  });

  it('Chrome present without the INSTALLATION_COMPLETE marker is not installed (a killed install)', () => {
    const { svc } = setup({ exists: (p) => p === '/b/chromium-1255/chrome-linux64/chrome' });
    expect(svc.status().installed).toBe(false);
    expect(setup({ executablePath: () => '/b/elsewhere/chrome', exists: () => true }).svc.status().installed).toBe(false);
  });

  it('a non-zero exit is a failure even when the marker is there', () => {
    const { svc, children, setPresent } = setup();
    svc.install();
    setPresent(true);
    children[0].emit('close', 1);
    expect(svc.status()).toMatchObject({ installing: false, error: 'install' });
  });

  it('the default spawn is the tracked one: the install child is recorded for the next boot to reap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jh-bi-'));
    const cli = join(dir, 'cli.js');
    writeFileSync(cli, 'setTimeout(() => {}, 60000);');
    const saved = process.env.JOB_HUNT_HOME;
    process.env.JOB_HUNT_HOME = dir;
    try {
      const svc = new BrowserInstallService({ browsersPath: join(dir, 'b'), freeBytes: () => 5 * GB, cliPath: () => cli, tmpDir: dir, exists: () => false, executablePath: () => undefined });
      svc.install();
      const records = JSON.parse(readFileSync(join(dir, 'children.json'), 'utf8')) as { command: string }[];
      expect(records).toHaveLength(1);
      expect(records[0].command).toContain(cli);
    } finally {
      killTracked();
      if (saved === undefined) delete process.env.JOB_HUNT_HOME;
      else process.env.JOB_HUNT_HOME = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a cli path that cannot be resolved ends as error install, not stuck installing; a later install runs', () => {
    let boom = true;
    const { svc, spawn } = setup({ cliPath: () => { if (boom) throw new Error('MODULE_NOT_FOUND'); return '/x/cli.js'; } });
    svc.install();
    expect(svc.status()).toMatchObject({ installing: false, error: 'install' });
    boom = false;
    svc.install();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(svc.status()).toMatchObject({ installing: true, error: null });
  });

  it('progress never goes back when FFmpeg starts counting from 0 after Chrome', async () => {
    const { svc, children } = setup();
    svc.install();
    const seen: (number | null)[] = [];
    for (const l of ['Chrome 100% of 160 MiB\n', 'Chrome downloaded to /b/chromium-1255\n', 'FFmpeg 0% of 1 MiB\n', 'FFmpeg 50% of 1 MiB\n']) {
      children[0].stdout.write(l);
      await tick();
      seen.push(svc.status().percent);
    }
    expect(seen).toEqual([100, 100, 100, 100]);
  });

  it('no browsers path -> error config, no spawn', () => {
    const { svc, spawn } = setup({ browsersPath: undefined });
    svc.install();
    expect(svc.status().error).toBe('config');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('a second install() while running does not spawn again', () => {
    const { svc, spawn } = setup();
    svc.install();
    svc.install();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('non-zero exit, a spawn error, and a clean exit with no Chrome all end as error install; a retry starts fresh', () => {
    const { svc, spawn, children } = setup();
    svc.install();
    children[0].emit('close', 1);
    expect(svc.status()).toMatchObject({ installed: false, installing: false, error: 'install' });
    svc.install();
    expect(svc.status().error).toBeNull();
    children[1].emit('error', new Error('ENOENT'));
    children[1].emit('close', null); // 'error' then 'close' must not double-finish
    expect(svc.status().error).toBe('install');
    svc.install();
    children[2].emit('close', 0); // exit 0 but the executable is missing
    expect(svc.status()).toMatchObject({ installed: false, error: 'install' });
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it('error then close reports the failure once; a percent past 100 is clamped', async () => {
    const { svc, children } = setup();
    const err = vi.spyOn((svc as unknown as { log: { error: () => void } }).log, 'error').mockImplementation(() => undefined);
    svc.install();
    children[0].stdout.write('999%\n');
    await tick();
    expect(svc.status().percent).toBe(100);
    children[0].emit('error', new Error('boom'));
    children[0].emit('close', 1);
    expect(err).toHaveBeenCalledTimes(1);
  });

  it('a spawn that throws ends as error install, not an unhandled throw', () => {
    const { svc } = setup({ spawn: () => { throw new Error('EACCES'); } });
    svc.install();
    expect(svc.status()).toMatchObject({ installing: false, error: 'install' });
  });

  it('logs each output line to the API log, including a final line with no newline', async () => {
    const { svc, children } = setup();
    const log = vi.spyOn((svc as unknown as { log: { log: () => void } }).log, 'log').mockImplementation(() => undefined);
    svc.install();
    children[0].stdout.write('Downloading Chrome\n');
    children[0].stderr.write('warn: x\r\n\r\n');
    children[0].stdout.end('last 90%');
    await tick();
    expect((log.mock.calls as unknown as string[][]).map((c) => c[0])).toEqual(['Downloading Chrome', 'warn: x', 'last 90%']);
  });

  it('stdout and stderr keep separate partial lines', async () => {
    const { svc, children } = setup();
    svc.install();
    children[0].stdout.write('12');
    children[0].stderr.write('34%\n');
    children[0].stdout.write('%\n');
    await tick();
    expect(svc.status().percent).toBe(34); // stderr's 34 and stdout's 12 stay apart (mixed they read 1234 -> 100); the max is kept
  });
});

describe('BrowserController', () => {
  it('GET returns the status; POST install starts it and returns the status (202)', () => {
    const { svc, spawn } = setup();
    const c = new BrowserController(svc);
    expect(c.status().installing).toBe(false);
    expect(c.start().installing).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(Reflect.getMetadata('__httpCode__', BrowserController.prototype.start)).toBe(202);
  });
});
