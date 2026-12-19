import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionDefines, extensionZip } from '../ext-zip.mjs';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'extzip-')); made.push(d); return d; };

describe('extensionDefines', () => {
  it('defines are null outside build', () => {
    const none = { __EXT_HASH__: 'null', __EXT_VERSION__: 'null' };
    const dir = tmp();
    const p = join(dir, 'manifest.json');
    writeFileSync(p, '{"version":"1.2.3","version_name":"abcdef012345"}');
    expect(extensionDefines('serve', p)).toEqual(none);
    expect(extensionDefines('build', '/nonexistent/manifest.json')).toEqual(none);
    writeFileSync(p, '{not json');
    expect(extensionDefines('build', p)).toEqual(none);
  });

  it('defines read version_name and version on build', () => {
    const p = join(tmp(), 'manifest.json');
    writeFileSync(p, '{"version":"1.2.3","version_name":"abcdef012345"}');
    expect(extensionDefines('build', p)).toEqual({ __EXT_HASH__: '"abcdef012345"', __EXT_VERSION__: '"1.2.3"' });
  });
});

describe('extensionZip', () => {
  const close = (opts: { extDir: string; outDir: string }) =>
    (extensionZip(opts) as unknown as { closeBundle: () => Promise<void> }).closeBundle();

  it('closeBundle writes a zip with one job-hunt-extension folder', async () => {
    const extDir = tmp();
    const outDir = tmp();
    mkdirSync(join(extDir, 'icons'));
    writeFileSync(join(extDir, 'manifest.json'), '{}');
    writeFileSync(join(extDir, 'icons/i.png'), 'x');
    await close({ extDir, outDir });
    const names = execFileSync('unzip', ['-Z1', join(outDir, 'job-hunt-extension.zip')], { encoding: 'utf8' })
      .split('\n')
      .filter((n) => n && !n.endsWith('/'));
    expect(names).toContain('job-hunt-extension/manifest.json');
    expect(names).toContain('job-hunt-extension/icons/i.png');
    expect(names.every((n) => n.startsWith('job-hunt-extension/'))).toBe(true);
  });

  it('closeBundle fails when the extension build is missing', async () => {
    const extDir = join(tmp(), 'dist/apps/extension');
    const outDir = tmp();
    await expect(close({ extDir, outDir })).rejects.toThrow(extDir);
    expect(existsSync(join(outDir, 'job-hunt-extension.zip'))).toBe(false);
  });
});
