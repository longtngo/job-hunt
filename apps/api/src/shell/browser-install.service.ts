import { Injectable, Logger, Optional } from '@nestjs/common';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { existsSync, mkdirSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readConfig } from '../config';
import { launchOptions } from '../reader/browser-launch';
import { spawnTracked } from './children';
import { SHELL } from './shell-mode';

interface BrowserStatus {
  installed: boolean;
  installing: boolean;
  percent: number | null;
  error: string | null;
  /** Free bytes on the folder that was too full; set only with error 'disk' (null when statfs itself failed). */
  freeBytes: number | null;
}

/** Chrome for Testing is ~701 MB unpacked in the browsers folder; the ~200 MB zip downloads to the temp folder. */
const NEEDED_BYTES = 900 * 1024 ** 2;
const NEEDED_TMP_BYTES = 250 * 1024 ** 2;

export interface InstallDeps {
  browsersPath?: string;
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  freeBytes: (dir: string) => number;
  executablePath: () => string | undefined;
  exists: (path: string) => boolean;
  tmpDir: string;
  cliPath: () => string;
}

const defaults: InstallDeps = {
  browsersPath: SHELL?.browsersPath,
  spawn: (cmd, args, opts) => spawnTracked(readConfig().home, cmd, args, opts),
  freeBytes: (dir) => {
    mkdirSync(dir, { recursive: true });
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  },
  executablePath: () => (launchOptions() as { executablePath?: string }).executablePath,
  exists: existsSync,
  tmpDir: tmpdir(),
  cliPath: () => join(dirname(createRequire(__filename).resolve('playwright/package.json')), 'cli.js'),
};

@Injectable()
export class BrowserInstallService {
  private readonly log = new Logger('browser-install');
  private readonly d: InstallDeps;
  private installing = false;
  private percent: number | null = null;
  private error: string | null = null;
  private free: number | null = null;

  constructor(@Optional() deps?: Partial<InstallDeps>) {
    this.d = { ...defaults, ...deps };
  }

  status(): BrowserStatus {
    // Playwright writes INSTALLATION_COMPLETE into chromium-<rev>/ last, so an executable alone may be a killed install.
    const root = /^(.*[\\/]chromium-\d+)[\\/]/.exec(this.d.executablePath() ?? '')?.[1];
    return { installed: !!root && this.d.exists(join(root, 'INSTALLATION_COMPLETE')), installing: this.installing, percent: this.percent, error: this.error, freeBytes: this.free };
  }

  install(): void {
    if (this.installing) return;
    this.error = null;
    this.free = null;
    const dir = this.d.browsersPath;
    if (!dir) return void (this.error = 'config');
    try {
      for (const [where, need] of [[dir, NEEDED_BYTES], [this.d.tmpDir, NEEDED_TMP_BYTES]] as const) {
        const free = this.d.freeBytes(where);
        if (free < need) { this.free = free; return void (this.error = 'disk'); }
      }
    } catch {
      return void (this.error = 'disk');
    }
    this.installing = true;
    // process.execPath is the Electron binary inside the shell: ELECTRON_RUN_AS_NODE makes it run cli.js as plain node.
    const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: dir, ELECTRON_RUN_AS_NODE: '1' };
    let child: ChildProcess;
    try {
      const args = [this.d.cliPath(), 'install', '--no-shell', 'chromium'];
      child = this.d.spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return this.finish((e as Error).message);
    }
    let done = false;
    const end = (failure: string | null) => {
      if (!done) {
        done = true;
        this.finish(failure);
      }
    };
    // Progress arrives as carriage-return redrawn lines; keep the unfinished tail until its line ends.
    for (const stream of [child.stdout, child.stderr]) {
      let tail = '';
      stream?.on('data', (chunk: Buffer) => {
        const lines = (tail + chunk.toString()).split(/[\r\n]+/);
        tail = lines.pop() ?? '';
        for (const line of lines) this.onLine(line);
      });
      stream?.on('end', () => this.onLine(tail));
    }
    child.once('error', (e) => end(e.message));
    child.once('close', (code) => end(code === 0 ? null : `install exited with ${code}`));
  }

  private onLine(line: string) {
    if (!line.trim()) return;
    this.log.log(line);
    const m = /(\d{1,3})%/.exec(line);
    // Chrome then FFmpeg each count 0-100: keep the highest so the bar never goes back.
    if (m) this.percent = Math.max(this.percent ?? 0, Math.min(100, Number(m[1])));
  }

  private finish(failure: string | null) {
    this.installing = false;
    this.percent = null;
    if (failure) {
      this.log.error(failure);
      this.error = 'install';
    } else if (!this.status().installed) this.error = 'install';
  }
}
