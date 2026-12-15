import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appPaths } from './app-paths';

const repoRoot = join(__dirname, '..', '..', '..');
const base = { packaged: false, resourcesPath: '/res', repoRoot };

describe('appPaths', () => {
  it('unpackaged: the repo dist folders and the real bundled Claude binary', () => {
    const p = appPaths({ ...base, env: {} });
    expect(p.apiEntry).toBe(join(repoRoot, 'dist/apps/api/main.js'));
    expect(p.webDir).toBe(join(repoRoot, 'dist/apps/web'));
    expect(existsSync(p.claudeBin)).toBe(true);
  });

  it('unpackaged: each env override wins, empty means unset', () => {
    const p = appPaths({ ...base, env: { JOB_HUNT_API_ENTRY: '/a b/main.js', JOB_HUNT_WEB_DIR: '/w', CLAUDE_BIN: '/c' } });
    expect(p).toEqual({ apiEntry: '/a b/main.js', webDir: '/w', claudeBin: '/c' });
    expect(appPaths({ ...base, env: { JOB_HUNT_WEB_DIR: '', CLAUDE_BIN: '/c' } }).webDir).toBe(join(repoRoot, 'dist/apps/web'));
  });

  it('packaged: extraResources layout, env overrides ignored', () => {
    const env = { JOB_HUNT_API_ENTRY: '/x', JOB_HUNT_WEB_DIR: '/x', CLAUDE_BIN: '/x' };
    expect(appPaths({ ...base, packaged: true, env })).toEqual({ apiEntry: '/res/api/main.js', webDir: '/res/web', claudeBin: '/res/claude/claude' });
  });
});
