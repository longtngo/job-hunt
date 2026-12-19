// Ships the built extension with the web app: zips dist/apps/extension into <outDir>/job-hunt-extension.zip and
// exposes its stamped hash and version to the bundle as __EXT_HASH__ / __EXT_VERSION__.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** JSON-stringified define values; "null" outside a build or when the manifest is missing or unreadable. */
export function extensionDefines(command: 'build' | 'serve', manifestPath: string) {
  const none = { __EXT_HASH__: 'null', __EXT_VERSION__: 'null' };
  if (command !== 'build') return none;
  try {
    const { version_name, version } = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof version_name !== 'string' || typeof version !== 'string') return none;
    return { __EXT_HASH__: JSON.stringify(version_name), __EXT_VERSION__: JSON.stringify(version) };
  } catch {
    return none;
  }
}

export function extensionZip(opts: { extDir: string; outDir: string }): Plugin {
  return {
    name: 'extension-zip',
    apply: 'build',
    async closeBundle() {
      // A missing extDir makes cpSync throw ENOENT naming it, which is the message wanted here.
      // A copy, not a symlink, so the archive holds real files under one top-level folder.
      const staging = mkdtempSync(join(tmpdir(), 'ext-zip-'));
      try {
        cpSync(opts.extDir, join(staging, 'job-hunt-extension'), { recursive: true });
        execFileSync('zip', ['-r', '-X', '-q', join(opts.outDir, 'job-hunt-extension.zip'), 'job-hunt-extension'], {
          cwd: staging,
        });
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    },
  };
}
